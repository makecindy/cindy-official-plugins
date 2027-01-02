'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const vm=require('node:vm');
const {Service}=require('../../game-publisher/worker/service.cjs');
const T=require('../../game-publisher/worker/tools.cjs');
const F=require('../../game-publisher/worker/files.cjs');
const V=require('../../game-publisher/worker/variants.cjs');
const R=require('../../game-publisher/worker/play-remote.cjs');
const follow=require('../../game-publisher/worker/play-follow.cjs');
const play=require('../../game-publisher/platforms/taptap.cjs');
const live='a'.repeat(20);
const community='b'.repeat(20);
const submitted='c'.repeat(20);
const old='d'.repeat(20);
const session='play-session';
const ok=json=>({code:0,json});

function setup(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'gp-play-flow-'));
  const dir=path.join(root,'src');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir,'index.html'),'<title>Play</title>original');
  F.writeJson(path.join(dir,R.stateName),{game:'game-1',base:live});
  let now=Date.now();
  const s=new Service({now:()=>now});
  s.home=path.join(root,'home');
  const game=s.bind(session,dir);
  t.after(async()=>{await s.close();fs.rmSync(root,{recursive:true,force:true});});
  const account={tool:{path:'fixture'},loggedIn:true,accountId:'a1',account:'Creator',installed:true};
  s.status=async()=>account;
  const issue={thread:'T1',level:'block',state:'open',message:'无法跳跃',fix:'检查按钮',replies:[]};
  const round={id:2,snapshot:submitted,issues:[issue],shots:[{n:1}]};
  const review={application:{id:42,status:'changes_requested',snapshot:submitted,position:7},
    discussion:{stage:'needs_changes',round:2,rounds:[round],canReply:true,canRecheck:true}};
  const st={game:{id:'game-1',title:'Game',live,community:{snapshot:community},recommended:true},
    latest:{id:community,check:'passed'},sync:{head:live,behind:false}};
  const calls=[];
  const env={s,game,dir,account,review,round,issue,st,calls,advance:n=>{now+=n;},
    status:()=>s.play.status(session,game.key),prepare:p=>s.play.prepare(session,{...p,gameKey:game.key}),
    run:async p=>s.play.execute(session,(await env.prepare(p)).ticket)};
  t.mock.method(T,'run',async(tool,args,{cwd})=>{
    assert.notEqual(cwd,dir);
    assert.equal(F.readJson(path.join(cwd,R.stateName)).game,'game-1');
    assert.equal(args.at(-1),'--json');
    if(args[0]==='status')return ok(st);
    if(args[0]==='recommend' && args[1]==='status')return env.offline?{code:1,json:{error:'network'}}:ok(review);
    calls.push(args);
    return env.exec(args,cwd);
  });
  return env;
}

test('Play 分开展示线上、社区、评审，队列和讨论只属于当前轮',async t=>{
  const e=setup(t);
  e.st.game.url='https://example.test/play/game-1';
  e.st.game.status='live';
  const r=await e.status();
  assert.equal(r.url,e.st.game.url);
  assert.equal(r.visibility,'live');
  e.st.game.status='hidden';
  assert.equal((await e.status()).url,null);
  e.st.game.status='live';
  e.st.game.url='https://user@example.test/game';
  assert.equal((await e.status()).url,null);
  assert.deepEqual([r.live,r.community,r.reviewSnapshot,r.position,r.round,r.stage],[live,community,submitted,7,2,'needs_changes']);
  assert.ok(r.canApply && r.issues[0].canReply && r.issues[0].canRecheck);
  e.round.snapshot=old;
  assert.equal((await e.status()).issues.length,0);
  e.offline=true;
  assert.equal((await e.status()).canApply,false);
  await assert.rejects(e.prepare({action:'apply',snapshot:community}),{code:'NO_REVIEW'});
  e.st.game.id='other';
  await assert.rejects(e.status(),{code:'STALE'});
  assert.deepEqual(e.calls,[]);
});

test('Play 替换在审版必须指定原快照，票据单次有效且不重复上传',async t=>{
  const e=setup(t);
  const p={action:'apply',snapshot:community};
  await assert.rejects(e.prepare(p),{code:'STALE'});
  const prepared=await e.prepare({...p,replace:submitted});
  assert.match(prepared.confirm.body,new RegExp(submitted));
  assert.equal(prepared.confirm.danger,true);
  e.exec=async args=>{
    assert.deepEqual(args.slice(0,6),['recommend','apply','--snapshot',community,'--replace',submitted]);
    e.review.application.snapshot=community;
    return ok({application:e.review.application});
  };
  const result=await e.s.play.execute(session,prepared.ticket);
  assert.equal(result.execution,'executed');
  await assert.rejects(e.s.play.execute(session,prepared.ticket),{code:'EXPIRED'});
  await assert.rejects(e.prepare(p),{code:'NOT_ELIGIBLE'});
  assert.equal(e.calls.length,1);
});

test('Play 过期、账号变化、游戏切换或确认期间评审变化均拒绝执行',async t=>{
  const e=setup(t);
  const p={action:'reply',thread:'T1',round:2,message:'说明'};
  const exec=async change=>{
    const {ticket}=await e.prepare(p);
    change();
    return e.s.play.execute(session,ticket);
  };
  await assert.rejects(exec(()=>e.advance(120001)),{code:'EXPIRED'});
  await assert.rejects(exec(()=>e.account.accountId='a2'),{code:'STALE'});
  await assert.rejects(exec(()=>e.issue.message='内容变化'),{code:'STALE'});
  const {ticket}=await e.prepare(p);
  await assert.rejects(e.s.play.execute('unrelated',ticket),{code:'EXPIRED'});
  await assert.rejects(e.s.play.status(session,'badkey'),{code:'STALE'});
  assert.equal(e.calls.length,0);
});

test('Play 复核理由、讨论权限与轮次受约束，正文通过临时文件发送',async t=>{
  const e=setup(t);
  const p={action:'recheck',thread:'T1',round:2,message:'复核依据不足'};
  await assert.rejects(e.prepare(p),{code:'BAD_MESSAGE'});
  await assert.rejects(e.prepare({...p,round:1}),{code:'STALE'});
  await assert.rejects(e.prepare({...p,snapshot:live}),{code:'STALE'});
  e.issue.replyState='fix_only';
  await assert.rejects(e.prepare({...p,action:'reply'}),{code:'STALE'});
  const message='第二关点击黄色圆形按钮，可以连续跳跃。';
  let file;
  e.exec=args=>{
    file=args[args.indexOf('--message-file')+1];
    assert.equal(fs.readFileSync(file,'utf8'),message);
    assert.ok(!args.includes(message));
    return ok({sent:{kind:'recheck',thread:'T1',round:2,snapshot:submitted,verdict:'accepted'}});
  };
  const r=await e.run({...p,message});
  assert.equal(r.verdict,'accepted');
  assert.ok(!fs.existsSync(file));
  assert.ok(!JSON.stringify(e.s.record(e.game)).includes(message));
});

test('Play 回执超时跨重启保留保护，只在同一轮读到作者回复后解除',async t=>{
  const e=setup(t);
  const p={action:'reply',thread:'T1',round:2,message:'已修复移动端按钮。'};
  e.exec=()=>({code:null,timedOut:true});
  assert.equal((await e.run(p)).execution,'unknown');
  const {PlayFlow}=require('../../game-publisher/worker/play-flow.cjs');
  e.s.play=new PlayFlow(e.s);
  await assert.rejects(e.prepare(p),{code:'UNKNOWN_RESULT'});
  e.issue.replies.push({by:'reviewer',message:p.message});
  assert.equal((await e.status()).unknown,'reply');
  e.issue.replies.push({by:'author',message:p.message});
  assert.equal((await e.status()).unknown,null);
  assert.equal(e.calls.length,1);
});

test('Play 独立申请失败可人工核对，核对动作不会再次发往平台',async t=>{
  const e=setup(t);
  e.review.application=null;
  e.review.discussion=null;
  e.exec=()=>ok({});
  assert.equal((await e.run({action:'apply',snapshot:community})).execution,'unknown');
  const r=await e.run({action:'resolve',succeeded:false});
  assert.equal(r.resolved,true);
  assert.equal((await e.status()).unknown,null);
  assert.equal(e.calls.length,1);
});

test('Play 回退逐次预检，推荐影响改变时阻止写入，明确确认后才暂停推荐',async t=>{
  const e=setup(t);
  let outcome='live_recommended';
  e.exec=args=>{
    if(args.includes('--preview')) return ok({effect:{from:live,to:old,outcome}});
    assert.deepEqual(args.slice(0,5),['rollback',old,'--confirm',old,'--pause-recommendation']);
    return ok({confirmed:true,live:old});
  };
  const p={action:'rollback',snapshot:old};
  await assert.rejects(e.prepare({...p,snapshot:old.slice(0,8)}),{code:'BAD_SNAPSHOT'});
  const first=await e.prepare(p);
  outcome='needs_pause';
  await assert.rejects(e.s.play.execute(session,first.ticket),{code:'STALE'});
  const {confirm,ticket}=await e.prepare(p);
  assert.match(confirm.body,/存档.*不回退.*暂停推荐/);
  assert.equal(confirm.danger,true);
  const r=await e.s.play.execute(session,ticket);
  assert.equal(r.live,old);
  assert.equal(e.calls.filter(a=>a.includes('--confirm')).length,1);
  assert.equal(R.binding(e.game).base,live);
});

test('Play 拉取只保存独立平台副本，原项目内容与绑定不变',async t=>{
  const e=setup(t);
  e.st.sync={head:community,behind:true};
  e.exec=(args,cwd)=>{
    assert.equal(args[0],'pull');
    fs.writeFileSync(path.join(cwd,'index.html'),'online');
    F.writeJson(path.join(cwd,R.stateName),{game:'game-1',base:community});
    return ok({snapshot:community});
  };
  assert.equal((await e.run({action:'sync'})).synced,true);
  assert.equal(V.compose(e.game,'taptap').files.get('index.html').toString(),'online');
  assert.equal(R.binding(e.game).base,community);
  assert.equal(F.readJson(path.join(e.dir,R.stateName)).base,live);
  assert.match(fs.readFileSync(path.join(e.dir,'index.html'),'utf8'),/original/);
});

test('Play 拉取冲突保存双方，禁止普通保存与发布，手动合并后再更新基线',async t=>{
  const e=setup(t);
  e.st.sync={head:community,behind:true};
  e.exec=(args,cwd)=>{
    if(args[0]==='pull'){
      const incoming=path.join(cwd,'.taptap-play','incoming',community);
      fs.mkdirSync(incoming,{recursive:true});
      fs.writeFileSync(path.join(incoming,'index.html'),'remote');
      return {code:1,json:{error:'local_changes',snapshot:community,conflicts:[{path:'index.html',reason:'both_changed'}]}};
    }
    assert.equal(args[0],'rebase');
    F.writeJson(path.join(cwd,R.stateName),{game:'game-1',base:community});
    return ok({base:community});
  };
  const {conflict}=await e.run({action:'sync'});
  assert.equal(fs.readFileSync(path.join(conflict.incoming,'index.html'),'utf8'),'remote');
  assert.match(fs.readFileSync(path.join(conflict.dir,'index.html'),'utf8'),/original/);
  assert.throws(()=>e.s.saveEdit(session,'taptap'),{code:'PLAY_CONFLICT'});
  await assert.rejects(e.s.build(session,'taptap'),{code:'PLAY_CONFLICT'});
  fs.writeFileSync(path.join(conflict.dir,'index.html'),'merged');
  assert.equal((await e.run({action:'resolve_sync'})).synced,true);
  assert.equal(V.compose(e.game,'taptap').files.get('index.html').toString(),'merged');
  assert.equal(e.s.play.record(e.game).mergePending,undefined);
});

test('Play 证据只读取本轮输出目录内的图片',async t=>{
  const e=setup(t);
  e.exec=args=>{
    const folder=args[args.indexOf('--out')+1];
    fs.mkdirSync(folder);
    const file=path.join(folder,'a.png');
    fs.writeFileSync(file,Buffer.from('89504e470d0a1a0a0000000d','hex'));
    return ok({round:2,snapshot:submitted,files:[{n:1,path:file},{n:2,path:path.join(e.dir,'index.html')}],missing:[3]});
  };
  const r=await e.s.play.shots(session,{round:2});
  assert.equal(r.images.length,1);
  assert.equal(r.missing,1);
  assert.match(r.images[0].data,/^data:image\/png/);
});

test('Play 跟进预检无变化跳过、变化只通知一次，切账号拒绝继续，到期失效',async t=>{
  const e=setup(t);
  t.mock.method(play,'find',()=>e.account.tool);
  t.mock.method(play,'status',async()=>e.account);
  const d=await e.s.play.tracking(session,{action:'follow'});
  const expires=Date.now()+60000;
  follow.save(e.s,{...d,session,enabled:true,expires,scheduleId:'s1'});
  const gate=()=>follow.gate(e.s.home,e.game.key);
  assert.equal((await gate()).skip,true);
  e.review.discussion.stage='approved';
  assert.equal((await gate()).event.stage,'approved');
  assert.equal((await gate()).skip,true);
  e.account.accountId='changed';
  await assert.rejects(gate(),/账号变化/);
  assert.equal((await follow.gate(e.s.home,e.game.key,expires)).skip,true);
  assert.equal(e.calls.length,0);
});

function hostHarness() {
  const game={key:'aabbccddeeff1234',title:'Game',dir:'/project'};
  const rows=[];
  const events=[];
  const caps={confirmed:true,failList:false};
  const cindy={onHostMessage(){},send(){},
    confirm:async input=>{events.push(['confirm',input]);return {ok:true,confirmed:caps.confirmed};},
    node:{request:async ({method,params,timeoutMs,maxTotalMs})=>{
      assert.ok(Number.isInteger(timeoutMs) && timeoutMs>=1000 && timeoutMs<=120000,method);
      if(maxTotalMs!==undefined)assert.ok(Number.isInteger(maxTotalMs) && maxTotalMs>=timeoutMs && maxTotalMs<=900000,method);
      events.push([method,params]);
      if(caps.timeout && method==='playPublishFinish')return {ok:false,errorCode:'NODE_REQUEST_TIMEOUT'};
      if(caps.unknown && method==='playPublishPrepare')return {ok:true,result:{ok:false,code:'UNKNOWN_RESULT',message:'尚未核对'}};
      const values={state:{game,platforms:[]},publishSession:{ok:true,mode:'export'},playPublishPrepare:{ticket:'p1',confirm:{body:'公开',danger:true}},
        playPublishFinish:{ok:true,state:'done'},playPrepare:{ticket:'t1',confirm:{body:'回退',danger:true}},
        playExecute:{execution:'executed'},playStatus:{bound:true,live,community,gameKey:game.key},
        playTracking:{title:'Game',key:game.key,id:'g1',command:'safe-hook',scheduleId:caps.id},
        playSchedule:{enabled:params.enabled,scheduleId:params.scheduleId}};
      assert.ok(Object.hasOwn(values,method),method);
      if(method==='playSchedule')caps.id=params.scheduleId;
      return {ok:true,result:{ok:true,value:values[method]}};
    }},
    host:{call:async(server,method,params)=>{
      events.push([method,params]);
      assert.equal(server,'cindy_scheduler');
      assert.equal(params.device,'local');
      if(caps.failList && method==='schedule_list')return {isError:true,content:[]};
      let data=rows;
      if(method==='schedule_create'){
        data={...params,id:'automation-1',status:'active'};
        rows.push(data);
      }else if(method==='schedule_delete'){
        assert.equal(rows[0].id,params.id);
        rows.shift();
      }else if(method==='schedule_resume')rows[0].status='active';
      else assert.equal(method,'schedule_list');
      return {content:[{type:'text',text:JSON.stringify({ok:true,data})}]};
    }}};
  const file=path.join(__dirname,'../../game-publisher/main.js');
  const {tool,handle}=vm.runInNewContext(fs.readFileSync(file,'utf8')+'\n;({tool,handle})',{cindy,crypto:require('node:crypto'),BroadcastChannel:class{postMessage(){}},setTimeout(){}});
  const context={session_id:session,workdir_is_local:true};
  const call=(action,extra={})=>tool({tool:'manage_play',callId:'test',args:{session_context:context,action,...extra}});
  const publish=(step,options={},mobilePageId)=>tool({tool:'publish_game',callId:'test',mobilePageId,args:{session_context:context,platform:'taptap',step,...options}});
  return {events,call,rows,caps,context,handle,publish};
}

test('Play 对话发布要求本次显式公开，不从旧调用、推荐评审或可见范围推断授权',async()=>{
  const h=hostHarness();
  for(const step of [undefined,'publish','upload']){
    for(const options of [{},{public:false},{public:'true'},{public:1},{submitForReview:true},{visibility:'public',dir:'/project'}]){
      const result=await h.publish(step,options);
      assert.equal(result.ok,false);
      assert.equal(result.code,'PUBLIC_REQUIRED');
      assert.equal(result.execution,'not_executed');
      assert.match(result.message,/公开/);
    }
  }
  assert.deepEqual(h.events,[]);
  await assert.rejects(h.publish('submit',{public:true}),/不支持/);
  assert.deepEqual(h.events,[]);
});

test('Play 对话发布沿用逐次工具授权，桌面与手机都只提交一次，不再弹出第二次确认',async()=>{
  const manifest=require('../../game-publisher/ghost.json');
  const publish=manifest.tools.find(t=>t.name==='publish_game');
  assert.equal(publish.approval,'each-call');
  assert.equal(publish.parameters.properties.public.type,'boolean');
  assert.ok(!publish.parameters.required?.includes('public'));
  for(const [step,review,page] of [[undefined,undefined,undefined],['publish',true,'mobile-1'],['upload',false,'mobile-2']]){
    const h=hostHarness();
    h.caps.confirmed=false;
    const result=await h.publish(step,{public:true,submitForReview:review},page);
    assert.equal(result.ok,true);
    assert.deepEqual(h.events.map(([name])=>name),['state','state','playPublishPrepare','playPublishFinish']);
    const prepare=h.events.find(([name])=>name==='playPublishPrepare')[1];
    assert.equal(prepare.submitForReview,review);
    assert.equal(prepare.gameKey,'aabbccddeeff1234');
    assert.equal(h.events.at(-1)[1].ticket,'p1');
    h.events.length=0;
    assert.equal((await h.publish(step)).code,'PUBLIC_REQUIRED');
    assert.deepEqual(h.events,[]);
  }
});

test('Play 导出不要求公开，上传回执超时后保留结果未知且不自动重发',async()=>{
  const h=hostHarness();
  assert.equal((await h.publish('export')).mode,'export');
  assert.deepEqual(h.events.map(([name])=>name),['state','publishSession']);
  assert.equal(h.events.at(-1)[1].step,'export');
  h.caps.timeout=true;
  const timeout=await h.publish('publish',{public:true});
  assert.equal(timeout.code,'UNKNOWN_RESULT');
  assert.equal(timeout.execution,'unknown');
  assert.match(timeout.message,/不要重复上传/);
  h.caps.unknown=true;
  const retry=await h.publish('publish',{public:true});
  assert.equal(retry.execution,'unknown');
  assert.match(retry.next[0],/先核对/);
  assert.equal(h.events.filter(([name])=>name==='playPublishFinish').length,1);
  assert.ok(!h.events.some(([name])=>name==='confirm'));
});

test('Play 对话发布不放宽只读限制，查询不要求公开，回退和跟进仍可取消',async()=>{
  const h=hostHarness();
  h.caps.confirmed=false;
  assert.equal((await h.publish('status')).live,live);
  assert.deepEqual(h.events.map(([name])=>name),['state','playStatus']);
  await assert.rejects(h.call('rollback'),{code:'CANCELLED'});
  await assert.rejects(h.call('follow'),{code:'CANCELLED'});
  assert.ok(!h.events.some(([name])=>['playExecute','playPublishFinish','schedule_create'].includes(name)));
  await assert.rejects(h.handle('playExecute',{session,ticket:'t1'}));
  await assert.rejects(h.handle('playSchedule',{session}));
  assert.equal(h.events.filter(([name])=>name==='confirm').length,2);
  h.context.workdir_is_read_only=true;
  await assert.rejects(h.publish('publish',{public:true}),/只读/);
  assert.ok(!h.events.some(([name])=>name==='playPublishPrepare'));
  await assert.rejects(h.call('apply'),/只读/);
  assert.equal((await h.call('status')).live,live);
});

test('Play 主进程跟进只绑定当前任务，列表失败不重复创建，拒绝删除其他任务的跟进',async()=>{
  const h=hostHarness();
  h.caps.failList=true;
  await assert.rejects(h.call('follow'));
  assert.equal(h.rows.length,0);
  h.caps.failList=false;
  await h.call('follow',{command:'untrusted',session:'other'});
  assert.equal(h.rows[0].targetSessionId,session);
  assert.equal(h.rows[0].preRunHook.command,'safe-hook');
  assert.match(h.rows[0].prompt,/action="status"/);
  assert.equal(h.rows[0].intervalMs,180000);
  await h.call('follow');
  assert.equal(h.rows.length,1);
  h.rows[0].status='paused';
  await h.call('follow');
  assert.equal(h.rows[0].status,'active');
  h.rows[0].targetSessionId='other';
  await assert.rejects(h.call('unfollow'));
  assert.equal(h.rows.length,1);
  h.rows[0].targetSessionId=session;
  await h.call('unfollow');
  assert.equal(h.rows.length,0);
});

test('Play 发布中断仅在同一个作品和目标快照公开时恢复完成',async t=>{
  const e=setup(t);
  const item=()=>e.s.play.record(e.game).attempts.at(-1);
  e.s.updateRecord(e.game,'taptap',i=>i.attempts.push({state:'unknown',snapshot:old,workId:'game-1',accountKey:R.accountKey(e.account)}));
  await e.status();
  assert.equal(item().state,'unknown');
  e.st.game.community.snapshot=old;
  e.account.accountId='other';
  await e.status();
  assert.equal(item().state,'unknown');
  e.account.accountId='a1';
  await e.status();
  assert.equal(item().state,'done');
  assert.equal(item().receipt.snapshot,old);
  assert.equal(e.calls.length,0);
});

test('Play 合并期间平台再次更新时保存工作备份，不跳过新版本直接重设基线',async t=>{
  const e=setup(t);
  e.st.sync={head:community,behind:true};
  e.exec=()=>({code:1,json:{error:'local_changes',snapshot:community,conflicts:[{path:'index.html',reason:'remote_deleted'}]}});
  const r=await e.run({action:'sync'});
  fs.writeFileSync(path.join(r.conflict.dir,'index.html'),'manual-edit');
  e.st.sync.head=old;
  assert.equal((await e.status()).conflict.recovery,true);
  const {backup}=await e.run({action:'resolve_sync'});
  assert.equal(fs.readFileSync(path.join(backup,'work','index.html'),'utf8'),'manual-edit');
  assert.equal(R.binding(e.game).base,live);
  assert.equal(e.calls.length,1);
  assert.equal((await e.status()).conflict,null);
});

test('Play 已推荐频道隐藏重复申请，无效回执不能冒充未申请',async t=>{
  const e=setup(t);
  e.st.game.community.channel='g';
  assert.equal((await e.status()).canApply,false);
  e.st.game.community.channel='p';
  delete e.review.application;
  const r=await e.status();
  assert.equal(r.reviewAvailable,false);
  assert.equal(r.canApply,false);
});

test('Play 旧送审版排队不能误报为新版已送审',()=>{
  const receipt=play.steps()[0].receipt({snapshot:community,game:{community:{url:'https://example.test/play',snapshot:community}},application:{snapshot:submitted,status:'queued'}});
  assert.match(receipt.summary,/原送审版/);
  assert.equal(receipt.submittedForReview,undefined);
});

test('Play 新发布规则不再允许 undisclosed，完全手写可声明 human-only',async t=>{
  const e=setup(t);
  const run=devModel=>{
    F.writeJson(path.join(e.dir,'game.json'),{devModel});
    e.s.forget(e.game,'taptap');
    return e.s.analyse(e.game,'taptap').issues.some(i=>i.code==='game-devModel'||i.id==='game-devModel'||i.title==='请填写实际开发模型');
  };
  assert.equal(run('undisclosed'),true);
  assert.equal(run('human-only'),false);
});

test('Play 随包官方 CLI 离线演练，核对真实参数、队列、截图、推荐、回复、复核与回退回执',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gp-play-offline-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const shim=path.join(dir,'offline.cjs');
  const cli=require.resolve('../../game-publisher/worker/play/taptap-play.mjs');
  const preload=()=>{
    const path=require('node:path');
    const fs=require('node:fs');
    process.env.TAPTAP_PLAY_CONFIG=path.join(__dirname,'no-user-files');
    process.env.TAPTAP_PLAY_TOKEN='offline-fixture';
    const live='a'.repeat(20),current='b'.repeat(20),review='c'.repeat(20),previous='d'.repeat(20);
    const game={id:'game-1',title:'Test',status:'live',live,syncHead:current,recommended:true,community:{snapshot:current,channel:'p',url:'https://example.test/community'}};
    const application={id:42,snapshot:review,status:'changes_requested',position:7};
    const issue={thread:'T1',level:'block',state:'open',message:'Feedback',replyState:'needed'};
    const discussion={stage:'needs_changes',round:2,rounds:[{id:2,snapshot:review,issues:[issue],shots:[{n:1}]}],canReply:true,canRecheck:true};
    const snapshots=[{id:current,check:'passed'},{id:previous,check:'passed'}];
    const content=id=>id===current?'sample-online':'sample';
    const digest=id=>require('node:crypto').createHash('sha256').update(content(id)).digest('hex');
    globalThis.fetch=async(url,init)=>{
      if(String(url).includes('/open/review-shot/'))return new Response(Buffer.from('89504e470d0a1a0a0000000d','hex'));
      if(String(url).includes('/open/blob/'))return new Response(content(String(url).split('/').at(-2)));
      const q=init?.body?JSON.parse(init.body):{};
      fs.appendFileSync(path.join(__dirname,'events'),JSON.stringify(q)+'\n');
      const result={
        'open.game.get':{game,application,snapshots},
        'open.snapshot.get':{snapshot:snapshots[0]},
        'open.snapshot.manifest':{manifest:{snapshot:q.snapshot,files:[{path:'index.html',sha256:digest(q.snapshot)}]}},
        'open.apply.get':{application,discussion},
        'open.apply.create':{application:{id:43,snapshot:current,status:'queued'}},
        'open.apply.reply':{verdict:'accepted'},
        'open.apply.recheck':{ok:true},
        'open.game.rollback':{game:{...game,live:previous,recommended:false,recommendationPaused:true}},
      }[q.op];
      if(!result)return Response.json({error:'no_shot'},{status:404});
      return Response.json(result);
    };
  };
  fs.writeFileSync(shim,'('+preload.toString()+')();');
  const tool={command:process.execPath,prefix:['--require',shim,cli],path:cli};
  const state={game:'game-1',base:live};
  const bound={id:state.game,base:live,data:state};
  const r=await R.readRemote(tool,bound);
  assert.deepEqual([r.live,r.community,r.reviewSnapshot,r.round,r.position],[live,community,submitted,2,7]);
  assert.equal(r.issues[0].thread,'T1');
  const s=new Service();
  t.after(()=>s.close());
  s.home=path.join(dir,'home');
  const gameDir=path.join(dir,'game');
  fs.mkdirSync(gameDir);
  F.writeJson(path.join(gameDir,R.stateName),state);
  fs.writeFileSync(path.join(gameDir,'index.html'),'sample');
  s.bind(session,gameDir);
  s.status=async()=>({loggedIn:true,accountId:'fixture',account:'fixture',tool});
  const run=async p=>{
    const plan=await s.play.prepare(session,p);
    const result=await s.play.execute(session,plan.ticket);
    assert.equal(result.execution,'executed',JSON.stringify(result));
  };
  const shots=await s.play.shots(session,{round:2,snapshot:submitted});
  assert.equal(shots.images.length,1);
  await run({action:'sync'});
  assert.equal(V.compose(s.current(session),'taptap').files.get('index.html').toString(),'sample-online');
  assert.equal(fs.readFileSync(path.join(gameDir,'index.html'),'utf8'),'sample');
  await run({action:'apply',snapshot:community,replace:submitted});
  await run({action:'reply',thread:'T1',round:2,message:'Feedback received.'});
  await run({action:'recheck',thread:'T1',round:2,message:'Evidence from testing on mobile.'});
  await run({action:'rollback',snapshot:old});
  const requests=fs.readFileSync(path.join(dir,'events'),'utf8').trim().split('\n').map(v=>JSON.parse(v));
  const sent=requests.filter(q=>['open.apply.create','open.apply.reply','open.apply.recheck','open.game.rollback'].includes(q.op));
  assert.equal(sent.length,4);
  assert.equal(sent[0].replace,submitted);
  assert.equal(sent[1].snapshot,submitted);
  assert.equal(sent[2].application,42);
  assert.equal(sent[3].pauseRecommendation,true);
  assert.equal(sent[3].confirm,old);
});

test('Play 首发崩溃后从本次构建找回已核实的绑定，核对前不得覆盖构建',async t=>{
  const e=setup(t);
  fs.unlinkSync(path.join(e.dir,R.stateName));
  const id='20261231000001-01abcd';
  const build={id,path:path.join(e.s.buildDir(e.game,'taptap',id),'game')};
  fs.mkdirSync(build.path,{recursive:true});
  F.writeJson(path.join(build.path,R.stateName),{game:'game-1',base:community});
  e.s.updateRecord(e.game,'taptap',item=>{
    item.build=build;
    item.attempts.push({id:'first',buildId:id,state:'unknown',accountKey:R.accountKey(e.account),snapshot:community});
  });
  await assert.rejects(e.s.build(session,'taptap'),{code:'UNKNOWN_RESULT'});
  const r=await e.status();
  assert.equal(r.id,'game-1');
  assert.equal(r.unknownPublish,false);
  assert.equal(R.binding(e.game).base,community);
  assert.equal(fs.existsSync(path.join(e.dir,R.stateName)),false);
  assert.equal(e.calls.length,0);
});

test('Cindy 请求遵守 120 秒静默上限，保留各操作的总时长和取消标识',async()=>{
  const requests=[];
  const cindy={onHostMessage(){},send(){},node:{request:async req=>{
    requests.push(req);
    return {ok:true,result:{ok:true,value:req.method}};
  }}};
  const file=path.join(__dirname,'../../game-publisher/main.js');
  const worker=vm.runInNewContext(fs.readFileSync(file,'utf8')+'\n;worker',{cindy,crypto:require('node:crypto'),BroadcastChannel:class{postMessage(){}},setTimeout(){}});
  for(const [method,timeoutMs,maxTotalMs] of [
    ['playStatus',120000,240000],['playExecute',120000,240000],['playPublishFinish',120000,240000],
    ['toolInstallRun',120000,240000],['publishSession',120000,130000],['platformStatus',120000,130000],
    ['build',120000,undefined],['state',45000,undefined],['playDocs',45000,undefined],
  ]){
    assert.equal(await worker(method,{},'test-call'),method);
    const request=requests.at(-1);
    assert.equal(request.timeoutMs,timeoutMs,method);
    assert.equal(request.maxTotalMs,maxTotalMs,method);
    assert.equal(request.callId,'test-call',method);
  }
});

test('发行台长请求只发空心跳，成功和失败后停止，不重复接管 Studio 心跳',async()=>{
  const timers=new Set(),messages=[];
  let receive;
  const reader={on(event,fn){if(event==='line')receive=fn;return this;}};
  class ServiceStub {
    red={};
    play={status:async()=>true,execute:async()=>{throw new Error('failed');}};
  }
  const studio={dispatch:req=>messages.push({studio:req.method})};
  const mocks={'./play/worker.cjs':studio,'node:readline':{createInterface:()=>reader},'./service.cjs':{Service:ServiceStub},'./red-session.cjs':{},'./itch-session.cjs':{ItchSession:class{}}};
  const entry=fs.readFileSync(path.join(__dirname,'../../game-publisher/worker/index.cjs'),'utf8');
  vm.runInNewContext('(function(){'+entry+'\n})()',{
    require:id=>mocks[id],process:{argv:[],once(){},stdout:{write:line=>messages.push(JSON.parse(line))},stderr:{write(){}}},
    setInterval(fn,ms){assert.ok(ms>0 && ms<120000);const timer={fn,unref(){}};timers.add(timer);return timer;},
    clearInterval:timer=>timers.delete(timer),
  });
  for(const method of ['playStatus','playExecute']){
    const pending=receive(JSON.stringify({id:1,method,params:{session:'private'}}));
    assert.equal(timers.size,1);
    [...timers][0].fn();
    assert.deepEqual(messages.at(-1),{jsonrpc:'2.0',method:'worker/heartbeat',params:{}});
    await pending;
    assert.equal(messages.at(-1).result.ok,method==='playStatus');
    assert.equal(timers.size,0);
  }
  await receive(JSON.stringify({id:2,method:'game/verify'}));
  assert.deepEqual(messages.at(-1),{studio:'game/verify'});
  assert.equal(timers.size,0);
});

test('TapTap 冒烟检查与工作台同协议启动，只接受当前游戏的 ready 和启动后的 state',async t=>{
  const file=path.join(__dirname,'../../game-publisher/worker/runtime-check.cjs');
  const sent=[];
  const target={postMessage:msg=>sent.push(msg)};
  let receive,scenario,clock;
  const frame={contentWindow:target};
  const page={
    setDefaultTimeout(){},on(){},route(){},goto(){},evaluate:(fn,arg)=>fn(arg),
    waitForFunction(test,play,options){
      assert.equal(options.timeout,8000);
      const emit=(data,source=target)=>receive({data,source});
      const ready={__g:1,type:'ready'},state={__g:1,type:'state'};
      emit(ready,{});emit(state);
      emit({__gamePublisher:1,type:'loaded',frame:'agent'});
      emit({__gamePublisher:1,type:'loaded',frame:'agent'});
      if(play){
        assert.deepEqual(sent.map(m=>m.type),['init','run','mode','safe']);
        assert.ok(sent.every(m=>m.__h===1));
        assert.equal(sent[1].on,true);
        assert.equal(sent[0].mode,'ai');
        assert.deepEqual({...sent[3].safe},{top:72,bottom:76,right:60});
        if(scenario!=='missing-ready'){clock=120;emit(ready);clock=200;emit(ready);}
        if(scenario!=='missing-state')emit(state);
        emit(state,{});
      }else assert.deepEqual(sent,[]);
      emit({__gamePublisher:1,type:'report',frame:'agent',view:{blank:false},found:[]});
      const complete=test(play);
      assert.equal(complete,scenario==='ok');
      if(!complete)throw Object.assign(new Error('timed out'),{name:'TimeoutError'});
    },
  };
  const browser={newContext:async()=>({newPage:async()=>page,close:async()=>{}}),close:async()=>{}};
  const pw={chromium:{executablePath:()=>process.execPath,launch:async()=>browser}};
  const ctx={require:id=>id===__filename?pw:require(id),module:{},__dirname:path.dirname(file),process,URLSearchParams,setTimeout,clearTimeout,
    window:{addEventListener:(_,fn)=>{receive=fn;}},document:{getElementById:()=>frame},performance:{now:()=>clock}};
  vm.runInNewContext(fs.readFileSync(file,'utf8'),ctx);
  const runtime=ctx.module.exports;
  t.after(()=>runtime.closeSharedBrowser());
  const preview={origin:'http://127.0.0.1',token:'test',base:()=>'/test/'};
  for(const [platform,kind] of [['taptap','ok'],['taptap','missing-ready'],['taptap','missing-state'],['original','ok']]){
    scenario=kind;sent.length=0;clock=0;
    const {runtime:r}=await runtime.runRuntimeCheck({preview,gameKey:'demo',platform,device:'se',playwrightOverride:__filename});
    assert.equal(r.ok,kind==='ok');
    if(platform==='taptap'){
      assert.equal(r.readyMs,kind==='missing-ready'?null:120);
      assert.equal(r.playStateCount,kind==='missing-state'?0:1);
      if(!r.ok)assert.match(r.warnings[0],kind==='missing-ready'?/ready/:/state/);
    }
  }
});
