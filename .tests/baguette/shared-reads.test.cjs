'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),os=require('node:os'),vm=require('node:vm'),http=require('node:http'),{EventEmitter}=require('node:events');
const node=path.resolve('cindy-simulator/node');
const {createSharedReads}=require(path.join(node,'shared-reads.cjs'));
const {phoneScreen}=require(path.join(node,'platform-screen.cjs'));
const A='00000000-0000-4000-8000-00000000000A',B='00000000-0000-4000-8000-00000000000B';
const until=async check=>{for(let i=0;i<400;i++){if(check())return;await new Promise(r=>setTimeout(r,5));}assert.fail('condition not reached');};
class Failure extends Error{constructor(c,m,e='not_executed'){super(m);this.code=c;this.execution=e;}}

// A real HTTP server standing in for `baguette serve`.
async function baguetteServer(answer){
 const requests=[],server=http.createServer((req,res)=>{requests.push(req.url);assert.equal(req.headers.origin,base);answer(req,res);});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const base='http://127.0.0.1:'+server.address().port;
 return {base,requests,close:()=>{server.closeAllConnections();server.close();}};
}
const json=(res,value,status=200)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(value));};
const treeOf=udid=>({role:'AXApplication',udid,children:[]});
const lease=(base,count={open:0,total:0})=>({count,acquire:async()=>{count.open++;count.total++;return {base,release(){count.open--;}};}});
const soon=()=>({deadline:Date.now()+5000});

test('reads of two devices answered out of order keep their own answers and give the server back',async()=>{
 const s=await baguetteServer((req,res)=>{const udid=req.url.split('/')[2];setTimeout(()=>json(res,{ok:true,tree:treeOf(udid)}),udid===A?40:1);});
 try{
  const l=lease(s.base),reads=createSharedReads(l);
  const all=await Promise.all([A,B,A,B].map(u=>reads.describe(u,null,soon())));
  assert.deepEqual(all.map(r=>r.tree.udid),[A,B,A,B]);assert.deepEqual(l.count,{open:0,total:4});
  await reads.describe(A,{x:1,y:1},soon());assert.equal(s.requests.at(-1),`/simulators/${A}/describe-ui.json?x=1&y=1`);
 }finally{s.close();}
});

test('an answer that there is nothing to read is a result; anything else sends the caller to the one-shot command',async()=>{
 let mode;
 const s=await baguetteServer((req,res)=>{
  if(mode==='empty')return json(res,{ok:false,error:'no accessibility data'});
  if(mode==='error')return json(res,{ok:false,error:'unavailable'},500);
  if(mode==='garbage'){res.writeHead(200);return res.end('<html>');}
  if(mode==='cut'){res.writeHead(200,{'content-length':'100'});res.write('{"ok":');return setTimeout(()=>res.destroy(),5);}
  res.destroy();
 });
 try{
  const read=()=>createSharedReads(lease(s.base));
  mode='empty';assert.deepEqual(await read().describe(A,null,soon()),{error:'no accessibility data'});
  for(mode of ['garbage','cut','drop'])assert.equal(await read().describe(A,null,soon()),null,mode);
  // A 500 can be this server's own trouble; a process of its own may still read the screen.
  mode='error';assert.deepEqual(await read().describe(A,null,soon()),null);
  assert.equal(await read().screenshot(A,{format:'png',divisor:6,...soon()}),null);
 }finally{s.close();}
});

test('a device the server keeps failing on uses one-shot commands for a minute; other devices are unaffected',async()=>{
 const s=await baguetteServer((req,res)=>req.url.includes(A)?json(res,{ok:false,error:'x'},500):json(res,{ok:true,tree:treeOf(B)}));
 try{
  let clock=0;const reads=createSharedReads({...lease(s.base),now:()=>clock});
  for(let i=0;i<6;i++)assert.equal(await reads.describe(A,null,{deadline:clock+5000}),null);
  assert.equal(s.requests.length,3,'three strikes, then the server is left alone');
  assert.ok((await reads.describe(B,null,{deadline:clock+5000})).tree);
  clock+=60001;await reads.describe(A,null,{deadline:clock+5000});assert.equal(s.requests.length,5);
 }finally{s.close();}
});

test('a server that hangs is stopped; one that is only slow is not; neither holds a read past its time',async()=>{
 for(const hung of [true,false]){
  let retired=0;
  const s=await baguetteServer((req,res)=>{if(!hung&&req.url==='/simulators')json(res,[]);});
  try{
   let probes=0;const {get}=require(path.join(node,'shared-reads.cjs'));
   const reads=createSharedReads({...lease(s.base),retire:async()=>{retired++;},request:(url,o)=>get(url,{...o,timeout:url.endsWith('/simulators')?(probes++,50):o.timeout})});
   const started=Date.now();
   assert.equal(await reads.describe(A,null,{deadline:started+300}),null);
   assert.ok(Date.now()-started<1500);
   await until(()=>probes===1);await new Promise(r=>setTimeout(r,120));
   assert.equal(retired,hung?1:0);
  }finally{s.close();}
 }
});

test('a server that starts too slowly is not waited for, and is handed back once it is up',async()=>{
 let finish;const count={open:0};
 const reads=createSharedReads({startMs:30,acquire:()=>new Promise(r=>{finish=()=>{count.open++;r({base:'http://127.0.0.1:1',release(){count.open--;}});};})});
 assert.equal(await reads.describe(A,null,soon()),null);
 finish();await until(()=>count.open===0);
 const failing=createSharedReads({acquire:async()=>{failing.tries=(failing.tries||0)+1;throw Error('parked');}});
 for(let i=0;i<3;i++)assert.equal(await failing.describe(A,null,soon()),null);
 assert.equal(failing.tries,1,'and it is not asked again right away');
});

const connected=(orientation,extra='')=>`Port:\n    Class: Display\nConnected Screens:\n    (1) LCD:\n        Screen ID: 1\n        Device Name: primary\n        Screen Type: Integrated\n        Pixel Size: {1206, 2622}\n        Preferred UI Scale: 3\n        UI Orientation: ${orientation}\n${extra}    (2) TVOut:\n        Screen ID: 2\n        Device Name: external-0\n        Screen Type: TVOut\n        Pixel Size: {720, 480}\n        Preferred UI Scale: 1\n        UI Orientation: Ambiguous\n`;
const second='    (3) LCD:\n        Screen ID: 3\n        Device Name: primary-1\n        Screen Type: Integrated\n        Pixel Size: {2034, 1398}\n        Preferred UI Scale: 3\n        UI Orientation: Portrait\n';
test('simctl settles the screen of a one-panel device only; foldables and unknown orientations are not guessed',()=>{
 for(const [text,orientation] of [['Portrait','portrait'],['Landscape Left','landscape-left'],['Landscape Right','landscape-right']])
  assert.deepEqual(phoneScreen(connected(text)),{panels:1,screen:{width:402,height:874,orientation,target:{screenId:1,litPanel:'primary',pixelSize:{width:1206,height:2622}}}});
 for(const text of ['Ambiguous','Portrait Upside Down?','constructor'])assert.deepEqual(phoneScreen(connected(text)),{panels:1,screen:null});
 assert.deepEqual(phoneScreen(connected('Portrait').replace(/ +UI Orientation: Portrait\n/,'')),{panels:1,screen:null},'older Xcodes leave it out');
 assert.deepEqual(phoneScreen(connected('Portrait',second)),{panels:2,screen:null});
 assert.deepEqual(phoneScreen(connected('Portrait',second.replace('Preferred UI Scale: 3','Preferred UI Scale: ?'))),{panels:2,screen:null},'a panel that cannot be read still counts');
 assert.deepEqual(phoneScreen(''),{panels:0,screen:null});
});

function agentWith({foldable=false,serve=true}={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'baguette-reads-')),commands=[],served=[],state={turned:'Portrait',serve};
 const screen={width:402,height:874,orientation:'portrait',target:{litPanel:'primary',pixelSize:{height:2622,width:1206},screenId:1}};
 const tree={role:'AXApplication',frame:{x:0,y:0,width:402,height:874},screen,children:[{role:'AXButton',label:'OK',frame:{x:100,y:100,width:50,height:40}}]};
 const run=async(file,args)=>{
  if(file==='/bag'){commands.push(args[0]);if(args[0]==='describe-ui')return {stdout:JSON.stringify(tree)};if(args[0]==='chrome')return {stdout:'{}'};
   if(args[0]==='screenshot'&&args.includes('--output'))fs.writeFileSync(args[args.indexOf('--output')+1],'cli');return {stdout:Buffer.from('cli')};}
  if(args[2]?.endsWith('image.jxa.js')){state.rendered=fs.readFileSync(args[3],'utf8');fs.writeFileSync(args[4],'out');return {stdout:'{"width":402,"height":874}'};}
  if(args[2]?.endsWith('ocr.jxa.js'))return {stdout:'[]'};
  return {stdout:''};
 };
 const sim=async args=>args[2]==='enumerate'?{stdout:connected(state.turned,foldable?second:'')}:{stdout:''};
 const reads={describe:async(udid,point)=>{served.push(point?'probe':'tree');return state.serve?{tree}:null;},screenshot:async(udid,{format,divisor})=>{served.push(`${format}/${divisor}`);if(state.turnOnShot)state.turned='Landscape Left';return state.serve?Buffer.from('served'):null;}};
 const agent=require(path.join(node,'agent.cjs')).createAgent({binary:'/bag',deviceSet:root,root,run,sim,Failure,reads});
 return {agent,commands,served,state,device:{udid:A},close:()=>fs.rmSync(root,{recursive:true,force:true})};
}
test('the Agent reads the screen without a Baguette command per read',async()=>{
 const f=agentWith();
 try{
  assert.equal((await f.agent.describe(f.device,{})).total,1);
  await f.agent.screenshot(f.device,{corners:false});assert.equal(f.state.rendered,'served');
  await f.agent.readText(f.device);
  assert.equal((await f.agent.waitFor(f.device,{text:'OK',timeout:2})).met,true);
  assert.equal((await f.agent.waitFor(f.device,{stable:0.2,timeout:3})).met,true);
  assert.deepEqual(f.commands,[]);assert.deepEqual([...new Set(f.served)],['tree','jpg/1','png/6']);
  // The server's picture went through a JPEG, so an exact PNG keeps the lossless command.
  await f.agent.screenshot(f.device,{format:'png',corners:false});assert.equal(f.state.rendered,'cli');
  await f.agent.nativeScreenshot(f.device);assert.equal(f.state.rendered,'cli');
 }finally{f.close();}
});
test('every read falls back to its own command when the server cannot answer',async()=>{
 const f=agentWith({serve:false});
 try{
  assert.equal((await f.agent.describe(f.device,{})).total,1);
  await f.agent.screenshot(f.device,{corners:false});assert.equal(f.state.rendered,'cli');
  assert.equal((await f.agent.waitFor(f.device,{stable:0.2,timeout:3})).met,true);
  assert.deepEqual([...new Set(f.commands)],['describe-ui','screenshot']);
 }finally{f.close();}
});
test('a screenshot still fails when the screen turns while it is taken',async()=>{
 const f=agentWith();
 try{
  f.state.turnOnShot=true;
  await assert.rejects(f.agent.screenshot(f.device,{corners:false}),e=>e.code==='SCREEN_CHANGED');
 }finally{f.close();}
});
test('a foldable’s pictures and screen checks never come from the server, whose lit panel can be out of date',async()=>{
 const f=agentWith({foldable:true});
 try{
  await f.agent.describe(f.device,{});await f.agent.screenshot(f.device,{corners:false});
  assert.equal(f.state.rendered,'cli');assert.deepEqual(f.served,['tree']);
  assert.deepEqual(f.commands,['input','screenshot','input'],'the empty pinned input checks which panel is lit');
  assert.equal(await f.agent.press(f.device,'home'),false,'its buttons keep their own process');
 }finally{f.close();}
});

// viewer.cjs with fake processes: who owns the shared server, and when it stops.
function viewerContext(){
 const launched=[],timers=[];
 const context={module:{exports:{}},__dirname:node,process:{stderr:{write(){}}},Date,
  setTimeout:(fn,ms)=>{const t={fn,ms,cleared:false,unref(){}};timers.push(t);if(ms<1000)setImmediate(()=>{if(!t.cleared){t.cleared=true;fn();}});return t;},
  clearTimeout:t=>{if(t)t.cleared=true;},
  require(name){
   if(name==='node:fs')return {readFileSync:()=>{throw Error('no saved session');},mkdirSync(){},writeFileSync(){},renameSync(){},rmSync(){}};
   if(name==='./clipboard.cjs')return {createClipboard:async()=>({devices:new Set(),base:'http://127.0.0.1:1',fragment:'c',session:{port:1,token:'t'},viewers:()=>0,close(){}})};
   if(name==='node:child_process')return {execFileSync:()=>'',spawn(_f,args){const child=new EventEmitter();child.args=args;child.stdout=new EventEmitter();child.stderr=new EventEmitter();child.exitCode=null;child.signalCode=null;child.kill=signal=>{child.signalCode=signal;setImmediate(()=>child.emit('close',null,signal));};launched.push(child);return child;}};
   if(name==='node:http')return {get(_u,_o,callback){const request=new EventEmitter(),response=new EventEmitter();response.statusCode=200;response.resume=()=>{};setImmediate(()=>{callback(response);response.emit('end');});return request;}};
   return require(name.startsWith('./')?path.join(node,name):name);
  }};
 vm.runInNewContext(fs.readFileSync(path.join(node,'viewer.cjs'),'utf8'),context);
 const children=new Set(),viewer=context.module.exports;
 return {viewer,launched,children,acquire:()=>viewer.acquireReads('/bag','/set',children,async()=>{}),
  idle:()=>timers.filter(t=>!t.cleared&&t.ms===120000),fire(){for(const t of this.idle()){t.cleared=true;t.fn();}}};
}
test('concurrent reads start one server, which stops once they have paused',async()=>{
 const v=viewerContext();
 const [a,b]=await Promise.all([v.acquire(),v.acquire()]);
 assert.equal(v.launched.length,1);assert.equal(a.base,b.base);
 a.release();a.release();assert.equal(v.idle().length,0,'still in use, and a second release counts once');
 b.release();assert.equal(v.idle().length,1);
 (await v.acquire()).release();assert.equal(v.idle().length,1);assert.equal(v.launched.length,1);
 v.fire();await until(()=>!v.children.size);assert.equal(v.launched[0].signalCode,'SIGTERM');
 (await v.acquire()).release();assert.equal(v.launched.length,2,'and starts again on demand');
});
test('a viewer or Live Screen that uses the reads’ server keeps it, even while it is still starting',async()=>{
 for(const claim of ['openViewer','nativeBase']){
  const v=viewerContext();
  const reading=v.acquire(),claimed=claim==='openViewer'?v.viewer.openViewer('/bag','/set',v.children,A,async()=>{}):v.viewer.nativeBase('/bag','/set',v.children,async()=>{});
  (await reading).release();await claimed;(await v.acquire()).release();
  assert.equal(v.launched.length,1);assert.equal(v.idle().length,0,claim);
  await v.viewer.retireReads();assert.equal(v.launched[0].signalCode,null,'a slow read never stops it either');
 }
 const v=viewerContext();(await v.acquire()).release();
 assert.ok(v.viewer.existingViewerUrl(A));v.fire();assert.equal(v.launched[0].signalCode,null,'handing out its address is using it');
});
test('memory recycling waits for reads, and a server parked after crashing is left to the user',async()=>{
 const v=viewerContext(),l=await v.acquire(),later=Date.now()+600000;
 assert.equal(await v.viewer.recycleIfBloated({rssKb:()=>4*1024*1024,now:later}),false);
 l.release();assert.equal(await v.viewer.recycleIfBloated({rssKb:()=>4*1024*1024,now:later}),true);
 assert.equal(v.launched.length,2);
 for(let i=0;i<6;i++){const child=v.launched.at(-1),n=v.launched.length;child.exitCode=1;child.emit('close',1,null);if(i<5)await until(()=>v.launched.length>n);}
 const n=v.launched.length;await assert.rejects(v.acquire(),/parked/);assert.equal(v.launched.length,n);
});

test('a stale hung-server probe from a replaced or recycled reads server does not stop the newer healthy server',async()=>{
 // Case 1: server #1 is replaced by server #2 on a new port while checkHung(#1) is still in flight.
 const v=viewerContext();
 let finishProbe;
 const probeStarted=new Promise(resolve=>{
  v.reads=createSharedReads({
   acquire:v.acquire,
   retire:target=>v.viewer.retireReads(target),
   request:async url=>{
    if(url.endsWith('/simulators')){
     resolve(url);
     await new Promise(r=>{finishProbe=r;});
     throw Object.assign(new Error('ECONNREFUSED old server'),{code:'ECONNREFUSED'});
    }
    throw Object.assign(new Error('No answer in time'),{code:'READ_TIMEOUT'});
   },
  });
 });
 assert.equal(await v.reads.describe(A,null,soon()),null);
 await probeStarted;
 assert.equal(v.launched.length,1);
 await v.viewer.stopViewer();
 const lease2=await v.acquire();
 assert.equal(v.launched.length,2);
 finishProbe();
 await new Promise(r=>setTimeout(r,30));
 assert.equal(v.launched[1].signalCode,null,'replaced server #2 stays alive');

 // Case 2: same-port restart via recycleIfBloated increments generation; stale token for old generation must not kill new generation.
 const staleToken=lease2.token;
 lease2.release();
 assert.equal(await v.viewer.recycleIfBloated({rssKb:()=>4*1024*1024,now:Date.now()+600000}),true);
 assert.equal(v.launched.length,3);
 assert.equal(await v.viewer.retireReads(staleToken),false,'stale generation token is ignored on same-port restart');
 assert.equal(v.launched[2].signalCode,null);

 // Case 3: matching token for the current hung generation still stops it.
 const lease3=await v.acquire();
 const currentToken=lease3.token;
 lease3.release();
 assert.equal(await v.viewer.retireReads(currentToken),true);
 assert.equal(v.launched[2].signalCode,'SIGTERM');
});
