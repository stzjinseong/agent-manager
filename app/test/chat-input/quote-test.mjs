// 대화 글 드래그 → 물어보기 · 줄마다 답하기 · ↓ 로 다음 답 줄 · 인용 말풍선 렌더 TC. 전송은 하지 않는다. 실행: node quote-test.mjs [mac]
import fs from 'node:fs';
import { open, tally, sleep, PUB, OUT } from './cdp.mjs';
const MAC = process.argv[2] === 'mac';
const b = await open({ port: MAC ? 9372 : 9371, profile: `${OUT}/prof-quote-${MAC ? 'mac' : 'win'}`, mac: MAC });
const { ev, key, cdp } = b;
const T = tally(MAC ? 'QUOTE-MAC' : 'QUOTE-WIN');
await cdp('Page.navigate', { url: 'http://127.0.0.1:7788/' });
await sleep(2500);
if (!(await ev('!!window.Tiptap'))) await ev(fs.readFileSync(`${PUB}/vendor/tiptap.min.js`, 'utf8') + ';1');
if (!(await ev('!!window.richInput'))) await ev(fs.readFileSync(`${PUB}/richinput.js`, 'utf8') + ';1');
const wid = await ev(`(state.workers.find(w=>w.status!=='exited')||state.workers[0])?.id`);
await ev(`select(${JSON.stringify(wid)}); setChatOpen(true); 1`);
await sleep(1200);
await ev('loadMdLibs()');
await ev(`richInput.set(false, false).then(() => 1)`);

const val = () => ev('chatForm.text.value');
const caret = () => ev('chatForm.text.selectionStart');
const setv = (v, s) => ev(`(() => { const t = chatForm.text; t.value = ${JSON.stringify(v)}; t.dispatchEvent(new Event('input', { bubbles: true })); t.focus(); t.setSelectionRange(${s ?? 'null'} ?? t.value.length, ${s ?? 'null'} ?? t.value.length); return 1; })()`);
// 가짜 답 글을 목록 끝에 넣고 id 로 찾는다
async function addAnswer(md) {
  return ev(`(() => { const l = document.querySelector('#cv-list'); const id = 'qt' + Math.random().toString(36).slice(2);
    l.insertAdjacentHTML('beforeend', '<div class="cv-ev cv-a" id="' + id + '">' + chatMd(${JSON.stringify(md)}) + '</div>'); return id; })()`);
}
// sel: [시작 선택자, 시작 글 위치, 끝 선택자, 끝 글 위치] — 선택자 안 첫 글 노드 기준. 없으면 전체
async function pick(id, sel) {
  return ev(`(() => { const root = document.getElementById(${JSON.stringify(id)}); const r = document.createRange();
    const tn = (q) => { const e = q ? root.querySelector(q) : root; const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT); return w.nextNode(); };
    const s = ${JSON.stringify(sel || null)};
    if (!s) r.selectNodeContents(root); else { r.setStart(tn(s[0]), s[1]); const en = tn(s[2]); r.setEnd(en, s[3] < 0 ? en.length : s[3]); }
    const g = getSelection(); g.removeAllRanges(); g.addRange(r); document.activeElement?.blur?.(); quoteShow(); return !document.querySelector('.cv-quote').hidden; })()`);
}
const press = (n) => ev(`(() => { document.querySelector('.cv-quote [data-q=${n}]').click(); return 1; })()`);
const lines = () => ev('quoteLines');

for (const mode of ['textarea', 'rich']) {
  const tag = mode === 'rich' ? '[서식 보기] ' : '';
  await ev(`richInput.set(${mode === 'rich'}, false).then(() => 1)`);
  await setv('');

  // 1. 번호 목록 세 줄 → 번호 다시 붙임
  let id = await addAnswer('진행 전에 정해 주실 것이 있습니다.\n\n1. 로그 보관 기간은 30일로 할까요?\n2. 알림은 슬랙으로 보낼까요?\n3. 관리자 화면도 같이 만들까요?');
  T.eq(tag + '버튼 3개', await ev(`document.querySelectorAll('.cv-quote [data-q]').length`), 3);
  T.eq(tag + '버튼 순서', await ev(`[...document.querySelectorAll('.cv-quote [data-q]')].map((b) => b.dataset.q).join()`), 'ask,lines,paste');
  await pick(id, ['li:nth-child(1)', 0, 'li:nth-child(3)', -1]);
  T.eq(tag + '번호 목록 줄 나누기', await lines(), ['1. 로그 보관 기간은 30일로 할까요?', '2. 알림은 슬랙으로 보낼까요?', '3. 관리자 화면도 같이 만들까요?']);
  await press('lines');
  const want1 = '> 1. 로그 보관 기간은 30일로 할까요?\n\n> 2. 알림은 슬랙으로 보낼까요?\n\n> 3. 관리자 화면도 같이 만들까요?\n';
  T.eq(tag + '줄마다 답하기 글', await val(), want1);
  T.eq(tag + '커서는 첫 답 줄', await caret(), '> 1. 로그 보관 기간은 30일로 할까요?\n'.length);
  T.eq(tag + '선택 풀림 · 버튼 닫힘', await ev(`getSelection().isCollapsed && document.querySelector('.cv-quote').hidden`), true);
  await b.type('네 30일');
  await key('ArrowDown');
  T.eq(tag + '↓ = 다음 답 줄', await caret(), '> 1. 로그 보관 기간은 30일로 할까요?\n네 30일\n> 2. 알림은 슬랙으로 보낼까요?\n'.length);
  await b.type('메일로');
  await key('ArrowDown');
  await b.type('다음에');
  T.eq(tag + '답 채운 글', await val(), '> 1. 로그 보관 기간은 30일로 할까요?\n네 30일\n> 2. 알림은 슬랙으로 보낼까요?\n메일로\n> 3. 관리자 화면도 같이 만들까요?\n다음에');
  await key('ArrowDown');
  T.eq(tag + '맨 끝 ↓ 는 그대로', await val(), '> 1. 로그 보관 기간은 30일로 할까요?\n네 30일\n> 2. 알림은 슬랙으로 보낼까요?\n메일로\n> 3. 관리자 화면도 같이 만들까요?\n다음에');
  // 렌더: 인용과 답이 따로
  const html = await ev(`chatUserMd(chatForm.text.value)`);
  T.eq(tag + '말풍선 인용 3개', (html.match(/<blockquote/g) || []).length, 3);
  T.eq(tag + '답은 인용 밖', /<\/blockquote>\s*<p>네 30일<\/p>/.test(html), true);

  // 2. 쓰던 글 뒤에 이어 붙임 · 일부만 고르기 · 빈 줄 건너뜀
  await setv('먼저 쓴 글');
  id = await addAnswer('첫 문단 글\n\n둘째 문단 글\n\n- 글머리 하나\n- 글머리 둘');
  await pick(id, ['p:nth-of-type(1)', 2, 'li:nth-child(1)', -1]);
  T.eq(tag + '일부 · 문단 · 글머리', await lines(), ['문단 글', '둘째 문단 글', '- 글머리 하나']);
  await press('lines');
  T.eq(tag + '쓰던 글 뒤에 이어 붙임', await val(), '먼저 쓴 글\n\n> 문단 글\n\n> 둘째 문단 글\n\n> - 글머리 하나\n');
  T.eq(tag + '이어 붙인 뒤 커서', await caret(), '먼저 쓴 글\n\n> 문단 글\n'.length);

  // 3. 물어보기 두 번 = 고른 순서대로
  await setv('');
  id = await addAnswer('질문 하나\n\n질문 둘');
  await pick(id, ['p:nth-of-type(1)', 0, 'p:nth-of-type(1)', -1]); await press('ask');
  await b.type('A');
  await pick(id, ['p:nth-of-type(2)', 0, 'p:nth-of-type(2)', -1]); await press('ask');
  await b.type('B');
  T.eq(tag + '물어보기 두 번 순서', await val(), '> 질문 하나\nA\n\n> 질문 둘\nB');
  T.eq(tag + '물어보기 질문은 인용 밖', /<\/blockquote>\s*<p>A<\/p>/.test(await ev(`chatUserMd(chatForm.text.value)`)), true);

  // 4. 키 2 로 누르기 (입력칸 밖)
  await setv(''); await ev('chatForm.text.blur(); 1');
  id = await addAnswer('키 한 줄\n\n키 두 줄');
  await pick(id);
  await key('Digit2');
  T.eq(tag + '키 2 = 줄마다 답하기', await val(), '> 키 한 줄\n\n> 키 두 줄\n');
  // 키 3 = 입력칸에 넣기, 키 4 는 아무 일 없음
  await setv(''); await ev('chatForm.text.blur(); 1');
  await pick(id);
  await key('Digit4');
  T.eq(tag + '키 4 = 버튼 없음', await ev(`!document.querySelector('.cv-quote').hidden && chatForm.text.value === ''`), true);
  await key('Digit3');
  T.eq(tag + '키 3 = 입력칸에 넣기', (await val()).trim().replace(/\n+/g, '|'),'키 한 줄|키 두 줄');

  // 5. 코드 블록 줄 · 표 행
  await setv('');
  id = await addAnswer('```\nline one\n  indented two\n```\n\n| 화면 | 증상 |\n| --- | --- |\n| 로그인 | 흰 화면 |');
  await pick(id);
  T.eq(tag + '코드 줄 · 표 행', await lines(), ['line one', '  indented two', '화면 | 증상', '로그인 | 흰 화면']);

  // 6. 인용 안에서 ↓ 는 보통 ↓ (건너뛰지 않음)
  await setv('> 가\n> 나\n답', 1);
  await key('ArrowDown');
  T.eq(tag + '인용 안 ↓ 는 건너뛰지 않음', (await caret()) <= '> 가\n> 나'.length, true);
  await setv('');
}
await ev(`richInput.set(false, false).then(() => 1)`);

// 렌더 보정: 코드 안 인용 줄은 그대로, 인라인 코드 뒤 > 는 줄 시작 아님
const r1 = await ev(`chatUserMd(${JSON.stringify('```\n> 코드 안\n다음\n```')})`);
T.eq('코드 블록 안은 그대로', /&gt; 코드 안\n다음/.test(r1), true);
const r2 = await ev(`chatUserMd(${JSON.stringify('> 인용\n\n본문')})`);
T.eq('빈 줄 있는 인용은 그대로', (r2.match(/<blockquote/g) || []).length === 1 && /<\/blockquote>\s*<p>본문<\/p>/.test(r2), true);
const r3 = await ev(`chatUserMd(${JSON.stringify('> 가\n> 나')})`);
T.eq('여러 줄 인용은 하나로', (r3.match(/<blockquote/g) || []).length, 1);
// 답 속 그림 경로: '\_' 같은 '\문장부호' 가 마크다운에 지워지지 않아야 한다(<경로> 로 감싼 것 · 안 감싼 것 · 공백 경로)
const IMG = 'C:\\Users\\a\\QAReports\\_capture\\b c\\06a_x.jpg';
const imgOf = (md) => ev(`(() => { const d = document.createElement('div'); d.innerHTML = chatMd(${JSON.stringify(md)}); return [...d.querySelectorAll('img.cv-img')].map((i) => i.dataset.cvImg); })()`);
T.eq('그림 경로 <감싼> \\_', await imgOf(`![캡처](<${IMG}>)`), [IMG]);
T.eq('그림 경로 안 감싼 \\_', await imgOf(`![캡처](${IMG.replace(' ', '_')})`), [IMG.replace(' ', '_')]);
T.eq('그림 경로 한 답에 둘', await imgOf(`![a](<${IMG}>)\n\n![b](C:\\x\\_y.png)`), [IMG, 'C:\\x\\_y.png']);
T.eq('코드 안 그림 문법은 그대로', await imgOf('`![a](<C:\\x\\_y.png>)`'), []);
// 한국어 굵게 보정: 닫는 ** 앞이 문장부호 + 뒤에 조사 → 마크다운은 별표 그대로. 말풍선 · 답 글 모두 굵게로
const strongs = (fn, md) => ev(`(() => { const d = document.createElement('div'); d.innerHTML = ${fn}(${JSON.stringify(md)}); return [[...d.querySelectorAll('strong')].map((x) => x.textContent), d.textContent.includes('**')]; })()`);
for (const fn of ['chatUserMd', 'chatMd']) {
  T.eq(`${fn} 굵게 보정 괄호+조사`, await strongs(fn, '**설정(config)**을 바꿔요'), [['설정(config)'], false]);
  T.eq(`${fn} 굵게 보정 따옴표+조사`, await strongs(fn, '**"중요"**는 꼭'), [['"중요"'], false]);
  T.eq(`${fn} 굵게 보정 여는 쪽`, await strongs(fn, '이건**(괄호)** 끝'), [['(괄호)'], false]);
  T.eq(`${fn} 보통 굵게는 그대로`, await strongs(fn, '**설정**을 **a** b'), [['설정', 'a'], false]);
  T.eq(`${fn} 한 줄에 둘`, await strongs(fn, '**가)**나 **다"**라'), [['가)', '다"'], false]);
  T.eq(`${fn} 코드 안은 그대로`, await strongs(fn, '`**설정(x)**을`'), [[], true]);
  T.eq(`${fn} 코드 블록 안은 그대로`, await strongs(fn, '```\n**설정(x)**을\n```'), [[], true]);
  T.eq(`${fn} 짝 없는 별표 그대로`, await strongs(fn, 'a ** b)**c'), [[], true]);
  T.eq(`${fn} 굵게 안 코드`, await ev(`(() => { const d = document.createElement('div'); d.innerHTML = ${fn}('**\`x\`(y)**는'); return d.querySelector('strong code')?.textContent; })()`), 'x');
}
// 붙여넣기 감싸개(<pasted_content id="…">)는 말풍선 · 지난 지시에서 빼기
const wrapped = '<pasted_content id="ab12">\n첫 줄\n둘째 줄\n</pasted_content id="ab12">\n덧붙인 말';
T.eq('감싸개 빼기', await ev(`unwrapPaste(${JSON.stringify(wrapped)})`), '첫 줄\n둘째 줄\n덧붙인 말');
T.eq('말풍선에 감싸개 없음', await ev(`(() => { const h = chatItemHtml({ k: 'u', seq: -90, rev: 0, ts: Date.now(), text: ${JSON.stringify(wrapped)} }); return [h.includes('pasted_content'), h.includes('첫 줄')]; })()`), [false, true]);
T.eq('감싸개 없는 글은 그대로', await ev(`unwrapPaste('<b>태그</b> <pasted_content> 글')`), '<b>태그</b> <pasted_content> 글');
// '보내는 중…' 중복: 사용자가 태그 모양 글을 쓰면 기록엔 '<\pasted_content' 로 남는다 → 같은 글로 보고 흐린 말풍선을 지워야 한다
const typed = '그리고 <pasted_content id="bdc5"> 같은 문구가 왜 보여?', logged = '그리고 <\\pasted_content id="bdc5"> 같은 문구가 왜 보여?';
T.eq('태그 모양 글: 보낸 글과 기록 글이 같은 글', await ev(`chatNorm(${JSON.stringify(typed)}) === chatNorm(${JSON.stringify(logged)})`), true);
T.eq('닫는 태그 모양도', await ev(`chatNorm('a </pasted_content id="x"> b') === chatNorm('a <\\\\/pasted_content id="x"> b')`), true);
T.eq('기록 글은 쓴 그대로 보이게', await ev(`unwrapPaste(${JSON.stringify(logged)})`), typed);
T.eq('흐린 말풍선이 기록 글로 지워짐', await ev(`(() => { const keepP = chatPending, keepD = chatData;
  try {
    chatPending = [{ wid: 'WT', text: ${JSON.stringify(typed)}, norm: chatNorm(${JSON.stringify(typed)}), at: Date.now() - 1000, label: '보내는 중…' }];
    chatData = { wid: 'WT', items: [{ k: 'u', text: ${JSON.stringify(logged)}, ts: Date.now() - clockSkew }] };
    chatSettle('WT'); return chatPending.length;
  } finally { chatPending = keepP; chatData = keepD; } })()`), 0);
T.eq('전혀 다른 글로는 안 지워짐', await ev(`(() => { const keepP = chatPending, keepD = chatData;
  try {
    chatPending = [{ wid: 'WT', text: ${JSON.stringify(typed)}, norm: chatNorm(${JSON.stringify(typed)}), at: Date.now() - 1000, label: '보내는 중…' }];
    chatData = { wid: 'WT', items: [{ k: 'u', text: '다른 요청입니다 완전히', ts: Date.now() - clockSkew }] };
    chatSettle('WT'); return chatPending.length;
  } finally { chatPending = keepP; chatData = keepD; } })()`), 1);
T.eq('키 안내에 4', await ev(`keysGuideHtml().includes('줄마다 답하기') || keysGuideHtml().includes('Reply per line')`), true);

if (b.logs.length) console.log(b.logs.join('\n'));
const fail = T.done();
b.close(); process.exit(fail ? 1 : 0);
