'use strict';

const readline = require('node:readline');
const { createWorktreeCleanerEngine } = require('./engine.cjs');

const MAX_STDOUT_LINE_BYTES = 900 * 1024;
const engine = createWorktreeCleanerEngine();

function reply(payload) {
  let serialized = JSON.stringify(payload);
  if (Buffer.byteLength(serialized, 'utf8') > MAX_STDOUT_LINE_BYTES) {
    serialized = JSON.stringify({
      jsonrpc: '2.0',
      id: payload.id ?? null,
      error: {
        code: -32000,
        message: 'Response exceeded the stdio line size budget; narrow the scan or filter.',
      },
    });
  }
  process.stdout.write(serialized + '\n');
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on('line', async (line) => {
  const trimmed = String(line || '').trim();
  if (!trimmed) return;
  let request;
  try {
    request = JSON.parse(trimmed);
  } catch (_) {
    reply({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid JSON request' } });
    return;
  }

  const id = request.id ?? null;
  try {
    const result = await engine.dispatch(request.method, request.params || {});
    reply({ jsonrpc: '2.0', id, result });
  } catch (err) {
    const code = typeof err?.code === 'number' ? err.code : -32000;
    reply({
      jsonrpc: '2.0',
      id,
      error: {
        code,
        message: err?.message ? String(err.message) : 'Worktree Cleaner worker error',
      },
    });
  }
});
