'use strict';
const {number}=require('./agent.cjs');
const fail=message=>Object.assign(Error(message),{code:'INVALID_ARGUMENT',execution:'not_executed'});
const PRESETS={wifi:{bandwidth:0,latency:0},dsl:{bandwidth:5500,latency:0},lte:{bandwidth:20000,latency:50},'3g':{bandwidth:750,latency:100},edge:{bandwidth:240,latency:300},'very-bad-network':{bandwidth:50,latency:500},'100-loss':{offline:true},offline:{offline:true},clear:{bandwidth:0,latency:0}};
function normalize(value){
  if(typeof value==='string'){if(!Object.hasOwn(PRESETS,value))throw fail('Unknown Android network profile.');return {...PRESETS[value]};}
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!['bandwidth','latency','offline'].includes(k)))throw fail('Android supports named profiles or bandwidth and latency; arbitrary packet loss is unavailable.');
  if(value.offline===true)return {offline:true};
  if(value.offline!==undefined&&typeof value.offline!=='boolean')throw fail('offline must be boolean.');
  if(!Object.keys(value).some(k=>k==='bandwidth'||k==='latency')&&value.offline!==false)throw fail('Specify bandwidth and/or latency.');
  return {offline:false,bandwidth:number(value.bandwidth,'bandwidth',0,1e7,0),latency:number(value.latency,'latency',0,60000,0)};
}
async function readRadio(devices,d,p={}){
  try{
    const [wifi,data]=await Promise.all([
      devices.adb(d,['shell','settings','get','global','wifi_on'],{deadline:p._deadline,timeout:3000}),
      devices.adb(d,['shell','settings','get','global','mobile_data'],{deadline:p._deadline,timeout:3000})
    ]);
    const w=String(wifi.stdout).trim(),m=String(data.stdout).trim();
    if(!['0','1'].includes(w)||!['0','1'].includes(m))return {ok:false,reason:'radio-state-unconfirmed'};
    return {ok:true,wifi:w==='1',mobileData:m==='1'};
  }catch(error){return {ok:false,reason:error.code||'radio-state-unavailable'};}
}
async function snapshot(devices,d,p={}){
  const radio=await readRadio(devices,d,p);if(!radio.ok)return radio;
  // Console shaping cannot be read back. A previous plugin write would not
  // prove the current state: Android Studio or adb may have changed it since.
  return {ok:true,snapshot:{wifi:radio.wifi,mobileData:radio.mobileData,profileKnown:false,baselineConsentRequired:true,exactOriginalProfileReadable:false,shapingVerified:false,warning:'Network shaping cannot be read back. Restoration sets full speed/no delay and enables Wi-Fi and mobile data; it cannot restore the exact original conditions.'}};
}
function operations(target){
  return target.offline
    ? [['wifi',['shell','svc','wifi','disable']],['mobileData',['shell','svc','data','disable']]]
    : [['speed',['emu','network','speed',target.bandwidth===0?'full':String(target.bandwidth)]],['latency',['emu','network','delay',String(target.latency)]],['wifi',['shell','svc','wifi','enable']],['mobileData',['shell','svc','data','enable']]];
}
async function send(devices,d,args,options){
  const result=await devices.adb(d,args,options);
  if(/(?:^|\n)\s*(?:KO:|Error:|Exception)/i.test(String(result.stdout||'')+'\n'+String(result.stderr||'')))throw Object.assign(Error('Android did not accept the network command.'),{code:'NETWORK_COMMAND_REJECTED',execution:'unknown'});
  return result;
}
async function apply(devices,d,value,p={}){
  const target=normalize(value),applied=[];
  for(const [field,args] of operations(target)){
    try{await send(devices,d,args,{deadline:p._deadline,mutation:true});applied.push(field);}
    catch(error){return {ok:false,udid:d.udid,outcome:'partial',execution:applied.length?'unknown':error.execution||'unknown',applied,shapingVerified:false,stateError:{field,code:error.code||'NETWORK_CHANGE_FAILED',message:error.message,execution:error.execution||'unknown'}};}
  }
  return {ok:true,udid:d.udid,execution:'executed',applied,network:target,shapingVerified:false};
}
async function restore(devices,d,profile,p={}){
  const target=normalize(profile),applied=[],errors=[];
  // Restoration is a separate, bounded best effort. A console failure must not
  // prevent the later radio-enable commands from being attempted. No retry.
  for(const [field,args] of operations(target)){
    try{await send(devices,d,args,{deadline:Math.min(p._deadline??Infinity,Date.now()+5000),timeout:4000,mutation:true});applied.push(field);}
    catch(error){errors.push({field,code:error.code||'NETWORK_RESTORE_FAILED',message:error.message,execution:error.execution||'unknown'});}
  }
  const radio=await readRadio(devices,d,p),expected=!target.offline;
  const radiosVerified=radio.ok&&radio.wifi===expected&&radio.mobileData===expected;
  if(!radiosVerified)errors.push({field:'verification',code:'NETWORK_RESTORE_UNCONFIRMED',message:'Wi-Fi and mobile-data switches could not be verified at the requested baseline.',execution:'unknown'});
  return {ok:!errors.length,udid:d.udid,execution:errors.length?'unknown':'executed',applied,restoreMode:'baseline',verified:radiosVerified,radiosVerified,shapingVerified:false,exactOriginalRestored:false,...(errors.length?{stateError:{code:'NETWORK_RESTORE_INCOMPLETE',message:'Network restoration was incomplete. Inspect each field before any further test.',errors}}:{}),warning:'Radio switches are checked; emulator shaping cannot be independently verified and original conditions are not restored.'};
}
const restoreBaseline=(devices,d,p={})=>restore(devices,d,'clear',p);
function createNetworkController({devices}){return {snapshot:(d,p)=>snapshot(devices,d,p),apply:(d,v,p)=>apply(devices,d,v,p),restore:(d,v,p)=>restore(devices,d,v,p),restoreBaseline:(d,p)=>restoreBaseline(devices,d,p)};}
module.exports={normalize,snapshot,apply,restore,restoreBaseline,createNetworkController,PRESETS};
