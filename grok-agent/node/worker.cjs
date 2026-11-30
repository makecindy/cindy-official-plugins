const { spawn } = require('node:child_process');
const { tmpdir } = require('node:os');
const readline = require('node:readline');
const { grokCommand } = require('./command.cjs');

function unavailable(reason, message) {
  return { id: 'grok', available: false, reason, message };
}

function probe() {
  const command = grokCommand();
  if (!command) return unavailable('not-installed', 'Install Grok CLI on this computer.');
  return new Promise((resolve) => {
    const child = spawn(command, ['agent', 'stdio'], { cwd: tmpdir(), stdio: ['pipe', 'pipe', 'ignore'] });
    const lines = readline.createInterface({ input: child.stdout });
    const failed = unavailable('probe-failed', 'Check Grok CLI and sign in with grok login.');
    const timer = setTimeout(() => finish(failed), 10000);
    let done = false;
    function finish(result) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      lines.close();
      child.stdin.end();
      child.kill('SIGKILL');
      resolve(result);
    }
    function request(id, method, params) {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    }
    child.once('error', () => finish(failed));
    child.once('close', () => finish(failed));
    child.stdin.on('error', () => finish(failed));
    lines.on('line', (line) => {
      let reply;
      try { reply = JSON.parse(line); } catch { return; }
      if (reply?.id === 1) {
        if (reply.result?.protocolVersion !== 1) return finish(failed);
        request(2, 'session/new', { cwd: tmpdir(), mcpServers: [] });
      }
      if (reply?.id !== 2) return;
      const session = reply.result;
      const config = Array.isArray(session?.configOptions) ? session.configOptions : [];
      const options = config.find(option => option?.category === 'model')?.options;
      const models = Array.isArray(options) ? options.flatMap(option =>
        typeof option?.value === 'string' && option.value && typeof option.name === 'string'
          ? [{ id: option.value, name: option.name }] : []) : [];
      if (!session?.sessionId || !models.length) return finish(failed);
      finish({ id: 'grok', available: true, remoteWorkspace: false, guestWorkspace: false, models });
    });
    request(1, 'initialize', { protocolVersion: 1, clientCapabilities: {} });
  });
}

let pending;
let expires = 0;
function status() {
  if (!pending || Date.now() >= expires) {
    expires = Infinity;
    pending = Promise.resolve().then(probe).finally(() => { expires = Date.now() + 15000; });
  }
  return pending;
}

readline.createInterface({ input: process.stdin }).on('line', async line => {
  let request;
  try { request = JSON.parse(line); } catch { return; }
  if (request?.jsonrpc !== '2.0' || request.id === undefined) return;
  const reply = { jsonrpc: '2.0', id: request.id };
  if (request.method === 'usage') reply.result = null;
  else if (request.method === 'harness/status') reply.result = await status();
  else reply.error = { code: -32601, message: 'Method not found' };
  process.stdout.write(JSON.stringify(reply) + '\n');
});
