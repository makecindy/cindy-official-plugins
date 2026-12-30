import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const root = path.resolve(import.meta.dirname, '..');
const pluginDir = path.join(root, 'cindy-pet');
const mainSource = fs.readFileSync(path.join(pluginDir, 'main.js'), 'utf8');
const petHtmlSource = fs.readFileSync(path.join(pluginDir, 'pet.html'), 'utf8');
const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'ghost.json'), 'utf8'));

function createMainHarness({ initialKv = {}, initialNow = 1_700_000_000_000 } = {}) {
  let kv = structuredClone(initialKv);
  let now = initialNow;
  let hostListener = null;
  let nextCallId = 1;
  let pendingReadGate = null;
  let failNextKvReads = 0;
  const pendingCalls = new Map();

  class FakeDate extends Date {
    constructor(...args) {
      if (args.length === 0) super(now);
      else super(...args);
    }
    static now() {
      return now;
    }
  }

  const context = vm.createContext({
    Date: FakeDate,
    Promise,
    Map,
    Set,
    Error,
    Object,
    Array,
    Number,
    String,
    Boolean,
    RegExp,
    JSON,
    Math,
    AbortSignal: { timeout: () => undefined },
    fetch: async (url, init = {}) => {
      assert.equal(url, '/kv');
      if (init.method === 'PUT') {
        kv = JSON.parse(init.body);
        return { ok: true, status: 204 };
      }
      if (pendingReadGate) {
        const gate = pendingReadGate;
        pendingReadGate = null;
        await gate;
      }
      if (failNextKvReads > 0) {
        failNextKvReads -= 1;
        return { ok: false, status: 500, json: async () => ({}) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => structuredClone(kv),
      };
    },
    cindy: {
      onHostMessage(fn) {
        hostListener = fn;
      },
      send(message) {
        const resolver = pendingCalls.get(message.callId);
        if (resolver) {
          pendingCalls.delete(message.callId);
          resolver(structuredClone(message));
        }
      },
    },
  });

  new vm.Script(mainSource, { filename: 'cindy-pet/main.js' }).runInContext(context);
  assert.equal(typeof hostListener, 'function', 'main.js must register cindy.onHostMessage');

  function callTool(tool, args) {
    const callId = `call-${nextCallId++}`;
    return new Promise((resolve) => {
      pendingCalls.set(callId, resolve);
      void hostListener({ type: 'tool-call', callId, tool, args });
    });
  }

  async function sendRawHostMessage(message) {
    await hostListener(message);
  }

  return {
    callTool,
    sendRawHostMessage,
    getKv: () => structuredClone(kv),
    setNow: (value) => {
      now = value;
    },
    advanceNow: (ms) => {
      now += ms;
    },
    failNextReads(count = 1) {
      failNextKvReads = count;
    },
    holdNextKvRead() {
      let release;
      pendingReadGate = new Promise((resolve) => {
        release = resolve;
      });
      return () => release();
    },
  };
}

function createPetViewHarness({
  callTool,
  origin = 'cindy-mcp-app://host-1',
  initialContext = { theme: 'light', uiLocale: 'en', cindy: { window: { visible: true, focused: true } } },
  deferConnect = false,
  autoHostLayout = true,
  maxLeft = 200,
} = {}) {
  const scriptMatch = petHtmlSource.match(/<script[^>]*>([\s\S]*?)<\/script>/);
  assert.ok(scriptMatch, 'pet.html must contain an inline module script');
  const scriptBody = scriptMatch[1].replace(
    /import\{App as ([A-Za-z0-9_$]+)\}from"@modelcontextprotocol\/ext-apps";/,
    'const $1 = globalThis.__MockApp;',
  );

  let now = 1_000;
  let nextTimerId = 1;
  const timers = new Map();
  let nextRafId = 1;
  const rafs = new Map();
  let rafFramesRun = 0;
  const parentMessages = [];
  const toolCalls = [];
  const randomUuidCalls = [];
  let hostSurfaceVisible = true;
  let hostLeft = 20;
  let resolveConnect = null;
  let canvasEl = null;

  function scheduleTimer(fn, ms, repeat) {
    const id = nextTimerId++;
    timers.set(id, { fn, at: now + Math.max(0, Number(ms) || 0), interval: repeat ? Math.max(1, Number(ms) || 1) : 0 });
    return id;
  }

  function clearTimer(id) {
    timers.delete(id);
  }

  function createEventTarget() {
    const listeners = new Map();
    return {
      addEventListener(type, fn, opts) {
        if (opts?.signal?.aborted) return;
        let list = listeners.get(type);
        if (!list) {
          list = new Set();
          listeners.set(type, list);
        }
        list.add(fn);
        opts?.signal?.addEventListener('abort', () => list.delete(fn), { once: true });
      },
      removeEventListener(type, fn) {
        listeners.get(type)?.delete(fn);
      },
      dispatchEvent(event) {
        const list = listeners.get(event.type);
        if (!list) return true;
        let stopped = false;
        event.stopImmediatePropagation = () => {
          stopped = true;
        };
        event.preventDefault = () => {};
        for (const fn of [...list]) {
          fn(event);
          if (stopped) break;
        }
        return true;
      },
    };
  }

  function createStyle() {
    const props = Object.create(null);
    return new Proxy(props, {
      get(target, prop) {
        if (prop === 'setProperty') return (k, v) => { target[k] = String(v); };
        if (prop === 'removeProperty') return (k) => { delete target[k]; };
        if (prop === 'getPropertyValue') return (k) => target[k] ?? '';
        return target[prop] ?? '';
      },
      set(target, prop, value) {
        target[prop] = String(value);
        return true;
      },
    });
  }

  function createMockWebGl2() {
    const uniforms = [
      'uView', 'uPal', 'uPattern', 'uEye', 'uPupil', 'uInk', 'uNose',
      'uEyeRim', 'uGloss', 'uShade', 'uSheen', 'uTongue', 'uLid', 'uIris',
      'uArc', 'uMark', 'uTrim', 'uWorry', 'uIrisRim', 'uLining', 'uFold',
      'uColor', 'uData', 'uTexel', 'uRim', 'uLineWidth', 'uSs', 'uRimA',
      'uRimB', 'uRimC', 'uLine', 'uRimX', 'uSeg', 'uR', 'uTint', 'uSoft',
    ];
    const fn = () => {};
    return new Proxy(
      {
        LINK_STATUS: 0x8b82,
        ACTIVE_UNIFORMS: 0x8b86,
        FLOAT: 0x1406,
        FLOAT_VEC2: 0x8b50,
        FLOAT_VEC3: 0x8b51,
        FLOAT_VEC4: 0x8b52,
        isContextLost: () => false,
        createProgram: () => ({}),
        createShader: () => ({}),
        createVertexArray: () => ({}),
        createBuffer: () => ({}),
        createFramebuffer: () => ({}),
        createRenderbuffer: () => ({}),
        createTexture: () => ({}),
        getProgramParameter: (_p, param) => (param === 0x8b82 ? true : uniforms.length),
        getProgramInfoLog: () => '',
        getShaderInfoLog: () => '',
        getActiveUniform: (_p, idx) => ({ name: uniforms[idx], type: 0x1406 }),
        getUniformLocation: () => ({}),
      },
      {
        get(target, prop) {
          return prop in target ? target[prop] : fn;
        },
      },
    );
  }

  function createElement(tag) {
    const target = createEventTarget();
    const attrs = new Map();
    const children = [];
    const el = {
      tagName: tag.toUpperCase(),
      id: '',
      className: '',
      textContent: '',
      width: 0,
      height: 0,
      offsetLeft: 0,
      offsetTop: 0,
      dataset: Object.create(null),
      style: createStyle(),
      classList: {
        contains: () => false,
        add() {},
        remove() {},
        toggle() {},
      },
      append(...nodes) {
        children.push(...nodes);
      },
      appendChild(node) {
        children.push(node);
        return node;
      },
      after() {},
      remove() {},
      setAttribute(k, v) {
        attrs.set(k, String(v));
      },
      removeAttribute(k) {
        attrs.delete(k);
      },
      hasAttribute(k) {
        return attrs.has(k);
      },
      matches(selectors) {
        return selectors.split(',').some((selector) => {
          const match = selector.trim().match(/^\[data-([\w-]+)(?:=([\w-]+))?\]$/);
          assert.ok(match, `Unsupported pet selector: ${selector}`);
          const [, key, expected] = match;
          const value = el.dataset[key] ?? attrs.get(`data-${key}`);
          return expected === undefined ? value !== undefined : value === expected;
        });
      },
      toggleAttribute(k, force) {
        const next = force === undefined ? !attrs.has(k) : Boolean(force);
        if (next) attrs.set(k, '');
        else attrs.delete(k);
        return next;
      },
      getContext(kind) {
        return kind === 'webgl2' ? createMockWebGl2() : null;
      },
      children,
      ...target,
    };
    if (tag.toLowerCase() === 'canvas') canvasEl = el;
    return el;
  }

  const appEl = createElement('div');
  appEl.id = 'app';
  const bodyEl = createElement('body');
  const htmlEl = createElement('html');

  const docTarget = createEventTarget();
  const document = {
    hidden: false,
    body: bodyEl,
    documentElement: htmlEl,
    getElementById: (id) => (id === 'app' ? appEl : null),
    createElement,
    ...docTarget,
  };

  let hostContext = structuredClone(initialContext);
  let appInstance = null;

  class MockApp {
    constructor() {
      this.onhostcontextchanged = null;
      this.onteardown = null;
      appInstance = this;
    }
    getHostContext() {
      return hostContext;
    }
    async connect() {
      if (deferConnect) {
        await new Promise((resolve) => {
          resolveConnect = resolve;
        });
      }
    }
    async close() {}
    async callServerTool({ name, arguments: args }) {
      toolCalls.push({ name, args: structuredClone(args) });
      const res = await callTool(name, args);
      if (!res.ok) return { isError: true, content: [{ type: 'text', text: res.error || 'error' }] };
      return res.result;
    }
  }

  function sendComposerPetEvent(event) {
    windowObj.dispatchEvent({
      type: 'message',
      source: parentObj,
      origin,
      data: {
        type: 'cindy:composer-pet',
        version: 1,
        event,
      },
    });
  }

  function sendLayout(extra = {}) {
    sendComposerPetEvent({
      kind: 'layout',
      width: 88,
      height: 84,
      overhang: 24,
      composerHeight: 60,
      left: hostLeft,
      lift: 0,
      maxLeft,
      minDragLeft: -20,
      maxDragLeft: maxLeft + 20,
      minLift: -20,
      maxLift: 200,
      reducedMotion: false,
      activity: 'idle',
      status: null,
      ...extra,
    });
  }

  // Mirrors Cindy's composerPetSurface.ts visibility/position feedback semantics.
  const parentObj = {
    postMessage(data, targetOrigin) {
      parentMessages.push({ data: structuredClone(data), targetOrigin });
      if (data?.type === 'cindy:pet-position' && Number.isFinite(data.left)) {
        hostLeft = Math.max(0, Math.min(maxLeft, data.left));
      }
      if (data?.type === 'cindy:pet-visibility' && typeof data.visible === 'boolean') {
        const prev = hostSurfaceVisible;
        hostSurfaceVisible = data.visible;
        if (autoHostLayout && !prev && hostSurfaceVisible) {
          queueMicrotask(() => {
            if (hostSurfaceVisible) sendLayout();
          });
        }
      }
    },
  };

  const winTarget = createEventTarget();
  const windowObj = {
    ...winTarget,
    parent: parentObj,
    document,
    innerWidth: 88,
    innerHeight: 84,
    devicePixelRatio: 1,
    setTimeout: (fn, ms) => scheduleTimer(fn, ms, false),
    clearTimeout: clearTimer,
    setInterval: (fn, ms) => scheduleTimer(fn, ms, true),
    clearInterval: clearTimer,
    requestAnimationFrame: (fn) => {
      const id = nextRafId++;
      rafs.set(id, fn);
      return id;
    },
    cancelAnimationFrame: (id) => {
      rafs.delete(id);
    },
    matchMedia: () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }),
    getComputedStyle: () => ({ colorScheme: htmlEl.style.colorScheme || 'light' }),
    performance: { now: () => now },
    crypto: {
      randomUUID() {
        const id = crypto.randomUUID();
        randomUuidCalls.push(id);
        return id;
      },
      getRandomValues: (arr) => crypto.getRandomValues(arr),
    },
  };

  const sandbox = vm.createContext({
    ...windowObj,
    window: windowObj,
    self: windowObj,
    globalThis: undefined,
    document,
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    Event: class {
      constructor(type) {
        this.type = type;
      }
    },
    AbortController,
    AbortSignal,
    Float32Array,
    Float64Array,
    Uint8Array,
    Uint16Array,
    Int32Array,
    Map,
    Set,
    Promise,
    Date,
    Math,
    JSON,
    Symbol,
    Object,
    Array,
    Number,
    String,
    Boolean,
    RegExp,
    Error,
    __MockApp: MockApp,
    queueMicrotask,
  });
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;

  new vm.Script(scriptBody, { filename: 'cindy-pet/pet.html' }).runInContext(sandbox);

  async function flushMicrotasks(rounds = 20) {
    for (let i = 0; i < rounds; i++) {
      await Promise.resolve();
    }
  }

  function flushRafs(passes = 3) {
    for (let p = 0; p < passes; p++) {
      if (rafs.size === 0) break;
      const batch = [...rafs.entries()];
      rafs.clear();
      for (const [, fn] of batch) {
        rafFramesRun += 1;
        fn(now);
      }
    }
  }

  async function advanceTimers(ms) {
    const target = now + ms;
    while (true) {
      let nextEntry = null;
      for (const [id, entry] of timers.entries()) {
        if (entry.at <= target && (!nextEntry || entry.at < nextEntry[1].at)) {
          nextEntry = [id, entry];
        }
      }
      if (!nextEntry) break;
      const [id, entry] = nextEntry;
      now = entry.at;
      if (entry.interval > 0) {
        entry.at += entry.interval;
      } else {
        timers.delete(id);
      }
      entry.fn();
      await flushMicrotasks();
    }
    now = target;
    flushRafs();
    await flushMicrotasks();
  }

  async function updateHostContext(patch) {
    hostContext = {
      ...hostContext,
      ...patch,
      cindy: {
        ...hostContext.cindy,
        ...patch.cindy,
        window: {
          ...hostContext.cindy?.window,
          ...patch.cindy?.window,
        },
      },
    };
    appInstance.onhostcontextchanged?.();
    await flushMicrotasks();
  }

  async function triggerPageHide() {
    windowObj.dispatchEvent({ type: 'pagehide' });
    await flushMicrotasks();
  }

  async function teardown() {
    await appInstance.onteardown?.();
    await flushMicrotasks();
  }

  function isEffectivelyShown() {
    return hostSurfaceVisible && appEl.style.opacity === '';
  }

  return {
    appEl,
    canvasEl,
    parentMessages,
    toolCalls,
    randomUuidCalls,
    sendLayout,
    sendComposerPetEvent,
    updateHostContext,
    triggerPageHide,
    teardown,
    flushMicrotasks,
    flushRafs,
    advanceTimers,
    finishConnect: async () => {
      resolveConnect?.();
      await flushMicrotasks();
    },
    getHostVisible: () => hostSurfaceVisible,
    getHostLeft: () => hostLeft,
    getPendingRafCount: () => rafs.size,
    getRafFramesRun: () => rafFramesRun,
    isEffectivelyShown,
    lastVisibility() {
      const vis = parentMessages.filter((m) => m.data?.type === 'cindy:pet-visibility');
      return vis.length ? vis[vis.length - 1].data.visible : null;
    },
    positionMessages() {
      return parentMessages.filter((m) => m.data?.type === 'cindy:pet-position');
    },
  };
}

test('ghost.json declares optional lease fields and release operation on app-only pet_profile tool', () => {
  assert.deepEqual(manifest.mcpApps?.ui?.tools?.pet_profile?.visibility, ['app']);
  const tool = manifest.tools.find((entry) => entry.name === 'pet_profile');
  assert.ok(tool);
  assert.equal(tool.parameters.additionalProperties, false);
  assert.deepEqual(tool.parameters.properties.operation.enum, ['get', 'update', 'land', 'morning', 'release']);
  assert.equal(tool.parameters.properties.clientId.type, 'string');
  assert.equal(tool.parameters.properties.clientId.minLength, 1);
  assert.equal(tool.parameters.properties.clientId.maxLength, 64);
  assert.equal(tool.parameters.properties.focused.type, 'boolean');
});

test('main.js keeps legacy get/update/land/morning compatible without disturbing singleton lease', async () => {
  const main = createMainHarness();

  const first = await main.callTool('pet_profile', { operation: 'get', clientId: 'view-main', focused: true });
  assert.equal(first.ok, true);
  assert.deepEqual(first.result.structuredContent.state.lease, { active: true });

  const wardrobeRead = await main.callTool('pet_profile', { operation: 'get' });
  assert.equal(wardrobeRead.ok, true);
  assert.equal('lease' in wardrobeRead.result.structuredContent.state, false);

  const updated = await main.callTool('pet_profile', { operation: 'update', patch: { nickname: 'Mochi', pet: 'dog' } });
  assert.equal(updated.ok, true);
  assert.equal(updated.result.structuredContent.state.value.nickname, 'Mochi');
  assert.equal(updated.result.structuredContent.state.value.pet, 'dog');

  const landed = await main.callTool('pet_profile', { operation: 'land', ratio: 0.42, at: 1_700_000_000_000 });
  assert.equal(landed.ok, true);

  const morning = await main.callTool('pet_profile', { operation: 'morning' });
  assert.equal(morning.ok, true);

  const sideAttempt = await main.callTool('pet_profile', { operation: 'get', clientId: 'view-side', focused: true });
  assert.equal(sideAttempt.ok, true);
  assert.deepEqual(sideAttempt.result.structuredContent.state.lease, { active: false });
  assert.equal(sideAttempt.result.structuredContent.state.value.nickname, 'Mochi');
  assert.equal(sideAttempt.result.structuredContent.state.value.pet, 'dog');
  assert.equal(sideAttempt.result.structuredContent.state.perch.ratio, 0.42);
});

test('main.js enforces singleton lease across same-window views, focus preemption, release, TTL, and clock rollback', async () => {
  const main = createMainHarness();

  // First focused view wins; second focused view in same window does not preempt.
  let res = await main.callTool('pet_profile', { operation: 'get', clientId: 'main', focused: true });
  assert.deepEqual(res.result.structuredContent.state.lease, { active: true });

  res = await main.callTool('pet_profile', { operation: 'get', clientId: 'side', focused: true });
  assert.deepEqual(res.result.structuredContent.state.lease, { active: false });

  // Non-holder release does not evict current holder.
  res = await main.callTool('pet_profile', { operation: 'release', clientId: 'side' });
  assert.deepEqual(res.result.structuredContent.state.lease, { active: false, released: false });

  res = await main.callTool('pet_profile', { operation: 'get', clientId: 'main', focused: true });
  assert.deepEqual(res.result.structuredContent.state.lease, { active: true });

  // Unfocused holder cannot be preempted by another unfocused view.
  res = await main.callTool('pet_profile', { operation: 'get', clientId: 'main', focused: false });
  assert.deepEqual(res.result.structuredContent.state.lease, { active: true });

  res = await main.callTool('pet_profile', { operation: 'get', clientId: 'side', focused: false });
  assert.deepEqual(res.result.structuredContent.state.lease, { active: false });

  // Focused window preempts unfocused holder.
  res = await main.callTool('pet_profile', { operation: 'get', clientId: 'win-2', focused: true });
  assert.deepEqual(res.result.structuredContent.state.lease, { active: true });

  res = await main.callTool('pet_profile', { operation: 'get', clientId: 'main', focused: false });
  assert.deepEqual(res.result.structuredContent.state.lease, { active: false });

  // Explicit release hands over immediately.
  res = await main.callTool('pet_profile', { operation: 'release', clientId: 'win-2' });
  assert.deepEqual(res.result.structuredContent.state.lease, { active: false, released: true });

  res = await main.callTool('pet_profile', { operation: 'get', clientId: 'side', focused: false });
  assert.deepEqual(res.result.structuredContent.state.lease, { active: true });

  // TTL expiry hands over when holder disappears without releasing.
  main.advanceNow(7_999);
  res = await main.callTool('pet_profile', { operation: 'get', clientId: 'main', focused: false });
  assert.deepEqual(res.result.structuredContent.state.lease, { active: false });

  main.advanceNow(1);
  res = await main.callTool('pet_profile', { operation: 'get', clientId: 'main', focused: false });
  assert.deepEqual(res.result.structuredContent.state.lease, { active: true });

  // Backward system clock jump (e.g. NTP adjustment): dead holder still expires within 8s, never stuck for hours.
  main.advanceNow(-3_600_000);
  res = await main.callTool('pet_profile', { operation: 'get', clientId: 'side', focused: false });
  assert.deepEqual(res.result.structuredContent.state.lease, { active: false });

  main.advanceNow(8_000);
  res = await main.callTool('pet_profile', { operation: 'get', clientId: 'side', focused: false });
  assert.deepEqual(res.result.structuredContent.state.lease, { active: true });
});

test('main.js prevents pipelined in-flight get from re-acquiring lease after a newer release', async () => {
  const main = createMainHarness();

  const unlockKv = main.holdNextKvRead();
  const slowGetPromise = main.callTool('pet_profile', { operation: 'get', clientId: 'main', focused: true });

  // View releases while its earlier get is still awaiting /kv.
  const releaseRes = await main.callTool('pet_profile', { operation: 'release', clientId: 'main' });
  assert.equal(releaseRes.ok, true);

  // Even a second fresh get queued after release succeeds once KV finishes, while the stale one does not claim.
  const freshAfterRelease = main.callTool('pet_profile', { operation: 'get', clientId: 'side', focused: false });
  unlockKv();

  const [staleGetRes, sideRes] = await Promise.all([slowGetPromise, freshAfterRelease]);
  assert.equal(staleGetRes.ok, true);
  assert.deepEqual(staleGetRes.result.structuredContent.state.lease, { active: false });
  assert.equal(sideRes.ok, true);
  assert.deepEqual(sideRes.result.structuredContent.state.lease, { active: true });

  // After side releases, a fresh get from main with a newer sequence can acquire again.
  await main.callTool('pet_profile', { operation: 'release', clientId: 'side' });
  const freshMain = await main.callTool('pet_profile', { operation: 'get', clientId: 'main', focused: true });
  assert.deepEqual(freshMain.result.structuredContent.state.lease, { active: true });
});

test('main.js preserves lease across transient /kv read failure and stays bounded under high client churn', async () => {
  const main = createMainHarness();

  const claim = await main.callTool('pet_profile', { operation: 'get', clientId: 'steady', focused: true });
  assert.deepEqual(claim.result.structuredContent.state.lease, { active: true });

  // Transient /kv failure returns ok: false and must not break subsequent calls or clear existing lease.
  main.failNextReads(1);
  const failed = await main.callTool('pet_profile', { operation: 'get', clientId: 'other', focused: true });
  assert.equal(failed.ok, false);

  const recovered = await main.callTool('pet_profile', { operation: 'get', clientId: 'other', focused: true });
  assert.equal(recovered.ok, true);
  assert.deepEqual(recovered.result.structuredContent.state.lease, { active: false });

  await main.callTool('pet_profile', { operation: 'release', clientId: 'steady' });

  // 200 sequential mount/release cycles keep internal release tracking bounded without regression.
  for (let i = 0; i < 200; i++) {
    const cid = `churn-${i}`;
    const g = await main.callTool('pet_profile', { operation: 'get', clientId: cid, focused: true });
    assert.deepEqual(g.result.structuredContent.state.lease, { active: true });
    const r = await main.callTool('pet_profile', { operation: 'release', clientId: cid });
    assert.deepEqual(r.result.structuredContent.state.lease, { active: false, released: true });
  }
});

test('main.js rejects invalid lease parameters and ignores non-tool-call messages', async () => {
  const main = createMainHarness();

  await main.sendRawHostMessage({ type: 'ping' });

  const wrongTool = await main.callTool('other_tool', { operation: 'get' });
  assert.equal(wrongTool.ok, false);

  for (const args of [
    null,
    { operation: 'unknown' },
    { operation: 'get', clientId: '' },
    { operation: 'get', clientId: 'bad id with spaces' },
    { operation: 'get', clientId: 'bad\nid' },
    { operation: 'get', clientId: 'a'.repeat(65) },
    { operation: 'get', clientId: 123 },
    { operation: 'get', clientId: 'ok', focused: 'yes' },
    { operation: 'release' },
    { operation: 'release', clientId: '' },
    { operation: 'release', clientId: 'ok', focused: true },
    { operation: 'release', clientId: 'ok', ratio: 0.5 },
    { operation: 'release', clientId: 'ok', patch: { nickname: 'x' } },
  ]) {
    const res = await main.callTool('pet_profile', args);
    assert.equal(res.ok, false, `expected rejection for ${JSON.stringify(args)}`);
  }
});

test('pet.html keeps only one pet visible across main + side chat + split pane and pauses standby GPU loop', async () => {
  const main = createMainHarness();

  const viewMain = createPetViewHarness({ callTool: main.callTool, origin: 'cindy-mcp-app://main' });
  await viewMain.flushMicrotasks();
  viewMain.sendLayout();
  viewMain.flushRafs();
  await viewMain.flushMicrotasks();

  assert.equal(viewMain.randomUuidCalls.length, 1);
  assert.equal(viewMain.isEffectivelyShown(), true);

  // Side chat and split pane mount in the same focused window (including layout arriving before connect).
  const viewSide = createPetViewHarness({ callTool: main.callTool, origin: 'cindy-mcp-app://side' });
  await viewSide.flushMicrotasks();
  viewSide.sendLayout();
  viewSide.flushRafs();
  await viewSide.flushMicrotasks();

  const viewSplit = createPetViewHarness({
    callTool: main.callTool,
    origin: 'cindy-mcp-app://split',
    deferConnect: true,
  });
  viewSplit.sendLayout(); // Layout arrives before MCP connect resolves.
  await viewSplit.finishConnect();
  viewSplit.flushRafs();
  await viewSplit.flushMicrotasks();

  assert.notEqual(viewSide.randomUuidCalls[0], viewMain.randomUuidCalls[0]);
  assert.notEqual(viewSplit.randomUuidCalls[0], viewMain.randomUuidCalls[0]);
  assert.equal(viewMain.isEffectivelyShown(), true);
  assert.equal(viewSide.isEffectivelyShown(), false);
  assert.equal(viewSide.lastVisibility(), false);
  assert.equal(viewSplit.isEffectivelyShown(), false);
  assert.equal(viewSplit.lastVisibility(), false);

  // Standby views must not keep a WebGL animation rAF loop running or emit position notices on stray events.
  assert.equal(viewSide.getPendingRafCount(), 0);
  assert.equal(viewSplit.getPendingRafCount(), 0);
  const sidePosBefore = viewSide.positionMessages().length;
  viewSide.sendComposerPetEvent({ kind: 'tap', x: 40, y: 40, left: 20, lift: 0 });
  viewSide.sendComposerPetEvent({ kind: 'menu', id: 'wardrobe' });
  await viewSide.flushMicrotasks();
  assert.equal(viewSide.positionMessages().length, sidePosBefore);
  assert.equal(viewSide.toolCalls.some((c) => c.name === 'cindy.ui.open'), false);

  // Same window blurs, then regains focus (standby notified before holder): main keeps lease without jumping.
  await viewMain.updateHostContext({ cindy: { window: { visible: true, focused: false } } });
  await viewSide.updateHostContext({ cindy: { window: { visible: true, focused: false } } });
  await viewSplit.updateHostContext({ cindy: { window: { visible: true, focused: false } } });

  await viewSide.updateHostContext({ cindy: { window: { visible: true, focused: true } } });
  await viewSplit.updateHostContext({ cindy: { window: { visible: true, focused: true } } });
  await viewMain.updateHostContext({ cindy: { window: { visible: true, focused: true } } });

  await viewMain.advanceTimers(400);
  await viewSide.advanceTimers(400);
  await viewSplit.advanceTimers(400);

  assert.equal(viewMain.isEffectivelyShown(), true);
  assert.equal(viewSide.isEffectivelyShown(), false);
  assert.equal(viewSplit.isEffectivelyShown(), false);

  // When main view tears down, exactly one standby takes over.
  await viewMain.teardown();
  await viewSide.advanceTimers(2_500);
  await viewSplit.advanceTimers(2_500);

  const visibleCount = [viewSide, viewSplit].filter((v) => v.isEffectivelyShown()).length;
  assert.equal(visibleCount, 1);
});

test('pet.html migrates across 4-view multi-window setup, syncs perch without 1-frame teleport, and survives hide/pagehide', async () => {
  const main = createMainHarness({
    initialKv: { pet: 'cat', nickname: 'Mimi', petPerch: { ratio: 0.8, at: 1_700_000_000_000 } },
  });

  const w1Main = createPetViewHarness({
    callTool: main.callTool,
    origin: 'cindy-mcp-app://w1-main',
    initialContext: { theme: 'light', uiLocale: 'en', cindy: { window: { visible: true, focused: true } } },
  });
  const w1Side = createPetViewHarness({
    callTool: main.callTool,
    origin: 'cindy-mcp-app://w1-side',
    initialContext: { theme: 'light', uiLocale: 'en', cindy: { window: { visible: true, focused: true } } },
  });
  const w2Main = createPetViewHarness({
    callTool: main.callTool,
    origin: 'cindy-mcp-app://w2-main',
    initialContext: { theme: 'light', uiLocale: 'en', cindy: { window: { visible: true, focused: false } } },
    autoHostLayout: false, // Manually verify no reveal happens before fresh layout!
  });
  const w2Side = createPetViewHarness({
    callTool: main.callTool,
    origin: 'cindy-mcp-app://w2-side',
    initialContext: { theme: 'light', uiLocale: 'en', cindy: { window: { visible: true, focused: false } } },
  });

  const allViews = [w1Main, w1Side, w2Main, w2Side];
  for (const view of allViews) {
    await view.flushMicrotasks();
    view.sendLayout();
    await view.flushMicrotasks();
    view.flushRafs();
  }

  assert.equal(allViews.filter((v) => v.isEffectivelyShown()).length, 1);
  assert.equal(w1Main.isEffectivelyShown(), true);
  assert.equal(w1Main.getHostLeft(), 160); // 0.8 * 200

  // Update wardrobe (cat -> dog) and perch (ratio -> 0.25) while Window 2 is standby.
  await main.callTool('pet_profile', { operation: 'update', patch: { pet: 'dog', dogName: 'Biscuit' } });
  await main.callTool('pet_profile', { operation: 'land', ratio: 0.25, at: 1_700_000_001_000 });

  // Focus moves from Window 1 to Window 2.
  await w1Main.updateHostContext({ cindy: { window: { visible: true, focused: false } } });
  await w1Side.updateHostContext({ cindy: { window: { visible: true, focused: false } } });
  await w2Main.updateHostContext({ cindy: { window: { visible: true, focused: true } } });
  await w2Side.updateHostContext({ cindy: { window: { visible: true, focused: true } } });

  // At 200ms, w2Main wins lease and requests visible: true, but stays opacity: 0 until host sends fresh layout (no 1-frame teleport!).
  await w2Main.advanceTimers(200);
  await w2Side.advanceTimers(200);
  assert.equal(w2Main.lastVisibility(), true);
  assert.equal(w2Main.appEl.style.opacity, '0');
  assert.equal(w2Side.lastVisibility(), false);

  // Host responds to visible: true with fresh layout -> pet positions at new perch (0.25 * 200 = 50) and reveals smoothly.
  w2Main.sendLayout();
  w2Main.flushRafs();
  await w2Main.flushMicrotasks();
  assert.equal(w2Main.getHostLeft(), 50);
  assert.equal(w2Main.isEffectivelyShown(), true);

  // At 400ms, Window 1 post-blur check hides w1Main -> strict singleton invariant restored.
  await w1Main.advanceTimers(400);
  assert.equal(w1Main.lastVisibility(), false);
  assert.equal(w1Main.isEffectivelyShown(), false);
  assert.equal(allViews.filter((v) => v.isEffectivelyShown()).length, 1);

  // pagehide on active w2Main releases immediately so w1Main can reclaim on hide/show or poll.
  await w2Main.triggerPageHide();
  await w1Main.updateHostContext({ cindy: { window: { visible: true, focused: true } } });
  await w1Main.advanceTimers(200);
  assert.equal(w1Main.isEffectivelyShown(), true);
  assert.equal(w1Main.getHostLeft(), 50);
});

test('pet.html never drops focus changes overlapping an in-flight snapshot and keeps standby hidden on WebGL restore or errors', async () => {
  const main = createMainHarness();

  const viewA = createPetViewHarness({ callTool: main.callTool, origin: 'cindy-mcp-app://a' });
  await viewA.flushMicrotasks();
  viewA.sendLayout();
  viewA.flushRafs();
  await viewA.flushMicrotasks();
  assert.equal(viewA.isEffectivelyShown(), true);

  const viewB = createPetViewHarness({ callTool: main.callTool, origin: 'cindy-mcp-app://b' });
  await viewB.flushMicrotasks();
  viewB.sendLayout();
  viewB.flushRafs();
  await viewB.flushMicrotasks();
  assert.equal(viewB.isEffectivelyShown(), false);

  // WebGL context loss + restore on standby viewB must never emit visible: true.
  viewB.canvasEl.dispatchEvent({ type: 'webglcontextlost' });
  viewB.canvasEl.dispatchEvent({ type: 'webglcontextrestored' });
  await viewB.flushMicrotasks();
  assert.equal(viewB.lastVisibility(), false);
  assert.equal(viewB.isEffectivelyShown(), false);

  // Transient backend failure must neither flicker active viewA nor falsely reveal standby viewB.
  main.failNextReads(2);
  await viewA.advanceTimers(2_500);
  await viewB.advanceTimers(2_500);
  assert.equal(viewA.isEffectivelyShown(), true);
  assert.equal(viewB.isEffectivelyShown(), false);

  // Overlapping focus blur while viewA's periodic snapshot is in flight must re-run with focused: false.
  const unlock = main.holdNextKvRead();
  const pollPromise = viewA.advanceTimers(2_500);
  await viewA.updateHostContext({ cindy: { window: { visible: true, focused: false } } });
  unlock();
  await pollPromise;
  await viewA.flushMicrotasks();

  const lastACall = viewA.toolCalls.filter((c) => c.args.operation === 'get').at(-1);
  assert.equal(lastACall.args.focused, false);

  // Because viewA's focused: false was not dropped, another focused window can preempt immediately.
  const win2 = createPetViewHarness({
    callTool: main.callTool,
    origin: 'cindy-mcp-app://win2',
    initialContext: { theme: 'light', uiLocale: 'en', cindy: { window: { visible: true, focused: true } } },
  });
  await win2.flushMicrotasks();
  win2.sendLayout();
  win2.flushRafs();
  await win2.flushMicrotasks();
  assert.equal(win2.isEffectivelyShown(), true);
  await viewA.advanceTimers(2_500);
  assert.equal(viewA.isEffectivelyShown(), false);
  await win2.advanceTimers(7_000);
  assert.equal(win2.isEffectivelyShown(), true);
  assert.equal(viewA.isEffectivelyShown(), false);
});

test('pet.html degrades gracefully when talking to a legacy backend without lease metadata', async () => {
  const legacyCallTool = async (name, args) => {
    assert.equal(name, 'pet_profile');
    assert.equal(args.operation, 'get');
    return {
      ok: true,
      result: {
        structuredContent: {
          state: {
            value: {
              nickname: '',
              fur: '#1c1b21',
              eyes: '#fbf9f4',
              pattern: 'solid',
              collar: 'bell',
              pet: 'cat',
              dogName: '',
              dogEars: 'hanging',
              dogTail: 'short',
              dogHair: 'none',
              dogPattern: 'patch',
              dogFur: '#f0c078',
              dogAccent: '#a9592f',
              dogCollar: 'none',
            },
            perch: null,
            morning: null,
          },
        },
        content: [],
      },
    };
  };

  const view = createPetViewHarness({ callTool: legacyCallTool, origin: 'cindy-mcp-app://legacy' });
  await view.flushMicrotasks();
  view.sendLayout();
  view.flushRafs();
  await view.flushMicrotasks();

  assert.equal(view.isEffectivelyShown(), true);
});

test('pet.html quickly reclaims lease when a new session races a tearing-down session release', async () => {
  const main = createMainHarness();

  const sessionA = createPetViewHarness({
    callTool: main.callTool,
    origin: 'cindy-mcp-app://session-a',
    initialContext: { theme: 'light', uiLocale: 'en', cindy: { window: { visible: true, focused: true } } },
  });
  await sessionA.flushMicrotasks();
  sessionA.sendLayout();
  sessionA.flushRafs();
  await sessionA.flushMicrotasks();
  assert.equal(sessionA.isEffectivelyShown(), true);

  // New session mounts and queries pet_profile BEFORE closing session A releases its lease.
  const sessionB = createPetViewHarness({
    callTool: main.callTool,
    origin: 'cindy-mcp-app://session-b',
    initialContext: { theme: 'light', uiLocale: 'en', cindy: { window: { visible: true, focused: true } } },
  });
  await sessionB.flushMicrotasks();
  sessionB.sendLayout();
  sessionB.flushRafs();
  await sessionB.flushMicrotasks();
  assert.equal(sessionB.isEffectivelyShown(), false);

  // Session A finishes teardown right after session B's initial probe.
  await sessionA.teardown();

  // Session B reclaims via fast startup retry (~120ms) instead of sleeping 2.5s.
  await sessionB.advanceTimers(150);
  await sessionB.flushMicrotasks();
  sessionB.flushRafs();
  await sessionB.flushMicrotasks();
  assert.equal(sessionB.isEffectivelyShown(), true);
});

test('pet.html waits for painted frames, fades in gently when motion is allowed, and hides instantly', async () => {
  const main = createMainHarness({
    initialKv: { pet: 'cat', fur: '#e69a50', pattern: 'tabby' },
  });

  const view = createPetViewHarness({ callTool: main.callTool, origin: 'cindy-mcp-app://fade' });
  await view.flushMicrotasks();
  view.sendLayout({ reducedMotion: false });
  await view.flushMicrotasks();

  // Still hidden before the 2-rAF painted-frame barrier completes (even without a saved perch).
  assert.equal(view.appEl.style.opacity, '0');

  view.flushRafs(1);
  assert.equal(view.appEl.style.opacity, '0');

  view.flushRafs(2);
  await view.flushMicrotasks();
  assert.equal(view.isEffectivelyShown(), true);
  assert.equal(view.appEl.style.transition, '');

  // Hiding disables transition so handoff/teardown never ghosts.
  await view.updateHostContext({ cindy: { window: { visible: false, focused: false } } });
  assert.equal(view.appEl.style.opacity, '0');
  assert.equal(view.appEl.style.transition, 'none');

  // Reduced motion reveals without fade-in transition.
  const reduced = createPetViewHarness({ callTool: main.callTool, origin: 'cindy-mcp-app://reduced' });
  await reduced.flushMicrotasks();
  reduced.sendLayout({ reducedMotion: true });
  reduced.flushRafs();
  await reduced.flushMicrotasks();
  assert.equal(reduced.isEffectivelyShown(), true);
  assert.equal(reduced.appEl.style.transition, 'none');
});

test('pet.html cancels a pending completion when the idle activity is reset on scope switch', async () => {
  const main = createMainHarness();
  const view = createPetViewHarness({ callTool: main.callTool, origin: 'cindy-mcp-app://scope-switch' });
  await view.flushMicrotasks();
  view.sendLayout({ activity: 'running' });
  view.flushRafs();
  await view.flushMicrotasks();
  assert.equal(view.isEffectivelyShown(), true);

  const mascot = view.appEl.children[0];
  assert.equal(mascot.dataset.task, 'running');

  // Queue the normal delayed completion, then reset the same idle state for a new session.
  // The stale completion must be cancelled before it can celebrate in the new session.
  view.sendComposerPetEvent({ kind: 'activity', state: 'idle' });
  view.sendComposerPetEvent({ kind: 'activity', state: 'idle', reset: true });
  await view.advanceTimers(500);
  assert.equal(mascot.dataset.task, undefined);
  assert.equal(mascot.hasAttribute('data-task-done'), false);
  assert.equal(mascot.dataset.reaction, undefined);

  // Normal live completion (without reset) still plays the completion reaction.
  view.sendComposerPetEvent({ kind: 'activity', state: 'running' });
  await view.advanceTimers(1_500);
  view.sendComposerPetEvent({ kind: 'activity', state: 'idle' });
  await view.advanceTimers(350);
  assert.ok(
    mascot.hasAttribute('data-task-done') || mascot.dataset.reaction === 'noted' || mascot.dataset.reaction === 'done',
    'live running -> idle transition should still celebrate completion',
  );
});
