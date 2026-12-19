// 받아 적은 글에서 "헤이 + 이름 (+ 명령)" 을 찾는다.
// 인식 모델이 한글과 영문을 섞어 적어서(He 맥북, K MacBook) 둘 다 로마자로 바꿔 비슷한 소리끼리 견준다
const CHO = ['g', 'kk', 'n', 'd', 'tt', 'r', 'm', 'b', 'pp', 's', 'ss', '', 'j', 'jj', 'ch', 'k', 't', 'p', 'h'];
const JUNG = ['a', 'e', 'ya', 'ye', 'eo', 'e', 'yeo', 'ye', 'o', 'wa', 'we', 'oe', 'yo', 'u', 'wo', 'we', 'wi', 'yu', 'eu', 'ui', 'i'];
const JONG = ['', 'k', 'k', 'k', 'n', 'n', 'n', 't', 'l', 'k', 'm', 'l', 'l', 'l', 'p', 'l', 'm', 'p', 'p', 't', 't', 'ng', 't', 't', 'k', 't', 'p', 't'];

function romanWord(w) {
  let out = '';
  for (const c of w.toLowerCase()) {
    const k = c.charCodeAt(0) - 0xac00;
    if (k >= 0 && k <= 11171) out += CHO[k / 588 | 0] + JUNG[(k % 588) / 28 | 0] + JONG[k % 28];
    else if (/[a-z]/.test(c)) out += c;
  }
  return out.replace(/ck|c|q/g, 'k').replace(/oo/g, 'u').replace(/au/g, 'o').replace(/y/g, 'i').replace(/eo/g, 'o').replace(/eu/g, 'u')
    .replace(/r/g, 'l').replace(/g/g, 'k').replace(/d/g, 't').replace(/b/g, 'p').replace(/(.)\1+/g, '$1').replace(/^(.{3,}[^aeiou])e$/, '$1').replace(/h$/, '');
}
export const roman = (s) => String(s).split(/[^a-z0-9가-힣]+/i).flatMap((w) => w.match(/[a-z0-9]+|[가-힣]+/gi) || []).map(romanWord);

// 헤이는 정해 둔 변형만 받는다 — 비슷하면 받게 하면 '회의 하나', '해야 하나' 에도 반응했다
const HEY = new Set(['hei', 'he', 'hai', 'ei', 'kei', 'ke', 'k', 'ha']);
const HEY_GLUED = ['hei', 'kei', 'hai'];
const LISTEN = ['lisun', 'lisen', 'listen', 'lis'];
const NAME_MAX = 0.34, CMD_MAX = 0.25;

export const COMMANDS = [
  ['full', '크게 보기', '크게보자', '크게보기', '크게해줘', '화면크게'],
  ['unfull', '원래 크기', '작게보자', '작게보기', '작게해줘', '원래크기'],
];

const dist = (a, b) => {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
};
// 앞부분이 k 와 얼마나 다른가 — 글자가 한두 개 더 끼거나 빠져도(크게 게 보자) 맞춰 보게 길이를 조금씩 바꿔 본다
const headDist = (s, k) => Math.min(...[-1, 0, 1, 2].map((e) => dist(s.slice(0, k.length + e), k))) / k.length;
const near = (s, k, max) => headDist(s, k) <= max;

// '맥북, macbook' → ['맥북', 'macbook'] (첫 항목이 보이는 이름)
export const parseName = (s) => String(s || '').split(',').map((x) => x.trim()).filter(Boolean).slice(0, 6);

// names: [['맥북', 'macbook'], …] · 돌려주는 것: [{ name, cmd: 'full' | null, score }]
export function findCalls(text, names, commands = COMMANDS) {
  const w = roman(text), hits = [];
  const keys = names.filter((a) => a.length).map((alts) => ({ n: alts[0], ks: alts.map((a) => roman(a).join('')).filter((k) => k.length >= 2) }));
  const cmdKeys = commands.map(([id, ...ps]) => ({ id, ks: ps.map((p) => roman(p).join('')) }));
  for (let i = 0; i < w.length; i++) {
    const cands = [];
    if (HEY.has(w[i])) cands.push({ name: w.slice(i + 1, i + 3), at: i + 1 });
    if (i === 0) cands.push({ name: w.slice(0, 2), at: 0, bare: true }); // 문장 맨 앞은 헤이가 안 들려도 뒤에 명령 · 리슨이 오면 받는다
    for (const h of HEY_GLUED) if (w[i].startsWith(h) && w[i].length > h.length + 1) cands.push({ name: [w[i].slice(h.length), ...w.slice(i + 1, i + 2)], at: i });
    let best = null;
    for (const c of cands) for (const { n, ks } of keys) for (const k of ks) for (let take = 1; take <= c.name.length; take++) {
      const d = dist(c.name.slice(0, take).join(''), k) / k.length;
      if (d <= NAME_MAX && (!best || d < best.d)) best = { n, d, next: c.at + take, bare: c.bare };
    }
    if (!best) continue;
    const rest = w.slice(best.next).join('');
    const cmd = cmdKeys.map(({ id, ks }) => ({ id, d: Math.min(...ks.map((k) => headDist(rest, k))) })).filter((c) => c.d <= CMD_MAX).sort((a, b) => a.d - b.d)[0];
    if (best.bare && !cmd && !LISTEN.some((l) => near(rest, l, NAME_MAX))) continue;
    hits.push({ name: best.n, cmd: cmd?.id || null, score: +(1 - best.d).toFixed(2) });
    i = best.next - 1;
  }
  return hits;
}
