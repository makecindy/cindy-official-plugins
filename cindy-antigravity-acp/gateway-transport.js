'use strict';

const http = require('node:http');
const https = require('node:https');
const { randomBytes, timingSafeEqual } = require('node:crypto');
const { pipeline } = require('node:stream');
const { parseFutureResetMs } = require('./agy-account-errors.js');
const { endpoint, needsHttpConsent } = require('./gateway-account.js');

function permitted(method, raw) {
  if (typeof raw !== 'string' || raw.length > 8192) return false;
  const [pathname, query = ''] = raw.split('?');
  if (raw.includes('#') || raw.indexOf('?') !== raw.lastIndexOf('?')) return false;
  const list = method === 'GET' && /^\/v1(?:beta)?\/models$/.test(pathname);
  const generate = method === 'POST' &&
    /^\/v1(?:beta)?\/models\/[a-z0-9_-][a-z0-9._-]*(?:\/[a-z0-9_-][a-z0-9._-]*)*:(?:streamGenerateContent|generateContent|countTokens)$/i.test(pathname);
  if (!list && !generate) return false;
  const allowed = list ? ['pageSize', 'pageToken', 'page_size', 'page_token'] : ['alt'];
  return [...new URLSearchParams(query).keys()].every(key => allowed.includes(key));
}

function gatewayError(status, raw, retry, keys) {
  let error;
  try {
    const parsed = JSON.parse(raw);
    error = parsed?.error || parsed;
  } catch {}
  const details = Array.isArray(error?.details) ? error.details.filter(item => item && typeof item === 'object') : [];
  const detail = details.find(item => typeof item.reason === 'string');
  const retryInfo = details.find(item => typeof item.retryDelay === 'string');
  const message = typeof error?.message === 'string' ? error.message : '';
  const reason = [error?.status, error?.reason, detail?.reason, message].filter(value => typeof value === 'string').join(' ');
  const now = Date.now();
  const delay = /^(\d{1,7})(?:\.\d+)?s$/.exec(retryInfo?.retryDelay || '');
  const reset = parseFutureResetMs(error, message, now) || parseFutureResetMs(detail, '', now)
    || (/^\d{1,7}$/.test(retry) ? now + Number(retry) * 1000 : Date.parse(retry))
    || (delay && now + Number(delay[1]) * 1000);
  const seconds = reset > now && reset <= now + 86400000 * 8 ? Math.ceil((reset - now) / 1000) : 0;
  let label = '';
  if (status === 401 || (status === 403 && /unauthenticated|invalid[_ ]?(api[_ ]?)?key|token expired/i.test(reason))) label = 'UNAUTHENTICATED';
  else if (status === 503 || status === 529 || /MODEL_CAPACITY_EXHAUSTED|OVERLOADED/.test(reason)) label = 'MODEL_CAPACITY_EXHAUSTED';
  else if (status === 429 || /QUOTA_EXHAUSTED/.test(reason)) label = 'QUOTA_EXHAUSTED';
  else if (status === 403) label = 'PERMISSION_DENIED';
  else if (status === 400) label = 'INVALID_ARGUMENT';
  let safe = message;
  for (const key of keys) safe = safe.replaceAll(key, '[redacted]').replaceAll(encodeURIComponent(key), '[redacted]');
  safe = safe.replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/(?:https?:\/\/|Bearer\s+|(?:authorization|token|password|api[_-]?key|secret)\s*[:=]\s*(?:Bearer\s+)?)\S+/gi, '[redacted]')
    .slice(0, 768).trim();
  const text = ['Gateway HTTP ' + status, label, seconds && 'retry after ' + seconds + (seconds === 1 ? ' second' : ' seconds'), safe].filter(Boolean).join(' · ');
  return { seconds, body: JSON.stringify({ error: { code: status, status: label || 'UNKNOWN', message: text } }) };
}

function forwardError(response, res, status, keys) {
  let bytes = 0;
  const chunks = [];
  function send(raw) {
    if (res.headersSent || res.destroyed) return;
    const result = gatewayError(status, raw, response.headers['retry-after'], keys);
    const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
    if (result.seconds) headers['retry-after'] = String(result.seconds);
    res.writeHead(status, headers);
    res.end(result.body);
  }
  response.on('error', () => send(''));
  response.on('data', part => {
    bytes += part.length;
    if (bytes <= 65536) chunks.push(part);
    else {
      send('');
      response.destroy();
    }
  });
  response.once('end', () => send(Buffer.concat(chunks).toString('utf8')));
}

async function openGatewayTransport(profile, discoveryOnly = false) {
  if (!profile?.url || endpoint(profile.url) !== profile.url || !profile.key) throw new Error('Invalid gateway profile');
  const { url, key: upstreamKey, boundOrigin } = profile;
  const target = new URL(url);
  if (needsHttpConsent(profile) || (boundOrigin !== undefined && target.origin !== boundOrigin)) {
    throw new Error('Gateway origin is not authorized');
  }
  const client = target.protocol === 'https:' ? https : http;
  let failure;
  const key = randomBytes(32).toString('hex');
  const authorization = Buffer.from('Bearer ' + key);
  const active = new Set();
  let closed = false;
  const server = http.createServer((req, res) => {
    const supplied = Buffer.from(req.headers.authorization || '');
    const fail = status => {
      if (res.headersSent) return res.destroy();
      res.writeHead(status, { connection: 'close' });
      res.end();
    };
    if (closed || req.headers.host !== '127.0.0.1:' + server.address().port ||
        supplied.length !== authorization.length || !timingSafeEqual(supplied, authorization)) return fail(401);
    if ((discoveryOnly && req.method !== 'GET') || !permitted(req.method, req.url)) return fail(404);
    const headers = { authorization: 'Bearer ' + upstreamKey, 'accept-encoding': 'identity' };
    for (const name of ['content-type', 'accept', 'user-agent', 'x-goog-api-client']) {
      if (req.headers[name]) headers[name] = req.headers[name];
    }
    if (req.method === 'POST' && /^\d+$/.test(req.headers['content-length'] || '')) {
      headers['content-length'] = req.headers['content-length'];
    }
    const destination = new URL(url + req.url);
    if (destination.origin !== target.origin) return fail(403);
    const upstream = client.request(destination, { method: req.method, headers, agent: false, rejectUnauthorized: true }, response => {
      const status = response.statusCode || 502;
      if (status >= 400 && status <= 599) return forwardError(response, res, status, [upstreamKey, key]);
      if (status < 200 || status >= 300) {
        if (status >= 300 && status < 400) failure = 'redirect';
        response.destroy();
        return fail(502);
      }
      res.writeHead(status, { 'content-type': response.headers['content-type'] || 'application/json' });
      pipeline(response, res, () => {});
    });
    active.add(upstream);
    upstream.on('error', error => {
      if (res.writableEnded || res.destroyed) return;
      failure ||= /CERT|TLS|SSL|ISSUER|SELF_SIGNED/.test(error.code || '') ? 'tls' : 'network';
      fail(502);
    });
    upstream.setTimeout(req.method === 'GET' ? 15000 : 300000, () => {
      failure ||= 'timeout';
      upstream.destroy();
    });
    res.once('close', () => { active.delete(upstream); upstream.destroy(); });
    req.on('error', () => upstream.destroy());
    req.pipe(upstream);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    get failure() { return failure; },
    account: { url: 'http://127.0.0.1:' + server.address().port, key },
    close() {
      if (closed) return;
      closed = true;
      server.close();
      server.closeAllConnections();
      for (const request of active) request.destroy();
      active.clear();
    },
  };
}

module.exports = { openGatewayTransport };
