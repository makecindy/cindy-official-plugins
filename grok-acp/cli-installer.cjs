'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { createReadStream, createWriteStream } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { createGunzip } = require('node:zlib');
const {
  compareVersions,
  createMaintenance,
  fail,
  fetchOfficial,
  run,
  text,
  versionPattern,
} = require('./cli-maintenance.cjs');
const { installIds, pruneRetired, readBootId } = require('./cli-retention.cjs');
const {
  detectGrok,
  managedGrokRoot,
  probeVersion,
  readChosenGrok,
} = require('./resolve-grok.js');

const PRIMARY_ORIGIN = 'https://x.ai';
const FALLBACK_ORIGIN = 'https://storage.googleapis.com';
const PRIMARY_BASE = `${PRIMARY_ORIGIN}/cli`;
const FALLBACK_BASE = `${FALLBACK_ORIGIN}/grok-build-public-artifacts/cli`;
const OFFICIAL_ORIGINS = [PRIMARY_ORIGIN, FALLBACK_ORIGIN];
const MAX_DOWNLOAD_BYTES = 512 * 1024 * 1024;
const MAX_BINARY_BYTES = 512 * 1024 * 1024;

async function resolvePlatform(platform = process.platform, arch = process.arch) {
  const osName = { darwin: 'macos', linux: 'linux', win32: 'windows' }[platform];
  let archName = { x64: 'x86_64', arm64: 'aarch64' }[arch];
  if (!osName || !archName) fail('unsupported');
  // Match x.ai/cli/install.sh: in a Rosetta-translated Node process on Apple Silicon,
  // prefer the native arm64 Grok CLI binary.
  if (osName === 'macos' && archName === 'x86_64') {
    try {
      const { stdout } = await run('/usr/sbin/sysctl', ['-n', 'hw.optional.arm64'], { timeout: 2000 });
      if (stdout.trim() === '1') archName = 'aarch64';
    } catch { /* Intel Mac or sysctl unavailable */ }
  }
  const win = osName === 'windows';
  return { osName, archName, win, target: `${osName}-${archName}` };
}

function parseGoogleMd5(headers) {
  if (!headers || typeof headers.get !== 'function') return null;
  const raw = headers.get('x-goog-hash');
  if (!raw) return null;
  const match = /(?:^|,)\s*md5=([A-Za-z0-9+/=]+)/.exec(raw);
  if (!match) return null;
  try {
    const buf = Buffer.from(match[1], 'base64');
    return buf.length === 16 ? buf.toString('hex') : null;
  } catch {
    return null;
  }
}

async function fetchStableVersion(baseUrl) {
  const body = await text(`${baseUrl}/stable`, OFFICIAL_ORIGINS, 1024, 15000);
  const firstLine = body.replace(/\r/g, '').split('\n')[0].trim();
  if (!versionPattern.test(firstLine)) fail('source');
  return firstLine;
}

async function latest() {
  const info = await resolvePlatform();
  let version;
  let bases;
  try {
    version = await fetchStableVersion(PRIMARY_BASE);
    bases = [PRIMARY_BASE, FALLBACK_BASE];
  } catch {
    version = await fetchStableVersion(FALLBACK_BASE);
    bases = [FALLBACK_BASE];
  }
  const artifact = `grok-${version}-${info.target}${info.win ? '.exe' : ''}`;
  return { version, bases, artifact, win: info.win };
}

async function installed() {
  await pruneRetired(managedGrokRoot()).catch(() => {});
  const check = await detectGrok({ timeoutMs: 10000 });
  const customPathConfigured = Boolean(readChosenGrok());
  return {
    present: Boolean(check.path),
    runnable: check.available,
    version: check.version,
    path: check.path,
    customPathConfigured,
  };
}

/** Settings-page steps between "get the official version" and "confirm". */
function plan() {
  return ['download', 'extract', 'probe', 'activate'];
}

async function openArtifactResponse(release) {
  for (const base of release.bases) {
    const gzUrl = `${base}/${release.artifact}.gz`;
    try {
      const response = await fetchOfficial(gzUrl, OFFICIAL_ORIGINS, 420000);
      return { response, gzipped: true };
    } catch (error) {
      if (error && error.httpStatus === 404) {
        try {
          const rawResponse = await fetchOfficial(`${base}/${release.artifact}`, OFFICIAL_ORIGINS, 420000);
          return { response: rawResponse, gzipped: false };
        } catch {
          // Try next base URL.
        }
      }
      // Try next base URL on primary error.
    }
  }
  fail('source');
}

async function downloadVerified(response, destFile, onBytes) {
  const header = response.headers.get('content-length');
  const declared = header === null ? undefined : Number(header);
  if (declared > MAX_DOWNLOAD_BYTES) {
    await response.body.cancel();
    fail('package-too-large');
  }
  const encoding = response.headers.get('content-encoding');
  const identity = !encoding || encoding === 'identity';
  const total = identity && Number.isSafeInteger(declared) && declared > 0 ? declared : undefined;
  const expectedMd5 = identity ? parseGoogleMd5(response.headers) : null;
  const hash = expectedMd5 ? createHash('md5') : null;
  let received = 0;
  onBytes?.(0, total);
  await pipeline(response.body, async function* (chunks) {
    for await (const chunk of chunks) {
      received += chunk.byteLength;
      if (received > MAX_DOWNLOAD_BYTES) fail('package-too-large');
      if (total !== undefined && received > total) fail('integrity');
      hash?.update(chunk);
      onBytes?.(received, total);
      yield chunk;
    }
    if (!received || (total !== undefined && received !== total)) fail('integrity');
    if (hash && expectedMd5 && hash.digest('hex') !== expectedMd5) fail('integrity');
  }, createWriteStream(destFile, { flags: 'wx', mode: 0o600 }));
  return received;
}

async function gunzipBounded(srcFile, destFile) {
  let written = 0;
  try {
    await pipeline(
      createReadStream(srcFile),
      createGunzip(),
      async function* (chunks) {
        for await (const chunk of chunks) {
          written += chunk.byteLength;
          if (written > MAX_BINARY_BYTES) fail('package-too-large');
          yield chunk;
        }
        if (!written) fail('integrity');
      },
      createWriteStream(destFile, { flags: 'wx', mode: 0o600 }),
    );
  } catch (error) {
    if (error && error.maintenanceCode) throw error;
    fail('integrity');
  }
}

async function install(release, current, report) {
  if (current.customPathConfigured || readChosenGrok()) {
    fail('custom-path');
  }
  const root = managedGrokRoot();
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const stage = await fs.mkdtemp(path.join(root, '.install-'));
  const id = randomUUID();
  const marker = path.join(root, `${id}.json`);
  const destination = path.join(root, id);
  const binName = release.win ? 'grok.exe' : 'grok';
  const executable = path.join(stage, binName);
  let activated = false;
  try {
    report.step('download');
    const { response, gzipped } = await openArtifactResponse(release);
    const payload = path.join(stage, gzipped ? 'payload.gz' : binName);
    const size = await downloadVerified(response, payload, (loaded, total) => report.bytes(loaded, total));
    report.note('downloaded', { size });

    report.step('extract');
    if (gzipped) {
      await gunzipBounded(payload, executable);
      await fs.rm(payload, { force: true });
    }
    if (!release.win) await fs.chmod(executable, 0o755);

    report.step('probe');
    const stat = await fs.stat(executable);
    if (!stat.isFile() || stat.size <= 0) fail('integrity');
    const probe = await probeVersion(executable, { timeoutMs: 15000 });
    if (!probe.ok || compareVersions(probe.version, release.version) !== 0) {
      fail('verify');
    }
    report.note('probe', { version: release.version });

    report.step('activate');
    const boot = await readBootId().catch(() => '');
    const older = await installIds(root);
    await fs.rename(stage, destination);
    await fs.writeFile(marker, JSON.stringify({ id, version: release.version, boot, older }), { mode: 0o600, flag: 'wx' });
    await fs.rename(marker, path.join(root, 'current.json'));
    activated = true;
  } finally {
    await fs.rm(stage, { recursive: true, force: true }).catch(() => {});
    await fs.rm(marker, { force: true }).catch(() => {});
    if (!activated) await fs.rm(destination, { recursive: true, force: true }).catch(() => {});
  }
}

const maintain = createMaintenance({ latest, installed, install, plan });

module.exports = maintain;
module.exports.parseGoogleMd5 = parseGoogleMd5;
module.exports.resolvePlatform = resolvePlatform;
module.exports.PRIMARY_BASE = PRIMARY_BASE;
module.exports.FALLBACK_BASE = FALLBACK_BASE;
module.exports.MAX_DOWNLOAD_BYTES = MAX_DOWNLOAD_BYTES;
module.exports.MAX_BINARY_BYTES = MAX_BINARY_BYTES;
