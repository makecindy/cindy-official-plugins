'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Readable } = require('node:stream');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const Module = require('node:module');
const { pathToFileURL } = require('node:url');
const { spawn } = require('node:child_process');
const { guardLaunch } = require('../taptap-play/node/chrome-guard.cjs');
const { setTimeout: wait } = require('node:timers/promises');
const { QualityBrowsers, connectClient, readLease } = require('../taptap-play/node/quality-browser.cjs');
const ok = { code: 0, stdout: JSON.stringify({ browser: { used: true } }) };
const run = (p, key, fn = async () => ok, timeout = 3000) => p.run(key, '/browser', timeout, fn);
function fake(options) {
  const opened = [],
    closed = [];
  const p = new QualityBrowsers({
    start: async () => {
      const b = new EventEmitter(),
        pid = opened.length + 1;
      b.process = () => ({ pid });
      b.wsEndpoint = () => 'ws://127.0.0.1:1234/0123456789abcdef' + pid;
      b.close = async () => {
        closed.push(pid);
        b.emit('close');
      };
      b.kill = async () => closed.push('force-' + pid);
      opened.push(b);
      return b;
    },
    ...options,
  });
  return { p, opened, closed };
}

test('two checks of the same game reuse Chrome until worker shutdown', async () => {
  const { p, opened, closed } = fake();
  await run(p, 'A');
  await run(p, 'A');
  assert.equal(opened.length, 1);
  await p.close();
  assert.deepEqual(closed, [1]);
  assert.equal(p.slots.size, 0);
});

test('a third game evicts the least recently used idle browser', async (t) => {
  const { p, opened, closed } = fake();
  t.after(() => p.close());
  for (const game of ['A', 'B', 'A', 'C', 'A']) await run(p, game);
  assert.deepEqual(closed, [2]);
  assert.equal(opened.length, 3);
});

test('same game is serialized, distinct games run independently, maximum two', async () => {
  const { p, opened } = fake();
  let active = 0,
    peak = 0;
  const inUse = new Set();
  const step = (key) =>
    run(p, key, async () => {
      assert(!inUse.has(key));
      inUse.add(key);
      peak = Math.max(peak, ++active);
      await wait(24);
      active--;
      inUse.delete(key);
      return ok;
    });
  await Promise.all(['A', 'B', 'A', 'C', 'D', 'B'].map(step));
  assert.equal(peak, 2);
  assert.equal(p.pending.length, 0);
  assert(p.slots.size <= 2);
  await p.close();
  assert(opened.length >= 4);
});

test('timeout, invalid response and failed browser invalidate the instance', async () => {
  const { p, opened, closed } = fake();
  for (const result of [
    { timedOut: true, code: 'timeout' },
    { code: 0, stdout: '{' },
    { code: 0, stdout: '{"browser":{"used":false}}' },
    { code: 1, stdout: '' },
  ]) {
    await run(p, 'A', async () => result);
    assert.equal(p.slots.size, 0);
  }
  await assert.rejects(
    run(p, 'A', async () => {
      throw Error('spawn failed');
    }),
    /spawn failed/
  );
  assert.equal(opened.length, 5);
  assert.equal(closed.length, 5);
  await p.close();
});

test('idle and maximum uses retire only after the active job finishes', async () => {
  const { p, closed } = fake({ idleMs: 35, maxRuns: 2 });
  await run(p, 'A');
  await run(p, 'A', async () => {
    await wait(60);
    assert.equal(closed.length, 0);
    return ok;
  });
  assert.deepEqual(closed, [1]);
  await run(p, 'A');
  await wait(90);
  assert.deepEqual(closed, [1, 2]);
  await p.close();
});

test('expired queue does not interrupt running jobs', async () => {
  const { p } = fake({ limit: 1 });
  const hold = run(p, 'a', async () => {
    await wait(85);
    return ok;
  });
  await assert.rejects(run(p, 'b', undefined, 15), /超时/);
  await hold;
  await p.close();
});

test('shutdown cancels active checks and queued checks, no further launches', async () => {
  const { p, closed } = fake({ limit: 1 });
  const running = run(
    p,
    'a',
    async ({ signal }) => new Promise((resolve) => signal.addEventListener('abort', () => resolve({ code: 1 })))
  );
  await wait(12);
  const next = assert.rejects(run(p, 'b'), /退出/);
  await Promise.all([p.close(), running, next]);
  assert.deepEqual(closed, [1]);
  await assert.rejects(run(p, 'a'), /stopping/);
});

test('crashed and failed-to-start browsers can be reacquired', async () => {
  const { p, opened } = fake();
  const start = p.start;
  p.start = async () => {
    throw Error('not ready');
  };
  await assert.rejects(run(p, 'A'), /not ready/);
  p.start = start;
  await run(p, 'A');
  opened[0].emit('close');
  await run(p, 'A');
  assert.equal(opened.length, 2);
  await p.close();
});

test('private handshake accepts only a local browser and rejects truncation', async () => {
  const msg = { endpoint: 'ws://127.0.0.1:1234/0123456789abcdef', executablePath: '/mock' };
  const data = JSON.stringify(msg) + '\n';
  assert.deepEqual(await readLease(Readable.from([data.slice(0, 5), data.slice(5)])), msg);
  for (const text of ['', data.replace('127.0.0.1', 'example.test'), 'x'.repeat(4100) + '\n', '{}\n']) {
    await assert.rejects(readLease(Readable.from([text])), /handshake/);
  }
});

test('a failed graceful close falls back to killing only that browser', async () => {
  const { p, opened, closed } = fake();
  await run(p, 'A');
  await run(p, 'B');
  opened[0].close = async () => {
    throw Error('close failed');
  };
  await run(p, 'A', async () => ({ code: 1, timedOut: true }));
  assert.deepEqual(closed, ['force-1']);
  await run(p, 'B');
  assert.equal(opened.length, 2);
  await p.close();
  assert.deepEqual(closed, ['force-1', 2]);
});

// The real bundled self-check and review rehearsal, on a stand-in Playwright: CI has
// neither the vendored copy nor Chrome. Nothing here repeats the expected switches, so
// a CLI sync that changes them on one side only fails.
const NODE_DIR = path.resolve(__dirname, '../taptap-play/node');
const LEASE = { endpoint: 'ws://127.0.0.1:1234/0123456789abcdef', executablePath: '/mock/Chrome' };
async function loadBundledQualityModules(t) {
  const source = fs.readFileSync(path.join(NODE_DIR, 'taptap-play.mjs'), 'utf8');
  const name = (file) => {
    const found = [...source.matchAll(new RegExp(`^const (__mod\\d+_${file}_mjs) = `, 'gm'))];
    assert.equal(found.length, 1, `${file}.mjs in the bundled CLI`);
    return found[0][1];
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taptap-play-args-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'cli.mjs');
  fs.writeFileSync(file, `${source}\nexport { ${name('quality_run')} as testMain, ${name('quality_review')} as testReview };\n`);
  const { testMain: main, testReview: review } = await import(pathToFileURL(file).href);
  return { dir, main, review };
}
async function bundledQuality(t) {
  const { dir, main, review } = await loadBundledQualityModules(t);
  // One finished size is enough to reach the rehearsal. Its steps fail on this page-less browser.
  return (chromium) =>
    main.runBrowser({
      pw: { chromium },
      executablePath: LEASE.executablePath,
      server: {},
      game: {},
      profiles: [{ name: 'phone' }],
      resume: () => ({ name: 'phone' }),
      review: (launch) => review.runReview(launch, { server: {}, dir, game: {} }),
    });
}
const pageless = () => ({
  version: () => '1',
  newContext: async () => {
    throw Error('no pages here');
  },
  close: async () => {},
});
function standIn(t, chromium) {
  const load = Module._load;
  t.after(() => (Module._load = load));
  Module._load = function (request, ...rest) {
    if (request === path.resolve(NODE_DIR, '../vendor/playwright-core')) return { chromium };
    if (request === './chrome-guard.cjs') return { guardLaunch: (exe, dir, ms, signal, start) => start() };
    return load.call(this, request, ...rest);
  };
}
async function requestedLaunches(t) {
  const asked = [];
  const quality = await bundledQuality(t);
  await quality({
    launch: async (options) => {
      asked.push(options);
      return pageless();
    },
  });
  assert.equal(asked.length, 2, 'the main check and the rehearsal each ask for a browser');
  return { quality, asked };
}

test('the resident browser starts with the switches of the bundled check and rehearsal', async (t) => {
  const { asked } = await requestedLaunches(t);
  let started;
  standIn(t, {
    launchServer: async (options) => {
      started = options;
      return new EventEmitter();
    },
  });
  const server = await new QualityBrowsers().start(LEASE.executablePath, 1000);
  server.emit('close');
  assert.equal(started.executablePath, LEASE.executablePath);
  assert.equal(started.headless, true);
  for (const options of asked) assert.deepEqual(options.args, started.args);
});

test('the bundled check and its rehearsal both run on the resident browser', async (t) => {
  const { quality } = await requestedLaunches(t);
  const used = [];
  const chromium = {
    connect: async (endpoint) => {
      used.push(endpoint);
      return pageless();
    },
  };
  standIn(t, chromium);
  await connectClient(Readable.from([JSON.stringify(LEASE) + '\n']));
  const { review } = await quality(chromium);
  assert.equal(review.failed, undefined);
  assert.ok(review.steps.length > 0, 'the rehearsal started');
  assert.deepEqual(used, [LEASE.endpoint, LEASE.endpoint]);
});

test('any other launch request is refused before it reaches the resident browser', async (t) => {
  const [good] = (await requestedLaunches(t)).asked;
  const chromium = { connect: async () => assert.fail('connected') };
  standIn(t, chromium);
  await connectClient(Readable.from([JSON.stringify(LEASE) + '\n']));
  const { args } = good;
  const refused = [
    ...args.map((_, i) => ({ ...good, args: args.filter((_, j) => j !== i) })),
    { ...good, args: [...args, args.at(-1)] },
    { ...good, args: [...args, '--disable-web-security'] },
    { ...good, args: [...args].reverse() },
    { ...good, args: undefined },
    { ...good, headless: false },
    { ...good, executablePath: '/other/Chrome' },
    { ...good, channel: 'chrome' },
    undefined,
  ];
  for (const options of refused) await assert.rejects(chromium.launch(options), /自检参数已变化/);
});

test(
  'macOS reaps an unresponsive launcher before Playwright returns a browser',
  {
    skip: process.platform !== 'darwin',
    timeout: 15000,
  },
  async () => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'playwright_chromiumdev_profile-'));
    const artifacts = fs.mkdtempSync(path.join(os.tmpdir(), 'taptap-play-artifacts-'));
    let child;
    try {
      const launch = () =>
        new Promise((resolve, reject) => {
          // A dedicated fixture process never reaches "ready". Its own exit timer
          // also bounds the lifetime if the guard regresses.
          child = spawn(
            process.execPath,
            [
              '-e',
              'setTimeout(() => process.exit(1), 8000)',
              '--',
              '--user-data-dir=' + profile,
              '--remote-debugging-pipe',
            ],
            { detached: true, stdio: 'ignore' }
          );
          child.once('error', reject);
          child.once('exit', () => reject(Error('launcher exited')));
        });
      await assert.rejects(guardLaunch(process.execPath, artifacts, 1000, undefined, launch), /launcher exited/);
      assert.equal(child.signalCode, 'SIGKILL');
      for (let i = 0; i < 50 && (fs.existsSync(profile) || fs.existsSync(artifacts)); i++) await wait(100);
      assert(!fs.existsSync(profile));
      assert(!fs.existsSync(artifacts));
    } finally {
      if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      fs.rmSync(profile, { recursive: true, force: true });
      fs.rmSync(artifacts, { recursive: true, force: true });
    }
  }
);

test('Windows findBrowser falls back to SystemDrive, HOMEDRIVE and C: when ProgramFiles vars are omitted', async (t) => {
  const { main } = await loadBundledQualityModules(t);
  const { findBrowser } = main;
  const existsIn = (files) => {
    const set = new Set(files.map((f) => f.toLowerCase()));
    return (candidate) => set.has(String(candidate).toLowerCase());
  };

  // Matches Cindy worker allowlist: LOCALAPPDATA + ProgramData + SystemDrive, no ProgramFiles.
  const workerEnv = {
    LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local',
    ProgramData: 'C:\\ProgramData',
    SystemDrive: 'C:',
  };
  assert.deepEqual(
    findBrowser(null, {
      platform: 'win32',
      env: workerEnv,
      existsSync: existsIn(['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe']),
    }),
    { path: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', source: 'system' }
  );
  assert.deepEqual(
    findBrowser(null, {
      platform: 'win32',
      env: workerEnv,
      existsSync: existsIn(['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe']),
    }),
    { path: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', source: 'system' }
  );

  // Non-C: SystemDrive (with or without trailing slash).
  assert.deepEqual(
    findBrowser(null, {
      platform: 'win32',
      env: { SystemDrive: 'D:\\' },
      existsSync: existsIn(['D:\\Program Files\\Google\\Chrome\\Application\\chrome.exe']),
    }),
    { path: 'D:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', source: 'system' }
  );

  // HOMEDRIVE fallback when SystemDrive is missing or blank.
  assert.deepEqual(
    findBrowser(null, {
      platform: 'win32',
      env: { SystemDrive: '   ', HOMEDRIVE: 'E:' },
      existsSync: existsIn(['E:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe']),
    }),
    { path: 'E:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', source: 'system' }
  );

  // Default C: fallback when both SystemDrive and HOMEDRIVE are absent.
  assert.deepEqual(
    findBrowser(null, {
      platform: 'win32',
      env: {},
      existsSync: existsIn(['C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe']),
    }),
    { path: 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe', source: 'system' }
  );

  // ProgramW6432 is checked before the fixed drive fallback.
  assert.deepEqual(
    findBrowser(null, {
      platform: 'win32',
      env: { ProgramW6432: 'F:\\Apps64', SystemDrive: 'C:' },
      existsSync: existsIn([
        'F:\\Apps64\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      ]),
    }),
    { path: 'F:\\Apps64\\Google\\Chrome\\Application\\chrome.exe', source: 'system' }
  );
});

test('Windows findBrowser preserves env override priority, existing root order and deduplicates paths', async (t) => {
  const { main } = await loadBundledQualityModules(t);
  const { findBrowser, windowsBrowserCandidates } = main;

  // XD_QUALITY_BROWSER and CHROME overrides win over system paths.
  assert.deepEqual(
    findBrowser(null, {
      platform: 'win32',
      env: {
        XD_QUALITY_BROWSER: 'C:\\custom\\chrome.exe',
        CHROME: 'C:\\other\\chrome.exe',
        PROGRAMFILES: 'C:\\Program Files',
      },
      existsSync: () => true,
    }),
    { path: 'C:\\custom\\chrome.exe', source: 'env' }
  );
  assert.deepEqual(
    findBrowser(null, {
      platform: 'win32',
      env: {
        CHROME: 'C:\\other\\chrome.exe',
        PROGRAMFILES: 'C:\\Program Files',
      },
      existsSync: () => true,
    }),
    { path: 'C:\\other\\chrome.exe', source: 'env' }
  );

  // Existing PROGRAMFILES -> PROGRAMFILES(X86) -> LOCALAPPDATA -> ProgramW6432 -> fixed drive order.
  const ordered = windowsBrowserCandidates({
    ProgramFiles: 'D:\\PF',
    'ProgramFiles(x86)': 'D:\\PF86',
    LocalAppData: 'D:\\Local',
    ProgramW6432: 'D:\\PF64',
    SystemDrive: 'C:',
  });
  assert.deepEqual(ordered, [
    'D:\\PF\\Google\\Chrome\\Application\\chrome.exe',
    'D:\\PF\\Microsoft\\Edge\\Application\\msedge.exe',
    'D:\\PF86\\Google\\Chrome\\Application\\chrome.exe',
    'D:\\PF86\\Microsoft\\Edge\\Application\\msedge.exe',
    'D:\\Local\\Google\\Chrome\\Application\\chrome.exe',
    'D:\\Local\\Microsoft\\Edge\\Application\\msedge.exe',
    'D:\\PF64\\Google\\Chrome\\Application\\chrome.exe',
    'D:\\PF64\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ]);

  // Deduplicates case-insensitively across slash styles, trailing slashes, ProgramW6432 and fixed fallbacks.
  const deduped = windowsBrowserCandidates({
    PROGRAMFILES: 'C:/Program Files/',
    'PROGRAMFILES(X86)': 'C:\\Program Files (x86)\\',
    LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local',
    ProgramW6432: 'c:\\program files',
    SystemDrive: 'c:',
  });
  assert.deepEqual(deduped, [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Users\\alice\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Users\\alice\\AppData\\Local\\Microsoft\\Edge\\Application\\msedge.exe',
  ]);

  // Verified probe calls are deduplicated and Playwright executable remains the final fallback.
  const checked = [];
  const pw = { chromium: { executablePath: () => 'C:\\pw\\chrome.exe' } };
  assert.deepEqual(
    findBrowser(pw, {
      platform: 'win32',
      env: {
        PROGRAMFILES: 'C:\\Program Files',
        ProgramW6432: 'C:\\Program Files\\',
        SystemDrive: 'C:',
      },
      existsSync: (candidate) => {
        checked.push(candidate);
        return candidate === 'C:\\pw\\chrome.exe';
      },
    }),
    { path: 'C:\\pw\\chrome.exe', source: 'playwright' }
  );
  assert.equal(new Set(checked.map((c) => c.toLowerCase())).size, checked.length);
  assert.equal(findBrowser(null, { platform: 'win32', env: {}, existsSync: () => false }), null);
});
