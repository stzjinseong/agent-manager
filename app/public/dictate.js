// ---------- 채팅 입력칸 받아쓰기 (🎤) ----------
// 툴바 🎤 (또는 Alt+V · 맥 ⌥V)를 누르고 말하면 브라우저 음성 인식(Web Speech API)이 받아 적은 글이 입력칸 커서 자리에 실시간으로 들어간다.
// 다시 누르면 멈추고, 'Claude 교정'이 켜져 있으면 받아 적은 부분만 서버(/api/dictate/fix → app/dictate.js, claude -p Sonnet)로 다듬어 바꾼다.
// 바로 보내지 않는다 — 입력칸에 넣어 두기만 하고, '원래 글로'로 교정 전 글로 되돌릴 수 있다.
// - Chrome · Edge · 맥 Safari 에서 된다(Chrome 은 음성을 Google 로 보내 인식, Safari 는 Apple). Firefox 는 API 가 없어 버튼을 숨긴다
// - 마이크는 보안 출처(127.0.0.1 · localhost · https)에서만 열린다 — 다른 기기에서 http 로 접속하면 브라우저가 막는다
// - 듣는 동안 Enter 는 전송이 아니라 '다 말함'이다 — 🎤 다시 누르기와 같이 멈추고 교정한다(보내지 않음). 교정하는 동안의 Enter 도 막는다
// - 듣는 동안 Esc 는 듣기만 멈춘다 — 받아 적은 글은 입력칸에 그대로 두고 교정 · 전송은 하지 않는다. 작업 중단(Esc)으로 가지 않게 먼저 받는다
// - 맥: ⌥V 는 입력칸에 '√' 를 넣는 키라 e.code 로 받아 막는다. OS 받아쓰기(Fn 두 번) · ⌘ 조합과 겹치지 않는다
(() => {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const ta = chatForm.text, box = ta.closest('.cv-box');
  const FIX_KEY = 'am.dictFix';
  let fixOn = true;
  try { fixOn = localStorage.getItem(FIX_KEY) !== '0'; } catch {}

  // 상태: idle → listen(듣는 중) → fixing(교정 중) → fixed(교정함, 되돌리기 가능) → idle
  let mode = 'idle', rec = null, cancelled = false;
  let s0 = null; // 시작 때 입력칸: { before, after, sep, sepA, wid } — sep · sepA: 앞뒤 글과 붙지 않게 넣는 띄움
  let heard = { fin: '', mid: '' }, lastSet = '', fixSeq = 0, undo = null, fixedTimer = 0;
  // 인식 결과 목록(e.results)은 듣기 시작부터 계속 쌓인다. 듣는 중에 입력칸을 고치면 그때까지 들은 말은 버리고 그 뒤에 들은 말만 쓴다:
  // cut.idx 앞 결과는 건너뛰고, cut.idx 결과가 아직 확정 전이었으면 그때까지의 글(cut.pre)을 앞에서 뗀다
  let results = [], cut = { idx: 0, pre: '' }, selfWrite = false;
  let kept = '', cur = '', recT0 = 0; // kept: Chrome 이 인식을 새로 시작하기 전까지 받은 글(새 목록 앞에 붙인다)

  const band = document.createElement('div');
  band.className = 'cv-dict';
  band.hidden = true;
  box.before(band);

  // ---- 교정 형광펜 ----
  // 교정으로 바뀐 낱말만 칠한다(받아쓴 글과 교정 글을 낱말 단위로 비교). 입력칸을 조금이라도 고치면(직접 입력 · 지우기 · 보내기 · 워커 전환) 지운다.
  // 서식 보기(편집기 DOM)는 CSS Custom Highlight API(::highlight), textarea 는 글자를 칠할 수 없어 같은 글을 뒤에 깐 층(.cv-hl)에 <mark> 로 칠한다
  let hl = [];
  const mirror = document.createElement('div');
  mirror.className = 'cv-hl';
  mirror.hidden = true;
  mirror.setAttribute('aria-hidden', 'true');
  ta.before(mirror);
  // 교정 글에서 바뀐 곳 [시작, 끝) — 받아쓴 글과 같은 낱말(최장 공통 부분열)은 빼고, 붙어 있는 바뀐 낱말은 한 덩어리로
  function changedRanges(src, out) {
    const tok = (x) => [...x.matchAll(/\S+/g)].map((m) => ({ w: m[0], a: m.index, b: m.index + m[0].length }));
    const A = tok(src).map((t) => t.w), B = tok(out);
    const n = A.length, m = B.length, L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = A[i] === B[j].w ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    const keep = new Set();
    for (let i = 0, j = 0; i < n && j < m;) { if (A[i] === B[j].w) { keep.add(j); i++; j++; } else if (L[i + 1][j] >= L[i][j + 1]) i++; else j++; }
    const out2 = [];
    B.forEach((t, j) => {
      if (keep.has(j)) return;
      const last = out2.at(-1);
      if (last && last.j === j - 1) { last.b = t.b; last.j = j; } else out2.push({ a: t.a, b: t.b, j });
    });
    return out2.map(({ a, b }) => [a, b]);
  }
  function clearHl() {
    if (!hl.length) return;
    hl = [];
    try { CSS.highlights?.delete('dict-fix'); } catch {}
    mirror.hidden = true; mirror.textContent = '';
    ta.classList.remove('cv-hl-on');
  }
  function showHl() {
    try { CSS.highlights?.delete('dict-fix'); } catch {}
    mirror.hidden = true;
    ta.classList.remove('cv-hl-on'); // 입력칸 바탕을 다시 읽을 수 있게(두 번 칠할 때)
    if (!hl.length) return;
    if (window.richInput?.on) {
      if (!window.CSS?.highlights || !window.Highlight) return; // 지원하지 않는 브라우저는 칠하지 않는다
      const rs = hl.map(([a, b]) => ta._richDomRange?.(a, b)).filter(Boolean);
      if (rs.length) CSS.highlights.set('dict-fix', new Highlight(...rs));
      return;
    }
    // textarea: 같은 글 · 같은 글꼴 · 같은 줄바꿈의 층을 textarea 바로 뒤에 깐다(글자는 투명, 형광펜만 보임)
    const v = ta.value, cs = getComputedStyle(ta);
    let html = '', at = 0;
    for (const [a, b] of hl) { html += esc(v.slice(at, a)) + `<mark>${esc(v.slice(a, b))}</mark>`; at = b; }
    mirror.innerHTML = html + esc(v.slice(at)) + '​';
    for (const k of ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'wordSpacing', 'tabSize', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'textIndent', 'borderRadius']) mirror.style[k] = cs[k];
    // 입력칸에 바탕색이 있는 테마(글래스)는 그 바탕이 뒤의 형광펜을 덮었다 → 칠하는 동안만 바탕을 이 층으로 옮기고 입력칸은 투명하게
    mirror.style.backgroundColor = cs.backgroundColor; mirror.style.backgroundImage = cs.backgroundImage;
    ta.classList.add('cv-hl-on');
    placeMirror();
    mirror.hidden = false;
  }
  function placeMirror() {
    mirror.style.left = `${ta.offsetLeft}px`; mirror.style.top = `${ta.offsetTop}px`;
    mirror.style.width = `${ta.clientWidth}px`; mirror.style.height = `${ta.clientHeight}px`;
    mirror.scrollTop = ta.scrollTop;
  }
  ta.addEventListener('scroll', () => { if (!mirror.hidden) mirror.scrollTop = ta.scrollTop; });
  new ResizeObserver(() => { if (!mirror.hidden) placeMirror(); }).observe(ta);

  const MIC = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7"/></svg>';
  const tip = () => `${_t('음성 입력 — 말하면 입력칸에 적어요 · 다시 누르면 멈춤')} (${ALT_KEY}+V)`;
  // mdinput.js 툴바가 그릴 때 부른다(언어 · 서식 보기 전환으로 다시 그려도 자리를 지킨다)
  function btn() {
    clearHl(); // 툴바를 다시 그림 = 서식 보기 전환 · 언어 — 칠한 자리가 어긋나므로 지운다
    if (!SR) return '';
    return `<button type="button" tabindex="-1" class="mf-mic${mode === 'listen' ? ' on' : ''}" data-mf="mic" aria-pressed="${mode === 'listen'}" title="${esc(tip())}" aria-label="${esc(tip())}">${MIC}</button><span class="mf-sep"></span>`;
  }
  const micBtn = () => box.querySelector('.mf-mic');
  function paintMic() { const b = micBtn(); if (!b) return; b.classList.toggle('on', mode === 'listen'); b.setAttribute('aria-pressed', String(mode === 'listen')); }

  // ---- 입력칸 쓰기 ----
  // 받아 적는 부분만 바꾼다: 시작 때 커서 앞(before) + 띄움 + 받은 글 + 띄움 + 커서 뒤(after)
  function write(spoken) {
    const v = s0.before + (spoken ? s0.sep + spoken + s0.sepA : '') + s0.after;
    selfWrite = true;
    ta.value = v;
    const caret = v.length - s0.after.length - (spoken ? s0.sepA.length : 0);
    try { ta.setSelectionRange(caret, caret); } catch {}
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    selfWrite = false;
    lastSet = ta.value;
  }
  // 받아쓰는 사이 입력칸이 바뀌었나(직접 타이핑 · 보내기 · 다른 워커로 전환) — 바뀌었으면 손대지 않는다
  const touched = () => ta.value !== lastSet || selected !== s0?.wid;
  const join = (a, b) => (a && b ? `${a.trimEnd()} ${b.trimStart()}` : a || b);
  // 앞 목록과 이어지지 않는 새 목록인가. 확정된 결과는 바뀌지 않으므로(크롬 · 표준) 확정이 있었으면 그게 그대로 남았는지로 본다.
  // 확정 없이 듣는 중이던 글만 있었으면 — 고쳐 듣는 중일 수도 있어서 — 새 글이 절반 아래로 줄고 첫 두 글자도 다를 때만 새 목록으로 본다
  function listRestarted(prev, next) {
    if (!prev.length) return false;
    const fins = prev.filter((r) => r.fin);
    if (fins.length) return prev.some((r, j) => r.fin && next[j]?.t !== r.t);
    const a = prev.map((r) => r.t).join('').trim(), b = next.map((r) => r.t).join('').trim();
    return a.length >= 8 && b.length <= a.length / 2 && a.slice(0, 2) !== b.slice(0, 2);
  }
  // 새 목록이 언제 · 어떤 모양으로 오는지 서버 기록(data/dictate-restart.log)에 숫자만 남긴다 — 받아 적은 글은 남기지 않는다
  function logRestart(prev, next, idx) {
    const body = { sec: Math.round((Date.now() - recT0) / 1000), prevLen: prev.length, prevFin: prev.filter((r) => r.fin).length, nextLen: next.length, nextFin: next.filter((r) => r.fin).length, resultIndex: idx ?? null, lang: LANG, ua: navigator.userAgent.slice(0, 160) };
    fetch('/api/dictate/log', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => {});
  }
  // 커서 자리를 기준으로 받아 적을 자리(앞 · 뒤 글)를 잡는다
  function anchor() {
    const v = ta.value, a = ta.selectionStart ?? v.length, b = ta.selectionEnd ?? a;
    const before = v.slice(0, a), after = v.slice(b);
    s0 = { before, after, sep: before && !/\s$/.test(before) ? ' ' : '', sepA: after && !/^\s/.test(after) ? ' ' : '', wid: selected };
    lastSet = v;
  }
  // 듣는 중에 직접 고쳤다(다 지움 · 타이핑) — 듣기는 계속하고, 고친 글의 커서 자리에서 그 뒤에 하는 말부터 이어 적는다
  function rebase() {
    anchor();
    const i = results.findIndex((r) => !r.fin);
    cut = i < 0 ? { idx: results.length, pre: '' } : { idx: i, pre: results[i].t };
    heard = { fin: '', mid: '' };
    kept = cur = ''; // 그때까지 글은 이제 입력칸 앞 글(s0.before)에 들어 있다
  }

  // ---- 안내 띠 ----
  function paintBand() {
    if (mode === 'idle') { band.hidden = true; band.innerHTML = ''; return; }
    const chk = `<label class="dc-fix" title="${esc(_t('말을 마치면 Claude(Sonnet)가 맞춤법 · 띄어쓰기 · 군더더기 말 · 개발 용어를 다듬어요. 워커 세션과 따로 돌고, 구독 사용량을 아주 조금 써요'))}"><input type="checkbox" data-dc="fix"${fixOn ? ' checked' : ''}><span>${esc(_t('Claude 교정'))}</span></label>`;
    let html = '';
    if (mode === 'listen') html = `<span class="dc-dot"></span><span class="dc-t">${esc(_t('듣는 중… 다 말했으면 {mic} 또는 Enter')).replace('{mic}', `<i class="dc-mic" aria-label="${esc(_t('음성 입력'))}">${MIC}</i>`)} <small>${esc(_t('Esc 교정 없이 멈춤'))}</small></span>${chk}<button type="button" class="cv-act" data-dc="stop">${esc(_t('멈춤'))}</button>`;
    else if (mode === 'fixing') html = `<span class="dc-spin"></span><span class="dc-t">${esc(_t('Claude 가 다듬는 중…'))}</span><button type="button" class="cv-act" data-dc="skip">${esc(_t('교정 건너뛰기'))}</button>`;
    else if (mode === 'fixed') html = `<span class="dc-ok">✓</span><span class="dc-t">${esc(_t('받아쓴 글을 다듬었어요'))}</span><button type="button" class="cv-act" data-dc="undo">${esc(_t('원래 글로'))}</button>`;
    band.innerHTML = html;
    band.hidden = false;
  }
  function setMode(m) { mode = m; clearTimeout(fixedTimer); paintMic(); paintBand(); }

  // ---- 듣기 ----
  function start() {
    if (!SR) return;
    if (!window.isSecureContext) return toast(_t('마이크는 이 PC 에서 127.0.0.1 로 열었을 때만 쓸 수 있어요'), 4000);
    const w = state.workers.find((x) => x.id === selected);
    if (!w || ta.readOnly) return;
    endFixed();
    clearHl();
    anchor();
    heard = { fin: '', mid: '' };
    results = []; cut = { idx: 0, pre: '' }; kept = cur = ''; recT0 = Date.now();
    cancelled = false;
    rec = new SR();
    rec.lang = LANG === 'en' ? 'en-US' : 'ko-KR';
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (e) => {
      if (selected !== s0.wid) { stopRec(true); return; } // 다른 워커로 바꿈 — 그 워커 입력칸에 적지 않는다
      if (ta.value !== lastSet) rebase(); // input 이벤트 없이 바뀐 경우까지
      const next = [...e.results].map((r) => ({ t: r[0].transcript, fin: r.isFinal }));
      // Chrome 은 듣는 중에도 가끔 인식을 속으로 새로 시작해 앞 결과가 빠진 새 목록을 보낸다. 목록이 계속 쌓인다고 보고 통째로 다시 쓰던 때는
      // 그 전에 입력이 멈춘 듯 보이다가, 이어서 말하면 받아 적은 글이 다 지워지고 새 말부터 다시 적혔다 → 알아채면 그때까지 글을 kept 에 두고 뒤에 잇는다
      if (listRestarted(results, next)) {
        kept = join(kept, cur.trim());
        logRestart(results, next, e.resultIndex);
        cut = { idx: 0, pre: '' };
      }
      results = next;
      let fin = '', mid = '';
      results.forEach((r, i) => {
        if (i < cut.idx) return;
        const t = i === cut.idx && cut.pre && r.t.startsWith(cut.pre) ? r.t.slice(cut.pre.length) : r.t;
        r.fin ? (fin += t) : (mid += t);
      });
      cur = fin + mid; // 지금 목록에서 받은 글(새 목록이 오면 kept 로 넘긴다)
      heard = { fin: kept ? `${join(kept, fin)} ` : fin, mid }; // 띄움이 겹치면 아래에서 하나로
      write((heard.fin + mid).replace(/\s+/g, ' ').trim());
    };
    rec.onerror = (e) => {
      if (e.error === 'aborted') return;
      const msg = { 'not-allowed': '마이크 권한이 막혀 있어요 — 주소창 왼쪽 자물쇠에서 마이크를 허용해 주세요', 'service-not-allowed': '마이크 권한이 막혀 있어요 — 주소창 왼쪽 자물쇠에서 마이크를 허용해 주세요',
        'no-speech': '말소리가 들리지 않았어요', 'audio-capture': '마이크를 찾지 못했어요', network: '음성 인식 서버에 연결하지 못했어요' }[e.error];
      if (msg) toast(_t(msg), 4000);
    };
    rec.onend = () => finish();
    try { rec.start(); } catch { rec = null; return; }
    setMode('listen');
    warmUp();
  }
  // 말하는 동안 서버가 교정용 CLI 를 미리 켜 둔다 — 말을 마친 뒤 기다리는 시간이 약 1초 준다
  let warmed = false;
  function warmUp() {
    if (!fixOn) return;
    warmed = true;
    fetch('/api/dictate/warm', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ lang: LANG }) }).catch(() => {});
  }
  // 교정 없이 끝났다 — 미리 켠 CLI 를 서버가 바로 끄게(기다리면 1분 뒤 저절로 꺼진다)
  function coolDown() {
    if (!warmed) return;
    warmed = false;
    fetch('/api/dictate/cool', { method: 'POST' }).catch(() => {});
  }
  function stopRec(abort) {
    if (!rec) return;
    if (abort) cancelled = true;
    const r = rec;
    try { abort ? r.abort() : r.stop(); } catch {}
    // 멈춘 뒤 브라우저가 마지막 조각을 확정해 끝을 알리기까지 1초 넘게 걸릴 때가 있다 — 0.7초만 기다리고 지금 보이는 글로 마친다
    if (!abort) setTimeout(() => { if (rec === r) { r.onresult = r.onend = r.onerror = null; try { r.abort(); } catch {} finish(); } }, 700);
  }
  // 인식이 끝남(멈춤 · 침묵으로 끝남 · 취소 · 오류)
  function finish() {
    rec = null;
    if (mode !== 'listen') { coolDown(); return; } // Esc · 워커 바꿈 · 취소로 이미 멈춤
    if (!cancelled && selected === s0.wid && ta.value !== lastSet) rebase(); // 멈추기 직전에 고쳤으면 그 뒤에 들은 말만
    const spoken = (heard.fin + heard.mid).replace(/\s+/g, ' ').trim();
    if (cancelled || !spoken || touched()) { coolDown(); setMode('idle'); return; }
    write(spoken); // 끝까지 확정 안 된 마지막 조각도 그대로 둔다
    if (!fixOn) { coolDown(); setMode('idle'); return; }
    warmed = false; // 미리 켠 CLI 는 이 교정이 쓰고 끈다
    fix(spoken);
  }

  // ---- 교정 ----
  async function fix(spoken) {
    const seq = ++fixSeq, snap = { ...s0 };
    setMode('fixing');
    ta.readOnly = true; // 다듬는 몇 초 동안 입력칸을 잠가 고친 글이 타이핑을 덮지 않게
    let r = null;
    try {
      const res = await fetch('/api/dictate/fix', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: spoken, id: snap.wid, lang: LANG }) });
      r = await res.json().catch(() => null);
    } catch {}
    if (seq !== fixSeq) return; // 건너뛰었거나 새로 받아쓰기 시작
    ta.readOnly = false;
    if (!r?.text || selected !== snap.wid || ta.value !== lastSet) {
      if (!r?.text && mode === 'fixing') toast(_t('교정하지 못해 받아쓴 글 그대로 두었어요'), 3000);
      setMode('idle');
      return;
    }
    if (r.text === spoken) { setMode('idle'); return; }
    undo = { spoken, snap };
    s0 = snap;
    write(r.text);
    const base = snap.before.length + snap.sep.length;
    hl = changedRanges(spoken, r.text).map(([a, b]) => [base + a, base + b]);
    ta.focus();
    requestAnimationFrame(showHl);
    setMode('fixed');
    fixedTimer = setTimeout(() => endFixed(), 12000);
  }
  function endFixed() { if (mode === 'fixed' || mode === 'fixing') { fixSeq++; ta.readOnly = false; undo = null; setMode('idle'); } }

  band.addEventListener('click', (e) => {
    const a = e.target.closest('[data-dc]')?.dataset.dc;
    if (a === 'stop') stopRec(false);
    else if (a === 'skip') endFixed();
    else if (a === 'undo' && undo) {
      clearHl();
      if (ta.value === lastSet && selected === undo.snap.wid) { s0 = undo.snap; write(undo.spoken); ta.focus(); }
      endFixed();
    }
  });
  band.addEventListener('change', (e) => {
    if (e.target.dataset.dc !== 'fix') return;
    fixOn = e.target.checked;
    if (fixOn && mode === 'listen') warmUp();
    try { localStorage.setItem(FIX_KEY, fixOn ? '1' : '0'); } catch {}
  });
  // 교정한 뒤 글을 고치기 시작하면 '원래 글로'는 의미가 없다 — 띠를 닫는다
  ta.addEventListener('input', () => {
    if (selfWrite) return;
    clearHl(); // 조금이라도 고치면 형광펜은 사라진다
    if (mode === 'listen' && selected !== s0?.wid) { stopRec(true); setMode('idle'); return; } // 다른 워커로 바꿈 — 받아쓰기 끝
    if (mode === 'listen' && ta.value !== lastSet && selected === s0?.wid) rebase(); // 듣는 중 직접 고침 — 끄지 않고 이어 적기
    else if (mode === 'fixed' && ta.value !== lastSet) endFixed();
  });

  function toggle() { if (mode === 'listen') stopRec(false); else start(); }
  box.addEventListener('mousedown', (e) => { if (e.target.closest('.mf-mic')) e.preventDefault(); }); // 입력칸 커서를 잃지 않게
  box.addEventListener('click', (e) => { if (e.target.closest('.mf-mic')) { e.preventDefault(); toggle(); } });

  // Alt+V (맥 ⌥V) — 채팅 보기에서. Esc — 듣는 중이면 듣기만 멈춘다(받아 적은 글은 남기고 교정 · 전송 없음). 작업 중단 Esc 보다 먼저 받는다
  window.addEventListener('keydown', (e) => {
    // Enter — 듣는 중이면 멈추고 교정(보내지 않음), 교정 중이면 무시(다듬기 전 글이 나가지 않게). 입력칸 밖 Enter 는 건드리지 않는다
    if ((mode === 'listen' || mode === 'fixing') && e.key === 'Enter' && !e.isComposing && e.keyCode !== 229 && (isChatInput(document.activeElement) || document.activeElement === document.body)) {
      e.preventDefault(); e.stopImmediatePropagation();
      if (mode === 'listen') stopRec(false);
      return;
    }
    if (mode === 'listen' && e.key === 'Escape' && !e.isComposing) {
      e.preventDefault(); e.stopImmediatePropagation();
      stopRec(true); // 입력칸은 그대로 — 지금까지 받아 적은 글(아직 확정 안 된 마지막 조각 포함)이 남는다
      setMode('idle');
      return;
    }
    if (!SR || e.code !== 'KeyV' || !e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.repeat) return;
    if (!chatOpen || !selected || $('#detail').hidden) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (mode !== 'listen') ta.focus();
    toggle();
  }, true);

  // 보내기 · 워커 전환 때 부른다 — 듣기를 끊고 교정 결과는 버린다(입력칸 글은 그대로)
  // 받아쓰는 중에 보냄(바로 전송 · Backlog) 등 — 듣기를 끊고, 미리 켠 교정 CLI 도 브라우저의 끝 알림을 기다리지 않고 바로 끈다
  function cancel() { if (rec) stopRec(true); coolDown(); if (mode !== 'idle') { fixSeq++; ta.readOnly = false; undo = null; setMode('idle'); } }
  document.addEventListener('langchange', () => { paintBand(); window.mdInput?.paint?.(); });

  window.dictation = { btn, cancel, get mode() { return mode; } };
  window.mdInput?.paint?.(); // 툴바에 🎤 를 넣는다
})();
