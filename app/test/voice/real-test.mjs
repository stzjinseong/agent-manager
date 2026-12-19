// 채팅 🎤 → CLI /voice 를 실제 Claude CLI 로 확인 — node app/test/voice/real-test.mjs [TC 번호]
// 마이크가 있는 PC 에서 돌린다. ~/.claude/settings.json 의 voice 설정은 끝나면 되돌린다
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { startApp, attach, until, sleep, suite, sentTexts, ROOT } from '../cli-draft/harness.mjs';

const SETTINGS = path.join(os.homedir(), '.claude', 'settings.json');
const setMode = (mode) => { const s = JSON.parse(fs.readFileSync(SETTINGS, 'utf8')); s.voice = { ...(s.voice || {}), enabled: true, mode }; fs.writeFileSync(SETTINGS, JSON.stringify(s, null, 2)); };

const t = suite('음성 입력', process.argv[2]);
const original = fs.readFileSync(SETTINGS);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { fs.writeFileSync(SETTINGS, original); process.exit(1); });
setMode('hold');
const app = await startApp({ port: 7796, ptyPort: 7795 });
const { id } = await app.post('/api/workers', { name: 'voice-test', cwd: ROOT, args: '--model haiku', permissionMode: 'default' });
const cli = await attach(app, id);
const voice = (action) => app.post('/api/voice', { id, action });
const shows = (re) => cli.rows().some((l) => re.test(l));
await until(async () => ['idle', 'done'].includes((await app.worker(id)).status), 60_000);
await sleep(1500);

await t.run('V01 hold 모드에서도 첫 누름에 녹음 시작(/voice tap 으로 바꿈)', async (ok) => {
  const r = await voice('toggle');
  ok('rec=true', r.rec === true, r);
  ok('화면에 REC', await until(() => shows(/[⏺●] REC/), 3000), cli.rows().slice(-6));
  ok('state 도 녹음 중', (await voice('state')).rec === true);
});
await t.run('V02 다시 누르면 녹음 끝', async (ok) => {
  const r = await voice('toggle');
  ok('rec=false', r.rec === false, r);
  ok('REC 사라짐', await until(async () => (await voice('state')).rec === false, 5000), cli.rows().slice(-6));
});
await t.run('V03 tap 모드: 바로 녹음, Esc 로 취소', async (ok) => {
  await sleep(1500);
  const r = await voice('toggle');
  ok('rec=true', r.rec === true, r);
  ok('/voice tap 을 다시 보내지 않음', cli.rows().filter((l) => l.includes('/voice tap')).length <= 1, cli.rows());
  await voice('cancel');
  ok('취소 후 녹음 아님', await until(async () => (await voice('state')).rec === false, 4000), cli.rows().slice(-6));
});
await t.run('V04 CLI 입력창에 글이 있으면 지우고 녹음', async (ok) => {
  await sleep(1000);
  cli.paste('draft for voice'); await sleep(800);
  ok('초안 들어감', cli.box()?.includes('draftforvoice'), cli.box());
  const r = await voice('toggle');
  ok('rec=true', r.rec === true, r);
  ok('초안 지워짐', !cli.rows().some((l) => l.includes('draft for voice') && l.includes('❯')), cli.rows().slice(-6));
  await voice('cancel');
});

await t.run('V05 말하는 동안 받아 적은 글이 보이고, cancel 이 그 글을 돌려줌(스피커 · 마이크 필요)', async (ok) => {
  await sleep(1000);
  ok('rec=true', (await voice('toggle')).rec === true);
  const say = spawn('say', ['-v', 'Yuna', '오늘 회의는 세 시에 시작합니다. 자료를 미리 준비해 주세요.']);
  const said = new Promise((r) => { say.on('exit', r); say.on('error', r); setTimeout(r, 15_000); });
  const mid = await until(async () => { const r = await voice('state'); return r.rec && r.text ? r.text : null; }, 10_000, 400);
  ok('state 에 받아 적은 글', !!mid, mid);
  ok('소리 크기 막대가 글에 섞이지 않음', !/[▁-█]/.test(mid || ''), mid);
  await said;
  await sleep(1500);
  const r = await voice('cancel');
  ok('cancel 이 글을 돌려줌', !!r.text && r.text.length >= (mid || '').length, r);
  ok('CLI 녹음 끝', await until(async () => !(await voice('state')).rec, 4000));
  ok('전송되지 않음(입력 대기)', ['idle', 'done'].includes((await app.worker(id)).status));
  console.log('   받아 적은 글:', r.text);
});
await t.run('V06 끝낸 뒤 입력창에 글만 남으면 앱이 대신 전송', async (ok) => {
  await sleep(1500);
  ok('rec=true', (await voice('toggle')).rec === true);
  await sleep(800);
  ok('끝냄', (await voice('toggle')).rec === false);
  await until(async () => !(await voice('state')).rec, 4000);
  await sleep(500);
  cli.paste('Reply with only the word voiceok'); // CLI 가 받아 적은 글을 넣기만 하고 전송하지 않은 상태를 흉내
  const sid = async () => (await app.worker(id)).sessionId;
  ok('대신 전송됨', await until(async () => sentTexts(await sid()).some((x) => x.includes('voiceok')), 15_000), sentTexts(await sid()).slice(-2));
  ok('server.log 기록', app.output().includes('Enter 로 보냄'));
});
await t.run('V07 끝 단어로 끝나면 끝 단어를 빼고 전송(스피커 · 마이크 필요)', async (ok) => {
  await sleep(1500);
  ok('끝 단어 설정', (await app.post('/api/voice-config', { endWords: ['오버', 'over'] })).endWords?.[0] === '오버');
  ok('rec=true', (await voice('toggle')).rec === true);
  const say = spawn('say', ['-v', 'Yuna', '-r', '150', '단어 하나만 답해 주세요. 확인. 오버']);
  await new Promise((r) => { say.on('exit', r); say.on('error', r); setTimeout(r, 15_000); });
  console.log('   받아 적은 글:', JSON.stringify((await voice('state')).text));
  ok('녹음이 저절로 끝남', await until(async () => !(await voice('state')).rec, 8000));
  const sid = async () => (await app.worker(id)).sessionId;
  const sent = await until(async () => sentTexts(await sid()).find((x) => x.includes('확인')), 15_000);
  ok('전송됨', !!sent, sentTexts(await sid()).slice(-2));
  ok('끝 단어는 빠짐', !!sent && !sent.includes('오버'), sent);
  ok('server.log 기록', app.output().includes('끝 단어로 전송'));
  console.log('   보낸 글:', sent);
});
await app.close();
fs.writeFileSync(SETTINGS, original);
process.exit(t.done() ? 1 : 0);
