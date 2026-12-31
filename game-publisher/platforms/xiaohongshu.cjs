'use strict';
const path = require('node:path');
const { MB, issue, awayFromPlay, platformAdaptationChecks, limit, sizeText } = require('../worker/checks.cjs');
const { WINDOWS, resolveTool, run, messageOf, accountName } = require('../worker/tools.cjs');

const DISABLED = /CAPABILITY_DISABLED|暂未开放|未开启\s*Agent\s*托管/i;
const WINDOWS_FCHMOD = /EPERM[\s\S]*fchmod|operation not permitted,\s*fchmod/i;
const CONSOLE = 'https://creator.xiaohongshu.com/';
const SCRIPT = /<!--[\s\S]*?-->|<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
const typeOf = (attrs) => (/\btype\s*=\s*["']?([^"'\s>]+)/i.exec(attrs)?.[1] || '').toLowerCase();
const classic = (type) => !type || /^(text|application)\/(x-)?(java|ecma)script$/.test(type);
const errorCodeOf = (result) => result.json?.error?.code || result.json?.code || '';
const isManagementDisabled = (result) => errorCodeOf(result) === 'CAPABILITY_DISABLED' || DISABLED.test(messageOf(result));
const isWindowsFchmodError = (result) => WINDOWS_FCHMOD.test(`${messageOf(result)}\n${result.stderr || ''}\n${result.stdout || ''}`);

function extractInline(files) {
  const out = new Map(files);
  let count = 0;
  for (const [rel, data] of files) {
    if (!/\.html?$/i.test(rel)) continue;
    const html = data.toString('utf8').replace(SCRIPT, (whole, attrs, code) => {
      if (attrs === undefined || /\bsrc\s*=/i.test(attrs) || !classic(typeOf(attrs)) || !code.trim()) return whole;
      let name;
      do {
        count += 1;
        name = `inline-${count}.js`;
      } while (out.has(rel.replace(/[^/]*$/, name)));
      out.set(rel.replace(/[^/]*$/, name), Buffer.from(code, 'utf8'));
      return `<script${attrs} src="./${name}"></script>`;
    });
    out.set(rel, Buffer.from(html, 'utf8'));
  }
  for (const rel of [...out.keys()]) if (/\.map$/i.test(rel)) out.delete(rel);
  return { files: out, notes: count ? [`已把 ${count} 段写在页面里的脚本拆成单独文件。`] : [] };
}

module.exports = {
  id: 'xiaohongshu',
  name: '小红书',
  offline: true,
  stateFiles: [],
  consoleUrl: CONSOLE,
  toolOptional: true,
  loginPattern: /AUTH_REQUIRED|AUTHENTICATION_REQUIRED|尚未登录|登录态已过期|未登录/,
  toolName: '小红书官方工具',

  find() {
    const extra = WINDOWS
      ? [process.env.APPDATA && path.join(process.env.APPDATA, 'npm'), process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'pnpm')].filter(Boolean)
      : [];
    return resolveTool('redminitool', extra);
  },

  async status(tool, { cwd } = {}) {
    const state = await run(tool, ['auth', 'status', '--json'], cwd ? { cwd } : {});
    if (isManagementDisabled(state)) {
      return {
        loggedIn: false,
        agentManagement: 'off',
        detail: '当前项目未开启小红书 Agent 托管，暂不能通过 CLI 直传（仍可导出合规 ZIP 到创作服务平台导入）。如需 CLI 直传，征得同意后在项目目录运行 redminitool agent-management on 开启。',
      };
    }
    if (isWindowsFchmodError(state)) {
      return {
        loggedIn: null,
        agentManagement: 'on',
        cliWindowsFchmod: true,
        detail: '检测到小红书官方 CLI 在 Windows 下的已知兼容问题（fchmod 权限调用不受支持），当前无法在原生 Windows 登录直传。无需修改本机目录权限，请直接使用导出的合规 ZIP 到创作服务平台手动导入，或在 macOS / WSL 下运行 redminitool。',
      };
    }
    const value = state.json?.data || state.json;
    if (value?.status === 'anonymous') {
      return {
        loggedIn: false,
        agentManagement: 'on',
        detail: '小红书 CLI 已开启托管但尚未登录。可运行 redminitool login 完成一次扫码登录后直传，或直接导出 ZIP 手动导入。',
      };
    }
    if (value?.status === 'unavailable') {
      return {
        loggedIn: null,
        agentManagement: 'on',
        detail: '无法读取小红书 CLI 登录态，请运行 redminitool auth storage --check 检查凭据存储。',
      };
    }
    if (state.code === 0 && value && (value.status === 'authenticated' || accountName(value))) {
      return { loggedIn: true, agentManagement: 'on', account: accountName(value) };
    }
    return { loggedIn: null, detail: messageOf(state) || undefined };
  },

  fields: () => [],

  adaptationGuide: [
    '不要因为 parent !== window 就等待 TapTap 的 __h 启动消息，打开后应直接可玩并响应触控/键盘。',
    '读取 window.xhs?.miniTool?.getWindowInfo() 的 safeArea、menuButtons 和 gestureArea，顶部避开胶囊与刘海，兼容半屏高度变化。',
    '禁止 <script type="module"> / importmap、行内事件 onclick="..."、<base> 与外部网址；ES Module 需打包为经典脚本，资源全部本地相对路径。',
    '最终 ZIP 建议 ≤ 2 MiB（硬上限 10 MiB），存储与权限调用做好降级。',
  ],
  checks(files) {
    const out = [...awayFromPlay(files), ...platformAdaptationChecks(files, 'xiaohongshu'), ...limit(files, { maxBytes: 30 * MB, maxFiles: 2000 })];
    const pages = [...files.keys()].filter((rel) => /(^|\/)index\.html$/i.test(rel));
    if (pages.length > 1) out.push(issue('error', 'multi-index', '有多个 index.html', `只能保留最外层的一个，另外还有 ${pages.filter((p) => p !== 'index.html').join('、')}。`));
    for (const [rel, data] of files) {
      if (/\.html?$/i.test(rel)) {
        const html = data.toString('utf8');
        const markup = html.replace(SCRIPT, (whole, attrs) => (attrs === undefined ? '' : `<script${attrs}></script>`));
        if (/<[a-z][^>]*\son[a-z]+\s*=/i.test(markup)) out.push(issue('error', 'handler', '页面里直接写了点击代码', '像 onclick="…" 这样的写法会被拦截，应放到脚本文件里。', rel));
        if (/<base\b/i.test(markup)) out.push(issue('error', 'base', '不能使用 base 标签', '需要删掉，并检查文件路径。', rel));
        if (/<script\b[^>]*\btype\s*=\s*["']?(module|importmap)/i.test(markup)) out.push(issue('error', 'module', '脚本格式不支持', '需要把模块脚本打包成普通脚本文件。', rel));
      }
      if (/\.m?js$/i.test(rel) && /\beval\s*\(|new\s+Function\s*\(/.test(data.toString('utf8'))) out.push(issue('warn', 'eval', '用了动态执行代码', '小红书可能会拦截 eval 或 new Function。', rel));
    }
    return out;
  },

  policy: (origin) => `default-src ${origin} data: blob:; script-src ${origin}; style-src ${origin} 'unsafe-inline'; connect-src ${origin} data: blob:`,
  transform: extractInline,
  packageKind: 'zip',
  packageChecks: (pkg) => (pkg.bytes > 10 * MB ? [issue('error', 'zip-size', '压缩包太大', `现在 ${sizeText(pkg.bytes)}，小红书上限 10 MiB。`)] : pkg.bytes > 2 * MB ? [issue('warn','zip-target','ZIP 超过建议的 2 MiB','仍在 10 MiB 硬上限内，建议压缩资源并在低端机检查首次打开。')] : []),

  async verify({ tool, pkg, cwd }) {
    if (!tool) {
      return {
        issues: [issue('warn', 'official-skipped', '未执行小红书官方预检', '本机未安装 redminitool，本次仅完成了本地离线与 CSP 检查。导出 ZIP 后在创作服务平台导入时会再检查。')],
        direct: false,
        verification: 'unconfirmed',
      };
    }
    const result = await run(tool, ['upload', '--file', pkg.path, '--type', 'pkg', '--dry-run', '--json'], { cwd, timeoutMs: 60_000 });
    const value = result.json?.data || result.json;
    if (result.code === 0 && (value?.dryRun === true || value?.dry_run === true)) return { issues: [], direct: true, verification: 'passed', agentManagement: 'on' };
    if (isManagementDisabled(result)) {
      return {
        issues: [issue('warn', 'official-skipped', '未执行小红书官方预检', '当前项目未开启小红书 Agent 托管，官方 dry-run 预检未执行；本次仅完成了本地检查，可直接导出 ZIP 或征得同意后开启托管。')],
        direct: false,
        verification: 'unconfirmed',
        agentManagement: 'off',
      };
    }
    if (isWindowsFchmodError(result)) return { issues: [issue('warn', 'official-skipped', '未执行小红书官方预检', '检测到 Windows 下 redminitool fchmod 兼容限制，官方 dry-run 预检未执行；本次仅完成了本地检查。')], direct: false, verification: 'unconfirmed', agentManagement: 'on', cliWindowsFchmod: true };
    const message = messageOf(result);
    if (this.loginPattern.test(`${errorCodeOf(result)} ${message}`)) {
      return {
        issues: [issue('warn', 'official-skipped', '未执行小红书官方预检', '小红书工具尚未登录，官方 dry-run 预检未执行；本次仅完成了本地检查，可直接导出 ZIP 或登录后复检。')],
        direct: false,
        verification: 'unconfirmed',
        agentManagement: 'on',
      };
    }
    return { issues: [issue('warn', 'official', '官方工具没有完成预检', message || '可以继续导出 ZIP，在小红书后台导入时会再检查。')], direct: false, verification: 'unconfirmed' };
  },

  steps: ({ build } = {}) => [
    { id: 'export', label: '导出 ZIP', done: '已导出', local: true },
    ...(build?.direct ? [{
      id: 'upload',
      label: '直接上传',
      done: '已上传',
      confirm: ({ account, title }) => ({
        body: [
          `作品：《${title}》`,
          `账号：${account}`,
          '',
          '仅上传安装包到小红书，后续需在后台填写资料并提交审核。',
        ].join('\n'),
        confirmText: '上传',
      }),
      command: ({ pkg, cwd }) => ({ args: ['upload', '--file', pkg.path, '--type', 'pkg', '--yes', '--json'], cwd, timeoutMs: 720_000 }),
      receipt: (json) => {
        const id = json?.fileId || json?.data?.fileId;
        return id ? { url: CONSOLE, fileId: id, summary: `已上传安装包（fileId: ${id}），请到小红书后台或继续使用官方工具完成预览和提交。` } : null;
      },
    }] : []),
  ],
  extractInline,
};
