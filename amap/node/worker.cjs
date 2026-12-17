'use strict';

const { createInterface } = require('node:readline');
const { dispatch } = require('./amap-core.cjs');

// Cindy launches bundled Node workers via a bootstrap script that requires this entry,
// so require.main !== module at runtime. Always attach the JSON-RPC stdio loop here.
createInterface({ input: process.stdin }).on('line', async line => {
  if (!line.trim()) return;
  let req;
  try {
    req = JSON.parse(line);
  } catch {
    return;
  }
  if (!req || req.id === undefined) return;
  const response =
    req.method === 'amap/query'
      ? { result: await dispatch(req) }
      : { error: { code: -32601, message: 'Unknown method' } };
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, ...response }) + '\n');
});
