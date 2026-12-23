// 음성 호출 듣기 프로세스 — 서버(voicecall/index.js)가 따로 띄운다. 네이티브 모듈이 죽어도 서버는 살아 있게.
// node listener.mjs <설치 폴더>            : 마이크를 듣고 호출을 찾으면 부모에게 { type: 'call' } 을 보낸다
// node listener.mjs <설치 폴더> --selftest : 시험 음성 인식 · 속도 · 마이크를 확인하고 결과 JSON 한 줄을 출력한다
import { createRequire } from 'node:module';
import path from 'node:path';
import { COMMANDS, findCalls, parseFollow, roman } from './match.js';
const mentions = (text, names) => { const t = roman(text).join(''); return names.flat().some((n) => { const k = roman(n).join(''); return k.length >= 2 && t.includes(k); }); };

const [dir, mode] = process.argv.slice(2);
const req = createRequire(path.join(dir, 'package.json'));
const sherpa = req('sherpa-onnx-node');
const { PvRecorder } = req('@picovoice/pvrecorder-node');
const M = path.join(dir, 'model');
const send = (m) => (process.send ? process.send(m) : console.log(JSON.stringify(m)));

function recognizer() {
  return new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: 16000, featureDim: 80 },
    // 한국어로 고정 — 자동이면 짧은 말('확대', '들어 봐')을 일본어로 알아듣는 일이 잦았다. 영어로 말한 이름도 한글로 적혀(헤이맥 리슨) 비교는 같다
    modelConfig: { senseVoice: { model: path.join(M, 'model.int8.onnx'), language: process.env.AM_VOICE_LANG || 'ko', useInverseTextNormalization: 1 }, tokens: path.join(M, 'tokens.txt'), numThreads: 1 },
  });
}
const vadOf = () => new sherpa.Vad({ sileroVad: { model: path.join(M, 'silero_vad.onnx'), threshold: 0.4, minSilenceDuration: 0.3, minSpeechDuration: 0.2, maxSpeechDuration: 15, windowSize: 512 }, sampleRate: 16000 }, 30);
// 말소리 조각은 앞뒤 쉼이 잘려 있어 짧은 말을 잘못 알아들었다 — 앞뒤에 무음을 조금 붙여 인식한다
const PAD = new Float32Array(Math.round(0.25 * 16000));
const decode = (rec, samples) => {
  const x = new Float32Array(samples.length + 2 * PAD.length);
  x.set(samples, PAD.length);
  const s = rec.createStream(); s.acceptWaveform({ samples: x, sampleRate: 16000 }); rec.decode(s); return rec.getResult(s).text.trim();
};

async function selftest() {
  const out = { ok: false };
  try {
    const rec = recognizer(), w = sherpa.readWave(path.join(M, 'ko.wav'));
    const t0 = performance.now();
    out.text = decode(rec, w.samples);
    out.rtf = +((performance.now() - t0) / 1000 / (w.samples.length / w.sampleRate)).toFixed(3);
    if (!/[가-힣]/.test(out.text)) return { ...out, error: 'asr' };
    if (out.rtf > 0.5) return { ...out, error: 'slow' };
    out.devices = PvRecorder.getAvailableDevices();
    if (!out.devices.length) return { ...out, error: 'nomic' };
    const mic = new PvRecorder(512, -1);
    mic.start();
    let peak = 0;
    for (const until = Date.now() + 1500; Date.now() < until;) for (const v of await mic.read()) peak = Math.max(peak, Math.abs(v));
    mic.stop(); mic.release();
    out.peak = peak;
    if (peak === 0) return { ...out, error: 'micsilent' }; // 맥에서 마이크 권한이 없으면 0 만 들어온다
    return { ...out, ok: true };
  } catch (e) { return { ...out, error: 'load', detail: String(e?.message || e).slice(0, 300) }; }
}

// 시험용: AM_VOICE_TEST_WAV 가 있으면 마이크 대신 그 파일을 실제 속도로 흘려 넣는다(test/voicecall)
function wavMic(file) {
  const w = sherpa.readWave(file), pcm = Int16Array.from(w.samples, (v) => Math.round(v * 32767));
  let at = 0;
  return {
    start() {}, stop() {}, release() {}, getSelectedDevice: () => `test:${path.basename(file)}`,
    read: () => new Promise((r) => setTimeout(() => { const f = at < pcm.length ? pcm.subarray(at, at + 512) : new Int16Array(512); at += 512; r(f.length === 512 ? f : Int16Array.from({ length: 512 }, (_, i) => f[i] || 0)); }, 32)),
  };
}

async function listen() {
  const rec = recognizer(), vad = vadOf(), mic = process.env.AM_VOICE_TEST_WAV ? wavMic(process.env.AM_VOICE_TEST_WAV) : new PvRecorder(512, -1);
  // waiting: 이름만 부르고 멈췄다 — 명령 · 녹음 단어 · 번호가 오거나 화면에서 닫을 때(cancelWait)까지 다음 말을 기다린다.
  // 부른 이름을 담는다. 이름을 비워 두고 '헤이' 만으로 부르면 '' 이라 기다리지 않는 것(null)과 따로 본다
  // waitMode 'backlog': 백로그 창을 열었다 — 다음 번호는 워커 이동이 아니라 백로그 항목
  let names = [], listen, paused = false, stop = false, waiting = null, misses = 0, waitUntil = 0, waitMode = null;
  const WAIT_MS = 5000; // 부른 뒤 이만큼 명령이 없으면 닫는다 — 그때 말하는 중이면 그 말이 끝날 때까지 기다린다
  process.on('message', (m) => {
    if (m?.type === 'config') { names = m.names; listen = m.listen; }
    if (m?.type === 'cancelWait') { waiting = null; waitMode = null; }
    if (m?.type === 'waitFor') { waiting = m.name ?? waiting ?? ''; waitMode = m.mode; misses = 0; waitUntil = Date.now() + m.ms; }
    if (m?.type === 'pause') { paused = true; vad.reset(); }
    if (m?.type === 'resume') paused = false;
    if (m?.type === 'stop') stop = true;
  });
  process.on('disconnect', () => { stop = true; });
  mic.start();
  send({ type: 'ready', device: mic.getSelectedDevice() });
  // 명령을 마친 뒤에도 5초 더 듣는다(이동 → 크게 → 들어봐 처럼 이어 말하게). 받아쓰기 · 백로그는 그 일이 끝난 뒤 서버가 다시 연다
  const keepAfter = (name, r) => {
    const keep = !r.fail && r.then !== 'listen' && r.then !== 'backlog';
    waiting = keep || r.fail ? name : null; waitMode = null; misses = 0; waitUntil = Date.now() + WAIT_MS;
    return keep;
  };
  // 기다리는 중 이어서 한 말 — 이동할 번호를 못 찾았으면(fail) 알리기만 하고 계속 기다린다
  const follow = (text, extra = {}) => {
    const r = parseFollow(text, COMMANDS, listen, { anywhere: true });
    if (waitMode === 'backlog') { // 번호만 받는다
      if (!r.goto) { if (misses++ < 3) send({ type: 'miss', text: text.slice(0, 40) }); return false; }
      const name = waiting;
      keepAfter(name, {});
      send({ type: 'call', name, pick: r.goto, keep: true, follow: true, text, ...extra });
      return true;
    }
    if (r.fail) { send({ type: 'call', name: waiting, ...r, keep: keepAfter(waiting, r), follow: true, text, ...extra }); return false; }
    // 부른 뒤 한 말인데 못 알아들음 — 로그로만. 창이 오래 떠 있으면 평소 대화가 쌓여 한 번에 3줄 · 40자까지
    if (!r.goto && !r.then) { if (misses++ < 3) send({ type: 'miss', text: text.slice(0, 40) }); return false; }
    const name = waiting;
    send({ type: 'call', name, ...r, keep: keepAfter(name, r), follow: true, text, ...extra });
    return true;
  };
  // 말하는 도중 미리 인식: 말이 끝나길 기다리지 않고 '헤이 + 이름' 이 들리면 바로 창을 띄운다.
  // 부르는 말은 보통 말 첫머리라 한 구간의 앞 3초만, 최근 1.5초를 본다. 간격은 인식에 걸린 시간의 5배 이상(느린 PC 에서 CPU 를 묶어 둔다)
  // 놓쳐도 말이 끝난 뒤의 인식이 그대로 잡는다
  const RATE = 16000, PRE = 0.3 * RATE, WIN = 1.5 * RATE, HEAD = 3 * RATE;
  const ring = new Float32Array(16 * RATE);
  // 말소리 감지기가 말의 시작을 늦게 잡아 첫소리가 잘렸다('작게 해' → '개 해') — 끊어 낸 조각 대신 녹음에서 조금 앞부터 다시 꺼낸다.
  // 조각은 말이 끝나고 쉼(0.3초)이 지난 뒤에 나오므로 지금부터 그만큼 거슬러 올라간다
  const SEG_BACK = Math.round(0.55 * RATE);
  const segAudio = (seg) => { const n = seg.samples.length + SEG_BACK; return n <= ring.length && n <= total ? tail(n) : seg.samples; };
  let total = 0, speechAt = -1, nextEarly = 0, earlyMs = 400, early = false;
  const tail = (n) => { const out = new Float32Array(n), at = total - n; for (let i = 0; i < n; i++) out[i] = ring[(at + i) % ring.length]; return out; };
  // 자동 음량 조절: 배경 소음과 최근 말소리 크기를 따라가며 말소리가 0.5 근처가 되게 1~8배로 키운다
  let noise = 0.01, speech = 0.15, level = 0, levelAt = 0;
  while (!stop) {
    const f = await mic.read();
    if (paused) continue;
    const x = new Float32Array(f.length);
    let p = 0;
    for (let i = 0; i < f.length; i++) { x[i] = f[i] / 32768; p = Math.max(p, Math.abs(x[i])); }
    if (p < noise * 2) noise = noise * 0.99 + p * 0.01;
    else if (p > noise * 4) speech = Math.max(p, speech * 0.998);
    const gain = Math.min(8, Math.max(1, 0.5 / speech));
    let lv = 0;
    for (let i = 0; i < x.length; i++) { x[i] = Math.max(-1, Math.min(1, x[i] * gain)); ring[(total + i) % ring.length] = x[i]; lv = Math.max(lv, Math.abs(x[i])); }
    total += x.length;
    vad.acceptWaveform(x);

    const talking = vad.isDetected();
    // 기다리는 창이 떠 있는 동안 소리 크기 · 닫히기까지 남은 시간 · 말하는 중인지를 0.1초마다 보낸다(창의 막대 · 남은 시간)
    if (waiting !== null) { level = Math.max(level, lv); if (Date.now() - levelAt >= 100) { send({ type: 'level', v: +level.toFixed(2), left: Math.max(0, waitUntil - Date.now()), talk: talking }); level = 0; levelAt = Date.now(); } }
    if (waiting !== null && !talking && vad.isEmpty() && Date.now() > waitUntil) { waiting = null; waitMode = null; send({ type: 'waitEnd' }); }
    if (talking && speechAt < 0) { speechAt = Math.max(0, total - PRE); nextEarly = Date.now() + earlyMs; }
    if (talking && !early && waiting === null && Date.now() >= nextEarly && total - speechAt <= HEAD) {
      const t0 = performance.now(), text = decode(rec, tail(Math.min(WIN, total - speechAt)));
      earlyMs = Math.max(400, 5 * (performance.now() - t0));
      nextEarly = Date.now() + earlyMs;
      const h = findCalls(text, names, COMMANDS, listen)[0];
      if (h) { early = true; waiting = h.said ?? h.name; waitMode = null; misses = 0; waitUntil = Date.now() + WAIT_MS; send({ type: 'call', name: waiting, cmd: null, listen: false, wait: true, early: true, text }); }
    }

    while (!vad.isEmpty()) {
      const seg = vad.front(); vad.pop();
      speechAt = -1;
      const text = decode(rec, segAudio(seg)), wasEarly = early;
      early = false;
      if (!text) continue;
      // 미리 띄운 구간의 끝 — 부른 말은 이미 처리했다. 같은 구간에 이어 말한 명령 · 녹음 단어 · 번호만 본다(알림음과 섞여 적혀도 찾게 중간까지)
      if (wasEarly) {
        if (waiting === null) continue;
        // 이름과 붙어 적힌 뒷말(맥プリッス)은 호출 찾기가 글자 단위로 떼어 준다. 부른 말이 안 적혔으면 이어서 한 말로 본다
        const h = findCalls(text, names, COMMANDS, listen)[0];
        if (h && (h.goto || h.then || h.fail)) {
          const name = waiting;
          send({ type: 'call', name, goto: h.goto, then: h.then, fail: h.fail, keep: keepAfter(name, h), follow: true, early: true, text });
        } else if (!h) follow(text, { early: true }); // 부른 말만 있는 조각은 이미 처리했다 — 못 알아들었다고 남기지 않는다
        continue;
      }
      const hits = findCalls(text, names, COMMANDS, listen);
      for (const h of hits) { // 쉼이 짧으면 두 호출이 한 구간에 붙어 온다
        const wait = !h.goto && !h.then && !h.fail;
        const said = h.said ?? h.name; // 창에는 실제로 부른 이름을 보인다
        const keep = wait ? (waiting = said, waitMode = null, misses = 0, waitUntil = Date.now() + WAIT_MS, false) : keepAfter(said, h);
        send({ type: 'call', name: said, goto: h.goto, then: h.then, fail: h.fail, wait, keep, text });
      }
      if (hits.length) continue;
      if (waiting !== null) { follow(text); continue; } // 명령이 아닌 말은 넘기고 계속 기다린다
      if (mentions(text, names)) send({ type: 'near', text }); // 놓친 호출을 살피려고 — 이름이 든 문장만 남긴다
    }
    if (!talking && vad.isEmpty() && speechAt >= 0 && total - speechAt > 20 * RATE) speechAt = -1;
  }
  mic.stop(); mic.release();
  process.exit(0);
}

if (mode === '--selftest') { const r = await selftest(); console.log(JSON.stringify(r)); process.exit(0); }
else listen().catch((e) => { send({ type: 'error', error: String(e?.message || e).slice(0, 300) }); process.exit(1); });
