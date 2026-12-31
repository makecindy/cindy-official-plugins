'use strict';

/**
 * First-party standalone Kimi Code CLI installer (v0.5.0).
 *
 * Downloads the verified binary directly from Moonshot's official release hosts
 * (code.kimi.com for mainland-cn, code.kimi.ai for global) over strict HTTPS,
 * verifies the exact SHA-256 checksum from manifest.json BEFORE replacing the
 * destination executable, emits byte-level progress + 15s heartbeats, and
 * supports clean cancellation and optional HTTP/HTTPS proxy tunneling.
 *
 * Never executes downloaded shell scripts (`curl | bash` / `irm | iex`).
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const tls = require('node:tls');
const zlib = require('node:zlib');
const { spawn } = require('node:child_process');
const {
  kimiHomeDir,
  probeVersion,
  windowsSystemExe,
  redactText,
} = require('./resolve-kimi.cjs');
const { applyConfiguredEnv } = require('./env-store.cjs');

const MIRRORS = Object.freeze({
  'mainland-cn': Object.freeze({
    id: 'mainland-cn',
    base: 'https://code.kimi.com/kimi-code',
  }),
  global: Object.freeze({
    id: 'global',
    base: 'https://code.kimi.ai/kimi-code',
  }),
});

const ALLOWED_HOST_SUFFIXES = Object.freeze([
  'kimi.com',
  'kimi.ai',
  'moonshot.cn',
  'moonshot.ai',
]);

const MAX_REDIRECTS = 5;
const MAX_META_BYTES = 256 * 1024;
const META_TIMEOUT_MS = 15_000;
const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;
const HEARTBEAT_MS = 15_000;
const MAX_BINARY_BYTES = 512 * 1024 * 1024;

let installInflight = null;

function resolveMirror(rawMirror, locale) {
  if (rawMirror === 'mainland-cn' || rawMirror === 'global') return MIRRORS[rawMirror];
  return /^zh/i.test(String(locale || '')) ? MIRRORS['mainland-cn'] : MIRRORS.global;
}

function detectTarget(platform = process.platform, arch = process.arch) {
  const osKey = platform === 'win32' ? 'win32' : platform === 'darwin' ? 'darwin' : platform === 'linux' ? 'linux' : null;
  const cpuKey = arch === 'x64' ? 'x64' : arch === 'arm64' ? 'arm64' : null;
  if (!osKey || !cpuKey) return null;
  return `${osKey}-${cpuKey}`;
}

function isAllowedDownloadUrl(rawUrl) {
  let u;
  try {
    u = new URL(String(rawUrl || ''));
  } catch {
    return null;
  }
  if (u.protocol !== 'https:') return null;
  if (u.username || u.password) return null;
  const host = u.hostname.toLowerCase();
  if (!ALLOWED_HOST_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`))) return null;
  return u;
}

function pickProxyUrl(targetUrl, env) {
  const e = env || {};
  const noProxy = String(e.NO_PROXY || e.no_proxy || '').trim();
  const host = targetUrl.hostname.toLowerCase();
  if (noProxy) {
    for (const part of noProxy.split(',')) {
      const rule = part.trim().toLowerCase();
      if (!rule) continue;
      if (rule === '*') return null;
      const bare = rule.replace(/^\./, '');
      if (host === bare || host.endsWith(`.${bare}`)) return null;
    }
  }
  const raw = e.HTTPS_PROXY || e.https_proxy || e.ALL_PROXY || e.all_proxy || e.HTTP_PROXY || e.http_proxy || '';
  if (!raw || !raw.trim()) return null;
  try {
    const p = new URL(raw.trim());
    if (p.protocol !== 'http:' && p.protocol !== 'https:') return null;
    if (p.username || p.password) return null;
    return p;
  } catch {
    return null;
  }
}

function openProxySocket(proxyUrl, targetUrl, timeoutMs, signal) {
  return new Promise((resolve, reject) => {
    const isTlsProxy = proxyUrl.protocol === 'https:';
    const port = Number(proxyUrl.port) || (isTlsProxy ? 443 : 80);
    const targetPort = Number(targetUrl.port) || 443;
    let settled = false;
    let rawSocket = null;
    let tlsSocket = null;
    let req = null;
    const done = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (err) {
        if (tlsSocket) { try { tlsSocket.destroy(); } catch {} }
        if (rawSocket) { try { rawSocket.destroy(); } catch {} }
        if (req) { try { req.destroy(); } catch {} }
        reject(err);
      } else {
        resolve(val);
      }
    };
    const deadline = setTimeout(() => done(new Error('proxy-timeout')), timeoutMs);
    deadline.unref?.();
    const onAbort = () => done(new Error('cancelled'));
    if (signal) {
      if (signal.aborted) { done(new Error('cancelled')); return; }
      signal.addEventListener('abort', onAbort, { once: true });
    }
    req = (isTlsProxy ? https : http).request({
      host: proxyUrl.hostname,
      port,
      method: 'CONNECT',
      path: `${targetUrl.hostname}:${targetPort}`,
      timeout: timeoutMs,
      headers: { Host: `${targetUrl.hostname}:${targetPort}` },
    });
    req.on('connect', (res, socket) => {
      rawSocket = socket;
      if (settled) { socket.destroy(); return; }
      if (res.statusCode !== 200) {
        done(new Error(`Proxy CONNECT failed (${res.statusCode})`));
        return;
      }
      tlsSocket = tls.connect({ socket, servername: targetUrl.hostname });
      tlsSocket.once('secureConnect', () => {
        if (settled) { tlsSocket.destroy(); return; }
        done(null, tlsSocket);
      });
      tlsSocket.once('error', (err) => done(err));
    });
    req.on('timeout', () => done(new Error('proxy-timeout')));
    req.on('error', (err) => done(err));
    req.end();
  });
}

async function httpsGetWithRedirects(rawUrl, { timeoutMs, env, signal, redirects = 0 } = {}) {
  const url = isAllowedDownloadUrl(rawUrl);
  if (!url) throw new Error(`Blocked download URL: ${redactText(rawUrl, 120)}`);
  if (signal && signal.aborted) throw new Error('cancelled');

  const proxyUrl = pickProxyUrl(url, env);
  let preSocket = null;
  if (proxyUrl) {
    preSocket = await openProxySocket(proxyUrl, url, Math.min(timeoutMs || META_TIMEOUT_MS, 20_000), signal);
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let req = null;
    const deadline = setTimeout(() => {
      if (req) req.destroy(new Error('timeout'));
    }, timeoutMs || META_TIMEOUT_MS);
    deadline.unref?.();

    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (err) {
        if (preSocket) { try { preSocket.destroy(); } catch {} }
        reject(err);
      } else {
        resolve(val);
      }
    };

    const onAbort = () => {
      if (req) req.destroy(new Error('cancelled'));
      finish(new Error('cancelled'));
    };
    if (signal) {
      if (signal.aborted) { finish(new Error('cancelled')); return; }
      signal.addEventListener('abort', onAbort, { once: true });
    }

    const reqOpts = {
      protocol: url.protocol,
      hostname: url.hostname,
      port: url.port || 443,
      path: `${url.pathname}${url.search}`,
      headers: {
        'User-Agent': 'cindy-kimi-code-bridge/0.5.8',
        Accept: '*/*',
      },
      timeout: timeoutMs || META_TIMEOUT_MS,
      ...(preSocket ? { createConnection: () => preSocket } : {}),
    };

    req = https.get(reqOpts, (res) => {
      const code = Number(res.statusCode || 0);
      if ([301, 302, 303, 307, 308].includes(code) && res.headers.location) {
        res.resume();
        if (redirects >= MAX_REDIRECTS) {
          finish(new Error('Too many redirects'));
          return;
        }
        let nextUrl;
        try {
          nextUrl = new URL(res.headers.location, url).toString();
        } catch {
          finish(new Error('Invalid redirect URL'));
          return;
        }
        clearTimeout(deadline);
        if (signal) signal.removeEventListener('abort', onAbort);
        settled = true;
        httpsGetWithRedirects(nextUrl, { timeoutMs, env, signal, redirects: redirects + 1 }).then(resolve, reject);
        return;
      }
      if (code !== 200) {
        res.resume();
        finish(new Error(`HTTP ${code} from ${url.hostname}`));
        return;
      }
      clearTimeout(deadline);
      settled = true;
      resolve({ res, req, url: url.toString(), signal, onAbort });
    });
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
    req.on('error', (err) => finish(err));
  });
}

async function fetchText(rawUrl, opts) {
  const { res, req, signal, onAbort } = await httpsGetWithRedirects(rawUrl, { ...opts, timeoutMs: META_TIMEOUT_MS });
  return new Promise((resolve, reject) => {
    let bytes = 0;
    const chunks = [];
    let settled = false;
    const done = (err, val) => {
      if (settled) return;
      settled = true;
      if (signal) signal.removeEventListener('abort', onAbort);
      if (err) reject(err); else resolve(val);
    };
    const timer = setTimeout(() => { req.destroy(new Error('timeout')); done(new Error('timeout')); }, META_TIMEOUT_MS);
    timer.unref?.();
    res.on('data', (c) => {
      bytes += c.length;
      if (bytes > MAX_META_BYTES) {
        req.destroy(new Error('metadata-too-large'));
        done(new Error('metadata-too-large'));
        return;
      }
      chunks.push(c);
    });
    res.on('end', () => { clearTimeout(timer); done(null, Buffer.concat(chunks).toString('utf8')); });
    res.on('error', (err) => { clearTimeout(timer); done(err); });
    res.on('aborted', () => { clearTimeout(timer); done(new Error('aborted')); });
  });
}

async function downloadToFile(rawUrl, destPath, { env, signal, onProgress, stageLabel }) {
  const { res, req, signal: sig, onAbort } = await httpsGetWithRedirects(rawUrl, { env, signal, timeoutMs: DOWNLOAD_TIMEOUT_MS });
  const total = Number(res.headers['content-length']) || 0;
  let loaded = 0;
  let lastEmitAt = 0;
  return new Promise((resolve, reject) => {
    const out = fs.createWriteStream(destPath, { mode: 0o600 });
    let settled = false;
    const done = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (sig) sig.removeEventListener('abort', onAbort);
      if (err) {
        try { req.destroy(); } catch {}
        try { out.destroy(); } catch {}
        reject(err);
      } else {
        resolve(val);
      }
    };
    const timer = setTimeout(() => done(new Error('download-timeout')), DOWNLOAD_TIMEOUT_MS);
    timer.unref?.();
    res.on('data', (chunk) => {
      loaded += chunk.length;
      if (loaded > MAX_BINARY_BYTES) {
        done(new Error('download-too-large'));
        return;
      }
      const now = Date.now();
      if (now - lastEmitAt >= 250 || (total && loaded === total)) {
        lastEmitAt = now;
        const percent = total > 0 ? Math.min(99, Math.round((loaded / total) * 100)) : undefined;
        const detail = total > 0
          ? `${(loaded / 1048576).toFixed(1)}/${(total / 1048576).toFixed(1)} MiB`
          : `${(loaded / 1048576).toFixed(1)} MiB`;
        onProgress({ stage: 'installing', message: stageLabel, ...(percent !== undefined ? { percent } : {}), detail });
      }
    });
    res.on('error', done);
    res.on('aborted', () => done(new Error('download-aborted')));
    out.on('error', done);
    out.on('finish', () => done(null, { bytes: loaded }));
    res.pipe(out);
  });
}

function sha256File(filePath, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) { reject(new Error('cancelled')); return; }
    const hash = crypto.createHash('sha256');
    const s = fs.createReadStream(filePath);
    let settled = false;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      if (signal) signal.removeEventListener('abort', onAbort);
      if (err) {
        try { s.destroy(); } catch {}
        reject(err);
      } else {
        resolve(val);
      }
    };
    const onAbort = () => finish(new Error('cancelled'));
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    s.on('data', (c) => {
      if (settled) return;
      hash.update(c);
    });
    s.on('end', () => finish(null, hash.digest('hex').toLowerCase()));
    s.on('error', (err) => finish(err));
  });
}

function findTarExecutable(platform = process.platform, env = process.env) {
  if (platform === 'win32') return windowsSystemExe(env, 'tar.exe');
  for (const p of ['/usr/bin/tar', '/bin/tar']) {
    try {
      if (fs.statSync(p).isFile()) return p;
    } catch { /* try next */ }
  }
  return null;
}

function extractTarball(tarExe, archivePath, destDir, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) { reject(new Error('cancelled')); return; }
    const child = spawn(tarExe, ['-xzf', archivePath, '-C', destDir], {
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
    });
    let stderr = '';
    const onAbort = () => { try { child.kill('SIGKILL'); } catch {} };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    child.stderr.on('data', (c) => { stderr = (stderr + c.toString('utf8')).slice(-400); });
    child.on('error', (err) => {
      if (signal) signal.removeEventListener('abort', onAbort);
      reject(err);
    });
    child.on('exit', (code) => {
      if (signal) signal.removeEventListener('abort', onAbort);
      if (code === 0) resolve();
      else reject(new Error(`tar exited ${code}: ${redactText(stderr, 160)}`));
    });
  });
}

function unsafeArchiveError(msg) {
  const err = new Error(msg);
  err.code = 'UNSAFE_ARCHIVE';
  return err;
}

function parseTarOctal(slice) {
  const raw = slice.toString('ascii').replace(/\0.*$/, '').trim();
  if (!raw) return 0;
  if (!/^[0-7]+$/.test(raw)) throw unsafeArchiveError('Invalid tar octal field.');
  const val = parseInt(raw, 8);
  if (!Number.isSafeInteger(val) || val < 0) throw unsafeArchiveError('Invalid tar numeric field.');
  return val;
}

function hasValidTarChecksum(hdr) {
  let stored;
  try {
    stored = parseTarOctal(hdr.subarray(148, 156));
  } catch {
    return false;
  }
  let sum = 0;
  for (let i = 0; i < 512; i += 1) {
    sum += (i >= 148 && i < 156) ? 0x20 : hdr[i];
  }
  return sum === stored;
}

function isSafeTarEntryPath(rawPath) {
  if (!rawPath || /[\u0000-\u001f\u007f]/.test(rawPath)) return false;
  if (rawPath.startsWith('/') || rawPath.startsWith('\\')) return false;
  if (/^[A-Za-z]:/.test(rawPath)) return false;
  const parts = rawPath.split(/[\\/]+/);
  for (const part of parts) {
    if (part === '..') return false;
  }
  return true;
}

const MAX_TAR_ENTRIES = 1024;

function inspectTarball(archivePath, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) { reject(new Error('cancelled')); return; }
    const fileStream = fs.createReadStream(archivePath);
    const gunzip = zlib.createGunzip();
    let settled = false;
    let buf = Buffer.alloc(0);
    let skip = 0;
    let zeroBlocks = 0;
    let ended = false;
    let totalBytes = 0;
    let totalStreamBytes = 0;
    let regularFiles = 0;
    const entries = [];

    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      if (signal) signal.removeEventListener('abort', onAbort);
      if (err) {
        try { fileStream.destroy(); } catch {}
        try { gunzip.destroy(); } catch {}
        reject(err);
      } else {
        resolve(val);
      }
    };
    const onAbort = () => finish(new Error('cancelled'));
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    fileStream.on('error', (err) => finish(err));
    gunzip.on('error', (err) => {
      const code = String((err && err.code) || '');
      if (/^Z_/.test(code)) {
        finish(unsafeArchiveError(`Corrupt or truncated gzip stream (${code}).`));
        return;
      }
      finish(err);
    });
    gunzip.on('data', (chunk) => {
      if (settled) return;
      totalStreamBytes += chunk.length;
      if (totalStreamBytes > MAX_BINARY_BYTES) {
        finish(unsafeArchiveError('Tar archive uncompressed stream exceeds maximum allowed size.'));
        return;
      }
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      try {
        while (!settled) {
          if (skip > 0) {
            const take = Math.min(skip, buf.length);
            buf = buf.subarray(take);
            skip -= take;
            if (skip > 0) return;
          }
          if (buf.length < 512) return;
          const hdr = buf.subarray(0, 512);
          buf = buf.subarray(512);
          let allZero = true;
          for (let i = 0; i < 512; i += 1) {
            if (hdr[i] !== 0) { allZero = false; break; }
          }
          if (allZero) {
            zeroBlocks += 1;
            if (zeroBlocks >= 2) ended = true;
            continue;
          }
          if (ended) {
            throw unsafeArchiveError('Unexpected data after end of tar archive.');
          }
          zeroBlocks = 0;
          if (!hasValidTarChecksum(hdr)) {
            throw unsafeArchiveError('Invalid tar header checksum.');
          }
          if (entries.length >= MAX_TAR_ENTRIES) {
            throw unsafeArchiveError('Tar archive contains too many entries.');
          }
          const typeByte = hdr[156];
          const typeflag = String.fromCharCode(typeByte);
          if (typeByte !== 0 && typeflag !== '0' && typeflag !== '5') {
            throw unsafeArchiveError(`Disallowed tar entry type (${typeByte === 0 ? '0' : typeflag}).`);
          }
          const name = hdr.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
          const prefix = hdr.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
          const fullName = prefix ? `${prefix}/${name}` : name;
          if (!isSafeTarEntryPath(fullName)) {
            throw unsafeArchiveError(`Unsafe tar entry path: ${redactText(fullName, 120)}`);
          }
          const size = parseTarOctal(hdr.subarray(124, 136));
          if (typeflag === '5' && size !== 0) {
            throw unsafeArchiveError('Tar directory entry must have zero size.');
          }
          totalBytes += size;
          if (totalBytes > MAX_BINARY_BYTES) {
            throw unsafeArchiveError('Tar archive exceeds maximum allowed uncompressed size.');
          }
          if (typeByte === 0 || typeflag === '0') regularFiles += 1;
          entries.push({ name: fullName, typeflag: typeByte === 0 ? '0' : typeflag, size });
          skip = Math.ceil(size / 512) * 512;
        }
      } catch (err) {
        finish(err);
      }
    });
    gunzip.on('end', () => {
      if (settled) return;
      if (skip > 0 || buf.length > 0) {
        finish(unsafeArchiveError('Truncated tar archive.'));
        return;
      }
      if (!ended) {
        finish(unsafeArchiveError('Truncated tar archive: missing end-of-archive blocks.'));
        return;
      }
      if (regularFiles < 1) {
        finish(unsafeArchiveError('Tar archive contains no regular files.'));
        return;
      }
      finish(null, entries);
    });
    fileStream.pipe(gunzip);
  });
}

function assertNoSymlinksRecursive(dirPath) {
  const stack = [dirPath];
  while (stack.length) {
    const cur = stack.pop();
    const st = fs.lstatSync(cur);
    if (st.isSymbolicLink()) {
      throw unsafeArchiveError(`Extracted archive contains a symlink: ${path.basename(cur)}`);
    }
    if (!st.isDirectory()) {
      if (!st.isFile()) {
        throw unsafeArchiveError(`Extracted archive contains a non-regular entry: ${path.basename(cur)}`);
      }
      continue;
    }
    for (const entry of fs.readdirSync(cur)) {
      stack.push(path.join(cur, entry));
    }
  }
}

async function extractTarballSafe(tarExe, archivePath, destDir, signal) {
  await inspectTarball(archivePath, signal);
  await extractTarball(tarExe, archivePath, destDir, signal);
  assertNoSymlinksRecursive(destDir);
}

function replaceExecutable(srcFile, destFile, platform = process.platform) {
  const binDir = path.dirname(destFile);
  fs.mkdirSync(binDir, { recursive: true });
  if (platform === 'win32') {
    const tmpDest = `${destFile}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.new`;
    let backup = null;
    let movedOriginal = false;
    try {
      fs.copyFileSync(srcFile, tmpDest);
      if (fs.existsSync(destFile)) {
        backup = `${destFile}.bak`;
        if (fs.existsSync(backup)) {
          try {
            fs.unlinkSync(backup);
          } catch {
            backup = `${destFile}.${crypto.randomBytes(4).toString('hex')}.bak`;
          }
        }
        fs.renameSync(destFile, backup);
        movedOriginal = true;
      }
      fs.renameSync(tmpDest, destFile);
    } catch (err) {
      if (movedOriginal && backup && fs.existsSync(backup) && !fs.existsSync(destFile)) {
        try { fs.renameSync(backup, destFile); } catch { /* best effort */ }
      }
      throw err;
    } finally {
      if (fs.existsSync(tmpDest)) {
        try { fs.unlinkSync(tmpDest); } catch { /* best effort */ }
      }
    }
    return;
  }
  const tmpDest = path.join(binDir, `.kimi.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`);
  try {
    fs.copyFileSync(srcFile, tmpDest);
    fs.chmodSync(tmpDest, 0o755);
    fs.renameSync(tmpDest, destFile);
  } finally {
    if (fs.existsSync(tmpDest)) {
      try { fs.unlinkSync(tmpDest); } catch { /* best effort */ }
    }
  }
}

function writeRegionMarkerIfAbsent(homeDirPath, region) {
  try {
    const marker = path.join(homeDirPath, 'region');
    if (fs.existsSync(marker)) return;
    fs.mkdirSync(homeDirPath, { recursive: true, mode: 0o700 });
    fs.writeFileSync(marker, `${region}\n`, { mode: 0o600, flag: 'wx' });
  } catch { /* non-fatal best effort */ }
}

async function cliInstall(options) {
  const opts = options || {};
  const signal = opts.signal || null;
  if (signal && signal.aborted) {
    return { ok: false, error: 'cancelled', message: 'Installation cancelled.', logs: [] };
  }
  if (installInflight) {
    return { ok: false, error: 'busy', message: 'An installation is already running.', logs: [] };
  }

  const platform = opts.platform || process.platform;
  const arch = opts.arch || process.arch;
  const target = detectTarget(platform, arch);
  if (!target) {
    return { ok: false, error: 'unsupported-platform', message: `Unsupported platform: ${platform}-${arch}.`, logs: [] };
  }

  const mirror = resolveMirror(opts.mirror, opts.locale);
  const env = applyConfiguredEnv(opts.env || process.env, opts);
  const installDir = opts.installDir ? path.resolve(opts.installDir) : kimiHomeDir(env);
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : () => {};
  const exeName = platform === 'win32' ? 'kimi.exe' : 'kimi';
  const logs = [];
  const log = (msg, extra) => {
    const clean = redactText(msg, 240);
    if (!clean) return;
    logs.push(clean);
    if (logs.length > 80) logs.shift();
    onProgress({ stage: 'installing', message: clean, logLine: clean, ...(extra || {}) });
  };

  let lastPercent = null;
  let lastDetail = '';
  const wrappedProgress = (info) => {
    if (typeof info.percent === 'number') lastPercent = info.percent;
    if (info.detail) lastDetail = info.detail;
    onProgress({
      stage: 'installing',
      message: info.message || 'Installing Kimi Code CLI…',
      ...(lastPercent !== null ? { percent: lastPercent } : {}),
      ...(lastDetail ? { detail: lastDetail } : {}),
      ...(info.logLine ? { logLine: info.logLine } : {}),
    });
  };

  const heartbeat = setInterval(() => {
    wrappedProgress({ message: 'Still installing Kimi Code CLI…' });
  }, HEARTBEAT_MS);
  heartbeat.unref?.();

  let tmpDir = null;
  const run = (async () => {
    try {
      log(`Checking latest release from ${mirror.base}`);
      const latestRaw = await fetchText(`${mirror.base}/latest`, { env, signal });
      const version = String(latestRaw || '').trim();
      if (!/^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(version)) {
        return { ok: false, error: 'bad-version', message: 'Invalid release version returned by server.', logs };
      }

      const manifestRaw = await fetchText(`${mirror.base}/binaries/${version}/manifest.json`, { env, signal });
      const manifest = JSON.parse(manifestRaw);
      const entry = manifest && manifest.platforms && manifest.platforms[target];
      if (!entry || typeof entry.filename !== 'string' || typeof entry.checksum !== 'string') {
        return { ok: false, error: 'unsupported-platform', message: `Platform ${target} not found in release ${version}.`, logs };
      }
      const expectedSha = entry.checksum.trim().toLowerCase();
      if (!/^[a-f0-9]{64}$/.test(expectedSha)) {
        return { ok: false, error: 'bad-manifest', message: 'Release manifest checksum is invalid.', logs };
      }
      if (!/^[A-Za-z0-9._-]+$/.test(entry.filename)) {
        return { ok: false, error: 'bad-manifest', message: 'Release manifest filename is invalid.', logs };
      }

      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-kimi-inst-'));
      let candidateBinary = null;
      const tarExe = opts.skipTarball ? null : findTarExecutable(platform, env);
      if (tarExe) {
        const tarUrl = `${mirror.base}/binaries/${version}/kimi-code-${target}.tar.gz`;
        const tarFile = path.join(tmpDir, 'kimi-code.tar.gz');
        const extractDir = path.join(tmpDir, 'extract');
        fs.mkdirSync(extractDir, { recursive: true });
        try {
          log(`Downloading Kimi Code ${version} (${target})`);
          await downloadToFile(tarUrl, tarFile, {
            env,
            signal,
            onProgress: wrappedProgress,
            stageLabel: `Downloading Kimi Code ${version}`,
          });
          log('Extracting archive');
          await extractTarballSafe(tarExe, tarFile, extractDir, signal);
          const extracted = path.join(extractDir, exeName);
          if (fs.existsSync(extracted) && !fs.lstatSync(extracted).isSymbolicLink() && fs.statSync(extracted).isFile()) {
            candidateBinary = extracted;
          } else {
            log(`Archive did not contain ${exeName}; falling back to bare binary`);
          }
        } catch (err) {
          if (String(err && err.message) === 'cancelled' || (signal && signal.aborted)) throw err;
          if (err && err.code === 'UNSAFE_ARCHIVE') {
            return {
              ok: false,
              error: 'unsafe-archive',
              message: `Release archive rejected for safety: ${redactText(err.message, 160)}`,
              logs,
            };
          }
          log(`Compressed archive failed (${redactText(err && err.message, 120)}); falling back to bare binary`);
        }
      }

      if (!candidateBinary) {
        const binUrl = `${mirror.base}/binaries/${version}/${entry.filename}`;
        const binFile = path.join(tmpDir, entry.filename);
        log(`Downloading bare binary ${entry.filename}`);
        await downloadToFile(binUrl, binFile, {
          env,
          signal,
          onProgress: wrappedProgress,
          stageLabel: `Downloading Kimi Code ${version}`,
        });
        candidateBinary = binFile;
      }

      log('Verifying SHA-256 checksum');
      const actualSha = await sha256File(candidateBinary, signal);
      if (signal && signal.aborted) throw new Error('cancelled');
      if (actualSha !== expectedSha) {
        return {
          ok: false,
          error: 'checksum-mismatch',
          message: `SHA-256 mismatch (expected ${expectedSha.slice(0, 12)}…, got ${actualSha.slice(0, 12)}…).`,
          logs,
        };
      }

      const destBinary = path.join(installDir, 'bin', exeName);
      log(`Installing to ${destBinary}`);
      if (signal && signal.aborted) throw new Error('cancelled');
      replaceExecutable(candidateBinary, destBinary, platform);
      if (!opts.skipRegionMarker) {
        writeRegionMarkerIfAbsent(kimiHomeDir(env), mirror.id);
      }

      if (signal && signal.aborted) {
        return { ok: false, error: 'cancelled', message: 'Installation cancelled.', path: destBinary, logs };
      }
      if (!opts.skipProbe) {
        const probe = probeVersion(destBinary);
        if (!probe.ok) {
          return { ok: false, error: 'not-runnable', message: `Installed binary failed verification: ${probe.error}`, path: destBinary, logs };
        }
        log(`Installed Kimi Code ${probe.version || version}`);
        return { ok: true, version: probe.version || version, path: destBinary, mirror: mirror.id, logs };
      }
      log(`Installed Kimi Code ${version}`);
      return { ok: true, version, path: destBinary, mirror: mirror.id, logs };
    } catch (err) {
      const msg = String((err && err.message) || err);
      if (msg === 'cancelled' || (signal && signal.aborted)) {
        return { ok: false, error: 'cancelled', message: 'Installation cancelled.', logs };
      }
      return { ok: false, error: 'failed', message: redactText(msg, 220), logs };
    } finally {
      clearInterval(heartbeat);
      if (tmpDir) {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best effort */ }
      }
    }
  })().finally(() => {
    installInflight = null;
  });

  installInflight = run;
  return run;
}

module.exports = {
  MIRRORS,
  resolveMirror,
  detectTarget,
  isAllowedDownloadUrl,
  pickProxyUrl,
  inspectTarball,
  assertNoSymlinksRecursive,
  openProxySocket,
  sha256File,
  replaceExecutable,
  extractTarballSafe,
  cliInstall,
};
