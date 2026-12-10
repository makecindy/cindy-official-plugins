'use strict';

/**
 * Warm MCP connections for a task whose files are on another computer.
 *
 * agy gives the MCP servers of a new session five seconds to connect (checked against agy
 * 1.5.17: "Failed to preload the session's MCP servers: context deadline exceeded"). A server
 * that is not ready by then is not declared to the model: the session starts without Cindy's
 * file and command tools, and the model reports them as missing. Each server takes five round
 * trips in a row (server/discover, initialize, notifications/initialized, GET, tools/list). In a
 * remote-workspace task every round trip crosses the device link to the computer the project is
 * on, so a link at about one second per round trip already misses the deadline.
 *
 * So the handshake is done before agy starts its clock. While the session process starts, this
 * module sends each server the same requests agy will send and keeps the answers. Cindy's
 * `session/new` is passed on once that is done (or after WARMUP_DEADLINE_MS). agy then talks to a
 * loopback relay that answers those first requests from the kept answers at once and passes
 * everything else, tools/call included, to the server unchanged on the same MCP session.
 *
 * It only ever falls back to what happens without it. A server that could not be warmed in time
 * is given to agy at its own address. A handshake request that differs from the one sent ahead
 * (another agy version) goes to the server as it is, and from then on so does everything of that
 * server. A kept answer is given only to a request carrying the authorization Cindy gave for that
 * server and asking exactly what was sent ahead; any other request goes to the server, which
 * decides, and leaves the kept answers in place. Only servers on this computer's loopback address are warmed (Cindy's tunnel to the other
 * computer is one), so the plugin itself reaches nothing beyond this computer. The relay listens on
 * 127.0.0.1 behind a random path segment, holds no credential of its own (agy sends the headers
 * Cindy gave it) and forwards only to the address Cindy named.
 */

const crypto = require('node:crypto');
const http = require('node:http');

/** The longest `session/new` waits for the handshakes; Cindy waits 60 s for its answer. */
const WARMUP_DEADLINE_MS = 20_000;
/** After the deadline or close(), how long an initialize already sent may still take to name its session. */
const INITIALIZE_GRACE_MS = 3_000;
/** How long one DELETE of a warmed session may take. */
const DELETE_TIMEOUT_MS = 2_000;
/**
 * The longest close() takes: a late initialize, then the DELETE of the session it names. Whatever is
 * still open after that is ended by Cindy on the task's computer, which closes every MCP session of
 * a remote run when the run ends.
 */
const CLOSE_BUDGET_MS = INITIALIZE_GRACE_MS + DELETE_TIMEOUT_MS + 250;
/** What agy 1.5.17 sends; a request that does not match is not answered from the warm-up. */
const CLIENT_INFO = Object.freeze({ name: 'antigravity-client', version: 'v1.0.0' });
const CLIENT_CAPABILITIES = Object.freeze({ elicitation: { form: {}, url: {} }, roots: { listChanged: true } });
const INITIALIZE_PROTOCOL = '2025-11-25';
const DISCOVER_PROTOCOL = '2026-07-28';
const META = 'io.modelcontextprotocol/';
/** The params of the handshake requests sent ahead; agy's must be the same to get the kept answer. */
const DISCOVER_PARAMS = Object.freeze({ _meta: {
  [`${META}clientCapabilities`]: CLIENT_CAPABILITIES, [`${META}clientInfo`]: CLIENT_INFO, [`${META}protocolVersion`]: DISCOVER_PROTOCOL,
} });
const INITIALIZE_PARAMS = Object.freeze({ clientInfo: CLIENT_INFO, protocolVersion: INITIALIZE_PROTOCOL, capabilities: CLIENT_CAPABILITIES });
const ACCEPT = 'application/json, text/event-stream';
/** Request headers that describe this hop only. */
const HOP_HEADERS = new Set(['host', 'connection', 'content-length', 'transfer-encoding', 'keep-alive', 'upgrade', 'proxy-connection']);
/** Answers larger than this are not kept (a tools/list of a few hundred KB is the largest expected). */
const MAX_KEPT_BYTES = 8 * 1024 * 1024;

/** Headers that carry a credential: a request may get a kept answer only if each is the same as at warm-up. */
const CREDENTIAL_HEADERS = Object.freeze(['authorization', 'proxy-authorization', 'cookie']);

/** Constant-time equality of two header values. */
function sameSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

/**
 * Whether a request carries exactly the authentication the kept answers were fetched with: every
 * header Cindy gave for the server, and no credential header the warm-up did not send (a request
 * that adds or changes one may be allowed something else by the server, so the server decides).
 */
function sameAuthentication(headers, expected) {
  for (const [name, value] of Object.entries(expected)) if (!sameSecret(headers[name], value)) return false;
  return CREDENTIAL_HEADERS.every((name) => name in expected || headers[name] === undefined);
}

/** The Host header of a request agy sends to the relay. */
const LOOPBACK_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;

/** Cindy's tunnel listens on the loopback address; nothing else is warmed. */
function isLoopback(url) {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === 'http:' && (hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]');
  } catch {
    return false;
  }
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Reads a whole answer to keep it; one larger than MAX_KEPT_BYTES ends the request instead. */
function keepAnswer(request, response, resolve, reject) {
  const chunks = [];
  let size = 0;
  response.on('data', (chunk) => {
    size += chunk.length;
    if (size > MAX_KEPT_BYTES) {
      request.destroy(new Error('answer too large to keep'));
      return;
    }
    chunks.push(chunk);
  });
  response.on('end', () => resolve({ status: response.statusCode || 0, headers: response.headers, body: Buffer.concat(chunks) }));
  response.on('error', reject);
}

/** One HTTP exchange with a server; the whole answer is read (none of these answers streams). */
function exchange(url, { method = 'POST', headers = {}, body, signal }) {
  return new Promise((resolve, reject) => {
    const request = http.request(new URL(url), { method, headers, signal }, (response) => keepAnswer(request, response, resolve, reject));
    request.on('error', reject);
    request.end(body);
  });
}

/**
 * Opens the event stream only to learn whether the server turns it down (Cindy's tunnel answers
 * requests, not streams). Decided on the status line: an accepted stream is closed at once, not read.
 */
function streamRefusal(url, headers, signal) {
  return new Promise((resolve) => {
    const request = http.request(new URL(url), { method: 'GET', headers, signal }, (response) => {
      const status = response.statusCode || 0;
      if (status < 400) {
        request.destroy();
        resolve(null);
        return;
      }
      keepAnswer(request, response, resolve, () => resolve(null));
    });
    request.on('error', () => resolve(null));
    request.end();
  });
}

/** `headers` of an ACP MCP server entry as an HTTP header object. */
function serverHeaders(server) {
  const out = {};
  for (const header of Array.isArray(server.headers) ? server.headers : []) {
    if (isObject(header) && typeof header.name === 'string' && typeof header.value === 'string') out[header.name.toLowerCase()] = header.value;
  }
  return out;
}

/**
 * The events of an event-stream body. An event ends at a blank line; its data is every `data:` line
 * joined with newlines (one optional space after the colon removed), so a message split over several
 * lines reads as one. `fields` keeps the event's other lines (event, id, retry, comments) as they are.
 */
function parseEvents(text) {
  return text.split(/\r?\n\r?\n/).filter((block) => block.trim()).map((block) => {
    const fields = [];
    const data = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('data:')) data.push(line.slice(line.startsWith('data: ') ? 6 : 5));
      else fields.push(line);
    }
    return { fields, data: data.length ? data.join('\n') : null };
  });
}

function serializeEvents(events) {
  return events.map(({ fields, data }) => [...fields, ...(data === null ? [] : data.split('\n').map((line) => `data: ${line}`))].join('\n') + '\n\n').join('');
}

/** The JSON-RPC messages of an answer body (JSON, or the data of each event of an event stream). */
function answerMessages(kept) {
  const type = String(kept.headers['content-type'] || '');
  const text = kept.body.toString('utf8');
  if (type.includes('text/event-stream')) return parseEvents(text).map((event) => (event.data === null ? undefined : parseJson(event.data)));
  if (type.includes('application/json')) return [parseJson(text)];
  return [];
}

const isResponse = (message) => isObject(message) && 'id' in message && !('method' in message);

/** The answer with the JSON-RPC id of the request it now answers (JSON or event-stream bodies). */
function withId(kept, id) {
  const type = String(kept.headers['content-type'] || '');
  const text = kept.body.toString('utf8');
  if (type.includes('application/json')) {
    const message = parseJson(text);
    return isObject(message) && 'id' in message ? Buffer.from(JSON.stringify({ ...message, id })) : kept.body;
  }
  if (type.includes('text/event-stream')) {
    // Rewritten per event, at the same boundaries it was read with; other events stay as they were.
    return Buffer.from(serializeEvents(parseEvents(text).map((event) => {
      const message = event.data === null ? undefined : parseJson(event.data);
      return isResponse(message) ? { ...event, data: JSON.stringify({ ...message, id }) } : event;
    })));
  }
  return kept.body;
}

/** The first JSON-RPC response in an answer body. */
function firstResponse(kept) {
  return answerMessages(kept).find(isResponse);
}

/**
 * The result of an initialize answer that is unmistakably a success for the request `id`: a JSON or
 * event-stream body holding exactly one JSON-RPC 2.0 response with that id, no error, and a complete
 * MCP InitializeResult. Anything else is null: no session is taken as ours for it.
 */
function successfulInitialize(answer, id) {
  if (answer.status !== 200) return null;
  const responses = answerMessages(answer).filter((message) => isResponse(message) && message.id === id);
  if (responses.length !== 1) return null;
  const [response] = responses;
  if (response.jsonrpc !== '2.0' || 'error' in response) return null;
  // A complete MCP InitializeResult: protocol version, capabilities, and server name and version.
  const result = response.result;
  const info = isObject(result) ? result.serverInfo : undefined;
  const complete = isObject(result) && typeof result.protocolVersion === 'string' && result.protocolVersion !== ''
    && isObject(result.capabilities) && isObject(info) && typeof info.name === 'string' && typeof info.version === 'string';
  return complete ? result : null;
}

/** JSON with object keys in a fixed order, so equal values compare equal. */
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (isObject(value)) return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}

/** Whether agy's request is exactly the one sent ahead (client, version and capabilities included). */
function sameParams(params, sent) {
  return canonical(params) === canonical(sent);
}

/**
 * Sends one server the handshake agy will send. Resolves with the kept answers, or null when the
 * server cannot be warmed (it is then given to agy at its own address). A session the server opened
 * for a handshake that did not finish is ended.
 */
async function warmServer(server, signal, closing, initializeSignal) {
  if (!isLoopback(server.url)) return null;
  const auth = serverHeaders(server);
  /** Set only once the server confirmed creating this session for our initialize; only it may be ended here. */
  let sessionId = null;
  const post = (message, extra = {}) => exchange(server.url, {
    headers: { ...auth, accept: ACCEPT, 'content-type': 'application/json', ...extra },
    body: JSON.stringify(message),
    signal,
  });
  const handshake = async () => {
    const discover = post({ jsonrpc: '2.0', id: 'cindy-warm-discover', method: 'server/discover', params: DISCOVER_PARAMS },
      { 'mcp-method': 'server/discover', 'mcp-protocol-version': DISCOVER_PROTOCOL }).catch(() => null);
    // Not cut off by the deadline or close(): the server may already have created the session, and only
    // its answer names it. It is ended below once known (its own timeout bounds a server that never answers).
    const initialize = await exchange(server.url, {
      headers: { ...auth, accept: ACCEPT, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 'cindy-warm-initialize', method: 'initialize', params: INITIALIZE_PARAMS }),
      signal: initializeSignal,
    });
    const accepted = successfulInitialize(initialize, 'cindy-warm-initialize');
    const created = initialize.headers['mcp-session-id'];
    // Only an unmistakable success makes the session ours; a failed or unclear answer, or an empty
    // session header, is left to the server (agy connects directly) and nothing is ended for it.
    // A stateless Streamable HTTP server (such as Cindy's `cindy_exec`) omits `mcp-session-id` (`undefined`).
    const hasSession = typeof created === 'string' && created !== '';
    if (!accepted || (!hasSession && created !== undefined)) return null;
    sessionId = hasSession ? created : null;
    if (signal.aborted) return null; // closed or past the deadline: the session is ended below
    const protocol = accepted.protocolVersion;
    const session = { ...auth, ...(sessionId ? { 'mcp-session-id': sessionId } : {}), 'mcp-protocol-version': protocol };
    const initialized = await post({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }, session);
    if (initialized.status < 200 || initialized.status >= 300) return null;
    const [stream, tools] = await Promise.all([
      streamRefusal(server.url, { ...session, accept: 'text/event-stream' }, signal),
      post({ jsonrpc: '2.0', id: 'cindy-warm-tools', method: 'tools/list', params: {} }, session),
    ]);
    const listed = firstResponse(tools);
    if (tools.status !== 200 || !isObject(listed) || !isObject(listed.result) || !Array.isArray(listed.result.tools)) return null;
    return { sessionId, discover: await discover, initialize, stream, tools };
  };
  const warm = await handshake().catch(() => null);
  if (!warm && sessionId) closeWarmSession(server, { sessionId }, closing);
  return warm;
}

/** Ends a warmed MCP session nobody will use; `closing` holds the DELETEs still on their way. */
function closeWarmSession(server, warm, closing) {
  if (!warm || !warm.sessionId) return Promise.resolve();
  const done = exchange(server.url, { method: 'DELETE', headers: { ...serverHeaders(server), 'mcp-session-id': warm.sessionId },
    signal: AbortSignal.timeout(DELETE_TIMEOUT_MS) })
    .catch(() => {})
    .finally(() => closing.delete(done));
  closing.add(done);
  return done;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function reply(res, kept, body) {
  const headers = {};
  for (const name of ['content-type', 'mcp-session-id', 'mcp-protocol-version', 'allow']) {
    if (kept.headers[name] !== undefined) headers[name] = kept.headers[name];
  }
  res.writeHead(kept.status, headers);
  res.end(body);
}

/** Passes one request to the server as it is and streams the answer back. */
function forward(req, res, server, body) {
  const target = new URL(server.url);
  const headers = {};
  for (const [name, value] of Object.entries(req.headers)) if (!HOP_HEADERS.has(name)) headers[name] = value;
  if (body.length) headers['content-length'] = String(body.length);
  const upstream = http.request(target, { method: req.method, headers }, (answer) => {
    const out = {};
    for (const [name, value] of Object.entries(answer.headers)) if (!HOP_HEADERS.has(name)) out[name] = value;
    res.writeHead(answer.statusCode || 502, out);
    // An event stream may stay quiet for a while; agy must see it open as soon as the server does.
    res.flushHeaders();
    answer.pipe(res);
    // The server dropped the connection mid-answer: agy must see it broken, as it would directly.
    answer.on('error', () => res.destroy());
    answer.on('close', () => {
      if (!answer.complete) res.destroy();
    });
  });
  upstream.on('error', () => {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    res.writeHead(502);
    res.end();
  });
  // agy gave up on the request (a cancelled tool call): the server hears it the same way.
  res.on('close', () => {
    if (!res.writableFinished) upstream.destroy();
  });
  upstream.end(body);
}

/**
 * Starts warming `servers` (the HTTP entries of `session/new`). `ready` resolves with the entries to
 * give agy: a warmed server at the relay, any other at its own address. `close` stops the relay.
 */
function warmMcpServers(servers, { deadlineMs = WARMUP_DEADLINE_MS, log = () => {} } = {}) {
  const token = crypto.randomBytes(24).toString('base64url');
  const abort = new AbortController();
  /** Cuts off initialize requests already sent, INITIALIZE_GRACE_MS after the deadline or close(). */
  const initializeAbort = new AbortController();
  const stopInitializeLater = () => setTimeout(() => initializeAbort.abort(), INITIALIZE_GRACE_MS).unref();
  /** Per server: the kept answers not given yet, and whether agy left the warmed session. */
  const states = servers.map((server) => ({ server, warm: null, live: false, pending: { discover: true, initialize: true, initialized: true, stream: true, tools: true } }));
  let closed = false;
  let warming = Promise.resolve();
  /** DELETEs of warmed sessions still on their way; close() waits for them. */
  const closing = new Set();

  const relay = http.createServer((req, res) => {
    void (async () => {
      // Only agy on this computer talks to the relay: a request naming another host (a web page that
      // rebound a name to 127.0.0.1) is turned down before anything else.
      if (!LOOPBACK_HOST.test(String(req.headers.host || ''))) {
        res.writeHead(421);
        res.end();
        return;
      }
      const match = /^\/([A-Za-z0-9_-]+)\/(\d+)$/.exec(req.url || '');
      const state = match && sameSecret(match[1], token) ? states[Number(match[2])] : undefined;
      if (!state || !state.warm) {
        res.writeHead(404);
        res.end();
        return;
      }
      const body = await readBody(req);
      const answer = state.live ? null : keptAnswer(state, req, body);
      if (answer) reply(res, answer.kept, answer.body);
      else forward(req, res, state.server, body);
    })().catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });

  /** The kept answer for agy's request, or null to pass it on (and everything after it). */
  const keptAnswer = (state, req, body) => {
    const { warm, pending } = state;
    // Kept answers were fetched with Cindy's authorization for this server; only the same one gets them,
    // and a request that does not match neither receives nor uses them up.
    if (!sameAuthentication(req.headers, serverHeaders(state.server))) return null;
    const sameSession = warm.sessionId !== null
      ? req.headers['mcp-session-id'] === warm.sessionId
      : req.headers['mcp-session-id'] === undefined;
    const message = req.method === 'POST' ? parseJson(body.toString('utf8')) : undefined;
    const method = isObject(message) ? message.method : undefined;
    let key = null;
    // agy 1.5.17 opens the event stream without its session id; the server turned it down either way.
    if (req.method === 'GET' && (sameSession || !req.headers['mcp-session-id']) && pending.stream && warm.stream) key = 'stream';
    else if (method === 'server/discover' && !req.headers['mcp-session-id'] && pending.discover && warm.discover && sameParams(message.params, DISCOVER_PARAMS)) key = 'discover';
    else if (method === 'initialize' && pending.initialize && !req.headers['mcp-session-id'] && sameParams(message.params, INITIALIZE_PARAMS)) key = 'initialize';
    else if (method === 'notifications/initialized' && sameSession && pending.initialized && sameParams(message.params ?? {}, {})) key = 'initialized';
    // Only the first page, asked for as it was sent ahead; another page (a cursor) comes from the server.
    else if (method === 'tools/list' && sameSession && pending.tools && sameParams(message.params ?? {}, {})) key = 'tools';
    if (key === 'initialized') {
      pending.initialized = false;
      return { kept: { status: 202, headers: {}, body: Buffer.alloc(0) }, body: undefined };
    }
    if (!key) {
      // agy opened an MCP session of its own (another agy version): the warmed one is not used, and
      // from here on the server sees agy's requests only.
      if (method === 'initialize') {
        if (pending.initialize) closeWarmSession(state.server, warm, closing);
        state.live = true;
      }
      return null;
    }
    pending[key] = false;
    const kept = warm[key];
    return { kept, body: key === 'stream' ? kept.body : withId(kept, message.id) };
  };

  const ready = new Promise((resolve) => {
    relay.on('error', (error) => {
      log(`MCP warm-up is not available (${error.message}); the servers are given to Antigravity as they are.`);
      resolve(servers);
    });
    relay.listen(0, '127.0.0.1', () => {
      // close() came first: no handshake is started, so none can leave a session behind.
      if (closed) {
        relay.close();
        resolve(servers);
        return;
      }
      const { port } = relay.address();
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        const warmed = states.filter((state) => state.warm).length;
        if (warmed < states.length) log(`MCP warm-up finished for ${warmed} of ${states.length} servers; the others connect directly.`);
        if (warmed === 0 && relay.listening) relay.close();
        resolve(states.map((state, index) => (state.warm ? { ...state.server, url: `http://127.0.0.1:${port}/${token}/${index}` } : state.server)));
      };
      const timer = setTimeout(() => {
        abort.abort();
        stopInitializeLater();
        finish();
      }, deadlineMs);
      warming = Promise.all(states.map((state) => warmServer(state.server, abort.signal, closing, initializeAbort.signal).then((warm) => {
        if (!warm) return;
        // A late warm-up after the deadline is not used: the server was already given at its own address.
        if (abort.signal.aborted || closed) closeWarmSession(state.server, warm, closing);
        else state.warm = warm;
      }, () => {})));
      warming.then(finish);
    });
  });
  return {
    ready,
    /**
     * The tools the warm-up's `tools/list` found on the server named `name`, or null when that
     * server was not warmed (call after `ready`).
     */
    listedTools(name) {
      const state = states.find((item) => item.server && item.server.name === name);
      const listed = state && state.warm ? firstResponse(state.warm.tools) : null;
      return isObject(listed) && isObject(listed.result) && Array.isArray(listed.result.tools) ? listed.result.tools : null;
    },
    /**
     * Stops the relay and ends every warmed session agy did not take over (it never sent the kept
     * initialize): the task failed to start, was cancelled, or agy left before connecting. Resolves
     * once those DELETEs, and the ones of handshakes it interrupted, are answered.
     */
    close() {
      if (!closed) stopInitializeLater();
      closed = true;
      abort.abort();
      if (relay.listening) relay.close();
      for (const state of states) {
        if (state.warm && state.pending.initialize && !state.live) {
          state.live = true;
          closeWarmSession(state.server, state.warm, closing);
        }
      }
      const reclaimed = warming.then(() => Promise.all([...closing])).then(() => {});
      return Promise.race([reclaimed, new Promise((resolve) => setTimeout(resolve, CLOSE_BUDGET_MS).unref())]);
    },
  };
}

module.exports = { CLOSE_BUDGET_MS, WARMUP_DEADLINE_MS, warmMcpServers };
