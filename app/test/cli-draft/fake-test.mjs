// 가짜 CLI 로 전송 실패 상황과 화면(headless Chrome)을 확인 — node app/test/cli-draft/fake-test.mjs [TC 번호]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startApp, attach, until, sleep, suite, HERE, ROOT } from './harness.mjs';
import { open } from '../chat-input/cdp.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'am-fake-cli-'));
const CTL = path.join(tmp, 'ctl.json'), OUT = path.join(tmp, 'out.jsonl');
let bin = path.join(HERE, 'fake-claude.mjs');
if (process.platform === 'win32') { const cmd = path.join(tmp, 'claude.cmd'); fs.writeFileSync(cmd, `@"${process.execPath}" "${bin}" %*\r\n`); bin = cmd; }
const config = path.join(tmp, 'claude-home');
fs.mkdirSync(config);
const t = suite('가짜 CLI', process.argv[2]);
const app = await startApp({ port: 7796, ptyPort: 7795, env: { AM_CLAUDE: bin, FAKE_CTL: CTL, FAKE_OUT: OUT, CLAUDE_CONFIG_DIR: config } });
const { id } = await app.post('/api/workers', { name: 'fake', cwd: ROOT, permissionMode: 'default' });
const cli = await attach(app, id);
const W = () => app.worker(id);
const isIdle = async () => { const w = await W(); return ['idle', 'done'].includes(w.status) && !w.queue.length && !w.nowQ?.length; };
const chat = (text) => app.post(`/api/workers/${id}/task`, { text, mode: 'now' });
const got = () => { try { return fs.readFileSync(OUT, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const ctl = (o) => fs.writeFileSync(CTL, JSON.stringify(o));
const start = async (o = {}) => { ctl({}); await until(isIdle, 20_000); cli.write('\x15'.repeat(20)); await sleep(300); fs.rmSync(OUT, { force: true }); cli.events.length = 0; ctl(o); };
await until(isIdle, 20_000);

await t.run('F01 화면이 늦게 그려져도 초안만 지워짐', async (ok) => {
  await start({ delay: 200 }); cli.paste('slow draft'); await sleep(500);
  const r = await chat('slow send');
  ok('거절 없음', !r.rejected, r);
  await until(() => got().length, 5000); await until(isIdle);
  ok('채팅 글만', JSON.stringify(got()) === '["slow send"]', got());
});
await t.run('F02 지워지지 않으면 거절하고 아무것도 넣지 않음', async (ok) => {
  await start({ noClear: true }); cli.paste('stubborn'); await sleep(300);
  const t0 = Date.now(), r = await chat('must not mix'), ms = Date.now() - t0;
  ok('rejected=draft', r.rejected === 'draft', r);
  ok('2초 안에 응답', ms < 2000, ms);
  await sleep(500);
  ok('입력창 그대로', cli.box() === 'stubborn', cli.box());
  ok('전송 없음', !got().length, got());
  ok('지웠다는 알림 없음', !cli.events.length);
});
await t.run('F03 Enter 를 놓쳐 남은 채팅 글은 버리지 않고 먼저 전송', async (ok) => {
  await start({ dropEnter: 2 });
  await chat('stuck message');
  ok('남아 있다고 판정', await until(() => cli.log().some((l) => /입력창에 남아 있음/.test(l.text)), 25_000));
  const r = await chat('next message');
  ok('거절 없음', !r.rejected, r);
  await until(() => got().length >= 2, 15_000); await until(isIdle);
  ok('순서대로 한 번씩', JSON.stringify(got()) === '["stuck message","next message"]', got());
  ok('지운 글 없음', !cli.events.length, cli.events);
});
await t.run('F04 다시 보내도 안 나가면 한 번만 재시도하고 새 글을 보냄', async (ok) => {
  await start({ dropEnter: 4 });
  await chat('dead message');
  await until(async () => (await W()).status === 'idle' && cli.box() === 'deadmessage', 25_000);
  const r = await chat('alive message');
  ok('거절 없음', !r.rejected, r);
  await sleep(9000); ctl({});
  ok('새 글 전송', await until(() => got().includes('alive message'), 25_000), { got: got(), log: cli.log().slice(-6).map((l) => l.text) });
  await until(isIdle);
  ok('섞이지 않고 한 번씩', got().filter((x) => x === 'alive message').length === 1 && got().every((x) => ['alive message', 'dead message'].includes(x)), got());
});
await t.run('F05 남은 글을 사람이 고쳤으면 지우고 새 글만 전송', async (ok) => {
  await start({ dropEnter: 2 });
  await chat('edit target');
  await until(async () => (await W()).status === 'idle' && cli.box() === 'edittarget', 25_000);
  cli.write(' edited'); await sleep(300);
  await chat('clean message');
  await until(() => got().length, 15_000); await until(isIdle);
  ok('새 글만', JSON.stringify(got()) === '["clean message"]', got());
});

for (const mac of [true, false]) {
  await t.run(`U0${mac ? 1 : 2} 채팅 화면 ${mac ? '맥' : 'Windows'} UA — 전송 · 알림 · 거절`, async (ok) => {
    await start(); cli.paste('ui draft'); await sleep(300);
    const c = await open({ port: mac ? 9341 : 9342, profile: path.join(tmp, `chrome-${mac}`), mac, size: '1400,900' });
    try {
      await c.cdp('Page.navigate', { url: `${app.base}/#${id}` });
      ok('화면 열림', await until(() => c.ev(`typeof chatForm !== 'undefined' && selected === '${id}' && chatOpen`).catch(() => false), 15_000));
      await sleep(800);
      const send = async (text) => { await c.ev(`chatForm.text.value = ${JSON.stringify(text)}; chatForm.requestSubmit(); 1`); };
      const toastText = () => c.ev(`(() => { const x = document.querySelector('#toast'); return x && !x.hidden ? x.textContent : ''; })()`);
      await send('from ui');
      ok('지우고 보냈다는 알림', await until(async () => /지우고 보냈습니다|Sent after clearing/.test(await toastText()), 3000), await toastText());
      await c.shot(path.join(os.tmpdir(), `am-cli-draft-${mac ? 'mac' : 'win'}.png`));
      await until(() => got().length, 5000);
      ok('채팅 글만 전송', JSON.stringify(got()) === '["from ui"]', got());
      ok('입력칸 비워짐', (await c.ev('chatForm.text.value')) === '');
      await until(isIdle); ctl({ noClear: true }); cli.paste('ui stubborn'); await sleep(400);
      await send('kept text');
      ok('실패 안내', await until(async () => /지우지 못했습니다|couldn't clear/.test(await toastText()), 4000), await toastText());
      ok('쓴 글은 입력칸에 남음', (await c.ev('chatForm.text.value')) === 'kept text');
      ok('스크립트 오류 없음', !c.logs.filter((l) => l.startsWith('EXC')).length, c.logs);
    } finally { c.close(); }
  });
}

cli.close();
await app.close();
await sleep(500);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(t.done() ? 1 : 0);
