'use strict';

/**
 * Node worker (json-rpc-stdio). One JSON-RPC 2.0 object per line in each direction;
 * stdout carries protocol messages only.
 *
 * Methods:
 *   detect({ locale? }) -> { available, path?, version?, source, reason?, message?, messages?, detail? }
 *   listModels({}) -> { supported: true, models, providers, version?, modes?, defaultMode? }
 *                   | { supported: false, reason }
 *                   | { supported: true, error, detail? }
 */

const readline = require('node:readline');
const { detectOpencode } = require('./resolve-opencode.cjs');
const { listModels } = require('./opencode-models.cjs');

function reply(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

function replyError(id, code, message) {
  reply({ jsonrpc: '2.0', id, error: { code, message } });
}

let inflightModels = null;

const handlers = {
  async detect(params) {
    const locale = params && typeof params.locale === 'string' ? params.locale : undefined;
    return detectOpencode({ locale });
  },
  async listModels() {
    if (inflightModels) return inflightModels;
    inflightModels = listModels()
      .catch((error) => ({
        supported: true,
        error: 'list-failed',
        detail: String((error && error.message) || error).slice(0, 300),
      }))
      .finally(() => {
        inflightModels = null;
      });
    return inflightModels;
  },
};

const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

input.on('line', (line) => {
  if (!line.trim()) return;
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    replyError(null, -32700, 'Parse error');
    return;
  }
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    replyError(null, -32600, 'Invalid request');
    return;
  }
  const hasId = Object.prototype.hasOwnProperty.call(request, 'id') && request.id !== null;
  if (typeof request.method !== 'string') {
    if (hasId) replyError(request.id, -32600, 'Invalid request');
    return;
  }
  const handler = Object.prototype.hasOwnProperty.call(handlers, request.method) ? handlers[request.method] : null;
  if (!handler) {
    if (hasId) replyError(request.id, -32601, 'Method not found');
    return;
  }
  Promise.resolve()
    .then(() => handler(request.params))
    .then(
      (result) => {
        if (hasId) reply({ jsonrpc: '2.0', id: request.id, result });
      },
      (error) => {
        process.stderr.write(`[cindy-opencode-acp worker] ${request.method} failed: ${error && error.message ? error.message : error}\n`);
        if (hasId) replyError(request.id, -32603, `OpenCode ${request.method} failed`);
      },
    );
});

input.on('close', () => {
  process.exit(0);
});
