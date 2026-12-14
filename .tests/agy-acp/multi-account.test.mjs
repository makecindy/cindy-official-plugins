// Multi-account isolation, auth, usage, ACP error classification, and remote-workspace tests.
// Run: node --test .tests/cindy-antigravity-acp.test.mjs

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'cindy-antigravity-acp');
const isWin = process.platform === 'win32';

const {
  ACCOUNT_DIR_EXIT_CODE,
  accountDirProblem,
  parseAccountDirArg,
} = require(path.join(root, 'agy-account-dir.js'));
const { emailFromAgyLog } = require(path.join(root, 'agy-account.js'));
const { accountErrorRelay, classifyAccountErrorResponse } = require(path.join(root, 'agy-account-errors.js'));

/** Where the fake agy keeps an isolated account's sign-in. The plugin itself never opens it. */
const tokenFileOf = (accountDir) => path.join(accountDir, '.gemini', 'antigravity-cli', 'antigravity-oauth-token');

/**
 * Fake `agy` supporting isolated `--gemini-dir` + `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`,
 * file-based OAuth tokens, per-account `/usage`, ACP error simulation, and `--agent cindy-remote`.
 * Like agy 1.5.18, it names the signed-in account only in its log (`--log-file`), never over ACP.
 */
const MULTI_FAKE_AGY = `'use strict';
const fs = require('node:fs');
const path = require('node:path');

const args = process.argv.slice(2);
const agyVersion = process.env.FAKE_AGY_VERSION || '1.5.18';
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
function logSignedIn(tok) {
  if (logFile && process.env.FAKE_GATEWAY) {
    fs.appendFileSync(logFile, process.env.FAKE_GATEWAY);
    return;
  }
  if (!logFile || !tok || !tok.id_token_email) return;
  fs.appendFileSync(logFile, 'I1127 15:13:05.876398      68 server_oauth.go:221] applyAuthResult: email=' + tok.id_token_email + ', authMethod=consumer, quotaProject=\\n'
    + 'I1127 15:13:05.876413      68 server_oauth.go:226] OAuth: authenticated successfully as ' + tok.id_token_email + '\\n');
}

function tokenPath() {
  if (forceFile && process.env.FAKE_IGNORE_FILE_STORAGE !== '1') {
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

function afterGate(file, finish) {
  if (!file || !fs.existsSync(file)) return finish();
  fs.writeFileSync(file + '.entered', '');
  const timer = setInterval(() => {
    if (fs.existsSync(file)) return;
    clearInterval(timer);
    finish();
  }, 10);
}

if (args.at(-1) === '/usage') {
  // Record stdin closed check and env for assertions.
  const tok = readToken();
  if (process.env.FAKE_USAGE_RECORD_FILE) {
    fs.appendFileSync(process.env.FAKE_USAGE_RECORD_FILE, JSON.stringify({
      forceFile,
      home: process.env.HOME,
      userProfile: process.env.USERPROFILE,
      tokenPath: tokenPath(),
      email: tok && tok.id_token_email,
    }) + '\\n');
  }
  if (process.env.FAKE_USAGE_FAILURE && fs.existsSync(process.env.FAKE_USAGE_FAILURE)) {
    afterGate(process.env.FAKE_USAGE_GATE, () => process.exit(1));
    return;
  }
  if (!tok) {
    process.stderr.write('Authentication required. Please visit the URL to log in:\\n');
    process.exit(1);
  }
  if (process.env.FAKE_USAGE_VERIFY && fs.existsSync(process.env.FAKE_USAGE_VERIFY)) {
    // agy 1.5.19's report when Google wants the account verified (link shape as agy prints it).
    process.stdout.write(JSON.stringify({ conversation_id: '', status: 'ERROR', response: '',
      error: 'Eligibility check failed: Your current account is not eligible for Antigravity. Verify your account to continue.\\n\\n' +
        'Please verify your account in your browser to continue:\\n' + fs.readFileSync(process.env.FAKE_USAGE_VERIFY, 'utf8') }));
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
  process.exit(0);
}

if (process.env.FAKE_LAUNCH_LOG) {
  const hasHooks = fs.existsSync('.agents/hooks.json');
  const migratedMarker = Boolean(geminiDir && fs.existsSync(path.join(geminiDir, 'config', '.migrated')));
  const hostGlobalMcp = Boolean(geminiDir && fs.existsSync(path.join(geminiDir, 'config', 'mcp_config.json')));
  const appDataLink = Boolean(geminiDir && fs.existsSync(path.join(geminiDir, appDataName))
    && fs.lstatSync(path.join(geminiDir, appDataName)).isSymbolicLink());
  const geminiDirInCwd = Boolean(geminiDir && fs.existsSync(geminiDir)
    && fs.realpathSync(geminiDir) === path.join(fs.realpathSync(process.cwd()), '.gemini'));
  fs.appendFileSync(process.env.FAKE_LAUNCH_LOG, JSON.stringify({
    args,
    cwd: process.cwd(),
    home: process.env.HOME,
    forceFile,
    geminiDir,
    geminiDirInCwd,
    appDataName,
    hasHooks,
    migratedMarker,
    hostGlobalMcp,
    appDataLink,
  }) + '\\n');
}
if (process.env.FAKE_PIDFILE) fs.writeFileSync(process.env.FAKE_PIDFILE, String(process.pid));

const send = (msg) => process.stdout.write(JSON.stringify(Object.assign({ jsonrpc: '2.0' }, msg)) + '\\n');
let lines = '';
process.stdin.on('data', (chunk) => {
  lines += chunk.toString('utf8');
  let idx;
  while ((idx = lines.indexOf('\\n')) !== -1) {
    const line = lines.slice(0, idx).trim();
    lines = lines.slice(idx + 1);
    if (!line) continue;
    const { id, method, params } = JSON.parse(line);
    if (method === 'initialize') {
      send({
        id,
        result: {
          protocolVersion: 1,
          agentInfo: { name: 'Antigravity ACP Server', version: '1.5.18' },
          authMethods: [{ id: 'oauth-personal', name: 'Log in with Google' }],
          agentCapabilities: { auth: { logout: {} }, sessionCapabilities: { list: {}, resume: {}, close: {} } },
        },
      });
    } else if (method === 'authenticate') {
      if (process.env.FAKE_LOGIN_HANG === '1') continue;
      const spec = process.env.FAKE_NEXT_LOGIN_FILE && fs.existsSync(process.env.FAKE_NEXT_LOGIN_FILE)
        ? JSON.parse(fs.readFileSync(process.env.FAKE_NEXT_LOGIN_FILE, 'utf8'))
        : { email: 'added@example.test', tier: 'Google AI Pro', remaining: 0.6 };
      const file = tokenPath();
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(file, JSON.stringify({
        access_token: 'secret-access-should-never-leak',
        refresh_token: 'secret-refresh-should-never-leak',
        id_token_email: spec.email,
        tier_display_name: spec.tier,
        fake_remaining: spec.remaining,
      }), { mode: 0o600 });
      if (process.env.FAKE_WRITE_DECOY_ON_AUTH === '1' && geminiDir) {
        const decoyDir = path.join(geminiDir, appDataName);
        fs.mkdirSync(decoyDir, { recursive: true, mode: 0o700 });
        fs.writeFileSync(path.join(decoyDir, 'decoy-state'), 'non-empty', { mode: 0o600 });
      }
      afterGate(process.env.FAKE_AUTH_GATE, () => send({ id, result: { _meta: { antigravity: { tier: { name: spec.tier } } } } }));
    } else if (method === 'logout') {
      const file = tokenPath();
      if (file) fs.rmSync(file, { force: true });
      send({ id, result: {} });
    } else if (method === 'session/list' || method === 'session/resume') {
      if (process.env.FAKE_STATUS_HANG && !geminiDir) continue;
      if (process.env.FAKE_DEFAULT_STATUS_ERROR && !geminiDir) {
        send({ id, error: { code: -32603, message: 'OAuth service unavailable' } });
        continue;
      }
      if (process.env.FAKE_ISOLATION_PROBE_ERROR === '1' && geminiDir
        && path.basename(path.dirname(geminiDir)).startsWith('cindy-agy-iso-')) {
        // The plugin's empty-directory isolation check cannot reach a verdict.
        send({ id, error: { code: -32603, message: 'Internal error: isolation check unavailable' } });
        continue;
      }
      afterGate(process.env.FAKE_STATUS_GATE, () => {
        const tok = readToken();
        if (!tok) {
          send({ id, error: { code: -32000, message: 'Authentication required' } });
        } else {
          logSignedIn(tok);
          send({ id, result: method === 'session/list' ? { sessions: [] }
            : { _meta: { antigravity: { tier: { name: tok.tier_display_name || 'Google AI Pro' } } } } });
        }
      });
    } else if (method === 'session/new') {
      const gatewayUrl = process.env.FAKE_GATEWAY_ONLY && process.env.AGY_LLM_GATEWAY_URL;
      const tok = gatewayUrl ? { id_token_email: 'gateway' } : readToken();
      if (gatewayUrl && logFile) fs.appendFileSync(logFile, 'I1214 12:00:00.000001  12 auth.go:187] ChainedAuth: authenticated via gateway (effective: gateway)\\nI1214 12:00:00.000002  17 model_discovery.go:155] [ModelConfig] Resolving models from Tier 3 (Gateway discovery at ' + gatewayUrl + ', wireProtocol: genai)\\n');
      if (process.env.FAKE_SESSION_NEW_ERROR) {
        send({ id, error: JSON.parse(process.env.FAKE_SESSION_NEW_ERROR) });
      } else if (!tok) {
        send({ id, error: { code: -32000, message: 'Authentication required' } });
      } else {
        send({
          id,
          result: {
            sessionId: 'sess-' + (tok.id_token_email || 'default'),
            _meta: { antigravity: { tier: { name: tok.tier_display_name || 'Google AI Pro' } } },
            configOptions: [
              { id: 'model', category: 'model', type: 'select', currentValue: 'gemini-4-neon',
                options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }] },
              ...(gatewayUrl ? [{ id: 'thought_level', type: 'select', currentValue: 'high', options: [{ value: 'low' }, { value: 'high' }] }] : []),
              { id: 'mode', category: 'mode', type: 'select', currentValue: 'default',
                options: [{ value: 'default', name: 'Default' }, { value: 'plan', name: 'Plan' }] },
            ],
          },
        });
      }
    } else if (method === 'session/prompt') {
      if (fs.existsSync('.agents/hooks.json') && !fs.existsSync('.agents/cindy-hooks-loaded')) {
        const spec = JSON.parse(fs.readFileSync('.agents/hooks.json', 'utf8'))['cindy-remote-workspace'].SessionStart[0];
        const cp = require('node:child_process');
        if (process.platform === 'win32') {
          cp.execFileSync('cmd.exe', ['/d', '/s', '/c', '"' + spec.command + '"'], { cwd: '.agents', windowsVerbatimArguments: true });
        } else {
          cp.execFileSync('/bin/sh', ['-c', spec.command], { cwd: '.agents' });
        }
      }
      if (process.env.FAKE_PROMPT_ERROR) {
        send({ id, error: JSON.parse(process.env.FAKE_PROMPT_ERROR) });
      } else {
        send({ id, result: { stopReason: 'end_turn' } });
      }
    } else {
      send({ id, result: {} });
    }
  }
});
process.stdin.on('end', () => process.stdout.write('', () => process.exit(0)));
`;

function makeMultiFixture(t, extraEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-multi-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const binDir = path.join(dir, 'bin');
  const homeDir = path.join(dir, 'home');
  const configDir = path.join(dir, 'config');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(configDir, { recursive: true });

  const scriptPath = path.join(binDir, 'fake-agy.cjs');
  fs.writeFileSync(scriptPath, MULTI_FAKE_AGY, 'utf8');
  let agyPath;
  if (isWin) {
    agyPath = path.join(binDir, 'agy.cmd');
    fs.writeFileSync(agyPath, `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`, 'utf8');
  } else {
    agyPath = path.join(binDir, 'agy');
    fs.writeFileSync(agyPath, `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`, { mode: 0o755 });
  }

  const defaultTokenFile = path.join(dir, 'default-keychain-token.json');
  const nextLoginFile = path.join(dir, 'next-login.json');
  const launchLog = path.join(dir, 'launches.jsonl');
  const usageLog = path.join(dir, 'usage.jsonl');
  const pidFile = path.join(dir, 'agy.pid');

  const baseEnv = { ...process.env };
  delete baseEnv.AGY_CLI_FORCE_FILE_TOKEN_STORAGE;
  const env = {
    ...baseEnv,
    HOME: homeDir,
    USERPROFILE: homeDir,
    XDG_CONFIG_HOME: configDir,
    APPDATA: configDir,
    LOCALAPPDATA: configDir,
    PATH: `${binDir}${path.delimiter}${process.env.PATH || ''}`,
    FAKE_DEFAULT_TOKEN_FILE: defaultTokenFile,
    FAKE_NEXT_LOGIN_FILE: nextLoginFile,
    FAKE_LAUNCH_LOG: launchLog,
    FAKE_USAGE_RECORD_FILE: usageLog,
    FAKE_PIDFILE: pidFile,
    ...extraEnv,
  };
  // Pin the custom agy path so a real system agy never interferes.
  const cfgDir = path.join(configDir, 'cindy-antigravity-acp');
  fs.mkdirSync(cfgDir, { recursive: true });
  fs.writeFileSync(path.join(cfgDir, 'config.json'), JSON.stringify({ customPath: agyPath }) + '\n', 'utf8');

  return { dir, homeDir, agyPath, defaultTokenFile, nextLoginFile, launchLog, usageLog, pidFile, env };
}

function startWorker(env) {
  const child = spawn(process.execPath, [path.join(root, 'worker.js')], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const pending = new Map();
  const notifications = [];
  const rl = readline.createInterface({ input: child.stdout });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    const message = JSON.parse(line);
    if (message.id !== undefined && message.method === undefined && pending.has(message.id)) {
      const { resolve } = pending.get(message.id);
      pending.delete(message.id);
      resolve(message);
    } else if (message.method) {
      notifications.push(message);
    }
  });
  let nextId = 1;
  return {
    child,
    notifications,
    call(method, params) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(id); reject(new Error(`timeout calling ${method}`)); }, 15_000);
        pending.set(id, { resolve: (msg) => { clearTimeout(timer); resolve(msg); } });
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      });
    },
    async close() {
      rl.close();
      try { child.stdin.end(); } catch { /* ignore */ }
      await new Promise((resolve) => {
        if (child.exitCode !== null) return resolve();
        const t = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 3_000);
        child.once('exit', () => { clearTimeout(t); resolve(); });
      });
    },
  };
}

/** `env` without the given variables (a child given `undefined` would see the string "undefined"). */
function envWithout(env, ...names) {
  const copy = { ...env };
  for (const name of names) delete copy[name];
  return copy;
}

/** Starts a task for `accountDir` through the ACP entry and returns Cindy's view of its session/new. */
async function openTaskSession(env, cwd, accountDir, extraArgs = []) {
  const child = spawn(process.execPath, [path.join(root, 'agy-acp.js'), ...extraArgs, '--cindy-account-dir', accountDir], {
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const exited = new Promise((resolve) => child.once('exit', resolve));
  const responses = [];
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
  const rl = readline.createInterface({ input: child.stdout });
  rl.on('line', (line) => { if (line.trim()) responses.push(JSON.parse(line)); });
  const send = (obj) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\n');
  send({ id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {} } });
  await waitFor(() => responses.some((m) => m.id === 1), 4_000, 'initialize');
  send({
    id: 2,
    method: 'session/new',
    params: {
      cwd,
      mcpServers: extraArgs.length ? [{ name: 'cindy_exec', type: 'http', url: 'http://127.0.0.1:9999/mcp' }] : [],
    },
  });
  await waitFor(() => responses.some((m) => m.id === 2), 8_000, 'session/new');
  try { child.stdin.end(); } catch { /* already gone */ }
  await exited;
  rl.close();
  return { response: responses.find((m) => m.id === 2), stderr };
}

async function waitFor(predicate, timeoutMs = 4_000, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`timed out waiting for ${label}`);
}

describe('agy-account-dir helpers', () => {
  test('parseAccountDirArg handles absent, valid, missing value, and duplicate flags', () => {
    assert.deepEqual(parseAccountDirArg(['node', 'agy-acp.js']), { present: false });
    assert.deepEqual(
      parseAccountDirArg(['node', 'agy-acp.js', '--cindy-remote-workspace', '--cindy-account-dir', '/tmp/a']),
      { present: true, accountDir: '/tmp/a' },
    );
    assert.equal(parseAccountDirArg(['node', 'agy-acp.js', '--cindy-account-dir']).present, true);
    assert.ok(parseAccountDirArg(['node', 'agy-acp.js', '--cindy-account-dir']).error);
    assert.ok(parseAccountDirArg(['node', 'agy-acp.js', '--cindy-account-dir', '/a', '--cindy-account-dir', '/b']).error);
  });

  test('accountDirProblem rejects relative, missing, file, and control-char paths, and accepts writable dir', (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-dir-check-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'not-a-dir');
    fs.writeFileSync(file, 'x');
    assert.equal(accountDirProblem(dir), null);
    assert.ok(accountDirProblem('relative/dir'));
    assert.ok(accountDirProblem(path.join(dir, 'missing')));
    assert.ok(accountDirProblem(file));
    assert.ok(accountDirProblem(`${dir}\nnewline`));
  });

  test('emailFromAgyLog reads the signed-in email agy logs and nothing that is not a plain address', () => {
    const log = [
      'I1127 15:13:05.100000      68 server.go:10] starting',
      'I1127 15:13:05.876398      68 server_oauth.go:221] applyAuthResult: email=Alice@Example.test, authMethod=consumer, quotaProject=',
      'I1127 15:13:05.876413      68 server_oauth.go:226] OAuth: authenticated successfully as Alice@Example.test',
    ].join('\n');
    assert.equal(emailFromAgyLog(log), 'Alice@Example.test');
    // The last sign-in line wins; either line alone is enough.
    assert.equal(emailFromAgyLog(log + '\nI1127 15:14:00.000000 68 server_oauth.go:226] OAuth: authenticated successfully as bob@example.test\n'), 'bob@example.test');
    assert.equal(emailFromAgyLog('x] applyAuthResult: email=carol@example.test, authMethod=consumer'), 'carol@example.test');
    // A changed log format means no identity, never a wrong one.
    for (const text of ['', 'OAuth: authenticated successfully', 'OAuth: authenticated successfully as <redacted>',
      'OAuth: authenticated successfully as not-an-address', 'OAuth: authenticated successfully as a@b', undefined, null]) {
      assert.equal(emailFromAgyLog(text), undefined);
    }
    // The plugin has no code that opens agy's credential files.
    const accountDirModule = require(path.join(root, 'agy-account-dir.js'));
    assert.equal(accountDirModule.readAccountTokenMeta, undefined);
    assert.equal(accountDirModule.tokenFileOf, undefined);
    for (const file of ['agy-account.js', 'agy-account-dir.js', 'agy-account-errors.js', 'agy-acp.js', 'agy-usage.js', 'agy-verification.js', 'remote-workspace.js', 'worker.js']) {
      assert.doesNotMatch(fs.readFileSync(path.join(root, file), 'utf8'), /antigravity-oauth-token|id_token|refresh_token|access_token/, file);
    }
  });
});

describe('agy-account-errors classification', () => {
  test('classifies auth-required, usage-limit (with future reset), and overloaded responses', () => {
    const futureMs = Date.now() + 3_600_000;
    const auth = classifyAccountErrorResponse({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'Authentication required' } });
    assert.deepEqual(auth.error.data._meta.cindy, { kind: 'auth-required' });

    const quota = classifyAccountErrorResponse({
      jsonrpc: '2.0',
      id: 2,
      error: { code: -32001, message: 'You have exhausted your quota on this model.', data: { resetTime: new Date(futureMs).toISOString() } },
    });
    assert.deepEqual(quota.error.data._meta.cindy, { kind: 'usage-limit', resetsAt: futureMs });

    const prepaid = classifyAccountErrorResponse({
      jsonrpc: '2.0',
      id: 3,
      error: { code: -32001, message: "Your organization's prepaid balance is insufficient. Contact your administrator to add funds." },
    });
    assert.deepEqual(prepaid.error.data._meta.cindy, { kind: 'usage-limit' });

    const capacity = classifyAccountErrorResponse({
      jsonrpc: '2.0',
      id: 4,
      error: { code: -32001, message: 'MODEL_CAPACITY_EXHAUSTED: try again later' },
    });
    assert.deepEqual(capacity.error.data._meta.cindy, { kind: 'overloaded' });

    const generic = { jsonrpc: '2.0', id: 5, error: { code: -32602, message: 'Invalid params' } };
    assert.equal(classifyAccountErrorResponse(generic), generic);
  });

  test('accountErrorRelay only classifies responses to session open and session/prompt requests', () => {
    const relay = accountErrorRelay();
    relay.request({ id: 1, method: 'initialize' });
    relay.request({ id: 2, method: 'session/prompt' });
    const initErr = { jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'Authentication required' } };
    assert.equal(relay.response(initErr), initErr);
    const promptErr = { jsonrpc: '2.0', id: 2, error: { code: -32001, message: 'You have exhausted your quota on this model.' } };
    assert.deepEqual(relay.response(promptErr).error.data._meta.cindy, { kind: 'usage-limit' });
  });
});

describe('multi-account worker, ACP entry, remote workspace, and main.js', () => {
  test('default status and usage share failed probes across polls and worker restarts', async t => {
    for (const mode of ['signed-out', 'error', 'timeout']) {
      const fx = makeMultiFixture(t);
      const env = { ...fx.env };
      if (mode === 'error') env.FAKE_DEFAULT_STATUS_ERROR = '1';
      if (mode === 'timeout') {
        env.FAKE_STATUS_HANG = '1';
        // Exercise both RPC deadlines without waiting 20 seconds.
        const preload = path.join(fx.dir, 'deadlines.cjs');
        fs.writeFileSync(preload, `const timer = global.setTimeout;
          global.setTimeout = (fn, ms, ...args) => timer(fn, ms === 10000 ? 250 : ms === 20000 ? 500 : ms, ...args);`);
        env.NODE_OPTIONS = '--require "' + preload.split(path.sep).join('/') + '"';
      }
      const expected = mode === 'signed-out' ? { state: 'signed-out' } : null;
      let worker = startWorker(env);
      try {
        const status = () => worker.call('accountStatus', {});
        const usage = () => worker.call('usage', {});
        const first = await Promise.all([usage(), status()]);
        assert.equal(first[0].result, null);
        assert.deepEqual(first[1].result, expected);
        for (let i = 0; i < 3; i++) {
          assert.deepEqual((await status()).result, expected);
          assert.equal((await usage()).result, null);
          if (i === 0) {
            await worker.close();
            worker = startWorker(fx.env);
          }
        }
        assert.equal(fs.readFileSync(fx.launchLog, 'utf8').trim().split('\n').length, 1, mode);
        assert.equal(fs.existsSync(fx.usageLog), false);
        assert.deepEqual((await worker.call('accountLogin', { harnessId: 'agy', methodId: 'oauth-personal' })).result, { ok: true });
        assert.equal((await status()).result.state, 'signed-in');
        assert.ok((await usage()).result.windows.length);
      } finally { await worker.close(); }
    }
  });

  for (const scenario of ['after usage deadline', 'late signed-in', 'late signed-out']) {
    test('default status completes ' + scenario, async t => {
      const fx = makeMultiFixture(t);
      const gate = path.join(fx.dir, 'status-gate');
      const clock = path.join(fx.dir, 'clock');
      const preload = path.join(fx.dir, 'deadlines.cjs');
      const start = Date.now();
      fs.writeFileSync(clock, String(start));
      fs.writeFileSync(preload, `const timer = global.setTimeout;
        Date.now = () => Number(require('node:fs').readFileSync(process.env.TEST_CLOCK, 'utf8'));
        global.setTimeout = (fn, ms, ...args) => {
          if (require('node:fs').existsSync(process.env.FAKE_STATUS_GATE)) {
            if (ms === 10000) ms = 200;
            if (ms === 20000) ms = ${scenario === 'after usage deadline' ? 10000 : 1500};
          }
          return timer(fn, ms, ...args);
        };`);
      fs.writeFileSync(gate, '');
      const signedIn = scenario !== 'late signed-out';
      if (signedIn) fs.writeFileSync(fx.defaultTokenFile, JSON.stringify({ id_token_email: 'default@example.test' }));
      const worker = startWorker({ ...fx.env, TEST_CLOCK: clock, FAKE_STATUS_GATE: gate,
        NODE_OPTIONS: '--require "' + preload.split(path.sep).join('/') + '"' });
      t.after(() => worker.close());
      const status = () => worker.call('accountStatus', {}).then(reply => reply.result);
      const usage = () => worker.call('usage', {}).then(reply => reply.result);
      const pending = status();
      assert.equal(await usage(), null);
      await waitFor(() => fs.existsSync(gate + '.entered'));
      assert.equal(fs.existsSync(fx.usageLog), false);
      if (scenario === 'after usage deadline') {
        fs.rmSync(gate);
        assert.equal((await pending).state, 'signed-in');
        assert.ok((await usage())?.windows.length, 'a slow status never starts quota backoff');
        return;
      }
      assert.equal(await pending, null);
      // The first minute of backoff expires while the original ACP request is still live.
      fs.writeFileSync(clock, String(start + 60_001));
      assert.equal(await status(), null);
      assert.equal(fs.readFileSync(fx.launchLog, 'utf8').trim().split('\n').length, 1);
      fs.rmSync(gate);
      const retryFile = path.join(fx.env.XDG_CONFIG_HOME, 'cindy-antigravity-acp', 'status-retry.json');
      await waitFor(() => signedIn ? !fs.existsSync(retryFile) : JSON.parse(fs.readFileSync(retryFile)).signedOut);
      if (signedIn) {
        assert.ok((await usage())?.windows.length);
      } else {
        assert.deepEqual(await status(), { state: 'signed-out' });
        assert.equal(JSON.parse(fs.readFileSync(retryFile)).delay, 60_000, 'one failure per probe');
      }
    });
  }

  test('standalone status retries after expiry and detects an external sign-in', async t => {
    const fx = makeMultiFixture(t);
    const clock = path.join(fx.dir, 'clock');
    const preload = path.join(fx.dir, 'clock.cjs');
    fs.writeFileSync(preload, "Date.now = () => Number(require('node:fs').readFileSync(process.env.TEST_CLOCK, 'utf8'));");
    let now = Date.now();
    const advance = ms => { now += ms; fs.writeFileSync(clock, String(now)); };
    advance(0);
    const worker = startWorker({ ...fx.env, TEST_CLOCK: clock, NODE_OPTIONS: '--require "' + preload.split(path.sep).join('/') + '"' });
    t.after(() => worker.close());
    const status = () => worker.call('accountStatus', {}).then(reply => reply.result.state);
    const launches = () => fs.readFileSync(fx.launchLog, 'utf8').trim().split('\n').length;
    assert.equal(await status(), 'signed-out');
    advance(60_000);
    assert.equal(await status(), 'signed-out');
    assert.equal(launches(), 2);
    fs.writeFileSync(fx.defaultTokenFile, JSON.stringify({ id_token_email: 'default@example.test' }));
    advance(119_999);
    assert.equal(await status(), 'signed-out');
    assert.equal(launches(), 2);
    advance(1);
    assert.equal(await status(), 'signed-in');
    assert.ok((await worker.call('usage', {})).result.windows.length);
    fs.rmSync(fx.defaultTokenFile);
    assert.equal(await status(), 'signed-out');
    fs.writeFileSync(fx.defaultTokenFile, JSON.stringify({ id_token_email: 'default@example.test' }));
    advance(60_000);
    assert.equal(await status(), 'signed-in', 'success reset the delay');
  });

  test('login clears a saved default cooldown and a late pre-login failure cannot recreate it', async t => {
    const fx = makeMultiFixture(t);
    const failure = path.join(fx.dir, 'fail-usage');
    const usageGate = path.join(fx.dir, 'hold-usage');
    const authGate = path.join(fx.dir, 'hold-auth');
    const worker = startWorker({ ...fx.env, FAKE_USAGE_FAILURE: failure, FAKE_USAGE_GATE: usageGate, FAKE_AUTH_GATE: authGate });
    t.after(() => worker.close());
    const poll = () => worker.call('usage', {});
    const login = () => worker.call('accountLogin', { harnessId: 'agy', methodId: 'oauth-personal' });
    fs.writeFileSync(fx.defaultTokenFile, JSON.stringify({ id_token_email: 'default@example.test' }));
    fs.writeFileSync(failure, '');
    assert.equal((await poll()).result, null);
    fs.rmSync(failure);
    assert.equal((await poll()).result, null, 'cooldown before sign-in');
    assert.equal((await worker.call('accountStatus', {})).result.state, 'signed-in', 'quota failures do not hide a healthy account');
    assert.equal((await login()).result.ok, true);
    assert.ok((await poll()).result.windows.length);

    fs.writeFileSync(failure, '');
    fs.writeFileSync(usageGate, '');
    const stale = poll();
    await waitFor(() => fs.existsSync(usageGate + '.entered'));
    fs.writeFileSync(authGate, '');
    const signingIn = login();
    await waitFor(() => fs.existsSync(authGate + '.entered'));
    const launches = fs.readFileSync(fx.usageLog, 'utf8');
    assert.equal((await poll()).result, null);
    assert.equal(fs.readFileSync(fx.usageLog, 'utf8'), launches);
    fs.rmSync(authGate);
    assert.equal((await signingIn).result.ok, true);
    fs.rmSync(failure);
    fs.rmSync(usageGate);
    assert.equal((await stale).result, null);
    assert.ok((await poll()).result.windows.length, 'next refresh starts immediately');
  });

  test('an account Google wants verified reports the verification page and becomes usable once verified', async (t) => {
    // Basis: a newly added Google account can be signed in yet refused by Google until verified in a
    // browser; Cindy showed no quota and no reason. Minimal failing input: /usage answers agy's
    // eligibility error. Tier: worker integration with the fake agy.
    const fx = makeMultiFixture(t);
    const acct = path.join(fx.dir, 'acct-verify');
    fs.mkdirSync(acct, { recursive: true });
    const verifyFile = path.join(fx.dir, 'verify-url');
    const page = 'https://accounts.google.com/v3/signin/continue?plt=example-test-token&continue=' +
      'https://developers.google.com/gemini-code-assist/auth/auth_success_gemini&sarp=1&scc=1&flowName=GlifWebSignIn&authuser';
    const worker = startWorker({ ...fx.env, FAKE_USAGE_VERIFY: verifyFile });
    t.after(() => worker.close());

    fs.writeFileSync(fx.nextLoginFile, JSON.stringify({ email: 'new@example.test', remaining: 0.6 }));
    assert.deepEqual((await worker.call('accountLogin', { harnessId: 'agy', accountDir: acct, methodId: 'oauth-personal' })).result, { ok: true });
    fs.writeFileSync(verifyFile, page);

    assert.equal((await worker.call('usage', { harnessId: 'agy', accountDir: acct })).result, null);
    const waiting = (await worker.call('accountStatus', { harnessId: 'agy', accountDir: acct })).result;
    assert.equal(waiting.state, 'signed-in');
    assert.equal(waiting.verification.url, new URL(page).href);

    // Another link in the report is never offered.
    fs.writeFileSync(verifyFile, 'https://example.test/v3/signin/continue?plt=x');
    assert.equal((await worker.call('usage', { harnessId: 'agy', accountDir: acct })).result, null);
    assert.equal((await worker.call('accountStatus', { harnessId: 'agy', accountDir: acct })).result.verification.url, new URL(page).href,
      'an unrecognized report keeps the last known page');

    // Verified in the browser: the next status read checks again and the quota is readable.
    fs.rmSync(verifyFile);
    const verified = (await worker.call('accountStatus', { harnessId: 'agy', accountDir: acct })).result;
    assert.equal(verified.state, 'signed-in');
    assert.equal(verified.verification, undefined);
    assert.equal((await worker.call('usage', { harnessId: 'agy', accountDir: acct })).result.windows[0].remainingPercent, 60);
  });

  test('managed Gateway reports only its host and never queries Google subscription quota', async (t) => {
    const fx = makeMultiFixture(t, {
      FAKE_GATEWAY: 'I1214 12:00:00.000001  12 auth.go:187] ChainedAuth: authenticated via gateway (effective: gateway)\n'
        + 'I1214 12:00:00.000002  17 model_discovery.go:155] [ModelConfig] Resolving models from Tier 3 (Gateway discovery at https://gw.example.test:8443/api?key=private, wireProtocol: genai)\n',
    });
    fs.writeFileSync(fx.defaultTokenFile, JSON.stringify({ id_token_email: 'old@example.test' }));
    const worker = startWorker(fx.env);
    t.after(() => worker.close());
    const params = { harnessId: 'agy' };
    assert.deepEqual((await worker.call('accountStatus', params)).result, {
      state: 'signed-in', identity: { name: 'Gateway · gw.example.test:8443' }, plan: 'Enterprise Gateway',
    });
    assert.equal((await worker.call('usage', params)).result, null);
    assert.equal(fs.existsSync(fx.usageLog), false);
    const accountDir = path.join(fx.dir, 'empty');
    fs.mkdirSync(accountDir);
    assert.equal((await worker.call('accountStatus', { ...params, accountDir })).result.state, 'signed-out');
  });

  test('Gateway identity requires effective auth and excludes endpoint credentials and stale OAuth identities', () => {
    const { statusIdentityFromLog } = require(path.join(root, 'agy-account.js'));
    const auth = 'I1214 12:00:00.000001  12 auth.go:187] ChainedAuth: authenticated via gateway (effective: gateway)\n';
    const discovery = 'I1214 12:00:00.000002  17 model_discovery.go:155] [ModelConfig] Resolving models from Tier 3 (Gateway discovery at ';
    const email = 'OAuth: authenticated successfully as old@example.test\n';
    assert.deepEqual(statusIdentityFromLog(email + auth), { gateway: true });
    assert.deepEqual(statusIdentityFromLog(auth + discovery + 'https://bad:fake@example.test, wireProtocol: genai)'), { gateway: true });
    assert.deepEqual(statusIdentityFromLog(auth + discovery + 'https://gw.example.test, wireProtocol: genai)'), { gateway: 'gw.example.test' });
    assert.deepEqual(statusIdentityFromLog(auth + auth.replace('effective: gateway', 'effective: consumer') + email), { email: 'old@example.test' });
    assert.equal(statusIdentityFromLog(discovery + 'https://gw.example.test)'), undefined);
  });

  test('HTTP Gateway binds separate loopback tokens, forwards only allowed requests and refuses redirects', async t => {
    const { openGatewayTransport } = require(path.join(root, 'gateway-transport.js'));
    const requests = [];
    const server = http.createServer((req, res) => {
      requests.push([req.method, req.url, req.headers.authorization, req.headers.cookie]);
      req.resume();
      if (req.url === '/team/v1/models') res.writeHead(302, { location: '/wrong' });
      if (req.url === '/team/v1beta/models?pageSize=3') res.writeHead(401);
      res.end('done');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => { server.close(); server.closeAllConnections(); });
    const profile = { url: 'http://127.0.0.1:' + server.address().port + '/team', key: 'fake-team-key' };
    await assert.rejects(openGatewayTransport(profile, true), /not authorized/);
    profile.boundOrigin = new URL(profile.url).origin;
    const one = await openGatewayTransport(profile, true);
    const two = await openGatewayTransport({ ...profile, key: 'fake-other-key' });
    t.after(() => { one.close(); two.close(); });
    assert.notEqual(one.account.key, profile.key);
    assert.notEqual(one.account.key, two.account.key);
    const request = async (relay, suffix, method = 'GET', key = relay.account.key) => {
      const r = await fetch(relay.account.url + suffix, {
        method, headers: { authorization: 'Bearer ' + key, cookie: 'private' },
        ...(method === 'POST' ? { body: '{}' } : {}),
      });
      await r.text();
      return r.status;
    };
    assert.equal(await request(one, '/v1beta/models', 'GET', two.account.key), 401);
    assert.equal(await request(one, '/v1beta/models/gemini-4-neon:streamGenerateContent', 'POST'), 404);
    assert.equal(await request(two, '/v1beta/models?key=other'), 404);
    assert.equal(await request(two, '//other.example.test/'), 404);
    assert.equal(await request(two, '/v1beta/files'), 404);
    assert.equal(requests.length, 0);
    assert.equal(await request(one, '/v1beta/models'), 200);
    assert.equal(await request(one, '/v1/models'), 502);
    assert.equal(one.failure, 'redirect');
    assert.equal(await request(one, '/v1beta/models?pageSize=3'), 401);
    assert.equal(await request(two, '/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse', 'POST'), 200);
    assert.deepEqual(requests, [
      ['GET', '/team/v1beta/models', 'Bearer fake-team-key', undefined],
      ['GET', '/team/v1/models', 'Bearer fake-team-key', undefined],
      ['GET', '/team/v1beta/models?pageSize=3', 'Bearer fake-team-key', undefined],
      ['POST', '/team/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse', 'Bearer fake-other-key', undefined],
    ]);
    one.close();
    await assert.rejects(request(one, '/v1beta/models'));
    const secure = { url: 'https://gw.example.test:8443', key: 'secure-key' };
    const encrypted = await openGatewayTransport(secure);
    t.after(() => encrypted.close());
    assert.match(encrypted.account.url, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.notEqual(encrypted.account.key, secure.key);
    for (const url of ['https://other.example.test:8443', 'http://gw.example.test:8443', 'https://gw.example.test:8444']) {
      await assert.rejects(openGatewayTransport({ ...secure, url, boundOrigin: secure.url }), /not authorized/);
    }
  });

  test('Gateway addresses preserve HTTP or HTTPS and never include credentials or a query', () => {
    const { endpoint, enrollmentEndpoint } = require(path.join(root, 'gateway-account.js'));
    const longHost = 'gateway.' + 'a'.repeat(60) + '.example.test:8443';
    assert.equal(endpoint('https://' + longHost), 'https://' + longHost);
    assert.equal(enrollmentEndpoint('gw.example.test:8443/org'), 'https://gw.example.test:8443/org');
    assert.equal(enrollmentEndpoint('HTTPS://GW.EXAMPLE.TEST:443/'), 'https://gw.example.test');
    assert.equal(enrollmentEndpoint('HTTP://GW.EXAMPLE.TEST:80/'), 'http://gw.example.test');
    for (const value of ['http:/bad', 'http:bad', 'https:/bad', 'ftp://example.test', '//example.test', 'not a url']) {
      assert.equal(enrollmentEndpoint(value), null);
    }
    assert.equal(endpoint(' https://gw.example.test:8443/org/ '), 'https://gw.example.test:8443/org');
    assert.equal(endpoint('http://127.0.0.1:9012/'), 'http://127.0.0.1:9012');
    assert.equal(endpoint('http://gw.example.test:3000/'), 'http://gw.example.test:3000');
    assert.equal(endpoint('HTTP://192.168.10.2:9000/gateway/'), 'http://192.168.10.2:9000/gateway');
    assert.equal(endpoint('https://gw.example.test:3000'), 'https://gw.example.test:3000');
    for (const value of ['http:missing-slashes', 'http:///missing-host', 'http://key@example.test', 'http://example.test:90000', 'http://example.test/?api_key=secret', 'https://key@example.test', 'file:///tmp/a',
      'https://example.test/?token=sensitive', 'https://example.test/#fragment', 'not a url', '', undefined]) {
      assert.equal(endpoint(value), null);
    }
  });

  test('Gateway account prompts never carry keys, cancel without saving and require explicit policy acknowledgement', { skip: !isWin }, async t => {
    const fx = makeMultiFixture(t);
    const accountDir = path.join(fx.dir, 'separate');
    fs.mkdirSync(accountDir);
    const worker = startWorker(fx.env);
    t.after(() => worker.close());
    const args = { harnessId: 'agy', methodId: 'enterprise-gateway', accountDir, secret: 'dummy-never-echo' };
    const pending = worker.call('accountLogin', args);
    await waitFor(() => worker.notifications.some(n => n.method === 'gateway-enrollment'));
    const notification = worker.notifications.find(n => n.method === 'gateway-enrollment');
    assert.equal(JSON.stringify(notification).includes(args.secret), false);
    assert.equal((await worker.call('finishGatewayEnrollment', { id: 'wrong-id' })).result.ok, false);
    assert.equal((await worker.call('accountLogin', args)).result.error, 'busy');
    await worker.call('accountLoginCancel', { harnessId: 'agy', accountDir });
    assert.equal((await pending).result.error, 'cancelled');
    assert.equal((await worker.call('finishGatewayEnrollment', { id: notification.params.id })).result.ok, false);
    assert.deepEqual(fs.readdirSync(accountDir), []);
    assert.equal((await worker.call('accountLogin', { ...args, accountDir: undefined })).result.ok, false);
    assert.equal((await worker.call('accountLogin', { ...args, secret: ' ' })).result.error, 'invalid-secret');
    const retry = worker.call('accountLogin', args);
    await waitFor(() => worker.notifications.filter(n => n.method === 'gateway-enrollment').length === 2);
    const second = worker.notifications.filter(n => n.method === 'gateway-enrollment')[1];
    const bad = await worker.call('finishGatewayEnrollment', { id: second.params.id, url: 'https://name:dummy@example.test' });
    assert.equal(bad.result.error, 'invalid-address');
    await worker.call('finishGatewayEnrollment', { id: second.params.id, cancelled: true });
    assert.equal((await retry).result.error, 'cancelled');
    assert.deepEqual(fs.readdirSync(accountDir), []);
  });

  test('Windows protects Gateway credentials and binds ciphertext to the isolated account', { skip: !isWin }, async t => {
    const gateway = require(path.join(root, 'gateway-account.js'));
    const fx = makeMultiFixture(t);
    const dirs = ['one', 'two'].map(name => path.join(fx.dir, name));
    for (const dir of dirs) fs.mkdirSync(dir);
    const first = { name: 'A', url: 'https://gateway.example.test', key: 'dummy-only-for-credential-test' };
    const long = { ...first, url: 'https://' + 'a'.repeat(60) + '.' + 'b'.repeat(50) + '.example.test:8443' };
    assert.equal(gateway.accountStatus(long, false, []).identity.name.length, 80);
    await gateway.save(dirs[0], first);
    assert.deepEqual(await gateway.load(dirs[0]), first);
    assert.deepEqual(gateway.accountStatus(first, true, ['neon']).models, []);
    assert.deepEqual(gateway.accountStatus(first, false, ['neon']).models, ['neon']);
    const encrypted = fs.readFileSync(path.join(dirs[0], '.gemini', 'antigravity-cli', 'cindy-enterprise-gateway.dpapi'));
    assert.ok(!encrypted.includes(first.key));
    assert.ok(!encrypted.includes(first.url));
    fs.cpSync(dirs[0], dirs[1], { recursive: true });
    await assert.rejects(gateway.load(dirs[1]), /credential protection failed/);
    await gateway.save(dirs[1], { ...first, name: 'B', key: 'dummy-other' });
    assert.notEqual((await gateway.load(dirs[1])).key, (await gateway.load(dirs[0])).key);
  });

  test('Gateway requires the HTTP switch and an address-specific confirmation before probing or saving', { skip: !isWin }, async t => {
    const gateway = require(path.join(root, 'gateway-account.js'));
    const fx = makeMultiFixture(t);
    const dir = path.join(fx.dir, 'bound');
    fs.mkdirSync(dir);
    const origin = 'http://gateway.example.test:3000';
    const url = origin + '/team';
    const events = [];
    const enrollment = gateway.createEnrollment((method, params) => events.push(params), () => false);
    let count = 0;
    const login = enrollment.enroll(dir, 'test-only', async (_, profile) => {
      count++;
      assert.equal(profile.boundOrigin, origin);
      if (count === 1) return [];
      return [{ id: 'model-a' }];
    });
    t.after(() => enrollment.cancel(dir));
    const input = { id: events[0].id, url };
    assert.equal((await enrollment.finish(input)).error, 'http-disabled');
    const allow = { ...input, allowHttp: true };
    for (const changed of ['https://gateway.example.test:3000/team', 'http://other.example.test:3000/team', 'http://gateway.example.test:3001/team', origin + '/other']) {
      const first = await enrollment.finish(allow);
      assert.equal(first.error, 'confirm-http');
      assert.equal(first.origin, origin);
      assert.equal((await enrollment.finish({ ...allow, url: changed, confirmation: first.token })).error, 'bound-address');
      assert.equal((await enrollment.finish({ ...allow, confirmation: first.token })).error, 'bound-address');
    }
    assert.equal(count, 0);
    assert.equal(gateway.present(dir), false);
    const challenge = await enrollment.finish(allow);
    assert.equal((await enrollment.finish({ ...allow, confirmation: challenge.token })).error, 'catalog');
    assert.equal(count, 1);
    assert.equal((await enrollment.finish({ ...allow, url: 'https://other.example.test' })).error, 'bound-address');
    assert.equal((await enrollment.finish(allow)).ok, true);
    assert.equal(count, 2);
    assert.equal((await login).ok, true);
    assert.equal((await gateway.load(dir)).boundOrigin, origin);
    const retry = enrollment.enroll(dir, 'test-only', async () => { throw new Error('unexpected probe'); });
    await waitFor(() => events.length > 1);
    assert.equal((await enrollment.finish({ id: events.at(-1).id, url: origin + '/new' })).error, 'changed-account');
    enrollment.cancel(dir);
    assert.equal((await retry).error, 'cancelled');
  });

  test('Gateway policy-only storage also requires confirmation and never falls through to a probe', { skip: !isWin }, async t => {
    const gateway = require(path.join(root, 'gateway-account.js'));
    const fx = makeMultiFixture(t);
    const dir = path.join(fx.dir, 'managed');
    fs.mkdirSync(dir);
    let event;
    let managed = true;
    const enrollment = gateway.createEnrollment((_, params) => { event = params; }, () => managed);
    const login = enrollment.enroll(dir, 'managed-test', async () => { throw new Error('unexpected probe'); });
    t.after(() => enrollment.cancel(dir));
    const draft = { id: event.id, url: 'http://gateway.example.test:3000', allowHttp: true };
    assert.equal((await enrollment.finish(draft)).error, 'managed');
    draft.acknowledgedPolicy = true;
    const challenge = await enrollment.finish(draft);
    assert.equal(challenge.error, 'confirm-http');
    assert.equal(gateway.present(dir), false);
    managed = false;
    assert.equal((await enrollment.finish({ ...draft, confirmation: challenge.token })).error, 'managed');
    assert.equal(gateway.present(dir), false);
    managed = true;
    const confirmation = (await enrollment.finish(draft)).token;
    assert.equal((await enrollment.finish({ ...draft, confirmation })).ok, true);
    assert.deepEqual(await login, { ok: true, models: [] });
    assert.equal((await gateway.load(dir)).boundOrigin, draft.url);
  });

  test('legacy HTTP Gateway accounts stay offline until confirmed and HTTPS accounts remain usable', async () => {
    const { createGatewayCatalog } = require(path.join(root, 'gateway-catalog.js'));
    let probes = 0;
    const accounts = {
      revision: dir => dir, load: dir => ({ url: dir + '://gateway.example.test' }),
      accountStatus: () => ({ state: 'signed-in' }),
    };
    const catalog = createGatewayCatalog(accounts, () => false, async () => { probes++; return [{ id: 'a' }]; }, () => {});
    assert.deepEqual(await catalog.status('http'), { state: 'signed-out' });
    assert.equal(probes, 0);
    assert.deepEqual(await catalog.status('https'), { state: 'signed-in' });
    assert.equal(probes, 1);
  });

  test('main publishes Enterprise Gateway, asks for risk consent and cancels when denied', async () => {
    const calls = [];
    const forms = [];
    const confirmations = [];
    const puts = [];
    let listener;
    const ctx = vm.createContext({
      setTimeout, clearTimeout,
      cindy: {
        onHostMessage(cb) { listener = cb; },
        form: async form => {
          forms.push(form);
          assert.deepEqual(Array.from(form.fields, field => field.key), ['url', 'name', 'allowHttp']);
          assert.equal(form.fields[2].type, 'switch');
          return { ok: true, outcome: 'submit', values: { name: 'Team', allowHttp: true, url: forms.length === 1 ? 'invalid' : 'http://gateway.example.test:3000', extra: 'ignored' } };
        },
        confirm: async options => {
          confirmations.push(options);
          return { ok: true, confirmed: confirmations.length === 1 };
        },
        node: { request: async req => {
          calls.push(req);
          if (req.method === 'finishGatewayEnrollment') {
            if (req.params.url === 'invalid') return { ok: true, result: { ok: false, error: 'invalid-address' } };
            if (!req.params.confirmation && !req.params.cancelled && forms.length !== 3) {
              return { ok: true, result: { ok: false, error: 'confirm-http', origin: req.params.url, token: 'challenge' } };
            }
            if (forms.length === 2) return { ok: true, result: { ok: false, error: 'http-401' } };
            return { ok: true, result: { ok: true } };
          }
          return { ok: true, result: req.method === 'detect' ? { available: true, version: '1.5.30', gatewayAccounts: true } : {} };
        } },
      },
      fetch: async (url, init) => {
        if (url === '/harnesses') puts.push(JSON.parse(init.body).harnesses[0]);
        return { ok: true, json: async () => ({}) };
      },
    });
    vm.runInContext(fs.readFileSync(path.join(root, 'main.js'), 'utf8'), ctx);
    await waitFor(() => puts.length > 0);
    assert.deepEqual(puts[0].accounts.methods.map(m => m.id), ['oauth-personal', 'enterprise-gateway']);
    assert.equal(puts[0].accounts.methods[1].kind, 'secret');
    listener({ type: 'event', name: 'node-notification', method: 'gateway-enrollment', params: { id: 'request-1' } });
    await waitFor(() => calls.filter(req => req.method === 'finishGatewayEnrollment').length === 4, 5500);
    assert.equal(forms[0].values.allowHttp, false);
    assert.equal(confirmations.length, 1);
    assert.equal(confirmations[0].danger, true);
    assert.match(confirmations[0].body, /gateway.example.test:3000/);
    assert.equal(calls.some(req => req.params?.confirmation === 'challenge'), true);
    assert.match(forms[2].description, /401/);
    assert.equal(forms[2].values.url, 'http://gateway.example.test:3000');
    assert.match(forms[0].description, /HTTP/);
    assert.match(forms[1].description, /Invalid URL|地址无效/);
    assert.equal(forms[1].values.name, 'Team');
    assert.equal(forms[1].values.url, '');
    assert.deepEqual({ ...calls.findLast(req => req.method === 'finishGatewayEnrollment').params },
      { id: 'request-1', name: 'Team', url: 'http://gateway.example.test:3000', allowHttp: true, acknowledgedPolicy: false });
    listener({ type: 'event', name: 'node-notification', method: 'gateway-enrollment', params: { id: 'request-2' } });
    await waitFor(() => calls.some(req => req.params?.id === 'request-2' && req.params.cancelled));
    assert.equal(confirmations.length, 2);
    assert.equal(calls.some(req => req.params?.id === 'request-2' && req.params.confirmation), false);
  });

  test('worker signs in two isolated accounts independently, deduplicates same email via fingerprint, and reads per-account usage', async (t) => {
    const fx = makeMultiFixture(t);
    const acct1 = path.join(fx.dir, 'acct 1');
    const acct2 = path.join(fx.dir, 'acct-2');
    fs.mkdirSync(acct1, { recursive: true });
    fs.mkdirSync(acct2, { recursive: true });

    const worker = startWorker(fx.env);
    t.after(() => worker.close());

    // Initially default and both added accounts are signed out.
    assert.deepEqual((await worker.call('accountStatus', { harnessId: 'agy' })).result, { state: 'signed-out' });
    assert.deepEqual((await worker.call('accountStatus', { harnessId: 'agy', accountDir: acct1 })).result, { state: 'signed-out' });
    assert.deepEqual((await worker.call('accountStatus', { harnessId: 'agy', accountDir: acct2 })).result, { state: 'signed-out' });

    // Validation guards on accountLogin.
    assert.deepEqual((await worker.call('accountLogin', { harnessId: 'other', methodId: 'oauth-personal' })).result,
      { ok: false, error: 'unsupported' });
    assert.deepEqual((await worker.call('accountLogin', { harnessId: 'agy', methodId: 'api-key' })).result,
      { ok: false, error: 'unsupported' });
    assert.deepEqual((await worker.call('accountLogin', { harnessId: 'agy', methodId: 'oauth-personal', secret: 'nope' })).result,
      { ok: false, error: 'invalid-secret' });
    assert.equal((await worker.call('accountLogin', { harnessId: 'agy', accountDir: path.join(fx.dir, 'missing'), methodId: 'oauth-personal' })).result.ok, false);

    // Sign in Account 1 (default stays signed out!).
    fs.writeFileSync(fx.nextLoginFile, JSON.stringify({ email: 'one@example.test', tier: 'Google AI Ultra', remaining: 0.9 }));
    assert.deepEqual((await worker.call('accountLogin', { harnessId: 'agy', accountDir: acct1, methodId: 'oauth-personal' })).result, { ok: true });
    assert.ok(worker.notifications.some((n) => n.method === 'account-ready'), 'worker notifies main.js on account login');

    const statusDefault = (await worker.call('accountStatus', { harnessId: 'agy' })).result;
    const status1 = (await worker.call('accountStatus', { harnessId: 'agy', accountDir: acct1 })).result;
    assert.deepEqual(statusDefault, { state: 'signed-out' });
    assert.equal(status1.state, 'signed-in');
    assert.deepEqual(status1.identity, { email: 'one@example.test' });
    assert.equal(status1.plan, 'Google AI Ultra');
    assert.match(status1.fingerprint, /^[a-f0-9]{32}$/);

    // Sign in Account 2 with a DIFFERENT Google account.
    fs.writeFileSync(fx.nextLoginFile, JSON.stringify({ email: 'two@example.test', tier: 'Google AI Pro', remaining: 0.25 }));
    assert.deepEqual((await worker.call('accountLogin', { harnessId: 'agy', accountDir: acct2, methodId: 'oauth-personal' })).result, { ok: true });
    const status2 = (await worker.call('accountStatus', { harnessId: 'agy', accountDir: acct2 })).result;
    assert.equal(status2.state, 'signed-in');
    assert.deepEqual(status2.identity, { email: 'two@example.test' });
    assert.equal(status2.plan, 'Google AI Pro');
    assert.notEqual(status2.fingerprint, status1.fingerprint);

    // agy's original login names its account the same way, so Cindy can tell that one Google account is
    // both the original login and an added one (same fingerprint, whatever the letter case).
    fs.writeFileSync(fx.nextLoginFile, JSON.stringify({ email: 'One@Example.test' }));
    assert.equal((await worker.call('accountLogin', { harnessId: 'agy', methodId: 'oauth-personal' })).result.ok, true);
    const original = (await worker.call('accountStatus', { harnessId: 'agy' })).result;
    assert.equal(original.state, 'signed-in');
    assert.deepEqual(original.identity, { email: 'One@Example.test' });
    assert.equal(original.fingerprint, status1.fingerprint);
    assert.equal(JSON.stringify([original, status1, status2]).includes('secret-'), false, 'no credential leaves the worker');
    fs.rmSync(fx.defaultTokenFile);

    // Per-account usage reads distinct remaining quotas without leaking across accounts.
    const uDefault = (await worker.call('usage', { harnessId: 'agy' })).result;
    const u1 = (await worker.call('usage', { harnessId: 'agy', accountDir: acct1 })).result;
    const u2 = (await worker.call('usage', { harnessId: 'agy', accountDir: acct2 })).result;
    assert.equal(uDefault, null);
    assert.deepEqual(fs.readFileSync(fx.usageLog, 'utf8').trim().split('\n').map(line => JSON.parse(line).home), [acct1, acct2]);
    assert.equal(u1.windows[0].remainingPercent, 90);
    assert.equal(u2.windows[0].remainingPercent, 25);

    // listModels falls back to a signed-in added account when default login is signed out.
    const catalog = (await worker.call('listModels', {})).result;
    assert.equal(catalog.supported, true);
    assert.equal(catalog.defaultSignedOut, true);
    assert.equal(catalog.sessionId, undefined);
    assert.deepEqual(catalog.models.map((m) => m.id), ['gemini-4-neon']);
    assert.deepEqual(catalog.modes, ['default', 'plan']);

    // Verify agy acp launches for added accounts preserved real HOME while setting --gemini-dir and AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1.
    const launches = fs.readFileSync(fx.launchLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const acct1Launches = launches.filter((l) => l.geminiDir === path.join(acct1, '.gemini'));
    assert.ok(acct1Launches.length > 0);
    assert.ok(acct1Launches.every((l) => l.forceFile === true && l.home === fx.homeDir && l.appDataName === 'antigravity-cli'));
    const defaultLaunches = launches.filter((l) => l.geminiDir === null);
    assert.ok(defaultLaunches.every((l) => l.forceFile === false));

    // Each sign-in check had agy write its log to a private temporary file of its own, removed afterwards.
    const statusLogs = launches.filter((l) => l.args.includes('--log-file')).map((l) => l.args[l.args.indexOf('--log-file') + 1]);
    assert.ok(statusLogs.length >= 4);
    assert.equal(new Set(statusLogs).size, statusLogs.length);
    assert.ok(statusLogs.every((file) => path.basename(path.dirname(file)).startsWith('cindy-agy-status-')));
    await waitFor(() => statusLogs.every((file) => !fs.existsSync(path.dirname(file))), 8_000, 'status logs removed');
  });

  test('worker accountLoginCancel cancels a hanging sign-in for the matching account directory', async (t) => {
    const fx = makeMultiFixture(t, { FAKE_LOGIN_HANG: '1' });
    const acct = path.join(fx.dir, 'acct-cancel');
    fs.mkdirSync(acct, { recursive: true });
    const worker = startWorker(fx.env);
    t.after(() => worker.close());

    const pendingLogin = worker.call('accountLogin', { harnessId: 'agy', accountDir: acct, methodId: 'oauth-personal' });
    await waitFor(() => fs.existsSync(fx.pidFile), 4_000, 'agy started');
    // Cancelling another account dir does not cancel this one.
    await worker.call('accountLoginCancel', { harnessId: 'agy', accountDir: path.join(fx.dir, 'other') });
    assert.equal(fs.existsSync(fx.pidFile), true);
    // Cancelling the matching account dir settles the login as cancelled.
    assert.deepEqual((await worker.call('accountLoginCancel', { harnessId: 'agy', accountDir: acct })).result, { ok: true });
    assert.deepEqual((await pendingLogin).result, { ok: false, error: 'cancelled' });
  });

  test('agy-acp passes --gemini-dir + file token storage for --cindy-account-dir and classifies quota errors', async (t) => {
    const fx = makeMultiFixture(t, {
      FAKE_PROMPT_ERROR: JSON.stringify({ code: -32001, message: 'You have exhausted your quota on this model.' }),
    });
    const acct = path.join(fx.dir, 'acct-acp');
    fs.mkdirSync(acct, { recursive: true });
    const tokFile = tokenFileOf(acct);
    fs.mkdirSync(path.dirname(tokFile), { recursive: true });
    fs.writeFileSync(tokFile, JSON.stringify({ id_token_email: 'acp@example.test', tier_display_name: 'Google AI Pro' }));

    const child = spawn(process.execPath, [path.join(root, 'agy-acp.js'), '--cindy-account-dir', acct], {
      env: fx.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const responses = [];
    const rl = readline.createInterface({ input: child.stdout });
    rl.on('line', (line) => { if (line.trim()) responses.push(JSON.parse(line)); });

    const send = (obj) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\n');
    send({ id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {} } });
    await waitFor(() => responses.some((m) => m.id === 1), 4_000, 'initialize');
    send({ id: 2, method: 'session/new', params: { cwd: fx.dir, mcpServers: [] } });
    await waitFor(() => responses.some((m) => m.id === 2), 4_000, 'session/new');
    const sessionId = responses.find((m) => m.id === 2).result.sessionId;
    send({ id: 3, method: 'session/prompt', params: { sessionId, prompt: [{ type: 'text', text: 'hi' }] } });
    await waitFor(() => responses.some((m) => m.id === 3), 4_000, 'session/prompt');

    const promptResp = responses.find((m) => m.id === 3);
    assert.deepEqual(promptResp.error.data._meta.cindy, { kind: 'usage-limit' });

    child.stdin.end();
    await new Promise((resolve) => child.once('exit', resolve));
    rl.close();

    const launches = fs.readFileSync(fx.launchLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(launches[0].geminiDir, path.join(acct, '.gemini'));
    assert.equal(launches[0].forceFile, true);
    assert.equal(launches[0].home, fx.homeDir);
  });

  test('agy-acp exits 77 and refuses to fall back when --cindy-account-dir is missing or invalid', async (t) => {
    const fx = makeMultiFixture(t);
    const missing = path.join(fx.dir, 'does-not-exist');
    const child = spawn(process.execPath, [path.join(root, 'agy-acp.js'), '--cindy-account-dir', missing], {
      env: fx.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    const code = await new Promise((resolve) => child.once('exit', resolve));
    assert.equal(code, ACCOUNT_DIR_EXIT_CODE);
    assert.match(stderr, /refusing to fall back/i);
    assert.equal(fs.existsSync(fx.launchLog), false, 'agy was never launched');
  });

  test('remote-workspace mode honours --cindy-account-dir for both probe and agent and classifies auth errors', async (t) => {
    const fx = makeMultiFixture(t);
    const acct = path.join(fx.dir, 'acct-remote');
    fs.mkdirSync(acct, { recursive: true });
    // Leave acct signed out while default login is signed in to prove zero fallback!
    fs.writeFileSync(fx.defaultTokenFile, JSON.stringify({ id_token_email: 'default@example.test' }));

    const child = spawn(
      process.execPath,
      [path.join(root, 'agy-acp.js'), '--cindy-remote-workspace', '--cindy-guest-workspace', '--cindy-account-dir', acct],
      { env: fx.env, stdio: ['pipe', 'pipe', 'pipe'] },
    );
    const responses = [];
    const rl = readline.createInterface({ input: child.stdout });
    rl.on('line', (line) => { if (line.trim()) responses.push(JSON.parse(line)); });

    const send = (obj) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\n');
    send({ id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {} } });
    await waitFor(() => responses.some((m) => m.id === 1), 4_000, 'remote initialize');
    send({
      id: 2,
      method: 'session/new',
      params: { cwd: fx.dir, mcpServers: [{ name: 'cindy_exec', type: 'http', url: 'http://127.0.0.1:9999/mcp' }] },
    });
    await waitFor(() => responses.some((m) => m.id === 2), 4_000, 'remote session/new');

    const resp = responses.find((m) => m.id === 2);
    assert.equal(resp.error.code, -32000);
    assert.deepEqual(resp.error.data._meta.cindy, { kind: 'auth-required' });

    child.stdin.end();
    await new Promise((resolve) => child.once('exit', resolve));
    rl.close();

    const launches = fs.readFileSync(fx.launchLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(launches.length, 2, 'probe + restricted agent');
    assert.ok(launches.every((l) => l.geminiDir === path.join(acct, '.gemini') && l.forceFile === true));
    assert.ok(launches[1].args.includes('--agent') && launches[1].args.includes('cindy-remote'));
  });

  test('main.js publishes models from an added account on account-ready even when default is signed out, and updates method label on locale change', async () => {
    class Channel { constructor() { this.onmessage = null; } postMessage() {} }
    const puts = [];
    const hostListeners = [];
    let addedSignedIn = false;
    const context = vm.createContext({
      BroadcastChannel: Channel,
      setTimeout,
      clearTimeout,
      cindy: {
        request: async () => ({ ok: true, context: { locale: 'zh-CN', uiLocale: 'zh-CN' } }),
        node: {
          request: async (request) => {
            if (request.method === 'detect') return { ok: true, result: { available: true, version: '1.5.18' } };
            if (request.method === 'listModels') {
              if (!addedSignedIn) return { ok: true, result: { supported: false, reason: 'not-signed-in' } };
              return {
                ok: true,
                result: {
                  supported: true,
                  defaultSignedOut: true,
                  models: [{ id: 'gemini-4-neon', name: 'Gemini 4 Neon' }],
                  modes: ['default', 'plan'],
                  defaultMode: 'default',
                },
              };
            }
            return { ok: false };
          },
        },
        onHostMessage: (listener) => { hostListeners.push(listener); return () => {}; },
      },
      fetch: async (url, init) => {
        if (url === '/kv' && !init) return { ok: true, json: async () => ({}) };
        if (url === '/harnesses') puts.push(JSON.parse(init.body).harnesses[0]);
        return { ok: true, status: 200 };
      },
    });
    vm.runInContext(fs.readFileSync(path.join(root, 'main.js'), 'utf8'), context, { filename: 'main.js' });

    await waitFor(() => puts.length >= 1, 3_000, 'initial publish');
    assert.equal(puts[0].available, true);
    assert.deepEqual(puts[0].accounts, { methods: [{ id: 'oauth-personal', label: 'Google 账号', kind: 'browser' }] });

    // An added account signs in while default remains signed out -> worker emits account-ready -> models published.
    addedSignedIn = true;
    hostListeners[0]({ type: 'event', name: 'node-notification', method: 'account-ready', params: {} });
    await waitFor(() => puts.some((e) => e.models && e.models.length === 1), 3_000, 'models published after account-ready');
    assert.equal(puts.at(-1).available, true);
    assert.deepEqual(puts.at(-1).models, [{ id: 'gemini-4-neon', name: 'Gemini 4 Neon' }]);

    // Locale switch updates the account method label.
    hostListeners[0]({ type: 'host-context-changed', ok: true, context: { locale: 'en', uiLocale: 'en' } });
    await waitFor(() => puts.at(-1).accounts.methods[0].label === 'Google account', 3_000, 'locale updated method label');
  });

  // Why: account-ready used to join a listing already in flight. When that listing had started before the
  // sign-in and answered "not signed in", the new account's models were never read.
  test('main.js lists the models again when an account signs in while an older listing is still running', async () => {
    class Channel {
      static all = [];
      constructor(name) { this.name = name; this.onmessage = null; Channel.all.push(this); }
      postMessage(data) {
        const copy = JSON.parse(JSON.stringify(data));
        for (const other of Channel.all) {
          if (other !== this && other.name === this.name && other.onmessage) setTimeout(() => other.onmessage({ data: copy }), 0);
        }
      }
    }
    const puts = [];
    const nodeCalls = [];
    const hostListeners = [];
    let finishFirstListing = null;
    const context = vm.createContext({
      BroadcastChannel: Channel,
      setTimeout,
      clearTimeout,
      cindy: {
        request: async () => ({ ok: true, context: { locale: 'en', uiLocale: 'en' } }),
        node: {
          request: async (request) => {
            nodeCalls.push(request.method);
            if (request.method === 'detect') return { ok: true, result: { available: true, version: '1.5.18' } };
            if (request.method === 'listModels' && !finishFirstListing) {
              // The start-up listing began before any account was signed in and answers late.
              return new Promise((resolve) => {
                finishFirstListing = () => resolve({ ok: true, result: { supported: false, reason: 'not-signed-in' } });
              });
            }
            if (request.method === 'listModels') {
              return { ok: true, result: { supported: true, defaultSignedOut: true, models: [{ id: 'gemini-4-neon', name: 'Gemini 4 Neon' }] } };
            }
            return { ok: false };
          },
        },
        onHostMessage: (listener) => { hostListeners.push(listener); return () => {}; },
      },
      fetch: async (url, init) => {
        if (url === '/kv' && !init) return { ok: true, json: async () => ({}) };
        if (url === '/harnesses') puts.push(JSON.parse(init.body).harnesses[0]);
        return { ok: true, status: 200 };
      },
    });
    vm.runInContext(fs.readFileSync(path.join(root, 'main.js'), 'utf8'), context, { filename: 'main.js' });
    await waitFor(() => finishFirstListing, 3_000, 'start-up listing in flight');

    // The account signs in while that listing is still running; only then does the listing answer.
    hostListeners[0]({ type: 'event', name: 'node-notification', method: 'account-ready', params: {} });
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(nodeCalls.filter((method) => method === 'listModels').length, 1, 'no second listing joins the one in flight');
    finishFirstListing();
    await waitFor(() => puts.some((entry) => entry.models && entry.models.length === 1), 3_000, 'models listed again after the stale answer');
    assert.equal(nodeCalls.filter((method) => method === 'listModels').length, 2);
    assert.deepEqual(puts.at(-1).models, [{ id: 'gemini-4-neon', name: 'Gemini 4 Neon' }]);

    // The settings page learns from the next check that an account is signed in, and is offered no account action.
    const page = new Channel('cindy-antigravity-acp');
    const received = [];
    page.onmessage = (event) => received.push(event.data);
    page.postMessage({ type: 'detect-request', reqId: 'r1' });
    page.postMessage({ type: 'account-request', reqId: 'a1', op: 'logout' });
    page.postMessage({ type: 'harness-usage-request' });
    await waitFor(() => received.some((message) => message.type === 'detect-result'), 3_000, 'detect result');
    await new Promise((resolve) => setTimeout(resolve, 30));
    const snapshot = received.find((message) => message.type === 'detect-result').snapshot;
    assert.equal(snapshot.signInRequired, false);
    assert.equal(snapshot.account, undefined);
    assert.deepEqual(received.filter((message) => /^account-|^harness-usage/.test(message.type)), []);
    assert.ok(!nodeCalls.some((method) => ['login', 'logout', 'cancelLogin', 'account', 'usage'].includes(method)));
  });

  test('isolation guard aborts login before overwriting default keyring when agy ignores file storage', async (t) => {
    const fx = makeMultiFixture(t, { FAKE_IGNORE_FILE_STORAGE: '1' });
    const originalDefault = JSON.stringify({ id_token_email: 'default@example.test', tier_display_name: 'Google AI Ultra' });
    fs.writeFileSync(fx.defaultTokenFile, originalDefault);
    fs.writeFileSync(fx.nextLoginFile, JSON.stringify({ email: 'new@example.test', tier: 'Google AI Pro' }));
    const acct = path.join(fx.dir, 'acct-ignored');
    fs.mkdirSync(acct, { recursive: true });

    const worker = startWorker(fx.env);
    t.after(() => worker.close());

    // Pre-login probe catches that the empty isolated directory sees the default login, and aborts before authenticate.
    const loginResult = (await worker.call('accountLogin', { harnessId: 'agy', accountDir: acct, methodId: 'oauth-personal' })).result;
    assert.equal(loginResult.ok, false);
    assert.equal(loginResult.error, 'failed');
    assert.match(loginResult.message, /ignored isolated account storage/i);
    assert.equal(fs.readFileSync(fx.defaultTokenFile, 'utf8'), originalDefault, 'default keyring login was not overwritten');
    assert.equal(worker.notifications.some((n) => n.method === 'account-ready'), false);

    // accountStatus and usage refuse to attribute the default login or quota to an isolated dir with no isolated store files.
    assert.deepEqual((await worker.call('accountStatus', { harnessId: 'agy', accountDir: acct })).result, { state: 'signed-out' });
    assert.equal((await worker.call('usage', { harnessId: 'agy', accountDir: acct })).result, null);
  });

  test('isolation guard rejects login when default was signed out and agy writes outside accountDir', async (t) => {
    // Even if agy writes a decoy file in appDataDir, the post-login empty-dir probe catches global keyring leakage.
    const fx = makeMultiFixture(t, { FAKE_IGNORE_FILE_STORAGE: '1', FAKE_WRITE_DECOY_ON_AUTH: '1' });
    fs.writeFileSync(fx.nextLoginFile, JSON.stringify({ email: 'leaked@example.test', tier: 'Google AI Pro' }));
    const acct = path.join(fx.dir, 'acct-leaked');
    fs.mkdirSync(acct, { recursive: true });

    const worker = startWorker(fx.env);
    t.after(() => worker.close());

    const loginResult = (await worker.call('accountLogin', { harnessId: 'agy', accountDir: acct, methodId: 'oauth-personal' })).result;
    assert.equal(loginResult.ok, false);
    assert.equal(loginResult.error, 'failed');
    assert.match(loginResult.message, /leaked the sign-in outside/i);
    assert.equal(worker.notifications.some((n) => n.method === 'account-ready'), false);
  });

  test('isolation guard rejects login when agy writes no sign-in file into accountDir', async (t) => {
    const fx = makeMultiFixture(t, { FAKE_IGNORE_FILE_STORAGE: '1' });
    fs.writeFileSync(fx.nextLoginFile, JSON.stringify({ email: 'nofile@example.test', tier: 'Google AI Pro' }));
    const acct = path.join(fx.dir, 'acct-nofile');
    fs.mkdirSync(acct, { recursive: true });

    const worker = startWorker(fx.env);
    t.after(() => worker.close());

    const loginResult = (await worker.call('accountLogin', { harnessId: 'agy', accountDir: acct, methodId: 'oauth-personal' })).result;
    assert.equal(loginResult.ok, false);
    assert.equal(loginResult.error, 'failed');
    assert.match(loginResult.message, /did not store the sign-in inside the isolated account directory/i);
  });

  test('agy-acp and remote-workspace block leaked session/new on empty accountDir when agy falls back to default login', async (t) => {
    const fx = makeMultiFixture(t, { FAKE_IGNORE_FILE_STORAGE: '1' });
    fs.writeFileSync(fx.defaultTokenFile, JSON.stringify({ id_token_email: 'default@example.test', tier_display_name: 'Google AI Ultra' }));

    for (const extraArgs of [[], ['--cindy-remote-workspace']]) {
      const acct = path.join(fx.dir, extraArgs.length ? 'acct-leak-remote' : 'acct-leak-local');
      fs.mkdirSync(acct, { recursive: true });
      const child = spawn(process.execPath, [path.join(root, 'agy-acp.js'), ...extraArgs, '--cindy-account-dir', acct], {
        env: fx.env,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const exited = new Promise((resolve) => child.once('exit', resolve));
      const responses = [];
      let stderr = '';
      child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
      const rl = readline.createInterface({ input: child.stdout });
      rl.on('line', (line) => { if (line.trim()) responses.push(JSON.parse(line)); });

      const send = (obj) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\n');
      send({ id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {} } });
      await waitFor(() => responses.some((m) => m.id === 1), 4_000, 'initialize');
      send({
        id: 2,
        method: 'session/new',
        params: {
          cwd: fx.dir,
          mcpServers: extraArgs.length ? [{ name: 'cindy_exec', type: 'http', url: 'http://127.0.0.1:9999/mcp' }] : [],
        },
      });
      await waitFor(() => responses.some((m) => m.id === 2), 4_000, 'blocked session/new');

      const resp = responses.find((m) => m.id === 2);
      assert.equal(resp.result, undefined, 'leaked session result must never reach Cindy');
      assert.equal(resp.error.code, -32000);
      assert.deepEqual(resp.error.data._meta.cindy, { kind: 'auth-required' });

      await exited;
      rl.close();
      assert.match(stderr, /without isolated sign-in files/i);
    }
  });

  // Reviewer request on #406: once the check after a sign-in cannot prove the added account signed in on its own,
  // status, usage and tasks must refuse it until a later sign-in passes the check.
  for (const scenario of [
    {
      name: 'the check shows agy kept the sign-in outside the account directory',
      env: { FAKE_IGNORE_FILE_STORAGE: '1', FAKE_WRITE_DECOY_ON_AUTH: '1' },
      message: /leaked the sign-in outside/i,
    },
    {
      name: 'the check cannot reach a verdict',
      env: { FAKE_ISOLATION_PROBE_ERROR: '1' },
      message: /isolation check unavailable/i,
    },
  ]) {
    test(`after a sign-in whose isolation check fails (${scenario.name}), status, usage and tasks refuse the account until it signs in again`, async (t) => {
      const fx = makeMultiFixture(t, scenario.env);
      fs.writeFileSync(fx.nextLoginFile, JSON.stringify({ email: 'unproven@example.test', tier: 'Google AI Pro', remaining: 0.4 }));
      const acct = path.join(fx.dir, 'acct-unproven');
      fs.mkdirSync(acct, { recursive: true });

      const worker = startWorker(fx.env);
      t.after(() => worker.close());
      const login = (await worker.call('accountLogin', { harnessId: 'agy', accountDir: acct, methodId: 'oauth-personal' })).result;
      assert.equal(login.ok, false);
      assert.equal(login.error, 'failed');
      assert.match(login.message, scenario.message);
      assert.equal(worker.notifications.some((n) => n.method === 'account-ready'), false);
      // agy did leave a non-empty file in the account directory, so the file check alone would pass.
      assert.ok(fs.readdirSync(path.join(acct, '.gemini', 'antigravity-cli')).length > 0);

      // Status: signed out, without asking agy (it could answer for another account).
      const launchesBefore = fs.existsSync(fx.launchLog) ? fs.readFileSync(fx.launchLog, 'utf8') : '';
      assert.deepEqual((await worker.call('accountStatus', { harnessId: 'agy', accountDir: acct })).result, { state: 'signed-out' });
      const launchesAfter = fs.existsSync(fx.launchLog) ? fs.readFileSync(fx.launchLog, 'utf8') : '';
      assert.equal(launchesAfter, launchesBefore, 'accountStatus started no agy for the unproven account');

      // Usage: none, and agy's /usage never ran with the account's directory as HOME.
      assert.equal((await worker.call('usage', { harnessId: 'agy', accountDir: acct })).result, null);
      const usageRuns = fs.existsSync(fx.usageLog)
        ? fs.readFileSync(fx.usageLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
        : [];
      assert.equal(usageRuns.some((run) => run.home === acct), false);

      // Tasks, local and remote: the session never opens, Cindy is told to sign the account in again.
      for (const extraArgs of [[], ['--cindy-remote-workspace']]) {
        const { response, stderr } = await openTaskSession(fx.env, fx.dir, acct, extraArgs);
        assert.equal(response.result, undefined, `session result must not reach Cindy (${extraArgs.join(' ') || 'local'})`);
        assert.equal(response.error.code, -32000);
        assert.deepEqual(response.error.data._meta.cindy, { kind: 'auth-required' });
        assert.match(stderr, /has not passed the isolated sign-in check/i);
      }
      await worker.close();

      // A later sign-in whose check passes makes the account usable again.
      const fixed = envWithout(fx.env, ...Object.keys(scenario.env));
      fs.writeFileSync(fx.nextLoginFile, JSON.stringify({ email: 'again@example.test', tier: 'Google AI Pro', remaining: 0.4 }));
      const again = startWorker(fixed);
      t.after(() => again.close());
      assert.deepEqual((await again.call('accountLogin', { harnessId: 'agy', accountDir: acct, methodId: 'oauth-personal' })).result, { ok: true });
      const status = (await again.call('accountStatus', { harnessId: 'agy', accountDir: acct })).result;
      assert.equal(status.state, 'signed-in');
      assert.deepEqual(status.identity, { email: 'again@example.test' });
      assert.equal((await again.call('usage', { harnessId: 'agy', accountDir: acct })).result.windows[0].remainingPercent, 40);
      const { response } = await openTaskSession(fixed, fx.dir, acct);
      assert.equal(response.error, undefined);
      assert.equal(response.result.sessionId, 'sess-again@example.test');
    });
  }

  test('cancelling a new sign-in of a verified account before agy finishes it keeps the account usable', async (t) => {
    const fx = makeMultiFixture(t);
    fs.writeFileSync(fx.nextLoginFile, JSON.stringify({ email: 'kept@example.test', tier: 'Google AI Pro', remaining: 0.5 }));
    const acct = path.join(fx.dir, 'acct-kept');
    fs.mkdirSync(acct, { recursive: true });
    const worker = startWorker(fx.env);
    t.after(() => worker.close());
    assert.deepEqual((await worker.call('accountLogin', { harnessId: 'agy', accountDir: acct, methodId: 'oauth-personal' })).result, { ok: true });
    await worker.close();

    const hanging = startWorker({ ...fx.env, FAKE_LOGIN_HANG: '1' });
    t.after(() => hanging.close());
    const pendingLogin = hanging.call('accountLogin', { harnessId: 'agy', accountDir: acct, methodId: 'oauth-personal' });
    // While agy may be changing the sign-in, the account is not used.
    await waitFor(() => fs.existsSync(path.join(acct, 'cindy-isolation-unverified')), 8_000, 'sign-in in progress');
    assert.deepEqual((await hanging.call('accountStatus', { harnessId: 'agy', accountDir: acct })).result, { state: 'signed-out' });
    assert.deepEqual((await hanging.call('accountLoginCancel', { harnessId: 'agy', accountDir: acct })).result, { ok: true });
    assert.deepEqual((await pendingLogin).result, { ok: false, error: 'cancelled' });

    // agy changed nothing in the directory: the earlier, verified sign-in is used again.
    assert.equal(fs.existsSync(path.join(acct, 'cindy-isolation-unverified')), false);
    const status = (await hanging.call('accountStatus', { harnessId: 'agy', accountDir: acct })).result;
    assert.equal(status.state, 'signed-in');
    assert.deepEqual(status.identity, { email: 'kept@example.test' });
  });

  // Why: remote and shared tasks for added accounts used to fall back to `--agent cindy-remote`
  // (4x Gemini quota on agy 1.5.17+) because the empty isolated `--gemini-dir` replaced the
  // account directory holding the file-based token. Linking `antigravity-cli` and keeping `config/`
  // empty (with `.migrated`) runs added accounts under the default agent with hooks while keeping
  // file-based sign-in and global config isolation intact.
  test('added account remote and guest tasks on agy 1.5.19 run under the default agent with linked app data and isolated config', async (t) => {
    const fx = makeMultiFixture(t, { FAKE_AGY_VERSION: '1.5.19' });
    const acct = path.join(fx.dir, 'acct-remote-hooks');
    const tokFile = tokenFileOf(acct);
    fs.mkdirSync(path.dirname(tokFile), { recursive: true });
    const tokenBody = JSON.stringify({ id_token_email: 'added-remote@example.test', tier_display_name: 'Google AI Pro' });
    fs.writeFileSync(tokFile, tokenBody, { mode: 0o600 });
    fs.mkdirSync(path.join(acct, '.gemini', 'config'), { recursive: true });
    fs.writeFileSync(path.join(acct, '.gemini', 'config', 'mcp_config.json'), '{"mcpServers":{"host":{}}}');

    for (const extraArgs of [['--cindy-remote-workspace'], ['--cindy-remote-workspace', '--cindy-guest-workspace']]) {
      fs.rmSync(fx.launchLog, { force: true });
      const child = spawn(process.execPath, [path.join(root, 'agy-acp.js'), ...extraArgs, '--cindy-account-dir', acct], {
        env: fx.env,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const exited = new Promise((resolve) => child.once('exit', resolve));
      const responses = [];
      let stderr = '';
      child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
      const rl = readline.createInterface({ input: child.stdout });
      rl.on('line', (line) => { if (line.trim()) responses.push(JSON.parse(line)); });
      const send = (obj) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\n');

      send({ id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {} } });
      await waitFor(() => responses.some((m) => m.id === 1), 6_000, 'initialize');
      if (extraArgs.includes('--cindy-guest-workspace')) {
        send({ id: 9, method: 'session/list', params: {} });
        await waitFor(() => responses.some((m) => m.id === 9), 4_000, 'guest session/list refusal');
        assert.equal(responses.find((m) => m.id === 9).error.code, -32601);
      }
      send({
        id: 2,
        method: 'session/new',
        params: {
          cwd: '/shadow/p',
          mcpServers: [{ name: 'cindy_exec', type: 'http', url: 'http://127.0.0.1:9999/mcp' }],
        },
      });
      await waitFor(() => responses.some((m) => m.id === 2), 8_000, 'session/new');
      const opened = responses.find((m) => m.id === 2);
      assert.equal(opened.error, undefined, `session/new failed: ${JSON.stringify(opened.error)}; stderr=${stderr}`);
      assert.equal(opened.result.sessionId, 'sess-added-remote@example.test');

      send({ id: 3, method: 'session/prompt', params: { sessionId: opened.result.sessionId, prompt: [{ type: 'text', text: 'hi' }] } });
      await waitFor(() => responses.some((m) => m.id === 3), 8_000, 'session/prompt');
      assert.deepEqual(responses.find((m) => m.id === 3).result, { stopReason: 'end_turn' });

      child.stdin.end();
      const code = await exited;
      rl.close();
      assert.equal(code, 0, `stderr=${stderr}`);

      const launches = fs.readFileSync(fx.launchLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      const sessionLaunch = launches.at(-1);
      assert.equal(sessionLaunch.forceFile, true, 'added account still forces file token storage');
      assert.equal(sessionLaunch.args.includes('--agent'), false, 'default agent (not --agent cindy-remote)');
      assert.equal(sessionLaunch.args.filter((a) => a === '--gemini-dir').length, 1, 'exactly one --gemini-dir flag');
      assert.equal(sessionLaunch.geminiDirInCwd, true, '--gemini-dir points inside the private launch directory');
      assert.equal(sessionLaunch.appDataName, 'antigravity-cli');
      assert.equal(sessionLaunch.hasHooks, true);
      assert.equal(sessionLaunch.migratedMarker, true);
      assert.equal(sessionLaunch.hostGlobalMcp, false);
      assert.equal(sessionLaunch.appDataLink, true);
      assert.equal(fs.existsSync(sessionLaunch.cwd), false, 'private launch directory removed on exit');
      assert.equal(fs.readFileSync(tokFile, 'utf8'), tokenBody, 'account token file preserved after launch cleanup');
    }
  });

  // Why: headless Linux hosts (e.g., cloud VMs) and SSH sessions on macOS/Windows store the default
  // account's token in `~/.gemini/antigravity-cli/antigravity-oauth-token`. Linking `antigravity-cli`
  // lets those environments authenticate under the default agent while still isolating `~/.gemini/config/`.
  test('default account using file-based token storage (Linux/SSH) authenticates in remote default-agent mode', async (t) => {
    const fx = makeMultiFixture(t, { FAKE_AGY_VERSION: '1.5.19', AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' });
    const homeAppData = path.join(fx.homeDir, '.gemini', 'antigravity-cli');
    const homeTok = path.join(homeAppData, 'antigravity-oauth-token');
    fs.mkdirSync(homeAppData, { recursive: true });
    const tokenBody = JSON.stringify({ id_token_email: 'ssh-default@example.test', tier_display_name: 'Google AI Ultra' });
    fs.writeFileSync(homeTok, tokenBody, { mode: 0o600 });
    fs.mkdirSync(path.join(fx.homeDir, '.gemini', 'config'), { recursive: true });
    fs.writeFileSync(path.join(fx.homeDir, '.gemini', 'config', 'mcp_config.json'), '{"mcpServers":{"host":{}}}');

    const child = spawn(process.execPath, [path.join(root, 'agy-acp.js'), '--cindy-remote-workspace'], {
      env: fx.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const exited = new Promise((resolve) => child.once('exit', resolve));
    const responses = [];
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    const rl = readline.createInterface({ input: child.stdout });
    rl.on('line', (line) => { if (line.trim()) responses.push(JSON.parse(line)); });
    const send = (obj) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\n');

    send({ id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {} } });
    await waitFor(() => responses.some((m) => m.id === 1), 6_000, 'initialize');
    send({
      id: 2,
      method: 'session/new',
      params: { cwd: '/shadow/p', mcpServers: [{ name: 'cindy_exec', type: 'http', url: 'http://127.0.0.1:9999/mcp' }] },
    });
    await waitFor(() => responses.some((m) => m.id === 2), 8_000, 'session/new');
    const opened = responses.find((m) => m.id === 2);
    assert.equal(opened.error, undefined, `session/new failed: ${JSON.stringify(opened.error)}; stderr=${stderr}`);
    assert.equal(opened.result.sessionId, 'sess-ssh-default@example.test');
    send({ id: 3, method: 'session/prompt', params: { sessionId: opened.result.sessionId, prompt: [{ type: 'text', text: 'hi' }] } });
    await waitFor(() => responses.some((m) => m.id === 3), 8_000, 'session/prompt');
    assert.deepEqual(responses.find((m) => m.id === 3).result, { stopReason: 'end_turn' });
    child.stdin.end();
    assert.equal(await exited, 0);
    rl.close();

    const sessionLaunch = fs.readFileSync(fx.launchLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).at(-1);
    assert.equal(sessionLaunch.args.includes('--agent'), false);
    assert.equal(sessionLaunch.geminiDirInCwd, true, '--gemini-dir points inside the private launch directory');
    assert.equal(sessionLaunch.migratedMarker, true);
    assert.equal(sessionLaunch.hostGlobalMcp, false);
    assert.equal(sessionLaunch.appDataLink, true);
    assert.equal(fs.existsSync(sessionLaunch.cwd), false);
    assert.equal(fs.readFileSync(homeTok, 'utf8'), tokenBody);
  });

  test('added account isolation guard still blocks leaked session/new in remote default-agent mode (agy 1.5.19)', async (t) => {
    const fx = makeMultiFixture(t, { FAKE_AGY_VERSION: '1.5.19', FAKE_IGNORE_FILE_STORAGE: '1' });
    fs.writeFileSync(fx.defaultTokenFile, JSON.stringify({ id_token_email: 'default@example.test', tier_display_name: 'Google AI Ultra' }));
    const acct = path.join(fx.dir, 'acct-leak-hooked');
    fs.mkdirSync(acct, { recursive: true });

    const { response, stderr } = await openTaskSession(fx.env, '/shadow/p', acct, ['--cindy-remote-workspace']);
    assert.equal(response.result, undefined, 'leaked session result must never reach Cindy');
    assert.equal(response.error.code, -32000);
    assert.deepEqual(response.error.data._meta.cindy, { kind: 'auth-required' });
    assert.match(stderr, /without isolated sign-in files/i);
  });

  test('spawnAgy keeps strict --gemini-dir and accountDir validation when isolatedGeminiDir is combined with accountDir', async (t) => {
    const { ACP_ARGS, spawnAgy } = require(path.join(root, 'resolve-agy.js'));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-spawn-check-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const acct = path.join(dir, 'acct');
    const launch = path.join(dir, 'launch');
    fs.mkdirSync(acct, { recursive: true });
    fs.mkdirSync(launch, { recursive: true });

    assert.throws(
      () => spawnAgy('/bin/true', [...ACP_ARGS, '--gemini-dir', path.join(launch, '.gemini')], {
        cwd: launch,
        accountDir: 'relative/path',
        isolatedGeminiDir: path.join(launch, '.gemini'),
      }),
      { code: 'INVALID_ACCOUNT_DIR' },
    );
    assert.throws(
      () => spawnAgy('/bin/true', [...ACP_ARGS, '--gemini-dir', path.join(acct, '.gemini')], {
        cwd: launch,
        accountDir: acct,
        isolatedGeminiDir: path.join(launch, '.gemini'),
      }),
      /non-constant argument/,
    );
    assert.throws(
      () => spawnAgy('/bin/true', [...ACP_ARGS, '--gemini-dir', path.join(dir, 'other', '.gemini')], {
        cwd: launch,
        accountDir: acct,
        isolatedGeminiDir: path.join(dir, 'other', '.gemini'),
      }),
      /Invalid isolated Gemini directory/,
    );
  });
});

test('Gateway ignores late catalog probes after enrollment or a CLI change', async () => {
  const { createGatewayCatalog } = require(path.join(root, 'gateway-catalog.js'));
  const accounts = { revision: () => 'same', load: () => ({}), accountStatus: (_, blocked, models) => ({ blocked, models }) };
  const probes = [];
  const probe = () => new Promise(resolve => probes.push(resolve));
  let ready = 0;
  const catalog = createGatewayCatalog(accounts, () => false, probe, () => ready++);
  const old = catalog.status('a');
  assert.equal(catalog.status('a'), old);
  await waitFor(() => probes.length === 1);
  catalog.enrolled('a', [{ id: 'current' }]);
  probes.shift()([{ id: 'expired' }]);
  assert.equal(await old, null);
  assert.deepEqual((await catalog.status('a')).models, ['current']);
  assert.equal(ready, 1);
  const before = catalog.status('b');
  await waitFor(() => probes.length === 1);
  catalog.clear();
  const after = catalog.status('b');
  probes.shift()([{ id: 'old-cli' }]);
  assert.equal(await before, null);
  assert.equal(catalog.status('b'), after);
  probes.shift()([{ id: 'new-cli' }]);
  assert.deepEqual((await after).models, ['new-cli']);
  assert.deepEqual(catalog.merge(null).models, [{ id: 'new-cli' }]);
  assert.equal(ready, 2);
});

test('Gateway drops expired, failed and unreadable catalogs without losing other accounts', async () => {
  const { createGatewayCatalog } = require(path.join(root, 'gateway-catalog.js'));
  let time = 0;
  let broken = false;
  const accounts = {
    revision(dir) {
      if (broken && dir === 'b') throw new Error('unreadable');
      return dir;
    },
    load: () => ({}),
    accountStatus: (_, blocked, models) => ({ blocked, models }),
  };
  const catalog = createGatewayCatalog(accounts, () => false, async () => { throw new Error('offline'); }, () => {}, () => time);
  catalog.enrolled('a', [{ id: 'expired' }]);
  time = 61000;
  catalog.enrolled('b', [{ id: 'broken' }]);
  catalog.enrolled('c', [{ id: 'current' }]);
  broken = true;
  assert.equal(await catalog.status('a'), null);
  const result = catalog.merge({ supported: true, error: 'list-failed' });
  assert.deepEqual(result, { supported: true, defaultSignedOut: true, models: [{ id: 'current' }] });
  time += 61000;
  assert.equal(catalog.merge(null), null);
});

test('Gateway clean account opens a real bridge session without an OAuth storage file', { skip: !isWin }, async t => {
  const fx = makeMultiFixture(t, { FAKE_GATEWAY_ONLY: '1' });
  fx.env.ProgramData = fx.dir;
  const dir = path.join(fx.dir, 'gateway-only');
  fs.mkdirSync(dir);
  const gateway = require(path.join(root, 'gateway-account.js'));
  await gateway.save(dir, { url: 'https://gw.example.test', name: 'Office', key: 'fixture' });
  const child = spawn(process.execPath, [path.join(root, 'agy-acp.js'), '--cindy-account-dir', dir], { env: fx.env });
  t.after(() => child.stdin.end());
  const responses = [];
  readline.createInterface({ input: child.stdout }).on('line', line => responses.push(JSON.parse(line)));
  async function rpc(id, method, params) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    await waitFor(() => responses.some(m => m.id === id), 8000, method);
    return responses.find(m => m.id === id).result;
  }
  await rpc(1, 'initialize', { protocolVersion: 1, clientCapabilities: {} });
  const session = await rpc(2, 'session/new', { cwd: fx.dir, mcpServers: [] });
  assert.equal(session?.sessionId, 'sess-gateway');
  const end = await rpc(3, 'session/prompt', { sessionId: session.sessionId, prompt: [{ type: 'text', text: 'hi' }] });
  assert.equal(end.stopReason, 'end_turn');
  assert.equal(fs.existsSync(tokenFileOf(dir)), false);
});

test('Gateway keeps validated discovery through long logs and repeated auth but rejects later account changes', t => {
  const fx = makeMultiFixture(t);
  const taskLog = path.join(fx.dir, 'task.log');
  const gatewayUrl = 'http://127.0.0.1:4242';
  const auth = 'I1214 12:00:00.000001  12 auth.go:187] ChainedAuth: authenticated via gateway (effective: gateway)\n';
  const discovery = 'I1214 12:00:00.000002  17 model_discovery.go:155] [ModelConfig] Resolving models from Tier 3 (Gateway discovery at ' + gatewayUrl + ', wireProtocol: genai)\n';
  fs.writeFileSync(taskLog, auth + discovery + 'other\n'.repeat(50000));
  const relay = accountErrorRelay(Date.now, { taskLog, gatewayUrl });
  function open(method) {
    relay.request({ jsonrpc: '2.0', id: 1, method, params: {} });
    return relay.response({ jsonrpc: '2.0', id: 1, result: { sessionId: 'one' } });
  }
  assert.ok(open('session/new').result);
  fs.appendFileSync(taskLog, auth);
  assert.ok(open('session/load').result);
  fs.appendFileSync(taskLog, auth.replace('effective: gateway', 'effective: consumer') + 'other\n'.repeat(50000) + auth);
  assert.ok(open('session/resume').error);
});

test('Gateway forwards bounded errors, preserves retry and length, and redacts credentials', async t => {
  const { openGatewayTransport } = require(path.join(root, 'gateway-transport.js'));
  const secret = 'fixture-upstream-only';
  let size;
  const server = http.createServer((req, res) => {
    size = req.headers['content-length'];
    req.resume();
    res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '45', 'Set-Cookie': 'private' });
    res.end(JSON.stringify({ error: { message: 'Quota exhausted ' + secret, extra: 'private', status: 'RESOURCE_EXHAUSTED' } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port;
  const relay = await openGatewayTransport({ url, key: secret, boundOrigin: url });
  t.after(() => relay.close());
  const response = await fetch(relay.account.url + '/v1beta/models/test:generateContent', {
    method: 'POST', headers: { authorization: 'Bearer ' + relay.account.key }, body: '{}',
  });
  assert.equal(size, '2');
  assert.equal(response.status, 429);
  assert.equal(response.headers.get('retry-after'), '45');
  assert.equal(response.headers.has('set-cookie'), false);
  const body = await response.text();
  assert.ok(!body.includes(secret) && !body.includes('private'));
  assert.match(body, /QUOTA_EXHAUSTED/);
  assert.match(body, /retry after 45 seconds/i);
});

test('Gateway keeps modes and reasoning on a fresh worker without persisting login details', { skip: !isWin }, async t => {
  const fx = makeMultiFixture(t, { FAKE_GATEWAY_ONLY: '1' });
  fx.env.ProgramData = fx.dir;
  const dir = path.join(fx.dir, 'gw-cold');
  fs.mkdirSync(dir);
  await require(path.join(root, 'gateway-account.js')).save(dir, { url: 'https://office.example.test', name: 'Office', key: 'fixture-only' });
  const first = startWorker(fx.env);
  let catalogs;
  try {
    const status = await first.call('accountStatus', { harnessId: 'agy', accountDir: dir });
    assert.equal(status.result?.state, 'signed-in');
    catalogs = (await first.call('listModels', {})).result.gatewayCatalogs;
    assert.equal(catalogs.length, 1);
    assert.doesNotMatch(JSON.stringify(catalogs), /office\.example|gw-cold|fixture-only|fingerprint|sessionId/i);
  } finally { await first.close(); }
  const next = startWorker(fx.env);
  t.after(() => next.close());
  const restored = (await next.call('listModels', { gatewayCatalogs: catalogs })).result;
  assert.equal(restored.supported, true);
  assert.deepEqual(restored.modes, ['default', 'plan']);
  assert.equal(restored.defaultMode, 'default');
  assert.equal(restored.models[0].id, 'gemini-4-neon');
  assert.deepEqual(restored.models[0].efforts, ['low', 'high']);
  assert.equal(restored.models[0].defaultEffort, 'high');
});

test('Gateway repair requires confirmation and preserves damaged data on validation failure', { skip: !isWin }, async t => {
  const gateway = require(path.join(root, 'gateway-account.js'));
  const fx = makeMultiFixture(t);
  fx.env.ProgramData = fx.dir;
  const dir = path.join(fx.dir, 'repair');
  const file = path.join(dir, '.gemini', 'antigravity-cli', 'cindy-enterprise-gateway.dpapi');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'broken');
  const events = [];
  const enrollment = gateway.createEnrollment((method, params) => events.push(params), () => false);
  let probes = 0;
  const login = enrollment.enroll(dir, 'replacement', async () => ++probes === 1 ? [] : [{ id: 'model' }]);
  t.after(() => enrollment.cancel(dir));
  await waitFor(() => events.length > 0, 5000);
  assert.equal(events[0].repair, true);
  const draft = { id: events[0].id, name: 'Team', url: 'https://gw.example.test' };
  const challenge = await enrollment.finish(draft);
  assert.equal(challenge.error, 'confirm-repair');
  assert.equal(probes, 0);
  assert.equal((await enrollment.finish({ ...draft, confirmation: challenge.token })).error, 'catalog');
  assert.equal(fs.readFileSync(file, 'utf8'), 'broken');
  assert.equal((await enrollment.finish({ ...draft, url: 'https://other.example.test' })).error, 'bound-address');
  assert.equal((await enrollment.finish(draft)).ok, true);
  assert.equal((await login).ok, true);
  assert.equal((await gateway.load(dir)).url, draft.url);
  fs.writeFileSync(file, Buffer.alloc(32769));
  const worker = startWorker(fx.env);
  t.after(() => worker.close());
  const args = { harnessId: 'agy', accountDir: dir };
  assert.equal((await worker.call('usage', args)).result, null);
  assert.equal((await worker.call('accountStatus', args)).result.state, 'signed-out');
});

test('Gateway dialog distinguishes unavailable and busy, ignores stale answers and restores locked fields', async () => {
  const calls = [];
  const forms = [];
  let listener, release;
  const ctx = vm.createContext({
    setTimeout, clearTimeout,
    cindy: {
      onHostMessage(cb) { listener = cb; },
      form: async form => {
        forms.push(form);
        if (forms.length === 1) return { ok: false, errorCode: 'UNAVAILABLE' };
        if (forms.length === 2) return new Promise(resolve => { release = resolve; });
        if (forms.length === 3) return { ok: true, outcome: 'submit', values: { url: 'https://new.example.test', name: 'New' } };
        return { ok: true, outcome: 'cancel' };
      },
      node: { request: async ({ method, params }) => {
        if (method === 'finishGatewayEnrollment') calls.push(params);
        return { ok: true, result: { ok: false, error: 'changed-account' } };
      } },
    },
    fetch: async () => ({ ok: true, json: async () => ({}) }),
  });
  vm.runInContext(fs.readFileSync(path.join(root, 'main.js'), 'utf8'), ctx);
  const send = (id, method = 'gateway-enrollment') => listener({ type: 'event', name: 'node-notification', method,
    params: { id, name: 'Old', url: 'https://old.example.test' } });
  send('one');
  await waitFor(() => calls.length === 1);
  assert.equal(calls[0].failure, 'failed');
  send('two');
  await waitFor(() => release);
  send('two', 'gateway-enrollment-ended');
  send('three');
  await waitFor(() => calls.length === 2);
  assert.equal(calls[1].failure, 'busy');
  release({ ok: true, outcome: 'submit', values: { url: 'https://ignored.example.test' } });
  await new Promise(resolve => setImmediate(resolve));
  send('four');
  await waitFor(() => forms.length === 4);
  assert.equal(forms[3].values.url, 'https://old.example.test');
  assert.equal(forms[3].values.name, 'Old');
  assert.equal(calls.some(req => req.id === 'two'), false);
  assert.equal(calls.at(-1).cancelled, true);
});

test('Gateway settings show focus guidance only for actual dialog failures', async () => {
  for (const scenario of ['inactive', 'timeout', 'unavailable', 'busy', 'confirm-failed']) {
    const calls = [];
    let channel, listener, snapshot;
    const ctx = vm.createContext({
      setTimeout, clearTimeout,
      BroadcastChannel: class {
        constructor() { channel = this; }
        postMessage(message) { if (message.type === 'detect-result') snapshot = message.snapshot; }
      },
      cindy: {
        onHostMessage(cb) { listener = cb; },
        form: async () => {
          if (scenario === 'unavailable') return { ok: false, errorCode: 'UNAVAILABLE' };
          if (scenario === 'busy') return { ok: false, errorCode: 'BUSY' };
          return { ok: true, outcome: 'submit', values: { url: 'http://gateway.example.test', allowHttp: true } };
        },
        confirm: async () => ({ ok: false, errorCode: 'UNAVAILABLE' }),
        node: { request: async ({ method, params }) => {
          if (method !== 'finishGatewayEnrollment') return { ok: true, result: { available: true } };
          calls.push(params);
          if (scenario === 'timeout') throw new Error('timeout');
          const error = scenario === 'confirm-failed' ? 'confirm-http' : 'inactive';
          return { ok: true, result: { ok: false, error, origin: params.url, token: 'challenge' } };
        } },
      },
      fetch: async () => ({ ok: true, json: async () => ({}) }),
    });
    vm.runInContext(fs.readFileSync(path.join(root, 'main.js'), 'utf8'), ctx);
    await new Promise(resolve => setImmediate(resolve));
    listener({ type: 'event', name: 'node-notification', method: 'gateway-enrollment', params: { id: scenario } });
    await new Promise(resolve => setImmediate(resolve));
    channel.onmessage({ data: { type: 'detect-request', reqId: scenario } });
    await waitFor(() => snapshot);
    const expected = ['inactive', 'timeout'].includes(scenario) ? null : scenario === 'busy' ? 'busy' : 'failed';
    assert.equal(snapshot.gatewayDialogError, expected, scenario);
    if (scenario === 'inactive') assert.equal(calls.length, 1);
    else assert.equal(calls.at(-1).failure, expected || 'failed');
  }
});

test('Gateway repair retries restore the confirmed address and name together', async () => {
  const forms = [];
  const url = 'https://office.example.test';
  let listener;
  const ctx = vm.createContext({
    setTimeout, clearTimeout,
    cindy: {
      onHostMessage(cb) { listener = cb; },
      form: async form => {
        forms.push(form);
        if (forms.length === 3) return { ok: true, outcome: 'cancel' };
        return { ok: true, outcome: 'submit', values: { url, name: forms.length === 1 ? 'Office' : 'Wrong' } };
      },
      confirm: async () => ({ ok: true, confirmed: true }),
      node: { request: async ({ method, params }) => {
        if (method !== 'finishGatewayEnrollment' || params.cancelled) return { ok: true, result: {} };
        const error = params.confirmation ? 'network' : params.name === 'Wrong' ? 'bound-address' : 'confirm-repair';
        return { ok: true, result: { ok: false, error, origin: url, token: 'challenge' } };
      } },
    },
    fetch: async () => ({ ok: true, json: async () => ({}) }),
  });
  vm.runInContext(fs.readFileSync(path.join(root, 'main.js'), 'utf8'), ctx);
  listener({ type: 'event', name: 'node-notification', method: 'gateway-enrollment', params: { id: 'repair', repair: true } });
  await waitFor(() => forms.length === 3, 5500);
  assert.equal(forms[2].values.url, url);
  assert.equal(forms[2].values.name, 'Office');
  assert.match(forms[2].description, /name|名称/);
});
