// 겨울 눈 내리기 — 시즌 이벤트(12월 1일 ~ 2월 말일). 기간 밖이면 버튼도 눈도 없다.
// 상단 ❄ 버튼(헤더 아이콘 맨 왼쪽)으로 켜고 끄며 선택은 localStorage(am.snow)에 남는다. 마우스를 올리면 활성화 기간이 보인다.
// 움직임은 CSS transform 애니메이션만 쓴다(JS 매 프레임 계산 없음). 움직임 줄이기 설정이면 그리지 않는다.
(() => {
  const KEY = 'am.snow', COUNT = 70;
  const btn = document.getElementById('btn-snow');
  // 이번 시즌 기간: 12월이면 올해 12/1 ~ 내년 2월 말일, 1~2월이면 작년 12/1 ~ 올해 2월 말일
  const now = new Date(), m = now.getMonth() + 1;
  if (m >= 3 && m <= 11) return;
  const y0 = m === 12 ? now.getFullYear() : now.getFullYear() - 1;
  const fmt = (d) => `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
  const period = `${fmt(new Date(y0, 11, 1))} ~ ${fmt(new Date(y0 + 1, 2, 0))}`; // 3월 0일 = 2월 말일(윤년 포함)
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  let layer = null;

  const rnd = (a, b) => a + Math.random() * (b - a);

  function build() {
    layer = document.createElement('div');
    layer.className = 'snow';
    layer.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < COUNT; i++) {
      // 깊이 0(멀리: 작고 느리고 흐림) ~ 1(가까이: 크고 빠름)
      const d = Math.random() ** 1.6;
      const f = document.createElement('i');
      f.style.cssText =
        `--x:${rnd(0, 100).toFixed(1)}vw;--s:${(2.5 + d * 6).toFixed(1)}px;` +
        `--dur:${(48 - d * 18 + rnd(-3, 3)).toFixed(1)}s;--delay:${(-rnd(0, 48)).toFixed(1)}s;` +
        `--sway:${rnd(10, 30).toFixed(0)}px;--sdur:${rnd(6, 11).toFixed(1)}s;` +
        `--o:${(0.5 + d * 0.5).toFixed(2)};--blur:${d > 0.85 ? 1 : d < 0.2 ? 0.6 : 0}px`;
      layer.appendChild(f);
    }
    document.body.appendChild(layer);
  }

  function apply() {
    const on = localStorage.getItem(KEY) !== '0' && !reduce.matches;
    if (on && !layer) build();
    if (!on && layer) { layer.remove(); layer = null; }
    btn.setAttribute('aria-pressed', String(on));
    btn.classList.toggle('on', on);
  }

  btn.hidden = false;
  hoverTips.snow = () => ({ // app.js 의 헤더 툴팁(data-mt)
    title: _t('겨울 눈 내리기'),
    rows: [[_t('활성화 기간'), period]],
    act: btn.classList.contains('on') ? _t('클릭: 눈 끄기') : _t('클릭: 눈 켜기'),
  });
  btn.addEventListener('click', () => {
    try { localStorage.setItem(KEY, btn.getAttribute('aria-pressed') === 'true' ? '0' : '1'); } catch {}
    apply();
  });
  reduce.addEventListener('change', apply);
  apply();
})();
