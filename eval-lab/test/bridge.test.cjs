const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),crypto=require('node:crypto');
const configuration={model:'test-model',harness:'codex',provider:'own-account',effort:'high'};
test('ending failed authoring retains its identity and refuses unknown dispatch or calibration',async()=>{
 for(const mode of ['terminal','running','unknown','pending','calibration']){
  const author={id:'old',revision:'v1',status:'failed',taskId:'task',runId:'run',...(mode==='pending'?{pendingSend:{requestKey:'old'}}:{})},b=bridge({root:'/selected',author});
  b.cindy.tasks.getRun=async()=>mode==='unknown'?undefined:{runId:'run',taskId:'task',status:mode==='running'?'running':'completed'};
  b.cindy.tasks.listRuns=async()=>({items:[await b.cindy.tasks.getRun()]});
  const request=b.cindy.node.request;b.cindy.node.request=async x=>{if(x.method==='calibrate_idle'&&mode==='calibration')throw Error('unknown calibration');return request(x);};
  await b.ui('end','end_author',{id:'old',revision:'v1'});
  const result=b.replies.find(x=>x.id==='end');assert.equal(result.ok,mode==='terminal');
  if(mode==='terminal'){
   assert.equal(b.config.author,null);assert.equal(b.config.authorHistory[0].runId,'run');
   await b.ui('stale','end_author',{id:'old',revision:'v1'});assert.equal(b.replies.find(x=>x.id==='stale').ok,true);
   await b.tool({type:'tool-call',tool:'create_question_draft',callId:'reuse',args:{id:'old',revision:'v1'}});assert.equal(b.config.author,null);
  }else assert.equal(b.config.author.id,'old');
 }
});
test('explicit author calibration retry persists its selected report before Node and recovers lost response',async()=>{
 const b=bridge({root:'/selected',author:{id:'draft',revision:'v1',status:'failed',calibration:{checkId:'previous',ok:false}}}),request=b.cindy.node.request;let lose=true;
 b.cindy.node.request=async x=>{
  if(x.method==='calibrate_begin'){assert.equal(b.config.author.retryFrom,'previous');assert.equal(x.params.retryFrom,'previous');if(lose){lose=false;throw Error('lost');}return {ok:true,result:{checkId:'next'}};}
  if(x.method==='calibrate_finish')return {ok:true,result:{checkId:'next',ok:true}};
  return request(x);
 };
 await b.ui('retry','retry_calibration',{id:'draft',revision:'v1',checkId:'previous'});assert.equal(b.config.author.retryFrom,'previous');
 await b.ui('recover','retry_calibration',{id:'draft',revision:'v1',checkId:'previous'});assert.equal(b.config.author.status,'calibrated');assert.equal(b.config.author.retryFrom,undefined);
});
test('standalone draft retains root and identity across restart until calibration passes',async()=>{
 const b=bridge({root:'/original'});
 await b.tool({type:'tool-call',tool:'create_question_draft',callId:'draft',args:{id:'draft',revision:'v1',records:[{sessionId:'fixture',text:'selected'}]}});
 assert.equal(b.config.author.id,'draft');assert.equal(b.calls.some(x=>x.create||x.send),false);
 const restored=bridge(b.config),request=restored.cindy.node.request;restored.cindy.pick=async()=>({ok:true,path:'/new'});
 await restored.ui('root','setup_root');assert.equal(restored.config.root,'/original');
 for(const entry of ['author','create_question_draft']){
  if(entry==='author')await restored.ui('other','author',{id:'other',revision:'v1'});
  else await restored.tool({type:'tool-call',tool:entry,callId:'other',args:{id:'other',revision:'v1'}});
  assert.equal(restored.config.author.id,'draft');
 }
 let ok=false;restored.cindy.node.request=async x=>x.method==='calibrate_finish'?{ok:true,result:{ok,checkId:'stable'}}:request(x);
 await restored.tool({type:'tool-call',tool:'calibrate_question',callId:'fail',args:{id:'draft',revision:'v1'}});
 assert.equal(restored.config.author.status,'failed');await restored.ui('failed-root','setup_root');assert.equal(restored.config.root,'/original');
 ok=true;await restored.tool({type:'tool-call',tool:'calibrate_question',callId:'pass',args:{id:'draft',revision:'v1'}});
 assert.equal(restored.calls.filter(x=>x.method==='calibrate_begin').every(x=>x.params.root==='/original'),true);
 await restored.ui('allowed','setup_root');assert.equal(restored.config.root,'/new');
});
test('standalone lost draft response retains identity while definite missing input releases it',async()=>{
 const b=bridge({root:'/original'}),request=b.cindy.node.request;
 b.cindy.node.request=async x=>{if(x.method==='draft'){assert.equal(b.config.author.id,'draft');throw Error('response lost');}return request(x);};
 await b.tool({type:'tool-call',tool:'create_question_draft',callId:'draft',args:{id:'draft',revision:'v1'}});
 assert.equal(b.config.author.status,'drafting');b.cindy.pick=async()=>({ok:true,path:'/new'});
 await b.ui('root','setup_root');assert.equal(b.config.root,'/original');
 b.cindy.node.request=async x=>x.method==='draft'?{ok:true,result:{status:'input_required'}}:request(x);
 await b.tool({type:'tool-call',tool:'create_question_draft',callId:'resume',args:{id:'draft',revision:'v1'}});
 assert.equal(b.config.author.status,'failed');await b.ui('released','setup_root');assert.equal(b.config.root,'/new');
});
test('stop after plan publication does not start an idle coordinator',async()=>{
 const b=bridge(),request=b.cindy.node.request;let enter,release;
 const ready=new Promise(r=>enter=r),held=new Promise(r=>release=r);
 b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,workers:[]});
 b.cindy.node.request=async x=>{if(x.method==='coordinator_state'){enter();await held;}return request(x);};
 const start=b.ui('start','start',args);await ready;await b.ui('stop','cancel');release();await start;
 assert.ok(b.config.batch.plan);assert.equal(b.config.batch.status,'cancelled');assert.equal(b.calls.filter(x=>x.send).length,0);
});
test('stop cannot declare unstarted when receipt lookup fails or finds a later page',async()=>{
 for(const mode of ['failure','accepted']){
  const b=bridge(),request=b.cindy.node.request;let enter,release;
  const ready=new Promise(r=>enter=r),held=new Promise(r=>release=r);
  b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,workers:[]});
  b.cindy.tasks.listRuns=async x=>{if(mode==='failure')throw Error('receipt unavailable');return x.after?{items:[{status:'running'}]}:{items:[],nextCursor:'next'};};
  b.cindy.node.request=async x=>{if(x.method==='coordinator_state'){enter();await held;}return request(x);};
  const start=b.ui('start','start',args);await ready;await b.ui('stop','cancel');release();await start;
  assert.notEqual(b.config.batch.status,'cancelled');assert.equal(b.calls.filter(x=>x.send).length,mode==='accepted'?1:0);
 }
});
test('known missing draft input releases authoring without creating a task or replaying the old identity',async()=>{
 const b=bridge({root:'/selected',author:{id:'broken',revision:'v1',status:'drafting'}}),request=b.cindy.node.request;
 b.cindy.node.request=async x=>x.method==='draft'&&x.params.id==='broken'?{ok:true,result:{status:'input_required'}}:request(x);
 await b.ui('resume','author');assert.equal(b.replies.find(x=>x.id==='resume').ok,false);
 assert.equal(b.config.author.status,'failed');assert.equal(b.calls.some(x=>x.create),false);
 await b.ui('new','author',{records:[]});assert.equal(b.replies.find(x=>x.id==='new').ok,true);
 assert.notEqual(b.config.author.id,'broken');
});
test('download cancellation failure still reaches the registered installer',async()=>{
 for(const failure of ['reject','non-ok']){
 const b=bridge(),request=b.cindy.node.request;let enter,release,prepared=false,begins=0;const cancelled=[];
 const ready=new Promise(r=>enter=r),pending=new Promise(r=>release=r);
 b.cindy.downloads.cancel=async()=>{if(failure==='non-ok')return {ok:false,message:'download transport lost'};throw Error('download transport lost');};
 b.cindy.node.request=async x=>{
  if(x.method==='online_begin')return {ok:true,result:{operationId:'install-'+(++begins)}};
  if(x.method==='online_plan')return {ok:true,result:{artifacts:[{sha256:'fixture',url:'https://example.test/a',bytes:1}]}};
  if(x.method==='online_step'){if(!prepared){prepared=true;return {ok:true,result:{done:false,phase:'copy'}};}enter();await pending;return {ok:true,result:{done:true,result:{}}};}
  if(x.method==='online_cancel'){cancelled.push(x.params.operationId);return {ok:true,result:{}};}
  return request(x);
 };
 const install=b.ui('install','online_install',{});await ready;
 await b.ui('cancel','cancel_download');assert.deepEqual(cancelled,['install-1','install-2']);release();await install;assert.equal(b.replies.find(r=>r.id==='cancel').ok,false);
 }
});
test('independent inspect and install pin the selected root until settled',async()=>{
 for(const method of ['online_inspect','online_install']){
  const b=bridge(),request=b.cindy.node.request;let enter,release,picked=0;
  const ready=new Promise(r=>enter=r),pending=new Promise(r=>release=r);
  b.cindy.pick=async()=>{picked++;return {ok:true,path:'/other'};};
  b.cindy.node.request=async x=>{if(x.method===(method==='online_install'?'online_step':method)){enter();await pending;return {ok:true,result:{done:true,result:{}}};}return request(x);};
  const operation=b.ui('operation',method,{});await ready;await b.ui('root','setup_root');
  assert.equal(picked,0);assert.equal(b.config.root,'/selected');release();await operation;
 }
});
test('author draft identity survives a lost reply before any task is created',async()=>{
 const b=bridge(),request=b.cindy.node.request;let first=true;const ids=[];
 b.cindy.node.request=async x=>{if(x.method==='draft'){
  assert.equal(b.config.author.id,x.params.id);ids.push(x.params.id);
  if(first){first=false;throw Error('lost draft reply');}
 }return request(x);};
 await b.ui('first','author',{records:[]});assert.equal(b.replies.find(x=>x.id==='first').ok,false);
 assert.equal(b.calls.some(x=>x.create),false);
 await b.ui('retry','author');assert.equal(b.replies.find(x=>x.id==='retry').ok,true);
 assert.equal(ids.length,2);assert.equal(ids[0],ids[1]);
});
function bridge(initial={root:'/selected'},catalog={ok:true,models:[{id:'test-model',name:'Model',agent:'codex',providerId:'own-account',providerName:'My account',efforts:['low','high'],defaultEffort:'low'}]},official=[],defaultEntries=[{key:'audio@v2'}]){
 let onMessage,bc,cfg=structuredClone(initial);const calls=[],replies=[],runs=new Map(),tasks=new Map();let sequence=0;
 const cindy={downloads:{start:async()=>({ok:true,token:'fixture'})},library:async x=>{if(x.op==='write'){cfg=JSON.parse(x.content);return {ok:true};}return {ok:true,content:JSON.stringify(cfg)};},node:{request:async x=>{calls.push(x);let result={ok:true};if(x.method==='author_stage')result={directory:x.params.workspace+'/author'};if(x.method==='defaults')result={root:'/automatic'};if(x.method==='bank')result={questions:[{key:'online:fixture:audio@v2'}]};if(['online_inspect','online_cached'].includes(x.method))result={indexId:'fixture',questions:[{key:'audio@v2',installedKey:'online:fixture:audio@v2'}]};if(x.method==='online_plan')result={artifacts:[]};if(x.method==='online_begin')result={operationId:'install-fixture'};if(x.method==='online_step')result={done:true,result:{bank:'/bank/fixture',key:'audio@v2'}};if(x.method==='grade'||x.method==='reconcile_result')result={status:'graded',scoreExact:'1'};if(x.method==='record_failure')result={status:'failed',score:null,reason:x.params.reason};if(x.method==='coordinator_state')result={path:'/state.json'};if(x.method==='coordinator_plan')result={workspace:x.params.workspace,path:x.params.workspace+'/plan.json',prompt:'Coordinate the plan.'};if(['runs','drafts'].includes(x.method))result=[];if(x.method==='prepare')result={runId:x.params.runId,workspace:x.params.workspace||(x.params.workspaceRoot?x.params.workspaceRoot+'/eval-runs/'+x.params.runId:'/answers/'+x.params.runId),prompt:'Read TASK.md and verify.'};return {ok:true,result};}},tasks:{
 capabilities:async()=>({operations:['create','send','getRun']}),
 listRuns:async x=>({items:[...runs.values()].filter(r=>r.taskId===x.taskId)}),
 create:async x=>{calls.push({create:x});const task={taskId:'t'+(++sequence),revision:1,resolvedConfig:x.route,workingDir:'/isolated/'+sequence,permissionMode:'auto'};tasks.set(task.taskId,task);return task;},
 setTeamPlan:async x=>{calls.push({setTeamPlan:x});return {ok:true};},releaseWorker:async x=>{calls.push({releaseWorker:x});return {ok:true};},get:async x=>tasks.get(x.taskId),startTeam:async()=>({ok:true,teamId:'team'}),getTeam:async()=>({ok:true,leadWorking:true,workers:[]}),
 send:async x=>{calls.push({send:x});const route=tasks.get(x.taskId)?.resolvedConfig;const run={runId:'r'+sequence,taskId:x.taskId,status:'running',acceptedConfig:route,acceptedAt:1,execution:{instanceId:'native',generation:1}};runs.set(run.runId,run);return run;},
 getRun:async x=>runs.get(x.runId),cancel:async x=>{calls.push({cancel:x});return {status:'cancelled'};}
 },onHostMessage:fn=>onMessage=fn,send:async x=>calls.push(x)};
 vm.runInNewContext(fs.readFileSync(require('node:path').join(__dirname,'../main.js'),'utf8'),{cindy,crypto,fetch:async url=>url==='agent-models'?{ok:catalog.ok,status:catalog.status||200,json:async()=>catalog}:url==='bank/official.json'?{ok:true,json:async()=>official}:{ok:true,json:async()=>defaultEntries},BroadcastChannel:class{constructor(){bc=this;}postMessage(x){replies.push(x);}},Map,Error,JSON,Date,Set});
 return {calls,replies,runs,get config(){return cfg;},tool:m=>onMessage(m),ui:(id,action,args={})=>bc.onmessage({data:{type:'request',id,action,args}}),cindy};
}
const args={questions:['audio@v2'],configurations:[configuration]};
test('legacy stop grades a completion that wins cancellation and preserves validation failures',async()=>{
 for(const outcome of ['graded','environment_invalid','wrong-route','missing-execution','grade-error']){
  const b=bridge({root:'/selected',batch:{id:'legacy',status:'running',items:[{runId:'answer',question:'audio@v2',config:configuration,status:'running',task:{taskId:'t'},hostRun:{runId:'host'}}]}});
  b.cindy.tasks.cancel=async()=>({runId:'host',taskId:'t',status:'completed',completedAt:2000,execution:outcome==='missing-execution'?null:{instanceId:'native',generation:1},acceptedConfig:{agentKind:'codex',model:outcome==='wrong-route'?'other':'test-model',providerId:'own-account',effort:'high',fastMode:false}});
  const request=b.cindy.node.request;let grades=0;
  b.cindy.node.request=async x=>{if(x.method==='grade'){grades++;if(outcome==='grade-error')throw Error('grader unavailable');return {ok:true,result:{status:outcome,reason:'environment unavailable',scoreExact:'1'}};}return request(x);};
  await b.ui('stop','cancel');await b.ui('observe','query');
  const item=b.config.batch.items[0];
  if(['graded','environment_invalid'].includes(outcome)){assert.equal(item.status,outcome);assert.equal(b.config.batch.status,'cancelled');assert.equal(grades,1);}
  else{assert.notEqual(item.status,'cancelled');assert.notEqual(b.config.batch.status,'cancelled');assert.equal(grades,outcome==='grade-error'?1:0);}
 }
});
test('legacy completed receipts preserve environment-invalid grades across recovery without regrading',async()=>{
 for(const status of ['environment_invalid','graded']){
  const b=bridge({root:'/selected',batch:{id:'legacy',status:'running',items:[{runId:'answer',question:'audio@v2',config:configuration,status:'running',error:'old error',task:{taskId:'t'},hostRun:{runId:'host'}}]}});
  b.runs.set('host',{runId:'host',taskId:'t',status:'completed',completedAt:2000,acceptedAt:1000,execution:{instanceId:'native',generation:1},acceptedConfig:{agentKind:'codex',model:'test-model',providerId:'own-account',effort:'high',fastMode:false}});
  const request=b.cindy.node.request;let grades=0;
  b.cindy.node.request=async x=>{if(x.method==='grade'){grades++;return {ok:true,result:{status,...(status==='environment_invalid'?{reason:'preflight blocked'}:{scoreExact:'1'})}};}return request(x);};
  await b.ui('recover','query');
  assert.equal(b.config.batch.items[0].status,status);
  assert.equal(b.config.batch.items[0].error,status==='environment_invalid'?'preflight blocked':undefined);
  assert.equal(b.config.batch.status,'completed');
  const recovered=bridge(b.config);await recovered.ui('again','query');await b.ui('again','query');
  assert.equal(grades,1);assert.equal(recovered.calls.some(x=>x.method==='grade'||x.send),false);
  assert.equal(recovered.config.batch.items[0].status,status);
 }
});
test('start dispatches only the requested configuration indexes for each question',async()=>{
 const b=bridge(),questions=['online:fixture:q1@v1','online:fixture:q2@v1'];
 const request=b.cindy.node.request;
 b.cindy.node.request=async x=>x.method==='bank'?{ok:true,result:{questions:questions.map(key=>({key}))}}:request(x);
 const parameters={questions,configurations:[configuration,{...configuration,effort:'low'}]};
 for(const configurationIndexes of [[[1]],[[2],[0]],[[1],[]]]){
  await b.ui(crypto.randomUUID(),'start',{...parameters,configurationIndexes});
  assert.equal(b.replies.at(-1).ok,false);
  assert.equal(b.config.batch,undefined);
 }
 await b.ui('missing','start',{...parameters,configurationIndexes:[[1,1],[0]]});
 assert.equal(b.replies.at(-1).ok,true);
 assert.deepEqual(b.config.batch.items.map(item=>[item.question,item.config.effort]),[[questions[0],'low'],[questions[1],'high']]);
});
test('oversized batches fail before any question download or installation',async()=>{
 const b=bridge();await b.ui('large','start',{questions:Array.from({length:201},(_,i)=>'question-'+i),configurations:[configuration]});
 assert.equal(b.replies.find(x=>x.id==='large').ok,false);
 assert.equal(b.calls.some(x=>['online_inspect','online_plan','online_step','prepare'].includes(x.method)),false);
 assert.equal(b.calls.some(x=>x.create),false);
});
test('legacy partial frozen plans cannot silently resume or acquire omitted members',async()=>{
 const b=bridge({root:'/selected',batch:{id:'old',mode:'coordinator',status:'needs_attention',phase:'blocked',plan:{prompt:'frozen'},registeredPlan:2,items:[{runId:'missing',status:'blocked'}]}});
 await b.ui('resume','resume_coordination');
 assert.equal(b.replies.at(-1).ok,false);assert.match(b.replies.at(-1).message,/计划已冻结/);
 assert.equal(b.config.batch.status,'needs_attention');assert.equal(b.calls.some(x=>x.send||x.setTeamPlan||x.method==='prepare'),false);
});
test('calibration uses one bounded request per control with the same identity and call authority',async()=>{
 const b=bridge(),requests=[];
 b.cindy.node.request=async x=>{requests.push(x);return {ok:true,result:x.method==='calibrate_begin'?{checkId:'same-check'}:x.method==='calibrate_finish'?{checkId:'same-check',ok:true}:{}};};
 await b.tool({type:'tool-call',tool:'calibrate_question',callId:'calibration-call',args:{id:'draft',revision:'v1'}});
 assert.deepEqual(requests.map(x=>x.method),['calibrate_begin','calibrate_step','calibrate_step','calibrate_step','calibrate_finish']);
 assert.deepEqual(requests.slice(1,4).map(x=>x.params.step),[0,1,2]);
 for(const x of requests){assert.equal(x.callId,'calibration-call');assert.equal(x.maxTotalMs,900000);assert.equal(x.params.root,'/selected');}
 for(const x of requests.slice(1))assert.equal(x.params.checkId,'same-check');
 assert.equal(b.calls.at(-1).ok,true);
});
test('stop is durable before installation cancellation fails',async()=>{
 const b=bridge();await b.ui('start','start',args);const request=b.cindy.node.request;let entered,finish;
 const ready=new Promise(r=>entered=r),pending=new Promise(r=>finish=r);
 b.cindy.node.request=async x=>{
  if(x.method==='online_step'){entered();await pending;throw Error('下载已取消');}
  if(x.method==='online_cancel'){assert.equal(b.config.batch.status,'stopping');assert.ok(b.config.batch.stopRequestedAt);throw Error('cancel transport unavailable');}
  return request(x);
 };
 const install=b.ui('install','online_install',{indexId:'fixture',question:'audio@v2'});await ready;
 await b.ui('stop','cancel');assert.equal(b.replies.find(r=>r.id==='stop').ok,false);
 assert.ok(b.config.batch.stopRequestedAt);finish();await install;
});
test('published installation stays successful when cancellation arrives after commit',async()=>{
 const b=bridge(),request=b.cindy.node.request;let entered,finish;
 const ready=new Promise(r=>entered=r),published=new Promise(r=>finish=r);
 b.cindy.node.request=async x=>{
  if(x.method==='online_step'){entered();await published;return {ok:true,result:{done:true,result:{bank:'/bank/fixture',key:'audio@v2'}}};}
  if(x.method==='online_cancel'){finish();return {ok:true,result:{ok:true}};}
  return request(x);
 };
 const install=b.ui('install','online_install',{indexId:'fixture',question:'audio@v2'});await ready;
 await b.ui('stop','cancel_download');await install;assert.equal(b.replies.find(r=>r.id==='install').ok,true);
 assert.equal(b.replies.filter(r=>r.type==='download-progress').at(-1).phase,'ready');
});
test('both stop actions cancel the registered install and wait for cleanup',async()=>{
 for(const action of ['cancel','cancel_download']){
  const b=bridge(),request=b.cindy.node.request;let started,finish,drain;
  const ready=new Promise(r=>started=r),ended=new Promise(r=>finish=r),cleanup=new Promise(r=>drain=r);
  b.cindy.node.request=async x=>{
   if(x.method==='online_step'){assert.equal(x.params.operationId,'install-fixture');started();await ended;await cleanup;throw Error('下载已取消');}
   if(x.method==='online_cancel'){assert.equal(x.params.operationId,'install-fixture');finish();await cleanup;return {ok:true,result:{ok:true}};}
   return request(x);
  };
  const install=b.ui('install','online_install',{indexId:'fixture',question:'audio@v2'});await ready;
  let done=false;const stop=b.ui('stop',action).then(()=>done=true);await Promise.resolve();assert.equal(done,false);
  drain();await stop;await install;assert.equal(b.replies.find(x=>x.id==='install').ok,false);
  assert.equal(b.calls.some(x=>x.create),false);
 }
});
test('prepare tool rejects every invalid model dimension before preparing or downloading',async()=>{
 for(const key of ['model','provider','harness','effort']){
  const b=bridge();await b.tool({type:'tool-call',tool:'prepare_run',callId:'invalid',args:{question:'audio@v2',...configuration,[key]:'unknown'}});
  assert.equal(b.calls.some(x=>['prepare','online_inspect','online_plan'].includes(x.method)),false);
  assert.match(JSON.stringify(b.calls.at(-1)),/模型目录已变化/);
 }
});
test('stopping grades completed submissions before cancellation, including archived lost receipts',async()=>{
 for(const archived of [false,true]){
  const b=bridge(),get=b.cindy.tasks.get;await b.ui('start','start',args);
  b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,workers:[worker(b)]});
  if(archived){b.cindy.tasks.get=async x=>({...await get(x),status:'archived'});b.cindy.tasks.listRuns=async()=>({items:[{status:'completed'}]});}
  await b.ui('stop','cancel');await b.ui('stopping','query');b.runs.get('r1').status='completed';await b.ui('poll','query');
  assert.equal(b.config.batch.status,'cancelled');assert.equal(b.config.batch.items[0].status,'graded');
  assert.equal(b.calls.filter(x=>x.method==='grade').length,1);assert.equal(b.calls.filter(x=>x.releaseWorker).length,1);
  await b.ui('again','query');assert.equal(b.calls.filter(x=>x.method==='grade').length,1);
 }
});
test('diagnostic errors do not block saved grades from releasing their worker',async()=>{
 const b=bridge();await b.ui('start','start',args);const request=b.cindy.node.request;
 b.cindy.node.request=async x=>{if(x.method==='reconcile_result')throw Error('source unavailable');return request(x);};
 b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,workers:[worker(b)]});
 await b.ui('poll','query');assert.equal(b.config.batch.items[0].status,'graded');assert.equal(b.config.batch.items[0].released,true);
 assert.match(b.config.batch.items[0].qualityReviewError,/source unavailable/);assert.equal(b.config.batch.items[0].qualityReviewed,undefined);assert.match(b.replies.find(x=>x.id==='poll').result.items[0].qualityReviewError,/source unavailable/);
 assert.equal(b.calls.filter(x=>x.releaseWorker).length,1);
});
test('failed scoring during stop keeps the completed submission recoverable',async()=>{
 const b=bridge();await b.ui('start','start',args);const request=b.cindy.node.request;let fail=true;
 b.cindy.node.request=async x=>{if(fail&&x.method==='grade')throw Error('disk unavailable');return request(x);};
 b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,workers:[worker(b)]});
 await b.ui('stop','cancel');await b.ui('stopping','query');b.runs.get('r1').status='completed';await b.ui('poll','query');
 assert.equal(b.config.batch.status,'stopping');assert.equal(b.calls.some(x=>x.releaseWorker||x.method==='record_failure'),false);
 fail=false;await b.ui('recover','query');assert.equal(b.config.batch.status,'cancelled');assert.equal(b.config.batch.items[0].status,'graded');
});
test('paused queues and confirmation prompts keep stopping pending until cleared',async()=>{
 for(const flag of ['queue_paused','waitingForUser']){
  const b=bridge();await b.ui('start','start',args);await b.ui('stop','cancel');await b.ui('stopping','query');
  b.runs.get('r1').status='completed';let pending=true;
  b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,workers:[worker(b,{[flag]:pending})]});
  await b.ui('paused','query');assert.equal(b.config.batch.status,'stopping');
  assert.equal(b.calls.filter(x=>x.method==='grade').length,0);
  await b.ui('another','start',args);assert.equal(b.replies.at(-1).ok,false);
  pending=false;await b.ui('cleared','query');assert.equal(b.config.batch.status,'cancelled');
 }
});
test('authoring is single flight and uses a random draft identity',async()=>{
 const b=bridge(),source={records:[{sessionId:'fixture',text:'selected material'}]};
 await Promise.all([b.ui('author-a','author',source),b.ui('author-b','author',source)]);
 assert.equal(b.calls.filter(x=>x.create).length,1);assert.equal(b.calls.filter(x=>x.send).length,1);
 assert.match(b.config.author.id,/^question-[a-f0-9-]{36}$/);
 const original=b.config.author.id;await b.ui('author-c','author',source);
 assert.equal(b.replies.at(-1).ok,false);assert.equal(b.config.author.id,original);
 assert.equal(b.calls.filter(x=>x.method==='draft').length,1);
});
test('author task receives host-local materials and collects output only after completed receipt',async()=>{
 const b=bridge();await b.ui('author','author',{records:[]});
 const staged=b.calls.find(x=>x.method==='author_stage');assert.equal(staged.params.workspace,'/isolated/1');assert.equal(staged.params.taskId,'t1');
 assert.match(b.calls.find(x=>x.send).send.text,/\/isolated\/1\/author/);
 await b.ui('running','status');assert.equal(b.calls.some(x=>x.method==='author_collect'),false);
 b.runs.get('r1').status='completed';await b.ui('complete','status');
 assert.ok(b.calls.findIndex(x=>x.method==='author_collect')<b.calls.findIndex(x=>x.method==='calibrate_begin'));
 assert.equal(b.config.author.status,'calibrated');
});
test('explicit calibration retries a failed import but never imports a running author task',async()=>{
 const b=bridge();await b.ui('author','author',{records:[]});const request=b.cindy.node.request;let fail=true;
 const args={id:b.config.author.id,revision:'v1'};
 await b.tool({type:'tool-call',tool:'calibrate_question',callId:'early',args});assert.equal(b.calls.at(-1).ok,false);assert.equal(b.calls.some(x=>x.method==='author_collect'),false);
 b.runs.get('r1').status='completed';b.cindy.node.request=async x=>{if(x.method==='author_collect'&&fail)throw Error('handoff disk error');return request(x);};
 await b.ui('complete','status');assert.equal(b.config.author.status,'failed');fail=false;
 await b.tool({type:'tool-call',tool:'calibrate_question',callId:'retry',args});assert.equal(b.calls.at(-1).ok,true);assert.ok(b.calls.some(x=>x.method==='author_collect'));
 assert.equal(b.calls.filter(x=>x.send).length,1);
});
test('one or multiple cached online versions resolve through the configured index before any paid task',async()=>{
 for(const count of [1,2])for(const offline of [true,false]){
  const b=bridge(),request=b.cindy.node.request;let installed=false,inspected=0;
  const keys=['a','b'].map(c=>'online:'+c.repeat(64)+':audio@v2');
  b.cindy.node.request=async x=>{
   if(x.method==='bank')return {ok:true,result:{questions:(installed?keys:keys.slice(0,count)).map((key,i)=>({key,distributionHash:String(i)}))}};
   if(x.method==='online_inspect'){inspected++;assert.equal(b.calls.filter(x=>x.create).length,0);if(offline)throw Error('Offline');return {ok:true,result:{indexId:'current'}};}
   if(x.method==='online_plan')return {ok:true,result:{artifacts:[]}};
   if(x.method==='online_step'){installed=true;assert.equal(x.params.indexId,'current');return {ok:true,result:{done:true,result:{bank:'/bank/'+'b'.repeat(64),key:'audio@v2'}}};}
   return request(x);
  };
  b.cindy.downloads={start:async()=>({ok:true,token:'unused'})};
  await b.ui('start','start',args);assert.equal(inspected,1);
  if(offline){assert.equal(b.replies.at(-1).ok,false);assert.equal(b.calls.filter(x=>x.create).length,0);}
  else {assert.equal(installed,true);assert.equal(b.config.batch.items[0].question,keys[1]);}
 }
});
test('imported suffix cannot replace a default question and missing qualified keys fail closed',async()=>{
 for(const key of ['audio@v2','online:missing:audio@v2']){
  const b=bridge(),request=b.cindy.node.request;let inspected=0;
  b.cindy.node.request=async x=>{if(x.method==='bank')return {ok:true,result:{questions:[{key:'imported:other:audio@v2'}]}};if(x.method==='online_inspect'){inspected++;throw Error('Offline');}return request(x);};
  await b.ui('start','start',{...args,questions:[key]});assert.equal(b.calls.filter(x=>x.create).length,0);assert.equal(b.replies.at(-1).ok,false);assert.equal(inspected,key.includes(':')?0:1);
 }
});
test('online install forwards opaque receipts and rejects an old path-only host',async()=>{
 for(const modern of [true,false]){
  const b=bridge(),hash='a'.repeat(64),request=b.cindy.node.request;let prepared=false;
  b.cindy.node.request=async x=>{if(x.method==='online_step'&&!prepared){prepared=true;return {ok:true,result:{done:false,phase:'copy'}};}return x.method==='online_plan'?{ok:true,result:{artifacts:[{sha256:hash,bytes:6,url:'https://github.com/file'}]}}:request(x);};
  b.cindy.downloads={start:async()=>modern?{ok:true,token:'host-receipt'}:{ok:true,path:'/private/host/file'},cancel:async()=>({ok:true})};
  await b.ui('download','online_install',{indexId:'index',question:'audio@v2'});
  const call=b.calls.find(x=>x.method==='online_step');
  if(modern){assert.deepEqual({...call.downloadTokens},{['artifact_'+hash]:'host-receipt'});assert.equal(call.params.requireHostDownloads,true);assert.equal(call.params.hostArtifacts,undefined);}
  else {assert.equal(call,undefined);assert.equal(b.replies.at(-1).ok,false);}
 }
});
test('online installation reuses the verified cache without Python planning or downloads',async()=>{
 const b=bridge(),request=b.cindy.node.request;let steps=0;
 b.cindy.downloads=undefined;
 b.cindy.node.request=async x=>{
  if(x.method==='online_plan')throw Error('Python 3 unavailable');
  if(x.method==='online_step')return {ok:true,result:++steps===1?{done:false,phase:'cached'}:{done:true,result:{bank:'/bank/fixture',key:'audio@v2'}}};
  return request(x);
 };
 await b.ui('cached-install','online_install',{});assert.equal(b.replies.find(r=>r.id==='cached-install').ok,true);assert.equal(steps,2);
});
test('one coordinator uses exact route, isolated workspace and stable keys; duplicate clicks do not pay twice',async()=>{
 const b=bridge();await Promise.all([b.ui('same','start',args),b.ui('same','start',args)]);assert.equal(b.calls.filter(x=>x.send).length,1);assert.equal(b.calls.filter(x=>x.create).length,1);assert.equal(b.calls.find(x=>x.create).create.isolatedWorkspace,true);assert.equal(b.calls.find(x=>x.create).create.route.providerId,'own-account');assert.equal(b.calls.find(x=>x.method==='prepare').params.executionChannel,'Orca Worker');assert.equal(b.calls.filter(x=>x.task).length,0);
 await b.ui('newclick','start',args);assert.equal(b.replies.at(-1).ok,false);assert.equal(b.calls.filter(x=>x.send).length,1);
});
function worker(b,overrides={}){const i=b.config.batch.items[0];return {label:'eval-'+i.runId.replaceAll('-','').slice(0,27),worker_id:'w',session_id:'worker-session',model:configuration.model,agent_kind:'codex',effort:'high',providerId:'own-account',fastMode:false,working_dir:i.prepared.workspace,status:'done',is_working:false,queued_count:0,completedAt:2000,...overrides};}
test('Lead completion is not a sample completion; idle workers are not graded',async()=>{
 const b=bridge();await b.ui('start','start',args);b.runs.get('r1').status='completed';
 b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,workers:[worker(b,{status:'idle',completedAt:null})]});
 await b.ui('poll1','query');assert.equal(b.calls.filter(x=>x.method==='grade').length,0);
 b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,workers:[worker(b)]});
 await b.ui('poll2','query');const grade=b.calls.find(x=>x.method==='grade');assert.equal(grade.params.receipt.channel,'Orca Worker');assert.equal(grade.params.receipt.provenance,'host-team-observed');assert.equal(b.config.batch.status,'completed');await b.ui('again','query');assert.equal(b.calls.filter(x=>x.method==='grade').length,1);
});
test('a completed worker route mismatch is not scored',async()=>{const b=bridge();await b.ui('start','start',args);b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,workers:[worker(b,{model:'wrong'})]});await b.ui('poll','query');assert.equal(b.calls.filter(x=>x.method==='grade').length,0);assert.match(b.config.batch.items[0].error,/配置/);});
test('stop stays pending until Lead receipt and all Workers are inactive',async()=>{const b=bridge();await b.ui('start','start',{...args,configurations:[configuration,{...configuration,effort:'low'}]});await b.ui('cancel','cancel');assert.equal(b.calls.filter(x=>x.create).length,1);assert.equal(b.config.batch.status,'stopping');await b.ui('poll','query');assert.equal(b.config.batch.status,'stopping');b.runs.get('r1').status='completed';b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,workers:[]});await b.ui('stopped','query');assert.equal(b.config.batch.status,'cancelled');});
test('readonly permission and missing task capability never dispatch',async()=>{const b=bridge();b.cindy.tasks.create=async()=>({taskId:'t',revision:1,permissionMode:'plan'});b.cindy.tasks.get=async()=>({taskId:'t',revision:1,permissionMode:'plan'});await b.ui('start','start',args);assert.equal(b.calls.filter(x=>x.send).length,0);assert.equal(b.config.batch.phase,'permission');const old=bridge();delete old.cindy.tasks;await old.ui('start','start',args);assert.equal(old.replies.at(-1).ok,false);assert.equal(old.calls.filter(x=>x.method==='prepare').length,0);});
test('catalog unavailable or changed provider never dispatches, nor uses paid discovery',async()=>{for(const status of [404,503]){const b=bridge({root:'/selected'},{ok:false,status});await b.ui('start','start',args);assert.equal(b.calls.filter(x=>x.send).length,0);assert.equal(b.replies.at(-1).ok,false);}const b=bridge();await b.ui('start','start',{...args,configurations:[{...configuration,provider:'other'}]});assert.equal(b.calls.filter(x=>x.create).length,0);});
test('root overrides are ignored and fresh install stores profile',async()=>{const b=bridge({});await b.ui('status','status');assert.match(b.config.profile,/^[a-f0-9-]{36}$/);await b.tool({type:'tool-call',tool:'list_runs',callId:'real',args:{root:'/attacker'}});assert.equal(b.calls.at(-2).params.root,'/automatic');});

test('permission refusal keeps batch; consent resumes same task exactly once',async()=>{
 const b=bridge();const task={taskId:'t',revision:1,workingDir:'/isolated/1',resolvedConfig:{agentKind:'codex',providerId:'own-account',model:'test-model',effort:'high',fastMode:false},permissionMode:'plan'};
 b.cindy.tasks.create=async()=>({...task});
 b.cindy.tasks.get=async()=>({...task});
 b.cindy.tasks.requestWriteAccess=async()=>({granted:false});
 await b.ui('s','start',args);const batch=b.config.batch.id;
 await b.ui('no','allow_write');assert.equal(b.config.batch.phase,'permission');assert.equal(b.calls.filter(x=>x.send).length,0);
 b.cindy.tasks.requestWriteAccess=async request=>{assert.equal(request.mode,'auto');task.permissionMode='auto';task.revision=2;return {granted:true,task:{...task}};};
 await b.ui('yes','allow_write');assert.equal(b.config.batch.id,batch);assert.equal(b.calls.filter(x=>x.send).length,1);assert.equal(b.calls.find(x=>x.send).send.expectedRevision,2);
 assert.equal(b.config.batch.phase,'coordinating');
 await b.ui('again','allow_write');assert.equal(b.calls.filter(x=>x.send).length,1);
});

function fullAccessBridge(){
 const b=bridge();b.cindy.tasks.capabilities=async()=>({operations:['create','send','getRun'],teamWorkerPermissions:true,fullAccessWriteRequest:true});
 const task={taskId:'t',revision:1,workingDir:'/isolated/1',resolvedConfig:{agentKind:'codex',providerId:'own-account',model:'test-model',effort:'high',fastMode:false},permissionMode:'auto'};
 b.cindy.tasks.create=async()=>({...task});b.cindy.tasks.get=async()=>({...task});
 b.teams=[];b.cindy.tasks.startTeam=async x=>{b.teams.push(x);return {ok:true,teamId:'team'};};
 b.cindy.tasks.requestWriteAccess=async request=>{b.requested=request.mode;task.permissionMode=request.mode;task.revision=2;return {granted:true,task:{...task}};};
 return b;
}
test('Full access batches ask for Full access, pin team Workers and score only Workers that ran with it',async()=>{
 for(const observed of ['auto','bypassPermissions']){
  const b=fullAccessBridge();await b.ui('status','status');assert.deepEqual(JSON.parse(JSON.stringify(b.replies.find(r=>r.id==='status').result.permissionModes)),['auto','bypassPermissions']);
  await b.ui('s','start',{...args,permissionMode:'bypassPermissions'});assert.equal(b.config.batch.phase,'permission');assert.equal(b.teams.length,0);
  await b.ui('yes','allow_write');assert.equal(b.requested,'bypassPermissions');assert.deepEqual(JSON.parse(JSON.stringify(b.teams)),[{taskId:'t',workerPermissionMode:'bypassPermissions'}]);
  assert.equal(b.calls.find(x=>x.method==='prepare').params.permissionMode,'bypassPermissions');
  b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,workers:[worker(b,{permissionMode:observed})]});await b.ui('poll','query');
  assert.equal(b.calls.filter(x=>x.method==='grade').length,observed==='bypassPermissions'?1:0,observed);
  if(observed==='auto')assert.match(b.config.batch.items[0].error,/配置/);
 }
});
test('Auto batches pin team Workers to Auto; hosts without the capability keep the old flow and refuse Full access',async()=>{
 const b=fullAccessBridge();await b.ui('auto','start',args);assert.deepEqual(JSON.parse(JSON.stringify(b.teams)),[{taskId:'t',workerPermissionMode:'auto'}]);assert.equal(b.requested,undefined);assert.equal(b.calls.find(x=>x.method==='prepare').params.permissionMode,'auto');
 const old=bridge();const teams=[];old.cindy.tasks.startTeam=async x=>{teams.push(x);return {ok:true,teamId:'team'};};
 await old.ui('status','status');assert.deepEqual(JSON.parse(JSON.stringify(old.replies.find(r=>r.id==='status').result.permissionModes)),['auto']);
 await old.ui('full','start',{...args,permissionMode:'bypassPermissions'});assert.equal(old.replies.find(r=>r.id==='full').ok,false);assert.equal(old.calls.filter(x=>x.create).length,0);
 await old.ui('plain','start',args);assert.deepEqual(JSON.parse(JSON.stringify(teams)),[{taskId:'t1'}]);assert.equal('permissionMode' in old.calls.find(x=>x.method==='prepare').params,false);
});
test('Fast is requested only for catalog models that support it and becomes part of the route',async()=>{
 const fastCatalog={ok:true,models:[{id:'test-model',name:'Model',agent:'codex',providerId:'own-account',providerName:'My account',efforts:['low','high'],defaultEffort:'low',supportsFastMode:true}]};
 const b=bridge({root:'/selected'},fastCatalog);await b.ui('fast','start',{...args,configurations:[{...configuration,fast:true}]});
 assert.equal(b.calls.find(x=>x.create).create.route.fastMode,true);assert.equal(b.calls.find(x=>x.method==='prepare').params.fast,true);assert.equal(b.calls.find(x=>x.setTeamPlan).setTeamPlan.plan.items[0].route.fastMode,true);
 const plain=bridge();await plain.ui('nofast','start',{...args,configurations:[{...configuration,fast:true}]});assert.equal(plain.replies.find(r=>r.id==='nofast').ok,false);assert.equal(plain.calls.filter(x=>x.create).length,0);
});
test('one failed preparation does not block other samples or create another Lead',async()=>{
 const b=bridge(),original=b.cindy.node.request;let count=0;
 b.cindy.node.request=async x=>{if(x.method==='prepare'&&++count===1)throw Error('broken package');return original(x);};
 await b.ui('start','start',{...args,configurations:[configuration,{...configuration,effort:'low'}]});
 assert.equal(b.calls.filter(x=>x.create).length,1);assert.equal(b.calls.filter(x=>x.send).length,1);
 assert.equal(b.config.batch.items[0].status,'blocked');assert.ok(b.config.batch.items[1].prepared);
 const plan=b.calls.find(x=>x.method==='coordinator_plan').params;
 assert.equal(plan.items.length,1);assert.ok(plan.items[0].label.length<=32);
 const saved={status:'graded',scoreExact:'1'};b.config.batch.items[1].status='graded';b.config.batch.items[1].result=saved;b.config.batch.items[1].qualityReviewed=true;
 b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,workers:[]});
 await b.ui('finish','query');assert.equal(b.config.batch.status,'completed');assert.equal(b.config.batch.phase,'completed');
 assert.equal(b.config.batch.items[0].status,'blocked');assert.deepEqual(b.config.batch.items[1].result,saved);
 assert.match(b.config.batch.message,/未运行、未计分/);assert.equal(b.calls.filter(x=>x.setTeamPlan).length,1);
});
test('declined team activation does not repeatedly prompt on automatic refresh',async()=>{
 const b=bridge();let calls=0;b.cindy.tasks.startTeam=async()=>{calls++;return {ok:false,message:'declined'};};
 await b.ui('start','start',args);await b.ui('poll','query');assert.equal(calls,1);
 await b.ui('resume','resume_coordination');assert.equal(calls,2);assert.equal(b.calls.filter(x=>x.create).length,1);
});

test('native tool rejection pauses without another paid nudge or scoring',async()=>{
 const b=bridge();await b.ui('start','start',args);
 b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,workers:[]});
 b.cindy.tasks.readMessages=async()=>({items:[{role:'tool_result',createdAt:1000,content:'<tool_use_error>user rejected MCP tool call</tool_use_error>'}],nextCursor:null});
 await b.ui('poll','query');assert.equal(b.config.batch.phase,'blocked');assert.match(b.config.batch.message,/授权/);
 await b.ui('again','query');assert.equal(b.calls.filter(x=>x.send).length,1);assert.equal(b.calls.filter(x=>x.method==='grade').length,0);
 await b.ui('resume','resume_coordination');assert.equal(b.calls.filter(x=>x.send).length,2);
});

test('pending human confirmation is not shown as working or automatically retried',async()=>{
 const b=bridge();await b.ui('start','start',args);
 b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:true,waitingForUser:true,workers:[]});
 await b.ui('poll','query');assert.equal(b.config.batch.phase,'awaiting_confirmation');assert.match(b.config.batch.message,/确认/);
 await b.ui('again','query');assert.equal(b.calls.filter(x=>x.send).length,1);
});
test('parallel state excludes active labels, environment results remain ungraded and release follows saved result',async()=>{
 const b=bridge();await b.ui('start','start',{...args,configurations:[configuration,{...configuration,effort:'low'}],concurrency:2});
 const original=b.cindy.node.request;b.cindy.node.request=async x=>x.method==='grade'||x.method==='reconcile_result'?{ok:true,result:{status:'environment_invalid',reason:'preflight blocked'}}:original(x);
 b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,capacity:{hardLimit:2,remainingSlots:1},workers:[worker(b,{lastTurnEndedAt:2000,startedAt:1000,acceptedAt:500})]});
 await b.ui('poll','query');assert.equal(b.config.batch.items[0].status,'environment_invalid');assert.equal(b.config.batch.items[0].released,true);
 const states=b.calls.filter(x=>x.method==='coordinator_state');assert.equal(states.at(-1).params.assignments.length,1);assert.notEqual(states.at(-1).params.assignments[0].runId,b.config.batch.items[0].runId);assert.equal(b.calls.filter(x=>x.releaseWorker).length,1);
 await b.ui('again','query');assert.equal(b.calls.filter(x=>x.releaseWorker).length,1);
});
test('cancel while copying a question returns immediately and prevents subsequent preparation or dispatch',async()=>{
 const b=bridge();let release,entered;const ready=new Promise(r=>entered=r),held=new Promise(r=>release=r);const request=b.cindy.node.request;
 b.cindy.node.request=async x=>{if(x.method==='prepare'){entered();await held;}return request(x);};
 const start=b.ui('start-slow','start',{...args,configurations:[configuration,{...configuration,effort:'low'}]});await ready;
 await b.ui('stop-slow','cancel');assert.equal(b.config.batch.status,'stopping');assert.equal(b.calls.filter(x=>x.send).length,0);
 release();await start;assert.equal(b.config.batch.status,'cancelled');assert.equal(b.calls.filter(x=>x.method==='prepare').length,1);assert.equal(b.calls.filter(x=>x.send).length,0);
});
test('cancel during coordinator creation preserves the late receipt but never starts a team or sends',async()=>{
 const b=bridge();let release,entered;const ready=new Promise(r=>entered=r),held=new Promise(r=>release=r);const create=b.cindy.tasks.create;
 b.cindy.tasks.create=async x=>{entered();await held;return create(x);};const start=b.ui('start-create','start',args);await ready;await b.ui('stop-create','cancel');release();await start;
 assert.equal(b.config.batch.status,'cancelled');assert.ok(b.config.batch.coordinator.taskId);assert.equal(b.calls.filter(x=>x.send).length,0);assert.equal(b.calls.filter(x=>x.method==='prepare').length,0);
});

test('legacy in-flight tasks are cancelled through host, not just marked stopped',async()=>{
 const b=bridge({root:'/selected',batch:{id:'legacy',status:'running',items:[{runId:'answer',question:'audio@v2',config:configuration,status:'running',task:{taskId:'t'},hostRun:{runId:'host'}}]}});
 let ended=false;b.cindy.tasks.cancel=async x=>{b.calls.push({cancel:x});return {status:ended?'cancelled':'stopping'};};
 await b.ui('cancel','cancel');await b.ui('poll','query');assert.equal(b.config.batch.status,'stopping');assert.equal(b.calls.find(x=>x.cancel).cancel.runId,'host');
 ended=true;await b.ui('stopped','query');assert.equal(b.config.batch.status,'cancelled');assert.equal(b.calls.filter(x=>x.send).length,0);
});

test('settings reads wait for an in-flight atomic write, including status refresh',async()=>{
 const b=bridge();let writing=false,overlap=false,release,entered;const held=new Promise(r=>release=r),ready=new Promise(r=>entered=r);const library=b.cindy.library;
 b.cindy.library=async x=>{if(x.op==='write'){writing=true;entered();await held;const r=await library(x);writing=false;return r;}if(writing)overlap=true;return library(x);};
 const write=b.ui('source','save_source',{url:'https://example.test/index.json'});await ready;
 const read=b.ui('refresh','status');await new Promise(r=>setImmediate(r));assert.equal(overlap,false);release();await Promise.all([write,read]);assert.equal(overlap,false);assert.equal(b.config.indexUrl,'https://example.test/index.json');
});
test('transient read identity mismatch is revalidated; permission errors are not retried',async()=>{
 const b=bridge(),library=b.cindy.library;let failed=0;
 b.cindy.library=async x=>x.op==='read'&&failed++<2?{ok:false,errorCode:'INTERNAL',message:'读取身份校验失败(目标 identity 不一致)'}:library(x);
 await b.ui('start','start',args);assert.equal(b.config.batch.phase,'coordinating');assert.equal(b.calls.filter(x=>x.send).length,1);
 let denied=0;b.cindy.library=async()=>{denied++;return {ok:false,errorCode:'PERMISSION_DENIED',message:'permission denied'};};await b.ui('denied','status');assert.equal(denied,1);assert.equal(b.replies.at(-1).ok,false);
});
test('exhausted transient reads back off then recover without duplicate dispatch',async()=>{
 const b=bridge();await b.ui('start','start',args);const library=b.cindy.library;let failures=3;
 // Trigger a read failure inside the coordinator, then allow the error state to persist.
 const get=b.cindy.tasks.get;b.cindy.tasks.get=async x=>{b.cindy.library=async req=>req.op==='read'&&failures-->0?{ok:false,errorCode:'INTERNAL',message:'读取身份校验失败(目标 identity 不一致)'}:library(req);return get(x);};
 await b.ui('poll','query');assert.equal(b.config.batch.phase,'recovering');assert.ok(b.config.batch.retryAt>Date.now());
 const calls=b.calls.length;await b.ui('backoff','query');assert.equal(b.calls.length,calls);
 b.cindy.tasks.get=get;b.config.batch.retryAt=0;await b.ui('recover','query');assert.equal(b.config.batch.phase,'coordinating');assert.equal(b.calls.filter(x=>x.send).length,1);assert.equal(b.config.batch.readRetryCount,undefined);
});
test('blocked batches remain paused regardless of old diagnostic text',async()=>{
 for(const message of ['读取身份校验失败(目标 identity 不一致)','需要授权']){
  const b=bridge();await b.ui('start','start',args);b.config.batch.phase='blocked';b.config.batch.message=message;
  const count=b.calls.length;await b.ui('poll','query');assert.equal(b.config.batch.phase,'blocked');assert.equal(b.calls.length,count);
 }
});

test('read races during preparation and grading stay retryable, never turn into sample failures',async()=>{
 for(const method of ['prepare','grade']){
  const b=bridge(),request=b.cindy.node.request;let fail=true;
  b.cindy.node.request=async x=>{if(x.method===(method==='online_install'?'online_step':method)&&fail)throw Error('读取身份校验失败(目标 identity 不一致)');return request(x);};
  await b.ui('start','start',args);
  if(method==='grade'){b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,workers:[worker(b)]});await b.ui('grade','query');}
  assert.equal(b.config.batch.phase,'recovering');assert.notEqual(b.config.batch.items[0].status,'blocked');
  fail=false;b.config.batch.retryAt=0;await b.ui('recover','query');assert.equal(b.config.batch.phase,method==='grade'?'completed':'coordinating');assert.equal(b.calls.filter(x=>x.send).length,1);
 }
});

test('public tools cannot grade a caller-supplied terminal receipt',async()=>{
 const b=bridge();await b.tool({type:'tool-call',tool:'grade_run',callId:'forged',args:{runId:'fake',receipt:{channel:'Orca Worker',sessionId:'fake',completedAt:2000}}});assert.equal(b.calls.filter(x=>x.method==='grade').length,0);
});
test('failed terminal releases a single occupied slot and schedules the next sample',async()=>{
 for(const failure of ['error','grade','config']){
  const b=bridge();await b.ui('start','start',{...args,configurations:[configuration,{...configuration,effort:'low'}],concurrency:1});
  const request=b.cindy.node.request;if(failure==='grade')b.cindy.node.request=async x=>{if(x.method==='grade')throw Error('grader failed');return request(x);};
  b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,capacity:{hardLimit:1,remainingSlots:0},workers:[worker(b,{lastTurnEndedAt:2000,...(failure==='error'?{status:'error'}:failure==='config'?{model:'wrong'}:{})})]});
  await b.ui('poll','query');assert.equal(b.config.batch.items[0].status,'blocked');assert.ok(b.config.batch.items[0].terminalReceipt);assert.equal(b.calls.filter(x=>x.releaseWorker).length,1);assert.equal(b.calls.filter(x=>x.method==='coordinator_state').at(-1).params.assignments.length,1);
  await b.ui('again','query');assert.equal(b.calls.filter(x=>x.releaseWorker).length,1);
 }
});
test('ambiguous or active failed workers never release slots',async()=>{
 for(const flags of [{is_working:true},{queued_count:1},{queue_paused:true},{waitingForUser:true},{duplicate:true}]){
  const b=bridge();await b.ui('start','start',args);const w=worker(b,{status:'error',lastTurnEndedAt:2000,...flags});
  b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,workers:flags.duplicate?[w,{...w,worker_id:'other'}]:[w]});await b.ui('poll','query');assert.equal(b.calls.filter(x=>x.releaseWorker).length,0);assert.equal(b.calls.filter(x=>x.method==='grade').length,0);
 }
});

test('stop while inspecting the index prevents all later download and task work',async()=>{
 const b=bridge(),request=b.cindy.node.request;let finish,entered;
 const waiting=new Promise(r=>entered=r),inspect=new Promise(r=>finish=r);
 b.cindy.node.request=async x=>{
  if(x.method==='bank')return {ok:true,result:{questions:[]}};
  if(x.method==='online_inspect'){entered();await inspect;return {ok:true,result:{indexId:'index'}};}
  return request(x);
 };
 b.cindy.downloads={start:async()=>{b.calls.push({download:true});return {ok:true,token:'receipt'};}};
 const start=b.ui('start','start',args);await waiting;
 await b.ui('stop','cancel');finish();await start;
 assert.equal(b.calls.filter(x=>x.download||x.create||['online_plan','online_step'].includes(x.method)).length,0);
 assert.equal(b.config.batch,undefined);
});
test('failure persistence precedes release and a write failure keeps the slot',async()=>{
 for(const reject of [false,true]){
  const b=bridge();await b.ui('start','start',args);const request=b.cindy.node.request;
  b.cindy.node.request=async x=>{if(x.method==='record_failure'&&reject){b.calls.push(x);throw Error('disk unavailable');}return request(x);};
  b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,workers:[worker(b,{status:'error',lastTurnEndedAt:2000})]});
  await b.ui('poll','query');
  const saved=b.calls.findIndex(x=>x.method==='record_failure'),released=b.calls.findIndex(x=>x.releaseWorker);
  assert.ok(saved>=0);assert.equal(b.calls[saved].params.receipt.status,'error');
  if(reject){assert.equal(released,-1);assert.match(b.config.batch.message,/disk unavailable/);}
  else {assert.ok(released>saved);await b.ui('again','query');assert.equal(b.calls.filter(x=>x.method==='record_failure').length,1);}
 }
});

test('all stop terminal statuses settle only after the whole team is inactive',async()=>{
 for(const status of ['completed','failed','cancelled','interrupted']){
  const b=bridge();await b.ui('start','start',args);await b.ui('stop','cancel');await b.ui('query','query');b.runs.get('r1').status=status;
  let active=true;b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:active,workers:[]});
  await b.ui('active','query');assert.equal(b.config.batch.status,'stopping');
  active=false;await b.ui('inactive','query');assert.equal(b.config.batch.status,'cancelled');
  assert.equal(b.calls.filter(x=>x.method==='grade').length,0);
 }
});
test('author records the exact request before paid dispatch and reuses it after receipt persistence fails',async()=>{
 const b=bridge(),library=b.cindy.library,send=b.cindy.tasks.send;let fail=true;const requests=[];
 b.cindy.library=async x=>{if(x.op==='write'&&JSON.parse(x.content).author?.runId&&fail)return {ok:false,message:'write failed'};return library(x);};
 b.cindy.tasks.send=async x=>{assert.deepEqual(JSON.parse(JSON.stringify(b.config.author.pendingSend)),JSON.parse(JSON.stringify(x)));requests.push(x);return send(x);};
 await b.ui('first','author',{records:[]});assert.equal(b.replies.at(-1).ok,false);assert.equal(b.config.author.status,'sending');
 const id=b.config.author.id;fail=false;await b.ui('retry','author',{id:'different',records:[]});
 assert.equal(b.replies.at(-1).ok,true);assert.equal(b.config.author.id,id);assert.equal(b.calls.filter(x=>x.create).length,1);
 assert.equal(JSON.stringify(requests[0]),JSON.stringify(requests[1]));assert.ok(b.config.author.runId);assert.equal(b.config.author.pendingSend,undefined);
});
test('failure to persist author request prevents paid dispatch',async()=>{
 const b=bridge(),library=b.cindy.library;b.cindy.library=async x=>x.op==='write'&&JSON.parse(x.content).author?{ok:false,message:'write failed'}:library(x);
 await b.ui('author','author',{records:[]});assert.equal(b.replies.at(-1).ok,false);assert.equal(b.calls.filter(x=>x.send).length,0);
});
test('author permission denial preserves one draft and task for later in-page approval',async()=>{
 for(const external of [false,true]){
 const b=bridge(),create=b.cindy.tasks.create;let grant=false;
 b.cindy.tasks.create=async x=>{const task=await create(x);task.permissionMode='plan';return task;};
 b.cindy.tasks.requestWriteAccess=async x=>{
  assert.equal(x.taskId,b.config.author.taskId);assert.equal(x.mode,'auto');
  const task=await b.cindy.tasks.get(x);if(grant){task.permissionMode='auto';task.revision=2;}
  return {granted:grant,task};
 };
 await b.ui('first','author',{records:[]});assert.equal(b.replies.at(-1).ok,false);
 const saved=JSON.parse(JSON.stringify(b.config.author));assert.ok(saved.pendingSend);assert.match(saved.error,/草稿已保存/);
 assert.equal(b.calls.filter(x=>x.send).length,0);
 grant=true;if(external){const task=await b.cindy.tasks.get({taskId:saved.taskId});task.permissionMode='auto';task.revision=2;}
 await b.ui('again','author',{records:[],id:'should-not-create'});
 assert.equal(b.replies.at(-1).ok,true);assert.equal(b.config.author.id,saved.id);
 assert.equal(b.calls.filter(x=>x.create).length,1);
 assert.equal(b.calls.filter(x=>x.send)[0].send.expectedRevision,2);
 assert.equal(b.calls.filter(x=>x.send)[0].send.requestKey,saved.pendingSend.requestKey);
 }
});
test('explicit cached online key works offline without querying the default index',async()=>{
 const b=bridge(),request=b.cindy.node.request,key='online:'+ 'a'.repeat(64)+':audio@v2';
 b.cindy.node.request=async x=>{if(x.method==='bank')return {ok:true,result:{questions:[{key,distributionHash:'a'}]}};if(x.method==='online_inspect')throw Error('must not fetch');return request(x);};
 await b.ui('start','start',{...args,questions:[key]});assert.equal(b.replies.at(-1).ok,true);assert.equal(b.config.batch.items[0].question,key);
});
test('default catalog follows current index rather than counting cached versions',async()=>{
 const standings=require('../standings.js');
 for(const versions of [0,1,2]){
  const b=bridge(),request=b.cindy.node.request;
  const qs=Array.from({length:versions},(_,i)=>({key:'online:release'+i+':audio@v2',questionId:'audio',revision:'v2',releaseHash:'release'+i,distributionHash:'files'+i}));
  const current={key:'audio@v2',installedKey:'online:release1:audio@v2',questionId:'audio',revision:'v2',releaseHash:'release1',distributionHash:'files1'};
  b.cindy.node.request=async x=>x.method==='bank'?{ok:true,result:{questions:qs}}:x.method==='online_cached'?{ok:true,result:{questions:[current]}}:request(x);
  await b.ui('catalog','status');const q=b.replies.at(-1).result.banks[0].questions[0];
  assert.equal(q.unresolved,false);assert.equal(q.releaseHash,'release1');
  assert.equal(standings.aggregate(qs.map(x=>({...x,model:'m',status:'graded',scoreExact:'1'})),[q]).length,versions===2?1:0);
  const local=b.cindy.node.request;b.cindy.node.request=async x=>{if(x.method==='online_inspect')throw Error('must not fetch');return local(x);};
  await b.ui('offline','status');assert.equal(b.replies.at(-1).result.banks[0].questions[0].unresolved,false);
  assert.equal(b.calls.some(x=>x.create||x.send),false);
 }
});
test('prepare tool resolves an uninstalled default but retains offline installed keys',async()=>{
 for(const question of ['audio@v2','online:fixture:audio@v2']){
  const b=bridge();await b.tool({type:'tool-call',tool:'prepare_run',callId:'p',args:{question,...configuration}});
  assert.equal(b.calls.find(x=>x.method==='prepare').params.question,'online:fixture:audio@v2');
  assert.equal(b.calls.some(x=>x.method==='online_inspect'),question==='audio@v2');
  assert.equal(b.calls.some(x=>x.create||x.send),false);
 }
});
test('author rejection ends only definitely unaccepted requests; uncertain failures keep the same request',async()=>{
 for(const code of ['REVISION_CONFLICT','TASK_BUSY','PERMISSION_DENIED',undefined]){
  const b=bridge(),send=b.cindy.tasks.send;let first=true,request;
  b.cindy.tasks.send=async x=>{if(first){first=false;request=JSON.stringify(x);throw Object.assign(Error('failed'),{code});}return send(x);};
  await b.ui('a','author',{records:[]});const id=b.config.author.id;
  const definite=['REVISION_CONFLICT','TASK_BUSY'].includes(code);
  assert.equal(b.config.author.status,definite?'failed':'sending');assert.equal(!!b.config.author.pendingSend,!definite);
  await b.ui('b','author',{records:[]});assert.equal(b.replies.at(-1).ok,true);
  assert.equal(b.config.author.id===id,!definite);
  if(!definite)assert.equal(JSON.stringify(b.calls.find(x=>x.send).send),request);
 }
});
test('failed calibration is terminal, visible, and does not run again on polling',async()=>{
 const b=bridge(),request=b.cindy.node.request;let count=0;
 await b.ui('a','author',{records:[]});b.runs.get('r1').status='completed';
 b.cindy.node.request=async x=>{if(x.method==='calibrate_begin'){count++;throw Error('invalid draft');}return request(x);};
 for(const id of ['s1','s2']){await b.ui(id,'status');assert.equal(b.replies.at(-1).result.author.status,'failed');assert.equal(b.replies.at(-1).result.author.error,'invalid draft');}
 assert.equal(count,1);const author=JSON.stringify(b.config.author);await b.ui('new','author',{records:[]});assert.equal(b.replies.at(-1).ok,false);assert.equal(JSON.stringify(b.config.author),author);
});

test('independent prepare ignores a previous page cancellation',async()=>{
 for(const action of ['cancel','cancel_download']){
  const b=bridge();await b.ui('cancel',action);
  await b.tool({type:'tool-call',tool:'prepare_run',callId:'prepare',args:{question:'audio@v2',...configuration}});
  assert.equal(b.calls.at(-1).ok,true);assert.ok(b.calls.some(x=>x.method==='prepare'));
 }
});
test('lost start receipt is not proof of no dispatch: stop waits for host terminal and team idle',async()=>{
 const b=bridge(),send=b.cindy.tasks.send;let first=true;
 b.cindy.tasks.send=async x=>{const result=await send(x);if(first){first=false;throw Error('transport lost after acceptance');}return result;};
 await b.ui('start','start',args);assert.ok(b.config.batch.plan);assert.equal(b.config.batch.controlRun,undefined);
 await b.ui('cancel','cancel');await b.ui('observe','query');
 assert.equal(b.config.batch.status,'stopping');assert.ok(b.config.batch.controlRun);assert.equal(b.config.batch.stopSent,true);
 const sends=b.calls.filter(x=>x.send);assert.equal(sends.length,2);assert.match(sends[1].send.text,/停止本批评测/);
 b.runs.get(b.config.batch.controlRun.runId).status='completed';
 await b.ui('still-active','query');assert.equal(b.config.batch.status,'stopping');
 b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,workers:[]});
 await b.ui('idle','query');assert.equal(b.config.batch.status,'cancelled');assert.equal(b.calls.filter(x=>x.send).length,2);
});
test('failed automatic calibration leaves the same draft available to the explicit calibration tool',async()=>{
 const b=bridge({root:'/selected',author:{id:'existing-draft',revision:'v1',runId:'done',status:'running'}}),request=b.cindy.node.request;
 b.runs.set('done',{status:'completed'});let failed=true;
 b.cindy.node.request=async x=>{if(x.method==='calibrate_begin'){if(failed)throw Error('temporary disk failure');assert.equal(x.params.id,'existing-draft');return {ok:true,result:{checkId:'retry-check'}};}if(x.method==='calibrate_step')return {ok:true,result:{}};if(x.method==='calibrate_finish')return {ok:true,result:{checkId:'retry-check',ok:true}};return request(x);};
 await b.ui('status','status');assert.equal(b.config.author.status,'failed');failed=false;
 await b.tool({type:'tool-call',tool:'calibrate_question',callId:'retry',args:{id:'existing-draft',revision:'v1'}});
 assert.equal(b.calls.at(-1).ok,true);assert.equal(b.calls.at(-1).result.checkId,'retry-check');assert.equal(b.calls.filter(x=>x.send||x.method==='draft').length,0);
});
test('a lead awaiting confirmation is not a quiescent stopped team',async()=>{
 const b=bridge();await b.ui('start','start',args);await b.ui('stop','cancel');await b.ui('observe','query');
 b.runs.get(b.config.batch.controlRun.runId).status='completed';
 b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,waitingForUser:true,workers:[]});
 await b.ui('waiting','query');assert.equal(b.config.batch.status,'stopping');
});

test('one terminal timestamp drives scoring, failure persistence and slot release',async()=>{
 for(const status of ['done','error'])for(const timestamps of [{completedAt:2000},{completedAt:null,lastTurnEndedAt:3000},{completedAt:2000,lastTurnEndedAt:3000}]){
  const b=bridge();await b.ui('start','start',args);
  b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,workers:[worker(b,{status,...timestamps})]});
  await b.ui('observe','query');const at=timestamps.lastTurnEndedAt||timestamps.completedAt;
  const receipt=b.calls.find(x=>x.method===(status==='done'?'grade':'record_failure')).params.receipt;
  assert.equal(receipt.completedAt,at);assert.equal(b.calls.find(x=>x.releaseWorker).releaseWorker.completedAt,at);
  await b.ui('repeat','query');assert.equal(b.calls.filter(x=>x.releaseWorker).length,1);
 }
});
test('start preserves actionable index errors without dispatching or choosing old cache',async()=>{
 const {downloadError}=require('../node/online.cjs');
 for(const message of [downloadError(403),downloadError(404),'题库索引损坏或不兼容，请检查发布源并重新获取；仍失败请联系题库维护者。','请使用 makecindy GitHub Release 的 HTTPS 附件地址']){
  const b=bridge(),request=b.cindy.node.request;
  b.cindy.node.request=async x=>x.method==='online_inspect'?{ok:false,message}:request(x);
  await b.ui('start','start',args);assert.equal(b.replies.at(-1).ok,false);assert.equal(b.replies.at(-1).message,message);
  assert.equal(b.calls.some(x=>x.create||x.send||x.method==='online_step'),false);
 }
});
test('archived coordinator with lost start response is observed without repeated stop sends',async()=>{
 const b=bridge(),send=b.cindy.tasks.send,get=b.cindy.tasks.get;let archived=false,ended=false,active=true;
 b.cindy.tasks.send=async x=>{if(x.requestKey.endsWith(':stop')){archived=true;throw Object.assign(Error('Archived tasks cannot accept input'),{code:'TASK_BUSY'});}await send(x);throw Error('lost receipt');};
 b.cindy.tasks.get=async x=>({...await get(x),status:archived?'archived':'active'});
 b.cindy.tasks.listRuns=async x=>x.after?{items:[{status:ended?'completed':'running'}],nextCursor:null}:{items:[{status:'completed'}],nextCursor:'second'};
 b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:active,workers:[]});
 await b.ui('start','start',args);assert.equal(b.config.batch.controlRun,undefined);
 await b.ui('stop','cancel');await b.ui('poll','query');assert.equal(b.config.batch.status,'stopping');
 ended=true;await b.ui('ended','query');assert.equal(b.config.batch.status,'stopping');
 active=false;await b.ui('idle','query');assert.equal(b.config.batch.status,'cancelled');assert.equal(b.calls.filter(x=>x.send).length,1);
});
test('empty or incomplete archived receipts do not prove cancellation',async()=>{
 for(const kind of ['empty','cycle','error']){
  const b=bridge(),get=b.cindy.tasks.get;await b.ui('start','start',args);
  b.cindy.tasks.get=async x=>({...await get(x),status:'archived'});
  b.cindy.tasks.listRuns=async()=>{if(kind==='error')throw Error('read failed');return {items:kind==='empty'?[]:[{status:'completed'}],nextCursor:kind==='cycle'?'same':null};};
  b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,workers:[]});
  await b.ui('stop','cancel');await b.ui('poll','query');assert.equal(b.config.batch.status,'stopping');assert.equal(b.calls.filter(x=>x.send).length,1);
 }
});
test('author creation identity survives lost create replies and receipt persistence failures',async()=>{
 for(const failure of ['reply','save']){
  const b=bridge(),create=b.cindy.tasks.create,library=b.cindy.library;let task,fail=true;const requests=[];
  b.cindy.tasks.create=async request=>{assert.deepEqual(JSON.parse(JSON.stringify(request)),b.config.author.pendingCreate);requests.push(JSON.parse(JSON.stringify(request)));task??=await create(request);if(failure==='reply'&&fail)throw Error('lost reply');return task;};
  b.cindy.library=async x=>x.op==='write'&&JSON.parse(x.content).author?.taskId&&failure==='save'&&fail?{ok:false,message:'disk unavailable'}:library(x);
  await b.ui('first','author',{records:[]});assert.equal(b.replies.at(-1).ok,false);const original=b.config.author.id;assert.equal(b.config.author.status,'creating');
  await b.ui('status','status');assert.equal(b.replies.at(-1).result.author.canResume,true);
  fail=false;await b.ui('retry','author',{id:'different',records:[]});assert.equal(b.replies.at(-1).ok,true);
  assert.equal(b.config.author.id,original);assert.deepEqual(requests[0],requests[1]);assert.equal(b.calls.filter(x=>x.create).length,1);assert.equal(b.calls.filter(x=>x.method==='draft').length,1);assert.equal(b.config.author.pendingCreate,undefined);
 }
});
test('author creation ends proven pre-admission rejection but retains ambiguous failures',async()=>{
 for(const code of ['INVALID_REQUEST','ROUTE_UNAVAILABLE','PERMISSION_DENIED','HOST_NOT_READY','INTERNAL']){
  const b=bridge(),create=b.cindy.tasks.create;let fail=true;
  b.cindy.tasks.create=async request=>{if(fail)throw Object.assign(Error('rejected'),{code});return create(request);};
  await b.ui('first','author',{records:[]});assert.equal(b.replies.at(-1).ok,false);const id=b.config.author.id;
  const rejected=['INVALID_REQUEST','ROUTE_UNAVAILABLE'].includes(code);assert.equal(b.config.author.status,rejected?'failed':'creating');assert.equal(!!b.config.author.pendingCreate,!rejected);
  fail=false;await b.ui('next','author',{records:[],id:'new-draft'});assert.equal(b.replies.at(-1).ok,true);assert.equal(b.config.author.id,rejected?'new-draft':id);
 }
});

test('preflight failure never creates the coordinator or dispatches model work',async()=>{
 const b=bridge(),request=b.cindy.node.request;
 b.cindy.node.request=async x=>{if(x.method==='preflight')throw Error('Python 3 unavailable');return request(x);};
 await b.ui('start','start',args);assert.match(b.config.batch.message,/Python 3/);
 assert.equal(b.calls.some(x=>x.create||x.send||x.setTeamPlan||x.method==='prepare'),false);
});
test('Host workspace and interrupted scheduler save preserve the current frozen plan',async()=>{
 const b=bridge();await b.ui('start','start',args);
 for(const method of ['coordinator_plan','coordinator_state'])assert.equal(b.calls.find(x=>x.method===(method==='online_install'?'online_step':method)).params.workspace,'/isolated/1');
 const j=b.config.batch,plan=JSON.stringify(j.plan);delete j.schedulerVersion;
 await b.ui('poll','query');
 assert.equal(b.calls.filter(x=>x.create).length,1);assert.equal(b.calls.filter(x=>x.setTeamPlan).length,1);
 assert.equal(JSON.stringify(b.config.batch.plan),plan);assert.equal(b.calls.filter(x=>x.method==='coordinator_plan').length,1);
 assert.match(b.calls.filter(x=>x.send).at(-1).send.text,/isolated\/1\/plan.json/);
 const sends=b.calls.filter(x=>x.send).length;await b.ui('poll2','query');assert.equal(b.calls.filter(x=>x.send).length,sends);
 const bad=bridge(),get=bad.cindy.tasks.get;bad.cindy.tasks.get=async x=>({...await get(x),workingDir:undefined});
 await bad.ui('start','start',args);assert.match(bad.config.batch.message,/主任务目录/);assert.equal(bad.calls.some(x=>x.send||x.setTeamPlan),false);
});

test('coordinated answers live inside the coordinator directory and legacy plans explain how to recover',async()=>{
 const b=bridge();await b.ui('start','start',args);
 const prepared=b.calls.filter(x=>x.method==='prepare');assert.ok(prepared.length>0);
 for(const call of prepared)assert.equal(call.params.workspaceRoot,'/isolated/1');
 const plan=b.calls.find(x=>x.setTeamPlan).setTeamPlan.plan;
 for(const item of plan.items)assert.ok(item.workingDir.startsWith('/isolated/1/eval-runs/'),item.workingDir);
 const legacy=bridge();legacy.cindy.tasks.setTeamPlan=async x=>{legacy.calls.push({setTeamPlan:x});throw Error('Worker directory is outside the plugin task scope');};
 await legacy.ui('start','start',args);
 assert.equal(legacy.config.batch.phase,'blocked');assert.match(legacy.config.batch.message,/停止本批后重新开始/);
 assert.equal(legacy.calls.some(x=>x.send),false);
});

test('resumed frozen coordination checks Python before sending more model work',async()=>{
 for(const leadWorking of [false,true]){
 const b=bridge();await b.ui('start','start',args);
 const states=b.calls.filter(x=>x.method==='coordinator_state').length;
 const sends=b.calls.filter(x=>x.send).length,request=b.cindy.node.request;
 b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking,workers:[],capacity:{remainingSlots:1,hardLimit:1}});
 b.cindy.node.request=async x=>{if(x.method==='preflight')throw Error('Python 3 unavailable');return request(x);};
 await b.ui('resume','query');assert.match(b.config.batch.message,/Python 3/);
 assert.equal(b.calls.filter(x=>x.send).length,sends);
 assert.equal(b.calls.filter(x=>x.method==='coordinator_state').length,states);
 // Stopping must remain available when the evaluator is unavailable.
 await b.ui('stop','cancel');await b.ui('stopping','query');assert.equal(b.calls.filter(x=>x.send).length,sends+1);
 assert.match(b.calls.filter(x=>x.send).at(-1).send.requestKey,/:stop$/);
 }
});
test('data root remains bound throughout active authoring and picker races',async()=>{
 for(const status of ['creating','sending','queued','running','completed']){
  const b=bridge({root:'/original',author:{id:'draft',status}});let picks=0;
  b.cindy.pick=async()=>{picks++;return {ok:true,path:'/new',name:'new'};};
  await b.ui('root','setup_root');assert.equal(b.replies.at(-1).ok,false);assert.match(b.replies.at(-1).message,/出题尚未结束/);
  assert.equal(b.config.root,'/original');assert.equal(picks,0);
 }
 const b=bridge({root:'/original'});let select;
 b.cindy.pick=()=>new Promise(resolve=>{select=resolve;});
 const picking=b.ui('root','setup_root');while(!select)await new Promise(resolve=>setImmediate(resolve));
 await b.ui('author','author',{records:[]});select({ok:true,path:'/new',name:'new'});await picking;
 assert.equal(b.replies.find(x=>x.id==='root').ok,false);assert.equal(b.config.root,'/original');
 const done=bridge({root:'/original',author:{status:'calibrated'}});done.cindy.pick=async()=>({ok:true,path:'/new',name:'new'});
 await done.ui('root','setup_root');assert.equal(done.replies.at(-1).ok,true);assert.equal(done.config.root,'/new');
});
test('Python outage does not block recorded results, and ungraded workers retry without release',async()=>{
 for(const scored of [false,true]){
  const b=bridge();await b.ui('start','start',args);const j=b.config.batch;
  const w=worker(b,{lastTurnEndedAt:2000,startedAt:1000,acceptedAt:500});
  b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,workers:[w]});
  if(scored)Object.assign(j.items[0],{status:'graded',result:{status:'graded'},workerId:w.worker_id,taskId:w.session_id});
  const request=b.cindy.node.request;let unavailable=true;
  b.cindy.node.request=async x=>{if(x.method==='preflight'&&unavailable)throw Error('Python 3 unavailable');return request(x);};
  await b.ui('poll','query');
  if(scored){assert.equal(b.config.batch.status,'completed');assert.equal(b.calls.filter(x=>x.releaseWorker).length,1);}
  else{assert.equal(b.config.batch.phase,'recovering');assert.equal(b.calls.some(x=>x.releaseWorker||x.method==='record_failure'),false);unavailable=false;b.config.batch.retryAt=0;await b.ui('retry','query');assert.equal(b.config.batch.status,'completed');assert.equal(b.calls.filter(x=>x.method==='grade').length,1);}
  assert.equal(b.calls.filter(x=>x.send).length,1);
 }
});
test('legacy lost send receipt is read without Python or replay, including stop',async()=>{
 for(const stop of [false,true]){
  const b=bridge({root:'/selected',batch:{id:'legacy',status:'running',items:[{runId:'answer',question:'audio@v2',config:configuration,status:'pending',task:{taskId:'t'},prepared:{workspace:'/answer',prompt:'work'}}]}});
  const run={runId:'accepted',taskId:'t',status:'running',acceptedConfig:{model:'test-model',agentKind:'codex',providerId:'own-account',effort:'high',fastMode:false}};
  b.cindy.tasks.listRuns=async()=>({items:[run],nextCursor:null});b.cindy.tasks.getRun=async()=>run;
  b.cindy.node.request=async()=>{throw Error('Python 3 unavailable');};
  if(stop){await b.ui('stop','cancel');await b.ui('query','query');assert.equal(b.config.batch.status,'cancelled');assert.equal(b.calls.filter(x=>x.cancel).length,1);}
  else{await b.ui('query','query');assert.equal(b.config.batch.items[0].hostRun.runId,'accepted');assert.equal(b.config.batch.items[0].status,'running');}
  assert.equal(b.calls.some(x=>x.send),false);
 }
});
test('unstarted single-task development batches cannot create, prepare, grant or send more work',async()=>{
 for(const phase of ['no task','unprepared','prepared','permission']){
  const item={runId:'answer',question:'audio@v2',config:configuration,status:'pending'};
  if(phase!=='no task')item.task={taskId:'old-task',revision:1,permissionMode:phase==='permission'?'plan':'auto',workingDir:'/answer'};
  if(phase==='prepared')item.prepared={workspace:'/answer',prompt:'old prompt'};
  const b=bridge({root:'/selected',batch:{id:'old',status:'running',items:[item]}});
  b.cindy.tasks.get=async()=>item.task;b.cindy.tasks.requestWriteAccess=async x=>{b.calls.push({grant:x});return {granted:true,task:item.task};};
  await b.ui('poll','query');await b.ui('resume','resume_coordination');await b.ui('grant','allow_write');
  assert.equal(b.replies.at(-1).ok,false);assert.equal(b.config.batch.mode,undefined);
  assert.equal(b.calls.some(x=>x.create||x.send||x.grant||x.method==='prepare'),false);
  assert.equal(JSON.stringify(b.config.batch.items[0]),JSON.stringify(item));
  await b.ui('stop','cancel');await b.ui('stopped','query');assert.equal(b.config.batch.status,'cancelled');
 }
});
test('standalone author calls release the in-flight guard but retain unfinished draft ownership',async()=>{
 for(const tool of ['create_question_draft','calibrate_question','freeze'])for(const fail of [false,true]){
  const b=bridge({root:'/original'});let entered,release;const ready=new Promise(r=>entered=r),held=new Promise(r=>release=r);const request=b.cindy.node.request;
  b.cindy.node.request=async x=>{if(['draft','calibrate_begin','freeze'].includes(x.method)){entered();await held;if(fail)throw Error('write failed');}return request(x);};
  b.cindy.pick=async()=>({ok:true,path:'/new'});
  const work=b.tool({type:'tool-call',tool,callId:'tool',args:{id:'draft',revision:'v1'}});await ready;
  await b.ui('root','setup_root');assert.equal(b.replies.at(-1).ok,false);assert.equal(b.config.root,'/original');
  release();await work;await b.ui('root2','setup_root');assert.equal(b.replies.at(-1).ok,tool!=='create_question_draft');
 }
});
test('recoverable failed author stays bound until explicit calibration succeeds',async()=>{
 const b=bridge({root:'/original',author:{id:'draft',revision:'v1',runId:'done',status:'failed'}});
 b.cindy.pick=async()=>({ok:true,path:'/new'});
 await b.ui('blocked','setup_root');assert.equal(b.replies.at(-1).ok,false);
 await b.tool({type:'tool-call',tool:'calibrate_question',callId:'retry',args:{id:'draft',revision:'v1'}});
 assert.equal(b.config.author.status,'calibrated');await b.ui('allowed','setup_root');assert.equal(b.config.root,'/new');
});
test('one ungraded worker cannot prevent releasing another already scored worker during Python outage',async()=>{
 const b=bridge();await b.ui('start','start',{...args,configurations:[configuration,{...configuration,effort:'low'}]});
 const j=b.config.batch,w=worker(b,{lastTurnEndedAt:2000});
 const second=j.items[1],w2={...w,label:'eval-'+second.runId.replaceAll('-','').slice(0,27),worker_id:'w2',session_id:'s2',effort:'low',working_dir:second.prepared.workspace};
 Object.assign(second,{status:'graded',result:{status:'graded'},workerId:'w2',taskId:'s2'});
 b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,workers:[w,w2]});
 const request=b.cindy.node.request;b.cindy.node.request=async x=>{if(x.method==='preflight')throw Error('Python 3 unavailable');return request(x);};
 await b.ui('poll','query');assert.equal(b.config.batch.phase,'recovering');
 assert.deepEqual(b.calls.filter(x=>x.releaseWorker).map(x=>x.releaseWorker.workerId),['w2']);
 assert.equal(b.config.batch.items[0].status,'completed');assert.equal(b.calls.some(x=>x.method==='record_failure'),false);
});
test('pre-plan and old-plan preparation recover without freezing omitted items',async()=>{
 for(const upgrade of [false,true]){
  const b=bridge();await b.ui('start','start',args);const j=b.config.batch;
  if(upgrade){j.registeredPlan=1;delete j.items[0].prepared.authorizationScope;}else{delete j.plan;delete j.items[0].prepared;}
  const request=b.cindy.node.request;let unavailable=true;
  b.cindy.node.request=async x=>{if(x.method==='preflight'&&unavailable)throw Error('Python 3 unavailable');return request(x);};
  await b.ui('poll','query');assert.equal(b.config.batch.phase,'recovering');assert.notEqual(b.config.batch.items[0].status,'blocked');
  unavailable=false;b.config.batch.retryAt=0;await b.ui('recovered','query');assert.notEqual(b.config.batch.phase,'recovering');assert.ok(b.config.batch.plan);
 }
});
test('root changes distinguish terminal author failure from completed work awaiting calibration',async()=>{
 for(const status of ['failed','cancelled','interrupted','completed','running']){
  const b=bridge({root:'/original',author:{id:'draft',runId:'host',status:'failed'}});
  b.cindy.tasks.getRun=async()=>({status});b.cindy.pick=async()=>({ok:true,path:'/new'});
  await b.ui('root','setup_root');assert.equal(b.replies.at(-1).ok,['failed','cancelled','interrupted'].includes(status));
 }
});
test('both calibration entrypoints retain failed reports and protect root until verified success',async()=>{
 for(const automatic of [false,true]){
  const b=bridge({root:'/original',author:{id:'draft',revision:'v1',runId:'done',status:automatic?'running':'failed'}});
  b.cindy.tasks.getRun=async()=>({status:'completed'});b.cindy.pick=async()=>({ok:true,path:'/new'});
  const request=b.cindy.node.request;let ok=false;
  b.cindy.node.request=async x=>x.method==='calibrate_finish'?{ok:true,result:{ok,checkId:'stable'}}:request(x);
  if(automatic)await b.ui('poll','status');else await b.tool({type:'tool-call',tool:'calibrate_question',callId:'failed',args:{id:'draft',revision:'v1'}});
  assert.equal(b.config.author.status,'failed');assert.equal(b.config.author.calibration.ok,false);assert.match(b.config.author.error,/校准未通过/);
  await b.ui('blocked','setup_root');assert.equal(b.replies.at(-1).ok,false);assert.equal(b.config.root,'/original');
  ok=true;await b.tool({type:'tool-call',tool:'calibrate_question',callId:'retry',args:{id:'draft',revision:'v1'}});
  assert.equal(b.config.author.status,'calibrated');assert.equal(b.config.author.error,null);
  await b.ui('allowed','setup_root');assert.equal(b.config.root,'/new');
 }
});
test('page and tool exports use Host locale with safe English fallback',async()=>{
 for(const locale of ['zh-CN','en','ja',null])for(const entry of ['page','tool']){
  const b=bridge();b.cindy.request=async request=>{assert.equal(request.kind,'app-context');if(locale===null)throw Error('unavailable');return {context:{locale}};};
  b.cindy.library=async()=>({ok:true,content:JSON.stringify({root:'/selected'})});
  const request=b.cindy.node.request;b.cindy.node.request=async x=>x.method==='export'?(b.calls.push(x),{ok:true,result:{html:'report',name:'report.html'}}):request(x);
  if(entry==='page')await b.ui('export','export',{runIds:['r'],locale:'untrusted'});
  else await b.tool({type:'tool-call',tool:'export_report',callId:'export',args:{runIds:['r'],locale:'untrusted'}});
  assert.equal(b.calls.find(x=>x.method==='export').params.locale,locale==='zh-CN'?'zh-CN':'en');
 }
});

test('all draft creation entries preserve failed but recoverable author ownership',async()=>{
 for(const entry of ['author','create_question_draft'])for(const kind of ['handoff','calibration','lookup']){
  const author={id:'old',revision:'v1',status:'failed',taskId:'t-old',runId:'r-old',handoff:true,...(kind==='calibration'?{calibration:{ok:false,checkId:'old-check'}}:{})};
  const b=bridge({author}),before=JSON.stringify(b.config.author);
  b.cindy.tasks.getRun=async()=>{if(kind==='lookup')throw Error('unknown run');return {status:'completed'};};
  if(entry==='author')await b.ui('new','author',{id:'new',revision:'v1',records:[]});
  else await b.tool({type:'tool-call',tool:entry,callId:'new',args:{id:'new',revision:'v1',records:[]}});
  assert.equal(JSON.stringify(b.config.author),before);assert.equal(b.calls.some(x=>x.method==='draft'||x.create||x.send),false);
 }
});

test('default history sources use exact index URL or current installed key, not matching question IDs',async()=>{
 const url='https://github.com/makecindy/eval-bank/releases/download/v1/index.json',b=bridge({indexUrl:url}),request=b.cindy.node.request;
 const q=(tag,sourceIndexUrl)=>({key:'online:'+tag+':audio@v2',questionId:'audio',revision:'v2',sourceKey:tag,sourceIndexUrl});
 const questions=[q('old',url),q('current','https://github.com/makecindy/other/releases/download/v1/index.json'),q('foreign','https://github.com/makecindy/eval-bank/releases/download/v2/index.json'),{...q('imported'),key:'imported:a:audio@v2'}];
 b.cindy.node.request=async x=>x.method==='bank'?{ok:true,result:{questions}}:x.method==='online_cached'?{ok:true,result:{questions:[{key:'audio@v2',questionId:'audio',installedKey:questions[1].key}]}}:request(x);
 await b.ui('sources','status');const defaults=b.replies.at(-1).result.banks[0];assert.deepEqual(Array.from(defaults.questions[0].sourceKeys),['old','current']);
});

test('installed online default does not pollute bank selector and still works offline by installedKey',async()=>{
 const b=bridge(),request=b.cindy.node.request,key='online:current:audio@v2';let inspected=0;
 b.cindy.node.request=async x=>{
  if(x.method==='bank')return {ok:true,result:{questions:[{key,title:'Audio installed',questionId:'audio',distributionHash:'current'}]}};
  if(x.method==='online_cached')return {ok:true,result:{questions:[{key:'audio@v2',installedKey:key}]}};
  if(x.method==='online_inspect'){inspected++;throw Error('offline');}
  return request(x);
 };
 await b.ui('catalog','status');const banks=b.replies.find(r=>r.id==='catalog').result.banks;
 assert.equal(banks.some(x=>x.id===key),false,'installed online question must not appear as a separate bank');
 assert.equal(banks[0].id,'default');assert.equal(banks[0].questions[0].installedKey,key);
 await b.ui('start','start',{...args,questions:[banks[0].questions[0].installedKey]});assert.equal(b.replies.find(r=>r.id==='start').ok,true);assert.equal(inspected,0);assert.equal(b.config.batch.items[0].question,key);
});

test('invalid draft identifiers never persist a pending author or reach Node',async()=>{
 for(const entry of ['author','create_question_draft'])for(const field of ['id','revision'])for(const invalid of ['space id','a/b','a'.repeat(97)]){
  const b=bridge(),params={id:'valid',revision:'v1',[field]:invalid,records:[]};
  if(entry==='author')await b.ui('invalid',entry,params);else await b.tool({type:'tool-call',tool:entry,callId:'invalid',args:params});
  assert.equal(b.config.author,undefined);assert.equal(b.calls.some(x=>x.method==='draft'||x.create||x.send),false);
 }
});
test('installer cleanup failure cannot override a published installation',async()=>{
 const b=bridge(),request=b.cindy.node.request;
 b.cindy.node.request=async x=>x.method==='online_cancel'?{ok:false,message:'cleanup unavailable'}:request(x);
 await b.ui('install','online_install',{});assert.equal(b.replies.find(r=>r.id==='install').ok,true);assert.equal(b.replies.filter(r=>r.type==='download-progress').at(-1).phase,'ready');
});
test('download cancellation failure still advances coordinator stop without status polling',async()=>{
 const b=bridge();await b.ui('start','start',args);const request=b.cindy.node.request;let enter,release,prepared=false;
 const ready=new Promise(r=>enter=r),held=new Promise(r=>release=r);
 b.cindy.node.request=async x=>{if(x.method==='online_step'){if(!prepared){prepared=true;return {ok:true,result:{done:false,phase:'copy'}};}enter();await held;return {ok:true,result:{done:true,result:{}}};}return request(x);};
 b.cindy.downloads.cancel=async()=>({ok:false,message:'cancel unavailable'});
 // Keep the download id live through unpacking.
 const prior=b.cindy.node.request;b.cindy.node.request=async x=>x.method==='online_plan'?{ok:true,result:{artifacts:[{sha256:'x',url:'https://example.test/a',bytes:1}]}}:prior(x);
 const install=b.ui('install','online_install',{});await ready;
 await b.ui('stop','cancel');release();await install;
 assert.ok(b.calls.some(x=>x.send?.requestKey.endsWith(':stop')));assert.equal(b.replies.find(r=>r.id==='stop').ok,false);
});

test('failure recording applies a recovered assessment before releasing the worker',async()=>{
 for(const status of ['graded','environment_invalid','failed']){
  const b=bridge();await b.ui('start','start',args);const request=b.cindy.node.request;
  const result={status,score:status==='graded'?1:null,scoreExact:status==='graded'?'1':null};
  b.cindy.node.request=async x=>{if(x.method==='grade')throw Error('response lost');if(x.method==='record_failure')return {ok:true,result};return request(x);};
  b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,workers:[worker(b)]});
  await b.ui('poll','query');const item=b.config.batch.items[0];assert.equal(item.status,status==='failed'?'blocked':status);assert.deepEqual(item.result,result);assert.equal(item.released,true);
 }
});

test('each copy and extraction step receives the same Host tokens and unchanged Node deadline',async()=>{
 const b=bridge(),request=b.cindy.node.request;let steps=0,prepared=false;
 b.cindy.node.request=async x=>{
  if(x.method==='online_plan')return {ok:true,result:{artifacts:[{sha256:'a'.repeat(64),url:'https://example.test/bank.zip',bytes:10}]}};
  if(x.method==='online_step'){
   if(!prepared){prepared=true;assert.equal(x.downloadTokens,undefined);return {ok:true,result:{done:false,phase:'copy'}};}
   assert.equal(x.downloadTokens['artifact_'+'a'.repeat(64)],'fixture');assert.equal(x.maxTotalMs,900000);
   assert.equal(x.params.operationId,'install-fixture');steps++;
   return {ok:true,result:steps<4?{done:false,phase:'extract'}:{done:true,result:{bank:'/bank/fixture',key:'audio@v2'}}};
  }return request(x);
 };
 await b.ui('install','online_install',{});assert.equal(steps,4);assert.equal(b.replies.find(x=>x.id==='install').ok,true);
});
test('released completed workers recover saved grading evidence without redispatch',async()=>{
 const b=bridge();await b.ui('start','start',args);const request=b.cindy.node.request;let fail=true;
 b.cindy.node.request=async x=>{if(x.method==='grade'&&fail)throw Error('本地评分中断，请恢复评测以重新评分；已有作答保留，不会重新调用模型。');return request(x);};
 b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,workers:[worker(b)]});
 await b.ui('first','query');const before=b.config.batch.items[0];assert.equal(before.released,true);assert.equal(before.status,'blocked');
 fail=false;b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,workers:[]});
 const creates=b.calls.filter(x=>x.create).length,sends=b.calls.filter(x=>x.send).length;await b.ui('again','resume_coordination');assert.equal(b.config.batch.items[0].status,'graded');assert.equal(b.calls.filter(x=>x.create).length,creates);assert.equal(b.calls.filter(x=>x.send).length,sends);
});
test('incompatible selected storage never replaces the previously saved root',async()=>{
 const b=bridge(),request=b.cindy.node.request;
 b.cindy.pick=async()=>({ok:true,path:'/unsupported',name:'Unsupported'});
 b.cindy.node.request=async x=>x.method==='validate_storage'?{ok:false,message:'此目录不支持评测记录所需的硬链接，请改选支持硬链接的本地目录；已有文件保留。'}:request(x);
 await b.ui('pick','setup_root');assert.equal(b.replies.find(x=>x.id==='pick').ok,false);assert.equal(b.config.root,'/selected');
});
test('ended author identities remain read-only through the check-only freeze entry',async()=>{
 const b=bridge({root:'/selected',authorHistory:[{id:'old',revision:'v1'}]}),request=b.cindy.node.request;
 b.cindy.node.request=async x=>x.method==='drafts'?{ok:true,result:[{id:'old',revision:'v1',checkId:'old-check',passed:true}]}:request(x);
 await b.ui('freeze','freeze',{checkId:'old-check'});assert.equal(b.replies.find(x=>x.id==='freeze').ok,false);assert.equal(b.calls.some(x=>x.method==='freeze'),false);
});
test('question listing retains both installed offline and default update entries',async()=>{
 const b=bridge();await b.tool({type:'tool-call',tool:'list_questions',callId:'list',args:{}});
 const result=b.calls.find(x=>x.type==='tool-result'&&x.callId==='list');assert.equal(result.ok,true);
 const keys=result.result.questions.map(x=>x.key);assert.ok(keys.includes('audio@v2'));assert.ok(keys.includes('online:fixture:audio@v2'));
 for(const question of ['audio@v2','online:fixture:audio@v2']){const start=b.calls.length;await b.tool({type:'tool-call',tool:'prepare_run',callId:question,args:{question,...configuration}});assert.equal(b.calls.slice(start).some(x=>x.method==='online_inspect'),question==='audio@v2');}
});
test('terminal slots remain recoverable until release succeeds or Host no longer lists them',async()=>{
 for(const mode of ['completed','blocked','stopping','absent']){
  const b=bridge();await b.ui('start','start',args);let releases=0,grades=0,absent=false;
  const request=b.cindy.node.request;b.cindy.node.request=async x=>{if(x.method==='grade'){grades++;if(mode==='blocked')throw Error('grader failed');}return request(x);};
  b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,workers:absent?[]:[worker(b)]});
  b.cindy.tasks.releaseWorker=async()=>({ok:++releases>1,message:'temporarily occupied'});
  if(mode==='stopping'){b.config.batch.status='stopping';b.config.batch.stopSent=true;b.cindy.tasks.getRun=async()=>({status:'completed'});}
  await b.ui('first','query');assert.ok(!['completed','cancelled'].includes(b.config.batch.status));assert.equal(b.config.batch.qualityVersion,undefined);assert.equal(releases,1);
  const sent=b.calls.filter(x=>x.send).length;
  if(mode==='absent')absent=true;
  await b.ui('retry','query');assert.equal(releases,mode==='absent'?1:2);
  assert.equal(b.config.batch.status,mode==='blocked'?'needs_attention':mode==='stopping'?'cancelled':'completed');
  assert.equal(b.calls.filter(x=>x.send).length,sent);if(mode!=='blocked')assert.equal(grades,1);
 }
});
test('released mismatched workers never enter local regrading on resume',async()=>{
 for(const change of [{model:'wrong'},{agent_kind:'claude'},{effort:'low'},{providerId:'wrong'},{fastMode:true},{working_dir:'/wrong'}]){
  const b=bridge();await b.ui('start','start',args);const request=b.cindy.node.request;let grades=0;
  b.cindy.node.request=async x=>{if(x.method==='grade')grades++;if(x.method==='reconcile_result')return {ok:true,result:{status:'failed',score:null}};return request(x);};
  b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,workers:[worker(b,change)]});
  await b.ui('mismatch','query');assert.equal(b.config.batch.items[0].released,true);
  b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,workers:[]});
  await b.ui('resume','resume_coordination');assert.equal(grades,0);assert.equal(b.config.batch.items[0].status,'blocked');assert.equal(b.config.batch.items[0].result.score,null);
 }
});

test('Host download outlives the Node operation map without losing installation or cancellation',async()=>{
 for(const cancel of [false,true]){
  const b=bridge(),request=b.cindy.node.request,ops=new Set(),cancelled=[];let begins=0,downloaded=false;
  b.cindy.node.request=async x=>{
   if(x.method==='online_begin'){const operationId='op-'+(++begins);ops.add(operationId);return {ok:true,result:{operationId}};}
   if(x.method==='online_cancel'){cancelled.push(x.params.operationId);ops.delete(x.params.operationId);return {ok:true,result:{}};}
   if(x.method==='online_plan')return {ok:true,result:{artifacts:[{sha256:'a'.repeat(64),url:'https://example.test/a',bytes:1}]}};
   if(x.method==='online_step'){assert.ok(ops.has(x.params.operationId),'operation must belong to the current Node process');return {ok:true,result:downloaded?{done:true,result:{bank:'/bank'}}:{done:false,phase:'copy'}};}
   return request(x);
  };
  b.cindy.downloads.cancel=async()=>({ok:true});
  b.cindy.downloads.start=async()=>{assert.deepEqual([...ops],[],'probe must be cleaned before the Host wait');ops.clear();downloaded=true;if(cancel)await b.ui('stop-download','cancel_download');return {ok:true,token:'opaque'};};
  await b.ui('install-after-idle','online_install',{});
  assert.equal(b.replies.find(x=>x.id==='install-after-idle').ok,!cancel);
  if(cancel)assert.equal(b.replies.find(x=>x.id==='stop-download').ok,true);
  assert.equal(begins,cancel?1:2);assert.deepEqual(cancelled,cancel?['op-1']:['op-1','op-2']);
 }
});

test('status exposes damaged custom bank as an actionable row and keeps history',async()=>{
 const b=bridge(),request=b.cindy.node.request;
 b.cindy.node.request=async x=>x.method==='bank'?{ok:true,result:{questions:[],errors:[{id:'custom',message:'Custom manifest damaged'}]}}:x.method==='runs'?{ok:true,result:[{runId:'saved',score:1}]}:request(x);
 await b.ui('damaged-custom','status');const reply=b.replies.find(x=>x.id==='damaged-custom');assert.equal(reply.ok,true);assert.equal(reply.result.banks.find(x=>x.id==='custom').error,'Custom manifest damaged');assert.equal(reply.result.runs[0].runId,'saved');
});

const plain=x=>JSON.parse(JSON.stringify(x));
const OFFICIAL_URL='https://github.com/makecindy/eval-bank/releases/download/cindy-eval-v2-x/index.json';
const {DEFAULT_INDEX_URL:DEFAULT_URL}=require('../node/online.cjs');
const officialBanks=[{id:'cindy-eval-v2-x',name:'Cindy 实战题库 v2（跨平台）',description:'跨平台，数值优化与根因修复，独立验收',indexUrl:OFFICIAL_URL,questions:[{key:'perf-a@v1',title:'Perf A',revision:'v1'}]}];
function officialBridge(){
 const b=bridge({root:'/selected'},undefined,officialBanks),request=b.cindy.node.request,inspected=[];let installed=false;
 b.cindy.node.request=async x=>{
  const official=x.params?.url===OFFICIAL_URL;
  if(x.method==='online_cached'&&official)return {ok:true,result:{indexId:'official-index',questions:[{key:'perf-a@v1',installedKey:'online:official:perf-a@v1',questionId:'perf-a'}]}};
  if(x.method==='online_inspect'){inspected.push(x.params);if(official)return {ok:true,result:{indexId:'official-index',pinned:true,questions:[{key:'perf-a@v1',title:'Perf A',installedKey:'online:official:perf-a@v1',bytes:10,expandedBytes:20}]}};}
  if(x.method==='online_step'&&x.params.question==='perf-a@v1'){installed=true;return {ok:true,result:{done:true,result:{bank:'/bank/official',key:'perf-a@v1'}}};}
  if(x.method==='bank')return {ok:true,result:{questions:[{key:'online:fixture:audio@v2'},...(installed?[{key:'online:official:perf-a@v1'}]:[])]}};
  return request(x);
 };
 return Object.assign(b,{inspected});
}
test('official banks list their own questions next to the default bank',async()=>{
 const b=officialBridge();
 await b.ui('catalog','status');const banks=b.replies.find(r=>r.id==='catalog').result.banks;
 assert.equal(banks[0].id,'default');assert.deepEqual(plain(banks[0].questions.map(q=>q.key)),['audio@v2']);
 const official=banks.find(x=>x.id==='official:cindy-eval-v2-x');assert.ok(official);
 assert.equal(official.name,'Cindy 实战题库 v2（跨平台）');assert.equal(official.description,'跨平台，数值优化与根因修复，独立验收');
 assert.deepEqual(plain(official.questions.map(q=>[q.key,q.cached,q.unresolved])),[['perf-a@v1',true,false]]);
 assert.equal(banks.filter(x=>x.questions.some(q=>q.key==='perf-a@v1')).length,1);
 await b.ui('list','list_questions');assert.ok(b.replies.at(-1).result.questions.some(q=>q.key==='perf-a@v1'));
});
test('official questions preview and resolve through their own pinned index',async()=>{
 const b=officialBridge();
 await b.ui('preview','preview_download',{questions:['perf-a@v1']});const preview=b.replies.find(r=>r.id==='preview').result;
 assert.deepEqual(plain(b.inspected.map(x=>x.url)),[OFFICIAL_URL]);assert.equal(preview.needsDownload,true);assert.equal(preview.url,OFFICIAL_URL);
 assert.deepEqual(plain(preview.indexIds),{[OFFICIAL_URL]:'official-index'});assert.equal(preview.pinned,true);assert.deepEqual(plain(preview.items.map(x=>x.key)),['perf-a@v1']);
 await b.ui('start','start',{...args,questions:['perf-a@v1'],expectedIndexIds:preview.indexIds,downloadConfirmed:true});
 const started=b.replies.find(r=>r.id==='start');assert.equal(started.ok,true,started.error);
 const launch=b.inspected.at(-1);assert.equal(launch.url,OFFICIAL_URL);assert.equal(launch.expectedSha256,'official-index');
 assert.equal(b.config.batch.items[0].question,'online:official:perf-a@v1');
});
test('a mixed selection inspects each source once and keeps every expected index',async()=>{
 const b=officialBridge();
 await b.ui('preview','preview_download',{questions:['audio@v2','perf-a@v1']});const preview=b.replies.find(r=>r.id==='preview').result;
 assert.equal(new Set(b.inspected.map(x=>x.url)).size,2);assert.equal(preview.url,undefined);assert.equal(preview.indexId,undefined);
 assert.deepEqual(Object.keys(preview.indexIds).sort(),[OFFICIAL_URL,DEFAULT_URL].sort());
 b.inspected.length=0;
 await b.ui('start','start',{...args,questions:['audio@v2','perf-a@v1'],expectedIndexIds:preview.indexIds,downloadConfirmed:true});
 const started=b.replies.find(r=>r.id==='start');assert.equal(started.ok,true,started.error);
 assert.deepEqual(plain(b.inspected.map(x=>[x.url,x.expectedSha256]).sort()),plain(Object.entries(preview.indexIds).sort()));
 assert.deepEqual(plain(b.config.batch.items.map(i=>i.question).sort()),['online:fixture:audio@v2','online:official:perf-a@v1']);
});
test('malformed official bank lists are ignored instead of hiding the default bank',async()=>{
 for(const official of [[{id:'bad id',name:'x',indexUrl:OFFICIAL_URL,questions:[]}],[{id:'ok',name:'x',indexUrl:OFFICIAL_URL,questions:[{key:'online:x:y@v1'}]}],{not:'a list'}]){
  const b=bridge({root:'/selected'},undefined,official);
  await b.ui('catalog','status');const banks=b.replies.find(r=>r.id==='catalog').result.banks;
  assert.equal(banks[0].id,'default');assert.equal(banks.some(x=>x.id.startsWith('official:')),false);
 }
});
test('coordinator starts hidden when host supports hiddenTasks, stays visible on older hosts, and auto-reveals on confirmation',async()=>{
 // Older host without hiddenTasks omits hidden on create.
 const old=bridge();
 await old.ui('start-old','start',args);
 assert.equal(old.calls.find(x=>x.create).create.hidden,undefined);

 // Host with hiddenTasks starts coordinator hidden and auto-reveals when waitingForUser.
 const b=bridge(),hiddenCalls=[];let hiddenState=false,waiting=false;
 b.cindy.tasks.capabilities=async()=>({operations:['create','send','getRun','setHidden'],hiddenTasks:true});
 const origCreate=b.cindy.tasks.create,origGet=b.cindy.tasks.get;
 b.cindy.tasks.create=async x=>{hiddenState=x.hidden===true;const t=await origCreate(x);t.hidden=hiddenState;return t;};
 b.cindy.tasks.get=async x=>{const t=await origGet(x);return t?{...t,hidden:hiddenState}:t;};
 b.cindy.tasks.setHidden=async x=>{hiddenCalls.push(x);hiddenState=x.hidden;return {ok:true};};
 b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:!waiting,waitingForUser:waiting,workers:[]});
 await b.ui('start-bg','start',args);
 assert.equal(b.calls.find(x=>x.create).create.hidden,true);
 assert.equal(b.replies.find(r=>r.id==='start-bg').result.coordinator.hidden,true);
 assert.equal(hiddenCalls.length,0);
 waiting=true;
 await b.ui('poll-wait','query');
 assert.equal(hiddenCalls.length,1);assert.equal(hiddenCalls[0].hidden,false);
 assert.equal(b.replies.find(r=>r.id==='poll-wait').result.coordinator.hidden,false);
});
test('coordinator_inspect, coordinator_set_hidden, and live jobView scores work end to end',async()=>{
 const b=bridge();let hiddenState=true;
 b.cindy.tasks.capabilities=async()=>({operations:['create','send','getRun','setHidden','readMessages'],hiddenTasks:true});
 const origCreate=b.cindy.tasks.create,origGet=b.cindy.tasks.get,origNode=b.cindy.node.request;
 b.cindy.tasks.create=async x=>{hiddenState=x.hidden===true;const t=await origCreate(x);t.hidden=hiddenState;return t;};
 b.cindy.tasks.get=async x=>{const t=await origGet(x);return t?{...t,hidden:hiddenState}:t;};
 b.cindy.tasks.setHidden=async x=>{hiddenState=x.hidden;return {ok:true};};
 b.cindy.tasks.readMessages=async()=>({items:[{id:'m1',role:'assistant',content:'Dispatched worker for audio@v2.',createdAt:1700000000000}]});
 let teamWorkers=[];
 b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,waitingForUser:false,capacity:{hardLimit:4},coordinatorUsage:{tokens:4200,costUSD:0.01},workers:teamWorkers});
 b.cindy.node.request=async x=>{
  if(x.method==='grade'||x.method==='reconcile_result')return {ok:true,result:{status:'graded',score:0.85,scoreExact:'17/20',durationSeconds:34,totalTokens:85000,costUSD:0.25,metrics:[{id:'speedup',label:'Speedup',value:3.4,baseline:1,target:4,unit:'×',direction:'higher',gatePassed:true}]}};
  return origNode(x);
 };
 await b.ui('start-live','start',args);
 const item=b.config.batch.items[0];
 const label='eval-'+item.runId.replaceAll('-','').slice(0,27);
 teamWorkers=[{worker_id:'w1',session_id:'s1',label,status:'done',is_working:false,queued_count:0,model:configuration.model,agent_kind:'codex',effort:configuration.effort,providerId:configuration.provider,fastMode:false,working_dir:item.prepared.workspace,lastTurnEndedAt:1700000034000}];
 await b.ui('grade-poll','query');
 const job=b.replies.find(r=>r.id==='grade-poll').result;
 assert.equal(job.items[0].status,'graded');
 assert.equal(job.items[0].scoreExact,'17/20');
 assert.equal(job.items[0].score,0.85);
 assert.equal(job.items[0].durationSeconds,34);
 assert.equal(job.items[0].metrics[0].id,'speedup');
 await b.ui('inspect','coordinator_inspect');
 const insp=b.replies.find(r=>r.id==='inspect').result;
 assert.equal(insp.hidden,true);assert.equal(insp.canToggleHidden,true);
 assert.equal(insp.workers.length,1);assert.equal(insp.messages.length,1);assert.match(insp.messages[0].text,/Dispatched worker/);
 await b.ui('reveal','coordinator_set_hidden',{hidden:false});
 const rev=b.replies.find(r=>r.id==='reveal').result;
 assert.equal(rev.ok,true);assert.equal(rev.hidden,false);assert.equal(rev.job.coordinator.hidden,false);
});
test('mid-run add creates an independent hidden wave sharing concurrency and stops cleanly across all waves',async()=>{
 const twoModels={ok:true,models:[{id:'test-model',name:'Model A',agent:'codex',providerId:'own-account',providerName:'My account',efforts:['low','high'],defaultEffort:'high'},{id:'model-b',name:'Model B',agent:'codex',providerId:'own-account',providerName:'My account',efforts:['low','high'],defaultEffort:'high'}]};
 const b=bridge({root:'/selected'},twoModels);
 const origNode=b.cindy.node.request,origCreate=b.cindy.tasks.create,origGet=b.cindy.tasks.get,origSend=b.cindy.tasks.send;
 const plansRegistered=new Set(),hiddenByTask=new Map(),teams=new Map(),hiddenCalls=[],stateCalls=[];
 b.cindy.tasks.capabilities=async()=>({operations:['create','send','getRun','setHidden','readMessages'],hiddenTasks:true,createPermissionMode:true,teamWorkerPermissions:true,fullAccessWriteRequest:true});
 b.cindy.tasks.create=async x=>{const t=await origCreate(x);t.hidden=x.hidden===true;if(x.permissionMode)t.permissionMode=x.permissionMode;hiddenByTask.set(t.taskId,t.hidden);teams.set(t.taskId,{leadWorking:false,waitingForUser:false,capacity:{hardLimit:4,remainingSlots:4},coordinatorUsage:{tokens:1000,costUSD:0.01},workers:[]});return t;};
 b.cindy.tasks.get=async x=>{const t=await origGet(x);return t?{...t,hidden:hiddenByTask.get(t.taskId)===true}:t;};
 b.cindy.tasks.setHidden=async x=>{hiddenCalls.push(x);hiddenByTask.set(x.taskId,x.hidden);return {ok:true};};
 b.cindy.tasks.setTeamPlan=async x=>{if(plansRegistered.has(x.taskId))throw Error('IDEMPOTENCY_CONFLICT: Team plan is immutable');plansRegistered.add(x.taskId);b.calls.push({setTeamPlan:x});return {ok:true};};
 b.cindy.tasks.getTeam=async x=>({ok:true,...(teams.get(x.taskId)||{leadWorking:false,workers:[]})});
 b.cindy.tasks.send=async x=>{const run=await origSend(x);run.status='completed';return run;};
 b.cindy.node.request=async x=>{
  if(x.method==='bank')return {ok:true,result:{questions:[{key:'online:fixture:q1@v1'},{key:'online:fixture:q2@v1'}]}};
  if(['online_inspect','online_cached'].includes(x.method))return {ok:true,result:{indexId:'fixture',questions:[{key:'q1@v1',installedKey:'online:fixture:q1@v1'},{key:'q2@v1',installedKey:'online:fixture:q2@v1'}]}};
  if(x.method==='coordinator_state')stateCalls.push(x.params);
  return origNode(x);
 };
 const cfgA={model:'test-model',harness:'codex',provider:'own-account',effort:'high'};
 const cfgB={model:'model-b',harness:'codex',provider:'own-account',effort:'high'};
 await b.ui('start','start',{questions:['online:fixture:q1@v1','online:fixture:q2@v1'],configurations:[cfgA],concurrency:2});
 assert.equal(b.replies.find(r=>r.id==='start').ok,true);
 const t1=b.config.batch.coordinator.taskId;
 const item0=b.config.batch.items[0],lbl0='eval-'+item0.runId.replaceAll('-','').slice(0,27);
 // Wave 0 has 1 active worker (so 1 slot left in batch concurrency limit 2).
 teams.get(t1).workers=[{worker_id:'w0',session_id:'s0',label:lbl0,status:'running',is_working:true,queued_count:0,model:cfgA.model,agent_kind:'codex',effort:cfgA.effort,providerId:cfgA.provider,fastMode:false,permissionMode:'auto',working_dir:item0.prepared.workspace}];
 teams.get(t1).capacity={hardLimit:4,remainingSlots:3};
 stateCalls.length=0;
 // Add Model B mid-run.
 await b.ui('add-b','batch_add_models',{configurations:[cfgB]});
 const added=b.replies.find(r=>r.id==='add-b');
 assert.equal(added.ok,true,added.message);
 assert.equal(added.result.added,2);
 assert.equal(added.result.job.wavesCount,2);
 assert.equal(added.result.job.total,4);
 assert.equal(b.config.batch.waves.length,1);
 const t2=b.config.batch.waves[0].coordinator.taskId;
 assert.notEqual(t2,t1);
 const create2=b.calls.filter(c=>c.create)[1].create;
 assert.equal(create2.hidden,true);
 assert.equal(create2.permissionMode,'auto');
 // Wave 1 coordinator uses Wave 0's active primary model (Model A).
 assert.equal(create2.route.model,cfgA.model);
 // Wave 0's frozen plan was never re-registered; Wave 1 got its own immutable plan.
 assert.deepEqual(b.calls.filter(c=>c.setTeamPlan).map(c=>c.setTeamPlan.taskId),[t1,t2]);
 // Shared batch concurrency (limit=2, 1 active => at most 1 new assignment total across both waves).
 assert.ok(stateCalls.reduce((n,s)=>n+s.assignments.length,0)<=1);
 // Inspector aggregates workers and coordinator usage across both waves.
 await b.ui('insp','coordinator_inspect');
 const insp=b.replies.find(r=>r.id==='insp').result;
 assert.equal(insp.wavesCount,2);assert.equal(insp.workers.length,1);assert.equal(insp.coordinatorUsage.tokens,2000);assert.equal(insp.coordinatorUsage.costUSD,0.02);
 // Toggling hidden updates both wave coordinators.
 await b.ui('unhide','coordinator_set_hidden',{hidden:false});
 assert.deepEqual(hiddenCalls.map(x=>[x.taskId,x.hidden]),[[t1,false],[t2,false]]);
 // Cancelling stops both waves cleanly once their workers end.
 await b.ui('stop','cancel');
 await b.ui('stop-tick','query');
 const stopSends=b.calls.filter(c=>c.send&&String(c.send.requestKey).endsWith(':stop')).map(c=>c.send.taskId);
 assert.deepEqual(stopSends,[t1,t2]);
 assert.equal(b.config.batch.status,'stopping');
 teams.get(t1).workers=[];
 await b.ui('stop-done','query');
 assert.equal(b.config.batch.status,'cancelled');
});
test('concurrent removals and polling share the batch queue without blocking stop',{timeout:2000},async()=>{
 const b=bridge(),low={...configuration,effort:'low'};
 await b.ui('start','start',{...args,configurations:[configuration,low]});
 assert.equal(b.replies.find(r=>r.id==='start').ok,true);
 const writeStarted=Promise.withResolvers(),releaseWrite=Promise.withResolvers(),library=b.cindy.library;
 b.cindy.library=async x=>{
  if(x.op==='write'){b.cindy.library=library;writeStarted.resolve();await releaseWrite.promise;}
  return library(x);
 };
 const first=b.ui('remove-first','batch_remove_config',configuration);
 await writeStarted.promise;
 const second=b.ui('remove-second','batch_remove_config',low),poll=b.ui('poll','query');
 await new Promise(resolve=>setImmediate(resolve));
 releaseWrite.resolve();
 await Promise.all([first,second,poll]);
 for(const id of ['remove-first','remove-second','poll'])assert.equal(b.replies.find(r=>r.id===id)?.ok,true,id);
 assert.equal(b.config.batch.items.filter(x=>x.status==='cancelled'&&x.removedByUser).length,2);
 await b.ui('stop','cancel');
 await b.ui('stop-poll','query');
 assert.ok(b.calls.some(c=>c.send?.requestKey?.endsWith(':stop')));
});
for(const pause of ['confirmation','authorization','permission'])test('paused wave still counts its live Worker: '+pause,async()=>{
 const b=bridge(),low={...configuration,effort:'low'};
 await b.ui('start','start',{...args,concurrency:1});
 assert.equal(b.replies.find(r=>r.id==='start').ok,true);
 const {coordinator,items}=b.config.batch,taskId=coordinator.taskId;
 const worker={worker_id:'active',session_id:'answer',label:'eval-'+items[0].runId.replaceAll('-','').slice(0,27),status:'running',is_working:true};
 const get=b.cindy.tasks.get;
 if(pause==='permission')b.cindy.tasks.get=async x=>({...await get(x),...(x.taskId===taskId?{permissionMode:'default'}:{})});
 if(pause==='authorization')b.cindy.tasks.readMessages=async x=>({items:x.taskId===taskId?[{role:'tool_result',createdAt:Date.now(),content:'<tool_use_error>user rejected MCP tool call</tool_use_error>'}]:[]});
 let workers=[worker];
 b.cindy.tasks.getTeam=async x=>({ok:true,leadWorking:false,waitingForUser:x.taskId===taskId&&pause==='confirmation',capacity:{hardLimit:4,remainingSlots:4},workers:x.taskId===taskId?workers:[]});
 const appendedSchedules=()=>b.calls.filter(c=>c.method==='coordinator_state'&&c.params.id.endsWith('-w1'));
 await b.ui('add','batch_add_models',{configurations:[low]});
 assert.equal(b.replies.find(r=>r.id==='add').ok,true);
 assert.equal(appendedSchedules().at(-1)?.params.assignments.length,0);
 if(pause!=='authorization'){
  workers=[];
  await b.ui('released','query');
  assert.equal(appendedSchedules().at(-1)?.params.assignments.length,1);
 }
});
test('mid-run add before Wave 0 freezes its plan appends directly to Wave 0',async()=>{
 const twoModels={ok:true,models:[{id:'test-model',name:'Model A',agent:'codex',providerId:'own-account',providerName:'My account',efforts:['low','high'],defaultEffort:'high'},{id:'model-b',name:'Model B',agent:'codex',providerId:'own-account',providerName:'My account',efforts:['low','high'],defaultEffort:'high'}]};
 const b=bridge({root:'/selected'},twoModels);
 const origCreate=b.cindy.tasks.create;
 b.cindy.tasks.create=async x=>{const t=await origCreate(x);t.permissionMode='readonly';return t;};
 const cfgA={model:'test-model',harness:'codex',provider:'own-account',effort:'high'};
 const cfgB={model:'model-b',harness:'codex',provider:'own-account',effort:'high'};
 await b.ui('start','start',{questions:['audio@v2'],configurations:[cfgA]});
 assert.equal(b.config.batch.phase,'permission');
 await b.ui('add-early','batch_add_models',{configurations:[cfgB]});
 const res=b.replies.find(r=>r.id==='add-early');
 assert.equal(res.ok,true,res.message);
 assert.equal(b.config.batch.waves,undefined);
 assert.equal(b.config.batch.items.length,2);
 assert.equal(b.calls.filter(c=>c.create).length,1);
 // Removing both while still in permission phase cleanly cancels the batch.
 for(const cfg of [cfgA,cfgB]){
  const key=JSON.stringify([cfg.model,cfg.harness,cfg.provider,cfg.effort,'','']);
  await b.ui('rm-'+cfg.model,'batch_remove_config',{configKey:key});
 }
 assert.equal(b.config.batch.status,'cancelled');
 assert.match(b.config.batch.message,/已移除全部待测模型/);
});
test('mid-run remove preserves graded scores, stops running workers without grading, and re-add only runs missing questions',async()=>{
 const twoModels={ok:true,models:[{id:'test-model',name:'Model A',agent:'codex',providerId:'own-account',providerName:'My account',efforts:['low','high'],defaultEffort:'high'},{id:'model-b',name:'Model B',agent:'codex',providerId:'own-account',providerName:'My account',efforts:['low','high'],defaultEffort:'high'}]};
 const b=bridge({root:'/selected'},twoModels);
 const origNode=b.cindy.node.request,origSend=b.cindy.tasks.send;
 const workersByTask=new Map(),gradedRuns=[];let sendBusyOnce=true;
 b.cindy.tasks.capabilities=async()=>({operations:['create','send','getRun'],createPermissionMode:true});
 b.cindy.tasks.getTeam=async x=>({ok:true,leadWorking:false,waitingForUser:false,capacity:{hardLimit:4,remainingSlots:4},workers:workersByTask.get(x.taskId)||[]});
 b.cindy.tasks.send=async x=>{
  if(String(x.requestKey).includes(':cancel-models-')&&sendBusyOnce){sendBusyOnce=false;const e=Error('busy');e.code='TASK_BUSY';throw e;}
  const r=await origSend(x);r.status='completed';return r;
 };
 b.cindy.node.request=async x=>{
  if(x.method==='bank')return {ok:true,result:{questions:[{key:'online:fixture:q1@v1'},{key:'online:fixture:q2@v1'},{key:'online:fixture:q3@v1'}]}};
  if(['online_inspect','online_cached'].includes(x.method))return {ok:true,result:{indexId:'fixture',questions:[{key:'q1@v1',installedKey:'online:fixture:q1@v1'},{key:'q2@v1',installedKey:'online:fixture:q2@v1'},{key:'q3@v1',installedKey:'online:fixture:q3@v1'}]}};
  if(x.method==='grade'){gradedRuns.push(x.params.runId);return {ok:true,result:{status:'graded',score:0.9,scoreExact:'9/10'}};}
  return origNode(x);
 };
 const cfgA={model:'test-model',harness:'codex',provider:'own-account',effort:'high'};
 const cfgB={model:'model-b',harness:'codex',provider:'own-account',effort:'high'};
 const keyB=JSON.stringify([cfgB.model,cfgB.harness,cfgB.provider,cfgB.effort,'','']);
 await b.ui('start','start',{questions:['online:fixture:q1@v1','online:fixture:q2@v1','online:fixture:q3@v1'],configurations:[cfgA,cfgB]});
 const t1=b.config.batch.coordinator.taskId;
 const bItems=b.config.batch.items.filter(x=>x.config.model==='model-b');
 const lbl=(it)=>'eval-'+it.runId.replaceAll('-','').slice(0,27);
 // Mark q1 for Model B as done (to be graded) and q2 for Model B as running; q3 stays pending.
 workersByTask.set(t1,[
  {worker_id:'wb1',session_id:'sb1',label:lbl(bItems[0]),status:'done',is_working:false,queued_count:0,model:cfgB.model,agent_kind:'codex',effort:cfgB.effort,providerId:cfgB.provider,fastMode:false,working_dir:bItems[0].prepared.workspace,lastTurnEndedAt:1700000010000},
  {worker_id:'wb2',session_id:'sb2',label:lbl(bItems[1]),status:'running',is_working:true,queued_count:0,model:cfgB.model,agent_kind:'codex',effort:cfgB.effort,providerId:cfgB.provider,fastMode:false,working_dir:bItems[1].prepared.workspace},
 ]);
 await b.ui('tick1','query');
 assert.equal(b.config.batch.items.find(x=>x.runId===bItems[0].runId).status,'graded');
 assert.equal(b.config.batch.items.find(x=>x.runId===bItems[1].runId).status,'running');
 // Remove Model B mid-run (first send hits TASK_BUSY, handled without blocking; next poll delivers cancel-models-1 once).
 await b.ui('rm-b','batch_remove_config',{configKey:keyB});
 const rm=b.replies.find(r=>r.id==='rm-b');
 assert.equal(rm.ok,true,rm.message);
 assert.equal(rm.result.cancelled,1);
 assert.equal(rm.result.stopping,1);
 // Graded q1 preserved; pending q3 cancelled immediately; running q2 marked cancelRequested.
 assert.equal(b.config.batch.items.find(x=>x.runId===bItems[0].runId).status,'graded');
 assert.equal(b.config.batch.items.find(x=>x.runId===bItems[1].runId).cancelRequested,true);
 assert.equal(b.config.batch.items.find(x=>x.runId===bItems[2].runId).status,'cancelled');
 assert.equal(b.config.batch.phase,'answering');
 // Next poll delivers exactly one cancel-models-1 stop instruction for q2 only.
 await b.ui('tick2','query');
 await b.ui('tick3','query');
 const cancelSends=b.calls.filter(c=>c.send&&String(c.send.requestKey).includes(':cancel-models-'));
 assert.equal(cancelSends.length,1);
 assert.ok(cancelSends[0].send.text.includes(lbl(bItems[1])));
 // Worker wb2 stops (even with status:'done') -> settled as cancelled, NOT graded, slot released.
 workersByTask.set(t1,[{worker_id:'wb2',session_id:'sb2',label:lbl(bItems[1]),status:'done',is_working:false,queued_count:0,model:cfgB.model,agent_kind:'codex',effort:cfgB.effort,providerId:cfgB.provider,fastMode:false,working_dir:bItems[1].prepared.workspace,lastTurnEndedAt:1700000020000}]);
 await b.ui('tick4','query');
 assert.equal(b.config.batch.items.find(x=>x.runId===bItems[1].runId).status,'cancelled');
 assert.equal(gradedRuns.includes(bItems[1].runId),false);
 assert.ok(b.calls.some(c=>c.releaseWorker?.workerId==='wb2'));
 // Re-adding Model B only adds the 2 missing questions (q2, q3), skipping already-graded q1!
 await b.ui('readd-b','batch_add_models',{configurations:[cfgB]});
 const readd=b.replies.find(r=>r.id==='readd-b');
 assert.equal(readd.ok,true,readd.message);
 assert.equal(readd.result.added,2);
 const wave1Items=b.config.batch.items.filter(x=>x.waveId);
 assert.deepEqual(wave1Items.map(x=>x.question).sort(),['online:fixture:q2@v1','online:fixture:q3@v1']);
 // Adding an already-active configuration is rejected cleanly.
 await b.ui('dup-b','batch_add_models',{configurations:[cfgB]});
 assert.equal(b.replies.find(r=>r.id==='dup-b').ok,false);
 assert.match(b.replies.find(r=>r.id==='dup-b').message,/均已在当前评测中/);
});
test('mid-run add/remove reject non-running batches and enforce the 200-answer cap',async()=>{
 const twoModels={ok:true,models:[{id:'test-model',name:'Model A',agent:'codex',providerId:'own-account',providerName:'My account',efforts:['low','high'],defaultEffort:'high'},{id:'model-b',name:'Model B',agent:'codex',providerId:'own-account',providerName:'My account',efforts:['low','high'],defaultEffort:'high'}]};
 const cfgA={model:'test-model',harness:'codex',provider:'own-account',effort:'high'};
 const cfgB={model:'model-b',harness:'codex',provider:'own-account',effort:'high'};
 const doneBatch=bridge({root:'/selected',batch:{id:'done',mode:'coordinator',status:'completed',items:[{runId:'r1',question:'audio@v2',config:cfgA,status:'graded'}]}},twoModels);
 await doneBatch.ui('add-done','batch_add_models',{configurations:[cfgB]});
 assert.equal(doneBatch.replies.find(r=>r.id==='add-done').ok,false);
 await doneBatch.ui('rm-done','batch_remove_config',{configKey:JSON.stringify([cfgA.model,cfgA.harness,cfgA.provider,cfgA.effort,'',''])});
 assert.equal(doneBatch.replies.find(r=>r.id==='rm-done').ok,false);
 // 200-item cap: 150 active questions + adding a second model (150 more = 300 > 200) must reject.
 const items150=Array.from({length:150},(_,i)=>({runId:'r'+i,question:'q'+i+'@v1',config:cfgA,status:'pending'}));
 const capBatch=bridge({root:'/selected',batch:{id:'big',mode:'coordinator',status:'running',items:items150}},twoModels);
 await capBatch.ui('add-cap','batch_add_models',{configurations:[cfgB]});
 assert.equal(capBatch.replies.find(r=>r.id==='add-cap').ok,false);
 assert.match(capBatch.replies.find(r=>r.id==='add-cap').message,/200/);
});
test('coordinator_open calls cindy.tasks.open, inspect hides tool_result JSON, ACP default effort matches resolved effort, and failed runs skip reconcile_result',async()=>{
 const acpCatalog={ok:true,models:[{id:'gemini-4-neon',name:'Gemini 4 Neon',agent:'acp',providerId:'acp-plugin:antigravity:agy',providerName:'Antigravity',harnessName:'Antigravity',efforts:['default'],defaultEffort:'default'}]};
 const b=bridge({root:'/selected'},acpCatalog);
 const opened=[],reconciled=[];
 b.cindy.tasks.capabilities=async()=>({operations:['create','send','getRun','setHidden','open','readMessages'],hiddenTasks:true});
 b.cindy.tasks.open=async x=>{opened.push(x);return {opened:true,taskId:x.taskId};};
 b.cindy.tasks.readMessages=async()=>({items:[{id:'m0',role:'tool_result',content:'{"assignments":[],"active":[{"label":"eval-1"}]}',createdAt:1700000001000},{id:'m1',role:'assistant',content:'Dispatched ACP worker.',createdAt:1700000002000}]});
 let teamWorkers=[];
 b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,waitingForUser:false,capacity:{hardLimit:4},coordinatorUsage:{tokens:100,costUSD:null},workers:teamWorkers});
 const origNode=b.cindy.node.request;
 b.cindy.node.request=async x=>{
  if(x.method==='bank')return {ok:true,result:{questions:[{key:'online:fixture:q1@v1'},{key:'online:fixture:q2@v1'}]}};
  if(['online_inspect','online_cached'].includes(x.method))return {ok:true,result:{indexId:'fixture',questions:[{key:'q1@v1',installedKey:'online:fixture:q1@v1'},{key:'q2@v1',installedKey:'online:fixture:q2@v1'}]}};
  if(x.method==='grade')return {ok:true,result:{status:'graded',score:0.9,scoreExact:'9/10',durationSeconds:20}};
  if(x.method==='record_failure')return {ok:true,result:{status:'failed',reason:x.params.reason}};
  if(x.method==='reconcile_result'){reconciled.push(x.params.runId);return {ok:true,result:{status:'graded',score:0.9,scoreExact:'9/10'}};}
  return origNode(x);
 };
 await b.ui('st','status');
 assert.equal(b.replies.find(r=>r.id==='st').result.canOpenTask,true);
 const acpCfg={model:'gemini-4-neon',harness:'acp',provider:'acp-plugin:antigravity:agy',effort:'default'};
 await b.ui('start-acp','start',{questions:['online:fixture:q1@v1','online:fixture:q2@v1'],configurations:[acpCfg]});
 const [item1,item2]=b.config.batch.items;
 const lbl=x=>'eval-'+x.runId.replaceAll('-','').slice(0,27);
 // Worker 1 is still running; inspector must report hasActiveWorkers=true and filter raw tool_result JSON.
 teamWorkers=[{worker_id:'w1',session_id:'s1',label:lbl(item1),status:'running',is_working:true,queued_count:0,model:acpCfg.model,agent_kind:'acp',effort:'high',providerId:acpCfg.provider,fastMode:false,working_dir:item1.prepared.workspace}];
 await b.ui('insp-acp','coordinator_inspect');
 const insp=b.replies.find(r=>r.id==='insp-acp').result;
 assert.equal(insp.hasActiveWorkers,true);
 assert.equal(insp.canOpenTask,true);
 assert.deepEqual(Array.from(insp.messages,m=>m.id),['m1']);
 // coordinator_open navigates directly to the coordinator task via cindy.tasks.open.
 await b.ui('open-coord','coordinator_open');
 assert.equal(b.replies.find(r=>r.id==='open-coord').result.opened,true);
 assert.deepEqual(opened.map(x=>x.taskId),[b.config.batch.coordinator.taskId]);
 // Worker 1 finishes with engine-resolved effort 'high' -> accepted for ACP 'default' effort and graded!
 // Worker 2 finishes with mismatched working_dir -> blocked + record_failure -> must NOT invoke reconcile_result (no result.json ENOENT).
 teamWorkers=[
  {worker_id:'w1',session_id:'s1',label:lbl(item1),status:'done',is_working:false,queued_count:0,model:acpCfg.model,agent_kind:'acp',effort:'high',providerId:acpCfg.provider,fastMode:false,working_dir:item1.prepared.workspace,lastTurnEndedAt:1700000010000},
  {worker_id:'w2',session_id:'s2',label:lbl(item2),status:'done',is_working:false,queued_count:0,model:acpCfg.model,agent_kind:'acp',effort:'high',providerId:acpCfg.provider,fastMode:false,working_dir:'/wrong/dir',lastTurnEndedAt:1700000011000},
 ];
 await b.ui('poll-1','query');
 await b.ui('poll-2','query');
 assert.equal(b.config.batch.items[0].status,'graded');
 assert.equal(b.config.batch.items[1].status,'blocked');
 assert.equal(b.config.batch.items[1].qualityReviewError,undefined);
 assert.deepEqual(reconciled,[item1.runId]);
});
test('claude-code agent_kind matches cc route, clears stale error when running, and auto-recovers needs_attention batches',async()=>{
 const ccCatalog={ok:true,models:[{id:'claude-opus-5-5',name:'Opus 5.5',agent:'claude-code',providerId:'anthropic',providerName:'Anthropic',efforts:['medium','high'],defaultEffort:'medium'}]};
 const cfg={model:'claude-opus-5-5',harness:'claude-code',provider:'anthropic',effort:'medium'};
 const b=bridge({root:'/selected',batch:{id:'recover-cc',mode:'coordinator',status:'needs_attention',phase:'blocked',permissionMode:'bypassPermissions',permissionPinned:true,coordinator:{taskId:'t-cc',workingDir:'/coord',revision:1,status:'active',permissionMode:'bypassPermissions'},team:'team-cc',plan:{path:'/coord/plan.json',prompt:'go'},registeredPlan:2,controlRun:{runId:'run-1',taskId:'t-cc'},schedulerVersion:2,items:[
  {runId:'r-done',question:'q1@v1',config:cfg,permissionMode:'bypassPermissions',prepared:{workspace:'/coord/eval-runs/r-done',prompt:'p'},status:'blocked',error:'Worker 实际配置或目录不匹配，未计分',qualityReviewError:'ENOENT',released:true,workerId:'w1',taskId:'s1',terminalReceipt:{workerId:'w1',sessionId:'s1',completedAt:1700000010000,status:'done',acceptedConfig:{model:'claude-opus-5-5',agentKind:'claude-code',effort:'medium',providerId:'anthropic',fastMode:false,permissionMode:'bypassPermissions'},workingDir:'/coord/eval-runs/r-done'}},
  {runId:'r-live',question:'q2@v1',config:cfg,permissionMode:'bypassPermissions',prepared:{workspace:'/coord/eval-runs/r-live',prompt:'p'},status:'blocked',error:'Worker 实际配置或目录不匹配，未计分',workerId:'w2',taskId:'s2'},
 ]}},ccCatalog);
 b.cindy.tasks.get=async()=>({taskId:'t-cc',workingDir:'/coord',revision:1,status:'active',permissionMode:'bypassPermissions'});
 b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,waitingForUser:false,capacity:{hardLimit:4,remainingSlots:3},workers:[
  {worker_id:'w2',session_id:'s2',label:'eval-rlive',status:'running',is_working:true,queued_count:0,model:'claude-opus-5-5',agent_kind:'claude-code',effort:'medium',providerId:'anthropic',fastMode:false,permissionMode:'bypassPermissions',working_dir:'/coord/eval-runs/r-live'},
 ]});
 const origNode=b.cindy.node.request;
 b.cindy.node.request=async x=>{
  if(x.method==='grade'||x.method==='reconcile_result')return {ok:true,result:{status:'graded',score:0.95,scoreExact:'19/20',durationSeconds:30}};
  return origNode(x);
 };
 await b.ui('recover','query');
 assert.equal(b.config.batch.status,'running');
 assert.equal(b.config.batch.items[0].status,'graded');
 assert.equal(b.config.batch.items[0].error,undefined);
 assert.equal(b.config.batch.items[0].qualityReviewError,undefined);
 assert.equal(b.config.batch.items[1].status,'running');
 assert.equal(b.config.batch.items[1].error,undefined);
});
test('timing-sensitive perf questions defer grading until CPU is idle while freeing slots and grading deterministic questions immediately',async()=>{
 const b=bridge({root:'/selected'});
 const origNode=b.cindy.node.request;
 const gradedCalls=[],stateCalls=[];
 let messageReads=0;
 let teamWorkers=[];
 b.cindy.tasks.capabilities=async()=>({operations:['create','send','getRun','readMessages']});
 b.cindy.tasks.readMessages=async({taskId})=>{
  if(taskId!=='s-perf')return {items:[]};
  if(++messageReads===1)throw Error('temporary read failure');
  return {items:[{role:'assistant',createdAt:1700000000000,content:'started'},{role:'user',createdAt:1700000009000,content:'The previous turn was interrupted because the app exited mid-run'}]};
 };
 b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,waitingForUser:false,capacity:{hardLimit:4,remainingSlots:2},workers:teamWorkers});
 b.cindy.node.request=async x=>{
  if(x.method==='bank')return {ok:true,result:{questions:[{key:'online:fixture:perf-jsonl-hotpaths@v2'},{key:'online:fixture:perf-github-api-budget@v2'},{key:'online:fixture:opt-cshare-compression@v2'}]}};
  if(['online_inspect','online_cached'].includes(x.method))return {ok:true,result:{indexId:'fixture',questions:[{key:'perf-jsonl-hotpaths@v2',installedKey:'online:fixture:perf-jsonl-hotpaths@v2'},{key:'perf-github-api-budget@v2',installedKey:'online:fixture:perf-github-api-budget@v2'},{key:'opt-cshare-compression@v2',installedKey:'online:fixture:opt-cshare-compression@v2'}]}};
  if(x.method==='coordinator_state'){stateCalls.push(x.params);return origNode(x);}
  if(x.method==='grade'||x.method==='reconcile_result'){
   if(x.method==='grade'){
    gradedCalls.push(x.params.runId);
    if(x.params.receipt.sessionId==='s-perf')assert.deepEqual(plain(x.params.receipt.interruptions),{count:1,gapSeconds:9});
   }
   return {ok:true,result:{status:'graded',score:0.9,scoreExact:'9/10',durationSeconds:25,totalTokens:12000}};
  }
  return origNode(x);
 };
 await b.ui('start-perf','start',{questions:['online:fixture:perf-jsonl-hotpaths@v2','online:fixture:perf-github-api-budget@v2','online:fixture:opt-cshare-compression@v2'],configurations:[configuration]});
 const [itPerf,itBudget,itOpt]=b.config.batch.items;
 const lbl=x=>'eval-'+x.runId.replaceAll('-','').slice(0,27);
 // Timing-sensitive perf-jsonl-hotpaths AND deterministic perf-github-api-budget finish while opt-cshare-compression is still running.
 teamWorkers=[
  {worker_id:'w-perf',session_id:'s-perf',label:lbl(itPerf),status:'done',is_working:false,queued_count:0,model:configuration.model,agent_kind:'codex',effort:configuration.effort,providerId:configuration.provider,fastMode:false,working_dir:itPerf.prepared.workspace,lastTurnEndedAt:1700000010000},
  {worker_id:'w-budget',session_id:'s-budget',label:lbl(itBudget),status:'done',is_working:false,queued_count:0,model:configuration.model,agent_kind:'codex',effort:configuration.effort,providerId:configuration.provider,fastMode:false,working_dir:itBudget.prepared.workspace,lastTurnEndedAt:1700000011000},
  {worker_id:'w-opt',session_id:'s-opt',label:lbl(itOpt),status:'running',is_working:true,queued_count:0,model:configuration.model,agent_kind:'codex',effort:configuration.effort,providerId:configuration.provider,fastMode:false,working_dir:itOpt.prepared.workspace},
 ];
 await b.ui('tick-busy','query');
 const busyJob=b.replies.find(r=>r.id==='tick-busy').result;
 // Deterministic perf-github-api-budget graded immediately; timing-sensitive perf-jsonl-hotpaths deferred + slot released immediately.
 assert.deepEqual(gradedCalls,[itBudget.runId]);
 assert.equal(b.config.batch.items[0].status,'completed');
 assert.equal(b.config.batch.items[0].deferredTimingGrade,true);
 assert.equal(b.config.batch.items[0].released,true);
 assert.equal(b.config.batch.items[0].interruptionsChecked,undefined);
 assert.equal(busyJob.items[0].deferredTimingGrade,true);
 assert.equal(b.config.batch.items[1].status,'graded');
 assert.ok(b.calls.some(c=>c.releaseWorker?.workerId==='w-perf'));
 // Deferred item is recorded in coordinator_state.settled so the coordinator never re-dispatches it.
 assert.ok(stateCalls.at(-1).settled.some(s=>s.label===lbl(itPerf)));
 // Once opt-cshare-compression finishes (totalActive === 0), both opt and deferred perf grade serially on an idle CPU!
 teamWorkers=[
  {worker_id:'w-opt',session_id:'s-opt',label:lbl(itOpt),status:'done',is_working:false,queued_count:0,model:configuration.model,agent_kind:'codex',effort:configuration.effort,providerId:configuration.provider,fastMode:false,working_dir:itOpt.prepared.workspace,lastTurnEndedAt:1700000020000},
 ];
 await b.ui('tick-idle','query');
 const doneJob=b.replies.find(r=>r.id==='tick-idle').result;
 assert.deepEqual(gradedCalls,[itBudget.runId,itOpt.runId,itPerf.runId]);
 assert.equal(messageReads,2);
 assert.equal(b.config.batch.items[0].interruptionsChecked,true);
 assert.equal(doneJob.status,'completed');
 assert.equal(doneJob.items.every(x=>x.status==='graded'),true);
 assert.equal(b.config.batch.items[0].deferredTimingGrade,undefined);
 assert.equal(b.config.batch.items[0].waitReason,undefined);
});
for(const mode of ['stop','remove'])test('released timing submission survives '+mode+' and can still be graded',async()=>{
 const question='online:fixture:perf-jsonl-hotpaths@v2';
 const workspace='/coord/eval-runs/submitted';
 const b=bridge({root:'/selected',batch:{id:'retained',mode:'coordinator',status:'running',phase:'answering',permissionMode:'auto',...(mode==='stop'?{status:'stopping',stopRequestedAt:1}:{}),
  coordinator:{taskId:'coord',workingDir:'/coord',revision:1,permissionMode:'auto'},team:'team',plan:{path:'/coord/plan.json',prompt:'go'},registeredPlan:2,schedulerVersion:2,controlRun:{runId:'control',taskId:'coord'},
  items:[{runId:'submitted',question,config:configuration,status:'completed',released:true,deferredTimingGrade:true,workerId:'worker',taskId:'answer',prepared:{workspace,prompt:'go'},
   terminalReceipt:{status:'done',sessionId:'answer',workerId:'worker',completedAt:1700000010000,workingDir:workspace,acceptedConfig:{model:configuration.model,agentKind:configuration.harness,providerId:configuration.provider,effort:configuration.effort,fastMode:false}}},
   {runId:'unstarted',question:'audio@v2',config:configuration,status:'pending'}]}});
 const receipt=plain(b.config.batch.items[0].terminalReceipt),request=b.cindy.node.request;
 let gradeCalls=0;
 b.cindy.tasks.get=async()=>({taskId:'coord',workingDir:'/coord',revision:1,status:'active',permissionMode:'auto'});
 b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,workers:[],capacity:{hardLimit:4,remainingSlots:4}});
 b.cindy.tasks.send=async()=>({runId:'stop-run',taskId:'coord',status:'completed'});
 b.cindy.tasks.getRun=async()=>({runId:'stop-run',taskId:'coord',status:'completed'});
 b.cindy.node.request=async x=>{
  if(x.method==='grade'){
   assert.equal(x.params.runId,'submitted');
   if(++gradeCalls===1)throw Error('临时评分失败');
   return {ok:true,result:{status:'graded',score:1}};
  }
  if(x.method==='reconcile_result')return {ok:true,result:{status:'graded',score:1}};
  return request(x);
 };
 await b.ui('change',mode==='stop'?'query':'batch_remove_config',mode==='stop'?{}:configuration);
 const reply=b.replies.find(r=>r.id==='change');
 assert.equal(reply.ok,true,reply.message);
 if(mode==='remove')assert.equal(reply.result.cancelled,1);
 assert.equal(b.config.batch.items[0].status,'blocked');
 assert.equal(b.config.batch.items[0].deferredTimingGrade,true);
 assert.deepEqual(b.config.batch.items[0].terminalReceipt,receipt);
 assert.equal(gradeCalls,1);
 if(mode==='stop'){
  assert.equal(b.config.batch.status,'stopping');
  assert.equal(b.config.batch.phase,'blocked');
 }
 await b.ui('retry','query');
 assert.equal(gradeCalls,2);
 assert.equal(b.config.batch.items[0].status,'graded');
 assert.equal(b.config.batch.items[0].deferredTimingGrade,undefined);
 assert.equal(b.config.batch.items[0].removedByUser,undefined);
 assert.equal(b.config.batch.items[1].status,'cancelled');
 assert.equal(b.config.batch.status,mode==='stop'?'cancelled':'completed');
});
test('ACP observed effort, app-exit interruption scan, zero-token defense, stale customModels cleanup, and multi-wave coordinator routing',async()=>{
 const acpCatalog={ok:true,models:[
  {id:'gemini-4-neon',name:'Gemini 4 Neon',agent:'acp',providerId:'acp-plugin:antigravity:agy',providerName:'Antigravity',harnessName:'Antigravity',efforts:['default','high'],defaultEffort:'default'},
  {id:'model-b',name:'Model B',agent:'codex',providerId:'own-account',providerName:'My account',efforts:['high'],defaultEffort:'high'},
 ]};
 const b=bridge({root:'/selected',customModels:[
  {model:'gemini-4-neon',label:'gemini-4-neon',harness:'acp',provider:'acp-plugin:antigravity:agy',providerLabel:'_root__antigravity / agy',efforts:['default'],defaultEffort:'default',custom:true},
  {model:'unlisted-acp',label:'Unlisted ACP',harness:'acp',provider:'acp-plugin:other:cli',providerLabel:'other / cli',efforts:['default'],defaultEffort:'default',custom:true},
 ]},acpCatalog);
 const opened=[],gradeReceipts=[];
 const teams=new Map(),origCreate=b.cindy.tasks.create,origSend=b.cindy.tasks.send,origNode=b.cindy.node.request;
 b.cindy.tasks.capabilities=async()=>({operations:['create','send','getRun','setHidden','open','readMessages'],hiddenTasks:true,createPermissionMode:true});
 b.cindy.tasks.open=async x=>{opened.push(x);return {opened:true,taskId:x.taskId};};
 b.cindy.tasks.create=async x=>{const t=await origCreate(x);teams.set(t.taskId,{leadWorking:false,waitingForUser:false,capacity:{hardLimit:4,remainingSlots:4},coordinatorUsage:{tokens:0,costUSD:null},workers:[]});return t;};
 b.cindy.tasks.send=async x=>{const r=await origSend(x);r.status='completed';return r;};
 b.cindy.tasks.getTeam=async x=>({ok:true,...(teams.get(x.taskId)||{leadWorking:false,waitingForUser:false,workers:[]})});
 b.cindy.tasks.readMessages=async x=>{
  if(x.taskId==='s-acp-1')return {items:[
   {id:'u1',role:'user',content:'Start task',createdAt:1700000000000},
   {id:'a1',role:'assistant',content:'Working...',createdAt:1700000010000},
   {id:'u2',role:'user',content:'[UI_ACTION_TRIGGER] The previous turn was interrupted because the app exited mid-run. Continue.',createdAt:1700000310000},
  ]};
  return {items:[]};
 };
 b.cindy.node.request=async x=>{
  if(x.method==='bank')return {ok:true,result:{questions:[{key:'online:fixture:opt-demo@v1'}]}};
  if(['online_inspect','online_cached'].includes(x.method))return {ok:true,result:{indexId:'fixture',questions:[{key:'opt-demo@v1',installedKey:'online:fixture:opt-demo@v1'}]}};
  if(x.method==='grade'){
   gradeReceipts.push(x.params.receipt);
   return {ok:true,result:{status:'graded',score:0.8,scoreExact:'4/5',durationSeconds:350,totalTokens:null,executedEffort:x.params.receipt.acceptedConfig?.effort,interrupted:!!x.params.receipt.interruptions?.count,interruptionCount:x.params.receipt.interruptions?.count,interruptedGapSeconds:x.params.receipt.interruptions?.gapSeconds}};
  }
  if(x.method==='reconcile_result'){
   return {ok:true,result:{status:'graded',score:0.8,scoreExact:'4/5',durationSeconds:350,totalTokens:null,executedEffort:x.params.receipt?.acceptedConfig?.effort,interrupted:!!x.params.receipt?.interruptions?.count,interruptionCount:x.params.receipt?.interruptions?.count,interruptedGapSeconds:x.params.receipt?.interruptions?.gapSeconds}};
  }
  return origNode(x);
 };
 // Status self-heals stale customModels now covered by official catalog while preserving unlisted custom models.
 await b.ui('st-prune','status');
 await new Promise(r=>setTimeout(r,20));
 assert.deepEqual((b.config.customModels||[]).map(x=>x.model),['unlisted-acp']);
 const acpCfg={model:'gemini-4-neon',harness:'acp',provider:'acp-plugin:antigravity:agy',effort:'default'};
 const cfgB={model:'model-b',harness:'codex',provider:'own-account',effort:'high'};
 await b.ui('start-acp2','start',{questions:['online:fixture:opt-demo@v1'],configurations:[acpCfg]});
 const t1=b.config.batch.coordinator.taskId,item1=b.config.batch.items[0],lbl1='eval-'+item1.runId.replaceAll('-','').slice(0,27);
 // Add Wave 2 while Wave 1 is running -> exposes coordinators[] for both waves and opens Wave 2 explicitly by taskId.
 teams.get(t1).workers=[{worker_id:'w1',session_id:'s-acp-1',label:lbl1,status:'running',is_working:true,queued_count:0,model:acpCfg.model,agent_kind:'acp',effort:'high',providerId:acpCfg.provider,fastMode:false,working_dir:item1.prepared.workspace}];
 await b.ui('add-w2','batch_add_models',{configurations:[cfgB]});
 const t2=b.config.batch.waves[0].coordinator.taskId;
 const addJob=b.replies.find(r=>r.id==='add-w2').result.job;
 assert.equal(addJob.coordinators.length,2);
 assert.deepEqual(plain(addJob.coordinators.map(c=>c.taskId)),[t1,t2]);
 assert.equal(addJob.coordinatorUsage.tokens,null);
 await b.ui('open-w2','coordinator_open',{taskId:t2});
 assert.deepEqual(opened.map(x=>x.taskId),[t2]);
 // Wave 1 worker finishes with observed effort 'high', tokens: 0, and app-exit interruption.
 teams.get(t1).workers=[{worker_id:'w1',session_id:'s-acp-1',label:lbl1,status:'done',is_working:false,queued_count:0,model:acpCfg.model,agent_kind:'acp',effort:'high',providerId:acpCfg.provider,fastMode:false,working_dir:item1.prepared.workspace,startedAt:1700000000000,lastTurnEndedAt:1700000350000,usage:{tokens:0,costUSD:null}}];
 await b.ui('poll-acp','query');
 const pollJob=b.replies.find(r=>r.id==='poll-acp').result;
 assert.equal(gradeReceipts.length,1);
 assert.equal(gradeReceipts[0].acceptedConfig.effort,'high');
 assert.deepEqual(plain(gradeReceipts[0].interruptions),{count:1,gapSeconds:300});
 assert.equal(pollJob.items[0].executedEffort,'high');
 assert.equal(pollJob.items[0].interrupted,true);
 assert.equal(pollJob.items[0].interruptedGapSeconds,300);
 assert.equal(pollJob.items[0].totalTokens,undefined);
});

test('pinned default catalog resolves unchanged installed questions before online_cached exists and never leaks to custom indexUrl',async()=>{
 const pinnedEntries=[
  {key:'same@v1',title:'Same',revision:'v1',releaseHash:'h-same',distributionHash:'h-same',installedKey:'online:samehash:same@v1'},
  {key:'fresh@v2',title:'Fresh',revision:'v2',releaseHash:'h-fresh',distributionHash:'h-fresh',installedKey:'online:freshhash:fresh@v2'},
 ];
 const installedFromV2=[{key:'online:samehash:same@v1',questionId:'same',revision:'v1',releaseHash:'h-same',distributionHash:'h-same',sourceKey:'src-same',sourceIndexUrl:'https://github.com/makecindy/eval-bank/releases/download/cindy-eval-v2-20261206/index.json'}];
 const b=bridge({root:'/selected'},undefined,[],pinnedEntries),orig=b.cindy.node.request;
 b.cindy.node.request=async x=>x.method==='bank'?{ok:true,result:{questions:installedFromV2}}:x.method==='online_cached'?{ok:true,result:{questions:[]}}:orig(x);
 await b.ui('default-pin','status');
 const qs=b.replies.find(r=>r.id==='default-pin').result.banks[0].questions;
 assert.equal(qs[0].unresolved,false);assert.equal(qs[0].cached,false);assert.equal(qs[0].installedKey,'online:samehash:same@v1');assert.deepEqual(plain(qs[0].sourceKeys),['src-same']);
 assert.equal(qs[1].unresolved,false);assert.equal(qs[1].cached,false);assert.equal(qs[1].installedKey,undefined);assert.deepEqual(plain(qs[1].sourceKeys),[]);
 // Custom indexUrl must NOT inherit built-in default pins when uncached.
 const custom=bridge({root:'/selected',indexUrl:'https://github.com/makecindy/eval-bank/releases/download/custom-v9/index.json'},undefined,[],pinnedEntries),orig2=custom.cindy.node.request;
 custom.cindy.node.request=async x=>x.method==='bank'?{ok:true,result:{questions:installedFromV2}}:x.method==='online_cached'?{ok:true,result:{questions:[]}}:orig2(x);
 await custom.ui('custom-no-pin','status');
 const cqs=custom.replies.find(r=>r.id==='custom-no-pin').result.banks[0].questions;
 assert.equal(cqs[0].unresolved,true);assert.equal(cqs[0].releaseHash,undefined);assert.equal(cqs[0].installedKey,undefined);assert.deepEqual(plain(cqs[0].sourceKeys),[]);
});

test('save_share_image and copy_share_image validate PNG bytes, sanitize filenames, and handle clipboard support cleanly',async()=>{
 const b=bridge({root:'/selected'});
 const libOps=[];
 const origLib=b.cindy.library;
 b.cindy.library=async x=>{
  libOps.push(x);
  if(x.op==='write'&&String(x.path).endsWith('.png'))return {ok:true,path:x.path,bytes:128};
  if(x.op==='saveAs')return {ok:true,cancelled:false,path:x.path,bytes:128};
  if(x.op==='clipboardWrite')return {ok:true,bytes:128};
  return origLib(x);
 };
 const samplePng='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
 // Reject non-PNG payloads
 await b.ui('bad-save','save_share_image',{pngBase64:'not-a-png',name:'evil.png'});
 assert.equal(b.replies.find(r=>r.id==='bad-save').ok,false);
 await b.ui('bad-copy','copy_share_image',{pngBase64:'not-a-png'});
 assert.equal(b.replies.find(r=>r.id==='bad-copy').ok,false);
 // Valid save sanitizes filename and writes base64 PNG + saveAs
 await b.ui('good-save','save_share_image',{pngBase64:samplePng,name:'../Cindy 实战题库 / v3.png'});
 const saveReply=b.replies.find(r=>r.id==='good-save');
 assert.equal(saveReply.ok,true);
 assert.equal(saveReply.result.saved,true);
 assert.doesNotMatch(saveReply.result.name,/\.\.|\/|\\/);
 assert.match(saveReply.result.name,/\.png$/);
 const writeOp=libOps.find(x=>x.op==='write'&&String(x.path).endsWith('.png'));
 assert.equal(writeOp.encoding,'base64');
 assert.equal(writeOp.content,samplePng);
 // Valid clipboard copy delegates to library clipboardWrite
 await b.ui('good-copy','copy_share_image',{pngBase64:samplePng});
 const copyReply=b.replies.find(r=>r.id==='good-copy');
 assert.equal(copyReply.ok,true);
 assert.equal(copyReply.result.copied,true);
 // Unsupported clipboardWrite returns structured fallback signal without throwing
 b.cindy.library=async x=>x.op==='clipboardWrite'?{ok:false,errorCode:'UNSUPPORTED',reason:'IMPLEMENTATION_UNSUPPORTED',message:'unsupported'}:origLib(x);
 await b.ui('unsup-copy','copy_share_image',{pngBase64:samplePng});
 const unsupReply=b.replies.find(r=>r.id==='unsup-copy');
 assert.equal(unsupReply.ok,true);
 assert.equal(unsupReply.result.copied,false);
 assert.equal(unsupReply.result.unsupported,true);
});

test('error worker releases via failedAt on new hosts and never pauses other waves when old hosts reject releaseWorker',async()=>{
 const b=bridge(),low={...configuration,effort:'low'};
 await b.ui('start','start',{questions:['audio@v2'],configurations:[configuration]});
 await b.ui('add','batch_add_models',{configurations:[low]});
 const w0Item=b.config.batch.items[0],w1Item=b.config.batch.items[1];
 const t0=b.config.batch.coordinator.taskId,t1=b.config.batch.waves[0].coordinator.taskId;
 const makeW=(item,overrides)=>({label:'eval-'+item.runId.replaceAll('-','').slice(0,27),worker_id:'w-'+item.runId.slice(0,6),session_id:'s-'+item.runId.slice(0,6),model:item.config.model,agent_kind:'codex',effort:item.config.effort,providerId:'own-account',fastMode:false,working_dir:item.prepared.workspace,status:'done',is_working:false,queued_count:0,completedAt:2000,...overrides});
 // Simulate older Cindy Host: error worker has completedAt=null, lastTurnEndedAt=2500, and releaseWorker rejects with STALE_REVISION.
 let rejectErrorRelease=true,releaseAttempts=0;
 const teams=new Map([
  [t0,{ok:true,leadWorking:false,capacity:{hardLimit:4,remainingSlots:3},workers:[makeW(w0Item,{status:'error',completedAt:null,failedAt:undefined,lastTurnEndedAt:2500})]}],
  [t1,{ok:true,leadWorking:false,capacity:{hardLimit:4,remainingSlots:4},workers:[]}],
 ]);
 b.cindy.tasks.getTeam=async x=>teams.get(x.taskId);
 b.cindy.tasks.releaseWorker=async x=>{
  releaseAttempts++;
  b.calls.push({releaseWorker:x});
  if(rejectErrorRelease&&x.workerId==='w-'+w0Item.runId.slice(0,6)){
   throw Object.assign(new Error('Worker has no matching successful completion'),{code:'STALE_REVISION',retryable:false});
  }
  return {ok:true};
 };
 // Poll 1: Wave 0 error worker hits STALE_REVISION on releaseWorker; must NOT pause the whole batch and must still dispatch Wave 1.
 await b.ui('poll-old-host','query');
 assert.notEqual(b.config.batch.phase,'blocked');
 assert.equal(b.config.batch.items[0].status,'blocked');
 assert.equal(b.config.batch.items[0].result?.status,'failed');
 assert.equal(b.config.batch.items[0].released,undefined);
 assert.equal(b.config.batch.items[0].releaseRejectedAt,2500);
 assert.equal(releaseAttempts,1);
 assert.equal(b.calls.filter(c=>c.method==='coordinator_state'&&c.params.id.endsWith('-w1')).at(-1)?.params.assignments.length,1);
 // Poll 2: Wave 1 completes while Wave 0 error worker stays unreleasable on old Host; Wave 1 grades and releases, no redundant release spam on Wave 0, batch finishes into needs_attention.
 teams.set(t1,{ok:true,leadWorking:false,capacity:{hardLimit:4,remainingSlots:3},workers:[makeW(w1Item,{status:'done',completedAt:3000,lastTurnEndedAt:3000})]});
 await b.ui('poll-w1-done','query');
 assert.equal(b.config.batch.items[1].status,'graded');
 assert.equal(b.config.batch.items[1].released,true);
 assert.equal(b.config.batch.status,'needs_attention');
 assert.equal(b.config.batch.phase,'blocked');
 assert.equal(b.config.batch.message,'部分作答受阻，已有成绩已保存。');
 assert.equal(releaseAttempts,2);
 // Now simulate upgraded Cindy Host exposing failedAt and accepting releaseWorker; resume_coordination clears releaseRejectedAt and releases Wave 0.
 rejectErrorRelease=false;
 teams.set(t0,{ok:true,leadWorking:false,capacity:{hardLimit:4,remainingSlots:3},workers:[makeW(w0Item,{status:'error',completedAt:null,failedAt:2500,lastTurnEndedAt:2500})]});
 await b.ui('resume-after-upgrade','resume_coordination');
 assert.equal(b.config.batch.items[0].released,true);
 assert.equal(b.config.batch.items[0].releaseRejectedAt,undefined);
 assert.equal(b.calls.filter(c=>c.releaseWorker).at(-1)?.releaseWorker?.completedAt,2500);
});

test('removing or stopping a model with already-failed unreleasable workers completes cleanly on older hosts',async()=>{
 for(const mode of ['remove','stop']){
  const b=bridge(),low={...configuration,effort:'low'};
  await b.ui('start','start',{questions:['audio@v2'],configurations:[configuration]});
  await b.ui('add','batch_add_models',{configurations:[low]});
  const w0Item=b.config.batch.items[0],w1Item=b.config.batch.items[1];
  const t0=b.config.batch.coordinator.taskId,t1=b.config.batch.waves[0].coordinator.taskId;
  const errWorker={label:'eval-'+w0Item.runId.replaceAll('-','').slice(0,27),worker_id:'w-err',session_id:'s-err',model:w0Item.config.model,agent_kind:'codex',effort:w0Item.config.effort,providerId:'own-account',fastMode:false,working_dir:w0Item.prepared.workspace,status:'error',is_working:false,queued_count:0,completedAt:null,lastTurnEndedAt:2500};
  b.cindy.tasks.getTeam=async x=>({ok:true,leadWorking:false,capacity:{hardLimit:1,remainingSlots:x.taskId===t0?0:1},workers:x.taskId===t0?[errWorker]:[]});
  b.cindy.tasks.releaseWorker=async()=>{throw Object.assign(new Error('Worker has no matching successful completion'),{code:'STALE_REVISION',retryable:false});};
  await b.ui('poll-fail','query');
  assert.equal(b.config.batch.items[0].result?.status,'failed');
  if(mode==='remove'){
   // Simulate batch stuck on the legacy error message before removing the failed model.
   b.config.batch.phase='blocked';b.config.batch.message='Worker has no matching successful completion';
   await b.ui('remove-failed','batch_remove_config',configuration);
   assert.equal(b.replies.find(r=>r.id==='remove-failed')?.ok,true);
   assert.equal(b.config.batch.items[0].status,'cancelled');
   assert.notEqual(b.config.batch.phase,'blocked');
   assert.equal(b.calls.filter(c=>c.method==='coordinator_state'&&c.params.id.endsWith('-w1')).at(-1)?.params.assignments.length,1);
   assert.equal(w1Item.status,'pending');
  }else{
   b.cindy.tasks.getRun=async()=>({status:'completed'});
   await b.ui('stop','cancel');
   await b.ui('stop-poll','query');
   assert.equal(b.config.batch.status,'cancelled');
   assert.equal(b.config.batch.phase,'cancelled');
  }
 }
});

test('removing an unreleasable failed worker resumes the same wave after the host reports a free slot',async()=>{
 const b=bridge(),low={...configuration,effort:'low'};
 let workers=[],releaseAttempts=0,archiveBusy=true,remainingSlots=1;
 const send=b.cindy.tasks.send;
 b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,capacity:{hardLimit:1,remainingSlots},workers});
 b.cindy.tasks.send=async request=>{
  if(request.requestKey.includes(':cancel-models-')&&archiveBusy){
   archiveBusy=false;
   throw Object.assign(new Error('busy'),{code:'TASK_BUSY'});
  }
  return send(request);
 };
 b.cindy.tasks.releaseWorker=async()=>{
  releaseAttempts++;
  throw Object.assign(new Error('Worker has no matching successful completion'),{code:'STALE_REVISION'});
 };
 const assignments=()=>plain(b.calls.filter(c=>c.method==='coordinator_state').at(-1).params.assignments.map(x=>x.runId));
 const archiveSends=()=>b.calls.filter(c=>c.send?.requestKey.includes(':cancel-models-'));
 await b.ui('start','start',{questions:['audio@v2'],configurations:[configuration,low]});
 const [failed,pending]=b.config.batch.items;
 const failedWorker=worker(b,{worker_id:'legacy-failed-worker',status:'error',completedAt:null,lastTurnEndedAt:2500});
 assert.deepEqual(assignments(),[failed.runId]);
 workers=[failedWorker];remainingSlots=0;
 await b.ui('poll-failed','query');
 assert.equal(b.config.batch.phase,'blocked');
 assert.equal(b.config.batch.items[0].result.status,'failed');
 assert.equal(archiveSends().length,0);

 await b.ui('remove-failed','batch_remove_config',configuration);
 assert.equal(b.replies.find(r=>r.id==='remove-failed').ok,true);
 assert.equal(b.config.batch.items[0].status,'cancelled');
 assert.equal(b.config.batch.phase,'coordinating');
 assert.deepEqual(assignments(),[]);

 await b.ui('archive','query');
 await b.ui('wait-for-capacity','query');
 assert.equal(archiveSends().length,1);
 assert.ok(archiveSends()[0].send.text.includes(failedWorker.worker_id));
 assert.equal(b.config.batch.phase,'coordinating');
 assert.deepEqual(assignments(),[]);
 assert.equal(releaseAttempts,1);

 workers=[];
 await b.ui('poll-archived','query');
 assert.deepEqual(assignments(),[]);
 assert.equal(b.config.batch.items[0].releaseRejectedAt,undefined);

 remainingSlots=1;
 await b.ui('poll-free-slot','query');
 assert.deepEqual(assignments(),[pending.runId]);
 assert.ok(b.calls.some(c=>c.send?.requestKey.includes(':schedule-')));
 assert.equal(b.config.batch.items[0].result.status,'failed');
});

test('transient thrown releaseWorker errors on completed workers remain retryable without pausing the batch',async()=>{
 const b=bridge();
 await b.ui('start','start',args);
 let attempts=0;
 b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,workers:[worker(b)]});
 b.cindy.tasks.releaseWorker=async()=>{
  attempts++;
  if(attempts===1)throw Object.assign(new Error('Worker has active or queued input'),{code:'TASK_BUSY',retryable:true});
  return {ok:true};
 };
 await b.ui('first','query');
 assert.equal(b.config.batch.phase,'coordinating');
 assert.equal(b.config.batch.items[0].status,'graded');
 assert.equal(b.config.batch.items[0].released,undefined);
 assert.equal(b.config.batch.items[0].releaseRejectedAt,undefined);
 await b.ui('second','query');
 assert.equal(attempts,2);
 assert.equal(b.config.batch.items[0].released,true);
 assert.equal(b.config.batch.status,'completed');
});

test('status and read-only tools expose archived online suites newest-first without exposing them as runnable banks',async()=>{
 const v4Url=DEFAULT_URL;
 const v3Url='https://github.com/makecindy/eval-bank/releases/download/cindy-eval-v3-20261210/index.json';
 const v2Url='https://github.com/makecindy/eval-bank/releases/download/cindy-eval-v2-20261206/index.json';
 const v1Url='https://github.com/makecindy/eval-bank/releases/download/eval-bank-20260925/index.json';
 const installedOnlyUrl='https://github.com/makecindy/eval-bank/releases/download/cindy-eval-opt-v2-20261206/index.json';
 const v3q1={key:'q1@v1',title:'Q1',revision:'v1',questionId:'q1',releaseHash:'r1',distributionHash:'d1',installedKey:'online:'+'1'.repeat(64)+':q1@v1',expectedSourceKey:'src-v3-1'};
 const v3q2={key:'q2@v1',title:'Q2',revision:'v1',questionId:'q2',releaseHash:'r2',distributionHash:'d2',installedKey:'online:'+'2'.repeat(64)+':q2@v1',expectedSourceKey:'src-v3-2'};
 const v2q1={key:'q1@v0',title:'Q1 Old',revision:'v0',questionId:'q1',releaseHash:'r0',distributionHash:'d0',installedKey:'online:'+'0'.repeat(64)+':q1@v0',expectedSourceKey:'src-v2-1'};
 const v1q1={key:'audio@v2',title:'Audio',revision:'v2',questionId:'audio',releaseHash:'ra',distributionHash:'da',installedKey:'online:'+'3'.repeat(64)+':audio@v2',expectedSourceKey:'src-v1-1'};
 const bankPayload={
  questions:[
   {key:v3q1.installedKey,questionId:'q1',title:'Q1',revision:'v1',releaseHash:'r1',distributionHash:'d1',sourceKey:'src-v3-1',sourceIndexUrl:v3Url,sourceSuite:'cindy-eval-v3-20261210'},
   {key:'online:'+'4'.repeat(64)+':opt@v1',questionId:'opt',title:'Opt',revision:'v1',releaseHash:'ro',distributionHash:'do',sourceKey:'src-opt-1',sourceIndexUrl:installedOnlyUrl,sourceSuite:'cindy-eval-opt-v2-20261206'},
  ],
  onlineSuites:[
   {indexId:'a'.repeat(64),url:v4Url,suite:'cindy-eval-v4-20261212',mtime:400,questions:[{key:'audio@v2',title:'Audio',revision:'v2',questionId:'audio',releaseHash:'rv4',distributionHash:'dv4',installedKey:'online:fixture:audio@v2',expectedSourceKey:'src-v4-1'}]},
   {indexId:'b'.repeat(64),url:v2Url,suite:'cindy-eval-v2-20261206',mtime:200,questions:[v2q1]},
   {indexId:'c'.repeat(64),url:v3Url,suite:'cindy-eval-v3-20261210',mtime:300,questions:[v3q1,v3q2]},
   {indexId:'d'.repeat(64),url:v1Url,suite:'seven-question-quality-v2',mtime:100,questions:[v1q1]},
  ],
 };
 const runsPayload=[
  {runId:'r-v3-1',sourceKey:'src-v3-1',questionId:'q1',question:'Q1',revision:'v1',releaseHash:'r1',distributionHash:'d1',model:'m',provider:'p',harness:'codex',effort:'high',status:'graded',scoreExact:'1',gradedAt:'2026-12-10T00:00:00Z'},
  {runId:'r-v3-2',sourceKey:'src-v3-2',questionId:'q2',question:'Q2',revision:'v1',releaseHash:'r2',distributionHash:'d2',model:'m',provider:'p',harness:'codex',effort:'high',status:'graded',scoreExact:'1',gradedAt:'2026-12-10T01:00:00Z'},
  {runId:'r-v2-1',sourceKey:'src-v2-1',questionId:'q1',question:'Q1 Old',revision:'v0',releaseHash:'r0',distributionHash:'d0',model:'m',provider:'p',harness:'codex',effort:'high',status:'graded',scoreExact:'1',gradedAt:'2026-12-06T00:00:00Z'},
  {runId:'r-opt-1',sourceKey:'src-opt-1',questionId:'opt',question:'Opt',revision:'v1',releaseHash:'ro',distributionHash:'do',model:'m',provider:'p',harness:'codex',effort:'high',status:'graded',scoreExact:'1',gradedAt:'2026-12-06T02:00:00Z'},
 ];
 const b=bridge({root:'/selected'});const orig=b.cindy.node.request;
 b.cindy.node.request=async x=>{
  if(x.method==='bank')return {ok:true,result:bankPayload};
  if(x.method==='runs')return {ok:true,result:runsPayload};
  if(x.method==='standings')return {ok:true,result:{title:x.params.title,questionCount:x.params.questions.length}};
  return orig(x);
 };
 await b.ui('st','status');
 const st=b.replies.find(r=>r.id==='st').result;
 assert.deepEqual(plain(st.banks.map(x=>x.id)),['default'],'runnable banks must exclude archived suites');
 // Active v4 and un-run v1 are excluded; remaining archived suites sorted newest-first: v3 -> v2 -> installed opt-v2.
 assert.deepEqual(plain(st.historicalBanks.map(x=>x.id)),['history-suite:'+'c'.repeat(64),'history-suite:'+'b'.repeat(64),'history-suite:installed:cindy-eval-opt-v2-20261206']);
 assert.equal(st.historicalBanks[0].name,'Cindy 实战题库 v3 (2026-12-10 · 历史)');
 assert.equal(st.historicalBanks[0].questions.length,2);
 assert.equal(st.historicalBanks[2].partialSuite,true);
 // Read-only tool get_standings can query archived suite; start_evaluation must reject it.
 const callTool=async(tool,toolArgs)=>{
  const callId='call-'+tool+'-'+Math.random();
  await b.tool({type:'tool-call',callId,tool,args:toolArgs});
  return b.calls.find(m=>m.callId===callId);
 };
 const standingsRes=await callTool('get_standings',{bankId:'history-suite:'+'c'.repeat(64)});
 assert.equal(standingsRes.ok,true);
 assert.equal(standingsRes.result.questionCount,2);
 const runsRes=await callTool('list_runs',{bankId:'history-suite:'+'c'.repeat(64)});
 assert.equal(runsRes.ok,true);
 assert.deepEqual(plain(runsRes.result.map(r=>r.runId).sort()),['r-v3-1','r-v3-2']);
 const startRes=await callTool('start_evaluation',{bankId:'history-suite:'+'c'.repeat(64),configurations:[configuration]});
 assert.equal(startRes.ok,false);
 assert.match(startRes.message,/未找到题库/);
});

test('hidden coordinator auto-reveals and surfaces awaiting_confirmation when a Worker waits for user approval while sibling Workers still settle',async()=>{
 const b=bridge(),hiddenCalls=[];let hiddenState=false;
 b.cindy.tasks.capabilities=async()=>({operations:['create','send','getRun','setHidden'],hiddenTasks:true});
 const origCreate=b.cindy.tasks.create,origGet=b.cindy.tasks.get;
 b.cindy.tasks.create=async x=>{hiddenState=x.hidden===true;const t=await origCreate(x);t.hidden=hiddenState;return t;};
 b.cindy.tasks.get=async x=>{const t=await origGet(x);return t?{...t,hidden:hiddenState}:t;};
 b.cindy.tasks.setHidden=async x=>{hiddenCalls.push(x);hiddenState=x.hidden;return {ok:true};};
 const twoCfg={...args,configurations:[configuration,{...configuration,effort:'low'}],concurrency:2};
 b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:true,waitingForUser:false,capacity:{hardLimit:2,remainingSlots:2},workers:[]});
 await b.ui('start','start',twoCfg);
 assert.equal(b.config.batch.coordinator.hidden,true);
 assert.equal(hiddenCalls.length,0);
 const [first,second]=b.config.batch.items;
 const w1=worker(b,{label:'eval-'+first.runId.replaceAll('-','').slice(0,27),working_dir:first.prepared.workspace,status:'done',lastTurnEndedAt:2000});
 const w2=worker(b,{worker_id:'w2',session_id:'s2',label:'eval-'+second.runId.replaceAll('-','').slice(0,27),working_dir:second.prepared.workspace,effort:'low',status:'running',is_working:true,waitingForUser:true,lastTurnEndedAt:null});
 b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,waitingForUser:false,capacity:{hardLimit:2,remainingSlots:0},workers:[w1,w2]});
 await b.ui('poll','query');
 assert.equal(hiddenCalls.length,1);
 assert.equal(hiddenCalls[0].hidden,false);
 assert.equal(b.config.batch.phase,'awaiting_confirmation');
 assert.equal(b.config.batch.waitingForUser,true);
 assert.match(b.config.batch.message,/Worker/);
 assert.equal(b.config.batch.items[0].status,'graded');
 assert.equal(b.config.batch.items[1].status,'awaiting_confirmation');
 assert.equal(b.calls.filter(x=>x.releaseWorker).length,1);
});

test('cold-start start dispatch sets lastCheckAt so an immediate poll before leadWorking does not send schedule-1',async()=>{
 const b=bridge();
 b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,waitingForUser:false,capacity:{hardLimit:4,remainingSlots:4},workers:[]});
 await b.ui('start','start',args);
 assert.equal(b.calls.filter(x=>x.send).length,1);
 assert.ok(Number.isFinite(b.config.batch.lastCheckAt)&&b.config.batch.lastCheckAt>0);
 await b.ui('poll-immediate','query');
 assert.equal(b.calls.filter(x=>x.send).length,1);
 assert.equal(b.calls.some(x=>x.send?.requestKey?.includes(':schedule-')),false);
});

test('idle Workers without terminal completion occupying all slots reveal coordinator and surface blocked state',async()=>{
 const b=bridge(),hiddenCalls=[];let hiddenState=false;
 b.cindy.tasks.capabilities=async()=>({operations:['create','send','getRun','setHidden'],hiddenTasks:true});
 const origCreate=b.cindy.tasks.create,origGet=b.cindy.tasks.get;
 b.cindy.tasks.create=async x=>{hiddenState=x.hidden===true;const t=await origCreate(x);t.hidden=hiddenState;return t;};
 b.cindy.tasks.get=async x=>{const t=await origGet(x);return t?{...t,hidden:hiddenState}:t;};
 b.cindy.tasks.setHidden=async x=>{hiddenCalls.push(x);hiddenState=x.hidden;return {ok:true};};
 const twoCfg={...args,configurations:[configuration,{...configuration,effort:'low'}],concurrency:1};
 await b.ui('start','start',twoCfg);
 const [first]=b.config.batch.items;
 const stalledAt=Date.now()-60000;
 const stalledWorker=worker(b,{
  label:'eval-'+first.runId.replaceAll('-','').slice(0,27),
  working_dir:first.prepared.workspace,
  status:'idle',
  is_working:false,
  queued_count:0,
  queue_paused:false,
  waitingForUser:false,
  completedAt:null,
  failedAt:null,
  lastTurnStartedAt:stalledAt-5000,
  lastTurnEndedAt:stalledAt,
 });
 b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,waitingForUser:false,capacity:{hardLimit:1,remainingSlots:0},workers:[stalledWorker]});
 await b.ui('poll-stalled','query');
 assert.equal(hiddenCalls.length,1);
 assert.equal(hiddenCalls[0].hidden,false);
 assert.equal(b.config.batch.phase,'blocked');
 assert.match(b.config.batch.message,/未产生有效终态/);
 assert.equal(b.config.batch.items[0].waitReason,'Worker 未返回有效终态，等待检查或处理');
});

test('advanceCoordinator dispatches non-timing questions ahead of timing-sensitive perf-* questions and reports structured jobView counts',async()=>{
 const b=bridge(),stateCalls=[];
 const origNode=b.cindy.node.request;
 b.cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,waitingForUser:false,capacity:{hardLimit:2,remainingSlots:2},workers:[]});
 b.cindy.node.request=async x=>{
  if(x.method==='bank')return {ok:true,result:{questions:[{key:'online:fixture:perf-mobile-home-heat@v2'},{key:'online:fixture:opt-orca-dag-scheduler@v1'},{key:'online:fixture:perf-github-api-budget@v3'}]}};
  if(['online_inspect','online_cached'].includes(x.method))return {ok:true,result:{indexId:'fixture',questions:[{key:'perf-mobile-home-heat@v2',installedKey:'online:fixture:perf-mobile-home-heat@v2'},{key:'opt-orca-dag-scheduler@v1',installedKey:'online:fixture:opt-orca-dag-scheduler@v1'},{key:'perf-github-api-budget@v3',installedKey:'online:fixture:perf-github-api-budget@v3'}]}};
  if(x.method==='coordinator_state'){stateCalls.push(x.params);return origNode(x);}
  return origNode(x);
 };
 await b.ui('start-order','start',{questions:['online:fixture:perf-mobile-home-heat@v2','online:fixture:opt-orca-dag-scheduler@v1','online:fixture:perf-github-api-budget@v3'],configurations:[configuration],concurrency:2});
 const startRes=b.replies.find(r=>r.id==='start-order').result;
 assert.equal(b.config.batch.items[0].question,'online:fixture:perf-mobile-home-heat@v2','batch.items preserves original request order');
 const dispatchedRunIds=stateCalls.at(-1).assignments.map(a=>a.runId);
 assert.equal(dispatchedRunIds.length,2);
 const dispatchedQuestions=dispatchedRunIds.map(rid=>b.config.batch.items.find(i=>i.runId===rid).question);
 assert.deepEqual(plain(dispatchedQuestions),['online:fixture:opt-orca-dag-scheduler@v1','online:fixture:perf-github-api-budget@v3'],'non-timing and deterministic perf questions dispatch before timing-sensitive perf-mobile-home-heat');
 assert.equal(startRes.counts.pending,3);
 assert.equal(startRes.counts.deferredTiming,0);
 assert.equal(startRes.counts.graded,0);
});
