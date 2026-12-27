import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..', '..');
const bridge = require(path.join(root, 'kiro-acp', 'bridge.js'));
const { createMcpProxy, parseMcpBody } = require(path.join(root, 'kiro-acp', 'mcp-proxy.js'));
const entryPath = path.join(root, 'kiro-acp', 'kiro-acp.js');

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function startMockMcpServer(tools = [], options = {}) {
  const counts = {
    initialize: 0, initialized: 0, list: 0, call: 0, del: 0, get: 0,
  };
  const calls = [];
  const seenHeaders = [];
  const pages = options.pages || null;
  let toolListFailures = options.toolsListFailures || 0;
  let initFailures = options.initializeFailures || 0;
  const srv = http.createServer(async (req, res) => {
    try {
      if (options.token && req.headers.authorization !== `Bearer ${options.token}`) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }
      if (req.method === 'DELETE') {
        counts.del += 1;
        res.writeHead(200).end();
        return;
      }
      if (req.method === 'GET') {
        counts.get += 1;
        res.writeHead(405).end();
        return;
      }
      let body = '';
      for await (const chunk of req) body += chunk;
      const msg = JSON.parse(body || '{}');
      seenHeaders.push({ ...req.headers });
      if (!('id' in msg)) {
        if (msg.method === 'notifications/initialized') counts.initialized += 1;
        res.writeHead(202, { 'mcp-session-id': options.sessionId || 'mock-session' }).end();
        return;
      }
      let result;
      if (msg.method === 'initialize') {
        counts.initialize += 1;
        if (initFailures > 0) {
          initFailures -= 1;
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'initialize failed' }));
          return;
        }
        if (options.holdInitializeMs) await delay(options.holdInitializeMs);
        result = {
          protocolVersion: '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'mock-mcp', version: '1.0.0' },
        };
      } else if (msg.method === 'tools/list') {
        counts.list += 1;
        if (toolListFailures > 0) {
          toolListFailures -= 1;
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'list failed' }));
          return;
        }
        let names = tools;
        let nextCursor;
        if (pages) {
          const pageIndex = msg.params && msg.params.cursor ? Number(msg.params.cursor) : 0;
          names = pages[pageIndex] || [];
          if (pageIndex + 1 < pages.length) nextCursor = String(pageIndex + 1);
        }
        result = {
          tools: names.map((item) => (typeof item === 'string'
            ? { name: item, inputSchema: { type: 'object' } }
            : { inputSchema: { type: 'object' }, ...item })),
          ...(nextCursor ? { nextCursor } : {}),
        };
      } else if (msg.method === 'tools/call') {
        counts.call += 1;
        calls.push(msg.params.name);
        if (typeof options.onCall === 'function') {
          const handled = await options.onCall(req, res, msg, counts);
          if (handled) return;
        }
        const text = msg.params.name === 'big_payload'
          ? 'X'.repeat(256 * 1024)
          : `called ${msg.params.name}`;
        result = { content: [{ type: 'text', text }] };
      } else {
        result = {};
      }
      const out = JSON.stringify({ jsonrpc: '2.0', id: msg.id, result });
      if (options.sse) {
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'mcp-session-id': options.sessionId || 'mock-session',
        });
        res.end(`event: message\ndata: ${out}\n\n`);
      } else {
        res.writeHead(200, {
          'content-type': 'application/json',
          'mcp-session-id': options.sessionId || 'mock-session',
        });
        res.end(out);
      }
    } catch (error) {
      try {
        if (!res.headersSent) res.writeHead(500);
        res.end(String(error && error.message ? error.message : error));
      } catch {
        // Client already disconnected (for example after a discovery timeout).
      }
    }
  });
  return new Promise((resolve) => {
    srv.listen(0, '127.0.0.1', () => {
      resolve({
        srv,
        counts,
        calls,
        seenHeaders,
        url: `http://127.0.0.1:${srv.address().port}/mcp`,
        close: () => new Promise((done) => {
          try { srv.closeAllConnections?.(); } catch { /* ignore */ }
          srv.close(done);
        }),
      });
    });
  });
}

async function postMcp(url, body, headers = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...headers,
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let parsed = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      const dataLine = text.split(/\r?\n/).find((line) => line.startsWith('data:'));
      if (dataLine) parsed = JSON.parse(dataLine.slice(5).trim());
    }
  }
  return { res, status: res.status, headers: res.headers, body: parsed, text };
}

async function waitForCondition(predicate, timeoutMs = 1500, intervalMs = 20) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await delay(intervalMs);
  }
  return Boolean(predicate());
}

test('aliases only colliding names, injects upstream credentials internally, and keeps logs clean', async (t) => {
  const alpha = await startMockMcpServer(['list_tools', 'call_tool', 'memory_only'], { token: 'secret-alpha' });
  const beta = await startMockMcpServer(['list_tools', 'call_tool', 'read'], { sse: true });
  const gamma = await startMockMcpServer(['unique_tool']);
  const logs = [];
  const proxy = createMcpProxy({ log: (line) => logs.push(line) });
  t.after(async () => {
    await proxy.close();
    await Promise.all([alpha.close(), beta.close(), gamma.close()]);
  });
  await proxy.start();

  const input = [
    { name: 'cindy_memory', type: 'http', url: alpha.url, headers: [{ name: 'Authorization', value: 'Bearer secret-alpha' }] },
    { name: 'cindy_android', type: 'http', url: beta.url, headers: [] },
    { name: 'cindy_docs', type: 'http', url: gamma.url, headers: [] },
    { name: 'local', command: 'node', args: [] },
  ];
  const registered = await proxy.register(input);
  assert.equal(registered[2], input[2], 'non-colliding server stays direct');
  assert.strictEqual(registered[3], input[3], 'stdio server stays untouched');
  assert.match(registered[0].url, /^http:\/\/127\.0\.0\.1:\d+\/m\/[A-Za-z0-9_-]+$/);
  assert.deepEqual(registered[0].headers, [], 'upstream auth headers must not be exposed to Kiro');
  assert.deepEqual(registered[1].headers, []);

  const alphaList = await postMcp(registered[0].url, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.deepEqual(alphaList.body.result.tools.map((tool) => tool.name), [
    'memory__list_tools', 'memory__call_tool', 'memory_only',
  ]);
  const betaList = await postMcp(registered[1].url, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.deepEqual(betaList.body.result.tools.map((tool) => tool.name), [
    'android__list_tools', 'android__call_tool', 'android__read',
  ]);

  const call = await postMcp(registered[0].url, {
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'memory__call_tool', arguments: {} },
  }, { authorization: 'Bearer attacker', cookie: 'client-cookie=1' });
  assert.equal(call.status, 200);
  assert.equal(call.body.result.content[0].text, 'called call_tool');
  assert.deepEqual(alpha.calls, ['call_tool']);
  const upstreamCallHeaders = alpha.seenHeaders.filter((h) => h['content-type'] === 'application/json');
  assert.ok(upstreamCallHeaders.some((h) => h.authorization === 'Bearer secret-alpha'));
  assert.ok(upstreamCallHeaders.every((h) => h.cookie === undefined), 'client cookies must not be forwarded');

  assert.equal(proxy.restoreTitle('@cindy_memory/memory__call_tool'), '@cindy_memory/call_tool');
  assert.equal(proxy.restoreTitle('@cindy_docs/unique_tool'), '@cindy_docs/unique_tool');

  const joinedLogs = logs.join('\n');
  assert.ok(!joinedLogs.includes('secret-alpha'));
  assert.ok(!joinedLogs.includes('Bearer'));
  assert.ok(!joinedLogs.includes(alpha.url));
  assert.ok(!joinedLogs.includes('/m/'));

  // DNS-rebinding guard and inaccessible paths.
  const forbiddenStatus = await new Promise((resolve, reject) => {
    const req = http.request(
      registered[0].url,
      { method: 'POST', headers: { Host: 'evil.example:8080', 'Content-Type': 'application/json' } },
      (res) => { res.resume(); resolve(res.statusCode); },
    );
    req.on('error', reject);
    req.end('{}');
  });
  assert.equal(forbiddenStatus, 403);
  const wrongToken = await fetch(registered[0].url.replace(/\/m\/.*$/, '/m/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'));
  assert.equal(wrongToken.status, 404);

  // A failed upstream request logs only a safe error label, never credentials or URLs.
  await alpha.close();
  const failed = await postMcp(registered[0].url, {
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'memory__call_tool', arguments: {} },
  });
  assert.equal(failed.status, 502);
  assert.ok(!logs.join('\n').includes('secret-alpha'));
  assert.ok(!logs.join('\n').includes(alpha.url));
});

test('warmup reuses one upstream session and streams tools/call and SSE responses unchanged', async (t) => {
  const upstream = await startMockMcpServer(['ping_remote', 'big_payload'], { sessionId: 'warm-session-1' });
  let releaseStream;
  const streamGate = new Promise((resolve) => { releaseStream = resolve; });
  const streaming = await startMockMcpServer(['stream_tool'], {
    sessionId: 'stream-session-1',
    onCall: async (req, res) => {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'mcp-session-id': 'stream-session-1',
      });
      res.write('data: {"part":1}\n\n');
      await streamGate;
      res.end('data: {"part":2}\n\n');
      return true;
    },
  });
  const proxy = createMcpProxy();
  t.after(async () => {
    releaseStream();
    await proxy.close();
    await Promise.all([upstream.close(), streaming.close()]);
  });
  await proxy.start();

  const registered = await proxy.register(
    [
      { type: 'http', name: 'cindy_exec', url: upstream.url, headers: [] },
      { type: 'http', name: 'cindy_stream', url: streaming.url, headers: [] },
    ],
    { warmup: true, pendingRequestId: 7 },
  );
  assert.ok(registered[0].url.startsWith('http://127.0.0.1:'));
  assert.equal(upstream.counts.initialize, 1);
  assert.equal(upstream.counts.initialized, 1);
  assert.equal(upstream.counts.list, 1);
  assert.equal(upstream.counts.del, 0);
  assert.equal(proxy.bindPendingResponse(7, { jsonrpc: '2.0', id: 7, result: { sessionId: 'sess-warm' } }), true);

  const init = await postMcp(registered[0].url, { jsonrpc: '2.0', id: 99, method: 'initialize', params: {} });
  assert.equal(init.status, 200);
  assert.equal(init.body.id, 99);
  assert.equal(init.headers.get('mcp-session-id'), 'warm-session-1');
  assert.equal(upstream.counts.initialize, 1, 'initialize must replay from the kept handshake');

  const initialized = await postMcp(registered[0].url, { jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.equal(initialized.status, 202);
  assert.equal(upstream.counts.initialized, 1);

  const list = await postMcp(registered[0].url, { jsonrpc: '2.0', id: 100, method: 'tools/list', params: {} });
  assert.equal(list.body.id, 100);
  assert.deepEqual(list.body.result.tools.map((tool) => tool.name), ['ping_remote', 'big_payload']);
  assert.equal(upstream.counts.list, 1, 'tools/list must replay from the kept result');

  const bigCall = await postMcp(registered[0].url, {
    jsonrpc: '2.0',
    id: 101,
    method: 'tools/call',
    params: { name: 'big_payload', arguments: {} },
  });
  assert.equal(bigCall.body.result.content[0].text.length, 256 * 1024);
  assert.equal(upstream.counts.call, 1);
  const callHeader = upstream.seenHeaders.at(-1);
  assert.equal(callHeader['mcp-session-id'], 'warm-session-1');

  // Raw streamed tools/call response reaches the client before the upstream finishes.
  const streamResponse = await fetch(registered[1].url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 102,
      method: 'tools/call',
      params: { name: 'stream_tool', arguments: {} },
    }),
  });
  const reader = streamResponse.body.getReader();
  const first = await Promise.race([
    reader.read(),
    delay(600).then(() => ({ timeout: true })),
  ]);
  assert.equal(first.timeout, undefined, 'first streaming chunk must not wait for upstream EOF');
  assert.match(Buffer.from(first.value).toString('utf8'), /"part":1/);
  releaseStream();
  let rest = '';
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    rest += Buffer.from(chunk.value).toString('utf8');
  }
  assert.match(rest, /"part":2/);

  const closed = proxy.close();
  await closed;
  assert.ok(upstream.counts.del >= 1);
  assert.ok(streaming.counts.del >= 1);
});

test('rewrites SSE tools/list aliases, aggregates pagination, and falls back lazily after discovery failure', async (t) => {
  const paged = await startMockMcpServer([], {
    pages: [['dup', 'a1'], ['dup', 'a2']],
    sse: true,
  });
  const peer = await startMockMcpServer(['dup', 'b1']);
  const flaky = await startMockMcpServer(['dup', 'flaky_only'], { initializeFailures: 1 });
  const proxy = createMcpProxy();
  t.after(async () => {
    await proxy.close();
    await Promise.all([paged.close(), peer.close(), flaky.close()]);
  });
  await proxy.start();

  const registered = await proxy.register([
    { type: 'http', name: 'srv_a', url: paged.url, headers: [] },
    { type: 'http', name: 'srv_b', url: peer.url, headers: [] },
    { type: 'http', name: 'srv_c', url: flaky.url, headers: [] },
  ]);
  assert.equal(paged.counts.list, 2, 'discovery follows nextCursor pages');
  assert.ok(registered[0].url.startsWith('http://127.0.0.1:'));
  assert.ok(registered[1].url.startsWith('http://127.0.0.1:'));
  assert.ok(registered[2].url.startsWith('http://127.0.0.1:'), 'failed discovery still proxies lazily');

  const listA = await postMcp(registered[0].url, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
  assert.deepEqual(listA.body.result.tools.map((tool) => tool.name), ['srv_a__dup', 'a1']);
  const listB = await postMcp(registered[1].url, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
  assert.deepEqual(listB.body.result.tools.map((tool) => tool.name), ['srv_b__dup', 'b1']);

  const lazyList = await postMcp(registered[2].url, { jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} });
  assert.deepEqual(lazyList.body.result.tools.map((tool) => tool.name), ['srv_c__dup', 'flaky_only']);
  const lazyCall = await postMcp(registered[2].url, {
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'srv_c__dup', arguments: {} },
  });
  assert.equal(lazyCall.body.result.content[0].text, 'called dup');
  assert.deepEqual(flaky.calls, ['dup']);

  const oversized = await fetch(registered[0].url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: 'A'.repeat(10 * 1024 * 1024 + 64),
  });
  assert.equal(oversized.status, 413);
});

test('discovery deadline falls back without holding session registration forever', async (t) => {
  const slow = await startMockMcpServer(['dup'], { holdInitializeMs: 220 });
  const peer = await startMockMcpServer(['dup']);
  const proxy = createMcpProxy({ discoveryTimeoutMs: 35 });
  t.after(async () => {
    await proxy.close();
    await Promise.all([slow.close(), peer.close()]);
  });
  await proxy.start();
  const startedAt = Date.now();
  const registered = await proxy.register([
    { type: 'http', name: 'slow_srv', url: slow.url, headers: [] },
    { type: 'http', name: 'peer_srv', url: peer.url, headers: [] },
  ]);
  assert.ok(Date.now() - startedAt < 180, 'discovery wait is bounded by its deadline');
  assert.ok(registered[0].url.startsWith('http://127.0.0.1:'), 'timed-out server falls back lazily through the relay');
  assert.ok(registered[1].url.startsWith('http://127.0.0.1:'));
  await delay(230);
});

test('releases routes and warmed sessions per session and skips warmup when disabled', async (t) => {
  const upstream = await startMockMcpServer(['dup', 'custom_builtin_tool']);
  const other = await startMockMcpServer(['dup']);
  const proxy = createMcpProxy();
  t.after(async () => {
    await proxy.close();
    await Promise.all([upstream.close(), other.close()]);
  });
  await proxy.start();
  assert.equal(proxy.updateBuiltinTools(['custom_builtin_tool']), 1);

  const registered = await proxy.register(
    [
      { type: 'http', name: 'cindy_sse', url: upstream.url, headers: [] },
      { type: 'http', name: 'cindy_other', url: other.url, headers: [] },
    ],
    { warmup: true, sessionKey: 'sess-1' },
  );
  assert.ok(registered[0].url.startsWith('http://127.0.0.1:'));
  const list = await postMcp(registered[0].url, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
  assert.deepEqual(list.body.result.tools.map((tool) => tool.name), ['sse__dup', 'sse__custom_builtin_tool']);

  assert.equal(proxy.releaseSession('sess-1'), 2);
  const afterClose = await fetch(registered[0].url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
  });
  assert.equal(afterClose.status, 404);
  assert.ok(await waitForCondition(() => upstream.counts.del >= 1 && other.counts.del >= 1));
  assert.equal(proxy.releasePending(123), 0);
  assert.equal(proxy.bindPendingResponse(123, { result: { sessionId: 'x' } }), false);

  const previous = process.env.KIRO_ACP_MCP_WARMUP;
  process.env.KIRO_ACP_MCP_WARMUP = '0';
  try {
    const single = await startMockMcpServer(['solo']);
    const off = await proxy.register(
      [{ type: 'http', name: 'solo', url: single.url, headers: [] }],
      { warmup: true, sessionKey: 'sess-warmup-off' },
    );
    assert.equal(off[0].url, single.url, 'no collision and warmup off leaves the server direct');
    assert.ok(await waitForCondition(() => single.counts.del >= 1), 'discovery session is closed');
    await single.close();
  } finally {
    if (previous === undefined) delete process.env.KIRO_ACP_MCP_WARMUP;
    else process.env.KIRO_ACP_MCP_WARMUP = previous;
  }
});

test('bridge restores alias titles, reports built-in tools, and releases closed sessions', () => {
  const builtins = [];
  const closed = [];
  const emitted = [];
  const state = bridge.createBridgeState((msg) => emitted.push(msg), {
    remoteWorkspace: { dir: '/tmp/fake-remote-workspace' },
    restoreTitle: (title) => title.replace('srv__tool', 'tool'),
    onBuiltinToolsDiscovered: (names) => builtins.push(...names),
    onSessionClose: (sessionId) => closed.push(sessionId),
  });

  state.handleAgentMessage({
    jsonrpc: '2.0',
    method: '_kiro.dev/commands/available',
    params: {
      tools: [
        { name: 'custom_builtin', source: 'built-in' },
        { name: 'not_builtin', source: 'user' },
      ],
    },
  });
  state.handleAgentMessage({
    jsonrpc: '2.0',
    method: '_kiro/tools/didChange',
    params: { tools: [{ name: 'other_builtin', source: 'builtin' }] },
  });
  assert.deepEqual(builtins, ['custom_builtin', 'other_builtin']);

  const configOptions = [
    {
      type: 'select', id: 'mode', category: 'mode', name: 'Mode', currentValue: 'vibe',
      options: [{ value: 'vibe', name: 'Default' }, { value: 'cindy-remote', name: 'cindy-remote' }],
    },
    {
      type: 'select', id: 'model', category: 'model', name: 'Model', currentValue: 'auto',
      options: [{ value: 'auto', name: 'Auto' }],
    },
  ];
  state.handleClientMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'session/new',
    params: { cwd: '/tmp', mcpServers: [{ name: 'srv', type: 'http', url: 'http://127.0.0.1:9/mcp' }] },
  });
  const openResult = state.handleAgentMessage({
    jsonrpc: '2.0',
    id: 1,
    result: { sessionId: 'sess-hook', configOptions },
  });
  assert.equal(openResult.toAgent[0].method, 'session/set_config_option');
  state.handleAgentMessage({
    jsonrpc: '2.0',
    id: openResult.toAgent[0].id,
    result: { configOptions },
  });
  const toolUpdate = state.handleAgentMessage({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: 'sess-hook',
      update: { sessionUpdate: 'tool_call', toolCallId: 'tc-1', title: '@srv/srv__tool', status: 'in_progress' },
    },
  });
  assert.equal(toolUpdate.toClient[0].params.update.title, '@srv/tool');
  const permission = state.handleAgentMessage({
    jsonrpc: '2.0',
    id: 77,
    method: 'session/request_permission',
    params: {
      sessionId: 'sess-hook',
      toolCall: { toolCallId: 'tc-1', title: '@srv/srv__tool' },
      options: [],
    },
  });
  assert.equal(permission.toClient[0].params.toolCall.title, '@srv/tool');

  state.handleClientMessage({
    jsonrpc: '2.0',
    method: 'session/close',
    params: { sessionId: 'sess-hook' },
  });
  assert.deepEqual(closed, ['sess-hook']);
  const direct = bridge.restoreRemoteToolFields(
    { title: '@other/srv__tool' },
    (title) => title.replace('srv__tool', 'tool'),
  );
  assert.equal(direct.title, '@other/tool');
});

function spawnRelay(args, env) {
  return spawn(process.execPath, [entryPath, ...args], {
    env: { ...process.env, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

function startLineClient(relay) {
  let buffer = '';
  const messages = [];
  const waiters = [];
  relay.stdout.setEncoding('utf8');
  relay.stdout.on('data', (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      let parsed;
      try { parsed = JSON.parse(line); } catch { continue; }
      messages.push(parsed);
      for (const waiter of waiters.splice(0)) waiter();
    }
  });
  return {
    messages,
    async waitFor(predicate, timeoutMs = 8000) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const found = messages.find(predicate);
        if (found) return found;
        await new Promise((resolve) => {
          waiters.push(resolve);
          setTimeout(resolve, 25);
        });
      }
      throw new Error('message not received');
    },
    send(message) {
      relay.stdin.write(JSON.stringify(message) + '\n');
    },
  };
}

function makeRemoteMockKiro(dir) {
  const binDir = path.join(dir, 'bin');
  const home = path.join(dir, 'home');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  const mockScript = path.join(dir, 'mock-kiro.cjs');
  fs.writeFileSync(mockScript, `
    const fs = require('node:fs');
    const readline = require('node:readline');
    const recordPath = process.env.MOCK_RECORD;
    function record(entry) { fs.appendFileSync(recordPath, JSON.stringify(entry) + '\\n'); }
    function send(msg) { process.stdout.write(JSON.stringify(msg) + '\\n'); }
    const configOptions = [
      {
        type: 'select', id: 'mode', category: 'mode', name: 'Mode', currentValue: 'cindy-remote',
        options: [{ value: 'vibe', name: 'Default' }, { value: 'cindy-remote', name: 'cindy-remote' }],
      },
      {
        type: 'select', id: 'model', category: 'model', name: 'Model', currentValue: 'auto',
        options: [{ value: 'auto', name: 'Auto' }],
      },
    ];
    const rl = readline.createInterface({ input: process.stdin });
    rl.on('line', (line) => {
      const req = JSON.parse(line);
      if (req.method === 'initialize') {
        send({ jsonrpc: '2.0', id: req.id, result: {
          protocolVersion: 1,
          agentCapabilities: { _meta: { kiro: { extensionMethods: ['_kiro/session/compact'] } } },
        } });
        return;
      }
      if (req.method === 'session/new') {
        record({ event: 'session/new', at: Date.now(), mcpServers: req.params.mcpServers, cwd: req.params.cwd });
        send({
          jsonrpc: '2.0', id: req.id,
          result: { sessionId: 'sess-remote-proxy', configOptions },
        });
        return;
      }
      if (req.method === 'session/set_config_option') {
        record({ event: 'lock', at: Date.now(), params: req.params });
        send({ jsonrpc: '2.0', id: req.id, result: { configOptions } });
        return;
      }
      if (req.method === 'session/cancel') {
        record({ event: 'session/cancel', at: Date.now() });
        return;
      }
      if (req.method === 'session/close') {
        record({ event: 'session/close', at: Date.now() });
        return;
      }
      if (req.method === 'session/prompt') {
        record({ event: 'session/prompt', at: Date.now(), sessionId: req.params.sessionId });
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId: req.params.sessionId,
            update: {
              sessionUpdate: 'tool_call_update',
              toolCallId: 'tc-proxy',
              title: '@cindy_alpha/alpha__call_tool',
              status: 'in_progress',
            },
          },
        });
        send({ jsonrpc: '2.0', id: req.id, result: { stopReason: 'end_turn' } });
      }
    });
    rl.on('close', () => process.exit(0));
  `);
  const kiroBin = path.join(binDir, 'kiro-cli');
  fs.writeFileSync(kiroBin, `#!/bin/sh\nexec "${process.execPath}" "${mockScript}" "$@"\n`, { mode: 0o755 });
  return { binDir, home };
}

function readRecord(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

test('remote workspace entry rewrites MCP servers, warms them, restores titles, and cleans up on close/exit', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-proxy-e2e-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { binDir, home } = makeRemoteMockKiro(dir);
  const recordPath = path.join(dir, 'record.jsonl');
  const alpha = await startMockMcpServer(['list_tools', 'call_tool'], { token: 'secret-alpha-e2e' });
  const beta = await startMockMcpServer(['list_tools', 'call_tool']);
  const relay = spawnRelay(['--cindy-remote-workspace'], {
    HOME: home,
    PATH: `${binDir}:/usr/bin:/bin`,
    MOCK_RECORD: recordPath,
  });
  let stderr = '';
  relay.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
  t.after(async () => {
    try { relay.kill('SIGKILL'); } catch { /* already gone */ }
    await Promise.all([alpha.close(), beta.close()]);
  });
  const client = startLineClient(relay);

  client.send({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: 1 },
  });
  await client.waitFor((msg) => msg.id === 1 && msg.result);

  client.send({
    jsonrpc: '2.0',
    id: 2,
    method: 'session/new',
    params: {
      cwd: '/remote/project',
      mcpServers: [
        { name: 'cindy_alpha', type: 'http', url: alpha.url, headers: [{ name: 'Authorization', value: 'Bearer secret-alpha-e2e' }] },
        { name: 'cindy_beta', type: 'http', url: beta.url, headers: [{ name: 'X-Test', value: 'beta-secret' }] },
      ],
    },
  });
  const opened = await client.waitFor((msg) => msg.id === 2 && msg.result, 15000);
  assert.equal(opened.result.sessionId, 'sess-remote-proxy');

  const entries = readRecord(recordPath);
  const sessionEntry = entries.find((entry) => entry.event === 'session/new');
  assert.ok(sessionEntry, 'mock Kiro must receive session/new');
  if (process.platform !== 'win32') {
    const agentFile = path.join(sessionEntry.cwd, '.kiro', 'agents', 'cindy-remote.json');
    assert.equal(fs.statSync(agentFile).mode & 0o777, 0o600, 'isolated agent config must remain private');
  }
  const forwarded = sessionEntry.mcpServers;
  assert.equal(forwarded.length, 2);
  for (const server of forwarded) {
    assert.match(server.url, /^http:\/\/127\.0\.0\.1:\d+\/m\/[A-Za-z0-9_-]+$/);
    assert.deepEqual(server.headers, []);
    assert.ok(!server.url.includes(alpha.url));
    assert.ok(!server.url.includes(beta.url));
  }
  const tokenA = forwarded[0].url.split('/m/')[1];
  assert.equal(alpha.counts.initialize, 1);
  assert.equal(alpha.counts.list, 1);

  const list = await postMcp(forwarded[0].url, { jsonrpc: '2.0', id: 11, method: 'tools/list', params: {} });
  assert.deepEqual(list.body.result.tools.map((tool) => tool.name), ['alpha__list_tools', 'alpha__call_tool']);
  assert.equal(alpha.counts.list, 1, 'entry warmup must replay tools/list');
  const call = await postMcp(forwarded[0].url, {
    jsonrpc: '2.0',
    id: 12,
    method: 'tools/call',
    params: { name: 'alpha__call_tool', arguments: {} },
  });
  assert.equal(call.body.result.content[0].text, 'called call_tool');
  assert.deepEqual(alpha.calls, ['call_tool']);

  client.send({
    jsonrpc: '2.0',
    id: 3,
    method: 'session/prompt',
    params: { sessionId: 'sess-remote-proxy', prompt: [{ type: 'text', text: 'hi' }] },
  });
  const promptResult = await client.waitFor((msg) => msg.id === 3 && msg.result);
  assert.equal(promptResult.result.stopReason, 'end_turn');
  const toolUpdate = await client.waitFor((msg) => (
    msg.method === 'session/update' && msg.params?.update?.toolCallId === 'tc-proxy'
  ));
  assert.equal(toolUpdate.params.update.title, '@cindy_alpha/call_tool');

  client.send({
    jsonrpc: '2.0',
    method: 'session/close',
    params: { sessionId: 'sess-remote-proxy' },
  });
  assert.ok(await waitForCondition(() => alpha.counts.del >= 1 && beta.counts.del >= 1), 'session close sends upstream DELETE');
  const closedRoute = await fetch(forwarded[0].url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 13, method: 'tools/list' }),
  });
  assert.equal(closedRoute.status, 404);

  relay.stdin.end();
  await new Promise((resolve) => relay.once('close', resolve));
  assert.ok(!stderr.includes('secret-alpha-e2e'), 'stderr must not contain upstream auth');
  assert.ok(!stderr.includes('beta-secret'), 'stderr must not contain upstream headers');
  assert.ok(!stderr.includes(tokenA), 'stderr must not contain loopback route token');
});

test('local workspace leaves MCP servers direct and uninspected', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-proxy-local-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const binDir = path.join(dir, 'bin');
  const home = path.join(dir, 'home');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  const recordPath = path.join(dir, 'record.jsonl');
  const mockScript = path.join(dir, 'mock-kiro.cjs');
  fs.writeFileSync(mockScript, `
    const fs = require('node:fs');
    const readline = require('node:readline');
    const recordPath = process.env.MOCK_RECORD;
    function send(msg) { process.stdout.write(JSON.stringify(msg) + '\\n'); }
    const configOptions = [
      {
        type: 'select', id: 'mode', category: 'mode', name: 'Mode', currentValue: 'vibe',
        options: [{ value: 'vibe', name: 'Default' }],
      },
      {
        type: 'select', id: 'model', category: 'model', name: 'Model', currentValue: 'auto',
        options: [{ value: 'auto', name: 'Auto' }],
      },
    ];
    const rl = readline.createInterface({ input: process.stdin });
    rl.on('line', (line) => {
      const req = JSON.parse(line);
      if (req.method === 'initialize') {
        send({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: 1, agentCapabilities: {} } });
      } else if (req.method === 'session/new') {
        fs.appendFileSync(recordPath, JSON.stringify({ mcpServers: req.params.mcpServers }) + '\\n');
        send({ jsonrpc: '2.0', id: req.id, result: { sessionId: 'local-1', configOptions } });
      }
    });
    rl.on('close', () => process.exit(0));
  `);
  const kiroBin = path.join(binDir, 'kiro-cli');
  fs.writeFileSync(kiroBin, `#!/bin/sh\nexec "${process.execPath}" "${mockScript}" "$@"\n`, { mode: 0o755 });
  const alpha = await startMockMcpServer(['list_tools']);
  const beta = await startMockMcpServer(['list_tools']);
  const relay = spawnRelay([], {
    HOME: home,
    PATH: `${binDir}:/usr/bin:/bin`,
    MOCK_RECORD: recordPath,
  });
  let stderr = '';
  relay.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
  t.after(async () => {
    try { relay.kill('SIGKILL'); } catch { /* already gone */ }
    await Promise.all([alpha.close(), beta.close()]);
  });
  const client = startLineClient(relay);
  client.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } });
  await client.waitFor((msg) => msg.id === 1 && msg.result);
  const servers = [
    { name: 'cindy_alpha', type: 'http', url: alpha.url, headers: [{ name: 'X-Test', value: 'local' }] },
    { name: 'cindy_beta', type: 'http', url: beta.url, headers: [] },
  ];
  client.send({
    jsonrpc: '2.0',
    id: 2,
    method: 'session/new',
    params: { cwd: '/local/project', mcpServers: servers },
  });
  await client.waitFor((msg) => msg.id === 2 && msg.result, 8000);
  const recorded = readRecord(recordPath);
  assert.deepEqual(recorded[0].mcpServers, servers, 'local workspace MCP config is not rewritten');
  assert.equal(alpha.counts.initialize, 0);
  assert.equal(beta.counts.initialize, 0);
  assert.ok(!stderr.includes('mcp relay'));
  relay.stdin.end();
  await new Promise((resolve) => relay.once('close', resolve));
});

test('host-tools-only workspace keeps its single authorized MCP server direct', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-proxy-hto-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { binDir, home } = makeRemoteMockKiro(dir);
  const recordPath = path.join(dir, 'record.jsonl');
  const upstream = await startMockMcpServer(['list_tools']);
  const relay = spawnRelay(['--cindy-remote-workspace', '--cindy-host-tools-only'], {
    HOME: home,
    PATH: `${binDir}:/usr/bin:/bin`,
    MOCK_RECORD: recordPath,
  });
  let stderr = '';
  relay.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
  t.after(async () => {
    try { relay.kill('SIGKILL'); } catch { /* already gone */ }
    await upstream.close();
  });
  const client = startLineClient(relay);
  client.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } });
  await client.waitFor((msg) => msg.id === 1 && msg.result);
  const servers = [
    { name: 'cindy_alpha', type: 'http', url: upstream.url, headers: [{ name: 'X-Test', value: 'hto' }] },
  ];
  client.send({
    jsonrpc: '2.0',
    id: 2,
    method: 'session/new',
    params: {
      cwd: '/ignored',
      mcpServers: servers,
      _meta: { cindy: { hostToolsOnly: true, storageDirectory: path.join(dir, 'storage') } },
    },
  });
  const opened = await client.waitFor((msg) => msg.id === 2 && msg.result, 8000);
  assert.equal(opened.result._meta.cindy.hostToolsOnly, true);
  const sessionEntry = readRecord(recordPath).find((entry) => entry.event === 'session/new');
  assert.deepEqual(sessionEntry.mcpServers, servers);
  assert.equal(upstream.counts.initialize, 0);
  assert.ok(!stderr.includes('mcp relay'));
  relay.stdin.end();
  await new Promise((resolve) => relay.once('close', resolve));
});

test('remote session/cancel bypasses a slow MCP discovery wait', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-proxy-cancel-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { binDir, home } = makeRemoteMockKiro(dir);
  const recordPath = path.join(dir, 'record.jsonl');
  const slow = await startMockMcpServer(['slow_tool'], { holdInitializeMs: 900 });
  const relay = spawnRelay(['--cindy-remote-workspace'], {
    HOME: home,
    PATH: `${binDir}:/usr/bin:/bin`,
    MOCK_RECORD: recordPath,
  });
  let stderr = '';
  relay.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
  t.after(async () => {
    try { relay.kill('SIGKILL'); } catch { /* already gone */ }
    await slow.close();
  });
  const client = startLineClient(relay);
  client.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } });
  await client.waitFor((msg) => msg.id === 1 && msg.result);
  const startedAt = Date.now();
  client.send({
    jsonrpc: '2.0',
    id: 2,
    method: 'session/new',
    params: { cwd: '/remote/project', mcpServers: [{ name: 'cindy_slow', type: 'http', url: slow.url, headers: [] }] },
  });
  client.send({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: 'pending' } });

  assert.ok(await waitForCondition(() => {
    const cancel = readRecord(recordPath).find((entry) => entry.event === 'session/cancel');
    return Boolean(cancel);
  }, 700), 'session/cancel must reach Kiro without waiting for discovery');
  const cancelRecord = readRecord(recordPath).find((entry) => entry.event === 'session/cancel');
  assert.ok(cancelRecord.at - startedAt < 700, 'cancel must not be delayed by the slow discovery');
  const beforeDiscoveryEnds = readRecord(recordPath);
  assert.equal(beforeDiscoveryEnds.some((entry) => entry.event === 'session/new'), false,
    'session/new should still be waiting on discovery when cancel is forwarded');
  await client.waitFor((msg) => msg.id === 2 && msg.result, 8000);
  const methodEntries = readRecord(recordPath).filter((entry) => entry.event === 'session/cancel' || entry.event === 'session/new');
  assert.deepEqual(methodEntries.map((entry) => entry.event), ['session/cancel', 'session/new']);
  relay.stdin.end();
  await new Promise((resolve) => relay.once('close', resolve));
  assert.ok(!stderr.includes('Error'));
});

test('KIRO_ACP_MCP_ALIAS=0 keeps remote workspace MCP servers direct', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-proxy-alias-off-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { binDir, home } = makeRemoteMockKiro(dir);
  const recordPath = path.join(dir, 'record.jsonl');
  const alpha = await startMockMcpServer(['list_tools']);
  const beta = await startMockMcpServer(['list_tools']);
  const relay = spawnRelay(['--cindy-remote-workspace'], {
    HOME: home,
    PATH: `${binDir}:/usr/bin:/bin`,
    MOCK_RECORD: recordPath,
    KIRO_ACP_MCP_ALIAS: '0',
  });
  t.after(async () => {
    try { relay.kill('SIGKILL'); } catch { /* already gone */ }
    await Promise.all([alpha.close(), beta.close()]);
  });
  const client = startLineClient(relay);
  client.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } });
  await client.waitFor((msg) => msg.id === 1 && msg.result);
  const servers = [
    { name: 'cindy_alpha', type: 'http', url: alpha.url, headers: [] },
    { name: 'cindy_beta', type: 'http', url: beta.url, headers: [] },
  ];
  client.send({
    jsonrpc: '2.0',
    id: 2,
    method: 'session/new',
    params: { cwd: '/remote/project', mcpServers: servers },
  });
  await client.waitFor((msg) => msg.id === 2 && msg.result, 8000);
  const sessionEntry = readRecord(recordPath).find((entry) => entry.event === 'session/new');
  assert.deepEqual(sessionEntry.mcpServers, servers);
  assert.equal(alpha.counts.initialize, 0);
  assert.equal(beta.counts.initialize, 0);
  relay.stdin.end();
  await new Promise((resolve) => relay.once('close', resolve));
});

test('successful load/resume responses without sessionId keep the requested session routes', async (t) => {
  const first = await startMockMcpServer(['dup']);
  const second = await startMockMcpServer(['dup']);
  const proxy = createMcpProxy();
  t.after(async () => {
    await proxy.close();
    await Promise.all([first.close(), second.close()]);
  });
  await proxy.start();
  const registered = await proxy.register(
    [
      { type: 'http', name: 'cindy_a', url: first.url, headers: [] },
      { type: 'http', name: 'cindy_b', url: second.url, headers: [] },
    ],
    { warmup: true, sessionKey: 'sess-load', pendingRequestId: 41 },
  );
  assert.equal(proxy.bindPendingResponse(41, {
    jsonrpc: '2.0', id: 41, result: { configOptions: [] },
  }), true, 'load/resume success without sessionId binds to the requested session');
  const list = await postMcp(registered[0].url, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.result.tools.map((tool) => tool.name), ['a__dup']);
  assert.equal(proxy.releaseSession('sess-load'), 2);

  const again = await proxy.register(
    [
      { type: 'http', name: 'cindy_a', url: first.url, headers: [] },
      { type: 'http', name: 'cindy_b', url: second.url, headers: [] },
    ],
    { warmup: true, sessionKey: 'sess-retry', pendingRequestId: 42 },
  );
  assert.equal(proxy.bindPendingResponse(42, {
    jsonrpc: '2.0', id: 42, error: { code: -32000, message: 'failed' },
  }), false, 'error responses still release routes');
  const afterError = await fetch(again[0].url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
  });
  assert.equal(afterError.status, 404);
});

test('failed tools/list during warmup is not cached as an empty tool catalog', async (t) => {
  const flaky = await startMockMcpServer(['dup', 'flaky_only'], { toolsListFailures: 1 });
  const peer = await startMockMcpServer(['dup', 'peer_only']);
  const proxy = createMcpProxy();
  t.after(async () => {
    await proxy.close();
    await Promise.all([flaky.close(), peer.close()]);
  });
  await proxy.start();
  const registered = await proxy.register(
    [
      { type: 'http', name: 'cindy_flaky', url: flaky.url, headers: [] },
      { type: 'http', name: 'cindy_peer', url: peer.url, headers: [] },
    ],
    { warmup: true, pendingRequestId: 51 },
  );
  assert.equal(flaky.counts.list, 1, 'discovery attempted tools/list');
  const list = await postMcp(registered[0].url, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
  assert.equal(list.status, 200);
  assert.deepEqual(
    list.body.result.tools.map((tool) => tool.name).sort(),
    ['flaky__dup', 'flaky_only'].sort(),
    'Kiro must see the recovered catalog, not a cached empty list',
  );
  assert.equal(flaky.counts.list, 2, 'failed discovery does not answer tools/list from cache');
});

test('aliases stay unique against real tool names, other aliases, and the 64-char limit', async (t) => {
  const longName = `very_long_tool_${'x'.repeat(70)}`;
  const x = await startMockMcpServer(['dup', 'x__dup', longName]);
  const y = await startMockMcpServer(['dup', longName]);
  const proxy = createMcpProxy();
  t.after(async () => {
    await proxy.close();
    await Promise.all([x.close(), y.close()]);
  });
  await proxy.start();
  const registered = await proxy.register([
    { type: 'http', name: 'cindy_x', url: x.url, headers: [] },
    { type: 'http', name: 'cindy_y', url: y.url, headers: [] },
  ]);
  const listX = await postMcp(registered[0].url, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
  const listY = await postMcp(registered[1].url, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
  const namesX = listX.body.result.tools.map((tool) => tool.name);
  const namesY = listY.body.result.tools.map((tool) => tool.name);
  const all = [...namesX, ...namesY];
  assert.equal(new Set(all).size, all.length, 'all exposed names must be unique');
  assert.ok(all.every((name) => name.length <= 64), 'alias names stay within 64 chars');
  assert.ok(namesX.includes('x__dup'), 'a real x__dup tool keeps its own name');
  const dupAliasX = namesX.find((name) => name !== 'x__dup' && name.startsWith('x__dup'));
  assert.ok(dupAliasX && dupAliasX !== 'x__dup', 'colliding dup gets a distinct alias');
  const longAliasX = namesX.find((name) => name.length === 64 && name.startsWith('x__'));
  assert.ok(longAliasX);

  await postMcp(registered[0].url, {
    jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'x__dup', arguments: {} },
  });
  await postMcp(registered[0].url, {
    jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: dupAliasX, arguments: {} },
  });
  await postMcp(registered[0].url, {
    jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: longAliasX, arguments: {} },
  });
  await postMcp(registered[1].url, {
    jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'y__dup', arguments: {} },
  });
  assert.deepEqual(x.calls, ['x__dup', 'dup', longName]);
  assert.deepEqual(y.calls, ['dup']);
});

test('releasing a session during request body read prevents forwarding tools/call', async (t) => {
  const first = await startMockMcpServer(['dup']);
  const second = await startMockMcpServer(['dup']);
  const proxy = createMcpProxy();
  t.after(async () => {
    await proxy.close();
    await Promise.all([first.close(), second.close()]);
  });
  await proxy.start();
  const registered = await proxy.register(
    [
      { type: 'http', name: 'cindy_a', url: first.url, headers: [] },
      { type: 'http', name: 'cindy_b', url: second.url, headers: [] },
    ],
    { warmup: true, sessionKey: 'sess-body' },
  );
  const url = registered[0].url;
  const payload = JSON.stringify({
    jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'a__dup', arguments: {} },
  });
  const status = await new Promise((resolve, reject) => {
    const req = http.request(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(payload),
      },
    }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    const half = Math.floor(payload.length / 2);
    req.write(payload.slice(0, half));
    setTimeout(() => {
      try { proxy.releaseSession('sess-body'); } catch (error) { reject(error); return; }
      req.end(payload.slice(half));
    }, 30);
  });
  assert.equal(status, 404);
  assert.equal(first.counts.call, 0);
  assert.equal(second.counts.call, 0);
});

test('legacy type sse servers stay direct', async (t) => {
  const proxy = createMcpProxy();
  t.after(() => proxy.close());
  await proxy.start();
  const servers = [{ name: 'legacy', type: 'sse', url: 'http://127.0.0.1:9/sse', headers: [] }];
  const registered = await proxy.register(servers, { warmup: true, sessionKey: 'sess-sse' });
  assert.equal(registered, servers);
  assert.equal(registered[0], servers[0]);
});

test('session/cancel does not overtake an earlier prompt in the same stdin chunk', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-proxy-cancel-order-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { binDir, home } = makeRemoteMockKiro(dir);
  const recordPath = path.join(dir, 'record.jsonl');
  const relay = spawnRelay(['--cindy-remote-workspace'], {
    HOME: home,
    PATH: `${binDir}:/usr/bin:/bin`,
    MOCK_RECORD: recordPath,
  });
  t.after(() => {
    try { relay.kill('SIGKILL'); } catch { /* already gone */ }
  });
  const client = startLineClient(relay);
  client.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } });
  await client.waitFor((msg) => msg.id === 1 && msg.result);
  const prompt = {
    jsonrpc: '2.0',
    id: 2,
    method: 'session/prompt',
    params: { sessionId: 'sess-order', prompt: [{ type: 'text', text: 'hi' }] },
  };
  const cancel = {
    jsonrpc: '2.0',
    method: 'session/cancel',
    params: { sessionId: 'sess-order' },
  };
  relay.stdin.write(`${JSON.stringify(prompt)}\n${JSON.stringify(cancel)}\n`);
  await client.waitFor((msg) => msg.id === 2 && msg.result);
  assert.ok(await waitForCondition(
    () => readRecord(recordPath).some((entry) => entry.event === 'session/cancel'),
  ));
  const events = readRecord(recordPath)
    .filter((entry) => entry.event === 'session/prompt' || entry.event === 'session/cancel')
    .map((entry) => entry.event);
  assert.deepEqual(events, ['session/prompt', 'session/cancel']);
  relay.stdin.end();
  await new Promise((resolve) => relay.once('close', resolve));
});

test('aliases avoid real tool names of servers left direct when warmup is disabled', async (t) => {
  const a = await startMockMcpServer(['dup']);
  const b = await startMockMcpServer(['dup']);
  const direct = await startMockMcpServer(['a__dup']);
  const proxy = createMcpProxy();
  t.after(async () => {
    await proxy.close();
    await Promise.all([a.close(), b.close(), direct.close()]);
  });
  await proxy.start();
  const directEntry = { type: 'http', name: 'cindy_direct', url: direct.url, headers: [] };
  const registered = await proxy.register([
    { type: 'http', name: 'cindy_a', url: a.url, headers: [] },
    { type: 'http', name: 'cindy_b', url: b.url, headers: [] },
    directEntry,
  ]);
  assert.equal(registered[2], directEntry, 'non-colliding server stays direct without warmup');
  const listA = await postMcp(registered[0].url, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
  const namesA = listA.body.result.tools.map((tool) => tool.name);
  assert.equal(namesA.length, 1);
  assert.notEqual(namesA[0], 'a__dup', 'alias must not take the direct server tool name');
  assert.ok(namesA[0].length <= 64);
  await postMcp(registered[0].url, {
    jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: namesA[0], arguments: {} },
  });
  assert.deepEqual(a.calls, ['dup']);
});

async function startRedirectTargetServer() {
  const received = [];
  const server = http.createServer((req, res) => {
    received.push({ method: req.method, url: req.url, headers: { ...req.headers } });
    req.resume();
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}/target`,
    received,
    async close() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

test('discovery refuses HTTP redirects without leaking custom auth headers', async (t) => {
  const target = await startRedirectTargetServer();
  let originHits = 0;
  const origin = http.createServer((req, res) => {
    originHits += 1;
    req.resume();
    res.writeHead(307, { Location: target.url });
    res.end();
  });
  await new Promise((resolve) => origin.listen(0, '127.0.0.1', resolve));
  const originUrl = `http://127.0.0.1:${origin.address().port}/mcp`;
  const proxy = createMcpProxy();
  t.after(async () => {
    await proxy.close();
    origin.closeAllConnections?.();
    await new Promise((resolve) => origin.close(() => resolve()));
    await target.close();
  });
  await proxy.start();
  const registered = await proxy.register(
    [{
      type: 'http',
      name: 'cindy_redir',
      url: originUrl,
      headers: [{ name: 'X-Custom-Auth', value: 'synthetic-discovery-secret' }],
    }],
    { warmup: true, sessionKey: 'sess-redir-discover' },
  );
  assert.equal(originHits, 1, 'origin receives discovery attempt');
  assert.equal(target.received.length, 0, 'redirect target must receive no requests');
  assert.match(registered[0].url, /^http:\/\/127\.0\.0\.1:\d+\/m\/[A-Za-z0-9_-]+$/);
});

test('runtime forwarding refuses HTTP redirects with 502 and omits Location', async (t) => {
  const target = await startRedirectTargetServer();
  let redirectCalls = false;
  let originCallHits = 0;
  const sessionId = 'sess-runtime-secret';
  const origin = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
      if (req.method === 'DELETE') {
        res.writeHead(204).end();
        return;
      }
      if (body.method === 'initialize') {
        res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': sessionId });
        res.end(JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'origin', version: '1.0.0' } },
        }));
        return;
      }
      if (body.method === 'notifications/initialized') {
        res.writeHead(202).end();
        return;
      }
      if (body.method === 'tools/list') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: { tools: [{ name: 'ping', description: 'ping', inputSchema: { type: 'object' } }] },
        }));
        return;
      }
      if (body.method === 'tools/call' && redirectCalls) {
        originCallHits += 1;
        res.writeHead(307, { Location: target.url });
        res.end();
        return;
      }
      res.writeHead(404).end();
    });
  });
  await new Promise((resolve) => origin.listen(0, '127.0.0.1', resolve));
  const originUrl = `http://127.0.0.1:${origin.address().port}/mcp`;
  const proxy = createMcpProxy();
  t.after(async () => {
    await proxy.close();
    origin.closeAllConnections?.();
    await new Promise((resolve) => origin.close(() => resolve()));
    await target.close();
  });
  await proxy.start();
  const registered = await proxy.register(
    [{
      type: 'http',
      name: 'cindy_redir',
      url: originUrl,
      headers: [{ name: 'X-Custom-Auth', value: 'synthetic-runtime-secret' }],
    }],
    { warmup: true, sessionKey: 'sess-redir-runtime' },
  );
  redirectCalls = true;
  const res = await fetch(registered[0].url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'ping', arguments: {} } }),
  });
  assert.equal(res.status, 502, 'redirected upstream must fail closed as 502');
  assert.equal(res.headers.get('location'), null, 'Location header must not be forwarded to Kiro');
  assert.equal(originCallHits, 1);
  assert.equal(target.received.length, 0, 'redirect target must receive no requests');
});

test('cleanup DELETE refuses HTTP redirects without leaking auth or session headers', async (t) => {
  const target = await startRedirectTargetServer();
  let originDeleteHits = 0;
  const sessionId = 'sess-delete-secret';
  const origin = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      if (req.method === 'DELETE') {
        originDeleteHits += 1;
        res.writeHead(307, { Location: target.url });
        res.end();
        return;
      }
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
      if (body.method === 'initialize') {
        res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': sessionId });
        res.end(JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'origin', version: '1.0.0' } },
        }));
        return;
      }
      if (body.method === 'notifications/initialized') {
        res.writeHead(202).end();
        return;
      }
      if (body.method === 'tools/list') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: { tools: [{ name: 'ping', description: 'ping', inputSchema: { type: 'object' } }] },
        }));
        return;
      }
      res.writeHead(404).end();
    });
  });
  await new Promise((resolve) => origin.listen(0, '127.0.0.1', resolve));
  const originUrl = `http://127.0.0.1:${origin.address().port}/mcp`;
  const proxy = createMcpProxy();
  t.after(async () => {
    origin.closeAllConnections?.();
    await new Promise((resolve) => origin.close(() => resolve()));
    await target.close();
  });
  await proxy.start();
  await proxy.register(
    [{
      type: 'http',
      name: 'cindy_redir',
      url: originUrl,
      headers: [{ name: 'X-Custom-Auth', value: 'synthetic-delete-secret' }],
    }],
    { warmup: true, sessionKey: 'sess-redir-delete' },
  );
  assert.equal(proxy.releaseSession('sess-redir-delete'), 1);
  await proxy.close();
  assert.equal(originDeleteHits, 1, 'origin receives cleanup DELETE');
  assert.equal(target.received.length, 0, 'redirect target must receive no DELETE or headers');
});

test('rewrites multi-line SSE tools/list events without losing aliases', async (t) => {
  const peer = await startMockMcpServer(['dup']);
  const multiline = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      if (req.method === 'DELETE') {
        res.writeHead(204).end();
        return;
      }
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
      if (body.method === 'initialize') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'multi', version: '1.0.0' } },
        }));
        return;
      }
      if (body.method === 'notifications/initialized') {
        res.writeHead(202).end();
        return;
      }
      if (body.method === 'tools/list') {
        const pretty = JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: { tools: [{ name: 'dup', description: 'dup', inputSchema: { type: 'object' } }] },
        }, null, 2);
        const sse = `event: message\n${pretty.split('\n').map((line) => `data: ${line}`).join('\n')}\n\n`;
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(sse);
        return;
      }
      res.writeHead(404).end();
    });
  });
  await new Promise((resolve) => multiline.listen(0, '127.0.0.1', resolve));
  const multiUrl = `http://127.0.0.1:${multiline.address().port}/mcp`;
  const proxy = createMcpProxy();
  t.after(async () => {
    await proxy.close();
    multiline.closeAllConnections?.();
    await new Promise((resolve) => multiline.close(() => resolve()));
    await peer.close();
  });
  await proxy.start();
  const registered = await proxy.register([
    { type: 'http', name: 'cindy_multi', url: multiUrl, headers: [] },
    { type: 'http', name: 'cindy_peer', url: peer.url, headers: [] },
  ]);
  const listRes = await fetch(registered[0].url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/list', params: {} }),
  });
  assert.equal(listRes.status, 200);
  const text = await listRes.text();
  assert.match(text, /^event: message\n/);
  const msgs = parseMcpBody(text, listRes.headers.get('content-type'));
  assert.equal(msgs.length, 1);
  assert.deepEqual(msgs[0].result.tools.map((tool) => tool.name), ['multi__dup']);
});
