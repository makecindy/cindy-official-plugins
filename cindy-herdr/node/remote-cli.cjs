'use strict';

// Only Herdr resolves SSH targets. No user-supplied command, shell or SSH options.
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');

const MAX_CAPTURE = 8 * 1024 * 1024;
const MAX_RESULT = 768 * 1024; // keep the complete JSON-RPC reply below 1 MiB
const size = value => Buffer.byteLength(JSON.stringify(value));

class MachineError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

// Never return CLI diagnostics: they can include SSH targets, local paths or pane text.
function classify(stderr) {
  let detail = stderr;
  try {
    const { error } = JSON.parse(stderr);
    if (error) detail = error.code + ' ' + error.message;
  } catch { /* OpenSSH and CLI argument errors are plain text. */ }
  if (/host key verification failed|host identification has changed|host_key/i.test(detail)) return 'MACHINE_HOST_KEY';
  if (/permission denied|authentication failed|auth_required|too many authentication failures/i.test(detail)) return 'MACHINE_AUTH_REQUIRED';
  if (/unknown machine|machine .* is disabled/i.test(detail)) return 'MACHINE_NOT_FOUND';
  if (/agent_not_found|pane_not_found|invalid_target|invalid_request/i.test(detail)) return 'MACHINE_TARGET_INVALID';
  if (/timed out|timeout/i.test(detail)) return 'MACHINE_TIMEOUT';
  if (/protocol.*mismatch|unsupported|incompatible|unknown (option|command)|unrecognized (subcommand|option)|does not support|upgrade .*herdr/i.test(detail)) return 'MACHINE_INCOMPATIBLE';
  return 'MACHINE_OFFLINE';
}

function runCli(argv, timeoutMs, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new MachineError('MACHINE_NOT_FOUND'));
    const posix = process.platform !== 'win32';
    const child = spawn('herdr', argv, {
      shell: false, windowsHide: true, detached: posix, stdio: ['ignore', 'pipe', 'pipe']
    });
    const chunks = [];
    let bytes = 0;
    let stderr = '';
    let stopped = false;
    const onAbort = () => stop('MACHINE_NOT_FOUND');
    signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => stop('MACHINE_TIMEOUT'), timeoutMs);
    function stop(code) {
      if (stopped) return;
      stopped = true;
      signal.removeEventListener('abort', onAbort);
      clearTimeout(timer);
      // On Unix the CLI and its SSH children have their own process group.
      if (child.pid) {
        try {
          if (posix) process.kill(-child.pid, 'SIGKILL');
          else child.kill();
        } catch { /* already exited */ }
      }
      child.stdout.destroy();
      child.stderr.destroy();
      reject(new MachineError(code));
    }
    child.stdout.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > MAX_CAPTURE) return stop('MACHINE_OUTPUT_LIMIT');
      chunks.push(chunk);
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-16384); });
    child.once('error', error => stop(error.code === 'ENOENT' ? 'MACHINE_CLI_MISSING' : 'MACHINE_CLI_FAILED'));
    child.once('close', code => {
      signal.removeEventListener('abort', onAbort);
      clearTimeout(timer);
      if (stopped) return;
      if (code !== 0) return reject(new MachineError(classify(stderr)));
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
  });
}

function parse(text) {
  try { return JSON.parse(text); }
  catch { throw new MachineError('MACHINE_INVALID_RESPONSE'); }
}

function validName(value) {
  return typeof value === 'string' && value.length <= 512 && value.trim() !== '' && !/[\x00-\x1f\x7f]/.test(value);
}

function select(rows, selector) {
  // Never reinterpret a disabled ID as a different machine's label.
  let hits = rows.filter(row => row.id === selector);
  if (!hits.length) hits = rows.filter(row => row.enabled && row.label === selector);
  if (hits.length > 1) throw new MachineError('MACHINE_AMBIGUOUS');
  if (!hits[0]?.enabled) throw new MachineError('MACHINE_NOT_FOUND');
  return hits[0];
}

function readArgs(params) {
  const pane = params.pane_id !== undefined;
  const target = pane ? params.pane_id : params.target;
  const { source = 'visible', lines, strip_ansi = true } = params;
  if (pane === (params.target !== undefined) || !validName(target) || target.trimStart().startsWith('-')
      || !['visible', 'recent', 'recent_unwrapped', 'detection'].includes(source)
      || typeof strip_ansi !== 'boolean'
      || (lines !== undefined && (!Number.isSafeInteger(lines) || lines < 1))) {
    throw new MachineError('MACHINE_TARGET_INVALID');
  }
  const argv = [pane ? 'pane' : 'agent', 'read', target, '--source', source.replace('_', '-')];
  if (lines !== undefined) argv.push('--lines', String(lines));
  if (!strip_ansi) argv.push('--format', 'ansi');
  return argv;
}

function screen(profile, params, text) {
  const result = {
    machine: profile.id, session: profile.session, pane_id: params.pane_id, target: params.target,
    source: params.source || 'visible', text, truncated: null
  };
  if (size(result) > MAX_RESULT) {
    // Keep the newest lines. Account for JSON escaping and UTF-16 surrogate pairs.
    let start = 0, end = text.length;
    const budget = MAX_RESULT - size({ ...result, text: '' });
    while (start < end) {
      const mid = Math.floor((start + end) / 2);
      if (size(text.slice(mid)) > budget) start = mid + 1;
      else end = mid;
    }
    if (/[\uDC00-\uDFFF]/.test(text.charAt(start))) start++;
    result.text = text.slice(start);
    result.truncated = true;
  }
  return result;
}

const columns = {
  workspaces: ['workspace_id', 'label', 'focused', 'pane_count', 'tab_count', 'active_tab_id', 'agent_status'],
  tabs: ['workspace_id', 'tab_id', 'label', 'focused', 'pane_count'],
  agents: ['workspace_id', 'tab_id', 'pane_id', 'terminal_id', 'name', 'agent', 'agent_status',
    'terminal_title_stripped', 'terminal_title', 'cwd', 'state_change_seq', 'completion_seq', 'revision'],
  panes: ['workspace_id', 'tab_id', 'pane_id', 'terminal_id', 'label', 'agent', 'agent_status',
    'terminal_title_stripped', 'terminal_title', 'cwd', 'focused']
};

// Filter before the byte budget so a small workspace remains queryable even in a large session.
function project(profile, snapshot, workspaceId) {
  const result = { machine: profile.id, session: profile.session, truncated: false, snapshot: {} };
  let remaining = MAX_RESULT - size(result) - 256;
  for (const [key, fields] of Object.entries(columns)) {
    if (!Array.isArray(snapshot?.[key])) throw new MachineError('MACHINE_INVALID_RESPONSE');
    const rows = result.snapshot[key] = [];
    for (const row of snapshot[key]) {
      if (!row || typeof row !== 'object') throw new MachineError('MACHINE_INVALID_RESPONSE');
      if (workspaceId !== undefined && row.workspace_id !== workspaceId) continue;
      const item = {};
      for (const field of fields) {
        if (['string', 'number', 'boolean'].includes(typeof row[field])) item[field] = row[field];
      }
      const bytes = size(item) + 1;
      if (bytes > remaining) {
        result.truncated = true;
        continue;
      }
      rows.push(item);
      remaining -= bytes;
    }
  }
  return result;
}

function createRemoteCli(timeoutMs = 30000, onInvalidated = () => {}) {
  const running = new Set();
  let closed = false;
  function run(argv, ms, signal) {
    const ctrl = new AbortController();
    const abort = () => ctrl.abort();
    if (closed || signal?.aborted) return Promise.reject(new MachineError('MACHINE_NOT_FOUND'));
    signal?.addEventListener('abort', abort, { once: true });
    running.add(ctrl);
    return runCli(argv, ms, ctrl.signal).finally(() => {
      running.delete(ctrl);
      signal?.removeEventListener('abort', abort);
    });
  }
  const observations = new Map();
  const snapshots = new Map();
  let listing;

  // Refresh the catalog on every operation. Only concurrent lookups share the same list.
  function catalog() {
    if (!listing) {
      listing = run(['machine', 'list', '--json'], Math.min(timeoutMs, 10000)).then(text => {
        const rows = parse(text);
        if (!Array.isArray(rows)) throw new MachineError('MACHINE_INVALID_RESPONSE');
        const active = new Set();
        const ids = new Set();
        for (const row of rows) {
          if (!validName(row?.id) || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(row.id) || row.id === 'local'
              || !validName(row.label) || !validName(row.session) || typeof row.enabled !== 'boolean') {
            throw new MachineError('MACHINE_INVALID_RESPONSE');
          }
          if (ids.has(row.id)) throw new MachineError('MACHINE_INVALID_RESPONSE');
          ids.add(row.id);
          if (row.enabled && !validName(row.target)) throw new MachineError('MACHINE_INVALID_RESPONSE');
          if (row.enabled) {
            active.add(row.id);
            observation(row);
          }
        }
        for (const id of observations.keys()) if (!active.has(id)) {
          observations.delete(id);
          onInvalidated(id);
        }
        return rows;
      }).finally(() => { listing = null; });
    }
    return listing;
  }

  // No cached screens or pane state. In-flight snapshots and reachability belong to
  // a profile binding, never to an unqualified pane ID or a mutable display label.
  function observation(profile) {
    let info = observations.get(profile.id);
    if (!info || info.session !== profile.session || info.target !== profile.target) {
      if (info) onInvalidated(profile.id);
      info = { session: profile.session, target: profile.target, binding: randomUUID(), status: 'unknown' };
      observations.set(profile.id, info);
    }
    return info;
  }

  async function boundProfile(params) {
    if (!validName(params.machine) || !validName(params.session) || !validName(params.binding)) {
      throw new MachineError('MACHINE_TARGET_INVALID');
    }
    const row = (await catalog()).find(item => item.id === params.machine && item.enabled);
    if (!row || row.session !== params.session || observations.get(row.id)?.binding !== params.binding) {
      throw new MachineError('MACHINE_NOT_FOUND');
    }
    return row;
  }

  async function machines(withBinding = false) {
    const rows = await catalog();
    const machines = rows.filter(row => row.enabled).map(row => ({
      id: row.id, label: row.label, session: row.session, status: observation(row).status,
      ...(withBinding === true ? { binding: observation(row).binding } : {})
    }));
    if (size(machines) > MAX_RESULT) throw new MachineError('MACHINE_OUTPUT_LIMIT');
    return { machines };
  }

  // Cancellation releases a shared flight only after its last reader leaves.
  function join(flight, signal) {
    return new Promise((resolve, reject) => {
      flight.readers++;
      let done = false;
      const finish = (send, value) => {
        if (done) return;
        done = true;
        signal?.removeEventListener('abort', abort);
        if (!--flight.readers) flight.ctrl.abort();
        send(value);
      };
      const abort = () => finish(reject, new MachineError('MACHINE_NOT_FOUND'));
      signal?.addEventListener('abort', abort, { once: true });
      flight.promise.then(v => finish(resolve, v), e => finish(reject, e));
      if (signal?.aborted) abort();
    });
  }

  async function query(params, snapshot, options = {}) {
    if (!validName(params.machine) || params.machine === 'local') throw new MachineError('MACHINE_NOT_SUPPORTED');
    const args = snapshot ? ['api', 'snapshot'] : readArgs(params);
    const { signal, bound = false } = options;
    const profile = bound ? await boundProfile(params) : select(await catalog(), params.machine);
    if (signal?.aborted || closed) throw new MachineError('MACHINE_NOT_FOUND');
    const info = observation(profile);
    const argv = ['--machine', profile.id, ...args];
    try {
      let result;
      if (snapshot) {
        // A post-read terminal identity check must not join a snapshot already
        // in flight before the read completed.
        const prior = snapshots.get(profile.id);
        if (options.fresh && prior) {
          try { await join(prior, signal); } catch { /* revalidate in a fresh query */ }
          return query(params, snapshot, { ...options, fresh: false });
        }
        let flight = snapshots.get(profile.id);
        if (flight && flight.info !== info) throw new MachineError('MACHINE_BUSY');
        if (!flight) {
          const ctrl = new AbortController();
          const promise = run(argv, timeoutMs, ctrl.signal).then(text => parse(text)?.result?.snapshot)
            .finally(() => snapshots.delete(profile.id));
          flight = { info, promise, ctrl, readers: 0 };
          snapshots.set(profile.id, flight);
        }
        result = project(profile, await join(flight, signal), params.workspace_id);
      } else {
        result = screen(profile, params, await run(argv, timeoutMs, signal));
      }
      // A profile can be removed, disabled or rebound during SSH. Recheck locally
      // before returning terminal contents; a label reassignment must not retarget them.
      const current = bound ? await boundProfile(params) : select(await catalog(), params.machine);
      if (closed || signal?.aborted || current.id !== profile.id || observations.get(profile.id) !== info) {
        throw new MachineError('MACHINE_NOT_FOUND');
      }
      if (bound) result.binding = info.binding;
      info.status = 'online';
      return result;
    } catch (error) {
      const status = {
        MACHINE_AUTH_REQUIRED: 'auth_required', MACHINE_HOST_KEY: 'host_key',
        MACHINE_INCOMPATIBLE: 'incompatible', MACHINE_TIMEOUT: 'timeout',
        MACHINE_OFFLINE: 'offline', MACHINE_NOT_FOUND: 'unknown'
      }[error.code];
      if (status) info.status = status;
      throw error;
    }
  }

  return {
    machines, boundProfile,
    snapshot: (params, options) => query(params, true, options),
    read: (params, options) => query(params, false, options),
    close() { closed = true; for (const ctrl of running) ctrl.abort(); }
  };
}

module.exports = { createRemoteCli, MachineError };
