// 카드를 끄는 도중 그 워커가 종료되면 — node app/test/header/drag-exit-test.mjs [mac]
// 다시 그리며 지운 카드를 끌기(dragover)가 다시 끼워 넣어, 목록에 없는 카드가 맨 끝 묶음(다른 폴더)에 옛 상태로 남았다
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startApp, until, sleep, ROOT } from '../cli-draft/harness.mjs';
import { open, tally, OUT } from '../chat-input/cdp.mjs';

const MAC = process.argv[2] === 'mac';
const T = tally(MAC ? 'DRAG-EXIT-MAC' : 'DRAG-EXIT-WIN');
const app = await startApp({ port: 7786, ptyPort: 7785 });
const other = fs.mkdtempSync(path.join(os.tmpdir(), 'am-report-'));
const b = await open({ port: MAC ? 9463 : 9462, profile: `${OUT}/prof-drag-exit-${MAC ? 'mac' : 'win'}`, size: '1400,1000', mac: MAC });
const { ev, cdp } = b;
await cdp('Page.navigate', { url: app.base + '/' });
await sleep(2000);
const mk = async (name, cwd) => { const { id } = await app.post('/api/workers', { name, cwd, args: '--model haiku', permissionMode: 'default', save: true }); await until(async () => ['idle', 'done'].includes((await app.worker(id)).status), 60_000); return id; };
const a = await mk('CL-2', ROOT);
await mk('Report', other);
const c = await mk('bt', ROOT);
await sleep(1000);
// 묶음 · 카드 순서와, 화면이 관리하지 않는(목록에 없는) 카드
const floor = () => ev(`(() => { let g = ''; const o = []; for (const n of document.querySelector('#nodes').children) { if (n.classList.contains('repo-head')) { g = n.dataset.repo; continue; } if (n.classList.contains('node')) o.push({ g, key: n.dataset.id || 'P:' + n.dataset.profile, kept: nodeEls.get(n.dataset.id || 'P:' + n.dataset.profile) === n }); } return o; })()`);

T.eq('CL-2 카드 끌기 시작', await ev(`(() => { const n = document.querySelector('.node[data-id="${a}"]'); n.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: new DataTransfer() })); return dragEl === n; })()`), true);
await app.post(`/api/workers/${a}/kill`, {});
await until(async () => (await app.worker(a)).status === 'exited', 20_000);
await sleep(1500);
T.eq('종료되어 카드가 사라지면 끌기도 끝남', await ev(`dragEl`), null);
await ev(`(() => { const over = document.querySelector('.node[data-id="${c}"]'), r = over.getBoundingClientRect(); over.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, clientX: r.left + 5, clientY: r.top + 5, dataTransfer: new DataTransfer() })); return 1; })()`);
await ev(`document.dispatchEvent(new MouseEvent('mousemove')); 1`);
await sleep(1500);
const f = await floor();
T.eq('목록에 없는 카드 없음', f.filter((x) => !x.kept).map((x) => x.key), []);
T.eq('종료된 워커 카드가 다른 묶음에 남지 않음', f.some((x) => x.key === a), false);
T.eq('CL-2 는 제 폴더 묶음에 대기실 슬롯으로', f.find((x) => x.key === 'P:CL-2')?.g === f.find((x) => x.key === c)?.g, true);
await b.shot(`${OUT}/drag-exit-${MAC ? 'mac' : 'win'}.png`);
T.eq('콘솔 오류 없음', b.logs, []);
b.close();
await app.close();
fs.rmSync(other, { recursive: true, force: true });
process.exit(T.done() ? 1 : 0);
