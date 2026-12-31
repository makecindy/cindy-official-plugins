'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),net=require('node:net');
const {randomUUID}=require('node:crypto');
const {commandBudget}=require('../budget.cjs');
const LIST_MS=10000;
const {orientedScreen}=require('./geometry.js');
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const fail=(code,message,execution='not_executed')=>Object.assign(Error(message),{code,execution});
function normalize(row){
  const h=row.properties?.hardware||row.hardwareProperties||{},s=row.properties?.state||row.deviceProperties||{};
  const c=row.properties?.connection||row.connectionProperties||{},software=row.properties?.software||row.deviceProperties||{};
  if(h.reality!=='physical'||!['iPhone','iPad'].includes(h.deviceType)||!UUID.test(row.identifier)||typeof h.udid!=='string'||! /^[a-f0-9-]{20,40}$/i.test(h.udid))return null;
  // CoreDevice opens the tunnel on demand: `disconnected` with a transport is a
  // reachable paired phone whose tunnel is idle; `unavailable` is not reachable.
  const tunnel=c.state||c.tunnelState,connected=tunnel==='connected',idle=tunnel==='disconnected'&&!!c.transportType;
  const version=software.osVersionNumber?.stringValue||software.osVersionNumber||'';
  const developerMode=s.developerModeStatus==='enabled'||!!s.developerModeStatus?.enabled;
  // Use CoreDevice's stable UUID throughout the shared task/selection model.
  return {udid:row.identifier.toUpperCase(),hardwareUdid:h.udid,name:s.name||h.marketingName||h.deviceType,
    platform:'ios',kind:'physical',runtime:`iOS ${version}`,deviceType:h.deviceType,model:h.productType,
    state:connected||idle?'Booted':'Disconnected',isAvailable:connected||idle,tunnel:connected?'connected':idle?'idle':'unavailable',
    connection:c.transportType||'unknown',developerMode,
    tunnelAddress:c.tunnelIPAddressString||c.tunnelIPAddress||null};
}
function activeDisplay(result){
  const integrated=(result.displays||[]).filter(d=>d.type?.integrated);
  // Single-screen iPhones (including Air) omit `active` and `uniqueId`.
  // Absence is not false. Never extend this fallback to a foldable's panels.
  const active=integrated.filter(d=>d.active===true||(integrated.length===1&&d.active===undefined));
  const d=active.find(d=>d.primary)||(active.length===1?active[0]:null);
  if(d?.backlightState==='off'||(!d&&integrated.length&&integrated.every(p=>p.backlightState==='off')))throw fail('DISPLAY_ASLEEP','手机屏幕已熄灭，请唤醒并解锁手机。');
  if(!d)throw fail('DISPLAY_UNAVAILABLE','暂时无法获取手机画面，请保持手机亮屏并解锁。');
  const scale=d.pointScale,[width,height]=d.bounds?.[1]||[];
  if(!Number.isInteger(d.displayId)||d.displayId<1||d.displayId>1024||!(scale>0&&width>0&&height>0))throw fail('DISPLAY_UNAVAILABLE','设备未返回有效屏幕坐标。');
  return d;
}
function activeScreen(result){
  const d=activeDisplay(result);
  return orientedScreen({displayId:d.displayId,width:d.bounds[1][0]/d.pointScale,height:d.bounds[1][1]/d.pointScale,rotation:d.currentOrientation});
}
function createDevices({root,run,host=process.platform}){
  async function command(args,p={},mutation=false){
    if(host!=='darwin')throw fail('UNSUPPORTED_HOST','iPhone 真机连接需要安装 Xcode 的 Mac。');
    const dir=path.join(root,'commands');await fs.mkdir(dir,{recursive:true,mode:0o700});
    const file=path.join(dir,randomUUID()+'.json');
    try{
      await run('/usr/bin/xcrun',['devicectl',...args,'--json-output',file,'--quiet'],{...commandBudget(90000,p._deadline),mutation,maxBuffer:8*1024*1024});
      const data=JSON.parse(await fs.readFile(file,'utf8'));
      if(data.info?.outcome!=='success')throw fail('DEVICE_COMMAND_FAILED','真机命令未确认完成，请检查设备状态。',mutation?'unknown':'not_executed');
      return data.result;
    }finally{await fs.rm(file,{force:true}).catch(()=>{});}
  }
  // One read of the phone list at a time, shared by everyone who asks meanwhile. On a busy Mac
  // devicectl can take seconds just to start; a caller that stops waiting must not throw that
  // away and leave the next caller to begin again.
  let reading=null,reads=0,last={order:0,devices:null};
  const known=new Set();
  function read(){
    const order=++reads;
    const pending=command(['list','devices'],{_deadline:Date.now()+LIST_MS}).then(result=>{
      const devices=(result.devices||[]).map(normalize).filter(Boolean);
      for(const d of devices)known.add(d.udid);
      // A slow older read must not replace what a newer one already found.
      if(order>last.order)last={order,devices};
      return devices;
    }).finally(()=>{if(reading===pending)reading=null;});
    pending.catch(()=>{});
    return reading=pending;
  }
  async function within(pending,deadline,expired){
    if(!Number.isFinite(deadline))return pending;
    let timer;
    try{return await Promise.race([pending,new Promise((_,reject)=>{timer=setTimeout(()=>reject(expired()),Math.max(0,deadline-Date.now()));})]);}
    finally{clearTimeout(timer);}
  }
  // `fresh`: only a read that starts now will do (the tunnel has just been brought up).
  async function list(p={},{fresh=false}={}){
    if(host!=='darwin')return [];
    commandBudget(1,p._deadline);
    return within(!fresh&&reading||read(),p._deadline,()=>fail('TIME_BUDGET_EXHAUSTED','本次请求的时间内没有读完真机列表，操作未执行。请稍后重试。'));
  }
  // For showing devices: waits at most `wait` ms. A list that could not be read is reported as
  // `error` next to the phones of the last successful read, never as "no phones". While it is
  // still being read, `more(wait)` looks at that same read again instead of starting another.
  async function inventory(p={},wait=Infinity,pending=null){
    if(host!=='darwin')return {devices:[]};
    pending||=reading||read();
    const pendingError=()=>fail('DEVICE_LIST_PENDING','真机列表还没读完，这不代表没有真机。标有 stale 的真机来自上一次读取；需要最新状态时请稍后再调用 devices。');
    try{return {devices:await within(pending,Math.min(p._deadline??Infinity,Date.now()+wait),pendingError)};}
    catch(error){return {devices:(last.devices||[]).map(d=>({...d,stale:true})),error,...(error.code==='DEVICE_LIST_PENDING'?{more:next=>inventory(p,next,pending)}:{})};}
  }
  // Known offline phones stay known, so their IDs cannot fall through to simulator operations.
  async function owns(id,p={}){
    if(typeof id!=='string'||!UUID.test(id))return false;
    if(!last.devices)await list(p);
    return known.has(id.toUpperCase());
  }
  const waking=new Map();
  // Any devicectl request to the phone brings up its tunnel. Concurrent callers share only this
  // one attempt, which has its own budget; each caller waits within its own deadline.
  function wake(d){
    let pending=waking.get(d.udid);
    if(!pending){
      pending=command(['device','info','details','--device',d.udid],{_deadline:Date.now()+20000})
        .catch(()=>{}).finally(()=>waking.delete(d.udid));
      waking.set(d.udid,pending);
    }
    return pending;
  }
  async function woken(d,p){
    const remaining=Math.floor((p._deadline??Infinity)-Date.now());
    if(remaining<=0)commandBudget(1,p._deadline);
    let timer;
    const pending=wake(d);
    if(Number.isFinite(remaining))await Promise.race([pending,new Promise(r=>{timer=setTimeout(r,remaining);})]);else await pending;
    clearTimeout(timer);
    return (await list(p,{fresh:true})).find(x=>x.udid===d.udid);
  }
  async function target(p,connected=true){
    if(!UUID.test(p.udid||''))throw fail('INVALID_DEVICE','请使用 devices 返回的精确设备 ID。');
    let d=(await list(p)).find(d=>d.udid===p.udid.toUpperCase());
    if(!d)throw fail('DEVICE_NOT_FOUND','未找到这台已配对的 iPhone / iPad，请刷新设备列表。');
    if(connected&&d.tunnel==='idle')d=await woken(d,p)||d;
    if(connected&&d.tunnel!=='connected')throw fail('DEVICE_DISCONNECTED','手机未连接。请连接 USB 或已配对的网络，解锁并信任这台 Mac。');
    return d;
  }
  function endpoint(d,port){
    // Never accept a caller-supplied address. Only the current paired device's
    // CoreDevice tunnel is allowed; ordinary LAN/WAN hosts are not endpoints.
    if(net.isIP(d.tunnelAddress)!==6||!/^fd[0-9a-f]{2}:/i.test(d.tunnelAddress))throw fail('DEVICE_TUNNEL_UNAVAILABLE','设备调试隧道尚未就绪，请在 Xcode 中完成配对后重新连接。');
    return `http://[${d.tunnelAddress}]:${port}`;
  }
  const displays=(d,p)=>command(['device','info','displays','--device',d.udid],p);
  async function capture(d,p={}){
    const before=await displays(d,p),display=activeDisplay(before),screen=activeScreen(before);
    const uniqueId=typeof display.uniqueId==='string'&&display.uniqueId;
    // devicectl defaults to the primary display. Use that documented default
    // only for an unambiguous primary panel; a secondary must name its ID.
    if(!uniqueId&&!display.primary)throw fail('DISPLAY_UNAVAILABLE','暂时无法获取手机画面，正在等待屏幕恢复。');
    const dir=path.join(root,'frames');await fs.mkdir(dir,{recursive:true,mode:0o700});
    const file=path.join(dir,randomUUID()+'.png');
    try{
      await command(['device','capture','screenshot','--device',d.udid,...(uniqueId?['--display-unique-id',uniqueId]:[]),'--destination',file],p);
      if(JSON.stringify(screen)!==JSON.stringify(activeScreen(await displays(d,p))))throw fail('SCREEN_CHANGED','手机屏幕已变化，正在刷新画面。');
      return {bytes:await fs.readFile(file),screen};
    }finally{await fs.rm(file,{force:true}).catch(()=>{});}
  }
  return {command,list,inventory,owns,target,endpoint,capture,screen:async(d,p)=>activeScreen(await displays(d,p))};
}
module.exports={createDevices,normalize,activeScreen,fail};
