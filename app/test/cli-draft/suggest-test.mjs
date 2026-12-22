// 입력창의 회색 다음 요청 제안 끄기 — node app/test/cli-draft/suggest-test.mjs
// 워커 CLI 를 띄울 때 환경 변수 CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false(설정보다 우선)와 --settings 의 promptSuggestionEnabled: false 를 넣는다.
// 제안은 짧은 시험 대화에서는 켜 둬도 뜨지 않아(실측) 화면이 아니라 띄운 프로세스의 환경 · 인자로 본다. 맥 · 리눅스만(ps 로 환경을 읽는다)
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { startApp, until, suite, ROOT } from './harness.mjs';

const t = suite('입력 제안 끄기', process.argv[2]);
if (process.platform === 'win32') { console.log('   (Windows 는 다른 프로세스의 환경을 읽을 수 없어 건너뜀)'); process.exit(0); }
const app = await startApp({ port: 7784, ptyPort: 7783 });
const { id } = await app.post('/api/workers', { name: 'suggest', cwd: ROOT, args: '--model haiku', permissionMode: 'default' });
await until(async () => ['idle', 'done'].includes((await app.worker(id)).status), 60_000);
await t.run('SG01 워커 CLI 에 제안 끄기가 넘어감', async (ok) => {
  const pid = (await app.worker(id)).pid;
  ok('워커 pid', Number(pid) > 0, pid);
  const ps = execFileSync('ps', ['eww', '-o', 'command=', '-p', String(pid)], { encoding: 'utf8' });
  ok('환경 변수 CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false', /(^|\s)CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false(\s|$)/.test(ps), ps.slice(0, 300));
  const file = ps.match(/--settings (\S+)/)?.[1], settings = file && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
  ok('--settings 파일에 promptSuggestionEnabled: false', settings?.promptSuggestionEnabled === false, file);
});
await app.close();
process.exit(t.done() ? 1 : 0);
