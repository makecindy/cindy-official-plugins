'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {createDevices}=require('../../cindy-simulator/node/android/devices.cjs');

// adb follows these before the loopback port alone, so an unrelated
// server on the default port says nothing about the one the plugin started.
for(const [name,value] of [['ADB_SERVER_SOCKET','tcp:localhost:1'],['ANDROID_ADB_SERVER_ADDRESS','192.0.2.1']])test('a custom '+name+' never makes the plugin stop a server the user started',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'cindy-adb-socket-')),calls=[];
  const listen=async()=>{const s=net.createServer(c=>c.on('error',()=>{}));await new Promise(r=>s.listen(0,'127.0.0.1',r));return s;};
  const defaultServer=await listen();
  const saved={};
  for(const [k,v] of Object.entries({ANDROID_ADB_SERVER_PORT:String(defaultServer.address().port),ADB_SERVER_SOCKET:undefined,ANDROID_ADB_SERVER_ADDRESS:undefined,[name]:value,ANDROID_USER_HOME:path.join(root,'user')})){saved[k]=process.env[k];if(v===undefined)delete process.env[k];else process.env[k]=v;}
  let other='none';
  t.after(async()=>{
    for(const [k,v] of Object.entries(saved))if(v===undefined)delete process.env[k];else process.env[k]=v;
    defaultServer.close();await fs.rm(root,{recursive:true,force:true});
  });
  // Stand-in for the server behind the custom address.
  const run=async(_file,[command])=>{
    calls.push(command);
    if(command==='start-server'&&other==='none'){other='plugin';return {stdout:'',warnings:'* daemon not running; starting now at tcp:localhost:1\n* daemon started successfully'};}
    if(command==='kill-server')other='none';
    return {stdout:command==='devices'?'List of devices attached':'',warnings:''};
  };
  const runtime='android:android-36:google_apis:arm64-v8a';
  const d=createDevices({root,run,children:new Set(),spawn:()=>{throw Error('no emulator in tests');},
    sdk:{inspect:async()=>({ready:true,adb:'/mock/adb',emulator:'/mock/sdk/emulator/emulator',images:[{identifier:runtime,directory:path.join(root,'image'),abi:'arm64-v8a',version:'36'}]})}});
  const {udid}=await d.create({name:'adb socket',runtime,deviceType:'android:phone'});
  await assert.rejects(d.boot({udid}),e=>e.code==='ANDROID_BOOT_FAILED');
  assert.equal(other,'plugin');
  other='user'; // The plugin's server exited and the user started their own.
  await d.stopIdleAdb({idleMs:0,now:1000});
  assert.equal(other,'user',`must not stop the user's server, calls: ${calls}`);
});
