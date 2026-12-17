// 화면 읽기 규칙 — 실제 CLI(v2.1.351)에서 받은 화면 표본(screens.json)과 손으로 만든 화면. node app/test/cli-screen/parser-test.mjs
import fs from 'node:fs';
import '../../public/cliscreen.js';
import { suite } from '../cli-draft/harness.mjs';
const { parse, seqOf } = globalThis.CliScreen;
const shots = JSON.parse(fs.readFileSync(new URL('./screens.json', import.meta.url), 'utf8'));
const t = suite('화면 읽기', process.argv[2]);
const shot = (n) => parse(shots[n].rows.map(([x, a]) => ({ t: x, a })), { alt: shots[n].alt });
const text = (s) => parse(s.split('\n').map((x) => ({ t: x })));
const R = '─'.repeat(110), labels = (p) => p.options.map((o) => o.label);

await t.run('P01 평소 입력창 · 자동 완성 목록은 카드가 아님', async (ok) => { for (const n of ['idle', 'agents', 'typing-model', 'typing-memory']) ok(n, shot(n) === null, shot(n)); });
const lists = {
  model: ['Default (recommended)', 'Opus 5.5', 'Fable 5.2', 'Sonnet 5.5', 'Haiku 5.5 ✔', 'More models'],
  rewind: ['Reply with only ok', '/plugin', '(current)'],
  export: ['Copy to clipboard', 'Save to file'],
  sandbox: ['Sandbox commands, with auto-allow', 'Sandbox commands, with regular permissions', '✔ No sandbox'],
  chrome: ['Install Chrome extension', 'Manage permissions (needs extension)', 'Reconnect extension (needs extension)', 'Turn on by default'],
  'full-resume': ['claude-code-slash-commands'],
};
for (const [n, want] of Object.entries(lists)) await t.run(`P02 목록 ${n}`, async (ok) => { const p = shot(n); ok('목록', p?.kind === 'list' && JSON.stringify(labels(p)) === JSON.stringify(want), p && labels(p)); ok('현재 줄 하나', p.options.filter((o) => o.on).length === 1); });
await t.run('P03 긴 목록 · 설정값', async (ok) => { const p = shot('config'); ok('18개 + 30개 더', p.options.length === 19 && p.more.down === 30, [p.options.length, p.more]); ok('값', p.options[0].desc === 'on' && labels(p).includes('Thinking mode'), p.options[0]); ok('검색칸', p.input); });
await t.run('P04 목록이 아닌 화면은 공통 카드', async (ok) => { for (const n of ['effort', 'fast', 'feedback', 'memory', 'help', 'stats', 'add-dir', 'mobile']) ok(n, shot(n)?.kind === 'screen', shot(n)?.kind); ok('입력칸', shot('add-dir').input && shot('feedback').input); ok('키', shot('effort').hints.map((h) => h.key).join() === '←/→,s,enter,esc,tab', shot('effort').hints); });

const perm = (cur = 1, cmd = 'rm a.txt') => `⏺ Bash(${cmd})\n  ⎿  Waiting…\n${R}\n Bash command\n\n ${cmd}\n\n Do you want to proceed?\n${[`1. Yes`, `2. Yes, and don't ask again for rm commands in\n      /tmp/project`, '3. No'].map((x, i) => ` ${i + 1 === cur ? '❯' : ' '} ${x}`).join('\n')}\n\n ${cur === 1 ? 'tab to amend · ' : ''}esc to cancel`;
await t.run('P05 권한 요청', async (ok) => {
  const p = text(perm());
  ok('선택지 3개', p.perm && p.options.length === 3 && p.options[2].label === 'No', labels(p));
  ok('꺾인 줄은 앞 선택지에', p.options[1].desc === '/tmp/project', p.options[1]);
  ok('줄만 옮기면 같은 화면', text(perm(2)).sig === p.sig && text(perm(2)).cur === 1);
  ok('명령이 다르면 다른 화면', text(perm(1, 'rm b.txt')).sig !== p.sig);
});
await t.run('P06 폴더 신뢰 확인', async (ok) => { const p = text(`${R}\n Accessing workspace:\n\n /tmp/x\n\n ❯ No, exit\n   Yes, I trust this folder\n\n enter to confirm · esc to cancel`); ok('두 개', JSON.stringify(labels(p)) === '["No, exit","Yes, I trust this folder"]' && p.cur === 0, p); });
await t.run('P07 가로선이 낀 질문 창', async (ok) => { const p = text(`${R}\n ☐ Color\n\nWhich color?\n\n  1. Red\n     Warm\n❯ 2. Blue\n     Cold\n  3. Type something.\n${R}\n  4. Chat about this\n\nEnter to select · ↑/↓ to navigate · Esc to cancel`); ok('읽지 못하면 공통 카드라도', p && (p.kind === 'screen' || p.options.length >= 3), p && labels(p)); ok('질문이 보임', p.title.includes('Color'), p?.title); });
await t.run('P08 ! 셸 모드', async (ok) => { const p = text(`hi\n${R}\n! ls\n${R}\n  ! for shell mode`); ok('셸', p?.shell && p.kind === 'screen', p); });
await t.run('P09 처음 보는 화면', async (ok) => { const p = text(`${R}\n  Brand new form\n\n  [ Ok ]   [ Later ]\n\n  ctrl+k to keep · ←/→ to move · enter to accept`); ok('공통 카드', p?.kind === 'screen' && p.title === 'Brand new form', p); ok('키', p.hints.map((h) => h.key).join() === 'ctrl+k,←/→,enter', p.hints); });
await t.run('P14 채워 넣는 폼은 목록이 아님', async (ok) => { const p = text(`${R}\n  MCP server requests your input\n\n  Which city?\n\n  ❯ City*:  Type something…\n\n    Accept    Decline\n\n  ↑/↓ to navigate · esc to cancel`); ok('공통 카드', p?.kind === 'screen' && p.input, p); const q = text(`${R}\n  Form\n\n    City*:  Seoul\n\n  ❯ Accept    Decline\n\n  ↑/↓ to navigate · esc to cancel`); ok('나란한 버튼', q?.kind === 'screen', q); });
await t.run('P10 빈 화면 · 곁질문 답 창', async (ok) => { ok('빈 화면', text('\n\n') === null); ok('btw', text(`${R}\n  /btw q\n\n  answer\n\n  ↑/↓ to scroll · f to fork · Esc to close`) === null); });
await t.run('P11 전체 화면 프로그램', async (ok) => ok('alt', parse([{ t: '# file' }, { t: '~' }], { alt: true })?.kind === 'alt'));
await t.run('P12 긴 글을 쓰는 중', async (ok) => ok('카드 아님', text(`${'  line\n'.repeat(20)}${R}\n  ⏸ manual mode on`) === null));
await t.run('P13 키 이름', async (ok) => { ok('ctrl+a', seqOf('ctrl+a') === '\x01'); ok('모르는 키', seqOf('opt+p') === null && seqOf('rm -rf') === null && seqOf('') === null); });
process.exit(t.done() ? 1 : 0);
