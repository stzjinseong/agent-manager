// 채팅 답의 diff 코드 블록 표시(줄 번호 · 바탕색 · 바뀐 글자) — node app/test/chat-diff/ui-test.mjs [mac]
import { startApp, until, sleep, ROOT } from '../cli-draft/harness.mjs';
import { open, tally, OUT } from '../chat-input/cdp.mjs';

const MAC = process.argv[2] === 'mac';
const T = tally(MAC ? 'CHATDIFF-MAC' : 'CHATDIFF-WIN');
const app = await startApp({ port: 7874, ptyPort: 7873 });
const { id } = await app.post('/api/workers', { name: 'diff-view', cwd: ROOT, args: '--model haiku', permissionMode: 'default' });
await until(async () => ['idle', 'done'].includes((await app.worker(id)).status), 60_000);
const b = await open({ port: MAC ? 9582 : 9581, profile: `${OUT}/prof-diff-${MAC ? 'mac' : 'win'}`, mac: MAC, size: '1280,1000' });
const { ev, cdp } = b;
await cdp('Page.navigate', { url: app.base + '/' });
await sleep(2500);
await ev(`select(${JSON.stringify(id)}); setChatOpen(true); 1`);
await sleep(800);

const NUMBERED = [
  '**② 종료 팝업 직전** (`ShowExitPopup`): 한 줄을 추가하고 로딩 검사는 지웁니다.',
  '```diff',
  '--- a/Assets/Scripts/Helper/BackButtonHelper.cs',
  '+++ b/Assets/Scripts/Helper/BackButtonHelper.cs',
  '@@ -63,9 +63,12 @@ private void ShowExitPopup()',
  ' {',
  '-    if (SimpleLoading.IsActive())',
  '-        return;',
  '     if (AppProc.Instance.IsProcGoToTitle)',
  '         return;',
  '-    if (PopupManager.Instance.PopupCount > 0)',
  '+    if (PopupManager.Instance.PopupCount > 1)',
  '         return;',
  '+    if (IsMainUILocked())',
  '+        return;',
  '+',
  '     ConfirmExit();',
  ' }',
  '```',
].join('\n');
const html = (md) => ev(`chatMd(${JSON.stringify(md)})`);
const q = (md, js) => ev(`(() => { const d = document.createElement('div'); d.innerHTML = chatMd(${JSON.stringify(md)}); ${js} })()`);

T.eq('```diff → diff 블록', await q(NUMBERED, `return !!d.querySelector('pre.cv-diff')`), true);
T.eq('위치 줄 있으면 줄 번호 표시', await q(NUMBERED, `return d.querySelector('pre.cv-diff').classList.contains('cv-diff-nonum')`), false);
T.eq('첫 줄 번호(원래 63 · 새 63)', await q(NUMBERED, `const r = d.querySelector('.cv-d-ctx'); return [...r.querySelectorAll('.cv-dn')].map((x) => x.textContent)`), ['63', '63']);
T.eq('넣은 줄 번호는 새 번호만', await q(NUMBERED, `const r = [...d.querySelectorAll('.cv-d-add')].at(-1); return [...r.querySelectorAll('.cv-dn')].map((x) => x.textContent)`), ['', '70']);
T.eq('줄 종류 개수(넣음 · 지움 · 그대로 · 위치 · 머리)', await q(NUMBERED, `return ['add', 'del', 'ctx', 'hunk', 'meta'].map((k) => d.querySelectorAll('.cv-d-' + k).length)`), [4, 3, 6, 1, 2]);
T.eq('짝지은 줄의 바뀐 글자만 강조(0 → 1)', await q(NUMBERED, `return [...d.querySelectorAll('mark.cv-dw')].map((m) => m.textContent)`), ['0', '1']);
T.eq('원문 그대로 복사용', await q(NUMBERED, `return d.querySelector('pre.cv-diff').dataset.raw.split('\\n').length`), 16);
T.eq('위치 줄에 숫자 없으면 번호 칸 숨김', await q('```diff\n@@ BackButtonHelper.cs · ShowExitPopup @@\n-    if (A)\n+    if (B)\n     return;\n```', `return d.querySelector('pre.cv-diff').classList.contains('cv-diff-nonum')`), true);
T.eq('언어 표시 없어도 diff 모양이면 diff', await q('```\n@@ -1,3 +1,3 @@\n a\n-b\n+c\n```', `return !!d.querySelector('pre.cv-diff')`), true);
T.eq('목록 모양 일반 코드는 diff 아님', await q('```\n- item one\n- item two\n- item three\n```', `return !!d.querySelector('pre.cv-diff')`), false);
T.eq('다른 언어 블록은 diff 아님', await q('```js\n-1 + 2\n+3\n-4\n```', `return !!d.querySelector('pre.cv-diff')`), false);
T.eq('글 속 태그는 글자로(실행 안 됨)', await q('```diff\n-<img src=x onerror="window.__x=1">\n+<b>ok</b>\n```', `return [d.querySelectorAll('img, b').length, d.querySelector('.cv-d-del .cv-dt').textContent]`), [0, '<img src=x onerror="window.__x=1">']);
T.eq('새 파일(--- /dev/null): 모든 줄 넣음, 새 번호 1부터', await q('```diff\n--- /dev/null\n+++ b/hello.js\n@@ -0,0 +1,2 @@\n+const a = 1;\n+console.log(a);\n```', `return [d.querySelectorAll('.cv-d-add').length, d.querySelectorAll('.cv-d-del').length, [...d.querySelector('.cv-d-add').querySelectorAll('.cv-dn')].map((x) => x.textContent)]`), [2, 0, ['', '1']]);
T.eq('지우는 파일(+++ /dev/null): 모든 줄 지움', await q('```diff\n--- a/old.js\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-const a = 1;\n-console.log(a);\n```', `return [d.querySelectorAll('.cv-d-add').length, d.querySelectorAll('.cv-d-del').length]`), [0, 2]);
T.eq('복사 버튼이 붙음', await q(NUMBERED, `return !!d.querySelector('.cv-codebox [data-copy="code"]')`), true);
// 실제 채팅 목록에 그려 보고 복사 버튼 동작
await ev(`(() => { const l = document.querySelector('#cv-list'); chatFlow(l).innerHTML = '<div class="cv-ev cv-a"><span class="cv-dot"></span><div class="cv-ai">' + chatMd(${JSON.stringify(NUMBERED)}) + '</div></div>'; l.scrollTop = 0; return 1; })()`);
await sleep(300);
await ev(`window.__copied = null; window.copyText = async (t) => { window.__copied = t; return true; }; document.querySelector('#cv-list .cv-diff').closest('.cv-codebox').querySelector('[data-copy="code"]').click(); 1`);
await sleep(200);
T.eq('복사하면 번호 없는 diff 원문', await ev(`window.__copied?.split('\\n')[2]`), '@@ -63,9 +63,12 @@ private void ShowExitPopup()');
await b.shot(`${OUT}/chatdiff-${MAC ? 'mac' : 'win'}-dark.png`);
await ev(`document.documentElement.dataset.theme = 'light'; 1`); await sleep(300);
await b.shot(`${OUT}/chatdiff-${MAC ? 'mac' : 'win'}-light.png`);
// 워커 시스템 지시에 diff 규칙이 자동으로 붙는다(--append-system-prompt) — 실제 워커가 diff 로 답하는지
const { execSync } = await import('node:child_process');
const pid = (await app.worker(id)).pid;
T.eq('워커 실행 인자에 diff 규칙', execSync(`ps -o command= -p ${pid}`, { encoding: 'utf8' }).includes('unified diff'), true);
const sid = async () => (await app.worker(id)).sessionId;
const ask = async (text) => { await app.post(`/api/workers/${id}/task`, { text, mode: 'now' }); await until(async () => (await app.worker(id)).status === 'working', 15000, 100); await until(async () => ['idle', 'done'].includes((await app.worker(id)).status), 120_000); await sleep(1500); };
await ask('This is a hypothetical file math.js (it is not in this repo, do not look for it). Lines 10-12:\n```js\nfunction add(a, b) {\n  return a + b;\n}\n```\nShow me how to change it so it also logs the result. Do not edit any file, just show the change.');
const last = await ev(`(chatData.items.filter((x) => x.k === 'a').at(-1) || {}).text || ''`);
console.log('   워커 답:', JSON.stringify(last).slice(0, 300));
T.eq('워커가 ```diff 로 답함', /```diff/.test(last), true);
T.eq('채팅에 diff 블록으로 그려짐', await ev(`!!document.querySelector('#cv-list pre.cv-diff')`), true);
await ask('Also show a brand-new hypothetical file greet.js (2 lines) that exports a greet(name) function. Do not create it, just show it.');
const last2 = await ev(`(chatData.items.filter((x) => x.k === 'a').at(-1) || {}).text || ''`);
console.log('   새 파일 답:', JSON.stringify(last2).slice(0, 300));
await ev(`document.documentElement.dataset.theme = ''; 1`); await sleep(300);
await b.shot(`${OUT}/chatdiff-${MAC ? 'mac' : 'win'}-real.png`);
T.eq('새 파일도 ```diff (--- /dev/null) 로 답함', /```diff[\s\S]*\/dev\/null/.test(last2), true);
T.eq('콘솔 오류 없음', b.logs, []);
b.close();
await app.close();
process.exit(T.done() ? 1 : 0);
