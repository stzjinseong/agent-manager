// 세션 프로파일러 — Claude Code 트랜스크립트(.jsonl)를 증분으로 읽어 턴별 토큰·비용을 집계한다.
// 형식은 공식 계약이 아니다(버전마다 바뀔 수 있음). v2.1.284 실측 기준:
//  - assistant 줄: message.id, message.model, message.usage{input_tokens, cache_creation_input_tokens,
//    cache_read_input_tokens, output_tokens, cache_creation{ephemeral_5m/1h_input_tokens}}, content[] 의 tool_use.
//    한 메시지가 스트리밍 블록마다 같은 id 로 여러 줄 기록되므로 id 기준으로 마지막 usage 만 반영한다.
//  - user 줄: content 가 문자열(또는 text 블록)이면 사람이 보낸 질문 = 턴 경계. tool_result 는 턴 내부.
//  - 서브에이전트: <세션파일명>/subagents/agent-*.jsonl, 옆의 .meta.json 의 toolUseId 가
//    메인 트랜스크립트에서 그 서브에이전트를 띄운 tool_use id 다 → 해당 턴에 귀속.
//  - 파일 수정: Edit/Write 결과가 담긴 user 줄의 toolUseResult{ filePath, structuredPatch[{oldStart, oldLines, newStart,
//    newLines, lines['+…'|'-…'|' …']}], userModified }. 새로 만든 파일(Write, type 'create')은 patch 가 비고 content 만 있다.
//    서브에이전트 트랜스크립트에도 같은 모양으로 남는다 → 띄운 메인 턴에 귀속. 셸 명령(Bash)으로 바뀐 파일은
//    트랜스크립트에 내용이 없어 서버가 git 으로 명령 전후를 비교해 p.shellEdits 에 넣는다(shelldiff.js).
import fs from 'node:fs';
import path from 'node:path';
import { priceFor, costOf, windowFor } from './pricing.js';

const MAX_TURNS = 200;
const READ_CHUNK = 8 * 1024 * 1024; // readLines 한 번에 읽는 크기
const KEYS = ['input', 'cacheWrite', 'cacheRead', 'output', 'cost'];

export function createProfile(file) {
  return {
    path: file, offset: 0, rest: '', timer: null,
    subDir: path.join(path.dirname(file), path.basename(file, '.jsonl'), 'subagents'),
    msgs: new Map(), // message.id → { turn, usage }
    toolTurn: new Map(), // tool_use id → turn
    subs: new Map(), // 서브에이전트 파일 → 상태
    toolResults: new Set(), // 결과가 돌아온 tool_use id (포그라운드 서브에이전트 완료 판정)
    doneAgents: new Set(), // 완료 알림(<task-notification>) 또는 SubagentStop 훅으로 끝난 agentId
    think: null, // 이번 턴의 마지막 생각(thinking) 전문(2000자까지) { text, ts } — 채팅 '생각 중' 자리에 지금 하는 일로 보여 준다
    resumedAgents: new Set(), // SendMessage 로 다시 깨운 agentId — 처음 실행의 완료 알림으로 끝난 것으로 남아 있으면 안 된다
    // 백그라운드 작업 (Monitor 감시 · run_in_background 명령). 턴이 끝나도 계속 돈다 → '백그라운드 대기' 판정용
    bgTasks: new Map(), // task id → { kind: 'monitor'|'shell', desc, startedAt, expiresAt, done }
    bgCalls: new Map(), // 백그라운드로 시작한 tool_use id → { kind, desc } (결과에서 task id 를 읽기 전까지)
    turns: [], tools: {}, model: null, modelAt: 0, compactions: 0, context: 0, unpriced: false,
    // 시간 측정: 직전 이벤트 시각, 진행 중인 도구 구간, 도구 호출별 시작
    lastTs: 0, seg: null, toolStart: new Map(), toolTime: {},
    // 도구 결과에 담긴 이미지(Read 로 연 그림, MCP 스크린샷 등). 서버가 읽을 때마다 꺼내 파일로 저장하고 비운다
    shots: [],
    // 세션 전체 누적 — turns 는 최근 MAX_TURNS 개만 들고 있어, 합계를 거기서 더하면 긴 세션에서 작게 나왔다
    sess: { ...empty(), thinking: 0, calls: 0, tools: 0 },
    miss: { n: 0, cost: 0, reasons: {} }, // 캐시 재작성(턴이 끝날 때 확정해 센다)
    apiErrors: [], quota: null, // API 오류(429 등)·사용량 한도 — Claude Code 가 '<synthetic>' 응답 줄로 남긴다
    toolErrors: 0, toolErrBy: {}, // 도구 결과 is_error
    compactLog: [], // compact_boundary.compactMetadata
    edits: [], editSeen: new Set(), // Edit/Write 로 고친 파일 이력 (diff 보기) — editOf. editSeen: 같은 결과가 두 번 기록돼도 한 번만
    diffClearedAt: 0, // diff 목록 비우기(🗑) 시각 — 그때까지의 수정은 다시 읽어도 담지 않는다(clearEdits)
    shellEdits: [], // 셸 명령으로 바뀐 파일 (서버가 git 비교로 채운다 — 트랜스크립트엔 없음)
    // 채팅 보기용 대화 목록 — 서버가 워커 세션에만 [] 로 켠다(사용자 프로파일은 전체 기록을 읽으므로 null 그대로).
    // 항목: { seq, rev, k:'u'(요청)|'n'(알림)|'a'(답 글)|'t'(도구)|'x'(중단)|'e'(API 오류), ts, text?, name?, arg?, st?, ms?(도구 소요) }
    // rev 는 새로 생기거나 바뀔 때마다(도구 결과 ok/err) 오른다 — 화면은 since=rev 로 바뀐 것만 받는다
    chat: null, chatSeq: 0, chatRev: 0, chatGen: 0, chatTools: new Map(), chatSeen: new Set(),
  };
}

const CHAT_MAX = 300, CHAT_TEXT = 20_000;
function chatPush(p, it) {
  if (!p.chat) return null;
  it.seq = ++p.chatSeq; it.rev = ++p.chatRev;
  p.chat.push(it);
  if (p.chat.length > CHAT_MAX) { const old = p.chat.shift(); if (old.id) p.chatTools.delete(old.id); }
  return it;
}
// 도구 칩에 붙일 짧은 인자 — 파일은 이름만, 셸은 명령 첫 줄
function chipArg(name, inp) {
  const f = inp.file_path || inp.notebook_path || inp.path;
  if (f) return String(f).split(/[\\/]/).filter(Boolean).pop() || null;
  const s = inp.command || inp.pattern || inp.url || inp.description || inp.query || inp.prompt || inp.skill || '';
  return String(s).split('\n')[0].slice(0, 60) || null;
}

const empty = () => Object.fromEntries(KEYS.map((k) => [k, 0]));

const MAX_EDIT_LINES = 3000; // 아주 큰 파일을 통째로 쓴 경우 메모리·전송량이 커지지 않게 수정 하나의 줄 수를 자른다
// diff 보관 기준: 파일을 고친 최근 요청 KEEP_REQUESTS 개까지, 바뀐 줄을 다 합쳐 MAX_DIFF_LINES 줄까지 — 넘으면 오래된 요청부터 통째로 뺀다
// (가장 최근 요청은 늘 남김). 건수가 아니라 요청 단위라 한 요청의 기록이 중간에 잘리지 않는다. MAX_EDITS 는 줄이 없는 기록(삭제·바이너리)용 안전판
export const KEEP_REQUESTS = 30, MAX_DIFF_LINES = 20_000;
const MAX_EDITS = 2000;

// 도구 결과(toolUseResult) → 수정 이력 한 건. 수정이 아니면 null
function editOf(r, id, tool, turn, ts) {
  if (!r || typeof r !== 'object' || typeof r.filePath !== 'string') return null;
  let hunks;
  if (Array.isArray(r.structuredPatch) && r.structuredPatch.length) hunks = r.structuredPatch;
  else if (r.type === 'create' && typeof r.content === 'string') {
    const lines = r.content.replace(/\n$/, '').split('\n');
    hunks = [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: lines.length, lines: lines.map((l) => `+${l}`) }];
  } else return null;
  return { id, ts, turn: turn?.n ?? null, tool: tool || null, file: r.filePath, kind: r.type === 'create' ? 'create' : 'edit',
    ...trimHunks(hunks), userModified: Boolean(r.userModified) };
}
// +/− 를 세고, 아주 긴 변경은 앞 MAX_EDIT_LINES 줄만 남긴다 (cut). 셸 명령 비교 결과도 같은 규칙
export function trimHunks(hunks) {
  let add = 0, del = 0, budget = MAX_EDIT_LINES, cut = false;
  hunks = hunks.map((h) => {
    const lines = Array.isArray(h.lines) ? h.lines : [];
    for (const l of lines) { if (l[0] === '+') add++; else if (l[0] === '-') del++; }
    const keep = lines.slice(0, Math.max(0, budget));
    if (keep.length < lines.length) cut = true;
    budget -= keep.length;
    return { oldStart: h.oldStart, oldLines: h.oldLines, newStart: h.newStart, newLines: h.newLines, lines: keep };
  }).filter((h) => h.lines.length);
  return { add, del, cut, hunks };
}
function pushEdit(p, ed) {
  if (ed.ts <= p.diffClearedAt) return null;
  p.edits.push(ed);
  // 긴 트랜스크립트를 읽는 동안에도 메모리가 불지 않게 가끔 — 이때는 Edit/Write 만(셸 수정은 아직 안 읽은 턴에 속할 수 있어 다 읽은 뒤에)
  if (p.edits.length % 50 === 0) pruneEdits(p, false);
}
const editLines = (ed) => (ed.hunks || []).reduce((a, h) => a + h.lines.length, 0);
// 보관 기준(KEEP_REQUESTS · MAX_DIFF_LINES · MAX_EDITS)에 맞게 오래된 요청의 수정을 뺀다 — Edit/Write 와 셸 수정을 같은 요청 단위로
export function pruneEdits(p, withShell = true) {
  // 상태를 보낼 때마다 불리므로(profileSummary) 수정·턴 수가 그대로면 건너뛴다
  const key = `${withShell}:${p.edits.length}:${p.shellEdits.length}:${p.turns.length}:${p.turns.at(-1)?.n}`;
  if (p.pruneKey === key) return false;
  p.pruneKey = key;
  const all = withShell ? allEdits(p) : p.edits;
  const lines = new Map(), count = new Map(), order = [];
  for (let i = all.length - 1; i >= 0; i--) {
    const t = all[i].turn ?? null;
    if (!lines.has(t)) { lines.set(t, 0); count.set(t, 0); order.push(t); } // 최근에 고친 요청부터
    lines.set(t, lines.get(t) + editLines(all[i])); count.set(t, count.get(t) + 1);
  }
  const keep = new Set();
  let sumL = 0, sumN = 0;
  for (const t of order) {
    if (keep.size >= KEEP_REQUESTS) break;
    if (keep.size && (sumL + lines.get(t) > MAX_DIFF_LINES || sumN + count.get(t) > MAX_EDITS)) break;
    keep.add(t); sumL += lines.get(t); sumN += count.get(t);
  }
  if (keep.size === order.length) return false;
  const turnOfShell = (ed) => (p.toolTurn.get(ed.toolUseId) || turnAt(p, ed.ts))?.n ?? null;
  p.edits = p.edits.filter((ed) => keep.has(ed.turn ?? null));
  if (withShell) p.shellEdits = p.shellEdits.filter((ed) => keep.has(turnOfShell(ed)));
  return true;
}

function usageOf(m, p) {
  const u = m.usage;
  const write = u.cache_creation_input_tokens || 0;
  const w1h = u.cache_creation?.ephemeral_1h_input_tokens || 0;
  const usage = {
    input: u.input_tokens || 0, cacheWrite: write, cacheRead: u.cache_read_input_tokens || 0, output: u.output_tokens || 0,
    w1h, w5: Math.max(0, write - w1h),
    thinking: u.output_tokens_details?.thinking_tokens || 0, // 출력 중 사고(thinking) 토큰 — 출력에 포함된 값
  };
  const price = priceFor(m.model);
  if (!price && m.model && m.model !== '<synthetic>') p.unpriced = true;
  usage.cost = costOf(usage, price);
  return usage;
}

function promptText(e) {
  if (e.isMeta || e.isSidechain) return null;
  const c = e.message?.content;
  // 사람이 이미지를 붙인 지시는 [text, image] 블록으로 온다 — 글만 모으고, 글 없이 이미지뿐이면 '(이미지)'
  let text = typeof c === 'string' ? c
    : Array.isArray(c) && c.length && c.every((b) => b.type === 'text' || b.type === 'image')
      ? (c.some((b) => b.type === 'text') ? c.filter((b) => b.type === 'text').map((b) => b.text).join('\n') : '(이미지)') : null;
  if (text == null) return null;
  // 슬래시 명령은 '<command-message>이름</command-message><command-name>/이름</command-name>' 처럼 command-message 가 앞에 올 때가
  // 있다(스킬 · 커스텀 명령) — 아래에서 거르면 채팅 보기에 내 글이 안 보였다. command-name 이 있으면 '/이름 인자' 로 살린다
  const cmd = text.match(/<command-name>([^<]+)<\/command-name>/);
  if (cmd) { const args = text.match(/<command-args>([^<]*)<\/command-args>/); return `${cmd[1]} ${args?.[1] || ''}`.trim() || null; }
  if (/^<(local-command-stdout|local-command-stderr|command-message)/.test(text)) return null;
  // 끼워 넣은 알림(system-reminder 블록뿐)은 버리되, 사람이 그 태그로 시작하는 글을 보낸 것은 살린다 — 버리면 흐린 말풍선이 지워지지 않고 남았다
  if (text.startsWith('<system-reminder') && !text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim()) return null;
  // 백그라운드 작업 완료 알림도 모델 턴을 일으키므로 턴으로 세되, 사람 질문과 구분되게 표시
  if (text.startsWith('<task-notification>')) {
    const sum = text.match(/<summary>([^<]*)<\/summary>/);
    return `🔔 ${sum ? sum[1] : '백그라운드 작업 알림'}`;
  }
  return text.trim() || null;
}

// 캐시 재작성: 이전 턴이 있는데 첫 호출이 캐시를 거의 못 읽고 크게 새로 썼다. 원인은 API 가 진단을 붙여 주면
// 그 값(diagnostics.cache_miss_reason.type)을, 없으면 공백 시간으로 만료를 추정한다. 단가는 그 턴의 모델 기준
function missOf(t) {
  const f = t.first;
  if (!t.hasPrev || !f || f.cacheWrite < 10_000 || f.cacheWrite <= f.cacheRead) return null;
  const ttl = f.w1h > 0 ? 3600_000 : 300_000;
  const price = priceFor(t.model);
  // 같은 토큰을 읽었으면 냈을 값과의 차이
  const extra = price ? (f.cacheWrite * price.input * (f.w1h > 0 ? 2 : 1.25) - f.cacheWrite * price.read) / 1e6 : null;
  return { tokens: f.cacheWrite, gap: t.gap, ttl, expired: t.gap != null && t.gap > ttl, extra, reason: t.missReason || null };
}
const missKey = (m) => m.reason || (m.expired ? 'expired' : 'unknown');
function countMiss(p, t) {
  if (t.missCounted) return;
  t.missCounted = true;
  const m = missOf(t);
  if (!m) return;
  p.miss.n++; p.miss.cost += m.extra || 0;
  p.miss.reasons[missKey(m)] = (p.miss.reasons[missKey(m)] || 0) + 1;
}

function newTurn(p, text, ts) {
  closeSeg(p);
  const last = p.turns.at(-1);
  if (last) countMiss(p, last); // 앞 턴은 이제 바뀌지 않는다 → 캐시 재작성 확정
  const t = { n: (last?.n || 0) + 1, prompt: text.slice(0, 200), start: ts, end: ts, calls: 0, tools: 0, firstId: null, first: null,
    firstAt: null, modelMs: 0, toolWallMs: 0, toolPer: {}, ...empty(), thinking: 0, toolErrors: 0, model: null,
    hasPrev: Boolean(last), gap: last ? ts - last.end : null, missReason: null, missCounted: false };
  p.turns.push(t);
  p.think = null;
  if (p.turns.length > (p.maxTurns || MAX_TURNS)) p.turns.shift(); // 사용자 프로파일(userprofile.js)은 전부 들고 읽는다
  return t;
}

// 도구 구간(모델이 도구를 부른 순간 → 마지막 도구 결과)을 닫아 턴의 도구 시간에 더한다.
// 병렬 도구는 겹치므로 개별 합이 아니라 이 벽시계 구간으로 잰다.
function closeSeg(p) {
  if (!p.seg) return;
  // 도구는 tool_use 블록이 써지자마자 실행되므로 모델 생성과 겹친다 — 겹친 부분은 모델 시간으로 두고 그 뒤만 도구 시간
  p.seg.turn.toolWallMs += Math.max(0, p.seg.end - Math.max(p.seg.start, p.seg.modelEnd));
  p.seg = null;
}

function apply(p, e, line) {
  // 완료 알림은 user 메시지·대기열(queue-operation)·첨부(queued_command) 어디로든 기록될 수 있어 원문 줄에서 찾는다
  if (line.includes('<task-notification>')) {
    for (const m of line.matchAll(/<task-id>([^<]+)<\/task-id>/g)) p.doneAgents.add(m[1].trim());
    // 백그라운드 작업은 <status> 가 붙은 알림이 와야 끝난 것 — Monitor 의 중간 "Monitor event" 알림엔 status 가 없다
    for (const blk of line.matchAll(/<task-notification>([\s\S]*?)<\/task-notification>/g)) {
      const id = blk[1].match(/<task-id>([^<]+)<\/task-id>/)?.[1]?.trim();
      if (id && /<status>[^<]+<\/status>/.test(blk[1]) && p.bgTasks.has(id)) p.bgTasks.get(id).done = true;
    }
  }
  // 끝난 서브에이전트를 SendMessage 로 다시 깨우면(결과에 resumedAgentId) 같은 agentId 로 다시 돈다 — 첫 실행의 완료 알림 때문에
  // 끝난 것으로 남아 있어, 메인 턴이 끝나고 그 에이전트만 도는 동안 CLI 는 'Waiting for 1 background agent' 인데 채팅은 '응답 완료'였다(W144 실측).
  // 다음 완료 알림 · SubagentStop 이 오면 위에서 다시 끝난 것으로
  const revived = e.type === 'user' && (e.toolUseResult?.resumedAgentId || e.toolUseResult?.revivedAgentId);
  if (typeof revived === 'string') { p.doneAgents.delete(revived); p.resumedAgents.add(revived); }
  const ts = Date.parse(e.timestamp) || Date.now();
  if (e.type === 'system' && /compact/i.test(e.subtype || '')) {
    p.compactions++;
    const cm = e.compactMetadata;
    if (cm) { p.compactLog.push({ ts, trigger: cm.trigger || null, pre: cm.preTokens ?? null, post: cm.postTokens ?? null, ms: cm.durationMs ?? null }); if (p.compactLog.length > 20) p.compactLog.shift(); }
    return;
  }
  // 작업 중에 보낸 글(Claude Code 대기열 → 턴 도중 도구 사이에 전달)은 user 메시지가 아니라 queued_command 첨부로만 남는다.
  // 채팅이 이걸 안 읽어 그 글이 대화에 안 보였고, 흐린 말풍선은 다음 요청이 들어올 때 대신 지워져 '감쪽같이 사라진' 것처럼 보였다
  if (e.type === 'attachment' && e.attachment?.type === 'queued_command' && e.attachment.commandMode === 'prompt') {
    const pr = e.attachment.prompt;
    const img = Array.isArray(pr) ? pr.filter((b) => b.type === 'image').length : 0;
    // 글 없이 그림만 보낸 것도 user 메시지와 같게 '(이미지)' — 예전엔 항목이 안 생겨 흐린 말풍선이 10분 남았다
    const text = (typeof pr === 'string' ? pr : Array.isArray(pr) ? pr.filter((b) => b.type === 'text').map((b) => b.text).join(' ') : '').trim() || (img ? '(이미지)' : '');
    // 같은 글이 user 메시지와 이 첨부로 두 번 기록될 때만 거른다. 첨부끼리 같은 글은 정말 두 번 보낸 것(같은 글을 10초 안에 다시 보냄) — 거르면 두 번째 말풍선이 남았다
    const dup = p.chat?.findLast((x) => x.k === 'u');
    if (p.chat && text && !text.includes('<task-notification>') && !(dup && !dup.q && dup.text === text.slice(0, CHAT_TEXT) && Math.abs(dup.ts - ts) < 10_000)) chatPush(p, { k: 'u', ts, text: text.slice(0, CHAT_TEXT), img, q: 1 });
    return;
  }
  // 훅이 낸 글(플러그인 모드 알림 등, hook_success.content)은 CLI 에만 보이고 채팅엔 안 보였다. 뒤에 규칙 전문이 붙기도 해서 첫 줄만
  if (e.type === 'attachment' && e.attachment?.type === 'hook_success') {
    const first = String(e.attachment.content || '').trim().split('\n')[0].trim().slice(0, 300);
    if (first && !e.isSidechain) chatPush(p, { k: 'n', ts, text: first });
    return;
  }
  if (e.type === 'user') {
    const c = e.message?.content;
    if (Array.isArray(c)) for (const b of c) {
      if (b.type !== 'tool_result' || !b.tool_use_id) continue;
      p.toolResults.add(b.tool_use_id);
      const ci = p.chatTools.get(b.tool_use_id);
      if (ci) { ci.st = b.is_error ? 'err' : 'ok'; ci.ms = Math.max(0, ts - ci.ts); ci.rev = ++p.chatRev; p.chatTools.delete(b.tool_use_id); } // ms: 채팅 칩의 소요 시간
      if (!b.is_error && !p.editSeen.has(b.tool_use_id)) {
        const st = p.toolStart.get(b.tool_use_id);
        const ed = editOf(e.toolUseResult, b.tool_use_id, st?.name, st?.turn || p.toolTurn.get(b.tool_use_id), ts);
        if (ed) { p.editSeen.add(b.tool_use_id); pushEdit(p, ed); if (ci) ci.ed = 1; } // 채팅 칩: 누르면 이 수정의 diff
      }
      // 이미지 블록: { type:'image', source:{ type:'base64', media_type, data } } — 실측 Read 134건 모두 이 모양
      if (Array.isArray(b.content)) b.content.forEach((x, i) => {
        if (x?.type !== 'image' || x.source?.type !== 'base64' || !x.source.data) return;
        const st = p.toolStart.get(b.tool_use_id);
        p.shots.push({ key: `${b.tool_use_id}-${i}`, ts, tool: st?.name || null, arg: st?.arg || null, media: x.source.media_type, data: x.source.data });
        if (p.shots.length > 60) p.shots.shift(); // 처음부터 다시 읽을 때 base64 가 메모리에 쌓이지 않게 (서버가 최근 50장만 남기므로 그보다 조금 넉넉히)
      });
      // 백그라운드로 시작한 호출의 결과에서 task id 를 읽어 등록
      const bc = p.bgCalls.get(b.tool_use_id);
      if (bc) {
        p.bgCalls.delete(b.tool_use_id);
        const txt = Array.isArray(b.content) ? b.content.map((x) => x.text || '').join('') : String(b.content || '');
        const id = txt.match(/background with ID: (\w+)/)?.[1] || txt.match(/Monitor started \(task (\w+)/)?.[1];
        const min = Number(txt.match(/expires in (\d+)\s*m/)?.[1]);
        if (id) p.bgTasks.set(id, { kind: bc.kind, desc: bc.desc, startedAt: ts, expiresAt: min ? ts + min * 60_000 : null, done: false });
      }
      const s = p.toolStart.get(b.tool_use_id);
      if (b.is_error) {
        p.toolErrors++;
        const nm = s?.name || '?';
        p.toolErrBy[nm] = (p.toolErrBy[nm] || 0) + 1;
        if (s) s.turn.toolErrors++;
      }
      if (s) {
        const ms = Math.max(0, ts - s.ts);
        s.turn.toolPer[s.name] = (s.turn.toolPer[s.name] || 0) + ms;
        const tt = p.toolTime[s.name] || (p.toolTime[s.name] = { n: 0, ms: 0, max: 0 });
        tt.n++; tt.ms += ms; tt.max = Math.max(tt.max, ms);
        p.toolStart.delete(b.tool_use_id);
      }
      if (p.seg) p.seg.end = Math.max(p.seg.end, ts);
    }
    p.lastTs = ts;
    p.lastKind = 'user';
    // 사용자 중단(Esc)은 Stop 훅이 오지 않고 이 문구의 user 메시지로만 남는다 — 턴이 아니라 중단 시각으로 기록
    const first = typeof c === 'string' ? c : Array.isArray(c) && c[0]?.type === 'text' ? c[0].text : '';
    if (first.startsWith('[Request interrupted by user')) { p.interruptedAt = ts; p.interrupts = (p.interrupts || 0) + 1; chatPush(p, { k: 'x', ts }); return; }
    if (e.isCompactSummary) return; // 압축 뒤 이어 붙는 요약 글 — 사람이 보낸 질문이 아니라 턴으로 세지 않는다
    // 붙인 그림의 원본 경로는 요청 바로 뒤 메타 줄("[Image: source: …]")로 따로 온다 — 채팅의 그 요청에 붙인다(썸네일)
    if (p.chat && e.isMeta && Array.isArray(c)) {
      const src = c.map((b) => b.type === 'text' && b.text?.match(/^\[Image: source: (.+)\]$/)?.[1]).filter(Boolean);
      const u = src.length && p.chat.findLast((x) => x.k === 'u');
      if (u) { u.files = [...(u.files || []), ...src].slice(0, 20); u.rev = ++p.chatRev; }
    }
    const text = promptText(e);
    if (text) {
      newTurn(p, text, ts);
      const img = Array.isArray(c) ? c.filter((b) => b.type === 'image').length : 0;
      chatPush(p, { k: text.startsWith('🔔') ? 'n' : 'u', ts, text: text.slice(0, CHAT_TEXT), img });
    }
    return;
  }
  if (e.type === 'assistant' && e.quotaLimits) p.quota = { ...e.quotaLimits, ts };
  // API 오류(429 레이트리밋 등)는 '<synthetic>' 응답으로 남는다 — 실제 API 호출이 아니므로 호출·토큰에 넣지 않고 따로 모은다
  if (e.type === 'assistant' && e.isApiErrorMessage) {
    const txt = (e.message?.content || []).filter((b) => b.type === 'text').map((b) => b.text).join(' ').slice(0, 200);
    p.apiErrors.push({ ts, status: e.apiErrorStatus ?? null, text: txt });
    if (p.apiErrors.length > 10) p.apiErrors.shift();
    chatPush(p, { k: 'e', ts, text: txt });
    return;
  }
  if (e.type !== 'assistant' || !e.message?.usage || e.isSidechain) return;

  const m = e.message, usage = usageOf(m, p);
  const turn = p.turns.at(-1) || newTurn(p, '(기록 시작 전)', ts);
  const prev = p.msgs.get(m.id);
  const target = prev?.turn || turn;
  if (!prev) { if (!target.calls) target.firstId = m.id; target.calls++; p.sess.calls++; }
  const why = m.diagnostics?.cache_miss_reason?.type;
  if (why && target.firstId === m.id) target.missReason = why;
  // 모델 시간: 새 응답이면 요청을 보낸 시점(직전 이벤트)부터, 같은 응답의 다음 줄이면 이전 줄부터 (스트리밍)
  if (!prev) { closeSeg(p); target.modelMs += Math.max(0, ts - Math.max(p.lastTs, target.start)); }
  else target.modelMs += Math.max(0, ts - prev.end);
  // 프롬프트 캐시 수명: 호출마다(읽기도) 다시 TTL 만큼 늘어난다 — 시작은 요청을 보낸 시점(직전 이벤트)으로 보수적으로.
  // TTL 은 캐시를 쓸 때 기록된 종류(1시간/5분)로 알고, 읽기만 한 호출은 직전에 알던 값을 그대로 쓴다
  if (!prev) p.cacheAt = p.lastTs || ts;
  // 한 호출에 두 종류가 섞이면 짧은 쪽(5분)이 먼저 만료되므로 그쪽을 따른다
  if (usage.w5 > 0) p.cacheTtl = 300_000; else if (usage.w1h > 0) p.cacheTtl = 3600_000;
  if (p.seg && p.seg.msgId === m.id) p.seg.modelEnd = ts;
  target.firstAt ??= ts;
  for (const k of [...KEYS, 'thinking']) { const d = usage[k] - (prev?.usage[k] || 0); target[k] += d; p.sess[k] += d; }
  if (target.firstId === m.id) target.first = { cacheWrite: usage.cacheWrite, cacheRead: usage.cacheRead, w1h: usage.w1h };
  p.msgs.set(m.id, { turn: target, usage, end: ts });
  p.lastTs = ts;
  p.lastKind = 'assistant';
  p.lastStop = m.stop_reason || null; // 'end_turn' 이면 응답이 정상으로 끝난 것 (스트리밍 중간 줄은 null)
  p.lastText = (m.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n') || p.lastText;
  // CLI 는 생각 블록을 화면에 보여 주는데 채팅엔 없어, 도구만 이어질 땐 채팅이 멈춘 듯 보였다(W141). 빈 생각("")은 건너뛴다
  const th = (m.content || []).filter((b) => b.type === 'thinking' && b.thinking?.trim()).at(-1);
  if (th) p.think = { text: th.thinking.trim().replace(/`/g, '').replace(/\n{3,}/g, '\n\n').slice(0, 2000), ts };
  target.end = ts;
  if (m.model && m.model !== '<synthetic>') { p.model = m.model; p.modelAt = ts; target.model = m.model; }
  p.context = usage.input + usage.cacheWrite + usage.cacheRead;
  target.context = p.context;
  // 턴의 마지막 답 글 끝부분 — 사용자 프로파일이 다음 요청이 'Claude 의 질문에 대한 답'인지 가릴 때 쓴다
  for (const b of m.content || []) if (b.type === 'text' && b.text?.trim()) target.lastText = b.text.trim().slice(-300);
  // 채팅: 답 글 블록 — 같은 응답이 여러 줄로 나뉘어 기록되므로 (응답 id + 글 앞부분)으로 한 번만
  if (p.chat) for (const b of m.content || []) {
    if (b.type !== 'text' || !b.text?.trim()) continue;
    const key = `${m.id}|${b.text.slice(0, 200)}`;
    if (p.chatSeen.has(key)) continue;
    if (p.chatSeen.size > 3000) p.chatSeen.clear();
    p.chatSeen.add(key);
    chatPush(p, { k: 'a', ts, text: b.text.trim().slice(0, CHAT_TEXT) });
  }
  for (const b of m.content || []) {
    if (b.type !== 'tool_use' || p.toolTurn.has(b.id)) continue;
    const ci = chatPush(p, { k: 't', ts, id: b.id, name: b.name?.startsWith('mcp__') ? `MCP · ${b.name.split('__')[1]}` : b.name, arg: chipArg(b.name, b.input || {}) });
    if (ci) p.chatTools.set(b.id, ci);
    p.toolTurn.set(b.id, target);
    target.tools++; p.sess.tools++;
    const name = b.name?.startsWith('mcp__') ? `MCP · ${b.name.split('__')[1]}` : b.name;
    const inp = b.input || {};
    p.toolStart.set(b.id, { name, ts, turn: target, arg: String(inp.file_path || inp.url || inp.description || '').slice(0, 200) || null });
    if (b.name === 'Monitor' || inp.run_in_background) {
      p.bgCalls.set(b.id, { kind: b.name === 'Monitor' ? 'monitor' : 'shell', desc: String(inp.description || inp.command || b.name).slice(0, 120) });
    }
    // 백그라운드 작업을 직접 멈춘 경우 (TaskStop / KillShell)
    const stopId = (b.name === 'TaskStop' || b.name === 'KillShell' || b.name === 'KillBash') && (inp.task_id || inp.shell_id || inp.id);
    if (stopId && p.bgTasks.has(stopId)) p.bgTasks.get(stopId).done = true;
    if (!p.seg) p.seg = { start: ts, end: ts, turn: target, msgId: m.id, modelEnd: ts };
    p.tools[name] = (p.tools[name] || 0) + 1;
  }
}

// 파일 끝에 새로 붙은 줄만 읽는다
function readLines(state, file, onEntry) {
  let size;
  try { size = fs.statSync(file).size; } catch { return false; }
  if (size < state.offset) return 'reset';
  if (size === state.offset) return false;
  // 조각(READ_CHUNK)씩 읽고, 줄은 바이트에서 하나씩 문자열로 만든다. 예전처럼 남은 부분 전체를 문자열 하나로 만들어
  // split 하면, 거기서 잘라 낸 작은 문자열(채팅 글 등)이 큰 원본 문자열을 통째로 붙잡아 큰 세션을 열 때 메모리가 튀었다.
  // 줄 단위로 만들면 붙잡히는 건 그 줄뿐이다. 다 안 쓰인 마지막 줄은 바이트(Buffer)로 남겨 글자가 중간에 잘려도 깨지지 않는다
  const fd = fs.openSync(file, 'r');
  const chunk = Buffer.allocUnsafe(Math.min(READ_CHUNK, size - state.offset));
  let pos = state.offset;
  let rest = typeof state.rest === 'string' ? Buffer.from(state.rest) : state.rest;
  try {
    while (pos < size) {
      const n = fs.readSync(fd, chunk, 0, Math.min(chunk.length, size - pos), pos);
      if (n <= 0) break;
      pos += n;
      const buf = rest.length ? Buffer.concat([rest, chunk.subarray(0, n)]) : chunk.subarray(0, n);
      let start = 0, nl;
      while ((nl = buf.indexOf(10, start)) !== -1) {
        if (nl > start) {
          const line = buf.toString('utf8', start, nl);
          if (line.trim()) { try { onEntry(JSON.parse(line), line); } catch {} }
        }
        start = nl + 1;
      }
      rest = Buffer.from(buf.subarray(start)); // 복사 — chunk 는 다음 조각에 다시 쓴다
    }
  } finally { fs.closeSync(fd); }
  state.rest = rest;
  state.offset = pos;
  return true;
}

function readSubagents(p) {
  let files;
  try { files = fs.readdirSync(p.subDir).filter((f) => f.endsWith('.jsonl')); } catch { return false; }
  let changed = false;
  for (const f of files) {
    const full = path.join(p.subDir, f);
    let s = p.subs.get(f);
    if (!s) {
      let meta = {};
      try { meta = JSON.parse(fs.readFileSync(full.replace(/\.jsonl$/, '.meta.json'), 'utf8')); } catch {}
      const agentId = f.replace(/^agent-/, '').replace(/\.jsonl$/, '');
      s = { agentId, offset: 0, rest: '', meta, msgs: new Map(), model: null, calls: 0, start: null, end: null, tools: new Map(), ...empty() };
      p.subs.set(f, s);
    }
    const r = readLines(s, full, (e) => {
      const ts = Date.parse(e.timestamp) || null;
      if (ts) { s.start ??= ts; s.end = ts; }
      // 서브에이전트가 Edit/Write 로 고친 파일 — 그 서브에이전트를 띄운 메인 턴의 수정으로 (시간이 없으면 그 시각의 턴)
      if (e.type === 'assistant') for (const b of e.message?.content || []) if (b.type === 'tool_use') s.tools.set(b.id, b.name);
      if (e.type === 'user' && Array.isArray(e.message?.content)) for (const b of e.message.content) {
        if (b.type !== 'tool_result' || !b.tool_use_id || b.is_error || p.editSeen.has(b.tool_use_id)) continue;
        const turn = p.toolTurn.get(s.meta.toolUseId) || turnAt(p, ts);
        const ed = editOf(e.toolUseResult, b.tool_use_id, s.tools.get(b.tool_use_id), turn, ts || Date.now());
        if (ed) { ed.agent = s.meta.agentType || 'subagent'; p.editSeen.add(b.tool_use_id); pushEdit(p, ed); }
      }
      if (e.type !== 'assistant' || !e.message?.usage) return;
      const usage = usageOf(e.message, p), prev = s.msgs.get(e.message.id);
      if (!prev) s.calls++;
      for (const k of KEYS) s[k] += usage[k] - (prev?.[k] || 0);
      s.msgs.set(e.message.id, usage);
      s.model = e.message.model || s.model;
    });
    if (r) changed = true;
  }
  return changed;
}

function isRunning(p, s) {
  if (p.doneAgents.has(s.agentId)) return false;
  if (p.resumedAgents.has(s.agentId)) return true; // 다시 깨운 에이전트 — 첫 실행의 도구 결과는 이미 와 있어 아래로 판단하면 끝난 것으로 보인다
  // 포그라운드는 도구 결과가 돌아오면 끝. 백그라운드는 즉시 "launched" 결과가 오므로 완료 알림만 믿는다
  if (s.meta.requestShape !== 'background' && s.meta.toolUseId && p.toolResults.has(s.meta.toolUseId)) return false;
  return true;
}

// 돌고 있는 백그라운드 작업(감시·명령). Monitor 는 만료 시각이 지나면 끝난 것으로 본다
function runningTasks(p) {
  const now = Date.now();
  return [...p.bgTasks.entries()].filter(([, t]) => !t.done && !(t.expiresAt && now > t.expiresAt)).map(([id, t]) => ({ id, ...t }));
}

// 서버가 '계속 읽기'를 판단할 때 쓰는 개수 — 서브에이전트 + 백그라운드 작업
export function runningSubagents(p) {
  let n = runningTasks(p).length;
  for (const s of p.subs.values()) if (isRunning(p, s)) n++;
  return n;
}

// 변화가 있으면 true
export function readProfile(p) {
  let r = readLines(p, p.path, (e, line) => apply(p, e, line));
  // 트랜스크립트가 줄었으면 처음부터 다시 읽는다 — 셸 수정은 트랜스크립트에 없는 서버 기록이라 그대로 둔다(비우면 다음 정리 때 디스크 파일까지 지워졌다)
  if (r === 'reset') {
    const { shellEdits: shell, diffClearedAt } = p, chatOn = Boolean(p.chat), chatGen = p.chatGen + 1; // 채팅은 세대를 올려 화면이 통째로 다시 받게
    Object.assign(p, createProfile(p.path)); Object.assign(p, { shellEdits: shell, diffClearedAt, chatGen, chat: chatOn ? [] : null });
    r = readLines(p, p.path, (e, line) => apply(p, e, line));
  }
  const s = readSubagents(p);
  return Boolean(r || s);
}

// 그 시각에 진행 중이던 턴 (턴 시작이 그 시각 이전인 마지막 턴)
function turnAt(p, ts) {
  if (!ts) return p.turns.at(-1) || null;
  for (let i = p.turns.length - 1; i >= 0; i--) if (p.turns[i].start <= ts) return p.turns[i];
  return null;
}
// diff 목록 비우기 — 지금까지의 수정(Edit/Write·셸)을 버리고, 트랜스크립트를 다시 읽어도(서버 재시작) 그 시각 전 것은 담지 않는다
export function clearEdits(p, at = Date.now()) {
  p.diffClearedAt = at;
  p.edits = [];
  p.shellEdits = [];
  p.pruneKey = null;
}
// Edit/Write(메인·서브에이전트) + 셸 명령 수정을 시간순으로. 셸 수정의 턴은 그 Bash 호출의 턴(서브에이전트 Bash 면 그 시각의 턴)
function allEdits(p) {
  const shell = p.shellEdits.filter((ed) => ed.ts > p.diffClearedAt).map((ed) => ({ ...ed, turn: (p.toolTurn.get(ed.toolUseId) || turnAt(p, ed.ts))?.n ?? null }));
  return shell.length ? [...p.edits, ...shell].sort((a, b) => a.ts - b.ts) : p.edits;
}

// 채팅 칩의 diff 표시(ed)를 지금 남은 기록에 맞춘다. 보관 기준으로 빠지거나 비운 기록의 칩은 ed 를 떼고 rev 를 올려 화면에도 다시 보낸다.
// 다시 읽은 세션의 셸 명령 칩은 기록 파일에서 복원한 수정으로 ed 를 붙인다. 기록·칩 수가 그대로면 건너뛴다
export function syncChipEd(p) {
  if (!p?.chat) return;
  pruneEdits(p);
  const key = `${p.pruneKey}:${p.diffClearedAt}:${p.chat.length}:${p.chatRev}`;
  if (p.chipEdKey === key) return;
  const live = new Set(p.edits.map((ed) => ed.id));
  for (const ed of p.shellEdits) if (ed.ts > p.diffClearedAt) live.add(ed.toolUseId);
  for (const x of p.chat) {
    if (x.k !== 't') continue;
    const want = live.has(x.id);
    if (want === Boolean(x.ed)) continue;
    if (want) x.ed = 1; else delete x.ed;
    x.rev = ++p.chatRev;
  }
  p.chipEdKey = `${p.pruneKey}:${p.diffClearedAt}:${p.chat.length}:${p.chatRev}`;
}

// diff 보기: 파일별로 묶은 수정 이력(최근에 고친 파일이 위)과, 파일을 고친 요청 목록(최근 요청이 위)
export function editLog(p) {
  pruneEdits(p);
  const files = new Map(), reqs = new Map();
  for (const ed of allEdits(p)) {
    const f = files.get(ed.file) || { file: ed.file, add: 0, del: 0, last: 0, created: false, edits: [] };
    f.add += ed.add; f.del += ed.del; f.last = Math.max(f.last, ed.ts);
    if (ed.kind === 'create') f.created = true;
    f.edits.push(ed);
    files.set(ed.file, f);
    const r = reqs.get(ed.turn) || { turn: ed.turn, files: new Set(), add: 0, del: 0, last: 0 };
    r.files.add(ed.file); r.add += ed.add; r.del += ed.del; r.last = Math.max(r.last, ed.ts);
    reqs.set(ed.turn, r);
  }
  // 요청 글은 들고 있는 최근 턴(MAX_TURNS)에서 찾는다 — 그보다 오래된 요청은 번호만
  const turnOf = new Map(p.turns.map((t) => [t.n, t]));
  const requests = [...reqs.values()].map((r) => ({ ...r, files: r.files.size, prompt: turnOf.get(r.turn)?.prompt ?? null, start: turnOf.get(r.turn)?.start ?? null }))
    .sort((a, b) => (b.turn ?? -1) - (a.turn ?? -1));
  return { files: [...files.values()].sort((a, b) => b.last - a.last), requests };
}

// 카드 · 상단 통계에 쓰는 값만 — 상세 패널을 열지 않은 워커는 이것만 방송한다.
// profileSummary 는 턴 30개 · 서브에이전트 목록 등 배열을 매번 새로 만들어 워커 20개면 상태 한 번에 280KB 였다(실측)
export function profileLite(p) {
  const total = Object.fromEntries(KEYS.map((k) => [k, p.sess[k]]));
  const inputAll = total.input + total.cacheWrite + total.cacheRead;
  const lastT = p.turns.at(-1), lastMiss = lastT && !lastT.missCounted ? missOf(lastT) : null;
  const sub = { tokens: 0, cost: 0 };
  let running = 0;
  for (const s of p.subs.values()) {
    sub.tokens += s.input + s.cacheWrite + s.cacheRead + s.output; sub.cost += s.cost;
    if (isRunning(p, s)) running++;
  }
  return {
    lite: true, think: p.think, model: p.model, window: windowFor(p.model), total, turnCount: p.turns.length, context: p.context,
    cacheHit: inputAll ? total.cacheRead / inputAll : null, cacheMisses: p.miss.n + (lastMiss ? 1 : 0),
    sub, bgRunning: running + runningTasks(p).length,
  };
}

// waits: 관제탑 결정함을 거친 권한 승인 대기 [{ toolUseId, ms }] — 트랜스크립트에는 없는 정보라 서버가 넘겨준다
export function profileSummary(p, waits = []) {
  const approvalByTurn = new Map();
  for (const w of waits) {
    // PermissionRequest 훅에 tool_use_id 가 없을 수 있어(실측) 시각으로 귀속: 요청 시점에 진행 중이던 턴
    let turn = w.toolUseId && p.toolTurn.get(w.toolUseId);
    if (!turn) for (const t of p.turns) if (t.start <= w.start) turn = t;
    if (turn) approvalByTurn.set(turn, (approvalByTurn.get(turn) || 0) + w.ms);
  }
  // 아직 닫히지 않은 도구 구간(도구 실행 중)도 현재까지 반영
  const openSeg = (t) => (p.seg && p.seg.turn === t ? Math.max(0, p.seg.end - Math.max(p.seg.start, p.seg.modelEnd)) : 0);
  const timing = (t) => {
    const end = Math.max(t.end, p.seg?.turn === t ? p.seg.end : 0);
    const total = Math.max(0, end - t.start);
    const approval = approvalByTurn.get(t) || 0;
    const toolWall = t.toolWallMs + openSeg(t);
    const tool = Math.max(0, toolWall - approval);
    const model = Math.min(t.modelMs, total);
    return { total, first: t.firstAt ? t.firstAt - t.start : null, model, tool, approval, other: Math.max(0, total - model - toolWall) };
  };
  // 합계는 세션 전체(p.sess). 평균 턴 시간은 들고 있는 최근 턴 기준
  const total = Object.fromEntries(KEYS.map((k) => [k, p.sess[k]]));
  const { calls, tools } = p.sess;
  let durSum = 0, durN = 0;
  for (const t of p.turns) if (t.calls && t.end > t.start) { durSum += t.end - t.start; durN++; }
  // 캐시 재작성: 끝난 턴은 세어 둔 값, 진행 중인 마지막 턴은 지금 상태로 더한다
  const lastT = p.turns.at(-1), lastMiss = lastT && !lastT.missCounted ? missOf(lastT) : null;
  const missReasons = { ...p.miss.reasons };
  if (lastMiss) missReasons[missKey(lastMiss)] = (missReasons[missKey(lastMiss)] || 0) + 1;
  // 서브에이전트 → 턴 귀속
  const subByTurn = new Map();
  const subagents = [...p.subs.values()].map((s) => {
    const turn = p.toolTurn.get(s.meta.toolUseId);
    const tokens = s.input + s.cacheWrite + s.cacheRead + s.output;
    if (turn) { const a = subByTurn.get(turn) || { tokens: 0, cost: 0, n: 0 }; a.tokens += tokens; a.cost += s.cost; a.n++; subByTurn.set(turn, a); }
    return { type: s.meta.agentType || 'subagent', description: s.meta.description || '', turn: turn?.n ?? null, model: s.model,
      running: isRunning(p, s), background: s.meta.requestShape === 'background', calls: s.calls, tokens, cost: s.cost, input: s.input, cacheWrite: s.cacheWrite, cacheRead: s.cacheRead, output: s.output, start: s.start, end: s.end };
  }).sort((a, b) => (b.running - a.running) || (b.start || 0) - (a.start || 0));
  const sub = subagents.reduce((a, s) => ({ tokens: a.tokens + s.tokens, cost: a.cost + s.cost }), { tokens: 0, cost: 0 });

  const inputAll = total.input + total.cacheWrite + total.cacheRead;
  const turns = p.turns.slice(-30).map((t) => {
    const gap = t.gap ?? null, cacheMiss = missOf(t);
    const sa = subByTurn.get(t);
    return {
      n: t.n, prompt: t.prompt, start: t.start, end: t.end, calls: t.calls, tools: t.tools,
      input: t.input, cacheWrite: t.cacheWrite, cacheRead: t.cacheRead, output: t.output, cost: t.cost, context: t.context,
      thinking: t.thinking, toolErrors: t.toolErrors,
      gap, cacheMiss, sub: sa || null,
      time: timing(t),
      toolPer: Object.entries(t.toolPer).sort((a, b) => b[1] - a[1]).slice(0, 4),
    };
  });
  return {
    model: p.model,
    window: windowFor(p.model),
    total, calls, tools,
    turnCount: p.turns.length,
    think: p.think,
    context: p.context,
    cacheHit: inputAll ? total.cacheRead / inputAll : null,
    cache: p.cacheAt && p.cacheTtl ? { at: p.cacheAt, ttl: p.cacheTtl } : null, // 메인 대화 캐시가 살아 있는 기한(at + ttl)
    avgTurnMs: durN ? durSum / durN : null,
    compactions: p.compactions,
    unpriced: p.unpriced,
    cacheMisses: p.miss.n + (lastMiss ? 1 : 0),
    cacheMissCost: p.miss.cost + (lastMiss?.extra || 0),
    cacheMissReasons: missReasons,
    thinking: p.sess.thinking,
    apiErrors: p.apiErrors.slice(-5),
    quota: p.quota,
    toolErrors: p.toolErrors,
    toolErrTop: Object.entries(p.toolErrBy).sort((a, b) => b[1] - a[1]).slice(0, 5),
    compactLog: p.compactLog.slice(-5),
    edits: (() => {
      pruneEdits(p);
      const all = allEdits(p);
      return { n: all.length, files: new Set(all.map((x) => x.file)).size,
        add: all.reduce((a, x) => a + x.add, 0), del: all.reduce((a, x) => a + x.del, 0), last: all.at(-1)?.ts || 0 };
    })(),
    sub, subagents: subagents.slice(0, 12),
    bgTasks: runningTasks(p).map(({ id, kind, desc, startedAt, expiresAt }) => ({ id, kind, desc, startedAt, expiresAt })),
    bgRunning: subagents.filter((s) => s.running).length + runningTasks(p).length,
    toolTop: Object.entries(p.tools).sort((a, b) => b[1] - a[1]).slice(0, 8),
    toolTime: Object.entries(p.toolTime).map(([name, v]) => ({ name, ...v })).sort((a, b) => b.ms - a.ms).slice(0, 8),
    time: (() => {
      const all = p.turns.map(timing);
      const sum = (k) => all.reduce((a, x) => a + (x[k] || 0), 0);
      const firsts = all.filter((x) => x.first != null);
      return {
        total: sum('total'), model: sum('model'), tool: sum('tool'), approval: sum('approval'), other: sum('other'),
        avgFirst: firsts.length ? firsts.reduce((a, x) => a + x.first, 0) / firsts.length : null,
        avgTotal: all.length ? sum('total') / all.length : null,
      };
    })(),
    turns,
  };
}
