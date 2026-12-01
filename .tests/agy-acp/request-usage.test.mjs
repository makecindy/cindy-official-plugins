import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createRequestUsageRelay, resolveAppDataDir } = require('../../cindy-antigravity-acp/agy-request-usage.js');
const { attachSteering } = require('../../cindy-antigravity-acp/agy-steering.js');

function makeTempAppData() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-agy-req-usage-'));
  return {
    dir,
    transcriptPath(sessionId) {
      const file = path.join(dir, 'brain', sessionId, '.system_generated', 'logs', 'transcript.jsonl');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      return file;
    },
    cleanup() {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function appendLine(file, obj) {
  fs.appendFileSync(file, JSON.stringify(obj) + '\n', 'utf8');
}

describe('cindy-antigravity-acp per-request usage relay', () => {
  test('attaches _meta.cindy.requestUsage to usage_update for completed tool-calling steps and skips final non-tool step', () => {
    const fx = makeTempAppData();
    try {
      const sessionId = '484a5dac-e347-4638-9b06-028b4c644236';
      const file = fx.transcriptPath(sessionId);
      // Pre-existing step from an earlier turn must never be replayed on resume.
      appendLine(file, {
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        output_tokens: 999,
        tool_calls: [{ name: 'run_command' }],
      });

      const relay = createRequestUsageRelay({ appDataDir: fx.dir });
      relay.request({ jsonrpc: '2.0', id: 1, method: 'session/resume', params: { sessionId } });
      relay.response({ jsonrpc: '2.0', id: 1, result: { sessionId } });
      relay.request({ jsonrpc: '2.0', id: 2, method: 'session/prompt', params: { sessionId, prompt: [] } });

      // Before any new step is written, usage_update passes through untouched.
      const initialUsage = {
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId, update: { sessionUpdate: 'usage_update', used: 100, size: 1048576 } },
      };
      assert.equal(relay.notification(initialUsage), null);

      // Step 3 finishes with a tool call -> attached onto usage_update.
      appendLine(file, {
        step_index: 3,
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        output_tokens: 107,
        tool_calls: [{ name: 'run_command' }],
      });
      const step1Usage = {
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId, update: { sessionUpdate: 'usage_update', used: 13249, size: 1048576 } },
      };
      const enriched = relay.notification(step1Usage);
      assert.ok(enriched);
      assert.equal(enriched.before, undefined);
      assert.deepEqual(enriched.message.params.update._meta, {
        cindy: { requestUsage: { outputTokens: 107 } },
      });

      // Duplicate check sees nothing new.
      assert.equal(relay.notification(step1Usage), null);

      // Step 5 (tool call) flushed only when tool_call_update arrives -> emitted as standalone usage_update before tool_call_update.
      appendLine(file, {
        step_index: 5,
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        output_tokens: 245,
        tool_calls: [{ name: 'read_file' }],
      });
      const toolDone = {
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: 't2', status: 'completed' } },
      };
      const beforeTool = relay.notification(toolDone);
      assert.ok(beforeTool);
      assert.deepEqual(beforeTool.before, [{
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId,
          update: {
            sessionUpdate: 'usage_update',
            _meta: { cindy: { requestUsage: { outputTokens: 245 } } },
          },
        },
      }]);
      assert.equal(beforeTool.message, toolDone);

      // Final non-tool step is NOT emitted mid-turn so PromptResponse.usage supplies thoughtTokens too.
      appendLine(file, {
        step_index: 7,
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        output_tokens: 2989,
        tool_calls: [],
      });
      const finalUsage = {
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId, update: { sessionUpdate: 'usage_update', used: 16333, size: 1048576 } },
      };
      assert.equal(relay.notification(finalUsage), null);

      relay.response({ jsonrpc: '2.0', id: 2, result: { stopReason: 'end_turn' } });
    } finally {
      fx.cleanup();
    }
  });

  test('ignores unsafe session IDs, missing files, and malformed transcript lines safely', () => {
    const fx = makeTempAppData();
    try {
      const relay = createRequestUsageRelay({ appDataDir: fx.dir });
      relay.request({ jsonrpc: '2.0', id: 1, method: 'session/prompt', params: { sessionId: '../escape', prompt: [] } });
      assert.equal(relay.notification({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: '../escape', update: { sessionUpdate: 'usage_update', used: 10, size: 100 } },
      }), null);

      const sessionId = 'safe-session-2';
      const file = fx.transcriptPath(sessionId);
      relay.request({ jsonrpc: '2.0', id: 2, method: 'session/new', params: {} });
      relay.response({ jsonrpc: '2.0', id: 2, result: { sessionId } });
      relay.request({ jsonrpc: '2.0', id: 3, method: 'session/prompt', params: { sessionId, prompt: [] } });
      fs.appendFileSync(file, 'not-json\n{"type":"PLANNER_RESPONSE","status":"RUNNING","output_tokens":50,"tool_calls":[{"name":"x"}]}\n', 'utf8');
      assert.equal(relay.notification({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId, update: { sessionUpdate: 'tool_call', toolCallId: 't1', status: 'in_progress' } },
      }), null);
    } finally {
      fx.cleanup();
    }
  });

  test('resolves appDataDir for default login vs isolated accountDir', () => {
    assert.equal(
      resolveAppDataDir({ homeDir: '/tmp/home-a' }),
      path.join('/tmp/home-a', '.gemini', 'antigravity-cli'),
    );
    assert.equal(
      resolveAppDataDir({ accountDir: '/tmp/acct-1', platform: 'darwin' }),
      path.join('/tmp/acct-1', '.gemini', 'antigravity-cli'),
    );
  });

  test('attachSteering reports per-request usage until the steered turn ends', async () => {
    const fx = makeTempAppData();
    try {
      const sessionId = 'sess-stdio-1';
      const file = fx.transcriptPath(sessionId);
      const clientIn = new PassThrough();
      const clientOut = new PassThrough();
      const child = { stdin: new PassThrough(), stdout: new PassThrough() };
      const received = [];
      const sent = [];
      child.stdin.on('data', (chunk) => sent.push(JSON.parse(chunk.toString('utf8'))));
      clientOut.on('data', (chunk) => {
        for (const line of chunk.toString('utf8').split('\n').filter(Boolean)) {
          received.push(JSON.parse(line));
        }
      });

      const relay = createRequestUsageRelay({ appDataDir: fx.dir });
      attachSteering(clientIn, clientOut, child, () => {}, null, null, relay);

      // Handshake: initialize + session/new + session/prompt
      clientIn.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } }) + '\n');
      child.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        result: { protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.5.20' }, agentCapabilities: {} },
      }) + '\n');
      clientIn.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd: fx.dir, mcpServers: [] } }) + '\n');
      child.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 2, result: { sessionId } }) + '\n');
      clientIn.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'session/prompt', params: { sessionId, prompt: [] } }) + '\n');

      const sendPrompt = (id, method) => clientIn.write(JSON.stringify({
        jsonrpc: '2.0', id, method, params: { sessionId, prompt: [{ type: 'text', text: 'continue' }] },
      }) + '\n');
      const finish = (id, outputTokens) => child.stdout.write(JSON.stringify({
        jsonrpc: '2.0', id, result: { stopReason: 'end_turn', usage: { outputTokens } },
      }) + '\n');
      const sendUsageUpdate = () => child.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId, update: { sessionUpdate: 'usage_update', used: 5000, size: 1048576 } },
      }) + '\n');

      sendPrompt(4, 'session/prompt');
      assert.equal(received.at(-1).error?.code, -32603);
      sendPrompt(5, '_session/steering');
      const replacement = sent.at(-1);
      assert.equal(replacement.method, 'session/prompt');
      assert.notEqual(replacement.id, 3);
      finish(3, 7);
      assert.deepEqual(received.at(-1).result, { outcome: 'injected' });

      appendLine(file, {
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        output_tokens: 88,
        tool_calls: [{ name: 'run_command' }],
      });
      sendUsageUpdate();
      assert.deepEqual(received.at(-1).params.update._meta, { cindy: { requestUsage: { outputTokens: 88 } } });
      finish(replacement.id, 13);
      assert.deepEqual(received.at(-1), {
        jsonrpc: '2.0', id: 3, result: { stopReason: 'end_turn', usage: { outputTokens: 20 } },
      });

      appendLine(file, {
        step_index: 2,
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        output_tokens: 99,
        tool_calls: [{ name: 'run_command' }],
      });
      sendUsageUpdate();
      assert.equal(received.at(-1).params.update._meta, undefined, 'the finished turn is no longer tracked');
    } finally {
      fx.cleanup();
    }
  });
});
