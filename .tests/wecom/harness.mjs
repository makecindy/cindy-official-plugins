import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

export const plugin = new URL('../../wecom/', import.meta.url);
export const read = (path, encoding = 'utf8') => readFileSync(new URL(path, plugin), encoding);
export const manifest = JSON.parse(read('ghost.json'));
export const requestId = '05e0f52b-592e-44ba-a418-b564138ba8e3';
export const sharing = {
  sourceSessionId: 'task-example', sharedTaskId: 'shared-task-example',
  invitationLink: 'https://relay.example.test/shared-task/join#' + 'A'.repeat(43),
};

export const networkJson = (data, status = 200, headers = {}) => ({
  ok: true, status, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(data),
});
export const localJson = (data, status = 200) => ({
  ok: status >= 200 && status < 300, status, json: async () => structuredClone(data),
});

export function openRuntime(overrides = {}) {
  const state = {
    context: { locale: 'zh-CN' },
    kv: {},
    secrets: [],
    disk: new Map(),
    workdirWritable: true,
    ...overrides,
  };
  const requests = [];
  const files = [];
  const messages = [];
  const broadcast = [];
  const connections = new Map();
  const closed = [];
  let channel, handler;
  let sequence = 0;
  function stream(batches, headers, status = 200) {
    const connectionId = String(++sequence);
    connections.set(connectionId, batches);
    return { ok: true, connectionId, status, headers };
  }
  function defaultRequest() {
    throw new Error('Unexpected network URL');
  }
  const routines = [];
  const hostCalls = [];
  const schedulerResult = (data) => ({ content: [{ type: 'text', text: JSON.stringify({ ok: true, data }) }] });
  const cindy = {
    node: { request: (request) => state.node(structuredClone(request)) },
    onHostMessage: (callback) => { handler = callback; },
    host: {
      call: async (server, toolName, args) => {
        hostCalls.push(structuredClone({ server, tool: toolName, args }));
        if (state.onHostCall) return state.onHostCall(server, toolName, args);
        if (toolName === 'schedule_list_event_sources') {
          return schedulerResult({ sources: [{ plugin: 'wecom', events: [{ type: 'im.message.received' }] }] });
        }
        if (toolName === 'schedule_create') {
          if (!args.agentKind) return { isError: true, content: [{ type: 'text', text: 'agentKind required' }] };
          return schedulerResult({ id: 'sched-' + (++sequence) });
        }
        if (toolName === 'schedule_get') return schedulerResult(state.schedule ?? { id: args.id, status: 'active' });
        return schedulerResult({ id: args.id });
      },
    },
    routines: {
      request: async (req) => {
        routines.push(structuredClone(req));
        if (state.onRoutine) return state.onRoutine(req);
        if (req.action === 'subscriptions') return { ok: true, subscriptions: [] };
        return { ok: true };
      },
    },
    // Without `hostRequest` the runtime behaves like an older host that knows only app-context.
    request: async (opts) => {
      if (opts.kind === 'app-context') return { ok: true, context: state.context };
      if (state.hostRequest) return state.hostRequest(structuredClone(opts));
      throw new Error('Unexpected request kind');
    },
    fetch: async (request) => {
      requests.push(structuredClone(request));
      return state.network ? state.network(request, defaultRequest, stream) : defaultRequest(request);
    },
    network: {
      async read({ connectionId, cursor }) {
        const batches = connections.get(connectionId);
        const batch = batches?.[cursor];
        return batch ?? { ok: false };
      },
      async close({ connectionId }) {
        closed.push(connectionId);
        connections.delete(connectionId);
      },
    },
    fs: async (params) => {
      files.push(structuredClone(params));
      if (state.onFs) {
        const result = state.onFs(params);
        if (result) return result;
      }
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
      if (path === '/secrets') return localJson(state.secrets);
      throw new Error('Unexpected same-origin URL');
    },
    BroadcastChannel: class {
      constructor(name) { this.name = name; channel = this; }
      postMessage(message) { broadcast.push(structuredClone(message)); }
    },
  });
  vm.runInContext(read(manifest.entry), context, { filename: 'wecom/dist/plugin.js' });
  async function emitHost(msg) {
    await handler(msg);
  }
  async function tool(name, args, callId = 'test-call') {
    await handler({ type: 'tool-call', tool: name, args, callId });
    return messages.findLast((message) => message.type === 'tool-result' && message.callId === callId).result;
  }
  function operation(name, args = {}, options = {}) { return tool('call_tool', { name, args, ...options }); }
  function help(name, args = {}, session = sharing.sourceSessionId, callId) {
    return tool(name, { session_context: { session_id: session }, requestId, ...args }, callId);
  }
  async function settings(type, args = {}) {
    const reqId = 'request-' + (++sequence);
    await channel.onmessage({ data: { type, reqId, ...args } });
    return broadcast.find((entry) => entry.reqId === reqId).result;
  }
  return { state, requests, files, messages, closed, routines, hostCalls, emitHost, settings, tool, operation, help };
}
