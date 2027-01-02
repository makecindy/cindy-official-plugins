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
const { accountErrorRelay, classifyAccountErrorResponse, isSignInRequired } = require(path.join(root, 'agy-account-errors.js'));

const NOW = Date.parse('2026-11-27T01:00:00.000Z');
const QUOTA_MSG = 'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h13m2s.';
const THIRD_PARTY_QUOTA_MSG = 'Third-party quota reached. Please switch to Gemini models or upgrade your subscription to increase your limits. Resets in 4h7m52s.';
const NETWORK_MSG = 'There was a network issue connecting to the server, please try again.';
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

  test('only a terminal network warning paired with this prompt’s executor EOF fails the turn', (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-eof-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const taskLog = path.join(dir, 'session.log');
    const relay = accountErrorRelay(() => NOW, { taskLog });
    const text = NETWORK_MSG;
    const post = 'Post "https://example.test/streamGenerateContent": EOF';
    const eof = `E1231 12:00:00.000001 100 errorreport.go:282] agent executor error: generating and executing: ${post}\n`;
    const chunk = (value) => ({
      jsonrpc: '2.0', method: 'session/update',
      params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: value } } },
    });
    const warning = chunk(`\n⚠ ${text}\n`);
    const start = (id) => relay.request({ jsonrpc: '2.0', id, method: 'session/prompt', params: { sessionId: 's1', prompt: [] } });
    const end = (id, stopReason = 'end_turn') => ({ jsonrpc: '2.0', id, result: { stopReason } });

    fs.writeFileSync(taskLog, eof);
    start(1);
    relay.notification(chunk('The CLI displayed this message:'));
    assert.deepEqual(relay.notification(warning), { hold: true });
    const flushed = [];
    assert.deepEqual(relay.response(end(1), (msg) => flushed.push(msg)), end(1));
    assert.deepEqual(flushed, [warning]);

    start(2);
    fs.appendFileSync(taskLog, `E1231 12:01:00.000001 100 catalog.go:10] fetching available models: ${post}\n`);
    relay.notification(warning);
    assert.deepEqual(relay.response(end(2)), end(2));

    start(3);
    fs.appendFileSync(taskLog, eof);
    relay.notification(warning);
    assert.deepEqual(relay.notification(chunk('Retry succeeded.')), { hold: false, flush: [warning] });
    assert.deepEqual(relay.response(end(3)), end(3));

    start(4);
    fs.appendFileSync(taskLog, eof);
    relay.notification(warning);
    assert.deepEqual(relay.response(end(4, 'cancelled')), end(4, 'cancelled'));

    start(5);
    relay.notification(chunk('Inspecting workspace.'));
    fs.appendFileSync(taskLog, `W1231 11:59:59.000001 100 retry.go:1] retrying: ${post}\n${eof}`);
    assert.deepEqual(relay.notification(warning), { hold: true });
    assert.deepEqual(relay.response(end(5)), {
      jsonrpc: '2.0', id: 5,
      error: { code: -32603, message: text, data: { _meta: { cindy: { kind: 'network-error' } } } },
    });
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
    if (scenario === 'network-eof') {
      appendLog('E1231 12:00:00.000001 100 errorreport.go:282] agent executor error: generating and executing: Post "https://example.test/streamGenerateContent": EOF');
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '\\n⚠ ${NETWORK_MSG}\\n' } } } });
      send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
      return;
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

      const network = await prompt('network-eof');
      assert.deepEqual(network.text, []);
      assert.deepEqual(network.response.error, {
        code: -32603, message: NETWORK_MSG, data: { _meta: { cindy: { kind: 'network-error' } } },
      });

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
      assert.equal((await reply(8)).result?.outcome, 'injected');
      await output('Prose before queued steering.', queued);
      prompt(9, '_session/steering', 'hit quota');
      assert.equal((await reply(9)).result?.outcome, 'queued');
      send(undefined, 'test/releaseHandoff');
      await assertClassified(7, queued);
      await output('Prose while steering is queued.', queued);

      bridge.child.stdin.end();
      await bridge.closed;
    });
  }

  test('accountErrorRelay turns model-catalog connectivity failures into network-error on session open and prompt', (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-official-proxy-err-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const taskLog = path.join(dir, 'session.log');
    const proxyLogLine = 'W1204 00:48:31.903530 220 cache.go:269] Cache(availableModels): Singleflight refresh failed: failed to get load code assist response: Post "https://example.test/v1internal:loadCodeAssist": proxyconnect tcp: dial tcp 127.0.0.1:54620: connect: connection refused\n';
    fs.writeFileSync(taskLog, proxyLogLine, 'utf8');

    const relay = accountErrorRelay(() => NOW, { taskLog });

    // 1. session/new without model catalog + proxy failure in taskLog -> structured network-error with ECONNREFUSED.
    relay.request({ jsonrpc: '2.0', id: 60, method: 'session/new', params: { cwd: dir, mcpServers: [] } });
    const newRes = relay.response({
      jsonrpc: '2.0',
      id: 60,
      result: {
        sessionId: 's-empty',
        configOptions: [{ id: 'mode', category: 'mode', type: 'select', currentValue: 'default', options: [{ value: 'default', name: 'Default' }] }],
      },
    });
    assert.equal(newRes.result, undefined);
    assert.equal(newRes.error?.code, -32603);
    assert.match(newRes.error?.message, /upstream unreachable via outbound proxy 127\.0\.0\.1:54620 \(connect ECONNREFUSED 127\.0\.0\.1:54620\)/);
    assert.deepEqual(newRes.error?.data?._meta?.cindy, { kind: 'network-error', proxy: '127.0.0.1:54620' });

    // 2. session/resume omitting configOptions passes through cleanly (older Cindy Hosts wrap resume errors
    //    into AcpResumeUnavailableError), and the subsequent session/prompt error rewrites to network-error.
    relay.request({ jsonrpc: '2.0', id: 61, method: 'session/resume', params: { sessionId: 's-old', cwd: dir, mcpServers: [] } });
    const resumeOk = { jsonrpc: '2.0', id: 61, result: { sessionId: 's-old' } };
    assert.equal(relay.response(resumeOk), resumeOk);

    // 3. Explicit RPC prompt errors (`plan model not specified` and `unknown model key ... model not found`) rewrite when catalog fetch failed.
    for (const [id, rawMsg] of [
      [62, 'failed to construct executor: plan model not specified; you must specify a valid model'],
      [63, 'failed to construct executor: unknown model key MODEL_PLACEHOLDER_M532: model not found'],
    ]) {
      relay.request({ jsonrpc: '2.0', id, method: 'session/prompt', params: { sessionId: 's-old', prompt: [] } });
      const promptErr = relay.response({ jsonrpc: '2.0', id, error: { code: -32603, message: rawMsg } });
      assert.match(promptErr.error?.message, /ECONNREFUSED 127\.0\.0\.1:54620/);
      assert.deepEqual(promptErr.error?.data?._meta?.cindy, { kind: 'network-error', proxy: '127.0.0.1:54620' });
    }

    // 3b. Pre-existing _meta.cindy or non-object error.data must never be clobbered by rewriteModelCatalogFailure.
    relay.request({ jsonrpc: '2.0', id: 631, method: 'session/prompt', params: { sessionId: 's-old', prompt: [] } });
    const preClassified = {
      jsonrpc: '2.0',
      id: 631,
      error: { code: -32603, message: 'failed to construct executor: plan model not specified', data: { _meta: { cindy: { kind: 'overloaded' } } } },
    };
    assert.equal(relay.response(preClassified), preClassified);
    relay.request({ jsonrpc: '2.0', id: 632, method: 'session/prompt', params: { sessionId: 's-old', prompt: [] } });
    const scalarData = {
      jsonrpc: '2.0',
      id: 632,
      error: { code: -32603, message: 'failed to construct executor: plan model not specified', data: 'opaque-string' },
    };
    assert.equal(relay.response(scalarData), scalarData);

    // 4. Held warning chunk `⚠ plan model not specified...` confirmed in taskLog also rewrites to proxy error.
    const update = (u) => ({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's-empty', update: u } });
    relay.request({ jsonrpc: '2.0', id: 64, method: 'session/prompt', params: { sessionId: 's-empty', prompt: [] } });
    fs.appendFileSync(taskLog, 'E1204 00:48:40.000001 220 errorreport.go:282] failed to construct executor: plan model not specified; you must specify a valid model\n', 'utf8');
    assert.deepEqual(
      relay.notification(update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '\n⚠ plan model not specified; you must specify a valid model\n' } })),
      { hold: true },
    );
    const heldRewrite = relay.response({ jsonrpc: '2.0', id: 64, result: { stopReason: 'end_turn' } });
    assert.match(heldRewrite.error?.message, /ECONNREFUSED 127\.0\.0\.1:54620/);
    assert.deepEqual(heldRewrite.error?.data?._meta?.cindy, { kind: 'network-error', proxy: '127.0.0.1:54620' });

    // 5. Once a session opens WITH a valid model catalog, stale startup logs and background poll failures
    //    must not poison later prompts, while a fresh on-demand refresh failure during the prompt still rewrites.
    relay.request({ jsonrpc: '2.0', id: 65, method: 'session/new', params: { cwd: dir, mcpServers: [] } });
    const okOpen = {
      jsonrpc: '2.0',
      id: 65,
      result: {
        sessionId: 's-ok',
        configOptions: [{ id: 'model', category: 'model', type: 'select', currentValue: 'gemini-4-neon', options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }] }],
      },
    };
    assert.equal(relay.response(okOpen), okOpen);
    fs.appendFileSync(
      taskLog,
      'E1204 00:49:10.000001 220 errorreport.go:282] Failed to poll FetchAvailableModels: Post "https://example.test/v1internal:fetchAvailableModels": proxyconnect tcp: dial tcp 127.0.0.1:54620: connect: connection refused\n',
      'utf8',
    );
    relay.request({ jsonrpc: '2.0', id: 66, method: 'session/prompt', params: { sessionId: 's-ok', prompt: [] } });
    const laterErr = { jsonrpc: '2.0', id: 66, error: { code: -32603, message: 'failed to construct executor: unknown model key MODEL_RETIRED: model not found' } };
    assert.equal(relay.response(laterErr), laterErr);

    relay.request({ jsonrpc: '2.0', id: 661, method: 'session/prompt', params: { sessionId: 's-ok', prompt: [] } });
    fs.appendFileSync(
      taskLog,
      'W1204 00:49:20.000001 220 cache.go:269] Cache(availableModels): Singleflight refresh failed: Post "https://example.test/v1internal:loadCodeAssist": proxyconnect tcp: dial tcp 127.0.0.1:54620: connect: connection refused\n',
      'utf8',
    );
    const midSessionRewrite = relay.response({
      jsonrpc: '2.0',
      id: 661,
      error: { code: -32603, message: 'failed to construct executor: plan model not specified; you must specify a valid model' },
    });
    assert.deepEqual(midSessionRewrite.error?.data?._meta?.cindy, { kind: 'network-error', proxy: '127.0.0.1:54620' });

    // 5b. A standalone `⚠` chunk the model quotes stays ordinary text when this prompt's log only has a
    //     background `Failed to poll FetchAvailableModels` network failure: the same classification
    //     must not confirm it, because the turn itself completed normally.
    const okUpdate = (u) => ({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's-ok', update: u } });
    const quotedProxyText = 'Post "https://example.test/v1internal:fetchAvailableModels": proxyconnect tcp: dial tcp 127.0.0.1:54620: connect: connection refused';
    const quotedProxyChunk = okUpdate({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: `\n⚠ ${quotedProxyText}\n` },
    });
    relay.request({ jsonrpc: '2.0', id: 662, method: 'session/prompt', params: { sessionId: 's-ok', prompt: [] } });
    fs.appendFileSync(taskLog, `E1204 00:49:30.000001 220 errorreport.go:282] Failed to poll FetchAvailableModels: ${quotedProxyText}\n`, 'utf8');
    assert.deepEqual(relay.notification(quotedProxyChunk), { hold: true });
    const flushedQuoted = [];
    const quotedOk = { jsonrpc: '2.0', id: 662, result: { stopReason: 'end_turn' } };
    assert.equal(relay.response(quotedOk, (m) => flushedQuoted.push(m)), quotedOk);
    assert.deepEqual(flushedQuoted, [quotedProxyChunk]);

    // 5c. A real executor network failure still converts the same warning into network-error.
    relay.request({ jsonrpc: '2.0', id: 663, method: 'session/prompt', params: { sessionId: 's-ok', prompt: [] } });
    fs.appendFileSync(
      taskLog,
      `E1204 00:49:40.000001 220 errorreport.go:282] agent executor error: generating and executing: transport error: ${quotedProxyText}\n`,
      'utf8',
    );
    assert.deepEqual(relay.notification(quotedProxyChunk), { hold: true });
    const convertedProxy = relay.response({ jsonrpc: '2.0', id: 663, result: { stopReason: 'end_turn' } });
    assert.deepEqual(convertedProxy.error?.data?._meta?.cindy, { kind: 'network-error', proxy: '127.0.0.1:54620' });

    // 6. Auth-only availableModels failure (no network/proxy error) must NOT be misclassified as network-error.
    const authLog = path.join(dir, 'auth-only.log');
    fs.writeFileSync(
      authLog,
      'W1204 00:48:31.649967 68 cache.go:269] Cache(availableModels): Singleflight refresh failed: error getting token source: You are not logged into Antigravity.\n',
      'utf8',
    );
    const authRelay = accountErrorRelay(() => NOW, { taskLog: authLog });
    authRelay.request({ jsonrpc: '2.0', id: 67, method: 'session/new', params: { cwd: dir, mcpServers: [] } });
    const authOpen = { jsonrpc: '2.0', id: 67, result: { sessionId: 's-auth', configOptions: [] } };
    assert.equal(authRelay.response(authOpen), authOpen);

    // 7. Direct (non-proxy) DNS and i/o timeout failures map to network-error without proxy field.
    for (const [suffix, logLine, expectedRe] of [
      [
        'dns',
        'E1204 00:48:31.903638 1 server.go:762] failed to get model config: Post "https://example.test/v1internal:loadCodeAssist": dial tcp: lookup example.test: no such host\n',
        /upstream unreachable \(ENOTFOUND\)/,
      ],
      [
        'timeout',
        'E1204 00:48:32.000001 1 server.go:762] failed to get model config: Post "https://example.test/v1internal:loadCodeAssist": i/o timeout\n',
        /upstream unreachable \(ETIMEDOUT\)/,
      ],
    ]) {
      const logPath = path.join(dir, `${suffix}.log`);
      fs.writeFileSync(logPath, logLine, 'utf8');
      const netRelay = accountErrorRelay(() => NOW, { taskLog: logPath });
      netRelay.request({ jsonrpc: '2.0', id: 68, method: 'session/new', params: { cwd: dir, mcpServers: [] } });
      const netRes = netRelay.response({ jsonrpc: '2.0', id: 68, result: { sessionId: `s-${suffix}`, configOptions: [] } });
      assert.match(netRes.error?.message, expectedRe);
      assert.deepEqual(netRes.error?.data?._meta?.cindy, { kind: 'network-error' });
    }

    // 8. Direct proxyconnect / SOCKS5 RPC errors normalize messages, strip URL credentials, and win over AUTH_TEXT (HTTP 407 / SOCKS5 auth).
    const directProxy = classifyAccountErrorResponse({
      jsonrpc: '2.0',
      id: 69,
      error: { code: -32603, message: 'Post "http://alice:secret@127.0.0.1:54620": proxyconnect tcp: dial tcp 127.0.0.1:54620: connect: connection refused' },
    }, NOW);
    assert.deepEqual(directProxy.error.data._meta.cindy, { kind: 'network-error', proxy: '127.0.0.1:54620' });
    assert.equal(directProxy.error.message, 'upstream unreachable via outbound proxy 127.0.0.1:54620 (connect ECONNREFUSED 127.0.0.1:54620)');
    assert.doesNotMatch(directProxy.error.message, /alice|secret/);

    const proxy407 = { code: -32603, message: 'Post "https://example.test": proxyconnect tcp: Proxy Authentication Required' };
    assert.equal(isSignInRequired(proxy407), false);
    const classified407 = classifyAccountErrorResponse({ jsonrpc: '2.0', id: 70, error: proxy407 }, NOW);
    assert.deepEqual(classified407.error.data._meta.cindy, { kind: 'network-error' });
    assert.equal(classified407.error.message, 'upstream unreachable via outbound proxy (proxy rejected connection (HTTP 407))');
    assert.doesNotMatch(classified407.error.message, /authentication required/i);

    const socksAuth = { code: -32603, message: 'Post "https://example.test": socks connect tcp 127.0.0.1:1080->142.250.80.46:443: authentication required' };
    assert.equal(isSignInRequired(socksAuth), false);
    const classifiedSocksAuth = classifyAccountErrorResponse({ jsonrpc: '2.0', id: 71, error: socksAuth }, NOW);
    assert.deepEqual(classifiedSocksAuth.error.data._meta.cindy, { kind: 'network-error', proxy: '127.0.0.1:1080' });
    assert.equal(classifiedSocksAuth.error.message, 'upstream unreachable via outbound proxy 127.0.0.1:1080 (proxy rejected connection (HTTP 407))');

    const socksIpv6 = classifyAccountErrorResponse({
      jsonrpc: '2.0',
      id: 72,
      error: { code: -32603, message: 'Post "https://example.test": socks connect tcp6 [::1]:1080->[2001:4860::1]:443: dial tcp6 [::1]:1080: connect: connection refused' },
    }, NOW);
    assert.deepEqual(socksIpv6.error.data._meta.cindy, { kind: 'network-error', proxy: '[::1]:1080' });
    assert.equal(socksIpv6.error.message, 'upstream unreachable via outbound proxy [::1]:1080 (connect ECONNREFUSED [::1]:1080)');

    const invalidProxyPort = classifyAccountErrorResponse({
      jsonrpc: '2.0',
      id: 73,
      error: { code: -32603, message: 'proxyconnect tcp: dial tcp [:::]:0: connect: connection refused' },
    }, NOW);
    assert.deepEqual(invalidProxyPort.error.data._meta.cindy, { kind: 'network-error' });
    assert.equal(invalidProxyPort.error.message, 'upstream unreachable via outbound proxy (ECONNREFUSED)');

    // 9. Held direct proxy warning paired with an unclassified RPC error also normalizes error.message and strips credentials.
    const noLogRelay = accountErrorRelay(() => NOW);
    noLogRelay.request({ jsonrpc: '2.0', id: 74, method: 'session/prompt', params: { sessionId: 's-held', prompt: [] } });
    assert.deepEqual(
      noLogRelay.notification({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 's-held',
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: '\n⚠ Post "http://alice:secret@127.0.0.1:54620": proxyconnect tcp: dial tcp 127.0.0.1:54620: connect: connection refused\n' },
          },
        },
      }),
      { hold: true },
    );
    const heldRpcProxy = noLogRelay.response({ jsonrpc: '2.0', id: 74, error: { code: -32603, message: 'upstream step failed' } });
    assert.deepEqual(heldRpcProxy.error.data._meta.cindy, { kind: 'network-error', proxy: '127.0.0.1:54620' });
    assert.equal(heldRpcProxy.error.message, 'upstream unreachable via outbound proxy 127.0.0.1:54620 (connect ECONNREFUSED 127.0.0.1:54620)');
    assert.doesNotMatch(heldRpcProxy.error.message, /alice|secret/);
  });

  test('local and remote bridges fail session/new with network-error when agy fails to load models over a dead proxy', async (t) => {
    const fakeAgy = `'use strict';
const fs = require('node:fs');
const readline = require('node:readline');
if (process.argv.includes('--version')) { console.log('1.5.19'); process.exit(0); }
const logIdx = process.argv.indexOf('--log-file');
const logFile = logIdx !== -1 ? process.argv[logIdx + 1] : null;
const rl = readline.createInterface({ input: process.stdin });
const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n');
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    if (logFile) {
      fs.appendFileSync(
        logFile,
        'W1204 00:48:31.903530 220 cache.go:269] Cache(availableModels): Singleflight refresh failed: Post "https://example.test/v1internal:loadCodeAssist": proxyconnect tcp: dial tcp 127.0.0.1:54620: connect: connection refused\\n',
        'utf8',
      );
    }
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.5.19' }, agentCapabilities: {} } });
  } else if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess-empty', configOptions: [] } });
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
      const openRes = await waitFor(() => bridge.lines.find((m) => m.id === 2), 5_000, 'session/new');
      assert.equal(openRes.result, undefined);
      assert.equal(openRes.error?.code, -32603);
      assert.match(openRes.error?.message, /upstream unreachable via outbound proxy 127\.0\.0\.1:54620 \(connect ECONNREFUSED 127\.0\.0\.1:54620\)/);
      assert.deepEqual(openRes.error?.data?._meta?.cindy, { kind: 'network-error', proxy: '127.0.0.1:54620' });

      bridge.child.stdin.end();
      await bridge.closed;
    }
  });
});
