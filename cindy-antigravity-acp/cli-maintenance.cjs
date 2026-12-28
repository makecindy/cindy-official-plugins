'use strict';

const { createHash, randomBytes } = require('node:crypto');
const { execFile, spawn } = require('node:child_process');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { promisify } = require('node:util');

const versionPattern = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z.-]+)?$/;

function compareVersions(a, b) {
  if (!a || !b || !versionPattern.test(a) || !versionPattern.test(b)) return null;
  const split = value => value.split('+')[0].match(/^(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/);
  const left = split(a), right = split(b);
  for (let i = 1; i <= 3; i++) {
    if (left[i] !== right[i]) return Number(left[i]) > Number(right[i]) ? 1 : -1;
  }
  if (!left[4] || !right[4]) return Number(!left[4]) - Number(!right[4]);
  const x = left[4].split('.'), y = right[4].split('.');
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if (x[i] === y[i]) continue;
    if (x[i] === undefined || y[i] === undefined) return x[i] === undefined ? -1 : 1;
    const xn = /^\d+$/.test(x[i]), yn = /^\d+$/.test(y[i]);
    if (xn && yn) return Number(x[i]) > Number(y[i]) ? 1 : -1;
    if (xn !== yn) return xn ? -1 : 1;
    return x[i] > y[i] ? 1 : -1;
  }
  return 0;
}

function fail(code, resumeVersion) {
  throw Object.assign(new Error(code), { maintenanceCode: code, resumeVersion });
}

async function fetchOfficial(url, origins, signal, headers) {
  for (let redirects = 0; redirects < 4; redirects++) {
    const target = new URL(url);
    if (!origins.includes(target.origin) || target.username || target.password) fail('source');
    const response = await fetch(target, { redirect: 'manual', signal, headers }).catch(() => fail('source'));
    if ((response.ok && response.body) || (headers?.Range && [412, 416].includes(response.status))) {
      return { response, target: target.href };
    }
    await response.body?.cancel();
    if (![301, 302, 303, 307, 308].includes(response.status) || !response.headers.get('location')) fail('source');
    url = new URL(response.headers.get('location'), target).href;
  }
  fail('source');
}

async function json(url, headers) {
  const { response } = await fetchOfficial(url, [new URL(url).origin], AbortSignal.timeout(15000), headers);
  try {
    let size = 0;
    const chunks = [];
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > 256 * 1024) fail('source');
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch { fail('source'); }
}

// Never unlink a shared lock by name. A published lock always contains its unique
// owner's stage, so even a delayed rmdir of an old empty lock cannot remove it.
const claimPrefix = '.agy-claim-';
const ownerPattern = /^([1-9]\d*)-[a-f0-9]{32}$/;

function deadOwner(owner) {
  // Also recognize PID-only stages left behind by an earlier worker.
  const pid = ownerPattern.exec(owner)?.[1] ?? (/^[1-9]\d*$/.test(owner) ? owner : null);
  if (!pid) return false;
  try { process.kill(Number(pid), 0); }
  catch (error) { return error.code === 'ESRCH'; }
  return false;
}

async function reclaimWindowsLock(lock) {
  const stat = await fs.lstat(lock).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!stat) return;
  if (!stat.isDirectory()) fail('busy');
  const entries = await fs.readdir(lock);
  if (entries.length === 1 && deadOwner(entries[0])) {
    const abandoned = path.join(lock, entries[0]);
    if (!(await fs.lstat(abandoned)).isDirectory()) fail('busy');
    await fs.rm(path.join(abandoned, 'agy.exe'), { force: true });
    await fs.rmdir(abandoned).catch(() => fail('busy'));
  } else if (entries.length || Date.now() - stat.mtimeMs < 30000) fail('busy');
  await fs.rmdir(lock).catch(() => fail('busy'));
}

async function windowsStage(bin) {
  const lock = path.join(bin, '.agy-download.lock');
  await reclaimWindowsLock(lock);
  // A crash before publication can leave only an empty private claim and stage.
  for (const entry of await fs.readdir(bin, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith(claimPrefix)) continue;
    const name = entry.name.slice(claimPrefix.length);
    if (!ownerPattern.test(name) || !deadOwner(name)) continue;
    const abandoned = path.join(bin, entry.name);
    await fs.rmdir(path.join(abandoned, name)).catch(() => {});
    await fs.rmdir(abandoned).catch(() => {});
  }

  const owner = process.pid + '-' + randomBytes(16).toString('hex');
  const claim = path.join(bin, claimPrefix + owner);
  await fs.mkdir(claim);
  try {
    await fs.mkdir(path.join(claim, owner));
    // Same-volume rename publishes both directories at once. It cannot replace
    // another non-empty claim, even if both workers observed an absent lock.
    await fs.rename(claim, lock);
    return path.join(lock, owner);
  } catch (error) {
    await fs.rmdir(path.join(claim, owner)).catch(() => {});
    await fs.rmdir(claim).catch(() => {});
    if (['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes(error.code)) fail('busy');
    throw error;
  }
}

const fingerprint = value => createHash('sha256').update(value).digest('hex');
const strongTag = tag => typeof tag === 'string' && /^"[!#-~]{0,512}"$/.test(tag);
const identity = response => (response.headers.get('content-encoding') ?? 'identity').toLowerCase() === 'identity';

function downloadCache({ bin, version, arch }, url, digest, maxBytes) {
  const part = path.join(bin, '.agy-download.part');
  const info = path.join(bin, '.agy-download.json');
  // Never persist the manifest URL or redirect query string.
  const key = fingerprint(JSON.stringify([version, arch, url, digest]));
  async function clear() {
    await fs.rm(info, { force: true });
    await fs.rm(part, { force: true });
  }
  async function read() {
    try {
      const meta = await fs.lstat(info);
      const file = await fs.lstat(part);
      const age = Date.now() - file.mtimeMs;
      if (meta.isFile() && meta.size <= 2048 && file.isFile() && file.nlink === 1 &&
          age >= 0 && age < 24 * 3600000 && file.size > 0) {
        const saved = JSON.parse(await fs.readFile(info, 'utf8'));
        if (saved?.key === key && strongTag(saved.etag) && Number.isSafeInteger(saved.total) &&
            file.size < saved.total && saved.total <= maxBytes && /^[a-f0-9]{64}$/.test(saved.target)) {
          return { ...saved, offset: file.size, dev: file.dev, ino: file.ino };
        }
      }
    } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    }
    await clear();
  }
  async function save(target, etag, total) {
    const data = { key, target: fingerprint(target), etag, total };
    await fs.writeFile(info, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
  }
  return { part, read, clear, save };
}

function matchesRange({ response, target }, saved) {
  const { offset, total } = saved;
  const headers = response.headers;
  return response.status === 206 && saved.target === fingerprint(target) &&
    headers.get('etag') === saved.etag && identity(response) &&
    !/^multipart\//i.test(headers.get('content-type')) &&
    headers.get('content-range') === `bytes ${offset}-${total - 1}/${total}` &&
    (!headers.has('content-length') || Number(headers.get('content-length')) === total - offset);
}

// A failed range negotiation gets one clean GET. A 200 already is that full GET.
async function requestPackage(url, origins, signal, cache, saved) {
  const headers = cache ? { 'Accept-Encoding': 'identity' } : undefined;
  if (saved) {
    const attempt = await fetchOfficial(url, origins, signal, {
      ...headers, Range: `bytes=${saved.offset}-`, 'If-Range': saved.etag,
    });
    if (matchesRange(attempt, saved)) return { ...attempt, offset: saved.offset };
    const full = attempt.response.status === 200 && !attempt.response.headers.has('content-range');
    if (!full) await attempt.response.body?.cancel();
    await cache.clear();
    if (full) return attempt;
  }
  return fetchOfficial(url, origins, signal, headers);
}

/** onBytes(received, total?) counts the entire package, including a verified range's prefix. */
async function download(url, origins, file, algorithm, digest, maxBytes, size, onBytes, windows) {
  const cache = windows && downloadCache(windows, url, digest, maxBytes);
  const cancel = windows?.signal;
  const stall = new AbortController();
  // Leave time for manifest lookup, verification and activation inside the 14 minute host budget.
  const signal = windows ? AbortSignal.any([cancel, stall.signal, AbortSignal.timeout(720000)]) :
    AbortSignal.timeout(420000);
  let timer;
  let response;
  let keep = false;
  try {
    const saved = await cache?.read();
    keep = !!saved;
    if (cache) timer = setTimeout(() => stall.abort(), 90000);
    const request = await requestPackage(url, origins, signal, cache, saved);
    response = request.response;
    const offset = request.offset || 0;
    keep = !!offset;
    if (!offset && (response.status !== 200 || response.headers.has('content-range'))) fail('source');
    const length = response.headers.get('content-length');
    const declared = length === null ? undefined : Number(length);
    if (size > maxBytes || declared > maxBytes) fail('package-too-large');
    // Fetch decodes content-encoded responses; their wire length may differ from the file size.
    const wireSize = identity(response) && Number.isSafeInteger(declared) ? declared : undefined;
    const total = offset ? saved.total : size ?? wireSize;
    const etag = response.headers.get('etag');
    const resumable = cache && strongTag(etag) && (offset > 0 || (wireSize > 0 && wireSize === total));
    const hash = createHash(algorithm);
    if (resumable && !offset) await cache.save(request.target, etag, total);
    let received = offset;
    onBytes?.(received, total);
    const output = await fs.open(resumable ? cache.part : file, offset ? 'r+' : 'wx', 0o600);
    try {
      if (offset) {
        const stat = await output.stat();
        // Recheck the opened file after the network round trip, before writing through it.
        if (!stat.isFile() || stat.nlink !== 1 || stat.size !== offset ||
            stat.dev !== saved.dev || stat.ino !== saved.ino) fail('integrity');
      }
      // Await each write so a disconnect cannot discard buffered bytes reported as downloaded.
      for await (const chunk of response.body) {
        signal.throwIfAborted();
        timer?.refresh();
        received += chunk.byteLength;
        if (received > maxBytes) fail('package-too-large');
        if (total !== undefined && received > total) fail('integrity');
        if (!resumable) hash.update(chunk);
        const { bytesWritten } = await output.write(chunk, 0, chunk.byteLength, received - chunk.byteLength);
        if (bytesWritten !== chunk.byteLength) fail('integrity');
        keep = resumable && received < total;
        onBytes?.(received, total);
      }
    } finally {
      await output.close();
    }
    signal.throwIfAborted();
    clearTimeout(timer);
    if (!received || (total !== undefined && received !== total)) fail('integrity');
    if (resumable) {
      // Verify the complete staged bytes, including any prefix saved by a previous process.
      await fs.rename(cache.part, file);
      const stat = await fs.lstat(file);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size !== received) fail('integrity');
      for await (const chunk of createReadStream(file, { signal })) hash.update(chunk);
    }
    if (hash.digest('hex') !== digest) fail('integrity');
    return received;
  } catch (error) {
    if (cancel?.aborted) fail('cancelled');
    if (['integrity', 'package-too-large'].includes(error.maintenanceCode)) keep = false;
    if (windows && signal.aborted) fail('download-timeout', keep ? windows.version : undefined);
    if (keep && error instanceof TypeError) fail('download-interrupted', windows.version);
    throw error;
  } finally {
    clearTimeout(timer);
    if (response && !response.bodyUsed) await response.body.cancel().catch(() => {});
    if (cache && (!keep || cancel.aborted)) await cache.clear();
  }
}

function run(file, args, options = {}) {
  return promisify(execFile)(file, args, {
    encoding: 'utf8', maxBuffer: 1024 * 1024, windowsHide: true, timeout: 30000, ...options,
  });
}

/**
 * Waits for a child started with piped output and hands each output line to onLine, so long
 * installers can show what they are doing. Rejects like run() on a failed exit, with the last
 * output lines in error.output.
 */
function watch(child, { timeout = 30000, onLine, kill = target => target.kill() } = {}) {
  return new Promise((resolve, reject) => {
    const tail = [];
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; kill(child); }, timeout);
    const emit = line => {
      if (!line.trim()) return;
      tail.push(line);
      if (tail.length > 20) tail.shift();
      onLine?.(line);
    };
    for (const output of [child.stdout, child.stderr]) {
      if (!output) continue;
      let rest = '';
      output.setEncoding('utf8');
      output.on('data', chunk => {
        const lines = (rest + chunk).split(/\r\n|\n|\r/);
        rest = lines.pop().slice(0, 64 * 1024);
        lines.forEach(emit);
      });
      output.on('end', () => { emit(rest); rest = ''; });
    }
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      if (code === 0) return resolve();
      reject(Object.assign(new Error(timedOut ? 'Timed out' : 'Exited with ' + (code ?? signal)),
        { code, signal, killed: timedOut, output: tail }));
    });
  });
}

function stream(file, args, { timeout, onLine, ...options } = {}) {
  return watch(spawn(file, args, { windowsHide: true, ...options, stdio: ['ignore', 'pipe', 'pipe'] }), { timeout, onLine });
}

const home = os.homedir();
const homePattern = home && home.length > 3 ?
  new RegExp(home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), process.platform === 'win32' ? 'gi' : 'g') : null;

/** One plain line for the settings page: no colour codes, home folder as ~, credentials masked. */
function cleanLine(text) {
  let line = String(text ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/[\x00-\x1f\x7f]+/g, ' ').trim();
  if (homePattern) line = line.replace(homePattern, '~');
  line = line
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1***@')
    // Multi-part Authorization values must be removed before generic key/value masking.
    .replace(/(\bauthorization["']?\s*[:=]\s*).*/gi, '$1***')
    .replace(/\b(?:Bearer|Basic)\s+[\w.~+/=-]+/gi, '***')
    .replace(/((?:auth|token|password|passwd|secret|api[_-]?key)[\w-]*["']?\s*[:=]\s*)("?)[^\s"',;]+/gi, '$1$2***')
    .replace(/\b(?:npm_[A-Za-z0-9]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|sk-[A-Za-z0-9_-]{16,})/g, '***');
  return line.length > 240 ? line.slice(0, 239) + '…' : line;
}

/**
 * Install progress for the settings page. Steps go out at once; byte counts and log lines are
 * batched every 200 ms. Events never carry commands, paths chosen by the page, or secrets.
 */
function createReporter(send) {
  let plan = [];
  let current;
  const queue = [];
  let timer;
  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    if (queue.length) send({ events: queue.splice(0) });
  };
  const push = event => {
    queue.push(event);
    if (queue.length >= 100) flush();
    else timer ??= setTimeout(flush, 200);
  };
  const stepEvent = () => ({ step: current, index: plan.indexOf(current) + 1, count: plan.length });
  return {
    plan(steps) {
      plan = steps;
      if (current) push(stepEvent());
    },
    step(id, cancellable = false) {
      current = id;
      this.cancellable = cancellable;
      push(cancellable ? { ...stepEvent(), cancellable } : stepEvent());
      flush();
    },
    bytes(loaded, total) {
      const event = total ? { loaded, total } : { loaded };
      const last = queue[queue.length - 1];
      if (last && 'loaded' in last) queue[queue.length - 1] = event;
      else push(event);
    },
    note(key, vars) { push(vars ? { note: key, vars } : { note: key }); },
    log(text) {
      const line = cleanLine(text);
      if (line) push({ log: line });
    },
    flush,
  };
}

/** What a failed step printed, for the install log. Maintenance codes have their own message. */
function logFailure(report, error) {
  if (!error || error.maintenanceCode) return;
  const output = Array.isArray(error.output) ? error.output :
    [error.stderr, error.stdout].filter(text => typeof text === 'string').join('\n').split(/\r?\n/);
  for (const line of output.filter(text => text.trim()).slice(-8)) report.log(line);
  if (error.message) report.log(error.message);
}

const noSteps = () => [];

// One operation at a time per worker. The browser never supplies a command, URL or path.
// send(method, params?) writes a JSON-RPC notification: 'progress' keeps the request alive,
// 'cli-progress' carries { op, events } for the settings page.
function createMaintenance({ latest, installed, install, plan = noSteps }) {
  let pending;
  let active;
  return function maintain(params, send = () => {}) {
    const action = params?.action;
    if (action === 'cancel') {
      if (!active?.report.cancellable || !active.op || active.op !== params.op) return { error: 'unsupported' };
      active.controller.abort();
      return { state: 'cancelling' };
    }
    if (!['check', 'install', 'update'].includes(action)) return { error: 'unsupported' };
    if (pending) return { error: 'busy' };
    const op = typeof params.op === 'string' ? params.op.slice(0, 64) : undefined;
    const report = createReporter(data => send('cli-progress', { op, ...data }));
    const controller = new AbortController();
    active = { op, report, controller };
    const stages = current => ['resolve', ...plan(current), 'confirm'];
    const timer = action === 'check' ? null : setInterval(() => send('progress'), 10000);
    pending = (async () => {
      if (action !== 'check') {
        report.plan(stages());
        report.step('resolve');
      }
      const current = await installed();
      const release = await latest();
      if (!versionPattern.test(release.version)) fail('source');
      const comparison = compareVersions(release.version, current.version);
      if (action === 'check') {
        return { version: comparison < 0 ? current.version : release.version, state: !current.present ? 'missing' :
          comparison === null ? 'unknown' : comparison > 0 ? 'newer' : 'current' };
      }
      report.note('versions', { latest: release.version, ...(current.version ? { current: current.version } : {}) });
      if (comparison !== null && comparison < 0) return { version: current.version, state: 'current' };
      if (comparison === 0 && current.runnable) return { version: current.version, state: 'current' };
      if (action === 'update' && params.version !== release.version) {
        return { version: release.version, state: comparison === null ? 'unknown' : 'newer' };
      }
      report.plan(stages(current));
      await install(release, current, report, controller.signal);
      report.step('confirm');
      const after = await installed();
      if (!after.runnable || compareVersions(after.version, release.version) !== 0) fail('verify');
      return { version: after.version, state: 'installed' };
    })().catch(error => {
      logFailure(report, error);
      if (error.resumeVersion) return { error: error.maintenanceCode, version: error.resumeVersion };
      return { error: error.maintenanceCode || 'operation' };
    }).finally(() => {
      report.flush();
      clearInterval(timer);
      active = undefined;
      pending = undefined;
    });
    return pending;
  };
}

module.exports = { cleanLine, compareVersions, createMaintenance, download, fail, json, run, stream, versionPattern, watch, windowsStage };
