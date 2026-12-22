// /btw 를 넣으면 안 되는 때 — node app/test/cli-draft/btw-test.mjs
// B01 클로드가 출력한 글에 곁질문 창 안내 문구('… c to copy … Esc to close')가 있어도 창으로 보지 않는다 — 예전엔 Esc 를 보내 작업이 중단됐다
// B02 종료된 워커에는 거절한다 — 예전엔 대기열에 들어가 다시 띄울 때 첫 지시가 됐다
import { startApp, until, sleep, suite, ROOT } from './harness.mjs';

const t = suite('BTW 제한', process.argv[2]);
const app = await startApp({ port: 7772, ptyPort: 7771 });
const { id } = await app.post('/api/workers', { name: 'btw', cwd: ROOT, args: '--model haiku', permissionMode: 'bypassPermissions' });
const W = () => app.worker(id);
await until(async () => ['idle', 'done'].includes((await W()).status), 60_000);
const chat = (text) => app.post(`/api/workers/${id}/task`, { text, mode: 'now' });

await t.run('B01 출력에 곁질문 창 안내 문구가 있어도 작업을 끊지 않고 곁질문이 들어감', async (ok) => {
  await chat('First print this exact line as plain text: "↑/↓ to scroll · c to copy · f to fork · Esc to close". Then run the bash command `sleep 15` and after it finishes reply DONE.');
  ok('작업 시작', !!(await until(async () => (await W()).status === 'working', 20_000)));
  await sleep(6000); // 안내 문구가 출력되고 sleep 이 도는 중
  const r = await chat('/btw what is 2+2? reply with only the number');
  ok('곁질문으로 들어감', r.btw === true, r);
  ok('곁질문 답이 옴', !!(await until(async () => /4/.test((await W()).btw?.text || ''), 25_000)), (await W()).btw);
  ok('작업이 중단되지 않음', (await W()).status !== 'interrupted', (await W()).status);
  await app.post(`/api/workers/${id}/btw-close`, {});
  ok('본 작업이 끝까지 감(DONE)', !!(await until(async () => ['idle', 'done'].includes((await W()).status), 60_000)), (await W()).status);
});
await t.run('B02 종료된 워커에는 /btw 거절', async (ok) => {
  await app.post(`/api/workers/${id}/kill`, {});
  await until(async () => (await W()).status === 'exited', 20_000);
  const r = await chat('/btw are you there?');
  ok('거절(exited)', r.rejected === 'exited', r);
  ok('대기열에 안 쌓임', ((await W()).queue || []).length === 0, (await W()).queue);
});
await app.close();
process.exit(t.done() ? 1 : 0);
