// CLI 카드 — 가짜 CLI + headless Chrome(맥 · Windows UA). node app/test/cli-screen/card-test.mjs [TC 번호]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startApp, attach, until, sleep, suite, ROOT } from '../cli-draft/harness.mjs';
import { open } from '../chat-input/cdp.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'am-cli-card-')), CTL = path.join(tmp, 'ctl.json'), OUT = path.join(tmp, 'out.jsonl');
let bin = fileURLToPath(new URL('./fake-menu.mjs', import.meta.url));
if (process.platform === 'win32') { const cmd = path.join(tmp, 'claude.cmd'); fs.writeFileSync(cmd, `@"${process.execPath}" "${bin}" %*\r\n`); bin = cmd; }
fs.mkdirSync(path.join(tmp, 'home'));
const t = suite('CLI 카드', process.argv[2]);
const app = await startApp({ port: 7796, ptyPort: 7795, env: { AM_CLAUDE: bin, FAKE_CTL: CTL, FAKE_OUT: OUT, CLAUDE_CONFIG_DIR: path.join(tmp, 'home') } });
const got = () => { try { return fs.readFileSync(OUT, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const ctl = (o) => fs.writeFileSync(CTL, JSON.stringify(o));

for (const mac of [true, false]) {
  const tag = mac ? 'M' : 'W', c = await open({ port: mac ? 9343 : 9344, profile: path.join(tmp, `chrome-${mac}`), mac, size: '1400,950' });
  fs.rmSync(OUT, { force: true });
  const { id } = await app.post('/api/workers', { name: `fake${tag}`, cwd: ROOT, permissionMode: 'default' });
  const cli = await attach(app, id);
  const run = (n, name, fn) => t.run(`${tag}${n} ${name}`, fn);
  const card = () => c.ev(`(() => { const b = document.querySelector('#cv-cli'); if (b.hidden) return null; return { title: b.querySelector('.cli-t').textContent, body: b.querySelector('.cli-body').textContent, opts: [...b.querySelectorAll('.cv-opt b')].map((x) => x.textContent), on: b.querySelector('.cv-opt.on b')?.textContent, keys: [...b.querySelectorAll('.cli-keys button, .cli-more')].map((x) => x.textContent.trim()), input: !b.querySelector('.cli-text').hidden, link: b.querySelector('.cli-body a')?.href }; })()`);
  const shown = (f = () => true) => until(async () => { const x = await card(); return x && f(x) && !(await c.ev('cliBusy')) ? x : null; }, 6000);
  const gone = () => until(async () => !(await card()), 5000);
  const free = () => until(async () => !(await c.ev('cliBusy')), 5000, 30);
  const click = async (sel) => (await free(), c.ev(`document.querySelector(${JSON.stringify(sel)}).click(); 1`));
  const opt = async (name) => (await free(), c.ev(`[...document.querySelectorAll('#cv-cli .cv-opt')].find((b) => b.querySelector('b').textContent === ${JSON.stringify(name)}).click(); 1`));
  const toastText = () => c.ev(`(() => { const x = document.querySelector('#toast'); return x && !x.hidden ? x.textContent : ''; })()`);
  const isIdle = async () => { const w = await app.worker(id); return ['idle', 'done'].includes(w.status) && !w.queue.length && !w.nowQ?.length; };
  const menu = async (name) => { ctl({}); await gone(); await until(isIdle, 12_000); fs.rmSync(OUT, { force: true }); await app.post(`/api/workers/${id}/task`, { text: `/${name}`, mode: 'now' }); const x = await shown(); if (!x) throw new Error(`/${name} 카드가 뜨지 않음\n${cli.rows().filter(Boolean).join('\n')}\n${JSON.stringify(cli.log().slice(-6).map((l) => l.text))} ${JSON.stringify(got())}`); return x; };
  await c.cdp('Page.navigate', { url: `${app.base}/#${id}` });
  await until(() => c.ev(`typeof chatForm !== 'undefined' && selected === '${id}' && chatOpen`).catch(() => false), 15_000);

  await run('01', '처음 여는 폴더 — 카드로 뜨고, 무심코 누른 Enter 로는 꺼지지 않음', async (ok) => {
    const x = await shown();
    ok('선택지', JSON.stringify(x?.opts) === '["No, exit","Yes, I trust this folder"]', x);
    ok('하단 터미널은 안 보임', await c.ev(`(() => { const s = document.querySelector('.term-stage').getBoundingClientRect(), v = document.querySelector('#chat-view').getBoundingClientRect(); return v.bottom >= s.bottom - 2; })()`));
    await c.ev('chatForm.text.focus(); 1'); await c.key('Enter'); await sleep(700);
    ok('그대로', !got().length && (await card()), got());
    // 채팅 글자 크기(가+)를 카드에도 — 커진 카드에서 실제 마우스로 눌러도 그 선택지가 골라진다
    const h1 = await c.ev(`document.querySelector('#cv-cli .cv-opt').getBoundingClientRect().height`);
    await c.ev('setChatZoom(1.35); 1'); await sleep(300);
    const h2 = await c.ev(`document.querySelector('#cv-cli .cv-opt').getBoundingClientRect().height`);
    ok('글자 크기 135% 를 카드에도', Math.abs(h2 / h1 - 1.35) < 0.08, [h1, h2]);
    const r = await c.ev(`(() => { const b = [...document.querySelectorAll('#cv-cli .cv-opt')].find((x) => x.querySelector('b').textContent === 'Yes, I trust this folder').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
    await free();
    for (const type of ['mousePressed', 'mouseReleased']) await c.cdp('Input.dispatchMouseEvent', { type, x: r.x, y: r.y, button: 'left', clickCount: 1 });
    ok('Yes 선택(커진 카드를 마우스로)', await until(() => got()[0]?.pick === 'Yes, I trust this folder', 4000), got());
    await c.ev('setChatZoom(1); 1');
    ok('카드 닫힘', await gone());
    ok('워커 준비됨', await until(async () => (await app.worker(id)).status === 'idle', 10_000));
  });
  await run('02', '목록 — 아래로 · 위로 · 지금 줄 그대로', async (ok) => {
    for (const name of ['Delta', 'Alpha', 'Beta']) { await menu('list'); await opt(name); ok(name, await until(() => got()[0]?.pick === name, 4000), got()); ok('한 번만', (await sleep(200), got().length === 1), got()); }
    await menu('list'); cli.write('\x1b[B\x1b[B\x1b[B'); await shown((x) => x.on === 'Delta'); await opt('Beta');
    ok('위로 옮겨 선택', await until(() => got()[0]?.pick === 'Beta', 4000), got());
  });
  await run('03', '안내에 있는 글자 키 · 취소', async (ok) => {
    await menu('list'); await click('#cv-cli [data-cli="type"]');
    ok('모든 키 펼치기', await shown((x) => x.input && ['↑', '↓', '←', 'Enter'].every((k) => x.keys.some((y) => y.startsWith(k)))), await card());
    await click('#cv-cli [data-ck="s"]');
    ok('s', await until(() => got()[0]?.key === 's', 3000), got());
    await click('#cv-cli [data-ck="esc"]');
    ok('esc', await until(() => got()[1]?.esc, 3000), got()); ok('닫힘', await gone());
  });
  await run('04', '긴 목록 — 더 보기 후 선택', async (ok) => {
    const x = await menu('long'); ok('더 보기 버튼', x.keys.some((k) => k.includes('24')), x.keys);
    await c.ev(`[...document.querySelectorAll('#cv-cli .cli-more')].find((b) => b.textContent.includes('24')).click(); 1`);
    const y = await shown((z) => z.opts.includes('Item 10')); ok('다음 줄', y, await card());
    await opt('Item 8'); ok('선택', await until(() => got()[0]?.pick === 'Item 8', 5000), [got(), await toastText(), await card()]);
  });
  await run('05', '권한 요청 — 모든 선택지, 허락 · 거절', async (ok) => {
    const x = await menu('perm');
    ok('선택지 3개', x.opts.length === 3 && x.body.includes('rm a.txt'), x);
    ok('신고 키는 버튼 없음', !x.keys.some((k) => /report|Ctrl\+X/i.test(k)), x.keys);
    await c.shot(path.join(os.tmpdir(), `am-cli-card-perm-${mac ? 'mac' : 'win'}.png`));
    await opt('No'); ok('No', await until(() => got()[0]?.pick === 'No', 4000), got());
    await menu('perm'); await opt('Yes'); ok('Yes', await until(() => got()[0]?.pick === 'Yes', 4000), got());
  });
  await run('06', '누르는 사이 다른 권한 요청으로 바뀌면 누르지 않음', async (ok) => {
    await menu('perm'); ctl({ swap: true }); await opt('No');
    ok('안내', await until(async () => /바뀌어|changed/.test(await toastText()), 4000), await toastText());
    ok('아무것도 고르지 않음', !got().length, got());
    ok('새 요청이 카드에', (await shown((x) => x.body.includes('everything'))), await card());
    ctl({}); await click('#cv-cli [data-ck="esc"]'); await gone();
  });
  await run('07', '그려진 뒤 바뀐 화면(낡은 카드) — 서버가 거절', async (ok) => {
    await menu('perm'); const old = await c.ev('({ sig: cliCard.s.sig, title: cliCard.s.title, cur: cliCard.s.cur })');
    cli.write('\x1b'); await gone(); await until(isIdle, 12_000); await app.post(`/api/workers/${id}/task`, { text: '/list', mode: 'now' }); await shown();
    fs.rmSync(OUT, { force: true });
    ok('고르기', (await app.post(`/api/workers/${id}/screen`, { op: 'pick', i: 0, ...old })).screen.error === 'changed');
    ok('Enter', (await app.post(`/api/workers/${id}/screen`, { op: 'key', key: 'enter', ...old })).screen.error === 'changed');
    ok('방향키', (await app.post(`/api/workers/${id}/screen`, { op: 'key', key: 'down', ...old })).screen.error === 'changed');
    ok('모르는 키', (await app.post(`/api/workers/${id}/screen`, { op: 'key', key: 'rm', ...old })).screen.error === 'key');
    ok('전송 없음', !got().length, got());
    await click('#cv-cli [data-ck="esc"]'); await gone();
    ok('평소 입력창에는 보내지 않음', (await app.post(`/api/workers/${id}/screen`, { op: 'key', key: 'esc' })).screen.error === 'gone');
  });
  await run('08', '방향키가 듣지 않으면 고르지 않고 안내', async (ok) => {
    await menu('list'); ctl({ stuck: true }); await opt('Gamma');
    ok('안내', await until(async () => /고르지 못했|Couldn't select/.test(await toastText()), 5000), await toastText());
    ok('전송 없음', !got().length, got());
    ctl({}); await click('#cv-cli [data-ck="esc"]'); await gone();
  });
  await run('09', '처음 보는 폼 — 공통 카드로 글자 입력 · 조작', async (ok) => {
    const x = await menu('form');
    ok('내용 · 입력칸 · 링크', x.body.includes('Brand new form') && x.input && x.link === 'https://example.com/docs', x);
    ok('키 버튼', ['↑', '↓', '←', 'Enter', 'ctrl+k', 'Esc'].every((k) => x.keys.some((y) => y.startsWith(k))), x.keys);
    await c.ev(`document.querySelector('#cv-cli .cli-text input').focus(); 1`); await c.type('홍길동 abc 12345678'); await c.key('Enter');
    ok('CLI 에 들어감', await shown((z) => z.body.includes('홍길동 abc 12345678')), await card());
    await c.shot(path.join(os.tmpdir(), `am-cli-card-form-${mac ? 'mac' : 'win'}.png`));
    await click('#cv-cli [data-ck="backspace"]'); await shown((z) => z.body.includes('1234567') && !z.body.includes('12345678'));
    await click('#cv-cli [data-ck="ctrl+k"]'); ok('ctrl+k', await until(() => got()[0]?.key === '\x0b', 3000), got());
    await click('#cv-cli [data-ck="enter"]'); ok('확정', await until(() => got()[1]?.pick === '홍길동 abc 1234567', 3000), got());
    const log = JSON.parse(fs.readFileSync(path.join(app.data, 'cli-screens.json'), 'utf8'));
    ok('기록: 제목과 키만', log.some((r) => r.title === 'Brand new form' && r.keys.includes('ctrl+k')) && !JSON.stringify(log).includes('홍길동'), log);
  });
  await run('10', '채팅 입력칸에서 방향키 · Enter · Esc, 쓰던 글이 있으면 넘기지 않음', async (ok) => {
    await menu('list'); await c.ev('chatForm.text.focus(); 1');
    await c.key('ArrowDown'); await c.key('ArrowDown'); await c.key('ArrowUp'); ok('줄 이동', await shown((x) => x.on === 'Beta'), [await card(), await toastText(), await c.ev('document.activeElement.outerHTML.slice(0,80)')]); await sleep(200); await c.key('Enter');
    ok('Beta', await until(() => got()[0]?.pick === 'Beta', 3000), got());
    await menu('list'); await c.ev(`chatForm.text.value = 'draft'; chatForm.text.focus(); 1`); await c.key('ArrowDown'); await sleep(500);
    ok('그대로', (await card())?.on === 'Alpha', await card());
    await c.ev(`chatForm.text.value = ''; chatForm.text.focus(); 1`); await c.key('Escape'); ok('Esc', await gone());
  });
  await run('11', 'CLI 에서 보기로 빠져나갔다 돌아옴', async (ok) => {
    await menu('list'); await click('#cv-cli [data-cli="open"]'); await sleep(400);
    ok('CLI 보기', !(await c.ev('chatOpen')) && !(await card()));
    await c.ev('setChatOpen(true); 1'); ok('다시 카드', await shown());
    await click('#cv-cli [data-ck="esc"]'); ok('닫힘', await gone());
    await app.post(`/api/workers/${id}/task`, { text: 'hello', mode: 'now' }); ok('채팅 전송 정상', await until(() => got().some((x) => x.text === 'hello'), 12_000), got());
  });
  await run('12', 'CLI 화면이 브라우저 터미널보다 커도 잘리지 않음', async (ok) => {
    cli.resize(110, 45); await sleep(300);
    ok('크기가 다름', (await c.ev('term.rows')) < 45, await c.ev('term.rows'));
    const x = await menu('tall'); ok('34개 모두', x.opts.length === 34, x.opts.length);
    await opt('Row 2'); ok('선택', await until(() => got()[0]?.pick === 'Row 2', 5000), got());
  });
  await run('13', '카드를 누른 뒤 키보드 — 포커스 표시 · 방향키 · Enter · 깜빡임 없음', async (ok) => {
    await menu('list');
    await c.ev(`(() => { window.__dim = 0; const card = document.querySelector('#cv-cli'); new MutationObserver(() => { const k = card.querySelector('.cv-cli-card'); if (k && getComputedStyle(k).opacity !== '1') window.__dim++; }).observe(card, { attributes: true }); return 1; })()`);
    await opt('Beta'); await until(() => got().some((x) => x.pick === 'Beta'), 5000); await sleep(400);
    await menu('list'); await c.ev(`document.querySelector('#cv-cli .cli-body').click(); 1`);
    ok('카드에 포커스', await c.ev(`document.activeElement === document.querySelector('.cv-cli-card')`));
    ok('표시 문구', await c.ev(`getComputedStyle(document.querySelector('.cli-kb .y')).display !== 'none'`));
    await c.key('ArrowDown'); await sleep(500); await c.key('Enter');
    ok('키보드로 고름', await until(() => got().some((x) => x.pick === 'Beta'), 5000), got());
    ok('누를 때 카드가 흐려지지 않음', (await c.ev('window.__dim')) === 0, await c.ev('window.__dim'));
  });
  await run('14', '카드가 뜨면 키보드가 카드로 — 쓰던 글이 있으면 그대로', async (ok) => {
    await c.ev(`chatForm.text.focus(); 1`); await menu('list');
    ok('빈 입력칸이면 카드로', await c.ev(`document.activeElement === document.querySelector('.cv-cli-card')`));
    await c.key('Enter'); await sleep(600); ok('바로 누른 Enter 는 고르지 않음', !got().some((x) => x.pick), got());
    await c.key('ArrowDown'); await sleep(500); await c.key('Enter');
    ok('방향키 뒤 Enter 로 고름', await until(() => got().some((x) => x.pick === 'Beta'), 5000), got());
    ctl({}); await gone(); await until(isIdle, 12_000); fs.rmSync(OUT, { force: true });
    await c.ev(`chatForm.text.focus(); 1`); await menu('list');
    const on = (await card())?.on;
    await sleep(1000); await c.key('Enter');
    ok('잠깐 뒤 누른 Enter 는 방향키 없이도 지금 줄을 고름', await until(() => got().some((x) => x.pick === on), 5000), [on, got()]);
    ctl({}); await gone(); await until(isIdle, 12_000); fs.rmSync(OUT, { force: true });
    await c.ev(`chatForm.text.focus(); 1`); await c.type('/list'); await sleep(300); await c.key('Enter');
    ok('입력칸에서 명령을 보내도 카드로', await until(() => c.ev(`document.activeElement === document.querySelector('.cv-cli-card')`), 6000), await c.ev('document.activeElement.className'));
    await c.key('ArrowDown'); await sleep(500); await c.key('Enter');
    ok('바로 키보드로 고름', await until(() => got().some((x) => x.pick === 'Beta'), 5000), got());
    await c.ev(`chatForm.text.focus(); 1`); await c.type('draft'); await menu('list');
    ok('쓰던 글이 있으면 입력칸 그대로', await c.ev(`(document.activeElement === chatForm.text || chatForm.text._richEl?.contains(document.activeElement)) && chatForm.text.value.includes('draft')`), await c.ev('document.activeElement.className'));
    ok('카드는 키보드를 안 받는다고 표시', await c.ev(`getComputedStyle(document.querySelector('.cli-kb .n')).display !== 'none'`));
    await c.ev(`chatForm.text.value = ''; chatForm.text.dispatchEvent(new Event('input')); 1`);
  });
  await run('15', '스크립트 오류 없음', async (ok) => ok('오류', !c.logs.filter((l) => l.startsWith('EXC')).length, c.logs));
  cli.close(); c.close();
}
await app.close();
await sleep(500);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(t.done() ? 1 : 0);
