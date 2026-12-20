/* v265 — one theme resolver, and Telegram's supported iOS fullscreen mode. */
(function () {
  "use strict";
  const key = "zefirki_reader_settings";
  const root = document.documentElement;
  const palettes = {
    cream: ["#f7efe7", "#fffaf3", "#271d17", "#92400e"],
    white: ["#f4f4f4", "#ffffff", "#111111", "#92400e"],
    sepia: ["#ead7bd", "#f4e3c8", "#2b211c", "#92400e"],
    dark: ["#20150f", "#281e18", "#f5e9dd", "#ffc088"]
  };
  let lastHeaderColor = "";
  function telegram() { return window.Telegram?.WebApp; }
  function stored() {
    try { return JSON.parse(localStorage.getItem(key) || "{}") || {}; } catch (_) { return {}; }
  }
  function normalize(settings) {
    const next = Object.assign({}, settings);
    // Previous releases saved cream by default even when the app was dark.
    if (!next.readerTheme || (!next.readerThemeVersion && next.readerTheme === "cream")) next.readerTheme = "auto";
    if (next.readerTheme !== "auto" && !palettes[next.readerTheme]) next.readerTheme = "auto";
    next.readerThemeVersion = 2;
    return next;
  }
  function siteTheme(settings) {
    if (settings.siteTheme === "dark" || settings.siteTheme === "light") return settings.siteTheme;
    const tg = telegram();
    if (tg && (tg.initData || ["ios","android","android_x","tdesktop","macos"].includes(tg.platform)) && ["light","dark"].includes(tg.colorScheme)) return tg.colorScheme;
    return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  function apply(settings) {
    settings = normalize(settings || stored());
    const site = siteTheme(settings);
    const reader = settings.readerTheme === "auto" ? (site === "dark" ? "dark" : "cream") : settings.readerTheme;
    root.dataset.appTheme = site;
    root.dataset.appReaderTheme = reader;
    ["--reader-page-bg","--reader-bg","--reader-text-color","--reader-link-color"].forEach((name, i) => root.style.setProperty(name, palettes[reader][i]));
    if (document.body) {
      document.body.dataset.siteTheme = site;
      document.body.dataset.resolvedTheme = site;
      document.body.dataset.siteThemeChoice = settings.siteTheme || "system";
      document.body.dataset.readerTheme = reader;
      document.body.dataset.readerThemeChoice = settings.readerTheme;
    }
    const tg = telegram();
    try {
      if (tg && typeof tg.setHeaderColor === "function" && tg.isFullscreen) {
        const color = document.body?.classList.contains("page-chapter") ? palettes[reader][0] : (site === "dark" ? "#20150f" : "#f7efe7");
        if (color !== lastHeaderColor) {
          tg.setHeaderColor(color);
          lastHeaderColor = color;
        }
      }
    } catch (_) {}
    return {site, reader};
  }
  function isIOS(tg) {
    return !!tg && (tg.platform === "ios" || /iPhone|iPad|iPod/i.test(navigator.userAgent || ""));
  }
  function isDesktop(tg) {
    return !!tg && ["tdesktop", "macos", "weba", "webk", "web", "unigram"].includes(String(tg.platform).toLowerCase()) && !/android|iphone|ipad|ipod|mobile/i.test(navigator.userAgent || "");
  }
  function desktopOptOut(tg) {
    try { return sessionStorage.getItem("zefirki_fullscreen_exit") === String(tg.initData || "desktop"); } catch (_) { return false; }
  }
  function canFullscreen(tg) {
    return !!tg && typeof tg.requestFullscreen === "function" &&
      (typeof tg.isVersionAtLeast !== "function" || tg.isVersionAtLeast("8.0"));
  }
  // Native iOS safe-area events can arrive after the WebView paints the next
  // chapter. Reserve a safe band immediately, including while fullscreen is
  // pending. The CSS fallback protects clients returning zero inset values.
  let fullscreenPending = isIOS(telegram()) && canFullscreen(telegram());
  let alreadyFullscreen = false;
  let fullscreenUnsupported = false;
  function safeInsets() {
    const tg = telegram();
    const fullscreen = isDesktop(tg) && window.ZEFIRKI_FULLSCREEN ? window.ZEFIRKI_FULLSCREEN.active() : !!tg?.isFullscreen || alreadyFullscreen;
    const reserve = fullscreen || (isIOS(tg) && fullscreenPending);
    root.classList.toggle("tg-app-fullscreen", reserve);
    root.classList.toggle("tg-app-ios-fullscreen", reserve && isIOS(tg));
    if (fullscreen) apply();
    else lastHeaderColor = "";
    ["top","right","bottom","left"].forEach(side => {
      const first = Math.max(0, Number(tg?.safeAreaInset?.[side]) || 0);
      const second = Math.max(0, Number(tg?.contentSafeAreaInset?.[side]) || 0);
      root.style.setProperty("--tg-app-safe-" + side, reserve ? (first + second) + "px" : "0px");
    });
  }
  let attempted = false;
  function initTelegramViewport() {
    const tg = telegram();
    if (!tg || root.dataset.tgViewportReady) return;
    root.dataset.tgViewportReady = "true";
    safeInsets();
    if (typeof tg.onEvent === "function") {
      ["safeAreaChanged","contentSafeAreaChanged","viewportChanged","activated"].forEach(event => tg.onEvent(event, safeInsets));
      tg.onEvent("fullscreenChanged", () => {
        fullscreenPending = false;
        alreadyFullscreen = false;
        safeInsets();
      });
      tg.onEvent("fullscreenFailed", (event) => {
        // Telegram reports ALREADY_FULLSCREEN on some navigations before
        // isFullscreen is populated in the newly loaded JavaScript context.
        alreadyFullscreen = event?.error === "ALREADY_FULLSCREEN";
        fullscreenUnsupported = event?.error === "UNSUPPORTED";
        fullscreenPending = false;
        safeInsets();
      });
      tg.onEvent("themeChanged", () => apply());
    }
    window.addEventListener("resize", safeInsets);
    const viewport = window.visualViewport;
    function visibleViewport() {
      if (!viewport) return;
      root.style.setProperty("--app-visible-height", Math.round(viewport.height) + "px");
      root.style.setProperty("--app-keyboard-bottom", Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) + "px");
    }
    if (viewport) { viewport.addEventListener("resize", visibleViewport); viewport.addEventListener("scroll", visibleViewport); visibleViewport(); }
    window.addEventListener("orientationchange", safeInsets);
    window.addEventListener("pageshow", safeInsets);
    try { if (typeof tg.ready === "function") tg.ready(); } catch (_) {}
    if (!isIOS(tg) && !isDesktop(tg)) return;
    try { if (typeof tg.expand === "function" && !tg.isExpanded) tg.expand(); } catch (_) {}
    if (isDesktop(tg) && window.ZEFIRKI_FULLSCREEN) {
      window.ZEFIRKI_FULLSCREEN.subscribe(safeInsets);
      window.ZEFIRKI_FULLSCREEN.auto();
      safeInsets();
      return;
    }
    if (isDesktop(tg) && desktopOptOut(tg)) return;
    if (!canFullscreen(tg)) { fullscreenPending = false; safeInsets(); return; }
    function request() {
      if (tg.isFullscreen || alreadyFullscreen) { fullscreenPending = false; safeInsets(); return; }
      fullscreenPending = true;
      safeInsets();
      try { tg.requestFullscreen(); } catch (_) { fullscreenPending = false; safeInsets(); }
    }
    if (!attempted) {
      attempted = true;
      request();
      const retry = () => { if (!tg.isFullscreen && !alreadyFullscreen && !fullscreenUnsupported) request(); };
      if (isIOS(tg) && !tg.isFullscreen && !alreadyFullscreen && !fullscreenUnsupported) {
        document.addEventListener("pointerdown", retry, { once: true, passive: true });
      }
    }
  }
  window.ZEFIRKI_APPEARANCE = { normalize, siteTheme, apply, initTelegramViewport, isNativeFullscreen: () => !!telegram()?.isFullscreen || alreadyFullscreen };
  apply();
  safeInsets();
  document.addEventListener("DOMContentLoaded", () => { apply(); initTelegramViewport(); });
  const media = matchMedia("(prefers-color-scheme: dark)");
  if (media.addEventListener) media.addEventListener("change", () => apply());
  else if (media.addListener) media.addListener(() => apply());
  window.addEventListener("storage", (event) => { if (event.key === key) apply(); });
})();
