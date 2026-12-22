// 채팅 카드에서 CLI 선택창을 대신 누른다. 카드가 그려진 뒤 화면이 바뀌었을 수 있어, 키를 보내기 직전에 화면을 다시 읽어 확인한다.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import './public/cliscreen.js';
const { Terminal } = createRequire(import.meta.url)('@xterm/headless');
const { parse, rowsOf, seqOf } = globalThis.CliScreen;

const CLOSE_CHECK_MS = 500, SETTLE_MS = 400, STEP_WAIT_MS = 1500, POLL_MS = 40, MAX_STEPS = 80, TEXT_CHUNK = 8, LOG_MAX = 200;
const NAV = new Set(['up', 'down', 'left', 'right', 'esc', 'tab', 'shift+tab', 'backspace']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 줄 하나 → [[글, 속성(b 굵게 · d 흐리게 · i 반전)], …]
function runsOf(line) {
  const out = [];
  for (let x = 0; line && x < line.length; x++) {
    const c = line.getCell(x);
    if (!c || c.getWidth() === 0) continue;
    const k = [c.isBold() && 'b', c.isDim() && 'd', c.isInverse() && 'i'].filter(Boolean).join(' '), last = out.at(-1), ch = c.getChars() || ' ';
    if (last && last[1] === k) last[0] += ch; else out.push([ch, k]);
  }
  while (out.length && !out.at(-1)[1].includes('i') && !out.at(-1)[0].trim()) out.pop();
  if (out.length && !out.at(-1)[1].includes('i')) out.at(-1)[0] = out.at(-1)[0].trimEnd();
  return out;
}
// view: 카드에 그릴 줄(body 위쪽 글 · tail 목록 아래 글)도 함께
export async function screenFrom(snap, view = false) {
  if (!snap?.data || !snap.cols) return null;
  const t = new Terminal({ cols: snap.cols, rows: snap.rows, scrollback: 0, allowProposedApi: true });
  try {
    await new Promise((r) => t.write(snap.data, r));
    const b = t.buffer.active;
    const s = parse(rowsOf(b, t.rows), { alt: b.type === 'alternate' });
    if (!s || !view) return s;
    const lines = (from, to) => { const o = []; for (let i = from; i <= to; i++) o.push(runsOf(b.getLine(b.baseY + i))); return o; };
    return { ...s, cols: t.cols, body: s.kind === 'alt' ? [] : lines(s.first, s.bodyTo), tail: s.kind === 'list' ? lines(s.to + 1, s.foot - 1) : [] };
  } finally { t.dispose(); }
}

export function createScreens({ snapshot, file, version, onClosed }) {
  const busy = new Set();
  const read = async (w) => screenFrom(await snapshot(w.id));
  const same = (a, b) => a.label === b.label && a.desc === b.desc;

  // 조건에 맞는 화면이 될 때까지 다시 읽는다. 다른 창으로 바뀌었으면 null
  async function waitFor(w, title, ok) {
    for (const end = Date.now() + STEP_WAIT_MS; Date.now() < end;) {
      await sleep(POLL_MS);
      const s = await read(w);
      if (!s || s.title !== title) return null;
      if (ok(s)) return s;
    }
    return null;
  }
  // 키를 보낸 뒤 CLI 가 다시 그린 화면 — 카드를 바로 그리게 응답에 담는다. 바뀌지 않는 키(목록 끝에서 ↓ 등)는 잠깐만 기다린다
  const look = (x) => JSON.stringify([x.kind, x.title, x.sig, x.cur, x.from, x.hints]);
  async function settled(w, s) {
    const was = look(s);
    for (const end = Date.now() + SETTLE_MS; Date.now() < end;) {
      await sleep(POLL_MS);
      const v = await screenFrom(await snapshot(w.id), true);
      if (!v || look(v) !== was) return v;
    }
    return undefined;
  }
  const hint = (s, key, label = /./) => s.hints.some((h) => h.key === key && label.test(h.label));
  // 탭 줄이나 검색칸에 들어가 있으면 Enter · Space 가 목록에 듣지 않는다
  const offList = (s) => hint(s, '↓') && !hint(s, 'enter') && !hint(s, 'space');

  // 자리(탭 줄 · 검색칸 · 목록)를 옮기는 키. 키 안내가 바뀌면 옮겨진 것
  const moved = (w, s, key) => { w.term.write(seqOf(key)); const was = JSON.stringify(s.hints); return waitFor(w, s.title, (x) => JSON.stringify(x.hints) !== was); };

  async function search(w, s, text) {
    if (!s.search) return 'changed';
    // 탭 줄이나 목록에 있으면 친 글자가 검색칸에 들어가지 않는다
    for (let n = 0; !s.search.q && n < 3; n++) {
      const slash = hint(s, '/');
      if (!slash && !(offList(s) && hint(s, '←/→', /switch/i))) break;
      s = await moved(w, s, slash ? '/' : 'down');
      if (!s?.search) return 'missed';
      if (slash) break;
    }
    const was = [...s.search.q], now = [...text];
    let n = 0;
    while (n < was.length && was[n] === now[n]) n++;
    for (let i = was.length; i > n; i--) { w.term.write(seqOf('backspace')); await sleep(15); }
    if (now.length > n) w.term.write(now.slice(n).join(''));
    return (await waitFor(w, s.title, (x) => x.search?.q === text.trimEnd())) ? null : 'missed';
  }
  async function tab(w, s, i) {
    if (!s.tabs?.items[i]) return 'changed';
    if (s.search?.q) { const e = await search(w, s, ''); if (e) return e; s = await read(w); }
    for (let n = 0; s?.tabs && n < 12; n++) {
      const at = s.tabs.at, title = s.title;
      if (at === i) return null;
      if (!hint(s, '←/→', /switch/i)) { // 목록이나 검색칸 안 — 탭을 옮길 수 있는 자리로 먼저 나간다
        const up = hint(s, '↑', /tab/i);
        if (!up && !offList(s)) return 'missed';
        s = await moved(w, s, up ? 'up' : 'down');
        continue;
      }
      w.term.write(seqOf(i > at ? 'right' : 'left'));
      s = await waitFor(w, title, (x) => x.tabs && x.tabs.at !== at);
    }
    return 'missed';
  }

  // 목표 줄까지 한 칸씩 옮기며 매번 화면을 확인하고, 그 줄에 멈춘 것을 본 뒤에만 고른다
  async function pick(w, s, body) {
    const want = s.options[body.i];
    if (s.kind !== 'list' || s.sig !== body.sig || !want) return 'changed';
    for (let n = 0; offList(s) && n < 3; n++) {
      s = await moved(w, s, 'down');
      if (!s || s.kind !== 'list' || s.sig !== body.sig) return 'missed';
    }
    const alone = s.options.filter((o) => same(o, want)).length === 1;
    for (let n = 0, from = s.cur; ; n++) {
      const here = s.options[s.cur];
      if (here && same(here, want) && (alone || s.cur === body.i)) break;
      const at = alone ? s.options.findIndex((o) => same(o, want)) : body.i;
      if (n >= MAX_STEPS || at < 0 || (n && Math.sign(at - s.cur) !== Math.sign(body.i - from))) return 'missed';
      w.term.write(seqOf(at > s.cur ? 'down' : 'up'));
      const end = Date.now() + STEP_WAIT_MS, was = JSON.stringify([here?.label, here?.desc, s.cur]);
      let next = null;
      while (Date.now() < end) {
        await sleep(POLL_MS);
        next = await read(w);
        if (!next || next.kind !== 'list' || next.title !== s.title) return 'changed';
        if (next.perm && next.sig !== body.sig) return 'changed';
        const o = next.options[next.cur];
        if (JSON.stringify([o?.label, o?.desc, next.cur]) !== was) break;
        next = null;
      }
      if (!next) return 'missed';
      s = next;
    }
    if (s.perm && s.sig !== body.sig) return 'changed';
    if (body.move) return null;
    const key = (k) => s.hints.some((h) => h.key === k);
    w.term.write(!key('enter') && key('space') ? ' ' : '\r');
    return null;
  }

  async function act(w, body) {
    const opener = w.sentPrompt; // 이 창을 띄운 명령. 닫힌 뒤 새로 보낸 명령과 섞이지 않게 지금 잡아 둔다
    const r = await run(w, body);
    if (r.ok && opener && body.op !== 'seen') setTimeout(async () => { if (w.sentPrompt === opener && !(await read(w))) onClosed(w, opener); }, CLOSE_CHECK_MS);
    return r;
  }
  async function run(w, body) {
    if (busy.has(w.id)) return { error: 'busy' };
    busy.add(w.id);
    try {
      const s = await read(w);
      if (!s) return { error: 'gone' };
      if (body.op === 'pick') { const e = await pick(w, s, body); return e ? { error: e } : { ok: true }; }
      if (body.op === 'key') {
        const seq = seqOf(body.key);
        if (!seq) return { error: 'key' };
        // 옮기기 · 닫기는 같은 창이면 되지만, 무언가를 정하는 키는 카드에 보이던 내용 그대로일 때만
        if (NAV.has(body.key) ? s.title !== body.title && body.key !== 'esc' : s.sig !== body.sig || s.cur !== (body.cur ?? -1)) return { error: 'changed' };
        for (let i = Math.min(Math.max(1, Number(body.times) || 1), 30); i > 0; i--) { w.term.write(seq); if (i > 1) await sleep(POLL_MS); }
        return { ok: true, scr: await settled(w, s) };
      }
      if (body.op === 'search' || body.op === 'tab') {
        if (s.title !== body.title) return { error: 'changed' };
        const e = body.op === 'tab' ? await tab(w, s, body.i) : await search(w, s, String(body.text || '').replace(/[\x00-\x1f\x7f]/g, '').slice(0, 80));
        return e ? { error: e } : { ok: true };
      }
      if (body.op === 'text') {
        if (s.title !== body.title) return { error: 'changed' };
        const text = String(body.text || '').replace(/[\x00-\x1f\x7f]/g, '').slice(0, 4000);
        const chars = [...text];
        for (let i = 0; i < chars.length; i += TEXT_CHUNK) { w.term.write(chars.slice(i, i + TEXT_CHUNK).join('')); await sleep(15); }
        return { ok: true };
      }
      if (body.op === 'seen') { note(s); return { ok: true }; }
      return { error: 'op' };
    } finally { busy.delete(w.id); }
  }

  // 전용 모양으로 읽지 못한 화면 기록. 화면 글은 남기지 않고 제목과 키 이름만, 같은 화면은 한 줄로
  const load = () => { try { const a = JSON.parse(fs.readFileSync(file, 'utf8')); return Array.isArray(a) ? a : []; } catch { return []; } };
  function note(s) {
    if (s.kind === 'list' || s.shell) return;
    const title = s.kind === 'alt' || !s.whole ? '' : s.title.replace(/\S+@\S+/g, '<email>').replace(/(?:~|[A-Za-z]:)?[\\/]\S+/g, '<path>').replace(/\d+/g, '#').slice(0, 60);
    const item = { kind: s.kind, cmd: s.cmd || '', title, keys: s.hints.map((h) => h.key) };
    const id = JSON.stringify(item), list = load(), now = new Date().toISOString(), v = version() || '';
    const old = list.find((x) => JSON.stringify({ kind: x.kind, cmd: x.cmd, title: x.title, keys: x.keys }) === id);
    if (old?.version === v) return;
    if (old) Object.assign(old, { version: v, lastAt: now });
    else list.push({ ...item, version: v, firstAt: now, lastAt: now });
    try { fs.writeFileSync(file, `${JSON.stringify(list.slice(-LOG_MAX), null, 1)}\n`); } catch {}
  }
  return { act, view: async (w) => screenFrom(await snapshot(w.id), true) };
}
