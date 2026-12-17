// CLI 화면에서 선택창 · 메뉴를 읽는다. 채팅(카드 그리기)과 서버(누르기 직전 확인)가 같은 규칙을 쓰도록 이 파일을 함께 쓴다.
(() => {
  const BOX_RULE = /^\s*─{20,}|─\s*$/;
  const PLAIN_RULE = /^\s*─{20,}\s*$/;
  const BELOW_BOX_MAX = 8;
  const FIELD = /^\s*❯\s+(?!\d+\.)[^:]{1,60}:(?:\s|$)/; // 채워 넣는 칸("❯ City*:  …")은 목록이 아니라 입력 폼
  const TWO_COLS = /\S\s{3,}\S/;
  const MARK = /^(?:\[[ xX✓✔]\]|[✔✓✗✘●○◉◯☐☑☒▸▾→])\s+/;
  const KEY = '(?:(?:ctrl|shift|opt|alt|cmd)\\+\\S+(?: \\S)?|enter|return|esc(?:ape)?|tab|space|↑/↓|←/→|[↑↓←→]|[a-z0-9/?])';
  const HINT = new RegExp(`^(?:press )?(${KEY}) to (.+)$`, 'i');
  const SEQ = { enter: '\r', return: '\r', esc: '\x1b', escape: '\x1b', tab: '\t', 'shift+tab': '\x1b[Z', space: ' ', backspace: '\x7f', up: '\x1b[A', down: '\x1b[B', right: '\x1b[C', left: '\x1b[D' };

  // 키 이름 → 터미널로 보낼 글자. 모르는 이름이면 null
  function seqOf(name) {
    const k = String(name || '').toLowerCase();
    if (SEQ[k]) return SEQ[k];
    if (/^[a-z0-9/?]$/.test(k)) return k;
    const m = k.match(/^ctrl\+([a-z])(?: ([a-z]))?$/);
    return m ? String.fromCharCode(m[1].charCodeAt(0) - 96) + (m[2] || '') : null;
  }
  // xterm 버퍼의 보이는 화면 → [{ t: 글, a: 칸마다 b 굵게 · . 기본색 · c 다른 색/흐림 }]
  function rowsOf(buffer, rows) {
    const out = [];
    for (let i = buffer.baseY; i < buffer.baseY + rows; i++) {
      const line = buffer.getLine(i), t = line?.translateToString(true) || '';
      let a = '', g = '';
      for (let x = 0; line && a.length < t.length && x < line.length; x++) {
        const c = line.getCell(x), ch = c?.getChars() || '';
        if (c?.getWidth() === 0) continue;
        a += (!ch.trim() ? ' ' : c.isBold() ? 'b' : c.isFgDefault() && !c.isDim() ? '.' : 'c').repeat(ch.length || 1);
        g += (c.isInverse() || !c.isBgDefault() ? 'g' : ' ').repeat(ch.length || 1);
      }
      out.push({ t, a, g });
    }
    return out;
  }
  const hash = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; return h.toString(36); };
  const squash = (s) => s.replace(/\s+/g, ' ').trim();

  // 평소 입력창 · /btw 답 창 · 빈 화면이면 null, 아니면 선택창의 윗선(top)과 마지막 글 줄(last)
  function dialogTop(rows, last, alt) {
    const t = (i) => rows[i].t;
    for (let i = Math.max(0, last - 12); i <= last; i++) if (/Esc to (?:close|dismiss)/i.test(t(i)) && /copy|fork|scroll/i.test(t(i))) return null;
    const rule = [];
    for (let i = 0; i <= last; i++) if (BOX_RULE.test(t(i))) rule.push(i);
    for (let k = rule.length - 1; k > 0; k--) {
      let j = rule[k - 1] + 1;
      while (j < rule[k] && /^\s*─+\s*$/.test(t(j))) j++;
      if (j >= rule[k]) continue;
      const below = last - rule[k];
      if (/^\s*[❯›>]/.test(t(j))) {
        if (below <= BELOW_BOX_MAX) return null;
        // 입력창 아래로 / · @ 자동 완성 목록이 길게 펼쳐진 것
        if (k === rule.length - 1 && /^[❯›>]/.test(t(j)) && /[/@]/.test(rows.slice(j, rule[k]).map((r) => r.t).join(''))) return null;
      }
      if (below <= BELOW_BOX_MAX && /^\s*!/.test(t(j))) return { top: rule[k - 1], last };
      if (below > BELOW_BOX_MAX) break;
    }
    // 긴 글을 쓰느라 입력창 윗선이 화면 밖으로 나간 것
    if (!alt && rule.length === 1 && last - rule[0] <= BELOW_BOX_MAX && rule[0] > 0 && PLAIN_RULE.test(t(rule[0]))) {
      const up = rows.slice(0, rule[0]);
      if (up.some((r) => r.t) && up.every((r) => !r.t || r.t.startsWith('  '))) return null;
    }
    // 이름 있는 세션은 선택창 아래에도 가로선("── 이름 ─")이 남는다
    while (rule.length && rule.at(-1) === last) { rule.pop(); last--; while (last >= 0 && !t(last).trim()) last--; }
    if (last < 0) return null;
    if (!rule.length) return { top: -1, last };
    // 선택지 사이에 가로선이 있는 창(질문 창 등)은 번호가 1부터 시작하는 묶음까지 위로 넓힌다
    let k = rule.length - 1;
    const first = (from, to) => { for (let i = from; i < to; i++) { const m = t(i).match(/^\s*❯?\s*(\d+)\.\s/); if (m) return Number(m[1]); } return 0; };
    while (k > 0) {
      const n = first(rule[k] + 1, last + 1), up = first(rule[k - 1] + 1, rule[k]);
      if (!up || n === 1) break;
      k--;
    }
    return { top: rule[k], last };
  }
  // 맨 아래 키 안내 줄("enter to save · esc to cancel")
  function hintsOf(rows, top, last) {
    const parts = (s) => s.split(/\s+·\s*|\s·$/).map((x) => x.trim()).filter(Boolean);
    const isHint = (s) => parts(s).some((x) => HINT.test(x));
    let from = last + 1;
    for (let i = last; i > top && i > last - 4; i--) if (rows[i].t.trim() && isHint(rows[i].t)) from = i; else if (rows[i].t.trim()) break;
    const hints = [], add = (key, label) => { const k = key.toLowerCase(); if (!hints.some((h) => h.key === k)) hints.push({ key: k, label: squash(label) }); };
    for (const p of parts(rows.slice(from, last + 1).map((r) => r.t.trim()).join(' '))) { const m = p.match(HINT); if (m) add(m[1], m[2]); }
    for (let i = top + 1; i < from; i++) for (const m of rows[i].t.matchAll(/(?:^|\s)(tab|space|←\/→) to ([a-z]+)/g)) add(m[1], m[2]);
    return { hints, from };
  }
  function optionsOf(rows, top, end) {
    const cur = [];
    for (let i = top + 1; i < end; i++) if (/^\s*❯\s+\S/.test(rows[i].t)) cur.push(i);
    if (cur.length !== 1 || FIELD.test(rows[cur[0]].t)) return null;
    const at = cur[0], body = rows[at].t.replace('❯', ' '), c1 = body.search(/\S/), numbered = /^\s*\d+\.\s/.test(body);
    const mark = body.slice(c1).match(MARK), c2 = mark ? c1 + mark[0].length : c1;
    const bare = (i) => (i === at ? body : rows[i].t);
    const indent = (i) => bare(i).search(/\S/);
    const isOpt = (i) => {
      if (i === at) return true;
      const x = indent(i);
      if (numbered && new RegExp(`^\\s{0,${c1 + 1}}\\d+\\.\\s`).test(bare(i)) && Math.abs(x - c1) <= 1) return true;
      if (x !== c1 && x !== c2) return false;
      if (numbered && !MARK.test(bare(i).slice(x))) return false;
      const a = rows[i].a;
      if (a == null) return true;
      return a[x] !== 'b' && (a.includes('.') || (TWO_COLS.test(body.trim()) && TWO_COLS.test(bare(i).trim()) && !/^[↑↓]/.test(bare(i).trim())));
    };
    const opts = [];
    let more = { up: 0, down: 0 }, lo = at, hi = at;
    const field = (i) => !numbered && indent(i) === c1 && /^\s*[^:]{1,60}:(?:\s{2,}|$)/.test(bare(i));
    const outside = (i) => { const x = indent(i); return (x >= 0 && x < c1 - (numbered ? 1 : 0)) || /^\s*[╌─]{10,}/.test(rows[i].t); };
    while (lo > top + 1 && !outside(lo - 1)) lo--;
    while (hi < end - 1 && !outside(hi + 1)) hi++;
    for (let i = lo; i <= hi; i++) if (field(i)) return null;
    for (let i = lo; i <= hi; i++) {
      const m = bare(i).match(/^\s*([↑↓])\s+(\d+) more\b/);
      if (m) { more[m[1] === '↑' ? 'up' : 'down'] = Number(m[2]); continue; }
      if (isOpt(i)) {
        const s = bare(i).trim().replace(/^\d+\.\s+/, ''), p = s.split(/\s{2,}/);
        const mk = s.match(MARK);
        opts.push({ row: i, label: squash(mk ? s : p[0]).slice(0, 300), desc: mk ? '' : squash(p.slice(1).join(' ')), on: i === at });
        if (mk) { const q = s.slice(mk[0].length).split(/\s{2,}/); const o = opts.at(-1); o.label = squash(mk[0].replace(/^[→▸]\s*/, '') + q[0]); o.desc = squash(q.slice(1).join(' ')); }
      } else if (opts.length && bare(i).trim() && indent(i) >= c1 && !(rows[i].a?.[indent(i)] === 'b')) {
        const o = opts.at(-1);
        o.desc = squash(`${o.desc} ${bare(i).trim()}`).slice(0, 400);
      }
    }
    if (numbered) { const ns = opts.map((o) => Number(rows[o.row].t.match(/(\d+)\.\s/)?.[1])).filter(Boolean); if (ns.some((n, i) => i && n !== ns[i - 1] + 1)) return null; }
    if (opts.length === 1 && TWO_COLS.test(body.trim())) return null; // 한 줄에 나란히 놓인 버튼(Accept    Decline)
    const seen = new Map();
    for (const o of opts) { const k = o.label + '\n' + o.desc; o.dup = seen.get(k) || 0; seen.set(k, o.dup + 1); }
    return { options: opts, cur: opts.findIndex((o) => o.on), more, from: lo, to: hi };
  }

  // 탭 줄("Settings  Status   Config   Usage") — 바탕색이 있는 칸이 지금 탭
  function tabsOf(row) {
    const cells = [...row.t.matchAll(/\S+(?: \S+)*/g)], at = cells.findIndex((m) => (row.g || '').slice(m.index, m.index + m[0].length).includes('g'));
    return cells.length >= 3 && at > 0 && cells.every((m) => m[0].length <= 24) ? { name: cells[0][0], items: cells.slice(1).map((m) => m[0]), at: at - 1 } : null;
  }
  // 검색칸("⌕ Search settings…"). 안내 글이 보이면 빈 칸
  function searchOf(rows, from, to) {
    for (let i = from; i <= to; i++) {
      const m = rows[i].t.match(/^\s*⌕\s?(.*)$/);
      if (m) { const ph = /…$|^type to /i.test(m[1]); return { row: i, q: ph ? '' : m[1].trimEnd(), ph: ph ? m[1].trim() : '' }; }
    }
    return null;
  }

  // rows: rowsOf 결과. null 이면 평소 입력창. kind: list(고를 목록) · screen(그 밖) · alt(외부 편집기 같은 전체 화면 프로그램)
  function parse(rows, { alt = false } = {}) {
    let last = rows.length - 1;
    while (last >= 0 && !rows[last].t.trim()) last--;
    if (last < 0) return null;
    const box = dialogTop(rows, last, alt);
    if (!box) return null;
    const { top } = box;
    last = box.last;
    let first = top + 1;
    while (first < last && !rows[first].t.trim()) first++;
    const { hints, from } = hintsOf(rows, top, last);
    const title = squash(rows[first].t).replace(/ \(\d+ of \d+\)$/, '').slice(0, 120); // 줄을 옮길 때마다 바뀌는 숫자는 뺀다
    if (alt && !hints.some((h) => /^(?:esc|enter)/.test(h.key))) return { kind: 'alt', title, hints: [], options: [], first, last, bodyTo: last, sig: hash(title), cur: -1, cmd: '', perm: false, input: false, whole: false, more: { up: 0, down: 0 } };
    let cmd = '';
    for (let i = top; i >= 0 && !cmd; i--) cmd = rows[i].t.match(/^[❯›>]\s+(\/[\w:-]+)/)?.[1] || '';
    const text = rows.slice(first, last + 1).map((r) => r.t);
    const perm = text.some((t) => /^\s*Do you want to .*\?/.test(t));
    const input = !perm && text.some((t) => /⌕|type to|paste .*(?:code|here)|^\s*>\s*(?:$|\S)/i.test(t) || /^\s*!/.test(t) || FIELD.test(t));
    const list = optionsOf(rows, top, from);
    const base = { tabs: tabsOf(rows[first]), search: searchOf(rows, first, last), title, hints, first, last, cmd, perm, input, foot: from, whole: top >= 0, shell: /^\s*!/.test(text[0] || '') };
    if (list?.options.length) {
      const head = rows.slice(first, list.from).map((r) => squash(r.t)).join('\n');
      return { ...base, kind: 'list', ...list, bodyTo: list.from - 1, sig: hash(`${head}\n${list.options.map((o) => `${o.label}|${o.desc}`).join('\n')}`) };
    }
    return { ...base, kind: 'screen', options: [], cur: -1, more: { up: 0, down: 0 }, bodyTo: from - 1, sig: hash(squash(text.join(' ').replace(/[\d✢✳✶✻✽·∗*⠀-⣿]/g, ''))) };
  }
  globalThis.CliScreen = { parse, rowsOf, seqOf };
})();
