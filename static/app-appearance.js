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
  function safeInsets() {
    const tg = telegram();
    const fullscreen = !!tg?.isFullscreen;
    root.classList.toggle("tg-app-fullscreen", fullscreen);
    if (fullscreen) apply();
    else lastHeaderColor = "";
    ["top","right","bottom","left"].forEach(side => {
      const first = Number(tg?.safeAreaInset?.[side]) || 0;
      const second = Number(tg?.contentSafeAreaInset?.[side]) || 0;
      root.style.setProperty("--tg-app-safe-" + side, fullscreen ? Math.max(0, first + second) + "px" : "0px");
    });
  }
  let attempted = false;
  function initTelegramViewport() {
    const tg = telegram();
    if (!tg || root.dataset.tgViewportReady) return;
    root.dataset.tgViewportReady = "true";
    try { if (typeof tg.ready === "function") tg.ready(); } catch (_) {}
    safeInsets();
    if (typeof tg.onEvent === "function") {
      ["safeAreaChanged","contentSafeAreaChanged","fullscreenChanged","fullscreenFailed","viewportChanged"].forEach(event => tg.onEvent(event, safeInsets));
      tg.onEvent("themeChanged", () => apply());
    }
    if (tg.platform !== "ios" && !/iPhone|iPad|iPod/i.test(navigator.userAgent || "")) return;
    try { if (typeof tg.expand === "function" && !tg.isExpanded) tg.expand(); } catch (_) {}
    if (typeof tg.requestFullscreen !== "function" || (typeof tg.isVersionAtLeast === "function" && !tg.isVersionAtLeast("8.0"))) return;
    function request() {
      if (tg.isFullscreen) { safeInsets(); return; }
      try { tg.requestFullscreen(); } catch (_) {}
    }
    if (!attempted) {
      attempted = true;
      request();
      // One user-gesture retry for clients requiring interaction; never loops.
      const retry = () => { if (!tg.isFullscreen) request(); };
      if (!tg.isFullscreen) {
        document.addEventListener("pointerdown", retry, { once: true, passive: true });
        if (typeof tg.onEvent === "function") tg.onEvent("fullscreenChanged", () => {
          if (tg.isFullscreen) document.removeEventListener("pointerdown", retry);
        });
      }
    }
  }
  window.ZEFIRKI_APPEARANCE = { normalize, siteTheme, apply, initTelegramViewport };
  apply();
  document.addEventListener("DOMContentLoaded", () => { apply(); initTelegramViewport(); });
  const media = matchMedia("(prefers-color-scheme: dark)");
  if (media.addEventListener) media.addEventListener("change", () => apply());
  else if (media.addListener) media.addListener(() => apply());
  window.addEventListener("storage", (event) => { if (event.key === key) apply(); });
})();
