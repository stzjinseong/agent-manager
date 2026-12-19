// 음성 입력의 끝 단어 — 받아 적은 글이 이 말로 끝나면 끝 단어를 뗀 글을 보낸다(server.js voiceEndWatch)
const VOICE_END_DEFAULT = ['오버', 'over'], VOICE_END_MAX = 8;
export function cleanVoice(v) {
  const raw = Array.isArray(v?.endWords) ? v.endWords : VOICE_END_DEFAULT;
  const endWords = [...new Set(raw.map((x) => String(x).replace(/\s+/g, ' ').trim().slice(0, 30)).filter(Boolean))].slice(0, VOICE_END_MAX);
  return { endWords };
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
