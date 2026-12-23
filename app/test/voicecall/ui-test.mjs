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
await ev(`setLang('ko'); select(${JSON.stringify(id)}); 1`); // 앞선 실행이 영어로 바꿔 둔 채 끝났을 수 있다
await sleep(800);

await ev(`document.querySelector('#btn-keys').click(); 1`);
await b.shot(`${OUT}/voicecall-${MAC ? 'mac' : 'win'}-keys.png`);
T.eq('키 안내: 키 칸과 설명이 겹치지 않음', await ev(`[...document.querySelectorAll('.keys-guide .kg-k')].every((k) => { const t = k.nextElementSibling; return !t || k.getBoundingClientRect().right <= t.getBoundingClientRect().left + 0.5; })`), true);
T.eq('메뉴에 음성 호출 칸', await ev(`document.querySelector('#vc-box .pop-h')?.textContent`), '음성 호출');
T.eq('기본 이름 · 녹음 단어로 안내', await ev(`(() => { const t = document.querySelector('#vc-box').textContent; return t.includes('"헤이 클로드"') && t.includes('"리슨"'); })()`), true);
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
T.eq('이름 칸', await until(async () => (await ev(`(() => { document.activeElement?.blur(); state.voiceCall = { ...state.voiceCall, installed: true, enabled: true }; vcPaint(); const i = document.querySelector('#vc-name'); i.focus(); const v = i.value; i.value = '맥북, macbook'; return v; })()`)) === '클로드, claude' ? '클로드, claude' : null, 3000), '클로드, claude');
await b.key('Enter');
T.eq('Enter 로 이름 저장', !!(await until(async () => (await (await fetch(app.base + '/api/state')).json()).voice?.call?.name === '맥북, macbook', 3000)), true);
await until(() => ev(`state.voice?.call?.name === '맥북, macbook'`), 3000);
T.eq('녹음 단어 칸 기본값', await ev(`(() => { state.voiceCall = { ...state.voiceCall, installed: true, enabled: true }; vcPaint(); const i = document.querySelector('#vc-listen'); i.focus(); const v = i.value; i.value = '받아써, 리슨'; return v; })()`), '리슨, listen');
await b.key('Enter');
T.eq('Enter 로 녹음 단어 저장', !!(await until(async () => (await (await fetch(app.base + '/api/state')).json()).voice?.call?.listen?.join(',') === '받아써,리슨', 3000)), true);
await until(() => ev(`state.voice?.call?.listen?.[0] === '받아써'`), 3000);
T.eq('저장한 이름이 칸에 보임', await ev(`(() => { state.voiceCall = { ...state.voiceCall, installed: true, enabled: true, running: true, device: 'MacBook Pro 마이크' }; vcPaint(); document.querySelector('#vc-name').focus(); return document.querySelector('#vc-name').value; })()`), '맥북, macbook');
await b.shot(`${OUT}/voicecall-${MAC ? 'mac' : 'win'}-installed.png`);
await ev(`document.querySelector('#btn-keys').click(); 1`);

// 이름을 비우면 '헤이' 만으로 — 창 제목은 '듣고 있어요'
T.eq('이름 비우면 저장', !!(await until(async () => { await ev(`(() => { if (keysPop.hidden) setKeysPop(true); document.activeElement?.blur(); state.voiceCall = { ...state.voiceCall, installed: true, enabled: true }; vcPaint(); const i = document.querySelector('#vc-name'); i.focus(); i.value = ''; i.blur(); })(); 1`); return (await (await fetch(app.base + '/api/state')).json()).voice?.call?.name === ''; }, 4000)), true);
await until(() => ev(`state.voice?.call?.name === ''`), 3000);
await ev(`onVoiceCall({ wait: true, name: '' }); 1`);
T.eq('이름 없으면 창 제목 듣고 있어요', await until(() => ev(`document.querySelector('.vc-wait.on .vw-h b')?.textContent`), 2000), '듣고 있어요');
await ev(`vcWait(false); 1`);
T.eq('줄표(—) 없음', await ev(`!document.querySelector('.vc-wait').textContent.includes('—')`), true);
await ev(`api('/api/voicecall', { op: 'name', name: '맥북, macbook' }); 1`);
await until(() => ev(`state.voice?.call?.name === '맥북, macbook'`), 3000);
// 꺼져 있으면 입력칸 없이 제목 · 상태 · 스위치만
T.eq('꺼짐: 입력칸 없음, 스위치만', await ev(`(() => { if (keysPop.hidden) setKeysPop(true); document.activeElement?.blur(); state.voiceCall = { ...state.voiceCall, installed: true, enabled: false }; vcPaint(); const b = document.querySelector('#vc-box'); return [!b.querySelector('input'), b.querySelector('.vc-switch')?.getAttribute('aria-checked')]; })()`), [true, 'false']);
T.eq('켜짐: 이름 · 녹음 단어 · 끝 단어 · 알림음 · OS 알림', await ev(`(() => { state.voiceCall = { ...state.voiceCall, installed: true, enabled: true, running: true }; vcPaint(); return ['#vc-name', '#vc-listen', '#voice-end', '#vc-sound', '#vc-notify'].every((q) => document.querySelector('#vc-box ' + q)); })()`), true);
T.eq('OS 알림 켜짐: 알림 시험 · 알림 설정 열기 · 안내', await ev(`(() => { const n = document.querySelector('#vc-box .vc-ntf'); return n ? [...n.querySelectorAll('[data-vc]')].map((x) => x.dataset.vc).join(',') + '|' + n.querySelector('small').textContent.includes(IS_MAC ? 'Claude 키우기' : 'Windows PowerShell') : null; })()`), 'notifyTest,notifySettings|true');
await b.shot(`${OUT}/voicecall-${MAC ? 'mac' : 'win'}-settings-notify.png`);
T.eq('이름 · 녹음 단어 · 끝 단어가 한 줄', await ev(`new Set(['#vc-name', '#vc-listen', '#voice-end'].map((q) => Math.round(document.querySelector(q).getBoundingClientRect().top))).size`), 1);
T.eq('쓰는 법: 지금 이름 · 녹음 단어 · 끝 단어로', await ev(`(() => { const t = document.querySelector('#vc-box .vc-how')?.textContent || ''; return t.includes('"헤이, 맥북" 라고 부르면') && t.includes('"받아써"') && t.includes('끝에 "오버" 하면 보내고') && t.includes('"세션 클리어"'); })()`), true);
T.eq('메뉴가 넓어짐(600px)', await ev(`Math.round(keysPop.getBoundingClientRect().width)`), 600);
await ev(`document.querySelector('#vc-notify').click(); 1`);
T.eq('OS 알림 끄면 그 줄 숨김', await until(() => ev(`!document.querySelector('#vc-box .vc-ntf')`), 2000), true);
T.eq('OS 알림 끄기 저장', !!(await until(async () => (await (await fetch(app.base + '/api/state')).json()).voice?.call?.notify === false, 3000)), true);
await b.shot(`${OUT}/voicecall-${MAC ? 'mac' : 'win'}-settings.png`);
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
// 이름만 불렀을 때: 받아쓰기 띠 · 가장자리 빛 없이 '듣고 있어요' 창 — 할 수 있는 말 목록, 명령 · Esc 까지 떠 있다
await ev(`onVoiceCall({ id: ${JSON.stringify(id)}, wait: true, name: '맥북' }); 1`);
T.eq('듣고 있어요 창', await until(() => ev(`document.querySelector('.vc-wait.on')?.textContent.includes('맥북 듣고 있어요')`), 2000), true);
T.eq('다른 이름으로 부르면 그 이름 그대로', await ev(`(() => { onVoiceCall({ wait: true, name: 'macbook' }); const t = document.querySelector('.vc-wait .vw-h b').textContent; onVoiceCall({ wait: true, name: '맥북' }); return t; })()`), 'macbook 듣고 있어요');
T.eq('할 수 있는 말 목록(녹음 단어는 설정한 말)', await ev(`[...document.querySelectorAll('.vc-wait .vw-say b')].map((b) => b.textContent).join(',')`), '"받아써","크게","작게","백로그","세션 클리어","서버 재시작"');
await ev(`vcLevel(0.6); 1`);
T.eq('소리가 크면 반짝이가 커짐', await ev(`parseFloat(document.querySelector('.vc-wait .vw-spark').style.getPropertyValue('--lv')) > 0.8`), true);
await ev(`vcLevel(0); 1`);
T.eq('조용하면 반짝이 작음', await ev(`parseFloat(document.querySelector('.vc-wait .vw-spark').style.getPropertyValue('--lv'))`), 0);
const left = (v, ms, talk) => ev(`(() => { vcLevel(${v}, ${ms}, ${talk}); const x = document.querySelector('.vc-wait .vw-left'); return [x.querySelector('small').textContent, Math.round(parseFloat(x.querySelector('i').style.width)), x.classList.contains('talk')]; })()`);
T.eq('남은 시간 표시(처음 = 막대 가득)', await left(0.2, 3200, false), ['4초 뒤 닫혀요 · Esc 로 닫기', 100, false]);
T.eq('남은 시간이 줄면 막대도 줄어듦', await left(0.2, 1600, false), ['2초 뒤 닫혀요 · Esc 로 닫기', 50, false]);
T.eq('시간이 다 됐어도 말하는 중이면 기다린다고 표시', await left(0.6, 0, true), ['말이 끝날 때까지 기다려요 · Esc 로 닫기', 0, true]);
T.eq('명령을 알아들어 시간이 다시 늘면 새로 시작', await left(0.2, 5000, false), ['5초 뒤 닫혀요 · Esc 로 닫기', 100, false]);
await ev(`vcLevel(0.5); 1`);
T.eq('받아쓰기 띠 · 빛 없음', await ev(`document.querySelector('.cv-dict').hidden && !document.body.classList.contains('vc-rec')`), true);
await b.shot(`${OUT}/voicecall-${MAC ? 'mac' : 'win'}-wait.png`);
await sleep(2500);
T.eq('시간이 지나도 그대로', await ev(`!!document.querySelector('.vc-wait.on')`), true);
await ev(`chatForm.text.focus(); 1`);
await b.key('Escape');
T.eq('Esc 로 닫힘', await ev(`!document.querySelector('.vc-wait.on')`), true);
T.eq('Esc 가 작업 중단으로 가지 않음', ['idle', 'done'].includes((await app.worker(id)).status), true);
await ev(`onVoiceCall({ id: ${JSON.stringify(id)}, wait: true, name: '맥북' }); 1`);
await until(() => ev(`!!document.querySelector('.vc-wait.on')`), 2000);
await ev(`document.querySelector('.vc-wait [data-vcw="close"]').click(); 1`);
T.eq('✕ 로 닫힘', await ev(`!document.querySelector('.vc-wait.on')`), true);
await ev(`onVoiceCall({ id: ${JSON.stringify(id)}, wait: true, name: '맥북' }); onVoiceCall({ id: ${JSON.stringify(id)}, cmd: 'full' }); 1`);
T.eq('명령이 오면 닫힘', await ev(`!document.querySelector('.vc-wait.on')`), true);
await ev(`setTermFull(false); onVoiceCall({ id: ${JSON.stringify(id)}, wait: true, name: '맥북' }); onVoiceCall({ waitEnd: true }); 1`);
T.eq('서버가 끝을 알리면 닫힘', await ev(`!document.querySelector('.vc-wait.on')`), true);
// 워커 번호로 이동: 창에 번호 목록, "goto:N" 이면 그 워커를 고르고 크게 보기는 그대로
const { id: id2 } = await app.post('/api/workers', { name: 'vc-ui-2', cwd: ROOT, args: '--model haiku', permissionMode: 'default' });
await until(async () => ['idle', 'done'].includes((await app.worker(id2)).status), 60_000);
await sleep(800);
await ev(`onVoiceCall({ id: ${JSON.stringify(id)}, wait: true, name: '맥북' }); 1`);
await until(() => ev(`!!document.querySelector('.vc-wait.on')`), 2000);
T.eq('창에 워커 번호 목록', await ev(`[...document.querySelectorAll('.vw-workers li')].map((l) => l.querySelector('b').textContent + ':' + l.querySelector('span').textContent).join(',')`), '1:vc-ui,2:vc-ui-2');
T.eq('지금 워커 표시', await ev(`document.querySelector('.vw-workers li.on span')?.textContent`), 'vc-ui');
await ev(`(() => { const w = state.workers.find((x) => x.id === ${JSON.stringify(id2)}); w.status = 'done'; w.doneAt = Date.now(); vcWaitRefresh(); })(); 1`);
T.eq('끝났는데 확인 안 한 워커는 깜빡임', await until(() => ev(`document.querySelector('.vw-workers li.attn span')?.textContent`), 2000), 'vc-ui-2');
T.eq('확인 안 한 완료 표시', await ev(`document.querySelector('.vw-workers li.attn small').textContent`), '완료 · 확인 전');
const row = (sel) => ev(`(() => { const l = document.querySelector('.vw-workers li${sel}'); return [l.className.split(' ')[0], l.querySelector('small').textContent.replace(/\\d+초$/, 'N초'), getComputedStyle(l.querySelector('.vw-dot')).animationName]; })()`);
await ev(`(() => { const w = state.workers.find((x) => x.id === ${JSON.stringify(id)}); window.__st = [w.status, w.turnStartedAt]; w.status = 'working'; w.turnStartedAt = serverNow() - 65_000; vcWaitRefresh(); })(); 1`);
T.eq('작업 중: 상태 · 경과 시간 · 점 깜빡임', await row('.on'), ['vs-working', '지금 · 작업 중 · 1분 N초', 'vc-breathe']);
await ev(`(() => { state.workers.find((x) => x.id === ${JSON.stringify(id)}).status = 'decision'; vcWaitRefresh(); })(); 1`);
T.eq('결정 필요 표시', await row('.on'), ['vs-decision', '지금 · 결정 필요 · 1분 N초', 'vc-breathe']);
await b.shot(`${OUT}/voicecall-${MAC ? 'mac' : 'win'}-wait.png`);
await ev(`(() => { const w = state.workers.find((x) => x.id === ${JSON.stringify(id)}); [w.status, w.turnStartedAt] = window.__st; vcWaitRefresh(); })(); 1`);
T.eq('쉬는 워커는 점이 멈춰 있음', (await row('.on'))[2], 'none');
await ev(`window.__fb = []; const f0 = window.fetch; window.fetch = (u, o) => { if (u === '/api/voicecall' && o?.body?.includes('feedback')) window.__fb.push(JSON.parse(o.body)); return f0(u, o); }; 1`);
await ev(`setTermFull(true); onVoiceCall({ goto: 2 }); 1`);
T.eq('2번 → 그 워커로 이동', await until(() => ev(`selected === ${JSON.stringify(id2)}`), 2000), true);
T.eq('이동해도 크게 보기 유지', await ev(`document.querySelector('#term-wrap').classList.contains('full')`), true);
T.eq('창 닫힘', await ev(`!document.querySelector('.vc-wait.on')`), true);
T.eq('번호 이동 결과를 서버에 알림(소리 · OS 알림용)', await until(() => ev(`window.__fb.some((x) => x.ok && x.text.startsWith('2. vc-ui-2'))`), 2000), true);
await ev(`onVoiceCall({ goto: 9 }); 1`);
T.eq('없는 번호면 그대로', await ev(`selected === ${JSON.stringify(id2)}`), true);
T.eq('없는 번호는 실패로 알림', await until(() => ev(`window.__fb.some((x) => !x.ok && x.text.includes('9번'))`), 2000), true);
await ev(`setTermFull(false); onVoiceCall({ goto: 1, then: 'full' }); 1`);
T.eq('번호 + 명령: 1번으로 가서 크게 보기', await until(() => ev(`selected === ${JSON.stringify(id)} && document.querySelector('#term-wrap').classList.contains('full')`), 2000), true);
await ev(`setTermFull(false); onVoiceCall({ wait: true, name: '맥북' }); onVoiceCall({ fail: 'nomove' }); 1`);
T.eq('이동 실패: 알림만 하고 창은 그대로', await until(() => ev(`!!document.querySelector('.vc-wait.on') && selected === ${JSON.stringify(id)}`), 2000), true);
await ev(`onVoiceCall({ error: 'notarget' }); 1`);
T.eq('열린 워커 없음: 창 닫고 알림', await ev(`!document.querySelector('.vc-wait.on')`), true);
// 영어 화면: 창의 말이 영어로, 인식 언어도 영어로 바뀐다(서버에 알림)
await ev(`setLang('en'); 1`);
await ev(`onVoiceCall({ wait: true, name: 'macbook' }); 1`);
await until(() => ev(`!!document.querySelector('.vc-wait.on')`), 2000);
T.eq('영어 화면: 창의 말', await ev(`[...document.querySelectorAll('.vc-wait .vw-say b')].map((b) => b.textContent).join(',')`), '"받아써","bigger","smaller","backlog","clear session","restart server"'); // 녹음 단어에 영문 표기가 없으면 첫 단어
T.eq('영어 화면: 부른 이름 그대로', await ev(`document.querySelector('.vc-wait .vw-h b').textContent`), 'macbook is listening');
T.eq('영어 화면: 서버의 인식 언어도 영어', !!(await until(async () => (await (await fetch(app.base + '/api/state')).json()).voice?.call?.lang === 'en', 3000)), true);
await ev(`vcWait(false); setLang('ko'); 1`);
T.eq('한국어로 되돌리면 서버도 한국어', !!(await until(async () => (await (await fetch(app.base + '/api/state')).json()).voice?.call?.lang === 'ko', 3000)), true);
// 말로 연 백로그: 창이 열리고 항목에 번호, 보낸 뒤 닫힘
await app.post('/api/memos', { role: 'vc-ui', op: 'add', text: '첫째 할 일' });
await app.post('/api/memos', { role: 'vc-ui', op: 'add', text: '둘째 할 일' });
await until(() => ev(`(state.memos?.['vc-ui'] || []).length === 2`), 3000);
await ev(`select(${JSON.stringify(id)}); 1`);
await sleep(400);
await ev(`onVoiceCall({ id: ${JSON.stringify(id)}, cmd: 'backlog', n: 2, ms: 4000 }); 1`);
T.eq('백로그 창 열림', await until(() => ev(`!document.querySelector('#cv-memo-pop').hidden`), 2000), true);
T.eq('번호가 보임(끌기 손잡이처럼 투명하지 않음)', await ev(`[...document.querySelectorAll('#cv-memo-pop .memos li[data-id]')].map((li) => { const b = getComputedStyle(li, '::before'); return b.opacity + '/' + b.transform; }).join(',')`), '1/none,1/none');
T.eq('항목에 번호', await ev(`[...document.querySelectorAll('#cv-memo-pop .memos li[data-id]')].map((li) => getComputedStyle(li, '::before').content).join(',') + (document.querySelector('#cv-memo-pop').classList.contains('vc-num') ? ' on' : '')`), 'counter(vcn),counter(vcn) on'); // 크롬은 counter() 를 숫자로 풀어 주지 않는다
await b.shot(`${OUT}/voicecall-${MAC ? 'mac' : 'win'}-backlog.png`);
await ev(`onVoiceCall({ id: ${JSON.stringify(id)}, cmd: 'backlogSent', n: 1 }); 1`);
T.eq('보낸 뒤 창 닫힘 · 번호 없앰', await ev(`document.querySelector('#cv-memo-pop').hidden && !document.querySelector('#cv-memo-pop').classList.contains('vc-num')`), true);
await ev(`onVoiceCall({ id: ${JSON.stringify(id)}, cmd: 'backlog', empty: true }); 1`);
T.eq('비어 있으면 창을 열지 않음', await ev(`document.querySelector('#cv-memo-pop').hidden`), true);
// 명령 뒤에도 듣기가 이어지면(keep) '듣고 있어요' 창을 닫지 않는다
await ev(`vcWait(false); onVoiceCall({ wait: true, name: '' }); 1`);
await until(() => ev(`vcWaiting()`), 2000);
await ev(`onVoiceCall({ id: ${JSON.stringify(id)}, cmd: 'full', keep: true, name: '' }); 1`);
await sleep(100);
T.eq('keep: 크게 뒤에도 창 유지', await ev(`vcWaiting() && document.querySelector('#term-wrap').classList.contains('full')`), true);
await ev(`onVoiceCall({ goto: 1, then: null, keep: true, name: '' }); 1`);
await sleep(100);
T.eq('keep: 번호 이동 뒤에도 창 유지', await ev(`vcWaiting()`), true);
await ev(`onVoiceCall({ id: ${JSON.stringify(id)}, cmd: 'unfull' }); 1`);
T.eq('keep 이 없으면 닫힘', await ev(`vcWaiting()`), false);
await ev(`onVoiceCall({ id: ${JSON.stringify(id)}, cmd: 'backlog', n: 1, ms: 4000 }); 1`);
await until(() => ev(`!document.querySelector('#cv-memo-pop').hidden`), 2000);
await ev(`onVoiceCall({ id: ${JSON.stringify(id)}, cmd: 'backlogSent', n: 1, keep: true, name: '' }); 1`);
T.eq('백로그를 보낸 뒤 듣기 창이 다시 열림', await until(() => ev(`vcWaiting() && document.querySelector('#cv-memo-pop').hidden`), 2000), true);
await ev(`onVoiceCall({ wait: true, again: true, name: '' }); 1`);
T.eq('받아쓰기 · 백로그가 끝난 뒤(again) 창 열림', await until(() => ev(`vcWaiting()`), 2000), true);
await ev(`onVoiceCall({ waitEnd: true }); 1`);
T.eq('5초가 지나면(waitEnd) 닫힘', await ev(`vcWaiting()`), false);
// 띵 소리 켜기/끄기
await ev(`document.querySelector('#btn-keys').click(); state.voiceCall = { ...state.voiceCall, installed: true, enabled: true }; vcPaint(); document.querySelector('#vc-sound').click(); 1`);
T.eq('소리 끄기 저장', !!(await until(async () => (await (await fetch(app.base + '/api/state')).json()).voice?.call?.sound === false, 3000)), true);
await ev(`document.querySelector('#btn-keys').click(); 1`);
// 창 바깥 누르기 · 휠 → 바로 닫고 서버에 대기 끝(cancelWait). 창 안은 그대로
const vcOpen = async () => { await ev(`(() => { window.__cw = 0; if (!window.__cwHook) { window.__cwHook = true; const f1 = window.fetch; window.fetch = (u, o) => { if (u === '/api/voicecall' && o?.body?.includes('cancelWait')) window.__cw++; return f1(u, o); }; } onVoiceCall({ wait: true, name: '맥북' }); })(); 1`); await until(() => ev(`vcWaiting()`), 2000); };
const box = async () => ev(`(() => { const r = document.querySelector('.vc-wait').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, bx: r.left - 40, by: r.bottom + 60 }; })()`);
await vcOpen();
let p = await box();
for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
await cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: p.x, y: p.y, deltaX: 0, deltaY: 120 });
await sleep(200);
T.eq('창 안을 누르거나 굴려도 그대로', await ev(`vcWaiting()`), true);
for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, x: p.bx, y: p.by, button: 'left', clickCount: 1 });
await sleep(300);
T.eq('바깥을 누르면 바로 닫히고 대기도 끝남', await ev(`[vcWaiting(), window.__cw]`), [false, 1]);
await vcOpen();
p = await box();
await cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: p.bx, y: p.by, deltaX: 0, deltaY: 120 });
await sleep(300);
T.eq('바깥에서 휠을 굴리면 바로 닫힘', await ev(`[vcWaiting(), window.__cw]`), [false, 1]);
await vcOpen();
p = await box();
await cdp('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: p.bx, y: p.by }] });
await cdp('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
await sleep(300);
T.eq('바깥을 터치하면 바로 닫힘', await ev(`[vcWaiting(), window.__cw]`), [false, 1]);
T.eq('쓰는 법에 서버 재시작', await ev(`document.querySelector('#vc-box .vc-how')?.textContent.includes('"서버 재시작"')`), true);
T.eq('콘솔 오류 없음', b.logs, []);
// 서버 재시작(음성) — 창을 닫고 '다시 켜는 중' 화면. 화면이 서버를 기다리는 상태가 되므로 맨 끝에서
await ev(`onVoiceCall({ wait: true, name: '맥북' }); 1`);
await until(() => ev(`vcWaiting()`), 2000);
await ev(`onVoiceCall({ cmd: 'restart' }); 1`);
T.eq('서버 재시작: 창 닫고 다시 켜는 중 화면', await ev(`[vcWaiting(), !document.querySelector('#down-screen').hidden, document.querySelector('#down-detail').textContent]`), [false, true, '서버를 다시 켜는 중입니다… 워커는 그대로 실행 중입니다.']);
b.close();
await app.close();
fs.rmSync(empty, { recursive: true, force: true });
process.exit(T.done() ? 1 : 0);
