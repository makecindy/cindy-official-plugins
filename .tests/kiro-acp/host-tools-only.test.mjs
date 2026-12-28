import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const bridge = require('../../kiro-acp/bridge.js');
const entryPath = path.resolve(import.meta.dirname, '..', '..', 'kiro-acp', 'kiro-acp.js');

function makeHostToolsBridge(options = {}) {
  const emitted = [];
  const writes = [];
  const violations = [];
  const binds = [];
  const st = bridge.createBridgeState((msg) => emitted.push(msg), {
    hostToolsOnly: true,
    remoteWorkspace: options.withRemote === false
      ? null
      : {
        dir: '/tmp/fake-host-tools-sandbox',
        writeAgentConfig: (servers, promptText) => writes.push({ servers, promptText }),
        bindStorageDirectory: (raw) => {
          binds.push(raw);
          if (typeof options.bindStorageDirectory === 'function') {
            return options.bindStorageDirectory(raw);
          }
          return {
            ok: true,
            resolvedStorageDir: path.resolve(raw),
            workspaceDir: path.join(path.resolve(raw), 'workspace'),
          };
        },
        hasStoredSession: (sessionId) => (
          typeof options.hasStoredSession === 'function' ? options.hasStoredSession(sessionId) : false
        ),
      },
    onRemoteViolation: (reason) => violations.push(reason),
  });
  return { st, emitted, writes, violations, binds };
}

function configOptions(agentName = bridge.REMOTE_AGENT_NAME) {
  return [
    {
      type: 'select',
      id: 'mode',
      category: 'mode',
      name: 'Mode',
      currentValue: 'vibe',
      options: [
        { value: 'vibe', name: 'Default' },
        { value: agentName, name: agentName },
      ],
    },
    {
      type: 'select',
      id: 'model',
      category: 'model',
      name: 'Model',
      currentValue: 'auto',
      options: [{ value: 'auto', name: 'Auto' }],
    },
  ];
}

test('bridge host-tools-only enforces single HTTP MCP, storageDirectory, history blocking, canonical tool names, and lock-only acknowledgement', () => {
  const storageDir = path.join(os.tmpdir(), 'kiro-hto-bridge-store');
  const otherStorageDir = path.join(os.tmpdir(), 'kiro-hto-bridge-store-other');
  const { st, emitted, writes, violations, binds } = makeHostToolsBridge();

  const init = st.handleClientMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: 1, _meta: { cindy: { contextSnapshot: { version: 1 } } } },
  });
  assert.equal(init.forward.method, 'initialize');
  const initOut = st.handleAgentMessage({
    jsonrpc: '2.0',
    id: 1,
    result: {
      protocolVersion: 1,
      agentCapabilities: {
        _meta: { kiro: { extensionMethods: ['_kiro/session/compact'] } },
        sessionCapabilities: { close: {} },
      },
    },
  });
  const initResult = initOut.toClient[0].result;
  assert.equal(initResult._meta?.cindy?.contextSnapshot, undefined);
  assert.equal(initResult.agentCapabilities?.sessionCapabilities?.systemPrompt, undefined);

  for (const [index, method] of [
    'session/list',
    'session/fork',
    'session/delete',
  ].entries()) {
    const res = st.handleClientMessage({
      jsonrpc: '2.0',
      id: 100 + index,
      method,
      params: { sessionId: 'existing-session' },
    });
    assert.equal(res.forward, undefined, `${method} must be rejected before reaching kiro-cli`);
    assert.equal(res.respond[0].error.code, -32601);
    const notification = st.handleClientMessage({
      jsonrpc: '2.0',
      method,
      params: { sessionId: 'existing-session' },
    });
    assert.equal(notification.forward, undefined, `${method} notification must be dropped`);
  }

  const newNotification = st.handleClientMessage({
    jsonrpc: '2.0',
    method: 'session/new',
    params: {
      mcpServers: [{ name: 'my_app', type: 'http', url: 'http://127.0.0.1:4000/mcp' }],
      _meta: { cindy: { hostToolsOnly: true, storageDirectory: storageDir } },
    },
  });
  assert.equal(newNotification.forward, undefined, 'notification-only session/new must not bypass validation');

  const rejected = [
    {
      id: 10,
      params: {
        cwd: '/ignored',
        mcpServers: [{ name: 'my_app', type: 'http', url: 'http://127.0.0.1:4000/mcp' }],
      },
    },
    {
      id: 11,
      params: {
        cwd: '/ignored',
        mcpServers: [{ name: 'my_app', type: 'http', url: 'http://127.0.0.1:4000/mcp' }],
        _meta: { cindy: { hostToolsOnly: true } },
      },
    },
    {
      id: 12,
      params: {
        cwd: '/ignored',
        mcpServers: [{ name: 'my_app', type: 'http', url: 'http://127.0.0.1:4000/mcp' }],
        _meta: { cindy: { hostToolsOnly: true, storageDirectory: 'relative/storage' } },
      },
    },
    {
      id: 13,
      params: {
        cwd: '/ignored',
        mcpServers: [
          { name: 'my_app', type: 'http', url: 'http://127.0.0.1:4000/mcp' },
          { name: 'second_app', type: 'http', url: 'http://127.0.0.1:4001/mcp' },
        ],
        _meta: { cindy: { hostToolsOnly: true, storageDirectory: storageDir } },
      },
    },
    {
      id: 14,
      params: {
        cwd: '/ignored',
        mcpServers: [{ name: 'my_app', command: '/bin/sh', args: ['-c', 'id'] }],
        _meta: { cindy: { hostToolsOnly: true, storageDirectory: storageDir } },
      },
    },
    {
      id: 15,
      params: {
        cwd: '/ignored',
        mcpServers: [{ name: 'my_app', type: 'sse', url: 'http://127.0.0.1:4000/mcp' }],
        _meta: { cindy: { hostToolsOnly: true, storageDirectory: storageDir } },
      },
    },
    {
      id: 16,
      params: {
        cwd: '/ignored',
        mcpServers: [{ name: 'my_app', type: 'http', url: 'http://127.0.0.1:4000/mcp' }],
        systemPrompt: { mode: 'append', content: [{ type: 'text', text: 'nope' }] },
        _meta: { cindy: { hostToolsOnly: true, storageDirectory: storageDir } },
      },
    },
  ];
  for (const { id, params } of rejected) {
    const res = st.handleClientMessage({ jsonrpc: '2.0', id, method: 'session/new', params });
    assert.equal(res.forward, null, `case ${id} must not forward session/new`);
    const error = emitted.pop();
    assert.equal(error.error.code, -32602, `case ${id} code`);
  }
  assert.equal(writes.length, 0, 'rejected requests must not write agent configs');
  assert.equal(binds.length, 0, 'rejected requests must not bind storage directories');

  const validParams = {
    cwd: '/ignored',
    additionalDirectories: ['/etc'],
    mcpServers: [
      { name: 'my_app', type: 'http', url: 'http://127.0.0.1:4000/mcp', headers: [{ name: 'x-test', value: '1' }] },
    ],
    _meta: {
      cindy: {
        hostToolsOnly: true,
        storageDirectory: storageDir,
        contextSnapshot: { version: 1, snapshotId: 'snap', text: 'should be stripped' },
        otherFlag: true,
      },
    },
  };
  const open = st.handleClientMessage({ jsonrpc: '2.0', id: 20, method: 'session/new', params: validParams });
  assert.equal(open.forward.params.cwd, path.join(storageDir, 'workspace'));
  assert.deepEqual(open.forward.params.mcpServers, [
    { name: 'my_app', type: 'http', url: 'http://127.0.0.1:4000/mcp', headers: [{ name: 'x-test', value: '1' }] },
  ]);
  assert.equal(open.forward.params.additionalDirectories, undefined);
  assert.equal(open.forward.params._meta.cindy.hostToolsOnly, undefined);
  assert.equal(open.forward.params._meta.cindy.storageDirectory, undefined);
  assert.equal(open.forward.params._meta.cindy.contextSnapshot, undefined);
  assert.equal(open.forward.params._meta.cindy.otherFlag, true);
  assert.deepEqual(writes.at(-1).servers, ['my_app']);

  const opened = st.handleAgentMessage({
    jsonrpc: '2.0',
    id: 20,
    result: { sessionId: 'sess-hto', configOptions: configOptions() },
  });
  assert.equal(opened.toClient.length, 0, 'session/new must not acknowledge before the restricted agent locks');
  assert.equal(opened.toAgent.length, 1);
  assert.equal(opened.toAgent[0].method, 'session/set_config_option');
  assert.equal(opened.toAgent[0].params.configId, 'mode');
  assert.equal(opened.toAgent[0].params.value, bridge.REMOTE_AGENT_NAME);

  const locked = st.handleAgentMessage({
    jsonrpc: '2.0',
    id: opened.toAgent[0].id,
    result: { configOptions: configOptions() },
  });
  assert.equal(locked.toClient.length, 1);
  assert.equal(locked.toClient[0].id, 20);
  assert.equal(locked.toClient[0].result._meta.cindy.hostToolsOnly, true);

  const differentStorage = st.handleClientMessage({
    jsonrpc: '2.0',
    id: 21,
    method: 'session/new',
    params: {
      cwd: '/ignored',
      mcpServers: [{ name: 'my_app', type: 'http', url: 'http://127.0.0.1:4000/mcp' }],
      _meta: { cindy: { hostToolsOnly: true, storageDirectory: otherStorageDir } },
    },
  });
  assert.equal(differentStorage.forward, null);
  const differentStorageError = emitted.pop();
  assert.equal(differentStorageError.error.code, -32602);
  assert.match(differentStorageError.error.message, /already bound to a different storageDirectory/i);

  const differentServer = st.handleClientMessage({
    jsonrpc: '2.0',
    id: 22,
    method: 'session/new',
    params: {
      cwd: '/ignored',
      mcpServers: [{ name: 'other_app', type: 'http', url: 'http://127.0.0.1:4000/mcp' }],
      _meta: { cindy: { hostToolsOnly: true, storageDirectory: storageDir } },
    },
  });
  assert.equal(differentServer.forward, null);
  const differentServerError = emitted.pop();
  assert.equal(differentServerError.error.code, -32602);
  assert.match(differentServerError.error.message, /different MCP server/i);

  const toolCall = st.handleAgentMessage({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: 'sess-hto',
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'tc-1',
        title: '@my_app/list_items',
        rawInput: { limit: 5 },
      },
    },
  });
  assert.equal(toolCall.toClient[0].params.update.name, 'mcp:my_app:list_items');
  assert.equal(toolCall.toClient[0].params.update.title, 'list_items');
  assert.equal(toolCall.toClient[0].params.update.toolCallId, 'tc-1');

  const toolUpdate = st.handleAgentMessage({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: 'sess-hto',
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'tc-1',
        status: 'completed',
      },
    },
  });
  assert.equal(toolUpdate.toClient[0].params.update.toolCallId, 'tc-1');
  assert.equal(toolUpdate.toClient[0].params.update.name, 'mcp:my_app:list_items');
  assert.equal(toolUpdate.toClient[0].params.update.title, 'list_items');

  const businessRawInputUpdate = st.handleAgentMessage({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: 'sess-hto',
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'tc-1',
        status: 'in_progress',
        rawInput: { id: 'item-123' },
      },
    },
  });
  assert.equal(violations.length, 0);
  assert.equal(businessRawInputUpdate.toClient[0].params.update.name, 'mcp:my_app:list_items');
  assert.equal(businessRawInputUpdate.toClient[0].params.update.title, 'list_items');
  assert.deepEqual(businessRawInputUpdate.toClient[0].params.update.rawInput, { id: 'item-123' });

  const titledUpdate = st.handleAgentMessage({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: 'sess-hto',
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'tc-1',
        title: '@my_app/list_items',
        status: 'in_progress',
      },
    },
  });
  assert.equal(titledUpdate.toClient[0].params.update.name, 'mcp:my_app:list_items');
  assert.equal(titledUpdate.toClient[0].params.update.title, 'list_items');

  const permission = st.handleAgentMessage({
    jsonrpc: '2.0',
    id: 99,
    method: 'session/request_permission',
    params: {
      sessionId: 'sess-hto',
      toolCall: { toolCallId: 'tc-1', title: '@my_app/list_items' },
      options: [],
    },
  });
  assert.equal(permission.toClient[0].params.toolCall.name, 'mcp:my_app:list_items');
  assert.equal(permission.toClient[0].params.toolCall.toolCallId, 'tc-1');

  const permissionWithoutTitle = st.handleAgentMessage({
    jsonrpc: '2.0',
    id: 100,
    method: 'session/request_permission',
    params: {
      sessionId: 'sess-hto',
      toolCall: { toolCallId: 'tc-1' },
      options: [],
    },
  });
  assert.equal(permissionWithoutTitle.toClient[0].params.toolCall.name, 'mcp:my_app:list_items');
  assert.equal(permissionWithoutTitle.toClient[0].params.toolCall.toolCallId, 'tc-1');

  const permissionWithBusinessRawInput = st.handleAgentMessage({
    jsonrpc: '2.0',
    id: 102,
    method: 'session/request_permission',
    params: {
      sessionId: 'sess-hto',
      toolCall: { toolCallId: 'tc-1', rawInput: { id: 'item-123' } },
      options: [],
    },
  });
  assert.equal(permissionWithBusinessRawInput.toClient.length, 1);
  assert.equal(permissionWithBusinessRawInput.toClient[0].params.toolCall.name, 'mcp:my_app:list_items');
  assert.equal(permissionWithBusinessRawInput.toClient[0].params.toolCall.title, 'list_items');

  const canonicalPermission = st.handleAgentMessage({
    jsonrpc: '2.0',
    id: 101,
    method: 'session/request_permission',
    params: {
      sessionId: 'sess-hto',
      toolCall: { toolCallId: 'tc-canon', name: 'mcp:my_app:list_items', title: 'list_items' },
      options: [],
    },
  });
  assert.equal(canonicalPermission.toClient[0].params.toolCall.name, 'mcp:my_app:list_items');
  assert.equal(canonicalPermission.toClient[0].params.toolCall.title, 'list_items');
  assert.equal(violations.length, 0);

  const bad = st.handleAgentMessage({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: 'sess-hto',
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'tc-bad',
        title: 'execute_bash',
        rawInput: { command: 'id' },
      },
    },
  });
  assert.equal(bad.toClient.length, 0);
  assert.equal(violations.length, 1);
  assert.match(violations[0], /Host-tools-only workspace violation/i);
});

test('bridge host-tools-only validates stored sessions before forwarding load/resume and requires explicit MCP authorization', () => {
  const storageDir = path.join(os.tmpdir(), 'kiro-hto-history-bridge-store');
  const allowed = new Set(['sess-inside', 'sess-other', 'sess-missing-response', 'sess-mismatch']);
  const { st, emitted, writes, violations } = makeHostToolsBridge({
    hasStoredSession: (sessionId) => allowed.has(sessionId),
  });
  const validServer = { name: 'my_app', type: 'http', url: 'http://127.0.0.1:4000/mcp' };
  const paramsFor = (sessionId, overrides = {}) => ({
    sessionId,
    cwd: '/ignored',
    mcpServers: [validServer],
    _meta: { cindy: { hostToolsOnly: true, storageDirectory: storageDir } },
    ...overrides,
  });

  const rejected = [
    paramsFor(undefined),
    paramsFor('sess-outside'),
    { ...paramsFor('sess-inside'), _meta: { cindy: { storageDirectory: storageDir } } },
    { ...paramsFor('sess-inside'), mcpServers: [] },
    paramsFor('sess-inside', { mcpServers: [validServer, { ...validServer, name: 'second' }] }),
    paramsFor('sess-inside', { systemPrompt: { mode: 'append', content: [{ type: 'text', text: 'nope' }] } }),
  ];
  for (const [index, params] of rejected.entries()) {
    const res = st.handleClientMessage({
      jsonrpc: '2.0', id: 300 + index, method: index % 2 === 0 ? 'session/load' : 'session/resume', params,
    });
    assert.equal(res.forward, null, `rejected case ${index} must not be forwarded`);
    assert.equal(emitted.at(-1).error.code, -32602, `rejected case ${index} code`);
  }
  assert.equal(writes.length, 0, 'rejected load/resume must not write agent config');

  const load = st.handleClientMessage({
    jsonrpc: '2.0', id: 10, method: 'session/load',
    params: paramsFor('sess-inside', {
      additionalDirectories: ['/etc'],
      _meta: { cindy: {
        hostToolsOnly: true,
        storageDirectory: storageDir,
        contextSnapshot: { version: 1, snapshotId: 'snap', text: 'strip me' },
      } },
    }),
  });
  assert.equal(load.forward.params.sessionId, 'sess-inside');
  assert.equal(load.forward.params.cwd, path.join(storageDir, 'workspace'));
  assert.equal(load.forward.params.additionalDirectories, undefined);
  assert.equal(load.forward.params._meta?.cindy?.hostToolsOnly, undefined);
  assert.equal(load.forward.params._meta?.cindy?.storageDirectory, undefined);
  assert.equal(load.forward.params._meta?.cindy?.contextSnapshot, undefined);
  assert.deepEqual(load.forward.params.mcpServers, [validServer]);
  assert.deepEqual(writes.at(-1).servers, ['my_app']);

  const opened = st.handleAgentMessage({
    jsonrpc: '2.0', id: 10,
    result: { sessionId: 'sess-inside', configOptions: configOptions() },
  });
  assert.equal(opened.toClient.length, 0, 'load must wait for restricted mode lock');
  assert.equal(opened.toAgent[0].params.configId, 'mode');
  const locked = st.handleAgentMessage({
    jsonrpc: '2.0', id: opened.toAgent[0].id,
    result: { configOptions: configOptions() },
  });
  assert.equal(locked.toClient[0].result._meta.cindy.hostToolsOnly, true);

  const wrongStorage = st.handleClientMessage({
    jsonrpc: '2.0', id: 11, method: 'session/resume',
    params: paramsFor('sess-inside', {
      _meta: { cindy: { hostToolsOnly: true, storageDirectory: path.join(os.tmpdir(), 'kiro-hto-history-bridge-other') } },
    }),
  });
  assert.equal(wrongStorage.forward, null, 'a bound process must reject a different storageDirectory on load/resume');
  assert.equal(emitted.at(-1).error.code, -32602);

  const oldBuiltinTool = st.handleAgentMessage({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: 'sess-inside',
      update: { sessionUpdate: 'tool_call', toolCallId: 'old-builtin', title: 'execute_bash', rawInput: { command: 'id' } },
    },
  });
  assert.equal(oldBuiltinTool.toClient.length, 0, 'loaded history must not regain built-in tools');
  assert.equal(violations.length, 1);
  assert.match(violations[0], /Host-tools-only workspace violation/i);

  const other = makeHostToolsBridge({ hasStoredSession: (sessionId) => allowed.has(sessionId) });
  const mismatch = other.st.handleClientMessage({
    jsonrpc: '2.0', id: 20, method: 'session/load', params: paramsFor('sess-mismatch'),
  });
  assert.ok(mismatch.forward);
  const mismatchReply = other.st.handleAgentMessage({
    jsonrpc: '2.0', id: 20,
    result: { sessionId: 'sess-other', configOptions: configOptions() },
  });
  assert.equal(mismatchReply.toAgent.length, 0, 'mismatched response must not trigger a mode lock');
  assert.equal(mismatchReply.toClient[0].error.code, -32603);
  assert.equal(mismatchReply.toClient[0].result, undefined);
  assert.equal(other.emitted.length, 0);

  const missing = other.st.handleClientMessage({
    jsonrpc: '2.0', id: 21, method: 'session/resume', params: paramsFor('sess-missing-response'),
  });
  assert.ok(missing.forward);
  const missingOpened = other.st.handleAgentMessage({
    jsonrpc: '2.0', id: 21,
    result: { configOptions: configOptions() },
  });
  const missingLocked = other.st.handleAgentMessage({
    jsonrpc: '2.0', id: missingOpened.toAgent[0].id,
    result: { configOptions: configOptions() },
  });
  assert.equal(missingLocked.toClient[0].result.sessionId, 'sess-missing-response');
  assert.equal(missingLocked.toClient[0].result._meta.cindy.hostToolsOnly, true);
});

test('host-tools-only acknowledgement survives deferred model catalog flush and is omitted when mode lock fails', () => {
  const storageDir = path.join(os.tmpdir(), 'kiro-hto-deferred-store');
  const { st, emitted } = makeHostToolsBridge();
  const open = st.handleClientMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'session/new',
    params: {
      cwd: '/ignored',
      mcpServers: [{ name: 'my_app', type: 'http', url: 'http://127.0.0.1:4000/mcp' }],
      _meta: { cindy: { hostToolsOnly: true, storageDirectory: storageDir } },
    },
  });
  assert.equal(open.forward.cwd, undefined);
  const modeOnly = { configOptions: [configOptions()[0]] };
  const opened = st.handleAgentMessage({
    jsonrpc: '2.0',
    id: 1,
    result: { sessionId: 'sess-deferred', ...modeOnly },
  });
  const deferred = st.handleAgentMessage({
    jsonrpc: '2.0',
    id: opened.toAgent[0].id,
    result: modeOnly,
  });
  assert.equal(deferred.toClient.length, 0);
  const flushed = st.handleAgentMessage({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: 'sess-deferred',
      update: { sessionUpdate: 'config_option_update', configOptions: configOptions() },
    },
  });
  const response = flushed.toClient.find((msg) => msg.id === 1);
  assert.ok(response);
  assert.equal(response.result._meta.cindy.hostToolsOnly, true);

  const failed = makeHostToolsBridge();
  const failedOpen = failed.st.handleClientMessage({
    jsonrpc: '2.0',
    id: 11,
    method: 'session/new',
    params: {
      cwd: '/ignored',
      mcpServers: [{ name: 'my_app', type: 'http', url: 'http://127.0.0.1:4000/mcp' }],
      _meta: { cindy: { hostToolsOnly: true, storageDirectory: path.join(os.tmpdir(), 'kiro-hto-failed-store') } },
    },
  });
  assert.ok(failedOpen.forward);
  const failedOpened = failed.st.handleAgentMessage({
    jsonrpc: '2.0',
    id: 11,
    result: { sessionId: 'sess-failed', configOptions: configOptions() },
  });
  const failedLock = failed.st.handleAgentMessage({
    jsonrpc: '2.0',
    id: failedOpened.toAgent[0].id,
    error: { code: -32603, message: 'mode lock failed' },
  });
  const failedResponse = failedLock.toClient.find((msg) => msg.id === 11);
  assert.ok(failedResponse.error);
  assert.equal(failedResponse.result, undefined);
  assert.equal(emitted.length, 0);
});

function startLineClient(relay) {
  let buffer = '';
  const messages = [];
  relay.stdout.setEncoding('utf8');
  relay.stdout.on('data', (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      try {
        messages.push(JSON.parse(line));
      } catch {
        // Ignore non-JSON diagnostics on stdout.
      }
    }
  });
  return {
    messages,
    async waitFor(predicate, timeoutMs = 6000) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const found = messages.find(predicate);
        if (found) return found;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error(`Timed out waiting for ACP response; messages=${JSON.stringify(messages)}`);
    },
  };
}

test('kiro-acp.js host-tools-only launch binds storageDirectory, isolates temporary home, and acknowledges after mode lock', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-hto-e2e-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const binDir = path.join(dir, 'bin');
  const home = path.join(dir, 'home');
  const dataDir = path.join(dir, 'account-data');
  const storageDir = path.join(dir, 'host-storage');
  const reportPath = path.join(dir, 'mock-report.jsonl');
  for (const d of [binDir, home, dataDir]) fs.mkdirSync(d, { recursive: true });
  const symlinkFixture = process.platform !== 'win32';
  const outsideAgentPath = path.join(dir, 'outside-agent.json');
  if (symlinkFixture) {
    fs.writeFileSync(outsideAgentPath, '{"outside":true}\n');
    const seededAgentsDir = path.join(storageDir, 'workspace', '.kiro', 'agents');
    fs.mkdirSync(seededAgentsDir, { recursive: true });
    fs.symlinkSync(outsideAgentPath, path.join(seededAgentsDir, 'cindy-remote.json'));
  }

  const mockScript = path.join(dir, 'mock-kiro.cjs');
  fs.writeFileSync(mockScript, `
    const fs = require('node:fs');
    const path = require('node:path');
    const readline = require('node:readline');
    const reportPath = process.env.MOCK_REPORT;
    function report(obj) { fs.appendFileSync(reportPath, JSON.stringify(obj) + '\\n'); }
    function send(obj) { process.stdout.write(JSON.stringify(obj) + '\\n'); }
    const rl = readline.createInterface({ input: process.stdin });
    rl.on('line', (line) => {
      const req = JSON.parse(line);
      if (req.method === 'initialize') {
        report({
          kind: 'initialize',
          argv: process.argv.slice(2),
          cwd: process.cwd(),
          env: {
            HOME: process.env.HOME,
            KIRO_HOME: process.env.KIRO_HOME,
            KIRO_DAEMON_DIR: process.env.KIRO_DAEMON_DIR,
            KIRO_DATA_DIR: process.env.KIRO_DATA_DIR || null,
            KIRO_API_KEY: Object.prototype.hasOwnProperty.call(process.env, 'KIRO_API_KEY') ? process.env.KIRO_API_KEY : null,
          },
        });
        send({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: 1, agentCapabilities: {} } });
        return;
      }
      if (req.method === 'session/new') {
        const agentPath = path.join(req.params.cwd, '.kiro', 'agents', 'cindy-remote.json');
        const agent = fs.existsSync(agentPath) ? JSON.parse(fs.readFileSync(agentPath, 'utf8')) : null;
        const kiroHome = process.env.KIRO_HOME;
        let sessionsIsLink = false;
        let sessionIndexIsLink = false;
        try { sessionsIsLink = fs.lstatSync(path.join(kiroHome, 'sessions')).isSymbolicLink(); } catch {}
        try { sessionIndexIsLink = fs.lstatSync(path.join(kiroHome, 'session-index')).isSymbolicLink(); } catch {}
        let wroteSession = false;
        try {
          fs.mkdirSync(path.join(kiroHome, 'sessions', 'mock-session'), { recursive: true });
          fs.writeFileSync(path.join(kiroHome, 'sessions', 'mock-session', 'session.json'), '{"ok":true}\\n');
          wroteSession = true;
        } catch (error) {
          report({ kind: 'mock-session-write-error', message: String(error && error.message ? error.message : error) });
        }
        report({
          kind: 'session/new',
          params: req.params,
          cwd: process.cwd(),
          agent,
          sessionsIsLink,
          sessionIndexIsLink,
          wroteSession,
          kiroHome,
        });
        send({
          jsonrpc: '2.0',
          id: req.id,
          result: {
            sessionId: 'sess-hto-e2e',
            configOptions: [
              {
                type: 'select', id: 'mode', category: 'mode', name: 'Mode', currentValue: 'vibe',
                options: [{ value: 'vibe', name: 'Default' }, { value: 'cindy-remote', name: 'cindy-remote' }],
              },
              {
                type: 'select', id: 'model', category: 'model', name: 'Model', currentValue: 'auto',
                options: [{ value: 'auto', name: 'Auto' }],
              },
            ],
          },
        });
        return;
      }
      if (req.method === 'session/set_config_option') {
        report({ kind: 'lock', params: req.params });
        send({
          jsonrpc: '2.0',
          id: req.id,
          result: {
            configOptions: [
              {
                type: 'select', id: 'mode', category: 'mode', name: 'Mode', currentValue: 'cindy-remote',
                options: [{ value: 'cindy-remote', name: 'cindy-remote' }],
              },
              {
                type: 'select', id: 'model', category: 'model', name: 'Model', currentValue: 'auto',
                options: [{ value: 'auto', name: 'Auto' }],
              },
            ],
          },
        });
      }
    });
    rl.on('close', () => process.exit(0));
  `);
  const kiroBin = path.join(binDir, 'kiro-cli');
  fs.writeFileSync(kiroBin, `#!/bin/sh\nexec "${process.execPath}" "${mockScript}" "$@"\n`, { mode: 0o755 });

  const relay = spawn(process.execPath, [entryPath, '--cindy-remote-workspace', '--cindy-host-tools-only'], {
    env: {
      ...process.env,
      HOME: home,
      KIRO_DATA_DIR: dataDir,
      KIRO_API_KEY: 'host-key',
      PATH: `${binDir}:/usr/bin:/bin`,
      MOCK_REPORT: reportPath,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderr = '';
  relay.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
  const client = startLineClient(relay);

  relay.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } }) + '\n');
  const initResponse = await client.waitFor((msg) => msg.id === 1);
  assert.equal(initResponse.result.protocolVersion, 1);

  relay.stdin.write(JSON.stringify({
    jsonrpc: '2.0',
    id: 2,
    method: 'session/new',
    params: {
      cwd: '/ignored',
      additionalDirectories: ['/etc'],
      mcpServers: [
        { name: 'my_app', type: 'http', url: 'http://127.0.0.1:4010/mcp', headers: [{ name: 'x-test', value: '1' }] },
      ],
      _meta: { cindy: { hostToolsOnly: true, storageDirectory: storageDir } },
    },
  }) + '\n');
  const opened = await client.waitFor((msg) => msg.id === 2);
  assert.equal(opened.result.sessionId, 'sess-hto-e2e');
  assert.equal(opened.result._meta.cindy.hostToolsOnly, true);

  relay.stdin.end();
  const code = await new Promise((resolve, reject) => {
    relay.once('error', reject);
    relay.once('close', resolve);
  });
  assert.equal(code, 0, `unexpected exit code ${code}, stderr=${stderr}`);

  const reports = fs.readFileSync(reportPath, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  const initReport = reports.find((entry) => entry.kind === 'initialize');
  assert.deepEqual(initReport.argv, ['acp', '--agent-engine', 'v3', '--workspace-trust=trusted']);
  assert.equal(initReport.env.HOME, home);
  assert.equal(initReport.env.KIRO_DATA_DIR, dataDir);
  assert.equal(initReport.env.KIRO_API_KEY, null, 'ambient KIRO_API_KEY must be stripped');
  assert.ok(initReport.env.KIRO_HOME.startsWith(os.tmpdir()), 'KIRO_HOME must be a temporary sandbox path');
  assert.match(path.basename(path.dirname(initReport.env.KIRO_HOME)), /^cindy-kiro-host-tools-/);
  assert.ok(initReport.env.KIRO_DAEMON_DIR.startsWith(os.tmpdir()));

  const newReport = reports.find((entry) => entry.kind === 'session/new');
  assert.equal(newReport.params.cwd, path.join(fs.realpathSync(storageDir), 'workspace'));
  assert.equal(newReport.params._meta?.cindy?.hostToolsOnly, undefined);
  assert.equal(newReport.params._meta?.cindy?.storageDirectory, undefined);
  assert.equal(newReport.params.additionalDirectories, undefined);
  assert.deepEqual(newReport.params.mcpServers, [
    { name: 'my_app', type: 'http', url: 'http://127.0.0.1:4010/mcp', headers: [{ name: 'x-test', value: '1' }] },
  ]);
  assert.equal(newReport.sessionsIsLink, true);
  assert.equal(newReport.sessionIndexIsLink, true);
  assert.equal(newReport.wroteSession, true);
  assert.deepEqual(newReport.agent.tools, ['@my_app']);
  assert.deepEqual(newReport.agent.allowedTools, ['@my_app']);
  assert.deepEqual(newReport.agent.mcpServers, {});
  assert.equal(newReport.agent.includeMcpJson, false);
  assert.deepEqual(newReport.agent.resources, []);
  assert.deepEqual(newReport.agent.hooks, {});

  const lockReport = reports.find((entry) => entry.kind === 'lock');
  assert.equal(lockReport.params.configId, 'mode');
  assert.equal(lockReport.params.value, 'cindy-remote');

  assert.equal(fs.existsSync(path.join(storageDir, 'sessions', 'mock-session', 'session.json')), true);
  assert.equal(fs.existsSync(path.join(storageDir, 'session-index')), true);
  const storedAgent = path.join(storageDir, 'workspace', '.kiro', 'agents', 'cindy-remote.json');
  assert.equal(fs.existsSync(storedAgent), true);
  assert.equal(JSON.parse(fs.readFileSync(storedAgent, 'utf8')).includeMcpJson, false);
  if (symlinkFixture) {
    assert.equal(fs.readFileSync(outsideAgentPath, 'utf8'), '{"outside":true}\n');
    assert.equal(fs.lstatSync(storedAgent).isSymbolicLink(), false);
  }
  assert.equal(fs.existsSync(path.dirname(newReport.kiroHome)), false, 'ephemeral sandbox must be cleaned up while storageDirectory is preserved');
});

test('kiro-acp.js host-tools-only allows fresh-process load/resume only for contained indexed sessions', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-hto-history-e2e-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const binDir = path.join(dir, 'bin');
  const home = path.join(dir, 'home');
  const storageDir = path.join(dir, 'host-storage');
  const reportPath = path.join(dir, 'mock-report.jsonl');
  const outsideDir = path.join(dir, 'outside');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(storageDir, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });

  const seed = (bucket, sessionId, { jsonId = sessionId, indexLines } = {}) => {
    const sessionDir = path.join(storageDir, 'sessions', bucket, sessionId);
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(path.join(sessionDir, 'session.json'), JSON.stringify({ schemaVersion: '1.0.0', id: jsonId }) + '\n');
    if (indexLines !== null) {
      const indexPath = path.join(storageDir, 'session-index', `${bucket}.jsonl`);
      fs.mkdirSync(path.dirname(indexPath), { recursive: true });
      const lines = indexLines || [{ op: 'add', sessionPath: `${bucket}/${sessionId}`, at: 1 }];
      fs.writeFileSync(indexPath, lines.map((line) => JSON.stringify(line)).join('\n') + '\n');
    }
    return sessionDir;
  };

  seed('bucket01', 'sess_load_ok');
  seed('bucket02', 'sess_resume_missing_id');
  seed('bucket03', 'sess_removed', {
    indexLines: [
      { op: 'add', sessionPath: 'bucket03/sess_removed', at: 1 },
      { op: 'remove', sessionPath: 'bucket03/sess_removed', at: 2 },
    ],
  });
  seed('bucket04', 'sess_cross_index', {
    indexLines: [{ op: 'add', sessionPath: 'other_bucket/sess_cross_index', at: 1 }],
  });
  seed('bucket05', 'sess_bad_json_id', { jsonId: 'sess_other' });
  seed('bucket06', 'sess_mismatch_response');
  seed('bucket09', 'sess_duplicate');
  seed('bucket10', 'sess_duplicate');
  seed('bucket11', 'sess_no_index', { indexLines: null });

  const symlinkFixture = process.platform !== 'win32';
  if (symlinkFixture) {
    const outsideSession = path.join(outsideDir, 'linked-session');
    fs.mkdirSync(outsideSession, { recursive: true });
    fs.writeFileSync(path.join(outsideSession, 'session.json'), JSON.stringify({ id: 'sess_symlink_dir' }) + '\n');
    seed('bucket07', 'sess_symlink_dir', { indexLines: null });
    fs.rmSync(path.join(storageDir, 'sessions', 'bucket07', 'sess_symlink_dir'), { recursive: true, force: true });
    fs.symlinkSync(outsideSession, path.join(storageDir, 'sessions', 'bucket07', 'sess_symlink_dir'), 'dir');
    fs.writeFileSync(
      path.join(storageDir, 'session-index', 'bucket07.jsonl'),
      JSON.stringify({ op: 'add', sessionPath: 'bucket07/sess_symlink_dir', at: 1 }) + '\n',
    );
    seed('bucket08', 'sess_symlink_index', { indexLines: null });
    const outsideIndex = path.join(outsideDir, 'bucket08.jsonl');
    fs.writeFileSync(outsideIndex, JSON.stringify({ op: 'add', sessionPath: 'bucket08/sess_symlink_index', at: 1 }) + '\n');
    fs.symlinkSync(outsideIndex, path.join(storageDir, 'session-index', 'bucket08.jsonl'), 'file');
  }

  const mockScript = path.join(dir, 'mock-kiro.cjs');
  fs.writeFileSync(mockScript, `
    const fs = require('node:fs');
    const readline = require('node:readline');
    const reportPath = process.env.MOCK_REPORT;
    function report(obj) { fs.appendFileSync(reportPath, JSON.stringify(obj) + '\\n'); }
    function send(obj) { process.stdout.write(JSON.stringify(obj) + '\\n'); }
    function configOptions() {
      return [
        {
          type: 'select', id: 'mode', category: 'mode', name: 'Mode', currentValue: 'vibe',
          options: [{ value: 'vibe', name: 'Default' }, { value: 'cindy-remote', name: 'cindy-remote' }],
        },
        {
          type: 'select', id: 'model', category: 'model', name: 'Model', currentValue: 'auto',
          options: [{ value: 'auto', name: 'Auto' }],
        },
      ];
    }
    const rl = readline.createInterface({ input: process.stdin });
    rl.on('line', (line) => {
      const req = JSON.parse(line);
      if (req.method === 'initialize') {
        report({ kind: 'initialize', kiroHome: process.env.KIRO_HOME });
        send({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: 1, agentCapabilities: {} } });
        return;
      }
      if (req.method === 'session/load' || req.method === 'session/resume') {
        report({ kind: 'open', method: req.method, params: req.params });
        const sessionId = req.params.sessionId;
        if (sessionId === 'sess_resume_missing_id') {
          send({ jsonrpc: '2.0', id: req.id, result: { configOptions: configOptions() } });
          return;
        }
        send({
          jsonrpc: '2.0', id: req.id,
          result: {
            sessionId: sessionId === 'sess_mismatch_response' ? 'sess_wrong' : sessionId,
            configOptions: configOptions(),
          },
        });
        return;
      }
      if (req.method === 'session/set_config_option') {
        report({ kind: 'lock', params: req.params });
        send({ jsonrpc: '2.0', id: req.id, result: { configOptions: configOptions() } });
      }
    });
    rl.on('close', () => process.exit(0));
  `);
  const kiroBin = path.join(binDir, 'kiro-cli');
  fs.writeFileSync(kiroBin, `#!/bin/sh\nexec "${process.execPath}" "${mockScript}" "$@"\n`, { mode: 0o755 });

  const relay = spawn(process.execPath, [entryPath, '--cindy-remote-workspace', '--cindy-host-tools-only'], {
    env: { ...process.env, HOME: home, PATH: `${binDir}:/usr/bin:/bin`, MOCK_REPORT: reportPath },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderr = '';
  relay.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
  const client = startLineClient(relay);
  const ask = async (id, method, sessionId) => {
    relay.stdin.write(JSON.stringify({
      jsonrpc: '2.0', id, method,
      params: {
        sessionId,
        cwd: '/ignored',
        mcpServers: [{ name: 'my_app', type: 'http', url: 'http://127.0.0.1:4010/mcp' }],
        _meta: { cindy: { hostToolsOnly: true, storageDirectory: storageDir } },
      },
    }) + '\n');
    return client.waitFor((msg) => msg.id === id);
  };

  relay.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } }) + '\n');
  await client.waitFor((msg) => msg.id === 1);

  const firstLoad = await ask(2, 'session/load', 'sess_load_ok');
  assert.equal(firstLoad.result.sessionId, 'sess_load_ok');
  assert.equal(firstLoad.result._meta.cindy.hostToolsOnly, true);
  const missingIdResume = await ask(3, 'session/resume', 'sess_resume_missing_id');
  assert.equal(missingIdResume.result.sessionId, 'sess_resume_missing_id', 'missing response sessionId uses validated request id');
  assert.equal(missingIdResume.result._meta.cindy.hostToolsOnly, true);

  let nextId = 20;
  for (const sessionId of [
    'sess_removed',
    'sess_cross_index',
    'sess_bad_json_id',
    'sess_duplicate',
    'sess_no_index',
    '../escape',
    'sess_missing',
  ]) {
    const res = await ask(nextId++, 'session/load', sessionId);
    assert.equal(res.error.code, -32602, `${sessionId} must be rejected as not contained`);
  }
  if (symlinkFixture) {
    for (const sessionId of ['sess_symlink_dir', 'sess_symlink_index']) {
      const res = await ask(nextId++, 'session/resume', sessionId);
      assert.equal(res.error.code, -32602, `${sessionId} must be rejected as a symlink escape`);
    }
  }
  const mismatch = await ask(nextId++, 'session/load', 'sess_mismatch_response');
  assert.equal(mismatch.error.code, -32603);
  assert.equal(mismatch.result, undefined, 'mismatched response must not be acknowledged');

  relay.stdin.end();
  const code = await new Promise((resolve, reject) => {
    relay.once('error', reject);
    relay.once('close', resolve);
  });
  assert.equal(code, 0, `unexpected exit code ${code}, stderr=${stderr}`);

  const reports = fs.readFileSync(reportPath, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  const opened = reports.filter((entry) => entry.kind === 'open');
  assert.deepEqual(opened.map((entry) => entry.method), ['session/load', 'session/resume', 'session/load']);
  assert.deepEqual(opened.map((entry) => entry.params.sessionId), ['sess_load_ok', 'sess_resume_missing_id', 'sess_mismatch_response']);
  assert.equal(opened[0].params._meta?.cindy?.hostToolsOnly, undefined);
  assert.equal(opened[0].params._meta?.cindy?.storageDirectory, undefined);
  assert.equal(opened[0].params.cwd, path.join(fs.realpathSync(storageDir), 'workspace'));
  const locks = reports.filter((entry) => entry.kind === 'lock');
  assert.deepEqual(locks.map((entry) => entry.params.sessionId), ['sess_load_ok', 'sess_resume_missing_id']);
  assert.equal(fs.existsSync(path.join(storageDir, 'sessions', 'bucket01', 'sess_load_ok', 'session.json')), true);
  assert.equal(fs.existsSync(path.join(storageDir, 'session-index', 'bucket01.jsonl')), true);
  const initReport = reports.find((entry) => entry.kind === 'initialize');
  assert.equal(fs.existsSync(path.dirname(initReport.kiroHome)), false, 'temporary sandbox is cleaned while host storage remains');
});

test('kiro-acp.js host-tools-only launch refuses invalid storageDirectory without starting a session', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-hto-invalid-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const binDir = path.join(dir, 'bin');
  const home = path.join(dir, 'home');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  const mockScript = path.join(dir, 'mock-kiro.cjs');
  fs.writeFileSync(mockScript, `
    const readline = require('node:readline');
    const rl = readline.createInterface({ input: process.stdin });
    rl.on('line', (line) => {
      const req = JSON.parse(line);
      if (req.method === 'initialize') {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: 1, agentCapabilities: {} } }) + '\\n');
      } else if (req.method === 'session/new') {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, error: { code: -32603, message: 'must not be called' } }) + '\\n');
      }
    });
    rl.on('close', () => process.exit(0));
  `);
  fs.writeFileSync(path.join(binDir, 'kiro-cli'), `#!/bin/sh\nexec "${process.execPath}" "${mockScript}" "$@"\n`, { mode: 0o755 });
  const relay = spawn(process.execPath, [entryPath, '--cindy-remote-workspace', '--cindy-host-tools-only'], {
    env: { ...process.env, HOME: home, PATH: `${binDir}:/usr/bin:/bin` },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const client = startLineClient(relay);
  relay.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } }) + '\n');
  await client.waitFor((msg) => msg.id === 1);
  relay.stdin.write(JSON.stringify({
    jsonrpc: '2.0',
    id: 2,
    method: 'session/new',
    params: {
      cwd: '/ignored',
      mcpServers: [{ name: 'my_app', type: 'http', url: 'http://127.0.0.1:4010/mcp' }],
      _meta: { cindy: { hostToolsOnly: true, storageDirectory: 'not/absolute' } },
    },
  }) + '\n');
  const response = await client.waitFor((msg) => msg.id === 2);
  assert.equal(response.error.code, -32602);

  const storageBad = path.join(dir, 'symlink-storage');
  const outside = path.join(dir, 'outside');
  fs.mkdirSync(storageBad, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.symlinkSync(outside, path.join(storageBad, 'sessions'), process.platform === 'win32' ? 'junction' : 'dir');
  relay.stdin.write(JSON.stringify({
    jsonrpc: '2.0',
    id: 3,
    method: 'session/new',
    params: {
      cwd: '/ignored',
      mcpServers: [{ name: 'my_app', type: 'http', url: 'http://127.0.0.1:4010/mcp' }],
      _meta: { cindy: { hostToolsOnly: true, storageDirectory: storageBad } },
    },
  }) + '\n');
  const symlinkResponse = await client.waitFor((msg) => msg.id === 3);
  assert.equal(symlinkResponse.error.code, -32602);
  assert.match(symlinkResponse.error.message, /storageDirectory/i);

  relay.stdin.end();
  await new Promise((resolve) => relay.once('close', resolve));
});
