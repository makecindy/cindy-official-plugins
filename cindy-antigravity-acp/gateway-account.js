'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { execFile } = require('node:child_process');
const { accountDirProblem, appDataDirOf, ensureAccountSubdirs, hasIsolatedStoreFile, isIsolationUnverified } = require('./agy-account-dir.js');
const { managedGatewayPresent } = require('./gateway-mode.js');

const METHOD = 'enterprise-gateway';
const FILE = 'cindy-enterprise-gateway.dpapi';

function endpoint(value) {
  if (typeof value !== 'string' || value.length > 1000 || /[\s\\?#@]/.test(value.trim())) return null;
  try {
    const url = new URL(value.trim());
    if (!/^https?:\/\/[^/]/i.test(value.trim()) || !['https:', 'http:'].includes(url.protocol)) return null;
    if (url.username || url.password || !url.hostname || url.hostname.length > 253) return null;
    return url.origin + url.pathname.replace(/\/+$/, '');
  } catch { return null; }
}

function enrollmentEndpoint(value) {
  if (typeof value !== 'string') return null;
  const input = value.trim();
  if (!input || input.startsWith('/') || /^https?:(?!\/\/)/i.test(input)) return null;
  return endpoint(input.includes('://') ? input : 'https://' + input);
}

function needsHttpConsent(profile) {
  return profile?.url?.startsWith('http://') && profile.boundOrigin !== new URL(profile.url).origin;
}

function profilePath(dir) {
  if (accountDirProblem(dir) || fs.lstatSync(dir).isSymbolicLink()) throw new Error('Invalid account directory');
  for (const folder of [path.join(dir, '.gemini'), appDataDirOf(dir)]) {
    try {
      const stat = fs.lstatSync(folder);
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('Invalid account directory');
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return path.join(appDataDirOf(dir), FILE);
}

function revision(dir) {
  if (!dir) return null;
  try {
    const stat = fs.lstatSync(profilePath(dir));
    if (!stat.isFile()) throw new Error('Unsafe Gateway profile');
    return [stat.ino, stat.mtimeMs, stat.size].join(':');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function present(dir) {
  try { return revision(dir) !== null; }
  catch { return true; }
}

async function crypt(dir, input, decrypt) {
  if (process.platform !== 'win32') throw new Error('Windows credential protection required');
  const script = [
    "$ErrorActionPreference='Stop'",
    'Add-Type -AssemblyName System.Security',
    '$data=[Console]::In.ReadToEnd().Split([char]58)',
    '$bytes=[Convert]::FromBase64String($data[0])',
    '$salt=[Convert]::FromBase64String($data[1])',
    '$result=[Security.Cryptography.ProtectedData]::' + (decrypt ? 'Unprotect' : 'Protect') + '($bytes,$salt,[Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[Console]::Out.Write([Convert]::ToBase64String($result))',
  ].join(';');
  const system = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  const exe = path.join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const salt = createHash('sha256').update('cindy-agy:' + path.basename(dir)).digest('base64');
  return new Promise((resolve, reject) => {
    const child = execFile(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true, timeout: 8000, maxBuffer: 65536, encoding: 'buffer',
    }, (error, stdout) => {
      if (error || !stdout.length) return reject(new Error('Gateway credential protection failed'));
      try { resolve(Buffer.from(stdout.toString('ascii'), 'base64')); }
      finally { stdout.fill(0); }
    });
    child.stdin.on('error', () => reject(new Error('Gateway credential protection failed')));
    child.stdin.end(input.toString('base64') + ':' + salt);
  });
}

async function load(dir) {
  const stamp = revision(dir);
  if (!stamp) return null;
  const file = profilePath(dir);
  if (fs.lstatSync(file).size > 32768) throw new Error('Invalid Gateway profile');
  const bytes = await crypt(dir, fs.readFileSync(file), true);
  try {
    if (revision(dir) !== stamp) throw new Error();
    const profile = JSON.parse(bytes.toString('utf8'));
    if (!profile.url || endpoint(profile.url) !== profile.url || !validKey(profile.key)) throw new Error();
    if (profile.boundOrigin !== undefined && profile.boundOrigin !== new URL(profile.url).origin) throw new Error();
    return profile;
  } catch { throw new Error('Invalid Gateway profile'); }
  finally { bytes.fill(0); }
}

async function save(dir, profile, canCommit = () => true) {
  const file = profilePath(dir);
  ensureAccountSubdirs(dir);
  const tmp = file + '.' + randomUUID();
  const data = Buffer.from(JSON.stringify(profile));
  try {
    const encrypted = await crypt(dir, data, false);
    if (!canCommit() || file !== profilePath(dir)) throw new Error('Enrollment changed');
    fs.writeFileSync(tmp, encrypted, { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally {
    data.fill(0);
    fs.rmSync(tmp, { force: true });
  }
}

function validKey(key) {
  return typeof key === 'string' && /^[!-~]{1,4096}$/.test(key);
}

function identity(profile) {
  const host = new URL(profile.url).host;
  return (profile.name ? profile.name + ' · ' : 'Gateway · ') + host;
}

function accountStatus(profile, blocked, ids) {
  return {
    state: 'signed-in',
    identity: { name: identity(profile).slice(0, 80) },
    plan: blocked ? 'Enterprise Gateway · Managed policy' : 'Enterprise Gateway',
    fingerprint: createHash('sha256').update(profile.url + '\n' + profile.key).digest('hex').slice(0, 32),
    models: blocked ? [] : ids,
  };
}

function mayEnroll(dir) {
  return process.platform === 'win32' && dir && !accountDirProblem(dir) && !isIsolationUnverified(dir)
    && (present(dir) || !hasIsolatedStoreFile(dir));
}

async function enrollmentIdentity(dir) {
  const profile = await load(dir);
  return profile && { name: profile.name, url: profile.url };
}

function createEnrollment(notify, managed = managedGatewayPresent) {
  let pending;
  async function finish(params) {
    const state = pending;
    if (!state || state.id !== params?.id || state.cancelled) return { ok: false, error: 'inactive' };
    if (params.cancelled || params.failure) {
      const reason = params.failure === 'busy' ? 'busy' : params.failure ? 'failed' : 'cancelled';
      cancel(state.dir, reason);
      return { ok: true };
    }
    if (state.starting || state.busy) return { ok: false, error: 'busy' };
    const url = enrollmentEndpoint(params.url);
    const name = typeof params.name === 'string' ? params.name.trim() : '';
    if (!url || /[\u0000-\u001f\u007f]/.test(name) || name.length > 32) return { ok: false, error: 'invalid-address' };
    if (state.existing && (state.existing.url !== url || state.existing.name !== name)) return { ok: false, error: 'changed-account' };
    if (state.boundUrl && (state.boundUrl !== url || (state.repair && state.boundName !== name))) return { ok: false, error: 'bound-address' };
    const blocked = managed();
    if (blocked !== (params.acknowledgedPolicy === true)) return { ok: false, error: 'managed' };
    const { protocol, origin } = new URL(url);
    const challenge = state.challenge;
    state.challenge = undefined;
    if (params.confirmation !== undefined && (!challenge || challenge.url !== url || challenge.name !== name || challenge.token !== params.confirmation)) {
      return { ok: false, error: 'bound-address' };
    }
    if (protocol === 'http:' && params.allowHttp !== true) return { ok: false, error: 'http-disabled' };
    if (state.repair && blocked) return { ok: false, error: 'repair-managed' };
    if ((protocol === 'http:' || state.repair) && !state.boundUrl && params.confirmation === undefined) {
      state.challenge = { url, name, token: randomUUID() };
      return { ok: false, error: state.repair ? 'confirm-repair' : 'confirm-http', origin, token: state.challenge.token };
    }
    state.boundUrl = url;
    state.boundName = name;
    state.busy = true;
    const profile = { url, name, key: state.key, boundOrigin: origin };
    try {
      let models = [];
      let capabilities;
      if (!blocked) {
        try {
          const catalog = await state.probe(state.dir, profile);
          models = Array.isArray(catalog) ? catalog : catalog.models;
          if (catalog.modes) capabilities = { modes: catalog.modes, defaultMode: catalog.defaultMode };
        } catch (error) {
          return { ok: false, error: error?.gatewayFailure || 'cli' };
        }
        if (!models.length) return { ok: false, error: 'catalog' };
      }
      if (state.cancelled || pending !== state) return { ok: false, error: 'inactive' };
      if (blocked !== managed()) return { ok: false, error: 'managed' };
      try {
        await save(state.dir, profile, () => !state.cancelled && pending === state
          && blocked === managed() && revision(state.dir) === state.stamp);
      }
      catch { return { ok: false, error: 'storage' }; }
      state.resolve({ ok: true, models, ...(capabilities || {}) });
      return { ok: true };
    } finally {
      state.busy = false;
    }
  }
  function cancel(dir, error = 'cancelled') {
    if (pending && pending.dir === dir) {
      pending.cancelled = true;
      pending.resolve({ ok: false, error });
    }
  }
  async function enroll(dir, key, probe) {
    if (pending) return { ok: false, error: 'busy' };
    if (!validKey(key)) return { ok: false, error: 'invalid-secret' };
    if (!mayEnroll(dir)) return { ok: false, error: 'unsupported' };
    const stamp = revision(dir);
    const id = randomUUID();
    const state = { id, dir, key, probe, stamp, starting: true, cancelled: false };
    const input = new Promise(resolve => { state.resolve = resolve; });
    pending = state;
    const heartbeat = setInterval(() => notify('progress', { stage: 'gateway' }), 15000);
    const timer = setTimeout(() => cancel(dir), 590000);
    try {
      if (stamp) {
        try { state.existing = await enrollmentIdentity(dir); }
        catch { state.repair = true; }
      }
      if (state.cancelled) return await input;
      state.starting = false;
      notify('gateway-enrollment', {
        id, managed: managed(), repair: !!state.repair, name: state.existing?.name || '', url: state.existing?.url || '',
      });
      return await input;
    } finally {
      pending = null;
      if (state.cancelled) notify('gateway-enrollment-ended', { id });
      clearTimeout(timer);
      clearInterval(heartbeat);
    }
  }
  return { finish, cancel, enroll };
}

module.exports = { METHOD, endpoint, enrollmentEndpoint, needsHttpConsent, load, present, revision, save, accountStatus, createEnrollment };
