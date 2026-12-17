'use strict';

const { office } = require('./office.cjs');
const { wsFollow } = require('./ws-follow.cjs');
const { randomUUID } = require('node:crypto');
const { mcpTarget, sseReader, rpcResponse, MCP_RESPONSE_LIMIT, MCP_VERSIONS } = require('../modules/mcp-wire.js');

const methods = new Set(['initialize', 'notifications/initialized', 'tools/list', 'tools/call']);
const pending = new Map();
const failed = { ok: false };
const rejected = { ok: false, rejected: true };

// stdout is limited to 1 MiB per line, including JSON escaping. Cache only
// screened response data. A continuation has no secret binding and never POSTs.
function chunk(text) {
  const length = 128 * 1024;
  if (text.length <= length) return { ok: true, body: text };
  if (pending.size >= 8) return failed;
  const next = randomUUID();
  const timer = setTimeout(() => pending.delete(next), 30000);
  timer.unref();
  pending.set(next, { text: text.slice(length), timer });
  return { ok: true, body: text.slice(0, length), next };
}

function readChunk(next) {
  const item = pending.get(next);
  if (!item) return failed;
  clearTimeout(item.timer);
  pending.delete(next);
  return chunk(item.text);
}

// The request supplies only a reference. The origin, path, key and validity
// are all pinned together in the value injected by Cindy for this method.
function resolveLink(request) {
  const slot = /^mcp\/post([1-4])$/.exec(request.method)?.[1];
  const endpoint = request.params?.endpoint;
  if (!slot || endpoint?.slot !== Number(slot)) return;
  const sealed = JSON.parse(request.cindy.secrets['wecom_mcp_' + slot]);
  if (!sealed.binding || sealed.binding !== endpoint.binding) return;
  const entry = sealed.entries.find((item) => item.module === endpoint.module);
  if (!entry || entry.url !== endpoint.url || entry.expiresAt !== endpoint.expiresAt ||
      (entry.expiresAt !== null && !(entry.expiresAt > Date.now()))) return;
  const url = new URL(entry.url);
  const path = mcpTarget(url);
  if (!path || url.search || url.href !== entry.url || (path[1] && path[1] !== entry.module)) return;
  const { name, value } = entry.credential;
  if (!['uaKey', 'apikey'].includes(name) || typeof value !== 'string' || !value || value.length > 1536 ||
      /[\u0000-\u0020\u007f]/.test(value)) return;
  url.searchParams.set(name, value);
  return { url, value };
}

async function readMessage(response, id) {
  const type = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const sse = type === 'text/event-stream' && sseReader(id);
  if (!sse && type && type !== 'application/json' && !type.endsWith('+json')) return;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const parts = [];
  let size = 0;
  for await (const bytes of response.body) {
    size += bytes.byteLength;
    if (size > MCP_RESPONSE_LIMIT) return;
    const text = decoder.decode(bytes, { stream: true });
    if (sse) {
      const result = sse(text);
      if (result) return result;
    } else parts.push(text);
  }
  return sse ? sse(decoder.decode(), true) : JSON.parse(parts.join('') + decoder.decode());
}

async function handle(request, send = fetch, wsFactory) {
  if (typeof request.method === 'string' && request.method.startsWith('ws/')) return wsFollow(request, wsFactory);
  if (typeof request.method === 'string' && request.method.startsWith('office/')) return office(request, send, chunk);
  if (request.method === 'mcp/read') return readChunk(request.params?.next);
  let link;
  try { link = resolveLink(request); } catch { return rejected; }
  const { rpc, session } = request.params ?? {};
  if (!link || rpc?.jsonrpc !== '2.0' || !methods.has(rpc.method)) return rejected;
  const headers = { Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' };
  if (session) {
    if (!MCP_VERSIONS.has(session.version) ||
        (session.id !== undefined && !/^[!-~]{1,512}$/.test(session.id))) return rejected;
    headers['MCP-Protocol-Version'] = session.version;
    if (session.id) headers['Mcp-Session-Id'] = session.id;
  }
  try {
    const response = await send(link.url, {
      method: 'POST', redirect: 'error', headers, body: JSON.stringify(rpc), signal: AbortSignal.timeout(25000),
    });
    const status = response.status;
    if (!response.ok || rpc.method === 'notifications/initialized') {
      await response.body?.cancel().catch(() => {});
      return { ok: true, status };
    }
    const message = await readMessage(response, rpc.id);
    if (!rpcResponse(message, rpc.id)) return failed;
    const sessionId = response.headers.get('mcp-session-id');
    if (sessionId !== null && !/^[!-~]{1,512}$/.test(sessionId)) return failed;
    const body = JSON.stringify(message);
    // Never forward an echoed request URL, including in an error or a session header.
    const encodings = [JSON.stringify(link.value).slice(1, -1), encodeURIComponent(link.value),
      link.url.search.slice(link.url.search.indexOf('=') + 1)];
    if (encodings.some((key) => body.includes(key) || sessionId?.includes(key)) ||
        /[?&](?:uaKey|apikey)=/i.test(body) || Buffer.byteLength(body) > MCP_RESPONSE_LIMIT) return failed;
    return { ...chunk(body), status, headers: sessionId ? { 'mcp-session-id': sessionId } : {} };
  } catch {
    // fetch exceptions can include the private URL and a POST may have landed.
    return failed;
  }
}

module.exports = { handle };
