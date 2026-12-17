---
description: 채팅 / 목록에 빠진 Claude Code 명령을 찾아 넣기 · Find Claude Code commands missing from the chat / list and add them. e.g. /cm-update-command
allowed-tools: Bash(node:*), Bash(claude:*), Bash(git:*), Read, Edit, AskUserQuestion
---

Claude Code 가 업데이트되며 새로 생긴 명령 중 채팅 입력칸 `/` 목록(`app/slashcmds.js`)에 없는 것을 찾아, 바로 넣을 수 있는 것은 넣고, 개발이 필요한 것은 확인을 받은 뒤 개발한다.

배경: `/` 목록은 Claude Code 에서 받아 오는 목록(화면 없이 되는 명령만)과 `slashcmds.js` 의 `BUILTIN`(손으로 적은 화면 전용 명령)을 합친다. 화면 전용 명령이 새로 생기면 `BUILTIN` 에 넣기 전까지 안 보인다.

사용자에게는 결과부터 짧게, 사용자가 쓰는 언어로 보고한다.

## 1. 빠진 명령 찾기

```
node app/test/cli-screen/commands-check.mjs
```

시험용 서버 · CLI 를 따로 띄워 `/help` 의 명령 탭을 읽고 지금 목록과 비교한다(모델 호출 없음, 1~2분). 결과 JSON:

- `missing`: `/help` 에 있는데 목록에 없는 명령(이름 · 영문 설명)
- `ignored`: 전에 넣지 않기로 한 명령(`app/test/cli-screen/commands-ignore.json`)
- `goneFromHelp`: `BUILTIN` 에 있는데 `/help` 에 안 보이는 명령 — 별칭이거나 숨은 명령일 수 있으니 **지우지 않고 보고만** 한다

`missing` 이 비었으면 "빠진 명령 없음"과 버전만 보고하고 끝낸다.

## 2. 나누기

`missing` 의 각 명령을 셋으로 나눈다. 판단 근거는 `/help` 설명과 4번의 실행 결과다. 추측이면 추측이라고 적는다.

| 분류 | 기준 | 처리 |
|---|---|---|
| 바로 넣기 | 누구에게나 있는 Claude Code 기본 명령이고, 띄웠을 때 카드가 정상이거나 창 없이 끝남 | 3번에서 `BUILTIN` 에 넣는다 |
| 확인 필요 | 계정 · 조직 · 플러그인에 따라 있거나 없는 명령으로 보임(예: Artifacts, 조직 전용 스킬), 또는 띄우면 안 돼서 확인 못 함 | 넣을지 사용자에게 묻는다. 넣지 않기로 하면 `commands-ignore.json` 에 이유와 함께 적는다 |
| 개발 필요 | 띄웠더니 카드가 안 뜨거나 깨짐(`창이 떴으면 카드도 떠 있음` 실패, 전체 화면(alt) 카드, 조작 불가 등) | 5번 |

## 3. 바로 넣기

`app/slashcmds.js` 의 `BUILTIN` 에 `[이름, 한국어 설명, 인자 힌트]` 로 넣는다. 설명은 기존 줄처럼 짧은 한국어로, 인자를 받는 명령만 힌트를 붙인다(`/help` 설명에 예가 있으면 따른다).

## 4. 띄워 보기 (실행해도 안전한 명령만)

```
node app/test/cli-screen/real-test.mjs --cmds=이름1,이름2
```

시험용 폴더 · 워커에서 명령을 채팅으로 보내 카드가 뜨는지, Esc 로 닫히는지 본다(사용 중인 워커는 건드리지 않는다). 처음에 짧은 Haiku 대화를 한 번 한다.

**띄우지 않는 명령** — 설명을 보고 아래에 해당하면 실행하지 않고 "미확인"으로 둔다:
- 계정 · 결제 · 로그인: login, logout, upgrade, rate-limit-options 등
- 설치 · 설정 파일 변경 · 터미널 설정: install-*, terminal-setup, keybindings, tui 등
- 밖으로 보내거나 세션을 옮김: bug, feedback, teleport, desktop, background, remote-env, web-setup 등
- 대화 · 작업을 바꾸거나 새로 만듦: clear, compact, fork, branch, subtask, cd, exit, autofix-pr 등
- 클립보드 · 소리 등 사용자 환경에 바로 영향: copy, voice, radio 등

## 5. 개발이 필요할 때

개발 전에 반드시 `AskUserQuestion` 으로 확인을 받는다. 질문 전에 명령마다 다음을 보고한다:
- 무엇이 안 되는지(실행 결과 · 화면 글 근거)
- 해야 할 이유 / 하지 말아야 할 이유(보안 · 성능 포함) / 종합 판단

확인을 받으면 개발하고, `parser-test.mjs` · `card-test.mjs` · 해당 명령의 `real-test.mjs --cmds=…` 를 다시 돌린다. 새 화면 모양이면 `screens.json` 에 표본(개인 정보 제거)과 `parser-test.mjs` TC 를 더한다.

## 6. 마무리

- 결과를 표로 보고한다: 명령 · 분류 · 처리(넣음 / 넣지 않음 / 미확인 / 개발) · 근거
- `node --check app/slashcmds.js` 와 `node app/test/cli-screen/parser-test.mjs` 를 돌린다
- 바뀐 것은 서버 재시작 뒤 적용된다고 알린다
- 커밋은 사용자가 요청할 때만 한다
