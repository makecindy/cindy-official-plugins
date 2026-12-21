'use strict';

// Node side of the DingTalk plugin. Cindy injects the signed-in user's OAuth
// access token into the methods bound in ghost.json; this file adds it as the
// two headers DingTalk's MCP gateway expects and sends nothing else anywhere.
const { createHash, randomUUID } = require('node:crypto');
const wire = require('../modules/wire.js');
const { createStream } = require('./stream.cjs');

const TOKEN_KEY = 'dingtalk_token';
const HOSTS = new Set(['mcp-gw.dingtalk.com', 'mcp.dingtalk.com']);
const SECRET_METHODS = new Set([
  'mcp/list', 'mcp/call', 'access/status', 'access/admins', 'access/apply',
  'event/subscribe', 'event/cancel', 'stream/start',
]);
const PRE_CONNECT = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ERR_INVALID_URL', 'UND_ERR_CONNECT_TIMEOUT', 'ENETUNREACH', 'EHOSTUNREACH']);
const CHUNK = 128 * 1024;
const rejected = { ok: false, rejected: true };
const pending = new Map();
const sessionsByToken = new Map();
const stream = createStream();

function chunk(text) {
  if (text.length <= CHUNK) return { ok: true, body: text };
  if (pending.size >= 8) return { ok: false, errorCode: 'BUSY', sent: false };
  const next = randomUUID();
  const timer = setTimeout(() => pending.delete(next), 30000);
  timer.unref?.();
  pending.set(next, { text: text.slice(CHUNK), timer });
  return { ok: true, body: text.slice(0, CHUNK), next };
}

function readChunk(next) {
  const item = typeof next === 'string' ? pending.get(next) : undefined;
  if (!item) return { ok: false, errorCode: 'NOT_FOUND', sent: false };
  clearTimeout(item.timer);
  pending.delete(next);
  return chunk(item.text);
}

// MCP sessions are reused per account; the key is a one-way fingerprint.
function sessionsFor(token) {
  const key = createHash('sha256').update(token).digest('hex').slice(0, 32);
  let sessions = sessionsByToken.get(key);
  if (!sessions) {
    sessions = new Map();
    sessionsByToken.set(key, sessions);
    if (sessionsByToken.size > 4) sessionsByToken.delete(sessionsByToken.keys().next().value);
  }
  return sessions;
}

async function readText(response) {
  const decoder = new TextDecoder('utf-8');
  let size = 0;
  let text = '';
  if (!response.body) return '';
  for await (const bytes of response.body) {
    size += bytes.byteLength;
    if (size > wire.DT_RESPONSE_LIMIT) throw new wire.DtWireError('DINGTALK_RESPONSE_TOO_LARGE', true);
    text += decoder.decode(bytes, { stream: true });
  }
  return text + decoder.decode();
}

function nodePost(token, send) {
  return async (url, headers, body, method = 'POST') => {
    const target = new URL(url);
    if (target.protocol !== 'https:' || !HOSTS.has(target.hostname) || target.username || target.password) {
      throw new wire.DtWireError('UNTRUSTED_URL', false);
    }
    let response;
    try {
      response = await send(target.href, {
        method,
        redirect: 'manual',
        headers: { ...headers, Authorization: 'Bearer ' + token, 'x-user-access-token': token },
        ...(body === undefined ? {} : { body }),
        signal: AbortSignal.timeout(30000),
      });
    } catch (error) {
      const code = error?.cause?.code ?? error?.code;
      throw new wire.DtWireError(error?.name === 'TimeoutError' ? 'DINGTALK_TIMEOUT' : 'DINGTALK_NETWORK', !PRE_CONNECT.has(code));
    }
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel?.().catch(() => {});
      throw new wire.DtWireError('DINGTALK_REDIRECT', method !== 'GET');
    }
    const text = await readText(response);
    const plain = {};
    response.headers?.forEach?.((value, key) => { plain[key.toLowerCase()] = value; });
    return { status: response.status, headers: plain, text };
  };
}

function failure(error, token, method) {
  if (!(error instanceof wire.DtWireError)) return { ok: false, errorCode: 'INTERNAL', sent: method === 'mcp/call' || method === 'access/apply' };
  const detail = typeof error.detail === 'string' && !error.detail.includes(token) ? error.detail : '';
  return {
    ok: false, errorCode: error.code, sent: error.sent === true,
    ...(Number.isInteger(error.status) ? { status: error.status } : {}), ...(detail ? { detail } : {}),
  };
}

async function handle(request, deps = {}) {
  const method = request?.method;
  const params = request?.params && typeof request.params === 'object' ? request.params : {};
  if (method === 'mcp/read') return readChunk(params.next);
  if (method === 'stream/poll') return stream.poll();
  if (method === 'stream/stop') return stream.stop();
  if (!SECRET_METHODS.has(method)) return rejected;
  const token = request.cindy?.secrets?.[TOKEN_KEY];
  if (typeof token !== 'string' || !/^[!-~]{8,4096}$/.test(token)) return { ok: false, errorCode: 'AUTH_REQUIRED', sent: false };
  const post = nodePost(token, deps.fetch ?? fetch);
  try {
    let data;
    switch (method) {
      case 'mcp/list': data = await wire.dtListTools(post, sessionsFor(token), params.server); break;
      case 'mcp/call': data = await wire.dtCallTool(post, sessionsFor(token), params.server, params.name, params.arguments); break;
      case 'access/status': data = await wire.dtAccessStatus(post); break;
      case 'access/admins': data = { admins: await wire.dtAccessAdmins(post) }; break;
      case 'access/apply': data = await wire.dtAccessApply(post, params.adminStaffId); break;
      case 'event/subscribe': data = await wire.dtSubscribe(post, params); break;
      case 'event/cancel': data = await wire.dtUnsubscribe(post, params); break;
      case 'stream/start': return stream.start(await wire.dtStreamTicket(post, params.clientId), deps.WebSocket);
    }
    const text = JSON.stringify(data);
    // Never hand a response that echoes the credential back to the plugin.
    if (text.includes(token)) return { ok: false, errorCode: 'DINGTALK_BAD_RESPONSE', sent: method === 'mcp/call' };
    return chunk(text);
  } catch (error) {
    return failure(error, token, method);
  }
}

module.exports = { handle };
