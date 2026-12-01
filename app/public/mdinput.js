// ---------- 채팅 입력칸 서식 (마크다운 도우미) ----------
// 입력칸은 그대로 textarea 이고, 툴바 · 단축키가 마크다운 기호를 넣어 준다. 보낸 글은 그대로 CLI 로 간다(Claude 는 마크다운을 읽는다).
// - 툴바: 입력칸 맨 위 한 줄(제목 · 굵게 · 취소선 | 코드 · 링크 | 글머리 · 번호 · 체크리스트 · 인용 | 미리보기)
// - 단축키: Windows Ctrl, 맥 ⌘. 같은 키를 한 번 더 누르면 기호를 뺀다(토글). 키는 e.code 로 본다 — 한글 입력 상태면 Ctrl+B 의
//   e.key 가 'ㅠ', Shift+7 은 '&' 로 온다. 맥은 ⌘ 만 받는다: 맥 입력칸의 Ctrl+B/E/K 는 OS 기본 편집 키(커서 뒤로 · 줄 끝 · 줄 끝까지 지우기)다
// - 목록 이어가기: 목록 줄에서 개행하면 다음 줄에 같은 기호(번호는 +1, 체크는 빈 칸). 빈 항목에서 한 번 더 개행하면 목록을 끝낸다
// - 붙여넣기: 엑셀 · 시트 칸(탭 구분) → 표로 바로 바꿈(원래대로 버튼) · 여러 줄 로그 · 코드 → 코드 블록으로 감쌀지 한 번 물음 ·
//   글을 고른 채 URL → [글](URL)
// - 미리보기: 입력칸 자리에 보낸 뒤 말풍선과 같은 렌더(app.js chatUserMd)
// 기호는 execCommand('insertText') 로 넣어 Ctrl+Z(⌘Z) 되돌리기 기록이 남는다
(() => {
  const ta = chatForm.text, box = ta.closest('.cv-box'), T = (s, v) => _t(s, v);
  const keyName = (k) => (IS_MAC ? `⌘${k.replace('Shift+', '⇧')}` : `Ctrl+${k}`);
  const SVG = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
  // [id, 아이콘, 이름, 단축키(없으면 툴바만)]
  const TOOLS = [
    ['h', '<b class="mf-t">H</b>', '제목', null],
    ['b', '<b class="mf-t">B</b>', '굵게', 'B'],
    ['s', '<s class="mf-t">S</s>', '취소선', 'Shift+X'],
    '|',
    ['code', SVG('<path d="m8 7-5 5 5 5M16 7l5 5-5 5"/>'), '코드 (여러 줄이면 코드 블록)', 'E'],
    ['link', SVG('<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>'), '링크', 'K'],
    '|',
    ['ul', SVG('<path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"/>'), '글머리 목록', 'Shift+8'],
    ['ol', SVG('<path d="M10 6h10M10 12h10M10 18h10M4 5h1v4M4 9h2M4 14.5c0-.8.7-1.5 1.5-1.5S7 13.7 7 14.5 4 17 4 19h3"/>'), '번호 목록', 'Shift+7'],
    ['task', SVG('<rect x="3.5" y="4.5" width="6" height="6" rx="1.2"/><path d="m4.8 16.5 1.6 1.6 3-3.2M13 7.5h7.5M13 16.5h7.5"/>'), '체크리스트', 'Shift+9'],
    ['quote', SVG('<path d="M6 17h3l2-4V7H5v6h3zM14 17h3l2-4V7h-6v6h3z"/>'), '인용', 'Shift+.'], // 물어보기(드래그한 글을 > 인용으로 넣기)와 같은 기호
  ];
  const KEYS = { KeyB: 'b', KeyE: 'code', KeyK: 'link' };
  const SHIFT_KEYS = { KeyX: 's', Digit7: 'ol', Digit8: 'ul', Digit9: 'task', Period: 'quote' };

  const bar = document.createElement('div');
  bar.className = 'cv-fmt';
  bar.setAttribute('role', 'toolbar');
  const prev = document.createElement('div');
  prev.className = 'cv-prev cv-md';
  prev.hidden = true;
  const pbar = document.createElement('div');
  pbar.className = 'cv-pbar';
  pbar.hidden = true;
  box.prepend(bar);
  ta.after(prev);
  box.before(pbar);
  function paintBar() {
    bar.setAttribute('aria-label', T('서식'));
    bar.innerHTML = TOOLS.map((t) => (t === '|' ? '<span class="mf-sep"></span>'
      : `<button type="button" tabindex="-1" data-mf="${t[0]}" title="${esc(T(t[2]) + (t[3] ? ` (${keyName(t[3])})` : ''))}" aria-label="${esc(T(t[2]))}">${t[1]}</button>`)).join('')
      + `<span class="mf-grow"></span><button type="button" tabindex="-1" class="mf-rich" data-mf="rich" aria-pressed="${!!window.richInput?.on}" title="${esc(T('서식 보기 — 쓰는 그대로 서식이 보이는 입력칸 (시험 기능)'))}">${SVG('<path d="M4 7V5h16v2M9 19h6M12 5v14"/>')}<span>${esc(T('서식 보기'))}</span></button><button type="button" tabindex="-1" class="mf-prev" data-mf="prev" aria-pressed="${!prev.hidden}" title="${esc(T('미리 보기 (보낸 뒤 모습)'))}">${SVG('<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>')}<span>${esc(T('미리 보기'))}</span></button>`;
  }
  paintBar();
  document.addEventListener('langchange', paintBar);

  // ---- 글 넣기 ----
  let selfInput = false; // 우리가 넣은 글의 input 이벤트는 붙여넣기 제안 띠를 닫지 않는다
  function put(s, e, text, selFrom, selTo) {
    if (window.richInput?.on) { // 서식 보기(richinput.js): 마크다운 글을 바꿔 다시 불러온다 — textarea 에 넣은 것과 같은 글이 된다
      const v = ta.value;
      selfInput = true;
      ta._richReplace(v.slice(0, s) + text + v.slice(e));
      ta.setSelectionRange(s + (selFrom ?? text.length), s + (selTo ?? text.length));
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      selfInput = false;
      ta.focus();
      return;
    }
    ta.focus();
    ta.setSelectionRange(s, e);
    selfInput = true;
    let ok = false;
    try { ok = text ? document.execCommand('insertText', false, text) : document.execCommand('delete'); } catch {}
    if (!ok) { ta.setRangeText(text, s, e, 'end'); ta.dispatchEvent(new Event('input', { bubbles: true })); } // execCommand 가 안 되는 브라우저
    selfInput = false;
    if (selFrom != null) ta.setSelectionRange(s + selFrom, s + selTo);
  }
  const lineRange = () => {
    const v = ta.value, a = v.lastIndexOf('\n', ta.selectionStart - 1) + 1;
    let b = v.indexOf('\n', Math.max(ta.selectionStart, ta.selectionEnd - (ta.selectionEnd > ta.selectionStart && v[ta.selectionEnd - 1] === '\n' ? 1 : 0)));
    if (b < 0) b = v.length;
    return [a, b];
  };
  function wrap(mk) {
    const { selectionStart: s, selectionEnd: e, value: v } = ta, sel = v.slice(s, e), n = mk.length;
    if (v.slice(s - n, s) === mk && v.slice(e, e + n) === mk && !(mk === '*' && (v[s - n - 1] === '*' || v[e + n] === '*'))) return put(s - n, e + n, sel, 0, sel.length); // 기호 안을 골랐으면 풂
    if (sel.length >= 2 * n && sel.startsWith(mk) && sel.endsWith(mk)) { const t = sel.slice(n, -n); return put(s, e, t, 0, t.length); } // 기호까지 골랐으면 풂
    put(s, e, mk + sel + mk, n, n + sel.length);
  }
  const ITEM = /^(\s*)([-*+] \[[ xX]\] |[-*+] |\d+\. |> ?)/;
  const PFX = { ul: /^(\s*)[-*+] (?!\[[ xX]\] )/, ol: /^(\s*)\d+\. /, task: /^(\s*)[-*+] \[[ xX]\] /, quote: /^(\s*)> ?/ };
  function prefix(kind) {
    const [a, b] = lineRange(), lines = ta.value.slice(a, b).split('\n'), re = PFX[kind];
    const all = lines.every((l) => re.test(l) || !l.trim());
    let k = 0;
    const out = lines.map((l) => {
      if (!l.trim() && lines.length > 1) return l;
      if (all) return l.replace(re, '$1');
      l = l.replace(ITEM, '$1');
      const ind = l.match(/^\s*/)[0];
      return ind + { ul: '- ', ol: `${++k}. `, task: '- [ ] ', quote: '> ' }[kind] + l.slice(ind.length);
    }).join('\n');
    // 골라 둔 글이 있었으면 바뀐 줄 전체를 계속 골라 둔다(다시 누르면 같은 줄들이 풀리게). 커서만 있었으면 줄 끝으로 — 이어서 쓰게
    const picked = ta.selectionStart !== ta.selectionEnd;
    put(a, b, out, picked ? 0 : out.length, out.length);
  }
  function heading() { // 누를 때마다 ## → ### → 없음
    const [a, b] = lineRange(), l = ta.value.slice(a, b), m = l.match(/^(#{1,6}) /);
    const t = !m ? `## ${l}` : m[1].length === 2 ? `### ${l.slice(3)}` : l.slice(m[0].length);
    put(a, b, t, t.length, t.length);
  }
  function code() { // 한 줄 안 = `인라인`, 여러 줄을 골랐거나 빈 줄 = ``` 블록
    const { selectionStart: s, selectionEnd: e, value: v } = ta, sel = v.slice(s, e), [a, b] = lineRange();
    const fence = sel.match(/^```[^\n]*\n([\s\S]*?)\n?```$/);
    if (fence) return put(s, e, fence[1], 0, fence[1].length);
    if (!sel.includes('\n') && (sel || v.slice(a, b).trim())) return wrap('`');
    const pre = s > 0 && v[s - 1] !== '\n' ? '\n' : '', body = sel.replace(/\n$/, '');
    put(s, e, `${pre}\`\`\`\n${body}\n\`\`\``, pre.length + 4, pre.length + 4 + body.length);
  }
  function link() {
    const { selectionStart: s, selectionEnd: e, value: v } = ta, sel = v.slice(s, e);
    if (/^https?:\/\/\S+$/.test(sel)) return put(s, e, `[](${sel})`, 1, 1); // URL 을 골랐으면 글 칸으로
    if (sel) return put(s, e, `[${sel}](url)`, sel.length + 3, sel.length + 6); // 주소 칸이 골라져 바로 붙여넣기
    put(s, e, '[](url)', 1, 1);
  }
  function apply(f) {
    if (ta.readOnly || !prev.hidden) return;
    ({ b: () => wrap('**'), s: () => wrap('~~'), h: heading, code, link,
      ul: () => prefix('ul'), ol: () => prefix('ol'), task: () => prefix('task'), quote: () => prefix('quote') })[f]?.();
  }

  // ---- 툴바 ----
  bar.addEventListener('mousedown', (e) => e.preventDefault()); // 누르는 동안 입력칸 포커스 · 고른 글을 잃지 않게
  bar.addEventListener('click', (e) => {
    const b = e.target.closest('[data-mf]');
    if (!b) return;
    if (b.dataset.mf === 'prev') setPreview(prev.hidden);
    else if (b.dataset.mf === 'rich') window.richInput?.set(!window.richInput.on);
    else apply(b.dataset.mf);
  });

  // ---- 단축키 ----
  ta.addEventListener('keydown', (e) => {
    const mod = IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
    if (!mod || e.altKey) return;
    const f = (e.shiftKey ? SHIFT_KEYS : KEYS)[e.code];
    if (!f) return;
    e.preventDefault(); // 브라우저 기능(Ctrl+K 주소창 검색 · Firefox Ctrl+B 북마크 등)은 입력칸 안에서만 막는다
    if (e.isComposing || e.keyCode === 229) ta.addEventListener('compositionend', () => setTimeout(() => apply(f)), { once: true }); // 한글 조합이 끝난 뒤
    else apply(f);
  });

  // ---- ↓ 로 인용 건너뛰기 (줄마다 답하기: '> 질문' 다음 줄이 답 줄) ----
  // 커서 바로 아래 줄이 인용이면 인용 줄들을 건너뛰어 그 다음 줄 끝으로. 인용 뒤에 줄이 없으면(맨 끝) 보통 ↓ 그대로(지난 지시 · Backlog 목록)
  ta.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' || e.defaultPrevented || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || e.isComposing || e.keyCode === 229) return;
    const { selectionStart: s, selectionEnd: se, value: v } = ta;
    if (s !== se) return;
    const lines = v.split('\n');
    const i = v.slice(0, s).split('\n').length - 1;
    let k = i + 1;
    if (lines[i].startsWith('>') || !lines[k]?.startsWith('>')) return; // 인용 안에서는 보통 ↓
    while (k < lines.length && lines[k].startsWith('>')) k++;
    if (k >= lines.length) return;
    e.preventDefault();
    const at = lines.slice(0, k + 1).join('\n').length;
    ta.setSelectionRange(at, at);
  });

  // ---- 목록 이어가기 (app.js onEnterKey 가 개행 키에서 부른다) ----
  const LIST = /^(\s*)([-*+] \[[ xX]\] |[-*+] |(\d+)\. |> )(.*)$/;
  const nextPfx = (m) => (m[3] ? `${Number(m[3]) + 1}. ` : m[2].replace(/\[[xX]\]/, '[ ]'));
  ta._mdNewline = () => {
    const { selectionStart: s, selectionEnd: e, value: v } = ta;
    if (s !== e) return false;
    const a = v.lastIndexOf('\n', s - 1) + 1, m = v.slice(a, s).match(LIST);
    if (!m) return false;
    if (!m[4].trim()) {
      const end = v.indexOf('\n', s) < 0 ? v.length : v.indexOf('\n', s);
      if (v.slice(s, end).trim()) return false; // 기호 바로 뒤에 커서만 있고 뒤에 글이 있으면 보통 개행
      put(a, s, m[1] ? m[1].slice(2) + m[2] : ''); // 빈 항목 = 목록 끝(들여쓴 항목이면 한 단계 밖으로)
      return true;
    }
    put(s, s, `\n${m[1]}${nextPfx(m)}`);
    return true;
  };
  // 한글 조합 중 개행은 입력기가 줄을 바꾸므로(맥 Safari 등) 바뀐 뒤에 기호를 붙인다
  ta._mdNewlineLate = () => setTimeout(() => {
    const { selectionStart: s, value: v } = ta;
    if (s !== ta.selectionEnd || v[s - 1] !== '\n') return;
    const a = v.lastIndexOf('\n', s - 2) + 1, m = v.slice(a, s - 1).match(LIST);
    if (!m) return;
    if (!m[4].trim()) put(a, s, '');
    else put(s, s, m[1] + nextPfx(m));
  }, 50);

  // ---- 붙여넣기 ----
  const looksCode = (t) => {
    const ls = t.replace(/\n$/, '').split('\n');
    if (ls.length < 3 || /^```/m.test(t)) return false;
    const hit = ls.filter((l) => /^(\s{2,}|\t)\S|[{};]\s*$|^\s*(at |Error|Exception|Traceback|File "|\d{2}:\d{2}:\d{2}|\[\w+\]|def |function |class |import |const |let |var |return |if \(|for \(|#include|<\/?\w+[ >])/.test(l)).length;
    return hit >= ls.length * 0.4;
  };
  const tsvTable = (t) => {
    const ls = t.replace(/\r/g, '').replace(/\n+$/, '').split('\n');
    if (ls.length < 2) return null;
    const n = ls[0].split('\t').length;
    if (n < 2 || !ls.every((l) => l.split('\t').length === n)) return null;
    const row = (l) => `| ${l.split('\t').map((c) => c.trim().replace(/\|/g, '\\|')).join(' | ')} |`;
    return [row(ls[0]), `| ${Array(n).fill('---').join(' | ')} |`, ...ls.slice(1).map(row)].join('\n');
  };
  function offer(msg, label, fn) {
    pbar.innerHTML = `<span class="pb-t">${esc(msg)}</span><button type="button" class="cv-act cv-main" data-pb="do">${esc(label)}</button><button type="button" class="cv-act" data-pb="x">${esc(T('닫기'))}<kbd>Esc</kbd></button>`;
    pbar._do = fn;
    pbar.hidden = false;
  }
  const closeOffer = () => { if (!pbar.hidden) { pbar.hidden = true; pbar._do = null; } };
  pbar.addEventListener('mousedown', (e) => e.preventDefault());
  pbar.addEventListener('click', (e) => {
    const b = e.target.closest('[data-pb]');
    if (!b) return;
    if (b.dataset.pb === 'do') pbar._do?.();
    closeOffer();
  });
  ta.addEventListener('input', () => { if (!selfInput) closeOffer(); });
  ta.addEventListener('keydown', (e) => { // Esc: 띠만 닫는다(채팅 Esc 중단은 defaultPrevented 면 건너뛴다)
    if (e.key === 'Escape' && !pbar.hidden && !e.isComposing) { e.preventDefault(); e.stopImmediatePropagation(); closeOffer(); }
  }, true);
  // 찾기: 넣은 자리(at)에 그대로 있으면 거기, 아니면 가장 가까운 같은 글
  const findAt = (t, at) => (ta.value.startsWith(t, at) ? at : ta.value.indexOf(t));
  ta.addEventListener('paste', (e) => {
    if (e.defaultPrevented || ta.readOnly) return; // 파일 · 그림 붙여넣기는 acceptFiles 가 이미 처리
    const t = e.clipboardData?.getData('text/plain');
    if (!t) return;
    const { selectionStart: s, selectionEnd: en, value: v } = ta, sel = v.slice(s, en), url = t.trim();
    if (sel && !sel.includes('\n') && /^https?:\/\/\S+$/.test(url) && !/^https?:\/\//.test(sel)) { e.preventDefault(); put(s, en, `[${sel}](${url})`); return; }
    const tb = tsvTable(t);
    if (tb) {
      e.preventDefault();
      // 표 다음은 새 줄에서 이어 쓴다 — 표 마지막 줄 바로 뒤 글은 표의 줄이 되고, 서식 보기에선 커서가 표 밖이어야 표로 보인다
      const nl = v.slice(en).startsWith('\n') ? '' : '\n';
      put(s, en, tb + nl, tb.length + 1, tb.length + 1);
      offer(T('표로 바꿨어요 ({n}줄)', { n: tb.split('\n').length - 2 }), T('원래대로'), () => { const x = tb + nl, i = findAt(x, s); if (i >= 0) put(i, i + x.length, t); });
      return;
    }
    if (looksCode(t)) {
      e.preventDefault();
      put(s, en, t);
      offer(T('코드나 로그처럼 보여요. 코드 블록으로 감쌀까요?'), T('코드 블록으로'), () => {
        const i = findAt(t, s);
        if (i < 0) return;
        const pre = i > 0 && ta.value[i - 1] !== '\n' ? '\n' : '', post = ta.value[i + t.length] && ta.value[i + t.length] !== '\n' ? '\n' : '';
        put(i, i + t.length, `${pre}\`\`\`\n${t.replace(/\n$/, '')}\n\`\`\`${post || (t.endsWith('\n') ? '\n' : '')}`);
      });
    }
  });

  // ---- 미리보기 ----
  function setPreview(on) {
    if (on && window.richInput?.on) return; // 서식 보기 중엔 미리보기가 필요 없다
    if (on && !ta.value.trim()) { toast(T('미리 볼 내용이 없어요'), 1500); return; }
    prev.hidden = !on;
    ta.hidden = on;
    box.classList.toggle('cv-previewing', on);
    if (on) { prev.innerHTML = chatUserMd(ta.value); closeOffer(); } else { ta.focus(); chatGrow(); }
    bar.querySelector('[data-mf="prev"]')?.setAttribute('aria-pressed', String(on));
  }
  prev.addEventListener('click', (e) => { if (!e.target.closest('a, .cv-copy, input')) setPreview(false); }); // 미리보기를 누르면 다시 쓰기로
  // app.js chatGrow 가 입력칸 글이 바뀔 때마다 부른다(보냄 · 워커 전환) — 미리보기 중이면 새 글로, 비었으면 끈다
  window.mdInput = {
    sync() {
      if (prev.hidden) return;
      if (!ta.value.trim()) setPreview(false);
      else prev.innerHTML = chatUserMd(ta.value);
    },
    close: closeOffer,
    paint: paintBar,
    previewOff: () => { if (!prev.hidden) setPreview(false); },
  };
})();
