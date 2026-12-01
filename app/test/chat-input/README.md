# 채팅 입력칸 TC

채팅 입력칸(`mdinput.js` 서식 툴바, `richinput.js` 서식 보기)을 headless Chrome 으로 돌리는 테스트.
입력칸을 고친 뒤에는 다섯 개를 Windows · 맥 UA 로 모두 돌린다.

| 파일 | 대상 | 앱 서버 |
|---|---|---|
| `convert-test.mjs` | 서식 보기 변환 왕복(무작위 2000개 포함) · 입력 규칙 · 한글 조합 | 필요 없음 |
| `rich-test.mjs` | 서식 보기 실앱 통합(전송 키 · 붙여넣기 · / 목록 · 초안 · 새로고침 등) | 필요 |
| `textarea-test.mjs` | 서식 보기 꺼짐(textarea) 툴바 · 단축키 · 붙여넣기 | 필요 |
| `quote-test.mjs` | 대화 글 드래그 → 물어보기 · 줄마다 답하기 · ↓ 로 다음 답 줄 · 인용 말풍선 렌더(두 입력 방식) | 필요 |
| `preview-test.mjs` | 서식 보기의 표 · 링크 보기(펼치기 · 접기 · 화살표 · 말풍선과 같은 표인지 · 큰 글 속도) | 필요 |

```
node app/test/chat-input/convert-test.mjs        # Windows UA
node app/test/chat-input/convert-test.mjs mac    # 맥 UA
node app/test/chat-input/rich-test.mjs [mac]
node app/test/chat-input/textarea-test.mjs [mac]
node app/test/chat-input/quote-test.mjs [mac]
node app/test/chat-input/preview-test.mjs [mac]
```

- 앱 서버(`http://127.0.0.1:7788`)가 떠 있어야 한다(`rich-test` · `textarea-test`). 워커가 하나 이상 있어야 한다.
- **실제 워커로는 아무것도 보내지 않는다.** `rich-test` 는 쓰기 API(`api(url, body)`)와 업로드를 가로채 보내려던 글만 기록한다.
  `textarea-test` · `quote-test` · `preview-test` 는 전송 키를 누르지 않는다.
- 서버를 재시작하기 전이라 새 파일이 404 면 테스트가 파일을 직접 페이지에 넣는다.
- 스크린샷 · 브라우저 프로필은 임시 폴더 `am-chat-input-test` 에 남는다. Chrome 경로는 `CHROME` 환경변수로 바꾼다.
- 한글 입력기는 CDP 로 흉내 낸 것이다(`Input.imeSetComposition`). 실제 입력기 · Safari · Firefox 는 손으로 확인한다.
