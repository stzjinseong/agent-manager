// 실제 Claude CLI 로 확인 — node app/test/cli-draft/real-test.mjs [TC 번호]
import fs from 'node:fs';
import path from 'node:path';
import { startApp, attach, until, sleep, strip, sentTexts, transcriptPath, suite, ROOT } from './harness.mjs';

const t = suite('실제 CLI', process.argv[2]);
const app = await startApp({ port: 7798, ptyPort: 7797 });
const sessions = new Set();
const { id } = await app.post('/api/workers', { name: 'cli-draft-test', cwd: ROOT, args: '--model haiku --allowedTools Bash', permissionMode: 'default' });
const cli = await attach(app, id);
const W = () => app.worker(id);
const idle = async () => ['idle', 'done', 'interrupted'].includes((await W()).status);
const chat = (text) => app.post(`/api/workers/${id}/task`, { text, mode: 'now' });
const sent = async () => { const w = await W(); if (w.sessionId) sessions.add(w.sessionId); return sentTexts(w.sessionId); };
const count = async (text) => (await sent()).filter((x) => strip(x) === strip(text)).length;
const arrived = (text, ms) => until(async () => (await count(text)) > 0, ms);
const settle = () => until(async () => (await idle()) && !(await W()).queue.length && !(await W()).nowQ?.length, 60_000);
const cleared = async (part) => cli.log().some((l) => l.text.startsWith('CLI 입력창에 있던 글을 지우고 보냄') && strip(l.text).includes(strip(part)));
const reset = async () => {
  if (cli.box() == null) { cli.write('\x1b'); await sleep(600); }
  for (let i = 0; i < 20 && cli.box() !== ''; i++) { cli.write('\x15\x0b'.repeat(8)); cli.write('\x7f'); await sleep(250); }
};
const ask = (n) => `Reply with only the word ok${n}`;

const early = await chat(ask(0));
await t.run('E01 시작 중인 워커는 거절', async (ok) => ok('rejected=starting', early.rejected === 'starting', early));
await until(idle, 60_000);
await sleep(1500);

async function draftCase(name, text, put, part) {
  await t.run(name, async (ok) => {
    await reset(); cli.events.length = 0;
    await put(); await sleep(700);
    ok('초안이 입력창에 있음', cli.box() || cli.rows().some((l) => strip(l).includes(strip(part))), cli.rows());
    const t0 = Date.now(), r = await chat(text), ms = Date.now() - t0;
    ok('거절되지 않음', !r.rejected, r);
    ok('채팅 글이 그대로 한 번 전송됨', await arrived(text, 20_000), (await sent()).slice(-2));
    await settle();
    ok('한 번만 전송됨', (await count(text)) === 1);
    ok('초안이 대화에 섞이지 않음', !(await sent()).some((x) => strip(x).includes(strip(part)) && strip(x) !== strip(text)));
    ok('입력창이 비었음', cli.box() === '', cli.box());
    ok('타임라인에 지운 글이 남음', await cleared(part), cli.log().slice(-5).map((l) => l.text));
    ok('화면 알림 1회', cli.events.filter((e) => e.type === 'cli-cleared').length === 1, cli.events);
    console.log(`     전송 응답 ${ms}ms`);
  });
}

await t.run('B01 초안 없음 — 그대로 전송', async (ok) => {
  cli.events.length = 0;
  const t0 = Date.now(), r = await chat(ask(1)), ms = Date.now() - t0;
  ok('전송', !r.rejected && await arrived(ask(1), 20_000), r);
  await settle();
  ok('지우기 알림 없음', !cli.events.length);
  console.log(`     전송 응답 ${ms}ms`);
});
await draftCase('B02 한 줄 초안', ask(2), () => cli.paste('draft one line'), 'draft one line');
await draftCase('B03 여러 줄 초안, 커서가 중간', ask(3), async () => { cli.paste('first l1\nsecond l2\nthird l3'); await sleep(300); cli.write('\x1b[A'); await sleep(150); cli.write('\x1b[D\x1b[D'); }, 'second l2');
await draftCase('B04 접힌 붙여넣기(6줄)', ask(4), () => cli.paste('p1\np2\np3\np4\np5\np6'), '[Pasted text');
await draftCase('B05 화면 폭에서 꺾이는 긴 한글', ask(5), () => cli.paste('가나다라마바사 '.repeat(40).trim()), '가나다라마바사 가나다라마바사');
await draftCase('B06 입력창보다 긴 60줄', ask(6), async () => { for (let i = 1; i <= 60; i++) { cli.write(`row${i}`); await sleep(15); if (i < 60) cli.write('\n'); await sleep(15); } }, 'row60');
const png = path.join(app.data, 'x.png');
fs.writeFileSync(png, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
await draftCase('B07 그림이 붙은 초안', ask(7), async () => { cli.paste(`${png}`); await sleep(900); cli.paste('image note'); }, 'image note');
await draftCase('B08 슬래시 명령 초안', ask(8), async () => { for (const c of '/model') { cli.write(c); await sleep(60); } }, '/model');
await draftCase('B08b 인자까지 쓴 슬래시 명령 초안', ask('8b'), async () => { for (const c of '/model opus') { cli.write(c); await sleep(60); } }, '/model opus');
await draftCase('B08c 파일 목록(@)이 펼쳐진 초안', ask('8c'), async () => { for (const c of 'see @app') { cli.write(c); await sleep(60); } await sleep(600); }, 'see @app');
await draftCase('B09 초안과 보낸 글이 같음', ask(9), () => cli.paste(ask(9)), ask(9));

await t.run('W01 작업 중 전송 — 작업이 끊기지 않고 초안만 지워짐', async (ok) => {
  await reset();
  await chat('Run the bash command `sleep 8` in the foreground, then run `echo step2`, then reply with only DONE1');
  await until(() => cli.rows().some((l) => /sleep 8/.test(l) && /Bash/.test(l)), 20_000);
  cli.paste('busy draft'); await sleep(500);
  const r = await chat('Also reply with the word EXTRA1');
  ok('거절되지 않음', !r.rejected, r);
  ok('전송됨', await arrived('Also reply with the word EXTRA1', 40_000));
  await settle();
  ok('중단되지 않음', !cli.log().some((l) => /interrupted/.test(l.text)) && !cli.rows().some((l) => /Interrupted/.test(l)));
  ok('한 번만', (await count('Also reply with the word EXTRA1')) === 1);
  ok('초안이 섞이지 않음', !(await sent()).some((x) => x.includes('busy draft')));
  ok('입력창 빔', cli.box() === '', cli.box());
});
await t.run('W02 작업 중 여러 건 — 따로 순서대로 한 번씩', async (ok) => {
  await reset();
  await chat('Run the bash command `sleep 7` in the foreground, then run `echo again`, then reply with only DONE2');
  await until(() => cli.rows().some((l) => /sleep 7/.test(l) && /Bash/.test(l)), 20_000);
  cli.paste('busy draft two'); await sleep(400);
  const a = 'Also reply with the word EXTRA2A', b = 'Also reply with the word EXTRA2B';
  await chat(a); await chat(b);
  ok('둘 다 전송', (await arrived(a, 40_000)) && (await arrived(b, 20_000)), (await sent()).slice(-3));
  await settle();
  ok('한 번씩', (await count(a)) === 1 && (await count(b)) === 1);
  const s = (await sent()).map(strip);
  ok('순서', s.indexOf(strip(a)) < s.indexOf(strip(b)));
  ok('초안이 섞이지 않음', !s.some((x) => x.includes('busydrafttwo')));
});
await t.run('W03 도구 없이 턴이 끝남 — 대기열로 넘어가도 초안을 지우고 전송', async (ok) => {
  await reset();
  await chat('Without using tools, write a 250 word story about a cat.');
  await until(async () => (await W()).status === 'working', 5000);
  await sleep(1200);
  cli.paste('busy draft three'); await sleep(300);
  await chat(ask(33));
  ok('전송됨', await arrived(ask(33), 60_000), { q: (await W()).queue, log: cli.log().slice(-4) });
  await settle();
  ok('한 번만', (await count(ask(33))) === 1);
  ok('초안이 섞이지 않음', !(await sent()).some((x) => x.includes('busy draft three')));
});
await t.run('W04 작업 중 /btw — 초안을 지우고 바로 질문', async (ok) => {
  await reset();
  await chat('Run the bash command `sleep 9` in the foreground, then reply with only DONE4');
  await until(() => cli.rows().some((l) => /sleep 9/.test(l) && /Bash/.test(l)), 20_000);
  cli.paste('btw draft'); await sleep(500);
  const r = await chat('/btw what is 2+2?');
  ok('btw 로 들어감', r.btw === true, r);
  ok('답이 옴', await until(async () => /4/.test((await W()).btw?.text || ''), 20_000), (await W()).btw);
  await settle();
  ok('중단되지 않음', !cli.rows().some((l) => /Interrupted/.test(l)));
  ok('초안이 섞이지 않음', !(await sent()).some((x) => x.includes('btw draft')));
  await app.post(`/api/workers/${id}/btw-close`, {}); await sleep(600);
});
await t.run('W05 동시에 두 번 전송(창 두 개) — 둘 다 따로 한 번씩', async (ok) => {
  await reset(); cli.paste('two tabs draft'); await sleep(500);
  const a = ask('55a'), b = ask('55b');
  const rs = await Promise.all([chat(a), chat(b)]);
  ok('거절 없음', rs.every((r) => !r.rejected), rs);
  ok('둘 다 전송', (await arrived(a, 40_000)) && (await arrived(b, 40_000)), (await sent()).slice(-3));
  await settle();
  ok('한 번씩', (await count(a)) === 1 && (await count(b)) === 1);
});

const blockedCase = (name, open, still) => t.run(name, async (ok) => {
  await reset(); await open(); await sleep(900);
  const before = (await sent()).length, r = await chat(ask('no'));
  ok('rejected=blocked', r.rejected === 'blocked', { r, rows: cli.rows().filter(Boolean).slice(-6) });
  await sleep(700);
  ok('화면 그대로', still(), cli.rows().filter(Boolean).slice(-6));
  ok('전송 안 됨', (await sent()).length === before && !(await count(ask('no'))));
});
await blockedCase('E02 ! 셸 모드', async () => { cli.write('!'); await sleep(200); for (const c of 'ls') { cli.write(c); await sleep(60); } }, () => cli.rows().some((l) => /^\s*!\s*ls/.test(l)));
await blockedCase('E03 /model 선택창', async () => { cli.write('/model'); await sleep(400); cli.write('\r'); await sleep(800); }, () => cli.rows().some((l) => /Esc|Enter to|Select model/i.test(l)));
await t.run('E04 권한 요청 중', async (ok) => {
  await reset();
  const f = path.join(app.data, 'perm.txt');
  await chat(`Use the Write tool to create the file ${f} with content hi`);
  ok('결정 대기', await until(async () => (await W()).status === 'decision', 30_000), (await W()).status);
  const r = await chat(ask('perm'));
  ok('rejected=blocked', r.rejected === 'blocked', r);
  await sleep(500);
  ok('선택창 그대로', (await W()).status === 'decision' && !fs.existsSync(f));
  cli.write('\x1b'); await until(idle, 15_000); await sleep(800);
});
await t.run('E05 채팅이 아닌 전송은 초안을 지우지 않음', async (ok) => {
  await reset(); cli.paste('keep me'); await sleep(600);
  const r = await app.post(`/api/workers/${id}/task`, { text: ask('task') });
  ok('업무 지시 거절', r.rejected === 'draft', r);
  await app.post('/api/memos', { role: 'cli-draft-test', op: 'add', text: ask('memo') });
  const memos = (await (await fetch(`${app.base}/api/state`)).json()).memos?.['cli-draft-test'] || [];
  const m = await app.post('/api/memos', { role: 'cli-draft-test', op: 'send', id: memos[0]?.id, workerId: id });
  ok('Backlog 보내기 거절', m.status === 409, m);
  ok('초안 유지', cli.box() === 'keepme', cli.box());
});

const errs = app.output().split('\n').filter((l) => /Error|at .*server\.js/.test(l));
await t.run('Z01 서버 오류 없음', async (ok) => ok('로그', !errs.length, errs));
cli.close();
await app.close();
for (const s of sessions) { const f = transcriptPath(s); if (f) fs.rmSync(f); }
process.exit(t.done() ? 1 : 0);
