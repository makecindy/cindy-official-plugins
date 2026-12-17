'use strict';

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

const { isPublicAddress, publicLookup } = require('../../cindy-simulator/node/android-wasm/wisp.cjs');
const { extractZipSafe } = require('../../cindy-simulator/node/android-wasm/store.cjs');
const { RUNTIME, MODELS, RELEASE_FILES } = require('../../cindy-simulator/node/android-wasm/release.cjs');
const { createWasmAndroid, parseUiXml, filterLogcat } = require('../../cindy-simulator/node/android-wasm/index.cjs');
const { createRuntime } = require('../../cindy-simulator/node/runtime.cjs');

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

test('wasm android stays completely invisible when disabled and preserves sibling native android directory', async t => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'wasm-iso-'));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  const nativeSdk = path.join(root, 'android', 'sdk');
  await fsp.mkdir(nativeSdk, { recursive: true });
  await fsp.writeFile(path.join(nativeSdk, 'keep.txt'), 'native');

  const wasm = createWasmAndroid({ root });
  assert.equal(wasm.isEnabled(), false);
  assert.deepEqual((await wasm.dispatch('devices')).devices, []);
  const envOff = await wasm.dispatch('environment');
  assert.equal(envOff.enabled, false);
  assert.deepEqual(envOff.runtimes, []);
  assert.deepEqual(envOff.deviceTypes, []);
  await assert.rejects(
    wasm.dispatch('create_device', { name: 'Test', runtime: RUNTIME.identifier, deviceType: MODELS[0].identifier }),
    e => e.code === 'WASM_DISABLED',
  );

  // Plan requires explicit license acceptance
  const plan = await wasm.dispatch('wasm_android_plan');
  assert.equal(plan.ready, false);
  assert.equal(plan.packages.length, 4);
  await assert.rejects(wasm.dispatch('wasm_android_install', { planId: plan.id, acceptLicenses: false }), e => e.code === 'LICENSE_REQUIRED');
  await assert.rejects(wasm.dispatch('wasm_android_install', { planId: 'wrong-id', acceptLicenses: true }), e => e.code === 'INVALID_PLAN');

  // Clearing wasm cache never touches native android/sdk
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
  wasm.setEnabled(true);

  const envOn = await wasm.dispatch('environment');
  assert.equal(envOn.ready, true);
  assert.equal(envOn.runtimes[0].identifier, RUNTIME.identifier);

  const dev1 = await wasm.dispatch('create_device', { name: 'Lite 1', runtime: RUNTIME.identifier, deviceType: MODELS[0].identifier });
  const dev2 = await wasm.dispatch('create_device', { name: 'Lite 2', runtime: RUNTIME.identifier, deviceType: MODELS[0].identifier });
  assert.equal(await wasm.owns(dev1.udid), true);

  const booted = await wasm.dispatch('boot', { udid: dev1.udid });
  assert.equal(booted.viewer.viewerMode, 'preview');
  const baseUrl = new URL(booted.viewer.url).origin;

  // Single-instance guard protects host RAM
  await assert.rejects(wasm.dispatch('boot', { udid: dev2.udid }), e => e.code === 'WASM_SINGLE_INSTANCE');

  // Verify COOP/COEP headers + bridge injection + dynamic port rewrite + Range support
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

  // Wrong bridge token is rejected with 403
  await assert.rejects(connectWs(`${baseUrl.replace('http', 'ws')}/cindy-bridge?token=bad`, baseUrl), e => e.statusCode === 403);

  // Connect mock browser bridge and exercise screenshot, describe_ui, tap, logs (with OOM warning), install_apk, shutdown
  const ws = await connectWs(`${baseUrl.replace('http', 'ws')}/cindy-bridge?token=${token}`, baseUrl);
  t.after(() => ws.close());
  ws.sendText(JSON.stringify({ type: 'hello', status: { bootState: 'running', webgl2: true, crossOriginIsolated: true, jspi: true } }));

  let savedPhone = false;
  let stagedApkContent = null;
  const shellCommands = [];
  ws.onText(async raw => {
    const msg = JSON.parse(raw);
    const reply = (ok, val) => ws.sendText(JSON.stringify({ type: 'reply', id: msg.id, ok, ...(ok ? { result: val } : { error: val }) }));
    if (msg.method === 'status') return reply(true, { bootState: 'running', webgl2: true, crossOriginIsolated: true, jspi: true });
    if (msg.method === 'screenshot') return reply(true, { pngBase64: Buffer.from([137, 80, 78, 71]).toString('base64'), width: 1080, height: 2400 });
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
  assert.ok(shellCommands.some(c => c === 'input tap 500 860'));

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

test('runtime wasm_android_enabled toggle persists cleanly and omits key when disabled', async t => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'wasm-rt-'));
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));
  const settingsFile = path.join(dir, 'settings.json');
  const applied = [];
  const runtime = createRuntime({
    settingsFile,
    applyWasmAndroidEnabled: async v => { applied.push(v); },
    dispatch: async method => (method === 'devices' ? { devices: [] } : { ok: true }),
  });

  const before = await runtime.request('settings_status');
  assert.deepEqual(before.settings, { enabled: true, idleMinutes: 15, androidGpuMode: 'auto' });

  const on = await runtime.request('wasm_android_enabled', { enabled: true });
  assert.equal(on.ok, true);
  assert.equal(on.settings.wasmAndroidEnabled, true);
  assert.equal(applied.at(-1), true);

  const off = await runtime.request('wasm_android_enabled', { enabled: false });
  assert.equal(off.ok, true);
  assert.deepEqual(off.settings, { enabled: true, idleMinutes: 15, androidGpuMode: 'auto' });
  assert.equal(applied.at(-1), false);
});

test('android-wasm catalog isolation and control-model formatting', () => {
  const M = require('../../cindy-simulator/node/control-model.js');
  const { RUNTIME, MODELS } = require('../../cindy-simulator/node/android-wasm/release.cjs');
  const nativeModel = { identifier: 'android:phone', name: 'Android Phone', platform: 'android', minRuntimeVersion: '30' };
  const nativeRuntime = { identifier: 'android:android-35:google_apis:arm64-v8a', name: 'Android 15 (API 35)', version: '35', platform: 'android', supportedDeviceTypes: ['android:phone'] };
  const catalog = {
    deviceTypes: [nativeModel, ...MODELS],
    runtimes: [nativeRuntime, RUNTIME],
  };

  assert.deepEqual(M.runtimesFor(catalog, 'android:wasm:phone').map((r) => r.identifier), [RUNTIME.identifier]);
  assert.deepEqual(M.runtimesFor(catalog, 'android:phone').map((r) => r.identifier), [nativeRuntime.identifier]);
  assert.equal(M.runtimeLabel(RUNTIME.identifier), 'Android 17 (Wasm · 2 GB)');
  assert.equal(M.runtimeLabel(nativeRuntime.identifier), 'Android API 35');

  const rows = M.deviceRows([
    { udid: 'wasm-android-demo', name: 'Wasm Phone', runtime: RUNTIME.identifier, state: 'Booted', platform: 'android', backend: 'wasm' },
  ], null, 'zh-CN');
  assert.equal(rows[0].meta, 'Android 17 (Wasm · 2 GB) · 运行中');
});

test('adversarial hardening: publicLookup 3-arg, DNS rebinding, wisp auth & clean stop, disabled open_viewer, file staging allowlists', async t => {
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
  wasm.setEnabled(true);

  const dev = await wasm.dispatch('create_device', { name: 'Hardened', runtime: RUNTIME.identifier, deviceType: MODELS[0].identifier });
  const booted = await wasm.dispatch('boot', { udid: dev.udid });
  const u = new URL(booted.viewer.url);
  const baseUrl = u.origin;
  const token = new URLSearchParams(u.hash.replace(/^#/, '')).get('cindyBridge');
  assert.equal(wasm.viewer.existing(dev.udid), booted.viewer.url, 'existing viewerUrl must preserve #cindyBridge token');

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

  wasm.setEnabled(false);
  await assert.rejects(wasm.dispatch('open_viewer', { udid: dev.udid }), e => e.code === 'WASM_DISABLED');
});
