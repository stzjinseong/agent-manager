// 음성 호출 듣기 프로세스 — 서버(voicecall/index.js)가 따로 띄운다. 네이티브 모듈이 죽어도 서버는 살아 있게.
// node listener.mjs <설치 폴더>            : 마이크를 듣고 호출을 찾으면 부모에게 { type: 'call' } 을 보낸다
// node listener.mjs <설치 폴더> --selftest : 시험 음성 인식 · 속도 · 마이크를 확인하고 결과 JSON 한 줄을 출력한다
import { createRequire } from 'node:module';
import path from 'node:path';
import { COMMANDS, findCalls, findFollow, roman } from './match.js';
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
    modelConfig: { senseVoice: { model: path.join(M, 'model.int8.onnx'), language: '', useInverseTextNormalization: 1 }, tokens: path.join(M, 'tokens.txt'), numThreads: 1 },
  });
}
const vadOf = () => new sherpa.Vad({ sileroVad: { model: path.join(M, 'silero_vad.onnx'), threshold: 0.4, minSilenceDuration: 0.3, minSpeechDuration: 0.2, maxSpeechDuration: 15, windowSize: 512 }, sampleRate: 16000 }, 30);
const decode = (rec, samples) => { const s = rec.createStream(); s.acceptWaveform({ samples, sampleRate: 16000 }); rec.decode(s); return rec.getResult(s).text.trim(); };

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
  // waiting: 이름만 부르고 멈췄다 — 명령 · 리슨이 오거나 화면에서 닫을 때(cancelWait)까지 다음 말을 기다린다
  let names = [], listen, cueMs = 0, paused = false, stop = false, waiting = '', muteUntil = 0;
  process.on('message', (m) => {
    if (m?.type === 'config') { names = m.names; listen = m.listen; cueMs = m.cueMs; } // cueMs: 알림음이 마이크로 다시 들어와 'Yeah.' 로 받아 적혔다 — 그동안은 듣지 않는다
    if (m?.type === 'cancelWait') waiting = '';
    if (m?.type === 'pause') { paused = true; vad.reset(); }
    if (m?.type === 'resume') paused = false;
    if (m?.type === 'stop') stop = true;
  });
  process.on('disconnect', () => { stop = true; });
  mic.start();
  send({ type: 'ready', device: mic.getSelectedDevice() });
  // 자동 음량 조절: 배경 소음과 최근 말소리 크기를 따라가며 말소리가 0.5 근처가 되게 1~8배로 키운다
  let noise = 0.01, speech = 0.15;
  while (!stop) {
    const f = await mic.read();
    if (paused || Date.now() < muteUntil) continue;
    const x = new Float32Array(f.length);
    let p = 0;
    for (let i = 0; i < f.length; i++) { x[i] = f[i] / 32768; p = Math.max(p, Math.abs(x[i])); }
    if (p < noise * 2) noise = noise * 0.99 + p * 0.01;
    else if (p > noise * 4) speech = Math.max(p, speech * 0.998);
    const gain = Math.min(8, Math.max(1, 0.5 / speech));
    for (let i = 0; i < x.length; i++) x[i] = Math.max(-1, Math.min(1, x[i] * gain));
    vad.acceptWaveform(x);
    while (!vad.isEmpty()) {
      const seg = vad.front(); vad.pop();
      const text = decode(rec, seg.samples);
      if (!text) continue;
      const hits = findCalls(text, names, COMMANDS, listen);
      for (const h of hits) { // 쉼이 짧으면 두 호출이 한 구간에 붙어 온다
        const wait = !h.cmd && !h.listen;
        waiting = wait ? h.name : '';
        send({ type: 'call', ...h, wait, text });
      }
      if (hits.length) { muteUntil = Date.now() + cueMs; vad.reset(); continue; }
      if (waiting) {
        const f = findFollow(text, COMMANDS, listen);
        if (!f) continue; // 명령이 아닌 말은 넘기고 계속 기다린다
        send({ type: 'call', name: waiting, cmd: f === 'listen' ? null : f, listen: f === 'listen', wait: false, follow: true, text });
        waiting = '';
        muteUntil = Date.now() + cueMs; vad.reset();
        continue;
      }
      if (!hits.length && mentions(text, names)) send({ type: 'near', text }); // 놓친 호출을 살피려고 — 이름이 든 문장만 남긴다
    }
  }
  mic.stop(); mic.release();
  process.exit(0);
}

if (mode === '--selftest') { const r = await selftest(); console.log(JSON.stringify(r)); process.exit(0); }
else listen().catch((e) => { send({ type: 'error', error: String(e?.message || e).slice(0, 300) }); process.exit(1); });
