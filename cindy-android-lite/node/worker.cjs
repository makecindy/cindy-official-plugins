'use strict';

const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { createWasmAndroid } = require('./index.cjs');
const { openBrowser } = require('./open-browser.cjs');
const { MODELS, RUNTIME } = require('./release.cjs');

const parent = process.platform === 'darwin' ? path.join(os.homedir(), 'Library/Application Support')
  : process.platform === 'win32' ? process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData/Local')
    : process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local/share');
const android = createWasmAndroid({ openBrowser, root: path.join(parent, 'CindyAndroidLite') });
const routes = {
  device: { create: 'create_device', boot: 'boot', shutdown: 'shutdown', rename: 'rename_device',
    delete: 'delete_device', resources: 'resource_usage', restart: 'heal' },
  viewer: { open: 'open_viewer' },
  app: { install: 'app_install', launch: 'launch_app', info: 'app_info', terminate: 'app_terminate',
    uninstall: 'app_uninstall', open_url: 'open_url' },
};
const direct = new Set(['environment', 'devices', 'screenshot', 'describe_ui', 'tap', 'swipe', 'press',
  'type_text', 'logs', 'wait_for', 'import_media', 'wasm_android_plan', 'wasm_android_install',
  'wasm_android_status', 'wasm_android_clear_cache']);

async function request(method, params = {}) {
  if (direct.has(method)) return android.dispatch(method, params);
  const group = Object.hasOwn(routes, method) && routes[method];
  if (!group || !Object.hasOwn(group, params.action)) {
    throw Object.assign(new Error('Unknown Lightweight Android action.'), { code: 'INVALID_ARGUMENT', execution: 'not_executed' });
  }
  const operation = group[params.action];
  if (operation === 'create_device') {
    return android.dispatch(operation, { name: params.name, runtime: RUNTIME.identifier, deviceType: MODELS[0].identifier });
  }
  return android.dispatch(operation, params);
}

const input = readline.createInterface({ input: process.stdin });
function reply(message) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
}
input.on('line', async line => {
  let rpc;
  try { rpc = JSON.parse(line); }
  catch { return reply({ id: null, error: { code: -32700, message: 'Invalid JSON' } }); }
  if (!rpc || typeof rpc.method !== 'string') return reply({ id: rpc?.id ?? null, error: { code: -32600, message: 'Invalid request' } });
  try {
    reply({ id: rpc.id, result: { ok: true, ...await request(rpc.method, rpc.params) } });
  } catch (error) {
    reply({ id: rpc.id, result: { ok: false, errorCode: error.code || 'FAILED',
      message: error.message, execution: error.execution || 'unknown' } });
  }
});
input.once('close', async () => {
  await android.shutdownAll();
  process.exit(0);
});
