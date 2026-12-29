'use strict';

const { randomBytes } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { createMaintenance, download, fail, json, run, versionPattern, watch, windowsStage } = require('./cli-maintenance.cjs');
const { detectAgy, killTree, readCustomAgyConfig, spawnAgy } = require('./resolve-agy.js');

const manifestHost = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app';
const storage = 'https://storage.googleapis.com';
const maxPackageBytes = 512 * 1024 * 1024;
const win = process.platform === 'win32';
const winLockErrors = new Set(['EBUSY', 'EPERM', 'EACCES']);
const activateRetryDelaysMs = [300, 600, 1000, 1500, 2000];
const staleBackupPattern = /^agy\.exe\.\d+-[0-9a-f]{16}\.old$/i;

function isWinLockError(error) {
  return Boolean(error && winLockErrors.has(error.code));
}

async function retryWinLock(operation, signal) {
  for (let attempt = 0; ; attempt += 1) {
    if (signal?.aborted) fail('cancelled');
    try {
      return await operation();
    } catch (error) {
      if (!isWinLockError(error) || attempt >= activateRetryDelaysMs.length) throw error;
      try {
        await delay(activateRetryDelaysMs[attempt], undefined, signal ? { signal } : undefined);
      } catch (waitError) {
        if (signal?.aborted || waitError?.name === 'AbortError') fail('cancelled');
        throw waitError;
      }
    }
  }
}

async function cleanupStaleWindowsBackups(bin) {
  let entries;
  try {
    entries = await fs.readdir(bin, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isFile() || !staleBackupPattern.test(entry.name)) continue;
    await fs.rm(path.join(bin, entry.name), { force: true }).catch(() => {});
  }
}

async function activateWindowsTarget(executable, target, current, signal) {
  if (!current.present) {
    await retryWinLock(() => fs.rename(executable, target), signal);
    return;
  }
  try {
    await fs.rename(executable, target);
    return;
  } catch (error) {
    if (!isWinLockError(error)) throw error;
  }
  const pid = Number.isInteger(process.pid) && process.pid > 0 ? process.pid : 0;
  const backup = path.join(path.dirname(target), `agy.exe.${pid}-${randomBytes(8).toString('hex')}.old`);
  let movedOld = false;
  try {
    await retryWinLock(() => fs.rename(target, backup), signal);
    movedOld = true;
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      if (isWinLockError(error)) fail('close-agy');
      throw error;
    }
  }
  try {
    await retryWinLock(() => fs.rename(executable, target), signal);
  } catch (error) {
    if (movedOld) {
      await retryWinLock(() => fs.rename(backup, target)).catch(() => {});
    }
    if (isWinLockError(error)) fail('close-agy');
    throw error;
  }
  if (movedOld) {
    await fs.rm(backup, { force: true }).catch(() => {});
  }
}

async function latest() {
  const osName = { darwin: 'darwin', win32: 'windows', linux: 'linux' }[process.platform];
  const arch = { x64: 'amd64', arm64: 'arm64' }[process.arch];
  if (!osName || !arch) fail('unsupported');
  const musl = osName === 'linux' && !process.report.getReport().header.glibcVersionRuntime ? '_musl' : '';
  const release = await json(manifestHost + '/manifests/' + osName + '_' + arch + musl + '.json');
  if (!versionPattern.test(release.version) || !/^[a-f0-9]{128}$/.test(release.sha512) ||
      typeof release.url !== 'string' || !release.url.startsWith(storage + '/antigravity-public/antigravity-cli/')) fail('source');
  return release;
}

async function installed() {
  const check = await detectAgy({ timeoutMs: 10000 });
  const customPathConfigured = Boolean(check.customPathConfigured || readCustomAgyConfig().kind !== 'none');
  return { present: !!check.path, runnable: check.available, version: check.version, path: check.path, customPathConfigured };
}

/** agy's own updater; its output goes to the install log. */
function updateNative(file, report) {
  const child = spawnAgy(file, ['update'], { stdio: ['ignore', 'pipe', 'pipe'] });
  return watch(child, { timeout: 240000, onLine: report.log, kill: target => killTree(target, 'SIGKILL') });
}

function installTarget() {
  const home = os.homedir();
  const bin = win ? path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'agy', 'bin') :
    path.join(home, '.local', 'bin');
  return { bin, target: path.join(bin, win ? 'agy.exe' : 'agy') };
}

// Respect package managers and alternate install locations.
function updatesInPlace(current) {
  const { target } = installTarget();
  return !!current?.path && (win ? current.path.toLowerCase() !== target.toLowerCase() : current.path !== target);
}

/** Settings-page steps between "get the official version" and "confirm". */
function plan(current) {
  if (updatesInPlace(current)) return ['native'];
  return win ? ['download', 'probe', 'activate'] : ['download', 'extract', 'probe', 'activate'];
}

async function checkWindowsTarget(stage, current) {
  const now = await installed();
  if (now.path !== current.path || now.version !== current.version ||
      now.customPathConfigured !== current.customPathConfigured) fail('busy');
  const owner = await fs.lstat(stage).catch(() => fail('busy'));
  if (!owner.isDirectory()) fail('busy');
}

async function install(release, current, report, signal) {
  if (!current.present && (current.customPathConfigured || readCustomAgyConfig().kind !== 'none')) {
    fail('custom-path');
  }
  const { bin, target } = installTarget();
  if (updatesInPlace(current)) {
    report.step('native');
    return updateNative(current.path, report);
  }
  await fs.mkdir(bin, { recursive: true });
  const stage = win ? await windowsStage(bin) : await fs.mkdtemp(path.join(bin, '.agy-install-'));
  try {
    // A different worker may have activated a newer version during manifest lookup.
    if (win) {
      await checkWindowsTarget(stage, current);
    }
    const file = path.join(stage, win ? 'agy.exe' : 'payload.tar.gz');
    report.step('download', win);
    const size = await download(release.url, [storage], file, 'sha512', release.sha512, maxPackageBytes, undefined,
      (loaded, total) => report.bytes(loaded, total),
      win ? { bin, version: release.version, arch: process.arch, signal } : undefined);
    if (signal.aborted) fail('cancelled');
    report.note('downloaded', { size });
    const archive = new URL(release.url).pathname.endsWith('.tar.gz');
    const executable = archive ? path.join(stage, 'antigravity') : file;
    if (archive) {
      report.step('extract');
      await run('/usr/bin/tar', ['-xzf', file, '-C', stage, 'antigravity']);
      if (!(await fs.lstat(executable)).isFile()) fail('integrity');
    }
    if (!win) await fs.chmod(executable, 0o755);
    report.step('probe');
    const { stdout, stderr } = await run(executable, ['--version'], {
      timeout: 15000, env: { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
    });
    if ((stdout.trim() || stderr.trim()).replace(/^(?:agy\s+)?v?/i, '') !== release.version) fail('verify');
    report.note('probe', { version: release.version });
    // The transfer can take minutes. Recheck ownership and the original version at activation.
    if (win) await checkWindowsTarget(stage, current);
    if (signal.aborted) fail('cancelled');
    report.step('activate');
    if (win) await activateWindowsTarget(executable, target, current, signal);
    else await fs.rename(executable, target);
    if (win) await cleanupStaleWindowsBackups(bin);
  } finally {
    // Release only our own stage. A missing marker must not trigger parent cleanup.
    try {
      await fs.rm(stage, { recursive: true });
      if (win) await fs.rmdir(path.dirname(stage));
    } catch { /* A missing stage or another owner's non-empty lock must be left alone. */ }
  }
}

module.exports = createMaintenance({ latest, installed, install, plan });
