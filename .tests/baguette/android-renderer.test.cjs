'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {spawn}=require('node:child_process'),{once}=require('node:events');
const {createDevices}=require('../../cindy-simulator/node/android/devices.cjs');
const M=require('../../cindy-simulator/node/control-model.js');

test('Android boot keeps only this launch’s diagnostics across a single fallback',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'renderer-')),previous=process.env.ANDROID_USER_HOME;
  const runtimeDir=process.env.XDG_RUNTIME_DIR;
  process.env.XDG_RUNTIME_DIR=root;
  process.env.ANDROID_USER_HOME=root;
  const children=new Set(),launches=[],scripts=[],runtime='android:android-36:google_apis:x86_64';
  let d;
  async function stop(){
    for(const child of children){
      const exited=once(child,'exit');child.kill();await exited;
    }
  }
  t.after(async()=>{
    if(previous===undefined)delete process.env.ANDROID_USER_HOME;else process.env.ANDROID_USER_HOME=previous;
    if(runtimeDir===undefined)delete process.env.XDG_RUNTIME_DIR;else process.env.XDG_RUNTIME_DIR=runtimeDir;
    await stop();await fs.rm(root,{recursive:true,force:true});
  });
  // Publish discovery only after the real child has written its renderer to the inherited log.
  const discovery=path.join(root,'avd','running');
  await fs.mkdir(discovery,{recursive:true});
  const sdk={inspect:async()=>({ready:true,emulator:path.join(root,'emulator'),adb:'adb',images:[{identifier:runtime,directory:root,abi:'x86_64',version:'36'}]})};
  const devices=createDevices({root,sdk,children,gpuMode:'host',run:async(_,args)=>({stdout:args.includes('emu')?d.avdName:'1'}),
    spawn(_,args,options){
      launches.push(args[args.indexOf('-gpu')+1]);
      const script=scripts.shift();
      assert.ok(script,'unexpected retry');
      return spawn(process.execPath,['-e',script],options);
    }});
  const {udid}=await devices.create({name:'Renderer',runtime,deviceType:'android:phone'});
  d=await devices.target({udid},false);
  const record='avd.id='+d.avdName+'\navd.dir='+d.directory+'\ngrpc.port=8554\ngrpc.token=fixture\nport.serial=5554\n';
  const ready=log=>"const fs=require('node:fs');fs.writeSync(1,"+JSON.stringify(log)+");fs.writeFileSync(require('node:path').join("+JSON.stringify(discovery)+",'pid_'+process.pid+'.ini'),"+JSON.stringify(record)+");setTimeout(()=>{},30000)";
  const fail="require('node:fs').writeSync(2,'ERROR: EGL failed /private/example --token=fixture');process.exit(17)";
  const boot=()=>devices.boot({udid,_deadline:Date.now()+10000});
  const notices=[],doc={getElementById:id=>id==='memory-results'?{append:node=>notices.push(node)}:notices.find(n=>n.id===id&&!n.removed),
    createElement:()=>({remove(){this.removed=true;},setAttribute(){},addEventListener(){},append(body){this.text=body.textContent;}})};
  scripts.push(fail,ready('gles_mode_selected:swiftshader_indirect'));
  const result=await boot();
  assert.deepEqual(launches.splice(0),['host','auto']);
  assert.equal(result.requestedGpuMode,'host');assert.equal(result.renderer,'software');
  assert.match(result.fallback.reason,/host .*exit 17.*Graphics/);
  assert.doesNotMatch(JSON.stringify(result),/private|token|fixture/);
  M.showMemoryNotice(result,'en',undefined,'',doc);
  assert.equal(notices.length,1);assert.match(notices[0].text,/fell back to auto.*software.*exit 17/);
  assert.equal((await devices.devices())[0].renderer,'software');
  await stop();
  for(const [log,expected] of [['gles_mode_selected:host','gpu'],['','unknown'],['gles_mode_selected:future','unknown'],['OpenGL ES Renderer: Google SwiftShader','software']]){
    scripts.push(ready(log));
    const next=await boot();
    assert.equal(next.renderer,expected);assert.equal(next.fallback,undefined);
    M.showMemoryNotice(next,'en',undefined,'',doc);assert.equal(notices.length,1);assert.ok(notices[0].removed);
    assert.deepEqual(launches.splice(0),['host']);
    await stop();
  }
  scripts.push(process.platform==='win32'?fail:"require('node:fs').writeSync(2,'FATAL GPU failure');process.kill(process.pid,'SIGTERM')",
    "require('node:fs').writeSync(2,'PANIC: Hardware acceleration failed');process.exit(23)");
  await assert.rejects(boot(),error=>{
    assert.equal(error.code,'ANDROID_BOOT_FAILED');
    assert.match(error.message,process.platform==='win32'?/exit 17/:/signal SIGTERM/);
    assert.match(error.message,/Graphics.*Fallback to auto.*exit 23.*Hardware acceleration/);
    assert.doesNotMatch(error.message,/private|token|fixture/);
    return true;
  });
  assert.deepEqual(launches,['host','auto']);
});
