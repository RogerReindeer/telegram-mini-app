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
