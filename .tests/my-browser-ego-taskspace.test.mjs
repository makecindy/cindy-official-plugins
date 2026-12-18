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
  const calls=[], nativeCalls=[], groups=new Map(), activatedListeners=[];
  let nextTab=10, nextWindow=500, nextGroup=900, markerSeq=0, spaces=new Map();
  const state={mode};
  const event={addListener(){},removeListener(){}};
  const windowRemovers=[];
  const marker=()=>'about:blank#cindy-ego-'+(++markerSeq).toString(16).padStart(32,'0');
  const chrome={
    permissions:{contains:async()=>false,onAdded:event},
    action:{onClicked:{addListener(){}},setBadgeText:async()=>{},setBadgeBackgroundColor:async()=>{}},
    runtime:{id:'fixture',getURL:path=> 'chrome-extension://fixture/'+(path||''),getManifest:()=>({version:'0.4.79'}),onStartup:{addListener(){}},onInstalled:{addListener(){}},onMessage:{addListener(){}},
      sendNativeMessage:async(host,message)=>{
        nativeCalls.push([host,message]);
        const req=message.egoTaskSpace||{};
        if(state.mode==='chrome')return {ok:false,error:'NOT_EGO_LITE'};
        if(state.mode==='unverified')return {ok:false,error:'BROWSER_CALLER_UNVERIFIED'};
        if(state.mode==='failed')return {ok:false,error:'EGO_HELPER_FAILED'};
        if(req.action==='openPage'&&state.mode==='failed-marker')return {ok:false,error:'EGO_HELPER_FAILED',marker:marker()};
        if(req.action==='openPage'&&state.mode==='missing-marker')return {ok:true,spaceId:7,name:req.name,created:false,marker:marker()};
        if(req.action==='finish'){
          if(state.finishError)return {ok:false,error:'EGO_HELPER_FAILED'};
          if(state.finishSkipped)return {ok:true,finished:false,skipped:'untracked_tabs'};
          const space=spaces.get(req.name);
          if(!space)return {ok:true,finished:false};
          for(const [id,t] of tabs)if(t.windowId===space.windowId&&t.agentOpened)tabs.delete(id);
          spaces.delete(req.name);
          return {ok:true,finished:true,closedSpace:true};
        }
        if(req.action==='discardPage'){
          const space=spaces.get(req.name);
          if(!space)return {ok:true,discarded:false};
          let removed=false;
          for(const [id,t] of tabs)if(t.windowId===space.windowId&&t.url===req.marker){tabs.delete(id);removed=true;}
          if(removed&&![...tabs.values()].some(t=>t.windowId===space.windowId))spaces.delete(req.name);
          return {ok:true,discarded:removed};
        }
        if(spaces.size>=failAfter)return {ok:false,error:'EGO_HELPER_FAILED'};
        const name=req.name;
        if(!spaces.has(name)){
          const index=spaces.size;
          spaces.set(name,{spaceId:index+9,windowId:700+index,created:true});
          windows.set(700+index,{id:700+index,state:'normal'});
        }
        const space=spaces.get(name);
        const token=marker();
        const isBad=state.mode==='bad-marker';
        const t={id:nextTab++,url:isBad?'chrome://newtab/':token,windowId:space.windowId,status:'complete',active:true,agentOpened:true};
        for(const o of tabs.values()) if(o.windowId===space.windowId) o.active=false;
        tabs.set(t.id,t);
        if(state.emitOwnActivation)for(const fn of activatedListeners)fn({tabId:t.id,windowId:space.windowId});
        return {ok:true,spaceId:space.spaceId,name,created:space.created,marker:isBad?'about:blank#cindy-ego-bad':token};
      }},
    storage:{local:{get:async key=>typeof key==='string'?{[key]:structuredClone(data['local:'+key])}:{clientId:'fixture'},set:async value=>{for(const [k,v] of Object.entries(value))data['local:'+k]=structuredClone(v);},remove:async keys=>{for(const k of [].concat(keys))delete data['local:'+k];}},
      session:{get:async key=>({[key]:structuredClone(data[key])}),set:async value=>Object.assign(data,structuredClone(value))}},
    tabs:{onUpdated:event,onActivated:{addListener(fn){activatedListeners.push(fn);},removeListener(){}},onRemoved:event,onDetached:event,onReplaced:event,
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
  vm.runInNewContext(source.replace(/\nchain\(\);\s*$/, '')+'\nglobalThis.tabTest={handle,ensureTab,egoTaskSpaceName,agentWindow,userTookOver,cleanup,finishIdleEgoTaskSpaces,owned};',context);
  const run=(action,payload,policy=P.defaults(),extra={})=>context.tabTest.handle({id:'job',action,payload,...extra},policy,{base:'http://fixture',session:'fixture'});
  const addTab=({url='about:blank',windowId=777,active=false}={})=>{const t={id:nextTab++,url,windowId,status:'complete',active};if(active)for(const o of tabs.values())if(o.windowId===windowId)o.active=false;tabs.set(t.id,t);return t;};
  const removeWindow=id=>{windows.delete(id);for(const fn of windowRemovers)fn(id);};
  const activate=(tabId,windowId)=>{for(const fn of activatedListeners)fn({tabId,windowId});};
  return {run,tabs,windows,data,calls,nativeCalls,state,tabTest:context.tabTest,addTab,removeWindow,activate};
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

test('a TaskSpace page the user navigated is protected from budget eviction', async () => {
  const h = harness('ego');
  const first = await h.run('open', { url: 'https://example.test/a' }, P.defaults(), { taskId: 'task-navigated' });
  // Simulates typing a new address in the address bar: no content-script takeover event fires.
  h.tabs.get(first.tabId).url = 'https://example.test/user-typed';
  await h.run('open', { url: 'https://example.test/other' }, P.defaults(), { taskId: 'task-navigated' });
  const payload = h.nativeCalls.at(-1)[1].egoTaskSpace;
  assert.equal(payload.allowEvict, true);
  same(payload.protectedUrls, ['https://example.test/user-typed']);

  h.tabs.get(first.tabId).pendingUrl = 'https://example.test/still-loading';
  await h.run('open', { url: 'https://example.test/third' }, P.defaults(), { taskId: 'task-navigated' });
  const pendingPayload = h.nativeCalls.at(-1)[1].egoTaskSpace;
  assert.equal(pendingPayload.allowEvict, false, 'a page with a pending navigation is never evicted');
  same(pendingPayload.protectedUrls, []);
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

const ageOwned = (h, ms = 600001) => { for (const rec of h.tabTest.owned.values()) rec.used = Date.now() - ms; };
const nativeActions = h => h.nativeCalls.map(c => c[1].egoTaskSpace.action);

test('TaskSpace ownership is persisted on owned tab records', async () => {
  const h = harness('ego');
  await h.run('open', { url: 'https://example.test/a' }, P.defaults(), { taskId: 'task-123' });
  await h.run('open', { url: 'https://example.test/b' }, P.defaults(), { taskId: 'task-456' });
  const records = (h.data.ownedTabs || []).map(([, rec]) => rec);
  assert.equal(records.filter(rec => rec.taskSpace === 'Cindy task-123').length, 1);
  assert.equal(records.filter(rec => rec.taskSpace === 'Cindy task-456').length, 1);
});

test('idle cleanup finishes a whole TaskSpace with task.finish({keep:[]}) and forgets its pages', async () => {
  const h = harness('ego');
  await h.run('open', { url: 'https://example.test/a' }, P.defaults(), { taskId: 'task-idle' });
  await h.run('open', { url: 'https://example.test/b' }, P.defaults(), { taskId: 'task-idle' });
  await h.tabTest.cleanup();
  assert.equal(nativeActions(h).includes('finish'), false, 'fresh pages are not finished');
  ageOwned(h);
  await h.tabTest.cleanup();
  same(h.nativeCalls.filter(c => c[1].egoTaskSpace.action === 'finish'), [['com.makecindy.browser', { egoTaskSpace: { action: 'finish', name: 'Cindy task-idle', expectedUrls: ['https://example.test/a', 'https://example.test/b'] } }]]);
  assert.equal([...h.tabs.values()].some(t => t.windowId === 700), false);
  assert.equal((h.data.ownedTabs || []).some(([, rec]) => rec.taskSpace), false);
});

test('a TaskSpace with any claimed page is never finished by cleanup', async () => {
  const h = harness('ego');
  const claimed = await h.run('open', { url: 'https://example.test/claimed' }, P.defaults(), { taskId: 'task-claimed' });
  const other = await h.run('open', { url: 'https://example.test/other' }, P.defaults(), { taskId: 'task-claimed' });
  await h.tabTest.userTookOver(claimed.tabId);
  ageOwned(h);
  await h.tabTest.cleanup();
  assert.equal(nativeActions(h).includes('finish'), false);
  assert.equal(h.tabs.has(claimed.tabId), true);
  assert.equal(h.tabs.has(other.tabId), true);
  assert.equal(h.tabTest.owned.size, 2);
});

test('a focused or audible TaskSpace stays open until it is idle and quiet', async () => {
  const h = harness('ego');
  const opened = await h.run('open', { url: 'https://example.test/a' }, P.defaults(), { taskId: 'task-visible' });
  ageOwned(h);
  h.windows.get(700).focused = true;
  await h.tabTest.cleanup();
  assert.equal(nativeActions(h).includes('finish'), false, 'focused window is in use');
  h.windows.get(700).focused = false;
  h.tabs.get(opened.tabId).audible = true;
  await h.tabTest.cleanup();
  assert.equal(nativeActions(h).includes('finish'), false, 'audible playback is in use');
  h.tabs.get(opened.tabId).audible = false;
  await h.tabTest.cleanup();
  assert.equal(nativeActions(h).filter(a => a === 'finish').length, 1);
});

test('one recently used page keeps its whole TaskSpace alive', async () => {
  const h = harness('ego');
  await h.run('open', { url: 'https://example.test/old' }, P.defaults(), { taskId: 'task-mixed' });
  await h.run('open', { url: 'https://example.test/new' }, P.defaults(), { taskId: 'task-mixed' });
  const oldRec = [...h.tabTest.owned.values()].find(rec => rec.actualUrl === 'https://example.test/old');
  oldRec.used = Date.now() - 600001;
  await h.tabTest.cleanup();
  assert.equal(nativeActions(h).includes('finish'), false, 'a recent page is still active');
  ageOwned(h);
  await h.tabTest.cleanup();
  assert.equal(nativeActions(h).filter(a => a === 'finish').length, 1);
});

test('a skipped TaskSpace finish keeps its records and backs off', async () => {
  const h = harness('ego');
  await h.run('open', { url: 'https://example.test/a' }, P.defaults(), { taskId: 'task-untracked' });
  ageOwned(h);
  h.state.finishSkipped = true;
  await h.tabTest.cleanup();
  const finishes = h.nativeCalls.filter(c => c[1].egoTaskSpace.action === 'finish');
  assert.equal(finishes.length, 1);
  same(finishes[0][1].egoTaskSpace.expectedUrls, ['https://example.test/a']);
  assert.equal(h.tabTest.owned.size, 1, 'records survive a native skip');
  ageOwned(h);
  await h.tabTest.cleanup();
  assert.equal(h.nativeCalls.filter(c => c[1].egoTaskSpace.action === 'finish').length, 1, 'cooldown prevents repeated probes');
  assert.equal(h.tabTest.owned.size, 1);
});

test('a failed TaskSpace finish keeps its records and backs off before retrying', async () => {
  const h = harness('ego');
  h.state.finishError = true;
  await h.run('open', { url: 'https://example.test/a' }, P.defaults(), { taskId: 'task-retry' });
  ageOwned(h);
  await h.tabTest.cleanup();
  assert.equal(nativeActions(h).filter(a => a === 'finish').length, 1);
  assert.equal(h.tabTest.owned.size, 1);
  ageOwned(h);
  await h.tabTest.cleanup();
  assert.equal(nativeActions(h).filter(a => a === 'finish').length, 1, 'cooldown avoids spawning a helper on every poll');
});

test('an orphaned marker page is discarded when the extension never sees its tab', async () => {
  const h = harness('missing-marker');
  const opened = await h.run('open', { url: 'https://example.test/a' }, P.defaults(), { taskId: 'task-orphan' });
  assert.equal(opened.ok, true);
  assert.equal(opened.window, 500);
  const actions = h.nativeCalls.map(c => c[1].egoTaskSpace);
  assert.deepEqual(actions.map(a => a.action), ['openPage', 'discardPage']);
  assert.equal(actions[1].name, 'Cindy task-orphan');
  assert.match(actions[1].marker, /^about:blank#cindy-ego-[0-9a-f]{32}$/);
});

test('a helper failure that returns a marker also discards that exact marker page', async () => {
  const h = harness('failed-marker');
  const opened = await h.run('open', { url: 'https://example.test/a' }, P.defaults(), { taskId: 'task-failed-marker' });
  assert.equal(opened.ok, true);
  assert.equal(opened.window, 500);
  const actions = h.nativeCalls.map(c => c[1].egoTaskSpace);
  assert.deepEqual(actions.map(a => a.action), ['openPage', 'discardPage']);
  assert.match(actions[1].marker, /^about:blank#cindy-ego-[0-9a-f]{32}$/);
});

test('BROWSER_CALLER_UNVERIFIED disables TaskSpace after one answer', async () => {
  const h = harness('unverified');
  const first = await h.run('open', { url: 'https://example.test/a' });
  assert.equal(first.ok, true);
  assert.equal(first.window, 500);
  await h.run('open', { url: 'https://example.test/b' });
  assert.equal(h.nativeCalls.length, 1);
});

// Direct checks of the embedded ego-browser helper script against the documented public API.
const helperScript = fs.readFileSync(new URL('../my-browser/native-host/ego_taskspace.js', import.meta.url), 'utf8');
async function runHelperScript(request, world) {
  const outputs = [];
  await vm.runInNewContext(`(async () => {\n${helperScript}\n})()`, {
    __cindyRequest: request,
    console: { log: line => outputs.push(String(line)) },
    listTaskSpaces: world.listTaskSpaces || (async () => []),
    createTaskSpace: world.createTaskSpace,
    useTaskSpace: world.useTaskSpace,
  });
  assert.equal(outputs.length, 1);
  assert.match(outputs[0], /^CINDY_EGO_TASKSPACE /);
  return JSON.parse(outputs[0].slice('CINDY_EGO_TASKSPACE '.length));
}

test('TaskSpace helper creates a space and navigates its first page to the marker', async () => {
  const gotos = [];
  const calls = [];
  const page = label => {
    calls.push(['page', label]);
    return { goto: async url => { gotos.push(url); } };
  };
  const result = await runHelperScript({ action: 'openPage', name: 'Cindy task-new', marker: 'about:blank#cindy-ego-0123456789abcdef0123456789abcdef', allowEvict: true, protectedUrls: [] }, {
    createTaskSpace: async name => {
      calls.push(['createTaskSpace', name]);
      return { spaceId: 12, name, page };
    },
  });
  assert.deepEqual(result, { ok: true, spaceId: 12, name: 'Cindy task-new', created: true });
  assert.deepEqual(calls, [['createTaskSpace', 'Cindy task-new'], ['page', 'p1']]);
  assert.deepEqual(gotos, ['about:blank#cindy-ego-0123456789abcdef0123456789abcdef']);
});

test('TaskSpace helper reuses a raced agent-owned space and refuses user-owned ones', async () => {
  const marker = 'about:blank#cindy-ego-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const space = { id: 5, name: 'Cindy task-race', createdBy: 'agent', ownership: 'agent' };
  let listCalls = 0;
  const gotos = [], calls = [];
  const result = await runHelperScript({ action: 'openPage', name: space.name, marker, allowEvict: false, protectedUrls: [] }, {
    listTaskSpaces: async () => {
      listCalls++;
      return listCalls === 1 ? [] : [space];
    },
    createTaskSpace: async () => { calls.push('create'); throw new Error('EGO_TASK_SPACE_NAME_IN_USE'); },
    useTaskSpace: async id => {
      calls.push(['use', id]);
      return {
        spaceId: id, name: space.name,
        newPage: async () => ({ goto: async url => { gotos.push(url); } }),
      };
    },
  });
  assert.deepEqual(result, { ok: true, spaceId: 5, name: 'Cindy task-race', created: false });
  assert.deepEqual(calls, ['create', ['use', 5]]);
  assert.deepEqual(gotos, [marker]);

  let used = false;
  const refused = await runHelperScript({ action: 'openPage', name: 'Cindy task-user', marker, allowEvict: true, protectedUrls: [] }, {
    listTaskSpaces: async () => [{ id: 6, name: 'Cindy task-user', createdBy: 'user', ownership: 'user' }],
    useTaskSpace: async () => { used = true; },
  });
  assert.equal(refused.ok, false);
  assert.equal(refused.error, 'EGO_TASK_SPACE_UNAVAILABLE');
  assert.equal(used, false);
});

test('TaskSpace helper evicts only an unprotected inactive agent page on the official budget error', async () => {
  const marker = 'about:blank#cindy-ego-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
  const closed = [];
  let newPageCalls = 0;
  const pages = [];
  const gotos = [];
  const space = { id: 8, name: 'Cindy task-budget', createdBy: 'agent', ownership: 'agent' };
  const task = {
    spaceId: 8, name: space.name,
    newPage: async () => {
      newPageCalls++;
      if (newPageCalls === 1) throw Object.assign(new Error('Page budget reached (8/8) in space 8'), { code: 'EGO_PAGE_BUDGET_REACHED' });
      return { goto: async url => { gotos.push(url); } };
    },
    tabs: async () => [
      { url: 'https://protected.test/', openedBy: 'agent', active: false, page: { close: async () => closed.push('protected') } },
      { url: 'https://active.test/', openedBy: 'agent', active: true, page: { close: async () => closed.push('active') } },
      { url: 'https://user.test/', openedBy: 'unknown', active: false, page: { close: async () => closed.push('user') } },
      { url: 'https://victim.test/', openedBy: 'agent', active: false, page: { close: async () => closed.push('victim') } },
      { url: 'https://other.test/', openedBy: 'agent', active: false, page: { close: async () => closed.push('other') } },
    ],
    finish: async () => ({ closedSpace: true }),
  };
  const result = await runHelperScript({ action: 'openPage', name: space.name, marker, allowEvict: true, protectedUrls: ['https://protected.test/', 'https://user.test/'] }, {
    listTaskSpaces: async () => [space],
    useTaskSpace: async () => task,
  });
  assert.deepEqual(result, { ok: true, spaceId: 8, name: space.name, created: false });
  assert.deepEqual(closed, ['victim'], 'protected, active, user, and later agent pages are left alone');
  assert.equal(newPageCalls, 2);
  assert.deepEqual(gotos, [marker]);

  closed.length = 0;
  newPageCalls = 0;
  const noVictim = await runHelperScript({ action: 'openPage', name: space.name, marker, allowEvict: true, protectedUrls: ['https://protected.test/', 'https://victim.test/', 'https://other.test/', 'https://active.test/', 'https://user.test/'] }, {
    listTaskSpaces: async () => [space],
    useTaskSpace: async () => task,
  });
  assert.equal(noVictim.ok, false);
  assert.deepEqual(closed, []);
  assert.equal(newPageCalls, 1);
});

test('TaskSpace helper finish refuses to close pages outside the live ledger', async () => {
  const space = { id: 9, name: 'Cindy task-untracked', createdBy: 'agent', ownership: 'agent' };
  const events = [];
  const taskWith = tabs => ({
    spaceId: 9, name: space.name,
    finish: async options => { events.push(['finish', options]); return { closedSpace: true }; },
    tabs: async () => tabs,
  });
  let current = taskWith([
    { label: 'p1', url: 'https://old.test/', openedBy: 'agent' },
    { label: 'p2', url: 'https://new.test/', openedBy: 'agent' },
  ]);
  const world = { listTaskSpaces: async () => [space], useTaskSpace: async () => current };
  let result = await runHelperScript({ action: 'finish', name: space.name, expectedUrls: ['https://new.test/'] }, world);
  assert.deepEqual(result, { ok: true, finished: false, skipped: 'untracked_tabs' }, 'a legacy page outside the ledger blocks finish');
  assert.equal(events.length, 0, 'task.finish is not called when any agent page is untracked');

  current = taskWith([
    { label: 'p1', url: 'https://same.test/', openedBy: 'agent' },
    { label: 'p2', url: 'https://same.test/', openedBy: 'agent' },
  ]);
  result = await runHelperScript({ action: 'finish', name: space.name, expectedUrls: ['https://same.test/'] }, world);
  assert.deepEqual(result, { ok: true, finished: false, skipped: 'untracked_tabs' }, 'duplicate URLs are compared by count');
  assert.equal(events.length, 0);
  result = await runHelperScript({ action: 'finish', name: space.name, expectedUrls: ['https://same.test/', 'https://same.test/'] }, world);
  assert.deepEqual(result, { ok: true, finished: true, closedSpace: true });
  assert.equal(events.length, 1);

  events.length = 0;
  current = taskWith([
    { label: 'p2', url: 'https://new.test/', openedBy: 'agent' },
    { url: 'https://user.test/', openedBy: 'user', page: { close: async () => {} } },
    { url: 'about:blank', openedBy: 'agent', page: { close: async () => {} } },
  ]);
  result = await runHelperScript({ action: 'finish', name: space.name, expectedUrls: ['https://new.test/'] }, world);
  assert.deepEqual(result, { ok: true, finished: true, closedSpace: true }, 'user and unmanaged anchor tabs do not block finish');
});

test('TaskSpace helper finish and discard use task.finish and Page.close safely', async () => {
  const space = { id: 9, name: 'Cindy task-end', createdBy: 'agent', ownership: 'agent' };
  const marker = 'about:blank#cindy-ego-cccccccccccccccccccccccccccccccc';
  const events = [];
  const taskWith = tabs => ({
    spaceId: 9, name: space.name,
    finish: async options => { events.push(['finish', options]); return { closedSpace: true }; },
    tabs: async () => tabs,
  });
  let current = taskWith([]);
  const world = {
    listTaskSpaces: async () => [space],
    useTaskSpace: async () => current,
  };
  let result = await runHelperScript({ action: 'finish', name: space.name }, world);
  assert.deepEqual(result, { ok: true, finished: true, closedSpace: true });
  same(events, [['finish', { keep: [] }]]);

  const closed = [];
  current = taskWith([
    { url: marker, openedBy: 'agent', page: { close: async () => closed.push('marker') } },
    { url: 'https://user.test/', openedBy: 'unknown', page: { close: async () => closed.push('user') } },
  ]);
  result = await runHelperScript({ action: 'discardPage', name: space.name, marker }, world);
  assert.deepEqual(result, { ok: true, discarded: true });
  assert.deepEqual(closed, ['marker']);

  events.length = 0;
  current = taskWith([{ url: marker, openedBy: 'agent', page: { close: async () => { throw Error('must finish instead'); } } }]);
  result = await runHelperScript({ action: 'discardPage', name: space.name, marker }, world);
  assert.deepEqual(result, { ok: true, discarded: true });
  same(events, [['finish', { keep: [] }]]);

  current = taskWith([{ url: 'https://user.test/', openedBy: 'unknown', page: { close: async () => {} } }]);
  result = await runHelperScript({ action: 'discardPage', name: space.name, marker }, world);
  assert.deepEqual(result, { ok: true, discarded: false });

  const nonAgent = await runHelperScript({ action: 'finish', name: 'Cindy task-user' }, {
    listTaskSpaces: async () => [{ id: 10, name: 'Cindy task-user', createdBy: 'user', ownership: 'user' }],
    useTaskSpace: async () => { throw new Error('must not use a user-owned space'); },
  });
  assert.deepEqual(nonAgent, { ok: true, finished: false });
});

test('the agent opening its own TaskSpace page does not mark it as user-claimed', async () => {
  const h = harness('ego');
  h.state.emitOwnActivation = true;
  await h.run('open', { url: 'https://example.test/a' }, P.defaults(), { taskId: 'task-own-activation' });
  await new Promise(resolve => setImmediate(resolve));
  const rec = [...h.tabTest.owned.values()][0];
  assert.equal(rec.claimed, false);
  ageOwned(h);
  await h.tabTest.cleanup();
  assert.equal(nativeActions(h).filter(a => a === 'finish').length, 1);
});

test('user switching tabs in a TaskSpace window claims the page and keeps the space open', async () => {
  const h = harness('ego');
  await h.run('open', { url: 'https://example.test/a' }, P.defaults(), { taskId: 'task-switch' });
  const second = await h.run('open', { url: 'https://example.test/b' }, P.defaults(), { taskId: 'task-switch' });
  h.activate(second.tabId, 700);
  await new Promise(resolve => setImmediate(resolve));
  ageOwned(h);
  await h.tabTest.cleanup();
  assert.equal(nativeActions(h).includes('finish'), false);
  assert.equal(h.tabs.has(second.tabId), true);
});

test('a TaskSpace page navigated away from what the agent loaded is not finished', async () => {
  const h = harness('ego');
  const opened = await h.run('open', { url: 'https://example.test/a' }, P.defaults(), { taskId: 'task-nav' });
  ageOwned(h);
  h.tabs.get(opened.tabId).url = 'https://example.test/user-navigated';
  await h.tabTest.cleanup();
  assert.equal(nativeActions(h).includes('finish'), false);
  assert.equal(h.tabs.has(opened.tabId), true);
  assert.equal(h.tabTest.owned.size, 1);
});
