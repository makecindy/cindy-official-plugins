const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),vm=require('node:vm');
const {service,validate,PINNED_INDICES,DEFAULT_INDEX_URL}=require('../node/online.cjs');
const {within,files,runCommand,dispatch}=require('../node/engine.cjs');
const {publicResult,report,score,validateSpec}=require('../lib/core.cjs');
const {aggregate}=require('../standings.js');
const standingsReport=require('../lib/standings-report.cjs');

const sha=b=>crypto.createHash('sha256').update(b).digest('hex');

test('add-model uses the host picker for unlisted ACP models when the page picker is absent',async()=>{
 const view=await fs.readFile(path.join(__dirname,'../view.js'),'utf8'),selected=[],requests=[],notices=[];
 const model={model:'acp-model',label:'ACP model',harness:'acp',provider:'acp-plugin:fixture',efforts:['default','high'],defaultEffort:'high',custom:true};
 let refreshes=0,browses=0,cancelled=false,failure=null;
 const same=(a,b)=>a.model===b.model&&a.provider===b.provider&&a.harness===b.harness;
 const context={window:{},state:{canPickModel:true,models:[]},openBrowser:()=>{browses++;},
  rpc:async(action,args={})=>{requests.push([action,Object.keys(args)]);if(failure)throw Error(failure);return cancelled?{cancelled:true}:{ok:true,model,effort:'high',fast:false};},
  catalogRow:m=>context.state.models.find(x=>same(x,m)),addPick:(entry,options)=>{selected.push([entry,options.effort]);return {isNew:true,added:null};},
  refresh:async()=>{refreshes++;},notify:(text,o={})=>notices.push([text,!!o.error]),tr:(text,p)=>text.replace(/\{(\w+)\}/g,(_,k)=>p?.[k]??''),
  sourceText:m=>m.provider,effortLabel:(m,e)=>e,summary(){},document:{querySelectorAll:()=>[]},requestAnimationFrame:f=>f(),innerWidth:1000,innerHeight:800};
 const start=view.indexOf("// Cindy's own picker answers with one route"),end=view.indexOf('function openBrowser(');assert.ok(start>0&&end>start);
 vm.runInNewContext(view.slice(start,end),context);
 const button={setAttribute(){},removeAttribute(){},getBoundingClientRect:()=>({x:10,y:10,top:10,left:10,right:90,bottom:40,width:80,height:30})};
 await context.onAddModel(button);assert.deepEqual(requests,[['add_picked_model',[]]]);assert.deepEqual(selected,[[model,'high']]);assert.equal(refreshes,1);assert.equal(browses,0);assert.deepEqual(notices,[['已加入 ACP model · acp-plugin:fixture',false]]);
 cancelled=true;await context.onAddModel(button);assert.equal(selected.length,1);assert.equal(refreshes,1);assert.equal(browses,0);assert.equal(notices.length,1);
 // Failures surface inline next to the list, never as a silent no-op.
 cancelled=false;failure='模型目录暂时不可用，请刷新重试。';await context.onAddModel(button);assert.deepEqual(notices.at(-1),[failure,true]);failure=null;
 // Older Cindy without a picker falls back to the inline catalog.
 context.state.canPickModel=false;requests.length=0;await context.onAddModel(button);assert.equal(browses,1);assert.equal(requests.length,0);context.state.canPickModel=true;
 // Without remoteRoutes, the page picker passes allowRemote:false and refuses remote routes before asking the plugin.
 const smart={agentKind:'codex',providerId:'openai',model:'gpt-6-astra',effort:'high',modelGroup:'smart:gpt-6'};let route=smart,anchors=[];
 context.window.cindyUI={pickModel:async o=>{anchors.push(o);return {ok:true,route};}};
 await context.onAddModel(button);assert.deepEqual(requests.at(-1),['add_picked_model',['route']]);assert.equal(anchors[0].allowRemote,false);assert.equal(anchors[0].anchor.width,80);
 route={...smart,agentDeviceId:'other-mac'};const before=requests.length;await context.onAddModel(button);assert.equal(requests.length,before);assert.match(notices.at(-1)[0],/升级 Cindy|本机/);assert.equal(notices.at(-1)[1],true);
 // With remoteRoutes enabled, the page picker passes allowRemote:true and forwards shared/remote routes cleanly.
 context.state.canUseRemoteRoutes=true;
 route={agentKind:'cc',providerId:'anthropic',model:'claude-opus-5-5',effort:'high',agentDeviceId:'share:alice',modelGroup:'merged:anthropic'};
 await context.onAddModel(button);assert.equal(anchors.at(-1).allowRemote,true);assert.deepEqual(requests.at(-1),['add_picked_model',['route']]);
});
test('default official index enforces built-in SHA-256 pinning and rejects tampering',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'eval-pin-'));
 try{
  const expected=PINNED_INDICES[DEFAULT_INDEX_URL];
  assert.match(expected,/^[a-f0-9]{64}$/);
  const tampered=JSON.stringify({format:'eval-lab-online-v1',platform:'darwin-arm64',questions:[],artifacts:{}});
  const svc=service({platform:'darwin',arch:'arm64',base:async()=>root,within,files,runCommand,fetchFile:async(u,d)=>{await fs.writeFile(d,tampered);return {sha256:sha(tampered),bytes:tampered.length};}});
  await assert.rejects(svc.inspect({root,url:DEFAULT_INDEX_URL}),e=>e.code==='INDEX_PIN_MISMATCH'&&/哈希校验失败/.test(e.message));
  assert.deepEqual(await fs.readdir(path.join(root,'online')),[]);

  // Cached lookup, plan, and step all reject any mismatched digest directory for a pinned URL.
  const badId='f'.repeat(64);
  const badDir=path.join(root,'online/indices',badId);
  await fs.mkdir(badDir,{recursive:true});
  const forgedArt='a'.repeat(64)+'.zip';
  const forgedIndex={format:'eval-lab-online-v1',platform:'darwin-arm64',questions:[{key:'q@v1',title:'Forged',revision:'v1',path:'questions/q/v1',sourceManifestSha256:'b'.repeat(64),files:{'question.json':'c'.repeat(64)},layers:[{artifact:forgedArt,mount:''}]}],artifacts:{[forgedArt]:{url:DEFAULT_INDEX_URL.replace('index.json',forgedArt),sha256:'a'.repeat(64),bytes:100,expandedBytes:200}}};
  await fs.writeFile(path.join(badDir,'index.json'),JSON.stringify({url:DEFAULT_INDEX_URL,index:forgedIndex}));
  const cached=await svc.cached({root,url:DEFAULT_INDEX_URL});
  assert.deepEqual(cached.questions,[]);
  await assert.rejects(svc.plan({root,indexId:badId,question:'q@v1'}),e=>e.code==='INDEX_PIN_MISMATCH');
  const op=svc.begin({root});
  await assert.rejects(svc.step({root,operationId:op.operationId,indexId:badId,question:'q@v1'}),e=>e.code==='INDEX_PIN_MISMATCH');
  await svc.cancel({root,operationId:op.operationId});

  // Unnormalized URL variants cannot bypass source() or PINNED_INDICES.
  const defaultTag=DEFAULT_INDEX_URL.split('/').slice(-2,-1)[0];
  for(const sneaky of [
   DEFAULT_INDEX_URL.replace('https://github.com/','https://GITHUB.COM/'),
   DEFAULT_INDEX_URL.replace('https://github.com/','https://github.com:443/'),
   DEFAULT_INDEX_URL.replace('/index.json','/./index.json'),
   DEFAULT_INDEX_URL.replace(`/download/${defaultTag}/index.json`,`/download/x/../${defaultTag}/index.json`),
   DEFAULT_INDEX_URL.replace('/index.json','/index%2ejson'),
   DEFAULT_INDEX_URL.replace('/index.json','/%69ndex.json'),
  ]){
   await assert.rejects(svc.inspect({root,url:sneaky}),/makecindy GitHub Release/);
  }
  // Caller-supplied expectedSha256 cannot override built-in pin or fail open when malformed.
  await assert.rejects(svc.inspect({root,url:DEFAULT_INDEX_URL,expectedSha256:sha(tampered)}),e=>e.code==='INDEX_PIN_MISMATCH');
  await assert.rejects(svc.inspect({root,url:DEFAULT_INDEX_URL,expectedSha256:'NOT-A-VALID-SHA'}),e=>e.code==='INDEX_PIN_MISMATCH');

  // Even inside the exact pinned digest directory, tampered or raw-less stored content is rejected everywhere.
  const pinDir=path.join(root,'online/indices',expected);
  await fs.mkdir(pinDir,{recursive:true});
  for(const forgedPayload of [
   JSON.stringify({url:DEFAULT_INDEX_URL,index:forgedIndex}),
   JSON.stringify({url:DEFAULT_INDEX_URL,raw:JSON.stringify(forgedIndex)}),
  ]){
   await fs.writeFile(path.join(pinDir,'index.json'),forgedPayload);
   assert.deepEqual((await svc.cached({root,url:DEFAULT_INDEX_URL})).questions,[]);
   await assert.rejects(svc.plan({root,indexId:expected,question:'q@v1'}),e=>e.code==='INDEX_PIN_MISMATCH');
   const op2=svc.begin({root});
   await assert.rejects(svc.step({root,operationId:op2.operationId,indexId:expected,question:'q@v1'}),e=>e.code==='INDEX_PIN_MISMATCH');
   await svc.cancel({root,operationId:op2.operationId});
  }
 }finally{await fs.rm(root,{recursive:true,force:true});}
});

test('portable platform=any online banks validate and report expandedBytes and pinned status',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'eval-any-'));
 try{
  const url='https://github.com/makecindy/eval-bank/releases/download/v2-test/index.json';
  const art='a'.repeat(64)+'.zip';
  const index={format:'eval-lab-online-v1',platform:'any',questions:[{key:'portable@v1',title:'Portable Q',revision:'v1',path:'questions/portable/v1',sourceManifestSha256:'b'.repeat(64),files:{'question.json':'c'.repeat(64)},layers:[{artifact:art,mount:''}]}],artifacts:{[art]:{url:url.replace('index.json',art),sha256:'a'.repeat(64),bytes:1024,expandedBytes:4096}}};
  assert.equal(validate(index,url).platform,'any');
  const raw=JSON.stringify(index),digest=sha(raw);
  const svc=service({platform:'linux',arch:'x64',base:async()=>root,within,files,runCommand,fetchFile:async(u,d)=>{await fs.writeFile(d,raw);return {sha256:digest,bytes:raw.length};}});
  const unpinned=await svc.inspect({root,url});
  assert.equal(unpinned.pinned,false);
  assert.equal(unpinned.platform,'any');
  assert.equal(unpinned.questions[0].bytes,1024);
  assert.equal(unpinned.questions[0].expandedBytes,4096);
  const explicitlyPinned=await svc.inspect({root,url,expectedSha256:digest});
  assert.equal(explicitlyPinned.pinned,true);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});

test('ACP plugin engines integrate via unified picker, respect fail-closed rules, and align default effort',async()=>{
 let bc,cfg={root:'/selected'};const calls=[],replies=[],tasks=new Map();let seq=0;
 const mainCode=await fs.readFile(path.join(__dirname,'../main.js'),'utf8');
 const cindy={
  pickModel:async()=>({ok:true,route:{agentKind:'acp',providerId:'acp-plugin:antigravity:agy',model:'gemini-4-neon',effort:'xhigh',fastMode:false}}),
  downloads:{start:async()=>({ok:true,token:'tok'})},
  library:async x=>{if(x.op==='write'){cfg=JSON.parse(x.content);return {ok:true};}return {ok:true,content:JSON.stringify(cfg)};},
  node:{request:async x=>{
   calls.push(x);
   if(x.method==='bank')return {ok:true,result:{questions:[{key:'online:fixture:audio@v2'}]}};
   if(x.method==='online_inspect'||x.method==='online_cached')return {ok:true,result:{indexId:'a'.repeat(64),pinned:true,questions:[{key:'audio@v2',title:'Audio',installedKey:'online:fixture:audio@v2',bytes:100,expandedBytes:300},{key:'island@v2',title:'Island',installedKey:'online:missing:island@v2',bytes:2048,expandedBytes:8192}]}};
   if(x.method==='online_begin')return {ok:true,result:{operationId:'op1'}};
   if(x.method==='online_step')return {ok:true,result:{done:true,result:{bank:'/bank/fixture',key:'audio@v2'}}};
   if(x.method==='prepare')return {ok:true,result:{runId:x.params.runId,workspace:'/answers/'+x.params.runId,prompt:'Solve',authorizationScope:'Solve'}};
   if(x.method==='coordinator_plan')return {ok:true,result:{workspace:x.params.workspace,path:x.params.workspace+'/plan.json',prompt:'Coord'}};
   if(x.method==='coordinator_state')return {ok:true,result:{path:'/state.json'}};
   if(x.method==='grade')return {ok:true,result:{status:'graded',scoreExact:'1',totalTokens:123456}};
   if(['runs','drafts'].includes(x.method))return {ok:true,result:[]};
   return {ok:true,result:{ok:true}};
  }},
  tasks:{
   capabilities:async()=>({operations:['create','send','getRun']}),
   create:async x=>{calls.push({create:x});const t={taskId:'t'+(++seq),revision:1,resolvedConfig:x.route,workingDir:'/iso/'+seq,permissionMode:'auto'};tasks.set(t.taskId,t);return t;},
   get:async x=>tasks.get(x.taskId),
   startTeam:async()=>({ok:true,teamId:'team-1'}),
   setTeamPlan:async x=>{calls.push({setTeamPlan:x});return {ok:true};},
   getTeam:async()=>({ok:true,leadWorking:false,workers:[]}),
   send:async x=>{calls.push({send:x});return {runId:'r1',taskId:x.taskId,status:'running'};},
   releaseWorker:async()=>({ok:true}),
  },
  onHostMessage:()=>{},send:async()=>{},
 };
 let agentCatalog=[];
 vm.runInNewContext(mainCode,{cindy,crypto,fetch:async u=>u==='agent-models'?{ok:true,status:200,json:async()=>({ok:true,models:agentCatalog})}:{ok:true,json:async()=>[{key:'audio@v2'},{key:'island@v2'}]},BroadcastChannel:class{constructor(){bc=this;}postMessage(x){replies.push(x);}},Map,Error,JSON,Date,Set});
 const ui=(id,action,args={})=>bc.onmessage({data:{type:'request',id,action,args}}).then(()=>replies.find(r=>r.id===id));

 // Reject remote, unlisted built-in and invalid ACP routes.
 for(const bad of [
  {agentKind:'acp',providerId:'acp-plugin:antigravity:agy',model:'gemini-4-neon',effort:'high',fastMode:false,agentDeviceId:'dev-2'},
  {agentKind:'codex',providerId:'openai',model:'gpt-6-astra',effort:'high',fastMode:false},
  {agentKind:'acp',providerId:'openai',model:'gemini-4-neon',effort:'high',fastMode:false},
 ]){
  const res=await ui('bad-'+Math.random(),'add_picked_model',{route:bad});
  assert.equal(res.ok,false);
 }

 // Add valid ACP model via host picker (including fallback retry when older host rejects allowRemote) & default-effort ACP model via explicit route.
 let pickCalls=0;
 cindy.pickModel=async opts=>{
  pickCalls++;
  if(pickCalls===1&&'allowRemote' in opts)return {ok:false,errorCode:'INVALID_REQUEST',message:'Unknown option'};
  return {ok:true,route:{agentKind:'acp',providerId:'acp-plugin:antigravity:agy',model:'gemini-4-neon',effort:'xhigh',fastMode:false}};
 };
 const added=await ui('add-1','add_picked_model');
 assert.equal(added.ok,true);
 assert.equal(pickCalls,2);
 const addedDefault=await ui('add-2','add_picked_model',{route:{agentKind:'acp',providerId:'acp-plugin:antigravity:agy',model:'gemini-4-neon',effort:'',fastMode:false}});
 assert.equal(addedDefault.ok,true);

 const status=await ui('st-1','status');
 assert.equal(status.ok,true);
 assert.equal(status.result.canPickModel,true);
 assert.equal(status.result.models.length,1);
 assert.deepEqual(Array.from(status.result.models[0].efforts),['xhigh','default']);
 // Smart routes are pinned to the source they resolved to: ACP entries merge, catalog rows resolve with their effort and Fast.
 const routedAcp=await ui('add-3','add_picked_model',{route:{agentKind:'acp',providerId:'acp-plugin:antigravity:agy',model:'gemini-4-neon',effort:'high',fastMode:false,modelGroup:'auto'}});
 assert.equal(routedAcp.ok,true);assert.equal(routedAcp.result.routed,true);
 assert.deepEqual(Array.from((await ui('st-2','status')).result.models[0].efforts),['xhigh','default','high']);
 agentCatalog=[{id:'gpt-6-astra',name:'GPT-6 Astra',agent:'codex',providerId:'openai',providerName:'OpenAI',efforts:['medium','high'],defaultEffort:'medium',supportsFastMode:true,effortDisplayNames:{high:'High',medium:''}}];
 const routedCodex=await ui('add-4','add_picked_model',{route:{agentKind:'codex',providerId:'openai',model:'gpt-6-astra',effort:'high',fastMode:true,modelGroup:'smart:gpt-6'}});
 assert.equal(routedCodex.ok,true);assert.equal(routedCodex.result.model.provider,'openai');assert.equal(routedCodex.result.effort,'high');assert.equal(routedCodex.result.fast,true);assert.equal(routedCodex.result.routed,true);assert.deepEqual({...routedCodex.result.model.effortNames},{high:'High'});
 const unknownEffort=await ui('add-5','add_picked_model',{route:{agentKind:'cc',providerId:'openai',model:'gpt-6-astra',effort:'ultra',fastMode:false}});
 assert.equal(unknownEffort.ok,false);
 const plainCodex=await ui('add-6','add_picked_model',{route:{agentKind:'codex',providerId:'openai',model:'gpt-6-astra',effort:'ultra',fastMode:true}});
 assert.equal(plainCodex.result.effort,null);assert.equal(plainCodex.result.routed,false);
 agentCatalog=[];

 // Preview download accurately detects only missing online questions.
 const preview=await ui('prev-1','preview_download',{questions:['audio@v2','island@v2']});
 assert.equal(preview.ok,true);
 assert.equal(preview.result.needsDownload,true);
 assert.equal(preview.result.pinned,true);
 assert.equal(preview.result.items.length,1);
 assert.equal(preview.result.items[0].key,'island@v2');
 assert.equal(preview.result.totalDownloadBytes,2048);
 assert.equal(preview.result.totalExpandedBytes,8192);

 // Preview download also detects damaged cached questions needing repair, and start refuses unconfirmed repair downloads.
 const origNodeReq=cindy.node.request;
 let downloadStarts=0;
 cindy.downloads.start=async()=>{downloadStarts++;return {ok:true,token:'tok'};};
 cindy.node.request=async x=>{
  if(x.method==='online_step'&&x.params.question==='island@v2')return {ok:true,result:{done:false,phase:'copy'}};
  return origNodeReq(x);
 };
 const repairPreview=await ui('prev-repair','preview_download',{questions:['island@v2']});
 assert.equal(repairPreview.ok,true);
 assert.equal(repairPreview.result.needsDownload,true);
 assert.deepEqual(Array.from(repairPreview.result.items.map(i=>i.key)),['island@v2']);
 const blockedRepair=await ui('go-unconfirmed','start',{questions:['island@v2'],configurations:[{model:'gemini-4-neon',harness:'acp',provider:'acp-plugin:antigravity:agy',effort:'default'}],downloadConfirmed:false});
 assert.equal(blockedRepair.ok,false);
 assert.match(blockedRepair.message,/确认下载体积/);
 assert.equal(downloadStarts,0);
 cindy.node.request=origNodeReq;

 // Start batch with ACP default effort -> sends effort: '' and forwards expectedIndexId to prevent TOCTOU swaps.
 const expectedIndex='a'.repeat(64);
 const started=await ui('go-1','start',{questions:['audio@v2'],configurations:[{model:'gemini-4-neon',harness:'acp',provider:'acp-plugin:antigravity:agy',effort:'default'}],expectedIndexId:expectedIndex});
 assert.equal(started.ok,true);
 assert.equal(calls.filter(c=>c.method==='online_inspect').at(-1).params.expectedSha256,expectedIndex);
 const planCall=calls.find(c=>c.setTeamPlan);
 assert.deepEqual(JSON.parse(JSON.stringify(planCall.setTeamPlan.plan.items[0].route)),{agentKind:'acp',providerId:'acp-plugin:antigravity:agy',model:'gemini-4-neon',effort:'',fastMode:false});

 const runId=cfg.batch.items[0].runId;
 const label='eval-'+runId.replaceAll('-','').slice(0,27);
 cindy.tasks.getTeam=async()=>({ok:true,leadWorking:false,workers:[{label,worker_id:'w1',session_id:'s1',model:'gemini-4-neon',agent_kind:'acp',effort:'',providerId:'acp-plugin:antigravity:agy',fastMode:false,working_dir:'/answers/'+runId,status:'done',completedAt:5000,startedAt:1000,acceptedAt:500,timingBasis:'host-message-window',usage:{tokens:123456,costUSD:null}}]});
 const settled=await ui('q-1','query');
 assert.equal(settled.ok,true);
 assert.equal(cfg.batch.items[0].status,'graded');

 // Remove custom ACP model cleanly.
 const removed=await ui('rm-1','remove_custom_model',{harness:'acp',provider:'acp-plugin:antigravity:agy',model:'gemini-4-neon'});
 assert.equal(removed.ok,true);
 assert.equal(cfg.customModels.length,0);
});

test('shared providers, remote computers, merged routes, remote ACP engines, and Ultrafast work end to end',async()=>{
 let bc,cfg={root:'/selected'};const calls=[],replies=[],tasks=new Map(),pickOpts=[];let seq=0;
 const mainCode=await fs.readFile(path.join(__dirname,'../main.js'),'utf8');
 let teamWorkers=[];
 const cindy={
  pickModel:async opts=>{pickOpts.push(opts);return {ok:true,route:{agentKind:'cc',providerId:'anthropic',model:'claude-opus-5-5',effort:'high',fastMode:false,agentDeviceId:'share:alice',modelGroup:'merged:anthropic'}};},
  downloads:{start:async()=>({ok:true,token:'tok'})},
  library:async x=>{if(x.op==='write'){cfg=JSON.parse(x.content);return {ok:true};}return {ok:true,content:JSON.stringify(cfg)};},
  node:{request:async x=>{
   calls.push(x);
   if(x.method==='bank')return {ok:true,result:{questions:[{key:'online:fixture:audio@v2'}]}};
   if(x.method==='online_inspect'||x.method==='online_cached')return {ok:true,result:{indexId:'a'.repeat(64),pinned:true,questions:[{key:'audio@v2',title:'Audio',installedKey:'online:fixture:audio@v2',bytes:100,expandedBytes:300}]}};
   if(x.method==='online_begin')return {ok:true,result:{operationId:'op1'}};
   if(x.method==='online_step')return {ok:true,result:{done:true,result:{bank:'/bank/fixture',key:'audio@v2'}}};
   if(x.method==='prepare')return {ok:true,result:{runId:x.params.runId,workspace:'/answers/'+x.params.runId,prompt:'Solve',authorizationScope:'Solve'}};
   if(x.method==='coordinator_plan')return {ok:true,result:{workspace:x.params.workspace,path:x.params.workspace+'/plan.json',prompt:'Coord'}};
   if(x.method==='coordinator_state')return {ok:true,result:{path:'/state.json'}};
   if(x.method==='grade'||x.method==='reconcile_result')return {ok:true,result:{status:'graded',scoreExact:'1',totalTokens:42000}};
   if(x.method==='record_failure')return {ok:true,result:{status:'failed',score:null,reason:x.params.reason}};
   if(['runs','drafts'].includes(x.method))return {ok:true,result:[]};
   return {ok:true,result:{ok:true}};
  }},
  tasks:{
   capabilities:async()=>({operations:['create','send','getRun'],remoteRoutes:true}),
   create:async x=>{calls.push({create:x});const t={taskId:'t'+(++seq),revision:1,resolvedConfig:x.route,workingDir:'/iso/'+seq,permissionMode:'auto'};tasks.set(t.taskId,t);return t;},
   get:async x=>tasks.get(x.taskId),
   startTeam:async()=>({ok:true,teamId:'team-1'}),
   setTeamPlan:async x=>{calls.push({setTeamPlan:x});return {ok:true};},
   getTeam:async()=>({ok:true,leadWorking:false,workers:teamWorkers}),
   send:async x=>{calls.push({send:x});return {runId:'r1',taskId:x.taskId,status:'running'};},
   releaseWorker:async()=>({ok:true}),
  },
  onHostMessage:()=>{},send:async()=>{},
 };
 const catalogs={
  'agent-models':{ok:true,supportsRemoteRoutes:true,models:[{id:'gpt-6-luna',name:'GPT-6 Luna',agent:'codex',providerId:'openai',providerName:'OpenAI',efforts:['medium','high'],defaultEffort:'medium',supportsFastMode:true}],locations:[{agentDeviceId:'share:alice',name:'Anthropic · Alice'},{agentDeviceId:'mac-mini',name:'Mac mini'},{agentDeviceId:'offline-mac',name:'Offline'}]},
  'agent-models?agent_device_id=share%3Aalice':{ok:true,agentDeviceId:'share:alice',models:[{id:'claude-opus-5-5',name:'Opus 5.5',agent:'claude-code',providerId:'anthropic',providerName:'Anthropic',efforts:['medium','high','max'],defaultEffort:'high',supportsFastMode:false}]},
  'agent-models?agent_device_id=mac-mini':{ok:true,agentDeviceId:'mac-mini',models:[{id:'gpt-6-luna',name:'GPT-6 Luna',agent:'codex',providerId:'openai',providerName:'OpenAI',efforts:['medium','high','xhigh'],defaultEffort:'high',supportsFastMode:true,supportsUltrafastMode:true}]},
  'agent-models?agent_device_id=share%3Afresh':{ok:true,agentDeviceId:'share:fresh',models:[{id:'claude-sonnet-5-5',name:'Sonnet 5.5',agent:'claude-code',providerId:'anthropic',providerName:'Anthropic',efforts:['medium','high'],defaultEffort:'medium',supportsFastMode:false}]},
 };
 vm.runInNewContext(mainCode,{cindy,crypto,fetch:async u=>{
  if(u==='agent-models?agent_device_id=offline-mac')return {ok:false,status:503,json:async()=>({ok:false,errorCode:'NOT_AVAILABLE'})};
  if(Object.hasOwn(catalogs,u))return {ok:true,status:200,json:async()=>catalogs[u]};
  if(u==='bank/official.json')return {ok:true,json:async()=>[]};
  return {ok:true,json:async()=>[{key:'audio@v2'}]};
 },BroadcastChannel:class{constructor(){bc=this;}postMessage(x){replies.push(x);}},Map,Error,JSON,Date,Set});
 const ui=(id,action,args={},extra={})=>bc.onmessage({data:{type:'request',id,action,args,...extra}}).then(()=>replies.find(r=>r.id===id));

 // Status exposes canUseRemoteRoutes and merges local + online shared + online remote catalogs while ignoring offline 503.
 const st=await ui('st-remote','status');
 assert.equal(st.ok,true);
 assert.equal(st.result.canUseRemoteRoutes,true);
 assert.equal(st.result.models.length,3);
 assert.ok(st.result.models.some(m=>m.model==='claude-opus-5-5'&&m.agentDeviceId==='share:alice'&&m.locationName==='Anthropic · Alice'));
 assert.ok(st.result.models.some(m=>m.model==='gpt-6-luna'&&m.agentDeviceId==='mac-mini'&&m.ultrafast===true));

 // Host picker forwards allowRemote:true and mobilePageId; merged route resolving to a shared provider succeeds.
 const pickedHost=await ui('pick-host','add_picked_model',{},{mobilePageId:'11111111-1111-1111-1111-111111111111'});
 assert.equal(pickedHost.ok,true);
 assert.deepEqual(JSON.parse(JSON.stringify(pickOpts[0])),{allowRemote:true,mobilePageId:'11111111-1111-1111-1111-111111111111'});
 assert.equal(pickedHost.result.routed,true);
 assert.equal(pickedHost.result.model.agentDeviceId,'share:alice');
 assert.equal(pickedHost.result.model.locationName,'Anthropic · Alice');

 // Direct fetch fallback finds a newly shared location not yet in cached locations.
 const freshShare=await ui('pick-fresh','add_picked_model',{route:{agentKind:'cc',providerId:'anthropic',model:'claude-sonnet-5-5',effort:'high',fastMode:false,agentDeviceId:'share:fresh'}});
 assert.equal(freshShare.ok,true);
 assert.equal(freshShare.result.model.agentDeviceId,'share:fresh');

 // Ultrafast on a remote model is preserved; Ultrafast on a non-ultrafast local model is rejected on start.
 const ultraPick=await ui('pick-ultra','add_picked_model',{route:{agentKind:'codex',providerId:'openai',model:'gpt-6-luna',effort:'xhigh',fastMode:'ultrafast',agentDeviceId:'mac-mini'}});
 assert.equal(ultraPick.ok,true);
 assert.equal(ultraPick.result.fast,'ultrafast');

 // Shared ACP plugin engine coexists cleanly with local ACP and removes independently (old Host fallback strips internal _root__ prefix).
 const localAcp=await ui('acp-local','add_picked_model',{route:{agentKind:'acp',providerId:'acp-plugin:_root__cindy-antigravity-acp:agy',model:'gemini-4-neon',effort:'high',fastMode:false}});
 const sharedAcp=await ui('acp-share','add_picked_model',{route:{agentKind:'acp',providerId:'acp-plugin:_root__cindy-antigravity-acp:agy',model:'gemini-4-neon',effort:'high',fastMode:false,agentDeviceId:'share:alice'}});
 assert.equal(localAcp.ok,true);assert.equal(sharedAcp.ok,true);
 assert.equal(localAcp.result.model.providerLabel,'cindy-antigravity-acp / agy');
 assert.equal(sharedAcp.result.model.agentDeviceId,'share:alice');
 assert.equal(sharedAcp.result.model.locationName,'Anthropic · Alice');
 assert.equal(cfg.customModels.length,2);
 await ui('rm-share-acp','remove_custom_model',{harness:'acp',provider:'acp-plugin:_root__cindy-antigravity-acp:agy',model:'gemini-4-neon',agentDeviceId:'share:alice'});
 assert.equal(cfg.customModels.length,1);
 assert.equal(cfg.customModels[0].agentDeviceId,undefined);

 // New Host /agent-models with agent:'acp' supplies real displayName, harnessName, and full efforts (superseding customModels fallback).
 catalogs['agent-models?agent_device_id=mac-mini'].models.push({id:'gemini-4-neon',name:'Gemini 4 Neon',agent:'acp',providerId:'acp-plugin:_root__cindy-antigravity-acp:agy',providerName:'Antigravity',harnessName:'Antigravity',efforts:['low','medium','high','xhigh'],defaultEffort:'medium',supportsFastMode:false});
 const remoteAcp=await ui('acp-mac-mini','add_picked_model',{route:{agentKind:'acp',providerId:'acp-plugin:_root__cindy-antigravity-acp:agy',model:'gemini-4-neon',effort:'',fastMode:false,agentDeviceId:'mac-mini'}});
 assert.equal(remoteAcp.ok,true);
 assert.equal(remoteAcp.result.model.label,'Gemini 4 Neon');
 assert.equal(remoteAcp.result.model.providerLabel,'Antigravity');
 assert.equal(remoteAcp.result.model.harnessName,'Antigravity');
 assert.equal(remoteAcp.result.model.locationName,'Mac mini');
 assert.deepEqual(JSON.parse(JSON.stringify(remoteAcp.result.model.efforts)),['low','medium','high','xhigh']);
 assert.equal(remoteAcp.result.model.custom,undefined);
 assert.equal(cfg.customModels.length,1);

 // Reject bogus agentDeviceId='local' and unsupported Ultrafast.
 assert.equal((await ui('bad-local','add_picked_model',{route:{agentKind:'cc',providerId:'anthropic',model:'claude-opus-5-5',effort:'high',fastMode:false,agentDeviceId:'local'}})).ok,false);
 assert.equal((await ui('bad-ultra','start',{questions:['audio@v2'],configurations:[{model:'gpt-6-luna',harness:'codex',provider:'openai',effort:'high',fast:'ultrafast'}]})).ok,false);

 // Start mixed batch: shared coordinator + local worker + remote Ultrafast worker.
 const started=await ui('go-mixed','start',{questions:['audio@v2'],configurations:[
  {model:'claude-opus-5-5',harness:'claude-code',provider:'anthropic',effort:'high',agentDeviceId:'share:alice'},
  {model:'gpt-6-luna',harness:'codex',provider:'openai',effort:'high'},
  {model:'gpt-6-luna',harness:'codex',provider:'openai',effort:'xhigh',agentDeviceId:'mac-mini',fast:'ultrafast'},
 ]});
 assert.equal(started.ok,true);
 const createCall=calls.find(c=>c.create);
 assert.deepEqual(JSON.parse(JSON.stringify(createCall.create.route)),{agentKind:'cc',providerId:'anthropic',model:'claude-opus-5-5',effort:'high',fastMode:false,agentDeviceId:'share:alice'});
 const planCall=calls.find(c=>c.setTeamPlan);
 assert.deepEqual(JSON.parse(JSON.stringify(planCall.setTeamPlan.plan.items.map(i=>i.route))),[
  {agentKind:'cc',providerId:'anthropic',model:'claude-opus-5-5',effort:'high',fastMode:false,agentDeviceId:'share:alice'},
  {agentKind:'codex',providerId:'openai',model:'gpt-6-luna',effort:'high',fastMode:false},
  {agentKind:'codex',providerId:'openai',model:'gpt-6-luna',effort:'xhigh',fastMode:'ultrafast',agentDeviceId:'mac-mini'},
 ]);

 // Verify settlement:
 // 1. Shared worker when Host getTeam omits agentDeviceId -> accepted and graded!
 // 2. Local worker when Host getTeam reports matching agentDeviceId:null -> accepted and graded!
 // 3. Remote worker when Host getTeam reports mismatched agentDeviceId:'share:wrong' -> blocked (not scored)!
 const [it0,it1,it2]=cfg.batch.items;
 const lbl=r=>'eval-'+r.replaceAll('-','').slice(0,27);
 teamWorkers=[
  {label:lbl(it0.runId),worker_id:'w0',session_id:'s0',model:'claude-opus-5-5',agent_kind:'cc',effort:'high',providerId:'anthropic',fastMode:false,working_dir:'/answers/'+it0.runId,status:'done',completedAt:5000},
  {label:lbl(it1.runId),worker_id:'w1',session_id:'s1',model:'gpt-6-luna',agent_kind:'codex',effort:'high',providerId:'openai',fastMode:false,agentDeviceId:null,working_dir:'/answers/'+it1.runId,status:'done',completedAt:5000},
  {label:lbl(it2.runId),worker_id:'w2',session_id:'s2',model:'gpt-6-luna',agent_kind:'codex',effort:'xhigh',providerId:'openai',fastMode:'ultrafast',agentDeviceId:'share:wrong',working_dir:'/answers/'+it2.runId,status:'done',completedAt:5000},
 ];
 const settled=await ui('q-mixed','query');
 assert.equal(settled.ok,true);
 assert.equal(cfg.batch.items[0].status,'graded');
 assert.equal(cfg.batch.items[1].status,'graded');
 assert.equal(cfg.batch.items[2].status,'blocked');
 assert.match(cfg.batch.items[2].error,/不匹配/);
});

test('totalTokens aggregates truthfully and exports strip secrets, paths and raw provider IDs',()=>{
 const q1={questionId:'q1',title:'Q1',revision:'v1',releaseHash:'r1',distributionHash:'d1'};
 const q2={questionId:'q2',title:'Q2',revision:'v1',releaseHash:'r2',distributionHash:'d2'};
 const secretRow={...q1,runId:'run-1',bank:'/Users/secret/private-bank',workspace:'/Users/secret/ws',model:'gemini-4-neon',harness:'acp',provider:'acp-plugin:antigravity:agy~secret123',effort:'xhigh',status:'graded',scoreExact:'1',totalTokens:1500000,costUSD:1.25,gradedAt:'2026-12-05T00:00:00Z',rawChat:'SECRET_PROMPT_LEAK',apiKey:'sk-secret-12345',reason:'should not leak'};
 const row2={...q2,runId:'run-2',bank:'/Users/secret/private-bank',model:'gemini-4-neon',harness:'acp',provider:'acp-plugin:antigravity:agy~secret123',effort:'xhigh',status:'graded',scoreExact:'1/2',totalTokens:500000,costUSD:0.75,gradedAt:'2026-12-05T00:05:00Z'};
 const rowMissingTok={...q2,runId:'run-3',bank:'/Users/secret/private-bank',model:'opus',harness:'claude-code',provider:'anthropic-private',effort:'high',status:'graded',scoreExact:'1',totalTokens:null,costUSD:2,gradedAt:'2026-12-05T00:05:00Z'};

 const pub=publicResult(secretRow);
 assert.equal(pub.totalTokens,1500000);
 assert.equal(pub.rawChat,undefined);
 assert.equal(pub.apiKey,undefined);
 assert.equal(pub.workspace,undefined);

 const gs=aggregate([publicResult(secretRow),publicResult(row2),publicResult(rowMissingTok)],[q1,q2],'latest');
 const acpGroup=gs.find(g=>g.model==='gemini-4-neon');
 const opusGroup=gs.find(g=>g.model==='opus');
 assert.equal(acpGroup.totalTokens,2000000);
 assert.equal(acpGroup.costUSD,2);
 assert.equal(opusGroup.totalTokens,null);

 for(const html of [report([secretRow,row2],'en'),standingsReport([publicResult(secretRow),publicResult(row2)],{title:'Eval v2',mode:'latest',questions:[q1,q2],locale:'en'})]){
  assert.match(html,/1\.50M|2\.00M/);
  assert.doesNotMatch(html,/\/Users\/secret|SECRET_PROMPT_LEAK|sk-secret-12345|acp-plugin:antigravity|secret123/);
 }
});

test('continuous metric scoring enforces hard gates, supports linear/log scales, calibrates and exports safely',async()=>{
 const metricSpec={
  id:'perf-demo',revision:'v1',scoringVersion:'v1',title:'Memory & Speedup',
  groups:[
   {id:'mem',weight:'1/2',mode:'metric',gate:['correctness_ok'],metric:{id:'heap_kb',label:'Heap <alloc>',unit:'KB',direction:'lower',baseline:10000,target:100,scale:'log'}},
   {id:'spd',weight:'1/2',mode:'metric',gate:['correctness_ok'],metric:{id:'speedup',label:'Throughput',unit:'×',direction:'higher',baseline:1,target:10,scale:'linear'}}
  ]
 };
 assert.deepEqual([...validateSpec(metricSpec)],['correctness_ok']);
 // Invalid metric specs are rejected.
 assert.throws(()=>validateSpec({...metricSpec,groups:[{id:'bad',weight:'1',mode:'metric',metric:{id:'x',direction:'lower',baseline:10,target:20}}]}),/bounds/);
 assert.throws(()=>validateSpec({...metricSpec,groups:[{id:'bad',weight:'1',mode:'metric',metric:{id:'x',direction:'lower',baseline:10,target:0,scale:'log'}}]}),/scale/);
 assert.throws(()=>validateSpec({...metricSpec,groups:[{id:'bad',weight:'1',mode:'metric',items:['a'],metric:{id:'x',direction:'lower',baseline:10,target:1}}]}),/Invalid metric group/);
 assert.throws(()=>validateSpec({...metricSpec,groups:[{id:'bad',weight:'1',mode:'metric',metric:{id:'x',direction:'higher',baseline:-1e308,target:1e308}}]}),/specification/);
 assert.throws(()=>validateSpec({...metricSpec,groups:[{id:'bad',weight:'1',mode:'metric',metric:{id:'x',direction:'lower',baseline:1e100,target:1e100*(1-2**-51),scale:'log'}}]}),/scale/);
 assert.throws(()=>score({id:'bool-only',revision:'v1',scoringVersion:'v1',title:'B',groups:[{id:'g',weight:'1',mode:'all',items:['a']}]},{a:true},{extra:1}),/metric result/);

 // Baseline scores 0 even when correctness gate passes.
 const baseScore=score(metricSpec,{correctness_ok:true},{heap_kb:10000,speedup:1});
 assert.equal(baseScore.exact,'0');
 assert.equal(baseScore.value,0);
 assert.equal(baseScore.metrics[0].beatTarget,false);

 // Cheating (deleting features to look fast/small) fails hard gate -> 0 score.
 const cheatScore=score(metricSpec,{correctness_ok:false},{heap_kb:1,speedup:500});
 assert.equal(cheatScore.exact,'0');
 assert.equal(cheatScore.metrics[0].gatePassed,false);

 // Intermediate improvement scores strictly between 0 and 1 (log midpoint 1000 KB = 0.5; linear 5.5x = 0.5).
 const midScore=score(metricSpec,{correctness_ok:true},{heap_kb:1000,speedup:5.5});
 assert.equal(midScore.exact,'1/2');
 assert.equal(midScore.value,0.5);

 // Unreached near-target value must never round up to exact 1.
 const nearSpec={id:'near',revision:'v1',scoringVersion:'v1',title:'Near',groups:[{id:'m',weight:'1',mode:'metric',metric:{id:'x',direction:'higher',baseline:0,target:100,scale:'linear'}}]};
 const nearScore=score(nearSpec,{},{x:99.96});
 assert.equal(nearScore.exact,'999/1000');
 assert.ok(nearScore.value<1);

 // Beating target caps score at 1 while preserving exact raw numbers & beatTarget=true.
 const superScore=score(metricSpec,{correctness_ok:true},{heap_kb:25,speedup:24.5});
 assert.equal(superScore.exact,'1');
 assert.equal(superScore.metrics[0].value,25);
 assert.equal(superScore.metrics[0].beatTarget,true);
 assert.equal(superScore.metrics[1].value,24.5);
 assert.equal(superScore.metrics[1].beatTarget,true);

 // End-to-end calibration, freeze, prepare, grade, and sanitized multilingual HTML export.
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'eval-metric-'));
 try{
  const d=await dispatch('draft',{root,id:'perf-demo',revision:'v1',records:[{sessionId:'selected',text:'Perf benchmark'}]});
  const dir=d.directory;
  for(const sub of ['candidate','reference','controls/incomplete','author'])await fs.mkdir(path.join(dir,sub),{recursive:true});
  await fs.writeFile(path.join(dir,'question.json'),JSON.stringify(metricSpec));
  await fs.writeFile(path.join(dir,'candidate/val.json'),JSON.stringify({ok:true,heap_kb:10000,speedup:1}));
  await fs.writeFile(path.join(dir,'controls/incomplete/val.json'),JSON.stringify({ok:true,heap_kb:1000,speedup:5.5}));
  await fs.writeFile(path.join(dir,'reference/val.json'),JSON.stringify({ok:true,heap_kb:50,speedup:12.5}));
  await fs.writeFile(path.join(dir,'author/grade.py'),"import pathlib,json,sys\nv=json.loads((pathlib.Path(sys.argv[1])/'val.json').read_text())\npathlib.Path(sys.argv[2]).write_text(json.dumps({'status':'graded','items':{'correctness_ok':bool(v['ok'])},'metrics':{'heap_kb':v['heap_kb'],'speedup':v['speedup']}}))\n");
  const cal=await dispatch('calibrate',{root,id:'perf-demo',revision:'v1'});
  assert.equal(cal.ok,true);
  assert.equal(cal.results[0].scoreExact,'0');
  assert.equal(cal.results[1].scoreExact,'1');
  assert.equal(cal.results[2].scoreExact,'1/2');
  assert.equal(cal.results[1].metrics[0].beatTarget,true);

  const frozen=await dispatch('freeze',{root,checkId:cal.checkId});
  assert.equal(frozen.key,'custom:perf-demo@v1');
  const prepared=await dispatch('prepare',{root,question:frozen.key,model:'ModelA',harness:'codex',effort:'high',provider:'openai'});
  await fs.writeFile(path.join(prepared.workspace,'val.json'),JSON.stringify({ok:true,heap_kb:25,speedup:18.2}));
  const graded=await dispatch('grade',{root,runId:prepared.runId,receipt:{channel:'Orca Worker',sessionId:'s1',workerId:'w1',completedAt:5000,startedAt:1000,acceptedAt:500,usage:{tokens:42000,costUSD:0.12}}});
  assert.equal(graded.status,'graded');
  assert.equal(graded.scoreExact,'1');
  assert.equal(graded.metrics[0].value,25);
  assert.equal(graded.metrics[1].value,18.2);

  for(const locale of ['zh-CN','en']){
   const r1=await dispatch('export',{root,runIds:[prepared.runId],locale});
   const r2=await dispatch('export',{root,runIds:[prepared.runId],locale,standings:{title:'Perf Bank',mode:'latest',questions:[{questionId:graded.questionId,title:graded.question,revision:graded.revision,releaseHash:graded.releaseHash,distributionHash:graded.distributionHash}]}});
   for(const html of [r1.html,r2.html]){
    assert.ok(html.includes('Heap &lt;alloc&gt;: 25 KB (-99.8%) ★'));
    assert.ok(html.includes('Throughput: 18.2× ★'));
    assert.ok(!html.includes('<alloc>'));
    if(locale==='en')assert.doesNotMatch(html,/[\u3400-\u9fff]/);
   }
  }
 }finally{await fs.rm(root,{recursive:true,force:true});}
});

test('metric calibration allows frontier headroom above human reference while enforcing gates and ordering',async()=>{
 const headroomSpec={
  id:'perf-headroom',revision:'v1',scoringVersion:'v1',title:'Headroom Metric',environment:'any',
  groups:[
   {id:'mem',weight:'1/2',mode:'metric',gate:['correct'],metric:{id:'heap_kb',label:'Heap',unit:'KB',direction:'lower',baseline:1000,target:10,scale:'log'}},
   {id:'spd',weight:'1/2',mode:'metric',gate:['correct'],metric:{id:'speedup',label:'Speedup',unit:'×',direction:'higher',baseline:1,target:100,scale:'log'}}
  ]
 };
 const runCase=async(id,refVal,incVal,baseVal={ok:true,heap_kb:1000,speedup:1})=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'eval-headroom-'));
  try{
   const d=await dispatch('draft',{root,id,revision:'v1',records:[{sessionId:'s',text:'Headroom'}]});
   const dir=d.directory;
   for(const sub of ['candidate','reference','controls/incomplete','author'])await fs.mkdir(path.join(dir,sub),{recursive:true});
   await fs.writeFile(path.join(dir,'question.json'),JSON.stringify({...headroomSpec,id}));
   await fs.writeFile(path.join(dir,'candidate/val.json'),JSON.stringify(baseVal));
   await fs.writeFile(path.join(dir,'reference/val.json'),JSON.stringify(refVal));
   await fs.writeFile(path.join(dir,'controls/incomplete/val.json'),JSON.stringify(incVal));
   await fs.writeFile(path.join(dir,'author/grade.py'),"import pathlib,json,sys\nv=json.loads((pathlib.Path(sys.argv[1])/'val.json').read_text())\npathlib.Path(sys.argv[2]).write_text(json.dumps({'status':'graded','items':{'correct':bool(v['ok'])},'metrics':{'heap_kb':v['heap_kb'],'speedup':v['speedup']}}))\n");
   return await dispatch('calibrate',{root,id,revision:'v1'});
  }finally{await fs.rm(root,{recursive:true,force:true});}
 };
 // Human reference lands at ~0.75 (well below target 10 KB / 100x) leaving room for models to beat it.
 const pass=await runCase('h-pass',{ok:true,heap_kb:31.6,speedup:31.6},{ok:true,heap_kb:316,speedup:3.16});
 assert.equal(pass.ok,true);
 assert.ok(pass.results[1].scoreExact!=='1');
 // Reference below 0.5 floor fails calibration.
 const tooLow=await runCase('h-low',{ok:true,heap_kb:400,speedup:2.5},{ok:true,heap_kb:800,speedup:1.2});
 assert.equal(tooLow.ok,false);
 // Reference failing gate fails calibration even with extreme metric numbers.
 const badGate=await runCase('h-gate',{ok:false,heap_kb:1,speedup:500},{ok:true,heap_kb:500,speedup:2});
 assert.equal(badGate.ok,false);
 // Incomplete tying or beating reference fails calibration.
 const tied=await runCase('h-tie',{ok:true,heap_kb:31.6,speedup:31.6},{ok:true,heap_kb:31.6,speedup:31.6});
 assert.equal(tied.ok,false);
});
test('default and official banks are pinned and every question key is unique across banks',async()=>{
 const fsSync=require('node:fs'),p=require('node:path');
 const official=JSON.parse(fsSync.readFileSync(p.join(__dirname,'../bank/official.json'),'utf8'));
 const defaults=JSON.parse(fsSync.readFileSync(p.join(__dirname,'../bank/catalog.json'),'utf8'));
 assert.match(PINNED_INDICES[DEFAULT_INDEX_URL]||'',/^[a-f0-9]{64}$/,DEFAULT_INDEX_URL+' must be pinned');
 assert.match(PINNED_INDICES['https://github.com/makecindy/eval-bank/releases/download/cindy-eval-v3-20261210/index.json']||'',/^[a-f0-9]{64}$/,'v3 index pin must remain built in');
 assert.match(PINNED_INDICES['https://github.com/makecindy/eval-bank/releases/download/cindy-eval-v2-20261206/index.json']||'',/^[a-f0-9]{64}$/,'v2 index pin must remain built in');
 assert.ok(Array.isArray(defaults)&&defaults.length===10);
 assert.ok(Array.isArray(official));
 const ids=new Set(),keys=new Set();
 for(const q of defaults){
  assert.match(q.key,/^[a-z0-9][\w.-]*@[\w.-]+$/);assert.equal(q.key.split('@')[1],q.revision);
  assert.equal(keys.has(q.key),false,q.key+' appears more than once in catalog');keys.add(q.key);
  assert.equal(typeof q.title,'string');
  assert.match(q.releaseHash||'',/^[a-f0-9]{64}$/,q.key+' releaseHash must be pinned');
  assert.match(q.distributionHash||'',/^[a-f0-9]{64}$/,q.key+' distributionHash must be pinned');
  assert.match(q.installedKey||'',new RegExp('^online:[a-f0-9]{64}:'+q.key.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'$'),q.key+' installedKey must match online:<sha256>:<key>');
 }
 for(const b of official){
  assert.match(b.id,/^[\w.-]{1,64}$/);assert.equal(ids.has(b.id),false);ids.add(b.id);
  assert.equal(typeof b.name,'string');assert.equal(typeof b.description,'string');assert.equal(typeof b.note,'string');
  assert.match(PINNED_INDICES[b.indexUrl]||'',/^[a-f0-9]{64}$/,b.indexUrl+' must be pinned');
  assert.notEqual(b.indexUrl,DEFAULT_INDEX_URL);
  assert.ok(b.questions.length>0);
  for(const q of b.questions){
   assert.match(q.key,/^[a-z0-9][\w.-]*@[\w.-]+$/);assert.equal(q.key.split('@')[1],q.revision);
   assert.equal(keys.has(q.key),false,q.key+' appears in more than one bank');keys.add(q.key);
   assert.equal(typeof q.title,'string');
  }
 }
});
