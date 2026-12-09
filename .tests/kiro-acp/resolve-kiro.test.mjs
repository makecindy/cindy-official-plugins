import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const resolveKiro = require('../../kiro-acp/resolve-kiro.js');

function makeMockKiro(t, scriptBody) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-acp-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const binDir = path.join(dir, 'bin');
  const home = path.join(dir, 'home');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  const kiroPath = path.join(binDir, 'kiro-cli');
  fs.writeFileSync(kiroPath, `#!/bin/sh\n${scriptBody}\n`, { mode: 0o755 });
  return { dir, binDir, home, kiroPath, env: { HOME: home, PATH: `${binDir}:/usr/bin:/bin` } };
}

test('parseKiroVersion extracts SemVer from CLI output', () => {
  assert.equal(resolveKiro.parseKiroVersion('kiro-cli 3.8.2'), '3.8.2');
  assert.equal(resolveKiro.parseKiroVersion('kiro-cli v3.9.0-beta.1\n'), '3.9.0-beta.1');
  assert.equal(resolveKiro.parseKiroVersion('3.10.1'), '3.10.1');
  assert.equal(resolveKiro.parseKiroVersion('no version here'), undefined);
});

test('parseWhoamiOutput distinguishes signed-in, signed-out, and unknown', () => {
  assert.deepEqual(
    resolveKiro.parseWhoamiOutput('Not logged in', '', 1),
    { state: 'signed-out' },
  );
  assert.deepEqual(
    resolveKiro.parseWhoamiOutput('{"account":null}', '', 1),
    { state: 'signed-out' },
  );
  assert.deepEqual(
    resolveKiro.parseWhoamiOutput('{"account":{"email":"kiro@example.test"}}', '', 0),
    { state: 'signed-in', method: 'cli', identity: 'kiro@example.test' },
  );
  assert.deepEqual(
    resolveKiro.parseWhoamiOutput(
      '{"accountType":"IamIdentityCenter","startUrl":"https://example.test/start","region":"us-east-1","email":"dev@example.test"}\n\nProfile:\nKiroProfile-us-east-1\narn:aws:codewhisperer:us-east-1:000000000000:profile/TEST',
      '',
      0,
    ),
    { state: 'signed-in', method: 'cli', identity: 'dev@example.test' },
  );
  assert.deepEqual(
    resolveKiro.parseWhoamiOutput('{"email":"dev@example.test"}', '', 0),
    { state: 'signed-in', method: 'cli', identity: 'dev@example.test' },
  );
  assert.deepEqual(
    resolveKiro.parseWhoamiOutput('{"logged_in":false}', '', 0),
    { state: 'signed-out' },
  );
  assert.deepEqual(
    resolveKiro.parseWhoamiOutput('Logged in as alice@example.test\nRegion: us-east-1', '', 0),
    { state: 'signed-in', method: 'cli', identity: 'Logged in as alice@example.test' },
  );
  assert.equal(
    resolveKiro.parseWhoamiOutput('', 'unexpected crash', 2).state,
    'unknown',
  );
});

test('detectKiro reports not-signed-in when CLI works but whoami says Not logged in', async (t) => {
  const { env, kiroPath } = makeMockKiro(
    t,
    'if [ "$1" = "--version" ]; then echo "kiro-cli 3.8.2"; exit 0; fi\nif [ "$1" = "whoami" ]; then echo "Not logged in"; exit 1; fi\nexit 0',
  );
  const res = await resolveKiro.detectKiro({ env, locale: 'zh-CN' });
  assert.equal(res.available, false);
  assert.equal(res.installed, true);
  assert.equal(res.reason, 'not-signed-in');
  assert.equal(res.version, '3.8.2');
  assert.equal(res.path, kiroPath);
  assert.equal(res.auth.state, 'signed-out');
  assert.match(res.message, /kiro-cli login/);
});

test('detectKiro reports available when KIRO_API_KEY is set or whoami succeeds', async (t) => {
  const { env, kiroPath } = makeMockKiro(
    t,
    'if [ "$1" = "--version" ]; then echo "kiro-cli 3.8.2"; exit 0; fi\nif [ "$1" = "whoami" ]; then echo \'{"username":"dawei"}\'; exit 0; fi\nexit 0',
  );
  const res = await resolveKiro.detectKiro({ env, locale: 'en' });
  assert.equal(res.available, true);
  assert.equal(res.version, '3.8.2');
  assert.equal(res.path, kiroPath);
  assert.deepEqual(res.auth, { state: 'signed-in', method: 'cli', identity: 'dawei' });

  const withKey = await resolveKiro.detectKiro({
    env: { ...env, KIRO_API_KEY: 'test-placeholder-key' },
    locale: 'en',
  });
  assert.equal(withKey.available, true);
  assert.deepEqual(withKey.auth, { state: 'signed-in', method: 'api-key' });
});

test('chooseKiro validates, saves, uses custom path, and clearChosenKiro resets it', async (t) => {
  const { env, kiroPath, dir } = makeMockKiro(
    t,
    'if [ "$1" = "--version" ]; then echo "kiro-cli 3.8.2"; exit 0; fi\nif [ "$1" = "whoami" ]; then echo \'{"email":"user@example.test"}\'; exit 0; fi\nexit 0',
  );

  assert.equal((await resolveKiro.chooseKiro('relative/kiro-cli', { env })).error, 'invalid-path');

  const wrongName = path.join(dir, 'other-tool');
  fs.writeFileSync(wrongName, '#!/bin/sh\necho 1.0.0\n', { mode: 0o755 });
  assert.equal((await resolveKiro.chooseKiro(wrongName, { env })).error, 'not-kiro');

  assert.equal((await resolveKiro.chooseKiro(path.join(dir, 'missing', 'kiro-cli'), { env })).error, 'not-found');

  const saved = await resolveKiro.chooseKiro(kiroPath, { env });
  assert.deepEqual(saved, { ok: true, path: kiroPath, version: '3.8.2' });
  assert.equal(resolveKiro.readChosenKiro({ env }), kiroPath);

  const detected = await resolveKiro.detectKiro({ env });
  assert.equal(detected.available, true);
  assert.equal(detected.source, 'chosen');

  assert.deepEqual(resolveKiro.clearChosenKiro({ env }), { ok: true });
  assert.equal(resolveKiro.readChosenKiro({ env }), null);
});

test('detectKiro reports not-installed when no kiro-cli exists in PATH or standard dirs', async (t) => {
  const emptyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-empty-home-'));
  t.after(() => fs.rmSync(emptyHome, { recursive: true, force: true }));
  const res = await resolveKiro.detectKiro({
    env: { HOME: emptyHome, PATH: '' },
    platform: 'linux',
    locale: 'en',
  });
  // Only asserts not-installed if /usr/local/bin and /usr/bin on this machine don't have kiro-cli.
  assert.equal(res.available, false);
  assert.equal(res.reason, 'not-installed');
});
