// Regression tests for #564 (per-account serialization preventing concurrent token writes)
// and #587 (bounded usage concurrency, login --status preflight blocking browser OAuth on EOF,
// and isolated-account backoff).
// Run: node --test .tests/agy-acp/account-queue-preflight.test.mjs

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'cindy-antigravity-acp');
const isWin = process.platform === 'win32';

const { preflightLoginStatus, readUsageReport } = require(path.join(root, 'agy-usage.js'));
const { createVerification } = require(path.join(root, 'agy-verification.js'));

const tokenFileOf = (accountDir) => path.join(accountDir, '.gemini', 'antigravity-cli', 'antigravity-oauth-token');

/**
 * Fake `agy` with per-account overlap detection, global active-usage tracking,
 * non-atomic token refresh simulation, and configurable `login --status` failure modes.
 */
const QUEUE_FAKE_AGY = `'use strict';
const fs = require('node:fs');
const path = require('node:path');

const args = process.argv.slice(2);
const agyVersion = process.env.FAKE_AGY_VERSION || '1.5.27';
if (args.length === 1 && args[0] === '--version') {
  process.stdout.write('agy ' + agyVersion + '\\n');
  process.exit(0);
}

const forceFile = process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE === '1';
const geminiIdx = args.indexOf('--gemini-dir');
const geminiDir = geminiIdx !== -1 ? args[geminiIdx + 1] : null;
const appDataIdx = args.indexOf('--app-data-dir');
const appDataName = appDataIdx !== -1 ? args[appDataIdx + 1] : 'antigravity-cli';
const logIdx = args.indexOf('--log-file');
const logFile = logIdx !== -1 ? args[logIdx + 1] : null;

function accountRoot() {
  if (forceFile) {
    if (geminiDir) return path.dirname(geminiDir);
    return process.env.HOME || process.env.USERPROFILE || '';
  }
  return 'default';
}

function tokenPath() {
  if (forceFile) {
    const gemRoot = geminiDir || path.join(process.env.HOME || process.env.USERPROFILE || '', '.gemini');
    return path.join(gemRoot, appDataName, 'antigravity-oauth-token');
  }
  return process.env.FAKE_DEFAULT_TOKEN_FILE;
}

function readToken() {
  const file = tokenPath();
  if (!file || !fs.existsSync(file)) return null;
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

const acctKey = accountRoot();
const isLoginStatus = args.length === 2 && args[0] === 'login' && args[1] === '--status';
const isPrintUsage = args.at(-1) === '/usage';
const kind = isLoginStatus ? 'login-status' : isPrintUsage ? 'print-usage' : (args[0] === 'login' ? 'login' : 'acp');

// Detect overlapping live agy processes targeting the same account directory.
let lockFile = null;
if (process.env.FAKE_LOCK_DIR) {
  const safeName = Buffer.from(acctKey).toString('hex');
  lockFile = path.join(process.env.FAKE_LOCK_DIR, safeName + '.lock');
  const lockPayload = JSON.stringify({ pid: process.pid, kind, args });
  const isPidAlive = (pid) => {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try { process.kill(pid, 0); return true; } catch (e) { return e && e.code === 'EPERM'; }
  };
  try {
    fs.writeFileSync(lockFile, lockPayload, { flag: 'wx' });
  } catch (err) {
    if (err && err.code === 'EEXIST') {
      const existingRaw = (() => { try { return fs.readFileSync(lockFile, 'utf8'); } catch { return ''; } })();
      const existing = (() => { try { return JSON.parse(existingRaw); } catch { return null; } })();
      if (existing && !isPidAlive(existing.pid)) {
        // Prior process was SIGKILLed and already reaped by OS; replace stale lockfile.
        fs.writeFileSync(lockFile, lockPayload);
      } else {
        if (process.env.FAKE_OVERLAP_LOG) {
          fs.appendFileSync(process.env.FAKE_OVERLAP_LOG, JSON.stringify({ acctKey, kind, existing: existingRaw }) + '\\n');
        }
        // Simulate agy's non-atomic token write leaving a trailing '}' on overlap.
        const tf = tokenPath();
        if (tf && fs.existsSync(tf)) {
          try { fs.appendFileSync(tf, '}'); } catch { /* ignore */ }
        }
        lockFile = null;
      }
    }
  }
}

let usageSlotFile = null;
if ((isLoginStatus || isPrintUsage) && process.env.FAKE_USAGE_ACTIVE_DIR) {
  usageSlotFile = path.join(process.env.FAKE_USAGE_ACTIVE_DIR, String(process.pid) + '-' + Date.now() + '.active');
  fs.writeFileSync(usageSlotFile, kind);
  const currentActive = fs.readdirSync(process.env.FAKE_USAGE_ACTIVE_DIR).filter(f => f.endsWith('.active')).length;
  if (process.env.FAKE_USAGE_PEAK_LOG) {
    fs.appendFileSync(process.env.FAKE_USAGE_PEAK_LOG, JSON.stringify({ pid: process.pid, kind, acctKey, active: currentActive }) + '\\n');
  }
}

let released = false;
function releaseTracking() {
  if (released) return;
  released = true;
  if (lockFile) {
    try { fs.rmSync(lockFile, { force: true }); } catch { /* ignore */ }
  }
  if (usageSlotFile) {
    try { fs.rmSync(usageSlotFile, { force: true }); } catch { /* ignore */ }
  }
}
process.on('exit', releaseTracking);

if (process.env.FAKE_EVENT_LOG) {
  fs.appendFileSync(process.env.FAKE_EVENT_LOG, JSON.stringify({ event: 'start', kind, acctKey, args }) + '\\n');
}

function recordEnd() {
  if (process.env.FAKE_EVENT_LOG) {
    fs.appendFileSync(process.env.FAKE_EVENT_LOG, JSON.stringify({ event: 'end', kind, acctKey }) + '\\n');
  }
  releaseTracking();
}

function delayMs(ms, fn) {
  if (!ms || ms <= 0) return fn();
  setTimeout(fn, ms);
}

function waitGate(gateFile, fn) {
  if (!gateFile || !fs.existsSync(gateFile)) return fn();
  fs.writeFileSync(gateFile + '.entered', JSON.stringify({ pid: process.pid, kind, acctKey }));
  const timer = setInterval(() => {
    if (fs.existsSync(gateFile)) return;
    clearInterval(timer);
    fn();
  }, 15);
}

function refreshTokenOnDisk() {
  if (process.env.FAKE_SIMULATE_REFRESH !== '1') return;
  const tf = tokenPath();
  if (!tf || !fs.existsSync(tf)) return;
  const tok = readToken();
  if (!tok) return;
  const nextSeq = (tok.refresh_seq || 0) + 1;
  tok.refresh_seq = nextSeq;
  tok.pad = 'x'.repeat(nextSeq % 2 === 0 ? 12 : 13);
  fs.writeFileSync(tf, JSON.stringify(tok), { mode: 0o600 });
}

if (isLoginStatus) {
  const holdMs = Number(process.env.FAKE_PREFLIGHT_DELAY_MS || '0');
  const finishPreflight = () => {
    refreshTokenOnDisk();
    if (process.env.FAKE_PREFLIGHT_ERROR_TEXT !== undefined) {
      if (process.env.FAKE_PREFLIGHT_ERROR_TEXT) process.stderr.write(process.env.FAKE_PREFLIGHT_ERROR_TEXT + '\\n');
      recordEnd();
      process.exit(1);
    }
    if (process.env.FAKE_PREFLIGHT_UNSUPPORTED === '1') {
      process.stderr.write('Error: unknown flag: --status\\n');
      recordEnd();
      process.exit(1);
    }
    if (process.env.FAKE_PREFLIGHT_UNSUPPORTED === 'unexpected-login') {
      process.stderr.write('Error: unexpected argument "login".\\n');
      recordEnd();
      process.exit(2);
    }
    if (process.env.FAKE_PREFLIGHT_EOF && fs.existsSync(process.env.FAKE_PREFLIGHT_EOF)) {
      process.stderr.write('Error: could not verify saved credentials: Post "https://oauth2.googleapis.com/token": EOF\\n');
      recordEnd();
      process.exit(1);
    }
    const tok = readToken();
    if (!tok) {
      process.stderr.write("Error: not signed in; run 'agy login' to sign in\\n");
      recordEnd();
      process.exit(1);
    }
    process.stdout.write('Signed in as ' + tok.id_token_email + ' (Google OAuth).\\n');
    recordEnd();
    process.exit(0);
  };
  const gate = process.env.FAKE_PREFLIGHT_GATE;
  waitGate(gate, () => delayMs(holdMs, finishPreflight));
  return;
}

if (isPrintUsage) {
  const holdMs = Number(process.env.FAKE_USAGE_DELAY_MS || '0');
  const finishUsage = () => {
    refreshTokenOnDisk();
    if (process.env.FAKE_PRINT_USAGE_LOG) {
      fs.appendFileSync(process.env.FAKE_PRINT_USAGE_LOG, JSON.stringify({ acctKey, home: process.env.HOME }) + '\\n');
    }
    const tok = readToken();
    if (!tok) {
      process.stderr.write('Authentication required\\n');
      recordEnd();
      process.exit(1);
    }
    if (process.env.FAKE_USAGE_VERIFY && fs.existsSync(process.env.FAKE_USAGE_VERIFY)) {
      process.stdout.write(JSON.stringify({
        conversation_id: '',
        status: 'ERROR',
        response: '',
        error: 'Eligibility check failed: Your current account is not eligible for Antigravity. Verify your account to continue.\\n\\n'
          + fs.readFileSync(process.env.FAKE_USAGE_VERIFY, 'utf8'),
      }));
      recordEnd();
      process.exit(1);
    }
    if (process.env.FAKE_USAGE_FAIL && fs.existsSync(process.env.FAKE_USAGE_FAIL)) {
      recordEnd();
      process.exit(1);
    }
    const rem = typeof tok.fake_remaining === 'number' ? tok.fake_remaining : 0.75;
    process.stdout.write(JSON.stringify({
      status: 'SUCCESS',
      num_turns: 0,
      command: {
        name: 'usage',
        data: {
          groups: [{
            name: 'Gemini Models',
            buckets: [{ window: '5h', remaining_fraction: rem, reset_time: '2030-01-01T00:00:00Z' }],
          }],
        },
      },
    }));
    recordEnd();
    process.exit(0);
  };
  const gate = (process.env.FAKE_USAGE_GATE_ACCT && acctKey !== process.env.FAKE_USAGE_GATE_ACCT)
    ? null
    : process.env.FAKE_USAGE_GATE;
  waitGate(gate, () => delayMs(holdMs, finishUsage));
  return;
}

function saveSignIn() {
  const file = tokenPath();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify({
    id_token_email: 'signedin@example.test',
    tier_display_name: 'Google AI Pro',
    fake_remaining: 0.8,
  }), { mode: 0o600 });
}

if (args.length === 1 && args[0] === 'login') {
  saveSignIn();
  recordEnd();
  process.exit(0);
}

const send = (msg) => process.stdout.write(JSON.stringify(Object.assign({ jsonrpc: '2.0' }, msg)) + '\\n');
let lines = '';
process.stdin.on('data', (chunk) => {
  lines += chunk.toString('utf8');
  let idx;
  while ((idx = lines.indexOf('\\n')) !== -1) {
    const line = lines.slice(0, idx).trim();
    lines = lines.slice(idx + 1);
    if (!line) continue;
    const { id, method } = JSON.parse(line);
    if (method === 'initialize') {
      send({
        id,
        result: {
          protocolVersion: 1,
          agentInfo: { name: 'Antigravity ACP Server', version: agyVersion },
          authMethods: [{ id: 'oauth-personal', name: 'Log in with Google' }],
          agentCapabilities: { sessionCapabilities: { list: {}, resume: {}, close: {} } },
        },
      });
    } else if (method === 'authenticate') {
      waitGate(process.env.FAKE_AUTH_GATE, () => {
        saveSignIn();
        send({ id, result: { _meta: { antigravity: { tier: { name: 'Google AI Pro' } } } } });
      });
    } else if (method === 'session/list' || method === 'session/resume' || method === 'session/new') {
      const gate = (process.env.FAKE_ACP_GATE_ACCT && acctKey !== process.env.FAKE_ACP_GATE_ACCT)
        ? null
        : process.env.FAKE_ACP_GATE;
      const holdMs = Number(process.env.FAKE_ACP_DELAY_MS || '0');
      const finishAcp = () => {
        if (process.env.FAKE_ACP_EOF && fs.existsSync(process.env.FAKE_ACP_EOF)) {
          if (logFile) {
            fs.appendFileSync(logFile, 'E1226 11:00:00.000001 10 server_oauth.go:99] Validation failed: Post "https://oauth2.googleapis.com/token": EOF\\n');
          }
          send({ id, error: { code: -32000, message: 'Authentication required' } });
          return;
        }
        const tok = readToken();
        if (!tok) {
          send({ id, error: { code: -32000, message: 'Authentication required' } });
          return;
        }
        refreshTokenOnDisk();
        if (logFile && tok.id_token_email) {
          fs.appendFileSync(logFile, 'I1127 15:13:05.876413 68 server_oauth.go:226] OAuth: authenticated successfully as ' + tok.id_token_email + '\\n');
        }
        if (method === 'session/list') {
          send({ id, result: { sessions: [] } });
        } else {
          send({
            id,
            result: {
              sessionId: 'sess-queue-1',
              configOptions: [
                { id: 'model', category: 'model', type: 'select', currentValue: 'gemini-4-neon',
                  options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }] },
                { id: 'mode', category: 'mode', type: 'select', currentValue: 'default',
                  options: [{ value: 'default', name: 'Default' }] },
              ],
              _meta: { antigravity: { tier: { name: tok.tier_display_name || 'Google AI Pro' } } },
            },
          });
        }
      };
      waitGate(gate, () => delayMs(holdMs, finishAcp));
    } else if (method === 'session/close') {
      send({ id, result: {} });
    }
  }
});
process.stdin.on('end', () => {
  const closeGate = process.env.FAKE_CLOSE_GATE;
  const closeMatch = process.env.FAKE_CLOSE_GATE_MATCH;
  const isIsolationProbe = acctKey.includes('cindy-agy-iso-');
  const hasBrowserLogin = Boolean(process.env.FAKE_EVENT_LOG && fs.existsSync(process.env.FAKE_EVENT_LOG)
    && fs.readFileSync(process.env.FAKE_EVENT_LOG, 'utf8').includes('"kind":"login"'));
  const closeMatches = !closeMatch
    || (closeMatch === 'pre-login-isolation' && isIsolationProbe && !hasBrowserLogin)
    || (closeMatch === 'post-login-isolation' && isIsolationProbe && hasBrowserLogin);
  if (closeGate && closeMatches) {
    fs.writeFileSync(closeGate + '.entered', JSON.stringify({ kind, acctKey }));
    const gateTimer = setInterval(() => {
      if (fs.existsSync(closeGate)) return;
      clearInterval(gateTimer);
      recordEnd();
      process.exit(0);
    }, 15);
    return;
  }
  const closeDelay = Number(process.env.FAKE_CLOSE_DELAY_MS || '0');
  if (closeDelay > 0) {
    setTimeout(() => {
      recordEnd();
      process.exit(0);
    }, closeDelay);
    return;
  }
  recordEnd();
  process.exit(0);
});
`;

function makeFixture(t, extraEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-agy-queue-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }));
  const binDir = path.join(dir, 'bin');
  const homeDir = path.join(dir, 'home');
  const xdgConfig = path.join(dir, 'config');
  const lockDir = path.join(dir, 'locks');
  const usageActiveDir = path.join(dir, 'usage-active');
  for (const folder of [binDir, homeDir, xdgConfig, lockDir, usageActiveDir]) {
    fs.mkdirSync(folder, { recursive: true });
  }
  const scriptPath = path.join(dir, 'fake-agy.js');
  fs.writeFileSync(scriptPath, QUEUE_FAKE_AGY);
  let agyPath;
  if (isWin) {
    agyPath = path.join(binDir, 'agy.cmd');
    fs.writeFileSync(agyPath, `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`);
  } else {
    agyPath = path.join(binDir, 'agy');
    fs.writeFileSync(agyPath, `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`, { mode: 0o755 });
  }
  const defaultTokenFile = path.join(dir, 'default-token.json');
  const overlapLog = path.join(dir, 'overlaps.log');
  const eventLog = path.join(dir, 'events.log');
  const printUsageLog = path.join(dir, 'print-usage.log');
  const usagePeakLog = path.join(dir, 'usage-peak.log');
  const inheritedEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (k.toLowerCase() !== 'path') inheritedEnv[k] = v;
  }
  const env = {
    ...inheritedEnv,
    PATH: binDir + path.delimiter + (process.env.PATH || ''),
    HOME: homeDir,
    USERPROFILE: homeDir,
    XDG_CONFIG_HOME: xdgConfig,
    APPDATA: xdgConfig,
    FAKE_DEFAULT_TOKEN_FILE: defaultTokenFile,
    FAKE_LOCK_DIR: lockDir,
    FAKE_OVERLAP_LOG: overlapLog,
    FAKE_EVENT_LOG: eventLog,
    FAKE_PRINT_USAGE_LOG: printUsageLog,
    FAKE_USAGE_ACTIVE_DIR: usageActiveDir,
    FAKE_USAGE_PEAK_LOG: usagePeakLog,
    ...extraEnv,
  };
  return { dir, env, agyPath, defaultTokenFile, overlapLog, eventLog, printUsageLog, usagePeakLog };
}

function seedIsolatedAccount(parentDir, name, email, remaining = 0.7) {
  const acct = path.join(parentDir, name);
  const tf = tokenFileOf(acct);
  fs.mkdirSync(path.dirname(tf), { recursive: true });
  fs.writeFileSync(tf, JSON.stringify({ id_token_email: email, tier_display_name: 'Google AI Pro', fake_remaining: remaining }), { mode: 0o600 });
  return acct;
}

function startWorker(env) {
  const child = spawn(process.execPath, [path.join(root, 'worker.js')], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let nextId = 1;
  const pending = new Map();
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
  const rl = readline.createInterface({ input: child.stdout });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    if (msg.id !== undefined && pending.has(msg.id)) {
      const resolve = pending.get(msg.id);
      pending.delete(msg.id);
      resolve(msg);
    }
  });
  return {
    stderr: () => stderr,
    call(method, params = {}, cindy = undefined) {
      const id = nextId++;
      return new Promise((resolve) => {
        pending.set(id, resolve);
        const msg = { jsonrpc: '2.0', id, method, params, ...(cindy ? { cindy } : {}) };
        child.stdin.write(JSON.stringify(msg) + '\n');
      });
    },
    close() {
      return new Promise((resolve) => {
        if (child.exitCode !== null) { resolve(); return; }
        child.once('close', () => resolve());
        child.stdin.end();
      });
    },
  };
}

async function waitFor(predicate, timeoutMs = 8_000, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

describe('per-account serialization (#564) and usage preflight/concurrency/backoff (#587)', () => {
  test('serializes concurrent probes on the same accountDir while allowing different accounts in parallel', async (t) => {
    const fx = makeFixture(t, { FAKE_SIMULATE_REFRESH: '1', FAKE_ACP_DELAY_MS: '60', FAKE_USAGE_DELAY_MS: '60' });
    const acct1 = seedIsolatedAccount(fx.dir, 'acct-1', 'one@example.test', 0.8);
    const acct2 = seedIsolatedAccount(fx.dir, 'acct-2', 'two@example.test', 0.5);
    const gate = path.join(fx.dir, 'acct1-gate');
    fs.writeFileSync(gate, '');

    const worker = startWorker({ ...fx.env, FAKE_ACP_GATE: gate, FAKE_ACP_GATE_ACCT: acct1 });
    t.after(() => worker.close());

    // Start slow accountStatus on acct1; while it is blocked, acct2 must complete independently.
    const pendingAcct1Status = worker.call('accountStatus', { harnessId: 'agy', accountDir: acct1 });
    await waitFor(() => fs.existsSync(gate + '.entered'), 8_000, 'acct1 gate entered');

    const acct2Status = await worker.call('accountStatus', { harnessId: 'agy', accountDir: acct2 });
    assert.equal(acct2Status.result.state, 'signed-in');
    assert.equal(acct2Status.result.identity.email, 'two@example.test');
    // Gate is still present: acct2 finished while acct1 was still blocked.
    assert.equal(fs.existsSync(gate), true);

    fs.rmSync(gate);
    assert.equal((await pendingAcct1Status).result.state, 'signed-in');

    // Now fire repeated overlapping waves of accountStatus, usage, and listModels on acct1.
    for (let round = 0; round < 3; round += 1) {
      const [u, s, m] = await Promise.all([
        worker.call('usage', { harnessId: 'agy', accountDir: acct1 }),
        worker.call('accountStatus', { harnessId: 'agy', accountDir: acct1 }),
        worker.call('listModels', {}),
      ]);
      assert.equal(s.result.state, 'signed-in');
      assert.equal(u.result.windows[0].remainingPercent, 80);
      assert.equal(m.result.supported, true);
      // Token file must remain valid JSON after every round.
      const parsed = JSON.parse(fs.readFileSync(tokenFileOf(acct1), 'utf8'));
      assert.equal(parsed.id_token_email, 'one@example.test');
    }

    assert.equal(fs.existsSync(fx.overlapLog), false, 'same accountDir must never have overlapping agy processes');
  });

  test('accountStatus with pending verificationUrl runs status and verification probe sequentially without overlap', async (t) => {
    const verifyFile = path.join(os.tmpdir(), `cindy-verify-${process.pid}-${Date.now()}`);
    t.after(() => fs.rmSync(verifyFile, { force: true }));
    const page = 'https://accounts.google.com/v3/signin/continue?plt=seq-test&continue='
      + 'https://developers.google.com/gemini-code-assist/auth/auth_success_gemini';
    fs.writeFileSync(verifyFile, page);

    const fx = makeFixture(t, { FAKE_SIMULATE_REFRESH: '1', FAKE_ACP_DELAY_MS: '50', FAKE_USAGE_DELAY_MS: '50', FAKE_USAGE_VERIFY: verifyFile });
    const acct = seedIsolatedAccount(fx.dir, 'acct-verify', 'verify@example.test', 0.6);
    const worker = startWorker(fx.env);
    t.after(() => worker.close());

    assert.equal((await worker.call('usage', { harnessId: 'agy', accountDir: acct })).result, null);
    const waiting = (await worker.call('accountStatus', { harnessId: 'agy', accountDir: acct })).result;
    assert.equal(waiting.state, 'signed-in');
    assert.equal(waiting.verification.url, new URL(page).href);

    fs.rmSync(verifyFile);
    const cleared = (await worker.call('accountStatus', { harnessId: 'agy', accountDir: acct })).result;
    assert.equal(cleared.state, 'signed-in');
    assert.equal(cleared.verification, undefined);
    assert.equal(fs.existsSync(fx.overlapLog), false, 'accountStatus and probeVerification must not overlap');
  });

  test('14 isolated accounts under oauth2 EOF skip --print /usage, bound concurrency to <= 2, emit no MaxListenersExceededWarning, and do not block accountStatus', async (t) => {
    const eofFlag = path.join(os.tmpdir(), `cindy-eof-${process.pid}-${Date.now()}`);
    t.after(() => fs.rmSync(eofFlag, { force: true }));
    fs.writeFileSync(eofFlag, '');

    const fx = makeFixture(t, {
      FAKE_SIMULATE_REFRESH: '1',
      FAKE_PREFLIGHT_EOF: eofFlag,
      FAKE_PREFLIGHT_DELAY_MS: '80',
      FAKE_ACP_DELAY_MS: '20',
    });
    const accounts = [];
    for (let i = 1; i <= 14; i += 1) {
      accounts.push(seedIsolatedAccount(fx.dir, `acct-${String(i).padStart(2, '0')}`, `user${i}@example.test`, 0.5));
    }

    const worker = startWorker(fx.env);
    t.after(() => worker.close());

    // Launch usage() across all 14 isolated accounts concurrently, plus standalone accountStatus on acct-14.
    const usagePromises = accounts.map((accountDir) => worker.call('usage', { harnessId: 'agy', accountDir }));
    const status14 = await worker.call('accountStatus', { harnessId: 'agy', accountDir: accounts[13] });
    assert.equal(status14.result.state, 'signed-in');
    assert.equal(status14.result.identity.email, 'user14@example.test');

    const usageResults = await Promise.all(usagePromises);
    for (const reply of usageResults) assert.equal(reply.result, null);

    // --print /usage must never have been spawned (zero browser OAuth popups).
    assert.equal(fs.existsSync(fx.printUsageLog), false, '--print /usage must not run when login --status sees EOF');
    // Peak concurrent usage probes must stay <= 2.
    const peaks = fs.readFileSync(fx.usagePeakLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l).active);
    assert.ok(peaks.length === 14, `expected 14 preflight runs, got ${peaks.length}`);
    assert.ok(Math.max(...peaks) <= 2, `expected concurrent usage peak <= 2, got ${Math.max(...peaks)}`);
    // No MaxListenersExceededWarning on worker stderr.
    assert.doesNotMatch(worker.stderr(), /MaxListenersExceededWarning/);
    // No same-account overlaps and all 14 token files remain valid JSON.
    assert.equal(fs.existsSync(fx.overlapLog), false);
    for (const acct of accounts) {
      assert.doesNotThrow(() => JSON.parse(fs.readFileSync(tokenFileOf(acct), 'utf8')));
      assert.equal(fs.existsSync(path.join(acct, 'cindy-usage-retry.json')), true, 'isolated usage backoff persisted');
    }

    // Immediate second wave is absorbed by per-account cooldown with zero new spawns.
    const eventsBefore = fs.readFileSync(fx.eventLog, 'utf8').trim().split('\n').length;
    const secondWave = await Promise.all(accounts.map((accountDir) => worker.call('usage', { harnessId: 'agy', accountDir })));
    for (const reply of secondWave) assert.equal(reply.result, null);
    const eventsAfter = fs.readFileSync(fx.eventLog, 'utf8').trim().split('\n').length;
    assert.equal(eventsAfter, eventsBefore, 'cooldown must skip spawning agy for all 14 accounts');
  });

  test('preflightLoginStatus falls back on older CLIs without --status and guards agy-verification against EOF', async (t) => {
    // 1. Older CLI reporting unknown flag or unexpected argument "login" (agy 1.5.26) -> graceful fallback to --print /usage.
    const fxOld = makeFixture(t, { FAKE_PREFLIGHT_UNSUPPORTED: '1' });
    const acctOld = seedIsolatedAccount(fxOld.dir, 'acct-old', 'old@example.test', 0.45);
    const preflightOld = await preflightLoginStatus(fxOld.agyPath, { env: fxOld.env, accountDir: acctOld, accountHome: true }, 5_000);
    assert.deepEqual(preflightOld, { ok: true, unsupported: true });
    const reportOld = await readUsageReport({ env: fxOld.env, accountDir: acctOld });
    assert.equal(reportOld.usage.windows[0].remainingPercent, 45);
    assert.equal(fs.existsSync(fxOld.printUsageLog), true);

    const fxOldLogin = makeFixture(t, { FAKE_PREFLIGHT_UNSUPPORTED: 'unexpected-login' });
    const acctOldLogin = seedIsolatedAccount(fxOldLogin.dir, 'acct-old-login', 'oldlogin@example.test', 0.55);
    const preflightOldLogin = await preflightLoginStatus(fxOldLogin.agyPath, { env: fxOldLogin.env, accountDir: acctOldLogin, accountHome: true }, 5_000);
    assert.deepEqual(preflightOldLogin, { ok: true, unsupported: true });
    const reportOldLogin = await readUsageReport({ env: fxOldLogin.env, accountDir: acctOldLogin });
    assert.equal(reportOldLogin.usage.windows[0].remainingPercent, 55);
    assert.equal(fs.existsSync(fxOldLogin.printUsageLog), true);

    // 2. Signed-out account -> preflight fails closed, never spawns --print /usage.
    const fxOut = makeFixture(t);
    const preflightOut = await preflightLoginStatus(fxOut.agyPath, { env: fxOut.env }, 5_000);
    assert.deepEqual(preflightOut, { ok: false, reason: 'signed-out' });
    const reportOut = await readUsageReport({ env: fxOut.env });
    assert.deepEqual(reportOut, { usage: null });
    assert.equal(fs.existsSync(fxOut.printUsageLog), false);

    // 3. agy-verification.js also skips --print /usage when login --status hits EOF.
    const eofFlag = path.join(fxOut.dir, 'verify-eof');
    fs.writeFileSync(eofFlag, '');
    const acctVer = seedIsolatedAccount(fxOut.dir, 'acct-ver', 'ver@example.test', 0.9);
    const owner = createVerification(fxOut.agyPath, {
      env: { ...fxOut.env, FAKE_PREFLIGHT_EOF: eofFlag },
      accountDir: acctVer,
    });
    t.after(() => owner.dispose());
    fs.writeFileSync(owner.taskLog, 'I1127 15:13:05.876413 68 server_oauth.go:226] OAuth: authenticated successfully as ver@example.test\n');
    const check = await owner.check(owner.sessionAccount());
    assert.deepEqual(check, { status: 'unknown' });
    assert.equal(fs.existsSync(fxOut.printUsageLog), false, 'verification probe must not run --print /usage after EOF preflight');
  });

  test('isolated account status and usage backoff persist across restarts and clear on force: true or setEnv', async (t) => {
    const fx = makeFixture(t);
    const acct = seedIsolatedAccount(fx.dir, 'acct-backoff', 'backoff@example.test', 0.65);
    const acpEof = path.join(fx.dir, 'acp-eof');
    const preflightEof = path.join(fx.dir, 'preflight-eof');
    const clock = path.join(fx.dir, 'clock');
    const preload = path.join(fx.dir, 'clock.cjs');
    fs.writeFileSync(preload, "Date.now = () => Number(require('node:fs').readFileSync(process.env.TEST_CLOCK, 'utf8'));");
    let now = 1_800_000_000_000;
    const advance = (ms) => { now += ms; fs.writeFileSync(clock, String(now)); };
    advance(0);

    const workerEnv = {
      ...fx.env,
      FAKE_ACP_EOF: acpEof,
      FAKE_PREFLIGHT_EOF: preflightEof,
      TEST_CLOCK: clock,
      NODE_OPTIONS: '--require "' + preload.split(path.sep).join('/') + '"',
    };

    // Trigger status failure on isolated account -> persists cindy-status-retry.json.
    fs.writeFileSync(acpEof, '');
    let worker = startWorker(workerEnv);
    assert.equal((await worker.call('accountStatus', { harnessId: 'agy', accountDir: acct })).result, null);
    assert.equal(fs.existsSync(path.join(acct, 'cindy-status-retry.json')), true);
    await worker.close();

    // Restart worker: cooldown still blocks status until force: true recovers it.
    fs.rmSync(acpEof);
    worker = startWorker(workerEnv);
    t.after(() => worker.close());
    const eventsBefore = fs.readFileSync(fx.eventLog, 'utf8').trim().split('\n').length;
    assert.equal((await worker.call('accountStatus', { harnessId: 'agy', accountDir: acct })).result, null);
    assert.equal(fs.readFileSync(fx.eventLog, 'utf8').trim().split('\n').length, eventsBefore, 'saved status backoff skipped agy');

    const forced = (await worker.call('accountStatus', { harnessId: 'agy', accountDir: acct, force: true })).result;
    assert.equal(forced.state, 'signed-in');
    assert.equal(fs.existsSync(path.join(acct, 'cindy-status-retry.json')), false);

    // Trigger usage failure -> persists cindy-usage-retry.json, cleared by setEnv.
    fs.writeFileSync(preflightEof, '');
    assert.equal((await worker.call('usage', { harnessId: 'agy', accountDir: acct })).result, null);
    assert.equal(fs.existsSync(path.join(acct, 'cindy-usage-retry.json')), true);
    fs.rmSync(preflightEof);
    assert.equal((await worker.call('usage', { harnessId: 'agy', accountDir: acct })).result, null, 'usage backoff active');

    assert.equal((await worker.call('setEnv', { text: 'HTTP_PROXY=http://127.0.0.1:7890' })).result.ok, true);
    assert.equal(fs.existsSync(path.join(acct, 'cindy-usage-retry.json')), false, 'setEnv cleared isolated usage backoff');
    assert.equal((await worker.call('usage', { harnessId: 'agy', accountDir: acct })).result.windows[0].remainingPercent, 65);
  });

  test('accountLogin aborts an in-flight usage probe on the same accountDir and waits for exit before running', async (t) => {
    const fx = makeFixture(t);
    const acct = seedIsolatedAccount(fx.dir, 'acct-preempt', 'preempt@example.test', 0.7);
    const usageGate = path.join(fx.dir, 'usage-gate');
    fs.writeFileSync(usageGate, '');
    const worker = startWorker({ ...fx.env, FAKE_USAGE_GATE: usageGate, FAKE_USAGE_GATE_ACCT: acct });
    t.after(() => worker.close());

    const staleUsage = worker.call('usage', { harnessId: 'agy', accountDir: acct });
    await waitFor(() => fs.existsSync(usageGate + '.entered'), 8_000, 'usage gate entered');

    // Start login while usage is still blocked on usageGate; login must preempt usage without waiting for gate removal.
    const loginResult = await worker.call('accountLogin', { harnessId: 'agy', accountDir: acct, methodId: 'oauth-personal' });
    assert.deepEqual(loginResult.result, { ok: true });
    assert.equal((await staleUsage).result, null);
    assert.equal(fs.existsSync(fx.overlapLog), false, 'login must not overlap with aborted usage probe');
    assert.equal(fs.existsSync(path.join(acct, 'cindy-usage-retry.json')), false, 'aborted usage must not record cooldown');

    fs.rmSync(usageGate, { force: true });
    assert.equal((await worker.call('usage', { harnessId: 'agy', accountDir: acct })).result.windows[0].remainingPercent, 80);
  });

  test('accountLogin holds the account lock until its ACP child exits', async (t) => {
    const fx = makeFixture(t, { FAKE_CLOSE_DELAY_MS: '250' });
    const worker = startWorker(fx.env);
    t.after(() => worker.close());

    assert.deepEqual((await worker.call('accountLogin', { harnessId: 'agy', methodId: 'oauth-personal' })).result, { ok: true });
    const status = (await worker.call('accountStatus', { harnessId: 'agy' })).result;
    assert.equal(fs.existsSync(fx.overlapLog), false, 'accountStatus must not start before the login ACP child exits');
    assert.equal(status.state, 'signed-in');
  });

  test('accountLogin waits for the ACP child to exit before starting browser login', async (t) => {
    const fx = makeFixture(t, { FAKE_AGY_VERSION: '1.6.4', FAKE_CLOSE_DELAY_MS: '250' });
    const acct = path.join(fx.dir, 'acct-browser-login');
    fs.mkdirSync(acct, { recursive: true });
    const worker = startWorker(fx.env);
    t.after(() => worker.close());

    assert.deepEqual((await worker.call('accountLogin', { harnessId: 'agy', accountDir: acct, methodId: 'oauth-personal' })).result, { ok: true });
    assert.equal(fs.existsSync(fx.overlapLog), false, 'browser login must not overlap with the ACP child being closed');
  });

  test('accepted cancellation prevents every later login stage across close boundaries', async (t) => {
    const scenarios = [
      { name: 'before agy 1.6 browser login', version: '1.6.4', expectedKinds: ['acp'] },
      { name: 'during the existing-account isolation preflight close', version: '1.6.4', account: 'existing', closeMatch: 'pre-login-isolation', expectedKinds: ['acp'] },
      { name: 'during agy 1.5 post-auth close', version: '1.5.27', account: 'fresh', expectedKinds: ['acp'] },
      { name: 'during post-login isolation-probe close', version: '1.6.4', account: 'fresh', closeMatch: 'post-login-isolation', expectedKinds: ['acp', 'login', 'acp'] },
      { name: 'during final cleanup close', version: '1.5.27', expectedKinds: ['acp'] },
    ];

    for (const scenario of scenarios) {
      await t.test(scenario.name, async (subtest) => {
        const fx = makeFixture(subtest, {
          FAKE_AGY_VERSION: scenario.version,
          ...(scenario.closeMatch ? { FAKE_CLOSE_GATE_MATCH: scenario.closeMatch } : {}),
        });
        const closeGate = path.join(fx.dir, 'close-gate');
        fs.writeFileSync(closeGate, 'hold');
        fx.env.FAKE_CLOSE_GATE = closeGate;
        const accountDir = scenario.account
          ? path.join(fx.dir, 'acct-cancel-close')
          : undefined;
        if (scenario.account === 'existing') {
          seedIsolatedAccount(fx.dir, path.basename(accountDir), 'existing-cancel@example.test');
        } else if (accountDir) {
          fs.mkdirSync(accountDir, { recursive: true });
        }
        const worker = startWorker(fx.env);
        subtest.after(() => worker.close());
        const params = { harnessId: 'agy', ...(accountDir ? { accountDir } : {}), methodId: 'oauth-personal' };
        const pendingLogin = worker.call('accountLogin', params);
        await waitFor(() => fs.existsSync(closeGate + '.entered'), 8_000, 'login close gate entered');

        const cancel = worker.call('accountLoginCancel', { harnessId: 'agy', accountDir });
        assert.deepEqual((await cancel).result, { ok: true });

        fs.rmSync(closeGate, { force: true });
        assert.deepEqual((await pendingLogin).result, { ok: false, error: 'cancelled' });
        const events = fs.readFileSync(fx.eventLog, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
        assert.deepEqual(events.filter((event) => event.event === 'start').map((event) => event.kind), scenario.expectedKinds);
      });
    }
  });

  test('setEnv after worker restart clears stale on-disk isolated retry files for untouched accounts', async (t) => {
    const fx = makeFixture(t);
    const acct = seedIsolatedAccount(fx.dir, 'acct-restart-env', 'envreset@example.test', 0.72);
    const acpEof = path.join(fx.dir, 'acp-eof');
    const preflightEof = path.join(fx.dir, 'preflight-eof');
    const clock = path.join(fx.dir, 'clock');
    const preload = path.join(fx.dir, 'clock.cjs');
    fs.writeFileSync(preload, "Date.now = () => Number(require('node:fs').readFileSync(process.env.TEST_CLOCK, 'utf8'));");
    let now = 1_800_000_000_000;
    const advance = (ms) => { now += ms; fs.writeFileSync(clock, String(now)); };
    advance(0);

    const workerEnv = {
      ...fx.env,
      FAKE_ACP_EOF: acpEof,
      FAKE_PREFLIGHT_EOF: preflightEof,
      TEST_CLOCK: clock,
      NODE_OPTIONS: '--require "' + preload.split(path.sep).join('/') + '"',
    };

    // Worker 1 records both isolated usage and status retry files, then exits.
    fs.writeFileSync(preflightEof, '');
    let worker = startWorker(workerEnv);
    assert.equal((await worker.call('usage', { harnessId: 'agy', accountDir: acct })).result, null);
    fs.writeFileSync(acpEof, '');
    assert.equal((await worker.call('accountStatus', { harnessId: 'agy', accountDir: acct })).result, null);
    assert.equal(fs.existsSync(path.join(acct, 'cindy-usage-retry.json')), true);
    assert.equal(fs.existsSync(path.join(acct, 'cindy-status-retry.json')), true);
    await worker.close();

    // Worker 2 starts fresh (never touched acct yet), user updates proxy env via setEnv.
    fs.rmSync(acpEof);
    fs.rmSync(preflightEof);
    advance(1_000);
    worker = startWorker(workerEnv);
    t.after(() => worker.close());
    assert.equal((await worker.call('setEnv', { text: 'HTTPS_PROXY=http://127.0.0.1:7897' })).result.ok, true);

    // Immediately polling acct must ignore and remove the pre-setEnv cooldown files.
    const status = (await worker.call('accountStatus', { harnessId: 'agy', accountDir: acct })).result;
    assert.equal(status.state, 'signed-in');
    assert.equal(fs.existsSync(path.join(acct, 'cindy-status-retry.json')), false);
    const usage = (await worker.call('usage', { harnessId: 'agy', accountDir: acct })).result;
    assert.equal(usage.windows[0].remainingPercent, 72);
    assert.equal(fs.existsSync(path.join(acct, 'cindy-usage-retry.json')), false);
  });

  test('preflight fails closed on unrecognized/ambiguous errors, handles timeout with retryTimedOutUsage, and aborts cleanly on login', async (t) => {
    // 1. Unrecognized non-zero error and empty stderr must fail closed (never spawn --print /usage).
    for (const errText of ['Error: tls handshake failed', '', 'Error: unknown flag --status during oauth token check']) {
      const fx = makeFixture(t, { FAKE_PREFLIGHT_ERROR_TEXT: errText });
      const acct = seedIsolatedAccount(fx.dir, 'acct-fc', 'fc@example.test', 0.5);
      const res = await preflightLoginStatus(fx.agyPath, { env: fx.env, accountDir: acct, accountHome: true }, 5_000);
      assert.equal(res.ok, false, `expected fail-closed for: ${JSON.stringify(errText)}`);
      assert.deepEqual(await readUsageReport({ env: fx.env, accountDir: acct }), { usage: null });
      assert.equal(fs.existsSync(fx.printUsageLog), false);
    }

    // 2. Hanging preflight hits timeout -> usage-timeout + timedOut retry file -> bypassed by retryTimedOutUsage: true.
    const fxTimeout = makeFixture(t);
    const acctTimeout = seedIsolatedAccount(fxTimeout.dir, 'acct-to', 'to@example.test', 0.66);
    const preflightGate = path.join(fxTimeout.dir, 'preflight-gate');
    const timerPreload = path.join(fxTimeout.dir, 'fast-timeout.cjs');
    fs.writeFileSync(timerPreload, `
      if (process.argv[1]?.endsWith('worker.js')) {
        const fs = require('node:fs');
        const orig = global.setTimeout;
        global.setTimeout = (fn, ms, ...rest) => {
          const fast = process.env.FAKE_PREFLIGHT_GATE && fs.existsSync(process.env.FAKE_PREFLIGHT_GATE);
          const shrunk = fast && (ms === 8000 || ms === 30000) ? 250 : ms;
          return orig(fn, shrunk, ...rest);
        };
      }
    `);
    fs.writeFileSync(preflightGate, '');
    const workerTo = startWorker({
      ...fxTimeout.env,
      FAKE_PREFLIGHT_GATE: preflightGate,
      NODE_OPTIONS: '--require "' + timerPreload.split(path.sep).join('/') + '"',
    });
    t.after(() => workerTo.close());
    const timedOutReply = await workerTo.call('usage', { harnessId: 'agy', accountDir: acctTimeout }, { usagePreview: true });
    assert.deepEqual(timedOutReply.error?.data, { reason: 'usage-timeout' });
    assert.equal(fs.existsSync(preflightGate + '.entered'), true);
    assert.equal(fs.existsSync(fxTimeout.printUsageLog), false, 'timed-out preflight must not launch --print /usage');
    const savedRetry = JSON.parse(fs.readFileSync(path.join(acctTimeout, 'cindy-usage-retry.json'), 'utf8'));
    assert.equal(savedRetry.timedOut, true);
    // Normal poll during timeout cooldown still returns usage-timeout without spawning.
    const launchesAtTimeout = fs.readFileSync(fxTimeout.eventLog, 'utf8');
    const cooldownReply = await workerTo.call('usage', { harnessId: 'agy', accountDir: acctTimeout }, { usagePreview: true });
    assert.deepEqual(cooldownReply.error?.data, { reason: 'usage-timeout' });
    assert.equal(fs.readFileSync(fxTimeout.eventLog, 'utf8'), launchesAtTimeout);
    // Explicit retryTimedOutUsage: true bypasses timeout cooldown once unblocked.
    fs.rmSync(preflightGate);
    const retried = await workerTo.call('usage', { harnessId: 'agy', accountDir: acctTimeout }, { usagePreview: true, retryTimedOutUsage: true });
    assert.equal(retried.error, undefined);
    assert.equal(retried.result.windows[0].remainingPercent, 66);
    assert.equal(fs.existsSync(path.join(acctTimeout, 'cindy-usage-retry.json')), false);

    // 3. accountLogin preempts a hanging login --status preflight cleanly with zero overlap and no cooldown.
    const fxAbort = makeFixture(t);
    const acctAbort = seedIsolatedAccount(fxAbort.dir, 'acct-abort-pre', 'abortpre@example.test', 0.4);
    const abortGate = path.join(fxAbort.dir, 'abort-pre-gate');
    fs.writeFileSync(abortGate, '');
    const workerAbort = startWorker({ ...fxAbort.env, FAKE_PREFLIGHT_GATE: abortGate });
    t.after(() => workerAbort.close());
    const pendingUsage = workerAbort.call('usage', { harnessId: 'agy', accountDir: acctAbort });
    await waitFor(() => fs.existsSync(abortGate + '.entered'), 8_000, 'preflight gate entered');
    const login = await workerAbort.call('accountLogin', { harnessId: 'agy', accountDir: acctAbort, methodId: 'oauth-personal' });
    assert.deepEqual(login.result, { ok: true });
    assert.equal((await pendingUsage).result, null);
    assert.equal(fs.existsSync(fxAbort.printUsageLog), false);
    assert.equal(fs.existsSync(fxAbort.overlapLog), false);
    assert.equal(fs.existsSync(path.join(acctAbort, 'cindy-usage-retry.json')), false);
    fs.rmSync(abortGate, { force: true });
  });

  test('isolated backoff doubles up to cap, resets on recovery, and ignores corrupted or oversized retry files', async (t) => {
    const fx = makeFixture(t);
    const acct = seedIsolatedAccount(fx.dir, 'acct-corrupt', 'corrupt@example.test', 0.55);
    const acpEof = path.join(fx.dir, 'acp-eof');
    const clock = path.join(fx.dir, 'clock');
    const preload = path.join(fx.dir, 'clock.cjs');
    fs.writeFileSync(preload, "Date.now = () => Number(require('node:fs').readFileSync(process.env.TEST_CLOCK, 'utf8'));");
    let now = 1_800_000_000_000;
    const advance = (ms) => { now += ms; fs.writeFileSync(clock, String(now)); };
    advance(0);

    // Seed corrupted JSON, oversized file, and out-of-range future timestamp before worker starts.
    const statusRetryFile = path.join(acct, 'cindy-status-retry.json');
    const usageRetryFile = path.join(acct, 'cindy-usage-retry.json');
    fs.writeFileSync(statusRetryFile, '{corrupt json');
    fs.writeFileSync(usageRetryFile, JSON.stringify({ delay: 60_000, until: now + 999_999_999 }));

    const worker = startWorker({
      ...fx.env,
      FAKE_ACP_EOF: acpEof,
      TEST_CLOCK: clock,
      NODE_OPTIONS: '--require "' + preload.split(path.sep).join('/') + '"',
    });
    t.after(() => worker.close());

    // Corrupted/tampered retry files are safely ignored; account works immediately.
    assert.equal((await worker.call('accountStatus', { harnessId: 'agy', accountDir: acct })).result.state, 'signed-in');
    assert.equal((await worker.call('usage', { harnessId: 'agy', accountDir: acct })).result.windows[0].remainingPercent, 55);

    // Exponential backoff progression on isolated status failures: 1m -> 2m -> 4m, reset on recovery.
    fs.writeFileSync(acpEof, '');
    assert.equal((await worker.call('accountStatus', { harnessId: 'agy', accountDir: acct })).result, null);
    assert.equal(JSON.parse(fs.readFileSync(statusRetryFile, 'utf8')).delay, 60_000);
    advance(60_000);
    assert.equal((await worker.call('accountStatus', { harnessId: 'agy', accountDir: acct })).result, null);
    assert.equal(JSON.parse(fs.readFileSync(statusRetryFile, 'utf8')).delay, 120_000);
    advance(120_000);
    assert.equal((await worker.call('accountStatus', { harnessId: 'agy', accountDir: acct })).result, null);
    assert.equal(JSON.parse(fs.readFileSync(statusRetryFile, 'utf8')).delay, 240_000);

    // Recovery resets delay back to 1m on next failure.
    fs.rmSync(acpEof);
    advance(240_000);
    assert.equal((await worker.call('accountStatus', { harnessId: 'agy', accountDir: acct })).result.state, 'signed-in');
    assert.equal(fs.existsSync(statusRetryFile), false);
    fs.writeFileSync(acpEof, '');
    assert.equal((await worker.call('accountStatus', { harnessId: 'agy', accountDir: acct })).result, null);
    assert.equal(JSON.parse(fs.readFileSync(statusRetryFile, 'utf8')).delay, 60_000);
  });

  test('14 concurrent accountStatus calls emit no MaxListenersExceededWarning and listModels skips an account with active login', async (t) => {
    const fx = makeFixture(t, { FAKE_ACP_DELAY_MS: '40' });
    const accounts = [];
    for (let i = 1; i <= 14; i += 1) {
      accounts.push(seedIsolatedAccount(fx.dir, `acct-s-${String(i).padStart(2, '0')}`, `s${i}@example.test`, 0.5));
    }
    const authGate = path.join(fx.dir, 'auth-gate');
    const worker = startWorker({ ...fx.env, FAKE_AUTH_GATE: authGate });
    t.after(() => worker.close());

    // 14 concurrent accountStatus probes must all succeed without MaxListenersExceededWarning.
    const statuses = await Promise.all(accounts.map((accountDir) => worker.call('accountStatus', { harnessId: 'agy', accountDir })));
    for (const reply of statuses) assert.equal(reply.result.state, 'signed-in');
    assert.doesNotMatch(worker.stderr(), /MaxListenersExceededWarning/);

    // Hold login on accounts[0]; listModels must skip accounts[0] and succeed via another signed-in account without blocking.
    fs.writeFileSync(authGate, '');
    const pendingLogin = worker.call('accountLogin', { harnessId: 'agy', accountDir: accounts[0], methodId: 'oauth-personal' });
    await waitFor(() => fs.existsSync(authGate + '.entered'), 8_000, 'auth gate entered');

    const catalog = (await worker.call('listModels', {})).result;
    assert.equal(catalog.supported, true);
    assert.equal(catalog.defaultSignedOut, true);
    assert.deepEqual(catalog.models.map((m) => m.id), ['gemini-4-neon']);

    // Cancelling the active login settles cleanly without breaking subsequent status reads.
    assert.deepEqual((await worker.call('accountLoginCancel', { harnessId: 'agy', accountDir: accounts[0] })).result, { ok: true });
    assert.deepEqual((await pendingLogin).result, { ok: false, error: 'cancelled' });
    fs.rmSync(authGate, { force: true });
    assert.equal((await worker.call('accountStatus', { harnessId: 'agy', accountDir: accounts[0] })).result.state, 'signed-in');
    assert.equal(fs.existsSync(fx.overlapLog), false);
  });

  test('setCustomPath cancels a queued accountLogin waiting on the per-account lock', async (t) => {
    const fx = makeFixture(t, { FAKE_AGY_VERSION: '1.6.4' });
    const acct = seedIsolatedAccount(fx.dir, 'acct-custom-path', 'custompath@example.test', 0.5);
    const closeGate = path.join(fx.dir, 'close-gate');
    const authGate = path.join(fx.dir, 'auth-gate');
    fs.writeFileSync(closeGate, 'hold');
    fs.writeFileSync(authGate, 'hold');
    const worker = startWorker({ ...fx.env, FAKE_CLOSE_GATE: closeGate, FAKE_AUTH_GATE: authGate });
    t.after(() => worker.close());

    // Hold the per-account lock in an accountStatus close phase, then queue accountLogin behind it.
    const pendingStatus = worker.call('accountStatus', { harnessId: 'agy', accountDir: acct });
    await waitFor(() => fs.existsSync(closeGate + '.entered'), 8_000, 'status close gate entered');
    const pendingLogin = worker.call('accountLogin', { harnessId: 'agy', accountDir: acct, methodId: 'oauth-personal' });
    await new Promise((r) => setTimeout(r, 80));

    // Clearing the custom path must cancel the queued login instead of letting it launch agy once the lock frees.
    const setPath = worker.call('setCustomPath', { path: '' });
    await new Promise((r) => setTimeout(r, 80));
    fs.rmSync(closeGate, { force: true });

    const [statusRes, loginRes, pathRes] = await Promise.all([pendingStatus, pendingLogin, setPath]);
    assert.equal(statusRes.result, null);
    assert.deepEqual(loginRes.result, { ok: false, error: 'cancelled' });
    assert.equal(pathRes.result.ok, true);
    assert.equal(fs.existsSync(authGate + '.entered'), false, 'queued login must not start after setCustomPath');
    const starts = fs.readFileSync(fx.eventLog, 'utf8').trim().split('\n').filter(Boolean)
      .map((line) => JSON.parse(line)).filter((e) => e.event === 'start');
    assert.equal(starts.some((e) => e.kind === 'login'), false);
    fs.rmSync(authGate, { force: true });
  });

  test('accountLoginCancel without accountDir only cancels default login and leaves isolated login intact', async (t) => {
    const fx = makeFixture(t, { FAKE_AGY_VERSION: '1.6.4' });
    const acct = seedIsolatedAccount(fx.dir, 'acct-cancel-scope', 'scope@example.test', 0.5);
    fs.writeFileSync(fx.defaultTokenFile, JSON.stringify({ id_token_email: 'default@example.test', tier_display_name: 'Google AI Pro' }));
    const closeGate = path.join(fx.dir, 'close-gate');
    fs.writeFileSync(closeGate, 'hold');
    const worker = startWorker({ ...fx.env, FAKE_CLOSE_GATE: closeGate });
    t.after(() => worker.close());

    // 1. Queued isolated login must NOT be cancelled by default-account cancel (omitted or null accountDir).
    const statusIso = worker.call('accountStatus', { harnessId: 'agy', accountDir: acct });
    await waitFor(() => fs.existsSync(closeGate + '.entered'), 8_000, 'isolated status close gate entered');
    const loginIso = worker.call('accountLogin', { harnessId: 'agy', accountDir: acct, methodId: 'oauth-personal' });
    await new Promise((r) => setTimeout(r, 80));

    assert.deepEqual((await worker.call('accountLoginCancel', { harnessId: 'agy' })).result, { ok: true });
    assert.deepEqual((await worker.call('accountLoginCancel', { harnessId: 'agy', accountDir: null })).result, { ok: true });
    fs.rmSync(closeGate, { force: true });

    await statusIso;
    assert.deepEqual((await loginIso).result, { ok: true });

    // 2. Queued default login IS cancelled by omitted accountDir.
    fs.rmSync(closeGate + '.entered', { force: true });
    fs.writeFileSync(closeGate, 'hold');
    const statusDef = worker.call('accountStatus', { harnessId: 'agy' });
    await waitFor(() => fs.existsSync(closeGate + '.entered'), 8_000, 'default status close gate entered');
    const loginDef = worker.call('accountLogin', { harnessId: 'agy', methodId: 'oauth-personal' });
    await new Promise((r) => setTimeout(r, 80));

    assert.deepEqual((await worker.call('accountLoginCancel', { harnessId: 'agy' })).result, { ok: true });
    fs.rmSync(closeGate, { force: true });

    await statusDef;
    assert.deepEqual((await loginDef).result, { ok: false, error: 'cancelled' });
  });

  test('accountStatus timing out while waiting behind usage lock does not write failure cooldown', async (t) => {
    const fx = makeFixture(t);
    const acct = seedIsolatedAccount(fx.dir, 'acct-lock-wait', 'lockwait@example.test', 0.77);
    const usageGate = path.join(fx.dir, 'usage-gate');
    const timerPreload = path.join(fx.dir, 'fast-status-deadline.cjs');
    fs.writeFileSync(timerPreload, `
      if (process.argv[1]?.endsWith('worker.js')) {
        const fs = require('node:fs');
        const orig = global.setTimeout;
        global.setTimeout = (fn, ms, ...rest) => {
          const fast = process.env.FAKE_USAGE_GATE
            && fs.existsSync(process.env.FAKE_USAGE_GATE)
            && fs.existsSync(process.env.FAKE_USAGE_GATE + '.entered');
          return orig(fn, fast && ms === 20000 ? 250 : ms, ...rest);
        };
      }
    `);
    fs.writeFileSync(usageGate, 'hold');
    const worker = startWorker({
      ...fx.env,
      FAKE_USAGE_GATE: usageGate,
      NODE_OPTIONS: '--require "' + timerPreload.split(path.sep).join('/') + '"',
    });
    t.after(() => worker.close());

    // Start preview usage and wait until it holds the per-account lock inside /usage.
    const pendingUsage = worker.call('usage', { harnessId: 'agy', accountDir: acct }, { usagePreview: true });
    await waitFor(() => fs.existsSync(usageGate + '.entered'), 8_000, 'usage gate entered');

    // accountStatus queues behind usage and hits its deadline before ever starting an ACP probe.
    const acpStarts = () => fs.readFileSync(fx.eventLog, 'utf8').trim().split('\n').filter(Boolean)
      .map((line) => JSON.parse(line)).filter((e) => e.event === 'start' && e.kind === 'acp').length;
    const acpStartsBefore = acpStarts();
    const timedOutStatus = await worker.call('accountStatus', { harnessId: 'agy', accountDir: acct });
    assert.equal(timedOutStatus.result, null);
    assert.equal(fs.existsSync(path.join(acct, 'cindy-status-retry.json')), false, 'lock-wait timeout must not write cooldown');

    // Releasing usage runs only readUsageReport's own catalog lookup (+1 acp), not the unstarted stale status probe.
    fs.rmSync(usageGate, { force: true });
    assert.equal((await pendingUsage).result.windows[0].remainingPercent, 77);
    await new Promise((r) => setTimeout(r, 80));
    const acpStartsAfterUsage = acpStarts();
    assert.equal(acpStartsAfterUsage, acpStartsBefore + 1, 'unstarted timed-out status probe must not spawn after lock frees');

    // An immediate subsequent accountStatus succeeds without needing force: true.
    assert.equal((await worker.call('accountStatus', { harnessId: 'agy', accountDir: acct })).result.state, 'signed-in');
    assert.equal(acpStarts(), acpStartsAfterUsage + 1);
  });

  test('background readUsageReport grants a 20s combined budget for preflight plus /usage', async (t) => {
    const fx = makeFixture(t);
    const acct = seedIsolatedAccount(fx.dir, 'acct-budget', 'budget@example.test', 0.58);
    const seenDelays = [];
    const origSetTimeout = global.setTimeout;
    global.setTimeout = (fn, ms, ...rest) => {
      seenDelays.push(ms);
      return origSetTimeout(fn, ms, ...rest);
    };
    try {
      const bg = await readUsageReport({ env: fx.env, accountDir: acct });
      assert.equal(bg.usage.windows[0].remainingPercent, 58);
      assert.equal(seenDelays.includes(20_000), true, `expected 20000ms background budget, saw: ${seenDelays}`);
      assert.equal(seenDelays.includes(12_000), false, 'background budget must no longer be 12000ms');

      seenDelays.length = 0;
      const preview = await readUsageReport({ env: fx.env, accountDir: acct, onUsage() {} });
      assert.equal(preview.usage.windows[0].remainingPercent, 58);
      assert.equal(seenDelays.includes(30_000), true, `expected 30000ms preview budget, saw: ${seenDelays}`);
    } finally {
      global.setTimeout = origSetTimeout;
    }
  });
});
