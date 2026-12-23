// Alt+C(맥 ⌥C)로 채팅 / CLI 전환 — node app/test/chat-toggle/ui-test.mjs [mac]
import { startApp, until, sleep, ROOT } from '../cli-draft/harness.mjs';
import { open, tally, OUT } from '../chat-input/cdp.mjs';

const MAC = process.argv[2] === 'mac';
const T = tally(MAC ? 'CHATTOGGLE-MAC' : 'CHATTOGGLE-WIN');
const app = await startApp({ port: 7886, ptyPort: 7885 });
try {
  const { id } = await app.post('/api/workers', { name: 'toggle', cwd: ROOT, args: '--model haiku', permissionMode: 'default' });
  await until(async () => ['idle', 'done'].includes((await app.worker(id)).status), 60_000);
  const b = await open({ port: MAC ? 9588 : 9587, profile: `${OUT}/prof-toggle-${MAC ? 'mac' : 'win'}`, mac: MAC, size: '1280,1000' });
  const { ev, cdp, key } = b;
  await cdp('Page.navigate', { url: app.base + '/' });
  await sleep(2500);
  await ev(`select(${JSON.stringify(id)}); setChatOpen(false); term.focus(); 1`);
  await sleep(800);
  // 맥 ⌥C 는 글자 'ç' 를 낸다
  const altC = () => key('KeyC', 1, MAC ? { key: 'ç', text: 'ç' } : {});
  await altC();
  await sleep(500);
  T.eq('CLI(터미널 포커스)에서 → 채팅', await ev(`[chatOpen, document.activeElement === chatForm.text || !!chatForm.text._richEl?.contains(document.activeElement)]`), [true, true]);
  T.eq('채팅 입력칸에 글자가 들어가지 않음', await ev(`chatForm.text.value + (chatForm.text._richEl?.textContent || '')`), '');
  await altC();
  await sleep(300);
  T.eq('채팅(입력칸 포커스)에서 → CLI', await ev(`[chatOpen, !!document.activeElement?.closest('#term')]`), [false, true]);
  T.eq('선택 기억(localStorage)', await ev(`localStorage.getItem(CHAT_KEY)`), '0');
  T.eq('전환 버튼 툴팁에 단축키', await ev(`document.querySelector('.cv-seg [data-cv="chat"]').title`), await ev(`'채팅 / CLI 전환 (' + ALT_KEY + '+C)'`));
  T.eq('Alt 안내에 단축키', await ev(`kbdTipHtml(null).includes('+ C')`), true);
  await ev(`closeDetail(); 1`);
  await sleep(300);
  await altC();
  await sleep(200);
  T.eq('상세 화면이 닫혀 있으면 무시', await ev(`chatOpen`), false);
  b.close();
} finally {
  await app.close();
}
process.exit(T.done() ? 1 : 0);
