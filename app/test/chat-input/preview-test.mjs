// 서식 보기의 표 · 링크 보기(richinput.js LivePreview) TC — 문서는 그대로 두고 보이는 모습만 바꾸는지. 전송은 하지 않는다. 실행: node preview-test.mjs [mac]
import fs from 'node:fs';
import { open, tally, sleep, PUB, OUT } from './cdp.mjs';
const MAC = process.argv[2] === 'mac';
const b = await open({ port: MAC ? 9392 : 9391, profile: `${OUT}/prof-prev-${MAC ? 'mac' : 'win'}`, mac: MAC });
const { ev, key, cdp } = b;
const T = tally(MAC ? 'PREVIEW-MAC' : 'PREVIEW-WIN');
const M = MAC ? 4 : 2;
await cdp('Page.navigate', { url: 'http://127.0.0.1:7788/' });
await sleep(2500);
// 번들이 캐시돼 Decoration 이 없으면 새 번들을 직접 넣는다
if (!(await ev('!!(window.Tiptap && Tiptap.Decoration)'))) await ev(fs.readFileSync(`${PUB}/vendor/tiptap.min.js`, 'utf8') + ';1');
const wid = await ev(`(state.workers.find(w=>w.status!=='exited')||state.workers[0])?.id`);
await ev(`select(${JSON.stringify(wid)}); setChatOpen(true); 1`);
await sleep(1200);
await ev('loadMdLibs()');
// 기본값: 설정이 없으면(처음 쓰는 사람) 서식으로 보기, 예전에 켜 둔 '1' 도 켬, 마크다운으로 보기를 고른 '0' 만 끔 — 새로고침해서 확인
for (const [v, want] of [[null, true], ['1', true], ['0', false]]) {
  await ev(`(() => { ${v == null ? `localStorage.removeItem('am.richInput')` : `localStorage.setItem('am.richInput', '${v}')`}; return 1; })()`);
  await cdp('Page.reload'); await sleep(2500);
  await ev(`select(${JSON.stringify(wid)}); setChatOpen(true); 1`); await sleep(1200);
  T.eq(`새로고침 뒤 설정 ${v} → ${want ? '서식으로 보기' : '마크다운'}`, await ev('richInput.on'), want);
  T.eq(`설정 ${v} 버튼 글`, await ev(`document.querySelector('[data-mf=rich] span').textContent`), want ? '마크다운으로 보기' : '서식으로 보기');
}
if (!(await ev('!!(window.Tiptap && Tiptap.Decoration)'))) await ev(fs.readFileSync(`${PUB}/vendor/tiptap.min.js`, 'utf8') + ';1');
await ev('loadMdLibs()');
await ev(`richInput.set(false, false).then(() => richInput.set(true, true)).then(() => 1)`);
T.eq('Decoration 있는 번들', await ev('!!Tiptap.Decoration'), true);

const val = () => ev('chatForm.text.value');
const caret = () => ev('chatForm.text.selectionStart');
const setv = async (v, s) => { await ev(`(() => { const t = chatForm.text; t.value = ${JSON.stringify(v)}; t.dispatchEvent(new Event('input', { bubbles: true })); t.focus(); const p = ${s ?? 'null'} ?? t.value.length; t.setSelectionRange(p, p); return 1; })()`); await sleep(30); };
const ed = (js) => ev(`(() => { const d = document.querySelector('.cv-rich-ed'); ${js} })()`);
const linkState = () => ed(`return d.querySelector('.cv-rl-hide') ? 'hidden' : d.querySelector('.cv-rl-syn') ? 'near' : 'none';`);
const tableCells = () => ed(`const t = d.querySelector('.cv-rt table'); return t ? [...t.rows].map((r) => [...r.cells].map((c) => c.textContent)) : null;`);
const shown = () => ed(`return { rt: d.querySelectorAll('.cv-rt').length, hide: d.querySelectorAll('.cv-rt-hide').length, raw: d.querySelectorAll('.cv-rt-raw').length };`);
const visibleText = () => ed(`return [...d.children].filter((x) => getComputedStyle(x).display !== 'none' && !x.classList.contains('cv-rt')).map((x) => x.innerText.trim()).join('/');`);

const TB = '| 화면 | 증상 | 재현 |\n| --- | :---: | ---: |\n| 로그인 | 흰 화면 | 30분 뒤 |\n| 상점 | 가격 0원 | 첫 진입 |';
// GFM: 표 바로 다음 줄의 글은 표의 행이 된다(말풍선 marked 도 같음). 표 뒤에는 빈 줄
const DOC = `위 글\n${TB}\n\n아래 글`;

// 1. 커서가 표 밖이면 표로 보임 · 글은 그대로
await setv(DOC);
T.eq('표 밖: 표로 보임', await shown(), { rt: 1, hide: 4, raw: 0 });
T.eq('표 칸', await tableCells(), [['화면', '증상', '재현'], ['로그인', '흰 화면', '30분 뒤'], ['상점', '가격 0원', '첫 진입']]);
T.eq('정렬(가운데 · 오른쪽)', await ed(`const r = d.querySelector('.cv-rt tbody tr').cells; return [r[0].style.textAlign, r[1].style.textAlign, r[2].style.textAlign];`), ['', 'center', 'right']);
T.eq('표 밖: 보내는 글 그대로', await val(), DOC);
T.eq('보이는 글에 표 줄 없음', await visibleText(), '위 글//아래 글');

// 2. 표 본문 둘째 줄을 누르면 그 줄 끝으로 펼침
const click = async (sel) => { const r = await ed(`const e = d.querySelector(${JSON.stringify(sel)}); const b = e.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2];`);
  await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: r[0], y: r[1], button: 'left', clickCount: 1 });
  await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r[0], y: r[1], button: 'left', clickCount: 1 }); await sleep(60); };
await click('.cv-rt tbody tr:nth-child(2) td');
T.eq('누르면 펼침', await shown(), { rt: 0, hide: 0, raw: 4 });
T.eq('누른 줄 끝에 커서', await caret(), DOC.indexOf('| 상점 | 가격 0원 | 첫 진입 |') + '| 상점 | 가격 0원 | 첫 진입 |'.length);
T.eq('펼친 첫 줄 · 끝 줄 표시', await ed(`const r = d.querySelectorAll('.cv-rt-raw'); return [r[0].classList.contains('cv-rt-first'), r[3].classList.contains('cv-rt-last')];`), [true, true]);
// 펼친 채로 글 고치기 → 밖으로 나가면 바뀐 표
await key('Enter', 8); // Shift+Enter = 개행(새 줄)
await b.type('| 결제 | 중복 | 없음 |');
T.eq('펼친 채 줄 추가', await val(), `위 글\n${TB}\n| 결제 | 중복 | 없음 |\n\n아래 글`);
await key('ArrowDown');
await sleep(80);
T.eq('↓ 로 나가면 다시 표', (await shown()).rt, 1);
T.eq('추가한 줄이 표에', (await tableCells()).at(-1), ['결제', '중복', '없음']);

// 3. 머리 줄 누르면 첫 줄 끝
await setv(DOC);
await click('.cv-rt thead th');
T.eq('머리 줄 누르면 첫 줄 끝', await caret(), '위 글\n'.length + '| 화면 | 증상 | 재현 |'.length);

// 4. 화살표로 들어가기 · 나오기
await setv(DOC, 2); // '위 글' 안
await key('ArrowDown');
T.eq('위 줄에서 ↓ = 첫 줄 맨 앞', await caret(), '위 글\n'.length);
T.eq('↓ 로 들어가면 펼침', (await shown()).raw, 4);
await setv(DOC, `위 글\n${TB}\n`.length); // 표 아래 빈 줄
await key('ArrowUp');
T.eq('아래 줄에서 ↑ = 마지막 줄 끝', await caret(), `위 글\n${TB}`.length);
await setv(DOC, '위 글'.length);
await key('ArrowRight');
T.eq('위 줄 끝에서 → = 첫 줄 맨 앞', await caret(), '위 글\n'.length);
await setv(DOC, `위 글\n${TB}\n`.length);
await key('ArrowLeft');
T.eq('아래 줄 맨 앞에서 ← = 마지막 줄 끝', await caret(), `위 글\n${TB}`.length);
await setv(DOC, 0);
await key('ArrowRight');
await sleep(80);
T.eq('위 줄 가운데 → 는 보통', await caret(), 1);

// 5. 표가 아닌 것
for (const [name, md] of [
  ['구분 줄 칸 수 다름', '| a | b |\n| --- |\n| 1 | 2 |'],
  ['구분 줄 없음', '| a | b |\n| 1 | 2 |'],
  ['| 만 있는 글', 'a | b 는 파이프'],
  ['코드 블록 안 표', '```\n| a | b |\n| --- | --- |\n```'],
  ['인용 안 표', '> | a | b |\n> | --- | --- |'],
]) { await setv(`${md}\n끝`); T.eq(`표 아님: ${name}`, (await shown()).rt, 0); T.eq(`표 아님 글 그대로: ${name}`, await val(), `${md}\n끝`); }

// 6. 빈 줄에서 표 끝 · 표 다음 줄 글은 행(GFM)
await setv('| a | b |\n| - | - |\n| 1 | 2 |\n바로 다음 글\n\n끝');
T.eq('표 바로 다음 글은 행', (await tableCells()).at(-1), ['바로 다음 글', '']);
await setv('| a | b |\n| - | - |\n- 목록\n\n끝');
T.eq('목록에서 표 끝', await tableCells(), [['a', 'b']]);
// 표 두 개 · 머리 줄만(본문 없음) · 파이프 없는 이어지는 줄
await setv('| a | b |\n| - | - |\n| 1 | 2 |\n\n| c |\n| --- |\n\n끝');
T.eq('표 두 개', (await shown()).rt, 2);
await setv('| a | b |\n| - | - |\n\n끝');
T.eq('본문 없는 표', await tableCells(), [['a', 'b']]);
await setv('| a | b |\n| - | - |\n그냥 줄\n\n끝');
T.eq('파이프 없는 이어진 줄도 행(GFM)', await tableCells(), [['a', 'b'], ['그냥 줄', '']]);
await setv('a | b\n--- | ---\n1 | 2\n\n끝');
T.eq('양쪽 | 없는 표', await tableCells(), [['a', 'b'], ['1', '2']]);
// 한계: 구분 줄이 '- | -' 처럼 '- ' 로 시작하면 서식 보기에선 글머리 목록으로 읽혀 표로 안 보인다(말풍선은 표). 엑셀 붙여넣기는 '| --- |' 라 해당 없음
await setv('| a \\| b | c |\n| --- | --- |\n| 1 | 2 | 3 |\n\n끝');
T.eq('\\| 는 칸 안 글 · 넘치는 칸은 버림', await tableCells(), [['a | b', 'c'], ['1', '2']]);
// 말풍선(marked)과 같은 표인지 — 서식 보기에서 보인 표가 보낸 뒤에도 같아야 한다
for (const md of ['| a \\| b | c |\n| --- | --- |\n| 1 | 2 | 3 |', '위 글\n| a | b |\n| --- | :-: |\n| 1 | 2 |\n아래', '| c |\n| --- |\n끝', 'a | b\n--- | ---\n1 | 2','| a | b |\n| --- |\n| 1 | 2 |', '| `x` | **b** |\n| - | - |\n| C:\\Users\\_x | 2 |']) {
  await setv(md + '\n\n끝');
  const bubble = await ev(`(() => { const d = document.createElement('div'); d.innerHTML = chatUserMd(${JSON.stringify(md)}); const t = d.querySelector('table'); return t ? [...t.rows].map((r) => [...r.cells].map((c) => c.textContent)) : null; })()`);
  T.eq(`말풍선과 같은 표: ${JSON.stringify(md).slice(0, 40)}`, await tableCells(), bubble);
}

// 7. 칸 안 서식 · 위험한 글
await setv('| **굵게** | `코드` | [링크](https://x.y) |\n| --- | --- | --- |\n| <b>태그</b> | ~~취소~~ | C:\\Users\\_x |\n\n끝');
T.eq('칸 안 서식', await ed(`const c = d.querySelectorAll('.cv-rt td, .cv-rt th'); return [c[0].innerHTML, c[1].innerHTML, c[2].innerHTML, c[3].innerHTML, c[4].innerHTML, c[5].textContent];`),
  ['<b>굵게</b>', '<code>코드</code>', '<a>링크</a>', '&lt;b&gt;태그&lt;/b&gt;', '<s>취소</s>', 'C:\\Users\\_x']);
T.eq('칸 안 서식 글 그대로', await val(), '| **굵게** | `코드` | [링크](https://x.y) |\n| --- | --- | --- |\n| <b>태그</b> | ~~취소~~ | C:\\Users\\_x |\n\n끝');

// 8. 링크
await setv('배포 [문서](https://example.com/d) 참고');
T.eq('링크 밖: 글만', await ed(`return [d.querySelector('.cv-rl')?.textContent, d.querySelector('.cv-rl')?.title, d.querySelector('p').innerText];`), ['문서', 'https://example.com/d', '배포 문서 참고']);
T.eq('링크 글 그대로', await val(), '배포 [문서](https://example.com/d) 참고');
await setv('배포 [문서](https://example.com/d) 참고', 6);
T.eq('링크 안: 기호 옅게 보임', await ed(`return [d.querySelectorAll('.cv-rl-syn').length, d.querySelector('p').innerText];`), [2, '배포 [문서](https://example.com/d) 참고']);
await setv('배포 [문서](https://example.com/d)', '배포 [문서](https://example.com/d)'.length);
T.eq('링크 바로 뒤 커서는 기호 옅게', await linkState(), 'near');
await b.type(' 끝');
T.eq('링크 뒤에 이어 쓰기(링크 글에 안 들어감)', await val(), '배포 [문서](https://example.com/d) 끝');
T.eq('이어 쓴 뒤 링크는 다시 글만', await ed(`return d.querySelector('.cv-rl')?.textContent;`), '문서');
// 문단 끝 링크 바로 뒤에 붙여 쓰기(공백 없이) · 한글 조합 · 지우기
for (const [name, act, want] of [
  ['붙여 쓰기', async () => b.type('다'), '[문서](u)다'],
  ['한글 조합', async () => { await cdp('Input.imeSetComposition', { text: 'ㄱ', selectionStart: 1, selectionEnd: 1 }); await cdp('Input.imeSetComposition', { text: '가', selectionStart: 1, selectionEnd: 1 }); await cdp('Input.insertText', { text: '갑' }); }, '[문서](u)갑'],
  ['한글 두 글자', async () => { for (const [c, f] of [['ㅎ', '하'], ['ㄴ', '나']]) { await cdp('Input.imeSetComposition', { text: c, selectionStart: 1, selectionEnd: 1 }); await cdp('Input.imeSetComposition', { text: f, selectionStart: 1, selectionEnd: 1 }); await cdp('Input.insertText', { text: f }); } }, '[문서](u)하나'],
  ['Backspace = ) 지움', async () => key('Backspace'), '[문서](u'],
  ['Enter = 새 줄', async () => key('Enter', 8), '[문서](u)\n'],
]) {
  await setv('[문서](u)', '[문서](u)'.length);
  await act(); await sleep(60);
  T.eq(`링크 바로 뒤 ${name}`, await val(), want);
}
await setv('[문서](u) 뒤', 0);
T.eq('링크 바로 앞 커서도 기호 옅게', await linkState(), 'near');
await b.type('앞 ');
T.eq('링크 바로 앞에 쓰기', await val(), '앞 [문서](u) 뒤');
await setv('[문서](u) 뒤', 0);
await cdp('Input.imeSetComposition', { text: 'ㄱ', selectionStart: 1, selectionEnd: 1 }); await cdp('Input.insertText', { text: '가' }); await sleep(60);
T.eq('링크 바로 앞 한글 조합', await val(), '가[문서](u) 뒤');
await setv('x [문서](u) 뒤', 2);
await key('ArrowRight'); await sleep(60);
T.eq('앞에서 → = 링크 안 기호 옅게', await linkState(), 'near');
await setv('x [문서](u) 뒤', 'x [문서](u)'.length);
await key('ArrowLeft'); await sleep(60);
T.eq('뒤에서 ← = 링크 안 기호 옅게', await linkState(), 'near');
await setv('그림 ![a](b.png) · 코드 `[x](y)` · 이스케이프 \\[x](y) · 두 개 [a](1) [b](2)', 0);
T.eq('그림 · 코드 · 이스케이프는 링크 아님, 두 개', await ed(`return [...d.querySelectorAll('.cv-rl')].map((x) => x.textContent);`), ['a', 'b']);
await setv('**[굵은 링크](u)** 끝');
T.eq('굵게 안 링크', await ed(`return d.querySelector('.cv-rl')?.textContent;`), '굵은 링크');
T.eq('굵게 안 링크 글 그대로', await val(), '**[굵은 링크](u)** 끝');
// 링크 뒤 글에서 ← 로 다가가면 펼침
await setv('[문서](u) 끝', '[문서](u) 끝'.length - 1);
T.eq('링크에서 떨어져 있으면 글만', await linkState(), 'hidden');
await key('ArrowLeft');
await key('ArrowLeft');
T.eq('← 로 다가가면 기호 옅게', await linkState(), 'near');

// 9. 엑셀 붙여넣기 → 바로 표로 보이고 커서는 다음 줄
await setv('');
await ev(`(() => { const dt = new DataTransfer(); dt.setData('text/plain', '이름\\t값\\n가\\t1\\n나\\t2'); document.querySelector('.cv-rich-ed').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); return 1; })()`);
await sleep(60);
T.eq('엑셀 붙여넣기 글', await val(), '| 이름 | 값 |\n| --- | --- |\n| 가 | 1 |\n| 나 | 2 |\n');
T.eq('붙여넣은 뒤 바로 표', await tableCells(), [['이름', '값'], ['가', '1'], ['나', '2']]);
T.eq('커서는 표 다음 줄', await caret(), (await val()).length);
await ev(`document.querySelector('.cv-pbar [data-pb=do]')?.click(); 1`);
T.eq('원래대로', await val(), '이름\t값\n가\t1\n나\t2');
await setv('');
await ev(`(() => { const dt = new DataTransfer(); dt.setData('text/plain', '이름\\t값\\n가\\t1'); document.querySelector('.cv-rich-ed').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); return 1; })()`);
await sleep(60);
await b.type('다음 글');
T.eq('표 다음 줄에 이어 쓰기', await val(), '| 이름 | 값 |\n| --- | --- |\n| 가 | 1 |\n다음 글');

// 10. 되돌리기 · 다시 펼치기 · 한글 조합
await setv(DOC);
await click('.cv-rt tbody tr:nth-child(1) td');
await b.type('!');
T.eq('펼친 칸에 입력', await val(), DOC.replace('| 30분 뒤 |', '| 30분 뒤 |!'));
await key('KeyZ', M, { commands: ['undo'] });
T.eq('되돌리기', await val(), DOC);
await setv(DOC);
await click('.cv-rt tbody tr:nth-child(1) td');
await cdp('Input.imeSetComposition', { text: 'ㅎ', selectionStart: 1, selectionEnd: 1 });
await cdp('Input.imeSetComposition', { text: '하', selectionStart: 1, selectionEnd: 1 });
await cdp('Input.insertText', { text: '한' });
await sleep(50);
T.eq('표 안 한글 조합', await val(), DOC.replace('| 30분 뒤 |', '| 30분 뒤 |한'));
T.eq('조합 뒤에도 펼침', (await shown()).raw, 4);

// 11. 서식 보기 끄고 켜기 · 큰 글
await setv(DOC, 0);
await ev(`richInput.set(false, false).then(() => richInput.set(true, false)).then(() => 1)`);
T.eq('끄고 켜도 글 그대로', await val(), DOC);
T.eq('끄고 켜도 표', (await shown()).rt, 1);
const big = Array.from({ length: 150 }, (_, i) => `## 절 ${i}\n${TB}\n본문 [링크${i}](u${i}) 글`).join('\n\n');
await setv(big, 0);
const ms = await ev(`(() => { const t0 = performance.now(); for (let i = 0; i < 20; i++) richInput.editor.commands.insertContent('a'); return (performance.now() - t0) / 20; })()`);
console.log(`  큰 글(750줄 · 표 150개) 한 글자 입력 평균 ${ms.toFixed(1)}ms`);
T.eq('큰 글(750줄 · 표 150개): 표 150개', (await shown()).rt, 150);
T.eq(`큰 글 한 글자 입력 30ms 미만 (실측 ${ms.toFixed(1)}ms)`, ms < 30, true);

// 화면
await setv(`표 예시입니다.\n${TB}\n\n원인은 \`auth.js\` 쪽. [배포 문서](https://example.com/d) 참고`);
await sleep(200); await ev(`document.querySelector(".cv-box").scrollIntoView({ block: "end" }); 1`); await sleep(50); await b.shot(`${OUT}/preview-table${MAC ? '-mac' : ''}.png`);
await click('.cv-rt tbody tr:nth-child(2) td'); await sleep(100);
await ev(`document.querySelector(".cv-box").scrollIntoView({ block: "end" }); 1`); await sleep(50); await b.shot(`${OUT}/preview-table-open${MAC ? '-mac' : ''}.png`);
await ev(`document.documentElement.dataset.theme='light'; 1`); await setv(`표 예시입니다.\n${TB}\n\n끝`); await sleep(200);
await ev(`document.querySelector(".cv-box").scrollIntoView({ block: "end" }); 1`); await sleep(50); await b.shot(`${OUT}/preview-table-light${MAC ? '-mac' : ''}.png`);
await ev(`delete document.documentElement.dataset.theme; 1`);

await setv('');
await ev(`richInput.set(false, false).then(() => 1)`);
if (b.logs.length) console.log(b.logs.join('\n'));
const fail = T.done();
b.close(); process.exit(fail ? 1 : 0);
