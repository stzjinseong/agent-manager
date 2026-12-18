// 크게 보기에서도 같은 스크롤 연출 · 전환 뒤 포커스 · / 키 (실제 CLI) — node app/test/chat-scroll/full-test.mjs [mac]
import { startApp, until, sleep, ROOT } from '../cli-draft/harness.mjs';
import { open, tally, OUT } from '../chat-input/cdp.mjs';

const MAC = process.argv[2] === 'mac';
const T = tally(MAC ? 'CHATFULL-MAC' : 'CHATFULL-WIN');
const app = await startApp({ port: 7886, ptyPort: 7885 });
const { id } = await app.post('/api/workers', { name: 'full-scroll', cwd: ROOT, args: '--model haiku', permissionMode: 'default' });
const idle = () => until(async () => ['idle', 'done'].includes((await app.worker(id)).status), 90_000);
await idle(); await sleep(1500);
const b = await open({ port: MAC ? 9502 : 9501, profile: `${OUT}/prof-cfull-${MAC ? 'mac' : 'win'}`, mac: MAC });
const { ev, key, cdp } = b;
await cdp('Page.navigate', { url: app.base + '/' });
await sleep(2500);
await ev(`select(${JSON.stringify(id)}); setChatOpen(true); 1`);
await sleep(1000);
const ask = (text) => app.post(`/api/workers/${id}/task`, { text, mode: 'now' });
await ask('Reply with 40 numbered lines, each just the word line. No other text.');
await idle(); await sleep(2500);

async function record(label, prompt) {
  await ev(`(() => { const l = document.querySelector('#cv-list'); const rec = window.__rec = []; const f = () => { if (window.__rec !== rec) return; rec.push(Math.round(l.scrollTop - chatShift(chatFlow(l)))); if (rec.length < 3000) requestAnimationFrame(f); }; f(); return 1; })()`);
  await ask(prompt);
  await until(async () => (await app.worker(id)).status === 'working', 15_000, 100);
  await idle(); await sleep(2500);
  const rec = await ev('window.__rec');
  const steps = rec.slice(1).map((v, i) => v - rec[i]).filter((d) => d > 0);
  // 한 번의 스크롤 = 연속으로 움직인 프레임 묶음. 부드러우면 한 묶음이 여러 프레임에 걸친다
  let runs = [], cur = 0;
  for (let i = 1; i < rec.length; i++) { if (rec[i] > rec[i - 1]) cur++; else if (cur) { runs.push(cur); cur = 0; } }
  if (cur) runs.push(cur);
  const up = Math.max(0, ...rec.slice(1).map((v, i) => rec[i] - v));
  console.log(`   ${label}: 움직인 프레임 묶음 ${JSON.stringify(runs)} · 한 프레임 최대 ${Math.max(0, ...steps)}px · 위로 튄 최대 ${up}px`);
  return { runs, max: Math.max(0, ...steps), up };
}
const normal = await record('보통 화면', 'Reply with 12 numbered short lines about cats.');
T.eq('보통 화면: 여러 프레임에 걸쳐 내려감', normal.runs.some((n) => n >= 8), true);
T.eq('보통 화면: 답 오기 전 위로 튀지 않음', normal.up <= 2, true);
await ev(`setTermFull(true); 1`);
await sleep(800);
const full = await record('크게 보기', 'Reply with 12 numbered short lines about dogs.');
T.eq('크게 보기: 여러 프레임에 걸쳐 내려감', full.runs.some((n) => n >= 8), true);
T.eq('크게 보기: 답 오기 전 위로 튀지 않음', full.up <= 2, true);
// 포커스
await ev(`setTermFull(false); 1`); await sleep(700);
await ev(`chatForm.text.focus(); 1`);
await key('KeyF', 1, { key: MAC ? 'ƒ' : 'f' });
await sleep(800);
T.eq('입력칸에서 Alt+F 로 크게 보기 → 입력칸 포커스 유지', await ev(`document.body.classList.contains('term-full') && isChatInput(document.activeElement)`), true);
await key('KeyF', 1, { key: MAC ? 'ƒ' : 'f' });
await sleep(800);
T.eq('다시 Alt+F 로 돌아와도 입력칸 포커스', await ev(`!document.body.classList.contains('term-full') && isChatInput(document.activeElement)`), true);
await ev(`document.querySelector('#btn-full').click(); 1`);
await sleep(800);
await ev(`term.focus(); 1`); // 가려진 터미널에 포커스가 남아 있는 경우
await key('Slash', 0, { key: '/', text: '/' });
await sleep(300);
T.eq('크게 보기에서 / → 입력칸 포커스, / 는 안 들어감', [await ev('isChatInput(document.activeElement)'), await ev('chatForm.text.value')], [true, '']);
await ev(`setChatOpen(false); 1`); await sleep(500);
await ev(`setTermFull(false); 1`); await sleep(800);
T.eq('CLI 보기에서 전환하면 터미널로 포커스', await ev(`document.activeElement === term.textarea`), true);
T.eq('콘솔 오류 없음', b.logs, []);
b.close();
await app.close();
process.exit(T.done() ? 1 : 0);
