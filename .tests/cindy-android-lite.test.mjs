import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const { createHash, randomBytes } = require('node:crypto');
const { deflateRawSync } = require('node:zlib');

const { isPublicAddress, publicLookup } = require('../cindy-android-lite/node/wisp.cjs');
const { extractZipSafe } = require('../cindy-android-lite/node/store.cjs');
const { RUNTIME, MODELS, RELEASE_FILES } = require('../cindy-android-lite/node/release.cjs');
const { createWasmAndroid, parseUiXml, filterLogcat } = require('../cindy-android-lite/node/index.cjs');


function makeZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const { name, data, compress = false } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const raw = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
    const payload = compress ? deflateRawSync(raw) : raw;
    const method = compress ? 8 : 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    localParts.push(local, nameBuf, payload);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuf);

    offset += local.length + nameBuf.length + payload.length;
  }
  const cd = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, cd, eocd]);
}

async function seedReadyCache(wasm) {
  await fsp.mkdir(path.join(wasm.store.siteDir, 'assets'), { recursive: true });
  await fsp.writeFile(path.join(wasm.store.siteDir, 'index.html'), '<!doctype html><html><head><title>wasmdroid</title></head><body></body></html>');
  await fsp.writeFile(path.join(wasm.store.siteDir, 'assets', 'app.js'), 'const RELAY="ws://127.0.0.1:8497/wisp/";');
  await fsp.writeFile(path.join(wasm.store.siteDir, '.page-sha256'), RELEASE_FILES[0].sha256 + '\n');
  const verified = {};
  for (const spec of RELEASE_FILES) {
    const filePath = path.join(wasm.store.cacheDir, spec.name);
    const fd = await fsp.open(filePath, 'w');
    try {
      await fd.truncate(spec.size);
      if (spec.id === 'image') await fd.write(Buffer.from('EROFS-HEADER-OK'), 0, 15, 0);
    } finally {
      await fd.close();
    }
    const st = await fsp.stat(filePath);
    verified[spec.name] = { size: st.size, mtimeMs: st.mtimeMs, sha256: spec.sha256 };
  }
  await fsp.writeFile(path.join(wasm.store.cacheDir, 'verified.json'), JSON.stringify(verified));
}

function connectWs(urlStr, origin, extraHeaders = {}) {
  const u = new URL(urlStr);
  return new Promise((resolve, reject) => {
    const key = randomBytes(16).toString('base64');
    const req = http.request({
      host: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      headers: {
        Upgrade: 'websocket',
        Connection: 'Upgrade',
        'Sec-WebSocket-Key': key,
        'Sec-WebSocket-Version': '13',
        ...(origin ? { Origin: origin } : {}),
        ...extraHeaders,
      },
    });
    req.on('response', res => reject(Object.assign(new Error(`HTTP ${res.statusCode}`), { statusCode: res.statusCode })));
    req.on('error', reject);
    req.on('upgrade', (_res, socket, head) => {
      let buf = head?.length ? Buffer.from(head) : Buffer.alloc(0);
      const handlers = [];
      function sendText(text) {
        const data = Buffer.from(text, 'utf8');
        const mask = randomBytes(4);
        const len = data.length;
        const headBuf = Buffer.alloc(len < 126 ? 2 : 4);
        headBuf[0] = 0x81;
        if (len < 126) headBuf[1] = 0x80 | len;
        else { headBuf[1] = 0x80 | 126; headBuf.writeUInt16BE(len, 2); }
        const masked = Buffer.allocUnsafe(len);
        for (let i = 0; i < len; i++) masked[i] = data[i] ^ mask[i & 3];
        socket.write(Buffer.concat([headBuf, mask, masked]));
      }
      function parse() {
        while (buf.length >= 2) {
          const op = buf[0] & 0x0f;
          let len = buf[1] & 0x7f, off = 2;
          if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
          if (buf.length < off + len) return;
          const body = buf.subarray(off, off + len);
          buf = buf.subarray(off + len);
          if (op === 0x1) for (const fn of handlers) fn(body.toString('utf8'));
        }
      }
      socket.on('data', c => { buf = Buffer.concat([buf, c]); parse(); });
      if (buf.length) parse();
      resolve({ socket, sendText, onText: fn => handlers.push(fn), close: () => socket.destroy() });
    });
    req.end();
  });
}

test('wisp public address filter blocks loopback, private, link-local, and mapped IPv6', () => {
  for (const blocked of ['127.0.0.1', '10.0.0.5', '172.16.1.2', '192.168.1.10', '169.254.169.254', '100.64.0.1', '::1', 'fc00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:192.168.0.1']) {
    assert.equal(isPublicAddress(blocked), false, `${blocked} must be blocked`);
  }
  for (const allowed of ['1.1.1.1', '8.8.8.8', '140.82.121.4', '2606:4700:4700::1111']) {
    assert.equal(isPublicAddress(allowed), true, `${allowed} must be allowed`);
  }
});

test('extractZipSafe unpacks stored and deflated entries and rejects zip-slip traversal', async t => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'wasm-zip-'));
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));
  const okZip = path.join(dir, 'ok.zip');
  await fsp.writeFile(okZip, makeZip([
    { name: 'index.html', data: '<h1>hi</h1>', compress: true },
    { name: 'assets/a.js', data: 'console.log(1);', compress: false },
  ]));
  const out = path.join(dir, 'out');
  extractZipSafe(okZip, out);
  assert.equal(await fsp.readFile(path.join(out, 'index.html'), 'utf8'), '<h1>hi</h1>');
  assert.equal(await fsp.readFile(path.join(out, 'assets/a.js'), 'utf8'), 'console.log(1);');

  const badZip = path.join(dir, 'bad.zip');
  await fsp.writeFile(badZip, makeZip([{ name: '../escape.txt', data: 'nope' }]));
  assert.throws(() => extractZipSafe(badZip, path.join(dir, 'bad-out')), e => e.code === 'INVALID_ARCHIVE');
});

test('standalone setup requires user consent and preserves sibling native android data', async t => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'wasm-iso-'));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  const nativeSdk = path.join(root, 'android', 'sdk');
  await fsp.mkdir(nativeSdk, { recursive: true });
  await fsp.writeFile(path.join(nativeSdk, 'keep.txt'), 'native');

  const wasm = createWasmAndroid({ root });
  assert.deepEqual((await wasm.dispatch('devices')).devices, []);
  const env = await wasm.dispatch('environment');
  assert.equal(env.ready, false);
  assert.deepEqual(env.runtimes, []);
  assert.deepEqual(env.deviceTypes, MODELS);
  await assert.rejects(
    wasm.dispatch('create_device', { name: 'Test', runtime: RUNTIME.identifier, deviceType: MODELS[0].identifier }),
    e => e.code === 'WASM_NOT_READY',
  );

  const plan = await wasm.dispatch('wasm_android_plan');
  assert.equal(plan.ready, false);
  assert.equal(plan.packages.length, 4);
  await assert.rejects(wasm.dispatch('wasm_android_install', { planId: plan.id, acceptLicenses: false }), e => e.code === 'LICENSE_REQUIRED');
  await assert.rejects(wasm.dispatch('wasm_android_install', { planId: 'wrong-id', acceptLicenses: true }), e => e.code === 'INVALID_PLAN');

  await fsp.mkdir(wasm.store.cacheDir, { recursive: true });
  await fsp.writeFile(path.join(wasm.store.cacheDir, 'tmp.bin'), 'x');
  await wasm.dispatch('wasm_android_clear_cache');
  assert.equal(fs.existsSync(wasm.store.cacheDir), false);
  assert.equal(await fsp.readFile(path.join(nativeSdk, 'keep.txt'), 'utf8'), 'native');
});

test('wasm android server enforces COOP/COEP, rewrites 8497, guards bridge token, and executes full tool suite', async t => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'wasm-e2e-'));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  const wasm = createWasmAndroid({ root });
  t.after(() => wasm.shutdownAll());
  await seedReadyCache(wasm);

  const envOn = await wasm.dispatch('environment');
  assert.equal(envOn.ready, true);
  assert.equal(envOn.runtimes[0].identifier, RUNTIME.identifier);

  const dev1 = await wasm.dispatch('create_device', { name: 'Lite 1', runtime: RUNTIME.identifier, deviceType: MODELS[0].identifier });
  const dev2 = await wasm.dispatch('create_device', { name: 'Lite 2', runtime: RUNTIME.identifier, deviceType: MODELS[0].identifier });
  assert.equal(await wasm.store.owns(dev1.udid), true);

  const booted = await wasm.dispatch('boot', { udid: dev1.udid });
  assert.equal(booted.viewer.viewerMode, 'preview');
  const baseUrl = new URL(booted.viewer.url).origin;

  await assert.rejects(wasm.dispatch('boot', { udid: dev2.udid }), e => e.code === 'WASM_SINGLE_INSTANCE');

  const indexRes = await fetch(baseUrl + '/');
  assert.equal(indexRes.headers.get('cross-origin-opener-policy'), 'same-origin');
  assert.equal(indexRes.headers.get('cross-origin-embedder-policy'), 'require-corp');
  const html = await indexRes.text();
  assert.ok(html.includes('<script src="/cindy-bridge.js"></script>'), 'index.html should inject cindy-bridge.js without leaking token');
  assert.ok(!html.includes('token='), 'index.html must never leak bridgeToken');
  const hashParams = new URLSearchParams(new URL(booted.viewer.url).hash.replace(/^#/, ''));
  const token = hashParams.get('cindyBridge');
  assert.ok(/^[a-f0-9]{48}$/.test(token || ''), 'viewer URL fragment should carry bridgeToken');

  const jsRes = await fetch(baseUrl + '/assets/app.js');
  const jsText = await jsRes.text();
  assert.ok(!jsText.includes('8497'), 'hardcoded port 8497 must be rewritten');
  assert.ok(jsText.includes(new URL(baseUrl).host), 'rewritten to dynamic port');

  const rangeRes = await fetch(baseUrl + '/files/distros/android-25b3694716302df8.erofs', { headers: { Range: 'bytes=0-14' } });
  assert.equal(rangeRes.status, 206);
  assert.equal(await rangeRes.text(), 'EROFS-HEADER-OK');

  await assert.rejects(connectWs(`${baseUrl.replace('http', 'ws')}/cindy-bridge?token=bad`, baseUrl), e => e.statusCode === 403);

  const ws = await connectWs(`${baseUrl.replace('http', 'ws')}/cindy-bridge?token=${token}`, baseUrl);
  t.after(() => ws.close());
  ws.sendText(JSON.stringify({ type: 'hello', status: { bootState: 'running', webgl2: true, crossOriginIsolated: true, jspi: true } }));

  let savedPhone = false;
  let stagedApkContent = null;
  const shellCommands = [];
  const inputEvents = [];
  let statusReads = 0;
  ws.onText(async raw => {
    const msg = JSON.parse(raw);
    const reply = (ok, val) => ws.sendText(JSON.stringify({ type: 'reply', id: msg.id, ok, ...(ok ? { result: val } : { error: val }) }));
    if (msg.method === 'status') { statusReads++; return reply(true, { bootState: 'running' }); }
    if (msg.method === 'touch' || msg.method === 'button') { inputEvents.push(msg.params); return reply(true, { delivered: true }); }
    if (msg.method === 'screenshot') return reply(true, { pngBase64: Buffer.from([137, 80, 78, 71]).toString('base64'), width: 1080, height: 1920 });
    if (msg.method === 'save_phone') { savedPhone = true; return reply(true, { saved: true }); }
    if (msg.method === 'install_apk') {
      const r = await fetch(msg.params.stageUrl);
      stagedApkContent = await r.text();
      return reply(true, { installed: true });
    }
    if (msg.method === 'shell') {
      shellCommands.push(msg.params.command);
      if (msg.params.command.includes('uiautomator dump')) {
        return reply(true, { stdout: '<hierarchy><node text="Sign in with Google" resource-id="com.filo.client:id/google" class="android.widget.Button" clickable="true" enabled="true" bounds="[100,800][900,920]"/></hierarchy>' });
      }
      if (msg.params.command.includes('logcat')) {
        const nowSec = Math.floor(Date.now() / 1000);
        return reply(true, { stdout: `${nowSec}.100 100 100 E lowmemorykiller: Killed process com.filo.client\n${nowSec}.200 100 100 W Filo: Slow render` });
      }
      return reply(true, { stdout: 'ok' });
    }
    reply(false, 'unknown');
  });

  await new Promise(r => setTimeout(r, 80));
  const listed = (await wasm.dispatch('devices')).devices;
  assert.equal(listed.find(d => d.udid === dev1.udid).state, 'Booted');

  const shot = await wasm.dispatch('screenshot', { udid: dev1.udid, _inline: true });
  assert.equal(shot.width, 1080);
  assert.equal(shot._modelImages.length, 1);
  assert.equal(fs.existsSync(shot.path), true);

  const ui = await wasm.dispatch('describe_ui', { udid: dev1.udid });
  assert.equal(ui.elements.length, 1);
  assert.deepEqual(ui.elements[0].center, { x: 500, y: 860 });

  await wasm.dispatch('tap', { udid: dev1.udid, text: 'Google' });
  await wasm.dispatch('swipe', { udid: dev1.udid, from: [50, 60], to: [150, 170], imageWidth: 540 });
  await wasm.dispatch('press', { udid: dev1.udid, button: 'back' });
  assert.deepEqual(inputEvents, [{ from: [500, 860] }, { from: [100, 120], to: [300, 340], durationMs: 300 }, { button: 'back' }]);
  assert.equal(shellCommands.some(c => c.startsWith('input ')), false);
  assert.equal(statusReads, 0);

  const logRes = await wasm.dispatch('logs', { udid: dev1.udid, level: 'default' });
  assert.equal(logRes.lines.length, 2);
  assert.match(logRes.warning, /2 GB/);

  const apkPath = path.join(root, 'sample.apk');
  await fsp.writeFile(apkPath, 'FAKE-APK-BYTES');
  await wasm.dispatch('app_install', { udid: dev1.udid, appPath: apkPath });
  assert.equal(stagedApkContent, 'FAKE-APK-BYTES');

  await wasm.dispatch('shutdown', { udid: dev1.udid });
  assert.equal(savedPhone, true);
  assert.equal(wasm.server.isRunning(), false);
});

test('adversarial hardening: publicLookup 3-arg, DNS rebinding, wisp auth & clean stop, missing runtime, file staging allowlists', async t => {
  await new Promise((resolve, reject) => {
    publicLookup('localhost', { hints: 1024, all: true }, (err) => {
      try {
        assert.ok(err && err.code === 'EBLOCKED', 'localhost must be blocked with EBLOCKED');
        resolve();
      } catch (e) { reject(e); }
    });
  });

  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'wasm-hard-'));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  const wasm = createWasmAndroid({ root });
  t.after(() => wasm.shutdownAll());
  await seedReadyCache(wasm);

  const dev = await wasm.dispatch('create_device', { name: 'Hardened', runtime: RUNTIME.identifier, deviceType: MODELS[0].identifier });
  const booted = await wasm.dispatch('boot', { udid: dev.udid });
  const u = new URL(booted.viewer.url);
  const baseUrl = u.origin;
  const token = new URLSearchParams(u.hash.replace(/^#/, '')).get('cindyBridge');
  assert.equal(wasm.server.viewerUrl(), booted.viewer.url, 'existing viewerUrl must preserve #cindyBridge token');

  const reboundStatus = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: u.port, path: '/', headers: { Host: 'evil.test:' + u.port } }, res => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error', reject);
    req.end();
  });
  assert.equal(reboundStatus, 403);

  await assert.rejects(connectWs(`${baseUrl.replace('http', 'ws')}/cindy-bridge?token=${token}`, null), e => e.statusCode === 403);
  await assert.rejects(connectWs(`${baseUrl.replace('http', 'ws')}/wisp/`, baseUrl), e => e.statusCode === 403);

  const sessRes = await fetch(baseUrl + '/session', { method: 'POST', headers: { Origin: baseUrl } });
  assert.equal(sessRes.status, 200);
  const wdCookie = (sessRes.headers.get('set-cookie') || '').split(';')[0];
  assert.ok(wdCookie.startsWith('wd='), 'session should issue wd cookie');

  const wispWs = await connectWs(`${baseUrl.replace('http', 'ws')}/wisp/`, baseUrl, { Cookie: wdCookie });
  t.after(() => wispWs.close());

  const secretTxt = path.join(root, 'secret.txt');
  await fsp.writeFile(secretTxt, 'nope');
  await assert.rejects(wasm.dispatch('app_install', { udid: dev.udid, appPath: 'relative.apk' }), e => e.code === 'INVALID_ARGUMENT');
  await assert.rejects(wasm.dispatch('app_install', { udid: dev.udid, appPath: secretTxt }), e => e.code === 'INVALID_ARGUMENT');
  await assert.rejects(wasm.dispatch('import_media', { udid: dev.udid, path: secretTxt }), e => e.code === 'INVALID_ARGUMENT');

  const stopStarted = Date.now();
  await wasm.dispatch('shutdown', { udid: dev.udid });
  assert.ok(Date.now() - stopStarted < 2000, 'shutdown must close active /wisp/ sockets without hanging');

  await wasm.dispatch('wasm_android_clear_cache');
  await assert.rejects(wasm.dispatch('open_viewer', { udid: dev.udid }), e => e.code === 'WASM_NOT_READY');
});

const plugin = path.join(import.meta.dirname, '../cindy-android-lite');
const manifest = require('../cindy-android-lite/ghost.json');

test('the isolated worker lists only lightweight devices and rejects native identifiers and unsupported actions', async t => {
  const { spawn } = require('node:child_process');
  const { createInterface } = require('node:readline');
  const home = await fsp.mkdtemp(path.join(os.tmpdir(), 'android-lite-worker-'));
  const data = process.platform === 'darwin' ? path.join(home, 'Library/Application Support') : home;
  const root = path.join(data, 'CindyAndroidLite');
  const fixture = createWasmAndroid({ root });
  await seedReadyCache(fixture);
  const child = spawn(process.execPath, [path.join(plugin, manifest.node.entry)], {
    env: { ...process.env, HOME: home, USERPROFILE: home, XDG_DATA_HOME: home, LOCALAPPDATA: home },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  t.after(async () => {
    child.stdin.end();
    if (child.exitCode === null) await new Promise(resolve => child.once('exit', resolve));
    await fsp.rm(home, { recursive: true, force: true });
  });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let id = 0;
  async function call(method, params = {}) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n');
    const response = JSON.parse((await lines.next()).value);
    assert.equal(response.id, id);
    return response.result;
  }
  assert.equal((await call('environment')).ready, true);
  assert.deepEqual((await call('devices')).devices, []);
  assert.equal((await call('device', { action: 'boot', udid: 'emulator-5554' })).errorCode, 'INVALID_DEVICE');
  assert.equal((await call('device', { action: 'wasm_android_install' })).errorCode, 'INVALID_ARGUMENT');
  assert.equal((await call('shell')).execution, 'not_executed');
  const device = await call('device', { action: 'create', name: 'Lite' });
  assert.equal(device.runtime, RUNTIME.identifier);
  const udid = device.udid;
  assert.deepEqual((await call('devices')).devices.map(d => d.udid), [udid]);
  const boot = await call('device', { action: 'boot', udid, browser: 'preview' });
  assert.equal(boot.state, 'Booting');
  assert.equal((await call('viewer', { action: 'open', udid, browser: 'preview' })).url, boot.viewer.url);
  assert.equal((await call('wasm_android_clear_cache')).errorCode, 'BUSY');
  assert.equal((await call('device', { action: 'delete', udid })).errorCode, 'BUSY');
  assert.equal((await call('device', { action: 'shutdown', udid })).state, 'Shutdown');
  assert.equal((await call('device', { action: 'delete', udid })).ok, true);
  assert.deepEqual((await call('devices')).devices, []);
  assert.equal(fs.existsSync(path.join(data, 'BaguetteCindy')), false);
});

test('standalone host routes only declared tools, opens the private URL once and keeps it out of tool results', async () => {
  const vm = require('node:vm');
  const messages = [];
  const previews = [];
  const methods = [];
  const url = 'http://127.0.0.1:1234/?device=fixture#cindyBridge=fixture';
  let onMessage;
  let page;
  const cindy = {
    onHostMessage(handler) { onMessage = handler; },
    send(message) { messages.push(message); },
    preview(options) { previews.push(options); return { ok: previews.length === 1 }; },
    node: { request({ method }) {
      methods.push(method);
      const result = { ok: true };
      if (method === 'device') result.viewer = { url };
      if (method === 'viewer') result.url = url;
      if (method === 'screenshot') result._modelImages = [{ mimeType: 'image/png', data: 'fixture' }];
      return { ok: true, result };
    } },
  };
  vm.runInNewContext(fs.readFileSync(path.join(plugin, manifest.entry), 'utf8'), {
    cindy, BroadcastChannel: class {
      constructor(name) { assert.equal(name, manifest.id); page = this; }
      postMessage(message) { messages.push(message); }
    },
  });
  for (const { name: tool } of manifest.tools) {
    await onMessage({ type: 'tool-call', tool, callId: tool, args: {} });
  }
  assert.deepEqual(methods, manifest.tools.map(tool => tool.name));
  assert.equal(previews.length, 2);
  assert.ok(previews.every(p => p.url === url && p.reuseExisting));
  assert.equal(messages.find(m => m.callId === 'device').result.viewer.previewOpened, true);
  assert.equal(messages.find(m => m.callId === 'viewer').result.outcome, 'partial');
  assert.equal(messages.find(m => m.callId === 'screenshot').images.length, 1);
  for (const tool of ['wasm_android_install', 'wasm_android_clear_cache', 'shell']) {
    await onMessage({ type: 'tool-call', tool, callId: tool, args: {} });
    assert.equal(messages.at(-1).errorCode, 'UNKNOWN_TOOL');
  }
  await page.onmessage({ data: { type: 'request', action: 'open', id: 'open-test', udid: 'fixture' } });
  assert.equal(messages.at(-1).result.outcome, 'partial');
  assert.ok(!JSON.stringify(messages).includes('cindyBridge'));
  assert.ok(!JSON.stringify(messages).includes('_modelImages'));
});

test('system browser handoff is single-use, keeps bridge secrets out of results and reuses the device origin', async t => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'lite-system-'));
  const links = [];
  const wasm = createWasmAndroid({ root, openBrowser: async url => links.push(url) });
  t.after(async () => { await wasm.shutdownAll(); await fsp.rm(root, { recursive: true, force: true }); });
  await seedReadyCache(wasm);
  const { udid } = await wasm.dispatch('create_device', { runtime: RUNTIME.identifier, deviceType: MODELS[0].identifier });
  const boot = await wasm.dispatch('boot', { udid });
  assert.equal(boot.viewer.viewerMode, 'system');
  assert.ok(!JSON.stringify(boot).includes('http:'));
  assert.equal(links.length, 1);
  assert.match(links[0], /^http:\/\/127\.0\.0\.1:\d+\/launch\/[a-f0-9]{48}$/);
  const response = await fetch(links[0], { redirect: 'manual' });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('location'), wasm.server.viewerUrl());
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal((await fetch(links[0], { redirect: 'manual' })).status, 403);
  const before = new URL(wasm.server.viewerUrl());
  await wasm.dispatch('shutdown', { udid });
  await wasm.dispatch('boot', { udid });
  const after = new URL(wasm.server.viewerUrl());
  assert.equal(before.origin, after.origin);
  assert.notEqual(before.hash, after.hash);
  assert.equal((await fetch(links[0], { redirect: 'manual' })).status, 403);
  const range = after.origin + '/files/' + RELEASE_FILES[1].key;
  for (const [bytes, expected] of [['0-4', 'EROFS'], ['6-11', 'HEADER'], ['13-14', 'OK']]) {
    const r = await fetch(range, { headers: { Range: 'bytes=' + bytes } });
    assert.equal(r.status, 206);
    assert.match(r.headers.get('cache-control'), /immutable/);
    assert.equal(await r.text(), expected);
  }
  assert.equal((await fetch(after.origin + '/cindy-bridge.js')).headers.get('cache-control'), 'no-store');
  const { openBrowser } = require('../cindy-android-lite/node/open-browser.cjs');
  assert.throws(() => openBrowser('https://example.test/launch/fake'), /Invalid local viewer/);
});

test('fresh installs pair the correct CPU snapshots and retain a usable four CPU cache on upgrade', async t => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'lite-cores-'));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  const wasm = createWasmAndroid({ root, cores: 8 });
  const plan = await wasm.store.plan();
  assert.equal(plan.cpus, 8);
  assert.deepEqual(plan.packages.slice(2).map(p => p.file), ['set-1080-8cpus-home.kwsnap.gz', 'set-1080-8cpus-data.kwsparse.gz']);
  assert.equal((await createWasmAndroid({ root, cores: 6 }).store.plan()).cpus, 4);
  await seedReadyCache(wasm);
  const migrated = await wasm.store.inspect();
  assert.equal(migrated.ready, true);
  assert.equal(migrated.cpus, 4);
  assert.equal((await wasm.store.plan(8)).packages.length, 2);
});

test('UDP pins a public peer, drains datagrams in order and refuses private, local and mapped peers', async () => {
  const { EventEmitter } = require('node:events');
  const { udpChannel } = require('../cindy-android-lite/node/wisp.cjs');
  for (const host of ['::1', '127.0.0.1', '169.254.169.254', '::ffff:10.0.0.2', '192.168.1.2', 'localhost']) {
    let channel;
    const reason = await new Promise(resolve => {
      channel = udpChannel(host, 53, assert.fail, resolve, () => assert.fail('must not create a socket'));
    });
    channel.destroy();
    assert.equal(reason, 0x48);
  }
  const socket = new EventEmitter();
  const sent = [], received = [];
  socket.connect = (port, host, ready) => { assert.equal(port, 443); assert.equal(host, '1.1.1.1'); ready(); };
  socket.getSendQueueSize = () => 0;
  socket.send = data => sent.push(data.toString());
  socket.close = () => { socket.closed = true; };
  const channel = udpChannel('1.1.1.1', 443, data => received.push(data), assert.fail, family => {
    assert.equal(family, 'udp4');
    return socket;
  });
  channel.send(Buffer.from('first'));
  await new Promise(resolve => setImmediate(resolve));
  channel.send(Buffer.from('second'));
  socket.emit('message', 'reply');
  channel.destroy();
  assert.deepEqual(sent, ['first', 'second']);
  assert.deepEqual(received, ['reply']);
  assert.equal(socket.closed, true);
});

test('browser bridge pushes state, maps pointer input and captures thumbnails without polling the document', async () => {
  const listeners = {};
  const messages = [];
  const pointers = [];
  const bitmap = {
    width: 1080, height: 1920, clientWidth: 360, clientHeight: 640, clientLeft: 1, clientTop: 1,
    getBoundingClientRect: () => ({ left: 50, top: 10, width: 362, height: 642 }),
    dispatchEvent: event => pointers.push(event),
    addEventListener() {},
    toBlob: (done, type) => done({ type }),
  };
  const document = {
    hidden: false,
    get body() { throw new Error('No synchronous body reads'); },
    addEventListener: (name, fn) => { listeners[name] = fn; },
    getElementById: id => id === 'fb' ? bitmap : null,
    createElement: name => {
      assert.equal(name, 'canvas');
      return { toBlob: bitmap.toBlob, getContext(type) {
        assert.equal(type, '2d');
        return { drawImage: src => assert.equal(src, bitmap) };
      } };
    },
  };
  class Socket {
    static OPEN = 1;
    readyState = 1;
    addEventListener(name, fn) { listeners[name] = fn; }
    send(raw) { messages.push(JSON.parse(raw)); }
  }
  const context = {
    self: { crossOriginIsolated: true }, document, window: document,
    android: { marks: { touchable: 0 }, facts: { gpu: { renderer: 'SwiftShader' }, cpus: { cpus: 8 } } },
    WebSocket: Socket, URLSearchParams, performance, clearInterval, setInterval() {},
    setTimeout(fn, ms) { if (ms < 500) return setTimeout(fn, ms); },
    location: { hash: '#cindyBridge=test', search: '?device=test&autostart=0', host: '127.0.0.1:55555' },
    history: { replaceState() {} },
    PointerEvent: class { constructor(type, params) { Object.assign(this, params, { type }); } },
    FileReader: class { readAsDataURL(blob) { this.result = 'data:' + blob.type + ';base64,VGVzdA=='; this.onload(); } },
  };
  require('node:vm').runInNewContext(fs.readFileSync(path.join(import.meta.dirname, '../cindy-android-lite/node/bridge-client.js'), 'utf8'), context);
  context.cindyAndroidReady(async command => ({ stdout: command, exitCode: 0 }));
  listeners.DOMContentLoaded();
  listeners.open();
  assert.equal(messages[0].type, 'hello');
  assert.equal(messages[0].status.softwareRendering, true);
  const call = async (method, params) => {
    await listeners.message({ data: JSON.stringify({ id: '1', method, params }) });
    return messages.at(-1);
  };
  const tap = await call('touch', { from: [540, 960] });
  assert.equal(tap.ok, true, tap.error);
  assert.deepEqual(pointers.map(e => e.type), ['pointerdown', 'pointerup']);
  assert.ok(Math.abs(pointers[0].clientX - 231) < 1 && Math.abs(pointers[0].clientY - 331) < 1);
  assert.equal((await call('touch', { from: [540, 1920] })).ok, false);
  assert.equal((await call('shell', { command: 'test' })).result.stdout, 'test');
  const thumbnail = (await call('screenshot', { compact: true })).result;
  assert.deepEqual([thumbnail.width, thumbnail.height, thumbnail.mimeType], [540, 960, 'image/jpeg']);
  const full = (await call('screenshot', { compact: false })).result;
  assert.deepEqual([full.width, full.height, full.mimeType], [1080, 1920, 'image/png']);
  document.hidden = true;
  listeners.visibilitychange();
  assert.equal(messages.at(-1).status.visible, false);
  assert.equal((await call('touch', { from: [100, 100] })).ok, false);
  assert.equal(pointers.length, 2);
});
