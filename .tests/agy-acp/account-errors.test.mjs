'use strict';

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../cindy-antigravity-acp');
const require = createRequire(import.meta.url);
const { accountErrorRelay, classifyAccountErrorResponse } = require(path.join(root, 'agy-account-errors.js'));

const NOW = Date.parse('2026-11-27T01:00:00.000Z');
const QUOTA_MSG = 'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h13m2s.';
const THIRD_PARTY_QUOTA_MSG = 'Third-party quota reached. Please switch to Gemini models or upgrade your subscription to increase your limits. Resets in 4h7m52s.';
const NOT_FOUND_MSG = 'NOT_FOUND (code 404): Requested entity was not found.';
const EXPECTED_RESET_MS = NOW + ((2 * 60 + 13) * 60 + 2) * 1000;
const EXPECTED_THIRD_PARTY_RESET_MS = NOW + ((4 * 60 + 7) * 60 + 52) * 1000;

function makeFakeAgyEnv(t, scriptBody) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-official-quota-err-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const jsPath = path.join(dir, 'fake-agy.js');
  fs.writeFileSync(jsPath, scriptBody, 'utf8');
  const binDir = path.join(dir, 'bin');
  fs.mkdirSync(binDir);
  if (process.platform === 'win32') {
    fs.writeFileSync(path.join(binDir, 'agy.cmd'), `@echo off\r\n"${process.execPath}" "${jsPath}" %*\r\n`, 'utf8');
  } else {
    const sh = path.join(binDir, 'agy');
    fs.writeFileSync(sh, `#!/bin/sh\nexec "${process.execPath}" "${jsPath}" "$@"\n`, { mode: 0o755 });
  }
  const configRoot = path.join(dir, 'config');
  fs.mkdirSync(configRoot);
  return {
    ...process.env,
    PATH: binDir + path.delimiter + (process.env.PATH || ''),
    XDG_CONFIG_HOME: configRoot,
    HOME: dir,
    USERPROFILE: dir,
    APPDATA: configRoot,
  };
}

function startRelay(env, args = []) {
  const child = spawn(process.execPath, [path.join(root, 'agy-acp.js'), ...args], {
    env,
    cwd: os.tmpdir(),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const lines = [];
  let buf = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let nl;
    while ((nl = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) lines.push(JSON.parse(line));
    }
  });
  child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
  const closed = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  return {
    child,
    lines,
    stderr: () => stderr,
    send: (msg) => child.stdin.write(JSON.stringify(msg) + '\n'),
    closed,
  };
}

async function waitFor(fn, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

describe('cindy-antigravity-acp account-errors', () => {
  test('classifies Individual quota reached with relative reset countdown, structured quota, auth and overload', () => {
    const individual = classifyAccountErrorResponse({
      jsonrpc: '2.0',
      id: 1,
      error: { code: -32603, message: QUOTA_MSG },
    }, NOW);
    assert.deepEqual(individual.error.data._meta.cindy, { kind: 'usage-limit', resetsAt: EXPECTED_RESET_MS });

    const thirdParty = classifyAccountErrorResponse({
      jsonrpc: '2.0',
      id: 11,
      error: { code: -32603, message: THIRD_PARTY_QUOTA_MSG },
    }, NOW);
    assert.deepEqual(thirdParty.error.data._meta.cindy, { kind: 'usage-limit', resetsAt: EXPECTED_THIRD_PARTY_RESET_MS });

    const structured = classifyAccountErrorResponse({
      jsonrpc: '2.0',
      id: 2,
      error: { code: -32603, message: 'quota', data: { reason: 'QUOTA_EXHAUSTED', resetTime: '2026-11-27T04:00:00.000Z' } },
    }, NOW);
    assert.deepEqual(structured.error.data._meta.cindy, {
      kind: 'usage-limit',
      resetsAt: Date.parse('2026-11-27T04:00:00.000Z'),
    });

    const overloaded = classifyAccountErrorResponse({
      jsonrpc: '2.0',
      id: 3,
      error: { code: -32603, message: 'MODEL_CAPACITY_EXHAUSTED', data: { reason: 'MODEL_CAPACITY_EXHAUSTED' } },
    }, NOW);
    assert.deepEqual(overloaded.error.data._meta.cindy, { kind: 'overloaded' });

    const auth = classifyAccountErrorResponse({
      jsonrpc: '2.0',
      id: 4,
      error: { code: -32000, message: 'Authentication required' },
    }, NOW);
    assert.deepEqual(auth.error.data._meta.cindy, { kind: 'auth-required' });

    const unrelated = { jsonrpc: '2.0', id: 5, error: { code: -32603, message: 'Tool timed out' } };
    assert.equal(classifyAccountErrorResponse(unrelated, NOW), unrelated);
  });

  test('accountErrorRelay converts terminal agy warning chunk + end_turn into classified usage-limit RPC error', () => {
    const relay = accountErrorRelay(() => NOW);
    relay.request({ jsonrpc: '2.0', id: 10, method: 'session/prompt', params: { sessionId: 's1', prompt: [] } });

    assert.deepEqual(
      relay.notification({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `\n⚠ ${QUOTA_MSG}\n` } } },
      }),
      { hold: true },
    );

    assert.equal(
      relay.notification({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: 's1', update: { sessionUpdate: 'usage_update', used: 100, size: 100000 } },
      }),
      null,
    );

    const converted = relay.response({ jsonrpc: '2.0', id: 10, result: { stopReason: 'end_turn' } });
    assert.equal(converted.result, undefined);
    assert.equal(converted.error.code, -32603);
    assert.equal(converted.error.message, QUOTA_MSG);
    assert.deepEqual(converted.error.data._meta.cindy, { kind: 'usage-limit', resetsAt: EXPECTED_RESET_MS });

    // Third-party quota warning chunk + end_turn must also convert with resetsAt.
    relay.request({ jsonrpc: '2.0', id: 12, method: 'session/prompt', params: { sessionId: 's1', prompt: [] } });
    assert.deepEqual(
      relay.notification({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `\n⚠ ${THIRD_PARTY_QUOTA_MSG}\n` } } },
      }),
      { hold: true },
    );
    const convertedThirdParty = relay.response({ jsonrpc: '2.0', id: 12, result: { stopReason: 'end_turn' } });
    assert.equal(convertedThirdParty.result, undefined);
    assert.equal(convertedThirdParty.error.code, -32603);
    assert.equal(convertedThirdParty.error.message, THIRD_PARTY_QUOTA_MSG);
    assert.deepEqual(convertedThirdParty.error.data._meta.cindy, {
      kind: 'usage-limit',
      resetsAt: EXPECTED_THIRD_PARTY_RESET_MS,
    });
  });

  test('accountErrorRelay flushes held warning if real content follows and never converts cancelled or replay chunks', () => {
    const relay = accountErrorRelay(() => NOW);
    const warnMsg = {
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `\n⚠ ${QUOTA_MSG}\n` } } },
    };

    assert.equal(relay.notification(warnMsg), null);

    relay.request({ jsonrpc: '2.0', id: 11, method: 'session/prompt', params: { sessionId: 's1', prompt: [] } });
    assert.deepEqual(relay.notification(warnMsg), { hold: true });
    assert.deepEqual(
      relay.notification({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Normal reply.' } } },
      }),
      { hold: false, flush: [warnMsg] },
    );
    const okResult = { jsonrpc: '2.0', id: 11, result: { stopReason: 'end_turn' } };
    assert.equal(relay.response(okResult), okResult);

    relay.request({ jsonrpc: '2.0', id: 12, method: 'session/prompt', params: { sessionId: 's1', prompt: [] } });
    assert.deepEqual(relay.notification(warnMsg), { hold: true });
    const cancelled = { jsonrpc: '2.0', id: 12, result: { stopReason: 'cancelled' } };
    const flushed = [];
    assert.equal(relay.response(cancelled, message => flushed.push(message)), cancelled);
    assert.deepEqual(flushed, [warnMsg]);

    // Interleaved prompts share a sessionId on update frames. A pending quotation cannot
    // turn either request into a quota failure when its origin is ambiguous.
    const start = id => relay.request({ id, method: 'session/prompt', params: { sessionId: 's1' } });
    start(13);
    assert.deepEqual(relay.notification(warnMsg), { hold: true });
    start(14);
    const original = { id: 13, result: { stopReason: 'end_turn' } };
    assert.equal(relay.response(original, message => flushed.push(message)), original);
    assert.deepEqual(flushed, [warnMsg, warnMsg]);
    assert.equal(relay.notification(warnMsg), null);
    const overlapping = { id: 14, result: { stopReason: 'end_turn' } };
    assert.equal(relay.response(overlapping), overlapping);
  });

  test('accountErrorRelay converts mid-turn quota warnings after thoughts, tool calls, or steering', () => {
    const relay = accountErrorRelay(() => NOW);
    const update = (u) => ({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: u } });

    // Multi-step turn: thought -> intermediate reply -> tool call -> tool result -> quota exhaustion.
    relay.request({ jsonrpc: '2.0', id: 20, method: 'session/prompt', params: { sessionId: 's1', prompt: [] } });
    assert.equal(relay.notification(update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Planning...' } })), null);
    assert.equal(relay.notification(update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Let me check that file.' } })), null);
    assert.equal(relay.notification(update({ sessionUpdate: 'tool_call', toolCallId: 'tc1', title: 'Read', status: 'in_progress' })), null);
    assert.equal(relay.notification(update({ sessionUpdate: 'tool_call_update', toolCallId: 'tc1', status: 'completed' })), null);
    assert.deepEqual(
      relay.notification(update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `\n⚠ ${QUOTA_MSG}\n` } })),
      { hold: true },
    );
    const converted = relay.response({ jsonrpc: '2.0', id: 20, result: { stopReason: 'end_turn' } });
    assert.equal(converted.result, undefined);
    assert.equal(converted.error.message, QUOTA_MSG);
    assert.deepEqual(converted.error.data._meta.cindy, { kind: 'usage-limit', resetsAt: EXPECTED_RESET_MS });

    // Steering after prior prose opens a fresh step within the active turn.
    relay.request({ jsonrpc: '2.0', id: 21, method: 'session/prompt', params: { sessionId: 's1', prompt: [] } });
    assert.equal(relay.notification(update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Working on step 1...' } })), null);
    relay.request({ jsonrpc: '2.0', id: 22, method: '_session/steering', params: { sessionId: 's1', prompt: [] } });
    assert.deepEqual(
      relay.notification(update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `\n⚠ ${QUOTA_MSG}\n` } })),
      { hold: true },
    );
    const steered = relay.response({ jsonrpc: '2.0', id: 21, result: { stopReason: 'end_turn' } });
    assert.equal(steered.error?.data?._meta?.cindy?.kind, 'usage-limit');
  });

  test('accountErrorRelay verifies warnings against agy task log for mid-stream errors and quote protection', (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-official-log-check-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const taskLog = path.join(dir, 'session.log');
    fs.writeFileSync(taskLog, 'I1128 23:00:00.000001 100 server_oauth.go:1] OAuth: authenticated successfully\n', 'utf8');

    const relay = accountErrorRelay(() => NOW, { taskLog });
    const update = (u) => ({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: u } });
    const warnMsg = update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `\n⚠ ${QUOTA_MSG}\n` } });

    // 1. Mid-stream quota error after prose in the SAME step: confirmed by agy's E-level glog line.
    relay.request({ jsonrpc: '2.0', id: 30, method: 'session/prompt', params: { sessionId: 's1', prompt: [] } });
    assert.equal(relay.notification(update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Partial answer before 429' } })), null);
    fs.appendFileSync(
      taskLog,
      `E1128 23:01:00.000001 100 errorreport.go:282] agent executor error: generating and executing: transport error (ResourceExhausted, HTTP 429): ${QUOTA_MSG}\n`,
      'utf8',
    );
    assert.deepEqual(relay.notification(warnMsg), { hold: true });
    const confirmed = relay.response({ jsonrpc: '2.0', id: 30, result: { stopReason: 'end_turn' } });
    assert.equal(confirmed.error?.message, QUOTA_MSG);
    assert.deepEqual(confirmed.error?.data?._meta?.cindy, { kind: 'usage-limit', resetsAt: EXPECTED_RESET_MS });

    // 2. Quoted warning right after tool_call_update (zero prose before quote), while agy actively logged I-lines and no E-line.
    relay.request({ jsonrpc: '2.0', id: 31, method: 'session/prompt', params: { sessionId: 's1', prompt: [] } });
    assert.equal(relay.notification(update({ sessionUpdate: 'tool_call_update', toolCallId: 'tc2', status: 'completed' })), null);
    fs.appendFileSync(taskLog, 'I1128 23:02:00.000001 100 executor.go:42] turn finished normally\n', 'utf8');
    assert.deepEqual(relay.notification(warnMsg), { hold: true });
    const flushed = [];
    const ok = { jsonrpc: '2.0', id: 31, result: { stopReason: 'end_turn' } };
    assert.equal(relay.response(ok, (m) => flushed.push(m)), ok);
    assert.deepEqual(flushed, [warnMsg]);

    // 3. Large prompt log (>256 KiB delta): tail still confirms the terminal error.
    relay.request({ jsonrpc: '2.0', id: 32, method: 'session/prompt', params: { sessionId: 's1', prompt: [] } });
    const filler = 'I1128 23:03:00.000001 100 verbose.go:1] ' + 'x'.repeat(1000) + '\n';
    fs.appendFileSync(
      taskLog,
      filler.repeat(300)
        + `E1128 23:03:05.000001 100 errorreport.go:282] agent executor error: transport error (ResourceExhausted, HTTP 429): ${QUOTA_MSG}\n`,
      'utf8',
    );
    assert.deepEqual(relay.notification(warnMsg), { hold: true });
    const tailConfirmed = relay.response({ jsonrpc: '2.0', id: 32, result: { stopReason: 'end_turn' } });
    assert.equal(tailConfirmed.error?.data?._meta?.cindy?.kind, 'usage-limit');
  });

  test('accountErrorRelay converts log-confirmed unclassified executor warnings into -32603 RPC errors without false positives', (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-official-unclassified-err-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const taskLog = path.join(dir, 'session.log');
    fs.writeFileSync(taskLog, 'I1201 21:00:00.000001 100 server_oauth.go:1] OAuth: authenticated successfully\n', 'utf8');

    const update = (u) => ({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: u } });
    const notFoundChunk = update({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: `\n⚠ ${NOT_FOUND_MSG}\n` },
    });

    // Without a task log, unclassified warnings are never held or converted.
    const noLogRelay = accountErrorRelay(() => NOW);
    noLogRelay.request({ jsonrpc: '2.0', id: 40, method: 'session/prompt', params: { sessionId: 's1', prompt: [] } });
    assert.equal(noLogRelay.notification(notFoundChunk), null);
    const noLogResult = { jsonrpc: '2.0', id: 40, result: { stopReason: 'end_turn' } };
    assert.equal(noLogRelay.response(noLogResult), noLogResult);

    const relay = accountErrorRelay(() => NOW, { taskLog });

    // 1. Confirmed HTTP 404 executor failure after prose and tool calls -> plain -32603 RPC error (no _meta.cindy).
    relay.request({ jsonrpc: '2.0', id: 41, method: 'session/prompt', params: { sessionId: 's1', prompt: [] } });
    assert.equal(relay.notification(update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Checking logs.' } })), null);
    assert.equal(relay.notification(update({ sessionUpdate: 'tool_call', toolCallId: 'tc-404', title: 'Read', status: 'in_progress' })), null);
    assert.equal(relay.notification(update({ sessionUpdate: 'tool_call_update', toolCallId: 'tc-404', status: 'completed' })), null);
    fs.appendFileSync(
      taskLog,
      `E1201 21:22:25.012116 7445 errorreport.go:282] agent executor error: generating and executing: transport error (NotFound, HTTP 404): Requested entity was not found.: ${NOT_FOUND_MSG}\r\n`,
      'utf8',
    );
    assert.deepEqual(relay.notification(notFoundChunk), { hold: true });
    assert.equal(relay.notification(update({ sessionUpdate: 'usage_update', used: 200, size: 100000 })), null);
    const converted404 = relay.response({ jsonrpc: '2.0', id: 41, result: { stopReason: 'end_turn' } });
    assert.equal(converted404.result, undefined);
    assert.deepEqual(converted404.error, { code: -32603, message: NOT_FOUND_MSG });

    // 2. Previous prompt's logged 404 does NOT leak into a subsequent prompt that merely quotes the warning.
    relay.request({ jsonrpc: '2.0', id: 42, method: 'session/prompt', params: { sessionId: 's1', prompt: [] } });
    fs.appendFileSync(taskLog, 'I1201 21:23:00.000001 7445 executor.go:42] step done\n', 'utf8');
    assert.deepEqual(relay.notification(notFoundChunk), { hold: true });
    const flushedQuote = [];
    const quoteOk = { jsonrpc: '2.0', id: 42, result: { stopReason: 'end_turn' } };
    assert.equal(relay.response(quoteOk, (m) => flushedQuote.push(m)), quoteOk);
    assert.deepEqual(flushedQuote, [notFoundChunk]);

    // 3. Confirmed failed-to-construct-executor error -> plain -32603 RPC error.
    const constructMsg = 'plan model not specified; you must specify a valid model';
    const constructChunk = update({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: `\n⚠ ${constructMsg}\n` },
    });
    relay.request({ jsonrpc: '2.0', id: 43, method: 'session/prompt', params: { sessionId: 's1', prompt: [] } });
    fs.appendFileSync(taskLog, `E1201 21:24:00.000001 7445 errorreport.go:282] failed to construct executor: ${constructMsg}\n`, 'utf8');
    assert.deepEqual(relay.notification(constructChunk), { hold: true });
    const convertedConstruct = relay.response({ jsonrpc: '2.0', id: 43, result: { stopReason: 'end_turn' } });
    assert.deepEqual(convertedConstruct.error, { code: -32603, message: constructMsg });

    // 4. Unrelated background E-level logs (watcher, title generation, polling) must NOT confirm unclassified warnings.
    relay.request({ jsonrpc: '2.0', id: 44, method: 'session/prompt', params: { sessionId: 's1', prompt: [] } });
    fs.appendFileSync(
      taskLog,
      [
        'E1201 21:25:00.000001 100 errorreport.go:282] Unable to start git event watcher for workspace file:///tmp/x: unknown extension: worktreeconfig',
        `E1201 21:25:01.000001 100 errorreport.go:282] conversation title generation for abc: transport error (NotFound, HTTP 404): Requested entity was not found.: ${NOT_FOUND_MSG}`,
        'E1201 21:25:02.000001 100 errorreport.go:282] Failed to poll ListExperiments: INTERNAL (code 500): stop',
      ].join('\n') + '\n',
      'utf8',
    );
    assert.deepEqual(relay.notification(notFoundChunk), { hold: true });
    const flushedBg = [];
    const bgOk = { jsonrpc: '2.0', id: 44, result: { stopReason: 'end_turn' } };
    assert.equal(relay.response(bgOk, (m) => flushedBg.push(m)), bgOk);
    assert.deepEqual(flushedBg, [notFoundChunk]);

    // 5. Short coincidental substring of an executor error must NOT confirm.
    const shortChunk = update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '\n⚠ not found.\n' } });
    relay.request({ jsonrpc: '2.0', id: 45, method: 'session/prompt', params: { sessionId: 's1', prompt: [] } });
    fs.appendFileSync(
      taskLog,
      `E1201 21:26:00.000001 7445 errorreport.go:282] agent executor error: generating and executing: transport error (NotFound, HTTP 404): Requested entity was not found.: ${NOT_FOUND_MSG}\n`,
      'utf8',
    );
    assert.deepEqual(relay.notification(shortChunk), { hold: true });
    const flushedShort = [];
    const shortOk = { jsonrpc: '2.0', id: 45, result: { stopReason: 'end_turn' } };
    assert.equal(relay.response(shortOk, (m) => flushedShort.push(m)), shortOk);
    assert.deepEqual(flushedShort, [shortChunk]);

    // 6. `⚠ Verification Required` is never held so Cindy host verification recovery still receives end_turn.
    const verifyChunk = update({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: '\n⚠ Verification Required\n' },
    });
    relay.request({ jsonrpc: '2.0', id: 46, method: 'session/prompt', params: { sessionId: 's1', prompt: [] } });
    fs.appendFileSync(
      taskLog,
      'E1201 21:27:00.000001 7445 errorreport.go:282] agent executor error: generating and executing: Verification Required\n',
      'utf8',
    );
    assert.equal(relay.notification(verifyChunk), null);
    const verifyOk = { jsonrpc: '2.0', id: 46, result: { stopReason: 'end_turn' } };
    assert.equal(relay.response(verifyOk), verifyOk);

    // 7. Explicit RPC error with an unconfirmed held unclassified warning flushes prose without crashing.
    const noteChunk = update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '\n⚠ Backup before running.\n' } });
    relay.request({ jsonrpc: '2.0', id: 47, method: 'session/prompt', params: { sessionId: 's1', prompt: [] } });
    fs.appendFileSync(taskLog, 'I1201 21:28:00.000001 7445 executor.go:10] ordinary step\n', 'utf8');
    assert.deepEqual(relay.notification(noteChunk), { hold: true });
    const flushedRpc = [];
    const rpcErr = { jsonrpc: '2.0', id: 47, error: { code: -32603, message: 'Tool timed out' } };
    assert.equal(relay.response(rpcErr, (m) => flushedRpc.push(m)), rpcErr);
    assert.deepEqual(flushedRpc, [noteChunk]);

    // 8. Cancelled turn with a logged unclassified warning flushes and preserves cancelled stopReason.
    relay.request({ jsonrpc: '2.0', id: 48, method: 'session/prompt', params: { sessionId: 's1', prompt: [] } });
    fs.appendFileSync(
      taskLog,
      `E1201 21:29:00.000001 7445 errorreport.go:282] agent executor error: generating and executing: ${NOT_FOUND_MSG}\n`,
      'utf8',
    );
    assert.deepEqual(relay.notification(notFoundChunk), { hold: true });
    const flushedCancel = [];
    const cancelled = { jsonrpc: '2.0', id: 48, result: { stopReason: 'cancelled' } };
    assert.equal(relay.response(cancelled, (m) => flushedCancel.push(m)), cancelled);
    assert.deepEqual(flushedCancel, [notFoundChunk]);
  });

  test('local and remote bridges preserve quoted warnings and classify native quota failures', async (t) => {
    const fakeAgy = `'use strict';
const fs = require('node:fs');
const readline = require('node:readline');
if (process.argv.includes('--version')) { console.log('1.5.18'); process.exit(0); }
const logIdx = process.argv.indexOf('--log-file');
const logFile = logIdx !== -1 ? process.argv[logIdx + 1] : null;
const appendLog = (line) => { if (logFile) fs.appendFileSync(logFile, line + '\\n', 'utf8'); };
const rl = readline.createInterface({ input: process.stdin });
const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n');
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.5.18' }, agentCapabilities: {} } });
  } else if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess-1' } });
  } else if (msg.method === 'session/prompt') {
    const scenario = msg.params.prompt[0].text;
    if (scenario === 'quote' || scenario === 'explicit' || scenario === 'midstream-logged') {
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'The CLI displayed this message:' } } } });
    }
    if (scenario === 'multistep-quota' || scenario === 'post-tool-logged-quote' || scenario === 'unclassified-404' || scenario === 'unclassified-quote') {
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess-1', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Checking files...' } } } });
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Inspecting workspace.' } } } });
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess-1', update: { sessionUpdate: 'tool_call', toolCallId: 'tc-1', title: 'search_web', kind: 'search', status: 'in_progress' } } });
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess-1', update: { sessionUpdate: 'tool_call_update', toolCallId: 'tc-1', status: 'completed' } } });
    }
    if (scenario === 'midstream-logged') {
      appendLog('E1128 23:15:55.818089 267 errorreport.go:282] agent executor error: generating and executing: transport error (ResourceExhausted, HTTP 429): ${QUOTA_MSG}');
    }
    if (scenario === 'post-tool-logged-quote' || scenario === 'unclassified-quote') {
      appendLog('I1128 23:16:00.000001 267 executor.go:10] step completed cleanly');
    }
    if (scenario === 'unclassified-404') {
      appendLog('E1201 21:22:25.012116 7445 errorreport.go:282] agent executor error: generating and executing: transport error (NotFound, HTTP 404): Requested entity was not found.: ${NOT_FOUND_MSG}');
    }
    if (scenario === 'verification-required') {
      appendLog('E1201 21:22:30.000001 7445 errorreport.go:282] agent executor error: generating and executing: Verification Required');
    }
    const warningText = scenario === 'unclassified-404' || scenario === 'unclassified-quote'
      ? '\\n⚠ ${NOT_FOUND_MSG}\\n'
      : scenario === 'verification-required'
        ? '\\n⚠ Verification Required\\n'
        : '\\n⚠ ${QUOTA_MSG}\\n';
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: warningText } } } });
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess-1', update: { sessionUpdate: 'usage_update', used: 200, size: 100000 } } });
    if (scenario === 'explicit') {
      send({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: 'Quota exhausted', data: { reason: 'QUOTA_EXHAUSTED' } } });
    } else {
      send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: scenario === 'cancel' ? 'cancelled' : 'end_turn' } });
    }
  }
});
`;
    for (const args of [[], ['--cindy-remote-workspace']]) {
      const env = makeFakeAgyEnv(t, fakeAgy);
      const bridge = startRelay(env, args);
      t.after(() => bridge.child.kill());

      bridge.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } });
      await waitFor(() => bridge.lines.find((m) => m.id === 1), 5_000, 'initialize');
      bridge.send({
        jsonrpc: '2.0',
        id: 2,
        method: 'session/new',
        params: {
          cwd: os.tmpdir(),
          mcpServers: args.length ? [{ name: 'cindy_exec', type: 'http', url: 'http://127.0.0.1:9/mcp' }] : [],
        },
      });
      await waitFor(() => bridge.lines.find((m) => m.id === 2), 5_000, 'session/new');
      const quotaWarning = `\n⚠ ${QUOTA_MSG}\n`;
      let id = 2;
      async function prompt(text) {
        const offset = bridge.lines.length;
        const requestId = ++id;
        bridge.send({ jsonrpc: '2.0', id: requestId, method: 'session/prompt', params: {
          sessionId: 'sess-1', prompt: [{ type: 'text', text }],
        } });
        const response = await waitFor(() => bridge.lines.find(m => m.id === requestId), 5_000, 'prompt response');
        const slice = bridge.lines.slice(offset, bridge.lines.indexOf(response) + 1);
        return { response, text: slice.filter(m => m.params?.update?.sessionUpdate === 'agent_message_chunk')
          .map(m => m.params.update.content.text) };
      }

      // #411: the final chunk of an ordinary answer may reproduce the exact CLI warning.
      const quoted = await prompt('quote');
      assert.deepEqual(quoted.text, ['The CLI displayed this message:', quotaWarning]);
      assert.deepEqual(quoted.response.result, { stopReason: 'end_turn' });

      const quota = await prompt('quota');
      assert.deepEqual(quota.text, []);
      assert.equal(quota.response.error?.message, QUOTA_MSG);
      assert.equal(quota.response.error?.data?._meta?.cindy?.kind, 'usage-limit');
      assert.equal(typeof quota.response.error?.data?._meta?.cindy?.resetsAt, 'number');

      // Multi-step turn hitting quota after thought + intermediate text + tool call.
      const multistep = await prompt('multistep-quota');
      assert.deepEqual(multistep.text, ['Inspecting workspace.']);
      assert.equal(multistep.response.error?.message, QUOTA_MSG);
      assert.equal(multistep.response.error?.data?._meta?.cindy?.kind, 'usage-limit');
      assert.equal(typeof multistep.response.error?.data?._meta?.cindy?.resetsAt, 'number');

      const failed = await prompt('explicit');
      assert.equal(failed.response.error?.data?._meta?.cindy?.kind, 'usage-limit');
      assert.deepEqual(failed.text, quoted.text);

      const cancelled = await prompt('cancel');
      assert.deepEqual(cancelled.text, [quotaWarning]);
      assert.deepEqual(cancelled.response.result, { stopReason: 'cancelled' });

      // Same-step prose followed by a real logged quota error (activates session.log).
      const midstream = await prompt('midstream-logged');
      assert.deepEqual(midstream.text, ['The CLI displayed this message:']);
      assert.equal(midstream.response.error?.message, QUOTA_MSG);
      assert.equal(midstream.response.error?.data?._meta?.cindy?.kind, 'usage-limit');

      // With session.log active and no error logged for this prompt, a quoted warning right
      // after a tool call stays ordinary text instead of triggering a false failover.
      const loggedQuote = await prompt('post-tool-logged-quote');
      assert.deepEqual(loggedQuote.text, ['Inspecting workspace.', quotaWarning]);
      assert.deepEqual(loggedQuote.response.result, { stopReason: 'end_turn' });

      // Log-confirmed unclassified executor failure (e.g. upstream HTTP 404) becomes a plain -32603 RPC error.
      const notFoundWarning = `\n⚠ ${NOT_FOUND_MSG}\n`;
      const unclassified404 = await prompt('unclassified-404');
      assert.deepEqual(unclassified404.text, ['Inspecting workspace.']);
      assert.deepEqual(unclassified404.response.error, { code: -32603, message: NOT_FOUND_MSG });

      // Quoted unclassified warning without a matching executor error in this prompt stays ordinary text.
      const unclassifiedQuote = await prompt('unclassified-quote');
      assert.deepEqual(unclassifiedQuote.text, ['Inspecting workspace.', notFoundWarning]);
      assert.deepEqual(unclassifiedQuote.response.result, { stopReason: 'end_turn' });

      // `⚠ Verification Required` always passes through on end_turn for host verification recovery.
      const verificationRequired = await prompt('verification-required');
      assert.deepEqual(verificationRequired.text, ['\n⚠ Verification Required\n']);
      assert.deepEqual(verificationRequired.response.result, { stopReason: 'end_turn' });

      bridge.child.stdin.end();
      await bridge.closed;
    }
  });

  test('locally rejected duplicate session/prompt does not leak into accountErrorRelay in local or remote bridges', async (t) => {
    const fakeAgy = `'use strict';
const readline = require('node:readline');
if (process.argv.includes('--version')) { console.log('1.5.18'); process.exit(0); }
const rl = readline.createInterface({ input: process.stdin });
const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n');
let heldPromptId = null;
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.5.18' }, agentCapabilities: {} } });
  } else if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess-1' } });
  } else if (msg.method === 'session/prompt') {
    const scenario = msg.params.prompt[0].text;
    if (scenario === 'hold') {
      heldPromptId = msg.id;
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '\\n⚠ ${QUOTA_MSG}\\n' } } } });
      setTimeout(() => send({ jsonrpc: '2.0', id: heldPromptId, result: { stopReason: 'end_turn' } }), 120);
    } else if (scenario === 'quota-after') {
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '\\n⚠ ${QUOTA_MSG}\\n' } } } });
      send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
    }
  }
});
`;
    for (const args of [[], ['--cindy-remote-workspace']]) {
      const env = makeFakeAgyEnv(t, fakeAgy);
      const bridge = startRelay(env, args);
      t.after(() => bridge.child.kill());

      bridge.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } });
      await waitFor(() => bridge.lines.find((m) => m.id === 1), 5_000, 'initialize');
      bridge.send({
        jsonrpc: '2.0',
        id: 2,
        method: 'session/new',
        params: {
          cwd: os.tmpdir(),
          mcpServers: args.length ? [{ name: 'cindy_exec', type: 'http', url: 'http://127.0.0.1:9/mcp' }] : [],
        },
      });
      await waitFor(() => bridge.lines.find((m) => m.id === 2), 5_000, 'session/new');

      // Start first prompt, then send a duplicate concurrent session/prompt which must be rejected locally.
      bridge.send({ jsonrpc: '2.0', id: 3, method: 'session/prompt', params: { sessionId: 'sess-1', prompt: [{ type: 'text', text: 'hold' }] } });
      bridge.send({ jsonrpc: '2.0', id: 4, method: 'session/prompt', params: { sessionId: 'sess-1', prompt: [{ type: 'text', text: 'duplicate' }] } });

      const dup = await waitFor(() => bridge.lines.find((m) => m.id === 4), 5_000, 'duplicate rejection');
      assert.equal(dup.error?.code, -32603);

      // The active prompt's standalone quota warning must still classify properly.
      const first = await waitFor(() => bridge.lines.find((m) => m.id === 3), 5_000, 'first prompt response');
      assert.equal(first.error?.data?._meta?.cindy?.kind, 'usage-limit');

      // A subsequent prompt must also still classify standalone quota warnings (no leaked pending entry).
      bridge.send({ jsonrpc: '2.0', id: 5, method: 'session/prompt', params: { sessionId: 'sess-1', prompt: [{ type: 'text', text: 'quota-after' }] } });
      const second = await waitFor(() => bridge.lines.find((m) => m.id === 5), 5_000, 'second prompt response');
      assert.equal(second.error?.data?._meta?.cindy?.kind, 'usage-limit');
      assert.equal(typeof second.error?.data?._meta?.cindy?.resetsAt, 'number');

      bridge.child.stdin.end();
      await bridge.closed;
    }
  });

  for (const [mode, args] of [['local', []], ['remote', ['--cindy-remote-workspace']]]) {
    test(`the ${mode} bridge recognizes a quota warning after steering without a task log`, async (t) => {
      const env = makeFakeAgyEnv(t, `'use strict';
const readline = require('node:readline');
if (process.argv.includes('--version')) { console.log('1.5.18'); process.exit(0); }
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
const finish = (id) => send({ id, result: { stopReason: 'end_turn' } });
const output = (text) => send({
  method: 'session/update',
  params: { sessionId: 'sess-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } },
});
const warn = () => output('\\n⚠ ${QUOTA_MSG}\\n');
let currentId;
let firstSteerId;
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line);
  if (message.method === 'initialize') {
    send({ id: message.id, result: { protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.5.18' }, agentCapabilities: {} } });
  } else if (message.method === 'session/new') {
    send({ id: message.id, result: { sessionId: 'sess-1' } });
  } else if (message.method === 'session/prompt') {
    const text = message.params.prompt[0].text;
    if (text === 'start') {
      currentId = message.id;
      output('Initial prose.');
    } else if (text === 'hold handoff') {
      firstSteerId = message.id;
      output('Prose before queued steering.');
    } else if (text === 'hit quota') {
      finish(currentId);
      warn();
      finish(message.id);
    }
  } else if (message.method === 'test/releaseHandoff') {
    output('Prose while steering is queued.');
    const previousId = currentId;
    currentId = firstSteerId;
    finish(previousId);
  } else if (message.method === 'test/finishWithQuote') {
    warn();
    finish(currentId);
  }
});
`);
      const bridge = startRelay(env, args);
      t.after(() => bridge.child.kill());
      const reply = (id) => waitFor(() => bridge.lines.find((m) => m.id === id), 5_000, `reply ${id}`);
      const output = (text, from) => waitFor(() => bridge.lines.slice(from)
        .some((m) => m.params?.update?.content?.text === text), 5_000, text);
      const send = (id, method, params) => bridge.send({ jsonrpc: '2.0', id, method, params });
      const prompt = (id, method, text) => send(id, method, {
        sessionId: 'sess-1', prompt: [{ type: 'text', text }],
      });
      const begin = async (id) => {
        const offset = bridge.lines.length;
        prompt(id, 'session/prompt', 'start');
        await output('Initial prose.', offset);
        return offset;
      };
      const quotaWarning = `\n⚠ ${QUOTA_MSG}\n`;
      const assertClassified = async (id, offset) => {
        assert.equal((await reply(id)).error?.data?._meta?.cindy?.kind, 'usage-limit');
        assert.equal(bridge.lines.slice(offset).some((m) => m.params?.update?.content?.text === quotaWarning), false);
      };

      send(1, 'initialize', { protocolVersion: 1 });
      await reply(1);
      send(2, 'session/new', {
        cwd: os.tmpdir(),
        mcpServers: args.length ? [{ name: 'cindy_exec', type: 'http', url: 'http://127.0.0.1:9/mcp' }] : [],
      });
      assert.equal((await reply(2)).result?.sessionId, 'sess-1');

      const rejected = await begin(3);
      send(4, '_session/steering', { sessionId: 'sess-1', prompt: [] });
      assert.equal((await reply(4)).error?.code, -32603);
      send(undefined, 'test/finishWithQuote');
      assert.equal((await reply(3)).result?.stopReason, 'end_turn');
      await output(quotaWarning, rejected);

      const immediate = await begin(5);
      prompt(6, '_session/steering', 'hit quota');
      assert.equal((await reply(6)).result?.outcome, 'injected');
      await assertClassified(5, immediate);

      const queued = await begin(7);
      prompt(8, '_session/steering', 'hold handoff');
      await output('Prose before queued steering.', queued);
      prompt(9, '_session/steering', 'hit quota');
      send(undefined, 'test/releaseHandoff');
      assert.equal((await reply(8)).result?.outcome, 'injected');
      assert.equal((await reply(9)).result?.outcome, 'injected');
      await assertClassified(7, queued);
      await output('Prose while steering is queued.', queued);

      bridge.child.stdin.end();
      await bridge.closed;
    });
  }
});
