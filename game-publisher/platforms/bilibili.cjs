'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { MB, awayFromPlay, platformAdaptationChecks, limit, issue } = require('../worker/checks.cjs');
const { resolveTool, run, messageOf, accountName } = require('../worker/tools.cjs');

const LOGIN = /登录态已失效|toy login|未登录|307001|307029/;
const DENIED = /TOY_AUTH_DENIED|白名单|未开通|无权限/;
const INTRO = 'https://www.bilibili.com/toy/intro';
const VISIBILITY = [
  { value: 'link-only', label: '仅拿到链接的人可见' },
  { value: 'public', label: '所有人可见' },
];

const link = (value) => (typeof value === 'string' && /^https:\/\//.test(value) ? value : null);

function flagsOf(help, command) {
  const node = (help?.commands || []).find((item) => (item.path || []).join(' ') === command);
  return new Map((node?.flags || []).map((flag) => [String(flag.name).replace(/^--/, ''), flag]));
}

function publishArgs({ config, pkg, title, info, coverPath, iconPath }) {
  const updating = Boolean(config.workId);
  const flags = new Map(info?.flags?.[updating ? 'update' : 'create'] || []);
  const args = updating ? ['update', String(config.workId), pkg.path] : ['create', pkg.path];
  const titleFlag = ['title', 'name'].find((name) => flags.has(name));
  if (titleFlag && title) args.push(`--${titleFlag}`, title);
  if (!updating && flags.get('category')?.includes('GAME')) args.push('--category', 'GAME');
  const visibility = config.visibility || 'link-only';
  if (flags.get('visibility')?.includes(visibility)) args.push('--visibility', visibility);
  if (flags.has('poster') && coverPath && fs.existsSync(coverPath)) args.push('--poster', coverPath);
  if (flags.has('icon') && iconPath && fs.existsSync(iconPath)) args.push('--icon', iconPath);
  return args;
}

module.exports = {
  id: 'bilibili',
  name: 'B 站',
  offline: false,
  supportsExport: true,
  exportPrefix: 'Toy',
  exportSummary: '已导出本机 ZIP，未上传。请在 Toy 后台选择访问范围。',
  consoleUrl: INTRO,
  allowExternal: /^(?:https?:)?\/\/s1\.hdslb\.com\/bfs\/seed\/toy\/app\/sdk\/toy-sdk\.js(?:\?[^"'#\s]*)?$/i,
  stateFiles: [],
  loginPattern: LOGIN,
  toolName: 'B 站官方工具 toy',

  find: () => resolveTool('toy', process.platform === 'win32'
    ? [
      path.join(process.env.LOCALAPPDATA || os.homedir(), 'Programs', 'toy'),
      path.join(os.homedir(), '.toy', 'bin'),
      path.join(os.homedir(), '.local', 'bin'),
    ]
    : [
      path.join(os.homedir(), '.toy', 'bin'),
      path.join(os.homedir(), '.local', 'bin'),
    ]),

  async status(tool) {
    const who = await run(tool, ['whoami', '--json']);
    if (who.code !== 0) {
      const message = messageOf(who);
      if (DENIED.test(message)) {
        return {
          loggedIn: false,
          blocked: {
            text: '当前 B 站账号未在 Toy CLI 白名单内，暂不能使用 CLI 上传。请先申请 Toy 发布权限或切换已开通账号。',
            url: INTRO,
            label: '申请 B 站 Toy 权限',
          },
        };
      }
      return LOGIN.test(message) ? { loggedIn: false } : { loggedIn: null, detail: message || '暂时查不到登录状态。' };
    }
    const help = await run(tool, ['--help-json']);
    const flags = {};
    for (const command of ['create', 'update']) {
      flags[command] = [...flagsOf(help.json, command)].map(([name, flag]) => [name, Array.isArray(flag.choices) ? flag.choices.map(String) : []]);
    }
    return { loggedIn: true, account: accountName(who.json), accountId: who.json?.mid ?? who.json?.uid ?? who.json?.data?.mid ?? who.json?.data?.uid ?? null, info: { flags } };
  },

  supportsVisibility(config,info){
    const flags=new Map(info?.flags?.[config.workId?'update':'create']||[]);
    return flags.get('visibility')?.includes(config.visibility||'link-only')===true;
  },

  fields: (config, title) => [
    { key: 'title', label: '作品名称', type: 'text', value: config.title || title, max: 40 },
    { key: 'visibility', label: '谁能看到', type: 'select', value: config.visibility || 'link-only', options: VISIBILITY },
  ],

  adaptationGuide: [
    '不要因为 parent !== window 就等待 TapTap 的 __h 启动消息，打开后应直接可玩并响应触控/键盘。',
    '读取 window.toy?.getContainerState() 和 onContainerChange() 的 safeArea，避让沉浸顶栏与底部手势区，无 window.toy 时安全降级。',
    '云存档可用 window.toy?.getCloudStorage/setCloudStorage 并降级到 localStorage，onPageClose 时保存进度。',
    '入口 index.html 解压后 ≤ 1 MiB，全部资源使用相对路径。',
  ],
  checks: (files) => [...awayFromPlay(files), ...platformAdaptationChecks(files, 'bilibili'), ...limit(files, { maxBytes: 50_000_000, entryBytes: MB })],
  transform: (files) => ({ files, notes: [] }),
  packageKind: 'zip',

  steps: () => [
    {
      id: 'preview',
      label: '上传并生成预览链接',
      done: '预览已生成',
      confirm: ({ account, config, title }) => ({
        body: [
          `作品：《${title}》`,
          `账号：${account}`,
          `操作：${config.workId ? `更新作品 ${config.workId} 的预览版` : '上传并生成预览链接'}`,
          '',
          '这一步不会提交审核或公开发布。',
        ].join('\n'),
        confirmText: '上传预览',
      }),
      command: (ctx) => ({ args: [...publishArgs(ctx), '--json'], timeoutMs: 720_000 }),
      receipt: (json) => {
        const url = link(json?.preview_url);
        return url ? { url, summary: '请先打开预览玩一遍，没问题再提交审核。' } : null;
      },
    },
    {
      id: 'submit',
      label: '提交审核',
      done: '已提交审核',
      needs: 'preview',
      confirm: ({ account, config, title }) => ({
        body: [
          `作品：《${title}》`,
          `账号：${account}`,
          `方式：${config.workId ? `更新作品 ${config.workId}` : '新建作品（页面地址创建后不可改）'}`,
          `可见：${(config.visibility || 'link-only') === 'public' ? '所有人可见' : '仅拿到链接的人可见'}`,
          '',
          '请确认已完成预览体验后再提交 B 站审核。',
        ].join('\n'),
        confirmText: '提交审核',
        danger: true,
      }),
      command: (ctx) => ({ args: [...publishArgs(ctx), '--json', '--yes'], timeoutMs: 720_000 }),
      receipt: (json) => {
        const id = json?.id ?? json?.toy_id;
        return id ? { workId: String(id), url: link(json.preview_url), summary: 'B 站审核通过后才会上线。' } : null;
      },
    },
  ],

  afterChecks: (issues) => (issues.some((i) => i.id === 'network')
    ? [issue('warn', 'network-allow', '联网地址需要 B 站授权', '没有获得授权的域名会被拦截。')] : []),
};
