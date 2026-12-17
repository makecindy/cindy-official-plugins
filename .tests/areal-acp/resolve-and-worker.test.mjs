import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fixture, plugin } from './harness.mjs';
import resolver from '../../areal-acp/resolve-areal.js';

test('complete bundle, stable versions, no workspace binaries or inherited secrets', async t => {
  const f = fixture(t);
  const env = { PATH: ':relative:' + f.bin, HOME: f.root };
  assert.equal(resolver.supported('areal 0.1.30'), null);
  assert.equal(resolver.supported('areal 0.1.31-beta'), null);
  assert.equal(resolver.supported('areal 0.2.0'), '0.2.0');
  const binary = path.join(f.bin, 'areal');
  assert.equal((await resolver.detect({ env, workspace: f.work })).binary, binary);
  assert.throws(() => resolver.bundle(binary, f.root));
  const linked = path.join(f.work, 'bin');
  fs.mkdirSync(linked);
  fs.symlinkSync(binary, path.join(linked, 'areal'));
  fs.symlinkSync(linked, path.join(f.root, 'linked-bin'));
  assert.throws(() => resolver.bundle(path.join(f.root, 'linked-bin/areal'), f.work));
  fs.writeFileSync(path.join(f.work, 'package.json'), '{}');
  assert.throws(() => resolver.bundle(path.join(linked, 'areal')));
  fs.unlinkSync(path.join(f.lib, 'areal-runtime-fs'));
  assert.throws(() => resolver.bundle(binary, f.work));
});

test('probe cancellation terminates a pending executable', async t => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.bin, 'areal'), '#!/bin/sh\nexec /bin/sleep 15\n');
  const controller = new AbortController();
  const probe = resolver.detect({ env: { PATH: f.bin }, signal: controller.signal });
  setTimeout(() => controller.abort(), 80);
  const start = Date.now();
  assert.deepEqual(await probe, { available: false, reason: 'cancelled' });
  assert.ok(Date.now() - start < 3000);
});

test('worker reports only version and availability through the host worker contract', async t => {
  const c = fixture(t).client({}, 'a', 'worker.js');
  assert.deepEqual(await c.rpc('detect'), { version: '0.1.31', available: true });
  await assert.rejects(c.rpc('run'), { code: -32601 });
  c.child.stdin.end();
  await c.exit;
});

test('resident page publishes routing metadata and localized errors without paths', async () => {
  const publications = [];
  let handler, status = { available: false, reason: 'missing' };
  const cindy = {
    request: async () => ({ context: { uiLocale: 'zh-CN' } }),
    node: { request: async () => ({ ok: true, result: status }) },
    onHostMessage: fn => { handler = fn; },
  };
  vm.runInNewContext(fs.readFileSync(path.join(plugin, 'main.js'), 'utf8'), {
    cindy, fetch: async (url, opts) => {
      assert.equal(url, '/harnesses');
      assert.equal(opts.method, 'PUT');
      publications.push(JSON.parse(opts.body).harnesses[0]);
      return { ok: true };
    },
  });
  await new Promise(setImmediate);
  assert.match(publications[0].message, /安装/);
  status = { available: true, version: '0.1.31', path: '/private' };
  handler({ type: 'harnesses-refresh-requested' });
  await new Promise(setImmediate);
  assert.deepEqual(publications[1], { id: 'areal', available: true, version: '0.1.31', modes: ['default', 'plan'], defaultMode: 'default' });
  const manifest = JSON.parse(fs.readFileSync(path.join(plugin, 'ghost.json')));
  assert.deepEqual(manifest.harnesses[0].hostModelRouting.protocols, ['openai-chat']);
  assert.equal(manifest.node.inheritEnv, undefined);
  assert.ok(fs.readFileSync(path.join(plugin, manifest.icon)).toString('base64').length + 22 < 65536);
});

test('a dotfiles checkout at HOME allows .local but not nested projects or the workspace', async t => {
  const f = fixture(t);
  fs.mkdirSync(path.join(f.root, '.git'));
  const local = path.join(f.root, '.local');
  fs.mkdirSync(local);
  fs.renameSync(f.bin, path.join(local, 'bin'));
  fs.renameSync(path.dirname(f.lib), path.join(local, 'libexec'));
  const env = { HOME: f.root, PATH: '' };
  const binary = path.join(local, 'bin/areal');
  assert.equal((await resolver.detect({ env, workspace: f.work })).binary, binary);
  assert.throws(() => resolver.bundle(binary, f.root, f.root));
  const repo = path.join(f.root, 'repo');
  fs.cpSync(local, repo, { recursive: true });
  fs.mkdirSync(path.join(repo, '.git'));
  assert.throws(() => resolver.bundle(path.join(repo, 'bin/areal'), f.work, f.root));
});

test('an unsupported version takes precedence over a later broken bundle', async t => {
  const f = fixture(t);
  const invalid = path.join(f.root, 'invalid/bin');
  fs.mkdirSync(invalid, { recursive: true });
  fs.writeFileSync(path.join(invalid, 'areal'), '');
  fs.writeFileSync(path.join(f.bin, 'areal'), '#!/bin/sh\necho areal 0.1.30\n');
  const exists = fs.existsSync;
  t.mock.method(fs, 'existsSync', file => file.endsWith('/bin/areal') && !file.startsWith(f.root) ? false : exists(file));
  assert.equal((await resolver.detect({ env: { PATH: f.bin + ':' + invalid } })).reason, 'version');
});

test('resident refresh requests during a probe coalesce into one fresh check', async () => {
  const first = Promise.withResolvers();
  let probes = 0, channel;
  const results = [];
  const cindy = {
    node: { request: () => ++probes === 1 ? first.promise : Promise.resolve({ ok: true, result: { available: true } }) },
    request: async () => null, onHostMessage() {},
  };
  vm.runInNewContext(fs.readFileSync(path.join(plugin, 'main.js'), 'utf8'), {
    cindy, fetch: async () => ({ ok: true }),
    BroadcastChannel: class { constructor() { channel = this; } postMessage(data) { results.push(data.available); } },
  });
  channel.onmessage({ data: 'refresh' });
  channel.onmessage({ data: 'refresh' });
  assert.equal(probes, 1);
  first.resolve({ ok: true, result: { available: false } });
  await new Promise(setImmediate);
  assert.equal(probes, 2);
  assert.deepEqual(results, [true]);
});

test('another settings page requesting refresh does not replace the displayed status', async () => {
  let channel;
  const nodes = {};
  const document = { documentElement: {}, querySelector: key => nodes[key] ??= {} };
  await vm.runInNewContext(fs.readFileSync(path.join(plugin, 'settings.js'), 'utf8'), {
    cindy: { request: async () => null }, document, setTimeout, clearTimeout,
    BroadcastChannel: class { constructor() { channel = this; } postMessage() {} },
  });
  channel.onmessage({ data: { available: true, version: '0.1.31' } });
  channel.onmessage({ data: 'refresh' });
  assert.equal(nodes['[role=status]'].textContent, 'AReaL CLI 0.1.31');
});

test('only fixed read-only Homebrew locations accept a different owner', () => {
  const other = { uid: process.getuid() + 1, mode: 0o755 };
  for (const prefix of ['/home/linuxbrew/.linuxbrew', '/opt/homebrew', '/usr/local']) {
    const binary = prefix + '/Cellar/areal/0.1.31/bin/areal';
    assert.equal(resolver.trustedOwner(binary, other), true);
    assert.equal(resolver.trustedOwner(binary, { ...other, mode: 0o775 }), false);
    assert.equal(resolver.trustedOwner(binary, { ...other, mode: 0o757 }), false);
    assert.equal(resolver.trustedOwner(prefix + '-other/bin/areal', other), false);
  }
  assert.equal(resolver.trustedOwner('/home/linuxbrew', other), true);
  assert.equal(resolver.trustedOwner('/home/linuxbrew/bin/areal', other), false);
});
