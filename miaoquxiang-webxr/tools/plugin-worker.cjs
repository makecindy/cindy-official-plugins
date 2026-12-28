'use strict';

const readline = require('node:readline');
const crypto = require('node:crypto');
const { LocalTools } = require('./local-tools.cjs');
const path = require('node:path');
const { projectDir, safeEntry } = require('./project.cjs');
const { StudioHost } = require('./studio.cjs');
const cards = require('./preview-cards.cjs');
const { openInLauncher } = require('./launcher.cjs');
const { verifyProject } = require('./verify.cjs');

const tools = new LocalTools();
const studio = new StudioHost(tools);
// A Cindy stdio response must fit on a single line of at most 1 MiB.
const screenshotParts = new Map();
const partSize = 512 * 1024;

function prepareScreenshot({ base64, ...metadata }) {
  const id = crypto.randomUUID();
  const expiry = setTimeout(() => screenshotParts.delete(id), 180000);
  expiry.unref();
  screenshotParts.set(id, { base64, expiry });
  return { ...metadata, id, length: base64.length };
}
const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let queue = Promise.resolve();

async function call(method, params) {
  // Check every existing component, including parents of a new project.
  if (params.workdir) {
    const root = projectDir(params.workdir);
    for (const target of [params.dir, params.outDir]) {
      if (!target) continue;
      const relative = path.relative(params.workdir, target).split(path.sep).join('/');
      if (relative) safeEntry(root, relative);
    }
  }
  if (method === 'card/remember') return { ok: true, result: cards.remember(params) };
  if (method === 'card/forget') return { ok: true, result: cards.forget(params) };
  if (method === 'card/stopped') return { ok: true, result: cards.setStopped(params, true) };
  if (method === 'card/reopened') {
    const card = cards.resolveCard(params);
    // A stop or a replacement Studio can intervene while Cindy opens the tab.
    const session = studio.sessions.get(card.dir);
    if (!card.stopped || !session?.server.listening || session.origin !== new URL(params.studioUrl).origin) {
      return { ok: false, code: 'CARD_ACTION_STALE', message: '预览状态已变化，请使用作品卡上当前显示的按钮。' };
    }
    const [updated] = cards.setStopped(card, false);
    return { ok: true, result: updated };
  }
  if (method === 'card/action') {
    const card = cards.resolveCard(params);
    const { sessionId, workdir, dir } = card;
    const allowed = card.stopped ? ['reopen_studio'] : ['open_studio', 'open_sim', 'stop_server'];
    if (!allowed.includes(params.actionId)) {
      return { ok: false, code: 'CARD_ACTION_STALE', message: '预览状态已变化，请使用作品卡上当前显示的按钮。' };
    }
    if (params.actionId === 'stop_server') {
      const stopped = await call('studio/stop', { dir, workdir, previewOnly: true });
      if (!stopped.ok) return stopped;
      const [updated] = cards.setStopped(card, true);
      return { ok: true, result: { card: updated } };
    }
    const mode = params.actionId === 'open_sim' ? 'sim-xr' : 'desktop';
    const opened = await studio.open({ sessionId, workdir, dir, mode, reuseBuild: true });
    if (!opened.ok) return opened;
    // Preparing a local URL does not mean Cindy accepted the preview.
    return opened;
  }
  if (method === 'verify/screenshot') {
    const { id, offset } = params;
    const shot = screenshotParts.get(id);
    if (!shot || !Number.isSafeInteger(offset) || offset < 0 || offset >= shot.base64.length) {
      return { ok: false, code: 'SCREENSHOT_UNAVAILABLE', message: '截图已过期或读取位置无效。' };
    }
    const part = shot.base64.slice(offset, offset + partSize);
    if (offset + part.length === shot.base64.length) {
      clearTimeout(shot.expiry);
      screenshotParts.delete(id);
    }
    return { ok: true, result: part };
  }
  if (method === 'studio/open') {
    return studio.open(params || {});
  }
  if (method === 'studio/stop') {
    const stoppedStudio = await studio.stop(params || {});
    if (params?.all) {
      const stoppedAll = await tools.call('preview/stop-all', {});
      return stoppedAll.ok
        ? { ok: true, result: { ...stoppedStudio.result, ...stoppedAll.result } }
        : stoppedAll;
    }
    if (params?.dir) {
      const stopped = await tools.call('preview/stop', { dir: params.dir });
      if (!stopped.ok && stopped.code !== 'PREVIEW_NOT_RUNNING') return stopped;
      const share = tools.lan.current;
      if (!params.previewOnly && share && share.dir === projectDir(params.dir)) {
        const lan = await tools.call('lan/stop', { dir: params.dir, shareId: share.shareId });
        if (!lan.ok) return lan;
      }
    }
    return stoppedStudio;
  }
  if (method === 'project/verify') {
    try {
      const result = await verifyProject({
        dir: params.dir,
        quick: Boolean(params.quick),
        tools,
      });
      return { ok: true, method, result: { ...result, screenshots: result.screenshots.map(prepareScreenshot) } };
    } catch (error) {
      return {
        ok: false,
        method,
        code: error.code || 'VERIFY_FAILED',
        message: error.message,
        details: error.details,
      };
    }
  }
  if (method === 'launcher/open') {
    if (process.platform !== 'win32') {
      return { ok: false, code: 'LAUNCHER_UNSUPPORTED', message: '本机眼镜试玩需要 Windows 版妙趣象 XR 浏览器。' };
    }
    try {
      const built = await tools.call('project/build', { dir: params.dir });
      if (!built.ok) return built;
      const preview = await tools.call('preview/start', { dir: params.dir });
      if (!preview.ok) return preview;
      const opened = await openInLauncher({
        url: preview.result.url,
        buildId: preview.result.buildId,
        requestId: crypto.randomUUID(),
      });
      return { ok: true, result: { ...preview.result, launcher: opened } };
    } catch (error) {
      return { ok: false, code: error.code || 'LAUNCHER_FAILED', message: error.message, details: error.details };
    }
  }
  return tools.call(method, params);
}

function reply(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

input.on('line', line => {
  queue = queue.then(async () => {
    let request;
    try {
      request = JSON.parse(line);
    } catch {
      reply({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON 无效' } });
      return;
    }
    if (!request || request.jsonrpc !== '2.0' || typeof request.method !== 'string') {
      reply({ jsonrpc: '2.0', id: request?.id ?? null, error: { code: -32600, message: '请求格式无效' } });
      return;
    }
    let result;
    try {
      result = await call(request.method, request.params || {});
    } catch (error) {
      result = { ok: false, method: request.method, code: error.code || 'TOOL_FAILED', message: error.message, details: error.details };
    }
    if (request.id !== undefined) reply({ jsonrpc: '2.0', id: request.id, result });
  }).catch(error => {
    process.stderr.write('WEBXR_WORKER_FAILED ' + (error?.stack || error) + '\n');
    process.exitCode = 1;
  });
});

input.on('close', () => queue.then(async () => {
  await studio.close();
  await tools.close();
}).catch(error => {
  process.stderr.write((error?.stack || error) + '\n');
  process.exitCode = 1;
}));

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => input.close());
}
