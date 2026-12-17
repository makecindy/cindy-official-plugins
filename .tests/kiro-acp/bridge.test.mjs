import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const bridge = require(path.resolve(import.meta.dirname, '..', '..', 'kiro-acp', 'bridge.js'));

test('bridge emits usage_update from V3 session_info_update context_usage and resolves model window', () => {
  const emitted = [];
  const state = bridge.createBridgeState((m) => emitted.push(m), {
    contextWindows: { 'custom-fast': 500000 },
  });

  state.handleClientMessage({ jsonrpc: '2.0', id: 1, method: 'session/new', params: {} });
  state.handleAgentMessage({
    jsonrpc: '2.0',
    id: 1,
    result: {
      sessionId: 'sess-v3',
      configOptions: [
        {
          id: 'model',
          category: 'model',
          type: 'select',
          name: 'Model',
          currentValue: 'custom-fast',
          options: [{ value: 'custom-fast', name: 'Custom Fast' }],
        },
      ],
    },
  });

  state.handleClientMessage({
    jsonrpc: '2.0',
    id: 2,
    method: 'session/prompt',
    params: { sessionId: 'sess-v3', prompt: [{ type: 'text', text: 'hi' }] },
  });

  const out = state.handleAgentMessage({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: 'sess-v3',
      update: {
        sessionUpdate: 'session_info_update',
        _meta: {
          kiro: {
            kind: 'context_usage',
            breakdown: {
              tools: { tokens: 10000 },
              yourPrompts: { tokens: 5000 },
              kiroResponses: { tokens: 2000 },
            },
          },
        },
      },
    },
  });

  const usageMsg = out.toClient.find((m) => m.params?.update?.sessionUpdate === 'usage_update');
  assert.ok(usageMsg, 'expected usage_update notification');
  assert.equal(usageMsg.params.update.used, 17000);
  assert.equal(usageMsg.params.update.size, 500000);
});

test('bridge emits usage_update from V2 _kiro.dev/metadata and updates window on session/set_model', () => {
  const state = bridge.createBridgeState(() => {}, {
    contextWindows: { 'auto': 1000000, 'claude-haiku-4.5': 200000 },
  });

  state.handleClientMessage({ jsonrpc: '2.0', id: 1, method: 'session/new', params: {} });
  state.handleAgentMessage({
    jsonrpc: '2.0',
    id: 1,
    result: {
      sessionId: 'sess-v2',
      models: {
        currentModelId: 'auto',
        availableModels: [
          { modelId: 'auto', name: 'Auto' },
          { modelId: 'claude-haiku-4.5', name: 'Haiku 4.5' },
        ],
      },
    },
  });

  state.handleClientMessage({
    jsonrpc: '2.0',
    id: 2,
    method: 'session/prompt',
    params: { sessionId: 'sess-v2', prompt: [{ type: 'text', text: 'hi' }] },
  });

  const metaOut = state.handleAgentMessage({
    jsonrpc: '2.0',
    method: '_kiro.dev/metadata',
    params: { sessionId: 'sess-v2', contextUsagePercentage: 1.5 },
  });
  const usage1 = metaOut.toClient.find((m) => m.params?.update?.sessionUpdate === 'usage_update');
  assert.ok(usage1);
  assert.equal(usage1.params.update.used, 15000);
  assert.equal(usage1.params.update.size, 1000000);

  const setReq = state.handleClientMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'session/set_config_option',
    params: { sessionId: 'sess-v2', configId: 'model', value: 'claude-haiku-4.5' },
  });
  assert.equal(setReq.forward.method, 'session/set_model');
  const setRes = state.handleAgentMessage({ jsonrpc: '2.0', id: 3, result: {} });
  const usage2 = setRes.toClient.find((m) => m.params?.update?.sessionUpdate === 'usage_update');
  assert.ok(usage2);
  assert.equal(usage2.params.update.size, 200000);
  assert.equal(usage2.params.update.used, 15000);
});

test('bridge supports /compact via _kiro/session/compact on V3 and emits compacted usage_update', () => {
  const state = bridge.createBridgeState(() => {});
  state.handleClientMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
  state.handleAgentMessage({
    jsonrpc: '2.0',
    id: 1,
    result: {
      protocolVersion: 1,
      agentCapabilities: {
        _meta: { kiro: { extensionMethods: ['_kiro/session/compact'] } },
      },
    },
  });

  state.handleClientMessage({ jsonrpc: '2.0', id: 2, method: 'session/new', params: {} });
  state.handleAgentMessage({
    jsonrpc: '2.0',
    id: 2,
    result: {
      sessionId: 'sess-c',
      configOptions: [
        {
          id: 'model',
          category: 'model',
          type: 'select',
          name: 'Model',
          currentValue: 'auto',
          options: [{ value: 'auto', name: 'Auto' }],
        },
      ],
    },
  });

  const avail = state.handleAgentMessage({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: 'sess-c',
      update: { sessionUpdate: 'available_commands_update', availableCommands: [] },
    },
  });
  assert.equal(avail.toClient[0].params.update.availableCommands.some((c) => c.name === 'compact'), true);

  const compactReq = state.handleClientMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'session/prompt',
    params: { sessionId: 'sess-c', prompt: [{ type: 'text', text: '/compact' }] },
  });
  assert.equal(compactReq.forward.method, '_kiro/session/compact');
  assert.deepEqual(compactReq.forward.params, { sessionId: 'sess-c' });

  state.handleAgentMessage({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: 'sess-c',
      update: {
        sessionUpdate: 'session_info_update',
        _meta: { kiro: { kind: 'context_usage', breakdown: { totalTokens: 4000 } } },
      },
    },
  });
  const compactDone = state.handleAgentMessage({
    jsonrpc: '2.0',
    id: compactReq.forward.id,
    result: {},
  });
  assert.equal(compactDone.toClient.some((m) => m.id === 3 && m.result?.stopReason === 'end_turn'), true);
});

test('bridge strips leaked tool-call XML outside fenced code blocks and recovers once per turn', () => {
  const state = bridge.createBridgeState(() => {}, { sendToAgent: () => {} });
  state.handleClientMessage({ jsonrpc: '2.0', id: 1, method: 'session/new', params: {} });
  state.handleAgentMessage({
    jsonrpc: '2.0',
    id: 1,
    result: {
      sessionId: 'sess-xml',
      configOptions: [{
        id: 'model', category: 'model', type: 'select', name: 'Model', currentValue: 'amazon-ergo',
        options: [{ value: 'amazon-ergo', name: 'Ergo' }],
      }],
    },
  });

  state.handleClientMessage({
    jsonrpc: '2.0',
    id: 2,
    method: 'session/prompt',
    params: { sessionId: 'sess-xml', prompt: [{ type: 'text', text: 'run ls' }] },
  });

  const out1 = state.handleAgentMessage({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: 'sess-xml',
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'Before <tool_use_purpose>secret</tool_use_purpose> After' },
      },
    },
  });
  const out2 = state.handleAgentMessage({ jsonrpc: '2.0', id: 2, result: { stopReason: 'end_turn' } });
  const visible = [...out1.toClient, ...out2.toClient]
    .filter((m) => m.params?.update?.sessionUpdate === 'agent_message_chunk')
    .map((m) => m.params.update.content.text)
    .join('');
  assert.equal(visible.includes('<tool_use_purpose>'), false);
  assert.equal(out2.toAgent.length, 1);
  assert.equal(out2.toAgent[0].method, 'session/prompt');
  assert.equal(out2.toAgent[0].params.prompt[0].text, bridge.RECOVERY_PROMPT_TEXT);

  // Code fence containing literal XML stays intact.
  const filter = bridge.createLeakedXmlStreamFilter();
  const kept = filter.push('```xml\n<tool_use_purpose>example</tool_use_purpose>\n```') + filter.flush();
  assert.match(kept, /<tool_use_purpose>example<\/tool_use_purpose>/);
});

test('bridge locks remote workspace to cindy-remote, restores @cindy_exec names, and flags built-in tools', () => {
  const written = [];
  let violated = false;
  const state = bridge.createBridgeState(() => {}, {
    remoteWorkspace: {
      dir: '/tmp/fake-remote',
      writeAgentConfig: (servers) => written.push(servers),
    },
    onRemoteViolation: () => { violated = true; },
  });

  state.handleClientMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'session/new',
    params: {
      cwd: '/remote',
      mcpServers: [{ name: 'cindy_exec', type: 'http', url: 'http://127.0.0.1:9/mcp' }],
    },
  });
  assert.deepEqual(written.at(-1), ['cindy_exec']);

  const newRes = state.handleAgentMessage({
    jsonrpc: '2.0',
    id: 1,
    result: {
      sessionId: 'sess-rem',
      configOptions: [
        {
          id: 'mode', category: 'mode', type: 'select', name: 'Mode', currentValue: 'kiro_default',
          options: [
            { value: 'kiro_default', name: 'Default' },
            { value: bridge.REMOTE_AGENT_NAME, name: 'Remote' },
          ],
        },
        {
          id: 'model', category: 'model', type: 'select', name: 'Model', currentValue: 'auto',
          options: [{ value: 'auto', name: 'Auto' }],
        },
      ],
    },
  });
  assert.equal(newRes.toAgent.length, 1);
  assert.equal(newRes.toAgent[0].method, 'session/set_config_option');
  assert.equal(newRes.toAgent[0].params.value, bridge.REMOTE_AGENT_NAME);

  const lockDone = state.handleAgentMessage({ jsonrpc: '2.0', id: newRes.toAgent[0].id, result: {} });
  const lockedModeOpt = lockDone.toClient[0].result.configOptions.find((o) => o.id === 'mode');
  assert.equal(lockedModeOpt.options.length, 1);
  assert.equal(lockedModeOpt.currentValue, 'default');

  const toolNotif = state.handleAgentMessage({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: 'sess-rem',
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'tc-1',
        title: '@cindy_exec/Bash',
        rawInput: { cmd: 'pwd' },
      },
    },
  });
  assert.equal(toolNotif.toClient[0].params.update.title, 'Bash');

  state.handleAgentMessage({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: 'sess-rem',
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'tc-bad',
        title: 'execute_bash',
        kind: 'execute',
      },
    },
  });
  assert.equal(violated, true);
});

test('bridge retries transient prompt failures and enriches Cindy error metadata', () => {
  const state = bridge.createBridgeState(() => {}, { retryDelaysMs: [0], maxTransientRetries: 1 });
  state.handleClientMessage({ jsonrpc: '2.0', id: 1, method: 'session/new', params: {} });
  state.handleAgentMessage({
    jsonrpc: '2.0',
    id: 1,
    result: {
      sessionId: 'sess-r',
      configOptions: [{
        id: 'model', category: 'model', type: 'select', name: 'Model', currentValue: 'auto',
        options: [{ value: 'auto', name: 'Auto' }],
      }],
    },
  });

  state.handleClientMessage({
    jsonrpc: '2.0',
    id: 2,
    method: 'session/prompt',
    params: { sessionId: 'sess-r', prompt: [{ type: 'text', text: 'hello' }] },
  });

  const retryOut = state.handleAgentMessage({
    jsonrpc: '2.0',
    id: 2,
    error: { code: -32603, message: 'Internal error', data: 'service unavailable 503' },
  });
  assert.equal(retryOut.toClient.length, 0);
  assert.equal(retryOut.toAgent.length, 1);
  assert.equal(retryOut.toAgent[0].method, 'session/prompt');

  const finalFail = state.handleAgentMessage({
    jsonrpc: '2.0',
    id: retryOut.toAgent[0].id,
    error: { code: -32603, message: 'Internal error', data: 'quota exceeded' },
  });
  assert.equal(finalFail.toClient[0].id, 2);
  assert.equal(finalFail.toClient[0].error.data._meta.cindy.kind, 'usage-limit');
});
