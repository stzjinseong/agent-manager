// 음성 호출 — 원하는 사람만 켜는 기능. 켜면 사전 점검 → (확인) → 설치 → 시험을 하고, 시험에 실패하면 설치한 것을 지운다.
// 설치는 앱 폴더 밖(~/.agent-manager/voice)에 하고, 내려받는 파일은 버전과 SHA-256 을 고정해 검사한다
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseName, LISTEN_DEFAULT } from './match.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DIR = process.env.AM_VOICE_DIR || path.join(os.homedir(), '.agent-manager', 'voice');
const MODEL_DIR = path.join(DIR, 'model');
const READY_MARK = path.join(DIR, 'installed.json');

const PACKAGES = ['sherpa-onnx-node@2.0.4', '@picovoice/pvrecorder-node@1.2.9'];
const SV = 'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17';
const FILES = [
  { url: `https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/${SV}.tar.bz2`, sha256: '7d1efa2138a65b0b488df37f8b89e3d91a60676e416f515b952358d83dfd347e', size: 163_002_883,
    extract: { 'model.int8.onnx': 'model.int8.onnx', 'tokens.txt': 'tokens.txt', LICENSE: 'LICENSE', 'README.md': 'README.md', 'test_wavs/ko.wav': 'ko.wav' } },
  { url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx', sha256: '9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6', size: 643_854, save: 'silero_vad.onnx' },
];
export const DOWNLOAD_MB = Math.round((FILES.reduce((n, f) => n + f.size, 0) + 45e6) / 1e6); // 패키지 약 45MB 포함
const DISK_NEED = 700e6; // 압축 파일 + 풀어 둔 모델 + 패키지
const SUPPORTED = new Set(['darwin-arm64', 'darwin-x64', 'win32-x64', 'win32-arm64', 'linux-x64']);
export const DEFAULT_NAME = '클로드, claude';

export function createVoiceCall({ onCall, onChange, onLevel, log = console.log }) {
  const st = { phase: 'idle', pct: 0, msg: '', error: '', checks: null, running: false, device: '', lastHeard: null };
  let child = null, cfg = { enabled: false, name: DEFAULT_NAME }, restarts = [], pausedBy = new Set();
  const set = (p) => { Object.assign(st, p); onChange?.(); };
  const installed = () => fs.existsSync(READY_MARK);

  // ---------- 사전 점검 (아무것도 설치하지 않는다) ----------
  async function check() {
    const items = [];
    const add = (id, ok, detail = '') => items.push({ id, ok, detail });
    const plat = `${process.platform}-${process.arch}`;
    add('os', SUPPORTED.has(plat), plat);
    const major = Number(process.versions.node.split('.')[0]);
    add('node', major >= 18, process.versions.node);
    add('npm', Boolean(npmCli()), npmCli() || '');
    try {
      fs.mkdirSync(path.dirname(DIR), { recursive: true });
      const s = fs.statfsSync(path.dirname(DIR)), free = s.bavail * s.bsize;
      add('disk', free >= DISK_NEED, `${(free / 1e9).toFixed(1)}GB`);
    } catch (e) { add('disk', false, String(e.message)); }
    const mem = os.totalmem();
    add('memory', mem >= 4e9, `${(mem / 1e9).toFixed(0)}GB`);
    add('cpu', os.cpus().length >= 2, `${os.cpus().length} cores`);
    try {
      const r = await fetch(FILES[1].url, { method: 'HEAD', redirect: 'follow', signal: AbortSignal.timeout(8000) });
      add('network', r.ok, String(r.status));
    } catch (e) { add('network', false, String(e.cause?.code || e.message)); }
    const ok = items.every((x) => x.ok);
    set({ checks: { ok, items, at: Date.now() } });
    return { ok, items, downloadMb: DOWNLOAD_MB };
  }

  // ---------- 설치 → 시험. 실패하면 지운다 ----------
  async function install() {
    if (st.phase === 'installing') return { error: 'busy' };
    const pre = await check();
    if (!pre.ok) return { error: 'check', checks: pre };
    set({ phase: 'installing', pct: 0, msg: 'packages', error: '' });
    try {
      fs.rmSync(DIR, { recursive: true, force: true });
      fs.mkdirSync(MODEL_DIR, { recursive: true });
      fs.writeFileSync(path.join(DIR, 'package.json'), JSON.stringify({ name: 'agent-manager-voice', private: true }, null, 2));
      await run(process.execPath, [npmCli(), 'install', '--no-audit', '--no-fund', '--omit=dev', '--save-exact', ...PACKAGES], DIR);
      set({ pct: 15 });
      let done = 0;
      const total = FILES.reduce((n, f) => n + f.size, 0);
      for (const f of FILES) {
        const file = path.join(DIR, path.basename(new URL(f.url).pathname));
        set({ msg: 'download' });
        await download(f, file, (n) => set({ pct: 15 + Math.round(((done + n) / total) * 70) }));
        done += f.size;
        if (f.save) fs.renameSync(file, path.join(MODEL_DIR, f.save));
        if (f.extract) {
          set({ msg: 'extract' });
          const top = path.basename(file).replace(/\.tar\.bz2$/, '');
          await run('tar', ['-xjf', file, '-C', DIR, ...Object.keys(f.extract).map((k) => `${top}/${k}`)], DIR);
          for (const [from, to] of Object.entries(f.extract)) fs.renameSync(path.join(DIR, top, from), path.join(MODEL_DIR, to));
          fs.rmSync(path.join(DIR, top), { recursive: true, force: true });
          fs.rmSync(file, { force: true });
        }
      }
      set({ pct: 90, msg: 'test' });
      const t = await selftest();
      if (!t.ok) throw Object.assign(new Error(t.error || 'test'), { code: t.error || 'test', detail: t });
      fs.writeFileSync(READY_MARK, JSON.stringify({ at: Date.now(), packages: PACKAGES, model: SV, rtf: t.rtf }, null, 2));
      set({ phase: 'idle', pct: 100, msg: '', error: '' });
      log(`[voicecall] 설치 완료 (rtf ${t.rtf}, 마이크 ${t.devices?.[0] || ''})`);
      return { ok: true, test: t };
    } catch (e) {
      fs.rmSync(DIR, { recursive: true, force: true });
      const code = e.code && typeof e.code === 'string' ? e.code : 'install';
      log(`[voicecall] 설치 실패(${code}): ${String(e.message).slice(0, 300)}`);
      set({ phase: 'idle', pct: 0, msg: '', error: code });
      return { error: code, detail: e.detail };
    }
  }

  function selftest() {
    return new Promise((resolve) => {
      execFile(process.execPath, [path.join(HERE, 'listener.mjs'), DIR, '--selftest'], { timeout: 60_000 }, (err, out) => {
        const line = String(out || '').trim().split('\n').pop();
        try { resolve(JSON.parse(line)); } catch { resolve({ ok: false, error: 'load', detail: String(err?.message || out).slice(0, 300) }); }
      });
    });
  }

  function uninstall() {
    stopListen();
    fs.rmSync(DIR, { recursive: true, force: true });
    set({ error: '' });
  }

  // ---------- 듣기 ----------
  const listenCfg = () => ({ type: 'config', names: [parseName(cfg.name)], listen: cfg.listen || LISTEN_DEFAULT });
  function startListen() {
    if (child || !installed()) return;
    child = spawn(process.execPath, [path.join(HERE, 'listener.mjs'), DIR], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'], env: { ...process.env, AM_VOICE_LANG: cfg.lang === 'en' ? 'en' : 'ko' } });
    child.stderr.on('data', (d) => log(`[voicecall] ${String(d).trim().slice(0, 300)}`));
    child.send(listenCfg());
    if (pausedBy.size) child.send({ type: 'pause' });
    child.on('message', (m) => {
      if (m.type === 'ready') { set({ running: true, device: m.device, error: '' }); log(`[voicecall] 듣는 중 (${m.device}) · 언어: ${cfg.lang || 'ko'} · 이름: ${parseName(cfg.name).join(', ')} · 녹음 단어: ${(cfg.listen || LISTEN_DEFAULT).join(', ')}`); }
      if (m.type === 'call') {
        const what = m.pick ? `백로그 ${m.pick}번` : m.fail ? '이동할 워커를 못 찾음' : [m.goto && `${m.goto}번으로 이동`, m.then === 'listen' ? '받아쓰기' : m.then && `명령 ${m.then}`].filter(Boolean).join(' → ') || '명령 기다림';
        log(`[voicecall] ${m.follow ? '이어서 한 말' : '호출'}: ${m.name} · ${what} · "${m.text}"`);
        onCall?.(m);
      }
      if (m.type === 'error') set({ error: 'listen' });
      if (m.type === 'near') log(`[voicecall] 이름은 들렸지만 호출로 보지 않음: "${m.text}"`);
      if (m.type === 'level') return onLevel?.(m.v);
      if (m.type === 'waitEnd') { log('[voicecall] 5초 동안 명령이 없어 듣기를 닫음'); return onCall?.({ waitEnd: true }); }
      if (m.type === 'miss') log(`[voicecall] 기다리는 중 알아듣지 못함: "${m.text}"`);
    });
    child.on('exit', (code) => {
      child = null;
      set({ running: false });
      if (!cfg.enabled || code === 0) return;
      restarts = restarts.filter((t) => Date.now() - t < 5 * 60_000);
      if (restarts.length >= 3) { set({ error: 'crash' }); log('[voicecall] 듣기 프로세스가 5분 안에 3번 멈춰 다시 띄우지 않음'); return; }
      restarts.push(Date.now());
      setTimeout(startListen, 2000);
    });
  }
  function stopListen() {
    if (!child) return;
    try { child.send({ type: 'stop' }); } catch {}
    const c = child;
    setTimeout(() => { try { c.kill(); } catch {} }, 1500);
    child = null;
    set({ running: false });
  }
  // CLI 가 녹음하는 동안은 쉰다 — 메시지 안의 "헤이 맥북" 에 다시 반응하지 않게
  function pause(id) { pausedBy.add(id); child?.send({ type: 'pause' }); }
  function resume(id) { pausedBy.delete(id); if (!pausedBy.size) child?.send({ type: 'resume' }); }

  function cancelWait() { child?.send({ type: 'cancelWait' }); }
  function waitFor(mode, ms, name) { child?.send({ type: 'waitFor', mode, ms, name }); }
  function configure(next) {
    const relang = child && next.lang && next.lang !== cfg.lang; // 인식 언어는 모델을 띄울 때 정해져 다시 띄운다
    cfg = { ...cfg, ...next };
    if (relang) stopListen();
    child?.send(listenCfg());
    if (cfg.enabled && installed()) startListen(); else stopListen();
  }

  return {
    check, install, uninstall, configure, pause, resume, stopListen, cancelWait, waitFor,
    public: () => ({ installed: installed(), enabled: cfg.enabled, name: cfg.name, running: st.running, device: st.device, phase: st.phase, pct: st.pct, msg: st.msg, error: st.error, checks: st.checks, downloadMb: DOWNLOAD_MB, dir: DIR }),
  };
}

// npm-cli.js 를 node 로 직접 돌린다(윈도우 npm.cmd 는 셸 없이 못 띄운다). Homebrew 처럼 npm 이 node 옆에 없으면 PATH 의 npm 을 따라간다
function npmCli() {
  const base = path.dirname(process.execPath), cands = [path.join(base, 'node_modules', 'npm', 'bin', 'npm-cli.js'), path.join(base, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')];
  for (const d of String(process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
    const f = path.join(d, process.platform === 'win32' ? 'npm.cmd' : 'npm');
    if (!fs.existsSync(f)) continue;
    try { const real = fs.realpathSync(f); if (real.endsWith('.js')) cands.push(real); } catch {}
    cands.push(path.join(d, 'node_modules', 'npm', 'bin', 'npm-cli.js'), path.join(d, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'));
  }
  return cands.find((p) => fs.existsSync(p)) || null;
}

function run(cmd, args, cwd) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { cwd, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    let err = '';
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', (e) => reject(Object.assign(e, { code: 'spawn' })));
    p.on('exit', (c) => (c === 0 ? resolve() : reject(Object.assign(new Error(`${path.basename(cmd)} ${c}: ${err.slice(-500)}`), { code: path.basename(cmd) === 'tar' ? 'extract' : 'packages' }))));
  });
}

async function download(f, file, onBytes) {
  const r = await fetch(f.url, { redirect: 'follow' });
  if (!r.ok || !r.body) throw Object.assign(new Error(`download ${r.status}`), { code: 'download' });
  const hash = crypto.createHash('sha256'), out = fs.createWriteStream(file);
  let n = 0, last = 0;
  for await (const chunk of r.body) {
    hash.update(chunk); n += chunk.length;
    if (!out.write(chunk)) await new Promise((res) => out.once('drain', res));
    if (Date.now() - last > 500) { onBytes(n); last = Date.now(); }
  }
  await new Promise((res, rej) => out.end((e) => (e ? rej(e) : res())));
  if (hash.digest('hex') !== f.sha256) throw Object.assign(new Error(`sha256 mismatch: ${path.basename(file)}`), { code: 'hash' });
}
