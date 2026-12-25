'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } = require('node:crypto');
const { RELEASE_FILES, EIGHT_CPU_FILES } = require('./release.cjs');
const { acceptWebSocket, attachWisp } = require('./wisp.cjs');

const { PAGE_SCRIPT, adaptPage } = require('./runtime-page.cjs');
const IMMUTABLE = 'private, max-age=31536000, immutable';
const HASHED_ASSET = /^\/assets\/[\w.-]+-[\w-]{8}\.(?:css|js|mjs|wasm|woff2|svg)$/;
const ISOLATION_HEADERS = Object.freeze({
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-embedder-policy': 'require-corp',
  'cross-origin-resource-policy': 'same-origin',
});

const MIME = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
  '.md': 'text/markdown; charset=utf-8',
  '.gz': 'application/gzip',
  '.erofs': 'application/octet-stream',
});

const BRIDGE_CLIENT_PATH = path.join(__dirname, 'bridge-client.js');

function createWasmServer({ store }) {
  const cookieSecret = randomBytes(32);
  let bridgeToken;
  let launch;
  let activeCpus;
  let availableCpus;
  let imageFile;
  let starting;
  const viewerUrl = () => server && port && activeUdid
    ? origin() + '/?autostart=1&device=' + encodeURIComponent(activeUdid) + '&cpus=' + activeCpus + '#cindyBridge=' + bridgeToken : null;
  function launchUrl() {
    if (!viewerUrl()) throw new Error('Viewer is not running');
    launch = { path: '/launch/' + randomBytes(24).toString('hex'), deadline: Date.now() + 30000 };
    return origin() + launch.path;
  }
  let server = null;
  let port = 0;
  let activeUdid = null;
  let bridgeWs = null;
  let lastStatus = null;
  const pendingCalls = new Map();
  const stagedFiles = new Map();
  const wispSockets = new Set();

  function origin() {
    return port ? `http://127.0.0.1:${port}` : null;
  }

  function safeEqual(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string') return false;
    const ba = Buffer.from(a, 'utf8');
    const bb = Buffer.from(b, 'utf8');
    return ba.length === bb.length && timingSafeEqual(ba, bb);
  }

  function isAllowedHost(req) {
    return port > 0 && req.headers.host === `127.0.0.1:${port}`;
  }

  function signCookie(exp) {
    const payload = Buffer.from(String(exp), 'utf8').toString('base64url');
    const sig = createHmac('sha256', cookieSecret).update(payload).digest('base64url');
    return `${payload}.${sig}`;
  }

  function verifyCookie(cookieHeader) {
    if (typeof cookieHeader !== 'string' || !cookieHeader) return false;
    for (const part of cookieHeader.split(';')) {
      const eq = part.indexOf('=');
      if (eq < 0) continue;
      if (part.slice(0, eq).trim() !== 'wd') continue;
      const value = part.slice(eq + 1).trim();
      const dot = value.indexOf('.');
      if (dot <= 0) return false;
      const payload = value.slice(0, dot);
      const sig = value.slice(dot + 1);
      const expected = createHmac('sha256', cookieSecret).update(payload).digest('base64url');
      if (!safeEqual(sig, expected)) return false;
      const exp = Number(Buffer.from(payload, 'base64url').toString('utf8'));
      return Number.isFinite(exp) && exp > Math.floor(Date.now() / 1000);
    }
    return false;
  }

  function pipeStream(res, filePath, options) {
    const stream = fs.createReadStream(filePath, options);
    stream.on('error', () => {
      if (!res.headersSent) res.writeHead(500, { ...ISOLATION_HEADERS, 'cache-control': 'no-store' });
      res.destroy();
    });
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  }

  function sendJson(res, status, obj, extraHeaders = {}) {
    const body = JSON.stringify(obj);
    res.writeHead(status, {
      ...ISOLATION_HEADERS,
      'x-wasmdroid': '1',
      'cache-control': 'no-store',
      'content-type': 'application/json',
      ...extraHeaders,
    });
    res.end(body);
  }

  async function serveRangeFile(req, res, filePath, contentType = 'application/octet-stream', extraHeaders = {}) {
    const image = filePath === path.join(store.cacheDir, RELEASE_FILES[1].name);
    let st;
    let shared;
    try {
      if (image) {
        imageFile ??= fsp.open(filePath, 'r').then(async handle => {
          try { return { handle, stat: await handle.stat() }; }
          catch (error) { await handle.close(); throw error; }
        }).catch(error => { imageFile = undefined; throw error; });
        shared = await imageFile;
      }
      st = shared ? shared.stat : await fsp.stat(filePath);
      if (!st.isFile()) {
        res.writeHead(404, { ...ISOLATION_HEADERS, 'cache-control': 'no-store' });
        res.end('Not found');
        return;
      }
    } catch {
      res.writeHead(404, { ...ISOLATION_HEADERS, 'cache-control': 'no-store' });
      res.end('Not found');
      return;
    }

    const total = st.size;
    const range = req.headers.range;
    const baseHeaders = {
      ...ISOLATION_HEADERS,
      'x-wasmdroid': '1',
      'accept-ranges': 'bytes',
      'content-type': contentType,
      'cache-control': 'no-store',
      ...extraHeaders,
    };

    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
      if (!m) {
        res.writeHead(416, { ...baseHeaders, 'content-range': `bytes */${total}` });
        res.end();
        return;
      }
      let start = m[1] === '' ? Math.max(0, total - Number(m[2])) : Number(m[1]);
      let end = m[2] === '' ? total - 1 : Math.min(total - 1, Number(m[2]));
      if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= total) {
        res.writeHead(416, { ...baseHeaders, 'content-range': `bytes */${total}` });
        res.end();
        return;
      }
      res.writeHead(206, {
        ...baseHeaders,
        'content-range': `bytes ${start}-${end}/${total}`,
        'content-length': String(end - start + 1),
      });
      if (req.method === 'HEAD') { res.end(); return; }
      if (shared && end - start < 2 * 1024 * 1024) {
        const bytes = Buffer.allocUnsafe(end - start + 1);
        let offset = 0;
        while (offset < bytes.length) {
          const { bytesRead } = await shared.handle.read(bytes, offset, bytes.length - offset, start + offset);
          if (!bytesRead) return res.destroy();
          offset += bytesRead;
        }
        res.end(bytes);
      } else pipeStream(res, filePath, { start, end });
      return;
    }

    res.writeHead(200, { ...baseHeaders, 'content-length': String(total) });
    if (req.method === 'HEAD') { res.end(); return; }
    pipeStream(res, filePath);
  }

  function resolveCachedAsset(pathname) {
    if (/^\/files\/distros\/android(?:-[0-9a-f]{16})?\.erofs$/.test(pathname)) {
      return path.join(store.cacheDir, RELEASE_FILES[1].name);
    }
    const clean = pathname.replace(/^\/+/, '');
    for (const spec of [...RELEASE_FILES, ...EIGHT_CPU_FILES]) {
      if (spec.key && (clean === spec.key || clean === `files/${spec.key}`)) {
        return path.join(store.cacheDir, spec.name);
      }
    }
    return null;
  }

  function resolveStaticFile(pathname) {
    const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    if (!rel || rel.includes('\0')) return null;
    const resolvedRoot = path.resolve(store.siteDir);
    const full = path.resolve(resolvedRoot, rel);
    if (!full.startsWith(resolvedRoot + path.sep)) return null;
    return full;
  }

  async function handleRequest(req, res) {
    if (!isAllowedHost(req)) {
      res.writeHead(403, { ...ISOLATION_HEADERS, 'cache-control': 'no-store' });
      res.end('Forbidden');
      return;
    }
    let url;
    let pathname;
    try {
      url = new URL(req.url || '/', `http://127.0.0.1:${port}`);
      pathname = decodeURIComponent(url.pathname);
    } catch {
      res.writeHead(400, { ...ISOLATION_HEADERS, 'cache-control': 'no-store' });
      res.end('Bad Request');
      return;
    }

    if (pathname.startsWith('/launch/')) {
      if (req.method !== 'GET' || !launch || Date.now() > launch.deadline || !safeEqual(pathname, launch.path)) {
        res.writeHead(403, { 'cache-control': 'no-store' });
      } else {
        launch = null;
        res.writeHead(302, { location: viewerUrl(), 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
      }
      return res.end();
    }
    if (req.method === 'POST' && pathname === '/session') {
      if (req.headers.origin && req.headers.origin !== origin()) {
        res.writeHead(403, { ...ISOLATION_HEADERS, 'cache-control': 'no-store' });
        res.end('Forbidden');
        return;
      }
      const exp = Math.floor(Date.now() / 1000) + 43200;
      const cookie = `wd=${signCookie(exp)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=43200`;
      sendJson(res, 200, { ok: true, exp }, { 'set-cookie': cookie });
      return;
    }

    if (req.method === 'GET' && pathname === '/cindy-bridge.js') {
      const script = await fsp.readFile(BRIDGE_CLIENT_PATH, 'utf8');
      res.writeHead(200, {
        ...ISOLATION_HEADERS,
        'content-type': 'text/javascript; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.end(script);
      return;
    }

    if (req.method === 'GET' && pathname.startsWith('/cindy-stage/')) {
      const parts = pathname.split('/').filter(Boolean);
      if (parts.length !== 3 || !safeEqual(parts[1], bridgeToken)) {
        res.writeHead(403, { ...ISOLATION_HEADERS, 'cache-control': 'no-store' });
        res.end('Forbidden');
        return;
      }
      const entry = stagedFiles.get(parts[2]);
      if (!entry) {
        res.writeHead(404, { ...ISOLATION_HEADERS, 'cache-control': 'no-store' });
        res.end('Not found');
        return;
      }
      await serveRangeFile(req, res, entry.filePath, entry.contentType || 'application/octet-stream');
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { ...ISOLATION_HEADERS, 'cache-control': 'no-store' });
      res.end('Method not allowed');
      return;
    }

    const cached = resolveCachedAsset(pathname);
    if (cached) {
      const ext = path.extname(cached).toLowerCase();
      const immutable = pathname === '/files/' + RELEASE_FILES[1].key;
      await serveRangeFile(req, res, cached, MIME[ext] || 'application/octet-stream', immutable ? { 'cache-control': IMMUTABLE } : {});
      return;
    }

    const staticFile = resolveStaticFile(pathname);
    if (!staticFile) {
      res.writeHead(404, { ...ISOLATION_HEADERS, 'cache-control': 'no-store' });
      res.end('Not found');
      return;
    }

    const ext = path.extname(staticFile).toLowerCase();
    if (pathname === '/' || pathname === '/index.html') {
      try {
        let html = await fsp.readFile(staticFile, 'utf8');
        const tag = `<script src="/cindy-bridge.js"></script>`;
        html = html.includes('<head>') ? html.replace('<head>', `<head>\n${tag}`) : `${tag}\n${html}`;
        res.writeHead(200, {
          ...ISOLATION_HEADERS,
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-cache',
        });
        res.end(req.method === 'HEAD' ? undefined : html);
      } catch {
        res.writeHead(404, { ...ISOLATION_HEADERS, 'cache-control': 'no-store' });
        res.end('Not found');
      }
      return;
    }

    if ((ext === '.js' || ext === '.mjs') && pathname.startsWith('/assets/')) {
      try {
        let js = await fsp.readFile(staticFile, 'utf8');
        const adapted = pathname === '/assets/' + PAGE_SCRIPT;
        if (adapted) js = adaptPage(js, availableCpus);
        if (js.includes('127.0.0.1:8497')) {
          js = js.replaceAll('127.0.0.1:8497', `127.0.0.1:${port}`);
        }
        res.writeHead(200, {
          ...ISOLATION_HEADERS,
          'content-type': 'text/javascript; charset=utf-8',
          'cache-control': !adapted && HASHED_ASSET.test(pathname) ? IMMUTABLE : 'no-cache',
        });
        res.end(req.method === 'HEAD' ? undefined : js);
      } catch {
        res.writeHead(404, { ...ISOLATION_HEADERS, 'cache-control': 'no-store' });
        res.end('Not found');
      }
      return;
    }

    await serveRangeFile(req, res, staticFile, MIME[ext] || 'application/octet-stream', HASHED_ASSET.test(pathname) ? { 'cache-control': IMMUTABLE } : {});
  }

  function handleUpgrade(req, socket, head) {
    if (!isAllowedHost(req) || req.headers.origin !== origin()) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    let url;
    try {
      url = new URL(req.url || '/', `http://127.0.0.1:${port}`);
    } catch {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }

    if (url.pathname === '/wisp/' || url.pathname === '/wisp') {
      if (!verifyCookie(req.headers.cookie) && !safeEqual(url.searchParams.get('token'), bridgeToken)) {
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        return;
      }
      const wispWs = attachWisp(req, socket, head, {
        onClose() { wispSockets.delete(wispWs); },
      });
      wispSockets.add(wispWs);
      return;
    }

    if (url.pathname === '/cindy-bridge') {
      if (!safeEqual(url.searchParams.get('token'), bridgeToken)) {
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        return;
      }
      if (bridgeWs) {
        try { bridgeWs.close(1000); } catch {}
        lastStatus = null;
      }
      const ws = acceptWebSocket(req, socket, head, {
        onText(text) {
          let msg;
          try { msg = JSON.parse(text); } catch { return; }
          if (bridgeWs !== ws) return;
          if ((msg.type === 'hello' || msg.type === 'status') && msg.status) {
            lastStatus = msg.status;
            return;
          }
          if (msg.type === 'reply' && typeof msg.id === 'string') {
            const pending = pendingCalls.get(msg.id);
            if (!pending) return;
            pendingCalls.delete(msg.id);
            clearTimeout(pending.timer);
            if (msg.ok) pending.resolve(msg.result);
            else pending.reject(Object.assign(new Error(msg.error || 'Bridge error'), { code: 'WASM_BRIDGE_FAILED' }));
          }
        },
        onClose() {
          if (bridgeWs === ws) {
            bridgeWs = null;
            lastStatus = null;
            for (const [id, pending] of pendingCalls.entries()) {
              clearTimeout(pending.timer);
              pending.reject(Object.assign(new Error('Lightweight Android preview tab disconnected.'), { code: 'WASM_VIEWER_CLOSED' }));
              pendingCalls.delete(id);
            }
          }
        },
      });
      bridgeWs = ws;
      return;
    }

    socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  }

  async function ensureStarted(udid, state) {
    if (starting) await starting;
    if (!server) {
      starting = listen(udid, state);
      try { await starting; } finally { starting = null; }
    }
    if (server && activeUdid && activeUdid !== udid) {
      throw Object.assign(
        new Error('Another lightweight Android device is already running. Stop it before starting a second one.'),
        { code: 'WASM_SINGLE_INSTANCE', execution: 'not_executed' },
      );
    }
    return { url: viewerUrl(), origin: origin(), port };
  }

  async function listen(udid, state) {
    bridgeToken = randomBytes(24).toString('hex');
    activeCpus = state.cpus;
    availableCpus = state.available;
    server = http.createServer((req, res) => {
      handleRequest(req, res).catch(() => {
        if (!res.headersSent) res.writeHead(500, { ...ISOLATION_HEADERS, 'cache-control': 'no-store' });
        res.end();
      });
    });
    server.on('upgrade', handleUpgrade);
    const preferred = 49152 + createHash('sha256').update(udid).digest().readUInt16BE(0) % 16384;
    const bind = value => new Promise((resolve, reject) => {
      const fail = error => { server.removeListener('listening', ready); reject(error); };
      const ready = () => { server.removeListener('error', fail); resolve(); };
      server.once('listening', ready).once('error', fail).listen(value, '127.0.0.1');
    });
    try {
      await bind(preferred).catch(error => {
        if (error.code !== 'EADDRINUSE') throw error;
        return bind(0);
      });
    } catch (error) { server = null; throw error; }
    port = server.address().port;
    activeUdid = udid;
  }

  async function stop() {
    if (starting) await starting;
    const current = server;
    const pendingImage = imageFile;
    imageFile = undefined;
    launch = null;
    bridgeToken = null;
    server = null;
    port = 0;
    activeUdid = null;
    lastStatus = null;
    for (const wispWs of Array.from(wispSockets)) {
      try { wispWs.close(1000); } catch {}
      try { wispWs.socket?.destroy(); } catch {}
    }
    wispSockets.clear();
    if (bridgeWs) {
      try { bridgeWs.close(1000); } catch {}
      try { bridgeWs.socket?.destroy(); } catch {}
      bridgeWs = null;
    }
    for (const [id, pending] of pendingCalls.entries()) {
      clearTimeout(pending.timer);
      pending.reject(Object.assign(new Error('Lightweight Android stopped.'), { code: 'WASM_STOPPED' }));
      pendingCalls.delete(id);
    }
    stagedFiles.clear();
    if (current) {
      const closed = new Promise(resolve => current.close(() => resolve()));
      if (typeof current.closeAllConnections === 'function') current.closeAllConnections();
      await closed;
    }
    if (pendingImage) await pendingImage.then(file => file.handle.close(), () => {});
  }

  function stageFile(filePath, contentType = 'application/octet-stream') {
    const id = randomUUID();
    stagedFiles.set(id, { filePath, contentType, createdAt: Date.now() });
    const timer = setTimeout(() => stagedFiles.delete(id), 180000);
    timer.unref();
    return {
      stageId: id,
      stageUrl: `${origin()}/cindy-stage/${encodeURIComponent(bridgeToken)}/${encodeURIComponent(id)}`,
      release: () => { clearTimeout(timer); stagedFiles.delete(id); },
    };
  }

  function callBridge(method, params = {}, timeoutMs = 25000) {
    if (!bridgeWs) {
      return Promise.reject(Object.assign(
        new Error('Lightweight Android preview page is not connected. Open the preview tab first.'),
        { code: 'WASM_VIEWER_DISCONNECTED', execution: 'not_executed' },
      ));
    }
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingCalls.delete(id);
        reject(Object.assign(new Error(`Bridge call ${method} timed out.`), { code: 'WASM_BRIDGE_TIMEOUT', execution: 'unknown' }));
      }, timeoutMs);
      pendingCalls.set(id, { resolve, reject, timer });
      bridgeWs.sendText(JSON.stringify({ id, method, params }));
    });
  }

  async function waitForBridge(timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (bridgeWs) return true;
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    return false;
  }

  return {
    ensureStarted,
    stop,
    stageFile,
    callBridge,
    waitForBridge,
    isRunning: () => !!server && !!port,
    isConnected: () => !!bridgeWs,
    activeUdid: () => activeUdid,
    viewerUrl, launchUrl,
    lastStatus: () => lastStatus,
  };
}

module.exports = { createWasmServer, ISOLATION_HEADERS };
