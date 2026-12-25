'use strict';

const fsp = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { RUNTIME, MODELS } = require('./release.cjs');
const { createWasmStore } = require('./store.cjs');
const { createWasmServer } = require('./server.cjs');

const PKG_RE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/;
const MAX_MEDIA_BYTES = 128 * 1024 * 1024;
const MAX_APK_BYTES = 512 * 1024 * 1024;
const ALLOWED_APK_EXT = /\.(apk|apks|xapk|apkm)$/i;
const ALLOWED_MEDIA_EXT = /\.(png|jpe?g|gif|webp|mp4|webm|mov|heic)$/i;
const KEYEVENTS = Object.freeze({
  home: 3, back: 4, enter: 66, delete: 67, power: 26, lock: 26,
  'volume-up': 24, 'volume-down': 25, 'app-switcher': 187,
  'swipe-to-app-switcher': 187, 'swipe-to-home': 3,
});

function fail(code, message, execution = 'not_executed') {
  return Object.assign(new Error(message), { code, execution });
}

function shQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function parsePackageId(id) {
  if (typeof id !== 'string' || !PKG_RE.test(id)) {
    throw fail('INVALID_ARGUMENT', 'Provide a valid Android package name (for example com.example.app).');
  }
  return id;
}

function parseUiXml(xml) {
  const elements = [];
  const nodeRe = /<node\s+([^>]+?)\/?>/g;
  const attrRe = /([a-zA-Z0-9_-]+)="([^"]*)"/g;
  let m;
  while ((m = nodeRe.exec(xml))) {
    const attrs = {};
    let a;
    while ((a = attrRe.exec(m[1]))) attrs[a[1]] = a[2];
    const bm = /^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/.exec(attrs.bounds || '');
    const bounds = bm ? { x1: Number(bm[1]), y1: Number(bm[2]), x2: Number(bm[3]), y2: Number(bm[4]) } : null;
    const text = attrs.text || '', desc = attrs['content-desc'] || '', resourceId = attrs['resource-id'] || '';
    const clickable = attrs.clickable === 'true';
    if (!text && !desc && !resourceId && !clickable) continue;
    elements.push({
      ...(resourceId ? { id: resourceId } : {}),
      ...(text ? { text } : {}),
      ...(desc ? { label: desc } : {}),
      role: attrs.class || 'View',
      clickable,
      enabled: attrs.enabled !== 'false',
      ...(bounds ? { bounds, center: { x: Math.round((bounds.x1 + bounds.x2) / 2), y: Math.round((bounds.y1 + bounds.y2) / 2) } } : {}),
    });
    if (elements.length >= 200) break;
  }
  return elements;
}

function filterLogcat(raw, p = {}) {
  const limit = Math.max(1, Math.min(1000, Number(p.limit) || 150));
  const seconds = Math.max(1, Math.min(86400, Number(p.last_seconds) || 120));
  const level = p.level ?? 'default';
  const order = { V: 0, D: 1, I: 2, W: 3, E: 4, F: 5 };
  const minPrio = { debug: 0, info: 2, default: 3, error: 4 }[level];
  if (minPrio === undefined) throw fail('INVALID_ARGUMENT', 'Invalid Android log level.');
  let regex = null;
  if (p.match !== undefined) {
    if (typeof p.match !== 'string') throw fail('INVALID_ARGUMENT', 'Invalid log match expression.');
    try { regex = new RegExp(p.match, 'i'); } catch { throw fail('INVALID_ARGUMENT', 'Invalid log regex.'); }
  }
  const cutoff = p._since ? Number(p._since) : Date.now() / 1000 - seconds;
  const lines = [];
  let sawOomKill = false;
  for (const line of String(raw || '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    if (/lowmemorykiller|am_kill|Out of memory|Killed process/i.test(line)) sawOomKill = true;
    const m = /^\s*(\d+(?:\.\d+)?)\s+\d+\s+\d+\s+([VDIWEF])\s+/.exec(line);
    if (m) {
      const ts = Number(m[1]);
      if (Number.isFinite(ts) && ts < cutoff) continue;
      if ((order[m[2]] ?? 0) < minPrio) continue;
    }
    if (regex && !regex.test(line)) continue;
    lines.push(line);
  }
  return { lines: lines.slice(-limit), sawOomKill };
}

function createWasmAndroid({ root, fetchImpl, openBrowser, cores } = {}) {
  const store = createWasmStore(root, { fetchImpl, cores });
  const server = createWasmServer({ store });

  async function environment() {
    const state = await store.inspect();
    const runtimes = state.ready ? [{ ...RUNTIME, supportedDeviceTypes: MODELS.map(m => m.identifier) }] : [];
    return {
      platform: 'android', backend: 'wasm', ready: state.ready, cached: state.ready,
      memoryMiB: RUNTIME.memoryMiB, deviceTypes: MODELS.map(m => ({ ...m })), runtimes,
      cpus: state.cpus, availableCpus: state.available,
      setup: { required: !state.ready, job: store.status(), cacheDirectory: state.cacheDir, cachedBytes: state.cachedBytes, totalBytes: state.totalBytes },
      note: state.ready ? 'Lightweight Android (Wasm, 2 GB, arm64-v8a) ready. Keep the viewer open while using this device.'
          : 'Open Lightweight Android and review the licenses to download the runtime.',
    };
  }

  async function devices() {
    const state = await store.inspect();
    const list = await store.listDevices();
    const runningId = server.activeUdid();
    const status = server.lastStatus();
    return list.map(d => {
      let devState = 'Shutdown';
      if (runningId === d.udid && server.isRunning()) {
        devState = status?.bootState === 'running' ? 'Booted' : 'Booting';
      }
      const diagnostics = runningId === d.udid && status ? {
        cpus: status.cpus, renderer: status.renderer, softwareRendering: status.softwareRendering,
        visible: status.visible, width: status.canvasWidth, height: status.canvasHeight,
      } : undefined;
      return { udid: d.udid, name: d.name, state: devState, diagnostics, platform: 'android', backend: 'wasm', runtime: d.runtime, deviceType: d.deviceType, memoryMiB: d.memoryMiB, isAvailable: state.ready };
    });
  }

  async function target(p, requireRunning = true) {
    const d = await store.getDevice(p.udid);
    const active = server.isRunning() && server.activeUdid() === d.udid;
    if (requireRunning && !active) throw fail('DEVICE_NOT_BOOTED', 'Start this lightweight Android device first.');
    return { ...d, running: active };
  }

  async function requireBridgeReady(d, timeoutMs = 20000) {
    if (!server.isRunning() || server.activeUdid() !== d.udid) throw fail('DEVICE_NOT_BOOTED', 'Start this lightweight Android device first.');
    if (!server.isConnected()) {
      if (!(await server.waitForBridge(Math.min(10000, timeoutMs)))) {
        throw fail('WASM_VIEWER_DISCONNECTED', 'Lightweight Android runs in its browser tab. Reopen it with viewer(action="open").');
      }
    }
    const status = server.lastStatus() || await server.callBridge('status', {}, 5000);
    if (status?.webgl2 === false) throw fail('WEBGL2_UNAVAILABLE', 'WebGL2 hardware acceleration is unavailable (GPU fallback may be active). Use the native Android AVD simulator instead.');
    if (status?.crossOriginIsolated === false) throw fail('NOT_CROSS_ORIGIN_ISOLATED', 'Lightweight Android requires a top-level 127.0.0.1 preview tab (crossOriginIsolated=true).');
    if (status && status.bootState !== 'running') {
      const result = await server.callBridge('autostart', { timeoutMs }, timeoutMs + 1000);
      if (result?.bootState !== 'running') throw fail('DEVICE_NOT_BOOTED', 'Android is not ready yet.');
    }
    return status;
  }

  async function runGuestShell(d, command, timeoutMs = 20000) {
    await requireBridgeReady(d, timeoutMs);
    const res = await server.callBridge('shell', { command, timeoutMs }, timeoutMs + 5000);
    return res?.stdout ?? '';
  }

  async function screenshot(d, p = {}) {
    await requireBridgeReady(d, 15000);
    const shot = await server.callBridge('screenshot', { compact: Boolean(p._inline && !p.fullResolution) }, 15000);
    const data = shot?.data || shot?.pngBase64;
    if (!data) throw fail('SCREENSHOT_FAILED', 'Could not capture screenshot from lightweight Android canvas.');
    const mimeType = shot.mimeType === 'image/jpeg' ? 'image/jpeg' : 'image/png';
    const extension = mimeType === 'image/jpeg' ? 'jpg' : 'png';
    const dir = path.join(store.artifactsDir, 'screenshots');
    await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
    const filePath = path.join(dir, `${d.udid.toLowerCase()}-${Date.now()}-${randomUUID().slice(0, 8)}.${extension}`);
    await fsp.writeFile(filePath, Buffer.from(data, 'base64'), { mode: 0o600 });
    return {
      udid: d.udid, path: filePath, width: shot.width || d.model.width, height: shot.height || d.model.height, execution: 'executed',
      screenWidth: shot.screenWidth || d.model.width, screenHeight: shot.screenHeight || d.model.height,
      ...(p._inline ? { _modelImages: [{ mimeType, data }] } : {}),
    };
  }

  async function describeUi(d) {
    const out = await runGuestShell(d, 'uiautomator dump /data/local/tmp/cindy-ui.xml >/dev/null 2>&1 && cat /data/local/tmp/cindy-ui.xml', 25000);
    const elements = parseUiXml(out);
    return { udid: d.udid, screen: { width: d.model.width, height: d.model.height, density: d.model.density }, elements, ...(elements.length === 0 ? { accessibilityError: 'No interactive elements extracted from UI dump.' } : {}), execution: 'executed' };
  }

  function scalePoint(d, p, x, y) {
    const scale = p.imageWidth ? (server.lastStatus()?.canvasWidth || d.model.width) / p.imageWidth : 1;
    return { x: Math.round(x * scale), y: Math.round(y * scale) };
  }

  async function resolvePoint(d, p) {
    if (Number.isFinite(p.x) && Number.isFinite(p.y)) return scalePoint(d, p, p.x, p.y);
    if (p.text || p.id || p.role) {
      const ui = await describeUi(d);
      const match = ui.elements.find(el => {
        if (p.id && el.id !== p.id && !String(el.id || '').endsWith('/' + p.id)) return false;
        if (p.text && !String(el.text || el.label || '').toLowerCase().includes(String(p.text).toLowerCase())) return false;
        if (p.role && !String(el.role || '').toLowerCase().includes(String(p.role).toLowerCase())) return false;
        return !!el.center;
      });
      if (!match) throw fail('ELEMENT_NOT_FOUND', 'No matching Android UI element found.');
      return match.center;
    }
    throw fail('INVALID_ARGUMENT', 'Provide x/y coordinates or a target text/id.');
  }

  let opening;
  async function openViewer(udid, browser) {
    const d = await store.getDevice(udid);
    const state = await store.inspect();
    if (!state.ready) throw fail('WASM_NOT_READY', 'Download the lightweight Android runtime in plugin settings first.');
    const started = await server.ensureStarted(d.udid, state);
    if (openBrowser && browser !== 'preview') {
      if (!server.isConnected()) {
        opening ??= openBrowser(server.launchUrl()).finally(() => { opening = null; });
        await opening;
      }
      return { udid: d.udid, ready: true, viewerMode: 'system', browserOpened: true, backend: 'wasm', execution: 'executed' };
    }
    return { udid: d.udid, ready: true, url: started.url, viewerMode: 'preview', backend: 'wasm', execution: 'executed' };
  }

  async function shutdown(udid) {
    const d = await store.getDevice(udid);
    if (server.isRunning() && server.activeUdid() === d.udid) {
      if (server.isConnected()) {
        try { await server.callBridge('save_phone', { timeoutMs: 12000 }, 15000); } catch {}
      }
      await server.stop();
    }
    return { udid: d.udid, state: 'Shutdown', execution: 'executed' };
  }

  async function dispatch(method, p = {}) {
    if (method === 'environment') return environment();
    if (method === 'devices') return { devices: await devices() };
    if (method === 'wasm_android_plan') return store.plan(p.cpus);
    if (method === 'wasm_android_status') return { ...store.status(), ...(await store.inspect()) };
    if (method === 'wasm_android_install') return store.install(p);
    if (method === 'wasm_android_clear_cache') {
      if (server.isRunning()) throw fail('BUSY', 'Stop the running lightweight Android device before clearing cache.');
      return store.clearCache();
    }
    if (method === 'create_device') {
      if (!(await store.inspect()).ready) throw fail('WASM_NOT_READY', 'Download the lightweight Android runtime in plugin settings before creating a device.');
      const created = await store.createDevice(p);
      return { udid: created.udid, name: created.name, platform: 'android', backend: 'wasm', runtime: created.runtime, deviceType: created.deviceType, memoryMiB: created.memoryMiB, execution: 'executed' };
    }
    if (method === 'boot') {
      const view = await openViewer(p.udid, p.browser);
      return {
        udid: view.udid, state: server.isConnected() && server.lastStatus()?.bootState === 'running' ? 'Booted' : 'Booting', backend: 'wasm', memoryMiB: RUNTIME.memoryMiB, viewer: view, execution: 'executed',
        note: 'Keep the viewer open. Check devices for boot completion.',
      };
    }
    if (method === 'shutdown') return shutdown(p.udid);
    if (method === 'open_viewer') return openViewer(p.udid, p.browser);
    if (method === 'rename_device') return store.renameDevice(p.udid, p.name);
    if (method === 'delete_device') {
      if (server.isRunning() && server.activeUdid() === String(p.udid || '').toUpperCase()) throw fail('BUSY', 'Shut down the device first.');
      return store.deleteDevice(p.udid);
    }
    if (method === 'resource_usage') {
      const d = await store.getDevice(p.udid);
      return { udid: d.udid, platform: 'android', backend: 'wasm', diskBytes: (await store.inspect()).cachedBytes, memoryBytes: server.isRunning() && server.activeUdid() === d.udid ? RUNTIME.memoryMiB * 1024 * 1024 : 0 };
    }

    const d = await target(p, true);
    if (method === 'screenshot') return screenshot(d, p);
    if (method === 'describe_ui') return describeUi(d);
    if (method === 'tap') {
      const pt = await resolvePoint(d, p);
      await requireBridgeReady(d);
      await server.callBridge('touch', { from: [pt.x, pt.y] }, 5000);
      const result = { udid: d.udid, x: pt.x, y: pt.y, execution: 'executed' };
      if (p.observe === 'screenshot') {
        const { _modelImages, ...shot } = await screenshot(d, p);
        result.screenshot = shot;
        if (_modelImages) result._modelImages = _modelImages;
      }
      return result;
    }
    if (method === 'swipe') {
      const from = p.from || [p.startX, p.startY], to = p.to || [p.endX, p.endY];
      if (!Array.isArray(from) || !Array.isArray(to) || ![from[0], from[1], to[0], to[1]].every(Number.isFinite)) throw fail('INVALID_ARGUMENT', 'Provide valid start and end coordinates for swipe/gesture.');
      const durationMs = Math.max(50, Math.min(5000, Math.round((Number(p.duration) || 0.3) * 1000)));
      await requireBridgeReady(d);
      const convert = ([x, y]) => Object.values(scalePoint(d, p, x, y));
      await server.callBridge('touch', { from: convert(from), to: convert(to), durationMs }, durationMs + 5000);
      return { udid: d.udid, execution: 'executed' };
    }
    if (method === 'type_text') {
      if (typeof p.text !== 'string') throw fail('INVALID_ARGUMENT', 'Provide text to type.');
      await runGuestShell(d, `input text ${shQuote(p.text.replace(/ /g, '%s'))}`, 15000);
      return { udid: d.udid, execution: 'executed' };
    }
    if (method === 'press') {
      if (p.button === 'home' || p.button === 'back') {
        await requireBridgeReady(d);
        await server.callBridge('button', { button: p.button }, 5000);
        return { udid: d.udid, execution: 'executed' };
      }
      if (p.button === 'pull-down-to-notification-center') {
        await runGuestShell(d, 'cmd statusbar expand-notifications', 15000);
        return { udid: d.udid, execution: 'executed' };
      }
      const code = Object.hasOwn(KEYEVENTS, p.button) && KEYEVENTS[p.button];
      if (!code) throw fail('INVALID_ARGUMENT', `Unsupported button for lightweight Android: ${p.button}`);
      await runGuestShell(d, `input keyevent ${code}`, 15000);
      return { udid: d.udid, execution: 'executed' };
    }
    if (method === 'logs') {
      const pidFilter = p.process || p.bundleId;
      let cmd = `logcat -d -v epoch -t 3000 -b ${p.crashes === false ? 'main' : 'main,crash'}`;
      if (pidFilter) cmd = `PID=$(pidof ${shQuote(pidFilter)} 2>/dev/null | awk '{print $1}'); if [ -n "$PID" ]; then logcat -d -v epoch -t 3000 --pid="$PID" -b ${p.crashes === false ? 'main' : 'main,crash'}; else echo "__NO_PID__"; fi`;
      const raw = await runGuestShell(d, cmd, 20000);
      if (pidFilter && raw.trim() === '__NO_PID__') return { udid: d.udid, processRunning: false, lines: [], execution: 'executed' };
      const filtered = filterLogcat(raw, p);
      return {
        udid: d.udid, ...(pidFilter ? { processRunning: true } : {}), lines: filtered.lines,
        ...(filtered.sawOomKill ? { warning: 'Detected Android OOM/LMK kill in logs. Lightweight Android has 2 GB guest RAM; switch to native Android AVD for heavy apps.' } : {}),
        execution: 'executed',
      };
    }
    if (method === 'app_install') {
      const appPath = p.appPath || p.path;
      if (typeof appPath !== 'string' || !path.isAbsolute(appPath) || !ALLOWED_APK_EXT.test(appPath)) {
        throw fail('INVALID_ARGUMENT', 'Provide an absolute path to an arm64 .apk/.apks/.xapk/.apkm file.');
      }
      const realAppPath = await fsp.realpath(appPath).catch(() => null);
      const st = realAppPath ? await fsp.stat(realAppPath).catch(() => null) : null;
      if (!st || !st.isFile() || !ALLOWED_APK_EXT.test(realAppPath) || st.size > MAX_APK_BYTES) {
        throw fail('INVALID_APP_PATH', `APK file not found or exceeds 512 MiB: ${appPath}`);
      }
      await requireBridgeReady(d, 20000);
      const staged = server.stageFile(realAppPath, 'application/vnd.android.package-archive');
      try {
        await server.callBridge('install_apk', { stageUrl: staged.stageUrl, filename: path.basename(realAppPath), timeoutMs: 90000 }, 95000);
      } finally { staged.release(); }
      return { udid: d.udid, appPath: realAppPath, execution: 'executed', note: 'APK submitted to lightweight Android. Verify the installed package with app info.' };
    }
    if (method === 'app_info') {
      const id = parsePackageId(p.bundleId);
      const out = await runGuestShell(d, `dumpsys package ${shQuote(id)} | grep -E "versionName|versionCode|firstInstallTime" | head -n 10`, 15000);
      return { udid: d.udid, bundleId: id, installed: out.trim().length > 0, details: out.trim(), execution: 'executed' };
    }
    if (method === 'launch_app') {
      const id = parsePackageId(p.bundleId);
      const out = await runGuestShell(d, `monkey -p ${shQuote(id)} -c android.intent.category.LAUNCHER 1`, 20000);
      const ok = !/No activities found/i.test(out);
      return { udid: d.udid, bundleId: id, appLaunched: ok, ...(ok && p.showViewer === true ? { viewer: await openViewer(d.udid) } : {}), execution: 'executed' };
    }
    if (method === 'app_terminate' || method === 'app_uninstall') {
      const id = parsePackageId(p.bundleId);
      await runGuestShell(d, method === 'app_terminate' ? `am force-stop ${shQuote(id)}` : `pm uninstall ${shQuote(id)}`, 20000);
      return { udid: d.udid, bundleId: id, execution: 'executed' };
    }
    if (method === 'open_url') {
      if (typeof p.url !== 'string' || p.url.length > 4096 || !/^[A-Za-z][A-Za-z0-9+.-]*:/.test(p.url) || p.url.includes('\0')) throw fail('INVALID_ARGUMENT', 'Use a URL with a scheme.');
      await runGuestShell(d, `am start -W -a android.intent.action.VIEW -d ${shQuote(p.url)}`, 20000);
      return { udid: d.udid, execution: 'executed' };
    }
    if (method === 'import_media') {
      if (typeof p.path !== 'string' || !path.isAbsolute(p.path) || !ALLOWED_MEDIA_EXT.test(p.path)) {
        throw fail('INVALID_ARGUMENT', 'Provide an absolute image/video file path (.png/.jpg/.webp/.gif/.mp4/.webm/.mov/.heic).');
      }
      const realMediaPath = await fsp.realpath(p.path).catch(() => null);
      const st = realMediaPath ? await fsp.stat(realMediaPath).catch(() => null) : null;
      if (!st || !st.isFile() || !ALLOWED_MEDIA_EXT.test(realMediaPath) || st.size > MAX_MEDIA_BYTES) throw fail('INVALID_ARGUMENT', 'Media file must exist and be at most 128 MiB.');
      await requireBridgeReady(d, 20000);
      const staged = server.stageFile(realMediaPath);
      try { await server.callBridge('upload_file', { stageUrl: staged.stageUrl, filename: path.basename(realMediaPath) }, 50000); }
      finally { staged.release(); }
      return { udid: d.udid, copied: true, scanRequested: true, path: `/sdcard/Download/${path.basename(realMediaPath)}`, execution: 'executed' };
    }
    if (method === 'wait_for') {
      const timeoutMs = Math.max(500, Math.min(90000, Math.round((Number(p.timeout) || 15) * 1000)));
      const deadline = Date.now() + timeoutMs;
      let matched = false;
      while (Date.now() < deadline) {
        if (p.log) matched = (await dispatch('logs', { ...p, udid: d.udid, level: 'debug', match: p.log, limit: 1 })).lines.length > 0;
        else if (p.text || p.id || p.role) {
          try { await resolvePoint(d, p); matched = !p.gone; } catch (error) { if (error.code !== 'ELEMENT_NOT_FOUND') throw error; matched = Boolean(p.gone); }
        } else {
          const st = server.lastStatus();
          matched = st?.bootState === 'running';
        }
        if (matched) break;
        const delay = p.text || p.id || p.role || p.log ? 1500 : 400;
        await new Promise(resolve => setTimeout(resolve, Math.min(delay, Math.max(0, deadline - Date.now()))));
      }
      return { udid: d.udid, met: matched, goalMet: matched, matched, timedOut: !matched, execution: 'executed' };
    }
    if (method === 'heal') {
      await shutdown(d.udid);
      const view = await openViewer(d.udid);
      return { udid: d.udid, viewer: view, execution: 'executed', note: 'Lightweight Android restarted from snapshot.' };
    }
    throw fail('UNKNOWN_TOOL', `Unsupported lightweight Android operation: ${method}`);
  }

  return {
    dispatch, store, server,
    shutdownAll: () => server.stop(),
  };
}

module.exports = { createWasmAndroid, parseUiXml, filterLogcat, shQuote };
