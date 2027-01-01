'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {createDevices}=require('../../cindy-simulator/node/android/devices.cjs');
const {adbFixture}=require('./adb-server-fixture.cjs');
const exec=promisify(execFile);

// The user's own adb server (Android Studio, Flutter, a terminal) listens on the
// shared port. The plugin never started it and no phone is plugged in right now.
test('idle cleanup leaves an adb server the plugin did not start running',{skip:process.platform==='win32'},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'cindy-adb-shared-'));
  const log=path.join(root,'adb.log'),adb=path.join(root,'adb');
  await fs.writeFile(adb,`#!/bin/sh\necho "$1" >> "${log}"\n[ "$1" = devices ] && printf 'List of devices attached\\n\\n'\nexit 0\n`,{mode:0o755});
  const server=net.createServer(s=>s.end());
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const saved=process.env.ANDROID_ADB_SERVER_PORT;
  process.env.ANDROID_ADB_SERVER_PORT=String(server.address().port);
  t.after(async()=>{
    if(saved===undefined)delete process.env.ANDROID_ADB_SERVER_PORT;else process.env.ANDROID_ADB_SERVER_PORT=saved;
    await new Promise(r=>server.close(r));await fs.rm(root,{recursive:true,force:true});
  });
  const d=createDevices({root,sdk:{inspect:async()=>({ready:true,adb,emulator:null,images:[]})},
    run:(file,args,opts={})=>exec(file,args,{timeout:opts.timeout}),children:new Set()});
  await d.stopIdleAdb({now:1000});
  await d.stopIdleAdb({now:1000+121000});
  const calls=(await fs.readFile(log,'utf8').catch(()=>'')).split('\n').filter(Boolean);
  assert.ok(!calls.includes('start-server'),'the plugin never started this server');
  assert.ok(!calls.includes('kill-server'),`must not stop the user's own adb server, calls: ${calls}`);
});

// Each case ends with an idle server whose owner is someone else, or unknown.
async function staysUp(adb,d){
  const before=adb.calls.length;
  assert.equal(await d.stopIdleAdb({now:1000}),false);
  assert.equal(await d.stopIdleAdb({now:1000+121000}),false);
  assert.equal(await d.stopIdleAdb({idleMs:0,now:1000+122000}),false);
  assert.equal(adb.up(),true);
  assert.deepEqual(adb.calls.slice(before),[],'idle cleanup must not run adb at all');
}

test('booting a private device next to a running adb server does not claim it',async t=>{
  const adb=await adbFixture(t),d=adb.worker();
  await adb.start();
  await adb.boot(d);
  assert.deepEqual(adb.calls,['start-server']);
  await staysUp(adb,d);
});

test('an adb server that replaced another version is not claimed',async t=>{
  const adb=await adbFixture(t),d=adb.worker();
  await adb.start();adb.mismatch=true;
  await adb.boot(d);
  await staysUp(adb,d);
});

test('ownership ends when the plugin-started server exits and the user starts a new one on the same port',async t=>{
  const adb=await adbFixture(t),d=adb.worker();
  await adb.boot(d);
  await adb.exit();
  await adb.start();
  await staysUp(adb,d);
});

test('a new worker does not claim the server an earlier worker started',async t=>{
  const adb=await adbFixture(t);
  await adb.boot(adb.worker());
  await staysUp(adb,adb.worker());
});

test('a server replaced while idle cleanup is checking it is left running',async t=>{
  const adb=await adbFixture(t),d=adb.worker();
  await adb.boot(d);
  // Replace the server right as `adb devices` runs, after every earlier check.
  adb.onCall=async name=>{if(name==='devices'){await adb.exit();await adb.start();}};
  assert.equal(await d.stopIdleAdb({idleMs:0,now:1000}),false);
  assert.equal(adb.up(),true);
  assert.ok(!adb.calls.includes('kill-server'));
});
