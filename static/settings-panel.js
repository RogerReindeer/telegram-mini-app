/* ===== v129 clean settings controller ===== */
(function () {
  "use strict";
  const SETTINGS_KEY = "zefirki_reader_settings";
  const CONTROLS_KEY = "zefirki_reader_controls_hidden";
  const DEFAULTS = {
    siteTheme: "system",
    readerTheme: "auto",
    readerWidth: "comfort",
    fontSize: "16",
    lineHeight: "1.6",
    paragraphSpacing: "16",
    textAlign: "left",
    accentColor: "#ff6a00",
    appSize: "normal"
  };
  const LABELS = {
    readerTheme: { auto: "Как в приложении", cream: "Кремовая", white: "Белая", sepia: "Сепия", dark: "Тёмная" },
    readerWidth: { comfort: "Комфорт", full: "Шире", wide: "Макс" },
    lineHeight: { "1.1": "Мини", "1.2": "Очень плотно", "1.3": "Плотно", "1.45": "Норма", "1.6": "Свободно", "1.75": "Воздух", "1.9": "Макс." },
    paragraphSpacing: { "0": "0", "2": "2", "4": "4", "8": "8", "12": "12", "16": "16", "20": "20", "24": "24" },
    textAlign: { left: "Слева", justify: "По ширине" },
    siteTheme: { light: "Светлая", system: "Системная", dark: "Тёмная" },
    appSize: { compact: "Плотно", normal: "Норма", large: "Крупно" },
    accentColor: { "#ff6a00": "Оранжевый", "#ec4899": "Розовый", "#8b5cf6": "Фиолетовый", "#0ea5e9": "Синий", "#10b981": "Зелёный" },
    readerControls: { show: "Показывать", hide: "Скрывать" }
  };

  function readJson(key, fallback) {
    try {
      const raw = window.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (error) {
      return fallback;
    }
  }
  function writeJson(key, value) {
    try { window.localStorage.setItem(key, JSON.stringify(value)); } catch (error) {}
  }
  function readSettings() { const next = Object.assign({}, DEFAULTS, readJson(SETTINGS_KEY, {})); return window.ZEFIRKI_APPEARANCE?.normalize(next) || next; }
  function writeSettings(next) { writeJson(SETTINGS_KEY, Object.assign({}, DEFAULTS, next)); }
  function clamp(value, min, max) {
    value = Number(value);
    if (Number.isNaN(value)) value = min;
    return Math.min(max, Math.max(min, value));
  }
  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
  function applyCleanSettings() {
    const settings = readSettings();
    const body = document.body;
    if (!body) return;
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
    const activeAccent = settings.accentColor || DEFAULTS.accentColor;
    document.documentElement.style.setProperty("--accent", activeAccent);
    document.documentElement.style.setProperty("--zb-accent", activeAccent);
    document.documentElement.style.setProperty("--site-accent", activeAccent);
    document.documentElement.style.setProperty("--app-accent", activeAccent);
    document.documentElement.style.setProperty("--accent-color", activeAccent);
    document.documentElement.style.setProperty("--accent-soft", `color-mix(in srgb, ${activeAccent} 12%, transparent)`);
    document.documentElement.style.setProperty("--reader-font-size", `${clamp(settings.fontSize, 4, 24)}px`);
    document.documentElement.style.setProperty("--reader-line-height", settings.lineHeight || "1.6");
    document.documentElement.style.setProperty("--reader-paragraph-spacing", `${clamp(settings.paragraphSpacing, 0, 32)}px`);
    const readerThemes = {
      cream: ["#f7efe7", "#fffaf3", "#111111", "#b45309"],
      white: ["#f4f4f4", "#ffffff", "#111111", "#b45309"],
      sepia: ["#ead7bd", "#f4e3c8", "#2b211c", "#92400e"],
      dark: ["#0f0f0f", "#1b1b1b", "#eeeeee", "#fbbf24"]
    };
    const readerPalette = readerThemes[settings.readerTheme] || readerThemes.cream;
    document.documentElement.style.setProperty("--reader-page-bg", readerPalette[0]);
    document.documentElement.style.setProperty("--reader-bg", readerPalette[1]);
    document.documentElement.style.setProperty("--reader-text-color", readerPalette[2]);
    document.documentElement.style.setProperty("--reader-link-color", readerPalette[3]);
    window.ZEFIRKI_APPEARANCE?.apply(settings);
  }
  function setSetting(name, value) {
    const settings = readSettings();
    settings[name] = String(value);
    writeSettings(settings);
    applyCleanSettings();
    updateSheetState();
  }
  function setFont(delta) {
    const settings = readSettings();
    settings.fontSize = String(clamp(Number(settings.fontSize || 16) + delta, 4, 24));
    writeSettings(settings);
    applyCleanSettings();
    updateSheetState();
  }
  function getControlsChoice() {
    try { return window.localStorage.getItem(CONTROLS_KEY) === "true" ? "hide" : "show"; } catch (error) { return "show"; }
  }
  function setControlsChoice(value) {
    try { window.localStorage.setItem(CONTROLS_KEY, value === "hide" ? "true" : "false"); } catch (error) {}
    document.body.classList.toggle("reader-controls-hidden", value === "hide");
    updateSheetState();
  }
  function choice(name, value, extra) {
    const label = (LABELS[name] && LABELS[name][value]) || value;
    return `<button class="zb-choice ${extra || ""}" type="button" data-zb-setting="${escapeHtml(name)}" data-zb-value="${escapeHtml(value)}">${escapeHtml(label)}</button>`;
  }
  function choiceRow(name, values) {
    return `<div class="zb-choice-row">${values.map((value) => choice(name, value)).join("")}</div>`;
  }
  function accentRow() {
    const colors = ["#ff6a00", "#ec4899", "#8b5cf6", "#0ea5e9", "#10b981"];
    return `<div class="zb-choice-row">${colors.map((value) => {
      const label = LABELS.accentColor[value];
      return `<button class="zb-choice" type="button" data-zb-setting="accentColor" data-zb-value="${value}"><span class="zb-accent-dot" style="--dot:${value}"></span>${label}</button>`;
    }).join("")}</div>`;
  }
  function settingSelect(name, values) {
    return `<span class="zb-setting-select-wrap"><select class="zb-setting-select" data-zb-select-setting="${escapeHtml(name)}" aria-label="${escapeHtml(name)}">${values.map((value) => `<option value="${escapeHtml(value)}">${escapeHtml((LABELS[name] && LABELS[name][value]) || value)}</option>`).join("")}</select><span class="zb-setting-select-chevron" aria-hidden="true"></span></span>`;
  }
  function accentSelect() {
    const colors = ["#ff6a00", "#ec4899", "#8b5cf6", "#0ea5e9", "#10b981"];
    return `<span class="zb-setting-select-wrap zb-setting-select-wrap-accent"><span class="zb-setting-select-accent-dot" data-zb-accent-preview aria-hidden="true"></span><select class="zb-setting-select" data-zb-select-setting="accentColor" aria-label="Акцент">${colors.map((value) => `<option value="${value}">${escapeHtml(LABELS.accentColor[value] || value)}</option>`).join("")}</select><span class="zb-setting-select-chevron" aria-hidden="true"></span></span>`;
  }
  function compactSettingRow(label, hint, body) {
    return `<section class="zb-compact-setting-row"><div class="zb-compact-setting-copy"><strong>${escapeHtml(label)}</strong>${hint ? `<span>${escapeHtml(hint)}</span>` : ""}</div><div class="zb-compact-setting-control">${body}</div></section>`;
  }
  function settingCard(label, valueSlot, body) {
    return `<section class="zb-setting-card"><div class="zb-setting-label"><span>${label}</span>${valueSlot || ""}</div>${body}</section>`;
  }
  function formatSubscriptionDate(value) {
    if (!value) return "—";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    return date.toLocaleDateString("ru-RU", { day: "2-digit", month: "long", year: "numeric" });
  }
  let subscriptionSummaryLoaded = false;
  let subscriptionSummaryLoading = false;
/* v229 compatibility wording (not rendered): Дата не передаётся Telegram · Пока вы состоите в группе */
  function supportPickerHtml(data) {
    const support = (data && data.support) || {};
    const travelerUrl = String(support.traveler_url || "").trim();
    const keeperUrl = String(support.keeper_url || "").trim();
    if (!travelerUrl && !keeperUrl) return "";
    const links = [];
    if (travelerUrl) links.push(`<a href="${escapeHtml(travelerUrl)}" target="_blank" rel="noopener noreferrer" data-telegram-link><strong>🌱 «Странствующий читатель»</strong><span>Поддержать проект и открыть новеллы 🎁 и экстры</span></a>`);
    if (keeperUrl) links.push(`<a href="${escapeHtml(keeperUrl)}" target="_blank" rel="noopener noreferrer" data-telegram-link><strong>📜 «Хранитель свитков»</strong><span>Всё из 🌱 и ранние главы</span></a>`);
    return `<details class="zb-support-picker"><summary>Выбрать уровень поддержки</summary><div class="zb-support-picker-menu">${links.join("")}</div></details>`;
  }
  function subscriptionStatusHtml(data) {
    if (data && data.admin_preview) {
      return `<div class="zb-subscription-status zb-subscription-status-active"><div><span>Режим администратора</span><strong>Полный доступ для проверки читалки</strong></div><div class="zb-subscription-status-meta"><span>Прогресс и аналитика в браузерном режиме не сохраняются.</span></div></div>`;
    }
    if (!data || !data.active) {
      return `<p class="zb-subscription-status zb-subscription-status-empty">Сейчас активных подписок нет.</p>`;
    }
    const item = data || {};
    const membershipBased = Boolean(item.membership_based);
    const label = item.label || (item.role === "keeper" ? "📜 Хранитель свитков" : "🌱 Странствующий читатель");
    const source = item.provider_label || (item.provider === "boosty" ? "Boosty" : "");
    const details = [];
    if (item.started_at) details.push(`<span><b>Куплена:</b> ${escapeHtml(formatSubscriptionDate(item.started_at))}</span>`);
    if (item.expires_at) details.push(`<span><b>Действует до:</b> ${escapeHtml(formatSubscriptionDate(item.expires_at))}</span>`);
    if (membershipBased && !item.started_at && !item.expires_at) details.push(`<span>Доступ подтверждён по участию в закрытой группе${source ? ` · ${escapeHtml(source)}` : ""}.</span>`);
    return `<div class="zb-subscription-status zb-subscription-status-active"><div><span>Активная подписка</span><strong>${escapeHtml(label)}</strong></div>${details.length ? `<div class="zb-subscription-status-meta">${details.join("")}</div>` : ""}</div>`;
  }
  function countLabel(value, forms) {
    const n = Math.max(0, Math.trunc(Number(value) || 0));
    const r = n % 100, d = n % 10;
    return n.toLocaleString("ru-RU") + " " + (r >= 11 && r <= 14 ? forms[2] : d === 1 ? forms[0] : d >= 2 && d <= 4 ? forms[1] : forms[2]);
  }
  function bonusLine(data, role) {
    const item = data?.catalog_benefits?.[role];
    if (!item) return "Данные о доступном контенте пока недоступны";
    const parts = [
      "🎁 +" + countLabel(item.novels, ["новелла","новеллы","новелл"]),
      "🎁 +" + countLabel(item.extras, ["экстра","экстры","экстр"])
    ];
    if (role === "keeper") parts.push("📜 +" + countLabel(item.early_chapters, ["глава","главы","глав"]));
    return parts.join(" · ");
  }
  async function loadSubscriptionSummary(force) {
    const box = document.querySelector("[data-zb-subscription-summary]");
    if (!box || (subscriptionSummaryLoaded && !force) || subscriptionSummaryLoading) return;
    subscriptionSummaryLoading = true;
    box.innerHTML = `<div class="zb-access-loading">Проверяем подписку…</div>`;
    try {
      const response = await fetch(`/api/auth/subscription?refresh=${force ? "true" : "false"}`, { credentials: "same-origin" });
      const data = await response.json().catch(function () { return {}; });
      if (!response.ok) throw new Error(data.detail || "Не удалось получить данные подписки");
      subscriptionSummaryLoaded = true;
      box.innerHTML = `
          ${subscriptionStatusHtml(data)}
          <p class="zb-subscription-support-copy">Подписка — это поддержка переводов: благодаря ей мы можем покупать главы, брать новые истории и чаще выпускать обновления. Бонусный доступ в читалке — наше спасибо за поддержку.</p>
          <div class="zb-subscription-levels">
            <article class="zb-subscription-level">
              <h4>🌱 «Странствующий читатель»</h4>
              <p>Открывает новеллы с отметкой 🎁 — они доступны здесь и на Boosty.</p>
              <strong class="zb-subscription-bonus">${bonusLine(data, "traveler")}</strong>
            </article>
            <article class="zb-subscription-level">
              <h4>📜 «Хранитель свитков»</h4>
              <p>Открывает всё из 🌱 и ранние главы к некоторым переводам.</p>
              <strong class="zb-subscription-bonus">${bonusLine(data, "keeper")}</strong>
            </article>
          </div>
          <p class="zb-subscription-free-note">Для свободных глав достаточно доступа к основному каналу.</p>
          ${data?.admin_preview ? "" : supportPickerHtml(data)}`;
    } catch (error) {
      box.innerHTML = `<div class="zb-subscription-empty"><strong>Не удалось проверить подписку</strong><span>${escapeHtml(error && error.message ? error.message : "Попробуйте ещё раз.")}</span><button type="button" class="zb-access-retry" data-zb-access-retry>Повторить</button></div>`;
    } finally {
      subscriptionSummaryLoading = false;
    }
  }
  let personalStatsLoaded = false;
  let personalStatsLoading = false;
  function formatStatsDate(value) {
    if (!value) return "Пока нет данных";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    return date.toLocaleDateString("ru-RU", { day: "2-digit", month: "long", year: "numeric", timeZone: "Europe/Moscow" });
  }
  function renderPersonalStats(box, data) {
    const num = value => Math.max(0, Math.trunc(Number(value) || 0)).toLocaleString("ru-RU");
    const calendar = Array.isArray(data.reading_calendar) ? data.reading_calendar : [];
    const monthly = Array.isArray(data.month_daily_reading) ? data.month_daily_reading : [];
    const dayLabel = day => formatStatsDate(day.date) + " · " +
      countLabel(day.chapters_read, ["прочитанная глава","прочитанные главы","прочитанных глав"]) +
      " · " + countLabel(day.released_chapters_count, ["вышедшая глава","вышедшие главы","вышедших глав"]);
    const weeks = Math.ceil(calendar.length / 7);
    const months = [];
    let lastMonth = "";
    for (let week=0; week<weeks; week++) {
      const dt = calendar[week*7]?.date;
      if (!dt) continue;
      const name = ["янв","фев","мар","апр","май","июн","июл","авг","сен","окт","ноя","дек"][Number(dt.slice(5,7))-1] || "";
      if (name !== lastMonth) {
        months.push(`<span style="grid-column:${week+1}">${escapeHtml(name)}</span>`);
        lastMonth=name;
      }
    }
    const cells = calendar.map((day,index) => {
      const count = Number(day.chapters_read)||0;
      const strength = count===0 ? 0 : count===1 ? 1 : count<=3 ? 2 : count<=6 ? 3 : 4;
      const month = String(day.date).slice(0,7);
      const monthEdgeLeft = index >= 7 && String(calendar[index-7].date).slice(0,7) !== month;
      const monthEdgeTop = index % 7 !== 0 && String(calendar[index-1].date).slice(0,7) !== month;
      return `<button type="button" class="zb-calendar-day level-${strength}${Number(day.released_chapters_count)>0?" has-release":""}" data-stats-day="${index}" aria-label="${escapeHtml(dayLabel(day))}" aria-pressed="false" title="${escapeHtml(dayLabel(day))}">${monthEdgeLeft?'<span class="zb-calendar-month-edge-left" aria-hidden="true"></span>':""}${monthEdgeTop?'<span class="zb-calendar-month-edge-top" aria-hidden="true"></span>':""}</button>`;
    }).join("");
    const max = Math.max(1,...monthly.map(day=>Number(day.chapters_read)||0));
    const bars = monthly.map(day=>`<span class="zb-month-day" title="${escapeHtml(formatStatsDate(day.date))}: ${num(day.chapters_read)}"><i style="height:${Math.max(3,Math.round((Number(day.chapters_read)||0)/max*100))}%"${Number(day.chapters_read)>0?' class="has-reading"':''}></i></span>`).join("");
    box.innerHTML = `
      <div class="zb-stats-hero"><strong>${num(data.chapters_read)}</strong><span>Прочитано глав</span></div>
      <div class="zb-stats-totals">
        <div><strong>${num(data.novels_started)}</strong><span>Новелл начато</span></div>
        <div><strong>${num(data.currently_reading)}</strong><span>Сейчас читаю</span></div>
        <div><strong>${num(data.novels_completed)}</strong><span>Завершено</span></div>
      </div>
      <section class="zb-stats-section">
        <h3>Календарь чтения</h3>
        ${calendar.length ? `<div class="zb-calendar-layout"><div class="zb-calendar-weekdays"><span>Пн</span><span>Вт</span><span>Ср</span><span>Чт</span><span>Пт</span><span>Сб</span><span>Вс</span></div><div class="zb-calendar-main"><div class="zb-calendar-months" style="--weeks:${weeks}">${months.join("")}</div><div class="zb-calendar-grid" style="--weeks:${weeks}">${cells}</div></div></div>
        <div class="zb-calendar-legend"><span>Чтение</span><span><i class="level-0"></i> Нет</span><span><i class="level-1"></i> 1</span><span><i class="level-3"></i> Больше</span><span><i class="level-0 has-release"></i> Новые главы</span></div>
        <p class="zb-calendar-detail" data-stats-day-detail aria-live="polite"></p>` : '<p class="zb-calendar-detail">Пока нет истории чтения</p>'}
      </section>
      <div class="zb-stats-line"><span>Личный рекорд</span><strong>${escapeHtml(countLabel(data.personal_record_chapters,["глава","главы","глав"]))} <small>за день</small></strong></div>
      <section class="zb-stats-section zb-month-section"><h3>Прочитано за месяц</h3><div class="zb-month-content"><strong>${num(data.month_chapters_read)}</strong><div class="zb-month-chart" role="img" aria-label="Прочитано за текущий месяц по дням">${bars}</div></div></section>
      <div class="zb-stats-line"><div><b>Хвостики</b><small>Непрочитанные главы</small></div><div><strong>${escapeHtml(countLabel(data.unread_available_chapters,["глава","главы","глав"]))}</strong><small>${Number(data.novels_with_unread_chapters) === 1 ? "в 1 новелле" : "в " + num(data.novels_with_unread_chapters) + " новеллах"}</small></div></div>
      <div class="zb-stats-line"><div><b>В ожидании продолжения</b><small>Все доступные главы прочитаны</small></div><strong>${escapeHtml(countLabel(data.novels_awaiting_updates,["новелла","новеллы","новелл"]))}</strong></div>
      <div class="zb-stats-line zb-stats-last"><span>Последнее чтение</span><b>${escapeHtml(formatStatsDate(data.last_read_at))}</b></div>`;
    function selectDay(index) {
      const day=calendar[index], detail=box.querySelector("[data-stats-day-detail]");
      if (!day || !detail) return;
      box.querySelectorAll("[data-stats-day]").forEach(cell=>cell.setAttribute("aria-pressed",String(Number(cell.dataset.statsDay)===index)));
      detail.textContent=dayLabel(day);
    }
    box.querySelectorAll("[data-stats-day]").forEach(cell=>cell.addEventListener("click",()=>selectDay(Number(cell.dataset.statsDay))));
    if (calendar.length) selectDay(calendar.length-1);
  }
  async function loadPersonalStats(force) {
    const box = document.querySelector("[data-zb-personal-stats]");
    if (!box || (personalStatsLoaded && !force) || personalStatsLoading) return;
    personalStatsLoading = true;
    box.innerHTML = `<div class="zb-stats-loading">Собираем вашу статистику…</div>`;
    try {
      const response = await fetch("/api/user/stats", { credentials: "same-origin" });
      const data = await response.json().catch(function () { return {}; });
      if (!response.ok) throw new Error(data.detail || "Не удалось получить статистику");
      personalStatsLoaded = true;
      if (data && data.admin_preview) {
        renderPersonalStats(box,data);
        box.insertAdjacentHTML("afterbegin",'<p class="zb-calendar-detail">Режим администратора: тестовое чтение не записывается.</p>');
        return;
      }
      renderPersonalStats(box, data);
    } catch (error) {
      box.innerHTML = `<div class="zb-subscription-empty"><strong>Не удалось загрузить статистику</strong><span>${escapeHtml(error && error.message ? error.message : "Попробуйте ещё раз.")}</span><button type="button" class="zb-access-retry" data-zb-stats-retry>Повторить</button></div>`;
    } finally {
      personalStatsLoading = false;
    }
  }
  function ensureSheet() {
    let overlay = document.querySelector("[data-zb-settings-overlay]");
    if (overlay) return overlay;
    overlay = document.createElement("aside");
    overlay.className = "zb-settings-overlay";
    overlay.dataset.zbSettingsOverlay = "true";
    overlay.hidden = true;
    overlay.innerHTML = `
      <div class="zb-settings-sheet" role="dialog" aria-modal="true" aria-label="Настройки">
        <div class="zb-settings-drag" aria-hidden="true"></div>
        <header class="zb-settings-head">
          <div>
            <h2 class="zb-settings-title" data-zb-settings-title>Настройки</h2>
            <p class="zb-settings-subtitle" data-zb-settings-subtitle>Единые настройки приложения и чтения</p>
          </div>
          <button class="zb-settings-close" type="button" data-zb-settings-close aria-label="Закрыть">×</button>
        </header>
        <nav class="zb-settings-tabs" aria-label="Разделы настроек">
          <button class="zb-settings-tab is-active" type="button" data-zb-tab="reader">Читалка</button>
          <button class="zb-settings-tab" type="button" data-zb-tab="app">Приложение</button>
          <button class="zb-settings-tab" type="button" data-zb-tab="access">Доступ</button>
          <button class="zb-settings-tab" type="button" data-zb-tab="stats">Статистика</button>
          <button class="zb-settings-tab" type="button" data-zb-tab="about">О проекте</button>
        </nav>
        <div class="zb-settings-body">
          <section class="zb-settings-pane is-active" data-zb-pane="reader">
            <div class="zb-compact-settings-list">
              ${compactSettingRow("Размер текста", "4–24 px", `<div class="zb-stepper zb-stepper-compact"><button type="button" data-zb-font-step="-1" aria-label="Уменьшить текст">A−</button><strong class="zb-setting-value" data-zb-font-value>16</strong><button type="button" data-zb-font-step="1" aria-label="Увеличить текст">A+</button></div>`)}
              ${compactSettingRow("Фон главы", "По умолчанию совпадает с темой приложения", settingSelect("readerTheme", ["auto", "cream", "white", "sepia", "dark"]))}
              ${compactSettingRow("Ширина текста", "Комфортная или расширенная колонка", choiceRow("readerWidth", ["comfort", "full", "wide"]))}
              ${compactSettingRow("Межстрочный интервал", "Плотность строк", settingSelect("lineHeight", ["1.1", "1.2", "1.3", "1.45", "1.6", "1.75", "1.9"]))}
              ${compactSettingRow("Отступ между абзацами", "Вертикальный ритм", settingSelect("paragraphSpacing", ["0", "2", "4", "8", "12", "16", "20", "24"]))}
              ${compactSettingRow("Выравнивание", "Левый край или по ширине", choiceRow("textAlign", ["left", "justify"]))}
            </div>
            <section class="zb-reader-preview zb-reader-preview-compact" data-zb-reader-preview aria-label="Предпросмотр текста"><div class="zb-reader-preview-label">Предпросмотр</div><p>Так будет выглядеть основной текст главы с выбранными настройками.</p><p>Здесь виден отступ между абзацами.</p></section>
          </section>
          <section class="zb-settings-pane" data-zb-pane="app">
            <div class="zb-compact-settings-list">
              ${compactSettingRow("Тема приложения", "Светлая тема использует тёплый жёлтый градиент", choiceRow("siteTheme", ["light", "system", "dark"]))}
              ${compactSettingRow("Размер интерфейса", "Плотность карточек и элементов", choiceRow("appSize", ["compact", "normal", "large"]))}
              ${compactSettingRow("Акцент", "Цвет основных кнопок и активных элементов", accentSelect())}
            </div>
          </section>
          <section class="zb-settings-pane" data-zb-pane="access">
            <div class="zb-access-box zb-access-box-user"><h3>Подписки</h3><div data-zb-subscription-summary><div class="zb-access-loading">Откройте раздел, чтобы проверить подписки.</div></div></div>
          </section>
          <section class="zb-settings-pane" data-zb-pane="stats">
            <div class="zb-personal-stats-box" data-zb-personal-stats><div class="zb-stats-loading">Откройте раздел, чтобы увидеть статистику чтения.</div></div>
          </section>
          <section class="zb-settings-pane" data-zb-pane="about">
            <div class="zb-about-box zb-about-box-project"><a class="zb-about-project-link" href="https://t.me/+Z5b3eeJjJTs0MTli" target="_blank" rel="noopener noreferrer" data-main-group-link><span>🥟</span><strong>Зефиркины баоцзы</strong><span aria-hidden="true">↗</span></a><p>Мини-читалка для наших переводов: выбирайте новеллы, возвращайтесь к последней главе и следите за обновлениями.</p></div>
          </section>
        </div>
        <footer class="zb-settings-footer"><button class="zb-reset-button" type="button" data-zb-reset>Сбросить оформление</button></footer>
      </div>`;
    document.body.appendChild(overlay);
    bindSheet(overlay);
    return overlay;
  }
  function ensureButtons() {
    if (document.body.classList.contains("page-library") && !document.querySelector("[data-zb-global-settings]")) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "zb-global-settings-button";
      button.dataset.zbGlobalSettings = "true";
      button.setAttribute("aria-label", "Открыть настройки");
      button.textContent = "⚙";
      button.addEventListener("click", function () { openSheet("app"); });
      (document.querySelector(".library-actions") || document.body).appendChild(button);
    }
    if (document.body.classList.contains("page-chapter") && !document.querySelector("[data-zb-reader-settings]")) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "zb-reader-settings-button";
      button.dataset.zbReaderSettings = "true";
      button.setAttribute("aria-label", "Открыть настройки чтения");
      button.textContent = "Aa";
      button.addEventListener("click", function () { openSheet("reader"); });
      const toolbar = document.querySelector("[data-reader-floating-controls]");
      if (toolbar) {
        button.classList.add("reader-settings-docked", "reader-floating-button");
        button.dataset.readerSettingsDocked = "true";
        toolbar.appendChild(button);
      } else document.body.appendChild(button);
    }
  }
  function openSheet(tab) {
    const overlay = ensureSheet();
    if (overlay.hidden) previousSettingsFocus = document.activeElement;
    overlay.hidden = false;
    setTab(tab || "reader");
    updateSheetState();
    document.body.classList.add("zb-settings-open");
    overlay.querySelector("[data-zb-settings-close]")?.focus();
  }
  let previousSettingsFocus = null;
  function closeSheet() {
    const overlay = document.querySelector("[data-zb-settings-overlay]");
    if (overlay) overlay.hidden = true;
    document.body.classList.remove("zb-settings-open");
    previousSettingsFocus?.focus?.();
  }
  function setTab(tab) {
    const overlay = ensureSheet();
    overlay.querySelectorAll("[data-zb-tab]").forEach(function (button) {
      const active = button.dataset.zbTab === tab;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-selected", active ? "true" : "false");
    });
    overlay.querySelectorAll("[data-zb-pane]").forEach(function (pane) {
      pane.classList.toggle("is-active", pane.dataset.zbPane === tab);
    });
    const title = overlay.querySelector("[data-zb-settings-title]");
    const subtitle = overlay.querySelector("[data-zb-settings-subtitle]");
    const titles = { reader: "Настройки чтения", app: "Настройки приложения", access: "Доступ", stats: "Статистика", about: "О проекте" };
    const subtitles = { reader: "Текст, фон и интервалы — без лишних экранов", app: "Тема, размер интерфейса и акцент", access: "Поддержка переводов и ваш текущий доступ", stats: "Ваше чтение в Mini App", about: "Информация о проекте" };
    if (title) title.textContent = titles[tab] || "Настройки";
    if (subtitle) subtitle.textContent = subtitles[tab] || "";
    if (tab === "access") {

      loadSubscriptionSummary(false);

    }
    if (tab === "stats") loadPersonalStats(true);
  }
  function bindSheet(overlay) {
    overlay.addEventListener("keydown", function (event) {
      if (event.key === "Escape") {
        event.preventDefault();
        closeSheet();
      }
      if (event.key !== "Tab") return;
      const controls = Array.from(overlay.querySelectorAll("button:not(:disabled), input:not(:disabled), select:not(:disabled), a[href]"))
        .filter(function (node) { return node.getClientRects().length > 0; });
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    });
    overlay.addEventListener("click", function (event) {
      if (event.target === overlay) closeSheet();
    });
    overlay.querySelector("[data-zb-settings-close]").addEventListener("click", closeSheet);
    overlay.querySelectorAll("[data-zb-tab]").forEach(function (button) {
      button.addEventListener("click", function () { setTab(button.dataset.zbTab); updateSheetState(); });
    });
    overlay.addEventListener("change", function (event) {
      const select = event.target.closest("[data-zb-select-setting]");
      if (select) setSetting(select.dataset.zbSelectSetting, select.value);
    });
    overlay.addEventListener("click", function (event) {
      const setting = event.target.closest("[data-zb-setting]");
      if (setting) {
        setSetting(setting.dataset.zbSetting, setting.dataset.zbValue);
        return;
      }
      const step = event.target.closest("[data-zb-font-step]");
      if (step) {
        setFont(Number(step.dataset.zbFontStep || 0));
        return;
      }
      const retry = event.target.closest("[data-zb-access-retry]");
      if (retry) {
        subscriptionSummaryLoaded = false;
        loadSubscriptionSummary(true);
        return;
      }
      const statsRetry = event.target.closest("[data-zb-stats-retry]");
      if (statsRetry) {
        personalStatsLoaded = false;
        loadPersonalStats(true);
        return;
      }
      const reset = event.target.closest("[data-zb-reset]");
      if (reset) {
        writeSettings(DEFAULTS);
        try { window.localStorage.removeItem(CONTROLS_KEY); } catch (error) {}
        document.body.classList.remove("reader-controls-hidden");
        applyCleanSettings();
        updateSheetState();
      }
    });
  }
  function updateSheetState() {
    const overlay = document.querySelector("[data-zb-settings-overlay]");
    if (!overlay) return;
    const settings = readSettings();
    const font = clamp(settings.fontSize, 4, 24);
    const fontValue = overlay.querySelector("[data-zb-font-value]");
    if (fontValue) fontValue.textContent = String(font);
    const track = overlay.querySelector("[data-zb-font-track]");
    if (track) track.style.width = `${((font - 4) / 20) * 100}%`;
    overlay.querySelectorAll("[data-zb-setting]").forEach(function (button) {
      const active = String(settings[button.dataset.zbSetting] || "").toLowerCase() === String(button.dataset.zbValue || "").toLowerCase();
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", active ? "true" : "false");
    });
    overlay.querySelectorAll("[data-zb-select-setting]").forEach(function (select) {
      if (Object.prototype.hasOwnProperty.call(settings, select.dataset.zbSelectSetting)) {
        select.value = String(settings[select.dataset.zbSelectSetting]);
      }
    });
    const preview = overlay.querySelector("[data-zb-reader-preview]");
    if (preview) {
      preview.dataset.previewWidth = settings.readerWidth || "comfort";
      preview.dataset.previewAlign = settings.textAlign || "left";
      preview.style.setProperty("--preview-font-size", `${font}px`);
      preview.style.setProperty("--preview-line-height", settings.lineHeight || "1.6");
      preview.style.setProperty("--preview-paragraph", `${clamp(settings.paragraphSpacing, 0, 32)}px`);
    }
    const accentPreview = overlay.querySelector("[data-zb-accent-preview]");
    if (accentPreview) accentPreview.style.setProperty("--zb-select-accent", settings.accentColor || DEFAULTS.accentColor);
  }
  function interceptOldReaderSettings() {
    document.addEventListener("click", function (event) {
      const oldToggle = event.target.closest("[data-reader-settings-toggle]");
      if (!oldToggle) return;
      event.preventDefault();
      event.stopPropagation();
      if (typeof event.stopImmediatePropagation === "function") event.stopImmediatePropagation();
      openSheet("reader");
    }, true);
  }
  function cleanupOldUi() {
    document.querySelectorAll(".settings-fab, .settings-fab-v2, .settings-overlay, .settings-overlay-v2, .reader-quick-settings, .reader-quick-settings-v2").forEach(function (node) {
      if (!node.classList.contains("zb-settings-overlay")) {
        node.setAttribute("aria-hidden", "true");
      }
    });
  }
  function initCleanSettings() {
    applyCleanSettings();
    ensureSheet();
    ensureButtons();
    cleanupOldUi();
    interceptOldReaderSettings();
    try { window.localStorage.removeItem(CONTROLS_KEY); } catch (error) {}
    document.body.classList.remove("reader-controls-hidden");
    [0, 150, 500, 1200].forEach(function (delay) {
      window.setTimeout(function () { applyCleanSettings(); ensureButtons(); cleanupOldUi(); updateSheetState(); }, delay);
    });
    try {
      const observer = new MutationObserver(function () { cleanupOldUi(); ensureButtons(); });
      observer.observe(document.body, { childList: true, subtree: true });
    } catch (error) {}
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initCleanSettings);
  } else {
    initCleanSettings();
  }
})();
