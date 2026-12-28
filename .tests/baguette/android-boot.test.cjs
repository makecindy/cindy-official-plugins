'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const vm=require('node:vm');
const path=require('node:path').posix;
const source=require('node:fs').readFileSync(require.resolve('../../cindy-simulator/node/android/devices.cjs'),'utf8');

// Order child events, discovery errors and the last poll without launching an emulator.
async function discovery({mode='auto',first,code,signal,lang='en',timeout=false,invalid=false,retryFails=false}={}){
  const udid='00000000-0000-4000-8000-000000000001',avdName='cindy_'+udid.replaceAll('-','');
  const directory='/fixture/avd/'+avdName+'.avd',children=new Set(),modes=[],logOps=[];
  const denied=()=>Object.assign(Error('/private/MASK_PATH grpc.token=MASK_SECRET'),{code:'EACCES'});
  let now=0,child;
  const fs={
    async readdir(){
      if(!modes.length||timeout||(first!==undefined&&modes.length===1))return [];
      if(invalid)return ['pid_42.ini'];
      throw denied();
    },
    async readFile(file){
      if(file.endsWith('adbkey'))return null;
      if(file.endsWith('config.ini'))return '';
      if(file.endsWith('pid_42.ini'))return 'avd.id='+avdName+'\navd.dir='+directory+'\ngrpc.port=0';
      assert.ok(file.endsWith('.json'));
      return JSON.stringify({udid,avdName,directory,deviceType:'android:phone'});
    },
    async writeFile(){},
    async open(file,flags){
      assert.equal(file,directory+'/emulator.log');logOps.push(flags);
      const log='ERROR: EGL failed /private/MASK_PATH';
      return {fd:7,async close(){},async stat(){return {size:log.length};},
        async read(buffer){return {buffer,bytesRead:buffer.write(log)};}};
    },
  };
  const modules={
    'node:fs/promises':fs,'node:path':path,'node:os':{platform:()=>'win32',tmpdir:()=>'/tmp',homedir:()=>'/home'},
    'node:net':{createServer:()=>({on(){},listen(a,b,cb){cb();},address:()=>({port:7000}),close(cb){cb();}})},
    'node:child_process':{},'node:crypto':{},'./grpc.cjs':{},'../budget.cjs':{},
  };
  const mod={exports:{}};
  vm.runInNewContext(source,{module:mod,Buffer,require:k=>modules[k],Date:{now:()=>now},
    process:{env:{},kill(pid,sig){assert.equal(pid,42);assert.equal(sig,0);}},
    setTimeout(cb,ms){
      now+=ms;
      if(now===3000&&code!==undefined)child.emit('exit',code,null);
      cb();
    }});
  const api=mod.exports.createDevices({root:'/fixture',children,gpuMode:mode,run:async()=>({}),
    sdk:{inspect:async()=>({ready:true,emulator:'/sdk/bin/emu',adb:'adb'})},
    spawn(_,args){
      if(retryFails&&modes.length)throw denied();
      modes.push(args[args.indexOf('-gpu')+1]);
      child=new EventEmitter();
      if(modes.length===1&&first!==undefined)queueMicrotask(()=>child.emit('exit',first,null));
      else if(!timeout&&(code!==undefined||signal))queueMicrotask(()=>child.emit('exit',code??null,signal??null));
      return child;
    }});
  const error=await api.boot({udid,_locale:lang,_deadline:4000}).catch(e=>e);
  return {error,modes,logOps,now,child};
}

test('Android discovery keeps its error code and reports only the observed exit without another log read',async()=>{
  for(const mode of ['auto','software'])for(const lang of ['zh-CN','en'])for(const code of [17,0]){
    const {error,modes,logOps}=await discovery({mode,lang,code,invalid:code===0});
    assert.equal(error.code,code===0?'DEVICE_DISCOVERY_UNCONFIRMED':'EACCES');
    assert.equal(error.execution,'unknown');
    assert.equal(error.bootDiscovery,true);
    assert.ok(error.message.includes((lang==='zh-CN'?'查找设备，退出码 ':'discovery, exit code ')+code));
    assert.equal(error.message.match(/退出码 |exit code /g).length,1);
    assert.doesNotMatch(error.message,/MASK_|private|grpc\.token|Graphics|GPU/);
    assert.deepEqual(modes,[mode==='auto'?'host':mode]);assert.deepEqual(logOps,['w']);
  }
});

test('Android discovery separates fallback evidence from current, missing, signalled and late exits',async()=>{
  for(const options of [{code:9},{},{signal:'SIGTERM'}]){
    const {error,child,modes,logOps}=await discovery({first:7,...options});
    assert.equal(error.code,'EACCES');
    assert.match(error.message,/exit 7.*Fallback to auto.*discovery/);
    assert.equal(error.message.split('exit 7').length,2);
    assert.deepEqual(error.message.match(/exit code \d+/g)??[],options.code===9?['exit code 9']:[]);
    assert.doesNotMatch(error.message,/MASK_|private|grpc\.token|SIGTERM/);
    assert.deepEqual(modes,['host','auto']);assert.deepEqual(logOps,['w','r','w']);
    if(!options.code&&!options.signal){
      const receipt=error.message;child.emit('exit',9,null);assert.equal(error.message,receipt);
    }
  }
  const {error}=await discovery({first:7,retryFails:true});
  assert.equal(error.code,'ANDROID_BOOT_FAILED');assert.equal(error.message.split('exit 7').length,2);
  assert.doesNotMatch(error.message,/discovery|exit code|MASK_/);
});

test('Android timeout reports an exit during the last poll without another read, launch or budget extension',async()=>{
  for(const first of [undefined,7])for(const code of [undefined,17]){
    const {error,now,modes,logOps}=await discovery({first,code,timeout:true});
    assert.equal(error.code,'ANDROID_BOOT_TIMEOUT');assert.equal(error.execution,'unknown');
    assert.equal(now,3000);assert.deepEqual(modes,first?['host','auto']:['host']);
    assert.deepEqual(logOps,first?['w','r','w']:['w']);
    assert.equal(error.message.includes('exit 7'),!!first);
    if(code){assert.match(error.message,/exit code 17/);assert.doesNotMatch(error.message,/still starting/);}
    else assert.doesNotMatch(error.message,/exit code/);
  }
});
