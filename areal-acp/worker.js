'use strict';

const { createInterface } = require('node:readline');
const { detect } = require('./resolve-areal.js');
const { storageRoot } = require('./session-state.js');

const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
let active;
function reply(id, body) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...body }) + '\n');
}
input.on('line', async line => {
  let request;
  try { request = JSON.parse(line); }
  catch { return reply(null, { error: { code: -32700, message: 'Invalid JSON' } }); }
  if (request?.method === '$/cancelRequest') {
    if (active && active.id === request.params?.id) active.controller.abort();
    return;
  }
  if (request?.id == null) return;
  const { id } = request;
  if (request.method !== 'detect') return reply(id, { error: { code: -32601, message: 'Unknown method' } });
  active?.controller.abort();
  const controller = new AbortController();
  active = { id, controller };
  try {
    storageRoot();
    const { binary, ...result } = await detect({ signal: controller.signal });
    reply(id, { result });
  } catch {
    reply(id, { result: { available: false, reason: 'storage' } });
  } finally {
    if (active?.controller === controller) active = null;
  }
});
input.on('close', () => active?.controller.abort());
process.once('SIGTERM', () => { active?.controller.abort(); input.close(); });
