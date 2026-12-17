// 실제 Claude CLI + 실제 채팅 화면 — 기본 명령을 하나씩 띄워 카드가 뜨고 닫히는지 보고, 지난 결과(baseline.json)와 달라진 화면을 알린다.
// node app/test/cli-screen/real-test.mjs [TC 번호] [--update]   (Claude Code 가 올라간 뒤 다시 돌린다. Haiku 로 짧은 대화를 몇 번 한다)
// 실행하지 않는 명령: login · logout(계정), keybindings(설정 파일을 만듦), ide(확장을 설치함), upgrade(브라우저를 엶)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startApp, attach, until, sleep, suite, transcriptPath } from '../cli-draft/harness.mjs';
import { open } from '../chat-input/cdp.mjs';

const args = process.argv.slice(2), update = args.includes('--update');
// --cmds a,b,c: 그 명령들만 띄워 본다(새 명령 점검 — /cm-update-command). 기준값은 바꾸지 않는다
const pick = args.find((a) => a.startsWith('--cmds='))?.slice(7).split(',').map((x) => x.trim().replace(/^\//, '')).filter(Boolean);
const only = pick ? 'S ' : args.find((a) => !a.startsWith('--'));
const t = suite('실제 CLI 카드', only);
const dir = path.join(fs.realpathSync(os.tmpdir()), 'am-cli-screen-test'), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'am-cli-real-'));
fs.mkdirSync(dir, { recursive: true });
const here = (f) => fileURLToPath(new URL(f, import.meta.url)), BASE = here('./baseline.json');
const mcp = path.join(tmp, 'mcp.json');
fs.writeFileSync(mcp, JSON.stringify({ mcpServers: { formtest: { command: process.execPath, args: [here('./mcp-form.mjs')] } } }));
const app = await startApp({ port: 7798, ptyPort: 7797 });
const { id } = await app.post('/api/workers', { name: 'card-real', cwd: dir, permissionMode: 'default', args: `--model haiku --name card-real --allowedTools mcp__formtest__ask_city --mcp-config ${mcp}` });
const cli = await attach(app, id), c = await open({ port: 9345, profile: path.join(tmp, 'chrome'), mac: process.platform === 'darwin', size: '1400,950' });
await c.cdp('Page.navigate', { url: `${app.base}/#${id}` });
await until(() => c.ev(`typeof chatForm !== 'undefined' && selected === '${id}' && chatOpen`).catch(() => false), 15_000);
const W = () => app.worker(id);
const card = () => c.ev(`cliCard && !document.querySelector('#cv-cli').hidden ? { kind: cliCard.s.kind, whole: cliCard.s.whole, title: cliCard.s.title, perm: cliCard.s.perm, input: cliCard.s.input, cur: cliCard.s.cur, options: cliCard.s.options.map((o) => o.label), keys: cliCard.s.hints.map((h) => h.key), text: document.querySelector('#cv-cli').innerText } : null`);
const free = () => until(async () => !(await c.ev('cliBusy')), 8000, 40);
const shown = (f = () => true, ms = 6000) => until(async () => { const x = await card(); return x && f(x) && !(await c.ev('cliBusy')) ? x : null; }, ms);
const gone = (ms = 5000) => until(async () => !(await card()), ms);
const idle = () => until(async () => { const w = await W(); return ['idle', 'done', 'interrupted'].includes(w.status) && !w.queue.length && !w.nowQ?.length; }, 60_000);
const opt = async (re) => { await free(); return c.ev(`(() => { const b = [...document.querySelectorAll('#cv-cli .cv-opt')].find((x) => ${re}.test(x.querySelector('b').textContent)); b?.click(); return Boolean(b); })()`); };
const key = async (k) => { await free(); return c.ev(`(() => { const b = document.querySelector('#cv-cli [data-ck="${k}"]'); b?.click(); return Boolean(b); })()`); };
const chat = (text) => app.post(`/api/workers/${id}/task`, { text, mode: 'now' });
const close = async () => { for (let i = 0; i < 5 && (await card()); i++) { await key('esc'); await sleep(600); } return gone(); };
const screen = () => cli.rows().filter(Boolean).slice(-14);

await t.run('R01 처음 여는 폴더 확인을 카드에서', async (ok) => {
  const x = await until(async () => (await card()) || ((await W()).status === 'idle' ? 'trusted' : null), 25_000);
  if (x !== 'trusted') { ok('선택지', /trust/i.test(x?.options?.join()), x); ok('누름', await opt('/^Yes/')); await gone(); } else console.log('     이미 신뢰한 폴더라 건너뜀');
});
await idle(); await sleep(1000);
await chat('Reply with only ok'); await until(async () => (await W()).status === 'done', 40_000); await sleep(800);

const CMDS = pick || 'model effort fast config permissions mcp hooks plugin memory resume rewind export status usage context help tasks theme skills stats feedback sandbox add-dir mobile chrome agents output-style'.split(' ');
const base = fs.existsSync(BASE) ? JSON.parse(fs.readFileSync(BASE, 'utf8')) : {}, seen = {};
for (const name of CMDS) await t.run(`S ${name}`, async (ok) => {
  await idle();
  const r = await chat(`/${name}`);
  ok('전송됨', !r.rejected, r);
  const x = await shown(() => true, 4500), blocked = cli.box() === null;
  seen[name] = x ? { kind: x.kind, title: x.whole ? x.title : '' } : { kind: 'none', title: '' };
  console.log(`     ${name}: ${seen[name].kind} "${seen[name].title}" 선택지 ${x?.options.length || 0} · 키 ${x?.keys.join(' ') || '-'}`);
  ok('창이 떴으면 카드도 떠 있음', !blocked || x, blocked && !x ? await c.ev(`({ rows: term.rows, cols: term.cols, alt: term.buffer.active.type, st: state.workers.find((w) => w.id === selected).status, btw: state.workers.find((w) => w.id === selected).btw, ask: Boolean(state.workers.find((w) => w.id === selected).askQ), t: CliScreen.rowsOf(term.buffer.active, term.rows).map((r) => r.t.slice(0, 60)) })`) : 0);
  if (x) ok('닫힘', await close(), screen());
  ok('입력창으로 돌아옴', await until(() => cli.box() !== null, 3000), screen());
  if (base[name]) ok('지난 결과와 같은 화면', (name === 'resume' || base[name].kind === seen[name].kind) && // resume 은 지난 대화가 있으면 목록
    base[name].title === seen[name].title, { 지난: base[name], 이번: seen[name] });
});

const menu = async (name) => { await idle(); await chat(`/${name}`); return shown(); };
const find = (q) => c.ev(`(() => { const i = document.querySelector('#cv-cli .cli-find'); i.value = ${JSON.stringify(q)}; i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
const tabs = () => c.ev(`[...document.querySelectorAll('#cv-cli [role=tab]')].map((b) => b.textContent + (b.ariaSelected === 'true' ? '*' : '')).join()`);
await t.run('A01 긴 목록 넘기기 · 검색 글자 넣기(/config)', async (ok) => {
  const x = await menu('config');
  await c.ev(`document.querySelector('#cv-cli [data-ck="down"][data-n]').click(); 1`);
  ok('다음 목록', await shown((y) => y.options.join() !== x.options.join()), await card());
  await close(); await menu('config');
  await find('verbose');
  ok('검색됨', await shown((y) => y.options.length < 5 && /verbose/i.test(y.text)), await card());
  ok('닫힘', await close());
});
await t.run('A02 탭 옮기기(/status) · 조절 막대(/effort)', async (ok) => {
  const x = await menu('status'); await key('right'); ok('다른 탭', await shown((y) => y.text !== x.text)); await close();
  const e = await menu('effort'); await key('right'); ok('막대 이동', await shown((y) => y.text !== e.text), await card()); await close();
});
await t.run('A03 목록에서 고르기(/rewind → 지금 그대로, /mcp → 상세)', async (ok) => {
  await menu('rewind'); ok('현재', await opt('/current/')); ok('닫힘', await gone(), await card());
  await menu('mcp'); ok('formtest', await opt('/formtest/'), await card()); ok('상세', await shown((y) => /formtest/i.test(y.title)), await card()); ok('닫힘', await close());
});
await t.run('A04 권한 요청 — 거절 · 허락', async (ok) => {
  const files = ['no.txt', 'yes.txt'].map((n) => path.join(dir, n));
  for (const f of files) fs.rmSync(f, { force: true });
  const ask = async (f) => { await idle(); await chat(`Use the Write tool once to create the new file ${f} containing hi. If it is denied, just reply DENIED.`); return shown((y) => y.perm, 40_000); };
  let x = await ask(files[0]); ok('카드', x?.options.length >= 3, x); ok('파일 이름이 보임', /no\.txt/.test(x?.text), x?.text);
  await opt('/^No/'); await gone(); await idle(); ok('만들지 않음', !fs.existsSync(files[0]));
  x = await ask(files[1]); ok('카드 다시', x, [screen(), await W()]); await opt('/^Yes$/'); ok('만들어짐', await until(() => fs.existsSync(files[1]), 15_000), screen()); await idle();
});
await t.run('A05 클로드의 질문을 CLI 창으로 넘겼을 때', async (ok) => {
  await idle(); await chat('Use the AskUserQuestion tool to ask me one question "Which color?" with options Red, Blue, Green. Then reply PICKED <answer>.');
  ok('채팅 질문 카드', await until(() => c.ev(`!document.querySelector('#cv-ask').hidden`), 40_000));
  await c.ev(`document.querySelector('#cv-ask [data-ask="cli"]').click(); 1`); await sleep(1200); await c.ev('setChatOpen(true); 1');
  const x = await shown(() => true, 8000); ok('카드', x, screen());
  ok('Blue', await opt('/Blue/'), x); ok('닫힘', await gone(10_000), await card()); await idle();
  ok('답 전달', cli.rows().some((l) => /PICKED.*Blue/i.test(l)), screen());
});
await t.run('A06 MCP 서버가 묻는 입력 폼', async (ok) => {
  await idle(); await chat('Call the mcp__formtest__ask_city tool once and reply with its raw result.');
  const x = await shown(() => true, 40_000); ok('카드', x, screen()); console.log(`     ${x?.kind} "${x?.title}" 키 ${x?.keys.join(' ')}\n${x?.text}`);
  if (await c.ev(`document.querySelector('#cv-cli .cli-text').hidden`)) await c.ev('cliTyping(); 1');
  await c.ev(`document.querySelector('#cv-cli .cli-text input').value = 'Seoul'; cliText(); 1`); ok('글자', await shown((y) => /Seoul/.test(y.text)), await card());
  await key('down'); await sleep(500); await c.shot(path.join(os.tmpdir(), 'am-cli-card-mcp.png')); await key('enter'); // 글자 칸 → Accept
  ok('닫힘', await gone(), screen()); await idle();
  ok('답 전달', cli.rows().some((l) => /Seoul/.test(l)), screen());
});
const errs = app.output().split('\n').filter((l) => /Error|at .*\.js:/.test(l));
await t.run('A07 /btw — 답이 채팅에 뜨고, 이어 보낸 글은 본 대화로', async (ok) => {
  await idle(); await chat('/btw what is 20+3? number only');
  ok('답', await until(async () => /23/.test((await W()).btw?.text || ''), 30_000), [(await W()).btw, screen()]);
  ok('답만 담김', !/ctrl|esc|│|Answering/i.test((await W()).btw.text), (await W()).btw.text);
  await chat('Reply with only the word mainline'); ok('본 대화에 답', await until(() => cli.rows().some((l) => /^⏺ mainline/i.test(l)), 30_000), screen()); await idle();
});
await t.run('A08 탭 누르기 · 검색 뒤 고르기 · 검색 지우기', async (ok) => {
  const go = (n) => c.ev(`document.querySelector('#cv-cli [data-tab="${n}"]').click(); 1`), on = (n) => until(async () => (await tabs()).includes(`${n}*`), 6000);
  await menu('config'); ok('탭 줄', (await tabs()) === 'Status,Config*,Usage,Stats', await tabs());
  ok('스위치', await c.ev(`document.querySelectorAll('#cv-cli .cli-sw').length > 5`));
  await go(0); ok('Status', await on('Status'), await tabs()); await go(1); ok('Config', await on('Config'), await tabs()); await free();
  await find('compact window'); const x = await shown((y) => y.options.length < 5); ok('검색됨', x, await card());
  await opt('/^Auto-compact window/'); ok('하위 화면', await shown((y) => !/^Settings Status/.test(y.title) || y.options.join() !== x.options.join()), await card()); ok('닫힘', await close());
  // 첫 줄이 한 번에 눌리는지 — 설정을 바꾸지 않으려고 검색 없이 하위 화면이 있는 줄(Auto-compact window)로 본다
  const y0 = await menu('config'); await opt('/^Auto-compact window/'); ok('처음 연 목록에서 바로', await shown((y) => y.options.join() !== y0.options.join()), await card()); ok('닫힘', await close());
  await menu('permissions'); await opt('/^Add a new rule/'); ok('첫 줄도 한 번에', await shown((y) => !/^Permissions/.test(y.title)), await card()); ok('닫힘', await close());
  await menu('permissions'); await find('zzz'); ok('없음', await shown((y) => /No rules/.test(y.text)), await card());
  await find(''); ok('지움', await shown((y) => y.options.length), await card()); await free(); await go(2); ok('Ask', await on('Ask'), await tabs()); ok('닫힘', await close());
  await menu('skills'); await find('docs'); ok('스킬 검색', await until(() => c.ev(`cliCard?.s.search?.q === 'docs' && !cliBusy`), 6000), await card()); ok('닫힘', await close());
});
await t.run('A09 지난 대화 고르기(/resume)', async (ok) => {
  const x = await menu('resume');
  if (x?.kind !== 'list' || x.options.length < 2) { console.log('     지난 대화가 없어 건너뜀'); return void await close(); }
  const was = (await W()).sessionId; await free(); await c.ev(`document.querySelectorAll('#cv-cli .cv-opt')[1].click(); 1`);
  ok('닫힘', await gone(8000), await card()); ok('대화가 바뀜', await until(async () => (await W()).sessionId !== was, 10_000), was);
});
await t.run('A10 카드를 누른 뒤 방향키 · 검색칸으로 글자', async (ok) => {
  await idle(); await c.ev(`chatForm.text.focus(); 1`); await c.type('/config'); await sleep(300); await c.key('Enter');
  const x = await shown(); await free();
  ok('입력칸에서 보내도 카드로', await until(() => c.ev(`document.activeElement === document.querySelector('.cv-cli-card')`), 4000), await c.ev('document.activeElement.className'));
  ok('입력칸 비었음', await c.ev(`!chatForm.text.value`));
  ok('카드에 포커스', await c.ev(`document.activeElement === document.querySelector('.cv-cli-card')`));
  await c.key('ArrowDown'); await c.key('ArrowDown');
  ok('줄이 옮겨짐', await shown((y) => y.cur > x.cur), await card());
  await sleep(500); await c.shot(path.join(os.tmpdir(), 'am-cli-card-focus.png'));
  await c.key('KeyV'); ok('검색칸으로', await until(() => c.ev(`document.activeElement?.matches('.cli-find') && cliCard?.s.search?.q === 'v'`), 6000), await card());
  ok('닫힘', await close());
});
await t.run('Z01 오류 없음', async (ok) => { ok('서버', !errs.length, errs); ok('화면', !c.logs.filter((l) => l.startsWith('EXC')).length, c.logs); });
const sid = (await W())?.sessionId;
if (update || !fs.existsSync(BASE)) fs.writeFileSync(BASE, `${JSON.stringify({ ...base, ...seen }, null, 1)}\n`);
cli.close(); c.close();
await app.close();
const f = sid && transcriptPath(sid); if (f) fs.rmSync(f);
await sleep(500);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(t.done() ? 1 : 0);
