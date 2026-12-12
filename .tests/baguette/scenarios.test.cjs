'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),vm=require('node:vm');
const {validateScenario,createScenarios}=require('../../cindy-simulator/node/scenarios.cjs');
const {createRuntime}=require('../../cindy-simulator/node/runtime.cjs');
const {createTaskBindings}=require('../../cindy-simulator/node/tasks.cjs');
const network=require('../../cindy-simulator/node/android/network.cjs');
const id='AAAAAAAA-0000-4000-8000-000000000001',session='task-one',pkg='com.example.game';
const scenario={schemaVersion:1,name:'Offline reconnect',platform:'android',bundleId:pkg,description:'Test reconnect.',steps:[{type:'network',profile:'offline'},{type:'wait_text',text:'Reconnecting',timeout:20},{type:'network',profile:'clear'},{type:'checkpoint',prompt:'Confirm play recovered.'}]};
const device={udid:id,platform:'android',state:'Booted',name:'Game phone',runtime:'android:36',deviceType:'android:phone'};
const snapshot={wifi:true,mobileData:true,profileKnown:false,baselineConsentRequired:true,warning:'Shaping is unreadable.'};
async function fixture(t,{override=async()=>undefined,runtime=false}={}){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'cindy-scenario-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  let clock=1733200000000;const now=()=>clock,calls=[],tasks=createTaskBindings(path.join(root,'tasks.json'));
  tasks.activity(session,id,now());
  const dispatch=async(method,p={},deadline)=>{
    calls.push({method,p,deadline});const custom=await override(method,p,deadline);if(custom!==undefined)return custom;
    if(method==='devices')return {devices:[runtime?device:{...device,usage:'active',thisTaskActive:true,activeTasks:1}]};
    if(method==='app_info')return {bundleId:pkg,installed:true,versionCode:'1'};
    if(method==='scenario_network_snapshot')return {ok:true,snapshot:{...snapshot}};
    if(method==='scenario_network_apply')return {ok:true,execution:'executed',applied:['wifi','mobileData'],network:p.profile};
    if(method==='scenario_network_restore_baseline')return {ok:true,execution:'executed',radiosVerified:true,applied:['speed','latency','wifi','mobileData']};
    if(method==='wait_for')return {met:true,timedOut:false,screenshot:{path:'/private/screenshot.jpg'}};
    if(method==='screenshot')return {path:'/private/screenshot.jpg',capturedAt:new Date(now()).toISOString()};
    if(method==='logs')return {process:p.bundleId,lines:['current PID log'],note:'Only current PID; no absence-of-crash assertion.'};
    if(method==='launch_app')return {appLaunched:true,appTerminated:false,execution:'executed'};
    if(method==='device_hold')return {running:false};
    if(['tap','shutdown'].includes(method))return {execution:'executed'};
    throw Error('Unexpected core method '+method);
  };
  const service=runtime?createRuntime({dispatch,settingsFile:path.join(root,'settings.json'),scenarioRoot:root,now,tasks,sleep:async()=>{}}):createScenarios({root,dispatch,now});
  return {root,service,calls,tasks,now,advance:ms=>clock+=ms};
}
const args=record=>({id:record.scenario.id,udid:id,_task:session});
const confirm=(a,p)=>({...a,_scenarioConfirmed:true,confirmed:true,acceptBaseline:true,previewHash:p.previewHash,expectedPreviewHash:p.previewHash});
const mutations=calls=>calls.filter(c=>['scenario_network_apply','scenario_network_restore_baseline','launch_app','tap','shutdown'].includes(c.method));

test('scenario JSON rejects executable fields, invalid values and oversized definitions',()=>{
  assert.deepEqual(validateScenario(scenario),scenario);
  for(const bad of [null,{...scenario,schemaVersion:2},{...scenario,udid:id},{...scenario,path:'/outside'}, {...scenario,steps:[{type:'shell',command:'rm'}]}, {...scenario,steps:[{type:'network',profile:{latency:1,loss:10}}]}, {...scenario,steps:[{type:'network',profile:'__proto__'}]}, {...scenario,steps:[{type:'wait_text',text:'a',timeout:'30'}]}, {...scenario,steps:Array(25).fill({type:'screenshot'})},{...scenario,description:'x'.repeat(128*1024)}])assert.throws(()=>validateScenario(bad));
});
test('local drafts serialize concurrent writes, preserve collision protection and export only portable data',async t=>{
  const f=await fixture(t),saved=await f.service.save(scenario);
  await Promise.all(Array.from({length:8},(_,i)=>f.service.save({...scenario,name:'Draft '+i})));
  assert.equal((await f.service.list()).scenarios.length,9);
  await assert.rejects(f.service.save(scenario),e=>e.code==='SCENARIO_NAME_EXISTS');
  await assert.rejects(f.service.importJson({json:'{'}),e=>e.code==='SCENARIO_INVALID');
  await assert.rejects(f.service.importJson({json:' '.repeat(128*1024+1)}),e=>e.code==='SCENARIO_INVALID');
  const exported=await f.service.exportJson(saved.scenario.id);assert.deepEqual(JSON.parse(exported.json),scenario);
  assert.doesNotMatch(exported.json,/udid|runId|screenshot.jpg|_task/);assert.equal(f.calls.length,0);
  const presets=f.service.presets().presets;assert.equal(presets.length,2);presets.forEach(p=>validateScenario(p.scenario));
  await f.service.importJson({json:JSON.stringify({...scenario,name:'Imported'})});assert.equal(f.calls.length,0);
});
test('preflight rejects competing tasks, busy devices, wrong packages and uninstalled Apps without writes',async t=>{
  for(const mode of ['missing','ios','other-task','two-tasks','busy','read-busy','uninstalled','wrong-package'])await t.test(mode,async t=>{
    const f=await fixture(t,{override:async method=>{
      if(method==='devices')return {devices:mode==='missing'?[]:[{...device,platform:mode==='ios'?'ios':'android',usage:'active',thisTaskActive:mode!=='other-task',activeTasks:mode==='two-tasks'?2:1,...(mode==='busy'?{operation:{name:'app_install'}}:{}),...(mode==='read-busy'?{scenarioReadBusy:true}:{})}]};
      if(method==='app_info')return {installed:mode!=='uninstalled',bundleId:pkg};
    }});
    const saved=await f.service.save(mode==='wrong-package'?{...scenario,steps:[{type:'logs',bundleId:'com.example.other'}]}:scenario);
    await assert.rejects(f.service.preview(args(saved)));assert.equal(mutations(f.calls).length,0);
  });
});
test('preview is read-only, hashes task/radios/draft, and always discloses baseline restoration',async t=>{
  let wifi=true;const f=await fixture(t,{override:async method=>method==='scenario_network_snapshot'?{ok:true,snapshot:{...snapshot,wifi,profileKnown:true}}:undefined});
  const saved=await f.service.save(scenario),a=args(saved),p=await f.service.preview(a);
  assert.equal(p.previewOnly,true);assert.equal(p.preview.baselineConsentRequired,true);assert.match(p.preview.restore,/original.*cannot be read/);
  assert.equal(mutations(f.calls).length,0);assert.equal((await f.service.preview(a)).previewHash,p.previewHash);
  assert.notEqual((await f.service.preview({...a,_task:'another-task'})).previewHash,p.previewHash);
  wifi=false;await assert.rejects(f.service.execute(confirm(a,p)),e=>e.code==='SCENARIO_PREVIEW_STALE');
  wifi=true;await f.service.save({...scenario,description:'Updated'}, {replaceId:saved.scenario.id});
  await assert.rejects(f.service.execute(confirm(a,p)),e=>e.code==='SCENARIO_PREVIEW_STALE');assert.equal(mutations(f.calls).length,0);
});
test('execution stops after failed assertion, marks later steps not_run, restores and saves retrievable evidence',async t=>{
  const f=await fixture(t,{override:async method=>method==='wait_for'?{met:false,timedOut:true,screenshot:{path:'/private/failure.jpg'}}:undefined});
  const saved=await f.service.save(scenario),a=args(saved),p=await f.service.preview(a),result=await f.service.execute(confirm(a,p));
  assert.equal(result.run.overall,'failed');assert.deepEqual(result.run.steps.map(s=>s.status),['completed','failed','not_run','not_run']);
  assert.equal(result.run.steps[1].result.screenshot,'/private/failure.jpg');assert.equal(result.run.restore.ok,true);assert.equal(result.run.restore.shapingVerified,false);
  assert.deepEqual(mutations(f.calls).map(c=>c.method),['scenario_network_apply','scenario_network_restore_baseline']);
  const report=await f.service.report(result.run.runId);assert.equal(report.run.runId,result.run.runId);
  assert.equal((await f.service.reports()).reports[0].overall,'failed');
  await assert.rejects(f.service.report('../drafts'),e=>e.code==='SCENARIO_REPORT_INVALID');
  assert.equal((await fs.stat(result.report.path)).mode&0o777,0o600);
  assert.equal(require('node:crypto').createHash('sha256').update(await fs.readFile(result.report.path)).digest('hex'),result.report.sha256);
});
test('an expired step budget uses its reserved restoration deadline, never the expired one',async t=>{
  let f;f=await fixture(t,{override:async method=>{if(method==='wait_for'){f.advance(80000);throw Object.assign(Error('time limit'),{code:'TIME_BUDGET_EXHAUSTED',execution:'not_executed'});}}});
  const saved=await f.service.save(scenario),a=args(saved),p=await f.service.preview(a),result=await f.service.execute({...confirm(a,p),_deadline:f.now()+110000});
  const write=f.calls.find(c=>c.method==='scenario_network_apply'),restore=f.calls.find(c=>c.method==='scenario_network_restore_baseline');
  assert.equal(write.deadline,f.now());assert.ok(restore.deadline>f.now());assert.equal(restore.deadline-write.deadline,28000);
  assert.equal(result.run.restore.ok,true);assert.equal(f.calls.filter(c=>c.method==='scenario_network_apply').length,1);
});
test('unknown or partial network changes stop immediately and still restore, with no replay',async t=>{
  for(const throws of [true,false])await t.test(String(throws),async t=>{
    const f=await fixture(t,{override:async method=>{if(method==='scenario_network_apply'){if(throws)throw Error('lost response');return {ok:false,execution:'unknown',applied:['wifi'],stateError:{code:'DISCONNECTED'}};}}});
    const saved=await f.service.save(scenario),a=args(saved),p=await f.service.preview(a),result=await f.service.execute(confirm(a,p));
    assert.equal(result.run.execution,'unknown');assert.equal(result.run.restore.ok,true);
    assert.deepEqual(mutations(f.calls).map(c=>c.method),['scenario_network_apply','scenario_network_restore_baseline']);
    assert.equal(f.calls.some(c=>c.method==='wait_for'),false);
  });
});
test('launch and evidence-only runs preserve App data and never trigger network restoration',async t=>{
  for(const launchFailed of [true,false])await t.test(String(launchFailed),async t=>{
    const f=await fixture(t,{override:async method=>method==='launch_app'&&launchFailed?{appLaunched:false,execution:'unknown',launchError:{code:'LOST'}}:undefined});
    const saved=await f.service.save({...scenario,steps:[{type:'launch',bundleId:pkg},{type:'logs',bundleId:pkg},{type:'screenshot'}]}),a=args(saved),p=await f.service.preview(a),r=await f.service.execute(confirm(a,p));
    const launch=f.calls.find(c=>c.method==='launch_app');assert.equal(launch.p.relaunch,false);assert.equal(launch.p.showViewer,false);
    assert.equal(p.preview.baselineConsentRequired,false);assert.equal(f.calls.some(c=>c.method.includes('network')),false);assert.equal(r.run.restore.execution,'not_executed');assert.equal(r.run.overall,launchFailed?'failed':'needs_review');
  });
});
test('manual checks and missing log PID remain needs_review; passing only means configured text assertions passed',async t=>{
  for(const mode of ['manual','no-pid','asserted','restore-failed'])await t.test(mode,async t=>{
    const f=await fixture(t,{override:async method=>{
      if(method==='logs'&&mode==='no-pid')return {lines:[],processRunning:false,note:'PID is absent; old PID not checked.'};
      if(method==='scenario_network_restore_baseline'&&mode==='restore-failed')return {ok:false,execution:'unknown',stateError:{code:'RESTORE_FAILED'}};
    }});
    const steps=mode==='manual'?[{type:'checkpoint',prompt:'Check business outcome'},{type:'network',profile:'offline'}]:mode==='no-pid'?[{type:'logs',bundleId:pkg},{type:'network',profile:'offline'}]:[{type:'network',profile:'3g'},{type:'wait_text',text:'Ready'}];
    const saved=await f.service.save({...scenario,steps}),a=args(saved),p=await f.service.preview(a),r=await f.service.execute(confirm(a,p));
    assert.equal(r.run.overall,mode==='asserted'?'passed':'needs_review');
    if(['manual','no-pid'].includes(mode)){assert.equal(r.run.steps[1].status,'not_run');assert.equal(mutations(f.calls).length,0);}
  });
});
test('observation errors cannot become failed business assertions or passing runs',async t=>{
  for(const type of ['wait_text','screenshot','logs'])await t.test(type,async t=>{
    const method={wait_text:'wait_for',screenshot:'screenshot',logs:'logs'}[type];
    const f=await fixture(t,{override:async m=>{if(m===method)throw Object.assign(Error('Observation unavailable'),{code:'OBSERVATION_UNAVAILABLE',execution:'not_executed'});}});
    const step=type==='wait_text'?{type,text:'Ready'}:type==='logs'?{type,bundleId:pkg}:{type};
    const saved=await f.service.save({...scenario,steps:[{type:'network',profile:'offline'},step,{type:'network',profile:'clear'}]}),a=args(saved),p=await f.service.preview(a),result=await f.service.execute(confirm(a,p));
    assert.equal(result.run.overall,'needs_review');assert.equal(result.run.steps[1].status,'needs_review');assert.equal(result.run.steps[2].status,'not_run');assert.equal(result.run.restore.ok,true);
  });
});
test('swallowed observation failures and exhausted budgets never become game assertion failures',async t=>{
  for(const mode of ['observation','budget'])await t.test(mode,async t=>{
    const wait=mode==='observation'
      ?{met:false,timedOut:true,reason:'Not visible after 15 s: "Login".',screenshot:{error:'capture connection timed out'},observationErrors:[{code:'SCREENSHOT_TIMEOUT',message:'capture connection timed out'}]}
      :{met:false,timedOut:true,budgetExhausted:true};
    const f=await fixture(t,{override:async method=>method==='wait_for'?wait:undefined});
    const saved=await f.service.save(scenario),a=args(saved),p=await f.service.preview(a),result=await f.service.execute(confirm(a,p));
    assert.equal(result.run.overall,'needs_review');assert.equal(result.run.steps[1].status,'needs_review');assert.equal(result.run.steps[1].execution,'unknown');
    assert.equal(result.run.steps[2].status,'not_run');assert.equal(result.run.restore.ok,true);
    assert.deepEqual(result.run.steps[1].result.observationErrors,mode==='observation'?wait.observationErrors:[]);
    assert.equal(result.run.steps[1].result.budgetExhausted,mode==='budget');
    assert.equal((await f.service.report(result.run.runId)).run.steps[1].status,'needs_review');
  });
});
test('oversized reports truncate scoped logs before saving and remain readable',async t=>{
  const lines=Array.from({length:120},()=>'长'.repeat(800));
  const steps=Array.from({length:20},()=>({type:'logs',bundleId:pkg,last_seconds:120,level:'info'}));
  const f=await fixture(t,{override:async method=>method==='logs'?{lines:[...lines],process:pkg,processRunning:true,total:lines.length}:undefined});
  const saved=await f.service.save({...scenario,steps}),a=args(saved),p=await f.service.preview(a),result=await f.service.execute(confirm(a,p));
  assert.equal(result.run.reportError,undefined);assert.ok(result.report);
  assert.ok(result.run.reportTruncation.linesRemoved>0);assert.match(result.run.reportTruncation.reason,/truncated/);
  assert.ok((await fs.stat(result.report.path)).size<=4*1024*1024);
  const report=await f.service.report(result.run.runId);assert.equal(report.run.runId,result.run.runId);
  assert.equal(report.run.steps.every(s=>s.result.lines.length<120),true);
  assert.equal(require('node:crypto').createHash('sha256').update(await fs.readFile(result.report.path)).digest('hex'),result.report.sha256);
});
test('report persistence errors retain the completed run and never replay device actions',async t=>{
  const f=await fixture(t),saved=await f.service.save(scenario),a=args(saved),p=await f.service.preview(a);
  await fs.writeFile(path.join(f.root,'scenarios','runs'),'blocked');
  const result=await f.service.execute(confirm(a,p));assert.equal(result.report,null);assert.equal(result.run.reportError.code,'REPORT_SAVE_FAILED');assert.equal(result.run.steps.length,4);assert.match(result.nextAction,/do not rerun/);
  assert.equal(f.calls.filter(c=>c.method==='scenario_network_apply').length,2);
});
test('runtime uses real task annotations, requires the logic-page confirmation marker, and normalizes before locking',async t=>{
  let started,release;const pending=new Promise(r=>release=r),entered=new Promise(r=>started=r);
  const f=await fixture(t,{runtime:true,override:async method=>{if(method==='scenario_network_apply'){started();await pending;return {ok:true,execution:'executed'};}}});
  const saved=await f.service.request('scenario_save',{scenario}),a={...args(saved),udid:id.toLowerCase()};
  const devices=await f.service.request('scenario_devices',{_task:session});assert.equal(devices.devices[0].thisTaskActive,true);assert.equal(devices.devices[0].activeTasks,1);
  const p=await f.service.request('scenario_preview',a);assert.equal(p.preview.device.udid,id);
  await assert.rejects(f.service.request('scenario_execute',{...a,confirmed:true}),e=>e.code==='SCENARIO_CONFIRMATION_REQUIRED');
  const run=f.service.request('scenario_execute',confirm(a,p));await entered;
  await assert.rejects(f.service.request('shutdown',{udid:id}),e=>e.code==='BUSY');
  const busy=(await f.service.request('scenario_devices',{_task:session})).devices[0];assert.equal(busy.operation.name,'scenario-execution');
  await f.service.checkIdle();assert.equal(f.calls.some(c=>c.method==='shutdown'),false);
  // A task taking activity during execution prevents subsequent test steps,
  // but never prevents the already-authorized network restoration.
  f.tasks.activity('task-two',id,f.now());release();const result=await run;
  assert.equal(result.run.steps[1].error.code,'SCENARIO_DEVICE_NOT_READY');assert.equal(result.run.restore.ok,true);
  assert.equal(f.calls.some(c=>c.method==='wait_for'),false);
});
test('network state never trusts historical profiles; partial writes are unknown and restoration still attempts the radios',async()=>{
  let wifi=false,data=false,failSpeed=false,failData=false;const commands=[];
  const devices={adb:async(_d,args)=>{
    commands.push(args.join(' '));
    if(args.includes('wifi_on'))return {stdout:wifi?'1':'0'};
    if(args.includes('mobile_data'))return {stdout:data?'1':'0'};
    if(args.includes('speed')&&failSpeed)throw Error('console unavailable');
    if(args.includes('svc')){if(args.includes('data')&&failData)throw Error('lost response');if(args.includes('wifi'))wifi=args.at(-1)==='enable';else data=args.at(-1)==='enable';}
    return {stdout:'OK'};
  }};
  const first=await network.snapshot(devices,device);assert.equal(first.snapshot.profileKnown,false);assert.equal(first.snapshot.baselineConsentRequired,true);assert.equal(first.snapshot.wifi,false);
  failData=true;const partial=await network.apply(devices,device,'offline');assert.equal(partial.execution,'unknown');assert.deepEqual(partial.applied,['wifi']);
  failData=false;failSpeed=true;commands.length=0;const restored=await network.restoreBaseline(devices,device);
  assert.equal(restored.ok,false);assert.equal(restored.radiosVerified,true);assert.equal(restored.shapingVerified,false);assert.ok(commands.includes('shell svc wifi enable'));assert.ok(commands.includes('shell svc data enable'));assert.equal(commands.filter(c=>c.includes('speed')).length,1);
  failSpeed=false;const baseline=await network.restoreBaseline(devices,device);assert.equal(baseline.ok,true);assert.ok(commands.includes('emu network speed full'));
  assert.equal((await network.snapshot(devices,device)).snapshot.profileKnown,false);
  const rejected=await network.apply({adb:async()=>({stdout:'KO: network command unsupported'})},device,'3g');
  assert.equal(rejected.ok,false);assert.equal(rejected.execution,'unknown');assert.equal(rejected.stateError.code,'NETWORK_COMMAND_REJECTED');
});

function fakeChannels(){
  const buses=new Map(),messages=[];
  return {messages,Channel:class {
    constructor(name){this.name=name;if(!buses.has(name))buses.set(name,[]);buses.get(name).push(this);}
    postMessage(data){messages.push({name:this.name,...data});for(const peer of buses.get(this.name))if(peer!==this)queueMicrotask(()=>peer.onmessage?.({data}));}
  }};
}
async function logicFixture(t){
  const f=await fixture(t,{runtime:true}),bus=fakeChannels(),dialogs=[],results=[];let handler,approved=false,afterConfirm=async()=>{};
  const context={BroadcastChannel:bus.Channel,setTimeout,clearTimeout,console,cindy:{
    onHostMessage:fn=>handler=fn,request:async()=>({ok:true,context:{locale:'en'}}),send:async r=>results.push(r),taskView:async()=>({ok:true,sessionId:session}),
    confirm:async req=>{dialogs.push(req);await afterConfirm();return {ok:true,confirmed:approved};},
    node:{request:async req=>{if(req.method==='device_hold')return {ok:true,result:{running:false}};try{return {ok:true,result:{ok:true,...await f.service.request(req.method,req.params)}};}catch(e){return {ok:true,result:{ok:false,errorCode:e.code,message:e.message,execution:e.execution||'not_executed'}};}}}
  }};
  vm.createContext(context);vm.runInContext(await fs.readFile('cindy-simulator/main.js','utf8'),context);
  return {...f,bus,dialogs,results,context,approve:()=>approved=true,afterConfirm:fn=>afterConfirm=fn,tool:async(action,extra={})=>{await handler({type:'tool-call',tool:'device',callId:'scenario-test',args:{action:'scenario',scenarioAction:action,...extra,session_context:{session_id:session}}});return results.at(-1);},page:async(action,args={})=>{
    const channel=new bus.Channel('baguette-scenarios'),requestId=require('node:crypto').randomUUID();return new Promise(resolve=>{channel.onmessage=({data})=>{if(data.type==='response'&&data.id===requestId)resolve(data.result);};channel.postMessage({type:'request',id:requestId,action,args});});
  }};
}
test('real Agent and page routes share drafts, native cancellation, fresh confirmation and report retrieval',async t=>{
  const f=await logicFixture(t),saved=await f.tool('save',{scenario});assert.equal(saved.ok,true);
  const a={id:saved.result.scenario.id,udid:id},get=await f.page('get',{id:a.id});assert.equal(get.scenario.scenario.name,scenario.name);
  assert.equal((await f.page('presets')).presets.length,2);assert.equal((await f.page('devices')).devices[0].activeTasks,1);
  const p=await f.page('preview',a);assert.equal(p.previewOnly,true);
  const declined=await f.page('execute',{...a,previewHash:p.previewHash,confirmed:true,_scenarioConfirmed:true,acceptBaseline:true,_task:'forged-task'});
  assert.equal(declined.errorCode,'SCENARIO_CONFIRMATION_REQUIRED');assert.equal(mutations(f.calls).length,0);
  assert.equal(f.dialogs.length,1);assert.ok(f.dialogs[0].body.length<=300);assert.ok(f.dialogs[0].body.includes(id));assert.match(f.dialogs[0].body,/Wi-Fi\/data ON/);
  f.approve();const executed=await f.tool('execute',{...a,previewHash:p.previewHash});assert.equal(executed.ok,true);assert.equal(executed.result.run.restore.ok,true);
  assert.equal((await f.page('reports')).reports.length,1);assert.equal((await f.page('report',{runId:executed.result.run.runId})).run.runId,executed.result.run.runId);
  assert.equal((await f.page('export',{id:a.id})).json.includes('udid'),false);
  const writes=mutations(f.calls).length;
  f.afterConfirm(async()=>{await f.service.request('scenario_save',{scenario:{...scenario,description:'Changed while confirming'},replaceId:a.id});});
  const stale=await f.page('execute',{...a,previewHash:p.previewHash});assert.equal(stale.errorCode,'SCENARIO_PREVIEW_STALE');assert.equal(mutations(f.calls).length,writes);
});
test('scenario editor runs through its real readiness handshake and exports copyable JSON without browser downloads',async t=>{
  const f=await logicFixture(t),elements=new Map();let ready;
  const element=tag=>({tag,value:'',textContent:'',children:[],disabled:false,checked:false,hidden:false,listeners:{},
    append(...children){this.children.push(...children);const selected=children.find(n=>n.selected);if(selected)this.value=selected.value;},
    replaceChildren(...children){this.children=[];this.value='';this.append(...children);},
    setAttribute(k,v){this[k]=v;},addEventListener(type,handler){this.listeners[type]=handler;},focus(){this.focused=true;},select(){this.selectedText=this.value;}});
  const el=id=>{if(!elements.has(id))elements.set(id,element(id));return elements.get(id);};
  const document={readyState:'loading',documentElement:{},addEventListener:(_type,fn)=>ready=fn,getElementById:el,createElement:element,querySelectorAll:()=>[...elements.values()]};
  const context={document,BroadcastChannel:f.bus.Channel,crypto:require('node:crypto').webcrypto,AbortSignal,TextEncoder,structuredClone,setTimeout,clearTimeout,setInterval,clearInterval,
    fetch:async url=>({ok:true,json:async()=>url==='/app-context'?{context:{locale:'en'}}:{}})};
  vm.runInNewContext(await fs.readFile('cindy-simulator/node/scenarios.js','utf8'),context);await ready();
  assert.ok(el('presets').children.length===2);assert.equal(el('udid').children[1].value,id);
  el('presets').value='offline-reconnect';el('use-preset').listeners.click();assert.equal(el('name').value,'Offline reconnect');
  el('bundle').value=pkg;el('name').value='Editor test';await el('save').listeners.click();assert.equal(el('error').textContent,'Draft saved.');
  const savedId=el('drafts').children.find(n=>n.value).value;el('drafts').value=savedId;await el('drafts').listeners.change();assert.equal(el('name').value,'Editor test');
  await el('export').listeners.click();const portable=JSON.parse(el('export-json').value);assert.equal(portable.name,'Editor test');assert.equal(el('export-json').selectedText,el('export-json').value);
  assert.doesNotMatch(el('export-json').value,/runId|screenshot.jpg/);assert.match(el('error').textContent,/no file was written/);
  el('udid').value=id;await el('execute').listeners.click();assert.equal(el('preview-wrap').hidden,false);assert.equal(el('confirm-run').disabled,true);
  el('confirm').checked=true;el('confirm').listeners.change();assert.equal(el('confirm-run').disabled,true);
  el('baseline-accept').checked=true;el('baseline-accept').listeners.change();assert.equal(el('confirm-run').disabled,false);
  f.approve();await el('confirm-run').listeners.click();const run=JSON.parse(el('result').textContent);assert.equal(run.restore.ok,true);assert.equal(run.overall,'needs_review');
  assert.equal(f.dialogs.length,1);assert.equal(el('confirm-run').disabled,true);
  assert.equal(f.bus.messages.filter(m=>m.type==='request'&&m.action==='execute').length,1,'readiness probes never resend execution');
  el('reports').value=run.runId;await el('export-report').listeners.click();assert.equal(JSON.parse(el('export-json').value).runId,run.runId);assert.match(el('error').textContent,/Review it before copying/);
  await el('execute').listeners.click();el('name').value='Unsaved edit';el('name').listeners.input();assert.equal(el('preview-wrap').hidden,true);assert.equal(el('confirm-run').disabled,true);
});
