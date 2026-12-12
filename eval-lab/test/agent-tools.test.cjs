'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const vm=require('node:vm');
const crypto=require('node:crypto');

const {dispatch,files}=require('../node/engine.cjs');
const {summarizeStandings,computeMissingCoverage,exportPosterSvg}=require('../lib/standings-summary.cjs');
const EvalShareCard=require('../share-card.js');
const {translate}=require('../i18n.js');

const plain=x=>JSON.parse(JSON.stringify(x));

async function makeQuestionBank(root,{withControls=true,id='sample-q',revision='v1'}={}){
 const bank=path.join(root,'bank');
 const qDir=path.join(bank,'q');
 await fs.mkdir(path.join(qDir,'candidate'),{recursive:true});
 await fs.mkdir(path.join(qDir,'author'),{recursive:true});
 await fs.writeFile(path.join(qDir,'candidate/TASK.md'),'# Sample Task\nFix result.txt to say ok.\n');
 await fs.writeFile(path.join(qDir,'candidate/result.txt'),'broken\n');
 const spec={
  id,revision,title:'Sample Question <v1>',scoringVersion:'v1',
  environment:'portable Python 3',changeNote:'Initial version',
  groups:[{id:'core',weight:'1',mode:'ratio',items:['check_a','check_b']}],
 };
 await fs.writeFile(path.join(qDir,'question.json'),JSON.stringify(spec,null,2));
 await fs.writeFile(path.join(qDir,'author/editable.json'),JSON.stringify(['result.txt']));
 await fs.writeFile(
  path.join(qDir,'author/grade.py'),
  "import json,pathlib,sys\np=pathlib.Path(sys.argv[1])\ntxt=(p/'result.txt').read_text().strip()\npathlib.Path(sys.argv[2]).write_text(json.dumps({'status':'graded','items':{'check_a':txt in ('ok','partial'),'check_b':txt=='ok'}}))\n",
 );
 if(withControls){
  await fs.mkdir(path.join(qDir,'reference'),{recursive:true});
  await fs.writeFile(path.join(qDir,'reference/TASK.md'),'# Sample Task\nFix result.txt to say ok.\n');
  await fs.writeFile(path.join(qDir,'reference/result.txt'),'ok\n');
  await fs.mkdir(path.join(qDir,'controls/incomplete'),{recursive:true});
  await fs.writeFile(path.join(qDir,'controls/incomplete/TASK.md'),'# Sample Task\nFix result.txt to say ok.\n');
  await fs.writeFile(path.join(qDir,'controls/incomplete/result.txt'),'partial\n');
 }
 const manifest={format:'eval-lab-bank-v1',questions:[{key:`${id}@${revision}`,title:spec.title,revision,environment:spec.environment,path:'q',sourceManifestSha256:'a'.repeat(64),files:await files(qDir)}]};
 await fs.writeFile(path.join(bank,'distribution.json'),JSON.stringify(manifest,null,2));
 return {bank,qDir,spec,key:`imported:b1:${id}@${revision}`,importedBanks:[{id:'b1',name:'Local Bank',path:bank}]};
}

test('Node inspect_question separates public and author views, and forkFromQuestion creates immutable new revisions',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'eval-agent-node-')));
 try{
  const fixture=await makeQuestionBank(root,{withControls:true});

  // Public inspection hides author/reference/controls details.
  const pub=await dispatch('inspect_question',{root,importedBanks:fixture.importedBanks,question:fixture.key,includeAuthor:false});
  assert.equal(pub.kind,'question');
  assert.equal(pub.questionId,'sample-q');
  assert.match(pub.taskMd.text,/Fix result\.txt/);
  assert.equal(pub.authorGradePy,undefined);
  assert.equal(pub.authorFiles,undefined);

  // Author inspection exposes grader, editable paths and control presence.
  const full=await dispatch('inspect_question',{root,importedBanks:fixture.importedBanks,question:fixture.key,includeAuthor:true});
  assert.match(full.authorGradePy.text,/check_b/);
  assert.deepEqual(full.editablePaths,['result.txt']);
  assert.equal(full.hasReference,true);
  assert.equal(full.hasIncompleteControl,true);

  // Fork into revision v2 -> calibrate -> freeze -> original v1 remains untouched.
  const forked=await dispatch('draft',{root,importedBanks:fixture.importedBanks,id:'sample-q',revision:'v2',forkFromQuestion:fixture.key,changeNote:'Tighten check_b'});
  assert.equal(forked.status,'draft');
  assert.equal(forked.forkedFrom,fixture.key);
  assert.equal(forked.spec.id,'sample-q');
  assert.equal(forked.spec.revision,'v2');
  assert.equal(forked.spec.changeNote,'Tighten check_b');
  assert.deepEqual(forked.initializedFromCandidate,[]);
  assert.deepEqual(forked.editablePaths,['result.txt']);

  // Calibrate returns enriched failedItems on candidate & incomplete controls without leaking execution.
  const cal=await dispatch('calibrate',{root,id:'sample-q',revision:'v2'});
  assert.equal(cal.ok,true);
  assert.equal(cal.results[0].score,0);
  assert.deepEqual(cal.results[0].failedItems,['check_a','check_b']);
  assert.equal(cal.results[1].score,1);
  assert.equal(cal.results[1].failedItems,undefined);
  assert.equal(cal.results[2].score,0.5);
  assert.deepEqual(cal.results[2].failedItems,['check_b']);
  assert.equal(cal.results[0].execution,undefined);

  // Inspect draft returns calibration history & directory.
  const draftView=await dispatch('inspect_question',{root,draftId:'sample-q',revision:'v2',includeAuthor:true});
  assert.equal(draftView.kind,'draft');
  assert.equal(draftView.frozen,false);
  assert.equal(draftView.calibrations.length,1);
  assert.equal(draftView.calibrations[0].checkId,cal.checkId);
  assert.equal(draftView.calibrations[0].ok,true);

  // Freeze publishes custom:sample-q@v2 and refuses re-forking onto the already-frozen v2 identity.
  const frozen=await dispatch('freeze',{root,checkId:cal.checkId});
  assert.equal(frozen.key,'custom:sample-q@v2');
  assert.equal(frozen.status,'frozen');
  await assert.rejects(
   dispatch('draft',{root,importedBanks:fixture.importedBanks,id:'sample-q',revision:'v2',forkFromQuestion:fixture.key}),
   /Frozen version already exists/,
  );

  // Forking a runtime-only package (missing reference & controls/incomplete) scaffolds them cleanly from candidate,
  // and repeating the exact same fork call is idempotent (no Draft prompt conflict on retry).
  const runtimeRoot=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'eval-agent-runtime-')));
  try{
   const runtimeFixture=await makeQuestionBank(runtimeRoot,{withControls:false,id:'runtime-q',revision:'v1'});
   const forkParams={root:runtimeRoot,importedBanks:runtimeFixture.importedBanks,id:'runtime-q',revision:'v2',forkFromQuestion:runtimeFixture.key,changeNote:'Add stricter test'};
   const scaffolded=await dispatch('draft',forkParams);
   assert.deepEqual(scaffolded.copiedEntries,['candidate','author']);
   assert.deepEqual(scaffolded.initializedFromCandidate,['reference','controls/incomplete']);
   const retried=await dispatch('draft',forkParams);
   assert.equal(retried.directory,scaffolded.directory);
   assert.equal(retried.prompt,scaffolded.prompt);
   assert.deepEqual(retried.copiedEntries,scaffolded.copiedEntries);
   assert.deepEqual(retried.initializedFromCandidate,['reference','controls/incomplete']);
   await assert.rejects(
    dispatch('draft',{...forkParams,changeNote:'Different goal'}),
    /Draft source conflict/,
   );
   // Before editing reference, calibration fails because reference still matches candidate (score 0).
   const failCal=await dispatch('calibrate',{root:runtimeRoot,id:'runtime-q',revision:'v2'});
   assert.equal(failCal.ok,false);
  }finally{await fs.rm(runtimeRoot,{recursive:true,force:true});}

  // Exporting poster_svg by explicit runIds works directly in Node engine without standings/bankId.
  const run1Dir=path.join(root,'eval-lab-data/runs/run-poster-1');
  const run2Dir=path.join(root,'eval-lab-data/runs/run-poster-2');
  await fs.mkdir(run1Dir,{recursive:true});
  await fs.mkdir(run2Dir,{recursive:true});
  const baseRun1={runId:'run-poster-1',batchId:'b-exp',questionId:'q1',title:'Task One',revision:'v1',releaseHash:'r1',distributionHash:'d1',model:'gpt-6.2-astra',harness:'codex',effort:'high',provider:'openai',status:'graded',score:0.9,scoreExact:'9/10',durationSeconds:80,totalTokens:90000,costUSD:0.7,gradedAt:'2026-12-10T01:00:00Z'};
  const baseRun2={runId:'run-poster-2',batchId:'b-exp',questionId:'q2',title:'Task Two',revision:'v1',releaseHash:'r2',distributionHash:'d2',model:'claude-opus-5-5',harness:'claude-code',effort:'high',provider:'anthropic',status:'graded',score:0.85,scoreExact:'17/20',durationSeconds:70,totalTokens:85000,costUSD:0.55,gradedAt:'2026-12-10T02:00:00Z'};
  await fs.writeFile(path.join(run1Dir,'run.json'),JSON.stringify(baseRun1));
  await fs.writeFile(path.join(run1Dir,'result.json'),JSON.stringify(baseRun1));
  await fs.writeFile(path.join(run2Dir,'run.json'),JSON.stringify(baseRun2));
  await fs.writeFile(path.join(run2Dir,'result.json'),JSON.stringify(baseRun2));
  const singlePoster=await dispatch('export',{root,runIds:['run-poster-1'],format:'poster_svg',locale:'en',theme:'light'});
  assert.equal(singlePoster.format,'poster_svg');
  assert.equal(singlePoster.summary.questionCount,1);
  assert.equal(singlePoster.summary.title,'Task One');
  assert.match(singlePoster.svg,/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  const multiPosterZh=await dispatch('export',{root,runIds:['run-poster-1','run-poster-2'],format:'poster_svg',locale:'zh-CN',theme:'dark'});
  assert.equal(multiPosterZh.format,'poster_svg');
  assert.equal(multiPosterZh.summary.questionCount,2);
  assert.equal(multiPosterZh.summary.title,'评测成绩');
  assert.match(multiPosterZh.svg,/CINDY \/\/ EVAL LAB/);
  const multiPosterEn=await dispatch('export',{root,runIds:['run-poster-1','run-poster-2'],format:'poster_svg',locale:'en',theme:'light'});
  assert.equal(multiPosterEn.summary.title,'Evaluation Standings');
 }finally{await fs.rm(root,{recursive:true,force:true});}
});

test('standings-summary and renderShareCardSVG compute Pareto picks, missing coverage, and XSS-safe Cindy posters',()=>{
 const qs=[
  {key:'q1@v1',questionId:'q1',title:'Task 1 <script>',revision:'v1',releaseHash:'r1',distributionHash:'d1'},
  {key:'q2@v1',questionId:'q2',title:'Task 2',revision:'v1',releaseHash:'r2',distributionHash:'d2'},
 ];
 const runs=[
  {runId:'r1',batchId:'b1',questionId:'q1',title:'Task 1 <script>',revision:'v1',releaseHash:'r1',distributionHash:'d1',model:'gpt-6.2-astra',harness:'codex',effort:'xhigh',provider:'openai-secret-acct',agentDeviceId:'share:alice',status:'graded',score:0.95,scoreExact:'19/20',durationSeconds:120,totalTokens:150000,costUSD:1.2,gradedAt:'2026-12-10T01:00:00Z'},
  {runId:'r2',batchId:'b1',questionId:'q2',title:'Task 2',revision:'v1',releaseHash:'r2',distributionHash:'d2',model:'gpt-6.2-astra',harness:'codex',effort:'xhigh',provider:'openai-secret-acct',agentDeviceId:'share:alice',status:'graded',score:0.90,scoreExact:'9/10',durationSeconds:180,totalTokens:200000,costUSD:1.6,gradedAt:'2026-12-10T02:00:00Z'},
  {runId:'r3',batchId:'b1',questionId:'q1',title:'Task 1 <script>',revision:'v1',releaseHash:'r1',distributionHash:'d1',model:'claude-sonnet-5-5',harness:'claude-code',effort:'medium',provider:'anthropic-prod',status:'graded',score:0.80,scoreExact:'4/5',durationSeconds:60,totalTokens:80000,costUSD:0.35,gradedAt:'2026-12-10T01:00:00Z'},
  {runId:'r4',batchId:'b1',questionId:'q2',title:'Task 2',revision:'v1',releaseHash:'r2',distributionHash:'d2',model:'claude-sonnet-5-5',harness:'claude-code',effort:'medium',provider:'anthropic-prod',status:'graded',score:0.75,scoreExact:'3/4',durationSeconds:80,totalTokens:90000,costUSD:0.45,gradedAt:'2026-12-10T02:00:00Z'},
  {runId:'r5',batchId:'b1',questionId:'q1',title:'Task 1 <script>',revision:'v1',releaseHash:'r1',distributionHash:'d1',model:'gemini-4-neon',harness:'acp',effort:'default',provider:'acp-plugin:agy',status:'graded',score:0.88,scoreExact:'22/25',durationSeconds:90,totalTokens:120000,costUSD:0.65,costBasis:'reference-estimate',gradedAt:'2026-12-10T01:00:00Z'},
  {runId:'r6',batchId:'b1',questionId:'q2',title:'Task 2',revision:'v1',releaseHash:'r2',distributionHash:'d2',model:'gemini-4-neon',harness:'acp',effort:'default',provider:'acp-plugin:agy',status:'graded',score:0.84,scoreExact:'21/25',durationSeconds:110,totalTokens:130000,costUSD:0.75,costBasis:'reference-estimate',gradedAt:'2026-12-10T02:00:00Z'},
 ];

 const summary=summarizeStandings(runs,qs,{title:'Cindy 实战题库',mode:'latest'});
 assert.equal(summary.completeConfigs,3);
 assert.equal(summary.standings[0].model,'gpt-6.2-astra');
 assert.equal(summary.standings[0].rank,1);
 assert.equal(summary.pareto.cost.available,true);
 assert.equal(summary.pareto.cost.picks.efficient.model,'claude-sonnet-5-5');
 assert.equal(summary.pareto.cost.picks.balanced.model,'gemini-4-neon');
 assert.equal(summary.pareto.cost.picks.top.model,'gpt-6.2-astra');

 const cov=computeMissingCoverage(runs,qs,[
  {model:'gpt-6.2-astra',harness:'codex',effort:'xhigh',provider:'openai-secret-acct',agentDeviceId:'share:alice'},
  {model:'new-model',harness:'codex',effort:'high',provider:'openai-secret-acct'},
 ]);
 assert.equal(cov.alreadyScoredPairs,2);
 assert.equal(cov.missingPairs,2);
 assert.deepEqual(cov.questions,['q1@v1','q2@v1']);
 assert.deepEqual(cov.configurationIndexes,[[1],[1]]);

 // Switching execution machine for the same model+harness+provider+effort still recognizes scored questions.
 const covCrossDevice=computeMissingCoverage(runs,qs,[
  {model:'gpt-6.2-astra',harness:'codex',effort:'xhigh',provider:'openai-secret-acct',agentDeviceId:'mac-studio'},
  {model:'gpt-6.2-astra',harness:'codex',effort:'xhigh',provider:'openai-secret-acct'},
 ]);
 assert.equal(covCrossDevice.alreadyScoredPairs,4);
 assert.equal(covCrossDevice.missingPairs,0);
 assert.deepEqual(covCrossDevice.questions,[]);

 for(const theme of ['light','dark']){
  for(const locale of ['zh-CN','en']){
   const poster=exportPosterSvg(runs,{title:'Bank <script>alert(1)</script>',questions:qs,mode:'latest',locale,theme});
   assert.equal(poster.format,'poster_svg');
   assert.equal(poster.width,1080);
   assert.ok(poster.height>700);
   assert.match(poster.name,/\.svg$/);
   assert.match(poster.svg,/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
   assert.match(poster.svg,/CINDY \/\/ EVAL LAB/);
   assert.match(poster.svg,/data:image\/jpeg;base64,/);
   assert.doesNotMatch(poster.svg,/<script>/i);
   assert.doesNotMatch(poster.svg,/openai-secret-acct|anthropic-prod|share:alice/);
   assert.match(poster.svg,/&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
   if(locale==='en'){
    const textOnly=poster.svg.replace(/<[^>]+>/g,' ');
    assert.doesNotMatch(textOnly,/[\u3400-\u9fff]/);
   }
  }
 }
});

test('Agent-first tool calls drive full eval, anti-cheat, fork/freeze, export and silent routineEvents via main.js',async()=>{
 const mainCode=await fs.readFile(path.join(__dirname,'../main.js'),'utf8');
 let cfg={root:'/selected'};
 let onHostMessage;
 const toolResults=[],routineCalls=[],libraryWrites=[],tasks=new Map();
 let seq=0,needsOnlineDownload=true,workerState=[];

 const catalogModels=[
  {id:'gpt-6.2-astra',name:'GPT-6.2 Astra',agent:'codex',providerId:'openai',providerName:'OpenAI',efforts:['medium','high','xhigh'],defaultEffort:'high',supportsFastMode:true,supportsUltrafastMode:true},
  {id:'claude-opus-5-5',name:'Claude Opus 5.5',agent:'claude-code',providerId:'anthropic',providerName:'Anthropic',efforts:['medium','high'],defaultEffort:'high'},
  {id:'hidden-model',name:'Hidden',agent:'codex',providerId:'openai',providerName:'OpenAI',efforts:['low'],defaultEffort:'low',visible:false},
 ];
 const remoteModels=[
  {id:'gemini-4-neon',name:'Gemini 4 Neon',agent:'acp',providerId:'acp-plugin:antigravity:agy',providerName:'Antigravity / agy',efforts:['default','high'],defaultEffort:'default'},
 ];
 const localRuns=[
  {runId:'run-old',batchId:'b0',questionId:'audio',title:'Audio',revision:'v2',releaseHash:'r1',distributionHash:'d1',model:'gpt-6.2-astra',harness:'codex',effort:'high',provider:'openai',permissionMode:'auto',status:'graded',score:0.9,scoreExact:'9/10',durationSeconds:100,totalTokens:100000,costUSD:0.8,gradedAt:'2026-12-10T01:00:00Z'},
 ];
 let draftsList=[];

 const cindy={
  request:async x=>x.kind==='app-context'?{context:{locale:'zh-CN'}}:{},
  downloads:{start:async()=>({ok:true,token:'tok'})},
  routines:{request:async x=>{routineCalls.push(x);if(x.action==='subscriptions')return {ok:true,subscriptions:[{events:['eval.batch.completed']}]};return {ok:true,accepted:1};}},
  library:async x=>{
   if(x.op==='write'){
    if(x.path==='settings.json')cfg=JSON.parse(x.content);
    else libraryWrites.push({path:x.path,bytes:x.content.length});
    return {ok:true};
   }
   return {ok:true,content:JSON.stringify(cfg)};
  },
  node:{
   request:async x=>{
    const m=x.method,p=x.params||{};
    if(m==='preflight')return {ok:true,result:{ok:true}};
    if(m==='bank')return {ok:true,result:{questions:needsOnlineDownload?[]:[{key:'online:fixture:audio@v2',questionId:'audio',title:'Audio',revision:'v2',releaseHash:'r1',distributionHash:'d1'}]}};
    if(m==='online_inspect'||m==='online_cached')return {ok:true,result:{indexId:'a'.repeat(64),pinned:true,questions:[{key:'audio@v2',title:'Audio',revision:'v2',questionId:'audio',releaseHash:'r1',distributionHash:'d1',installedKey:'online:fixture:audio@v2',bytes:4096,expandedBytes:16384}]}};
    if(m==='online_begin')return {ok:true,result:{operationId:'op-1'}};
    if(m==='online_plan')return {ok:true,result:{artifacts:[{url:'https://github.com/makecindy/eval-bank/releases/download/t/a.zip',sha256:'b'.repeat(64),bytes:4096}]}};
    if(m==='online_step'){
     if(needsOnlineDownload&&!x.downloadTokens)return {ok:true,result:{done:false,phase:'copy'}};
     needsOnlineDownload=false;
     return {ok:true,result:{done:true,result:{bank:'/bank/fixture',key:'audio@v2'}}};
    }
    if(m==='online_cancel')return {ok:true,result:{ok:true}};
    if(m==='runs')return {ok:true,result:localRuns};
    if(m==='drafts')return {ok:true,result:draftsList};
    if(m==='missing_coverage')return {ok:true,result:computeMissingCoverage(localRuns,p.questions,p.configurations,p.permissionMode)};
    if(m==='standings')return {ok:true,result:summarizeStandings(localRuns,p.questions,p)};
    if(m==='export'){
     if(p.format==='poster_svg'){
      const chosen=Array.isArray(p.runIds)&&p.runIds.length?localRuns.filter(r=>p.runIds.includes(r.runId)):localRuns;
      const standingsOpts=p.standings||{title:chosen.length===1?chosen[0].title:'评测成绩',mode:p.mode==='average'?'average':'latest',questions:chosen.map(r=>({key:`${r.questionId}@${r.revision}`,questionId:r.questionId,title:r.title,revision:r.revision,releaseHash:r.releaseHash,distributionHash:r.distributionHash}))};
      return {ok:true,result:exportPosterSvg(chosen,{...standingsOpts,locale:p.locale,theme:p.theme})};
     }
     return {ok:true,result:{format:'html',html:'<!doctype html><html>standings</html>',name:'evaluation.html'}};
    }
    if(m==='prepare')return {ok:true,result:{runId:p.runId,workspace:'/iso/1/eval-runs/'+p.runId,prompt:'Solve',authorizationScope:'Solve'}};
    if(m==='coordinator_plan')return {ok:true,result:{workspace:p.workspace,path:p.workspace+'/plan.json',prompt:'Coord'}};
    if(m==='coordinator_state')return {ok:true,result:{path:'/iso/1/state.json'}};
    if(m==='grade')return {ok:true,result:{status:'graded',score:0.95,scoreExact:'19/20',durationSeconds:95,totalTokens:110000,costUSD:0.9}};
    if(m==='reconcile_result')return {ok:true,result:{status:'graded',score:0.95,scoreExact:'19/20',durationSeconds:95,totalTokens:110000,costUSD:0.9}};
    if(m==='inspect_question')return {ok:true,result:{kind:'question',key:p.question,includeAuthor:p.includeAuthor,spec:{id:'audio',revision:'v2'}}};
    if(m==='draft')return {ok:true,result:{directory:'/drafts/'+p.id+'/'+p.revision,status:'draft',forkedFrom:p.forkFromQuestion||null}};
    if(m==='calibrate_begin')return {ok:true,result:{checkId:'snapshot-'+'c'.repeat(64)}};
    if(m==='calibrate_step')return {ok:true,result:{name:'step',status:'graded',score:1,scoreExact:'1'}};
    if(m==='calibrate_finish'){
     const checkId=p.checkId;
     draftsList=[{checkId,id:'audio',revision:'v3',passed:true}];
     return {ok:true,result:{checkId,ok:true,results:[{name:'candidate',status:'graded',score:0,scoreExact:'0'},{name:'reference',status:'graded',score:1,scoreExact:'1'},{name:'controls/incomplete',status:'graded',score:0.5,scoreExact:'1/2'}]}};
    }
    if(m==='freeze')return {ok:true,result:{key:'custom:audio@v3',status:'frozen'}};
    return {ok:true,result:{ok:true}};
   },
  },
  tasks:{
   capabilities:async()=>({operations:['create','send','getRun','open'],hiddenTasks:true,remoteRoutes:true,teamWorkerPermissions:true,fullAccessWriteRequest:true}),
   create:async x=>{const t={taskId:'task-'+(++seq),revision:1,title:x.title,hidden:!!x.hidden,resolvedConfig:x.route,workingDir:'/iso/'+seq,permissionMode:x.permissionMode||'auto'};tasks.set(t.taskId,t);return t;},
   get:async x=>tasks.get(x.taskId),
   setHidden:async x=>{const t=tasks.get(x.taskId);t.hidden=x.hidden;return {ok:true};},
   open:async x=>({ok:true,taskId:x.taskId}),
   startTeam:async()=>({ok:true,teamId:'team-1'}),
   setTeamPlan:async()=>({ok:true}),
   getTeam:async()=>({ok:true,leadWorking:false,waitingForUser:false,capacity:{hardLimit:4,remainingSlots:4},workers:workerState}),
   send:async x=>({runId:'run-'+(++seq),taskId:x.taskId,status:'completed'}),
   getRun:async x=>({runId:x.runId,status:'completed'}),
   listRuns:async()=>({items:[{status:'completed'}]}),
   releaseWorker:async()=>({ok:true}),
   readMessages:async()=>({items:[]}),
  },
  onHostMessage:fn=>{onHostMessage=fn;},
  send:async msg=>{if(msg.type==='tool-result')toolResults.push(msg);},
 };

 const fetchMock=async url=>{
  if(url==='agent-models')return {ok:true,status:200,json:async()=>({ok:true,supportsRemoteRoutes:true,models:catalogModels,locations:[{agentDeviceId:'share:team',name:'Team Shared'}]})};
  if(url.startsWith('agent-models?agent_device_id='))return {ok:true,status:200,json:async()=>({ok:true,models:remoteModels})};
  if(url==='bank/catalog.json')return {ok:true,json:async()=>[{key:'audio@v2',title:'Audio',revision:'v2'}]};
  if(url==='bank/official.json')return {ok:true,json:async()=>[]};
  return {ok:false,status:404,json:async()=>({})};
 };

 const timers=[];
 vm.runInNewContext(mainCode,{
  cindy,crypto,fetch:fetchMock,
  BroadcastChannel:class{postMessage(){}},
  setInterval:(fn,ms)=>{const id={fn,ms,cleared:false};timers.push(id);return id;},
  clearInterval:id=>{if(id)id.cleared=true;},
  Map,Set,Error,JSON,Date,Promise,Object,Array,Number,String,Boolean,Math,
 });
 await new Promise(r=>setImmediate(r));

 const callTool=async(tool,args={})=>{
  const callId='c-'+crypto.randomUUID();
  await onHostMessage({type:'tool-call',tool,args,callId});
  return toolResults.find(r=>r.callId===callId);
 };

 // Routine events initialized & listening reported on subscription.
 assert.ok(routineCalls.some(c=>c.action==='subscriptions'));
 assert.ok(routineCalls.some(c=>c.action==='status'&&c.status==='listening'));

 // 1. list_models discovers local + shared/remote ACP models and supports query/harness filtering.
 const mAll=await callTool('list_models');
 assert.equal(mAll.ok,true);
 assert.equal(mAll.result.returnedCount,3); // hidden excluded
 assert.equal(mAll.result.canUseRemoteRoutes,true);
 assert.deepEqual(plain(mAll.result.permissionModes),['auto','bypassPermissions']);
 const mAcp=await callTool('list_models',{harness:'acp'});
 assert.equal(mAcp.result.returnedCount,1);
 assert.equal(mAcp.result.models[0].agentDeviceId,'share:team');

 // 2. list_questions with configurations computes exact missing coverage.
 const qList=await callTool('list_questions',{configurations:[
  {model:'gpt-6.2-astra',harness:'codex',effort:'high',provider:'openai'},
  {model:'claude-opus-5-5',harness:'claude-code',effort:'high',provider:'anthropic'},
 ]});
 assert.equal(qList.ok,true);
 assert.equal(qList.result.banks[0].id,'default');
 assert.equal(qList.result.coverage.alreadyScoredPairs,1);
 assert.equal(qList.result.coverage.missingPairs,1);
 assert.deepEqual(plain(qList.result.coverage.questions),['audio@v2']);

 // 3. start_evaluation enforces missingOnly=already_complete when already scored.
 const already=await callTool('start_evaluation',{
  bankId:'default',missingOnly:true,
  configurations:[{model:'gpt-6.2-astra',harness:'codex',effort:'high',provider:'openai'}],
 });
 assert.equal(already.ok,true);
 assert.equal(already.result.status,'already_complete');

 // 4. start_evaluation enforces two-step download confirmation before launching!
 const previewRes=await callTool('start_evaluation',{
  bankId:'default',
  configurations:[{model:'claude-opus-5-5',harness:'claude-code',effort:'high',provider:'anthropic'}],
 });
 assert.equal(previewRes.ok,true);
 assert.equal(previewRes.result.status,'download_required');
 assert.equal(previewRes.result.needsDownload,true);
 assert.equal(previewRes.result.totalDownloadBytes,4096);
 assert.equal(tasks.size,0);

 // 5. Confirmed start_evaluation launches hidden coordinator batch cleanly.
 const started=await callTool('start_evaluation',{
  bankId:'default',
  configurations:[{model:'claude-opus-5-5',harness:'claude-code',effort:'high',provider:'anthropic'}],
  downloadConfirmed:true,
  expectedIndexId:previewRes.result.indexId,
 });
 assert.equal(started.ok,true);
 assert.equal(started.result.status,'started');
 assert.equal(started.result.job.coordinator.hidden,true);

 // 6. ANTI-CHEAT: while audio@v2 is running, inspect_question(includeAuthor:true) on both key and draftId, plus forkFromQuestion, are REFUSED!
 const blockedInspect=await callTool('inspect_question',{key:'audio@v2',includeAuthor:true});
 assert.equal(blockedInspect.ok,false);
 assert.match(blockedInspect.message,/禁止读取作者评分器/);
 const blockedDraftInspect=await callTool('inspect_question',{draftId:'audio',revision:'v2',includeAuthor:true});
 assert.equal(blockedDraftInspect.ok,false);
 assert.match(blockedDraftInspect.message,/禁止读取作者评分器/);
 const blockedFork=await callTool('create_question_draft',{id:'audio',revision:'v3',forkFromQuestion:'audio@v2'});
 assert.equal(blockedFork.ok,false);
 assert.match(blockedFork.message,/正在评测该题目/);
 // Public inspection (includeAuthor:false) still works cleanly.
 const pubInspect=await callTool('inspect_question',{key:'audio@v2',includeAuthor:false});
 assert.equal(pubInspect.ok,true);
 assert.equal(pubInspect.result.includeAuthor,false);

 // 7. control_evaluation toggles coordinator visibility and opens coordinator.
 const rev=await callTool('control_evaluation',{action:'reveal_coordinator'});
 assert.equal(rev.ok,true);assert.equal(rev.result.hidden,false);
 const hid=await callTool('control_evaluation',{action:'hide_coordinator'});
 assert.equal(hid.ok,true);assert.equal(hid.result.hidden,true);
 const op=await callTool('control_evaluation',{action:'open_coordinator'});
 assert.equal(op.ok,true);assert.equal(op.result.opened,true);

 // 8. update_evaluation_models adds a model mid-run, then removes it.
 const added=await callTool('update_evaluation_models',{
  action:'add',
  configurations:[{model:'gpt-6.2-astra',harness:'codex',effort:'high',provider:'openai'}],
 });
 assert.equal(added.ok,true);
 assert.equal(added.result.added,1);
 const removed=await callTool('update_evaluation_models',{
  action:'remove',
  configurations:[{model:'gpt-6.2-astra',harness:'codex',effort:'high',provider:'openai'}],
 });
 assert.equal(removed.ok,true);
 assert.equal(removed.result.removedConfigs,1);

 // 9. Complete the remaining worker -> get_evaluation_status grades, returns liveScoreboard & publishes eval.batch.completed!
 const activeItem=cfg.batch.items[0];
 const lbl='eval-'+activeItem.runId.replaceAll('-','').slice(0,27);
 workerState=[{label:lbl,worker_id:'w1',session_id:'s1',model:'claude-opus-5-5',agent_kind:'cc',effort:'high',providerId:'anthropic',fastMode:false,permissionMode:'auto',working_dir:activeItem.prepared.workspace,status:'done',completedAt:5000,startedAt:1000,acceptedAt:500,timingBasis:'host-message-window',usage:{tokens:110000,costUSD:0.9}}];
 const statusRes=await callTool('get_evaluation_status');
 assert.equal(statusRes.ok,true);
 assert.equal(statusRes.result.batch.status,'completed');
 assert.equal(statusRes.result.nextActionHint,'completed');
 assert.equal(statusRes.result.liveScoreboard[0].graded,1);
 assert.equal(statusRes.result.liveScoreboard[0].scoreTotal,0.95);
 assert.ok(routineCalls.some(c=>c.action==='publish'&&c.event.type==='eval.batch.completed'&&c.event.data.batchId===cfg.batch.id));

 // 10. Now that the batch is complete, forkFromQuestion -> calibrate_question -> freeze_question succeeds end-to-end!
 const bothErr=await callTool('create_question_draft',{id:'audio',revision:'v3',forkFromQuestion:'audio@v2',records:[{sessionId:'s',text:'t'}]});
 assert.equal(bothErr.ok,false);
 const draftRes=await callTool('create_question_draft',{id:'audio',revision:'v3',name:'音频优化 v3',forkFromQuestion:'audio@v2',changeNote:'Tighten target'});
 assert.equal(draftRes.ok,true);
 assert.equal(draftRes.result.forkedFrom,'online:fixture:audio@v2');
 assert.equal(cfg.draftNames.audio,'音频优化 v3');
 const calRes=await callTool('calibrate_question',{id:'audio',revision:'v3'});
 assert.equal(calRes.ok,true);
 assert.equal(calRes.result.ok,true);
 assert.ok(routineCalls.some(c=>c.action==='publish'&&c.event.type==='eval.calibration.completed'&&c.event.data.passed===true));
 const frzRes=await callTool('freeze_question',{checkId:calRes.result.checkId,name:'音频优化 v3（最终版）'});
 assert.equal(frzRes.ok,true);
 assert.equal(frzRes.result.key,'custom:audio@v3');
 assert.equal(cfg.draftNames.audio,'音频优化 v3（最终版）');

 // 11. get_standings, filtered list_runs, and export_report (poster_svg + saveToLibrary) all work via tool calls!
 const stRes=await callTool('get_standings',{bankId:'default',mode:'latest'});
 assert.equal(stRes.ok,true);
 assert.equal(stRes.result.bankId,'default');
 assert.equal(stRes.result.standings[0].model,'gpt-6.2-astra');

 const runsFiltered=await callTool('list_runs',{model:'astra',limit:5});
 assert.equal(runsFiltered.ok,true);
 assert.equal(runsFiltered.result.length,1);

 const posterRes=await callTool('export_report',{bankId:'default',mode:'latest',format:'poster_svg',theme:'dark',saveToLibrary:true});
 assert.equal(posterRes.ok,true);
 assert.equal(posterRes.result.format,'poster_svg');
 assert.match(posterRes.result.svg,/^<svg /);
 assert.match(posterRes.result.libraryPath,/^exports\/\d+-share\.svg$/);
 assert.equal(libraryWrites.length,1);

 // export_report(format:'poster_svg') also works with explicit runIds (no bankId/questionKey), and rejects empty scope.
 const runPosterRes=await callTool('export_report',{runIds:['run-old'],format:'poster_svg',theme:'light'});
 assert.equal(runPosterRes.ok,true);
 assert.equal(runPosterRes.result.format,'poster_svg');
 assert.equal(runPosterRes.result.summary.questionCount,1);
 assert.match(runPosterRes.result.svg,/^<svg /);
 const emptyExportRes=await callTool('export_report',{format:'poster_svg'});
 assert.equal(emptyExportRes.ok,false);

 // Stop routine timer cleanly before test exits.
 await onHostMessage({type:'routine-subscriptions',subscriptions:[]});
 assert.ok(timers.every(t=>t.cleared));
});

test('Routine events emit reliably on single-wave permission, confirmation, approval-blocked, stalled, and stop paths',async()=>{
 const mainCode=await fs.readFile(path.join(__dirname,'../main.js'),'utf8');
 let cfg={root:'/selected'};
 let onHostMessage;
 const toolResults=[],routineCalls=[],tasks=new Map();
 let seq=0,waitingForUser=false,messages=[];

 const cindy={
  request:async()=>({context:{locale:'zh-CN'}}),
  routines:{request:async x=>{routineCalls.push(x);if(x.action==='subscriptions')return {ok:true,subscriptions:[{events:['eval.batch.completed','eval.batch.blocked']}]};return {ok:true,accepted:1};}},
  library:async x=>{
   if(x.op==='write'){if(x.path==='settings.json')cfg=JSON.parse(x.content);return {ok:true};}
   return {ok:true,content:JSON.stringify(cfg)};
  },
  node:{
   request:async x=>{
    const m=x.method,p=x.params||{};
    if(m==='preflight')return {ok:true,result:{ok:true}};
    if(m==='bank')return {ok:true,result:{questions:[{key:'online:fixture:audio@v2',questionId:'audio',title:'Audio',revision:'v2',releaseHash:'r1',distributionHash:'d1'}]}};
    if(m==='online_inspect'||m==='online_cached')return {ok:true,result:{indexId:'a'.repeat(64),pinned:true,questions:[{key:'audio@v2',title:'Audio',revision:'v2',questionId:'audio',releaseHash:'r1',distributionHash:'d1',installedKey:'online:fixture:audio@v2'}]}};
    if(m==='online_begin')return {ok:true,result:{operationId:'op-1'}};
    if(m==='online_step')return {ok:true,result:{done:true,result:{bank:'/bank/fixture',key:'audio@v2'}}};
    if(m==='online_cancel')return {ok:true,result:{ok:true}};
    if(m==='prepare')return {ok:true,result:{runId:p.runId,workspace:'/iso/1/eval-runs/'+p.runId,prompt:'Solve',authorizationScope:'Solve'}};
    if(m==='coordinator_plan')return {ok:true,result:{workspace:p.workspace,path:p.workspace+'/plan.json',prompt:'Coord'}};
    if(m==='coordinator_state')return {ok:true,result:{path:'/iso/1/state.json'}};
    return {ok:true,result:{ok:true}};
   },
  },
  tasks:{
   capabilities:async()=>({operations:['create','send','getRun','open'],hiddenTasks:true,teamWorkerPermissions:true,fullAccessWriteRequest:true}),
   create:async x=>{const t={taskId:'task-'+(++seq),revision:1,title:x.title,hidden:!!x.hidden,resolvedConfig:x.route,workingDir:'/iso/'+seq,permissionMode:'plan'};tasks.set(t.taskId,t);return t;},
   get:async x=>tasks.get(x.taskId),
   setHidden:async x=>{const t=tasks.get(x.taskId);t.hidden=x.hidden;return {ok:true};},
   requestWriteAccess:async x=>{const t=tasks.get(x.taskId);t.permissionMode=x.mode;return {granted:true,task:t};},
   startTeam:async()=>({ok:true,teamId:'team-1'}),
   setTeamPlan:async()=>({ok:true}),
   getTeam:async()=>({ok:true,leadWorking:false,waitingForUser,capacity:{hardLimit:4,remainingSlots:4},workers:[]}),
   send:async x=>({runId:'run-'+(++seq),taskId:x.taskId,status:'completed'}),
   getRun:async x=>({runId:x.runId,status:'completed'}),
   listRuns:async()=>({items:[{status:'completed'}]}),
   readMessages:async()=>({items:messages}),
  },
  onHostMessage:fn=>{onHostMessage=fn;},
  send:async msg=>{if(msg.type==='tool-result')toolResults.push(msg);},
 };

 const fetchMock=async url=>{
  if(url==='agent-models')return {ok:true,status:200,json:async()=>({ok:true,models:[{id:'gpt-6.2-astra',name:'GPT-6.2 Astra',agent:'codex',providerId:'openai',providerName:'OpenAI',efforts:['high'],defaultEffort:'high'}]})};
  if(url==='bank/catalog.json')return {ok:true,json:async()=>[{key:'audio@v2',title:'Audio',revision:'v2'}]};
  if(url==='bank/official.json')return {ok:true,json:async()=>[]};
  return {ok:false,status:404,json:async()=>({})};
 };

 const timers=[];
 vm.runInNewContext(mainCode,{
  cindy,crypto,fetch:fetchMock,
  BroadcastChannel:class{postMessage(){}},
  setInterval:(fn,ms)=>{const id={fn,ms,cleared:false};timers.push(id);return id;},
  clearInterval:id=>{if(id)id.cleared=true;},
  Map,Set,Error,JSON,Date,Promise,Object,Array,Number,String,Boolean,Math,
 });
 await new Promise(r=>setImmediate(r));

 const callTool=async(tool,args={})=>{
  const callId='c-'+crypto.randomUUID();
  await onHostMessage({type:'tool-call',tool,args,callId});
  return toolResults.find(r=>r.callId===callId);
 };
 const publishedEvents=()=>routineCalls.filter(c=>c.action==='publish').map(c=>c.event);

 // 1. Single-wave permission early return emits eval.batch.blocked (phase: permission).
 const started=await callTool('start_evaluation',{
  bankId:'default',downloadConfirmed:true,
  configurations:[{model:'gpt-6.2-astra',harness:'codex',effort:'high',provider:'openai'}],
 });
 assert.equal(started.ok,true);
 assert.equal(started.result.job.phase,'permission');
 const batchId=started.result.batchId;
 assert.ok(publishedEvents().some(e=>e.type==='eval.batch.blocked'&&e.data.batchId===batchId&&e.data.phase==='permission'));

 // 2. Single-wave awaiting_confirmation early return emits eval.batch.blocked (phase: awaiting_confirmation).
 waitingForUser=true;
 const granted=await callTool('control_evaluation',{action:'allow_write'});
 assert.equal(granted.ok,true);
 assert.equal(granted.result.phase,'awaiting_confirmation');
 assert.ok(publishedEvents().some(e=>e.type==='eval.batch.blocked'&&e.data.batchId===batchId&&e.data.phase==='awaiting_confirmation'));

 // 3. Single-wave approval-rejected early return emits eval.batch.blocked (phase: blocked).
 waitingForUser=false;
 messages=[{role:'tool_result',createdAt:Date.now()+1000,content:'<tool_use_error>user rejected MCP tool call</tool_use_error>'}];
 const blocked=await callTool('get_evaluation_status');
 assert.equal(blocked.ok,true);
 assert.equal(blocked.result.batch.phase,'blocked');
 assert.ok(publishedEvents().some(e=>e.type==='eval.batch.blocked'&&e.data.batchId===batchId&&e.data.phase==='blocked'));

 // 4. Stopping the batch emits eval.batch.completed (status: cancelled) once stopBatch finishes.
 const stopped=await callTool('control_evaluation',{action:'stop'});
 assert.equal(stopped.ok,true);
 const settledStop=await callTool('get_evaluation_status');
 assert.equal(settledStop.ok,true);
 assert.equal(settledStop.result.batch.status,'cancelled');
 assert.ok(publishedEvents().some(e=>e.type==='eval.batch.completed'&&e.data.batchId===batchId&&e.data.status==='cancelled'));

 // 5. Single-wave stalled dispatch (checks >= 3) emits eval.batch.blocked (phase: blocked).
 messages=[];
 const started2=await callTool('start_evaluation',{
  bankId:'default',downloadConfirmed:true,
  configurations:[{model:'gpt-6.2-astra',harness:'codex',effort:'high',provider:'openai'}],
 });
 const batchId2=started2.result.batchId;
 await callTool('control_evaluation',{action:'allow_write'});
 cfg.batch.checks=3;
 cfg.batch.lastCheckAt=0;
 const stalled=await callTool('get_evaluation_status');
 assert.equal(stalled.ok,true);
 assert.equal(stalled.result.batch.phase,'blocked');
 assert.ok(publishedEvents().some(e=>e.type==='eval.batch.blocked'&&e.data.batchId===batchId2&&e.data.phase==='blocked'));

 await onHostMessage({type:'routine-subscriptions',subscriptions:[]});
 assert.ok(timers.every(t=>t.cleared));
});

test('Download confirmation binds caller-confirmed index hashes across inspect_question, create_question_draft and start_evaluation',async()=>{
 const mainCode=await fs.readFile(path.join(__dirname,'../main.js'),'utf8');
 const {DEFAULT_INDEX_URL:URL_DEFAULT}=require('../node/online.cjs');
 const URL_OFFICIAL='https://github.com/makecindy/eval-bank/releases/download/eval-bank-extra/index.json';
 const HASH_A='1'.repeat(64);
 const HASH_B='2'.repeat(64);
 const HASH_C='3'.repeat(64);
 const HASH_O1='4'.repeat(64);
 const HASH_O2='5'.repeat(64);

 let cfg={root:'/selected'};
 let onHostMessage;
 const toolResults=[],tasks=new Map(),inspectLog=[];
 let seq=0,downloadsStarted=0;
 const installed=new Set();
 const liveHashes={[URL_DEFAULT]:HASH_A,[URL_OFFICIAL]:HASH_O1};
 let flipDefaultAfterPreview=null;

 const cindy={
  request:async()=>({context:{locale:'zh-CN'}}),
  downloads:{start:async()=>{downloadsStarted++;return {ok:true,token:'tok-'+downloadsStarted};}},
  library:async x=>{
   if(x.op==='write'){if(x.path==='settings.json')cfg=JSON.parse(x.content);return {ok:true};}
   return {ok:true,content:JSON.stringify(cfg)};
  },
  node:{
   request:async x=>{
    const m=x.method,p=x.params||{};
    if(m==='preflight')return {ok:true,result:{ok:true}};
    if(m==='bank'){
     const qs=[];
     if(installed.has('audio@v2'))qs.push({key:'online:bank1:audio@v2',questionId:'audio',title:'Audio',revision:'v2',releaseHash:'r1',distributionHash:'d1'});
     if(installed.has('extra@v1'))qs.push({key:'online:bank2:extra@v1',questionId:'extra',title:'Extra',revision:'v1',releaseHash:'r2',distributionHash:'d2'});
     return {ok:true,result:{questions:qs}};
    }
    if(m==='online_cached')return {ok:true,result:{questions:[]}};
    if(m==='online_inspect'){
     const url=p.url;
     let currentHash=liveHashes[url];
     inspectLog.push({url,expectedSha256:p.expectedSha256??null,observedHash:currentHash});
     if(p.expectedSha256&&p.expectedSha256!==currentHash){
      return {ok:false,message:'题库索引哈希校验失败，可能已被修改，已拒绝使用。'};
     }
     // Optional hook to simulate a TOCTOU mutation right after preview_download inspects.
     if(!p.expectedSha256&&url===URL_DEFAULT&&flipDefaultAfterPreview){
      liveHashes[URL_DEFAULT]=flipDefaultAfterPreview;
      flipDefaultAfterPreview=null;
     }
     if(url===URL_DEFAULT){
      return {ok:true,result:{indexId:currentHash,pinned:false,questions:[{key:'audio@v2',title:'Audio',revision:'v2',questionId:'audio',releaseHash:'r1',distributionHash:'d1',installedKey:'online:bank1:audio@v2',bytes:4096,expandedBytes:16384}]}};
     }
     return {ok:true,result:{indexId:currentHash,pinned:false,questions:[{key:'extra@v1',title:'Extra',revision:'v1',questionId:'extra',releaseHash:'r2',distributionHash:'d2',installedKey:'online:bank2:extra@v1',bytes:2048,expandedBytes:8192}]}};
    }
    if(m==='online_begin')return {ok:true,result:{operationId:'op-'+(++seq)}};
    if(m==='online_plan')return {ok:true,result:{artifacts:[{url:'https://github.com/makecindy/eval-bank/releases/download/t/a.zip',sha256:'b'.repeat(64),bytes:4096}]}};
    if(m==='online_step'){
     const q=p.question;
     if(!x.downloadTokens){
      if(installed.has(q))return {ok:true,result:{done:true,result:{bank:q==='extra@v1'?'/bank/bank2':'/bank/bank1',key:q}}};
      return {ok:true,result:{done:false,phase:'copy'}};
     }
     installed.add(q);
     return {ok:true,result:{done:true,result:{bank:q==='extra@v1'?'/bank/bank2':'/bank/bank1',key:q}}};
    }
    if(m==='online_cancel')return {ok:true,result:{ok:true}};
    if(m==='inspect_question')return {ok:true,result:{kind:'question',key:p.question,spec:{id:'audio',revision:'v2'}}};
    if(m==='draft')return {ok:true,result:{directory:'/drafts/'+p.id+'/'+p.revision,status:'draft',forkedFrom:p.forkFromQuestion}};
    if(m==='prepare')return {ok:true,result:{runId:p.runId,workspace:'/iso/1/eval-runs/'+p.runId,prompt:'Solve',authorizationScope:'Solve'}};
    if(m==='coordinator_plan')return {ok:true,result:{workspace:p.workspace,path:p.workspace+'/plan.json',prompt:'Coord'}};
    if(m==='coordinator_state')return {ok:true,result:{path:'/iso/1/state.json'}};
    return {ok:true,result:{ok:true}};
   },
  },
  tasks:{
   capabilities:async()=>({operations:['create','send','getRun','open'],hiddenTasks:true,teamWorkerPermissions:true,fullAccessWriteRequest:true}),
   create:async x=>{const t={taskId:'task-'+(++seq),revision:1,title:x.title,hidden:!!x.hidden,resolvedConfig:x.route,workingDir:'/iso/'+seq,permissionMode:'auto'};tasks.set(t.taskId,t);return t;},
   get:async x=>tasks.get(x.taskId),
   startTeam:async()=>({ok:true,teamId:'team-1'}),
   setTeamPlan:async()=>({ok:true}),
   getTeam:async()=>({ok:true,leadWorking:false,waitingForUser:false,capacity:{hardLimit:4,remainingSlots:4},workers:[]}),
   send:async x=>({runId:'run-'+(++seq),taskId:x.taskId,status:'completed'}),
   getRun:async x=>({runId:x.runId,status:'completed'}),
   listRuns:async()=>({items:[{status:'completed'}]}),
   readMessages:async()=>({items:[]}),
  },
  onHostMessage:fn=>{onHostMessage=fn;},
  send:async msg=>{if(msg.type==='tool-result')toolResults.push(msg);},
 };

 const fetchMock=async url=>{
  if(url==='agent-models')return {ok:true,status:200,json:async()=>({ok:true,models:[{id:'gpt-6.2-astra',name:'GPT-6.2 Astra',agent:'codex',providerId:'openai',providerName:'OpenAI',efforts:['high'],defaultEffort:'high'}]})};
  if(url==='bank/catalog.json')return {ok:true,json:async()=>[{key:'audio@v2',title:'Audio',revision:'v2'}]};
  if(url==='bank/official.json')return {ok:true,json:async()=>[{id:'extra',name:'Extra Official',indexUrl:URL_OFFICIAL,questions:[{key:'extra@v1',title:'Extra',revision:'v1'}]}]};
  return {ok:false,status:404,json:async()=>({})};
 };

 vm.runInNewContext(mainCode,{
  cindy,crypto,fetch:fetchMock,
  BroadcastChannel:class{postMessage(){}},
  setInterval:()=>({cleared:false}),
  clearInterval:()=>{},
  Map,Set,Error,JSON,Date,Promise,Object,Array,Number,String,Boolean,Math,
 });
 await new Promise(r=>setImmediate(r));

 const callTool=async(tool,args={})=>{
  const callId='c-'+crypto.randomUUID();
  await onHostMessage({type:'tool-call',tool,args,callId});
  return toolResults.find(r=>r.callId===callId);
 };
 const oneCfg=[{model:'gpt-6.2-astra',harness:'codex',effort:'high',provider:'openai'}];

 // A. inspect_question: bare downloadConfirmed:true without expectedIndexId returns download_required; stale hash A after mutation to B returns new preview B; TOCTOU B->C rejects with INDEX_PIN_MISMATCH!
 const i1=await callTool('inspect_question',{key:'audio@v2'});
 assert.equal(i1.ok,true);
 assert.equal(i1.result.status,'download_required');
 assert.equal(i1.result.reason,'confirmation_required');
 assert.equal(i1.result.indexId,HASH_A);
 assert.equal(downloadsStarted,0);

 const iNoHash=await callTool('inspect_question',{key:'audio@v2',downloadConfirmed:true});
 assert.equal(iNoHash.ok,true);
 assert.equal(iNoHash.result.status,'download_required');
 assert.equal(iNoHash.result.reason,'missing_index_confirmation');
 assert.equal(downloadsStarted,0);

 liveHashes[URL_DEFAULT]=HASH_B;
 const iStale=await callTool('inspect_question',{key:'audio@v2',downloadConfirmed:true,expectedIndexId:HASH_A});
 assert.equal(iStale.ok,true);
 assert.equal(iStale.result.status,'download_required');
 assert.equal(iStale.result.reason,'index_changed');
 assert.equal(iStale.result.indexId,HASH_B);
 assert.equal(downloadsStarted,0);

 // TOCTOU: preview sees HASH_B, then remote mutates to HASH_C before resolveQuestions inspects.
 flipDefaultAfterPreview=HASH_C;
 inspectLog.length=0;
 const iToctou=await callTool('inspect_question',{key:'audio@v2',downloadConfirmed:true,expectedIndexId:HASH_B});
 assert.equal(iToctou.ok,false);
 assert.match(iToctou.message,/索引哈希校验失败/);
 assert.equal(inspectLog.at(-1).expectedSha256,HASH_B);
 assert.equal(downloadsStarted,0);

 // B. create_question_draft(forkFromQuestion) enforces the same confirmation binding!
 liveHashes[URL_DEFAULT]=HASH_B;
 const dStale=await callTool('create_question_draft',{id:'audio',revision:'v3',forkFromQuestion:'audio@v2',downloadConfirmed:true,expectedIndexId:HASH_A});
 assert.equal(dStale.ok,true);
 assert.equal(dStale.result.status,'download_required');
 assert.equal(dStale.result.reason,'index_changed');
 assert.equal(dStale.result.indexId,HASH_B);
 assert.equal(downloadsStarted,0);

 const dNoHash=await callTool('create_question_draft',{id:'audio',revision:'v3',forkFromQuestion:'audio@v2',downloadConfirmed:true});
 assert.equal(dNoHash.ok,true);
 assert.equal(dNoHash.result.status,'download_required');
 assert.equal(dNoHash.result.reason,'missing_index_confirmation');
 assert.equal(downloadsStarted,0);

 // C. start_evaluation (single-source): bare downloadConfirmed:true rejected with preview; stale expectedIndexId rejected with updated preview; TOCTOU rejected with INDEX_PIN_MISMATCH!
 const sNoHash=await callTool('start_evaluation',{bankId:'default',configurations:oneCfg,downloadConfirmed:true});
 assert.equal(sNoHash.ok,true);
 assert.equal(sNoHash.result.status,'download_required');
 assert.equal(sNoHash.result.reason,'missing_index_confirmation');
 assert.equal(downloadsStarted,0);
 assert.equal(tasks.size,0);

 const sStale=await callTool('start_evaluation',{bankId:'default',configurations:oneCfg,downloadConfirmed:true,expectedIndexId:HASH_A});
 assert.equal(sStale.ok,true);
 assert.equal(sStale.result.status,'download_required');
 assert.equal(sStale.result.reason,'index_changed');
 assert.equal(sStale.result.indexId,HASH_B);
 assert.equal(downloadsStarted,0);
 assert.equal(tasks.size,0);

 flipDefaultAfterPreview=HASH_C;
 inspectLog.length=0;
 const sToctou=await callTool('start_evaluation',{bankId:'default',configurations:oneCfg,downloadConfirmed:true,expectedIndexId:HASH_B});
 assert.equal(sToctou.ok,false);
 assert.match(sToctou.message,/索引哈希校验失败/);
 assert.equal(inspectLog.at(-1).expectedSha256,HASH_B);
 assert.equal(downloadsStarted,0);
 assert.equal(tasks.size,0);

 // D. start_evaluation (multi-source): requires expectedIndexIds covering every source; stale second source returns preview; matching map downloads and starts!
 liveHashes[URL_DEFAULT]=HASH_B;
 liveHashes[URL_OFFICIAL]=HASH_O1;
 const mPrev=await callTool('start_evaluation',{questions:['audio@v2','extra@v1'],configurations:oneCfg});
 assert.equal(mPrev.ok,true);
 assert.equal(mPrev.result.status,'download_required');
 assert.equal(mPrev.result.indexId,undefined);
 assert.deepEqual(plain(mPrev.result.indexIds),{[URL_DEFAULT]:HASH_B,[URL_OFFICIAL]:HASH_O1});

 const mSingleOnly=await callTool('start_evaluation',{questions:['audio@v2','extra@v1'],configurations:oneCfg,downloadConfirmed:true,expectedIndexId:HASH_B});
 assert.equal(mSingleOnly.ok,true);
 assert.equal(mSingleOnly.result.status,'download_required');
 assert.equal(mSingleOnly.result.reason,'missing_index_confirmation');
 assert.equal(downloadsStarted,0);

 const mPartialMap=await callTool('start_evaluation',{questions:['audio@v2','extra@v1'],configurations:oneCfg,downloadConfirmed:true,expectedIndexIds:{[URL_DEFAULT]:HASH_B}});
 assert.equal(mPartialMap.ok,true);
 assert.equal(mPartialMap.result.status,'download_required');
 assert.equal(mPartialMap.result.reason,'missing_index_confirmation');
 assert.equal(downloadsStarted,0);

 liveHashes[URL_OFFICIAL]=HASH_O2;
 const mStaleSecond=await callTool('start_evaluation',{questions:['audio@v2','extra@v1'],configurations:oneCfg,downloadConfirmed:true,expectedIndexIds:{[URL_DEFAULT]:HASH_B,[URL_OFFICIAL]:HASH_O1}});
 assert.equal(mStaleSecond.ok,true);
 assert.equal(mStaleSecond.result.status,'download_required');
 assert.equal(mStaleSecond.result.reason,'index_changed');
 assert.equal(mStaleSecond.result.indexIds[URL_OFFICIAL],HASH_O2);
 assert.equal(downloadsStarted,0);

 inspectLog.length=0;
 const mOk=await callTool('start_evaluation',{questions:['audio@v2','extra@v1'],configurations:oneCfg,downloadConfirmed:true,expectedIndexIds:{[URL_DEFAULT]:HASH_B,[URL_OFFICIAL]:HASH_O2}});
 assert.equal(mOk.ok,true);
 assert.equal(mOk.result.status,'started');
 assert.equal(downloadsStarted,2);
 assert.ok(inspectLog.some(e=>e.url===URL_DEFAULT&&e.expectedSha256===HASH_B));
 assert.ok(inspectLog.some(e=>e.url===URL_OFFICIAL&&e.expectedSha256===HASH_O2));

 // E. Matching single-source confirmation also works on create_question_draft when uninstalled, and cached-to-missing TOCTOU fails closed without downloading!
 cfg.batch=null;
 installed.delete('audio@v2');
 downloadsStarted=0;
 const dOk=await callTool('create_question_draft',{id:'audio',revision:'v3',forkFromQuestion:'audio@v2',downloadConfirmed:true,expectedIndexId:HASH_B});
 assert.equal(dOk.ok,true);
 assert.equal(dOk.result.forkedFrom,'online:bank1:audio@v2');
 assert.equal(downloadsStarted,1);

 // If preview sees cached (needsDownload:false), allowDownload must stay false: vanishing cache right before install fails closed without downloading!
 downloadsStarted=0;
 const origReq=cindy.node.request;
 let stepCount=0;
 cindy.node.request=async x=>{
  if(x.method==='online_step'&&!x.downloadTokens){
   stepCount++;
   if(stepCount===1)return {ok:true,result:{done:true,result:{bank:'/bank/bank1',key:'audio@v2'}}};
   return {ok:true,result:{done:false,phase:'copy'}};
  }
  return origReq(x);
 };
 const vanishRes=await callTool('start_evaluation',{bankId:'default',configurations:oneCfg});
 assert.equal(vanishRes.ok,false);
 assert.match(vanishRes.message,/需要下载或修复/);
 assert.equal(downloadsStarted,0);
 assert.equal(tasks.size,1); // no new task created beyond mOk
});
