'use strict';

const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');

const run = promisify(execFile);
const failure = code => Object.assign(new Error(code), { hookCode: code });

function commandSpec(command, args, cwd, platform = process.platform) {
  const windows = platform === 'win32';
  const paths = windows ? path.win32 : path.posix;
  const hasDirectory = windows ? /[\\/]/.test(command) : command.includes('/');
  if (windows && /\.(cmd|bat)$/i.test(command)) throw failure('INTERPRETER_REQUIRED');
  // Bare names use the desktop process's PATH. Paths with a directory use the
  // registration's directory, including on Windows where CreateProcess has its own search rules.
  return {
    file: hasDirectory ? paths.resolve(cwd, command) : command,
    args,
    options: { cwd, shell: false, windowsHide: true, detached: !windows, stdio: ['pipe', 'ignore', 'ignore'] },
  };
}

async function stopCommand(child, builtin, platform = process.platform, killGroup = process.kill, runFile = run) {
  if (builtin) {
    child.kill(); // The host bridge takes no signal argument.
    return;
  }
  if (child.exitCode != null || child.signalCode != null || !Number.isSafeInteger(child.pid) || child.pid < 1) return;
  try {
    if (platform === 'win32') {
      const systemRoot = process.env.SystemRoot || process.env.WINDIR;
      if (!systemRoot) throw new Error('Missing system root');
      await runFile(path.win32.join(systemRoot, 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'],
        { windowsHide: true, timeout: 2000, maxBuffer: 8192 });
    } else {
      killGroup(-child.pid, 'SIGKILL'); // spawn(detached:true) established a process group.
    }
  } catch {
    if (child.exitCode == null && child.signalCode == null) child.kill('SIGKILL');
  }
}

// Bound both startup (including Cindy's async spawnEntry handshake) and execution.
// A handle returned after timeout is closed without writing a packet.
function deliver(startChild, builtin, input, timeout) {
  return new Promise((resolve, reject) => {
    let child;
    let expired = false;
    let inputFailed = false;
    const timer = setTimeout(async () => {
      expired = true;
      if (child) await stopCommand(child, builtin).catch(() => {});
      reject(failure('HOOK_TIMEOUT'));
    }, timeout);
    const attach = started => {
      child = started;
      child.once('error', () => {
        clearTimeout(timer);
        if (!expired) reject(failure('COMMAND_UNAVAILABLE'));
      });
      child.once('close', code => {
        clearTimeout(timer);
        if (expired) return;
        if (!inputFailed && code === 0) resolve();
        else reject(failure('HOOK_FAILED'));
      });
      if (expired) { void stopCommand(child, builtin).catch(() => {}); return; }
      child.stdin.on?.('error', () => { inputFailed = true; });
      child.stdout?.resume();
      child.stderr?.resume();
      child.stdin.write(input);
      child.stdin.end();
    };
    const failed = async error => {
      clearTimeout(timer);
      if (child && !expired) await stopCommand(child, builtin).catch(() => {});
      reject(error.hookCode ? error : failure('COMMAND_UNAVAILABLE'));
    };
    try {
      const started = startChild();
      if (started?.then) started.then(attach).catch(failed);
      else attach(started);
    } catch (error) { void failed(error); }
  });
}

function startExternal(command, args, cwd) {
  const spec = commandSpec(command, args, cwd);
  return spawn(spec.file, spec.args, spec.options);
}

module.exports = { commandSpec, startExternal, stopCommand, deliver };
