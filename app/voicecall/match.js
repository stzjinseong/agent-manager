// 받아 적은 글에서 "헤이 + 이름 (+ 명령)" 을 찾는다.
// 인식 모델이 한글과 영문을 섞어 적어서(He 맥북, K MacBook) 둘 다 로마자로 바꿔 비슷한 소리끼리 견준다
const CHO = ['g', 'kk', 'n', 'd', 'tt', 'r', 'm', 'b', 'pp', 's', 'ss', '', 'j', 'jj', 'ch', 'k', 't', 'p', 'h'];
const JUNG = ['a', 'e', 'ya', 'ye', 'eo', 'e', 'yeo', 'ye', 'o', 'wa', 'we', 'oe', 'yo', 'u', 'wo', 'we', 'wi', 'yu', 'eu', 'ui', 'i'];
const JONG = ['', 'k', 'k', 'k', 'n', 'n', 'n', 't', 'l', 'k', 'm', 'l', 'l', 'l', 'p', 'l', 'm', 'p', 'p', 't', 't', 'ng', 't', 't', 'k', 't', 'p', 't'];

// 짧은 한국어를 일본어로 착각해 가나로 적기도 한다(テイ 맥북 → 헤이 맥북) — 가나도 로마자로 바꿔 견준다
const KANA_H = 'あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわをんがぎぐげござじずぜぞだぢづでどばびぶべぼぱぴぷぺぽゃゅょぁぃぅぇぉ';
const KANA_R = 'a i u e o ka ki ku ke ko sa si su se so ta ti tu te to na ni nu ne no ha hi hu he ho ma mi mu me mo ya yu yo ra ri ru re ro wa o n ga gi gu ge go za ji zu ze zo da ji zu de do ba bi bu be bo pa pi pu pe po ya yu yo a i u e o'.split(' ');
const KANA = Object.fromEntries([...KANA_H].map((c, i) => [c, KANA_R[i]]));
const kanaOf = (c) => { let k = c.charCodeAt(0); if (k >= 0x30a1 && k <= 0x30f6) k -= 0x60; return KANA[String.fromCharCode(k)]; };
function romanWord(w) {
  let out = '';
  for (const c of w.toLowerCase()) {
    const k = c.charCodeAt(0) - 0xac00, kana = kanaOf(c);
    if (k >= 0 && k <= 11171) out += CHO[k / 588 | 0] + JUNG[(k % 588) / 28 | 0] + JONG[k % 28];
    else if (/[a-z0-9]/.test(c)) out += c;
    else if (kana) out += kana;
  }
  // ㅊ · ㅈ · ㅅ 은 서로 바꿔 적히기 쉬워(축소 → 숙소) 한 소리로 본다
  return out.replace(/ch|j/g, 's').replace(/ck|c|q/g, 'k').replace(/oo/g, 'u').replace(/au/g, 'o').replace(/y/g, 'i').replace(/eo/g, 'o').replace(/eu/g, 'u')
    .replace(/r/g, 'l').replace(/g/g, 'k').replace(/d/g, 't').replace(/b/g, 'p').replace(/([a-z])\1+/g, '$1').replace(/^(.{3,}[^aeiou])e$/, /[a-z]/i.test(w) ? '$1' : '$&').replace(/h$/, '');
}
export const roman = (s) => String(s).split(/[^a-z0-9가-힣ぁ-ゖァ-ヶー]+/i).flatMap((w) => w.match(/[a-z0-9]+|[가-힣]+|[ぁ-ゖァ-ヶー]+/gi) || []).map(romanWord);

// 헤이는 정해 둔 변형만 받는다 — 비슷하면 받게 하면 '회의 하나', '해야 하나' 에도 반응했다
const HEY = new Set(['hei', 'he', 'hai', 'ei', 'kei', 'ke', 'k', 'ha', 'tei', 'te', 'pei']); // 페이: 한국어로 고정한 뒤 헤이가 자주 이렇게 적힌다
const HEY_GLUED = ['hei', 'kei', 'hai', 'ei'];
const HEY_ALONE = new Set(['hei', 'kei']); // 이름 없이 '헤이' 만으로 부를 때 — he · k 처럼 짧은 변형은 평소 말에 너무 흔하다
export const LISTEN_DEFAULT = ['리슨', 'listen'];
const NAME_MAX = 0.34, CMD_MAX = 0.25;

// [id, 말 …] — 앞의 말이 대표(창에 보이는 말), 나머지는 예전 말 · 비슷한 표현. '확대해 줘' 처럼 뒤에 붙은 말은 앞부분만 견준다
export const COMMANDS = [
  ['full', '크게', '크게 보기', '화면 크게', '확대', 'expand', 'zoom in', 'bigger'],
  ['unfull', '작게', '작게 보기', '원래 크기', '축소', 'shrink', 'zoom out', 'smaller'],
  ['clear', '세션 클리어', '세션 초기화', 'clear session', 'new session'],
  ['backlog', '백로그', 'backlog', '등록', '백로'], // '백로그' 만 말하면 '등록을', 끝이 잘려 '백로' 로 적히곤 했다
  ['restart', '서버 재시작', '서버 리스타트', '서버 다시 켜', 'restart server', 'server restart'],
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

const cmdKeysOf = (commands) => commands.map(([id, ...ps]) => ({ id, ks: ps.map((p) => roman(p).join('')) }));
// 짧은 말(로마자 5글자 이하 — 크게 · 작게)은 정확히 같고, 뒤가 비었거나 '해 · 해 줘 · 보자' 같은 말일 때만.
// 한 글자만 달라도 다른 말(수고했어)이 걸리고, '그게 아니라' 처럼 소리가 같은 말도 많다
const SHORT_TAIL = ['해', '해줘', '해주세요', '보자', '보기', '봐', '하자', '좀'].map((x) => romanWord(x));
const shortOk = (rest, k) => rest.startsWith(k) && (rest.length === k.length || SHORT_TAIL.some((t) => rest.startsWith(t, k.length)));
// 되돌리기 어려운 명령은 더 비슷해야 한다('세션이 뭐였지' 가 세션 클리어로 잡혔다)
const CMD_STRICT = { clear: 0.15, restart: 0.15 };
// 그 명령 말 바로 뒤에 조사가 붙으면 명령이 아니라 그 말을 화제로 꺼낸 것이다('서버 재시작은 나중에 하자')
const STRICT_TOPIC = /(클리어|초기화|[재채제]\s?시작|리\s?스타트|다시\s?켜기)(은|는|을|를|이|가|도|부터)(?=\s|$|[.,?!])/;
const cmdAt = (rest, cmdKeys) => cmdKeys.map(({ id, ks }) => ({ id, d: Math.min(...ks.map((k) => (k.length <= 5 ? (shortOk(rest, k) ? 0 : 9) : headDist(rest, k)))) })).filter((c) => c.d <= (CMD_STRICT[c.id] ?? CMD_MAX)).sort((a, b) => a.d - b.d)[0]?.id || null;
// 워커 번호 — "2번", "이번", "두 번" (받아쓰기가 숫자를 한글로 적기도 해서 한자어 · 고유어 수도 받는다). 숫자만("2")이어도 받는다
const NUM_WORDS = Object.entries({ 일: 1, 이: 2, 삼: 3, 사: 4, 오: 5, 육: 6, 칠: 7, 팔: 8, 구: 9, 십: 10, 한: 1, 두: 2, 세: 3, 네: 4, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9, 열: 10 })
  .map(([k, n]) => [romanWord(`${k}번`), n]).sort((a, b) => b[0].length - a[0].length);
const PON = romanWord('번');
// 영어: "number two" · "two" · "number 2"
const NUM_EN = Object.entries({ one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 })
  .map(([k, n]) => [romanWord(k), n]).sort((a, b) => b[0].length - a[0].length);
const NUMBER = new RegExp(`^(?:${['number', 'num', 'no'].map(romanWord).join('|')})(?=\\d|${NUM_EN.map(([w]) => w).join('|')})`);
function numAt(r) {
  const en = NUMBER.exec(r);
  if (en) r = r.slice(en[0].length);
  const d = new RegExp(`^(\\d{1,2})(${PON}|$)`).exec(r) || (en && /^(\d{1,2})/.exec(r));
  if (d) return Number(d[1]) || null;
  for (const [w, n] of NUM_EN) if (r.startsWith(w) && (en || r.length === w.length)) return n; // 'two' 만 있거나 number 뒤일 때만(one more … 은 아니게)
  const t = r.replace(/([a-z])\1+/g, '$1'); // '일곱 번' 처럼 띄어 적히면 단어 사이 겹글자가 남는다
  for (const [w, n] of NUM_WORDS) if (t.startsWith(w)) return n;
  return null;
}

// 녹음 단어(설정) — 받아쓰기를 켜는 말
const listenKeysOf = (words) => words.map((x) => roman(x).join('')).filter((k) => k.length >= 2);
const listenAt = (rest, keys) => keys.some((l) => near(rest, l, NAME_MAX));

// 호출만 하고 멈춘 뒤 이어서 한 말 — 명령이면 그 id, 녹음 단어면 'listen', 워커 번호면 'goto:N', 아니면 null
// 이동하라는 말 — 번호를 못 찾았는데 이 말이 있으면 다른 동작(받아쓰기 등)도 하지 않는다. 엉뚱한 워커에서 녹음이 켜졌다
const MOVE_RE = /이동|옮겨|넘어가|가\s?줘|워커로|\bmove\b|\bgo to\b/i;
// 이어서 한 말 풀기 → { goto: 워커 번호 | null, then: 'listen' | 명령 id | null, fail: 'nomove' | null }
// "2번 들어봐" 처럼 이동 뒤 동작이 이어지면 둘 다 담는다. anywhere: 단어마다 그 자리부터 본다(알림음이 'Yeah' 로 앞에 섞여 적혀도)
// 부른 뒤 처음 몇 단어만 본다 — 긴 말 중간의 '이번에' 를 2번으로, '그게' 를 크게로 보고 움직였다
const SCAN = 3;
function analyze(w, raw, commands, listen, anywhere) {
  const cmdKeys = cmdKeysOf(commands), listenKeys = listenKeysOf(listen);
  let goto = null, then = null;
  for (let i = 0; i < (anywhere ? Math.min(SCAN, w.length) : Math.min(1, w.length)); i++) {
    const t = w.slice(i).join('');
    if (goto == null) { const n = numAt(t); if (n) { goto = n; if (!anywhere) i = -1, anywhere = true; continue; } }
    if (then == null) then = cmdAt(t, cmdKeys) || (listenAt(t, listenKeys) ? 'listen' : null);
    if (then && !anywhere) break;
  }
  if (then in CMD_STRICT && STRICT_TOPIC.test(raw)) then = null;
  if (goto == null && w.length <= 8 && MOVE_RE.test(raw)) return { goto: null, then: null, fail: 'nomove' };
  return { goto, then, fail: null };
}
export const parseFollow = (text, commands = COMMANDS, listen = LISTEN_DEFAULT, { anywhere = false } = {}) => analyze(roman(text), String(text), commands, listen, anywhere);
// 한 동작만 글로 — 'goto:2' · 'listen' · 'full' · null (테스트 · 로그용)
export function findFollow(text, commands = COMMANDS, listen = LISTEN_DEFAULT, opts = {}) {
  const r = parseFollow(text, commands, listen, opts);
  return r.goto ? `goto:${r.goto}` : r.then;
}

// 이름을 비워 두었다 — '헤이' 만으로 부른다(헤이크게 처럼 붙어 적혀도). 문장 첫머리의 헤이만 받는다(말하다 섞인 hey 에 반응하지 않게)
function heyAlone(w, text, cmdKeys, commands, listen) {
  const first = w[0] || '', glued = !HEY_ALONE.has(first) && [...HEY_ALONE].find((x) => first.startsWith(x) && first.length > x.length + 1);
  if (!HEY_ALONE.has(first) && !glued) return [];
  const r = analyze(glued ? [first.slice(glued.length), ...w.slice(1)] : w.slice(1), text, commands, listen, !glued);
  if (glued && !r.goto && !r.then) return []; // 붙어 적힌 말(헤이크게)은 뒤가 명령 · 번호일 때만 — 헤이전트 같은 낱말에 반응했다
  return [{ name: '', ...r, cmd: r.goto ? `goto:${r.goto}` : r.then !== 'listen' ? r.then : null, listen: !r.goto && r.then === 'listen', score: 1 }];
}

// names: [['맥북', 'macbook'], …] · 돌려주는 것: [{ name, said, cmd: 'full' | null, listen, score }] — cmd 도 listen 도 아니면 이름만 부른 것.
// name 은 묶음의 대표(첫 이름), said 는 그중 실제로 알아들은 이름
export function findCalls(text, names, commands = COMMANDS, listen = LISTEN_DEFAULT) {
  const w = roman(text), hits = [], listenKeys = listenKeysOf(listen);
  const keys = names.filter((a) => a.length).map((alts) => ({ n: alts[0], ks: alts.map((a) => [a, roman(a).join('')]).filter(([, k]) => k.length >= 2) }));
  const cmdKeys = cmdKeysOf(commands);
  if (!keys.length) return heyAlone(w, text, cmdKeys, commands, listen);
  for (let i = 0; i < w.length; i++) {
    // 후보: 헤이 다음 단어부터 · 문장 맨 앞(헤이가 안 들린 경우) · 헤이와 붙어 적힌 단어(헤이맥북)
    const cands = [];
    if (HEY.has(w[i])) cands.push({ at: i + 1, skip: 0, hey: true });
    if (i === 0) cands.push({ at: 0, skip: 0, bare: true }); // 짧은 이름은 아래에서 뺀다
    for (const h of HEY_GLUED) if (w[i].startsWith(h) && w[i].length > h.length + 1) cands.push({ at: i, skip: h.length });
    let best = null;
    for (const c of cands) {
      // 이름이 뒷말과 붙어 적히기도 해서(맥プ리스) 단어가 아니라 글자 앞부분으로 견준다
      const tail = w.slice(c.at).join('').slice(c.skip);
      // 다르게 적혀도 되는 글자 수: 이름 길이의 1/4, '헤이' 가 따로 들렸으면 1/3. 한 글자 이름(맥)은 '헤이' 가 따로 들린 짧은 말에서만 한 글자까지
      // (Hey, Me.) — 느슨하게 맞췄더니 게임에 · 백 개에 반응했다
      for (const { n, ks } of keys) for (const [said, k] of ks) for (const e of [-1, 0, 1, 2]) {
        const L = k.length + e, lim = c.hey ? Math.floor(k.length / 3) || (w.length <= 4 ? 1 : 0) : Math.floor(k.length / 4);
        if (L < 2 || L > tail.length || (c.bare && k.length < 4)) continue;
        const raw = dist(tail.slice(0, L), k), d = raw / k.length;
        if (raw <= lim && (!best || d < best.d)) best = { n, said, d, rest: tail.slice(L), at: c.at, used: c.skip + L, bare: c.bare };
      }
    }
    if (!best) continue;
    let j = best.at, len = 0;
    while (j < w.length && len + w[j].length <= best.used) len += w[j++].length; // 이름이 다 들어간 단어까지
    const part = j < w.length && len < best.used ? w[j].slice(best.used - len) : ''; // 이름이 단어 중간에서 끝나면 그 뒤 글자(ケイメプリッスン → 리슨)
    if (part) j++;
    const after = w.slice(j);
    const r = analyze(part ? [part, ...after] : after, text, commands, listen, true);
    if (best.bare && !r.goto && !r.then) continue;
    hits.push({ name: best.n, said: best.said, ...r, cmd: r.goto ? `goto:${r.goto}` : r.then !== 'listen' ? r.then : null, listen: !r.goto && r.then === 'listen', score: +(1 - best.d).toFixed(2) });
    i = Math.max(i, j - 1);
  }
  return hits;
}
