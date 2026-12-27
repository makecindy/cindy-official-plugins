'use strict';

/**
 * Loopback MCP proxy for Cindy remote workspaces.
 *
 * Kiro exposes attached MCP tools by bare tool name, so two servers that both
 * provide `list_tools` / `call_tool` (or a server tool that matches a Kiro
 * built-in) collide and only one remains reachable. For ordinary
 * `--cindy-remote-workspace` sessions this module:
 *
 *  - discovers each host-authorized HTTP/SSE server's tools before forwarding
 *    `session/new`, keeping the complete `tools/list` result;
 *  - exposes only colliding names as `<server>__<tool>` (server without the
 *    `cindy_` prefix) and maps `tools/call` back to the upstream name;
 *  - warms one HTTP MCP session per server and replays
 *    `initialize` / `notifications/initialized` / `tools/list` from that cache
 *    while streaming every other response byte-for-byte, without parsing it.
 *
 * Security boundary: the proxy listens on 127.0.0.1 on an ephemeral port,
 * requires a loopback Host header, and puts a high-entropy per-serve token in
 * the path. Upstream URLs and headers stay in this process; the mcpServers
 * entries returned to Kiro point only at the loopback URL and carry no
 * original headers. Tokens, headers and credentials are never logged.
 */

const crypto = require('node:crypto');
const http = require('node:http');

const KIRO_BUILTIN_TOOLS = new Set([
  'read', 'write', 'shell', 'glob', 'grep', 'code', 'web_fetch', 'web_search',
  'todo_list', 'subagent', 'use_aws', 'knowledge', 'introspect', 'goal', 'delegate',
]);
const DISCOVERY_TIMEOUT_MS = 4000;
const WARMUP_DISCOVERY_TIMEOUT_MS = 12000;
const WARMED_DELETE_TIMEOUT_MS = 1500;
const CLOSE_BUDGET_MS = 1800;
const DEFAULT_UPSTREAM_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_PROXY_BODY_BYTES = 10 * 1024 * 1024;
const MAX_ROUTES = 64;
const MAX_TOOL_NAME = 64;
const MAX_DISCOVERY_PAGES = 20;
const TOOL_TOKEN_RE = /^[A-Za-z0-9_-]+$/;
const PATH_RE = /^\/m\/([A-Za-z0-9_-]+)\/?$/;

const HOP_HEADERS = new Set([
  'host', 'connection', 'content-length', 'transfer-encoding', 'keep-alive', 'upgrade', 'proxy-connection',
]);
const CLIENT_SKIP_HEADERS = new Set([
  ...HOP_HEADERS,
  'authorization', 'proxy-authorization', 'cookie', 'set-cookie',
]);
const RESPONSE_SKIP_HEADERS = new Set([
  ...HOP_HEADERS,
  'content-encoding', 'set-cookie',
]);
const ALLOWED_SERVER_TYPES = new Set(['http', 'streamable-http', 'streamable_http']);

function isLoopbackHostHeader(hostHeader, expectedPort) {
  if (typeof hostHeader !== 'string' || !hostHeader.trim()) return false;
  const h = hostHeader.trim().toLowerCase();
  return h === `127.0.0.1:${expectedPort}`
    || h === `localhost:${expectedPort}`
    || h === '127.0.0.1'
    || h === 'localhost';
}

function safeLogText(value) {
  return String(value == null ? '' : value)
    .replace(/[\u0000-\u001f\u007f]/g, '?')
    .slice(0, 160);
}

function safeErrorLabel(error) {
  if (!error || typeof error !== 'object') return 'error';
  if (typeof error.code === 'string' && /^[A-Za-z0-9_-]+$/.test(error.code)) return error.code;
  if (typeof error.name === 'string' && /^[A-Za-z0-9_-]+$/.test(error.name)) return error.name;
  return 'error';
}

function tokenHash(token) {
  return crypto.createHash('sha256').update(token, 'utf8').digest();
}

function tokensEqual(input, storedHash) {
  if (typeof input !== 'string' || !input) return false;
  const incomingHash = tokenHash(input);
  // Both digests are always 32 bytes; avoid leaking a matching route by timing.
  return crypto.timingSafeEqual(incomingHash, storedHash);
}

function requestIdKey(id) {
  return typeof id === 'number' ? `n:${id}` : `s:${String(id)}`;
}

function shortServerName(name) {
  return String(name).replace(/^cindy_/, '').replace(/[^A-Za-z0-9_-]/g, '_') || 'mcp';
}

function headerListToObject(headers) {
  const out = {};
  if (Array.isArray(headers)) {
    for (const header of headers) {
      if (header && typeof header.name === 'string' && typeof header.value === 'string') {
        out[header.name] = header.value;
      }
    }
  } else if (headers && typeof headers === 'object' && !Array.isArray(headers)) {
    for (const [name, value] of Object.entries(headers)) {
      if (typeof name === 'string' && (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')) {
        out[name] = String(value);
      }
    }
  }
  return out;
}

/** Upstream request headers kept only in this process; hop-by-hop fields are never copied. */
function sanitizeRouteHeaders(rawHeaders) {
  const out = {};
  const source = headerListToObject(rawHeaders);
  for (const [rawName, value] of Object.entries(source)) {
    const name = rawName.toLowerCase();
    if (!/^[!#$%&'*+.^_`|~0-9a-z-]+$/.test(name)) continue;
    if (HOP_HEADERS.has(name) || name === 'mcp-session-id') continue;
    out[name] = value;
  }
  return out;
}

function parseMcpBody(text, contentType) {
  const type = String(contentType || '').toLowerCase();
  if (type.includes('text/event-stream')) {
    const msgs = [];
    for (const block of String(text).split(/\r?\n\r?\n/)) {
      if (!block.trim()) continue;
      const dataLines = [];
      for (const line of block.split(/\r?\n/)) {
        if (!line.startsWith('data:')) continue;
        const raw = line.slice(5);
        dataLines.push(raw.startsWith(' ') ? raw.slice(1) : raw);
      }
      if (dataLines.length === 0) continue;
      try {
        const parsed = JSON.parse(dataLines.join('\n'));
        if (Array.isArray(parsed)) msgs.push(...parsed);
        else msgs.push(parsed);
      } catch {
        // Ignore non-JSON event data.
      }
    }
    if (msgs.length === 0) {
      for (const line of String(text).split(/\r?\n/)) {
        if (!line.startsWith('data:')) continue;
        try {
          const parsed = JSON.parse(line.slice(5).trim());
          if (Array.isArray(parsed)) msgs.push(...parsed);
          else msgs.push(parsed);
        } catch {
          // Ignore non-JSON event data.
        }
      }
    }
    return msgs;
  }
  try {
    const value = JSON.parse(text);
    return Array.isArray(value) ? value : [value];
  } catch {
    return [];
  }
}

async function rpc(url, headers, sessionId, body, signal) {
  const requestHeaders = {
    ...headers,
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  };
  if (sessionId) requestHeaders['mcp-session-id'] = sessionId;
  const res = await fetch(url, {
    method: 'POST',
    headers: requestHeaders,
    body: JSON.stringify(body),
    redirect: 'error',
    signal,
  });
  const text = await res.text();
  return { res, msgs: parseMcpBody(text, res.headers.get('content-type')) };
}

function createMcpProxy(options = {}) {
  const log = typeof options.log === 'function' ? options.log : () => {};
  const envTimeout = Number.parseInt(process.env.KIRO_ACP_MCP_TIMEOUT_MS || '', 10);
  const upstreamTimeoutMs = typeof options.upstreamTimeoutMs === 'number' && options.upstreamTimeoutMs > 0
    ? options.upstreamTimeoutMs
    : (Number.isFinite(envTimeout) && envTimeout > 0 ? envTimeout : DEFAULT_UPSTREAM_TIMEOUT_MS);
  const discoveryTimeoutMs = typeof options.discoveryTimeoutMs === 'number' && options.discoveryTimeoutMs > 0
    ? options.discoveryTimeoutMs
    : DISCOVERY_TIMEOUT_MS;
  const warmupDiscoveryTimeoutMs = typeof options.warmupDiscoveryTimeoutMs === 'number' && options.warmupDiscoveryTimeoutMs > 0
    ? options.warmupDiscoveryTimeoutMs
    : WARMUP_DISCOVERY_TIMEOUT_MS;
  const deleteTimeoutMs = typeof options.deleteTimeoutMs === 'number' && options.deleteTimeoutMs > 0
    ? options.deleteTimeoutMs
    : WARMED_DELETE_TIMEOUT_MS;
  const closeBudgetMs = typeof options.closeBudgetMs === 'number' && options.closeBudgetMs >= 0
    ? options.closeBudgetMs
    : CLOSE_BUDGET_MS;

  const routes = new Map(); // token -> route
  const sessionTokens = new Map(); // sessionKey -> Set<token>
  const pendingTokens = new Map(); // request key -> Set<token>
  const pendingSessionKeys = new Map(); // request key -> sessionKey for load/resume
  const pendingDeletes = new Set();
  const discoveryControllers = new Set();
  const builtinTools = new Set(KIRO_BUILTIN_TOOLS);
  const discoveredToolNames = new Set();
  let server = null;
  let pendingServer = null;
  let starting = null;
  let port = 0;
  let closed = false;
  let closePromise = null;

  function makeScopedController(timeoutMs, controllerSet) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    if (controllerSet) controllerSet.add(controller);
    return {
      controller,
      signal: controller.signal,
      cleanup() {
        clearTimeout(timer);
        if (controllerSet) controllerSet.delete(controller);
      },
    };
  }

  function sendWarmDelete(url, headers, sessionId) {
    if (!sessionId) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), deleteTimeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    const pending = Promise.resolve()
      .then(() => fetch(url, {
        method: 'DELETE',
        headers: { ...headers, 'mcp-session-id': sessionId },
        redirect: 'error',
        signal: controller.signal,
      }))
      .catch(() => {})
      .finally(() => {
        clearTimeout(timer);
        pendingDeletes.delete(pending);
      });
    pendingDeletes.add(pending);
    return pending;
  }

  function deleteWarmedSession(route) {
    if (!route || !route.warmed || !route.warmed.sessionId || route.warmed.deleted) return null;
    route.warmed.deleted = true;
    return sendWarmDelete(route.url, route.headers, route.warmed.sessionId);
  }

  function removeRoute(token) {
    const route = routes.get(token);
    if (!route) return false;
    routes.delete(token);
    for (const controller of route.controllers) {
      try { controller.abort(); } catch { /* ignore */ }
    }
    route.controllers.clear();
    deleteWarmedSession(route);
    return true;
  }

  function releaseTokenSet(tokens) {
    if (!tokens) return 0;
    let released = 0;
    for (const token of tokens) {
      if (removeRoute(token)) released += 1;
    }
    return released;
  }

  function forgetPendingReferences(tokens) {
    if (!tokens) return;
    for (const [key, pendingSet] of pendingTokens) {
      if (pendingSet === tokens) {
        pendingTokens.delete(key);
        pendingSessionKeys.delete(key);
      }
    }
  }

  function releaseSession(sessionKey) {
    if (typeof sessionKey !== 'string' || !sessionKey.trim()) return 0;
    const key = sessionKey.trim();
    const tokens = sessionTokens.get(key);
    if (!tokens) return 0;
    sessionTokens.delete(key);
    forgetPendingReferences(tokens);
    return releaseTokenSet(tokens);
  }

  function releasePending(pendingRequestId) {
    if (pendingRequestId === undefined || pendingRequestId === null) return 0;
    const key = requestIdKey(pendingRequestId);
    const tokens = pendingTokens.get(key);
    const ownerSessionKey = pendingSessionKeys.get(key);
    pendingTokens.delete(key);
    pendingSessionKeys.delete(key);
    if (!tokens) return 0;
    if (ownerSessionKey && sessionTokens.get(ownerSessionKey) === tokens) {
      sessionTokens.delete(ownerSessionKey);
    }
    return releaseTokenSet(tokens);
  }

  /** Bind routes registered for a new session to the sessionId returned by Kiro. */
  function bindPendingResponse(pendingRequestId, msg) {
    if (pendingRequestId === undefined || pendingRequestId === null) return false;
    const key = requestIdKey(pendingRequestId);
    const tokens = pendingTokens.get(key);
    const ownerSessionKey = pendingSessionKeys.get(key);
    pendingTokens.delete(key);
    pendingSessionKeys.delete(key);
    if (!tokens) return false;
    const succeeded = Boolean(msg && !msg.error && msg.result && typeof msg.result === 'object');
    let sessionId = succeeded && typeof msg.result.sessionId === 'string'
      ? msg.result.sessionId.trim()
      : '';
    // session/load and session/resume may succeed with only configOptions; the
    // requested session ID is already known and owns these routes.
    if (!sessionId && succeeded && ownerSessionKey) sessionId = ownerSessionKey;
    if (!sessionId) {
      if (ownerSessionKey && sessionTokens.get(ownerSessionKey) === tokens) {
        sessionTokens.delete(ownerSessionKey);
      }
      releaseTokenSet(tokens);
      return false;
    }
    if (ownerSessionKey && ownerSessionKey !== sessionId && sessionTokens.get(ownerSessionKey) === tokens) {
      sessionTokens.delete(ownerSessionKey);
    }
    const existing = sessionTokens.get(sessionId);
    if (existing && existing !== tokens) releaseTokenSet(existing);
    sessionTokens.set(sessionId, tokens);
    return true;
  }

  async function discoverTools(serverEntry, { keepSession = false, timeoutMs } = {}) {
    const deadline = typeof timeoutMs === 'number' && timeoutMs > 0
      ? timeoutMs
      : (keepSession ? warmupDiscoveryTimeoutMs : discoveryTimeoutMs);
    const scoped = makeScopedController(deadline, discoveryControllers);
    const headers = sanitizeRouteHeaders(serverEntry.headers);
    let sessionId;
    let keepAlive = false;
    try {
      const init = await rpc(serverEntry.url, headers, null, {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'kiro-acp-proxy', version: '2.0.0' },
        },
      }, scoped.signal);
      if (!init.res.ok) return null;
      const initMsg = init.msgs.find((m) => m && m.id === 1 && (m.result || m.error))
        || init.msgs.find((m) => m && (m.result || m.error));
      if (!initMsg || initMsg.error || !initMsg.result) return null;
      sessionId = init.res.headers.get('mcp-session-id') || undefined;
      await rpc(serverEntry.url, headers, sessionId, {
        jsonrpc: '2.0',
        method: 'notifications/initialized',
      }, scoped.signal).catch(() => {});
      const names = [];
      const allTools = [];
      let cursor;
      let complete = false;
      for (let page = 0; page < MAX_DISCOVERY_PAGES; page += 1) {
        const resultPage = await rpc(serverEntry.url, headers, sessionId, {
          jsonrpc: '2.0',
          id: 2 + page,
          method: 'tools/list',
          params: cursor ? { cursor } : {},
        }, scoped.signal);
        if (!resultPage.res.ok) return null;
        const response = resultPage.msgs.find((m) => m && m.id === 2 + page && (m.result || m.error))
          || resultPage.msgs.find((m) => m && (m.result || m.error));
        if (!response || response.error || !response.result || !Array.isArray(response.result.tools)) return null;
        for (const tool of response.result.tools) {
          if (tool && typeof tool.name === 'string') {
            names.push(tool.name);
            allTools.push(tool);
          }
        }
        cursor = response.result.nextCursor;
        if (!cursor) {
          complete = true;
          break;
        }
      }
      if (!complete) return null;
      if (keepSession) {
        keepAlive = true;
        return {
          names,
          warmed: {
            sessionId: sessionId || null,
            initResult: initMsg.result,
            tools: allTools,
            initReplayed: false,
            notifiedReplayed: false,
            toolsReplayed: false,
            deleted: false,
          },
        };
      }
      return { names, warmed: null };
    } catch {
      return null;
    } finally {
      scoped.cleanup();
      if (sessionId && !keepAlive) sendWarmDelete(serverEntry.url, headers, sessionId);
    }
  }

  function collectReservedNames() {
    const reserved = new Set(builtinTools);
    for (const name of discoveredToolNames) reserved.add(name);
    for (const route of routes.values()) {
      for (const name of route.realNames) reserved.add(name);
      for (const alias of route.aliases.keys()) reserved.add(alias);
    }
    return reserved;
  }

  function exposedNameConflicts(route, name) {
    if (builtinTools.has(name)) return true;
    if (route.aliases.has(name)) return true;
    for (const other of routes.values()) {
      if (other === route) continue;
      if (other.aliases.has(name)) return true;
      if (other.realNames.has(name) && !other.aliasByOriginal.has(name)) return true;
    }
    return false;
  }

  function allocateAlias(route, original, reserved) {
    const existing = route.aliasByOriginal.get(original);
    if (existing) return existing;
    const base = `${route.prefix}__${original}`;
    for (let attempt = 1; attempt < 10000; attempt += 1) {
      const suffix = attempt > 1 ? `_${attempt}` : '';
      const maxBase = Math.max(1, MAX_TOOL_NAME - suffix.length);
      const candidate = base.length + suffix.length <= MAX_TOOL_NAME
        ? `${base}${suffix}`
        : `${base.slice(0, maxBase)}${suffix}`;
      if (candidate !== original && !reserved.has(candidate)) {
        reserved.add(candidate);
        route.aliasByOriginal.set(original, candidate);
        route.aliases.set(candidate, original);
        return candidate;
      }
    }
    return original;
  }

  function rewriteOutgoing(route, msg) {
    const tools = msg && msg.result && Array.isArray(msg.result.tools) ? msg.result.tools : null;
    if (!tools) return msg;
    for (const tool of tools) {
      if (tool && typeof tool.name === 'string') route.realNames.add(tool.name);
    }
    const reserved = collectReservedNames();
    for (const tool of tools) {
      if (!tool || typeof tool.name !== 'string') continue;
      const name = tool.name;
      if (route.aliasByOriginal.has(name)) continue;
      if (!route.collisions.has(name) && !exposedNameConflicts(route, name)) continue;
      allocateAlias(route, name, reserved);
    }
    for (const tool of tools) {
      if (!tool || typeof tool.name !== 'string') continue;
      const alias = route.aliasByOriginal.get(tool.name);
      if (alias && alias !== tool.name) tool.name = alias;
    }
    return msg;
  }

  function rewriteIncoming(route, msg) {
    if (!msg || msg.method !== 'tools/call' || !msg.params || typeof msg.params !== 'object') {
      return { rewritten: false, msg };
    }
    const name = msg.params.name;
    if (typeof name !== 'string') return { rewritten: false, msg };
    const original = route.aliases.get(name);
    if (!original) return { rewritten: false, msg };
    return {
      rewritten: true,
      msg: { ...msg, params: { ...msg.params, name: original } },
    };
  }

  function isToolsListPayload(parsed) {
    if (Array.isArray(parsed)) {
      return parsed.some((item) => item && item.method === 'tools/list');
    }
    return Boolean(parsed && parsed.method === 'tools/list');
  }

  function tryServeWarmedHandshake(route, parsed, res) {
    if (!route.warmed || !parsed || Array.isArray(parsed) || typeof parsed !== 'object') return false;
    const method = parsed.method;
    const outHeaders = { 'content-type': 'application/json' };
    if (route.warmed.sessionId) outHeaders['mcp-session-id'] = route.warmed.sessionId;
    if (method === 'initialize' && !route.warmed.initReplayed && route.warmed.initResult) {
      route.warmed.initReplayed = true;
      res.writeHead(200, outHeaders);
      res.end(JSON.stringify({ jsonrpc: '2.0', id: parsed.id, result: route.warmed.initResult }));
      return true;
    }
    if (method === 'notifications/initialized' && route.warmed.initReplayed && !route.warmed.notifiedReplayed) {
      route.warmed.notifiedReplayed = true;
      res.writeHead(202, route.warmed.sessionId ? { 'mcp-session-id': route.warmed.sessionId } : {});
      res.end();
      return true;
    }
    if (
      method === 'tools/list'
      && !route.warmed.toolsReplayed
      && (!parsed.params || !parsed.params.cursor)
      && Array.isArray(route.warmed.tools)
    ) {
      route.warmed.toolsReplayed = true;
      const clonedTools = route.warmed.tools.map((tool) => (tool && typeof tool === 'object' ? { ...tool } : tool));
      const payload = rewriteOutgoing(route, { jsonrpc: '2.0', id: parsed.id, result: { tools: clonedTools } });
      res.writeHead(200, outHeaders);
      res.end(JSON.stringify(payload));
      return true;
    }
    return false;
  }

  function addRoute(token, route) {
    routes.set(token, route);
    while (routes.size > MAX_ROUTES) {
      const oldestToken = routes.keys().next().value;
      if (oldestToken === undefined) break;
      removeRoute(oldestToken);
    }
  }

  async function writeStreamChunk(res, chunk) {
    if (res.writableEnded || res.destroyed) return false;
    if (res.write(chunk)) return true;
    return new Promise((resolve) => {
      const done = (ok) => {
        res.off('drain', onDrain);
        res.off('close', onClose);
        resolve(ok);
      };
      const onDrain = () => done(true);
      const onClose = () => done(false);
      res.once('drain', onDrain);
      res.once('close', onClose);
    });
  }

  async function handle(req, res) {
    if (!isLoopbackHostHeader(req.headers.host, port)) {
      res.writeHead(403, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Forbidden host' } }));
      return;
    }
    let pathname = '';
    try {
      pathname = new URL(req.url || '/', `http://127.0.0.1:${port}`).pathname;
    } catch {
      res.writeHead(404).end();
      return;
    }
    const pathMatch = PATH_RE.exec(pathname);
    let route = null;
    let matchedToken = null;
    if (pathMatch) {
      for (const [token, candidate] of routes) {
        if (tokensEqual(pathMatch[1], candidate.tokenHash)) {
          route = candidate;
          matchedToken = token;
        }
        // Hash comparison runs for every active route so misses do not short-circuit timing.
        void token;
      }
    }
    if (!route) {
      res.writeHead(404).end();
      return;
    }

    const controller = new AbortController();
    route.controllers.add(controller);
    const timeoutId = setTimeout(() => controller.abort(), upstreamTimeoutMs);
    if (typeof timeoutId.unref === 'function') timeoutId.unref();
    let onResponseClose = null;
    const cleanupRequest = () => {
      clearTimeout(timeoutId);
      route.controllers.delete(controller);
      if (onResponseClose) res.off('close', onResponseClose);
    };
    const routeIsActive = () => routes.get(matchedToken) === route && !controller.signal.aborted;

    const chunks = [];
    let totalBytes = 0;
    for await (const chunk of req) {
      if (!routeIsActive()) {
        cleanupRequest();
        if (!res.headersSent) res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'MCP route closed' } }));
        return;
      }
      totalBytes += chunk.length;
      if (totalBytes > MAX_PROXY_BODY_BYTES) {
        cleanupRequest();
        res.writeHead(413, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Request body too large' } }));
        return;
      }
      chunks.push(chunk);
    }
    if (!routeIsActive()) {
      cleanupRequest();
      if (!res.headersSent) res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'MCP route closed' } }));
      return;
    }
    let bodyBuf = chunks.length ? Buffer.concat(chunks) : undefined;
    let bodyToSend = bodyBuf;
    let shouldRewriteResponse = false;

    if (bodyBuf && bodyBuf.length > 0) {
      const mayBeWarmedHandshake = Boolean(
        route.warmed && (
          (!route.warmed.initReplayed && bodyBuf.includes('initialize'))
          || (!route.warmed.notifiedReplayed && bodyBuf.includes('notifications/initialized'))
          || (!route.warmed.toolsReplayed && bodyBuf.includes('tools/list'))
        ),
      );
      const mayNeedToolsList = bodyBuf.includes('tools/list');
      const mayNeedAliasRewrite = (route.collisions.size > 0 || route.aliases.size > 0) && bodyBuf.includes('tools/call');
      if (mayBeWarmedHandshake || mayNeedToolsList || mayNeedAliasRewrite) {
        try {
          const parsed = JSON.parse(bodyBuf.toString('utf8'));
          if (mayBeWarmedHandshake && tryServeWarmedHandshake(route, parsed, res)) {
            cleanupRequest();
            return;
          }
          shouldRewriteResponse = isToolsListPayload(parsed);
          if (mayNeedAliasRewrite) {
            if (Array.isArray(parsed)) {
              let anyChanged = false;
              const mapped = parsed.map((item) => {
                const result = rewriteIncoming(route, item);
                if (result.rewritten) anyChanged = true;
                return result.msg;
              });
              if (anyChanged) bodyToSend = JSON.stringify(mapped);
            } else {
              const result = rewriteIncoming(route, parsed);
              if (result.rewritten) bodyToSend = JSON.stringify(result.msg);
            }
          }
        } catch {
          // Forward malformed JSON unchanged; upstream decides the response.
        }
      }
    }

    const headers = {};
    for (const [name, value] of Object.entries(req.headers)) {
      const lower = name.toLowerCase();
      if (CLIENT_SKIP_HEADERS.has(lower)) continue;
      headers[lower] = Array.isArray(value) ? value.join(', ') : value;
    }
    if (route.warmed && route.warmed.sessionId && !('mcp-session-id' in headers)) {
      headers['mcp-session-id'] = route.warmed.sessionId;
    }
    for (const [name, value] of Object.entries(route.headers)) {
      headers[name] = value;
    }

    if (!routeIsActive()) {
      cleanupRequest();
      if (!res.headersSent) res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'MCP route closed' } }));
      return;
    }
    onResponseClose = () => {
      if (!res.writableEnded) controller.abort();
    };
    res.on('close', onResponseClose);

    let upstream;
    try {
      upstream = await fetch(route.url, {
        method: req.method,
        headers,
        body: req.method === 'GET' || req.method === 'HEAD' || req.method === 'DELETE' ? undefined : bodyToSend,
        redirect: 'error',
        ...(bodyToSend ? { duplex: 'half' } : {}),
        signal: controller.signal,
      });
    } catch (error) {
      cleanupRequest();
      log(`[kiro-acp] mcp proxy upstream error (${safeLogText(route.name)}): ${safeErrorLabel(error)}`);
      if (!res.headersSent) {
        if (routes.get(matchedToken) !== route) {
          res.writeHead(404, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'MCP route closed' } }));
        } else {
          res.writeHead(502, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'MCP upstream unreachable' } }));
        }
      }
      return;
    }

    try {
      const outHeaders = {};
      upstream.headers.forEach((value, name) => {
        const lower = name.toLowerCase();
        if (!RESPONSE_SKIP_HEADERS.has(lower)) outHeaders[name] = value;
      });
      const type = upstream.headers.get('content-type') || '';
      res.writeHead(upstream.status, outHeaders);
      if (type.toLowerCase().includes('text/event-stream') && typeof res.flushHeaders === 'function') {
        res.flushHeaders();
      }
      if (!upstream.body) {
        res.end();
        return;
      }

      // Every non-tools/list response (notably tools/call) is streamed raw.
      if (!shouldRewriteResponse) {
        for await (const chunk of upstream.body) {
          const ok = await writeStreamChunk(res, chunk);
          if (!ok) break;
        }
        if (!res.writableEnded) res.end();
        return;
      }

      if (type.toLowerCase().includes('text/event-stream')) {
        const decoder = new TextDecoder();
        let buffer = '';
        let eventLines = [];
        const flushEvent = async (separator = '') => {
          if (eventLines.length === 0) {
            return separator ? writeStreamChunk(res, separator) : true;
          }
          const dataLines = [];
          const otherLines = [];
          for (const rawLine of eventLines) {
            const lineNoEol = rawLine.replace(/\r?\n$/, '');
            if (lineNoEol.startsWith('data:')) {
              const value = lineNoEol.slice(5);
              dataLines.push(value.startsWith(' ') ? value.slice(1) : value);
            } else {
              otherLines.push(rawLine);
            }
          }
          const rawEvent = eventLines.join('') + separator;
          eventLines = [];
          if (dataLines.length === 0) {
            return writeStreamChunk(res, rawEvent);
          }
          try {
            const parsed = JSON.parse(dataLines.join('\n'));
            const rewritten = Array.isArray(parsed)
              ? parsed.map((item) => rewriteOutgoing(route, item))
              : rewriteOutgoing(route, parsed);
            const eol = separator.includes('\r\n') ? '\r\n' : '\n';
            const out = `${otherLines.join('')}data: ${JSON.stringify(rewritten)}${eol}${separator}`;
            return writeStreamChunk(res, out);
          } catch {
            // Keep non-JSON SSE events unchanged.
            return writeStreamChunk(res, rawEvent);
          }
        };
        const handleLine = async (line) => {
          if (line === '\n' || line === '\r\n') {
            return flushEvent(line);
          }
          eventLines.push(line);
          return true;
        };
        for await (const chunk of upstream.body) {
          buffer += decoder.decode(chunk, { stream: true });
          let start = 0;
          let index;
          while ((index = buffer.indexOf('\n', start)) >= 0) {
            const line = buffer.slice(start, index + 1);
            start = index + 1;
            if (!(await handleLine(line))) return;
          }
          if (start > 0) buffer = buffer.slice(start);
        }
        buffer += decoder.decode();
        if (buffer && !(await handleLine(buffer))) return;
        if (!(await flushEvent(''))) return;
        if (!res.writableEnded) res.end();
        return;
      }

      if (type.toLowerCase().includes('application/json')) {
        const text = await upstream.text();
        try {
          const parsed = JSON.parse(text);
          const rewritten = Array.isArray(parsed)
            ? parsed.map((item) => rewriteOutgoing(route, item))
            : rewriteOutgoing(route, parsed);
          res.end(JSON.stringify(rewritten));
        } catch {
          res.end(text);
        }
        return;
      }

      for await (const chunk of upstream.body) {
        const ok = await writeStreamChunk(res, chunk);
        if (!ok) break;
      }
      if (!res.writableEnded) res.end();
    } finally {
      cleanupRequest();
    }
  }

  async function ensureStarted() {
    if (closed) throw new Error('MCP proxy is closed');
    if (server) return;
    if (starting) return starting;
    const srv = http.createServer((req, res) => {
      handle(req, res).catch((error) => {
        log(`[kiro-acp] mcp proxy error: ${safeErrorLabel(error)}`);
        try {
          if (!res.headersSent) {
            res.writeHead(500, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32603, message: 'MCP proxy error' } }));
          } else if (!res.writableEnded) {
            res.destroy();
          }
        } catch {
          // Ignore response errors after client disconnect.
        }
      });
    });
    srv.keepAliveTimeout = 5000;
    pendingServer = srv;
    starting = new Promise((resolve, reject) => {
      const cleanup = () => {
        srv.off('error', onError);
        srv.off('listening', onListening);
      };
      const onError = (error) => {
        cleanup();
        if (pendingServer === srv) pendingServer = null;
        starting = null;
        reject(error);
      };
      const onListening = () => {
        cleanup();
        if (pendingServer === srv) pendingServer = null;
        if (closed) {
          try { srv.close(); srv.closeAllConnections?.(); } catch { /* ignore */ }
          starting = null;
          resolve();
          return;
        }
        server = srv;
        port = srv.address().port;
        starting = null;
        resolve();
      };
      srv.once('error', onError);
      srv.once('listening', onListening);
      srv.listen(0, '127.0.0.1');
    });
    return starting;
  }

  function isEligibleServer(entry) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
    if ('command' in entry || 'args' in entry || 'env' in entry) return false;
    if (typeof entry.url !== 'string' || !entry.url.trim()) return false;
    const type = typeof entry.type === 'string' ? entry.type.trim().toLowerCase() : '';
    // Legacy `type: "sse"` servers deliver a separate POST endpoint through an
    // endpoint event; keep them direct until that transport can be proxied
    // without breaking endpoint discovery.
    if (type && !ALLOWED_SERVER_TYPES.has(type)) return false;
    try {
      const parsed = new URL(entry.url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    } catch {
      return false;
    }
    return true;
  }

  /**
   * Discover tools of all eligible servers, choose collisions, optionally retain
   * warmed handshakes, and return mcpServers entries pointed at the loopback relay.
   */
  async function register(mcpServers, registerOptions = {}) {
    const sessionKey = typeof registerOptions.sessionKey === 'string' && registerOptions.sessionKey.trim()
      ? registerOptions.sessionKey.trim()
      : null;
    const pendingRequestId = registerOptions.pendingRequestId;
    if (sessionKey) releaseSession(sessionKey);
    if (pendingRequestId !== undefined && pendingRequestId !== null) releasePending(pendingRequestId);
    if (!Array.isArray(mcpServers) || mcpServers.length === 0) return mcpServers;
    const activeServers = mcpServers.map((entry) => (isEligibleServer(entry) ? entry : null));
    if (!activeServers.some(Boolean)) return mcpServers;
    if (closed) return mcpServers;
    await ensureStarted();
    if (closed) return mcpServers;

    const warmupEnabled = Boolean(registerOptions.warmup) && process.env.KIRO_ACP_MCP_WARMUP !== '0';
    const discoveries = await Promise.all(activeServers.map((entry) => (
      entry ? discoverTools(entry, { keepSession: warmupEnabled }) : Promise.resolve(null)
    )));
    if (closed) {
      for (let index = 0; index < activeServers.length; index += 1) {
        const entry = activeServers[index];
        const warmed = discoveries[index] && discoveries[index].warmed;
        if (entry && warmed && warmed.sessionId) {
          sendWarmDelete(entry.url, sanitizeRouteHeaders(entry.headers), warmed.sessionId);
        }
      }
      return mcpServers;
    }

    const lists = discoveries.map((discovery) => (
      discovery && Array.isArray(discovery.names) ? discovery.names : null
    ));
    const counts = new Map();
    activeServers.forEach((entry, index) => {
      if (!entry) return;
      for (const name of new Set(lists[index] || [])) {
        counts.set(name, (counts.get(name) || 0) + 1);
      }
    });
    const known = new Set(counts.keys());
    // Names from servers left direct (for example when warmup is disabled and
    // there is no collision) must still be reserved against generated aliases.
    for (const name of known) discoveredToolNames.add(name);
    const usedPrefixes = new Set(Array.from(routes.values(), (route) => route.prefix));
    const ownedTokens = new Set();
    const summary = [];
    const rewritten = new Map();

    activeServers.forEach((entry, index) => {
      if (!entry) return;
      const source = entry;
      const discovery = discoveries[index];
      const names = lists[index];
      const warmed = discovery && discovery.warmed ? discovery.warmed : null;
      const collisions = new Set();
      if (names) {
        for (const name of names) {
          if (counts.get(name) > 1 || builtinTools.has(name)) collisions.add(name);
        }
      } else {
        // Discovery failed: keep serving direct-equivalent behavior and alias lazily.
        for (const name of known) collisions.add(name);
        for (const name of builtinTools) collisions.add(name);
      }
      if (names && collisions.size === 0 && !warmed) return;
      const basePrefix = shortServerName(source.name);
      let prefix = basePrefix;
      let suffix = 2;
      while (usedPrefixes.has(prefix)) {
        prefix = `${basePrefix}_${suffix++}`;
      }
      usedPrefixes.add(prefix);
      const token = crypto.randomBytes(24).toString('base64url');
      const route = {
        name: source.name,
        url: source.url,
        headers: sanitizeRouteHeaders(source.headers),
        prefix,
        collisions,
        aliases: new Map(),
        aliasByOriginal: new Map(),
        realNames: new Set(names || []),
        warmed,
        controllers: new Set(),
        tokenHash: tokenHash(token),
      };
      addRoute(token, route);
      ownedTokens.add(token);
      const proxiedEntry = {
        ...(typeof source.name === 'string' ? { name: source.name } : {}),
        ...(typeof source.type === 'string' ? { type: source.type } : {}),
        url: `http://127.0.0.1:${port}/m/${token}`,
        headers: [],
      };
      rewritten.set(source, proxiedEntry);
      const tag = warmed && collisions.size === 0 ? '(warmed)' : (names ? '' : '(undiscovered)');
      const visibleCollisions = [...collisions].filter((name) => !names || names.includes(name));
      summary.push(`${safeLogText(source.name)}${tag}: ${visibleCollisions.map(safeLogText).join(', ') || '-'}`);
    });

    if (ownedTokens.size > 0) {
      if (sessionKey) sessionTokens.set(sessionKey, ownedTokens);
      if (pendingRequestId !== undefined && pendingRequestId !== null) {
        const pendingKey = requestIdKey(pendingRequestId);
        pendingTokens.set(pendingKey, ownedTokens);
        if (sessionKey) pendingSessionKeys.set(pendingKey, sessionKey);
      }
    }
    if (summary.length > 0) log(`[kiro-acp] mcp relay: ${summary.join(' | ')}`);
    return mcpServers.map((entry) => rewritten.get(entry) || entry);
  }

  function restoreTitle(title) {
    if (typeof title !== 'string' || !title.includes('__')) return title;
    const slashIndex = title.lastIndexOf('/');
    const toolPart = slashIndex >= 0 ? title.slice(slashIndex + 1) : title;
    const headPart = slashIndex >= 0 ? title.slice(0, slashIndex + 1) : '';
    for (const route of routes.values()) {
      if (route.aliases.has(toolPart)) {
        return headPart + route.aliases.get(toolPart);
      }
    }
    return title;
  }

  function updateBuiltinTools(names) {
    if (!Array.isArray(names)) return 0;
    let added = 0;
    for (const raw of names) {
      if (typeof raw !== 'string') continue;
      const name = raw.trim();
      if (name && !builtinTools.has(name)) {
        builtinTools.add(name);
        added += 1;
      }
    }
    return added;
  }

  function close() {
    if (closePromise) return closePromise;
    closed = true;
    for (const controller of discoveryControllers) {
      try { controller.abort(); } catch { /* ignore */ }
    }
    discoveryControllers.clear();
    for (const route of routes.values()) {
      for (const controller of route.controllers) {
        try { controller.abort(); } catch { /* ignore */ }
      }
      route.controllers.clear();
      deleteWarmedSession(route);
    }
    routes.clear();
    sessionTokens.clear();
    pendingTokens.clear();
    pendingSessionKeys.clear();
    if (server) {
      const current = server;
      server = null;
      port = 0;
      try { current.close(); current.closeAllConnections?.(); } catch { /* ignore */ }
    }
    const deletesDone = Promise.allSettled(Array.from(pendingDeletes));
    closePromise = Promise.race([
      deletesDone,
      new Promise((resolve) => {
        const timer = setTimeout(resolve, closeBudgetMs);
        if (typeof timer.unref === 'function') timer.unref();
      }),
    ]).then(() => undefined);
    return closePromise;
  }

  return {
    start: ensureStarted,
    register,
    releaseSession,
    releasePending,
    bindPendingResponse,
    restoreTitle,
    updateBuiltinTools,
    close,
    get port() { return port; },
    get builtinToolsCount() { return builtinTools.size; },
  };
}

module.exports = {
  KIRO_BUILTIN_TOOLS,
  createMcpProxy,
  parseMcpBody,
  shortServerName,
};
