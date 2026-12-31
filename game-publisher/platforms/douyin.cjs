'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { MB, awayFromPlay, platformAdaptationChecks, limit, issue, sizeText } = require('../worker/checks.cjs');
const { WINDOWS, resolveTool, run, messageOf, accountName } = require('../worker/tools.cjs');
const { createZip } = require('../worker/zip.cjs');

const CONSOLE = 'https://creator.douyin.com/doubridge';
const APPLY_URL = 'https://wj.toutiao.com/q/v2/7714997696545046591/tq44Q4V1/414b/#/';
const LOGIN = /还没登录|未登录|登录已失效|重新登录|请先登录|AUTH_REQUIRED|NOT_LOGGED_IN|login\s+--json/i;
const DENIED = /40380|尚未开通|未开通|邀请码|使用资格|access_granted.*false/i;
const SELF_UPDATED = /已自动更新|原命令还没有执行|自动更新：/;
const MAX_ZIP = 50_000_000;
const MAX_UNPACKED = 256 * MB;
const MAX_FILES = 10_000;

const link = (value) => (typeof value === 'string' && /^https:\/\//.test(value) ? value : null);
const statusCodeOf = (json) => String(json?.status_code ?? json?.code ?? json?.error?.code ?? '');
const isDenied = (res) => statusCodeOf(res.json) === '40380' || res.json?.access_granted === false || DENIED.test(`${messageOf(res)}\n${res.stdout || ''}\n${res.stderr || ''}`);
const isSelfUpdated = (res) => Boolean(
  res && res.code === 3 && (
    Array.isArray(res.json?.skills_updated)
    || res.json?.exit_code === 3
    || SELF_UPDATED.test(`${messageOf(res)}\n${res.stdout || ''}\n${res.stderr || ''}`)
  ),
);
const isUpdateStalled = (res) => Boolean(
  res && (res.timedOut || res.code === 3) && (
    isSelfUpdated(res)
    || SELF_UPDATED.test(`${res.stdout || ''}\n${res.stderr || ''}\n${messageOf(res)}`)
  ),
);

async function runDouyin(tool, args, opts = {}) {
  const first = await run(tool, args, { timeoutMs: 90_000, ...opts });
  if (isSelfUpdated(first)) {
    return run(tool, args, { timeoutMs: 90_000, ...opts });
  }
  return first;
}

function uploadArgs({ config, pkg, title, coverPath }) {
  const args = ['upload', pkg.path, '--json'];
  const cleanTitle = typeof title === 'string' ? title.trim().slice(0, 30) : '';
  const hasState = fs.existsSync(path.join(pkg.path, '.douyin-interact-bridge-cli', 'state.json'));
  if (config.workId) {
    args.push('--task', String(config.workId));
  } else if (hasState) {
    args.push('--new');
  }
  if (cleanTitle) args.push('--title', cleanTitle);
  if (coverPath && fs.existsSync(coverPath)) args.push('--cover', coverPath);
  return args;
}

function mapOfficialItem(item, fallbackLevel, fallbackTitle) {
  if (typeof item === 'string') return issue(fallbackLevel, 'official', fallbackTitle, item.slice(0, 300));
  const rawLevel = String(item.level || item.severity || '');
  const level = rawLevel ? (/^(warn|warning|info)$/i.test(rawLevel) ? 'warn' : 'error') : fallbackLevel;
  const rule = item.rule ? `[${item.rule}] ` : '';
  const loc = item.file ? `${item.file}${item.line ? `:${item.line}` : ''}` : item.path;
  const detailParts = [item.message || item.detail || item.reason || item.code || '', item.fix ? `建议：${item.fix}` : ''].filter(Boolean);
  return issue(level, 'official', `${rule}${item.title || fallbackTitle}`.slice(0, 80), detailParts.join(' ').slice(0, 300), loc);
}

function parseOfficialWarnings(result) {
  const raw = result.json?.warnings || result.json?.data?.warnings || [];
  return Array.isArray(raw) ? raw.slice(0, 30).map((item) => mapOfficialItem(item, 'warn', '抖音小站官方提醒')) : [];
}

function parseOfficialIssues(result) {
  const rawErrors = result.json?.errors || result.json?.issues || result.json?.data?.errors || result.json?.data?.issues || [];
  const warnings = parseOfficialWarnings(result);
  if (Array.isArray(rawErrors) && rawErrors.length) {
    return [...rawErrors.slice(0, 30).map((item) => mapOfficialItem(item, 'error', '抖音小站官方检查未通过')), ...warnings];
  }
  if (warnings.length && result.code === 0) return warnings;
  const msg = messageOf(result);
  return [issue('error', 'official', '抖音小站官方检查未通过', msg || '请按抖音小站规范检查工程目录后重试。'), ...warnings];
}

module.exports = {
  id: 'douyin',
  name: '抖音小站',
  offline: true,
  toolOptional: true,
  supportsWorkId: true,
  supportsExport: true,
  exportPrefix: 'Douyin',
  exportSummary: '已导出抖音小站压缩包到电脑，还没有上传。可前往抖音小站门户手动上传、预览并投稿。',
  consoleUrl: CONSOLE,
  applyUrl: APPLY_URL,
  stateFiles: ['.douyin-interact-bridge-cli/state.json'],
  loginPattern: LOGIN,
  loginExit: 4,
  toolName: '抖音小站官方工具 douyin-interact-bridge-cli',

  find() {
    const extra = WINDOWS
      ? [path.join(process.env.LOCALAPPDATA || os.homedir(), 'Programs', 'douyin-interact-bridge-cli')]
      : [path.join(os.homedir(), '.local', 'bin')];
    return resolveTool('douyin-interact-bridge-cli', extra);
  },

  runCli: runDouyin,
  isSelfUpdated,
  isUpdateStalled,

  async status(tool) {
    const res = await runDouyin(tool, ['auth', 'status', '--require-access', '--json'], { timeoutMs: 90_000 });
    const data = res.json?.data || res.json;
    if (data?.logged_in === true) {
      if (isDenied(res)) {
        return {
          loggedIn: false,
          accessGranted: false,
          blocked: {
            text: '当前抖音账号尚未开通抖音小站使用资格（40380），暂不能一键上传。可以先填申请问卷，或导出压缩包前往抖音小站门户手动上传。',
            url: APPLY_URL,
            label: '申请抖音小站资格',
          },
        };
      }
      return {
        loggedIn: true,
        accessGranted: true,
        account: accountName(data) || '已授权抖音账号',
      };
    }
    if (isDenied(res)) {
      return {
        loggedIn: false,
        accessGranted: false,
        blocked: {
          text: '当前抖音账号尚未开通抖音小站使用资格（40380），暂不能一键上传。可以先填申请问卷，或导出压缩包前往抖音小站门户手动上传。',
          url: APPLY_URL,
          label: '申请抖音小站资格',
        },
      };
    }
    if (isUpdateStalled(res) || res.code === 3) {
      return {
        loggedIn: null,
        needsUpgrade: true,
        detail: '抖音小站官方工具正在同步组件或版本过低（退出码 3），可直接在插件内点击「升级官方工具」后重试。',
      };
    }
    const msg = messageOf(res);
    if (res.code === 4 || data?.logged_in === false || LOGIN.test(msg)) {
      return {
        loggedIn: false,
        detail: '还没有登录抖音小站工具。登录后可一键上传并生成抖音 App 真机预览码；现在也可以先导出压缩包到门户手动上传。',
      };
    }
    return { loggedIn: null, detail: msg || '暂时查不到抖音小站登录状态。' };
  },

  fields: (config, title) => [
    { key: 'title', label: '作品名称', type: 'text', value: (config.title || title).slice(0, 30), max: 30 },
  ],

  adaptationGuide: [
    '不要因为 parent !== window 就等待 TapTap 的 __h 启动消息，打开后应直接可玩并响应触控。',
    '按竖屏 9:16（390×761 / 720×1560）设计，优先区分 Feed 推荐流与详情页双场景，通过 dy.onLifecycleChange() 响应 scene 切换；如在 Feed 自绘进入详情按钮，在根目录配置 openplay.json（"customDetailEntryButton": true）或调用 dy.setBtnVisibility(false)。',
    '调用 dy.watchSafeArea() 避让顶部栏、底部文案区与右侧 ≥ 44pt 赞藏评转/左滑进主页热区，并用 dy.deferFeedReady() 上报首屏就绪。',
    '尽量用 Canvas 自绘 HUD、按钮与弹窗，避免依赖 DOM 按钮/下拉框/弹窗；音效预先烘焙为 44.1 kHz MP3，避免依赖 Web Audio 实时振荡器/滤波器合成。',
    '严格离线无外链，避免文本输入框；不使用 .webp、.ogg 和 .woff2 资源（图片用 PNG/JPG、音频用 44.1 kHz MP3、字体用 TTF）；云存档使用 dy.loadArchive() / dy.saveArchive()（单份 ≤ 500 KB，先读档再保存）并降级 localStorage。',
    '最终 ZIP < 50 MB、解压 ≤ 256 MiB、文件数 ≤ 10,000，标题 1–30 字，另备 9:16 竖屏封面（JPG/PNG，≤ 10 MB）。',
  ],

  checks(files) {
    const out = [
      ...awayFromPlay(files),
      ...platformAdaptationChecks(files, 'douyin'),
      ...limit(files, { maxBytes: MAX_UNPACKED, maxFiles: MAX_FILES }),
    ];
    let hasWebp = null;
    let hasOgg = null;
    let hasWoff2 = null;
    let hasInputFile = null;
    let hasDomUiFile = null;
    let hasWebAudioSynthFile = null;
    for (const [rel, data] of files) {
      if (!hasWebp && /\.webp$/i.test(rel)) hasWebp = rel;
      if (!hasOgg && /\.ogg$/i.test(rel)) hasOgg = rel;
      if (!hasWoff2 && /\.woff2$/i.test(rel)) hasWoff2 = rel;
      if (!hasWebAudioSynthFile && /\.(?:m?js|html?)$/i.test(rel)) {
        const text = data.toString('utf8');
        if (/\b(?:createOscillator|createBiquadFilter|createScriptProcessor|createWaveShaper|createDynamicsCompressor)\s*\(/.test(text)) {
          hasWebAudioSynthFile = rel;
        }
      }
      if (!/\.html?$/i.test(rel)) continue;
      const html = data.toString('utf8').replace(/<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?<\/script>|<style\b[^>]*>[\s\S]*?<\/style>/gi, '');
      if (!hasInputFile) {
        const hasTextInput = /<textarea\b/i.test(html)
          || [...html.matchAll(/<input\b([^>]*)>/gi)].some((m) => !/\btype\s*=\s*["']?(?:hidden|range|checkbox|radio|button|submit|reset|color)\b/i.test(m[1]));
        if (hasTextInput) hasInputFile = rel;
      }
      if (!hasDomUiFile && (/<(?:button|select|dialog|form)\b/i.test(html) || /<a\b[^>]*\bhref\s*=/i.test(html))) {
        hasDomUiFile = rel;
      }
    }
    if (hasInputFile) out.push(issue('warn', 'dy-input', '页面里有文本输入框', '抖音小站互动内容建议零文本输入，避免在信息流或详情页弹出系统键盘打断体验。', hasInputFile));
    if (hasDomUiFile) out.push(issue('warn', 'dy-dom-ui', '页面包含 DOM 交互控件', '抖音小站真机互动运行时以 Canvas 渲染为主，DOM 按钮、下拉框、弹窗或链接可能无法正常交互，建议改用 Canvas 自绘 UI。', hasDomUiFile));
    if (hasWebAudioSynthFile) out.push(issue('warn', 'dy-webaudio-synth', '使用了程序化 Web Audio 合成音效', '抖音小站真机环境对 Web Audio 实时振荡器/滤波器合成兼容性受限，建议预先烘焙为 44.1 kHz MP3 音频文件播放。', hasWebAudioSynthFile));
    if (hasWebp) out.push(issue('warn', 'dy-webp', '包含 .webp 图片', '抖音小站平台打包会剔除 .webp，建议转为 PNG 或 JPG。', hasWebp));
    if (hasOgg) out.push(issue('warn', 'dy-ogg', '包含 .ogg 音频', 'iOS 抖音宿主无法解码 .ogg，建议统一转为 44.1 kHz MP3。', hasOgg));
    if (hasWoff2) out.push(issue('warn', 'dy-woff2', '包含 .woff2 字体', '抖音小站禁用 .woff2 字体，建议更换为 .ttf 字体。', hasWoff2));
    return out;
  },

  policy: (origin) => `default-src ${origin} data: blob:; script-src ${origin} 'unsafe-inline'; style-src ${origin} 'unsafe-inline'; connect-src ${origin} data: blob:`,
  transform: (files) => ({ files, notes: [] }),
  packageKind: 'dir',

  packageChecks(pkg, files) {
    const out = [];
    const unpacked = pkg.unpackedBytes ?? pkg.bytes;
    if (unpacked > MAX_UNPACKED) out.push(issue('error', 'size', '解压体积过大', `现在 ${sizeText(unpacked)}，抖音小站上限 256 MiB。`));
    if (pkg.files > MAX_FILES) out.push(issue('error', 'count', '文件太多', `现在 ${pkg.files} 个，抖音小站上限 10000 个。`));
    const zipBytes = pkg.zipBytes ?? (files && unpacked >= 40_000_000 ? createZip(files).length : null);
    if (zipBytes != null && zipBytes >= MAX_ZIP) {
      out.push(issue('error', 'zip-size', '压缩包太大', `ZIP 约 ${(zipBytes / 1_000_000).toFixed(1)} MB，抖音小站要求小于 50 MB。`));
    }
    return out;
  },

  async verify({ tool, pkg }) {
    if (!tool) {
      return {
        issues: [issue('warn', 'official-skipped', '未执行抖音官方预检', '本机未安装 douyin-interact-bridge-cli，本次仅通过了本地基础检查。安装并登录后可执行官方 check 校验。')],
        direct: false,
        verification: 'unconfirmed',
      };
    }
    const result = await runDouyin(tool, ['check', pkg.path, '--json'], { timeoutMs: 120_000 });
    const data = result.json?.data || result.json;
    if (isDenied(result)) {
      return {
        issues: [issue('warn', 'official-skipped', '未执行抖音官方预检', '当前抖音账号尚未开通使用资格（40380），官方 check 未执行；本次仅通过了本地基础检查。')],
        direct: false,
        verification: 'unconfirmed',
      };
    }
    if (result.code === 4 || LOGIN.test(messageOf(result))) {
      return {
        issues: [issue('warn', 'official-skipped', '未执行抖音官方预检', '抖音小站工具尚未登录，官方 check 未执行；本次仅通过了本地基础检查，建议登录后复检或在门户上传时核验。')],
        direct: false,
        verification: 'unconfirmed',
      };
    }
    if (isUpdateStalled(result) || result.code === 3) {
      return {
        issues: [issue('warn', 'official-skipped', '抖音官方 CLI 需要更新或环境未就绪', '抖音小站 CLI 正在同步更新组件或版本过低（退出码 3），本次仅完成本地检查；这不是游戏代码错误，可在插件内一键升级官方工具后重试。')],
        direct: false,
        verification: 'unconfirmed',
        needsUpgrade: true,
      };
    }
    if (result.code === 0 && data?.ok !== false && result.json?.ok !== false) {
      return { issues: parseOfficialWarnings(result), direct: true, verification: 'passed' };
    }
    return { issues: parseOfficialIssues(result), direct: false, verification: 'failed' };
  },

  steps: ({ build } = {}) => (build?.direct ? [
    {
      id: 'upload',
      label: '上传到抖音小站',
      done: '已上传调试包',
      confirm: ({ account, config, title }) => ({
        body: [
          `作品：《${title}》`,
          `账号：${account}`,
          `操作：${config.workId ? `更新草稿任务 ${config.workId}` : '上传调试包用于抖音 App 真机预览'}`,
          '',
          '这一步不会正式投稿。',
        ].join('\n'),
        confirmText: '上传调试包',
      }),
      command: (ctx) => ({ args: uploadArgs(ctx), timeoutMs: 720_000 }),
      explain: (json) => {
        const msg = String(json?.error?.message || json?.error || json?.message || '');
        if (/已经投稿|投稿后不能再换包/.test(msg)) return '这个任务已经投稿，抖音小站不支持覆盖更新。如需作为新作品上传，请先清空“作品设置”里的任务编号。';
        if (json?.requires_confirmation === true || /未投稿的历史草稿/.test(msg)) {
          const oldId = json?.task_id || json?.data?.task_id;
          return `检测到本地已有未投稿草稿${oldId ? `（任务 ${oldId}）` : ''}。如需续传请在“作品设置”填入该任务编号；如需新建作品请清空任务编号后重试。`;
        }
        if (/标题要\s*1\s*到\s*30/.test(msg)) return '作品名称长度需在 1 到 30 个字之间，请改短后重试。';
        return null;
      },
      receipt: (json) => {
        const data = json?.data || json;
        if (!data || json?.ok === false || data?.ok === false) return null;
        const id = data.task_id ?? data.taskId ?? data.task ?? data.id;
        const url = link(data.preview_url || data.previewUrl || data.url || data.qrcode_url);
        if (!id && !url && data.ok !== true && json?.ok !== true) return null;
        return {
          ...(id ? { workId: String(id) } : {}),
          url: url || CONSOLE,
          summary: '已上传到抖音小站。请先生成二维码用抖音 App 扫码体验真机效果，确认无误后再去投稿。',
        };
      },
    },
    {
      id: 'publish',
      label: '打开发布页投稿',
      done: '已打开投稿页',
      stageLabel: '投稿',
      needs: 'upload',
      acceptCodes: [0, 7],
      confirm: ({ account, config, title }) => ({
        body: [
          `作品：《${title}》${config.workId ? `（任务 ${config.workId}）` : ''}`,
          `账号：${account}`,
          '操作：打开抖音小站官方投稿页',
          '',
          '注意：每个作品仅可投稿一次，投稿后不可覆盖更新。请确认已完成真机预览。',
        ].join('\n'),
        confirmText: '打开投稿页',
        danger: true,
      }),
      command: ({ config, pkg }) => ({
        args: ['publish', pkg.path, ...(config.workId ? ['--task', String(config.workId)] : []), '--json'],
        timeoutMs: 120_000,
      }),
      receipt: (json, code) => {
        const data = json?.data || json;
        if (json?.ok === false || data?.ok === false) {
          if (code !== 7) return null;
        }
        const url = link(data?.publish_url || data?.publishUrl || data?.url || data?.preview_url);
        const id = data?.task_id ?? data?.taskId ?? data?.id;
        if (code === 7 || url || data?.ok === true || json?.ok === true || data?.published === true) {
          return {
            ...(id ? { workId: String(id) } : {}),
            url: url || CONSOLE,
            summary: '已打开抖音小站投稿页，请在浏览器确认标题、封面和话题后提交。',
          };
        }
        return null;
      },
    },
  ] : [
    { id: 'export', label: '导出 ZIP', done: '已导出', local: true },
  ]),
};
