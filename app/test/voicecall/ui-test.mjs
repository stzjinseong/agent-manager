// 음성 호출 화면 — node app/test/voicecall/ui-test.mjs [mac]
// 설정 메뉴(전송·개행 키)의 음성 호출 칸: 사전 점검 → 확인 화면(용량 · 모델 출처) → 취소, 설치된 뒤의 이름 칸 · 켜기/끄기, 호출 알림을 받은 화면 동작
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startApp, until, sleep, ROOT } from '../cli-draft/harness.mjs';
import { open, tally, OUT } from '../chat-input/cdp.mjs';

const MAC = process.argv[2] === 'mac';
const T = tally(MAC ? 'VOICECALL-UI-MAC' : 'VOICECALL-UI-WIN');
const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'am-vc-empty-'));
const app = await startApp({ port: 7792, ptyPort: 7791, env: { AM_VOICE_DIR: empty } });
const { id } = await app.post('/api/workers', { name: 'vc-ui', cwd: ROOT, args: '--model haiku', permissionMode: 'default' });
await until(async () => ['idle', 'done'].includes((await app.worker(id)).status), 60_000);
const b = await open({ port: MAC ? 9454 : 9453, profile: `${OUT}/prof-vc-${MAC ? 'mac' : 'win'}`, mac: MAC });
const { ev, cdp } = b;
await cdp('Page.navigate', { url: app.base + '/' });
await sleep(2500);
await ev(`select(${JSON.stringify(id)}); 1`);
await sleep(800);

await ev(`document.querySelector('#btn-keys').click(); 1`);
T.eq('메뉴에 음성 호출 칸', await ev(`document.querySelector('#vc-box .pop-h')?.textContent`), '음성 호출');
T.eq('기본 이름으로 안내', await ev(`document.querySelector('#vc-box').textContent.includes('헤이 클로드 리슨')`), true);
await ev(`document.querySelector('[data-vc="check"]').click(); 1`);
T.eq('사전 점검 결과', await until(() => ev(`document.querySelectorAll('.vc-checks li').length`), 15000), 7);
T.eq('모델 출처 표기', await ev(`document.querySelector('.vc-lic')?.textContent.includes('SenseVoice-Small') && document.querySelector('.vc-lic a')?.href.includes('MODEL_LICENSE')`), true);
T.eq('용량 안내', await ev(`/약 \\d+MB/.test(document.querySelector('#vc-box').textContent)`), true);
await b.shot(`${OUT}/voicecall-${MAC ? 'mac' : 'win'}-confirm.png`);
await ev(`document.querySelector('[data-vc="cancel"]').click(); 1`);
T.eq('취소하면 처음 화면', await ev(`!!document.querySelector('[data-vc="check"]')`), true);
T.eq('취소 뒤 아무것도 설치 안 됨', fs.readdirSync(empty).length, 0);

// 설치된 상태의 칸(이름 · 켜기)
// 서버 상태가 오면 다시 그려지므로 그리기 · 포커스를 한 번에 한다(포커스가 칸 안에 있으면 다시 그리지 않는다)
T.eq('이름 칸', await ev(`(() => { state.voiceCall = { ...state.voiceCall, installed: true, enabled: false }; vcPaint(); const i = document.querySelector('#vc-name'); i.focus(); const v = i.value; i.value = '맥북, macbook'; return v; })()`), '클로드, claude');
await b.key('Enter');
T.eq('Enter 로 이름 저장', !!(await until(async () => (await (await fetch(app.base + '/api/state')).json()).voice?.call?.name === '맥북, macbook', 3000)), true);
await until(() => ev(`state.voice?.call?.name === '맥북, macbook'`), 3000);
T.eq('저장한 이름이 칸에 보임', await ev(`(() => { state.voiceCall = { ...state.voiceCall, installed: true, enabled: true, running: true, device: 'MacBook Pro 마이크' }; vcPaint(); document.querySelector('#vc-name').focus(); return document.querySelector('#vc-name').value; })()`), '맥북, macbook');
await b.shot(`${OUT}/voicecall-${MAC ? 'mac' : 'win'}-installed.png`);
await ev(`document.querySelector('#btn-keys').click(); 1`);

// 호출 알림을 받은 화면
await ev(`setChatOpen(false); 1`);
await ev(`onVoiceCall({ id: ${JSON.stringify(id)}, listen: true }); 1`);
T.eq('listen: 채팅 열림', await ev('chatOpen'), true);
await ev(`onVoiceCall({ id: ${JSON.stringify(id)}, cmd: 'full' }); 1`);
T.eq('full: 크게 보기', await ev(`document.querySelector('#term-wrap').classList.contains('full')`), true);
await ev(`onVoiceCall({ id: ${JSON.stringify(id)}, cmd: 'unfull' }); 1`);
T.eq('unfull: 원래 크기', await ev(`document.querySelector('#term-wrap').classList.contains('full')`), false);
// 녹음이 켜졌다는 알림: 화면 가장자리 빛 · 탭 제목 🔴 · 탭 아이콘
await ev(`onVoiceCall({ id: ${JSON.stringify(id)}, rec: true }); 1`);
T.eq('가장자리 빛', await ev(`document.body.classList.contains('vc-rec')`), true);
T.eq('탭 제목 🔴', await ev(`document.title.startsWith('🔴 ')`), true);
T.eq('탭 아이콘', await ev(`decodeURIComponent(document.querySelector('#favicon').href).includes('#e5484d')`), true);
T.eq('가운데 알림 없음', await ev(`!document.querySelector('.vc-flash')`), true);
await b.shot(`${OUT}/voicecall-${MAC ? 'mac' : 'win'}-recglow.png`);
T.eq('녹음이 아니면(서버 확인) 표시가 꺼짐', await until(() => ev(`!document.body.classList.contains('vc-rec') && !document.title.startsWith('🔴')`), 4000), true);
// 띵 소리 켜기/끄기
await ev(`document.querySelector('#btn-keys').click(); state.voiceCall = { ...state.voiceCall, installed: true }; vcPaint(); document.querySelector('#vc-sound').click(); 1`);
T.eq('소리 끄기 저장', !!(await until(async () => (await (await fetch(app.base + '/api/state')).json()).voice?.call?.sound === false, 3000)), true);
await ev(`document.querySelector('#btn-keys').click(); 1`);
T.eq('콘솔 오류 없음', b.logs, []);
b.close();
await app.close();
fs.rmSync(empty, { recursive: true, force: true });
process.exit(T.done() ? 1 : 0);
