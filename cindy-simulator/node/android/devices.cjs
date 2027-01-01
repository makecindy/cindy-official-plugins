'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),net=require('node:net');
const {spawn}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const {rpc}=require('./grpc.cjs');
const {commandBudget}=require('../budget.cjs');
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const fail=(code,message,execution='not_executed')=>Object.assign(Error(message),{code,execution});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const MODELS=[
  {identifier:'android:phone',name:'Android Phone',platform:'android',width:1080,height:2400,density:420},
  {identifier:'android:tablet',name:'Android Tablet',platform:'android',width:1600,height:2560,density:320},
];
function ini(raw){return Object.fromEntries(raw.split(/\r?\n/).map(l=>/^\s*([^#;=]+?)\s*=\s*(.*?)\s*$/.exec(l)).filter(Boolean).map(m=>[m[1],m[2]]));}
function processAlive(pid){try{process.kill(pid,0);return true;}catch(e){if(e.code==='ESRCH')return false;throw e;}}
async function freePort(){return new Promise((resolve,reject)=>{const s=net.createServer();s.on('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});}
// adb keeps its signing key in the user's Android directory. The emulator
// injects the key from ANDROID_EMULATOR_HOME, copying the adb key only when
// its own copy is missing, so a first boot on a fresh Mac must create the
// adb key first and later boots must not keep a stale private copy.
function adbKeyPath(env=process.env){
  if(env.ANDROID_USER_HOME)return path.join(env.ANDROID_USER_HOME,'adbkey');
  return path.join(env.ANDROID_SDK_HOME?path.join(env.ANDROID_SDK_HOME,'.android'):path.join(os.homedir(),'.android'),'adbkey');
}
// The adb port is shared with Android Studio, Flutter and terminals. A held
// connection identifies one server: it closes when that exact process exits.
function connectAdb(port=Number(process.env.ANDROID_ADB_SERVER_PORT)||5037){
  return new Promise(resolve=>{
    const socket=net.createConnection({host:'127.0.0.1',port});
    const failed=()=>{socket.destroy();resolve(null);};
    socket.setTimeout(500,failed);
    socket.on('error',failed);
    socket.once('connect',()=>{socket.setTimeout(0);resolve(socket);});
  });
}
function createDevices({root,sdk,run,children,spawn:launchProcess=spawn,gpuMode:initialGpuMode='auto',gracefulShutdownMs=30000,killProcess=(pid,sig)=>process.kill(pid,sig)}){
  const avds=path.join(root,'avd'),processes=new Map();let hostGpuFailed=false;
  let chosenGpuMode=initialGpuMode,adbIdleSince=null,ownAdb=null;
  async function processOwnsAvd(pid,d){
    if(processes.get(d.udid)?.pid===pid)return true;
    if(process.platform==='win32')return false;
    try{
      const {stdout}=await run('/bin/ps',['-o','command=','-p',String(pid)],{timeout:3000});
      return stdout.includes(d.avdName)||stdout.includes(d.directory);
    }catch{return false;}
  }
  async function removeStaleDiscovery(pid){
    for(const dir of discovery){
      await fs.rm(path.join(dir,`pid_${pid}.ini`),{force:true}).catch(()=>{});
    }
  }
  async function stopIdleAdb({idleMs=120000,now=Date.now()}={}){
    // Never stop a server this worker did not start, or cannot prove it started.
    if(!ownAdb||processes.size>0){adbIdleSince=null;return false;}
    const local=await sdk.inspect().catch(()=>null);
    if(!local?.adb)return false;
    const list=await devices().catch(()=>null);
    // Recheck: `adb devices` would start a new server if ours has just exited.
    if(!ownAdb||!list||list.some(d=>d.state!=='Shutdown')){adbIdleSince=null;return false;}
    if(adbIdleSince===null)adbIdleSince=now;
    if(now-adbIdleSince<idleMs)return false;
    try{
      const {stdout}=await run(local.adb,['devices'],{timeout:3000});
      const attached=stdout.split(/\r?\n/).slice(1).map(l=>l.trim()).filter(l=>l&&!/^\*/.test(l));
      // The server may have been replaced, or a device started, while adb answered.
      if(attached.length>0||!ownAdb||processes.size>0)return false;
      await run(local.adb,['kill-server'],{timeout:5000});
      ownAdb?.destroy();ownAdb=null;adbIdleSince=null;
      return true;
    }catch{return false;}
  }
  async function claimAdb(){
    // adb follows these instead of the loopback port that connectAdb watches.
    if(process.env.ADB_SERVER_SOCKET||process.env.ANDROID_ADB_SERVER_ADDRESS)return;
    const socket=await connectAdb().catch(()=>null);if(!socket)return;
    ownAdb?.destroy();ownAdb=socket;adbIdleSince=null;
    const lost=()=>{if(ownAdb===socket)ownAdb=null;};
    socket.on('end',lost).on('close',lost).resume().unref();
  }
  async function trustAdb(local){
    let started=false;
    // adb prints this only when it found no server and started one itself, not
    // when it reused a server or replaced one of another version.
    try{const {stdout='',warnings=''}=await run(local.adb,['start-server'],{timeout:15000});started=/daemon not running/.test(stdout+warnings);}catch{/* The boot loop reports adb failures. */}
    if(started)await claimAdb();
    const user=await fs.readFile(adbKeyPath()).catch(()=>null);if(!user)return;
    const own=path.join(root,'adbkey');if((await fs.readFile(own).catch(()=>null))?.equals(user))return;
    const next=own+'.'+randomUUID()+'.tmp';
    try{await fs.writeFile(next,user,{mode:0o600,flag:'wx'});await fs.rename(next,own);}finally{await fs.rm(next,{force:true});}
  }
  // Selection is near the start. Startup failures are usually at the end.
  async function logSample(d,tail=false){
    let handle;
    try{
      handle=await fs.open(path.join(d.directory,'emulator.log'),'r');
      const size=tail?16384:256*1024,offset=tail?Math.max(0,(await handle.stat()).size-size):0;
      const {buffer,bytesRead}=await handle.read(Buffer.alloc(size),0,size,offset);
      return buffer.toString('utf8',0,bytesRead);
    }catch{return '';}finally{await handle?.close();}
  }
  async function renderer(d){
    const log=await logSample(d);
    const mode=/gles_mode_selected:\s*([\w-]+)/i.exec(log)?.[1]?.toLowerCase();
    if(/(?:OpenGL ES Renderer|GL_RENDERER)\s*[:=].*(?:SwiftShader|llvmpipe|lavapipe)/i.test(log))return 'software';
    if(mode==='host')return 'gpu';
    return ['software','swiftshader','swiftshader_indirect','swangle','lavapipe','llvmpipe'].includes(mode)?'software':'unknown';
  }
  // Only emit known categories. Raw emulator lines can include paths and arguments.
  async function startupSummary(d){
    const log=await logSample(d,true);
    const diagnostic=log.split(/\r?\n/).reverse().find(line=>/\b(error|fatal|panic|failed|failure|cannot|could not)\b/i.test(line));
    if(!diagnostic)return 'No startup error found in log';
    if(/EGL|OpenGL|Vulkan|GPU|renderer|graphics|ANGLE\b/i.test(diagnostic))return 'Graphics initialization error';
    if(/accel|virtualization|hypervisor|KVM|WHPX/i.test(diagnostic))return 'Hardware acceleration error';
    if(/disk|space left/i.test(diagnostic))return 'Disk space error';
    if(/permission denied|access denied/i.test(diagnostic))return 'Access denied';
    return 'Unclassified emulator error';
  }
  const file=id=>{if(!UUID.test(id))throw fail('INVALID_DEVICE','Use an exact device ID returned by this plugin.');return path.join(avds,id.toUpperCase()+'.json');};
  const discovery=[path.join(os.homedir(),'Library/Caches/TemporaryItems/avd/running'),path.join(process.env.XDG_RUNTIME_DIR||path.join(os.homedir(),'.cache'),'avd/running'),path.join(process.env.LOCALAPPDATA||os.tmpdir(),'Temp/avd/running'),path.join(os.tmpdir(),'avd/running')];
  async function metadata(id){try{
    const d=JSON.parse(await fs.readFile(file(id),'utf8')),avdName='cindy_'+id.toUpperCase().replace(/-/g,''),model=MODELS.find(m=>m.identifier===d.deviceType);
    if(d.udid!==id.toUpperCase()||d.avdName!==avdName||d.directory!==path.join(avds,avdName+'.avd')||!model)throw fail('DEVICE_METADATA_INVALID','The private Android device definition is damaged. Restore it before operating this device.');
    return {...d,model};
  }catch(e){if(e.code==='ENOENT')throw fail('DEVICE_NOT_OWNED','This Android device does not belong to the plugin.');throw e;}}
  async function endpoint(device){
    for(const directory of discovery){
      for(const name of await fs.readdir(directory).catch(e=>{if(e.code==='ENOENT')return [];throw e;})){
        if(!/^pid_\d+(?:_info)?\.ini$/.test(name))continue;
        const info=ini(await fs.readFile(path.join(directory,name),'utf8').catch(e=>{if(e.code==='ENOENT')return '';throw e;}));
        if(info['avd.id']!==device.avdName||path.resolve(info['avd.dir']||'')!==path.resolve(device.directory))continue;
        const pid=Number(name.match(/\d+/)[0]);if(!processAlive(pid))continue;
        const port=Number(info['grpc.port']),serial=Number(info['port.serial']);
        if(!Number.isInteger(port)||port<1024||port>65535||!Number.isInteger(serial)||serial<5554||serial>5682||!info['grpc.token'])throw fail('DEVICE_DISCOVERY_UNCONFIRMED','The running private Android device has an invalid connection record. Inspect its state before changing this device.');
        return {port,token:info['grpc.token'],serial:`emulator-${serial}`,pid};
      }
    }
    return null;
  }
  function setGpuMode(mode){chosenGpuMode=mode;}
  function gpuMode(){return chosenGpuMode;}
  async function devices(){
    const local=await sdk.inspect(),out=[];
    for(const name of await fs.readdir(avds).catch(e=>{if(e.code==='ENOENT')return [];throw e;})){
      if(!UUID.test(name.slice(0,-5))||!name.endsWith('.json'))continue;
      const d=await metadata(name.slice(0,-5)),ep=await endpoint(d);let state='Shutdown';
      if(ep){try{const {stdout}=await run(local.adb,['-s',ep.serial,'shell','getprop','sys.boot_completed'],{timeout:2000});state=stdout==='1'?'Booted':'Booting';}catch{state='Booting';}}
      else if(processes.get(d.udid)?.exitCode===null)state='Booting';
      const drawn=state==='Shutdown'?undefined:await renderer(d);
      out.push({udid:d.udid,name:d.name,state,platform:'android',runtime:d.runtime,deviceType:d.deviceType,isAvailable:local.images.some(i=>i.identifier===d.runtime)&&!!local.emulator&&!!local.adb,...(drawn?{renderer:drawn,requestedGpuMode:processes.get(d.udid)?.requestedGpuMode||'unknown'}:{})});
    }
    return out;
  }
  async function target(p,booted=true){
    const d=await metadata(p.udid),ep=await endpoint(d);
    if(booted&&!ep)throw fail('DEVICE_NOT_BOOTED','Start this Android device first.');
    return {...d,endpoint:ep};
  }
  async function adb(device,args,{deadline,mutation=false,timeout=30000,...options}={}){
    const ep=await endpoint(device);if(!ep)throw fail('DEVICE_NOT_BOOTED','Start this Android device first.');
    const local=await sdk.inspect();
    // ADB serials are ports and can be reused by Android Studio. Confirm the
    // exact private AVD before every command, including after worker restart.
    const named=await run(local.adb,['-s',ep.serial,'emu','avd','name'],commandBudget(4000,deadline));
    if(named.stdout.split(/\r{0,2}\n/,1)[0]!==device.avdName)throw fail('DEVICE_NOT_OWNED','The Android connection now belongs to another device. Refresh this plugin.');
    // adb shell joins its arguments into a remote shell command. Quote every
    // argument there even though the host itself always uses shell:false.
    const remote=args[0]==='shell'?['shell',...args.slice(1).map(v=>"'"+String(v).replace(/'/g,"'\\''")+"'")]:args;
    return run(local.adb,['-s',ep.serial,...remote],{...options,mutation,...commandBudget(timeout,deadline)});
  }
  async function create(p){
    const model=MODELS.find(m=>m.identifier===p.deviceType),local=await sdk.inspect(),image=local.images.find(i=>i.identifier===p.runtime);
    if(!local.ready)throw fail('ANDROID_SETUP_REQUIRED','Open the simulator setup page to install the Android environment.');
    if(!model||!image)throw fail('INVALID_ARGUMENT','Choose an Android model and runtime from environment.');
    if(typeof p.name!=='string'||!p.name.trim()||p.name.length>80||/[\x00-\x1f\x7f]/.test(p.name))throw fail('INVALID_ARGUMENT','Use a device name of 1–80 characters without control characters.');
    const udid=randomUUID().toUpperCase(),avdName='cindy_'+udid.replace(/-/g,''),directory=path.join(avds,avdName+'.avd');
    const taken=new Set((await devices()).map(d=>d.name.toLowerCase()));let name=p.name.trim();for(let n=2;taken.has(name.toLowerCase());n++)name=p.name.trim()+' '+n;
    const d={udid,name,platform:'android',runtime:p.runtime,deviceType:p.deviceType,avdName,directory,model};
    await fs.mkdir(directory,{recursive:true,mode:0o700});
    const config={AvdId:avdName,'avd.ini.encoding':'UTF-8','avd.ini.displayname':name,'image.sysdir.1':image.directory+path.sep,'abi.type':image.abi,'hw.cpu.arch':image.abi==='arm64-v8a'?'arm64':'x86_64','hw.cpu.ncore':4,'hw.ramSize':2048,
      'hw.lcd.width':model.width,'hw.lcd.height':model.height,'hw.lcd.density':model.density,'hw.gpu.enabled':'yes','hw.gpu.mode':'auto','hw.keyboard':'yes','hw.mainKeys':'no','hw.dPad':'no','hw.screen':'multi-touch','hw.battery':'yes','hw.gps':'yes','hw.accelerometer':'yes','hw.sensors.orientation':'yes','hw.camera.back':'none','hw.camera.front':'none','hw.audioInput':'no','disk.dataPartition.size':'6G','fastboot.forceColdBoot':'yes','showDeviceFrame':'no'};
    try{
      await fs.writeFile(path.join(directory,'config.ini'),Object.entries(config).map(([k,v])=>`${k}=${v}`).join('\n')+'\n',{mode:0o600});
      await fs.writeFile(path.join(avds,avdName+'.ini'),`avd.ini.encoding=UTF-8\npath=${directory}\ntarget=android-${image.version}\n`,{mode:0o600});
      await fs.writeFile(file(udid),JSON.stringify(d),{flag:'wx',mode:0o600});
    }catch(e){
      const cleanupErrors=[];
      for(const target of [directory,path.join(avds,avdName+'.ini'),file(udid)])try{await fs.rm(target,{recursive:true,force:true});}catch(error){cleanupErrors.push(error.message);}
      e.execution='unknown';e.message+=' Device '+udid+(cleanupErrors.length?' creation rollback was incomplete: '+cleanupErrors.join('; '):' creation failed after writing files; rollback completed. Inspect devices before retrying.');throw e;
    }
    return {udid,name,runtime:p.runtime,platform:'android',execution:'executed'};
  }
  async function boot(p){
    if(p.audioEnabled!==undefined&&typeof p.audioEnabled!=='boolean')throw fail('INVALID_ARGUMENT','audioEnabled 必须为 true 或 false。');
    const d=await target(p,false),local=await sdk.inspect();let ep=d.endpoint;
    if(ep&&p.audioEnabled!==undefined&&(await audioStatus(d)).enabled!==p.audioEnabled)throw fail('AUDIO_RESTART_REQUIRED','改变安卓电脑声音需要重启设备。确认 App 可以退出后，使用 device action=audio restart=true。');
    if(!local.ready)throw fail('ANDROID_SETUP_REQUIRED','Open simulator setup to install the Android environment.');
    const requestedGpuMode=chosenGpuMode;
    let started=false,gpu=null,termination,fallback,attempt;
    const zh=p._locale==='zh-CN';
    const exitLabel=()=>Number.isSafeInteger(attempt?.exitCode)?(zh?'退出码 ':'exit code ')+attempt.exitCode:'';
    const failureText=()=>fallback?('Requested '+requestedGpuMode+'. '+fallback.reason+'. Fallback to '+fallback.mode+'. '):'';
    const launch=async mode=>{
      const configPath=path.join(d.directory,'config.ini'),config=ini(await fs.readFile(configPath,'utf8'));
      config['hw.audioInput']='no';config['hw.audioOutput']=p.audioEnabled===true?'yes':'no';
      await fs.writeFile(configPath,Object.entries(config).map(([k,v])=>`${k}=${v}`).join('\n')+'\n',{mode:0o600});
      const port=await freePort(),logs=await fs.open(path.join(d.directory,'emulator.log'),'w',0o600);
      const env={...process.env,ANDROID_AVD_HOME:avds,ANDROID_EMULATOR_HOME:root,ANDROID_HOME:path.dirname(path.dirname(local.emulator)),ANDROID_SDK_ROOT:path.dirname(path.dirname(local.emulator))};
      // `auto` can select CPU-intensive software rendering. Prefer the host
      // GPU except on Linux without a display or after a host GPU failure.
      let child;
      try{child=launchProcess(local.emulator,['-avd',d.avdName,'-no-window','-gpu',mode,'-no-boot-anim','-no-snapshot',...(p.audioEnabled===true?[]:['-no-audio']),'-grpc',String(port),'-grpc-use-token','-no-metrics','-camera-back','none','-camera-front','none'],{env,stdio:['ignore',logs.fd,logs.fd],windowsHide:true});}
      catch{
        await logs.close();
        throw fail('ANDROID_BOOT_FAILED','Could not launch Android Emulator.');
      }
      children.add(child);processes.set(d.udid,child);started=true;gpu=mode;
      child.requestedGpuMode=requestedGpuMode;
      // A late exit belongs to the child that registered this handler, never its replacement.
      const current={};attempt=current;
      const stopped=reason=>{
        if(processes.get(d.udid)===child){termination=reason;processes.delete(d.udid);}
        children.delete(child);
      };
      child.once('error',()=>stopped('process error'));
      child.once('exit',(code,signal)=>{
        if(Number.isSafeInteger(code))current.exitCode=code;
        stopped(signal?'signal '+signal:'exit '+code);
      });
      try{await logs.close();}catch(e){e.execution='unknown';throw e;}
    };
    if(!ep&&!processes.has(d.udid)){
      await trustAdb(local);
      // Without a Linux display, host GL can stall without exiting, so the
      // exit-triggered fallback below would never run.
      const headlessLinux=os.platform()==='linux'&&!process.env.DISPLAY&&!process.env.WAYLAND_DISPLAY;
      // An explicit choice wins. Otherwise prefer the host GPU, except on a
      // headless Linux host or after this worker already saw it fail.
      const mode=chosenGpuMode==='host'||chosenGpuMode==='software'?chosenGpuMode:(hostGpuFailed||headlessLinux?'auto':'host');
      await launch(mode);
    }
    const deadline=p._deadline??Date.now()+105000;
    while(Date.now()<deadline-1000){
      try{ep=await endpoint(d);}catch(e){
        if(!started)throw e;
        // Discovery may fail before the stopped-process check. Never expose the filesystem error.
        const detail=[zh?'查找设备':'discovery',exitLabel()].filter(Boolean).join(zh?'，':', ');
        const message=zh?'安卓启动未完成（'+detail+'）。请先刷新设备列表。'
          :'Android startup did not complete ('+detail+'). Refresh the device list before retrying.';
        throw Object.assign(fail(e.code||'ANDROID_BOOT_FAILED',failureText()+message,'unknown'),{bootDiscovery:true});
      }
      if(ep){try{const r=await adb(d,['shell','getprop','sys.boot_completed'],{deadline,timeout:3000});if(r.stdout==='1')return {udid:d.udid,state:'Booted',platform:'android',execution:started?'executed':'not_executed',requestedGpuMode:processes.get(d.udid)?.requestedGpuMode||'unknown',renderer:await renderer(d),...(fallback?{fallback}:{})};}catch{}}
      if(started&&!processes.has(d.udid)){
        // A host without a usable GPU exits during startup. Retry once with
        // the emulator's own choice and keep that choice for this worker.
        const reason=gpu+' ('+termination+'): '+await startupSummary(d);
        if(gpu==='host'){
          hostGpuFailed=true;
          fallback={mode:chosenGpuMode==='software'?'software':'auto',reason};
          try{await launch(fallback.mode);}catch{throw fail('ANDROID_BOOT_FAILED',failureText()+'Could not launch emulator.','unknown');}
          continue;
        }
        throw fail('ANDROID_BOOT_FAILED',failureText()+reason+'. Check hardware virtualization and graphics settings.','unknown');
      }
      await sleep(500);
    }
    // The last sleep can observe an exit without leaving time for another poll.
    const exit=exitLabel();
    const timeout=exit?(zh?'安卓启动超时（'+exit+'）。请先刷新设备列表。'
      :'Android startup timed out ('+exit+'). Refresh devices before trying to start it again.')
      :'Android is still starting. Refresh devices before trying to start it again.';
    throw fail('ANDROID_BOOT_TIMEOUT',failureText()+timeout,'unknown');
  }
  async function shutdown(p){
    const d=await target(p,false);if(!d.endpoint){
      const child=processes.get(d.udid);
      if(!child)return {udid:d.udid,state:'Shutdown',execution:'not_executed'};
      // Only a child launched by this worker can be stopped before discovery.
      try{
      child.kill('SIGTERM');const until=Date.now()+5000;
      while(processes.has(d.udid)&&Date.now()<until)await sleep(100);
      if(processes.has(d.udid)){child.kill('SIGKILL');for(let i=0;i<20&&processes.has(d.udid);i++)await sleep(100);}
      if(processes.has(d.udid))throw fail('STOP_UNCONFIRMED','The starting emulator has not confirmed shutdown. Refresh devices.','unknown');
      return {udid:d.udid,state:'Shutdown',execution:'executed'};
      }catch(e){e.execution='unknown';throw e;}
    }
    try{await rpc(d.endpoint,'setVmState',{state:5},{deadline:Date.now()+10000});}catch{/* Shutdown closes its own connection; confirm below. */}
    // Discovery can disappear before QEMU exits and releases the AVD lock.
    // Also wait for rediscovered processes inherited from a previous worker.
    const waitMs=p.force===true?Math.min(gracefulShutdownMs,15000):gracefulShutdownMs;
    const until=Date.now()+waitMs;while(Date.now()<until){try{if(!await endpoint(d)&&!processes.has(d.udid)&&!processAlive(d.endpoint.pid))return {udid:d.udid,state:'Shutdown',execution:'executed'};}catch(e){e.execution='unknown';throw e;}await sleep(250);}
    // Escalate to SIGTERM/SIGKILL only on forced cleanup after verifying the PID still belongs to this private AVD.
    if(p.force===true&&processAlive(d.endpoint.pid)&&await processOwnsAvd(d.endpoint.pid,d)){
      try{killProcess(d.endpoint.pid,'SIGTERM');}catch{}
      const termUntil=Date.now()+5000;
      while(Date.now()<termUntil&&processAlive(d.endpoint.pid))await sleep(150);
      if(processAlive(d.endpoint.pid)){
        try{killProcess(d.endpoint.pid,'SIGKILL');}catch{}
        const killUntil=Date.now()+3000;
        while(Date.now()<killUntil&&processAlive(d.endpoint.pid))await sleep(150);
      }
      if(!processAlive(d.endpoint.pid)){
        await removeStaleDiscovery(d.endpoint.pid);
        return {udid:d.udid,state:'Shutdown',execution:'executed',forced:true};
      }
    }
    throw fail('STOP_UNCONFIRMED','Android shutdown was requested but has not completed. Refresh device state.','unknown');
  }
  async function audioStatus(d){
    const config=ini(await fs.readFile(path.join(d.directory,'config.ini'),'utf8'));
    return {enabled:config['hw.audioOutput']==='yes',restartRequired:true};
  }
  async function audio(p){
    const d=await target(p),current=await audioStatus(d);
    if(p.audioEnabled===undefined)return {udid:d.udid,...current};
    if(typeof p.audioEnabled!=='boolean')throw fail('INVALID_ARGUMENT','audioEnabled 必须为 true 或 false。');
    if(current.enabled===p.audioEnabled)return {udid:d.udid,...current,execution:'not_executed'};
    if(p.restart!==true)throw fail('AUDIO_RESTART_REQUIRED','改变安卓电脑声音需要重启设备并退出 App。获得用户同意后，使用 restart=true。');
    await shutdown(p);
    try {
      const result=await boot(p);
      return {...result,...await audioStatus(d),restarted:true,appTerminated:true,execution:'executed'};
    }catch(error){error.execution='unknown';error.message='设备已关闭，重新启动未完成；请先检查 devices，不要重复重启。'+error.message;throw error;}
  }
  async function manage(method,p){
    const d=await target(p,false);
    if(method==='rename_device'){
      if(typeof p.name!=='string'||!p.name.trim()||p.name.length>80||/[\x00-\x1f\x7f]/.test(p.name))throw fail('INVALID_ARGUMENT','Use a device name of 1–80 characters.');
      const {endpoint:_,...saved}=d;saved.name=p.name.trim();try{await fs.writeFile(file(d.udid),JSON.stringify(saved),{mode:0o600});}catch(e){e.execution='unknown';throw e;}return {udid:d.udid,name:saved.name,execution:'executed'};
    }
    const completedSteps=[];let stopped=null,failedStep='shutdown',entry,writeStarted=false;
    try{
      stopped=await shutdown(p);completedSteps.push({step:'shutdown',execution:stopped.execution});
      if(method==='delete_device'){
        for(const [step,target] of [['remove-avd-directory',d.directory],['remove-avd-ini',path.join(avds,d.avdName+'.ini')],['remove-device-metadata',file(d.udid)]]){
          failedStep=step;writeStarted=true;await fs.rm(target,{recursive:true,force:true});completedSteps.push({step});
        }
      }else{
        // Retain the definition; remove only this private AVD's writable data.
        failedStep='list-avd-data';
        for(const name of (await fs.readdir(d.directory)).sort())if(name!=='config.ini'){
          failedStep='erase-entry';entry=name;writeStarted=true;await fs.rm(path.join(d.directory,name),{recursive:true,force:true});completedSteps.push({step:failedStep,entry});
        }
      }
      return {udid:d.udid,execution:'executed',completedSteps};
    }catch(e){
      return {udid:d.udid,outcome:'partial',execution:writeStarted||stopped?.execution==='executed'?'unknown':e.execution||'not_executed',completedSteps,failedStep,...(entry?{entry}:{}),...(stopped?{shutdown:stopped}:{}),deviceError:{code:e.code||'DEVICE_CHANGE_FAILED',message:e.message,execution:e.execution||'unknown'},nextAction:'Inspect this private device and the completed steps before continuing; do not blindly repeat deletion or erasure.'};
    }
  }
  return {devices,target,adb,create,boot,shutdown,manage,endpoint,audio,setGpuMode,gpuMode,stopIdleAdb,owns:id=>UUID.test(id||'')?fs.access(file(id)).then(()=>true,()=>false):Promise.resolve(false),models:MODELS};
}
module.exports={createDevices,MODELS,ini};
