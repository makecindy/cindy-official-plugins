// ego lite TaskSpace routing: the native host reports whether its verified parent is ego lite.
// On ego lite, Cindy's agent pages are created inside an agent-owned TaskSpace (through the
// bundled ego-browser CLI) and then driven with ordinary Chrome APIs. Other browsers must keep
// the existing minimized Cindy window behavior and never call the native host again after the
// one-time NOT_EGO_LITE answer.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const P=require('../my-browser/extension/policy.js');
const {assertSupported}=require('../my-browser/extension/network-guard.js');
const source=fs.readFileSync(new URL('../my-browser/extension/background.js',import.meta.url),'utf8');
const same=(actual,expected)=>assert.deepEqual(JSON.parse(JSON.stringify(actual)),expected);

function harness(mode='ego') {
  const tabs=new Map([[1,{id:1,url:'https://example.test/user',windowId:1,status:'complete',active:true}]]);
  const windows=new Map([[1,{id:1,state:'normal'}],[777,{id:777,state:'normal'}]]);
  const data={}, calls=[], nativeCalls=[];
  let nextTab=10, nextWindow=500, spaces=new Map(), activeTaskSpaceWindow=777;
  const state={mode};
  const event={addListener(){},removeListener(){}};
  const chrome={
    permissions:{contains:async()=>false,onAdded:event},
    action:{onClicked:{addListener(){}},setBadgeText:async()=>{},setBadgeBackgroundColor:async()=>{}},
    runtime:{id:'fixture',getURL:path=> 'chrome-extension://fixture/'+(path||''),getManifest:()=>({version:'0.4.78'}),onStartup:{addListener(){}},onInstalled:{addListener(){}},onMessage:{addListener(){}},
      sendNativeMessage:async(host,message)=>{
        nativeCalls.push([host,message]);
        if(state.mode==='chrome')return {ok:false,error:'NOT_EGO_LITE'};
        if(state.mode==='failed')return {ok:false,error:'EGO_HELPER_FAILED'};
        const name=message.egoTaskSpace?.name;
        if(!spaces.has(name)){spaces.set(name,{spaceId:spaces.size+9,windowId:700+spaces.size});}
        const space=spaces.get(name);
        activeTaskSpaceWindow=space.windowId;
        windows.set(space.windowId,{id:space.windowId,state:'normal'});
        const t={id:nextTab++,url:'chrome://newtab/',windowId:space.windowId,status:'complete',active:true};
        for(const o of tabs.values()) if(o.windowId===space.windowId) o.active=false;
        tabs.set(t.id,t);
        return {ok:true,spaceId:space.spaceId,name,created:t.id===10};
      }},
    storage:{local:{get:async key=>typeof key==='string'?{[key]:structuredClone(data['local:'+key])}:{clientId:'fixture'},set:async value=>{for(const [k,v] of Object.entries(value))data['local:'+k]=structuredClone(v);},remove:async keys=>{for(const k of [].concat(keys))delete data['local:'+k];}},
      session:{get:async key=>({[key]:structuredClone(data[key])}),set:async value=>Object.assign(data,structuredClone(value))}},
    tabs:{onUpdated:event,onActivated:event,onRemoved:event,onDetached:event,onReplaced:event,
      get:async id=>{if(!tabs.has(id))throw new Error('No tab');return {...tabs.get(id)};},
      query:async q=>[...tabs.values()].filter(t=>!q?.windowId||t.windowId===q.windowId).map(t=>({...t})),
      create:async({url,windowId=1,active=false})=>{const t={id:nextTab++,url,windowId,status:'complete',active};if(active)for(const o of tabs.values())if(o.windowId===windowId)o.active=false;tabs.set(t.id,t);calls.push(['tabs.create',{url,windowId,active}]);return {...t};},
      update:async(id,props)=>{calls.push(['tabs.update',id,props]);const t=tabs.get(id);if(!t)throw new Error('No tab');if(props.active)for(const o of tabs.values())if(o.windowId===t.windowId)o.active=false;Object.assign(t,props);return {...t};},
      remove:async id=>{tabs.delete(id);calls.push(['tabs.remove',id]);},
      sendMessage:async()=>{},
      captureVisibleTab:async()=> 'data:image/png;base64,AAAA'},
    webNavigation:{onCommitted:event,getFrame:async({tabId})=>({url:tabs.get(tabId)?.url,documentId:'doc-'+tabId})},
    alarms:{create(){},onAlarm:{addListener(){}}},
    windows:{create:async options=>{calls.push(['windows.create',options]);const w={id:nextWindow++,state:'normal'};windows.set(w.id,w);const t=await chrome.tabs.create({url:options.url,windowId:w.id,active:true});return {id:w.id,tabs:[t]};},
      get:async id=>{if(!windows.has(id))throw new Error('No window');return {...windows.get(id)};},
      getLastFocused:async()=>({id:1}),getAll:async()=>[...windows.values()].map(w=>({...w,focused:w.id===1})),
      update:async(id,props)=>{calls.push(['windows.update',id,props]);Object.assign(windows.get(id),props);return {};}}};
  const context={chrome,MyBrowserPolicy:P,MyBrowserNetwork:{create:()=>({assertSupported,isReady:async()=>true,document:async(tabId)=>'doc-'+tabId})},
    fetch:async()=>({ok:true,json:async()=>({ok:true,policy:P.defaults()})}),navigator:{userAgent:'Chrome/158'},URL,crypto:globalThis.crypto,TextEncoder,btoa,AbortController,setTimeout(fn,ms){if(ms>=500)return {cancelled:false};queueMicrotask(fn);return {cancelled:false};},clearTimeout(){}};
  vm.runInNewContext(source.replace(/\nchain\(\);\s*$/, '')+'\nglobalThis.tabTest={handle,ensureTab,egoTaskSpaceName,agentWindow};',context);
  const run=(action,payload,policy=P.defaults(),extra={})=>context.tabTest.handle({id:'job',action,payload,...extra},policy,{base:'http://fixture',session:'fixture'});
  return {run,tabs,windows,data,calls,nativeCalls,state,tabTest:context.tabTest};
}

test('ego lite opens agent pages in an owned TaskSpace instead of a normal user window', async () => {
  const h=harness('ego');
  const first=await h.run('open',{url:'https://example.test/a'},P.defaults(),{taskId:'task-123'});
  assert.equal(first.ok,true);
  assert.equal(first.window,700);
  assert.equal(first.url,'https://example.test/a');
  same(h.nativeCalls,[['com.makecindy.browser',{egoTaskSpace:{action:'openPage',name:'Cindy task-123'}}]]);
  assert.equal(h.calls.some(c=>c[0]==='windows.create'),false,'no ordinary Cindy window is created in ego lite');
  assert.equal(h.calls.filter(c=>c[0]==='tabs.update').length,1);
  same(h.calls.find(c=>c[0]==='tabs.update').slice(1),[10,{url:'https://example.test/a'}]);
  assert.equal(h.data['local:agentWindow'],700);
  assert.equal(h.tabs.get(1).active,true,'the user tab stays active');
  assert.equal(h.tabs.get(1).url,'https://example.test/user');

  const second=await h.run('open',{url:'https://example.test/b'},P.defaults(),{taskId:'task-123'});
  assert.equal(second.ok,true);
  assert.equal(second.window,700,'later pages of the same Cindy task keep using its TaskSpace');
  assert.equal(h.nativeCalls.length,2);
  assert.equal(h.nativeCalls[1][1].egoTaskSpace.name,'Cindy task-123');
  assert.equal(h.calls.some(c=>c[0]==='windows.create'),false);

  const other=await h.run('open',{url:'https://example.test/c'},P.defaults(),{taskId:'task-456'});
  assert.equal(other.ok,true);
  assert.equal(other.window,701,'a different Cindy task gets its own TaskSpace');
  assert.equal(h.nativeCalls[2][1].egoTaskSpace.name,'Cindy task-456');
  assert.equal(h.nativeCalls[2][1].egoTaskSpace.name==='Cindy task-123',false);
  const resized=await h.run('resize',{url:'https://example.test/a',tabId:first.tabId,width:800,height:600});
  assert.equal(resized.ok,true,'an earlier TaskSpace window stays recognized after another task opens its own');
});

test('ego TaskSpace is used when a read opens a new page too', async () => {
  const h=harness('ego');
  const tab=await h.tabTest.ensureTab('https://example.test/read',P.defaults(),'text',()=>{},'task-789');
  assert.equal(tab.windowId,700);
  assert.equal(tab.url,'https://example.test/read');
  same(h.nativeCalls,[['com.makecindy.browser',{egoTaskSpace:{action:'openPage',name:'Cindy task-789'}}]]);
  assert.equal(h.calls.some(c=>c[0]==='windows.create'),false);
});

test('Chrome and other browsers keep the minimized Cindy window after one NOT_EGO_LITE answer', async () => {
  const h=harness('chrome');
  const first=await h.run('open',{url:'https://example.test/a'});
  assert.equal(first.ok,true);
  assert.equal(h.nativeCalls.length,1);
  assert.equal(h.nativeCalls[0][1].egoTaskSpace.name,'Cindy browser');
  same(h.calls.find(c=>c[0]==='windows.create')[1],{url:'https://example.test/a',state:'minimized',focused:false,type:'normal'});
  await h.run('open',{url:'https://example.test/b'});
  assert.equal(h.nativeCalls.length,1,'the native host is not probed repeatedly in a non-ego browser');
  assert.equal(h.calls.filter(c=>c[0]==='windows.create').length,1);
});

test('a failed ego TaskSpace helper falls back to the normal Cindy window', async () => {
  const h=harness('failed');
  const opened=await h.run('open',{url:'https://example.test/a'});
  assert.equal(opened.ok,true);
  assert.equal(h.calls.some(c=>c[0]==='windows.create'),true);
  assert.equal(new URL(opened.url).pathname,'/a');
});

test('TaskSpace names are bounded and deterministic', () => {
  const h=harness('ego');
  assert.equal(h.tabTest.egoTaskSpaceName(undefined),'Cindy browser');
  assert.equal(h.tabTest.egoTaskSpaceName('task-123'),'Cindy task-123');
  assert.equal(h.tabTest.egoTaskSpaceName('x'.repeat(200)).length,80);
});
