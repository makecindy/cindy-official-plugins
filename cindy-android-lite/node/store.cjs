'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { inflateRawSync } = require('node:zlib');
const { RELEASE_TAG, DEFAULT_RELEASE_URL, RUNTIME, MODELS, RELEASE_FILES, EIGHT_CPU_FILES, LICENSES, releaseBaseUrl } = require('./release.cjs');

const ALLOWED_DOWNLOAD_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'codeload.github.com',
]);
const DOWNLOAD_TIMEOUT_MS = 15 * 60 * 1000;
const MAX_REDIRECTS = 5;

const UUID_RE = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/i;

function fail(code, message, execution = 'not_executed') {
  return Object.assign(new Error(message), { code, execution });
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', chunk => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

function extractZipSafe(zipPath, targetDir) {
  const buf = fs.readFileSync(zipPath);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65558); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw fail('INVALID_ARCHIVE', 'wasmdroid-page.zip is missing its central directory.');
  const totalEntries = buf.readUInt16LE(eocd + 10);
  let offset = buf.readUInt32LE(eocd + 16);
  const resolvedRoot = path.resolve(targetDir);
  fs.rmSync(resolvedRoot, { recursive: true, force: true });
  fs.mkdirSync(resolvedRoot, { recursive: true });

  for (let i = 0; i < totalEntries; i++) {
    if (offset + 46 > buf.length || buf.readUInt32LE(offset) !== 0x02014b50) {
      throw fail('INVALID_ARCHIVE', 'Corrupt central directory entry in wasmdroid-page.zip.');
    }
    const method = buf.readUInt16LE(offset + 10);
    const compSize = buf.readUInt32LE(offset + 20);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const localOffset = buf.readUInt32LE(offset + 42);
    const entryName = buf.subarray(offset + 46, offset + 46 + nameLen).toString('utf8');
    offset += 46 + nameLen + extraLen + commentLen;

    if (!entryName || entryName.endsWith('/') || entryName.includes('\0')) continue;
    const outPath = path.resolve(resolvedRoot, entryName);
    if (!outPath.startsWith(resolvedRoot + path.sep)) {
      throw fail('INVALID_ARCHIVE', `Unsafe path in wasmdroid-page.zip: ${entryName}`);
    }
    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) {
      throw fail('INVALID_ARCHIVE', `Corrupt local header in wasmdroid-page.zip: ${entryName}`);
    }
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const compressed = buf.subarray(dataStart, dataStart + compSize);
    const content = method === 0 ? compressed : method === 8 ? inflateRawSync(compressed)
      : (() => { throw fail('INVALID_ARCHIVE', `Unsupported zip method ${method} in ${entryName}`); })();
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, content);
  }
}

function createWasmStore(root, { fetchImpl = globalThis.fetch, cores = require('node:os').availableParallelism() } = {}) {
  const baseDir = path.join(root, 'android-wasm');
  const cacheDir = path.join(baseDir, 'cache');
  const siteDir = path.join(cacheDir, 'site');
  const devicesDir = path.join(baseDir, 'devices');
  const artifactsDir = path.join(baseDir, 'artifacts');
  const verifiedFile = path.join(cacheDir, 'verified.json');

  let currentPlan = null;
  let activeJob = null;
  let activePromise = null;

  async function readVerified() {
    try {
      const raw = JSON.parse(await fsp.readFile(verifiedFile, 'utf8'));
      return raw && typeof raw === 'object' ? raw : {};
    } catch { return {}; }
  }

  async function writeVerified(record) {
    await fsp.mkdir(cacheDir, { recursive: true, mode: 0o700 });
    const tmp = verifiedFile + '.' + randomUUID() + '.tmp';
    try {
      await fsp.writeFile(tmp, JSON.stringify(record, null, 2) + '\n', { mode: 0o600 });
      await fsp.rename(tmp, verifiedFile);
    } finally { await fsp.rm(tmp, { force: true }).catch(() => {}); }
  }

  async function hasVerifiedFile(fileSpec, verified) {
    const filePath = path.join(cacheDir, fileSpec.name);
    let st;
    try { st = await fsp.stat(filePath); } catch { return false; }
    if (st.size !== fileSpec.size) return false;
    const rec = verified[fileSpec.name];
    if (rec && rec.size === st.size && rec.mtimeMs === st.mtimeMs && rec.sha256 === fileSpec.sha256) return true;
    const digest = await sha256File(filePath);
    if (digest !== fileSpec.sha256) return false;
    verified[fileSpec.name] = { size: st.size, mtimeMs: st.mtimeMs, sha256: fileSpec.sha256 };
    await writeVerified(verified);
    return true;
  }

  async function siteUnpacked(verified) {
    try {
      const [indexStat, sha] = await Promise.all([
        fsp.stat(path.join(siteDir, 'index.html')),
        fsp.readFile(path.join(siteDir, '.page-sha256'), 'utf8').catch(() => ''),
      ]);
      const pageSpec = RELEASE_FILES[0];
      return indexStat.isFile() && sha.trim() === pageSpec.sha256 && !!verified[pageSpec.name];
    } catch { return false; }
  }

  async function inspect(preferred) {
    const verified = await readVerified();
    const missing = [];
    let cachedBytes = 0, totalBytes = 0;
    const available = [];
    for (const [cpus, pair] of [[4, RELEASE_FILES.slice(2)], [8, EIGHT_CPU_FILES]]) {
      if (await hasVerifiedFile(pair[0], verified) && await hasVerifiedFile(pair[1], verified)) available.push(cpus);
    }
    const cpus = preferred === 4 || preferred === 8 ? preferred
      : cores >= 8 && (available.includes(8) || !available.length) ? 8 : available[0] ?? 4;
    const files = cpus === 8 ? [...RELEASE_FILES.slice(0, 2), ...EIGHT_CPU_FILES] : RELEASE_FILES;
    for (const fileSpec of files) {
      totalBytes += fileSpec.size;
      if (await hasVerifiedFile(fileSpec, verified)) cachedBytes += fileSpec.size;
      else missing.push(fileSpec);
    }
    const unpacked = missing.length === 0 && (await siteUnpacked(verified));
    return {
      ready: missing.length === 0 && unpacked,
      tag: RELEASE_TAG, baseDir, cacheDir, siteDir, cachedBytes, totalBytes, missing, unpacked,
      runtime: RUNTIME, models: MODELS, cpus, available, cores,
    };
  }

  async function plan(cpus) {
    const state = await inspect(cpus);
    const missingBytes = state.missing.reduce((sum, f) => sum + f.size, 0);
    const id = randomUUID();
    currentPlan = { id, tag: RELEASE_TAG, source: releaseBaseUrl(), createdAt: Date.now(), missing: state.missing, unpacked: state.unpacked };
    return {
      id, tag: RELEASE_TAG, source: currentPlan.source, ready: state.ready, cpus: state.cpus,
      bytes: missingBytes, totalBytes: state.totalBytes, cachedBytes: state.cachedBytes,
      packages: state.missing.map(f => ({ id: f.id, name: f.label, file: f.name, size: f.size })),
      licenses: LICENSES, cacheDirectory: cacheDir,
    };
  }

  async function fetchWithGuard(initialUrl, headers, isOfficialSource) {
    let current = initialUrl;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const parsed = new URL(current);
      if (isOfficialSource) {
        if (parsed.protocol !== 'https:' || !ALLOWED_DOWNLOAD_HOSTS.has(parsed.hostname.toLowerCase())) {
          throw fail('DOWNLOAD_BLOCKED', `Blocked download host: ${parsed.hostname}`);
        }
      } else if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw fail('DOWNLOAD_BLOCKED', `Unsupported download scheme: ${parsed.protocol}`);
      }
      const res = await fetchImpl(current, {
        headers,
        redirect: 'manual',
        signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      });
      if (res.status >= 300 && res.status < 400 && res.headers?.get?.('location')) {
        if (hop >= MAX_REDIRECTS) throw fail('DOWNLOAD_FAILED', 'Too many redirects while downloading runtime asset.');
        current = new URL(res.headers.get('location'), current).toString();
        continue;
      }
      return res;
    }
    throw fail('DOWNLOAD_FAILED', 'Too many redirects while downloading runtime asset.');
  }

  async function downloadFile(fileSpec, sourceBase, onProgress) {
    await fsp.mkdir(cacheDir, { recursive: true, mode: 0o700 });
    const targetPath = path.join(cacheDir, fileSpec.name);
    const partPath = targetPath + '.part';
    if (!/^https?:\/\//i.test(sourceBase)) {
      const localSrc = path.join(sourceBase.replace(/\/$/, ''), fileSpec.name);
      await fsp.copyFile(localSrc, partPath);
      if ((await sha256File(partPath)) !== fileSpec.sha256) {
        await fsp.rm(partPath, { force: true });
        throw fail('CHECKSUM_MISMATCH', `${fileSpec.name}: SHA-256 mismatch.`);
      }
      await fsp.rename(partPath, targetPath);
      onProgress(fileSpec.size);
      return;
    }
    const url = sourceBase + encodeURIComponent(fileSpec.name);
    const isOfficialSource = sourceBase === DEFAULT_RELEASE_URL;
    for (let attempt = 1; attempt <= 3; attempt++) {
      let at = 0;
      try {
        const st = await fsp.stat(partPath);
        if (st.size > 0 && st.size <= fileSpec.size) at = st.size;
      } catch {}
      try {
        if (at < fileSpec.size) {
          const res = await fetchWithGuard(url, at > 0 ? { Range: `bytes=${at}-` } : {}, isOfficialSource);
          if (at > 0 && res.status !== 206) at = 0;
          if (!res.ok) throw fail('DOWNLOAD_FAILED', `Failed to download ${fileSpec.name} (HTTP ${res.status}).`);
          const fh = await fsp.open(partPath, at > 0 ? 'r+' : 'w');
          try {
            let written = at;
            onProgress(written);
            for await (const chunk of res.body) {
              const buf = Buffer.from(chunk);
              if (written + buf.length > fileSpec.size) throw fail('DOWNLOAD_FAILED', `${fileSpec.name}: size overflow.`);
              await fh.write(buf, 0, buf.length, written);
              written += buf.length;
              onProgress(written);
            }
            if (written !== fileSpec.size) throw fail('DOWNLOAD_FAILED', `${fileSpec.name}: incomplete (${written}/${fileSpec.size}).`);
          } finally { await fh.close(); }
        }
        if ((await sha256File(partPath)) !== fileSpec.sha256) {
          await fsp.rm(partPath, { force: true });
          throw fail('CHECKSUM_MISMATCH', `${fileSpec.name}: SHA-256 verification failed.`);
        }
        await fsp.rename(partPath, targetPath);
        return;
      } catch (err) {
        if (attempt >= 3 || err?.code === 'CHECKSUM_MISMATCH' || err?.code === 'DOWNLOAD_BLOCKED') throw err;
        await new Promise(resolve => setTimeout(resolve, 1000 * attempt));
      }
    }
  }

  function status() { return activeJob ? { ...activeJob } : { state: 'idle' }; }

  async function install(params = {}) {
    if (activeJob && activeJob.state === 'running') return status();
    if (!currentPlan || params.planId !== currentPlan.id) throw fail('INVALID_PLAN', 'Review the download plan and licenses before installing.');
    if (params.acceptLicenses !== true) throw fail('LICENSE_REQUIRED', 'Accept the open-source licenses before downloading wasmdroid assets.');
    const planSnapshot = currentPlan;
    const totalBytes = planSnapshot.missing.reduce((sum, f) => sum + f.size, 0);
    const startedAt = Date.now();
    activeJob = { state: 'running', phase: planSnapshot.missing.length ? 'downloading' : 'extracting', package: planSnapshot.missing[0]?.label || 'wasmdroid', bytes: 0, total: totalBytes, bytesPerSecond: 0, startedAt };
    activePromise = (async () => {
      try {
        const verified = await readVerified();
        let finishedBytes = 0;
        for (const fileSpec of planSnapshot.missing) {
          activeJob = { ...activeJob, phase: 'downloading', package: fileSpec.label };
          await downloadFile(fileSpec, planSnapshot.source, fileBytes => {
            const totalDone = finishedBytes + fileBytes;
            const elapsedSec = Math.max(0.25, (Date.now() - startedAt) / 1000);
            activeJob = { ...activeJob, bytes: totalDone, bytesPerSecond: Math.round(totalDone / elapsedSec) };
          });
          finishedBytes += fileSpec.size;
          const st = await fsp.stat(path.join(cacheDir, fileSpec.name));
          verified[fileSpec.name] = { size: st.size, mtimeMs: st.mtimeMs, sha256: fileSpec.sha256 };
          await writeVerified(verified);
        }
        activeJob = { ...activeJob, phase: 'extracting', package: 'wasmdroid runtime', bytes: totalBytes };
        const pageSpec = RELEASE_FILES[0];
        extractZipSafe(path.join(cacheDir, pageSpec.name), siteDir);
        await fsp.writeFile(path.join(siteDir, '.page-sha256'), pageSpec.sha256 + '\n', 'utf8');
        activeJob = { state: 'done', phase: 'done', bytes: totalBytes, total: totalBytes, bytesPerSecond: activeJob.bytesPerSecond, finishedAt: Date.now() };
      } catch (err) {
        activeJob = { state: 'failed', phase: 'failed', message: err?.message || 'Download failed.', code: err?.code || 'INSTALL_FAILED', bytes: activeJob?.bytes || 0, total: totalBytes };
      } finally { activePromise = null; }
    })();
    return status();
  }

  async function clearCache() {
    if (activeJob && activeJob.state === 'running') throw fail('BUSY', 'Cannot clear cache while a download is running.');
    await fsp.rm(cacheDir, { recursive: true, force: true });
    currentPlan = null;
    activeJob = null;
    return { cleared: true, cacheDirectory: cacheDir, execution: 'executed' };
  }

  function deviceFile(udid) {
    if (typeof udid !== 'string' || !UUID_RE.test(udid)) throw fail('INVALID_DEVICE', 'Use an exact device ID returned by this plugin.');
    return path.join(devicesDir, udid.toUpperCase() + '.json');
  }

  async function owns(udid) {
    if (typeof udid !== 'string' || !UUID_RE.test(udid)) return false;
    try { return (await fsp.stat(deviceFile(udid))).isFile(); } catch { return false; }
  }

  async function getDevice(udid) {
    try {
      const raw = JSON.parse(await fsp.readFile(deviceFile(udid), 'utf8'));
      const model = MODELS.find(m => m.identifier === raw.deviceType) || MODELS[0];
      if (!raw || raw.udid !== udid.toUpperCase() || raw.backend !== 'wasm') throw fail('DEVICE_METADATA_INVALID', 'Lightweight Android device metadata is damaged.');
      return { ...raw, directory: path.join(devicesDir, udid.toUpperCase()), model };
    } catch (err) {
      if (err?.code === 'ENOENT') throw fail('DEVICE_NOT_OWNED', 'This lightweight Android device does not belong to the plugin.');
      throw err;
    }
  }

  async function listDevices() {
    const names = await fsp.readdir(devicesDir).catch(err => (err.code === 'ENOENT' ? [] : Promise.reject(err)));
    const out = [];
    for (const name of names) {
      if (!name.endsWith('.json') || !UUID_RE.test(name.slice(0, -5))) continue;
      try { out.push(await getDevice(name.slice(0, -5))); } catch {}
    }
    return out;
  }

  async function writeDevice(record) {
    await fsp.mkdir(devicesDir, { recursive: true, mode: 0o700 });
    const filePath = deviceFile(record.udid);
    const tmp = filePath + '.' + randomUUID() + '.tmp';
    try {
      await fsp.writeFile(tmp, JSON.stringify(record, null, 2) + '\n', { mode: 0o600 });
      await fsp.rename(tmp, filePath);
    } finally { await fsp.rm(tmp, { force: true }).catch(() => {}); }
  }

  async function createDevice({ name, runtime, deviceType }) {
    if (runtime !== RUNTIME.identifier) throw fail('INVALID_RUNTIME', `Unsupported lightweight Android runtime: ${runtime}`);
    const model = MODELS.find(m => m.identifier === deviceType);
    if (!model) throw fail('INVALID_DEVICE_TYPE', `Unsupported lightweight Android device type: ${deviceType}`);
    const cleanName = typeof name === 'string' && name.trim() ? name.trim().slice(0, 64) : 'Android 17 Wasm';
    const udid = randomUUID().toUpperCase();
    const deviceDir = path.join(devicesDir, udid);
    await fsp.mkdir(deviceDir, { recursive: true, mode: 0o700 });
    const record = { udid, name: cleanName, platform: 'android', backend: 'wasm', runtime: RUNTIME.identifier, deviceType: model.identifier, memoryMiB: RUNTIME.memoryMiB, directory: deviceDir, createdAt: new Date().toISOString() };
    await writeDevice(record);
    return { ...record, model };
  }

  async function renameDevice(udid, name) {
    const cleanName = typeof name === 'string' && name.trim() ? name.trim().slice(0, 64) : '';
    if (!cleanName) throw fail('INVALID_ARGUMENT', 'Provide a non-empty device name.');
    const { model, ...rest } = await getDevice(udid);
    await writeDevice({ ...rest, name: cleanName });
    return { udid: rest.udid, name: cleanName, execution: 'executed' };
  }

  async function deleteDevice(udid) {
    const existing = await getDevice(udid);
    await fsp.rm(existing.directory, { recursive: true, force: true });
    await fsp.rm(deviceFile(udid), { force: true });
    return { udid: existing.udid, execution: 'executed' };
  }

  return {
    baseDir, cacheDir, siteDir, devicesDir, artifactsDir,
    inspect, plan, install, status, clearCache,
    isInstalling: () => !!(activeJob && activeJob.state === 'running'),
    waitForInstall: () => activePromise,
    owns, getDevice, listDevices, createDevice, renameDevice, deleteDevice, extractZipSafe,
  };
}

module.exports = { createWasmStore, extractZipSafe, sha256File };
