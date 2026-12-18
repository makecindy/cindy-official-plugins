'use strict';

const fs = require('node:fs/promises');
const { createHash } = require('node:crypto');
const { constants } = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const run = promisify(execFile);
const builtInFile = path.join(__dirname, 'hooks.json');
const eventNames = ['TaskStateChanged', 'SelectedSessionChanged', 'HarnessEvent'];
const maxBytes = 65536;
let drives;
let bundledRegistration;
// Linux <linux/magic.h>: ext2/3/4, XFS, Btrfs, F2FS, tmpfs and ramfs.
const linuxLocalTypes = new Set([0xef53, 0x58465342, 0x9123683e, 0xf2f52010, 0x01021994, 0x858458f6]);

function problem(hookCode, readable = false) {
  return Object.assign(new Error(hookCode), { hookCode, readable });
}

function absolute(value, platform) {
  if (typeof value !== 'string' || !value || /[\x00-\x1f]/.test(value)) throw problem('INVALID_PATH');
  if (/^[/\\]{2}/.test(value)) throw problem('LOCAL_PATH_REQUIRED');
  if (platform === 'win32') {
    if (!/^[a-z]:[/\\]/i.test(value) || /[:*?"<>|]/.test(value.slice(2))) throw problem('LOCAL_PATH_REQUIRED');
    return path.win32.normalize(value);
  }
  if (!value.startsWith('/')) throw problem('LOCAL_PATH_REQUIRED');
  return path.posix.normalize(value);
}

function context(options = {}) {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  if (!['darwin', 'linux', 'win32'].includes(platform)) throw problem('UNSUPPORTED_PLATFORM');
  const windows = platform === 'win32';
  const home = options.home ?? os.homedir();
  return { platform, env, home, paths: windows ? path.win32 : path.posix };
}

function stateDirectory({ platform, env, home, paths }) {
  if (platform === 'win32') {
    const root = env.LOCALAPPDATA || paths.join(home, 'AppData', 'Local');
    return paths.join(absolute(root, platform), 'Cindy-Hooks');
  }
  if (platform === 'darwin') return paths.join(absolute(home, platform), 'Library', 'Application Support', 'Cindy-Hooks');
  const xdg = env.XDG_STATE_HOME;
  const base = xdg && paths.isAbsolute(xdg) ? xdg : paths.join(home, '.local', 'state');
  return paths.join(absolute(base, platform), 'cindy-hooks');
}

function resolveConfigPath(input, options) {
  const { platform, paths, env, home } = context(options);
  if (input == null || input === '') return paths.join(absolute(home, platform), '.cindy-hooks', 'hooks.json');
  if (typeof input !== 'string' || input.length > 32767) throw problem('INVALID_PATH');
  const variables = platform === 'win32' ? /%([A-Za-z_][A-Za-z0-9_()]*)%/g : /\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g;
  const expanded = input.replace(variables, (_, first, second) => {
    let key = first || second;
    if (platform === 'win32') key = Object.keys(env).find(name => name.toUpperCase() === key.toUpperCase());
    if (!key || !Object.hasOwn(env, key) || !env[key]) throw problem('ENV_UNDEFINED');
    return env[key];
  });
  const withHome = expanded.replace(platform === 'win32' ? /^~(?=[/\\]|$)/ : /^~(?=\/|$)/, () => home);
  const file = absolute(withHome, platform);
  const basename = paths.basename(file);
  if ((platform === 'win32' ? basename.toLowerCase() : basename) !== 'hooks.json') throw problem('HOOKS_JSON_REQUIRED');
  return file;
}

// Read the OS mount table rather than assuming all paths below / are local.
// For writes in particular, check an existing ancestor before creating any directory.
function mountedVolume(rows, file) {
  let best;
  for (const row of rows) {
    if (row.mount === '/' || file === row.mount || file.startsWith(row.mount + '/')) {
      if (!best || row.mount.length >= best.mount.length) best = row;
    }
  }
  return best;
}

async function checkVolume(file) {
  if (process.platform === 'win32') {
    absolute(file, 'win32');
    if (!drives || Date.now() >= drives.expires) {
      const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
      const { stdout } = await run(ps, ['-NoProfile', '-NonInteractive', '-Command',
        '[IO.DriveInfo]::GetDrives() | Where-Object DriveType -eq Fixed | ForEach-Object Name'],
      { windowsHide: true, timeout: 5000, maxBuffer: 4096 });
      drives = { roots: stdout.toUpperCase().trim().split(/\s+/), expires: Date.now() + 60000 };
    }
    if (!drives.roots.includes(path.parse(file).root.toUpperCase())) throw problem('LOCAL_PATH_REQUIRED');
    return;
  }
  let rows;
  if (process.platform === 'darwin') {
    const { stdout } = await run('/sbin/mount', [], { timeout: 5000, maxBuffer: 1024 * 1024 });
    rows = stdout.split('\n').flatMap(line => {
      const match = / on (\/.*) \(([^()]*)\)$/.exec(line);
      return match ? [{ mount: match[1], local: match[2].split(/,\s*/).includes('local') }] : [];
    });
  } else {
    // statfs checks the current filesystem without reading the entire mount
    // table. For other filesystem types inspect the backing mount.
    if (linuxLocalTypes.has((await fs.statfs(file)).type >>> 0)) return;
    const table = await fs.readFile('/proc/self/mountinfo', 'utf8');
    rows = table.trimEnd().split('\n').map(line => {
      const [mountInfo, deviceInfo] = line.split(' - ');
      const mount = mountInfo.split(' ')[4].replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8)));
      const [type, device] = deviceInfo.split(' ');
      const local = device.startsWith('/dev/') || ['overlay', 'tmpfs', 'ramfs', 'zfs', 'rootfs'].includes(type);
      return { mount, local };
    });
  }
  if (!mountedVolume(rows, file)?.local) throw problem('LOCAL_PATH_REQUIRED');
}

function validate(config) {
  if (!config?.hooks || typeof config.hooks !== 'object' || Array.isArray(config.hooks)) throw problem('INVALID_CONFIG', true);
  for (const name of eventNames) {
    if (!Object.hasOwn(config.hooks, name)) continue;
    const groups = config.hooks[name];
    if (!Array.isArray(groups)) throw problem('INVALID_CONFIG', true);
    let count = 0;
    for (const group of groups) {
      if (!Array.isArray(group?.hooks)) throw problem('INVALID_CONFIG', true);
      for (const hook of group.hooks) {
        if (hook?.type !== 'command' || typeof hook.command !== 'string' || !hook.command.trim() || hook.command.includes('\0') ||
            !Array.isArray(hook.args ?? []) || !(hook.args ?? []).every(arg => typeof arg === 'string' && !arg.includes('\0'))) {
          throw problem('INVALID_CONFIG', true);
        }
        if (++count > 16) throw problem('TOO_MANY_HOOKS', true);
      }
    }
  }
}

// realpath reports ENOENT both for an absent path and for a broken link in
// any component. Only the former permits a missing default to use the bundle.
async function missingConfigCode(filename) {
  let current = filename;
  while (true) {
    let entry;
    try { entry = await fs.lstat(current); }
    catch (error) {
      const parent = path.dirname(current);
      if (error.code !== 'ENOENT' || parent === current) return 'CONFIG_UNREADABLE';
      current = parent;
      continue;
    }
    if (entry.isSymbolicLink()) {
      try { entry = await fs.stat(current); }
      catch (error) { return error.code === 'ENOENT' ? 'CONFIG_DANGLING_LINK' : 'CONFIG_UNREADABLE'; }
    }
    return current !== filename && entry.isDirectory() ? 'CONFIG_NOT_FOUND' : 'CONFIG_UNREADABLE';
  }
}

async function readConfig(filename) {
  try {
    if (process.platform === 'win32') await checkVolume(filename);
    const resolved = await fs.realpath(filename);
    await checkVolume(resolved);
    if (!(await fs.stat(resolved)).isFile()) throw problem('CONFIG_NOT_FILE');
    const handle = await fs.open(resolved, constants.O_RDONLY | (constants.O_NONBLOCK || 0));
    try {
      if (!(await handle.stat()).isFile()) throw problem('CONFIG_NOT_FILE');
      const buf = Buffer.alloc(maxBytes + 1);
      let size = 0;
      while (size < buf.length) {
        const { bytesRead } = await handle.read(buf, size, buf.length - size);
        if (!bytesRead) break;
        size += bytesRead;
      }
      if (size > maxBytes) throw problem('CONFIG_TOO_LARGE', true);
      let config;
      try { config = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(0, size))); }
      catch { throw problem('INVALID_JSON', true); }
      validate(config);
      return config;
    } finally { await handle.close(); }
  } catch (error) {
    if (error.hookCode) throw error;
    if (error.code === 'ENOENT') throw problem(await missingConfigCode(filename));
    throw problem('CONFIG_UNREADABLE');
  }
}

async function loadConfig(input, options) {
  const file = resolveConfigPath(input, options);
  const custom = input != null && input !== '';
  try {
    return { path: file, source: custom ? 'custom' : 'default', config: await readConfig(file), cwd: path.dirname(file) };
  } catch (error) {
    if (custom || error.hookCode !== 'CONFIG_NOT_FOUND') throw error;
    // Installed updates replace the worker; user registrations are re-read.
    bundledRegistration ??= await readConfig(builtInFile);
    return { path: file, source: 'builtin', config: bundledRegistration, cwd: __dirname };
  }
}

// Cindy's packaged Worker is an Electron utility process. Its executable is
// not the system Node that runs a command in hooks.json. Only use a known
// installation location outside the registration as an independent anchor.
async function isInstalledNode(actual) {
  const windows = process.platform === 'win32';
  if (!/^node(?:\.exe)?$/i.test(path.basename(actual))) return false;
  let anchors;
  if (windows) {
    const root = process.env.SystemRoot || process.env.WINDIR;
    if (!root || !path.isAbsolute(root)) return false;
    anchors = ['Program Files', 'Program Files (x86)'].map(dir =>
      path.join(path.parse(root).root, dir, 'nodejs', 'node.exe'));
  } else if (process.platform === 'darwin') {
    anchors = ['/usr/local/bin/node', '/opt/homebrew/bin/node'];
    // Homebrew's versioned formulae can be keg-only. Require its current opt
    // link to designate this particular keg; a Cellar-like path isn't proof.
    const keg = /^(\/opt\/homebrew|\/usr\/local)\/Cellar\/(node(?:@\d+)?)\/\d[\w.-]*\/bin\/node$/.exec(actual);
    if (keg) anchors.push(path.join(keg[1], 'opt', keg[2], 'bin', 'node'));
  } else {
    anchors = ['/usr/bin/node', '/usr/local/bin/node'];
  }
  for (const anchor of anchors) {
    const target = await fs.realpath(anchor).catch(() => null);
    if (target && (windows ? target.toLowerCase() === actual.toLowerCase() : target === actual))
      return nativeNodeImage(actual);
  }
  return false;
}

// Exclude scripts/shims even at a standard Node location. Only bounded header
// reads are needed. The installation itself is part of the OS user's trust.
async function nativeNodeImage(file) {
  const handle = await fs.open(file, 'r');
  try {
    const hdr = Buffer.alloc(64);
    if ((await handle.read(hdr, 0, hdr.length, 0)).bytesRead !== hdr.length) return false;
    if (process.platform === 'linux') return hdr.readUInt32BE(0) === 0x7f454c46;
    if (process.platform === 'darwin') return [0xfeedfacf, 0xcffaedfe, 0xcafebabe, 0xcafebabf].includes(hdr.readUInt32BE(0));
    if (hdr.readUInt16BE(0) !== 0x4d5a) return false;
    const offset = hdr.readUInt32LE(60);
    return (await handle.read(hdr, 0, 4, offset)).bytesRead === 4 && hdr.readUInt32BE(0) === 0x50450000;
  } finally { await handle.close(); }
}

async function trustedHookNode(command, cwd) {
  const windows = process.platform === 'win32';
  const names = windows && !path.extname(command) ? [command + '.com', command + '.exe'] : [command];
  const bare = path.basename(command) === command;
  const dirs = bare ? (process.env.PATH ?? '').split(path.delimiter) : [''];
  if (windows && bare) dirs.unshift(cwd);
  for (const dir of dirs) {
    for (const name of names) {
      const file = path.resolve(cwd, dir, name);
      try {
        if (!(await fs.stat(file)).isFile()) continue;
        if (!windows) await fs.access(file, constants.X_OK);
      } catch (error) {
        if (!['ENOENT', 'ENOTDIR', 'EACCES'].includes(error.code)) return null;
        continue;
      }
      const actual = await fs.realpath(file);
      if (!process.versions.electron && /^node(?:\.exe)?$/i.test(path.basename(process.execPath))) {
        const self = await fs.realpath(process.execPath);
        if (windows ? actual.toLowerCase() === self.toLowerCase() : actual === self) return actual;
      }
      return await isInstalledNode(actual) ? actual : null;
    }
  }
  return null;
}

// These are the LF-normalized files shipped in 18fa64b. A custom command may
// use the same argument names but keep a different state format or private store.
async function publishedV1Scope(registration, verifyRuntime = false) {
  const { config, cwd, source } = registration;
  if (source === 'builtin') return 'none';
  const commands = ['TaskStateChanged', 'SelectedSessionChanged'].flatMap(name =>
    (config.hooks[name] ?? []).flatMap(group => group.hooks));
  const registered = commands.filter(({ command, args }) => /^node(?:\.exe)?$/i.test(path.basename(command)) &&
    args?.length === 2 && args[1] === '${stateFile}' && args[0].replaceAll('\\', '/') === './example/receiver.mjs');
  if (!registered.length) return 'none';
  const hashes = {
    'receiver.mjs': '6f5da3d9948b92385f4b51dea33fde3e25d8b501ac689855f7f4ad42d4d85ac3',
    'events.mjs': '66aac8fe08db96442a28ac7fc2e93a5d119dd3354e35707252961ed70d6bbca0',
  };
  try {
    if (verifyRuntime) {
      if (registered.length !== commands.length || (process.platform !== 'win32' &&
          registered.some(hook => hook.args[0] !== './example/receiver.mjs'))) return 'none';
      const executables = new Map();
      for (const command of new Set(registered.map(hook => hook.command))) {
        const node = await trustedHookNode(command, cwd);
        if (!node) return 'none';
        executables.set(command, node);
      }
      // Keep the checked absolute path for this dispatch. A later PATH lookup
      // could choose another executable on Windows or after a config edit.
      registration.v1Executables = executables;
    }
    const entry = await fs.realpath(path.join(cwd, 'example', 'receiver.mjs'));
    for (const [name, digest] of Object.entries(hashes)) {
      // Node resolves the receiver's relative import from the real entrypoint.
      const filename = name === 'receiver.mjs' ? entry : await fs.realpath(path.join(path.dirname(entry), name));
      await checkVolume(filename);
      const stat = await fs.stat(filename);
      if (!stat.isFile() || stat.size > 32768) return 'none';
      const script = (await fs.readFile(filename, 'utf8')).replaceAll('\r\n', '\n');
      if (createHash('sha256').update(script).digest('hex') !== digest) return 'none';
    }
  } catch { return 'none'; }
  return registered.length === commands.length ? 'only' : 'mixed';
}

async function configStatus(input, options) {
  const status = { ok: false, platform: options?.platform ?? process.platform,
    source: input == null || input === '' ? 'default' : 'custom', configPath: null, defaultPath: null, readable: false, parsed: false };
  try { status.defaultPath = resolveConfigPath('', options); } catch { /* A custom path can still work. */ }
  try {
    status.configPath = resolveConfigPath(input, options);
    const registration = await loadConfig(input, options);
    const { source } = registration;
    const scope = await publishedV1Scope(registration);
    return { ...status, ok: true, source, readable: source !== 'builtin', parsed: source !== 'builtin',
      ...(scope === 'none' ? {} : { publishedV1: scope }) };
  } catch (error) {
    return { ...status, code: error.hookCode || 'CONFIG_UNREADABLE', readable: error.readable === true };
  }
}

async function localDirectory(dir) {
  let actual;
  try { actual = await fs.realpath(dir); }
  catch (error) {
    if (error.code !== 'ENOENT' || dir === path.dirname(dir)) throw error;
    const parent = await localDirectory(path.dirname(dir));
    const child = path.join(parent, path.basename(dir));
    try { await fs.mkdir(child, { mode: 0o700 }); } catch (create) { if (create.code !== 'EEXIST') throw create; }
    actual = await fs.realpath(child);
  }
  await checkVolume(actual);
  return actual;
}

async function stateFilename(builtin, options) {
  const dir = await localDirectory(stateDirectory(context(options)));
  const file = path.join(dir, builtin ? 'state.json' : 'receiver-state.json');
  try {
    if (!(await fs.lstat(file)).isFile()) throw problem('LOCAL_PATH_REQUIRED');
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  return file;
}

module.exports = { resolveConfigPath, loadConfig, configStatus, stateFilename, publishedV1Scope };
