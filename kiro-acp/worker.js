'use strict';

/**
 * Node worker (json-rpc-stdio) for Kiro Harness.
 *
 * Methods:
 *   detect({ locale? })      -> { available, installed, path?, version?, source, auth?, reason?, message?, messages?, detail? }
 *   listModels({ sessionId? }) -> { supported: true, models, modes?, defaultMode?, sessionId? } | { supported: false, reason }
 *   setKiroPath({ path })    -> { ok: true, path, version? } | { ok: false, error, path?, detail? }
 *   clearKiroPath()          -> { ok: true } | { ok: false, error, detail? }
 */

const readline = require('node:readline');
const { chooseKiro, clearChosenKiro, detectKiro, killTree } = require('./resolve-kiro.js');
const { listModels } = require('./kiro-models.js');

const activeChildren = new Set();
let inflightModels = null;

function trackChild(child) {
  if (!child) return;
  activeChildren.add(child);
  child.once('exit', () => activeChildren.delete(child));
}

function stopActiveChildren() {
  for (const child of activeChildren) {
    killTree(child, 'SIGKILL');
  }
  activeChildren.clear();
}

function reply(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

function replyError(id, code, message) {
  reply({ jsonrpc: '2.0', id, error: { code, message } });
}

const handlers = {
  async detect(params) {
    const locale = params && typeof params.locale === 'string' ? params.locale : undefined;
    return detectKiro({ locale, onSpawn: trackChild });
  },
  async listModels(params) {
    if (inflightModels) return inflightModels;
    const sessionId = params && typeof params.sessionId === 'string' ? params.sessionId : undefined;
    inflightModels = listModels({ sessionId }, { onSpawn: trackChild })
      .finally(() => { inflightModels = null; });
    return inflightModels;
  },
  async setKiroPath(params) {
    return chooseKiro(params && params.path, { onSpawn: trackChild });
  },
  async clearKiroPath() {
    return clearChosenKiro();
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
        process.stderr.write(`[kiro-acp worker] ${request.method} failed: ${error && error.message ? error.message : error}\n`);
        if (hasId) replyError(request.id, -32603, `Kiro Harness ${request.method} failed`);
      },
    );
});

input.on('close', () => {
  stopActiveChildren();
  process.exit(0);
});

process.on('SIGTERM', () => {
  stopActiveChildren();
  process.exit(0);
});
process.on('SIGINT', () => {
  stopActiveChildren();
  process.exit(0);
});
