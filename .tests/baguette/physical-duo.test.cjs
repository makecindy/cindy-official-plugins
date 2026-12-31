'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {activeScreen}=require('../../cindy-simulator/node/physical/devices.cjs');
const {coordinates}=require('../../cindy-simulator/node/physical/realtime.cjs');
test('Python touch routing follows active display identity instead of the outer-panel default',()=>{
 const {spawnSync}=require('node:child_process'),path=require('node:path');
 const result=spawnSync('python3',[path.join(__dirname,'physical-duo-routing.py')],{encoding:'utf8'});
 assert.equal(result.status,0,result.stderr||result.error?.message);assert.match(result.stdout,/routing passed/);
});
test('Duo display bounds are native; public geometry and touch coordinates follow the displayed orientation',()=>{
 const display={type:{integrated:{}},active:true,displayId:2,bounds:[[0,0],[2007,2853]],pointScale:3};
 const expected=[['rot0',669,951,[.2,.3]],['rot90',951,669,[.3,.8]],['rot180',669,951,[.8,.7]],['rot270',951,669,[.7,.2]]];
 for(const [rotation,width,height,point] of expected){
  const screen=activeScreen({displays:[{...display,currentOrientation:rotation}]});
  assert.deepEqual(screen,{displayId:2,width,height,rotation});
  assert.deepEqual(coordinates([[width*.2,height*.3]],screen),[point.map(n=>Math.round(n*65535))]);
 }
});
test('browser frame drawing uses the same clockwise turn as Agent snapshots',()=>{
 const {drawFrame}=require('../../cindy-simulator/node/physical/geometry.js'),calls=[],canvas={};
 const ctx=Object.fromEntries(['save','translate','rotate','drawImage','restore'].map(name=>[name,(...args)=>calls.push([name,...args])]));
 const picture={displayWidth:669,displayHeight:951};drawFrame(canvas,ctx,picture,{rotation:'rot90'});
 assert.deepEqual(canvas,{width:951,height:669});assert.deepEqual(calls,[['save'],['translate',475.5,334.5],['rotate',Math.PI/2],['drawImage',picture,-334.5,-475.5,669,951],['restore']]);
});
test('an actual raw landscape video frame becomes an upright screenshot with matching view coordinates',async t=>{
 const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
 const {jpeg,PNG}=require('../../cindy-simulator/vendor/android/deps.cjs');
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'duo-frame-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const raw={width:20,height:30,data:Buffer.alloc(20*30*4,255)};
 for(let y=0;y<30;y++)for(let x=0;x<20;x++){const i=(y*20+x)*4;raw.data[i]=y<15?255:0;raw.data[i+1]=0;raw.data[i+2]=y<15?0:255;}
 const screen={width:30,height:20,displayId:2,rotation:'rot90'};
 const agent=require('../../cindy-simulator/node/physical/agent.cjs').createAgent({root,live:{snapshot:async()=>({screen,image:jpeg.encode(raw,100).data.toString('base64'),capturedAt:1000})}});
 const shot=await agent.screenshot({udid:'duo'},{format:'png'}),out=PNG.sync.read(await fs.readFile(shot.path));
 assert.deepEqual(shot.pixels,{width:30,height:20});
 const left=(10*out.width+3)*4,right=(10*out.width+26)*4;
 assert.ok(out.data[left+2]>240&&out.data[left]<15,'blue lower half moves to the left');
 assert.ok(out.data[right]>240&&out.data[right+2]<15,'red upper half moves to the right');
});
test('automation authorization timeout is distinguished from a locked device',async t=>{
 const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'duo-auth-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const log=path.join(root,'runner.log'),{runnerIssue}=require('../../cindy-simulator/node/physical/wda.cjs');
 await fs.writeFile(log,'The test runner failed to initialize for UI testing. (Underlying Error: Timed out while enabling automation mode.)');
 const issue=await runnerIssue(log);assert.equal(issue.code,'UI_AUTOMATION_AUTH_REQUIRED');assert.match(issue.message,/Touch ID/);
 await fs.writeFile(log,'device is locked');assert.equal((await runnerIssue(log)).code,'PHONE_LOCKED');
 await fs.writeFile(log,'normal output');assert.equal(await runnerIssue(log),null);
});
