// Run with: node --test tests/frontend-regressions.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function harness(file, exports) {
  const nodes = new Map();
  const listeners = new Map();
  function node(selector) {
    if (!nodes.has(selector)) nodes.set(selector, {
      dataset: {}, hidden: true, textContent: '', disabled: false,
      classList: { add() {}, remove() {} },
      querySelector: node, querySelectorAll: () => [], focus() {},
      addEventListener() {}, setAttribute() {},
    });
    return nodes.get(selector);
  }
  const document = {
    readyState: 'loading', querySelector: node, querySelectorAll: (s) => [node(s)],
    addEventListener(name, cb) { listeners.set(name, cb); },
  };
  const context = {
    document, URL, console, Intl, Map, Math,
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
  };
  context.window = {
    location: { origin: 'https://reader.test' },
    sessionStorage: { getItem() { throw Error('blocked'); }, setItem() { throw Error('blocked'); }, removeItem() { throw Error('blocked'); } },
    addEventListener() {}, dispatchEvent() {},
  };
  let source = fs.readFileSync(path.join(__dirname, '../static', file), 'utf8');
  source = source.replace('  initialize();', '');
  const end = source.lastIndexOf('})();');
  source = source.slice(0, end) + `globalThis.api = {${exports}};\n` + source.slice(end);
  vm.runInNewContext(source, context);
  return { api: context.api, context, node, listeners };
}

test('reader preferences are shared but progress is isolated per account', () => {
  const { api, context } = harness('settings.js', 'countReadForNovel');
  context.window.ZEFIRKI_VIEWER = { authenticated: true, user_id: 10 };
  const key = context.window.ZEFIRKI_USER_STORAGE_KEY;
  assert.equal(key('zefirki_reading_history'), 'zefirki_reading_history:10');
  context.window.ZEFIRKI_VIEWER.user_id = 20;
  assert.equal(key('zefirki_reading_history'), 'zefirki_reading_history:20');
  assert.equal(key('zefirki_reader_settings'), 'zefirki_reader_settings');
  assert.equal(api.countReadForNovel(1, ['1-2','1-2','11-2','1-3-1']), 2);
});

test('server history preserves a real zero book progress', () => {
  const { api } = harness('settings.js', 'normalizeServerHistoryRow');
  assert.equal(api.normalizeServerHistoryRow({ novel_id: 1, chapter_id:'1-5', chapter_index: 4, available_chapters: 10, book_progress_percent: 0 }).bookProgressPercent, 0);
});

test('settings no longer calls any wallet endpoints', () => {
  const source = fs.readFileSync(path.join(__dirname, '../static/settings-panel.js'), 'utf8');
  assert.doesNotMatch(source, /\/api\/store\//);
});

test('retired public store assets are absent', () => {
  for (const file of ['reader-store.js','admin-store.js']) {
    assert.equal(fs.existsSync(path.join(__dirname, '../static', file)), false);
  }
});

function gateHarness() {
  const { api, context, node } = harness('settings.js', 'checkGateAccess, initTelegramAuth');
  const views = ['loading','denied','error'].map(state => {
    const view = node('[data-gate-view="' + state + '"]');
    view.dataset.gateView = state;
    view.hidden = state !== 'loading';
    return view;
  });
  const oldQueryAll = context.document.querySelectorAll;
  context.document.querySelectorAll = selector => selector === '[data-gate-view]' ? views : oldQueryAll(selector);
  const timers = new Map();
  context.sessionStorage = {
    getItem: key => timers.get(key) || null,
    setItem: (key, value) => timers.set(key, value)
  };
  context.window.Telegram = { WebApp: { initData: 'signed-launch-data' } };
  context.window.location.search = '';
  context.window.location.hash = '';
  let reloads = 0;
  context.window.location.reload = () => { reloads++; };
  context.window.setTimeout = setTimeout;
  context.window.clearTimeout = clearTimeout;
  return { api, context, node, state: () => views.find(view => !view.hidden)?.dataset.gateView, reloads: () => reloads };
}

test('first access check never shows subscription card while pending and keeps loader on success', async () => {
  const h = gateHarness();
  let resolve;
  h.context.fetch = () => new Promise(done => { resolve = done; });
  const pending = h.api.checkGateAccess();
  assert.equal(h.state(), 'loading');
  resolve({ ok: true, json: async () => ({ viewer: { authenticated:true, user_id:5, app_access:true } }) });
  await pending;
  assert.equal(h.state(), 'loading');
  assert.equal(h.reloads(), 1);
});

test('confirmed refusal reveals the subscription card without reload', async () => {
  const h = gateHarness();
  h.context.fetch = async () => ({ ok:true, json:async () => ({ viewer: { authenticated:true, user_id:5, app_access:false } }) });
  await h.api.checkGateAccess();
  assert.equal(h.state(), 'denied');
  assert.equal(h.reloads(), 0);
});

test('network and malformed responses cannot masquerade as subscription denial', async () => {
  const h = gateHarness();
  h.context.fetch = async () => ({ ok:false, status:503, json:async () => ({ error: 'down' }) });
  await h.api.checkGateAccess();
  assert.equal(h.state(), 'error');
  h.context.fetch = async () => ({ ok:true, json:async () => ({ viewer: {} }) });
  await h.api.checkGateAccess();
  assert.equal(h.state(), 'error');
  assert.equal(h.reloads(), 0);
});

test('background recheck leaves confirmed gate visible; on approval it opens the app', async () => {
  const h = gateHarness();
  h.context.fetch = async () => ({ ok:true, json:async () => ({ viewer: { authenticated:true, user_id:5, app_access:false } }) });
  await h.api.checkGateAccess();
  let resolve;
  h.context.fetch = () => new Promise(done => { resolve = done; });
  const pending = h.api.checkGateAccess({ quiet:true });
  assert.equal(h.state(), 'denied');
  resolve({ ok:true, json:async () => ({viewer:{authenticated:true,user_id:5,app_access:true}}) });
  await pending;
  assert.equal(h.state(), 'loading');
  assert.equal(h.reloads(), 1);
});

test('initial HTML hides denial and error before any JavaScript runs', () => {
  const template = fs.readFileSync(path.join(__dirname, '../templates/access_gate.html'), 'utf8');
  assert.match(template, /data-gate-view="denied" hidden/);
  assert.match(template, /data-gate-view="error" hidden/);
  assert.match(template, /data-gate-view="loading" role="status"/);
  assert.match(template, /\[data-gate-view\]\[hidden\]\s*\{ display: none !important/);
  const settings = fs.readFileSync(path.join(__dirname, '../static/settings.js'), 'utf8');
  assert.doesNotMatch(settings, /Проверяем доступ|showAuthOverlay/);
});

test('authorized user refresh is silent and unchanged access does not reload', async () => {
  const h = gateHarness();
  const viewer = { authenticated:true, user_id:5, app_access:true, role:'keeper', auth_version:4 };
  h.context.window.ZEFIRKI_VIEWER = viewer;
  h.context.fetch = async () => ({ ok:true, json:async () => ({ viewer }) });
  await h.api.initTelegramAuth();
  assert.equal(h.reloads(), 0);
});

test('missing Telegram launch data does not display the subscription card', async () => {
  const h = gateHarness();
  h.context.window.Telegram.WebApp.initData = '';
  h.context.window.setTimeout = cb => { cb(); return 1; };
  h.context.window.clearTimeout = () => {};
  h.context.fetch = () => assert.fail('must not authenticate without signed launch data');
  await h.api.checkGateAccess();
  assert.equal(h.state(), 'error');
});
