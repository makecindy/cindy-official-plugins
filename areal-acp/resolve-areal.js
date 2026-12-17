'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { inside } = require('./session-state.js');
const run = promisify(execFile);
const homebrew = ['/opt/homebrew', '/usr/local', '/home/linuxbrew/.linuxbrew'];
const projectMarkers = ['.git', 'package.json', 'pyproject.toml', 'Cargo.toml', 'go.mod'];

// A shared Homebrew installation can belong to another user. Check the
// resolved path, including Linuxbrew's dedicated parent, before trusting it.
function trustedOwner(resolved, stat) {
  if (stat.uid === 0 || stat.uid === process.getuid()) return true;
  return !(stat.mode & 0o022) && (resolved === '/home/linuxbrew'
    || homebrew.some(prefix => inside(prefix, resolved)));
}

function checkDirectory(dir, workspace, { checkProject = false, home } = {}) {
  if (!path.isAbsolute(dir)) throw new Error('Relative directory');
  for (; dir !== '/'; dir = path.dirname(dir)) {
    const resolved = fs.realpathSync(dir);
    if (workspace && (inside(workspace, dir) || inside(workspace, resolved))) throw new Error('Workspace directory');
    const stat = fs.statSync(resolved);
    if (!stat.isDirectory() || !trustedOwner(resolved, stat)
      || ((stat.mode & 0o002) && !(stat.mode & 0o1000))) throw new Error('Unsafe directory');
    // Dotfiles and Homebrew can themselves be Git checkouts. Only CLI
    // discovery checks project markers, since version managers use Git too.
    if (checkProject && !(home && inside(resolved, home)) && !homebrew.includes(resolved)
      && projectMarkers.some(marker => fs.existsSync(path.join(resolved, marker)))) {
      throw new Error('Project executable');
    }
  }
}

function toolPath(raw, workspace) {
  const dirs = new Set();
  for (const dir of [...(raw || '').split(path.delimiter), '/usr/bin', '/bin', '/usr/sbin', '/sbin']) {
    if (!path.isAbsolute(dir)) continue;
    try {
      const resolved = fs.realpathSync(dir);
      if (resolved.includes(path.delimiter) || dirs.has(resolved)) continue;
      // A sticky temporary directory is safe as an ancestor, never as a PATH entry.
      if (fs.statSync(resolved).mode & 0o002) continue;
      checkDirectory(dir, workspace);
      if (dir !== resolved) checkDirectory(resolved, workspace);
      dirs.add(resolved);
    } catch { /* Ignore missing or untrusted tool directories. */ }
  }
  return [...dirs].join(path.delimiter);
}

function executable(file, workspace, home) {
  const real = fs.realpathSync(file);
  for (const candidate of [file, real]) {
    checkDirectory(path.dirname(candidate), workspace, { checkProject: true, home });
  }
  const stat = fs.statSync(real);
  if (!stat.isFile() || (stat.mode & 0o022) || !trustedOwner(real, stat)) throw new Error('Unsafe executable');
  fs.accessSync(real, fs.constants.X_OK);
  return real;
}

function bundle(candidate, workspace, home) {
  const binary = executable(candidate, workspace, home);
  if (path.basename(binary) !== 'areal' || path.basename(path.dirname(binary)) !== 'bin') throw new Error('Invalid layout');
  const lib = path.resolve(path.dirname(binary), '../libexec/areal');
  const helpers = ['areal-runtime', 'areal-runtime-fs'];
  if (process.platform === 'linux') helpers.push('areal-runtime-reaper');
  for (const name of helpers) executable(path.join(lib, name), workspace, home);
  return binary;
}

function supported(version) {
  const match = /^areal (\d+)\.(\d+)\.(\d+)$/.exec(version.trim());
  return match && (+match[1] > 0 || +match[2] > 1 || (+match[2] === 1 && +match[3] >= 31))
    ? match.slice(1).join('.') : null;
}

async function detect({ workspace, signal, env = process.env } = {}) {
  if (!['darwin-arm64', 'linux-x64'].includes(process.platform + '-' + process.arch)) {
    return { available: false, reason: 'platform' };
  }
  const bins = new Set((env.PATH || '').split(path.delimiter).filter(path.isAbsolute));
  let home = null;
  if (env.HOME && path.isAbsolute(env.HOME)) {
    try { home = fs.realpathSync(env.HOME); } catch {}
    if (home) bins.add(path.join(home, '.local/bin'));
  }
  for (const prefix of homebrew) bins.add(path.join(prefix, 'bin'));
  const deadline = Date.now() + 6000;
  let reason = 'missing';
  for (const bin of bins) {
    if (signal?.aborted || Date.now() >= deadline) break;
    const candidate = path.join(bin, 'areal');
    if (!fs.existsSync(candidate)) continue;
    try {
      const binary = bundle(candidate, workspace, home);
      const probe = async args => (await run(binary, args, {
        env: { PATH: '/usr/bin:/bin' }, cwd: '/', signal,
        timeout: Math.max(1, deadline - Date.now()), killSignal: 'SIGKILL', maxBuffer: 32768,
      })).stdout;
      const version = supported(await probe(['--version']));
      if (!version) { reason = 'version'; continue; }
      const help = await probe(['acp', '--help']);
      if (!['--permissions', '--no-session-name', '--config', '--data-dir'].every(flag => help.includes(flag))) {
        reason = 'version';
        continue;
      }
      return { available: true, binary, version };
    } catch {
      if (signal?.aborted) break;
      if (reason !== 'version') reason = 'invalid';
    }
  }
  return { available: false, reason: signal?.aborted ? 'cancelled' : reason };
}

module.exports = { detect, bundle, supported, toolPath, trustedOwner };
