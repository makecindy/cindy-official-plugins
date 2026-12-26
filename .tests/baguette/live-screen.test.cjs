'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const L=require('../../cindy-simulator/node/live-screen.cjs');
const {createTaskBindings}=require('../../cindy-simulator/node/tasks.cjs');
const ghost=require('../../cindy-simulator/ghost.json');

const PHONE='00000000-0000-4000-8000-0000000000A1',PAD='00000000-0000-4000-8000-0000000000A2',TV='00000000-0000-4000-8000-0000000000A3',
  VISION='00000000-0000-4000-8000-0000000000A4',DROID='00000000-0000-4000-8000-0000000000A5';
// avcC records from native/android-encoder (VideoToolbox), as Baguette sends them.
const AVCC={'1178x2556':'01640033ffe1001727640033ac1314100128050792e6a0404040f08042108001000428ee3cb0fdf8f800',
  '1080x2400':'01640033ffe1001627640033ac131411011004b7979a81010103c201084601000428ee3cb0fdf8f800',
  '2400x1080':'01640033ffe1001627640033ac13141100960227e59a81010103c201084601000428ee3cb0fdf8f800',
  '1920x1080':'0164002affe100152764002aac1314501e0089f966a0404040f080425801000428ee3cb0fdf8f800',
  '1206x2622':'01640033ffe1001627640033ac13143c04c0149e6a9a81010103c20108f801000428ee3cb0fdf8f800'};
const envelope=(type,bytes)=>Buffer.concat([Buffer.from([type]),Buffer.from(bytes)]);
const avcc=size=>envelope(1,Buffer.from(AVCC[size],'hex'));
// Counts its 5 ms polls, not elapsed time: a stalled process has not had its chance to send yet.
const until=async(check,ms=2000)=>{for(let polls=ms/5;!check();polls--){if(polls<=0)throw Error('timed out');await new Promise(r=>setTimeout(r,5));}};
// With setTimeout and setInterval mocked: time passes only here, and each due timer's sends finish before the next.
const pass=async(t,ms)=>{for(let i=0;i<ms;i+=50){t.mock.timers.tick(50);await new Promise(r=>setImmediate(r));}};
const list=()=>[
  {udid:PHONE,name:'iPhone 18 Pro',state:'Booted',runtime:'com.apple.CoreSimulator.SimRuntime.iOS-27-0',deviceType:'com.apple.CoreSimulator.SimDeviceType.iPhone-18-Pro',platform:'ios'},
  {udid:PAD,name:'iPad Pro',state:'Booting',runtime:'com.apple.CoreSimulator.SimRuntime.iOS-27-0',deviceType:'com.apple.CoreSimulator.SimDeviceType.iPad-Pro-13-inch-M5',platform:'ios'},
  {udid:TV,name:'Apple TV 4K','state':'Booted',runtime:'com.apple.CoreSimulator.SimRuntime.tvOS-27-0',deviceType:'com.apple.CoreSimulator.SimDeviceType.Apple-TV-4K-3rd-generation-4K',platform:'ios'},
  {udid:VISION,name:'Apple Vision Pro',state:'Shutdown',runtime:'com.apple.CoreSimulator.SimRuntime.xrOS-27-0',deviceType:'com.apple.CoreSimulator.SimDeviceType.Apple-Vision-Pro',platform:'ios'},
  {udid:DROID,name:'Android Phone',state:'Booted',runtime:'android:android-36:google_apis:arm64-v8a',deviceType:'android:phone',platform:'android'},
];
class FakeSocket{
  static all=[];
  constructor(url){this.url=url;this.sent=[];this.probes=0;this.pending=[];this.readyState=0;FakeSocket.all.push(this);setImmediate(()=>{this.readyState=1;this.onopen?.();});}
  send(text){this.sent.push(JSON.parse(text));}
  close(){if(this.readyState===3)return;this.readyState=3;this.onclose?.();}
  binary(buffer){this.onmessage?.({data:buffer.buffer.slice(buffer.byteOffset,buffer.byteOffset+buffer.length)});}
  text(value){this.onmessage?.({data:JSON.stringify(value)});}
  // The orientation probe (Baguette's describe-ui over HTTP) for this device, answered by reply().
  probe(){this.probes++;return new Promise(resolve=>this.pending.push(resolve));}
  reply(orientation,litPanel){this.pending.shift()?.({ok:true,tree:{screen:{orientation,...(litPanel?{target:{litPanel}}:{})}}});return new Promise(r=>setImmediate(r));}
  // Baguette: an avcC on connect, then answers the orientation probe.
  answer(orientation,litPanel){if(this.pending.length)this.reply(orientation,litPanel);}
}
function fixture(t,{enabled=true,orientation='portrait',panel,size='1178x2556',devices=list(),errors=()=>undefined,tasks=null,request=null}={}){
  const calls=[],touches=[],sendTouch=[];let on=enabled,clock=Date.now();// Moves only through advance().
  const busy={times:0};
  const state={enabled:()=>on,set:v=>{on=v;}};
  const runtime={
    assertEnabled:async()=>{if(!on)throw Object.assign(Error('paused'),{code:'RUNTIME_DISABLED'});},
    touch:()=>touches.push(Date.now()),
    request:async(method,params)=>{calls.push([method,params]);return request?request(method,params):{execution:'executed'};},
    exclusive:async(fn,key)=>{calls.push(['exclusive',key]);if(busy.times>0){busy.times--;throw Object.assign(Error('device busy'),{code:'BUSY'});}return fn();},
  };
  const agent={press:async(d,p)=>{calls.push(['android.press',p.button]);return {execution:'executed'};},typeText:async(d,p)=>{calls.push(['android.type',p]);return {execution:'executed'};},release:async()=>{calls.push(['android.release']);}};
  const model={width:1080,height:2400};
  let sink=null,control=null,streamed=null;
  const live=L.createLiveScreen({devices:async()=>({devices:errors()?[]:devices,platformErrors:errors()}),tasks,controls:()=>runtime,appleBase:async()=>'http://127.0.0.1:9',appleHost:true,now:()=>clock,
    android:()=>({devices:{target:async()=>({udid:DROID,model,endpoint:{port:1}})},agent}),
    serve:({sink:s,control:c,res,signal})=>{sink=s;control=c;s.begin('application/x-cindy-android-avcc');return new Promise(resolve=>{streamed=resolve;signal.addEventListener('abort',resolve,{once:true});});},
    rpc:async(endpoint,method,body)=>{sendTouch.push(body.touches);return {};},
    describeUi:async(base,udid)=>FakeSocket.all.findLast(ws=>ws.url.includes(`/simulators/${udid}/`)).probe(),
    hinge:async()=>panel?{ok:true,foldable:true,litPanel:panel}:{ok:true,foldable:false},
    // As on iPhone Duo, a foldable's stream reports its hinge only after the first frame.
    WebSocket:class extends FakeSocket{constructor(url){super(url);setImmediate(()=>{this.binary(avcc(size));if(panel)this.text({type:'hinge',angleDegrees:180});this.answer(orientation,panel);});}}});
  t.after(()=>{t.mock.timers.reset();live.stop();});// Real timers first: mocked ones cannot clear them.
  return {live,calls,touches,sendTouch,busy,state,sink:()=>sink,control:()=>control,end:()=>streamed?.(),advance:ms=>{clock+=ms;}};
}
// Reads [u32 length][message] off the frame URL.
function fetchStream(url){
  return new Promise((resolve,reject)=>{
    const request=http.get(url,res=>{
      const chunks=[];let ended=false;
      res.on('data',c=>chunks.push(c));res.on('end',()=>{ended=true;});res.on('close',()=>{ended=true;});
      resolve({status:res.statusCode,headers:res.headers,ended:()=>ended,close:()=>request.destroy(),messages(){
        const all=Buffer.concat(chunks),out=[];for(let i=0;i+4<=all.length;){const n=all.readUInt32BE(i);if(i+4+n>all.length)break;out.push(all.subarray(i+4,i+4+n));i+=4+n;}return out;}});
    });
    request.on('error',reject);
  });
}
const screenOf=m=>m[0]===0x10?JSON.parse(m.subarray(1).toString('utf8')):null;
const code=async(promise,expected)=>{await assert.rejects(promise,e=>{assert.equal(e.code,expected,e.message);return true;});};

test('the manifest declares liveScreen with a node worker and keeps every liveScreen method out of Agent tools',()=>{
  assert.equal(ghost.liveScreen,true);assert.equal(ghost.node.entry,'node/worker.cjs');
  assert.ok(ghost.tools.every(t=>!/liveScreen/i.test(t.name)));
});

test('list returns this plugin’s devices with platform, state and bound tasks, without activity or boots',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'live-tasks-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const tasks=createTaskBindings(path.join(dir,'task-bindings.json'));
  await tasks.bind('task-old',PHONE,1000);await tasks.bind('task-new',PHONE.toLowerCase(),2000);await tasks.bind('task-droid',DROID,1500);
  const f=fixture(t,{tasks});
  const {screens}=await f.live.request('liveScreen.list',{_locale:'en'});
  assert.deepEqual(screens,[
    {id:PHONE,name:'iPhone 18 Pro',platform:'ios',state:'running',taskIds:['task-new','task-old']},
    {id:PAD,name:'iPad Pro',platform:'ipados',state:'starting',taskIds:[]},
    {id:TV,name:'Apple TV 4K',platform:'tvos',state:'running',taskIds:[]},
    {id:VISION,name:'Apple Vision Pro',platform:'visionos',state:'off',taskIds:[]},
    {id:DROID,name:'Android Phone',platform:'android',state:'running',taskIds:['task-droid']},
  ]);
  assert.deepEqual(f.calls,[],'no device operation');assert.equal(f.touches.length,0,'listing never renews activity');
  assert.equal(await tasks.latestForDevice(PHONE),'task-new','existing lookup keeps its answer');
  for(let i=0;i<40;i++)await tasks.bind('t'+i,PHONE,3000+i);
  assert.equal((await tasks.forDevice(PHONE,32)).length,32);
});

test('open returns a loopback URL with a 32-byte one-time token and the iPhone descriptor',async t=>{
  const f=fixture(t);
  const opened=await f.live.request('liveScreen.open',{id:PHONE,_locale:'zh-CN'});
  assert.match(opened.url,/^http:\/\/127\.0\.0\.1:\d+\/live-screen\/[0-9a-f]{64}$/);
  assert.deepEqual(opened.screen,{platform:'ios',width:1178,height:2556,cornerRadius:0.13,maxTouches:2,keyboard:true,buttons:[
    {id:'home',icon:'home',label:'主屏幕'},{id:'app-switcher',icon:'recents',label:'App 切换器'},{id:'lock',icon:'lock',label:'锁定'},
    {id:'volume-up',icon:'volume-up',label:'调高音量'},{id:'volume-down',icon:'volume-down',label:'调低音量'},
    {id:'rotate-left',icon:'rotate-left',label:'向左旋转'},{id:'rotate-right',icon:'rotate-right',label:'向右旋转'},{id:'shake',icon:'shake',label:'摇一摇'},
    {id:'orientation-portrait',icon:'rotate-right',label:'竖屏'},{id:'orientation-landscape',icon:'rotate-left',label:'横屏'}]});
  const ws=FakeSocket.all.at(-1);
  assert.equal(ws.url,`ws://127.0.0.1:9/simulators/${PHONE}/stream?format=avcc&version=v2&display=phone`);
  assert.deepEqual(ws.sent.slice(0,2),[{type:'set_fps',fps:60},{type:'force_idr'}]);
  assert.ok(f.touches.length>0,'opening is activity');
  const first=await fetchStream(opened.url);t.after(()=>first.close());
  assert.equal(first.status,200);assert.equal(first.headers['content-type'],'application/x-cindy-live-screen');
  const again=await fetchStream(opened.url);assert.equal(again.status,404,'the token accepts exactly one GET');
  assert.equal(f.live.viewing(),true,'an open stream is a viewer');
  // A second open for the same device ends the first stream and its token.
  const next=await f.live.request('liveScreen.open',{id:PHONE.toLowerCase()});
  await until(()=>first.ended());assert.equal(ws.readyState,3,'the previous device socket closes');
  assert.notEqual(next.url,opened.url);
  const second=await fetchStream(next.url);t.after(()=>second.close());assert.equal(second.status,200);
  assert.deepEqual(await f.live.request('liveScreen.close',{id:PHONE}),{closed:true});
  await until(()=>second.ended());assert.equal(f.live.viewing(),false);
  assert.equal((await fetchStream(next.url)).status,404);
  assert.deepEqual(await f.live.request('liveScreen.close',{id:PHONE}),{closed:false});
});

test('an unfetched URL expires, and the frame server only answers GET for the exact loopback host',async t=>{
  const f=fixture(t);
  const opened=await f.live.request('liveScreen.open',{id:PHONE});
  const url=new URL(opened.url);
  const status=(options)=>new Promise((resolve,reject)=>{const r=http.request({host:'127.0.0.1',port:url.port,path:url.pathname,...options},res=>{res.resume();resolve(res.statusCode);});r.on('error',reject);r.end();});
  assert.equal(await status({method:'POST'}),404);
  assert.equal(await status({method:'GET',headers:{host:'localhost:'+url.port}}),404,'DNS-rebound hosts are refused');
  assert.equal(await status({method:'GET',path:url.pathname+'0'}),404);
  f.advance(31000);f.live.sweep();
  assert.equal(await status({method:'GET'}),404,'not fetched within 30 s');
});

test('the stream sends screen JSON before the first frame, starts on a keyframe and follows orientation',async t=>{
  const f=fixture(t,{orientation:'landscape-left'});
  const opened=await f.live.request('liveScreen.open',{id:PHONE});
  // Counted before the stream opens: from then on a pause may already send a probe.
  const ws=FakeSocket.all.at(-1),probes=()=>ws.probes,initial=probes();
  const stream=await fetchStream(opened.url);t.after(()=>stream.close());
  await until(()=>stream.messages().length>=2);
  assert.ok(ws.sent.filter(m=>m.type==='force_idr').length>=2,'a keyframe is requested for the new viewer');
  ws.binary(envelope(3,[9]));// A delta before the keyframe cannot be decoded.
  ws.binary(envelope(2,[1,2,3]));ws.binary(envelope(3,[4]));
  await until(()=>stream.messages().length>=4);
  const messages=stream.messages();
  assert.deepEqual(screenOf(messages[0]),{type:'screen',width:1178,height:2556,rotation:1});assert.equal(f.live.rotation(PHONE),1);
  assert.deepEqual(messages.slice(1).map(m=>m[0]),[1,2,3]);
  assert.deepEqual([...messages[2]],[2,1,2,3],'frames are Baguette envelopes as is');
  // Frames are followed by one orientation probe once they pause; a still screen sends nothing and is not probed.
  await until(()=>probes()>initial,2500);
  // A frame during the probe (a turn still moving) asks for one more as soon as it answers.
  ws.binary(envelope(3,[4]));await new Promise(r=>setTimeout(r,300));
  const during=probes();
  await ws.reply('landscape-left');
  assert.equal(probes(),during+1,'a change during a probe is probed again at once');
  await ws.reply('landscape-left');
  await until(()=>stream.messages().length>=5);
  const before=probes();
  await new Promise(r=>setTimeout(r,1200));assert.equal(probes(),before);assert.equal(stream.messages().length,5,'unchanged orientation sends nothing');
  ws.binary(envelope(3,[5]));await until(()=>probes()>before,2500);
  await ws.reply('landscape-right');
  ws.binary(envelope(3,[6]));
  await until(()=>stream.messages().length>=8);
  assert.deepEqual(screenOf(stream.messages()[6]),{type:'screen',width:1178,height:2556,rotation:3});assert.equal(f.live.rotation(PHONE),3);
  ws.binary(avcc('1206x2622'));await until(()=>stream.messages().length>=10);
  assert.deepEqual(screenOf(stream.messages()[8]),{type:'screen',width:1206,height:2622,rotation:3},'a new picture size is announced first');
  ws.close();await until(()=>stream.ended());
  await code(f.live.request('liveScreen.input',{id:PHONE,events:[{kind:'release'}]}),'NOT_FOUND');
});

test('framing, picture sizes and backpressure helpers',()=>{
  assert.deepEqual([...L.message(0x10,Buffer.from('{}'))],[0,0,0,3,0x10,0x7b,0x7d]);
  for(const [size,hex] of Object.entries(AVCC)){const [width,height]=size.split('x').map(Number);assert.deepEqual(L.avccSize(Buffer.from(hex,'hex')),{width,height});}
  assert.equal(L.avccSize(Buffer.from('0164','hex')),null);
  const png=Buffer.alloc(24);png.writeUInt32BE(0x89504e47,0);png.write('IHDR',12,'latin1');png.writeUInt32BE(720,16);png.writeUInt32BE(1600,20);
  assert.deepEqual(L.pngSize(png),{width:720,height:1600});
  const jpeg=Buffer.from([0xff,0xd8,0xff,0xe0,0,4,0,0,0xff,0xc0,0,11,8,0x0a,0x1c,0x04,0x9a,3,1,0x22,0]);
  assert.deepEqual(L.jpegSize(jpeg),{width:1178,height:2588});
});

test('input validation rejects the whole batch before anything is sent',async t=>{
  const f=fixture(t);await f.live.request('liveScreen.open',{id:PHONE});const ws=FakeSocket.all.at(-1),sent=ws.sent.length;
  const bad=[
    'x',[{kind:'tap'}],[{kind:'touch',touches:[]}],[{kind:'touch',touches:[{id:10,x:0,y:0,phase:'began'}]}],
    [{kind:'touch',touches:[{id:0,x:1.1,y:0,phase:'began'}]}],[{kind:'touch',touches:[{id:0,x:0,y:0,phase:'down'}]}],
    [{kind:'touch',touches:[{id:0,x:0,y:0,phase:'began'},{id:0,x:1,y:1,phase:'began'}]}],
    [{kind:'touch',touches:[{id:0,x:0,y:0,phase:'moved'}],edge:'bottom'}],[{kind:'touch',touches:[{id:0,x:0,y:0,phase:'began'}],edge:'middle'}],
    [{kind:'touch',touches:[{id:0,x:0,y:0,phase:'began',pressure:1}]}],
    [{kind:'press',button:'Home'}],[{kind:'press',button:'back'}],[{kind:'text',text:''}],[{kind:'text',text:'a'.repeat(4097)}],
    [{kind:'key',code:'KeyA',modifiers:['meta']}],[{kind:'key',code:'Key-A'}],[{kind:'key',code:'F13'}],[{kind:'release',all:true}],
    [{kind:'press',button:'home'},{kind:'touch',touches:[{id:0,x:0,y:0,phase:'began'}],edge:'up'}],
    Array.from({length:65},()=>({kind:'release'})),
  ];
  for(const events of bad)await code(f.live.request('liveScreen.input',{id:PHONE,events}),'INVALID_ARGUMENT');
  assert.equal(ws.sent.length,sent);assert.deepEqual(f.calls,[],'no operation ran');
  await code(f.live.request('liveScreen.input',{id:TV,events:[{kind:'release'}]}),'NOT_FOUND');
  await code(f.live.request('liveScreen.input',{id:'../x',events:[]}),'INVALID_ARGUMENT');
  await code(f.live.request('liveScreen.control',{id:PHONE,fps:0}),'INVALID_ARGUMENT');
  await code(f.live.request('liveScreen.control',{id:PHONE,fps:61}),'INVALID_ARGUMENT');
  await code(f.live.request('liveScreen.control',{id:PHONE,keyframe:'yes'}),'INVALID_ARGUMENT');
  await code(f.live.request('liveScreen.nope',{}),'UNKNOWN_METHOD');
});

test('iOS touches map from the upright picture back to native portrait for every rotation',()=>{
  const size={width:1000,height:2000};
  const expected={0:[100,400],1:[200,1800],2:[900,1600],3:[800,200]};
  const edges={0:'bottom',1:'right',2:'right',3:'top'};
  for(const rotation of [0,1,2,3]){
    const st={mode:null,ids:[],last:new Map(),edge:null};
    const [down]=L.appleTouches(st,{kind:'touch',touches:[{id:0,x:0.1,y:0.2,phase:'began'}],edge:'bottom'},size,rotation);
    assert.deepEqual([down.type,Math.round(down.x),Math.round(down.y),down.width,down.height,down.edge],['touch1-down',...expected[rotation],1000,2000,edges[rotation]],`rotation ${rotation}`);
    const [up]=L.appleTouches(st,{kind:'touch',touches:[{id:0,x:0.1,y:0.2,phase:'ended'}]},size,rotation);
    assert.equal(up.type,'touch1-up');assert.equal(up.edge,edges[rotation],'the stroke keeps its edge');
  }
  assert.equal(L.portraitEdge('left',1),'left','only the bottom edge moves, as in Baguette’s page');
  for(const r of [0,1,2,3])for(const [x,y] of [[0,0],[0.3,0.7],[1,1]]){
    // Rotating the portrait point by `r` clockwise quarter turns gives the upright point back.
    let p=L.toPortrait(x,y,r);for(let i=0;i<r;i++)p={x:1-p.y,y:p.x};
    assert.deepEqual([p.x,p.y].map(v=>Math.round(v*1e9)/1e9),[x,y]);
  }
});

test('iOS touch sequences become Baguette one- and two-finger envelopes',()=>{
  const size={width:100,height:200},st={mode:null,ids:[],last:new Map(),edge:null};
  const step=touches=>L.appleTouches(st,{kind:'touch',touches},size,0).map(e=>e.type);
  assert.deepEqual(step([{id:3,x:.1,y:.1,phase:'began'}]),['touch1-down']);
  assert.deepEqual(step([{id:3,x:.2,y:.1,phase:'moved'}]),['touch1-move']);
  assert.deepEqual(step([{id:3,x:.2,y:.1,phase:'stationary'}]),[]);
  assert.deepEqual(step([{id:3,x:.2,y:.1,phase:'moved'},{id:5,x:.8,y:.9,phase:'began'}]),['touch1-up','touch2-down'],'a second finger starts a pinch');
  assert.deepEqual(step([{id:3,x:.25,y:.1,phase:'moved'},{id:5,x:.8,y:.9,phase:'stationary'}]),['touch2-move']);
  assert.deepEqual(step([{id:3,x:.25,y:.1,phase:'moved'},{id:5,x:.8,y:.9,phase:'stationary'},{id:7,x:.5,y:.5,phase:'began'}]),['touch2-move'],'a third finger is ignored');
  assert.deepEqual(step([{id:3,x:.25,y:.1,phase:'ended'},{id:5,x:.8,y:.9,phase:'moved'},{id:7,x:.5,y:.5,phase:'moved'}]),['touch2-up']);
  assert.deepEqual(step([{id:5,x:.8,y:.9,phase:'moved'},{id:7,x:.5,y:.5,phase:'moved'}]),[],'remaining fingers wait until they lift');
  assert.deepEqual(step([{id:5,x:.8,y:.9,phase:'ended'},{id:7,x:.5,y:.5,phase:'ended'}]),[]);
  assert.deepEqual(step([{id:1,x:.1,y:.1,phase:'began'}]),['touch1-down']);
  assert.deepEqual(step([{id:1,x:.1,y:.1,phase:'ended'},{id:2,x:.9,y:.9,phase:'began'}]),['touch1-up','touch1-down'],'quick alternate taps stay single taps');
  assert.deepEqual(L.appleRelease(st,size).map(e=>e.type),['touch1-up']);assert.deepEqual(L.appleRelease(st,size),[]);
});

test('iOS input sends touches on the stream socket and buttons, text and keys through guarded operations',async t=>{
  const f=fixture(t,{orientation:'landscape-left'});await f.live.request('liveScreen.open',{id:PHONE});const ws=FakeSocket.all.at(-1);
  const result=await f.live.request('liveScreen.input',{id:PHONE,events:[
    {kind:'touch',touches:[{id:0,x:0.5,y:0.25,phase:'began'}]},{kind:'touch',touches:[{id:0,x:0.5,y:0.25,phase:'ended'}]},
    {kind:'press',button:'home'},{kind:'press',button:'rotate-right'},{kind:'press',button:'rotate-right'},
    {kind:'text',text:'你好'},{kind:'key',code:'KeyZ',modifiers:['command','shift']},{kind:'release'}]});
  assert.deepEqual(result,{execution:'executed',completed:8});
  const touches=ws.sent.filter(m=>/^touch/.test(m.type));
  assert.deepEqual(touches[0],{type:'touch1-down',x:0.25*1178,y:0.5*2556,width:1178,height:2556});
  assert.deepEqual(f.calls,[['press',{udid:PHONE,button:'home'}],['set_state',{udid:PHONE,orientation:'landscape-right'}],['set_state',{udid:PHONE,orientation:'portrait'}],
    ['type_text',{udid:PHONE,text:'你好',method:'paste'}],['type_text',{udid:PHONE,keys:['command+shift+KeyZ']}]],'rotation steps from the last request when the App does not turn, never upside down on an iPhone');
  const {parseKey}=require('../../cindy-simulator/node/keys.cjs');assert.deepEqual(parseKey('command+shift+KeyZ'),{code:'KeyZ',modifiers:['command','shift']});
  await code(f.live.request('liveScreen.input',{id:PHONE,events:[{kind:'press',button:'menu'}]}),'INVALID_ARGUMENT');
  // A failing later event keeps the completed prefix and reports unknown.
  const failing=fixture(t,{request:()=>{throw Object.assign(Error('busy'),{code:'BUSY',execution:'not_executed'});}});await failing.live.request('liveScreen.open',{id:PHONE});
  const error=await failing.live.request('liveScreen.input',{id:PHONE,events:[{kind:'touch',touches:[{id:0,x:0,y:0,phase:'began'}]},{kind:'press',button:'home'}]}).catch(e=>e);
  assert.equal(error.code,'BUSY');assert.equal(error.execution,'unknown');assert.equal(error.completed,1);
  const first=await failing.live.request('liveScreen.input',{id:PHONE,events:[{kind:'press',button:'lock'}]}).catch(e=>e);
  assert.equal(first.execution,'not_executed');assert.equal(first.completed,0);
  const refused=fixture(t,{request:()=>({ok:false,errorCode:'DEVICE_NOT_BOOTED',message:'Boot this device first',execution:'not_executed'})});await refused.live.request('liveScreen.open',{id:PHONE});
  await code(refused.live.request('liveScreen.input',{id:PHONE,events:[{kind:'press',button:'home'}]}),'DEVICE_NOT_BOOTED');
});

test('orientation buttons set an absolute pose, so later relative turns start from it',async t=>{
  const f=fixture(t);await f.live.request('liveScreen.open',{id:PHONE});
  await f.live.request('liveScreen.input',{id:PHONE,events:[{kind:'press',button:'orientation-landscape'},{kind:'press',button:'orientation-landscape'},
    {kind:'press',button:'rotate-right'},{kind:'press',button:'orientation-portrait'}]});
  assert.deepEqual(f.calls,[['set_state',{udid:PHONE,orientation:'landscape-left'}],['set_state',{udid:PHONE,orientation:'landscape-left'}],
    ['set_state',{udid:PHONE,orientation:'landscape-right'}],['set_state',{udid:PHONE,orientation:'portrait'}]]);
});

test('a foldable offers its postures, and its inner panel turns the device a quarter from the shape asked for',async t=>{
  // iPhone Duo held upright: the inner panel shows landscape-left. The probe has not answered
  // yet when the first press arrives (it takes over a second): the hinge route tells the panel.
  const f=fixture(t,{orientation:null,panel:'secondary'});
  const opened=await f.live.request('liveScreen.open',{id:PHONE,_locale:'zh-CN'});
  assert.deepEqual(opened.screen.buttons.slice(-3),[{id:'posture-closed',icon:'menu',label:'合上'},{id:'posture-open',icon:'menu',label:'半展开'},{id:'posture-flat',icon:'menu',label:'展开'}]);
  await f.live.request('liveScreen.input',{id:PHONE,events:[{kind:'press',button:'orientation-portrait'},{kind:'press',button:'orientation-landscape'},
    {kind:'press',button:'rotate-right'},{kind:'press',button:'posture-closed'},{kind:'press',button:'posture-open'},{kind:'press',button:'posture-flat'}]});
  assert.deepEqual(f.calls,[['set_state',{udid:PHONE,orientation:'landscape-right'}],['set_state',{udid:PHONE,orientation:'portrait'}],
    ['set_state',{udid:PHONE,orientation:'portrait-upside-down'}],
    // Folding lights the outer panel: the device turns back to the landscape asked for; unfolding again turns it once more, then flat keeps it.
    ['set_state',{udid:PHONE,posture:'closed'}],['set_state',{udid:PHONE,orientation:'landscape-right'}],
    ['set_state',{udid:PHONE,posture:'open'}],['set_state',{udid:PHONE,orientation:'portrait-upside-down'}],['set_state',{udid:PHONE,posture:'flat'}]]);
  // A phone without a hinge neither lists nor takes the postures.
  const phone=fixture(t);const plain=await phone.live.request('liveScreen.open',{id:PHONE});
  assert.ok(plain.screen.buttons.every(b=>!b.id.startsWith('posture-')));
  await code(phone.live.request('liveScreen.input',{id:PHONE,events:[{kind:'press',button:'posture-flat'}]}),'INVALID_ARGUMENT');
});

test('a requested turn the picture follows shows at once; one the App refuses does not',async t=>{
  const f=fixture(t);
  const opened=await f.live.request('liveScreen.open',{id:PHONE});
  const ws=FakeSocket.all.at(-1),probes=()=>ws.probes,connected=probes();
  const stream=await fetchStream(opened.url);t.after(()=>stream.close());
  await until(()=>stream.messages().length>=1);
  const rotations=()=>stream.messages().filter(m=>m[0]===0x10).map(m=>screenOf(m).rotation);
  ws.binary(envelope(2,[1]));await until(()=>stream.messages().length>=2);
  // The pause after this frame sends a probe; it is still unanswered when the turn starts.
  await until(()=>probes()>connected,2500);
  const early=probes();
  // The App turns with the device: its frames follow the request, so the picture turns now.
  await f.live.request('liveScreen.input',{id:PHONE,events:[{kind:'press',button:'orientation-landscape'}]});
  // A keyframe (asked for by a resized viewer) and a handful of changes are not a turn yet.
  const before=rotations().length;
  ws.binary(envelope(2,[2]));for(let i=0;i<11;i++)ws.binary(envelope(3,[2]));
  await new Promise(r=>setTimeout(r,50));
  assert.equal(rotations().length,before);
  f.advance(1);ws.binary(envelope(3,[2]));// The turn shows after that probe was asked.
  await until(()=>rotations().at(-1)===1);
  // A probe asked before the turn still reads portrait: it is ignored and asked again.
  await ws.reply('portrait');
  assert.equal(rotations().at(-1),1);
  assert.ok(probes()>early,'probed again after the turn');
  await ws.reply('landscape-left');
  assert.equal(rotations().at(-1),1);
  // The Home Screen refuses portrait-to-landscape: no frames follow, nothing turns.
  const shown=rotations().length;
  await f.live.request('liveScreen.input',{id:PHONE,events:[{kind:'press',button:'orientation-portrait'}]});
  f.advance(2000);for(let i=0;i<14;i++)ws.binary(envelope(3,[3]));
  await new Promise(r=>setTimeout(r,50));
  assert.equal(rotations().length,shown,'a frame long after the request does not turn the picture');
});

test('a device shut down while shown ends its stream; a still screen that runs does not',async t=>{
  const devices=list(),f=fixture(t,{devices});
  const opened=await f.live.request('liveScreen.open',{id:PHONE});
  const stream=await fetchStream(opened.url);t.after(()=>stream.close());
  await until(()=>stream.messages().length>=1);
  // Still for a while, and still running: nothing ends.
  f.advance(5000);await new Promise(r=>setTimeout(r,1300));
  assert.equal(stream.ended(),false);
  // Shut down: Baguette keeps the stream open and just stops sending.
  devices.find(d=>d.udid===PHONE).state='Shutdown';
  f.advance(5000);await until(()=>stream.ended(),3000);
  await code(f.live.request('liveScreen.input',{id:PHONE,events:[{kind:'release'}]}),'NOT_FOUND');
});

test('the orientation probe never shares the stream with touches, so a slow probe holds none',async t=>{
  const f=fixture(t);const opened=await f.live.request('liveScreen.open',{id:PHONE});
  const ws=FakeSocket.all.at(-1),asked=ws.probes,stream=await fetchStream(opened.url);t.after(()=>stream.close());
  ws.binary(envelope(2,[1]));
  await until(()=>ws.probes>asked,2500);
  // Unanswered (Baguette takes 1–2 s): the touch still goes out at once.
  await f.live.request('liveScreen.input',{id:PHONE,events:[{kind:'touch',touches:[{id:0,x:0.5,y:0.5,phase:'began'}]}]});
  assert.equal(ws.sent.at(-1).type,'touch1-down');
  assert.deepEqual(ws.sent.map(m=>m.type).filter(type=>!/^(touch|set_fps|force_idr)/.test(type)),[],'the stream carries no probe');
  await ws.reply('portrait');
});

test('a batch ending on stationary still moves Apple fingers to the latest position',async t=>{
  const f=fixture(t);await f.live.request('liveScreen.open',{id:PHONE});const ws=FakeSocket.all.at(-1);
  const at=(phase,x)=>({kind:'touch',touches:[{id:0,x,y:0.5,phase}]});
  await f.live.request('liveScreen.input',{id:PHONE,events:[at('began',0.1),at('moved',0.3),at('stationary',0.5)]});
  const moves=ws.sent.filter(m=>m.type==='touch1-move');
  assert.equal(moves.length,1);assert.equal(moves[0].x,0.5*1178,'the move carries the last position');
});

test('closing an Android screen under a running touch lifts the finger once the device is free',async t=>{
  const f=fixture(t);const opened=await f.live.request('liveScreen.open',{id:DROID});
  const stream=await fetchStream(opened.url);t.after(()=>stream.close());await until(()=>f.sink());
  await f.live.request('liveScreen.input',{id:DROID,events:[{kind:'touch',touches:[{id:0,x:0.5,y:0.5,phase:'began'}]}]});
  f.busy.times=2;f.sendTouch.length=0;f.calls.length=0;
  f.end();await until(()=>stream.ended());
  await until(()=>f.calls.some(c=>c[0]==='android.release'),2000);
  assert.equal(f.calls.filter(c=>c[0]==='exclusive').length,3,'two busy answers, then the release');
});

test('reopening an Android device waits for the previous screen to lift its finger, and the new screen keeps its own',async t=>{
  const f=fixture(t);const opened=await f.live.request('liveScreen.open',{id:DROID});
  const stream=await fetchStream(opened.url);t.after(()=>stream.close());await until(()=>f.sink());
  await f.live.request('liveScreen.input',{id:DROID,events:[{kind:'touch',touches:[{id:0,x:0.5,y:0.5,phase:'began'}]}]});
  f.busy.times=2;f.calls.length=0;
  f.end();await until(()=>stream.ended());
  await f.live.request('liveScreen.open',{id:DROID});
  assert.equal(f.calls.filter(c=>c[0]==='android.release').length,1,'the old finger was lifted before the new screen opened');
  await f.live.request('liveScreen.input',{id:DROID,events:[{kind:'touch',touches:[{id:0,x:0.5,y:0.5,phase:'began'}]}]});
  await new Promise(r=>setTimeout(r,350));
  assert.equal(f.calls.filter(c=>c[0]==='android.release').length,1,'nothing lifts the new screen\'s finger later');
});

test('a second open of the same Apple device leaves no stream of the first behind',async t=>{
  const f=fixture(t);
  const first=f.live.request('liveScreen.open',{id:PHONE}).catch(e=>e);
  const second=f.live.request('liveScreen.open',{id:PHONE});
  await Promise.all([first,second]);
  await new Promise(r=>setTimeout(r,20));
  const open=FakeSocket.all.filter(ws=>ws.readyState===1||ws.readyState===0);
  assert.equal(open.length,1,'only the screen that stays has a stream');
});

test('a turn that failed to start never turns the picture later',async t=>{
  let fail=true;
  const f=fixture(t,{request:async(method)=>{if(method==='set_state'&&fail)throw Object.assign(Error('refused'),{code:'FAILED'});return {execution:'executed'};}});
  const opened=await f.live.request('liveScreen.open',{id:PHONE});
  const ws=FakeSocket.all.at(-1),stream=await fetchStream(opened.url);t.after(()=>stream.close());
  await until(()=>stream.messages().length>=1);
  const rotations=()=>stream.messages().filter(m=>m[0]===0x10).map(m=>screenOf(m).rotation);
  ws.binary(envelope(2,[1]));await until(()=>stream.messages().length>=2);
  await assert.rejects(f.live.request('liveScreen.input',{id:PHONE,events:[{kind:'press',button:'orientation-landscape'}]}));
  const shown=rotations().length;
  for(let i=0;i<14;i++)ws.binary(envelope(3,[2]));
  await new Promise(r=>setTimeout(r,50));
  assert.equal(rotations().length,shown,'frames after a refused turn do not turn the picture');
  fail=false;
});

test('a turn shown early is checked against the device and undone when a locked App did not turn',async t=>{
  const f=fixture(t);
  const opened=await f.live.request('liveScreen.open',{id:PHONE});
  const ws=FakeSocket.all.at(-1),connected=ws.probes,stream=await fetchStream(opened.url);t.after(()=>stream.close());
  await until(()=>stream.messages().length>=1);
  const rotations=()=>stream.messages().filter(m=>m[0]===0x10).map(m=>screenOf(m).rotation);
  ws.binary(envelope(2,[1]));await until(()=>stream.messages().length>=2);
  await until(()=>ws.probes>connected,2500);await ws.reply('portrait');
  await f.live.request('liveScreen.input',{id:PHONE,events:[{kind:'press',button:'orientation-landscape'}]});
  // A video keeps the picture changing, with or without a turn.
  const early=ws.pending.length;f.advance(1);
  for(let i=0;i<13;i++)ws.binary(envelope(3,[2]));
  await until(()=>rotations().at(-1)===1);
  // A probe asked before the turn proves nothing; the first one asked after it undoes the turn.
  for(let i=0;i<early;i++)await ws.reply('portrait');
  assert.equal(rotations().at(-1),1);
  await until(()=>ws.pending.length,2500);await ws.reply('portrait');
  await until(()=>rotations().at(-1)===0);
});

test('moves of a finger in one batch reach the device as the latest position only',async t=>{
  const f=fixture(t);await f.live.request('liveScreen.open',{id:PHONE});const ws=FakeSocket.all.at(-1);
  const at=(phase,x)=>({kind:'touch',touches:[{id:0,x,y:0.5,phase}]});
  const result=await f.live.request('liveScreen.input',{id:PHONE,events:[at('began',0.1),at('moved',0.2),at('moved',0.3),at('moved',0.4),at('moved',0.5),at('ended',0.5)]});
  assert.deepEqual(result,{execution:'executed',completed:6});
  const touches=ws.sent.filter(m=>/^touch/.test(m.type));
  assert.deepEqual(touches.map(m=>m.type),['touch1-down','touch1-move','touch1-up']);
  assert.equal(touches[1].x,0.5*1178,'the move carries the latest position');
});

test('a run of keys becomes one keyboard operation, up to 40 keys each',async t=>{
  const f=fixture(t);await f.live.request('liveScreen.open',{id:PHONE});
  const keys=Array.from({length:42},()=>({kind:'key',code:'KeyA'}));
  const result=await f.live.request('liveScreen.input',{id:PHONE,events:[{kind:'key',code:'KeyQ',modifiers:['shift']},...keys.slice(0,1),{kind:'press',button:'home'},...keys]});
  assert.deepEqual(result,{execution:'executed',completed:45});
  assert.deepEqual(f.calls.map(c=>[c[0],c[1].keys?.length??c[1].button]),[['type_text',2],['press','home'],['type_text',40],['type_text',2]]);
  assert.deepEqual(f.calls[0][1].keys,['shift+KeyQ','KeyA']);
});

test('Apple TV and Vision Pro forward H.264, take one finger on TV and offer their basic buttons',async t=>{
  const f=fixture(t,{size:'1920x1080'});
  const opened=await f.live.request('liveScreen.open',{id:TV,_locale:'en'});
  assert.equal(FakeSocket.all.at(-1).url,`ws://127.0.0.1:9/simulators/${TV}/stream?format=avcc&version=v2`);
  assert.deepEqual({...opened.screen,buttons:opened.screen.buttons.map(b=>b.id)},{platform:'tvos',width:1920,height:1080,cornerRadius:0,maxTouches:1,keyboard:false,buttons:['home','menu','play-pause']});
  await code(f.live.request('liveScreen.input',{id:TV,events:[{kind:'text',text:'a'}]}),'UNSUPPORTED');
  await f.live.request('liveScreen.input',{id:TV,events:[{kind:'press',button:'menu'},{kind:'press',button:'play-pause'}]});
  assert.deepEqual(f.calls,[['press',{udid:TV,button:'menu'}],['press',{udid:TV,button:'play-pause'}]]);
  assert.equal(FakeSocket.all.at(-1).probes,0,'TV has no interface rotation to probe');
  await code(f.live.request('liveScreen.open',{id:VISION}),'NOT_RUNNING');
  await code(f.live.request('liveScreen.open',{id:PAD}),'NOT_RUNNING');
  await code(f.live.request('liveScreen.open',{id:'00000000-0000-4000-8000-0000000000FF'}),'NOT_FOUND');
});

const touch=(phase,x,y,id=0)=>({kind:'touch',touches:[{id,x,y,phase}]});
const both=(phase,a,b)=>({kind:'touch',touches:[{id:0,x:a[0],y:a[1],phase},{id:1,x:b[0],y:b[1],phase}]});
const strip=calls=>calls.map(([m,p])=>m==='press'?[m,p.button,p.duration]:[m,p.phase,p.mode??null,p.x,p.y]);
test('Apple TV: a finger on the picture is the Siri Remote; a tap clicks and a still hold is a long click',async t=>{
  const f=fixture(t,{size:'1920x1080'});
  await f.live.request('liveScreen.open',{id:TV});
  await f.live.request('liveScreen.input',{id:TV,events:[touch('began',.5,.5),touch('moved',.505,.5),touch('ended',.505,.5)]});
  f.advance(600);
  await f.live.request('liveScreen.input',{id:TV,events:[touch('began',.2,.2)]});f.advance(700);
  await f.live.request('liveScreen.input',{id:TV,events:[touch('ended',.2,.2)]});
  await f.live.request('liveScreen.input',{id:TV,events:[touch('began',.5,.5),touch('moved',.7,.5),touch('moved',.8,.4),touch('ended',.8,.4)]});
  // A swipe left down by a closed screen is lifted.
  await f.live.request('liveScreen.input',{id:TV,events:[touch('began',.5,.5),touch('moved',.5,.8)]});
  await f.live.request('liveScreen.input',{id:TV,events:[{kind:'release'}]});
  const gestures=f.calls.filter(c=>c[0]==='viewer_trackpad').map(c=>c[1].gesture);
  assert.deepEqual(strip(f.calls),[['press','select',undefined],['press','select',.7],
    ['viewer_trackpad','began',null,.5,.5],['viewer_trackpad','changed',null,.8,.4],['viewer_trackpad','ended',null,.8,.4],
    ['viewer_trackpad','began',null,.5,.5],['viewer_trackpad','changed',null,.5,.8],['viewer_trackpad','ended',null,.5,.8]]);
  assert.equal(new Set(gestures).size,2,'one native contact per swipe');
});

test('Vision Pro: one finger pinches where it touches, two turn the head, and Reset View recentres',async t=>{
  const devices=list().map(d=>d.udid===VISION?{...d,state:'Booted'}:d);
  const f=fixture(t,{size:'1920x1080',devices});
  const opened=await f.live.request('liveScreen.open',{id:VISION,_locale:'zh-CN'});
  assert.deepEqual([opened.screen.maxTouches,opened.screen.keyboard],[2,true]);
  assert.deepEqual(opened.screen.buttons,[{id:'home',icon:'home',label:'主屏幕'},{id:'view-reset',icon:'rotate-left',label:'复位视角'}]);
  // Tap, then drag.
  await f.live.request('liveScreen.input',{id:VISION,events:[touch('began',.3,.4),touch('ended',.3,.4)]});
  await f.live.request('liveScreen.input',{id:VISION,events:[touch('began',.3,.4),touch('moved',.5,.4),touch('ended',.5,.4)]});
  // Two fingers: the head turns by how far their centre moved.
  await f.live.request('liveScreen.input',{id:VISION,events:[both('began',[.4,.5],[.6,.5]),both('moved',[.5,.4],[.7,.4]),both('ended',[.5,.4],[.7,.4])]});
  await f.live.request('liveScreen.input',{id:VISION,events:[{kind:'press',button:'view-reset'}]});
  const r=strip(f.calls).map(c=>c.map(v=>typeof v==='number'?Math.round(v*100)/100:v));
  assert.deepEqual(r,[['viewer_spatial','began','interact',.3,.4],['viewer_spatial','ended','interact',.3,.4],
    ['viewer_spatial','began','interact',.3,.4],['viewer_spatial','changed','interact',.5,.4],['viewer_spatial','ended','interact',.5,.4],
    ['viewer_spatial','began','tilt',0,0],['viewer_spatial','changed','tilt',.1,-.1],['viewer_spatial','ended','tilt',.1,-.1],
    ['viewer_spatial','began','reset',0,0],['viewer_spatial','ended','reset',0,0]]);
  assert.ok(f.calls.every(([,p])=>p.aspect===1920/1080));
  // A finger held still pinches before it moves or lifts.
  f.calls.length=0;t.mock.timers.enable({apis:['setTimeout','setInterval']});
  await f.live.request('liveScreen.input',{id:VISION,events:[touch('began',.6,.6)]});
  await pass(t,500);
  assert.deepEqual(strip(f.calls),[['viewer_spatial','began','interact',.6,.6]]);
  await f.live.request('liveScreen.input',{id:VISION,events:[touch('ended',.6,.6)]});
  assert.deepEqual(strip(f.calls).at(-1),['viewer_spatial','ended','interact',.6,.6]);
});

test('a held TV swipe or Vision Pro pinch keeps its native contact alive until the finger lifts',async t=>{
  // The native helpers lift a contact after 750 ms without input; a still finger sends nothing.
  const f=fixture(t,{size:'1920x1080'});
  await f.live.request('liveScreen.open',{id:TV});
  const devices=list().map(d=>d.udid===VISION?{...d,state:'Booted'}:d);
  const v=fixture(t,{size:'1920x1080',devices});
  await v.live.request('liveScreen.open',{id:VISION});
  t.mock.timers.enable({apis:['setTimeout','setInterval']});
  await f.live.request('liveScreen.input',{id:TV,events:[touch('began',.5,.5),touch('moved',.7,.5)]});
  await pass(t,700);
  const held=f.calls.filter(c=>c[0]==='viewer_trackpad');
  assert.ok(held.length>=4,`heartbeat samples while held: ${held.length}`);
  assert.ok(held.slice(1).every(([,p])=>p.phase==='changed'&&p.x===.7&&p.y===.5&&p.gesture===held[0][1].gesture));
  await f.live.request('liveScreen.input',{id:TV,events:[touch('ended',.7,.5)]});
  const count=f.calls.length;await pass(t,400);
  assert.equal(f.calls.length,count,'no samples after the lift');
  assert.equal(f.calls.at(-1)[1].phase,'ended');

  await v.live.request('liveScreen.input',{id:VISION,events:[touch('began',.6,.6)]});
  await pass(t,1300);
  const pinch=v.calls.filter(c=>c[0]==='viewer_spatial');
  assert.equal(pinch[0][1].phase,'began');
  assert.ok(pinch.length>=3&&pinch.slice(1).every(([,p])=>p.phase==='changed'&&p.mode==='interact'&&p.x===.6),`held pinch samples: ${pinch.length}`);
  await v.live.request('liveScreen.input',{id:VISION,events:[touch('ended',.6,.6)]});
  assert.equal(v.calls.at(-1)[1].phase,'ended');
});

test('closing while a contact begins lifts it only after the start, and sends nothing more',async t=>{
  let release;const gate=new Promise(r=>{release=r;});
  const f=fixture(t,{size:'1920x1080',request:async(method,params)=>{if(method==='viewer_trackpad'&&params.phase==='began')await gate;return {execution:'executed'};}});
  await f.live.request('liveScreen.open',{id:TV});
  const input=f.live.request('liveScreen.input',{id:TV,events:[touch('began',.5,.5),touch('moved',.8,.5),touch('moved',.9,.5)]}).catch(()=>{});
  await until(()=>f.calls.length===1);
  await f.live.request('liveScreen.close',{id:TV});
  assert.equal(f.calls.length,1,'the lift waits for the start in flight');
  release();await input;await new Promise(r=>setTimeout(r,400));
  const sent=f.calls.map(([,p])=>[p.phase,p.gesture]);
  assert.deepEqual(sent.map(x=>x[0]),['began','ended']);
  assert.equal(sent[1][1],sent[0][1]);
});

test('a new touch after a failed contact starts a new gesture',async t=>{
  let fail=true;
  const f=fixture(t,{size:'1920x1080',request:async(method,params)=>{if(fail&&params.phase==='changed'){fail=false;throw Object.assign(Error('expired'),{code:'INPUT_EXPIRED'});}return {execution:'executed'};}});
  await f.live.request('liveScreen.open',{id:TV});
  await code(f.live.request('liveScreen.input',{id:TV,events:[touch('began',.5,.5),touch('moved',.8,.5)]}),'INPUT_EXPIRED');
  await f.live.request('liveScreen.input',{id:TV,events:[touch('began',.4,.4),touch('ended',.4,.4)]});
  assert.deepEqual(strip(f.calls).at(-1),['press','select',undefined]);
});

test('Apple devices are unsupported where Baguette cannot run',async t=>{
  const live=L.createLiveScreen({devices:async()=>({devices:list()}),controls:()=>({assertEnabled:async()=>{},touch(){}}),appleHost:false,WebSocket:FakeSocket});t.after(()=>live.stop());
  await code(live.request('liveScreen.open',{id:PHONE}),'UNSUPPORTED');
});

test('Android streams the shared encoder output in the same framing with screen JSON on every size change',async t=>{
  const f=fixture(t);
  const opened=await f.live.request('liveScreen.open',{id:DROID,_locale:'en'});
  assert.deepEqual({...opened.screen,buttons:opened.screen.buttons.map(b=>b.id)},{platform:'android',width:1080,height:2400,cornerRadius:0,maxTouches:10,keyboard:true,
    buttons:['back','home','recents','power','volume-up','volume-down','rotate-left','rotate-right','orientation-portrait','orientation-landscape']});
  const stream=await fetchStream(opened.url);t.after(()=>stream.close());
  await until(()=>f.sink());assert.equal(stream.status,200);assert.equal(stream.headers['content-type'],'application/x-cindy-live-screen');
  const sink=f.sink();
  sink.frame({display:0,device:0,width:1080,height:2400},avcc('1080x2400'));sink.frame({display:0,device:0,width:1080,height:2400},envelope(2,[7]));
  sink.frame({display:1,device:1,width:2400,height:1080},avcc('2400x1080'));sink.frame({display:1,device:1,width:2400,height:1080},envelope(2,[8]));
  sink.frame({display:1,device:1,width:2400,height:1080},envelope(3,[9]));
  await until(()=>stream.messages().length>=7);
  const m=stream.messages();
  assert.deepEqual(m.map(x=>x[0]),[0x10,1,2,0x10,1,2,3]);
  assert.deepEqual([screenOf(m[0]),screenOf(m[3])],[{type:'screen',width:1080,height:2400,rotation:0},{type:'screen',width:2400,height:1080,rotation:0}],'the emulator turns its own picture');
  // Fallback PNG becomes a whole-image 0x06 message.
  const png=Buffer.alloc(24);png.writeUInt32BE(0x89504e47,0);png.write('IHDR',12,'latin1');png.writeUInt32BE(720,16);png.writeUInt32BE(1600,20);
  sink.frame({display:0,device:0,png:true},png);await until(()=>stream.messages().length>=9);
  assert.deepEqual(stream.messages().slice(7).map(x=>x[0]),[0x10,0x06]);assert.deepEqual(stream.messages()[8].subarray(1),png);
  // control: rate and keyframe reach the encoder pump.
  const control=f.control();let fps=null,keys=0;control.fps=n=>{fps=n;};control.keyframe=()=>{keys++;};
  await f.live.request('liveScreen.control',{id:DROID,fps:15,keyframe:true});assert.equal(fps,15);assert.equal(keys,1);
  f.end();await until(()=>stream.ended());
});

test('Android touches follow the device pose into native panel coordinates, up to ten fingers',async t=>{
  const f=fixture(t);const opened=await f.live.request('liveScreen.open',{id:DROID});
  const stream=await fetchStream(opened.url);t.after(()=>stream.close());await until(()=>f.sink());
  await f.live.request('liveScreen.input',{id:DROID,events:[{kind:'touch',touches:[{id:0,x:0.25,y:0.5,phase:'began'},{id:9,x:1,y:1,phase:'began'}]},{kind:'touch',touches:[{id:0,x:0.25,y:0.5,phase:'ended'},{id:9,x:1,y:1,phase:'cancelled'}]}]});
  assert.deepEqual(f.sendTouch[0],[{identifier:0,pressure:1024,x:270,y:1200},{identifier:9,pressure:1024,x:1079,y:2399}]);
  assert.deepEqual(f.sendTouch[1].map(t=>t.pressure),[0,0]);
  // Landscape (device rotation 1): a 2400×1080 picture.
  f.sink().frame({display:1,device:1,width:2400,height:1080},avcc('2400x1080'));
  await f.live.request('liveScreen.input',{id:DROID,events:[{kind:'touch',touches:[{id:1,x:0.25,y:0.5,phase:'began'}]}]});
  const {toNative}=require('../../cindy-simulator/node/android/geometry.cjs');
  assert.deepEqual(f.sendTouch[2],[{identifier:1,pressure:1024,...toNative({width:1080,height:2400},1,600,540)}]);
  assert.deepEqual(f.sendTouch[2][0],{identifier:1,pressure:1024,x:539,y:600});
  f.calls.length=0;
  await f.live.request('liveScreen.input',{id:DROID,events:[{kind:'press',button:'recents'},{kind:'press',button:'back'},{kind:'press',button:'rotate-right'},
    {kind:'text',text:'héllo'},{kind:'key',code:'KeyA',modifiers:['command']},{kind:'key',code:'Enter'},{kind:'release'}]});
  assert.deepEqual(f.calls.filter(c=>c[0]!=='exclusive'),[['android.press','app-switcher'],['android.press','back'],['set_state',{udid:DROID,orientation:'portrait'}],
    ['android.type',{text:'héllo',method:'paste',observe:'none'}],['android.type',{keys:'cmd+a',method:'paste',observe:'none'}],['android.type',{keys:'Enter',method:'paste',observe:'none'}],['android.release']]);
  assert.ok(f.calls.filter(c=>c[0]==='exclusive').every(c=>c[1]==='device:'+DROID),'each step holds the device lock');
  assert.equal(L.androidKey('Digit7',['shift']),'shift+7');assert.equal(L.androidKey('Space',[]),'space');assert.equal(L.androidKey('Slash',[]),'/');
  assert.throws(()=>L.androidKey('IntlRo',[]));
});

test('the run switch: DISABLED for open, input and control, and open streams close when turned off',async t=>{
  const f=fixture(t,{enabled:false});
  await code(f.live.request('liveScreen.open',{id:PHONE,_locale:'zh-CN'}),'DISABLED');
  f.state.set(true);
  const opened=await f.live.request('liveScreen.open',{id:PHONE});const stream=await fetchStream(opened.url);t.after(()=>stream.close());
  f.state.set(false);
  await code(f.live.request('liveScreen.input',{id:PHONE,events:[{kind:'release'}]}),'DISABLED');
  await code(f.live.request('liveScreen.control',{id:PHONE}),'DISABLED');
  assert.equal(FakeSocket.all.at(-1).sent.filter(m=>/^touch/.test(m.type)).length,0);
  f.live.sweep();await until(()=>stream.ended());assert.equal(f.live.viewing(),false);
  assert.ok((await f.live.request('liveScreen.list',{})).screens.length,'listing still works while paused');
});

test('control is the keepalive: activity, set_fps and keyframes; a silent viewer is dropped after a minute',async t=>{
  const f=fixture(t);const opened=await f.live.request('liveScreen.open',{id:PHONE});const ws=FakeSocket.all.at(-1);
  const stream=await fetchStream(opened.url);t.after(()=>stream.close());
  const before=f.touches.length;
  assert.deepEqual(await f.live.request('liveScreen.control',{id:PHONE,fps:2,keyframe:true}),{});
  assert.equal(f.touches.length,before+1);
  assert.deepEqual(ws.sent.slice(-2),[{type:'set_fps',fps:2},{type:'force_idr'}]);
  f.advance(59000);f.live.sweep();await new Promise(r=>setTimeout(r,20));assert.equal(stream.ended(),false);
  f.advance(2000);f.live.sweep();
  await until(()=>stream.ended());
});

test('a slow reader drops deltas, then resumes from a keyframe requested once the backlog drains; oversized messages are never sent',async t=>{
  const f=fixture(t);const opened=await f.live.request('liveScreen.open',{id:PHONE});const ws=FakeSocket.all.at(-1);
  const types=[];let paused=null,buffer=Buffer.alloc(0);
  const request=http.get(opened.url,res=>{paused=res;res.pause();res.on('data',c=>{buffer=Buffer.concat([buffer,c]);while(buffer.length>=5){const n=buffer.readUInt32BE(0);if(buffer.length<4+n)break;types.push(buffer[4]);buffer=buffer.subarray(4+n);}});});
  t.after(()=>request.destroy());
  await until(()=>paused);
  const keyframes=()=>ws.sent.filter(m=>m.type==='force_idr').length,start=keyframes();
  ws.binary(envelope(2,[1]));
  for(let i=0;i<24;i++)ws.binary(envelope(3,Buffer.alloc(1024*1024)));
  ws.binary(envelope(3,[2]));// After the backlog: not decodable any more.
  assert.equal(keyframes(),start,'no keyframe is requested while the backlog lasts');
  paused.resume();
  await until(()=>keyframes()>start,5000);
  ws.binary(envelope(3,[3]));ws.binary(envelope(2,[4]));ws.binary(envelope(3,[5]));
  await until(()=>types.length&&types.at(-1)===3&&types.filter(x=>x===2).length===2,5000);
  const sent=types.filter(x=>x===3).length;
  assert.ok(sent<24,`deltas were dropped (${sent} sent)`);
  assert.deepEqual(types.slice(-2),[2,3],'the stream resumes at the requested keyframe');
  const before=keyframes(),count=types.length;
  ws.binary(envelope(3,Buffer.alloc(8*1024*1024)));
  assert.equal(keyframes(),before+1,'an oversized frame asks for a new keyframe at once');
  ws.binary(envelope(3,[6]));ws.binary(envelope(2,[7]));
  await until(()=>types.length===count+1);assert.equal(types.at(-1),2);
});

test('devices that could not be read are unknown, not gone: an open screen stays and opening says why it failed',async t=>{
  let errors;const f=fixture(t,{errors:()=>errors});
  const opened=await f.live.request('liveScreen.open',{id:PHONE}),stream=await fetchStream(opened.url);t.after(()=>stream.close());
  await until(()=>f.live.viewing());
  errors=[{platform:'ios',code:'COMMAND_FAILED',message:'simctl timed out'}];
  f.advance(5000);f.live.sweep();await new Promise(r=>setTimeout(r,20));
  assert.equal(f.live.viewing(),true);
  await code(f.live.request('liveScreen.open',{id:PAD}),'COMMAND_FAILED');
  // Another platform's error says nothing about this device.
  errors=[{platform:'android',code:'FAILED',message:'adb'}];
  f.advance(5000);f.live.sweep();await until(()=>!f.live.viewing());
});
