'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const vm=require('node:vm');
const crypto=require('node:crypto');

const {dispatch,files}=require('../node/engine.cjs');
const {summarizeStandings}=require('../lib/standings-summary.cjs');

const workerLabel=runId=>'eval-'+runId.replaceAll('-','').slice(0,27);

test('reconcile_result(usageOnly:true) backfills missing USD costs safely even after bank/workspace removal',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'eval-cost-backfill-')));
 try{
  const bank=path.join(root,'temp-bank');
  const qDir=path.join(bank,'q');
  await fs.mkdir(path.join(qDir,'candidate'),{recursive:true});
  await fs.mkdir(path.join(qDir,'author'),{recursive:true});
  await fs.writeFile(path.join(qDir,'candidate/TASK.md'),'# Task\n');
  await fs.writeFile(path.join(qDir,'candidate/out.txt'),'ok\n');
  const spec={id:'q1',revision:'v1',title:'Q1',scoringVersion:'v1',environment:'portable Python 3',groups:[{id:'core',weight:'1',mode:'ratio',items:['ok']}]};
  await fs.writeFile(path.join(qDir,'question.json'),JSON.stringify(spec));
  await fs.writeFile(path.join(qDir,'author/grade.py'),"import json,pathlib,sys\npathlib.Path(sys.argv[2]).write_text(json.dumps({'status':'graded','items':{'ok':True}}))\n");
  await fs.writeFile(path.join(bank,'distribution.json'),JSON.stringify({format:'eval-lab-bank-v1',questions:[{key:'q1@v1',title:'Q1',revision:'v1',environment:spec.environment,path:'q',sourceManifestSha256:'a'.repeat(64),files:await files(qDir)}]}));

  const prep=await dispatch('prepare',{root,bank,question:'q1@v1',model:'gemini-4-neon',harness:'acp',effort:'xhigh',provider:'acp-plugin:antigravity:agy',batchId:'batch-1'});
  const graded=await dispatch('grade',{root,runId:prep.runId,receipt:{channel:'Orca Worker',sessionId:'sess-1',workerId:'w-1',acceptedAt:1000,startedAt:2000,completedAt:5000,timingBasis:'host-message-window',usage:{tokens:150000,costUSD:null}}});
  assert.equal(graded.status,'graded');
  assert.equal(graded.score,1);
  assert.equal(graded.costUSD,null);

  // Write an existing review sidecar with environmentDiagnostic, then delete bank & workspace to prove usageOnly stays resilient.
  const reviewPath=path.join(root,'eval-lab-data/runs',prep.runId,'assessment-review.json');
  await fs.writeFile(reviewPath,JSON.stringify({qualityVersion:2,environmentDiagnostic:{status:'ok-note'},durationSeconds:3,totalTokens:150000}));
  await fs.rm(bank,{recursive:true,force:true});
  await fs.rm(prep.workspace,{recursive:true,force:true});

  // 1. No-op when receipt still lacks costUSD (does not error or corrupt review).
  const noop=await dispatch('reconcile_result',{root,runId:prep.runId,usageOnly:true,receipt:{usage:{tokens:150000,costUSD:null}}});
  assert.equal(noop.costUSD,null);
  assert.equal(noop.score,1);

  // 2. Backfills costUSD + costBasis without touching independent score or prior environmentDiagnostic.
  const updated=await dispatch('reconcile_result',{root,runId:prep.runId,usageOnly:true,receipt:{usage:{tokens:150000,costUSD:1.42,costBasis:'reference',approximate:true}}});
  assert.equal(updated.status,'graded');
  assert.equal(updated.score,1);
  assert.equal(updated.costUSD,1.42);
  assert.equal(updated.costBasis,'host-session-estimate');
  const savedReview=JSON.parse(await fs.readFile(reviewPath,'utf8'));
  assert.deepEqual(savedReview.environmentDiagnostic,{status:'ok-note'});
  assert.equal(savedReview.costUSD,1.42);
  const runsAfter=await dispatch('runs',{root});
  assert.equal(runsAfter[0].costUSD,1.42);

  // 3. Idempotent: does not overwrite already-present costUSD under usageOnly.
  const second=await dispatch('reconcile_result',{root,runId:prep.runId,usageOnly:true,receipt:{usage:{tokens:150000,costUSD:9.99}}});
  assert.equal(second.costUSD,1.42);

  // 4. Corrupted review sidecar still fails closed.
  await fs.writeFile(reviewPath,'{corrupt');
  await assert.rejects(dispatch('reconcile_result',{root,runId:prep.runId,usageOnly:true,receipt:{usage:{costUSD:2.5}}}),/评分诊断损坏/);
 }finally{
  await fs.rm(root,{recursive:true,force:true});
 }
});

test('main.js automatically backfills historical missing costs once per session, supports manual refresh_costs, and persists batchCoordinators across batches',async()=>{
 const mainCode=await fs.readFile(path.join(__dirname,'../main.js'),'utf8');
 const runA='11111111-1111-4111-8111-111111111111';
 const runB='22222222-2222-4222-8222-222222222222';
 const runMismatch='33333333-3333-4333-8333-333333333333';
 const runUntracked='44444444-4444-4444-8444-444444444444';

 let cfg={
  root:'/selected',
  batch:{
   id:'batch-old',
   mode:'coordinator',
   status:'completed',
   coordinator:{taskId:'coord-wave-0',hidden:true,status:'active',permissionMode:'auto'},
   coordinatorUsage:{tokens:50000,costUSD:null},
   waves:[
    {id:'w1',coordinator:{taskId:'coord-wave-1',hidden:true,status:'active',permissionMode:'auto'},coordinatorUsage:{tokens:30000,costUSD:null}},
   ],
   items:[
    {runId:runA,question:'online:b:audio@v2',config:{model:'gemini-4-neon',harness:'acp',effort:'xhigh',provider:'acp-plugin:agy'},status:'graded',result:{status:'graded',score:0.9,scoreExact:'9/10',costUSD:null}},
    {runId:runB,waveId:'w1',question:'online:b:audio@v2',config:{model:'grok-4.7',harness:'pi',effort:'high',provider:'xai'},status:'graded',result:{status:'graded',score:0.8,scoreExact:'4/5',costUSD:null}},
    {runId:runMismatch,question:'online:b:audio@v2',config:{model:'claude-opus-5-5',harness:'claude-code',effort:'high',provider:'anthropic'},status:'graded',result:{status:'graded',score:0.85,scoreExact:'17/20',costUSD:null}},
   ],
  },
 };

 const localRuns=[
  {runId:runA,batchId:'batch-old',questionId:'audio',title:'Audio',revision:'v2',releaseHash:'r1',distributionHash:'d1',model:'gemini-4-neon',harness:'acp',effort:'xhigh',provider:'acp-plugin:agy',status:'graded',score:0.9,scoreExact:'9/10',durationSeconds:120,totalTokens:180000,costUSD:null,gradedAt:'2026-12-10T01:00:00Z'},
  {runId:runB,batchId:'batch-old',questionId:'audio',title:'Audio',revision:'v2',releaseHash:'r1',distributionHash:'d1',model:'grok-4.7',harness:'pi',effort:'high',provider:'xai',status:'graded',score:0.8,scoreExact:'4/5',durationSeconds:90,totalTokens:110000,costUSD:null,gradedAt:'2026-12-10T01:05:00Z'},
  {runId:runMismatch,batchId:'batch-old',questionId:'audio',title:'Audio',revision:'v2',releaseHash:'r1',distributionHash:'d1',model:'claude-opus-5-5',harness:'claude-code',effort:'high',provider:'anthropic',status:'graded',score:0.85,scoreExact:'17/20',durationSeconds:100,totalTokens:120000,costUSD:null,gradedAt:'2026-12-10T01:10:00Z'},
  {runId:runUntracked,batchId:'batch-ancient-lost',questionId:'audio',title:'Audio',revision:'v2',releaseHash:'r1',distributionHash:'d1',model:'deepseek-v4',harness:'pi',effort:'high',provider:'deepseek',status:'graded',score:0.7,scoreExact:'7/10',durationSeconds:80,totalTokens:90000,costUSD:null,gradedAt:'2026-12-09T01:00:00Z'},
 ];

 let hostPricingEnabled=false;
 const getTeamCalls=[],reconcileCalls=[],responses=new Map(),toolResults=[];
 let onHostMessage,bcOnMessage,seq=0;

 const cindy={
  request:async()=>({context:{locale:'zh-CN'}}),
  library:async x=>{
   if(x.op==='write'){if(x.path==='settings.json')cfg=JSON.parse(x.content);return {ok:true};}
   return {ok:true,content:JSON.stringify(cfg)};
  },
  node:{
   request:async x=>{
    const m=x.method,p=x.params||{};
    if(m==='preflight')return {ok:true,result:{ok:true}};
    if(m==='bank')return {ok:true,result:{questions:[{key:'online:b:audio@v2',questionId:'audio',title:'Audio',revision:'v2',releaseHash:'r1',distributionHash:'d1'}]}};
    if(m==='online_cached'||m==='online_inspect')return {ok:true,result:{indexId:'a'.repeat(64),pinned:true,questions:[{key:'audio@v2',title:'Audio',revision:'v2',questionId:'audio',releaseHash:'r1',distributionHash:'d1',installedKey:'online:b:audio@v2'}]}};
    if(m==='runs')return {ok:true,result:localRuns.map(r=>({...r}))};
    if(m==='drafts')return {ok:true,result:[]};
    if(m==='standings')return {ok:true,result:summarizeStandings(localRuns,p.questions,p)};
    if(m==='prepare')return {ok:true,result:{runId:p.runId,workspace:'/iso/1/eval-runs/'+p.runId,prompt:'Solve',authorizationScope:'Solve'}};
    if(m==='coordinator_plan')return {ok:true,result:{workspace:p.workspace,path:p.workspace+'/plan.json',prompt:'Coord'}};
    if(m==='coordinator_state')return {ok:true,result:{path:'/iso/1/state.json'}};
    if(m==='reconcile_result'){
     reconcileCalls.push(p);
     const row=localRuns.find(r=>r.runId===p.runId);
     if(row&&p.receipt?.usage?.costUSD!=null){
      row.costUSD=p.receipt.usage.costUSD;
      row.costBasis=p.receipt.usage.approximate?'host-session-estimate':'host-session-total';
     }
     return {ok:true,result:{...row}};
    }
    return {ok:true,result:{ok:true}};
   },
  },
  tasks:{
   capabilities:async()=>({operations:['create','send','getRun','open'],hiddenTasks:true,remoteRoutes:true,teamWorkerPermissions:true,fullAccessWriteRequest:true}),
   create:async x=>({taskId:'coord-new-'+(++seq),revision:1,title:x.title,hidden:true,workingDir:'/iso/'+seq,permissionMode:'auto'}),
   get:async x=>({taskId:x.taskId,revision:1,workingDir:'/iso/1',permissionMode:'auto'}),
   startTeam:async()=>({ok:true,teamId:'team-new'}),
   setTeamPlan:async()=>({ok:true}),
   send:async x=>({runId:'run-'+(++seq),taskId:x.taskId,status:'completed'}),
   getTeam:async({taskId})=>{
    getTeamCalls.push(taskId);
    if(taskId==='coord-wave-0'){
     return {
      ok:true,leadWorking:false,waitingForUser:false,
      coordinatorUsage:{tokens:50000,costUSD:hostPricingEnabled?0.12:null,approximate:true},
      workers:[
       {label:workerLabel(runA),worker_id:'wA',session_id:'sA',model:'gemini-4-neon',agent_kind:'acp',effort:'xhigh',providerId:'acp-plugin:agy',status:'done',acceptedAt:1000,startedAt:2000,completedAt:122000,timingBasis:'host-message-window',usage:{tokens:180000,costUSD:hostPricingEnabled?1.41:null,costBasis:'reference',approximate:true}},
       // Wrong model on colliding label must NEVER be trusted for runMismatch!
       {label:workerLabel(runMismatch),worker_id:'wM',session_id:'sM',model:'wrong-model',agent_kind:'cc',effort:'high',providerId:'anthropic',status:'done',acceptedAt:1000,startedAt:2000,completedAt:102000,timingBasis:'host-message-window',usage:{tokens:120000,costUSD:9.99}},
      ],
     };
    }
    if(taskId==='coord-wave-1'){
     return {
      ok:true,leadWorking:false,waitingForUser:false,
      coordinatorUsage:{tokens:30000,costUSD:hostPricingEnabled?0.08:null,approximate:true},
      workers:[
       {label:workerLabel(runB),worker_id:'wB',session_id:'sB',model:'grok-4.7',agent_kind:'pi',effort:'high',providerId:'xai',status:'done',acceptedAt:1000,startedAt:2000,completedAt:92000,timingBasis:'host-message-window',usage:{tokens:110000,costUSD:hostPricingEnabled?0.74:null,costBasis:'reference',approximate:true}},
      ],
     };
    }
    return {ok:true,leadWorking:false,waitingForUser:false,workers:[]};
   },
  },
  onHostMessage:fn=>{onHostMessage=fn;},
  send:async msg=>{if(msg.type==='tool-result')toolResults.push(msg);},
 };

 const fetchMock=async url=>{
  if(url==='agent-models')return {ok:true,status:200,json:async()=>({ok:true,models:[{id:'grok-4.7',name:'Grok 4.7',agent:'pi',providerId:'xai',providerName:'xAI',efforts:['high'],defaultEffort:'high'}]})};
  if(url==='bank/catalog.json')return {ok:true,json:async()=>[{key:'audio@v2',title:'Audio',revision:'v2'}]};
  if(url==='bank/official.json')return {ok:true,json:async()=>[]};
  return {ok:false,status:404,json:async()=>({})};
 };

 class FakeBC{
  set onmessage(fn){bcOnMessage=fn;}
  postMessage(msg){if(msg?.type==='response')responses.set(msg.id,msg);}
 }
 vm.runInNewContext(mainCode,{
  cindy,crypto,fetch:fetchMock,BroadcastChannel:FakeBC,
  Map,Set,Error,JSON,Date,Promise,Object,Array,Number,String,Boolean,Math,
 });
 await new Promise(r=>setImmediate(r));

 const ui=async(action,args={})=>{
  const id='req-'+crypto.randomUUID();
  await bcOnMessage({data:{type:'request',id,action,args}});
  const res=responses.get(id);
  assert.ok(res,`response for ${action}`);
  assert.equal(res.ok,true,res.message);
  return res.result;
 };

 // 1. On older Cindy build (costUSD: null), first status checks both waves ONCE and reports canRefreshCosts=true.
 const st1=await ui('status');
 assert.equal(st1.canRefreshCosts,true);
 assert.equal(reconcileCalls.length,0);
 assert.deepEqual([...getTeamCalls].sort(),['coord-wave-0','coord-wave-1']);

 // 2. Subsequent status poll does NOT spam getTeam again for already-attempted runs.
 getTeamCalls.length=0;
 const st2=await ui('status');
 assert.equal(st2.canRefreshCosts,true);
 assert.equal(getTeamCalls.length,0,'second poll must not re-query coordinators');

 // 3. Start a brand-new batch -> previous batch's coordinator taskIds MUST be preserved in cfg.batchCoordinators!
 await ui('start',{questions:['online:b:audio@v2'],configurations:[{model:'grok-4.7',harness:'pi',effort:'high',provider:'xai'}],downloadConfirmed:true});
 assert.deepEqual(cfg.batchCoordinators['batch-old'].taskIds,['coord-wave-0','coord-wave-1']);

 // 4. Host upgrades to include official API reference pricing -> manual refresh_costs backfills BOTH wave 0 & wave 1 runs from batchCoordinators,
 //    refuses the mismatched worker, and leaves the untracked run alone.
 hostPricingEnabled=true;
 const ref=await ui('refresh_costs');
 assert.equal(ref.ok,true);
 assert.equal(ref.updatedCount,2);
 assert.equal(ref.skippedNoCoordinator,1);
 assert.equal(ref.stillMissingCount,2);
 assert.equal(reconcileCalls.length,2);
 assert.ok(reconcileCalls.every(c=>c.usageOnly===true));
 assert.equal(localRuns.find(r=>r.runId===runA).costUSD,1.41);
 assert.equal(localRuns.find(r=>r.runId===runB).costUSD,0.74);
 assert.equal(localRuns.find(r=>r.runId===runMismatch).costUSD,null,'worker model mismatch must not attribute cost');
 assert.equal(localRuns.find(r=>r.runId===runUntracked).costUSD,null);

 // 5. Agent get_standings sees updated USD Pareto frontier AND reports remaining missingModels clearly.
 const callId='c-standings';
 await onHostMessage({type:'tool-call',tool:'get_standings',args:{bankId:'default',mode:'latest'},callId});
 const stTool=toolResults.find(r=>r.callId===callId);
 assert.equal(stTool.ok,true);
 assert.equal(stTool.result.pareto.cost.available,true);
 assert.equal(stTool.result.pareto.cost.missingCount,2);
 assert.deepEqual(stTool.result.pareto.cost.missingModels.map(m=>m.model).sort(),['claude-opus-5-5','deepseek-v4']);
});

test('view.js renders excluded-model strip actions and triggers refresh_costs cleanly in both zh-CN and en',async()=>{
 const viewCode=await fs.readFile(path.join(__dirname,'../view.js'),'utf8');
 const EvalCharts=require('../charts.js');
 const {aggregate}=require('../standings.js');
 const {translate}=require('../i18n.js');

 const qs=[
  {questionId:'a',title:'Q A',revision:'v1',releaseHash:'r',distributionHash:'d'},
  {questionId:'b',title:'Q B',revision:'v1',releaseHash:'r',distributionHash:'d'},
 ];
 const mkRun=(qid,model,score,costUSD)=>({questionId:qid,title:'Q '+qid,revision:'v1',releaseHash:'r',distributionHash:'d',runId:`${model}-${qid}`,model,harness:'codex',provider:'p-'+model,effort:'high',status:'graded',scoreExact:String(score),durationSeconds:120,costUSD,gradedAt:'2026-12-10T00:00:00Z'});
 const rows=aggregate([
  mkRun('a','gpt-6.2-astra',0.9,1.2),mkRun('b','gpt-6.2-astra',0.9,1.4),
  mkRun('a','claude-opus-5-5',0.85,2.0),mkRun('b','claude-opus-5-5',0.85,2.2),
  mkRun('a','gemini-4-neon',0.95,null),mkRun('b','gemini-4-neon',0.95,null),
 ],qs,'latest');

 for(const locale of ['zh-CN','en']){
  const rpcCalls=[];let refreshed=0,historyCount=0,rpcReply={ok:true,updatedCount:0,checkedRuns:2,skippedNoCoordinator:0};
  const box={hidden:true,innerHTML:'',querySelectorAll:()=>[],querySelector:()=>null};
  const start=viewCode.indexOf('async function triggerCostRefresh(){');
  const end=viewCode.indexOf('function renderHistoryMatrix(');
  assert.ok(start>0&&end>start);
  const ctx={
   $:sel=>sel==='#history-charts'?box:null,
   esc:x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])),
   tr:(s,p)=>translate(locale,s,p),
   EvalCharts,
   state:{canRefreshCosts:true,models:[]},
   modelDisplayName:r=>r.model,
   displayEffort:(_,e)=>e,
   barMetric:'score',paretoAxis:'auto',collapseEfforts:'auto',expandedModelGroups:new Set(),
   costRefreshBusy:false,costRefreshNotice:'',
   rpc:async(action,args)=>{rpcCalls.push({action,args});return rpcReply;},
   refresh:async()=>{refreshed++;},
   history:()=>{historyCount++;ctx.renderHistoryCharts(rows);},
   document:{querySelectorAll:()=>[]},
   setTimeout:()=>{},
  };
  vm.runInNewContext(viewCode.slice(start,end),ctx);
  ctx.renderHistoryCharts(rows);
  assert.equal(box.hidden,false);
  assert.match(box.innerHTML,/data-refresh-costs/);
  assert.match(box.innerHTML,/data-pareto-axis="time"/);
  assert.match(box.innerHTML,/gemini-4-neon/);
  if(locale!=='zh-CN')assert.doesNotMatch(box.innerHTML,/[\u3400-\u9fff]/,`Chinese leaked in ${locale} live chart HTML`);

  // Trigger refresh when host still lacks pricing -> notice appears, no unnecessary refresh().
  await ctx.triggerCostRefresh();
  assert.equal(rpcCalls.length,1);
  assert.equal(rpcCalls[0].action,'refresh_costs');
  assert.equal(refreshed,0);
  assert.ok(historyCount>=2);
  assert.match(box.innerHTML,locale==='zh-CN'?/暂未获取到新的 USD 费用/:/No new USD costs available yet/);
  if(locale!=='zh-CN')assert.doesNotMatch(box.innerHTML,/[\u3400-\u9fff]/);

  // Trigger refresh when host backfills 2 runs -> refresh() called and updated count notice shown.
  rpcReply={ok:true,updatedCount:2,checkedRuns:2,skippedNoCoordinator:0};
  await ctx.triggerCostRefresh();
  assert.equal(refreshed,1);
  assert.match(box.innerHTML,locale==='zh-CN'?/已补齐 2 条历史作答的 USD 费用/:/Backfilled USD costs for 2 historical runs/);
  if(locale!=='zh-CN')assert.doesNotMatch(box.innerHTML,/[\u3400-\u9fff]/);
 }
});

test('refreshMissingCosts propagates costs to offline-regraded runs from priced ancestors and original coordinators',async()=>{
 const mainCode=await fs.readFile(path.join(__dirname,'../main.js'),'utf8');
 const srcRun='aaaa1111-1111-4111-8111-111111111111';
 const rgChild='bbbb2222-2222-4222-8222-222222222222';
 const rgGrandchild='cccc3333-3333-4333-8333-333333333333';
 const pricedSrc='dddd4444-4444-4444-8444-444444444444';
 const rgFromPriced='eeee5555-5555-4555-8555-555555555555';
 const deletedSrc='ffff6666-6666-4666-8666-666666666666';
 const rgFromDeleted='77777777-7777-4777-8777-777777777777';

 const cfg={
  root:'/selected',
  batchCoordinators:{
   'batch-src':{taskIds:['coord-src'],updatedAt:100},
   'batch-deleted':{taskIds:['coord-del'],updatedAt:90},
  },
 };
 const localRuns=[
  {runId:srcRun,batchId:'batch-src',questionId:'audio',title:'Audio',revision:'v2',releaseHash:'r1',distributionHash:'d1',model:'gpt-6.2-sol',harness:'codex',effort:'high',provider:'openai',status:'graded',score:0.8,scoreExact:'4/5',durationSeconds:100,totalTokens:120000,costUSD:null,gradedAt:'2026-12-10T01:00:00Z'},
  {runId:rgChild,batchId:null,regradedFromRunId:srcRun,regradedFromBatchId:'batch-src',questionId:'audio',title:'Audio',revision:'v3',releaseHash:'r2',distributionHash:'d2',model:'gpt-6.2-sol',harness:'codex',effort:'high',provider:'openai',status:'graded',score:0.9,scoreExact:'9/10',durationSeconds:100,totalTokens:120000,costUSD:null,gradedAt:'2026-12-11T01:00:00Z'},
  {runId:rgGrandchild,batchId:null,regradedFromRunId:rgChild,regradedFromBatchId:'batch-src',questionId:'audio',title:'Audio',revision:'v4',releaseHash:'r3',distributionHash:'d3',model:'gpt-6.2-sol',harness:'codex',effort:'high',provider:'openai',status:'graded',score:0.95,scoreExact:'19/20',durationSeconds:100,totalTokens:120000,costUSD:null,gradedAt:'2026-12-12T01:00:00Z'},
  {runId:pricedSrc,batchId:'batch-gone',questionId:'audio',title:'Audio',revision:'v2',releaseHash:'r1',distributionHash:'d1',model:'claude-opus-5-5',harness:'claude-code',effort:'high',provider:'anthropic',status:'graded',score:0.9,scoreExact:'9/10',durationSeconds:200,totalTokens:200000,costUSD:2.4,costBasis:'host-session-estimate',gradedAt:'2026-12-10T02:00:00Z'},
  {runId:rgFromPriced,batchId:null,regradedFromRunId:pricedSrc,questionId:'audio',title:'Audio',revision:'v3',releaseHash:'r2',distributionHash:'d2',model:'claude-opus-5-5',harness:'claude-code',effort:'high',provider:'anthropic',status:'graded',score:0.9,scoreExact:'9/10',durationSeconds:200,totalTokens:200000,costUSD:null,gradedAt:'2026-12-11T02:00:00Z'},
  {runId:rgFromDeleted,batchId:null,regradedFromRunId:deletedSrc,regradedFromBatchId:'batch-deleted',questionId:'audio',title:'Audio',revision:'v3',releaseHash:'r2',distributionHash:'d2',model:'grok-4.7',harness:'pi',effort:'high',provider:'xai',status:'graded',score:0.85,scoreExact:'17/20',durationSeconds:90,totalTokens:90000,costUSD:null,gradedAt:'2026-12-11T03:00:00Z'},
 ];
 const getTeamCalls=[],responses=new Map();
 let bcOnMessage,seq=0;
 const fetchMock=async url=>{
  if(url==='agent-models')return {ok:true,status:200,json:async()=>({ok:true,models:[]})};
  if(url==='bank/catalog.json')return {ok:true,json:async()=>[{key:'audio@v3',title:'Audio',revision:'v3'}]};
  if(url==='bank/official.json')return {ok:true,json:async()=>[]};
  return {ok:false,status:404,json:async()=>({})};
 };
 const cindy={
  request:async()=>({context:{locale:'zh-CN'}}),
  library:async x=>x.op==='write'?{ok:true}:{ok:true,content:JSON.stringify(cfg)},
  node:{
   request:async x=>{
    const m=x.method,p=x.params||{};
    if(m==='preflight')return {ok:true,result:{ok:true}};
    if(m==='bank')return {ok:true,result:{questions:[{key:'online:b:audio@v3',questionId:'audio',title:'Audio',revision:'v3',releaseHash:'r2',distributionHash:'d2'}]}};
    if(m==='online_cached'||m==='online_inspect')return {ok:true,result:{indexId:'a'.repeat(64),pinned:true,questions:[{key:'audio@v3',title:'Audio',revision:'v3',questionId:'audio',releaseHash:'r2',distributionHash:'d2',installedKey:'online:b:audio@v3'}]}};
    if(m==='runs')return {ok:true,result:localRuns.map(r=>({...r}))};
    if(m==='drafts')return {ok:true,result:[]};
    if(m==='reconcile_result'){
     const row=localRuns.find(r=>r.runId===p.runId);
     if(row&&p.receipt?.usage?.costUSD!=null){
      row.costUSD=p.receipt.usage.costUSD;
      row.costBasis=p.receipt.usage.approximate?'host-session-estimate':'host-session-total';
     }
     return {ok:true,result:{...row}};
    }
    throw Error('Unexpected node method '+m);
   },
  },
  tasks:{
   capabilities:async()=>({ok:true,teamWorkerPermissions:true}),
   getTeam:async({taskId})=>{
    getTeamCalls.push(taskId);
    if(taskId==='coord-src'){
     return {ok:true,workers:[{label:workerLabel(srcRun),worker_id:'w-src',session_id:'s-src',model:'gpt-6.2-sol',agent_kind:'codex',effort:'high',providerId:'openai',status:'done',acceptedAt:1000,startedAt:2000,completedAt:102000,timingBasis:'host-message-window',usage:{tokens:120000,costUSD:0.65,costBasis:'reference',approximate:true}}]};
    }
    if(taskId==='coord-del'){
     return {ok:true,workers:[{label:workerLabel(deletedSrc),worker_id:'w-del',session_id:'s-del',model:'grok-4.7',agent_kind:'pi',effort:'high',providerId:'xai',status:'done',acceptedAt:1000,startedAt:2000,completedAt:92000,timingBasis:'host-message-window',usage:{tokens:90000,costUSD:0.42,costBasis:'reference',approximate:true}}]};
    }
    return {ok:false};
   },
  },
  onHostMessage:()=>{},
  send:async()=>{},
 };
 class FakeBroadcastChannel{
  set onmessage(fn){bcOnMessage=fn;}
  postMessage(msg){if(msg?.type==='response')responses.set(msg.id,msg);}
 }
 vm.runInNewContext(mainCode,{cindy,fetch:fetchMock,BroadcastChannel:FakeBroadcastChannel,URL,crypto,console,Date,JSON,Math,Object,Array,Map,Set,Promise,Error,Number,String,Boolean,RegExp,setTimeout,clearTimeout});
 await new Promise(r=>setImmediate(r));
 const rpc=async(action,args={})=>{
  const id='req-'+(++seq);
  await bcOnMessage({data:{type:'request',id,action,args}});
  const res=responses.get(id);
  assert.ok(res?.ok,`rpc ${action} failed: ${res?.message}`);
  return res.result;
 };
 const res=await rpc('refresh_costs',{});
 assert.equal(res.updatedCount,5);
 assert.equal(res.stillMissingCount,0);
 assert.equal(localRuns.find(r=>r.runId===srcRun).costUSD,0.65);
 assert.equal(localRuns.find(r=>r.runId===rgChild).costUSD,0.65,'regraded child inherits newly backfilled source cost');
 assert.equal(localRuns.find(r=>r.runId===rgGrandchild).costUSD,0.65,'regraded grandchild inherits chained cost');
 assert.equal(localRuns.find(r=>r.runId===rgFromPriced).costUSD,2.4,'regraded run inherits cost directly from priced ancestor without coordinator');
 assert.equal(localRuns.find(r=>r.runId===rgFromDeleted).costUSD,0.42,'regraded run resolves deleted source worker via regradedFromRunId + regradedFromBatchId');
 assert.deepEqual(getTeamCalls.sort(),['coord-del','coord-src']);
});

test('refreshMissingCosts recovers chained regrade costs when intermediate archived runs are deleted',async()=>{
 const mainCode=await fs.readFile(path.join(__dirname,'../main.js'),'utf8');
 const originRunDeleted='88881111-1111-4111-8111-111111111111';
 const midRunDeleted='88882222-2222-4222-8222-222222222222';
 const leafRunAfterDoubleDelete='88883333-3333-4333-8333-333333333333';
 const pricedOrigin='99991111-1111-4111-8111-111111111111';
 const missingMid='99992222-2222-4222-8222-222222222222';
 const leafAfterMidDelete='99993333-3333-4333-8333-333333333333';

 const cfg={
  root:'/selected',
  batchCoordinators:{
   'batch-origin':{taskIds:['coord-origin'],updatedAt:100},
  },
 };
 const localRuns=[
  {
   runId:leafRunAfterDoubleDelete,
   batchId:'regrade-step-2',
   regradedFromRunId:midRunDeleted,
   originRunId:originRunDeleted,
   originBatchId:'batch-origin',
   regradedFromBatchId:'batch-origin',
   questionId:'audio',
   title:'Audio',
   revision:'v4',
   releaseHash:'r3',
   distributionHash:'d3',
   model:'gpt-6.2-sol',
   harness:'codex',
   effort:'high',
   provider:'openai',
   status:'graded',
   score:0.95,
   scoreExact:'19/20',
   durationSeconds:110,
   totalTokens:140000,
   costUSD:null,
   gradedAt:'2026-12-12T03:00:00Z',
  },
  {
   runId:pricedOrigin,
   batchId:'batch-gone',
   questionId:'audio',
   title:'Audio',
   revision:'v2',
   releaseHash:'r1',
   distributionHash:'d1',
   model:'claude-opus-5-5',
   harness:'claude-code',
   effort:'high',
   provider:'anthropic',
   status:'graded',
   score:0.85,
   scoreExact:'17/20',
   durationSeconds:150,
   totalTokens:180000,
   costUSD:1.75,
   costBasis:'host-session-estimate',
   gradedAt:'2026-12-10T03:00:00Z',
  },
  {
   runId:leafAfterMidDelete,
   batchId:'regrade-step-2',
   regradedFromRunId:missingMid,
   originRunId:pricedOrigin,
   originBatchId:'batch-gone',
   regradedFromBatchId:'batch-gone',
   questionId:'audio',
   title:'Audio',
   revision:'v4',
   releaseHash:'r3',
   distributionHash:'d3',
   model:'claude-opus-5-5',
   harness:'claude-code',
   effort:'high',
   provider:'anthropic',
   status:'graded',
   score:0.9,
   scoreExact:'18/20',
   durationSeconds:150,
   totalTokens:180000,
   costUSD:null,
   gradedAt:'2026-12-12T04:00:00Z',
  },
 ];
 const getTeamCalls=[],responses=new Map();
 let bcOnMessage,seq=0;
 const fetchMock=async url=>{
  if(url==='agent-models')return {ok:true,status:200,json:async()=>({ok:true,models:[]})};
  if(url==='bank/catalog.json')return {ok:true,json:async()=>[{key:'audio@v4',title:'Audio',revision:'v4'}]};
  if(url==='bank/official.json')return {ok:true,json:async()=>[]};
  return {ok:false,status:404,json:async()=>({})};
 };
 const cindy={
  request:async()=>({context:{locale:'zh-CN'}}),
  library:async x=>x.op==='write'?{ok:true}:{ok:true,content:JSON.stringify(cfg)},
  node:{
   request:async x=>{
    const m=x.method,p=x.params||{};
    if(m==='preflight')return {ok:true,result:{ok:true}};
    if(m==='bank')return {ok:true,result:{questions:[{key:'online:b:audio@v4',questionId:'audio',title:'Audio',revision:'v4',releaseHash:'r3',distributionHash:'d3'}]}};
    if(m==='online_cached'||m==='online_inspect')return {ok:true,result:{indexId:'a'.repeat(64),pinned:true,questions:[{key:'audio@v4',title:'Audio',revision:'v4',questionId:'audio',releaseHash:'r3',distributionHash:'d3',installedKey:'online:b:audio@v4'}]}};
    if(m==='runs')return {ok:true,result:localRuns.map(r=>({...r}))};
    if(m==='drafts')return {ok:true,result:[]};
    if(m==='reconcile_result'){
     const row=localRuns.find(r=>r.runId===p.runId);
     if(row&&p.receipt?.usage?.costUSD!=null){
      row.costUSD=p.receipt.usage.costUSD;
      row.costBasis=p.receipt.usage.approximate?'host-session-estimate':'host-session-total';
     }
     return {ok:true,result:{...row}};
    }
    throw Error('Unexpected node method '+m);
   },
  },
  tasks:{
   capabilities:async()=>({ok:true,teamWorkerPermissions:true}),
   getTeam:async({taskId})=>{
    getTeamCalls.push(taskId);
    if(taskId==='coord-origin'){
     return {ok:true,workers:[{label:workerLabel(originRunDeleted),worker_id:'w-orig',session_id:'s-orig',model:'gpt-6.2-sol',agent_kind:'codex',effort:'high',providerId:'openai',status:'done',acceptedAt:1000,startedAt:2000,completedAt:112000,timingBasis:'host-message-window',usage:{tokens:140000,costUSD:0.88,costBasis:'reference',approximate:true}}]};
    }
    return {ok:false};
   },
  },
  onHostMessage:()=>{},
  send:async()=>{},
 };
 class FakeBroadcastChannel{
  set onmessage(fn){bcOnMessage=fn;}
  postMessage(msg){if(msg?.type==='response')responses.set(msg.id,msg);}
 }
 vm.runInNewContext(mainCode,{cindy,fetch:fetchMock,BroadcastChannel:FakeBroadcastChannel,URL,crypto,console,Date,JSON,Math,Object,Array,Map,Set,Promise,Error,Number,String,Boolean,RegExp,setTimeout,clearTimeout});
 await new Promise(r=>setImmediate(r));
 const rpc=async(action,args={})=>{
  const id='req-'+(++seq);
  await bcOnMessage({data:{type:'request',id,action,args}});
  const res=responses.get(id);
  assert.ok(res?.ok,`rpc ${action} failed: ${res?.message}`);
  return res.result;
 };
 const res=await rpc('refresh_costs',{});
 assert.equal(res.updatedCount,2);
 assert.equal(res.stillMissingCount,0);
 assert.equal(localRuns.find(r=>r.runId===leafRunAfterDoubleDelete).costUSD,0.88,'recovers worker cost via originRunId + originBatchId when intermediate and origin runs are both deleted');
 assert.equal(localRuns.find(r=>r.runId===leafAfterMidDelete).costUSD,1.75,'jumps across deleted intermediate run via originRunId to inherit priced origin run');
 assert.deepEqual(getTeamCalls,['coord-origin']);
 assert.equal(res.supportsArchivedWorkers,false,'omits includeArchived on older hosts without teamArchivedWorkers capability');
});

test('refreshMissingCosts passes includeArchived:true when supported, prioritizes recent batches, and avoids prematurely caching partially queried runs',async()=>{
 const mainCode=await fs.readFile(path.join(__dirname,'../main.js'),'utf8');
 const recentRun='99991111-1111-4111-8111-111111111111';
 const recentRegrade='99992222-2222-4222-8222-222222222222';
 const ancientRuns=[];
 const batchCoordinators={'batch-recent':{taskIds:['coord-recent'],updatedAt:9999}};
 for(let i=0;i<55;i++){
  const suffix=String(i).padStart(4,'0');
  const rid=`8888${suffix}-1111-4111-8111-111111111111`;
  const bid=`batch-old-${i}`;
  batchCoordinators[bid]={taskIds:[`coord-old-${i}`],updatedAt:i+1};
  ancientRuns.push({
   runId:rid,batchId:bid,questionId:'audio',title:'Audio',revision:'v2',releaseHash:'r1',distributionHash:'d1',
   model:'gpt-6.2-sol',harness:'codex',effort:'high',provider:'openai',status:'graded',
   score:0.8,scoreExact:'4/5',durationSeconds:100,totalTokens:100000,costUSD:null,
   gradedAt:`2026-11-${String((i%28)+1).padStart(2,'0')}T01:00:00Z`,
  });
 }
 const localRuns=[
  ...ancientRuns,
  {runId:recentRun,batchId:'batch-recent',questionId:'audio',title:'Audio',revision:'v3',releaseHash:'r2',distributionHash:'d2',model:'gpt-6.3-astra',harness:'codex',effort:'high',provider:'openai',status:'graded',score:0.9,scoreExact:'9/10',durationSeconds:120,totalTokens:437508,costUSD:null,gradedAt:'2026-12-12T12:00:00Z'},
  {runId:recentRegrade,batchId:'regrade-1',regradedFromRunId:recentRun,questionId:'audio',title:'Audio',revision:'v4',releaseHash:'r3',distributionHash:'d3',model:'gpt-6.3-astra',harness:'codex',effort:'high',provider:'openai',status:'graded',score:0.95,scoreExact:'19/20',durationSeconds:120,totalTokens:437508,costUSD:null,gradedAt:'2026-12-14T12:00:00Z'},
 ];
 const cfg={root:'/selected',batchCoordinators};
 const getTeamCalls=[],responses=new Map();
 let bcOnMessage,seq=0;
 const fetchMock=async url=>{
  if(url==='agent-models')return {ok:true,status:200,json:async()=>({ok:true,models:[]})};
  if(url==='bank/catalog.json')return {ok:true,json:async()=>[{key:'audio@v4',title:'Audio',revision:'v4'}]};
  if(url==='bank/official.json')return {ok:true,json:async()=>[]};
  return {ok:false,status:404,json:async()=>({})};
 };
 const cindy={
  request:async()=>({context:{locale:'zh-CN'}}),
  library:async x=>x.op==='write'?{ok:true}:{ok:true,content:JSON.stringify(cfg)},
  node:{
   request:async x=>{
    const m=x.method,p=x.params||{};
    if(m==='preflight')return {ok:true,result:{ok:true}};
    if(m==='bank')return {ok:true,result:{questions:[{key:'online:b:audio@v4',questionId:'audio',title:'Audio',revision:'v4',releaseHash:'r3',distributionHash:'d3'}]}};
    if(m==='online_cached'||m==='online_inspect')return {ok:true,result:{indexId:'a'.repeat(64),pinned:true,questions:[{key:'audio@v4',title:'Audio',revision:'v4',questionId:'audio',releaseHash:'r3',distributionHash:'d3',installedKey:'online:b:audio@v4'}]}};
    if(m==='runs')return {ok:true,result:localRuns.map(r=>({...r}))};
    if(m==='drafts')return {ok:true,result:[]};
    if(m==='reconcile_result'){
     const row=localRuns.find(r=>r.runId===p.runId);
     if(row&&p.receipt?.usage?.costUSD!=null){
      row.costUSD=p.receipt.usage.costUSD;
      row.costBasis=p.receipt.usage.approximate?'host-session-estimate':'host-session-total';
     }
     return {ok:true,result:{...row}};
    }
    throw Error('Unexpected node method '+m);
   },
  },
  tasks:{
   capabilities:async()=>({operations:['create','send','getRun','getTeam'],teamArchivedWorkers:true}),
   getTeam:async args=>{
    getTeamCalls.push(args);
    if(args.taskId==='coord-recent'){
     return {
      ok:true,
      workers:args.includeArchived===true
       ? [{label:workerLabel(recentRun),worker_id:'w-recent',session_id:'s-recent',model:'gpt-6.3-astra',agent_kind:'codex',effort:'high',providerId:'openai',status:'done',archived:true,acceptedAt:1000,startedAt:2000,completedAt:122000,timingBasis:'host-message-window',usage:{tokens:437508,costUSD:0.68176,costBasis:'reference',approximate:true}}]
       : [],
     };
    }
    const idx=Number(String(args.taskId).replace('coord-old-',''));
    if(Number.isInteger(idx)&&idx===0){
     return {
      ok:true,
      workers:args.includeArchived===true
       ? [{label:workerLabel(ancientRuns[0].runId),worker_id:'w-old-0',session_id:'s-old-0',model:'gpt-6.2-sol',agent_kind:'codex',effort:'high',providerId:'openai',status:'done',archived:true,acceptedAt:1000,startedAt:2000,completedAt:102000,timingBasis:'host-message-window',usage:{tokens:100000,costUSD:0.35,costBasis:'reference',approximate:true}}]
       : [],
     };
    }
    return {ok:true,workers:[]};
   },
  },
  onHostMessage:()=>{},
  send:async()=>{},
 };
 class FakeBroadcastChannel{
  set onmessage(fn){bcOnMessage=fn;}
  postMessage(msg){if(msg?.type==='response')responses.set(msg.id,msg);}
 }
 vm.runInNewContext(mainCode,{cindy,fetch:fetchMock,BroadcastChannel:FakeBroadcastChannel,URL,crypto,console,Date,JSON,Math,Object,Array,Map,Set,Promise,Error,Number,String,Boolean,RegExp,setTimeout,clearTimeout});
 await new Promise(r=>setImmediate(r));
 const rpc=async(action,args={})=>{
  const id='req-'+(++seq);
  await bcOnMessage({data:{type:'request',id,action,args}});
  const res=responses.get(id);
  assert.ok(res?.ok,`rpc ${action} failed: ${res?.message}`);
  return res.result;
 };

 // Background status sync (force:false) caps at 48 coordinators but prioritizes newest runs first, passing includeArchived:true.
 await rpc('status',{});
 assert.equal(getTeamCalls.length,48);
 assert.ok(getTeamCalls.every(args=>args.includeArchived===true),'must pass includeArchived:true when host advertises teamArchivedWorkers');
 assert.equal(getTeamCalls[0].taskId,'coord-recent','newest batch coordinator must be queried first');
 assert.equal(localRuns.find(r=>r.runId===recentRun).costUSD,0.68176);
 assert.equal(localRuns.find(r=>r.runId===recentRegrade).costUSD,0.68176,'regraded child inherits newly backfilled archived ancestor cost');
 assert.equal(localRuns.find(r=>r.runId===ancientRuns[0].runId).costUSD,null,'ancient batch beyond auto cap waits for manual/subsequent sync');

 // Second auto poll queries the remaining unqueried ancient coordinators (not falsely marked attempted).
 getTeamCalls.length=0;
 await rpc('status',{});
 assert.ok(getTeamCalls.some(args=>args.taskId==='coord-old-0'));
 assert.equal(localRuns.find(r=>r.runId===ancientRuns[0].runId).costUSD,0.35);

 // Manual refresh_costs raises coordinator cap to 128 and reports supportsArchivedWorkers:true.
 getTeamCalls.length=0;
 const ref=await rpc('refresh_costs',{});
 assert.equal(ref.supportsArchivedWorkers,true);
 assert.equal(getTeamCalls.length,54);
});

test('refreshMissingCosts rotates through coordinators across polls so a 49th coordinator is eventually queried',async()=>{
 const mainCode=await fs.readFile(path.join(__dirname,'../main.js'),'utf8');
 const runId='77771111-1111-4111-8111-111111111111';
 const taskIds=Array.from({length:49},(_,i)=>`coord-${i}`);
 const localRuns=[{runId,batchId:'batch-wide',questionId:'audio',title:'Audio',revision:'v2',releaseHash:'r1',distributionHash:'d1',model:'gpt-6.2-sol',harness:'codex',effort:'high',provider:'openai',status:'graded',score:0.8,scoreExact:'4/5',durationSeconds:100,totalTokens:100000,costUSD:null,gradedAt:'2026-12-10T01:00:00Z'}];
 const cfg={root:'/selected',batchCoordinators:{'batch-wide':{taskIds,updatedAt:1}}};
 const getTeamCalls=[],responses=new Map();
 let bcOnMessage,seq=0;
 const fetchMock=async url=>{
  if(url==='agent-models')return {ok:true,status:200,json:async()=>({ok:true,models:[]})};
  if(url==='bank/catalog.json')return {ok:true,json:async()=>[{key:'audio@v2',title:'Audio',revision:'v2'}]};
  if(url==='bank/official.json')return {ok:true,json:async()=>[]};
  return {ok:false,status:404,json:async()=>({})};
 };
 const cindy={
  request:async()=>({context:{locale:'zh-CN'}}),
  library:async x=>x.op==='write'?{ok:true}:{ok:true,content:JSON.stringify(cfg)},
  node:{
   request:async x=>{
    const m=x.method,p=x.params||{};
    if(m==='preflight')return {ok:true,result:{ok:true}};
    if(m==='bank')return {ok:true,result:{questions:[{key:'online:b:audio@v2',questionId:'audio',title:'Audio',revision:'v2',releaseHash:'r1',distributionHash:'d1'}]}};
    if(m==='online_cached'||m==='online_inspect')return {ok:true,result:{indexId:'a'.repeat(64),pinned:true,questions:[{key:'audio@v2',title:'Audio',revision:'v2',questionId:'audio',releaseHash:'r1',distributionHash:'d1',installedKey:'online:b:audio@v2'}]}};
    if(m==='runs')return {ok:true,result:localRuns.map(r=>({...r}))};
    if(m==='drafts')return {ok:true,result:[]};
    if(m==='reconcile_result'){
     const row=localRuns.find(r=>r.runId===p.runId);
     if(row&&p.receipt?.usage?.costUSD!=null){row.costUSD=p.receipt.usage.costUSD;row.costBasis='host-session-total';}
     return {ok:true,result:{...row}};
    }
    throw Error('Unexpected node method '+m);
   },
  },
  tasks:{
   capabilities:async()=>({operations:['create','send','getRun','getTeam'],teamArchivedWorkers:true}),
   getTeam:async args=>{
    getTeamCalls.push(args.taskId);
    if(args.taskId==='coord-48'){
     return {ok:true,workers:[{label:workerLabel(runId),worker_id:'w-48',session_id:'s-48',model:'gpt-6.2-sol',agent_kind:'codex',effort:'high',providerId:'openai',status:'done',archived:true,acceptedAt:1000,startedAt:2000,completedAt:102000,timingBasis:'host-message-window',usage:{tokens:100000,costUSD:0.5,costBasis:'reference',approximate:true}}]};
    }
    return {ok:true,workers:[]};
   },
  },
  onHostMessage:()=>{},
  send:async()=>{},
 };
 class FakeBroadcastChannel{
  set onmessage(fn){bcOnMessage=fn;}
  postMessage(msg){if(msg?.type==='response')responses.set(msg.id,msg);}
 }
 vm.runInNewContext(mainCode,{cindy,fetch:fetchMock,BroadcastChannel:FakeBroadcastChannel,URL,crypto,console,Date,JSON,Math,Object,Array,Map,Set,Promise,Error,Number,String,Boolean,RegExp,setTimeout,clearTimeout});
 await new Promise(r=>setImmediate(r));
 const rpc=async(action,args={})=>{
  const id='req-'+(++seq);
  await bcOnMessage({data:{type:'request',id,action,args}});
  const res=responses.get(id);
  assert.ok(res?.ok,`rpc ${action} failed: ${res?.message}`);
  return res.result;
 };

 await rpc('status',{});
 assert.equal(getTeamCalls.length,48);
 assert.ok(!getTeamCalls.includes('coord-48'),'first poll cannot reach the 49th coordinator');
 assert.equal(localRuns[0].costUSD,null);

 getTeamCalls.length=0;
 await rpc('status',{});
 assert.equal(getTeamCalls[0],'coord-48','second poll starts with the coordinator skipped last time');
 assert.equal(localRuns[0].costUSD,0.5,'cost recovered once the remaining coordinator is queried');
});
