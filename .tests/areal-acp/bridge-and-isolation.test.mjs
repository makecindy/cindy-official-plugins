import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { fixture } from './harness.mjs';
import state from '../../areal-acp/session-state.js';

test('owner, workspace and index identity must agree, without overwriting or following symlinks', t => {
  const f = fixture(t);
  assert.throws(() => state.storageRoot(f.root));
  const root = fs.mkdtempSync(path.join(f.root, 'store'));
  const first = state.session(root, f.work);
  first.register('abc');
  assert.equal(state.session(root, f.work, 'abc').dir, first.dir);
  assert.throws(() => state.session(root, f.work, '../../abc'));
  assert.throws(() => state.session(root, f.work).register('abc'));
  const copy = path.join(f.root, 'copy');
  fs.cpSync(root, copy, { recursive: true });
  assert.throws(() => state.session(copy, f.work, 'abc'));
  fs.renameSync(first.dir, first.dir + '-moved');
  fs.symlinkSync(first.dir + '-moved', first.dir);
  assert.throws(() => state.session(root, f.work, 'abc'));
});

test('bridge never exposes full-access, proxy diagnostics, raw errors or alternate model routes', async t => {
  const f = fixture(t);
  const c = f.client();
  const { sessionId, configOptions } = await c.open();
  assert.deepEqual(configOptions[0].options.map(o => o.value), ['ask', 'plan']);
  assert.equal(configOptions[1].currentValue, 'alpha');
  const set = (configId, value) => c.rpc('session/set_config_option', { sessionId, configId, value });
  await assert.rejects(set('mode', 'full-access'), { code: -32602 });
  await assert.rejects(set('model', 'beta'), { code: -32602 });
  await assert.rejects(c.rpc('session/set_mode', { sessionId, modeId: 'full-access' }), { code: -32601 });
  await assert.rejects(c.rpc('session/prompt', { sessionId: 'unrelated' }), { code: -32602 });
  await assert.rejects(c.prompt('fail'), { code: -32603 });
  assert.equal((await set('mode', 'plan')).configOptions[0].currentValue, 'plan');
  await c.close();
  assert.doesNotMatch(JSON.stringify(c.events), /test-only|127\.0\.0\.1|full-access|local:alpha/);
  for (const [owner, cwd] of [['b', f.work], ['a', fs.mkdtempSync(path.join(f.root, 'other'))]]) {
    const mismatch = f.client({}, owner);
    await assert.rejects(mismatch.open(sessionId, cwd));
    await mismatch.exit;
  }
});

test('invalid host routes stop before creating state and never echo input', async t => {
  const f = fixture(t);
  for (const override of [
    { CINDY_HOST_MODEL_PROXY_URL: 'https://example.test/v1' },
    { CINDY_HOST_MODEL_PROXY_URL: 'http://127.0.0.1:1234/v1?key=test-only' },
    { CINDY_HOST_MODEL_PROTOCOL: 'openai-responses' },
    { CINDY_HOST_MODEL_ID: 'alpha\ninvalid' },
    { CINDY_HOST_MODEL_PROXY_TOKEN: '' },
  ]) {
    const c = f.client(override);
    await assert.rejects(c.open());
    await c.exit;
    assert.equal(fs.existsSync(path.join(c.base, 'areal-acp')), false);
    assert.doesNotMatch(c.stderr + JSON.stringify(c.events), /test-only|example.test|127\.0\.0\.1/);
  }
});

test('a closing CLI flushes the last response or a sanitized error before the bridge exits', async t => {
  const f = fixture(t);
  const crash = f.client({ CINDY_HOST_MODEL_ID: 'crash' });
  await assert.rejects(crash.open(), { code: -32603 });
  await crash.exit;
  assert.deepEqual(fs.readdirSync(path.join(crash.base, 'areal-acp/_root')), []);
  for (const [owner, prompt] of [['a', 'disconnect'], ['b', 'last']]) {
    const c = f.client({}, owner);
    await c.open();
    if (prompt === 'disconnect') await assert.rejects(c.prompt(prompt), { code: -32603 });
    else assert.equal((await c.prompt(prompt)).stopReason, 'end_turn');
    await c.exit;
    assert.equal(c.events.at(-1).id, 3);
    assert.equal(c.stderr, '');
  }
});

test('SIGTERM reaches a stubborn child promptly and cleanup beats the broker deadline', async t => {
  const c = fixture(t).client();
  await c.open();
  await c.prompt('stall');
  const root = path.join(c.base, 'areal-acp/_root');
  const dir = path.join(root, fs.readdirSync(root).find(name => !name.endsWith('.json')));
  assert.ok(fs.readdirSync(dir).some(name => name.endsWith('.toml')));
  const start = Date.now();
  c.child.kill('SIGTERM');
  await c.exit;
  assert.ok(Number(fs.readFileSync(path.join(dir, 'term'))) - start < 600);
  assert.ok(Date.now() - start < 1800);
  assert.ok(!fs.readdirSync(dir).some(name => name.endsWith('.toml')));
});

test('child keeps trusted toolchain paths and locale but no workspace paths or unrelated environment', async t => {
  const f = fixture(t);
  const tools = path.join(f.root, 'tools');
  const alias = path.join(f.root, 'alias');
  fs.mkdirSync(tools);
  fs.symlinkSync(f.work, alias);
  const c = f.client({
    PATH: [f.bin, '', '.', tools, tools, f.work, alias, '/tmp', '/missing-test-bin'].join(':'),
    LANG: 'en_US.UTF-8', LC_ALL: 'C', UNRELATED: 'private',
  });
  await c.open();
  const env = await c.prompt('env');
  const dirs = env.PATH.split(':');
  assert.deepEqual(dirs.slice(0, 2), [f.bin, tools]);
  assert.equal(dirs.filter(dir => dir === tools).length, 1);
  assert.ok(dirs.every(dir => path.isAbsolute(dir) && dir !== f.work && dir !== alias && fs.existsSync(dir)));
  assert.ok(dirs.includes('/usr/bin'));
  assert.ok(!dirs.includes(fs.realpathSync('/tmp')));
  assert.equal(env.LANG, 'en_US.UTF-8');
  assert.equal(env.LC_ALL, 'C');
  assert.equal(env.UNRELATED, undefined);
  assert.ok(env.HOME.startsWith(path.join(c.base, 'areal-acp/_root/')));
  await c.close();
});
