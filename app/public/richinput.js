// ---------- 채팅 입력칸 서식으로 보기 (Tiptap 편집기 · 기본 켬) ----------
// 입력칸이 쓰는 그대로 서식을 보여 준다(Notion 처럼 '[] ' → 체크박스, '**굵게**' → 굵게, '- ' → 목록, 표 · 링크).
// 툴바 오른쪽 '마크다운으로 보기'를 누르면 기호가 그대로 보이는 textarea 로 바뀐다(끈 사람만 설정에 남는다).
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

  // ======== 표 · 링크 보기 (문서는 그대로 두고 보이는 모습만 바꾼다) ========
  // 표 줄과 링크는 문서 안에서 계속 '글'이다(| a | b | · [글](주소)). 커서가 그 표 · 링크 밖에 있을 때만 화면에서 표로 그리고
  // 기호를 숨긴다(ProseMirror 장식). 커서가 들어가면 글 그대로 펼친다. 문서를 바꾸지 않으므로 보내는 글은 언제나 쓴 글 그대로다
  const TBL_DELIM = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
  function tblCells(line) {
    let s = line.trim();
    if (s.startsWith('|')) s = s.slice(1);
    if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
    const out = [];
    let c = '';
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '\\' && s[i + 1] === '|') { c += '|'; i++; } else if (s[i] === '|') { out.push(c.trim()); c = ''; } else c += s[i];
    }
    out.push(c.trim());
    return out;
  }
  const escH = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  // 칸 글: 인라인 코드 · 굵게 · 취소선 · 링크만(말풍선과 같은 모양)
  function cellHtml(s) {
    return s.split(/(`[^`\n]+`)/).map((p, i) => (i % 2 ? `<code>${escH(p.slice(1, -1))}</code>`
      : escH(p).replace(/\*\*(\S(?:.*?\S)?)\*\*/g, '<b>$1</b>').replace(/~~(\S(?:.*?\S)?)~~/g, '<s>$1</s>')
        .replace(/(^|[^!])\[([^\[\]]+)\]\(([^()\s]+)\)/g, '$1<a>$2</a>'))).join('');
  }
  // 맨 위 문단들에서 표(머리 줄 + 구분 줄 + 이어지는 줄, 빈 줄에서 끝)를 찾는다. GFM 과 같게 구분 줄의 칸 수가 머리 줄과 같아야 표
  function findTables(doc) {
    const kids = [];
    doc.forEach((n, off) => kids.push({ n, off }));
    const mdOf = (n) => { // 서식(굵게 등)이 없는 줄은 글 그대로가 마크다운이다 — 큰 글에서 줄마다 serialize 하지 않게
      let marked = false;
      n.forEach((c) => { if (c.marks.length) marked = true; });
      return marked ? serialize(doc.type.create(null, [n])).md : n.textContent;
    };
    const isP = (k) => k && k.n.type.name === 'paragraph';
    const out = [];
    for (let i = 0; i + 1 < kids.length; i++) {
      const a = kids[i], d = kids[i + 1];
      if (!isP(a) || !isP(d) || !a.n.textContent.includes('|') || !TBL_DELIM.test(d.n.textContent) || !d.n.textContent.includes('-')) continue;
      const head = mdOf(a.n), delim = mdOf(d.n);
      if (!TBL_DELIM.test(delim) || tblCells(head).length !== tblCells(delim).length) continue;
      const rows = [a, d];
      let j = i + 2;
      while (isP(kids[j]) && kids[j].n.textContent.trim()) rows.push(kids[j++]);
      const lines = rows.map((r) => (r === a ? head : r === d ? delim : mdOf(r.n)));
      out.push({ from: a.off, to: rows.at(-1).off + rows.at(-1).n.nodeSize, rows: rows.map((r) => ({ from: r.off, to: r.off + r.n.nodeSize })), lines });
      i = j - 1;
    }
    return out;
  }
  const tableMemo = new Map(); // 같은 표 글 → 같은 HTML(글 한 자 칠 때마다 모든 표를 다시 그리지 않게). 너무 커지면 비운다
  function tableHtml(lines) {
    const k = lines.join('\n');
    let h = tableMemo.get(k);
    if (h == null) { if (tableMemo.size > 500) tableMemo.clear(); tableMemo.set(k, (h = tableHtmlRaw(lines))); }
    return h;
  }
  function tableHtmlRaw(lines) {
    const n = tblCells(lines[0]).length;
    const al = tblCells(lines[1]).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : ''));
    const row = (l, tag) => `<tr>${Array.from({ length: n }, (_, k) => `<${tag}${al[k] ? ` style="text-align:${al[k]}"` : ''}>${cellHtml(tblCells(l)[k] ?? '')}</${tag}>`).join('')}</tr>`;
    return `<table><thead>${row(lines[0], 'th')}</thead><tbody>${lines.slice(2).map((l) => row(l, 'td')).join('')}</tbody></table>`;
  }
  const LINK_RE = /(^|[^!\\])\[([^\[\]\n]+)\]\(([^()\s]+)\)/g;
  function LivePreview(T) {
    const { Extension, Plugin, PluginKey, Decoration, DecorationSet, TextSelection } = T;
    if (!Decoration) return Extension.create({ name: 'amLivePreview' }); // 예전 번들(캐시)이면 없이
    const key = new PluginKey('amLivePreview');
    const tip = typeof _t === 'function' ? _t('눌러서 고치기') : '눌러서 고치기';
    const caretTo = (view, pos) => { view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos)).scrollIntoView()); view.focus(); };
    function decos(state) {
      const { doc, selection: sel } = state, out = [];
      for (const t of key.getState(state)) {
        if (sel.from <= t.to - 1 && sel.to >= t.from + 1) { // 커서가 표 안(첫 줄 맨 앞 · 마지막 줄 끝 포함) = 글 그대로 펼침
          t.rows.forEach((r, k) => out.push(Decoration.node(r.from, r.to, { class: `cv-rt-raw${k === 0 ? ' cv-rt-first' : ''}${k === t.rows.length - 1 ? ' cv-rt-last' : ''}` })));
          continue;
        }
        const html = tableHtml(t.lines);
        out.push(Decoration.widget(t.from, (view, getPos) => {
          const w = document.createElement('div');
          w.className = 'cv-rt';
          w.contentEditable = 'false';
          w.title = tip;
          w.innerHTML = html;
          // 누른 줄 끝으로 커서(머리 줄 = 첫 줄, 본문 k 번째 = k+2 번째 줄). 위치는 누를 때 다시 찾는다(그 사이 글이 바뀌었을 수 있다)
          w.addEventListener('mousedown', (e) => {
            e.preventDefault();
            const now = key.getState(view.state).find((x) => x.from === getPos());
            if (!now) return;
            const tr = e.target.closest?.('tr'), body = tr?.parentElement?.tagName === 'TBODY';
            const k = !tr ? now.rows.length - 1 : body ? Math.min(now.rows.length - 1, 2 + tr.sectionRowIndex) : 0;
            caretTo(view, now.rows[k].to - 1);
          });
          return w;
        }, { side: -1, key: `t${html}`, stopEvent: () => true, ignoreSelection: true }));
        t.rows.forEach((r) => out.push(Decoration.node(r.from, r.to, { class: 'cv-rt-hide' })));
      }
      // 링크: 커서가 밖이면 '[' · '](주소)' 를 숨기고 글만 링크 모양으로. 인라인 코드 안 · 코드 블록 · 그림(![..](..))은 그대로
      const code = state.schema.marks.code;
      doc.descendants((n, pos) => {
        if (n.type.name === 'codeBlock') return false;
        if (!n.isTextblock) return true;
        const text = n.textContent;
        if (!text.includes('](')) return false;
        for (const m of text.matchAll(LINK_RE)) {
          const s = pos + 1 + m.index + m[1].length, e = s + m[0].length - m[1].length, ls = s + 1, le = ls + m[2].length;
          if (code && doc.rangeHasMark(s, e, code)) continue;
          // 커서가 링크 안이나 바로 앞 · 바로 뒤면 기호를 숨기지 않고 옅게만(글은 링크 모양). 숨긴 기호 바로 옆에 커서가 있으면 브라우저가
          // 친 글을 보이는 링크 글 쪽에 넣고 Backspace 도 링크 글을 지웠다(실측 — 폭 없는 표지를 둬도 같았다). 글자가 보이면 커서가 정확하다
          const near = sel.from <= e && sel.to >= s, hide = near ? 'cv-rl-syn' : 'cv-rl-hide';
          out.push(Decoration.inline(s, ls, { class: hide }), Decoration.inline(ls, le, { class: 'cv-rl', title: m[3] }), Decoration.inline(le, e, { class: hide }));
        }
        return false;
      });
      return DecorationSet.create(doc, out);
    }
    // 화살표로 접힌 표에 들어가기 — 숨긴 줄은 브라우저가 건너뛰므로 직접 옮긴다(↓ → 첫 줄 맨 앞, ↑ → 마지막 줄 끝, → · ← 도 같게)
    function handleKeyDown(view, e) {
      if (e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return false;
      const fwd = e.key === 'ArrowDown' || e.key === 'ArrowRight', back = e.key === 'ArrowUp' || e.key === 'ArrowLeft';
      if (!fwd && !back) return false;
      const { selection: sel } = view.state, $f = sel.$from;
      if (!sel.empty || $f.depth !== 1) return false;
      const dir = { ArrowDown: 'down', ArrowUp: 'up', ArrowRight: 'right', ArrowLeft: 'left' }[e.key];
      const t = key.getState(view.state).find((x) => (fwd ? x.from === $f.after(1) : x.to === $f.before(1)));
      if (!t || !view.endOfTextblock(dir)) return false;
      caretTo(view, fwd ? t.from + 1 : t.to - 1);
      return true;
    }
    return Extension.create({
      name: 'amLivePreview',
      addProseMirrorPlugins: () => [new Plugin({
        key,
        state: { init: (_, s) => findTables(s.doc), apply: (tr, v, _o, s) => (tr.docChanged ? findTables(s.doc) : v) },
        props: { decorations: decos, handleKeyDown },
      })],
    });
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
          // 줄 맨 앞 ``` 를 치는 순간 코드 블록(공백 · 개행을 기다리지 않는다). 언어 이름(```js)은 붙여넣기 · 불러온 글에서만 남는다(fenceToCode)
          new InputRule({ find: /^```()$/, handler: ({ state, range, match }) => { state.tr.delete(range.from, range.to).setBlockType(range.from, range.from, s.codeBlock, { language: match[1] || null }); } }),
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
    // 코드 블록 · 인용이 문서 맨 끝(맨 앞)에 있으면 (화면상) 마지막(첫) 줄에서 ↓(↑) → 블록 아래(위)에 빈 줄을 만들어 나간다.
    // 블록 밖에 줄이 있으면 기본 이동에 맡긴다. 인용은 안에 문단이 여럿일 수 있어 가장 가까운 인용 조상을 블록으로 본다
    const exitBlock = (editor, type, down) => {
      const { state, view } = editor, { $from, empty } = state.selection;
      if (!empty) return false;
      let d = $from.depth;
      while (d > 0 && $from.node(d).type.name !== type) d--;
      if (!d) return false;
      if (down ? $from.after(d) !== state.doc.content.size : $from.before(d) !== 0) return false;
      const lh = parseFloat(getComputedStyle(view.dom).lineHeight) || 20;
      const edge = view.coordsAtPos(down ? $from.end(d) - (type === 'codeBlock' ? 0 : 1) : $from.start(d) + (type === 'codeBlock' ? 0 : 1)).top;
      if (Math.abs(edge - view.coordsAtPos($from.pos).top) >= lh / 2) return false;
      const at = down ? $from.after(d) : 0;
      return editor.chain().insertContentAt(at, { type: 'paragraph' }).setTextSelection(at + 1).scrollIntoView().run();
    };
    const codeExitDown = (editor) => exitBlock(editor, 'codeBlock', true);
    const codeExitUp = (editor) => exitBlock(editor, 'codeBlock', false);
    return [
      LivePreview(T),
      StarterKit.configure({
        italic: false, underline: false, link: false, horizontalRule: false, hardBreak: false, trailingNode: false,
        bold: false, strike: false, code: false, // 아래에서 입력 규칙만 뺀 것으로 다시 넣는다
        bulletList: false, orderedList: false, blockquote: false, heading: false, codeBlock: false,
      }),
      T.Bold.extend(noRules), T.Strike.extend(noRules), T.Code.extend(noRules),
      T.BulletList.extend(noRules), T.OrderedList.extend(noRules), T.Blockquote.extend({ ...noRules, addKeyboardShortcuts: () => ({
        ArrowDown: ({ editor }) => exitBlock(editor, 'blockquote', true),
        ArrowUp: ({ editor }) => exitBlock(editor, 'blockquote', false),
      }) }),
      T.Heading.extend(noRules), T.CodeBlock.extend({ ...noRules, addKeyboardShortcuts: () => ({
        ArrowDown: ({ editor }) => codeExitDown(editor),
        ArrowUp: ({ editor }) => codeExitUp(editor),
        // ``` 치자마자 블록이 되므로 예전 습관('``` 다음 개행')이 첫 줄을 비우지 않게 빈 블록의 개행은 버린다
        Enter: ({ editor }) => { const p = editor.state.selection.$from.parent; return p.type.name === 'codeBlock' && p.content.size === 0; },
      }) }),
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
  // 마크다운 위치 [a, b) → 편집기 화면의 DOM Range — 받아쓰기 교정 형광펜(dictate.js, CSS Custom Highlight)이 쓴다
  ta._richDomRange = (a, b) => {
    if (!isOn()) return null;
    try {
      const v = editor.view, f = v.domAtPos(mdToPos(cur.map, a)), t = v.domAtPos(mdToPos(cur.map, b)), r = document.createRange();
      r.setStart(f.node, f.offset); r.setEnd(t.node, t.offset);
      return r;
    } catch { return null; }
  };
  // ↑ 지난 지시 · ↓ Backlog: 커서가 화면상 맨 윗줄 · 맨 아랫줄인지(app.js caretOnFirstLine)
  ta._caretLine = (which) => {
    if (!isOn()) return null;
    const v = editor.view, s = v.state.selection, lh = parseFloat(getComputedStyle(v.dom).lineHeight) || 20;
    try {
      // 코드 블록 · 인용 안의 ↑ ↓ 는 지난 지시 · Backlog 대신 블록 밖으로(exitBlock)
      const $p = which === 'first' ? s.$from : s.$to;
      for (let d = $p.depth; d > 0; d--) if (['codeBlock', 'blockquote'].includes($p.node(d).type.name)) return false;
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
    // 못 불러오면 이번만 글 입력칸으로 쓴다. 설정은 그대로 둬 다음에 다시 시도한다
    try { await loadLib(); } catch { toast(_t('서식 보기를 불러오지 못했어요 — 글자 입력칸을 그대로 씁니다'), 4000); return; }
    if (editor || !getPref()) return; // 불러오는 사이 껐거나(마크다운으로 보기) 이미 켜졌으면 그대로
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
  // 서식으로 보기가 기본이다. 끈 사람만 '0' 을 남긴다(예전엔 켠 사람만 '1' 을 남겼다 — '1' 도 켬으로 읽는다)
  const getPref = () => { try { return localStorage.getItem(RICH_KEY) !== '0'; } catch { return true; } };
  function setPref(on) { try { on ? localStorage.removeItem(RICH_KEY) : localStorage.setItem(RICH_KEY, '0'); } catch {} }
  window.richInput = {
    get on() { return isOn(); },
    get editor() { return editor; },
    async set(on, focus = true) { setPref(on); if (on) await turnOn(focus); else turnOff(focus); window.mdInput?.paint?.(); },
  };
  if (getPref()) turnOn(false).then(() => window.mdInput?.paint?.());
})();
