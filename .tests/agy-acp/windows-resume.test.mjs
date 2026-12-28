import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const root = fileURLToPath(new URL('../../cindy-antigravity-acp/', import.meta.url));
const payload = Buffer.from(Array.from({ length: 100000 }, (_, i) => i % 251));
const release = { version: '2.0.0', sha512: createHash('sha512').update(payload).digest('hex'),
  url: 'https://storage.googleapis.com/antigravity-public/antigravity-cli/fixture.exe' };

// A fresh worker per attempt. Never run a downloaded binary or resolve a real installation.
const worker = `
  const [root, dir, origin, config] = process.argv.slice(1);
  const { release, probe, cancel, timeout, crash, arch, changed, install, race } = JSON.parse(config);
  const fs = require('node:fs'), path = require('node:path');
  const target = path.join(dir, 'agy', 'bin', 'agy.exe');
  if (timeout === 'stall') {
    const schedule = setTimeout;
    global.setTimeout = (fn, ms, ...args) => schedule(fn, ms === 90000 ? 500 : ms, ...args);
  }
  if (timeout === 'budget') {
    const deadline = AbortSignal.timeout;
    AbortSignal.timeout = ms => deadline(ms === 720000 ? 500 : ms);
  }
  // Pause the old observer immediately before reclaim, and the winner just after publication.
  const request = global.fetch;
  if (race) {
    const io = fs.promises;
    const lock = path.join(path.dirname(target), '.agy-download.lock');
    const { mkdir, rmdir, rename } = io;
    if (race === 'A') io.rmdir = async (file, ...args) => {
      if (file === lock) {
        io.rmdir = rmdir;
        await request(origin + '/reclaim');
      }
      return rmdir(file, ...args);
    };
    if (race === 'contender' || race === 'crash') io.rename = async (from, to) => {
      if (to === lock) {
        if (race === 'crash') process.exit(4);
        await request(origin + '/reclaim');
      }
      return rename(from, to);
    };
    if (race === 'B') {
      io.mkdir = async (file, ...args) => {
        const result = await mkdir(file, ...args);
        if (file === lock) await request(origin + '/publish');
        return result;
      };
      io.rename = async (from, to) => {
        await rename(from, to);
        if (to === lock) await request(origin + '/publish');
      };
    }
  }
  const maintenance = require(path.join(root, 'cli-maintenance.cjs'));
  let checks = 0;
  const dependencies = {
    './resolve-agy.js': {
      readCustomAgyConfig: () => ({ kind: 'none' }),
      detectAgy: () => {
        if (!fs.existsSync(target)) return { available: false };
        if (['A', 'B', 'contender'].includes(race)) {
          return { available: true, path: target, version: fs.readFileSync(target, 'utf8') };
        }
        const old = fs.readFileSync(target, 'utf8') === 'old';
        const version = changed && ++checks > 1 ? '3.0.0' : old ? '1.0.0' : release.version;
        return { available: true, path: target, version };
      },
    },
    './cli-maintenance.cjs': { ...maintenance, run: async () => {
      if (race === 'crash-at-probe') process.exit(5);
      if (race === 'lost-owner') {
        const lock = path.join(path.dirname(target), '.agy-download.lock');
        fs.renameSync(lock, path.join(dir, 'displaced'));
        fs.mkdirSync(lock);
      }
      return { stdout: probe || release.version, stderr: '' };
    } },
  };
  const context = { module: {}, process: { platform: 'win32', arch: arch || 'x64', env: { LOCALAPPDATA: dir } },
    URL, require: id => dependencies[id] ?? require(id) };
  require('node:vm').runInNewContext(fs.readFileSync(path.join(root, 'cli-installer.cjs'), 'utf8'), context);
  global.fetch = async (url, options) => {
    if (url.hostname.endsWith('.run.app')) return Response.json(release);
    if (url.origin !== 'https://storage.googleapis.com' || options.redirect !== 'manual') process.exit(2);
    return request(origin + url.pathname, options);
  };
  const maintain = context.module.exports;
  const progress = [];
  maintain({ action: install ? 'install' : 'update', version: release.version, op: 'test' }, (_, data) => {
    for (const event of data?.events || []) {
      if (event.step === 'download' && (cancel === 'immediate' || cancel === 'another-op')) {
        maintain({ action: 'cancel', op: cancel === 'immediate' ? 'test' : cancel });
      }
      if (event.loaded === undefined) continue;
      progress.push(event.loaded);
      if (crash && event.loaded) process.exit(3);
      if (cancel === 'test' && event.loaded) maintain({ action: 'cancel', op: cancel });
    }
  }).then(result => console.log(JSON.stringify({ result, progress })));
`;

async function fixture(t, { first = 'drop', second = 'ok', tag = '"one"', install = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-resume-'));
  const bin = path.join(dir, 'agy', 'bin');
  const target = path.join(bin, 'agy.exe');
  fs.mkdirSync(bin, { recursive: true });
  if (!install) fs.writeFileSync(target, 'old');
  const requests = [];
  let started;
  const firstRequest = new Promise(resolve => { started = resolve; });
  const server = http.createServer((req, res) => {
    const range = req.headers.range;
    const mode = [first, second][requests.length] || 'ok';
    const offset = range && mode !== 'ignore' ? Number(range.slice(6, -1)) : 0;
    const partial = mode === 'drop' || mode === 'stall' || mode === 'unbounded';
    const body = payload.subarray(offset, partial ? (offset ? 80000 : 60000) : undefined);
    const entry = { range, validator: req.headers['if-range'], bytes: 0 };
    requests.push(entry);
    started(res);
    if (mode === 'new-target') return res.writeHead(302, { Location: '/another-object' }).end();
    if (mode === 'redirect') return res.writeHead(302, { Location: 'https://example.test/file' }).end();
    if (mode === '416' || mode === '412') return res.writeHead(Number(mode)).end();
    if (tag) res.setHeader('ETag', mode === 'changed' ? '"two"' : tag);
    if (mode !== 'unbounded') res.setHeader('Content-Length', payload.length - offset);
    if (offset || mode === 'unsolicited') {
      res.statusCode = 206;
      res.setHeader('Content-Range', 'bytes ' + offset + '-99999/100000');
      if (mode === 'wrong-start') res.setHeader('Content-Range', 'bytes 59999-99999/100000');
      if (mode === 'wrong-end') res.setHeader('Content-Range', 'bytes 60000-99998/100000');
      if (mode === 'wrong-total') res.setHeader('Content-Range', 'bytes 60000-99999/100001');
      if (mode === 'wrong-length') res.setHeader('Content-Length', 39999);
      if (mode === 'multipart') res.setHeader('Content-Type', 'multipart/byteranges');
      if (mode === 'encoded') res.setHeader('Content-Encoding', 'gzip');
      if (mode === 'no-tag') res.removeHeader('ETag');
    }
    entry.bytes = body.length;
    if (partial) res.write(body, () => {
      if (mode !== 'stall') setTimeout(() => res.destroy(), 100);
    });
    else res.end(mode === 'corrupt' ? Buffer.alloc(body.length) : body);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.close();
    server.closeAllConnections();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  async function attempt(options = {}) {
    const origin = 'http://127.0.0.1:' + server.address().port;
    const { stdout } = await promisify(execFile)(process.execPath,
      ['-e', worker, root, dir, origin, JSON.stringify({ release, install, ...options })], { timeout: 10000, windowsHide: true });
    const { result, progress } = JSON.parse(stdout);
    t.diagnostic(JSON.stringify({ result, progress, requests, files: fs.readdirSync(bin) }));
    if (result.error && install) assert.ok(!fs.existsSync(target));
    else if (result.error) assert.equal(fs.readFileSync(target, 'utf8'), options.expectedTarget || 'old');
    else assert.ok(fs.readFileSync(target).equals(payload));
    return result;
  }
  return { attempt, requests, bin, firstRequest };
}

test('Windows managed update resumes after disconnect in a new process', async t => {
  const { attempt, requests, bin } = await fixture(t);
  assert.deepEqual(await attempt(), { error: 'download-interrupted', version: release.version });
  assert.equal((await attempt()).state, 'installed');
  assert.deepEqual(requests[1], { range: 'bytes=60000-', validator: '"one"', bytes: 40000 });
  assert.deepEqual(fs.readdirSync(bin), ['agy.exe']);
});

for (const timeout of ['stall', 'budget']) {
  test('Windows retains progress on ' + timeout + ' timeout', async t => {
    const { attempt, requests } = await fixture(t, { first: 'stall' });
    assert.deepEqual(await attempt({ timeout }), { error: 'download-timeout', version: release.version });
    assert.equal((await attempt()).state, 'installed');
    assert.equal(requests[1].bytes, 40000);
  });
}

test('Windows recovers a dead worker lock and resumes after abrupt exit', async t => {
  const { attempt, requests, bin } = await fixture(t, { first: 'stall' });
  await assert.rejects(attempt({ crash: true }), { code: 3 });
  assert.equal((await attempt()).state, 'installed');
  assert.equal(requests[1].range, 'bytes=60000-');
  assert.deepEqual(fs.readdirSync(bin), ['agy.exe']);
});

test('Windows explicit cancel discards the resumed transfer and keeps the old CLI', async t => {
  const { attempt, bin } = await fixture(t, { second: 'stall' });
  assert.ok((await attempt()).error);
  assert.equal((await attempt({ cancel: 'test' })).error, 'cancelled');
  assert.deepEqual(fs.readdirSync(bin), ['agy.exe']);
});

test('Windows concurrent updates cannot share the writer or cancel another operation', async t => {
  const { attempt, requests, firstRequest } = await fixture(t, { first: 'stall' });
  const pending = attempt({ cancel: 'another-op' });
  const response = await Promise.race([firstRequest, pending]);
  const competing = await attempt();
  requests[0].bytes += 40000;
  response.end(payload.subarray(60000));
  assert.equal((await pending).state, 'installed');
  assert.equal(competing.error, 'busy');
  assert.equal(requests.length, 1);
});

for (const second of ['ignore', '416', '412', 'multipart', 'changed', 'no-tag', 'wrong-start', 'wrong-end', 'wrong-total',
  'wrong-length', 'encoded']) {
  test('Windows restarts safely on a range response with ' + second, async t => {
    const { attempt, requests, bin } = await fixture(t, { second });
    assert.ok((await attempt()).error);
    assert.equal((await attempt()).state, 'installed');
    assert.equal(requests[1].range, 'bytes=60000-');
    assert.equal(requests.length, second === 'ignore' ? 2 : 3);
    assert.equal(requests.at(-1).bytes, payload.length);
    if (second !== 'ignore') assert.equal(requests.at(-1).range, undefined);
    assert.deepEqual(fs.readdirSync(bin), ['agy.exe']);
  });
}

for (const reason of ['weak', 'missing', 'unbounded', 'expired', 'version', 'arch', 'url', 'digest', 'broken metadata']) {
  test('Windows does not send Range with ' + reason + ' cache identity', async t => {
    const tag = reason === 'weak' ? 'W/"one"' : reason === 'missing' ? '' : '"one"';
    const { attempt, requests, bin } = await fixture(t, { tag, first: reason === 'unbounded' ? reason : 'drop' });
    const previous = { ...release };
    if (reason === 'version') previous.version = '1.9.9';
    if (reason === 'url') previous.url += '?revision=old';
    if (reason === 'digest') previous.sha512 = '0'.repeat(128);
    assert.ok((await attempt({ release: previous, arch: reason === 'arch' ? 'arm64' : 'x64' })).error);
    if (reason === 'expired') fs.utimesSync(path.join(bin, '.agy-download.part'), 0, 0);
    if (reason === 'broken metadata') fs.writeFileSync(path.join(bin, '.agy-download.json'), '{');
    if (!tag || reason === 'weak' || reason === 'unbounded') assert.deepEqual(fs.readdirSync(bin), ['agy.exe']);
    assert.equal((await attempt()).state, 'installed');
    assert.equal(requests[1].range, undefined);
    assert.deepEqual(fs.readdirSync(bin), ['agy.exe']);
  });
}

for (const reason of ['corrupt', 'prefix', 'probe', 'redirect', 'unsolicited']) {
  test('Windows preserves the old CLI on ' + reason + ' failure', async t => {
    const { attempt, bin } = await fixture(t, { first: reason === 'unsolicited' ? reason : 'drop', second: reason });
    if (reason !== 'unsolicited') assert.ok((await attempt()).error);
    if (reason === 'prefix') fs.writeFileSync(path.join(bin, '.agy-download.part'), Buffer.alloc(60000));
    const result = await attempt(reason === 'probe' ? { probe: '1.1.0' } : {});
    assert.equal(result.error, reason === 'probe' ? 'verify' :
      ['redirect', 'unsolicited'].includes(reason) ? 'source' : 'integrity');
    if (reason !== 'redirect') assert.deepEqual(fs.readdirSync(bin), ['agy.exe']);
  });
}

test('Windows first install resumes twice without activating a partial file', async t => {
  const { attempt, requests, bin } = await fixture(t, { install: true, second: 'drop' });
  assert.ok((await attempt()).error);
  assert.ok((await attempt()).error);
  assert.equal((await attempt()).state, 'installed');
  assert.deepEqual(requests.map(r => r.bytes), [60000, 20000, 20000]);
  assert.equal(requests[2].range, 'bytes=80000-');
  assert.deepEqual(fs.readdirSync(bin), ['agy.exe']);
});

test('Windows refuses a stale update if the installation changed during lookup', async t => {
  const { attempt, requests, bin } = await fixture(t);
  assert.equal((await attempt({ changed: true })).error, 'busy');
  assert.equal(requests.length, 0);
  assert.deepEqual(fs.readdirSync(bin), ['agy.exe']);
});

test('Windows drops the cache on cancel before the resumed response', async t => {
  const { attempt, bin } = await fixture(t);
  assert.ok((await attempt()).error);
  assert.equal((await attempt({ cancel: 'immediate' })).error, 'cancelled');
  assert.deepEqual(fs.readdirSync(bin), ['agy.exe']);
});

test('Windows does not reuse a strong ETag from a different redirect target', async t => {
  const { attempt, requests } = await fixture(t, { second: 'new-target' });
  assert.ok((await attempt()).error);
  assert.equal((await attempt()).state, 'installed');
  assert.deepEqual(requests.map(r => r.range), [undefined, 'bytes=60000-', 'bytes=60000-', undefined]);
});

test('a crash before publishing the claim leaves no blocking lock', async t => {
  const { attempt, requests, bin } = await fixture(t, { first: 'ok' });
  await assert.rejects(attempt({ race: 'crash' }), { code: 4 });
  assert.equal(requests.length, 0);
  assert.equal((await attempt()).state, 'installed');
  assert.deepEqual(fs.readdirSync(bin), ['agy.exe']);
});

test('a crashed probe leaves a staged executable that the next owner can reclaim', async t => {
  const { attempt, bin } = await fixture(t, { first: 'ok' });
  await assert.rejects(attempt({ race: 'crash-at-probe' }), { code: 5 });
  const lock = path.join(bin, '.agy-download.lock');
  const [owner] = fs.readdirSync(lock);
  assert.ok(fs.existsSync(path.join(lock, owner, 'agy.exe')));
  assert.equal(fs.readFileSync(path.join(bin, 'agy.exe'), 'utf8'), 'old');
  assert.equal((await attempt()).state, 'installed');
  assert.deepEqual(fs.readdirSync(bin), ['agy.exe']);
});

test('a recent empty lock and a live legacy owner are never reclaimed by age', async t => {
  const { attempt, bin, requests } = await fixture(t);
  const lock = path.join(bin, '.agy-download.lock');
  fs.mkdirSync(lock);
  assert.equal((await attempt()).error, 'busy');
  const owner = String(process.pid);
  fs.mkdirSync(path.join(lock, owner));
  fs.utimesSync(lock, 0, 0);
  assert.equal((await attempt()).error, 'busy');
  assert.deepEqual(fs.readdirSync(lock), [owner]);
  assert.equal(requests.length, 0);
});

test('loss of ownership during probe prevents activation and leaves the replacement lock alone', async t => {
  const { attempt, bin } = await fixture(t, { first: 'ok' });
  assert.equal((await attempt({ race: 'lost-owner' })).error, 'busy');
  assert.deepEqual(fs.readdirSync(bin), ['.agy-download.lock', 'agy.exe']);
});

test('a newer target appearing during the download is preserved', async t => {
  const { attempt, firstRequest, bin, requests } = await fixture(t, { first: 'stall' });
  const pending = attempt({ expectedTarget: '3.0.0' });
  const response = await Promise.race([firstRequest, pending]);
  fs.writeFileSync(path.join(bin, 'agy.exe'), '3.0.0');
  requests[0].bytes += 40000;
  response.end(payload.subarray(60000));
  assert.equal((await pending).error, 'busy');
  assert.deepEqual(fs.readdirSync(bin), ['agy.exe']);
});

for (const [observer, description] of [
  ['A', 'an old empty-lock observer cannot remove a new claim and downgrade the winner'],
  ['contender', 'two workers observing an absent lock cannot both publish a claim'],
]) test(description, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-reclaim-'));
  const bin = path.join(dir, 'agy', 'bin');
  const lock = path.join(bin, '.agy-download.lock');
  const target = path.join(bin, 'agy.exe');
  fs.mkdirSync(bin, { recursive: true });
  if (observer === 'A') {
    fs.mkdirSync(lock);
    fs.utimesSync(lock, 0, 0);
  }
  fs.writeFileSync(target, '1.0.0');

  const gates = new Map();
  const events = [];
  const server = http.createServer((req, res) => {
    events.push(req.url);
    if (req.url.endsWith('/3.0.0')) res.end('3.0.0');
    else if (req.url.endsWith('/2.0.0')) gates.get('oldGet')(res);
    else gates.get(req.url)(res);
  });
  const gate = name => new Promise(resolve => gates.set(name, resolve));
  const reclaim = gate('/reclaim'), publish = gate('/publish'), oldGet = gate('oldGet');
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.close();
    server.closeAllConnections();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function run(race, version) {
    const origin = 'http://127.0.0.1:' + server.address().port;
    const candidate = { version, url: release.url + '/' + version,
      sha512: createHash('sha512').update(version).digest('hex') };
    const { stdout } = await promisify(execFile)(process.execPath,
      ['-e', worker, root, dir, origin, JSON.stringify({ race, release: candidate })], { timeout: 10000, windowsHide: true });
    const { result } = JSON.parse(stdout);
    events.push({ race, result, installed: fs.readFileSync(target, 'utf8') });
    return result;
  }

  const a = run(observer, '2.0.0');
  const stale = await Promise.race([reclaim, a]);
  const b = run('B', '3.0.0');
  const winner = await Promise.race([publish, b]);
  stale.end();
  // If A also enters the transfer, finish B first to expose the stale overwrite.
  const late = await Promise.race([oldGet, a]);
  winner.end();
  const newer = await b;
  late.end?.('2.0.0');
  const older = await a;
  t.diagnostic(JSON.stringify(events));
  assert.equal(newer.state, 'installed');
  assert.equal(older.error, 'busy');
  assert.ok(!events.some(event => typeof event === 'string' && event.endsWith('/2.0.0')));
  assert.equal(fs.readFileSync(target, 'utf8'), '3.0.0');
  assert.deepEqual(fs.readdirSync(bin), ['agy.exe']);
});
