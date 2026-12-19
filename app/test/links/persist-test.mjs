// 워커 연결(🔗)이 워커를 다시 띄워도 남는지 — 가짜 CLI. node app/test/links/persist-test.mjs
// 연결은 역할 이름 쌍으로 기억해(config.links) 번호가 바뀌어도 다시 건다
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startApp, until, sleep, suite, ROOT } from '../cli-draft/harness.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'am-links-')), data = path.join(tmp, 'data');
let bin = fileURLToPath(new URL('../cli-screen/fake-menu.mjs', import.meta.url));
if (process.platform === 'win32') { const cmd = path.join(tmp, 'claude.cmd'); fs.writeFileSync(cmd, `@"${process.execPath}" "${bin}" %*\r\n`); bin = cmd; }
fs.mkdirSync(path.join(tmp, 'home'));
const env = { AM_CLAUDE: bin, AM_DATA: data, FAKE_CTL: path.join(tmp, 'ctl.json'), FAKE_OUT: path.join(tmp, 'out.jsonl'), CLAUDE_CONFIG_DIR: path.join(tmp, 'home') };
const t = suite('워커 연결 유지', process.argv[2]);
const state = async (app) => (await (await fetch(app.base + '/api/state')).json());
const live = async (app, name) => (await state(app)).workers.find((w) => w.name === name && w.status !== 'exited');
const linked = async (app) => { const a = await live(app, 'roleA'), b = await live(app, 'roleB'); return Boolean(a && b && a.links?.includes(b.id) && b.links?.includes(a.id)); };

let app = await startApp({ port: 7780, ptyPort: 7779, env });
await t.run('L01 연결 → 서버 + 워커 모두 종료 → 다시 켜면 새 번호끼리 다시 연결', async (ok) => {
  const { id: a } = await app.post('/api/workers', { name: 'roleA', cwd: ROOT, permissionMode: 'default', save: true });
  const { id: b } = await app.post('/api/workers', { name: 'roleB', cwd: ROOT, permissionMode: 'default', save: true });
  await until(async () => (await state(app)).workers.every((w) => w.status !== 'starting'), 20_000);
  await app.post(`/api/workers/${a}/link`, { to: b, on: true });
  ok('연결됨', await linked(app));
  ok('역할 쌍 저장', JSON.stringify(JSON.parse(fs.readFileSync(path.join(data, 'profiles.json'), 'utf8')).links) === JSON.stringify([['roleA', 'roleB']]));
  await app.post('/api/shutdown', { workers: true });
  await sleep(1500);
  await app.close().catch(() => {});
  app = await startApp({ port: 7780, ptyPort: 7779, env });
  ok('다시 뜬 두 워커', !!(await until(async () => (await live(app, 'roleA')) && (await live(app, 'roleB')), 20_000)));
  const na = await live(app, 'roleA');
  ok('번호가 바뀜', na.id !== a, na.id);
  ok('다시 연결됨', !!(await until(() => linked(app), 5000)), (await state(app)).workers.map((w) => [w.id, w.name, w.status, w.links]));
});
await t.run('L02 한 워커만 종료 → 다시 투입해도 연결', async (ok) => {
  const a = await live(app, 'roleA');
  await app.post(`/api/workers/${a.id}/kill`, {});
  await until(async () => !(await live(app, 'roleA')), 10_000);
  await app.post('/api/workers', { name: 'roleA', cwd: ROOT, permissionMode: 'default' });
  ok('새 roleA 와 roleB 가 연결', !!(await until(() => linked(app), 10_000)), (await state(app)).workers.map((w) => [w.id, w.name, w.status, w.links]));
  const b = await live(app, 'roleB');
  ok('roleB 에 꺼진 roleA 연결이 남지 않음', b.links.length === 1, b.links);
});
await t.run('L03 끊으면 다시 띄워도 연결 안 됨', async (ok) => {
  const a = await live(app, 'roleA'), b = await live(app, 'roleB');
  await app.post(`/api/workers/${a.id}/link`, { to: b.id, on: false });
  await app.post(`/api/workers/${a.id}/kill`, {});
  await until(async () => !(await live(app, 'roleA')), 10_000);
  await app.post('/api/workers', { name: 'roleA', cwd: ROOT, permissionMode: 'default' });
  await until(async () => (await live(app, 'roleA'))?.status !== 'starting', 10_000);
  await sleep(500);
  ok('연결 없음', !(await linked(app)) && !(await live(app, 'roleA')).links?.length, (await state(app)).workers.map((w) => [w.id, w.name, w.status, w.links]));
});
await app.post('/api/shutdown', { workers: true }).catch(() => {});
await sleep(800);
await app.close().catch(() => {});
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(t.done() ? 1 : 0);
