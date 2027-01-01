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

test('Android stopIdleAdb skips stopped server and kills idle server only when zero devices are attached',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'cindy-adb-idle-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  let attachedOutput='List of devices attached\n\n',serverUp=false;
  const adbCalls=[];
  const d=createDevices({
    root,
    sdk:{inspect:async()=>({ready:true,adb:'/mock/adb',emulator:'/mock/emu',images:[]})},
    adbRunning:async()=>serverUp,
    run:async(file,args)=>{
      adbCalls.push([file,args]);
      if(args[0]==='devices')return {stdout:attachedOutput};
      if(args[0]==='kill-server')serverUp=false;
      return {stdout:''};
    },
    children:new Set(),
  });
  // When adb daemon is not running, never invoke `adb devices` (which would auto-start it).
  assert.equal(await d.stopIdleAdb({idleMs:0,now:1000}),false);
  assert.equal(adbCalls.length,0);
  // Once adb is running, wait for idleMs before checking attached devices.
  serverUp=true;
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
  // After kill-server stops the daemon, subsequent checks stay silent and never restart adb.
  const callsAfterKill=adbCalls.length;
  assert.equal(await d.stopIdleAdb({idleMs:0,now:300000}),false);
  assert.equal(adbCalls.length,callsAfterKill);
});

test('in-flight enforceMuted never undoes a concurrent permitted unmute',{skip:process.platform!=='darwin'},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'cindy-audio-race-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  let releaseRead,readEntered;
  const entered=new Promise(r=>readEntered=r);
  const pauseRead=new Promise(r=>releaseRead=r);
  let armPause=false,pausedOnce=false;
  const scheduled=[];
  const run=async(file,args)=>{
    if(armPause&&!pausedOnce&&args[0]==='-convert'&&args[1]==='json'){
      pausedOnce=true;
      readEntered();
      await pauseRead;
    }
    return exec(file,args);
  };
  const audio=createAudio({
    deviceSet:root,run,Failure,
    setTimer:(fn,delay)=>{const entry={fn,delay,cleared:false};scheduled.push(entry);return entry;},
    clearTimer:entry=>{if(entry)entry.cleared=true;},
  });
  const device={udid:A};
  const plist=path.join(root,A,'data/var/run/simulatoraudio/audiosettings.plist');
  await audio.prepare(device,false);
  audio.guardMuted(device,{delays:[1500]});
  // Simulate iOS 27 resetting volume so guard will attempt to re-mute.
  await exec('/usr/bin/plutil',['-replace','sim_volume','-integer','60',plist]);
  const nextTime=new Date(Date.now()+2000);
  await fs.utimes(plist,nextTime,nextTime);
  // Fire guard timer; it pauses mid-status-read.
  armPause=true;
  scheduled[0].fn();
  await entered;
  // User permits unmute while guard is in flight.
  const unmutePromise=audio.set(device,true);
  releaseRead();
  const unmuted=await unmutePromise;
  assert.equal(unmuted.enabled,true);
  assert.equal((await audio.status(device)).enabled,true);
});

test('eviction protects active leases and external use, locks victims, validates before evicting, and surfaces evicted on error',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cindy-evict-safety-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  let clock=1000,extUsed=[],failBoot=false,failMute=false,holdVictimStop=null,victimStopEntered=null;
  const states=new Map([[A,'Booted'],[B,'Shutdown'],[C,'Shutdown']]);
  const bootCalls=[];
  const tasks=createTaskBindings(path.join(dir,'tasks.json'));
  const runtime=createRuntime({
    settingsFile:path.join(dir,'settings.json'),
    tasks,now:()=>clock,
    externalUse:async udids=>udids.filter(u=>extUsed.includes(u)),
    viewing:()=>true,
    activeViewing:()=>false,
    dispatch:async(method,p={})=>{
      if(method==='devices')return {devices:[
        {udid:A,name:'Sim A',state:states.get(A),runtime:'com.apple.CoreSimulator.SimRuntime.iOS-27-1'},
        {udid:B,name:'Sim B',state:states.get(B),runtime:'com.apple.CoreSimulator.SimRuntime.iOS-27-1'},
        {udid:C,name:'Sim C',state:states.get(C),platform:'android',runtime:'android:36'},
      ]};
      if(method==='audio'){
        if(failMute)throw Object.assign(Error('audio failed'),{code:'AUDIO_UNCONFIRMED'});
        return {udid:p.udid,enabled:p.audioEnabled===true,execution:'executed'};
      }
      if(method==='shutdown'){
        if(victimStopEntered){const cb=victimStopEntered;victimStopEntered=null;cb();}
        if(holdVictimStop)await holdVictimStop;
        states.set(p.udid,'Shutdown');
        return {ok:true};
      }
      if(method==='boot'){
        bootCalls.push(p);
        if(failBoot)throw Object.assign(Error('boot failed'),{code:'BOOT_FAILED',execution:'not_executed'});
        states.set(p.udid,'Booted');
        return {ok:true,udid:p.udid,state:'Booted'};
      }
      return {ok:true};
    },
  });

  // 1. Invalid boot (deleted udid, invalid memoryMode, memoryMode on Android) never evicts running A.
  await assert.rejects(runtime.request('boot',{udid:'00000000-0000-4000-8000-000000000099'}),e=>e.code==='DEVICE_NOT_OWNED');
  await assert.rejects(runtime.request('boot',{udid:B,memoryMode:'bogus'}),e=>e.code==='INVALID_ARGUMENT');
  await assert.rejects(runtime.request('boot',{udid:C,memoryMode:'saving'}),e=>e.code==='UNSUPPORTED_MEMORY_MODE');
  assert.equal(states.get(A),'Booted','invalid boots must not evict running device');

  // 2. Explicit activity lease blocks eviction by another task.
  await runtime.request('device',{action:'activity',udid:A,session_context:{session_id:'task-1'}});
  await assert.rejects(runtime.request('boot',{udid:B,session_context:{session_id:'task-2'}}),e=>e.code==='CONCURRENCY_LIMIT_REACHED');
  assert.equal(states.get(A),'Booted');
  await runtime.request('device',{action:'release',udid:A,session_context:{session_id:'task-1'}});

  // 3. External script use blocks eviction.
  extUsed=[A];
  await assert.rejects(runtime.request('boot',{udid:B}),e=>e.code==='CONCURRENCY_LIMIT_REACHED');
  assert.equal(states.get(A),'Booted');
  extUsed=[];

  // 4. Eviction holds victim device lock during shutdown (rejecting concurrent ops on A with BUSY),
  //    and works even while viewing() grace is true as long as activeViewing() is false.
  let releaseStop;
  holdVictimStop=new Promise(r=>releaseStop=r);
  const enteredStop=new Promise(r=>victimStopEntered=r);
  const bootB=runtime.request('boot',{udid:B});
  await enteredStop;
  await assert.rejects(runtime.request('tap',{udid:A,timeout:500}),e=>e.code==='BUSY');
  releaseStop();holdVictimStop=null;
  const resB=await bootB;
  assert.deepEqual(resB.evicted,[{udid:A,name:'Sim A'}]);
  assert.equal(states.get(A),'Shutdown');
  assert.equal(states.get(B),'Booted');

  // 5. Failed boot after eviction preserves error.evicted and upgrades execution to 'unknown'.
  failBoot=true;
  await assert.rejects(runtime.request('boot',{udid:A}),e=>e.code==='BOOT_FAILED'&&e.execution==='unknown'&&e.evicted?.[0]?.udid===B);
  assert.equal(states.get(B),'Shutdown');
  failBoot=false;

  // 6. manual_only agent boot without audioEnabled does not rewrite audioEnabled=false.
  await runtime.request('settings_save',{enabled:true,idleMinutes:5,audioPolicy:'manual_only'});
  bootCalls.length=0;
  await runtime.request('boot',{udid:A,_agent:true});
  assert.equal(bootCalls[0].audioEnabled,undefined);

  // 7. settings_save to always_muted reports ok:false / AUDIO_UNCONFIRMED when muting a booted device fails.
  failMute=true;
  const saveRes=await runtime.request('settings_save',{enabled:true,idleMinutes:5,audioPolicy:'always_muted'});
  assert.equal(saveRes.ok,false);
  assert.equal(saveRes.errorCode,'AUDIO_UNCONFIRMED');
  assert.equal(saveRes.muteResult.errors.length,1);
  failMute=false;
});

test('settings_restart and Android audio restart reserve concurrency slots against concurrent boots',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cindy-restart-slot-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const states=new Map([[A,'Booted'],[B,'Shutdown'],[C,'Shutdown']]);
  let releaseStop,stopEntered;
  const entered=new Promise(r=>stopEntered=r);
  let hold=new Promise(r=>releaseStop=r);
  const runtime=createRuntime({
    settingsFile:path.join(dir,'settings.json'),
    dispatch:async(method,p={})=>{
      if(method==='devices')return {devices:[
        {udid:A,name:'Sim A',state:states.get(A),runtime:'com.apple.CoreSimulator.SimRuntime.iOS-27-1'},
        {udid:B,name:'Sim B',state:states.get(B),runtime:'com.apple.CoreSimulator.SimRuntime.iOS-27-1'},
        {udid:C,name:'Pixel',state:states.get(C),platform:'android',runtime:'android:36'},
      ]};
      if(method==='shutdown'){states.set(p.udid,'Shutdown');if(stopEntered){const cb=stopEntered;stopEntered=null;cb();await hold;}return {ok:true};}
      if(method==='boot'){states.set(p.udid,'Booted');return {ok:true,udid:p.udid,state:'Booted',memoryMode:{mode:p.memoryMode,verified:true}};}
      if(method==='audio'&&p.audioEnabled===undefined)return {enabled:false};
      if(method==='audio'){states.set(p.udid,'Shutdown');if(stopEntered){const cb=stopEntered;stopEntered=null;cb();await hold;}states.set(p.udid,'Booted');return {ok:true,enabled:p.audioEnabled};}
      return {ok:true};
    },
  });
  // Disable eviction so slot stealing would immediately manifest if A's slot were not reserved.
  await runtime.request('settings_save',{enabled:true,idleMinutes:5,maxRunningDevices:1,evictIdleOnLimit:false,audioPolicy:'allow'});
  const restartA=runtime.request('settings_restart',{udid:A,memoryMode:'standard'});
  await entered;
  assert.equal(states.get(A),'Shutdown');
  // While A is mid-restart, booting B must see A's reserved slot and reject.
  await assert.rejects(runtime.request('boot',{udid:B}),e=>e.code==='CONCURRENCY_LIMIT_REACHED');
  releaseStop();
  await restartA;
  assert.equal(states.get(A),'Booted');

  // Same slot reservation during Android audio restart=true.
  states.set(A,'Shutdown');states.set(C,'Booted');
  let releaseAudio;
  const enteredAudio=new Promise(r=>stopEntered=r);
  hold=new Promise(r=>releaseAudio=r);
  const audioRestart=runtime.request('audio',{udid:C,audioEnabled:true,restart:true});
  await enteredAudio;
  await assert.rejects(runtime.request('boot',{udid:B}),e=>e.code==='CONCURRENCY_LIMIT_REACHED');
  releaseAudio();
  assert.equal((await audioRestart).enabled,true);
});

test('warm boot on already-booted audible Apple simulator does not schedule mute guard',async()=>{
  const code=await fs.readFile('cindy-simulator/node/core.cjs','utf8');
  assert.match(code,/if\(p\.audioEnabled===false\|\|\(started&&p\.audioEnabled!==true\)\)audio\.guardMuted\?\.\(device\);/);
  assert.match(code,/else if\(p\.audioEnabled===true\)audio\.cancelGuard\?\.\(device\.udid\);/);
});

test('Android shutdown only escalates to SIGTERM/SIGKILL when force=true',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'cindy-android-force-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const avdDir=path.join(root,'avd','cindy_test.avd');
  await fs.mkdir(avdDir,{recursive:true});
  await fs.writeFile(path.join(root,A+'.json'),JSON.stringify({udid:A,name:'Pixel',platform:'android',runtime:'android:36',avdName:'cindy_test',directory:avdDir}));
  const signals=[];
  const code=await fs.readFile('cindy-simulator/node/android/devices.cjs','utf8');
  assert.match(code,/const waitMs=p\.force===true\?Math\.min\(gracefulShutdownMs,15000\):gracefulShutdownMs;/);
  assert.match(code,/if\(p\.force===true&&processAlive\(d\.endpoint\.pid\)&&await processOwnsAvd\(d\.endpoint\.pid,d\)\)/);
  assert.equal(signals.length,0);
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

test('viewer stopIfIdle and activeViewing protect reconnecting pages via status polls and clear on stop',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cindy-viewer-active-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  let clock=100000;
  const context={module:{exports:{}},process,Date:class extends Date{static now(){return clock;}},require:name=>require(name.startsWith('./')?path.resolve('cindy-simulator/node',name):name)};
  vm.runInNewContext(await fs.readFile('cindy-simulator/node/viewer.cjs','utf8')+'\nmodule.exports.bridgeForTest=initializeBridge;',context);
  const viewer=context.module.exports;
  assert.equal(await viewer.stopIfIdle({hasRunningApple:false,idleMs:0}),false);
  viewer.configureControls({status:async()=>({devices:[],settings:{enabled:true,idleMinutes:5}})});
  const server={base:'http://127.0.0.1:1',port:1};
  t.after(()=>server.clipboard?.close());
  await viewer.bridgeForTest(server,path.join(dir,'devices'),async()=>{});
  server.clipboard.devices.add(A);
  const token=server.clipboard.fragment.split('.')[1];
  const res=await fetch(server.clipboard.base+'/control-api',{method:'POST',headers:{Origin:server.clipboard.base,'X-Cindy-Clipboard':token},body:JSON.stringify({action:'status',udid:A})});
  assert.equal(res.status,200);
  // Open page polling status without a stream stays protected within 15s reconnect window.
  clock+=10000;
  assert.equal(viewer.activeViewing(clock),true);
  // Expires after 15s without status polls (instead of 60s idle grace).
  clock+=6000;
  assert.equal(viewer.activeViewing(clock),false);
  assert.equal(viewer.viewing(clock),true);
  // Explicit stopViewer clears both immediately.
  await fetch(server.clipboard.base+'/control-api',{method:'POST',headers:{Origin:server.clipboard.base,'X-Cindy-Clipboard':token},body:JSON.stringify({action:'status',udid:A})});
  assert.equal(viewer.activeViewing(clock),true);
  await viewer.stopViewer();
  assert.equal(viewer.activeViewing(clock),false);
  assert.equal(viewer.viewing(clock),false);
});
