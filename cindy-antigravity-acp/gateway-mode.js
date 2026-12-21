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

function modeFile(env, instance) {
  const config = configFilePath({ env });
  if (!config) return null;
  const scope = createHash('sha256').update(instance).digest('hex').slice(0, 24);
  return path.join(path.dirname(config), 'auth-mode-' + scope);
}

function gatewayMode(env = process.env, instance = __dirname) {
  const file = modeFile(env, instance);
  if (!file) return 'api';
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > 12) return 'invalid';
    const mode = fs.readFileSync(file, 'utf8').trim();
    return mode === 'gateway' || mode === 'api' ? mode : 'invalid';
  } catch (error) {
    return error.code === 'ENOENT' ? 'api' : 'invalid';
  }
}

function saveGatewayMode(mode, env = process.env, instance = __dirname) {
  const file = modeFile(env, instance);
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
