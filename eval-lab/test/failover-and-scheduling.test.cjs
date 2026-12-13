const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),fsp=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {dispatch,files}=require('../node/engine.cjs');

const cfgA={model:'claude-fable-5-2',harness:'claude-code',provider:'anthropic',effort:'max',agentDeviceId:'mac-mini'};
const cfgB={model:'gpt-6.3-astra',harness:'codex',provider:'openai',effort:'high'};

function makeBridge(initial={root:'/selected'}){
 let onMessage,bc,cfg=structuredClone(initial);const calls=[],replies=[],runs=new Map(),tasks=new Map();let seq=0;
 const catalog={
  ok:true,supportsRemoteRoutes:true,
  locations:[{agentDeviceId:'mac-mini',name:'Mac mini'},{agentDeviceId:'mac-studio',name:'Mac Studio'},{agentDeviceId:'share:alice',name:'Alice'}],
  models:[
   {id:'gpt-6.3-astra',name:'GPT-6.3-Astra',agent:'codex',providerId:'openai',providerName:'OpenAI',efforts:['low','high'],defaultEffort:'high'},
   {id:'claude-fable-5-2',name:'Claude Fable 5.2',agent:'claude-code',providerId:'anthropic',providerName:'Anthropic',efforts:['high','max'],defaultEffort:'max'},
  ],
 };
 const remoteCatalog={
  ok:true,
  models:[
   {id:'claude-fable-5-2',name:'Claude Fable 5.2',agent:'claude-code',providerId:'anthropic',providerName:'Anthropic',efforts:['high','max'],defaultEffort:'max'},
   {id:'claude-fable-5-2',name:'Claude Fable 5.2 (Sub)',agent:'claude-code',providerId:'anthropic-sub-115a36ee',providerName:'Anthropic Sub',efforts:['high','max'],defaultEffort:'max'},
  ],
 };
 const cindy={
  downloads:{start:async()=>({ok:true,token:'fixture'})},
  library:async x=>{if(x.op==='write'){cfg=JSON.parse(x.content);return {ok:true};}return {ok:true,content:JSON.stringify(cfg)};},
  node:{request:async x=>{
   calls.push(x);let result={ok:true};
   if(x.method==='defaults')result={root:'/automatic'};
   if(x.method==='bank')result={questions:['q1@v1','q2@v1','q3@v1','q4@v1'].map(k=>({key:'online:fixture:'+k}))};
   if(['online_inspect','online_cached'].includes(x.method))result={indexId:'fixture',questions:['q1@v1','q2@v1','q3@v1','q4@v1'].map(k=>({key:k,installedKey:'online:fixture:'+k}))};
   if(x.method==='online_plan')result={artifacts:[]};
   if(x.method==='online_begin')result={operationId:'op-1'};
   if(x.method==='online_step')result={done:true,result:{bank:'/bank/fixture',key:x.params.question}};
   if(x.method==='grade'||x.method==='reconcile_result')result={status:'graded',scoreExact:'1',score:1};
   if(x.method==='record_failure')result={status:'failed',score:null,reason:x.params.reason};
   if(x.method==='coordinator_state')result={path:'/state.json'};
   if(x.method==='coordinator_plan')result={workspace:x.params.workspace,path:x.params.workspace+'/plan.json',prompt:'Coordinate the plan.'};
   if(['runs','drafts'].includes(x.method))result=[];
   if(x.method==='prepare')result={runId:x.params.runId,workspace:x.params.workspace||(x.params.workspaceRoot?x.params.workspaceRoot+'/eval-runs/'+x.params.runId:'/answers/'+x.params.runId),prompt:'Solve.'};
   return {ok:true,result};
  }},
  tasks:{
   capabilities:async()=>({operations:['create','send','getRun','setRoute'],remoteRoutes:true}),
   listRuns:async x=>({items:[...runs.values()].filter(r=>r.taskId===x.taskId)}),
   create:async x=>{calls.push({create:x});const task={taskId:'t'+(++seq),revision:1,route:x.route,resolvedConfig:x.route,workingDir:'/isolated/'+seq,permissionMode:'auto'};tasks.set(task.taskId,task);return task;},
   setRoute:async x=>{calls.push({setRoute:x});const prev=tasks.get(x.taskId);const next={...prev,revision:(prev?.revision||1)+1,route:x.route,resolvedConfig:x.route};tasks.set(x.taskId,next);return next;},
   setTeamPlan:async x=>{calls.push({setTeamPlan:x});return {ok:true};},
   releaseWorker:async x=>{calls.push({releaseWorker:x});return {ok:true};},
   get:async x=>tasks.get(x.taskId),
   startTeam:async()=>({ok:true,teamId:'team'}),
   getTeam:async()=>({ok:true,leadWorking:false,capacity:{hardLimit:4,remainingSlots:4},workers:[]}),
   send:async x=>{calls.push({send:x});const route=tasks.get(x.taskId)?.resolvedConfig;const run={runId:'r'+(++seq),taskId:x.taskId,status:'running',acceptedConfig:route,acceptedAt:1,execution:{instanceId:'native',generation:1}};runs.set(run.runId,run);return run;},
   getRun:async x=>runs.get(x.runId),
   cancel:async x=>{calls.push({cancel:x});return {status:'cancelled'};},
  },
  onHostMessage:fn=>onMessage=fn,
  send:async x=>calls.push(x),
 };
 const fetch=async url=>{
  if(url==='agent-models')return {ok:true,status:200,json:async()=>catalog};
  if(url.startsWith('agent-models?agent_device_id='))return {ok:true,status:200,json:async()=>remoteCatalog};
  if(url==='bank/official.json')return {ok:true,json:async()=>[]};
  return {ok:true,json:async()=>['q1@v1','q2@v1','q3@v1','q4@v1'].map(key=>({key}))};
 };
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../main.js'),'utf8'),{cindy,crypto,fetch,BroadcastChannel:class{constructor(){bc=this;}postMessage(x){replies.push(x);}},Map,Error,JSON,Date,Set});
 return {calls,replies,runs,tasks,get config(){return cfg;},ui:(id,action,args={})=>bc.onmessage({data:{type:'request',id,action,args}}),cindy};
}

const labelOf=item=>'eval-'+item.runId.replaceAll('-','').slice(0,27);

test('own-device and subscription-family failover is accepted while share:* and BYOK mismatches remain blocked',async()=>{
 const b=makeBridge();
 const shareCfg={...cfgA,agentDeviceId:'share:alice'};
 await b.ui('start','start',{questions:['online:fixture:q1@v1','online:fixture:q2@v1','online:fixture:q3@v1'],configurations:[cfgA,shareCfg],configurationIndexes:[[0],[0],[1]],concurrency:3});
 assert.equal(b.replies.at(-1).ok,true);
 const [failoverItem,byokItem,shareItem]=b.config.batch.items;
 const workers=[
  {worker_id:'w1',session_id:'s1',label:labelOf(failoverItem),model:'claude-fable-5-2',agent_kind:'cc',effort:'max',providerId:'anthropic-sub-115a36ee',agentDeviceId:'mac-studio',fastMode:false,permissionMode:'auto',working_dir:failoverItem.prepared.workspace,status:'done',is_working:false,queued_count:0,completedAt:2000,lastTurnEndedAt:2000},
  {worker_id:'w2',session_id:'s2',label:labelOf(byokItem),model:'claude-fable-5-2',agent_kind:'cc',effort:'max',providerId:'byok-custom',agentDeviceId:'mac-mini',fastMode:false,permissionMode:'auto',working_dir:byokItem.prepared.workspace,status:'done',is_working:false,queued_count:0,completedAt:2000,lastTurnEndedAt:2000},
  {worker_id:'w3',session_id:'s3',label:labelOf(shareItem),model:'claude-fable-5-2',agent_kind:'cc',effort:'max',providerId:'anthropic',agentDeviceId:'mac-studio',fastMode:false,permissionMode:'auto',working_dir:shareItem.prepared.workspace,status:'done',is_working:false,queued_count:0,completedAt:2000,lastTurnEndedAt:2000},
 ];
 b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,capacity:{hardLimit:3,remainingSlots:0},workers});
 await b.ui('poll','query');
 assert.equal(b.config.batch.items[0].status,'graded','own-device + subscription-family failover grades cleanly');
 assert.equal(b.config.batch.items[1].status,'blocked','BYOK provider mismatch stays blocked');
 assert.equal(b.config.batch.items[2].status,'blocked','share:* -> own-device mismatch stays blocked');
});

test('engine grade accepts own-device subscription failover, records actual agentDeviceId, and rejects mismatched share:* or BYOK',async()=>{
 const root=await fsp.mkdtemp(path.join(os.tmpdir(),'eval-failover-grade-'));
 try{
  const bank=path.join(root,'bank'),q=path.join(bank,'q');
  await fsp.mkdir(path.join(q,'candidate'),{recursive:true});
  await fsp.mkdir(path.join(q,'author'),{recursive:true});
  await fsp.writeFile(path.join(q,'candidate/TASK.md'),'solve');
  await fsp.writeFile(path.join(q,'question.json'),JSON.stringify({id:'fixture',revision:'v1',scoringVersion:'v1',title:'Fixture',groups:[{id:'core',weight:'1',mode:'all',items:['a']}]}));
  await fsp.writeFile(path.join(q,'author/grade.py'),"import sys,json\njson.dump({'status':'graded','items':{'a':True}},open(sys.argv[2],'w'))\n");
  await fsp.writeFile(path.join(bank,'distribution.json'),JSON.stringify({format:'eval-lab-bank-v1',questions:[{key:'fixture@v1',path:'q',files:await files(q)}]}));
  const prep=await dispatch('prepare',{root,bank,question:'fixture@v1',runId:'failover-run',model:'claude-fable-5-2',provider:'anthropic',harness:'claude-code',effort:'max',agentDeviceId:'mac-mini'});
  const baseReceipt={channel:'Orca Worker',provenance:'host-team-observed',sessionId:'s1',workerId:'w1',acceptedAt:1000,completedAt:2000};
  await assert.rejects(dispatch('grade',{root,bank,runId:'failover-run',receipt:{...baseReceipt,acceptedConfig:{agentKind:'cc',providerId:'anthropic',model:'claude-fable-5-2',effort:'max',fastMode:false,agentDeviceId:'share:wrong'}}}),/Host execution receipt mismatch/);
  await assert.rejects(dispatch('grade',{root,bank,runId:'failover-run',receipt:{...baseReceipt,acceptedConfig:{agentKind:'cc',providerId:'byok-1234',model:'claude-fable-5-2',effort:'max',fastMode:false,agentDeviceId:'mac-mini'}}}),/Host execution receipt mismatch/);
  const graded=await dispatch('grade',{root,bank,runId:'failover-run',receipt:{...baseReceipt,acceptedConfig:{agentKind:'cc',providerId:'anthropic-sub-115a36ee',model:'claude-fable-5-2',effort:'max',fastMode:false,agentDeviceId:'mac-studio'}}});
  assert.equal(graded.status,'graded');
  assert.equal(graded.agentDeviceId,'mac-studio','actual failover device is persisted on graded result');
  assert.equal(graded.provider,'anthropic','logical configured provider stays intact for leaderboard grouping');
  const rawResult=JSON.parse(await fsp.readFile(path.join(root,'eval-lab-data/runs/failover-run/result.json'),'utf8'));
  assert.equal(rawResult.agentDeviceId,'mac-studio');
  assert.equal(rawResult.requestedAgentDeviceId,'mac-mini');
  assert.ok(prep.workspace);
 }finally{await fsp.rm(root,{recursive:true,force:true});}
});

test('health-tiered fair scheduling deprioritizes failing config, caps probe to 1 slot, and recovers on graded success',async()=>{
 const b=makeBridge();
 const stateCalls=[];
 const origNode=b.cindy.node.request;
 b.cindy.node.request=async x=>{
  if(x.method==='coordinator_state')stateCalls.push(x.params);
  return origNode(x);
 };
 b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,capacity:{hardLimit:3,remainingSlots:3},workers:[]});
 await b.ui('start','start',{questions:['online:fixture:q1@v1','online:fixture:q2@v1','online:fixture:q3@v1','online:fixture:q4@v1'],configurations:[cfgA,cfgB],concurrency:3});
 assert.equal(b.replies.at(-1).ok,true);
 const itemsA=b.config.batch.items.filter(x=>x.config.model==='claude-fable-5-2');
 const itemsB=b.config.batch.items.filter(x=>x.config.model==='gpt-6.3-astra');
 assert.equal(itemsA.length,4);assert.equal(itemsB.length,4);

 // Two consecutive errors on Config A push it to Tier 2 (cooling).
 const errWorkers=itemsA.slice(0,2).map((item,i)=>({
  worker_id:'we'+i,session_id:'se'+i,label:labelOf(item),model:cfgA.model,agent_kind:'cc',effort:'max',providerId:'anthropic',agentDeviceId:'mac-mini',fastMode:false,permissionMode:'auto',working_dir:item.prepared.workspace,status:'error',is_working:false,queued_count:0,failedAt:2000+i,
 }));
 b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,capacity:{hardLimit:3,remainingSlots:3},workers:errWorkers});
 await b.ui('poll-errors','query');
 const afterFail=stateCalls.at(-1).assignments;
 assert.equal(afterFail.length,3);
 assert.equal(afterFail.every(a=>a.config.model==='gpt-6.3-astra'),true,'healthy Config B gets all 3 slots while Config A is degraded');
 assert.equal(b.config.batch.items.find(x=>x.runId===itemsA[2].runId).waitReason,'同配置连续受阻，已降级让路并等待探活');

 // Finish all Config B items so only Tier 2 Config A items remain -> half-open probe caps concurrency to 1.
 const doneBWorkers=itemsB.map((item,i)=>({
  worker_id:'wb'+i,session_id:'sb'+i,label:labelOf(item),model:cfgB.model,agent_kind:'codex',effort:'high',providerId:'openai',fastMode:false,permissionMode:'auto',working_dir:item.prepared.workspace,status:'done',is_working:false,queued_count:0,completedAt:3000+i,lastTurnEndedAt:3000+i,
 }));
 b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,capacity:{hardLimit:3,remainingSlots:3},workers:[...errWorkers,...doneBWorkers]});
 await b.ui('poll-b-done','query');
 const probeAssignments=stateCalls.at(-1).assignments;
 assert.equal(probeAssignments.length,1,'degraded Tier 2 config is capped to 1 half-open probe slot');
 assert.equal(probeAssignments[0].runId,itemsA[2].runId);

 // When the probe succeeds and grades, Config A recovers to Tier 0 (consecutiveErrors=0).
 const probeOkWorker={
  worker_id:'wp0',session_id:'sp0',label:labelOf(itemsA[2]),model:cfgA.model,agent_kind:'cc',effort:'max',providerId:'anthropic',agentDeviceId:'mac-mini',fastMode:false,permissionMode:'auto',working_dir:itemsA[2].prepared.workspace,status:'done',is_working:false,queued_count:0,completedAt:4000,lastTurnEndedAt:4000,
 };
 b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,capacity:{hardLimit:3,remainingSlots:3},workers:[...errWorkers,...doneBWorkers,probeOkWorker]});
 await b.ui('poll-probe-ok','query');
 assert.equal(b.config.batch.items.find(x=>x.runId===itemsA[2].runId).status,'graded');
 const recoveredAssignments=stateCalls.at(-1).assignments;
 assert.equal(recoveredAssignments.length,1);
 assert.equal(recoveredAssignments[0].runId,itemsA[3].runId);
 assert.equal(b.config.batch.configHealth[JSON.stringify([cfgA.model,cfgA.harness,cfgA.provider,cfgA.effort,cfgA.agentDeviceId,''])].consecutiveErrors,0);
});

test('anti-stall dispatch rotation demotes repeatedly unspawned head config in favor of alternate pending config',async()=>{
 const b=makeBridge();
 const stateCalls=[];
 const origNode=b.cindy.node.request;
 b.cindy.node.request=async x=>{
  if(x.method==='coordinator_state')stateCalls.push(x.params);
  return origNode(x);
 };
 b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,capacity:{hardLimit:1,remainingSlots:1},workers:[]});
 await b.ui('start','start',{questions:['online:fixture:q1@v1'],configurations:[cfgA,cfgB],concurrency:1});
 assert.equal(stateCalls.at(-1).assignments[0].config.model,'claude-fable-5-2');
 // Simulate 3 stalled checks (>120s apart) without any worker spawned.
 b.config.batch.checks=3;
 b.config.batch.lastCheckAt=Date.now()-200000;
 await b.ui('poll-rotate','query');
 assert.notEqual(b.config.batch.phase,'blocked','batch rotates to healthy alternate instead of permanently blocking');
 assert.equal(stateCalls.at(-1).assignments[0].config.model,'gpt-6.3-astra');
});

test('anti-stall rotation yields slot from Tier 0 stalled head to Tier 1 and Tier 2 cooling alternates',async()=>{
 const b=makeBridge();
 const stateCalls=[];
 const origNode=b.cindy.node.request;
 b.cindy.node.request=async x=>{
  if(x.method==='coordinator_state')stateCalls.push(x.params);
  return origNode(x);
 };
 b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,capacity:{hardLimit:1,remainingSlots:1},workers:[]});
 await b.ui('start','start',{questions:['online:fixture:q1@v1','online:fixture:q2@v1'],configurations:[cfgA,cfgB],concurrency:1});
 const keyB=JSON.stringify([cfgB.model,cfgB.harness,cfgB.provider,cfgB.effort,cfgB.agentDeviceId||'','']);
 // Config B had 1 prior error (Tier 1), while Config A is Tier 0 but fails to spawn for 3 checks.
 b.config.batch.configHealth={[keyB]:{consecutiveErrors:1,totalErrors:1,lastErrorAt:Date.now(),cooldownUntil:0}};
 b.config.batch.checks=3;
 b.config.batch.lastCheckAt=Date.now()-200000;
 await b.ui('poll-rotate-tier1','query');
 assert.notEqual(b.config.batch.phase,'blocked');
 assert.equal(stateCalls.at(-1).assignments[0].config.model,'gpt-6.3-astra','Tier 1 alternate takes slot after Tier 0 head stalls');

 // Even if Config B is Tier 2 cooling, a newly stalled Tier 0 head yields to a single Tier 2 probe.
 const b2=makeBridge();
 const stateCalls2=[];
 const origNode2=b2.cindy.node.request;
 b2.cindy.node.request=async x=>{
  if(x.method==='coordinator_state')stateCalls2.push(x.params);
  return origNode2(x);
 };
 b2.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,capacity:{hardLimit:1,remainingSlots:1},workers:[]});
 await b2.ui('start2','start',{questions:['online:fixture:q1@v1'],configurations:[cfgA,cfgB],concurrency:1});
 b2.config.batch.configHealth={[keyB]:{consecutiveErrors:2,totalErrors:2,lastErrorAt:Date.now(),cooldownUntil:Date.now()+300000}};
 b2.config.batch.checks=3;
 b2.config.batch.lastCheckAt=Date.now()-200000;
 await b2.ui('poll-rotate-tier2','query');
 assert.notEqual(b2.config.batch.phase,'blocked');
 assert.equal(stateCalls2.at(-1).assignments[0].config.model,'gpt-6.3-astra','Tier 2 cooling alternate gets half-open probe when Tier 0 head stalls');
});

test('coordinator reroute keeps other own devices and sibling subscription accounts of the same model as alternates',async()=>{
 const cfgStudio={...cfgA,agentDeviceId:'mac-studio'};
 const cfgSiblingSub={...cfgA,provider:'anthropic-sub-115a36ee'};

 // 1. Same model on mac-mini offline -> reroutes via setRoute to mac-studio.
 const bDev=makeBridge();
 const origSendDev=bDev.cindy.tasks.send;
 bDev.cindy.tasks.send=async x=>{
  const task=bDev.tasks.get(x.taskId);
  if(task?.route?.agentDeviceId==='mac-mini')throw Object.assign(Error('[DEVICE_OFFLINE] mac-mini offline'),{code:'DEVICE_OFFLINE'});
  return origSendDev(x);
 };
 await bDev.ui('start-dev','start',{questions:['online:fixture:q1@v1'],configurations:[cfgA,cfgStudio],concurrency:2});
 assert.equal(bDev.replies.at(-1).ok,true);
 assert.equal(bDev.calls.filter(c=>c.setRoute).length,1,'setRoute called for other own device');
 assert.equal(bDev.config.batch.coordinator.route.agentDeviceId,'mac-studio');

 // 2. Same model on anthropic limited -> reroutes via setRoute to anthropic-sub-115a36ee.
 const bSub=makeBridge();
 const origSendSub=bSub.cindy.tasks.send;
 bSub.cindy.tasks.send=async x=>{
  const task=bSub.tasks.get(x.taskId);
  if(task?.route?.providerId==='anthropic')throw Object.assign(Error('[SUBSCRIPTION_ACCOUNT_LIMITED] limited'),{code:'SUBSCRIPTION_ACCOUNT_LIMITED'});
  return origSendSub(x);
 };
 await bSub.ui('start-sub','start',{questions:['online:fixture:q1@v1'],configurations:[cfgA,cfgSiblingSub],concurrency:2});
 assert.equal(bSub.replies.at(-1).ok,true);
 assert.equal(bSub.calls.filter(c=>c.setRoute).length,1,'setRoute called for sibling subscription account');
 assert.equal(bSub.config.batch.coordinator.route.providerId,'anthropic-sub-115a36ee');
});

test('coordinator creation falls back on quota error, send reroutes via setRoute, and all-exhausted enters recovering backoff',async()=>{
 // 1. Fallback during cindy.tasks.create
 const b1=makeBridge();
 const origCreate=b1.cindy.tasks.create;
 let createAttempts=0;
 b1.cindy.tasks.create=async x=>{
  createAttempts++;
  if(x.route.model==='claude-fable-5-2')throw Object.assign(Error('[SUBSCRIPTION_ACCOUNT_LIMITED] quota exhausted'),{code:'SUBSCRIPTION_ACCOUNT_LIMITED'});
  return origCreate(x);
 };
 await b1.ui('start-fallback','start',{questions:['online:fixture:q1@v1'],configurations:[cfgA,cfgB],concurrency:2});
 assert.equal(b1.replies.at(-1).ok,true);
 assert.equal(createAttempts,2);
 assert.equal(b1.config.batch.coordinator.route.model,'gpt-6.3-astra');

 // 2. Reroute during coordinatorMessage via cindy.tasks.setRoute
 const b2=makeBridge();
 const origSend=b2.cindy.tasks.send;
 let sendAttempts=0;
 b2.cindy.tasks.send=async x=>{
  sendAttempts++;
  const task=b2.tasks.get(x.taskId);
  if(task?.route?.model==='claude-fable-5-2')throw Object.assign(Error('[SUBSCRIPTION_ACCOUNT_LIMITED] quota exhausted'),{code:'SUBSCRIPTION_ACCOUNT_LIMITED'});
  return origSend(x);
 };
 await b2.ui('start-reroute','start',{questions:['online:fixture:q1@v1'],configurations:[cfgA,cfgB],concurrency:2});
 assert.equal(b2.replies.at(-1).ok,true);
 assert.equal(sendAttempts,2);
 assert.equal(b2.calls.filter(c=>c.setRoute).length,1);
 assert.equal(b2.config.batch.coordinator.route.model,'gpt-6.3-astra');

 // 3. All coordinator routes exhausted -> recovering phase with retryAt, then auto-recovers after retryAt
 const b3=makeBridge();
 let quotaDown=true;
 const origCreate3=b3.cindy.tasks.create;
 b3.cindy.tasks.create=async x=>{
  if(quotaDown)throw Object.assign(Error('[SUBSCRIPTION_ACCOUNT_LIMITED] all accounts exhausted'),{code:'SUBSCRIPTION_ACCOUNT_LIMITED'});
  return origCreate3(x);
 };
 await b3.ui('start-recover','start',{questions:['online:fixture:q1@v1'],configurations:[cfgA],concurrency:1});
 assert.equal(b3.config.batch.phase,'recovering');
 assert.ok(Number.isFinite(b3.config.batch.retryAt)&&b3.config.batch.retryAt>Date.now());
 assert.equal(b3.config.batch.message,'主任务当前账号或路由暂时受限，将自动重试恢复；已有作答和成绩保留。');
 quotaDown=false;
 b3.config.batch.retryAt=Date.now()-1000;
 await b3.ui('poll-recovered','query');
 assert.notEqual(b3.config.batch.phase,'recovering');
 assert.equal(b3.config.batch.coordinatorQuotaRetries,undefined);
 assert.ok(b3.config.batch.coordinator?.taskId);
});
