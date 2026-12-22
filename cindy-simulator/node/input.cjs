'use strict';
// Real HID touches through a `baguette input` session, which input-sessions.cjs
// keeps open between tool calls. Every gesture goes through the simulator's
// system touch path, the same one a finger uses: no window, no host mouse, and it
// works while the Mac is locked.
// Coordinates arrive in view points (geometry.cjs) and leave in native points.
const {spawn} = require('node:child_process');
const {toNative} = require('./geometry.cjs');
const {commandBudget} = require('./budget.cjs');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const ACK_MS = 10000;
// Lifting a finger takes about 1 ms. It gets its own second, because a gesture
// that ran out of time must still let go.
const LIFT_MS = 1000;
const CONTACT = /^touch[12]-(down|move)$/;
const liftOf = envelope => ({...envelope, type: envelope.type.replace(/down|move/, 'up')});

/**
 * One `baguette input` process. `send` resolves to its acknowledgement, with
 * `execution` saying what a failure proves. `held()` is the contact that may
 * still be down: a down or move that was written and not confirmed lifted.
 */
function openSession(binary, args, {spawnImpl = spawn, deadline, now = Date.now} = {}) {
  const child = spawnImpl(binary, ['input', ...args], {stdio: ['pipe', 'pipe', 'pipe']});
  const waiting = [];
  let buffer = '', stderr = '', closed = false, closing = false, failed = false, held = null;
  const end = (error, execution = 'unknown') => {
    closed = true;
    while (waiting.length) waiting.shift()({ok: false, error, execution});
  };
  child.stdout.on('data', chunk => {
    buffer += chunk;
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, i).trim(); buffer = buffer.slice(i + 1);
      if (!line) continue;
      let ack; try { ack = JSON.parse(line); } catch { ack = {ok: false, error: 'invalid ack', execution: 'unknown'}; }
      if (!ack || typeof ack.ok !== 'boolean') ack = {ok: false, error: 'invalid ack', execution: 'unknown'};
      waiting.shift()?.(ack);
    }
  });
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-2000); });
  child.on('exit', () => end(stderr.trim().split('\n').pop() || 'input session ended', /display bind failed/i.test(stderr) ? 'not_executed' : 'unknown'));
  child.on('error', error => end(error.message));
  child.stdin.on('error', error => end(error.message));
  const settle = (envelope, ack) => {
    if (ack.ok) { if (/^touch[12]-up$/.test(envelope.type)) held = null; return ack; }
    failed = true;
    const down = /^touch[12]-down$/.test(envelope.type);
    // Baguette names a reason when it refuses a contact before sending it; the
    // phased down is a single contact, so a named refusal means nothing was sent.
    // Without a reason the send itself failed, and that proves nothing.
    const execution = ack.execution || (down && typeof ack.error === 'string' && ack.error ? 'not_executed' : 'unknown');
    if (down && execution === 'not_executed') held = null;
    return {...ack, execution};
  };
  return {
    child,
    held: () => held,
    // Fit for another action: running, and every envelope so far was accepted.
    usable: () => !closed && !closing && !failed,
    send(envelope, {deadline: limit = deadline, lift = false} = {}) {
      if (closed || closing) return Promise.resolve({ok: false, error: 'input session ended', execution: 'not_executed'});
      let timeout = LIFT_MS;
      // A native hold is acknowledged when it ends.
      if (!lift) try { ({timeout} = commandBudget(ACK_MS + (envelope.duration > 0 ? envelope.duration * 1000 : 0), limit, now)); }
      catch (error) { return Promise.resolve({ok: false, error: error.message, execution: 'not_executed'}); }
      return new Promise(resolve => {
        const timer = setTimeout(() => { end('no acknowledgement within the input time budget'); child.kill('SIGKILL'); }, timeout);
        waiting.push(ack => { clearTimeout(timer); resolve(settle(envelope, ack)); });
        if (CONTACT.test(envelope.type)) held = envelope;
        try { child.stdin.write(JSON.stringify(envelope) + '\n'); }
        catch (error) { end(error.message); }
      });
    },
    close() { if (!closed && !closing) { closing = true; child.stdin.end(); setTimeout(() => { if (!closed) child.kill('SIGKILL'); }, 3000).unref?.(); } },
  };
}

/**
 * Turn one Agent gesture into timed HID steps. Returns [{envelope, waitMs}].
 * `screen` is the observed native screen ({width, height, orientation}).
 */
function plan(screen, g) {
  const W = screen.width, H = screen.height, size = {width: W, height: H};
  const at = (x, y) => { const p = toNative(screen, x, y); return {x: clamp(p.x, 0, W), y: clamp(p.y, 0, H)}; };
  const steps = [];
  const push = (envelope, waitMs = 0) => steps.push({envelope: {...envelope, ...(envelope.type.startsWith('touch') || ['tap', 'swipe', 'pinch', 'pan'].includes(envelope.type) ? size : {})}, waitMs});
  const line = (from, to, ms, kind, extra = {}) => {
    const n = Math.max(2, Math.round(ms / 16));
    for (let i = 1; i <= n; i++) {
      const p = at(from[0] + (to[0] - from[0]) * i / n, from[1] + (to[1] - from[1]) * i / n);
      push({type: kind, ...p, ...extra}, ms / n);
    }
  };
  switch (g.kind) {
    case 'tap': {
      const p = at(g.x, g.y), count = g.count || 1, hold = g.duration ?? 0.05;
      // Phased, not Baguette's own `tap`: a refused down then proves that nothing was sent.
      if (count === 1) { push({type: 'touch1-down', ...p}, hold * 1000); push({type: 'touch1-up', ...p}); break; }
      // Two touches on one session: what UITapGestureRecognizer(numberOfTaps: 2) needs.
      for (let i = 0; i < count; i++) { push({type: 'touch1-down', ...p}, 40); push({type: 'touch1-up', ...p}, i < count - 1 ? 90 : 0); }
      break;
    }
    case 'swipe': {
      const a = at(g.from[0], g.from[1]), b = at(g.to[0], g.to[1]);
      // The same ten moves and pauses as Baguette's own `swipe`, phased like the tap.
      const pause = Math.max(8, Math.floor((g.duration ?? 0.3) * 1000 / 12));
      push({type: 'touch1-down', ...a}, pause);
      for (let i = 1; i <= 10; i++) push({type: 'touch1-move', x: a.x + (b.x - a.x) * i / 10, y: a.y + (b.y - a.y) * i / 10}, pause);
      push({type: 'touch1-up', ...b});
      break;
    }
    case 'drag': {
      // Press, hold long enough to pick the item up, move, pause, release.
      const hold = (g.hold ?? 0.6) * 1000, ms = (g.duration ?? 0.8) * 1000;
      push({type: 'touch1-down', ...at(g.from[0], g.from[1])}, hold);
      line(g.from, g.to, ms, 'touch1-move');
      steps[steps.length - 1].waitMs = 150;
      push({type: 'touch1-up', ...at(g.to[0], g.to[1])});
      break;
    }
    case 'edge': {
      // System edge gestures: bottom = home indicator, top = Notification/Control Center.
      const view = g.view, edge = g.edge || 'bottom';
      const from = edge === 'bottom' ? [view.width / 2, view.height - 2] : edge === 'top' ? [g.x ?? view.width * 0.25, 2]
        : edge === 'left' ? [2, view.height / 2] : [view.width - 2, view.height / 2];
      const to = g.to || (edge === 'bottom' ? [view.width / 2, view.height * 0.55] : edge === 'top' ? [from[0], view.height * 0.6]
        : edge === 'left' ? [view.width * 0.7, view.height / 2] : [view.width * 0.3, view.height / 2]);
      const nativeEdge = nativeEdgeOf(screen, edge);
      push({type: 'touch1-down', ...at(from[0], from[1]), edge: nativeEdge}, 30);
      line(from, to, (g.duration ?? 0.35) * 1000, 'touch1-move', {edge: nativeEdge});
      push({type: 'touch1-up', ...at(to[0], to[1]), edge: nativeEdge});
      break;
    }
    case 'pinch': {
      // Two fingers along the view's horizontal axis, spread in points.
      const [cx, cy] = g.center, from = g.from ?? 60, to = g.to ?? 240, ms = (g.duration ?? 0.6) * 1000;
      const pair = s => { const a = at(cx - s / 2, cy), b = at(cx + s / 2, cy); return {x1: a.x, y1: a.y, x2: b.x, y2: b.y}; };
      const n = Math.max(4, Math.round(ms / 16));
      push({type: 'touch2-down', ...pair(from)}, 30);
      for (let i = 1; i <= n; i++) push({type: 'touch2-move', ...pair(from + (to - from) * i / n)}, ms / n);
      push({type: 'touch2-up', ...pair(to)});
      break;
    }
    case 'pan': {
      // Two fingers side by side moved together (maps, two-finger scroll).
      const [x, y] = g.from, [dx, dy] = g.by, ms = (g.duration ?? 0.5) * 1000, gap = 40;
      const pair = t => { const a = at(x - gap / 2 + dx * t, y + dy * t), b = at(x + gap / 2 + dx * t, y + dy * t); return {x1: a.x, y1: a.y, x2: b.x, y2: b.y}; };
      const n = Math.max(4, Math.round(ms / 16));
      push({type: 'touch2-down', ...pair(0)}, 30);
      for (let i = 1; i <= n; i++) push({type: 'touch2-move', ...pair(i / n)}, ms / n);
      push({type: 'touch2-up', ...pair(1)});
      break;
    }
    default: throw Object.assign(new Error('Unknown gesture'), {code: 'INVALID_ARGUMENT'});
  }
  return steps;
}

// Which native edge the user's edge is, given the rotation.
function nativeEdgeOf(screen, edge) {
  const order = ['top', 'right', 'bottom', 'left'], turns = ({90: 1, 180: 2, 270: 3})[{portrait: 0, 'landscape-left': 90, 'portrait-upside-down': 180, 'landscape-right': 270}[screen.orientation] || 0] || 0;
  // View edge rotated back counter-clockwise by the screen's clockwise turn.
  return order[(order.indexOf(edge) - turns + 4) % 4];
}

function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

async function perform(session, steps, {deadline, now = Date.now} = {}) {
  let sent = 0;
  const lift = envelope => session.send(liftOf(envelope), {lift: true}).catch(() => {});
  for (const {envelope, waitMs} of steps) {
    const ack = await session.send(envelope, {deadline}).catch(error => ({ok: false, error: error.message, execution: 'unknown'}));
    if (!ack.ok) {
      // Never leave a finger down. A down that was never sent has nothing to lift.
      if (/-move$/.test(envelope.type) || (CONTACT.test(envelope.type) && ack.execution !== 'not_executed')) await lift(envelope);
      throw Object.assign(new Error(`Touch not confirmed: ${ack.error || 'rejected'}`), {code: 'INPUT_FAILED', execution: sent || ack.execution !== 'not_executed' ? 'unknown' : 'not_executed'});
    }
    sent++;
    if (waitMs > 0) {
      try {
        const {timeout} = commandBudget(waitMs, deadline, now);
        if (timeout < waitMs) throw new Error('Input time budget exhausted during gesture');
        await sleep(waitMs);
      } catch (error) {
        if (CONTACT.test(envelope.type)) await lift(envelope);
        throw Object.assign(error, {code: 'INPUT_FAILED', execution: 'unknown'});
      }
    }
  }
  return sent;
}

module.exports = {openSession, plan, perform, liftOf, nativeEdgeOf};
