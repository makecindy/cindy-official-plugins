'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');
const net = require('node:net');
const { commandSpec, startExternal, stopCommand, deliver } = require('../../cindy-hooks/node/commands.cjs');

for (const platform of ['win32', 'darwin', 'linux']) {
  test(platform + ' launches an executable from the registration directory without interpreting its arguments', () => {
    const win = platform === 'win32';
    const cwd = win ? 'C:\\My Hooks' : '/My Hooks';
    const relative = win ? '.\\bin\\notify.exe' : './bin/notify';
    const args = ['空 格', '*', '>file', '$(echo x)', '%PATH%'];
    const spec = commandSpec(relative, args, cwd, platform);
    assert.equal(spec.file, win ? 'C:\\My Hooks\\bin\\notify.exe' : '/My Hooks/bin/notify');
    assert.deepEqual(spec.args, args);
    assert.equal(spec.options.cwd, cwd);
    assert.equal(spec.options.shell, false);
    assert.equal(spec.options.detached, !win);
    assert.equal(commandSpec('notify', [], cwd, platform).file, 'notify');
  });
}

test('Windows batch files require an explicit interpreter', () => {
  assert.throws(() => commandSpec('.\\hello.cmd', [], 'C:\\cfg', 'win32'), {hookCode:'INTERPRETER_REQUIRED'});
});

test('POSIX timeout signals the command process group; Windows terminates its process tree', async () => {
  const child = {pid: 731, kill() { assert.fail('tree termination should succeed'); }};
  for (const platform of ['darwin', 'linux']) {
    const calls = [];
    await stopCommand(child, false, platform, (...args) => calls.push(args));
    assert.deepEqual(calls, [[-731, 'SIGKILL']]);
  }
  const oldRoot = process.env.SystemRoot;
  try {
    process.env.SystemRoot = 'D:\\Windows';
    const calls = [];
    await stopCommand(child, false, 'win32', undefined, (...args) => calls.push(args));
    assert.equal(calls[0][0], 'D:\\Windows\\System32\\taskkill.exe');
    assert.deepEqual(calls[0][1], ['/PID','731','/T','/F']);
  } finally {
    if (oldRoot === undefined) delete process.env.SystemRoot;
    else process.env.SystemRoot = oldRoot;
  }
});

test('real command reads UTF-8 JSON and literal arguments with the configured cwd', async t => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'hooks commands '));
  t.after(() => fs.rm(cwd, {recursive:true, force:true}));
  const args = ['中文 空格', 'a&b', '$HOME', '%APPDATA%', 'a"b', ''];
  const script = "const fs=require('fs');fs.writeFileSync('result.json',JSON.stringify([JSON.parse(fs.readFileSync(0,'utf8')),process.argv.slice(1)]))";
  const event = {message:'中文\n第二行'};
  await deliver(() => startExternal(process.execPath, ['-e', script, ...args], cwd), false,
    Buffer.from(JSON.stringify(event), 'utf8'), 4000);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(cwd,'result.json'),'utf8')), [event, args]);
  await assert.rejects(deliver(() => startExternal('./not-an-executable', [], cwd), false, Buffer.alloc(0), 1000),
    {hookCode:'COMMAND_UNAVAILABLE'});
});

test('a late builtin handle is closed without receiving input', async () => {
  let resolveSpawn;
  let killed = false;
  const child = new EventEmitter();
  child.kill = () => { killed = true; };
  const dispatch = deliver(() => new Promise(resolve => { resolveSpawn = resolve; }), true, Buffer.alloc(0), 15);
  await assert.rejects(dispatch, {hookCode:'HOOK_TIMEOUT'});
  resolveSpawn(child);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(killed, true);
});

test('timeout releases a port held by the receiver’s child process', async t => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'hooks timeout '));
  t.after(() => fs.rm(cwd, {recursive:true, force:true}));
  // Bound the fixture lifetime too, even if cleanup regresses.
  const grandchild = "const s=require('net').createServer();s.listen(0,'127.0.0.1',()=>require('fs').writeFileSync('port',String(s.address().port)));setTimeout(()=>s.close(),15000)";
  const script = "require('child_process').spawn(process.execPath,['-e'," + JSON.stringify(grandchild) +
    "],{stdio:'ignore',windowsHide:true})";
  const child = startExternal(process.execPath, ['-e', script], cwd);
  const deadline = Date.now() + 8000;
  let port;
  while (!port && Date.now() < deadline) {
    try { port = Number(await fs.readFile(path.join(cwd, 'port'), 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (!port) await sleep(25);
  }
  assert.ok(port);
  await assert.rejects(deliver(() => child, false, Buffer.alloc(0), 20), {hookCode:'HOOK_TIMEOUT'});
  const server = net.createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  await new Promise(resolve => server.close(resolve));
});
