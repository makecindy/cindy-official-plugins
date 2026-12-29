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

function lockError(code) {
  return Object.assign(new Error(`${code}: file busy`), { code });
}

function createHarness(t, {
  initialBinary = 'old-1.5.31',
  initialVersion = '1.5.31',
  nextVersion = '1.6.1',
  failedDownload = false,
  failedProbe = false,
  fsPatch,
} = {}) {
  const payload = Buffer.from(`new-binary-${nextVersion}`);
  const release = {
    version: nextVersion,
    sha512: createHash('sha512').update(payload).digest('hex'),
    url: `https://storage.googleapis.com/antigravity-public/antigravity-cli/agy-${nextVersion}.exe`,
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-win-activate-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'agy', 'bin');
  const target = path.join(bin, 'agy.exe');
  fs.mkdirSync(bin, { recursive: true });
  if (initialBinary !== null) fs.writeFileSync(target, initialBinary);

  const mockFetch = t.mock.method(globalThis, 'fetch', async url => {
    if (url.href !== release.url) return Response.json(release);
    if (failedDownload) return new Response(null, { status: 503 });
    return new Response(Readable.from([payload]), { headers: { 'content-length': String(payload.length) } });
  });
  t.after(() => mockFetch.mock.restore());

  const delays = [];
  const realFsPromises = require('node:fs/promises');
  const wrappedFsPromises = fsPatch ? fsPatch(realFsPromises, { bin, target }) : realFsPromises;
  const maintenance = require(path.join(root, 'cli-maintenance.cjs'));
  const dependencies = {
    'node:fs/promises': wrappedFsPromises,
    'node:timers/promises': {
      setTimeout: async (ms, _value, options) => {
        delays.push(ms);
        if (options?.signal?.aborted) {
          throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
        }
      },
    },
    './resolve-agy.js': {
      readCustomAgyConfig: () => ({ kind: 'none' }),
      detectAgy: () => {
        if (!fs.existsSync(target)) return { available: false };
        const content = fs.readFileSync(target, 'utf8');
        return {
          available: true,
          path: target,
          version: content === payload.toString('utf8') ? nextVersion : initialVersion,
        };
      },
    },
    './cli-maintenance.cjs': {
      ...maintenance,
      run: async () => ({ stdout: failedProbe ? '1.6.0' : nextVersion, stderr: '' }),
    },
  };
  const context = {
    module: {},
    process: { platform: 'win32', arch: 'x64', pid: 4242, env: { LOCALAPPDATA: dir } },
    URL,
    require: id => dependencies[id] ?? require(id),
  };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'cli-installer.cjs'), 'utf8'), context);
  return {
    bin,
    target,
    payload,
    release,
    delays,
    maintain: context.module.exports,
  };
}

test('Windows activation swaps a running agy.exe via .old and cleans stale backups on the next run', async t => {
  const lockedBackups = new Set();
  const staleBackup = 'agy.exe.999-0123456789abcdef.old';
  const unrelatedOld = 'notes.old';
  const fx = createHarness(t, {
    fsPatch: (real, { target }) => ({
      ...real,
      rename: async (from, to) => {
        if (to === target && fs.existsSync(target)) throw lockError('EPERM');
        if (from === target && to.endsWith('.old')) lockedBackups.add(to);
        return real.rename(from, to);
      },
      rm: async (file, options) => {
        if (lockedBackups.has(file)) throw lockError('EBUSY');
        return real.rm(file, options);
      },
    }),
  });
  fs.writeFileSync(path.join(fx.bin, staleBackup), 'stale-old-binary');
  fs.writeFileSync(path.join(fx.bin, unrelatedOld), 'keep-me');
  const matchingDirPath = path.join(fx.bin, 'agy.exe.777-fedcba9876543210.old');
  fs.mkdirSync(matchingDirPath);
  const symlinkPath = path.join(fx.bin, 'agy.exe.888-fedcba9876543210.old');
  let hasSymlink = false;
  try {
    fs.symlinkSync(path.join(fx.bin, unrelatedOld), symlinkPath);
    hasSymlink = true;
  } catch (error) {
    if (!(process.platform === 'win32' && ['EPERM', 'EACCES'].includes(error.code))) throw error;
  }

  const result = await fx.maintain({ action: 'update', version: fx.release.version });
  assert.deepEqual(result, { version: fx.release.version, state: 'installed' });
  assert.equal(fs.readFileSync(fx.target, 'utf8'), fx.payload.toString('utf8'));
  assert.equal(fs.existsSync(path.join(fx.bin, staleBackup)), false, 'stale backup removed');
  assert.equal(fs.existsSync(path.join(fx.bin, unrelatedOld)), true, 'unrelated .old file kept');
  assert.equal(fs.lstatSync(matchingDirPath).isDirectory(), true, 'directory matching backup pattern is never deleted');
  if (hasSymlink) {
    assert.equal(fs.lstatSync(symlinkPath).isSymbolicLink(), true, 'symlink matching backup pattern is never deleted');
  }
  const createdBackups = fs.readdirSync(fx.bin).filter(name => /^agy\.exe\.4242-[0-9a-f]{16}\.old$/i.test(name));
  assert.equal(createdBackups.length, 1, 'still-running backup remains until next update');
  assert.equal(fs.readFileSync(path.join(fx.bin, createdBackups[0]), 'utf8'), 'old-1.5.31');
});

test('Windows fresh install preserves the only old backup when downloading the replacement fails', async t => {
  const fx = createHarness(t, { initialBinary: null, failedDownload: true });
  const backup = path.join(fx.bin, 'agy.exe.999-0123456789abcdef.old');
  fs.writeFileSync(backup, 'recoverable-old-binary');

  const result = await fx.maintain({ action: 'install' });

  assert.deepEqual(result, { error: 'source' });
  assert.equal(fs.existsSync(fx.target), false, 'failed install does not create a target');
  assert.equal(fs.readFileSync(backup, 'utf8'), 'recoverable-old-binary', 'backup stays available for recovery');
});

test('Windows fresh install preserves the only old backup when the replacement fails verification', async t => {
  const fx = createHarness(t, { initialBinary: null, failedProbe: true });
  const backup = path.join(fx.bin, 'agy.exe.999-0123456789abcdef.old');
  fs.writeFileSync(backup, 'recoverable-old-binary');

  const result = await fx.maintain({ action: 'install' });

  assert.deepEqual(result, { error: 'verify' });
  assert.equal(fs.existsSync(fx.target), false, 'unverified install does not create a target');
  assert.equal(fs.readFileSync(backup, 'utf8'), 'recoverable-old-binary', 'backup stays available for recovery');
});

test('Windows fresh install removes stale backups only after activating the replacement', async t => {
  const fx = createHarness(t, { initialBinary: null });
  const backup = path.join(fx.bin, 'agy.exe.999-0123456789abcdef.old');
  fs.writeFileSync(backup, 'stale-old-binary');

  const result = await fx.maintain({ action: 'install' });

  assert.deepEqual(result, { version: fx.release.version, state: 'installed' });
  assert.equal(fs.readFileSync(fx.target, 'utf8'), fx.payload.toString('utf8'));
  assert.equal(fs.existsSync(backup), false, 'backup is removed after the new executable activates');
});

test('Windows activation retries transient Defender/indexer locks and leaves no .old file behind', async t => {
  let targetLocks = 2;
  let stagedLocks = 2;
  const fx = createHarness(t, {
    fsPatch: (real, { target }) => ({
      ...real,
      rename: async (from, to) => {
        if (to === target && fs.existsSync(target)) throw lockError('EBUSY');
        if (from === target && to.endsWith('.old') && targetLocks > 0) {
          targetLocks -= 1;
          throw lockError('EBUSY');
        }
        if (to === target && !fs.existsSync(target) && stagedLocks > 0) {
          stagedLocks -= 1;
          throw lockError('EPERM');
        }
        return real.rename(from, to);
      },
    }),
  });

  const result = await fx.maintain({ action: 'update', version: fx.release.version });
  assert.deepEqual(result, { version: fx.release.version, state: 'installed' });
  assert.equal(fs.readFileSync(fx.target, 'utf8'), fx.payload.toString('utf8'));
  assert.deepEqual(fs.readdirSync(fx.bin), ['agy.exe']);
  assert.equal(fx.delays.length, 4);
});

test('Windows activation rolls back .old backup when moving the new binary fails permanently', async t => {
  let rollbackLocks = 1;
  const fx = createHarness(t, {
    fsPatch: (real, { target }) => ({
      ...real,
      rename: async (from, to) => {
        if (to === target && fs.existsSync(target)) throw lockError('EPERM');
        if (to === target && !from.endsWith('.old')) throw lockError('EBUSY');
        if (from.endsWith('.old') && to === target && rollbackLocks > 0) {
          rollbackLocks -= 1;
          throw lockError('EBUSY');
        }
        return real.rename(from, to);
      },
    }),
  });

  const result = await fx.maintain({ action: 'update', version: fx.release.version });
  assert.deepEqual(result, { error: 'close-agy' });
  assert.equal(fs.readFileSync(fx.target, 'utf8'), 'old-1.5.31', 'original binary restored on rollback');
  assert.deepEqual(fs.readdirSync(fx.bin), ['agy.exe']);
  assert.ok(fx.delays.length >= 6, 'retried both activation and rollback');
});

test('Windows activation fails with close-agy and leaves original intact when target cannot be renamed', async t => {
  const fx = createHarness(t, {
    fsPatch: (real, { target }) => ({
      ...real,
      rename: async (from, to) => {
        if (to === target || from === target) throw lockError('EACCES');
        return real.rename(from, to);
      },
    }),
  });

  const result = await fx.maintain({ action: 'update', version: fx.release.version });
  assert.deepEqual(result, { error: 'close-agy' });
  assert.equal(fs.readFileSync(fx.target, 'utf8'), 'old-1.5.31');
  assert.deepEqual(fs.readdirSync(fx.bin), ['agy.exe']);
  assert.equal(fx.delays.length, 5);
});

test('Windows fresh install retries transient lock on the staged executable', async t => {
  let stagedLocks = 2;
  const fx = createHarness(t, {
    initialBinary: null,
    fsPatch: (real, { target }) => ({
      ...real,
      rename: async (from, to) => {
        if (to === target && stagedLocks > 0) {
          stagedLocks -= 1;
          throw lockError('EBUSY');
        }
        return real.rename(from, to);
      },
    }),
  });

  const result = await fx.maintain({ action: 'install' });
  assert.deepEqual(result, { version: fx.release.version, state: 'installed' });
  assert.equal(fs.readFileSync(fx.target, 'utf8'), fx.payload.toString('utf8'));
  assert.deepEqual(fs.readdirSync(fx.bin), ['agy.exe']);
  assert.equal(fx.delays.length, 2);
});
