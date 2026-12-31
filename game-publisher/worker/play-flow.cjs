'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const F = require('./files.cjs');
const V = require('./variants.cjs');
const T = require('./tools.cjs');
const R = require('./play-remote.cjs');
const { fail, snap, stateName, invoke, checked, scratch } = R;
const follow = require('./play-follow.cjs');
const platform = 'taptap';
const token = () => crypto.randomBytes(16).toString('hex');
const uncertain = '结果待核对，请先刷新线上状态，不要重复提交。';
const stale = () => fail('作品、账号或版本已变化。请刷新后重新确认。', 'STALE');
const needsRecovery = (marker,r) => marker && (marker.unfinished || marker.head!==r.head || !r.behind);
const same = (a,b) => a && b && a.fingerprint === b.fingerprint;
const label = { apply:'申请推荐',reply:'回复评审',recheck:'请求复核',rollback:'回退线上版本',sync:'同步平台版本',resolve_sync:'确认已合并冲突',resolve:'核对上次操作' };
const toSnapshot = s => snap(s) || fail('请指定完整的 20 位版本编号。','BAD_SNAPSHOT');

function matches(op, r) {
  if (!op || op.id !== r.id) return false;
  if (op.action === 'apply') return r.reviewSnapshot === op.snapshot && (r.active || r.applicationId !== op.previousApplication);
  if (op.action === 'rollback') return r.live === op.snapshot || r.candidate === op.snapshot && op.previousCandidate!==op.snapshot;
  return r.round === op.round && r.applicationId === op.previousApplication &&
    r.issues.some(i => i.thread === op.thread && i.replies.slice(op.replies).some(v =>
      v.by === 'author' && v.recheck === (op.action === 'recheck') && F.sha(v.message) === op.messageHash));
}

class PlayFlow {
  constructor(service) {
    this.s = service;
    this.tickets = new Map();
    this.busy = new Set();
  }

  record(game) { return this.s.record(game).platforms.taptap || {}; }
  update(game, fn) { return this.s.updateRecord(game, platform, fn); }
  locked(game) { return this.busy.has(game.key); }
  guard(game) {
    const lock = game.key + '/taptap';
    if (this.locked(game) || this.s.running.has(lock) || this.s.building.has(lock)) fail('Play 正在处理另一项操作，请稍后再试。','BUSY');
  }
  assertPublishable(game) {
    this.guard(game);
    const item = this.record(game);
    if (item.playPending || item.attempts?.at(-1)?.state==='unknown' || item.attempts?.at(-1)?.receipt?.pending) fail(uncertain,'UNKNOWN_RESULT');
    if (item.mergePending) fail('请先处理同步冲突。','PLAY_CONFLICT');
  }
  async exclusive(game, fn) {
    this.guard(game);
    this.busy.add(game.key);
    try { return await fn(); } finally { this.busy.delete(game.key); }
  }

  async inspect(session, game, requireReview = true) {
    const bound = R.binding(game);
    if (!bound) fail('尚未关联已发布的 TapTap Play 作品。','NOT_BOUND');
    const status = await this.s.status(platform,true,game.dir);
    const accountKey = R.accountKey(status);
    const remote = await R.readRemote(status.tool,bound);
    this.s.requireGame(session,game.key);
    if (!same(bound,R.binding(game))) stale();
    if (requireReview && !remote.reviewAvailable) fail('评审信息暂时无法核实，请稍后刷新。','NO_REVIEW');
    return { bound, remote, status, accountKey };
  }

  reconcile(game, ctx) {
    const r = ctx.remote;
    this.update(game,item=>{
      if (item.playPending?.accountKey === ctx.accountKey && matches(item.playPending,r)) delete item.playPending;
      const last = item.attempts.at(-1);
      const target = snap(last?.snapshot || last?.receipt?.snapshot);
      if (!target || last.accountKey && last.accountKey !== ctx.accountKey || last.workId && last.workId !== r.id) return;
      if (last.state !== 'unknown' && !last.receipt?.pending) return;
      if (target === r.community || target === r.live) {
        const summary = target === r.community ? '已核对社区版，上传完成。' : '已核对线上版，上传完成。';
        Object.assign(last,{ state:'done',message:summary,receipt:{ ...last.receipt,pending:false,snapshot:target,summary } });
      } else if (r.latest === target && ['failed','rejected','superseded'].includes(r.check)) {
        Object.assign(last,{state:'failed',message:'该版本未通过基础检查，请修改后再发布。',receipt:null});
      }
    });
  }

  async recoverBinding(session,game) {
    const item=this.record(game);
    const last=item.attempts?.at(-1);
    const build=item.build;
    if (last?.state!=='unknown' || !last.accountKey || !build?.path || last.buildId!==build.id ||
        !/^[0-9]{14}-[0-9a-f]{6}$/.test(build.id) ||
        path.dirname(build.path)!==this.s.buildDir(game,platform,build.id)) return;
    const stateFile=path.join(build.path,stateName);
    if (!fs.existsSync(stateFile) || fs.lstatSync(stateFile).isSymbolicLink()) return;
    const data=F.readJson(stateFile,{});
    const snapshot=snap(last.snapshot);
    if (!snapshot || typeof data.game!=='string' || !data.game || last.workId && last.workId!==data.game ||
        ![data.base,data.pending].includes(snapshot)) return;
    const status=await this.s.status(platform,true,game.dir);
    if (last.accountKey!==R.accountKey(status)) return;
    const remote=await R.readRemote(status.tool,{id:data.game,base:data.base,data},{review:false});
    this.s.requireGame(session,game.key);
    if (![remote.community,remote.live,remote.latest].includes(snapshot) || R.binding(game) ||
        this.record(game).attempts?.at(-1)?.id!==last.id || JSON.stringify(F.readJson(stateFile,{}))!==JSON.stringify(data)) return;
    V.saveState(game,platform,build.path,stateName);
  }

  async status(session, key) {
    const game = this.s.requireGame(session,key);
    const tracking = follow.read(this.s.home,game.key);
    if (!R.binding(game)) await this.recoverBinding(session,game);
    if (!R.binding(game)) return { bound:false, gameKey:game.key, following:!!tracking?.enabled, unknownPublish:this.record(game).attempts?.at(-1)?.state==='unknown' };
    const ctx = await this.inspect(session,game,false);
    const previous=this.record(game);
    if (!this.locked(game) && (previous.playPending || previous.attempts?.at(-1)?.state==='unknown' || previous.attempts?.at(-1)?.receipt?.pending)) this.reconcile(game,ctx);
    const item = this.record(game);
    const last = item.attempts?.at(-1);
    return {
      ...ctx.remote, bound:true, gameKey:game.key, account:ctx.status.account,
      following:!!tracking?.enabled && tracking.id === ctx.bound.id && tracking.expires > this.s.now(),
      conflict:item.mergePending ? {...item.mergePending,recovery:needsRecovery(item.mergePending,ctx.remote)} : null, unknown:item.playPending?.action || null,
      unknownPublish:last?.state==='unknown', pendingPublish:!!last?.receipt?.pending,
    };
  }

  async shots(session, p) {
    const game = this.s.requireGame(session,p.gameKey);
    const {bound,status,remote:r} = await this.inspect(session,game);
    if (!r.round || r.round !== p.round || (p.snapshot && r.reviewSnapshot!==p.snapshot) || !r.shots) stale();
    return scratch(bound,async dir=>{
      const folder=path.join(dir,'.evidence');
      const res=checked(await invoke(status.tool,dir,['recommend','shots','--dir','.','--round',String(r.round),'--out',folder]));
      if (res.round!==r.round || res.snapshot && res.snapshot!==r.reviewSnapshot) stale();
      const images=[];
      for (const file of (res.files || []).slice(0,4)) {
        if (typeof file.path !== 'string' || !fs.existsSync(file.path)) continue;
        const real = fs.realpathSync(file.path);
        if (path.dirname(real)!==fs.realpathSync(folder) || fs.statSync(real).size>3*1024*1024) continue;
        const buf=fs.readFileSync(real);
        if (buf.length<12) continue;
        const type=buf[0]===255 && buf[1]===216?'jpeg':buf.readUInt32BE(0)===0x89504e47?'png':buf.toString('ascii',8,12)==='WEBP'?'webp':null;
        if (type) images.push({ n:file.n, data:'data:image/'+type+';base64,'+buf.toString('base64') });
      }
      return { round:r.round, images, missing:(res.missing||[]).length };
    });
  }

  async plan(game,ctx,p) {
    const {remote:r, status, bound} = ctx;
    const {action} = p;
    if (!Object.hasOwn(label,action)) fail('无效的 Play 操作。','BAD_STEP');
    const item=this.record(game);
    if (action!=='resolve' && (item.playPending || item.attempts?.at(-1)?.state==='unknown')) fail(uncertain,'UNKNOWN_RESULT');
    const common={ action,id:r.id,previousApplication:r.applicationId,accountKey:ctx.accountKey };
    if (action==='resolve') {
      const op=item.playPending;
      if (!op || op.id!==r.id || op.accountKey!==ctx.accountKey || typeof p.succeeded!=='boolean') stale();
      return {...common,opId:op.opId,succeeded:p.succeeded,description:'已在官方后台核对「'+label[op.action]+'」'+(p.succeeded?'已完成':'未执行')+'。仅更新本地记录，不重新发送。'};
    }
    if (item.attempts?.at(-1)?.receipt?.pending && !['reply','recheck'].includes(action)) fail('请先等待基础检查完成。','PENDING');
    if (action==='sync' || action==='resolve_sync') {
      const work=V.workDir(game,platform);
      const merge=item.mergePending;
      if (action==='resolve_sync' && merge?.id===r.id && needsRecovery(merge,r)) {
        return {...common,recovery:true,head:merge.head,content:F.fingerprint(F.readTree(work)),
          description:'上次同步中断或线上已更新。将当前工作目录和冲突文件移到独立备份中，保留原基线。请从最新版本重新同步。不会上传。'};
      }
      if (!r.behind || !r.head) fail('没有需要合并的线上更新。','UP_TO_DATE');
      if (action==='sync' && (merge || fs.existsSync(work))) fail('请先保存当前适配或处理已有冲突。','PLAY_CONFLICT');
      if (action==='resolve_sync' && (!merge || merge.id!==r.id || merge.head!==r.head || !fs.existsSync(work))) stale();
      const plan=V.compose(game,platform);
      if (plan.conflicts.length) fail('请先处理原版与平台版的本地冲突。','PLAY_CONFLICT');
      return {...common,head:r.head,source:F.fingerprint(plan.source),content:F.fingerprint(action==='sync'?plan.files:F.readTree(work)),
        description:action==='sync'?'合并线上版本 '+r.head+' 到独立的 Play 副本。原版不变，冲突时停止。':'已逐项解决冲突，保存当前工作副本并将同步基线更新至 '+r.head+'。不会上传。'};
    }
    if (action==='apply') {
      if (!r.canApply || toSnapshot(p.snapshot)!==r.community) fail('请选择当前社区版，不要重复提交正在评审的版本。','NOT_ELIGIBLE');
      const replace=r.active?r.reviewSnapshot:null;
      if ((p.replace || null)!==replace) stale();
      return {...common,snapshot:r.community,replace,description:(replace?'将评审版本 '+replace+' 替换为 ':'提交社区版 ')+r.community+' 进行推荐评审。无需重新上传。'};
    }
    if (action==='rollback') {
      const snapshot=toSnapshot(p.snapshot);
      const preview=await scratch(bound,dir=>invoke(status.tool,dir,['rollback',snapshot,'--dir','.','--preview']));
      const {effect}=checked(preview);
      if (!effect || effect.to!==snapshot || effect.from!==r.live || r.live===snapshot || !['live_plain','live_recommended','needs_pause'].includes(effect.outcome)) stale();
      const pause=effect.outcome==='needs_pause';
      return {...common,snapshot,previousCandidate:r.candidate,pause,outcome:effect.outcome,description:'线上版 '+(r.live||'—')+' → '+snapshot+'。所有玩家将使用旧版本。存档和本机文件不回退，请先确认旧版能读取现有存档。'+(pause?'本次回退还将暂停推荐、搜索和发现。平台会自动复审，通过后恢复推荐。':r.paused && effect.outcome==='live_recommended'?'推荐将恢复。':'')};
    }
    const issue=r.issues.find(i=>i.thread===p.thread);
    const recheck=action==='recheck';
    if (!r.round || p.round!==r.round || (p.snapshot && r.reviewSnapshot!==p.snapshot) || !issue || !/^[a-zA-Z0-9_-]{1,64}$/.test(p.thread) || !(recheck?issue.canRecheck:issue.canReply)) stale();
    const message=typeof p.message==='string'?p.message.replace(/\r\n?/g,'\n').replace(/[\x00-\x08\x0b-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g,'').replace(/\n{4,}/g,'\n\n\n').trim():'';
    if ([...message].length<(recheck?10:1) || [...message].length>1000 || message.includes('\0')) fail(recheck?'请写 10 至 1000 字的复核理由。':'请填写 1 至 1000 字的回复。','BAD_MESSAGE');
    return {...common,thread:p.thread,round:r.round,message,replies:issue.replies.length,snapshot:r.reviewSnapshot,
      description:'第 '+r.round+' 轮 · '+p.thread+' · '+r.reviewSnapshot+'\n'+issue.message+'\n\n'+(recheck?'将使用本版的复核机会，提交理由':'发送回复')+'：\n'+message};
  }


  async prepare(session,p) {
    const game=this.s.requireGame(session,p.gameKey);
    this.guard(game);
    const ctx=await this.inspect(session,game,!['sync','resolve_sync','rollback'].includes(p.action));
    const op=await this.plan(game,ctx,p);
    const ticket=token();
    for(const [id,t] of this.tickets) if(t.expires<this.s.now())this.tickets.delete(id);
    this.tickets.set(ticket,{ session,key:game.key,p,op,stamp:R.transition(ctx.remote),bound:ctx.bound.fingerprint,expires:this.s.now()+120000 });
    const confirmText=op.recovery?'备份并结束本次同步':op.pause?'回退并暂停推荐':op.replace?'替换送审版本':label[op.action];
    return {ticket, confirm:{body:'TapTap Play · '+(ctx.status.account||'已登录')+'\n《'+ctx.remote.title+'》 · '+op.id+'\n\n'+op.description,confirmText,danger:op.action==='rollback'||!!op.replace}};
  }

  async execute(session,ticket) {
    const t=this.tickets.get(ticket);
    this.tickets.delete(ticket);
    if (!t || session!==t.session || t.expires<this.s.now()) fail('操作确认已过期。','EXPIRED');
    const game=this.s.requireGame(session,t.key);
    return this.exclusive(game,async()=>{
      const ctx=await this.inspect(session,game,!['sync','resolve_sync','rollback'].includes(t.op.action));
      if (t.stamp!==R.transition(ctx.remote) || t.bound!==ctx.bound.fingerprint) stale();
      const op=await this.plan(game,ctx,t.p);
      this.s.requireGame(session,game.key);
      if (JSON.stringify(op)!==JSON.stringify(t.op) || !same(ctx.bound,R.binding(game)) || t.expires<this.s.now()) stale();
      if (op.action==='resolve') {
        this.update(game,item=>{item.playResolved={...item.playPending,succeeded:op.succeeded};delete item.playPending;});
        return {execution:'not_executed',resolved:true};
      }
      if (op.action==='sync' || op.action==='resolve_sync') return this.merge(game,ctx,op);
      return this.write(game,ctx,op);
    });
  }

  async merge(game,ctx,op) {
    const work=V.workDir(game,platform);
    if (op.recovery) {
      const root=V.platformDir(game,platform);
      const backup=path.join(root,'sync-backups',token());
      fs.mkdirSync(backup,{recursive:true});
      for (const part of ['work','work-base']) {
        const from=path.join(root,part);
        if (fs.existsSync(from)) fs.renameSync(from,path.join(backup,part));
      }
      this.update(game,item=>{delete item.mergePending;item.syncBackup=backup;});
      this.s.forget(game,platform);
      return {execution:'executed',synced:false,backup,message:'上次工作副本已保留在 '+backup};
    }
    const resolve=op.action==='resolve_sync';
    if (!resolve) V.startWork(game,platform,[stateName]);
    const marker={id:op.id,head:op.head,dir:work,files:[],unfinished:true};
    if (!resolve) this.update(game,item=>{item.mergePending=marker;});
    this.s.forget(game,platform);
    const result=await scratch(ctx.bound,async dir=>{
      if (!resolve) F.writeTree(dir,F.readTree(work));
      const res=await invoke(ctx.status.tool,dir,resolve?['rebase','.']:['pull','.'],120000);
      if (!same(ctx.bound,R.binding(game)) || F.fingerprint(F.readTree(game.root))!==op.source || F.fingerprint(F.readTree(work))!==op.content) stale();
      const conflict=res.json?.error==='local_changes' && Array.isArray(res.json?.conflicts) && res.json.conflicts.length;
      if (!conflict) checked(res);
      if ((resolve?res.json.base:res.json.snapshot)!==op.head || (res.json.game?.id && res.json.game.id!==op.id)) stale();
      const saved=F.readJson(path.join(dir,stateName),{});
      if (!conflict && (saved.game!==op.id || saved.base!==op.head)) stale();
      if (!resolve) {
        const before=F.readTree(work);
        const files=F.readTree(dir);
        if (!files.has('index.html')) fail('同步结果没有入口文件，已保留原副本。');
        F.writeTree(work,files);
        for(const name of before.keys()) if(!files.has(name)) F.removeOwned(F.inside(work,name),work);
      }
      if (conflict) {
        const incoming=path.join('.taptap-play','incoming',op.head);
        const dest=path.join(work,incoming);
        fs.mkdirSync(dest,{recursive:true});
        F.writeTree(dest,F.readTree(path.join(dir,incoming)));
        const info={...marker,unfinished:false,incoming:dest,files:res.json.conflicts.map(c=>({path:R.text(c.path,200),reason:R.text(c.reason,80),keys:c.keys}))};
        this.update(game,item=>{item.mergePending=info;});
        return {synced:false,conflict:info};
      }
      F.writeJson(path.join(work,stateName),saved);
      return {synced:true,snapshot:op.head,merged:res.json.merged||[]};
    }).catch(error=>{
      if (!resolve && fs.existsSync(work) && F.fingerprint(F.readTree(work))===op.content && !fs.existsSync(path.join(work,'.taptap-play'))) {
        F.removeOwned(work,V.platformDir(game,platform));
        F.removeOwned(path.join(V.platformDir(game,platform),'work-base'),V.platformDir(game,platform));
        this.update(game,item=>{delete item.mergePending;});
      }
      throw error;
    });
    this.s.forget(game,platform);
    if (!result.synced) return result;
    V.saveWork(game,platform,[stateName]);
    this.update(game,item=>{delete item.mergePending;delete item.build;});
    this.s.forget(game,platform);
    return {...result,execution:'executed',issues:this.s.analyse(game,platform).issues};
  }

  async write(game,ctx,op) {
    const {message,description,...persist}=op;
    const pending={...persist,opId:token(),at:this.s.now(),...(message?{messageHash:F.sha(message)}:{})};
    return scratch(ctx.bound,async dir=>{
      let args;
      if(op.action==='apply') args=['recommend','apply','--snapshot',op.snapshot,...(op.replace?['--replace',op.replace]:[])];
      else if(op.action==='rollback') args=['rollback',op.snapshot,'--confirm',op.snapshot,...(op.pause?['--pause-recommendation']:[])];
      else {
        const file=path.join(dir,'.reply.txt');
        fs.writeFileSync(file,message,{mode:0o600});
        args=['recommend',op.action,op.thread,'--round',String(op.round),'--message-file',file];
      }
      this.update(game,item=>{item.playPending=pending;});
      let result;
      try { result=await invoke(ctx.status.tool,dir,[...args,'--dir','.'],65000); }
      catch { return {execution:'unknown',message:uncertain}; }
      const j=result.json || {};
      const accepted=R.good(result) && (op.action==='apply'?j.application?.snapshot===op.snapshot:
        op.action==='rollback'?j.confirmed===true && (j.live===op.snapshot || j.candidate?.snapshot===op.snapshot):
          j.sent?.kind===op.action && j.sent?.thread===op.thread && j.sent?.round===op.round && j.sent?.snapshot===op.snapshot);
      const refused=result.spawnError || (!result.timedOut && (j.execution==='not_executed' ||
        ['stale_review','no_application','no_thread','not_live','play_required','already_applied','bad_message','review_fix_only','recheck_unavailable','reply_unavailable','snapshot_not_passed','optimization_conflict','rollback_pause_required','rollback_confirm_mismatch','usage'].includes(j.error)));
      if(!accepted && !refused) return {execution:'unknown',message:uncertain};
      this.update(game,item=>{
        delete item.playPending;
        item.playResolved={...pending,succeeded:accepted};
        if(accepted && op.action==='rollback') delete item.build;
      });
      if(!accepted) return {execution:'not_executed',message:T.messageOf(result)||'平台未执行该操作。'};
      return {execution:'executed',action:op.action,snapshot:op.snapshot,live:snap(j.live),candidate:snap(j.candidate?.snapshot),verdict:j.sent?.verdict};
    });
  }

  async tracking(session,p) {
    const game=this.s.requireGame(session,p.gameKey);
    if (p.action==='unfollow') return follow.describe(this.s.home,game,session);
    const ctx=await this.inspect(session,game);
    return follow.describe(this.s.home,game,session,ctx);
  }
}

module.exports={PlayFlow,matches};
