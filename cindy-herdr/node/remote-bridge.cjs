'use strict';

// Herdr v0.9.5: src/remote.rs, src/remote/attach.rs and src/api/schema/events.rs.
// Private watcher transport. No API accepts an SSH command, path, RPC, environment,
// or a caller-provided address. Only the trusted binding resolver may provide a target.
const { spawn } = require('node:child_process');
const os = require('node:os');
const fs = require('node:fs');

const MARKER = 'herdr-api-bridge-v1';
const ID = 'cindy:events';
const LIFECYCLE = ['pane.created', 'pane.closed', 'pane.exited'];
const EVENTS = new Set([...LIFECYCLE, 'pane.agent_status_changed']
  .flatMap(name => [name, name.replaceAll('.', '_')]));
const PERMANENT = new Set(['MACHINE_NOT_FOUND', 'MACHINE_HOST_KEY', 'MACHINE_AUTH_REQUIRED',
  'MACHINE_INCOMPATIBLE', 'MACHINE_INVALID_RESPONSE', 'MACHINE_OUTPUT_LIMIT', 'MACHINE_NOT_SUPPORTED']);
const error = code => Object.assign(new Error(code), { code });
const validId = id => typeof id === 'string' && id !== 'local' && /^[a-z0-9][a-z0-9_-]{0,127}$/i.test(id);
const validSession = s => typeof s === 'string' && /^[a-z0-9][a-z0-9_.-]{0,63}$/i.test(s);
// SSH URLs, whitespace, options, IP literals requiring brackets, alternate ports,
// and more complex but potentially legitimate profiles remain available via polling.
function validTarget(t) {
  return typeof t === 'string' && t.length <= 253 &&
    /^(?:[a-z0-9][a-z0-9._-]{0,63}@)?[a-z0-9][a-z0-9._-]*$/i.test(t);
}
function paneSet(ids) {
  if (!Array.isArray(ids) || ids.length > 128 || !ids.every(id =>
    typeof id === 'string' && /^w[0-9A-HJKMNP-TV-Z]{1,20}:p[0-9A-HJKMNP-TV-Z]{1,20}$/.test(id))) return null;
  return [...new Set(ids)].sort();
}
function sshEnvironment() {
  // Herdr includes $HOME/.ssh/config; OpenSSH obtains ~ from the passwd entry.
  // A sandbox HOME mismatch could resolve the same saved alias differently.
  let home;
  try { home = os.userInfo().homedir; } catch { return null; }
  if (!['darwin', 'linux'].includes(process.platform) || !home || process.env.HOME !== home) return null;
  const env = { HOME: home, PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C', SSH_ASKPASS_REQUIRE: 'never' };
  // Only if already made available by the host. Never read a key, spawn ssh-add,
  // ask for a password, forward the agent, or request inheritEnv in the manifest.
  if (process.env.SSH_AUTH_SOCK?.startsWith('/')) env.SSH_AUTH_SOCK = process.env.SSH_AUTH_SOCK;
  return env;
}
// Local prerequisite only, never a probe of a saved host or presence of a remote
// installation. The exact per-session capability is learned only on opt-in.
function bridgeAvailable() {
  if (!sshEnvironment()) return false;
  try { fs.accessSync('/usr/bin/ssh', fs.constants.X_OK); return true; } catch { return false; }
}
function sshArgs(profile, check) {
  // OpenSSH joins command arguments in the remote login shell. The only
  // interpolation is a strict ASCII session token; the path is always the
  // quoted POSIX installation used by RemoteHerdr::for_platform in v0.9.5.
  const remote = 'exec "$HOME/.local/bin/herdr" --session ' + profile.session +
    ' remote-api-bridge' + (check ? ' --check' : '');
  return ['-T', '-a', '-x', '-S', 'none', '-o', 'ControlMaster=no', '-o', 'ControlPersist=no',
    '-o', 'BatchMode=yes', '-o', 'NumberOfPasswordPrompts=0', '-o', 'PasswordAuthentication=no',
    '-o', 'KbdInteractiveAuthentication=no', '-o', 'StrictHostKeyChecking=yes',
    '-o', 'UpdateHostKeys=no', '-o', 'ClearAllForwardings=yes', '-o', 'PermitLocalCommand=no',
    '-o', 'RemoteCommand=none', '-o', 'ForkAfterAuthentication=no', '-o', 'ConnectTimeout=8',
    '-o', 'ConnectionAttempts=1', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3',
    '--', profile.target, remote];
}
function classify(diagnostic, code, check) {
  if (/host key verification failed|host identification has changed|host key is known for|no matching host key type|offending .* key/i.test(diagnostic))
    return 'MACHINE_HOST_KEY';
  if (/permission denied|authentication failed|too many authentication failures|sign_and_send_pubkey/i.test(diagnostic))
    return 'MACHINE_AUTH_REQUIRED';
  if (/timed? ?out/i.test(diagnostic)) return 'MACHINE_TIMEOUT';
  if (/bad configuration option|unsupported option/i.test(diagnostic)) return 'MACHINE_NOT_SUPPORTED';
  if (check && code !== 255 && code !== null) return 'MACHINE_INCOMPATIBLE';
  return 'MACHINE_OFFLINE';
}
function killGroup(child) {
  if (!child.pid) return;
  try { process.kill(-child.pid, 'SIGKILL'); }
  catch { try { child.kill('SIGKILL'); } catch { /* already exited */ } }
}

// Resolve/reject on close, not on kill(): replacements must not pile up SSH
// processes. Process group includes a ProxyJump helper from trusted SSH config.
// Real stdout/stderr are never logged, persisted or delivered in callbacks.
function phase({ check, profile, panes, signal, ready, hint, spawnChild, killChild, env, handshakeMs }) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(error('MACHINE_CANCELLED'));
    let child;
    try {
      child = spawnChild('/usr/bin/ssh', sshArgs(profile, check), {
        shell: false, detached: true, cwd: '/', env, stdio: ['pipe', 'pipe', 'pipe']
      });
    } catch { return reject(error('MACHINE_NOT_SUPPORTED')); }
    let failure, ack = false, pending = Buffer.alloc(0), diagnostic = '', stderrBytes = 0;
    const fail = code => {
      if (failure) return;
      failure = code;
      clearTimeout(timer);
      killChild(child);
    };
    const timer = setTimeout(() => fail('MACHINE_TIMEOUT'), handshakeMs);
    timer.unref?.();
    const abort = () => fail('MACHINE_CANCELLED');
    signal.addEventListener('abort', abort, { once: true });
    child.once('error', e => fail(e.code === 'ENOENT' ? 'MACHINE_NOT_SUPPORTED' : 'MACHINE_OFFLINE'));
    child.stdin.on('error', () => { /* EPIPE may precede actionable SSH stderr/close. */ });
    child.stdout.on('error', () => fail('MACHINE_OFFLINE'));
    child.stderr.on('error', () => fail('MACHINE_OFFLINE'));
    child.stderr.on('data', chunk => {
      if (failure) return;
      stderrBytes += chunk.length;
      if (stderrBytes > 16384) return fail('MACHINE_OUTPUT_LIMIT');
      diagnostic += chunk.toString('utf8');
    });
    const frame = bytes => {
      let m;
      try { m = JSON.parse(bytes.toString('utf8')); } catch { return fail('MACHINE_INVALID_RESPONSE'); }
      if (m?.id === ID && m.error) {
        if (m.error.code === 'events_lost' || m.error.code === 'pane_not_found') {
          hint();
          return fail('MACHINE_OFFLINE'); // poll for missed topology/states, then reconnect
        }
        return fail('MACHINE_INCOMPATIBLE');
      }
      if (!ack) {
        if (m?.id !== ID || m.result?.type !== 'subscription_started') return fail('MACHINE_INCOMPATIBLE');
        ack = true;
        clearTimeout(timer);
        ready();
        hint(); // baseline reconciliation after every ACK, including reconnect
      } else if (EVENTS.has(m?.event)) {
        hint(); // never forward m.data, titles or copies of a terminal screen
      } else {
        fail('MACHINE_INVALID_RESPONSE');
      }
    };
    // Bound both a single NDJSON frame and work per second in a noisy stream.
    // Excess data degrades just this machine to snapshots rather than starving
    // the resident worker or making an unbounded queue of pending invalidations.
    let windowStart = Date.now(), windowBytes = 0, frames = 0;
    child.stdout.on('data', chunk => {
      if (failure || signal.aborted) return;
      if (check) {
        if (pending.length + chunk.length > 96) return fail('MACHINE_INCOMPATIBLE');
        pending = Buffer.concat([pending, chunk]);
        return;
      }
      if (Date.now() - windowStart >= 1000) { windowStart = Date.now(); windowBytes = 0; frames = 0; }
      windowBytes += chunk.length;
      if (windowBytes > 1024 * 1024) return fail('MACHINE_OUTPUT_LIMIT');
      let start = 0;
      while (!failure && !signal.aborted && start < chunk.length) {
        const nl = chunk.indexOf(10, start);
        const part = chunk.subarray(start, nl < 0 ? chunk.length : nl);
        if (pending.length + part.length > 65536) return fail('MACHINE_OUTPUT_LIMIT');
        if (nl < 0) { pending = Buffer.concat([pending, part]); break; }
        if (++frames > 256) return fail('MACHINE_OUTPUT_LIMIT');
        frame(pending.length ? Buffer.concat([pending, part]) : part);
        pending = Buffer.alloc(0);
        start = nl + 1;
      }
    });
    child.once('close', code => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      if (failure || signal.aborted) return reject(error(failure || 'MACHINE_CANCELLED'));
      if (code !== 0) return reject(error(classify(diagnostic, code, check)));
      if (check && pending.equals(Buffer.from(MARKER + '\n'))) return resolve();
      if (check) return reject(error('MACHINE_INCOMPATIBLE'));
      reject(error(pending.length ? 'MACHINE_INVALID_RESPONSE' : 'MACHINE_OFFLINE'));
    });
    if (check) child.stdin.end();
    else {
      const subscriptions = [...LIFECYCLE.map(type => ({ type })),
        ...panes.map(pane_id => ({ type: 'pane.agent_status_changed', pane_id }))];
      child.stdin.write(JSON.stringify({ id: ID, method: 'events.subscribe', params: { subscriptions } }) + '\n');
      // Do not end stdin on a live bridge. No other API writes to this stream.
    }
  });
}

function createRemoteBridges({ resolveProfile, onHint = () => {}, onStatus = () => {},
  spawnChild = spawn, killChild = killGroup, environment = sshEnvironment, handshakeMs = 12000,
  retryMs = 2000, maxRetryMs = 60000, hintMs = 350 } = {}) {
  const slots = new Map(), tails = new Map();
  let closed = false;
  const current = s => !closed && slots.get(s.id) === s;
  const status = (s, state, code) => {
    if (current(s)) onStatus(s.id, s.session, s.binding, state, code);
  };
  const hint = s => {
    if (!current(s) || s.hintTimer) return;
    s.hintTimer = setTimeout(() => {
      s.hintTimer = null;
      if (current(s) && !s.blocked) onHint(s.id, s.session, s.binding);
    }, hintMs);
    s.hintTimer.unref?.();
  };
  const stop = id => {
    const s = slots.get(id);
    if (!s) return;
    slots.delete(id);
    clearTimeout(s.retry);
    clearTimeout(s.hintTimer);
    s.abort?.abort();
  };
  function launch(s) {
    if (!current(s) || s.blocked || s.pending) return;
    clearTimeout(s.retry);
    s.retry = null;
    s.pending = true;
    const ctrl = s.abort = new AbortController();
    const active = () => current(s) && !ctrl.signal.aborted && s.abort === ctrl;
    const load = async () => {
      const p = await resolveProfile(s.id, s.session, s.binding);
      if (!active()) throw error('MACHINE_CANCELLED');
      if (p?.id !== s.id || p?.session !== s.session || p?.enabled !== true) throw error('MACHINE_NOT_FOUND');
      if (!validTarget(p.target)) throw error('MACHINE_NOT_SUPPORTED');
      if (s.target && p.target !== s.target) throw error('MACHINE_NOT_FOUND');
      s.target = p.target;
      return { target: p.target, session: s.session };
    };
    const prior = tails.get(s.id);
    const run = (async () => {
      if (prior) await prior;
      if (!active()) return;
      if (s.panes === null || !validSession(s.session)) throw error('MACHINE_NOT_SUPPORTED');
      const env = environment();
      if (!env) throw error('MACHINE_NOT_SUPPORTED');
      status(s, 'connecting');
      let profile = await load();
      const options = { signal: ctrl.signal, panes: s.panes, env, spawnChild, killChild,
        handshakeMs, hint: () => { if (active()) hint(s); }, ready: () => { if (active()) status(s, 'live'); } };
      await phase({ ...options, check: true, profile });
      profile = await load(); // a revoke/rebind during --check cannot start the stream
      await phase({ ...options, check: false, profile });
    })().catch(e => {
      if (!active()) return;
      const code = PERMANENT.has(e?.code) || e?.code === 'MACHINE_TIMEOUT' ? e.code : 'MACHINE_OFFLINE';
      s.blocked = PERMANENT.has(code);
      status(s, 'polling', code);
      if (!s.blocked && active()) {
        hint(s);
        ++s.failures;
        const delay = Math.min(maxRetryMs, retryMs * 2 ** Math.min(8, s.failures - 1));
        s.retry = setTimeout(() => { s.retry = null; launch(s); }, delay);
        s.retry.unref?.();
      }
    }).finally(() => {
      if (tails.get(s.id) === run) tails.delete(s.id);
      s.pending = false;
      if (current(s) && ctrl.signal.aborted && !s.blocked) launch(s);
    });
    tails.set(s.id, run);
  }
  // Caller supplies ONLY bound snapshot pane IDs and only after opt-in. Reconcile
  // does not implicitly clear auth/host-key or incompatible state. stop() followed
  // by a newly authorized reconcile is required for permanent failures.
  function reconcile(id, session, binding, paneIds) {
    if (closed || !validId(id) || typeof binding !== 'string' || !binding || binding.length > 1024) return;
    let s = slots.get(id);
    if (s && (s.session !== session || s.binding !== binding)) { stop(id); s = null; }
    const panes = paneSet(paneIds);
    if (!s) {
      if (slots.size >= 16 || (!tails.has(id) && tails.size >= 16)) return;
      s = { id, session, binding, panes, failures: 0 };
      slots.set(id, s);
      launch(s);
    } else if (!s.blocked && JSON.stringify(panes) !== JSON.stringify(s.panes)) {
      s.panes = panes;
      if (s.pending) s.abort.abort();
      else if (!s.retry) launch(s);
    }
  }
  function close() {
    closed = true;
    for (const id of slots.keys()) stop(id);
    return Promise.all([...tails.values()]);
  }
  return { reconcile, stop, close };
}

module.exports = { createRemoteBridges, bridgeAvailable };
