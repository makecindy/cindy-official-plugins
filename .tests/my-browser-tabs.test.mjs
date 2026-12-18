import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const P=require('../my-browser/extension/policy.js');
const {assertSupported}=require('../my-browser/extension/network-guard.js');
const source=fs.readFileSync(new URL('../my-browser/extension/background.js',import.meta.url),'utf8');
function harness(documentReason=()=>'NAVIGATION_UNOBSERVED') {
  const tabs=new Map(),data={};let clock=0,next=1,creates=0,activate,removed;
  const state={redirect:false,loading:false,removeFails:false,domReady:false,completeAt:Infinity};
  const chrome={action:{onClicked:{addListener(){}}},runtime:{getURL:()=> 'chrome-extension://fixture/',getManifest:()=>({version:'0.3.1'}),onStartup:{addListener(){}},onInstalled:{addListener(){}},onMessage:{addListener(){}}},
    storage:{local:{get:async key=>typeof key==='string'?{[key]:data['local:'+key]}:{clientId:'fixture'},set:async v=>{for(const [k,val] of Object.entries(v))data['local:'+k]=val;},remove:async keys=>{for(const k of [].concat(keys))delete data['local:'+k];}},session:{get:async key=>({[key]:structuredClone(data[key])}),set:async value=>Object.assign(data,structuredClone(value))}},
    tabs:{get:async id=>{if(!tabs.has(id))throw new Error('No tab');if(clock>=state.completeAt)tabs.get(id).status='complete';return {...tabs.get(id)};},query:async()=>[...tabs.values()].map(t=>({...t})),
      create:async({url,windowId})=>{creates++;const t={id:next++,windowId:windowId??500,url:state.redirect?'https://example.test/redirected':url,status:state.loading?'loading':'complete',active:false};tabs.set(t.id,t);return {...t};},
      remove:async id=>{if(state.removeFails)throw new Error('Browser refused');tabs.delete(id);removed(id);},
      onActivated:{addListener(fn){activate=fn;}},onRemoved:{addListener(fn){removed=fn;}}},alarms:{create(){},onAlarm:{addListener(){}}},
    // Agent pages open in Cindy's own background window (one window, created on first need).
    windows:{create:async({url})=>{const t=await chrome.tabs.create({url});return {id:500,tabs:[t]};},get:async id=>{if(id!==500)throw new Error('No window');return {id,state:'normal'};},update:async()=>({})}};
  const context={chrome,MyBrowserPolicy:P,MyBrowserNetwork:{create:()=>({assertSupported,isReady:async()=>state.domReady,document:async id=>{throw Object.assign(new Error('ADDRESS_UNVERIFIED'),{reason:documentReason(id)});}})},fetch:async()=>({ok:true,json:async()=>({policy:P.defaults()})}),navigator:{userAgent:'Chrome/140'},URL,crypto:globalThis.crypto,TextEncoder,btoa,AbortController,
    Date:class extends Date{static now(){return clock;}},setTimeout(fn,ms){const t={cancelled:false};if(ms<1000){clock+=ms;queueMicrotask(()=>{if(!t.cancelled)fn();});}else setImmediate(()=>{if(!t.cancelled){clock+=ms;fn();}});return t;},clearTimeout(t){if(t)t.cancelled=true;}};
  // Disable only the network bootstrap; execute the actual production tab manager, not a copied implementation.
  vm.runInNewContext(source.replace(/\nchain\(\);\s*$/,'')+'\nglobalThis.tabTest={ensureTab,owned,cleanup,handle,videoIdentity,setJob:value=>{pageJobActive=value;}};',context);
  return {cleanup:context.tabTest.cleanup,renew:()=>{for(const rec of context.tabTest.owned.values())rec.used=clock;},setJob:context.tabTest.setJob,advance:ms=>{clock+=ms;},deferGet:()=>{const original=chrome.tabs.get;let release;chrome.tabs.get=async id=>{const tab=await original(id);await new Promise(r=>{release=r;});return tab;};return ()=>release();},deferQuery:()=>{const original=chrome.tabs.query;let release;chrome.tabs.query=async args=>{const result=await original(args);await new Promise(r=>{release=r;});return result;};return ()=>release();},list:args=>context.tabTest.handle({action:'tabs',payload:args},P.defaults(),{}),handle:url=>context.tabTest.handle({action:'text',payload:{url}},P.defaults(),{base:'http://fixture',session:'fixture'}),run:(action,payload)=>context.tabTest.handle({action,payload},P.defaults(),{base:'http://fixture',session:'fixture'}),state,tabs,data,creates:()=>creates,videoIdentity:context.tabTest.videoIdentity,read:url=>context.tabTest.ensureTab(url,P.normalizePolicy({read:{block:[]},interact:{allow:[],block:[]}}), 'text'),focus:async id=>{activate({tabId:id});await Promise.resolve();await Promise.resolve();}};
}
test('redirected load timeout retains one tab across repeated reads and later readiness',async()=>{
  const h=harness();h.state.redirect=true;h.state.loading=true;
  for(let i=0;i<5;i++)await assert.rejects(h.read('https://example.test/start'),/PAGE_LOAD_TIMEOUT/);
  assert.equal(h.creates(),1);h.tabs.get(1).status='complete';
  assert.equal((await h.read('https://example.test/start')).id,1);assert.equal(h.creates(),1);
});
test('user focus does not discard the requested-URL alias of a redirected tab',async()=>{
  const h=harness();h.state.redirect=true;await h.read('https://example.test/start');await h.focus(1);
  for(let i=0;i<5;i++)assert.equal((await h.read('https://example.test/start')).id,1);
  assert.equal(h.creates(),1);
});
test('a navigated tab produces PAGE_CHANGED rather than a stream of replacements',async()=>{
  const h=harness();await h.read('https://example.test/start');h.tabs.get(1).url='https://example.test/elsewhere';
  for(let i=0;i<5;i++)await assert.rejects(h.read('https://example.test/start'),/PAGE_CHANGED/);
  assert.equal(h.creates(),1);
});
// No fixed tab limit, like Cindy's own browser: idle tabs Cindy opened are closed after 10 minutes instead.
test('reads of new addresses keep opening tabs past the old twelve-tab limit',async()=>{
  const h=harness();for(let i=0;i<15;i++)await h.read('https://example.test/'+i);
  assert.equal(h.creates(),15);
});
test('canonical URLs and already-open user tabs are reused without creating a replacement',async()=>{
  const h=harness();await h.read('https://example.test');await h.read('https://example.test/');assert.equal(h.creates(),1);
  h.tabs.set(99,{id:99,url:'https://example.test/user',active:true,status:'complete'});
  await h.read('https://example.test/user');h.tabs.get(99).url='https://example.test/moved';
  await assert.rejects(h.read('https://example.test/user'),/PAGE_CHANGED/);assert.equal(h.creates(),1);
});
test('video resume stores a one-way URL marker instead of credentials',async()=>{
  const h=harness(),url='https://video.example/watch?v=abc&access_token=secret-token-value#sig=fragment-secret';
  const marker=await h.videoIdentity(url),same=await h.videoIdentity(url),changed=await h.videoIdentity(url.replace('secret-token-value','rotated-token-value'));
  assert.match(marker,/^sha256:[A-Za-z0-9_-]+$/);
  assert.equal(marker,same);
  assert.notEqual(marker,changed);
  assert.equal(marker.includes('secret-token-value'),false);
  assert.equal(marker.includes('access_token'),false);
});

test('read failure reflects whether this invocation started navigation',async()=>{
  const loading=harness();loading.state.loading=true;
  const timeout=await loading.handle('https://example.test/start');
  assert.equal(timeout.error,'PAGE_LOAD_TIMEOUT');assert.equal(timeout.execution,'unknown');
  assert.equal(loading.creates(),1);
  const guarded=harness();
  const denied=await guarded.handle('https://example.test/start');
  assert.equal(denied.error,'ADDRESS_UNVERIFIED');assert.equal(denied.execution,'unknown');
  const reused=await guarded.handle('https://example.test/start');
  assert.equal(reused.error,'ADDRESS_UNVERIFIED');assert.equal(reused.execution,'not_executed');
  assert.equal(guarded.creates(),1);
});

test('restricted store pages fail without opening a replacement tab',async()=>{
  const h=harness();const result=await h.handle('https://chrome.google.com/webstore/devconsole/example/edit');
  assert.equal(result.error,'BROWSER_PAGE_RESTRICTED');assert.equal(result.execution,'not_executed');assert.equal(h.creates(),0);
  const other=await h.handle('https://example.test/');assert.equal(other.reason,'NAVIGATION_UNOBSERVED');
});

test('host tab search retains document failures and does not call filtered rows truncation',async()=>{
  const h=harness();h.tabs.set(7,{id:7,url:'https://example.test/path?token=secret',status:'complete',title:'Private title'});
  const result=await h.list({host:'example.test'});
  assert.equal(result.tabs.length,1);assert.equal(result.truncated,false);
  assert.equal(result.tabs[0].reason,'NAVIGATION_UNOBSERVED');assert.equal(result.tabs[0].status,'complete');
  assert.equal(result.tabs[0].url,undefined);assert.equal(result.tabs[0].title,undefined);
  h.tabs.set(8,{id:8,url:'https://example.test/other',status:'loading'});
  assert.equal((await h.list({host:'example.test',limit:1})).truncated,true);
});
test('slow page and DOM-ready subresource load recover within the same tab',async()=>{
  const slow=harness();slow.state.loading=true;slow.state.completeAt=18000;
  assert.equal((await slow.read('https://example.test/')).id,1);assert.equal(slow.creates(),1);
  const dom=harness();dom.state.loading=true;dom.state.domReady=true;
  assert.equal((await dom.read('https://example.test/')).id,1);assert.equal(dom.creates(),1);
});


test('host searches exclude DNS-local tabs but retain allowed-site diagnostics',async()=>{
  const h=harness(id=>id===8?'LOCAL_ADDRESS':'DOCUMENT_UNAVAILABLE');
  h.tabs.set(7,{id:7,url:'https://example.test/public',status:'complete'});
  h.tabs.set(8,{id:8,url:'https://example.test/private?token=secret',title:'Private title',status:'complete'});
  const filtered=await h.list({host:'example.test',limit:1});
  assert.deepEqual(Array.from(filtered.tabs,t=>t.id),[7]);
  assert.equal(filtered.tabs[0].reason,'DOCUMENT_UNAVAILABLE');
  assert.equal(filtered.truncated,false,'excluded local rows do not consume the limit');
  h.tabs.delete(7);
  assert.equal((await h.list({host:'example.test'})).tabs.length,0);
  const all=await h.list({});
  assert.equal(all.tabs.length,1);
  assert.equal(all.tabs[0].reason,'LOCAL_ADDRESS');
  assert.equal(all.tabs[0].redacted,true);
  assert.equal(all.tabs[0].title,undefined);
  assert.equal(all.tabs[0].url,undefined);
});

for (const changed of ['job', 'renewed']) test('idle cleanup rechecks '+changed+' after a delayed Chrome response', async () => {
  const h = harness(); await h.read('https://example.test/idle'); h.advance(600001);
  const release = h.deferGet(), pending = h.cleanup();
  for (let i=0;i<8;i++) await Promise.resolve();
  if (changed === 'job') h.setJob(true); else h.renew();
  release(); await pending;
  assert.equal(h.tabs.size, 1, 'a tab used by a new job is not closed by stale cleanup');
});

for (const changed of ['job', 'renewed', 'claimed']) test('idle cleanup preserves a reused page after the last-tab query: '+changed, async () => {
  const h = harness(); await h.read('https://example.test/idle'); h.advance(600001);
  const release = h.deferQuery(), pending = h.cleanup();
  for (let i=0;i<12;i++) await Promise.resolve();
  if (changed === 'job') h.setJob(true);
  else if (changed === 'renewed') h.renew();
  else { h.tabs.get(1).active = true; await h.focus(1); }
  release(); await pending;
  assert.equal(h.tabs.size, 1, 'a reused page remains open and no blank placeholder is left behind');
  assert.equal(h.tabs.get(1).url, 'https://example.test/idle');
});

// Regression: closing the last remaining browser tab dropped macOS Chrome to 0 windows,
// triggering DestroyProfileOnBrowserClose (killing the extension mid-job and wiping session cookies).
test('closing the last tab keeps a blank placeholder window and retires it on the next open', async () => {
  const h = harness();
  const opened = await h.run('open', { url: 'https://example.test/console' });
  assert.equal(opened.ok, true);
  assert.equal(h.tabs.size, 1);

  const closed = await h.run('close', { url: 'https://example.test/console', tabId: opened.tabId });
  assert.equal(closed.ok, true);
  assert.equal(h.tabs.has(opened.tabId), false, 'target tab is removed');
  assert.equal(h.tabs.size, 1, 'one placeholder tab remains so Chrome keeps its window/Profile');
  const [placeholder] = [...h.tabs.values()];
  assert.equal(placeholder.url, 'about:blank');
  assert.equal((await h.list({})).tabs.length, 0, 'about:blank placeholder stays hidden from tabs');

  // Opening a new page in Cindy window retires the untouched about:blank placeholder.
  const next = await h.run('open', { url: 'https://example.test/next' });
  assert.equal(next.ok, true);
  assert.equal(h.tabs.has(placeholder.id), false, 'untouched placeholder is cleaned up on next open');
  assert.equal(h.tabs.size, 1);

  // When another normal tab exists, close removes the target directly without any placeholder.
  const second = await h.run('open', { url: 'https://example.test/second' });
  assert.equal(h.tabs.size, 2);
  const closedSecond = await h.run('close', { url: 'https://example.test/second', tabId: second.tabId });
  assert.equal(closedSecond.ok, true);
  assert.equal(h.tabs.size, 1);
  assert.equal([...h.tabs.values()][0].id, next.tabId);
});

test('idle cleanup keeps a placeholder tab instead of closing the last browser window', async () => {
  const h = harness();
  await h.read('https://example.test/idle-only');
  h.advance(600001);
  await h.cleanup();
  assert.equal(h.tabs.size, 1);
  assert.equal([...h.tabs.values()][0].url, 'about:blank');
});

test('opening a page preserves a keep-alive tab that has begun navigating', async () => {
  const h = harness();
  const first = await h.run('open', {url:'https://example.test/first'});
  await h.run('close', {url:'https://example.test/first', tabId:first.tabId});
  const placeholder = [...h.tabs.values()][0];
  placeholder.pendingUrl = 'https://example.test/user';
  await h.run('open', {url:'https://example.test/next'});
  assert.equal(h.tabs.get(placeholder.id)?.pendingUrl, 'https://example.test/user');
});

// Issue #481: idle cleanup reclaims active tabs in Cindy's minimized window, ungroups
// keep-alive placeholders, reuses existing red automation groups, and adopts restored
// Cindy-only windows after Chrome restarts instead of leaking/accumulating red groups.
test('idle cleanup reclaims its own tabs but preserves restored tabs in a reused window', async () => {
  const tabs = new Map(), windows = new Map(), groups = new Map(), data = {}, ungrouped = [];
  let clock = 0, nextTab = 1, nextGroup = 80;
  const startups = [];
  const chrome = {
    action: { onClicked: { addListener() {} }, setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
    permissions: { contains: async () => true },
    runtime: { getURL: () => 'chrome-extension://fixture/', getManifest: () => ({ version: '0.4.75' }), onStartup: { addListener(fn) { startups.push(fn); } }, onInstalled: { addListener() {} }, onMessage: { addListener() {} } },
    storage: {
      local: { get: async key => typeof key === 'string' ? { [key]: data['local:' + key] } : { clientId: 'fixture' }, set: async v => { for (const [k, val] of Object.entries(v)) data['local:' + k] = val; }, remove: async keys => { for (const k of [].concat(keys)) delete data['local:' + k]; } },
      session: { get: async key => ({ [key]: structuredClone(data[key]) }), set: async value => Object.assign(data, structuredClone(value)) },
    },
    tabs: {
      get: async id => { if (!tabs.has(id)) throw new Error('No tab'); return { ...tabs.get(id) }; },
      query: async q => [...tabs.values()].filter(t => (!q?.windowId || t.windowId === q.windowId) && (!q?.groupId || t.groupId === q.groupId)).map(t => ({ ...t })),
      create: async ({ url, windowId = 500, active = false }) => { const t = { id: nextTab++, windowId, url, status: 'complete', active, groupId: url === 'about:blank' ? 80 : -1 }; if (active) for (const o of tabs.values()) if (o.windowId === windowId) o.active = false; tabs.set(t.id, t); return { ...t }; },
      remove: async id => { tabs.delete(id); },
      group: async ({ tabIds, groupId }) => { const gid = groupId ?? nextGroup++; if (!groups.has(gid)) groups.set(gid, { id: gid, windowId: tabs.get(tabIds[0]).windowId, color: 'red', title: 'Cindy automation' }); for (const id of tabIds) tabs.get(id).groupId = gid; return gid; },
      ungroup: async id => { ungrouped.push(id); if (tabs.has(id)) tabs.get(id).groupId = -1; },
      onActivated: { addListener() {} }, onRemoved: { addListener() {} },
    },
    tabGroups: {
      query: async q => [...groups.values()].filter(g => (!q?.windowId || g.windowId === q.windowId) && (!q?.color || g.color === q.color)).map(g => ({ ...g })),
      update: async (id, props) => { Object.assign(groups.get(id), props); return { ...groups.get(id) }; },
    },
    alarms: { create() {}, onAlarm: { addListener() {} } },
    windows: {
      create: async ({ url, state }) => { const w = { id: 500, state: state || 'minimized' }; windows.set(w.id, w); const t = await chrome.tabs.create({ url, windowId: w.id, active: true }); return { id: w.id, tabs: [t] }; },
      get: async id => { if (!windows.has(id)) throw new Error('No window'); return { ...windows.get(id) }; },
      getAll: async () => [...windows.values()].map(w => ({ ...w })),
      update: async (id, props) => { Object.assign(windows.get(id), props); return {}; },
    },
  };
  const context = {
    chrome, MyBrowserPolicy: P, MyBrowserNetwork: { create: () => ({ assertSupported, isReady: async () => true, document: async () => 'doc' }) },
    fetch: async () => ({ ok: true, json: async () => ({ policy: P.defaults() }) }), navigator: { userAgent: 'Chrome/140' }, URL, crypto: globalThis.crypto, TextEncoder, btoa, AbortController,
    Date: class extends Date { static now() { return clock; } },
    setTimeout(fn, ms) { const t = { cancelled: false }; if (ms < 1000) { clock += ms; queueMicrotask(() => { if (!t.cancelled) fn(); }); } else setImmediate(() => { if (!t.cancelled) { clock += ms; fn(); } }); return t; },
    clearTimeout(t) { if (t) t.cancelled = true; },
  };
  vm.runInNewContext(source.replace(/\nchain\(\);\s*$/, '') + '\nglobalThis.tabTest={cleanup,handle,agentWindow,ensureTab};', context);
  const run = (action, payload) => context.tabTest.handle({ action, payload }, P.defaults(), { base: 'http://fixture', session: 'fixture' });

  // Open two tabs in Cindy's minimized window; both land in the single red automation group.
  const first = await run('open', { url: 'https://example.test/one' });
  const second = await run('open', { url: 'https://example.test/two' });
  assert.equal(groups.size, 1);
  assert.equal(tabs.get(first.tabId).groupId, tabs.get(second.tabId).groupId);

  // While the window is visible (normal), the active tab is protected from idle cleanup.
  windows.get(500).state = 'normal';
  clock += 600001;
  await context.tabTest.cleanup();
  assert.equal(tabs.has(first.tabId), false, 'inactive idle tab closed');
  assert.equal(tabs.has(second.tabId), true, 'active tab in visible window stays open');

  // Once minimized again, the active idle tab is reclaimed and the keep-alive placeholder is ungrouped.
  windows.get(500).state = 'minimized';
  await context.tabTest.cleanup();
  assert.equal(tabs.has(second.tabId), false, 'active tab in minimized Cindy window is reclaimed');
  assert.equal(tabs.size, 1);
  const [placeholder] = [...tabs.values()];
  assert.equal(placeholder.url, 'about:blank');
  assert.equal(placeholder.groupId, -1, 'keep-alive placeholder is removed from the red group');
  assert.ok(ungrouped.includes(placeholder.id));

  // Simulate Chrome restart restoring a Cindy-only window with its red group while storage was cleared.
  startups[0]();
  assert.equal(data['local:agentWindow'], undefined);
  tabs.clear();
  tabs.set(77, { id: 77, windowId: 500, url: 'https://example.test/restored', status: 'complete', active: true, groupId: 80 });
  assert.equal(await context.tabTest.agentWindow(), 500, 'restored Cindy-only window is adopted instead of creating a new window/group');
  const third = await run('open', { url: 'https://example.test/after-restart' });
  assert.equal(third.window, 500);
  assert.equal(groups.size, 1, 'reuses the existing red automation group without accumulation');
  assert.equal(tabs.get(77).active, false, 'opening a new tab makes the restored tab inactive');
  assert.equal((await context.tabTest.ensureTab('https://example.test/restored', P.defaults(), 'text')).id, 77);

  clock += 600001;
  await context.tabTest.cleanup();
  assert.equal(tabs.has(77), true, 'a restored tab may already have been taken over by the user');
  assert.equal(tabs.has(third.tabId), false, 'newly opened idle tabs are still reclaimed');
});

function closeHarness({tabCount = 1, sameWindowExtra = 0, otherWindow = false, title = 'Cindy automation', color = 'red', agentGroup = 80, tabGroup = 80, ungroupFails = false, noUngroup = false, onUngroup = null, windowQueryGate = null, ungroupGate = null, onWindowQuery = null, onUngroupEntered = null} = {}) {
  const tabs = new Map(), groups = new Map(), ungrouped = [], savedGroups = [];
  const data = agentGroup == null ? {} : {'local:agentGroup': agentGroup};
  for (let i = 1; i <= tabCount; i++) tabs.set(i, {id:i,windowId:500,url:'https://example.test/'+i,status:'complete',active:i===1,groupId:tabGroup});
  for (let i = 1; i <= sameWindowExtra; i++) tabs.set(60+i, {id:60+i,windowId:500,url:'https://example.test/extra'+i,status:'complete',active:false,groupId:-1});
  if (otherWindow) tabs.set(50, {id:50,windowId:600,url:'https://example.test/user',status:'complete',active:true,groupId:-1});
  groups.set(tabGroup, {id:tabGroup,windowId:500,title,color});
  const chrome = {
    action: {onClicked:{addListener(){}}},
    runtime: {getURL:()=> 'chrome-extension://fixture/',getManifest:()=>({version:'0.4.78'}),onStartup:{addListener(){}},onInstalled:{addListener(){}},onMessage:{addListener(){}}},
    storage: {
      local: {get:async key=>typeof key==='string'?{[key]:data['local:'+key]}:{},set:async v=>{for(const [k,val] of Object.entries(v))data['local:'+k]=val;},remove:async keys=>{for(const k of [].concat(keys))delete data['local:'+k];}},
      session: {get:async key=>({[key]:structuredClone(data[key])}),set:async value=>Object.assign(data,structuredClone(value))},
    },
    tabs: {
      get:async id=>{if(!tabs.has(id))throw new Error('No tab');return {...tabs.get(id)};},
      query:async q=>{const out=[...tabs.values()].filter(t=>!q?.windowId||t.windowId===q.windowId).map(t=>({...t}));if(q?.windowId&&windowQueryGate){if(onWindowQuery)onWindowQuery();await windowQueryGate;}return out;},
      create:async({url,windowId=500})=>{const t={id:99,windowId,url,status:'complete',active:false,groupId:-1};tabs.set(t.id,t);return {...t};},
      remove:async id=>{const tab=tabs.get(id);if(!tab)return;const groupId=tab.groupId;tabs.delete(id);if(groupId!=null&&groupId!==-1&&![...tabs.values()].some(t=>t.groupId===groupId)){groups.delete(groupId);if(![...tabs.values()].some(t=>t.windowId===tab.windowId))savedGroups.push(groupId);}},
      ungroup:async id=>{if(ungroupFails)throw new Error('ungroup failed');if(ungroupGate){if(onUngroupEntered)onUngroupEntered();await ungroupGate;}ungrouped.push(id);const tab=tabs.get(id);if(!tab)return;const groupId=tab.groupId;tab.groupId=-1;if(groupId!=null&&groupId!==-1&&![...tabs.values()].some(t=>t.groupId===groupId))groups.delete(groupId);if(onUngroup)onUngroup(tab);},
      onActivated:{addListener(){}},onRemoved:{addListener(){}}
    },
    tabGroups: {
      get:async id=>{if(!groups.has(id))throw new Error('No group');return {...groups.get(id)};},
      query:async q=>[...groups.values()].filter(g=>!q?.windowId||g.windowId===q.windowId).map(g=>({...g})),
      update:async(id,props)=>{Object.assign(groups.get(id),props);return {...groups.get(id)};},
      onRemoved:{addListener(){}}
    },
    alarms: {create(){},onAlarm:{addListener(){}}},
    windows: {get:async id=>({id,state:'normal'}),create:async()=>({id:500,tabs:[]}),update:async()=>({})}
  };
  if (noUngroup) delete chrome.tabs.ungroup;
  const context = {chrome, MyBrowserPolicy:P, MyBrowserNetwork:{create:()=>({assertSupported,document:async()=> 'doc'})}, fetch:async()=>({ok:true,json:async()=>({policy:P.defaults()})}), navigator:{userAgent:'Chrome/140'}, URL, crypto:globalThis.crypto, TextEncoder, btoa, AbortController, setTimeout, clearTimeout};
  vm.runInNewContext(source.replace(/\nchain\(\);\s*$/,'')+'\nglobalThis.tabTest={removeTabSafely,tabAction};',context);
  return {tabs,groups,ungrouped,savedGroups,remove:(id,safe,live)=>context.tabTest.removeTabSafely(tabs.get(id),safe,live),tabAction:(job,tab,target)=>context.tabTest.tabAction(job,tab,target)};
}

test('closing the last tab ungroups it first so Chrome does not save the group', async () => {
  const h = closeHarness({otherWindow:true});
  assert.equal(await h.remove(1), true);
  assert.deepEqual(h.ungrouped, [1]);
  assert.deepEqual(h.savedGroups, []);
  assert.equal(h.groups.size, 0);
  assert.equal(h.tabs.get(1), undefined);
});

test('closing a tab that is not last leaves the remaining group intact', async () => {
  const h = closeHarness({tabCount:2,otherWindow:true});
  await h.remove(1);
  assert.deepEqual(h.ungrouped, []);
  assert.equal(h.tabs.get(2).groupId, 80);
  assert.deepEqual(h.savedGroups, []);
  await h.remove(2);
  assert.deepEqual(h.ungrouped, [2]);
  assert.deepEqual(h.savedGroups, []);
});

test('the last tab of a user-renamed or untracked group is left grouped', async () => {
  for (const options of [{title:'User group'}, {color:'blue'}, {agentGroup:null}, {tabGroup:81}]) {
    options.otherWindow = true;
    const h = closeHarness(options);
    await h.remove(1);
    assert.deepEqual(h.ungrouped, [], JSON.stringify(options));
    assert.deepEqual(h.savedGroups, [options.tabGroup ?? 80], JSON.stringify(options));
  }
});

test('ungroup failure or a missing tabGroups API never blocks tab cleanup', async () => {
  for (const options of [{ungroupFails:true}, {noUngroup:true}]) {
    options.otherWindow = true;
    const h = closeHarness(options);
    assert.equal(await h.remove(1), true);
    assert.equal(h.tabs.has(1), false);
    assert.deepEqual(h.savedGroups, [80]);
  }
});

test('closing a group last tab while an ungrouped tab keeps the window open does not ungroup', async () => {
  const h = closeHarness({sameWindowExtra:1,otherWindow:true});
  assert.equal(await h.remove(1), true);
  assert.deepEqual(h.ungrouped, []);
  assert.deepEqual(h.savedGroups, []);
  assert.equal(h.tabs.get(61).groupId, -1);
});

test('a hung window query followed by takeover aborts the close', async () => {
  let release; const gate = new Promise(r => { release = r; });
  let entered; const enteredPromise = new Promise(r => { entered = r; });
  let safe = true;
  const h = closeHarness({otherWindow:true,windowQueryGate:gate,onWindowQuery:entered});
  const pending = h.remove(1, async () => safe);
  await enteredPromise;
  safe = false;
  release();
  assert.equal(await pending, false);
  assert.equal(h.tabs.has(1), true);
  assert.equal(h.tabs.get(1).groupId, -1);
  assert.deepEqual(h.ungrouped, [1]);
  assert.deepEqual(h.savedGroups, []);
});

test('navigation during a hung ungroup aborts the close', async () => {
  let release; const gate = new Promise(r => { release = r; });
  let entered; const enteredPromise = new Promise(r => { entered = r; });
  const h = closeHarness({otherWindow:true,ungroupGate:gate,onUngroupEntered:entered});
  const pending = h.remove(1);
  await enteredPromise;
  h.tabs.get(1).url = 'https://example.test/changed';
  h.tabs.get(1).pendingUrl = 'https://example.test/changed';
  release();
  assert.equal(await pending, false);
  assert.equal(h.tabs.has(1), true);
  assert.deepEqual(h.savedGroups, []);
});

test('a new task during a hung ungroup aborts the close', async () => {
  let release; const gate = new Promise(r => { release = r; });
  let entered; const enteredPromise = new Promise(r => { entered = r; });
  let safe = true;
  const h = closeHarness({otherWindow:true,ungroupGate:gate,onUngroupEntered:entered});
  const pending = h.remove(1, async () => safe);
  await enteredPromise;
  safe = false;
  release();
  assert.equal(await pending, false);
  assert.equal(h.tabs.has(1), true);
  assert.deepEqual(h.savedGroups, []);
});

test('live guard denies before ungroup and leaves the tab grouped', async () => {
  const h = closeHarness({otherWindow:true});
  assert.equal(await h.remove(1, undefined, () => false), false);
  assert.deepEqual(h.ungrouped, []);
  assert.equal(h.tabs.get(1).groupId, 80);
});

test('live guard re-check after ungroup denies the final remove', async () => {
  const h = closeHarness({otherWindow:true});
  let calls = 0;
  assert.equal(await h.remove(1, undefined, () => ++calls === 1), false);
  assert.equal(calls, 2);
  assert.deepEqual(h.ungrouped, [1]);
  assert.equal(h.tabs.has(1), true);
});

test('explicit close failure keeps the tab and does not report success', async () => {
  const h = closeHarness({otherWindow:true,onUngroup:tab=>{tab.url='https://example.test/changed';}});
  const result = await h.tabAction({action:'close',payload:{}}, h.tabs.get(1), {});
  assert.equal(result.ok, false);
  assert.equal(result.execution, 'not_executed');
  assert.equal(result.error, 'TAB_OR_WINDOW_GONE');
  assert.equal(h.tabs.has(1), true);
});

function idleGroupHarness() {
  const url = 'https://example.test/idle';
  const tabs = new Map([
    [1, {id:1,windowId:500,url,status:'complete',active:true,groupId:80}],
    [50, {id:50,windowId:600,url:'https://example.test/user',status:'complete',active:true,groupId:-1}],
  ]);
  const groups = new Map([[80, {id:80,windowId:500,title:'Cindy automation',color:'red'}]]);
  const data = {'local:agentWindow':500,'local:agentGroup':80,ownedTabs:[[url,{id:1,actualUrl:url,created:true,claimed:false,used:0}]]};
  const gates = {queryGate:null,ungroupGate:null,onQuery:null,onUngroup:null,finalGetGate:null,onFinalGet:null,afterUngroup:false};
  let postUngroupGets = 0;
  let clock = 600001;
  const chrome = {
    action: {onClicked:{addListener(){}}},
    runtime: {getURL:()=> 'chrome-extension://fixture/',getManifest:()=>({version:'0.4.78'}),onStartup:{addListener(){}},onInstalled:{addListener(){}},onMessage:{addListener(){}}},
    storage: {
      local: {get:async key=>typeof key==='string'?{[key]:data['local:'+key]}:{clientId:'fixture'},set:async v=>{for(const [k,val] of Object.entries(v))data['local:'+k]=val;},remove:async keys=>{for(const k of [].concat(keys))delete data['local:'+k];}},
      session: {get:async key=>({[key]:structuredClone(data[key])}),set:async value=>Object.assign(data,structuredClone(value))},
    },
    tabs: {
      get:async id=>{if(!tabs.has(id))throw new Error('No tab');const out={...tabs.get(id)};if(gates.afterUngroup){postUngroupGets++;if(postUngroupGets===2&&gates.finalGetGate){if(gates.onFinalGet)gates.onFinalGet();await gates.finalGetGate;}}return out;},
      query:async q=>{const out=[...tabs.values()].filter(t=>!q?.windowId||t.windowId===q.windowId).map(t=>({...t}));if(q?.windowId&&gates.queryGate){if(gates.onQuery)gates.onQuery();await gates.queryGate;}return out;},
      create:async({url,windowId=500})=>{const t={id:99,windowId,url,status:'complete',active:false,groupId:-1};tabs.set(99,t);return {...t};},
      remove:async id=>{const tab=tabs.get(id);if(!tab)return;const groupId=tab.groupId;tabs.delete(id);if(groupId!=null&&groupId!==-1&&![...tabs.values()].some(t=>t.groupId===groupId))groups.delete(groupId);},
      group:async({tabIds,groupId})=>{const gid=groupId??81;if(!groups.has(gid))groups.set(gid,{id:gid,windowId:tabs.get(tabIds[0]).windowId,title:'Cindy automation',color:'red'});for(const id of tabIds)tabs.get(id).groupId=gid;return gid;},
      ungroup:async id=>{if(gates.ungroupGate){if(gates.onUngroup)gates.onUngroup();await gates.ungroupGate;}const tab=tabs.get(id);if(!tab)return;const groupId=tab.groupId;tab.groupId=-1;if(groupId!=null&&groupId!==-1&&![...tabs.values()].some(t=>t.groupId===groupId))groups.delete(groupId);gates.afterUngroup=true;},
      onActivated:{addListener(){}},onRemoved:{addListener(){}}
    },
    tabGroups: {
      get:async id=>{if(!groups.has(id))throw new Error('No group');return {...groups.get(id)};},
      query:async q=>[...groups.values()].filter(g=>!q?.windowId||g.windowId===q.windowId).map(g=>({...g})),
      update:async(id,props)=>{Object.assign(groups.get(id),props);return {...groups.get(id)};},
    },
    alarms:{create(){},onAlarm:{addListener(){}}},
    windows:{get:async id=>({id,state:'minimized'}),create:async()=>({id:500,tabs:[]}),update:async()=>({}),getAll:async()=>[{id:500,state:'minimized'}],getLastFocused:async()=>({id:500})}
  };
  const context = {chrome,MyBrowserPolicy:P,MyBrowserNetwork:{create:()=>({assertSupported,isReady:async()=>true,document:async()=> 'doc'})},fetch:async()=>({ok:true,json:async()=>({policy:P.defaults()})}),navigator:{userAgent:'Chrome/140'},URL,crypto:globalThis.crypto,TextEncoder,btoa,AbortController,
    Date:class extends Date{static now(){return clock;}},setTimeout(fn,ms){const t={cancelled:false};if(ms<1000){clock+=ms;queueMicrotask(()=>{if(!t.cancelled)fn();});}else setImmediate(()=>{if(!t.cancelled){clock+=ms;fn();}});return t;},clearTimeout(t){if(t)t.cancelled=true;}};
  vm.runInNewContext(source.replace(/\nchain\(\);\s*$/,'')+'\nglobalThis.tabTest={cleanup,owned,setJob:value=>{pageJobActive=value;}};',context);
  return {tabs,groups,data,gates,setJob:value=>context.tabTest.setJob(value),cleanup:()=>context.tabTest.cleanup(),owned:context.tabTest.owned};
}

test('real idle cleanup closes the tracked tab and removes the group', async () => {
  const h = idleGroupHarness();
  await h.cleanup();
  assert.equal(h.tabs.has(1), false);
  assert.equal(h.groups.size, 0);
  assert.equal(h.owned.size, 0);
});

test('real idle cleanup cancels when the tab is claimed during the window query', async () => {
  const h = idleGroupHarness();
  let entered, release; const enteredPromise = new Promise(r => { entered = r; });
  h.gates.queryGate = new Promise(r => { release = r; }); h.gates.onQuery = entered;
  const pending = h.cleanup();
  await enteredPromise;
  h.owned.get('https://example.test/idle').claimed = true;
  release();
  await pending;
  assert.equal(h.tabs.has(1), true);
  assert.equal(h.owned.has('https://example.test/idle'), true);
});

test('real idle cleanup cancels when a job starts during ungroup', async () => {
  const h = idleGroupHarness();
  let entered, release; const enteredPromise = new Promise(r => { entered = r; });
  h.gates.ungroupGate = new Promise(r => { release = r; }); h.gates.onUngroup = entered;
  const pending = h.cleanup();
  await enteredPromise;
  h.setJob(true);
  release();
  await pending;
  assert.equal(h.tabs.has(1), true);
  assert.equal(h.owned.has('https://example.test/idle'), true);
});

test('real idle cleanup cancels when a job starts during the final get', async () => {
  const h = idleGroupHarness();
  let entered, release; const enteredPromise = new Promise(r => { entered = r; });
  h.gates.finalGetGate = new Promise(r => { release = r; }); h.gates.onFinalGet = entered;
  const pending = h.cleanup();
  await enteredPromise;
  h.setJob(true);
  release();
  await pending;
  assert.equal(h.tabs.has(1), true);
  assert.equal(h.owned.has('https://example.test/idle'), true);
});

// MV3 Service Worker restart: agentWindowId starts null in memory, so onActivated / tabs / onRemoved
// must resolve persisted local state instead of treating Cindy's tabs as user tabs.
test('service worker restart preserves Cindy window ownership across onActivated, tabs, and onRemoved', async () => {
  const tabs = new Map([[10, { id: 10, windowId: 500, url: 'https://example.test/agent', status: 'complete', active: true }], [11, { id: 11, windowId: 500, url: 'about:blank', status: 'complete', active: false }]]);
  const data = { 'local:agentWindow': 500, 'local:agentKeepAliveTab': 11, 'local:agentTabs': [10], ownedTabs: [['https://example.test/agent', { id: 10, actualUrl: 'https://example.test/agent', created: true, claimed: false, used: 0 }]] };
  let activate;
  const removed = [];
  const chrome = {
    action: { onClicked: { addListener() {} }, setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
    runtime: { getURL: () => 'chrome-extension://fixture/', getManifest: () => ({ version: '0.4.75' }), onStartup: { addListener() {} }, onInstalled: { addListener() {} }, onMessage: { addListener() {} } },
    storage: {
      local: { get: async key => typeof key === 'string' ? { [key]: data['local:' + key] } : { clientId: 'fixture' }, set: async v => { for (const [k, val] of Object.entries(v)) data['local:' + k] = val; }, remove: async keys => { for (const k of [].concat(keys)) delete data['local:' + k]; } },
      session: { get: async key => ({ [key]: structuredClone(data[key]) }), set: async value => Object.assign(data, structuredClone(value)) },
    },
    tabs: {
      get: async id => { if (!tabs.has(id)) throw new Error('No tab'); return { ...tabs.get(id) }; },
      query: async () => [...tabs.values()].map(t => ({ ...t })),
      onActivated: { addListener(fn) { activate = fn; } }, onRemoved: { addListener(fn) { removed.push(fn); } },
    },
    scripting: { executeScript: async ({ target }) => [{ documentId: 'doc', result: { url: tabs.get(target.tabId).url, title: 'Agent' } }] },
    alarms: { create() {}, onAlarm: { addListener() {} } },
    windows: { get: async id => ({ id, state: 'minimized' }) },
  };
  const context = {
    chrome, MyBrowserPolicy: P, MyBrowserNetwork: { create: () => ({ assertSupported, document: async () => 'doc' }) },
    fetch: async () => ({ ok: true, json: async () => ({ policy: P.defaults() }) }), navigator: { userAgent: 'Chrome/140' }, URL, crypto: globalThis.crypto, TextEncoder, btoa, AbortController,
    setTimeout, clearTimeout,
  };
  vm.runInNewContext(source.replace(/\nchain\(\);\s*$/, '') + '\nglobalThis.tabTest={owned,handle,restore};', context);
  await context.tabTest.restore;

  // Activating a tab inside Cindy's own window must NOT mark it user-claimed when agentWindowId starts null.
  activate({ tabId: 10, windowId: 500 });
  await new Promise(r => setImmediate(r));
  assert.equal(context.tabTest.owned.get('https://example.test/agent').claimed, false);

  // Listing tabs after SW restart still identifies Cindy's window.
  const listed = await context.tabTest.handle({ action: 'tabs', payload: {} }, P.defaults(), {});
  assert.equal(listed.tabs.length, 1);
  assert.equal(listed.tabs[0].cindyWindow, true);

  // Removing the persisted keep-alive tab and agent tab clears persisted storage entries after SW restart.
  for (const fn of removed) { fn(11); fn(10); }
  await new Promise(r => setImmediate(r));
  assert.equal(data['local:agentKeepAliveTab'], undefined);
  assert.deepEqual(Array.from(data['local:agentTabs']), []);
});

// Issue #10465: discarded/unloaded sleeping tabs and hung tab probes must not stall browser_tabs.
test('tabs short-circuits discarded/unloaded tabs and bounds hung probes with a per-tab deadline', async () => {
  const probed = [];
  const h = harness();
  h.tabs.set(1, { id: 1, url: 'https://example.test/sleeping', status: 'complete', discarded: true });
  h.tabs.set(2, { id: 2, url: 'https://example.test/unloaded', status: 'unloaded' });
  h.tabs.set(3, { id: 3, url: 'https://example.test/hung', status: 'complete' });
  h.tabs.set(4, { id: 4, url: 'https://example.test/healthy', status: 'complete' });
  // Patch network.document via a dedicated context where tab 3 hangs forever and tab 4 resolves cleanly.
  const tabs = h.tabs;
  const chrome = {
    action: { onClicked: { addListener() {} } },
    runtime: { getURL: () => 'chrome-extension://fixture/', getManifest: () => ({ version: '0.4.75' }), onStartup: { addListener() {} }, onInstalled: { addListener() {} }, onMessage: { addListener() {} } },
    storage: { local: { get: async () => ({ clientId: 'fixture' }), set: async () => {} }, session: { get: async () => ({}), set: async () => {} } },
    tabs: { query: async () => [...tabs.values()].map(t => ({ ...t })), onActivated: { addListener() {} }, onRemoved: { addListener() {} } },
    scripting: { executeScript: async ({ target }) => [{ documentId: 'doc-' + target.tabId, result: { url: tabs.get(target.tabId).url, title: 'Healthy' } }] },
    alarms: { create() {}, onAlarm: { addListener() {} } },
    windows: { get: async () => { throw new Error('No window'); } },
  };
  const context = {
    chrome, MyBrowserPolicy: P,
    MyBrowserNetwork: { create: () => ({ assertSupported, document: async id => { probed.push(id); if (id === 3) return new Promise(() => {}); return 'doc-' + id; } }) },
    navigator: { userAgent: 'Chrome/140' }, URL, crypto: globalThis.crypto, TextEncoder, btoa, AbortController,
    setTimeout(fn) { const t = { cancelled: false }; setImmediate(() => { if (!t.cancelled) fn(); }); return t; },
    clearTimeout(t) { if (t) t.cancelled = true; },
  };
  vm.runInNewContext(source.replace(/\nchain\(\);\s*$/, '') + '\nglobalThis.tabTest={handle};', context);
  const res = await context.tabTest.handle({ action: 'tabs', payload: {} }, P.defaults(), {});
  assert.equal(res.ok, true);
  assert.deepEqual(probed, [3, 4], 'discarded and unloaded tabs are never probed');
  assert.deepEqual(Array.from(res.tabs, t => [t.id, t.error || t.title]), [[1, 'TAB_ACCESS_FAILED'], [2, 'TAB_ACCESS_FAILED'], [3, 'TAB_ACCESS_FAILED'], [4, 'Healthy']]);
});
