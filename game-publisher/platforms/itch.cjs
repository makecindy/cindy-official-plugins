'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { MB, limit, issue, awayFromPlay } = require('../worker/checks.cjs');
const { resolveTool, run } = require('../worker/tools.cjs');

// butler --json streams JSON lines, interleaving log and progress events.
function result(r) {
  if (r.code !== 0 || r.timedOut || r.spawnError) return null;
  for (const line of r.stdout.trim().split(/\r?\n/).reverse()) {
    try {
      const event = JSON.parse(line);
      if (event.type === 'result') return event.value;
    } catch { /* A launcher may add a banner. */ }
  }
  return null;
}

// Only inspect file metadata. butler owns the token and validates it when
// listing channels. Never run interactive authentication on a status read.
function identity() {
  if (process.env.BUTLER_API_KEY) return 'environment';
  const home = process.env.HOME || process.env.USERPROFILE || os.homedir();
  const file = process.env.XDG_CONFIG_PATH || path.join(home,
    process.platform === 'darwin' ? 'Library/Application Support' : '.config', 'itch', 'butler_creds');
  try {
    const st = fs.statSync(file);
    if (st.isFile() && st.size) return [st.dev, st.ino, st.mtimeMs, st.size].join('/');
  } catch { /* No saved identity. */ }
  return null;
}

function transform(input) {
  const files = new Map(input), notes = [];
  for (const [rel, bytes] of files) {
    if (!/\.(m?js|html?)$/i.test(rel)) continue;
    const code = bytes.toString('utf8');
    // Only the recognizable TapTap host gate. Leave unrelated iframe checks alone.
    if (!code.includes('__h') || !code.includes('__g') || !/\brunning\s*:\s*!\s*embedded\b/.test(code)) continue;
    const output = code.replace(/^([ \t]*)const\s+embedded\s*=\s*(?:window\.)?parent\s*!==\s*window\s*;/m, '$1const embedded=false;');
    if (output !== code) {
      files.set(rel, Buffer.from(output));
      notes.push(rel + ' 已在 itch.io 副本中切换到独立启动，嵌入网页时无需等待 TapTap 消息。');
    }
  }
  return { files, notes };
}

module.exports = {
  id: 'itch', name: 'itch.io', offline: false, stateFiles: [], toolOptional: true,
  toolName: 'itch.io 官方工具 butler', consoleUrl: 'https://itch.io/dashboard',
  packageKind: 'zip', exportPrefix: 'itch.io', exportSummary: '已导出 HTML5 ZIP 到本机，尚未上传。',
  fields: () => [], steps: () => [{ id: 'itchPush', local:true, label: '上传到 itch.io', stageLabel: '上传' }],
  find: () => resolveTool('butler', [path.join(os.homedir(), '.local/share/itch-butler')]),
  async status() {
    const saved = Boolean(identity());
    return { loggedIn: saved, account: saved ? '本机已有授权，上传前核验' : null };
  },
  adaptationGuide: [
    '用根目录 index.html 和区分大小写的相对路径，确保在跨域 iframe 内独立启动。',
    '首个手势后再播放音频，处理存储受限、全屏、触控和键盘，不能依赖 TapTap 启动消息。',
    '解压后最多 1000 个文件，总计 500 MB，单文件 200 MB，路径最多 240 个字符。',
  ],
  transform, result, identity,
  checks(files) {
    const out = [...limit(files, { maxBytes: 500 * MB, maxFiles: 1000 })];
    const inspect = new Map([...files].filter(([,data])=>!data.includes('const embedded=false;') || !data.includes('running:!embedded')));
    for (const i of awayFromPlay(files)) {
      if (i.id !== 'play-host') out.push(i);
      else if (awayFromPlay(inspect).some(x=>x.id==='play-host')) out.push(issue('warn',i.id,'检查内嵌启动','请在普通 iframe 验证游戏无需等待 TapTap 的启动信号。'));
    }
    for (const [rel, bytes] of files) {
      if ([...rel].length > 240 || rel.includes('\uFFFD')) out.push(issue('error','itch-path','路径过长或编码异常','请使用 UTF-8 编码，路径最长 240 个字符。',rel));
      if (bytes.length > 200 * MB) out.push(issue('error','itch-size','单个文件超过 200 MB','请拆分资源后再上传。',rel));
      if (/(^|\/)(?:butler_creds|\.env(?:\..*)?|[^/]+\.(?:pem|key|p12|pfx))$/i.test(rel)) out.push(issue('error','itch-private','疑似私密文件','请移出游戏目录再打包。',rel));
    }
    return out;
  },
  async verify({ tool, pkg }) {
    if (!tool) return { issues: [], direct: false, verification: 'local' };
    const v = result(await run(tool, ['--json','push',pkg.path,'local-preview/game:html5','--dry-run'], {timeoutMs:60000}));
    if (v?.dryRun === true && v.channel === 'html5') return { issues: [], direct: true, verification: 'butler-dry-run' };
    return { direct: false, verification: 'local', issues:[issue('warn','itch-butler','butler 预检未通过','请更新官方 butler 后重试。仍可导出本地 ZIP。')] };
  },
};
