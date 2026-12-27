'use strict';
// Live Screen v1: Cindy itself shows one of this plugin's running devices on a
// phone. Cindy's main process calls the liveScreen.* worker methods directly;
// they are not Agent tools (main.js never forwards them). Frames go to Cindy
// from a loopback URL with a one-time capability, as repeated
// [u32 BE length][type][payload]: 0x01 avcC, 0x02 keyframe, 0x03 delta
// (Baguette's envelope as is), 0x04 JPEG, 0x06 PNG, 0x10 screen JSON
// {type:'screen', width, height, rotation} before the first frame and on change.
// An open stream counts as a viewer; every call honours the run switch.
const http=require('node:http');
const {randomBytes,randomUUID}=require('node:crypto');
const {deviceId}=require('./device-id.cjs');
const M=require('./control-model.js');
const {chord,androidKey}=require('./keys.cjs');
const {toNative}=require('./android/geometry.cjs');

const SCREEN=0x10,PNG=0x06,MAX_MESSAGE=8*1024*1024,MAX_BUFFERED=4*1024*1024;
const FETCH_MS=30000,IDLE_MS=60000,READY_MS=8000,PROBE_MS=5000,MAX_PROBE=1024*1024;
// A probe takes about 1.5 s and one taken mid-turn reads the old orientation,
// while a still screen sends no more frames: probe once the frames pause.
const QUIET_MS=200;
// After the viewer asks for a pose, a run of picture changes within this window
// means the interface is turning: show the pose at once and let a probe
// confirm it. A turn animates about 50 changes; a Home Screen that refuses
// the pose still sends a handful, and a keyframe is not a change.
const TURN_MS=1500,TURN_FRAMES=12,CONFIRM_MS=1000;
// Closing the screen while a touch runs: try to lift the finger for this long.
const RELEASE_TRIES=30,RELEASE_WAIT_MS=100;
// Apple TV and Vision Pro fingers: a finger that moves less than SLOP (of the
// picture's width) is a tap; one held still HOLD_MS is a long press (TV) or a
// held pinch (Vision Pro).
const SLOP=.03,HOLD_MS=450;
// A held contact repeats its last sample this often (the native helpers lift
// after 750 ms without input), like the desktop viewer's heartbeat.
const BEAT_MS=250;
// A device shut down while shown keeps its stream open and simply stops
// sending, like a still screen: once the picture is still this long, check
// (at most this often) that it still runs.
const ALIVE_MS=4000,CHECK_MS=15000;
// Cindy waits 5 s for a list and 15 s for a screen to open. A list answers within LIST_WAIT_MS once
// something is known; its read may run longer (nobody waits for it) instead of starting over each time.
const LIST_WAIT_MS=3000,LIST_READ_MS=20000,CURRENT_READ_MS=10000;
const ID=/^[A-Za-z0-9._:-]{1,128}$/,PATH=/^\/live-screen\/([0-9a-f]{64})$/;
const ORIENTATIONS=['portrait','landscape-left','portrait-upside-down','landscape-right'];
const PHASES=['began','moved','stationary','ended','cancelled'],ENDED=new Set(['ended','cancelled']);
const MODIFIERS=['shift','control','option','command'];
const HEAD={'Content-Type':'application/x-cindy-live-screen','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
const CAPS={ios:{touches:2,keyboard:true},ipados:{touches:2,keyboard:true},android:{touches:10,keyboard:true},tvos:{touches:1,keyboard:false},visionos:{touches:2,keyboard:true}};
// Apple TV and Vision Pro take the picture's fingers as gestures (see remoteStep);
// buttons add only what a finger cannot do.
// [button id, Cindy icon]. Ids are this plugin's existing press buttons where one exists.
// orientation-* set an absolute pose, so a phone can make the device follow its own.
const TURN=[['orientation-portrait','rotate-right'],['orientation-landscape','rotate-left']];
const ORIENTATION_BUTTONS={'orientation-portrait':'portrait','orientation-landscape':'landscape-left'};
const HANDHELD=[['home','home'],['app-switcher','recents'],['lock','lock'],['volume-up','volume-up'],['volume-down','volume-down'],['rotate-left','rotate-left'],['rotate-right','rotate-right'],['shake','shake'],...TURN];
// A foldable (iPhone Duo) also takes the hinge poses the desktop viewer offers;
// listed only for a device whose stream reports a hinge. The icon is one every
// Cindy accepts; Cindy versions that know these ids draw them as their own row.
const POSTURE=[['posture-closed','menu'],['posture-open','menu'],['posture-flat','menu']];
const POSTURES={'posture-closed':'closed','posture-open':'open','posture-flat':'flat'};
const BUTTONS={ios:HANDHELD,ipados:HANDHELD,
  android:[['back','back'],['home','home'],['recents','recents'],['power','power'],['volume-up','volume-up'],['volume-down','volume-down'],['rotate-left','rotate-left'],['rotate-right','rotate-right'],...TURN],
  tvos:[['home','home'],['menu','menu'],['play-pause','play-pause']],visionos:[['home','home'],['view-reset','rotate-left']]};
const LABELS={
  en:{home:'Home','app-switcher':'App Switcher',back:'Back',recents:'Recents',lock:'Lock',power:'Power','volume-up':'Volume Up','volume-down':'Volume Down','rotate-left':'Rotate Left','rotate-right':'Rotate Right','orientation-portrait':'Portrait','orientation-landscape':'Landscape','posture-closed':'Closed','posture-open':'Half Open','posture-flat':'Flat',shake:'Shake',menu:'Menu','play-pause':'Play/Pause','view-reset':'Reset View'},
  'zh-CN':{home:'主屏幕','app-switcher':'App 切换器',back:'返回',recents:'最近任务',lock:'锁定',power:'电源','volume-up':'调高音量','volume-down':'调低音量','rotate-left':'向左旋转','rotate-right':'向右旋转','orientation-portrait':'竖屏','orientation-landscape':'横屏','posture-closed':'合上','posture-open':'半展开','posture-flat':'展开',shake:'摇一摇',menu:'菜单','play-pause':'播放/暂停','view-reset':'复位视角'},
};
const MESSAGES={
  en:{NOT_FOUND:'This device is not in the simulator plugin. Refresh the device list.',NOT_OPEN:'This screen is not open. Open it again.',NOT_RUNNING:'The device is not running. Start it first.',
    STREAM:'The device screen did not start. Check that the device finished starting, then open it again.',DISABLED:'Simulators are turned off in the plugin settings.',
    UNSUPPORTED:'This device or input is not available on the phone yet.',INVALID_ARGUMENT:'Invalid live screen request.',UNKNOWN_METHOD:'Unknown live screen method.'},
  'zh-CN':{NOT_FOUND:'模拟器插件里没有这台设备，请刷新设备列表。',NOT_OPEN:'这个画面没有打开，请重新打开。',NOT_RUNNING:'设备没有运行，请先启动。',
    STREAM:'设备画面没有启动。确认设备已启动完成后重新打开。',DISABLED:'模拟器运行已在插件设置中关闭。',
    UNSUPPORTED:'手机上暂不支持这台设备或这种操作。',INVALID_ARGUMENT:'实时画面请求无效。',UNKNOWN_METHOD:'未知的实时画面方法。'},
};
const failure=(code,message,execution='not_executed')=>Object.assign(Error(message),{code,execution});
const fail=(code,locale,key=code,detail)=>failure(code,MESSAGES[locale][key]+(detail?` (${detail})`:''));
const plain=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
// Host-injected fields start with "_"; anything else must be known.
const only=(v,keys)=>Object.keys(v).every(k=>k.startsWith('_')||keys.includes(k));
const unit=v=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=1;

function message(type,payload){const out=Buffer.alloc(5+payload.length);out.writeUInt32BE(payload.length+1);out[4]=type;payload.copy(out,5);return out;}
// Picture size from an avcC record (ISO 14496-15) and its first SPS (H.264 7.3.2.1.1).
function avccSize(record){
  if(record.length<8||record[0]!==1||!(record[5]&31))return null;
  const length=record.readUInt16BE(6),nal=record.subarray(8,8+length),rbsp=[];
  if(nal.length<length)return null;
  for(let i=1,zeros=0;i<nal.length;i++){const b=nal[i];if(zeros>=2&&b===3){zeros=0;continue;}zeros=b?0:zeros+1;rbsp.push(b);}
  let bit=0;
  const u=n=>{let v=0;for(let k=0;k<n;k++,bit++){const byte=rbsp[bit>>3];if(byte===undefined)throw Error('short SPS');v=v*2+((byte>>(7-(bit&7)))&1);}return v;};
  const ue=()=>{let z=0;while(!u(1))if(++z>31)throw Error('bad SPS');return 2**z-1+u(z);};
  const se=()=>{const k=ue();return k%2?(k+1)/2:-k/2;};
  try{
    const profile=u(8);u(16);ue();
    let chroma=1,separate=0;
    if([100,110,122,244,44,83,86,118,128,138,139,134,135].includes(profile)){
      chroma=ue();if(chroma===3)separate=u(1);ue();ue();u(1);
      if(u(1))for(let i=0;i<(chroma===3?12:8);i++)if(u(1))for(let j=0,last=8,next=8;j<(i<6?16:64);j++){if(next)next=(last+se()+256)%256;last=next||last;}
    }
    ue();const poc=ue();
    if(poc===0)ue();else if(poc===1){u(1);se();se();for(let i=ue();i>0;i--)se();}
    ue();u(1);
    const mbWidth=ue()+1,mbHeight=ue()+1,frames=u(1);if(!frames)u(1);u(1);
    const crop=u(1)?[ue(),ue(),ue(),ue()]:[0,0,0,0],type=separate?0:chroma;
    const cropX=type===1||type===2?2:1,cropY=(type===1?2:1)*(2-frames);
    return {width:mbWidth*16-cropX*(crop[0]+crop[1]),height:(2-frames)*mbHeight*16-cropY*(crop[2]+crop[3])};
  }catch{return null;}
}
function pngSize(b){return b.length>=24&&b.readUInt32BE(0)===0x89504e47&&b.toString('latin1',12,16)==='IHDR'?{width:b.readUInt32BE(16),height:b.readUInt32BE(20)}:null;}
function jpegSize(b){
  for(let i=2;i+9<b.length;){
    if(b[i]!==0xff){return null;}
    const marker=b[i+1];if(marker===0xff){i++;continue;}
    if(marker>=0xc0&&marker<=0xcf&&![0xc4,0xc8,0xcc].includes(marker))return {width:b.readUInt16BE(i+7),height:b.readUInt16BE(i+5)};
    i+=2+b.readUInt16BE(i+2);
  }
  return null;
}
// Upright (what the phone shows) to the native portrait picture: the inverse
// of `rotation` clockwise quarter turns (sim-native.js visualToPortraitNorm).
function toPortrait(x,y,rotation){return rotation===1?{x:y,y:1-x}:rotation===2?{x:1-x,y:1-y}:rotation===3?{x:1-y,y:x}:{x,y};}
// Baguette's edge hint for a turned screen (sim-native.js visualToPortraitEdge).
function portraitEdge(edge,rotation){return edge==='bottom'&&rotation?(rotation===3?'top':'right'):edge;}
function kindOf(device){const p=M.platform(device);return p==='android'?'android':p==='tvOS'?'tvos':p==='visionOS'?'visionos':M.family(device)==='ipad'?'ipados':'ios';}
const stateOf=device=>({Booted:'running',Booting:'starting'})[device.state]||'off';
function validEvents(events,locale){
  if(!Array.isArray(events)||events.length>64)throw fail('INVALID_ARGUMENT',locale,undefined,'events: an array of at most 64');
  return events.map((e,i)=>{
    const bad=what=>fail('INVALID_ARGUMENT',locale,undefined,`events[${i}]: ${what}`);
    if(!plain(e))throw bad('not an object');
    if(e.kind==='touch'){
      if(!only(e,['kind','touches','edge'])||!Array.isArray(e.touches)||!e.touches.length||e.touches.length>10)throw bad('touch needs 1–10 touches');
      const ids=new Set();
      for(const t of e.touches){if(!plain(t)||!only(t,['id','x','y','phase'])||!Number.isInteger(t.id)||t.id<0||t.id>9||ids.has(t.id)||!unit(t.x)||!unit(t.y)||!PHASES.includes(t.phase))throw bad('invalid touch');ids.add(t.id);}
      if(e.edge!==undefined&&(!['bottom','top','left','right'].includes(e.edge)||!e.touches.some(t=>t.phase==='began')))throw bad('edge is bottom, top, left or right, only as a touch begins');
      return {kind:'touch',touches:e.touches.map(({id,x,y,phase})=>({id,x,y,phase})),...(e.edge?{edge:e.edge}:{})};
    }
    if(e.kind==='press'){if(!only(e,['kind','button'])||typeof e.button!=='string'||!/^[a-z0-9-]{1,32}$/.test(e.button))throw bad('invalid button');return {kind:'press',button:e.button};}
    if(e.kind==='text'){if(!only(e,['kind','text'])||typeof e.text!=='string'||!e.text.length||e.text.length>4096||e.text.includes('\0'))throw bad('text must be 1–4096 characters');return {kind:'text',text:e.text};}
    if(e.kind==='key'){
      const m=e.modifiers??[];
      if(!only(e,['kind','code','modifiers'])||typeof e.code!=='string'||!/^[A-Za-z0-9]{1,32}$/.test(e.code)||!Array.isArray(m)||m.length>4||new Set(m).size!==m.length||m.some(x=>!MODIFIERS.includes(x)))throw bad('invalid key');
      return {kind:'key',code:e.code,modifiers:[...m]};
    }
    if(e.kind==='release'){if(!only(e,['kind']))throw bad('release takes no fields');return {kind:'release'};}
    throw bad('unknown kind');
  });
}
// Baguette carries one or two fingers (touch1-* / touch2-*). The first two
// contacts are sent; a second finger landing lifts the first and starts a
// two-finger touch, as Baguette's own touch source does. Contacts left over
// after a touch ends are ignored until they lift.
function appleTouches(st,event,size,rotation){
  const out=[],live=event.touches.filter(t=>!ENDED.has(t.phase)),by=new Map(event.touches.map(t=>[t.id,t]));
  const at=id=>{const t=by.get(id);if(t){const p=toPortrait(t.x,t.y,rotation);st.last.set(id,{x:p.x*size.width,y:p.y*size.height});}return st.last.get(id);};
  const one=phase=>{const p=at(st.ids[0]);out.push({type:`touch1-${phase}`,x:p.x,y:p.y,...size,...(st.edge?{edge:st.edge}:{})});};
  const two=phase=>{const a=at(st.ids[0]),b=at(st.ids[1]);out.push({type:`touch2-${phase}`,x1:a.x,y1:a.y,x2:b.x,y2:b.y,...size});};
  const gone=id=>!by.has(id)||ENDED.has(by.get(id).phase);
  let restart=false;
  if(st.mode==='one'){
    if(gone(st.ids[0])){one('up');st.mode=null;}
    else if(live.length>1){one('up');st.mode=null;restart=true;}
    else if(by.get(st.ids[0]).phase==='moved')one('move');
  }else if(st.mode==='two'){
    if(st.ids.some(gone)){two('up');st.mode=null;}
    else if(st.ids.some(id=>by.get(id).phase==='moved'))two('move');
  }
  if(st.mode===null){
    st.edge=null;
    const fresh=restart?live:live.filter(t=>t.phase==='began');
    if(live.length>fresh.length)st.mode='drain';
    else if(fresh.length===1){st.mode='one';st.ids=[fresh[0].id];st.edge=event.edge?portraitEdge(event.edge,rotation):null;one('down');}
    else if(fresh.length>1){st.mode='two';st.ids=[fresh[0].id,fresh[1].id];two('down');}
  }else if(st.mode==='drain'&&!live.length)st.mode=null;
  return out;
}
function appleRelease(st,size){
  const out=[];
  if(st.mode==='one'){const p=st.last.get(st.ids[0]);out.push({type:'touch1-up',x:p.x,y:p.y,...size,...(st.edge?{edge:st.edge}:{})});}
  if(st.mode==='two'){const a=st.last.get(st.ids[0]),b=st.last.get(st.ids[1]);out.push({type:'touch2-up',x1:a.x,y1:a.y,x2:b.x,y2:b.y,...size});}
  st.mode=null;st.edge=null;return out;
}

// The interface orientation, from Baguette's accessibility hit test. Over
// HTTP: Baguette handles a stream's messages one at a time, so a probe on the
// stream would hold every touch behind it for the 1–2 s it takes.
function describeOrientation(base,udid){
  return new Promise((resolve,reject)=>{
    const request=http.get(`${base}/simulators/${encodeURIComponent(udid)}/describe-ui.json?x=1&y=1`,{timeout:PROBE_MS,headers:{origin:base}},res=>{
      const chunks=[];let size=0;
      res.on('data',chunk=>{size+=chunk.length;if(size>MAX_PROBE)request.destroy(Error('Probe answer too large'));else chunks.push(chunk);});
      res.on('end',()=>{try{resolve(res.statusCode===200?JSON.parse(Buffer.concat(chunks).toString('utf8')):null);}catch{resolve(null);}});
      res.on('error',reject);
    });
    request.once('timeout',()=>request.destroy(Error('Probe timed out')));
    request.once('error',reject);
  });
}
// Whether the device folds and its lit panel, from Baguette's hinge route:
// answers at once, while the probe takes over a second on iPhone Duo.
function readHinge(base,udid){
  return new Promise((resolve,reject)=>{
    const request=http.get(`${base}/simulators/${encodeURIComponent(udid)}/hinge`,{timeout:PROBE_MS,headers:{origin:base}},res=>{
      const chunks=[];let size=0;
      res.on('data',chunk=>{size+=chunk.length;if(size>MAX_PROBE)request.destroy(Error('Hinge answer too large'));else chunks.push(chunk);});
      res.on('end',()=>{try{resolve(res.statusCode===200?JSON.parse(Buffer.concat(chunks).toString('utf8')):null);}catch{resolve(null);}});
      res.on('error',reject);
    });
    request.once('timeout',()=>request.destroy(Error('Hinge read timed out')));
    request.once('error',reject);
  });
}
function createLiveScreen({devices,tasks,controls,appleBase,android,appleHost=process.platform==='darwin'&&process.arch==='arm64',describeUi=describeOrientation,hinge=readHinge,
  serve=(...a)=>require('./android/stream.cjs').serve(...a),rpc=(...a)=>require('./android/grpc.cjs').rpc(...a),WebSocket=globalThis.WebSocket,now=Date.now}){
  const sessions=new Map(),tokens=new Map(),releasing=new Map();let server=null,listening=null;
  const timer=setInterval(()=>sweep(),1000);timer.unref?.();
  function listen(){
    listening||=new Promise((resolve,reject)=>{
      const s=http.createServer((req,res)=>{
        const match=PATH.exec(req.url||''),session=req.method==='GET'&&req.headers.host===`127.0.0.1:${s.address().port}`&&match?tokens.get(match[1]):null;
        if(!session){res.writeHead(404,{'Cache-Control':'no-store'});return res.end();}
        // One GET per capability; it also ends with the stream or close().
        tokens.delete(match[1]);attach(session,res);
      });
      s.headersTimeout=10000;s.requestTimeout=0;
      s.once('error',reject);s.listen(0,'127.0.0.1',()=>{server=s;resolve(`http://127.0.0.1:${s.address().port}`);});
    }).catch(error=>{listening=null;throw error;});
    return listening;
  }
  const enabled=async locale=>{
    try{await controls().assertEnabled();}
    catch(error){if(['RUNTIME_DISABLED','SETTINGS_UNREADABLE'].includes(error.code))throw fail('DISABLED',locale);throw error;}
  };
  const checkId=(id,locale)=>{if(typeof id!=='string'||!ID.test(id))throw fail('INVALID_ARGUMENT',locale,undefined,'id');return deviceId(id);};
  function opened(p,locale){const s=sessions.get(checkId(p.id,locale));if(!s)throw fail('NOT_FOUND',locale,'NOT_OPEN');return s;}
  const send=(s,value)=>{if(s.ws?.readyState!==1)return false;s.ws.send(JSON.stringify(value));return true;};
  function probe(s){
    if((s.kind!=='ios'&&s.kind!=='ipados')||s.probing||s.closed||s.ws?.readyState!==1)return;
    s.probing=true;const at=s.probeAt=now();
    describeUi(s.base,s.udid).then(env=>answered(s,at,env),()=>answered(s,at,null));
  }
  const keyframe=s=>s.kind==='android'?s.control.keyframe?.():send(s,{type:'force_idr'});
  function write(s,data){const head=Buffer.alloc(4);head.writeUInt32BE(data.length);s.res.write(head);s.res.write(data);}
  function screen(s){
    const value=JSON.stringify({type:'screen',width:s.size.width,height:s.size.height,rotation:s.rotation});
    if(value!==s.sent){s.sent=value;s.res.write(message(SCREEN,Buffer.from(value)));}
  }
  // `data` is a Baguette envelope (type byte first).
  function forward(s,type,data){
    if(![1,2,3,4].includes(type)||!s.size)return;
    const backlog=s.res.writableLength>MAX_BUFFERED;
    if(data.length>MAX_MESSAGE||(type!==1&&backlog)){
      // A dropped picture breaks the delta chain: restart from a keyframe.
      if(type===1)return;
      s.awaitingKey=true;
      if(!backlog)keyframe(s);else if(!s.draining){s.draining=true;s.res.once('drain',()=>{s.draining=false;keyframe(s);});}
      return;
    }
    if(type===3&&s.awaitingKey)return;
    if(type===2)s.awaitingKey=false;
    screen(s);write(s,data);
  }
  function binary(s,data){
    const type=data[0];s.framed=true;s.lastFrameAt=now();settle(s);
    // The interface moved right after a requested turn: it is following it.
    const turn=s.pendingTurn;
    if(turn&&now()>turn.until)s.pendingTurn=null;
    else if(turn&&type===3&&++turn.frames>=TURN_FRAMES){
      s.pendingTurn=null;
      if(turn.rotation!==s.rotation){s.rotation=turn.rotation;s.turnedAt=now();if(s.res&&s.size)screen(s);confirmTurn(s);}
    }
    if(type===1){s.avcc=data;s.size=avccSize(data.subarray(1))||s.size;}
    else if(type===4&&!s.size)s.size=jpegSize(data.subarray(1));
    if(s.res)forward(s,type,data);
  }
  // Frames alone cannot prove the interface turned (a locked App playing video
  // sends them too, and the picture keeps its portrait size), so a turn shown
  // early is checked against the device soon after and undone if it did not turn.
  function confirmTurn(s){
    clearTimeout(s.confirm);
    s.confirm=setTimeout(()=>{if(s.closed||!s.res)return;if(s.probing)s.reprobe=true;else{s.framed=false;probe(s);}},CONFIRM_MS);
    s.confirm.unref?.();
  }
  // Probe when the picture has paused; a change during a probe asks for another.
  function settle(s){
    if(s.kind!=='ios'&&s.kind!=='ipados')return;
    clearTimeout(s.quiet);
    s.quiet=setTimeout(()=>{if(s.closed||!s.res)return;if(s.probing)s.reprobe=true;else{s.framed=false;probe(s);}},QUIET_MS);
    s.quiet.unref?.();
  }
  function answered(s,at,env){
    // Closed, or given up on (the sweep) and asked again since.
    if(s.closed||!s.probing||s.probeAt!==at)return;
    s.probing=false;
    // Asked before a turn was shown, it describes the old pose: ignore it.
    const stale=s.turnedAt>s.probeAt;
    if(s.reprobe||stale){s.reprobe=false;s.framed=false;probe(s);}
    if(stale)return;
    const rotation=ORIENTATIONS.indexOf(env?.ok&&env.tree?.screen?.orientation);
    if(rotation<0)return;
    s.oriented=true;s.panel=env.tree.screen.target?.litPanel||'primary';
    // Someone else turned the device (or the App did): step from what shows.
    if(rotation!==s.rotation)s.requested=undefined;
    s.rotation=rotation;if(s.res&&s.size)screen(s);
  }
  async function connect(s,device,locale){
    s.base=await appleBase();
    // Replaced or closed while waiting: open no stream nobody would close.
    if(s.closed)throw fail('NOT_RUNNING',locale,'STREAM');
    const ws=new WebSocket(`${s.base.replace(/^http:/,'ws:')}/simulators/${encodeURIComponent(device.udid)}/stream?format=avcc&version=v2${s.kind==='ios'||s.kind==='ipados'?'&display=phone':''}`);
    ws.binaryType='arraybuffer';s.ws=ws;
    let settle;const ready=new Promise((resolve,reject)=>{settle={resolve,reject};});
    const timeout=setTimeout(()=>settle.reject(fail('NOT_RUNNING',locale,'STREAM')),READY_MS);
    ws.onopen=()=>{send(s,{type:'set_fps',fps:s.fps||60});send(s,{type:'force_idr'});probe(s);};
    ws.onmessage=e=>{
      if(typeof e.data!=='string'){binary(s,Buffer.from(e.data));if(s.size)settle.resolve();return;}
      // Only a foldable's stream reports its hinge (before the first frame).
      try{if(JSON.parse(e.data)?.type==='hinge')s.foldable=true;}catch{}
    };
    ws.onerror=ws.onclose=()=>{settle.reject(fail('NOT_RUNNING',locale,'STREAM'));end(s);};
    try{await ready;}finally{clearTimeout(timeout);}
    // The first orientation, so the first 0x10 is usually already right.
    // The hinge route also tells a foldable whose stream reports the hinge only after the first frame.
    const panel=(s.kind==='ios'||s.foldable)&&hinge(s.base,s.udid).then(h=>{
      if(h?.foldable)s.foldable=true;
      if(s.foldable&&!s.panel&&(h?.litPanel==='primary'||h?.litPanel==='secondary'))s.panel=h.litPanel;
    },()=>{});
    for(let i=0;i<15&&s.probing&&!s.oriented&&!s.closed;i++)await new Promise(r=>setTimeout(r,100));
    await panel;
    return s.size;
  }
  function attach(s,res){
    s.res=res;s.awaitingKey=true;s.seen=now();
    res.once('close',()=>end(s));
    if(s.kind!=='android'){
      res.writeHead(200,HEAD);screen(s);
      if(s.avcc)write(s,s.avcc);
      keyframe(s);return;
    }
    s.abort=new AbortController();
    const sink={begin:()=>{res.writeHead(200,HEAD);res.flushHeaders();if(s.fps)s.control.fps?.(s.fps);},frame:(pose,payload)=>{
      // The emulator turns its own picture with the device, so it is upright.
      s.device=pose.device;
      if(!pose.png){s.size={width:pose.width,height:pose.height};return forward(s,payload[0],payload);}
      const size=pngSize(payload);if(!size||payload.length>=MAX_MESSAGE)return;
      s.size=size;screen(s);res.write(message(PNG,payload));
    }};
    serve({d:s.d,agent:android().agent,res,signal:s.abort.signal,format:'avcc',sink,control:s.control}).catch(()=>{}).finally(()=>end(s));
  }
  function end(s){
    if(s.closed)return;s.closed=true;clearTimeout(s.quiet);clearTimeout(s.confirm);
    if(sessions.get(s.key)===s)sessions.delete(s.key);
    tokens.delete(s.token);
    // Lift a finger the phone left down.
    if((s.kind==='ios'||s.kind==='ipados')&&s.size)for(const value of appleRelease(s.touch,s.size))send(s,value);
    if(s.kind==='tvos'||s.kind==='visionos')remoteLift(s).catch(()=>{});
    if(s.kind==='android'&&s.down){
      const promise=releaseAndroid(s).finally(()=>{if(releasing.get(s.key)===promise)releasing.delete(s.key);});
      releasing.set(s.key,promise);
    }
    try{s.ws?.close();}catch{}
    s.abort?.abort();
    if(s.res&&!s.res.writableEnded)s.res.end();
  }
  // A touch still running holds the device: wait for it, then lift the finger.
  // Opening the device again waits for this (see open), so the release can
  // never lift the fingers of a screen opened since.
  async function releaseAndroid(s){
    for(let i=0;i<RELEASE_TRIES&&s.down;i++){
      try{await androidStep(s,{kind:'release'});return;}
      catch(error){if(error?.code!=='BUSY')return;await new Promise(resolve=>setTimeout(resolve,RELEASE_WAIT_MS));}
    }
  }
  function closeAll(){
    for(const s of [...sessions.values()])end(s);
    if(server){server.close();server.closeAllConnections?.();}
    server=null;listening=null;
  }
  function sweep(){
    const t=now();
    for(const s of [...sessions.values()]){
      if(t-s.seen>(s.res?IDLE_MS:FETCH_MS)){end(s);continue;}
      if(s.probing&&t-s.probeAt>PROBE_MS)s.probing=false;
      // A still screen sends nothing and cannot have turned: probe after frames,
      // once they pause (mid-turn reads the old pose); a picture that never
      // pauses is still probed every few seconds.
      if(s.res&&s.framed&&!s.probing&&(t-(s.lastFrameAt||0)>=QUIET_MS||t-(s.probeAt||0)>=3000)){s.framed=false;probe(s);}
      // One check at a time; one that never answers (a busy device list) is not waited on.
      if(s.res&&(!s.checking||t-s.checkedAt>=CHECK_MS)&&t-(s.lastFrameAt||0)>=ALIVE_MS&&t-(s.checkedAt||0)>=ALIVE_MS){
        const at=s.checking=s.checkedAt=t;
        devices({_listMs:CURRENT_READ_MS}).then(read=>{const d=read.devices.find(x=>deviceId(x.udid)===s.key);if(d?stateOf(d)!=='running':!unread(read,s.kind==='android'?'android':'ios'))end(s);},()=>{})
          .finally(()=>{if(s.checking===at)s.checking=false;});
      }
    }
    if(sessions.size)Promise.resolve().then(()=>controls().assertEnabled()).catch(()=>closeAll());
  }
  // `devices` reads simulators only: a physical device has its own live view and is not offered here
  // yet. A platform that could not be read is in platformErrors; its devices are unknown, not gone.
  const unread=(read,platform)=>read.platformErrors?.find(e=>e.platform===platform);
  // What the list shows. On a busy Mac simctl alone can take longer than the caller waits, so one
  // read is shared and goes on for the next list, which meanwhile shows the devices of the last one.
  // For showing only: opening a screen and checking an open one always read for themselves.
  const known=new Map(['ios','android'].map(platform=>[platform,null]));// null: never read
  const rows=()=>[...known.values()].flatMap(devices=>devices||[]);
  let reading=null;
  function readKnown(){
    return reading||=devices({_listMs:LIST_READ_MS}).then(read=>{
      for(const platform of known.keys())if(!unread(read,platform))known.set(platform,read.devices.filter(d=>d.platform===platform));
      return rows();
    }).finally(()=>{reading=null;});
  }
  async function shown(){
    const pending=readKnown();
    if([...known.values()].includes(null))return pending;
    let timer;
    try{return await Promise.race([pending,new Promise(resolve=>{timer=setTimeout(()=>resolve(rows()),LIST_WAIT_MS);})]);}
    finally{clearTimeout(timer);}
  }
  async function list(){
    const all=(await shown()).filter(d=>typeof d.udid==='string'&&ID.test(d.udid));
    return {screens:await Promise.all(all.map(async d=>({id:d.udid,name:String(d.name||'').slice(0,128),platform:kindOf(d),state:stateOf(d),
      taskIds:await Promise.resolve(tasks?.forDevice(d.udid,32)).catch(()=>[])||[]})))};
  }
  async function open(p,locale){
    const key=checkId(p.id,locale);
    if(!only(p,['id']))throw fail('INVALID_ARGUMENT',locale);
    await enabled(locale);
    const read=await devices({_listMs:CURRENT_READ_MS}),device=read.devices.find(d=>deviceId(d.udid)===key);
    if(!device){const error=read.platformErrors?.[0];throw error?failure(error.code,error.message):fail('NOT_FOUND',locale);}
    if(stateOf(device)!=='running')throw fail('NOT_RUNNING',locale);
    const kind=kindOf(device);
    if(kind!=='android'&&(!appleHost||typeof WebSocket!=='function'))throw fail('UNSUPPORTED',locale);
    // A finger the last screen left down is lifted before this one takes input.
    // Nothing awaits between the last check and sessions.set below.
    for(;;){
      const previous=sessions.get(key);if(previous)end(previous);
      const pending=releasing.get(key);if(!pending)break;
      await pending;
    }
    const s={key,udid:device.udid,kind,token:randomBytes(32).toString('hex'),seen:now(),res:null,size:null,sent:null,rotation:0,
      touch:{mode:null,ids:[],last:new Map(),edge:null},remote:{mode:null},chain:Promise.resolve(),control:{},closed:false};
    sessions.set(key,s);
    try{
      const base=await listen();
      if(kind==='android'){s.d=await android().devices.target({udid:device.udid}).catch(error=>{throw error.code==='DEVICE_NOT_BOOTED'?fail('NOT_RUNNING',locale):error;});s.size={width:s.d.model.width,height:s.d.model.height};}
      else await connect(s,device,locale);
      if(s.closed)throw fail('NOT_RUNNING',locale,'STREAM');
      tokens.set(s.token,s);s.seen=now();controls().touch();
      const caps=CAPS[kind];s.buttons=s.foldable?[...BUTTONS[kind],...POSTURE]:BUTTONS[kind];
      return {url:`${base}/live-screen/${s.token}`,screen:{platform:kind,width:s.size.width,height:s.size.height,cornerRadius:M.screenCorner(device),
        maxTouches:caps.touches,keyboard:caps.keyboard,buttons:s.buttons.map(([id,icon])=>({id,icon,label:LABELS[locale][id]}))}};
    }catch(error){end(s);try{s.ws?.close();}catch{}throw error;}
  }
  // Results of the existing guarded operations (run switch, device lock, activity).
  async function operation(method,params){
    const result=await controls().request(method,params);
    if(result?.ok===false)throw failure(result.errorCode||'FAILED',result.message||'Operation failed.',result.execution||'unknown');
    if(result?.stateError)throw failure(result.stateError.code,result.stateError.message,result.execution||'unknown');
    return result;
  }
  async function shake(s){
    const c=controls();
    await c.exclusive(async()=>{
      await c.assertEnabled();
      // The controller page's shake route on the native server.
      const status=await new Promise((resolve,reject)=>{
        const request=http.request(`${s.base}/simulators/${encodeURIComponent(s.udid)}/shake`,{method:'POST',timeout:10000,headers:{origin:s.base}},res=>{res.resume();resolve(res.statusCode);});
        request.once('timeout',()=>request.destroy(Error('Shake timed out')));request.once('error',error=>reject(failure('SHAKE_UNCONFIRMED',error.message,'unknown')));request.end();
      });
      if(status<200||status>299)throw failure('SHAKE_FAILED',`Shake was not accepted (HTTP ${status}).`,'unknown');
      c.touch();
    },'device:'+deviceId(s.udid));
  }
  // The interface turns `rotation` quarters from portrait (what the probe
  // reports). iPhone Duo's inner (secondary) panel sits a quarter turn from the
  // device: held upright it shows landscape-left, so the device pose differs.
  async function turnTo(s,rotation){
    const orientation=ORIENTATIONS[(rotation-(s.panel==='secondary'?1:0)+4)%4];
    s.pendingTurn={rotation,until:now()+TURN_MS,frames:0};
    try{await operation('set_state',{udid:s.udid,orientation});}catch(error){s.pendingTurn=null;throw error;}
    // `asked` outlives the probe's reset of `requested`: a fold keeps it.
    s.requested=s.asked=rotation;s.framed=true;settle(s);
  }
  // Apple TV and Vision Pro have no touch screen: the phone's fingers become
  // their native gestures, through the same contacts the desktop viewer uses.
  // TV: a moving finger is the Siri Remote's touch surface; a tap clicks, a
  // still hold is a long click. Vision Pro: one finger pinches where it
  // touches (tap, drag or hold); two fingers turn the head.
  // Every contact sample (a step, a hold's timer, the heartbeat, the lift on
  // closing) runs on one queue per screen, in order, so a lift never overtakes
  // a sample still in flight; once the screen closes only the lift is sent.
  function remoteChain(s,fn){const next=s.chain.then(fn);s.chain=next.catch(()=>{});return next;}
  const remoteSize=s=>s.size||{width:1,height:1};
  const HELD=new Set(['trackpad','interact','tilt']);
  async function trackpadSend(s,r,phase,p){await operation('viewer_trackpad',{udid:s.udid,gesture:r.gesture,phase,x:p.x,y:p.y});}
  async function spatialSend(s,value,phases){
    const {width,height}=remoteSize(s),gesture=value.gesture||randomUUID();
    for(const phase of phases)await operation('viewer_spatial',{udid:s.udid,gesture,phase,x:0,y:0,aspect:Math.min(4,Math.max(.5,width/height)),...value,gesture});
    return gesture;
  }
  const resend=(s,r)=>r.mode==='trackpad'?trackpadSend(s,r,'changed',r.last):spatialSend(s,{gesture:r.gesture,mode:r.mode,...r.sample},['changed']);
  const centre=ts=>({x:ts.reduce((a,t)=>a+t.x,0)/ts.length,y:ts.reduce((a,t)=>a+t.y,0)/ts.length});
  // A failed sample: the native contact is gone or unknown. Forget it and let
  // the fingers lift before the next gesture.
  function drop(s,r){clearTimeout(r.timer);clearInterval(r.beat);if(s.remote===r)s.remote={mode:'drain'};}
  // The native helpers lift a contact after 750 ms without input, while a
  // phone sends nothing for a still finger: repeat the last sample, as the
  // desktop viewer does, until the contact ends.
  function heartbeat(s,r){
    clearInterval(r.beat);
    r.beat=setInterval(()=>{
      if(s.remote!==r||s.closed||!HELD.has(r.mode)){clearInterval(r.beat);return;}
      remoteChain(s,async()=>{if(s.remote===r&&!s.closed&&HELD.has(r.mode))await resend(s,r);}).catch(()=>drop(s,r));
    },BEAT_MS);
    r.beat.unref?.();
  }
  // Start a Vision Pro pinch at the finger's first point (a hold or a drag).
  async function pinchBegin(s,r){
    r.gesture=randomUUID();r.mode='interact';r.sample={x:r.start.x,y:r.start.y};
    await spatialSend(s,{gesture:r.gesture,mode:'interact',x:r.start.x,y:r.start.y},['began']);
    heartbeat(s,r);
  }
  async function tiltBegin(s,ts){
    const r={mode:'tilt',ids:ts.map(t=>t.id),start:centre(ts),gesture:randomUUID(),sample:{x:0,y:0}};
    s.remote=r;
    await spatialSend(s,{gesture:r.gesture,mode:'tilt',x:0,y:0},['began']);
    heartbeat(s,r);
  }
  // On the queue: end the contact the phone holds, if any.
  async function liftNow(s){
    const r=s.remote;s.remote={mode:null};clearTimeout(r.timer);clearInterval(r.beat);
    if(r.mode==='trackpad')await trackpadSend(s,r,'ended',r.last);
    else if(r.mode==='interact'||r.mode==='tilt')await spatialSend(s,{gesture:r.gesture,mode:r.mode,...r.sample},['ended']);
  }
  const remoteLift=s=>remoteChain(s,()=>liftNow(s));
  function remoteStep(s,e){
    return remoteChain(s,async()=>{
      const r=s.remote;
      try{await remoteTouch(s,e);}catch(error){drop(s,s.remote===r?r:s.remote);throw error;}
    });
  }
  async function remoteTouch(s,e){
    if(e.kind==='release')return liftNow(s);
    if(s.closed)return;
    const live=e.touches.filter(t=>!ENDED.has(t.phase)),by=new Map(e.touches.map(t=>[t.id,t]));
    const vision=s.kind==='visionos',{width,height}=remoteSize(s);
    const after=async()=>{await liftNow(s);s.remote={mode:live.length?'drain':null};};
    // Fingers that stay after a gesture ends start nothing until all lift; a
    // touch whose every finger just landed is a new gesture.
    if(s.remote.mode==='drain'){if(live.length&&!live.every(t=>t.phase==='began'))return;s.remote={mode:null};}
    const r=s.remote;
    if(r.mode===null){
      const fresh=live.filter(t=>t.phase==='began');
      if(!fresh.length||live.length>fresh.length){if(live.length)s.remote={mode:'drain'};return;}
      if(vision&&fresh.length>1)return tiltBegin(s,fresh);
      const t=fresh[0];
      const pending=s.remote={mode:'pending',id:t.id,start:{x:t.x,y:t.y},last:{x:t.x,y:t.y},at:now()};
      // Held still: Vision Pro pinches and keeps holding; TV waits for the lift.
      if(vision)pending.timer=setTimeout(()=>{
        remoteChain(s,async()=>{if(s.remote===pending&&pending.mode==='pending'&&!s.closed)await pinchBegin(s,pending);}).catch(()=>drop(s,pending));
      },HOLD_MS);
      return;
    }
    if(r.mode==='tilt'){
      if(r.ids.some(id=>!by.has(id)||ENDED.has(by.get(id).phase)))return after();
      const c=centre(r.ids.map(id=>by.get(id)));
      r.sample={x:Math.max(-4,Math.min(4,c.x-r.start.x)),y:Math.max(-4,Math.min(4,c.y-r.start.y))};
      return resend(s,r);
    }
    const t=by.get(r.id);
    // A second finger: Vision Pro turns the head instead; TV keeps one finger.
    if(vision&&live.length>1&&t&&!ENDED.has(t.phase)){await liftNow(s);return tiltBegin(s,live.slice(0,2));}
    if(!t)return;
    const p={x:t.x,y:t.y},far=Math.hypot((p.x-r.start.x)*width,(p.y-r.start.y)*height)>SLOP*width;
    if(t.phase==='cancelled')return after();
    if(r.mode==='pending'&&t.phase==='moved'&&far){
      clearTimeout(r.timer);r.last=p;
      // Closed while the contact began: only the lift follows.
      if(vision){await pinchBegin(s,r);r.sample={x:p.x,y:p.y};return s.closed?undefined:resend(s,r);}
      r.mode='trackpad';r.gesture=randomUUID();
      await trackpadSend(s,r,'began',r.start);heartbeat(s,r);return s.closed?undefined:resend(s,r);
    }
    if(r.mode==='trackpad'||r.mode==='interact'){
      r.last=p;if(r.mode==='interact')r.sample={x:p.x,y:p.y};
      if(t.phase==='moved')return resend(s,r);
      if(t.phase==='ended')return after();
      return;
    }
    if(r.mode==='pending'&&t.phase==='ended'){
      clearTimeout(r.timer);s.remote={mode:live.length?'drain':null};
      if(vision)return spatialSend(s,{mode:'interact',x:r.start.x,y:r.start.y},['began','ended']);
      const held=(now()-r.at)/1000;
      return operation('press',{udid:s.udid,button:'select',...(held*1000>=HOLD_MS?{duration:Math.min(5,held)}:{})});
    }
  }
  async function appleStep(s,e,locale){
    if((s.kind==='tvos'||s.kind==='visionos')&&(e.kind==='touch'||e.kind==='release'))return remoteStep(s,e);
    if(e.button==='view-reset')return remoteChain(s,()=>spatialSend(s,{mode:'reset'},['began','ended']));
    if(e.kind==='touch'||e.kind==='release'){
      if(e.kind==='touch'&&(s.ws?.readyState!==1||!s.size))throw fail('NOT_RUNNING',locale,'STREAM');
      for(const value of e.kind==='touch'?appleTouches(s.touch,e,s.size,s.rotation):appleRelease(s.touch,s.size||{width:0,height:0}))
        if(!send(s,value))throw failure('NOT_RUNNING',MESSAGES[locale].STREAM,'unknown');
      return;
    }
    if(e.kind==='text')return operation('type_text',{udid:s.udid,text:e.text,method:'paste'});
    if(e.kind==='key')return operation('type_text',{udid:s.udid,keys:[[...e.modifiers,e.code].join('+')]});
    // orientation-* ask for a shape: portrait, or landscape-left as before.
    if(Object.hasOwn(ORIENTATION_BUTTONS,e.button))return turnTo(s,ORIENTATIONS.indexOf(ORIENTATION_BUTTONS[e.button]));
    if(e.button==='rotate-left'||e.button==='rotate-right'){
      // An iPhone's Home Screen and most Apps never turn upside down: skip that
      // pose, so every press visibly turns the picture. An iPad takes all four.
      const turn=e.button==='rotate-right'?1:3;
      let next=((s.requested??s.rotation??0)+turn)%4;
      if(s.kind==='ios'&&ORIENTATIONS[next]==='portrait-upside-down')next=(next+turn)%4;
      return turnTo(s,next);
    }
    if(Object.hasOwn(POSTURES,e.button)){
      const posture=POSTURES[e.button],asked=s.asked,panel=s.panel;
      await operation('set_state',{udid:s.udid,posture});
      // Closed lights the outer panel; half open and flat light the inner one.
      // The hinge is still moving now, so a probe asked before reads the old panel.
      s.panel=posture==='closed'?'primary':'secondary';s.turnedAt=now();
      s.framed=true;settle(s);
      // The other panel shows the device's pose its own way: keep the shape asked for.
      if(asked!==undefined&&s.panel!==panel)await turnTo(s,asked);
      return;
    }
    if(e.button==='shake')return shake(s);
    return operation('press',{udid:s.udid,button:e.button});
  }
  async function androidStep(s,e){
    if(e.kind==='press'&&Object.hasOwn(ORIENTATION_BUTTONS,e.button))
      return operation('set_state',{udid:s.udid,orientation:ORIENTATION_BUTTONS[e.button]});
    if(e.kind==='press'&&e.button.startsWith('rotate-')){
      // Like the viewer: turn the emulator's physical pose from what it shows.
      const next=((s.device||0)-(e.button==='rotate-right'?1:-1)+4)%4;
      return operation('set_state',{udid:s.udid,orientation:ORIENTATIONS[next]});
    }
    const c=controls(),{devices:own,agent}=android();
    return c.exclusive(async()=>{
      await c.assertEnabled();const d=await own.target({udid:s.udid});c.touch();
      // A closed screen sends no more touches; only the release goes through.
      if(e.kind==='touch'&&s.closed)return;
      if(e.kind==='touch'){
        const turned=(s.device||0)%2,size={width:turned?d.model.height:d.model.width,height:turned?d.model.width:d.model.height};
        s.down=true;
        await rpc(d.endpoint,'sendTouch',{touches:e.touches.map(t=>({identifier:t.id,pressure:ENDED.has(t.phase)?0:1024,...toNative(d.model,s.device||0,t.x*size.width,t.y*size.height)}))});
        s.down=e.touches.some(t=>!ENDED.has(t.phase));
      }
      else if(e.kind==='release'){await agent.release(d);s.down=false;}
      else if(e.kind==='text')await agent.typeText(d,{text:e.text,method:'paste',observe:'none'});
      else if(e.kind==='key')await agent.typeText(d,{keys:androidKey(e.code,e.modifiers),method:'paste',observe:'none'});
      else await agent.press(d,{button:e.button==='recents'?'app-switcher':e.button});
    },'device:'+deviceId(s.udid));
  }
  const fingerMove=e=>e.kind==='touch'&&!e.edge&&e.touches.every(t=>t.phase==='moved'||t.phase==='stationary');
  // The merged move carries the latest positions, and stays a move when an
  // earlier one in the batch was: Apple devices only get a move for `moved`.
  const mergedMove=(previous,e)=>previous.touches.some(t=>t.phase==='moved')&&!e.touches.some(t=>t.phase==='moved')
    ?{...e,touches:e.touches.map(t=>({...t,phase:'moved'}))}:e;
  const sameFingers=(a,b)=>a.touches.length===b.touches.length&&a.touches.every(t=>b.touches.some(u=>u.id===t.id));
  async function input(p,locale){
    const s=opened(p,locale);
    if(!only(p,['id','events']))throw fail('INVALID_ARGUMENT',locale);
    const events=validEvents(p.events,locale),caps=CAPS[s.kind];
    // The whole batch is checked before anything is sent.
    events.forEach((e,i)=>{
      if((e.kind==='touch'&&!caps.touches)||((e.kind==='text'||e.kind==='key')&&!caps.keyboard))throw fail('UNSUPPORTED',locale,undefined,`events[${i}]`);
      if(e.kind==='press'&&!(s.buttons||BUTTONS[s.kind]).some(([id])=>id===e.button))throw fail('INVALID_ARGUMENT',locale,undefined,`events[${i}]: unknown button`);
      if(e.kind==='key')try{if(s.kind==='android')androidKey(e.code,e.modifiers);else chord(e.code,e.modifiers);}catch{throw fail('INVALID_ARGUMENT',locale,undefined,`events[${i}]: unsupported key`);}
    });
    await enabled(locale);
    s.seen=now();controls().touch();
    let completed=0;
    // Only the latest position of a moving finger matters; earlier moves in the
    // batch would replay behind the finger (a phone samples at up to 120 Hz).
    const steps=[];
    for(const e of events){
      const last=steps.at(-1);
      if(last&&fingerMove(e)&&fingerMove(last.e)&&sameFingers(last.e,e)){last.e=mergedMove(last.e,e);last.n++;}else steps.push({e,n:1});
    }
    try{for(let i=0;i<steps.length;){
      // A run of keys is one keyboard operation (up to type_text's 40), not one helper launch per key.
      let run=0;if(s.kind!=='android')while(run<40&&steps[i+run]?.e.kind==='key')run++;
      if(run>1){await operation('type_text',{udid:s.udid,keys:steps.slice(i,i+run).map(({e})=>[...e.modifiers,e.code].join('+'))});completed+=run;i+=run;continue;}
      await (s.kind==='android'?androidStep(s,steps[i].e):appleStep(s,steps[i].e,locale));completed+=steps[i].n;i++;
    }}
    catch(error){throw Object.assign(failure(error.code||'INPUT_FAILED',error.message,completed?'unknown':error.execution||'unknown'),{completed});}
    return {execution:completed?'executed':'not_executed',completed};
  }
  async function control(p,locale){
    const s=opened(p,locale);
    if(!only(p,['id','fps','keyframe'])||(p.fps!==undefined&&(!Number.isInteger(p.fps)||p.fps<1||p.fps>60))||(p.keyframe!==undefined&&typeof p.keyframe!=='boolean'))throw fail('INVALID_ARGUMENT',locale,undefined,'fps 1–60, keyframe boolean');
    await enabled(locale);
    // Also the keepalive: an open phone screen is activity, like an open viewer.
    s.seen=now();controls().touch();
    if(p.fps!==undefined){s.fps=p.fps;if(s.kind==='android')s.control.fps?.(p.fps);else send(s,{type:'set_fps',fps:p.fps});}
    if(p.keyframe)keyframe(s);
    return {};
  }
  async function request(method,p){
    p=plain(p)?p:{};
    const locale=p._locale==='zh-CN'?'zh-CN':'en';
    if(method==='liveScreen.list')return list();
    if(method==='liveScreen.open')return open(p,locale);
    if(method==='liveScreen.input')return input(p,locale);
    if(method==='liveScreen.control')return control(p,locale);
    if(method==='liveScreen.close'){const key=checkId(p.id,locale),s=sessions.get(key);if(s)end(s);return {closed:!!s};}
    throw fail('UNKNOWN_METHOD',locale);
  }
  return {request,closeAll,sweep,rotation:udid=>[...sessions.values()].find(s=>s.udid===udid&&!s.closed&&s.size)?.rotation,viewing:()=>[...sessions.values()].some(s=>s.res&&!s.closed),
    stop(){clearInterval(timer);closeAll();}};
}
module.exports={createLiveScreen,validEvents,appleTouches,appleRelease,toPortrait,portraitEdge,avccSize,pngSize,jpegSize,androidKey,message,kindOf};
