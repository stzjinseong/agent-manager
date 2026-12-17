# CLI 카드 TC

CLI 선택창 · 메뉴를 채팅 카드로 조작하는 기능(`app/public/cliscreen.js` 읽기, `app/screens.js` 누르기)의 확인.

| 실행 | 보는 것 |
|---|---|
| `node app/test/cli-screen/parser-test.mjs` | 화면 읽기 규칙. `screens.json` 은 실제 CLI 화면 표본 |
| `node app/test/cli-screen/card-test.mjs` | 가짜 CLI + headless Chrome(맥 · Windows UA). 화면이 중간에 바뀜, 키가 안 들음 등 예외 |
| `node app/test/cli-screen/real-test.mjs` | 실제 Claude CLI. 기본 명령을 하나씩 띄워 카드가 뜨고 닫히는지, 권한 · 질문 · MCP 폼 |

뒤에 TC 번호 앞부분을 붙이면 그것만 돈다(예: `real-test.mjs "S config"`).

## Claude Code 가 올라간 뒤

1. `real-test.mjs` 를 돌린다. `baseline.json`(지난 결과)과 달라진 화면이 실패로 나온다.
2. 바뀐 화면이 맞으면 `--update` 로 기준을 새로 쓴다. 새 명령은 `CMDS` 에 더한다.
3. 쓰는 동안 공통 카드로 넘어간 화면은 앱 데이터 폴더의 `cli-screens.json` 에 쌓인다(버전 · 명령 · 제목 · 키 이름만, 화면 글은 없음).

실제 CLI TC 는 로그인된 계정으로 Haiku 를 몇 번 부르고, 임시 폴더 하나(`am-cli-screen-test`)를 신뢰한 폴더로 남긴다.

## 채팅 / 목록에 빠진 명령 (`/cm-update-command`)

| 실행 | 보는 것 |
|---|---|
| `node app/test/cli-screen/commands-check.mjs` | CLI `/help` 명령 탭과 `/` 목록(`app/slashcmds.js`)을 비교해 빠진 명령을 JSON 으로 |
| `node app/test/cli-screen/real-test.mjs --cmds=a,b` | 그 명령들만 채팅으로 띄워 카드가 뜨고 닫히는지 |

넣지 않기로 한 명령은 `commands-ignore.json` 에 `{ "이름": "이유" }` 로 적어 다음 점검에서 빼 둔다.
