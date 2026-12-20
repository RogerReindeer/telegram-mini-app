(function () {
  (function routeSharedChapter() {
    try {
      const tg=window.Telegram?.WebApp;
      const query=new URLSearchParams(location.search);
      const hash=new URLSearchParams(location.hash.slice(1));
      const raw=tg?.initDataUnsafe?.start_param || query.get("tgWebAppStartParam") || query.get("startapp") || hash.get("tgWebAppStartParam") || new URLSearchParams(hash.get("tgWebAppData")||"").get("start_param") || "";
      const match=/^chapter_([0-9]+-[0-9]+(?:-[0-9]+)?)$/.exec(raw);
      if (!match) return;
      const auth=tg?.initDataUnsafe?.auth_date || new URLSearchParams(tg?.initData || hash.get("tgWebAppData") || "").get("auth_date") || "";
      const marker="zb_chapter_launch:"+raw+":"+auth;
      const pending=location.pathname==="/" || location.pathname==="/library";
      // A server-confirmed missing chapter may redirect to the library before
      // its original page ever ran JS. Consume the launch rather than loop.
      if (query.get("notice")==="chapter-not-found") { sessionStorage.setItem(marker,"1"); return; }
      if (!pending) { sessionStorage.setItem(marker,"1"); return; }
      if (!sessionStorage.getItem(marker)) {
        sessionStorage.setItem(marker,"1");
        location.replace("/chapter/"+match[1]+"?shared=1"+location.hash);
      }
    } catch (_) {}
  })();

  const STORAGE_KEYS = {
    settings: "zefirki_reader_settings",
    readingHistory: "zefirki_reading_history",
    chapterPositions: "zefirki_chapter_positions",
    novelMeta: "zefirki_novel_meta",
    readChapters: "zefirki_read_chapters",
    spoilerConfirmed: "zefirki_spoiler_confirmed",
    libraryFilter: "zefirki_library_filter",
    hiddenNovels: "zefirki_hidden_novels",
    favoriteNovels: "zefirki_favorite_novels",
    completedNovels: "zefirki_completed_novels",
    syncQueue: "zefirki_sync_queue",
    syncStatus: "zefirki_sync_status",
    chapterCache: "zefirki_chapter_cache",
    readerControlsHidden: "zefirki_reader_controls_hidden",
    globalSettingsOpenTab: "zefirki_global_settings_tab",
  };

  const userKeys = new Set([STORAGE_KEYS.readingHistory, STORAGE_KEYS.chapterPositions, STORAGE_KEYS.novelMeta, STORAGE_KEYS.readChapters,
    STORAGE_KEYS.hiddenNovels, STORAGE_KEYS.favoriteNovels, STORAGE_KEYS.completedNovels,
    STORAGE_KEYS.syncQueue, STORAGE_KEYS.syncStatus, STORAGE_KEYS.chapterCache]);
  window.ZEFIRKI_USER_STORAGE_KEY = function (key) {
    if (!userKeys.has(key)) return key;
    const viewer = window.ZEFIRKI_VIEWER || {};
    return key + ":" + (viewer.authenticated && viewer.user_id ? String(viewer.user_id) : "anonymous");
  };

  const DEFAULT_SETTINGS = {
    siteTheme: "system",
    readerTheme: "auto",
    readerWidth: "comfort",
    fontSize: "16",
    lineHeight: "1.6",
    paragraphSpacing: "16",
    textAlign: "left",
    hideFoxes: false,
    accentColor: "#ff6a00",
    appSize: "normal",
    readerPanelTab: "reader",
  };

  const DEFAULT_FILTER = { query: "", chips: [] };
  const LIBRARY_FILTER_GROUPS = {
    favorite: "collection",
    hidden: "collection",
    reading: "reading",
    new: "reading",
    start: "reading",
    waiting: "reading",
    finished: "reading",
    subscription: "reading",
    in_progress: "project",
    completed: "project",
    paused: "project",
    free: "access",
    subscription_access: "access",
    "Слэш": "format",
    "Гет": "format",
    "Джен": "format",
  };

  document.addEventListener("DOMContentLoaded", async function () {
    initTelegram();
    initStartupRecovery();
    initMissingChapterNotice();
    initReliableWheelScrolling();
    const gate = document.querySelector("[data-app-access-gate]");
    if (gate) {
      try { applySettings(); } catch (error) { console.error("Не удалось применить тему", error); }
      try { initAccessActions(); } catch (error) { console.error("Не удалось включить проверку доступа", error); }
      initGateAccess();
      return;
    }

    // Existing server-authorized page is interactive immediately.
    startBackgroundAuth();
    stateHydrating = true;
    window.ZEFIRKI_STATE_HYDRATED = false;
    const chapterPage = document.querySelector("[data-chapter-page]");
    if (chapterPage && chapterPage.dataset.isLocked !== "true") {
      const noteInteraction = () => { window.ZEFIRKI_READER_INTERACTED = true; };
      ["wheel", "touchmove", "pointerdown"].forEach(event => window.addEventListener(event, noteInteraction, { passive: true }));
      window.addEventListener("keydown", event => {
        if (["ArrowUp","ArrowDown","PageUp","PageDown","Home","End"," "].includes(event.key)) noteInteraction();
      });
    }
    const hydration = chapterPage
      ? (chapterPage.dataset.isLocked === "true" ? Promise.resolve() : loadChapterPosition(chapterPage))
      : loadServerUserState();

    // Каждый модуль запускается независимо: ошибка в библиотеке не должна
    // скрывать оглавление, главы или настройки на других экранах.
    const initializers = [
      initSettings,
      initAppFullscreenButton,
      initLibrary,
      initNovelPageMeta,
      initChapterContentCache,
      initChapterScrollProgress,


      initChapterRetry,
      initNovelReadButton,
      initNovelReadingProgress,
      initReadChapterMarks,
      initCollapsibleDescription,
      initPaidChapterReveal,
      initChapterSortToggle,
      initChapterJumpButtons,
      initSpoilerReveal,
      initAccessActions,
      initSyncQueue,
    ];

    initializers.forEach(function (initializer) {
      try {
        initializer();
      } catch (error) {
        console.error(`Не удалось запустить ${initializer.name}`, error);
      }
    });
    hydration.finally(function () {
      stateHydrating = false;
      flushSyncQueue();
      // Only bind progress after the server/local merge; do not overwrite a saved position on page open.
      try { initChapterProgress(); } catch (error) { console.error(error); }
      renderLibraryCards();
      initNovelReadButton();
      initNovelReadingProgress();
      initReadChapterMarks();
      requestAnimationFrame(() => {
        window.ZEFIRKI_STATE_HYDRATED = true;
        document.dispatchEvent(new CustomEvent("zefirki:state-hydrated"));
      });
    });
  });

  function initTelegram() {
    try {
      if (window.Telegram && window.Telegram.WebApp) {
        window.Telegram.WebApp.ready();
        window.ZEFIRKI_APPEARANCE?.initTelegramViewport();
      }
    } catch (error) {
      console.log("Telegram WebApp init skipped:", error);
    }
  }

  function initStartupRecovery() {
    const productionHost = "telegram-mini-app-fwq0.onrender.com";
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.delete("__reader_boot")) {
        window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
      }
    } catch (error) {}

    if (window.location.hostname !== productionHost) return;
    if (!("serviceWorker" in navigator) || window.location.protocol !== "https:") return;
    navigator.serviceWorker.register("/startup-sw.js", {
      scope: "/",
      updateViaCache: "none",
    }).catch(function (error) {
      console.debug("Startup recovery worker unavailable", error);
    });
  }

  function initMissingChapterNotice() {
    const toast = document.querySelector("[data-chapter-missing-notice]");
    if (!toast) return;
    // Keep the original URL (including Telegram init data) otherwise intact.
    // The notice is a one-time display, not a persistent part of the TOC URL.
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.get("notice") === "chapter-not-found") {
        url.searchParams.delete("notice");
        window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
      }
    } catch (_) {}
    // CSS provides the fade even if a later initializer fails. Also remove
    // the live region after the animation so it cannot recur on bfcache return.
    const dismiss = () => toast.remove();
    toast.addEventListener("animationend", dismiss, { once: true });
    window.setTimeout(dismiss, 3200);
    window.addEventListener("pagehide", dismiss, { once: true });
  }

  // Telegram Desktop can leave the document with a non-scrolling body after
  // overlays or horizontal/vertical reader gestures. Native touch scrolling
  // still works in that state, but mouse-wheel events no longer move the page.
  // Keep the browser's native wheel behaviour and only provide a fallback when
  // the selected scroll container did not move by the next animation frame.
  function initReliableWheelScrolling() {
    const root = document.documentElement;
    if (!root || root.dataset.wheelScrollReady === "true") return;
    root.dataset.wheelScrollReady = "true";

    let pending = null;
    let frame = 0;

    function isScrollLocked() {
      return document.body.classList.contains("reader-transaction-open")
        || document.body.classList.contains("zb-settings-open")
        || document.body.classList.contains("reader-quick-settings-open")
        || document.body.classList.contains("library-filter-open");
    }

    function syncRootScrollLock() {
      root.classList.toggle("reader-scroll-locked", isScrollLocked());
    }

    syncRootScrollLock();
    new MutationObserver(syncRootScrollLock).observe(document.body, {
      attributes: true,
      attributeFilter: ["class"],
    });

    function canScroll(element, delta) {
      if (!element || element.scrollHeight <= element.clientHeight + 1) return false;
      if (delta < 0) return element.scrollTop > 0;
      return element.scrollTop + element.clientHeight < element.scrollHeight - 1;
    }

    function nearestScrollable(start, delta) {
      let element = start instanceof Element ? start : null;
      while (element && element !== document.body && element !== root) {
        const style = window.getComputedStyle(element);
        if (/^(auto|scroll|overlay)$/.test(style.overflowY) && canScroll(element, delta)) {
          return element;
        }
        element = element.parentElement;
      }

      if (isScrollLocked()) return null;
      const scrollingElement = document.scrollingElement || root;
      return canScroll(scrollingElement, delta) ? scrollingElement : null;
    }

    function normalizeWheelDelta(event) {
      let delta = Number(event.deltaY || 0);
      if (event.deltaMode === 1) delta *= 18;
      else if (event.deltaMode === 2) delta *= Math.max(1, window.innerHeight * 0.9);
      return delta;
    }

    document.addEventListener("wheel", function (event) {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey) return;
      if (Math.abs(event.deltaY) < Math.abs(event.deltaX)) return;

      const delta = normalizeWheelDelta(event);
      if (!delta) return;
      const target = nearestScrollable(event.target, delta);
      if (!target) return;

      if (pending && pending.target === target) {
        pending.delta += delta;
      } else {
        pending = { target: target, delta: delta, before: target.scrollTop };
      }

      if (frame) return;
      frame = window.requestAnimationFrame(function () {
        frame = 0;
        const current = pending;
        pending = null;
        if (!current || current.target.scrollTop !== current.before) return;
        if (!canScroll(current.target, current.delta)) return;
        current.target.scrollBy({ top: current.delta, left: 0, behavior: "auto" });
      });
    }, { passive: true });
  }

  function getTelegramWebApp() {
    return window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;
  }

  function getTelegramInitData() {
    const telegram = getTelegramWebApp();

    if (telegram && telegram.initData) {
      try {
        sessionStorage.setItem("zefirki_telegram_init_data", telegram.initData);
      } catch (error) {
        console.debug("Telegram initData cache unavailable", error);
      }
      return telegram.initData;
    }

    const candidates = [];
    try {
      candidates.push(new URLSearchParams(window.location.search).get("tgWebAppData"));
    } catch (error) {
      console.debug("Telegram query params unavailable", error);
    }

    try {
      const hash = window.location.hash.replace(/^#/, "");
      candidates.push(new URLSearchParams(hash).get("tgWebAppData"));
    } catch (error) {
      console.debug("Telegram hash params unavailable", error);
    }

    try {
      candidates.push(
        window.Telegram &&
        window.Telegram.WebView &&
        window.Telegram.WebView.initParams
          ? window.Telegram.WebView.initParams.tgWebAppData
          : ""
      );
    } catch (error) {
      console.debug("Telegram WebView params unavailable", error);
    }

    try {
      candidates.push(sessionStorage.getItem("zefirki_telegram_init_data"));
    } catch (error) {
      console.debug("Telegram initData cache unavailable", error);
    }

    const initData = candidates.find(function (value) {
      return typeof value === "string" && value.trim().length > 0;
    }) || "";

    if (initData) {
      try {
        sessionStorage.setItem("zefirki_telegram_init_data", initData);
      } catch (error) {
        console.debug("Telegram initData cache unavailable", error);
      }
    }

    return initData;
  }

  function simpleHash(value) {
    let hash = 0;
    const text = String(value || "");
    for (let index = 0; index < text.length; index += 1) {
      hash = ((hash << 5) - hash + text.charCodeAt(index)) | 0;
    }
    return Math.abs(hash).toString(36);
  }

  async function postTelegramAuth(initData) {
    return apiRequest("/api/auth/telegram", {
      method: "POST", body: JSON.stringify({ init_data: initData }), timeoutMs: 18000
    });
  }

  let authInFlight = false;
  function startBackgroundAuth() {
    const refresh = () => { if (!document.hidden) initTelegramAuth(); };
    window.setTimeout(refresh, 0);
    window.setInterval(refresh, 60000);
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", refresh);
  }

  async function initTelegramAuth() {
    const initData = getTelegramInitData();
    const viewer = window.ZEFIRKI_VIEWER || {};
    if (!initData || authInFlight || viewer.admin_preview) return false;

    const currentRole = String(viewer.role || "guest").toLowerCase();
    const currentAppAccess = Boolean(viewer.app_access);
    const currentAuthVersion = Number(viewer.auth_version || 0);
    const refreshKey = `zefirki_auth_refresh_${simpleHash(initData)}`;
    let lastRefresh = 0;
    try {
      lastRefresh = Number(sessionStorage.getItem(refreshKey) || 0);
    } catch (error) {
      console.debug("Telegram auth refresh cache unavailable", error);
    }

    const refreshInterval = currentAppAccess ? 2 * 60 * 1000 : 60 * 1000;
    const needsRefresh = !viewer.authenticated || currentAuthVersion < 5 || Date.now() - lastRefresh >= refreshInterval;
    if (!needsRefresh) return false;

    authInFlight = true;
    try {
      const data = await postTelegramAuth(initData);
      if (!data.viewer || data.viewer.authenticated !== true || !data.viewer.user_id || typeof data.viewer.app_access !== "boolean") throw new Error("Некорректный ответ проверки доступа");
      try {
        sessionStorage.setItem(refreshKey, String(Date.now()));
      } catch (error) {
        console.debug("Telegram auth refresh cache unavailable", error);
      }

      const refreshedRole = String((data.viewer || {}).role || "guest").toLowerCase();
      const refreshedAppAccess = Boolean((data.viewer || {}).app_access);
      const refreshedAuthVersion = Number((data.viewer || {}).auth_version || 0);
      const roleChanged = refreshedRole !== currentRole;
      const appAccessChanged = refreshedAppAccess !== currentAppAccess;
      const authVersionChanged = refreshedAuthVersion !== currentAuthVersion;
      if (!viewer.authenticated || roleChanged || appAccessChanged || authVersionChanged || String(viewer.user_id) !== String((data.viewer || {}).user_id)) {
        window.location.reload();
        return true;
      }
      window.ZEFIRKI_VIEWER = { ...viewer, ...(data.viewer || {}) };
      return false;
    } catch (error) {
      console.warn("Фоновая проверка доступа временно недоступна", error);
      return false;
    } finally {
      authInFlight = false;
    }
  }

  // The access gate contains no protected content. Its only initial view is
  // the same neutral spinner as the static launcher. Only a verified refusal
  // may reveal the subscription card; a failed check is not a refusal.
  let gateState = "loading";
  let gateCheckInFlight = false;
  function setGateView(state, message = "") {
    gateState = state;
    document.querySelectorAll("[data-gate-view]").forEach(view => {
      view.hidden = view.dataset.gateView !== state;
    });
    const error = document.querySelector("[data-gate-error]");
    if (error && message) error.textContent = message;
  }

  const gateDelay = ms => new Promise(resolve => window.setTimeout(resolve, ms));

  async function checkGateAccess({ quiet = false } = {}) {
    if (gateCheckInFlight) return;
    gateCheckInFlight = true;
    if (!quiet) setGateView("loading");
    try {
      let initData = getTelegramInitData();
      // Some Telegram clients expose launch data shortly after DOMContentLoaded.
      for (let attempt = 0; !initData && attempt < 6; attempt++) {
        await gateDelay(250);
        initData = getTelegramInitData();
      }
      if (!initData) {
        if (!quiet || gateState !== "denied") setGateView("error", "Откройте читалку через кнопку Mini App в Telegram и попробуйте ещё раз.");
        return;
      }

      const result = await postTelegramAuth(initData);
      const viewer = result && result.viewer;
      if (!viewer || viewer.authenticated !== true || !viewer.user_id || typeof viewer.app_access !== "boolean") {
        throw new Error("Некорректный ответ проверки доступа");
      }
      window.ZEFIRKI_VIEWER = viewer;
      // Do not reload on a denial: the current page can display the confirmed result.
      if (viewer.app_access) {
        setGateView("loading");
        try { sessionStorage.setItem(`zefirki_auth_refresh_${simpleHash(initData)}`, String(Date.now())); } catch (_) {}
        window.location.reload();
        return;
      }
      setGateView("denied");
    } catch (error) {
      console.warn("Фоновая проверка доступа временно недоступна", error);
      if (!quiet || gateState !== "denied") {
        setGateView("error", error && (error.status === 401 || error.status === 403)
          ? "Закройте читалку и откройте её заново через Telegram."
          : "Не удалось связаться с сервером. Попробуйте ещё раз.");
      }
    } finally {
      gateCheckInFlight = false;
    }
  }

  function initGateAccess() {
    // Match Telegram/launcher when the reader has no explicit theme override.
    try {
      const preference = getSettings().siteTheme;
      const telegram = getTelegramWebApp();
      if ((!preference || preference === "system") && telegram && ["dark", "light"].includes(telegram.colorScheme)) {
        document.documentElement.dataset.launchTheme = telegram.colorScheme;
      }
    } catch (_) {}
    document.querySelector("[data-gate-retry]")?.addEventListener("click", () => checkGateAccess());
    let lastAutomaticCheck = 0;
    const refresh = () => {
      if (document.hidden || gateCheckInFlight || Date.now() - lastAutomaticCheck < 1500) return;
      lastAutomaticCheck = Date.now();
      checkGateAccess({ quiet: gateState === "denied" });
    };
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", refresh);
    // Recheck after returning from the subscription link without flashing loaders.
    window.setInterval(() => { if (gateState === "denied") refresh(); }, 60000);
    lastAutomaticCheck = Date.now();
    checkGateAccess();
  }

  function initAccessActions() {
    document.querySelectorAll("[data-telegram-link]").forEach(function (link) {
      link.addEventListener("click", function (event) {
        const telegram = getTelegramWebApp();
        const href = link.getAttribute("href") || "";
        if (telegram && href.startsWith("https://t.me/") && typeof telegram.openTelegramLink === "function") {
          event.preventDefault();
          telegram.openTelegramLink(href);
        }
      });
    });
  }

  function requestSoftExpand() {
    try {
      if (window.Telegram && window.Telegram.WebApp) {
        const telegram = window.Telegram.WebApp;
        if (typeof telegram.ready === "function") telegram.ready();
        if (typeof telegram.expand === "function") telegram.expand();
      }
    } catch (error) {
      console.log("Telegram expand skipped:", error);
    }
  }

  function readJson(key, fallback) {
    try {
      const raw = localStorage.getItem(window.ZEFIRKI_USER_STORAGE_KEY(key));
      return raw ? JSON.parse(raw) : fallback;
    } catch (error) {
      return fallback;
    }
  }

  function writeJson(key, value) {
    try { localStorage.setItem(window.ZEFIRKI_USER_STORAGE_KEY(key), JSON.stringify(value)); } catch (_) {}
  }

  function normalizeServerHistoryRow(row) {
    const chapterIndex = Number(row.chapter_index || 0);
    const availableChapters = Number(row.available_chapters || 0);
    const scrollPosition = Number(row.scroll_position || 0);
    return {
      novelId: String(row.novel_id || row.novelId || ""),
      novelSlug: row.novel_slug || row.novelSlug || "",
      novelTitle: row.novel_title || row.novelTitle || "",
      coverUrl: row.cover_url || row.coverUrl || "",
      chapterId: row.chapter_id || row.chapterId || "",
      chapterTitle: row.chapter_title || row.chapterTitle || "",
      chapterIndex,
      chapterNumber: Number(row.chapter_number || row.chapterNumber || chapterIndex + 1),
      availableChapters,
      continueUrl: row.continue_url || row.continueUrl || (row.chapter_id ? `/chapter/${row.chapter_id}` : ""),
      scrollPosition: Math.max(0, Math.min(1, scrollPosition)),
      scrollPositionPx: Math.max(0, Math.round(Number(row.scroll_position_px || row.scrollPositionPx || 0))),
      chapterProgressPercent: Number(row.chapter_progress_percent || row.chapterProgressPercent || Math.round(Math.max(0, Math.min(1, scrollPosition)) * 100)),
      bookProgressPercent: Number(row.book_progress_percent ?? row.bookProgressPercent ?? 0),
      progressLabel: row.progress_label || row.progressLabel || (availableChapters > 0 ? `Глава ${chapterIndex + 1} из ${availableChapters}` : `Глава ${chapterIndex + 1}`),
      isCompleted: Boolean(row.is_completed || row.isCompleted),
      updatedAt: Date.parse(row.updated_at || row.updatedAt || "") || Date.now(),
    };
  }

  function formatRelativeTime(timestamp) {
    const value = Number(timestamp || 0);
    if (!value) return "";
    const diffMs = Date.now() - value;
    if (diffMs < 0) return "только что";
    const minutes = Math.floor(diffMs / 60000);
    if (minutes < 1) return "только что";
    if (minutes < 60) return `${minutes} мин назад`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours} ч назад`;
    const days = Math.floor(hours / 24);
    if (days < 7) return `${days} дн назад`;
    return new Date(value).toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit" });
  }


  function isAuthenticatedViewer() {
    return Boolean(window.ZEFIRKI_VIEWER && window.ZEFIRKI_VIEWER.authenticated && window.ZEFIRKI_VIEWER.user_id);
  }

  function makeRequestError(message, status, retryable) {
    const error = new Error(message || "Ошибка запроса");
    error.status = status || 0;
    error.retryable = retryable !== false;
    return error;
  }

  function isRetryableStatus(status) {
    return !status || status === 408 || status === 425 || status === 429 || status >= 500;
  }

  async function apiRequest(url, options = {}) {
    const timeoutMs = Number(options.timeoutMs || 12000);
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timeoutId = controller ? window.setTimeout(function () { controller.abort(); }, timeoutMs) : null;

    try {
      const response = await fetch(url, {
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", ...((options && options.headers) || {}) },
        ...(options || {}),
        signal: controller ? controller.signal : options.signal,
      });
      const data = await response.json().catch(function () { return {}; });
      if (!response.ok) {
        const message = data.detail || data.error || "Ошибка сохранения данных";
        throw makeRequestError(message, response.status, isRetryableStatus(response.status));
      }
      return data;
    } catch (error) {
      if (error && error.name === "AbortError") {
        throw makeRequestError("Сервер не ответил вовремя", 0, true);
      }
      if (error && typeof error.retryable === "boolean") {
        throw error;
      }
      throw makeRequestError(error && error.message ? error.message : "Сеть временно недоступна", 0, true);
    } finally {
      if (timeoutId) window.clearTimeout(timeoutId);
    }
  }

  function readSyncQueue() {
    const queue = readJson(STORAGE_KEYS.syncQueue, []);
    return Array.isArray(queue) ? queue.filter(Boolean) : [];
  }

  function writeSyncQueue(queue) {
    writeJson(STORAGE_KEYS.syncQueue, Array.isArray(queue) ? queue.slice(-100) : []);
    updateSyncStatusIndicator();
  }

  function compactSyncQueue(queue) {
    const latestByKey = new Map();
    const ordered = [];

    queue.forEach(function (task) {
      if (!task || !task.type || !task.key) return;
      if (task.type === "reset-progress") {
        const novelKey = `progress:${task.novel_id}`;
        for (const key of Array.from(latestByKey.keys())) {
          if (key === novelKey || key.startsWith(`${novelKey}:`)) latestByKey.delete(key);
        }
      }
      latestByKey.set(task.key, task);
    });

    latestByKey.forEach(function (task) { ordered.push(task); });
    ordered.sort(function (a, b) { return Number(a.createdAt || 0) - Number(b.createdAt || 0); });
    return ordered.slice(-100);
  }

  function enqueueSyncTask(task) {
    if (!isAuthenticatedViewer() || !task || !task.type) return;
    const now = Date.now();
    const prepared = {
      ...task,
      attempts: Number(task.attempts || 0),
      createdAt: Number(task.createdAt || now),
      updatedAt: now,
      revision: Math.random().toString(36).slice(2),
    };
    const queue = compactSyncQueue(readSyncQueue().filter(function (item) { return item.key !== prepared.key; }).concat(prepared));
    writeSyncQueue(queue);
  }

  function markSyncStatus(status, detail) {
    writeJson(STORAGE_KEYS.syncStatus, { status, detail: detail || "", updatedAt: Date.now() });
    updateSyncStatusIndicator();
  }

  function syncStatusLabel(status, pending) {
    if (!navigator.onLine) return "Нет сети";
    if (pending > 0) return "";
    if (status === "syncing") return "Синхронизация…";
    if (status === "error") return "Синхронизация позже";
    if (status === "ok") return "Сохранено";
    return "";
  }

  function ensureSyncStatusIndicator() {
    let indicator = document.querySelector("[data-sync-status]");
    if (indicator) return indicator;
    indicator = document.createElement("button");
    indicator.type = "button";
    indicator.className = "sync-status-pill";
    indicator.dataset.syncStatus = "idle";
    indicator.hidden = true;
    indicator.addEventListener("click", function () { flushSyncQueue(); });
    document.body.appendChild(indicator);
    return indicator;
  }

  function updateSyncStatusIndicator() {
    const indicator = ensureSyncStatusIndicator();
    const pending = readSyncQueue().length;
    const status = readJson(STORAGE_KEYS.syncStatus, { status: "idle" });
    const label = syncStatusLabel(status.status, pending);
    indicator.textContent = label;
    indicator.dataset.syncStatus = status.status || "idle";
    indicator.dataset.pending = String(pending);
    indicator.hidden = !label || pending > 0 || (pending === 0 && status.status !== "syncing" && status.status !== "error" && navigator.onLine);
  }

  let syncQueueRunning = false;
  let stateHydrating = false;

  async function runSyncTask(task) {
    if (task.type === "progress") {
      return apiRequest("/api/user/progress", { method: "PUT", body: JSON.stringify(task.payload) });
    }
    if (task.type === "library") {
      return apiRequest("/api/user/library", { method: "PUT", body: JSON.stringify(task.payload) });
    }
    if (task.type === "reset-progress") {
      return apiRequest("/api/user/progress/reset", { method: "POST", body: JSON.stringify(task.payload) });
    }
    return Promise.resolve();
  }

  async function flushSyncQueue() {
    if (stateHydrating || syncQueueRunning || !isAuthenticatedViewer() || !navigator.onLine) {
      updateSyncStatusIndicator();
      return;
    }

    syncQueueRunning = true;
    markSyncStatus("syncing");

    try {
      let queue = compactSyncQueue(readSyncQueue());
      while (queue.length > 0) {
        const task = queue[0];
        try {
          await runSyncTask(task);
          queue = compactSyncQueue(readSyncQueue()).filter(function (item) { return item.key !== task.key || item.revision !== task.revision; });
          writeSyncQueue(queue);
        } catch (error) {
          if (error && error.retryable === false && error.status !== 401 && error.status !== 403) {
            queue = compactSyncQueue(readSyncQueue()).filter(function (item) { return item.key !== task.key || item.revision !== task.revision; });
            writeSyncQueue(queue);
            continue;
          }
          task.attempts = Number(task.attempts || 0) + 1;
          task.updatedAt = Date.now();
          const current = readSyncQueue();
          writeSyncQueue(compactSyncQueue(current.map(item => item.key === task.key && item.revision === task.revision ? task : item)));
          throw error;
        }
      }
      markSyncStatus("ok");
      window.setTimeout(updateSyncStatusIndicator, 1800);
    } catch (error) {
      console.warn("Серверная синхронизация будет повторена позже", error);
      markSyncStatus("error", error && error.message ? error.message : "sync_failed");
    } finally {
      syncQueueRunning = false;
      updateSyncStatusIndicator();
    }
  }

  function initSyncQueue() {
    updateSyncStatusIndicator();
    window.addEventListener("online", flushSyncQueue);
    window.addEventListener("offline", updateSyncStatusIndicator);
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden) flushSyncQueue();
    });
    window.setTimeout(flushSyncQueue, 800);
    window.setInterval(flushSyncQueue, 15000);
  }

  function normalizeChapterPosition(row, novelId, chapterId) {
    if (!row || String(row.novel_id ?? row.novelId) !== String(novelId)
        || String(row.chapter_id ?? row.chapterId) !== String(chapterId)) return null;
    const updatedAt = typeof row.updatedAt === "number" ? row.updatedAt : Date.parse(row.updated_at || row.observed_at || "");
    return {
      novelId: String(novelId), chapterId: String(chapterId),
      scrollPosition: Math.max(0, Math.min(1, Number(row.scroll_position ?? row.scrollPosition) || 0)),
      scrollPositionPx: Math.max(0, Math.round(Number(row.scroll_position_px ?? row.scrollPositionPx) || 0)),
      completed: Boolean(row.completed), updatedAt: Number.isFinite(updatedAt) ? updatedAt : 0,
    };
  }

  function storeChapterPosition(item, authoritative = false) {
    const position = normalizeChapterPosition(item, item.novelId, item.chapterId);
    if (!position) return;
    const positions = readJson(STORAGE_KEYS.chapterPositions, {});
    positions[position.chapterId] = { ...position, completed: position.completed || position.scrollPosition >= 0.9 || (!authoritative && Boolean(positions[position.chapterId]?.completed)) };
    const recent = Object.values(positions).sort((a,b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0)).slice(0, 300);
    writeJson(STORAGE_KEYS.chapterPositions, Object.fromEntries(recent.map(row => [row.chapterId, row])));
  }

  function cachedChapterPosition(novelId, chapterId) {
    const position = normalizeChapterPosition(readJson(STORAGE_KEYS.chapterPositions, {})[chapterId], novelId, chapterId);
    const history = readJson(STORAGE_KEYS.readingHistory, []).find(row => String(row.novelId) === String(novelId) && String(row.chapterId) === String(chapterId));
    return position || normalizeChapterPosition(history, novelId, chapterId);
  }
  window.ZEFIRKI_STORE_CHAPTER_POSITION = storeChapterPosition;

  async function loadChapterPosition(page) {
    if (!isAuthenticatedViewer()) return;
    const novelId = String(page.dataset.novelId || "");
    const chapterId = String(page.dataset.chapterId || "");
    if (!novelId || !chapterId) return;
    try {
      const data = await apiRequest(`/api/user/chapter-position?novel_id=${encodeURIComponent(novelId)}&chapter_id=${encodeURIComponent(chapterId)}`, { timeoutMs: 3500 });
      const pending = readSyncQueue();
      // Pending local changes and explicit resets always win over an older server response.
      if (window.ZEFIRKI_READER_INTERACTED || pending.some(t => String(t.novel_id) === novelId && (t.type === "reset-progress" || (t.type === "progress" && String(t.chapter_id) === chapterId)))) return;
      const position = normalizeChapterPosition(data.position, novelId, chapterId);
      const local = cachedChapterPosition(novelId, chapterId);
      if (position && (!local || position.updatedAt >= local.updatedAt)) {
        storeChapterPosition(position, true);
        if (position.completed || position.scrollPosition >= 0.9) saveReadChapter(chapterId);
        else writeJson(STORAGE_KEYS.readChapters, readJson(STORAGE_KEYS.readChapters, []).filter(id => String(id) !== chapterId));
      } else if (data.position === null) {
        // A server-side reset on another device must clear an old local position.
        const positions = readJson(STORAGE_KEYS.chapterPositions, {});
        delete positions[chapterId];
        writeJson(STORAGE_KEYS.chapterPositions, positions);
        const history = readJson(STORAGE_KEYS.readingHistory, []);
        writeJson(STORAGE_KEYS.readingHistory, history.filter(row => !(String(row.novelId) === novelId && String(row.chapterId) === chapterId)));
        writeJson(STORAGE_KEYS.readChapters, readJson(STORAGE_KEYS.readChapters, []).filter(id => String(id) !== chapterId));
      }
    } catch (error) {
      console.debug("Позиция временно недоступна, используется локальная копия", error);
    }
  }

  async function loadServerUserState() {
    if (!isAuthenticatedViewer()) return;
    try {
      const data = await apiRequest("/api/user/state");
      const progress = Array.isArray(data.progress) ? data.progress : [];
      const library = Array.isArray(data.library) ? data.library : [];

      const serverHistoryRows = Array.isArray(data.history) && data.history.length ? data.history : progress;
      const pending = readSyncQueue();
      const pendingProgress = new Set(pending.filter(t => t.type === "progress").map(t => String(t.novel_id)));
      const pendingReset = new Set(pending.filter(t => t.type === "reset-progress").map(t => String(t.novel_id)));
      const history = serverHistoryRows.map(normalizeServerHistoryRow)
        .filter(item => item.novelId && item.chapterId && !pendingProgress.has(String(item.novelId)) && !pendingReset.has(String(item.novelId)));
      history.push(...readJson(STORAGE_KEYS.readingHistory, []).filter(item =>
        pendingProgress.has(String(item.novelId)) && !pendingReset.has(String(item.novelId))));
      history.sort((a,b) => Number(a.updatedAt || 0) - Number(b.updatedAt || 0));
      writeJson(STORAGE_KEYS.readingHistory, history.slice(-50));
      const readIds = serverHistoryRows.filter(row => !pendingReset.has(String(row.novel_id))).flatMap(row =>
        Array.isArray(row.read_chapter_ids) ? row.read_chapter_ids.map(String) : []);
      pending.filter(t => t.type === "progress" && t.payload && t.payload.completed && !pendingReset.has(String(t.novel_id)))
        .forEach(t => readIds.push(String(t.chapter_id)));
      writeJson(STORAGE_KEYS.readChapters, Array.from(new Set(readIds)).slice(-3000));
      const changes = new Map(pending.filter(t => t.type === "library").map(t => [String(t.novel_id), t.payload]));
      const merged = new Map(library.map(row => [String(row.novel_id), row]));
      changes.forEach((value,key) => merged.set(key, value));
      const rows = [...merged.values()];
      writeJson(STORAGE_KEYS.favoriteNovels, rows.filter(row => row.is_favorite).map(row => String(row.novel_id)));
      writeJson(STORAGE_KEYS.completedNovels, rows.filter(row => row.is_completed).map(row => String(row.novel_id)));
      writeJson(STORAGE_KEYS.hiddenNovels, rows.filter(row => row.is_hidden).map(row => String(row.novel_id)));
      flushSyncQueue();
    } catch (error) {
      console.warn("Серверный прогресс временно недоступен; используется локальный кеш", error);
    }
  }

  async function migrateLocalProgressToServer() {
    const history = readJson(STORAGE_KEYS.readingHistory, []);
    if (!Array.isArray(history) || history.length === 0) return;
    const readIds = readJson(STORAGE_KEYS.readChapters, []);
    await Promise.all(history.slice(-50).map(function (item) {
      return saveProgressToServer(item, readIds).catch(function () {});
    }));
  }

  async function migrateLocalLibraryToServer() {
    const ids = new Set([].concat(
      getIdList(STORAGE_KEYS.favoriteNovels),
      getIdList(STORAGE_KEYS.completedNovels),
      getIdList(STORAGE_KEYS.hiddenNovels)
    ));
    await Promise.all(Array.from(ids).map(function (novelId) {
      return syncLibraryState(novelId).catch(function () {});
    }));
  }

  function buildProgressPayload(item, readIds) {
    return {
      novel_id: Number(item.novelId),
      novel_slug: item.novelSlug || "",
      novel_title: item.novelTitle || "",
      cover_url: item.coverUrl || "",
      chapter_id: item.chapterId,
      chapter_title: item.chapterTitle || "",
      chapter_index: Number(item.chapterIndex || 0),
      available_chapters: Number(item.availableChapters || 0),
      scroll_position: Number(item.scrollPosition || 0),
      scroll_position_px: Math.max(0, Math.round(Number(item.scrollPositionPx || 0))),
      completed: Number(item.scrollPosition || 0) >= 0.9 || (Array.isArray(readIds) && readIds.map(String).includes(String(item.chapterId))),
      observed_at: new Date(Number(item.updatedAt) || Date.now()).toISOString(),
      read_chapter_ids: Array.isArray(readIds) ? readIds.slice(-3000) : [],
    };
  }

  function saveProgressToServer(item, readIds) {
    if (!isAuthenticatedViewer() || !item || !item.novelId || !item.chapterId) return Promise.resolve();
    const payload = buildProgressPayload(item, readIds);
    enqueueSyncTask({ type: "progress", key: `progress:${payload.novel_id}:${payload.chapter_id}`,
      novel_id: payload.novel_id, chapter_id: payload.chapter_id, payload });
    return flushSyncQueue();
  }

  window.ZEFIRKI_SAVE_PROGRESS = saveProgressToServer;

  function buildLibraryPayload(novelId) {
    return {
      novel_id: Number(novelId),
      is_favorite: getIdList(STORAGE_KEYS.favoriteNovels).includes(String(novelId)),
      is_completed: getIdList(STORAGE_KEYS.completedNovels).includes(String(novelId)),
      is_hidden: getIdList(STORAGE_KEYS.hiddenNovels).includes(String(novelId)),
    };
  }

  function syncLibraryState(novelId) {
    if (!isAuthenticatedViewer() || !novelId) return Promise.resolve();
    const payload = buildLibraryPayload(novelId);
    enqueueSyncTask({ type: "library", key: `library:${payload.novel_id}`, novel_id: payload.novel_id, payload });
    return flushSyncQueue();
  }

  function resetProgressOnServer(novelId) {
    if (!isAuthenticatedViewer() || !novelId) return Promise.resolve();
    const payload = { novel_id: Number(novelId) };
    enqueueSyncTask({
      type: "reset-progress",
      key: `reset-progress:${payload.novel_id}`,
      novel_id: payload.novel_id,
      payload,
    });
    return flushSyncQueue();
  }

  function getSettings() {
    const next = { ...DEFAULT_SETTINGS, ...readJson(STORAGE_KEYS.settings, {}) };
    return window.ZEFIRKI_APPEARANCE?.normalize(next) || next;
  }

  function saveSettings(settings) {
    writeJson(STORAGE_KEYS.settings, settings);
  }

  function initSettings() {
    applySettings();
    if (!document.querySelector("[data-settings-fab]")) createSettingsUi();
    bindSettingsUi();
  }

  function applySettings() {
    const settings = getSettings();
    const body = document.body;
    const requestedSiteTheme = settings.siteTheme || "system";
    const systemDark = requestedSiteTheme === "system" && window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    const resolvedSiteTheme = window.ZEFIRKI_APPEARANCE?.siteTheme(settings) || (requestedSiteTheme === "system" ? (systemDark ? "dark" : "light") : requestedSiteTheme);
    body.dataset.siteTheme = resolvedSiteTheme;
    body.dataset.siteThemeChoice = requestedSiteTheme;
    body.dataset.resolvedTheme = resolvedSiteTheme;
    body.classList.toggle("site-theme-system", requestedSiteTheme === "system");
    body.dataset.readerTheme = settings.readerTheme || "cream";
    body.dataset.readerWidth = settings.readerWidth || "comfort";
    body.dataset.textAlign = settings.textAlign || "left";
    body.dataset.appSize = settings.appSize || "normal";

    // В этой версии лисички — обязательный фирменный элемент.
    // Если в старом localStorage была включена настройка hideFoxes, она могла скрыть все изображения.
    if (settings.hideFoxes) {
      settings.hideFoxes = false;
      saveSettings(settings);
    }
    body.classList.remove("hide-foxes");

    const activeAccent = settings.accentColor || DEFAULT_SETTINGS.accentColor;
    document.documentElement.style.setProperty("--accent", activeAccent);
    document.documentElement.style.setProperty("--zb-accent", activeAccent);
    document.documentElement.style.setProperty("--site-accent", activeAccent);
    document.documentElement.style.setProperty("--app-accent", activeAccent);
    document.documentElement.style.setProperty("--accent-color", activeAccent);
    document.documentElement.style.setProperty("--accent-soft", `color-mix(in srgb, ${activeAccent} 12%, transparent)`);
    document.documentElement.style.setProperty("--reader-font-size", `${settings.fontSize || 16}px`);
    document.documentElement.style.setProperty("--reader-line-height", settings.lineHeight || "1.6");
    document.documentElement.style.setProperty("--reader-paragraph-spacing", `${settings.paragraphSpacing || 16}px`);
    if (window.ZEFIRKI_APPEARANCE) window.ZEFIRKI_APPEARANCE.apply(settings);
    else applyReaderTheme(settings.readerTheme || "cream");
  }

  function applyReaderTheme(theme) {
    const themes = {
      white: ["#f4f4f4", "#ffffff", "#111111", "#b45309"],
      sepia: ["#ead7bd", "#f4e3c8", "#2b211c", "#92400e"],
      dark: ["#0f0f0f", "#1b1b1b", "#eeeeee", "#fbbf24"],
      cream: ["#f7efe7", "#fffaf3", "#111111", "#b45309"],
    };
    const values = themes[theme] || themes.cream;
    document.documentElement.style.setProperty("--reader-page-bg", values[0]);
    document.documentElement.style.setProperty("--reader-bg", values[1]);
    document.documentElement.style.setProperty("--reader-text-color", values[2]);
    document.documentElement.style.setProperty("--reader-link-color", values[3]);
  }

  function isMobileTelegramClient() {
    const telegram = getTelegramWebApp();
    const platform = String(telegram && telegram.platform || "").toLowerCase();
    if (["android", "android_x", "ios"].includes(platform)) return true;
    return /android|iphone|ipad|ipod|mobile/i.test(navigator.userAgent || "");
  }

  function initAppFullscreenButton() {
    let button = document.querySelector("[data-app-size-toggle]");
    if (!button) {
      button = document.createElement("button");
      button.className = "app-size-fab app-fullscreen-fab";
      button.type = "button";
      button.dataset.appSizeToggle = "true";
      (document.querySelector(".novel-page-header, .library-actions, .reader-top-toolbar") || document.body).appendChild(button);
    }
    if (isMobileTelegramClient()) {
      button.hidden = true;
      return;
    }

    const controller = window.ZEFIRKI_FULLSCREEN;
    if (controller?.embedded) {
      const update = () => {
        const active = controller.active();
        button.hidden = !controller.supported;
        button.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="' + (active ? 'M4 9h5V4 M15 4v5h5 M20 15h-5v5 M9 20v-5H4' : 'M9 4H4v5 M15 4h5v5 M20 15v5h-5 M9 20H4v-5') + '"/></svg>';
        button.title = active ? "Выйти из полноэкранного режима" : "Открыть на весь экран";
        button.setAttribute("aria-label", button.title);
        button.setAttribute("aria-pressed", String(active));
      };
      controller.subscribe(update);
      button.addEventListener("click", () => controller.toggle());
      update();
      return;
    }
    const telegram = getTelegramWebApp();
    const page = document.documentElement;
    const browserRequest = page.requestFullscreen || page.webkitRequestFullscreen;
    const browserExit = document.exitFullscreen || document.webkitExitFullscreen;
    const browserFullscreenElement = () => document.fullscreenElement || document.webkitFullscreenElement || null;
    const browserCanFullscreen = typeof browserRequest === "function" &&
      typeof browserExit === "function" && (document.fullscreenEnabled ?? document.webkitFullscreenEnabled ?? true);
    const telegramPlatform = String(telegram?.platform || "").toLowerCase();
    const inTelegram = Boolean(telegram && (telegram.initData || (telegramPlatform && telegramPlatform !== "unknown")));
    let telegramCanFullscreen = Boolean(inTelegram &&
      typeof telegram.requestFullscreen === "function" && typeof telegram.exitFullscreen === "function" &&
      (typeof telegram.isVersionAtLeast !== "function" || telegram.isVersionAtLeast("8.0")));
    const rememberExit = exited => {
      try { if (exited) sessionStorage.setItem("zefirki_fullscreen_exit", String(telegram?.initData || "desktop"));
        else sessionStorage.removeItem("zefirki_fullscreen_exit"); } catch (_) {}
    };
    let alreadyFullscreen = false;
    let pendingNative = false;
    let nativeTimer;
    let confirmedNative = null;
    const nativeFullscreen = () => confirmedNative === null
      ? Boolean(telegram?.isFullscreen || alreadyFullscreen || window.ZEFIRKI_APPEARANCE?.isNativeFullscreen?.())
      : confirmedNative;
    const nativeCommand = (enter) => {
      telegram[enter ? "requestFullscreen" : "exitFullscreen"]();
    };
    const icon = active => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="' +
      (active ? 'M4 9h5V4 M15 4v5h5 M20 15h-5v5 M9 20v-5H4' :
        'M9 4H4v5 M15 4h5v5 M20 15v5h-5 M9 20H4v-5') + '"/></svg>';
    const update = () => {
      const active = Boolean(browserFullscreenElement() || nativeFullscreen());
      button.hidden = !active && !telegramCanFullscreen && !browserCanFullscreen;
      button.innerHTML = icon(active);
      button.title = active ? "Выйти из полноэкранного режима" : "Открыть на весь экран";
      button.setAttribute("aria-label", button.title);
      button.setAttribute("aria-pressed", String(active));
    };
    const stopPending = () => {
      pendingNative = false;
      window.clearTimeout(nativeTimer);
    };
    const unavailable = (exiting = false) => {
      const message = exiting ? "Telegram не подтвердил выход из полноэкранного режима." : "Telegram не подтвердил полноэкранный режим. Используйте системное управление окном Telegram.";
      // A real unsupported client must not pretend that expand() is fullscreen.
      if (typeof telegram?.showAlert === "function") {
        try { telegram.showAlert(message); return; } catch (_) {}
      }
      if (typeof window.alert === "function") window.alert(message);
    };
    const requestBrowser = async (afterNativeFailure = false) => {
      if (!browserCanFullscreen) { unavailable(); return; }
      try {
        await Promise.resolve(browserRequest.call(page));
      } catch (error) {
        console.warn("Полноэкранный режим браузера недоступен", error);
        if (afterNativeFailure) unavailable();
        else if (typeof window.alert === "function") window.alert("Браузер не разрешил полноэкранный режим.");
      }
      update();
    };
    button.addEventListener("click", async () => {
      if (pendingNative) return;
      if (browserFullscreenElement()) {
        try { await Promise.resolve(browserExit.call(document)); } catch (_) {}
        update();
        return;
      }
      if (nativeFullscreen()) {
        rememberExit(true);
        pendingNative = true;
        nativeTimer = window.setTimeout(() => {
          stopPending(); update();
          if (nativeFullscreen()) unavailable(true);
        }, 1800);
        try { nativeCommand(false); } catch (_) { stopPending(); unavailable(true); }
        if (!nativeFullscreen()) stopPending();
        update();
        return;
      }
      // In an embedded Telegram WebView, browser fullscreen may be blocked
      // even when requestFullscreen exists. Request native fullscreen first,
      // directly within the click, not after a rejected browser promise.
      rememberExit(false);
      if (telegramCanFullscreen) {
        pendingNative = true;
        nativeTimer = window.setTimeout(() => {
          stopPending();
          if (!nativeFullscreen()) {
            update();
            unavailable();
          } else update();
        }, 1800);
        try {
          nativeCommand(true);
          if (nativeFullscreen()) { stopPending(); update(); }
          return;
        } catch (_) {
          stopPending();
          telegramCanFullscreen = false;
          update();
        }
      }
      if (inTelegram) { unavailable(); return; }
      await requestBrowser();
    });

    window.addEventListener("resize", update);
    window.addEventListener("pageshow", update);
    document.addEventListener("fullscreenchange", update);
    document.addEventListener("webkitfullscreenchange", update);
    if (telegram && typeof telegram.onEvent === "function") {
      telegram.onEvent("fullscreenChanged", () => {
        confirmedNative = Boolean(telegram.isFullscreen);
        if (pendingNative && !confirmedNative) rememberExit(true);
        stopPending();
        alreadyFullscreen = false;
        update();
      });
      telegram.onEvent("fullscreenFailed", event => {
        if (event?.error === "ALREADY_FULLSCREEN") {
          stopPending();
          alreadyFullscreen = true;
          confirmedNative = true;
          update();
          return;
        }
        if (!pendingNative) { update(); return; }
        stopPending();
        telegramCanFullscreen = true;
        update();
        unavailable();
      });
    }
    update();
  }

  function initLibrary() {
    if (!document.getElementById("libraryRawCards")) return;
    initLibraryNovelMeta();
    initLibrarySearch();
    initLibraryFilters();
    initLibrarySectionToggles();
    initLibraryCardMenus();
    initLibraryCardNavigation();
    renderLibraryCards();
  }

  function getLibraryFilter() {
    const stored = readJson(STORAGE_KEYS.libraryFilter, {});
    const legacyChips = { "Переводится": "in_progress", "Завершено": "completed" };
    const chips = Array.isArray(stored && stored.chips)
      ? Array.from(new Set(stored.chips.map(function (chip) {
        const value = String(chip || "").trim();
        return legacyChips[value] || value;
      }).filter(function (chip) { return chip && chip !== "all"; })))
      : [];
    return {
      query: String(stored && stored.query || "").trim(),
      chips: chips,
    };
  }

  function saveLibraryFilter(filter) {
    writeJson(STORAGE_KEYS.libraryFilter, {
      query: String(filter && filter.query || "").trim(),
      chips: Array.from(new Set(Array.isArray(filter && filter.chips) ? filter.chips.filter(Boolean) : [])),
    });
  }

  const librarySearchIndex = new WeakMap();
  const libraryStateCache = new WeakMap();
  let libraryCards = null;
  let librarySearchTimer = null;

  function getLibraryCards() {
    if (!libraryCards) {
      libraryCards = Array.from(document.querySelectorAll("[data-library-novel-card]"));
      sortCards(libraryCards);
    }
    return libraryCards;
  }

  function indexReadCounts(readIds) {
    const counts = new Map();
    for (const id of new Set((Array.isArray(readIds) ? readIds : []).map(String))) {
      const dash = id.indexOf("-");
      if (dash <= 0) continue;
      const novel = id.slice(0, dash);
      counts.set(novel, (counts.get(novel) || 0) + 1);
    }
    return counts;
  }

  function normalizeLibrarySearchText(value) {
    return String(value || "")
      .toLocaleLowerCase("ru")
      .replace(/ё/g, "е")
      .normalize("NFD")
      .replace(/([a-z])[\u0300-\u036f]+/g, "$1")
      .normalize("NFC")
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function libraryFilterGroup(chip, explicitGroup) {
    if (explicitGroup) return String(explicitGroup);
    if (Object.prototype.hasOwnProperty.call(LIBRARY_FILTER_GROUPS, chip)) return LIBRARY_FILTER_GROUPS[chip];
    return "tag";
  }

  function libraryFilterLabel(chip) {
    const matchingButton = Array.from(document.querySelectorAll("[data-filter-chip], [data-quick-filter]")).find(function (button) {
      return String(button.dataset.filterChip || button.dataset.quickFilter || "") === String(chip || "");
    });
    if (matchingButton) {
      const label = matchingButton.cloneNode(true);
      label.querySelectorAll("[data-filter-count]").forEach(function (node) { node.remove(); });
      return String(label.textContent || chip).trim();
    }
    return String(chip || "");
  }

  function formatNovelCount(count) {
    const value = Math.max(0, Number(count || 0));
    const mod100 = value % 100;
    const mod10 = value % 10;
    const word = mod100 >= 11 && mod100 <= 14
      ? "новелл"
      : mod10 === 1
        ? "новелла"
        : mod10 >= 2 && mod10 <= 4
          ? "новеллы"
          : "новелл";
    return `${value} ${word}`;
  }

  function animateLibraryControl(element, className = "is-animating", duration = 260) {
    if (!element) return;
    element.classList.remove(className);
    void element.offsetWidth;
    element.classList.add(className);
    window.setTimeout(function () {
      element.classList.remove(className);
    }, duration);
  }

  function initLibrarySearch() {
    const toggle = document.getElementById("librarySearchToggle");
    const panel = document.getElementById("librarySearchPanel");
    const input = document.getElementById("librarySearchInput");
    const clear = document.getElementById("librarySearchClear");
    if (!toggle || !panel || !input) return;

    input.value = getLibraryFilter().query || "";
    const setOpen = function (open) {
      panel.hidden = !open;
      toggle.classList.toggle("is-active", open || Boolean(getLibraryFilter().query));
      toggle.setAttribute("aria-expanded", open ? "true" : "false");
      if (open) window.setTimeout(function () { input.focus({ preventScroll: true }); }, 30);
    };

    setOpen(Boolean(input.value));
    toggle.addEventListener("click", function () {
      const willOpen = Boolean(panel.hidden);
      setOpen(willOpen);
      animateLibraryControl(toggle);
    });

    panel.querySelectorAll("[data-search-close]").forEach(function (button) {
      button.addEventListener("click", function () { setOpen(false); toggle.focus({ preventScroll: true }); });
    });

    const queueSearch = function (event) {
      if (event.isComposing) return;
      const current = getLibraryFilter();
      current.query = input.value.trim();
      saveLibraryFilter(current);
      window.clearTimeout(librarySearchTimer);
      librarySearchTimer = window.setTimeout(renderLibraryCards, 120);
    };
    input.addEventListener("input", queueSearch);
    input.addEventListener("compositionend", queueSearch);
    input.addEventListener("keydown", function (event) {
      if (event.key === "Enter") { renderLibraryCards(); return; }
      if (event.key !== "Escape") return;
      event.preventDefault();
      if (input.value) {
        input.value = "";
        const current = getLibraryFilter();
        current.query = "";
        saveLibraryFilter(current);
        renderLibraryCards();
      } else {
        setOpen(false);
        toggle.focus({ preventScroll: true });
      }
    });
    if (clear) {
      clear.addEventListener("click", function () {
        const current = getLibraryFilter();
        current.query = "";
        input.value = "";
        saveLibraryFilter(current);
        renderLibraryCards();
        input.focus();
      });
    }
    document.querySelectorAll("[data-quick-filter]").forEach(function (button) {
      button.addEventListener("click", function () {
        toggleFilterChip(button.dataset.quickFilter, true, button.dataset.filterGroup);
      });
    });
  }

  function buildLibraryDynamicTags() {
    const group = document.getElementById("libraryDynamicTagGroup");
    const wrap = document.getElementById("libraryDynamicTagChips");
    if (!group || !wrap) return;

    const ignored = new Set(["слэш", "гет", "джен"]);
    const tags = new Map();
    getLibraryCards().forEach(function (card) {
      String(card.dataset.tags || "").split(/[\n;,]+/).forEach(function (rawTag) {
        const tag = rawTag.trim();
        const normalized = normalizeLibrarySearchText(tag);
        if (!tag || !normalized || ignored.has(normalized)) return;
        if (!tags.has(normalized)) tags.set(normalized, tag);
      });
    });

    Array.from(wrap.querySelectorAll('[data-filter-chip]:not([data-filter-chip="all"])')).forEach(function (button) { button.remove(); });
    Array.from(tags.values()).sort(function (a, b) { return a.localeCompare(b, "ru"); }).forEach(function (tag) {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.filterChip = tag;
      button.dataset.filterGroup = "tag";
      button.textContent = tag;
      wrap.appendChild(button);
    });

    group.hidden = tags.size === 0;
    const hint = document.getElementById("libraryDynamicTagHint");
    if (hint) hint.textContent = tags.size ? `${tags.size} в каталоге` : "";

    const search = document.getElementById("libraryTagFilterSearch");
    const empty = document.getElementById("libraryNoMatchingTags");
    if (search) {
      search.addEventListener("input", function () {
        const query = normalizeLibrarySearchText(search.value);
        let visible = 0;
        wrap.querySelectorAll('[data-filter-chip]:not([data-filter-chip="all"])').forEach(function (button) {
          const matches = !query || normalizeLibrarySearchText(button.textContent).includes(query);
          button.hidden = !matches;
          if (matches) visible += 1;
        });
        if (empty) empty.hidden = visible !== 0;
      });
    }
  }

  function initLibraryFilters() {
    const open = document.getElementById("libraryFilterToggle");
    const sheet = document.getElementById("libraryFilterSheet");
    const reset = document.getElementById("libraryFilterReset");
    const apply = document.getElementById("libraryFilterApply");
    if (!open || !sheet) return;

    buildLibraryDynamicTags();
    let restoreFocus = null;
    const closeSheet = function () {
      sheet.hidden = true;
      document.body.classList.remove("library-filter-open");
      open.classList.toggle("is-active", getLibraryFilter().chips.length > 0);
      open.setAttribute("aria-expanded", "false");
      if (restoreFocus && typeof restoreFocus.focus === "function") restoreFocus.focus({ preventScroll: true });
      restoreFocus = null;
    };

    open.setAttribute("aria-expanded", "false");
    open.addEventListener("click", function () {
      syncFilterSheetButtons();
      updateFilterApplyButton();
      restoreFocus = document.activeElement;
      sheet.hidden = false;
      document.body.classList.add("library-filter-open");
      open.classList.add("is-active");
      open.setAttribute("aria-expanded", "true");
      animateLibraryControl(open);
      window.setTimeout(function () { sheet.focus({ preventScroll: true }); }, 30);
    });
    sheet.querySelectorAll("[data-filter-close]").forEach(function (button) {
      button.addEventListener("click", closeSheet);
    });
    sheet.addEventListener("keydown", function (event) {
      if (event.key === "Escape") {
        event.preventDefault();
        closeSheet();
        return;
      }
      if (event.key === "Tab") {
        const focusable = Array.from(sheet.querySelectorAll('button:not([disabled]):not([hidden]), input:not([disabled]):not([hidden])')).filter(function (element) {
          return element.offsetParent !== null;
        });
        if (!focusable.length) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    });
    sheet.querySelectorAll("[data-filter-chip]").forEach(function (button) {
      button.addEventListener("click", function () {
        const chip = button.dataset.filterChip;
        const group = button.dataset.filterGroup || libraryFilterGroup(chip);
        if (chip === "all") {
          const current = getLibraryFilter();
          current.chips = current.chips.filter(function (item) { return libraryFilterGroup(item) !== group; });
          saveLibraryFilter(current);
        } else {
          toggleFilterChip(chip, false, group);
        }
        syncFilterSheetButtons();
        renderLibraryCards();
        updateFilterApplyButton();
      });
    });
    if (reset) {
      reset.addEventListener("click", resetLibraryDiscovery);
    }
    if (apply) apply.addEventListener("click", function () {
      renderLibraryCards();
      closeSheet();
    });

    [document.getElementById("libraryResetAll"), document.getElementById("libraryEmptyReset")].forEach(function (button) {
      if (button) button.addEventListener("click", resetLibraryDiscovery);
    });
  }

  function resetLibraryDiscovery() {
    saveLibraryFilter({ query: "", chips: [] });
    const input = document.getElementById("librarySearchInput");
    const tagInput = document.getElementById("libraryTagFilterSearch");
    if (input) input.value = "";
    if (tagInput) {
      tagInput.value = "";
      tagInput.dispatchEvent(new Event("input"));
    }
    syncFilterSheetButtons();
    renderLibraryCards();
  }

  function toggleFilterChip(chip, shouldRender = true, explicitGroup = "") {
    const current = getLibraryFilter();
    const normalized = String(chip || "").trim();
    if (!normalized) return;
    if (current.chips.includes(normalized)) {
      current.chips = current.chips.filter((item) => item !== normalized);
    } else {
      current.chips.push(normalized);
    }
    saveLibraryFilter(current);
    if (shouldRender) renderLibraryCards();
  }

  function syncFilterSheetButtons() {
    const current = getLibraryFilter();
    const selectedGroups = new Set(current.chips.map(chip => libraryFilterGroup(chip)));
    document.querySelectorAll("[data-filter-chip]").forEach(function (button) {
      const chip = button.dataset.filterChip;
      const group = button.dataset.filterGroup || libraryFilterGroup(chip);
      const groupHasSelection = selectedGroups.has(group);
      const active = chip === "all" ? !groupHasSelection : current.chips.includes(chip);
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", active ? "true" : "false");
    });
    document.querySelectorAll("[data-quick-filter]").forEach(function (button) {
      const active = current.chips.includes(String(button.dataset.quickFilter || ""));
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", active ? "true" : "false");
    });

    const filterCount = document.getElementById("libraryFilterCount");
    if (filterCount) {
      filterCount.textContent = String(current.chips.length);
      filterCount.hidden = current.chips.length === 0;
    }
    const searchCount = document.getElementById("librarySearchCount");
    if (searchCount) {
      searchCount.textContent = current.query ? "1" : "0";
      searchCount.hidden = !current.query;
    }
    const filterToggle = document.getElementById("libraryFilterToggle");
    if (filterToggle && document.getElementById("libraryFilterSheet")?.hidden) filterToggle.classList.toggle("is-active", current.chips.length > 0);
    const searchToggle = document.getElementById("librarySearchToggle");
    if (searchToggle) searchToggle.classList.toggle("has-value", Boolean(current.query));
    const clear = document.getElementById("librarySearchClear");
    if (clear) clear.hidden = !current.query;
  }

  function renderActiveFilters() {
    const filter = getLibraryFilter();
    const wrap = document.getElementById("libraryActiveFilters");
    if (!wrap) return;
    const items = [];
    filter.chips.forEach(function (chip) {
      items.push(`<button type="button" data-remove-filter="${escapeHtml(chip)}" data-filter-group="${escapeHtml(libraryFilterGroup(chip))}"><span>${escapeHtml(libraryFilterLabel(chip))}</span><b aria-hidden="true">×</b></button>`);
    });
    if (filter.query) items.push(`<button type="button" data-clear-search><span>Поиск: ${escapeHtml(filter.query)}</span><b aria-hidden="true">×</b></button>`);
    wrap.hidden = items.length === 0;
    const markup = items.join("");
    if (wrap.dataset.renderedFilters === markup) return;
    wrap.dataset.renderedFilters = markup;
    wrap.innerHTML = markup;
    wrap.querySelectorAll("[data-remove-filter]").forEach(function (button) {
      button.addEventListener("click", function () { toggleFilterChip(button.dataset.removeFilter, true, button.dataset.filterGroup); });
    });
    const clearSearch = wrap.querySelector("[data-clear-search]");
    if (clearSearch) {
      clearSearch.addEventListener("click", function () {
        const current = getLibraryFilter();
        current.query = "";
        saveLibraryFilter(current);
        const input = document.getElementById("librarySearchInput");
        if (input) input.value = "";
        renderLibraryCards();
      });
    }
  }

  function initLibrarySectionToggles() {
    document.querySelectorAll("[data-section-toggle]").forEach(function (button) {
      button.addEventListener("click", function () {
        const section = document.querySelector(`[data-library-section="${cssEscape(button.dataset.sectionToggle)}"]`);
        if (!section) return;
        const collapsed = section.classList.toggle("collapsed");
        button.setAttribute("aria-expanded", collapsed ? "false" : "true");
      });
    });
  }

  function initLibraryNovelMeta() {
    const meta = readJson(STORAGE_KEYS.novelMeta, {});

    document.querySelectorAll("[data-library-novel-card]").forEach(function (card) {
      const novelId = card.dataset.novelId;

      if (!novelId) {
        return;
      }

      meta[novelId] = {
        novelId,
        novelSlug: card.dataset.novelSlug || "",
        novelTitle: card.dataset.novelTitle || "",
        coverUrl: card.dataset.novelCover || "",
      };
    });

    writeJson(STORAGE_KEYS.novelMeta, meta);
  }

  function initLibraryCardNavigation() {
    document.addEventListener("click", function (event) {
      const card = event.target.closest("[data-library-novel-card]");

      if (!card) {
        return;
      }

      if (event.target.closest("a, button, input, select, textarea, [data-card-menu]")) {
        return;
      }

      const href = card.dataset.cardActionHref || card.dataset.cardHref;

      if (href) {
        window.location.href = href;
      }
    });

    document.addEventListener("keydown", function (event) {
      const card = event.target.closest("[data-library-novel-card]");

      if (!card || event.target !== card || (event.key !== "Enter" && event.key !== " ")) {
        return;
      }

      event.preventDefault();

      const href = card.dataset.cardActionHref || card.dataset.cardHref;

      if (href) {
        window.location.href = href;
      }
    });
  }

  function initLibraryCardMenus() {
    // Capture-фаза нужна, чтобы клик по ⋮ не перехватывался кликабельной карточкой.
    document.addEventListener("click", function (event) {
      const menuButton = event.target.closest("[data-card-menu-button]");

      if (menuButton) {
        event.preventDefault();
        event.stopPropagation();

        const card = menuButton.closest("[data-library-novel-card]");
        if (card) toggleCardMenu(card, menuButton);
        return;
      }

      const menuAction = event.target.closest("[data-card-menu-action]");
      if (menuAction) {
        event.preventDefault();
        event.stopPropagation();
        handleCardMenuAction(menuAction);
        return;
      }

      // Любое нажатие за пределами открытого меню и его кнопки закрывает меню.
      if (!event.target.closest("[data-card-menu]") && !event.target.closest("[data-card-menu-button]")) {
        closeAllCardMenus();
      }
    }, true);

    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape") closeAllCardMenus();
    });

    window.addEventListener("resize", closeAllCardMenus);
    window.addEventListener("orientationchange", closeAllCardMenus);
    window.addEventListener("scroll", closeAllCardMenus, { passive: true, capture: true });
  }

  function toggleCardMenu(card, button) {
    const novelId = String(card.dataset.novelId || "");
    const existing = document.querySelector(`[data-card-menu][data-novel-id="${cssEscape(novelId)}"]`);
    const wasOpen = Boolean(existing);

    closeAllCardMenus();
    if (wasOpen) return;

    const menu = buildCardMenu(card);
    document.body.appendChild(menu);
    positionCardMenu(menu, button);
    button.setAttribute("aria-expanded", "true");

    const firstAction = menu.querySelector("[data-card-menu-action]");
    if (firstAction) firstAction.focus({ preventScroll: true });
  }

  function positionCardMenu(menu, button) {
    const viewportGap = 12;
    const buttonRect = button.getBoundingClientRect();
    const width = Math.min(300, Math.max(236, window.innerWidth - viewportGap * 2));

    menu.style.setProperty("width", `${width}px`);
    menu.style.setProperty("left", "0px", "important");
    menu.style.setProperty("top", "0px", "important");
    menu.style.setProperty("right", "auto", "important");
    menu.style.setProperty("bottom", "auto", "important");
    menu.style.visibility = "hidden";

    const menuHeight = Math.min(menu.scrollHeight, window.innerHeight - viewportGap * 2);
    let left = buttonRect.right - width;
    left = Math.max(viewportGap, Math.min(left, window.innerWidth - width - viewportGap));

    let top = buttonRect.bottom + 8;
    if (top + menuHeight > window.innerHeight - viewportGap) {
      top = Math.max(viewportGap, buttonRect.top - menuHeight - 8);
    }

    menu.style.setProperty("left", `${Math.round(left)}px`, "important");
    menu.style.setProperty("top", `${Math.round(top)}px`, "important");
    menu.style.setProperty("max-height", `${Math.max(160, window.innerHeight - viewportGap * 2)}px`);
    menu.style.visibility = "visible";
  }

  function closeAllCardMenus() {
    document.querySelectorAll("[data-card-menu]").forEach(function (menu) {
      menu.remove();
    });

    document.querySelectorAll("[data-card-menu-button][aria-expanded=\"true\"]").forEach(function (button) {
      button.setAttribute("aria-expanded", "false");
    });
  }

  function buildCardMenu(card) {
    const novelId = card.dataset.novelId || "";
    const isFavorite = getIdList(STORAGE_KEYS.favoriteNovels).includes(novelId);
    const state = card.dataset.cardState || "";
    const hasHistory = readJson(STORAGE_KEYS.readingHistory, []).some(function (item) {
      return String(item.novelId) === String(novelId);
    });
    const isReading = state === "reading" || state === "new" || state === "waiting_new";
    const isCompleted = state === "completed" || getIdList(STORAGE_KEYS.completedNovels).includes(novelId);
    const isHidden = getIdList(STORAGE_KEYS.hiddenNovels).includes(novelId);

    const items = [
      ["contents", "☷", "К оглавлению"],
      ["favorite", isFavorite ? "♥" : "♡", isFavorite ? "Убрать из избранного" : "Добавить в избранное"],
      [isCompleted ? "unmark-read" : "mark-read", "✓", isCompleted ? "Убрать из прочитанного" : "Отметить как прочитанное"],
    ];

    if (isReading || hasHistory) {
      items.push(["remove-reading", "◌", "Убрать из читаю"]);
      items.push(["reset-progress", "↻", "Сбросить прогресс"]);
    }

    items.push(["reread", "↺", "Перечитать сначала"]);
    items.push([isHidden ? "unhide" : "hide", isHidden ? "◉" : "⊘", isHidden ? "Вернуть в библиотеку" : "Скрыть карточку"]);

    const menu = document.createElement("div");
    menu.className = "library-card-menu-popover";
    menu.dataset.cardMenu = "true";
    menu.dataset.novelId = novelId;
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "Действия с новеллой");

    menu.innerHTML = items.map(function (item) {
      return `
        <button type="button" role="menuitem" data-card-menu-action="${item[0]}" data-novel-id="${escapeHtml(novelId)}">
          <span class="library-card-menu-icon">${item[1]}</span>
          <span>${escapeHtml(item[2])}</span>
        </button>
      `;
    }).join("");

    return menu;
  }

  function handleCardMenuAction(actionButton) {
    const action = actionButton.dataset.cardMenuAction;
    const novelId = actionButton.dataset.novelId || "";
    const card = document.querySelector(`[data-library-novel-card][data-novel-id="${cssEscape(novelId)}"]`);

    if (!card) {
      closeAllCardMenus();
      return;
    }

    const novelSlug = card.dataset.novelSlug || "";

    if (action === "contents") {
      window.location.href = `/novel/${novelSlug}`;
      return;
    }

    if (action === "favorite") {
      toggleIdInList(STORAGE_KEYS.favoriteNovels, novelId);
      syncLibraryState(novelId).catch(console.warn);
      closeAllCardMenus();
      renderLibraryCards();
      return;
    }

    if (action === "mark-read") {
      addIdToList(STORAGE_KEYS.completedNovels, novelId);
      syncLibraryState(novelId).catch(console.warn);
      closeAllCardMenus();
      renderLibraryCards();
      return;
    }

    if (action === "unmark-read") {
      removeIdFromList(STORAGE_KEYS.completedNovels, novelId);
      syncLibraryState(novelId).catch(console.warn);
      closeAllCardMenus();
      renderLibraryCards();
      return;
    }

    if (action === "remove-reading" || action === "reset-progress") {
      removeReadingHistoryForNovel(novelId);
      removeIdFromList(STORAGE_KEYS.completedNovels, novelId);
      resetProgressOnServer(novelId).catch(console.warn);
      syncLibraryState(novelId).catch(console.warn);
      closeAllCardMenus();
      renderLibraryCards();
      return;
    }

    if (action === "reread") {
      removeReadingHistoryForNovel(novelId);
      removeIdFromList(STORAGE_KEYS.completedNovels, novelId);
      resetProgressOnServer(novelId).catch(console.warn);
      syncLibraryState(novelId).catch(console.warn);
      closeAllCardMenus();
      window.location.href = `/novel/${novelSlug}`;
      return;
    }

    if (action === "hide") {
      addIdToList(STORAGE_KEYS.hiddenNovels, novelId);
      syncLibraryState(novelId).catch(console.warn);
      closeAllCardMenus();
      renderLibraryCards();
      return;
    }

    if (action === "unhide") {
      removeIdFromList(STORAGE_KEYS.hiddenNovels, novelId);
      syncLibraryState(novelId).catch(console.warn);
      closeAllCardMenus();
      renderLibraryCards();
      return;
    }
  }

  function getIdList(key) {
    const list = readJson(key, []);

    if (!Array.isArray(list)) {
      return [];
    }

    return list.map(String);
  }

  function writeIdList(key, list) {
    writeJson(key, Array.from(new Set(list.map(String))));
  }

  function addIdToList(key, id) {
    if (!id) {
      return;
    }

    const list = getIdList(key);

    if (!list.includes(String(id))) {
      list.push(String(id));
    }

    writeIdList(key, list);
  }

  function removeIdFromList(key, id) {
    writeIdList(key, getIdList(key).filter(function (item) {
      return item !== String(id);
    }));
  }

  function toggleIdInList(key, id) {
    const list = getIdList(key);

    if (list.includes(String(id))) {
      removeIdFromList(key, id);
    } else {
      addIdToList(key, id);
    }
  }

  function removeReadingHistoryForNovel(novelId) {
    const positions = readJson(STORAGE_KEYS.chapterPositions, {});
    Object.keys(positions).forEach(id => { if (String(positions[id].novelId) === String(novelId)) delete positions[id]; });
    writeJson(STORAGE_KEYS.chapterPositions, positions);
    writeJson(STORAGE_KEYS.readChapters, readJson(STORAGE_KEYS.readChapters, []).filter(id => !String(id).startsWith(String(novelId) + "-")));
    const history = readJson(STORAGE_KEYS.readingHistory, []);

    if (!Array.isArray(history)) {
      return;
    }

    writeJson(STORAGE_KEYS.readingHistory, history.filter(function (entry) {
      return String(entry.novelId) !== String(novelId);
    }));
  }

  function reconcileLibraryList(container, desired) {
    let anchor = null;
    for (let i = desired.length - 1; i >= 0; i--) {
      const card = desired[i];
      if (card.parentNode !== container || card.nextElementSibling !== anchor) {
        container.insertBefore(card, anchor);
      }
      anchor = card;
    }
  }

  function renderLibraryCards() {
    window.clearTimeout(librarySearchTimer);
    librarySearchTimer = null;

    const raw = document.getElementById("libraryRawCards");

    if (!raw) {
      return;
    }

    closeAllCardMenus();
    const lists = {
      favorite: document.querySelector('[data-section-list="favorite"]'),
      reading: document.querySelector('[data-section-list="reading"]'),
      start: document.querySelector('[data-section-list="start"]'),
      subscription: document.querySelector('[data-section-list="subscription"]'),
      waiting: document.querySelector('[data-section-list="waiting"]'),
      finished: document.querySelector('[data-section-list="finished"]'),
      hidden: document.querySelector('[data-section-list="hidden"]'),
    };

    if (!lists.favorite || !lists.reading || !lists.start || !lists.subscription || !lists.waiting || !lists.finished || !lists.hidden) {
      return;
    }

    const filter = getLibraryFilter();
    const storedHistory = readJson(STORAGE_KEYS.readingHistory, []);
    const storedReadIds = readJson(STORAGE_KEYS.readChapters, []);
    const history = Array.isArray(storedHistory) ? storedHistory : [];
    const readIds = Array.isArray(storedReadIds) ? storedReadIds : [];
    const hiddenNovels = new Set(getIdList(STORAGE_KEYS.hiddenNovels));
    const favoriteNovels = new Set(getIdList(STORAGE_KEYS.favoriteNovels));
    const completedNovels = new Set(getIdList(STORAGE_KEYS.completedNovels));
    const readCounts = indexReadCounts(readIds);
    const historyByNovel = Object.create(null);

    history.forEach(function (item) {
      if (!item || !item.novelId) return;
      historyByNovel[String(item.novelId)] = item;
    });

    const buckets = {
      favorite: [],
      reading: [],
      start: [],
      subscription: [],
      waiting: [],
      finished: [],
      hidden: [],
    };

    const cards = getLibraryCards();
    const compiled = compileLibraryFilter(filter);
    const matches = new Map();
    const unmatched = [];
    cards.forEach(function (card) {
      const novelId = String(card.dataset.novelId || "");

      const favorite = favoriteNovels.has(novelId);
      const hidden = hiddenNovels.has(novelId);
      const completed = completedNovels.has(novelId);
      const historyItem = historyByNovel[novelId];
      const readCount = readCounts.get(novelId) || 0;
      const signature = JSON.stringify([favorite, hidden, completed, historyItem, readCount,
        (window.ZEFIRKI_VIEWER || {}).role, card.dataset.availableChapters]);
      const cached = libraryStateCache.get(card);
      const state = cached && cached.signature === signature ? cached.state :
        prepareLibraryCard(card, historyItem, readCount, completed, favorite);
      if (!cached || cached.signature !== signature) {
        libraryStateCache.set(card, {signature, state});
        card.dataset.cardState = state;
        card.dataset.isFavorite = favorite ? "true" : "false";
        card.dataset.isHidden = hidden ? "true" : "false";
      }

      const match = evaluateLibraryFilter(card, compiled);
      matches.set(card, match);
      if (!match.queryMatches || match.failedGroups.length) {
        unmatched.push(card);
        return;
      }
      if (hidden) {
        buckets.hidden.push(card);
        return;
      }

      if (state === "soon") {
        // «Скоро» — самостоятельный раздел. Не дублируем такие карточки
        // в «Избранное», «Читаю» или «Можно начать».
        buckets.waiting.push(card);
      } else if (state === "subscription") {
        // 🎁 книга без активной подписки всегда остаётся в отдельном разделе
        // «Подписчикам», даже если раньше была добавлена в избранное.
        buckets.subscription.push(card);
      } else if (favorite) {
        buckets.favorite.push(card);
      } else if (state === "new" || state === "reading" || state === "waiting_new") {
        buckets.reading.push(card);
      } else if (state === "start") {
        buckets.start.push(card);
      } else if (state === "locked") {
        buckets.waiting.push(card);
      } else {
        buckets.finished.push(card);
      }
    });

    // Move only cards whose target section or order actually changed.
    // Moving outgoing cards first avoids unnecessary moves of adjacent cards.
    const targets = new Map();
    Object.keys(lists).forEach(key => buckets[key].forEach(card => targets.set(card, lists[key])));
    unmatched.forEach(card => targets.set(card, raw));
    cards.forEach(card => {
      const target = targets.get(card);
      if (card.parentNode !== target) target.appendChild(card);
    });
    reconcileLibraryList(raw, unmatched);
    Object.keys(lists).forEach(function (key) {
      reconcileLibraryList(lists[key], buckets[key]);
      updateSection(key, buckets[key].length);
    });

    const visibleTotal = Object.values(buckets).reduce(function (sum, list) {
      return sum + list.length;
    }, 0);

    const empty = document.getElementById("libraryEmptyFilter");

    if (empty) {
      empty.hidden = visibleTotal !== 0;
    }

    updateLibraryFilterFacetCounts(cards, filter, matches);
    updateLibraryDiscoverySummary(visibleTotal, cards.length, filter);
    syncFilterSheetButtons();
    renderActiveFilters();
    renderLibraryUpdateBanner(buckets.reading.concat(buckets.favorite));
    renderLibraryContinuePanel(history, cards, readCounts);
    updateFilterApplyButton(visibleTotal);
  }

  function updateLibraryDiscoverySummary(visibleCount, totalCount, filter) {
    const summary = document.getElementById("libraryResultSummary");
    const detail = document.getElementById("libraryResultDetail");
    const feedback = document.getElementById("librarySearchFeedback");
    const reset = document.getElementById("libraryResetAll");
    const preview = document.getElementById("libraryFilterPreview");
    const hasConditions = Boolean(filter.query || (filter.chips || []).length);
    const resultText = formatNovelCount(visibleCount);

    if (summary) summary.textContent = hasConditions ? `Найдено: ${resultText}` : `В библиотеке ${formatNovelCount(totalCount)}`;
    if (detail) {
      if (filter.query && filter.chips.length) detail.textContent = `По запросу «${filter.query}» с выбранными фильтрами`;
      else if (filter.query) detail.textContent = `По запросу «${filter.query}»`;
      else if (filter.chips.length) detail.textContent = `Выбрано условий: ${filter.chips.length}`;
      else detail.textContent = "Можно искать по названию, описанию и тегам";
    }
    if (feedback) feedback.textContent = filter.query ? `Поиск: ${resultText}` : "";
    if (reset) reset.hidden = !hasConditions;
    if (preview) preview.textContent = hasConditions ? `Сейчас подходит ${resultText}` : "Подберите историю под настроение";
  }

  function prepareLibraryCard(card, historyItem, readCount, isCompletedByUser, isFavorite) {

    const chapters = Number(card.dataset.chapters || 0);
    const translated = Number(card.dataset.translatedChapters || 0);
    const available = Number(card.dataset.availableChapters || 0);
    const freeChapters = Number(card.dataset.freeChapters || 0);
    const keeperChapters = Number(card.dataset.keeperChapters || 0);
    const releasedSubscriptionChapters = Number(card.dataset.releasedSubscriptionChapters || 0);
    const projectStatus = String(card.dataset.status || "");
    // Раздел «Подписчикам» — только для новелл с 🎁 в Legend.PostIcons.
    // Backend уже принудительно отдаёт гостю available=0 для таких книг.
    const isGiftSubscriptionNovel = card.dataset.isGift === "true";
    const viewerRole = String((window.ZEFIRKI_VIEWER || {}).role || "guest").toLowerCase();
    const viewerHasSubscription = viewerRole === "traveler" || viewerRole === "keeper";
    const totalKnownChapters = Math.max(Number(translated || 0), Number(chapters || 0));
    const strictCrm = card.dataset.crmV20 === "true";
    const hasUnreleasedChapters = strictCrm
      ? Number(card.dataset.crmOriginalTranslated || 0) < Number(card.dataset.crmOriginalTotal || 0)
      : Number(chapters || 0) > 0 && Number(translated || 0) < Number(chapters || 0);
    const hasLockedOrPaidChapters = available > 0 && totalKnownChapters > available;
    const hasFutureChapters = available > 0 && (hasUnreleasedChapters || hasLockedOrPaidChapters || projectStatus === "in_progress" || projectStatus === "paused");
    const canBeCompleted = available > 0 && totalKnownChapters > 0 && available >= totalKnownChapters && !hasUnreleasedChapters && projectStatus === "completed";

    const button = card.querySelector("[data-card-main-button]");
    const statePill = card.querySelector("[data-card-state-pill]");
    const projectStatusPill = card.querySelector("[data-project-status-pill]");
    const accessRow = card.querySelector("[data-card-access-row]");
    const progressRow = card.querySelector("[data-card-progress-row]");
    const progressFill = card.querySelector("[data-card-progress-fill]");
    const progressText = card.querySelector("[data-card-progress-text]");

    card.classList.remove(
      "is-reading",
      "is-new",
      "is-finished",
      "is-start",
      "is-waiting",
      "is-locked",
      "is-soon",
      "is-subscription",
      "is-favorite"
    );

    if (button) {
      button.classList.remove("is-disabled-soft");
    }

    if (isFavorite) {
      card.classList.add("is-favorite");
    }

    const safeHistoryIndex = Math.min(available, readCount);

    const previousAvailable = Number(historyItem?.availableChapters || 0);
    const newCount = previousAvailable > 0 ? Math.max(0, available - previousAvailable) : 0;
    card.dataset.newChaptersCount = String(newCount);

    let state = "start";
    let visualProgress = 0;
    let progressLabel = available ? `0 / ${available}` : "0 / 0";

    // Фактически доступные главы важнее сохранённого status="Скоро".
    // Если текущий пользователь может читать хотя бы одну главу, карточка идёт
    // в «Можно начать»/«Читаю». В «Подписчикам» попадают только книги с 🎁
    // в PostIcons. Остальные недоступные книги остаются в «Скоро».
    if (available > 0) {
      if (isCompletedByUser && hasLockedOrPaidChapters) {
        state = "waiting_new";
        visualProgress = 100;
        progressLabel = `${available} / ${available}`;
      } else if (isCompletedByUser && canBeCompleted && !hasFutureChapters) {
        state = "completed";
        visualProgress = 100;
        progressLabel = `${available} / ${available}`;
      } else if (historyItem && newCount > 0) {
        state = "new";
        visualProgress = safeHistoryIndex ? clampNumber((safeHistoryIndex / available) * 100, 0, 100) : 0;
        progressLabel = `${safeHistoryIndex || 0} / ${available}`;
      } else if (historyItem && safeHistoryIndex >= available) {
        state = canBeCompleted && !hasFutureChapters ? "completed" : "waiting_new";
        visualProgress = 100;
        progressLabel = `${available} / ${available}`;
      } else if (historyItem) {
        state = "reading";
        visualProgress = safeHistoryIndex ? clampNumber((safeHistoryIndex / available) * 100, 0, 100) : 0;
        progressLabel = `${safeHistoryIndex || 0} / ${available}`;
      } else {
        state = "start";
        visualProgress = 0;
        progressLabel = `0 / ${available}`;
      }
    } else if (isGiftSubscriptionNovel && !viewerHasSubscription && (!strictCrm || releasedSubscriptionChapters > 0)) {
      // Гость всегда видит 🎁 книгу только в разделе «Подписчикам», даже
      // если в Excel у неё были отмечены бесплатные главы.
      state = "subscription";
      visualProgress = 0;
      progressLabel = releasedSubscriptionChapters > 0 ? "По подписке" : "Ожидает глав";
    } else {
      // Нет ни одной реально читаемой главы для текущего пользователя.
      // Проектный статус (завершено/переводится/пауза) остаётся отдельным,
      // а карточка по доступности отправляется в самостоятельный раздел «Скоро».
      state = "soon";
      visualProgress = 0;
      progressLabel = "0 / 0";
    }

    if (accessRow) {
      // Для книг без реально читаемых глав счётчики вводят в заблуждение:
      // технические строки Chapters ещё не означают, что книгу можно открыть.
      accessRow.hidden = state === "soon";
      accessRow.setAttribute("aria-hidden", state === "soon" ? "true" : "false");
    }

    const isReadingSectionState = state === "new" || state === "reading" || state === "waiting_new";
    const showReadingProgress = isFavorite || isReadingSectionState;

    if (progressRow) {
      progressRow.hidden = !showReadingProgress;
      progressRow.setAttribute("aria-hidden", showReadingProgress ? "false" : "true");
    }

    if (progressFill) {
      progressFill.style.width = `${visualProgress}%`;
    }

    if (progressText) {
      progressText.textContent = progressLabel;
    }

    const currentChapterLabel = historyItem
      ? `На главе ${Number(historyItem.chapterIndex || 0) + 1}`
      : "";

    const configs = {
      new: ["is-new is-reading", "", `🔔 Новых глав · ${newCount}`, "state-new", "Читать новое", `/novel/${card.dataset.novelSlug || ""}`],
      reading: ["is-reading", "", currentChapterLabel, "state-reading", "Продолжить", `/chapter/${historyItem ? historyItem.chapterId : ""}`],
      waiting_new: ["is-reading is-waiting", "", "Жду главу", "state-waiting-new", "К оглавлению", `/novel/${card.dataset.novelSlug || ""}`],
      completed: ["is-finished", "", "Прочитано", "state-completed", "Перечитать", historyItem ? `/chapter/${historyItem.chapterId}` : `/novel/${card.dataset.novelSlug || ""}`],
      locked: ["is-locked", "", "", "state-locked", "К оглавлению", `/novel/${card.dataset.novelSlug || ""}`],
      subscription: ["is-locked is-subscription", "", "🎁 Доступ по подписке", "state-subscription", "Открыть", `/novel/${card.dataset.novelSlug || ""}`],
      soon: ["is-soon", "", "", "state-soon", "Скоро", `/novel/${card.dataset.novelSlug || ""}`],
      start: [
        "is-start",
        "",
        "",
        "state-start",
        "Начать читать",
        `/novel/${card.dataset.novelSlug || ""}`,
      ],
    };

    const config = configs[state] || configs.start;

    config[0].split(" ").forEach(function (cls) {
      if (cls) {
        card.classList.add(cls);
      }
    });

    card.dataset.cardActionHref = config[5] || card.dataset.cardHref || "";
    card.setAttribute("aria-label", `${config[4]}: ${card.dataset.novelTitle || card.dataset.title || "новелла"}`);

    const isSoonState = state === "soon" || state === "locked" || state === "subscription";

    if (projectStatusPill) {
      const originalStatus = projectStatusPill.dataset.projectStatus || projectStatus || "in_progress";
      const originalLabel = projectStatusPill.dataset.projectStatusLabel || "Переводится";
      projectStatusPill.textContent = state === "subscription" ? "По подписке" : (isSoonState ? "Скоро" : originalLabel);
      projectStatusPill.className = `library-stat-status status-${state === "subscription" ? "subscription" : (isSoonState ? "soon" : originalStatus)}`;
    }

    if (statePill) {
      const stateLabel = String(config[2] || "").trim();
      const shouldShowState = !isSoonState && Boolean(stateLabel);
      statePill.hidden = !shouldShowState;
      statePill.textContent = stateLabel;
      statePill.className = `library-card-state-pill ${config[3]}`;
      statePill.setAttribute("aria-hidden", shouldShowState ? "false" : "true");
    }

    if (button) {
      button.textContent = config[4];
      button.href = config[5];

      if (state === "soon") {
        button.classList.add("is-disabled-soft");
      }
    }

    return state;
  }

  function libraryTagValues(value) {
    return String(value || "").split(/[\n;,]+/).map(normalizeLibrarySearchText).filter(Boolean);
  }

  const LIBRARY_FORMAT_ALIASES = {
    "слэш": ["слэш", "slash", "bl", "бл", "яой", "даньмей", "данмэй"],
    "гет": ["гет", "het", "гетеро"],
    "джен": ["джен", "gen", "нет любовной линии"],
  };

  function getLibrarySearchIndex(card) {
    const cached = librarySearchIndex.get(card);
    if (cached) return cached;
    const tags = new Set(libraryTagValues(card.dataset.tags));
    const formats = new Set([...tags, ...libraryTagValues(card.dataset.relation)]);
    const source = [card.dataset.novelId, card.dataset.novelTitle, card.dataset.novelShort,
      card.dataset.title, card.dataset.description, card.dataset.tags,
      card.dataset.statusLabel, card.dataset.relation, card.dataset.originalTitle].join(" ");
    let haystack = normalizeLibrarySearchText(source);
    for (const [format, aliases] of Object.entries(LIBRARY_FORMAT_ALIASES)) {
      if (aliases.some(alias => formats.has(alias))) {
        formats.add(format);
        haystack += " " + aliases.join(" ");
      }
    }
    const wordsByLength = new Map();
    new Set(haystack.split(" ").filter(Boolean)).forEach(word => {
      if (!wordsByLength.has(word.length)) wordsByLength.set(word.length, []);
      wordsByLength.get(word.length).push(word);
    });
    const index = { haystack, tags, formats, wordsByLength };
    librarySearchIndex.set(card, index);
    return index;
  }

  function libraryCardHaystack(card) {
    return getLibrarySearchIndex(card).haystack;
  }

  function boundedLibraryDistance(left, right) {
    if (left === right) return 0;
    if (Math.abs(left.length - right.length) > 1) return 2;
    let previous = Array.from({ length: right.length + 1 }, function (_, index) { return index; });
    for (let row = 1; row <= left.length; row += 1) {
      const current = [row];
      let rowMinimum = row;
      for (let column = 1; column <= right.length; column += 1) {
        const value = Math.min(
          current[column - 1] + 1,
          previous[column] + 1,
          previous[column - 1] + (left[row - 1] === right[column - 1] ? 0 : 1)
        );
        current[column] = value;
        rowMinimum = Math.min(rowMinimum, value);
      }
      if (rowMinimum > 1) return 2;
      previous = current;
    }
    return previous[right.length];
  }

  function cardMatchesQuery(card, query) {
    const tokens = Array.isArray(query) ? query : normalizeLibrarySearchText(query).split(" ").filter(Boolean);
    if (!tokens.length) return true;
    const index = getLibrarySearchIndex(card);
    return tokens.every(function (token) {
      if (index.haystack.includes(token)) return true;
      if (token.length < 5) return false;
      for (let length = token.length - 1; length <= token.length + 1; length++) {
        if ((index.wordsByLength.get(length) || []).some(word => boundedLibraryDistance(word, token) <= 1)) return true;
      }
      return false;
    });
  }

  function cardMatchesFilterChip(card, chip) {
    const state = card.dataset.cardState || "";
    const isFavorite = card.dataset.isFavorite === "true" || card.classList.contains("is-favorite");
    if (!chip || chip === "all") return true;
    if (chip === "favorite") return isFavorite;
    if (chip === "hidden") return card.dataset.isHidden === "true";
    if (chip === "reading") return state === "reading" || state === "new" || state === "waiting_new";
    if (chip === "new") return state === "new";
    if (chip === "start") return state === "start";
    if (chip === "waiting") return state === "locked" || state === "soon" || state === "waiting_new";
    if (chip === "finished") return state === "completed";
    if (chip === "subscription") return state === "subscription";
    if (chip === "in_progress" || chip === "completed" || chip === "paused") return card.dataset.status === chip;
    if (chip === "free") return card.dataset.allFree === "true" || Number(card.dataset.freeChapters || 0) > 0;
    if (chip === "subscription_access") {
      const requiredRole = String(card.dataset.requiredRole || "guest").toLowerCase();
      return card.dataset.isGift === "true" || requiredRole === "traveler" || requiredRole === "keeper";
    }
    const index = getLibrarySearchIndex(card);
    const normalized = normalizeLibrarySearchText(chip);
    return libraryFilterGroup(chip) === "format"
      ? index.formats.has(normalized)
      : index.tags.has(normalized);
  }

  function compileLibraryFilter(filter) {
    const grouped = Object.create(null);
    (filter.chips || []).forEach(chip => {
      const group = libraryFilterGroup(chip);
      (grouped[group] || (grouped[group] = [])).push(chip);
    });
    return {grouped, tokens: normalizeLibrarySearchText(filter.query).split(" ").filter(Boolean)};
  }

  function evaluateLibraryFilter(card, compiled) {
    const queryMatches = cardMatchesQuery(card, compiled.tokens);
    const grouped = compiled.grouped;
    const failedGroups = queryMatches ? Object.keys(grouped).filter(group =>
      !grouped[group].some(chip => cardMatchesFilterChip(card, chip))) : [];
    return {queryMatches, failedGroups};
  }

  function matchesLibraryFacet(match, group) {
    return match.queryMatches && (match.failedGroups.length === 0 ||
      (match.failedGroups.length === 1 && match.failedGroups[0] === group));
  }

  function cardMatchesFilter(card, filter, ignoredGroup = "") {
    return matchesLibraryFacet(evaluateLibraryFilter(card, compileLibraryFilter(filter)), ignoredGroup);
  }

  function updateLibraryFilterFacetCounts(cards, filter, matches) {
    const selectedGroups = new Set(filter.chips.map(chip => libraryFilterGroup(chip)));
    const candidates = new Map();
    document.querySelectorAll("[data-filter-chip]").forEach(function (button) {
      const chip = String(button.dataset.filterChip || "");
      const group = button.dataset.filterGroup || libraryFilterGroup(chip);
      if (!candidates.has(group)) candidates.set(group, cards.filter(card => matchesLibraryFacet(matches.get(card), group)));
      let count = 0;
      candidates.get(group).forEach(function (card) {
        if (chip === "all" || cardMatchesFilterChip(card, chip)) count += 1;
      });
      let badge = button.querySelector("[data-filter-count]");
      if (!badge) {
        badge = document.createElement("span");
        badge.dataset.filterCount = "true";
        button.appendChild(badge);
      }
      if (badge.textContent !== String(count)) badge.textContent = String(count);
      const selected = chip === "all"
        ? !selectedGroups.has(group)
        : filter.chips.includes(chip);
      button.disabled = count === 0 && !selected;
      button.classList.toggle("is-unavailable", button.disabled);
    });
  }

  function sortCards(cards) {
    // Порядок библиотеки приходит из backend/Supabase. Пользовательские
    // сортировки удалены, чтобы интерфейс не переупорядочивал данные сам.
    cards.sort(function (a, b) {
      return Number(a.dataset.sortOrder || 0) - Number(b.dataset.sortOrder || 0);
    });
  }

  function cardStateWeight(state) {
    return {
      new: 1,
      reading: 2,
      waiting_new: 3,
      start: 4,
      locked: 5,
      soon: 6,
      completed: 7,
    }[state] || 99;
  }

  function updateSection(name, count) {
    const section = document.querySelector(`[data-library-section="${cssEscape(name)}"]`);
    const countElement = document.querySelector(`[data-section-count="${cssEscape(name)}"]`);

    if (countElement) {
      countElement.textContent = String(count);
    }

    if (section) {
      section.hidden = count === 0;
      section.classList.toggle("is-empty", count === 0);
      section.setAttribute("aria-hidden", count === 0 ? "true" : "false");
    }
  }

  function updateFilterApplyButton(knownCount) {
    const button = document.getElementById("libraryFilterApply");

    if (!button) {
      return;
    }

    if (typeof knownCount === "number") {
      button.textContent = `Показать ${formatNovelCount(knownCount)}`;
      return;
    }

    const visibleCards = document.querySelectorAll(
      '[data-section-list="favorite"] [data-library-novel-card], ' +
      '[data-section-list="reading"] [data-library-novel-card], ' +
      '[data-section-list="start"] [data-library-novel-card], ' +
      '[data-section-list="subscription"] [data-library-novel-card], ' +
      '[data-section-list="waiting"] [data-library-novel-card], ' +
      '[data-section-list="finished"] [data-library-novel-card], ' +
      '[data-section-list="hidden"] [data-library-novel-card]'
    );

    button.textContent = `Показать ${formatNovelCount(visibleCards.length)}`;
  }

  function renderLibraryContinuePanel(history, cards, readCounts) {
    const panel = document.getElementById("libraryContinuePanel");
    const list = document.getElementById("libraryContinueList");
    const clear = document.getElementById("libraryContinueClear");

    if (!panel || !list) {
      return;
    }

    const cardsByNovel = {};
    cards.forEach(function (card) {
      cardsByNovel[String(card.dataset.novelId || "")] = card;
    });

    const items = Array.isArray(history)
      ? history.slice().sort(function (a, b) { return Number(b.updatedAt || 0) - Number(a.updatedAt || 0); })
      : [];

    const visibleItems = items.filter(function (item) {
      const card = item && cardsByNovel[String(item.novelId)];
      return card && item.chapterId && card.dataset.isHidden !== "true" && Number(card.dataset.availableChapters || 0) > 0;
    }).slice(0, 3);

    let continuePanelHidden = false;
    try { continuePanelHidden = window.localStorage.getItem("zefirki_continue_panel_hidden") === "1"; } catch (error) {}
    panel.hidden = visibleItems.length === 0 || continuePanelHidden;
    if (clear) clear.hidden = visibleItems.length === 0;

    if (!visibleItems.length) {
      if (list.dataset.renderedHistory !== undefined) list.innerHTML = "";
      delete list.dataset.renderedHistory;
      return;
    }

    const markup = visibleItems.map(function (item, index) {
      const card = cardsByNovel[String(item.novelId)];
      const cover = item.coverUrl || card.dataset.novelCover || "";
      const title = card.dataset.novelShort || item.novelShort || item.novelTitle || card.dataset.novelTitle || "Новелла";
      const chapterTitle = item.chapterTitle || "Последняя открытая глава";
      const available = Number(card.dataset.availableChapters || 0);
      const chapterNumber = Number(item.chapterNumber || Number(item.chapterIndex || 0) + 1);
      const bookPercent = Math.max(0, Math.min(100, Number(item.bookProgressPercent ?? (available > 0 ? Math.round(((readCounts.get(String(item.novelId)) || 0) / available) * 100) : 0))));
      const chapterPercent = Math.max(0, Math.min(100, Number(item.chapterProgressPercent || Math.round(Number(item.scrollPosition || 0) * 100))));
      const progressText = item.progressLabel || (available > 0 ? `Глава ${Math.min(chapterNumber, available)} из ${available}` : `Глава ${chapterNumber}`);
      const lastRead = formatRelativeTime(item.updatedAt);
      const href = item.continueUrl || `/chapter/${item.chapterId}`;
      return `
        <a class="library-continue-card ${index === 0 ? "library-continue-card-primary" : ""}" href="${escapeHtml(href)}">
          <span class="library-continue-cover-wrap">
            ${cover ? `<img src="${escapeHtml(cover)}" alt="" aria-hidden="true" loading="lazy" decoding="async">` : `<span class="library-continue-cover-placeholder" aria-hidden="true">📖</span>`}
          </span>
          <span class="library-continue-copy">
            <span class="library-continue-title-line">
              <strong class="library-continue-title">${escapeHtml(title)}</strong>
              <span class="library-continue-chapter">${escapeHtml(chapterTitle)}</span>
            </span>
            <small class="library-continue-meta">${escapeHtml(progressText)}${chapterPercent > 0 ? ` · ${chapterPercent}% главы` : ""}${lastRead ? ` · ${lastRead}` : ""}</small>
            <span class="library-continue-progress-row" aria-hidden="true">
              <span class="library-continue-progress"><span style="width:${bookPercent}%"></span></span>
            </span>
          </span>
        </a>
      `;
    }).join("");
    if (list.dataset.renderedHistory !== markup) {
      list.dataset.renderedHistory = markup;
      list.innerHTML = markup;
    }

    if (clear) {
      clear.onclick = function () {
        try { window.localStorage.setItem("zefirki_continue_panel_hidden", "1"); } catch (error) {}
        panel.hidden = true;
      };
    }
  }

  function renderLibraryUpdateBanner(readingCards) {
    const banner = document.getElementById("libraryUpdateBanner");
    const text = document.getElementById("libraryUpdateText");
    const title = banner ? banner.querySelector(".library-update-title") : null;
    const link = document.getElementById("libraryUpdateLink");
    const close = document.getElementById("libraryUpdateClose");

    if (!banner || !text || !link) {
      return;
    }

    const newCards = readingCards
      .filter(function (card) { return card.dataset.cardState === "new"; })
      .sort(function (a, b) { return Number(b.dataset.newChaptersCount || 0) - Number(a.dataset.newChaptersCount || 0); });

    if (!newCards.length) {
      banner.hidden = true;
      return;
    }

    const totalNewChapters = newCards.reduce(function (sum, card) {
      return sum + Math.max(1, Number(card.dataset.newChaptersCount || 1));
    }, 0);
    const bannerSignature = newCards.map(function (card) {
      return [
        card.dataset.novelId || card.dataset.novelSlug || "novel",
        card.dataset.newChaptersCount || "1",
        card.dataset.availableChapters || "0",
        card.dataset.translatedChapters || "0",
      ].join(":");
    }).join("|");
    let dismissedSignature = "";
    try { dismissedSignature = window.localStorage.getItem("zefirki_update_banner_dismissed") || ""; } catch (error) {}
    if (bannerSignature && dismissedSignature === bannerSignature) {
      banner.hidden = true;
      return;
    }

    const firstCard = newCards[0];

    if (title) {
      title.textContent = `Новых глав · ${totalNewChapters} · Новелл · ${newCards.length}`;
    }
    text.textContent = "";
    link.href = firstCard.dataset.cardActionHref || `/novel/${firstCard.dataset.novelSlug || ""}`;
    banner.hidden = false;

    if (close) {
      close.onclick = function () {
        try { window.localStorage.setItem("zefirki_update_banner_dismissed", bannerSignature); } catch (error) {}
        banner.hidden = true;
      };
    }
  }

  function initNovelPageMeta() {
    const page = document.querySelector("[data-novel-page]");
    if (!page) return;
    const novelId = page.dataset.novelId;
    if (!novelId) return;
    const cover = document.querySelector(".title-cover");
    const meta = readJson(STORAGE_KEYS.novelMeta, {});
    meta[novelId] = { novelId, novelSlug: page.dataset.novelSlug || "", novelTitle: page.dataset.novelTitle || "", coverUrl: cover && cover.tagName === "IMG" ? cover.getAttribute("src") || "" : "" };
    writeJson(STORAGE_KEYS.novelMeta, meta);
  }


  function trimChapterCache(cache) {
    const entries = Object.entries(cache || {})
      .filter(function ([, value]) { return value && value.chapterId && value.html; })
      .sort(function (a, b) { return Number(b[1].savedAt || 0) - Number(a[1].savedAt || 0); })
      .slice(0, 12);
    return Object.fromEntries(entries);
  }

  function safeCachedChapterHtml(html) {
    const template = document.createElement("template");
    template.innerHTML = String(html || "");
    template.content.querySelectorAll("script, iframe, object, embed, form, input, button").forEach(function (node) {
      node.remove();
    });
    template.content.querySelectorAll("*").forEach(function (node) {
      Array.from(node.attributes).forEach(function (attribute) {
        const name = attribute.name.toLowerCase();
        const value = String(attribute.value || "").trim().toLowerCase();
        if (name.startsWith("on") || value.startsWith("javascript:")) {
          node.removeAttribute(attribute.name);
        }
      });
    });
    return template.innerHTML;
  }

  function initChapterContentCache() {
    // v20: never serve persistent HTML past a subscription or CRM flag change.
    // History, position and reader preferences remain untouched.
    try {
      const prefix = STORAGE_KEYS.chapterCache;
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const key = localStorage.key(i);
        if (key === prefix || (key && key.startsWith(prefix + ":"))) localStorage.removeItem(key);
      }
    } catch (_) {}
    window.addEventListener("pageshow", function (event) {
      if (event.persisted && document.querySelector("[data-chapter-page]")) {
        document.querySelector("[data-cache-chapter-content]")?.setAttribute("hidden", "");
        window.location.reload();
      }
    });
  }

  function initChapterProgress() {
    const page = document.querySelector("[data-chapter-page]");
    if (!page || page.dataset.isLocked === "true") return;
    const loadError = document.querySelector("[data-chapter-load-error]");
    if (loadError && document.querySelector("[data-chapter-cached-note]")?.hidden !== false) return;
    const novelId = page.dataset.novelId;
    const chapterId = page.dataset.chapterId;
    if (!novelId || !chapterId) return;
    const meta = readJson(STORAGE_KEYS.novelMeta, {});
    const novelMeta = meta[novelId] || {};
    const existing = cachedChapterPosition(novelId, chapterId);

    const makeItem = function () {
      const doc = document.documentElement;
      const maxScroll = Math.max(1, doc.scrollHeight - window.innerHeight);
      const progressItems = Array.from(document.querySelectorAll("[data-chapter-progress-item], [data-current-chapter-progress-root], [data-chapter-infinite-item]"));
      const currentVisible = progressItems.reduce(function (best, element) {
        const rect = element.getBoundingClientRect();
        if (rect.bottom <= 96 || rect.top >= window.innerHeight) return best;
        const score = Math.abs(rect.top - window.innerHeight * 0.28);
        if (!best || score < best.score) return { element: element, score: score };
        return best;
      }, null);
      const source = currentVisible && currentVisible.element ? currentVisible.element : page;
      const sourceChapterId = source.dataset.chapterId || chapterId;
      const sourceChapterIndex = Number(source.dataset.chapterIndex || page.dataset.chapterIndex || 0);
      const sourceAvailable = Number(source.dataset.availableChapters || page.dataset.availableChapters || 0);
      return {
        novelId: source.dataset.novelId || novelId,
        novelSlug: source.dataset.novelSlug || page.dataset.novelSlug || novelMeta.novelSlug || "",
        novelTitle: source.dataset.novelShortTitle || page.dataset.novelShortTitle || source.dataset.novelTitle || page.dataset.novelTitle || novelMeta.novelShort || novelMeta.novelTitle || "",
        novelShort: source.dataset.novelShortTitle || page.dataset.novelShortTitle || novelMeta.novelShort || "",
        coverUrl: novelMeta.coverUrl || "",
        chapterId: sourceChapterId,
        chapterTitle: source.dataset.chapterTitle || page.dataset.chapterTitle || "",
        chapterIndex: sourceChapterIndex,
        chapterNumber: sourceChapterIndex + 1,
        availableChapters: sourceAvailable,
        progressLabel: sourceAvailable > 0 ? `Глава ${Math.min(sourceChapterIndex + 1, sourceAvailable)} из ${sourceAvailable}` : `Глава ${sourceChapterIndex + 1}`,
        scrollPosition: source === page
          ? Math.max(0, Math.min(1, window.scrollY / maxScroll))
          : Math.max(0, Math.min(1, (window.innerHeight - source.getBoundingClientRect().top) / Math.max(1, source.getBoundingClientRect().height))),
        scrollPositionPx: Math.max(0, Math.round(source === page ? window.scrollY : -source.getBoundingClientRect().top)),
        updatedAt: Date.now(),
        continueUrl: `/chapter/${encodeURIComponent(String(sourceChapterId))}`,
      };
    };

    if (existing && Number(existing.scrollPosition) > 0 && !window.ZEFIRKI_READER_INTERACTED) {
      requestAnimationFrame(function () {
        if (window.ZEFIRKI_READER_INTERACTED) return;
        const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
        const root = document.querySelector("[data-current-chapter-progress-root]");
        const top = root ? window.scrollY + root.getBoundingClientRect().top + Math.max(0, root.offsetHeight - window.innerHeight) * Number(existing.scrollPosition) : maxScroll * Number(existing.scrollPosition);
        window.scrollTo({ top, behavior: "auto" });
      });
    }

    // The continuous reader owns progress when its chapter root is present.
    if (document.querySelector("[data-current-chapter-progress-root]")) return;
    let localScrollTimer = null;
    let serverScrollTimer = null;
    const persist = function () {
      const item = makeItem();
      clearTimeout(localScrollTimer);
      localScrollTimer = setTimeout(function () {
        saveReadingHistoryItem(item, { sync: false });
      }, 500);

      if (!serverScrollTimer) {
        serverScrollTimer = setTimeout(function () {
          serverScrollTimer = null;
          saveReadingHistoryItem(makeItem(), { sync: true });
        }, 10000);
      }
    };
    window.addEventListener("scroll", persist, { passive: true });
    window.addEventListener("pagehide", function () { saveReadingHistoryItem(makeItem(), { sync: true }); });
  }

  function initChapterScrollProgress() {
    const page = document.querySelector("[data-chapter-page]");
    const bar = document.querySelector("[data-chapter-scroll-progress-bar]");
    if (!page || !bar || page.dataset.isLocked === "true") return;

    let ticking = false;
    const update = function () {
      const doc = document.documentElement;
      const maxScroll = Math.max(1, doc.scrollHeight - window.innerHeight);
      const root = document.querySelector("[data-current-chapter-progress-root]") || document.querySelector(".chapter-content-shell");
      const progress = root && window.ZEFIRKI_SECTION_PROGRESS ? window.ZEFIRKI_SECTION_PROGRESS(root) : window.scrollY / maxScroll;
      const percent = clampNumber(progress * 100, 0, 100);
      bar.style.width = `${percent}%`;
      ticking = false;
    };
    const requestUpdate = function () {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", requestUpdate, { passive: true });
    window.addEventListener("resize", requestUpdate, { passive: true });
  }

  function readerScrollBehavior() {
    return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
  }

  function initReaderFloatingControls() {
    const page = document.querySelector("[data-chapter-page]");
    const controls = document.querySelector("[data-reader-floating-controls]");
    if (!page || !controls || page.dataset.isLocked === "true") return;

    const upButton = controls.querySelector("[data-scroll-up]");
    const downButton = controls.querySelector("[data-scroll-down]");

    const scrollByPage = function (direction) {
      const distance = Math.max(260, Math.round(window.innerHeight * 0.82));
      window.scrollBy({ top: direction * distance, behavior: readerScrollBehavior() });
    };

    if (upButton) {
      upButton.addEventListener("click", function () {
        if (window.scrollY <= Math.max(80, window.innerHeight * 0.18)) {
          window.scrollTo({ top: 0, behavior: readerScrollBehavior() });
          return;
        }
        scrollByPage(-1);
      });
    }

    if (downButton) {
      downButton.addEventListener("click", function () {
        scrollByPage(1);
      });
    }

    let ticking = false;
    const update = function () {
      ticking = false;
      const doc = document.documentElement;
      const maxScroll = Math.max(1, doc.scrollHeight - window.innerHeight);
      const progress = clampNumber(window.scrollY / maxScroll, 0, 1);
      controls.classList.toggle("reader-floating-controls-at-top", progress < 0.02);
      controls.classList.toggle("reader-floating-controls-at-bottom", progress > 0.98);
    };
    const requestUpdate = function () {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(update);
    };

    update();
    window.addEventListener("scroll", requestUpdate, { passive: true });
    window.addEventListener("resize", requestUpdate, { passive: true });
  }


  function setReaderSetting(name, value) {
    const current = getSettings();
    current[name] = String(value);
    saveSettings(current);
    applySettings();
    fillSettingsInputs(getSettings());
    updateReaderQuickSettingsState();
  }

  function readerSettingLabel(name, value) {
    const labels = {
      readerTheme: { auto: "Как в приложении", cream: "Кремовая", white: "Белая", sepia: "Сепия", dark: "Тёмная" },
      readerWidth: { comfort: "Комфорт", full: "Шире", wide: "Макс." },
      textAlign: { left: "Слева", justify: "По ширине" },
      lineHeight: { "1.1": "Мини", "1.2": "Очень плотно", "1.3": "Плотно", "1.45": "Норма", "1.6": "Свободно", "1.75": "Воздух", "1.9": "Макс." },
      paragraphSpacing: { "0": "0", "2": "2", "4": "4", "8": "8", "12": "12", "16": "16", "20": "20", "24": "24" },
    };
    return (labels[name] && labels[name][String(value)]) || String(value);
  }

  function createReaderSegment(name, values) {
    return values.map(function (value) {
      return `<button class="reader-quick-option" type="button" data-reader-setting="${escapeHtml(name)}" data-reader-value="${escapeHtml(value)}">${escapeHtml(readerSettingLabel(name, value))}</button>`;
    }).join("");
  }

  function ensureReaderQuickSettingsPanel() {
    let panel = document.querySelector("[data-reader-quick-settings]");
    if (panel) return panel;

    panel = document.createElement("aside");
    panel.className = "reader-quick-settings reader-quick-settings-v2";
    panel.dataset.readerQuickSettings = "true";
    panel.hidden = true;
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "false");
    panel.setAttribute("aria-label", "Настройки чтения");
    panel.innerHTML = `
      <div class="reader-quick-settings-card reader-settings-card-v2">
        <div class="reader-settings-drag" aria-hidden="true"></div>
        <div class="reader-quick-settings-head reader-settings-head-v2">
          <div>
            <div class="reader-quick-title">Настройки</div>
            <div class="reader-quick-subtitle">Чтение и интерфейс</div>
          </div>
          <button class="reader-quick-close reader-settings-close-v2" type="button" data-reader-quick-close aria-label="Закрыть настройки">×</button>
        </div>

        <div class="reader-settings-tabs-v2" role="tablist" aria-label="Разделы настроек">
          <button class="reader-settings-tab-v2 is-active" type="button" data-reader-settings-tab="reader" role="tab" aria-selected="true">Читалка</button>
          <button class="reader-settings-tab-v2" type="button" data-reader-settings-tab="global" role="tab" aria-selected="false">Приложение</button>
        </div>

        <div class="reader-settings-pane-v2 is-active" data-reader-settings-pane="reader">
          <section class="reader-settings-section-v2">
            <div class="reader-settings-section-head-v2">
              <span>Размер текста</span>
              <strong data-reader-font-value>16</strong>
            </div>
            <div class="reader-font-control-v2">
              <button type="button" data-reader-font-step="-1" aria-label="Уменьшить шрифт">A−</button>
              <div class="reader-font-track-v2" aria-hidden="true"><span data-reader-font-track></span></div>
              <button type="button" data-reader-font-step="1" aria-label="Увеличить шрифт">A+</button>
            </div>
          </section>

          <section class="reader-settings-section-v2">
            <div class="reader-settings-section-head-v2"><span hidden>Фон главы</span></div>
            <div class="reader-choice-grid-v2 reader-choice-grid-4-v2">
              ${createReaderSegment("readerTheme", ["auto", "cream", "white", "sepia", "dark"])}
            </div>
          </section>

          <section class="reader-settings-section-v2">
            <div class="reader-settings-section-head-v2"><span>Ширина текста</span></div>
            <div class="reader-choice-grid-v2 reader-choice-grid-3-v2">
              ${createReaderSegment("readerWidth", ["comfort", "full", "wide"])}
            </div>
          </section>

          <section class="reader-settings-section-v2">
            <div class="reader-settings-section-head-v2"><span>Воздух между строками</span></div>
            <div class="reader-choice-grid-v2 reader-choice-grid-4-v2">
              ${createReaderSegment("lineHeight", ["1.1", "1.2", "1.3", "1.45", "1.6", "1.75", "1.9"])}
            </div>
          </section>

          <section class="reader-settings-section-v2">
            <div class="reader-settings-section-head-v2"><span>Абзацы</span></div>
            <div class="reader-choice-grid-v2 reader-choice-grid-4-v2">
              ${createReaderSegment("paragraphSpacing", ["0", "2", "4", "8", "12", "16", "20", "24"])}
            </div>
          </section>

          <section class="reader-settings-section-v2">
            <div class="reader-settings-section-head-v2"><span>Выравнивание</span></div>
            <div class="reader-choice-grid-v2 reader-choice-grid-2-v2">
              ${createReaderSegment("textAlign", ["left", "justify"])}
            </div>
          </section>
        </div>

        <div class="reader-settings-pane-v2" data-reader-settings-pane="global">
          <section class="reader-settings-section-v2">
            <div class="reader-settings-section-head-v2"><span>Тема приложения</span></div>
            <div class="reader-choice-grid-v2 reader-choice-grid-3-v2">
              <button class="reader-quick-option" type="button" data-global-setting="siteTheme" data-global-value="light">Светлая</button>
              <button class="reader-quick-option" type="button" data-global-setting="siteTheme" data-global-value="system">Системная</button>
              <button class="reader-quick-option" type="button" data-global-setting="siteTheme" data-global-value="dark">Тёмная</button>
            </div>
          </section>

          <section class="reader-settings-section-v2">
            <div class="reader-settings-section-head-v2"><span>Плотность интерфейса</span></div>
            <div class="reader-choice-grid-v2 reader-choice-grid-3-v2">
              <button class="reader-quick-option" type="button" data-global-setting="appSize" data-global-value="compact">Плотно</button>
              <button class="reader-quick-option" type="button" data-global-setting="appSize" data-global-value="normal">Норма</button>
              <button class="reader-quick-option" type="button" data-global-setting="appSize" data-global-value="large">Крупно</button>
            </div>
          </section>

          <section class="reader-settings-section-v2">
            <div class="reader-settings-section-head-v2"><span>Акцент</span></div>
            <div class="reader-choice-grid-v2 reader-choice-grid-5-v2 reader-accent-grid-v2">
              <button class="reader-quick-option reader-accent-option" type="button" data-global-setting="accentColor" data-global-value="#ff6a00"><span style="--swatch:#ff6a00"></span>Оранж</button>
              <button class="reader-quick-option reader-accent-option" type="button" data-global-setting="accentColor" data-global-value="#ec4899"><span style="--swatch:#ec4899"></span>Розовый</button>
              <button class="reader-quick-option reader-accent-option" type="button" data-global-setting="accentColor" data-global-value="#8b5cf6"><span style="--swatch:#8b5cf6"></span>Фиолет</button>
              <button class="reader-quick-option reader-accent-option" type="button" data-global-setting="accentColor" data-global-value="#0ea5e9"><span style="--swatch:#0ea5e9"></span>Синий</button>
              <button class="reader-quick-option reader-accent-option" type="button" data-global-setting="accentColor" data-global-value="#10b981"><span style="--swatch:#10b981"></span>Зелёный</button>
            </div>
          </section>

          <section class="reader-settings-section-v2">
            <div class="reader-settings-section-head-v2"><span>Панель чтения</span></div>
            <div class="reader-choice-grid-v2 reader-choice-grid-2-v2">
              <button class="reader-quick-option" type="button" data-reader-controls-choice="show">Показывать</button>
              <button class="reader-quick-option" type="button" data-reader-controls-choice="hide">Скрывать</button>
            </div>
          </section>
        </div>

        <div class="reader-quick-footer reader-settings-footer-v2">
          <button type="button" class="reader-quick-reset" data-reader-quick-reset>Сбросить</button>
        </div>
      </div>`;
    document.body.appendChild(panel);
    return panel;
  }

    function updateReaderQuickSettingsState() {
    const panel = document.querySelector("[data-reader-quick-settings]");
    if (!panel) return;
    const settings = getSettings();
    const font = clampNumber(Number(settings.fontSize || DEFAULT_SETTINGS.fontSize), 4, 22);
    const fontValue = panel.querySelector("[data-reader-font-value]");
    if (fontValue) fontValue.textContent = String(font);
    const track = panel.querySelector("[data-reader-font-track]");
    if (track) track.style.width = `${((font - 4) / 18) * 100}%`;

    panel.querySelectorAll("[data-reader-setting]").forEach(function (button) {
      const name = button.dataset.readerSetting;
      const currentValue = String(settings[name] || DEFAULT_SETTINGS[name] || "");
      const active = currentValue === String(button.dataset.readerValue || "");
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", active ? "true" : "false");
    });

    panel.querySelectorAll("[data-global-setting]").forEach(function (button) {
      const name = button.dataset.globalSetting;
      const currentValue = String(settings[name] || DEFAULT_SETTINGS[name] || "").toLowerCase();
      const targetValue = String(button.dataset.globalValue || "").toLowerCase();
      const active = currentValue === targetValue;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", active ? "true" : "false");
    });

    let hidden = false;
    try { hidden = window.localStorage.getItem(STORAGE_KEYS.readerControlsHidden) === "1"; } catch (error) {}
    panel.querySelectorAll("[data-reader-controls-choice]").forEach(function (button) {
      const active = (button.dataset.readerControlsChoice === "hide") === hidden;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", active ? "true" : "false");
    });
  }

    function openReaderQuickSettings(panel, toggle) {
    panel.hidden = false;
    document.body.classList.add("reader-quick-settings-open");
    if (toggle) toggle.setAttribute("aria-expanded", "true");
    updateReaderQuickSettingsState();
    const first = panel.querySelector("button");
    if (first) window.setTimeout(function () { first.focus({ preventScroll: true }); }, 30);
  }

  function closeReaderQuickSettings(panel, toggle) {
    panel.hidden = true;
    document.body.classList.remove("reader-quick-settings-open");
    if (toggle) toggle.setAttribute("aria-expanded", "false");
  }

  function initReaderQuickSettings() {
    const page = document.querySelector("[data-chapter-page]");
    const controls = document.querySelector("[data-reader-floating-controls]");
    if (!page || !controls || page.dataset.isLocked === "true") return;

    let toggle = controls.querySelector("[data-reader-settings-toggle]");
    if (!toggle) {
      toggle = document.createElement("button");
      toggle.className = "reader-floating-button reader-settings-toggle";
      toggle.type = "button";
      toggle.dataset.readerSettingsToggle = "true";
      toggle.setAttribute("aria-label", "Настройки чтения");
      toggle.setAttribute("aria-expanded", "false");
      toggle.title = "Настройки чтения";
      toggle.textContent = "Aa";
      controls.appendChild(toggle);
    }

    const panel = ensureReaderQuickSettingsPanel();
    updateReaderQuickSettingsState();

    function selectReaderSettingsTab(name) {
      panel.querySelectorAll("[data-reader-settings-tab]").forEach(function (tab) {
        const active = tab.dataset.readerSettingsTab === name;
        tab.classList.toggle("is-active", active);
        tab.setAttribute("aria-selected", active ? "true" : "false");
      });
      panel.querySelectorAll("[data-reader-settings-pane]").forEach(function (pane) {
        pane.classList.toggle("is-active", pane.dataset.readerSettingsPane === name);
      });
      try { window.localStorage.setItem(STORAGE_KEYS.globalSettingsOpenTab, name); } catch (error) {}
    }

    try {
      selectReaderSettingsTab(window.localStorage.getItem(STORAGE_KEYS.globalSettingsOpenTab) || "reader");
    } catch (error) {
      selectReaderSettingsTab("reader");
    }

    toggle.addEventListener("click", function () {
      if (panel.hidden) {
        openReaderQuickSettings(panel, toggle);
      } else {
        closeReaderQuickSettings(panel, toggle);
      }
    });

    panel.querySelector("[data-reader-quick-close]")?.addEventListener("click", function () {
      closeReaderQuickSettings(panel, toggle);
      toggle.focus({ preventScroll: true });
    });

    panel.querySelectorAll("[data-reader-settings-tab]").forEach(function (tab) {
      tab.addEventListener("click", function () { selectReaderSettingsTab(tab.dataset.readerSettingsTab || "reader"); });
    });

    panel.querySelectorAll("[data-reader-setting]").forEach(function (button) {
      button.addEventListener("click", function () {
        setReaderSetting(button.dataset.readerSetting, button.dataset.readerValue);
      });
    });

    panel.querySelectorAll("[data-global-setting]").forEach(function (button) {
      button.addEventListener("click", function () {
        const current = getSettings();
        current[button.dataset.globalSetting] = button.dataset.globalValue;
        saveSettings(current);
        applySettings();
        fillSettingsInputs(getSettings());
        updateReaderQuickSettingsState();
      });
    });

    panel.querySelectorAll("[data-reader-controls-choice]").forEach(function (button) {
      button.addEventListener("click", function () {
        const hidden = button.dataset.readerControlsChoice === "hide";
        document.body.classList.toggle("reader-controls-hidden", hidden);
        const floating = document.querySelector("[data-reader-floating-controls]");
        if (floating) floating.setAttribute("aria-hidden", hidden ? "true" : "false");
        const visibilityToggle = document.querySelector("[data-reader-controls-visibility-toggle]");
        if (visibilityToggle) {
          visibilityToggle.setAttribute("aria-pressed", hidden ? "true" : "false");
          visibilityToggle.setAttribute("aria-label", hidden ? "Показать панель чтения" : "Скрыть панель чтения");
          visibilityToggle.textContent = hidden ? "☰" : "×";
          visibilityToggle.classList.toggle("is-cross-icon", !hidden);
        }
        try { window.localStorage.setItem(STORAGE_KEYS.readerControlsHidden, hidden ? "1" : "0"); } catch (error) {}
        updateReaderQuickSettingsState();
      });
    });

    panel.querySelectorAll("[data-reader-font-step]").forEach(function (button) {
      button.addEventListener("click", function () {
        const settings = getSettings();
        const next = clampNumber(Number(settings.fontSize || DEFAULT_SETTINGS.fontSize) + Number(button.dataset.readerFontStep || 0), 4, 22);
        setReaderSetting("fontSize", next);
      });
    });

    panel.querySelector("[data-reader-quick-reset]")?.addEventListener("click", function () {
      const current = getSettings();
      ["readerTheme", "readerWidth", "fontSize", "lineHeight", "paragraphSpacing", "textAlign", "siteTheme", "appSize", "accentColor"].forEach(function (key) {
        current[key] = DEFAULT_SETTINGS[key];
      });
      saveSettings(current);
      applySettings();
      fillSettingsInputs(getSettings());
      updateReaderQuickSettingsState();
    });

    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && !panel.hidden) {
        closeReaderQuickSettings(panel, toggle);
        toggle.focus({ preventScroll: true });
      }
    });

    document.addEventListener("click", function (event) {
      if (panel.hidden) return;
      if (panel.contains(event.target) || toggle.contains(event.target)) return;
      closeReaderQuickSettings(panel, toggle);
    }, true);
  }

    function initReaderControlsVisibilityToggle() {
    const page = document.querySelector("[data-chapter-page]");
    const controls = document.querySelector("[data-reader-floating-controls]");

    if (!page || !controls || page.dataset.isLocked === "true") return;

    let toggle = document.querySelector("[data-reader-controls-visibility-toggle]");

    if (!toggle) {
      toggle = document.createElement("button");
      toggle.className = "reader-controls-visibility-toggle";
      toggle.type = "button";
      toggle.dataset.readerControlsVisibilityToggle = "true";
      toggle.setAttribute("aria-controls", "readerFloatingControls");
      toggle.setAttribute("aria-label", "Скрыть панель чтения");
      document.body.appendChild(toggle);
    }

    controls.id = controls.id || "readerFloatingControls";

    const apply = function (hidden) {
      document.body.classList.toggle("reader-controls-hidden", hidden);
      controls.setAttribute("aria-hidden", hidden ? "true" : "false");
      toggle.setAttribute("aria-pressed", hidden ? "true" : "false");
      toggle.setAttribute("aria-label", hidden ? "Показать панель чтения" : "Свернуть панель чтения");
      toggle.textContent = hidden ? "☰" : "×";
      toggle.classList.toggle("is-cross-icon", !hidden);
    };

    // Every fresh chapter opens with controls visible. v156 binds the single
    // close/open handler to this toggle, so there is no double toggle.
    try { window.localStorage.removeItem(STORAGE_KEYS.readerControlsHidden); } catch (error) {}
    apply(false);
  }

  function initChapterRetry() {
    document.querySelectorAll("[data-chapter-retry]").forEach(function (button) {
      button.addEventListener("click", function () {
        window.location.reload();
      });
    });
  }

  function saveReadingHistoryItem(item, options = {}) {
    storeChapterPosition(item);
    if (Number(item.scrollPosition || 0) >= 0.9) saveReadChapter(item.chapterId);
    const history = readJson(STORAGE_KEYS.readingHistory, []);
    const nextHistory = history.filter((entry) => String(entry.novelId) !== String(item.novelId)).concat(item).slice(-50);
    writeJson(STORAGE_KEYS.readingHistory, nextHistory);
    try { window.localStorage.removeItem("zefirki_continue_panel_hidden"); } catch (error) {}
    if (options.sync !== false) {
      saveProgressToServer(item, readJson(STORAGE_KEYS.readChapters, [])).catch(console.warn);
    }
  }

  function saveReadChapter(chapterId) {
    const ids = readJson(STORAGE_KEYS.readChapters, []);
    if (!ids.includes(String(chapterId))) ids.push(String(chapterId));
    writeJson(STORAGE_KEYS.readChapters, ids.slice(-3000));
  }

  function getNewChapterCount(novelId, lastKnownAvailableChapters) {
    const card = document.querySelector(`[data-library-novel-card][data-novel-id="${cssEscape(String(novelId))}"]`);
    if (!card) return 0;
    const currentAvailable = Number(card.dataset.availableChapters || 0);
    const previousAvailable = Number(lastKnownAvailableChapters || 0);
    if (!currentAvailable || !previousAvailable) return 0;
    return Math.max(0, currentAvailable - previousAvailable);
  }

  function initNovelReadButton() {
    const page = document.querySelector("[data-novel-page]");
    const button = document.getElementById("novelReadButton");
    const hint = document.getElementById("novelReadHint");
    const label = button?.querySelector("[data-read-label]");
    const compactHint = button?.querySelector("[data-compact-read-hint]");
    if (!page || !button) return;

    const item = readJson(STORAGE_KEYS.readingHistory, []).find((entry) =>
      String(entry.novelId) === String(page.dataset.novelId)
    );

    if (item && item.chapterId && Array.from(page.querySelectorAll(".chapter-row-available[data-chapter-row]")).some(row => String(row.dataset.chapterId) === String(item.chapterId))) {
      button.href = `/chapter/${item.chapterId}`;
      (label || button).textContent = "Продолжить чтение";

      if (hint) {
        const available = Number(item.availableChapters || page.dataset.availableChapters || 0);
        const current = Math.max(1, Number(item.chapterIndex || 0) + 1);
        hint.textContent = available > 0 ? `Глава ${current} из ${available}` : `Глава ${current}`;
        hint.hidden = false;
        if (compactHint) { compactHint.textContent = hint.textContent; compactHint.hidden = false; }
      }
      return;
    }

    const firstAvailable = document.querySelector("[data-chapter-row]:not(.chapter-row-locked)");
    if (firstAvailable && firstAvailable.dataset.chapterId) {
      button.href = `/chapter/${firstAvailable.dataset.chapterId}`;
    }
    (label || button).textContent = "Начать читать";
    if (compactHint) compactHint.hidden = true;

    if (hint) {
      hint.textContent = "";
      hint.hidden = true;
    }
  }

  function countReadForNovel(novelId, readIds) {
    return new Set((Array.isArray(readIds) ? readIds : []).map(String)
      .filter(id => id.startsWith(String(novelId) + "-"))).size;
  }

  function initNovelReadingProgress() {
    const page = document.querySelector("[data-novel-page]");
    const block = document.querySelector("[data-novel-reading-progress]");
    if (!page || !block) return;

    const item = readJson(STORAGE_KEYS.readingHistory, []).find((entry) =>
      String(entry.novelId) === String(page.dataset.novelId)
    );

    if (!item && !window.matchMedia("(max-width: 600px)").matches) {
      block.hidden = true;
      return;
    }

    const available = Math.max(0, Number(page.dataset.availableChapters || item?.availableChapters || 0));
    const readIds = new Set(readJson(STORAGE_KEYS.readChapters, []).map(String));
    const current = Math.min(available, Array.from(document.querySelectorAll(".chapter-row-available[data-chapter-row]")).filter(row => readIds.has(String(row.dataset.chapterId))).length);
    const percent = available > 0 ? Math.min(100, Math.round((current / available) * 100)) : 0;
    const bar = block.querySelector("[data-novel-reading-progress-bar]");
    const text = block.querySelector("[data-novel-reading-progress-text]");

    const compact = window.matchMedia("(max-width: 600px)").matches;
    const total = compact ? Math.max(current, Number(page.dataset.totalChapters || available)) : available;
    if (bar) bar.style.width = `${total > 0 ? Math.min(100, Math.round(current / total * 100)) : percent}%`;
    if (text) text.textContent = total > 0 ? `${current} / ${total}` : `${current}`;
    block.hidden = false;
  }

  function initReadChapterMarks() {
    const readIds = new Set(readJson(STORAGE_KEYS.readChapters, []).map(String));
    const page = document.querySelector("[data-novel-page]");
    const historyItem = page ? readJson(STORAGE_KEYS.readingHistory, []).find(entry => String(entry.novelId) === String(page.dataset.novelId)) : null;
    document.querySelectorAll("[data-chapter-row]").forEach(function (row) {
      const chapterId = String(row.dataset.chapterId || "");
      row.classList.toggle("chapter-row-read", readIds.has(chapterId));
      const current = Boolean(historyItem && String(historyItem.chapterId) === chapterId);
      row.classList.toggle("chapter-row-current", current);
      if (current) row.setAttribute("aria-current", "page");
      else row.removeAttribute("aria-current");
    });
  }

  function initCollapsibleDescription() {
    document.querySelectorAll("[data-collapsible-description]").forEach(function (block) {
      const content = block.querySelector(".collapsible-description-content");
      const button = block.querySelector("[data-description-toggle]");
      if (!content || !button) return;

      const extra = content.querySelector("[data-description-extra]");
      const updateButtonState = function () {
        if (extra) extra.hidden = !block.classList.contains("is-expanded");
        const collapsedHeight = content.clientHeight;
        const fullHeight = content.scrollHeight;
        const hasOverflow = fullHeight > collapsedHeight + 2;

        if (!extra && !hasOverflow && !block.classList.contains("is-expanded")) {
          button.hidden = true;
          block.classList.add("is-expanded");
          button.setAttribute("aria-expanded", "true");
          return;
        }

        button.hidden = false;
        const expanded = block.classList.contains("is-expanded");
        button.textContent = expanded ? "Свернуть" : "Ещё";
        button.setAttribute("aria-expanded", expanded ? "true" : "false");
      };

      button.setAttribute("aria-controls", content.id || "novelDescriptionContent");
      if (!content.id) content.id = "novelDescriptionContent";

      button.addEventListener("click", function (event) {
        event.preventDefault();
        event.stopPropagation();
        block.classList.toggle("is-expanded");
        updateButtonState();
      });

      requestAnimationFrame(updateButtonState);
      window.addEventListener("load", updateButtonState, { once: true });
    });
  }

  function initPaidChapterReveal() {
    const button = document.querySelector("[data-paid-toggle]");
    if (!button) return;
    button.addEventListener("click", function () {
      document.querySelectorAll("[data-paid-extra]").forEach(function (row) { row.hidden = false; requestAnimationFrame(function () { row.classList.add("paid-chapter-extra-open"); }); });
      document.querySelector("[data-paid-fade]")?.remove();
    });
  }


  function initChapterJumpButtons() {
    document.querySelectorAll("[data-chapter-jump]").forEach(function (button) {
      button.addEventListener("click", function () {
        const targetId = button.dataset.chapterJump === "end" ? "chapterListEnd" : "chapterListStart";
        const target = document.getElementById(targetId);
        if (!target) return;
        target.scrollIntoView({ behavior: readerScrollBehavior(), block: button.dataset.chapterJump === "end" ? "end" : "start" });
      });
    });
  }

  function initChapterSortToggle() {
    const button = document.querySelector("[data-chapter-sort-toggle]");
    const list = document.querySelector("[data-chapter-list]");

    if (!button || !list) {
      return;
    }

    const label = button.querySelector("[data-chapter-sort-label]");

    button.addEventListener("click", function () {
      const currentOrder = button.dataset.sortOrder === "desc" ? "desc" : "asc";
      const nextOrder = currentOrder === "asc" ? "desc" : "asc";

      button.dataset.sortOrder = nextOrder;

      if (label) {
        label.textContent = nextOrder === "asc"
          ? "Сортировка: по порядку"
          : "Сортировка: новые сверху";
      }

      sortChapterList(list, nextOrder);
    });
  }

  function sortChapterList(list, order) {
    const fade = list.querySelector("[data-paid-fade]");
    const listEnd = list.querySelector(".chapter-list-end");
    const rows = Array.from(list.querySelectorAll("[data-chapter-row]"));
    const volumeHeaders = Array.from(list.querySelectorAll("[data-volume-header]"));

    rows.sort(function (a, b) {
      const aValue = Number(a.dataset.sortValue || 0);
      const bValue = Number(b.dataset.sortValue || 0);

      return order === "asc" ? aValue - bValue : bValue - aValue;
    });

    volumeHeaders.forEach(function (header) {
      header.remove();
    });

    if (listEnd) {
      listEnd.remove();
    }

    rows.forEach(function (row) {
      list.appendChild(row);
    });

    if (fade) {
      list.appendChild(fade);
    }

    if (listEnd) {
      list.appendChild(listEnd);
    }
  }

  function initSpoilerReveal() {
    document.querySelectorAll("[data-spoiler]").forEach(function (button) {
      button.addEventListener("click", function () {
        if (localStorage.getItem(STORAGE_KEYS.spoilerConfirmed) === "true") { revealSpoiler(button); return; }
        showSpoilerWarning(function (remember) { if (remember) localStorage.setItem(STORAGE_KEYS.spoilerConfirmed, "true"); revealSpoiler(button); });
      });
    });
  }

  function revealSpoiler(button) {
    const spoilerText = button.dataset.spoiler || "";
    const spoilerClass = button.dataset.spoilerClass || "";
    button.textContent = spoilerText;
    button.classList.remove("tag-spoiler", "tag-spoiler-reveal");
    button.classList.add("tag-spoiler-opened");
    if (spoilerClass) {
      spoilerClass.split(/\s+/).filter(Boolean).forEach(function (className) {
        button.classList.add(className);
      });
    }
    button.removeAttribute("aria-label");
    button.setAttribute("aria-expanded", "true");
    button.type = "button";
  }

  function showSpoilerWarning(onConfirm) {
    let overlay = document.querySelector("[data-spoiler-warning-overlay]");
    if (!overlay) {
      overlay = document.createElement("div");
      overlay.className = "spoiler-warning-overlay";
      overlay.dataset.spoilerWarningOverlay = "true";
      overlay.innerHTML = `<div class="spoiler-warning-modal"><h2>Скрытый тег</h2><p>Этот тег может раскрыть важную деталь сюжета. Открыть его?</p><label class="spoiler-warning-check"><input type="checkbox" data-spoiler-remember><span>Больше не спрашивать в этой читалке</span></label><div class="spoiler-warning-actions"><button type="button" class="spoiler-warning-cancel" data-spoiler-cancel>Оставить скрытым</button><button type="button" class="spoiler-warning-confirm" data-spoiler-confirm>Показать тег</button></div></div>`;
      document.body.appendChild(overlay);
    }
    overlay.hidden = false;
    overlay.querySelector("[data-spoiler-cancel]").onclick = function () { overlay.hidden = true; };
    overlay.querySelector("[data-spoiler-confirm]").onclick = function () { const remember = overlay.querySelector("[data-spoiler-remember]"); overlay.hidden = true; onConfirm(remember && remember.checked); };
  }

  function createSettingsUi() {
    const fab = document.createElement("button");
    fab.className = "settings-fab settings-fab-v2";
    fab.type = "button";
    fab.dataset.settingsFab = "true";
    fab.setAttribute("aria-label", "Глобальные настройки");
    fab.textContent = "⚙";

    const overlay = document.createElement("div");
    overlay.className = "settings-overlay settings-overlay-v2";
    overlay.hidden = true;
    overlay.dataset.settingsOverlay = "true";
    overlay.innerHTML = `
      <div class="settings-modal settings-modal-v2" role="dialog" aria-modal="true" aria-label="Глобальные настройки">
        <div class="settings-header settings-header-v2">
          <div>
            <h2>Настройки</h2>
            <p>Единые настройки приложения и читалки</p>
          </div>
          <button class="settings-close settings-close-v2" type="button" data-settings-close aria-label="Закрыть">×</button>
        </div>

        <div class="settings-tabs settings-tabs-v2">
          <button class="settings-tab active" type="button" data-settings-tab="reader">Читалка</button>
          <button class="settings-tab" type="button" data-settings-tab="site">Приложение</button>
          <button class="settings-tab" type="button" data-settings-tab="access">Доступ</button>
          <button class="settings-tab" type="button" data-settings-tab="about">О проекте</button>
        </div>

        <section class="settings-section settings-section-v2 active" data-settings-section="reader">
          <div class="global-settings-grid-v2">
            <label class="settings-field settings-field-v2"><span>Фон главы</span><select data-setting="readerTheme"><option value="auto">Как в приложении</option><option value="cream">Кремовая</option><option value="white">Белая</option><option value="sepia">Сепия</option><option value="dark">Тёмная</option></select></label>
            <label class="settings-field settings-field-v2"><span>Ширина</span><select data-setting="readerWidth"><option value="comfort">Комфорт</option><option value="full">Шире</option><option value="wide">Максимум</option></select></label>
            <label class="settings-field settings-field-v2"><span>Размер</span><select data-setting="fontSize"><option value="4">4</option><option value="5">5</option><option value="6">6</option><option value="7">7</option><option value="8">8</option><option value="9">9</option><option value="10">10</option><option value="11">11</option><option value="12">12</option><option value="13">13</option><option value="14">14</option><option value="15">15</option><option value="16">16</option><option value="17">17</option><option value="18">18</option><option value="19">19</option><option value="20">20</option><option value="21">21</option><option value="22">22</option></select></label>
            <label class="settings-field settings-field-v2"><span>Интервал</span><select data-setting="lineHeight"><option value="1.1">Мини</option><option value="1.2">Очень плотно</option><option value="1.3">Плотно</option><option value="1.45">Норма</option><option value="1.6">Свободно</option><option value="1.75">Воздух</option><option value="1.9">Макс.</option></select></label>
            <label class="settings-field settings-field-v2"><span>Абзацы</span><select data-setting="paragraphSpacing"><option value="0">0</option><option value="2">2</option><option value="4">4</option><option value="8">8</option><option value="12">12</option><option value="16">16</option><option value="20">20</option><option value="24">24</option></select></label>
            <label class="settings-field settings-field-v2"><span>Край</span><select data-setting="textAlign"><option value="left">Слева</option><option value="justify">По ширине</option></select></label>
          </div>
        </section>

        <section class="settings-section settings-section-v2" data-settings-section="site">
          <div class="global-settings-grid-v2">
            <label class="settings-field settings-field-v2"><span>Тема приложения</span><select data-setting="siteTheme"><option value="light">Светлая</option><option value="system">Как в Telegram/системе</option><option value="dark">Тёмная</option></select></label>
            <label class="settings-field settings-field-v2"><span>Плотность</span><select data-setting="appSize"><option value="compact">Плотно</option><option value="normal">Норма</option><option value="large">Крупно</option></select></label>
            <label class="settings-field settings-field-v2"><span>Акцент</span><span class="settings-color-row settings-color-row-v2"><select data-setting="accentColor"><option value="#ff6a00">Апельсин</option><option value="#ec4899">Розовый</option><option value="#8b5cf6">Фиолетовый</option><option value="#0ea5e9">Голубой</option><option value="#10b981">Зелёный</option></select><input type="color" data-setting-color value="#ff6a00"></span></label>
          </div>
          <p class="settings-hint-v2">Эти настройки применяются ко всей библиотеке, оглавлению и читалке</p>
        </section>

        <section class="settings-section settings-section-v2" data-settings-section="access"><div class="access-debug-box"><div class="access-debug-toolbar"><div><h3>Проверка доступа</h3><p>Telegram, группы, подписки, Монетки и купленные новеллы</p></div><button class="settings-access-refresh" type="button" data-access-debug-refresh>Обновить</button></div><div class="access-debug-content" data-access-debug-content><p>Откройте вкладку, чтобы проверить права</p></div></div></section>

        <section class="settings-section settings-section-v2" data-settings-section="about"><div class="about-box"><div data-about-fox-wrap></div><h3>Зефиркины баоцзы</h3><p>Мини-читалка для наших переводов: выбирайте новеллы, возвращайтесь к последней главе и следите за обновлениями</p><div class="about-links"><a href="/library">Библиотека</a></div></div></section>

        <div class="settings-footer settings-footer-v2"><button class="settings-reset" type="button" data-settings-reset>Сбросить оформление</button></div>
      </div>`;
    document.body.appendChild(fab);
    document.body.appendChild(overlay);
  }

    function bindSettingsUi() {
    const settings = getSettings();
    const fab = document.querySelector("[data-settings-fab]");
    const overlay = document.querySelector("[data-settings-overlay]");
    if (!fab || !overlay) return;
    fillSettingsInputs(settings);
    fab.addEventListener("click", function () { overlay.hidden = false; });
    overlay.addEventListener("click", function (event) { if (event.target === overlay) overlay.hidden = true; });
    overlay.querySelector("[data-settings-close]")?.addEventListener("click", function () { overlay.hidden = true; });
    overlay.querySelectorAll("[data-settings-tab]").forEach(function (tab) { tab.addEventListener("click", function () { const name = tab.dataset.settingsTab; overlay.querySelectorAll("[data-settings-tab]").forEach((item) => item.classList.toggle("active", item === tab)); overlay.querySelectorAll("[data-settings-section]").forEach((section) => section.classList.toggle("active", section.dataset.settingsSection === name)); if (name === "access") loadAccessDebug(false); }); });
    overlay.querySelectorAll("[data-setting]").forEach(function (input) { input.addEventListener("change", function () { const current = getSettings(); current[input.dataset.setting] = input.value; saveSettings(current); applySettings(); updateReaderQuickSettingsState(); }); });
    overlay.querySelectorAll("[data-setting-checkbox]").forEach(function (input) { input.addEventListener("change", function () { const current = getSettings(); current[input.dataset.settingCheckbox] = input.checked; saveSettings(current); applySettings(); }); });
    const colorInput = overlay.querySelector("[data-setting-color]");
    if (colorInput) colorInput.addEventListener("input", function () { const current = getSettings(); current.accentColor = colorInput.value; saveSettings(current); applySettings(); updateReaderQuickSettingsState(); });
    overlay.querySelector("[data-settings-reset]")?.addEventListener("click", function () { saveSettings({ ...DEFAULT_SETTINGS }); fillSettingsInputs(getSettings()); applySettings(); updateReaderQuickSettingsState(); });
    overlay.querySelector("[data-access-debug-refresh]")?.addEventListener("click", function () { loadAccessDebug(true); });
    const aboutFoxWrap = overlay.querySelector("[data-about-fox-wrap]");
    if (aboutFoxWrap) {
      const foxUrl = getFoxUrl("fox_sitting_front") || getFoxUrl("fox_pic") || getFoxUrl("fox_peek") || getFoxUrl("fox_side");
      aboutFoxWrap.innerHTML = foxUrl ? `<img class="about-fox" src="${escapeHtml(foxUrl)}" alt="Лисичка" data-fox>` : "";
    }
  }

  async function loadAccessDebug(refresh) {
    const container = document.querySelector("[data-access-debug-content]");
    if (!container) return;
    container.innerHTML = '<div class="access-debug-loading">Проверяем права…</div>';
    try {
      const response = await fetch(`/api/auth/debug?refresh=${refresh ? "true" : "false"}`, { credentials: "same-origin" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || "Не удалось проверить доступ");
      renderAccessDebug(container, data);
    } catch (error) {
      container.innerHTML = `<div class="access-debug-error">${escapeHtml(error.message || error)}</div>`;
    }
  }

  function renderAccessDebug(container, data) {
    const telegram = data.telegram || {};
    const rights = data.rights || {};
    const groups = data.groups || {};
    const subscriptions = Array.isArray(data.subscriptions) ? data.subscriptions : [];
    const entitlements = Array.isArray(data.book_entitlements) ? data.book_entitlements : [];
    const config = data.configuration || {};
    const mainConfig = config.main || {};
    const travelerConfig = config.traveler || {};
    const keeperConfig = config.keeper || {};
    const roleLabels = { guest: "Гость", traveler: "Странствующий читатель", keeper: "Хранитель свитков" };
    const groupRow = function (label, group, itemConfig) {
      group = group || {};
      itemConfig = itemConfig || {};
      const state = group.active ? "Есть" : "Нет";
      const cls = group.active ? "is-ok" : (group.ok ? "is-no" : "is-error");
      const chatId = group.chat_id || itemConfig.normalized_chat_id || itemConfig.chat_id || "не настроен";
      const source = group.source ? ` · ${escapeHtml(group.source)}` : "";
      const rawId = itemConfig.chat_id && itemConfig.chat_id !== chatId ? ` · исходный ID: ${escapeHtml(itemConfig.chat_id)}` : "";
      return `<div class="access-debug-row access-debug-group-row"><span>${escapeHtml(label)}${source}</span><strong class="${cls}">${escapeHtml(state)}</strong><small>Группа: ${escapeHtml(chatId)}${rawId} · status: ${escapeHtml(group.status || "—")}${group.description ? ` · ${escapeHtml(group.description)}` : ""}</small></div>`;
    };
    const groupRows = function () {
      const rows = [];
      rows.push(groupRow("Основная группа", groups.main, mainConfig));
      const travelerGroups = Array.isArray(groups.travelers) && groups.travelers.length ? groups.travelers : [groups.traveler];
      const keeperGroups = Array.isArray(groups.keepers) && groups.keepers.length ? groups.keepers : [groups.keeper];
      travelerGroups.forEach(function (group) { rows.push(groupRow(group.source === "boosty" ? "🌱 Boosty / Странствующий" : "🌱 Странствующий", group, travelerConfig)); });
      keeperGroups.forEach(function (group) { rows.push(groupRow(group.source === "boosty" ? "📜 Boosty / Хранитель" : "📜 Хранитель", group, keeperConfig)); });
      return rows.join("");
    };
    const ownedButton = function (label) {
      return `<button class="access-debug-pay-link access-debug-pay-owned" type="button" data-access-already-owned>${escapeHtml(label)} · уже есть</button>`;
    };
    const payLink = function (label, href, level) {
      const role = rights.role || "guest";
      const hasTraveler = role === "traveler" || role === "keeper";
      const hasKeeper = role === "keeper";
      if (level === "traveler" && hasTraveler) return ownedButton("Странствующий");
      if (level === "keeper" && hasKeeper) return ownedButton("Хранитель");
      return href ? `<a class="access-debug-pay-link" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" data-telegram-link>${escapeHtml(label)}</a>` : "";
    };
    const subscriptionsHtml = subscriptions.length
      ? subscriptions.map((item) => `<li>${escapeHtml(item.access_role || "—")} · план ${escapeHtml(item.external_plan_id || "—")} · до ${escapeHtml(item.expires_at || "—")} · ${escapeHtml(item.status || "—")}</li>`).join("")
      : "<li>Активных подписок нет.</li>";
    const entitlementsHtml = entitlements.length
      ? entitlements.map((item) => `<li>NovelID ${escapeHtml(item.novel_id || "—")} · ${escapeHtml(item.access_type || "—")} · источник ${escapeHtml(item.source_type || "—")}</li>`).join("")
      : "<li>Купленных или выданных книг нет.</li>";
    container.innerHTML = `
      <div class="access-debug-summary">
        <div><span>Telegram ID</span><strong>${escapeHtml(telegram.user_id || "не получен")}</strong></div>
        <div><span>Пользователь</span><strong>${escapeHtml(telegram.first_name || "—")}${telegram.username ? ` · @${escapeHtml(telegram.username)}` : ""}</strong></div>
        <div><span>Итоговые права</span><strong>${escapeHtml(roleLabels[rights.role] || rights.role || "Гость")}</strong></div>
      </div>
      <h4>Что разрешено</h4>
      <div class="access-debug-row"><span>Вход в Mini App</span><strong class="${rights.can_use_app ? "is-ok" : "is-no"}">${rights.can_use_app ? "Разрешён" : "Закрыт"}</strong><small>Источник: ${escapeHtml(rights.app_access_source || "—")}. Нужна основная группа или любая активная подписка.</small></div>
      <div class="access-debug-row"><span>Обычные новеллы</span><strong class="is-ok">Видит</strong><small>Гости и 🌱 читают главы в пределах границы 🌱 из NovelStatus.</small></div>
      <div class="access-debug-row"><span>Новеллы с 🎁</span><strong class="${rights.can_view_gift_books ? "is-ok" : "is-no"}">${rights.can_view_gift_books ? "Читает" : "Не читает"}</strong><small>🌱 Странствующий открывает новеллы с 🎁; 📜 Хранитель включает те же права и ранние главы.</small></div>
      <div class="access-debug-row"><span>Ранние главы 📜</span><strong class="${rights.can_read_premium_releases ? "is-ok" : "is-no"}">${rights.can_read_premium_releases ? "Читает" : "Не читает"}</strong><small>📜 Хранитель читает дополнительные главы в пределах границы 📜 из NovelStatus.</small></div>
      <div class="access-debug-row"><span>Полный доступ к книгам</span><strong class="${rights.book_entitlements_count ? "is-ok" : "is-no"}">${escapeHtml(String(rights.book_entitlements_count || 0))}</strong><small>NovelID: ${escapeHtml((rights.full_book_novel_ids || []).join(", ") || "—")}</small></div>
      <h4>Telegram-группы</h4>
      ${groupRows()}
      <h4>Покупка на Boosty</h4>
      <div class="access-debug-pay-actions">
        ${payLink("Оформить 📜 Хранителя", keeperConfig.payment_url, "keeper")}
      </div>
      <h4>Активные подписки</h4><ul>${subscriptionsHtml}</ul>
      <h4>Книжные доступы</h4><ul>${entitlementsHtml}</ul>
      <details class="access-debug-config"><summary>Техническая конфигурация</summary><pre>${escapeHtml(JSON.stringify(config, null, 2))}</pre></details>
      <p class="access-debug-time">Проверено: ${escapeHtml(data.checked_at || "—")}</p>`;
  }

  document.addEventListener("click", function (event) {
    const target = event.target && event.target.closest ? event.target.closest("[data-access-already-owned]") : null;
    if (!target) return;
    event.preventDefault();
    const message = "Этот доступ уже куплен и активен. Повторно покупать его не нужно.";
    if (window.Telegram && window.Telegram.WebApp && typeof window.Telegram.WebApp.showAlert === "function") {
      window.Telegram.WebApp.showAlert(message);
    } else {
      window.alert(message);
    }
  });

  function fillSettingsInputs(settings) {
    document.querySelectorAll("[data-setting]").forEach(function (input) { if (Object.prototype.hasOwnProperty.call(settings, input.dataset.setting)) input.value = settings[input.dataset.setting]; });
    document.querySelectorAll("[data-setting-checkbox]").forEach(function (input) { if (Object.prototype.hasOwnProperty.call(settings, input.dataset.settingCheckbox)) input.checked = Boolean(settings[input.dataset.settingCheckbox]); });
    const colorInput = document.querySelector("[data-setting-color]");
    if (colorInput) colorInput.value = settings.accentColor || DEFAULT_SETTINGS.accentColor;
  }

  function getFoxUrl(name) { return (window.ZEFIRKI_FOX && window.ZEFIRKI_FOX[name]) || ""; }
  function statusWeight(status) { return { completed: 1, in_progress: 2, paused: 3 }[status] || 4; }
  function clampNumber(value, min, max) { return Number.isNaN(value) ? min : Math.min(max, Math.max(min, value)); }
  function cssEscape(value) { return window.CSS && typeof window.CSS.escape === "function" ? window.CSS.escape(value) : String(value).replace(/"/g, '\\"'); }
  function escapeHtml(value) { return String(value || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); }
})();
