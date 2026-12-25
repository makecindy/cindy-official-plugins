'use strict';
// The Agent's reads (accessibility tree, screenshots, small frames for waiting)
// through the one `baguette serve` the viewer and Live Screen also use, instead of
// a Baguette process per read (see input-sessions.cjs for why that matters).
//
// Reads never change the device, so every read here may be repeated by the caller:
// null means "the server did not answer this, run the one-shot command instead".
const http = require('node:http');

const START_MS = 8000; // how long a read waits for a server that is still starting
const REST_MS = 60000; // how long reads stay away from a server that keeps failing
const MAX_BYTES = 64 * 1024 * 1024;

/** GET with one overall time limit (http's own timeout only measures silence). */
function get(url, {timeout, origin}) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    const fail = error => { clearTimeout(timer); reject(error); request.destroy(); };
    const timer = setTimeout(() => fail(Object.assign(Error('No answer in time'), {code: 'READ_TIMEOUT'})), timeout);
    const request = http.get(url, {agent: false, headers: {origin}}, response => {
      response.on('data', chunk => { size += chunk.length; if (size > MAX_BYTES) fail(Error('Answer too large')); else chunks.push(chunk); });
      response.on('end', () => {
        if (!response.complete) return fail(Error('Answer cut short'));
        clearTimeout(timer);
        resolve({status: response.statusCode, type: String(response.headers['content-type'] || ''), body: Buffer.concat(chunks)});
      });
      response.on('error', fail);
    });
    request.on('error', fail);
  });
}

/**
 * `acquire()` resolves to {base, release, token?}: the running server, starting it if
 * needed. `retire(target)` stops that server when it hangs, if nothing but reads uses it.
 */
function createSharedReads({acquire, retire = async () => {}, now = Date.now, request = get, startMs = START_MS}) {
  const failing = new Map(); // udid → {count, until}
  let restUntil = 0;

  function failed(udid, strikes = 1) {
    const entry = failing.get(udid) || {count: 0, until: 0};
    entry.count += strikes;
    if (entry.count >= 3) { entry.count = 0; entry.until = now() + REST_MS; }
    failing.set(udid, entry);
    return null;
  }
  // No answer in time: a busy Mac, or a server that hangs. Only the second is stopped.
  async function checkHung(lease) {
    const base = lease.base;
    try { if ((await request(`${base}/simulators`, {timeout: 3000, origin: base})).status === 200) return; } catch {}
    await retire(lease.token ?? base);
  }

  async function server(limit) {
    let timer, late = false;
    const pending = acquire();
    // Late: this read went on without it, so hand the borrowed server straight back.
    pending.then(lease => { if (late) lease.release(); }, () => {});
    try {
      return await Promise.race([pending, new Promise((_, reject) => { timer = setTimeout(() => { late = true; reject(Error('Server start timed out')); }, limit); })]);
    } finally { clearTimeout(timer); }
  }

  async function read(udid, route, {timeout, deadline}) {
    if (now() < restUntil || now() < (failing.get(udid)?.until || 0)) return null;
    const left = () => Math.floor(deadline - now());
    if (left() < 200) return null;
    let lease;
    // Starting may use half of the time; the one-shot command needs the rest.
    try { lease = await server(Math.min(startMs, left() / 2)); }
    catch { restUntil = now() + REST_MS / 2; return null; }
    try {
      if (left() < 200) return null;
      // A read may use all the time that is left, as the one-shot command could:
      // on a busy Mac that is no faster, and giving up early would only add work.
      return await request(`${lease.base}/simulators/${encodeURIComponent(udid)}/${route}`, {timeout: Math.min(timeout, left()), origin: lease.base});
    } catch (error) {
      if (error.code !== 'READ_TIMEOUT') return failed(udid);
      checkHung(lease).catch(() => {});
      return failed(udid, 3);
    } finally { lease.release(); }
  }

  /**
   * The accessibility tree, or what is at a native `point`: {tree}, {error} when
   * Baguette answered that there is nothing to read, or null.
   */
  async function describe(udid, point, {deadline}) {
    const answer = await read(udid, `describe-ui.json${point ? `?x=${point.x}&y=${point.y}` : ''}`, {timeout: 20000, deadline});
    if (!answer) return null;
    let value = null;
    if (answer.status === 200) try { value = JSON.parse(answer.body.toString('utf8')); } catch {}
    if (value?.ok === true && value.tree) { failing.delete(udid); return {tree: value.tree}; }
    if (value?.ok === false) { failing.delete(udid); return {error: typeof value.error === 'string' ? value.error : 'no accessibility data'}; }
    return failed(udid);
  }

  /** The screen as image bytes, 1/`divisor` of its pixels, or null. */
  async function screenshot(udid, {format, divisor, deadline}) {
    // The server encodes a JPEG first in either format; quality 1 keeps that step invisible.
    const answer = await read(udid, `screenshot.${format}?quality=1&scale=${divisor}`, {timeout: 8000, deadline});
    if (!answer) return null;
    if (answer.status !== 200 || !answer.type.startsWith('image/') || !answer.body.length) return failed(udid);
    failing.delete(udid);
    return answer.body;
  }

  return {describe, screenshot};
}

module.exports = {createSharedReads, get};
