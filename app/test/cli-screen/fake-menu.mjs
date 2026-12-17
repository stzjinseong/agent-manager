#!/usr/bin/env node
// 선택창을 띄우는 가짜 Claude CLI. 처음엔 폴더 신뢰 확인이 뜨고, 입력창에 '/이름' 을 넣으면 아래 창이 뜬다. 받은 키는 FAKE_OUT 에 쌓는다.
// FAKE_CTL(JSON): stuck 방향키 무시 · swap 첫 방향키에 다른 권한 창으로 바뀜
import fs from 'node:fs';
import { readToken, TOKEN_HEADER } from '../../auth.js';
const { AGENT_MANAGER_WORKER: W, AGENT_MANAGER_PORT: PORT, FAKE_CTL, FAKE_OUT } = process.env;
const ctl = () => { try { return JSON.parse(fs.readFileSync(FAKE_CTL, 'utf8')); } catch { return {}; } };
const out = (o) => fs.appendFileSync(FAKE_OUT, `${JSON.stringify(o)}\n`);
const hook = (hook_event_name, more = {}) => fetch(`http://127.0.0.1:${PORT}/hook?w=${W}`, {
  method: 'POST', headers: { 'content-type': 'application/json', [TOKEN_HEADER]: readToken() || '' },
  body: JSON.stringify({ hook_event_name, session_id: `fake-${W}`, ...more }),
}).catch(() => {});
const perm = (cmd) => ({ head: [' Bash command', '', ` ${cmd}`, '', ' Do you want to proceed?'], pad: ' ', num: true, opts: ['Yes', "Yes, and don't ask again for rm", 'No'], foot: ' tab to amend · ctrl+x r to report unwanted prompt · esc to cancel', name: cmd });
const MENUS = {
  trust: { head: [' Accessing workspace:', '', ' /tmp/x'], pad: ' ', opts: ['No, exit', 'Yes, I trust this folder'], foot: ' enter to confirm · esc to cancel' },
  list: { head: ['  Pick one'], pad: '  ', opts: ['Alpha', 'Beta', 'Gamma', 'Delta'], foot: '  ↑/↓ to navigate · s to use once · enter to save · esc to cancel' },
  long: { head: ['  Long list'], pad: '  ', view: 6, opts: Array.from({ length: 30 }, (_, i) => `Item ${i + 1}`), foot: '  ↑/↓ to navigate · enter to select · esc to close' },
  tall: { head: ['  Tall list'], pad: '  ', opts: Array.from({ length: 34 }, (_, i) => `Row ${i + 1}`), foot: '  ↑/↓ to navigate · enter to select · esc to close' },
  perm: perm('rm a.txt'),
  form: { head: ['  Brand new form', '', '  Level  ──▲───  low   high', '', '  See https://example.com/docs', '', '  Name', '  > '], text: true, foot: '  ←/→ to adjust · ctrl+k to keep · enter to accept · esc to cancel' },
};
let menu = null, cur = 0, box = '', typed = '';
const draw = () => {
  const rule = '─'.repeat(110), L = [];
  if (menu) {
    L.push('❯ /menu', rule, ...menu.head.map((h) => (h === '  > ' ? `  > ${typed}` : h)), '');
    if (menu.opts) {
      const v = menu.view || menu.opts.length, from = Math.min(Math.max(0, cur - v + 1), menu.opts.length - v);
      if (from) L.push(`${menu.pad}  ↑ ${from} more`);
      for (let i = from; i < from + v; i++) L.push(`${menu.pad}${i === cur ? '❯' : ' '} ${menu.num ? `${i + 1}. ` : ''}${menu.opts[i]}`);
      if (from + v < menu.opts.length) L.push(`${menu.pad}  ↓ ${menu.opts.length - from - v} more`);
      L.push('');
    }
    L.push(menu.num && cur ? ' esc to cancel' : menu.foot);
  } else L.push(' fake', '', rule, `❯ ${box}`, rule, '  fake mode');
  process.stdout.write(`\x1b[2J\x1b[H${L.join('\r\n')}`);
};
const open = (m) => { menu = m; cur = 0; typed = ''; if (m.num) hook('PermissionRequest', { tool_name: 'Bash', tool_input: { command: m.name } }); };
function close(o) {
  const was = menu; out(o); menu = null;
  if (was === MENUS.trust) { if (o.pick !== MENUS.trust.opts[1]) process.exit(0); hook('SessionStart', { source: 'startup' }); } else if (was.num) hook('Stop');
}
process.stdin.setRawMode(true);
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  for (let m; d; d = d.slice(m[0].length)) {
    m = d.match(/^\x1b\[200~([\s\S]*?)\x1b\[201~/);
    if (m) { if (!menu) box += m[1]; continue; }
    m = d.match(/^\x1b\[[0-9;]*[A-Za-z]/) || [d[0]];
    const k = m[0];
    if (menu) {
      if (k === '\x1b[A' || k === '\x1b[B') {
        const c = ctl();
        if (c.swap && menu.num) { open(perm('rm -rf everything')); continue; }
        if (!c.stuck && menu.opts) cur = (cur + (k === '\x1b[B' ? 1 : -1) + menu.opts.length) % menu.opts.length;
      } else if (k === '\r') close({ pick: menu.opts ? menu.opts[cur] : typed, name: menu.name });
      else if (k === '\x1b') close({ esc: true });
      else if (menu.text && k === '\x7f') typed = typed.slice(0, -1);
      else if (menu.text && k >= ' ' && k.length === 1) typed += k;
      else out({ key: k });
    } else if (k === '\r') { const t = box.trim(); box = ''; if (MENUS[t.slice(1)]) open(MENUS[t.slice(1)]); else if (t) { out({ text: t }); hook('UserPromptSubmit', { prompt: t }).then(() => setTimeout(() => hook('Stop'), 300)); } }
    else if (k === '\x15' || k === '\x0b') box = '';
    else if (k >= ' ' && k.length === 1) box += k;
  }
  draw();
});
open(MENUS.trust);
draw();
