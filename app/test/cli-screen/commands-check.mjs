// 채팅 / 목록(slashcmds.js)에 빠진 Claude Code 명령 찾기 — CLI 의 /help 명령 탭과 비교한다. 모델은 부르지 않는다.
// node app/test/cli-screen/commands-check.mjs   →  JSON 보고(빠진 명령 · 제외 목록 · /help 에서 사라진 명령)
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startApp, attach, until, sleep, ROOT } from '../cli-draft/harness.mjs';
import { slashCommands } from '../../slashcmds.js';

const IGNORE = fileURLToPath(new URL('./commands-ignore.json', import.meta.url));
const COLS = 220; // 설명이 잘리지 않게 넓게

function liveNames() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_PID|CLAUDE_EFFORT|AGENT_MANAGER_.*)$/.test(k)) delete env[k];
  const r = spawnSync('claude', ['-p', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '/cost'], { cwd: ROOT, env, encoding: 'utf8', timeout: 90_000 });
  for (const l of String(r.stdout || '').split('\n')) { try { const j = JSON.parse(l); if (j.subtype === 'init') return j.slash_commands || []; } catch {} }
  return null;
}

async function helpCommands() {
  const app = await startApp({ port: 7795, ptyPort: 7796 });
  try {
    const { id } = await app.post('/api/workers', { name: 'help-read', cwd: ROOT, permissionMode: 'default', args: '--model haiku' });
    const t = await attach(app, id);
    if (!(await until(async () => (await app.worker(id)).status === 'idle', 40_000))) throw new Error('CLI 가 준비되지 않음');
    t.resize(COLS, 40); await sleep(1500);
    t.paste('/help'); await sleep(300); t.write('\r');
    if (!(await until(() => t.rows().some((r) => /General\s+Commands/.test(r)), 10_000))) throw new Error('/help 화면이 뜨지 않음');
    t.write('\x1b[C'); await sleep(1000);
    const found = new Map();
    let firstCur = '', laps = 0;
    for (let i = 0; i < 600 && laps < 1; i++) {
      for (const r of t.rows()) {
        const m = r.match(/^\s*(❯)?\s*\/([\w:.-]+)\s{2,}(\S.*?)\s*$/);
        if (!m) continue;
        if (!found.has(m[2])) found.set(m[2], m[3]);
        if (m[1]) { if (!firstCur) firstCur = m[2]; else if (m[2] === firstCur && i > 2) laps++; }
      }
      t.write('\x1b[B'); await sleep(90);
    }
    t.write('\x1b'); await sleep(500); t.close();
    return [...found].map(([name, desc]) => ({ name, desc }));
  } finally { await app.close(); }
}

const version = spawnSync('claude', ['--version'], { encoding: 'utf8' }).stdout.trim();
const ignore = fs.existsSync(IGNORE) ? JSON.parse(fs.readFileSync(IGNORE, 'utf8')) : {};
const live = liveNames();
const help = await helpCommands();
const ours = slashCommands(ROOT, null), have = new Set([...ours.map((x) => x.name), ...(live || [])]);
const builtin = ours.filter((x) => x.src === 'builtin').map((x) => x.name), inHelp = new Set(help.map((x) => x.name));
console.log(JSON.stringify({
  version,
  helpCount: help.length,
  liveCount: live ? live.length : 'failed',
  missing: help.filter((x) => !have.has(x.name) && !ignore[x.name]),
  ignored: help.filter((x) => ignore[x.name]).map((x) => ({ name: x.name, reason: ignore[x.name] })),
  goneFromHelp: builtin.filter((n) => !inHelp.has(n)),
}, null, 1));
process.exit(0);
