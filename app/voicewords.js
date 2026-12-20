// 음성 입력의 끝 단어 — 받아 적은 글이 이 말로 끝나면 끝 단어를 뗀 글을 보낸다(server.js voiceEndWatch)
const VOICE_END_DEFAULT = ['오버', 'over'], VOICE_END_MAX = 8, VOICE_CALL_NAME = '클로드, claude', VOICE_LISTEN_DEFAULT = ['리슨', 'listen'];
export function cleanVoice(v) {
  const raw = Array.isArray(v?.endWords) ? v.endWords : VOICE_END_DEFAULT;
  const endWords = [...new Set(raw.map((x) => String(x).replace(/\s+/g, ' ').trim().slice(0, 30)).filter(Boolean))].slice(0, VOICE_END_MAX);
  const c = v?.call || {};
  const name = c.name == null ? VOICE_CALL_NAME : String(c.name).replace(/\s+/g, ' ').trim().slice(0, 80); // 비워 두면 '헤이' 만으로 부른다
  const listen = (Array.isArray(c.listen) ? c.listen : VOICE_LISTEN_DEFAULT).map((x) => String(x).replace(/\s+/g, ' ').trim().slice(0, 30)).filter(Boolean).slice(0, 6);
  return { endWords, call: { enabled: Boolean(c.enabled), name, sound: c.sound !== false, listen: listen.length ? listen : VOICE_LISTEN_DEFAULT, lang: c.lang === 'en' ? 'en' : 'ko', notify: c.notify !== false } };
}
const VOICE_TAIL = /[\s.,!?~…。、'"”’)]+$/u;
export function voiceEndCut(text, words) {
  const t = String(text || '').replace(VOICE_TAIL, '');
  for (const word of words) {
    const parts = word.split(/\s+/).filter(Boolean).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    if (!parts.length) continue;
    const m = new RegExp(`(?:^|[\\s.,!?~…])${parts.join('\\s*')}$`, 'iu').exec(t);
    if (m) return t.slice(0, m.index).replace(VOICE_TAIL, '').trim();
  }
  return null;
}
