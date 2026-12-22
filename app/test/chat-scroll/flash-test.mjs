// 요청 막대를 눌러 이전 요청으로 갈 때의 말풍선 강조 테두리 — node app/test/chat-scroll/flash-test.mjs [mac]
// 대화 글을 감싸는 .cv-clip(overflow: clip)이 말풍선 오른쪽 끝에서 잘라, 바깥 2px 테두리의 오른쪽이 보이지 않았다
import { startApp, until, sleep, ROOT } from '../cli-draft/harness.mjs';
import { open, tally, OUT } from '../chat-input/cdp.mjs';

const MAC = process.argv[2] === 'mac';
const T = tally(MAC ? 'FLASH-MAC' : 'FLASH-WIN');
const app = await startApp({ port: 7782, ptyPort: 7781 });
const { id } = await app.post('/api/workers', { name: 'flash', cwd: ROOT, args: '--model haiku', permissionMode: 'default' });
await until(async () => ['idle', 'done'].includes((await app.worker(id)).status), 60_000);
const b = await open({ port: MAC ? 9458 : 9457, profile: `${OUT}/prof-flash-${MAC ? 'mac' : 'win'}`, mac: MAC });
const { ev, cdp } = b;
await cdp('Page.navigate', { url: app.base + '/' });
await sleep(2500);
await ev(`setLang('ko'); select(${JSON.stringify(id)}); if (!chatOpen) setChatOpen(true); 1`);
await sleep(800);
// 실제 대화와 같은 짜임(.cv-list > .cv-clip > .cv-flow > 말풍선)에 강조가 가장 진할 때의 테두리를 그린다
const r = await ev(`(() => {
  const list = document.querySelector('#cv-list');
  list.replaceChildren(Object.assign(document.createElement('div'), { className: 'cv-clip', innerHTML: '<div class="cv-flow">' + ['아주 긴 요청 글 '.repeat(40), '커밋해'].map((t) => '<div class="cv-ev cv-u cv-flash"><div class="cv-lab"><b>나</b></div><div class="cv-msg cv-msg-md">' + t + '</div></div>').join('') + '</div>' }));
  document.querySelectorAll('.cv-flash .cv-msg').forEach((m) => { m.style.animation = 'none'; m.style.boxShadow = '0 0 0 2px var(--accent)'; });
  const clip = list.querySelector('.cv-clip').getBoundingClientRect();
  return { msgs: [...list.querySelectorAll('.cv-msg')].map((m) => { const x = m.getBoundingClientRect(); return [Math.round(x.left), Math.round(x.right)]; }), clip: [Math.round(clip.left), Math.round(clip.right)], hscroll: list.scrollWidth > list.clientWidth };
})()`);
T.eq('강조 테두리(2px) 오른쪽이 잘리는 선 안', r.msgs.every(([, right]) => right + 2 <= r.clip[1]), true);
T.eq('왼쪽도 잘리는 선 안', r.msgs.every(([left]) => left - 2 >= r.clip[0]), true);
T.eq('목록이 옆으로 밀리지 않음', r.hscroll, false);
await b.shot(`${OUT}/flash-${MAC ? 'mac' : 'win'}.png`);
T.eq('콘솔 오류 없음', b.logs, []);
b.close();
await app.close();
process.exit(T.done() ? 1 : 0);
