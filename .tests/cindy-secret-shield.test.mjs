import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

process.env.SECRET_SHIELD_NO_STDIO = '1';

const require = createRequire(import.meta.url);
const PLUGIN_DIR = path.resolve(import.meta.dirname, '..', 'cindy-secret-shield');
const Redactor = require(path.join(PLUGIN_DIR, 'shared/redactor.js'));
const Main = require(path.join(PLUGIN_DIR, 'main.js'));
const Worker = require(path.join(PLUGIN_DIR, 'node/worker.cjs'));

test('main.js embeds the exact shared/redactor.js source', () => {
  const sharedSrc = fs.readFileSync(path.join(PLUGIN_DIR, 'shared/redactor.js'), 'utf8').trim();
  const mainSrc = fs.readFileSync(path.join(PLUGIN_DIR, 'main.js'), 'utf8');
  const start = mainSrc.indexOf('// === BEGIN SHARED REDACTOR ===\n');
  const end = mainSrc.indexOf('\n// === END SHARED REDACTOR ===');
  assert.ok(start >= 0 && end > start, 'Redactor markers missing in main.js');
  const embedded = mainSrc.slice(start + '// === BEGIN SHARED REDACTOR ===\n'.length, end).trim();
  assert.equal(embedded, sharedSrc);
});

test('masks passwords, API keys, JWTs, URL passwords, and auth headers deterministically', () => {
  const vault = Redactor.createVault({ salt: 'fixed-test-salt-1234', secrets: true, personal: false });
  const raw = [
    '我的密码是 SuperPass#2026，帮我登录',
    'Also use password `AnotherSecret!88` and DB=postgres://admin:DbPwd9911@db.example.test:5432/app',
    'OpenAI key: sk-proj-9a8b7c6d5e4f3a2b1c0d9e8f7a6b',
    'JWT: eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJzeW50aDAxIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
    'Header: Authorization: Bearer bearer_token_value_12345'
  ].join('\n');

  const res1 = vault.maskText(raw);
  const res2 = vault.maskText(raw);
  assert.equal(res1.text, res2.text);
  assert.ok(!res1.text.includes('SuperPass#2026'));
  assert.ok(!res1.text.includes('AnotherSecret!88'));
  assert.ok(!res1.text.includes('DbPwd9911'));
  assert.ok(!res1.text.includes('sk-proj-9a8b7c6d5e4f3a2b1c0d9e8f7a6b'));
  assert.ok(!res1.text.includes('SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c'));
  assert.ok(!res1.text.includes('bearer_token_value_12345'));

  const later = vault.maskText('Echoing raw SuperPass#2026 in plain log');
  assert.ok(!later.text.includes('SuperPass#2026'));
  assert.match(later.text, /\{\{PASSWORD_[a-z0-9]{8}\}\}/);
  assert.equal(vault.unmaskText(res1.text).text, raw);
});

test('masks JSON-quoted Authorization headers and multi-word quoted passphrases completely', () => {
  const vault = Redactor.createVault({ salt: 'fixed-test-salt-1234', secrets: true });
  const jsonAuth = '{"Authorization":"Bearer bearer_token_value_12345"}';
  const authRes = vault.maskText(jsonAuth);
  assert.ok(!authRes.text.includes('bearer_token_value_12345'));
  assert.match(authRes.text, /^\{"Authorization":"Bearer \{\{SECRET_[a-z0-9]{8}\}\}"\}$/);
  assert.equal(vault.unmaskText(authRes.text).text, jsonAuth);

  const phrase = 'password="correct horse battery staple"';
  const phraseRes = vault.maskText(phrase);
  assert.ok(!phraseRes.text.includes('correct'));
  assert.ok(!phraseRes.text.includes('horse'));
  assert.ok(!phraseRes.text.includes('staple'));
  assert.match(phraseRes.text, /^password="\{\{PASSWORD_[a-z0-9]{8}\}\}"$/);
  assert.equal(vault.unmaskText(phraseRes.text).text, phrase);
});

test('masks prefixed PWD/PASS/SECRET config keys without quadratic backtracking or false positives', () => {
  const vault = Redactor.createVault({ salt: 'fixed-test-salt-1234', secrets: true });
  const envText = [
    'SQL_PWD=ProdValue7788',
    'REDIS_PWD="MyRedisPass99"',
    'SQL_PASS=SqlPass7788',
    'JWT_SECRET="ConfigCredential778899"',
    'AUTH_SECRET=AuthCred889900',
    'jwtSecret: "JwtCamelSecret8899"',
    'bypass=12345678',
    'pass "hello world"',
    'JWT_SECRET_NAME="public_label_only"'
  ].join('\n');

  const res = vault.maskText(envText);
  assert.ok(!res.text.includes('ProdValue7788'));
  assert.ok(!res.text.includes('MyRedisPass99'));
  assert.ok(!res.text.includes('SqlPass7788'));
  assert.ok(!res.text.includes('ConfigCredential778899'));
  assert.ok(!res.text.includes('AuthCred889900'));
  assert.ok(!res.text.includes('JwtCamelSecret8899'));
  assert.ok(res.text.includes('bypass=12345678'), 'bypass= should not be treated as pass=');
  assert.ok(res.text.includes('pass "hello world"'), 'prose pass "..." should not be masked');
  assert.ok(res.text.includes('JWT_SECRET_NAME="public_label_only"'), 'non-secret *_SECRET_NAME should not be masked');
  assert.equal(vault.unmaskText(res.text).text, envText);
});

test('masks long (>256 char) quoted session tokens and passwords in full without bypassing will-model-request', async () => {
  const longAwsSessionToken = 'IQoJb3JpZ2luX2VjE' + 'A'.repeat(399); // 416 chars
  const longQuotedPassword = 'Passphrase-' + 'x'.repeat(240); // 251 chars
  const vault = Redactor.createVault({ salt: 'fixed-test-salt-1234', secrets: true });
  const text = `AWS_SESSION_TOKEN="${longAwsSessionToken}"\nDB_PASSWORD="${longQuotedPassword}"`;
  const res = vault.maskText(text);
  assert.ok(!res.text.includes(longAwsSessionToken), '416-char AWS_SESSION_TOKEN must be masked');
  assert.ok(!res.text.includes(longQuotedPassword), '251-char quoted password must be masked');
  assert.match(res.text, /^AWS_SESSION_TOKEN="\{\{SECRET_[a-z0-9]{8}\}\}"\nDB_PASSWORD="\{\{PASSWORD_[a-z0-9]{8}\}\}"$/);
  assert.equal(vault.unmaskText(res.text).text, text);

  // Also verify via createBrain + handleHostMessage will-model-request with a fresh vault
  const sent = [];
  const brain = Main.createBrain({ send: async (m) => { sent.push(m); } }, null, null);
  await brain.loadConfig(false);
  await brain.handleHostMessage({
    type: 'event',
    name: 'will-model-request',
    hookId: 'req-long-token',
    data: {
      sessionId: 'sess-long',
      phase: 'payload',
      request: {
        model: 'demo-model',
        messages: [{ role: 'user', content: `export AWS_SESSION_TOKEN="${longAwsSessionToken}"` }]
      }
    }
  });
  const hookRes = sent.pop();
  assert.equal(hookRes.action, 'transform');
  const outMsg = hookRes.request.messages[0].content;
  assert.ok(!outMsg.includes(longAwsSessionToken));
  assert.match(outMsg, /export AWS_SESSION_TOKEN="\{\{SECRET_[a-z0-9]{8}\}\}"/);
});

test('two-pass masking catches earlier and later unlabeled occurrences in the same request', () => {
  const vault = Redactor.createVault({ salt: 'fixed-test-salt-1234', secrets: true });
  const req = {
    model: 'demo-model',
    messages: [
      { role: 'user', content: 'Earlier bare mention: ExampleSecret7788' },
      { role: 'user', content: 'password=ExampleSecret7788 and Repeat ExampleSecret7788' }
    ]
  };
  const masked = vault.maskStructuredValue(req);
  assert.equal(masked.changed, true);
  const serialized = JSON.stringify(masked.value);
  assert.ok(!serialized.includes('ExampleSecret7788'), 'No plaintext copy may remain anywhere in request');
  const matches = serialized.match(/\{\{PASSWORD_[a-z0-9]{8}\}\}/g) || [];
  assert.equal(matches.length, 3);
  assert.equal(new Set(matches).size, 1);
});

test('large (>64 KiB) space-free minified JSON is still masked quickly while media base64 fields are skipped', () => {
  const vault = Redactor.createVault({ salt: 'fixed-test-salt-1234', secrets: true });
  const filler = 'x'.repeat(70000);
  const bigJson = `{"blob":"${filler}","password":"MinifiedSecret#9988"}`;
  const startedAt = Date.now();
  const res = vault.maskText(bigJson);
  const elapsed = Date.now() - startedAt;
  assert.ok(!res.text.includes('MinifiedSecret#9988'));
  assert.match(res.text, /\{\{PASSWORD_[a-z0-9]{8}\}\}/);
  assert.ok(elapsed < 250, `Expected linear-time masking on 70 KiB string, took ${elapsed}ms`);

  const mediaReq = {
    messages: [
      {
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'password=NotTouchedMediaBase64' } },
          { inlineData: { mimeType: 'image/png', data: 'password=NotTouchedInlineData' } }
        ]
      }
    ]
  };
  assert.equal(vault.maskStructuredValue(mediaReq).changed, false);
});

test('preserves template placeholders, retained tokens, thinking signatures, and base64 images', () => {
  const vault = Redactor.createVault({ salt: 'fixed-test-salt-1234', secrets: true });
  const req = {
    model: 'demo-model',
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'password=${DB_PASS} api_key=<your_key> AUTH_TOKEN=<Bearer后的token值>\\n token=true retained=__cindy_retained__:0123456789abcdef' }
        ]
      },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'password=KeepSignedThinkingIntact', signature: 'sig-abc123' }
        ]
      }
    ]
  };
  const masked = vault.maskStructuredValue(req);
  assert.equal(masked.changed, false);
});

test('supports custom rules, allowlist, and optional PII masking', () => {
  const vault = Redactor.createVault({
    salt: 'fixed-test-salt-1234',
    secrets: true,
    personal: true,
    customRules: [
      { kind: 'CORP_TOKEN', prefix: 'corp_tok_' },
      { kind: 'PIN_CODE', regex: 'pin#([0-9]{6})' }
    ],
    allowlist: ['corp_tok_public_demo']
  });
  const text = 'Use corp_tok_secret9988 and corp_tok_public_demo and pin#482910 and alice@corp.example.test and 13800138000';
  const res = vault.maskText(text);
  assert.ok(!res.text.includes('corp_tok_secret9988'));
  assert.ok(res.text.includes('corp_tok_public_demo'));
  assert.ok(!res.text.includes('482910'));
  assert.ok(res.text.includes('pin#{{PIN_CODE_'));
  assert.ok(!res.text.includes('alice@corp.example.test'));
  assert.ok(!res.text.includes('13800138000'));
  assert.equal(vault.unmaskText(res.text).text, text);
});

test('blocks inline placeholders in shell command, passes metacharacter passwords safely via env, rejects dangling symlinks, and cleans up timed-out process trees', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'secret-shield-sec-'));
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'secret-shield-outside-'));
  try {
    const sent = [];
    const mockCindy = {
      send: async (m) => { sent.push(m); },
      node: {
        request: async (req) => {
          if (req.method === 'shield/run') return { ok: true, result: await Worker.handleRun(req.params) };
          if (req.method === 'shield/write') return { ok: true, result: Worker.handleWrite(req.params) };
          return { ok: false, message: 'unknown method' };
        }
      }
    };
    const brain = Main.createBrain(mockCindy, null, null);
    await brain.loadConfig(false);

    // Password containing shell metacharacters
    const trickySecret = 'Pw;echo_INJECTED&$(uname)';
    const entry = brain.vault.registerSecret(trickySecret, 'PASSWORD', 'manual');
    const ph = entry.placeholder;

    // 1. Direct placeholder in command string must be rejected
    await brain.handleHostMessage({
      type: 'tool-call',
      callId: 'call-inline-reject',
      tool: 'run_with_secrets',
      args: {
        command: `echo ${ph}`,
        session_context: { session_id: 's1', workdir: tmpDir, workdir_is_local: true, workdir_is_read_only: false }
      }
    });
    const inlineRes = sent.pop();
    assert.equal(inlineRes.ok, false);
    assert.equal(inlineRes.errorCode, 'INVALID_ARGS');

    // 2. Passing metacharacter password via env must execute safely as pure data
    await brain.handleHostMessage({
      type: 'tool-call',
      callId: 'call-env-safe',
      tool: 'run_with_secrets',
      args: {
        command: 'printf "LEN=%s VAL=%s\\n" "${#SECRET_PW}" "$SECRET_PW"',
        env: { SECRET_PW: ph },
        session_context: { session_id: 's1', workdir: tmpDir, workdir_is_local: true, workdir_is_read_only: false }
      }
    });
    const envRes = sent.pop();
    assert.equal(envRes.ok, true);
    assert.equal(envRes.result.exitCode, 0);
    assert.ok(envRes.result.stdout.includes(`LEN=${trickySecret.length}`));
    assert.ok(!envRes.result.stdout.includes('echo_INJECTED'));
    assert.ok(envRes.result.stdout.includes(ph));
    assert.equal(envRes.result.outputSecretsMasked, 1);

    // 3. Dangling symlink pointing outside workdir must be rejected without creating external file
    const outsideTarget = path.join(outsideDir, 'escaped.env');
    const danglingLink = path.join(tmpDir, 'dangling.env');
    fs.symlinkSync(outsideTarget, danglingLink);
    await brain.handleHostMessage({
      type: 'tool-call',
      callId: 'call-dangling',
      tool: 'write_with_secrets',
      args: {
        path: 'dangling.env',
        mode: 'write',
        content: `SECRET=${ph}\n`,
        session_context: { session_id: 's1', workdir: tmpDir, workdir_is_local: true, workdir_is_read_only: false }
      }
    });
    const danglingRes = sent.pop();
    assert.equal(danglingRes.ok, false);
    assert.equal(fs.existsSync(outsideTarget), false, 'Outside file must never be created via dangling symlink');

    // 4. Timeout terminates child process tree and resolves promptly
    const startedAt = Date.now();
    const timed = await Worker.handleRun({
      workdir: tmpDir,
      command: 'sleep 30 & wait',
      timeoutMs: 1000,
      pairs: []
    });
    const elapsed = Date.now() - startedAt;
    assert.equal(timed.timedOut, true);
    assert.ok(elapsed < 6000, `Timed-out command took too long to settle: ${elapsed}ms`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('end-to-end will-model-request -> run_with_secrets -> write_with_secrets -> did-tool-result', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'secret-shield-test-'));
  try {
    const sent = [];
    const mockCindy = {
      send: async (m) => { sent.push(m); },
      node: {
        request: async (req) => {
          if (req.method === 'shield/run') return { ok: true, result: await Worker.handleRun(req.params) };
          if (req.method === 'shield/write') return { ok: true, result: Worker.handleWrite(req.params) };
          return { ok: false, message: 'unknown method' };
        }
      }
    };
    const brain = Main.createBrain(mockCindy, null, null);
    await brain.loadConfig(false);

    await brain.handleHostMessage({
      type: 'event',
      name: 'will-model-request',
      hookId: 'req-1',
      data: {
        sessionId: 'sess-1',
        phase: 'payload',
        route: { agentKind: 'codex' },
        request: {
          instructions: 'Base instructions.',
          input: [{ role: 'user', content: '密码：MyRealPass#7788' }]
        }
      }
    });
    const v1 = sent.pop();
    assert.equal(v1.action, 'transform');
    assert.ok(v1.request.instructions.includes('[Secret Shield]'));
    const ph = v1.request.input[0].content.match(/\{\{PASSWORD_[a-z0-9]{8}\}\}/)[0];

    await brain.handleHostMessage({
      type: 'tool-call',
      callId: 'call-run-1',
      tool: 'run_with_secrets',
      args: {
        command: 'if [ "$SECRET_PW" = "MyRealPass#7788" ]; then echo "AUTH_OK:$SECRET_PW"; else echo "AUTH_FAIL"; fi',
        env: { SECRET_PW: ph },
        session_context: { session_id: 'sess-1', workdir: tmpDir, workdir_is_local: true, workdir_is_read_only: false }
      }
    });
    const runRes = sent.pop();
    assert.equal(runRes.ok, true);
    assert.equal(runRes.result.exitCode, 0);
    assert.ok(runRes.result.stdout.includes('AUTH_OK:'));
    assert.ok(!runRes.result.stdout.includes('MyRealPass#7788'));
    assert.ok(runRes.result.stdout.includes(ph));
    assert.equal(runRes.result.outputSecretsMasked, 1);

    await brain.handleHostMessage({
      type: 'tool-call',
      callId: 'call-write-1',
      tool: 'write_with_secrets',
      args: {
        path: 'config/.env',
        mode: 'write',
        content: `DB_PASS=${ph}\nHOST=localhost\n`,
        session_context: { session_id: 'sess-1', workdir: tmpDir, workdir_is_local: true, workdir_is_read_only: false }
      }
    });
    const wRes = sent.pop();
    assert.equal(wRes.ok, true);
    assert.equal(fs.readFileSync(path.join(tmpDir, 'config/.env'), 'utf8'), 'DB_PASS=MyRealPass#7788\nHOST=localhost\n');
    assert.ok(!JSON.stringify(wRes).includes('MyRealPass#7788'));

    // Traversal and read-only checks
    await brain.handleHostMessage({
      type: 'tool-call',
      callId: 'call-escape',
      tool: 'write_with_secrets',
      args: {
        path: '../outside.env',
        mode: 'write',
        content: 'oops',
        session_context: { session_id: 'sess-1', workdir: tmpDir, workdir_is_local: true, workdir_is_read_only: false }
      }
    });
    assert.equal(sent.pop().ok, false);

    await brain.handleHostMessage({
      type: 'tool-call',
      callId: 'call-ro',
      tool: 'write_with_secrets',
      args: {
        path: '.env',
        mode: 'write',
        content: 'oops',
        session_context: { session_id: 'sess-1', workdir: tmpDir, workdir_is_local: true, workdir_is_read_only: true }
      }
    });
    assert.equal(sent.pop().errorCode, 'READ_ONLY_WORKDIR');

    // did-tool-result re-masks echoed plaintext on Pi
    await brain.handleHostMessage({
      type: 'event',
      name: 'did-tool-result',
      hookId: 'res-1',
      data: {
        sessionId: 'sess-1',
        engine: 'pi',
        phase: 'result',
        toolName: 'bash',
        toolCallId: 'tc-1',
        result: { content: [{ type: 'text', text: 'Leaked MyRealPass#7788 here' }], isError: false }
      }
    });
    const vRes = sent.pop();
    assert.equal(vRes.action, 'tool');
    assert.ok(!vRes.tool.result.content[0].text.includes('MyRealPass#7788'));
    assert.ok(vRes.tool.result.content[0].text.includes(ph));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
