// 작은 CDP 도우미 — headless Chrome 하나를 띄우고 페이지를 조작한다
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const require = createRequire(new URL('../../../package.json', import.meta.url));
// 경로: 이 폴더 · 앱 public · 결과(스크린샷 · 브라우저 프로필)는 임시 폴더. Chrome 경로는 CHROME 환경변수로 바꿀 수 있다
export const HERE = path.dirname(fileURLToPath(import.meta.url)).replace(/\\/g, '/');
export const PUB = path.resolve(HERE, '../../public').replace(/\\/g, '/');
export const OUT = path.join(os.tmpdir(), 'am-chat-input-test').replace(/\\/g, '/');
fs.mkdirSync(OUT, { recursive: true });
export const CHROME = process.env.CHROME || (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'C:/Program Files/Google/Chrome/Application/chrome.exe');
const WebSocket = require('ws');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function open({ port, profile, mac = false, size = '1280,900' }) {
  const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--allow-file-access-from-files', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, `--window-size=${size}`, 'about:blank'], { stdio: 'ignore' });
  let ws;
  for (let i = 0; i < 60; i++) { try { const t = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === 'page'); ws = new WebSocket(t.webSocketDebuggerUrl); break; } catch { await sleep(250); } }
  await new Promise((r) => ws.on('open', r));
  let id = 0; const pend = new Map(); const logs = [];
  ws.on('message', (m) => { const d = JSON.parse(m); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } if (d.method === 'Runtime.exceptionThrown') logs.push('EXC ' + JSON.stringify(d.params.exceptionDetails).slice(0, 300)); if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') logs.push('ERR ' + d.params.args.map((a) => a.value ?? a.description).join(' ').slice(0, 300)); });
  const cdp = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  if (mac) await cdp('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', platform: 'MacIntel', userAgentMetadata: { brands: [{ brand: 'Chromium', version: '131' }], fullVersion: '131.0.0.0', platform: 'macOS', platformVersion: '14.0.0', architecture: 'arm', model: '', mobile: false } });
  await cdp('Page.enable'); await cdp('Runtime.enable');
  const ev = async (expr) => { const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 500)); return r.result?.result?.value; };
  const VK = { Enter: 13, Backspace: 8, Tab: 9, Escape: 27, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, Home: 36, End: 35, Period: 190, Slash: 191 };
  const keyOf = (code) => (code.startsWith('Key') ? code.slice(3).toLowerCase() : code.startsWith('Digit') ? code.slice(5) : code === 'Period' ? '.' : code === 'Slash' ? '/' : code);
  const vkOf = (code) => VK[code] ?? (code.startsWith('Key') ? code.charCodeAt(3) : code.startsWith('Digit') ? code.charCodeAt(5) : 0);
  // mods: Alt=1 Ctrl=2 Meta=4 Shift=8
  async function key(code, mods = 0, opt = {}) {
    const key = opt.key ?? keyOf(code), text = opt.text ?? (code === 'Enter' && !(mods & 7) ? '\r' : undefined);
    await cdp('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', code, key, windowsVirtualKeyCode: opt.vk ?? vkOf(code), modifiers: mods, text, unmodifiedText: text, commands: opt.commands || [] });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', code, key, windowsVirtualKeyCode: opt.vk ?? vkOf(code), modifiers: mods });
  }
  const type = async (s) => { for (const ch of s) await cdp('Input.insertText', { text: ch }); };
  const shot = async (file) => { const r = await cdp('Page.captureScreenshot'); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };
  const close = () => { try { ws.close(); } catch {} chrome.kill(); };
  return { cdp, ev, key, type, shot, close, logs };
}
export function tally(tag) {
  let pass = 0, fail = 0; const fails = [];
  const eq = (name, got, want) => {
    const g = typeof got === 'string' ? got : JSON.stringify(got), w = typeof want === 'string' ? want : JSON.stringify(want);
    if (g === w) { pass++; } else { fail++; fails.push(name); console.log(`FAIL [${tag}] ${name}\n   got : ${JSON.stringify(got)}\n   want: ${JSON.stringify(want)}`); }
  };
  const done = () => { console.log(`== ${tag}: pass ${pass} / fail ${fail}`); return fail; };
  return { eq, done, fails };
}
