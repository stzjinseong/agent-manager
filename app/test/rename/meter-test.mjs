// 사용량 미터 — 숫자만(이름은 툴팁) · 색은 고정 · 80% 부터 깜빡임 · 캐시 10분 미만 깜빡임 · 세션 프로파일 바탕. node app/test/rename/meter-test.mjs [mac]
import { startApp, until, sleep, ROOT } from '../cli-draft/harness.mjs';
import { open, tally, OUT } from '../chat-input/cdp.mjs';

const MAC = process.argv[2] === 'mac';
const T = tally(MAC ? 'METER-MAC' : 'METER-WIN');
const app = await startApp({ port: 7870, ptyPort: 7869 });
const { id } = await app.post('/api/workers', { name: 'meter', cwd: ROOT, args: '--model haiku', permissionMode: 'default' });
await until(async () => ['idle', 'done'].includes((await app.worker(id)).status), 60_000);
await app.post(`/api/workers/${id}/task`, { text: 'Reply with only ok', mode: 'now' });
await until(async () => (await app.worker(id)).status === 'working', 15000, 100);
await until(async () => ['idle', 'done'].includes((await app.worker(id)).status), 60_000);
const b = await open({ port: MAC ? 9602 : 9601, profile: `${OUT}/prof-meter-${MAC ? 'mac' : 'win'}`, mac: MAC, size: '1280,900' });
const { ev, cdp } = b;
await cdp('Page.navigate', { url: app.base + '/' });
await sleep(2500);
await ev(`select(${JSON.stringify(id)}); setChatOpen(true); 1`);
await sleep(1500);
const tiles = () => ev(`[...document.querySelectorAll('#meters .mt')].map((m) => ({ key: m.dataset.mt, n: m.querySelector('.mt-pc')?.textContent, sub: !!m.querySelector('.mt-sub, .mt-l'), hot: m.classList.contains('hot'), blink: m.classList.contains('blink'), dur: m.style.getPropertyValue('--blink') }))`);
let t = await tiles();
T.eq('컨텍스트 · 5시간 · 주간', t.map((x) => x.key), ['ctx', 'h5', 'wk']);
T.eq('숫자 아래 설명 글 없음', t.some((x) => x.sub), false);
// 툴팁 — 마우스를 올리면 이름이 나온다
const hover = async (sel) => { const [x, y] = await ev(`(() => { const r = document.querySelector('${sel}').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`); await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }); await sleep(300); return ev(`(() => { const t = document.querySelector('.mt-tip'); return t && !t.hidden ? t.textContent : null; })()`); };
T.eq('5시간에 마우스 → 툴팁에 이름', (await hover('#meters .mt[data-mt="h5"]'))?.includes(await ev(`_t('5시간')`)), true);
await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 600 }); await sleep(200);
const setUse = (h5, wk) => ev(`(() => { const now = Date.now(); state.usage = { ...(state.usage || {}), at: now, fiveHour: { pct: ${h5}, resetsAt: now + 25 * 60000, at: now }, sevenDay: { pct: ${wk}, resetsAt: now + 2 * 86400000, at: now } }; renderUsage(); return 1; })()`);
await setUse(80, 50); await sleep(200); t = await tiles();
T.eq('80% → 깜빡임 1.6초 · 50% → 안 깜빡임', [t[1].blink, t[1].dur, t[2].blink], [true, '1.60s', false]);
await setUse(91, 100); await sleep(200); t = await tiles();
T.eq('91% → 0.91초 · 100% → 0.35초(빠르게)', [t[1].dur, t[2].dur], ['0.91s', '0.35s']);
T.eq('색은 값과 상관없이 항목색 그대로', await ev(`(() => { const m = document.querySelector('#meters .mt[data-mt="h5"]'), p = document.createElement('i'); p.style.color = 'var(--m-5h)'; document.body.append(p); const want = getComputedStyle(p).color; p.remove(); return !m.classList.contains('hot') && getComputedStyle(m.querySelector('.mt-pc')).color === want; })()`), true);
T.eq('깜빡임 애니메이션이 숫자에 걸림', await ev(`getComputedStyle(document.querySelector('#meters .mt[data-mt="wk"] .mt-pc')).animationName`), 'mt-blink');
// 캐시 정보가 늦게 와도 보인다 — 자리만 잡아 둔 숨은 칸에서 실제 시간으로 바뀔 때 숨김이 풀려야 한다
await ev(`(() => { const w = state.workers.find((x) => x.id === selected); w.profile.__c = w.profile.cache; w.profile.cache = null; renderUsage(); return 1; })()`); await sleep(100);
T.eq('캐시 정보 오기 전: 자리만(숨김)', await ev(`getComputedStyle(document.querySelector('#meters .mt-cache')).visibility`), 'hidden');
await ev(`(() => { const w = state.workers.find((x) => x.id === selected); w.profile.cache = { at: Date.now() - 20 * 60000, ttl: 3600000 }; renderUsage(); return 1; })()`); await sleep(100);
T.eq('캐시 정보가 오면 보임', await ev(`(() => { const c = document.querySelector('#meters .mt-cache'); return [getComputedStyle(c).visibility, c.hasAttribute('aria-hidden'), /⏱ [0-9]+:[0-9][0-9]/.test(c.textContent)]; })()`), ['visible', false, true]);
// 캐시 — 만료까지 10분 미만이면 깜빡이고, 매초 고쳐도 같은 요소(깜빡임이 처음부터 다시 시작하지 않게)
await ev(`(() => { const w = state.workers.find((x) => x.id === selected); w.profile.cache = { at: Date.now() - 55 * 60000, ttl: 3600000 }; renderUsage(); return 1; })()`); await sleep(200);
T.eq('캐시 5분 남음 → 깜빡임', await ev(`document.querySelector('#meters .mt-cache').classList.contains('soon')`), true);
T.eq('캐시는 미터와 같은 주황으로 깜빡임', await ev(`(() => { const c = document.querySelector('#meters .mt-cache'), p = document.createElement('i'); p.style.color = 'var(--m-ctx)'; document.body.append(p); const want = getComputedStyle(p).color; p.remove(); return [getComputedStyle(c).color === want, getComputedStyle(c).animationName]; })()`), [true, 'mt-blink']);
T.eq('캐시 글자 크기 = % 크기', await ev(`getComputedStyle(document.querySelector('#meters .mt-cache')).fontSize === getComputedStyle(document.querySelector('#meters .mt-pc')).fontSize`), true);
await ev(`window.__cacheEl = document.querySelector('#meters .mt-cache'); 1`); await sleep(1300); await ev(`renderUsage(); 1`);
T.eq('매초 고쳐도 같은 요소', await ev(`window.__cacheEl === document.querySelector('#meters .mt-cache') && window.__cacheEl.isConnected`), true);
await ev(`(() => { const w = state.workers.find((x) => x.id === selected); w.profile.cache = { at: Date.now() - 30 * 60000, ttl: 3600000 }; renderUsage(); return 1; })()`); await sleep(200);
T.eq('캐시 30분 남음 → 안 깜빡임', await ev(`document.querySelector('#meters .mt-cache').classList.contains('soon')`), false);
await b.shot(`${OUT}/meter-${MAC ? 'mac' : 'win'}-normal.png`);
await ev(`setTermFull(true); 1`); await sleep(900);
T.eq('크게 보기에도 같은 미터', await ev(`[...document.querySelectorAll('#meters-full .mt')].map((m) => m.dataset.mt)`), ['ctx', 'h5', 'wk']);
await b.shot(`${OUT}/meter-${MAC ? 'mac' : 'win'}-full.png`);
await ev(`setTermFull(false); 1`); await sleep(700);
// 세션 프로파일 바탕 = 채팅 바탕
const chatBg = await ev(`getComputedStyle(document.querySelector('.chat-view')).backgroundColor`);
await ev(`document.querySelector('#btn-prof').click(); 1`); await sleep(1200);
T.eq('세션 프로파일 바탕 = 채팅 바탕', await ev(`getComputedStyle(document.querySelector('#profile')).backgroundImage.includes(${JSON.stringify(chatBg)})`), true);
T.eq('콘솔 오류 없음', b.logs, []);
b.close();
await app.close();
process.exit(T.done() ? 1 : 0);
