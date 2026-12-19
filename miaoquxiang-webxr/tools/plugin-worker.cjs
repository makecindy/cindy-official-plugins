const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { LocalTools } = require('./local-tools.cjs');
const { openInLauncher } = require('./launcher.cjs');

const tools = new LocalTools();
const samples = new Map();
const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let queue = Promise.resolve();

async function call(method, params) {
  if (method === 'launcher/open') {
    if (process.platform !== 'win32') {
      return { ok: false, code: 'LAUNCHER_UNSUPPORTED', message: '本机眼镜试玩需要 Windows 版妙趣象 XR 浏览器。' };
    }
    try {
      const preview = await tools.call('preview/start', { dir: params.dir });
      if (!preview.ok) return preview;
      if (preview.result.url !== params.url || preview.result.buildId !== params.buildId)
        throw Object.assign(new Error('试玩版本已变化，请重新点击眼镜试玩。'), { code: 'PREVIEW_CHANGED' });
      return { ok: true, result: await openInLauncher({ url: params.url, buildId: params.buildId, requestId: params.requestId }) };
    } catch (error) {
      return { ok: false, code: error.code || 'LAUNCHER_FAILED', message: error.message, details: error.details };
    }
  }
  if (method !== 'sample/start') return tools.call(method, params);
  const template = params?.template;
  if (!['starter', 'ocean', 'solar'].includes(template)) return { ok: false, code: 'UNKNOWN_TEMPLATE', message: '请选择一个样板。' };
  if (!samples.has(template)) {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'miaoquxiang-webxr-sample-'));
    const dir = path.join(parent, template);
    const created = await tools.call('project/create', { dir, template });
    if (!created.ok) return created;
    samples.set(template, dir);
  }
  const dir = samples.get(template);
  const built = await tools.call('project/build', { dir });
  if (!built.ok) return built;
  return tools.call('preview/start', { dir });
}

function reply(message) { process.stdout.write(JSON.stringify(message) + '\n'); }
input.on('line', line => {
  queue = queue.then(async () => {
    let request;
    try { request = JSON.parse(line); }
    catch { reply({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON 无效' } }); return; }
    if (!request || request.jsonrpc !== '2.0' || typeof request.method !== 'string') {
      reply({ jsonrpc: '2.0', id: request?.id ?? null, error: { code: -32600, message: '请求格式无效' } });
      return;
    }
    const result = await call(request.method, request.params || {});
    if (request.id !== undefined) reply({ jsonrpc: '2.0', id: request.id, result });
  }).catch(error => {
    process.stderr.write('WEBXR_WORKER_FAILED ' + error.stack + '\n');
    process.exitCode = 1;
  });
});
input.on('close', () => queue.then(() => tools.close()).catch(error => {
  process.stderr.write(error.stack + '\n');
  process.exitCode = 1;
}));
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => input.close());
