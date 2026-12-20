/* One native fullscreen controller for launcher and reader. */
(function () {
  'use strict';
  const tg = window.Telegram?.WebApp;
  const platform = String(tg?.platform || '').toLowerCase();
  const embedded = !!tg && (!!tg.initData || (!!platform && platform !== 'unknown'));
  const desktop = embedded && ['tdesktop','macos','weba','webk','web','unigram'].includes(platform) && !/android|iphone|ipad|ipod|mobile/i.test(navigator.userAgent || '');
  const supported = embedded && typeof tg.requestFullscreen === 'function' && typeof tg.exitFullscreen === 'function' && (!tg.isVersionAtLeast || tg.isVersionAtLeast('8.0'));
  const key = 'zefirki_fullscreen_state';
  let saved = null;
  try { saved = JSON.parse(window.sessionStorage.getItem(key)); } catch (_) {}
  let handoff = null;
  try { handoff = new URLSearchParams(window.location.hash.slice(1)).get('zefirkiFullscreen'); } catch (_) {}
  let state = tg?.isFullscreen ? true : saved?.launch === tg?.initData && typeof saved?.active === 'boolean' ? saved.active : handoff === '1' ? true : null;
  let manualExit = saved?.launch === tg?.initData && saved?.manualExit === true;
  let attempted = false, pending = null, timer;
  const listeners = new Set();
  function persist() { try { window.sessionStorage.setItem(key, JSON.stringify({launch:tg?.initData,active:state,manualExit})); } catch (_) {} }
  function notify() { for (const fn of listeners) fn(); }
  function settle(active) { state = active; pending = null; window.clearTimeout(timer); persist(); notify(); }
  function command(enter, manual = false) {
    if (!supported || pending !== null) return;
    if (manual) { manualExit = !enter; persist(); }
    pending = enter;
    timer = window.setTimeout(() => { pending = null; notify(); }, 2500);
    try { if (enter) tg.requestFullscreen(); else tg.exitFullscreen(); }
    catch (error) { pending = null; window.clearTimeout(timer); console.warn('Telegram fullscreen:', error); }
    notify();
  }
  if (embedded && typeof tg.onEvent === 'function') {
    tg.onEvent('fullscreenChanged', () => settle(Boolean(tg.isFullscreen)));
    tg.onEvent('fullscreenFailed', event => {
      if (event?.error === 'ALREADY_FULLSCREEN') settle(true);
      else if (event?.error === 'ALREADY_NOT_FULLSCREEN') settle(false);
      else { pending = null; window.clearTimeout(timer); notify(); }
    });
  }
  window.ZEFIRKI_FULLSCREEN = {
    embedded, desktop, supported,
    active: () => state === null ? Boolean(tg?.isFullscreen) : state,
    confirmed: () => state,
    subscribe(fn) { listeners.add(fn); },
    auto() { if (!desktop || attempted || manualExit) return; attempted = true; if (!this.active()) command(true); },
    toggle() { command(!this.active(), true); }
  };
})();
