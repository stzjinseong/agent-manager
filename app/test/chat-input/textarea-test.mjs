// 채팅 입력칸 서식(mdinput.js · 서식 보기 꺼짐) 실앱 TC — 전송은 하지 않는다. 실행: node textarea-test.mjs [mac]
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { PUB, OUT, CHROME } from './cdp.mjs';
const require = createRequire(new URL('../../../package.json', import.meta.url));
const WebSocket = require('ws');
const MAC = process.argv[2] === 'mac';
const DIR = OUT;
const PORT = MAC ? 9334 : 9333;
const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', `--remote-debugging-port=${PORT}`, `--user-data-dir=${DIR}/prof-${MAC ? 'mac' : 'win'}`, '--window-size=1280,900', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws, id = 0; const pend = new Map();
for (let i = 0; i < 40; i++) { try { const r = await fetch(`http://127.0.0.1:${PORT}/json`); const t = (await r.json()).find((x) => x.type === 'page'); ws = new WebSocket(t.webSocketDebuggerUrl); break; } catch { await sleep(250); } }
await new Promise((r) => ws.on('open', r));
ws.on('message', (m) => { const d = JSON.parse(m); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } });
const cdp = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => { const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 400)); return r.result?.result?.value; };
if (MAC) await cdp('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', platform: 'MacIntel',
  userAgentMetadata: { brands: [{ brand: 'Chromium', version: '131' }], fullVersion: '131.0.0.0', platform: 'macOS', platformVersion: '14.0.0', architecture: 'arm', model: '', mobile: false } });
await cdp('Page.enable'); await cdp('Runtime.enable');
await cdp('Page.navigate', { url: 'http://127.0.0.1:7788/' });
await sleep(3000);
// 실행 중 서버는 재시작 전이라 /mdinput.js 가 404 일 수 있다 — 그러면 파일을 직접 넣는다
if (!(await ev('!!window.mdInput'))) await ev(fs.readFileSync(`${PUB}/mdinput.js`, 'utf8') + ';1');
console.log('IS_MAC', await ev('IS_MAC'), 'mdInput', await ev('!!window.mdInput'));
const wid = await ev(`(state.workers.find(w=>w.status!=='exited')||state.workers[0])?.id`);
await ev(`select(${JSON.stringify(wid)}); setChatOpen(true); 1`);
await sleep(1500);
await ev(`loadMdLibs()`);
const M = MAC ? 4 : 2, SH = 8;
const VK = { KeyB: 66, KeyI: 73, KeyE: 69, KeyK: 75, KeyX: 88, Digit7: 55, Digit8: 56, Digit9: 57, Period: 190, KeyZ: 90 };
async function key(code, mods) { const k = code.startsWith('Key') ? code.slice(3).toLowerCase() : code.startsWith('Digit') ? code.slice(5) : '.';
  await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', code, key: k, windowsVirtualKeyCode: VK[code], modifiers: mods, commands: code === 'KeyZ' ? ['undo'] : [] });
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', code, key: k, windowsVirtualKeyCode: VK[code], modifiers: mods }); }
async function shiftEnter() { await cdp('Input.dispatchKeyEvent', { type: 'keyDown', code: 'Enter', key: 'Enter', windowsVirtualKeyCode: 13, modifiers: SH, text: '\r' }); await cdp('Input.dispatchKeyEvent', { type: 'keyUp', code: 'Enter', key: 'Enter', windowsVirtualKeyCode: 13, modifiers: SH }); }
const set = (v, s, e) => ev(`(()=>{const t=chatForm.text;t.focus();t.value=${JSON.stringify(v)};t.dispatchEvent(new Event('input'));t.setSelectionRange(${s ?? v.length},${e ?? s ?? v.length});return 1})()`);
const val = () => ev('chatForm.text.value');
const sel = () => ev('chatForm.text.value.slice(chatForm.text.selectionStart,chatForm.text.selectionEnd)');
let pass = 0, fail = 0;
const eq = (name, got, want) => { if (got === want) { pass++; console.log('PASS', name); } else { fail++; console.log('FAIL', name, '\n  got :', JSON.stringify(got), '\n  want:', JSON.stringify(want)); } };

await set('hello world', 6, 11); await key('KeyB', M); eq('굵게', await val(), 'hello **world**'); eq('굵게 후 선택 유지', await sel(), 'world');
await key('KeyB', M); eq('굵게 토글 해제', await val(), 'hello world');
await key('KeyB', M); await key('KeyZ', M); eq('Ctrl+Z 되돌리기', await val(), 'hello world');
await set('hello world', 6, 11); await key('KeyI', M); eq('Ctrl+I 는 이제 아무것도 안 함', await val(), 'hello world');
await set('hello world', 6, 11); await key('KeyX', M | SH); eq('취소선', await val(), 'hello ~~world~~');
await set('see auth.js now', 4, 11); await key('KeyE', M); eq('인라인 코드', await val(), 'see `auth.js` now');
await set('a\nb', 0, 3); await key('KeyE', M); eq('코드 블록(여러 줄)', await val(), '```\na\nb\n```');
await set('x\n', 2); await key('KeyE', M); eq('코드 블록(빈 줄)', await val(), 'x\n```\n\n```');
await set('이슈 보기', 0, 2); await key('KeyK', M); eq('링크', await val(), '[이슈](url) 보기'); eq('링크 주소 칸 선택', await sel(), 'url');
await set('a\nb', 0, 3); await key('Digit8', M | SH); eq('글머리 목록', await val(), '- a\n- b');
await key('Digit8', M | SH); eq('글머리 토글 해제', await val(), 'a\nb');
await set('a\nb', 0, 3); await key('Digit7', M | SH); eq('번호 목록', await val(), '1. a\n2. b');
await set('a', 0); await key('Digit9', M | SH); eq('체크리스트', await val(), '- [ ] a');
await set('a', 0); await key('Period', M | SH); eq('인용', await val(), '> a'); await key('Period', M | SH); eq('인용 토글 해제', await val(), 'a');
await set('제목', 1); await ev(`document.querySelector('[data-mf=h]').click()`); eq('제목 ##', await val(), '## 제목');
await ev(`document.querySelector('[data-mf=h]').click()`); eq('제목 ###', await val(), '### 제목');
await ev(`document.querySelector('[data-mf=h]').click()`); eq('제목 없음', await val(), '제목');
await set('굵게', 0, 2); await ev(`document.querySelector('[data-mf=b]').click()`); eq('툴바 굵게', await val(), '**굵게**');
// 목록 이어가기
await set('- [x] a'); await shiftEnter(); eq('체크리스트 이어가기', await val(), '- [x] a\n- [ ] ');
await shiftEnter(); eq('빈 항목 = 목록 끝', await val(), '- [x] a\n');
await set('1. a'); await shiftEnter(); eq('번호 이어가기', await val(), '1. a\n2. ');
await set('그냥 글'); await shiftEnter(); eq('목록 아니면 보통 개행', await val(), '그냥 글\n');
// 붙여넣기
const paste = (t) => ev(`(()=>{const dt=new DataTransfer();dt.setData('text/plain',${JSON.stringify(t)});chatForm.text.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}));return 1})()`);
await set(''); await paste('화면\t증상\n로그인\t흰 화면\n'); eq('엑셀 → 표(다음 줄로)', await val(), '| 화면 | 증상 |\n| --- | --- |\n| 로그인 | 흰 화면 |\n');
eq('표 제안 띠', await ev(`!document.querySelector('.cv-pbar').hidden && document.querySelector('.cv-pbar .pb-t').textContent`), '표로 바꿨어요 (1줄)');
await sleep(300); await cdp('Page.captureScreenshot').then((r) => fs.writeFileSync(`${DIR}/real-table${MAC ? '-mac' : ''}.png`, Buffer.from(r.result.data, 'base64')));
await ev(`document.querySelector('.cv-pbar [data-pb=do]').click()`); eq('표 원래대로', await val(), '화면\t증상\n로그인\t흰 화면\n');
const LOG = '[12:03:41] ERROR Login failed\n    at verify (auth.js:88:13)\n    at handler (server.js:2912:5)';
await set('봐 주세요 '); await paste(LOG); eq('로그 그대로 넣음', await val(), '봐 주세요 ' + LOG);
eq('로그 제안 띠', await ev(`!document.querySelector('.cv-pbar').hidden`), true);
await sleep(300); await cdp('Page.captureScreenshot').then((r) => fs.writeFileSync(`${DIR}/real-log${MAC ? '-mac' : ''}.png`, Buffer.from(r.result.data, 'base64')));
await ev(`document.querySelector('.cv-pbar [data-pb=do]').click()`); eq('로그 코드 블록', await val(), '봐 주세요 \n```\n' + LOG + '\n```');
await set('x'); await paste('a {\n  b;\n}');
const esc = await ev(`(()=>{const e=new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true});chatForm.text.dispatchEvent(e);return [e.defaultPrevented, document.querySelector('.cv-pbar').hidden]})()`);
eq('Esc 는 띠만 닫음(중단 안 함)', JSON.stringify(esc), '[true,true]');
await set('배포 문서', 0, 5); await paste('https://example.com/d'); eq('선택 후 URL', await val(), '[배포 문서](https://example.com/d)');
await set('그냥 한 줄'); await paste('짧은 글'); eq('일반 붙여넣기는 그대로(기본 동작)', await ev(`document.querySelector('.cv-pbar').hidden`), true);
// 맥: Ctrl+B 는 OS 편집 키라 건드리지 않는다 / Windows: ⌘(Win)+B 무시
await set('hello world', 6, 11); await key('KeyB', MAC ? 2 : 4); eq('다른 OS 보조키는 무시', await val(), 'hello world');
// 미리보기 · 말풍선
await set('## 제목\n**굵게** *기울임* `C:\\Users\\_x` C:\\Users\\_y <b>태그</b>\n- [ ] 할 일');
await ev(`document.querySelector('[data-mf=prev]').click()`);
const ph = await ev(`document.querySelector('.cv-prev').innerHTML`);
eq('미리보기 보임', await ev(`!document.querySelector('.cv-prev').hidden && chatForm.text.hidden`), true);
eq('미리보기 굵게', /<strong>굵게<\/strong>/.test(ph), true);
eq('미리보기 경로 \\ 유지', ph.includes('C:\\Users\\_y'), true);
eq('미리보기 태그는 글자로', ph.includes('&lt;b&gt;태그'), true);
eq('미리보기 체크박스', /type="checkbox"/.test(ph), true);
await sleep(300); await cdp('Page.captureScreenshot').then((r) => fs.writeFileSync(`${DIR}/real-preview${MAC ? '-mac' : ''}.png`, Buffer.from(r.result.data, 'base64')));
await ev(`document.querySelector('.cv-prev').click()`); eq('미리보기 누르면 다시 쓰기', await ev(`document.querySelector('.cv-prev').hidden && !chatForm.text.hidden`), true);
await ev(`document.querySelector('[data-mf=prev]').click()`); await set(''); await ev('chatGrow()'); eq('비우면 미리보기 꺼짐', await ev(`document.querySelector('.cv-prev').hidden`), true);
eq('툴바 제목에 단축키', await ev(`document.querySelector('[data-mf=b]').title`), MAC ? '굵게 (⌘B)' : '굵게 (Ctrl+B)');
eq('말풍선 렌더 함수', /<strong>a<\/strong>/.test(await ev(`chatUserMd('**a**')`)), true);
await set('- [ ] 원인 찾기\n- [ ] 테스트', 5);
await sleep(300); await cdp('Page.captureScreenshot').then((r) => fs.writeFileSync(`${DIR}/real-toolbar${MAC ? '-mac' : ''}.png`, Buffer.from(r.result.data, 'base64')));
await ev(`(()=>{const l=document.querySelector('#cv-list');l.insertAdjacentHTML('beforeend','<div class="cv-ev cv-a">'+chatMd(${JSON.stringify('답 글 인용 예시\n\n> 그 도메인에 Cloudflare Access(로그인)가 걸려 있나요?\n\n아래 본문 글')})+'</div>'+chatItemHtml({k:'u',seq:-98,rev:0,ts:Date.now(),text:${JSON.stringify('> 그 도메인에 Cloudflare Access(로그인)가 걸려 있나요?\n\n로그인은 따로 없으니 그냥 기존에 설계한대로 해주세요')}}));l.insertAdjacentHTML('beforeend',chatItemHtml({k:'u',seq:-99,rev:0,ts:Date.now(),text:${JSON.stringify('## 로그인 버그\n`auth.js` 에서 **만료 비교**가 틀린 듯. *추정*\n- [ ] 원인 확인\n- [ ] 테스트 추가\n> 재현: 30분 뒤 새로고침\n\n| 화면 | 증상 |\n| --- | --- |\n| 로그인 | 흰 화면 |\n\n```\n[12:03:41] ERROR Login failed\n```\n경로 C:\\Users\\_cap\\a.png')}}));l.scrollTop=l.scrollHeight;return 1})()`);
await sleep(300); await cdp('Page.captureScreenshot').then((r) => fs.writeFileSync(`${DIR}/real-bubble${MAC ? '-mac' : ''}.png`, Buffer.from(r.result.data, 'base64')));
await ev(`(()=>{const l=document.querySelector('#cv-list');const u=[...l.querySelectorAll('.cv-u')].at(-2);l.scrollTop+=u.getBoundingClientRect().bottom-l.getBoundingClientRect().bottom+10;return 1})()`);
await sleep(300); await cdp('Page.captureScreenshot').then((r) => fs.writeFileSync(`${DIR}/real-quote${MAC ? '-mac' : ''}.png`, Buffer.from(r.result.data, 'base64')));
await ev(`document.documentElement.dataset.theme='light';1`); await set('- [ ] 라이트 테마');
await sleep(300); await cdp('Page.captureScreenshot').then((r) => fs.writeFileSync(`${DIR}/real-light${MAC ? '-mac' : ''}.png`, Buffer.from(r.result.data, 'base64')));
await set('');
await sleep(300); await cdp('Page.captureScreenshot').then((r) => fs.writeFileSync(`${DIR}/real-empty${MAC ? '-mac' : ''}.png`, Buffer.from(r.result.data, 'base64')));
console.log(`\n${MAC ? 'MAC' : 'WIN'} pass ${pass} fail ${fail}`);
ws.close(); chrome.kill(); process.exit(fail ? 1 : 0);
