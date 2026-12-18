// 크게 보기 터미널 막대의 워커 이름(#term-title)을 실제 마우스로 눌러 이름 바꾸기 — node app/test/rename/ui-test.mjs [mac]
import { startApp, until, sleep, ROOT } from '../cli-draft/harness.mjs';
import { open, tally, OUT } from '../chat-input/cdp.mjs';

const MAC = process.argv[2] === 'mac';
const T = tally(MAC ? 'RENAME-MAC' : 'RENAME-WIN');
const app = await startApp({ port: 7792, ptyPort: 7791 });
const { id } = await app.post('/api/workers', { name: 'rename-a', cwd: ROOT, args: '--model haiku', permissionMode: 'default' });
await until(async () => ['idle', 'done'].includes((await app.worker(id)).status), 60_000);
const b = await open({ port: MAC ? 9462 : 9461, profile: `${OUT}/prof-rename-${MAC ? 'mac' : 'win'}`, mac: MAC });
const { ev, key, cdp } = b;
await cdp('Page.navigate', { url: app.base + '/' });
await sleep(2500);
await ev(`select(${JSON.stringify(id)}); setChatOpen(true); 1`);
await sleep(1000);
const name = () => ev(`document.querySelector('#term-title').textContent`);
// 실제 마우스 클릭 — 화면에 보이는 자리를 눌러야 가려진 요소를 잘못 누르는 걸 잡는다
const clickName = async () => {
  const [x, y] = await ev(`(() => { const r = document.querySelector('#term-title').getBoundingClientRect(); return [r.left + Math.min(20, r.width / 2), r.top + r.height / 2]; })()`);
  for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
  await sleep(150);
};
const editing = () => ev(`!!document.querySelector('#term-title input.rename')`);

await ev(`document.querySelector('#term-title').click(); 1`);
T.eq('보통 화면에서는 입력창 안 뜸', await editing(), false);
await ev(`setTermFull(true); 1`);
await sleep(800);
T.eq('크게 보기 안내', await ev(`document.querySelector('#term-title').title`), await ev(`_t('눌러서 이름 변경')`));
T.eq('보이는 이름이 맨 위에 있음(가려지지 않음)', await ev(`(() => { const r = document.querySelector('#term-title').getBoundingClientRect(); return document.elementFromPoint(r.left + 10, r.top + r.height / 2)?.id; })()`), 'term-title');
await clickName();
T.eq('크게 보기에서 누르면 입력창', await editing(), true);
T.eq('입력창에 지금 이름', await ev(`document.querySelector('#term-title input.rename').value`), 'rename-a');
await b.shot(`${OUT}/rename-${MAC ? 'mac' : 'win'}-edit.png`);
await key('Escape');
await sleep(300);
T.eq('Esc 로 취소', [await editing(), await name()], [false, 'rename-a']);
T.eq('Esc 뒤에도 크게 보기 유지', await ev(`document.body.classList.contains('term-full')`), true);
T.eq('Esc 가 워커를 중단하지 않음', ['idle', 'done'].includes((await app.worker(id)).status), true);
await clickName();
await key('KeyA', MAC ? 4 : 2); // 전체 선택 뒤 타이핑으로 덮어쓰기
await b.type('이름-바꿈');
await key('Enter');
T.eq('Enter 로 저장 → 서버 이름 바뀜', !!(await until(async () => (await app.worker(id)).name === '이름-바꿈', 4000)), true);
await sleep(500);
T.eq('막대에 새 이름', await name(), '이름-바꿈');
T.eq('상세 헤더에도 새 이름', await ev(`document.querySelector('#detail-name').textContent`), '이름-바꿈');
T.eq('카드에도 새 이름', await ev(`document.querySelector('.node[data-id="${id}"] .nname')?.textContent`), '이름-바꿈');
T.eq('저장 뒤에도 크게 보기 유지', await ev(`document.body.classList.contains('term-full')`), true);
await clickName();
await ev(`document.querySelector('#term-title input.rename').blur(); 1`);
await sleep(300);
T.eq('바꾸지 않고 포커스를 잃으면 그대로', [await editing(), await name()], [false, '이름-바꿈']);
await ev(`setChatOpen(false); 1`); await sleep(500);
await clickName();
T.eq('CLI 보기 크게 보기에서도 눌러서 입력창', await editing(), true);
await key('Escape'); await sleep(200);
T.eq('CLI 보기에서 Esc 로 취소', [await editing(), await name()], [false, '이름-바꿈']);
await ev(`setTermFull(false); 1`);
await sleep(600);
T.eq('보통 화면에선 안내 없음', await ev(`document.querySelector('#term-title').title`), '');
T.eq('콘솔 오류 없음', b.logs, []);
b.close();
await app.close();
process.exit(T.done() ? 1 : 0);
