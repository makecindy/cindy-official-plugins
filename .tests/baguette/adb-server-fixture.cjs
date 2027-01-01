'use strict';
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {createDevices}=require('../../cindy-simulator/node/android/devices.cjs');

// A loopback listener stands in for the adb server, on a private port so the
// computer's real adb is never contacted. Messages follow adb_client.cpp.
const STARTED='* daemon not running; starting now at tcp:5037\n* daemon started successfully';
const REPLACED="adb server version (39) doesn't match this client (41); killing...\n* daemon started successfully";
async function adbFixture(t){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'cindy-adb-owner-')),sockets=new Set(),calls=[];
  const probe=net.createServer();await new Promise(r=>probe.listen(0,'127.0.0.1',r));
  const port=probe.address().port;await new Promise(r=>probe.close(r));
  let server=null;
  const fixture={calls,attached:'',mismatch:false,
    up:()=>!!server,
    async start(){server=net.createServer(s=>{sockets.add(s);s.on('error',()=>{}).on('close',()=>sockets.delete(s));});await new Promise((r,j)=>server.once('error',j).listen(port,'127.0.0.1',r));},
    async exit(){const old=server;server=null;for(const s of sockets)s.destroy();await new Promise(r=>old.close(r));await new Promise(r=>setTimeout(r,20));},
  };
  const run=async(_file,args)=>{
    calls.push(args[0]);await fixture.onCall?.(args[0]);
    if(args[0]==='kill-server'){await fixture.exit();return {stdout:'',warnings:''};}
    if(fixture.mismatch&&server){await fixture.exit();await fixture.start();return {stdout:'',warnings:REPLACED};}
    let warnings='';if(!server){await fixture.start();warnings=STARTED;}
    return {stdout:args[0]==='devices'?('List of devices attached\n'+fixture.attached).trim():'',warnings};
  };
  const saved=Object.fromEntries(['ANDROID_ADB_SERVER_PORT','ANDROID_USER_HOME','ADB_SERVER_SOCKET','ANDROID_ADB_SERVER_ADDRESS'].map(k=>[k,process.env[k]]));
  delete process.env.ADB_SERVER_SOCKET;delete process.env.ANDROID_ADB_SERVER_ADDRESS;
  Object.assign(process.env,{ANDROID_ADB_SERVER_PORT:String(port),ANDROID_USER_HOME:path.join(root,'user')});
  t.after(async()=>{
    for(const [k,v] of Object.entries(saved))if(v===undefined)delete process.env[k];else process.env[k]=v;
    if(server)await fixture.exit();await fs.rm(root,{recursive:true,force:true});
  });
  const runtime='android:android-36:google_apis:arm64-v8a';
  const sdk={inspect:async()=>({ready:true,adb:'/mock/adb',emulator:'/mock/sdk/emulator/emulator',images:[{identifier:runtime,directory:path.join(root,'image'),abi:'arm64-v8a',version:'36'}]})};
  fixture.worker=()=>createDevices({root,sdk,run,children:new Set(),spawn:()=>{throw Error('no emulator in tests');}});
  // Booting prepares adb first; the emulator launch itself then fails.
  fixture.boot=async d=>{
    const {udid}=await d.create({name:'adb fixture',runtime,deviceType:'android:phone'});
    await d.boot({udid}).then(()=>{throw Error('boot must fail');},e=>{if(e.code!=='ANDROID_BOOT_FAILED')throw e;});
  };
  return fixture;
}
module.exports={adbFixture};
