import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import test from 'node:test';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createConsoleBridge, isValidIpcPath } = require('../taptap-maker/node/console-bridge.cjs');

function makeTempDir() {
  const base = process.platform === 'win32' ? os.tmpdir() : '/tmp';
  return fs.mkdtempSync(path.join(base, 'tm-cb-'));
}

async function startMockConsoleIpc(ipcPath) {
  const received = [];
  const sockets = new Set();
  const waiters = [];

  const server = net.createServer((socket) => {
    sockets.add(socket);
    const rl = readline.createInterface({ input: socket, crlfDelay: Infinity });
    rl.on('line', (line) => {
      if (!line.trim()) return;
      const msg = JSON.parse(line);
      received.push(msg);
      for (let i = waiters.length - 1; i >= 0; i -= 1) {
        if (waiters[i].predicate(msg)) {
          const [waiter] = waiters.splice(i, 1);
          clearTimeout(waiter.timer);
          waiter.resolve(msg);
        }
      }
    });
    socket.once('close', () => {
      rl.close();
      sockets.delete(socket);
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(ipcPath, () => resolve());
  });

  return {
    received,
    waitFor(predicate, timeoutMs = 2000) {
      const existing = received.find(predicate);
      if (existing) return Promise.resolve(existing);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error('Timed out waiting for IPC message.'));
        }, timeoutMs);
        waiters.push({ predicate, resolve, reject, timer });
      });
    },
    broadcast(msg) {
      const line = `${JSON.stringify(msg)}\n`;
      for (const s of sockets) s.write(line);
    },
    dropAll() {
      for (const s of sockets) s.destroy();
    },
    close() {
      for (const s of sockets) s.destroy();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

function loadMainHarness(overrides = {}) {
  const source = fs.readFileSync(
    new URL('../taptap-maker/main.js', import.meta.url),
    'utf8',
  );
  let hostListener = null;
  const nodeRequests = [];
  const previewCalls = [];
  const sentMessages = [];

  const cindy = {
    onHostMessage(fn) {
      hostListener = fn;
    },
    async send(msg) {
      sentMessages.push(msg);
    },
    async preview(args) {
      previewCalls.push(args);
      return { ok: true };
    },
    node: {
      async request(req) {
        nodeRequests.push(req);
        if (typeof overrides.onNodeRequest === 'function') {
          return overrides.onNodeRequest(req);
        }
        return { ok: true, result: { structuredContent: { ok: true } } };
      },
    },
    kv: {
      async get() { return null; },
      async set() { return { ok: true }; },
    },
    targets: overrides.targets,
  };

  vm.runInNewContext(source, {
    cindy,
    console,
    URL,
    Set,
    Map,
    Promise,
    setTimeout,
    clearTimeout,
  });

  return {
    cindy,
    nodeRequests,
    previewCalls,
    sentMessages,
    emitHost(msg) {
      assert.equal(typeof hostListener, 'function');
      return hostListener(msg);
    },
  };
}

test('console-bridge registers, forwards dispatch notifications, sends ack, and handles superseded', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ipcPath = process.platform === 'win32'
    ? `\\\\.\\pipe\\tm-cb-test-${process.pid}-${Date.now()}`
    : path.join(dir, 'bridge.sock');

  const server = await startMockConsoleIpc(ipcPath);
  const notifications = [];
  const bridge = createConsoleBridge({
    emitNotification(method, params) {
      notifications.push({ method, params });
    },
    reconnectDelaysMs: [30, 50, 80],
  });
  t.after(async () => {
    bridge.close();
    await server.close();
  });

  const reg = bridge.connectAndRegister({
    ipcPath,
    projectKey: 'proj-alpha',
    sessionId: 'sess-1',
    label: '背包开发',
  });
  assert.equal(reg.ok, true);

  const regMsg = await server.waitFor((m) => m.type === 'register' && m.sessionId === 'sess-1');
  assert.equal(regMsg.projectKey, 'proj-alpha');
  assert.equal(regMsg.hostKind, 'cindy');

  // Server sends dispatch -> bridge emits JSON-RPC notification
  server.broadcast({
    type: 'dispatch',
    requestKey: 'req-1',
    projectKey: 'proj-alpha',
    sessionId: 'sess-1',
    action: 'fix_build_failure',
    taskId: 'task-42',
    text: '构建失败，请修复',
    context: 'scripts/main.lua:12 syntax error',
  });

  await new Promise((r) => setTimeout(r, 40));
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].method, 'console_bridge/dispatch');
  assert.equal(notifications[0].params.requestKey, 'req-1');
  assert.equal(notifications[0].params.context, 'scripts/main.lua:12 syntax error');

  // Bridge relays ACK back to console
  const ackRes = bridge.sendAck({
    requestKey: 'req-1',
    status: 'accepted',
    message: '已投递',
  });
  assert.equal(ackRes.ok, true);
  const ackMsg = await server.waitFor((m) => m.type === 'ack' && m.requestKey === 'req-1');
  assert.equal(ackMsg.status, 'accepted');

  // Superseded clears stale session so future dispatch for sess-1 is rejected
  server.broadcast({
    type: 'superseded',
    projectKey: 'proj-alpha',
    sessionId: 'sess-1',
    replacedBySessionId: 'sess-2',
  });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(bridge.sessionCount(), 0);

  server.broadcast({
    type: 'dispatch',
    requestKey: 'req-stale',
    projectKey: 'proj-alpha',
    sessionId: 'sess-1',
    text: 'stale',
  });
  const staleAck = await server.waitFor((m) => m.type === 'ack' && m.requestKey === 'req-stale');
  assert.equal(staleAck.status, 'rejected');
  assert.equal(staleAck.code, 'SESSION_NOT_ACTIVE');
});

test('console-bridge performs bounded 3-attempt reconnect then stops cleanly', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ipcPath = process.platform === 'win32'
    ? `\\\\.\\pipe\\tm-cb-reconn-${process.pid}-${Date.now()}`
    : path.join(dir, 'reconn.sock');

  const server = await startMockConsoleIpc(ipcPath);
  const bridge = createConsoleBridge({
    reconnectDelaysMs: [20, 30, 40],
  });
  t.after(async () => {
    bridge.close();
    await server.close();
  });

  bridge.connectAndRegister({
    ipcPath,
    projectKey: 'proj-reconn',
    sessionId: 'sess-r1',
    label: '重连测试',
  });
  await server.waitFor((m) => m.type === 'register');
  const beforeCount = server.received.filter((m) => m.type === 'register').length;

  // Drop connection while server stays alive -> bridge reconnects and re-registers once
  server.dropAll();
  await server.waitFor(() => server.received.filter((m) => m.type === 'register').length > beforeCount);
  assert.equal(bridge.isConnected(), true);

  // Stop server completely -> bridge tries at most 3 times and stops cleanly without crashing
  await server.close();
  await new Promise((r) => setTimeout(r, 180));
  assert.equal(bridge.isConnected(), false);
});

test('isValidIpcPath rejects empty, relative Unix, or control-char paths', () => {
  assert.equal(isValidIpcPath(''), false);
  assert.equal(isValidIpcPath('relative.sock'), false);
  assert.equal(isValidIpcPath('/tmp/bad\n.sock'), false);
  if (process.platform === 'win32') {
    assert.equal(isValidIpcPath('\\\\.\\pipe\\tm-ok'), true);
    assert.equal(isValidIpcPath('C:\\temp\\bad.sock'), false);
  } else {
    assert.equal(isValidIpcPath('/tmp/tm-ok.sock'), true);
  }
});

test('main.js openMakerConsole registers bridge best-effort and routes console_bridge/dispatch via targets.send', async () => {
  const targetSends = [];
  const ackCalls = [];
  const registerCalls = [];

  const harness = loadMainHarness({
    onNodeRequest(req) {
      const action = req.params?.arguments?.action;
      if (action === 'console_open') {
        return {
          ok: true,
          result: {
            structuredContent: {
              ok: true,
              url: 'http://127.0.0.1:45123/?projectid=p123',
              bridge_ipc_path: process.platform === 'win32' ? '\\\\.\\pipe\\tm-main' : '/tmp/tm-main.sock',
              projectKey: 'proj-key-1',
              instance_id: 'inst-1',
            },
          },
        };
      }
      if (action === 'console_bridge_register') {
        registerCalls.push(req.params.arguments);
        return { ok: true, result: { structuredContent: { ok: true } } };
      }
      if (action === 'console_bridge_ack') {
        ackCalls.push(req.params.arguments);
        return { ok: true, result: { structuredContent: { ok: true } } };
      }
      return { ok: true, result: { structuredContent: { ok: true } } };
    },
    targets: {
      async resolve({ session }) {
        if (session === 'sess-live') return { kind: 'task', id: 'sess-live' };
        return null;
      },
      async send(payload) {
        targetSends.push(payload);
        if (payload.requestKey === 'req-throw') throw new Error('ipc timeout');
        if (payload.requestKey === 'req-reject') {
          return { accepted: false, code: 'BUSY', message: '目标繁忙' };
        }
        return { accepted: true };
      },
    },
  });

  // 1. maker_console registers bridge session best-effort
  harness.emitHost({
    type: 'tool-call',
    callId: 'call-1',
    tool: 'maker_console',
    args: {
      session_context: {
        session_id: 'sess-live',
        workdir: process.platform === 'win32' ? 'C:\\games\\MyGame' : '/tmp/games/MyGame',
        workdir_is_local: true,
        workdir_is_read_only: false,
      },
    },
  });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(registerCalls.length, 1);
  assert.equal(registerCalls[0].sessionId, 'sess-live');
  assert.equal(registerCalls[0].projectKey, 'proj-key-1');
  assert.equal(registerCalls[0].label, 'MyGame');
  assert.equal(registerCalls[0].hostName, 'Cindy');
  assert.equal(harness.sentMessages[0].ok, true);
  assert.equal(new URL(harness.sentMessages[0].result.url).searchParams.get('agent_host'), 'Cindy');

  // 2. Dispatch -> accepted
  harness.emitHost({
    type: 'event',
    name: 'node-notification',
    entry: 'node/account.cjs',
    method: 'console_bridge/dispatch',
    params: {
      requestKey: 'req-ok',
      sessionId: 'sess-live',
      text: '构建失败请修复',
      context: 'log details',
    },
  });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(targetSends.length, 1);
  assert.equal(targetSends[0].delivery, 'queue');
  assert.equal(targetSends[0].context, 'log details');
  assert.equal(ackCalls.at(-1).status, 'accepted');

  // 3. Dispatch to missing target -> rejected
  harness.emitHost({
    type: 'event',
    name: 'node-notification',
    entry: 'node/account.cjs',
    method: 'console_bridge/dispatch',
    params: {
      requestKey: 'req-missing',
      sessionId: 'sess-gone',
      text: '构建失败',
    },
  });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(ackCalls.at(-1).status, 'rejected');
  assert.equal(ackCalls.at(-1).code, 'TARGET_NOT_FOUND');

  // 4. Dispatch where targets.send throws -> uncertain (never rejected)
  harness.emitHost({
    type: 'event',
    name: 'node-notification',
    entry: 'node/account.cjs',
    method: 'console_bridge/dispatch',
    params: {
      requestKey: 'req-throw',
      sessionId: 'sess-live',
      text: '构建失败',
    },
  });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(ackCalls.at(-1).status, 'uncertain');
  assert.equal(ackCalls.at(-1).code, 'SEND_UNCERTAIN');

  // 5. Dispatch explicitly rejected by Cindy -> rejected
  harness.emitHost({
    type: 'event',
    name: 'node-notification',
    entry: 'node/account.cjs',
    method: 'console_bridge/dispatch',
    params: {
      requestKey: 'req-reject',
      sessionId: 'sess-live',
      text: '构建失败',
    },
  });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(ackCalls.at(-1).status, 'rejected');
  assert.equal(ackCalls.at(-1).code, 'BUSY');
});

test('main.js degrades cleanly when console_bridge_register fails or cindy.targets is unavailable', async () => {
  const ackCalls = [];
  const harness = loadMainHarness({
    onNodeRequest(req) {
      const action = req.params?.arguments?.action;
      if (action === 'console_open') {
        return {
          ok: true,
          result: {
            structuredContent: {
              ok: true,
              url: 'http://127.0.0.1:45123/',
              bridge_ipc_path: process.platform === 'win32' ? '\\\\.\\pipe\\tm-deg' : '/tmp/tm-deg.sock',
              projectKey: 'proj-deg',
            },
          },
        };
      }
      if (action === 'console_bridge_register') {
        throw new Error('bridge unavailable');
      }
      if (action === 'console_bridge_ack') {
        ackCalls.push(req.params.arguments);
        return { ok: true, result: { structuredContent: { ok: true } } };
      }
      return { ok: true, result: { structuredContent: { ok: true } } };
    },
    targets: undefined,
  });

  harness.emitHost({
    type: 'tool-call',
    callId: 'call-deg',
    tool: 'maker_console',
    args: {
      session_context: {
        session_id: 'sess-deg',
        workdir: process.platform === 'win32' ? 'C:\\games\\Deg' : '/tmp/games/Deg',
        workdir_is_local: true,
        workdir_is_read_only: false,
      },
    },
  });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(harness.sentMessages[0].ok, true);

  harness.emitHost({
    type: 'event',
    name: 'node-notification',
    entry: 'node/account.cjs',
    method: 'console_bridge/dispatch',
    params: {
      requestKey: 'req-no-targets',
      sessionId: 'sess-deg',
      text: '构建失败',
    },
  });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(ackCalls.at(-1).status, 'rejected');
  assert.equal(ackCalls.at(-1).code, 'TARGETS_UNAVAILABLE');
});
