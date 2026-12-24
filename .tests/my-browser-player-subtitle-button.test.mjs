import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs/promises';

const contentSource = await fs.readFile(new URL('../my-browser/extension/content.js', import.meta.url), 'utf8');
const sidepanelSource = await fs.readFile(new URL('../my-browser/extension/sidepanel.js', import.meta.url), 'utf8');
const readingUiSource = await fs.readFile(new URL('../my-browser/extension/reading-ui.js', import.meta.url), 'utf8');
const uiSource = await fs.readFile(new URL('../my-browser/extension/ui.js', import.meta.url), 'utf8');

const settle = () => new Promise(resolve => setImmediate(resolve));

function createVideoFixture({
  hostname = 'www.youtube.com',
  path = '/watch?v=first',
  preferences = {},
  floating = false,
  send = async m => (m.type === 'cindy-learning' ? {ok: true, locale: 'zh-CN', features: []} : {ok: true, enabled: false}),
  inFrame = false,
} = {}) {
  const timers = new Map(), timeouts = new Map(), sent = [], listeners = new Set(), storageListeners = new Set(), documentHandlers = {};
  let sequence = 0, stored = {...preferences};

  class Style {
    constructor() { this.props = Object.create(null); }
    setProperty(k, v) { this.props[k] = v; }
    getPropertyValue(k) { return this.props[k] || ''; }
    getPropertyPriority() { return ''; }
    removeProperty(k) { delete this.props[k]; }
  }

  class ClassList {
    constructor(node) { this.node = node; }
    _set() { return new Set(String(this.node.className || '').split(/\s+/).filter(Boolean)); }
    add(...names) { const s = this._set(); for (const n of names) s.add(n); this.node.className = [...s].join(' '); }
    remove(...names) { const s = this._set(); for (const n of names) s.delete(n); this.node.className = [...s].join(' '); }
    contains(name) { return this._set().has(name); }
    toggle(name, force) { const has = this.contains(name); const next = force === undefined ? !has : !!force; if (next) this.add(name); else this.remove(name); return next; }
  }

  class Node extends EventTarget {
    constructor(tagName = 'DIV') {
      super();
      this.tagName = tagName.toUpperCase();
      this.handlers = {};
      this.attrs = {};
      this.children = [];
      this.parentNode = null;
      this.className = '';
      this.classList = new ClassList(this);
      this.isConnected = false;
      this.hidden = false;
      this.dataset = {};
      this.textContent = '';
      this.style = new Style();
      this.textTracks = [];
      this.currentTime = 0;
      this.playbackRate = 1;
      this.paused = true;
      this.ended = false;
      this.currentSrc = 'https://video.example.test/stream.mp4';
      this.shadow = null;
      this.scrollLeft = 0;
      this.scrollWidth = 0;
      this.clientWidth = 0;
    }
    get parentElement() { return this.parentNode && this.parentNode.tagName ? this.parentNode : null; }
    get firstChild() { return this.children[0] || null; }
    addEventListener(name, fn, opts) { this.handlers[name] = fn; super.addEventListener(name, fn, opts); }
    _setConnected(flag) {
      this.isConnected = flag;
      for (const child of this.children) child._setConnected(flag);
      if (this.shadow) this.shadow._setConnected(flag);
    }
    _detach() {
      if (this.parentNode) {
        this.parentNode.children = this.parentNode.children.filter(c => c !== this);
        this.parentNode = null;
      }
      this._setConnected(false);
    }
    append(...items) {
      for (const n of items) {
        if (!n) continue;
        n._detach();
        this.children.push(n);
        n.parentNode = this;
        n._setConnected(this.isConnected);
      }
    }
    insertBefore(node, ref) {
      if (!node) return node;
      node._detach();
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx >= 0) this.children.splice(idx, 0, node);
      else this.children.push(node);
      node.parentNode = this;
      node._setConnected(this.isConnected);
      return node;
    }
    remove() { this._detach(); }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    removeAttribute(k) { delete this.attrs[k]; }
    getAttribute(k) { return Object.hasOwn(this.attrs, k) ? this.attrs[k] : null; }
    hasAttribute(k) { return Object.hasOwn(this.attrs, k); }
    attachShadow() { this.shadow = new Node('#shadow-root'); this.shadow.host = this; this.shadow._setConnected(this.isConnected); return this.shadow; }
    replaceChildren(...items) {
      for (const c of [...this.children]) c._detach();
      this.append(...items);
    }
    matches(selector) {
      if (!selector) return false;
      return selector.split(',').map(s => s.trim()).some(part => {
        if (part === '*') return true;
        if (part.startsWith('#')) return this.attrs.id === part.slice(1);
        if (part.startsWith('[') && part.endsWith(']')) {
          const inner = part.slice(1, -1);
          const eq = inner.indexOf('=');
          if (eq < 0) return this.hasAttribute(inner);
          const attr = inner.slice(0, eq);
          const val = inner.slice(eq + 1).replace(/^["']|["']$/g, '');
          return this.getAttribute(attr) === val;
        }
        if (part.includes('.')) {
          const tokens = part.split('.');
          const tag = tokens[0];
          const classes = tokens.slice(1);
          if (tag && this.tagName !== tag.toUpperCase()) return false;
          return classes.every(c => this.classList.contains(c));
        }
        return this.tagName === part.toUpperCase();
      });
    }
    closest(selector) {
      let cur = this;
      while (cur && cur.tagName) {
        if (cur.matches(selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    querySelectorAll(selector) {
      const out = [];
      const walk = node => {
        for (const child of node.children) {
          if (child.matches(selector)) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    getClientRects() { return [{width: 640, height: 360}]; }
    getBoundingClientRect() { return {top: 0, left: 0, right: 640, bottom: 360, width: 640, height: 360}; }
    focus() {}
  }

  const documentElement = new Node('html');
  documentElement.isConnected = true;
  const head = new Node('head');
  const body = new Node('body');
  documentElement.append(head, body);

  const player = new Node('div');
  if (floating) {
    player.className = 'player video_player';
  } else {
    player.setAttribute('id', 'movie_player');
    player.className = 'html5-video-player';
  }
  const video = new Node('video');
  const nativeCc = new Node('button');
  nativeCc.className = 'ytp-subtitles-button';
  let controls = null;
  if (!floating) {
    controls = new Node('div');
    controls.className = 'ytp-right-controls';
    controls.append(nativeCc);
    player.append(video, controls);
  } else {
    player.append(video, nativeCc);
  }
  body.append(player);

  const document = new EventTarget();
  document.documentElement = documentElement;
  document.head = head;
  document.body = body;
  document.title = 'Fixture Video';
  document.hidden = false;
  document.fullscreenElement = null;
  document.createElement = tag => new Node(tag);
  document.createElementNS = (_ns, tag) => new Node(tag);
  document.querySelector = sel => documentElement.querySelector(sel);
  document.querySelectorAll = sel => documentElement.querySelectorAll(sel);
  const addDocumentListener = document.addEventListener.bind(document);
  document.addEventListener = (name, fn, opts) => {
    documentHandlers[name] = fn;
    addDocumentListener(name, fn, opts);
  };

  function setPreferences(value) {
    const oldValue = stored;
    stored = {...value};
    for (const fn of storageListeners) {
      fn({cindyReadingPreferences: {oldValue, newValue: stored}}, 'local');
    }
  }

  const chrome = {
    runtime: {
      id: 'fixture',
      getURL: p => 'chrome-extension://fixture/' + p,
      sendMessage: m => { sent.push(m); return Promise.resolve(send(m)); },
      onMessage: {addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn)},
    },
    storage: {
      local: {
        get: async () => ({cindyReadingPreferences: {...stored}}),
        set: async data => setPreferences(data.cindyReadingPreferences),
      },
      onChanged: {addListener: fn => storageListeners.add(fn), removeListener: fn => storageListeners.delete(fn)},
    },
  };

  const win = new EventTarget();
  win.parent = inFrame ? {} : win;
  win.getSelection = () => ({toString: () => ''});

  const context = {
    chrome,
    document,
    Event,
    Element: Node,
    HTMLElement: Node,
    window: win,
    innerWidth: 1280,
    innerHeight: 720,
    location: {href: `https://${hostname}${path}`, hostname, origin: `https://${hostname}`, pathname: path},
    AbortController,
    getComputedStyle: () => ({position: 'relative', visibility: 'visible', opacity: '1', display: 'block', backgroundColor: 'rgb(255,255,255)'}),
    ResizeObserver: class { observe() {} disconnect() {} },
    MutationObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    CindySubtitlePlayback: {create: () => ({update() {}, dispose() {}, buffering: false})},
    CindyLearning: {
      uuid: () => 'fixture-request-' + (++sequence),
      validTarget: v => typeof v === 'string' && v.length > 0,
      languageName: v => v,
      sameLanguage: () => false,
      pickCaptionTrack: () => -1,
      subtitleBuffer: () => ({ahead: 0, ready: false, complete: false}),
      subtitlePreparation: () => ({percent: 0, done: 0, total: 0, ahead: 0, complete: false, stage: 'reading'}),
      pendingSubtitleChunks: () => [],
      backgroundSubtitleChunk: () => null,
      subtitleDocument: () => [],
      cleanSubtitleText: s => s,
    },
    CindyUI: {
      copy: () => ({
        close: 'Close',
        video: 'Subtitles',
        videoTranslate: 'Translate video subtitles',
        settings: 'Settings',
        working: 'Working…',
        cancel: 'Cancel',
        bilingualSubtitles: 'Bilingual subtitles',
        subtitleSettings: 'Subtitle settings',
        closeSettings: 'Close settings',
        retrySubtitles: 'Retry subtitles',
        useSiteCaptions: 'Turn on site captions, then retry',
        subtitles: 'Import SRT / VTT',
        waitSubtitles: 'Waiting…',
        noCaptions: 'No captions',
        cindySubtitles: 'Cindy subtitles',
        show: 'Show',
        both: 'Bilingual',
        translationShort: 'Translation',
        videoLanguage: 'Subtitle language',
        subtitleSize: 'Subtitle size',
        small: 'Small',
        medium: 'Medium',
        large: 'Large',
        captionTheme: 'Caption style',
        dark: 'Dark',
        light: 'Light',
        learning: 'Learning',
        options: 'Options',
        bufferPause: 'Wait for subtitles before playing',
        autoVideo: 'Turn on subtitles automatically for videos',
        playerSubtitleButton: 'Show subtitle button in video player',
        backgroundFill: 'Translate ahead',
        backgroundFillHint: 'Hint',
        subtitleFiles: 'Subtitle file',
        export: 'Export',
        modelSettings: 'Model settings',
        off: 'Off',
        offHint: 'Off hint',
        errorDetails: 'Details',
        restore: 'Restore',
        translatePage: 'Translate this page',
        restoreHint: 'Restore hint',
        readHint: 'Read hint',
        target: 'Translate to',
        autoSite: 'Translate this site automatically',
      }),
      subtitleStatusCopy: () => ({
        ready: 'Ready',
        preparingShort: 'Preparing',
        needsRetry: 'Retry needed',
        paused: 'Paused',
        title: 'Subtitle preparation',
        stages: {reading: 'Reading', paused: 'Paused', prepared: 'Ready', failed: 'Failed'},
        preparedTo: 'Prepared to {time}',
        preparingTo: 'Preparing {time}',
        preparingStart: 'Preparing start',
        saved: 'Saved',
        cacheHit: 'Hit',
        cacheFailed: 'Failed',
        temporary: 'Temp',
        retranslate: 'Retranslate',
        preparing: 'Preparing',
        emptyTimeout: 'Timeout',
      }),
      css: '',
      languagePicker: () => new Node('div'),
      languageList: () => new Node('div'),
      error: () => 'err',
      errorDetail: c => String(c || ''),
    },
    speechSynthesis: {cancel() {}},
    setInterval: fn => { const id = ++sequence; timers.set(id, fn); return id; },
    clearInterval: id => timers.delete(id),
    setTimeout: (fn, ms) => { const id = ++sequence; timeouts.set(id, {fn, ms}); return id; },
    clearTimeout: id => timeouts.delete(id),
  };

  vm.runInNewContext(contentSource, context);

  return {
    chrome,
    context,
    document,
    player,
    controls,
    video,
    nativeCc,
    timers,
    timeouts,
    sent,
    listeners,
    documentHandlers,
    setPreferences,
    preferences: () => stored,
    entries: () => document.querySelectorAll('[data-cindy-player-entry]'),
    sessionControls: () => document.querySelectorAll('[data-cindy-player-control]'),
    captionOverlays: () => document.querySelectorAll('[data-cindy-captions]'),
    tick: () => { for (const fn of [...timers.values()]) fn(); },
  };
}

test('sidepanel and in-player UI define playerSubtitleButton copy for both en and zh-CN', () => {
  assert.match(sidepanelSource, /playerSubtitleButton:'Show subtitle button in video player'/);
  assert.match(sidepanelSource, /playerSubtitleButton:'在播放器内显示字幕按钮'/);
  assert.match(sidepanelSource, /subtitles:'Subtitles'/);
  assert.match(sidepanelSource, /subtitles:'字幕'/);
  assert.match(sidepanelSource, /toggleRow\(copy\.autoVideo,'',prefs\.autoVideo!==false,[\s\S]*?toggleRow\(copy\.playerSubtitleButton,'',prefs\.playerSubtitleButton!==false,v=>savePrefs\(\{playerSubtitleButton:v\}\)\)/);

  const uiCtx = {globalThis: {}};
  uiCtx.globalThis = uiCtx;
  vm.runInNewContext(uiSource, uiCtx);
  uiCtx.CindyLearning = {languages: {}, commonLanguages: [], languageName: v => v, validTarget: () => false};
  vm.runInNewContext(readingUiSource, uiCtx);
  assert.equal(uiCtx.CindyUI.copy('en').playerSubtitleButton, 'Show subtitle button in video player');
  assert.equal(uiCtx.CindyUI.copy('zh-CN').playerSubtitleButton, '在播放器内显示字幕按钮');
});

test('player subtitle button is on by default for control-bar and floating players', async () => {
  const yt = createVideoFixture({hostname: 'www.youtube.com', preferences: {autoVideo: false}});
  await settle(); await settle();
  assert.equal(yt.entries().length, 1);
  assert.equal(yt.entries()[0].parentElement, yt.controls);

  const dm = createVideoFixture({hostname: 'www.dailymotion.com', floating: true, preferences: {autoVideo: false}});
  await settle(); await settle();
  assert.equal(dm.entries().length, 1);
  assert.equal(dm.entries()[0].parentElement, dm.player);
});

test('saved playerSubtitleButton:false prevents mounting across startup, ticks, navigation, and hover without touching native controls', async () => {
  const yt = createVideoFixture({hostname: 'www.youtube.com', preferences: {autoVideo: false, playerSubtitleButton: false}});
  // Even before storage settles, button must not flash.
  assert.equal(yt.entries().length, 0);
  await settle(); await settle();
  assert.equal(yt.entries().length, 0);
  assert.equal(yt.nativeCc.isConnected, true, 'native site caption control remains untouched');

  yt.tick();
  yt.document.dispatchEvent(new Event('yt-navigate-finish'));
  yt.context.location.href = 'https://www.youtube.com/watch?v=second';
  yt.tick();
  await settle();
  assert.equal(yt.entries().length, 0, 'SPA navigation keeps player button hidden');

  const dm = createVideoFixture({hostname: 'www.dailymotion.com', floating: true, preferences: {autoVideo: false, playerSubtitleButton: false}});
  assert.equal(dm.entries().length, 0);
  await settle(); await settle();
  dm.tick();
  dm.documentHandlers.pointerover?.({target: dm.video});
  for (const {fn} of [...dm.timeouts.values()]) fn();
  await settle();
  assert.equal(dm.entries().length, 0, 'floating player button stays hidden after hover and timer ticks');
  assert.equal(dm.nativeCc.isConnected, true);

  // Embedded iframe also respects saved preference without autoOpen reading storage.
  const embedded = createVideoFixture({hostname: 'www.youtube.com', path: '/embed/abc', inFrame: true, preferences: {playerSubtitleButton: false}});
  await settle(); await settle();
  embedded.tick();
  assert.equal(embedded.entries().length, 0, 'embedded player frame respects playerSubtitleButton:false');
});

test('storage changes hide and restore player buttons immediately without altering autoVideo', async () => {
  const yt = createVideoFixture({hostname: 'www.youtube.com', preferences: {autoVideo: false}});
  await settle(); await settle();
  assert.equal(yt.entries().length, 1);

  yt.setPreferences({autoVideo: false, playerSubtitleButton: false});
  assert.equal(yt.entries().length, 0, 'turning off immediately hides control-bar entry');
  assert.equal(yt.preferences().autoVideo, false, 'autoVideo preference is untouched');
  assert.equal(yt.captionOverlays().length, 0);

  yt.setPreferences({autoVideo: false, playerSubtitleButton: true});
  assert.equal(yt.entries().length, 1, 'turning back on immediately restores control-bar entry');
  assert.equal(yt.captionOverlays().length, 0, 're-enabling button does not auto-start subtitles when autoVideo is false');

  const dm = createVideoFixture({hostname: 'www.dailymotion.com', floating: true, preferences: {autoVideo: false}});
  await settle(); await settle();
  assert.equal(dm.entries().length, 1);
  dm.setPreferences({autoVideo: false, playerSubtitleButton: false});
  assert.equal(dm.entries().length, 0, 'turning off immediately hides floating entry');
  dm.setPreferences({autoVideo: false, playerSubtitleButton: true});
  assert.equal(dm.entries().length, 1, 'turning back on immediately restores floating entry');
});

test('late startup read and in-flight configure cannot undo a newer playerSubtitleButton storage change', async () => {
  let resolveStartup;
  const f1 = createVideoFixture({hostname: 'www.youtube.com', preferences: {autoVideo: false}});
  f1.chrome.storage.local.get = () => new Promise(resolve => { resolveStartup = resolve; });
  await settle();
  f1.setPreferences({autoVideo: false, playerSubtitleButton: false});
  assert.equal(f1.entries().length, 0);
  resolveStartup({cindyReadingPreferences: {autoVideo: false, playerSubtitleButton: true}});
  await settle(); await settle();
  assert.equal(f1.entries().length, 0, 'stale startup read must not restore hidden button');

  let resolveLegacy;
  const f2 = createVideoFixture({
    hostname: 'www.youtube.com',
    preferences: {autoVideo: false, playerSubtitleButton: true},
    send: m => (m.request?.op === 'preferences'
      ? new Promise(resolve => { resolveLegacy = resolve; })
      : {ok: true, enabled: false, locale: 'zh-CN', features: []}),
  });
  await settle(); await settle();
  assert.equal(f2.entries().length, 1);
  const replies = [];
  [...f2.listeners][0]({type: 'cindy-ui', action: 'settings'}, {id: 'fixture'}, r => replies.push(r));
  await settle(); await settle();
  assert.equal(typeof resolveLegacy, 'function');
  f2.setPreferences({autoVideo: false, playerSubtitleButton: false});
  assert.equal(f2.entries().length, 0);
  resolveLegacy({ok: true, target: 'zh-CN'});
  await settle(); await settle();
  assert.equal(replies[0]?.ok, true);
  assert.equal(f2.entries().length, 0, 'configure must keep newer playerSubtitleButton:false');
});

test('autoVideo and active subtitle sessions keep running while player subtitle button is hidden and restore cleanly', async () => {
  // 1) autoVideo:true + playerSubtitleButton:false -> auto subtitles start, player button stays hidden.
  const yt = createVideoFixture({hostname: 'www.youtube.com', preferences: {autoVideo: true, playerSubtitleButton: false}});
  await settle(); await settle(); await settle(); await settle();
  assert.equal(yt.captionOverlays().length, 1, 'autoVideo still starts subtitle session');
  assert.equal(yt.entries().length, 0, 'entry stays hidden');
  assert.equal(yt.sessionControls().length, 0, 'active session control-bar button stays hidden');
  const overlayShadow = yt.captionOverlays()[0].shadow;
  const floatingBar = overlayShadow.querySelector('.caption-bar');
  assert.equal(floatingBar.hidden, true, 'floating caption-bar stays hidden');

  // Re-enabling playerSubtitleButton restores the active session button immediately.
  yt.setPreferences({autoVideo: true, playerSubtitleButton: true});
  assert.equal(yt.sessionControls().length, 1, 'session control-bar button reappears when re-enabled');
  assert.equal(yt.entries().length, 0, 'no duplicate entry beside active session control');

  // Turning off again hides the active session button without tearing down captions or changing autoVideo.
  yt.setPreferences({autoVideo: true, playerSubtitleButton: false});
  assert.equal(yt.sessionControls().length, 0, 'session control-bar button hides immediately');
  assert.equal(yt.captionOverlays().length, 1, 'active subtitle session stays alive');
  assert.equal(yt.preferences().autoVideo, true, 'autoVideo remains enabled');

  // 2) Floating player active session (Dailymotion) hides/restores .caption-bar too.
  const dm = createVideoFixture({hostname: 'www.dailymotion.com', floating: true, preferences: {autoVideo: true, playerSubtitleButton: false}});
  await settle(); await settle(); await settle(); await settle();
  assert.equal(dm.captionOverlays().length, 1);
  const dmBar = dm.captionOverlays()[0].shadow.querySelector('.caption-bar');
  assert.equal(dmBar.hidden, true, 'floating session bar stays hidden when disabled');
  dm.setPreferences({autoVideo: true, playerSubtitleButton: true});
  assert.equal(dmBar.hidden, false, 'floating session bar reappears when re-enabled');
  dm.setPreferences({autoVideo: true, playerSubtitleButton: false});
  assert.equal(dm.barHidden ?? dmBar.hidden, true, 'floating session bar hides again when disabled');
});

test('sidepanel cindy-page protocol exposes manual subtitle launch only when in-player button is hidden or absent', async () => {
  const yt = createVideoFixture({hostname: 'www.youtube.com', preferences: {autoVideo: false, playerSubtitleButton: true}});
  await settle(); await settle();
  const sendPage = action => new Promise(resolve => {
    [...yt.listeners][0]({type: 'cindy-page', action}, {id: 'fixture'}, resolve);
  });

  // Default on: adapted player has its own entry, so side panel does not duplicate it.
  const whenVisible = await sendPage('state');
  assert.equal(whenVisible.ok, true);
  assert.equal(whenVisible.video, false);
  assert.equal(whenVisible.videoActive, false);

  // Hidden player button: side panel offers the manual Subtitles button even with autoVideo off.
  yt.setPreferences({autoVideo: false, playerSubtitleButton: false});
  const whenHidden = await sendPage('state');
  assert.equal(whenHidden.ok, true);
  assert.equal(whenHidden.video, true);
  assert.equal(whenHidden.videoActive, false);

  // Clicking the side panel Subtitles button starts subtitles and opens settings without showing the hidden player button.
  const started = await sendPage('video');
  assert.equal(started.ok, true);
  assert.equal(started.video, true);
  assert.equal(started.videoActive, true);
  assert.equal(yt.captionOverlays().length, 1);
  assert.equal(yt.entries().length, 0);
  assert.equal(yt.sessionControls().length, 0);
  const settingsEl = yt.captionOverlays()[0].shadow.querySelector('.caption-settings');
  assert.equal(settingsEl.hidden, false, 'manual launch from side panel opens subtitle settings');

  // Re-enabling the player button removes the side panel duplicate and restores the in-player session button.
  yt.setPreferences({autoVideo: false, playerSubtitleButton: true});
  const restored = await sendPage('state');
  assert.equal(restored.video, false);
  assert.equal(restored.videoActive, true);
  assert.equal(yt.sessionControls().length, 1);
});
