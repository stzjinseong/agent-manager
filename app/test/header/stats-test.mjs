// 헤더 칩(워커 · 작업 중 …)은 한 줄 — 좁아지면 글자가 두 줄로 접히지 않고, 들어가지 않는 칩은 통째로 숨는다. node app/test/header/stats-test.mjs [mac]
import { startApp, sleep } from '../cli-draft/harness.mjs';
import { open, tally, OUT } from '../chat-input/cdp.mjs';

const MAC = process.argv[2] === 'mac';
const T = tally(MAC ? 'STATS-MAC' : 'STATS-WIN');
const app = await startApp({ port: 7774, ptyPort: 7773 });
const b = await open({ port: MAC ? 9472 : 9471, profile: `${OUT}/prof-stats-${MAC ? 'mac' : 'win'}`, mac: MAC });
await b.cdp('Page.navigate', { url: app.base + '/' });
await sleep(2500);
const check = () => b.ev(`(() => {
  const box = document.querySelector('#stats').getBoundingClientRect();
  return [...document.querySelectorAll('#stats .stat')].map((c) => {
    const r = c.getBoundingClientRect(), shown = getComputedStyle(c).visibility !== 'hidden';
    return { shown, oneLine: c.scrollHeight <= 27 && r.height <= 27, inside: r.top <= box.top + 1 && r.right <= box.right + 0.5 };
  });
})()`);
for (const w of [1400, 1100, 900, 760, 640, 520, 420]) {
  await b.cdp('Emulation.setDeviceMetricsOverride', { width: w, height: 800, deviceScaleFactor: 1, mobile: false });
  await sleep(400);
  const cs = await check();
  T.eq(`${w}px: 칩 글자가 두 줄이 되지 않음`, cs.every((c) => c.oneLine), true);
  T.eq(`${w}px: 보이는 칩은 모두 한 줄 안에 온전히`, cs.filter((c) => c.shown).every((c) => c.inside), true);
  T.eq(`${w}px: 들어가지 않는 칩은 숨김`, cs.filter((c) => !c.inside).every((c) => !c.shown), true);
  console.log(`   ${w}px: 보이는 칩 ${cs.filter((c) => c.shown).length}/${cs.length}`);
  if (w === 640) await b.shot(`${OUT}/stats-${MAC ? 'mac' : 'win'}-640.png`);
}
T.eq('콘솔 오류 없음', b.logs, []);
b.close();
await app.close();
process.exit(T.done() ? 1 : 0);
