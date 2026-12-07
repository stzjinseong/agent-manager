// 서식 보기 변환 · 입력 규칙 · 한글 조합 TC(앱 없이 편집기만). 실행: node convert-test.mjs [mac]
import { open, tally, sleep, HERE, PUB, OUT } from './cdp.mjs';
const MAC = process.argv[2] === 'mac';
const b = await open({ port: MAC ? 9342 : 9341, profile: `${OUT}/prof-conv-${MAC ? 'mac' : 'win'}`, mac: MAC });
const { ev, key, type, cdp } = b;
await cdp('Page.navigate', { url: new URL('./convert.html', import.meta.url).href });
await sleep(1200);
const T = tally(MAC ? 'POC-MAC' : 'POC-WIN');

// ---- A. 왕복: load(글) 을 다시 꺼내면 원문과 같아야 한다 ----
const RT = [
  '', 'a', '한글 문장입니다', '  앞 공백', '뒤 공백  ', '\t탭\t', 'a\n\nb', '\n\n\n', '\n', 'a\n',
  'C:\\Users\\_x\\*.js', 'a_b_c __init__ snake_case', '*.js and *.ts', '**굵게**', '**굵게', '굵게**', '** 굵게**', '**a**b**c**', '***a***',
  '`code`', '``', '`a` 와 `b`', '~~취소~~', '~~ a ~~', '<div>태그</div> &amp; &lt;', '\\', '끝 \\', '\\*이스케이프\\*', '[링크](https://x.y)', 'https://example.com/a_b?c=*d*',
  '# 제목', '## 제목', '###### 여섯', '####### 일곱', '#해시태그', '#', '# ',
  '- a', '- a\n- b', '* a\n* b', '+ a', '- a\n* b', '-a', '- ', '-', '- [ ] 할 일', '- [x] 끝', '- [X] 대문자', '- [ ]', '- [ ] ', '* [ ] 별', '- [ ] a\n- [x] b\n- [ ] c',
  '1. a\n2. b', '3. 셋\n4. 넷', '1. a\n1. b', '1) 괄호\n2) 둘', '0. 영', '1.없음', '10. 열\n11. 열하나',
  '- a\n  - b\n    - c', '- a\n  b 이어짐', '- a\n\n- b', '- a\nb', '1. a\n   - 안쪽', '- [ ] a\n  - [ ] 안쪽', '  - 들여쓴 목록',
  '> 인용', '> a\n> b', '>붙음', '> ', '>', '> - 목록 인용', '> > 이중', '> a\n\nb',
  '```\ncode\n```', '```js\nconst a = 1;\n```', '```\n\n```', '```\n```', '```\n열고 안 닫음', '```\n  들여쓰기\n\t탭\n```', '```\n**굵게 아님**\n```', '``` js\nx\n```',
  '| 화면 | 증상 |\n| --- | --- |\n| 로그인 | 흰 화면 |', '---', '***', '___',
  '/model opus', '/btw 질문', '!ls -la', '@파일.js', 'emoji 😀 👍🏽', '이모지와 \u200b 폭없는 공백', 'a\u00a0b',
  '## 로그인 버그\n`auth.js` 에서 **만료 비교**가 틀린 듯.\n- [ ] 원인 확인\n- [ ] 테스트 추가\n> 재현: 30분 뒤 새로고침\n\n```\n[12:03:41] ERROR\n    at verify (auth.js:88:13)\n```',
];
const rt = await ev(`(${JSON.stringify(RT)}).map(s => load(s))`);
RT.forEach((s, i) => T.eq(`왕복 ${JSON.stringify(s).slice(0, 40)}`, rt[i], s));
T.eq('CRLF 는 LF 로', await ev(`load('a\\r\\nb\\rc')`), 'a\nb\nc');
// 무작위 2000개
const fuzz = await ev(`(() => { const P = ['a','가','한글',' ','  ','\\n','\\n\\n','\\t','- ','* ','+ ','1. ','2) ','- [ ] ','- [x] ','> ','>','# ','## ','\`\`\`','\`','**','~~','_','__','\\\\','<','&','[',']','(',')','|','!','/','😀','x\\n  ']; let bad = []; let s0 = 12345; const rnd = (n) => { s0 = (s0 * 1103515245 + 12345) & 0x7fffffff; return s0 % n; };
  for (let k = 0; k < 2000; k++) { let s = ''; const n = 1 + rnd(14); for (let j = 0; j < n; j++) s += P[rnd(P.length)]; const out = load(s); if (out !== s) bad.push([s, out]); }
  return { n: 2000, bad: bad.slice(0, 5), count: bad.length }; })()`);
T.eq('무작위 2000개 왕복', fuzz.count, 0);
if (fuzz.count) console.log('  예:', JSON.stringify(fuzz.bad));
// 서식이 실제로 살아났는지(전부 글로 떨어지지 않았는지)
await ev(`load('- [ ] a\\n- [x] b')`); T.eq('불러오기 → 체크박스', await ev('types()'), 'taskList,taskItem(false),paragraph,taskItem(true),paragraph');
await ev(`load('**굵게** 와 \`코드\`')`); T.eq('불러오기 → 굵게 · 코드', await ev(`ed.getHTML()`), '<p><strong>굵게</strong> 와 <code>코드</code></p>');
await ev(`load('- a\\n  - b')`); T.eq('불러오기 → 중첩 목록', await ev('types()'), 'bulletList,listItem,paragraph,bulletList,listItem,paragraph');

// ---- B. 입력 규칙(타이핑) ----
const fresh = async () => { await ev(`ed.commands.setContent('', { emitUpdate: false }); ed.commands.focus(); 1`); await sleep(30); };
await fresh(); await type('[]'); T.eq('[] → 체크박스', await ev('types()'), 'taskList,taskItem(false),paragraph'); await type('할 일'); T.eq('[] 뒤 글', await ev('md()'), '- [ ] 할 일');
await ev(`ed.commands.setTextSelection(3); 1`); await key('Backspace'); T.eq('체크박스 맨 앞 Backspace → [ 만 남음', await ev('md()'), '[할 일');
await type(']'); T.eq('[ 뒤에 ] → 다시 체크박스(글 유지)', await ev('md()'), '- [ ] 할 일');
await fresh(); await type('['); await type(']'); await key('Backspace'); T.eq('[] 직후 Backspace → [', await ev('md()'), '[');
await type(']'); T.eq('[ 뒤 ] → 다시 체크박스', await ev('types()'), 'taskList,taskItem(false),paragraph');
await fresh(); await type('[x]'); T.eq('[x] → 체크된 체크박스', await ev('md()'), '- [x] ');
await fresh(); await type('- '); T.eq('- → 글머리 목록', await ev('types()'), 'bulletList,listItem,paragraph'); await type('[ ]'); T.eq('- [ ] (마크다운 습관) → 체크박스', await ev('md()'), '- [ ] ');
await fresh(); await type('* a'); T.eq('* 기호 그대로', await ev('md()'), '* a');
await fresh(); await type('3. 셋'); T.eq('3. → 번호 목록(3부터)', await ev('md()'), '3. 셋');
await fresh(); await type('1) a'); T.eq('1) 괄호 번호', await ev('md()'), '1) a');
await fresh(); await type('> 인용'); T.eq('> → 인용', await ev('types()'), 'blockquote,paragraph'); T.eq('인용 글', await ev('md()'), '> 인용');
await fresh(); await type('## 제목'); T.eq('## → 제목', await ev('md()'), '## 제목'); T.eq('제목 노드', await ev('types()'), 'heading');
await fresh(); await type('```'); await key('Enter'); await type('x = 1'); T.eq('``` Enter → 코드 블록(빈 블록 개행은 버림)', await ev('md()'), '```\nx = 1\n```');
await fresh(); await type('```'); T.eq('``` 만 쳐도 코드 블록', await ev('types()'), 'codeBlock');
await fresh(); await type('a```'); T.eq('줄 중간 ``` 는 그대로', await ev('types()'), 'paragraph');
await fresh(); await type('```'); await type('a'); await key('ArrowDown'); await type('b'); T.eq('코드 블록 마지막 줄 ↓ → 블록 밖', await ev('md()'), '```\na\n```\nb');
await fresh(); await type('```'); await type('a'); await key('Enter'); await type('b'); await key('ArrowUp'); await key('ArrowDown'); await key('ArrowDown'); await type('x');
T.eq('코드 블록 중간 줄 ↓ 는 블록 안 이동', await ev('md()'), '```\na\nb\n```\nx');
await fresh(); await type('a **굵게** b'); T.eq('**굵게** → 굵게', await ev(`ed.getHTML()`), '<p>a <strong>굵게</strong> b</p>'); T.eq('굵게 글', await ev('md()'), 'a **굵게** b');
await fresh(); await type('`code` x'); T.eq('`코드`', await ev('md()'), '`code` x');
await fresh(); await type('~~취소~~'); T.eq('~~취소~~', await ev('md()'), '~~취소~~');
await fresh(); await type('a __init__ b'); T.eq('__init__ 그대로(굵게 안 됨)', await ev('md()'), 'a __init__ b');
await fresh(); await type('a *기울임* b'); T.eq('*기울임* 그대로', await ev('md()'), 'a *기울임* b');
await fresh(); await type('___ '); T.eq('___ 가로줄 안 됨', await ev('md()'), '___ ');
await fresh(); await type('C:\\Users\\_x\\*.js'); T.eq('경로 그대로', await ev('md()'), 'C:\\Users\\_x\\*.js');
// Enter: 목록 이어가기 · 빈 항목 = 목록 끝
await fresh(); await type('- [ ] a'); await ev(`ed.commands.keyboardShortcut('Enter')`); await type('b'); T.eq('체크박스 Enter → 다음 체크박스', await ev('md()'), '- [ ] a\n- [ ] b');
await ev(`ed.commands.keyboardShortcut('Enter')`); await ev(`ed.commands.keyboardShortcut('Enter')`); await type('끝'); T.eq('빈 항목 Enter → 목록 끝', await ev('md()'), '- [ ] a\n- [ ] b\n끝');
await fresh(); await type('1. a'); await ev(`ed.commands.keyboardShortcut('Enter')`); await type('b'); T.eq('번호 Enter → 다음 번호', await ev('md()'), '1. a\n2. b');
await fresh(); await type('a'); await ev(`ed.commands.keyboardShortcut('Enter')`); await ev(`ed.commands.keyboardShortcut('Enter')`); await type('b'); T.eq('문단 Enter 두 번 → 빈 줄', await ev('md()'), 'a\n\nb');
// 되돌리기
await fresh(); await type('[]'); await key('KeyZ', MAC ? 4 : 2); T.eq('[] 직후 되돌리기 → [] 글자', await ev('md()'), '[]');

// ---- C. 한글 조합 ----
await fresh();
for (const t of ['ㅎ', '하', '한']) await cdp('Input.imeSetComposition', { text: t, selectionStart: t.length, selectionEnd: t.length });
await cdp('Input.insertText', { text: '한' });
for (const t of ['ㄱ', '그', '글']) await cdp('Input.imeSetComposition', { text: t, selectionStart: t.length, selectionEnd: t.length });
await cdp('Input.insertText', { text: '글' });
T.eq('조합 입력 "한글"', await ev('md()'), '한글');
await fresh(); await type('- [ ] ');
for (const t of ['ㅎ', '하', '할']) await cdp('Input.imeSetComposition', { text: t, selectionStart: t.length, selectionEnd: t.length });
await cdp('Input.insertText', { text: '할' });
T.eq('체크박스 안 조합', await ev('md()'), '- [ ] 할');
// 조합 중 Enter(229) 는 편집기가 무시해야 한다(문단이 갈라지지 않음)
await fresh();
await cdp('Input.imeSetComposition', { text: '가', selectionStart: 1, selectionEnd: 1 });
await key('Enter', 0, { vk: 229, key: 'Process', text: '' });
await cdp('Input.insertText', { text: '가' });
T.eq('조합 중 Enter(229) 무시', await ev('md()'), '가');

const f = T.done();
if (b.logs.length) console.log(b.logs.join('\n'));
b.close(); process.exit(f ? 1 : 0);
