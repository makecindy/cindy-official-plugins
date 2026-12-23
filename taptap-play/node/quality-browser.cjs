'use strict';

// macOS self-checks. Chrome belongs to the resident worker, never to the
// disposable CLI. Only the bundled quality command may borrow it. No user profile.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const readline = require('node:readline');
const vendor = path.resolve(__dirname, '../vendor/playwright-core');
// Exactly what the bundled CLI asks for, for the main check and for the review
// rehearsal (CHROME_ARGS in its quality-run.mjs). These are process switches: a
// running Chrome cannot take them on later, so the resident browser starts with
// them. The last two keep the shell and the game in one renderer, as the review does.
const chromeArgs = [
  '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader',
  '--ignore-gpu-blocklist',
  '--mute-audio',
  '--autoplay-policy=no-user-gesture-required',
  '--disable-site-isolation-trials',
  '--disable-features=IsolateOrigins,site-per-process',
];
const endpointPattern = /^ws:\/\/127\.0\.0\.1:\d{1,5}\/[a-zA-Z0-9_-]{16,100}$/;

function browserPath() {
  if (
    process.platform !== 'darwin' ||
    process.env.TAPTAP_PLAY_CLI_BIN ||
    process.env.XD_QUALITY_PLAYWRIGHT ||
    process.env.XD_QUALITY_BROWSER ||
    process.env.CHROME ||
    !fs.existsSync(path.join(vendor, 'index.js'))
  )
    return null;
  return (
    [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      path.join(os.homedir(), 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
    ].find((file) => fs.existsSync(file)) || null
  );
}

async function launch(executablePath, timeout, signal) {
  const { chromium } = require(vendor);
  // Own the artifacts directory too. Only remove it when empty. A terminated
  // worker cannot otherwise run Playwright's normal temporary-folder cleanup.
  const artifactsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taptap-play-artifacts-'));
  const cleanup = () => {
    try {
      fs.rmdirSync(artifactsDir);
    } catch {}
  };
  const startup = Math.max(1, Math.min(timeout, 25000));
  try {
    const { guardLaunch } = require('./chrome-guard.cjs');
    const server = await guardLaunch(executablePath, artifactsDir, startup, signal, () =>
      chromium.launchServer({
        host: '127.0.0.1',
        port: 0,
        headless: true,
        executablePath,
        artifactsDir,
        args: [...chromeArgs],
        timeout: startup,
        handleSIGINT: false,
        handleSIGTERM: false,
        handleSIGHUP: false,
      })
    );
    server.once('close', cleanup);
    return server;
  } catch (error) {
    cleanup();
    throw error;
  }
}

async function disposeBrowser(b) {
  let timer;
  try {
    await Promise.race([
      b.close(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('Chrome close timeout')), 3000);
      }),
    ]);
  } catch {
    require('./chrome-guard.cjs').forceClose(b);
    try {
      await b.kill();
    } catch {}
  } finally {
    clearTimeout(timer);
  }
}

// One active check per browser and per real game directory. Never reuse a
// crashed, interrupted or timed-out session. A second game can run independently.
class QualityBrowsers {
  constructor({ start = launch, idleMs = 120000, maxRuns = 12, limit = 2, log = () => {} } = {}) {
    this.start = start;
    this.idleMs = idleMs;
    this.maxRuns = maxRuns;
    this.limit = limit;
    this.log = log;
    this.slots = new Set();
    this.pending = [];
    this.stopped = false;
  }
  reserve(key, executablePath, deadline) {
    if (this.stopped) return Promise.reject(Error('Self-check worker is stopping'));
    return new Promise((resolve, reject) => {
      const item = { key, executablePath, deadline, resolve, reject };
      item.timer = setTimeout(
        () => {
          const index = this.pending.indexOf(item);
          if (index >= 0) this.pending.splice(index, 1);
          reject(Error('等待自检浏览器超时，请稍后再试'));
        },
        Math.max(1, deadline - Date.now())
      );
      this.pending.push(item);
      this.pump();
    });
  }
  pump() {
    if (this.stopped) return;
    for (const item of [...this.pending]) {
      const all = [...this.slots];
      let slot = all.find((s) => s.key === item.key);
      if (slot && (slot.busy || slot.closing)) continue;
      if (slot && slot.executablePath !== item.executablePath) {
        void this.retire(slot);
        continue;
      }
      if (!slot && all.length >= this.limit) {
        const idle = all.find((s) => !s.busy && !s.closing);
        if (idle && !all.some((s) => s.closing)) void this.retire(idle);
        continue;
      }
      if (!slot) {
        slot = { key: item.key, executablePath: item.executablePath, uses: 0, busy: false, dead: false };
        this.slots.add(slot);
      }
      clearTimeout(slot.idle);
      clearTimeout(item.timer);
      this.pending.splice(this.pending.indexOf(item), 1);
      slot.busy = true;
      slot.abort = new AbortController();
      item.resolve(slot);
    }
  }
  retire(slot) {
    if (slot.closing) return slot.closing;
    slot.dead = true;
    clearTimeout(slot.idle);
    slot.closing = Promise.resolve()
      .then(async () => {
        const b = await slot.starting?.catch(() => null);
        if (b) await disposeBrowser(b);
      })
      .finally(() => {
        this.slots.delete(slot);
        this.pump();
      });
    return slot.closing;
  }
  async run(key, executablePath, timeoutMs, runChild) {
    const deadline = Date.now() + timeoutMs;
    const slot = await this.reserve(key, executablePath, deadline);
    let healthy = false;
    try {
      if (this.stopped || slot.dead || Date.now() >= deadline) throw Error('自检已停止或等待超时');
      if (!slot.starting) {
        slot.starting = Promise.resolve().then(() =>
          this.start(executablePath, deadline - Date.now(), slot.abort.signal)
        );
        const b = await slot.starting;
        b.once('close', () => {
          slot.dead = true;
          if (!slot.busy) void this.retire(slot);
        });
      }
      const browser = await slot.starting;
      if (this.stopped || slot.dead || Date.now() >= deadline) throw Error('自检浏览器已退出或启动超时');
      const endpoint = browser.wsEndpoint();
      if (!endpointPattern.test(endpoint)) throw Error('自检浏览器地址错误');
      const use = ++slot.uses;
      this.log('quality-browser pid=' + browser.process().pid + ' use=' + use);
      const result = await runChild({ endpoint, executablePath, signal: slot.abort.signal, deadline });
      if (!result.timedOut && result.code === 0 && (!result.signal || result.signal === 'json')) {
        try {
          const report = JSON.parse(result.stdout);
          healthy = report.browser?.used === true && report.ok !== false;
        } catch {}
      }
      return result;
    } finally {
      slot.busy = false;
      if (this.stopped || slot.dead || !healthy || slot.uses >= this.maxRuns) {
        await this.retire(slot);
      } else {
        // pump() retires the first idle slot. Keep recently used games at the end.
        this.slots.delete(slot);
        this.slots.add(slot);
        slot.idle = setTimeout(() => void this.retire(slot), this.idleMs);
        slot.idle.unref?.();
        this.pump();
      }
    }
  }
  close() {
    this.stopped = true;
    for (const item of this.pending.splice(0)) {
      clearTimeout(item.timer);
      item.reject(Error('自检工作进程正在退出'));
    }
    return Promise.all(
      [...this.slots].map((slot) => {
        slot.abort.abort();
        return this.retire(slot);
      })
    );
  }
}

// Send the ephemeral endpoint only through worker-owned stdin. Do not put
// it in arguments, logs, persisted game state or the CLI's JSON output.
function readLease(input) {
  return new Promise((resolve, reject) => {
    const lines = readline.createInterface({ input, crlfDelay: Infinity });
    let done = false;
    const finish = (error, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      lines.close();
      if (error) reject(error);
      else resolve(value);
    };
    const timer = setTimeout(() => finish(Error('Browser handshake timed out')), 8000);
    lines.once('line', (line) => {
      try {
        if (line.length > 4096) throw Error();
        const obj = JSON.parse(line);
        if (!endpointPattern.test(obj.endpoint) || typeof obj.executablePath !== 'string') throw Error();
        finish(null, obj);
      } catch {
        finish(Error('Invalid browser handshake'));
      }
    });
    lines.once('close', () => finish(Error('Missing browser handshake')));
    lines.once('error', () => finish(Error('Browser handshake failed')));
  });
}

async function connectClient(input) {
  const { endpoint, executablePath } = await readLease(input);
  const { chromium } = require(vendor);
  // Only this short-lived quality child sees the adapter. The shipped CLI,
  // preview, cover editor and publishing code stay byte-for-byte unchanged.
  chromium.launch = async (options) => {
    if (
      !options?.headless ||
      options.executablePath !== executablePath ||
      JSON.stringify(options.args) !== JSON.stringify(chromeArgs) ||
      Object.keys(options).some((k) => !['headless', 'executablePath', 'args'].includes(k))
    )
      throw Error('自检参数已变化，当前浏览器不可复用');
    try {
      return await chromium.connect(endpoint, { timeout: 12000 });
    } catch {
      throw Error('本机自检浏览器连接中断，请重试');
    }
  };
}
module.exports = { QualityBrowsers, browserPath, connectClient, readLease };
