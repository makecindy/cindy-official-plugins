import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createContext, Script } from 'node:vm';

const notionSource = readFileSync(
  new URL('../cindy-notion/main.js', import.meta.url),
  'utf8',
);

function createNotionRuntime({ respond, writeOk = true } = {}) {
  let handler = null;
  let lastResult = null;
  const workdirWrites = [];
  const cindy = {
    onHostMessage(fn) { handler = fn; },
    async fetch(req) {
      return respond(req);
    },
    async send(msg) {
      if (msg.type === 'tool-result') lastResult = msg;
      if (msg.type === 'fs-request' && msg.root === 'workdir' && msg.op === 'write') {
        workdirWrites.push(msg);
        return writeOk
          ? { ok: true, path: msg.path, bytes: Buffer.byteLength(msg.content) }
          : { ok: false, message: 'denied' };
      }
      return { ok: true };
    },
  };
  new Script(notionSource, { filename: 'cindy-notion/main.js' }).runInContext(
    createContext({
      cindy,
      BroadcastChannel: class { postMessage() {} },
      setTimeout,
      clearTimeout,
      URL,
      URLSearchParams,
      encodeURIComponent,
    }),
  );
  return {
    workdirWrites,
    async call(tool, args, callId) {
      lastResult = null;
      await handler({ type: 'tool-call', callId, tool, args });
      return lastResult;
    },
  };
}

test('cindy-notion truncates oversized search responses without writing to workdir unless out_file is explicit', async () => {
  const bigTitle = 'n'.repeat(65000);
  const rt = createNotionRuntime({
    respond: async () => ({
      ok: true,
      status: 200,
      headers: {},
      body: JSON.stringify({
        object: 'list',
        results: [{ object: 'page', id: 'p1', properties: { title: [{ plain_text: bigTitle }] } }],
        has_more: false,
        next_cursor: null,
      }),
    }),
  });

  // 1) Oversized response without out_file must never write to workdir.
  const r1 = await rt.call('notion_search', { query: 'big' }, 'call-notion-1');
  assert.equal(r1.ok, true);
  assert.equal(r1.result.truncated, true);
  assert.ok(r1.result.total_chars > 60000);
  assert.equal(r1.result.preview.length, 60000);
  assert.match(r1.result.hint, /out_file/);
  assert.equal(rt.workdirWrites.length, 0);

  // 2) Whitespace-only out_file is treated as omitted and never writes to workdir.
  const r2 = await rt.call('notion_search', { query: 'big', out_file: '   ' }, 'call-notion-2');
  assert.equal(r2.ok, true);
  assert.equal(r2.result.truncated, true);
  assert.equal(rt.workdirWrites.length, 0);

  // 3) Explicit out_file writes full JSON to workdir.
  const r3 = await rt.call('notion_search', { query: 'big', out_file: 'tmp/notion-search.json' }, 'call-notion-3');
  assert.equal(r3.ok, true);
  assert.equal(r3.result.saved_to, 'tmp/notion-search.json');
  assert.equal(rt.workdirWrites.length, 1);
  assert.equal(rt.workdirWrites[0].path, 'tmp/notion-search.json');
});

test('cindy-notion falls back inline with note when explicit out_file write fails on a small response', async () => {
  const rt = createNotionRuntime({
    writeOk: false,
    respond: async () => ({
      ok: true,
      status: 200,
      headers: {},
      body: JSON.stringify({ object: 'list', results: [{ object: 'page', id: 'p1' }], has_more: false, next_cursor: null }),
    }),
  });

  const res = await rt.call('notion_search', { query: 'small', out_file: 'tmp/small.json' }, 'call-notion-4');
  assert.equal(res.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(res.result.data)), {
    object: 'list',
    results: [{ object: 'page', id: 'p1' }],
    has_more: false,
    next_cursor: null,
  });
  assert.match(res.result.note, /denied/);
});
