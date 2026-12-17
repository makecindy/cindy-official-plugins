// Run the production extension worker with a fake Chrome API and controllable clock/transport.
import fs from 'node:fs';
import vm from 'node:vm';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const P=require('../../my-browser/extension/policy.js');
const {assertSupported}=require('../../my-browser/extension/network-guard.js');
const source=fs.readFileSync(new URL('../../my-browser/extension/background.js',import.meta.url),'utf8');

export function harness(local={clientId:'fixture'},shared,options={}) {
  const tabs=shared?.tabs||new Map(),windows=shared?.windows||new Map([[1,{id:1,state:'normal'}]]),data=options.sessionData??{},calls=[];
  let next=10,nextWindow=500,clockOffset=0;
  const messageListeners=[];
  const state={closeOnCreate:false};
  const event=()=> {
    const listeners=new Set();
    return {addListener:fn=>listeners.add(fn),removeListener:fn=>listeners.delete(fn),emit(...args){for(const fn of listeners)fn(...args);}};
  };
  const chrome={permissions:{contains:async()=>false},action:{onClicked:{addListener(){}},setBadgeText:async()=>{},setBadgeBackgroundColor:async()=>{}},runtime:{id:'fixture',getURL:path=> 'chrome-extension://fixture/'+(path||''),getManifest:()=>({version:'0.4.74'}),onStartup:{addListener(){}},onInstalled:{addListener(){}},onMessage:{addListener(listener){messageListeners.push(listener);}}},
    storage:{local:{get:async key=>({[key]:structuredClone(local[key])}),set:async value=>Object.assign(local,structuredClone(value)),remove:async keys=>{for(const k of [].concat(keys))delete local[k];}},session:{get:async key=>({[key]:structuredClone(data[key])}),set:async value=>Object.assign(data,structuredClone(value))}},
    tabs:{onUpdated:options.updates?{addListener:fn=>options.updates.push(fn),removeListener(){}}:event(),get:async id=>{if(!tabs.has(id))throw new Error('No tab');return {...tabs.get(id)};},query:async q=>[...tabs.values()].filter(t=>!q?.windowId || t.windowId===q.windowId).map(t=>({...t})),
      create:async({url,windowId=1,active=false})=>{const t={id:next++,url,windowId,status:'complete',active};if(state.closeOnCreate)queueMicrotask(()=>tabs.delete(t.id));if(active)for(const o of tabs.values())if(o.windowId===windowId)o.active=false;tabs.set(t.id,t);calls.push(['tabs.create',{url,windowId,active}]);return {...t};},
      update:async(id,props)=>{calls.push(['tabs.update',id,props]);const t=tabs.get(id);if(props.active)for(const o of tabs.values())if(o.windowId===t.windowId)o.active=false;Object.assign(t,props);return {...t};},
      remove:async id=>{tabs.delete(id);calls.push(['tabs.remove',id]);chrome.tabs.onRemoved.emit(id);},
      captureVisibleTab:async(windowId,options)=>{calls.push(['capture',windowId,options]);return 'data:image/'+options.format+';base64,AAAA';},
      onActivated:event(),onRemoved:event(),onDetached:event(),onReplaced:event()},alarms:{create(){},onAlarm:{addListener(){}}},
    webNavigation:{onCommitted:event(),getFrame:async({tabId})=>({url:tabs.get(tabId)?.url,documentId:'doc-'+tabId})},
    windows:{create:async options=>{calls.push(['windows.create',options]);const w={id:nextWindow++,state:'normal'};windows.set(w.id,w);const t=await chrome.tabs.create({url:options.url,windowId:w.id,active:true});return {id:w.id,tabs:[t]};},
      get:async id=>{if(!windows.has(id))throw new Error('No window');return {...windows.get(id)};},getLastFocused:async()=>({id:1}),getAll:async()=>[...windows.values()].map(w=>({...w,focused:w.id===1})),update:async(id,props)=>{calls.push(['windows.update',id,props]);Object.assign(windows.get(id),props);return {};}}};
  const context={chrome,MyBrowserPolicy:P,MyBrowserNetwork:{create:()=>({assertSupported,isReady:async()=>true,document:async()=> 'doc'})},fetch:async()=>({ok:true,json:async()=>({ok:true,policy:P.defaults()})}),navigator:{userAgent:'Chrome/140'},URL,crypto:globalThis.crypto,TextEncoder,btoa,AbortController,
    Date:class extends Date {static now(){return Date.now()+clockOffset;}},
    // Timers fire at once by default; 'never' keeps idle timers and deadlines from firing.
    // 'manual' queues them in options.queue for the test to fire. 'keep-long' queues
    // only longer timers. 'transport' lets HTTP requests finish without waiting for badge expiry.
    setTimeout(fn,ms){
      if(options.timers==='transport'){
        const timer=setTimeout(fn,ms<1000?0:ms);
        if(ms>5000)timer.unref();
        return timer;
      }
      if(options.timers==='manual'){const t={fn,ms};options.queue.push(t);return t;}
      if(options.timers==='keep-long'&&ms>=1500){const t={fn,ms};options.queue?.push(t);return t;}
      if(options.timers!=='never')queueMicrotask(fn);
      return 0;
    },
    clearTimeout(t){if(options.timers==='transport')clearTimeout(t);const i=options.queue?.indexOf(t);if(i>=0)options.queue.splice(i,1);}};
  // The caller drives polling in protocol tests. Only disable the worker's self-starting loop.
  vm.runInNewContext(source.replace(/\nchain\(\);\s*$/,'')+'\nglobalThis.tabTest={handle,cleanup,setBridge(b){bridge=b;}};',context);
  const runJob=(job,policy=P.defaults(),target={base:'http://fixture',session:'fixture'})=>context.tabTest.handle(job,policy,target);
  const run=(action,payload,policy,extra={})=>runJob({id:'job',action,payload,...extra},policy);
  // A tab the user has open in their own window, behind the one they are looking at.
  if(!shared)tabs.set(1,{id:1,url:'https://example.test/user',windowId:1,status:'complete',active:true});
  if(!shared)tabs.set(2,{id:2,url:'https://example.test/behind',windowId:1,status:'complete',active:false});
  return {run,runJob,tabs,windows,calls,state,chrome,context,messageListeners,sessionData:data,cleanup:context.tabTest.cleanup,
    advance:ms=>{clockOffset+=ms;},move:(id,windowId)=>{tabs.get(id).windowId=windowId;chrome.tabs.onDetached.emit(id);},
    sendFromTab:async (message,id)=>{
      const reply=Promise.withResolvers();
      const sender={id:chrome.runtime.id,tab:await chrome.tabs.get(id)};
      if (!messageListeners.some(listener=>listener(message,sender,reply.resolve)===true)) throw new Error('No message handler');
      return reply.promise;
    }};
}
