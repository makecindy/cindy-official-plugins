import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const pluginDir = path.resolve(import.meta.dirname, '../../grok-acp');
const resolveGrok = require(path.join(pluginDir, 'resolve-grok.js'));

function makeFakeGrok(dir, body, name = 'grok') {
  const file = path.join(dir, name);
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return file;
}

test('parseGrokVersion extracts semver from official grok --version output', () => {
  assert.equal(resolveGrok.parseGrokVersion('grok 1.0.100 (a43f92cc35ed)'), '1.0.100');
  assert.equal(resolveGrok.parseGrokVersion('grok v2.3.4-beta.1'), '2.3.4-beta.1');
  assert.equal(resolveGrok.parseGrokVersion('not a version'), undefined);
});

test('detectGrok discovers grok in PATH / ~/.local/bin and handles missing or broken binaries', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grok-acp-detect-'));
  try {
    const emptyHome = path.join(root, 'empty-home');
    fs.mkdirSync(emptyHome, { recursive: true });

    const missing = await resolveGrok.detectGrok({
      env: { HOME: emptyHome, PATH: path.join(root, 'no-bin') },
      platform: 'darwin',
      locale: 'zh-CN',
    });
    assert.equal(missing.available, false);
    assert.equal(missing.reason, 'not-installed');
    assert.match(missing.message, /未找到 Grok CLI/);

    // Auto-discovers ~/.local/bin/grok even when PATH does not include it.
    const localBin = path.join(emptyHome, '.local', 'bin');
    fs.mkdirSync(localBin, { recursive: true });
    const fakeBin = makeFakeGrok(localBin, 'echo "grok 1.0.100 (a43f92cc35ed)"');

    const found = await resolveGrok.detectGrok({
      env: { HOME: emptyHome, PATH: '' },
      platform: 'darwin',
      locale: 'en',
    });
    assert.equal(found.available, true);
    assert.equal(found.source, 'auto');
    assert.equal(found.path, fakeBin);
    assert.equal(found.version, '1.0.100');

    // Non-zero exit from --version reports not-runnable.
    makeFakeGrok(localBin, 'echo "boom" >&2; exit 2');
    const broken = await resolveGrok.detectGrok({
      env: { HOME: emptyHome, PATH: '' },
      platform: 'darwin',
      locale: 'en',
    });
    assert.equal(broken.available, false);
    assert.equal(broken.reason, 'not-runnable');
    assert.match(broken.detail, /boom/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('chooseGrok validates custom paths and never silently falls back when broken', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grok-acp-choose-'));
  try {
    const home = path.join(root, 'home');
    const autoBin = path.join(home, '.local', 'bin');
    const customDir = path.join(root, 'custom');
    fs.mkdirSync(autoBin, { recursive: true });
    fs.mkdirSync(customDir, { recursive: true });

    makeFakeGrok(autoBin, 'echo "grok 1.0.99 (auto)"');
    const customGrok = makeFakeGrok(customDir, 'echo "grok 1.0.100 (custom)"');
    const wrongName = makeFakeGrok(customDir, 'echo "grok 1.0.100"', 'not-grok');
    const env = { HOME: home, PATH: autoBin };

    assert.deepEqual(await resolveGrok.chooseGrok('relative/grok', { env, platform: 'darwin' }), {
      ok: false,
      error: 'invalid-path',
    });
    assert.equal((await resolveGrok.chooseGrok(wrongName, { env, platform: 'darwin' })).error, 'not-grok');
    assert.equal(
      (await resolveGrok.chooseGrok(path.join(customDir, 'grok-missing'), { env, platform: 'darwin' })).error,
      'not-grok',
    );
    assert.equal(
      (await resolveGrok.chooseGrok(path.join(root, 'missing-dir', 'grok'), { env, platform: 'darwin' })).error,
      'not-found',
    );

    const saved = await resolveGrok.chooseGrok(customGrok, { env, platform: 'darwin' });
    assert.deepEqual(saved, { ok: true, path: customGrok, version: '1.0.100' });

    const detected = await resolveGrok.detectGrok({ env, platform: 'darwin' });
    assert.equal(detected.available, true);
    assert.equal(detected.source, 'chosen');
    assert.equal(detected.path, customGrok);

    // Removing chosen grok must report unavailable instead of falling back to autoBin.
    fs.rmSync(customGrok);
    const unavailable = await resolveGrok.detectGrok({ env, platform: 'darwin', locale: 'en' });
    assert.equal(unavailable.available, false);
    assert.equal(unavailable.source, 'chosen');
    assert.equal(unavailable.reason, 'not-runnable');

    // Clearing chosen path restores automatic discovery.
    assert.deepEqual(resolveGrok.clearChosenGrok({ env, platform: 'darwin' }), { ok: true });
    const restored = await resolveGrok.detectGrok({ env, platform: 'darwin' });
    assert.equal(restored.available, true);
    assert.equal(restored.source, 'auto');
    assert.equal(restored.version, '1.0.99');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('resolveGrokChoice and detectGrok share runtime validation and never fall back from a broken chosen path', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grok-acp-choice-sync-'));
  try {
    const home = path.join(root, 'home');
    const badBin = path.join(root, 'bad-bin');
    const goodBin = path.join(root, 'good-bin');
    const customDir = path.join(root, 'custom');
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(badBin, { recursive: true });
    fs.mkdirSync(goodBin, { recursive: true });
    fs.mkdirSync(customDir, { recursive: true });

    makeFakeGrok(badBin, 'echo "stale install broken" >&2; exit 2');
    const goodGrok = makeFakeGrok(goodBin, 'echo "grok 1.0.100 (good)"');
    const env = { HOME: home, PATH: `${badBin}:${goodBin}` };

    const choice = await resolveGrok.resolveGrokChoice({ env, platform: 'darwin' });
    const detected = await resolveGrok.detectGrok({ env, platform: 'darwin', locale: 'en' });
    assert.equal(choice.source, 'auto');
    assert.equal(choice.path, goodGrok);
    assert.equal(choice.version, '1.0.100');
    assert.equal(detected.available, true);
    assert.equal(detected.path, choice.path);

    // Choose a custom binary, then break it in place (still executable): neither detect nor launch may fall back to PATH.
    const customGrok = makeFakeGrok(customDir, 'echo "grok 1.0.101 (custom)"');
    assert.equal((await resolveGrok.chooseGrok(customGrok, { env, platform: 'darwin' })).ok, true);
    makeFakeGrok(customDir, 'echo "custom broken" >&2; exit 3');

    const brokenChoice = await resolveGrok.resolveGrokChoice({ env, platform: 'darwin' });
    const brokenDetect = await resolveGrok.detectGrok({ env, platform: 'darwin', locale: 'en' });
    assert.equal(brokenChoice.source, 'chosen');
    assert.equal(brokenChoice.path, null);
    assert.equal(brokenChoice.chosen, customGrok);
    assert.equal(brokenChoice.reason, 'not-runnable');
    assert.match(brokenChoice.detail, /custom broken/);
    assert.equal(brokenDetect.available, false);
    assert.equal(brokenDetect.source, 'chosen');
    assert.equal(brokenDetect.path, customGrok);
    assert.match(brokenDetect.detail, /custom broken/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('worker.js handles detect, setGrokPath, clearGrokPath, and JSON-RPC error codes over stdio', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grok-acp-worker-'));
  try {
    const home = path.join(root, 'home');
    const customDir = path.join(root, 'custom');
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(customDir, { recursive: true });
    const fakeBin = makeFakeGrok(customDir, 'echo "grok 1.0.100 (worker-test)"');

    const child = spawn(process.execPath, [path.join(pluginDir, 'worker.js')], {
      env: { ...process.env, HOME: home, PATH: '' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const replies = [];
    let buffer = '';
    child.stdout.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let nl;
      while ((nl = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line) replies.push(JSON.parse(line));
      }
    });

    const waitForCount = (count) => new Promise((resolve, reject) => {
      const deadline = setTimeout(() => reject(new Error(`Timed out waiting for ${count} replies`)), 5000);
      const poll = setInterval(() => {
        if (replies.length >= count) {
          clearInterval(poll);
          clearTimeout(deadline);
          resolve();
        }
      }, 15);
    });

    const sendAndWait = (payload, expectedCount) => {
      child.stdin.write(typeof payload === 'string' ? payload : JSON.stringify(payload) + '\n');
      return waitForCount(expectedCount);
    };

    await sendAndWait({ jsonrpc: '2.0', id: 1, method: 'detect', params: { locale: 'en' } }, 1);
    await sendAndWait({ jsonrpc: '2.0', id: 2, method: 'setGrokPath', params: { path: fakeBin } }, 2);
    await sendAndWait({ jsonrpc: '2.0', id: 3, method: 'detect', params: { locale: 'zh-CN' } }, 3);
    await sendAndWait({ jsonrpc: '2.0', id: 4, method: 'clearGrokPath', params: {} }, 4);
    await sendAndWait({ jsonrpc: '2.0', id: 5, method: 'unknownMethod', params: {} }, 5);
    await sendAndWait('{invalid-json\n', 6);
    child.stdin.end();
    const exitCode = await new Promise((resolve) => child.on('close', resolve));
    assert.equal(exitCode, 0);

    const byId = new Map(replies.map((msg) => [msg.id, msg]));
    assert.equal(byId.get(1).result.available, false);
    assert.equal(byId.get(2).result.ok, true);
    assert.equal(byId.get(2).result.version, '1.0.100');
    assert.equal(byId.get(3).result.available, true);
    assert.equal(byId.get(3).result.source, 'chosen');
    assert.equal(byId.get(4).result.ok, true);
    assert.equal(byId.get(5).error.code, -32601);
    assert.equal(byId.get(null).error.code, -32700);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
