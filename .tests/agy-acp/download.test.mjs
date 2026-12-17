import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = fileURLToPath(new URL('../../cindy-antigravity-acp/', import.meta.url));
const require = createRequire(import.meta.url);

test('Windows managed update downloads the full 281153824-byte 1.5.25 executable', async t => {
  const length = 281153824;
  const chunk = Buffer.alloc(1024 * 1024);
  function* payload() {
    for (let left = length; left > 0; left -= chunk.length) yield chunk.subarray(0, Math.min(left, chunk.length));
  }
  const hash = createHash('sha512');
  for (const part of payload()) hash.update(part);
  const release = { version: '1.5.25', sha512: hash.digest('hex'),
    url: 'https://storage.googleapis.com/antigravity-public/antigravity-cli/fixture.exe' };
  t.mock.method(globalThis, 'fetch', async url => url.href === release.url
    ? new Response(Readable.from(payload()), { headers: { 'content-length': String(length) } })
    : Response.json(release));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-update-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const target = path.join(dir, 'agy', 'bin', 'agy.exe');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, 'old');
  const maintenance = require(path.join(root, 'cli-maintenance.cjs'));
  const dependencies = {
    './resolve-agy.js': {
      readCustomAgyConfig: () => ({ kind: 'none' }),
      detectAgy: () => ({ available: true, path: target, version: fs.statSync(target).size === length ? '1.5.25' : '1.5.24' }),
    },
    './cli-maintenance.cjs': { ...maintenance, run: async file => {
      assert.equal(fs.statSync(file).size, length);
      return { stdout: release.version, stderr: '' };
    } },
  };
  const context = { module: {}, process: { platform: 'win32', arch: 'x64', env: { LOCALAPPDATA: dir } },
    URL, require: id => dependencies[id] ?? require(id) };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'cli-installer.cjs'), 'utf8'), context);
  assert.deepEqual(await context.module.exports({ action: 'update', version: release.version }),
    { version: release.version, state: 'installed' });
  assert.deepEqual(fs.readdirSync(path.dirname(target)), ['agy.exe']);
});

test('download distinguishes the hard cap from length and SHA-512 failures', async t => {
  const { download } = require(path.join(root, 'cli-maintenance.cjs'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-limit-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const origin = 'https://storage.googleapis.com';
  const digest = createHash('sha512').update('abcd').digest('hex');
  async function attempt(name, body, header, expected, size) {
    const response = new Response(body, { headers: header ? { 'content-length': header } : {} });
    const fetch = t.mock.method(globalThis, 'fetch', async () => response);
    try {
      const run = download(origin, [origin], path.join(dir, name), 'sha512', digest, 4, size);
      if (expected) await assert.rejects(run, { maintenanceCode: expected });
      else assert.equal(await run, 4);
    } finally { fetch.mock.restore(); }
  }
  await attempt('boundary', 'abcd', '4');
  await attempt('declared-over-cap', 'abcd', '5', 'package-too-large');
  await attempt('stream-over-cap', 'abcde', undefined, 'package-too-large');
  await attempt('truncated', 'abc', '4', 'integrity');
  await attempt('short-header', 'abcd', '3', 'integrity');
  await attempt('expected-size', 'abcd', undefined, 'integrity', 3);
  await attempt('corrupt', 'abce', '4', 'integrity');
});
