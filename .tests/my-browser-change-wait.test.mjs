import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {createRequire} from 'node:module';
const policy=createRequire(import.meta.url)('../my-browser/extension/policy.js');
const source=fs.readFileSync(new URL('../my-browser/extension/background.js',import.meta.url),'utf8');
const operation=source.slice(source.indexOf('async function pageOperation(job)'),source.indexOf('function sanitizeResult('));
const url='https://example.test/test';
const payload={url,from:'.feed',multiple:true,limit:1,tabId:4,changeOnlyMs:10000,fields:{marker:{selector:':self',attr:'role'}}};
test('change observation is bounded and target-specific',()=>{
 assert.ok(policy.validate('extract',payload));
 for(const opt of [{changeOnlyMs:15001},{changeOnlyMs:0},{tabId:undefined},{multiple:false},{from:'.feed,body'}])
  assert.throws(()=>policy.validate('extract',{...payload,...opt}));
 assert.throws(()=>policy.validate('snapshot',payload));
});
test('only a change, no page contents; release observer on timeout, page hide and navigation',async()=>{
 for(const cause of ['mutation','timeout','navigation','pagehide','detached']){
  const region={isConnected:true,textContent:'never export this'};
  let onChange,expire,leave,closed=0;
  const document={querySelectorAll:()=>[region],querySelector:()=>region};
  const window={addEventListener(_,fn){leave=fn},removeEventListener(){leave=null}};
  window.top=window;
  const location={href:url};
  const invoke=vm.runInNewContext(operation+'\npageOperation',{document,window,location,
   chrome:{runtime:{sendMessage:(_,cb)=>cb(url)}},
   MutationObserver:class{constructor(fn){onChange=fn}observe(node){assert.equal(node,region)}disconnect(){closed++}},
   setTimeout(f,ms){assert.equal(ms,10000);expire=f},clearTimeout(){expire=null}});
  const result=invoke({action:'extract',payload});
  await new Promise(setImmediate);
  if(cause==='navigation')location.href+='/elsewhere';
  if(cause==='detached')region.isConnected=false;
  if(cause==='timeout')expire();else if(cause==='pagehide')leave();else onChange();
  const value=await result;
  if(cause==='mutation'||cause==='timeout')assert.equal(value.change,cause==='timeout'?'idle':'changed');
  else assert.equal(value.error,'PAGE_CHANGED');
  assert.ok(!JSON.stringify(value).includes(region.textContent));
  assert.equal(closed,1);assert.equal(expire,null);assert.equal(leave,null);
 }
});
test('one pending change wait per tab, later ordinary actions do not enter the wait queue',async()=>{
 const sent=[];let release;
 const sourceWait=source.slice(source.indexOf('const pendingChangeWaits'),source.indexOf('async function chain()'));
 const run=vm.runInNewContext(sourceWait+'\ndispatchChangeWait',{handle:()=>new Promise(r=>{release=r}),
  fetchJSON:(_,path,__,body)=>sent.push([path,body.id,body.result.error]),fail:error=>({error}),withDeadline:p=>p});
 const first=run({payload,id:1},{},{});
 await run({payload,id:2},{},{});
 assert.deepEqual(sent,[['/result',2,'OBSERVER_BUSY']]);
 release({ok:true,change:'changed'});await first;
 assert.equal(sent.length,2);
 assert.match(source,/void dispatchChangeWait[\s\S]{0,130}continue;/);
});
