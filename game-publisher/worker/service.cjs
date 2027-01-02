'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const F = require('./files.cjs');
const V = require('./variants.cjs');
const Play = require('./play-remote.cjs');
const { PlayFlow } = require('./play-flow.cjs');
const C = require('./checks.cjs');
const diagnostics = require('./diagnostics.cjs');
const T = require('./tools.cjs');
const { createZip } = require('./zip.cjs');
const { Preview } = require('./preview.cjs');
const { runRuntimeCheck, convertPlayCover, closeSharedBrowser, DEVICES, resolveLayout, resolvePlaywrightPath, resolveBrowserExecutable } = require('./runtime-check.cjs');
const { cindyPrompt } = require('./prompts.cjs');
const { analyseFiles, Versions } = require('./library.cjs');
const { PlayerData } = require('./player-data.cjs');
const { normalizeQuality } = require('./insight.cjs');
const { qr } = require('./qr.cjs');
const { startPlatformLogin, openUrlInSystem, validateOAuthUrl } = require('./oauth-login.cjs');
const { describeToolInstall, installPlatformTool } = require('./tool-installer.cjs');

const PLATFORMS = ['bilibili', 'taptap', 'xiaohongshu', 'douyin', 'itch'].map((id) => require(`../platforms/${id}.cjs`));
const byId = new Map(PLATFORMS.map((p) => [p.id, p]));
const STATUS_TTL = 120_000;
const TICKET_TTL = 150_000;
const SHARE_MS = 30 * 60_000;
const { UserError } = F;

const errorsIn = (issues) => issues.filter((i) => i.level === 'error');
const isCliUpdateError = (i) => Boolean(
  i && i.level === 'error' && i.id === 'official'
  && /自动更新：|原命令还没有执行|已自动更新|退出码\s*3|skill.*不是最新版本/i.test(`${i.title || ''} ${i.detail || ''}`),
);

function validPlayCover(data) {
  if(data.length<30 || data.length>300*1024 || data.toString('ascii',0,4)!=='RIFF' ||
    data.readUInt32LE(4)!==data.length-8 || data.toString('ascii',8,12)!=='WEBP')return false;
  const size=data.readUInt32LE(16);
  if(size+20>data.length)return false;
  switch(data.toString('ascii',12,16)){
    case 'VP8 ':return size>=10 && data.readUIntLE(23,3)===0x2a019d && (data.readUInt16LE(26)&16383)===600 && (data.readUInt16LE(28)&16383)===800;
    case 'VP8L':return size>=5 && data[20]===47 && (data.readUInt32LE(21)&16383)===599 && ((data.readUInt32LE(21)>>>14)&16383)===799;
    case 'VP8X':return size===10 && data.length>38 && data.readUIntLE(24,3)===599 && data.readUIntLE(27,3)===799;
    default:return false;
  }
}

class Service {
  constructor({ now = Date.now, open = openInSystem, openUrl = openUrlInSystem, installTool = installPlatformTool, playwright } = {}) {
    this.now = now;
    this.open = open;
    this.openUrl = openUrl;
    this.installTool = installTool;
    this.playwrightOverride = playwright;
    this.home = T.dataHome();
    this.play = new PlayFlow(this);
    this.games = new Map();
    this.red = new (require('./red-publish.cjs').RedPublish)(this);
    this.statuses = new Map();
    this.logins = new Map();
    this.installTickets = new Map();
    this.installing = new Set();
    this.analyses = new Map();
    this.signatures = new Map();
    this.tickets = new Map();
    this.running = new Map();
    this.building = new Map();
    this.stats = new Map();
    this.playerData = new PlayerData(this);
    this.quality = new Map();
    this.preview = new Preview({
      loadFiles: (key, variant) => this.variantFiles(this.gameByKey(key), variant),
      getSignature: (key, variant) => this.sign(this.gameByKey(key), variant),
      getPolicy: (variant, origin) => byId.get(variant)?.policy?.(origin) || null,
    });
  }

  platform(id) {
    const found = byId.get(id);
    if (!found) throw new UserError('不认识这个平台。', 'BAD_PLATFORM');
    return found;
  }

  sessionsFile() { return path.join(this.home, 'sessions.json'); }

  cardsFile() { return path.join(this.home, 'cards.json'); }

  trialSelection(session, { cardId, gameKey, variant, wall, stopped } = {}) {
    const history = F.readJson(this.cardsFile(), {})[session];
    const latest = Array.isArray(history) ? history.at(-1) : history;
    if (cardId && latest !== cardId) throw new UserError('请使用最新的游戏卡片。', 'STALE');
    if (!latest) return null;
    const file = path.join(this.home, 'trial-selections.json');
    const entries = F.readJson(file, {});
    const game = this.current(session);
    const saved = entries[session];
    if (gameKey && gameKey !== game?.key) throw new UserError('游戏已切换，请重新打开试玩。', 'STALE');
    if (variant !== undefined) {
      if (variant !== 'original') this.platform(variant);
      delete entries[session];
      entries[session] = { cardId:latest, gameKey:game?.key, variant, wall:wall===true, stopped:stopped===true };
      F.writeJson(file, Object.fromEntries(Object.entries(entries).slice(-200)));
    } else if (saved?.cardId === latest && saved.gameKey && saved.gameKey !== game?.key) {
      throw new UserError('游戏已切换，请重新打开试玩。', 'STALE');
    }
    const selection = entries[session];
    return {
      ...(selection?.cardId === latest ? selection : {cardId:latest,variant:'original'}),
      gameKey:game?.key, title:game ? this.title(game) : '', hasGame:Boolean(game),
    };
  }

  trackSessionCard(session, callId, preview) {
    if (typeof session !== 'string' || !session || typeof callId !== 'string' || !callId) return { prev: null, prevList: [] };
    const cards = F.readJson(this.cardsFile(), {});
    const raw = cards[session];
    const history = Array.isArray(raw) ? raw.filter((id) => typeof id === 'string' && id) : typeof raw === 'string' && raw ? [raw] : [];
    const prevList = [...new Set(history.filter((id) => id !== callId))];
    const prev = prevList.at(-1) || null;
    delete cards[session];
    cards[session] = [...prevList.slice(-19), callId];
    const entries = Object.entries(cards).slice(-200);
    F.writeJson(this.cardsFile(), Object.fromEntries(entries));
    if (preview !== undefined) this.trialSelection(session, {cardId:callId, variant:preview});
    return { prev, prevList };
  }

  openGame(dir) {
    if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw new UserError('请选择游戏文件夹。', 'NO_GAME');
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new UserError('找不到这个文件夹，它可能被移动或删除了。', 'NO_GAME');
    const real = fs.realpathSync(dir);
    const key = F.sha(T.WINDOWS ? real.toLowerCase() : real).slice(0, 16);
    const game = { key, dir: real, root: F.findGameRoot(real) };
    if (!this.games.has(key)) {
      const record = this.record(game);
      let changed = false;
      for (const item of Object.values(record.platforms)) {
        for (const attempt of item.attempts || []) {
          if (attempt.state === 'running') {
            Object.assign(attempt, { state: 'unknown', message: '上传时插件被关闭了，不确定平台有没有收到。' });
            changed = true;
          }
        }
      }
      if (changed) this.saveRecord(game, record);
    }
    this.games.set(key, game);
    return game;
  }

  gameByKey(key) {
    const game = this.games.get(key);
    if (!game) throw new UserError('这个游戏还没有打开。', 'NO_GAME');
    return game;
  }

  bind(session, dir) {
    const game = this.openGame(dir);
    const sessions = F.readJson(this.sessionsFile(), {});
    delete sessions[session];
    sessions[session] = game.dir;
    const entries = Object.entries(sessions).slice(-200);
    F.writeJson(this.sessionsFile(), Object.fromEntries(entries));
    const record = this.record(game);
    Object.assign(record, { dir: game.dir, title: this.title(game), openedAt: new Date(this.now()).toISOString() });
    this.saveRecord(game, record);
    return game;
  }

  current(session) {
    const dir = F.readJson(this.sessionsFile(), {})[session];
    return dir ? this.openGame(dir) : null;
  }

  requireGame(session, expectedKey) {
    const game = this.current(session);
    if (expectedKey !== undefined && game?.key !== expectedKey) throw new UserError('当前游戏已切换，请重新试玩后再发布。', 'STALE');
    if (!game) throw new UserError('还没有选游戏。', 'NO_GAME');
    return game;
  }

  sampleDir() { return path.join(this.home, 'sample-star-harbor-v51'); }

  useSample(session) {
    const target = this.sampleDir();
    if (!fs.existsSync(path.join(target, 'index.html'))) F.writeTree(target, F.readTree(path.join(__dirname, '..', 'sample')));
    return this.bind(session, target);
  }

  sign(game, variant) {
    const id = `${game.key}/${variant}`;
    const hit = this.signatures.get(id);
    if (hit && this.now() - hit.at < 400) return hit.value;
    const value = V.variantSignature(game, variant);
    this.signatures.set(id, { at: this.now(), value });
    return value;
  }

  forget(game, id) {
    this.signatures.delete(`${game.key}/${id}`);
    this.signatures.delete(`${game.key}/original`);
    this.analyses.delete(`${game.key}/${id}`);
  }

  variantFiles(game, variant) {
    if (variant === 'original') return F.readTree(game.root);
    const platform = this.platform(variant);
    const work = V.workDir(game, variant);
    const files = fs.existsSync(work) ? F.readTree(work) : V.compose(game, variant).files;
    return platform.transform(files).files;
  }

  analyse(game, id, opts = {}) {
    const { snapshot } = opts;
    const platform = this.platform(id);
    const target = id === 'douyin' ? platform.normalizeTarget?.(opts.target || V.readConfig(game).platforms?.douyin?.target) : null;
    const sign = `${this.sign(game, id)}${target ? `:${target}` : ''}`;
    const cacheId = `${game.key}/${id}`;
    const hit = this.analyses.get(cacheId);
    if (hit?.sign === sign) return hit.value;
    // Each view gets a separate map. Reuse unchanged bytes across the same state request.
    const sameSource = snapshot && sign.split('.')[0]===snapshot.sourceSign;
    const source = sameSource ? snapshot.files : F.readTree(game.root);
    const sourceHash = sameSource ? snapshot.hash : F.fingerprint(source);
    const composed = V.compose(game, id, source);
    const work=V.workDir(game,id);
    const working=fs.existsSync(work);
    const transformed = platform.transform(working?F.readTree(work):composed.files);
    const issues = [...C.commonChecks(transformed.files, { offline: platform.offline, allowExternal: platform.allowExternal }), ...platform.checks(transformed.files, target ? { target } : undefined)];
    const metrics=diagnostics.measure(transformed.files,id,issues);
    issues.push(...(platform.afterChecks?.(issues) || []));
    const value = {
      metrics, files: transformed.files, conflicts: composed.conflicts, merged: composed.merged, notes: transformed.notes,
      working, issues, sourceHash, packageHash: F.fingerprint(transformed.files), ...(target ? { target } : {}),
    };
    this.analyses.set(cacheId, { sign, value });
    return value;
  }

  titleFromFiles(files) {
    try {
      const title = JSON.parse(files.get('game.json').toString('utf8').replace(/^\uFEFF/, '')).title;
      if (typeof title === 'string' && title.trim()) return title.trim().slice(0, 40);
    } catch {}
    const match = /<title[^>]*>([^<]+)<\/title>/i.exec(files.get('index.html')?.toString('utf8') || '');
    if (match?.[1].trim()) return match[1].trim().replace(/\s+/g, ' ').slice(0, 40);
    return null;
  }

  title(game, platformId) {
    if (platformId && platformId !== 'original') {
      try {
        const variantTitle = this.titleFromFiles(this.variantFiles(game, platformId));
        if (variantTitle) return variantTitle;
      } catch {}
    }
    return this.titleFromFiles(this.previewOriginal(game)) || path.basename(game.dir).slice(0, 40);
  }

  previewOriginal(game) {
    const sign = this.sign(game, 'original');
    if (game.original?.sign !== sign) game.original = { sign, files: F.readTree(game.root) };
    return game.original.files;
  }

  recordFile(game) { return path.join(this.home, 'games', `${game.key}.json`); }
  record(game) { return F.readJson(this.recordFile(game), { dir: game.dir, platforms: {} }); }
  saveRecord(game, record) { F.writeJson(this.recordFile(game), record); }

  updateRecord(game, id, change) {
    const record = this.record(game);
    const item = record.platforms[id] ??= { attempts: [] };
    item.attempts ??= [];
    const result = change(item);
    const exports = item.attempts.filter((attempt) => attempt.step === 'export');
    const remote = item.attempts.filter((attempt) => attempt.step !== 'export');
    const recent = new Set([...exports.slice(-60), ...remote.slice(-60)]);
    item.attempts = item.attempts.filter((attempt) =>
      recent.has(attempt) || attempt.state === 'running' || attempt.state === 'unknown');
    this.saveRecord(game, record);
    return result;
  }

  statusKey(id, cwd) { return id === 'xiaohongshu' && cwd ? `${id}:${cwd}` : id; }

  async status(id, force = false, cwd = null) {
    const key = this.statusKey(id, cwd);
    const cached = this.statuses.get(key);
    if (cached?.promise) return cached.promise;
    if (!force && cached?.value && this.now() - cached.at < STATUS_TTL) return cached.value;
    let settled = false;
    const promise = (async () => {
      const platform = this.platform(id);
      let tool = null;
      let value;
      try {
        tool = platform.find();
        value = tool ? { installed: true, tool, ...(await platform.status(tool, cwd ? { cwd } : undefined)) } : { installed: false };
      } catch (error) {
        value = { installed: Boolean(tool), tool, loggedIn: null, detail: T.redact(error.message).slice(0, 200) };
      }
      settled = true;
      this.statuses.set(key, { value, at: this.now() });
      return value;
    })();
    if (!settled) this.statuses.set(key, { ...cached, promise });
    return promise;
  }

  settings(game, platform) {
    const config = V.readConfig(game).platforms?.[platform.id] || {};
    const title = this.title(game, platform.id);
    const fields = platform.fields(config, title);
    const shown = config.title || title;
    const key = F.sha(JSON.stringify([shown, config.visibility || '', config.workId || '', config.submitReview || '', config.target || '']));
    return { config, title: shown, fields, key };
  }

  saveSettings(session, id, values) {
    const game = this.requireGame(session);
    const platform = this.platform(id);
    const allowed = new Map([...platform.fields({}, ''), ...(id === 'bilibili' || platform.supportsWorkId ? [{ key: 'workId', type: 'text', max: 40 }] : [])].map((f) => [f.key, f]));
    const patch = {};
    for (const [key, raw] of Object.entries(values || {})) {
      const field = allowed.get(key);
      if (!field || typeof raw !== 'string') continue;
      const value = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, field.max || 60);
      if (field.options && !field.options.some((o) => o.value === value)) throw new UserError('这个选项不可用。');
      if (key === 'workId' && value && !/^[A-Za-z0-9_-]+$/.test(value)) throw new UserError('作品编号只能包含字母和数字。');
      patch[key] = value || undefined;
    }
    V.updateConfig(game, id, patch);
    return { ok: true };
  }

  buildDir(game, id, buildId) { return path.join(this.home, 'builds', game.key, id, buildId); }

  packageHash(build) {
    if (!fs.existsSync(build.path)) return null;
    return build.kind === 'zip' ? F.sha(fs.readFileSync(build.path)) : F.fingerprint(F.readTree(build.path));
  }

  async build(session, id, gameKey, opts = {}) {
    const game = this.requireGame(session, gameKey);
    const platform = this.platform(id);
    if (id === 'douyin' && typeof opts?.target === 'string' && opts.target.trim()) {
      this.saveSettings(session, 'douyin', { target: opts.target.trim() });
    }
    const lock = `${game.key}/${id}`;
    if (this.building.has(lock) || this.running.has(lock)) throw new UserError('正在处理这个平台，请稍等。', 'BUSY');
    if (id==='taptap') this.play.assertPublishable(game);
    this.building.set(lock, true);
    try {
      this.forget(game, id);
      const { config, title } = this.settings(game, platform);
      const dyTarget = id === 'douyin' ? platform.normalizeTarget?.(opts?.target || config.target) : null;
      const plan = this.analyse(game, id, dyTarget ? { target: dyTarget } : {});
      this.assertReady(platform, plan);
      const status = await this.status(id, true, game.dir);
      if (!status.installed && !platform.toolOptional) throw new UserError(`还没有安装${platform.toolName}。`, 'NO_TOOL');
      const buildId = `${new Date(this.now()).toISOString().replace(/\D/g, '').slice(0, 14)}-${crypto.randomBytes(3).toString('hex')}`;
      const dir = this.buildDir(game, id, buildId);
      let target;
      if (platform.packageKind === 'zip') {
        const name = title.replace(/[\\/:*?"<>|\u0000-\u001f.]/g, ' ').trim().replace(/\s+/g, '-').slice(0, 40) || 'game';
        target = path.join(dir, `${name}.zip`);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(target, createZip(plan.files));
      } else {
        target = path.join(dir, platform.packageFolder || 'game');
        F.writeTree(target, plan.files);
        for (const name of platform.stateFiles) V.loadState(game, id, target, name);
      }
      const unpackedBytes = C.totalBytes(plan.files);
      const zipBytes = platform.packageKind === 'zip'
        ? fs.statSync(target).size
        : platform.id === 'douyin' ? createZip(plan.files).length : null;
      const build = {
        id: buildId, kind: platform.packageKind, path: target, sourceHash: plan.sourceHash, contentHash: plan.packageHash,
        bytes: zipBytes ?? unpackedBytes, unpackedBytes, ...(zipBytes != null ? { zipBytes } : {}), ...(dyTarget ? { target: dyTarget } : {}), files: plan.files.size, createdAt: new Date(this.now()).toISOString(),
      };
      build.hash = this.packageHash(build);
      const issues = platform.packageChecks?.(build, plan.files, dyTarget ? { target: dyTarget } : undefined) || [];
      if (!errorsIn(issues).length && platform.verify) {
        const verified = await platform.verify({ tool: status.tool, pkg: build, cwd: game.dir, ...(dyTarget ? { target: dyTarget } : {}) });
        issues.push(...verified.issues);
        const verifiedDirect = platform.toolOptional ? Boolean(verified.direct) : verified.direct !== false;
        build.direct = Boolean(verifiedDirect && errorsIn(issues).length === 0 && status.installed && status.loggedIn === true && !status.blocked);
        if(id==='taptap') build.snapshot=Play.snap(verified.snapshot);
        if (verified.pcPackagePath) build.pcPackagePath = verified.pcPackagePath;
        if (verified.mobilePackagePath) build.mobilePackagePath = verified.mobilePackagePath;
        build.verification = verified.verification || 'unconfirmed';
        if (verified.needsUpgrade) build.needsUpgrade = true;
      } else if (!errorsIn(issues).length && !platform.toolOptional) {
        build.direct = Boolean(status.installed && status.loggedIn === true && !status.blocked);
      }
      if (this.packageHash(build) !== build.hash) build.hash = this.packageHash(build);
      build.issues = issues;
      this.versions(game).save(F.readTree(game.root), '', this.now());
      const stale = this.updateRecord(game, id, (item) => {
        const previous = item.build;
        item.build = build;
        return previous;
      });
      if (stale) F.removeOwned(this.buildDir(game, id, stale.id), path.join(this.home, 'builds'));
      return {
        ok: errorsIn(issues).length === 0,
        gameTitle: title,
        issues,
        bytes: build.bytes,
        unpackedBytes: build.unpackedBytes,
        ...(build.zipBytes != null ? { zipBytes: build.zipBytes } : {}),
        ...(build.target ? { target: build.target } : {}),
        ...(build.pcPackagePath ? { pcPackagePath: build.pcPackagePath } : {}),
        ...(build.needsUpgrade ? { needsUpgrade: true } : {}),
        files: build.files,
        verification: build.verification || null,
        direct: Boolean(build.direct),
        notes: plan.notes,
      };
    } finally {
      this.building.delete(lock);
    }
  }

  assertReady(platform, plan) {
    if (plan.working) throw new UserError('Cindy 对这个平台的修改还没保存。', 'WORKING');
    if (plan.conflicts.length) throw Object.assign(new UserError('游戏改过的地方和平台改动有冲突，请先让 Cindy 合并。', 'CONFLICT'), { data: { conflicts: plan.conflicts } });
    const errors = errorsIn(plan.issues);
    if (errors.length) throw Object.assign(new UserError(`还有 ${errors.length} 个问题要先解决。`, 'HAS_ERRORS'), { data: { issues: plan.issues } });
  }

  freshBuild(game, platform, plan) {
    if(plan.working||plan.conflicts.length)return null;
    const build = this.record(game).platforms[platform.id]?.build;
    if (!build) return null;
    if (platform.id === 'douyin' && (build.target || 'mobile') !== (plan.target || 'mobile')) return null;
    const buildErrors = errorsIn(build.issues || []);
    if (buildErrors.length && buildErrors.every(isCliUpdateError)) return null;
    return build.sourceHash === plan.sourceHash && build.contentHash === plan.packageHash ? build : null;
  }

  attempts(game, id) { return this.record(game).platforms[id]?.attempts || []; }

  unknownAttempt(attempts = []) {
    return attempts.findLast((attempt) => attempt.state === 'unknown');
  }

  doneStep(game, id, step, build, key) {
    return this.attempts(game, id).filter((a) => a.step === step && a.buildId === build.id && a.settings === key && a.state === 'done').pop();
  }

  async prepareAction(session, id, stepId, gameKey) {
    if (id==='itch') throw new UserError('请通过对话卡片核对频道后上传。','BAD_STEP');
    const game = this.requireGame(session, gameKey);
    const platform = this.platform(id);
    this.forget(game, id);
    const plan = this.analyse(game, id);
    this.assertReady(platform, plan);
    const build = this.freshBuild(game, platform, plan);
    if (!build) throw new UserError('游戏或平台设置改过了，请重新打包。', 'STALE');
    if (errorsIn(build.issues || []).length) throw new UserError('这个安装包没有通过检查。', 'HAS_ERRORS');
    if (this.packageHash(build) !== build.hash) throw new UserError('安装包被改动过，请重新打包。', 'TAMPERED');
    if (id==='taptap') this.play.assertPublishable(game);
    const knownStep = platform.steps({ build: { direct: true } }).find((s) => s.id === stepId);
    if (!knownStep || knownStep.local) throw new UserError('没有这个步骤。', 'BAD_STEP');
    const status = await this.status(id, true, game.dir);
    if (!status.installed) throw new UserError(`还没有安装${platform.toolName}。`, 'NO_TOOL');
    if (status.blocked) throw new UserError(status.blocked.text, 'BLOCKED');
    if (status.termsRequired) throw new UserError(status.detail || '还没有接受 TapTap Play 创作者条款。请在“我的社区游戏”里亲自阅读并接受，再回来发布。', 'TERMS_REQUIRED');
    if (status.loggedIn !== true) throw new UserError(status.loggedIn === false ? `还没有登录${platform.name}。` : `查不到${platform.name}的登录状态，请稍后再试。`, 'NO_LOGIN');
    const step = platform.steps({ build }).find((s) => s.id === stepId);
    if (!step || step.local) throw new UserError('当前安装包尚未启用官方直传，请先重新打包并检查。', 'STALE');
    const { config, title, key } = this.settings(game, platform);
    const attempts = this.attempts(game, id);
    if (this.running.has(`${game.key}/${id}`)) throw new UserError('正在上传，请等它结束。', 'BUSY');
    if (this.unknownAttempt(attempts)) throw new UserError('上一次的结果还不确定，请先去平台后台看看。', 'UNKNOWN_RESULT');
    if (this.doneStep(game, id, stepId, build, key)) throw new UserError('这一版已经发过了，不用重复上传。', 'DUPLICATE');
    if (step.needs && !this.doneStep(game, id, step.needs, build, key)) throw new UserError(step.needs === 'upload' ? '请先上传调试包并真机验收后再投稿。' : '请先生成预览并看一遍。', 'NEEDS_PREVIEW');
    if(platform.supportsVisibility&&!platform.supportsVisibility(config,status.info))throw new UserError('当前 Toy 工具无法确认所选可见范围，请更新工具或在官方后台操作。','VISIBILITY');
    const account = status.account || '当前登录账号';
    const bound = platform.stateFiles.some((name) => {
      const state = [path.join(V.platformDir(game, id), 'state', name), path.join(build.path, name)].find((file) => fs.existsSync(file));
      return Boolean(state && F.readJson(state, {}).game);
    });
    let playState;
    if (id==='taptap') {
      const work=Play.binding(game);
      const remote=work ? await Play.readRemote(status.tool,work,{review:false}) : null;
      if(remote?.behind) throw new UserError('线上版本已更新，请先在评审页同步 Play 版本。','STALE_BASE');
      if(build.snapshot && remote?.community===build.snapshot) throw new UserError('这一版已经公开，请在评审页单独申请推荐。','DUPLICATE');
      if (config.submitReview==='review' && remote?.active && !remote.reviewSnapshot) throw new UserError('暂时无法核实原送审版，请先刷新评审状态。','NO_REVIEW');
      playState={session,replace:config.submitReview==='review' && remote?.active ? remote.reviewSnapshot : null,accountKey:Play.accountKey(status),workId:work?.id,binding:work?.fingerprint,remote:remote?Play.transition(remote):null};
    }
    const uploads = attempts.filter((a) => a.step === stepId && a.state === 'done').length;
    const ticket = crypto.randomBytes(16).toString('hex');
    this.tickets.clear();
    this.tickets.set(ticket, { game: game.key, playState, id, stepId, buildId: build.id, key, account, accountId: status.accountId ?? null, expires: this.now() + TICKET_TTL });
    const shown = title.length > 24 ? `${title.slice(0, 24)}…` : title;
    const confirm = step.confirm({ account, config, title: shown, bound:playState?!!playState.workId:bound, uploads });
    if (playState) {
      if (playState.workId) confirm.body+='\n作品编号：'+playState.workId;
      if (build.snapshot) confirm.body+='\n待发布版本：'+build.snapshot;
      if (playState.replace) {
        confirm.body+='\n将用新版本替换正在评审的 '+playState.replace+'。';
        confirm.confirmText='公开并替换送审版';
      }
    }
    return {ticket,confirm};
  }

  async runAction(session, ticketId, { openBrowser = false } = {}) {
    const ticket = this.tickets.get(ticketId);
    this.tickets.delete(ticketId);
    const game = this.requireGame(session);
    if (!ticket || ticket.game !== game.key || ticket.expires < this.now()) throw new UserError('确认已过期，请再点一次。', 'EXPIRED');
    const { id, stepId } = ticket;
    const platform = this.platform(id);
    const lock = `${game.key}/${id}`;
    if (this.running.has(lock)) throw new UserError('正在上传，请等它结束。', 'BUSY');
    const pendingStatus = this.statuses.get(this.statusKey(id, game.dir))?.promise;
    if (pendingStatus) await pendingStatus;
    const status = await this.status(id, true, game.dir);
    if (status.blocked) throw new UserError(status.blocked.text, 'BLOCKED');
    if (!status.tool || status.loggedIn !== true || (status.accountId ?? null) !== ticket.accountId
        || (status.account || '当前登录账号') !== ticket.account) {
      throw new UserError('登录账号变了，没有上传。请再确认一次。', 'ACCOUNT_CHANGED');
    }
    this.requireGame(session, game.key);
    if (id==='taptap') {
      const stamp=ticket.playState;
      const bound=Play.binding(game);
      if (session!==stamp.session || Play.accountKey(status)!==stamp.accountKey || bound?.fingerprint!==stamp.binding) throw new UserError('Play 账号或作品已变化。','STALE');
      const remote=bound ? await Play.readRemote(status.tool,bound,{review:false}) : null;
      this.requireGame(session,game.key);
      this.play.assertPublishable(game);
      if((remote?Play.transition(remote):null)!==stamp.remote || Play.binding(game)?.fingerprint!==stamp.binding) throw new UserError('Play 版本已变化，请重新确认。','STALE');
    }
    this.forget(game, id);
    const plan = this.analyse(game, id);
    this.assertReady(platform, plan);
    const build = this.freshBuild(game, platform, plan);
    const { config, title, key } = this.settings(game, platform);
    if (ticket.expires < this.now() || !build || build.id !== ticket.buildId || key !== ticket.key || this.packageHash(build) !== build.hash) {
      throw new UserError('确认之后内容又变了，没有上传。请重新打包。', 'STALE');
    }
    if (this.unknownAttempt(this.attempts(game, id))) throw new UserError('请先核对上一次上传结果。', 'UNKNOWN_RESULT');
    if (this.doneStep(game, id, stepId, build, key)) throw new UserError('这一版已经发过了，不用重复上传。', 'DUPLICATE');
    if (this.running.has(lock) || this.building.has(lock)) throw new UserError('请等当前操作结束。', 'BUSY');
    if(platform.supportsVisibility&&!platform.supportsVisibility(config,status.info))throw new UserError('当前 Toy 工具无法确认可见范围，已停止上传。','VISIBILITY');
    const step = platform.steps({ build }).find((s) => s.id === stepId);
    const attemptId = crypto.randomBytes(8).toString('hex');
    this.updateRecord(game, id, (item) => item.attempts.push({
      ...(ticket.playState ? {accountKey:ticket.playState.accountKey,workId:ticket.playState.workId,snapshot:build.snapshot}:{}),
      id: attemptId, step: stepId, buildId: build.id, digest: build.contentHash, settings: key, account: ticket.account, state: 'running', startedAt: new Date(this.now()).toISOString(),
    }));
    if (platform.stateFiles.length) for (const name of platform.stateFiles) V.loadState(game, id, build.path, name);
    const coverPath = this.materialFile(game, id, 'cover');
    const pcCoverPath = this.materialFile(game, id, 'pc_cover');
    const iconPath = this.materialFile(game, id, 'icon');
    const command = step.command({ config, pkg: build, title, info: status.info, cwd: game.dir, coverPath, pcCoverPath, iconPath });
    const job = this.execute({ game, platform, step, build, attemptId, command, tool: status.tool, openBrowser });
    this.running.set(lock, { step: stepId, label: step.label, since: this.now(), job });
    job.finally(() => this.running.delete(lock));
    return { started: true };
  }

  async execute({ game, platform, step, build, attemptId, command, tool, openBrowser = false }) {
    let outcome;
    try {
      let result = await T.run(tool, command.args, { cwd: command.cwd, timeoutMs: command.timeoutMs });
      if (platform.id === 'douyin' && platform.isSelfUpdated?.(result)) {
        result = await T.run(tool, command.args, { cwd: command.cwd, timeoutMs: command.timeoutMs });
      }
      outcome = this.judge(platform, step, result);
    } catch (error) {
      outcome = { state: 'unknown', message: `上传过程出错，不确定平台有没有收到。${T.redact(error.message).slice(0, 160)}` };
    }
    for (const name of platform.stateFiles) V.saveState(game, platform.id, build.path, name);
    if (outcome.receipt?.workId) V.updateConfig(game, platform.id, { workId: outcome.receipt.workId });
    const { key } = this.settings(game, platform);
    this.updateRecord(game, platform.id, (item) => {
      const attempt = item.attempts.find((a) => a.id === attemptId);
      Object.assign(attempt, outcome, { endedAt: new Date(this.now()).toISOString() });
      if (outcome.state === 'done') for (const a of item.attempts) if (a.buildId === build.id && a.state === 'done') a.settings = key;
    });
    if (outcome.login) this.statuses.delete(this.statusKey(platform.id, game.dir));
    if (openBrowser && platform.id === 'douyin' && step.id === 'publish' && outcome.state === 'done') {
      const publishUrl = validateOAuthUrl('douyin', outcome.receipt?.url);
      if (publishUrl) this.openUrl(publishUrl);
    }
    return outcome;
  }

  judge(platform, step, result) {
    const okCode = step.acceptCodes ? step.acceptCodes.includes(result.code) : result.code === 0;
    const receipt = okCode ? step.receipt(result.json, result.code) : null;
    if (receipt) return { state: 'done', receipt, message: receipt.summary };
    if (result.spawnError) return { state: 'failed', message: `没能启动${platform.toolName}，没有上传。` };
    const message = T.messageOf(result);
    if (T.hasUncertainError(result.json)) {
      return { state: 'unknown', message: `上传中断，不确定平台有没有收到。${message}` };
    }
    const login = platform.loginPattern.test(`${message} ${result.json?.error || ''}`) || (platform.loginExit && result.code === platform.loginExit);
    if (login && !result.timedOut) return { state: 'failed', login: true, message: '登录已失效，没有上传。请重新登录。' };
    const known = step.explain?.(result.json);
    if (known) return { state: 'failed', message: known, fix: step.fix?.(result.json) };
    if (result.timedOut) return { state: 'unknown', message: '等了 12 分钟还没有结果，不确定平台有没有收到。' };
    if (result.code === 0) return { state: 'unknown', message: '官方工具没有返回完整结果，不确定平台有没有收到。' };
    const kind = T.failureKind(result);
    return kind === 'unknown'
      ? { state: 'unknown', message: `上传中断，不确定平台有没有收到。${message}` }
      : { state: 'failed', message: message || '官方工具没有说明原因。' };
  }

  resolveUnknown(session, id, succeeded, gameKey) {
    const game = this.requireGame(session,gameKey);
    return this.updateRecord(game, id, (item) => {
      const last = this.unknownAttempt(item.attempts);
      if (!last) return { ok: false };
      last.resolvedByUser = true;
      if(id==='itch')last.endedAt=new Date(this.now()).toISOString();
      last.state = succeeded ? 'done' : 'failed';
      last.message = succeeded ? '你已在平台后台确认上传成功。' : '你已在平台后台确认没有上传成功。';
      if (succeeded) last.receipt = { manual: true, summary: last.message };
      return { ok: true };
    });
  }

  async followUp(session, id) {
    const game = this.requireGame(session);
    const platform = this.platform(id);
    const item = this.record(game).platforms[id];
    const last = item?.attempts?.at(-1);
    if (id !== 'taptap' || !last?.receipt?.pending || !item.build) return { ok: false };
    const status = await this.status(id,true,game.dir);
    if (last.accountKey && last.accountKey!==Play.accountKey(status)) throw new UserError('请切回上传时的账号。','ACCOUNT_CHANGED');
    const result = await T.run(status.tool, ['status', item.build.path, '--json'], { timeoutMs: 60_000 });
    if (!Play.good(result) || last.workId && last.workId!==result.json.game?.id) return {ok:false};
    const community = result.json?.game?.community;
    const state = F.readJson(path.join(item.build.path, platform.stateFiles[0]), {});
    const expected=last.snapshot || last.receipt.snapshot || state.pending || state.base;
    if (community?.url && community.snapshot && expected===community.snapshot) {
      this.updateRecord(game, id, (record) => {
        const attempt = record.attempts.find((a) => a.id === last.id);
        attempt.receipt = { ...attempt.receipt, pending:false, snapshot:community.snapshot, url:community.url, summary: '大家已经可以玩到这一版。' };
        attempt.message = attempt.receipt.summary;
      });
    }
    V.saveState(game, id, item.build.path, platform.stateFiles[0]);
    return { ok: true };
  }

  exportLocalZip(session, id, gameKey, digest, { requireDigest = false, target: rawTarget } = {}) {
    if (requireDigest && (!gameKey || !digest)) throw new UserError('请从当前 Toy 版本重新导出。', 'STALE');
    const game = this.requireGame(session, gameKey);
    const platform = this.platform(id);
    if (this.running.has(game.key + '/' + id) || this.building.has(game.key + '/' + id)) throw new UserError('请等当前操作结束。', 'BUSY');
    if (this.unknownAttempt(this.attempts(game, id))) throw new UserError('请先核对上一次上传结果。', 'UNKNOWN_RESULT');
    this.forget(game, id);
    const dyTarget = id === 'douyin' ? platform.normalizeTarget(rawTarget || V.readConfig(game).platforms?.douyin?.target) : null;
    const plan = this.analyse(game, id, dyTarget ? { target: dyTarget } : {});
    this.assertReady(platform, plan);
    if (digest && plan.packageHash !== digest) throw new UserError('当前内容有变化，请刷新后重新导出。', 'STALE');
    const archive = createZip(plan.files);
    if (id === 'douyin') {
      const limitBytes = dyTarget === 'pc' ? 200 * C.MB : 50_000_000;
      if (archive.length >= limitBytes) {
        throw new UserError(dyTarget === 'pc' ? '压缩包达到或超过抖音小站 PC 端 200 MiB 上限。' : '压缩包达到或超过抖音小站 50 MB 上限。', 'HAS_ERRORS');
      }
    }
    const folder = path.join(V.publishDir(game), 'exports');
    fs.mkdirSync(folder, { recursive: true });
    const token = crypto.randomBytes(8).toString('hex');
    const { title } = this.settings(game, platform);
    const safeTitle = title.replace(/[\\/:*?"<>|\u0000-\u001f.]/g, ' ').trim().replace(/\s+/g, '-').slice(0, 40) || 'game';
    const basePrefix = platform.exportPrefix || 'Toy';
    const prefix = id === 'douyin' && dyTarget === 'pc' ? `${basePrefix}-PC` : basePrefix;
    const target = path.join(folder, `${prefix}-${safeTitle}.zip`);
    const tmp = path.join(folder, `.${prefix}-${token.slice(0, 8)}.tmp`);
    fs.writeFileSync(tmp, archive);
    fs.renameSync(tmp, target);
    const build = this.freshBuild(game, platform, plan);
    this.updateRecord(game, id, (item) => item.attempts.push({
      id: token, step: 'export', ...(build ? { buildId: build.id } : {}), digest: plan.packageHash, settings: this.settings(game, platform).key, state: 'done',
      startedAt: new Date(this.now()).toISOString(), receipt: { file: target, summary: platform.exportSummary || '已导出本机 ZIP，未上传。请在 Toy 后台选择访问范围。' },
    }));
    this.open(target);
    return { file: target, bytes: archive.length, ...(dyTarget ? { target: dyTarget } : {}) };
  }

  exportToy(session, gameKey, digest) {
    return this.exportLocalZip(session, 'bilibili', gameKey, digest, { requireDigest: true });
  }

  exportPackage(session, id, gameKey, digest) {
    if (id === 'bilibili') return this.exportToy(session, gameKey, digest);
    if (id === 'itch') return this.exportLocalZip(session, id, gameKey, digest);
    if (id === 'douyin') return this.exportLocalZip(session, 'douyin', gameKey, digest);
    const game = this.requireGame(session, gameKey);
    const platform = this.platform(id);
    this.forget(game, id);
    const plan = this.analyse(game, id);
    this.assertReady(platform, plan);
    const build = this.freshBuild(game, platform, plan);
    if (!build || build.kind !== 'zip' || this.packageHash(build) !== build.hash) throw new UserError('请重新打包后再导出。', 'STALE');
    if (errorsIn(build.issues || []).length) throw new UserError('这个安装包没有通过检查。', 'HAS_ERRORS');
    const target = path.join(V.publishDir(game), 'exports', `${platform.name}-${path.basename(build.path)}`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(build.path, target);
    const { key } = this.settings(game, platform);
    this.updateRecord(game, id, (item) => item.attempts.push({
      id: crypto.randomBytes(8).toString('hex'), step: 'export', buildId: build.id, digest: build.contentHash, settings: key, state: 'done',
      startedAt: new Date(this.now()).toISOString(), receipt: { file: target, summary: '到小红书后台导入这个 ZIP，填好资料后提交。' },
    }));
    this.open(target);
    return { file: target, bytes: build.bytes };
  }

  async publishSession(session, { platform: id, step, title, visibility, workId, submitForReview, target, version, firstScreen, exportOnly, gameKey } = {}, prepareOnly = false) {
    const game = this.requireGame(session,gameKey);
    const platform = this.platform(id);
    if (id==='itch') {
      if (!exportOnly && step!=='export') throw new UserError('请在对话卡片中核对作品。','BAD_STEP');
      return {ok:true,mode:'export',platform:id,...this.exportLocalZip(session,id,game.key),consoleUrl:platform.consoleUrl,message:platform.exportSummary};
    }
    const patch = {};
    if (typeof title === 'string' && title.trim()) patch.title = title;
    if (typeof visibility === 'string' && visibility.trim()) patch.visibility = visibility;
    if (typeof workId === 'string' && workId.trim()) patch.workId = workId;
    if (id === 'douyin' && typeof target === 'string' && target.trim()) patch.target = target.trim();
    if (id === 'taptap' && typeof submitForReview === 'boolean') patch.submitReview = submitForReview ? 'review' : 'community';
    if (Object.keys(patch).length) this.saveSettings(session, id, patch);
    if (id === 'douyin' && step === 'style-check') {
      return this.douyinStyleCheck(session, { workId, target, version, firstScreen });
    }
    if (exportOnly || step === 'export') {
      if (id === 'bilibili') {
        this.forget(game, id);
        const plan = this.analyse(game, id);
        const exported = this.exportToy(session, game.key, plan.packageHash);
        return { ok: true, mode: 'export', platform: id, ...exported, consoleUrl: 'https://www.bilibili.com/toy/publish', message: '已导出 Toy ZIP 到本机。' };
      }
      if (id === 'douyin') {
        this.forget(game, id);
        const dyTarget = platform.normalizeTarget(target || V.readConfig(game).platforms?.douyin?.target);
        const plan = this.analyse(game, id, { target: dyTarget });
        if (dyTarget === 'pc' || dyTarget === 'both') {
          this.assertReady(platform, plan);
          let b = this.freshBuild(game, platform, plan);
          const st = await this.status('douyin', true, game.dir);
          if (st.installed && st.loggedIn === true && !st.blocked && (!b || !b.pcPackagePath || !fs.existsSync(b.pcPackagePath))) {
            const built = await this.build(session, 'douyin', game.key, { target: dyTarget });
            if (!built.ok) throw Object.assign(new UserError(`打包检查未通过：${errorsIn(built.issues).map((i) => i.title).join('；')}`, 'HAS_ERRORS'), { data: { issues: built.issues } });
            b = this.freshBuild(game, platform, this.analyse(game, id, { target: dyTarget }));
          }
          if (b?.pcPackagePath && fs.existsSync(b.pcPackagePath)) {
            const folder = path.join(V.publishDir(game), 'exports');
            fs.mkdirSync(folder, { recursive: true });
            const safeTitle = this.settings(game, platform).title.replace(/[\\/:*?"<>|\u0000-\u001f.]/g, ' ').trim().replace(/\s+/g, '-').slice(0, 40) || 'game';
            const pcOut = path.join(folder, `Douyin-PC-${safeTitle}.zip`);
            fs.copyFileSync(b.pcPackagePath, pcOut);
            let mobileOut = null;
            if (dyTarget === 'both') {
              if (b.mobilePackagePath && fs.existsSync(b.mobilePackagePath)) {
                mobileOut = path.join(folder, `Douyin-${safeTitle}.zip`);
                fs.copyFileSync(b.mobilePackagePath, mobileOut);
              } else {
                mobileOut = this.exportLocalZip(session, 'douyin', game.key, plan.packageHash).file;
              }
            }
            const summary = dyTarget === 'both'
              ? '已导出抖音小站 PC 源包与移动端 ZIP 到本机，可直接前往抖音小站门户手动上传。'
              : '已通过官方 pack-pc 校验并导出抖音小站 PC 源包 ZIP 到本机，可直接前往抖音小站门户手动上传。';
            this.updateRecord(game, id, (item) => item.attempts.push({
              id: crypto.randomBytes(8).toString('hex'),
              step: 'export',
              buildId: b.id,
              digest: plan.packageHash,
              settings: this.settings(game, platform).key,
              state: 'done',
              startedAt: new Date(this.now()).toISOString(),
              receipt: { file: pcOut, summary },
            }));
            this.open(pcOut);
            return {
              ok: true, mode: 'export', platform: id, target: dyTarget,
              file: pcOut, bytes: fs.statSync(pcOut).size,
              ...(mobileOut ? { mobileFile: mobileOut } : {}),
              consoleUrl: platform.consoleUrl,
              message: summary,
            };
          }
        }
        const exported = this.exportLocalZip(session, 'douyin', game.key, plan.packageHash, { target: dyTarget });
        return { ok: true, mode: 'export', platform: id, target: dyTarget, ...exported, consoleUrl: platform.consoleUrl, message: dyTarget === 'pc' ? '已导出抖音小站 PC 端合规 ZIP 到本机，可直接前往抖音小站门户手动上传。' : '已导出抖音小站合规 ZIP 到本机，可直接前往抖音小站门户手动上传。' };
      }
      if (id !== 'xiaohongshu') throw new UserError(`${platform.name}不支持导出本地 ZIP。`, 'BAD_STEP');
      this.forget(game, id);
      const plan = this.analyse(game, id);
      if (!this.freshBuild(game, platform, plan)) {
        const built = await this.build(session, id, game.key);
        if (!built.ok) throw Object.assign(new UserError(`打包检查未通过：${errorsIn(built.issues).map((i) => i.title).join('；')}`, 'HAS_ERRORS'), { data: { issues: built.issues } });
      }
      const exported = this.exportPackage(session, id, game.key);
      return { ok: true, mode: 'export', platform: id, ...exported, consoleUrl: platform.consoleUrl, message: '已导出小红书合规 ZIP 到本机，可直接前往创作服务平台导入。' };
    }
    this.forget(game, id);
    let plan = this.analyse(game, id);
    let build = this.freshBuild(game, platform, plan);
    let optStatus = platform.toolOptional ? await this.status(id, true, game.dir) : null;
    if (!build || errorsIn(build.issues || []).length || this.packageHash(build) !== build.hash || (platform.toolOptional && !build.direct && optStatus?.installed && optStatus?.loggedIn === true && !optStatus?.blocked)) {
      const built = await this.build(session, id, game.key);
      if (!built.ok) throw Object.assign(new UserError(`打包检查未通过：${errorsIn(built.issues).map((i) => i.title).join('；')}`, 'HAS_ERRORS'), { data: { issues: built.issues } });
      plan = this.analyse(game, id);
      build = this.freshBuild(game, platform, plan);
      if (platform.toolOptional) optStatus = this.statuses.get(this.statusKey(id, game.dir))?.value || optStatus;
    }
    const { key } = this.settings(game, platform);
    const canDirect = !platform.toolOptional || Boolean(build.direct && optStatus?.installed && optStatus?.loggedIn === true && !optStatus?.blocked);
    const remoteSteps = platform.steps({ build: canDirect ? build : { ...build, direct: false } }).filter((s) => !s.local);
    let stepId = step;
    if (!stepId || (stepId === 'upload' && !remoteSteps.length)) {
      if (id === 'xiaohongshu' && !remoteSteps.length) {
        const exported = this.exportPackage(session, id, game.key);
        const status = optStatus || await this.status(id, true, game.dir);
        let reason = 'direct-unavailable';
        let message = status.detail || '小红书官方工具当前无法直传，已自动检查并导出合规 ZIP 到本机，请前往创作服务平台导入。';
        if (!status.installed) {
          reason = 'no-tool';
          message = '未检测到小红书官方 CLI（redminitool），已自动检查并导出合规 ZIP 到本机。请前往创作服务平台导入，或征得同意后安装 @skillbuilder/minitool-cli 开启 CLI 直传。';
        } else if (status.cliWindowsFchmod) {
          reason = 'cli-windows-fchmod';
          message = status.detail;
        } else if (status.agentManagement === 'off') {
          reason = 'agent-management-off';
          message = '已检测到小红书官方 CLI（redminitool），但当前项目未开启 Agent 托管，暂不能直传。已自动导出合规 ZIP 到本机；如需 CLI 直传，征得用户同意后在项目目录运行 redminitool agent-management on 开启，完成登录后再重试。';
        } else if (status.loggedIn === false) {
          reason = 'not-logged-in';
          message = '小红书官方 CLI 已开启托管但尚未登录，已自动导出合规 ZIP 到本机。如需 CLI 直传，请运行 redminitool login 完成一次扫码登录后重试。';
        }
        return {
          ok: true,
          mode: 'export',
          platform: id,
          reason,
          toolInstalled: Boolean(status.installed),
          agentManagement: status.agentManagement || null,
          ...exported,
          consoleUrl: platform.consoleUrl,
          message,
        };
      }
      if (id === 'douyin' && !remoteSteps.length) {
        const exported = this.exportLocalZip(session, 'douyin', game.key);
        const status = optStatus || await this.status(id, true, game.dir);
        let reason = 'direct-unavailable';
        let message = status.detail || '抖音小站官方工具当前无法直传，已自动检查并导出合规 ZIP 到本机，请前往抖音小站门户手动上传。';
        if (!status.installed) {
          reason = 'no-tool';
          message = '未检测到抖音小站官方 CLI（douyin-interact-bridge-cli），已自动检查并导出合规 ZIP 到本机。可前往抖音小站门户手动上传，或直接在对话卡片确认一键安装官方工具开启直传。';
        } else if (status.needsUpgrade || build?.needsUpgrade) {
          reason = 'needs-upgrade';
          message = status.detail || '抖音小站官方 CLI 版本过低或组件未同步，已自动导出合规 ZIP 到本机；也可直接在对话卡片点击「一键升级官方工具」。';
        } else if (status.blocked) {
          reason = 'not-whitelisted';
          message = status.blocked.text;
        } else if (status.loggedIn === false) {
          reason = 'not-logged-in';
          message = '抖音小站官方 CLI 已安装但尚未登录，已自动导出合规 ZIP 到本机。也可直接在对话卡片点击「前往官方授权登录」完成扫码后再直传。';
        }
        return {
          ok: true,
          mode: 'export',
          platform: id,
          reason,
          toolInstalled: Boolean(status.installed),
          ...(status.blocked ? { applyUrl: platform.applyUrl } : {}),
          ...exported,
          consoleUrl: platform.consoleUrl,
          message,
        };
      }
      if (!stepId) {
        const nextRemote = remoteSteps.find((s) => !this.doneStep(game, id, s.id, build, key));
        stepId = nextRemote?.id || remoteSteps.at(-1)?.id;
      }
    }
    if (!stepId) throw new UserError('当前没有可执行的上传步骤。', 'BAD_STEP');
    const prepared = await this.prepareAction(session, id, stepId, game.key);
    if (prepareOnly) return prepared;
    return this.finishPublication(session, prepared.ticket);
  }

  async finishPublication(session, ticket) {
    const game = this.requireGame(session);
    const pending = this.tickets.get(ticket);
    if (!pending) throw new UserError('确认已过期，请重新检查。','EXPIRED');
    const { id, stepId } = pending;
    const platform = this.platform(id);
    await this.runAction(session, ticket);
    const lock = `${game.key}/${id}`;
    const running = this.running.get(lock);
    let outcome = null;
    if (running?.job) {
      let timer;
      outcome = await Promise.race([
        running.job,
        new Promise((resolve) => { timer = setTimeout(() => resolve(null), 105_000); timer.unref?.(); }),
      ]);
      clearTimeout(timer);
    } else {
      outcome = this.attempts(game, id).at(-1) || null;
    }
    const currentView = this.view(game, platform);
    if (!outcome) {
      return { ok: true, mode: 'upload', platform: id, step: stepId, state: 'running', execution: 'unknown', message: '仍在上传中，稍后调用 get_publish_status 查看结果。', consoleUrl: platform.consoleUrl || null, next: currentView.next };
    }
    const dyStyle = outcome.receipt?.styleChecks || null;
    const dyNeedStyle = Boolean(id === 'douyin' && stepId === 'upload' && outcome.state === 'done' && (dyStyle?.status === 'pending' || dyStyle?.screenshotError));
    return {
      ok: outcome.state === 'done',
      mode: 'upload',
      platform: id,
      step: stepId,
      state: outcome.state,
      execution: outcome.state === 'done' ? 'executed' : outcome.state === 'unknown' ? 'unknown' : 'not_executed',
      ...(id === 'taptap' ? { snapshot: outcome.receipt?.snapshot || null } : {}),
      ...(outcome.state === 'unknown' ? { code: 'UNKNOWN_RESULT' } : outcome.login ? { code: 'NO_LOGIN' } : outcome.fix === 'sync' ? { code: 'STALE_BASE', fix: 'sync' } : {}),
      url: outcome.receipt?.url || currentView.url || null,
      ...(outcome.receipt?.liveUrl ? { liveUrl: outcome.receipt.liveUrl } : {}),
      ...(outcome.receipt?.application ? { application: outcome.receipt.application } : {}),
      ...(outcome.receipt?.submittedForReview ? { submittedForReview: true } : {}),
      workId: outcome.receipt?.workId || currentView.workId || null,
      ...(outcome.receipt?.version ? { version: outcome.receipt.version } : {}),
      ...(dyStyle ? { styleChecks: dyStyle } : {}),
      ...(outcome.receipt?.coverUri ? { coverUri: outcome.receipt.coverUri } : {}),
      ...(outcome.receipt?.pcCoverUri ? { pcCoverUri: outcome.receipt.pcCoverUri } : {}),
      ...(outcome.receipt?.fileId ? { fileId: outcome.receipt.fileId } : {}),
      pending: Boolean(outcome.receipt?.pending),
      summary: outcome.receipt?.summary || null,
      message: outcome.message || null,
      consoleUrl: platform.consoleUrl || null,
      ...(id === 'douyin' && stepId === 'upload' && outcome.state === 'done'
        ? {
          nextStepHint: dyNeedStyle
            ? '首屏样式审核仍在处理或自动截图未完成，可调用 publish_game({ platform: "douyin", step: "style-check" }) 续审（不重传包），或直接调 step: "status" 获取真机码并在投稿页补图。'
            : '可调用 publish_game({ platform: "douyin", step: "status" }) 获取云端处理进度与抖音 App 真机预览二维码；验收后调用 step: "publish" 打开投稿页。',
        }
        : {}),
      next: currentView.next,
    };
  }

  async platformStatus(session, id, gameKey) {
    const game = this.requireGame(session, gameKey);
    const platform = this.platform(id);
    if (id === 'taptap') return this.play.status(session, game.key);
    if (id === 'douyin') {
      const cloud = await this.douyinCloud(session, { qr: true, refresh: true });
      const v = this.view(game, platform);
      return {
        ok: cloud.state === 'ready',
        mode: 'status',
        platform: 'douyin',
        ...cloud,
        workId: cloud.taskId || v.workId || null,
        materials: v.materials,
        next: v.next,
        alternate: v.alternate || null,
      };
    }
    if (id === 'bilibili') {
      const cloud = await this.bilibiliCloud(session, { refresh: true });
      const v = this.view(game, platform);
      const latest = this.attempts(game, 'bilibili').at(-1) || null;
      return {
        ok: cloud.state === 'ready',
        mode: 'status',
        platform: 'bilibili',
        ...cloud,
        headline: v.headline,
        detail: v.detail || cloud.message || null,
        account: v.account || cloud.account || null,
        needsTool: v.needsTool,
        needsUpgrade: v.needsUpgrade,
        workId: v.workId || cloud.workId || null,
        url: cloud.currentWork?.url || v.url || null,
        materials: v.materials,
        latestAttempt: latest ? {
          step: latest.step,
          state: latest.state,
          at: latest.endedAt || latest.startedAt,
          message: latest.message || latest.receipt?.summary || '',
          url: latest.receipt?.url || null,
        } : null,
        next: v.next,
        alternate: v.alternate || null,
        consoleUrl: v.consoleUrl,
      };
    }
    throw new UserError('该平台请使用专属进度卡片查看状态。', 'BAD_STEP');
  }

  reveal(session, id) {
    const game = this.requireGame(session);
    const file = this.attempts(game, id).filter((a) => a.receipt?.file).at(-1)?.receipt.file;
    if (!file || !fs.existsSync(file)) throw new UserError('找不到导出的文件，请重新导出。');
    this.open(file);
    return { ok: true };
  }

  // The dashboard owns a platform copy. Never point Studio at another game's
  // directory or save work that was already open in a separate editing session.
  studioTarget(session, gameKey, save=false, onSaved) {
    if (!gameKey) throw new UserError('请重新选择作品。','NO_GAME');
    const game=this.requireGame(session,gameKey);
    this.play.guard(game);
    const lock=game.key+'/taptap';
    if(this.running.has(lock)||this.building.has(lock))throw new UserError('请等当前打包或发布结束。','BUSY');
    const work=V.workDir(game,'taptap');
    const marker=path.join(work,'.publisher-studio.json');
    const plan=this.analyse(game,'taptap');
    if(plan.conflicts.length || fs.existsSync(path.join(work,'.conflicts.json')))
      throw new UserError('请先处理 TapTap Play 平台版本冲突。','CONFLICT');
    if(save){
      if(!plan.working || F.readJson(marker,null)?.owner!==game.key)throw new UserError('这个版本不属于当前 Studio 编辑任务。','STALE');
      if(fs.existsSync(path.join(work,'.taptap-play','cover-draft.webp')))
        throw new UserError('请先在 Play Studio 的外观页应用或放弃封面草稿。','COVER_PENDING');
      const dir=fs.realpathSync(work);
      const result=this.saveEdit(session,'taptap');
      onSaved?.(dir);
      return result;
    }
    if(!plan.files.has('game.json'))throw new UserError('请先适配 TapTap Play，补齐 game.json。','NO_GAME');
    const target=this.startEdit(session,'taptap');
    if(target.conflicts.length)throw new UserError('请先处理 TapTap Play 平台版本冲突。','CONFLICT');
    if(!target.resumed)F.writeJson(marker,{owner:game.key});
    return {dir:target.dir, workdir:game.dir};
  }

  startEdit(session, id) {
    const game = this.requireGame(session);
    const platform = this.platform(id);
    if(id==='taptap') this.play.guard(game);
    const result = V.startWork(game, id, platform.stateFiles);
    this.forget(game, id);
    return { ...result, issues: this.analyse(game, id).issues, ...(platform.adaptationGuide ? { guide: platform.adaptationGuide } : {}) };
  }

  saveEdit(session, id) {
    const game = this.requireGame(session);
    const platform = this.platform(id);
    if(id==='taptap'){
      this.play.guard(game);
      if(this.play.record(game).mergePending) throw new UserError('请在评审页确认冲突已合并。','PLAY_CONFLICT');
    }
    const result = V.saveWork(game, id, platform.stateFiles);
    this.forget(game, id);
    return { ...result, issues: this.analyse(game, id).issues };
  }

  check(session, id, opts = {}) {
    const game = this.requireGame(session);
    this.forget(game, id || 'original');
    if (!id || id === 'original') {
      const files = this.previewOriginal(game);
      return { gameTitle: this.title(game), issues: C.commonChecks(files), bytes: C.totalBytes(files), files: files.size };
    }
    const platform = this.platform(id);
    const dyTarget = id === 'douyin' && typeof opts?.target === 'string' && opts.target.trim() ? platform.normalizeTarget(opts.target.trim()) : null;
    const plan = this.analyse(game, id, dyTarget ? { target: dyTarget } : {});
    const build=this.freshBuild(game,platform,plan);
    const issues=[...(build?.issues||[]),...plan.issues];
    const gameTitle = this.title(game, id);
    if (!plan.working && plan.conflicts.length) issues.unshift(C.issue('error', 'conflict', '游戏更新和平台改动有冲突', plan.conflicts.join('、')));
    const listingBrief=id==='itch'?require('./itch-listing.cjs').listingBrief(plan.files):undefined;
    return { gameTitle, issues, notes: plan.notes, bytes: C.totalBytes(plan.files), files: plan.files.size, ...(plan.working?{unsaved:true}:{}), ...(plan.target?{target:plan.target}:{}), ...(listingBrief?{listingBrief}:{}) };
  }

  prompt(session, id, task, issues) {
    const game = this.requireGame(session);
    const platform = id && id !== 'original' ? this.platform(id) : null;
    const list = Array.isArray(issues) && issues.length ? issues : platform ? this.check(session, id).issues : [];
    return cindyPrompt({ game, platform, task, issues: list, title: this.title(game) });
  }

  view(game, platform, snapshot) {
    const plan = this.analyse(game, platform.id, { snapshot });
    const cached = this.statuses.get(this.statusKey(platform.id, game.dir));
    const status = cached?.value;
    const lock = `${game.key}/${platform.id}`;
    const running = this.running.get(lock);
    const { config, fields, key } = this.settings(game, platform);
    const build = this.freshBuild(game, platform, plan);
    const attempts = this.attempts(game, platform.id);
    const last = this.unknownAttempt(attempts) || attempts.at(-1);
    const extra = platform.id === 'bilibili' || platform.supportsWorkId
      ? [{ key: 'workId', label: platform.id === 'douyin' ? '已有任务编号（更新未投稿作品时填）' : '已有作品编号（更新旧作品时填）', type: 'text', value: config.workId || '', max: 40 }]
      : [];
    const canDirect = platform.toolOptional
      ? Boolean(build?.direct && status?.installed && status?.loggedIn === true && !status?.blocked)
      : Boolean(build && errorsIn(build.issues || []).length === 0 && status?.installed && status?.loggedIn === true && !status?.blocked);
    const effectiveBuild = build ? { ...build, direct: canDirect } : null;
    const playWork = platform.id === 'taptap' ? this.workState(game) : null;
    const matchesPlay = attempt => {
      if (!playWork) return false;
      const workId = attempt.workId || attempt.receipt?.workId;
      if (workId) return workId === playWork.id;
      const snapshot = attempt.receipt?.snapshot || attempt.snapshot;
      return Boolean(snapshot && (snapshot === playWork.base || snapshot === playWork.pending));
    };
    const settled = (step) => {
      const attempt = build && this.doneStep(game, platform.id, step, build, key);
      return Boolean(attempt && !attempt.receipt?.pending && (platform.id !== 'taptap' || matchesPlay(attempt)));
    };
    const lastStep = platform.steps({ build: effectiveBuild || {} }).filter((s) => s.id !== 'upload').at(-1) || platform.steps({ build: effectiveBuild || {} }).at(-1);
    const adapted = !errorsIn(plan.issues).length && !plan.working && !plan.conflicts.length;
    const stages = [
      { label: '适配', done: adapted },
      { label: '打包', done: Boolean(build && !errorsIn(build.issues || []).length) },
      ...(platform.toolOptional ? [] : [{ label: '登录', done: status?.loggedIn === true && !status.blocked }]),
      { label: platform.id === 'douyin' && lastStep.id === 'publish' ? '打开投稿页' :
        lastStep.stageLabel || (lastStep.id === 'export' ? '导出' : lastStep.id === 'publish' ? '公开' : '送审'), done: settled(lastStep.id) },
    ];
    const playCover=platform.id==='taptap'?this.ownCover(game,plan.files):null;
    const deliveryStep = { bilibili: 'submit', taptap: 'publish', xiaohongshu: 'redSubmit', douyin: 'upload', itch: 'itchPush' }[platform.id];
    const uploaded = platform.id === 'itch' ? attempts.findLast(a => a.step === 'itchPush') : null;
    const red = platform.id === 'xiaohongshu' ? this.record(game).platforms.xiaohongshu?.red : null;
    const delivery = attempts.findLast(a => {
      if (a.step !== deliveryStep || a.state !== 'done' || !a.receipt || a.receipt.manual) return false;
      if (platform.id === 'taptap') return matchesPlay(a);
      if (platform.id === 'itch') return a.dest?.project === uploaded?.dest?.project && a.dest?.channel === uploaded?.dest?.channel;
      if (platform.id === 'xiaohongshu') return red && a.receipt.workId === red.appId && a.receipt.version === red.version;
      return Boolean(config.workId && a.receipt.workId === config.workId);
    });
    const publishedVersion = delivery?.receipt?.version ?? delivery?.dest?.version;
    const release = delivery ? {
      workId: delivery.receipt.workId || delivery.dest?.project || playWork?.id || null,
      ...(playWork && typeof delivery.receipt.snapshot === 'string' ? { snapshot: delivery.receipt.snapshot } : {}),
      version: ['string','number'].includes(typeof publishedVersion) ? String(publishedVersion).slice(0,64) : null,
      buildId: ['string','number'].includes(typeof delivery.receipt.buildId) ? String(delivery.receipt.buildId).slice(0,64) : null,
      changed: plan.working || (delivery.digest && plan.packageHash ? delivery.digest !== plan.packageHash : null),
    } : null;
    const lastDoneReceipt = delivery?.receipt;
    const platformUrl = (platform.id === 'taptap' ? (lastDoneReceipt?.url || playWork?.url) : null) || undefined;
    const liveUrl = platform.id === 'taptap' ? (lastDoneReceipt?.liveUrl || (playWork?.url && playWork.url !== platformUrl ? playWork.url : null)) : null;
    const application = platform.id === 'taptap' ? (lastDoneReceipt?.application || null) : null;
    const materials = platform.id === 'taptap'
      ? { cover: Boolean(playCover) }
      : platform.id === 'douyin'
        ? { cover: Boolean(this.materialFile(game, 'douyin', 'cover')), pcCover: Boolean(this.materialFile(game, 'douyin', 'pc_cover')) }
        : ['bilibili', 'xiaohongshu'].includes(platform.id)
          ? { cover: Boolean(this.materialFile(game, platform.id, 'cover')), icon: Boolean(this.materialFile(game, platform.id, 'icon')) }
          : undefined;
    const base = {
      ...(platform.id==='taptap'?{studioEditing:plan.working && F.readJson(path.join(V.workDir(game,'taptap'),'.publisher-studio.json'),null)?.owner===game.key,coverThumb:playCover?`${game.key}/play-cover/${F.sha(playCover).slice(0,12)}`:null}:{}),
      ...(platform.id==='douyin'?{target:platform.normalizeTarget(config.target)}:{}),
      ...(materials ? { materials } : {}),
      metrics:plan.metrics, digest:plan.packageHash, audit:[...(plan.conflicts.length?[C.issue('error','conflict','平台版本存在合并冲突',plan.conflicts.slice(0,6).join('、'))]:[]),...(build?.issues||[]),...plan.issues],
      stages, ...(release ? { release } : {}), size: C.totalBytes(plan.files), files: plan.files.size, workId: config.workId || playWork?.id || null, ...(platformUrl ? { url: platformUrl } : {}), ...(liveUrl ? { liveUrl } : {}), ...(application ? { application } : {}), needsTool: Boolean(status && !status.installed), needsUpgrade: Boolean(status?.needsUpgrade || build?.needsUpgrade), ...(status?.termsRequired ? { termsRequired: true } : {}),
      ...(status?.agentManagement ? { agentManagement: status.agentManagement } : {}),
      ...(platform.toolOptional && status?.blocked ? { applyLink: { url: status.blocked.url, label: status.blocked.label } } : {}),
      id: platform.id, name: platform.name, account: status?.account || null, fields: [...fields, ...extra], consoleUrl: platform.consoleUrl || null,
      notes: [...plan.notes, ...(plan.merged.length ? [`已自动合并 ${plan.merged.length} 个文件的新改动。`] : [])],
      build: effectiveBuild ? { verification: effectiveBuild.verification, direct: Boolean(effectiveBuild.direct), bytes: effectiveBuild.bytes, ...(effectiveBuild.unpackedBytes != null ? { unpackedBytes: effectiveBuild.unpackedBytes } : {}), files: effectiveBuild.files, createdAt: effectiveBuild.createdAt } : null,
      history: attempts.slice(-6).reverse().map((a) => ({
        stepId:a.step, digest:a.digest || null, current:!!build && a.buildId===build.id && a.settings===key,
        step: a.step==='redSubmit'?'小红书提审':a.step==='redPreview'?'小红书试玩':a.step==='export'?'导出 ZIP':platform.steps({ build: { direct: true } }).find((s) => s.id === a.step)?.label || a.step, state: a.state, at: a.endedAt || a.startedAt, message: a.message || a.receipt?.summary || '', url: a.receipt?.url || null,
      })),
    };
    const result = (tone, headline, next, more = {}) => ({ ...base, tone, headline, next, issues: [], ...more });
    const cindy = (task, label) => ({ kind: 'cindy', task, label });
    if (this.installing.has(platform.id)) return result('busy', `正在安装${platform.toolName}`, null, { detail: '正在从官方渠道下载并安装，完成后会自动刷新状态。' });
    if (running) return result('busy', `正在${running.label}`, null, { detail: '大一点的游戏可能要几分钟，可以先去做别的。' });
    if (this.building.has(lock)) return result('busy', '正在打包并检查', null);
    if (last?.state === 'unknown') return result('warn', '上次上传结果未知', { kind: 'unknown' }, { detail: `${last.message} 请先到平台后台查看，再告诉我结果，避免重复上传。` });
    const needTool = status && !status.installed && !platform.toolOptional;
    const install = () => result('todo', '需要安装官方工具', { kind: 'install', label: '一键安装官方工具' }, { detail: `${platform.toolName}还没装在这台电脑上。点击即可在插件内确认并安装，无需离开当前界面。` });
    if (base.studioEditing) return result('todo','正在编辑 Play 版本',null,{issues:plan.issues,detail:'保存后即可打包。原版和其他平台版本保持不变。'});
    if (plan.working) return result('todo', 'Cindy 的修改还没保存', cindy('resume', '让 Cindy 继续'), { issues: plan.issues });
    if (plan.conflicts.length) return result('todo', '新改动和平台版本有冲突', cindy('merge', '让 Cindy 合并'), { detail: plan.conflicts.slice(0, 6).join('、') });
    const errors = errorsIn(plan.issues);
    if (errors.length) return result('todo', `有 ${errors.length} 个问题要先解决`, cindy('fix', '让 Cindy 修复'), { issues: plan.issues });
    if (!status) return result('busy', '正在查看登录状态', null, { issues: plan.issues });
    if (platform.id === 'itch') {
      const same=uploaded?.state==='done' && uploaded.digest===plan.packageHash;
      const next=cindy('itch',same?'核对频道或更新':'在对话中发布');
      const extra={issues:plan.issues,alternate:{kind:'export',step:'export',label:'导出 ZIP'},workId:uploaded?.dest?.project,channel:uploaded?.dest?.channel||'html5',url:uploaded?.dest?.url};
      base.stages.splice(2,1,{label:'授权',done:!!status.loggedIn},{label:'上传',done:same});
      if (same) return result('done','已上传，公开状态待核对',next,{...extra,detail:uploaded.message});
      if (!status.installed) return {...install(),...extra};
      return result('ready',status.loggedIn?'可核对项目并上传':'连接 itch.io',next,{...extra,detail:'用 butler 上传 HTML5，首次需要保存项目草稿并设置网页试玩。'});
    }
    if (platform.id === 'xiaohongshu' && !status.installed) {
      return {...install(),issues:plan.issues,alternate:{kind:'export',step:'export',label:'导出 ZIP'}};
    }
    if (platform.id === 'xiaohongshu' && status.installed && !status.cliWindowsFchmod) {
      const submitted=delivery?.digest===plan.packageHash ? delivery : null;
      const next={kind:'red',label:submitted?'查看审核进度':'发布到小红书'};
      const extra={issues:plan.issues,alternate:{kind:'export',step:'export',label:'导出 ZIP'}};
      base.stages.splice(2,1,{label:'登录',done:status.loggedIn===true},{label:'送审',done:Boolean(submitted)});
      if(submitted){
        const phase=submitted.review?.phase;
        const headline={live:'已上线',reviewing:'审核中',approved:'审核通过，等待上线',rejected:'审核未通过',withdrawn:'已撤回',offline:'已下架',different:'平台版本已变化'}[phase]||'已提交审核';
        const tone=['rejected','withdrawn','offline','different'].includes(phase)?'warn':'done';
        const detail=phase?'上次查询 · v'+submitted.receipt.version+' · 作品编号 '+submitted.receipt.workId:submitted.receipt.summary;
        return result(tone,headline,next,{...extra,workId:submitted.receipt.workId,detail});
      }
      if(last?.state==='failed' && last.step?.startsWith('red'))return result('warn','上次没有成功',next,{...extra,detail:last.message});
      if(status.agentManagement==='off')return result('todo','首次连接小红书',next,{...extra,detail:'允许管理本项目后，用小红书 App 扫码登录。'});
      if(!status.loggedIn)return result('todo','登录小红书',next,{...extra,detail:'扫码后继续，不需要打开浏览器。'});
      return result('ready','可以发布到小红书',next,{...extra,detail:'确认资料后自动打包、上传并提交审核。'});
    }
    if (needTool) return { ...install(), issues: plan.issues, ...(platform.supportsExport ? { alternate: { kind: 'export', step: 'export', label: '导出 ZIP' } } : {}) };
    if (platform.id === 'douyin' && !status.installed && !build) {
      return {
        ...install(),
        detail: '安装抖音小站官方工具并登录后，可直接上传、生成抖音 App 真机码并打开投稿页；也可以先导出 ZIP 到抖音小站门户手动上传。',
        issues: plan.issues,
        alternate: { kind: 'export', step: 'export', label: '导出 ZIP' },
      };
    }
    if (status.needsUpgrade || build?.needsUpgrade) {
      return result('warn', '官方工具需要升级', { kind: 'upgrade', label: '一键升级官方工具' }, {
        detail: status.detail || '官方工具版本过低或组件未同步，点击即可在插件内升级后重试。',
        issues: [...(build?.issues || []), ...plan.issues],
        alternate: platform.supportsExport ? { kind: 'export', step: 'export', label: '导出 ZIP' } : null,
      });
    }
    if (status.termsRequired) {
      return result('warn', '还没有确认创作者条款', { kind: 'link', url: 'https://play.taptap.com/works', label: '前往确认创作者条款' }, {
        detail: status.detail || '请用发布账号在 TapTap Play 网页顶部确认创作者条款，再回来发布。',
        issues: plan.issues,
      });
    }
    if (status.blocked && !platform.toolOptional) {
      return result('warn', '账号还没开通', { kind: 'link', url: status.blocked.url, label: status.blocked.label }, {
        detail: status.blocked.text,
        issues: plan.issues,
        ...(platform.supportsExport ? { alternate: { kind: 'export', step: 'export', label: '导出 ZIP' } } : {}),
      });
    }
    const loginNeeded = !platform.toolOptional || status.loggedIn;
    const canDirectLogin = ['bilibili', 'taptap', 'douyin'].includes(platform.id) && status.installed && status.loggedIn === false && !status.blocked;
    if (loginNeeded && status.loggedIn === false) {
      return result('todo', '还没有登录', canDirectLogin ? { kind: 'login', label: `登录 ${platform.name}` } : cindy('login', '让 Cindy 打开登录页'), {
        detail: platform.supportsExport
          ? '点击直接打开官方授权页（支持浏览器直登或手机扫码），密码不会经过这个插件；也可以先导出 ZIP 到平台后台手动上传。'
          : '点击直接打开官方授权页（支持浏览器直登或手机扫码），密码不会经过这个插件。',
        issues: plan.issues,
        ...(platform.supportsExport ? { alternate: { kind: 'export', step: 'export', label: '导出 ZIP' } } : {}),
      });
    }
    if (canDirectLogin && !build) {
      return result('todo', '还没有登录', { kind: 'login', label: `登录${platform.name}` }, { detail: '点击直接打开官方授权页（支持浏览器直登或手机扫码），登录后可一键直传与生成真机预览码；也可先导出 ZIP 到后台手动上传。', issues: plan.issues, alternate: platform.supportsExport ? { kind: 'export', step: 'export', label: '导出 ZIP' } : null });
    }
    if (loginNeeded && !platform.toolOptional && status.loggedIn === null) return result('warn', '查不到登录状态', { kind: 'refresh', label: '再查一次' }, { detail: status.detail, issues: plan.issues });
    const upgradeDirect = Boolean(build && platform.toolOptional && !build.direct && status.installed && status.loggedIn === true && !status.blocked && build.verification !== 'failed');
    if (!build || upgradeDirect) return result('ready', upgradeDirect ? '官方工具已就绪，可重新打包直传' : this.record(game).platforms[platform.id]?.build ? '有新改动，需要重新打包' : '可以打包了', { kind: 'build', label: '打包并检查' }, { issues: plan.issues, detail: status.blocked?.text || status.detail });
    const all = [...(build.issues || []), ...plan.issues];
    if (errorsIn(build.issues || []).length) {
      return result('todo', '没有通过发布前检查', cindy('fix', '让 Cindy 修复'), {
        issues: all,
        alternate: { kind: 'build', label: '重新检查' },
      });
    }
    const failed = last?.state === 'failed' && last.buildId === build.id && !last.resolvedByUser ? last : null;
    if (failed?.fix === 'sync') return result('todo', '平台上有更新的版本', cindy('sync', '让 Cindy 同步合并'), { detail: failed.message, issues: all });
    const steps = platform.steps({ build: effectiveBuild });
    let previous = null;
    for (const step of steps) {
      const done = this.doneStep(game, platform.id, step.id, build, key);
      if (done && platform.id === 'taptap' && !done.receipt?.manual && !matchesPlay(done)) {
        return result('warn','作品绑定已变化，请核对当前作品',{kind:'refresh',label:'刷新状态'});
      }
      if (done) { previous = { step, done }; continue; }
      if (step.id === 'upload' && previous?.step.id === 'export') break;
      const alt = step.local && effectiveBuild.direct
        ? { kind: 'action', step: 'upload', label: '直接上传' }
        : step.local && canDirectLogin
          ? { kind: 'login', label: `登录${platform.name}` }
          : step.local && platform.id === 'douyin' && !status.installed
            ? { kind: 'install', label: '安装抖音官方工具' }
            : null;
      return result(failed ? 'warn' : 'ready', failed ? '上次没有成功' : previous ? previous.step.done : '安装包已准备好',
        { kind: step.local ? 'export' : 'action', step: step.id, label: step.label },
        { detail: failed ? failed.message : previous?.done.receipt?.summary || (platform.toolOptional && !effectiveBuild.direct ? (status.blocked?.text || status.detail) : undefined), url: previous?.done.receipt?.url, issues: all,
          alternate: alt });
    }
    const receipt = previous.done.receipt || {};
    if (receipt.pending) return result('busy', '平台正在检查', { kind: 'follow', label: '看看是否已公开' }, { detail: receipt.summary });
    const lostId = platform.id === 'bilibili' && receipt.manual && !config.workId;
    const revealAlt = receipt.file
      ? (status?.needsUpgrade
        ? { kind: 'upgrade', label: '一键升级官方工具' }
        : !status?.installed && ['bilibili', 'douyin', 'itch', 'xiaohongshu'].includes(platform.id)
          ? { kind: 'install', label: `安装${platform.name}官方工具` }
          : canDirectLogin
            ? { kind: 'login', label: `登录${platform.name}` }
            : null)
      : null;
    return result('done', previous.step.done, receipt.file ? { kind: 'reveal', label: '打开所在文件夹' } : null, {
      detail: lostId ? '请在下面填上 B 站的作品编号，否则下次会新建作品。' : receipt.summary,
      url: receipt.url || (receipt.file ? platform.consoleUrl : null),
      issues: all,
      ...(revealAlt ? { alternate: revealAlt } : {}),
    });
  }

  async state(session, { refresh = false, wait = false, waitMs = 4000, platform = null } = {}) {
    const targetPlatforms = platform ? [this.platform(platform)] : PLATFORMS;
    await this.preview.start();
    const game = this.current(session);
    if (!game) return { game: null, recent: this.recent(null) };
    const pending = [];
    for (const p of targetPlatforms) {
      const key = this.statusKey(p.id, game.dir);
      const cached = this.statuses.get(key);
      if (refresh || !cached?.value || this.now() - cached.at > STATUS_TTL) {
        pending.push(this.status(p.id, refresh, game.dir));
      } else if (cached?.promise) {
        pending.push(cached.promise);
      }
    }
    if (wait && pending.length) {
      const budget = Number.isFinite(waitMs) ? Math.max(200, Math.min(waitMs, 15_000)) : 4000;
      let timer = null;
      try {
        await Promise.race([
          Promise.allSettled(pending),
          new Promise((resolve) => {
            timer = setTimeout(resolve, budget);
            timer.unref?.();
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
    if (refresh) {
      this.signatures.delete(`${game.key}/original`);
      for (const platform of targetPlatforms) this.signatures.delete(`${game.key}/${platform.id}`);
    }
    const original = this.previewOriginal(game);
    const snapshot = { files:original, hash:F.fingerprint(original), sourceSign:game.original.sign.split('.')[0] };
    const platforms = targetPlatforms.map((p) => this.view(game, p, snapshot));
    return {
      game: { key: game.key, title: this.title(game), dir: game.dir, bytes: C.totalBytes(original), files: original.size, thumb: this.thumbUrl(game), ownCover: Boolean(this.ownCover(game)), pack: this.pack(game), sample: game.dir === this.sampleDir() },
      recent: this.recent(game.key),
      activity: this.activity(game),
      versions: this.versions(game).list().map(({ files, hash, ...v }, i, all) => ({ ...v, count: Object.keys(files).length, current: hash === snapshot.hash && all.findIndex((x) => x.hash === hash) === i })),
      canRestore: game.root === game.dir,
      quality: this.qualityState(game),
      share: this.preview.shareState(),
      checking: targetPlatforms.some((p) => this.statuses.get(this.statusKey(p.id, game.dir))?.promise),
      variants: [
        { id: 'original', name: '原版', url: this.preview.base(game.key, 'original') },
        ...PLATFORMS.map((p) => ({
          id: p.id, name: `${p.name}版`, url: this.preview.base(game.key, p.id), host: p.host || null, sandbox: p.sandbox || null,
          changed: V.hasChanges(game, p.id) || fs.existsSync(V.workDir(game, p.id)),
        })),
      ],
      platforms,
    };
  }

  versions(game) { return new Versions(this.home, game.key); }

  pack(game) {
    const files = this.previewOriginal(game);
    if (game.pack?.sign !== game.original.sign) game.pack = { sign: game.original.sign, value: analyseFiles(files) };
    return game.pack.value;
  }

  thumbFile(key) { return path.join(this.home, 'games', `${key}.jpg`); }

  thumbUrl(game) {
    const cover = this.ownCover(game);
    if (!cover) return this.thumbOf(game.key);
    if (!fs.existsSync(this.thumbFile(game.key))) {
      fs.mkdirSync(path.dirname(this.thumbFile(game.key)), { recursive: true });
      fs.writeFileSync(this.thumbFile(game.key), cover);
    }
    return `${game.key}/cover/${F.sha(cover).slice(0, 12)}`;
  }

  ownCover(game,files=this.previewOriginal(game)) {
    try {
      const data = files.get(JSON.parse(files.get('game.json').toString('utf8').replace(/^\uFEFF/,'')).cover || 'cover.webp');
      return data && imageType(data) && data.length <= 400 * 1024 ? data : null;
    } catch {
      return null;
    }
  }

  thumbOf(key) {
    const file = this.thumbFile(key);
    return fs.existsSync(file) ? `${key}/${Math.round(fs.statSync(file).mtimeMs)}` : null;
  }

  applyPlayCover(session, gameKey, image) {
    if(!gameKey)throw new UserError('请重新打开游戏。','STALE');
    const game=this.requireGame(session,gameKey);
    this.forget(game,'taptap');
    const plan=this.analyse(game,'taptap');
    if(plan.working || plan.conflicts.length)throw new UserError('请先保存平台草稿并处理文件冲突。','BUSY');
    const data=Buffer.from(/^data:image\/webp;base64,([A-Za-z0-9+/=]+)$/.exec(image||'')?.[1]||'','base64');
    if(!validPlayCover(data))throw new UserError('工作台导出的封面应为 600 × 800 WebP，大小不超过 300 KiB。请重新选图。','BAD_COVER');
    let meta;
    try {meta=JSON.parse(plan.files.get('game.json').toString('utf8').replace(/^\uFEFF/,''));}catch{}
    if(!meta || Array.isArray(meta) || typeof meta!=='object')throw new UserError('请先在 Play 版本补齐 game.json。','NO_CONFIG');
    const name=meta.cover!=='cover.webp' && plan.files.has('cover.webp')?'studio-cover.webp':'cover.webp';
    if(name==='studio-cover.webp' && meta.cover!==name && plan.files.has(name))throw new UserError('封面文件名冲突，请先整理平台版本。','CONFLICT');
    const work=this.startEdit(session,'taptap');
    if(work.resumed || work.conflicts.length)throw new UserError('请先保存或合并平台版本。','BUSY');
    fs.writeFileSync(path.join(work.dir,name),data);
    F.writeJson(path.join(work.dir,'game.json'),{...meta,cover:name});
    this.saveEdit(session,'taptap');
    return {saved:true};
  }

  xhsCapabilities(session,gameKey) {
    if(!gameKey)throw new UserError('请重新打开作品。');
    const files=this.variantFiles(this.requireGame(session,gameKey),'xiaohongshu');
    return {hits:diagnostics.capabilities(files)};
  }

  materialFile(game, platform, slot) {
    const folder = path.join(this.home, 'materials', game.key, platform);
    return ['jpg', 'png'].map((ext) => path.join(folder, `${slot}.${ext}`)).find((f) => fs.existsSync(f)) || null;
  }

  materials(session,{gameKey,platform,kind,image,reveal}) {
    if(!gameKey || !['bilibili','xiaohongshu','douyin'].includes(platform))throw new UserError('请选择当前作品和平台。');
    const g=this.requireGame(session,gameKey);
    const folder=path.join(this.home,'materials',g.key,platform);
    const slots=platform==='douyin'?['cover','pc_cover']:['cover','icon'];
    const file=slot=>path.join(folder,slot+'.jpg');
    if(image!==undefined){
      const maxLen=platform==='douyin'?4000000:2000000;
      if(!slots.includes(kind) || typeof image!=='string'||image.length>maxLen)throw new UserError('请检查素材类型和大小。');
      const bytes=Buffer.from(/^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(image)?.[1]||'','base64');
      if(bytes.length<16 || bytes.readUInt16BE(0)!==0xffd8 || bytes.readUInt16BE(bytes.length-2)!==0xffd9 || (platform==='bilibili'&&kind==='icon'&&bytes.length>512*1024))throw new UserError('请检查 JPEG 图片大小和格式。');
      fs.mkdirSync(folder,{recursive:true});
      fs.rmSync(path.join(folder,`${kind}.png`),{force:true});
      fs.writeFileSync(file(kind),bytes);
      return {saved:true};
    }
    if(reveal){
      const target=slots.map(k=>this.materialFile(g,platform,k)).find(Boolean);
      if(!target)throw new UserError('请先保存封面或图标。');
      this.open(target);
      return {ok:true};
    }
    return Object.fromEntries(slots.map(k=>{
      const target=this.materialFile(g,platform,k);
      if(!target)return [k,null];
      const bytes=fs.readFileSync(target);
      const mime=imageType(bytes)||'image/jpeg';
      return [k,`data:${mime};base64,${bytes.toString('base64')}`];
    }));
  }

  setPlatformMaterial(session, { platform, kind = 'cover', filePath, workdir } = {}) {
    const p = this.platform(platform);
    const slot = kind || 'cover';
    if (!['cover', 'icon', 'pc_cover'].includes(slot)) throw new UserError('素材类型只支持 cover、icon 或 pc_cover。', 'BAD_KIND');
    if (slot === 'pc_cover' && p.id !== 'douyin') throw new UserError('pc_cover（PC 横版封面）仅抖音小站支持。', 'BAD_KIND');
    if (slot === 'icon' && (p.id === 'douyin' || p.id === 'taptap')) throw new UserError(`${p.name}不支持单独设置图标。`, 'BAD_KIND');
    const game = this.requireGame(session);

    if (!filePath) {
      if (p.id === 'taptap') {
        const files = this.analyse(game, 'taptap').files;
        const fallback = files.get('cover.webp');
        const cover = this.ownCover(game, files) || (fallback && validPlayCover(fallback) ? fallback : null);
        const dims = cover ? imageDimensions(cover) : null;
        return { platform: p.id, cover: cover ? { saved: true, bytes: cover.length, mime: imageType(cover), ...dims } : { saved: false } };
      }
      const inspectSlot = (s) => {
        const target = this.materialFile(game, p.id, s);
        if (!target) return { saved: false };
        const bytes = fs.readFileSync(target);
        return { saved: true, file: target, bytes: bytes.length, mime: imageType(bytes), ...imageDimensions(bytes) };
      };
      return {
        platform: p.id,
        cover: inspectSlot('cover'),
        ...(p.id === 'douyin' ? { pcCover: inspectSlot('pc_cover') } : { icon: inspectSlot('icon') }),
      };
    }

    if (typeof filePath !== 'string' || !filePath.trim()) throw new UserError('请提供有效的图片文件路径。', 'BAD_PATH');
    const resolved = path.isAbsolute(filePath)
      ? filePath
      : [path.resolve(game.dir, filePath), workdir && path.resolve(workdir, filePath)].find((f) => f && fs.existsSync(f)) || path.resolve(game.dir, filePath);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) throw new UserError(`找不到图片文件：${filePath}`, 'NO_FILE');
    const bytes = fs.readFileSync(resolved);
    const mime = imageType(bytes);
    if (!mime) throw new UserError('文件不是有效的 JPG、PNG 或 WebP 图片。', 'BAD_IMAGE');

    if (p.id === 'taptap') {
      if (mime !== 'image/webp' || !validPlayCover(bytes)) {
        throw new UserError('TapTap Play 封面须为 600 × 800 的 WebP 图片，且不超过 300 KiB。', 'BAD_COVER');
      }
      this.applyPlayCover(session, game.key, `data:image/webp;base64,${bytes.toString('base64')}`);
      return { saved: true, platform: p.id, kind: 'cover', bytes: bytes.length, mime, width: 600, height: 800, warnings: [] };
    }

    if (!['image/jpeg', 'image/png'].includes(mime)) {
      throw new UserError(`${p.name}素材请提供 JPG 或 PNG 图片（暂不支持 WebP）。`, 'BAD_IMAGE');
    }
    const maxBytes = p.id === 'bilibili' ? (slot === 'icon' ? 512 * 1024 : 16 * 1024 * 1024) : p.id === 'xiaohongshu' && slot === 'icon' ? 5 * 1024 * 1024 : 10 * 1024 * 1024;
    if (bytes.length > maxBytes) {
      throw new UserError(`图片太大（${C.sizeText(bytes.length)}），${p.name}${slot === 'icon' ? '图标' : '封面'}上限 ${C.sizeText(maxBytes)}。`, 'TOO_LARGE');
    }
    const ext = mime === 'image/png' ? 'png' : 'jpg';
    const otherExt = ext === 'png' ? 'jpg' : 'png';
    const folder = path.join(this.home, 'materials', game.key, p.id);
    fs.mkdirSync(folder, { recursive: true });
    fs.rmSync(path.join(folder, `${slot}.${otherExt}`), { force: true });
    const target = path.join(folder, `${slot}.${ext}`);
    fs.writeFileSync(target, bytes);

    const dims = imageDimensions(bytes);
    const warnings = [];
    if (dims?.width && dims?.height) {
      if (p.id === 'douyin' && slot === 'cover' && dims.width >= dims.height) warnings.push(`当前图片为 ${dims.width}×${dims.height}，抖音小站移动端封面建议使用 9:16 竖屏图（推荐 1080×1920）。`);
      if (p.id === 'douyin' && slot === 'pc_cover' && dims.height >= dims.width) warnings.push(`当前图片为 ${dims.width}×${dims.height}，抖音小站 PC 端封面建议使用 16:9 横屏图（推荐 1920×1080）。`);
      if (p.id === 'bilibili' && slot === 'cover' && dims.height > dims.width) warnings.push(`当前图片为 ${dims.width}×${dims.height}，B 站封面建议使用 4:3 横屏图（推荐 1200×900）。`);
      if (slot === 'icon' && Math.abs(dims.width - dims.height) > Math.max(dims.width, dims.height) * 0.08) warnings.push(`当前图标为 ${dims.width}×${dims.height}，建议使用 1:1 方形图（推荐 500×500）。`);
    }
    return { saved: true, platform: p.id, kind: slot, file: target, bytes: bytes.length, mime, ...(dims || {}), warnings };
  }

  stagePlayCover(session, game, webpBytes) {
    const workDir = V.workDir(game, 'taptap');
    if (fs.existsSync(workDir)) {
      let meta = null;
      const metaPath = path.join(workDir, 'game.json');
      if (fs.existsSync(metaPath)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8').replace(/^\uFEFF/, ''));
          if (parsed && !Array.isArray(parsed) && typeof parsed === 'object') meta = parsed;
        } catch {}
      }
      const rawCover = typeof meta?.cover === 'string' ? meta.cover.replace(/\\/g, '/').trim() : '';
      const safeCover = rawCover && !path.isAbsolute(rawCover) && !rawCover.split('/').includes('..') && rawCover.toLowerCase().endsWith('.webp') ? rawCover : null;
      const name = safeCover || (meta?.cover && meta.cover !== 'cover.webp' && fs.existsSync(path.join(workDir, 'cover.webp')) ? 'studio-cover.webp' : 'cover.webp');
      const target = path.resolve(workDir, name);
      if (!target.startsWith(`${path.resolve(workDir)}${path.sep}`)) throw new UserError('封面路径无效。', 'BAD_PATH');
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, webpBytes);
      if (meta) F.writeJson(metaPath, { ...meta, cover: name });
      this.forget(game, 'taptap');
      return { coverFile: name, stagedInWork: true, hasGameJson: Boolean(meta) };
    }
    this.forget(game, 'taptap');
    const plan = this.analyse(game, 'taptap');
    if (plan.conflicts.length) throw new UserError('请先保存平台草稿并处理文件冲突。', 'BUSY');
    let meta = null;
    try {
      const parsed = JSON.parse(plan.files.get('game.json').toString('utf8').replace(/^\uFEFF/, ''));
      if (parsed && !Array.isArray(parsed) && typeof parsed === 'object') meta = parsed;
    } catch {}
    if (meta) {
      const name = meta.cover !== 'cover.webp' && plan.files.has('cover.webp') ? 'studio-cover.webp' : 'cover.webp';
      this.applyPlayCover(session, game.key, `data:image/webp;base64,${webpBytes.toString('base64')}`);
      return { coverFile: name, stagedInWork: false, hasGameJson: true };
    }
    const work = this.startEdit(session, 'taptap');
    if (work.resumed || work.conflicts.length) throw new UserError('请先保存或合并平台版本。', 'BUSY');
    fs.writeFileSync(path.join(work.dir, 'cover.webp'), webpBytes);
    this.saveEdit(session, 'taptap');
    return { coverFile: 'cover.webp', stagedInWork: false, hasGameJson: false };
  }

  async setPlatformMaterialAsync(session, { platform, kind = 'cover', filePath, workdir } = {}) {
    if (platform !== 'taptap' || !filePath) {
      return this.setPlatformMaterial(session, { platform, kind, filePath, workdir });
    }
    const p = this.platform(platform);
    const slot = kind || 'cover';
    if (!['cover', 'icon'].includes(slot)) throw new UserError('素材类型只支持 cover 或 icon。', 'BAD_KIND');
    if (slot === 'icon') throw new UserError(`${p.name}只需要封面（cover），不支持单独设置图标。`, 'BAD_KIND');
    const game = this.requireGame(session);
    if (typeof filePath !== 'string' || !filePath.trim()) throw new UserError('请提供有效的图片文件路径。', 'BAD_PATH');
    const resolved = path.isAbsolute(filePath)
      ? filePath
      : [path.resolve(game.dir, filePath), workdir && path.resolve(workdir, filePath)].find((f) => f && fs.existsSync(f)) || path.resolve(game.dir, filePath);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) throw new UserError(`找不到图片文件：${filePath}`, 'NO_FILE');
    const bytes = fs.readFileSync(resolved);
    const mime = imageType(bytes);
    if (!mime) throw new UserError('文件不是有效的 JPG、PNG 或 WebP 图片。', 'BAD_IMAGE');
    if (bytes.length > 25 * 1024 * 1024) {
      throw new UserError(`图片太大（${C.sizeText(bytes.length)}），请提供 25 MiB 以内的原图。`, 'TOO_LARGE');
    }

    let webpBytes = bytes;
    let converted = false;
    let sourceDims = imageDimensions(bytes);
    if (mime !== 'image/webp' || !validPlayCover(bytes)) {
      const conv = await convertPlayCover(bytes, mime, { home: this.home, playwrightOverride: this.playwrightOverride });
      if (!conv.ok || !validPlayCover(conv.bytes)) {
        const msg = conv.reason === 'no-playwright' || conv.reason === 'no-browser'
          ? 'TapTap Play 封面须为 600 × 800 的 WebP 图片（≤ 300 KiB）；当前环境未检测到无头浏览器，无法自动裁切转换。'
          : 'TapTap Play 封面须为 600 × 800 的 WebP 图片（≤ 300 KiB），自动转换该图片失败，请换一张有效的 PNG/JPG/WebP 图片。';
        throw new UserError(msg, 'BAD_COVER');
      }
      webpBytes = conv.bytes;
      converted = true;
      sourceDims = { width: conv.sourceWidth, height: conv.sourceHeight };
    }

    const staged = this.stagePlayCover(session, game, webpBytes);
    const warnings = [];
    if (!staged.hasGameJson) warnings.push(`封面已保存为 ${staged.coverFile}，稍后创建 game.json 时将 cover 字段指向 "${staged.coverFile}" 即可。`);
    if (staged.stagedInWork) warnings.push(`封面已写入当前平台草稿目录（${staged.coverFile}），记得适配完成后调用 save_platform_edit 保存。`);
    return {
      saved: true,
      platform: p.id,
      kind: 'cover',
      coverFile: staged.coverFile,
      bytes: webpBytes.length,
      mime: 'image/webp',
      width: 600,
      height: 800,
      converted,
      ...(converted && sourceDims ? { sourceMime: mime, sourceWidth: sourceDims.width, sourceHeight: sourceDims.height } : {}),
      ...(staged.stagedInWork ? { stagedInWork: true } : {}),
      warnings,
    };
  }

  async verifyRuntime(session, { platform = 'original', layout, device = 'phone', timeoutMs } = {}) {
    const target = platform || 'original';
    if (target !== 'original') this.platform(target);
    if (!DEVICES[device]) throw new UserError('不支持这个模拟设备。', 'BAD_DEVICE');
    const resolvedLayout = resolveLayout(target, layout);
    if (!resolvedLayout) throw new UserError(`${target} 不支持布局 ${layout}。`, 'BAD_LAYOUT');
    const game = this.requireGame(session);
    this.variantFiles(game, target);
    await this.preview.start();
    return runRuntimeCheck({
      preview: this.preview,
      gameKey: game.key,
      platform: target,
      layout: resolvedLayout,
      device,
      home: this.home,
      playwrightOverride: this.playwrightOverride,
      timeoutMs,
    });
  }

  saveThumb(session, data) {
    const game = this.requireGame(session);
    const match = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(data || '');
    const bytes = match && Buffer.from(match[1], 'base64');
    if (!bytes || bytes.length > 180_000 || bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new UserError('截图格式不对。');
    fs.mkdirSync(path.dirname(this.thumbFile(game.key)), { recursive: true });
    fs.writeFileSync(this.thumbFile(game.key), bytes);
    return { ok: true };
  }

  thumbImage(session, id) {
    const [key, kind, digest] = String(id).split('/');
    if(kind==='play-cover'){
      const game=this.requireGame(session,key);
      const cover=this.ownCover(game,this.analyse(game,'taptap').files);
      if(!cover||F.sha(cover).slice(0,12)!==digest)throw new UserError('Play 封面已变化，请刷新后再试。','STALE');
      return {image:`data:${imageType(cover)};base64,${cover.toString('base64')}`};
    }
    const game = kind === 'cover' ? this.current(session) : null;
    const file = /^[0-9a-f]{16}$/.test(key) ? this.thumbFile(key) : null;
    const data = game?.key === key ? this.ownCover(game) : file && fs.existsSync(file) ? fs.readFileSync(file) : null;
    if (!data || !imageType(data)) throw new UserError('找不到封面。');
    return { image: `data:${imageType(data)};base64,${data.toString('base64')}` };
  }

  releasePoster(session, { gameKey, platform }) {
    if (!gameKey) return null;
    const game = this.requireGame(session, gameKey);
    const { id } = this.platform(platform);
    const material = ['bilibili', 'xiaohongshu', 'douyin'].includes(id) && this.materialFile(game, id, 'cover');
    const cover = material && fs.statSync(material).size <= 512 * 1024 ? fs.readFileSync(material) : null;
    const data = (cover && imageType(cover) ? cover : null) ||
      (id === 'taptap' ? this.ownCover(game, this.analyse(game, id).files) : null) || this.ownCover(game);
    const file = this.thumbFile(game.key);
    const picture = data || (fs.existsSync(file) && fs.statSync(file).size <= 180_000 ? fs.readFileSync(file) : null);
    const mime = picture && imageType(picture);
    return mime ? { data: `data:${mime};base64,${picture.toString('base64')}`, key: F.sha(picture) } : null;
  }

  recent(except) {
    const dir = path.join(this.home, 'games');
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).filter((n) => /^[0-9a-f]{16}\.json$/.test(n)).map((n) => ({ key: n.slice(0, 16), ...F.readJson(path.join(dir, n), {}) }))
      .filter((r) => r.key !== except && r.dir && r.openedAt && fs.existsSync(r.dir)).sort((x, y) => (x.openedAt < y.openedAt ? 1 : -1)).slice(0, 12)
      .map((r) => ({ key: r.key, title: r.title || path.basename(r.dir), dir: r.dir, openedAt: r.openedAt, thumb: this.thumbOf(r.key),
        published: PLATFORMS.filter((p) => (r.platforms?.[p.id]?.attempts || []).some((x) => x.state === 'done' && !['preview','export','itchPush'].includes(x.step))).map((p) => p.id) }));
  }

  switchGame(session, key) {
    const file = /^[0-9a-f]{16}$/.test(key || '') ? path.join(this.home, 'games', `${key}.json`) : null;
    const record = file && F.readJson(file, null);
    if (!record?.dir) throw new UserError('找不到这个游戏。');
    this.bind(session, record.dir);
    return { ok: true };
  }

  activity(game) {
    return PLATFORMS.flatMap((platform) => this.attempts(game, platform.id).map((a) => ({
      platform: platform.id, name: platform.name, step: a.step==='export'?'导出 ZIP':platform.steps({ build: { direct: true } }).find((s) => s.id === a.step)?.label || a.step,
      state: a.state, at: a.endedAt || a.startedAt, message: a.message || a.receipt?.summary || '',
    }))).sort((x, y) => (x.at < y.at ? 1 : -1)).slice(0, 12);
  }

  saveVersion(session, label) {
    const game = this.requireGame(session);
    this.forget(game, 'original');
    const item = this.versions(game).save(F.readTree(game.root), String(label || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 40) || '手动保存', this.now());
    return { id: item.id };
  }

  describeVersion(session, id) {
    const game = this.requireGame(session);
    const { item } = this.versions(game).read(id);
    const when = new Date(item.at).toLocaleString('zh-CN', { hour12: false });
    return { confirm: { body: `把《${this.title(game).slice(0, 24)}》的文件恢复到 ${when} 的版本？会改写游戏文件夹。现在的样子会先自动保存，随时可以再换回来。`, confirmText: '恢复', danger: true } };
  }

  restoreVersion(session, id) {
    const game = this.requireGame(session);
    if (game.root !== game.dir) throw new UserError('这个文件夹里放的是构建结果，恢复后会和源码对不上。请让 Cindy 回退源码。');
    const versions = this.versions(game);
    const { files } = versions.read(id);
    const now = F.readTree(game.root);
    versions.save(now, '恢复前自动保存', this.now());
    F.writeTree(game.root, files);
    for (const rel of now.keys()) if (!files.has(rel)) F.removeOwned(F.inside(game.root, rel), game.root);
    this.forget(game, 'original');
    return { ok: true };
  }

  workState(game) {
    const name = '.taptap-play.json';
    const file = V.stateFileSource(game, 'taptap', name);
    const value = file ? F.readJson(file, {}) : {};
    const url = typeof value.url === 'string' && /^https:\/\//.test(value.url) ? value.url : null;
    return typeof value.game === 'string' ? { id: value.game, dir: path.dirname(file), url, base: typeof value.base === 'string' ? value.base : null, pending: typeof value.pending === 'string' ? value.pending : null } : null;
  }

  data(session, options) {
    return this.playerData.read(session, options);
  }

  async liveVersions(session, key) {
    const game = this.requireGame(session,key);
    const work = this.workState(game);
    const status = await this.status('taptap');
    if (!work || !status.installed || status.loggedIn !== true) return { items: null };
    const [result, link] = await Promise.all([
      T.run(status.tool, ['history', work.dir, '--limit', '20', '--json'], { timeoutMs: 45_000 }),
      T.run(status.tool, ['playtest','show','--dir',work.dir,'--json'], { timeoutMs: 45_000 })
    ]);
    const test = link.code===0 && link.json?.testBuild;
    let playtest=null;
    if(test && test.snapshot && test.snapshot===link.json.snapshot && typeof test.url==='string'){
      try {
        const url=new URL(test.url);
        if(url.protocol==='https:' && !url.username && !url.password && (url.hostname==='tap.dev'||url.hostname.endsWith('.tap.dev')||url.hostname==='taptap.com'||url.hostname.endsWith('.taptap.com')) &&
          (!test.expiresAt||Date.parse(test.expiresAt)>this.now())){
          playtest={url:url.href,snapshot:test.snapshot,expiresAt:test.expiresAt||null,public:['p','g'].includes(test.channel)};
          try{playtest.code=qr(url.href);}catch{}
        }
      }catch{}
    }
    if (result.code !== 0 || !Array.isArray(result.json?.items)) return { items: null, playtest, message: T.messageOf(result) };
    return { playtest, items: result.json.items.map((v) => ({ id: String(v.id || '').slice(0, 64), at: v.createdAt || v.at || null, liveAt: v.liveAt || null, live: v.live === true, recommended: v.recommended === true, bytes: Number.isFinite(v.bytes) ? v.bytes : null })) };
  }

  async douyinCloud(session, { qr: wantQr = false, refresh = false } = {}) {
    const game = this.requireGame(session);
    const platform = this.platform('douyin');
    const status = await this.status('douyin', refresh, game.dir);
    if (!status.installed) return { state: 'no-tool', consoleUrl: platform.consoleUrl, applyUrl: platform.applyUrl };
    if (status.needsUpgrade) return { state: 'upgrade', message: status.detail || '抖音小站官方工具需要升级。', consoleUrl: platform.consoleUrl };
    if (status.blocked) return { state: 'blocked', message: status.blocked.text, consoleUrl: platform.consoleUrl, applyUrl: status.blocked.url || platform.applyUrl };
    if (status.loggedIn === false) return { state: 'login', message: status.detail || '还没有登录抖音小站工具。', consoleUrl: platform.consoleUrl };
    if (status.loggedIn !== true) return { state: 'error', message: status.detail || '暂时查不到抖音小站登录状态。', consoleUrl: platform.consoleUrl };
    const validId = (v) => (typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v.trim()) ? v.trim() : null);
    const safeLink = (v) => {
      if (typeof v !== 'string') return null;
      try {
        const u = new URL(v);
        return u.protocol === 'https:' && !u.username && !u.password ? u.href : null;
      } catch {
        return null;
      }
    };
    const config = V.readConfig(game).platforms?.douyin || {};
    const stateFile = path.join(V.platformDir(game, 'douyin'), 'state', '.douyin-interact-bridge-cli', 'state.json');
    const savedState = fs.existsSync(stateFile) ? F.readJson(stateFile, {}) : {};
    const taskId = validId(config.workId) || validId(String(savedState.task_id ?? savedState.taskId ?? ''));
    const buildPath = this.record(game).platforms?.douyin?.build?.path;
    const buildDir = buildPath && fs.existsSync(buildPath) && fs.statSync(buildPath).isDirectory() ? buildPath : null;
    const execDy = platform.runCli || T.run;
    const [listRes, statusRes, qrRes] = await Promise.all([
      execDy(status.tool, ['list', '--json'], { timeoutMs: 90_000 }),
      taskId ? execDy(status.tool, ['status', ...(buildDir ? [buildDir] : []), '--task', taskId, '--json'], { timeoutMs: 90_000 }) : Promise.resolve(null),
      wantQr && taskId ? execDy(status.tool, ['real-device-preview', taskId, '--mode', 'preview', '--json'], { timeoutMs: 90_000 }) : Promise.resolve(null),
    ]);
    if ([listRes, statusRes, qrRes].some((r) => r && platform.isUpdateStalled?.(r))) {
      return { state: 'upgrade', message: '抖音小站官方工具刚触发自更新或版本未同步，请点击「一键升级官方工具」后刷新。', consoleUrl: platform.consoleUrl };
    }
    const expired = [listRes, statusRes, qrRes].some((r) => r && (r.code === 4 || platform.loginPattern.test(T.messageOf(r))));
    if (expired) {
      this.statuses.delete(this.statusKey('douyin', game.dir));
      return { state: 'login', message: '抖音小站登录状态已失效，请重新扫码授权。', consoleUrl: platform.consoleUrl };
    }
    for (const response of [statusRes, qrRes]) {
      const data = response?.json?.data || response?.json;
      if ([data?.task?.task_id, data?.task?.taskId, data?.task_id, data?.taskId].some(id => id != null && String(id) !== taskId)) {
        return { state: 'error', taskId, message: '返回的任务编号不一致，请重新查询当前作品。' };
      }
    }
    const rawTasks = listRes.json?.tasks || listRes.json?.data?.tasks || listRes.json?.items || listRes.json?.data?.items || (Array.isArray(listRes.json?.data) ? listRes.json.data : []);
    const tasks = [];
    if (listRes.code === 0 && Array.isArray(rawTasks)) {
      for (const item of rawTasks.slice(0, 10)) {
        const id = validId(String(item?.task_id ?? item?.taskId ?? item?.id ?? ''));
        if (!id) continue;
        const publishStatus = String(item.publish_status_text || item.publishStatusText || item.publish_status || '').slice(0, 40) || null;
        const published = item.published === true || /已投稿|已发布/.test(publishStatus || '');
        tasks.push({
          id,
          title: String(item.title || item.name || `任务 ${id}`).slice(0, 40),
          stage: String(item.stage_text || item.stageText || item.stage || '').slice(0, 40) || null,
          publishStatus,
          published,
          url: safeLink(item.url || item.preview_url || item.publish_url),
          updatedAt: item.updated_at || item.updatedAt || null,
          version: item.version != null ? String(item.version).slice(0, 32) : null,
        });
      }
    }
    let current = null;
    let statusError = null;
    if (statusRes) {
      if (statusRes.code === 0 && statusRes.json && statusRes.json.ok !== false) {
        const d = statusRes.json.data || statusRes.json;
        const t = d.task && typeof d.task === 'object' ? d.task : d;
        const publishStatus = String(t.publish_status_text || d.publish_status_text || t.publishStatusText || d.publishStatusText || '').slice(0, 40) || null;
        const styleChecks = platform.parseStyleChecks?.(statusRes.json) || null;
        current = {
          taskId,
          url: safeLink(d.url || t.url || d.preview_url || d.publish_url),
          stage: String(t.stage_text || d.stage_text || t.stageText || '').slice(0, 40) || null,
          publishStatus,
          failReason: String(t.fail_reason || d.fail_reason || '').slice(0, 200) || null,
          published: d.published === true || t.published === true || /已投稿|已发布/.test(publishStatus || ''),
          version: (t.version ?? d.version) != null ? String(t.version ?? d.version).slice(0, 32) : null,
          updatedAt: t.updated_at || d.updated_at || null,
          ...(styleChecks ? { styleChecks } : {}),
        };
        if (!current.url && current.taskId && platform.openTask) {
          const openedUrl = await platform.openTask(status.tool, buildDir, current.taskId).catch(() => null);
          if (openedUrl) current.url = openedUrl;
        }
      } else {
        statusError = T.messageOf(statusRes) || '暂时读不到这个任务的云端进度。';
      }
    }
    let qrImage = null;
    let qrCode = null;
    let qrError = null;
    if (wantQr && !taskId) {
      qrError = '请先上传一次调试包，或绑定一个云端任务后再生成真机预览码。';
    } else if (qrRes) {
      if (qrRes.code === 0 && qrRes.json && qrRes.json.ok !== false) {
        const qd = qrRes.json.data || qrRes.json;
        const qrPath = typeof (qd.qr_path || qd.qrPath) === 'string' ? (qd.qr_path || qd.qrPath) : '';
        const qrText = [qd.preview_schema, qd.scheme_packed, qd.qr_url, qd.qrcode_url, qd.url].find((v) => typeof v === 'string' && v.trim().length > 0 && v.length <= 2048);
        try {
          if (qrPath && fs.existsSync(qrPath) && fs.statSync(qrPath).isFile()) {
            const buf = fs.readFileSync(qrPath);
            const mime = buf.length > 0 && buf.length <= 2 * 1024 * 1024 ? imageType(buf) : null;
            if (!mime) throw new Error('bad-image');
            qrImage = `data:${mime};base64,${buf.toString('base64')}`;
          } else if (qrText) {
            qrCode = qr(qrText);
          } else {
            throw new Error('missing');
          }
        } catch {
          if (qrText) {
            try { qrCode = qr(qrText); } catch { qrError = '预览二维码文件不可读取或格式不支持，请稍后重试。'; }
          } else {
            qrError = '预览二维码文件不可读取或格式不支持，请稍后重试。';
          }
        }
      } else {
        qrError = T.messageOf(qrRes) || '暂时没能生成真机预览码，请确认作品已处理完成。';
      }
    }
    const savedTaskId = validId(String(savedState.task_id ?? savedState.taskId ?? ''));
    const cloudDraftId = !taskId ? (tasks.find((t) => !t.published)?.id || null) : null;
    const draftTaskId = !config.workId ? (savedTaskId || cloudDraftId) : null;
    return {
      state: 'ready',
      account: status.account || null,
      taskId,
      target: platform.normalizeTarget(config.target),
      ...(draftTaskId ? { draftTaskId } : {}),
      consoleUrl: platform.consoleUrl,
      current,
      statusError,
      tasks,
      listError: listRes.code === 0 ? null : (T.messageOf(listRes) || null),
      qrImage,
      qrCode,
      qrError,
    };
  }

  async douyinStyleCheck(session, { workId, target, version, firstScreen } = {}) {
    const game = this.requireGame(session);
    const platform = this.platform('douyin');
    const status = await this.status('douyin', true, game.dir);
    if (!status.installed) throw new UserError(`还没有安装${platform.toolName}。`, 'NO_TOOL');
    if (status.needsUpgrade) throw new UserError(status.detail || '抖音小站官方工具需要升级。', 'NEEDS_UPGRADE');
    if (status.blocked) throw new UserError(status.blocked.text, 'BLOCKED');
    if (status.loggedIn !== true) throw new UserError(status.loggedIn === false ? '还没有登录抖音小站。' : (status.detail || '查不到抖音小站登录状态。'), 'NO_LOGIN');
    const config = V.readConfig(game).platforms?.douyin || {};
    const stateFile = path.join(V.platformDir(game, 'douyin'), 'state', '.douyin-interact-bridge-cli', 'state.json');
    const savedState = fs.existsSync(stateFile) ? F.readJson(stateFile, {}) : {};
    const validId = (v) => (typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v.trim()) ? v.trim() : null);
    const taskId = validId(workId) || validId(config.workId) || validId(String(savedState.task_id ?? savedState.taskId ?? ''));
    if (!taskId) throw new UserError('还没有绑定抖音小站任务，请先上传调试包再执行首屏样式校验。', 'NO_TASK');
    const buildPath = this.record(game).platforms?.douyin?.build?.path;
    const buildDir = buildPath && fs.existsSync(buildPath) && fs.statSync(buildPath).isDirectory() ? buildPath : null;
    const checkPlatform = target === 'pc' || (!target && config.target === 'pc') ? 'pc' : 'mobile';
    const cleanVer = typeof version === 'string' && /^[A-Za-z0-9._-]{1,32}$/.test(version.trim()) ? version.trim() : null;
    let cleanShot = null;
    if (typeof firstScreen === 'string' && firstScreen.trim()) {
      const resolved = path.isAbsolute(firstScreen) ? firstScreen : path.resolve(game.dir, firstScreen);
      if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) throw new UserError(`找不到首屏截图文件：${firstScreen}`, 'NO_FILE');
      cleanShot = resolved;
    }
    const args = [
      'style-check',
      ...(buildDir ? [buildDir] : []),
      '--task', taskId,
      '--platform', checkPlatform,
      ...(cleanVer ? ['--version', cleanVer] : []),
      ...(cleanShot ? ['--first-screen', cleanShot] : []),
      '--json',
    ];
    const execDy = platform.runCli || T.run;
    const res = await execDy(status.tool, args, { timeoutMs: 180_000 });
    if (platform.isUpdateStalled?.(res)) throw new UserError('抖音小站官方工具刚触发自更新，请先升级后重试。', 'NEEDS_UPGRADE');
    if (res.code === 4 || platform.loginPattern.test(T.messageOf(res))) {
      this.statuses.delete(this.statusKey('douyin', game.dir));
      throw new UserError('抖音小站登录已失效，请重新登录。', 'NO_LOGIN');
    }
    const data = res.json?.data || res.json || {};
    const styleChecks = platform.parseStyleChecks?.(res.json) || null;
    const ok = res.code === 0 && res.json?.ok !== false && data.ok !== false;
    const ver = (data.version ?? cleanVer) != null ? String(data.version ?? cleanVer).slice(0, 32) : null;
    return {
      ok,
      mode: 'style-check',
      platform: 'douyin',
      taskId,
      target: checkPlatform,
      ...(ver ? { version: ver } : {}),
      ...(styleChecks ? { styleChecks } : {}),
      consoleUrl: platform.consoleUrl,
      message: ok
        ? (styleChecks?.warnings?.length
          ? `首屏样式校验已通过（含提醒：${styleChecks.warnings[0]}）。可继续确认投稿。`
          : styleChecks?.status === 'pending'
            ? '首屏样式校验仍在排队或等待补图，稍后可再次查询或在投稿页补齐。'
            : '首屏样式校验已通过，可继续调用 step: "publish" 打开投稿页。')
        : (T.messageOf(res) || '首屏样式校验未通过，请按提示修复后重新上传。'),
    };
  }

  async bilibiliCloud(session, { refresh = false } = {}) {
    const game = this.requireGame(session);
    const platform = this.platform('bilibili');
    const status = await this.status('bilibili', refresh, game.dir);
    if (!status.installed) return { state: 'no-tool', consoleUrl: platform.consoleUrl };
    if (status.blocked) return { state: 'blocked', message: status.blocked.text, consoleUrl: platform.consoleUrl, applyUrl: status.blocked.url };
    if (status.loggedIn === false) return { state: 'login', message: '还没有登录 B 站 Toy 工具。', consoleUrl: platform.consoleUrl };
    if (status.loggedIn !== true) return { state: 'error', message: status.detail || '暂时查不到 B 站登录状态。', consoleUrl: platform.consoleUrl };
    const safeLink = (v) => {
      if (typeof v !== 'string') return null;
      try {
        const u = new URL(v);
        return u.protocol === 'https:' && !u.username && !u.password ? u.href : null;
      } catch {
        return null;
      }
    };
    const config = V.readConfig(game).platforms?.bilibili || {};
    const workId = typeof config.workId === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(config.workId.trim()) ? config.workId.trim() : null;
    const [listRes, reviewRes, notifyRes, videoRes] = await Promise.all([
      T.run(status.tool, ['mylist', '--page', '1', '--size', '20', '--json'], { timeoutMs: 45_000 }),
      T.run(status.tool, ['review-info', ...(workId ? [workId] : []), '--json'], { timeoutMs: 45_000 }),
      T.run(status.tool, ['notify', '--peek', '--size', '10', '--json'], { timeoutMs: 45_000 }),
      workId ? T.run(status.tool, ['video', 'list', workId, '--json'], { timeoutMs: 45_000 }) : Promise.resolve(null),
    ]);
    const expired = [listRes, reviewRes, notifyRes, videoRes].some((r) => r && r.code !== 0 && platform.loginPattern.test(T.messageOf(r)));
    if (expired) {
      this.statuses.delete(this.statusKey('bilibili', game.dir));
      return { state: 'login', message: 'B 站登录状态已失效，请重新登录。', consoleUrl: platform.consoleUrl };
    }
    const rawList = listRes.json?.items || listRes.json?.list || listRes.json?.toys || listRes.json?.data?.items || listRes.json?.data?.list || (Array.isArray(listRes.json?.data) ? listRes.json.data : Array.isArray(listRes.json) ? listRes.json : []);
    const works = [];
    if (listRes.code === 0 && Array.isArray(rawList)) {
      for (const item of rawList.slice(0, 20)) {
        if (!item || typeof item !== 'object') continue;
        const id = String(item.id ?? item.toy_id ?? item.toyId ?? '').trim();
        if (!id) continue;
        works.push({
          id: id.slice(0, 40),
          title: String(item.title || item.name || `Toy ${id}`).slice(0, 48),
          status: String(item.status_text || item.audit_status_text || item.status || item.state || '').slice(0, 40) || null,
          visibility: item.visibility ? String(item.visibility).slice(0, 24) : null,
          url: safeLink(item.url || item.play_url || item.preview_url || item.link),
          updatedAt: item.updated_at || item.updatedAt || item.mtime || null,
        });
      }
    }
    const currentWork = workId ? (works.find((w) => w.id === workId) || null) : null;
    let reviewInfo = null;
    if (reviewRes && reviewRes.code === 0) {
      const rd = reviewRes.json?.data ?? reviewRes.json;
      const list = Array.isArray(rd) ? rd : Array.isArray(rd?.items) ? rd.items : rd && typeof rd === 'object' ? [rd] : [];
      const parsed = list.slice(0, 5).map((r) => ({
        id: String(r.id ?? r.toy_id ?? r.toyId ?? workId ?? '').slice(0, 40) || null,
        title: String(r.title || r.name || '').slice(0, 48) || null,
        version: r.version != null ? String(r.version).slice(0, 32) : null,
        result: String(r.result || r.audit_result || r.status || '').slice(0, 48) || null,
        reason: T.redact(String(r.reason || r.receipt || r.message || r.reject_reason || '')).slice(0, 300) || null,
        url: safeLink(r.url || r.link),
      })).filter((r) => r.id || r.result || r.reason);
      if (parsed.length) reviewInfo = workId ? (parsed.find((r) => r.id === workId) || parsed[0]) : parsed;
      else if (reviewRes.stdout && reviewRes.stdout.trim() && !reviewRes.json) {
        reviewInfo = { text: T.redact(reviewRes.stdout.trim()).slice(0, 600) };
      }
    }
    const rawNotifs = notifyRes.json?.items || notifyRes.json?.notifications || notifyRes.json?.list || notifyRes.json?.data?.items || (Array.isArray(notifyRes.json?.data) ? notifyRes.json.data : []);
    const notifications = notifyRes.code === 0 && Array.isArray(rawNotifs)
      ? rawNotifs.slice(0, 8).map((n) => ({
        id: n.id != null ? String(n.id).slice(0, 40) : null,
        category: n.category_name || n.category || null,
        title: T.redact(String(n.title || n.subject || '')).slice(0, 80) || null,
        content: T.redact(String(n.content || n.message || n.summary || '')).slice(0, 180) || null,
        at: n.created_at || n.createdAt || n.time || null,
      })).filter((n) => n.title || n.content)
      : [];
    const rawVideos = videoRes?.json?.items || videoRes?.json?.videos || videoRes?.json?.data?.items || (Array.isArray(videoRes?.json?.data) ? videoRes.json.data : []);
    const boundVideos = videoRes && videoRes.code === 0 && Array.isArray(rawVideos)
      ? rawVideos.slice(0, 10).map((v) => ({
        bvid: String(v.bvid || v.bv_id || v.id || '').slice(0, 32) || null,
        title: String(v.title || '').slice(0, 60) || null,
        url: safeLink(v.url || (v.bvid ? `https://www.bilibili.com/video/${v.bvid}` : null)),
      })).filter((v) => v.bvid || v.title)
      : [];
    return {
      state: 'ready',
      account: status.account || null,
      workId,
      consoleUrl: platform.consoleUrl,
      currentWork,
      works,
      listError: listRes.code === 0 ? null : (T.messageOf(listRes) || null),
      reviewInfo,
      notifications,
      ...(workId ? { boundVideos } : {}),
    };
  }

  async logoutPlatform(session, id) {
    const game = this.requireGame(session);
    const platform = this.platform(id);
    if (!['bilibili', 'douyin', 'taptap', 'xiaohongshu'].includes(id)) {
      throw new UserError(`${platform.name}请在其专属卡片中切换账号。`, 'BAD_STEP');
    }
    const tool = platform.find();
    if (!tool) throw new UserError(`还没有安装${platform.toolName}。`, 'NO_TOOL');
    const exec = id === 'douyin' && platform.runCli ? platform.runCli : T.run;
    const res = await exec(tool, ['logout', '--json'], { cwd: game.dir, timeoutMs: 30_000 });
    this.statuses.delete(this.statusKey(id, game.dir));
    for (const [key, item] of this.stats) if (item.platform === id) this.stats.delete(key);
    if (res.code !== 0 && !/未登录|not logged|not signed|anonymous/i.test(T.messageOf(res))) {
      throw new UserError(T.messageOf(res) || `退出${platform.name}登录失败。`, 'LOGOUT_FAILED');
    }
    return { ok: true, platform: id, loggedOut: true, message: `已退出${platform.name}登录。` };
  }

  qualityDir(key) { return path.join(this.home, 'quality', key); }

  qualityState(game) {
    const job = this.quality.get(game.key);
    if (job?.running) return { running: true, since: job.since };
    const file = path.join(this.qualityDir(game.key), 'report', 'report.json');
    const raw = fs.existsSync(file) ? F.readJson(file, null) : null;
    const report = raw ? normalizeQuality(raw, (name) => name) : null;
    const source = raw ? F.readJson(path.join(this.qualityDir(game.key), 'source.json'), {}) : {};
    return { running: false, error: job?.error || null, report, quick: Boolean(raw && source.quick), partial: Boolean(raw?.partial), stale: Boolean(raw && source.hash !== this.analyse(game, 'taptap').packageHash) };
  }

  qualityShot(session, file) {
    const game = this.requireGame(session);
    const listed = this.qualityState(game).report?.shots.some((s) => s.file === file);
    const target = [['report', 'shots'], ['report']].map((p) => path.join(this.qualityDir(game.key), ...p, path.basename(String(file)))).find((f) => fs.existsSync(f));
    if (!listed || !target) throw new UserError('找不到这张截图。');
    const image = fs.readFileSync(target);
    if (image.length > 680 * 1024) throw new UserError('截图太大，无法在这里显示。');
    return { image: `data:image/jpeg;base64,${image.toString('base64')}` };
  }

  async playGuide(session, topic = '') {
    this.requireGame(session);
    const status=await this.status('taptap');
    if (!status.installed) throw new UserError('安装 TapTap Play 官方工具后可查阅完整指南。','NO_TOOL');
    const cleanTopic = typeof topic === 'string' && /^[a-z0-9_-]{1,32}$/i.test(topic.trim()) ? topic.trim() : '';
    const result=await T.run(status.tool,['guide', ...(cleanTopic ? [cleanTopic] : [])],{timeoutMs:30000});
    if (result.code!==0 || !result.stdout.trim()) throw new UserError(T.messageOf(result)||'读取指南失败。');
    return {text:T.redact(result.stdout).slice(0,240000), ...(cleanTopic ? { topic: cleanTopic } : {})};
  }

  async startQuality(session,quick=false) {
    const game = this.requireGame(session);
    if (this.quality.get(game.key)?.running) throw new UserError('正在实测，请等它结束。', 'BUSY');
    const status = await this.status('taptap');
    if (!status.installed) throw new UserError('还没有安装 TapTap Play 官方工具。', 'NO_TOOL');
    const plan = this.analyse(game, 'taptap');
    const home = this.qualityDir(game.key);
    const target = path.join(home, 'game');
    F.removeOwned(target, home);
    F.writeTree(target, plan.files);
    const playwright = resolvePlaywrightPath(this.home, this.playwrightOverride) || path.join(__dirname, '..', 'vendor', 'playwright-core');
    const browser = process.platform === 'win32' ? resolveBrowserExecutable(null) : null;
    const job = { running: true, since: this.now() };
    this.quality.set(game.key, job);
    job.promise = T.run(status.tool, ['quality', target, '--out', path.join(home, 'report'), '--json', ...(quick?['--quick']:[])], { timeoutMs: 900_000, playwright, browser }).then((result) => {
      const done = Boolean(result.json?.observations);
      if (done) F.writeJson(path.join(home, 'source.json'), { hash: plan.packageHash, quick });
      Object.assign(job, { running: false, error: done ? null : T.messageOf(result) || '官方实测没有完成。' });
    }, (error) => Object.assign(job, { running: false, error: T.redact(error.message) }));
    return { started: true };
  }

  async startShare(session, variant) {
    const game = this.requireGame(session);
    if (variant !== 'original') this.platform(variant);
    this.variantFiles(game, variant);
    const share = await this.preview.share(game.key, variant, SHARE_MS);
    return { ...share, code: qr(share.url) };
  }

  stopShare() { this.preview.stopShare(); return { ok: true }; }

  loginView(platform, job, extra = {}) {
    if (!job) return { state: 'idle', platform, ...extra };
    let code = null;
    if (job.url) {
      try { code = qr(job.url); } catch {}
    }
    return {
      state: job.state,
      platform,
      url: job.url || null,
      userCode: job.userCode || null,
      qr: code,
      expiresAt: job.expiresAt || null,
      error: job.error || null,
      ...(job.code ? { code: job.code } : {}),
      ...(job.applyUrl ? { applyUrl: job.applyUrl, applyLabel: job.applyLabel || '申请资格' } : {}),
      ...extra,
    };
  }

  async startLogin(session, { platform, openBrowser = false, force = false } = {}) {
    if (!['bilibili', 'douyin', 'taptap'].includes(platform)) throw new UserError('该平台请使用专属发布卡片连接。', 'BAD_PLATFORM');
    const p = this.platform(platform);
    const tool = p.find();
    if (!tool) throw new UserError(`还没有安装${p.toolName}。`, 'NO_TOOL');
    const game = this.current(session);
    const existing = this.logins.get(platform);
    if (!force && existing && existing.state === 'pending' && existing.url && (!existing.expiresAt || existing.expiresAt > Date.now() + 15_000)) {
      if (openBrowser) this.openUrl(existing.url);
      return this.loginView(platform, existing);
    }
    existing?.cancel?.();
    this.logins.delete(platform);
    const job = startPlatformLogin(platform, tool, {
      force,
      onStateChange: (nextState) => {
        const g = this.current(session);
        if (nextState === 'done') {
          this.statuses.delete(this.statusKey(platform, g?.dir));
          this.status(platform, true, g?.dir).catch(() => {});
        }
      },
    });
    this.logins.set(platform, job);
    try {
      await job.started;
    } catch (error) {
      if (this.logins.get(platform) === job) this.logins.delete(platform);
      throw error;
    }
    if (job.state === 'done') {
      if (this.logins.get(platform) === job) this.logins.delete(platform);
      const st = await this.status(platform, true, game?.dir);
      return { state: 'done', platform, account: st.account || null, blocked: Boolean(st.blocked) };
    }
    if (openBrowser && job.url) this.openUrl(job.url);
    return this.loginView(platform, job);
  }

  async loginStatus(session, { platform, checkNow = false } = {}) {
    if (!['bilibili', 'douyin', 'taptap'].includes(platform)) throw new UserError('该平台暂不支持此登录状态查询。', 'BAD_PLATFORM');
    this.platform(platform);
    const game = this.current(session);
    const job = this.logins.get(platform);
    if (job?.state === 'blocked') {
      this.logins.delete(platform);
      return this.loginView(platform, job);
    }
    if (checkNow || job?.state === 'done') {
      const st = await this.status(platform, true, game?.dir);
      if (st.loggedIn === true || st.blocked) {
        if (job) {
          job.cancel?.();
          this.logins.delete(platform);
        }
        return { state: 'done', platform, account: st.account || null, blocked: Boolean(st.blocked) };
      }
      if (job?.state === 'done') {
        this.logins.delete(platform);
        return { state: 'failed', platform, error: st.detail || '授权尚未生效，请重试。' };
      }
    }
    if (!job) return { state: 'idle', platform };
    if (job.state === 'failed' || job.state === 'blocked') {
      this.logins.delete(platform);
      return this.loginView(platform, job);
    }
    return this.loginView(platform, job);
  }

  cancelLogin(session, { platform } = {}) {
    if (!['bilibili', 'douyin', 'taptap'].includes(platform)) return { ok: true, state: 'idle', platform };
    const job = this.logins.get(platform);
    if (job) {
      job.cancel?.();
      this.logins.delete(platform);
    }
    return { ok: true, state: 'idle', platform };
  }

  prepareToolInstall(session, { platform, upgrade = false } = {}) {
    this.platform(platform);
    if (this.installing.has(platform)) throw new UserError('正在安装官方工具，请稍候。', 'BUSY');
    const spec = describeToolInstall(platform, { upgrade: Boolean(upgrade) });
    const ticket = crypto.randomBytes(16).toString('hex');
    const now = this.now();
    for (const [k, v] of this.installTickets) if (v.expires < now) this.installTickets.delete(k);
    this.installTickets.set(ticket, { session: session || '', platform, upgrade: Boolean(upgrade), expires: now + TICKET_TTL });
    return { ticket, confirm: spec.confirm, toolName: spec.toolName, sourceUrl: spec.sourceUrl, mode: spec.mode };
  }

  async runToolInstall(session, ticketId) {
    const ticket = this.installTickets.get(ticketId);
    this.installTickets.delete(ticketId);
    if (!ticket || ticket.expires < this.now() || (ticket.session && session && ticket.session !== session)) {
      throw new UserError('安装确认已过期，请重新点击。', 'EXPIRED');
    }
    const { platform, upgrade } = ticket;
    if (this.installing.has(platform)) throw new UserError('正在安装官方工具，请稍候。', 'BUSY');
    const plat = this.platform(platform);
    this.installing.add(platform);
    try {
      const installed = await this.installTool(platform, { upgrade, find: () => plat.find() });
      for (const key of [...this.statuses.keys()]) {
        if (key === platform || key.startsWith(`${platform}:`)) this.statuses.delete(key);
      }
      for (const key of [...this.stats.keys()]) {
        if (this.stats.get(key)?.platform === platform) this.stats.delete(key);
      }
      const game = session ? this.current(session) : null;
      if (game && platform === 'douyin') {
        this.updateRecord(game, 'douyin', (item) => {
          if (item.build?.needsUpgrade) delete item.build;
        });
      }
      const status = await this.status(platform, true, game?.dir);
      return { ...installed, installed: Boolean(status.installed), loggedIn: status.loggedIn, account: status.account || null };
    } finally {
      this.installing.delete(platform);
    }
  }

  close() {
    for (const job of this.logins.values()) job.cancel?.();
    this.logins.clear();
    this.red.close();
    this.preview.stop();
    return closeSharedBrowser().catch(() => {});
  }
}

function imageType(data) {
  if (data[0] === 0xff && data[1] === 0xd8) return 'image/jpeg';
  if (data.subarray(0, 4).toString('latin1') === '\x89PNG') return 'image/png';
  if (data.subarray(0, 4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

function imageDimensions(data) {
  const mime = imageType(data);
  if (mime === 'image/png' && data.length >= 24) {
    return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
  }
  if (mime === 'image/jpeg') {
    let i = 2;
    while (i + 9 < data.length) {
      if (data[i] !== 0xff) break;
      const marker = data[i + 1];
      if (marker === 0xd9 || marker === 0xda) break;
      const len = data.readUInt16BE(i + 2);
      if (len < 2 || i + 2 + len > data.length) break;
      if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
        return { height: data.readUInt16BE(i + 5), width: data.readUInt16BE(i + 7) };
      }
      i += 2 + len;
    }
  }
  if (mime === 'image/webp' && data.length >= 30) {
    const chunk = data.toString('ascii', 12, 16);
    if (chunk === 'VP8 ' && data.length >= 30) return { width: data.readUInt16LE(26) & 16383, height: data.readUInt16LE(28) & 16383 };
    if (chunk === 'VP8L' && data.length >= 25) {
      const b = data.readUInt32LE(21);
      return { width: (b & 16383) + 1, height: ((b >>> 14) & 16383) + 1 };
    }
    if (chunk === 'VP8X' && data.length >= 30) return { width: data.readUIntLE(24, 3) + 1, height: data.readUIntLE(27, 3) + 1 };
  }
  return null;
}

function openInSystem(target) {
  const [command, args] = T.WINDOWS ? ['explorer.exe', ['/select,', target]] : process.platform === 'darwin' ? ['open', ['-R', target]] : ['xdg-open', [path.dirname(target)]];
  const child = spawn(command, args, { detached: true, stdio: 'ignore' });
  child.on('error', () => {});
  child.unref();
}

module.exports = { Service, PLATFORMS };
