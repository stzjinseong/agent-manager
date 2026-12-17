// 별도 포트 · 별도 데이터 폴더로 앱 서버를 띄우고 워커 화면을 읽고 쓰는 도우미
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const require = createRequire(new URL('../../../package.json', import.meta.url));
const WebSocket = require('ws');
const { Terminal } = require('@xterm/headless');
export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, '../../..');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const strip = (s) => String(s || '').replace(/\s+/g, '');
const CLAUDE_DIR = path.join(os.homedir(), '.claude');

export async function startApp({ port, ptyPort, env = {} }) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'am-cli-draft-'));
  const settings = path.join(CLAUDE_DIR, 'settings.json');
  const before = fs.existsSync(settings) ? fs.readFileSync(settings) : null;
  const clean = { ...process.env };
  for (const k of Object.keys(clean)) if (/^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_PID|CLAUDE_EFFORT|AGENT_MANAGER_.*|AI_AGENT)$/.test(k)) delete clean[k];
  const full = { ...clean, AM_PORT: String(port), AM_PTY_PORT: String(ptyPort), AM_DATA: data, AM_NO_BROWSER: '1', ...env };
  const proc = spawn(process.execPath, [path.join(ROOT, 'app/server.js')], { env: full, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  proc.stdout.on('data', (d) => { out += d; });
  proc.stderr.on('data', (d) => { out += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${base}/api/state`)).ok) break; } catch {}
    if (i > 60 || proc.exitCode != null) throw new Error(`서버가 뜨지 않음\n${out}`);
    await sleep(250);
  }
  const post = async (url, body) => {
    const r = await fetch(base + url, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify(body) });
    return { status: r.status, ...(await r.json()) };
  };
  const worker = async (id) => (await (await fetch(`${base}/api/state`)).json()).workers.find((w) => w.id === id);
  const close = async () => {
    const st = await (await fetch(`${base}/api/state`)).json().catch(() => null);
    proc.kill('SIGTERM');
    await new Promise((r) => { const p = spawn(process.execPath, [path.join(ROOT, 'app/ptyhost.js'), '--shutdown'], { env: full, stdio: 'ignore' }); p.on('exit', r); });
    if (before && !before.equals(fs.readFileSync(settings))) fs.writeFileSync(settings, before);
    await sleep(500);
    fs.rmSync(data, { recursive: true, force: true });
    return st;
  };
  return { base, data, post, worker, close, output: () => out };
}

export async function attach(app, id) {
  const ws = new WebSocket(`${app.base.replace('http', 'ws')}/ws`, { headers: { origin: app.base } });
  await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); });
  const term = new Terminal({ cols: 110, rows: 34, scrollback: 2000, allowProposedApi: true });
  const events = [];
  let log = [];
  ws.on('message', (raw) => {
    const m = JSON.parse(raw);
    if (m.type === 'pty' && m.id === id) term.write(m.data);
    if (m.type === 'scrollback' && m.id === id) { term.reset(); term.write(m.data); }
    if (m.type === 'state') log = m.state.workers.find((w) => w.id === id)?.log || log;
    if (m.type === 'cli-cleared' || m.type === 'restored') events.push(m);
  });
  ws.send(JSON.stringify({ type: 'attach', id }));
  const write = (data) => ws.send(JSON.stringify({ type: 'input', id, data }));
  const rows = () => { const b = term.buffer.active, o = []; for (let i = b.baseY; i < b.baseY + term.rows; i++) o.push(b.getLine(i)?.translateToString(true) || ''); return o; };
  // 입력창 글(흐린 안내 문구 제외, 빈칸 제거). 입력창이 없으면 null
  const box = () => {
    const b = term.buffer.active, txt = rows(), rule = txt.map((t, i) => (/^\s*─{20,}/.test(t) ? i : -1)).filter((i) => i >= 0);
    if (rule.length < 2) return null;
    const [top, bottom] = rule.slice(-2), at = (txt[top + 1] || '').search(/[❯!]/);
    if (at < 0) return null;
    let s = '';
    for (let i = top + 1; i < bottom; i++) for (let x = i === top + 1 ? at + 1 : 0; x < 110; x++) { const c = b.getLine(b.baseY + i).getCell(x); if (c?.getChars().trim() && !c.isDim()) s += c.getChars(); }
    return s;
  };
  return { term, write, paste: (s) => write(`\x1b[200~${s}\x1b[201~`), rows, box, events, log: () => log, resize: (cols, n) => { term.resize(cols, n); ws.send(JSON.stringify({ type: 'resize', id, cols, rows: n })); }, close: () => ws.close() };
}

export async function until(fn, ms = 30_000, gap = 150) {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) return null; await sleep(gap); }
}

// 대화 기록에 남은 '보낸 글'(작업 중에 보내 CLI 대기열을 거친 글 포함)
export function transcriptPath(sessionId) {
  const dir = path.join(CLAUDE_DIR, 'projects');
  for (const d of fs.readdirSync(dir)) { const f = path.join(dir, d, `${sessionId}.jsonl`); if (fs.existsSync(f)) return f; }
  return null;
}
export function sentTexts(sessionId) {
  const f = sessionId && transcriptPath(sessionId);
  if (!f) return [];
  const out = [], flat = (c) => (typeof c === 'string' ? c : (c || []).filter((x) => x.type === 'text').map((x) => x.text).join('\n'));
  for (const l of fs.readFileSync(f, 'utf8').split('\n')) {
    let j; try { j = JSON.parse(l); } catch { continue; }
    if (j.type === 'user' && !j.isMeta && !j.isSidechain) { const t = flat(j.message?.content); if (t) out.push(t); }
    if (j.type === 'attachment' && j.attachment?.type === 'queued_command') out.push(flat(j.attachment.prompt));
  }
  return out;
}

export function suite(tag, only) {
  let pass = 0; const fails = [];
  return {
    async run(name, fn) {
      if (only && !name.startsWith(only)) return;
      const bad = [], ok = (label, v, detail) => { if (!v) bad.push(`${label}${detail === undefined ? '' : ` → ${JSON.stringify(detail)}`}`); };
      try { await fn(ok); } catch (e) { bad.push(e.stack || String(e)); }
      if (bad.length) { fails.push(name); console.log(`FAIL ${name}\n   ${bad.join('\n   ')}`); } else { pass++; console.log(`PASS ${name}`); }
    },
    done() { console.log(`== ${tag}: pass ${pass} / fail ${fails.length}`); return fails.length; },
  };
}
