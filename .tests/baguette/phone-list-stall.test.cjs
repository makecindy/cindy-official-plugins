'use strict';
// A phone list (devicectl) that is slow or never answers must not hold up simulators, must not be
// started again for every caller, and must never be shown as "there are no phones".
// The real core, runtime and phone modules run here on a clock 20 times faster, with fake commands.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
const {createRequire}=require('node:module');
const node=path.resolve('cindy-simulator/node'),SPEED=20;
const sim='00000000-0000-4000-8000-0000000000AA',phone='00000000-0000-4000-8000-000000000001',other='00000000-0000-4000-8000-0000000000FF';
const row=()=>({identifier:phone,properties:{hardware:{reality:'physical',deviceType:'iPhone',udid:'00008160-0000000000000001'},state:{name:'Test phone',developerModeStatus:'enabled'},software:{osVersionNumber:{stringValue:'27.2'}},connection:{state:'connected',tunnelIPAddress:'fd00::1',transportType:'wired'}}});

// `phoneMs()`: how long devicectl takes this time; Infinity never answers and is killed at its time limit.
function setup(t,{phoneMs,simMs=100,simulators=[sim]}){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'phone-list-'));t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const start=Date.now(),now=()=>start+(Date.now()-start)*SPEED,later=(fn,ms)=>setTimeout(fn,ms/SPEED);
  class FastDate extends Date{static now(){return now();}}
  const launches=[],modules=new Map();
  const execFile=(file,args,opts,done)=>{
    const tool=args[0]==='devicectl'?'devicectl':args[0]==='simctl'?'simctl':path.basename(file);launches.push(tool);
    const finish=(error,out='')=>done(error,out,'');
    if(tool==='devicectl'){
      const ms=phoneMs();
      if(ms>opts.timeout)later(()=>finish(Error('killed')),opts.timeout);
      else later(()=>{fs.writeFileSync(args[args.indexOf('--json-output')+1],JSON.stringify({info:{outcome:'success'},result:{devices:[row()]}}));finish(null);},ms);
    }else later(()=>finish(null,tool==='sw_vers'?'27.0':JSON.stringify({devices:{'com.apple.CoreSimulator.SimRuntime.iOS-27-0':simulators.map(udid=>({udid,name:'iPhone',state:'Booted',isAvailable:true}))}})),tool==='simctl'?simMs:100);
    return {stdin:{on(){},end(){}}};
  };
  const fakes={
    'node:child_process':{execFile,spawn(){throw Error('not used');}},
    'node:os':{...os,homedir:()=>home},
    './viewer.cjs':{viewing:()=>false},
    './memory-mode.cjs':{createMemoryModes:()=>({verify:async()=>({mode:'saving'})})},
    './android/index.cjs':{createAndroid:()=>({owns:async()=>false,dispatch:async()=>({devices:[]})})},
    './agent.cjs':{createAgent:()=>({describe:async d=>({udid:d.udid,elements:[]}),screenshot:async d=>({udid:d.udid}),tap:async d=>({udid:d.udid,execution:'executed'})})},
  };
  const real=new Set(['core.cjs','budget.cjs','physical/index.cjs','physical/devices.cjs'].map(f=>path.join(node,f)));
  function load(file){
    if(modules.has(file))return modules.get(file).exports;
    const module={exports:{}},required=createRequire(file);modules.set(file,module);
    vm.runInNewContext(fs.readFileSync(file,'utf8'),{module,exports:module.exports,__dirname:path.dirname(file),__filename:file,Buffer,URL,Error,Promise,
      process:{platform:'darwin',arch:'arm64',env:{}},Date:FastDate,setTimeout:later,clearTimeout,setInterval,clearInterval,
      require(name){
        if(path.dirname(file)===node&&fakes[name]||name.startsWith('node:')&&fakes[name])return fakes[name];
        const target=name.startsWith('.')?required.resolve(name):null;
        return target&&real.has(target)?load(target):required(name);
      }},{filename:file});
    return module.exports;
  }
  const {dispatch,DEVICE_SET}=load(path.join(node,'core.cjs'));
  for(const udid of simulators){fs.mkdirSync(path.join(DEVICE_SET,udid),{recursive:true});fs.writeFileSync(path.join(DEVICE_SET,udid,'device.plist'),'');}
  const tasks={bound:null,async get(){return this.bound?{udid:this.bound}:null;},async counts(){return {};},async bind(session,udid){this.bound=udid;}};
  const runtime=require('../../cindy-simulator/node/runtime.cjs').createRuntime({dispatch,settingsFile:path.join(home,'settings.json'),now,tasks});
  const timed=async(method,params)=>{const from=now();const result=await runtime.request(method,params,now()+110000);return {result,ms:Math.round(now()-from)};};
  return {timed,runtime,launches,tasks,dispatch,now,phoneReads:()=>launches.filter(l=>l==='devicectl').length};
}
const phones=r=>r.devices.filter(d=>d.kind==='physical');
const phoneError=r=>r.platformErrors?.find(e=>e.platform==='physical');

test('a phone list that never answers holds up neither the device list nor simulator operations',async t=>{
  const s=setup(t,{phoneMs:()=>Infinity}),ms={},lists=[];
  for(const [method,params] of [['devices',{}],['describe_ui',{udid:sim}],['screenshot',{udid:sim}],['tap',{udid:sim,x:1,y:1}],['devices',{}]]){
    const {result,ms:took}=await s.timed(method,params);(ms[method]||=[]).push(took);
    if(method==='devices')lists.push(result);else assert.equal(result.udid,sim);
  }
  t.diagnostic(`simulated ms with a stalled phone list: ${JSON.stringify(ms)}`);
  assert.ok(Math.max(...ms.devices)<8000,`devices ${ms.devices}`);
  for(const method of ['describe_ui','screenshot','tap'])assert.ok(ms[method][0]<8000,`${method} ${ms[method]}`);
  for(const list of lists){
    assert.equal(list.devices.map(d=>d.udid).join(),sim);
    assert.equal(phoneError(list).code,'DEVICE_LIST_PENDING');assert.match(phoneError(list).message,/不代表没有真机/);
  }
});
test('simulator operations never start the phone list',async t=>{
  const s=setup(t,{phoneMs:()=>100});
  for(const method of ['describe_ui','screenshot','tap'])await s.timed(method,{udid:sim,x:1,y:1});
  assert.equal(s.phoneReads(),0);
});
test('callers share one read; a late answer is kept for the next list',async t=>{
  let slow=5000;const s=setup(t,{phoneMs:()=>slow});
  const [a,b]=await Promise.all([s.timed('devices',{}),s.timed('devices',{})]);
  for(const {result} of [a,b]){assert.equal(phones(result).length,0);assert.equal(phoneError(result).code,'DEVICE_LIST_PENDING');}
  assert.equal(s.phoneReads(),1);
  await new Promise(r=>setTimeout(r,10000/SPEED));
  // The next read stalls too: the phone found meanwhile is still shown, marked as not current.
  slow=Infinity;const {result}=await s.timed('devices',{});
  assert.equal(phones(result)[0].udid,phone);assert.equal(phones(result)[0].stale,true);assert.equal(phoneError(result).code,'DEVICE_LIST_PENDING');
  assert.equal(phones(result)[0].tunnelAddress,undefined);
});
test('an attached phone is listed as current when the list answers normally',async t=>{
  const s=setup(t,{phoneMs:()=>400}),{result}=await s.timed('devices',{});
  assert.equal(phones(result)[0].state,'Booted');assert.equal(phones(result)[0].stale,undefined);assert.equal(result.platformErrors,undefined);
});
test('without any simulator the list waits for the phones instead of looking empty',async t=>{
  const s=setup(t,{phoneMs:()=>6000,simulators:[]});
  assert.equal(phones((await s.timed('devices',{})).result)[0].udid,phone);
  const failed=await setup(t,{phoneMs:()=>Infinity,simulators:[]}).timed('devices',{});
  assert.equal(failed.result.devices.length,0);assert.equal(phoneError(failed.result).code,'COMMAND_FAILED');
});
test('phones that arrive while the simulators are still being read are included, from the same read',async t=>{
  for(const simulators of [[sim],[]]){
    const s=setup(t,{phoneMs:()=>3000,simMs:4500,simulators}),{result}=await s.timed('devices',{});
    assert.equal(phones(result)[0]?.udid,phone);assert.equal(result.platformErrors,undefined);assert.equal(s.phoneReads(),1);
  }
});
test('choosing a phone waits for it, choosing a simulator does not',async t=>{
  const session='task-1',s=setup(t,{phoneMs:()=>6000});
  const chosen=await s.runtime.request('task_bind',{_task:session,udid:phone,_remote:true});
  assert.equal(chosen.ok,true);assert.equal(chosen.device.udid,phone);
  const q=setup(t,{phoneMs:()=>Infinity}),from=q.now();
  assert.equal((await q.runtime.request('task_bind',{_task:session,udid:sim,_remote:true})).device.udid,sim);
  assert.ok(q.now()-from<9000);
});
test('an unknown ID is not called foreign while the phones cannot be read',async t=>{
  const s=setup(t,{phoneMs:()=>Infinity});
  await assert.rejects(s.dispatch('tap',{udid:other,x:1,y:1}),e=>e.code==='DEVICE_LIST_UNAVAILABLE'&&e.execution==='not_executed');
  await assert.rejects(setup(t,{phoneMs:()=>100}).dispatch('tap',{udid:other,x:1,y:1}),e=>e.code==='DEVICE_NOT_OWNED');
});
test('an older read that ends late does not replace a newer one',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'phone-order-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const gates=[];let calls=0;
  const devices=require('../../cindy-simulator/node/physical/devices.cjs').createDevices({root,host:'darwin',run:async(file,args)=>{
    const call=calls++;if(call<2)await new Promise(r=>{gates[call]=r;});else throw Error('devicectl failed');
    const r=row();r.properties.connection.state=call?'connected':'unavailable';
    fs.writeFileSync(args[args.indexOf('--json-output')+1],JSON.stringify({info:{outcome:'success'},result:{devices:[r]}}));return {stdout:''};
  }});
  const until=async n=>{while(!gates[n])await new Promise(r=>setImmediate(r));};
  const old=devices.list({});await until(0);const fresh=devices.list({},{fresh:true});await until(1);
  gates[1]();assert.equal((await fresh)[0].tunnel,'connected');gates[0]();assert.equal((await old)[0].tunnel,'unavailable');
  const {devices:shown,error}=await devices.inventory({});
  assert.equal(shown[0].tunnel,'connected');assert.equal(shown[0].stale,true);assert.match(error.message,/devicectl failed/);
});
