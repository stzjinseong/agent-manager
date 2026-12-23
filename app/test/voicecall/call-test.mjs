// 음성 호출 — node app/test/voicecall/call-test.mjs
// 1) 호출 찾기 규칙(match.js)을 받아 적은 글 예시로 확인한다
// 2) 엔진이 설치돼 있으면(AM_VOICE_DIR) 실제 앱 · CLI 로: 음성 파일을 마이크 대신 흘려 "헤이 맥북 리슨" → 녹음 시작, "헤이 맥북 확대" → 명령 알림
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import WebSocket from 'ws';
import { findCalls, findFollow, parseFollow } from '../../voicecall/match.js';
import { startApp, until, sleep, suite, sentTexts, ROOT } from '../cli-draft/harness.mjs';

const t = suite('음성 호출', process.argv[2]);
const MB = [['맥북', 'macbook'], ['클로드', 'claude']];
const CASES = [
  ['He 맥북リス.', '맥북', null], ['맥북 크게 보자.', '맥북', 'full'], ['He백북 listen슨.', '맥북', null], ['케이 맥북.', '맥북', null], ['K MacBook, listen.', '맥북', null],
  ['헤이 맥북 리슨', '맥북', null], ['해이 맥북 크게 보자', '맥북', 'full'], ['Hey, MacBook, listen.', '맥북', null], ['헤이맥북 크게 보자', '맥북', 'full'], ['헤이 맥북 작게 보자', '맥북', 'unfull'],
  ['헤이 맥북 확대', '맥북', 'full'], ['헤이 맥북 축소해 줘', '맥북', 'unfull'], ['맥북 확대해.', '맥북', 'full'], ['헤이 클로드 리슨', '클로드', null], ['Hey Claude, listen.', '클로드', null], ['케이 클로드 크게 보자', '클로드', 'full'],
];
const NEG = ['백국에서 테스트 해줘.', '회의 맥북 하자', '맥북에서 테스트해줘', '이거 맥북 이랑 윈도우 둘 다 확인 해 줘.', '해야 맥북을 켜', '맥북 프로 사줘', '맥북 화면이 이상해',
  '클로드한테 물어봐', '클로드 코드 업데이트 해줘', '이거 클로드가 만든 거야', 'Hey, could you check this?', '오늘 회의는 세 시에 시작합니다'];

await t.run('VC01 받아 적은 글에서 호출 찾기', async (ok) => {
  for (const [text, name, cmd] of CASES) { const h = findCalls(text, MB); ok(`"${text}"`, h[0]?.name === name && h[0]?.cmd === cmd, h); }
  for (const text of ['헤이 맥북 리슨', 'Hey 맥북 listenス.', '헤이 맥북 리스', 'Hey, myBook, listen.']) ok(`리슨 "${text}"`, findCalls(text, MB)[0]?.listen === true, findCalls(text, MB));
  for (const [text, said] of [['헤이 맥북 리슨', '맥북'], ['Hey, MacBook, listen.', 'macbook'], ['헤이 클로드 크게', '클로드']]) ok(`부른 이름 "${text}" → ${said}`, findCalls(text, MB)[0]?.said === said, findCalls(text, MB));
  ok('여러 이름 묶음: 대표 이름은 그대로, 부른 이름은 따로', (() => { const h = findCalls('헤이 루나', [['클로드', '루나', 'luna']])[0]; return h?.name === '클로드' && h?.said === '루나'; })(), findCalls('헤이 루나', [['클로드', '루나', 'luna']]));
  for (const text of ['헤이 맥북', '케이 맥북.']) { const h = findCalls(text, MB)[0]; ok(`이름만 "${text}"`, h && !h.cmd && !h.listen, h); }
  ok('녹음 단어 바꾸기: "헤이 맥북 받아써"', findCalls('헤이 맥북 받아써', MB, undefined, ['받아써'])[0]?.listen === true);
  ok('녹음 단어 바꾸면 리슨은 녹음 아님', findCalls('헤이 맥북 리슨', MB, undefined, ['받아써'])[0]?.listen === false);
  ok('이어서 한 말 "받아 써." → 녹음', findFollow('받아 써.', undefined, ['받아써']) === 'listen');
  const pf = (t) => JSON.stringify(parseFollow(t, undefined, ['들어봐'], { anywhere: true }));
  ok('번호 + 받아쓰기 "1번 들어봐"', pf('1번 들어봐') === JSON.stringify({ goto: 1, then: 'listen', fail: null }), pf('1번 들어봐'));
  ok('번호 + 명령 "2번 확대"', pf('2번 확대') === JSON.stringify({ goto: 2, then: 'full', fail: null }), pf('2번 확대'));
  ok('이동할 번호를 못 찾으면 받아쓰기도 안 함', pf('에이전트 매니저 워커로 이동해서 들어봐.') === JSON.stringify({ goto: null, then: null, fail: 'nomove' }), pf('에이전트 매니저 워커로 이동해서 들어봐.'));
  for (const [text, want] of [['서버 재시작', 'restart'], ['서버 재시작 해 줘', 'restart'], ['서버 리스타트', 'restart'], ['restart server', 'restart'], ['서버 다시 켜 줘', 'restart'],
    ['재시작', null], ['재시작해 줘', null], ['서버가 재시작됐나', null], ['서버 재시작은 나중에 하자', null], ['서버 재 시작은 나중에', null], ['서버 제 시작은 나중에 하자', null], ['서버 제 시작', 'restart'], ['서버 재 시작', 'restart'], ['서버 채 시작 해줘', 'restart'], ['서버 재시작을 왜 해', null], ['서버 상태 봐 줘', null], ['서버 재설치', null], ['세션 클리어는 나중에', null]]) ok(`서버 재시작 "${text}"`, findFollow(text, undefined, undefined, { anywhere: true }) === want, findFollow(text, undefined, undefined, { anywhere: true }));
  ok('부르면서 한 번에 "헤이 맥북 서버 재시작"', findCalls('헤이 맥북 서버 재시작', MB)[0]?.then === 'restart', findCalls('헤이 맥북 서버 재시작', MB));
  for (const [text, want] of [['세션 클리어', 'clear'], ['세션 초기화', 'clear'], ['clear session', 'clear'], ['세션이 뭐였지', null], ['세션 정리', null], ['클리어 해 줘', null]]) ok(`세션 클리어 "${text}"`, findFollow(text, undefined, undefined, { anywhere: true }) === want, findFollow(text, undefined, undefined, { anywhere: true }));
  for (const [text, want] of [['백로그', 'backlog'], ['백 로그.', 'backlog'], ['backlog', 'backlog']]) ok(`백로그 "${text}"`, findFollow(text, undefined, undefined, { anywhere: true }) === want, findFollow(text, undefined, undefined, { anywhere: true }));
  for (const [text, want] of [['크게', 'full'], ['크게 해 줘', 'full'], ['작게 해.', 'unfull'], ['그게 아니라', null], ['그게 문제야', null], ['수고했어', null]]) ok(`크게 · 작게 "${text}"`, findFollow(text, undefined, undefined, { anywhere: true }) === want, findFollow(text, undefined, undefined, { anywhere: true }));
  for (const [text, want] of [['헤이', 'wait'], ['헤이 크게', 'full'], ['헤이크게', 'full'], ['Hey, listen.', 'listen'], ['하이', null], ['그런데 헤이 크게', null], ['he said', null]]) { const h = findCalls(text, [[]])[0]; ok(`이름 없이 "${text}"`, (h ? (h.then || (h.goto ? 'goto' : 'wait')) : null) === want, h); }
  for (const [text, want] of [['bigger', 'full'], ['Smaller.', 'unfull'], ['make it bigger', 'full'], ['expand', 'full'], ['Zoom out.', 'unfull'], ['number two', 'goto:2'], ['Number 2.', 'goto:2'], ['one more thing', null], ['expect it', null]]) ok(`영어 "${text}"`, findFollow(text, undefined, undefined, { anywhere: true }) === want, findFollow(text, undefined, undefined, { anywhere: true }));
  for (const [text, want] of [['2번', 'goto:2'], ['이번으로 가 줘', 'goto:2'], ['세 번째', 'goto:3'], ['11번', 'goto:11'], ['두부', null], ['작게 보자.', 'unfull'], ['확대', 'full'], ['축소해', 'unfull'], ['확인해 줘', null], ['축구 보자', null], ['확실해', null], ['리슨', 'listen'], ['오늘 날씨 어때', null]]) ok(`이어서 한 말 "${text}"`, findFollow(text) === want, findFollow(text));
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
  execFileSync('say', ['-v', 'Yuna', '-o', a, '[[slnc 2000]] 헤이 맥북, 리슨. [[slnc 9000]] 헤이 맥북, 크게. [[slnc 5000]] 헤이 맥북 [[slnc 2800]] 작게 해. [[slnc 3000]] 헤이 맥북, 2번으로 가 줘. [[slnc 6000]] 헤이 맥북, 리슨. [[slnc 6000]] 헤이. [[slnc 2500]] 크게 해. [[slnc 5000]] 헤이, 세션 클리어 해 줘. [[slnc 4000]] 헤이. [[slnc 8000]] 헤이, 백로그. [[slnc 3000]] 1번. [[slnc 7000]] 헤이, 크게 해. [[slnc 2500]] 작게 해. [[slnc 2500]] 1번. [[slnc 8000]]']);
  execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', a, wav]);
}
const app = await startApp({ port: 7798, ptyPort: 7797, env: { AM_VOICE_DIR: DIR, AM_VOICE_TEST_WAV: wav } });
const { id } = await app.post('/api/workers', { name: 'voicecall-test', cwd: ROOT, args: '--model haiku', permissionMode: 'default' });
await until(async () => ['idle', 'done'].includes((await app.worker(id)).status), 60_000);
await sleep(1500);
const seen = [];
const ws = new WebSocket(app.base.replace('http', 'ws') + '/ws', { headers: { origin: app.base } });
let levels = 0, lastLevel = null;
ws.on('message', (d) => { const m = JSON.parse(d); if (m.type === 'voiceCall') seen.push(m); if (m.type === 'voiceLevel') { levels++; lastLevel = m; } });
await new Promise((r) => ws.on('open', r));
ws.send(JSON.stringify({ type: 'attach', id, snap: false }));

await t.run('VC02 켜면 듣기 시작 → "헤이 맥북 리슨" 에 녹음 시작', async (ok) => {
  await app.post('/api/voicecall', { op: 'name', name: '맥북, macbook' });
  await app.post('/api/voicecall', { op: 'sound', on: false }); // 시험 중 이 PC 에 소리 · 알림을 내지 않는다 — 결과는 server.log 로 본다
  await app.post('/api/voicecall', { op: 'notify', on: false });
  const r = await app.post('/api/voicecall', { op: 'enable' });
  ok('켜짐', r.enabled === true, r);
  ok('듣기 프로세스 준비', !!(await until(async () => (await (await fetch(app.base + '/api/state')).json()).voiceCall?.running, 20_000)));
  await sleep(500);
  if (!seen.length) await until(() => seen.length, 20_000).catch(() => {});
  ok('호출 알림(listen)', !!(await until(() => seen.find((m) => m.listen && m.id === id), 20_000)), seen);
  ok('CLI 녹음 시작', !!(await until(async () => (await app.post('/api/voice', { id, action: 'state' })).rec, 8000)));
  ok('녹음 시작 알림(rec)', !!(await until(() => seen.find((m) => m.rec && m.id === id), 5000)), seen);
  ok('server.log 에 호출 기록', app.output().includes('[voicecall] 호출: 맥북'));
  ok('결과 알림: 듣는 중(call) · 녹음 시작(ok)', !!(await until(() => /결과\(call\): 듣고 있어요/.test(app.output()) && /결과\(ok\): .*녹음 시작/.test(app.output()), 5000)), app.output().split('\n').filter((l) => l.includes('결과(')).slice(-3));
});
await t.run('VC03 녹음 중엔 호출을 듣지 않고, 끝나면 다시 들음 → "크게" 명령', async (ok) => {
  ws.send(JSON.stringify({ type: 'active', on: true })); // 탭을 보고 있다 — OS 알림을 켜도 띄우지 않는다(시험 중 실제 알림이 뜨지 않게 켜기 전에 보낸다)
  await sleep(200);
  await app.post('/api/voicecall', { op: 'notify', on: true });
  await sleep(2800);
  ok('녹음 중 두 번째 호출로 녹음이 끊기지 않음', (await app.post('/api/voice', { id, action: 'state' })).rec === true);
  await app.post('/api/voice', { id, action: 'cancel' });
  ok('명령 알림(full)', !!(await until(() => seen.find((m) => m.cmd === 'full' && m.id === id), 20_000)), seen);
  ok('탭을 보고 있으면 OS 알림 안 띄움', !!(await until(() => /결과\(ok\): .*크게 보기 \(탭을 보고 있어 OS 알림 안 띄움/.test(app.output()), 3000)), app.output().split('\n').filter((l) => l.includes('결과(')).slice(-2));
  await app.post('/api/voicecall', { op: 'notify', on: false });
  ws.send(JSON.stringify({ type: 'active', on: false }));
});
await t.run('VC05 이름만 부르면 받아쓰기 없이 명령 대기 → 이어서 "작게 해"', async (ok) => {
  const from = seen.length; // 앞 단계에서 받은 알림은 보지 않는다
  const after = () => seen.slice(from);
  ok('명령 대기 알림(wait)', !!(await until(() => after().find((m) => m.wait), 20_000)), seen);
  ok('받아쓰기는 켜지지 않음', (await app.post('/api/voice', { id, action: 'state' })).rec === false);
  const l0 = levels;
  ok('기다리는 동안 소리 크기 알림', !!(await until(() => levels > l0 + 3, 3000)), levels - l0);
  ok('소리 크기 알림에 남은 시간(5초 이하) · 말하는 중 여부', typeof lastLevel?.left === 'number' && lastLevel.left <= 5000 && typeof lastLevel.talk === 'boolean', lastLevel);
  ok('이어서 한 명령(unfull)', !!(await until(() => after().find((m) => m.cmd === 'unfull' && m.id === id), 15_000)), after());
});
await t.run('VC06 "헤이 맥북 2번으로" → 워커 번호 이동 명령', async (ok) => {
  ok('goto:2', !!(await until(() => seen.find((m) => m.goto === 2), 15_000)), seen);
});
await t.run('VC07 열어 둔 워커가 없으면 받아쓰기를 켜지 않음', async (ok) => {
  ws.send(JSON.stringify({ type: 'detach' }));
  ok('알림(notarget)', !!(await until(() => seen.find((m) => m.error === 'notarget'), 20_000)), seen.slice(-3));
  ok('결과 알림: 실패(fail)', /결과\(fail\): 열어 둔 워커가 없어요/.test(app.output()), app.output().split('\n').filter((l) => l.includes('결과(')).slice(-2));
  ok('CLI 녹음 안 켜짐', (await app.post('/api/voice', { id, action: 'state' })).rec === false);
});
await t.run('VC08 이름을 비우면 "헤이" 만으로 부르고, 기다리는 동안 이어서 한 말 · 소리 크기를 받는다', async (ok) => {
  await app.post('/api/voicecall', { op: 'name', name: '' });
  ws.send(JSON.stringify({ type: 'attach', id, snap: false }));
  const from = seen.length, l0 = levels, after = () => seen.slice(from);
  ok('명령 대기(wait)', !!(await until(() => after().find((m) => m.wait), 20_000)), after());
  ok('기다리는 동안 소리 크기 알림', !!(await until(() => levels > l0 + 3, 3000)), levels - l0);
  ok('이어서 한 "크게 해" → full', !!(await until(() => after().find((m) => m.cmd === 'full' && m.id === id), 10_000)), after());
});
await t.run('VC09 "세션 클리어" → 열어 둔 워커에 /clear', async (ok) => {
  const from = seen.length, after = () => seen.slice(from), sid = (await app.worker(id)).sessionId;
  const c = await until(() => after().find((m) => m.cmd === 'clear' && m.id === id), 25_000);
  ok('세션 클리어 알림', !!c, after());
  ok('CLI 가 받음(거절 없음)', c && !c.error, c);
  ok('결과 알림: 세션 클리어(ok)', !!(await until(() => /결과\(ok\): .*세션을 비웠어요/.test(app.output()), 5000)));
  ok('새 세션으로 바뀜(/clear 실행)', !!(await until(async () => { const n = (await app.worker(id)).sessionId; return n && n !== sid; }, 15_000)), [sid, (await app.worker(id)).sessionId]);
});
await t.run('VC10 부른 뒤 5초 동안 말이 없으면 듣기를 닫는다', async (ok) => {
  const from = seen.length, after = () => seen.slice(from);
  const w = await until(() => after().find((m) => m.wait), 20_000);
  ok('명령 대기(wait)', !!w, after());
  const t0 = Date.now(), end = await until(() => after().find((m) => m.waitEnd), 9000);
  ok('닫힘 알림(waitEnd)', !!end, after());
  ok('5초쯤 뒤에 닫힘', end && Date.now() - t0 >= 3500, Date.now() - t0);
  ok('server.log 기록', app.output().includes('5초 동안 명령이 없어 듣기를 닫음'));
});
await t.run('VC11 "백로그" → 백로그 창 · 번호를 말하면 그 항목을 바로 보낸다', async (ok) => {
  const role = (await app.worker(id)).name;
  await app.post('/api/memos', { role, op: 'add', text: 'Reply with only the word backlogone' });
  await app.post('/api/memos', { role, op: 'add', text: 'Reply with only the word backlogtwo' });
  const from = seen.length, after = () => seen.slice(from);
  const open = await until(() => after().find((m) => m.cmd === 'backlog' && m.id === id), 25_000);
  ok('백로그 창 알림(2개)', open?.n === 2, after());
  const sent = await until(() => after().find((m) => m.cmd === 'backlogSent' && m.id === id), 15_000);
  ok('1번 보냄', sent?.n === 1 && !sent.error, after());
  const sid = async () => (await app.worker(id)).sessionId;
  ok('CLI 에 1번 글이 들어감', !!(await until(async () => sentTexts(await sid()).some((x) => x.includes('backlogone')), 15_000)), sentTexts(await sid()).slice(-2));
  const memos = (await (await fetch(app.base + '/api/state')).json()).memos?.[role] || [];
  ok('백로그에서 빠지고 2번만 남음', memos.length === 1 && memos[0].text.includes('backlogtwo'), memos);
});
await t.run('VC12 명령 뒤에도 5초 더 듣는다: "헤이, 크게 해" → "작게 해" → "1번" 을 한 번 부르고 이어 말한다', async (ok) => {
  const from = seen.length, after = () => seen.slice(from);
  const full = await until(() => after().find((m) => m.cmd === 'full'), 25_000);
  ok('크게(full) · 듣기 이어짐(keep)', full?.keep === true, after());
  const unfull = await until(() => after().find((m) => m.cmd === 'unfull'), 10_000);
  ok('다시 부르지 않고 작게(unfull) · keep', unfull?.keep === true, after());
  const go = await until(() => after().find((m) => m.goto === 1), 10_000);
  ok('다시 부르지 않고 1번 이동 · keep', go?.keep === true, after());
  ok('마지막 명령 5초 뒤 닫힘(waitEnd)', !!(await until(() => after().find((m) => m.waitEnd), 10_000)), after());
  ok('사이에 다시 부르지 않음(wait 는 처음 한 번까지)', after().filter((m) => m.wait).length <= 1, after().map((m) => JSON.stringify(m)));
});
await t.run('VC04 끄면 듣기 프로세스 종료', async (ok) => {
  await app.post('/api/voicecall', { op: 'disable' });
  ok('멈춤', !!(await until(async () => !(await (await fetch(app.base + '/api/state')).json()).voiceCall?.running, 5000)));
});
fs.writeFileSync(path.join(os.tmpdir(), 'am-vc-server.log'), app.output()); console.log('--- server log ---\n' + app.output().split('\n').filter((l) => /voice|Error|error/.test(l)).slice(-45).join('\n'));
ws.close();
await app.close();
process.exit(t.done() ? 1 : 0);
