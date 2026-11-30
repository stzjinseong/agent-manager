// ---------- 채팅 입력칸 서식 보기 (Tiptap 편집기 · 시험 기능, 기본 꺼짐) ----------
// 입력칸 툴바의 '서식 보기'를 켜면 쓰는 그대로 서식이 보인다(Notion 처럼 '[] ' → 체크박스, '**굵게**' → 굵게, '- ' → 목록).
//
// 원칙 — 입력칸(textarea)이 계속 원본이다. 편집기는 그 글을 보여 주고 고치는 화면일 뿐이다.
// - 편집기에서 글이 바뀔 때마다 마크다운으로 바꿔 textarea 값에 넣고 input 이벤트를 낸다 → 보내기 · 임시저장 · / 목록 · 첨부 표시가
//   지금처럼 textarea 를 보고 그대로 동작한다
// - 다른 코드가 textarea 값 · 커서를 바꾸면(초안 전환 · 지난 지시 채우기 · 파일 경로 넣기 · 인용 넣기 등) 편집기에 다시 불러온다
// - 편집기의 키 · 붙여넣기는 먼저 textarea 에 같은 이벤트로 넘겨, 기존 처리(전송 키 · / 목록 · Esc · 파일 붙여넣기)가 먼저 받게 한다
//
// 보내는 글이 쓴 글과 달라지지 않게(가장 중요):
// - 마크다운으로 바꿀 때 글자를 이스케이프하지 않는다. 'C:\Users\_x' · '*.js' · 'a_b' 가 그대로 간다
// - 글 → 편집기로 불러올 때 블록마다 '다시 마크다운으로 바꾸면 원문과 같은가'를 확인하고, 다르면 그 블록은 서식 없이 글 그대로 둔다
//   → 어떤 글을 넣어도 serialize(load(글)) === 글 (CRLF 만 LF 로)
// - 쓴 기호와 다른 기호로 바뀌는 입력 규칙은 뺀다('__굵게__' → '**', '___' → 가로줄, '* ' → '- ' 등). '__init__' 같은 글이 바뀌지 않게
(() => {
  const RICH_KEY = 'am.richInput';
  const NL = /\r\n?/g;

  // ======== 마크다운 ↔ 편집기 문서 (화면과 무관한 순수 변환 — 테스트가 직접 부른다) ========
  const MARKS = ['bold', 'strike', 'code'], MD_MARK = { bold: '**', strike: '~~', code: '`' };
  // 문서 → 마크다운. map: 글자 조각마다 { pm(편집기 위치), md(마크다운 위치), len } — 커서 위치를 서로 옮길 때 쓴다
  function serialize(doc) {
    let md = '', first = true;
    const map = [];
    const line = (prefix) => { if (!first) md += '\n'; first = false; md += prefix; };
    function inline(node, pos) { // pos = 글 블록 안쪽 시작 위치
      const open = [];
      node.forEach((child, off) => {
        if (!child.isText) return;
        const want = MARKS.filter((m) => child.marks.some((k) => k.type.name === m));
        let k = 0;
        while (k < open.length && k < want.length && open[k] === want[k]) k++;
        for (let j = open.length - 1; j >= k; j--) md += MD_MARK[open[j]];
        open.length = k;
        for (let j = k; j < want.length; j++) { md += MD_MARK[want[j]]; open.push(want[j]); }
        map.push({ pm: pos + off, md: md.length, len: child.text.length });
        md += child.text;
      });
      for (let j = open.length - 1; j >= 0; j--) md += MD_MARK[open[j]];
      if (!node.content.size) map.push({ pm: pos, md: md.length, len: 0 });
    }
    function blocks(parent, pos, pfFirst, pfRest) { // pos = parent 안쪽 시작 위치
      let pf = pfFirst;
      parent.forEach((node, off) => { block(node, pos + off, pf, pfRest); pf = pfRest; });
    }
    function block(node, pos, pf, pfRest) { // pos = node 시작 위치
      const t = node.type.name;
      if (t === 'paragraph') { line(pf); inline(node, pos + 1); }
      else if (t === 'heading') { line(`${pf}${'#'.repeat(node.attrs.level)} `); inline(node, pos + 1); }
      else if (t === 'codeBlock') {
        line(`${pf}\`\`\`${node.attrs.language || ''}`);
        let p = pos + 1;
        for (const l of node.textContent.split('\n')) { line(pfRest); map.push({ pm: p, md: md.length, len: l.length }); md += l; p += l.length + 1; }
        line(`${pfRest}\`\`\``);
      } else if (t === 'blockquote') blocks(node, pos + 1, `${pf}> `, `${pfRest}> `);
      else if (t === 'bulletList' || t === 'orderedList' || t === 'taskList') {
        let p = pf, n = node.attrs.start ?? 1;
        node.forEach((item, off) => {
          const mk = t === 'bulletList' ? `${node.attrs.bullet || '-'} ` : t === 'orderedList' ? `${n++}${node.attrs.delim || '.'} ` : `- [${item.attrs.checked ? 'x' : ' '}] `;
          blocks(item, pos + 1 + off + 1, p + mk, pfRest + ' '.repeat(t === 'taskList' ? 2 : mk.length));
          p = pfRest;
        });
      } else { line(pf); md += node.textContent; } // 모르는 블록(없어야 함)은 글만
    }
    blocks(doc, 0, '', '');
    return { md, map };
  }
  // 마크다운 위치 ↔ 편집기 위치
  function mdToPos(map, off) {
    let best = null;
    for (const m of map) {
      if (off >= m.md && off <= m.md + m.len) return m.pm + (off - m.md);
      if (m.md <= off) best = m;
    }
    return best ? best.pm + best.len : (map[0]?.pm ?? 1);
  }
  // 서식 경계(앞 글 끝 = 굵은 글 시작)에선 두 조각에 다 걸린다 — 선택 시작은 뒤 조각(start), 끝은 앞 조각(end)으로 잡는다.
  // 'hello **world**' 에서 world 를 고르면 시작이 '**' 앞(6)이 아니라 뒤(8)여야 다시 눌렀을 때 굵게가 풀린다
  function posToMd(map, pos, bias = 'end') {
    let best = null, endHit = null, startHit = null;
    for (const m of map) {
      if (pos > m.pm && pos < m.pm + m.len) return m.md + (pos - m.pm);
      if (pos === m.pm + m.len) endHit = m.md + m.len;
      if (pos === m.pm) startHit ??= m.md;
      if (m.pm <= pos) best = m;
    }
    const fb = best ? best.md + best.len : 0;
    return bias === 'start' ? (startHit ?? endHit ?? fb) : (endHit ?? startHit ?? fb);
  }

  // 마크다운 → 문서 JSON. 줄 단위로 읽고, 맨 위 블록마다 되돌려 원문과 같은지 확인한다(verify)
  const INLINE_RE = /(`[^`\n]+`)|(\*\*(?=\S)[^*\n]*?\S\*\*|\*\*\S\*\*)|(~~(?=\S)[^~\n]*?\S~~|~~\S~~)/g;
  function inlineJson(text, marked = true) {
    if (!text) return [];
    if (!marked) return [{ type: 'text', text }];
    const out = [];
    let last = 0;
    for (const m of text.matchAll(INLINE_RE)) {
      if (m.index > last) out.push({ type: 'text', text: text.slice(last, m.index) });
      const mark = m[1] ? 'code' : m[2] ? 'bold' : 'strike', n = mark === 'code' ? 1 : 2;
      out.push({ type: 'text', text: m[0].slice(n, -n), marks: [{ type: mark }] });
      last = m.index + m[0].length;
    }
    if (last < text.length) out.push({ type: 'text', text: text.slice(last) });
    return out;
  }
  const para = (text, marked) => ({ type: 'paragraph', content: inlineJson(text, marked) });
  const LIST_RE = { task: /^([-*+]) \[([ x])\] (.*)$/, bullet: /^([-*+]) (.*)$/, ordered: /^(\d{1,9})([.)]) (.*)$/ };
  const listKind = (l) => (LIST_RE.task.test(l) ? 'task' : LIST_RE.bullet.test(l) ? 'bullet' : LIST_RE.ordered.test(l) ? 'ordered' : null);
  // lines[i..] 에서 블록 하나를 읽어 [json, 다음 줄 번호]
  function readBlock(lines, i) {
    const l = lines[i];
    let m;
    if ((m = l.match(/^```(\S*)$/))) {
      const j = lines.indexOf('```', i + 1);
      if (j > i) return [{ type: 'codeBlock', attrs: { language: m[1] || null }, content: j > i + 1 && lines.slice(i + 1, j).join('\n') ? [{ type: 'text', text: lines.slice(i + 1, j).join('\n') }] : [] }, j + 1];
    }
    if ((m = l.match(/^(#{1,6}) (.*)$/))) return [{ type: 'heading', attrs: { level: m[1].length }, content: inlineJson(m[2]) }, i + 1];
    if (l.startsWith('>')) {
      let j = i;
      while (j < lines.length && lines[j].startsWith('>')) j++;
      return [{ type: 'blockquote', content: readBlocks(lines.slice(i, j).map((x) => x.replace(/^> ?/, ''))) }, j];
    }
    const kind = listKind(l);
    if (kind) {
      const items = [];
      let j = i, attrs = {};
      while (j < lines.length && listKind(lines[j]) === kind) {
        const mm = lines[j].match(LIST_RE[kind]);
        let text, mk;
        if (kind === 'task') { text = mm[3]; mk = 2; }
        else if (kind === 'bullet') { text = mm[2]; mk = mm[1].length + 1; if (!items.length) attrs = { bullet: mm[1] }; }
        else { text = mm[3]; mk = mm[1].length + mm[2].length + 1; if (!items.length) attrs = { start: Number(mm[1]), delim: mm[2] }; }
        const pad = ' '.repeat(mk);
        let k = j + 1;
        while (k < lines.length && lines[k].startsWith(pad) && lines[k].length > pad.length) k++;
        const child = readBlocks(lines.slice(j + 1, k).map((x) => x.slice(pad.length)));
        items.push(kind === 'task'
          ? { type: 'taskItem', attrs: { checked: mm[2] === 'x' }, content: [para(text), ...child] }
          : { type: 'listItem', content: [para(text), ...child] });
        j = k;
      }
      return [{ type: kind === 'task' ? 'taskList' : kind === 'bullet' ? 'bulletList' : 'orderedList', attrs, content: items }, j];
    }
    return [para(l), i + 1];
  }
  function readBlocks(lines) {
    const out = [];
    for (let i = 0; i < lines.length;) { const [b, n] = readBlock(lines, i); out.push(b); i = n; }
    return out;
  }
  // 맨 위 블록마다 확인 — 되돌린 글이 원문과 다르면 그 줄들은 서식 없는 문단으로
  function parse(md, schema) {
    const lines = String(md ?? '').replace(NL, '\n').split('\n'), out = [];
    for (let i = 0; i < lines.length;) {
      let [b, n] = readBlock(lines, i);
      const src = lines.slice(i, n).join('\n');
      try {
        if (serialize(schema.nodeFromJSON({ type: 'doc', content: [b] })).md !== src) throw 0;
        out.push(b);
      } catch { for (const l of lines.slice(i, n)) out.push(para(l, false)); }
      i = n;
    }
    return { type: 'doc', content: out.length ? out : [para('')] };
  }

  // ======== 편집기 만들기 ========
  function makeExtensions() {
    const T = window.Tiptap;
    const { StarterKit, TaskList, TaskItem, Extension, InputRule, wrappingInputRule, markInputRule } = T;
    // 쓴 기호와 다른 기호로 바뀌는 규칙을 뺀 입력 규칙만 둔다(줄 맨 앞 공백 없이)
    const RichRules = Extension.create({
      name: 'amRichRules',
      priority: 1000,
      addInputRules() {
        const s = this.editor.schema.nodes, mk = this.editor.schema.marks;
        return [
          wrappingInputRule({ find: /^([-+*]) $/, type: s.bulletList, getAttributes: (m) => ({ bullet: m[1] }) }),
          wrappingInputRule({ find: /^(\d{1,9})([.)]) $/, type: s.orderedList, getAttributes: (m) => ({ start: Number(m[1]), delim: m[2] }), joinPredicate: (m, n) => n.childCount + n.attrs.start === Number(m[1]) }),
          // '[]' 만 쳐도 바로 체크박스. '- ' 로 이미 글머리 목록이 된 줄에서 '[ ]' 를 치면(마크다운 습관) 그 항목을 체크박스로 바꾼다
          new InputRule({ find: /^\[( |x)?\]$/, handler: ({ state, range, match, chain }) => {
            const $f = state.doc.resolve(range.from), checked = match[1] === 'x';
            if ($f.depth >= 2 && $f.node(-1).type === s.taskItem) return null;
            const inBullet = $f.depth >= 3 && $f.node(-1).type.name === 'listItem' && $f.node(-2).type === s.bulletList;
            let c = chain().deleteRange(range);
            if (inBullet) c = c.liftListItem('listItem');
            c.toggleTaskList().updateAttributes('taskItem', { checked }).run();
          } }),
          wrappingInputRule({ find: /^> $/, type: s.blockquote }),
          new InputRule({ find: /^(#{1,6}) $/, handler: ({ state, range, match }) => { const $s = state.doc.resolve(range.from); if (!$s.node(-1).canReplaceWith($s.index(-1), $s.indexAfter(-1), s.heading)) return null; state.tr.delete(range.from, range.to).setBlockType(range.from, range.from, s.heading, { level: match[1].length }); } }),
          new InputRule({ find: /^```(\S*)[\s\n]$/, handler: ({ state, range, match }) => { state.tr.delete(range.from, range.to).setBlockType(range.from, range.from, s.codeBlock, { language: match[1] || null }); } }),
          markInputRule({ find: /(?:^|\s)(\*\*(?!\s+\*\*)((?:[^*]+))\*\*(?!\s+\*\*))$/, type: mk.bold }),
          markInputRule({ find: /(?:^|\s)(~~(?!\s+~~)((?:[^~]+))~~(?!\s+~~))$/, type: mk.strike }),
          markInputRule({ find: /(^|[^`])`([^`]+)`(?!`)$/, type: mk.code }),
        ];
      },
      // 빈 체크박스 맨 앞의 공백은 버린다 — '- [ ] 할 일' 을 마크다운 습관대로 치면 ']' 에서 이미 체크박스가 돼 뒤 공백이 글로 들어갔다
      addProseMirrorPlugins() {
        const taskItem = this.editor.schema.nodes.taskItem;
        return [new T.Plugin({ props: { handleTextInput(view, from, to, text) {
          const $f = view.state.doc.resolve(from);
          return text === ' ' && from === to && $f.depth >= 2 && $f.node(-1).type === taskItem && $f.parent.content.size === 0;
        } } })];
      },
      addKeyboardShortcuts() {
        return {
          // 체크박스 맨 앞 Backspace → 체크박스를 풀고 '[' 만 남긴다('[]' 에서 ']' 를 지운 것처럼). 다시 ']' 를 치면 체크박스
          Backspace: ({ editor }) => {
            const { state } = editor, { $from, empty } = state.selection;
            if (!empty || $from.parentOffset !== 0 || $from.depth < 2) return false;
            const item = $from.node(-1);
            if (item.type.name !== 'taskItem' || $from.index(-1) !== 0) return false;
            return editor.chain().liftListItem('taskItem').insertContent('[').run();
          },
        };
      },
    });
    // 목록 기호(-, *, +) · 번호 뒤 기호(. 또는 ))를 기억해 쓴 그대로 되돌린다
    const ListAttrs = Extension.create({
      name: 'amListAttrs',
      addGlobalAttributes() {
        return [
          { types: ['bulletList'], attributes: { bullet: { default: '-', rendered: false } } },
          { types: ['orderedList'], attributes: { delim: { default: '.', rendered: false } } },
        ];
      },
    });
    const noRules = { addInputRules: () => [], addPasteRules: () => [] };
    return [
      StarterKit.configure({
        italic: false, underline: false, link: false, horizontalRule: false, hardBreak: false, trailingNode: false,
        bold: false, strike: false, code: false, // 아래에서 입력 규칙만 뺀 것으로 다시 넣는다
        bulletList: false, orderedList: false, blockquote: false, heading: false, codeBlock: false,
      }),
      T.Bold.extend(noRules), T.Strike.extend(noRules), T.Code.extend(noRules),
      T.BulletList.extend(noRules), T.OrderedList.extend(noRules), T.Blockquote.extend(noRules),
      T.Heading.extend(noRules), T.CodeBlock.extend({ ...noRules, addKeyboardShortcuts: () => ({}) }),
      TaskList.extend(noRules), TaskItem.extend(noRules).configure({ nested: true }),
      ListAttrs, RichRules,
    ];
  }

  window.RichMD = { serialize, parse, mdToPos, posToMd, makeExtensions };

  // ======== 채팅 입력칸에 붙이기 ========
  if (typeof chatForm === 'undefined') return; // 테스트 페이지(편집기만)
  const ta = chatForm.text, box = ta.closest('.cv-box');
  const proto = HTMLTextAreaElement.prototype, desc = (k) => Object.getOwnPropertyDescriptor(proto, k);
  const nat = { value: desc('value'), selectionStart: desc('selectionStart'), selectionEnd: desc('selectionEnd'), readOnly: desc('readOnly') };
  let editor = null, wrap = null, cur = { md: '', map: [] }, syncing = false, loading = null;

  const isOn = () => !!editor;
  function loadLib() {
    if (window.Tiptap) return Promise.resolve();
    loading ??= new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = '/vendor/tiptap.min.js';
      s.onload = res; s.onerror = () => { loading = null; rej(new Error('tiptap')); };
      document.head.append(s);
    });
    return loading;
  }
  // 편집기에 글을 불러오고 커서를 마크다운 위치 caret 에. history: 사용자가 한 편집(툴바 · 붙여넣기)이면 Ctrl+Z 로 되돌릴 수 있게 기록하고,
  // 다른 코드가 넣은 값(워커 전환 · 초안 복원 · 보낸 뒤 비우기)은 기록하지 않는다 — 되돌리기가 다른 워커의 글로 가지 않게
  function setMd(md, caret, history = false) {
    syncing = true;
    try {
      editor.chain().setMeta('addToHistory', history).setContent(parse(md, editor.schema), { emitUpdate: false }).run();
      cur = serialize(editor.state.doc);
      nat.value.set.call(ta, cur.md);
      const p = mdToPos(cur.map, caret ?? cur.md.length);
      editor.commands.setTextSelection(p);
    } finally { syncing = false; }
  }
  function onUpdate() {
    if (syncing) return;
    cur = serialize(editor.state.doc);
    nat.value.set.call(ta, cur.md);
    ta.dispatchEvent(new Event('input', { bubbles: true })); // 보내기 · 임시저장 · / 목록 · 높이 · 첨부 표시
  }
  // 편집기의 키를 textarea 에 같은 이벤트로 넘긴다(버블 없이 — 문서 쪽 처리기는 원래 이벤트를 받는다). 받은 쪽이 막았으면 편집기도 멈춘다
  function forwardKey(e) {
    const f = new KeyboardEvent(e.type, { key: e.key, code: e.code, location: e.location, repeat: e.repeat, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, altKey: e.altKey, metaKey: e.metaKey, isComposing: e.isComposing || e.keyCode === 229, bubbles: false, cancelable: true });
    Object.defineProperty(f, 'keyCode', { get: () => e.keyCode });
    ta.dispatchEvent(f);
    if (f.defaultPrevented) { e.preventDefault(); e.stopPropagation(); }
  }
  function forwardPaste(view, e) {
    const f = new ClipboardEvent('paste', { clipboardData: e.clipboardData, bubbles: false, cancelable: true });
    ta.dispatchEvent(f);
    if (f.defaultPrevented) return true;
    const t = e.clipboardData?.getData('text/plain');
    if (!t) return true; // 그림 · 서식(HTML)만 있는 붙여넣기는 받지 않는다(글이 아닌 것이 섞여 들어가지 않게)
    const text = t.replace(NL, '\n');
    if (!text.includes('\n')) { view.dispatch(view.state.tr.insertText(text)); return true; }
    replaceMd(ta.selectionStart, ta.selectionEnd, text); // 여러 줄은 textarea 에 붙인 것과 같은 글이 되게 마크다운 단위로
    return true;
  }
  function replaceMd(s, e, text) {
    const v = cur.md;
    setMd(v.slice(0, s) + text + v.slice(e), s + text.length, true);
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  }
  ta._richReplace = (md) => setMd(md, undefined, true); // mdinput.js 툴바 · 단축키 · 붙여넣기 변환(되돌리기 기록에 남김)

  // textarea 속성을 편집기로 잇는다(켜져 있는 동안만)
  Object.defineProperty(ta, 'value', { configurable: true, get() { return isOn() ? cur.md : nat.value.get.call(this); }, set(v) { if (isOn() && !syncing) setMd(String(v ?? '')); else nat.value.set.call(this, v); } });
  Object.defineProperty(ta, 'selectionStart', { configurable: true, get() { if (!isOn()) return nat.selectionStart.get.call(this); const s = editor.state.selection; return posToMd(cur.map, s.from, s.empty ? 'end' : 'start'); }, set(v) { if (isOn()) this.setSelectionRange(v, Math.max(v, this.selectionEnd)); else nat.selectionStart.set.call(this, v); } });
  Object.defineProperty(ta, 'selectionEnd', { configurable: true, get() { if (!isOn()) return nat.selectionEnd.get.call(this); return posToMd(cur.map, editor.state.selection.to, 'end'); }, set(v) { if (isOn()) this.setSelectionRange(Math.min(this.selectionStart, v), v); else nat.selectionEnd.set.call(this, v); } });
  Object.defineProperty(ta, 'readOnly', { configurable: true, get() { return nat.readOnly.get.call(this); }, set(v) { nat.readOnly.set.call(this, v); editor?.setEditable(!v); } });
  const natSel = proto.setSelectionRange, natFocus = proto.focus;
  ta.setSelectionRange = function (s, e) { if (!isOn()) return natSel.apply(this, arguments); editor.commands.setTextSelection({ from: mdToPos(cur.map, s), to: mdToPos(cur.map, e ?? s) }); };
  ta.focus = function (o) { if (!isOn()) return natFocus.call(this, o); editor.view.focus(); if (!o?.preventScroll) editor.commands.scrollIntoView(); }; // 바로 포커스(commands.focus 는 한 프레임 늦어 이어서 부른 코드가 포커스를 못 봤다)
  ta._richEl = null;
  // ↑ 지난 지시 · ↓ Backlog: 커서가 화면상 맨 윗줄 · 맨 아랫줄인지(app.js caretOnFirstLine)
  ta._caretLine = (which) => {
    if (!isOn()) return null;
    const v = editor.view, s = v.state.selection, lh = parseFloat(getComputedStyle(v.dom).lineHeight) || 20;
    try {
      if (which === 'first') return v.coordsAtPos(s.from).top - v.coordsAtPos(1).top < lh / 2;
      return v.coordsAtPos(v.state.doc.content.size - 1).top - v.coordsAtPos(s.to).top < lh / 2;
    } catch { return true; }
  };

  // '```' (또는 '```js') 만 있는 줄 끝에서 개행 → 코드 블록. 개행 키는 입력 규칙을 거치지 않아 따로 본다
  function fenceToCode() {
    const { $from, empty } = editor.state.selection, p = $from.parent;
    const m = empty && p.type.name === 'paragraph' && $from.parentOffset === p.content.size && p.textContent.match(/^```(\S*)$/);
    if (!m) return false;
    return editor.chain().command(({ tr }) => { const a = $from.start(); tr.delete(a, $from.end()).setBlockType(a, a, editor.schema.nodes.codeBlock, { language: m[1] || null }); return true; }).run();
  }
  async function turnOn(focus) {
    if (editor) return;
    try { await loadLib(); } catch { toast(_t('서식 보기를 불러오지 못했어요 — 글자 입력칸을 그대로 씁니다'), 4000); setPref(false); return; }
    const md = nat.value.get.call(ta), caret = nat.selectionStart.get.call(ta);
    wrap = document.createElement('div');
    wrap.className = 'cv-rich';
    ta.after(wrap);
    editor = new window.Tiptap.Editor({
      element: wrap,
      extensions: makeExtensions(),
      content: '',
      editable: !nat.readOnly.get.call(ta),
      editorProps: {
        attributes: { class: 'cv-rich-ed', spellcheck: 'false', 'aria-label': _t('메시지 보내기'), 'aria-multiline': 'true', role: 'textbox' },
        handlePaste: forwardPaste,
        // 복사 · 잘라내기도 마크다운 그대로(기본은 체크박스 · 목록 기호가 빠진 글) — 다른 곳에 붙여도, 다시 이 칸에 붙여도 같은 글
        clipboardTextSerializer: (slice) => {
          try {
            const s = editor.schema;
            let c = slice.content, tb = [];
            c.descendants((n) => { if (n.isTextblock) { tb.push(n); return false; } return true; });
            // 한 줄 안의 일부만 골랐으면 글만(체크박스 · 목록 기호 · 코드 블록 울타리 없이)
            if (slice.openStart > 0 && tb.length === 1) c = tb[0].type.name === 'codeBlock' ? s.text(tb[0].textContent) : tb[0].content;
            const doc = s.topNodeType.create(null, c.firstChild?.isInline ? s.nodes.paragraph.create(null, c) : c);
            return serialize(doc).md;
          } catch { return slice.content.textBetween(0, slice.content.size, '\n'); }
        },
      },
      onUpdate,
      onSelectionUpdate: () => { if (!syncing) ta.dispatchEvent(new Event('click')); }, // / 목록 · 인자 힌트가 커서 위치를 다시 본다
      onBlur: () => ta.dispatchEvent(new Event('blur')),
    });
    ta._richEl = wrap;
    wrap.addEventListener('keydown', forwardKey, true);
    wrap.addEventListener('keyup', forwardKey, true);
    dropZone(wrap, (files) => attachFiles(files, (p) => insertAtCursor(ta, p)), (p) => insertAtCursor(ta, p));
    // 개행 키(Shift/Ctrl+Enter 등)는 편집기의 Enter(문단 나누기 · 목록이면 다음 항목 · 빈 항목이면 목록 끝)로
    ta._mdNewlineSaved = ta._mdNewline;
    ta._mdNewline = () => fenceToCode() || editor.commands.keyboardShortcut('Enter') || true;
    ta._mdNewlineLateSaved = ta._mdNewlineLate;
    ta._mdNewlineLate = () => {};
    box.classList.add('cv-rich-on');
    setMd(md, caret);
    chatGrow();
    if (focus) ta.focus();
  }
  function turnOff(focus) {
    if (!editor) return;
    const md = cur.md, caret = ta.selectionStart;
    editor.destroy();
    editor = null;
    wrap.remove(); wrap = null; ta._richEl = null;
    ta._mdNewline = ta._mdNewlineSaved; ta._mdNewlineLate = ta._mdNewlineLateSaved;
    box.classList.remove('cv-rich-on');
    nat.value.set.call(ta, md);
    natSel.call(ta, caret, caret);
    chatGrow();
    if (focus) natFocus.call(ta);
  }
  const getPref = () => { try { return localStorage.getItem(RICH_KEY) === '1'; } catch { return false; } };
  function setPref(on) { try { on ? localStorage.setItem(RICH_KEY, '1') : localStorage.removeItem(RICH_KEY); } catch {} }
  window.richInput = {
    get on() { return isOn(); },
    get editor() { return editor; },
    async set(on, focus = true) { setPref(on); if (on) { window.mdInput?.previewOff?.(); await turnOn(focus); } else turnOff(focus); window.mdInput?.paint?.(); },
  };
  if (getPref()) turnOn(false).then(() => window.mdInput?.paint?.());
})();
