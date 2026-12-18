import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

export const plugin = new URL('../../dingtalk/', import.meta.url);
export const read = (path, encoding = 'utf8') => readFileSync(new URL(path, plugin), encoding);
export const manifest = JSON.parse(read('ghost.json'));
export const requireNode = (path) => createRequire(new URL(path, plugin).pathname)(new URL(path, plugin).pathname);
export const requestId = '05e0f52b-592e-44ba-a418-b564138ba8e3';
export const sharing = {
  sourceSessionId: 'task-example', sharedTaskId: 'shared-task-example',
  invitationLink: 'https://relay.example.test/shared-task/join#' + 'A'.repeat(43),
};
export const TOKEN = 'dt-token-example-0123456789';

export const networkJson = (data, status = 200, headers = {}) => ({
  ok: true, status, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(data),
});
const localJson = (data, status = 200) => ({
  ok: status >= 200 && status < 300, status, json: async () => structuredClone(data),
});

// The Node worker answers like Cindy's node bridge: { ok: true, result } with the
// worker's own { ok, body } envelope inside.
export const nodeData = (data) => ({ ok: true, result: { ok: true, body: JSON.stringify(data) } });
export const nodeTool = (data, isError = false) => nodeData({ isError, data });
export const nodeFailure = (errorCode, sent = false, extra = {}) => ({ ok: true, result: { ok: false, errorCode, sent, ...extra } });
export const profile = { result: { userId: 'staff-self', name: 'Me Example', openDingTalkId: 'open-self' } };

export function openRuntime(overrides = {}) {
  const state = {
    context: { locale: 'zh-CN' },
    kv: {},
    disk: new Map(),
    workdirWritable: true,
    ...overrides,
  };
  const requests = [];
  const nodeRequests = [];
  const files = [];
  const messages = [];
  const broadcast = [];
  const routines = [];
  const hostCalls = [];
  const hostRequests = [];
  let channel, handler;
  let sequence = 0;
  const schedulerResult = (data) => ({ content: [{ type: 'text', text: JSON.stringify({ ok: true, data }) }] });
  const cindy = {
    node: {
      request: async (request) => {
        nodeRequests.push(structuredClone(request));
        if (!state.node) throw new Error('Unexpected node request ' + request.method);
        return state.node(structuredClone(request));
      },
    },
    onHostMessage: (callback) => { handler = callback; },
    host: {
      call: async (server, toolName, args) => {
        hostCalls.push(structuredClone({ server, tool: toolName, args }));
        if (state.onHostCall) {
          const result = await state.onHostCall(server, toolName, args);
          if (result) return result;
        }
        if (toolName === 'schedule_list_event_sources') {
          return schedulerResult({ sources: [{ plugin: 'dingtalk', events: [{ type: 'im.message.received' }] }] });
        }
        if (toolName === 'schedule_create') return schedulerResult({ id: 'sched-' + (++sequence) });
        if (toolName === 'schedule_get') return schedulerResult(state.schedule ?? { id: args.id, status: 'active' });
        return schedulerResult({ id: args.id });
      },
    },
    routines: {
      request: async (req) => {
        routines.push(structuredClone(req));
        if (state.onRoutine) return state.onRoutine(req);
        if (req.action === 'subscriptions') return { ok: true, subscriptions: [] };
        return { ok: true, accepted: 1 };
      },
    },
    // Without `hostRequest` the runtime behaves like an older host that knows only app-context.
    request: async (opts) => {
      hostRequests.push(structuredClone(opts));
      if (opts.kind === 'app-context') return { ok: true, context: state.context };
      if (state.hostRequest) return state.hostRequest(structuredClone(opts));
      throw new Error('Unexpected request kind');
    },
    fetch: async (request) => {
      requests.push(structuredClone(request));
      if (!state.network) throw new Error('Unexpected network URL ' + request.url);
      return state.network(request);
    },
    fs: async (params) => {
      files.push(structuredClone(params));
      if (params.root === 'workdir') {
        return state.workdirWritable ? { ok: true, path: params.path, bytes: Buffer.byteLength(params.content) } : { ok: false };
      }
      if (params.op === 'read') {
        const content = state.disk.get(params.path);
        return content === undefined ? { ok: false, errorCode: 'NOT_FOUND' } : { ok: true, content };
      }
      state.disk.set(params.path, params.content);
      return { ok: true };
    },
    send: async (message) => { messages.push(structuredClone(message)); return { ok: true }; },
  };
  const context = vm.createContext({
    URL, TextEncoder, crypto: webcrypto, cindy,
    fetch: async (path) => {
      if (path === '/kv') return localJson(state.kv);
      throw new Error('Unexpected same-origin URL');
    },
    BroadcastChannel: class {
      constructor(name) { this.name = name; channel = this; }
      postMessage(message) { broadcast.push(structuredClone(message)); }
    },
  });
  vm.runInContext(read(manifest.entry), context, { filename: 'dingtalk/dist/plugin.js' });
  async function emitHost(msg) {
    await handler(msg);
  }
  async function tool(name, args, callId = 'test-call-' + (++sequence)) {
    await handler({ type: 'tool-call', tool: name, args, callId });
    return messages.findLast((message) => message.type === 'tool-result' && message.callId === callId).result;
  }
  function session(name, args = {}, session = sharing.sourceSessionId, callId) {
    return tool(name, { session_context: { session_id: session }, ...args }, callId);
  }
  async function settings(type, args = {}) {
    const reqId = 'request-' + (++sequence);
    await channel.onmessage({ data: { type, reqId, ...args } });
    return broadcast.find((entry) => entry.reqId === reqId).result;
  }
  return { state, requests, nodeRequests, files, messages, routines, hostCalls, hostRequests, emitHost, settings, tool, session };
}
