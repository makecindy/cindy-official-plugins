const net = require('node:net');
const path = require('node:path');
const crypto = require('node:crypto');

const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const idPattern = new RegExp('^' + uuid + '$');
const urlPattern = new RegExp('^http://127\\.0\\.0\\.1:([1-9][0-9]{0,4})/(' + uuid + ')/[0-9a-f]{32}/index\\.html$');

function pipeName(localData = process.env.LOCALAPPDATA) {
  if (!localData || !path.isAbsolute(localData)) throw new Error('Windows 本机用户目录不可用。');
  const scope = path.resolve(localData).replaceAll('\\', '/').toLowerCase();
  const suffix = crypto.createHash('sha256').update(scope).digest('hex').slice(0, 16);
  return '\\\\.\\pipe\\Miaoquxiang.WebXrPreview.v1.' + suffix;
}

function validRequest(input) {
  const match = typeof input?.url === 'string' && urlPattern.exec(input.url);
  return !!match && match[0] === input.url && typeof input.requestId === 'string' && input.requestId.length === 36 && idPattern.test(input.requestId) &&
    match[2] === input.buildId && Number(match[1]) >= 1024 && Number(match[1]) <= 65535;
}

function openInLauncher(input, options = {}) {
  if (!validRequest(input)) return Promise.reject(Object.assign(new Error('本机作品试玩地址无效。'), { code: 'INVALID_PREVIEW' }));
  return new Promise((resolve, reject) => {
    let received = Buffer.alloc(0);
    let sent = false;
    let settled = false;
    const socket = net.createConnection(options.pipe || pipeName());
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (error) reject(error); else resolve(result);
    };
    const unknown = detail => Object.assign(new Error('妙趣象 XR 浏览器的打开结果尚未确认。请查看浏览器和眼镜。再次点击会发起新的试玩请求。'), {
      code: 'LAUNCHER_RESULT_UNKNOWN', details: { requestId: input.requestId, buildId: input.buildId, detail },
    });
    const timer = setTimeout(() => finish(unknown('response timeout')), options.timeoutMs || 90000);
    socket.on('connect', () => {
      sent = true;
      socket.write(JSON.stringify({ kind: 'webxr-local-preview', version: 1, ...input }) + '\n');
    });
    socket.on('data', chunk => {
      received = Buffer.concat([received, chunk]);
      if (received.length > 8192) return finish(unknown('oversized response'));
      const end = received.indexOf(10);
      if (end < 0) return;
      let result;
      try { result = JSON.parse(received.subarray(0, end).toString('utf8')); }
      catch { return finish(unknown('invalid JSON response')); }
      if (result.version !== 1 || result.requestId !== input.requestId || typeof result.ok !== 'boolean' ||
          (result.ok && (result.buildId !== input.buildId || result.code !== 'NAVIGATION_REQUESTED')) ||
          typeof result.message !== 'string') return finish(unknown('mismatched response'));
      if (!result.ok) return finish(Object.assign(new Error(result.message), { code: result.code || 'LAUNCHER_REJECTED', details: { requestId: input.requestId } }));
      finish(null, result);
    });
    socket.on('error', error => finish(sent ? unknown(error.code) : Object.assign(new Error('请先打开 Windows 版妙趣象并确认 XR 浏览器可用，再点击「眼镜试玩」。'), {
      code: 'LAUNCHER_UNAVAILABLE', details: { systemCode: error.code },
    })));
    socket.on('close', () => { if (!settled) finish(unknown('connection closed before response')); });
  });
}

module.exports = { openInLauncher, pipeName, validRequest };
