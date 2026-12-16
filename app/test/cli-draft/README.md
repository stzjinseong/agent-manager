# CLI 입력창에 글이 남아 있을 때 채팅 전송 TC

채팅에서 보내면 CLI 입력창에 있던 글을 지우고 채팅 글만 전송한다(`server.js` 의 `clearCliDraft`).
전송 경로나 입력창 읽기(`cliDraft`)를 고친 뒤, 또는 Claude Code 가 크게 바뀐 뒤 돌린다.

| 파일 | 대상 |
|---|---|
| `real-test.mjs` | 실제 Claude CLI: 초안 종류별 전송, 작업 중 전송, `/btw`, 동시 전송, 막아야 하는 화면 |
| `fake-test.mjs` | 가짜 CLI: 느린 화면, 안 지워지는 입력창, Enter 누락. headless Chrome 화면(맥 · Windows UA) |

```
node app/test/cli-draft/real-test.mjs [TC 번호]    # 예: B06
node app/test/cli-draft/fake-test.mjs [TC 번호]
```

- 앱 서버를 별도 포트와 임시 데이터 폴더로 직접 띄운다. 쓰던 서버(7788)와 워커는 건드리지 않는다.
- `real-test` 는 로그인된 `claude` 로 Haiku 에 짧은 요청을 30건쯤 보낸다(약 4분). 끝나면 그 대화 기록을 지운다.
- `fake-test` 는 Claude 를 부르지 않는다. Chrome 경로는 `CHROME` 환경변수로 바꾼다.
