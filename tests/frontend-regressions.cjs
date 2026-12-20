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

test('chapter position is isolated per account and validates book/chapter identity', () => {
  const { api, context } = harness('settings.js', 'normalizeChapterPosition, storeChapterPosition, cachedChapterPosition');
  const storage = new Map();
  context.localStorage = {getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key,value)};
  context.window.ZEFIRKI_VIEWER = {authenticated:true,user_id:10};
  const item = {novelId:'2',chapterId:'2-5-1', scrollPosition:.42, scrollPositionPx:801, updatedAt:123};
  api.storeChapterPosition(item);
  assert.equal(api.cachedChapterPosition('2','2-5-1').scrollPosition, .42);
  assert.equal(api.cachedChapterPosition('3','2-5-1'), null);
  context.window.ZEFIRKI_VIEWER.user_id = 20;
  assert.equal(api.cachedChapterPosition('2','2-5-1'), null);
});

test('direct chapter load uses a single chapter position request, not the full library state', async () => {
  const {api, context} = harness('settings.js', 'loadChapterPosition, cachedChapterPosition');
  const storage = new Map();
  context.localStorage = {getItem: key => storage.get(key) || null, setItem: (key,value) => storage.set(key,value)};
  context.window.ZEFIRKI_VIEWER = {authenticated:true,user_id:10};
  const requests = [];
  context.fetch = async (url) => {
    requests.push(url);
    return {ok:true,json:async()=>({position:{novel_id:2,chapter_id:'2-5-1',scroll_position:.31,scroll_position_px:200,updated_at:'2026-01-01T00:00:00Z'}})};
  };
  await api.loadChapterPosition({dataset:{novelId:'2',chapterId:'2-5-1'}});
  assert.deepEqual(requests,['/api/user/chapter-position?novel_id=2&chapter_id=2-5-1']);
  assert.equal(api.cachedChapterPosition('2','2-5-1').scrollPosition,.31);
});

test('user scroll during hydration prevents a late server response overwriting position', async () => {
  const {api, context} = harness('settings.js', 'loadChapterPosition, storeChapterPosition, cachedChapterPosition');
  const storage = new Map();
  context.localStorage = {getItem: key => storage.get(key) || null, setItem: (key,value) => storage.set(key,value)};
  context.window.ZEFIRKI_VIEWER = {authenticated:true,user_id:10};
  let resolve;
  context.fetch = () => new Promise(done => { resolve = done; });
  const pending = api.loadChapterPosition({dataset:{novelId:'2',chapterId:'2-5'}});
  context.window.ZEFIRKI_READER_INTERACTED = true;
  api.storeChapterPosition({novelId:'2',chapterId:'2-5',scrollPosition:.4,updatedAt:123});
  resolve({ok:true,json:async()=>({position:null})});
  await pending;
  assert.equal(api.cachedChapterPosition('2','2-5').scrollPosition,.4);
});

test('completed chapter remains completed when a later progress event moves backwards', () => {
  const { api } = harness('settings.js','buildProgressPayload');
  const payload = api.buildProgressPayload({novelId:'2',chapterId:'2-1',scrollPosition:.2},['2-1']);
  assert.equal(payload.completed,true);
});

test('route feedback waits for slow navigation and explicit swipes remain the only automatic chapter transition', () => {
  const source = fs.readFileSync(path.join(__dirname,'../static/reader-experience.js'),'utf8');
  assert.match(source,/setTimeout\(\(\) => showNavigationLoader\(text\), 180\)/);
  assert.match(source,/if \(!event.defaultPrevented\) scheduleLoader/);
  const init = source.slice(source.indexOf('function initV134()'), source.indexOf('/* === v135'));
  assert.doesNotMatch(init,/initChapterInfiniteScroll\(\)/);
});

test('reader batches unchanged scroll samples and immediately syncs the 90% completion boundary', () => {
  const full = fs.readFileSync(path.join(__dirname,'../static/reader-experience.js'),'utf8');
  let source = full.slice(full.indexOf('/* === v135'),full.indexOf('/* v141 —'));
  const storage = new Map(), writes = [], network = [];
  let top = -200;
  const page = {dataset:{novelId:'2',chapterId:'2-5',chapterIndex:'4',availableChapters:'10'}};
  const element = {dataset:page.dataset,offsetHeight:1500,getBoundingClientRect:()=>({top,bottom:top+1500})};
  const doc = {
    readyState:'loading', addEventListener(){}, dispatchEvent(){},
    body:{classList:{contains:()=>false}},
    querySelector:selector => selector === '[data-chapter-page]' ? page : null
  };
  const ctx = {
    document:doc,console,
    CustomEvent: class {constructor(type,options){this.type=type;this.detail=options.detail}},
    window:{
      innerHeight:500,scrollY:200,ZEFIRKI_STATE_HYDRATED:true,
      ZEFIRKI_VIEWER:{user_id:42}, ZEFIRKI_SAVE_PROGRESS:item=>{network.push(item);return Promise.resolve()},
      ZEFIRKI_STORE_CHAPTER_POSITION:item=>writes.push(item),
      localStorage:{getItem:key=>storage.get(key)||null,setItem:(key,value)=>storage.set(key,value)},
      setTimeout:()=>1,clearTimeout(){}
    }
  };
  const end=source.lastIndexOf('})();');
  source=source.slice(0,end)+'globalThis.api={saveVisibleProgress,flushPendingProgress,progressSampleChanged};\n'+source.slice(end);
  vm.runInNewContext(source,ctx);
  ctx.api.saveVisibleProgress(element);
  ctx.api.saveVisibleProgress(element);
  assert.equal(writes.length,1);
  assert.equal(network.length,0);
  top=-901;
  ctx.api.saveVisibleProgress(element);
  assert.equal(writes.length,2);
  assert.equal(network.length,1);
  assert.ok(network[0].scrollPosition >= .9);
  ctx.api.saveVisibleProgress(element,{sync:true});
  assert.equal(network.length,1);
});

test('library search preserves Cyrillic and CJK, supports typos, and uses exact catalogue tags', () => {
  const { api } = harness('settings.js', 'cardMatchesQuery,cardMatchesFilterChip');
  const card = { dataset: {novelTitle:'Ёжик и тайна', originalTitle:'翠竹', description:'Романтика в истории, слэш не указан', tags:'Сянься/Уся\nДворцы/Интриги', relation:'Гет'}, classList:{contains:()=>false} };
  assert.equal(api.cardMatchesQuery(card,'ежик 翠竹'), true);
  assert.equal(api.cardMatchesQuery(card,'историа'), true);
  assert.equal(api.cardMatchesFilterChip(card,'Романтика'), false);
  assert.equal(api.cardMatchesFilterChip(card,'Сянься/Уся'), true);
  assert.equal(api.cardMatchesFilterChip(card,'Сянься'), false);
  assert.equal(api.cardMatchesFilterChip(card,'Слэш'), false);
  assert.equal(api.cardMatchesFilterChip(card,'Гет'), true);
});

test('facets omit only their own group, and selections combine OR within / AND across', () => {
  const {api} = harness('settings.js','compileLibraryFilter,evaluateLibraryFilter,matchesLibraryFacet');
  const card = {dataset:{novelTitle:'Лотосинка',tags:'Сянься/Уся',status:'completed',cardState:'start'},classList:{contains:()=>false}};
  const filter = api.compileLibraryFilter({query:'лотос',chips:['Романтика','Сянься/Уся','in_progress']});
  const result = api.evaluateLibraryFilter(card,filter);
  assert.equal(result.queryMatches,true);
  assert.deepEqual(Array.from(result.failedGroups),['project']);
  assert.equal(api.matchesLibraryFacet(result,'project'),true);
  assert.equal(api.matchesLibraryFacet(result,'tag'),false);
  assert.equal(api.matchesLibraryFacet(api.evaluateLibraryFilter(card,api.compileLibraryFilter({query:'zzzzzz',chips:[]})),'tag'),false);
});

test('library read count deduplicates per novel and keeps split chapter IDs', () => {
  const {api} = harness('settings.js','indexReadCounts');
  const counts = api.indexReadCounts(['1-3','1-3','1-3-1','11-3']);
  assert.equal(counts.get('1'),2);
  assert.equal(counts.get('11'),1);
});

test('library list reconciliation does not detach unchanged cards', () => {
  const {api} = harness('settings.js','reconcileLibraryList');
  let moves=0;
  const container={children:[],insertBefore(card,anchor){
    moves++;
    const old=this.children.indexOf(card);
    if(old>=0)this.children.splice(old,1);
    this.children.splice(anchor===null?this.children.length:this.children.indexOf(anchor),0,card);
  }};
  const make=()=>({parentNode:container,get nextElementSibling(){
    return container.children[container.children.indexOf(this)+1]||null;
  }});
  const a=make(), b=make(), c=make();
  container.children=[a,b,c];
  api.reconcileLibraryList(container,[a,b,c]);
  assert.equal(moves,0);
  api.reconcileLibraryList(container,[c,a,b]);
  assert.deepEqual(container.children,[c,a,b]);
  const before=moves;
  api.reconcileLibraryList(container,[c,a,b]);
  assert.equal(moves,before);
});

test('reader scrolling respects reduced motion and older WebViews', () => {
  const {api,context} = harness('settings.js','readerScrollBehavior');
  assert.equal(api.readerScrollBehavior(),'smooth');
  context.window.matchMedia = query => ({ matches:query.includes('reduce') });
  assert.equal(api.readerScrollBehavior(),'auto');
  context.window.matchMedia = () => ({matches:false});
  assert.equal(api.readerScrollBehavior(),'smooth');
});

test('iOS fullscreen falls back to expand on older Telegram API, without repeated requests', () => {
  const events = {}, classes = new Set(), css = {};
  let expanded = 0, requests = 0;
  const tg = {
    platform: 'ios', colorScheme: 'dark', isFullscreen: false, isExpanded: false,
    isVersionAtLeast: () => false, expand() { expanded++; this.isExpanded = true; },
    requestFullscreen() { requests++; }, onEvent(name, fn) { events[name] = fn; },
  };
  const doc = {documentElement: {dataset: {}, style: {setProperty(k,v){ css[k]=v; }},
      classList: {toggle(name, on) { on ? classes.add(name) : classes.delete(name); }}},
    body: {dataset: {}}, addEventListener(name, fn) {events[name]=fn;}};
  const context = {window: {Telegram:{WebApp:tg}, addEventListener(){}}, document:doc,
    navigator:{userAgent:'iPhone'}, localStorage:{getItem(){return '{"readerTheme":"cream","siteTheme":"dark"}';}},
    matchMedia:()=>({matches:false,addEventListener(){}})};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../static/app-appearance.js'),'utf8'), context);
  events.DOMContentLoaded();
  context.window.ZEFIRKI_APPEARANCE.initTelegramViewport();
  assert.equal(expanded, 1);
  assert.equal(requests, 0);
  assert.equal(doc.body.dataset.readerTheme, 'dark');
  assert.equal(css['--reader-page-bg'], '#20150f');
  assert.equal(classes.has('tg-app-fullscreen'), false);
});

test('iOS fullscreen reserves native controls before inset events, survives already-fullscreen, and resets on exit', () => {
  const events={}, classes=new Set(), css={};
  let requests=0;
  const tg={platform:'ios',colorScheme:'dark',isFullscreen:false,isExpanded:true,
    isVersionAtLeast:()=>true,requestFullscreen(){ requests++; },
    safeAreaInset:{top:0,bottom:0}, contentSafeAreaInset:{top:0,bottom:0},
    onEvent(name,fn){events[name]=fn;}};
  const doc={documentElement:{dataset:{},style:{setProperty(k,v){css[k]=v;}},
    classList:{toggle(name,on){on?classes.add(name):classes.delete(name);}}},
    body:{dataset:{}},addEventListener(name,fn){events[name]=fn;}};
  const context={window:{Telegram:{WebApp:tg},addEventListener(){}},document:doc,
    navigator:{userAgent:'iPhone'},localStorage:{getItem(){return '{}';}},
    matchMedia:()=>({matches:false,addEventListener(){}})};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../static/app-appearance.js'),'utf8'),context);
  assert(classes.has('tg-app-ios-fullscreen'), 'safe spacing must be ready before first paint');
  events.DOMContentLoaded();
  assert.equal(requests,1);
  assert(classes.has('tg-app-ios-fullscreen'));
  events.fullscreenFailed({error:'ALREADY_FULLSCREEN'});
  assert(classes.has('tg-app-ios-fullscreen'));
  tg.safeAreaInset.top=59;
  tg.contentSafeAreaInset.top=40;
  events.contentSafeAreaChanged();
  assert.equal(css['--tg-app-safe-top'],'99px');
  tg.isFullscreen=false;
  events.fullscreenChanged();
  assert(!classes.has('tg-app-ios-fullscreen'));
  assert.equal(css['--tg-app-safe-top'],'0px');
  // CSS also covers WebViews giving only CSS variables or initially zero values.
  const layout=fs.readFileSync(path.join(__dirname,'../static/reader-polish.css'),'utf8');
  assert.match(layout,/--app-safe-top: max\(96px, var\(--app-native-safe-top\)\)/);
  assert.match(layout,/--tg-content-safe-area-inset-top/);
});

test('launcher routes shared chapters, keeps launch fragment and rejects injected path', () => {
  const source = fs.readFileSync(path.join(__dirname, '../launcher/index.html'), 'utf8');
  const code = source.slice(source.indexOf('      function chapterLaunchId()'), source.indexOf('      async function isBackendReady()'));
  function target(pathname, search='', hash='', telegram={}) {
    const location={pathname,search,hash,origin:'https://launcher.test'};
    const context={window:{location,Telegram:{WebApp:telegram}},location,URL,URLSearchParams,BACKEND_ORIGIN:'https://reader.test'};
    return new URL(vm.runInNewContext(code+'\nbuildTargetUrl()',context));
  }
  let url=target('/', '', '#tgWebAppData='+encodeURIComponent('start_param=chapter_3-52-2&auth_date=1'));
  assert.equal(url.pathname,'/chapter/3-52-2');
  assert.equal(url.searchParams.get('shared'),'1');
  assert.ok(url.hash.includes('auth_date'));
  url=target('/index.html','?startapp=chapter_1-0');
  assert.equal(url.pathname,'/chapter/1-0');
  assert.equal(url.searchParams.get('shared'),'1');
  url=target('/chapter/1-3','?shared=1');
  assert.equal(url.searchParams.get('shared'),'1');
  assert.equal(target('/','?startapp=chapter_1-2%2F..%2Fsecret').pathname,'/library');
  assert.equal(target('/','', '', {initDataUnsafe:{start_param:'chapter_2-3'}}).pathname,'/chapter/2-3');
  assert.equal(target('/').pathname,'/library');
});

function fullscreenHarness({native = true, browser = true, nativeFails = false, nativeVersion = true, initiallyFullscreen = false, inheritedFullscreen = false, rawBridge = false} = {}) {
  const { api, context, node } = harness('settings.js', 'initAppFullscreenButton');
  let enterNative = 0, exitNative = 0, enterBrowser = 0, exitBrowser = 0;
  let click, timers = new Map(), seq = 0;
  const events = {};
  const button = node('[data-app-size-toggle]');
  button.addEventListener = (name, fn) => { if (name === 'click') click = fn; };
  button.setAttribute = (name, value) => { button[name] = value; };
  context.navigator = {userAgent:'Mozilla/5.0 Desktop'};
  context.document.documentElement = {};
  context.document.fullscreenEnabled = browser;
  context.document.documentElement.requestFullscreen = function() {
    enterBrowser++; context.document.fullscreenElement = this; return Promise.resolve();
  };
  context.document.exitFullscreen = function() {
    exitBrowser++; context.document.fullscreenElement = null; return Promise.resolve();
  };
  if (native) {
    const tg = {
      platform:'tdesktop', initData:'signed', isFullscreen:initiallyFullscreen,
      isVersionAtLeast: () => nativeVersion,
      onEvent(name, fn) { events[name] = fn; },
      requestFullscreen() {
        enterNative++;
        if (nativeFails) { events.fullscreenFailed({error:'UNSUPPORTED'}); return; }
        this.isFullscreen = true; events.fullscreenChanged();
      },
      exitFullscreen() { exitNative++; this.isFullscreen = false; context.window.ZEFIRKI_APPEARANCE = undefined; events.fullscreenChanged(); },
    };
    context.window.Telegram = {WebApp:tg};
    if (rawBridge) context.window.Telegram.WebView = {postEvent(name) {
      if (name === 'web_app_exit_fullscreen') { exitNative++; tg.isFullscreen = false; events.fullscreenChanged(); }
      if (name === 'web_app_request_fullscreen') { enterNative++; tg.isFullscreen = true; events.fullscreenChanged(); }
    }};
  }
  context.window.setTimeout = cb => { timers.set(++seq, cb); return seq; };
  context.window.clearTimeout = id => timers.delete(id);
  context.window.alert = () => {};
  if (inheritedFullscreen) context.window.ZEFIRKI_APPEARANCE = {isNativeFullscreen: () => true};
  api.initAppFullscreenButton();
  return { button, click: () => click(), counts: () => [enterNative, exitNative, enterBrowser, exitBrowser] };
}

test('fullscreen button prefers native Telegram desktop and toggles corner icons on enter/exit', async () => {
  const h = fullscreenHarness();
  assert.equal(h.button.hidden, false);
  assert.match(h.button.innerHTML, /M9 4H4v5/);
  await h.click();
  assert.deepEqual(h.counts(), [1,0,0,0]);
  assert.equal(h.button['aria-pressed'], 'true');
  assert.match(h.button.innerHTML, /M4 9h5V4/);
  await h.click();
  assert.deepEqual(h.counts(), [1,1,0,0]);
  assert.equal(h.button['aria-pressed'], 'false');
});

test('unsupported Telegram does not attempt browser fullscreen and permits native retry', async () => {
  const h = fullscreenHarness({nativeFails:true});
  await h.click(); await h.click();
  assert.deepEqual(h.counts(), [2,0,0,0]);
  assert.equal(h.button['aria-pressed'], 'false');
});
test('browser fullscreen works outside Telegram only', async () => {
  const h = fullscreenHarness({native:false});
  await h.click(); assert.deepEqual(h.counts(), [0,0,1,0]);
  await h.click(); assert.equal(h.button['aria-pressed'], 'false');
  const old = fullscreenHarness({nativeVersion:false});
  await old.click(); assert.deepEqual(old.counts(), [0,0,0,0]);
});

test('missing shared chapter fallback consumes Telegram start parameter and prevents library relaunch', () => {
  const source = fs.readFileSync(path.join(__dirname, '../static/settings.js'), 'utf8');
  const code = source.slice(source.indexOf('  (function routeSharedChapter()'), source.indexOf('  const STORAGE_KEYS'));
  const storage = new Map(), redirects = [];
  const sessionStorage = {getItem: k => storage.get(k), setItem: (k,v) => storage.set(k,v)};
  const window = {Telegram:{WebApp:{initDataUnsafe:{start_param:'chapter_999-254',auth_date:123}}}};
  const location = {pathname:'/library',search:'?notice=chapter-not-found',hash:'#tgWebAppVersion=8.0',replace: path=>redirects.push(path)};
  const ctx = {window, location, sessionStorage, URLSearchParams};
  vm.runInNewContext(code,ctx);
  assert.equal(redirects.length,0);
  assert.equal(storage.get('zb_chapter_launch:chapter_999-254:123'),'1');
  location.search='';
  vm.runInNewContext(code,ctx);
  assert.equal(redirects.length,0);
  window.Telegram.WebApp.initDataUnsafe.auth_date=124;
  vm.runInNewContext(code,ctx);
  assert.deepEqual(redirects,['/chapter/999-254?shared=1#tgWebAppVersion=8.0']);
});

test('missing chapter toast consumes only its notice query and removes itself after animation', () => {
  const {api,context,node} = harness('settings.js','initMissingChapterNotice');
  const toast = node('[data-chapter-missing-notice]');
  let animated,removed=0,changed,fallback;
  toast.addEventListener = (name,fn) => {if(name==='animationend')animated=fn;};
  toast.remove=()=>{removed++;};
  context.window.location.href = 'https://reader.test/novel/test-book?notice=chapter-not-found&keep=1#tgWebAppVersion=8.0';
  context.window.history = {state:{},replaceState:(_state,_title,url)=>{changed=url;}};
  context.window.setTimeout=(fn,ms)=>{assert.equal(ms,3200);fallback=fn;};
  api.initMissingChapterNotice();
  assert.equal(changed,'/novel/test-book?keep=1#tgWebAppVersion=8.0');
  animated();
  assert.equal(removed,1);
  assert.equal(typeof fallback,'function');
});

test('desktop automatically requests fullscreen once', () => {
  const events = {}, classes = new Set(), css = {};
  let expanded = 0, requests = 0;
  const tg = {
    platform: 'tdesktop', colorScheme: 'dark', isFullscreen: false, isExpanded: false,
    isVersionAtLeast: () => true, expand() { expanded++; this.isExpanded = true; },
    requestFullscreen() { requests++; }, onEvent(name, fn) { events[name] = fn; },
  };
  const doc = {documentElement: {dataset: {}, style: {setProperty(k,v){ css[k]=v; }},
      classList: {toggle(name, on) { on ? classes.add(name) : classes.delete(name); }}},
    body: {dataset: {}}, addEventListener(name, fn) {events[name]=fn;}};
  const context = {window: {Telegram:{WebApp:tg}, addEventListener(){}}, document:doc,
    navigator:{userAgent:'Desktop'}, localStorage:{getItem(){return '{"readerTheme":"cream","siteTheme":"dark"}';}},
    matchMedia:()=>({matches:false,addEventListener(){}})};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../static/app-appearance.js'),'utf8'), context);
  events.DOMContentLoaded();
  context.window.ZEFIRKI_APPEARANCE.initTelegramViewport();
  assert.equal(expanded, 1);
  assert.equal(requests, 1);
  assert.equal(doc.body.dataset.readerTheme, 'dark');
  assert.equal(css['--reader-page-bg'], '#20150f');
  assert.equal(classes.has('tg-app-fullscreen'), false);
});


 test('desktop already fullscreen on launch exits on first click and reenters', async () => {
  for (const opts of [{initiallyFullscreen:true},{inheritedFullscreen:true}]) {
    const h = fullscreenHarness(opts);
    assert.equal(h.button['aria-pressed'], 'true');
    await h.click();
    assert.deepEqual(h.counts(), [0,1,0,0]);
    assert.equal(h.button['aria-pressed'], 'false');
    await h.click();
    assert.deepEqual(h.counts(), [1,1,0,0]);
  }
});

test('native bridge exits inherited fullscreen even when SDK initially reports false', async () => {
  const h = fullscreenHarness({inheritedFullscreen:true, rawBridge:true});
  await h.click();
  assert.deepEqual(h.counts(), [0,1,0,0]);
  assert.equal(h.button['aria-pressed'], 'false');
  await h.click();
  assert.deepEqual(h.counts(), [1,1,0,0]);
  assert.equal(h.button['aria-pressed'], 'true');
});

test('shared fullscreen controller uses same SDK for auto, exit and reentry across navigation', () => {
  const source = fs.readFileSync(path.join(__dirname,'../static/fullscreen.js'),'utf8');
  const storage = new Map(), calls = [];
  function boot(hash='', initial=false) {
    const events = {};
    const tg = {platform:'tdesktop',initData:'signed',isFullscreen:initial,isVersionAtLeast:()=>true,
      onEvent(name,fn){events[name]=fn;},requestFullscreen(){calls.push('enter');},exitFullscreen(){calls.push('exit');}};
    const window = {Telegram:{WebApp:tg},location:{hash},sessionStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)},setTimeout:()=>1,clearTimeout(){}};
    vm.runInNewContext(source,{window,navigator:{userAgent:'Desktop'},URLSearchParams,console});
    return {controller:window.ZEFIRKI_FULLSCREEN,tg,events};
  }
  let h=boot(); h.controller.auto(); assert.deepEqual(calls,['enter']);
  h.tg.isFullscreen=true; h.events.fullscreenChanged();
  h=boot(); h.controller.auto(); assert.equal(h.controller.active(),true);
  h.controller.toggle(); assert.deepEqual(calls,['enter','exit']);
  h.events.fullscreenChanged(); assert.equal(h.controller.active(),false);
  h=boot('#zefirkiFullscreen=1'); h.controller.auto(); assert.equal(h.controller.active(),false);
  h.controller.toggle(); assert.deepEqual(calls,['enter','exit','enter']);
  h.tg.isFullscreen=true; h.events.fullscreenChanged(); assert.equal(h.controller.active(),true);
});
test('launcher and reader ship identical fullscreen controller', () => {
  assert.equal(fs.readFileSync(path.join(__dirname,'../static/fullscreen.js'),'utf8'),fs.readFileSync(path.join(__dirname,'../launcher/fullscreen.js'),'utf8'));
});
