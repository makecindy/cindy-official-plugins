'use strict';

/**
 * Node worker (json-rpc-stdio) for Grok Harness.
 *
 * Methods:
 *   detect({ locale? }) -> { available, path?, version?, source, reason?, message?, messages?, detail? }
 *   setGrokPath({ path }) -> { ok: true, path, version? } | { ok: false, error, path?, detail? }
 *   clearGrokPath() -> { ok: true } | { ok: false, error, detail? }
 *   cliMaintenance({ action, version?, op? }) -> { state, version } | { error }
 *     Checks, installs or updates the official Grok CLI (see cli-installer.cjs). While installing
 *     it sends `progress` keep-alives and `cli-progress` { op, events } notifications.
 */

const readline = require('node:readline');
const maintain = require('./cli-installer.cjs');
const { chooseGrok, clearChosenGrok, detectGrok } = require('./resolve-grok.js');

function reply(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

function replyError(id, code, message) {
  reply({ jsonrpc: '2.0', id, error: { code, message } });
}

const handlers = {
  cliMaintenance(params) {
    return maintain(params, (method, data) => reply({ jsonrpc: '2.0', method, ...(data ? { params: data } : {}) }));
  },
  async detect(params) {
    const locale = params && typeof params.locale === 'string' ? params.locale : undefined;
    return detectGrok({ locale });
  },
  async setGrokPath(params) {
    return chooseGrok(params && params.path);
  },
  async clearGrokPath() {
    return clearChosenGrok();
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
        process.stderr.write(`[grok-acp worker] ${request.method} failed: ${error && error.message ? error.message : error}\n`);
        if (hasId) replyError(request.id, -32603, `Grok Harness ${request.method} failed`);
      },
    );
});

input.on('close', () => {
  process.exit(0);
});
