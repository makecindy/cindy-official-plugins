import { PassThrough } from 'node:stream';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'cindy-kanban');
const source = readFileSync(join(dir, 'main.js'), 'utf8') + '\nglobalThis.__chat = chat;\nglobalThis.__handle = handle;';

function boot({ failBinding = false, kv: seed = {}, schedules = [], nodeRequest = null, targetsSend = null } = {}) {
  let kv = { chat: [], ...seed };
  let createCount = 0;
  const sends = [];
  const targetSends = [];
  const nodeRequests = [];
  const context = {
    console,
    crypto: webcrypto,
    JSON,
    Date,
    Promise,
    Error,
    String,
    Number,
    Array,
    Object,
    Math,
    setTimeout: fn => { fn(); return 0; },
    clearTimeout: () => {},
    fetch: async (_url, options = {}) => {
      if (options.method === 'PUT') {
        const body = JSON.parse(options.body);
        if (failBinding && Object.hasOwn(body, 'chatTaskId')) {
          return { ok: false, status: 500 };
        }
        kv = body;
      }
      return { ok: true, json: async () => structuredClone(kv) };
    },
    cindy: {
      onHostMessage: () => {},
      ping: async () => {},
      companions: { list: async () => ({ companions: [] }) },
      targets: {
        list: async () => ({ targets: [] }),
        send: async args => {
          targetSends.push(args);
          if (targetsSend) return targetsSend(args);
          return { accepted: true, delivery: 'queued', taskId: 'task-dispatch-1' };
        },
      },
      observe: { projectTasks: async () => ({ tasks: [] }) },
      node: {
        request: async req => {
          nodeRequests.push(req);
          if (nodeRequest) return nodeRequest(req);
          return { ok: false, message: 'no herdr' };
        },
      },
      host: {
        call: async (_server, tool, args) => {
          if (tool === 'schedule_list') {
            const rows = schedules.filter(x => String(x.name).includes(String(args?.query ?? '')));
            return { content: [{ type: 'text', text: JSON.stringify({ ok: true, schedules: rows }) }], isError: false };
          }
          throw new Error(`unexpected host call: ${tool}`);
        },
      },
      tasks: {
        create: async () => {
          createCount++;
          return { taskId: 'task-1', revision: 1, status: 'active' };
        },
        get: async () => ({ taskId: 'task-1', revision: 1, status: 'active' }),
        send: async args => {
          sends.push(args);
          return { runId: `run-${sends.length}` };
        },
        getRun: async () => ({ status: 'completed', outputMessageId: 'message-1' }),
        readMessages: async () => ({ items: [{ id: 'message-1', role: 'assistant', content: [{ type: 'text', text: 'ok' }] }] }),
      },
    },
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(source, context);
  return { chat: context.__chat, handle: context.__handle, sends, targetSends, nodeRequests, getCreateCount: () => createCount, getKv: () => kv };
}

test('commander first flow serializes concurrent first messages into one task', async () => {
  const app = boot();
  const [a, b] = await Promise.all([
    app.chat({ text: 'first' }),
    app.chat({ text: 'second' }),
  ]);
  assert.equal(app.getCreateCount(), 1);
  assert.equal(a.taskId, 'task-1');
  assert.equal(b.taskId, 'task-1');
  assert.equal(app.sends.length, 2);
  assert.match(app.sends[0].text, /你是看板指挥官/);
  assert.match(app.sends[0].text, /主人的本条指令：\n\nfirst/);
  assert.equal(app.sends[1].text, 'second');
});

test('commander first flow keeps task and run ids when binding persistence fails', async () => {
  const app = boot({ failBinding: true });
  const result = await app.chat({ text: 'first' });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, 'CHAT_BINDING_FAILED');
  assert.equal(result.outcome, 'unknown');
  assert.equal(result.taskId, 'task-1');
  assert.equal(result.runId, 'run-1');
});

test('board_policy persists the terminal-text opt-in', async () => {
  const app = boot();
  const set = await app.handle({ tool: 'board_policy', args: { op: 'set', includeTerminalText: true } });
  assert.equal(set.includeTerminalText, true);
  const got = await app.handle({ tool: 'board_policy', args: { op: 'get' } });
  assert.equal(got.includeTerminalText, true);
});

test('schedule lookup finds the saved automation name', async () => {
  const app = boot({
    kv: { patrolAutomationName: 'Night Patrol' },
    schedules: [
      { id: 'sch-1', name: '看板巡检', cronExpr: '0 9 * * *', prompt: '调用 board_state 巡检' },
      { id: 'sch-2', name: 'Night Patrol', cronExpr: '0 3 * * *', prompt: 'call board_state to patrol' },
    ],
  });
  const r = await app.handle({ tool: 'board_schedule_get', args: {} });
  assert.equal(r.ok, true);
  assert.equal(r.found, true);
  assert.equal(r.id, 'sch-2');
});

test('board_dispatch accepts and reuses requestKey after DISPATCH_OUTCOME_UNKNOWN', async () => {
  const manifest = JSON.parse(readFileSync(join(dir, 'ghost.json'), 'utf8'));
  const tool = manifest.tools.find(t => t.name === 'board_dispatch');
  assert.equal(tool.parameters.properties.requestKey?.type, 'string');

  let failFirst = true;
  const app = boot({
    targetsSend: async () => {
      if (failFirst) {
        failFirst = false;
        throw new Error('receipt lost');
      }
      return { accepted: true, delivery: 'queued', taskId: 'task-9' };
    },
  });

  const first = await app.handle({
    tool: 'board_dispatch',
    args: { targetKind: 'cindy', target: 'bot-1', text: 'check PR' },
  });
  assert.equal(first.ok, false);
  assert.equal(first.errorCode, 'DISPATCH_OUTCOME_UNKNOWN');
  assert.equal(first.outcome, 'unknown');
  assert.ok(first.requestKey);

  const retry = await app.handle({
    tool: 'board_dispatch',
    args: { targetKind: 'cindy', target: 'bot-1', text: 'check PR', requestKey: first.requestKey },
  });
  assert.equal(retry.ok, true);
  assert.equal(retry.requestKey, first.requestKey);
  assert.equal(app.targetSends.length, 2);
  assert.equal(app.targetSends[0].requestKey, first.requestKey);
  assert.equal(app.targetSends[1].requestKey, first.requestKey);

  const blank = await app.handle({
    tool: 'board_dispatch',
    args: { targetKind: 'cindy', target: 'bot-1', text: 'check PR', requestKey: '   ' },
  });
  assert.equal(blank.ok, false);
  assert.equal(blank.errorCode, 'INVALID_PARAMS');
  assert.equal(app.targetSends.length, 2);

  const herdrKey = await app.handle({
    tool: 'board_dispatch',
    args: { targetKind: 'herdr', target: '%1', text: 'hi', requestKey: 'k-1' },
  });
  assert.equal(herdrKey.ok, false);
  assert.equal(herdrKey.errorCode, 'INVALID_PARAMS');
  assert.equal(app.nodeRequests.length, 0);
});

test('herdrFailure reports pre-connect timeout as not sent and post-write timeout as unknown', async () => {
  const app = boot({
    nodeRequest: async req => {
      if (req.params?.text === 'before-connect') return { ok: false, message: 'timeout' };
      return { ok: false, message: `outcome_unknown: ${req.method}` };
    },
  });

  const notSentAction = await app.handle({
    tool: 'board_pane_action',
    args: { paneId: '%1', action: 'send', text: 'before-connect' },
  });
  assert.equal(notSentAction.ok, false);
  assert.equal(notSentAction.errorCode, 'HERDR_ERROR');
  assert.equal(notSentAction.outcome, 'not_executed');
  assert.match(notSentAction.message, /未发出|重试/);
  assert.doesNotMatch(notSentAction.message, /已写入/);

  const notSentDispatch = await app.handle({
    tool: 'board_dispatch',
    args: { targetKind: 'herdr', target: '%1', text: 'before-connect' },
  });
  assert.equal(notSentDispatch.ok, false);
  assert.equal(notSentDispatch.errorCode, 'HERDR_ERROR');
  assert.equal(notSentDispatch.outcome, 'not_executed');

  const unknownAction = await app.handle({
    tool: 'board_pane_action',
    args: { paneId: '%1', action: 'send', text: 'after-connect' },
  });
  assert.equal(unknownAction.ok, false);
  assert.equal(unknownAction.errorCode, 'HERDR_OUTCOME_UNKNOWN');
  assert.equal(unknownAction.outcome, 'unknown');
  assert.match(unknownAction.message, /已写入/);
});

test('worker distinguishes pre-connect timeout from post-write outcome_unknown', async () => {
  const { EventEmitter } = await import('node:events');
  const workerSource = readFileSync(join(dir, 'node', 'worker.cjs'), 'utf8');

  async function runWorkerRequest(connectsBeforeTimeout) {
    const stdin = new PassThrough();
    const replies = [];
    let timerFn = null;
    const context = {
      Buffer,
      Error,
      JSON,
      Promise,
      Set,
      String,
      Array,
      Object,
      setTimeout: fn => { timerFn = fn; return 1; },
      clearTimeout: () => { timerFn = null; },
      process: {
        env: { HERDR_SOCKET_PATH: '/tmp/nonexistent-test.sock' },
        stdin,
        stdout: { write: chunk => replies.push(JSON.parse(String(chunk).trim())) },
      },
      require: id => {
        if (id === 'node:path') return { join: (...p) => p.join('/') };
        if (id === 'node:os') return { homedir: () => '/tmp' };
        if (id === 'node:readline') {
          return {
            createInterface: ({ input }) => {
              const rl = new EventEmitter();
              input.on('data', d => rl.emit('line', String(d).trim()));
              return rl;
            },
          };
        }
        if (id === 'node:net') {
          return {
            createConnection: () => {
              const sock = new EventEmitter();
              sock.setEncoding = () => {};
              sock.write = () => true;
              sock.destroy = () => {};
              if (connectsBeforeTimeout) queueMicrotask(() => sock.emit('connect'));
              return sock;
            },
          };
        }
        throw new Error(`unexpected require: ${id}`);
      },
    };
    vm.createContext(context);
    vm.runInContext(workerSource, context);
    stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'herdr/send', params: { paneId: '%1', text: 'hi' } }) + '\n');
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(typeof timerFn, 'function');
    timerFn();
    await new Promise(resolve => setTimeout(resolve, 0));
    return replies[0];
  }

  const preConnect = await runWorkerRequest(false);
  assert.equal(preConnect.error.message, 'timeout');

  const postWrite = await runWorkerRequest(true);
  assert.equal(postWrite.error.message, 'outcome_unknown: pane.send_text');
});
