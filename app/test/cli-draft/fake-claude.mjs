#!/usr/bin/env node
// 입력창만 흉내 내는 가짜 Claude CLI. FAKE_CTL 파일(JSON)로 고장을 낸다:
//   dropEnter: Enter 를 무시할 횟수 · noClear: Ctrl+U/K 무시 · delay: 화면 그리기 지연(ms)
// 받은 글은 FAKE_OUT 파일에 한 줄씩(JSON) 쌓는다
import fs from 'node:fs';
import { readToken, TOKEN_HEADER } from '../../auth.js';

const { AGENT_MANAGER_WORKER: W, AGENT_MANAGER_PORT: PORT, FAKE_CTL, FAKE_OUT } = process.env;
const ctl = () => { try { return JSON.parse(fs.readFileSync(FAKE_CTL, 'utf8')); } catch { return {}; } };
const hook = (hook_event_name, more = {}) => fetch(`http://127.0.0.1:${PORT}/hook?w=${W}`, {
  method: 'POST', headers: { 'content-type': 'application/json', [TOKEN_HEADER]: readToken() || '' },
  body: JSON.stringify({ hook_event_name, session_id: `fake-${W}`, ...more }),
}).catch(() => {});

let box = '', dropped = 0, ctlKey = '';
const draw = () => {
  const rule = '─'.repeat(110);
  process.stdout.write(`\x1b[2J\x1b[H fake\r\n\r\n${rule}\r\n❯ ${box.split('\n').join('\r\n  ')}\r\n${rule}\r\n  fake mode`);
};
const redraw = () => { const d = ctl().delay; if (d) setTimeout(draw, d); else draw(); };
function submit() {
  const c = ctl(), key = JSON.stringify(c);
  if (key !== ctlKey) { ctlKey = key; dropped = 0; }
  if (dropped < (c.dropEnter || 0)) { dropped++; return; }
  const text = box;
  if (!text.trim()) return;
  box = '';
  fs.appendFileSync(FAKE_OUT, `${JSON.stringify(text)}\n`);
  hook('UserPromptSubmit', { prompt: text }).then(() => setTimeout(() => hook('Stop'), 400));
}
process.stdin.setRawMode(true);
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  for (let m; d; d = d.slice(m[0].length)) {
    m = d.match(/^\x1b\[200~([\s\S]*?)\x1b\[201~/);
    if (m) { box += m[1]; continue; }
    m = d.match(/^\x1b\[[0-9;]*[A-Za-z]/) || [d[0]];
    if (m[0].length > 1) continue;
    if (m[0] === '\r') submit();
    else if (m[0] === '\x15') { if (!ctl().noClear) box = box.slice(0, Math.max(0, box.lastIndexOf('\n'))); }
    else if (m[0] >= ' ' || m[0] === '\n') box += m[0];
  }
  redraw();
});
draw();
hook('SessionStart', { source: 'startup' });
