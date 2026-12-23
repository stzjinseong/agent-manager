// 겨울 시즌 이벤트(12월 1일 ~ 2월 말일) — 눈 내리기 + 화면 위쪽 전구 가랜드. 기간 밖이면 버튼도 효과도 없다.
// 상단 ❄ 버튼(헤더 아이콘 맨 왼쪽)으로 켜고 끄며 선택은 localStorage(am.snow)에 남는다. 마우스를 올리면 활성화 기간이 보인다.
// 움직임은 CSS transform · opacity 애니메이션만 쓴다(JS 매 프레임 계산 없음). 움직임 줄이기 설정이면 눈은 빼고 전구는 반짝이지 않게 둔다.
(() => {
  const KEY = 'am.snow';
  const btn = document.getElementById('btn-snow');
  // 이번 시즌 기간: 12월이면 올해 12/1 ~ 내년 2월 말일, 1~2월이면 작년 12/1 ~ 올해 2월 말일
  const now = new Date(), m = now.getMonth() + 1;
  if (m >= 3 && m <= 11) return;
  const y0 = m === 12 ? now.getFullYear() : now.getFullYear() - 1;
  const fmt = (d) => `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
  const period = `${fmt(new Date(y0, 11, 1))} ~ ${fmt(new Date(y0 + 1, 2, 0))}`; // 3월 0일 = 2월 말일(윤년 포함)
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  let layer = null, lights = null;

  const rnd = (a, b) => a + Math.random() * (b - a);

  // 눈송이를 하나씩 움직이면(70개 × 떨어지기·흔들기 = 애니메이션 140개) 앱의 다른 애니메이션이 메인 프레임을 돌릴 때마다
  // 그 스타일이 다 다시 계산돼 10초에 3초 넘게 메인 스레드를 썼다. 그래서 눈송이 여러 개를 그린 1600×H 그림을 반복 무늬로 깐
  // 판 3장(먼 · 중간 · 가까운 눈)을 통째로 내리고 흔든다 — 애니메이션 6개. 판마다 크기 · 속도 · 흐림을 달리해 깊이를 낸다.
  // 눈송이는 둥근 점 대신 네모(픽셀) — 판마다 크기 · 밝기 · 속도를 달리해 깊이를 낸다. 흐림 없이 칸에 딱 맞춰(crispEdges) 그린다
  // 옛 게임처럼 움직임도 칸 단위: 판마다 정한 칸(px)만큼씩 뚝뚝 내려오고 흔들린다(steps). 눈송이도 그 칸에 맞춰 놓는다
  // [판 높이(칸의 배수), 눈송이 수, 크기 범위(px), 불투명도, 내려오는 초, 흔들림 px(칸의 배수), 흔들림 초, 칸 px]
  const LAYERS = [
    [900, 46, [2, 3], 0.45, 140, 10, 9, 2],
    [1002, 26, [3, 4], 0.7, 100, 18, 7, 3],
    [1100, 12, [5, 7], 0.9, 76, 24, 6, 4],
  ];
  const ri = (a, b) => Math.round(rnd(a, b));
  function flakes(h, n, [s0, s1], px) {
    let c = '';
    const at = (a, b) => Math.round(rnd(a, b) / px) * px;
    for (let i = 0; i < n; i++) {
      const sz = ri(s0, s1);
      c += `<rect x="${at(sz, 1600 - sz * 2)}" y="${at(sz, h - sz * 2)}" width="${sz}" height="${sz}" fill-opacity="${rnd(0.7, 1).toFixed(2)}"/>`;
    }
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="${h}" shape-rendering="crispEdges"><g fill="#fff">${c}</g></svg>`;
    return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
  }
  function build() {
    layer = document.createElement('div');
    layer.className = 'snow';
    layer.setAttribute('aria-hidden', 'true');
    for (const [h, n, r, o, dur, sway, sdur, px] of LAYERS) {
      const b = document.createElement('b'), i = document.createElement('i');
      b.style.cssText = `--sway:${sway}px;animation-duration:${sdur}s;animation-timing-function:steps(${sway / px + 1}, jump-none);animation-delay:${(-rnd(0, sdur)).toFixed(1)}s`;
      // 처음엔 판 전체가 화면 위에 있다가 같은 속도로 한 번 들어온 뒤(snow-enter) 반복 낙하(snow-fall)로 이어진다 — 눈이 맨 위에서부터 내리기 시작
      const vh = Math.max(px, Math.round(innerHeight / px) * px), enter = (dur * vh / h).toFixed(1);
      i.dataset.px = px;
      i.style.cssText = `--vh:${vh}px;--h:${h}px;opacity:${o};background-image:${flakes(h, n, r, px)};animation:snow-enter ${enter}s steps(${vh / px}) both,snow-fall ${dur}s steps(${h / px}) ${enter}s infinite`;
      b.appendChild(i); layer.appendChild(b);
    }
    document.body.appendChild(layer);
  }
  // 들어오는 거리 · 판 길이는 화면 높이를 칸에 맞춘 값(--vh) — 창 크기가 바뀌면 다시 맞춘다
  addEventListener('resize', () => {
    for (const i of layer?.querySelectorAll('i') || []) { const px = Number(i.dataset.px); i.style.setProperty('--vh', `${Math.max(px, Math.round(innerHeight / px) * px)}px`); }
  });

  // ---- 전구 가랜드: 늘어진 전구 줄 5개(뒤 2줄은 초점 밖 빛망울, 앞 3줄은 또렷한 전구) ----
  // 전구를 두 무리로 나눠 SVG 두 장으로 그리고, 두 층의 투명도를 엇갈려 바꿔 반짝이게 한다(style.css .winter-lights)
  const WARM = ['#ffd27a', '#ffe3a6', '#ffb36b', '#fff1cf', '#ff9a72'];
  const STRANDS = [ // [시작점, 끝점, 처짐, 전구 수, 전구 반지름, 초점 밖]
    [[-60, -10], [900, 10], 70, 16, 7, true], [[700, -10], [1700, 0], 80, 15, 7, true],
    [[-60, 0], [620, 20], 55, 13, 4.5, false], [[560, 10], [1150, -5], 60, 13, 4.5, false], [[1100, -5], [1680, 15], 50, 12, 4.5, false],
  ];
  function garland(group) {
    let seed = 5; const pick = () => WARM[Math.floor(((seed = (seed * 16807) % 2147483647) / 2147483647) * WARM.length)];
    const f = (n) => n.toFixed(1);
    const body = STRANDS.map(([p0, p2, sag, n, r, far]) => {
      const c = [(p0[0] + p2[0]) / 2, Math.max(p0[1], p2[1]) + sag * 2];
      let glow = '', core = '';
      for (let i = 1; i < n; i++) {
        const t = i / n, col = pick();
        if (i % 2 !== group) continue; // 다른 무리 전구는 다른 층에서 그린다(색은 같은 순서로 뽑아 두 층이 같은 줄이 되게)
        const x = (1 - t) ** 2 * p0[0] + 2 * (1 - t) * t * c[0] + t * t * p2[0], y = (1 - t) ** 2 * p0[1] + 2 * (1 - t) * t * c[1] + t * t * p2[1], yy = y + r * 1.2;
        glow += `<circle cx="${f(x)}" cy="${f(yy)}" r="${f(r * 4.5)}" fill="${col}" opacity="${far ? 0.28 : 0.35}"/>`;
        core += `<ellipse cx="${f(x)}" cy="${f(yy)}" rx="${f(r)}" ry="${f(r * 1.4)}" fill="${col}"/>` + (far ? '' :
          `<rect x="${f(x - r * 0.6)}" y="${f(y - r * 0.1)}" width="${f(r * 1.2)}" height="${f(r * 0.7)}" fill="#15161a"/><circle cx="${f(x - r * 0.35)}" cy="${f(yy - r * 0.4)}" r="${f(r * 0.3)}" fill="#fff" opacity=".8"/>`);
      }
      const wire = far || group ? '' : `<path d="M${p0} Q${c} ${p2}" stroke="#0a0b0e" stroke-opacity=".9" stroke-width="2" fill="none"/>`; // 전선은 한 층에만
      return `<g${far ? ' filter="url(#b1)" opacity=".75"' : ''}>${wire}<g filter="url(#b2)">${glow}</g>${core}</g>`;
    }).join('');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 220" preserveAspectRatio="xMidYMin slice"><defs>` +
      `<filter id="b1" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="9"/></filter>` +
      `<filter id="b2" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="5"/></filter></defs>${body}</svg>`;
    return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
  }
  function buildLights() {
    lights = document.createElement('div');
    lights.className = 'winter-lights';
    lights.setAttribute('aria-hidden', 'true');
    for (const g of [1, 0]) { const i = document.createElement('i'); i.style.backgroundImage = garland(g); lights.appendChild(i); }
    // 보드 판(#floor) 안 맨 앞 — 판 바탕(글래스의 유리 흐림 포함) 위, 카드 · 버튼 아래에 그려져 어느 테마에서든 또렷하다
    const floor = document.getElementById('floor');
    if (floor) floor.prepend(lights);
  }

  function apply() {
    const pref = localStorage.getItem(KEY) !== '0', on = pref && !reduce.matches;
    if (on && !layer) build();
    if (!on && layer) { layer.remove(); layer = null; }
    if (pref && !lights) buildLights();
    if (!pref && lights) { lights.remove(); lights = null; }
    btn.setAttribute('aria-pressed', String(pref));
    btn.classList.toggle('on', pref);
  }

  btn.hidden = false;
  hoverTips.snow = () => ({ // app.js 의 헤더 툴팁(data-mt)
    title: _t('겨울 시즌 이벤트'),
    rows: [[_t('활성화 기간'), period], [_t('효과'), _t('눈 내리기, 전구 가랜드')]],
    act: btn.classList.contains('on') ? _t('클릭: 끄기') : _t('클릭: 켜기'),
  });
  btn.addEventListener('click', () => {
    try { localStorage.setItem(KEY, btn.getAttribute('aria-pressed') === 'true' ? '0' : '1'); } catch {}
    apply();
  });
  reduce.addEventListener('change', apply);
  apply();
})();
