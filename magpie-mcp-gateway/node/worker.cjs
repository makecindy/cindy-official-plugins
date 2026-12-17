'use strict';

// Cindy plugin MCP Console worker
// - Hosts the approval gateway as a child entry (Cindy kills it with this worker)
// - Persists state in the plugin's private host-managed data area (auto-removed on uninstall)
// - Manages Cloudflare tunnel (cloudflared) lifecycle using temp files only

const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const readline = require('node:readline');
const { execFile, spawn } = require('node:child_process');

const GATEWAY_ENTRY = 'node/gateway-child.cjs';
const DEV_DATA_DIR = process.env.MCP_CONSOLE_DEV_DATA || '';

function sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function logErr(...args) {
  const line = `[${new Date().toISOString()}] ${args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}`;
  try { process.stderr.write(line + '\n'); } catch {}
}
function tailLines(arr, n) { return arr.slice(-(n || 40)).join('\n'); }
function safeError(err, max) {
  return String((err && (err.message || err)) || err).slice(0, max || 300);
}
function reply(obj) { process.stdout.write(JSON.stringify(obj) + '\n'); }
function notify(method, params) { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n'); }

// ---------------------------------------------------------------------------
// Durable storage: Cindy host-managed plugin private data (auto-removed on uninstall)
// ---------------------------------------------------------------------------

let storageFallbackDir = '';
const pendingStorageRequests = new Map();
let storageRequestSeq = 0;

// Node workers have no global `cindy`; storage is relayed as a node-notification that
// main.js handles through the host storage bridge and answers via the `storage/reply` RPC.
function storageCall(request) {
  if (DEV_DATA_DIR) return devStorageCall(request);
  const id = `st_${++storageRequestSeq}_${crypto.randomBytes(4).toString('hex')}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingStorageRequests.delete(id);
      const err = new Error('插件存储请求超时');
      err.errorCode = 'STORAGE_TIMEOUT';
      reject(err);
    }, 15000);
    pendingStorageRequests.set(id, {
      resolve: (value) => {
        if (value && value.ok === false) {
          const err = new Error(value.message || value.errorCode || '插件存储操作失败');
          err.errorCode = value.errorCode || '';
          reject(err);
          return;
        }
        resolve(value);
      },
      reject,
      timer,
    });
    try { notify('storage/call', { id, request }); }
    catch (err) {
      clearTimeout(timer);
      pendingStorageRequests.delete(id);
      reject(err);
    }
  });
}

async function devStorageCall(request) {
  storageFallbackDir = storageFallbackDir || DEV_DATA_DIR;
  const clean = (p) => path.join(storageFallbackDir, ...String(p || '').split('/').filter(Boolean));
  if (request.op === 'read') {
    try { return { ok: true, op: 'read', content: fs.readFileSync(clean(request.path), 'utf8') }; }
    catch (err) { return { ok: false, errorCode: 'FILE_NOT_FOUND', message: String(err.message || err) }; }
  }
  if (request.op === 'write') {
    const file = clean(request.path);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, String(request.content == null ? '' : request.content), 'utf8');
    return { ok: true, op: 'write', path: request.path, bytes: Buffer.byteLength(String(request.content || '')) };
  }
  if (request.op === 'delete') {
    try { fs.rmSync(clean(request.path), { force: true, recursive: true }); } catch {}
    return { ok: true, op: 'delete', path: request.path };
  }
  if (request.op === 'list') {
    const dir = clean(request.path || '');
    try {
      return { ok: true, op: 'list', entries: fs.readdirSync(dir, { withFileTypes: true }).map((d) => ({ name: d.name, type: d.isDirectory() ? 'directory' : 'file' })) };
    } catch { return { ok: true, op: 'list', entries: [] }; }
  }
  return { ok: false, errorCode: 'UNSUPPORTED_OP', message: `Unsupported storage op: ${request.op}` };
}

async function storageReadText(name) {
  try {
    const res = await storageCall({ op: 'read', path: name, encoding: 'utf8' });
    if (res && typeof res.content === 'string') return res.content;
    return null;
  } catch (err) {
    const code = String((err && err.errorCode) || '');
    const msg = String((err && err.message) || err);
    if (/FILE_NOT_FOUND|ENOENT|not.?found|不存在|未找到|no such/i.test(code + ' ' + msg)) return null;
    throw err;
  }
}
async function storageWriteText(name, content) {
  await storageCall({ op: 'write', path: name, content: String(content == null ? '' : content) });
}
async function storageDelete(name) {
  try { await storageCall({ op: 'delete', path: name }); } catch {}
}

// ---------------------------------------------------------------------------
// Runtime state
// ---------------------------------------------------------------------------

let runtimeDir = '';
let initError = '';
let gatewayChild = null;
let gatewayStarting = false;
let gatewayStartedAt = 0;
let gatewayPid = 0;
let gatewayExitInfo = null;
let gatewayLogs = [];
let syncRunning = false;
let syncQueued = false;
const syncedHashes = {};
let shuttingDown = false;
let upstreamSecret = '';
let controlSocketPath = '';
let cloudflareKey = '';
let encryptedCloudflareRaw = '';

let cloudflare = {
  certPem: '',
  tunnelName: '',
  tunnelId: '',
  hostname: '',
  credentialsJson: '',
};
let cloudflaredMeta = null;
let cfBinaryPath = '';
let cfBinarySource = 'none';
let cfVersion = '';
const installTask = { state: 'idle', received: 0, total: 0, error: '', savedChunks: 0, totalChunks: 0 };

let tunnelChild = null;
let tunnelMode = '';
let tunnelQuickUrl = '';
let tunnelLogs = [];
let tunnelError = '';
let tunnelStarting = false;
let loginChild = null;
let loginState = 'idle';
let loginUrl = '';
let loginError = '';
let tunnelRestarting = false;
let namedTunnelAutoStartDone = false;

const GATEWAY_TMP_FILE_MAP = [
  ['config.json', 'config.json', true],
  ['state.json', 'state.json', false],
  ['audit.jsonl', 'audit.jsonl', false],
];

function defaultGatewayConfig() {
  return {
    listenHost: '127.0.0.1',
    listenPort: 3426,
    upstreamBase: 'http://127.0.0.1:3425',
    upstreamPath: '/mcp/magpie/hub',
    publicEndpoint: '',
    autoStart: true,
    waitMs: 60000,
    pendingTtlMs: 600000,
    onceApprovalTtlMs: 300000,
    deniedRetryTtlMs: 120000,
    maxPending: 8,
    toolCatalogCacheMs: 300000,
    upstreamTimeoutMs: 240000,
  };
}

let loadedGatewayConfig = defaultGatewayConfig();

function runtimePath(...parts) { return path.join(runtimeDir, ...parts); }

async function loadGatewayFilesIntoRuntime() {
  let storedCfg = {};
  const cfgText = await storageReadText('config.json');
  if (cfgText) { try { storedCfg = JSON.parse(cfgText); } catch {} }
  // Upstream access key is owned by the Cindy secret vault (node.secretBindings),
  // never persisted in plugin config/storage. Strip any legacy plaintext copy.
  const hadLegacyKey = Boolean(storedCfg && storedCfg.upstreamKey);
  loadedGatewayConfig = { ...defaultGatewayConfig(), ...storedCfg };
  delete loadedGatewayConfig.upstreamKey;
  delete loadedGatewayConfig.tunnelConfig;
  delete loadedGatewayConfig.tunnelLog;
  delete loadedGatewayConfig.serviceLabel;
  delete loadedGatewayConfig.upstreamKeyId;
  if (hadLegacyKey) await storageWriteText('config.json', JSON.stringify(loadedGatewayConfig, null, 2));
  const tempConfig = { ...loadedGatewayConfig, controlSocket: controlSocketPath || runtimePath('control.sock') };
  fs.writeFileSync(runtimePath('config.json'), JSON.stringify(tempConfig, null, 2), { mode: 0o600 });
  for (const storeName of ['state.json', 'audit.jsonl']) {
    const text = await storageReadText(storeName);
    if (text !== null) fs.writeFileSync(runtimePath(storeName), text, { mode: 0o600 });
  }
  const cfText = await storageReadText('cloudflare.json');
  if (cfText) {
    try {
      const obj = JSON.parse(cfText);
      if (obj && obj.enc === 'aes-256-gcm') {
        encryptedCloudflareRaw = cfText;
      } else {
        setCloudflareFromObj(obj);
      }
    } catch {}
  }
  const metaText = await storageReadText('cloudflared_meta.json');
  if (metaText) {
    try { cloudflaredMeta = JSON.parse(metaText); } catch { cloudflaredMeta = null; }
  }
}

async function syncTempToStorage(force) {
  if (!runtimeDir) return;
  if (syncRunning) { syncQueued = true; return; }
  syncRunning = true;
  try {
    for (const [tmpName, storeName, isConfig] of GATEWAY_TMP_FILE_MAP) {
      let text;
      try { text = fs.readFileSync(runtimePath(tmpName), 'utf8'); } catch { continue; }
      if (isConfig) {
        try {
          const obj = JSON.parse(text);
          delete obj.controlSocket;
          delete obj.upstreamKey;
          text = JSON.stringify(obj, null, 2);
        } catch {}
      }
      const hash = sha256(text);
      if (!force && syncedHashes[storeName] === hash) continue;
      await storageWriteText(storeName, text);
      syncedHashes[storeName] = hash;
    }
  } catch (err) {
    logErr('storage sync failed:', safeError(err));
  } finally {
    syncRunning = false;
    if (syncQueued) {
      syncQueued = false;
      setTimeout(() => { syncTempToStorage(false).catch(() => {}); }, 150);
    }
  }
}

function setCloudflareFromObj(obj) {
  cloudflare = {
    certPem: String(obj && obj.certPem || ''),
    tunnelName: String(obj && obj.tunnelName || ''),
    tunnelId: String(obj && obj.tunnelId || ''),
    hostname: String(obj && obj.hostname || ''),
    credentialsJson: String(obj && obj.credentialsJson || ''),
  };
}
function cloudflareEncryptionKey() {
  if (!cloudflareKey) return null;
  return crypto.createHash('sha256').update('cindy-cloudflare-credentials:' + cloudflareKey).digest();
}
function encryptCloudflare(obj) {
  const key = cloudflareEncryptionKey();
  if (!key) return '';
  try {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const data = Buffer.concat([cipher.update(JSON.stringify(obj), 'utf8'), cipher.final()]);
    return JSON.stringify({
      enc: 'aes-256-gcm', v: 1,
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      data: data.toString('base64'),
    });
  } catch (err) {
    logErr('encrypt cloudflare config failed:', safeError(err));
    return '';
  }
}
function decryptCloudflare(text) {
  const key = cloudflareEncryptionKey();
  if (!key) return null;
  try {
    const env = JSON.parse(text);
    if (!env || env.enc !== 'aes-256-gcm') return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(String(env.iv || ''), 'base64'));
    decipher.setAuthTag(Buffer.from(String(env.tag || ''), 'base64'));
    const json = Buffer.concat([decipher.update(Buffer.from(String(env.data || ''), 'base64')), decipher.final()]).toString('utf8');
    const obj = JSON.parse(json);
    return obj && typeof obj === 'object' ? obj : null;
  } catch { return null; }
}
async function saveCloudflareConfig() {
  try {
    const hasCreds = Boolean(cloudflare.certPem || cloudflare.tunnelId || cloudflare.credentialsJson);
    if (!cloudflareKey) {
      if (!hasCreds) await storageDelete('cloudflare.json');
      return;
    }
    const payload = {
      certPem: cloudflare.certPem || '',
      tunnelName: cloudflare.tunnelName || '',
      tunnelId: cloudflare.tunnelId || '',
      hostname: cloudflare.hostname || '',
      credentialsJson: cloudflare.credentialsJson || '',
    };
    const encrypted = encryptCloudflare(payload);
    if (encrypted) await storageWriteText('cloudflare.json', encrypted);
  } catch (err) { logErr('save cloudflare config failed:', safeError(err)); }
}
async function syncCloudflareKeyState() {
  if (!cloudflareKey) return;
  if (encryptedCloudflareRaw) {
    const obj = decryptCloudflare(encryptedCloudflareRaw);
    if (!obj) { logErr('cloudflare credentials could not be decrypted with current host key'); return; }
    setCloudflareFromObj(obj);
    encryptedCloudflareRaw = '';
    await saveCloudflareConfig();
    maybeAutoStartNamedTunnel().catch(() => {});
    return;
  }
  if (cloudflare.certPem || cloudflare.tunnelId || cloudflare.credentialsJson) {
    await saveCloudflareConfig();
    maybeAutoStartNamedTunnel().catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Gateway child process
// ---------------------------------------------------------------------------

function appendGatewayLog(text) {
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    gatewayLogs.push(line.slice(0, 500));
  }
  if (gatewayLogs.length > 160) gatewayLogs = gatewayLogs.slice(-160);
}
function appendTunnelLog(text) {
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    tunnelLogs.push(line.slice(0, 500));
  }
  if (tunnelLogs.length > 160) tunnelLogs = tunnelLogs.slice(-160);
}

function controlRequest(method, urlPath, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? Buffer.from(JSON.stringify(body), 'utf8') : null;
    const headers = {};
    if (payload) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = String(payload.length);
    }
    const req = http.request({ socketPath: controlSocketPath || runtimePath('control.sock'), path: urlPath, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let parsed = null;
        try { parsed = JSON.parse(text); } catch {}
        if ((res.statusCode || 500) >= 400) {
          const err = new Error((parsed && (parsed.message || parsed.error)) || `网关返回 HTTP ${res.statusCode}`);
          err.status = res.statusCode;
          reject(err);
          return;
        }
        if (parsed === null) { reject(new Error('网关返回了无法解析的数据')); return; }
        resolve(parsed);
      });
      res.on('error', reject);
    });
    req.setTimeout(timeoutMs || 30000, () => req.destroy(new Error('网关控制接口超时')));
    req.on('error', (err) => {
      if (err && (err.code === 'ENOENT' || err.code === 'ECONNREFUSED')) {
        reject(new Error('网关未运行或正在启动中'));
      } else reject(err);
    });
    if (payload) req.write(payload);
    req.end();
  });
}

function gatewayRunning() { return Boolean(gatewayChild && gatewayPid); }

async function waitGatewayReady(childRef, timeoutMs) {
  const end = Date.now() + (timeoutMs || 8000);
  while (Date.now() < end) {
    if (gatewayChild !== childRef) {
      throw new Error(`网关进程已退出${gatewayLogs.length ? `：${gatewayLogs.slice(-2).join(' | ')}` : ''}`);
    }
    try {
      const health = await controlRequest('GET', '/health', undefined, 1200);
      if (health && health.ok) {
        gatewayPid = gatewayPid || Number(health.pid) || 0;
        gatewayStartedAt = gatewayStartedAt || Date.now();
        return health;
      }
    } catch {}
    await sleep(150);
  }
  throw new Error('等待网关启动超时，请查看网关日志');
}

async function spawnGatewayChild() {
  if (typeof globalThis.__CINDY_NODE__ !== 'undefined' && globalThis.__CINDY_NODE__ && typeof globalThis.__CINDY_NODE__.spawnEntry === 'function') {
    return await globalThis.__CINDY_NODE__.spawnEntry(GATEWAY_ENTRY, [runtimeDir]);
  }
  if (DEV_DATA_DIR) {
    return spawn(process.execPath, [path.join(__dirname, 'gateway-child.cjs'), runtimeDir], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env } });
  }
  throw new Error('当前 Cindy 版本不支持插件子进程接口，无法启动网关');
}

async function applyUpstreamSecretToChild(value) {
  const secret = String(value || '').trim().slice(0, 500);
  if (!gatewayRunning()) return { ok: true, configured: Boolean(secret), fingerprint: secret ? sha256(secret).slice(0, 16) : '' };
  const res = await controlRequest('POST', '/upstream-secret', { value: secret }, 10000);
  return { ok: true, configured: Boolean(res && res.configured), fingerprint: (res && res.fingerprint) || '' };
}

async function startGateway() {
  if (gatewayChild && gatewayPid) return { ok: true, already: true };
  if (gatewayStarting) {
    const end = Date.now() + 9000;
    while (gatewayStarting && Date.now() < end) await sleep(120);
    if (gatewayRunning()) return { ok: true };
    throw new Error('网关启动失败');
  }
  gatewayStarting = true;
  gatewayExitInfo = null;
  try {
    // Refresh temp config/state from persisted files in case gateway was stopped during edits.
    if (!fs.existsSync(runtimePath('config.json'))) await loadGatewayFilesIntoRuntime();
    const child = await spawnGatewayChild();
    gatewayChild = child;
    gatewayLogs = [];
    gatewayPid = 0;
    gatewayStartedAt = Date.now();
    if (child.stdout && typeof child.stdout.on === 'function') child.stdout.on('data', (buf) => appendGatewayLog(buf.toString('utf8')));
    if (child.stderr && typeof child.stderr.on === 'function') child.stderr.on('data', (buf) => appendGatewayLog(buf.toString('utf8')));
    child.on('exit', (code, signal) => {
      if (gatewayChild === child) {
        gatewayChild = null;
        gatewayPid = 0;
        gatewayStarting = false;
        gatewayExitInfo = { code, signal, at: Date.now(), logs: gatewayLogs.slice(-4) };
        if (!shuttingDown) logErr('gateway child exited:', code, signal);
      }
    });
    child.on('error', (err) => {
      appendGatewayLog(`gateway spawn error: ${safeError(err)}`);
      if (gatewayChild === child) {
        gatewayChild = null; gatewayPid = 0; gatewayStarting = false;
        gatewayExitInfo = { code: -1, signal: null, at: Date.now(), logs: [safeError(err)] };
      }
    });
    await waitGatewayReady(child, 8000);
    try { await applyUpstreamSecretToChild(upstreamSecret); } catch (err) { logErr('apply upstream secret failed:', safeError(err)); }
    gatewayStarting = false;
    logErr('gateway child started on 127.0.0.1:' + Number(loadedGatewayConfig.listenPort || 3426));
    return { ok: true };
  } catch (err) {
    gatewayStarting = false;
    try { if (gatewayChild) gatewayChild.kill(); } catch {}
    throw err;
  }
}

async function stopGatewayChild() {
  const child = gatewayChild;
  if (!child) return;
  await syncTempToStorage(false).catch(() => {});
  await new Promise((resolve) => {
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(); } };
    child.on('exit', finish);
    try { child.kill(); } catch { finish(); }
    setTimeout(() => {
      if (!done && gatewayChild === child) { try { child.kill('SIGKILL'); } catch {} }
      finish();
    }, 3500);
  });
  if (gatewayChild === child) gatewayChild = null;
  gatewayPid = 0;
  if (process.platform !== 'win32') { try { fs.rmSync(runtimePath('control.sock'), { force: true }); } catch {} }
}

async function restartGateway() {
  await stopGatewayChild();
  await sleep(150);
  return startGateway();
}

async function gatewayControl(action, payload) {
  payload = payload && typeof payload === 'object' ? payload : {};
  const map = {
    snapshot: ['GET', '/snapshot'], tools: ['GET', '/tools'], config_get: ['GET', '/config'],
    stats: ['GET', '/stats'], audit: ['GET', `/audit?limit=${Math.min(300, Math.max(1, Number(payload.limit) || 100))}`],
    approve: ['POST', '/approve'], deny: ['POST', '/deny'],
    client_create: ['POST', '/clients/create'], client_rotate: ['POST', '/clients/rotate'],
    client_update: ['POST', '/clients/update'], client_delete: ['POST', '/clients/delete'],
    policy_set: ['POST', '/policy/set'], policy_default: ['POST', '/policy/default'],
    policy_bulk: ['POST', '/policy/bulk'], server_set: ['POST', '/server/set'],
    grant_revoke: ['POST', '/grants/revoke'], pause: ['POST', '/pause'], global_bypass: ['POST', '/bypass'],
    pending_cancel: ['POST', '/pending/cancel'], config_set: ['POST', '/config'],
    oauth_approve: ['POST', '/oauth/approve'], oauth_deny: ['POST', '/oauth/deny'],
  };
  if (action === 'config_set') {
    let prev = null;
    try { prev = await controlRequest('GET', '/config', undefined, 10000); } catch {}
    const res = await controlRequest('POST', '/config', payload, 20000);
    const patch = payload.patch && typeof payload.patch === 'object' ? payload.patch : {};
    if (res && res.config) Object.assign(loadedGatewayConfig, res.config);
    if (patch.upstreamBase !== undefined) loadedGatewayConfig.upstreamBase = String(patch.upstreamBase).trim().replace(/\/+$/, '');
    if (patch.upstreamPath !== undefined) loadedGatewayConfig.upstreamPath = String(patch.upstreamPath).trim();
    const needsRestart = ['listenHost', 'listenPort', 'upstreamBase', 'upstreamPath'].some((k) => patch[k] !== undefined);
    await syncTempToStorage(false).catch(() => {});
    if (needsRestart) {
      if (typeof res === 'object') res.restarted = true;
      await restartGateway();
      // If tunnel is running, restart it so it targets the new gateway address/port.
      if (tunnelChild && (tunnelMode === 'named' || tunnelMode === 'quick')) {
        restartTunnelAfterGatewayRestart().catch((err) => logErr('tunnel restart failed:', safeError(err)));
      }
    }
    return res;
  }
  const entry = map[action];
  if (!entry) throw new Error(`未知操作：${action}`);
  if (!gatewayRunning()) {
    if (!gatewayStarting && action === 'snapshot') {
      // Do not auto-start here; service status/UI offers explicit start.
    }
    throw new Error('网关当前未启动，请先在「概览」或「配置 → 网关服务」启动网关');
  }
  const res = await controlRequest(entry[0], entry[1], entry[0] === 'POST' ? payload : undefined, 30000);
  setTimeout(() => { syncTempToStorage(false).catch(() => {}); }, 50);
  return res;
}

// ---------------------------------------------------------------------------
// Cloudflared binary discovery / install / materialize
// ---------------------------------------------------------------------------

function systemCloudflared() {
  const candidates = ['/opt/homebrew/bin/cloudflared', '/usr/local/bin/cloudflared', path.join(os.homedir(), '.local', 'bin', 'cloudflared'), '/usr/bin/cloudflared'];
  const fromPath = String(process.env.PATH || '').split(path.delimiter);
  for (const dir of fromPath) if (dir) candidates.push(path.join(dir, 'cloudflared'));
  for (const p of candidates) {
    try { fs.accessSync(p, fs.constants.X_OK); return p; } catch {}
  }
  return '';
}
function cfVersionOf(bin) {
  return new Promise((resolve) => {
    execFile(bin, ['--version'], { timeout: 5000 }, (err, stdout, stderr) => {
      if (err) { resolve(''); return; }
      const first = String(stdout || stderr || '').split(/\r?\n/).find((l) => l.trim()) || '';
      resolve(first.trim().slice(0, 120));
    });
  });
}
async function detectCloudflared() {
  if (cloudflaredMeta && cloudflaredMeta.chunks) {
    try {
      const bin = await materializeCloudflaredFromStorage();
      if (bin) {
        cfBinaryPath = bin; cfBinarySource = 'plugin';
        if (!cfVersion) cfVersion = await cfVersionOf(bin);
        return bin;
      }
    } catch (err) { logErr('materialize plugin cloudflared failed:', safeError(err)); }
  }
  if (cfBinaryPath && fs.existsSync(cfBinaryPath)) return cfBinaryPath;
  const sys = systemCloudflared();
  if (sys) {
    cfBinaryPath = sys; cfBinarySource = 'system';
    if (!cfVersion) cfVersion = await cfVersionOf(sys);
    return sys;
  }
  return '';
}
function cloudflaredFileName() {
  return process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
}
async function materializeCloudflaredFromStorage() {
  if (!cloudflaredMeta || !cloudflaredMeta.chunks) return '';
  const targetDir = runtimePath('cloudflared');
  const target = path.join(targetDir, cloudflaredFileName());
  try { if (fs.existsSync(target) && fs.statSync(target).size === Number(cloudflaredMeta.bytes)) return target; } catch {}
  fs.mkdirSync(targetDir, { recursive: true });
  const parts = [];
  for (let i = 0; i < cloudflaredMeta.chunks; i += 1) {
    const b64 = await storageReadText(`cloudflared/chunk_${i}.txt`);
    if (b64 === null) throw new Error('cloudflared 分块数据缺失，请重新安装');
    parts.push(Buffer.from(b64, 'base64'));
  }
  const buf = Buffer.concat(parts);
  if (sha256(buf) !== cloudflaredMeta.sha256) throw new Error('cloudflared 校验失败，请重新安装');
  fs.writeFileSync(target, buf, { mode: 0o755 });
  try { fs.chmodSync(target, 0o755); } catch {}
  cfBinaryPath = target; cfBinarySource = 'plugin';
  return target;
}
async function ensureCloudflared() {
  let bin = await detectCloudflared();
  if (bin) return bin;
  if (cloudflaredMeta) {
    bin = await materializeCloudflaredFromStorage();
    if (bin) { cfVersion = await cfVersionOf(bin); return bin; }
  }
  throw new Error('未安装 cloudflared，请先在「隧道」页点击「下载并安装 cloudflared」');
}

// Pinned upstream release with SHA-256 digests from the GitHub release metadata.
const CLOUDFLARED_RELEASE = '2026.12.1';
const CLOUDFLARED_BASE = `https://github.com/cloudflare/cloudflared/releases/download/${CLOUDFLARED_RELEASE}/`;
function cloudflaredDownloadSpec() {
  const platform = process.platform;
  const arch = process.arch;
  if (platform === 'darwin' && arch === 'arm64') return { url: `${CLOUDFLARED_BASE}cloudflared-darwin-arm64.tgz`, archive: true, sha256: '9d632cca1a44988dc173a7de348589e5b0bdb67d37903f0474dfb0d62215aebb' };
  if (platform === 'darwin' && arch === 'x64') return { url: `${CLOUDFLARED_BASE}cloudflared-darwin-amd64.tgz`, archive: true, sha256: '647e4c9fdad530636928e855c40a8d612c54d3901e3082382589a459204d30b4' };
  if (platform === 'linux' && arch === 'x64') return { url: `${CLOUDFLARED_BASE}cloudflared-linux-amd64`, archive: false, sha256: '0b11d07d65a43a66da5f9a883a8defe8aa5da0d69b4cfcf461601cd32cbf7657' };
  if (platform === 'linux' && arch === 'arm64') return { url: `${CLOUDFLARED_BASE}cloudflared-linux-arm64`, archive: false, sha256: 'b577984c074b37547753266775915340caf31b43893d26f62093bec172b89ae9' };
  if (platform === 'win32' && arch === 'x64') return { url: `${CLOUDFLARED_BASE}cloudflared-windows-amd64.exe`, archive: false, sha256: 'a2d069c637a199e208a83fc38247ae7cccd128d90d2335ed74f31224cb83db3b' };
  return null;
}
function fileSha256(filePath) {
  return sha256(fs.readFileSync(filePath));
}
function downloadFile(url, dest, redirectsLeft) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'cindy-mcp-console' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if ((redirectsLeft || 0) <= 0) { reject(new Error('下载重定向次数过多')); return; }
        const nextUrl = new URL(res.headers.location, url).toString();
        downloadFile(nextUrl, dest, (redirectsLeft || 6) - 1).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) { res.resume(); reject(new Error(`下载失败 HTTP ${res.statusCode}`)); return; }
      installTask.total = Number(res.headers['content-length']) || 0;
      const out = fs.createWriteStream(dest, { mode: 0o600 });
      let lastEmit = 0;
      res.on('data', (chunk) => {
        installTask.received += chunk.length;
        const now = Date.now();
        if (now - lastEmit > 1000) { lastEmit = now; }
      });
      res.pipe(out);
      out.on('finish', () => out.close(() => resolve(dest)));
      out.on('error', reject);
      res.on('error', reject);
    });
    req.setTimeout(30000, () => req.destroy(new Error('下载 cloudflared 超时')));
    req.on('error', reject);
  });
}
async function installCloudflaredTask() {
  const tempFiles = [];
  try {
    installTask.state = 'downloading'; installTask.received = 0; installTask.total = 0; installTask.error = ''; installTask.savedChunks = 0; installTask.totalChunks = 0;
    const spec = cloudflaredDownloadSpec();
    if (!spec) throw new Error(`当前平台 ${process.platform}/${process.arch} 暂不支持自动安装，请手动安装 cloudflared 后重试`);
    const dlDir = runtimePath('cf-install');
    fs.mkdirSync(dlDir, { recursive: true });
    const dlPath = path.join(dlDir, spec.archive ? 'cloudflared.tgz' : (process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared'));
    tempFiles.push(dlPath);
    await downloadFile(spec.url, dlPath, 6);
    const archiveDigest = fileSha256(dlPath);
    if (archiveDigest !== spec.sha256) throw new Error('cloudflared 下载文件 SHA-256 与固定发布版本不符，已中止安装');
    let binPath = dlPath;
    if (spec.archive) {
      installTask.state = 'extracting';
      const extractDir = path.join(dlDir, 'extract');
      fs.mkdirSync(extractDir, { recursive: true });
      await new Promise((resolve, reject) => {
        execFile('/usr/bin/tar', ['-xzf', dlPath, '-C', extractDir], { timeout: 60000 }, (err, stdout, stderr) => {
          if (err) reject(new Error(`解压 cloudflared 失败：${String(stderr || err.message || err).slice(0, 200)}`));
          else resolve();
        });
      });
      binPath = path.join(extractDir, 'cloudflared');
      if (!fs.existsSync(binPath)) throw new Error('解压后未找到 cloudflared 可执行文件');
    }
    try { fs.chmodSync(binPath, 0o755); } catch {}
    const buf = fs.readFileSync(binPath);
    if (!buf.length || buf.length > 120 * 1024 * 1024) throw new Error('cloudflared 文件大小异常');
    const digest = sha256(buf);
    const chunkSize = 4 * 1024 * 1024;
    const chunks = Math.ceil(buf.length / chunkSize);
    installTask.state = 'saving'; installTask.totalChunks = chunks; installTask.savedChunks = 0;
    for (let i = 0; i < chunks; i += 1) {
      const part = buf.subarray(i * chunkSize, (i + 1) * chunkSize).toString('base64');
      await storageWriteText(`cloudflared/chunk_${i}.txt`, part);
      installTask.savedChunks = i + 1;
    }
    const meta = { platform: process.platform, arch: process.arch, release: CLOUDFLARED_RELEASE, sourceSha256: spec.sha256, sha256: digest, bytes: buf.length, chunkSize, chunks, installedAt: Date.now() };
    await storageWriteText('cloudflared_meta.json', JSON.stringify(meta));
    // Remove any previous stale chunk files beyond the new count.
    for (let i = chunks; i < chunks + 20; i += 1) {
      const old = await storageReadText(`cloudflared/chunk_${i}.txt`);
      if (old === null) break;
      await storageDelete(`cloudflared/chunk_${i}.txt`);
    }
    for (const f of tempFiles) { try { fs.rmSync(f, { force: true }); } catch {} }
    try { fs.rmSync(dlDir, { recursive: true, force: true }); } catch {}
    cloudflaredMeta = meta;
    cfBinaryPath = '';
    try { cfBinaryPath = await materializeCloudflaredFromStorage(); } catch { cfBinaryPath = ''; }
    cfBinarySource = cfBinaryPath ? 'plugin' : 'none';
    if (cfBinaryPath) cfVersion = await cfVersionOf(cfBinaryPath);
    installTask.state = 'done';
    logErr('cloudflared installed to plugin data:', buf.length, 'bytes');
  } catch (err) {
    installTask.state = 'error';
    installTask.error = safeError(err, 240);
    logErr('cloudflared install failed:', installTask.error);
  }
}

// ---------------------------------------------------------------------------
// Cloudflare tunnel process management
// ---------------------------------------------------------------------------

function cfEnv(extra) {
  return { ...process.env, NO_AUTOUPDATE: '1', ...(extra || {}) };
}
function runCf(args, opts) {
  opts = opts || {};
  return new Promise((resolve, reject) => {
    execFile(opts.bin || cfBinaryPath, args, { timeout: opts.timeout || 30000, env: cfEnv(opts.env), maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const e = new Error(String(stderr || stdout || err.message || err).trim().slice(0, 500));
        reject(e);
      } else resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}
function killTunnelProcess() {
  const child = tunnelChild;
  if (!child) return;
  tunnelChild = null;
  tunnelMode = '';
  tunnelQuickUrl = '';
  try { child.kill(); } catch {}
  setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 1500);
}
function spawnTunnelProcess(args, env) {
  const bin = cfBinaryPath;
  const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], env: cfEnv(env) });
  tunnelChild = child;
  tunnelStarting = false;
  tunnelError = '';
  tunnelLogs = [];
  if (child.stdout) child.stdout.on('data', (b) => appendTunnelLog(b.toString('utf8')));
  if (child.stderr) child.stderr.on('data', (b) => appendTunnelLog(b.toString('utf8')));
  child.on('exit', (code, signal) => {
    if (tunnelChild === child) {
      tunnelChild = null;
      tunnelStarting = false;
      if (tunnelMode && !tunnelRestarting && !shuttingDown) {
        tunnelError = `隧道进程已退出（${code !== null ? `code ${code}` : signal || 'unknown'}）`;
        tunnelMode = '';
        tunnelQuickUrl = '';
      }
    }
  });
  child.on('error', (err) => {
    if (tunnelChild === child) {
      tunnelChild = null; tunnelStarting = false;
      tunnelError = `隧道进程启动失败：${safeError(err)}`;
    }
  });
  return child;
}

function currentGatewayPort() {
  return Number(loadedGatewayConfig.listenPort || 3426);
}
async function updateGatewayPublicEndpoint(endpoint) {
  if (!gatewayRunning()) return;
  try {
    const res = await controlRequest('POST', '/config', { patch: { publicEndpoint: endpoint || '' } }, 15000);
    if (res && res.config) loadedGatewayConfig.publicEndpoint = res.config.publicEndpoint || endpoint || '';
    await syncTempToStorage(true).catch(() => {});
  } catch (err) { logErr('update publicEndpoint failed:', safeError(err)); }
}

async function sleepCheckTunnel(child, ms, pattern) {
  const end = Date.now() + (ms || 20000);
  while (Date.now() < end) {
    if (tunnelChild !== child) return null;
    const text = tunnelLogs.join('\n');
    if (pattern) { const m = text.match(pattern); if (m) return m; }
    await sleep(200);
  }
  return null;
}

async function startQuickTunnel() {
  if (!gatewayRunning()) throw new Error('请先启动审批网关，再开启快速隧道');
  await ensureCloudflared();
  killTunnelProcess();
  await sleep(150);
  tunnelLogs = [];
  tunnelError = '';
  tunnelMode = 'quick';
  const child = spawnTunnelProcess(['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${currentGatewayPort()}`], {});
  const m = await sleepCheckTunnel(child, 25000, /https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
  if (!m) {
    if (tunnelChild === child) killTunnelProcess();
    throw new Error(`快速隧道启动失败${tunnelLogs.length ? `：${tunnelLogs.slice(-2).join(' | ')}` : ''}`);
  }
  tunnelQuickUrl = m[0];
  await updateGatewayPublicEndpoint(`${tunnelQuickUrl}/mcp/magpie/hub`);
  return tunnelStatus();
}

function cloudflaredTempDir() {
  const dir = runtimePath('cf');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}
function writeTempCert() {
  if (!cloudflare.certPem) throw new Error('尚未登录 Cloudflare，请先点击「登录 Cloudflare」授权');
  const dir = cloudflaredTempDir();
  const certPath = path.join(dir, 'cert.pem');
  fs.writeFileSync(certPath, cloudflare.certPem, { mode: 0o600 });
  return certPath;
}

async function startLogin() {
  await ensureCloudflared();
  if (loginChild && loginState === 'waiting') return tunnelStatus();
  // cloudflared tunnel login ignores --origincert and always checks/writes $HOME/.cloudflared/cert.pem.
  // Isolate HOME in a private temp directory so we never touch the user's ~/.cloudflared.
  const dir = runtimePath('cf-login');
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  const loginHome = path.join(dir, 'home');
  const loginCloudflared = path.join(loginHome, '.cloudflared');
  fs.mkdirSync(loginCloudflared, { recursive: true, mode: 0o700 });
  const certPath = path.join(loginCloudflared, 'cert.pem');
  loginUrl = ''; loginError = ''; loginState = 'waiting';
  const child = spawn(cfBinaryPath, ['tunnel', 'login'], { stdio: ['ignore', 'pipe', 'pipe'], env: cfEnv({ HOME: loginHome, TUNNEL_ORIGIN_CERT: certPath }) });
  loginChild = child;
  const handle = (buf) => {
    const text = buf.toString('utf8');
    appendTunnelLog(text);
    if (!loginUrl) {
      const m = text.match(/https:\/\/[^\s"'<>]+/);
      if (m) loginUrl = m[0];
    }
  };
  if (child.stdout) child.stdout.on('data', handle);
  if (child.stderr) child.stderr.on('data', handle);
  child.on('exit', async (code) => {
    if (loginChild === child) loginChild = null;
    if (loginState !== 'waiting') return;
    if (code === 0 && fs.existsSync(certPath)) {
      try {
        cloudflare.certPem = fs.readFileSync(certPath, 'utf8');
        await saveCloudflareConfig();
        loginState = 'done'; loginUrl = ''; loginError = '';
      } catch (err) { loginState = 'error'; loginError = safeError(err); }
    } else {
      loginState = 'error';
      const detail = tunnelLogs.slice(-2).join(' | ');
      loginError = `Cloudflare 登录未完成（退出码 ${code}）${detail ? `：${detail}` : ''}`;
    }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  });
  child.on('error', (err) => {
    loginState = 'error'; loginError = safeError(err); loginChild = null;
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  });
  await sleep(600);
  return tunnelStatus();
}

function cancelLogin() {
  if (loginChild) {
    loginState = 'cancelled';
    try { loginChild.kill(); } catch {}
    loginChild = null;
  }
  try { fs.rmSync(runtimePath('cf-login'), { recursive: true, force: true }); } catch {}
  loginUrl = '';
  loginState = 'idle';
}

function validateTunnelName(name) {
  return /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,40}$/.test(name);
}
function validateHostname(host) {
  return /^(?!-)[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+$/.test(host) && host.length <= 253;
}

async function listCfTunnels(certPath) {
  const { stdout } = await runCf(['tunnel', '--origincert', certPath, 'list', '--output', 'json'], { timeout: 30000, env: { TUNNEL_ORIGIN_CERT: certPath } });
  const text = String(stdout || '').trim();
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start < 0 || end < start) throw new Error('无法解析 cloudflared tunnel list 输出');
  const arr = JSON.parse(text.slice(start, end + 1));
  return Array.isArray(arr) ? arr : [];
}
async function cfTunnelCredentialsFromToken(certPath, name) {
  const { stdout } = await runCf(['tunnel', '--origincert', certPath, 'token', name], { timeout: 20000, env: { TUNNEL_ORIGIN_CERT: certPath } });
  const token = String(stdout || '').split(/\s+/).filter(Boolean).pop() || '';
  let obj = {};
  try { obj = JSON.parse(Buffer.from(token, 'base64').toString('utf8')); } catch { throw new Error('无法解析现有隧道的令牌'); }
  const AccountTag = obj.a || obj.accountTag || '';
  const TunnelSecret = obj.s || obj.tunnelSecret || '';
  const TunnelID = obj.t || obj.tunnelId || '';
  if (!AccountTag || !TunnelSecret || !TunnelID) throw new Error('现有隧道的令牌缺少必要字段');
  return { AccountTag, TunnelSecret, TunnelID };
}

async function setupNamedTunnel(name, hostname) {
  name = String(name || '').trim();
  hostname = String(hostname || '').trim().toLowerCase();
  if (!validateTunnelName(name)) throw new Error('隧道名称需为 2–41 位字母/数字/连字符/下划线，且以字母或数字开头');
  if (!validateHostname(hostname)) throw new Error('域名格式不正确，例如 mcp.example.com');
  await ensureCloudflared();
  const certPath = writeTempCert();
  const dir = cloudflaredTempDir();
  const credPath = path.join(dir, 'credentials.json');
  stopTunnel();
  try { fs.rmSync(credPath, { force: true }); } catch {}
  try {
    await runCf(['tunnel', '--origincert', certPath, 'create', '--credentials-file', credPath, name], { timeout: 40000, env: { TUNNEL_ORIGIN_CERT: certPath } });
  } catch (err) {
    const msg = safeError(err, 500);
    if (!/already exists/i.test(msg)) throw new Error(`创建命名隧道失败：${msg}`);
    // 同名隧道已存在（常见于之前创建后未删除的残留）：没有活动连接时直接接管复用。
    let tunnels = [];
    try { tunnels = await listCfTunnels(certPath); } catch (listErr) {
      throw new Error(`Cloudflare 账号中已存在同名隧道「${name}」，且无法读取隧道列表：${safeError(listErr, 220)}`);
    }
    const existing = tunnels.find((t) => t && String(t.name || '') === name && (!t.deleted_at || /^0001-01-01/.test(String(t.deleted_at))));
    if (!existing) throw new Error(`Cloudflare 账号中已存在同名隧道「${name}」，请更换隧道名称后重试`);
    if (Array.isArray(existing.connections) && existing.connections.length > 0) {
      throw new Error(`Cloudflare 账号中已存在同名隧道「${name}」且仍有活动连接，请更换名称，或先在 Cloudflare 控制台删除旧隧道`);
    }
    let cred;
    try { cred = await cfTunnelCredentialsFromToken(certPath, name); } catch (tokErr) {
      throw new Error(`Cloudflare 账号中已存在同名隧道「${name}」，但读取其凭据失败：${safeError(tokErr, 200)}`);
    }
    if (existing.id) cred.TunnelID = String(existing.id);
    fs.writeFileSync(credPath, JSON.stringify(cred), { mode: 0o600 });
  }
  if (!fs.existsSync(credPath)) throw new Error('cloudflared create 未生成凭据文件');
  const credContent = fs.readFileSync(credPath, 'utf8');
  let credJson;
  try { credJson = JSON.parse(credContent); } catch { throw new Error('无法解析隧道凭据文件'); }
  const tunnelId = String(credJson.TunnelID || credJson.tunnel_id || '');
  if (!tunnelId) throw new Error('凭据文件缺少 TunnelID');
  let dnsError = '';
  try {
    await runCf(['tunnel', '--origincert', certPath, 'route', 'dns', '-f', name, hostname], { timeout: 40000, env: { TUNNEL_ORIGIN_CERT: certPath } });
  } catch (err) {
    dnsError = safeError(err, 240);
  }
  cloudflare = { ...cloudflare, tunnelName: name, tunnelId, hostname, credentialsJson: credContent };
  await saveCloudflareConfig();
  await updateGatewayPublicEndpoint(`https://${hostname}/mcp/magpie/hub`);
  if (dnsError) throw new Error(`隧道已创建，但 DNS 记录配置失败：${dnsError}`);
  try {
    await startNamedTunnel();
  } catch (err) {
    throw new Error(`隧道已创建并绑定 DNS，但启动失败：${safeError(err, 220)}`);
  }
  return tunnelStatus();
}

async function startNamedTunnel() {
  if (!cloudflare.tunnelName || !cloudflare.tunnelId || !cloudflare.credentialsJson) throw new Error('尚未创建命名隧道');
  if (!gatewayRunning()) throw new Error('请先启动审批网关，再启动命名隧道');
  await ensureCloudflared();
  const certPath = writeTempCert();
  const dir = cloudflaredTempDir();
  const credPath = path.join(dir, 'credentials.json');
  fs.writeFileSync(credPath, cloudflare.credentialsJson, { mode: 0o600 });
  const configPath = path.join(dir, 'config.yml');
  const yaml = [
    `tunnel: ${cloudflare.tunnelId}`,
    `credentials-file: ${credPath}`,
    'ingress:',
    `  - hostname: ${cloudflare.hostname}`,
    `    service: http://127.0.0.1:${currentGatewayPort()}`,
    '  - service: http_status:404',
    '',
  ].join('\n');
  fs.writeFileSync(configPath, yaml, { mode: 0o600 });
  killTunnelProcess();
  await sleep(150);
  tunnelLogs = [];
  tunnelError = '';
  tunnelMode = 'named';
  const child = spawnTunnelProcess(['tunnel', '--config', configPath, '--no-autoupdate', 'run', cloudflare.tunnelId], { TUNNEL_ORIGIN_CERT: certPath });
  const registered = await sleepCheckTunnel(child, 20000, /Registered tunnel connection|Connection [0-9a-f-]+ registered/i);
  if (!registered) {
    if (tunnelChild === child) {
      const logs = tunnelLogs.slice(-2).join(' | ');
      killTunnelProcess();
      throw new Error(`命名隧道启动失败${logs ? `：${logs}` : '（等待连接超时）'}`);
    }
    throw new Error('命名隧道启动失败');
  }
  await updateGatewayPublicEndpoint(`https://${cloudflare.hostname}/mcp/magpie/hub`);
  return tunnelStatus();
}

async function stopTunnel() {
  killTunnelProcess();
  await sleep(200);
  tunnelStarting = false;
  return tunnelStatus();
}
async function restartTunnel() {
  const wasNamed = Boolean(cloudflare.tunnelId && cloudflare.tunnelName);
  const wasQuick = tunnelMode === 'quick' || Boolean(tunnelQuickUrl);
  if (wasNamed) return startNamedTunnel();
  if (wasQuick) return startQuickTunnel();
  throw new Error('当前没有可重启的隧道，请先启动快速隧道或创建命名隧道');
}
async function maybeAutoStartNamedTunnel() {
  if (namedTunnelAutoStartDone) return false;
  if (!cloudflare.tunnelId || !cloudflare.credentialsJson || !gatewayRunning()) return false;
  namedTunnelAutoStartDone = true;
  try {
    await startNamedTunnel();
    return true;
  } catch (err) {
    namedTunnelAutoStartDone = false;
    tunnelError = safeError(err);
    logErr('auto-start tunnel failed:', tunnelError);
    return false;
  }
}

async function restartTunnelAfterGatewayRestart() {
  if (tunnelRestarting) return;
  tunnelRestarting = true;
  try {
    const wasNamed = tunnelMode === 'named';
    const wasQuick = tunnelMode === 'quick';
    killTunnelProcess();
    await sleep(200);
    if (wasNamed) await startNamedTunnel().catch((err) => { tunnelError = safeError(err); });
    else if (wasQuick) await startQuickTunnel().catch((err) => { tunnelError = safeError(err); });
  } finally { tunnelRestarting = false; }
}
async function deleteNamedTunnel(remote) {
  await stopTunnel();
  if (remote && cloudflare.tunnelName) {
    const certPath = writeTempCert();
    await ensureCloudflared();
    await runCf(['tunnel', '--origincert', certPath, 'delete', '-f', cloudflare.tunnelName], { timeout: 30000, env: { TUNNEL_ORIGIN_CERT: certPath } });
  }
  cloudflare = { ...cloudflare, tunnelName: '', tunnelId: '', hostname: '', credentialsJson: '' };
  await saveCloudflareConfig();
  await updateGatewayPublicEndpoint('');
  return tunnelStatus();
}

function tunnelStatus() {
  const sys = cfBinaryPath && cfBinarySource === 'system' ? cfBinaryPath : '';
  const installed = Boolean((cfBinaryPath && fs.existsSync(cfBinaryPath)) || cloudflaredMeta || systemCloudflared());
  return {
    installed,
    source: cfBinarySource === 'none' && cloudflaredMeta ? 'plugin' : cfBinarySource,
    version: cfVersion || '',
    install: { ...installTask },
    running: Boolean(tunnelChild),
    mode: tunnelMode,
    quickUrl: tunnelMode === 'quick' ? tunnelQuickUrl : '',
    configured: Boolean(cloudflare.tunnelName && cloudflare.tunnelId),
    tunnelName: cloudflare.tunnelName || '',
    tunnelId: cloudflare.tunnelId || '',
    hostname: cloudflare.hostname || '',
    loggedIn: Boolean(cloudflare.certPem),
    loginState,
    loginUrl,
    loginError,
    lastError: tunnelError,
    logsTail: tailLines(tunnelLogs, 40),
  };
}

async function tunnelAction(op, payload) {
  payload = payload || {};
  switch (op) {
    case 'install-cloudflared': {
      const existing = await detectCloudflared();
      if (existing) return tunnelStatus();
      if (installTask.state !== 'downloading' && installTask.state !== 'extracting' && installTask.state !== 'saving') {
        installTask.state = 'downloading';
        installCloudflaredTask().catch((err) => { installTask.state = 'error'; installTask.error = safeError(err); });
      }
      return tunnelStatus();
    }
    case 'login-start': return await startLogin();
    case 'login-cancel': cancelLogin(); return tunnelStatus();
    case 'logout': {
      cancelLogin();
      cloudflare.certPem = '';
      await saveCloudflareConfig();
      loginState = 'idle'; loginError = '';
      return tunnelStatus();
    }
    case 'quick-start': return await startQuickTunnel();
    case 'quick-stop':
    case 'stop': return await stopTunnel();
    case 'start': {
      if (cloudflare.tunnelId && cloudflare.tunnelName) return await startNamedTunnel();
      if (tunnelQuickUrl) return await startQuickTunnel();
      throw new Error('尚未配置隧道，请先创建命名隧道或启动快速隧道');
    }
    case 'restart': return await restartTunnel();
    case 'setup-named': return await setupNamedTunnel(payload.name, payload.hostname);
    case 'delete-named': return await deleteNamedTunnel(Boolean(payload.remote));
    default: throw new Error(`未知隧道操作：${op}`);
  }
}

async function envStatus() {
  const gw = {
    running: gatewayRunning() || gatewayStarting,
    starting: gatewayStarting,
    pid: gatewayPid || 0,
    port: currentGatewayPort(),
    host: '127.0.0.1',
    autoStart: loadedGatewayConfig.autoStart !== false,
    startedAt: gatewayStartedAt || null,
    error: gatewayExitInfo && !gatewayRunning() ? `进程已退出（${gatewayExitInfo.code !== null ? gatewayExitInfo.code : gatewayExitInfo.signal}）` : (initError || ''),
    logsTail: tailLines(gatewayLogs, 50),
  };
  return {
    ok: true,
    checkedAt: Date.now(),
    gateway: gw,
    tunnel: tunnelStatus(),
    cloudflared: {
      installed: Boolean(cfBinaryPath || cloudflaredMeta || systemCloudflared()),
      source: cfBinarySource === 'none' && cloudflaredMeta ? 'plugin' : cfBinarySource,
      version: cfVersion || '',
      install: { ...installTask },
    },
    runtime: {
      managedByPlugin: true,
      tempDirCleanedOnExit: true,
      storage: 'Cindy 插件私有数据目录（卸载时自动清除）',
    },
  };
}

async function serviceAction(service, op) {
  service = String(service || 'gateway');
  op = String(op || '');
  if (service === 'tunnel') { await tunnelAction(op, {}); return await envStatus(); }
  if (service !== 'gateway') throw new Error(`未知服务：${service}`);
  if (!['start', 'stop', 'restart'].includes(op)) throw new Error(`未知操作：${op}`);
  if (op === 'start') await startGateway();
  else if (op === 'stop') await stopGatewayChild();
  else await restartGateway();
  return envStatus();
}

// ---------------------------------------------------------------------------
// Init / shutdown
// ---------------------------------------------------------------------------

function cleanupStaleRuntimeDirs() {
  try {
    const base = os.tmpdir();
    for (const name of fs.readdirSync(base)) {
      if (!name.startsWith('cindy-mcp-console-')) continue;
      const dir = path.join(base, name);
      if (runtimeDir && path.resolve(dir) === path.resolve(runtimeDir)) continue;
      let alive = false;
      try {
        const pid = Number(fs.readFileSync(path.join(dir, 'worker.pid'), 'utf8').trim());
        if (Number.isFinite(pid) && pid > 0 && pid !== process.pid) {
          try { process.kill(pid, 0); alive = true; } catch {}
        }
      } catch {}
      if (!alive) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }
    }
  } catch {}
}

const initPromise = (async () => {
  runtimeDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'cindy-mcp-console-'));
  try { fs.chmodSync(runtimeDir, 0o700); } catch {}
  controlSocketPath = process.platform === 'win32'
    ? `\\\\.\\pipe\\cindy-mcp-console-${crypto.randomBytes(8).toString('hex')}`
    : runtimePath('control.sock');
  try { fs.writeFileSync(path.join(runtimeDir, 'worker.pid'), String(process.pid), { mode: 0o600 }); } catch {}
  cleanupStaleRuntimeDirs();
  await loadGatewayFilesIntoRuntime();
  // Detect cloudflared now so UI shows status immediately.
  await detectCloudflared();
  if (cloudflaredMeta && !cfBinaryPath) {
    try { await materializeCloudflaredFromStorage(); cfVersion = await cfVersionOf(cfBinaryPath); }
    catch (err) { logErr('materialize cloudflared failed:', safeError(err)); }
  }
  if (loadedGatewayConfig.autoStart !== false) {
    try { await startGateway(); }
    catch (err) { logErr('auto-start gateway failed:', safeError(err)); }
  }
  // Auto-start named tunnel when it was configured previously (also retried after secret decryption).
  maybeAutoStartNamedTunnel().catch(() => {});
  setInterval(() => { syncTempToStorage(false).catch(() => {}); }, 1200).unref?.();
})().catch((err) => {
  initError = safeError(err);
  logErr('worker init failed:', initError);
});

function forceCleanupSync() {
  try { if (loginChild) loginChild.kill(); } catch {}
  try { if (tunnelChild) tunnelChild.kill(); } catch {}
  try { if (gatewayChild) gatewayChild.kill(); } catch {}
  try { if (runtimeDir) fs.rmSync(runtimeDir, { recursive: true, force: true }); } catch {}
}

async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  try { cancelLogin(); } catch {}
  try { killTunnelProcess(); } catch {}
  try { await stopGatewayChild(); } catch {}
  try { await syncTempToStorage(false); } catch {}
  try { if (runtimeDir) fs.rmSync(runtimeDir, { recursive: true, force: true }); } catch {}
}

function handleTermSignal() {
  shutdown().finally(() => process.exit(0));
  setTimeout(() => { forceCleanupSync(); process.exit(0); }, 900).unref?.();
}
process.on('SIGTERM', handleTermSignal);
process.on('SIGINT', handleTermSignal);
process.on('exit', () => { forceCleanupSync(); });
process.on('uncaughtException', (err) => { logErr('uncaughtException:', safeError(err)); });
process.on('unhandledRejection', (err) => { logErr('unhandledRejection:', safeError(err)); });

// ---------------------------------------------------------------------------
// JSON-RPC stdio loop
// ---------------------------------------------------------------------------

const input = readline.createInterface({ input: process.stdin });
input.on('line', async (line) => {
  let request;
  try { request = JSON.parse(line); } catch { return; }
  if (!request || typeof request !== 'object') return;
  const params = request.params && typeof request.params === 'object' ? request.params : {};
  if (request.method === 'storage/reply') {
    const pending = pendingStorageRequests.get(String(params.id || ''));
    if (pending) {
      clearTimeout(pending.timer);
      pendingStorageRequests.delete(String(params.id || ''));
      pending.resolve(params.value);
    }
    reply({ jsonrpc: '2.0', id: request.id, result: { ok: true } });
    return;
  }
  try {
    await initPromise;
    let result;
    if (request.method === 'gate/call') {
      result = await gatewayControl(String(params.action || ''), params.payload && typeof params.payload === 'object' ? params.payload : {});
    } else if (request.method === 'service/status') {
      result = await envStatus();
    } else if (request.method === 'service/action') {
      result = await serviceAction(params.service, params.op);
    } else if (request.method === 'tunnel/action') {
      await tunnelAction(String(params.op || ''), params);
      result = await envStatus();
    } else if (request.method === 'gateway/apply-secret') {
      const injected = request.cindy && request.cindy.secrets && typeof request.cindy.secrets === 'object' ? request.cindy.secrets : null;
      if (params.clear === true) upstreamSecret = '';
      else if (injected && typeof injected.upstream_key === 'string') upstreamSecret = injected.upstream_key.trim().slice(0, 500);
      if (injected && typeof injected.cloudflare_key === 'string' && injected.cloudflare_key.trim()) {
        cloudflareKey = injected.cloudflare_key.trim().slice(0, 500);
        await syncCloudflareKeyState();
      }
      result = await applyUpstreamSecretToChild(upstreamSecret);
    } else {
      reply({ jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'Method not found' } });
      return;
    }
    reply({ jsonrpc: '2.0', id: request.id, result });
  } catch (err) {
    reply({ jsonrpc: '2.0', id: request.id, error: { code: -32000, message: String((err && err.message) || err) } });
  }
});
input.on('close', () => { shutdown().finally(() => process.exit(0)); });
