'use strict';
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const {UserError,readJson,writeJson} = require('./files.cjs');
const listing = require('./itch-listing.cjs');
const cli = require('../platforms/itch.cjs');
const {run} = require('./tools.cjs');
const {login,failures} = require('./itch-login.cjs');
const asset = name => fs.readFileSync(path.join(__dirname,'../ui',name),'utf8');
const error = (message, code='INVALID') => { throw new UserError(message,code); };

function target({project='', channel='html5', version=''}) {
  if (![project,channel,version].every(x=>typeof x==='string')) error('请检查项目、频道和版本。');
  const m = /^(?:https:\/\/([a-z0-9][a-z0-9-]{0,62})\.itch\.io|([a-z0-9][a-z0-9-]{0,62}))\/([a-z0-9][a-z0-9_-]{0,119})\/?$/i.exec(project.trim());
  if (!m) error('请填作品页网址，例如 https://creator.itch.io/game，或 creator/game。');
  const owner = (m[1] || m[2]).toLowerCase(), slug = m[3].toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{0,29}$/.test(channel)) error('频道请用小写英文、数字和短横线，例如 html5。');
  if (version && !/^[a-zA-Z0-9][a-zA-Z0-9.+_-]{0,49}$/.test(version)) error('版本号请使用 50 位以内的英文或数字，例如 1.0.0。');
  return {project:owner+'/'+slug, channel, version, url:'https://'+owner+'.itch.io/'+slug};
}

function page(config) {
  return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark">'+
    '<style>'+asset('itch-session.css')+'</style><body>'+asset('itch-session.html')+
    '<script type="module">import {App} from "@modelcontextprotocol/ext-apps";\nconst config='+
    JSON.stringify(config).replace(/</g,'\\u003c')+';\n'+asset('itch-session.js')+'\n</script></body></html>';
}
function summary(b) {
  if (!b) return null;
  if (!Number.isSafeInteger(b.id) || b.id<=0) error('无法核对频道版本，请更新 butler。');
  return {id:b.id,state:String(b.state||'').slice(0,30), version:String(b.userVersion||b.version||'').slice(0,60)};
}
function latest(s,g) { return s.attempts(g,'itch').findLast(a=>a.step==='itchPush'); }
function guard(s,g) {
  if (latest(s,g)?.state==='running' || s.running.has(g.key+'/itch') || s.building.has(g.key+'/itch')) error('正在打包或上传，请稍候。','BUSY');
  if (latest(s,g)?.state==='unknown') error('上次上传结果未知，请先到后台核对。','UNKNOWN_RESULT');
}

class ItchSession {
  constructor(service, deps={}) {
    this.s=service;
    this.run=deps.run||run;
    this.identity=deps.identity||cli.identity;
    this.login=deps.login||login;
    // Keep only the session binding and access mode across worker restarts.
    // Never serialize login URLs, receipts, credentials or upload tickets here.
    this.cardsFile=path.join(service.home,'itch-cards.json');
    this.flows=new Map();
    try {
      const cards=readJson(this.cardsFile,[]);
      if(Array.isArray(cards))for(const entry of cards.slice(-200)){
        if(!Array.isArray(entry))continue;
        const [id,binding]=entry;
        if(typeof id!=='string'||typeof binding?.status!=='boolean'||!(binding.expires>service.now()))continue;
        const {gameKey,session,status,expires}=binding;
        const cause=binding.cause==='waiting'?'interrupted':Object.hasOwn(failures,binding.cause)?binding.cause:'';
        this.flows.set(id,{gameKey,session,status,expires,cause,kit:binding.kit});
      }
    } catch { /* A damaged cache invalidates old cards, not the other platforms. */ }
    this.locks=new Set();
  }
  async workbench(p) {
    const s=this.s, g=s.requireGame(p.session,p.gameKey);
    if (p.capture===true) s.forget(g,'itch');
    const plan=s.analyse(g,'itch');
    if (!p.gameKey || plan.packageHash!==p.digest) error('作品已变化，请刷新预览。','STALE');
    if (p.capture!==true) return listing.preview(s,g,plan);
    if (plan.working || plan.conflicts.length || plan.issues.some(i=>i.level==='error'))
      error('请先保存平台版本并修复阻断项。');
    const key='listing/'+g.key;
    if (this.locks.has(key)) error('正在取景，请稍候。','BUSY');
    this.locks.add(key);
    try {
      const {images,copy,warning}=await listing.prepare(s,g,undefined,true);
      s.requireGame(p.session,p.gameKey);
      s.forget(g,'itch');
      if (s.analyse(g,'itch').packageHash!==p.digest) error('取景期间游戏已改变，请刷新预览。','STALE');
      return {images,copy,warning};
    } finally { this.locks.delete(key); }
  }
  async openWithListing(p) {
    const g=this.s.requireGame(p.session,p.gameKey);
    if(p.status || p.project || latest(this.s,g)?.dest)return this.open(p);
    const key='listing/'+g.key;
    if (this.locks.has(key)) error('正在取景，请稍候。','BUSY');
    this.locks.add(key);
    try {
      const kit=await listing.prepare(this.s,g,p.listing);
      return this.open(p,kit);
    } finally {this.locks.delete(key);}
  }
  material(p) {
    const {g,f}=this.get(p,true);
    if(!f.kit)error('请在首发卡片查看素材。');
    if(p.reveal){
      this.s.open(path.join(listing.folder(this.s,g,f.kit),'listing.txt'));
      return {ok:true};
    }
    const file=listing.imageFile(this.s,g,f.kit,p.slot);
    const bytes=fs.readFileSync(file);
    if(bytes.length<24 || bytes.toString('hex',0,8)!=='89504e470d0a1a0a')error('原图已变化，请重新取景。');
    if(p.clipboard)return {png:bytes.toString('base64')};
    return {src:'data:image/png;base64,'+bytes.toString('base64')};
  }
  async retake(p) {
    const {g,f}=this.get(p,true);
    if(!f.kit)error('请在首发卡片重新取景。');
    const key='listing/'+g.key;
    if(this.locks.has(key))error('正在取景，请稍候。');
    this.locks.add(key);
    try {
      const kit=await listing.prepare(this.s,g,p.listing,true);
      this.get(p,true);
      f.kit=kit.id;
      this.saveBindings();
      return {images:kit.images,warning:kit.warning};
    } finally { this.locks.delete(key); }
  }
  open(p,kit) {
    const g=this.s.requireGame(p.session,p.gameKey);
    const last=latest(this.s,g);
    const dest=p.project ? target(p) : last?.dest;
    for (const [k,f] of this.flows) if (f.expires<this.s.now()) this.flows.delete(k);
    const cfg={gameKey:g.key,flow:p.flow,status:Boolean(p.status),title:this.s.title(g),project:dest?.project||'',channel:p.channel||dest?.channel||'html5',version:p.version||''};
    if(kit)cfg.listing={copy:kit.copy,images:kit.images,warning:kit.warning};
    this.flows.set(p.flow,{gameKey:g.key,session:p.session,status:cfg.status,kit:kit?.id,expires:this.s.now()+7*86400000});
    while(this.flows.size>200)this.flows.delete(this.flows.keys().next().value);
    this.saveBindings();
    const materials=kit && {dir:kit.dir,files:kit.images.map(i=>listing.names[i.slot]),warning:kit.warning};
    return {html:page(cfg),materials};
  }
  saveBindings() {
    writeJson(this.cardsFile,Array.from(this.flows,([id,{gameKey,session,status,expires,cause,kit}])=>
      [id,{gameKey,session,status,expires,cause,kit}]));
  }
  connectionHint(session,gameKey) {
    if(this.identity())return null;
    const f=Array.from(this.flows.values()).findLast(x=>x.session===session && x.gameKey===gameKey && x.expires>this.s.now() && x.cause);
    if(!f)return null;
    if(f.cause==='waiting')return {headline:'等待官网授权',detail:'请在本机浏览器确认，等待 butler 校验并保存。'};
    return {headline:'itch.io 尚未连接',detail:failures[f.cause]};
  }
  get(p,write=false) {
    const f=this.flows.get(p.flow);
    if (!f || f.gameKey!==p.gameKey || f.session!==p.session || f.expires<this.s.now()) error('卡片已过期，请在原对话重新打开 itch.io 发布卡片。','STALE');
    if (write && f.status) error('进度卡片只可查询，请打开发布卡片。','READ_ONLY');
    const g=this.s.requireGame(p.session,p.gameKey);
    return {g,f};
  }
  state(p) {
    const {g,f}=this.get(p), a=latest(this.s,g);
    const plan=this.s.analyse(g,'itch');
    const installed=Boolean(cli.find());
    return { installed, connected:installed && Boolean(this.identity()), authorizing:this.active?.flow===p.flow,
      loginError:failures[f.cause]||'', busy:this.s.running.has(g.key+'/itch'), files:plan.files.size,
      issues:plan.issues.filter(i=>i.level==='error').map(i=>i.title).slice(0,3),
      last:a && {id:a.id,dest:a.dest,state:a.state,message:a.message,buildId:a.receipt?.buildId,current:a.digest===plan.packageHash} };
  }
  connect(p) {
    const {f}=this.get(p,true);
    if (this.active) {
      if (this.active.flow===p.flow) return this.active.job.started;
      error('另一个发布卡片正在授权，请先完成或取消。','BUSY');
    }
    const tool=cli.find();
    if (!tool) error('请先安装 butler。','NO_TOOL');
    const job=this.login(tool,(success,cause)=>{
      this.active=null;
      f.cause=success?'':Object.hasOwn(failures,cause)?cause:'incomplete';
      try { this.saveBindings(); } catch { /* The active card still has the result. */ }
      this.s.statuses.delete('itch');
      if (success || f.cause!=='cancelled') {
        f.receipt=crypto.randomUUID();
        this.notify?.({session:p.session,gameKey:p.gameKey,flow:p.flow});
      }
    });
    for(const x of this.flows.values())if(x.session===p.session && x.gameKey===p.gameKey)x.cause='';
    f.cause='waiting';
    this.active={flow:p.flow,job};
    try { this.saveBindings(); } catch { /* Keep the in-memory card usable. */ }
    return job.started;
  }
  cancel(p) {
    this.get(p,true);
    if (this.active?.flow===p.flow) this.active.job.cancel();
    return this.state(p);
  }
  receipt(p) {
    const {f}=this.get(p);
    const ref=f.receipt;
    delete f.receipt;
    return {ref,problem:failures[f.cause]||''};
  }
  async remote(p) {
    this.get(p);
    const dest=target(p);
    const tool=cli.find();
    if (!tool || !this.identity()) error('请先完成本机授权。','AUTH');
    const r=await this.run(tool,['--json','status',dest.project]);
    const data=cli.result(r);
    if (!Array.isArray(data?.channels) || data.target!==dest.project) {
      if (/401|unauthorized|invalid (?:token|key)|no credentials/i.test(r.stdout+' '+r.stderr)) error('授权已失效，请在终端执行 butler logout 后重新授权。','AUTH');
      error('无法读取项目。请确认已保存草稿、网址正确、当前账号有上传权限，网络正常且 butler 支持 JSON 状态查询。','REMOTE');
    }
    if (data.channels.some(c=>!c || typeof c.name!=='string' || !c.name)) error('频道数据不完整，请刷新后再试。','REMOTE');
    const ch=data.channels.find(c=>c.name===dest.channel);
    return {dest, exists:Boolean(ch), uploadId:ch?.uploadId??null, head:summary(ch?.head),pending:summary(ch?.pending)};
  }
  async prepare(p) {
    const {f,g}=this.get(p,true);
    const dest=target(p), s=this.s, identity=this.identity();
    guard(s,g);
    const remote=await this.remote(p);
    if (remote.pending && !/failed|broken|error/i.test(remote.pending.state)) error('频道仍有版本在处理中，请稍后刷新。','BUSY');
    this.get(p,true);
    guard(s,g);
    const build=await s.build(p.session,'itch',g.key);
    this.get(p,true);
    if (!build.ok || build.verification!=='butler-dry-run' || !identity || identity!==this.identity()) error('官方预检或账号校验未通过，请检查授权和 butler 版本。');
    const b=s.record(g).platforms.itch.build;
    const last=s.attempts(g,'itch').findLast(a=>a.step==='itchPush' && a.state==='done' && a.dest?.project===dest.project && a.dest.channel===dest.channel);
    if (last?.digest===b.contentHash) {
      const receiptId=last.receipt?.buildId;
      const received=receiptId && [remote.pending,remote.head].find(b=>b?.id===receiptId);
      if (received) {
        if (/failed|broken|error/i.test(received.state)) error('上次构建处理失败，请查看后台错误并修复后重新打包。','BUILD_FAILED');
        error('当前频道已经是这一版，无需重复上传。','DUPLICATE');
      }
      // The channel list can lag behind a successful push. Allow intentional
      // restores later if the author has changed the channel on the website.
      if (s.now()-Date.parse(last.endedAt||last.startedAt)<15*60000)
        error('已经收到这次上传的回执，频道暂未同步。请刷新进度，15 分钟内不会重复上传同一份包。','PENDING_RECEIPT');
    }
    const ticket=crypto.randomUUID();
    f.ticket={ticket,dest,identity,remote,buildId:b.id,expires:s.now()+150000};
    return {ticket, confirm:{body:'《'+s.title(g)+'》 · '+build.files+' 个文件\n'+dest.url+'\n频道 '+dest.channel+(dest.version?' · v'+dest.version:'')+
      (remote.exists?'\n将更新已有频道，已公开作品的玩家可能立即看到更新。':'\n将新建上传频道。首次上传后还需在后台设置网页试玩和可见范围。')+
      '\n使用当前 butler 授权上传，不修改项目可见性。',confirmText:'确认上传'}};
  }
  async start(p) {
    const {f,g}=this.get(p,true);
    const t=f.ticket, s=this.s;
    delete f.ticket;
    if (!t || t.ticket!==p.ticket || t.expires<s.now() || t.identity!==this.identity()) error('确认已过期或账号发生变化，请重新核对。','STALE');
    const dest=t.dest, key=g.key+'/itch', channel=dest.project+':'+dest.channel;
    const current=await this.remote({...p,...dest});
    this.get(p,true);
    guard(s,g);
    if (JSON.stringify(current)!==JSON.stringify(t.remote) || this.locks.has(channel)) error('频道已有更新，请重新核对。','STALE');
    s.forget(g,'itch');
    const plan=s.analyse(g,'itch');
    s.assertReady(cli,plan);
    const b=s.freshBuild(g,cli,plan), tool=cli.find();
    if (!tool || !b || b.id!==t.buildId || s.packageHash(b)!==b.hash || t.identity!==this.identity() || t.expires<s.now()) error('游戏、授权或安装包已变化，请重新确认。','STALE');
    const attempt={id:crypto.randomUUID(),step:'itchPush',digest:b.contentHash,buildId:b.id,settings:s.settings(g,cli).key,dest,state:'running',startedAt:new Date(s.now()).toISOString()};
    s.updateRecord(g,'itch',item=>item.attempts.push(attempt));
    this.locks.add(channel);
    s.running.set(key,{label:'上传到 itch.io'});
    const args=['--json','push',b.path,channel,'--if-changed'];
    if (dest.version) args.push('--userversion',dest.version);
    const job=this.upload(tool,args,t).then(outcome=>{
      s.updateRecord(g,'itch',item=>Object.assign(item.attempts.find(a=>a.id===attempt.id),outcome,{endedAt:new Date(s.now()).toISOString()}));
    }).finally(()=>{this.locks.delete(channel);s.running.delete(key);});
    this.lastJob=job;
    job.catch(()=>{}); // A persisted "running" entry is recovered as unknown on restart.
    return {started:true,id:attempt.id};
  }
  async upload(tool,args,t) {
    const {dest,remote}=t;
    try {
      const r=await this.run(tool,args,{timeoutMs:720000});
      const v=cli.result(r);
      if (r.spawnError) return {state:'failed',message:'butler 没能启动，没有上传。'};
      if (v?.channel===dest.channel && v.dryRun===false) {
        const skipped=v.skipped===true && v.reason==='if-changed';
        if (skipped || (v.skipped===false && Number.isSafeInteger(v.buildId) && v.buildId>0)) {
          const buildId=skipped?remote.head?.id:v.buildId;
          const message=skipped?'文件没有变化，已跳过上传。':'已上传构建 #'+buildId+'。请核对处理进度和作品可见范围。';
          return {state:'done',message,receipt:{url:dest.url,workId:dest.project,buildId,skipped,summary:message}};
        }
      }
    } catch { /* Never expose raw CLI errors or retry an ambiguous write. */ }
    return {state:'unknown',message:'没有收到完整回执，请先在 itch.io 后台核对频道，避免重复上传。'};
  }
}
module.exports={ItchSession,target,page};
