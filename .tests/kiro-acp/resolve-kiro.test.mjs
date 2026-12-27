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

test('clearUsageCache removes cached usage and retry state files', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-usage-clear-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const options = { cacheRoot: dir };
  const file = resolveKiro.usageCacheFile(options);
  const retry = resolveKiro.usageRetryFile(options);
  resolveKiro.writeUsageCache({ updatedAt: 1 }, options);
  resolveKiro.writeUsageRetryState({ failures: 1 }, options);
  assert.equal(fs.existsSync(file), true);
  assert.equal(fs.existsSync(retry), true);
  resolveKiro.clearUsageCache(options);
  assert.equal(fs.existsSync(file), false);
  assert.equal(fs.existsSync(retry), false);
});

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
  assert.deepEqual(
    resolveKiro.parseWhoamiOutput('{"provider":"BuilderId","profile":"default"}', '', 0),
    { state: 'signed-in', method: 'cli' },
  );
  assert.deepEqual(
    resolveKiro.parseWhoamiOutput('{"email":"g@example.test","provider":"Google","accountType":"SocialGoogle"}', '', 0),
    { state: 'signed-in', method: 'cli', identity: 'g@example.test', provider: 'google' },
  );
  assert.deepEqual(
    resolveKiro.parseWhoamiOutput('{"email":"h@example.test","provider":"GitHub","accountType":"SocialGithub"}', '', 0),
    { state: 'signed-in', method: 'cli', identity: 'h@example.test', provider: 'github' },
  );
  assert.deepEqual(
    resolveKiro.parseWhoamiOutput('Logged in with AWS Builder ID', '', 0),
    { state: 'signed-in', method: 'cli' },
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
  const res = await resolveKiro.detectKiro({ env: { ...env, KIRO_API_KEY: 'ignored-test-value' }, locale: 'zh-CN' });
  assert.equal(res.available, false);
  assert.equal(res.installed, true);
  assert.equal(res.reason, 'not-signed-in');
  assert.equal(res.version, '3.8.2');
  assert.equal(res.path, kiroPath);
  assert.equal(res.auth.state, 'signed-out');
  assert.match(res.message, /kiro-cli login/);
});

test('detectKiro reports available when whoami succeeds', async (t) => {
  const { env, kiroPath } = makeMockKiro(
    t,
    'if [ "$1" = "--version" ]; then echo "kiro-cli 3.8.2"; exit 0; fi\nif [ "$1" = "whoami" ]; then echo \'{"username":"dawei"}\'; exit 0; fi\nexit 0',
  );
  const res = await resolveKiro.detectKiro({ env, locale: 'en' });
  assert.equal(res.available, true);
  assert.equal(res.version, '3.8.2');
  assert.equal(res.path, kiroPath);
  assert.deepEqual(res.auth, { state: 'signed-in', method: 'cli', identity: 'dawei' });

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

test('parseUsageOutput parses plan credits, reset date, and bonus credits', () => {
  const sample = [
    'Estimated Usage | resets on 2027-01-01 | KIRO PRO',
    'Bonus credits',
    'Trial credits: 0.00/500 credits used, expires in 352 days',
    'Credits (192.20 of 928 covered in plan), 20.7%',
  ].join('\n');
  const parsed = resolveKiro.parseUsageOutput(sample, Date.UTC(2026, 11, 16));
  assert.ok(parsed);
  assert.equal(parsed.detail.plan, 'KIRO PRO');
  assert.equal(parsed.detail.resetsOn, '2027-01-01');
  assert.equal(parsed.usage.windows.length, 2);
  assert.equal(parsed.usage.windows[0].label, 'KIRO PRO (735.8/928 credits)');
  assert.equal(parsed.usage.windows[0].remainingPercent, 79.3);
  assert.equal(parsed.usage.windows[1].label, 'Trial credits (500/500)');
  assert.equal(parsed.usage.windows[1].remainingPercent, 100);
});

test('parseListModelsJson, formatContextShort, and classifyModelGroup parse model metadata', () => {
  const parsed = resolveKiro.parseListModelsJson(JSON.stringify({
    default_model: 'auto',
    models: [
      { model_id: 'auto', model_name: 'Auto', context_window_tokens: 1000000, rate_multiplier: 1, rate_unit: 'credits' },
      { model_id: 'claude-haiku-4.5', model_name: 'Haiku 4.5', context_window_tokens: 200000, rate_multiplier: 0.4, rate_unit: 'credits' },
    ],
  }));
  assert.equal(parsed.defaultModel, 'auto');
  assert.equal(parsed.models.length, 2);
  assert.deepEqual(parsed.contextWindows, { 'auto': 1000000, 'claude-haiku-4.5': 200000 });
  assert.equal(resolveKiro.formatContextShort(1000000), '1M');
  assert.equal(resolveKiro.formatContextShort(200000), '200K');
  assert.equal(resolveKiro.classifyModelGroup('auto'), 'Kiro');
  assert.equal(resolveKiro.classifyModelGroup('claude-haiku-4.5'), 'Anthropic');
});

test('Windows finds Kiro-Cli outside PATH and still prefers an existing PATH installation', t => {
  const local = 'D:/User Data/Local';
  const dir = path.win32.join(local, 'Kiro-Cli');
  const exe = path.win32.join(dir, 'kiro-cli.exe');
  const options = { platform: 'win32', env: { LocalAppData: local, Path: '' } };
  const files = new Set([exe]);
  t.mock.method(fs, 'statSync', file => ({ isFile: () => files.has(file) }));

  assert.deepEqual(resolveKiro.resolveKiroLaunchChoice(options), { source: 'auto', path: exe });
  const preferred = path.win32.join('C:/Tools', 'kiro-cli.exe');
  files.add(preferred);
  options.env.Path = 'C:/Tools;' + dir.toLowerCase();
  assert.equal(resolveKiro.resolveKiroLaunchChoice(options).path, preferred);
  assert.equal(resolveKiro.candidateDirs(options).filter(p => p.toLowerCase() === dir.toLowerCase()).length, 1);
});

test('Windows falls back to the profile only when LOCALAPPDATA is missing', () => {
  const env = { USERPROFILE: 'C:/Users/Test User' };
  const fallback = path.win32.join(env.USERPROFILE, 'AppData', 'Local', 'Kiro-Cli');
  const dirs = overrides => resolveKiro.candidateDirs({ platform: 'win32', env: { ...env, ...overrides } });
  assert.ok(dirs({}).includes(fallback));
  assert.ok(!dirs({ LOCALAPPDATA: 'D:/Redirected' }).includes(fallback));
  assert.ok(!dirs({ LOCALAPPDATA: 'relative' }).some(dir => dir.endsWith('Kiro-Cli')));
  assert.ok(!resolveKiro.candidateDirs({ platform: 'darwin', env }).includes(fallback));
});


test('engine mode defaults to auto, persists valid modes, and falls back safely on invalid files', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-engine-mode-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const options = { env: { HOME: dir } };

  assert.equal(resolveKiro.readEngineMode(options), 'auto');
  assert.deepEqual(resolveKiro.writeEngineMode('v2', options), { ok: true, mode: 'v2' });
  assert.equal(resolveKiro.readEngineMode(options), 'v2');
  assert.deepEqual(resolveKiro.writeEngineMode('v3', options), { ok: true, mode: 'v3' });
  assert.equal(resolveKiro.readEngineMode(options), 'v3');
  assert.deepEqual(resolveKiro.writeEngineMode('bogus', options), { ok: false, error: 'invalid-mode' });
  assert.equal(resolveKiro.readEngineMode(options), 'v3');

  const file = resolveKiro.engineModeFile(options);
  fs.writeFileSync(file, JSON.stringify({ mode: 'unknown' }));
  assert.equal(resolveKiro.readEngineMode(options), 'auto');
  fs.writeFileSync(file, '{invalid');
  assert.equal(resolveKiro.readEngineMode(options), 'auto');
  fs.writeFileSync(file, 'x'.repeat(5000));
  assert.equal(resolveKiro.readEngineMode(options), 'auto');
});

test('detect shares only equivalent pending probes and localizes each response', async t => {
  const { env, home } = makeMockKiro(t, [
    'echo "$1" >> "$HOME/log"',
    'sleep 0.05',
    'if [ "$1" = "--version" ]; then echo "kiro-cli 1.2.3"; else echo "Not logged in"; exit 1; fi',
  ].join('\n'));
  const detect = opts => resolveKiro.detectKiro({ env, ...opts });
  const log = () => fs.readFileSync(path.join(home, 'log'), 'utf8').trim().split('\n');
  const [en, zh] = await Promise.all([detect({ locale: 'en' }), detect({ locale: 'zh-CN' })]);
  assert.deepEqual(log(), ['--version', 'whoami']);
  assert.equal(en.reason, 'not-signed-in');
  assert.equal(zh.message, en.messages['zh-CN']);
  assert.notEqual(en.message, zh.message);
  const [, , skipped] = await Promise.all([
    detect(), detect({ force: true }), detect({ skipAuth: true }), detect({ accountKey: 'other' }),
  ]);
  assert.equal(skipped.auth.state, 'unknown');
  assert.equal(log().filter(x => x === '--version').length, 5);
  assert.equal(log().filter(x => x === 'whoami').length, 4);
  assert.equal((await detect({ authTimeoutMs: 10 })).auth.state, 'unknown');
  assert.equal((await detect({ timeoutMs: 10 })).reason, 'not-runnable');
});

test('extra scan expires, respects environment and rechecks executability', t => {
  const { env, home, kiroPath } = makeMockKiro(t, 'exit 0');
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const extra = path.join(home, '.kiro', 'bin', 'kiro-cli');
  const find = () => resolveKiro.findKiroCandidates({ env });
  assert.equal(find()[0], kiroPath);
  fs.mkdirSync(path.dirname(extra), { recursive: true });
  fs.copyFileSync(kiroPath, extra);
  now += 29_999;
  assert.ok(!find().includes(extra));
  now++;
  assert.ok(find().includes(extra));
  fs.chmodSync(extra, 0o644);
  assert.ok(!find().includes(extra));
  fs.chmodSync(extra, 0o755);
  env.PATH = '/usr/bin:/bin';
  assert.equal(resolveKiro.resolveKiroLaunchChoice({ env }).path, extra);
  fs.unlinkSync(extra);
  assert.notEqual(resolveKiro.resolveKiroLaunchChoice({ env }).path, extra);
});

test('replacement binaries must pass version validation before whoami', async t => {
  const { env, kiroPath, home } = makeMockKiro(t, 'echo "kiro-cli 1.2.3"');
  await resolveKiro.detectKiro({ env });
  fs.writeFileSync(kiroPath, '#!/bin/sh\necho "$1" >> "$HOME/log"\necho invalid\n');
  await resolveKiro.detectKiro({ env });
  assert.equal(fs.readFileSync(path.join(home, 'log'), 'utf8'), '--version\n');
});
