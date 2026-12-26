'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const readline = require('node:readline');

const MAX_OUTPUT_BYTES = 256 * 1024;
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const PLACEHOLDER_SCAN_RE = /\{\{[A-Z][A-Z0-9_]{0,23}_[a-z0-9]{8}\}\}/;

function reply(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

function restoreWithPairs(text, pairs) {
  let out = String(text);
  const restored = [];
  if (!Array.isArray(pairs) || pairs.length === 0 || out.indexOf('{{') === -1) {
    return { text: out, restored };
  }
  const seen = new Set();
  for (const pair of pairs) {
    if (!pair || typeof pair.placeholder !== 'string' || typeof pair.raw !== 'string') continue;
    if (!pair.placeholder || out.indexOf(pair.placeholder) === -1) continue;
    out = out.split(pair.placeholder).join(pair.raw);
    if (!seen.has(pair.placeholder)) {
      seen.add(pair.placeholder);
      restored.push(pair.placeholder);
    }
  }
  return { text: out, restored };
}

function maskWithPairs(text, pairs) {
  let out = String(text);
  let count = 0;
  if (!Array.isArray(pairs) || pairs.length === 0 || !out) return { text: out, count: 0 };
  const sorted = pairs
    .filter((p) => p && typeof p.raw === 'string' && p.raw.length >= 3 && typeof p.placeholder === 'string')
    .slice()
    .sort((a, b) => b.raw.length - a.raw.length);
  for (const pair of sorted) {
    if (out.indexOf(pair.raw) !== -1) {
      const parts = out.split(pair.raw);
      count += parts.length - 1;
      out = parts.join(pair.placeholder);
    }
  }
  return { text: out, count };
}

function isInsideRoot(realRoot, candidatePath) {
  const rel = path.relative(realRoot, candidatePath);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function resolveInsideWorkdir(workdir, relativePath, allowRoot) {
  if (typeof workdir !== 'string' || !workdir.trim()) {
    throw new Error('Missing local working directory.');
  }
  const realRoot = fs.realpathSync(path.resolve(workdir));
  const rawTarget = typeof relativePath === 'string' ? relativePath.trim() : '';
  if (!rawTarget) {
    if (allowRoot) return realRoot;
    throw new Error('Path must be a non-empty relative path inside the local working directory.');
  }
  if (path.isAbsolute(rawTarget)) {
    throw new Error('Path must be relative to the local working directory, not an absolute path.');
  }
  const candidate = path.resolve(realRoot, rawTarget);
  if (!isInsideRoot(realRoot, candidate)) {
    throw new Error('Target path escapes the local working directory.');
  }

  // Walk every path segment with lstat so dangling symlinks cannot slip past existsSync.
  const relFromRoot = path.relative(realRoot, candidate);
  const segments = relFromRoot ? relFromRoot.split(path.sep) : [];
  let current = realRoot;
  for (let i = 0; i < segments.length; i++) {
    const next = path.join(current, segments[i]);
    let st;
    try {
      st = fs.lstatSync(next);
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        // Remaining segments do not exist yet; current is already verified inside realRoot.
        return path.join(current, ...segments.slice(i));
      }
      throw err;
    }
    if (st.isSymbolicLink()) {
      const isFinalSegment = i === segments.length - 1;
      if (isFinalSegment && !allowRoot) {
        throw new Error('Refusing to write through a symbolic link.');
      }
      let resolvedLink;
      try {
        resolvedLink = fs.realpathSync(next);
      } catch (err) {
        // Dangling symlink (or unresolvable symlink target)
        throw new Error('Target path traverses a dangling or unresolvable symbolic link.');
      }
      if (!isInsideRoot(realRoot, resolvedLink)) {
        throw new Error('Target path resolves through a symbolic link outside the local working directory.');
      }
      current = resolvedLink;
    } else {
      current = next;
    }
  }
  return current;
}

function killProcessTree(child) {
  if (!child || !child.pid) return;
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' });
    } catch {}
    return;
  }
  // Negative PID targets the entire detached process group (shell + all children).
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    try { child.kill('SIGTERM'); } catch {}
  }
}

function forceKillProcessTree(child) {
  if (!child || !child.pid) return;
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' });
    } catch {}
    return;
  }
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    try { child.kill('SIGKILL'); } catch {}
  }
}

function handleRun(params) {
  return new Promise((resolve, reject) => {
    const workdir = params?.workdir;
    const commandRaw = typeof params?.command === 'string' ? params.command : '';
    if (!commandRaw.trim()) {
      reject(new Error('command must be a non-empty string.'));
      return;
    }

    // Security: never interpolate raw secret values directly into shell source code,
    // because passwords containing spaces, quotes, &, ;, or $() would become shell syntax.
    const pairs = Array.isArray(params?.pairs) ? params.pairs : [];
    const hasPlaceholderInCmd = PLACEHOLDER_SCAN_RE.test(commandRaw) ||
      pairs.some((p) => p && typeof p.placeholder === 'string' && p.placeholder && commandRaw.indexOf(p.placeholder) !== -1);
    if (hasPlaceholderInCmd) {
      reject(new Error(
        'Do not place Secret Shield placeholders directly inside command source (risk of shell syntax injection). ' +
        'Pass placeholders via the "env" object (e.g. env: { "SECRET_PW": "{{PASSWORD_...}}" }) and reference them safely with double quotes in command (e.g. "$SECRET_PW").'
      ));
      return;
    }

    let execCwd;
    try {
      execCwd = resolveInsideWorkdir(workdir, params?.cwd || '', true);
      if (!fs.existsSync(execCwd) || !fs.statSync(execCwd).isDirectory()) {
        reject(new Error('Resolved working directory does not exist or is not a directory.'));
        return;
      }
    } catch (err) {
      reject(err);
      return;
    }

    const restoredSet = new Set();
    const extraEnv = {};
    if (params?.env && typeof params.env === 'object' && !Array.isArray(params.env)) {
      for (const [k, v] of Object.entries(params.env)) {
        if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(k)) {
          reject(new Error(`Invalid environment variable name: ${k}`));
          return;
        }
        const restoredVal = restoreWithPairs(String(v ?? ''), pairs);
        extraEnv[k] = restoredVal.text;
        for (const ph of restoredVal.restored) restoredSet.add(ph);
      }
    }

    const timeoutMs = Math.min(120000, Math.max(1000, Number(params?.timeoutMs) || 30000));
    const shell = process.platform === 'win32'
      ? (process.env.ComSpec || 'cmd.exe')
      : (process.env.SHELL && fs.existsSync(process.env.SHELL) ? process.env.SHELL : '/bin/sh');
    const shellArgs = process.platform === 'win32'
      ? ['/d', '/s', '/c', commandRaw]
      : ['-c', commandRaw];

    const child = spawn(shell, shellArgs, {
      cwd: execCwd,
      env: { ...process.env, ...extraEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32'
    });

    const stdoutChunks = [];
    const stderrChunks = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let stdoutTruncated = false;
    let stderrTruncated = false;
    let timedOut = false;
    let settled = false;
    let forceKillTimer = null;
    let settleFallbackTimer = null;

    function finish(code, signal) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (forceKillTimer) clearTimeout(forceKillTimer);
      if (settleFallbackTimer) clearTimeout(settleFallbackTimer);
      const rawStdout = Buffer.concat(stdoutChunks).toString('utf8');
      const rawStderr = Buffer.concat(stderrChunks).toString('utf8');
      const maskedOut = maskWithPairs(rawStdout, pairs);
      const maskedErr = maskWithPairs(rawStderr, pairs);
      resolve({
        exitCode: typeof code === 'number' ? code : -1,
        signal: signal || null,
        timedOut,
        stdout: maskedOut.text,
        stderr: maskedErr.text,
        stdoutTruncated,
        stderrTruncated,
        restoredPlaceholders: Array.from(restoredSet),
        workerOutputMasked: maskedOut.count + maskedErr.count
      });
    }

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child);
      forceKillTimer = setTimeout(() => {
        forceKillProcessTree(child);
        try { child.stdout.destroy(); } catch {}
        try { child.stderr.destroy(); } catch {}
      }, 500);
      forceKillTimer.unref?.();
      // Bounded cleanup fallback in case a lingering descendant held stdio open
      settleFallbackTimer = setTimeout(() => {
        finish(-1, 'SIGKILL');
      }, 1500);
      settleFallbackTimer.unref?.();
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      if (stdoutBytes < MAX_OUTPUT_BYTES) {
        const take = chunk.subarray(0, MAX_OUTPUT_BYTES - stdoutBytes);
        stdoutChunks.push(take);
        stdoutBytes += take.length;
      }
      if (stdoutBytes >= MAX_OUTPUT_BYTES && chunk.length > 0) {
        stdoutTruncated = true;
      }
    });

    child.stderr.on('data', (chunk) => {
      if (stderrBytes < MAX_OUTPUT_BYTES) {
        const take = chunk.subarray(0, MAX_OUTPUT_BYTES - stderrBytes);
        stderrChunks.push(take);
        stderrBytes += take.length;
      }
      if (stderrBytes >= MAX_OUTPUT_BYTES && chunk.length > 0) {
        stderrTruncated = true;
      }
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (forceKillTimer) clearTimeout(forceKillTimer);
      if (settleFallbackTimer) clearTimeout(settleFallbackTimer);
      reject(new Error(`Failed to launch command: ${err.message}`));
    });

    child.on('close', (code, signal) => {
      finish(code, signal);
    });
  });
}

function writeFileNoFollow(target, content) {
  const noFollowFlag = typeof fs.constants.O_NOFOLLOW === 'number' ? fs.constants.O_NOFOLLOW : 0;
  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | noFollowFlag;
  const fd = fs.openSync(target, flags, 0o600);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) {
      throw new Error('Target is not a regular file.');
    }
    fs.writeFileSync(fd, content, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
}

function handleWrite(params) {
  const workdir = params?.workdir;
  const relPath = params?.path;
  const mode = params?.mode;
  if (mode !== 'write' && mode !== 'replace') {
    throw new Error('mode must be "write" or "replace".');
  }
  const target = resolveInsideWorkdir(workdir, relPath, false);
  const pairs = Array.isArray(params?.pairs) ? params.pairs : [];
  const restoredSet = new Set();

  if (mode === 'write') {
    if (typeof params?.content !== 'string') {
      throw new Error('content must be a string when mode is "write".');
    }
    const res = restoreWithPairs(params.content, pairs);
    for (const ph of res.restored) restoredSet.add(ph);
    const bytes = Buffer.byteLength(res.text, 'utf8');
    if (bytes > MAX_FILE_BYTES) {
      throw new Error('File content exceeds 4 MiB limit.');
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    writeFileNoFollow(target, res.text);
    return {
      path: relPath,
      mode: 'write',
      bytesWritten: bytes,
      restoredPlaceholders: Array.from(restoredSet)
    };
  }

  // mode === 'replace'
  if (typeof params?.oldText !== 'string' || params.oldText.length === 0) {
    throw new Error('old_text must be a non-empty string when mode is "replace".');
  }
  if (typeof params?.newText !== 'string') {
    throw new Error('new_text must be a string when mode is "replace".');
  }
  let stat;
  try {
    stat = fs.lstatSync(target);
  } catch {
    throw new Error(`Target file does not exist: ${relPath}`);
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`Target must be an existing regular file: ${relPath}`);
  }
  if (stat.size > MAX_FILE_BYTES) {
    throw new Error('Target file exceeds 4 MiB limit.');
  }
  const current = fs.readFileSync(target, 'utf8');
  const oldRestored = restoreWithPairs(params.oldText, pairs);
  const newRestored = restoreWithPairs(params.newText, pairs);
  for (const ph of oldRestored.restored) restoredSet.add(ph);
  for (const ph of newRestored.restored) restoredSet.add(ph);

  const parts = current.split(oldRestored.text);
  const occurrences = parts.length - 1;
  if (occurrences === 0) {
    throw new Error('old_text was not found in the target file.');
  }
  if (occurrences > 1 && params?.replaceAll !== true) {
    throw new Error(`old_text matched ${occurrences} times; pass replace_all: true or provide more surrounding context.`);
  }
  const next = params?.replaceAll === true
    ? parts.join(newRestored.text)
    : current.replace(oldRestored.text, () => newRestored.text);
  const bytes = Buffer.byteLength(next, 'utf8');
  writeFileNoFollow(target, next);
  return {
    path: relPath,
    mode: 'replace',
    replacements: params?.replaceAll === true ? occurrences : 1,
    bytesWritten: bytes,
    restoredPlaceholders: Array.from(restoredSet)
  };
}

// Cindy loads Node workers via createRequire(entryPath)(entryPath), so require.main !== module.
// Always start the JSON-RPC stdio loop unless explicitly disabled by unit tests.
if (process.env.SECRET_SHIELD_NO_STDIO !== '1') {
  readline.createInterface({ input: process.stdin }).on('line', async (line) => {
    if (!line || !line.trim()) return;
    let request;
    try {
      request = JSON.parse(line);
    } catch {
      reply({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      return;
    }
    const id = request.id ?? null;
    try {
      if (request.method === 'shield/run') {
        const result = await handleRun(request.params);
        reply({ jsonrpc: '2.0', id, result });
        return;
      }
      if (request.method === 'shield/write') {
        const result = handleWrite(request.params);
        reply({ jsonrpc: '2.0', id, result });
        return;
      }
      if (request.method === 'shield/ping') {
        reply({ jsonrpc: '2.0', id, result: { ok: true } });
        return;
      }
      reply({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
    } catch (err) {
      reply({
        jsonrpc: '2.0',
        id,
        error: { code: -32000, message: err instanceof Error ? err.message : String(err) }
      });
    }
  });
}

module.exports = {
  restoreWithPairs,
  maskWithPairs,
  resolveInsideWorkdir,
  handleRun,
  handleWrite
};
