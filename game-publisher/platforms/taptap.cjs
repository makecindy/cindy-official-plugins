'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { MB, issue, limit, sizeText } = require('../worker/checks.cjs');
const { resolveTool, nodeTool, run, messageOf, accountName, dataHome } = require('../worker/tools.cjs');

const TYPES = new Set('html js mjs css json txt atlas fnt xml svg png jpg jpeg webp gif avif ico mp3 ogg m4a wav woff woff2 ttf otf wasm glb gltf bin'.split(' '));
const IGNORED = /(^|\/)[^/]*\.md$|^LICENSE(\.txt)?$/i;
const width = (text) => [...String(text)].reduce((sum, ch) => sum + (/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]|\p{Extended_Pictographic}/u.test(ch) ? 3 : 1), 0);

const ERRORS = {
  public_required: '本次发布缺少公开确认参数，没有上传。请更新游戏发行台后重试。',
  terms_required: '还没有接受 TapTap Play 创作者条款。请在“我的社区游戏”里亲自阅读并接受，再回来发布。',
  terms_outdated: '创作者条款有更新。请在“我的社区游戏”里亲自阅读并接受，再回来发布。',
  terms_changed: '创作者条款有更新。请在“我的社区游戏”里亲自阅读并接受，再回来发布。',
  stale_base: '平台上的版本比这里新。为避免盖掉那些改动，已停止发布，请先让 Cindy 同步合并。',
  no_game: '当前账号找不到这个作品。请确认登录的是原来发布它的账号。',
  game_removed: '这个作品已被平台下架，重新发布不会恢复。请先查看下架原因。',
  open_paused: 'TapTap Play 暂停了发布，请稍后再试。这次没有改动任何内容。',
  open_disabled: 'TapTap Play 目前关闭了发布，请稍后再试。这次没有改动任何内容。',
  publish_cooldown: '连续几次没通过检查，平台要求过一会儿再发。',
};

const RELEASE_MODES = [
  { value: 'community', label: '仅公开发布到社区' },
  { value: 'review', label: '公开并提交推荐评审' },
];

function gameJson(files) {
  try {
    return { value: JSON.parse(files.get('game.json').toString('utf8').replace(/^\uFEFF/, '')) };
  } catch (error) {
    return { error: files.has('game.json') ? error.message : 'missing' };
  }
}

function configIssues(files) {
  const { value, error } = gameJson(files);
  if (error) {
    return [issue('error', 'game-json', error === 'missing' ? '缺少作品信息' : '作品信息格式有误',
      error === 'missing' ? '需要 game.json，里面写明标题、简介、分类、操作说明等。Cindy 可以根据游戏补好。' : `game.json 无法读取：${error}`, 'game.json')];
  }
  const out = [];
  const bad = (id, title, detail) => out.push(issue('error', id, title, detail, 'game.json'));
  const text = (key, name, min, max) => {
    const item = value[key];
    if (typeof item !== 'string' || [...item.trim()].length < min || width(item) > max) {
      bad(`game-${key}`, `${name}不符合要求`, `至少 ${min} 个字，最多约 ${Math.floor(max / 3)} 个汉字。`);
    }
  };
  const list = (key, name, min, max, each) => {
    const items = value[key];
    if (!Array.isArray(items) || items.length < min || items.length > max || items.some((v) => typeof v !== 'string' || !v || width(v) > each)) {
      bad(`game-${key}`, `${name}不符合要求`, `需要 ${min} 到 ${max} 条，每条最多约 ${Math.floor(each / 3)} 个汉字。`);
    }
  };
  text('title', '标题', 2, 36);
  text('desc', '简介', 6, 120);
  text('hint', '操作提示', 2, 60);
  list('tags', '标签', 1, 4, 18);
  list('howto', '玩法说明', 2, 4, 90);
  if (!value.category) bad('game-category', '没有选分类', '需要填写一个 TapTap Play 支持的分类。');
  if (!Array.isArray(value.inputs) || !value.inputs.length) bad('game-inputs', '没有写操作方式', '例如点击、拖动、键盘。');
  if (!Array.isArray(value.platforms) || !value.platforms.length) bad('game-platforms', '没有写支持的设备', '手机、电脑，或两者都支持。');
  if (!/^#[0-9a-f]{6}$/i.test(value.poster || '')) bad('game-poster', '缺少加载背景色', '需要一个像 #0b2a3a 这样的颜色。');
  if (!value.mark) bad('game-mark', '缺少图标符号', '需要一个能代表游戏的表情或短符号。');
  if (typeof value.devModel !== 'string' || !value.devModel.trim() || /^(?:undisclosed|不公开|不愿意告知|保密|全程手写)$/i.test(value.devModel.trim())) {
    bad('game-devModel', '请填写实际开发模型', '请写明主力 AI 模型的具体型号。仅完全手写的作品填写 human-only，不再支持 undisclosed。');
  }
  const cover = value.cover || 'cover.webp';
  const image = files.get(cover);
  if (!image) bad('cover', '缺少封面', `找不到 ${cover}。请提供 PNG、JPG 或 WebP 封面，建议 600 × 800 像素。`);
  else if (image.length > 300 * 1024) bad('cover-size', '封面太大', `封面超过 300 KiB 上限，还需减少 ${image.length-300*1024} 字节。`);
  return out;
}

function protocolIssues(files) {
  let code = '';
  for (const [rel, data] of files) if (/\.(m?js|html?)$/i.test(rel)) code += `${data.toString('utf8')}\n`;
  const demo = gameJson(files).value?.ai !== false;
  const out = [];
  if (demo && (!/__g\s*:\s*1|__g["']\s*:\s*1/.test(code) || !/["'`]ready["'`]/.test(code))) {
    out.push(issue('error', 'host', '还没接上 TapTap Play', '游戏需要先自动演示，玩家点一下就接手。Cindy 可以完成改造。'));
  }
  if (demo && !/\bsafe\b/.test(code)) out.push(issue('warn', 'safe', '没有避开平台按钮', '分数和按键可能被 TapTap 的界面挡住。'));
  if (/\b(localStorage|sessionStorage|indexedDB)\b/.test(code) && !/window\.name/.test(code)) {
    out.push(issue('warn', 'storage', '存档可能丢失', '平台里不能用浏览器存储，需要改用 TapTap 的存档方式。'));
  }
  return out;
}

const ownIgnored = (files) => new Map([...files].filter(([rel]) => !IGNORED.test(rel)));

function findCli() {
  const saved = path.join(dataHome(), 'tools', 'taptap-play.mjs');
  const bundled = path.join(__dirname, '..', 'worker', 'play', 'taptap-play.mjs');
  return resolveTool('taptap-play') || nodeTool(fs.existsSync(saved) ? saved : bundled);
}

module.exports = {
  id: 'taptap',
  name: 'TapTap Play',
  offline: true,
  consoleUrl: 'https://play.taptap.com/create',
  host: 'taptap',
  sandbox: 'allow-scripts',
  stateFiles: ['.taptap-play.json'],
  loginPattern: /authorization_pending|token_invalid|token_scope_required|sign.?in again/i,
  toolName: 'TapTap Play 官方工具',

  find: findCli,

  async status(tool) {
    const who = await run(tool, ['whoami', '--if-signed-in', '--json']);
    if (who.json?.signedIn === false || who.code === 2 || /token_invalid/.test(who.json?.error || '')) return { loggedIn: false };
    if (who.code !== 0 || !who.json) return { loggedIn: null, detail: messageOf(who) || '暂时查不到登录状态。' };
    return {
      loggedIn: true,
      account: accountName(who.json),
      accountId: who.json.user?.id ?? who.json.userId ?? who.json.account?.id ?? who.json.id ?? null,
      termsRequired: who.json.termsAccepted === false,
      detail: who.json.termsAccepted === false ? ERRORS.terms_required : undefined,
      info: { maxBytes: who.json.package?.bytes },
    };
  },

  fields: (config) => [
    { key: 'submitReview', label: '发布后操作', type: 'select', value: config.submitReview || 'community', options: RELEASE_MODES },
  ],

  checks(files) {
    const kept = ownIgnored(files);
    const out = [...configIssues(kept), ...protocolIssues(kept), ...limit(kept, { maxBytes: 32 * MB, maxFiles: 500 })];
    for (const [rel, data] of kept) {
      if (!TYPES.has(rel.split('.').pop().toLowerCase())) out.push(issue('error', 'type', '平台不支持这种文件', `${rel} 需要删除或换格式。`, rel));
      else if (data.length > 8 * MB) out.push(issue('error', 'file-size', '单个文件太大', `${rel} 是 ${sizeText(data.length)}，上限 8 MB。`, rel));
      if (!/^[A-Za-z0-9_][\x21-\x2e\x30-\x7e]*(\/[A-Za-z0-9_][\x21-\x2e\x30-\x7e]*)*$/.test(rel) || rel.length > 160) {
        out.push(issue('error', 'path', '文件名不符合要求', `${rel} 只能用英文、数字、点、横线和下划线。`, rel));
      }
    }
    if ([...kept].some(([rel, data]) => /\.html?$/i.test(rel) && /<iframe\b/i.test(data.toString('utf8')))) out.push(issue('error', 'iframe', '不能内嵌网页', 'TapTap Play 不允许游戏里再放 iframe。'));
    return out;
  },

  policy: (origin) => `default-src ${origin} 'unsafe-inline' 'unsafe-eval' data: blob:; connect-src ${origin} data: blob:; frame-src 'none'`,
  transform: (files) => ({ files: ownIgnored(files), notes: [] }),
  packageKind: 'dir',

  async verify({ tool, pkg }) {
    const result = await run(tool, ['check', pkg.path, '--json'], { timeoutMs: 60_000 });
    if (!result.json || typeof result.json!=='object' || !(Array.isArray(result.json.issues)||result.json.ok===true||result.json.passed===true)) return { issues: [issue('error', 'official', 'TapTap 官方检查没有完成', messageOf(result) || '请重新打包试试。')] };
    const issues = (Array.isArray(result.json.issues) ? result.json.issues : []).slice(0, 30).map((item) => issue(
      item.level === 'block' ? 'error' : 'warn', 'official', '官方检查提示', String(item.message || item.detail || item.code || '').slice(0, 300), item.path || item.file));
    if ((result.code !== 0 || result.json.ok===false || result.json.passed===false) && !issues.some((i) => i.level === 'error')) issues.push(issue('error', 'official', '没有通过 TapTap 官方检查', messageOf(result)));
    return { issues, snapshot: result.json.snapshot?.id || result.json.snapshot, verification:issues.some(item=>item.level==='error')?'failed':'passed' };
  },

  steps: () => [{
    id: 'publish',
    label: '公开发布',
    done: '已公开发布',
    confirm: ({ account, title, bound, config }) => {
      const review = config?.submitReview === 'review';
      return {
        body: [
          `作品：《${title}》`,
          `账号：${account}`,
          `方式：${bound ? '更新原作品' : '作为新作品发布'}到 TapTap Play${review ? ' · 自动提交推荐评审' : ''}`,
          '',
          '注意：TapTap Play 没有草稿，通过基础检查后会立即公开，所有人都能玩到。',
        ].join('\n'),
        confirmText: review ? '公开并送审' : '公开发布',
        danger: true,
      };
    },
    command: ({ pkg, config }) => ({
      args: [
        'publish',
        pkg.path,
        '--public',
        ...(config?.submitReview === 'review' ? ['--submit-review'] : []),
        '--json',
        '--wait',
        '90',
      ],
      timeoutMs: 720_000,
    }),
    receipt(json) {
      if (!json || json.ok === false || !json.snapshot) return null;
      const community = json.game?.community;
      const snapshot = typeof json.snapshot === 'string' ? json.snapshot : json.snapshot.id || json.snapshot.snapshot;
      const app = json.application || json.game?.application || null;
      const liveUrl = json.liveLink?.url || (json.game?.url && json.game.url !== community?.url ? json.game.url : null);
      if (community?.url && community.snapshot === snapshot) {
        const queued = app && (!app.snapshot || app.snapshot===snapshot) && ['queued', 'pending', 'reviewing'].includes(app.status);
        const pos = Number.isFinite(app?.position) ? `（排第 ${app.position} 位）` : '';
        const summary = json.applied
          ? `社区版已公开，并已提交推荐评审${pos}。`
          : queued
            ? `社区版已公开，推荐评审排队中${pos}。`
            : app?.snapshot && app.snapshot!==snapshot && ['queued','reviewing','changes_requested'].includes(app.status)
              ? '社区版已公开。原送审版仍在评审，需要时可在评审页替换。'
              : '大家已经可以玩到这一版。';
        return {
          url: community.url, snapshot,
          ...(liveUrl ? { liveUrl } : {}),
          ...(app ? { application: { ...(app.snapshot ? {snapshot:app.snapshot}:{}), status: app.status, ...(Number.isFinite(app.position) ? { position: app.position } : {}), ...(app.kind ? { kind: app.kind } : {}) } } : {}),
          ...(json.applied ? { submittedForReview: true } : {}),
          summary,
        };
      }
      return { pending: true, snapshot, summary: '已上传，TapTap 还在做基础检查。通过后才会公开，不需要重新上传。' };
    },
    explain: (json) => ERRORS[json?.error],
    fix: (json) => (json?.error === 'stale_base' ? 'sync' : undefined),
  }],
  findCli,
};
