const { spawn } = require('node:child_process');
const { grokCommand } = require('./command.cjs');

const command = grokCommand();
if (!command) {
  console.error('Grok CLI was not found. Install it and make sure grok is on PATH.');
  process.exit(1);
}

const remote = process.argv.includes('--cindy-remote-workspace');
const guest = process.argv.includes('--cindy-guest-workspace');
if (remote || guest) {
  console.error('This version supports local workspaces only.');
  process.exit(1);
}
const child = spawn(command, ['agent', 'stdio'], {
  stdio: ['pipe', 'pipe', 'inherit'],
  env: process.env,
});
process.stdin.pipe(child.stdin);
child.stdout.pipe(process.stdout);
child.stdin.on('error', (error) => {
  if (error.code !== 'EPIPE') console.error(error.message);
});
child.once('close', (code) => {
  process.stdin.unpipe(child.stdin);
  process.stdin.pause();
  process.exitCode = code ?? 1;
});
child.on('error', (error) => {
  console.error(String(error && error.message || error));
  process.exit(1);
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => child.kill(signal));
}
