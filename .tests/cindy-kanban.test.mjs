import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'cindy-kanban');
const source = readFileSync(join(dir, 'main.js'), 'utf8') + '\nglobalThis.__chat = chat;';

function boot({ failBinding = false } = {}) {
  let kv = { chat: [] };
  let createCount = 0;
  const sends = [];
  const context = {
    console,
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
      targets: { list: async () => ({ targets: [] }) },
      observe: { projectTasks: async () => ({ tasks: [] }) },
      node: { request: async () => ({ ok: false, message: 'no herdr' }) },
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
  return { chat: context.__chat, sends, getCreateCount: () => createCount, getKv: () => kv };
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
