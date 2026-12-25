'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),os=require('node:os'),{EventEmitter}=require('node:events');
const node=path.resolve('cindy-simulator/node'),input=require(path.join(node,'input.cjs'));
const {createInputSessions,bootIdentity}=require(path.join(node,'input-sessions.cjs'));
const A={udid:'00000000-0000-4000-8000-00000000000A'},B={udid:'00000000-0000-4000-8000-00000000000B'};
const screen=(orientation='portrait')=>({width:402,height:874,orientation,target:{screenId:1,litPanel:'primary',pixelSize:{width:1206,height:2622}}});
const pin=s=>['--expected-screen',JSON.stringify(s)];
const tap=(x=100,y=200)=>input.plan(screen(),{kind:'tap',x,y,duration:0.02});
const until=async check=>{for(let i=0;i<400;i++){if(check())return;await new Promise(r=>setTimeout(r,5));}assert.fail('condition not reached');};

// Baguette as measured on real devices: a pinned process re-reads the screen before
// each down and move and names the reason when it refuses, a lift always passes, and
// a process from before a reboot gets no reason at all, only {"ok":false}.
function fakeBaguette(){
 const devices=new Map(),processes=[];
 const device=udid=>{if(!devices.has(udid))devices.set(udid,{orientation:'portrait',boot:'1',events:[],down:false});return devices.get(udid);};
 const spawnImpl=(file,args)=>{
  const child=new EventEmitter(),udid=args[args.indexOf('--udid')+1],at=args.indexOf('--expected-screen'),d=device(udid);
  const p={child,args,udid,pinned:at<0?null:JSON.parse(args[at+1]),boot:d.boot,wrote:[],alive:true,silent:false};
  child.stdout=new EventEmitter();child.stderr=new EventEmitter();child.stdin=new EventEmitter();
  const exit=code=>{if(!p.alive)return;p.alive=false;setImmediate(()=>child.emit('exit',code));};
  child.kill=()=>exit(null);child.stdin.end=()=>exit(0);p.crash=()=>exit(null);
  child.stdin.write=line=>{
   const e=JSON.parse(line);p.wrote.push(e.type);if(!p.alive)return;
   if(p.onWrite?.(e)==='crash'){d.events.push(e.type);d.down=true;return p.crash();}
   if(p.silent)return;
   const lifts=/-up$/.test(e.type);let ack={ok:true};
   if(p.boot!==d.boot)ack={ok:false};
   else if(p.pinned&&!lifts&&p.pinned.orientation!==d.orientation)ack={ok:false,error:'screen target changed; observe again before sending new input'};
   else{d.events.push(e.type);if(/-down$/.test(e.type))d.down=true;if(lifts)d.down=false;}
   setImmediate(()=>child.stdout.emit('data',JSON.stringify(ack)+'\n'));
  };
  processes.push(p);return child;
 };
 return {device,processes,spawnImpl,alive:()=>processes.filter(p=>p.alive).length};
}
function setup(options={}){
 const bag=fakeBaguette(),children=new Set(),logs=[];
 const sessions=createInputSessions({binary:'/bag',deviceSet:'/set',children,spawnImpl:bag.spawnImpl,bootOf:async udid=>bag.device(udid).boot,log:l=>logs.push(l),...options});
 return {bag,children,logs,sessions,run:(d,steps,s=screen(),o)=>sessions.use(d,pin(s),session=>input.perform(session,steps),o)};
}

test('one checked process serves a device’s taps, stops when idle and starts again on demand',async()=>{
 const {bag,children,run}=setup({idleMs:60});
 for(let i=0;i<5;i++)await run(A,tap());
 assert.equal(bag.processes.length,1);assert.equal(children.size,1);
 assert.deepEqual(bag.processes[0].args.slice(0,5),['input','--udid',A.udid,'--device-set','/set']);
 assert.deepEqual(bag.processes[0].pinned,screen(),'the kept process still checks the screen');
 assert.equal(bag.device(A.udid).events.length,10);
 await until(()=>!bag.alive()&&!children.size);
 await run(A,tap());assert.equal(bag.processes.length,2);
});

test('a kept process refuses a turned screen: nothing is sent, not even a lift, and the next screen gets its own process',async()=>{
 const {bag,run}=setup();
 await run(A,tap());
 bag.device(A.udid).orientation='landscape-left';
 for(const steps of [tap(),input.plan(screen(),{kind:'swipe',from:[10,10],to:[10,300]}),input.plan(screen(),{kind:'pinch',center:[200,400]})]){
  const before=bag.device(A.udid).events.length,started=bag.processes.length;
  await assert.rejects(run(A,steps),e=>e.execution==='not_executed'&&/screen target changed/.test(e.message));
  assert.equal(bag.device(A.udid).events.length,before);
  assert.ok(bag.processes.length<=started+1,'a refusal is never retried');
  assert.equal(bag.processes.at(-1).wrote.length%2,1,'one down was asked for, no lift followed');
 }
 await run(A,tap(),screen('landscape-left'));
 assert.equal(bag.processes.at(-1).pinned.orientation,'landscape-left');assert.equal(bag.alive(),1);
});

test('a screen that turns mid-gesture ends it with a lift and an unknown result, without a second attempt',async()=>{
 const {bag,run}=setup();
 const steps=input.plan(screen(),{kind:'swipe',from:[10,10],to:[10,300]});
 const d=bag.device(A.udid),running=run(A,steps);
 await until(()=>d.events.includes('touch1-move'));d.orientation='landscape-left';
 await assert.rejects(running,e=>e.execution==='unknown');
 assert.equal(d.events.filter(t=>t==='touch1-down').length,1);assert.equal(d.events.at(-1),'touch1-up');assert.equal(d.down,false);
 assert.equal(bag.processes.length,1,'the same process could still lift');
});

test('a process that died while idle is replaced; one that dies after a write is reported, never repeated',async()=>{
 const {bag,run,children}=setup(),d=bag.device(A.udid);
 await run(A,tap());bag.processes[0].crash();await until(()=>!children.size);
 await run(A,tap());assert.equal(d.events.length,4);assert.equal(bag.processes.length,2);
 // It takes the down and dies: the touch may have landed, and the finger is stuck.
 bag.processes[1].onWrite=()=>'crash';
 await assert.rejects(run(A,tap()),e=>e.execution==='unknown');
 assert.deepEqual(d.events.slice(4),['touch1-down','touch1-up']);
 assert.deepEqual(bag.processes[2].wrote,['touch1-up'],'the replacement only lifts');
 assert.equal(bag.processes[2].pinned,null,'and needs no screen check for that');
 assert.equal(d.down,false);
 await run(A,tap());assert.equal(d.events.length,8);
});

test('a missing acknowledgement is unknown: the process is stopped, the finger lifted, nothing resent',async()=>{
 const bag=fakeBaguette(),d=bag.device(A.udid);let clock=0;
 const sessions=createInputSessions({binary:'/bag',deviceSet:'/set',spawnImpl:bag.spawnImpl,bootOf:async()=>'1',now:()=>clock,log(){}});
 const run=deadline=>sessions.use(A,pin(screen()),s=>input.perform(s,tap(),{deadline,now:()=>clock}));
 await run(1000);bag.processes[0].silent=true;
 await assert.rejects(run(30),e=>e.execution==='unknown'&&/no acknowledgement/.test(e.message));
 assert.equal(bag.processes[0].alive,false);
 assert.deepEqual(bag.processes.map(p=>p.wrote),[['touch1-down','touch1-up','touch1-down'],['touch1-up']]);
 // A spent deadline before the first contact sends nothing at all.
 clock=100;await assert.rejects(run(100),e=>e.execution==='not_executed');
 assert.equal(d.events.filter(t=>t==='touch1-down').length,1);
});

test('a gesture that runs out of time still lets go',async()=>{
 let clock=0;const {bag,sessions}=setup({now:()=>clock}),d=bag.device(A.udid);
 const steps=input.plan(screen(),{kind:'tap',x:1,y:1,duration:5});
 await assert.rejects(sessions.use(A,pin(screen()),s=>{const p=input.perform(s,steps,{deadline:1000,now:()=>clock});clock=1000;return p;}),e=>e.execution==='unknown');
 assert.deepEqual(d.events,['touch1-down','touch1-up']);
});

test('a session never crosses a reboot, and is not kept when the boot cannot be identified',async()=>{
 const {bag,run}=setup(),d=bag.device(A.udid);
 await run(A,tap());d.boot='2';
 await run(A,tap());assert.equal(bag.processes.length,2);assert.equal(d.events.length,4);assert.equal(bag.alive(),1);
 // Rebooted between the check and the write: no reason comes back, so the result stays unknown.
 const old=bag.processes[1];old.onWrite=()=>{d.boot='3';};
 await assert.rejects(run(A,tap()),e=>e.execution==='unknown');
 const blind=setup({bootOf:async()=>null});
 await blind.run(A,tap());await blind.run(A,tap());
 await until(()=>!blind.bag.alive());assert.equal(blind.bag.processes.length,2);
});

test('the boot identity follows the file launchd writes once per boot',async()=>{
 const set=fs.mkdtempSync(path.join(os.tmpdir(),'baguette-boot-')),dir=path.join(set,A.udid,'data/var/run'),file=path.join(dir,'launchd_bootstrap.plist');
 try{
  assert.equal(await bootIdentity(set,A.udid),null);
  fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(file,'1');
  const first=await bootIdentity(set,A.udid);assert.ok(first);assert.equal(await bootIdentity(set,A.udid),first);
  fs.rmSync(file);fs.writeFileSync(file,'2');fs.utimesSync(file,1,1);
  assert.notEqual(await bootIdentity(set,A.udid),first);
 }finally{fs.rmSync(set,{recursive:true,force:true});}
});

test('devices never share a process, and a second caller on one device does not wait or interleave',async()=>{
 const {bag,run}=setup();
 const long=()=>input.plan(screen(),{kind:'swipe',from:[10,10],to:[10,300],duration:0.2});
 await Promise.all([run(A,long()),run(B,long()),run(A,tap()),run(B,tap())]);
 for(const p of bag.processes){assert.equal(p.wrote[0],'touch1-down');assert.equal(p.wrote.filter(t=>t==='touch1-down').length,1,'one gesture per process at a time');assert.equal(p.wrote.at(-1),'touch1-up');}
 for(const d of [A,B]){
  assert.equal(bag.processes.filter(p=>p.udid===d.udid).length,2);
  assert.equal(bag.device(d.udid).events.length,14);
 }
 await until(()=>bag.alive()===2);
 // One device’s crash neither lifts nor stops the other’s finger.
 const b=run(B,input.plan(screen(),{kind:'drag',from:[10,10],to:[10,300],hold:0.15,duration:0.05}));
 await until(()=>bag.device(B.udid).down);
 bag.processes.find(p=>p.alive&&p.udid===A.udid).onWrite=()=>'crash';
 await assert.rejects(run(A,tap()),e=>e.execution==='unknown');
 assert.equal(bag.device(B.udid).down,true);await b;
 assert.equal(bag.device(B.udid).down,false);
});

test('shutting a device down drops its idle sessions at once and lets a running gesture finish',async()=>{
 const {bag,sessions,run}=setup();
 await run(A,tap());await run(B,tap());await sessions.use(A,[],s=>input.perform(s,[{envelope:{type:'button',button:'home',duration:0},waitMs:0}]));
 assert.equal(bag.alive(),3,'touches and keys use separate processes');
 sessions.drop(A.udid);await until(()=>bag.alive()===1);
 const running=run(B,input.plan(screen(),{kind:'drag',from:[10,10],to:[10,300],hold:0.05,duration:0.05}));
 await until(()=>bag.device(B.udid).down);sessions.drop(B.udid);
 await running;assert.equal(bag.device(B.udid).down,false);
 await until(()=>!bag.alive());
});

test('a stopping worker lifts a finger that is down before it closes the process',async()=>{
 const {bag,sessions,run}=setup();
 const running=run(A,input.plan(screen(),{kind:'tap',x:5,y:5,duration:5}));running.catch(()=>{});
 await until(()=>bag.device(A.udid).down);
 await sessions.close();
 assert.equal(bag.device(A.udid).down,false);assert.equal(bag.alive(),0);
});

test('close() prevents in-flight and later use() calls from spawning new processes',async()=>{
 const bag=fakeBaguette();
 let bootStartedResolve,finishBoot;
 const bootStarted=new Promise(r=>{bootStartedResolve=r;});
 const sessions=createInputSessions({
  binary:'/bag',deviceSet:'/set',children:new Set(),spawnImpl:bag.spawnImpl,
  bootOf:async()=>{bootStartedResolve();return await new Promise(r=>{finishBoot=r;});},
  log(){},
 });
 const pendingUse=sessions.use(A,pin(screen()),session=>input.perform(session,tap()));
 await bootStarted;
 await sessions.close();
 finishBoot('1');
 await assert.rejects(pendingUse,e=>e.code==='INPUT_FAILED'&&e.execution==='not_executed'&&/closed/i.test(e.message));
 await assert.rejects(sessions.use(A,pin(screen()),session=>input.perform(session,tap())),e=>e.code==='INPUT_FAILED'&&e.execution==='not_executed');
 assert.equal(bag.processes.length,0,'no baguette input process is spawned after close()');
});

test('close() while a gesture holds a silent session does not spawn a stray lifter process afterwards',async()=>{
 const bag=fakeBaguette();
 let downSentResolve;
 const downSent=new Promise(r=>{downSentResolve=r;});
 const wrappedSpawn=(file,args)=>{
  const child=bag.spawnImpl(file,args);
  const p=bag.processes.at(-1);
  const origWrite=child.stdin.write;
  child.stdin.write=line=>{
   const e=JSON.parse(line);
   if(e.type==='touch1-down'){
    origWrite(line);
    p.silent=true;
    downSentResolve();
    return;
   }
   origWrite(line);
  };
  return child;
 };
 const sessions=createInputSessions({binary:'/bag',deviceSet:'/set',children:new Set(),spawnImpl:wrappedSpawn,bootOf:async()=>'1',log(){}});
 const running=sessions.use(A,pin(screen()),session=>input.perform(session,input.plan(screen(),{kind:'tap',x:5,y:5,duration:1.1})));
 running.catch(()=>{});
 await downSent;
 await until(()=>bag.device(A.udid).down);
 await sessions.close();
 await running.catch(()=>{});
 await new Promise(r=>setTimeout(r,20));
 assert.equal(bag.processes.length,1,'no stray lifter process spawned after close()');
 assert.equal(bag.alive(),0);
});

test('close() shuts down an active end() lifter and is idempotent across concurrent calls',async()=>{
 const bag=fakeBaguette();
 let lifterStartedResolve;
 const lifterStarted=new Promise(r=>{lifterStartedResolve=r;});
 const wrappedSpawn=(file,args)=>{
  const child=bag.spawnImpl(file,args);
  const p=bag.processes.at(-1);
  if(bag.processes.length===1){
   p.onWrite=e=>e.type==='touch1-down'?'crash':undefined;
  }else if(bag.processes.length===2){
   p.silent=true;
   lifterStartedResolve();
  }
  return child;
 };
 const s=createInputSessions({binary:'/bag',deviceSet:'/set',children:new Set(),spawnImpl:wrappedSpawn,bootOf:async()=>'1',log(){}});
 const failedGesture=s.use(A,pin(screen()),session=>input.perform(session,tap()));
 failedGesture.catch(()=>{});
 await lifterStarted;
 assert.equal(bag.processes.length,2,'lifter started after crash');
 await Promise.all([s.close(),s.close()]);
 await failedGesture.catch(()=>{});
 assert.equal(bag.alive(),0,'in-flight lifter is closed by close()');
});

test('taps through the Agent keep one checked process, and a turned screen is SCREEN_CHANGED with nothing sent',async()=>{
 const set=fs.mkdtempSync(path.join(os.tmpdir(),'baguette-agent-')),run=path.join(set,A.udid,'data/var/run');
 fs.mkdirSync(run,{recursive:true});fs.writeFileSync(path.join(run,'launchd_bootstrap.plist'),'1');
 class Failure extends Error{constructor(c,m,e='not_executed'){super(m);this.code=c;this.execution=e;}}
 const bag=fakeBaguette(),d=bag.device(A.udid),commands=[];
 const names={portrait:'Portrait','landscape-left':'Landscape Left'};
 const sim=async args=>{assert.deepEqual(args,['io',A.udid,'enumerate']);return {stdout:`Connected Screens:\n    (1) LCD:\n        Screen ID: 1\n        Device Name: primary\n        Screen Type: Integrated\n        Pixel Size: {1206, 2622}\n        Preferred UI Scale: 3\n        UI Orientation: ${names[d.orientation]}\n`};};
 const agent=require(path.join(node,'agent.cjs')).createAgent({binary:'/bag',deviceSet:set,root:set,run:async(_f,args)=>{commands.push(args[0]);return {stdout:''};},sim,Failure,spawnImpl:bag.spawnImpl});
 try{
  for(let i=0;i<3;i++)await agent.tap(A,{x:100,y:100+i,observe:'none'});
  assert.equal(await agent.press(A,'home',0),true);assert.equal(await agent.press(A,'home',0),true);
  assert.equal(bag.processes.length,2);assert.deepEqual(commands,[],'no Baguette command per action');
  assert.deepEqual(d.events,['touch1-down','touch1-up','touch1-down','touch1-up','touch1-down','touch1-up','button','button']);
  d.orientation='landscape-left';
  await assert.rejects(agent.tap(A,{x:100,y:100,observe:'none'}),e=>e.code==='SCREEN_CHANGED'&&e.execution==='not_executed');
  assert.equal(d.events.length,8);
  await agent.close();assert.equal(bag.alive(),0);
 }finally{fs.rmSync(set,{recursive:true,force:true});}
});
