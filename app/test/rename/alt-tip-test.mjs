// Alt 만 누르고 있을 때 뜨는 키 안내 — node app/test/rename/alt-tip-test.mjs [mac]
import { startApp, until, sleep, ROOT } from '../cli-draft/harness.mjs';
import { open, tally, OUT } from '../chat-input/cdp.mjs';

const MAC = process.argv[2] === 'mac';
const T = tally(MAC ? 'ALTTIP-MAC' : 'ALTTIP-WIN');
const app = await startApp({ port: 7878, ptyPort: 7877 });
const { id } = await app.post('/api/workers', { name: 'alt-tip', cwd: ROOT, args: '--model haiku', permissionMode: 'default' });
await until(async () => ['idle', 'done'].includes((await app.worker(id)).status), 60_000);
const b = await open({ port: MAC ? 9552 : 9551, profile: `${OUT}/prof-alttip-${MAC ? 'mac' : 'win'}`, mac: MAC });
const { ev, cdp } = b;
await cdp('Page.navigate', { url: app.base + '/' });
await sleep(2500);
const holdAlt = async () => {
  await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Alt', code: MAC ? 'AltLeft' : 'AltLeft', windowsVirtualKeyCode: 18, modifiers: 1 });
  await sleep(450);
  const tip = await ev(`document.querySelector('.kbd-tip').hidden ? null : document.querySelector('.kbd-tip').textContent`);
  return tip;
};
const release = async () => { await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Alt', code: 'AltLeft', windowsVirtualKeyCode: 18 }); await sleep(300); };
const ALT = await ev('ALT_KEY');

let tip = await holdAlt(); await release();
T.eq('상세 화면이 닫혀 있으면 V · F 없음', [!!tip, tip?.includes(`${ALT} + V`), tip?.includes(`${ALT} + F`)], [true, false, false]);
await ev(`select(${JSON.stringify(id)}); setChatOpen(true); 1`); await sleep(1000);
tip = await holdAlt();
await b.shot(`${OUT}/alttip-${MAC ? 'mac' : 'win'}-chat.png`);
await release();
T.eq('채팅 보기: V 음성 입력 · F 크게 보기', [tip?.includes(`${ALT} + V`) && tip.includes(await ev(`_t('음성 입력')`)), tip?.includes(`${ALT} + F`) && tip.includes(await ev(`_t('크게 보기')`))], [true, true]);
await ev(`setChatOpen(false); 1`); await sleep(500);
tip = await holdAlt(); await release();
T.eq('CLI 보기: V 없음 · F 있음', [tip?.includes(`${ALT} + V`), tip?.includes(`${ALT} + F`)], [false, true]);
await ev(`setChatOpen(true); setTermFull(true); 1`); await sleep(800);
tip = await holdAlt();
await b.shot(`${OUT}/alttip-${MAC ? 'mac' : 'win'}-full.png`);
await release();
T.eq('크게 보기 중: F 원래 크기로', tip?.includes(await ev(`_t('원래 크기로')`)), true);
T.eq('Alt 를 떼면 안내 닫힘', await ev(`document.querySelector('.kbd-tip').hidden`), true);
T.eq('콘솔 오류 없음', b.logs, []);
b.close();
await app.close();
process.exit(T.done() ? 1 : 0);
