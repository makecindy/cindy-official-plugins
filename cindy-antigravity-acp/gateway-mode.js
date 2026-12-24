'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { configFilePath } = require('./resolve-agy.js');

function managedGatewayPresent() {
  const file = process.platform === 'win32'
    ? path.join(process.env.ProgramData || 'C:\\ProgramData', 'Antigravity', 'admin_settings.json')
    : process.platform === 'darwin' ? '/Library/Application Support/Antigravity/admin_settings.json' : '/etc/antigravity/admin_settings.json';
  try {
    fs.lstatSync(file);
    return true;
  } catch (error) {
    return error.code !== 'ENOENT';
  }
}

function modeFiles(env, instance) {
  const config = configFilePath({ env });
  if (!config) return null;
  const dir = path.dirname(config);
  const fileFor = key => path.join(dir, 'auth-mode-' + createHash('sha256').update(key).digest('hex').slice(0, 24));
  const legacy = fileFor(instance);
  const parts = path.normalize(instance).split(path.sep);
  const index = parts.lastIndexOf('cindy-brain');
  if (index < 2 || parts[index - 2] !== 'owners') return { file: legacy };
  const owner = parts[index - 1];
  const scoped = parts[index + 1] === '_ns';
  const namespace = scoped ? parts[index + 2] : '_root';
  const id = parts[index + (scoped ? 3 : 1)];
  if (!owner || !namespace || id !== 'cindy-antigravity-acp') return { file: legacy };
  return { file: fileFor(JSON.stringify([owner, namespace, id])), legacy };
}

function readMode(file) {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > 12) return 'invalid';
    const mode = fs.readFileSync(file, 'utf8').trim();
    return mode === 'gateway' || mode === 'api' ? mode : 'invalid';
  } catch (error) {
    return error.code === 'ENOENT' ? null : 'invalid';
  }
}

function gatewayMode(env = process.env, instance = __dirname) {
  const files = modeFiles(env, instance);
  if (!files) return 'api';
  const { file, legacy } = files;
  const current = readMode(file);
  if (current !== null || !legacy) return current ?? 'api';
  const previous = readMode(legacy);
  if (previous === null) return readMode(file) ?? 'api';
  if (previous === 'invalid') return previous;
  try {
    fs.linkSync(legacy, file);
    fs.unlinkSync(legacy);
  } catch {
    return readMode(file) ?? previous;
  }
  return previous;
}

function saveGatewayMode(mode, env = process.env, instance = __dirname) {
  const file = modeFiles(env, instance)?.file;
  if (!file || !['api', 'gateway'].includes(mode)) return { ok: false };
  const temp = file + '.' + randomUUID();
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(temp, mode, { mode: 0o600, flag: 'wx' });
    fs.renameSync(temp, file);
    return { ok: true, mode };
  } catch {
    try { fs.rmSync(temp, { force: true }); } catch {}
    return { ok: false };
  }
}

module.exports = { gatewayMode, saveGatewayMode, managedGatewayPresent };
