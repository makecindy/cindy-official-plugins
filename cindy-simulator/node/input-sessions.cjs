'use strict';
// `baguette input` processes kept open between tool calls. A process that checks
// the screen (`--expected-screen`) connects to macOS WindowServer, which keeps a
// few Mach ports for every process that ever connected and never frees them; one
// process per tap adds up to a forced logout. One per device costs that once.
//
// What stays exactly as it was with a process per call:
// - Coordinates are pinned. Baguette re-reads the screen inside its own process
//   before every contact it puts down or moves, for as long as the process lives,
//   so a reused session refuses a turned or folded screen like a new one.
// - Nothing is ever sent twice. A session known to be gone before the first write
//   is replaced; once something was written, a failure is reported, not retried.
const {spawn} = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const input = require('./input.cjs');

const IDLE_MS = 120000;

/**
 * Which boot of the device this is. A session opened before a reboot still runs
 * but reaches nothing, so it must not be reused. The file is written once per boot.
 */
async function bootIdentity(deviceSet, udid) {
  try {
    const stat = await fs.stat(path.join(deviceSet, udid, 'data/var/run/launchd_bootstrap.plist'));
    return `${stat.ino}:${stat.mtimeMs}`;
  } catch { return null; }
}

function createInputSessions({binary, deviceSet, children = new Set(), spawnImpl = spawn, now = Date.now, idleMs = IDLE_MS,
  bootOf = udid => bootIdentity(deviceSet, udid), log = line => process.stderr.write(line + '\n')}) {
  const open = new Map(); // `${udid}|touch` or `${udid}|keys` → the session kept for the next call
  const busy = new Set(); // every session in use, kept or not
  const lifters = new Set(); // short-lived lift-only processes started by end()
  let closed = false;
  let closing = null;

  const closedError = () => Object.assign(new Error('Input sessions closed'), {code: 'INPUT_FAILED', execution: 'not_executed'});

  function start(device, pin) {
    const session = input.openSession(binary, ['--udid', device.udid, '--device-set', deviceSet, ...pin], {spawnImpl, now});
    children.add(session.child);
    session.child.on('exit', () => children.delete(session.child));
    session.child.on('error', () => children.delete(session.child));
    return {udid: device.udid, pin: pin.join(' '), session, timer: null, dropped: false};
  }
  function forget(key, entry) {
    clearTimeout(entry.timer);
    if (open.get(key) === entry) open.delete(key);
  }
  /** End a session; if its finger may still be down, lift it, and only lift it. */
  async function end(device, entry) {
    const held = entry.session.held();
    entry.session.close();
    if (!held) return true;
    // Worker/pool shutdown already handles active sessions; never spawn a new lifter after close().
    if (closed) return false;
    // The screen check never applies to a lift, so this process needs no pin (and no WindowServer connection).
    const lifter = start(device, []);
    lifters.add(lifter);
    try {
      const ack = await lifter.session.send(input.liftOf(held), {deadline: now() + 5000});
      if (!ack.ok && !closed) log(`[baguette-input] a touch on ${device.udid} may still be down: ${ack.error || 'lift not confirmed'}`);
      return ack.ok;
    } finally {
      lifters.delete(lifter);
      lifter.session.close();
    }
  }

  /**
   * Run `fn(session)` on the device's session. `pin` is the `--expected-screen`
   * argument pair, or empty for keys and buttons. `keep: false` uses a process of
   * its own. A second caller on the same device also gets its own process instead
   * of waiting behind, or interleaving with, the first one's gesture.
   */
  async function use(device, pin, fn, {keep = true} = {}) {
    if (closed) throw closedError();
    const key = `${device.udid}|${pin.length ? 'touch' : 'keys'}`;
    const boot = keep ? await bootOf(device.udid) : null;
    if (closed) throw closedError();
    // From here to `busy.add` nothing awaits: two callers cannot take one session.
    let entry = boot ? open.get(key) : null;
    if (entry && busy.has(entry)) entry = null;
    else if (entry && (!entry.session.usable() || entry.boot !== boot || entry.pin !== pin.join(' '))) {
      forget(key, entry); entry.session.close(); entry = null;
    }
    if (!entry) {
      entry = start(device, pin);
      entry.boot = boot;
      if (boot && !open.has(key)) open.set(key, entry);
    }
    clearTimeout(entry.timer);
    busy.add(entry);
    try { return await fn(entry.session); }
    catch (error) { entry.dropped = true; throw error; }
    finally {
      busy.delete(entry);
      if (closed) {
        forget(key, entry);
      } else if (open.get(key) !== entry || entry.dropped || !entry.session.usable() || entry.session.held()) {
        forget(key, entry);
        // The action's own result stands whatever happens to the lift.
        await end(device, entry).catch(error => log(`[baguette-input] ${error.message}`));
      } else {
        entry.timer = setTimeout(() => { if (!busy.has(entry)) { forget(key, entry); entry.session.close(); } }, idleMs);
        entry.timer.unref?.();
      }
    }
  }

  /** The device is going away or restarting: its sessions must not outlive it. */
  function drop(udid) {
    for (const [key, entry] of open) if (entry.udid === udid) {
      forget(key, entry);
      // One in use finishes its gesture and is then closed by its own caller.
      if (!busy.has(entry)) entry.session.close();
    }
  }

  /** Worker exit: let go of anything still down, then close. Bounded by the caller. */
  function close() {
    if (closing) return closing;
    closed = true;
    const entries = new Set([...open.values(), ...busy]);
    for (const [key, entry] of open) forget(key, entry);
    for (const lifter of lifters) lifter.session.close();
    closing = Promise.all([...entries].map(async entry => {
      const held = entry.session.held();
      if (held) await entry.session.send(input.liftOf(held), {lift: true});
      entry.session.close();
    })).then(() => {});
    return closing;
  }

  return {use, drop, close};
}

module.exports = {createInputSessions, bootIdentity, IDLE_MS};
