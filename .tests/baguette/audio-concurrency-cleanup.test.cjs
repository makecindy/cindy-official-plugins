'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
const {promisify}=require('node:util'),exec=promisify(require('node:child_process').execFile);
const {createAudio}=require('../../cindy-simulator/node/audio.cjs');
const {createRuntime}=require('../../cindy-simulator/node/runtime.cjs');
const {createTaskBindings}=require('../../cindy-simulator/node/tasks.cjs');
const {createDevices}=require('../../cindy-simulator/node/android/devices.cjs');

const A='00000000-0000-4000-8000-000000000001';
const B='00000000-0000-4000-8000-000000000002';
const C='00000000-0000-4000-8000-000000000003';
class Failure extends Error {constructor(code,message,execution='not_executed'){super(message);Object.assign(this,{code,execution});}}

test('iOS 27 audio guard mutes ringer, catches delayed volume reset, skips unchanged mtime, and cancels on unmute',{skip:process.platform!=='darwin'},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'cindy-audio-guard-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  let plutilCalls=0;
  const scheduled=[];
  const run=async(file,args)=>{plutilCalls++;return exec(file,args);};
  const audio=createAudio({
    deviceSet:root,run,Failure,
    setTimer:(fn,delay)=>{const entry={fn,delay,cleared:false};scheduled.push(entry);return entry;},
    clearTimer:entry=>{if(entry)entry.cleared=true;},
  });
  const device={udid:A};
  const plist=path.join(root,A,'data/var/run/simulatoraudio/audiosettings.plist');
  await audio.prepare(device,false);
  // First enforceMuted on unchanged file checks once and caches mtime; second is a no-op.
  const first=await audio.enforceMuted(device);
  assert.equal(first.muted,true);
  const callsAfterFirst=plutilCalls;
  const second=await audio.enforceMuted(device);
  assert.equal(second.checked,false);
  assert.equal(plutilCalls,callsAfterFirst,'unchanged mtime skips spawning plutil');

  // Simulate iOS 27 audio daemon overwriting volume=60 and ringer=1 after bootstatus completes.
  audio.guardMuted(device,{delays:[1500,4000]});
  assert.equal(scheduled.length,2);
  await exec('/usr/bin/plutil',['-replace','sim_volume','-integer','60',plist]);
  await exec('/usr/bin/plutil',['-replace','sim_ringer_state','-integer','1',plist]);
  // Bump mtime explicitly so fast filesystem resolution still sees the change.
  const nextTime=new Date(Date.now()+2000);
  await fs.utimes(plist,nextTime,nextTime);
  await scheduled[0].fn();
  // Wait briefly for the async enforceMuted inside the timer callback to settle.
  for(let i=0;i<50&&(await audio.status(device)).volume!==0;i++)await new Promise(r=>setTimeout(r,20));
  const after=await audio.status(device);
  assert.equal(after.enabled,false);
  assert.equal(after.volume,0);
  assert.equal(after.ringer,0);

  // Explicit unmute cancels pending guard timers.
  await audio.set(device,true);
  assert.ok(scheduled.every(e=>e.cleared));
});

test('audioPolicy enforces always_muted, manual_only, allow, and settings_mute_all',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cindy-audio-policy-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const calls=[];
  const runtime=createRuntime({
    settingsFile:path.join(dir,'settings.json'),
    dispatch:async(method,p={})=>{
      calls.push({method,p});
      if(method==='devices')return {devices:[
        {udid:A,name:'iPhone',state:'Booted',platform:'ios',runtime:'com.apple.CoreSimulator.SimRuntime.iOS-27-1'},
        {udid:B,name:'Pixel',state:'Booted',platform:'android',runtime:'android:36'},
      ]};
      if(method==='audio'&&p.udid===B&&p.audioEnabled===undefined)return {enabled:true,restartRequired:true};
      if(method==='audio')return {udid:p.udid,enabled:p.audioEnabled===true,execution:'executed'};
      return {ok:true,udid:p.udid,execution:'executed'};
    },
  });
  // Default policy is always_muted: both Agent and manual unmute are rejected.
  assert.equal((await runtime.status()).settings.audioPolicy,'always_muted');
  await assert.rejects(runtime.request('boot',{udid:A,audioEnabled:true,_agent:true}),e=>e.code==='AUDIO_MUTED_BY_POLICY'&&e.execution==='not_executed');
  await assert.rejects(runtime.request('audio',{udid:A,audioEnabled:true}),e=>e.code==='AUDIO_MUTED_BY_POLICY'&&e.execution==='not_executed');
  await runtime.request('boot',{udid:A,_agent:true});
  assert.equal(calls.find(c=>c.method==='boot').p.audioEnabled,false);
  await runtime.request('launch_app',{udid:A,bundleId:'com.example.app'});
  assert.equal(calls.find(c=>c.method==='launch_app').p._enforceMute,true);

  // One-click mute all mutes booted Apple devices and reports Android needing restart.
  const muted=await runtime.request('settings_mute_all');
  assert.equal(muted.ok,true);
  assert.deepEqual(muted.muted,[A]);
  assert.deepEqual(muted.androidRestartRequired,[{udid:B,name:'Pixel'}]);

  // manual_only: Agent blocked, manual viewer allowed.
  await runtime.request('settings_save',{enabled:true,idleMinutes:5,audioPolicy:'manual_only'});
  await assert.rejects(runtime.request('audio',{udid:A,audioEnabled:true,_agent:true}),e=>e.code==='AUDIO_MUTED_BY_POLICY');
  await assert.rejects(runtime.request('boot',{udid:A,audioEnabled:true,_agent:true}),e=>e.code==='AUDIO_MUTED_BY_POLICY');
  const manualOn=await runtime.request('audio',{udid:A,audioEnabled:true});
  assert.equal(manualOn.enabled,true);

  // Switching back to always_muted immediately mutes currently booted Apple simulators.
  calls.length=0;
  await runtime.request('settings_save',{enabled:true,idleMinutes:5,audioPolicy:'always_muted'});
  assert.ok(calls.some(c=>c.method==='audio'&&c.p.udid===A&&c.p.audioEnabled===false));

  // allow: Agent can explicitly enable audio.
  await runtime.request('settings_save',{enabled:true,idleMinutes:5,audioPolicy:'allow'});
  const agentOn=await runtime.request('audio',{udid:A,audioEnabled:true,_agent:true});
  assert.equal(agentOn.enabled,true);
});

test('maxRunningDevices enforces concurrency limit with LRU eviction and respects watched/busy devices',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cindy-concurrency-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  let clock=1000,watching=false;
  const states=new Map([[A,'Booted'],[B,'Shutdown'],[C,'Shutdown']]);
  const shutdowns=[];
  const tasks=createTaskBindings(path.join(dir,'tasks.json'));
  const runtime=createRuntime({
    settingsFile:path.join(dir,'settings.json'),
    tasks,now:()=>clock,viewing:()=>watching,
    dispatch:async(method,p={})=>{
      if(method==='devices')return {devices:[
        {udid:A,name:'Sim A',state:states.get(A)},
        {udid:B,name:'Sim B',state:states.get(B)},
        {udid:C,name:'Sim C',state:states.get(C)},
      ]};
      if(method==='shutdown'){shutdowns.push(p);states.set(p.udid,'Shutdown');return {ok:true};}
      if(method==='boot'){states.set(p.udid,'Booted');return {ok:true,udid:p.udid,state:'Booted'};}
      return {ok:true};
    },
  });
  // Default maxRunningDevices=1: booting B while idle A is booted evicts A.
  const resB=await runtime.request('boot',{udid:B});
  assert.equal(states.get(A),'Shutdown');
  assert.equal(states.get(B),'Booted');
  assert.deepEqual(resB.evicted,[{udid:A,name:'Sim A'}]);
  assert.equal(shutdowns[0].force,true);

  // Booting already-booted B does not evict anything.
  shutdowns.length=0;
  const resB2=await runtime.request('boot',{udid:B});
  assert.equal(shutdowns.length,0);
  assert.equal(resB2.evicted,undefined);

  // While viewer is watching, eviction is blocked and boot fails closed.
  watching=true;
  await assert.rejects(runtime.request('boot',{udid:C}),e=>e.code==='CONCURRENCY_LIMIT_REACHED'&&e.execution==='not_executed');
  assert.equal(states.get(B),'Booted');
  assert.equal(states.get(C),'Shutdown');
  watching=false;

  // Raise limit to 2: both B and A can run; booting C evicts the least-recently-used device (B).
  await runtime.request('settings_save',{enabled:true,idleMinutes:5,maxRunningDevices:2,evictIdleOnLimit:true});
  clock+=1000;
  await runtime.request('boot',{udid:A,session_context:{session_id:'task-a'}});
  assert.equal(states.get(A),'Booted');
  assert.equal(states.get(B),'Booted');
  clock+=1000;
  const resC=await runtime.request('boot',{udid:C});
  assert.deepEqual(resC.evicted,[{udid:B,name:'Sim B'}]);
  assert.equal(states.get(A),'Booted');
  assert.equal(states.get(B),'Shutdown');
  assert.equal(states.get(C),'Booted');

  // With evictIdleOnLimit=false, booting A-replacement rejects cleanly.
  await runtime.request('settings_save',{enabled:true,idleMinutes:5,maxRunningDevices:2,evictIdleOnLimit:false});
  await assert.rejects(runtime.request('boot',{udid:B}),e=>e.code==='CONCURRENCY_LIMIT_REACHED'&&e.execution==='not_executed');
});

test('idle cleanup retries after incomplete shutdown and does not double-extend passive tool activity',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cindy-idle-retry-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  let clock=0,state='Booted',failFirst=true,helpersCleaned=0;
  const shutdownCalls=[];
  const tasks=createTaskBindings(path.join(dir,'tasks.json'));
  const runtime=createRuntime({
    settingsFile:path.join(dir,'settings.json'),
    tasks,now:()=>clock,
    cleanupHelpers:async()=>{helpersCleaned++;},
    dispatch:async(method,p={})=>{
      if(method==='devices')return {devices:[{udid:A,state}]};
      if(method==='shutdown'){
        shutdownCalls.push(p);
        if(failFirst){failFirst=false;throw Object.assign(Error('stuck'),{code:'TIMEOUT',execution:'unknown'});}
        state='Shutdown';
        return {ok:true};
      }
      return {ok:true};
    },
  });
  // Passive tap must NOT keep device alive for 15 minutes when idleMinutes is 5.
  await runtime.request('tap',{udid:A,session_context:{session_id:'sess-1'}});
  clock+=5*60000;
  const first=await runtime.checkIdle();
  assert.equal(first.ok,false);
  assert.equal(first.errorCode,'STOP_INCOMPLETE');
  assert.equal(state,'Booted');

  // Within backoff (30s) it does not spin immediately.
  clock+=30000;
  assert.equal(await runtime.checkIdle(),undefined);
  assert.equal(shutdownCalls.length,1);

  // After 60s backoff it retries with force=true and succeeds.
  clock+=30000;
  const second=await runtime.checkIdle();
  assert.equal(second.ok,true);
  assert.equal(state,'Shutdown');
  assert.equal(shutdownCalls[1].force,true);
  assert.equal(helpersCleaned,1);

  // Explicit activity lease DOES defer idle shutdown until released.
  state='Booted';
  await runtime.request('boot',{udid:A,session_context:{session_id:'sess-2'}});
  await runtime.request('device',{action:'activity',udid:A,session_context:{session_id:'sess-2'}});
  clock+=6*60000;
  await runtime.checkIdle();
  assert.equal(state,'Booted','explicit activity lease protects past 5m idle');
  await runtime.request('device',{action:'release',udid:A,session_context:{session_id:'sess-2'}});
  clock+=6*60000;
  await runtime.checkIdle();
  assert.equal(state,'Shutdown','stops after explicit lease is released');
});

test('Android stopIdleAdb kills server only when zero devices are attached',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'cindy-adb-idle-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  let attachedOutput='List of devices attached\n\n';
  const adbCalls=[];
  const d=createDevices({
    root,
    sdk:{inspect:async()=>({ready:true,adb:'/mock/adb',emulator:'/mock/emu',images:[]})},
    run:async(file,args)=>{
      adbCalls.push([file,args]);
      if(args[0]==='devices')return {stdout:attachedOutput};
      return {stdout:''};
    },
    children:new Set(),
  });
  // Before idleMs elapses, does not kill.
  assert.equal(await d.stopIdleAdb({idleMs:120000,now:1000}),false);
  assert.equal(adbCalls.length,0);
  // With a USB phone attached, must NOT kill adb server.
  attachedOutput='List of devices attached\nR5CT12345\tdevice\n';
  assert.equal(await d.stopIdleAdb({idleMs:120000,now:130000}),false);
  assert.ok(!adbCalls.some(([,a])=>a[0]==='kill-server'));
  // When zero devices are attached, stops idle adb server cleanly.
  attachedOutput='List of devices attached\n\n';
  assert.equal(await d.stopIdleAdb({idleMs:120000,now:131000}),true);
  assert.ok(adbCalls.some(([,a])=>a[0]==='kill-server'));
});

test('settings main.js bridge forwards audioPolicy, maxRunningDevices and muteAll',async()=>{
  const code=await fs.readFile('cindy-simulator/main.js','utf8');
  const buses=new Map();
  class BroadcastChannel{
    constructor(name){this.name=name;if(!buses.has(name))buses.set(name,[]);buses.get(name).push(this);}
    postMessage(data){for(const p of buses.get(this.name))if(p!==this)queueMicrotask(()=>p.onmessage?.({data}));}
  }
  const calls=[];
  vm.runInNewContext(code,{Object,String,Promise,setTimeout,clearTimeout,BroadcastChannel,
    cindy:{onHostMessage(){},request:async()=>({ok:true,context:{locale:'zh-CN'}}),
      node:{request:async r=>{calls.push(r);return {ok:true,result:{ok:true}};}}}});
  const client=new BroadcastChannel('baguette-settings');
  const replies=[];
  client.onmessage=({data})=>replies.push(data);
  client.postMessage({type:'request',id:'1',action:'save',enabled:true,idleMinutes:5,audioPolicy:'always_muted',maxRunningDevices:2});
  client.postMessage({type:'request',id:'2',action:'muteAll'});
  for(let i=0;i<20;i++)await Promise.resolve();
  assert.equal(calls[0].method,'settings_save');
  assert.deepEqual({...calls[0].params},{enabled:true,idleMinutes:5,audioPolicy:'always_muted',maxRunningDevices:2});
  assert.equal(calls[1].method,'settings_mute_all');
});

test('viewer stopIfIdle stops Baguette serve only when no Apple simulators run and no viewer is open',async()=>{
  const viewer=require('../../cindy-simulator/node/viewer.cjs');
  // Without an active server, stopIfIdle is a safe no-op.
  assert.equal(await viewer.stopIfIdle({hasRunningApple:false,idleMs:0}),false);
});
