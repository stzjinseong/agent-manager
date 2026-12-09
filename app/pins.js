// ---------- 답 고정(📌) ----------
// 채팅 화면에서 고른 클로드 답을 워커별로 data/pins.json 에 남긴다. 본문까지 저장해 워커가 끝나거나 지워져도 다시 볼 수 있다.
// 화면 상태(state)엔 목록용 요약만 싣고, 본문은 GET /api/pins/:id 로 따로 준다 — state 가 매번 커지지 않게
import fs from 'node:fs';
import path from 'node:path';

export const PIN_TEXT_MAX = 8000, PIN_MAX = 500, PIN_KEY_MAX = 200;

export function createPins(dataDir) {
  const file = path.join(dataDir, 'pins.json');
  let list;
  try { list = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { list = []; }
  if (!Array.isArray(list)) list = [];

  // tmp 에 쓰고 rename 으로 바꿔 끼운다 — 쓰다가 꺼져도 파일이 반쯤 잘리지 않게
  const save = () => {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(list));
    fs.renameSync(tmp, file);
  };

  return {
    // 성공: { pin } · 이미 있음: { pin, dup: true } · 실패: { error }
    add({ wid, key, ts, text, sessionId, name, workerStartedAt }) {
      if (!/^W\d+$/.test(String(wid || ''))) return { error: 'wid 형식이 잘못됐습니다' };
      key = String(key || '');
      if (!key || key.length > PIN_KEY_MAX) return { error: 'key 가 비었거나 너무 깁니다' };
      if (typeof text !== 'string' || !text.trim()) return { error: 'text 필요' };
      const old = list.find((p) => p.wid === wid && p.key === key);
      if (old) return { pin: old, dup: true };
      if (list.length >= PIN_MAX) return { error: `고정은 최대 ${PIN_MAX}개까지입니다` };
      const pin = {
        id: `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
        wid, key, ts: Number(ts) || null, text: text.slice(0, PIN_TEXT_MAX),
        sessionId: sessionId ? String(sessionId).slice(0, 100) : null, name: name ? String(name).slice(0, 100) : null,
        workerStartedAt: Number(workerStartedAt) || null, pinnedAt: Date.now(),
      };
      list.push(pin);
      try { save(); } catch (e) { list.pop(); return { error: `저장 실패: ${e.message}` }; }
      return { pin };
    },
    remove(id) {
      const prev = list;
      list = list.filter((p) => p.id !== id);
      if (list.length === prev.length) return false;
      try { save(); } catch { list = prev; return false; }
      return true;
    },
    get: (id) => list.find((p) => p.id === id) || null,
    // 화면용 요약 — 본문 대신 첫 줄 미리보기
    public: () => list.map(({ text, ...p }) => ({ ...p, preview: (text.split('\n').find((l) => l.trim()) || '').trim().slice(0, 80) })),
  };
}
