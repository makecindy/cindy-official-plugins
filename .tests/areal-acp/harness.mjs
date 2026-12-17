import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';

export const plugin = path.resolve(import.meta.dirname, '../../areal-acp');

export function fixture(t, binary) {
  const root = fs.realpathSync(fs.mkdtempSync('/tmp/areal-test-'));
  const work = path.join(root, 'workspace');
  fs.mkdirSync(work);
  fs.writeFileSync(path.join(work, 'example.txt'), 'example data');
  const bin = path.join(root, 'bin');
  const lib = path.join(root, 'libexec/areal');
  fs.mkdirSync(bin);
  fs.mkdirSync(lib, { recursive: true });
  if (binary) fs.symlinkSync(binary, path.join(bin, 'areal'));
  else {
    for (const suffix of ['', '-fs', '-reaper']) {
      fs.writeFileSync(path.join(lib, 'areal-runtime' + suffix), '', { mode: 0o755 });
    }
    fs.writeFileSync(path.join(bin, 'areal'), '#!' + process.execPath + '\n' +
      fs.readFileSync(new URL('./stub.cjs', import.meta.url)), { mode: 0o755 });
  }
  const clients = new Set();
  t.after(async () => {
    for (const c of clients) c.child.stdin.end();
    await Promise.all([...clients].map(c => c.exit));
    fs.rmSync(root, { recursive: true, force: true });
  });
  function client(overrides = {}, owner = 'a', entry = 'areal-acp.js') {
    const base = path.join(root, 'owners', owner.repeat(20));
    const dir = path.join(base, 'cindy-brain/_ns/_root/areal-acp');
    if (!fs.existsSync(dir)) fs.cpSync(plugin, dir, { recursive: true });
    const env = {
      PATH: bin, HOME: root, CINDY_GHOST_ID: '_root__areal-acp',
      CINDY_HOST_MODEL_PROXY_URL: 'http://127.0.0.1:9876/v1', CINDY_HOST_MODEL_PROXY_TOKEN: 'test-only',
      CINDY_HOST_MODEL_PROTOCOL: 'openai-chat', CINDY_HOST_MODEL_ID: 'alpha', ...overrides,
    };
    const child = spawn(process.execPath, ['-e', 'require(process.argv[1])', path.join(dir, entry)],
      { cwd: root, env });
    const exit = once(child, 'close');
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk; });
    const events = [];
    const waiting = new Map();
    let seq = 0;
    const send = frame => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n');
    function rpc(method, params = {}) {
      const id = ++seq;
      return new Promise((resolve, reject) => {
        if (child.exitCode != null) return reject(new Error('Bridge stopped'));
        waiting.set(id, { resolve, reject });
        send({ id, method, params });
      });
    }
    const c = {
      child, exit, base, events, rpc, send, get stderr() { return stderr; },
      async open(id, cwd = work) {
        const hello = await rpc('initialize', { protocolVersion: 1, clientCapabilities: { elicitation: { form: {} } } });
        assert.ok(hello.agentCapabilities.sessionCapabilities.resume);
        const opened = await rpc(id ? 'session/resume' : 'session/new', { sessionId: id, cwd, mcpServers: [] });
        c.id = opened.sessionId;
        return opened;
      },
      prompt(text = 'hello') {
        return rpc('session/prompt', { sessionId: c.id, prompt: [{ type: 'text', text }] });
      },
      async close() {
        await rpc('session/close', { sessionId: c.id });
        assert.deepEqual(await exit, [0, null]);
        assert.equal(stderr, '');
      },
    };
    createInterface({ input: child.stdout }).on('line', line => {
      const frame = JSON.parse(line);
      events.push(frame);
      if (frame.method) return c.onEvent?.(frame);
      const pending = waiting.get(frame.id);
      assert.ok(pending);
      waiting.delete(frame.id);
      if (frame.error) pending.reject(Object.assign(new Error(frame.error.message), { code: frame.error.code }));
      else pending.resolve(frame.result);
    });
    clients.add(c);
    exit.then(() => {
      clients.delete(c);
      for (const call of waiting.values()) call.reject(new Error('Bridge exited ' + stderr));
    });
    return c;
  }
  return { root, work, bin, lib, client };
}
