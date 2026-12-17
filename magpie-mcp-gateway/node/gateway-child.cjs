'use strict';

// Magpie MCP Hub approval gatekeeper
// - Public-facing MCP Streamable HTTP proxy on 127.0.0.1:3426 (behind cloudflared)
// - Per-client tokens, dynamic tool policies, human approvals with time-boxed leases
// - Local-only control API over a Unix domain socket (used by the Cindy plugin)
// - Runs on Bun or Node 18+; zero external dependencies

const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

const HARD_BLOCKED = new Set(['run_code']);
const GATE_VERSION = '2.0.0';
const CONFIG_DIR = process.argv[2] || process.env.GATE_CONFIG_DIR || path.join(os.tmpdir(), 'cindy-mcp-console-gateway');

function loadConfig() {
  const p = path.join(CONFIG_DIR, 'config.json');
  const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
  return {
    listenHost: raw.listenHost || '127.0.0.1',
    listenPort: Number(raw.listenPort) || 3426,
    upstreamBase: raw.upstreamBase || 'http://127.0.0.1:3425',
    upstreamPath: raw.upstreamPath || '/mcp/magpie/hub',
    // Upstream key is injected at runtime from the host secret vault; never read from disk.
    upstreamKey: '',
    controlSocket: raw.controlSocket || (process.platform === 'win32' ? `\\\\.\\pipe\\cindy-mcp-console-${process.pid}` : path.join(CONFIG_DIR, 'control.sock')),
    waitMs: Number(raw.waitMs) || 60000,
    pendingTtlMs: Number(raw.pendingTtlMs) || 600000,
    onceApprovalTtlMs: Number(raw.onceApprovalTtlMs) || 300000,
    deniedRetryTtlMs: Number(raw.deniedRetryTtlMs) || 120000,
    maxPending: Number(raw.maxPending) || 8,
    toolCatalogCacheMs: Number(raw.toolCatalogCacheMs) || 300000,
    upstreamTimeoutMs: Number(raw.upstreamTimeoutMs) || 240000,
    publicEndpoint: raw.publicEndpoint || '',
    autoStart: raw.autoStart === false ? false : true,
  };
}

const config = loadConfig();

function saveConfig() {
  try {
    fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
    const p = path.join(CONFIG_DIR, 'config.json');
    const tmp = p + '.tmp';
    const persisted = { ...config };
    delete persisted.upstreamKey;
    fs.writeFileSync(tmp, JSON.stringify(persisted, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, p);
    try { fs.chmodSync(p, 0o600); } catch {}
  } catch (err) {
    log('config save failed:', String(err && err.message || err));
  }
}
const STATE_FILE = path.join(CONFIG_DIR, 'state.json');
const AUDIT_FILE = path.join(CONFIG_DIR, 'audit.jsonl');
const UPSTREAM_URL = new URL(config.upstreamBase);
const upstreamTransport = UPSTREAM_URL.protocol === 'https:' ? https : http;
const upstreamDefaultPort = UPSTREAM_URL.protocol === 'https:' ? 443 : 80;

function log(...args) {
  const line = `[${new Date().toISOString()}] ${args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}`;
  try { process.stderr.write(line + '\n'); } catch {}
}

function now() { return Date.now(); }
const oauthRateBuckets = new Map();
function allowOAuthRate(req, bucket, limit, windowMs) {
  const key = `${bucket}:${sourceIp(req)}`;
  const t = now();
  const cutoff = t - windowMs;
  let list = oauthRateBuckets.get(key);
  if (!list) { list = []; oauthRateBuckets.set(key, list); }
  while (list.length && list[0] <= cutoff) list.shift();
  if (list.length >= limit) return false;
  list.push(t);
  if (oauthRateBuckets.size > 500) {
    for (const [k, arr] of oauthRateBuckets.entries()) {
      while (arr.length && arr[0] <= cutoff) arr.shift();
      if (!arr.length) oauthRateBuckets.delete(k);
    }
  }
  return true;
}
function randomId(prefix, bytes = 8) {
  return `${prefix}_${crypto.randomBytes(bytes).toString('hex')}`;
}
function sha256(text) {
  return crypto.createHash('sha256').update(String(text)).digest('hex');
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function truncate(text, max) {
  const s = String(text == null ? '' : text);
  if (s.length <= max) return s;
  return s.slice(0, Math.max(0, max - 1)) + '…';
}
function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}';
}
function defaultRule(mode) {
  return { mode, allowLease: true, allowPermanent: true };
}
function normalizeRuleSpec(r) {
  const mode = ['auto', 'ask', 'block'].includes(r && r.mode) ? r.mode : 'ask';
  const out = { mode };
  if (mode === 'ask') {
    out.allowLease = r && r.allowLease === false ? false : true;
    out.allowPermanent = r && r.allowPermanent === false ? false : true;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Persistent state
// ---------------------------------------------------------------------------

function emptyState() {
  return {
    version: 1,
    paused: false,
    globalBypassUntil: 0,
    defaultMode: 'ask',
    policy: {},
    serverModes: {},
    clients: {},
    grants: [],
    pending: [],
    onceApprovals: [],
    deniedFingerprints: [],
    oauthClients: {},
    oauthGrants: [],
    oauthAccessTokens: [],
    oauthRefreshTokens: [],
    history: [],
    stats: { total: 0, allowed: 0, denied: 0, blocked: 0, autoAllowed: 0, pendingCreated: 0, expired: 0 },
  };
}

function loadState() {
  try {
    const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    const st = { ...emptyState(), ...raw };
    st.policy = raw.policy && typeof raw.policy === 'object' ? raw.policy : {};
    st.serverModes = raw.serverModes && typeof raw.serverModes === 'object' ? raw.serverModes : {};
    st.globalBypassUntil = Number(raw.globalBypassUntil) || 0;
    st.clients = raw.clients && typeof raw.clients === 'object' ? raw.clients : {};
    st.grants = Array.isArray(raw.grants) ? raw.grants : [];
    // Waiters are process-local; pending requests do not survive a restart.
    st.pending = [];
    st.onceApprovals = Array.isArray(raw.onceApprovals) ? raw.onceApprovals : [];
    st.deniedFingerprints = Array.isArray(raw.deniedFingerprints) ? raw.deniedFingerprints : [];
    st.oauthClients = raw.oauthClients && typeof raw.oauthClients === 'object' ? raw.oauthClients : {};
    st.oauthGrants = Array.isArray(raw.oauthGrants) ? raw.oauthGrants : [];
    st.oauthAccessTokens = Array.isArray(raw.oauthAccessTokens) ? raw.oauthAccessTokens : [];
    st.oauthRefreshTokens = Array.isArray(raw.oauthRefreshTokens) ? raw.oauthRefreshTokens : [];
    st.history = Array.isArray(raw.history) ? raw.history.slice(-500) : [];
    st.stats = { ...emptyState().stats, ...(raw.stats || {}) };
    return st;
  } catch (err) {
    if (err && err.code === 'ENOENT') return emptyState();
    log('state load failed, starting fresh:', String(err && err.message || err));
    return emptyState();
  }
}

const state = loadState();

function saveState() {
  try {
    fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
    const serial = {
      ...state,
      pending: state.pending.map((p) => ({
        id: p.id, clientId: p.clientId, clientName: p.clientName, tool: p.tool,
        argsText: p.argsText, argsHash: p.argsHash, createdAt: p.createdAt, expiresAt: p.expiresAt,
        status: p.status, decision: p.decision || null, toolDescription: p.toolDescription || '',
      })),
    };
    const tmp = STATE_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(serial, null, 1), { mode: 0o600 });
    fs.renameSync(tmp, STATE_FILE);
    try { fs.chmodSync(STATE_FILE, 0o600); } catch {}
  } catch (err) {
    log('state save failed:', String(err && err.message || err));
  }
}

function appendAuditFile(entry) {
  try {
    fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
    fs.appendFileSync(AUDIT_FILE, JSON.stringify(entry) + '\n', { mode: 0o600 });
  } catch (err) {
    log('audit append failed:', String(err && err.message || err));
  }
}

function addHistory(entry) {
  const item = {
    id: randomId('log', 6),
    ts: now(),
    clientId: entry.clientId || '',
    clientName: entry.clientName || '',
    tool: entry.tool || '',
    argsHash: entry.argsHash || '',
    argsSummary: truncate(entry.argsSummary || '', 600),
    decision: entry.decision || '',
    status: entry.status || '',
    durationMs: Math.max(0, Number(entry.durationMs) || 0),
    sourceIp: entry.sourceIp || '',
    error: entry.error ? truncate(entry.error, 240) : '',
  };
  state.history.push(item);
  if (state.history.length > 500) state.history.splice(0, state.history.length - 500);
  appendAuditFile(item);
  saveState();
}

// ---------------------------------------------------------------------------
// Policy helpers
// ---------------------------------------------------------------------------

function serverOfTool(tool) {
  const name = String(tool || '');
  return name.includes('__') ? name.split('__')[0] : 'magpie';
}
function globalBypassActive(t) {
  return Boolean(state.globalBypassUntil && (t || now()) < state.globalBypassUntil);
}

function getEffectiveRule(tool) {
  const server = serverOfTool(tool);
  if (HARD_BLOCKED.has(tool)) {
    return { mode: 'block', allowLease: false, allowPermanent: false, hardBlocked: true, bypassed: false, server };
  }
  if (globalBypassActive()) {
    return { mode: 'auto', allowLease: false, allowPermanent: false, hardBlocked: false, bypassed: true, server };
  }
  const serverMode = state.serverModes[server];
  const override = state.policy[tool] || (['auto', 'ask', 'block'].includes(serverMode) ? { mode: serverMode } : null);
  const base = defaultRule(state.defaultMode);
  const rule = { ...base, ...(override || {}), hardBlocked: false, server }; 
  if (!['auto', 'ask', 'block'].includes(rule.mode)) rule.mode = 'ask';
  if (rule.mode !== 'ask') {
    rule.allowLease = false;
    rule.allowPermanent = false;
  }
  return rule;
}

function cleanupState() {
  const t = now();
  const before = {
    grants: state.grants.length,
    once: state.onceApprovals.length,
    denied: state.deniedFingerprints.length,
    pending: state.pending.length,
    bypass: state.globalBypassUntil || 0,
  };
  state.grants = state.grants.filter((g) => g.kind === 'permanent' || !g.expiresAt || g.expiresAt > t);
  state.onceApprovals = state.onceApprovals.filter((a) => !a.consumed && a.expiresAt > t);
  state.deniedFingerprints = state.deniedFingerprints.filter((d) => d.until > t).slice(-100);
  // Expired pending requests with no waiters are dropped.
  const keep = [];
  for (const p of state.pending) {
    if (p.status === 'pending' && t >= p.expiresAt && !(p.waiters > 0)) {
      state.stats.expired += 1;
      addHistory({
        clientId: p.clientId, clientName: p.clientName, tool: p.tool, argsHash: p.argsHash,
        argsSummary: p.argsText, decision: 'expired', status: 'expired', durationMs: t - p.createdAt,
      });
      continue;
    }
    keep.push(p);
  }
  state.pending = keep;
  const oauthBefore = [state.oauthGrants.length, state.oauthAccessTokens.length, state.oauthRefreshTokens.length];
  for (const g of state.oauthGrants) {
    if (g.status === 'pending' && t >= g.expiresAt) g.status = 'expired';
  }
  state.oauthGrants = state.oauthGrants.filter((g) => {
    if (g.status === 'pending') return true;
    const cutoff = g.decidedAt || g.createdAt || 0;
    return t - cutoff < 24 * 3600 * 1000;
  }).slice(-100);
  state.oauthAccessTokens = state.oauthAccessTokens.filter((a) => !a.revoked && a.expiresAt > t).slice(-300);
  state.oauthRefreshTokens = state.oauthRefreshTokens.filter((r) => !r.revoked && r.expiresAt > t).slice(-200);
  // Remove stale dynamic client registrations that were never approved/linked.
  const oauthClientsBefore = Object.keys(state.oauthClients).length;
  for (const [clientId, client] of Object.entries(state.oauthClients)) {
    if (t - (Number(client.createdAt) || 0) < 7 * 24 * 3600 * 1000) continue;
    const inUse = state.oauthGrants.some((g) => g.oauthClientId === clientId) ||
      Object.values(state.clients).some((c) => c.oauthClientId === clientId) ||
      state.oauthAccessTokens.some((a) => a.oauthClientId === clientId) ||
      state.oauthRefreshTokens.some((r) => r.oauthClientId === clientId);
    if (!inUse) delete state.oauthClients[clientId];
  }
  if (state.globalBypassUntil && t >= state.globalBypassUntil) state.globalBypassUntil = 0;
  const changed = before.grants !== state.grants.length || before.once !== state.onceApprovals.length ||
    before.denied !== state.deniedFingerprints.length || before.pending !== state.pending.length ||
    before.bypass !== (state.globalBypassUntil || 0) ||
    oauthBefore[0] !== state.oauthGrants.length || oauthBefore[1] !== state.oauthAccessTokens.length ||
    oauthBefore[2] !== state.oauthRefreshTokens.length || oauthClientsBefore !== Object.keys(state.oauthClients).length;
  if (changed) saveState();
}

function findActiveGrant(clientId, tool) {
  const t = now();
  return state.grants.find((g) => g.clientId === clientId && g.tool === tool &&
    (g.kind === 'permanent' || (g.expiresAt && g.expiresAt > t))) || null;
}

function consumeOnceApproval(clientId, tool, argsHash) {
  const t = now();
  const idx = state.onceApprovals.findIndex((a) => !a.consumed && a.clientId === clientId &&
    a.tool === tool && a.argsHash === argsHash && a.expiresAt > t);
  if (idx < 0) return null;
  const rec = state.onceApprovals[idx];
  rec.consumed = true;
  rec.consumedAt = t;
  return rec;
}

function deniedFingerprintKey(clientId, tool, argsHash) {
  return `${clientId}|${tool}|${argsHash}`;
}

// ---------------------------------------------------------------------------
// Upstream HTTP helpers
// ---------------------------------------------------------------------------

function upstreamRequest({ method = 'POST', rpcBody, upstreamSid, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const headers = {
      'Accept': 'application/json, text/event-stream',
    };
    if (config.upstreamKey) headers['Authorization'] = `Bearer ${config.upstreamKey}`;
    let payload = null;
    if (rpcBody !== undefined) {
      payload = Buffer.from(JSON.stringify(rpcBody), 'utf8');
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = String(payload.length);
    } else if (method !== 'GET' && method !== 'DELETE') {
      headers['Content-Length'] = '0';
    }
    if (upstreamSid) headers['Mcp-Session-Id'] = upstreamSid;
    const timeout = timeoutMs || 30000;
    const req = upstreamTransport.request({
      hostname: UPSTREAM_URL.hostname,
      port: Number(UPSTREAM_URL.port) || upstreamDefaultPort,
      path: config.upstreamPath,
      method,
      headers,
    }, (res) => {
      const chunks = [];
      let bytes = 0;
      res.on('data', (chunk) => {
        bytes += chunk.length;
        if (bytes <= 16 * 1024 * 1024) chunks.push(chunk);
      });
      res.on('end', () => {
        resolve({
          status: res.statusCode || 500,
          headers: res.headers,
          bodyText: Buffer.concat(chunks).toString('utf8'),
        });
      });
      res.on('error', reject);
    });
    req.setTimeout(timeout, () => {
      req.destroy(new Error(`upstream timeout after ${timeout}ms`));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function parseRpcMessage(bodyText, contentType, wantedId) {
  const ct = String(contentType || '').toLowerCase();
  const wanted = wantedId === undefined ? undefined : String(wantedId);
  if (ct.includes('text/event-stream')) {
    const blocks = String(bodyText || '').split(/\r?\n\r?\n/);
    let fallback = null;
    for (const block of blocks) {
      const dataLines = [];
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
      }
      if (!dataLines.length) continue;
      const raw = dataLines.join('\n').trim();
      if (!raw || raw === '[DONE]') continue;
      let parsed;
      try { parsed = JSON.parse(raw); } catch { continue; }
      const items = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        if (wanted === undefined) return item;
        if (item.id !== undefined && String(item.id) === wanted) return item;
        if (item.result !== undefined || item.error !== undefined) fallback = item;
      }
    }
    return fallback;
  }
  let parsed;
  try { parsed = JSON.parse(String(bodyText || '')); } catch { return null; }
  const items = Array.isArray(parsed) ? parsed : [parsed];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    if (wanted === undefined) return item;
    if (item.id !== undefined && String(item.id) === wanted) return item;
  }
  return null;
}

let upstreamCounter = 0;
function nextUpstreamId() {
  upstreamCounter += 1;
  return `gate_u_${upstreamCounter}`;
}

async function upstreamRpc(upstreamSid, method, params, timeoutMs) {
  const upId = nextUpstreamId();
  const rpcBody = { jsonrpc: '2.0', id: upId, method };
  if (params !== undefined) rpcBody.params = params;
  const res = await upstreamRequest({ method: 'POST', rpcBody, upstreamSid, timeoutMs });
  if (res.status === 401 || res.status === 403) {
    throw new Error(`upstream rejected internal key (${res.status})`);
  }
  if (res.status === 404) {
    const err = new Error('upstream session not found');
    err.upstreamSessionGone = true;
    throw err;
  }
  const msg = parseRpcMessage(res.bodyText, res.headers['content-type'], upId);
  if (!msg) {
    const err = new Error(`upstream returned no JSON-RPC response (HTTP ${res.status})`);
    err.status = res.status;
    throw err;
  }
  return { res, msg, upId };
}

async function upstreamNotify(upstreamSid, method, params) {
  const rpcBody = { jsonrpc: '2.0', method };
  if (params !== undefined) rpcBody.params = params;
  const res = await upstreamRequest({ method: 'POST', rpcBody, upstreamSid, timeoutMs: 20000 });
  return res.status;
}

let internalUpstream = null; // { sid, createdAt }
async function ensureInternalUpstream() {
  if (internalUpstream && internalUpstream.sid) return internalUpstream.sid;
  const rpcBody = {
    jsonrpc: '2.0', id: nextUpstreamId(), method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'mcp-approval-gate', version: GATE_VERSION } },
  };
  const res = await upstreamRequest({ method: 'POST', rpcBody, timeoutMs: 20000 });
  const sid = res.headers['mcp-session-id'];
  if (!sid) throw new Error(`upstream initialize failed (HTTP ${res.status})`);
  internalUpstream = { sid, createdAt: now() };
  await upstreamNotify(sid, 'notifications/initialized', {}).catch(() => {});
  return sid;
}

let catalogCache = { fetchedAt: 0, tools: [] };
async function getToolCatalog(force) {
  const t = now();
  if (!force && catalogCache.tools.length && t - catalogCache.fetchedAt < config.toolCatalogCacheMs) {
    return catalogCache.tools;
  }
  try {
    const sid = await ensureInternalUpstream();
    const all = [];
    let cursor = undefined;
    for (let page = 0; page < 20; page += 1) {
      const params = cursor ? { cursor } : {};
      const { msg } = await upstreamRpc(sid, 'tools/list', params, 30000);
      const result = (msg && msg.result) || {};
      const tools = Array.isArray(result.tools) ? result.tools : [];
      for (const tool of tools) {
        const name = String(tool.name || '');
        if (!name) continue;
        const server = name.includes('__') ? name.split('__')[0] : 'magpie';
        all.push({
          name,
          server,
          description: truncate(String(tool.description || '').replace(/^\[magpie-mcp-hub\]\s*/, '').replace(/\s+/g, ' '), 160),
        });
      }
      if (!result.nextCursor) break;
      cursor = result.nextCursor;
    }
    all.sort((a, b) => a.name.localeCompare(b.name));
    catalogCache = { fetchedAt: now(), tools: all };
    return all;
  } catch (err) {
    log('catalog fetch failed:', String(err && err.message || err));
    if (catalogCache.tools.length) return catalogCache.tools;
    throw err;
  }
}

// ---------------------------------------------------------------------------
// MCP sessions (downstream)
// ---------------------------------------------------------------------------

const sessions = new Map(); // sid -> { clientId, upstreamSid, createdAt, clientInfo }

function getClientByToken(token) {
  if (!token) return null;
  const hash = sha256(token);
  for (const client of Object.values(state.clients)) {
    if (client.tokenHash && client.tokenHash === hash) return client;
  }
  const t = now();
  const rec = state.oauthAccessTokens.find((a) => !a.revoked && a.tokenHash === hash && a.expiresAt > t);
  if (rec) {
    const client = state.clients[rec.gatewayClientId];
    if (client && client.enabled !== false) return client;
  }
  return null;
}

function extractToken(req) {
  const auth = String(req.headers['authorization'] || '');
  if (auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim();
  const apiKey = req.headers['x-api-key'];
  if (typeof apiKey === 'string' && apiKey.trim()) return apiKey.trim();
  return '';
}

function sourceIp(req) {
  const cf = req.headers['cf-connecting-ip'];
  if (typeof cf === 'string' && cf.trim()) return cf.trim().slice(0, 64);
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) return xff.split(',')[0].trim().slice(0, 64);
  return String(req.socket.remoteAddress || '').slice(0, 64);
}

function touchClient(client, req, clientInfo) {
  const t = now();
  client.lastSeenAt = t;
  client.lastIp = sourceIp(req);
  if (clientInfo && typeof clientInfo === 'object') {
    client.lastClientInfo = {
      name: truncate(String(clientInfo.name || ''), 80),
      version: truncate(String(clientInfo.version || ''), 40),
    };
  }
  client.callCount = (Number(client.callCount) || 0) + 1;
}

// ---------------------------------------------------------------------------
// Public MCP proxy
// ---------------------------------------------------------------------------

function corsHeaders(req) {
  const origin = req.headers.origin;
  return {
    'Access-Control-Allow-Origin': origin ? String(origin) : '*',
    'Vary': 'Origin',
    'Access-Control-Allow-Methods': 'POST, GET, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept, Mcp-Session-Id, x-api-key, mcp-protocol-version',
    'Access-Control-Expose-Headers': 'Mcp-Session-Id',
    'Access-Control-Max-Age': '600',
  };
}

function sendJson(res, status, obj, extraHeaders) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(body.length),
    ...(extraHeaders || {}),
  });
  res.end(body);
}

function sendRpcError(res, id, code, message, extraHeaders) {
  sendJson(res, 200, { jsonrpc: '2.0', id: id === undefined ? null : id, error: { code, message } }, extraHeaders);
}

function toolErrorResponse(id, text) {
  return {
    jsonrpc: '2.0',
    id,
    result: { content: [{ type: 'text', text: String(text) }], isError: true },
  };
}

function readRequestBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    req.on('data', (chunk) => {
      bytes += chunk.length;
      if (bytes > maxBytes) {
        const err = new Error('request body too large');
        err.tooLarge = true;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function getExecutionBlock(client, toolName) {
  const liveClient = client && state.clients ? state.clients[client.id] : null;
  if (!liveClient || liveClient.enabled === false) {
    return { decision: 'blocked', status: 'blocked', text: '该客户端已被暂停或删除，无法执行调用。' };
  }
  if (state.paused) {
    return { decision: 'paused', status: 'paused', text: '审批网关已被管理员暂停，所有外部调用暂不受理。' };
  }
  if (HARD_BLOCKED.has(toolName)) {
    return { decision: 'blocked', status: 'blocked', text: `工具 ${toolName} 已被审批网关永久禁止（会绕过逐工具审批）。` };
  }
  const rule = getEffectiveRule(toolName);
  if (rule.mode === 'block') {
    return { decision: 'blocked', status: 'blocked', text: `工具 ${toolName} 已被审批策略禁止。` };
  }
  return null;
}

async function executeToolAndRespond({ client, session, req, res, clientToolArgs, id, decision, pendingMeta, startedAt, ip, argsHash, argsSummary, extraHeaders }) {
  const block = getExecutionBlock(client, clientToolArgs.name);
  if (block) {
    state.stats.total += 1;
    if (block.decision === 'blocked' || block.decision === 'paused') state.stats.blocked += 1;
    else state.stats.denied += 1;
    addHistory({
      clientId: client.id, clientName: client.name, tool: clientToolArgs.name, argsHash,
      argsSummary, decision: block.decision, status: block.status,
      durationMs: now() - startedAt, sourceIp: ip, error: truncate(block.text, 240),
    });
    if (!res.writableEnded) sendJson(res, 200, toolErrorResponse(id, block.text), extraHeaders);
    return;
  }
  let msg;
  let failText = '';
  try {
    const { msg: upstreamMsg } = await upstreamRpc(session.upstreamSid, 'tools/call', {
      name: clientToolArgs.name, arguments: clientToolArgs.arguments,
    }, config.upstreamTimeoutMs);
    msg = { ...upstreamMsg, id };
    if (msg.error) {
      failText = truncate(String(msg.error.message || 'upstream error'), 240);
    } else if (msg.result && msg.result.isError) {
      const txt = Array.isArray(msg.result.content) ? (msg.result.content.find((c) => c.type === 'text') || {}).text : '';
      failText = truncate(String(txt || 'tool error'), 240);
    }
  } catch (err) {
    const message = String(err && err.message || err);
    if (err && err.upstreamSessionGone) {
      const old = sessions.get(sidOfReq(res));
      if (old) sessions.delete(sidOfReq(res));
    }
    msg = { jsonrpc: '2.0', id, error: { code: -32000, message: `上游 Magpie 调用失败: ${message}` } };
    failText = truncate(message, 240);
  }
  const isErr = Boolean(msg.error || (msg.result && msg.result.isError));
  state.stats.total += 1;
  if (!isErr) state.stats.allowed += 1;
  if (decision === 'auto' || decision === 'bypass') state.stats.autoAllowed += 1;
  addHistory({
    clientId: client.id, clientName: client.name, tool: clientToolArgs.name, argsHash,
    argsSummary, decision, status: msg.error ? 'error' : (msg.result && msg.result.isError ? 'tool_error' : 'ok'),
    durationMs: now() - startedAt, sourceIp: ip, error: failText,
  });
  if (!res.writableEnded) sendJson(res, 200, msg, extraHeaders);
}

function sidOfReq(res) {
  return res._gateSid || '';
}

function pendingTimeoutText(p) {
  const remainingMin = Math.max(1, Math.ceil((p.expiresAt - now()) / 60000));
  return `等待人工批准超时（审批编号 ${p.id}）。审批申请仍保留约 ${remainingMin} 分钟：请在 Cindy 审批台批准后，用完全相同的参数重试本次调用。`;
}

function pendingDeniedText(p) {
  const reason = p.decision && p.decision.reason ? `：${p.decision.reason}` : '';
  return `审批已被拒绝${reason}（审批编号 ${p.id}）。`;
}

function pendingApprovedToolText(p) {
  return `审批已通过（${p.id}），但调用尚未执行，请用完全相同的参数重试。`;
}

async function handleToolCall({ client, session, req, res, id, params, ip, extraHeaders }) {
  const startedAt = now();
  const toolName = params && typeof params.name === 'string' ? params.name : '';
  const args = params && params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
    ? params.arguments : {};
  if (!toolName) {
    sendRpcError(res, id, -32602, 'Invalid params: missing tool name', extraHeaders);
    return;
  }
  let argsStable = '';
  try { argsStable = stableStringify(args); } catch { argsStable = JSON.stringify(args || {}); }
  const argsHash = sha256(argsStable);
  const argsSummary = truncate(argsStable, 400);
  const argsText = truncate(JSON.stringify(args, null, 2), 8000);
  const baseAudit = { clientId: client.id, clientName: client.name, tool: toolName, argsHash, argsSummary };

  function finalBlock(decision, text, status) {
    state.stats.total += 1;
    if (decision === 'blocked' || decision === 'paused') state.stats.blocked += 1;
    else state.stats.denied += 1;
    addHistory({ ...baseAudit, decision, status, durationMs: now() - startedAt, sourceIp: ip, error: truncate(text, 240) });
    if (!res.writableEnded) sendJson(res, 200, toolErrorResponse(id, text), extraHeaders);
  }

  if (HARD_BLOCKED.has(toolName)) {
    finalBlock('blocked', `工具 ${toolName} 已被审批网关永久禁止（会绕过逐工具审批）。`, 'blocked');
    return;
  }
  if (state.paused) {
    finalBlock('paused', '审批网关已被管理员暂停，所有外部调用暂不受理。', 'paused');
    return;
  }
  const rule = getEffectiveRule(toolName);
  if (rule.mode === 'block') {
    finalBlock('blocked', `工具 ${toolName} 已被审批策略禁止。`, 'blocked');
    return;
  }

  if (rule.mode === 'auto') {
    await executeToolAndRespond({
      client, session, req, res, clientToolArgs: { name: toolName, arguments: args }, id,
      decision: rule.bypassed ? 'bypass' : 'auto', startedAt, ip, argsHash, argsSummary, extraHeaders,
    });
    return;
  }

  // ask path
  const grant = findActiveGrant(client.id, toolName);
  if (grant) {
    await executeToolAndRespond({
      client, session, req, res, clientToolArgs: { name: toolName, arguments: args }, id,
      decision: grant.kind === 'permanent' ? 'permanent' : 'lease', startedAt, ip, argsHash, argsSummary, extraHeaders,
    });
    return;
  }

  const once = consumeOnceApproval(client.id, toolName, argsHash);
  if (once) {
    saveState();
    await executeToolAndRespond({
      client, session, req, res, clientToolArgs: { name: toolName, arguments: args }, id,
      decision: 'once', startedAt, ip, argsHash, argsSummary, extraHeaders,
    });
    // Mark the original pending record executed if it is still around.
    if (once.pendingId) {
      const idx = state.pending.findIndex((p) => p.id === once.pendingId);
      if (idx >= 0 && state.pending[idx].status !== 'pending') state.pending.splice(idx, 1);
    }
    return;
  }

  const dkey = deniedFingerprintKey(client.id, toolName, argsHash);
  const deniedRec = state.deniedFingerprints.find((d) => d.key === dkey && d.until > now());
  if (deniedRec) {
    finalBlock('denied', `该调用之前已被拒绝${deniedRec.reason ? `：${deniedRec.reason}` : ''}。如确需执行，请稍后重新发起。`, 'denied');
    return;
  }

  // Reuse an existing pending request for the identical call fingerprint.
  let pending = state.pending.find((p) => p.status === 'pending' && p.clientId === client.id &&
    p.tool === toolName && p.argsHash === argsHash && p.expiresAt > now());
  if (!pending) {
    cleanupState();
    const activeCount = state.pending.filter((p) => p.status === 'pending').length;
    if (activeCount >= config.maxPending) {
      finalBlock('pending_full', `待审批队列已满（最多 ${config.maxPending} 个），请先处理已有申请或稍后重试。`, 'pending_full');
      return;
    }
    let toolDescription = '';
    try {
      const cached = catalogCache.tools.find((t) => t.name === toolName);
      if (cached) toolDescription = cached.description;
    } catch {}
    pending = {
      id: randomId('ap', 6),
      clientId: client.id,
      clientName: client.name,
      tool: toolName,
      argsText,
      argsHash,
      createdAt: now(),
      expiresAt: now() + config.pendingTtlMs,
      status: 'pending',
      decision: null,
      toolDescription,
      waiters: 0,
    };
    state.pending.push(pending);
    state.stats.pendingCreated += 1;
    saveState();
    log(`pending ${pending.id} client=${client.name} tool=${toolName}`);
  } else {
    pending.waiters = Number(pending.waiters) || 0;
  }

  const pendingId = pending.id;
  pending.waiters = (Number(pending.waiters) || 0) + 1;
  let resClosed = false;
  const onClose = () => { resClosed = true; };
  res.once('close', onClose);

  const waitDeadline = now() + config.waitMs;
  let outcome = null;
  while (now() < waitDeadline && !resClosed) {
    const p = state.pending.find((x) => x.id === pendingId);
    if (!p) { outcome = { type: 'gone' }; break; }
    const liveClient = state.clients ? state.clients[client.id] : null;
    if (!liveClient || liveClient.enabled === false) {
      outcome = { type: 'blocked', decision: 'blocked', status: 'blocked', text: '该客户端已被暂停或删除，无法执行调用。', p };
      break;
    }
    if (state.paused) {
      outcome = { type: 'blocked', decision: 'paused', status: 'paused', text: '审批网关已被管理员暂停，所有外部调用暂不受理。', p };
      break;
    }
    const currentRule = getEffectiveRule(toolName);
    if (currentRule.mode === 'block') {
      outcome = { type: 'blocked', decision: 'blocked', status: 'blocked', text: `工具 ${toolName} 已被审批策略禁止。`, p };
      break;
    }
    if (globalBypassActive()) { outcome = { type: 'bypass', p }; break; }
    if (p.status === 'approved') { outcome = { type: 'approved', p }; break; }
    if (p.status === 'denied') { outcome = { type: 'denied', p }; break; }
    if (p.status === 'pending' && now() >= p.expiresAt) { outcome = { type: 'expired', p }; break; }
    await sleep(120);
  }
  try { res.removeListener('close', onClose); } catch {}

  const decWaiter = (pid) => {
    const p = state.pending.find((x) => x.id === pid);
    if (p) p.waiters = Math.max(0, (Number(p.waiters) || 1) - 1);
    return p;
  };
  const removePending = (pid) => {
    const idx = state.pending.findIndex((x) => x.id === pid);
    if (idx >= 0) state.pending.splice(idx, 1);
  };

  if (!outcome || outcome.type === 'gone' || resClosed) {
    decWaiter(pendingId);
    saveState();
    if (!res.writableEnded) {
      // The waiting client disconnected or the pending vanished; nothing to answer if closed.
      if (!resClosed) sendJson(res, 200, toolErrorResponse(id, pendingTimeoutText(pending)), extraHeaders);
    }
    return;
  }

  if (outcome.type === 'blocked') {
    decWaiter(pendingId);
    const p = state.pending.find((x) => x.id === pendingId);
    if (!p || (Number(p.waiters) || 0) <= 0) removePending(pendingId);
    saveState();
    if (!resClosed) finalBlock(outcome.decision, outcome.text, outcome.status);
    return;
  }

  if (outcome.type === 'bypass') {
    decWaiter(pendingId);
    removePending(pendingId);
    saveState();
    if (resClosed) return;
    await executeToolAndRespond({
      client, session, req, res, clientToolArgs: { name: toolName, arguments: args }, id,
      decision: 'bypass', startedAt, ip, argsHash, argsSummary, extraHeaders,
    });
    return;
  }

  if (outcome.type === 'approved') {
    const p = outcome.p;
    const decision = p.decision || { kind: 'once' };
    decWaiter(pendingId);
    removePending(pendingId);
    if (decision.kind === 'once') {
      if (resClosed) {
        state.onceApprovals.push({
          id: randomId('once', 6), pendingId, clientId: client.id, tool: toolName, argsHash,
          createdAt: now(), expiresAt: now() + config.onceApprovalTtlMs, consumed: false, approvedBy: decision.by || 'owner',
        });
        saveState();
        return;
      }
      saveState();
      await executeToolAndRespond({
        client, session, req, res, clientToolArgs: { name: toolName, arguments: args }, id,
        decision: 'once', startedAt, ip, argsHash, argsSummary, extraHeaders,
      });
      return;
    }
    // lease or permanent grant was created by the approve endpoint
    saveState();
    if (resClosed) return;
    await executeToolAndRespond({
      client, session, req, res, clientToolArgs: { name: toolName, arguments: args }, id,
      decision: decision.kind === 'permanent' ? 'permanent' : 'lease',
      startedAt, ip, argsHash, argsSummary, extraHeaders,
    });
    return;
  }

  if (outcome.type === 'denied') {
    const p = outcome.p;
    decWaiter(pendingId);
    if ((Number(p.waiters) || 0) <= 0) removePending(pendingId);
    saveState();
    if (!resClosed) sendJson(res, 200, toolErrorResponse(id, pendingDeniedText(p)), extraHeaders);
    return;
  }

  if (outcome.type === 'expired') {
    const p = outcome.p;
    decWaiter(pendingId);
    if ((Number(p.waiters) || 0) <= 0) removePending(pendingId);
    saveState();
    if (!resClosed) sendJson(res, 200, toolErrorResponse(id, '审批申请已过期（超过 10 分钟未处理），请重新发起调用。'), extraHeaders);
    return;
  }

  // Timed out waiting; keep the pending request alive for a retry or later approval.
  const p = decWaiter(pendingId);
  saveState();
  if (!resClosed) {
    if (p && p.status === 'pending') {
      sendJson(res, 200, toolErrorResponse(id, pendingTimeoutText(p)), extraHeaders);
    } else if (p && p.status === 'approved') {
      sendJson(res, 200, toolErrorResponse(id, pendingApprovedToolText(p)), extraHeaders);
    } else if (p && p.status === 'denied') {
      sendJson(res, 200, toolErrorResponse(id, pendingDeniedText(p)), extraHeaders);
    } else {
      sendJson(res, 200, toolErrorResponse(id, pendingTimeoutText(pending)), extraHeaders);
    }
  }
}

async function handleMcpPost(req, res, client, body) {
  const items = Array.isArray(body) ? body : [body];
  // MCP requests are handled one at a time; batches are uncommon but supported.
  if (items.length > 1) {
    const results = [];
    for (const item of items) {
      // Re-dispatch individually is complex with held approvals; process only the first request in a batch.
      results.push(item);
    }
  }
  const msg = items[0];
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    sendJson(res, 400, { jsonrpc: '2.0', id: msg && msg.id !== undefined ? msg.id : null, error: { code: -32600, message: 'Invalid Request' } });
    return;
  }
  const method = msg.method;
  const hasId = msg.id !== undefined;
  const id = msg.id;
  const reqSid = typeof req.headers['mcp-session-id'] === 'string' ? req.headers['mcp-session-id'].trim() : '';

  if (method === 'initialize') {
    touchClient(client, req, msg.params && msg.params.clientInfo);
    const rpcBody = {
      jsonrpc: '2.0', id: nextUpstreamId(), method: 'initialize',
      params: msg.params || {},
    };
    let upstream;
    try {
      upstream = await upstreamRequest({ method: 'POST', rpcBody, timeoutMs: 30000 });
    } catch (err) {
      sendJson(res, 502, { jsonrpc: '2.0', id, error: { code: -32000, message: '上游 Magpie 暂时不可用' } });
      return;
    }
    const upMsg = parseRpcMessage(upstream.bodyText, upstream.headers['content-type'], rpcBody.id);
    const upstreamSid = upstream.headers['mcp-session-id'];
    if (!upMsg || !upstreamSid || upstream.status >= 400) {
      sendJson(res, 502, { jsonrpc: '2.0', id, error: { code: -32000, message: `上游初始化失败 (HTTP ${upstream.status})` } });
      return;
    }
    const sid = `mgs_${crypto.randomBytes(18).toString('base64url')}`;
    sessions.set(sid, {
      clientId: client.id,
      upstreamSid,
      createdAt: now(),
      clientInfo: (msg.params && msg.params.clientInfo) || null,
    });
    saveState();
    const responseMsg = { ...upMsg, id };
    sendJson(res, 200, responseMsg, { 'Mcp-Session-Id': sid });
    return;
  }

  // All non-initialize messages must carry a valid downstream session belonging to this client.
  if (!reqSid) {
    sendJson(res, 400, { jsonrpc: '2.0', id: id === undefined ? null : id, error: { code: -32000, message: 'Missing Mcp-Session-Id; call initialize first' } });
    return;
  }
  const session = sessions.get(reqSid);
  if (!session) {
    sendJson(res, 404, { jsonrpc: '2.0', id: id === undefined ? null : id, error: { code: -32001, message: 'Session not found; please initialize again' } });
    return;
  }
  if (session.clientId !== client.id) {
    sendJson(res, 403, { jsonrpc: '2.0', id: id === undefined ? null : id, error: { code: -32001, message: 'Session does not belong to this client' } });
    return;
  }
  res._gateSid = reqSid;

  if (!hasId) {
    // Notification (e.g. notifications/initialized): forward and acknowledge.
    try {
      if (msg.params === undefined) await upstreamNotify(session.upstreamSid, method);
      else await upstreamNotify(session.upstreamSid, method, msg.params);
    } catch (err) {
      log('upstream notification failed:', method, String(err && err.message || err));
    }
    res.writeHead(202, corsHeaders(req));
    res.end();
    return;
  }

  if (method === 'ping') {
    sendJson(res, 200, { jsonrpc: '2.0', id, result: {} });
    return;
  }

  if (method === 'tools/list') {
    try {
      const { msg: upMsg, res: upRes } = await upstreamRpc(session.upstreamSid, 'tools/list', msg.params || {}, 30000);
      if (upMsg.error) {
        sendJson(res, 200, { jsonrpc: '2.0', id, error: upMsg.error });
        return;
      }
      const result = upMsg.result || {};
      const tools = Array.isArray(result.tools) ? result.tools.filter((t) => t && typeof t.name === 'string' && getEffectiveRule(t.name).mode !== 'block') : [];
      // Refresh catalog cache from unfiltered list when the client requests the first page.
      if (!msg.params || !msg.params.cursor) {
        try {
          const upMsgFull = parseRpcMessage(upRes.bodyText, upRes.headers['content-type'], undefined);
          const allTools = upMsgFull && upMsgFull.result && Array.isArray(upMsgFull.result.tools) ? upMsgFull.result.tools : null;
          if (allTools && allTools.length && !catalogCache.tools.length) {
            catalogCache = {
              fetchedAt: now(),
              tools: allTools.map((t) => {
                const name = String(t.name || '');
                return {
                  name,
                  server: name.includes('__') ? name.split('__')[0] : 'magpie',
                  description: truncate(String(t.description || '').replace(/^\[magpie-mcp-hub\]\s*/, '').replace(/\s+/g, ' '), 160),
                };
              }).filter((t) => t.name).sort((a, b) => a.name.localeCompare(b.name)),
            };
          }
        } catch {}
      }
      sendJson(res, 200, { jsonrpc: '2.0', id, result: { ...result, tools } });
    } catch (err) {
      if (err && err.upstreamSessionGone) sessions.delete(reqSid);
      sendRpcError(res, id, -32000, `上游 Magpie 调用失败: ${String(err && err.message || err)}`);
    }
    return;
  }

  if (method === 'tools/call') {
    await handleToolCall({ client, session, req, res, id, params: msg.params || {}, ip: sourceIp(req), extraHeaders: {} });
    return;
  }

  // Generic pass-through for other JSON-RPC methods.
  try {
    const { msg: upMsg } = await upstreamRpc(session.upstreamSid, method, msg.params, 60000);
    sendJson(res, 200, { ...upMsg, id });
  } catch (err) {
    if (err && err.upstreamSessionGone) sessions.delete(reqSid);
    sendRpcError(res, id, -32000, `上游 Magpie 调用失败: ${String(err && err.message || err)}`);
  }
}

// ---------------------------------------------------------------------------
// OAuth 2.1 authorization server for MCP clients (ChatGPT / Gemini etc.)
// ---------------------------------------------------------------------------

function htmlEscape(v) {
  return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function requestBaseUrl(req) {
  try {
    if (config.publicEndpoint) return new URL(config.publicEndpoint).origin;
  } catch {}
  const host = String(req.headers.host || '127.0.0.1:3426');
  let proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  if (!proto) proto = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(host) ? 'http' : 'https';
  return `${proto}://${host}`;
}
function readOAuthParams(text, contentType) {
  const ct = String(contentType || '').toLowerCase();
  if (ct.includes('application/json')) {
    let obj;
    try { obj = JSON.parse(text || '{}'); } catch { return null; }
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : null;
  }
  const out = {};
  try {
    for (const [k, v] of new URLSearchParams(text || '')) out[k] = v;
  } catch { return null; }
  return out;
}
function validRedirectUri(uri) {
  try {
    const u = new URL(String(uri));
    if (u.hash) return false;
    if (u.username || u.password) return false;
    if (u.protocol === 'https:') return true;
    if (u.protocol === 'http:' && /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(u.hostname)) return true;
    return false;
  } catch { return false; }
}
function oauthClientFromRequest(req, params, requireSecret) {
  let clientId = params && params.client_id ? String(params.client_id) : '';
  let secret = params && params.client_secret ? String(params.client_secret) : '';
  const auth = String(req.headers.authorization || '');
  if (auth.toLowerCase().startsWith('basic ')) {
    try {
      const decoded = Buffer.from(auth.slice(6).trim(), 'base64').toString('utf8');
      const idx = decoded.indexOf(':');
      if (idx >= 0) {
        clientId = decodeURIComponent(decoded.slice(0, idx));
        secret = decodeURIComponent(decoded.slice(idx + 1));
      }
    } catch {}
  }
  if (!clientId) return { error: 'invalid_client', message: 'client_id 缺失' };
  const client = state.oauthClients[clientId];
  if (!client) return { error: 'invalid_client', message: '未知的 OAuth 客户端' };
  if (client.tokenEndpointAuthMethod && client.tokenEndpointAuthMethod !== 'none') {
    if (!secret || !client.clientSecretHash || sha256(secret) !== client.clientSecretHash) {
      return { error: 'invalid_client', message: 'client_secret 不正确' };
    }
  }
  return { client };
}
function oauthRedirectWith(redirectUri, params) {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) u.searchParams.set(k, String(v));
  }
  return u.toString();
}
function oauthPkceOk(verifier, challenge) {
  if (!verifier || !challenge) return false;
  if (verifier.length < 43 || verifier.length > 200) return false;
  if (!/^[A-Za-z0-9\-._~]+$/.test(verifier)) return false;
  return sha256(verifier) && crypto.createHash('sha256').update(verifier).digest('base64url') === challenge;
}
function oauthAuthPage(grant) {
  const title = '授权 MCP 客户端';
  const idJson = JSON.stringify(grant.id);
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<style>
:root{color-scheme:light dark;--bg:#f4f6f9;--card:#fff;--text:#17212b;--muted:#647181;--border:#e3e8ef;--accent:#2563eb;--warn:#b45309;--danger:#dc2626;--ok:#15803d}
@media(prefers-color-scheme:dark){:root{--bg:#0f1216;--card:#171b21;--text:#e8edf3;--muted:#a3afbd;--border:#2a313b;--accent:#6b9bff;--warn:#fbbf24;--danger:#f87171;--ok:#4ade80}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.6 -apple-system,BlinkMacSystemFont,"PingFang SC","Segoe UI",sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:20px}
.card{width:min(560px,100%);background:var(--card);border:1px solid var(--border);border-radius:18px;padding:24px;box-shadow:0 12px 36px rgba(0,0,0,.08)}
.brand{display:flex;align-items:center;gap:10px;margin-bottom:14px}.logo{width:36px;height:36px;border-radius:11px;background:linear-gradient(135deg,var(--accent),#0ea5a4);color:#fff;display:grid;place-items:center;font-weight:700}
h1{font-size:19px;margin:0 0 4px}.sub{color:var(--muted);font-size:13px;margin-bottom:16px}
.row{padding:9px 0;border-top:1px dashed var(--border);font-size:13px}.row b{display:block;font-size:11px;color:var(--muted);font-weight:600;margin-bottom:2px}.mono{font-family:ui-monospace,Menlo,monospace;word-break:break-all;font-size:12px}
.pill{display:inline-flex;align-items:center;gap:6px;padding:5px 10px;border-radius:999px;background:rgba(180,83,9,.12);color:var(--warn);font-size:12.5px;font-weight:650;margin-top:16px}
.note{margin-top:14px;padding:10px 12px;border-radius:12px;background:rgba(37,99,235,.1);color:var(--accent);font-size:12.5px}
.denied{background:rgba(220,38,38,.1);color:var(--danger)}
.spin{display:inline-block;width:12px;height:12px;border:2px solid currentColor;border-top-color:transparent;border-radius:50%;animation:spin 1s linear infinite}@keyframes spin{to{transform:rotate(360deg)}}
</style></head><body><div class="card">
<div class="brand"><div class="logo">MCP</div><div><h1>${title}</h1><div class="sub">Magpie MCP 网关 · OAuth 接入授权</div></div></div>
<div class="row"><b>请求接入的客户端</b>${htmlEscape(grant.clientName || 'OAuth 客户端')}</div>
<div class="row"><b>回调地址</b><span class="mono">${htmlEscape(grant.redirectUri)}</span></div>
<div class="row"><b>权限范围</b><span class="mono">${htmlEscape(grant.scope || 'mcp')}</span></div>
<div id="status" class="pill"><span class="spin"></span>等待在 Cindy 中批准…</div>
<div class="note">请打开 Cindy 的 <b>Magpie MCP 网关</b> → <b>待审批</b>，核对客户端与回调地址后点击「批准接入」或「拒绝」。批准后本页面会自动跳转回客户端。</div>
</div>
<script>
(function(){
  const id = ${idJson};
  let stopped = false;
  async function poll(){
    if (stopped) return;
    try {
      const r = await fetch('/oauth/authorize/status?id=' + encodeURIComponent(id), {cache:'no-store'});
      const d = await r.json();
      if (d && d.redirectUrl && (d.status === 'approved' || d.status === 'denied' || d.status === 'expired')) {
        stopped = true;
        location.replace(d.redirectUrl);
        return;
      }
      if (d && d.status === 'denied') {
        const el = document.getElementById('status'); el.className = 'pill denied'; el.textContent = '授权已被拒绝';
        const note = document.querySelector('.note'); note.className = 'note denied'; note.textContent = '授权已被拒绝，可以关闭本页面并返回客户端重试。';
        stopped = true; return;
      }
    } catch (e) {}
    setTimeout(poll, 1500);
  }
  poll();
})();
</script></body></html>`;
}

async function handleOAuthRegister(req, res) {
  let text;
  try { text = await readRequestBody(req, 256 * 1024); } catch { sendJson(res, 413, { error: 'invalid_client_metadata' }); return; }
  let body;
  try { body = JSON.parse(text || '{}'); } catch { sendJson(res, 400, { error: 'invalid_client_metadata', error_description: 'invalid JSON' }); return; }
  if (!body || typeof body !== 'object' || Array.isArray(body)) { sendJson(res, 400, { error: 'invalid_client_metadata', error_description: 'body must be an object' }); return; }
  const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris.map((u) => String(u)).filter(Boolean) : [];
  if (!uris.length || uris.length > 12 || uris.some((u) => u.length > 1000 || !validRedirectUri(u))) {
    sendJson(res, 400, { error: 'invalid_redirect_uri', error_description: 'redirect_uris must be valid HTTPS URLs (or http://localhost loopback)' });
    return;
  }
  if (Object.keys(state.oauthClients).length >= 200) {
    sendJson(res, 400, { error: 'invalid_client_metadata', error_description: 'too many registered OAuth clients; remove unused clients by restarting/cleaning plugin data' });
    return;
  }
  let method = String(body.token_endpoint_auth_method || 'none');
  if (!['none', 'client_secret_post', 'client_secret_basic'].includes(method)) method = 'none';
  const clientId = `goc_${crypto.randomBytes(16).toString('base64url')}`;
  const clientSecret = method === 'none' ? '' : `gocs_${crypto.randomBytes(24).toString('base64url')}`;
  const clientName = truncate(String(body.client_name || 'OAuth 客户端').replace(/\s+/g, ' ').trim(), 80) || 'OAuth 客户端';
  state.oauthClients[clientId] = {
    id: clientId,
    clientName,
    redirectUris: uris,
    tokenEndpointAuthMethod: method,
    clientSecretHash: clientSecret ? sha256(clientSecret) : '',
    grantTypes: ['authorization_code', 'refresh_token'],
    responseTypes: ['code'],
    createdAt: now(),
  };
  saveState();
  const payload = {
    client_id: clientId,
    client_id_issued_at: Math.floor(now() / 1000),
    client_name: clientName,
    redirect_uris: uris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: method,
  };
  if (clientSecret) {
    payload.client_secret = clientSecret;
    payload.client_secret_expires_at = 0;
  }
  sendJson(res, 201, payload, { 'Cache-Control': 'no-store' });
}

function handleOAuthAuthorizeGet(req, res, url) {
  const p = url.searchParams;
  const responseType = String(p.get('response_type') || '');
  const clientId = String(p.get('client_id') || '');
  const redirectUri = String(p.get('redirect_uri') || '');
  const stateParam = p.get('state') || '';
  const scope = truncate(String(p.get('scope') || 'mcp').trim() || 'mcp', 120);
  const codeChallenge = String(p.get('code_challenge') || '');
  const codeChallengeMethod = String(p.get('code_challenge_method') || '');
  const client = state.oauthClients[clientId];
  function fail(msg) {
    const body = `<!doctype html><html><head><meta charset="utf-8"><title>授权请求无效</title><style>body{font:15px/1.6 -apple-system,sans-serif;padding:32px;max-width:640px;margin:auto;color:#17212b}</style></head><body><h1>授权请求无效</h1><p>${htmlEscape(msg)}</p><p>请返回客户端重新发起 OAuth 授权。</p></body></html>`;
    res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(body);
  }
  if (!client) return fail('未知的 client_id');
  if (!client.redirectUris.includes(redirectUri)) return fail('redirect_uri 未在客户端注册');
  if (responseType !== 'code') return fail('response_type 必须为 code');
  if (!codeChallenge || codeChallengeMethod !== 'S256') return fail('必须使用 PKCE（code_challenge_method=S256）');
  const t = now();
  const grant = {
    id: randomId('oap', 8),
    oauthClientId: clientId,
    clientName: client.clientName || 'OAuth 客户端',
    redirectUri,
    scope,
    stateParam: String(stateParam || ''),
    codeChallenge: String(codeChallenge),
    codeChallengeMethod: 'S256',
    createdAt: t,
    expiresAt: t + 10 * 60000,
    status: 'pending',
    gatewayClientId: '',
    code: '',
    codeExpiresAt: 0,
    codeUsed: false,
  };
  state.oauthGrants.push(grant);
  saveState();
  const html = oauthAuthPage(grant);
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(html);
}

function handleOAuthStatusGet(req, res, url) {
  const id = String(url.searchParams.get('id') || '');
  const grant = state.oauthGrants.find((g) => g.id === id);
  if (!grant) { sendJson(res, 404, { status: 'unknown' }, { 'Cache-Control': 'no-store' }); return; }
  const t = now();
  if (grant.status === 'pending' && t >= grant.expiresAt) grant.status = 'expired';
  if (grant.status === 'approved') {
    if (!grant.code || grant.codeExpiresAt <= t) {
      sendJson(res, 200, { status: 'expired' }, { 'Cache-Control': 'no-store' });
      return;
    }
    sendJson(res, 200, { status: 'approved', redirectUrl: oauthRedirectWith(grant.redirectUri, { code: grant.code, state: grant.stateParam || undefined }) }, { 'Cache-Control': 'no-store' });
    return;
  }
  if (grant.status === 'denied' || grant.status === 'expired') {
    sendJson(res, 200, {
      status: grant.status,
      redirectUrl: oauthRedirectWith(grant.redirectUri, { error: 'access_denied', error_description: grant.status === 'expired' ? 'authorization request expired' : 'denied by owner', state: grant.stateParam || undefined }),
    }, { 'Cache-Control': 'no-store' });
    return;
  }
  sendJson(res, 200, { status: 'pending' }, { 'Cache-Control': 'no-store' });
}

async function issueOAuthTokens(grant, oauthClientId) {
  const t = now();
  const gatewayClient = state.clients[grant.gatewayClientId];
  if (!gatewayClient) return null;
  if (gatewayClient.enabled === false) return null;
  const accessToken = `gmo_${crypto.randomBytes(32).toString('base64url')}`;
  const refreshToken = `gmr_${crypto.randomBytes(32).toString('base64url')}`;
  state.oauthAccessTokens.push({
    tokenHash: sha256(accessToken), gatewayClientId: grant.gatewayClientId, oauthClientId,
    scope: grant.scope || 'mcp', createdAt: t, expiresAt: t + 3600 * 1000, revoked: false,
  });
  state.oauthRefreshTokens.push({
    tokenHash: sha256(refreshToken), gatewayClientId: grant.gatewayClientId, oauthClientId,
    scope: grant.scope || 'mcp', createdAt: t, expiresAt: t + 30 * 24 * 3600 * 1000, revoked: false,
  });
  saveState();
  return { access_token: accessToken, token_type: 'Bearer', expires_in: 3600, refresh_token: refreshToken, scope: grant.scope || 'mcp' };
}

async function handleOAuthTokenPost(req, res) {
  let text;
  try { text = await readRequestBody(req, 256 * 1024); } catch { sendJson(res, 413, { error: 'invalid_request' }); return; }
  const params = readOAuthParams(text, req.headers['content-type']);
  if (!params) { sendJson(res, 400, { error: 'invalid_request', error_description: 'invalid body' }, { 'Cache-Control': 'no-store' }); return; }
  const grantType = String(params.grant_type || '');
  if (grantType === 'authorization_code') {
    const code = String(params.code || '');
    if (!code) { sendJson(res, 400, { error: 'invalid_request', error_description: 'code required' }, { 'Cache-Control': 'no-store' }); return; }
    const grant = state.oauthGrants.find((g) => g.code === code && g.status === 'approved');
    if (!grant) { sendJson(res, 400, { error: 'invalid_grant', error_description: 'invalid authorization code' }, { 'Cache-Control': 'no-store' }); return; }
    const auth = oauthClientFromRequest(req, params);
    if (auth.error) { sendJson(res, 401, { error: auth.error, error_description: auth.message }, { 'Cache-Control': 'no-store' }); return; }
    if (auth.client.id !== grant.oauthClientId) { sendJson(res, 400, { error: 'invalid_grant', error_description: 'client mismatch' }, { 'Cache-Control': 'no-store' }); return; }
    if (grant.codeUsed || grant.codeExpiresAt <= now()) { sendJson(res, 400, { error: 'invalid_grant', error_description: 'code expired or already used' }, { 'Cache-Control': 'no-store' }); return; }
    if (params.redirect_uri !== undefined && String(params.redirect_uri) !== grant.redirectUri) {
      sendJson(res, 400, { error: 'invalid_grant', error_description: 'redirect_uri mismatch' }, { 'Cache-Control': 'no-store' }); return;
    }
    if (!oauthPkceOk(String(params.code_verifier || ''), grant.codeChallenge)) {
      sendJson(res, 400, { error: 'invalid_grant', error_description: 'PKCE verification failed' }, { 'Cache-Control': 'no-store' }); return;
    }
    grant.codeUsed = true;
    const tokens = await issueOAuthTokens(grant, auth.client.id);
    if (!tokens) { sendJson(res, 400, { error: 'invalid_grant', error_description: 'associated client is missing or disabled' }, { 'Cache-Control': 'no-store' }); return; }
    sendJson(res, 200, tokens, { 'Cache-Control': 'no-store', 'Pragma': 'no-cache' });
    return;
  }
  if (grantType === 'refresh_token') {
    const refreshToken = String(params.refresh_token || '');
    if (!refreshToken) { sendJson(res, 400, { error: 'invalid_request', error_description: 'refresh_token required' }, { 'Cache-Control': 'no-store' }); return; }
    const rec = state.oauthRefreshTokens.find((r) => r.tokenHash === sha256(refreshToken));
    if (!rec || rec.revoked || rec.expiresAt <= now()) { sendJson(res, 400, { error: 'invalid_grant', error_description: 'invalid refresh token' }, { 'Cache-Control': 'no-store' }); return; }
    if (!params.client_id && !String(req.headers.authorization || '').toLowerCase().startsWith('basic ')) params.client_id = rec.oauthClientId;
    const auth = oauthClientFromRequest(req, params);
    if (auth.error) { sendJson(res, 401, { error: auth.error, error_description: auth.message }, { 'Cache-Control': 'no-store' }); return; }
    if (auth.client.id !== rec.oauthClientId) { sendJson(res, 400, { error: 'invalid_grant', error_description: 'client mismatch' }, { 'Cache-Control': 'no-store' }); return; }
    const gatewayClient = state.clients[rec.gatewayClientId];
    if (!gatewayClient || gatewayClient.enabled === false) { sendJson(res, 400, { error: 'invalid_grant', error_description: 'associated client is missing or disabled' }, { 'Cache-Control': 'no-store' }); return; }
    rec.revoked = true;
    const fakeGrant = { gatewayClientId: rec.gatewayClientId, scope: rec.scope || 'mcp' };
    const tokens = await issueOAuthTokens(fakeGrant, auth.client.id);
    if (!tokens) { sendJson(res, 400, { error: 'invalid_grant' }, { 'Cache-Control': 'no-store' }); return; }
    sendJson(res, 200, tokens, { 'Cache-Control': 'no-store', 'Pragma': 'no-cache' });
    return;
  }
  sendJson(res, 400, { error: 'unsupported_grant_type' }, { 'Cache-Control': 'no-store' });
}

async function handleOAuthRevokePost(req, res) {
  let text;
  try { text = await readRequestBody(req, 64 * 1024); } catch { sendJson(res, 413, { error: 'invalid_request' }); return; }
  const params = readOAuthParams(text, req.headers['content-type']);
  if (!params) { sendJson(res, 400, { error: 'invalid_request' }); return; }
  const token = String(params.token || '');
  if (token) {
    const hash = sha256(token);
    for (const a of state.oauthAccessTokens) if (a.tokenHash === hash) a.revoked = true;
    for (const r of state.oauthRefreshTokens) if (r.tokenHash === hash) r.revoked = true;
    saveState();
  }
  sendJson(res, 200, { ok: true }, { 'Cache-Control': 'no-store' });
}

async function handlePublicRequest(req, res) {
  const cors = corsHeaders(req);
  for (const [k, v] of Object.entries(cors)) {
    try { res.setHeader(k, v); } catch {}
  }
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  const pathname = url.pathname;

  // ---- OAuth metadata (unauthenticated) ----
  if (req.method === 'GET' && (pathname === '/.well-known/oauth-protected-resource' || pathname === '/.well-known/oauth-protected-resource/mcp/magpie/hub')) {
    const base = requestBaseUrl(req);
    sendJson(res, 200, {
      resource: `${base}/mcp/magpie/hub`,
      authorization_servers: [base],
      scopes_supported: ['mcp'],
      bearer_methods_supported: ['header'],
      resource_name: 'Magpie MCP Hub',
    }, { 'Cache-Control': 'no-store' });
    return;
  }
  if (req.method === 'GET' && (pathname === '/.well-known/oauth-authorization-server' || pathname === '/.well-known/oauth-authorization-server/mcp/magpie/hub')) {
    const base = requestBaseUrl(req);
    sendJson(res, 200, {
      issuer: base,
      authorization_endpoint: `${base}/oauth/authorize`,
      token_endpoint: `${base}/oauth/token`,
      registration_endpoint: `${base}/oauth/register`,
      revocation_endpoint: `${base}/oauth/revoke`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
      revocation_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
      scopes_supported: ['mcp'],
    }, { 'Cache-Control': 'no-store' });
    return;
  }
  if (req.method === 'POST' && pathname === '/oauth/register') {
    if (!allowOAuthRate(req, 'register', 12, 10 * 60 * 1000)) {
      sendJson(res, 429, { error: 'invalid_client_metadata', error_description: 'too many registration requests; try again later' }, { 'Retry-After': '600', 'Cache-Control': 'no-store' });
      return;
    }
    await handleOAuthRegister(req, res);
    return;
  }
  if (req.method === 'GET' && pathname === '/oauth/authorize') {
    if (!allowOAuthRate(req, 'authorize', 40, 10 * 60 * 1000)) {
      res.writeHead(429, { 'Content-Type': 'text/html; charset=utf-8', 'Retry-After': '600', 'Cache-Control': 'no-store' });
      res.end('<!doctype html><html><head><meta charset="utf-8"><title>请求过多</title></head><body><h1>请求过多</h1><p>授权请求过于频繁，请稍后重试。</p></body></html>');
      return;
    }
    handleOAuthAuthorizeGet(req, res, url);
    return;
  }
  if (req.method === 'GET' && pathname === '/oauth/authorize/status') { handleOAuthStatusGet(req, res, url); return; }
  if (req.method === 'POST' && pathname === '/oauth/token') { await handleOAuthTokenPost(req, res); return; }
  if (req.method === 'POST' && pathname === '/oauth/revoke') { await handleOAuthRevokePost(req, res); return; }

  const acceptedPath = pathname === '/mcp/magpie/hub' || pathname === '/' || pathname.startsWith('/mcp/');
  if (!acceptedPath) {
    sendJson(res, 404, { error: 'not_found' });
    return;
  }
  const client = getClientByToken(extractToken(req));
  if (!client) {
    const base = requestBaseUrl(req);
    const metadataUrl = `${base}/.well-known/oauth-protected-resource/mcp/magpie/hub`;
    sendJson(res, 401, { error: 'unauthorized', message: 'Missing or invalid token' }, {
      'WWW-Authenticate': `Bearer resource_metadata="${metadataUrl}", scope="mcp"`,
    });
    return;
  }
  if (client.enabled === false) {
    sendJson(res, 403, { error: 'client_disabled', message: 'This client is disabled' });
    return;
  }
  touchClient(client, req, null);

  if (req.method === 'DELETE') {
    const sid = typeof req.headers['mcp-session-id'] === 'string' ? req.headers['mcp-session-id'].trim() : '';
    const session = sid ? sessions.get(sid) : null;
    if (session && session.clientId === client.id) {
      sessions.delete(sid);
      try { await upstreamRequest({ method: 'DELETE', upstreamSid: session.upstreamSid, timeoutMs: 15000 }); } catch {}
    }
    res.writeHead(204);
    res.end();
    return;
  }
  if (req.method !== 'POST') {
    res.writeHead(405, { 'Allow': 'POST, DELETE, OPTIONS' });
    res.end();
    return;
  }
  let text;
  try {
    text = await readRequestBody(req, 8 * 1024 * 1024);
  } catch (err) {
    sendJson(res, 413, { jsonrpc: '2.0', id: null, error: { code: -32600, message: err && err.tooLarge ? 'Request too large' : 'Bad request' } });
    return;
  }
  let body;
  try { body = JSON.parse(text); } catch {
    sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    return;
  }
  try {
    await handleMcpPost(req, res, client, body);
  } catch (err) {
    log('mcp handler failed:', String(err && err.stack || err));
    if (!res.headersSent) sendRpcError(res, body && body.id, -32000, 'Internal gateway error');
    else if (!res.writableEnded) res.end();
  }
}

// ---------------------------------------------------------------------------
// Local control API (Unix domain socket)
// ---------------------------------------------------------------------------

function publicClient(c) {
  return {
    id: c.id, name: c.name, enabled: c.enabled !== false,
    createdAt: c.createdAt, lastSeenAt: c.lastSeenAt || null, lastIp: c.lastIp || null,
    lastClientInfo: c.lastClientInfo || null, callCount: Number(c.callCount) || 0,
    oauth: Boolean(c.oauthClientId), hasToken: Boolean(c.tokenHash),
  };
}

let upstreamHealthCache = { at: 0, value: null };
function checkUpstreamHealth(force) {
  const t = now();
  if (!force && upstreamHealthCache.value && t - upstreamHealthCache.at < 5000) return upstreamHealthCache.value;
  return new Promise((resolve) => {
    const started = Date.now();
    const req = upstreamTransport.request({
      hostname: UPSTREAM_URL.hostname,
      port: Number(UPSTREAM_URL.port) || upstreamDefaultPort,
      path: '/',
      method: 'GET',
      headers: config.upstreamKey ? { 'Authorization': `Bearer ${config.upstreamKey}` } : {},
    }, (res) => {
      res.resume();
      res.on('end', () => {
        const value = { ok: res.statusCode >= 200 && res.statusCode < 400, status: res.statusCode, latencyMs: Date.now() - started, checkedAt: now() };
        upstreamHealthCache = { at: now(), value };
        resolve(value);
      });
    });
    req.setTimeout(2500, () => req.destroy(new Error('timeout')));
    req.on('error', (err) => {
      const value = { ok: false, status: 0, latencyMs: Date.now() - started, checkedAt: now(), error: String(err && err.message || err) };
      upstreamHealthCache = { at: now(), value };
      resolve(value);
    });
    req.end();
  });
}

function configRedactedView() {
  const copy = { ...config };
  if (copy.upstreamKey) copy.upstreamKey = `*** 已隐藏（指纹 ${sha256(copy.upstreamKey).slice(0, 16)}）***`;
  return JSON.stringify(copy, null, 2);
}

async function configPayload() {
  return {
    ok: true,
    version: GATE_VERSION,
    pid: process.pid,
    uptimeMs: Math.round(process.uptime() * 1000),
    config: {
      listenHost: config.listenHost,
      listenPort: config.listenPort,
      upstreamBase: config.upstreamBase,
      upstreamPath: config.upstreamPath,
      publicEndpoint: config.publicEndpoint,
      autoStart: config.autoStart !== false,
      waitMs: config.waitMs,
      pendingTtlMs: config.pendingTtlMs,
      onceApprovalTtlMs: config.onceApprovalTtlMs,
      deniedRetryTtlMs: config.deniedRetryTtlMs,
      maxPending: config.maxPending,
      toolCatalogCacheMs: config.toolCatalogCacheMs,
      upstreamTimeoutMs: config.upstreamTimeoutMs,
    },
    upstreamKey: {
      fingerprint: config.upstreamKey ? sha256(config.upstreamKey).slice(0, 16) : '',
      configured: Boolean(config.upstreamKey),
    },
    configView: configRedactedView(),
    upstream: await checkUpstreamHealth(false),
  };
}

function computeUsageStats() {
  const days = [];
  const dayKey = (ts) => { const d = new Date(ts); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const nowD = new Date();
  const dayMap = {};
  for (let i = 6; i >= 0; i -= 1) {
    const d = new Date(nowD.getFullYear(), nowD.getMonth(), nowD.getDate() - i);
    const key = dayKey(d.getTime());
    const item = { date: key, label: `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`, total: 0, allowed: 0, denied: 0 };
    days.push(item);
    dayMap[key] = item;
  }
  const byServer = {};
  const byClient = {};
  const byDecision = {};
  const byStatus = {};
  const allowDecisions = new Set(['auto', 'once', 'lease', 'permanent', 'bypass']);
  for (const e of state.history) {
    const day = dayMap[dayKey(e.ts)];
    const allowed = allowDecisions.has(e.decision) && e.status !== 'error';
    if (day) {
      day.total += 1;
      if (allowed) day.allowed += 1;
      else day.denied += 1;
    }
    const server = serverOfTool(e.tool);
    byServer[server] = byServer[server] || { server, total: 0, allowed: 0, denied: 0 };
    byServer[server].total += 1;
    byServer[server][allowed ? 'allowed' : 'denied'] += 1;
    const ck = e.clientId || e.clientName || 'unknown';
    byClient[ck] = byClient[ck] || { clientId: e.clientId || '', clientName: e.clientName || '未知客户端', total: 0, allowed: 0, denied: 0 };
    byClient[ck].total += 1;
    byClient[ck][allowed ? 'allowed' : 'denied'] += 1;
    byDecision[e.decision || 'unknown'] = (byDecision[e.decision || 'unknown'] || 0) + 1;
    byStatus[e.status || 'unknown'] = (byStatus[e.status || 'unknown'] || 0) + 1;
  }
  return {
    days,
    byServer: Object.values(byServer).sort((a, b) => b.total - a.total),
    byClient: Object.values(byClient).sort((a, b) => b.total - a.total),
    byDecision,
    byStatus,
    historyCount: state.history.length,
  };
}

function snapshot() {
  cleanupState();
  const t = now();
  return {
    now: t,
    paused: Boolean(state.paused),
    globalBypass: {
      active: globalBypassActive(t),
      until: globalBypassActive(t) ? state.globalBypassUntil : 0,
      remainingMs: globalBypassActive(t) ? Math.max(0, state.globalBypassUntil - t) : 0,
    },
    defaultMode: state.defaultMode,
    policy: state.policy,
    serverModes: state.serverModes,
    hardBlocked: Array.from(HARD_BLOCKED),
    clients: Object.values(state.clients).map(publicClient).sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || '')),
    pending: (globalBypassActive(t) ? [] : state.pending.filter((p) => p.status === 'pending')).map((p) => ({
      id: p.id, clientId: p.clientId, clientName: p.clientName, tool: p.tool,
      argsText: p.argsText, argsHash: p.argsHash, createdAt: p.createdAt, expiresAt: p.expiresAt,
      status: p.status, toolDescription: p.toolDescription || '',
      waiting: (Number(p.waiters) || 0) > 0,
      rule: getEffectiveRule(p.tool),
    })).sort((a, b) => a.createdAt - b.createdAt),
    grants: state.grants.filter((g) => g.kind === 'permanent' || !g.expiresAt || g.expiresAt > t).map((g) => ({
      id: g.id, clientId: g.clientId, tool: g.tool, kind: g.kind,
      createdAt: g.createdAt, expiresAt: g.expiresAt || null,
      remainingMs: g.kind === 'permanent' ? null : Math.max(0, (g.expiresAt || 0) - t),
    })),
    oauthPending: state.oauthGrants.filter((g) => g.status === 'pending' && g.expiresAt > t).map((g) => ({
      id: g.id, oauthClientId: g.oauthClientId, clientName: g.clientName,
      redirectUri: g.redirectUri, scope: g.scope || 'mcp', createdAt: g.createdAt, expiresAt: g.expiresAt,
    })).sort((a, b) => a.createdAt - b.createdAt),
    stats: state.stats,
    config: {
      waitMs: config.waitMs, maxPending: config.maxPending,
      pendingTtlMs: config.pendingTtlMs, onceApprovalTtlMs: config.onceApprovalTtlMs,
      deniedRetryTtlMs: config.deniedRetryTtlMs,
    },
    recentAudit: state.history.slice(-30).reverse(),
  };
}

async function handleControlRequest(req, res) {
  const url = new URL(req.url || '/', 'http://localhost');
  const pathname = url.pathname;
  function send(status, obj) {
    const body = Buffer.from(JSON.stringify(obj), 'utf8');
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': String(body.length) });
    res.end(body);
  }
  if (req.method === 'GET') {
    if (pathname === '/snapshot' || pathname === '/state') { send(200, snapshot()); return; }
    if (pathname === '/config') { send(200, await configPayload()); return; }
    if (pathname === '/stats') { send(200, computeUsageStats()); return; }
    if (pathname === '/health') {
      send(200, { ok: true, pid: process.pid, uptimeMs: Math.round(process.uptime() * 1000), pending: state.pending.filter((p) => p.status === 'pending').length, paused: Boolean(state.paused) });
      return;
    }
    if (pathname === '/tools') {
      try {
        const tools = await getToolCatalog(false);
        send(200, {
          tools: tools.map((t) => ({
            name: t.name, server: t.server, description: t.description,
            hardBlocked: HARD_BLOCKED.has(t.name),
            effective: getEffectiveRule(t.name),
            override: state.policy[t.name] || null,
            serverMode: state.serverModes[t.server] || null,
          })),
        });
      } catch (err) {
        send(200, { tools: [], error: `暂时无法读取工具目录: ${String(err && err.message || err)}` });
      }
      return;
    }
    if (pathname === '/audit') {
      const limit = Math.min(300, Math.max(1, Number(url.searchParams.get('limit')) || 100));
      send(200, { entries: state.history.slice(-limit).reverse() });
      return;
    }
    send(404, { error: 'not_found' });
    return;
  }
  if (req.method !== 'POST') {
    send(405, { error: 'method_not_allowed' });
    return;
  }
  let bodyText;
  try { bodyText = await readRequestBody(req, 1024 * 1024); } catch { send(413, { error: 'too_large' }); return; }
  let body = {};
  try { body = bodyText ? JSON.parse(bodyText) : {}; } catch { send(400, { error: 'invalid_json' }); return; }
  try {
    cleanupState();
    const t = now();

    if (pathname === '/approve') {
      const id = String(body.id || '');
      const kind = String(body.kind || '');
      const pending = state.pending.find((p) => p.id === id && p.status === 'pending');
      if (!pending) { send(404, { error: 'pending_not_found', message: '审批申请不存在或已处理' }); return; }
      if (!['once', 'lease', 'permanent'].includes(kind)) { send(400, { error: 'invalid_kind' }); return; }
      const rule = getEffectiveRule(pending.tool);
      if (kind === 'lease') {
        if (rule.allowLease === false) { send(400, { error: 'lease_not_allowed', message: '该工具的策略不允许时间租约' }); return; }
        const minutes = Number(body.minutes);
        if (!Number.isFinite(minutes) || minutes < 1 || minutes > 1440) { send(400, { error: 'invalid_minutes' }); return; }
        const existing = state.grants.filter((g) => g.clientId === pending.clientId && g.tool === pending.tool && g.kind === 'lease');
        state.grants = state.grants.filter((g) => !(g.clientId === pending.clientId && g.tool === pending.tool && g.kind === 'lease'));
        const perm = findActiveGrant(pending.clientId, pending.tool);
        if (!perm || perm.kind !== 'permanent') {
          state.grants.push({
            id: randomId('gr', 6), clientId: pending.clientId, clientName: pending.clientName,
            tool: pending.tool, kind: 'lease', createdAt: t, expiresAt: t + minutes * 60000,
          });
        }
      } else if (kind === 'permanent') {
        if (rule.allowPermanent === false) { send(400, { error: 'permanent_not_allowed', message: '该工具的策略不允许永久允许' }); return; }
        state.grants = state.grants.filter((g) => !(g.clientId === pending.clientId && g.tool === pending.tool));
        state.grants.push({
          id: randomId('gr', 6), clientId: pending.clientId, clientName: pending.clientName,
          tool: pending.tool, kind: 'permanent', createdAt: t, expiresAt: null,
        });
      }
      pending.status = 'approved';
      pending.decision = { kind, at: t, minutes: body.minutes !== undefined ? Number(body.minutes) : undefined, by: 'owner' };
      if ((Number(pending.waiters) || 0) > 0) {
        saveState();
        send(200, { ok: true, status: 'approved', waitingClient: true });
        return;
      }
      // No client currently waiting: finalize the approval so a retry can execute it.
      const idx = state.pending.findIndex((p) => p.id === id);
      if (idx >= 0) state.pending.splice(idx, 1);
      if (kind === 'once') {
        state.onceApprovals.push({
          id: randomId('once', 6), pendingId: id, clientId: pending.clientId, tool: pending.tool,
          argsHash: pending.argsHash, createdAt: t, expiresAt: t + config.onceApprovalTtlMs,
          consumed: false, approvedBy: 'owner',
        });
      }
      saveState();
      send(200, { ok: true, status: 'approved', waitingClient: false });
      return;
    }

    if (pathname === '/deny') {
      const id = String(body.id || '');
      const reason = truncate(String(body.reason || '').trim(), 200);
      const pending = state.pending.find((p) => p.id === id && p.status === 'pending');
      if (!pending) { send(404, { error: 'pending_not_found', message: '审批申请不存在或已处理' }); return; }
      pending.status = 'denied';
      pending.decision = { kind: 'denied', reason, at: t, by: 'owner' };
      const dkey = deniedFingerprintKey(pending.clientId, pending.tool, pending.argsHash);
      state.deniedFingerprints = state.deniedFingerprints.filter((d) => d.key !== dkey);
      state.deniedFingerprints.push({ key: dkey, until: t + config.deniedRetryTtlMs, reason });
      if (!((Number(pending.waiters) || 0) > 0)) {
        const idx = state.pending.findIndex((p) => p.id === id);
        if (idx >= 0) state.pending.splice(idx, 1);
      }
      saveState();
      send(200, { ok: true });
      return;
    }

    if (pathname === '/clients/create') {
      const name = truncate(String(body.name || '').trim(), 60);
      if (!name) { send(400, { error: 'name_required', message: '请填写客户端名称' }); return; }
      const token = `gmk_${crypto.randomBytes(24).toString('base64url')}`;
      const client = {
        id: randomId('cl', 6), name, tokenHash: sha256(token), enabled: true,
        createdAt: new Date(t).toISOString(), lastSeenAt: null, lastIp: null, lastClientInfo: null, callCount: 0,
      };
      state.clients[client.id] = client;
      saveState();
      send(200, { ok: true, client: publicClient(client), token });
      return;
    }

    if (pathname === '/clients/rotate') {
      const client = state.clients[String(body.id || '')];
      if (!client) { send(404, { error: 'client_not_found' }); return; }
      const token = `gmk_${crypto.randomBytes(24).toString('base64url')}`;
      client.tokenHash = sha256(token);
      saveState();
      send(200, { ok: true, client: publicClient(client), token });
      return;
    }

    if (pathname === '/clients/update') {
      const client = state.clients[String(body.id || '')];
      if (!client) { send(404, { error: 'client_not_found' }); return; }
      const patch = body.patch && typeof body.patch === 'object' ? body.patch : {};
      if (patch.name !== undefined) {
        const name = truncate(String(patch.name).trim(), 60);
        if (!name) { send(400, { error: 'name_required' }); return; }
        client.name = name;
      }
      if (patch.enabled !== undefined) client.enabled = Boolean(patch.enabled);
      saveState();
      send(200, { ok: true, client: publicClient(client) });
      return;
    }

    if (pathname === '/clients/delete') {
      const id = String(body.id || '');
      if (!state.clients[id]) { send(404, { error: 'client_not_found' }); return; }
      delete state.clients[id];
      state.grants = state.grants.filter((g) => g.clientId !== id);
      state.onceApprovals = state.onceApprovals.filter((a) => a.clientId !== id);
      state.oauthAccessTokens = state.oauthAccessTokens.filter((a) => a.gatewayClientId !== id);
      state.oauthRefreshTokens = state.oauthRefreshTokens.filter((r) => r.gatewayClientId !== id);
      for (const g of state.oauthGrants) if (g.gatewayClientId === id && g.status === 'approved') g.status = 'revoked';
      for (const p of state.pending) {
        if (p.clientId === id && p.status === 'pending') {
          p.status = 'denied';
          p.decision = { kind: 'denied', reason: '客户端已删除', at: t, by: 'owner' };
        }
      }
      state.pending = state.pending.filter((p) => !(p.clientId === id && !((Number(p.waiters) || 0) > 0)));
      saveState();
      send(200, { ok: true });
      return;
    }

    if (pathname === '/policy/set') {
      const tool = String(body.tool || '').trim();
      if (!tool) { send(400, { error: 'tool_required' }); return; }
      if (HARD_BLOCKED.has(tool)) { send(400, { error: 'hard_blocked', message: '该工具被网关永久禁止，无法修改规则' }); return; }
      if (body.rule === null) {
        delete state.policy[tool];
      } else {
        state.policy[tool] = normalizeRuleSpec(body.rule && typeof body.rule === 'object' ? body.rule : {});
      }
      saveState();
      send(200, { ok: true, policy: state.policy, effective: getEffectiveRule(tool) });
      return;
    }

    if (pathname === '/policy/bulk') {
      const server = String(body.server || '').trim();
      if (!server) { send(400, { error: 'server_required', message: '缺少 MCP 服务名' }); return; }
      let catalog = catalogCache.tools;
      if (!catalog.length) {
        try { catalog = await getToolCatalog(false); } catch (err) { send(502, { error: 'catalog_unavailable', message: String(err && err.message || err) }); return; }
      }
      if (!catalog.some((t) => t.server === server)) {
        send(404, { error: 'server_not_found', message: `工具目录里没有服务 ${server}` });
        return;
      }
      const targets = catalog.filter((t) => t.server === server && !HARD_BLOCKED.has(t.name));
      const ruleSpec = body.rule === null ? null : normalizeRuleSpec(body.rule && typeof body.rule === 'object' ? body.rule : {});
      for (const t of targets) {
        if (ruleSpec === null) delete state.policy[t.name];
        else state.policy[t.name] = { ...ruleSpec };
      }
      saveState();
      send(200, { ok: true, server, count: targets.length, policy: state.policy });
      return;
    }

    if (pathname === '/policy/default') {
      const mode = String(body.defaultMode || '');
      if (!['auto', 'ask', 'block'].includes(mode)) { send(400, { error: 'invalid_mode' }); return; }
      state.defaultMode = mode;
      saveState();
      send(200, { ok: true, defaultMode: state.defaultMode });
      return;
    }

    if (pathname === '/server/set') {
      const server = String(body.server || '').trim();
      if (!server) { send(400, { error: 'server_required', message: '缺少 MCP 服务名' }); return; }
      const mode = body.mode === null || body.mode === undefined ? null : String(body.mode);
      if (mode !== null && !['auto', 'ask', 'block'].includes(mode)) {
        send(400, { error: 'invalid_mode', message: 'mode 需为 auto、ask、block 或 null' }); return;
      }
      if (mode === null) delete state.serverModes[server];
      else state.serverModes[server] = mode;
      saveState();
      send(200, { ok: true, serverModes: state.serverModes });
      return;
    }

    if (pathname === '/oauth/approve') {
      const id = String(body.id || '');
      const grant = state.oauthGrants.find((g) => g.id === id && g.status === 'pending');
      if (!grant) { send(404, { error: 'oauth_grant_not_found', message: 'OAuth 授权申请不存在或已处理' }); return; }
      if (now() >= grant.expiresAt) { grant.status = 'expired'; saveState(); send(400, { error: 'oauth_grant_expired', message: 'OAuth 授权申请已过期' }); return; }
      const oauthClient = state.oauthClients[grant.oauthClientId];
      if (!oauthClient) { send(400, { error: 'oauth_client_missing', message: 'OAuth 客户端注册信息不存在' }); return; }
      let gatewayClient = Object.values(state.clients).find((c) => c.oauthClientId === grant.oauthClientId);
      const desiredName = truncate(String(body.name || grant.clientName || 'OAuth 客户端').trim() || 'OAuth 客户端', 60);
      if (!gatewayClient) {
        const cid = randomId('cl', 6);
        gatewayClient = {
          id: cid, name: desiredName, tokenHash: '', enabled: true,
          createdAt: new Date(now()).toISOString(), lastSeenAt: null, lastIp: null, lastClientInfo: null, callCount: 0,
          oauthClientId: grant.oauthClientId,
        };
        state.clients[cid] = gatewayClient;
      } else if (body.name && String(body.name).trim()) {
        gatewayClient.name = desiredName;
      }
      grant.status = 'approved';
      grant.gatewayClientId = gatewayClient.id;
      grant.code = `gmoc_${crypto.randomBytes(24).toString('base64url')}`;
      grant.codeExpiresAt = now() + 5 * 60000;
      grant.codeUsed = false;
      grant.decidedAt = now();
      saveState();
      send(200, { ok: true, client: publicClient(gatewayClient), grant: { id: grant.id, status: grant.status } });
      return;
    }

    if (pathname === '/oauth/deny') {
      const id = String(body.id || '');
      const grant = state.oauthGrants.find((g) => g.id === id && g.status === 'pending');
      if (!grant) { send(404, { error: 'oauth_grant_not_found', message: 'OAuth 授权申请不存在或已处理' }); return; }
      grant.status = 'denied';
      grant.decidedAt = now();
      grant.decisionReason = truncate(String(body.reason || '').trim(), 200);
      saveState();
      send(200, { ok: true });
      return;
    }

    if (pathname === '/grants/revoke') {
      const id = String(body.id || '');
      state.grants = state.grants.filter((g) => g.id !== id);
      saveState();
      send(200, { ok: true });
      return;
    }

    if (pathname === '/bypass') {
      if (body.off === true || body.minutes === null || body.minutes === 0 || body.minutes === 'off') {
        state.globalBypassUntil = 0;
      } else {
        const minutes = Number(body.minutes);
        if (!Number.isFinite(minutes) || minutes < 1 || minutes > 1440) {
          send(400, { error: 'invalid_minutes', message: '放行时长需为 1–1440 分钟' });
          return;
        }
        state.globalBypassUntil = now() + Math.round(minutes * 60000);
      }
      saveState();
      send(200, { ok: true, globalBypass: { active: globalBypassActive(), until: state.globalBypassUntil || 0, remainingMs: Math.max(0, (state.globalBypassUntil || 0) - now()) } });
      return;
    }

    if (pathname === '/pause') {
      state.paused = Boolean(body.paused);
      saveState();
      send(200, { ok: true, paused: state.paused });
      return;
    }

    if (pathname === '/upstream-secret') {
      const value = String(body.value == null ? '' : body.value).trim().slice(0, 500);
      config.upstreamKey = value;
      upstreamHealthCache = { at: 0, value: null };
      send(200, {
        ok: true,
        configured: Boolean(config.upstreamKey),
        fingerprint: config.upstreamKey ? sha256(config.upstreamKey).slice(0, 16) : '',
      });
      return;
    }

    if (pathname === '/config') {
      const patch = body.patch && typeof body.patch === 'object' ? body.patch : {};
      if (patch.upstreamKey !== undefined || patch.clearUpstreamKey !== undefined) {
        send(400, { error: 'upstream_secret_managed_by_host', message: '上游访问 key 由 Cindy 插件设置页安全存储，请在那里设置' });
        return;
      }
      const numRules = {
        waitMs: [5000, 600000], pendingTtlMs: [60000, 3600000], onceApprovalTtlMs: [10000, 3600000],
        deniedRetryTtlMs: [0, 3600000], maxPending: [1, 50], toolCatalogCacheMs: [10000, 3600000],
        upstreamTimeoutMs: [5000, 900000], listenPort: [1024, 65535],
      };
      for (const [key, [min, max]] of Object.entries(numRules)) {
        if (patch[key] === undefined) continue;
        const n = Number(patch[key]);
        if (!Number.isFinite(n) || n < min || n > max) {
          send(400, { error: 'invalid_config', message: `${key} 需为 ${min}–${max} 之间的数字` });
          return;
        }
      }
      if (patch.publicEndpoint !== undefined) {
        const u = String(patch.publicEndpoint || '').trim();
        if (u && !/^https?:\/\/[^\s]{4,300}$/.test(u)) {
          send(400, { error: 'invalid_config', message: '公网地址需留空或为 http(s):// 开头的完整 URL' });
          return;
        }
      }
      if (patch.upstreamBase !== undefined) {
        const u = String(patch.upstreamBase || '').trim().replace(/\/+$/, '');
        if (!/^https?:\/\/[^\s]{3,300}$/.test(u)) {
          send(400, { error: 'invalid_config', message: 'Magpie 上游地址需为 http(s):// 开头的地址' });
          return;
        }
      }
      if (patch.upstreamPath !== undefined) {
        const v = String(patch.upstreamPath || '').trim();
        if (!v.startsWith('/') || v.length > 240) {
          send(400, { error: 'invalid_config', message: '上游 MCP 路径需以 / 开头' });
          return;
        }
      }
      if (patch.autoStart !== undefined) config.autoStart = Boolean(patch.autoStart);
      if (patch.listenHost !== undefined && String(patch.listenHost).trim() !== '127.0.0.1') {
        send(400, { error: 'invalid_config', message: '为安全起见监听地址仅支持 127.0.0.1' });
        return;
      }
      for (const key of Object.keys(numRules)) {
        if (patch[key] !== undefined) config[key] = Math.round(Number(patch[key]));
      }
      if (patch.publicEndpoint !== undefined) config.publicEndpoint = String(patch.publicEndpoint).trim();
      if (patch.upstreamBase !== undefined) config.upstreamBase = String(patch.upstreamBase).trim().replace(/\/+$/, '');
      if (patch.upstreamPath !== undefined) config.upstreamPath = String(patch.upstreamPath).trim();
      saveConfig();
      send(200, await configPayload());
      return;
    }

    if (pathname === '/pending/cancel') {
      // Clear a pending approval without adding a denied fingerprint.
      const id = String(body.id || '');
      const pending = state.pending.find((p) => p.id === id && p.status === 'pending');
      if (!pending) { send(404, { error: 'pending_not_found' }); return; }
      pending.status = 'denied';
      pending.decision = { kind: 'denied', reason: '已撤回申请', at: t, by: 'owner' };
      if (!((Number(pending.waiters) || 0) > 0)) {
        const idx = state.pending.findIndex((p) => p.id === id);
        if (idx >= 0) state.pending.splice(idx, 1);
      }
      saveState();
      send(200, { ok: true });
      return;
    }

    send(404, { error: 'not_found' });
  } catch (err) {
    log('control handler failed:', String(err && err.stack || err));
    if (!res.headersSent) send(500, { error: 'internal_error', message: String(err && err.message || err) });
    else if (!res.writableEnded) res.end();
  }
}

// ---------------------------------------------------------------------------
// Startup
// ---------------------------------------------------------------------------

function ensureStateDir() {
  fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(CONFIG_DIR, 0o700); } catch {}
}

ensureStateDir();
cleanupState();
saveState();

const publicServer = http.createServer((req, res) => {
  handlePublicRequest(req, res).catch((err) => {
    log('public request failed:', String(err && err.stack || err));
    if (!res.headersSent) sendJson(res, 500, { error: 'internal_error' });
    else if (!res.writableEnded) res.end();
  });
});

const controlServer = http.createServer((req, res) => {
  handleControlRequest(req, res).catch((err) => {
    log('control request failed:', String(err && err.stack || err));
    if (!res.headersSent) { try { res.writeHead(500); res.end('{}'); } catch {} }
    else if (!res.writableEnded) res.end();
  });
});

function startControl() {
  if (process.platform !== 'win32') { try { fs.unlinkSync(config.controlSocket); } catch {} }
  controlServer.listen(config.controlSocket, () => {
    if (process.platform !== 'win32') { try { fs.chmodSync(config.controlSocket, 0o600); } catch {} }
    log(`control socket listening at ${config.controlSocket}`);
  });
  controlServer.on('error', (err) => {
    log('control server error:', String(err && err.message || err));
    process.exit(1);
  });
}

publicServer.listen(config.listenPort, config.listenHost, () => {
  log(`approval gatekeeper listening on http://${config.listenHost}:${config.listenPort} -> ${config.upstreamBase}${config.upstreamPath}`);
  startControl();
});
publicServer.on('error', (err) => {
  log('public server error:', String(err && err.message || err));
  process.exit(1);
});

const pruneTimer = setInterval(() => {
  try { cleanupState(); } catch {}
}, 5000);
if (pruneTimer.unref) pruneTimer.unref();

function shutdown(signal) {
  log(`received ${signal}, shutting down`);
  try { publicServer.close(); } catch {}
  try { controlServer.close(); } catch {}
  if (process.platform !== 'win32') { try { fs.unlinkSync(config.controlSocket); } catch {} }
  saveState();
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
