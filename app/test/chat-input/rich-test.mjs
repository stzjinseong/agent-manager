// 서식 보기(richinput.js) 실앱 통합 TC — 쓰기 API 는 모두 가로채 실제 워커로는 아무것도 보내지 않는다. 실행: node rich-test.mjs [mac]
import fs from 'node:fs';
import { open, tally, sleep, HERE, PUB, OUT } from './cdp.mjs';
const MAC = process.argv[2] === 'mac';
const b = await open({ port: MAC ? 9352 : 9351, profile: `${OUT}/prof-app-${MAC ? 'mac' : 'win'}`, mac: MAC });
const { ev, key, type, cdp } = b;
const T = tally(MAC ? 'APP-MAC' : 'APP-WIN');
const M = MAC ? 4 : 2, SH = 8, ALT = 1, CTRL = 2, META = 4;
await cdp('Page.navigate', { url: 'http://127.0.0.1:7788/' });
await sleep(2500);
// 서버를 재시작하기 전이면 새 파일이 404 — 직접 넣는다
if (!(await ev('!!window.Tiptap'))) await ev(fs.readFileSync(`${PUB}/vendor/tiptap.min.js`, 'utf8') + ';1');
if (!(await ev('!!window.richInput'))) await ev(fs.readFileSync(`${PUB}/richinput.js`, 'utf8') + ';1');
// 쓰기 API · 업로드 가로채기(보내려던 글만 기록)
const STUB = () => ev(`(() => { window.__sent = []; window.__calls = []; const orig = api;
  api = async (url, body) => { if (body === undefined) return orig(url); __calls.push(url); if (/\\/task$/.test(url)) { __sent.push(body.text); await new Promise(r => setTimeout(r, window.__delay || 0)); return { ok: true }; } if (url === '/api/memos') { if (body.op === 'add') __sent.push('MEMO:' + body.text); return { ok: true }; } return {}; };
  uploadFile = async (f) => 'C:\\\\tmp\\\\' + f.name; return 1; })()`);
await STUB();
const wid = await ev(`(state.workers.find(w=>w.status!=='exited')||state.workers[0])?.id`);
await ev(`select(${JSON.stringify(wid)}); setChatOpen(true); 1`);
await sleep(1200);
await ev('loadMdLibs()');
await ev(`try { localStorage.removeItem('am.keys'); } catch {} keySet = '2'; 1`);
await ev(`richInput.set(false, false).then(() => 1)`);

const val = () => ev('chatForm.text.value');
const sent = () => ev('__sent.at(-1)');
const nSent = () => ev('__sent.length');
const types = () => ev(`(() => { const o=[]; richInput.editor.state.doc.descendants(n => { if (!n.isText) o.push(n.type.name + (n.attrs.checked !== undefined ? '(' + n.attrs.checked + ')' : '')); }); return o.join(','); })()`);
const clear = async () => { await ev(`chatForm.text.value = ''; chatForm.text.dispatchEvent(new Event('input', { bubbles: true })); chatForm.text.focus(); 1`); await sleep(30); };
const setv = (v, s) => ev(`(() => { const t = chatForm.text; t.value = ${JSON.stringify(v)}; t.dispatchEvent(new Event('input', { bubbles: true })); t.focus(); t.setSelectionRange(${s ?? 'null'} ?? t.value.length, ${s ?? 'null'} ?? t.value.length); return 1; })()`);
const enter = (mods = 0) => key('Enter', mods);

// ---- 1. 켜고 끄기 ----
await setv('켜기 전 글\n- [ ] 할 일');
await ev(`document.querySelector('[data-mf=rich]').click()`); await sleep(400);
T.eq('켜기 → 편집기 보임', await ev(`richInput.on && !!document.querySelector('.cv-rich-ed') && getComputedStyle(chatForm.text).display === 'none'`), true);
T.eq('켜기 → 쓰던 글 그대로', await val(), '켜기 전 글\n- [ ] 할 일');
T.eq('켜기 → 체크박스로 보임', await types(), 'paragraph,taskList,taskItem(false),paragraph');
T.eq('켜기 → 설정(기본 켬이라 지움)', await ev(`localStorage.getItem('am.richInput')`), null);
T.eq('켜면 버튼은 마크다운으로 보기', await ev(`document.querySelector('[data-mf=rich] span').textContent`), '마크다운으로 보기');
T.eq('미리 보기 버튼 없음', await ev(`document.querySelectorAll('[data-mf=prev], .cv-prev').length`), 0);
await ev(`document.querySelector('[data-mf=rich]').click()`); await sleep(200);
T.eq('끄기 → textarea 로', await ev(`!richInput.on && getComputedStyle(chatForm.text).display !== 'none' && !document.querySelector('.cv-rich-ed')`), true);
T.eq('끄기 → 글 그대로', await ev('chatForm.text.value'), '켜기 전 글\n- [ ] 할 일');
T.eq('끄기 → 설정 0', await ev(`localStorage.getItem('am.richInput')`), '0');
T.eq('끄면 버튼은 서식으로 보기', await ev(`document.querySelector('[data-mf=rich] span').textContent`), '서식으로 보기');
await ev(`document.querySelector('[data-mf=rich]').click()`); await sleep(300);

// ---- 2. 보내는 글 = 쓴 글 (전송 키 세트 2: Enter 전송) ----
const SEND = [
  ['한 줄', '한 줄'], ['경로 C:\\Users\\_x\\*.js', '경로 C:\\Users\\_x\\*.js'], ['a_b __init__ *.js <div>&amp;', 'a_b __init__ *.js <div>&amp;'],
  ['/model opus', '/model opus'], ['끝 \\', '끝 \\'], ['😀 이모지', '😀 이모지'],
];
for (const [inp, want] of SEND) { await clear(); await type(inp); await enter(); await sleep(150); T.eq(`전송 글 ${JSON.stringify(inp)}`, await sent(), want); }
T.eq('보낸 뒤 입력칸 비움', await val(), '');
await clear(); await type('[]할 일'); await enter(); await sleep(150); T.eq('체크박스 전송', await sent(), '- [ ] 할 일');
await clear(); await type('- [ ] 원인'); await enter(SH); await type('테스트'); await enter(SH); await type('커밋'); await enter(); await sleep(150);
T.eq('Shift+Enter 목록 이어서 전송', await sent(), '- [ ] 원인\n- [ ] 테스트\n- [ ] 커밋');
await clear(); await type('1. a'); await enter(SH); await type('b'); await enter(SH); await enter(SH); await type('끝'); await enter(); await sleep(150);
T.eq('번호 목록 · 빈 항목 = 목록 끝', await sent(), '1. a\n2. b\n끝');
await clear(); await type('## 제목'); await enter(SH); await type('**굵게** 와 `코드` ~~취소~~'); await enter(SH); await type('> 인용'); await enter(); await sleep(150);
T.eq('제목 · 굵게 · 코드 · 취소 · 인용 전송', await sent(), '## 제목\n**굵게** 와 `코드` ~~취소~~\n> 인용');
await clear(); await type('```'); await enter(SH); await type('a = 1'); await enter(SH); await type('b = 2'); await enter(); await sleep(150);
T.eq('코드 블록 안 Shift+Enter = 줄바꿈 · Enter = 전송', await sent(), '```\na = 1\nb = 2\n```');
// 코드 블록 마지막 줄 ↓ : Backlog 목록 대신 블록 밖으로(Backlog 가 비면 목록이 안 떠 확인이 안 되므로 하나 넣어 둔다)
// 서버 상태가 오면 state 가 통째로 바뀌어 지워지므로 ↓ 직전마다 넣는다
const memo = () => ev(`(() => { const w = state.workers.find((x) => x.id === selected); state.memos = { ...state.memos, [w.name]: [{ text: 'TC 백로그' }] }; return 1; })()`);
await clear(); await type('```'); await type('a'); await memo(); await key('ArrowDown'); await sleep(80);
T.eq('코드 블록 ↓ → Backlog 안 뜸', await ev('blBox.hidden'), true);
await type('b'); T.eq('코드 블록 ↓ → 블록 밖 줄', await val(), '```\na\n```\nb');
await memo(); await key('ArrowDown'); await sleep(80); T.eq('블록 밖 마지막 줄 ↓ → Backlog', await ev('blBox.hidden'), false);
await key('Escape'); await clear();
await clear(); await type('a'); await enter(CTRL); await type('b'); await enter(); await sleep(150); T.eq('Ctrl+Enter 개행', await sent(), 'a\nb');
await clear(); const n0 = await nSent(); await type('x'); await enter(ALT); await enter(META); await sleep(150);
T.eq('Alt · ⌘+Enter 는 아무 일도 안 함', [await nSent() - n0, await val()], [0, 'x']);
await clear(); const n1 = await nSent(); await enter(); await sleep(150); T.eq('빈 입력 Enter 는 전송 안 함', await nSent() - n1, 0);

// ---- 3. 키 세트 1: Enter 개행 · Alt(⌘)+Enter 전송 ----
await ev(`keySet = '1'; 1`);
await clear(); await type('- a'); await enter(); await type('b'); await enter(MAC ? META : ALT); await sleep(150);
T.eq('키 세트 1: Enter 목록 이어가기 · Alt/⌘+Enter 전송', await sent(), '- a\n- b');
await ev(`keySet = '2'; 1`);

// ---- 4. 한글 조합 ----
const compose = async (seq) => { for (const t of seq) await cdp('Input.imeSetComposition', { text: t, selectionStart: t.length, selectionEnd: t.length }); };
await clear(); await type('안녕 ');
await compose(['ㅎ', '하', '한']);
let n2 = await nSent();
await key('Enter', 0, { vk: 229, key: 'Enter', text: '' }); // 조합 중 Enter(229)
await cdp('Input.insertText', { text: '한' }); // 확정
await sleep(150);
T.eq('조합 중 Enter → 확정 글자까지 한 번 전송', [await nSent() - n2, await sent()], [1, '안녕 한']);
await clear(); await type('맥 ');
await compose(['ㄱ', '그', '글']);
n2 = await nSent();
await key('Enter', 0, { vk: 229, key: 'Enter', text: '' }); await cdp('Input.insertText', { text: '글' }); await enter(); // 맥 Chrome: 229 뒤 Enter 한 번 더
await sleep(200);
T.eq('맥식 이중 Enter → 한 번만 전송', [await nSent() - n2, await sent()], [1, '맥 글']);
T.eq('이중 Enter 뒤 입력칸 비었고 줄 안 생김', await val(), '');
await clear(); await type('- [ ] ');
await compose(['ㅎ', '하', '할']); await cdp('Input.insertText', { text: '할' });
await key('Enter', SH); await type('다음'); T.eq('체크박스 안 조합 뒤 Shift+Enter', await val(), '- [ ] 할\n- [ ] 다음');

// ---- 5. 툴바 · 단축키(서식 보기 안) ----
await setv('hello world', 6); await ev(`chatForm.text.setSelectionRange(6, 11); 1`); await key('KeyB', M);
T.eq('Ctrl/⌘+B 굵게', await val(), 'hello **world**'); T.eq('굵게로 보임', await ev(`richInput.editor.getHTML()`), '<p>hello <strong>world</strong></p>');
await key('KeyB', M); T.eq('다시 누르면 풂', await val(), 'hello world');
await setv('a\nb'); await ev(`chatForm.text.setSelectionRange(0, 3); 1`); await key('Digit9', M | SH); T.eq('체크리스트 단축키', await val(), '- [ ] a\n- [ ] b');
await setv('x'); await ev(`document.querySelector('[data-mf=quote]').click()`); T.eq('툴바 인용', await val(), '> x');
await setv('see auth.js', 4); await ev(`chatForm.text.setSelectionRange(4, 11); 1`); await key('KeyE', M); T.eq('인라인 코드', await val(), 'see `auth.js`');
await setv('제목'); await ev(`document.querySelector('[data-mf=h]').click()`); T.eq('툴바 제목', await val(), '## 제목');
await setv('hello world'); await ev(`chatForm.text.setSelectionRange(6, 11); 1`); await key('KeyB', M); await key('KeyZ', M);
T.eq('Ctrl/⌘+Z 되돌리기', await val(), 'hello world');

// ---- 6. 붙여넣기 ----
const paste = (t, html) => ev(`(() => { const dt = new DataTransfer(); ${t != null ? `dt.setData('text/plain', ${JSON.stringify(t)});` : ''} ${html ? `dt.setData('text/html', ${JSON.stringify(html)});` : ''} document.querySelector('.cv-rich-ed').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); return 1; })()`);
await clear(); await paste('화면\t증상\n로그인\t흰 화면\n'); T.eq('엑셀 → 표(다음 줄로)', await val(), '| 화면 | 증상 |\n| --- | --- |\n| 로그인 | 흰 화면 |\n');
T.eq('표 제안 띠', await ev(`!document.querySelector('.cv-pbar').hidden`), true);
await ev(`document.querySelector('.cv-pbar [data-pb=do]').click()`); T.eq('표 원래대로', await val(), '화면\t증상\n로그인\t흰 화면\n');
const LOG = '[12:03:41] ERROR Login failed\n    at verify (auth.js:88:13)\n    at handler (server.js:2912:5)';
await setv('봐 주세요 '); await paste(LOG); T.eq('로그 그대로', await val(), '봐 주세요 ' + LOG);
await ev(`document.querySelector('.cv-pbar [data-pb=do]').click()`); T.eq('로그 → 코드 블록', await val(), '봐 주세요 \n```\n' + LOG + '\n```');
T.eq('코드 블록으로 보임', (await types()).includes('codeBlock'), true);
await setv('배포 문서'); await ev(`chatForm.text.setSelectionRange(0, 5); 1`); await paste('https://example.com/d'); T.eq('선택 후 URL → 링크 글', await val(), '[배포 문서](https://example.com/d)');
await setv('앞 뒤', 2); await paste('가\n\n나\n- 다'); T.eq('여러 줄 붙여넣기 = textarea 와 같은 글', await val(), '앞 가\n\n나\n- 다뒤');
await setv('a'); await paste('한 줄 붙여넣기'); T.eq('한 줄 붙여넣기', await val(), 'a한 줄 붙여넣기');
await setv('a'); await paste(null, '<b>굵게</b><img src=x>'); T.eq('HTML 만 있는 붙여넣기는 무시', await val(), 'a');
await setv('a'); await paste('**굵게** \\_x', '<b>굵게</b>'); T.eq('HTML 이 있어도 글(text/plain)로', await val(), 'a**굵게** \\_x');
await setv('사진 '); await ev(`(() => { const dt = new DataTransfer(); dt.items.add(new File(['x'], 'a.png', { type: 'image/png' })); document.querySelector('.cv-rich-ed').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); return 1; })()`);
await sleep(300); T.eq('그림 붙여넣기 → 경로', await val(), '사진 C:\\tmp\\a.png ');

// ---- 7. 다른 코드가 바꾸는 값 · 커서 ----
await setv('> 인용 넣기\n\n', 9); T.eq('인용 넣기(물어보기) 형태', await types(), 'blockquote,paragraph,paragraph,paragraph');
T.eq('커서 위치 옮기기', await ev('chatForm.text.selectionStart'), 9);
await setv('C:\\a b'); await ev(`insertAtCursor(chatForm.text, 'D:\\\\x.png'); 1`); T.eq('insertAtCursor', await val(), 'C:\\a b D:\\x.png ');
const RT = ['', 'a\n\nb', '- [ ] a\n- [x] b', '* a', '1) a', '```\nx\n```', '> a\n> b', '## h', '   공백', '\\_x', '- a\n  - b', '```\n열고 안 닫음', '| a |\n| --- |'];
for (const s of RT) { await setv(s); T.eq(`값 넣고 읽기 ${JSON.stringify(s)}`, await val(), s); }

// ---- 8. 앱 기능 연결 ----
await clear(); await type('/');
await sleep(600);
const slashOpen = await ev(`!document.querySelector('#cv-slash').hidden`);
T.eq('/ → 명령 목록', slashOpen, true);
if (slashOpen) {
  await key('Escape'); await sleep(100);
  T.eq('Esc → 목록만 닫힘(중단 API 안 부름)', [await ev(`document.querySelector('#cv-slash').hidden`), await ev(`__calls.some(u => /interrupt/.test(u))`)], [true, false]);
}
await clear(); await key('ArrowUp'); await sleep(200);
T.eq('빈 입력 ↑ → 지난 지시 목록', await ev(`!!document.querySelector('.cv-hist:not([hidden]), #cv-hist:not([hidden])') || histMenu.open`), true);
if (await ev('histMenu.open')) { await key('Enter'); await sleep(100); T.eq('지난 지시 채우기', (await val()).length > 0, true); }
await setv('첫 줄\n둘째 줄'); await key('ArrowUp', 0, { commands: ['moveUp'] }); await sleep(100);
T.eq('둘째 줄에서 ↑ 는 위로 이동(목록 안 뜸)', await ev('histMenu.open'), false);
await clear(); await type('x'); await key('Tab'); T.eq('Tab → 보내기 버튼', await ev(`document.activeElement?.dataset?.send`), 'now');
await ev(`chatForm.text.focus(); 1`); T.eq('focus() → 편집기', await ev(`isChatInput(document.activeElement) && document.activeElement !== chatForm.text`), true);
await setv('글 있음'); await key('Escape'); await sleep(100); T.eq('글 있을 때 Esc 는 중단 안 함', await ev(`__calls.some(u => /interrupt/.test(u))`), false);
await clear(); await type('메모로'); await ev(`document.querySelector('[data-send=memo]').click()`); await sleep(200); T.eq('Backlog 버튼', await sent(), 'MEMO:메모로');
await ev(`window.__delay = 400; 1`); await clear(); await type('느린 전송'); await enter(); await sleep(100);
T.eq('보내는 중엔 편집 잠금', await ev('richInput.editor.isEditable'), false);
await sleep(500); T.eq('보낸 뒤 잠금 풂', await ev('richInput.editor.isEditable'), true); await ev(`window.__delay = 0; 1`);
// 워커별 초안
const w2 = await ev(`state.workers.filter(w => w.id !== ${JSON.stringify(wid)})[0]?.id || null`);
if (w2) {
  await setv('- [ ] A 워커 초안');
  await ev(`select(${JSON.stringify(w2)}); 1`); await sleep(400); const other = await val();
  await ev(`select(${JSON.stringify(wid)}); 1`); await sleep(400);
  T.eq('워커 바꿨다 돌아오면 초안 그대로', await val(), '- [ ] A 워커 초안'); T.eq('다른 워커 입력칸은 따로', other !== '- [ ] A 워커 초안', true);
}
await setv('- [ ] 누르기'); await ev(`document.querySelector('.cv-rich-ed ul[data-type=taskList] input').click(); 1`); await sleep(100);
T.eq('체크박스 누르면 [x]', await val(), '- [x] 누르기');
T.eq('체크박스는 글 앞(같은 줄)', await ev(`(() => { const li = document.querySelector('.cv-rich-ed ul[data-type=taskList] > li'); const a = li.querySelector('input').getBoundingClientRect(), t = li.querySelector('p').getBoundingClientRect(); return a.right <= t.left && Math.abs(a.top - t.top) < 12; })()`), true);
T.eq('가로 스크롤 없음', await ev(`(() => { const e = document.querySelector('.cv-rich-ed'); return e.scrollWidth <= e.clientWidth; })()`), true);
// ---- 9. 복사 · 긴 글 · 화면 ----
const COPY = '## 제목\n- [ ] 할 일\n- [x] 끝\n**굵게** `코드` C:\\a\\_b\n> 인용\n```\nx\n```';
await setv(COPY);
T.eq('전체 복사 = 마크다운 그대로', await ev(`(() => { const e = richInput.editor; e.commands.selectAll(); const sl = e.state.selection.content(); return e.view.someProp('clipboardTextSerializer', f => f(sl, e.view)); })()`), COPY);
T.eq('일부 복사(글 조각)', await ev(`(() => { const e = richInput.editor; chatForm.text.setSelectionRange(${COPY.indexOf('할')}, ${COPY.indexOf('할') + 4}); const sl = e.state.selection.content(); return e.view.someProp('clipboardTextSerializer', f => f(sl, e.view)); })()`), '할 일');
const BIG = Array.from({ length: 3000 }, (_, i) => (i % 3 === 0 ? `- [ ] 항목 ${i} **굵게** C:\\x\\_${i}` : i % 3 === 1 ? `일반 줄 ${i} \`code\`` : `> 인용 ${i}`)).join('\n');
const t0 = await ev(`(() => { const a = performance.now(); chatForm.text.value = ${JSON.stringify(BIG)}; return performance.now() - a; })()`);
T.eq('3000줄 불러오기 왕복', await val(), BIG);
await ev(`chatForm.text.focus(); chatForm.text.setSelectionRange(chatForm.text.value.length, chatForm.text.value.length); 1`);
const t1 = await ev(`(async () => { const a = performance.now(); for (let i = 0; i < 20; i++) richInput.editor.commands.insertContent('가'); return (performance.now() - a) / 20; })()`);
console.log(`   3000줄 불러오기 ${Math.round(t0)}ms · 글자 하나 입력 평균 ${t1.toFixed(1)}ms`);
T.eq('3000줄에서 글자 입력 50ms 이내', t1 < 50, true);
T.eq('3000줄 + 입력 뒤 글', await val(), BIG + '가'.repeat(20));
await setv('## 로그인 버그 수정\n`auth.js` 에서 **만료 비교**가 틀린 듯. ~~캐시 문제~~ 아님\n- [x] 로그 확인\n- [ ] 원인 찾기\n- [ ] 테스트 추가\n1. 재현\n2. 수정\n> 지난번엔 캐시 문제였음\n```\n[12:03:41] ERROR Login failed\n    at verify (auth.js:88:13)\n```');
await sleep(200); await b.shot(`${OUT}/app-rich-dark${MAC ? '-mac' : ''}.png`);
await ev(`document.documentElement.dataset.theme = 'light'; 1`); await sleep(200); await b.shot(`${OUT}/app-rich-light${MAC ? '-mac' : ''}.png`);
await ev(`delete document.documentElement.dataset.theme; 1`);
// 새로고침해도 켜진 상태 · 초안 유지
await setv('새로고침 초안 **굵게**'); await sleep(700);
await cdp('Page.reload'); await sleep(2500); await STUB();
if (!(await ev('!!window.Tiptap'))) { await ev(fs.readFileSync(`${PUB}/vendor/tiptap.min.js`, 'utf8') + ';1'); if (!(await ev('!!window.richInput'))) await ev(fs.readFileSync(`${PUB}/richinput.js`, 'utf8') + ';1'); }
await sleep(800);
T.eq('새로고침 → 서식 보기 켜진 채', await ev('richInput.on'), true);
await ev(`select(${JSON.stringify(wid)}); setChatOpen(true); 1`); await sleep(800);
T.eq('새로고침 → 초안 복원', await val(), '새로고침 초안 **굵게**');
await b.shot(`${OUT}/app-rich${MAC ? '-mac' : ''}.png`);
// 끄고 나면 예전 입력칸 그대로(서식 TC 일부)
await ev(`richInput.set(false); 1`); await sleep(200);
await ev(`(() => { const t = chatForm.text; t.value = 'hello world'; t.focus(); t.setSelectionRange(6, 11); return 1; })()`); await key('KeyB', M);
T.eq('끈 뒤 textarea 굵게', await ev('chatForm.text.value'), 'hello **world**');
await ev(`chatForm.text.value = ''; chatGrow(); 1`);
await ev(`localStorage.removeItem('am.richInput'); 1`);

const f = T.done();
if (b.logs.length) console.log(b.logs.slice(0, 10).join('\n'));
b.close(); process.exit(f ? 1 : 0);
