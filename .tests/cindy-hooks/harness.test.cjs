'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const context = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname, '../../cindy-hooks/harness.js'), 'utf8'), context);
const sessionId = 'local-session';
const privateText = '正文、工具输出、用户路径均不可送出';

function observe(name, data) {
  // Copy the packet across the page boundary as the host does before dispatch.
  return structuredClone(context.harnessPacket({ name, seq: 42, data: { sessionId, ...data } }));
}

function expected(hostEvent, event, metadata, engine) {
  return { v: 1, hook_event_name: 'HarnessEvent', kind: 'observation', session_id: sessionId,
    seq: 42, hostEvent, event, ...(engine ? { engine } : {}), metadata };
}

// Fixtures follow the emitters in Cindy Desktop 0.1.160, including omitted optional fields.
const nativeCases = [
  ['claude-code', 'PreCompact', { trigger: 'manual' }],
  ['claude-code', 'PostCompact', { trigger: 'auto' }],
  ['claude-code', 'Stop', { stop_hook_active: false }],
  ['claude-code', 'StopFailure', { error: 'rate_limit' }],
  ['codex', 'contextCompaction', {}],
  ['codex', 'turn/completed', { status: 'completed' }],
  ['codex', 'error', { willRetry: false }],
  ['pi', 'auto_retry_start', { attempt: 1 }],
  ['pi', 'auto_retry_start', {}],
  ['pi', 'auto_retry_end', { success: false }],
  ['pi', 'compaction_start', {}],
  ['pi', 'compaction_end', { aborted: false }],
  ['pi', 'agent_settled', { aborted: true }],
];

for (const [engine, event, metadata] of nativeCases) {
  test(`native recovery maps ${engine} ${event} ${JSON.stringify(metadata)}`, () => {
    const packet = observe('did-native-recovery', { engine, nativeEvent: event,
      metadata: { ...metadata, errorText: privateText, transcript_path: privateText, summary: privateText } });
    assert.deepEqual(packet, expected('did-native-recovery', event, metadata, engine));
  });
}

test('shared lifecycle signals retain only documented identifiers and counters', () => {
  for (const name of ['did-session-created', 'did-session-archived', 'did-session-switched']) {
    assert.deepEqual(observe(name, { workdir: privateText }), expected(name, name, {}));
  }
  const start = 'did-turn-start';
  assert.deepEqual(observe(start, { agent: 'cc', model: 'example-model' }),
    expected(start, start, { model: 'example-model' }, 'claude-code'));
  const end = 'did-turn-end';
  const turn = { durationMs: 0, endReason: 'error', usage: { inputTokens: 15, outputTokens: 0,
    cacheReadTokens: 3, cacheCreationTokens: 2 } };
  assert.deepEqual(observe(end, { ...turn, agent: 'pi', usage: { ...turn.usage, other: privateText } }),
    expected(end, end, turn, 'pi'));
  for (const name of ['did-thinking-start', 'did-thinking-end']) {
    assert.deepEqual(observe(name, { blockId: 'block', text: privateText }), expected(name, name, { blockId: 'block' }));
  }
  for (const name of ['did-approval-start', 'did-approval-end', 'did-user-input-start', 'did-user-input-end']) {
    assert.deepEqual(observe(name, { requestId: 'request', text: privateText }),
      expected(name, name, { requestId: 'request' }));
  }
  const message = 'did-message-created';
  const metadata = { messageId: 'message', role: 'assistant', createdAt: '2026-12-08T12:00:00.000Z' };
  assert.deepEqual(observe(message, { ...metadata, content: [{ text: privateText }], historyCursor: privateText }),
    expected(message, message, metadata));
  const task = 'did-task-state-changed';
  const activity = { phase: 'needs-interaction', turnGeneration: 3, interactionKind: 'permission',
    recordStatus: 'active', currentTurnActive: true };
  assert.deepEqual(observe(task, { state: { changedAtMs: 100, activity: { ...activity, summary: privateText } } }),
    expected(task, task, { changedAtMs: 100, activity }));
  assert.deepEqual(observe(task, { state: { activity: null, status: 'archived' } }),
    expected(task, task, { activity: null, status: 'archived' }));
});

test('tool observations accept the translator payloads without copying command, result or error text', () => {
  const host = 'did-tool-execution';
  for (const [source, event, payload, metadata] of [
    ['claude-code', 'tool_use', { toolUseId: 't', toolName: 'Bash', input: { command: privateText } },
      { toolUseId: 't', toolName: 'Bash' }],
    ['codex', 'tool_result', { summary: privateText, toolUseIds: ['t', 'u'] }, { toolUseIds: ['t', 'u'] }],
    ['codex', 'tool_result_full', { toolUseId: 't', fullText: privateText, isError: false },
      { toolUseId: 't', isError: false }],
    ['pi', 'agent_task_update', { taskId: 'sub', parentToolUseId: 'spawn', status: 'running', subagentObservation: {
      kind: 'spawn', logicalSubagentId: 'sub' }, description: privateText },
      { taskId: 'sub', parentToolUseId: 'spawn', status: 'running' }],
    ['pi', 'error', { message: privateText }, {}],
  ]) {
    assert.deepEqual(observe(host, { source, eventType: event, payload }), expected(host, event, metadata, source));
  }
  assert.deepEqual(observe(host, { eventType: 'tool_result', payload: { toolUseIds: [] }, truncated: true }),
    expected(host, 'tool_result', { toolUseIds: [], truncated: true }));
});

test('unknown events, native engine mismatches and invalid session IDs are ignored', () => {
  for (const name of ['future-event', 'will-user-message', 'constructor', ['did-message-created']]) {
    assert.equal(observe(name, {}), null);
  }
  for (const [engine, nativeEvent] of [['codex', 'Stop'], ['pi', 'error'], ['unknown', 'Stop'],
    ['__proto__', 'constructor'], ['pi', '__proto__'], [['pi'], 'compaction_start'], ['pi', ['compaction_start']]]) {
    assert.equal(observe('did-native-recovery', { engine, nativeEvent }), null);
  }
  assert.equal(observe('did-tool-execution', { source: 'codex', eventType: 'tool-result-future' }), null);
  for (const id of ['', null, ['s'], 's'.repeat(513)]) {
    assert.equal(observe('did-turn-start', { sessionId: id, agent: 'codex' }), null);
  }
});

test('shared events without a recognized engine keep their useful metadata', () => {
  for (const source of [undefined, null, 'unknown', ['pi'], { agent: 'pi' }, 'constructor']) {
    assert.deepEqual(observe('did-tool-execution', { source, eventType: 'error', payload: privateText }),
      expected('did-tool-execution', 'error', {}));
  }
});

test('oversized identifiers do not escape the local command metadata budget', () => {
  const firstEight = Array.from({ length: 8 }, (_, index) => 't' + index);
  const packet = observe('did-tool-execution', { source: 'codex', eventType: 'tool_result', payload: {
    toolUseIds: [...firstEight, 't8'], toolName: 'x'.repeat(257), input: privateText } });
  assert.deepEqual(packet.metadata, { toolUseIds: firstEight, truncated: true });
});
