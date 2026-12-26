'use strict';
// A phone list (devicectl) that is slow or never answers must not hold up simulators, must not be
// started again for every caller, must never be shown as "there are no phones", and phones of an
// earlier read must never be saved as a choice.
// The real core, runtime, task and phone modules run here with fake commands on a virtual clock:
// time moves only when no file operation is under way, so a busy computer cannot change a result.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
const {createRequire}=require('node:module'),{EventEmitter}=require('node:events');
const node=path.resolve('cindy-simulator/node');
const sim='00000000-0000-4000-8000-0000000000AA',phone='00000000-0000-4000-8000-000000000001',other='00000000-0000-4000-8000-0000000000FF';
const session='task-1';
const row=(state='connected')=>({identifier:phone,properties:{hardware:{reality:'physical',deviceType:'iPhone',udid:'00008160-0000000000000001'},state:{name:'Test phone',developerModeStatus:'enabled'},software:{osVersionNumber:{stringValue:'27.2'}},connection:{state,tunnelIPAddress:'fd00::1',transportType:'wired'}}});

function virtualClock(){
  let now=1_800_000_000_000,busy=0,ids=0;const timers=new Map();
  const add=(fn,ms,every)=>{const timer={id:++ids,at:now+Math.max(0,Number(ms)||0),fn,every,unref(){return timer;},ref(){return timer;}};timers.set(timer.id,timer);return timer;};
  const clear=timer=>{if(timer)timers.delete(timer.id);};
  const counted=api=>new Proxy(api,{get(target,name){
    const value=target[name];
    return typeof value!=='function'?value:(...args)=>{busy++;return value.apply(target,args).finally(()=>{busy--;});};
  }});
  class VirtualDate extends Date{constructor(...args){super(...(args.length?args:[now]));}static now(){return now;}}
  // Runs until `promise` settles: let everything that can happen now happen, then go to the next timer.
  async function settle(promise){
    let done=false;const watched=Promise.resolve(promise).finally(()=>{done=true;});watched.catch(()=>{});
    for(;;){
      await new Promise(setImmediate);
      if(done)return watched;
      if(busy)continue;
      const next=[...timers.values()].sort((a,b)=>a.at-b.at||a.id-b.id)[0];
      assert.ok(next,'waiting for something that will never happen');
      now=Math.max(now,next.at);if(next.every)next.at=now+next.every;else timers.delete(next.id);
      next.fn();
    }
  }
  return {settle,counted,now:()=>now,wait:ms=>settle(new Promise(r=>add(r,ms))),
    globals:{Date:VirtualDate,setTimeout:(fn,ms)=>add(fn,ms),clearTimeout:clear,setInterval:(fn,ms)=>add(fn,ms,ms),clearInterval:clear}};
}
// `list()`: what devicectl does this time, {ms, rows}. Infinity never answers and is killed at its limit.
// `simMs` and `android` may be functions: what simctl and the Android list do this time.
function setup(t,{list,simMs=100,simulators=[sim],openViewer=null,android=()=>({ms:0,rows:[]})}){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'phone-list-'));t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const clock=virtualClock(),{setTimeout:later}=clock.globals,launches=[],modules=new Map();
  const execFile=(file,args,opts,done)=>{
    const tool=args[0]==='devicectl'?'devicectl':args[0]==='simctl'?'simctl':path.basename(file);launches.push(tool);
    const finish=(error,out='')=>done(error,out,'');
    const {ms,rows=[row()],error}=tool==='devicectl'?list():{ms:tool!=='simctl'?100:typeof simMs==='function'?simMs():simMs};
    if(ms>opts.timeout)later(()=>finish(Error('killed')),opts.timeout);
    else if(error)later(()=>finish(Error('devicectl failed')),ms);
    else later(()=>{
      if(tool==='devicectl')fs.writeFileSync(args[args.indexOf('--json-output')+1],JSON.stringify({info:{outcome:'success'},result:{devices:rows}}));
      finish(null,tool==='sw_vers'?'27.0':tool==='simctl'?JSON.stringify({devices:{'com.apple.CoreSimulator.SimRuntime.iOS-27-0':simulators.map(udid=>({udid,name:'iPhone',state:'Booted',isAvailable:true}))}}):'');
    },ms);
    return {stdin:{on(){},end(){}}};
  };
  const fakes={
    'node:child_process':{execFile,spawn(){throw Error('not used');}},
    'node:os':{...os,homedir:()=>home},
    'node:fs/promises':clock.counted(fs.promises),
    'node:readline':{createInterface:()=>lines},
    [path.join(node,'viewer.cjs')]:{viewing:()=>false,reapOrphans(){},configureLive(){},configureControls(){},hasSession:()=>false,forgetSession(){},recycleIfBloated:async()=>{},stopViewer:async()=>({}),openViewer:async()=>({url:`http://simulator.test/#x`})},
    [path.join(node,'physical/viewer.cjs')]:{createViewer:({devices})=>({configure(){},viewing:()=>false,close:async()=>{},open:async udid=>{await devices.target({udid});return {url:`http://phone.test/#${udid}`};}})},
    [path.join(node,'memory-mode.cjs')]:{createMemoryModes:()=>({verify:async()=>({mode:'saving'})})},
    [path.join(node,'android/index.cjs')]:{createAndroid:()=>({owns:async()=>false,configure(){},installing:()=>false,pending:()=>null,runningFor:()=>null,viewer:{close:async()=>{},viewing:()=>false,wanted:()=>false},
      dispatch:async()=>{const {ms,rows}=android();if(ms)await new Promise(done=>later(done,ms));return {devices:rows};}})},
    [path.join(node,'agent.cjs')]:{createAgent:()=>({describe:async d=>({udid:d.udid,elements:[]}),screenshot:async d=>({udid:d.udid}),tap:async d=>({udid:d.udid,execution:'executed'})})},
  };
  const lines=new EventEmitter(),waiting=new Map();let asked=0;
  const given={...clock.globals,process:{platform:'darwin',arch:'arm64',env:{},on(){},exit(){},stderr:{write(){}},
    stdout:{write(text){const {id,result}=JSON.parse(text);waiting.get(id)?.(result);waiting.delete(id);}}}};
  // Same realm as the test; only the clock, the platform and the fakes above differ.
  function load(file){
    if(modules.has(file))return modules.get(file).exports;
    const module={exports:{}},required=createRequire(file);modules.set(file,module);
    const find=name=>{
      if(fakes[name])return fakes[name];
      if(!name.startsWith('.'))return required(name);
      const target=required.resolve(name);
      return fakes[target]||(target.endsWith('.cjs')&&target.startsWith(node+path.sep)?load(target):required(name));
    };
    vm.compileFunction(fs.readFileSync(file,'utf8'),['module','exports','require','__dirname','__filename',...Object.keys(given)],{filename:file})(module,module.exports,find,path.dirname(file),file,...Object.values(given));
    return module.exports;
  }
  const {dispatch,DEVICE_SET,startWorker}=load(path.join(node,'core.cjs'));
  for(const udid of simulators){fs.mkdirSync(path.join(DEVICE_SET,udid),{recursive:true});fs.writeFileSync(path.join(DEVICE_SET,udid,'device.plist'),'');}
  const {createTaskBindings}=load(path.join(node,'tasks.cjs')),bindings=path.join(home,'bindings.json');
  const runtime=load(path.join(node,'runtime.cjs')).createRuntime({dispatch,settingsFile:path.join(home,'settings.json'),tasks:createTaskBindings(bindings),existingViewerUrl:()=>openViewer,phoneViewerOpen:()=>!!openViewer});
  const request=(method,params={})=>clock.settle(runtime.request(method,params));
  return {request,wait:clock.wait,dispatch:(method,params)=>clock.settle(dispatch(method,params)),
    together:(...methods)=>clock.settle(Promise.all(methods.map(method=>runtime.request(method,{})))),
    // Starts the first request, and the second one `ms` later, while the first is still waiting.
    during:(first,ms,second)=>clock.settle(Promise.all([runtime.request(...first),new Promise(r=>later(r,ms)).then(()=>runtime.request(...second))])),
    timed:async(method,params)=>{const from=clock.now();const result=await request(method,params);return {result,ms:clock.now()-from};},
    saved:()=>JSON.parse(fs.readFileSync(bindings,'utf8')).bindings[session]?.udid,
    // The real worker, asked line by line as Cindy does. Cindy stops waiting for a screen list after 5 s.
    startWorker,
    screens:async()=>{
      const from=clock.now(),id=++asked;
      const answer=new Promise(done=>{waiting.set(id,done);lines.emit('line',JSON.stringify({jsonrpc:'2.0',id,method:'liveScreen.list',params:{_locale:'en'}}));});
      const result=await clock.settle(Promise.race([answer,new Promise(done=>later(()=>done(null),5000))]));
      return {ms:clock.now()-from,states:result&&result.screens.map(screen=>[screen.id,screen.state])};
    },
    simReads:()=>launches.filter(l=>l==='simctl').length,
    phoneReads:()=>launches.filter(l=>l==='devicectl').length};
}
const never=()=>({ms:Infinity}),after=ms=>()=>({ms});
const phones=r=>r.devices.filter(d=>d.kind==='physical');
const phoneError=r=>r.platformErrors?.find(e=>e.platform==='physical');

test('a phone list that never answers holds up neither the device list nor simulator operations',async t=>{
  const s=setup(t,{list:never}),ms={},lists=[];
  for(const [method,params] of [['devices',{}],['describe_ui',{udid:sim}],['screenshot',{udid:sim}],['tap',{udid:sim,x:1,y:1}],['devices',{}]]){
    const {result,ms:took}=await s.timed(method,params);(ms[method]||=[]).push(took);
    if(method==='devices')lists.push(result);else assert.equal(result.udid,sim);
  }
  t.diagnostic(`virtual ms with a stalled phone list: ${JSON.stringify(ms)}`);
  assert.deepEqual(ms,{devices:[2000,2000],describe_ui:[200],screenshot:[200],tap:[200]});
  for(const list of lists){
    assert.deepEqual(list.devices.map(d=>d.udid),[sim]);
    assert.equal(phoneError(list).code,'DEVICE_LIST_PENDING');assert.match(phoneError(list).message,/不代表没有真机/);
  }
});
test('simulator operations never start the phone list',async t=>{
  const s=setup(t,{list:after(100)});
  for(const method of ['describe_ui','screenshot','tap'])await s.request(method,{udid:sim,x:1,y:1});
  assert.equal(s.phoneReads(),0);
});
test('callers share one read; a late answer is kept for the next list',async t=>{
  let ms=5000;const s=setup(t,{list:()=>({ms})});
  for(const result of await s.together('devices','devices')){assert.equal(phones(result).length,0);assert.equal(phoneError(result).code,'DEVICE_LIST_PENDING');}
  assert.equal(s.phoneReads(),1);
  await s.wait(5000);
  // The next read stalls too: the phone found meanwhile is still shown, marked as not current.
  ms=Infinity;const result=await s.request('devices');
  assert.equal(phones(result)[0].udid,phone);assert.equal(phones(result)[0].stale,true);assert.equal(phoneError(result).code,'DEVICE_LIST_PENDING');
  assert.equal(phones(result)[0].tunnelAddress,undefined);
});
test('an attached phone is listed as current when the list answers normally',async t=>{
  const result=await setup(t,{list:after(400)}).request('devices');
  assert.equal(phones(result)[0].state,'Booted');assert.equal(phones(result)[0].stale,undefined);assert.equal(result.platformErrors,undefined);
});
test('with nothing to show the list waits for the phones; an earlier phone is shown at once, with the error',async t=>{
  let ms=6000;const s=setup(t,{list:()=>({ms}),simulators:[]});
  assert.equal(phones(await s.request('devices'))[0].udid,phone);
  ms=Infinity;const {result,ms:took}=await s.timed('devices');
  assert.equal(took,2000);assert.equal(phones(result)[0].stale,true);assert.equal(phoneError(result).code,'DEVICE_LIST_PENDING');
  const failed=await setup(t,{list:never,simulators:[]}).request('devices');
  assert.equal(failed.devices.length,0);assert.equal(phoneError(failed).code,'COMMAND_FAILED');
});
test('phones that arrive while the simulators are still being read are included, from the same read',async t=>{
  for(const simulators of [[sim],[]]){
    const s=setup(t,{list:after(3000),simMs:4500,simulators}),result=await s.request('devices');
    assert.equal(phones(result)[0]?.udid,phone);assert.equal(result.platformErrors,undefined);assert.equal(s.phoneReads(),1);
  }
});
test('choosing a phone waits for it, choosing a simulator does not',async t=>{
  const s=setup(t,{list:after(6000)}),chosen=await s.request('task_bind',{_task:session,udid:phone,_remote:true});
  assert.equal(chosen.ok,true);assert.equal(chosen.device.udid,phone);assert.equal(s.saved(),phone);
  const q=setup(t,{list:never}),{result,ms}=await q.timed('task_bind',{_task:session,udid:sim,_remote:true});
  assert.equal(result.device.udid,sim);assert.equal(ms,4000);
});
// Every case: the task uses the simulator, the phone was seen by an earlier read, then `next` happens.
async function chosenSimulator(t,next){
  let answer={ms:100};const s=setup(t,{list:()=>answer});
  await s.request('task_bind',{_task:session,udid:sim,_remote:true});
  assert.equal(phones(await s.request('devices'))[0].stale,undefined);
  answer=next;return s;
}
const switchTo=s=>s.request('viewer_switch',{udid:sim,targetUdid:phone,task:session});
const bindTo=s=>s.request('task_bind',{_task:session,udid:phone,_remote:true});
const activity=method=>s=>s.request(method,{udid:phone,session_context:{session_id:session}});
test('switching to or choosing a phone that turns out to be unavailable keeps the saved choice',async t=>{
  for(const choose of [switchTo,bindTo]){
    const s=await chosenSimulator(t,{ms:6500,rows:[row('unavailable')]});
    await assert.rejects(choose(s),e=>e.code==='DEVICE_UNAVAILABLE'&&e.execution==='not_executed');
    assert.equal(s.saved(),sim);
  }
});
test('choosing a phone that turns out to be gone keeps the saved choice',async t=>{
  const s=await chosenSimulator(t,{ms:6500,rows:[]});
  await assert.rejects(bindTo(s),e=>e.code==='INVALID_ARGUMENT'&&e.execution==='not_executed');
  assert.equal(s.saved(),sim);
});
test('a phone known only from an earlier read cannot be chosen, and is not called missing',async t=>{
  for(const choose of [switchTo,bindTo,activity('device_activity'),activity('device_release')]){
    const s=await chosenSimulator(t,{ms:Infinity});
    await assert.rejects(choose(s),e=>e.code==='DEVICE_UNCONFIRMED'&&e.execution==='not_executed'&&/Retry/.test(e.message));
    assert.equal(s.saved(),sim);
  }
});
test('a task on a phone keeps showing it while the list stalls, and can still switch to a simulator',async t=>{
  let answer={ms:100};const s=setup(t,{list:()=>answer});
  await bindTo(s);answer={ms:Infinity};
  // Neither page may lose the phone, and the local one must not fail by trying to open its screen.
  for(const page of ['remote_task_state','task_state']){
    const state=await s.request(page,{_task:session});
    assert.equal(state.device.udid,phone);assert.equal(state.device.stale,true);assert.equal(state.viewer,null);assert.equal(s.saved(),phone);
  }
  const {result,ms}=await s.timed('viewer_switch',{udid:phone,targetUdid:sim,task:session});
  assert.equal(result.state,'done');assert.equal(s.saved(),sim);assert.equal(ms,4000);
});
test('a phone list that is always slow but succeeds still opens the screen of the chosen phone',async t=>{
  let ms=100;const s=setup(t,{list:()=>({ms})});
  await bindTo(s);ms=6500;
  // One list (6.5 s), then opening the screen confirms the phone again (twice 6.5 s), as before.
  const {result:state,ms:took}=await s.timed('task_state',{_task:session});assert.equal(took,19500);
  assert.match(state.viewer.url,/^http:\/\/phone\.test\//);assert.equal(state.device.udid,phone);assert.equal(state.device.stale,undefined);
});
test('a phone list that fails is not read again to open a screen',async t=>{
  let answer={ms:100};const s=setup(t,{list:()=>answer});
  await bindTo(s);answer={ms:1500,error:true};const reads=s.phoneReads();
  const {result,ms}=await s.timed('task_state',{_task:session});
  assert.equal(ms,1500);assert.equal(s.phoneReads(),reads+1);assert.equal(result.device.stale,true);assert.equal(result.viewer,null);
});
test('closing the screen or choosing another device during the wait is respected',async t=>{
  for(const [second,check] of [
    [['close_viewer',{}],(s,state)=>{assert.equal(state.viewerClosed,true);assert.equal(state.viewer,null);}],
    [['task_bind',{_task:session,udid:sim,_remote:true}],(s,state)=>{assert.equal(state.device.udid,sim);assert.equal(state.viewer.udid,sim);assert.equal(s.saved(),sim);}],
  ]){
    let ms=100;const s=setup(t,{list:()=>({ms})});
    await bindTo(s);ms=6500;
    check(s,(await s.during(['task_state',{_task:session}],3000,second))[0]);
  }
});
test('a phone screen that is already open is kept without waiting for the phone list',async t=>{
  let answer={ms:100};const s=setup(t,{list:()=>answer,openViewer:'http://open.test/#x'});
  await bindTo(s);answer={ms:Infinity};
  const {result,ms}=await s.timed('task_state',{_task:session});
  assert.match(result.viewer.url,/^http:\/\/open\.test\//);assert.equal(result.device.stale,true);assert.equal(ms,2000);
});
test('leaving a phone last seen offline does not wait for the phone list',async t=>{
  let answer={ms:100};const s=setup(t,{list:()=>answer});
  await bindTo(s);answer={ms:100,rows:[row('unavailable')]};await s.request('devices');
  answer={ms:6500};const {result,ms}=await s.timed('viewer_switch',{udid:phone,targetUdid:sim,task:session});
  assert.equal(result.state,'done');assert.equal(s.saved(),sim);assert.equal(ms,4000);
});
test('an unknown ID is not called foreign while the phones cannot be read',async t=>{
  await assert.rejects(setup(t,{list:never}).dispatch('tap',{udid:other,x:1,y:1}),e=>e.code==='DEVICE_LIST_UNAVAILABLE'&&e.execution==='not_executed');
  await assert.rejects(setup(t,{list:after(100)}).dispatch('tap',{udid:other,x:1,y:1}),e=>e.code==='DEVICE_NOT_OWNED');
});
test('an older read that ends late does not replace a newer one',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'phone-order-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const gates=[];let calls=0;
  const devices=require('../../cindy-simulator/node/physical/devices.cjs').createDevices({root,host:'darwin',run:async(file,args)=>{
    const call=calls++;if(call<2)await new Promise(r=>{gates[call]=r;});else throw Error('devicectl failed');
    fs.writeFileSync(args[args.indexOf('--json-output')+1],JSON.stringify({info:{outcome:'success'},result:{devices:[row(call?'connected':'unavailable')]}}));return {stdout:''};
  }});
  const until=async n=>{while(!gates[n])await new Promise(r=>setImmediate(r));};
  const old=devices.list({});await until(0);const fresh=devices.list({},{fresh:true});await until(1);
  gates[1]();assert.equal((await fresh)[0].tunnel,'connected');gates[0]();assert.equal((await old)[0].tunnel,'unavailable');
  const {devices:shown,error}=await devices.inventory({});
  assert.equal(shown[0].tunnel,'connected');assert.equal(shown[0].stale,true);assert.match(error.message,/devicectl failed/);
});

// The phone's list of live screens (liveScreen.list), through the real worker.
const droid='00000000-0000-4000-8000-0000000000BB';
const droidRow={udid:droid,name:'Android Phone',state:'Booted',platform:'android',runtime:'android:android-36:google_apis:arm64-v8a',deviceType:'android:phone'};
test('listing live screens neither reads nor waits for the phones',async t=>{
  for(const simulators of [[sim],[]]){
    const s=setup(t,{list:never,simulators});s.startWorker();
    const {states,ms}=await s.screens();
    t.diagnostic(`stalled phone list, ${simulators.length} simulator(s): ${ms} virtual ms`);
    assert.deepEqual(states,simulators.map(id=>[id,'running']));assert.equal(ms,200);assert.equal(s.phoneReads(),0);
  }
});
test('live screens stay listed while simctl is slower than the caller waits, from one read at a time',async t=>{
  let simMs=100;const s=setup(t,{list:after(100),simMs:()=>simMs});s.startWorker();
  await s.screens();await s.wait(15000);
  simMs=8000;const reads=s.simReads(),took=[];
  for(let i=0;i<3;i++){const {states,ms}=await s.screens();took.push(ms);assert.deepEqual(states,[[sim,'running']],`list ${i+1} took ${ms} ms`);}
  t.diagnostic(`simctl taking 8 s: ${took} virtual ms`);
  assert.ok(took.every(ms=>ms<=3000));assert.ok(s.simReads()-reads<=2,'lists share the read that is under way');
});
test('a first read that outlasts its caller is kept for the next list',async t=>{
  const s=setup(t,{list:after(100),simMs:8000});s.startWorker();
  assert.equal((await s.screens()).states,null,'nothing is known yet, and that is not reported as no screens');
  await s.wait(30000);
  const {states,ms}=await s.screens();
  assert.deepEqual(states,[[sim,'running']]);assert.ok(ms<=3000);
});
test('a platform that could not be read keeps its screens; one that was read is up to date',async t=>{
  let simMs=100,rows=[droidRow];const s=setup(t,{list:after(100),simMs:()=>simMs,android:()=>({ms:0,rows})});s.startWorker();
  assert.deepEqual((await s.screens()).states,[[sim,'running'],[droid,'running']]);
  simMs=Infinity;rows=[{...droidRow,state:'Shutdown'}];
  await s.screens();await s.wait(30000);
  assert.deepEqual((await s.screens()).states,[[sim,'running'],[droid,'off']]);
});
test('a platform that was never read is waited for, not shown as having no screens',async t=>{
  let simMs=Infinity;const s=setup(t,{list:after(100),simMs:()=>simMs});s.startWorker();
  await s.screens();await s.wait(30000);simMs=4000;
  assert.deepEqual((await s.screens()).states,[[sim,'running']]);
});
test('a slow Android list does not hold up the screens already known',async t=>{
  let ms=0;const s=setup(t,{list:after(100),android:()=>({ms,rows:[droidRow]})});s.startWorker();
  await s.screens();ms=6000;
  const slow=await s.screens();assert.deepEqual(slow.states,[[sim,'running'],[droid,'running']]);assert.ok(slow.ms<=3000);
});
