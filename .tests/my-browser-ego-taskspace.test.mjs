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

function harness(mode='ego', initialLocal={}, failAfter=Infinity) {
  const tabs=new Map([[1,{id:1,url:'https://example.test/user',windowId:1,status:'complete',active:true}]]);
  const windows=new Map([[1,{id:1,state:'normal'}],[777,{id:777,state:'normal'}]]);
  const data={};
  for (const [key,value] of Object.entries(initialLocal)) data['local:'+key]=structuredClone(value);
  const calls=[], nativeCalls=[], groups=new Map();
  let nextTab=10, nextWindow=500, nextGroup=900, markerSeq=0, spaces=new Map();
  const state={mode};
  const event={addListener(){},removeListener(){}};
  const windowRemovers=[];
  const marker=()=>'about:blank#cindy-ego-'+(++markerSeq).toString(16).padStart(32,'0');
  const chrome={
    permissions:{contains:async()=>false,onAdded:event},
    action:{onClicked:{addListener(){}},setBadgeText:async()=>{},setBadgeBackgroundColor:async()=>{}},
    runtime:{id:'fixture',getURL:path=> 'chrome-extension://fixture/'+(path||''),getManifest:()=>({version:'0.4.78'}),onStartup:{addListener(){}},onInstalled:{addListener(){}},onMessage:{addListener(){}},
      sendNativeMessage:async(host,message)=>{
        nativeCalls.push([host,message]);
        if(state.mode==='chrome')return {ok:false,error:'NOT_EGO_LITE'};
        if(state.mode==='failed')return {ok:false,error:'EGO_HELPER_FAILED'};
        if(spaces.size>=failAfter)return {ok:false,error:'EGO_HELPER_FAILED'};
        const name=message.egoTaskSpace?.name;
        if(!spaces.has(name)){
          const index=spaces.size;
          spaces.set(name,{spaceId:index+9,windowId:700+index,created:true});
          windows.set(700+index,{id:700+index,state:'normal'});
        }
        const space=spaces.get(name);
        const token=marker();
        const isBad=state.mode==='bad-marker';
        const t={id:nextTab++,url:isBad?'chrome://newtab/':token,windowId:space.windowId,status:'complete',active:true};
        for(const o of tabs.values()) if(o.windowId===space.windowId) o.active=false;
        tabs.set(t.id,t);
        return {ok:true,spaceId:space.spaceId,name,created:space.created,marker:isBad?'about:blank#cindy-ego-bad':token};
      }},
    storage:{local:{get:async key=>typeof key==='string'?{[key]:structuredClone(data['local:'+key])}:{clientId:'fixture'},set:async value=>{for(const [k,v] of Object.entries(value))data['local:'+k]=structuredClone(v);},remove:async keys=>{for(const k of [].concat(keys))delete data['local:'+k];}},
      session:{get:async key=>({[key]:structuredClone(data[key])}),set:async value=>Object.assign(data,structuredClone(value))}},
    tabs:{onUpdated:event,onActivated:event,onRemoved:event,onDetached:event,onReplaced:event,
      get:async id=>{if(!tabs.has(id))throw new Error('No tab');return {...tabs.get(id)};},
      query:async q=>[...tabs.values()].filter(t=>!q?.windowId||t.windowId===q.windowId).map(t=>({...t})),
      create:async({url,windowId=1,active=false})=>{const t={id:nextTab++,url,windowId,status:'complete',active};if(active)for(const o of tabs.values())if(o.windowId===windowId)o.active=false;tabs.set(t.id,t);calls.push(['tabs.create',{url,windowId,active}]);return {...t};},
      update:async(id,props)=>{calls.push(['tabs.update',id,props]);const t=tabs.get(id);if(!t)throw new Error('No tab');if(props.active)for(const o of tabs.values())if(o.windowId===t.windowId)o.active=false;Object.assign(t,props);return {...t};},
      remove:async id=>{tabs.delete(id);calls.push(['tabs.remove',id]);},
      group:async({tabIds,groupId,createProperties})=>{
        calls.push(['tabs.group',{tabIds,groupId:groupId??null,createProperties}]);
        const id=groupId??++nextGroup;
        if(!groups.has(id))groups.set(id,{id,windowId:createProperties?.windowId??tabs.get(tabIds[0])?.windowId,color:'red',title:''});
        for(const tabId of tabIds){const t=tabs.get(tabId);if(t)t.groupId=id;}
        return id;
      },
      sendMessage:async()=>{},
      captureVisibleTab:async()=> 'data:image/png;base64,AAAA'},
    tabGroups:{query:async filter=>[...groups.values()].filter(g=>(!filter?.color||g.color===filter.color)&&(!filter?.windowId||g.windowId===filter.windowId)).map(g=>({...g})),
      get:async id=>{if(!groups.has(id))throw new Error('No group');return {...groups.get(id)};},
      update:async(id,props)=>{calls.push(['tabGroups.update',id,props]);const g=groups.get(id);if(!g)throw new Error('No group');Object.assign(g,props);return {...g};}},
    webNavigation:{onCommitted:event,getFrame:async({tabId})=>({url:tabs.get(tabId)?.url,documentId:'doc-'+tabId})},
    alarms:{create(){},onAlarm:{addListener(){}}},
    windows:{onRemoved:{addListener(fn){windowRemovers.push(fn);}},create:async options=>{calls.push(['windows.create',options]);const w={id:nextWindow++,state:'normal'};windows.set(w.id,w);const t=await chrome.tabs.create({url:options.url,windowId:w.id,active:true});return {id:w.id,tabs:[t]};},
      get:async id=>{if(!windows.has(id))throw new Error('No window');return {...windows.get(id)};},
      getLastFocused:async()=>({id:1}),getAll:async()=>[...windows.values()].map(w=>({...w,focused:w.id===1})),
      update:async(id,props)=>{calls.push(['windows.update',id,props]);Object.assign(windows.get(id),props);return {};}}};
  const context={chrome,MyBrowserPolicy:P,MyBrowserNetwork:{create:()=>({assertSupported,isReady:async()=>true,document:async(tabId)=>'doc-'+tabId})},
    fetch:async()=>({ok:true,json:async()=>({ok:true,policy:P.defaults()})}),navigator:{userAgent:'Chrome/158'},URL,crypto:globalThis.crypto,TextEncoder,btoa,AbortController,setTimeout(fn,ms){if(ms>=500)return {cancelled:false};queueMicrotask(fn);return {cancelled:false};},clearTimeout(){}};
  vm.runInNewContext(source.replace(/\nchain\(\);\s*$/, '')+'\nglobalThis.tabTest={handle,ensureTab,egoTaskSpaceName,agentWindow,userTookOver};',context);
  const run=(action,payload,policy=P.defaults(),extra={})=>context.tabTest.handle({id:'job',action,payload,...extra},policy,{base:'http://fixture',session:'fixture'});
  const addTab=({url='about:blank',windowId=777,active=false}={})=>{const t={id:nextTab++,url,windowId,status:'complete',active};if(active)for(const o of tabs.values())if(o.windowId===windowId)o.active=false;tabs.set(t.id,t);return t;};
  const removeWindow=id=>{windows.delete(id);for(const fn of windowRemovers)fn(id);};
  return {run,tabs,windows,data,calls,nativeCalls,state,tabTest:context.tabTest,addTab,removeWindow};
}

test('ego lite opens agent pages in an owned TaskSpace instead of a normal user window', async () => {
  const h=harness('ego');
  const first=await h.run('open',{url:'https://example.test/a'},P.defaults(),{taskId:'task-123'});
  assert.equal(first.ok,true);
  assert.equal(first.window,700);
  assert.equal(first.url,'https://example.test/a');
  same(h.nativeCalls,[['com.makecindy.browser',{egoTaskSpace:{action:'openPage',name:'Cindy task-123',allowEvict:true,protectedUrls:[]}}]]);
  assert.equal(h.calls.some(c=>c[0]==='windows.create'),false,'no ordinary Cindy window is created in ego lite');
  assert.equal(h.calls.filter(c=>c[0]==='tabs.update').length,1);
  same(h.calls.find(c=>c[0]==='tabs.update').slice(1),[10,{url:'https://example.test/a'}]);
  assert.equal(h.data['local:agentWindow'],undefined);
  same(h.data['local:agentTaskWindows'],[700]);
  assert.equal(h.calls.some(c=>c[0]==='tabs.group'),false,'TaskSpace pages stay out of a saved named tab group');
  assert.equal(h.calls.some(c=>c[0]==='tabGroups.update'),false);
  assert.equal(h.data['local:agentGroup'],undefined);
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
  same(h.data['local:agentTaskWindows'],[700,701]);
  const resized=await h.run('resize',{url:'https://example.test/a',tabId:first.tabId,width:800,height:600});
  assert.equal(resized.ok,true,'an earlier TaskSpace window stays recognized after another task opens its own');
});

test('ego TaskSpace is used when a read opens a new page too', async () => {
  const h=harness('ego');
  const tab=await h.tabTest.ensureTab('https://example.test/read',P.defaults(),'text',()=>{},'task-789');
  assert.equal(tab.windowId,700);
  assert.equal(tab.url,'https://example.test/read');
  same(h.nativeCalls,[['com.makecindy.browser',{egoTaskSpace:{action:'openPage',name:'Cindy task-789',allowEvict:true,protectedUrls:[]}}]]);
  assert.equal(h.calls.some(c=>c[0]==='windows.create'),false);
});

test('an exact TaskSpace marker keeps user blank tabs and active focus untouched', async () => {
  const h=harness('ego');
  const userBlank=h.addTab({url:'about:blank',windowId:777,active:true});
  const opened=await h.run('open',{url:'https://example.test/a'},P.defaults(),{taskId:'task-blank'});
  assert.equal(opened.ok,true);
  assert.equal(opened.window,700);
  assert.equal(h.tabs.get(userBlank.id).url,'about:blank');
  assert.equal(h.tabs.get(userBlank.id).active,true);
  const updates=h.calls.filter(c=>c[0]==='tabs.update');
  assert.equal(updates.length,1);
  assert.notEqual(updates[0][1],userBlank.id);
  assert.equal(h.tabs.get(updates[0][1]).windowId,700);
  same(h.data['local:agentTaskWindows'],[700]);
});

test('user-claimed TaskSpace pages are passed as protected URLs for budget eviction', async () => {
  const h=harness('ego');
  const claimed=await h.run('open',{url:'https://example.test/claimed'},P.defaults(),{taskId:'task-protect'});
  assert.equal(claimed.ok,true);
  await h.tabTest.userTookOver(claimed.tabId);
  await h.run('open',{url:'https://example.test/other'},P.defaults(),{taskId:'task-protect'});
  const payload=h.nativeCalls[1][1].egoTaskSpace;
  assert.equal(payload.allowEvict,true);
  same(payload.protectedUrls,['https://example.test/claimed']);
  assert.equal(payload.name,'Cindy task-protect');
});

test('an invalid TaskSpace marker falls back without touching a user blank tab', async () => {
  const h=harness('bad-marker');
  const userBlank=h.addTab({url:'about:blank',windowId:777,active:true});
  const opened=await h.run('open',{url:'https://example.test/a'},P.defaults(),{taskId:'task-bad'});
  assert.equal(opened.ok,true);
  assert.equal(opened.window,500,'falls back to the ordinary minimized Cindy window');
  assert.equal(h.tabs.get(opened.tabId).windowId,500);
  assert.equal(h.tabs.get(userBlank.id).url,'about:blank');
  assert.equal(h.tabs.get(userBlank.id).active,true);
});

test('TaskSpace window ids survive an extension reload and merge on later opens', async () => {
  const h=harness('ego',{agentTaskWindows:[650]});
  const opened=await h.run('open',{url:'https://example.test/a'},P.defaults(),{taskId:'task-reload'});
  assert.equal(opened.ok,true);
  assert.equal(opened.window,700);
  same(h.data['local:agentTaskWindows'],[650,700]);
  assert.equal(h.data['local:agentWindow'],undefined);
});

test('closing a TaskSpace window removes its persisted id', async () => {
  const h=harness('ego');
  const opened=await h.run('open',{url:'https://example.test/a'},P.defaults(),{taskId:'task-close'});
  assert.equal(opened.window,700);
  same(h.data['local:agentTaskWindows'],[700]);
  h.removeWindow(700);
  await new Promise(resolve=>setImmediate(resolve));
  same(h.data['local:agentTaskWindows'],[]);
});

test('a failed helper after a successful TaskSpace uses a separate ordinary window', async () => {
  const h=harness('ego',{},1);
  const first=await h.run('open',{url:'https://example.test/a'},P.defaults(),{taskId:'task-a'});
  assert.equal(first.ok,true);
  assert.equal(first.window,700);
  const second=await h.run('open',{url:'https://example.test/b'},P.defaults(),{taskId:'task-b'});
  assert.equal(second.ok,true);
  assert.equal(second.window,500,'fallback does not open task B inside task A TaskSpace window');
  assert.equal(h.tabs.get(second.tabId).windowId,500);
  assert.equal(h.data['local:agentWindow'],500);
  same(h.data['local:agentTaskWindows'],[700]);
  assert.equal(h.calls.some(c=>c[0]==='windows.create'),true);
});

test('Chrome and other browsers keep the minimized Cindy window after one NOT_EGO_LITE answer', async () => {
  const h=harness('chrome');
  const first=await h.run('open',{url:'https://example.test/a'});
  assert.equal(first.ok,true);
  assert.equal(h.nativeCalls.length,1);
  assert.equal(h.nativeCalls[0][1].egoTaskSpace.name,'Cindy browser');
  same(h.calls.find(c=>c[0]==='windows.create')[1],{url:'https://example.test/a',state:'minimized',focused:false,type:'normal'});
  assert.equal(h.calls.some(c=>c[0]==='tabs.group'),true,'ordinary Cindy window still uses its red tab group when permitted');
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
