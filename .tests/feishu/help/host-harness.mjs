import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { webcrypto, randomUUID } from 'node:crypto';

const pluginDir = new URL('../../../feishu/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('ghost.json', pluginDir), 'utf8'));
const runtime = readFileSync(new URL(manifest.entry, pluginDir), 'utf8');
export function createHost({ fetcher, fs, accounts = [], source = runtime } = {}) {
  let listener;
  const replies = new Map(), files = new Map();
  const context = vm.createContext({ URL, URLSearchParams, TextEncoder, TextDecoder, crypto: webcrypto,
    setTimeout, clearTimeout, console,
    BroadcastChannel: class { postMessage() {} close() {} },
    fetch: async function (path) {
      if (path !== '/oauth') throw new Error(`Unexpected Host endpoint: ${path}`);
      return { ok: true, json: async function () { return [{ key: 'feishu_account', accounts }]; } };
    },
    cindy: {
      fetch: fetcher,
      fs: fs || async function (request) {
        if (request.op === 'read') return files.has(request.path) ? { ok: true, content: files.get(request.path) } : { ok: false, errorCode: 'NOT_FOUND' };
        files.set(request.path, request.content); return { ok: true };
      },
      onHostMessage: function (callback) { if (listener) throw new Error('Multiple background listeners'); listener = callback; },
      send: function (message) { if (message.type === 'tool-result') replies.set(message.callId, message); }
    }
  });
  vm.runInContext(source, context, { filename: 'feishu/' + manifest.entry });
  return { context, files, operations: {
    identity: context.fetchConnectedAccount, search: context.searchFeishuUsers,
    batchUsers: function (ids, callId, options) { return context.OPS.contact_batch_get_users.run({ open_ids: ids }, callId, options); },
    send: context.OPS.im_send_message.run
  }, rpc: async function (name, args = {}, session = 'task-a') {
    const callId = randomUUID();
    await listener({ type: 'tool-call', tool: name, callId, args: { ...args, ...(session ? { session_context: { session_id: session } } : {}) } });
    const reply = replies.get(callId); replies.delete(callId);
    if (!reply) throw new Error('Missing tool reply');
    return structuredClone(reply);
  } };
}
