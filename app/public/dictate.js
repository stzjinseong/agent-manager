// ---------- 채팅 입력칸 🎤 → Claude Code /voice ----------
// 🎤 (또는 Alt+V · 맥 ⌥V)를 누르면 선택한 워커의 CLI 가 녹음을 시작하고(서버 /api/voice), 다시 누르면 끝내고 바로 전송한다.
// 인식은 CLI(/voice)가 하고 마이크는 이 PC 의 것을 쓴다. 받아 적은 글은 채팅 입력칸을 거치지 않는다
// - 듣는 동안 받아 적는 글을 입력칸 위 띠에 보여 준다(CLI 입력창을 읽어 옴)
// - 듣는 동안 채팅 입력칸은 잠근다 — 쳐 둔 글은 그대로 남고 음성과 섞여 전송되지 않는다
// - 받아 적은 글이 끝 단어(헤더 '전송·개행 키' 메뉴에서 정함)로 끝나면 서버가 끝 단어를 떼고 보낸다(server.js voiceEndWatch)
// - 듣는 동안 Enter 는 🎤 다시 누르기와 같다(끝내고 전송). Esc 는 녹음을 끊고 그때까지 받아 적은 글을 채팅 입력칸에 넣는다 — 작업 중단(Esc)으로 가지 않게 먼저 받는다
// - Space: 빈 채팅 입력칸(또는 포커스 없음)에서 짧게 누르면 켜고 다시 누르면 전송, 길게 누르면 누르는 동안만 녹음하고 떼면 전송
// - 맥: ⌥V 는 입력칸에 '√' 를 넣는 키라 e.code 로 받아 막는다
(() => {
  const ta = chatForm.text, box = ta.closest('.cv-box');
  let rec = null, busy = false, poll = 0, heard = '', locked = false; // rec: 녹음 중인 워커 id · heard: 지금까지 받아 적은 글

  const band = document.createElement('div');
  band.className = 'cv-dict';
  band.hidden = true;
  box.before(band);

  const MIC = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7"/></svg>';
  const tip = () => [
    _t('음성 입력'),
    `${ALT_KEY}+V, Space(${_t('빈 입력칸')}): ${_t('시작, 한 번 더 누르면 전송')}`,
    `${_t('Space 길게')}: ${_t('누르는 동안만 녹음')}`,
    `Esc: ${_t('보내지 않고 입력칸에 남기기')}`,
  ].join('\n');
  const listening = () => rec !== null && rec === selected;
  // mdinput.js 툴바가 그릴 때 부른다(언어 · 서식 보기 전환으로 다시 그려도 자리를 지킨다)
  function btn() {
    const on = listening();
    return `<button type="button" tabindex="-1" class="mf-mic${on ? ' on' : ''}" data-mf="mic" aria-pressed="${on}" title="${esc(tip())}" aria-label="${esc(tip())}">${MIC}</button><span class="mf-sep"></span>`;
  }
  function lock(on) {
    if (on === locked) return;
    locked = on;
    ta.readOnly = on;
    box.classList.toggle('cv-voice-lock', on);
  }
  function paint() {
    const on = listening(), b = box.querySelector('.mf-mic');
    lock(on);
    if (b) { b.classList.toggle('on', on); b.classList.toggle('wait', busy); b.setAttribute('aria-pressed', String(on)); }
    if (!on) { band.hidden = true; band.innerHTML = ''; return; }
    if (!band.firstChild) {
      band.innerHTML = `<span class="dc-dot"></span><span class="dc-t">${esc(_t('듣는 중… 다 말했으면 {mic} 또는 Enter')).replace('{mic}', `<i class="dc-mic" aria-label="${esc(_t('음성 입력'))}">${MIC}</i>`)} <small class="dc-end"></small><small>${esc(_t('Esc 입력칸에 남기기'))}</small><small class="dc-keep">${esc(_t('입력칸 글은 그대로 두고 음성만 보내요'))}</small></span><button type="button" class="cv-act" data-dc="send">${esc(_t('보내기'))}</button><div class="dc-heard"></div>`;
    }
    const h = band.querySelector('.dc-heard');
    if (h.textContent !== heard) { h.textContent = heard; h.scrollTop = h.scrollHeight; }
    h.hidden = !heard;
    band.querySelector('.dc-keep').hidden = !ta.value.trim();
    const ends = state.voice?.endWords || [], end = band.querySelector('.dc-end');
    end.hidden = !ends.length;
    end.textContent = ends.length ? _t('끝에 "{w}" 라고 말하면 전송').replace('{w}', ends[0]) : '';
    band.hidden = false;
  }
  function setRec(id) {
    if (id !== rec) { heard = ''; band.innerHTML = ''; }
    rec = id;
    window.setRecIndicator?.(id !== null);
    clearInterval(poll);
    if (id) poll = setInterval(check, 600); // 받아 적는 글 · 말이 없어 끝남 · CLI 에서 직접 멈춤을 따라간다
    paint();
  }
  const call = (id, action) => fetch('/api/voice', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, action }) })
    .then((r) => r.json()).catch(() => ({ error: 'net' }));
  async function check() {
    if (!rec || busy) return;
    const id = rec, r = await call(id, 'state');
    if (rec !== id || busy) return;
    if (!r.rec) return setRec(null);
    heard = r.text || '';
    paint();
  }

  const ERR = {
    blocked: 'CLI 가 지시를 받을 수 없는 상태예요 — 선택창이 떠 있거나 입력창에 글이 남아 있어요',
    norec: '녹음이 시작되지 않았어요 — 하단 CLI 화면과 마이크 권한을 확인해 주세요',
    gone: '워커가 종료되어 음성 입력을 쓸 수 없어요',
  };
  async function toggle() {
    const id = selected;
    if (busy || !id || (ta.readOnly && !locked)) return; // 전송 중(chatSend)에는 시작하지 않는다
    busy = true; paint();
    const r = await call(id, 'toggle');
    busy = false;
    if (r.error && r.error !== 'busy') toast(_t(ERR[r.error] || '음성 입력을 시작하지 못했어요'), 4000);
    setRec(r.rec ? id : null);
    if (holdStop) { holdStop = false; if (r.rec) toggle(); } // 녹음이 켜지기 전에 Space 를 뗐다
  }
  // keep: 받아 적은 글을 채팅 입력칸 커서 자리에 넣는다(Esc). 채팅 글을 보낼 때는 버린다
  async function cancel(keep = false) {
    if (!rec) return;
    const id = rec;
    setRec(null);
    const r = await call(id, 'cancel');
    if (!keep || !r.text || selected !== id) return;
    const v = ta.value, a = ta.selectionStart ?? v.length, b = ta.selectionEnd ?? a;
    const before = v.slice(0, a), after = v.slice(b);
    const put = (before && !/\s$/.test(before) ? ' ' : '') + r.text + (after && !/^\s/.test(after) ? ' ' : '');
    ta.value = before + put + after;
    ta.focus();
    try { ta.setSelectionRange(before.length + put.length, before.length + put.length); } catch {}
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  }

  band.addEventListener('click', (e) => { if (e.target.closest('[data-dc="send"]')) toggle(); });
  box.addEventListener('mousedown', (e) => { if (e.target.closest('.mf-mic')) e.preventDefault(); }); // 입력칸 커서를 잃지 않게
  box.addEventListener('click', (e) => { if (e.target.closest('.mf-mic')) { e.preventDefault(); toggle(); } });

  const HOLD_MS = 400;
  let press = null, holdStop = false; // press: 지금 누르고 있는 Space { at, stop }
  const spaceTarget = () => { const a = document.activeElement; return !a || a === document.body || (isChatInput(a) && (listening() || !ta.value)); };
  window.addEventListener('keyup', (e) => {
    if (e.code !== 'Space' || !press) return;
    const p = press;
    press = null;
    e.preventDefault();
    if (p.stop || Date.now() - p.at < HOLD_MS) return;
    if (busy) holdStop = true;
    else if (listening()) toggle();
  }, true);
  window.addEventListener('blur', () => { press = null; });

  window.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.isComposing
      && chatOpen && selected && !$('#detail').hidden && spaceTarget()) {
      e.preventDefault(); e.stopImmediatePropagation();
      if (e.repeat || press) return;
      press = { at: Date.now(), stop: listening() };
      holdStop = false;
      toggle();
      return;
    }
    if (listening() && e.key === 'Enter' && !e.isComposing && e.keyCode !== 229 && (isChatInput(document.activeElement) || document.activeElement === document.body)) {
      e.preventDefault(); e.stopImmediatePropagation();
      toggle();
      return;
    }
    if (listening() && e.key === 'Escape' && !e.isComposing) {
      e.preventDefault(); e.stopImmediatePropagation();
      cancel(true);
      return;
    }
    if (e.code !== 'KeyV' || !e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.repeat) return;
    if (!chatOpen || !selected || $('#detail').hidden) return;
    e.preventDefault(); e.stopImmediatePropagation();
    toggle();
  }, true);

  ta.addEventListener('input', paint); // 워커를 바꾸면 입력칸 글이 바뀐다 — 그 워커의 녹음 상태로 다시 그린다
  document.addEventListener('langchange', () => { band.innerHTML = ''; paint(); window.mdInput?.paint?.(); });

  window.dictation = { btn, cancel, paint, follow: (id) => { if (!busy) setRec(id); }, get mode() { return listening() ? 'listen' : 'idle'; } };
  window.mdInput?.paint?.(); // 툴바에 🎤 를 넣는다
})();
