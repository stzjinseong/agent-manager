// 관제탑 P0 — 로컬 전용 Claude Code 세션 매니저
// 관제탑이 PTY 로 claude CLI 를 직접 띄우고, 세션별 --settings 로 주입한 command 훅이
// 상태 이벤트를 이 서버로 보낸다. 권한 요청(PermissionRequest)은 기본으로 터미널 선택창에 맡기고,
// AM_REMOTE_DECISIONS=1 이면 대시보드의 결정이 나올 때까지 훅 응답을 붙잡아 두는 방식으로 원격 승인한다.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execSync, execFile, spawn as spawnProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import WebSocket, { WebSocketServer } from 'ws';
import { createRequire } from 'node:module';
import { slashCommands } from './slashcmds.js';
import { createProfile, readProfile, profileSummary, profileLite, runningSubagents } from './profile.js';
import { createProgress, isCommit } from './progress.js';
import { createPins } from './pins.js';
import { createUserProfile } from './userprofile.js';
import { createRoleStats } from './rolestats.js';
import { createScheduler, cleanSchedule, nextRunOf } from './schedule.js';
import * as directives from './directives.js';
import { cleanVoice, voiceEndCut } from './voicewords.js';
import { createVoiceCall } from './voicecall/index.js';
import { playCue, warmCue, notify, openNotifySettings } from './voicecall/cue.js';
import * as links from './links.js';
import { L } from './cli-lang.js';
import { createUpdates } from './updates.js';
import { createScreens } from './screens.js';
import { gitBranch } from './branch.js';
import { ensureToken, hostOk, callerOk, TOKEN_HEADER, TOKEN_PATH } from './auth.js';
import { chromePath, openInChrome } from './chrome.js';
import { linkUserStatusLine } from './userstatusline.js';
import { sweepStatuslineOrphans } from './orphans.js';
const { Terminal: HeadlessTerminal } = createRequire(import.meta.url)('@xterm/headless');

const APP_DIR = path.dirname(fileURLToPath(import.meta.url)); // app/ — 코드
const ROOT = path.dirname(APP_DIR); // 프로젝트 최상위 — data/, node_modules/, 실행 파일
const PORT = Number(process.env.AM_PORT || 7788);
const HOST = '127.0.0.1'; // 외부 노출 금지 — 이 PC 에서만 접속
const DATA_DIR = process.env.AM_DATA || path.join(ROOT, 'data');
const DECISION_HOLD_MS = 590_000; // 훅 timeout(600s) 직전에 놓아 터미널 프롬프트로 폴백
// 권한 요청을 대시보드(페이지 상단 결정함)에서 허용/거부할지. 끄면 터미널 선택창에서 고르고 카드엔 '결정 대기'만 보인다
const REMOTE_DECISIONS = process.env.AM_REMOTE_DECISIONS === '1';
fs.mkdirSync(DATA_DIR, { recursive: true });
const AUTH_TOKEN = ensureToken(); // 훅 · 상태줄 · PTY 호스트가 들고 오는 비밀값 (auth.js)

const IS_WIN = process.platform === 'win32';
const IS_MAC = process.platform === 'darwin';

// macOS 에서 Finder(.app)로 띄우면 PATH 가 /usr/bin:/bin 정도뿐이라 claude·node 를 못 찾는다.
// 흔한 설치 위치와 지금 node 의 위치를 PATH 에 보탠다 — 워커(claude)도 이 PATH 를 물려받는다.
if (!IS_WIN) {
  const home = process.env.HOME || '';
  const extra = [path.dirname(process.execPath), '/opt/homebrew/bin', '/usr/local/bin', `${home}/.local/bin`, `${home}/.npm-global/bin`, `${home}/.volta/bin`, `${home}/.bun/bin`];
  const cur = (process.env.PATH || '').split(':');
  process.env.PATH = [...cur, ...extra.filter((p) => p && !cur.includes(p) && fs.existsSync(p))].join(':');
}

const CLAUDE_BIN = resolveClaude();
const updates = createUpdates({ root: ROOT, claudeBin: CLAUDE_BIN, onChange: () => emitState() });

/** @type {Map<string, any>} */
const workers = new Map();
/** @type {Map<string, any>} 대기 중인 결정: id → { workerId, kind, tool, input, res, timer, createdAt } */
const decisions = new Map();
let seq = 0;
let decisionSeq = 0;

// ---------- 저장된 역할 · 최근 경로 ----------

const CONFIG_PATH = path.join(DATA_DIR, 'profiles.json');
// 매니저 클로드 성장 — 작업 완료 시 그 작업에서 쌓인 점수를 지급 (progress.js). 단계가 오르면 화면에 연출 신호
const progress = createProgress(DATA_DIR, {
  onStageUp: (stage) => broadcast({ type: 'fx', kind: 'stage', stage }),
  onStageDown: (stage) => broadcast({ type: 'fx', kind: 'stage', stage, down: true }),
});
const pins = createPins(DATA_DIR); // 채팅 답 고정 (pins.js)
// 경험치 변화 연출: 얻으면 워커 카드에서 매니저로 날아가고, 잃으면 매니저 위에 빨갛게. reason·detail 은 문구용
function award(w, xp, reason, detail) {
  if (xp) broadcast({ type: 'fx', kind: 'xp', id: w.id, xp, reason, detail });
  return xp;
}
// 작업 완료 → 경험치 지급
function payout(w) { award(w, progress.payout(w)); }
// 턴이 끝나면(Stop) 트랜스크립트를 마저 읽고 그 턴의 캐시 적중률로 보너스·감점 (progress.cache)
// 캐시가 빌 수밖에 없는 턴은 뺀다: 세션 첫 턴, 압축 직후, 입력이 작은 턴(2만 토큰 미만)·도구 호출 없는 턴
function judgeCache(w) {
  const tx = w.tx;
  if (!tx) return;
  try { readProfile(tx); } catch { return; }
  const t = tx.turns.at(-1);
  const key = t && `${tx.path}#${t.n}`;
  if (!t || w.cacheJudged === key) return;
  w.cacheJudged = key;
  const all = t.input + t.cacheWrite + t.cacheRead;
  if (!t.hasPrev || !t.calls || all < 20_000) return;
  const prevEnd = tx.turns.at(-2)?.end ?? 0;
  if (tx.compactLog.some((c) => c.ts > prevEnd && c.ts <= t.end + 1000)) return;
  const hit = t.cacheRead / all;
  if (award(w, progress.cache(hit), 'cache', Math.round(hit * 100))) emitState();
}
setInterval(() => progress.sample(workers.values()), progress.SAMPLE_MS);
// 역할별 성장 기록 · 하루 요약 카드 (rolestats.js). 카드는 매일 오후 5시(KST)에 — 30초마다 시각을 본다
const roleStats = createRoleStats(DATA_DIR);
function tickDaily(force) {
  const c = roleStats.tickDaily(force);
  if (c) { broadcast({ type: 'fx', kind: 'daily', date: c.date }); emitState(); }
  return c;
}
setInterval(() => tickDaily(), 30_000);
setTimeout(() => tickDaily(), 3000);
// 세션 비용 = 메인 대화 + 서브에이전트 (세션 프로파일의 합계와 같은 셈)
const txCost = (tx) => { let c = tx.sess?.cost || 0; for (const x of tx.subs?.values() || []) c += x.cost || 0; return c; };
const config = loadConfig();
// 사용자 프로파일(나의 사용 리포트) — 워커가 쓴 트랜스크립트를 모아 둔다. 역할마다 기억된 마지막 세션도 넣어 처음부터 조금은 보이게
const userProfile = createUserProfile(DATA_DIR);
for (const [name, s] of Object.entries(config.sessions || {})) if (s?.tx) userProfile.note(s.tx, { name, cwd: s.cwd });

// ---------- 계정 사용량 (구독 5시간·주간 한도) ----------
// 워커의 상태줄 명령(statusline.mjs)이 Claude Code 가 준 rate_limits 를 보낸다. 계정 단위라 어느 워커에서 오든 같은 값 —
// 가장 최근 것만 들고 화면 상단에 보인다. 재시작해도 남게 data/usage.json 에 둔다
const USAGE_PATH = path.join(DATA_DIR, 'usage.json');
let usage = (() => { try { return JSON.parse(fs.readFileSync(USAGE_PATH, 'utf8')); } catch { return null; } })();
// 받은 값은 항목(5시간·주간)마다 받은 시각(at)·보낸 워커(from)와 함께 둔다. 새로 받은 값에 한 항목이 빠져 있으면
// (실측: 10/04 받은 값에 five_hour 가 없었다) 이전 값이 아직 초기화 전이면 그대로 둔다 — 빠졌다고 지우면 막대가 '—' 로 바뀌었다
function onStatusLine(body, from) {
  const w = workers.get(from);
  if (w && typeof body?.model === 'string' && body.model) setModel(w, body.model);
  if (w && typeof body?.line === 'string') {
    // 색 · 커서 제어 글자는 빼고 화면에 그대로 보일 글만(채팅 입력칸 위 한 칸)
    const line = body.line.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '').replace(/\r/g, '').trimEnd().slice(0, 2000);
    if (line !== (w.statusLine || '')) { w.statusLine = line; emitState(); }
  }
  const rl = body?.rate_limits;
  if (!rl || typeof rl !== 'object') return;
  const now = Date.now();
  const pick = (x) => (x && Number.isFinite(x.used_percentage)
    ? { pct: x.used_percentage, resetsAt: Number.isFinite(x.resets_at) ? x.resets_at * 1000 : null, at: now, from: from || null } : null);
  const keep = (prev) => (prev && prev.resetsAt && prev.resetsAt > now ? prev : null);
  const got = { fiveHour: pick(rl.five_hour), sevenDay: pick(rl.seven_day) };
  if (!got.fiveHour && !got.sevenDay) return;
  const next = { fiveHour: got.fiveHour || keep(usage?.fiveHour), sevenDay: got.sevenDay || keep(usage?.sevenDay), at: now, from: from || null };
  const sig = (u) => JSON.stringify([u?.fiveHour?.pct, u?.fiveHour?.resetsAt, u?.sevenDay?.pct, u?.sevenDay?.resetsAt]);
  const changed = sig(next) !== sig(usage);
  usage = next;
  // 값이 같아도 받은 시각은 화면(마지막 갱신 · 흐리게)에 쓰이므로 가끔은 내보낸다 — 매번 내보내면 상태줄 갱신마다 방송이라 1분 간격으로
  if (!changed && now - (lastUsageEmit || 0) < 60_000) return;
  lastUsageEmit = now;
  try { fs.writeFileSync(USAGE_PATH, JSON.stringify(usage)); } catch {}
  emitState();
}
let lastUsageEmit = 0;

// 워커의 모델명(상세 화면 머리줄) — /model 로 바꿔도 훅이 오지 않으므로 세 곳에서 받는다:
// SessionStart 훅 · 상태줄(statusline.mjs, /model 직후 다시 그려질 때) · 트랜스크립트의 응답 기록(상태줄이 없는 예전 워커도 다음 응답부터).
// at 은 그 값이 언제 것인지 — 이어 붙인 세션의 트랜스크립트에 남은 지난 모델이 방금 받은 모델을 덮지 않게 더 새로운 것만 받는다
function setModel(w, model, at = Date.now()) {
  if (!model || at < (w.modelAt || 0)) return;
  w.modelAt = at;
  if (w.model === model) return;
  w.model = model;
  emitState();
}

// 사용량을 보낼 수 있는 워커: 상태줄(statusline.mjs)을 넣어 띄운 살아 있는 워커. 이 기능 이전에 띄운 워커는 설정에 없어 못 보낸다
// 설정 파일은 띄울 때 한 번 쓰고 바뀌지 않으므로 pid 별로 한 번만 읽는다(같은 id 로 다시 띄우면 pid 가 다르다)
const statusLineOf = new Map();
function usageReporters() {
  const ok = [], missing = [];
  for (const w of workers.values()) {
    if (w.status === 'exited') continue;
    const key = `${w.id}:${w.pid}`;
    if (!statusLineOf.has(key)) {
      let has = false;
      try { has = fs.readFileSync(path.join(DATA_DIR, `${w.id}.settings.json`), 'utf8').includes('statusline.mjs'); } catch {}
      statusLineOf.set(key, has);
    }
    (statusLineOf.get(key) ? ok : missing).push(w.id);
  }
  return { ok, missing };
}

function loadConfig() {
  try {
    const c = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    return { profiles: c.profiles || [], recentCwds: c.recentCwds || [], order: c.order || [], memos: c.memos || {}, colors: c.colors || {}, sessions: c.sessions || {}, manualQueue: c.manualQueue || {}, schedules: c.schedules || [], directives: directives.dedupe(c.directives || []), voice: cleanVoice(c.voice), links: Array.isArray(c.links) ? c.links : null };
  } catch { return { profiles: [], recentCwds: [], order: [], memos: {}, colors: {}, sessions: {}, manualQueue: {}, schedules: [], directives: [], voice: cleanVoice(), links: null }; }
}

function saveConfig() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2));
  emitState();
}

const RECENT_CWDS = 10;
function rememberCwd(cwd) {
  config.recentCwds = [cwd, ...config.recentCwds.filter((c) => c.toLowerCase() !== cwd.toLowerCase())].slice(0, RECENT_CWDS);
  saveConfig();
}
// 워커 추가 창의 작업 폴더 목록 — 띄운 순서(recentCwds) 뒤에 지난 워커·역할 세션·저장된 역할의 폴더를 최근 쓴 순으로 채운다.
// recentCwds 는 이 기능이 생긴 뒤 띄운 것만 쌓여 있어 예전에 쓰던 폴더가 빠졌다
function recentCwdList() {
  const seen = new Set(), out = [];
  const add = (c) => { const k = String(c || '').toLowerCase(); if (c && !seen.has(k) && out.length < RECENT_CWDS) { seen.add(k); out.push(c); } };
  for (const c of config.recentCwds) add(c);
  const past = [
    ...[...workers.values()].map((w) => ({ cwd: w.cwd, at: w.updatedAt || w.startedAt || 0 })),
    ...Object.values(config.sessions || {}).map((x) => ({ cwd: x.cwd, at: x.at || 0 })),
  ].sort((a, b) => b.at - a.at);
  for (const x of past) add(x.cwd);
  for (const p of config.profiles) add(p.cwd);
  return out;
}

// 역할(이름)마다 마지막 Claude 세션 — 대기실 카드의 ▶ 투입이 이 세션을 이어서(--resume) 띄운다.
// { id, tx: 트랜스크립트 경로, cwd, at: 마지막으로 쓴 시각 }. 세션이 바뀔 때와 턴이 끝날 때 저장
function rememberSession(w, ev, turnEnd) {
  if (!ev.session_id || !ev.transcript_path || !config.profiles.some((x) => x.name === w.name)) return; // 대기실에 저장된 역할만
  const s = config.sessions[w.name];
  if (s?.id === ev.session_id && s.cwd === w.cwd && !turnEnd) return;
  config.sessions[w.name] = { id: ev.session_id, tx: ev.transcript_path, cwd: w.cwd, at: Date.now() };
  saveConfig();
}
// 훅 없이 워커 상태에서 기록 — 종료·제거될 때, 서버가 시작해 워커를 복원할 때. 재시작 뒤 한 번도 일하지 않고
// 제거된 워커도(훅이 안 와서 위에서 기록되지 않음) 이어 갈 수 있게. 더 최근 기록이 있으면 덮지 않는다
function noteWorkerSession(w, save = true) {
  const tx = w.tx?.path;
  if (!w.sessionId || !tx || !config.profiles.some((x) => x.name === w.name)) return;
  const s = config.sessions[w.name], at = w.updatedAt || Date.now();
  if (s?.id === w.sessionId || (s && s.at >= at)) return;
  config.sessions[w.name] = { id: w.sessionId, tx, cwd: w.cwd, at };
  if (save) saveConfig();
}
// 투입할 때 이어 갈 세션 id — 트랜스크립트가 남아 있고, 같은 폴더이고(claude --resume 은 그 폴더의 세션만 찾는다),
// 그 세션을 쓰는 워커가 지금 없고, 역할 인자에 이미 --resume/--continue 가 없을 때만
function resumableSession(name, cwd, args = '') {
  const s = config.sessions[name];
  if (!s?.id || !s.tx || !cwd || !fs.existsSync(s.tx)) return null;
  if (path.resolve(cwd) !== path.resolve(s.cwd || '')) return null;
  if (/(^|\s)(--resume|-r|--continue|-c)(\s|=|$)/.test(args)) return null;
  if ([...workers.values()].some((x) => x.status !== 'exited' && x.sessionId === s.id)) return null;
  return s;
}

function upsertProfile(p) {
  const profile = { name: String(p.name || '').trim(), cwd: p.cwd || '', permissionMode: p.permissionMode || 'default', args: p.args || '' };
  if (!profile.name) return;
  config.profiles = [...config.profiles.filter((x) => x.name !== profile.name), profile];
  saveConfig();
}

// 역할 이름 변경 — 워커 이름·저장된 역할·칩 순서를 함께 바꿔 슬롯과 워커의 연결이 끊기지 않게 한다
function renameRole(from, to, worker) {
  to = String(to || '').trim().slice(0, 40);
  if (!to) return { error: '이름이 비어 있습니다' };
  if (to === from) return { ok: true };
  const taken = config.profiles.some((x) => x.name === to) ||
    [...workers.values()].some((x) => x !== worker && x.status !== 'exited' && x.name === to);
  if (taken) return { error: `"${to}" 은(는) 이미 쓰는 이름입니다` };
  if (worker) { worker.name = to; pushLog(worker, 'status', `이름 변경: ${from} → ${to}`); }
  // 같은 역할의 종료된 워커 기록도 함께 — 화면은 저장된 역할과 이름이 같은 종료 기록을 대기실 카드 한 장으로 접는데,
  // 옛 이름에 남겨 두면 그 이름의 역할이 없어져 기록마다 '종료됨' 카드로 펼쳐졌다(이름 바꾼 뒤 옛 이름 카드가 여러 장)
  for (const x of workers.values()) if (x !== worker && x.name === from && x.status === 'exited') x.name = to;
  config.profiles = config.profiles.map((x) => (x.name === from ? { ...x, name: to } : x));
  config.order = (config.order || []).map((x) => (x === from ? to : x));
  if (config.colors?.[from] != null && config.colors[to] == null) { config.colors[to] = config.colors[from]; delete config.colors[from]; }
  if (config.sessions?.[from]) { config.sessions[to] = config.sessions[from]; delete config.sessions[from]; }
  if (config.memos?.[from]) { config.memos[to] = [...(config.memos[to] || []), ...config.memos[from]]; delete config.memos[from]; }
  roleStats.rename(from, to);
  if (config.manualQueue?.[from]) { config.manualQueue[to] = true; delete config.manualQueue[from]; }
  for (const x of config.schedules || []) if (x.role === from) x.role = to;
  directives.renameRole(config.directives, from, to);
  saveConfig(); // emitState 포함
  return { ok: true };
}

// Windows 폴더 선택 창 — 서버가 이 PC 에서 돌기 때문에 가능한 방식
function pickFolder(start) {
  if (IS_MAC) {
    // macOS: AppleScript 폴더 선택 창 (취소하면 osascript 가 오류로 끝나 null)
    const def = start && fs.existsSync(start) ? ` default location (POSIX file "${String(start).replace(/[\\"]/g, '\\$&')}")` : '';
    const script = `POSIX path of (choose folder with prompt "워커 작업 폴더 선택"${def})`;
    return new Promise((resolve) => {
      execFile('osascript', ['-e', script], { encoding: 'utf8' }, (err, out) => resolve(err ? null : out.trim().replace(/\/$/, '') || null));
    });
  }
  const script = [
    '[Console]::OutputEncoding=[Text.Encoding]::UTF8',
    'Add-Type -AssemblyName System.Windows.Forms',
    '$f=New-Object System.Windows.Forms.FolderBrowserDialog',
    '$f.Description="워커 작업 폴더 선택"',
    // 시작 폴더는 스크립트에 끼워 넣지 않고 환경변수로 — PowerShell 은 ‘ ’ 같은 유니코드 따옴표도 작은따옴표로 읽어 이스케이프를 빠져나갔다
    start ? '$f.SelectedPath=$env:AM_PICK_START' : '',
    // 서버(백그라운드 프로세스)가 띄운 창은 Windows 포그라운드 잠금 때문에 브라우저 뒤에 숨었다 — 누르면 아이콘만 깜빡이고 창이 안 보였다.
    // 보이지 않는 맨 위 창을 실제로 띄워 앞으로 끌어온 뒤(Alt 키 한 번 = 잠금 풀기 관례) 그 창을 주인으로 대화상자를 연다
    'Add-Type -Name W -Namespace AM -MemberDefinition \'[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h); [DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, UIntPtr e);\'',
    '$o=New-Object System.Windows.Forms.Form -Property @{TopMost=$true;ShowInTaskbar=$false;Opacity=0;FormBorderStyle="None";StartPosition="CenterScreen";Width=1;Height=1}',
    '$o.Show()',
    '[AM.W]::keybd_event(0x12,0,0,[UIntPtr]::Zero);[AM.W]::keybd_event(0x12,0,2,[UIntPtr]::Zero)',
    '[void][AM.W]::SetForegroundWindow($o.Handle);$o.Activate()',
    'if($f.ShowDialog($o) -eq "OK"){ $f.SelectedPath }',
    '$o.Close()',
  ].filter(Boolean).join(';');
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-STA', '-Command', script], { encoding: 'utf8', windowsHide: true, env: { ...process.env, AM_PICK_START: String(start || '') } }, (err, out) => resolve(err ? null : out.trim() || null));
  });
}

// 워커 시스템 지시에 덧붙이는 채팅 보기 사용법(한 줄 — PTY 인자로 넘긴다). 채팅은 답 속 ![](경로) 를 그 자리 섬네일로 그리고, ```diff 블록을 줄 번호 · 색으로 그린다
// (public/app.js chatMdParse · 서버 chatImageFile 은 답에 나온 경로만 내준다)
const CHAT_VIEW_PROMPT = '[클로드 키우기 채팅 보기] 사용자는 이 세션을 웹 채팅 화면으로도 본다. 채팅은 답 글의 ![설명](절대경로) 를 그 자리에 눌러 볼 수 있는 섬네일로 보여 준다: 그림은 그림, 영상(mp4 · mov · webm)은 첫 장면, 문서(pdf · html · md · docx · xlsx · pptx · csv · txt 등)는 제목 카드(이 PC 의 로컬 파일 · 임시 폴더 파일도 된다). 사용자에게 보여 줄 파일(스크린샷 · 생성한 이미지 · 차트 · 녹화 영상 · 만든 문서 등)은 만들었든 원래 있던 것이든 답의 알맞은 자리에 이 형식으로 넣는다. 경로에 공백이나 괄호가 있으면 ![설명](<절대경로>) 로 감싼다. 코드 블록 안에 넣으면 섬네일이 아니라 글로 보인다. 답에 파일 경로를 글로 쓸 때도 상대경로 대신 항상 절대경로로 쓴다. 코드를 바꾸는 제안이나 바꾼 내용을 보여 줄 때는(고치기 · 넣기 · 빼기 모두) 코드 전체 대신 ```diff 블록에 표준 unified diff 로 쓴다: 파일마다 --- a/경로 · +++ b/경로, 바뀐 곳마다 @@ -원래시작,줄수 +새시작,줄수 @@, 지울 줄은 -, 넣을 줄은 +, 바뀌지 않은 앞뒤 2~3줄은 빈칸으로 시작. 새 파일은 --- /dev/null 과 모든 줄 +, 지우는 파일은 +++ /dev/null 과 모든 줄 -. 줄 번호를 모르면 숫자를 지어내지 말고 @@ 함수 이름 @@ 처럼 쓴다. 채팅은 이 블록을 줄 번호 · 색으로 보여 준다.';
function resolveClaude() {
  if (process.env.AM_CLAUDE) return process.env.AM_CLAUDE;
  if (!IS_WIN) {
    // macOS/Linux: PATH 의 claude (npm 전역 설치든 네이티브 설치든 실행 파일/심볼릭 링크를 그대로 실행)
    try { return execSync('command -v claude', { encoding: 'utf8', shell: '/bin/sh' }).trim() || 'claude'; } catch { return 'claude'; }
  }
  try {
    // Windows: npm 의 claude.cmd 셔임 대신 그 뒤의 claude.exe 를 직접 띄운다(cmd 한 겹 없이)
    const shim = execSync('where claude.cmd', { encoding: 'utf8' }).split(/\r?\n/)[0].trim();
    const exe = path.join(path.dirname(shim), 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
    if (fs.existsSync(exe)) return exe;
  } catch {}
  return 'claude.exe';
}

// ---------- 워커 ----------

// Windows 에 Git Bash 가 없으면 Claude Code 는 훅 · 상태줄 명령을 PowerShell 로 돌린다. PowerShell 은 따옴표로 시작하는 줄을
// 명령이 아니라 문자열로 읽어 '"node" "hook.mjs"' 가 구문 오류(UnexpectedToken)로 끝났다 — 훅이 한 번도 안 와 워커가 '시작 중'에
// 머물렀다(타 PC 실측). Claude Code 가 Git Bash 를 찾는 순서대로 본다: CLAUDE_CODE_GIT_BASH_PATH → PATH 의 git.exe 옆 bin/bash.exe → 기본 설치 경로
function hasGitBash() {
  if (!IS_WIN) return true;
  if (hasGitBash.v !== undefined) return hasGitBash.v;
  const cands = [process.env.CLAUDE_CODE_GIT_BASH_PATH];
  for (const dir of (process.env.PATH || '').split(';')) {
    if (dir && fs.existsSync(path.join(dir, 'git.exe'))) cands.push(path.join(dir, '..', 'bin', 'bash.exe'), path.join(dir, '..', '..', 'bin', 'bash.exe'));
  }
  for (const pf of [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')]) {
    if (pf) cands.push(path.join(pf, 'Git', 'bin', 'bash.exe'));
  }
  return (hasGitBash.v = cands.some((c) => { try { return !!c && fs.statSync(c).isFile(); } catch { return false; } }));
}
const slashPath = (p) => p.replace(/\\/g, '/');
// node 로 스크립트를 돌리는 셸 명령 한 줄. PowerShell 에서는 & 를 앞에 붙여야 따옴표 경로를 실행한다(bash 에선 & 가 백그라운드라 붙이면 안 됨)
const nodeCommand = (script) => `${hasGitBash() ? '' : '& '}"${slashPath(process.execPath)}" "${slashPath(path.join(APP_DIR, script))}"`;
// 상태줄 명령 — 워커 --settings 와, 관리 설정이 있는 PC 의 사용자 설정(userstatusline.js)에 같은 것을 넣는다
const statusLineCommand = () => nodeCommand('statusline.mjs');
// 입력칸 위 막대(플러그인 mod 가 그림)를 채팅 보기로 보내는 mod — 워커마다 --plugin-dir 로 넣는다 (band-mod/hooks/register.ts)
const BAND_MOD_DIR = path.join(APP_DIR, 'band-mod');

function hookSettings() {
  // http 타입 훅은 이 환경에서 서버에 도달하지 않아(실측) command 훅 + 전달 스크립트로 보낸다.
  // 워커 식별은 hook.mjs 가 상속받는 AGENT_MANAGER_WORKER 환경변수로 한다.
  // node 는 PATH 대신 지금 서버를 돌리는 node 의 절대 경로로 — macOS 에서 .app 으로 띄우면 PATH 에
  // Homebrew 경로가 없어 'node' 를 못 찾는다. 슬래시로 통일해 Git Bash/cmd/sh 어디서 실행돼도 같게.
  // Git Bash 가 없는 Windows 는 셸을 거치지 않는 실행 형식(command = 프로그램, args = 인자)으로 — Claude Code 가 그 환경에서 권하는 형식이고,
  // 셸 문자열 훅은 거기서 실패하면 도구 사용을 막는다(종료 코드 0 · 2 만 인정). Git Bash 가 있는 PC 는 예전 그대로(args 를 모르는 옛 버전 대비)
  const h = hasGitBash()
    ? (timeout = 10) => [{ type: 'command', command: nodeCommand('hook.mjs'), timeout }]
    : (timeout = 10) => [{ type: 'command', command: slashPath(process.execPath), args: [slashPath(path.join(APP_DIR, 'hook.mjs'))], timeout }];
  // StopFailure: API 오류(사용량 한도·과부하 등)로 턴이 끝나면 Stop 대신 온다 — 안 받으면 '작업 중'에 남아 대기열이 멈췄다.
  // 설정은 띄울 때 읽고 바뀌어도 다시 읽지 않아(실측 v2.1.296), 훅을 늘리면 이미 떠 있는 워커는 다시 띄워야 받는다
  const events = ['SessionStart', 'UserPromptSubmit', 'Notification', 'Stop', 'StopFailure', 'SessionEnd', 'SubagentStop'];
  const hooks = Object.fromEntries(events.map((e) => [e, [{ hooks: h() }]]));
  // 질문(AskUserQuestion)을 채팅에서 답할 때 서버가 이 훅을 붙잡고 기다린다(asks) — 다른 도구는 바로 답하므로 긴 한도가 걸릴 일은 없다
  hooks.PreToolUse = [{ matcher: '*', hooks: h(600) }];
  hooks.PostToolUse = [{ matcher: '*', hooks: h() }];
  hooks.PermissionRequest = [{ matcher: '*', hooks: h(600) }];
  // 상태줄 명령으로 계정 사용량(5시간·주간 한도)을 받는다 — 사용자가 원래 쓰던 상태줄은 statusline.mjs 가 대신 실행해 그대로 보인다
  const statusLine = { type: 'command', command: statusLineCommand() };
  const theme = workerTheme();
  // 입력창의 회색 다음 요청 제안을 끈다 — 앱이 입력창 글을 읽어 받아쓰기 · 전송 확인을 하는데, 제안 문구를 입력된 글로 볼 수 있다
  const base = { hooks, statusLine, promptSuggestionEnabled: false };
  return theme ? { ...base, theme } : base;
}

// 워커 터미널은 검정 배경이라, 전역 Claude 테마가 라이트 계열이면 짝이 맞는 다크 테마로 띄운다.
// 라이트 테마는 본문을 검정에 가깝게 그려 질문 창 문구 등이 배경에 묻혔다(실측: ~/.claude/settings.json theme=light-daltonized).
// --settings 의 theme 은 그 세션에만 적용된다(실측: 환영 화면 색이 다크 팔레트로 바뀜) — 평소 터미널 설정은 그대로.
// 테마는 사용자 설정(~/.claude/settings.json)에 있고, 예전 버전은 전역 설정(~/.claude.json)에 두었다
function workerTheme() {
  for (const f of [path.join(CLAUDE_HOME, 'settings.json'), path.join(os.homedir(), '.claude.json')]) {
    try {
      const t = JSON.parse(fs.readFileSync(f, 'utf8')).theme;
      if (typeof t === 'string') return t.startsWith('light') ? t.replace(/^light/, 'dark') : null;
    } catch {}
  }
  return null;
}

// 중단(Esc) 뒤에도 트랜스크립트에 중단 기록이 안 남는 때가 있다(지시를 막 보낸 순간 등) — 그러면 '작업 중'에 머물러 화면이 Esc 를
// 계속 보냈다. 1.5초 뒤 CLI 입력창이 다시 보이고 돌고 있다는 표시(진행 줄 · esc to interrupt)가 없으면 중단된 것으로 본다
const escAt = new Map(); // 워커 id → 마지막으로 Esc 를 보낸 시각
async function confirmInterrupt(w) {
  if (!workers.has(w.id) || w.status !== 'working') return;
  const cli = await cliDraft(w);
  if (w.status !== 'working' || cli.state === 'blocked' || cli.busy) return;
  w.currentTool = null;
  progress.drop(w);
  roleStats.end(w, 'interrupted');
  setStatus(w, 'interrupted', '사용자 중단 (화면으로 확인)');
  afterTurn(w);
}
// 답하기 전에 중단하면 Claude Code 는 보낸 글을 CLI 입력창에 되돌려 놓는다(보내기 취소). 채팅 보기에선 그게 안 보여 말풍선은
// '보내는 중'에 남고, 다음에 보낸 글이 그 뒤에 붙어 섞였다(실측 17:29: 'ㄴㅁㅇ' 중단 → 'ㄴㅁㅇㅁㄴㅇㄴㅁ', 'ㄴㅁㅇasd').
// 입력창에 방금 보낸 글이 돌아와 있으면 Ctrl+C 로 비우고(글이 있을 때 Ctrl+C = 입력 지우기) 화면의 채팅 입력칸으로 돌려준다
// cliDraft 는 빈칸을 빼고 읽어 입력창의 '[Image #1]' 이 '[Image#1]' 로 온다 — 둘 다 뺀다(공백 필수였을 때 그림만 보낸 지시를 못 알아봤다)
const restoreNorm = (t) => String(t || '').replace(/\[Image ?#\d+\]/g, '').replace(/(?:[A-Za-z]:[\\/]|\/)[^\s"'<>|]*?\.(?:png|jpe?g|gif|webp|bmp|svg)/gi, '').replace(/\s+/g, '');
// 보낸 그림 지시의 원문 기록. Claude Code 는 붙여 넣은 그림 경로를 [Image #N] 으로 바꿔 대화 기록(jsonl)에 남기고 경로 원문은 버린다.
// 평소엔 뒤따르는 메타 줄([Image: source: 경로])로 썸네일을 붙였지만, 작업 중에 보내 CLI 대기열을 거친 글(queued_command)은
// 그 줄이 없어 썸네일 없이 '이미지 N개'만 보였다(실측 11-23 W245). 앱이 보낸 원문을 들고 있다가 채팅 보기에서 되돌려 준다(chatRestore).
// 워커에 붙여 두면 workers.json 에 같이 저장돼 서버를 다시 켜도 남는다
const SENT_IMG_MAX = 50, SENT_IMG_WINDOW = 15 * 60_000;
function noteSentImages(w, text) {
  (w.sentImgs ||= []).push({ text, at: Date.now() });
  if (w.sentImgs.length > SENT_IMG_MAX) w.sentImgs.splice(0, w.sentImgs.length - SENT_IMG_MAX);
  saveWorkersSoon();
}
// 채팅 요청 항목(k:'u')을 보낸 원문으로 되돌린다. 경로와 [Image #N] 을 뺀 글이 같고 시각이 가장 가까운 기록을 고른다
function chatRestore(w, x) {
  if (x.k !== 'u' || !x.img || !w.sentImgs?.length) return x;
  const key = x.text === '(이미지)' ? '' : restoreNorm(x.text);
  let best = null;
  for (const s of w.sentImgs) {
    const d = x.ts - s.at;
    if (d < -5_000 || d > SENT_IMG_WINDOW || restoreNorm(s.text) !== key) continue;
    if (!best || Math.abs(d) < Math.abs(x.ts - best.at)) best = s;
  }
  // 원문의 업로드 경로로 썸네일이 붙는다(화면 uploadsIn). 메타 줄로 온 files 와 겹쳐도 화면이 같은 파일을 한 번만 그린다
  return best ? { ...x, text: best.text } : x;
}
async function restoreAfterEsc(w, at = Date.now(), unsent = null) {
  if (!workers.has(w.id) || w.status === 'exited') return false;
  const last = w.log?.findLast((l) => l.kind === 'assign' && at - l.t < 120_000)?.text;
  if (!last) return false;
  const cli = await cliDraft(w);
  // 그사이 받아 간 기록(UserPromptSubmit → 'working: 글')이 있으면 받은 글이다 — 대화에 들어갔으니 돌려주지 않는다
  const key = restoreNorm(unsent).slice(0, 10);
  const accepted = unsent && w.log.some((l) => l.kind === 'status' && l.t >= at - 15_000 && l.text.startsWith('working: ') && restoreNorm(l.text.slice(9)).startsWith(key));
  if (cli.state === 'empty' && unsent && key && !accepted) { // 받기 전에 멈춘 글 — 입력창엔 없으니 비울 것 없이 돌려주기만
    w.sentPrompt = null;
    pushLog(w, 'status', '중단 — Claude 가 받기 전에 멈춘 글을 채팅 입력칸으로 돌려줌');
    broadcast({ type: 'restored', id: w.id, text: unsent });
    emitState();
    return true;
  }
  if (cli.state !== 'draft') return false;
  const a = restoreNorm(last), c = restoreNorm(cli.text), k = Math.min(20, a.length, c.length);
  if (!pasteFolded(last, cli.text) && (!k || a.slice(0, k) !== c.slice(0, k))) return false; // 접힌 붙여넣기도 보낸 글로 본다 · 사람이 CLI 에서 직접 쓰던 다른 글이면 건드리지 않는다
  w.term.write('\x03');
  pushLog(w, 'status', '중단 — CLI 입력창으로 돌아온 글을 비우고 채팅 입력칸으로 돌려줌');
  broadcast({ type: 'restored', id: w.id, text: last });
  emitState();
  return true;
}
// 사용자가 중단(Esc)하면 Stop 훅이 오지 않아 '작업 중'으로 남는다. 트랜스크립트의 중단 기록이
// 이번 턴 시작 이후면 '중단됨'으로 바꾸고, 정상 완료처럼 대기열을 잇는다(예전엔 멈춰 두었는데 끝날 턴이 없어 하염없이 기다렸다).
function checkInterrupted(w) {
  if (w.status !== 'working' && w.status !== 'decision') return;
  // Stop 훅을 놓친 경우(서버가 꺼져 있던 사이 턴이 끝남 등) 트랜스크립트로 바로잡는다:
  // 마지막 기록이 정상 종료된 응답이고 5초 넘게 새 기록이 없으면 완료
  const tx = w.tx;
  // 마지막 기록이 이번 턴(turnStartedAt) 뒤여야 한다 — 아니면 지시를 막 보낸 참에 지난 턴의 끝을 보고 '완료'로 판정해
  // 대기열 다음 지시를 곧바로 끼워 넣었다(실측: 서버 재시작 직후 '좋아' 투입 → 바로 '턴 완료 (기록으로 확인)' → '감사' 투입)
  if (w.status === 'working' && tx?.lastKind === 'assistant' && tx.lastStop === 'end_turn' && tx.lastTs > (w.turnStartedAt || 0) && Date.now() - tx.lastTs > 5000 && !tx.seg) {
    if (tx.lastText) w.lastMessage = tx.lastText.slice(0, 2000);
    w.currentTool = null;
    w.doneAt = Date.now(); // 화면의 '확인 안 한 완료' 표시 기준
    payout(w);
    roleStats.end(w, 'done');
    setStatus(w, 'done', '턴 완료 (기록으로 확인)');
    afterTurn(w);
    return;
  }
  const at = w.tx?.interruptedAt;
  if (!at || at < (w.turnStartedAt || 0) - 500) return;
  w.currentTool = null;
  for (const [did, d] of decisions) if (d.workerId === w.id) resolveDecision(did, null);
  progress.drop(w); // 중단된 작업은 점수 없음
  roleStats.end(w, 'interrupted');
  setStatus(w, 'interrupted', '사용자 중단');
  afterTurn(w);
}

// 서버 코드가 켜진 뒤 바뀌었는지 — 화면은 새로고침마다 새 코드를 받지만 서버는 재시작해야 바뀐다.
// 어긋나면 새 화면이 모르는 API 를 부르다 404 가 나므로, 화면에 "서버 재시작 필요"를 띄우게 알려 준다
const SERVER_FILES = ['server.js', 'profile.js', 'pricing.js', 'progress.js', 'userprofile.js', 'rolestats.js', 'schedule.js', 'screens.js', 'public/cliscreen.js'].map((f) => path.join(APP_DIR, f));
const mtimeOf = (f) => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } };
const BOOT_MTIMES = SERVER_FILES.map(mtimeOf);
let staleCache = { at: 0, value: false };
function serverStale() {
  if (Date.now() - staleCache.at > 5000) staleCache = { at: Date.now(), value: SERVER_FILES.some((f, i) => mtimeOf(f) > BOOT_MTIMES[i]) };
  return staleCache.value;
}

// 워커 이벤트가 없어도 띠가 뜨도록, 바뀐 순간 상태를 한 번 밀어 준다
setInterval(() => { const prev = staleCache.value; staleCache.at = 0; if (serverStale() !== prev) emitState(); }, 5000);

// 워커 작업 폴더의 git 브랜치(branch.js) — 5초마다 다시 읽고 바뀌면 상태를 민다. 워커 객체 밖에 둔다(workers.json 에 저장되지 않게)
const branchOf = new Map(); // cwd → { name, detached }
let branchAt = 0;
function refreshBranches() {
  branchAt = Date.now();
  let changed = false;
  const cwds = new Set([...workers.values()].map((w) => w.cwd)); // 종료된 워커도 — 사람이 브랜치를 바꾸면 그 카드도 따라가게
  for (const cwd of cwds) {
    const b = gitBranch(cwd), prev = branchOf.get(cwd);
    if ((b?.name ?? null) !== (prev?.name ?? null) || Boolean(b?.detached) !== Boolean(prev?.detached)) { b ? branchOf.set(cwd, b) : branchOf.delete(cwd); changed = true; }
  }
  for (const cwd of branchOf.keys()) if (!cwds.has(cwd)) branchOf.delete(cwd);
  return changed;
}
setInterval(() => { if (refreshBranches()) emitState(); }, 5000);

const PERMISSION_MODES = ['default', 'acceptEdits', 'plan', 'bypassPermissions'];

// 역할별 캐릭터 색(OKLCH 색상각). 이미 쓰는 색들과 색상 차이가 가장 큰 쪽을 골라 약간 무작위로 흔든다 —
// 워커끼리 잘 구분되면서 무작위처럼 보이게. 밝기·채도는 화면에서 고정(oklch L 0.76, C 0.15)이라 어둡지 않다.
function ensureRoleColor(name) {
  config.colors ||= {};
  if (!name || config.colors[name] != null) return;
  const used = Object.values(config.colors);
  const dist = (a, b) => { const d = Math.abs(a - b) % 360; return Math.min(d, 360 - d); };
  let best = Math.floor(Math.random() * 360), bestGap = -1;
  for (let i = 0; i < 72; i++) {
    const h = (i * 5 + Math.random() * 5) % 360;
    const gap = used.length ? Math.min(...used.map((u) => dist(h, u))) : 180 + Math.random();
    if (gap > bestGap) { best = h; bestGap = gap; }
  }
  config.colors[name] = Math.round(best);
  saveConfig();
}

// 새 워커 터미널 폭 — 화면(PC) 터미널 폭(app.js TERM_COLS)과 같게. 120 으로 띄우면 화면이 크기를 맞춰 보내기 전까지(브라우저 창에
// 포커스가 없으면 안 보낸다) Claude 가 120칸 가로선을 그려 110칸 화면에서 줄이 꺾였고, 입력창을 못 찾아 'CLI 가 입력을 기다려요'가 잘못 떴다
const PTY_COLS = 110;
function spawnWorker({ name, cwd, args = '', permissionMode = 'default', resume = null }) {
  let id;
  do id = `W${++seq}`; while (workers.has(id)); // 복원된 워커·호스트 터미널과 id 가 겹치면 안 된다
  cwd = cwd && fs.existsSync(cwd) ? cwd : ROOT;
  fs.mkdirSync(DATA_DIR, { recursive: true }); // 실행 중에 data 폴더를 지워도 죽지 않게
  const settingsPath = path.join(DATA_DIR, `${id}.settings.json`);
  fs.writeFileSync(settingsPath, JSON.stringify(hookSettings(), null, 2));

  // AGENT_MANAGER_TOKEN_FILE: 막대 mod(band-mod)가 /band 로 보낼 때 쓸 토큰 파일 — 값 대신 경로라 워커가 띄우는 명령의 환경에 토큰이 안 실린다
  const env = { ...process.env, AGENT_MANAGER_WORKER: id, AGENT_MANAGER_PORT: String(PORT), AGENT_MANAGER_TOKEN_FILE: TOKEN_PATH };
  // Windows 의 python 은 파일을 시스템 코드 페이지(한국어 = cp949)로 연다 — 관리 상태줄이 python 으로 사용자 설정(UTF-8, 한글 포함)을
  // 읽다 UnicodeDecodeError 로 끊겨 사용자 상태줄(statusline.mjs)까지 오지 않았다(실측). 워커 안의 python 은 UTF-8 모드로
  if (IS_WIN && !env.PYTHONUTF8) env.PYTHONUTF8 = '1';
  // 관제탑이 Claude 세션 안에서 실행된 경우 중첩 세션 표식이 새지 않게 한다
  for (const k of Object.keys(env)) if (/^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_PID|CLAUDE_EFFORT)$/.test(k)) delete env[k];
  // Claude Code 가 전체 화면 모드(대체 화면 ESC[?1049h)로 뜨면 터미널 기록(스크롤백)이 화면 한 장뿐이라
  // 타임라인 요청 → 터미널 위치 이동, 지난 대화 스크롤이 안 된다(실측 v2.1.288 macOS 기본값). 일반 모드로 띄운다
  env.CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN = '1';
  env.CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION = 'false'; // 입력창의 회색 다음 요청 제안 끄기(--settings 의 promptSuggestionEnabled 보다 우선)
  // macOS 에서 Finder 로 연 Launch.app 은 로케일 환경변수 없이 뜬다. 그대로 두면 워커 CLI 가 UTF-8 이 아닌
  // 로케일로 돈다 — Mac 에서 한글 완성 음절(가)만 안 보이던 문제(단독 자모 ㄱ·ㅏ 는 보임)의 유력 원인. 터미널이 주던 값과 맞춘다
  if (process.platform === 'darwin' && !env.LANG && !env.LC_ALL && !env.LC_CTYPE) env.LANG = 'en_US.UTF-8';
  // Windows 에서 Claude 는 유니코드 글리프를 쓸 터미널인지 WT_SESSION(Windows Terminal)·TERM 등으로 판단한다(is-unicode-supported).
  // 탐색기·바로가기(Launch.vbs)로 띄운 서버는 둘 다 없어 ASCII 대체 글리프로 돌았다 — 입력창 프롬프트가 ❯ 대신 > 라
  // cliDraft 가 입력창을 못 찾아 업무 지시가 늘 '입력 대기 화면이 아님'으로 막혔다(Windows Terminal 에서 띄운 PC 는 정상). 화면은 xterm.js 라 실제와도 맞다
  env.TERM = 'xterm-256color';

  const extra = args.trim() ? args.trim().split(/\s+/) : [];
  if (resume) extra.push('--resume', resume); // 역할의 마지막 세션 이어서 (저장되는 역할 인자에는 넣지 않는다)
  // 채팅 보기 사용법을 시스템 지시에 덧붙인다 — 예전엔 '그림은 답 속에' 상시 작업 지시(칩)를 켜야만 클로드가 답에 그림을 넣었다.
  // 사용자 규칙이 아니라 이 앱 화면의 사용법이라 띄울 때 늘 넣는다. 역할 인자에 이미 --append-system-prompt 가 있으면 그쪽을 둔다(뒤 것이 앞을 덮으므로)
  if (!extra.includes('--append-system-prompt')) extra.push('--append-system-prompt', CHAT_VIEW_PROMPT);
  // 전역 설정이 bypassPermissions 여도 워커는 지정한 모드로 띄운다 — 그래야 권한 요청이 관제탑에 '결정 대기'로 보인다
  if (!PERMISSION_MODES.includes(permissionMode)) permissionMode = 'default';
  // 터미널은 PTY 호스트가 띄우고 붙잡는다 — 이 서버를 재시작해도 워커는 살아 있다
  hostSend({ op: 'spawn', id, file: CLAUDE_BIN, args: ['--settings', settingsPath, '--plugin-dir', BAND_MOD_DIR, '--permission-mode', permissionMode, ...extra], cwd, env, cols: PTY_COLS, rows: 34 });
  const term = hostTerm(id, `${PTY_COLS}x34`, (s) => { w.ptySize = s; });

  const w = {
    id, name: name || id, cwd, args, permissionMode, pid: term.pid,
    status: 'starting', // starting | idle | working | decision | done | exited
    sessionId: null, model: null,
    currentTool: null, subTool: null, lastPrompt: null, lastMessage: null, notice: null,
    todos: [], queue: [], nowQ: [], toolCount: 0, shots: [], atts: [],
    startedAt: Date.now(), turnStartedAt: null, updatedAt: Date.now(),
    log: [], // 최근 이벤트 타임라인
    tx: null, // 트랜스크립트 프로파일러 상태 (profile.js)
    approvalWaits: [], // 결정함을 거친 권한 승인 대기 시간 [{ toolUseId, ms }] — 트랜스크립트엔 없어서 서버가 기록
    ptySize: `${PTY_COLS}x34`, // PTY 의 마지막 크기 — 재시작 뒤 같은 크기 resize 를 거르는 데 쓴다 (hostTerm)
    term,
  };
  workers.set(id, w);
  links.relink(w, workers, config.links || []);
  pushLog(w, 'spawn', `claude 실행 · ${permissionMode}${extra.length ? ` · ${extra.join(' ')}` : ''}`);
  // 같은 역할의 종료된 워커에 남은 대기열을 이어받는다(대기실 카드 ▶ 투입·서버 재시작 뒤 다시 띄울 때 사라지지 않게).
  // 세션이 뜨면(SessionStart) 이어서 투입한다
  for (const old of workers.values()) {
    if (old === w || old.name !== w.name || old.status !== 'exited' || !old.queue?.length) continue;
    w.queue.push(...old.queue);
    pushLog(old, 'status', `남은 대기열 ${old.queue.length}건을 ${id} 로 넘김`);
    old.queue = [];
  }
  if (w.queue.length) pushLog(w, 'notice', `지난 워커의 대기열 ${w.queue.length}건을 이어받았습니다 — 세션이 뜨면 이어서 투입`);
  ensureRoleColor(w.name);
  rememberCwd(cwd);
  return w;
}

function pushLog(w, kind, text) {
  text = String(text ?? '');
  if (kind === 'assign' || kind === 'queue' || kind === 'unqueue' || (kind === 'status' && text.startsWith('working: ') && !text.startsWith('working: <task-notification>'))) keepAtts(w, text);
  w.log.push({ t: Date.now(), kind, text: text.slice(0, 300) });
  if (w.log.length > 200) w.log.shift();
}

// 요청 글에 붙은 첨부 경로를 자르기 전에 따로 모은다(w.atts) — 상세 패널 위 첨부 탭(app.js renderAttTab)이 쓴다.
// 타임라인은 200줄 · 줄마다 300자라 도구 줄이 많은 워커는 오전 첨부가 금방 밀려났다. /clear 때 비운다(SessionStart)
// ref 는 화면 uploadsIn 이 다시 읽는 경로 글 그대로: 업로드 · 끌어 넣은 캡처 · 워커가 만든 결과물(w.docs 의 path)
const ATT_KEEP = 100;
const ATT_RE = /[\\/](?:uploads[\\/]\d{14}-[a-z0-9]{1,8}(?:\.[a-z0-9]+|-[\p{L}\p{N}._-]*[\p{L}\p{N}_-])|shots[\\/][\w-]+[\\/][\w-]+\.(?:png|jpe?g|gif|webp))/giu;
function keepAtts(w, text) {
  const refs = [...new Set([...text.matchAll(ATT_RE)].map((m) => m[0]))];
  for (const x of workers.values()) for (const d of x.docs || []) if (d.path && text.includes(d.path)) refs.push(d.path);
  if (!refs.length) return;
  const t = Date.now();
  w.atts = (w.atts || []).filter((a) => !refs.includes(a.ref)).concat(refs.map((ref) => ({ t, ref }))).slice(-ATT_KEEP); // 다시 붙이면 최신 시각으로
}

function setStatus(w, status, note) {
  const busy = (s) => s === 'working' || s === 'decision';
  if (busy(w.status) && !busy(status) && w.turnStartedAt) w.lastTurnMs = Date.now() - w.turnStartedAt;
  w.status = status;
  w.updatedAt = Date.now();
  if (note) pushLog(w, 'status', `${status}: ${note}`);
  emitState();
}

// 업무 지시: 입력 대기 상태면 즉시, 작업 중이면 큐에 쌓았다가 Stop 시점에 투입.
// 쉬는 워커의 CLI 입력창에 사람이 쓰던 글이 있거나(그 뒤에 붙어 한 요청으로 나가 버린다) 입력창이 아닌 화면이면
// (/resume·/model 선택창, ! 셸 모드 등 — 지시가 검색칸·셸 명령으로 들어간다) 보내지 않는다. 대기열에도 넣지 않고 실패로 돌려주면
// 화면이 글을 입력 칸에 되돌리고 흔든다({ rejected: 'draft' | 'blocked' })
const isIdle = (w) => w.status === 'idle' || w.status === 'done' || w.status === 'interrupted';
// 'draft' 판정 때 입력창에서 글로 센 내용 — 거부 안내·서버 로그에 붙인다. 화면 읽기(cliDraft)가 PC 마다 다르게 잡는 일이 있어
// (지웠는데도 계속 거부 — 흐리게 안 그려진 안내 문구 등으로 추정) 무엇을 글로 봤는지 남겨 원인을 가린다
const seenDraft = (cli) => (cli.state === 'draft' && cli.text ? (cli.text.length > 60 ? cli.text.slice(0, 60) + '…' : cli.text) : '');
const seenNote = (cli) => { const s = seenDraft(cli); return s ? ` [감지: "${s}"]` : ''; };
function logDraft(w, cli, where) {
  if (cli.state === 'draft') console.log(`[cli-draft] ${w.id} ${w.name || ''} ${where}: ${JSON.stringify(cli.text)}`);
}
async function assignTask(w, text) {
  text = String(text || '').trim();
  if (!text) return {};
  // 시작 중엔 받지 않는다 — 대기열로 조용히 넘어가 '안 보냈는데 들어갔다/안 들어갔다' 헷갈렸다. 화면이 흔들며 되돌린다
  if (w.status === 'starting') return { rejected: 'starting' };
  if (isIdle(w)) {
    const cli = await cliDraft(w);
    if (isIdle(w) && cli.state !== 'empty') { logDraft(w, cli, 'reject'); return { rejected: cli.state, seen: seenDraft(cli) }; }
  }
  // 자동 투입을 끈 대기열은 그대로 두고, 쉬는 워커에 새로 보낸 지시는 바로 넣는다
  if (isIdle(w) && w.queue.length && !manualQueue(w)) {
    // 쉬는 중인데 대기열이 남아 있으면(투입 대기 중 등) 새 지시를 뒤에 붙이고 맨 앞부터 이어서 투입
    cancelDispatch(w);
    w.queue.push(text); pushLog(w, 'queue', text); emitState();
    dispatchQueued(w);
    return {};
  }
  if (isIdle(w)) {
    cancelDispatch(w);
    sendPrompt(w, text);
    return {};
  }
  w.queue.push(text); pushLog(w, 'queue', text); emitState();
  return {};
}
// 바로 전송(채팅 보기): 대기열을 건너뛰고 지금 CLI 입력창에 넣는다. 작업 중이면 서버가 w.nowQ 에 들고 있다가 클로드가
// 도구 하나를 끝낼 때(PostToolUse — Claude Code 가 쌓인 입력을 읽는 틈) CLI 에 넣는다(flushNow). 곧장 붙여 넣으면 Claude Code
// 안쪽 대기열에 들어가 화면에서 뺄 수 없었다 — 들고 있는 동안은 채팅 보기에서 빼기 · Backlog 로 옮기기가 된다(unqueue · tomemo now).
// 턴을 새로 세지 않으므로 상태·전송 확인은 건드리지 않는다.
// 결정 대기(선택창)엔 글이 선택 키로 먹히고 시작 중엔 넣을 곳이 없어 받지 않는다. 종료 등 그 밖의 상태는 보통 지시로
// fromChat: 사람이 채팅에서 보낸 글 — CLI 입력창에 남은 글을 지우고 보낸다. 아니면 그 글을 두고 거절한다
async function sendNow(w, text, { fromChat = false } = {}) {
  text = String(text || '').trim();
  if (!text) return {};
  if (w.status === 'starting') return { rejected: 'starting' };
  if (w.status === 'decision') return { rejected: 'blocked' };
  const isBtw = BTW_RE.test(text);
  // 곁질문은 지금 대화에 묻는 것 — 종료된 워커는 대기열에 넣지 않고 거절(다시 띄울 때 첫 지시로 들어갔다).
  // 받아쓰기 녹음 중이면 입력창을 지우거나 붙여 넣어 받아 적던 글이 엉킨다
  if (isBtw && w.status === 'exited') return { rejected: 'exited' };
  if (isBtw && (voiceBusy.has(w.id) || (await voiceRecording(w)))) return { rejected: 'recording' };
  if (!isIdle(w) && w.status !== 'working') return assignTask(w, text);
  await closeBtw(w); // 곁질문 답 창이 떠 있으면 키가 그 창에 먹힌다(붙여 넣은 글은 사라지고 창만 닫힘 — 실측) → 먼저 닫는다
  let cli = await cliDraft(w);
  if (fromChat && (cli.state === 'draft' || cli.covered)) {
    if (w.status === 'working' && !isBtw) cli = { state: 'empty' }; // 실제로 넣을 때(flushNow) 지운다
    else if (isIdle(w) && !isBtw && resubmitLeft(w, cli)) cli = { state: 'empty' };
    else cli = await clearCliDraft(w, cli);
  }
  if (cli.state !== 'empty') { logDraft(w, cli, 'reject'); return { rejected: cli.state, seen: seenDraft(cli) }; }
  if (w.status === 'decision') return { rejected: 'blocked' };
  if (!isIdle(w) && w.status !== 'working') return assignTask(w, text);
  // /btw(곁질문)는 클로드가 일하는 도중에 쓰는 명령 — 턴 사이(nowQ)로 미루면 뜻이 없다. 작업 중이어도 곧장 넣고, 턴을 세지 않는다
  // (UserPromptSubmit 이 오지 않고 대화 기록에도 안 남는다 — 답은 CLI 화면 위 창. watchBtw 가 화면에서 읽어 채팅에 따로 띄운다)
  if (isBtw) {
    pasteInput(w, text);
    pushLog(w, 'status', `곁질문(/btw): ${text.replace(BTW_RE, '').trim()}`);
    watchBtw(w, text);
    emitState();
    return { btw: true };
  }
  if (w.status === 'working') {
    (w.nowQ ||= []).push(text);
    if (fromChat) markChatText(w, text);
    pushLog(w, 'status', `작업 사이에 전달 대기: ${text}`);
    emitState();
    return {};
  }
  cancelDispatch(w);
  sendPrompt(w, text);
  return {};
}
// ---------- CLI 입력창에 남은 글 지우기 ----------
// 나중에 넣을 글(nowQ · queue) 중 채팅에서 보낸 것. 워커 id → 글
const chatTexts = new Map();
function markChatText(w, text) {
  if (!chatTexts.has(w.id)) chatTexts.set(w.id, new Set());
  chatTexts.get(w.id).add(text);
}
const isChatText = (w, text) => Boolean(chatTexts.get(w.id)?.has(text));
function unmarkChatText(w, text) {
  const set = chatTexts.get(w.id);
  if (set?.delete(text) && !set.size) chatTexts.delete(w.id);
}
// 앱이 넣었지만 Enter 가 먹지 않아 입력창에 남은 지시. 워커 id → { text: 보낸 글, seen: 입력창에서 읽은 글 }
const leftSent = new Map();
function resubmitLeft(w, cli) {
  const left = leftSent.get(w.id);
  leftSent.delete(w.id); // 다시 보내기는 한 번만 — 그래도 남으면 다음 전송이 지운다
  if (left?.seen === cli.text) { submitLeft(w, left.text); return true; }
  const now = nowLeft.get(w.id)?.find((t) => draftHas(t, cli.text));
  if (!now) return false;
  nowLeft.delete(w.id);
  submitLeft(w, now);
  return true;
}
// 앱이 방금 넣어 아직 Claude Code 가 받아 가는 중인 글이면 지우지 않는다
const pastePending = (w, cli) => nowBusy.has(w.id)
  || Boolean(w.sentPrompt && draftHas(w.sentPrompt.text, cli.text))
  || Boolean(nowLeft.get(w.id)?.some((t) => draftHas(t, cli.text)));
// Ctrl+C 는 작업 중이면 글을 지우는 대신 작업을 중단시킨다. Ctrl+U · Ctrl+K 는 글만 한 줄씩 지운다
// 한 번에 많이 보내면(80자 실측) Claude Code 가 붙여넣기로 보고 무시한다
const CLEAR_KEYS = '\x15\x0b'.repeat(8), CLEAR_GAP_MS = 80, CLEAR_MAX_MS = 4000, CLEAR_STALL = 5;
const clearing = new Map(); // 워커 id → 진행 중인 지우기(동시에 온 전송이 같이 기다린다)
function clearCliDraft(w, cli) {
  if (clearing.has(w.id)) return clearing.get(w.id);
  if (pastePending(w, cli)) return Promise.resolve(cli);
  const run = (async () => {
    const seen = (c) => c.covered?.text ?? c.text;
    const first = cli, until = Date.now() + CLEAR_MAX_MS;
    let same = 0;
    while (cli.state !== 'empty' && same < CLEAR_STALL && Date.now() < until) {
      if (!isIdle(w) && w.status !== 'working') return { state: 'blocked', text: '' };
      if (cli.state === 'draft' || cli.covered) w.term.write(CLEAR_KEYS); // 다시 그리는 중이면 기다리기만
      await new Promise((r) => setTimeout(r, CLEAR_GAP_MS));
      const next = await cliDraft(w);
      same = seen(next) === seen(cli) ? same + 1 : 0;
      cli = next;
    }
    if (cli.state === 'empty') {
      logDraft(w, first, 'clear');
      pushLog(w, 'status', `CLI 입력창에 있던 글을 지우고 보냄: ${(first.covered || first).raw}`);
      broadcast({ type: 'cli-cleared', id: w.id });
    }
    return cli;
  })().finally(() => clearing.delete(w.id));
  clearing.set(w.id, run);
  return run;
}
// ---------- 채팅 🎤 → Claude Code /voice (tap) ----------
// 입력창이 빈 CLI 에 스페이스를 보내면 녹음을 시작하고, 한 번 더 보내면 끝내고 바로 전송한다(실측 v2.1.351).
// hold 모드거나 /voice 가 꺼져 있으면 첫 스페이스에 녹음이 안 켜진다 — 그때만 /voice tap 을 보내고 다시 누른다
const VOICE_REC_RE = /(?:^|\s{2})(?:[⏺●] REC · tap to send|listening…)$/; // 오른쪽 끝 상태 표시 — 입력창 위 줄 또는 권한 모드 줄 끝
const voiceBusy = new Set();
// 녹음이 앱의 멈춤 없이 끝난 때의 CLI 화면을 server.log 에 남긴다 — 전송 없이 입력창에 글만 남는 경우의 원인 확인용
const voiceLast = new Map(), voiceStopAt = new Map(), voiceSeenAt = new Map();
function voiceTrace(w, rec, rows) {
  const was = voiceLast.get(w.id);
  voiceLast.set(w.id, rec);
  if (rec) voiceSeenAt.set(w.id, Date.now());
  if (!was || rec || Date.now() - (voiceStopAt.get(w.id) || 0) < 3000) return;
  if (Date.now() - (voiceSeenAt.get(w.id) || 0) > 3000) return; // 녹음 중 화면을 본 지 오래됨 — 끝난 때를 모른다
  const tail = rows.filter((l) => l.trim() && !/^\s*─+\s*$/.test(l)).slice(-8).map((l) => l.trim()).join(' | ');
  console.log(`[voice] ${w.id} ${w.name || ''} 녹음이 저절로 끝남: ${tail.slice(-600)}`);
}
// rec: 녹음 중인가 · text: 지금까지 받아 적은 글(입력창 글, 끝의 소리 크기 막대는 뺀다)
async function voiceScreen(w) {
  const snap = await hostSnapshot(w.id);
  if (!snap?.data || !snap.cols) return { rec: false, text: '' };
  const t = new HeadlessTerminal({ cols: snap.cols, rows: snap.rows, scrollback: 0, allowProposedApi: true });
  try {
    await new Promise((r) => t.write(snap.data, r));
    const b = t.buffer.active, rows = [];
    for (let i = b.baseY; i < b.length; i++) rows.push(b.getLine(i).translateToString(true));
    const rec = rows.some((l) => VOICE_REC_RE.test(l.trimEnd()));
    voiceTrace(w, rec, rows);
    if (!rec) return { rec, text: '' };
    const rule = rows.map((l, i) => (BOX_RULE.test(l) ? i : -1)).filter((i) => i >= 0);
    for (let k = rule.length - 1; k > 0; k--) {
      const top = rule[k - 1], bottom = rule[k], at = (rows[top + 1] || '').indexOf('❯');
      if (bottom - top < 2 || at < 0) continue;
      const lines = rows.slice(top + 1, bottom).map((l, i) => (i ? l : l.slice(at + 1)).trim()).filter(Boolean);
      return { rec, text: lines.join(' ').replace(/\s*[▁-█]+\s*$/, '').trim() };
    }
    return { rec, text: '' };
  } catch { return { rec: false, text: '' }; } finally { t.dispose(); }
}
const voiceRecording = async (w) => (await voiceScreen(w)).rec;
// ---------- 끝 단어로 전송 ----------
// 받아 적은 글이 끝 단어(voicewords.js)로 끝나면 녹음을 끊고 끝 단어를 뗀 글을 보낸다.
// 녹음을 그냥 끝내면 CLI 가 끝 단어까지 보내므로 Esc 로 끊고(글이 버려진다) 앞서 읽은 글을 앱이 보낸다
const VOICE_BACKLOG_WORDS = ['백로그', 'backlog'];
const VOICE_END_POLL_MS = 400, VOICE_END_HOLD_MS = 1500, VOICE_END_MAX_MS = 15 * 60_000;
const voiceEndWatching = new Set();
const voiceFromCall = new Map(); // 음성 호출로 켠 받아쓰기: 워커 id → 부른 이름
async function voiceEndWatch(w) {
  if (voiceEndWatching.has(w.id)) return;
  voiceEndWatching.add(w.id);
  voiceCall.pause(w.id);
  try {
    let hit = null, hitAt = 0;
    for (const until = Date.now() + VOICE_END_MAX_MS; Date.now() < until;) {
      await new Promise((r) => setTimeout(r, VOICE_END_POLL_MS));
      if (!workers.has(w.id) || w.status === 'exited') return;
      if (voiceBusy.has(w.id)) continue;
      const v = await voiceScreen(w);
      if (!v.rec) return;
      // '…백로그' 로 끝나면 보내지 않고 그 역할의 Backlog 에 담는다(고정 단어). 아니면 끝 단어(설정)로 보낸다
      const toBacklog = voiceEndCut(v.text, VOICE_BACKLOG_WORDS), cut = toBacklog ?? voiceEndCut(v.text, config.voice.endWords);
      if (cut === null) { hit = null; continue; }
      const key = `${toBacklog !== null}:${cut}`;
      if (hit !== key) { hit = key; hitAt = Date.now(); continue; }
      if (Date.now() - hitAt < VOICE_END_HOLD_MS) continue; // 끝 단어 뒤에 말이 이어지거나 받아 적은 글이 고쳐지면 보내지 않는다
      voiceStopAt.set(w.id, Date.now());
      w.term.write('\x1b');
      await waitVoice(w, false, 3000);
      if (toBacklog !== null) {
        console.log(`[voice] ${w.id} ${w.name || ''} 백로그에 담음: ${JSON.stringify(cut)}`);
        if (cut) { (config.memos[w.name] ||= []).push({ id: `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, text: cut, createdAt: Date.now() }); saveConfig(); }
        voiceFeedback(cut ? 'ok' : 'fail', cut ? 'backlogAdd' : 'backlogBlank', {}, w);
      } else {
        console.log(`[voice] ${w.id} ${w.name || ''} 끝 단어로 전송: ${JSON.stringify(cut)}`);
        if (cut) await sendNow(w, cut, { fromChat: true });
      }
      if (voiceFromCall.has(w.id)) voiceListenAgain(voiceFromCall.get(w.id)); // 말로 켠 받아쓰기면 이어서 말할 수 있게 다시 듣는다
      return;
    }
  } finally { voiceEndWatching.delete(w.id); voiceFromCall.delete(w.id); voiceCall.resume(w.id); }
}
// ↻ 서버 재시작: 실행기(launch.mjs)를 '포트가 빌 때까지 기다렸다 띄우기' 모드로 남겨 두고 이 서버는 내려간다.
// 워커는 PTY 호스트에서 계속 돌고, 새 서버가 뜨면 다시 붙는다. 화면은 서버가 돌아오면 스스로 새로고침
function restartSelf(delay = 300) {
  spawnProcess(process.execPath, [path.join(APP_DIR, 'launch.mjs')], {
    cwd: ROOT, detached: true, stdio: 'ignore', windowsHide: true,
    env: { ...process.env, AM_NO_BROWSER: '1', AM_WAIT_FREE: '1' },
  }).unref();
  setTimeout(shutdown, delay);
}
// ---------- 음성 호출 ("헤이 이름 …") — voicecall/ ----------
// 이름은 이 PC 하나에 붙는다. 부르면 지금 열어 둔 워커(가장 최근에 고른 탭 기준)에 녹음을 켜거나 화면 명령을 보낸다
const voiceCall = createVoiceCall({ onCall: onVoiceCall, onChange: () => emitState(), onLevel: (m) => broadcast({ type: 'voiceLevel', v: m.v, left: m.left, talk: m.talk }) });
voiceCall.configure(config.voice.call);
if (config.voice.call.enabled && config.voice.call.sound) warmCue();
// 화면에서 열어 둔 워커만 — 아무 탭에서도 열려 있지 않으면 받아쓰기를 켜지 않는다(어느 워커인지 보이지 않는다)
function voiceTarget() {
  const open = [...sockets].filter((ws) => ws.readyState === 1 && workers.has(ws.sel) && workers.get(ws.sel).status !== 'exited').sort((a, b) => (b.selAt || 0) - (a.selAt || 0));
  return open.length ? workers.get(open[0].sel) : null;
}
// 받아쓰기 · 백로그가 끝난 뒤 '듣고 있어요' 를 다시 연다 — 소리 · OS 알림 없이 창만
const VOICE_AGAIN_MS = 5000;
function voiceListenAgain(name = '') {
  if (!config.voice.call.enabled || !voiceCall.public().running) return;
  voiceCall.waitFor(null, VOICE_AGAIN_MS, name);
  broadcast({ type: 'voiceCall', wait: true, again: true, name });
}
let voiceCallChain = Promise.resolve();
function onVoiceCall(m) { voiceCallChain = voiceCallChain.then(() => runVoiceCall(m)).catch(() => {}); } // 붙어 온 호출을 차례로
// 결과를 소리(듣는 중 · 됐음 · 못 함)와 OS 알림으로 — 다른 앱을 보고 있어도 알 수 있게
const VC_MSG = {
  ko: { notifyTest: '알림이 이렇게 떠요', backlogAdd: '백로그에 담았어요', backlogBlank: '담을 내용이 없어요', backlogEmpty: '백로그가 비어 있어요', backlogPick: '백로그 {n}개 · 번호를 말하면 바로 보내요', backlogNoItem: '백로그 {n}번이 없어요', backlogSent: '백로그 {n}번을 보냈어요', backlogFail: '백로그 {n}번을 보내지 못했어요. CLI 가 입력을 받을 수 없어요',
    wait: '듣고 있어요 · {say}', restart: '서버를 다시 켜요. 워커는 그대로예요', full: '크게 보기', unfull: '원래 크기로', rec: '녹음 시작 · 끝에 "{end}" 라고 말하면 전송', clear: '세션을 비웠어요 (/clear)', clearFail: '세션을 비우지 못했어요. CLI 가 입력을 받을 수 없어요', notarget: '열어 둔 워커가 없어요. 워커를 연 뒤 다시 불러 주세요', nomove: '이동할 워커를 못 알아들었어요. 번호로 말해 주세요', recFail: '녹음을 시작하지 못했어요', noscreen: '열린 화면이 없어 이동할 수 없어요' },
  en: { notifyTest: 'Notifications look like this', backlogAdd: 'Added to Backlog', backlogBlank: 'Nothing to add', backlogEmpty: 'Backlog is empty', backlogPick: '{n} in Backlog · say a number to send it', backlogNoItem: 'No Backlog item {n}', backlogSent: 'Sent Backlog item {n}', backlogFail: 'Could not send Backlog item {n}. The CLI cannot take input',
    wait: 'Listening · {say}', restart: 'Restarting the server. Workers keep running', full: 'Bigger', unfull: 'Normal size', rec: 'Recording · say "{end}" at the end to send', clear: 'Session cleared (/clear)', clearFail: 'Could not clear the session. The CLI cannot take input', notarget: 'No worker is open. Open one and call again', nomove: 'Could not tell which worker. Say its number', recFail: 'Could not start recording', noscreen: 'No open screen to move' },
};
let voiceFbLast = { text: '', at: 0 };
// 켤 때 시험 알림 — 탭을 보고 있어도 띄운다(OS 가 알림을 막아 두었는지 바로 보이게)
function voiceNotifyTest(force = false) {
  const c = config.voice.call;
  if (!force && !c.notify) return;
  notify(VC_MSG[c.lang === 'en' ? 'en' : 'ko'].notifyTest, '🎙 Claude 키우기');
}
function voiceFeedback(kind, key, vars = {}, w = null) {
  const c = config.voice.call, lang = c.lang === 'en' ? 'en' : 'ko';
  if (c.sound) playCue(kind);
  const pick = (ws) => (lang === 'en' ? ws.find((x) => /^[a-z]/i.test(x)) : ws.find((x) => /[가-힣]/.test(x))) || ws[0] || '';
  const v = { end: pick(config.voice.endWords || []), say: [pick(c.listen || []), ...(lang === 'en' ? ['bigger', 'smaller', 'clear session', 'restart server'] : ['크게', '작게', '세션 클리어', '서버 재시작'])].join(' / '), ...vars };
  const text = (VC_MSG[lang][key] || key).replace(/\{(\w+)\}/g, (_, k) => v[k] ?? '');
  const who = pick(String(c.name || '').split(',').map((x) => x.trim()).filter(Boolean)), body = `${w ? `${w.name} · ` : ''}${text}`;
  const open = [...sockets].filter((ws) => ws.readyState === 1), seen = open.filter((ws) => ws.active); // 클로드 키우기 탭을 보고 있으면 화면 안에 이미 보인다
  const watching = seen.length > 0, since = watching ? Math.round((Date.now() - Math.max(...seen.map((ws) => ws.activeAt || 0))) / 1000) : 0;
  console.log(`[voicecall] 결과(${kind}): ${body}${c.notify && watching ? ` (탭을 보고 있어 OS 알림 안 띄움: 연결 ${open.length}개 중 ${seen.length}개, ${since}초 전부터)` : ''}`);
  if (c.notify && !watching) notify(body, `🎙 ${who || 'Claude 키우기'}`);
}
// 백로그 창을 열고 번호를 기다린다(10초 — 목록을 읽어야 해 명령보다 길게)
const VOICE_BACKLOG_WAIT_MS = 10_000;
function voiceBacklog(w, name = '') {
  const n = (config.memos[w.name] || []).length;
  if (!n) { voiceFeedback('fail', 'backlogEmpty', {}, w); broadcast({ type: 'voiceCall', id: w.id, cmd: 'backlog', empty: true }); return voiceListenAgain(name); }
  voiceCall.waitFor('backlog', VOICE_BACKLOG_WAIT_MS, name);
  voiceFeedback('call', 'backlogPick', { n }, w);
  broadcast({ type: 'voiceCall', id: w.id, cmd: 'backlog', n, ms: VOICE_BACKLOG_WAIT_MS });
}
// 백로그 n번을 바로 보낸다 — 창의 ▶(memos op send)와 같다. 못 보내면 그대로 둔다
async function voiceBacklogPick(w, n, name = '') {
  const list = config.memos[w.name] || [], item = list[n - 1], keep = { keep: true, name };
  if (!item) { voiceFeedback('fail', 'backlogNoItem', { n }, w); return broadcast({ type: 'voiceCall', id: w.id, cmd: 'backlogSent', n, error: 'noitem', ...keep }); }
  const r = await sendNow(w, item.text);
  if (r.rejected) { voiceFeedback('fail', 'backlogFail', { n }, w); return broadcast({ type: 'voiceCall', id: w.id, cmd: 'backlogSent', n, error: r.rejected, ...keep }); }
  config.memos[w.name] = (config.memos[w.name] || []).filter((x) => x.id !== item.id);
  if (!config.memos[w.name].length) delete config.memos[w.name];
  saveConfig();
  voiceFeedback('ok', 'backlogSent', { n }, w);
  broadcast({ type: 'voiceCall', id: w.id, cmd: 'backlogSent', n, ...keep });
}
async function runVoiceCall(m) {
  if (m.waitEnd) return broadcast({ type: 'voiceCall', waitEnd: true });
  const keep = m.keep ? { keep: true, name: m.name } : {}; // 명령 뒤에도 듣기가 이어진다 — 화면은 '듣고 있어요' 를 닫지 않는다
  if (m.pick) { const w = voiceTarget(); if (!w) { voiceFeedback('fail', 'notarget'); return broadcast({ type: 'voiceCall', error: 'notarget', ...keep }); } return voiceBacklogPick(w, m.pick, m.name); }
  if (m.fail) { voiceFeedback('fail', 'nomove'); return broadcast({ type: 'voiceCall', fail: m.fail }); }
  // 서버 재시작 — 워커와 상관없이(번호 이동과 이어 말해도) 바로. 알림음이 끝날 틈을 두고 내려간다
  if (m.then === 'restart') {
    console.log(L('음성 호출로 서버 재시작', 'Server restart by voice call'));
    voiceFeedback('ok', 'restart');
    broadcast({ type: 'voiceCall', cmd: 'restart' });
    return restartSelf(800);
  }
  // 이름만 불렀다 — 받아쓰기는 켜지 않고, 듣고 있다는 표시만 하며 다음 말(명령 · 녹음 단어 · 번호)을 기다린다
  if (m.wait) { voiceFeedback('call', 'wait'); return broadcast({ type: 'voiceCall', wait: true, name: m.name }); }
  // 번호 이동은 화면이 카드 순서로 워커를 찾는다 — 이어진 동작(받아쓰기 · 크게 보기)도 화면이 그 워커에서 하고 결과를 알려 준다(op feedback)
  if (m.goto) {
    if (![...sockets].some((ws) => ws.readyState === 1)) return voiceFeedback('fail', 'noscreen');
    return broadcast({ type: 'voiceCall', goto: m.goto, then: m.then || null, name: m.name, ...keep });
  }
  const w = voiceTarget();
  if (!w) { voiceFeedback('fail', 'notarget'); return broadcast({ type: 'voiceCall', error: 'notarget', ...keep }); }
  if (m.then === 'clear') { // 세션 클리어 — 채팅에서 /clear 를 보낸 것과 같다
    const r = await sendNow(w, '/clear', { fromChat: true });
    voiceFeedback(r.rejected ? 'fail' : 'ok', r.rejected ? 'clearFail' : 'clear', {}, w);
    return broadcast({ type: 'voiceCall', id: w.id, cmd: 'clear', error: r.rejected || null, ...keep });
  }
  if (m.then === 'backlog') return voiceBacklog(w, m.name);
  if (m.then && m.then !== 'listen') { voiceFeedback('ok', m.then, {}, w); return broadcast({ type: 'voiceCall', id: w.id, cmd: m.then, ...keep }); }
  if (voiceBusy.has(w.id) || (await voiceRecording(w))) return;
  broadcast({ type: 'voiceCall', id: w.id, listen: true });
  voiceFromCall.set(w.id, m.name || '');
  const r = await voiceToggle(w);
  if (!r.rec) voiceFromCall.delete(w.id);
  voiceFeedback(r.rec ? 'ok' : 'fail', r.rec ? 'rec' : 'recFail', {}, w);
  broadcast({ type: 'voiceCall', id: w.id, rec: Boolean(r.rec), error: r.error || null });
}
async function waitVoice(w, want, ms) {
  for (const until = Date.now() + ms; Date.now() < until;) {
    await new Promise((r) => setTimeout(r, 200));
    if ((await voiceRecording(w)) === want) return true;
  }
  return false;
}
// CLI 가 가끔 받아 적은 글을 입력창에 넣기만 하고 전송하지 않는다 — 끝낸 뒤 같은 글이 입력창에 머물러 있으면 Enter 를 대신 누른다.
// 녹음은 입력창이 빈 상태에서만 시작하고 그동안 채팅 입력칸은 잠기므로, 끝낸 직후 입력창의 글은 받아 적은 글이다
const VOICE_SEND_WAIT_MS = 10_000, VOICE_STABLE_MS = 2500;
async function voiceEnsureSent(w) {
  const t0 = Date.now();
  let last = null, since = 0;
  for (const until = Date.now() + VOICE_SEND_WAIT_MS; Date.now() < until;) {
    await new Promise((r) => setTimeout(r, 300));
    if (!workers.has(w.id) || w.status === 'exited' || w.status === 'decision' || w.sentPrompt || (w.turnStartedAt || 0) >= t0) return;
    if (await voiceRecording(w)) return;
    const cli = await cliDraft(w);
    if (cli.state !== 'draft') { last = null; continue; }
    if (cli.text !== last) { last = cli.text; since = Date.now(); continue; }
    if (Date.now() - since < VOICE_STABLE_MS) continue;
    console.log(`[voice] ${w.id} ${w.name || ''} 받아 적은 글이 전송되지 않아 Enter 로 보냄: ${JSON.stringify(cli.text)}`);
    w.term.write('\r');
    return;
  }
}
async function voiceToggle(w) {
  if (voiceBusy.has(w.id)) return { error: 'busy' };
  voiceBusy.add(w.id);
  try {
    if (await voiceRecording(w)) { voiceStopAt.set(w.id, Date.now()); w.term.write(' '); voiceEnsureSent(w); return { rec: false }; }
    if (w.status === 'decision') return { error: 'blocked' };
    let cli = await cliDraft(w);
    if (cli.state === 'draft' || cli.covered) { console.log(`[voice] ${w.id} 시작 전 CLI 입력창 글 지움: ${JSON.stringify(cli.text)}`); cli = await clearCliDraft(w, cli); }
    if (cli.state !== 'empty') return { error: 'blocked' };
    w.term.write(' ');
    if (await waitVoice(w, true, 1200)) { voiceEndWatch(w); return { rec: true }; }
    if ((await cliDraft(w)).state === 'draft') w.term.write(CLEAR_KEYS); // /voice 가 꺼져 있어 빈칸으로 들어감
    w.term.write('/voice tap');
    await new Promise((r) => setTimeout(r, 300));
    w.term.write('\r');
    await new Promise((r) => setTimeout(r, 1200));
    w.term.write(' ');
    if (!(await waitVoice(w, true, 2000))) return { error: 'norec' };
    voiceEndWatch(w);
    return { rec: true };
  } finally { voiceBusy.delete(w.id); }
}
// ---------- /btw 곁질문 답 읽기 ----------
// 답은 대화 기록(jsonl)에 남지 않고 CLI 화면 위 창으로만 뜬다(실측 v2.1.317 — 창 아래 '↑/↓ to scroll · c to copy · f to fork · Esc to close').
// 화면 스냅숏을 1초마다 읽어 그 창의 글을 꺼내 w.btw 에 담는다 → 채팅 보기가 별도 창으로 띄운다. 창이 닫히면(또는 90초) 그만 본다.
// 화면에 보이는 만큼만 읽는다 — 창 안에서 스크롤해야 보이는 긴 답은 잘린다
const BTW_RE = /^\/btw(?:\s|$)/i;
const BTW_FOOT = /Esc to (?:close|dismiss)/i;
// v2.1.351 부터는 입력창 위 상자(╭─ … ─╮)로 뜨고 입력창도 그대로 보인다. 아래 안내가 보이면 친 글이 본 대화가 아니라 상자로 들어간다
const BTW_BOX_FOOT = /^\s*│.*\besc to (?:go back|stop)\b.*ctrl\+x/i;
const plain = (l) => l.replace(/[\x01\x02]/g, '');
// 옛 창(아래 'Esc to close' 줄)은 입력창을 가리고 뜨므로 그 줄이 입력창 가로선보다 아래에 있을 때만 본다.
// 클로드가 출력한 글에 같은 문구가 있으면(이 앱의 코드 · 로그) 창으로 잘못 보고 Esc 를 보내 작업을 중단시켰다
const btwFocused = (rows) => {
  let last = rows.length - 1;
  while (last >= 0 && !rows[last].trim()) last--;
  const t = rows.map(plain), rule = t.findLastIndex((l, i) => i <= last && /^\s*─{20,}/.test(l));
  for (let i = Math.max(0, last - 12); i <= last; i++) {
    if (BTW_BOX_FOOT.test(t[i])) return true;
    if (i > rule && BTW_FOOT.test(t[i]) && /copy|fork|scroll/i.test(t[i])) return true;
  }
  return false;
};
function btwBox(rows) {
  const t = rows.map(plain), end = t.findLastIndex((l) => /^\s*╰─{20,}/.test(l)), top = t.findLastIndex((l, i) => i < end && /^\s*╭─{20,}.*✕/.test(l));
  if (end < 0 || top < 0) return null;
  const rule = t.findLastIndex((l, i) => i > top && i < end && /^\s*│\s*─{20,}/.test(l));
  if (rule < 0 || !/ctrl\+x/i.test(t.slice(rule, end).join(' '))) return null;
  let from = t.findIndex((l, i) => i > top && i < rule && /^\s*│\s*❯/.test(l));
  while (from >= 0 && from < rule && !/^\s*│\s*│\s*$/.test(t[from])) from++; // 질문은 첫 빈 줄까지
  const body = rows.slice(from < 0 ? top + 1 : from + 1, rule).map((l) => l.replace(/^\s*│ ?/, '').replace(/\s*│\s*$/, ''));
  if (body.some((l) => /^\s*\S\s+\S+…\s*$/.test(plain(l))) && body.filter((l) => l.trim()).length === 1) return []; // '· Answering…'
  const at = body.findIndex((l) => l.trim());
  if (at >= 0) body[at] = body[at].replace('⏺', ' ');
  return body;
}
const BTW_WATCH_MS = 90_000;
async function screenRows(w) {
  const snap = await hostSnapshot(w.id);
  if (!snap?.data || !snap.cols) return null;
  const t = new HeadlessTerminal({ cols: snap.cols, rows: snap.rows, scrollback: 0, allowProposedApi: true });
  try {
    await new Promise((r) => t.write(snap.data, r));
    const b = t.buffer.active, rows = [];
    for (let i = b.baseY; i < b.length; i++) rows.push(styledLine(b.getLine(i)));
    return rows;
  } catch { return null; } finally { t.dispose(); }
}
// 화면 한 줄 → 글자 + 굵게 표시(\x01 … \x02). 화면엔 마크다운 기호(**)가 없고 칸마다 '굵게' 속성만 남는다 — 그대로 글자만 읽었더니
// BTW 답에 강조가 하나도 없어 밋밋했다. 줄 끝에서 닫는다(다음 줄로 이어져도 줄마다 다시 연다)
const BOLD_ON = '\x01', BOLD_OFF = '\x02';
function styledLine(line) {
  if (!line) return '';
  let out = '', bold = false;
  for (let x = 0; x < line.length; x++) {
    const c = line.getCell(x);
    if (!c || c.getWidth() === 0) continue; // 전각 글자의 뒤 칸
    const ch = c.getChars() || ' ', on = Boolean(c.isBold()) && ch.trim() !== '';
    if (on !== bold && (on || ch.trim())) { out += on ? BOLD_ON : BOLD_OFF; bold = on; }
    out += ch;
  }
  if (bold) out = out.replace(/(\s*)$/, `${BOLD_OFF}$1`);
  return out.replace(/\s+$/, '');
}
// 창 글: 맨 아래 'Esc to close' 줄 위로, 질문 줄('/btw …')까지. 질문 줄을 못 찾으면 위로 가로선(─)까지
function btwPanel(rows, q) {
  const box = btwBox(rows);
  if (box) return btwText(box);
  const foot = rows.findLastIndex((l) => BTW_FOOT.test(l));
  if (foot < 0) return null;
  const key = q.replace(BTW_RE, '').trim().slice(0, 16);
  let top = -1;
  for (let i = foot - 1; i >= 0; i--) {
    if ((key && rows[i].replace(/[\x01\x02]/g, '').includes(key)) || /\/btw\b/.test(rows[i])) { top = i; break; }
    if (/^\s*─{20,}/.test(rows[i])) { top = i; break; }
  }
  // 질문이 길면 질문 줄이 여러 줄로 꺾인다 — 질문 뒤 첫 빈 줄(4줄 안)까지는 질문으로 보고 건너뛴다
  if (top >= 0) for (let i = top + 1; i < Math.min(foot, top + 5); i++) if (!rows[i].trim()) { top = i; break; }
  return btwText(rows.slice(top + 1, foot));
}
function btwText(lines) {
  const body = lines.map((l) => l.replace(/\s+$/, ''));
  while (body.length && !body[0].trim()) body.shift();
  while (body.length && !body.at(-1).trim()) body.pop();
  const pad = Math.min(99, ...body.filter((l) => l.trim()).map((l) => l.match(/^ */)[0].length)); // 창 안쪽 들여쓰기 걷기
  return unwrapLines(body.map((l) => l.slice(Math.min(pad, l.match(/^ */)[0].length)))).join('\n');
}
// 화면 글은 CLI 폭에서 꺾여 있다 — 폭 끝까지 찬 줄만 다음 줄과 잇고(문단 · 목록 항목 이어짐), 원래 줄바꿈(짧은 줄 뒤 · 새 항목 '- ' · '1.' · 'a.' ·
// 제목 · 빈 줄)은 그대로 둔다. 채팅에선 이 줄 구조 그대로 보여 준다(마크다운으로 그렸더니 'a.' 'b.' 처럼 목록 문법이 아닌 항목이 윗줄에 붙었다).
// 폭은 화면 칸(한글 · 전각 2칸)으로 세고, 이 답에서 가장 긴 줄 - 14칸 이상이면 꽉 찬 것으로 본다
const cellWidth = (s) => {
  let n = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0);
    if (c < 0x20) continue; // 굵게 표시(BOLD_ON · BOLD_OFF)는 칸을 차지하지 않는다
    n += (c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff)
      || (c >= 0xfe30 && c <= 0xfe4f) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6) || (c >= 0x1f300 && c <= 0x1faff) ? 2 : 1;
  }
  return n;
};
const ITEM_START = /^\s*(?:[-*•·]\s|\d+[.)]\s|[a-zA-Z][.)]\s|#{1,6}\s|>\s|\||```)/;
// CLI 가 그린 표(┌─┬─┐ · │ 칸 │ · ├─┼─┤ · └─┴─┘)의 줄 — 잇지 않는다. 표 줄끼리 · 표 다음 줄을 공백으로 이었더니 표 전체가 한 덩어리로 뭉개졌다.
// 표 폭은 '꽉 찬 줄' 기준에서도 뺀다(표가 가장 넓으면 문단 줄이 꽉 찬 것으로 안 보여 이어지지 않았다)
const BOX_LINE = /^\s*[│┌├└╭╰]/;
function unwrapLines(lines) {
  const full = Math.max(0, ...lines.filter((l) => !BOX_LINE.test(l)).map(cellWidth)) - 14;
  const out = [];
  let lastW = 0; // 마지막으로 붙인 원래 줄의 폭 — 이어 붙인 줄 전체 길이로 재면 문단 끝 짧은 줄도 꽉 찬 것으로 보인다
  for (const l of lines) {
    const prev = out.at(-1);
    if (prev != null && prev.trim() && l.trim() && !ITEM_START.test(l) && !BOX_LINE.test(l) && !BOX_LINE.test(prev) && lastW >= full) out[out.length - 1] = `${prev.replace(/\s+$/, '')} ${l.trim()}`;
    else out.push(l);
    lastW = cellWidth(l);
  }
  return out;
}
// 답 창 닫기 — 화면에 창이 실제로 있을 때만 Esc(없을 때 Esc 는 클로드 작업 중단이 된다). 닫았으면 true
// 지켜보는 중(w.btw.open)이 아니어도 본다 — 답 창 읽기는 90초면 그만두는데 창은 CLI 에 남아 입력줄을 가려, 그 뒤 채팅 보내기가
// 'CLI 가 입력 대기 화면이 아님'으로 거절됐다. 화면 맨 아래쪽에 'Esc to close' 줄이 있으면 닫는다
async function closeBtw(w) {
  if (w.status === 'exited') return false;
  let rows = await screenRows(w), closed = false;
  if (w.btw?.open) { w.btw.open = false; emitState(); }
  // 답하는 중이면 첫 Esc 는 답만 멈추고 창은 남는다 — 닫힌 것을 볼 때까지
  for (let i = 0; i < 3 && rows && btwFocused(rows); i++) {
    w.term.write('\x1b');
    await new Promise((r) => setTimeout(r, 300));
    closed = true;
    rows = await screenRows(w);
  }
  return closed;
}
function watchBtw(w, q) {
  const at = Date.now();
  w.btw = { q: q.replace(BTW_RE, '').trim(), at, text: '', open: true };
  let seen = false;
  const tick = async () => {
    if (!workers.has(w.id) || w.btw?.at !== at) return;
    const rows = await screenRows(w);
    // 화면 읽는 사이 다음 곁질문이 왔으면(closeBtw 가 이 창을 닫고 w.btw 를 새로 만듦) 손대지 않는다 — 닫힌 화면을 보고
    // 새 질문의 w.btw.open 을 false 로 덮어써, 채팅의 BTW 창이 닫힘으로 보이고 답이 그려지는 동안 'CLI 가 입력을 기다려요'가 떴다(실측 W20)
    if (w.btw?.at !== at) return;
    const text = rows ? btwPanel(rows, q) : null;
    if (text != null) {
      seen = true;
      if (text !== w.btw.text) { w.btw.text = text; emitState(); }
    } else if (seen || Date.now() - at > 15_000) { // 창이 닫혔다(사용자가 Esc) · 15초 안에 안 떴다
      w.btw.open = false; emitState(); return;
    }
    if (Date.now() - at < BTW_WATCH_MS) setTimeout(tick, 1000);
    else { w.btw.open = false; emitState(); }
  };
  setTimeout(tick, 1200);
}
// 들고 있던 바로 전송 글을 CLI 에 넣는다 — 도구 하나가 끝날 때(PostToolUse). 입력창에 쓰던 글이 있으면 섞이지 않게 다음 틈까지 둔다.
// 여러 개면 말풍선 하나씩 맞춰 지워지게 따로따로 — 앞 글의 Enter 가 나간 뒤에 다음 글을 붙인다. 400ms 고정 간격이던 때는
// 그림 든 글의 Enter(800~2000ms 뒤)보다 다음 붙여 넣기가 먼저 가 두 글이 한 입력창에 섞였다
const nowBusy = new Set();
const nowLeft = new Map(); // 워커 id → 넣었지만 아직 입력창에서 빠졌는지 확인 못 한 바로 전송 글들
async function flushNow(w) {
  if (!w.nowQ?.length || w.status !== 'working' || nowBusy.has(w.id)) return;
  nowBusy.add(w.id);
  let list = null;
  try {
    let cli = await cliDraft(w);
    if ((cli.state === 'draft' || cli.covered) && w.nowQ.some((t) => isChatText(w, t))) cli = await clearCliDraft(w, cli);
    if (cli.state !== 'empty' || w.status !== 'working' || !w.nowQ.length) return;
    list = w.nowQ.splice(0);
    for (const t of list) unmarkChatText(w, t);
    nowLeft.set(w.id, list);
    emitState();
    for (const text of list) {
      if (!workers.has(w.id) || w.status === 'exited') return;
      const enter = pasteInput(w, text);
      pushLog(w, 'assign', text);
      emitState();
      await new Promise((r) => setTimeout(r, enter + 280));
    }
  } finally { nowBusy.delete(w.id); }
  if (list) setTimeout(() => confirmNowPaste(w, list), 1200);
}
// Claude Code 는 4줄 이상 붙여 넣은 글을 입력창에 '[Pasted text #N +M lines]' 로 접어 보인다(M = 줄바꿈 수, 실측 v2.1.328).
// cliDraft 는 빈칸을 빼고 읽어 '[Pastedtext#N+Mlines]' 로 온다. 원래 글이 화면에 없어 앞 20자 비교로는 못 알아보고
// '안 들어감'으로 대기열에 되돌려, 입력창의 글과 사본이 따로 나가 같은 글이 두 번 들어갔다(실측 11-22 W9)
const PASTE_FOLD_RE = /\[Pasted ?text ?#\d+(?: ?\+(\d+) ?lines?)?\]/gi;
function pasteFolded(sent, cliText) {
  const folds = [...String(cliText || '').matchAll(PASTE_FOLD_RE)];
  // 접힌 표시 말고 다른 글(사람이 쓴 글 등)도 있으면 아니다
  if (!folds.length || restoreNorm(String(cliText).replace(PASTE_FOLD_RE, ''))) return false;
  const nl = (String(sent).match(/\n/g) || []).length;
  // Claude Code 는 접힌 줄 수에서 그림 경로 줄 · 빈 줄을 빼고 센다 — 보낸 글 줄바꿈보다 적을 수 있다(실측 12-04 W357: 줄바꿈 31 · 표시 +26)
  return folds.some((m) => m[1] == null || Number(m[1]) <= nl + 1);
}
// 보낸 글(그림 경로 · [Image #N] 은 빼고)이 입력창 글에 그대로 들어 있는가
function draftHas(sent, cliText) {
  if (pasteFolded(sent, cliText)) return true;
  const s = restoreNorm(sent), c = restoreNorm(cliText);
  return s ? c.includes(s.slice(0, 20)) : /\[Image ?#\d+\]/.test(cliText) && !c; // 그림만 보낸 지시 — 입력창에 [Image #N] 만 남음
}
// 넣은 글이 입력창에 그대로 남아 있으면(Enter 가 먹히지 않음 — 실측: 도구가 막 끝난 순간 붙여 넣은 글이 대기열에 안 들어가고 사라졌다)
// Enter 를 다시. 입력창이 비었으면 Claude Code 가 받아 간 것.
// 한 번만 보던 때는 그 Enter 마저 놓치면(또는 글이 그림 경로로 끝나 뒤 20자 비교가 빗나가면) 턴이 끝난 뒤에도 글이 입력창에 남아
// 일이 멈춘 것처럼 보였다 → 2초 간격으로 몇 번 더 보고, 그사이 턴이 끝났으면(입력 대기) 새 지시로 보낸다
const NOW_CONFIRM_TRIES = 5, NOW_CONFIRM_GAP_MS = 2000;
async function confirmNowPaste(w, list, tries = 0) {
  if (nowLeft.get(w.id) !== list) return; // 다음 묶음이 들어왔다 — 그쪽이 본다
  if (!workers.has(w.id) || w.status === 'exited') { nowLeft.delete(w.id); return; }
  const cli = await cliDraft(w);
  if (nowLeft.get(w.id) !== list) return;
  const left = cli.state === 'draft' ? list.find((t) => draftHas(t, cli.text)) : null;
  if (!left) { if (cli.state !== 'blocked') nowLeft.delete(w.id); else if (tries < NOW_CONFIRM_TRIES) setTimeout(() => confirmNowPaste(w, list, tries + 1), NOW_CONFIRM_GAP_MS); return; }
  if (isIdle(w)) { nowLeft.delete(w.id); submitLeft(w, left); return; }
  if (w.status === 'working') {
    w.term.write('\r');
    pushLog(w, 'status', '작업 사이에 전달 — 입력창에 남아 Enter 다시 보냄');
    emitState();
  }
  // 결정 대기(선택창) 중이면 누르지 않고 기다린다. 다 써도 남아 있으면 턴이 끝날 때(Stop) 한 번 더 본다(nowLeft 유지)
  if (tries < NOW_CONFIRM_TRIES) setTimeout(() => confirmNowPaste(w, list, tries + 1), NOW_CONFIRM_GAP_MS);
}
// 턴이 끝났다 — 작업 중에 넣은 글이 아직 입력창에 남아 있으면 새 지시로 보낸다
function checkNowLeft(w) {
  const list = nowLeft.get(w.id);
  if (list) setTimeout(() => confirmNowPaste(w, list, NOW_CONFIRM_TRIES), 600);
}
// 입력창에 남은 지시를 Enter 로 보낸다 — sendPrompt 와 같이 투입 확인을 건다(이미 붙여 넣은 글이라 Enter 재시도는 끝난 것으로 둔다)
function submitLeft(w, text) {
  cancelDispatch(w);
  w.term.write('\r');
  w.status = 'working';
  w.turnStartedAt = Date.now();
  w.sentPrompt = { text, at: w.turnStartedAt, enterRetried: true, resubmitted: true };
  pushLog(w, 'notice', '작업 사이에 전달한 글이 턴이 끝난 뒤에도 CLI 입력창에 남아 Enter 로 보냈습니다');
  emitState();
  clearTimeout(confirmTimers.get(w.id));
  confirmTimers.set(w.id, setTimeout(() => confirmPrompt(w, w.turnStartedAt), PROMPT_CONFIRM_MS));
}
// 턴이 끝났는데(또는 중단) 아직 못 넣은 바로 전송 글 → 대기열 맨 앞으로. 자동 투입을 끈 역할이어도 '바로' 보낸 글이라 첫 건은 보낸다
function nowToQueue(w, send) {
  if (!w.nowQ?.length) return false;
  w.queue.unshift(...w.nowQ.splice(0));
  if (send && manualQueue(w)) setTimeout(() => dispatchQueued(w, true), DISPATCH_GRACE_MS);
  return true;
}
// ---------- 시작 중 터미널 가림 ----------
// 시작 중(SessionStart 전)엔 화면이 터미널 입력을 막아 둔다(app.js term-boot). 다만 처음 여는 폴더의 신뢰 확인처럼 터미널에서
// 골라야 넘어가는 화면이 이때 뜬다 → 화면에 무언가 떴는데 입력창이 아니면(blocked) 가림을 걷는다(w.bootOpen).
// 입력창이 떴는데 SessionStart 가 안 오거나(훅 실패) 오래 걸리면 영영 막히지 않게 입력창 5초 · 시작 30초가 지나도 걷는다
const BOOT_OPEN_INPUT_MS = 5000, BOOT_OPEN_MAX_MS = 30000;
let bootScan = false;
setInterval(async () => {
  if (bootScan) return;
  bootScan = true;
  try {
    for (const w of workers.values()) {
      if (w.status !== 'starting') { if (w.bootOpen) { delete w.bootOpen; delete w.bootInputAt; } continue; }
      if (w.bootOpen) continue;
      let open = Date.now() - w.startedAt > BOOT_OPEN_MAX_MS;
      if (!open) {
        const cli = await cliDraft(w);
        if (cli.state === 'blocked') { open = Boolean(cli.shown); w.bootInputAt = 0; }
        else { w.bootInputAt ||= Date.now(); open = Date.now() - w.bootInputAt > BOOT_OPEN_INPUT_MS; }
      }
      if (open && w.status === 'starting') { w.bootOpen = true; emitState(); }
    }
  } finally { bootScan = false; }
}, 1000);

// ---------- 턴이 끝난 뒤 대기열 잇기 ----------
// 대기열은 사람이 안 보는 사이 넘어가기 쉽다. 그래서
//   1) 바로 넣지 않고 DISPATCH_GRACE_MS 동안 기다린다(w.dispatchAt — 화면에 남은 초). 그사이 자동 투입을 끄면 보내지 않는다
//   2) 역할마다 자동 투입을 끌 수 있다(config.manualQueue) — 그때는 ▶ 를 눌러야 한 건씩 나간다
// 그 밖에는 멈추지 않는다 — 예전엔 응답이 질문으로 끝날 때·투입 실패·지난 워커에서 넘어온 대기열을 멈춰 두고(queueHeld)
// ▶ 재개를 기다렸는데, 멈추는 일이 잦아 모두 뺐다. 턴이 끝나면(중단 포함) 늘 이어서 투입한다
const DISPATCH_GRACE_MS = 3000;
const dispatchTimers = new Map(); // 워커 id → setTimeout (draftTimers 와 같은 이유로 워커 밖에 둔다)
const manualQueue = () => false; // Tasks(대기열 직접 쓰기 · 자동 투입 끄기)를 없앴다 — 남은 대기열(턴 사이에 못 넣은 바로 전송 글 · 예약 실행)은 늘 이어서 투입
function afterTurn(w) {
  if (!w.queue.length) return;
  scheduleDispatch(w);
}
function scheduleDispatch(w) {
  cancelDispatch(w);
  if (!w.queue.length || manualQueue(w)) return;
  w.dispatchAt = Date.now() + DISPATCH_GRACE_MS;
  dispatchTimers.set(w.id, setTimeout(() => {
    dispatchTimers.delete(w.id);
    w.dispatchAt = 0;
    emitState();
    dispatchQueued(w);
  }, DISPATCH_GRACE_MS));
  emitState();
}
function cancelDispatch(w) {
  clearTimeout(dispatchTimers.get(w.id));
  dispatchTimers.delete(w.id);
  if (w.dispatchAt) { w.dispatchAt = 0; emitState(); }
}
// 큐 맨 앞 지시를 투입 — 턴이 끝났을 때. 입력창에 쓰던 글이 있거나 입력창이 아닌 화면이면 기다린다.
// force: ▶ 1번 보내기 — 자동 투입을 끈 역할도 한 건 보낸다
async function dispatchQueued(w, force = false) {
  if (!w.queue.length || !isIdle(w) || (!force && manualQueue(w))) return;
  let cli = await cliDraft(w);
  if ((cli.state === 'draft' || cli.covered) && isIdle(w) && isChatText(w, w.queue[0])) {
    if (resubmitLeft(w, cli)) return; // 그 턴이 끝나면(Stop) 큐가 이어진다
    cli = await clearCliDraft(w, cli);
  }
  if (cli.state !== 'empty') { logDraft(w, cli, 'hold'); holdForDraft(w, cli.state, seenNote(cli)); emitState(); return cli.state; } // 'draft' | 'blocked' — 기다리는 이유
  if (!w.queue.length || !isIdle(w)) return;
  unmarkChatText(w, w.queue[0]);
  sendPrompt(w, w.queue.shift());
}
// 입력창이 빌 때까지 1.5초마다 다시 본다. 사람이 그 글을 보내 턴이 시작되면 그만 — 그 턴이 끝날 때(Stop) 큐가 이어진다.
// 타이머는 워커 객체 밖에 둔다 — 워커는 화면 상태·workers.json 으로 JSON 직렬화된다(Timeout 은 순환 참조라 서버가 죽었다)
const draftTimers = new Map(); // 워커 id → setInterval
function holdForDraft(w, state, note = '') {
  if (draftTimers.has(w.id)) return;
  pushLog(w, 'notice', state === 'blocked'
    ? 'CLI 가 입력 대기 화면이 아니어서(/resume 같은 선택창, ! 셸 모드 등) 업무 지시를 대기열에 두었습니다 — 입력창으로 돌아오면 이어서 투입'
    : 'CLI 입력창에 쓰던 글이 있어 업무 지시를 대기열에 두었습니다 — 그 글을 보내거나 지우면 이어서 투입' + note);
  const stop = () => { clearInterval(draftTimers.get(w.id)); draftTimers.delete(w.id); };
  let busy = false; // 화면 읽기가 주기보다 오래 걸려도 두 번 투입하지 않게
  draftTimers.set(w.id, setInterval(async () => {
    if (busy) return;
    if (!workers.has(w.id) || !w.queue.length || !isIdle(w)) { stop(); return; }
    busy = true;
    const cli = await cliDraft(w);
    busy = false;
    if (cli.state !== 'empty' || !draftTimers.has(w.id)) return;
    stop();
    if (w.queue.length && isIdle(w)) { unmarkChatText(w, w.queue[0]); sendPrompt(w, w.queue.shift()); }
  }, 1500));
}
// 호스트 원본 화면에서 Claude 입력창(❯ 줄, 위아래 가로선 사이)을 찾아 상태를 본다.
//   empty   — 입력창이 비어 있음(바로 투입해도 됨). 화면을 못 읽으면(호스트 끊김 등) 예전처럼 empty 로 본다
//   draft   — 사람이 쓰던 글이 있음(text)
//   blocked — 화면 맨 아래에 ❯ 입력창이 없음: /resume·/model 같은 선택창, ! 셸 모드 등
// 비어 있을 때 보이는 안내 문구(Try "…")는 흐린 색이라 빼고, 기본 글자색 칸만 센다
// 서버 내부 확인(입력창·/btw 화면)은 보이는 화면만 쓰므로 기록(scrollback) 없이 직렬화해 받는다 — 1~4초마다 도는 폴링이라
// 기록 1만 줄을 매번 직렬화·재해석하던 비용이 컸다(실측: 워커 화면 77~258KB · 15~39ms → 4.7~9.5KB · 1~7ms, 읽은 화면은 동일).
// 옛 호스트(버전 3)는 이 값을 무시하고 전체를 보낸다 — 결과는 같다
function hostSnapshot(id, ms = 1500) {
  return new Promise((resolve) => {
    if (host?.readyState !== 1) return resolve(null);
    const req = ++snapSeq;
    const timer = setTimeout(() => { snapWaiters.delete(req); resolve(null); }, ms);
    snapWaiters.set(req, (msg) => { clearTimeout(timer); resolve(msg); });
    hostSend({ op: 'snapshot', id, req, scrollback: 0 });
  });
}
const screens = createScreens({ snapshot: hostSnapshot, file: path.join(DATA_DIR, 'cli-screens.json'), version: () => updates.public()?.claude?.current,
  // 슬래시 명령이 띄운 창이 닫혔으면 투입 확인 시간을 다 기다리지 않고 끝낸다 — 그동안 보낸 글이 대기에 묶인다
  onClosed: (w, sent) => { if (sent.text?.trim().startsWith('/')) confirmPrompt(w, sent.at); } });
// 입력창 아래에는 상태 줄 몇 줄(권한 모드, statusLine)만 온다. 그보다 위에 있는 가로선 쌍은 지난 화면의 흔적으로 본다
// 입력창 가로선: 선으로 시작하거나, 세션 이름이 길어 위쪽 선이 "긴 이름… ─" 처럼 끝에만 남은 줄(app.js BOX_RULE 와 같은 규칙)
const BOX_RULE = /^\s*─{20,}|─\s*$/;
const BELOW_BOX_MAX = 8;
const STATUS_SCAN = 15; // 입력창 위로 진행 줄을 찾는 줄 수
// 입력창(가로선 top ~ bottom)의 글. text: 빈칸 없이 · raw: 빈칸과 줄바꿈을 살린 글(기록용)
function readBox(rows, top, bottom, at) {
  let text = '', typed = '', raw = '';
  for (let i = top + 1; i < bottom; i++) {
    const line = rows[i];
    raw += `${line.translateToString(true).slice(i === top + 1 ? at + 1 : 0).trim()}\n`;
    for (let x = i === top + 1 ? at + 1 : 0; x < line.length; x++) {
      const c = line.getCell(x);
      if (!c?.getChars().trim() || c.isDim()) continue;
      typed += c.getChars();
      if (c.isFgDefault()) text += c.getChars();
    }
  }
  // 아는 슬래시 명령은 이름만 색이 달라 기본 글자색으로는 안 잡힌다
  return { text: typed.startsWith('/') ? typed : text, raw: raw.trim() };
}
// 글은 있는데 평소 입력창 모양이 아닌 화면이면 그 글: / · @ 목록이 입력창 아래에 펼쳐졌거나, 글이 길어 입력창 윗선이 화면 밖으로 나감
function coveredDraft(rows, rule, below, last) {
  const str = (i) => rows[i].translateToString(true);
  if (below) {
    const at = str(below[0] + 1).search(/[❯›>]/);
    if (at < 0 || str(below[0] + 1).slice(0, at).trim()) return null;
    const { text, raw } = readBox(rows, below[0], below[1], at);
    return /[/@]/.test(text) ? { text, raw } : null;
  }
  if (rule.length !== 1 || last - rule[0] > BELOW_BOX_MAX || !/^\s*─{20,}\s*$/.test(str(rule[0]))) return null;
  const lines = rows.slice(0, rule[0]).map((l) => l.translateToString(true));
  return lines.some((l) => l) && lines.every((l) => !l || l.startsWith('  ')) ? { text: lines.join('').replace(/\s+/g, ''), raw: lines.map((l) => l.trim()).join('\n').trim() } : null;
}
async function cliDraft(w) {
  const snap = await hostSnapshot(w.id);
  if (!snap?.data || !snap.cols) return { state: 'empty', text: '' };
  const t = new HeadlessTerminal({ cols: snap.cols, rows: snap.rows, scrollback: 0, allowProposedApi: true });
  try {
    await new Promise((r) => t.write(snap.data, r));
    const b = t.buffer.active, rows = [];
    for (let i = b.baseY; i < b.length; i++) rows.push(b.getLine(i));
    let last = rows.length - 1;
    while (last >= 0 && !rows[last].translateToString(true).trim()) last--;
    if (btwFocused(rows.map((l) => l.translateToString(true)))) return { state: 'blocked', text: '', shown: true }; // 친 글이 곁질문 창으로 들어간다
    // 세션에 이름이 있으면 위쪽 선 끝에 이름이 붙는다("────── 메인 ─") — 선으로 시작하기만 하면 가로선으로 본다
    const rule = rows.map((l, i) => (BOX_RULE.test(l.translateToString(true)) ? i : -1)).filter((i) => i >= 0);
    let below = null; // 아래에 다른 줄이 많은 가로선 쌍
    for (let k = rule.length - 1; k > 0; k--) {
      const top = rule[k - 1], bottom = rule[k];
      if (bottom - top < 2) continue;
      if (last - bottom > BELOW_BOX_MAX) { below = [top, bottom]; break; }
      const first = rows[top + 1].translateToString(true);
      // 프롬프트는 ❯ — 유니코드 미지원으로 판단된 환경의 Claude 는 > (위 spawnWorker 의 TERM 이전에 띄운 워커). › 는 app.js PROMPT_RE 와 맞춤
      const at = first.search(/[❯›>]/);
      // 입력창 자리인데 프롬프트가 아니면(! 셸 모드 등) 지시를 넣으면 안 되는 상태
      if (at < 0 || first.slice(0, at).trim()) return { state: 'blocked', text: first.trim(), shown: true };
      const { text, raw } = readBox(rows, top, bottom, at);
      // 턴이 돌고 있다는 표시: 입력창 아래 상태줄의 'esc to interrupt'(옛 버전), 또는 입력창 위 진행 줄("✢ Garnishing… (1m 16s · ↓ 6k tokens)").
      // 끝나면 둘 다 사라지고 "✻ Baked for 6s · done …" 이 남는다(실측 v2.1.288·v2.1.296). 진행 줄과 입력창 사이에 할 일 목록 등이
      // 끼면 바로 위 두 줄 안에 없어서, 턴 도중에 '작업 표시 없음'으로 잘못 보고 입력 대기로 바꿔 다음 지시를 끼워 넣었다 →
      // 위로 STATUS_SCAN 줄까지 본다. 도구 출력(⎿)·응답(⏺)·접힌 줄(… +N lines)은 진행 줄이 아니다
      const line = (i) => (i >= 0 && i < rows.length ? rows[i].translateToString(true) : '');
      let busy = false;
      for (let i = bottom + 1; i <= last; i++) if (/esc to interrupt/i.test(line(i))) busy = true;
      for (let i = top - 1; i >= Math.max(0, top - STATUS_SCAN); i--) if (/^\s*[^\s⎿⏺…│|]\s+[^\s…].*…/.test(line(i))) busy = true;
      return { state: text ? 'draft' : 'empty', text, raw, busy };
    }
    return { state: 'blocked', text: '', shown: last >= 0, covered: coveredDraft(rows, rule, below, last) }; // shown: 화면에 뭔가 있음(시작 중 선택창 판단용)
  } catch { return { state: 'empty', text: '' }; } finally { t.dispose(); }
}

// ---------- '작업 중'에 갇힌 워커 바로잡기 ----------
// 응답이 오기 전에 Esc 로 취소하면 Claude Code 는 그 요청을 대화에서 지우고 글을 입력창에 되돌린다 — Stop 훅도,
// 트랜스크립트의 중단 기록도 남지 않아 '작업 중'에서 영영 안 풀리고 대기열도 멈췄다(실측 v2.1.288).
// 작업 중인데 화면에 턴 표시가 연달아 없고 기록도 조용하면 입력 대기로 바로잡고 대기열을 잇는다.
// 되돌아온 글이 입력창에 남아 있으면 dispatchQueued 가 그 글이 빌 때까지 기다리므로 섞이지 않는다
const STUCK_CHECK_MS = 4000, STUCK_QUIET_MS = 10_000, STUCK_MISSES = 2;
const stuckMisses = new Map(); // 워커 id → 연속으로 턴 표시가 없던 횟수
let stuckBusy = false;
setInterval(async () => {
  if (stuckBusy) return;
  stuckBusy = true;
  try {
    for (const w of workers.values()) {
      if (w.status !== 'working' || w.sentPrompt) { stuckMisses.delete(w.id); continue; }
      const quietSince = Math.max(w.turnStartedAt || 0, w.updatedAt || 0, w.tx?.lastTs || 0);
      if (Date.now() - quietSince < STUCK_QUIET_MS) { stuckMisses.delete(w.id); continue; }
      const cli = await cliDraft(w);
      if (w.status !== 'working') continue;
      // 화면을 못 읽었거나(busy 없음) 입력창이 아닌 화면(선택창 등)이면 판단하지 않는다
      if (cli.busy !== false) { stuckMisses.delete(w.id); continue; }
      const n = (stuckMisses.get(w.id) || 0) + 1;
      stuckMisses.set(w.id, n);
      if (n < STUCK_MISSES) continue;
      stuckMisses.delete(w.id);
      w.currentTool = null;
      setStatus(w, 'idle', '작업 표시가 없어 입력 대기로 바로잡음 (응답 전에 취소된 것으로 보임)');
      if (w.queue.length) setTimeout(() => dispatchQueued(w), 400);
    }
  } finally { stuckBusy = false; }
}, STUCK_CHECK_MS);

// 투입 확인: 보낸 뒤 이 시간 안에 UserPromptSubmit 훅도, 트랜스크립트 새 기록도 없으면 들어가지 않은 것으로 본다
const PROMPT_CONFIRM_MS = 8000;
const RETRYABLE_STOP = new Set(['overloaded', 'server_error', 'unknown', 'max_output_tokens']); // StopFailure 뒤 대기열을 이어도 되는 오류
const retryText = new Map(); // 워커 id → 마지막으로 투입에 실패해 다시 보낸 지시 (confirmPrompt)
const confirmTimers = new Map(); // 워커 id → setTimeout (draftTimers 와 같은 이유로 워커 밖에 둔다)
// bracketed paste 로 넣어야 여러 줄 지시가 줄마다 전송되지 않는다.
// 끝이 \ 이면 Claude Code 가 뒤따르는 Enter 를 줄바꿈으로 바꿔 전송되지 않고 입력창에 남았다 — 공백을 하나 붙여 막는다
// 그림 경로가 있으면 Claude Code 가 붙여 넣은 경로를 [Image #N] 으로 바꾸는 동안(파일을 읽어 첨부 — 비동기) 들어온 Enter 를 놓쳐
// 지시가 입력창에 남았다(실측 10-30 14:49 W103: 그림 1장 + 글 → '[Image #5]문서 미리보기도…' 가 입력창에 그대로). 그림 수만큼 늦게 누른다
const IMG_PATH_RE = /(?:[A-Za-z]:[\\/]|\/)[^\s"'<>|]*?\.(?:png|jpe?g|gif|webp|bmp)/gi;
function pasteInput(w, text) {
  w.term.write(`\x1b[200~${text}${/\\$/.test(text) ? ' ' : ''}\x1b[201~`);
  const imgs = (text.match(IMG_PATH_RE) || []).length;
  if (imgs) noteSentImages(w, text);
  const enter = imgs ? Math.min(2000, 500 + imgs * 300) : 120;
  setTimeout(() => w.term.write('\r'), enter);
  return enter; // Enter 까지 걸리는 ms — 다음 붙여 넣기는 그 뒤에(flushNow)
}
function sendPrompt(w, text) {
  pasteInput(w, text);
  // UserPromptSubmit 훅이 오기 전에 다음 지시가 들어오면 바로 투입돼 버리므로 선제적으로 작업 중 처리
  w.status = 'working';
  w.turnStartedAt = Date.now();
  w.sentPrompt = { text, at: w.turnStartedAt }; // UserPromptSubmit 이 오면 지운다
  pushLog(w, 'assign', text);
  emitState();
  clearTimeout(confirmTimers.get(w.id));
  confirmTimers.set(w.id, setTimeout(() => confirmPrompt(w, w.turnStartedAt), PROMPT_CONFIRM_MS));
}
// 들어가지 않았으면(훅이 안 옴) '작업 중'에 영영 갇히고 뒤 대기열도 멈춘다 → 상태를 되돌리고 대기열 맨 앞에 되돌려 이어서 투입한다.
// 훅만 놓치고 실제로 들어갔다면 두 번 갈 수 있지만, 트랜스크립트가 움직였으면 들어간 것으로 보므로(아래) 드물다
async function confirmPrompt(w, at) {
  const sent = w.sentPrompt;
  if (!workers.has(w.id) || !sent || sent.at !== at) return;
  clearTimeout(confirmTimers.get(w.id));
  confirmTimers.delete(w.id);
  if (w.status !== 'working') { w.sentPrompt = null; return; } // 다른 훅(권한 요청·Stop 등)이 왔다 = 들어갔다
  if (w.tx) { try { readProfile(w.tx); } catch {} }
  if (w.tx && w.tx.lastTs >= at) { w.sentPrompt = null; return; } // 트랜스크립트가 움직였다 = 들어갔다
  const cli = await cliDraft(w);
  if (w.sentPrompt !== sent || w.status !== 'working') return;
  w.sentPrompt = null;
  // 슬래시 명령(/model · /cost · /resume …)은 Claude 에게 가는 글이 아니라 UserPromptSubmit 이 오지 않는다 — 선택창을 띄우거나 결과만
  // 찍고 끝난다. 실패로 보고 다시 보내 선택창이 두 번 뜨고 대기열에 남았다(실측 17:45 W80 '/model') → 들어간 것으로 본다
  if (/^\/[\w:-]/.test(sent.text.trim()) && !(cli.state === 'draft' && cli.text.trim().startsWith(sent.text.trim().slice(0, 12)))) {
    setStatus(w, 'idle', cli.state === 'blocked' ? `명령 실행 — CLI 선택창을 확인하세요 (${sent.text.trim().split(/\s/)[0]})` : `명령 실행 (${sent.text.trim().split(/\s/)[0]})`);
    nowToQueue(w, true);
    afterTurn(w);
    return;
  }
  // 입력창에 보낸 지시가 그대로 있는가 — 그림 경로는 입력창에서 [Image #N] 으로 바뀌므로 둘 다 빼고 비교한다(restoreNorm).
  // 원문 앞 20자로 비교하던 때는 경로로 시작하는 지시를 못 알아봐 '안 들어감'으로 보고 대기열에 되돌렸고, 입력창이 빌 때까지 영영 기다렸다
  const inBox = cli.state === 'draft' && draftHas(sent.text, cli.text);
  if (inBox && !sent.enterRetried) {
    // Enter 만 먹히지 않았다 — 입력창의 글이 곧 보낸 지시이니 Enter 를 한 번 더 누르고 다시 확인한다
    w.term.write('\r');
    w.status = 'working';
    const retryAt = Date.now();
    w.sentPrompt = { ...sent, at: retryAt, enterRetried: true };
    pushLog(w, 'notice', '업무 지시가 CLI 입력창에 남아 Enter 를 다시 눌렀습니다');
    // at 은 지금 값으로 넘긴다 — 8초 안에 훅이 와서 sentPrompt 가 null 이 되면 타이머에서 w.sentPrompt.at 을 읽다 서버가 죽었다(12-01 16:50 W329)
    confirmTimers.set(w.id, setTimeout(() => confirmPrompt(w, retryAt), PROMPT_CONFIRM_MS));
    return;
  }
  if (inBox) {
    // 다시 눌러도 그대로 — 그 글이 곧 '쓰던 글'이니 사람이 보내거나 지우면 된다
    if (!sent.resubmitted) leftSent.set(w.id, { text: sent.text, seen: cli.text });
    nowToQueue(w, false);
    setStatus(w, 'idle', '업무 지시가 CLI 입력창에 남아 있음 — Enter 로 보내거나 지우세요');
    afterTurn(w);
    return;
  }
  if (cli.state === 'draft') {
    // 보낸 글로 못 알아봤지만 입력창에 글이 있다 — 보내기 직전 비어 있던 입력창이니 방금 붙여 넣은 글이다.
    // 대기열에 되돌리면 입력창의 글과 사본이 따로 나가 같은 글이 두 번 들어간다(실측 11-22 W9)
    if (!sent.resubmitted) leftSent.set(w.id, { text: sent.text, seen: cli.text });
    nowToQueue(w, false);
    setStatus(w, 'idle', '업무 지시가 CLI 입력창에 남은 것 같음 — Enter 로 보내거나 지우세요' + seenNote(cli));
    afterTurn(w);
    return;
  }
  w.queue.unshift(sent.text);
  // 같은 지시가 연달아 안 들어가면 더 다시 보내지 않는다(계속 실패하는 화면에 같은 글을 거듭 넣지 않게) — 맨 앞에 둔 채
  // 다음 턴이 끝날 때나 새 지시를 보낼 때 이어진다
  const again = retryText.get(w.id) === sent.text;
  retryText.set(w.id, sent.text);
  pushLog(w, 'notice', `업무 지시가 CLI 에 들어가지 않은 것 같습니다${cli.state === 'blocked' ? '(입력 대기 화면이 아님)' : ''} — ${again ? '대기열 맨 앞에 두었습니다. 터미널을 확인하세요' : '대기열 맨 앞에 되돌려 다시 투입합니다'}`);
  setStatus(w, 'idle', '업무 지시 투입 실패');
  if (!again) afterTurn(w);
}

function summarizeTool(name, input = {}) {
  const pick = input.command || input.file_path || input.pattern || input.url || input.description || input.prompt || '';
  return `${name}${pick ? ` · ${String(pick).replace(/\s+/g, ' ').slice(0, 120)}` : ''}`;
}

// cold: 꺼진 워커의 트랜스크립트는 처음엔 읽지 않는다 — 카드는 저장해 둔 요약(liteCache)으로 그리고, 대화 · 상세를 열 때
// warmProfile 이 읽는다. 재시작마다 꺼진 워커 32명의 기록 590MB 를 전부 읽어 기동 직후 이벤트 루프가 ~3.4초 막히고
// 서버 메모리가 1.2GB 였다(실측, 살아 있는 워커 몫은 2MB)
function openProfile(txPath, cold = false) {
  const p = createProfile(txPath);
  p.chat = []; // 채팅 보기용 대화 목록을 켠다(profile.js chatPush)
  if (cold) p.cold = true;
  return p;
}
// 프로필을 쓰기 직전에 부른다 — cold 면 그 자리에서 트랜스크립트를 읽는다. 마지막으로 쓴 시각은 내리기(coldSweep) 기준
function warmProfile(w) {
  const tx = w.tx;
  if (!tx) return null;
  tx.usedAt = Date.now();
  if (!tx.cold) return tx;
  delete tx.cold;
  try { readProfile(tx); } catch {}
  return tx;
}
// 카드에 싣는 요약 — cold 면 저장해 둔 것
const liteOf = (w) => (w.tx.cold ? w.liteCache || null : profileLite(w.tx));
// diff 기능 제거(2026-12) 후 남은 기록 정리 — 몇 릴리즈 뒤 지워도 됨
for (const d of [path.join(DATA_DIR, 'shell-edits'), path.join(os.tmpdir(), 'agent-manager-idx')]) {
  try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
}

// ---------- 훅 수신 ----------

function onHook(w, ev, res) {
  const name = ev.hook_event_name;
  const reply = (obj = {}) => { if (!res.writableEnded) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); } };
  if (ev.session_id) w.sessionId = ev.session_id;
  rememberSession(w, ev, name === 'Stop');
  const prevTx = w.tx; // /clear 직전 세션 — 그 세션의 컨텍스트 크기로 /clear 경험치를 정한다
  if (ev.transcript_path) {
    if (!w.tx || w.tx.path !== ev.transcript_path) { w.tx = openProfile(ev.transcript_path); userProfile.note(ev.transcript_path, w); }
    scheduleProfile(w);
  }

  switch (name) {
    case 'SessionStart':
      setModel(w, ev.model);
      if (ev.source === 'clear') {
        w.todos = [];
        // 새 세션이니 타임라인(로그·캡처·결과물)도 비운다
        w.log = [];
        w.past = []; // 이어 붙였던 지난 요청도
        for (const s of w.shots || []) fs.rmSync(path.join(SHOT_DIR, w.id, s.name), { force: true });
        w.shots = []; w.docs = []; w.atts = [];
        // 터미널의 이전 대화 기록(스크롤백)도 지운다 — 호스트 원본 화면과 브라우저 터미널 둘 다.
        // Claude 가 새 화면을 그릴 틈을 조금 준 뒤에(화면 자체는 건드리지 않고 기록만 지운다)
        setTimeout(() => { hostSend({ op: 'clearScrollback', id: w.id }); broadcast({ type: 'clearScrollback', id: w.id }); }, 300);
        if (prevTx) { try { readProfile(prevTx); } catch {} }
        award(w, progress.clear(w, prevTx?.context), 'clear');
      }
      // 압축(/compact · 자동 압축)도 Claude 가 화면을 지우고 머리말부터 새로 그린다 — /clear 와 같은 까닭으로 기록이 안 지워져
      // 예전 대화가 중간에 잘린 채(표 반쪽 등) 새 화면 바로 위에 붙어 꼬여 보였다. 타임라인은 같은 세션이라 그대로 둔다
      // 압축하면 앞서 넣은 작업 지시가 요약에서 빠질 수 있다 — 다음 메시지에 다시 넣는다
      if (ev.source === 'compact') w.dirSent = null;
      if (ev.source === 'compact') setTimeout(() => { hostSend({ op: 'clearScrollback', id: w.id }); broadcast({ type: 'clearScrollback', id: w.id }); }, 300);
      // 지난 세션을 이어 붙였으면(▶ 투입의 --resume · 터미널의 /resume) 트랜스크립트를 다 읽은 뒤 지난 요청을 타임라인에 채운다
      if (ev.source === 'resume') w.seedAt = Date.now();
      setStatus(w, 'idle', `세션 시작 (${ev.source || 'startup'})`);
      afterTurn(w); // 지난 워커에서 넘어온 대기열 등 — 세션이 뜨면 이어서
      break;
    case 'UserPromptSubmit':
      w.lastPrompt = ev.prompt ?? ev.prompt_text ?? w.lastPrompt;
      // 대시보드가 넣은 지시(sentPrompt)가 아니면 사람이 CLI 에 직접 친 요청 — 화면이 터미널에서 카드로 쪽지를 날린다.
      // 백그라운드 완료 알림(<task-notification> 등 '<' 로 시작)으로 생긴 턴은 사람이 보낸 게 아니라 뺀다
      if (!w.sentPrompt && !String(w.lastPrompt || '').trimStart().startsWith('<')) broadcast({ type: 'fx', kind: 'cli-send', id: w.id });
      w.turnStartedAt = Date.now();
      w.notice = null;
      w.sentPrompt = null; // 투입 확인
      leftSent.delete(w.id);
      retryText.delete(w.id);
      cancelDispatch(w); // 투입 대기 중에 사람이 CLI 로 먼저 보냈다
      progress.open(w);
      roleStats.prompt(w, w.lastPrompt);
      setStatus(w, 'working', w.lastPrompt);
      // 연결된 워커가 보낸 메시지가 아니면 사람(또는 예약)이 보낸 것 — 사람 없이 오간 횟수를 다시 센다 (links.js HOP_LIMIT)
      if (!links.RELAY_RE.test(String(w.lastPrompt || '').trimStart())) links.resetHops(w.id);
      {
        // 작업 지시(directives.js) — 이 세션에 아직 안 넣었거나 바뀌었으면 이번 메시지에 붙인다
        const ctx = directives.takeContext(config.directives, w);
        if (ctx) {
          const names = config.directives.filter((d) => directives.appliesTo(d, w.name)).map((d) => d.title);
          pushLog(w, 'status', names.length ? `헤더 전달: ${names.join(' · ')}` : '헤더 해제 전달');
        }
        // 연결된 워커 안내(links.js) — 같은 방식으로 바뀌었을 때만
        const lctx = links.takeContext(w, workers);
        if (lctx) pushLog(w, 'status', w.links?.length ? `연결 안내 전달: ${w.links.join(' · ')}` : '연결 해제 전달');
        const all = [ctx, lctx].filter(Boolean).join('\n\n');
        if (all) {
          saveWorkersSoon();
          return reply({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: all } });
        }
      }
      break;
    case 'PreToolUse':
      // 서브에이전트(agent_id 있음)의 도구 사용은 메인 상태를 바꾸지 않는다 — 백그라운드면 메인 턴은 이미 끝났을 수 있다
      if (ev.agent_id) {
        w.subTool = `${ev.agent_type || 'subagent'} · ${summarizeTool(ev.tool_name, ev.tool_input)}`;
        pushLog(w, 'tool', `🤖 ${w.subTool}`);
        emitState();
        break;
      }
      w.currentTool = summarizeTool(ev.tool_name, ev.tool_input);
      w.toolCount++;
      progress.tool(w);
      roleStats.tool(w, ev.tool_name);
      if (w.status !== 'decision') w.status = 'working';
      pushLog(w, 'tool', w.currentTool);
      if (ev.tool_name === 'AskUserQuestion' && Array.isArray(ev.tool_input?.questions) && chatWatching(w)) { holdAsk(w, ev, res); return; } // 응답 보류 — releaseAsk 가 답한다
      // 계획 승인(plan mode 끝 — ExitPlanMode): 채팅 카드에서 승인(allow) · 수정 요청(deny + 고칠 점 → 클로드가 계획을 다시 쓴다)
      if (ev.tool_name === 'ExitPlanMode' && chatWatching(w)) { holdAsk(w, ev, res, 'plan'); return; }
      emitState();
      break;
    case 'PostToolUse':
      // 서브에이전트가 쓴 문서도 결과물이다
      if (ev.agent_id) { scheduleProfile(w); if (trackDoc(w, ev) | trackShellDocs(w, ev)) emitState(); break; }
      trackDoc(w, ev);
      trackShellDocs(w, ev);
      trackTasks(w, ev);
      if (isCommit(ev)) { progress.commit(w); roleStats.commit(w); broadcast({ type: 'fx', kind: 'commit', id: w.id }); }
      // 터미널에서 직접 승인한 경우 등, 도구가 실행됐으면 해당 도구의 대기 결정은 무효
      for (const [did, d] of decisions) if (d.workerId === w.id && (d.toolUseId ? d.toolUseId === ev.tool_use_id : d.tool === ev.tool_name)) resolveDecision(did, null);
      if (w.status === 'decision' && !hasPending(w.id)) w.status = 'working';
      emitState();
      flushNow(w);
      break;
    case 'PermissionRequest': {
      // 권한 선택은 터미널(CLI 의 원래 선택창)에서 한다 — 페이지 상단에 허용/거부 알림을 띄우지 않는다.
      // 훅을 붙잡지 않고 빈 응답으로 바로 넘겨야 CLI 가 선택창을 띄운다(붙잡으면 결정이 올 때까지 최대 590초 멈춘다).
      // 카드에는 '결정 대기'로 보이고, 선택하면 다음 훅(PreToolUse·Stop 등)으로 상태가 이어진다
      if (!REMOTE_DECISIONS) {
        const summary = summarizeTool(ev.tool_name, ev.tool_input);
        w.notice = `권한 요청 ${summary} — 터미널에서 선택하세요`;
        setStatus(w, 'decision', `권한 요청 ${summary}`);
        break;
      }
      const did = `D${++decisionSeq}-${crypto.randomBytes(6).toString('hex')}`; // 순번만이면 추측해 몰래 승인할 수 있었다
      const d = {
        id: did, workerId: w.id, kind: 'permission', tool: ev.tool_name, input: ev.tool_input,
        toolUseId: ev.tool_use_id, summary: summarizeTool(ev.tool_name, ev.tool_input), createdAt: Date.now(), res,
      };
      d.timer = setTimeout(() => resolveDecision(did, null), DECISION_HOLD_MS);
      res.on('close', () => { if (decisions.has(did)) { clearTimeout(d.timer); decisions.delete(did); refreshDecisionStatus(w); } });
      decisions.set(did, d);
      setStatus(w, 'decision', `권한 요청 ${d.summary}`);
      return; // 응답 보류 — 대시보드 결정 시 resolveDecision 이 응답한다
    }
    case 'Notification':
      w.notice = ev.message || ev.notification_type;
      // 방금 보낸 지시를 확인하는 중(sentPrompt)이면 idle_prompt 로 입력 대기로 바꾸지 않는다 — 지난 턴 뒤 60초 무입력 알림이
      // 보낸 직후에 와서 상태가 바뀌면 confirmPrompt 가 '들어갔다'로 보고 입력창에 남은 지시의 Enter 재시도를 건너뛰었다
      if (ev.notification_type === 'idle_prompt' && w.sentPrompt) { pushLog(w, 'notice', w.notice); emitState(); }
      else if (ev.notification_type === 'idle_prompt') setStatus(w, w.status === 'done' || w.status === 'interrupted' ? w.status : 'idle', w.notice);
      else if (['permission_prompt', 'elicitation_dialog', 'agent_needs_input'].includes(ev.notification_type)) setStatus(w, 'decision', w.notice);
      else { pushLog(w, 'notice', w.notice); emitState(); }
      break;
    case 'StopFailure': {
      // API 오류로 턴이 끝났다(Claude Code 가 재시도한 뒤에도 실패). 작업 결과가 아니라 점수는 없고, 상태는 입력 대기로.
      // 대기열은 다시 될 만한 오류(과부하·서버 오류 등)면 잇고, 다음 지시도 똑같이 실패할 오류(사용량 한도·인증·결제·모델 없음 등)면
      // 잇지 않는다 — 이으면 지시마다 곧바로 실패하며 대기열이 통째로 소진된다. 다음 턴이 끝나거나 새 지시를 보내면 이어진다
      const err = String(ev.error || 'unknown');
      w.lastMessage = ev.last_assistant_message || w.lastMessage;
      w.currentTool = null;
      progress.drop(w);
      roleStats.end(w, 'failed');
      rereadAfterTurn(w);
      setStatus(w, 'idle', `API 오류로 턴이 끝남 (${err})`);
      nowToQueue(w, RETRYABLE_STOP.has(err));
      if (RETRYABLE_STOP.has(err)) afterTurn(w);
      else if (w.queue.length) pushLog(w, 'notice', `API 오류(${err})라 대기열을 바로 잇지 않았습니다 — 해결된 뒤 지시를 보내면 이어서 투입`);
      emitState();
      break;
    }
    case 'Stop':
      w.lastMessage = ev.last_assistant_message ?? w.lastMessage;
      trackAnswerDocs(w, ev.last_assistant_message); // 아래 setStatus 가 상태를 민다
      w.currentTool = null;
      w.doneAt = Date.now(); // 화면의 '확인 안 한 완료' 표시 기준
      payout(w);
      roleStats.end(w, 'done');
      setTimeout(() => judgeCache(w), 1500); // 마지막 응답이 트랜스크립트에 다 쓰일 시간을 준다
      setStatus(w, 'done', '턴 완료');
      rereadAfterTurn(w);
      nowToQueue(w, true);
      afterTurn(w);
      checkNowLeft(w);
      break;
    case 'SubagentStop':
      if (ev.agent_id && w.tx) w.tx.doneAgents.add(ev.agent_id);
      roleStats.subagent(w);
      progress.subagent(w); // 작업(턴) 도중 끝난 것만 — 턴이 끝난 뒤의 백그라운드 완료는 주머니가 없어 무시
      pushLog(w, 'status', `서브에이전트 종료 (${ev.agent_type || ev.agent_id || ''})`);
      emitState();
      break;
    case 'SessionEnd':
      pushLog(w, 'status', `세션 종료 (${ev.reason || ''})`);
      emitState();
      break;
  }
  reply();
}

// 진행도: 현재 CLI 는 TaskCreate/TaskUpdate(실측 v2.1.284), 구버전은 TodoWrite 로 할 일을 관리한다
function trackTasks(w, ev) {
  const i = ev.tool_input || {}, r = ev.tool_response || {};
  if (ev.tool_name === 'TodoWrite' && Array.isArray(i.todos)) { w.todos = i.todos; return; }
  if (ev.tool_name === 'TaskCreate' && r.task?.id) {
    w.todos = [...w.todos.filter((t) => t.id !== r.task.id), { id: r.task.id, content: i.subject, activeForm: i.activeForm, status: 'pending' }];
  }
  if (ev.tool_name === 'TaskUpdate' && i.taskId) {
    if (i.status === 'deleted') { w.todos = w.todos.filter((t) => t.id !== i.taskId); return; }
    w.todos = w.todos.map((t) => t.id !== i.taskId ? t : {
      ...t, ...(i.status && { status: i.status }), ...(i.subject && { content: i.subject }), ...(i.activeForm && { activeForm: i.activeForm }),
    });
  }
}

// 트랜스크립트는 훅 이벤트마다 증분으로 읽고, 작업 중에는 2초마다 한 번 더 읽는다 (스트리밍 중 토큰 반영)
function scheduleProfile(w) {
  if (!w.tx || w.tx.cold || w.tx.timer) return;
  w.tx.timer = setTimeout(() => {
    w.tx.timer = null;
    if (readProfile(w.tx)) { setModel(w, w.tx.model, w.tx.modelAt); drainShots(w); trackChatAnswerDocs(w); roleStats.cost(w, w.tx.path, txCost(w.tx), w.tx.turns[0]?.start); emitState(); }
    // 기록이 그대로여도 본다 — Stop 훅을 놓친 턴(서버 재시작 중에 끝남 등)은 끝난 뒤 기록이 더 늘지 않아,
    // 바뀔 때만 보면 '기록으로 완료 확인'(5초 조용)이 영영 돌지 않고 '작업 중'에 남아 대기열이 멈췄다
    checkInterrupted(w);
    if (w.seedAt) seedHistory(w);
  }, 300);
}

// 턴이 끝난 뒤 몇 번 더 읽는다 — 마지막 답 줄이 Stop 훅보다 늦게 트랜스크립트에 쓰이는 일이 잦다(격리 서버 실측: 5턴 중 3턴은
// done 순간 채팅에 마지막 답이 없었다). 쉬는 동안은 훅도 2초 읽기도 없어, 다음 사건이 올 때까지 채팅 보기에서 마지막 답이 빠져 있었다
function rereadAfterTurn(w) {
  for (const ms of [1000, 3000, 8000]) setTimeout(() => { if (workers.has(w.id)) scheduleProfile(w); }, ms);
}

// ---------- 이어 붙인 세션의 지난 요청 → 타임라인 ----------
// 타임라인(w.log)은 워커마다 서버가 쌓는 기록이라, 세션을 이어 붙인 새 워커에는 그 전 요청이 없다. 세션 프로파일이 이미 읽어 둔
// 트랜스크립트의 턴(요청 글 200자 · 시각)으로 채운다 — 파일을 따로 읽지 않는다.
// 타임라인 200줄 한도와 따로(w.past) 둔다 — 도구 줄이 쌓여도 밀려나지 않게. 최근 PAST_MAX 개까지(약 4KB/50개), 화면이 시각순으로 섞는다
const PAST_MAX = 50;
const normReq = (x) => String(x).replace(/^working: /, '').replace(/\s+/g, '').slice(0, 50);
function seedHistory(w) {
  const at = w.seedAt;
  w.seedAt = null;
  const past = w.past || [];
  const known = [...past, ...w.log.filter((l) => l.kind === 'assign' || l.kind === 'past' || l.text.startsWith('working: '))];
  const add = (w.tx?.turns || [])
    .filter((t) => t.start < at - 1000 && t.prompt && t.prompt !== '(기록 시작 전)' && !/^[🔔/]/u.test(t.prompt)) // 알림 · /명령은 요청이 아니다
    .slice(-PAST_MAX)
    .filter((t) => !known.some((l) => Math.abs(l.t - t.start) < 60_000 && normReq(l.text) === normReq(t.prompt)))
    .map((t) => ({ t: t.start, text: t.prompt }));
  if (!add.length) return;
  w.past = [...past, ...add].sort((a, b) => a.t - b.t).slice(-PAST_MAX);
  emitState();
}
// 작업 중이거나, 턴은 끝났어도 백그라운드 서브에이전트가 돌고 있으면 계속 읽는다
setInterval(() => { for (const w of workers.values()) if (w.status === 'working' || w.status === 'decision' || (w.status !== 'exited' && w.tx && runningSubagents(w.tx))) scheduleProfile(w); }, 2000);
// 다 본 꺼진 워커는 다시 내린다 — 어느 탭도 상세 · 채팅으로 보고 있지 않고 COLD_AFTER 넘게 안 쓴 것. 요약을 남기고 빈(cold) 프로필로
// 되돌린다(채팅 세대를 올려 다음에 열 때 화면이 통째로 다시 받게). 하나씩 열어 볼 때마다 메모리가 다시 쌓이지 않게
const COLD_AFTER = 5 * 60_000;
function coldSweep() {
  const open = new Set();
  for (const ws of sockets) { if (ws.sel) open.add(ws.sel); if (ws.chatSel) open.add(ws.chatSel); }
  let n = 0;
  for (const w of workers.values()) {
    const tx = w.tx;
    if (w.status !== 'exited' || !tx || tx.cold || tx.timer || open.has(w.id) || Date.now() - (tx.usedAt || 0) < COLD_AFTER) continue;
    w.liteCache = profileLite(tx);
    w.tx = Object.assign(openProfile(tx.path, true), { chatGen: tx.chatGen + 1 });
    n++;
  }
  if (n) saveWorkersSoon();
  return n;
}
setInterval(coldSweep, 60_000);

// 종료된 워커 기록 자동 정리 — 지우지 않으면 끝없이 쌓여, 상태가 바뀔 때마다(최대 1초 1회) workers.json 전체를
// 다시 직렬화하는 부담이 계속 늘었다(실측: 123개 중 119개가 종료 기록, 파일 3.3MB). 역할(이름)마다 최근 EXITED_KEEP 개만,
// 그것도 EXITED_MAX_AGE 안의 것만 남긴다. 지금 화면에서 보고 있는 워커는 건드리지 않는다. 대화 기록(트랜스크립트)은 그대로라 --resume 가능
const EXITED_KEEP = 3;
const EXITED_MAX_AGE = 30 * 24 * 3600_000;
function pruneExited() {
  const open = new Set();
  for (const ws of sockets) { if (ws.sel) open.add(ws.sel); if (ws.chatSel) open.add(ws.chatSel); }
  const byName = new Map();
  for (const w of workers.values()) if (w.status === 'exited') (byName.get(w.name) || byName.set(w.name, []).get(w.name)).push(w);
  const now = Date.now(), gone = [];
  for (const list of byName.values()) {
    list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    list.forEach((w, i) => { if ((i >= EXITED_KEEP || now - (w.updatedAt || 0) > EXITED_MAX_AGE) && !open.has(w.id)) gone.push(w); });
  }
  for (const w of gone) forgetWorker(w);
  if (gone.length) { console.log(`[workers] 오래된 종료 기록 ${gone.length}개 정리`); emitState(); saveWorkersSoon(); }
  return gone.length;
}
setTimeout(pruneExited, 30_000); // 시작 직후(워커 복원이 끝난 뒤) 한 번
setInterval(pruneExited, 3600_000);

function hasPending(workerId) {
  for (const d of decisions.values()) if (d.workerId === workerId) return true;
  return false;
}

function refreshDecisionStatus(w) {
  if (w.status === 'decision' && !hasPending(w.id)) setStatus(w, 'working');
  else emitState();
}

// decision: null → 훅 응답 없이 놓아 터미널 프롬프트로 폴백 / { behavior, message }
// ---------- 채팅에서 답하기 (AskUserQuestion) ----------
// 질문 직전 PreToolUse 훅을 붙잡고, 채팅 카드에서 고른 답을 updatedInput.answers({ 질문 글: 고른 이름 })로 돌려준다 —
// 그러면 터미널 선택창이 뜨지 않고 답이 바로 클로드에게 간다(hooks 문서 AskUserQuestion). updatedInput 은 입력 전체를 바꾸므로 questions 도 그대로 싣는다.
// 그 워커를 채팅 보기로 보고 있는 탭이 있을 때만 붙잡는다. 'CLI 에서 답하기' · 채팅을 닫음 · 탭이 다 닫힘 · 시간 초과면 빈 응답으로 풀어 선택창에 맡긴다
const ASK_HOLD_MS = 570_000; // 훅 한도(600초)보다 조금 먼저 푼다
const asks = new Map(); // 워커 id → { id, kind: 'ask' | 'plan', input, res, timer }
let askSeq = 0;
function chatWatching(w) {
  for (const s of sockets) if (s.readyState === 1 && s.chatSel === w.id) return true;
  return false;
}
// answers: 질문이면 { 질문 글: 답 }, 계획이면 { approve: true } 또는 { feedback: '고칠 점' }. 없으면 터미널로 넘긴다(빈 응답 → CLI 선택창)
function releaseAsk(wid, answers = null) {
  const a = asks.get(wid);
  if (!a) return false;
  clearTimeout(a.timer);
  asks.delete(wid);
  const plan = a.kind === 'plan';
  if (!a.res.writableEnded) {
    const out = !answers ? {}
      : !plan ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput: { ...a.input, answers } } }
      : answers.approve ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: '채팅에서 계획 승인' } }
      : { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `사용자가 계획을 승인하지 않았습니다. 아래 의견을 반영해 계획을 고친 뒤 다시 승인을 요청하세요 (아직 plan mode — 파일을 고치지 마세요).

${answers.feedback}` } };
    a.res.writeHead(200, { 'content-type': 'application/json' });
    a.res.end(JSON.stringify(out));
  }
  const w = workers.get(wid);
  if (w) {
    const what = !answers ? '터미널로 넘김' : !plan ? `채팅에서 답함: ${Object.values(answers).join(' / ').slice(0, 120)}` : answers.approve ? '채팅에서 승인' : `수정 요청: ${answers.feedback.slice(0, 120)}`;
    pushLog(w, 'decision', `${plan ? '계획' : '질문'} → ${what}`);
    if (w.status === 'decision') setStatus(w, 'working', answers ? (plan ? (answers.approve ? '계획 승인' : '계획 수정 요청') : '질문에 답함') : `${plan ? '계획' : '질문'} — 터미널에서 선택하세요`);
    else emitState();
  }
  return true;
}
function holdAsk(w, ev, res, kind = 'ask') {
  releaseAsk(w.id);
  const a = { id: `Q${++askSeq}`, kind, input: ev.tool_input || {}, res };
  a.timer = setTimeout(() => releaseAsk(w.id), ASK_HOLD_MS);
  res.on('close', () => { if (asks.get(w.id) === a) { clearTimeout(a.timer); asks.delete(w.id); emitState(); } }); // CLI 가 먼저 끊음(Esc 등)
  asks.set(w.id, a);
  setStatus(w, 'decision', kind === 'plan' ? '계획 승인 — 채팅에서 고르세요' : '질문 — 채팅에서 답하세요');
}
function resolveDecision(did, decision) {
  const d = decisions.get(did);
  if (!d) return false;
  clearTimeout(d.timer);
  decisions.delete(did);
  const w = workers.get(d.workerId);
  if (w) { w.approvalWaits.push({ toolUseId: d.toolUseId, start: d.createdAt, ms: Date.now() - d.createdAt }); if (w.approvalWaits.length > 500) w.approvalWaits.shift(); }
  if (!d.res.writableEnded) {
    const body = decision
      ? { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: decision.behavior === 'allow' ? { behavior: 'allow' } : { behavior: 'deny', message: decision.message || '관리자가 거부함' } } }
      : {};
    d.res.writeHead(200, { 'content-type': 'application/json' });
    d.res.end(JSON.stringify(body));
  }
  if (w) {
    pushLog(w, 'decision', `${d.summary} → ${decision ? decision.behavior : '터미널로 넘김'}${decision?.message ? ` (${decision.message})` : ''}`);
    refreshDecisionStatus(w);
  }
  return true;
}

// ---------- 상태 브로드캐스트 ----------

// 워커 하나를 화면에 보낼 모양으로. full: 상세 패널을 연 워커 — 타임라인(log · past) · 프로필 전부.
// 나머지는 카드 · 비교 표에 쓰는 것만(lite). 화면이 안 쓰는 필드(lastPrompt · todos · currentTool 등)는 아무 워커에도 안 보낸다.
// 예전엔 모든 워커를 전부 실어 상태 한 번이 1.1MB · 만들기 약 250ms 였다(워커 20개, log 490KB · profile 280KB 실측)
// 세대에 서버 기동 id 를 넣는다 — 대화 번호(seq)는 서버가 기록을 다시 읽으며 새로 매기므로 재시작 전후가 같다는 보장이 없다
// (기록을 읽는 규칙이 바뀌면 한 줄만 더 잡혀도 뒤가 하나씩 밀림). 세대가 같으면 화면이 바뀐 것만 받아 번호로 합쳐서, 같은 글이
// 다른 번호로 한 번 더 붙어 두 번 보였다. 재시작하면 화면이 통째로 다시 받는다
const BOOT_ID = Date.now().toString(36);
const chatGenOf = (tx) => (tx?.chat ? `${path.basename(tx.path, '.jsonl')}:${BOOT_ID}.${tx.chatGen}` : null);
function workerView(w, full) {
  const { term, tx, approvalWaits, pot, lastPrompt, lastMessage, todos, notice, currentTool, subTool, ptySize, sentPrompt, seedAt, bootInputAt, dirSent, linkSent, cacheJudged, modelAt, liteCache, ...rest } = w;
  // chatRev: 채팅 보기가 바뀐 것을 알아채는 표시(내용은 열 때 /chat 으로 가져간다)
  const base = { ...rest, branch: branchOf.get(w.cwd) || null, dirPending: directives.pending(config.directives, w), chatRev: chatGenOf(tx) && `${chatGenOf(tx)}#${tx.chatRev}` };
  // ask: 결정 대기 중인 권한 요청·질문 문구 — 채팅 보기의 권한 카드에 쓴다
  const q = asks.get(w.id); // 채팅에서 답할 질문(붙잡은 PreToolUse)
  if (full) return { ...base, ask: w.status === 'decision' ? notice || null : null, askQ: q ? (q.kind === 'plan' ? { id: q.id, kind: 'plan', plan: String(q.input.plan || '').slice(0, 40_000) } : { id: q.id, questions: q.input.questions }) : null, profile: tx && profileSummary(warmProfile(w), approvalWaits) };
  // 카드에는 캡처가 마지막 한 장만 보인다(app.js recentMedia) — 목록 전부(최근 50장)를 워커마다 실으면 꺼진 워커가 많을 때
  // 상태 한 번이 277KB 중 약 200KB 가 캡처 목록이었고, 작업 중엔 초당 1~2번 오가 받을 때마다 화면이 ~140ms 멈췄다(실측 30명).
  // 상세를 연 워커(full)는 전부 그대로 — 첨부 탭·캡처 넘겨 보기가 쓴다
  const { log, past, atts, shots, ...lite } = base;
  return { ...lite, shots: shots?.length ? shots.slice(-1) : [], lite: true, profile: tx && liteOf(w) };
}

function publicState(sel = null) {
  if (Date.now() - branchAt > 1000) refreshBranches(); // 새로 띄운 워커도 바로 보이게(상태를 보낼 때 1초에 한 번까지)
  return {
    now: Date.now(),
    workers: [...workers.values()].map((w) => workerView(w, w.id === sel)),
    decisions: [...decisions.values()].map(({ res, timer, ...d }) => d),
    profiles: config.profiles,
    order: config.order,
    memos: config.memos,
    pins: pins.public(), // 고정한 답 요약 [{ id, wid, key, ts, name, sessionId, workerStartedAt, pinnedAt, preview }] — 본문은 GET /api/pins/:id
    manualQueue: config.manualQueue, // 대기열 자동 투입을 끈 역할 (이름 → true)
    colors: config.colors,
    // 대기실 카드: 이어 갈 수 있는 마지막 세션의 시각 (역할 이름 → at)
    resumable: Object.fromEntries(config.profiles.map((p) => [p.name, resumableSession(p.name, p.cwd, p.args)?.at]).filter(([, at]) => at != null)),
    serverStale: serverStale(),
    recentCwds: recentCwdList(),
    progress: progress.public(),
    daily: roleStats.publicDaily(),
    directives: config.directives, // 작업 지시 (directives.js)
    directivePresets: directives.PRESETS,
    schedules: config.schedules, // 예약 · 반복 실행 (schedule.js) // 마지막 하루 요약 카드 머리말 { date, at, seen, dates }
    shotKeep: SHOT_KEEP, // 화면 안내 문구용 (워커당 캡처 보관 장수)
    usage, // 계정 사용량 { fiveHour: { pct, resetsAt, at, from }, sevenDay, at, from }
    usageReporters: usageReporters(), // { ok: [보낼 수 있는 워커 id], missing: [상태줄 없이 뜬 워커 id] }
    updates: updates.public(), // 새 릴리즈·Claude Code 새 버전 (updates.js)
    voice: config.voice, // 음성 입력 설정 { endWords, call: { enabled, name } }
    voiceCall: voiceCall.public(), // 음성 호출 설치 · 듣기 상태 (voicecall/index.js)
    chrome: Boolean(chromePath()), // Chrome 이 설치돼 있나 — 다른 브라우저에서 ⚠ 를 누르면 Chrome 으로 연다 (chrome.js)
  };
}

let stateTimer = null;
function emitState() {
  saveWorkersSoon();
  if (stateTimer) return;
  stateTimer = setTimeout(() => { stateTimer = null; roleStats.watch(workers.values()); broadcastState(); }, 50);
}

const sockets = new Set();
// 상태는 탭마다 연 워커(ws.sel)만 전부 싣는다 — 공통 부분은 한 번 만들고, 연 워커가 같은 탭끼리는 같은 글을 보낸다
function stateFor(base, sel) {
  const w = sel && workers.get(sel);
  return w ? { ...base, workers: base.workers.map((x) => (x.id === sel ? workerView(w, true) : x)) } : base;
}
function broadcastState() {
  const base = publicState(), bySel = new Map();
  for (const ws of sockets) if (ws.readyState === 1) {
    const k = workers.has(ws.sel) ? ws.sel : '';
    if (!bySel.has(k)) bySel.set(k, []);
    bySel.get(k).push(ws);
  }
  for (const [sel, list] of bySel) {
    const s = JSON.stringify({ type: 'state', state: stateFor(base, sel) });
    for (const ws of list) sendWs(ws, s);
  }
}
// 받는 쪽이 멈춘 소켓(크롬이 얼린 탭 · 잠든 다른 기기 · 느린 망)은 보내지 못한 데이터가 이 서버 메모리에 끝없이 쌓인다 —
// 모든 워커의 터미널 출력을 모든 소켓에 방송하므로 몇 시간이면 수백 MB. 밀린 양이 WS_STALL_BYTES 를 넘으면 끊는다.
// 브라우저는 1초 뒤 다시 접속해 상태 · 화면을 처음부터 다시 받으므로(app.js connect) 잃는 것이 없다
const WS_STALL_BYTES = 16 * 1024 * 1024;
function sendWs(ws, s) {
  if (ws.readyState !== 1) return;
  if (ws.bufferedAmount > WS_STALL_BYTES) { console.log(`[ws] 받지 못한 데이터 ${(ws.bufferedAmount / 1048576).toFixed(0)}MB — 멈춘 연결을 끊음`); ws.terminate(); return; }
  ws.send(s);
}
function broadcast(msg) {
  const s = JSON.stringify(msg);
  for (const ws of sockets) sendWs(ws, s);
}

// ---------- PTY 호스트 연결 ----------
// ptyhost.js 는 별도 상주 프로세스. 없으면 띄우고(detached — 이 서버가 꺼져도 남는다), 접속해서 워커 터미널을 다룬다.
const PTY_PORT = Number(process.env.AM_PTY_PORT || 7787);
const PTY_HOST_VERSION = 4; // ptyhost.js VERSION — 3: 접속 토큰 · 4: 종료 터미널 해제
let host = null;
let snapSeq = 0;
const snapWaiters = new Map(); // 스냅샷 요청 번호 → 요청한 브라우저 소켓

function hostSend(msg) { if (host?.readyState === 1) host.send(JSON.stringify(msg)); }

function hostTerm(id, size = null, onSize = () => {}) {
  // 같은 크기 resize 는 보내지 않는다 — ConPTY 는 같은 크기여도 화면 전체를 다시 그려 보낸다.
  // 탭이 여럿이어도 여기서 한 번 걸러진다. 마지막 크기는 워커 기록(ptySize)에 남겨 서버 재시작 뒤에도 거른다 —
  // 비어 있으면 재시작 직후 첫 resize 가 그대로 가서, 스냅샷 위에 ConPTY 가 다시 그린 화면이 덧그려져 TUI 가 겹쳐 보였다
  return {
    write: (data) => hostSend({ op: 'write', id, data }),
    resize: (cols, rows) => {
      if (size === `${cols}x${rows}` || host?.readyState !== 1) return;
      size = `${cols}x${rows}`;
      onSize(size);
      hostSend({ op: 'resize', id, cols, rows });
      broadcast({ type: 'ptysize', id, cols, rows }); // 크기를 바꾸지 않는 화면(휴대폰)이 이 폭에 맞춰 그리게
    },
    kill: () => hostSend({ op: 'kill', id }),
  };
}

function startHost() {
  spawnProcess(process.execPath, [path.join(APP_DIR, 'ptyhost.js')], {
    detached: true, stdio: 'ignore', windowsHide: true, cwd: ROOT,
    env: { ...process.env, AM_PTY_PORT: String(PTY_PORT) },
  }).unref();
}

function openHost() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PTY_PORT}`, { headers: { [TOKEN_HEADER]: AUTH_TOKEN } });
    ws.once('error', reject);
    ws.once('message', (raw) => {
      const hello = JSON.parse(raw);
      host = ws;
      ws.on('message', (r) => { try { onHostMessage(JSON.parse(r)); } catch (e) { console.error('host msg', e); } });
      ws.on('close', () => { host = null; console.log(L('PTY 호스트 연결 끊김 — 재접속 시도', 'Lost connection to the PTY host — reconnecting')); setTimeout(() => connectHost().catch(() => {}), 1000); });
      resolve(hello);
    });
  });
}

async function connectHost() {
  for (let i = 0; i < 40; i++) {
    try {
      const hello = await openHost();
      // 토큰 검사가 없는 옛 호스트(버전 3 미만)는 돌고 있는 워커가 없을 때 내리고 새로 띄운다 — 끊기면 close 에서 다시 접속하며 startHost.
      // 워커가 돌고 있으면 끊지 않는다(워커가 같이 죽는다). 다음에 워커 없이 서버를 켤 때 바뀐다
      if ((hello.version || 0) < PTY_HOST_VERSION) {
        if (!hello.ptys.some((x) => !x.exited)) { hostSend({ op: 'shutdown' }); return; }
        console.log(L('PTY 호스트가 옛 버전입니다 — 워커를 모두 끈 뒤 서버를 다시 켜면 새 버전으로 바뀝니다', 'The PTY host is outdated — stop all workers and restart the server to update it'));
      }
      onHostHello(hello); return;
    }
    catch { if (i === 0) startHost(); await new Promise((r) => setTimeout(r, 250)); }
  }
  throw new Error(L('PTY 호스트에 접속할 수 없습니다', 'Cannot connect to the PTY host'));
}

// 호스트가 가진 터미널 목록으로 워커를 복원한다. 저장된 기록(workers.json)이 있으면 그 상태로.
function onHostHello({ ptys }) {
  const alive = new Map(ptys.map((p) => [p.id, p]));
  const saved = loadSavedWorkers();
  for (const rec of saved) {
    if (workers.has(rec.id)) continue;
    const p = alive.get(rec.id);
    const w = { ...rec, term: hostTerm(rec.id, rec.ptySize || null, (s) => { w.ptySize = s; }), tx: null };
    if (rec.txPath) userProfile.note(rec.txPath, w);
    delete w.txPath;
    delete w.shellPending; // 예전 버전이 워커 객체에 두어 {} 로 저장된 것
    const wasHeld = Boolean(w.queueHeld); // 없앤 대기열 멈춤(질문·투입 실패·넘어온 대기열·⏸) — 풀고 이어서 투입
    delete w.queueHeld;
    const resumeDispatch = Boolean(w.dispatchAt) || wasHeld; // 투입 대기 중에 재시작했으면 대기를 다시 건다
    w.dispatchAt = 0;
    if (!p || p.exited) w.status = 'exited';
    else { w.pid = p.pid; pushLog(w, 'status', '관제 서버 재시작 — 워커 다시 연결'); }
    // 꺼진 워커는 요약이 저장돼 있으면 읽지 않는다(cold). 요약이 없던 예전 기록은 이번에 한 번 읽어 두고 coldSweep 이 요약을 남긴다
    if (rec.txPath) w.tx = openProfile(rec.txPath, w.status === 'exited' && Boolean(rec.liteCache));
    // 완료 시각 기록(doneAt) 이전에 끝난 워커도 '확인 안 한 완료'로 보이게 마지막 갱신 시각으로 채운다
    if (w.status === 'done' && !w.doneAt) w.doneAt = w.updatedAt || Date.now();
    // Tasks 를 없애며 한 번만: 예전 대기열에 쌓여 있던 지시는 그 역할의 Backlog 로 옮긴다(이제 대기열을 보고 고를 칸이 없다)
    if (!config.queueToMemo && w.queue?.length) {
      (config.memos[w.name] ||= []).push(...w.queue.map((text, i) => ({ id: `m${Date.now().toString(36)}${i}${Math.random().toString(36).slice(2, 5)}`, text, createdAt: Date.now() })));
      pushLog(w, 'status', `Tasks 대기열 ${w.queue.length}건을 Backlog 로 옮김`);
      w.queue = [];
    }
    w.nowQ ||= []; // 작업 중이 아니면 들고 있던 바로 전송 글을 넣을 틈(PostToolUse)이 다시 오지 않는다 → 대기열 맨 앞으로
    if (w.nowQ.length && w.status !== 'working') w.queue.unshift(...w.nowQ.splice(0));
    if (w.docs) w.docs = w.docs.filter((d) => d.tool === '답변' || isDocCandidate(d.path)); // 규칙이 바뀌기 전에 잡힌 이 앱 자체 파일 등을 정리(답에 명시한 파일은 임시 · 작업 폴더여도 둔다)
    ensureRoleColor(w.name);
    workers.set(w.id, w);
    if (w.tx) scheduleProfile(w);
    if (resumeDispatch && w.status !== 'exited') scheduleDispatch(w);
  }
  if (!config.queueToMemo) { config.queueToMemo = true; saveConfig(); }
  for (const id of [...workers.keys(), ...alive.keys()]) seq = Math.max(seq, Number(String(id).replace(/\D/g, '')) || 0);
  const before = JSON.stringify(config.sessions);
  for (const w of [...workers.values()].sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0))) noteWorkerSession(w, false);
  if (JSON.stringify(config.sessions) !== before) saveConfig();
  // 역할 쌍 연결 — 처음 한 번은 지금 걸려 있는 연결에서 만든다. 그 뒤로는 살아 있는 워커마다 다시 건다
  if (!config.links) {
    config.links = [];
    for (const w of workers.values()) for (const id of w.links || []) { const x = workers.get(id); if (x && x.name !== w.name) config.links = links.rememberPair(config.links, w.name, x.name, true); }
    saveConfig();
  }
  for (const w of workers.values()) links.relink(w, workers, config.links);
  restoreWorkers();
  emitState();
}

// 터미널 기록(직렬화한 스크롤백) 앞부분 자르기. 워커를 바꿀 때마다 기록 전체(실측 W80 632~730KB · 5400줄)를 받아
// 터미널에 처음부터 다시 써서 전환이 늦었다. 줄은 \r\n 으로 나뉘고 끝의 커서 위치는 상대 이동이라 앞을 잘라도 화면 · 커서는 같다.
// 잘린 첫 줄의 글자색은 그 앞에서 정해졌을 수 있어 색을 한 번 되돌리고 시작한다
function trimScrollback(data, keep) {
  if (!keep || !data) return { data, partial: false };
  let i = data.length;
  for (let n = 0; n < keep; n++) { i = data.lastIndexOf('\r\n', i - 1); if (i <= 0) return { data, partial: false }; }
  return { data: '\x1b[0m' + data.slice(i + 2), partial: true };
}
function onHostMessage(msg) {
  const w = workers.get(msg.id);
  if (msg.ev === 'data') { broadcast({ type: 'pty', id: msg.id, data: msg.data }); return; }
  if (msg.ev === 'snapshot') {
    const ws = snapWaiters.get(msg.req);
    snapWaiters.delete(msg.req);
    if (typeof ws === 'function') return ws(msg); // 서버가 직접 요청한 것(cliDraft)
    // 화면이 최근 N줄만 달라고 했으면 앞(오래된 기록)을 잘라 보낸다 — partial 이면 화면이 맨 위로 올릴 때 전부 다시 받는다
    const { data, partial } = trimScrollback(msg.data, ws?.lines || 0);
    if (ws?.ws?.readyState === 1) ws.ws.send(JSON.stringify({ type: 'scrollback', id: msg.id, data, cols: msg.cols, rows: msg.rows, partial }));
    return;
  }
  if (!w) return;
  if (msg.ev === 'spawned') { w.pid = msg.pid; emitState(); }
  if (msg.ev === 'exit') {
    progress.drop(w);
    setStatus(w, 'exited', `프로세스 종료 (code ${msg.exitCode})${msg.error ? ` · ${msg.error}` : ''}`);
    noteWorkerSession(w);
    for (const [did, d] of decisions) if (d.workerId === w.id) resolveDecision(did, null);
  }
}

// ---------- 도구 결과 이미지(캡처) 보관 ----------
// 터미널은 그림을 못 그리지만 트랜스크립트에는 도구 결과 이미지가 base64 로 남는다 → 파일로 꺼내 화면(타임라인·카드)에 보여 준다.
// 워커별 data/shots/<id>/ 에 최근 SHOT_KEEP 장만 둔다. 파일 이름이 tool_use id 라 처음부터 다시 읽어도 중복 저장되지 않는다
const SHOT_DIR = path.join(DATA_DIR, 'shots');
const SHOT_KEEP = 50;
const SHOT_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
function drainShots(w) {
  const list = w.tx?.shots;
  if (!list?.length) return;
  w.tx.shots = [];
  const dir = path.join(SHOT_DIR, w.id);
  w.shots ||= [];
  try {
    fs.mkdirSync(dir, { recursive: true });
    for (const s of list.slice(-SHOT_KEEP)) {
      const ext = SHOT_EXT[s.media];
      if (!ext) continue;
      const name = `${s.key.replace(/[^\w-]/g, '')}.${ext}`;
      if (w.shots.some((x) => x.name === name)) continue;
      const full = path.join(dir, name);
      if (!fs.existsSync(full)) fs.writeFileSync(full, Buffer.from(s.data, 'base64'));
      w.shots.push({ name, url: `/shots/${w.id}/${name}`, t: s.ts, tool: s.tool, arg: s.arg });
    }
    w.shots.sort((a, b) => a.t - b.t);
    for (const d of w.shots.splice(0, Math.max(0, w.shots.length - SHOT_KEEP))) fs.rmSync(path.join(dir, d.name), { force: true });
    saveWorkersSoon();
  } catch (e) { console.error('[shots]', e.message); }
}

// ---------- 첨부 이미지 보관 ----------
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const THEME_PHOTO_DIR = path.join(DATA_DIR, 'theme-photos'), THEME_PHOTO_RE = /^\d{14}-[0-9a-f]{8}\.(png|jpg|gif|webp)$/;

// ---------- 사용자 테마 ----------
// 프로젝트 최상위 themes/<id>/ 폴더 하나 = 테마 하나(themes/README.md). 저장소에는 README 와 예시(_example)만 있고
// 사용자가 만든 폴더는 .gitignore 로 빠진다. theme.json(이름·견본·모드·터미널 색) + theme.css(+ 그림·글꼴 같은 파일).
// 고치면서 바로 보도록 캐시하지 않고, 목록도 요청마다 다시 읽는다. '_' 나 '.' 로 시작하는 폴더는 목록에서 뺀다
const THEME_DIR = process.env.AM_THEMES || path.join(ROOT, 'themes');
const THEME_ID = /^[a-z0-9][a-z0-9_-]{0,40}$/i;
const THEME_TYPES = {
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf',
};
// 이 PC 의 Windows Terminal 색 구성표(settings.json 의 schemes — 사용자가 만들거나 들여온 것. 기본 구성표는 앱(app.js WT_SCHEMES)에 있다).
// 스토어판 · 미리보기판 · 설치판(unpackaged) 순으로 찾아 모두 모은다. settings.json 은 주석·끝 쉼표가 있는 JSONC
const WT_SETTINGS = IS_WIN ? [
  'Packages/Microsoft.WindowsTerminal_8wekyb3d8bbwe/LocalState/settings.json',
  'Packages/Microsoft.WindowsTerminalPreview_8wekyb3d8bbwe/LocalState/settings.json',
  'Microsoft/Windows Terminal/settings.json',
].map((r) => path.join(process.env.LOCALAPPDATA || '', r)) : [];
function parseJsonc(text) {
  let out = '', i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '"') { const m = text.slice(i).match(/^"(?:[^"\\]|\\.)*"/); out += m ? m[0] : c; i += m ? m[0].length : 1; continue; }
    if (c === '/' && text[i + 1] === '/') { while (i < text.length && text[i] !== '\n') i++; continue; }
    if (c === '/' && text[i + 1] === '*') { const e = text.indexOf('*/', i + 2); i = e < 0 ? text.length : e + 2; continue; }
    out += c; i++;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}
function wtSchemes() {
  const schemes = [], seen = new Set();
  for (const f of WT_SETTINGS) {
    let j;
    try { j = parseJsonc(fs.readFileSync(f, 'utf8')); } catch { continue; }
    for (const s of Array.isArray(j?.schemes) ? j.schemes : []) {
      if (!s || typeof s.name !== 'string' || !/^#[0-9a-f]{6}$/i.test(s.background || '') || seen.has(s.name)) continue;
      seen.add(s.name); schemes.push(s);
    }
  }
  return { schemes };
}
function listThemes() {
  let dirs = [];
  try { dirs = fs.readdirSync(THEME_DIR, { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const d of dirs) {
    if (!d.isDirectory() || !THEME_ID.test(d.name)) continue;
    const dir = path.join(THEME_DIR, d.name);
    if (!fs.existsSync(path.join(dir, 'theme.css'))) continue;
    let meta = {};
    try { meta = JSON.parse(fs.readFileSync(path.join(dir, 'theme.json'), 'utf8')) || {}; } catch {}
    const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
    const term = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).filter(([k, x]) => /^[a-zA-Z]{1,40}$/.test(k) && typeof x === 'string' && x.length <= 40)) : undefined);
    // 사용자가 바꿀 수 있는 색(colors: CSS 변수 + 이름)과 색 조합(palettes) — 값은 #rrggbb 만. 앱이 html 인라인 style 로 넣는다
    const CVAR = /^--[a-z0-9-]{1,40}$/i, HEX = /^#[0-9a-f]{6}$/i;
    const colors = (Array.isArray(meta.colors) ? meta.colors : []).filter((c) => CVAR.test(c?.var || '')).slice(0, 8).map((c) => ({ var: c.var, label: str(c.label, 20) || c.var }));
    const palettes = !colors.length ? [] : (Array.isArray(meta.palettes) ? meta.palettes : []).slice(0, 16).map((p) => ({
      name: str(p?.name, 20),
      colors: Object.fromEntries(colors.map((c) => [c.var, p?.colors?.[c.var]]).filter(([, x]) => typeof x === 'string' && HEX.test(x))),
    })).filter((p) => Object.keys(p.colors).length);
    out.push({
      id: d.name,
      name: str(meta.name, 40) || d.name,
      swatch: str(meta.swatch, 300),
      mode: meta.mode === 'light' || meta.mode === 'dark' ? meta.mode : '',
      terminal: meta.terminal && typeof meta.terminal === 'object' ? { dark: term(meta.terminal.dark), light: term(meta.terminal.light) } : undefined,
      ...(colors.length && { colors, palettes }),
      ...(meta.photo === true && { photo: true }), // 꾸미기 메뉴에 배경 사진 고르기를 띄운다(app.js skinColorsHTML)
      rev: Math.round(fs.statSync(path.join(dir, 'theme.css')).mtimeMs).toString(36),
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
function themeFile(rel) {
  const parts = rel.split('/');
  if (parts.length < 2 || !THEME_ID.test(parts[0]) || parts.some((x) => !x || x.startsWith('.'))) return null;
  const full = path.resolve(THEME_DIR, ...parts);
  if (!full.startsWith(path.resolve(THEME_DIR) + path.sep)) return null;
  const type = THEME_TYPES[path.extname(full).toLowerCase()];
  try { if (!type || !fs.statSync(full).isFile()) return null; } catch { return null; }
  return { full, type };
}

// 새 테마: 저장소의 예시(themes/_example)를 themes/<id>/ 로 복사하고 이름만 바꾼다. 예시가 지워졌으면 최소 파일만 쓴다
const THEME_EXAMPLE = path.join(ROOT, 'themes', '_example');
function createTheme(id) {
  if (typeof id !== 'string' || !THEME_ID.test(id) || id.startsWith('_')) return { code: 400, error: 'id' };
  const dir = path.join(THEME_DIR, id);
  if (fs.existsSync(dir)) return { code: 409, error: 'exists' };
  fs.mkdirSync(THEME_DIR, { recursive: true });
  let meta = {};
  if (fs.existsSync(path.join(THEME_EXAMPLE, 'theme.css'))) {
    fs.cpSync(THEME_EXAMPLE, dir, { recursive: true });
    try { meta = JSON.parse(fs.readFileSync(path.join(dir, 'theme.json'), 'utf8')) || {}; } catch {}
  } else {
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'theme.css'), ':root:not([data-theme="light"]) {\n  --accent: #4f8cff;\n}\n');
  }
  meta.name = id;
  fs.writeFileSync(path.join(dir, 'theme.json'), JSON.stringify(meta, null, 2) + '\n');
  return { code: 200, theme: listThemes().find((t) => t.id === id) };
}
// themes 폴더를 이 PC 의 파일 관리자(Finder · 탐색기)로 연다 — 브라우저는 로컬 폴더를 못 연다
function openThemeDir() {
  fs.mkdirSync(THEME_DIR, { recursive: true });
  return openPath(THEME_DIR);
}
// 파일을 탐색기·Finder 에서 선택한 채로 그 폴더를 연다 (리눅스는 폴더만)
function revealPath(target) {
  // explorer 는 /select,"경로" 꼴만 알아듣는다 — node 가 인자 전체를 따옴표로 감싸지 않게 그대로 넘긴다(windowsVerbatimArguments)
  const [cmd, args] = process.platform === 'darwin' ? ['open', ['-R', target]] : process.platform === 'win32' ? ['explorer', [`/select,"${target}"`]] : ['xdg-open', [path.dirname(target)]];
  try { spawnProcess(cmd, args, { detached: true, stdio: 'ignore', windowsVerbatimArguments: true }).on('error', () => {}).unref(); return true; } catch { return false; }
}
// 화면의 파일 주소 → 이 PC 의 파일 경로 | null (/docs/W1/id · /uploads/이름 · /shots/id/이름 — 각 GET 경로와 같은 검사)
// 채팅 보기의 답 속 그림(![설명](경로)) — 그 워커의 클로드 답에 그림 문법으로 적힌 경로만 꺼낸다(아무 파일이나 열리지 않게).
// 경로는 ~/ · file:// · 작업 폴더 기준 상대 경로도 받는다. 그림 확장자만
function chatImageFile(w, src) {
  src = String(src || '');
  if (!w || !src || src.length > 2000 || !IMAGE_TYPES[docExt(src.replace(/[?#].*$/, ''))]) return null;
  const tx = w.tx && warmProfile(w);
  if (!tx?.chat?.some((x) => x.k === 'a' && typeof x.text === 'string' && (x.text.includes(`](${src}`) || x.text.includes(`](<${src}>`)))) return null;
  let p = src;
  if (/^file:\/\//i.test(p)) { try { p = fileURLToPath(p); } catch { return null; } }
  p = p.replace(/^~(?=[\\/])/, os.homedir());
  const full = path.resolve(w.cwd || ROOT, p);
  try { return fs.statSync(full).isFile() ? full : null; } catch { return null; }
}
function localFileOf(u) {
  let p; try { p = decodeURIComponent(new URL(u, 'http://x').pathname); } catch { return null; }
  let full = null;
  let m = p.match(/^\/docs\/(W\d+)\/([0-9a-f]{12})$/);
  if (m) full = workers.get(m[1])?.docs?.find((x) => x.id === m[2])?.path || null;
  else if ((m = p.match(/^\/api\/workers\/(W\d+)\/chat-image$/))) { try { full = chatImageFile(workers.get(m[1]), new URL(u, 'http://x').searchParams.get('src')); } catch {} }
  else if ((m = p.match(/^\/uploads\/([^/]+)$/))) { const f = path.join(UPLOAD_DIR, m[1]); if (path.dirname(f) === UPLOAD_DIR) full = f; }
  else if ((m = p.match(/^\/shots\/([\w-]+)\/([\w-]+\.(?:png|jpg|gif|webp))$/))) full = path.join(SHOT_DIR, m[1], m[2]);
  try { return full && fs.statSync(full).isFile() ? full : null; } catch { return null; }
}
// 폴더·파일을 이 PC 에서 더블클릭한 것처럼 연다 (파일은 OS 기본 앱)
function openPath(target) {
  const [cmd, args] = process.platform === 'darwin' ? ['open', [target]] : process.platform === 'win32' ? ['explorer', [target]] : ['xdg-open', [target]];
  try { spawnProcess(cmd, args, { detached: true, stdio: 'ignore' }).on('error', () => {}).unref(); return true; } catch { return false; }
}

// Claude Code 업데이트 — 이 PC 에 새 터미널 창을 띄워 `claude update` 를 돌린다(진행 · 결과를 사용자가 직접 보게). 창은 끝나도 열어 둔다.
// Windows: cmd 새 창(start) + /k · macOS: Terminal.app 에 do script · 그 밖: x-terminal-emulator(없으면 실패)
function launchClaudeUpdate() {
  const bin = CLAUDE_BIN || 'claude';
  try {
    if (IS_WIN) {
      // start 의 첫 따옴표 인자는 창 제목. cmd /k 뒤 "경로" update — 인자 전체를 node 가 다시 감싸지 않게 그대로 넘긴다
      spawnProcess('cmd.exe', ['/c', 'start', '"Claude Code update"', 'cmd.exe', '/k', `"${bin}" update`], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true }).on('error', () => {}).unref();
    } else if (IS_MAC) {
      const sh = `'${bin.replace(/'/g, `'\\''`)}' update`; // 셸 작은따옴표로 감싼 경로 → AppleScript 문자열 안이라 \ · " 도 이스케이프
      const as = sh.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      spawnProcess('osascript', ['-e', `tell application "Terminal" to do script "${as}"`, '-e', 'tell application "Terminal" to activate'], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
    } else {
      spawnProcess('x-terminal-emulator', ['-e', 'sh', '-c', `'${bin.replace(/'/g, `'\\''`)}' update; exec sh`], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
    }
    return true;
  } catch { return false; }
}

// ---------- 사용자 캐릭터 ----------
// 헤더 👕 에서 올린 그림으로 만든 캐릭터. 브라우저가 여백 자르기·도트 원래 크기 되돌리기를 마친 PNG 를 보내면
// data/characters/<id>.json(이름·단계별 파일·탭 아이콘) + <id>-<단계>-<rev>.png 로 둔다. 단계 0 = 기본(워커·매니저 시작 모습),
// 1~5 = 매니저 성장 단계(비워 두면 바로 앞 단계 그림). 파일 이름에 rev 를 넣어 그림을 바꾸면 주소도 바뀐다 → 오래 캐시해도 된다
const CHAR_DIR = path.join(DATA_DIR, 'characters');
const CHAR_ID = /^c[a-z0-9]{6,20}$/;
const CHAR_FILE = /^(c[a-z0-9]{6,20})-[0-5w]-[a-z0-9]{1,10}\.png$/;
const CHAR_BODY_LIMIT = 16 * 1024 * 1024;
const CHAR_PNG_LIMIT = 2 * 1024 * 1024;
const CHAR_ICON_LIMIT = 64 * 1024;
function readChar(id) {
  try { return JSON.parse(fs.readFileSync(path.join(CHAR_DIR, `${id}.json`), 'utf8')); } catch { return null; }
}
function listChars() {
  let names = [];
  try { names = fs.readdirSync(CHAR_DIR).filter((f) => f.endsWith('.json')); } catch {}
  return names.map((f) => readChar(f.slice(0, -5))).filter(Boolean).sort((a, b) => a.createdAt - b.createdAt);
}
// data:image/png;base64,… → 버퍼. PNG 머리와 크기(IHDR)를 직접 확인한다 — 브라우저가 보낸 가로세로 숫자는 믿지 않는다
function charPng(dataUrl, limit) {
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) return null;
  const buf = Buffer.from(m[1], 'base64');
  if (buf.length > limit || buf.length < 33 || buf.toString('latin1', 1, 4) !== 'PNG' || buf.toString('latin1', 12, 16) !== 'IHDR') return null;
  const w = buf.readUInt32BE(16), h = buf.readUInt32BE(20);
  if (!w || !h || w > 1024 || h > 1024) return null;
  return { buf, w, h };
}
// 만들기(id 없음)·고치기(id). stages[n] — n 은 0~5(매니저 성장 단계, 0 은 기본) · w(워커 그림, 없으면 0 을 같이 쓴다): 새 그림 { data: PNG data URL, pixel: 도트 그림인지 } · null(그 단계 비우기, 0 은 못 비움) · 빠짐(그대로)
function saveChar(id, body) {
  const old = id ? readChar(id) : null;
  if (id && !old) return { code: 404, error: 'not found' };
  const name = String(body.name ?? old?.name ?? '').normalize('NFC').replace(/\s+/g, ' ').trim().slice(0, 30);
  if (!name) return { code: 400, error: 'name' };
  const ch = { id: id || `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, name,
    icon: old?.icon || '', stages: { ...(old?.stages || {}) }, createdAt: old?.createdAt || Date.now() };
  const writes = [], drops = [];
  for (const [k, v] of Object.entries(body.stages || {})) {
    if (!/^([0-5]|w)$/.test(k)) continue;
    if (ch.stages[k]) drops.push(ch.stages[k].file);
    if (v === null) { if (k === '0') return { code: 400, error: 'stage 0' }; delete ch.stages[k]; continue; }
    const png = charPng(v?.data, CHAR_PNG_LIMIT);
    if (!png) return { code: 400, error: `stage ${k}` };
    const file = `${ch.id}-${k}-${Math.random().toString(36).slice(2, 8)}.png`;
    writes.push([file, png.buf]);
    ch.stages[k] = { file, w: png.w, h: png.h, pixel: !!v.pixel };
  }
  if (!ch.stages[0]) return { code: 400, error: 'stage 0' };
  // 탭 아이콘용 머리 그림(64px 안팎) — 목록과 함께 브라우저에 기억해 두고 바로 그리도록 data URL 로 들고 다닌다
  if (body.icon !== undefined) {
    if (!charPng(body.icon, CHAR_ICON_LIMIT)) return { code: 400, error: 'icon' };
    ch.icon = body.icon;
  }
  fs.mkdirSync(CHAR_DIR, { recursive: true });
  for (const [f, b] of writes) fs.writeFileSync(path.join(CHAR_DIR, f), b);
  fs.writeFileSync(path.join(CHAR_DIR, `${ch.id}.json`), JSON.stringify(ch));
  for (const f of drops) fs.rmSync(path.join(CHAR_DIR, f), { force: true });
  return { code: 200, char: ch };
}
function deleteChar(id) {
  const ch = readChar(id);
  if (!ch) return false;
  for (const s of Object.values(ch.stages)) fs.rmSync(path.join(CHAR_DIR, s.file), { force: true });
  fs.rmSync(path.join(CHAR_DIR, `${id}.json`), { force: true });
  return true;
}
function readJsonLimited(req, limit) {
  return new Promise((resolve) => {
    const chunks = []; let size = 0, tooBig = false;
    req.on('data', (c) => { size += c.length; if (size > limit) tooBig = true; else chunks.push(c); });
    req.on('end', () => {
      if (tooBig) return resolve({ tooBig: true });
      try { resolve({ body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') }); } catch { resolve({ body: null }); }
    });
  });
}

// ---------- 결과물 문서 ----------
// 워커가 Write/Edit 로 쓴 문서(html·md·pdf·svg·txt·csv·json 등)를 타임라인에 카드로 보여 주고, 누르면 이 PC 에서는 OS 기본 앱으로,
// 다른 기기(휴대폰 등)에서는 새 탭으로 연다. 코드 소스(js·py 등)·설정(yaml·toml 등)은 넣지 않는다 — 개발 중 Write 로 새 소스를 만들 때마다 결과물로 뜬다.
// Bash 로 스크립트를 돌려 만든 파일(docx·xlsx·png 등 — Write 로는 못 만든다)은 명령·출력에 나온 경로 중 이번 턴에 쓰인 것을 잡는다(trackShellDocs).
// 열어 주는 것은 w.docs 에 기록된 바로 그 파일뿐이다 — 경로는 문서 id 로만 찾는다
const VIDEO_TYPES = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', ogv: 'video/ogg' };
// 파일을 구간 요청(Range: bytes=a-b)대로 보낸다 — <video> 가 앞뒤로 옮겨 보거나, Safari 가 재생을 시작하려면 필요하다
function sendRange(req, res, full, type) {
  const size = fs.statSync(full).size;
  const head = { 'content-type': type, 'accept-ranges': 'bytes', 'cache-control': 'max-age=86400', 'x-content-type-options': 'nosniff' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (!m || (!m[1] && !m[2])) {
    res.writeHead(200, { ...head, 'content-length': size });
    return fs.createReadStream(full).pipe(res);
  }
  let start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2])); // bytes=-N 은 끝에서 N 바이트
  let end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (start >= size || start > end) { res.writeHead(416, { ...head, 'content-range': `bytes */${size}` }); return res.end(); }
  res.writeHead(206, { ...head, 'content-length': end - start + 1, 'content-range': `bytes ${start}-${end}/${size}` });
  return fs.createReadStream(full, { start, end }).pipe(res);
}
const DOC_TYPES = {
  html: 'text/html', htm: 'text/html', md: 'text/plain', markdown: 'text/plain', svg: 'image/svg+xml', pdf: 'application/pdf',
  // 글로 보여 주는 결과물 (json·xml 도 브라우저 뷰어 대신 그대로 글로)
  txt: 'text/plain', text: 'text/plain', log: 'text/plain', csv: 'text/plain', tsv: 'text/plain', json: 'text/plain', jsonl: 'text/plain', xml: 'text/plain',
};
const IMAGE_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp' };
// Bash 로 만든 결과물로 칠 형식 — 스크립트가 만드는 바이너리 문서·그림·영상·압축과 pdf·svg.
// 글 형식(md·json·html 등)은 넣지 않는다: git status 같은 출력에 Edit 로 고친 기존 소스가 찍혀 결과물로 잘못 잡힌다
const SHELL_DOC_EXT = ['pdf', 'svg', 'docx', 'doc', 'xlsx', 'xls', 'pptx', 'ppt', 'hwp', 'hwpx', 'odt', 'ods', 'odp', 'rtf',
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'mp4', 'm4v', 'mov', 'webm', 'zip', '7z'];
const SHELL_DOC_RE = new RegExp(`(["'])([^"'\\n]+?\\.(?:${SHELL_DOC_EXT.join('|')}))\\1|([^\\s"'\`<>|;&()=,]+\\.(?:${SHELL_DOC_EXT.join('|')}))(?!\\w|\\.\\w)`, 'gi'); // 끝에 마침표만 붙은 경로("…\\clip.mp4.")도
// 답 글에 적힌 경로는 글 문서(html · md · txt …)도 결과물로 친다 — 단 작업 폴더 밖(다운로드 폴더 등)에 있을 때만.
// 작업 폴더 안의 html · md 는 프로젝트 소스를 고친 것일 수 있어 빼고(Bash 와 같은 이유), 바이너리 문서 · 그림 · 영상은 위 형식대로
const ANSWER_DOC_RE = new RegExp(SHELL_DOC_RE.source.replaceAll(SHELL_DOC_EXT.join('|'), [...new Set([...SHELL_DOC_EXT, ...Object.keys(DOC_TYPES)])].join('|')), 'gi');
const DOC_KEEP = 50;
const CLAUDE_HOME = path.join(os.homedir(), '.claude');
const docExt = (file) => path.extname(file).slice(1).toLowerCase();
// 카드에 보일 제목: html 은 <title>/<h1>, md 는 첫 # 제목
function docTitle(full) {
  try {
    const head = fs.readFileSync(full, { encoding: 'utf8' }).slice(0, 65536);
    const m = head.match(/<title[^>]*>([^<]{1,200})<\/title>/i) || head.match(/<h1[^>]*>([\s\S]{1,300}?)<\/h1>/i) || head.match(/^#\s+(.{1,200})$/m);
    return m ? m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().slice(0, 120) : '';
  } catch { return ''; }
}
// 결과물로 칠 수 없는 곳: Claude 설정·메모리(~/.claude 아래), 규칙 파일, 이 앱(agent-manager) 자체의 파일(화면 소스 등)
const underDir = (full, dir) => full.toLowerCase().startsWith(dir.toLowerCase() + path.sep);
// 시스템 임시 폴더도 뺀다 — 커밋 메시지·스크립트 같은 작업용 파일이라 결과물이 아니다(macOS 는 /var ↔ /private/var 둘 다)
const TMP_DIRS = [...new Set([os.tmpdir(), (() => { try { return fs.realpathSync.native(os.tmpdir()); } catch { return ''; } })()].filter(Boolean))];
const isDocCandidate = (full) => !underDir(full, CLAUDE_HOME) && !underDir(full, ROOT) && !TMP_DIRS.some((d) => underDir(full, d)) && !/^(CLAUDE|MEMORY)\.md$/i.test(path.basename(full));
function trackDoc(w, ev) {
  if (!['Write', 'Edit', 'MultiEdit'].includes(ev.tool_name)) return false;
  const file = ev.tool_input?.file_path;
  if (typeof file !== 'string' || !DOC_TYPES[docExt(file)]) return false;
  const full = path.resolve(w.cwd || ROOT, file);
  if (!isDocCandidate(full)) return false;
  const id = crypto.createHash('sha1').update(full).digest('hex').slice(0, 12);
  // 결과물은 Write 로 새로 만든 문서에서 시작한다. 원래 있던 파일을 Edit 로 고친 것(웹 프로젝트의 html 소스 등)은
  // 결과물이 아니다 — Write 로 만든 문서를 나중에 Edit 로 고친 건 계속 반영
  if (ev.tool_name !== 'Write' && !(w.docs || []).some((d) => d.id === id)) return false;
  addDoc(w, full, id, ev.tool_name);
  return true;
}
function addDoc(w, full, id, tool) {
  w.docs = (w.docs || []).filter((d) => d.id !== id); // 같은 파일을 다시 고치면 최신 시각으로 옮긴다
  const ext = docExt(full);
  w.docs.push({ id, url: `/docs/${w.id}/${id}`, path: full, name: path.basename(full), title: ext !== 'svg' && DOC_TYPES[ext]?.startsWith('text/') ? docTitle(full) : '', t: Date.now(), tool });
  if (w.docs.length > DOC_KEEP) w.docs.splice(0, w.docs.length - DOC_KEEP);
  saveWorkersSoon();
}
// Bash 로 만든 결과물: 명령·출력에 나온 경로(따옴표 안이나 공백 없는 토큰) 중 이번 턴에 쓰인 파일.
// ls 처럼 경로만 찍힌 기존 파일은 수정 시각으로 거른다
function trackShellDocs(w, ev) {
  if (ev.tool_name !== 'Bash' || !w.turnStartedAt) return false;
  const out = ev.tool_response || {};
  const text = [ev.tool_input?.command, out.stdout, out.stderr].filter((s) => typeof s === 'string').join('\n');
  return trackPathsIn(w, text, ev.cwd, 'Bash');
}
// 턴 끝 답변에 적힌 경로 — 녹화·변환을 PowerShell·MCP 도구·백그라운드로 하면 위 Bash 검사에 안 걸려, 답에 경로만 있고
// 결과물 카드가 안 떴다. 답에 나온 경로 중 이번 턴에 생기거나 바뀐 파일만(Bash 와 같은 형식·시각 조건)
function trackAnswerDocs(w, text) {
  if (!w.turnStartedAt || typeof text !== 'string' || !text) return false;
  return trackExplicitDocs(w, text) | trackPathsIn(w, text, null, '답변', ANSWER_DOC_RE);
}
// 답이 보여 주려고 명시한 파일: ![이름](경로) 전부, `절대경로` 는 바이너리 문서 · 그림 · 영상과 작업 폴더 밖의 글 문서(html · md 등).
// 이번 턴에 바뀌지 않은 파일 · 작업 폴더나 임시 폴더 안 파일도 받되, Claude 설정과 숨김 폴더 · 파일은 막는다
const EXPLICIT_DOC_EXT = new Set([...SHELL_DOC_EXT, ...Object.keys(DOC_TYPES)]);
const ABS_PATH_RE = /^(?:[A-Za-z]:[\\/]|\/|~[\\/]|file:\/\/)/i;
function explicitDocPaths(text) {
  const out = new Set();
  const plain = text.replace(/```[\s\S]*?(?:```|$)/g, '');
  for (const m of plain.replace(/`[^`\n]*`/g, '').matchAll(/!\[[^\]\n]*\]\(\s*(?:<([^>\n]+)>|([^)\s]+))/g)) out.add({ p: m[1] || m[2], any: true });
  for (const m of plain.matchAll(/`([^`\n]{3,400})`/g)) if (ABS_PATH_RE.test(m[1].trim())) out.add({ p: m[1].trim(), any: false });
  return [...out].slice(0, 20);
}
function trackExplicitDocs(w, text) {
  let added = false;
  for (const { p: raw, any } of explicitDocPaths(text.slice(0, 200000))) {
    const ext = docExt(raw.replace(/[?#].*$/, ''));
    if (!EXPLICIT_DOC_EXT.has(ext)) continue;
    let p = raw;
    if (/^file:\/\//i.test(p)) { try { p = fileURLToPath(p); } catch { continue; } }
    const full = path.resolve(w.cwd || ROOT, p.replace(/^~(?=[\\/])/, os.homedir()));
    if (!any && !SHELL_DOC_EXT.includes(ext) && (underDir(full, path.resolve(w.cwd || ROOT)) || underDir(full, ROOT))) continue; // 작업 폴더 안 글 문서는 고친 소스일 수 있다
    if (underDir(full, CLAUDE_HOME) || full.split(/[\\/]/).some((s) => s.length > 1 && s.startsWith('.') && s !== '..')) continue;
    try { if (!fs.statSync(full).isFile()) continue; } catch { continue; }
    const id = crypto.createHash('sha1').update(full).digest('hex').slice(0, 12);
    if (w.docs?.some((d) => d.id === id)) continue;
    addDoc(w, full, id, '답변');
    added = true;
  }
  return added;
}
// 턴 동안 기록에 새로 쓰인 답 덩어리마다 본다 — Stop 훅은 마지막 덩어리만 줘서, 도구를 쓰기 전 중간 답에 적은 경로를 놓쳤다
function trackChatAnswerDocs(w) {
  const tx = w.tx;
  if (!tx?.chat?.length || !w.turnStartedAt) return false;
  const from = w.ansDocGen === tx.chatGen ? w.ansDocRev || 0 : 0;
  w.ansDocGen = tx.chatGen; w.ansDocRev = tx.chatRev;
  let added = false;
  for (const x of tx.chat) if (x.k === 'a' && x.rev > from && x.ts >= w.turnStartedAt - 5000) added = trackAnswerDocs(w, x.text) || added;
  return added;
}
function trackPathsIn(w, text, cwd, tool, re = SHELL_DOC_RE) {
  text = text.slice(0, 200000);
  const found = new Set();
  for (const m of text.matchAll(re)) { found.add(m[2] || m[3]); if (found.size >= 20) break; }
  let added = false;
  for (const raw of found) {
    // ~/… 는 홈, Windows 에서 Git Bash 꼴 /c/Users/… 는 C:/Users/…
    const p = raw.replace(/^~(?=[\\/])/, os.homedir()).replace(/^\/([a-z])\//i, (m, d) => (process.platform === 'win32' ? `${d.toUpperCase()}:/` : m));
    const full = path.resolve(cwd || w.cwd || ROOT, p);
    if (!isDocCandidate(full) || /[\\/](node_modules|\.git)[\\/]/i.test(full)) continue;
    if (!SHELL_DOC_EXT.includes(docExt(full)) && w.cwd && underDir(full, path.resolve(w.cwd))) continue; // 글 문서는 작업 폴더 밖만(위 ANSWER_DOC_RE)
    let st;
    try { st = fs.statSync(full); } catch { continue; }
    if (!st.isFile() || st.mtimeMs < w.turnStartedAt - 5000) continue;
    addDoc(w, full, crypto.createHash('sha1').update(full).digest('hex').slice(0, 12), tool);
    added = true;
  }
  return added;
}
const UPLOAD_LIMIT = 20 * 1024 * 1024;
// 7일 지난 첨부는 정리 (Claude 가 이미 읽어 트랜스크립트에 담겼으므로 원본은 오래 둘 필요 없음)
function cleanupUploads() {
  try {
    // '나중에 할 작업'은 며칠 묵힐 수 있으니, 거기 적힌 이미지는 기간이 지나도 지우지 않는다
    const kept = JSON.stringify(config.memos || {});
    for (const f of fs.readdirSync(UPLOAD_DIR)) {
      const full = path.join(UPLOAD_DIR, f);
      if (kept.includes(f)) continue;
      if (Date.now() - fs.statSync(full).mtimeMs > 7 * 86400_000) fs.unlinkSync(full);
    }
  } catch {}
}
cleanupUploads();
setInterval(cleanupUploads, 6 * 3600_000);

// ---------- 호환용 훅 파일 정리 ----------
// 폴더 정리 전에 띄운 워커는 최상위 hook.mjs 를 훅으로 쓴다. 그런 워커가 하나도 안 남으면 지운다.
const LEGACY_HOOK = path.join(ROOT, 'hook.mjs');
function cleanupLegacyHook() {
  // 다른 data 폴더로 띄운 서버(테스트 등)는 실제 워커 목록을 모르니 건드리지 않는다
  if (process.env.AM_DATA || !fs.existsSync(LEGACY_HOOK)) return;
  const needle = LEGACY_HOOK.replace(/\\/g, '/');
  const inUse = [...workers.values()].some((w) => {
    if (w.status === 'exited') return false;
    try { return fs.readFileSync(path.join(DATA_DIR, `${w.id}.settings.json`), 'utf8').includes(needle); } catch { return false; }
  });
  if (!inUse) { try { fs.unlinkSync(LEGACY_HOOK); console.log(L('호환용 hook.mjs 정리', 'Removed the legacy hook.mjs')); } catch {} }
}
setInterval(cleanupLegacyHook, 60_000);
// 강제 종료된 상태줄 실행이 남긴 고아 프로세스(claude-hud 등) 정리 — orphans.js
setInterval(() => { sweepStatuslineOrphans(DATA_DIR).then((n) => { if (n) console.log(`[statusline] 고아 프로세스 ${n}개 정리`); }).catch(() => {}); }, 60_000);

// ---------- 워커 기록 저장 ----------
// 서버 재시작 후 이름·상태·타임라인·큐 등을 되살리기 위해 data/workers.json 에 저장 (상태가 바뀔 때마다, 1초 묶음)
const WORKERS_PATH = path.join(DATA_DIR, 'workers.json');
// ⏻ '서버 + 워커 모두 종료' 때 켜져 있던 워커 목록 — 다음에 서버를 켜면 그대로 다시 띄운다(지난 세션 이어서). 한 번 쓰면 지운다
const RESTORE_PATH = path.join(DATA_DIR, 'restore-workers.json');
function saveRestoreList() {
  const list = [...workers.values()].filter((w) => w.status !== 'exited')
    .map((w) => ({ name: w.name, cwd: w.cwd, args: w.args || '', permissionMode: w.permissionMode || 'default', sessionId: w.sessionId || null, tx: w.tx?.path || null }));
  try { list.length ? fs.writeFileSync(RESTORE_PATH, JSON.stringify(list, null, 2)) : fs.rmSync(RESTORE_PATH, { force: true }); } catch (e) { console.error('restore list', e.message); }
  return list.length;
}
function restoreWorkers() {
  let list;
  try { list = JSON.parse(fs.readFileSync(RESTORE_PATH, 'utf8')); } catch { return; }
  try { fs.rmSync(RESTORE_PATH, { force: true }); } catch {}
  if (!Array.isArray(list)) return;
  for (const r of list) {
    if (!r?.name || !r.cwd || !fs.existsSync(r.cwd)) continue;
    if ([...workers.values()].some((x) => x.status !== 'exited' && x.name === r.name)) continue; // 이미 살아 있음
    // claude --resume 은 같은 폴더의 세션만 찾는다 — 트랜스크립트가 남아 있고 역할 인자에 따로 --resume/--continue 가 없을 때만 이어 간다
    const resume = r.sessionId && r.tx && fs.existsSync(r.tx) && !/(^|\s)(--resume|-r|--continue|-c)(\s|=|$)/.test(r.args || '') ? r.sessionId : null;
    try {
      const w = spawnWorker({ name: r.name, cwd: r.cwd, args: r.args || '', permissionMode: r.permissionMode, resume });
      pushLog(w, 'status', resume ? `지난번 '서버 + 워커 종료' 때 켜져 있어 다시 띄움 — 지난 세션 이어서 (${resume.slice(0, 8)})` : "지난번 '서버 + 워커 종료' 때 켜져 있어 다시 띄움");
      if (resume) w.seedAt = Date.now();
    } catch (e) { console.error('restore', r.name, e.message); }
  }
}
let saveTimer = null;

function loadSavedWorkers() {
  try { return JSON.parse(fs.readFileSync(WORKERS_PATH, 'utf8')); } catch { return []; }
}

// 워커 기록을 목록에서 지운다(PTY 호스트에도 잊게 하고, 받아 둔 스크린샷도 지움). 대화 기록(transcript)은 그대로
function forgetWorker(w) {
  noteWorkerSession(w);
  // 대기열은 워커에 붙어 있어 기록을 지우면 같이 사라졌다 — 남은 지시는 그 역할의 '나중에 할 작업'으로 옮긴다
  if (w.nowQ?.length) w.queue.unshift(...w.nowQ.splice(0));
  if (w.queue?.length) {
    (config.memos[w.name] ||= []).push(...w.queue.map((text, i) => ({ id: `m${Date.now().toString(36)}${i}${Math.random().toString(36).slice(2, 5)}`, text, createdAt: Date.now() })));
    w.queue = [];
    saveConfig(); // emitState 포함
  }
  for (const id of w.links || []) { const x = workers.get(id); if (x) links.unlink(w, x); }
  hostSend({ op: 'forget', id: w.id });
  workers.delete(w.id);
  chatTexts.delete(w.id);
  leftSent.delete(w.id);
  // 워커 id 를 키로 쓰는 보조 맵들 — 지우지 않으면 워커를 갈아 쓸수록 조금씩 계속 늘었다
  for (const m of [escAt, stuckMisses, retryText]) m.delete(w.id);
  for (const k of statusLineOf.keys()) if (k.startsWith(`${w.id}:`)) statusLineOf.delete(k);
  fs.rmSync(path.join(SHOT_DIR, w.id), { recursive: true, force: true });
}

function saveWorkersNow() {
  clearTimeout(saveTimer); saveTimer = null;
  const list = [...workers.values()].map(({ term, tx, liteCache, ...w }) => ({ ...w, txPath: tx?.path || null, liteCache: tx ? liteOf({ tx, liteCache }) : null }));
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(WORKERS_PATH, JSON.stringify(list)); } catch {}
}

function saveWorkersSoon() { if (!saveTimer) saveTimer = setTimeout(saveWorkersNow, 1000); }

// ---------- HTTP ----------

const STATIC = {
  '/': ['public/index.html', 'text/html; charset=utf-8'],
  '/app.js': ['public/app.js', 'text/javascript; charset=utf-8'],
  '/cliscreen.js': ['public/cliscreen.js', 'text/javascript; charset=utf-8'],
  '/i18n.js': ['public/i18n.js', 'text/javascript; charset=utf-8'],
  '/info-en.js': ['public/info-en.js', 'text/javascript; charset=utf-8'],
  '/characters.js': ['public/characters.js', 'text/javascript; charset=utf-8'],
  '/userreport.js': ['public/userreport.js', 'text/javascript; charset=utf-8'],
  '/growth.js': ['public/growth.js', 'text/javascript; charset=utf-8'],
  '/schedule.js': ['public/schedule.js', 'text/javascript; charset=utf-8'],
  '/directives.js': ['public/directives.js', 'text/javascript; charset=utf-8'],
  '/stash.js': ['public/stash.js', 'text/javascript; charset=utf-8'],
  '/snow.js': ['public/snow.js', 'text/javascript; charset=utf-8'],
  '/mdinput.js': ['public/mdinput.js', 'text/javascript; charset=utf-8'],
  '/richinput.js': ['public/richinput.js', 'text/javascript; charset=utf-8'],
  '/dictate.js': ['public/dictate.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['public/style.css', 'text/css; charset=utf-8'],
  '/vendor/xterm.js': ['node_modules/@xterm/xterm/lib/xterm.js', 'text/javascript'],
  '/vendor/xterm.css': ['node_modules/@xterm/xterm/css/xterm.css', 'text/css'],
  '/vendor/addon-fit.js': ['node_modules/@xterm/addon-fit/lib/addon-fit.js', 'text/javascript'],
  '/vendor/addon-unicode11.js': ['node_modules/@xterm/addon-unicode11/lib/addon-unicode11.js', 'text/javascript'],
  // 마크다운 렌더 — npm 패키지(marked 12.0.2 · dompurify 3.1.6)에서 꺼낸 사본. 업데이트가 npm install 없이 되므로 의존성 대신 저장소에 둔다
  '/vendor/marked.min.js': ['public/vendor/marked.min.js', 'text/javascript'],
  '/vendor/purify.min.js': ['public/vendor/purify.min.js', 'text/javascript'],
  // 채팅 입력칸 서식 보기(richinput.js) — Tiptap 3.33.1(MIT)을 esbuild-wasm 으로 한 파일로 묶은 사본. 켤 때만 불러온다
  '/vendor/tiptap.min.js': ['public/vendor/tiptap.min.js', 'text/javascript'],
};

const BODY_LIMIT = 16 * 1024 * 1024; // 붙여 넣은 긴 글도 넉넉히 — 끝없는 본문으로 메모리를 채우지 못하게만
function readBody(req) {
  return new Promise((resolve) => {
    let b = '', size = 0;
    req.on('data', (c) => { size += c.length; if (size <= BODY_LIMIT) b += c; });
    req.on('end', () => { if (size > BODY_LIMIT) return resolve({}); try { resolve(b ? JSON.parse(b) : {}); } catch { resolve({}); } });
  });
}

function json(res, code, obj) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

const server = http.createServer(async (req, res) => {
  // 이 PC 의 주소로 온 요청만(DNS rebinding 차단), 쓰기는 대시보드 화면이나 토큰을 든 훅 · 상태줄만(CSRF 차단) — auth.js
  if (!hostOk(req.headers.host, PORT)) { res.writeHead(403); return res.end(); }
  if (req.method !== 'GET' && req.method !== 'HEAD' && !callerOk(req, PORT, AUTH_TOKEN)) { res.writeHead(403); return res.end(); }
  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = url.pathname;

  if (req.method === 'GET' && STATIC[p]) {
    const [file, type] = STATIC[p];
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
    return fs.createReadStream(path.join(file.startsWith('node_modules/') ? ROOT : APP_DIR, file)).pipe(res);
  }

  // 사람이 지시에 첨부한 파일 원본(data/uploads) — 입력칸·대기열·나중에 할 작업·타임라인의 첨부 타일용. 따로 복사하지 않고
  // 원본을 그대로 보여 주며, 보관은 기존 정리 규칙(cleanupUploads: 7일, 나중에 할 작업에 적힌 것은 유지)을 따른다.
  // 이름은 /api/upload 가 지은 규칙(시각-난수.확장자 / 시각-난수-원래이름)만 받는다 — 폴더 밖으로 나갈 수 없게
  // 첨부 타일 정리: 화면이 본 업로드 이름 중 7일 정리(cleanupUploads)로 지워진 것을 알려 준다 — 그림은 못 읽으면 스스로 빠지지만
  // 파일 타일(md · zip 등)은 눌러야 404 라 지워진 채 남았다. 이름만 받고 폴더 밖은 보지 않는다
  if (req.method === 'POST' && p === '/api/uploads/gone') {
    const { names } = await readBody(req);
    const gone = (Array.isArray(names) ? names : []).slice(0, 500)
      .filter((n) => typeof n === 'string' && n && path.basename(n) === n && !fs.existsSync(path.join(UPLOAD_DIR, n)));
    return json(res, 200, { gone });
  }
  if (req.method === 'GET' && p.startsWith('/uploads/')) {
    let name = '';
    try { name = decodeURIComponent(p.slice('/uploads/'.length)); } catch {}
    if (!/^\d{14}-[a-z0-9]{1,8}(?:\.[a-z0-9]+|-[\p{L}\p{N}._-]+)$/iu.test(name) && !/^[\w.-]+\.(png|jpe?g|gif|webp|bmp)$/i.test(name)) return json(res, 404, {});
    const full = path.join(UPLOAD_DIR, name);
    if (path.dirname(full) !== UPLOAD_DIR || !fs.existsSync(full)) return json(res, 404, {});
    const ext = docExt(name);
    const img = IMAGE_TYPES[ext];
    // 동영상은 화면의 뷰어(<video>)로 본다 — 예전엔 형식을 몰라 내려받기로 갔다. 탐색·Safari 재생에는 구간 요청(Range)이 필요하다
    const video = VIDEO_TYPES[ext];
    if (video) return sendRange(req, res, full, video);
    const textLike = /^(txt|log|csv|tsv|json|jsonl|ya?ml|toml|ini|xml|js|mjs|cjs|ts|tsx|jsx|py|rb|go|rs|java|kt|c|h|cpp|cs|sh|ps1|bat|sql|css|scss|diff|patch)$/.test(ext);
    const type = img || DOC_TYPES[ext] || (textLike ? 'text/plain' : null);
    // 이미지가 아닌 것: html·svg 의 스크립트가 관제 화면과 같은 출처로 돌지 않게 샌드박스(결과물 문서와 같은 방식, pdf 는 뷰어 때문에 제외).
    // 브라우저가 못 보여 주는 형식은 내려받기로
    const orig = name.replace(/^\d{14}-[a-z0-9]{1,8}-/i, '');
    res.writeHead(200, {
      'content-type': type ? (type.startsWith('text/') || ext === 'svg' ? `${type}; charset=utf-8` : type) : 'application/octet-stream',
      'cache-control': 'max-age=86400', 'x-content-type-options': 'nosniff',
      ...(img || ext === 'pdf' ? {} : { 'content-security-policy': 'sandbox allow-scripts allow-popups allow-modals allow-downloads' }),
      ...(type ? {} : { 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(orig)}` }),
    });
    return fs.createReadStream(full).pipe(res);
  }

  // 도구 결과 캡처 (drainShots 가 저장한 파일). 이름 규칙 밖의 경로는 받지 않는다
  if (req.method === 'GET' && p.startsWith('/shots/')) {
    const [, , id, name] = p.split('/');
    if (!/^[\w-]+$/.test(id || '') || !/^[\w-]+\.(png|jpg|gif|webp)$/.test(name || '')) return json(res, 404, {});
    const full = path.join(SHOT_DIR, id, name);
    if (!fs.existsSync(full)) return json(res, 404, {});
    const ext = name.split('.').pop();
    res.writeHead(200, { 'content-type': `image/${ext === 'jpg' ? 'jpeg' : ext}`, 'cache-control': 'max-age=86400' });
    return fs.createReadStream(full).pipe(res);
  }

  // 워커가 쓴 결과물 문서 (trackDoc 이 기록한 파일만). html·svg 는 스크립트가 관제 화면과 같은 출처로 돌지 않게
  // 샌드박스(고유 출처 없음)로 연다. pdf 는 샌드박스면 브라우저 뷰어가 막혀서 그대로
  if (req.method === 'GET' && p.startsWith('/docs/')) {
    const [, , wid, id] = p.split('/');
    const d = workers.get(wid)?.docs?.find((x) => x.id === id);
    let ok = false;
    try { ok = !!d && fs.statSync(d.path).isFile(); } catch {}
    if (!ok) return json(res, 404, { error: '문서가 없습니다 (지워졌거나 옮겨짐)' });
    const ext = docExt(d.path);
    if (VIDEO_TYPES[ext]) return sendRange(req, res, d.path, VIDEO_TYPES[ext]);
    // 브라우저가 못 보여 주는 형식(docx 등)은 내려받기 — 이 PC 에서는 화면이 OS 기본 앱으로 열고(/api/docs/…/open), 여기는 다른 기기에서만 온다
    const img = IMAGE_TYPES[ext], type = img || DOC_TYPES[ext];
    res.writeHead(200, {
      'content-type': !type ? 'application/octet-stream' : type.startsWith('text/') || ext === 'svg' ? `${type}; charset=utf-8` : type,
      'cache-control': 'no-cache', 'x-content-type-options': 'nosniff',
      ...(img || ext === 'pdf' ? {} : { 'content-security-policy': 'sandbox allow-scripts allow-popups allow-modals allow-downloads' }),
      ...(type ? {} : { 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(d.name)}` }),
    });
    return fs.createReadStream(d.path).pipe(res);
  }

  if (req.method === 'POST' && p === '/band') {
    const w = workers.get(url.searchParams.get('w')), rows = (await readBody(req))?.rows;
    // 막대 줄 { plugin, tree } — 채팅 입력칸 위에 그린다(app.js chatBand). 바뀐 것만 오지만 큰 트리는 거른다
    if (w && Array.isArray(rows)) { const band = JSON.stringify(rows).length < 50_000 ? rows : []; if (JSON.stringify(band) !== JSON.stringify(w.band || [])) { w.band = band; emitState(); } }
    return json(res, 200, {});
  }
  if (req.method === 'POST' && p === '/statusline') {
    onStatusLine(await readBody(req), url.searchParams.get('w'));
    return json(res, 200, {});
  }

  if (req.method === 'POST' && p === '/hook') {
    const w = workers.get(url.searchParams.get('w'));
    const ev = await readBody(req);
    if (process.env.AM_DEBUG) fs.appendFileSync(path.join(DATA_DIR, 'hook-debug.jsonl'), JSON.stringify({ w: url.searchParams.get('w'), ...ev }) + '\n');
    if (!w) return json(res, 200, {});
    return onHook(w, ev, res);
  }

  if (req.method === 'GET' && p === '/api/state') return json(res, 200, publicState());

  // 업데이트 다시 확인 (화면의 업데이트 아이콘) — 결과는 상태 방송으로 간다
  if (req.method === 'POST' && p === '/api/updates/check') { updates.check(); return json(res, 200, { ok: true }); }
  // 릴리즈 노트 전체(최신 → 과거) — 업데이트 창의 '릴리즈 노트 보기'
  if (req.method === 'GET' && p === '/api/releases') return json(res, 200, await updates.releases());
  if (req.method === 'GET' && p === '/api/claude-notes') return json(res, 200, await updates.claudeNotes());

  // 채팅에서 답하기: { id, answers: { 질문 글: 답 } } 또는 { id, cli: true }(터미널로 넘김). 이미 풀린 질문이면 409
  const qm = req.method === 'POST' && p.match(/^\/api\/workers\/(W\d+)\/answer$/);
  if (qm) {
    const a = asks.get(qm[1]), body = await readBody(req);
    if (!a || a.id !== body.id) return json(res, 409, { error: '이미 답했거나 사라진 질문입니다' });
    if (body.cli) { releaseAsk(qm[1]); return json(res, 200, { ok: true }); }
    if (a.kind === 'plan') { // { approve: true } 또는 { feedback }
      const fb = String(body.feedback || '').trim().slice(0, 4000);
      if (!body.approve && !fb) return json(res, 400, { error: '고칠 점을 적어 주세요' });
      releaseAsk(qm[1], body.approve ? { approve: true } : { feedback: fb });
      return json(res, 200, { ok: true });
    }
    const qs = new Set(a.input.questions.map((x) => x.question)), ans = {};
    for (const [k, v] of Object.entries(body.answers || {})) if (qs.has(k) && typeof v === 'string' && v.trim()) ans[k] = v.trim().slice(0, 2000);
    if (Object.keys(ans).length !== qs.size) return json(res, 400, { error: '모든 질문에 답해 주세요' });
    releaseAsk(qm[1], ans);
    return json(res, 200, { ok: true });
  }
  // 채팅 카드에서 CLI 선택창 조작(screens.js). 화면이 바뀌어 누르지 않았으면 { error } 를 200 으로 — 카드가 안내한다
  const scm = req.method === 'POST' && p.match(/^\/api\/workers\/(W\d+)\/screen$/);
  if (scm) {
    const w = workers.get(scm[1]), body = await readBody(req);
    if (!w || w.status === 'exited') return json(res, 404, { error: 'no worker' });
    return json(res, 200, { screen: await screens.act(w, body) });
  }
  // 채팅 입력칸 / 자동 완성 — 그 워커의 작업 폴더 기준 명령 목록(slashcmds.js)
  const sm = req.method === 'GET' && p.match(/^\/api\/workers\/(W\d+)\/commands$/);
  if (sm) {
    const w = workers.get(sm[1]);
    if (!w) return json(res, 404, { error: '워커가 없습니다' });
    return json(res, 200, { commands: slashCommands(w.cwd, CLAUDE_BIN) });
  }
  // 채팅 보기: 트랜스크립트에서 모은 대화 목록. gen 이 같으면 since(rev) 뒤에 생기거나 바뀐 것만, 다르면(새 세션·다시 읽음) 전부
  const cm = req.method === 'GET' && p.match(/^\/api\/workers\/(W\d+)\/chat$/);
  if (cm) {
    const w = workers.get(cm[1]);
    if (!w) return json(res, 404, { error: '워커가 없습니다' });
    const tx = warmProfile(w), gen = chatGenOf(tx);
    if (!gen) return json(res, 200, { gen: null, rev: 0, full: true, items: [] });
    const q = url.searchParams, since = Number(q.get('since')) || 0;
    const full = q.get('gen') !== gen;
    const items = (full ? tx.chat : tx.chat.filter((x) => x.rev > since)).map((x) => chatRestore(w, x));
    return json(res, 200, { gen, rev: tx.chatRev, full, items });
  }

  // 채팅 보기: 답 속 그림(chatImageFile 이 답에 적힌 경로인지 확인)
  const ci = req.method === 'GET' && p.match(/^\/api\/workers\/(W\d+)\/chat-image$/);
  if (ci) {
    const full = chatImageFile(workers.get(ci[1]), url.searchParams.get('src'));
    if (!full) return json(res, 404, { error: '그림이 없습니다' });
    res.writeHead(200, { 'content-type': IMAGE_TYPES[docExt(full)], 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' });
    return fs.createReadStream(full).pipe(res);
  }

  if (req.method === 'POST' && p === '/api/workers') {
    const body = await readBody(req);
    const s = body.resume ? resumableSession(String(body.name || '').trim(), body.cwd, body.args || '') : null;
    const w = spawnWorker({ ...body, resume: s?.id || null });
    if (s) { pushLog(w, 'status', `지난 세션 이어서 시작 (${s.id.slice(0, 8)})`); w.seedAt = Date.now(); }
    if (body.save) upsertProfile({ ...body, cwd: w.cwd });
    return json(res, 200, { id: w.id, resumed: !!s });
  }

  if (req.method === 'POST' && p === '/api/claude-update') return json(res, 200, { ok: launchClaudeUpdate() });

  if (req.method === 'POST' && p === '/api/profiles/rename') {
    const { from, name } = await readBody(req);
    const r = renameRole(from, name, null);
    return json(res, r.error ? 409 : 200, r);
  }

  // 채팅 답 고정(📌) — op: add { wid, key, ts, text } · remove { id }. 워커 이름·세션·시작 시각은 서버가 붙인다(워커가 이미 없으면 비움)
  if (req.method === 'POST' && p === '/api/pins') {
    const { op, wid, key, ts, text, id } = await readBody(req);
    if (op === 'add') {
      const w = workers.get(wid);
      const r = pins.add({ wid, key, ts, text, sessionId: w?.sessionId, name: w?.name, workerStartedAt: w?.startedAt });
      if (r.error) return json(res, 400, r);
      if (!r.dup) emitState();
      return json(res, 200, r);
    }
    if (op === 'remove') { if (pins.remove(id)) emitState(); return json(res, 200, { ok: true }); }
    return json(res, 400, { error: 'op 는 add · remove' });
  }
  const pg = req.method === 'GET' && p.match(/^\/api\/pins\/([\w]+)$/);
  if (pg) {
    const pin = pins.get(pg[1]);
    return pin ? json(res, 200, pin) : json(res, 404, { error: '고정한 답이 없습니다' });
  }

  // 기판 칩 순서 — 역할 이름 기준이라 서버를 다시 켜도, 대기실 슬롯↔워커 전환에도 자리가 유지된다
  // 메모(Backlog): 역할별로 적어 두는 할 일 목록. 자동 실행되지 않고, ▶ 를 누른 항목만 채팅 '바로 전송'과 같게 보낸다(작업 중이면 작업 사이에 끼워 넣음)
  if (req.method === 'POST' && p === '/api/memos') {
    const body = await readBody(req);
    const { role, op, text, id, workerId, to } = body;
    if (!role) return json(res, 400, { error: 'role 필요' });
    const list = (config.memos[role] ||= []);
    if (op === 'add' && String(text || '').trim()) list.push({ id: `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, text: String(text).trim(), createdAt: Date.now() });
    if (op === 'remove') config.memos[role] = list.filter((m) => m.id !== id);
    if (op === 'edit') {
      const m = list.find((x) => x.id === id);
      if (!m) return json(res, 404, { error: '수정할 작업이 없습니다' });
      if (!String(text || '').trim()) return json(res, 400, { error: '내용이 비었습니다 (지우려면 ✕)' });
      m.text = String(text).trim();
    }
    if (op === 'send') {
      const m = list.find((x) => x.id === id), w = workers.get(workerId);
      if (!m || !w) return json(res, 404, { error: '메모나 워커가 없습니다' });
      if (w.status === 'exited') return json(res, 409, { error: '종료된 워커에는 지시할 수 없습니다' });
      const r = await sendNow(w, m.text);
      // CLI 에 쓰던 글이 있는 등 보내지 못했으면 메모를 그대로 둔다
      if (r.rejected) return json(res, 409, { error: r.rejected === 'starting' ? '워커가 아직 시작 중이라 보내지 못했습니다' : r.rejected === 'blocked' ? 'CLI 가 입력 대기 화면이 아니어서 보내지 못했습니다' : 'CLI 입력창에 쓰던 글이 있어 보내지 못했습니다' + (r.seen ? ` [감지: "${r.seen}"]` : '') });
      config.memos[role] = list.filter((x) => x.id !== id);
    }
    // 다른 역할로 옮기기: 워커 카드(대기실 슬롯 포함)에 끌어다 놓으면 그 역할 목록 끝으로 간다
    if (op === 'move') {
      const m = list.find((x) => x.id === id);
      if (!m || !to || to === role) return json(res, 404, { error: '옮길 작업이 없습니다' });
      config.memos[role] = list.filter((x) => x.id !== id);
      (config.memos[to] ||= []).push(m);
    }
    // 같은 목록 안에서 순서 바꾸기(끌어 놓기) — 화면이 본 순서(ids). 그사이 생긴 항목은 뒤에 그대로 둔다
    if (op === 'reorder' && Array.isArray(body.ids)) {
      const rank = new Map(body.ids.map((x, i) => [String(x), i]));
      config.memos[role] = [...list].sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity));
    }
    if (!config.memos[role]?.length) delete config.memos[role];
    saveConfig();
    return json(res, 200, { ok: true });
  }

  if (req.method === 'POST' && p === '/api/order') {
    const { order } = await readBody(req);
    if (Array.isArray(order)) { config.order = [...new Set(order.map(String))].slice(0, 200); saveConfig(); }
    return json(res, 200, { ok: true });
  }

  // 대기실 카드를 휴지통에: 저장된 역할과, 그 카드 뒤에 숨어 있던 같은 이름의 종료된 워커 기록을 함께 지운다
  // (역할만 지우면 숨어 있던 기록이 '종료됨' 카드로 드러났다). 실행 중인 같은 이름 워커는 건드리지 않는다
  if (req.method === 'POST' && p === '/api/profiles/delete') {
    const { name } = await readBody(req);
    config.profiles = config.profiles.filter((x) => x.name !== name);
    delete config.sessions[name];
    saveConfig();
    const gone = [...workers.values()].filter((w) => w.name === name && w.status === 'exited');
    for (const w of gone) forgetWorker(w);
    if (gone.length) emitState();
    return json(res, 200, { ok: true, removed: gone.map((w) => w.id) });
  }

  // 파일 첨부: 브라우저는 보안상 드롭한 파일의 원래 경로를 모르므로, 받은 내용을 data/uploads 에 저장하고
  // 그 절대 경로를 돌려준다. 이 경로를 프롬프트에 넣으면 Claude Code 가 이미지는 이미지로 첨부하고(터미널에 파일을 끌어다 놓은 것과 같음),
  // 그 밖의 파일은 경로로 받아 Read 로 읽는다. 이미지가 아닌 파일은 Claude 가 알아보게 원래 이름을 살려 둔다
  if (req.method === 'POST' && p === '/api/upload') {
    const type = String(req.headers['content-type'] || '').split(';')[0];
    let orig = '';
    try { orig = decodeURIComponent(String(req.headers['x-file-name'] || '')); } catch {}
    const imgExt = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }[type];
    // 경로에 띄어쓰기·따옴표가 들어가면 프롬프트에서 경로가 끊기므로 글자·숫자·. - _ 만 남긴다(한글 포함)
    const safe = path.basename(orig).normalize('NFC').replace(/[^\p{L}\p{N}._-]+/gu, '_').replace(/^[._]+/, '').slice(-80);
    const chunks = []; let size = 0, tooBig = false;
    req.on('data', (c) => { size += c.length; if (size > UPLOAD_LIMIT) tooBig = true; else chunks.push(c); });
    req.on('end', () => {
      if (tooBig) return json(res, 413, { error: '20MB 를 넘는 파일은 첨부할 수 없습니다' });
      fs.mkdirSync(UPLOAD_DIR, { recursive: true });
      const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
      const base = `${stamp}-${Math.random().toString(36).slice(2, 7)}`;
      // 이미지는 기존 이름 규칙 그대로(타임라인 썸네일 /uploads/ 가 이 규칙으로 찾는다)
      const file = path.join(UPLOAD_DIR, imgExt ? `${base}.${imgExt}` : `${base}-${safe || 'file'}`);
      fs.writeFileSync(file, Buffer.concat(chunks));
      json(res, 200, { path: file });
    });
    return;
  }

  // 테마 배경 사진(theme.json photo: true 인 테마의 꾸미기 메뉴에서 올림) — 첨부(data/uploads, 7일 정리)와 따로 data/theme-photos 에 두고
  // 최근 12장만 남긴다. 어떤 사진을 쓰는지는 브라우저가 기억한다(am.skin.photo)
  if (req.method === 'POST' && p === '/api/theme-photo') {
    const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }[String(req.headers['content-type'] || '').split(';')[0]];
    if (!ext) { req.resume(); return json(res, 415, { error: '그림(png · jpg · gif · webp)만 올릴 수 있습니다' }); }
    const chunks = []; let size = 0, tooBig = false;
    req.on('data', (c) => { size += c.length; if (size > UPLOAD_LIMIT) tooBig = true; else chunks.push(c); });
    req.on('end', () => {
      if (tooBig) return json(res, 413, { error: '20MB 를 넘는 파일은 첨부할 수 없습니다' });
      fs.mkdirSync(THEME_PHOTO_DIR, { recursive: true });
      const name = `${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}-${crypto.randomBytes(4).toString('hex')}.${ext}`;
      fs.writeFileSync(path.join(THEME_PHOTO_DIR, name), Buffer.concat(chunks));
      try { for (const old of fs.readdirSync(THEME_PHOTO_DIR).filter((n) => THEME_PHOTO_RE.test(n)).sort().reverse().slice(12)) fs.unlinkSync(path.join(THEME_PHOTO_DIR, old)); } catch {}
      json(res, 200, { url: `/theme-photos/${name}` });
    });
    return;
  }
  if (req.method === 'GET' && p.startsWith('/theme-photos/')) {
    const name = p.slice('/theme-photos/'.length), full = path.join(THEME_PHOTO_DIR, name);
    if (!THEME_PHOTO_RE.test(name) || !fs.existsSync(full)) return json(res, 404, {});
    res.writeHead(200, { 'content-type': IMAGE_TYPES[docExt(name)], 'cache-control': 'max-age=31536000, immutable' }); // 이름이 내용마다 새로 지어져 바뀌지 않는다
    return fs.createReadStream(full).pipe(res);
  }

  // 사용자 테마 — 목록, 테마 폴더 안 파일(theme.css · 그림 · 글꼴)
  if (req.method === 'GET' && p === '/api/themes') return json(res, 200, { themes: listThemes(), dir: THEME_DIR });
  if (req.method === 'GET' && p === '/api/term-schemes') return json(res, 200, wtSchemes());
  // 하루 요약 카드 — GET: 내용(?date= 없으면 마지막), POST seen: 읽음 표시, POST build: 지금 만들기(오늘 것을 다시 만든다)
  if (req.method === 'GET' && p === '/api/daily') return json(res, 200, roleStats.getDaily(url.searchParams.get('date')) || { none: true });
  if (req.method === 'POST' && p === '/api/daily/seen') {
    const body = await readBody(req);
    if (roleStats.seenDaily(String(body.date || ''))) emitState();
    return json(res, 200, { ok: true });
  }
  if (req.method === 'POST' && p === '/api/daily/build') return json(res, 200, tickDaily(true));
  // 작업 지시 — op: add | edit | remove | role(한 역할에 붙이기/떼기 { role, on }) | reorder({ ids })
  if (req.method === 'POST' && p === '/api/directives') {
    const body = await readBody(req);
    const list = config.directives;
    const i = list.findIndex((x) => x.id === body.id);
    if (body.op === 'add' || body.op === 'edit') {
      if (body.op === 'edit' && i < 0) return json(res, 404, { error: '없는 헤더입니다' });
      if (body.op === 'add' && list.length >= directives.LIMIT) return json(res, 400, { error: '헤더가 너무 많습니다' });
      // 같은 추천을 또 넣으면(응답이 늦어 여러 번 누름 등) 새로 만들지 않고 있는 항목에 역할만 더한다
      const same = body.op === 'add' && body.preset && list.find((x) => x.preset === body.preset);
      if (same) { for (const r of body.roles || []) directives.setRole(same, String(r), true); saveConfig(); return json(res, 200, { ok: true, id: same.id }); }
      const r = directives.cleanDirective(body, body.op === 'edit' ? list[i] : undefined);
      if (r.error) return json(res, 400, { error: r.error });
      if (body.op === 'edit') list[i] = r.d; else list.push(r.d);
      saveConfig();
      return json(res, 200, { ok: true, id: r.d.id });
    }
    if (body.op === 'reorder' && Array.isArray(body.ids)) {
      const rank = new Map(body.ids.map((x, k) => [String(x), k]));
      list.sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity));
      saveConfig();
      return json(res, 200, { ok: true });
    }
    if (i < 0) return json(res, 404, { error: '없는 헤더입니다' });
    if (body.op === 'remove') list.splice(i, 1);
    else if (body.op === 'role' && String(body.role || '').trim()) directives.setRole(list[i], String(body.role).trim(), Boolean(body.on));
    else return json(res, 400, { error: 'op' });
    saveConfig();
    return json(res, 200, { ok: true });
  }
  // 예약 · 반복 실행 — op: add | edit | remove | toggle | run(지금 한 번)
  if (req.method === 'POST' && p === '/api/schedules') {
    const body = await readBody(req);
    const list = config.schedules;
    const i = list.findIndex((x) => x.id === body.id);
    if (body.op === 'add' || body.op === 'edit') {
      if (body.op === 'edit' && i < 0) return json(res, 404, { error: '없는 예약입니다' });
      const r = cleanSchedule(body, body.op === 'edit' ? list[i] : undefined);
      if (r.error) return json(res, 400, { error: r.error });
      if (body.op === 'edit') list[i] = r.s; else list.push(r.s);
      saveConfig();
      return json(res, 200, { ok: true, id: r.s.id });
    }
    if (i < 0) return json(res, 404, { error: '없는 예약입니다' });
    const x = list[i];
    if (body.op === 'remove') list.splice(i, 1);
    else if (body.op === 'toggle') {
      x.enabled = !x.enabled; x.retries = 0; x.pendingSince = null; // 끄면 미뤄 둔 회차도 버린다
      x.nextRun = x.enabled ? nextRunOf(x) : null;
      if (x.enabled && !x.nextRun) { x.enabled = false; saveConfig(); return json(res, 400, { error: '지난 시각입니다 — 시각을 고쳐 주세요' }); }
    } else if (body.op === 'run') return json(res, 200, { ok: true, result: await scheduler.fire(x, true) });
    else return json(res, 400, { error: 'op' });
    saveConfig();
    return json(res, 200, { ok: true });
  }
  if (req.method === 'GET' && p === '/api/user-profile') return json(res, 200, userProfile.report());
  // AI 코치 리포트 — GET: 기간별 마지막 결과 + 지금 돌고 있는지 + 보낼 요청 글 수, POST: 새로 분석(1분 안팎, 끝날 때 응답)
  if (req.method === 'GET' && p === '/api/user-profile/llm') {
    const days = Number(url.searchParams.get('days') ?? 30) || 0; // 0 = 전체
    return json(res, 200, { byDays: userProfile.lastLlm(), busy: userProfile.llmBusy(), count: userProfile.llmCount(days) });
  }
  if (req.method === 'POST' && p === '/api/user-profile/llm') {
    const body = await readBody(req);
    const r = await userProfile.llmRun({ days: Number(body.days) || 0, lang: body.lang === 'en' ? 'en' : 'ko', claudeBin: CLAUDE_BIN });
    return json(res, r.error ? 500 : 200, r);
  }
  if (req.method === 'POST' && p === '/api/voicecall') {
    const body = await readBody(req);
    const save = (call) => { config.voice = cleanVoice({ ...config.voice, call: { ...config.voice.call, ...call } }); saveConfig(); voiceCall.configure(config.voice.call); if (config.voice.call.enabled && config.voice.call.sound) warmCue(); };
    if (body.op === 'check') return json(res, 200, await voiceCall.check());
    if (body.op === 'install') {
      const r = await voiceCall.install();
      if (r.ok) save({ enabled: true });
      return json(res, 200, r);
    }
    if (body.op === 'enable' || body.op === 'disable') { save({ enabled: body.op === 'enable' }); if (body.op === 'enable') voiceNotifyTest(); return json(res, 200, voiceCall.public()); }
    if (body.op === 'notifyTest') { voiceNotifyTest(true); return json(res, 200, { ok: true }); }
    if (body.op === 'notifySettings') { openNotifySettings(); return json(res, 200, { ok: true }); }
    if (body.op === 'name') { save({ name: String(body.name || '') }); return json(res, 200, voiceCall.public()); }
    if (body.op === 'backlog') { const w = workers.get(String(body.id || '')); if (w) voiceBacklog(w); return json(res, 200, { ok: Boolean(w) }); } // 번호 이동 뒤 '백로그' — 화면이 그 워커로 부른다
    if (body.op === 'cancelWait') { voiceCall.cancelWait(); broadcast({ type: 'voiceCall', waitEnd: true }); return json(res, 200, { ok: true }); }
    if (body.op === 'listen') { save({ listen: String(body.words || '').split(',').map((x) => x.trim()).filter(Boolean) }); return json(res, 200, { ...voiceCall.public(), listen: config.voice.call.listen }); }
    if (body.op === 'lang') { if ((body.lang === 'en' ? 'en' : 'ko') !== config.voice.call.lang) save({ lang: body.lang }); return json(res, 200, { lang: config.voice.call.lang }); } // 화면 언어를 따라 인식한다
    if (body.op === 'notify') { save({ notify: Boolean(body.on) }); if (body.on) voiceNotifyTest(); return json(res, 200, voiceCall.public()); }
    // 화면이 번호 이동 등 말로 시킨 일을 마치고 결과를 알린다 — 소리 · OS 알림은 서버가 낸다
    // 탭이 여러 개면 탭마다 같은 결과를 알려 온다 — 2초 안의 같은 글은 한 번만
    if (body.op === 'feedback') {
      const text = String(body.text || '').slice(0, 120);
      if (text !== voiceFbLast.text || Date.now() - voiceFbLast.at > 2000) voiceFeedback(body.ok ? 'ok' : 'fail', text);
      voiceFbLast = { text, at: Date.now() };
      return json(res, 200, { ok: true });
    }
    if (body.op === 'sound') { save({ sound: Boolean(body.on) }); return json(res, 200, voiceCall.public()); }
    if (body.op === 'uninstall') { voiceCall.uninstall(); save({ enabled: false }); return json(res, 200, voiceCall.public()); }
    return json(res, 400, { error: 'op' });
  }
  if (req.method === 'POST' && p === '/api/voice-config') {
    const body = await readBody(req);
    config.voice = cleanVoice({ ...config.voice, ...(Array.isArray(body.endWords) ? { endWords: body.endWords } : {}) });
    saveConfig();
    return json(res, 200, config.voice);
  }
  if (req.method === 'POST' && p === '/api/voice') {
    const body = await readBody(req);
    const w = workers.get(String(body.id || ''));
    if (!w || w.status === 'exited') return json(res, 404, { error: 'gone' });
    if (body.action === 'state') return json(res, 200, await voiceScreen(w));
    if (body.action === 'cancel') { // CLI 는 Esc 로 녹음을 끊으면 받아 적던 글도 버린다 — 끊기 전에 읽어 돌려준다
      const v = await voiceScreen(w);
      if (v.rec) { voiceStopAt.set(w.id, Date.now()); w.term.write('\x1b'); }
      return json(res, 200, { rec: false, text: v.text });
    }
    if (body.cue) voiceFromCall.set(w.id, String(body.name || '').slice(0, 40));
    const r = await voiceToggle(w);
    if (body.cue && !r.rec) voiceFromCall.delete(w.id);
    if (body.cue) voiceFeedback(r.rec ? 'ok' : 'fail', r.rec ? 'rec' : 'recFail', {}, w); // 말로 번호 이동 뒤 받아쓰기를 켤 때(화면이 부른다)
    return json(res, r.error ? 409 : 200, r);
  }
  if (req.method === 'POST' && p === '/api/themes') {
    const { id } = await readBody(req);
    const r = createTheme(String(id || '').trim());
    return json(res, r.code, r.theme ? { theme: r.theme, dir: path.join(THEME_DIR, r.theme.id) } : { error: r.error });
  }
  if (req.method === 'POST' && p === '/api/themes/open') return json(res, 200, { ok: openThemeDir() });
  if (req.method === 'GET' && p.startsWith('/themes/')) {
    let rel; try { rel = decodeURIComponent(p.slice('/themes/'.length)); } catch { return json(res, 404, {}); }
    const f = themeFile(rel);
    if (!f) return json(res, 404, {});
    res.writeHead(200, { 'content-type': f.type, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' });
    return fs.createReadStream(f.full).pipe(res);
  }

  // 사용자 캐릭터 — 목록 · 만들기 · 고치기 · 지우기, 그림 파일
  if (p === '/api/characters' || p.startsWith('/api/characters/')) {
    const id = p.slice('/api/characters/'.length);
    if (req.method === 'GET' && p === '/api/characters') return json(res, 200, { characters: listChars() });
    if (p !== '/api/characters' && !CHAR_ID.test(id)) return json(res, 404, {});
    if (req.method === 'DELETE' && id) return json(res, deleteChar(id) ? 200 : 404, {});
    if ((req.method === 'POST' && !id) || (req.method === 'PUT' && id)) {
      const { body, tooBig } = await readJsonLimited(req, CHAR_BODY_LIMIT);
      if (tooBig) return json(res, 413, { error: 'too big' });
      if (!body) return json(res, 400, { error: 'json' });
      const r = saveChar(id || null, body);
      return json(res, r.code, r.char ? { char: r.char } : { error: r.error });
    }
    return json(res, 405, {});
  }
  if (req.method === 'GET' && p.startsWith('/characters/')) {
    const name = p.slice('/characters/'.length);
    if (!CHAR_FILE.test(name)) return json(res, 404, {});
    const full = path.join(CHAR_DIR, name);
    if (!fs.existsSync(full)) return json(res, 404, {});
    res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' });
    return fs.createReadStream(full).pipe(res);
  }

  if (req.method === 'POST' && p === '/api/restart') {
    json(res, 200, { ok: true });
    console.log(L('브라우저에서 서버 재시작 요청', 'Server restart requested from the browser'));
    restartSelf();
    return;
  }
  // git pull 안내 띠의 '업데이트': git pull --ff-only → 받은 게 있으면 서버 재시작(워커는 PTY 호스트에서 계속 돈다).
  // 작업 중인 워커가 있으면 거절 — 턴 도중에 훅 · 스크립트가 바뀌지 않게. 의존성이 바뀌면 재시작하지 않고 npm install 을 안내
  if (req.method === 'POST' && p === '/api/self-update') {
    if ([...workers.values()].some((w) => w.status === 'working')) return json(res, 409, { error: 'busy' });
    const r = await updates.pull();
    json(res, 200, r);
    console.log(L(`브라우저에서 업데이트 요청 — ${JSON.stringify(r)}`, `Update requested from the browser: ${JSON.stringify(r)}`));
    if (r.ok && r.changed && !r.deps) restartSelf();
    else updates.check();
    return;
  }

  // 브라우저의 ⏻ 버튼: 서버만 끄거나(워커는 호스트에서 계속 돎) 워커까지 모두 끈다
  if (req.method === 'POST' && p === '/api/shutdown') {
    const { workers: alsoWorkers } = await readBody(req);
    json(res, 200, { ok: true });
    console.log(alsoWorkers ? L('브라우저에서 종료 요청 (워커 포함)', 'Shutdown requested from the browser (including workers)') : L('브라우저에서 종료 요청 (서버만)', 'Shutdown requested from the browser (server only)'));
    if (alsoWorkers) { saveRestoreList(); hostSend({ op: 'shutdown' }); } // 켜져 있던 워커는 다음 시작 때 다시 띄운다
    setTimeout(shutdown, 300);
    return;
  }

  // 헤더 ⚠(Chrome 이 아닌 브라우저): 이 대시보드를 설치된 Chrome 으로 연다 — 주소는 서버가 정한다
  if (req.method === 'POST' && p === '/api/open-chrome') {
    // 지금 접속한 주소(localhost 등)로 연다 — 주소가 다르면 Chrome 쪽 저장값(언어·패널 폭 등)이 따로 논다. 이 PC 주소만 허용
    const host = /^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(req.headers.host || '') ? req.headers.host : `${HOST}:${PORT}`;
    const ok = openInChrome(`http://${host}/`);
    return json(res, 200, { ok });
  }

  if (req.method === 'POST' && p === '/api/pick-folder') {
    const { start } = await readBody(req);
    return json(res, 200, { path: await pickFolder(start) });
  }

  // 뷰어(캡처·첨부·결과물)의 'OS 앱으로 열기' · '파일 위치 열기' — 화면이 보여 주던 주소를 이 PC 의 파일로 되돌린다.
  // 결과물(trackDoc 기록) · 첨부(data/uploads) · 캡처(data/shots) 만, 각 GET 경로와 같은 검사로
  if (req.method === 'POST' && p === '/api/file-open') {
    const { url: u, folder } = await readBody(req);
    const full = localFileOf(String(u || ''));
    if (!full) return json(res, 404, { error: '파일이 없습니다 (지워졌거나 옮겨짐)' });
    return json(res, 200, { ok: folder ? revealPath(full) : openPath(full) });
  }

  // 타임라인 썸네일을 터미널·업무 지시·나중에 할 작업에 끌어다 놓을 때 — 주소를 이 PC 의 파일 경로로(다시 올리지 않고 경로만 첨부)
  if (req.method === 'POST' && p === '/api/file-path') {
    const { url: u } = await readBody(req);
    const full = localFileOf(String(u || ''));
    if (!full) return json(res, 404, { error: '파일이 없습니다 (지워졌거나 옮겨짐)' });
    return json(res, 200, { path: full });
  }

  let m;
  // 결과물 문서를 이 PC 의 OS 기본 앱으로 (더블클릭과 같게). trackDoc 이 기록한 파일만
  if (req.method === 'POST' && (m = p.match(/^\/api\/docs\/(W\d+)\/([0-9a-f]{12})\/open$/))) {
    const d = workers.get(m[1])?.docs?.find((x) => x.id === m[2]);
    let ok = false;
    try { ok = !!d && fs.statSync(d.path).isFile(); } catch {}
    if (!ok) return json(res, 404, { error: '문서가 없습니다 (지워졌거나 옮겨짐)' });
    return json(res, 200, { ok: openPath(d.path) });
  }
  // 워커 연결(🔗) 켜기 · 끄기 — 화면에서 사람만 만든다. 양쪽에 같이 걸린다 (links.js)
  if (req.method === 'POST' && (m = p.match(/^\/api\/workers\/(W\d+)\/link$/))) {
    const a = workers.get(m[1]);
    const body = await readBody(req);
    const b = workers.get(String(body.to || ''));
    if (!a || !b || a === b) return json(res, 404, { error: 'no worker' });
    if (body.on) links.link(a, b); else links.unlink(a, b);
    config.links = links.rememberPair(config.links || [], a.name, b.name, Boolean(body.on));
    saveConfig();
    const verb = body.on ? '연결' : '연결 끊음';
    pushLog(a, 'status', `🔗 ${b.id}(${b.name}) ${verb}`); pushLog(b, 'status', `🔗 ${a.id}(${a.name}) ${verb}`);
    emitState();
    return json(res, 200, { ok: true });
  }
  // 연결된 워커끼리 메시지 중계 — 워커 안의 send.mjs 가 토큰을 달고 부른다. 연결된 쌍만 · 사람 없이 HOP_LIMIT 번까지
  if (req.method === 'POST' && p === '/api/relay') {
    const body = await readBody(req);
    const a = workers.get(String(body.from || '')), b = workers.get(String(body.to || ''));
    let text = String(body.text || '').trim();
    if (!a || !b) return json(res, 404, { error: `워커 ${!a ? body.from : body.to} 가 없습니다` });
    if (!(a.links || []).includes(b.id)) return json(res, 403, { error: `${a.id} 와 ${b.id} 는 연결돼 있지 않습니다 — 클로드 키우기 화면의 🔗 로 사람이 연결해야 합니다` });
    if (b.status === 'exited') return json(res, 409, { error: `${b.id} 는 종료된 워커입니다` });
    if (!text) return json(res, 400, { error: '내용이 비었습니다' });
    if (links.hopOf(a.id, b.id) >= links.HOP_LIMIT) {
      pushLog(a, 'notice', `🔗 ${b.id} 와 사람 없이 ${links.HOP_LIMIT}번 오가 멈췄습니다 — 이어 가려면 직접 지시하세요`);
      emitState();
      return json(res, 429, { error: `사람 입력 없이 ${links.HOP_LIMIT}번 오가 멈췄습니다. 사용자에게 알리고 지시를 기다리세요` });
    }
    // 긴 글은 파일로 — 상대 컨텍스트에는 앞부분과 경로만
    if (text.length > links.INLINE_MAX) {
      const dir = path.join(DATA_DIR, 'relay');
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}-${a.id}-${b.id}.md`);
      fs.writeFileSync(file, text);
      text = `${text.slice(0, 600)}\n…(전체 ${text.length}자 — 나머지는 파일: ${file.replace(/\\/g, '/')})`;
    }
    const wasIdle = isIdle(b); // 보내고 나면 '작업 중'으로 바뀌므로 먼저 본다
    const r = await assignTask(b, `${links.relayHead(a.id, b.id)} ${text}`);
    if (r.rejected) {
      const why = { starting: '아직 시작 중', draft: '상대 CLI 입력창에 사람이 쓰던 글이 있음', blocked: '상대 화면이 입력창이 아님(선택창 등)' }[r.rejected] || r.rejected;
      return json(res, 409, { error: `${b.id} 에 넣지 못했습니다 (${why}) — 잠시 뒤 다시 보내세요` });
    }
    const n = links.bumpHop(a.id, b.id);
    pushLog(a, 'status', `🔗 → ${b.id}: ${text}`);
    broadcast({ type: 'fx', kind: 'relay', from: a.id, to: b.id }); // 화면: 보낸 카드 → 받은 카드로 쪽지 + 짝 선 잠깐 (app.js mgrOnFx)
    emitState();
    return json(res, 200, { ok: true, note: `${b.id}(${b.name}) 에게 보냈습니다${wasIdle ? '' : ' — 상대가 작업 중이라 지금 일이 끝나면 들어갑니다'} (사람 없이 ${n}/${links.HOP_LIMIT})` });
  }
  if (req.method === 'POST' && (m = p.match(/^\/api\/workers\/(W\d+)\/(task|kill|remove|interrupt|unqueue|tomemo|resume|autoqueue|rename|attclear|btw-close)$/))) {
    const w = workers.get(m[1]);
    if (!w) return json(res, 404, { error: 'no worker' });
    const body = await readBody(req);
    if (m[2] === 'task') return json(res, 200, { ok: true, ...(await (body.mode === 'now' ? sendNow(w, body.text, { fromChat: true }) : assignTask(w, body.text))) });
    if (m[2] === 'interrupt' && w.status !== 'exited') {
      // 2초 안에 다시 온 Esc 는 버린다 — 빈 입력창에서 Esc 두 번이면 Claude Code 가 되감기(Rewind) 메뉴를 연다.
      // 실측: 중단 기록이 남지 않아 '작업 중'에 머문 사이 화면 Esc 30번이 14초 동안 그대로 들어가 Rewind 메뉴가 떠 입력이 막혔다
      if (Date.now() - (escAt.get(w.id) || 0) < 2000) return json(res, 200, { ok: true, skipped: 'repeat' });
      escAt.set(w.id, Date.now());
      w.term.write('\x1b'); nowToQueue(w, false); pushLog(w, 'status', '관리자가 중단(Esc)'); emitState(); setTimeout(() => scheduleProfile(w), 700);
      // 채팅 보기에서 멈췄으면(body.from === 'chat') CLI 입력창에 되돌아온 글을 채팅 입력칸으로 — CLI 에서 멈췄으면 CLI 에 그대로 둔다.
      // Claude Code 가 글을 되돌려 놓는 데 시간이 걸릴 때가 있어 1.5초 · 3.5초 두 번 본다
      // unsent: Esc 때 아직 Claude Code 가 받지 않은 글(UserPromptSubmit 전 — sendPrompt 의 sentPrompt). 이런 글은 보낸 것이 아니라
      // CLI 입력창에도 돌아오지 않는다 → 마지막 확인까지 입력창이 비어 있으면 그대로 채팅 입력칸으로 돌려준다
      const fromChat = body.from === 'chat', sentAt = Date.now();
      const unsent = w.sentPrompt && sentAt - w.sentPrompt.at < 15_000 ? w.sentPrompt.text : null;
      setTimeout(async () => { await confirmInterrupt(w); if (fromChat && !(await restoreAfterEsc(w, sentAt))) setTimeout(() => restoreAfterEsc(w, sentAt, unsent), 2000); }, 1500);
    }
    // 대기열에서 빼기(unqueue) · 나중에 할 작업으로 되돌리기(tomemo). 화면이 본 번호와 글이 둘 다 맞는 항목만 —
    // 그사이 CLI 로 나갔으면(dispatchQueued 가 앞에서 꺼냄) 번호가 밀리므로 글로 다시 찾고, 없으면 409(이미 전송).
    // 꺼내기와 옮기기를 한 번에(중간에 await 없이) 하므로 자동 전송과 겹쳐 두 번 실행되지 않는다
    // body.now: 들고 있는 바로 전송 글(w.nowQ)에서
    if (m[2] === 'unqueue' || m[2] === 'tomemo') {
      const arr = body.now ? (w.nowQ ||= []) : w.queue;
      const idx = Number(body.index), text = body.text;
      const i = text == null ? idx : arr[idx] === text ? idx : arr.indexOf(text);
      if (!(i >= 0 && i < arr.length)) return json(res, 409, { error: '이미 CLI 로 보낸 지시입니다' });
      const [q] = arr.splice(i, 1);
      unmarkChatText(w, q);
      if (m[2] === 'tomemo') {
        (config.memos[w.name] ||= []).push({ id: `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, text: q, createdAt: Date.now() });
        pushLog(w, 'status', `대기열 → 나중에 할 작업: ${q}`);
        saveConfig(); // emitState 포함
      } else { pushLog(w, 'unqueue', q); emitState(); } // 그냥 지운 지시도 무엇을 뺐는지 타임라인에 남긴다
    }
    // 파일 탭 정리(🗑) — 결과물 · 캡처 · 입력 탭을 지금 시각까지 비운다(파일 · 타임라인 · 카드는 그대로). 시각만 남겨
    // 이후에 생기거나 다시 고친 파일부터 다시 보인다(화면 renderAttTab 이 거른다). workers.json 에 같이 저장돼 재시작해도 비운 채로
    if (m[2] === 'attclear') {
      w.attClearedAt = Date.now();
      pushLog(w, 'status', '파일 탭 정리');
      saveWorkersSoon(); emitState();
    }
    if (m[2] === 'resume') { cancelDispatch(w); dispatchQueued(w, true); } // ▶ 1번 보내기(자동 투입을 끈 역할)
    // 역할별 자동 투입 켜기/끄기. 끄면 투입 대기(남은 초) 중이던 것도 보내지 않는다. 켜는 순간 쉬고 있고 대기열이 있으면 투입 대기를 시작한다
    if (m[2] === 'autoqueue') {
      if (body.on) delete config.manualQueue[w.name]; else config.manualQueue[w.name] = true;
      pushLog(w, 'status', body.on ? '대기열 자동 투입 켬' : '대기열 자동 투입 끔 — ▶ 를 눌러야 한 건씩 투입');
      if (body.on) { if (isIdle(w)) scheduleDispatch(w); } else cancelDispatch(w);
      saveConfig(); // emitState 포함
    }
    if (m[2] === 'rename') {
      const r = renameRole(w.name, body.name, w);
      if (r.error) return json(res, 409, r);
    }
    if (m[2] === 'btw-close') { await closeBtw(w); w.btw = null; emitState(); } // 채팅의 곁질문 창 닫기 → CLI 답 창도
    if (m[2] === 'kill') { try { w.term.kill(); } catch {} }
    if (m[2] === 'remove') { forgetWorker(w); emitState(); }
    return json(res, 200, { ok: true });
  }

  if (req.method === 'POST' && (m = p.match(/^\/api\/decisions\/(D\d+-[0-9a-f]+)$/))) {
    const body = await readBody(req);
    const ok = resolveDecision(m[1], body.behavior === 'pass' ? null : { behavior: body.behavior === 'allow' ? 'allow' : 'deny', message: body.message });
    return json(res, ok ? 200 : 404, { ok });
  }

  res.writeHead(404); res.end();
});

// 웹소켓은 출처 제한(CORS)을 받지 않아 아무 웹사이트나 붙어 터미널에 입력할 수 있었다 — 대시보드 화면(Origin)만 받는다
const wss = new WebSocketServer({ server, path: '/ws', verifyClient: ({ req }) => hostOk(req.headers.host, PORT) && callerOk(req, PORT, AUTH_TOKEN) });
wss.on('connection', (ws) => {
  sockets.add(ws);
  ws.send(JSON.stringify({ type: 'state', state: publicState() }));
  ws.on('message', (raw) => {
    let msg; try { msg = JSON.parse(raw); } catch { return; }
    if (msg.type === 'detach') { ws.sel = null; return; } // 상세를 닫았다 — 음성 호출이 이 탭을 '연 워커'로 보지 않게
    if (msg.type === 'active') { ws.active = Boolean(msg.on); ws.activeAt = Date.now(); return; } // 이 탭을 보고 있나 — 보고 있으면 음성 호출 OS 알림을 띄우지 않는다
    const w = workers.get(msg.id);
    if (!w) return;
    if (msg.type === 'input' && w.status !== 'exited') w.term.write(msg.data);
    // 채팅의 CLI 카드 — 브라우저 터미널은 크기가 CLI 와 다를 수 있어 원본 화면을 읽어 준다
    if (msg.type === 'screen') screens.view(w).catch(() => null).then((scr) => { if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'screen', id: w.id, scr })); });
    if (msg.type === 'resize' && msg.cols > 10 && msg.rows > 5) w.term.resize(msg.cols, msg.rows);
    // 상세 패널을 연 워커 — 이 탭에는 그 워커의 타임라인 · 프로필 전부를 실어 보낸다. 바로 한 번 보내 빈 패널이 오래 남지 않게
    if (msg.type === 'attach') ws.selAt = Date.now();
    if (msg.type === 'attach' && ws.sel !== w.id) { ws.sel = w.id; ws.send(JSON.stringify({ type: 'state', state: stateFor(publicState(), w.id) })); }
    // 터미널 기록: attach 때(채팅 보기면 snap:false 로 미룸) · 따로 snapshot 요청 때. lines 를 주면 최근 그만큼만(trimScrollback), full 이면 전부
    if ((msg.type === 'attach' && msg.snap !== false) || msg.type === 'snapshot') {
      const req = ++snapSeq;
      snapWaiters.set(req, { ws, lines: msg.full ? 0 : Math.max(0, Number(msg.lines) || 0) });
      setTimeout(() => snapWaiters.delete(req), 15_000); // 응답이 안 오면(워커 삭제 · 호스트 끊김) 소켓 참조가 영구히 남았다
      hostSend({ op: 'snapshot', id: w.id, req });
    }
    // 채팅 보기로 보고 있는 워커 — 질문을 채팅에서 받을지 정한다(holdAsk). 아무도 안 보게 되면 붙잡은 질문을 터미널로 넘긴다
    if (msg.type === 'chatview') { const prev = ws.chatSel; ws.chatSel = msg.on ? w.id : null; const pw = prev && workers.get(prev); if (pw && asks.has(prev) && !chatWatching(pw)) releaseAsk(prev); }
  });
  ws.on('close', () => {
    sockets.delete(ws);
    const pw = ws.chatSel && workers.get(ws.chatSel);
    if (pw && asks.has(pw.id) && !chatWatching(pw)) releaseAsk(pw.id);
  });
});

await connectHost();
// ---------- 예약 · 반복 실행 (schedule.js) ----------
// 정한 시각에 그 역할의 살아 있는 워커에 지시를 넣는다(업무 지시와 같은 assignTask — 작업 중이면 대기열로).
// 워커가 꺼져 있으면 예약마다 고른 대로(돌아오면 넣기 · 건너뛰기 — schedule.js whenOff), 5시간 한도가 거의 찼으면 건너뛰고,
// 입력창이 막혀 있으면(쓰던 글 · 선택창 · 시작 중) 1분 뒤 다시
const SCHEDULE_LIMIT_PCT = 90;
async function runSchedule(s) {
  const w = [...workers.values()].find((x) => x.name === s.role && x.status !== 'exited');
  if (!w) return { off: '워커가 꺼져 있음' };
  const h5 = usage?.fiveHour;
  if (h5?.pct >= SCHEDULE_LIMIT_PCT && !(h5.resetsAt && h5.resetsAt < Date.now())) return { skip: `5시간 한도 ${Math.round(h5.pct)}% — 아껴 둠` };
  if (w.queue.includes(s.text)) return { skip: '같은 지시가 아직 대기열에 있음' };
  const r = await assignTask(w, s.text);
  if (r.rejected) return { retry: r.rejected === 'draft' ? 'CLI 입력창에 쓰던 글이 있음' : r.rejected === 'starting' ? '워커가 시작 중' : 'CLI 가 입력창이 아닌 화면' };
  pushLog(w, 'notice', `⏰ 예약 실행: ${s.text}`);
  emitState();
  return { ok: true };
}
const scheduler = createScheduler({
  list: () => config.schedules, save: saveConfig, run: runSchedule,
  isLive: (role) => [...workers.values()].some((x) => x.name === role && x.status !== 'exited'),
});

server.listen(PORT, HOST, () => {
  console.log(`${L('클로드 키우기', 'Clawdgotchi')} http://${HOST}:${PORT}  (claude: ${CLAUDE_BIN})`);
  setTimeout(cleanupLegacyHook, 5000);
  // 관리 설정이 상태줄을 정한 PC 면 사용자 상태줄 자리로 사용량을 받는다 (userstatusline.js)
  try { const r = linkUserStatusLine({ dataDir: DATA_DIR, command: statusLineCommand() }); if (r !== 'none' && r !== 'kept') console.log(`statusLine: ${r}`); } catch {}
  setTimeout(() => updates.check(), 3000); // 업데이트 확인은 시작할 때 한 번 + 화면의 아이콘을 누를 때
});

// 서버만 내린다. 워커(Claude 프로세스)는 PTY 호스트에서 계속 돈다 — 다음에 서버를 켜면 다시 붙는다
function shutdown() {
  saveWorkersNow();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
