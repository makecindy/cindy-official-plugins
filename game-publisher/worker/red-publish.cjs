'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { UserError, sha } = require('./files.cjs');
const { run, failureKind, redact } = require('./tools.cjs');
const ID = 'xiaohongshu';
const {submitTool,explain}=require('./red-submit.cjs');
const token = () => crypto.randomBytes(16).toString('hex');
const need = (test, message, code = 'RED_INVALID') => { if (!test) throw new UserError(message, code); };
const valueOf = r => r.json?.data ?? r.json;
const clean = s => String(s || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
const message = (r, fallback) => redact(clean(r.json?.error?.message || r.json?.message || fallback)).slice(0, 220);
const expires = t => typeof t === 'number' ? (t < 1e12 ? t * 1000 : t) : Date.parse(t);
const validId = s => typeof s === 'string' && s.length > 0 && s.length <= 128 && !/[\x00-\x20]/.test(s);

function validRedAuthUrl(raw) {
  if (typeof raw !== 'string' || !raw || raw.length > 2048 || /[\x00-\x1f\x7f\s]/.test(raw)) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    const h = u.hostname.toLowerCase();
    if (h === 'xiaohongshu.com' || h.endsWith('.xiaohongshu.com') || h.endsWith('.xhscdn.com') || h.endsWith('.xhslink.com')) {
      return u.href;
    }
  } catch {}
  return null;
}

// Login prompts stay in memory in the originating view. Never persist CLI output or send it to chat.
function readPrompt(prompt) {
  const file = prompt.qrCodePath;
  need(typeof file === 'string' && path.basename(file) === 'auth-qr.png', '二维码路径无效');
  const parent = path.dirname(file);
  need(/^redminitool-login-[a-zA-Z0-9_-]+$/.test(path.basename(parent)) &&
    !fs.lstatSync(parent).isSymbolicLink() && fs.realpathSync(path.dirname(parent)) === fs.realpathSync(os.tmpdir()), '二维码目录无效');
  const stat = fs.lstatSync(file);
  need(stat.isFile() && stat.nlink === 1 && stat.size < 256 * 1024 && (!process.getuid || stat.uid === process.getuid()), '二维码文件无效');
  const bytes = fs.readFileSync(file);
  const userCode = String(prompt.userCode || '');
  need(bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' && /^[\w-]{1,32}$/.test(userCode), '授权码无效');
  const authUrl = validRedAuthUrl(prompt.authorizeH5Url) || validRedAuthUrl(prompt.authorizeCommonUrl);
  return {
    image: 'data:image/png;base64,' + bytes.toString('base64'),
    userCode,
    ...(authUrl ? { authUrl } : {}),
    expiresAt: Math.min(expires(prompt.expiresAt) || Date.now() + 300000, Date.now() + 600000),
  };
}

// Prefer complete phrases from local game metadata over cutting an introduction mid-word.
function suggestedSlogan(files) {
  let meta;
  try { meta=JSON.parse(files.get('game.json').toString('utf8').replace(/^\uFEFF/,'')); } catch { return ''; }
  for (const raw of [meta?.slogan,meta?.hint,meta?.desc,meta?.description]) {
    if(typeof raw!=='string')continue;
    const parts=clean(raw).split(/[·，。；！、!?！？|]+/).map(x=>x.trim()).filter(Boolean);
    if(!parts.length || parts[0].length>14)continue;
    let line=parts.shift();
    for(const part of parts) {
      if(line.length+1+part.length>14)break;
      line+='，'+part;
    }
    return line;
  }
  return '';
}

class RedPublish {
  constructor(service) { this.s = service; this.login = null; this.forms = new Map(); }
  game(p) {
    need(p.session && p.gameKey, '请重新选择游戏。');
    return this.s.requireGame(p.session, p.gameKey);
  }
  async cli(p, tool, args, timeoutMs = 35000) {
    const game = this.game(p);
    const r = await run(tool, [...args, '--json'], { cwd: game.dir, timeoutMs });
    need(r.code === 0 && r.json && r.json.ok !== false, message(r,'小红书官方工具未返回有效结果，请检查登录和网络。'), 'RED_CLI');
    return valueOf(r);
  }
  async disable(p) {
    const g=this.game(p),tool=this.s.platform(ID).find();
    need(tool && !this.s.running.has(g.key+'/'+ID),'正在发布或找不到官方工具。');
    if(!p.allow)return {title:clean(this.s.title(g)).slice(0,50),dir:g.dir};
    if(this.login?.key===g.key)this.login.stop();
    const r=await this.cli(p,tool,['agent-management','off','--project',g.dir]);
    need(r.agentManagement==='off','关闭失败，请刷新重试。');
    for(const [id,f] of this.forms)if(f.gameKey===g.key)this.forms.delete(id);
    this.s.statuses.delete(this.s.statusKey(ID,g.dir));
    return {disabled:true};
  }
  async connect(p) {
    const game = this.game(p);
    const tool = this.s.platform(ID).find();
    need(tool, '请先安装小红书官方工具 redminitool。', 'NO_TOOL');
    if (this.login?.child && this.login.state==='failed') await this.login.closed;
    if (this.login && this.login.child) {
      need(this.login.session === p.session && this.login.key === game.key && p.flow === this.login.flow,
        '另一窗口正在扫码，请先完成或取消。', 'BUSY');
      return { loginId: this.login.id };
    }
    let info = await this.s.platform(ID).status(tool, { cwd: game.dir });
    this.game(p);
    if (info.cliWindowsFchmod) throw new UserError(info.detail, 'WINDOWS_FCHMOD');
    if (info.agentManagement === 'off') {
      if (p.allow !== true) return { consent: true, title: clean(this.s.title(game)).slice(0,50), dir: game.dir };
      const enabled = await this.cli(p, tool, ['agent-management','on','--project',game.dir]);
      need(enabled.agentManagement === 'on','没有开启当前游戏的管理权限。');
      info = await this.s.platform(ID).status(tool, { cwd: game.dir });
    }
    this.game(p);
    if (info.loggedIn && !p.switchAccount) {
      this.s.statuses.set(this.s.statusKey(ID,game.dir),{value:{installed:true,tool,...info},at:this.s.now()});
      return {ready:true};
    }
    this.s.statuses.delete(this.s.statusKey(ID, game.dir));
    if (info.loggedIn && p.switchAccount) {
      if (!p.logout) return {logoutConsent:true};
      need(![...this.s.running.keys()].some(k=>k.endsWith('/'+ID)) && !this.login?.child,'正在使用当前账号，请稍后切换。','BUSY');
      const result=await this.cli(p,tool,['logout']);
      need(result.loggedOut,'未能退出当前账号。');
      this.forms.clear();
    }
    need(info.agentManagement === 'on' && info.loggedIn !== null, info.detail || '暂时无法登录小红书。');
    need(!this.login?.child, '已有登录正在进行。', 'BUSY');
    if(p.resume)return {needsLogin:true};
    const child = spawn(tool.command, [...tool.prefix, 'login', '--method', 'qr', '--json'], {
      cwd: game.dir, windowsHide:true, shell:false, stdio:['ignore','ignore','pipe']
    });
    const job = this.login = { session:p.session, key:game.key, flow:p.flow, id:token(), child, state:'waiting' };
    job.closed = new Promise(resolve => child.once('close',resolve));
    let buffer = '';
    const clear = () => { clearTimeout(job.timer); job.prompt = null; buffer = ''; };
    job.stop = (reason = '扫码已取消。') => {
      clear();
      if (!job.child) return;
      job.state = 'failed'; job.error = reason;
      child.kill('SIGTERM');
      setTimeout(() => { if (job.child) child.kill('SIGKILL'); }, 2500).unref();
    };
    job.timer = setTimeout(() => job.stop('二维码已过期，请刷新。'), 600000);
    job.timer.unref();
    child.stderr.setEncoding('utf8').on('data', chunk => {
      if (job.state !== 'waiting') return;
      buffer += chunk;
      if (buffer.length > 65536) return job.stop('二维码读取失败，请重试。');
      const lines = buffer.split(/\r?\n/); buffer = lines.pop();
      for (const line of lines) {
        if (!line.startsWith('AUTH_PROMPT:')) continue;
        try {
          job.prompt = readPrompt(JSON.parse(line.slice('AUTH_PROMPT:'.length)));
          clearTimeout(job.timer);
          job.timer = setTimeout(() => job.stop('二维码已过期，请刷新。'), Math.max(1,job.prompt.expiresAt - Date.now()));
          job.timer.unref();
        } catch { job.stop('二维码读取失败，请更新小红书官方工具后重试。'); }
      }
    });
    const finish = code => {
      clear(); job.child = null;
      this.s.statuses.delete(this.s.statusKey(ID,game.dir));
      if (job.state !== 'waiting') return;
      job.state = code === 0 ? 'ready' : 'failed';
      if (code !== 0) job.error = '登录未完成或二维码已过期，请重新扫码。';
      else if(p.sessionCard && this.login===job){
        // An app can be suspended while the user is on their phone. Wake the
        // originating conversation independently of page polling.
        job.receipt={ref:token(),expires:Date.now()+300000};
        this.onSessionLogin?.({session:job.session,gameKey:job.key,flow:job.flow});
      }
    };
    child.once('error', () => finish(-1));
    child.once('close', finish);
    return { loginId: job.id };
  }
  async loginReceipt(p) {
    const job=this.login;
    if(!job?.receipt || job.state!=='ready' || job.session!==p.session ||
       job.key!==p.gameKey || job.flow!==p.flow)return null;
    const {ref,expires}=job.receipt;
    delete job.receipt; // The worker event and the view can race. Only one wins.
    const current=()=>this.login===job && Date.now()<expires && this.s.current(p.session)?.key===job.key;
    if(!current())return null;
    const tool=this.s.platform(ID).find();
    const receipt={ref,phase:'unverified'};
    try{
      const [who]=await Promise.all([this.identity(p,tool),this.s.status(ID,true,this.game(p).dir)]);
      if(!current())return null;
      const game=this.game(p);
      const last=this.s.record(game).platforms[ID]?.red;
      if(!last)receipt.phase='form';
      else if(last.owner!==who.owner)receipt.phase='otherAccount';
      else {
        receipt.phase='unavailable';
        const result=await this.fetchReview(p,game,tool,last);
        const latest=this.s.record(game).platforms[ID]?.red;
        if(latest?.owner!==who.owner || latest.appId!==last.appId || latest.version!==last.version)return null;
        receipt.phase=result.phase;
        receipt.version=result.version;
      }
    }catch{ /* Do not send raw platform errors, handles or login data to chat. */ }
    return current()?receipt:null;
  }
  poll(p) {
    const job = this.login;
    need(job && p.session === job.session && p.gameKey === job.key && p.flow === job.flow && p.loginId === job.id, '此二维码已失效。', 'EXPIRED');
    if (p.cancel || this.s.current(p.session)?.key !== job.key) job.stop();
    return { state:job.state, error:job.error, ...(job.prompt || {}) };
  }
  close() { this.login?.stop(); this.forms.clear(); }
  async identity(p, tool) {
    const who = await this.cli(p, tool, ['whoami']);
    need(validId(who.creatorId), '未能确认小红书账号，请重新扫码。', 'NO_LOGIN');
    return { owner:sha(who.creatorId), account:clean(who.displayName || who.creatorId).slice(0,50) };
  }
  async apps(p,tool) {
    const apps = [];
    for(let i=1;i<=100;i++){
      const page = await this.cli(p, tool, ['list','--page-num',String(i),'--page-size','100']);
      need(Array.isArray(page.apps) && Number.isInteger(page.total), '无法核对当前作品列表，已停止创建。');
      apps.push(...page.apps.map(a => ({ appId:a.appId, appName:clean(a.appName), version:a.version, status:a.status, auditStatus:a.auditStatus })));
      if (apps.length >= page.total) return apps;
      need(page.apps.length, '作品列表不完整，请重试。');
    }
    throw new UserError('作品列表过长，未能排除重名。');
  }
  async form(p) {
    const game=this.game(p), tool=this.s.platform(ID).find();
    need(tool, '找不到小红书官方工具。');
    const who = await this.identity(p,tool);
    if(p.resumeJob){
      for(const [formId,f] of this.forms){
        if(f.session!==p.session||f.gameKey!==p.gameKey||f.flow!==p.flow||f.owner!==who.owner||f.expires<=Date.now())continue;
        if(f.job?.state==='running'||f.job?.previewImage)return {formId,recover:f.job.attemptId};
      }
    }
    const [config, apps] = await Promise.all([this.cli(p,tool,['config']),this.apps(p,tool)]);
    this.game(p);
    const options = items => (items || []).filter(x=>x.code && x.showOption!==false).map(x=>({code:x.code,name:x.name||x.title||x.code}));
    const categories=options(config.categories);
    need(categories.length,'无法读取发布类目，请重新连接。');
    const record=this.s.record(game).platforms[ID] || {};
    const last=record.red?.owner===who.owner ? record.red : null;
    const defaults={slogan:suggestedSlogan(this.s.previewOriginal(game))};
    if(last) Object.assign(defaults,{appId:last.appId,appName:last.appName,version:last.version,slogan:last.slogan,category:last.category});
    const draft=record.redDrafts?.find(x=>x.owner===who.owner)?.fields;
    const lastSubmitted=last && record.attempts?.some(a=>a.step==='redSubmit' && a.state==='done' &&
      a.receipt?.workId===last.appId && a.receipt.version===last.version && a.digest===this.s.analyse(game,ID).packageHash);
    const form={ ...who, apps, categories, permissions:options(config.authorizations), abilities:options(config.advancedAbilityOptions),
      price:config.configs?.canSetPaid==='true'?{min:config.configs.minPrice,max:config.configs.maxPrice}:null,
      reward:config.configs?.canSetReward==='true', defaults, draft, lastSubmitted:Boolean(lastSubmitted), hits:this.s.xhsCapabilities(p.session,p.gameKey).hits.map(x=>x.title) };
    const id=token();
    for(const [key,f] of this.forms) if(f.job?.state!=='running' && (f.expires<Date.now() || (f.session===p.session && f.flow===p.flow)))this.forms.delete(key);
    this.forms.set(id,{...form,tool,flow:p.flow,session:p.session,gameKey:p.gameKey,expires:Date.now()+1800000});
    const {owner, ...publicForm}=form;
    return {...publicForm,formId:id};
  }

  saveDraft(p) {
    const game=this.game(p), f=this.lookup(p), raw=p.fields||{};
    const appId=raw.appId||'';
    need(!appId || f.apps.some(a=>a.appId===appId),'请重新选择发布目标。');
    // Never persist login data, opt-ins, permissions or pricing as a draft.
    const fields={appId,appName:clean(raw.appName).slice(0,14),slogan:clean(raw.slogan).slice(0,14),
      version:clean(raw.version).slice(0,29),category:f.categories.some(c=>c.code===raw.category)?raw.category:''};
    this.s.updateRecord(game,ID,item=>{
      item.redDrafts=[...(item.redDrafts||[]).filter(x=>x.owner!==f.owner).slice(-7),{owner:f.owner,fields}];
    });
    return {saved:true};
  }
  async reviewStatus(p) {
    const game=this.game(p),f=this.lookup(p);
    const last=this.s.record(game).platforms[ID]?.red;
    need(last && last.owner===f.owner && last.appId===p.appId,'请在原提审账号下查看这款作品。');
    await this.verifyAccount(p,f);
    return this.fetchReview(p,game,f.tool,last);
  }
  async fetchReview(p,game,tool,last) {
    const result=await this.cli(p,tool,['status','--app-id',last.appId]);
    need(result.appId===last.appId,'平台返回的作品不匹配，请重试。');
    const current=result.version===last.version;
    const phase=!current?'different':result.auditStatus===1||result.status===1?'reviewing':
      result.auditStatus===3||result.status===3?'rejected':result.auditStatus===4?'withdrawn':
      result.status===4?'offline':result.status===2?'live':result.auditStatus===2?'approved':'pending';
    this.game(p);
    this.s.updateRecord(game,ID,item=>{
      if(item.red?.owner!==last.owner || item.red.appId!==last.appId || item.red.version!==last.version)return;
      const attempt=item.attempts.slice().reverse().find(a=>a.step==='redSubmit' && a.receipt?.workId===last.appId && a.receipt.version===last.version);
      if(attempt)attempt.review={phase,checkedAt:new Date().toISOString()};
    });
    return {appId:last.appId,appName:last.appName,version:last.version,currentVersion:clean(result.version),phase};
  }
  lookup(p) {
    const f=this.forms.get(p.formId);
    need(f && f.session===p.session && f.gameKey===p.gameKey && f.flow===p.flow && f.expires>Date.now(),'连接已过期，请重新连接。','EXPIRED');
    return f;
  }
  async verifyAccount(p, f) {
    const now=await this.identity(p,f.tool);
    need(now.owner===f.owner,'小红书账号已切换，请重新核对。','ACCOUNT_CHANGED');
    this.game(p);
  }
  async target(p, f, fields) {
    if(!fields.appId){
      const apps=await this.apps(p,f.tool);
      need(!apps.some(a=>a.appName===fields.appName),'当前账号已有同名小工具，请选中原作品更新。','DUPLICATE');
      return;
    }
    need(f.apps.some(a=>a.appId===fields.appId),'请从当前账号选择作品。');
    const a=await this.cli(p,f.tool,['status','--app-id',fields.appId]);
    need(a.appId===fields.appId && /^\d+\.\d+\.\d+$/.test(a.version),'无法核对已有作品和版本。');
    need(a.status!==1 && a.auditStatus!==1,'这个作品正在审核中，请先查看审核结果。','BUSY');
    const parts=fields.version.split('.').map(Number), old=a.version.split('.').map(Number);
    const i=parts.findIndex((v,j)=>v!==old[j]);
    need(i>=0 && parts[i]>old[i],'版本号须高于当前版本 '+a.version+'。');
  }
  review(f, data, preview=false) {
    const appName=clean(data.appName), slogan=clean(data.slogan), version=clean(data.version);
    need(appName && appName.length<=14,'名称需 1 到 14 个字符。');
    need(/^(0|[1-9]\d{0,8})(\.(0|[1-9]\d{0,8})){2}$/.test(version),'版本号请用 1.0.0 这样的格式。');
    if(preview)return {appName,version};
    need(slogan && slogan.length<=14,'简介需 1 到 14 个字符。');
    need(f.categories.some(o=>o.code===data.category),'请选择类目。');
    const fields={appName,slogan,version,categories:[data.category]};
    if(data.appId){
      need(validId(data.appId) && f.apps.some(a=>a.appId===data.appId),'作品不属于当前账号。');
      fields.appId=data.appId;
    }else{
      need(data.priceMode==='free'||data.priceMode==='paid','首次发布请选择免费或付费。');
      if(data.priceMode==='paid'){
        const price=clean(data.price);
        need(f.price && /^\d+(\.\d)?$/.test(price) && Number(price)>0 && Number(price)>=Number(f.price.min) && Number(price)<=Number(f.price.max),'请检查付费价格和平台限制。');
        fields.paySetting={payMode:1,price};
      }else fields.paySetting={payMode:0};
      if(f.reward)fields.rewardAbility={rewardEnabled:data.reward===true};
    }
    for(const [field,options] of [['authorizations',f.permissions],['advancedAbilities',f.abilities]]){
      if(fields.appId && !data.changePermissions)continue;
      const codes=data[field]||[];
      need(Array.isArray(codes)&&codes.every(c=>options.some(o=>o.code===c)),'请重新核对申请权限。');
      if(codes.length || field==='authorizations' || (fields.appId&&options.length))fields[field]=[...new Set(codes)];
    }
    need(!fields.advancedAbilities?.includes('apiCloudStore')||fields.authorizations?.includes('apiCloudStore'),'开启排行榜时请同时选择头像昵称权限。');
    return fields;
  }
  currentBuild(game){
    this.s.forget(game,ID);
    const plan=this.s.analyse(game,ID);
    this.s.assertReady(this.s.platform(ID),plan);
    const b=this.s.freshBuild(game,this.s.platform(ID),plan);
    need(b?.direct && b.verification==='passed' && !b.issues.some(i=>i.level==='error') && this.s.packageHash(b)===b.hash,'安装包已变化或未通过官方预检，请重新检查。','STALE');
    return b;
  }
  async prepare(p) {
    const game=this.game(p), f=this.lookup(p), preview=p.preview===true;
    const fields=this.review(f,p.fields||{},preview);
    need(!this.s.unknownAttempt(this.s.attempts(game, ID)),'上次结果未知，请先核对平台记录。','UNKNOWN_RESULT');
    await this.verifyAccount(p,f);
    if(!preview)await this.target(p,f,fields);
    const checked=await this.s.build(p.session,ID,p.gameKey);
    need(checked.ok,'打包检查没有通过。');
    const build=this.currentBuild(this.game(p));
    const art=this.s.materials(p.session,{gameKey:game.key,platform:ID});
    need(preview || (art.cover && art.icon),'请补齐封面和图标。');
    const attempts = this.s.attempts(game, ID);
    need(!this.s.unknownAttempt(attempts),'上次结果未知，请先核对平台记录。','UNKNOWN_RESULT');
    const fingerprint=sha(JSON.stringify([f.owner,fields,build.hash,sha(art.icon||""),sha(art.cover||"")]));
    if(!preview)need(!attempts.some(a=>a.step==='redSubmit'&&a.fingerprint===fingerprint&&a.state==='done'),'这份内容已提审，请勿重复提交。','DUPLICATE');
    const ticket=token();
    f.pending={ticket,fields,buildId:build.id,art,fingerprint,preview,expires:Date.now()+150000};
    const acct=/^[a-zA-Z0-9_-]{20,}$/.test(String(f.account||''))?`${f.account.slice(0,6)}…${f.account.slice(-5)}`:f.account;
    if(preview){
      return {
        ticket,
        confirm:{
          body:[
            `作品：《${fields.appName}》 v${fields.version}`,
            `账号：${acct}`,
            '',
            `仅上传游戏包${art.icon?'和图标':''}以生成手机试玩码，不会提交审核或公开。`,
          ].join('\n'),
          confirmText:'生成试玩码',
        },
      };
    }
    const targetApp=fields.appId?f.apps.find(a=>a.appId===fields.appId):null;
    const modeLine=targetApp
      ?`方式：更新《${targetApp.appName}》（${fields.appId}），沿用原收费和赞赏设置`
      :`方式：新建 · ${fields.paySetting.payMode?`付费 ¥${fields.paySetting.price}`:'免费'} · ${fields.rewardAbility?.rewardEnabled?'开启赞赏':'不开启赞赏'}`;
    const labels=(options,values)=>options.filter(o=>values?.includes(o.code)).map(o=>o.name).join('、');
    const perms=[labels(f.permissions,fields.authorizations),labels(f.abilities,fields.advancedAbilities)].filter(Boolean).join('、')||(fields.appId&&!p.fields.changePermissions?'沿用原配置':'无');
    const noteLine=fields.appId
      ?'注意：审核通过后可能自动公开。'
      :'注意：发布后不可切换免费/付费，审核通过后可能自动公开。';
    const body=[
      `作品：《${fields.appName}》 v${fields.version}`,
      `简介：${fields.slogan}`,
      `账号：${acct}`,
      modeLine,
      `类目：${labels(f.categories,fields.categories)}`,
      `权限：${perms}`,
      '',
      '本次将上传安装包、图标和封面并提交审核。',
      noteLine,
    ].join('\n');
    return {ticket,confirm:{body,confirmText:'确认提审'}};
  }
  // Only an explicitly requested, previously confirmed and definitively rejected submission can be retried.
  async retry(p) {
    const game=this.game(p), item=this.s.record(game).platforms[ID];
    const last=item?.attempts?.at(-1);
    const refused=last?.errorCode==='API_REJECTED'||last?.message==='服务端拒绝请求，请检查参数与账号权限';
    need(last?.state==='failed' && last.step==='redSubmit' && refused && !last.retryOf && last.fingerprint &&
      Date.now()-Date.parse(last.endedAt)<1800000,'仅可重试近 30 分钟内明确被拒绝的同一申请一次，请在发布面板核对。','NOT_RETRYABLE');
    const {formId}=await this.form(p);
    const ctx={...p,formId}, f=this.lookup(ctx);
    const draft=f.draft;
    need(draft && !draft.appId && draft.appName===p.title && draft.version===p.version,'原账号、作品名称或版本不一致，请重新核对。','STALE');
    const fields=this.review(f,{...draft,...p.choices,appId:'',appName:draft.appName,slogan:draft.slogan,category:draft.category,version:draft.version});
    const build=this.currentBuild(game);
    const art=this.s.materials(p.session,{gameKey:p.gameKey,platform:ID});
    const fingerprint=sha(JSON.stringify([f.owner,fields,build.hash,sha(art.icon||''),sha(art.cover||'')]));
    need(last.fingerprint===fingerprint&&last.buildId===build.id,'定价、赞赏、权限、账号或内容与上次确认不符，请回面板核对。','STALE');
    const ticket=token();
    f.pending={ticket,fields,buildId:build.id,art,fingerprint,preview:false,retryOf:last.id,expires:Date.now()+60000};
    const {attemptId}=await this.start({...ctx,ticket});
    await this.s.running.get(game.key+'/'+ID)?.job;
    const result=this.result({...ctx,attemptId});
    return {state:result.state,message:result.message,appId:result.appId};
  }
  async start(p) {
    const f=this.lookup(p), game=this.game(p), lock=game.key+'/'+ID;
    const q=f.pending;
    need(q&&q.ticket===p.ticket&&q.expires>Date.now(),'确认已过期，请重试。','EXPIRED');
    delete f.pending;
    await this.verifyAccount(p,f);
    if(!q.preview)await this.target(p,f,q.fields);
    const build=this.currentBuild(this.game(p));
    need(q.buildId===build.id && JSON.stringify(q.art)===JSON.stringify(this.s.materials(p.session,{gameKey:game.key,platform:ID})),'游戏或素材已改变，请重新确认。','STALE');
    need(!this.s.running.has(lock)&&!this.s.building.has(lock),'已有任务正在处理。','BUSY');
    const attemptId=token(), step=q.preview?'redPreview':'redSubmit';
    this.s.updateRecord(game,ID,item=>{
      need(!this.s.unknownAttempt(item.attempts),'请先核对上次提交。','UNKNOWN_RESULT');
      need(q.preview||!item.attempts.some(a=>a.state==='done'&&a.step===step&&a.fingerprint===q.fingerprint),'这份内容已提审。','DUPLICATE');
      if(q.retryOf)need(item.attempts.at(-1)?.id===q.retryOf && item.attempts.at(-1)?.state==='failed','发布记录已变化，请刷新。','STALE');
      item.attempts.push({id:attemptId,step,state:'running',...(q.retryOf?{retryOf:q.retryOf}:{}),account:f.account,buildId:build.id,digest:build.contentHash,
        settings:this.s.settings(game,this.s.platform(ID)).key,startedAt:new Date().toISOString(),fingerprint:q.fingerprint});
    });
    f.job={attemptId,state:'running',message:'正在校验安装包与素材…'};
    const job=this.execute(p,f,q,game,build,attemptId).catch(()=>{
      f.job={attemptId,state:'unknown',message:'回执保存失败，请在小红书核对状态，暂勿重复提交。'};
    }).finally(()=>this.s.running.delete(lock));
    this.s.running.set(lock,{job,label:q.preview?'生成手机试玩码':'提交小红书审核',step,since:Date.now()});
    return {attemptId};
  }
  result(p) {
    const f=this.lookup(p);
    need(f.job && f.job.attemptId===p.attemptId,'找不到此发布任务。');
    return f.job;
  }
  async execute(p,f,q,game,build,attemptId) {
    let tmp, submitted=false, outcome, previewImage;
    const fields=q.fields;
    try{
      tmp=fs.mkdtempSync(path.join(os.tmpdir(),'game-publisher-red-'));
      const paths={}, checks={}, ids={};
      const data={pkg:fs.readFileSync(build.path)};
      for(const k of ['icon','cover'])if(q.art[k])data[k]=Buffer.from(q.art[k].split(',')[1],'base64');
      need(sha(data.pkg)===build.hash,'安装包已改变。');
      const parts=q.preview?(data.icon?['pkg','icon']:['pkg']):['pkg','icon','cover'];
      const args=(k,flag)=>['upload','--type',k==='pkg'?'pkg':'image','--file',paths[k],flag];
      for(const k of parts){
        const ext=k==='pkg'?'.zip':q.art[k].startsWith('data:image/png;')?'.png':'.jpg';
        paths[k]=path.join(tmp,k+ext);
        fs.writeFileSync(paths[k],data[k],{mode:0o600});
        const r=await this.cli(p,f.tool,args(k,'--dry-run'));
        need(r.dryRun && r.file?.sha256===sha(data[k]) && /^[a-f0-9]{32}$/i.test(r.file.md5),'官方文件预检未通过。');
        checks[k]=r.file;
        ids[k+'FileId']='local-'+k;
      }
      const input=path.join(tmp,'request.json'), action=q.preview?'preview':'submit';
      const write=()=>fs.writeFileSync(input,JSON.stringify({...q.preview?{appName:fields.appName,version:fields.version}:fields,...ids,md5:checks.pkg.md5}),{mode:0o600});
      const validate=async()=>{write();need((await this.cli(p,f.tool,[action,'--file',input,'--dry-run'])).dryRun,'提审资料预检失败。');};
      await validate();
      for(const k of parts){
        f.job.message='正在上传'+({pkg:'游戏',icon:'图标',cover:'封面'})[k]+'…';
        await this.verifyAccount(p,f);
        const key=sha(JSON.stringify([f.owner,k,checks[k].sha256]));
        const saved=this.s.record(game).platforms[ID]?.redFiles?.find(x=>x.key===key && Date.now()-x.at<1800000);
        if(saved){ids[k+'FileId']=saved.fileId;continue;}
        const r=await this.cli(p,f.tool,args(k,'--yes'),180000);
        need(validId(r.fileId)&&r.sha256===checks[k].sha256&&r.md5===checks[k].md5,'上传回执与文件不一致，已停止提审。');
        ids[k+'FileId']=r.fileId;
        this.s.updateRecord(game,ID,item=>{item.redFiles=[...(item.redFiles||[]).slice(-8),{key,at:Date.now(),fileId:r.fileId}];});
      }
      await validate();
      await this.verifyAccount(p,f);
      need(this.currentBuild(this.game(p)).id===build.id,'内容已改变，未提审。','STALE');
      f.job.message=q.preview?'正在生成试玩码…':'正在提交审核…';
      const qrFile=path.join(tmp,'preview.png');
      submitted=!q.preview;
      const r=await run(q.preview?f.tool:submitTool(f.tool),[action,'--file',input,...(q.preview?['--qr-out',qrFile]:[]),'--yes','--json'],{cwd:game.dir,timeoutMs:120000});
      if(r.code!==0 || r.json?.ok===false){
        if(r.json?.error?.code!=='OUTCOME_UNKNOWN' && failureKind(r)==='failed') submitted=false;
        if(!q.preview && r.json?.error?.code==='API_REJECTED'){
          submitted=false;
          throw new UserError(explain(r.stderr),'API_REJECTED');
        }
        throw new UserError(message(r,'平台未返回成功回执。'));
      }
      const result=valueOf(r);
      if(q.preview){
        need(result?.previewUrl && fs.existsSync(qrFile),'未收到手机试玩码，请重试。');
        previewImage='data:image/png;base64,'+fs.readFileSync(qrFile).toString('base64');
        outcome={state:'done',receipt:{summary:'手机试玩码已生成，尚未提审。'}};
      }else{
        need(validId(result?.appId)&&(!fields.appId||result.appId===fields.appId),'作品编号缺失或不符。');
        outcome={state:'done',receipt:{workId:result.appId,version:fields.version,summary:'已提交审核 · v'+fields.version+' · 作品编号 '+result.appId}};
      }
    }catch(e){
      outcome={state:submitted?'unknown':'failed',...(e.code==='API_REJECTED'?{errorCode:e.code}:{}),message:submitted?'提审结果未知，请先查询作品状态，勿重复提交。':(e instanceof UserError?e.message:'处理失败，未提交审核。')};
    }finally{if(tmp)fs.rmSync(tmp,{recursive:true,force:true});}
    this.s.updateRecord(game,ID,item=>{
      const a=item.attempts.find(x=>x.id===attemptId);
      Object.assign(a,outcome,{endedAt:new Date().toISOString()});
      if(outcome.receipt?.workId)item.redDrafts=(item.redDrafts||[]).filter(x=>x.owner!==f.owner);
      if(outcome.receipt?.workId)item.red={owner:f.owner,appId:outcome.receipt.workId,version:fields.version,appName:fields.appName,slogan:fields.slogan,category:fields.categories[0]};
    });
    f.job={attemptId,state:outcome.state,message:outcome.message||outcome.receipt.summary,previewImage,appId:outcome.receipt?.workId};
    return outcome;
  }
}
module.exports={RedPublish,readPrompt};
