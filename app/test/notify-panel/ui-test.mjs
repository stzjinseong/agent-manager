// 알림 패널(상단 띠 묶음) · 크게 보기 중 다른 워커 상태 알림 — node app/test/notify-panel/ui-test.mjs [mac]
import fs from 'node:fs';
import path from 'node:path';
import { startApp, until, sleep, ROOT } from '../cli-draft/harness.mjs';
import { open, tally, OUT } from '../chat-input/cdp.mjs';

const MAC = process.argv[2] === 'mac';
const T = tally(MAC ? 'NOTIFY-MAC' : 'NOTIFY-WIN');
const app = await startApp({ port: 7916, ptyPort: 7915 });
try {
  const { id: a } = await app.post('/api/workers', { name: 'alpha', cwd: ROOT, args: '--model haiku', permissionMode: 'default' });
  const { id: b2 } = await app.post('/api/workers', { name: 'beta', cwd: ROOT, args: '--model haiku', permissionMode: 'default' });
  for (const id of [a, b2]) await until(async () => ['idle', 'done'].includes((await app.worker(id)).status), 60_000);
  const b = await open({ port: MAC ? 9618 : 9617, profile: `${OUT}/prof-notify-${MAC ? 'mac' : 'win'}`, mac: MAC, size: '1280,820' });
  const { ev, cdp } = b;
  await cdp('Page.navigate', { url: app.base + '/' });
  await sleep(2500);
  await ev(`localStorage.setItem('am.snow', '0'); select(${JSON.stringify(a)}); setChatOpen(true); 1`);
  await sleep(800);
  const panel = () => ev(`(() => { const p = document.querySelector('#top-stack'); return { shown: getComputedStyle(p).display !== 'none', head: p.querySelector('.ts-head').textContent, rows: [...p.querySelectorAll('.ts-row:not([hidden])')].map((r) => r.className.split(' ')[0] + ':' + r.textContent.replace(/\\s+/g, ' ').trim()) }; })()`);
  const p0 = await until(async () => { const x = await panel(); return x.shown ? null : x; }, 5000); // 첫 상태가 오기 전엔 재시작 안내가 잠깐 보인다
  T.eq('알림이 없으면 패널 숨김', p0?.shown, false);
  await ev(`state.serverStale = true; renderStale(); 1`);
  await sleep(300);
  const p1 = await panel();
  T.eq('서버 재시작 안내가 패널의 한 줄로', [p1.shown, p1.head.startsWith('알림1'), p1.rows.length, p1.rows[0]?.startsWith('stale-bar')], [true, true, 1, true]);
  await b.shot(`${OUT}/notify-${MAC ? 'mac' : 'win'}-normal.png`);
  await ev(`state.serverStale = false; renderStale(); 1`);
  // 크게 보기 중 beta 가 실제로 일을 마치면 알림
  await ev(`setTermFull(true); 1`);
  await sleep(500);
  await app.post(`/api/workers/${b2}/task`, { text: '"hi" 한 단어로만 답해. 도구 쓰지 마.' });
  await until(async () => (await app.worker(b2)).status === 'working', 30_000).catch(() => {});
  await until(async () => ['idle', 'done'].includes((await app.worker(b2)).status), 120_000);
  const row = await until(() => ev(`document.querySelector('.ws-row[data-wid="${b2}"]')?.textContent.replace(/\\s+/g, ' ').trim()`), 5000);
  T.eq('beta 가 끝나면 알림 줄', row?.replace(/(방금|\d+초 전)✕$/, 'T✕'), 'beta 워커가 작업을 마쳤어요T✕');
  T.eq('알림이 떠 있으면 테두리 빛이 돎', await ev(`getComputedStyle(document.querySelector('#top-stack'), '::before').animationName`), 'ts-spin');
  T.eq('크게 보기 위에 보임(가려지지 않음)', await ev(`(() => { const r = document.querySelector('.ws-row').getBoundingClientRect(); return document.elementFromPoint(r.left + 40, r.top + r.height / 2)?.closest('.ws-row') != null; })()`), true);
  await sleep(5000);
  T.eq('시간이 지나도 계속 돎', await ev(`getComputedStyle(document.querySelector('#top-stack'), '::before').animationName`), 'ts-spin');
  T.eq('보고 있는 alpha 는 알리지 않음', await ev(`!document.querySelector('.ws-row[data-wid="${a}"]')`), true);
  // 결정 대기(흉내): 남아 있고 강조, 결정이 끝나면 사라짐
  const p2 = await ev(`(() => { window.__fake = { id: 'W999', name: 'gamma', status: 'working', cwd: '/', docs: [], log: [], queue: [], toolCount: 0 }; state.workers.push(__fake); watchWorkerStates(); __fake.status = 'decision'; watchWorkerStates(); return { rows: [...document.querySelectorAll('#top-stack .ts-row:not([hidden])')].map((r) => r.className.split(' ')[0] + ':' + r.textContent.replace(/\\s+/g, ' ').trim()) }; })()`);
  T.eq('결정 대기 줄(맨 위 · 강조)', [p2.rows[0], await ev(`getComputedStyle(document.querySelector('.ws-row.s-decision')).backgroundColor !== 'rgba(0, 0, 0, 0)'`)], ['ws-row:gamma 워커가 결정을 기다리고 있어요방금✕', true]);
  await b.shot(`${OUT}/notify-${MAC ? 'mac' : 'win'}-full.png`);
  // 서버 상태가 새로 오면 화면이 만든 가짜 워커는 지워진다 — 넣고 바꾸고 읽는 것을 한 번에
  T.eq('결정이 끝나면 결정 줄은 빠지고 완료 줄', await ev(`(() => { if (!state.workers.includes(__fake)) { __fake.status = 'decision'; state.workers.push(__fake); wsLast.set('W999', 'decision'); } __fake.status = 'done'; watchWorkerStates(); const r = document.querySelector('.ws-row[data-wid="W999"]'); return [document.querySelectorAll('.ws-row[data-wid="W999"]').length, r.textContent.replace(/\\s+/g, ' ').trim()]; })()`), [1, 'gamma 워커가 작업을 마쳤어요방금✕']);
  // 누르면 그 워커로 — 크게 보기 유지, 채팅 화면
  await ev(`setChatOpen(false); document.querySelector('.ws-row[data-wid="${b2}"]').click(); 1`);
  await sleep(500);
  T.eq('알림을 누르면 그 워커 · 채팅 · 크게 보기 유지', await ev(`[selected, chatOpen, document.body.classList.contains('term-full'), !document.querySelector('.ws-row[data-wid="${b2}"]')]`), [b2, true, true, true]);
  T.eq('✕ 는 닫기만', await ev(`(() => { const s = selected; wsAdd(state.workers.find((w) => w.id === ${JSON.stringify(a)}), 'done'); document.querySelector('.ws-row[data-wid="${a}"] .ts-x').click(); return selected === s && !document.querySelector('.ws-row[data-wid="${a}"]'); })()`), true);
  // 원래 크기에서는 알리지 않음 · 크게 보기에서 종료 알림 · 10초 뒤 사라짐 (alpha 의 상태를 화면에서만 바꿔 본다)
  await ev(`setTermFull(false); state.workers.find((w) => w.id === ${JSON.stringify(a)}).status = 'interrupted'; watchWorkerStates(); 1`);
  T.eq('원래 크기로 바꾸면 워커 소식은 모두 지워짐', await ev(`document.querySelectorAll('.ws-row').length`), 0);
  T.eq('원래 크기에서는 알리지 않음', await ev(`!document.querySelector('.ws-row[data-wid="${a}"]')`), true);
  await ev(`setTermFull(true); state.workers.find((w) => w.id === ${JSON.stringify(a)}).status = 'exited'; watchWorkerStates(); 1`);
  T.eq('종료 알림', await ev(`document.querySelector('.ws-row[data-wid="${a}"]')?.textContent.replace(/\\s+/g, ' ').trim()`), 'alpha 워커가 종료됐어요방금✕');
  // 저절로 닫히지 않는다 — 시간이 지나도, 그 워커를 골라도
  await sleep(11_000);
  T.eq('10초가 지나도 남음', await ev(`!!document.querySelector('.ws-row[data-wid="${a}"]')`), true);
  // '듣고 있어요' 창이 떠도 패널을 덮지 않고 그 아래에
  await ev(`onVoiceCall({ wait: true, name: '루나' }); 1`);
  await sleep(500);
  T.eq('듣고 있어요 창은 알림 패널 아래', await ev(`(() => { const p = document.querySelector('#top-stack').getBoundingClientRect(), v = document.querySelector('.vc-wait').getBoundingClientRect(); return v.top >= p.bottom && !!document.querySelector('.ws-row[data-wid="${a}"]'); })()`), true);
  await b.shot(`${OUT}/notify-${MAC ? 'mac' : 'win'}-vcwait.png`);
  await ev(`vcWaitCancel(); 1`);
  await ev(`wsAdd(state.workers.find((w) => w.id === ${JSON.stringify(b2)}), 'done'); select(${JSON.stringify(a)}); 1`);
  await sleep(800);
  T.eq('그 워커를 열면 그 워커의 줄만 닫힘(알림 줄을 누르지 않고 열어도)', await ev(`[!document.querySelector('.ws-row[data-wid="${a}"]'), !!document.querySelector('.ws-row[data-wid="${b2}"]')]`), [true, true]);
  // 예외: 백그라운드 대기는 10초 뒤 저절로 닫힌다
  await ev(`wsAdd({ id: 'W998', name: 'gamma' }, 'done'); wsAdd(state.workers.find((w) => w.id === ${JSON.stringify(b2)}), 'waiting'); 1`);
  T.eq('백그라운드 대기 알림', await ev(`!!document.querySelector('.ws-row.s-waiting[data-wid="${b2}"]')`), true);
  await sleep(10_500);
  T.eq('백그라운드 대기만 10초 뒤 저절로 닫힘(다른 줄은 남음)', await ev(`[!document.querySelector('.ws-row.s-waiting'), !!document.querySelector('.ws-row[data-wid="W998"]')]`), [true, true]);
  await ev(`document.querySelector('.ts-clear').click(); 1`);
  await sleep(300);
  T.eq('모두 지우기로 닫으면 패널도 숨김', (await panel()).shown, false);
  T.eq('콘솔 오류 없음', b.logs, []);
  b.close();
} finally {
  await app.close();
}
process.exit(T.done() ? 1 : 0);
