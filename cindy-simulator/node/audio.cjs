'use strict';
const path=require('node:path');
const fs=require('node:fs/promises');
const {commandBudget}=require('./budget.cjs');

// CoreSimulator's host playback volume, observed by the guest audio service.
// This is separate from the Mac's output volume and never enables its microphone.
function createAudio({deviceSet,run,Failure,setTimer=setTimeout,clearTimer=clearTimeout}) {
  const previous=new Map(),guards=new Map(),verifiedMutedMtime=new Map(),epochs=new Map(),chains=new Map();
  const file=device=>path.join(deviceSet,device.udid,'data/var/run/simulatoraudio/audiosettings.plist');
  const epoch=udid=>epochs.get(udid)||0;
  const bump=udid=>{const next=epoch(udid)+1;epochs.set(udid,next);return next;};
  function serial(udid,fn){
    const prev=chains.get(udid)||Promise.resolve();
    const next=prev.then(fn,fn);
    const tail=next.catch(()=>{});
    chains.set(udid,tail);
    tail.then(()=>{if(chains.get(udid)===tail)chains.delete(udid);});
    return next;
  }
  function cancelGuard(udid){
    const next=bump(udid);
    const timers=guards.get(udid);
    if(timers){
      for(const t of timers)clearTimer(t);
      guards.delete(udid);
    }
    return next;
  }
  async function readRaw(device,deadline){
    const {stdout}=await run('/usr/bin/plutil',['-convert','json','-o','-',file(device)],commandBudget(5000,deadline));
    return JSON.parse(stdout);
  }
  async function status(device,deadline){
    const parsed=await readRaw(device,deadline);
    const volume=parsed.sim_volume;
    if(volume===undefined)return {enabled:null,volume:null,restartRequired:false};
    if(typeof volume!=='number'||!Number.isFinite(volume)||volume<0||volume>100)throw new Failure('AUDIO_UNCONFIRMED','无法读取模拟器声音状态，请刷新设备后重试。');
    return {enabled:volume>0,volume,restartRequired:false,...(typeof parsed.sim_ringer_state==='number'?{ringer:parsed.sim_ringer_state}:{})};
  }
  async function applySet(device,enabled,deadline,expectedEpoch){
    if(expectedEpoch!==undefined&&epoch(device.udid)!==expectedEpoch)return null;
    const before=await status(device,deadline);
    if(expectedEpoch!==undefined&&epoch(device.udid)!==expectedEpoch)return null;
    const ringerNeedsMute=!enabled&&typeof before.ringer==='number'&&before.ringer>0;
    if(before.enabled===enabled&&!ringerNeedsMute)return {...before,execution:'not_executed'};
    if(before.volume>0)previous.set(device.udid,before.volume);
    const volume=enabled?(previous.get(device.udid)||60):0;
    await run('/usr/bin/plutil',['-replace','sim_volume','-integer',String(volume),file(device)],{mutation:true,...commandBudget(5000,deadline)});
    if(ringerNeedsMute){
      await run('/usr/bin/plutil',['-replace','sim_ringer_state','-integer','0',file(device)],{mutation:true,...commandBudget(5000,deadline)});
    }
    try {
      const current=await status(device,deadline);
      if(current.enabled!==enabled)throw new Failure('AUDIO_UNCONFIRMED','声音状态未确认，请刷新设备后检查。','unknown');
      if(!enabled){
        const st=await fs.stat(file(device)).catch(()=>null);
        if(st)verifiedMutedMtime.set(device.udid,st.mtimeMs);
      } else {
        verifiedMutedMtime.delete(device.udid);
      }
      return {...current,execution:'executed'};
    }catch(error){error.execution='unknown';throw error;}
  }
  async function set(device,enabled,deadline){
    if(typeof enabled!=='boolean')throw new Failure('INVALID_ARGUMENT','audioEnabled 必须为 true 或 false。');
    if(enabled)cancelGuard(device.udid);
    return serial(device.udid,()=>applySet(device,enabled,deadline));
  }
  async function prepare(device,enabled,deadline){
    commandBudget(1,deadline);
    if(enabled)cancelGuard(device.udid);
    return serial(device.udid,async()=>{
      const target=file(device);
      await fs.mkdir(path.dirname(target),{recursive:true,mode:0o700});
      // Preconfigure before launchd starts any guest audio clients. Existing
      // route settings are retained; a new device gets its routes during boot.
      await fs.writeFile(target,'<?xml version="1.0"?><plist version="1.0"><dict><key>sim_volume</key><integer>0</integer><key>sim_ringer_state</key><integer>0</integer></dict></plist>',{flag:'wx',mode:0o600}).catch(error=>{if(error.code!=='EEXIST')throw error;});
      verifiedMutedMtime.delete(device.udid);
      return applySet(device,enabled,deadline);
    });
  }
  // Fast mtime-gated check to catch iOS 27's post-boot audio daemon resetting
  // sim_volume back to 60 after bootstatus completes.
  async function enforceMuted(device,deadline,expectedEpoch){
    return serial(device.udid,async()=>{
      if(expectedEpoch!==undefined&&epoch(device.udid)!==expectedEpoch)return {checked:false,muted:false,cancelled:true};
      const target=file(device);
      const st=await fs.stat(target).catch(()=>null);
      if(!st)return {checked:false,muted:false};
      if(verifiedMutedMtime.get(device.udid)===st.mtimeMs)return {checked:false,muted:true};
      const current=await status(device,deadline);
      if(expectedEpoch!==undefined&&epoch(device.udid)!==expectedEpoch)return {checked:false,muted:false,cancelled:true};
      if(current.enabled===false&&!(typeof current.ringer==='number'&&current.ringer>0)){
        verifiedMutedMtime.set(device.udid,st.mtimeMs);
        return {checked:true,muted:true,changed:false};
      }
      const applied=await applySet(device,false,deadline,expectedEpoch);
      if(!applied)return {checked:false,muted:false,cancelled:true};
      return {checked:true,muted:true,changed:true};
    });
  }
  function guardMuted(device,{delays=[1500,4000,8000,15000]}={}){
    const token=cancelGuard(device.udid);
    const timers=[];
    for(const delay of delays){
      const t=setTimer(()=>{
        if(epoch(device.udid)!==token)return;
        enforceMuted(device,Date.now()+6000,token).catch(()=>{});
      },delay);
      t?.unref?.();
      timers.push(t);
    }
    guards.set(device.udid,timers);
  }
  function stopGuards(){for(const udid of [...guards.keys()])cancelGuard(udid);}
  return {status,set,prepare,enforceMuted,guardMuted,cancelGuard,stopGuards};
}
async function playbackStatus(controls,device){
  if(device?.state!=='Booted')return null;
  try{return await controls.request('audio',{udid:device.udid});}
  catch(error){return {enabled:null,errorCode:error.code||'AUDIO_UNCONFIRMED'};}
}
module.exports={createAudio,playbackStatus};
