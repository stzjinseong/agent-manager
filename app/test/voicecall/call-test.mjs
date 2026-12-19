// 음성 호출 — node app/test/voicecall/call-test.mjs
// 1) 호출 찾기 규칙(match.js)을 받아 적은 글 예시로 확인한다
// 2) 엔진이 설치돼 있으면(AM_VOICE_DIR) 실제 앱 · CLI 로: 음성 파일을 마이크 대신 흘려 "헤이 맥북 리슨" → 녹음 시작, "헤이 맥북 크게 보자" → 명령 알림
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import WebSocket from 'ws';
import { findCalls } from '../../voicecall/match.js';
import { startApp, until, sleep, suite, ROOT } from '../cli-draft/harness.mjs';

const t = suite('음성 호출', process.argv[2]);
const MB = [['맥북', 'macbook'], ['클로드', 'claude']];
const CASES = [
  ['He 맥북リス.', '맥북', null], ['맥북 크게 보자.', '맥북', 'full'], ['He백북 listen슨.', '맥북', null], ['케이 맥북.', '맥북', null], ['K MacBook, listen.', '맥북', null],
  ['헤이 맥북 리슨', '맥북', null], ['해이 맥북 크게 보자', '맥북', 'full'], ['Hey, MacBook, listen.', '맥북', null], ['헤이맥북 크게 보자', '맥북', 'full'], ['헤이 맥북 작게 보자', '맥북', 'unfull'],
  ['맥북 크게 게 보자.', '맥북', 'full'], ['맥북 크 게 해줘.', '맥북', 'full'], ['헤이 클로드 리슨', '클로드', null], ['Hey Claude, listen.', '클로드', null], ['케이 클로드 크게 보자', '클로드', 'full'],
];
const NEG = ['백국에서 테스트 해줘.', '회의 맥북 하자', '맥북에서 테스트해줘', '이거 맥북 이랑 윈도우 둘 다 확인 해 줘.', '해야 맥북을 켜', '맥북 프로 사줘', '맥북 화면이 이상해',
  '클로드한테 물어봐', '클로드 코드 업데이트 해줘', '이거 클로드가 만든 거야', 'Hey, could you check this?', '오늘 회의는 세 시에 시작합니다'];

await t.run('VC01 받아 적은 글에서 호출 찾기', async (ok) => {
  for (const [text, name, cmd] of CASES) { const h = findCalls(text, MB); ok(`"${text}"`, h[0]?.name === name && h[0]?.cmd === cmd, h); }
  for (const text of NEG) ok(`반응 안 함 "${text}"`, findCalls(text, MB).length === 0, findCalls(text, MB));
});

const DIR = process.env.AM_VOICE_DIR;
if (!DIR || !fs.existsSync(path.join(DIR, 'installed.json'))) {
  console.log('   (AM_VOICE_DIR 에 설치된 엔진이 없어 실제 호출 시험은 건너뜀)');
  process.exit(t.done() ? 1 : 0);
}
// 맥: say 로 시험 음성을 만든다. 2초 쉬고 → 호출 → 6초 쉬고 → 명령
const wav = path.join(os.tmpdir(), 'am-voicecall-test.wav');
if (process.platform === 'darwin') {
  const a = path.join(os.tmpdir(), 'am-vc.aiff');
  execFileSync('say', ['-v', 'Yuna', '-o', a, '[[slnc 2000]] 헤이 맥북, 리슨. [[slnc 9000]] 헤이, 맥북, 화면 크게 해 줘. [[slnc 3000]]']);
  execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', a, wav]);
}
const app = await startApp({ port: 7798, ptyPort: 7797, env: { AM_VOICE_DIR: DIR, AM_VOICE_TEST_WAV: wav } });
const { id } = await app.post('/api/workers', { name: 'voicecall-test', cwd: ROOT, args: '--model haiku', permissionMode: 'default' });
await until(async () => ['idle', 'done'].includes((await app.worker(id)).status), 60_000);
await sleep(1500);
const seen = [];
const ws = new WebSocket(app.base.replace('http', 'ws') + '/ws', { headers: { origin: app.base } });
ws.on('message', (d) => { const m = JSON.parse(d); if (m.type === 'voiceCall') seen.push(m); });
await new Promise((r) => ws.on('open', r));
ws.send(JSON.stringify({ type: 'attach', id, snap: false }));

await t.run('VC02 켜면 듣기 시작 → "헤이 맥북 리슨" 에 녹음 시작', async (ok) => {
  await app.post('/api/voicecall', { op: 'name', name: '맥북, macbook' });
  const r = await app.post('/api/voicecall', { op: 'enable' });
  ok('켜짐', r.enabled === true, r);
  ok('듣기 프로세스 준비', !!(await until(async () => (await (await fetch(app.base + '/api/state')).json()).voiceCall?.running, 20_000)));
  await sleep(500);
  if (!seen.length) await until(() => seen.length, 20_000).catch(() => {});
  ok('호출 알림(listen)', !!(await until(() => seen.find((m) => m.listen && m.id === id), 20_000)), seen);
  ok('CLI 녹음 시작', !!(await until(async () => (await app.post('/api/voice', { id, action: 'state' })).rec, 8000)));
  ok('녹음 시작 알림(rec)', !!(await until(() => seen.find((m) => m.rec && m.id === id), 5000)), seen);
  ok('server.log 에 호출 기록', app.output().includes('[voicecall] 호출: 맥북'));
});
await t.run('VC03 녹음 중엔 호출을 듣지 않고, 끝나면 다시 들음 → "크게 보자" 명령', async (ok) => {
  await sleep(3000);
  ok('녹음 중 두 번째 호출로 녹음이 끊기지 않음', (await app.post('/api/voice', { id, action: 'state' })).rec === true);
  await app.post('/api/voice', { id, action: 'cancel' });
  ok('명령 알림(full)', !!(await until(() => seen.find((m) => m.cmd === 'full' && m.id === id), 20_000)), seen);
});
await t.run('VC04 끄면 듣기 프로세스 종료', async (ok) => {
  await app.post('/api/voicecall', { op: 'disable' });
  ok('멈춤', !!(await until(async () => !(await (await fetch(app.base + '/api/state')).json()).voiceCall?.running, 5000)));
});
console.log('--- server log ---\n' + app.output().split('\n').filter((l) => /voice|Error|error/.test(l)).slice(-20).join('\n'));
ws.close();
await app.close();
process.exit(t.done() ? 1 : 0);
