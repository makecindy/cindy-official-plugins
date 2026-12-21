'use strict';

const { createInterface } = require('node:readline');
const { handle } = require('./transport.cjs');

// Cindy loads the declared entry with createRequire from its own launcher.
createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', async (line) => {
  let request;
  try { request = JSON.parse(line); } catch { return; }
  if (request?.jsonrpc !== '2.0' || request.id == null) return;
  const result = await handle(request).catch(() => ({ ok: false, errorCode: 'INTERNAL', sent: false }));
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\n');
});
