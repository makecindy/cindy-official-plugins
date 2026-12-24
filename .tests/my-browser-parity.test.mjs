// Parity with Cindy's dedicated browser (2026-10-28): the user picks which browser the agent uses, so
// the extension offers the same actions; it must not disturb the user's own browsing. Runs the real
// background.js tab handling against a fake chrome API.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {createRequire} from 'node:module';
import { harness } from './fixtures/my-browser-runtime.mjs';
const require=createRequire(import.meta.url);
const P=require('../my-browser/extension/policy.js');
// vm objects come from another realm; compare their JSON shape.
const same=(actual,expected)=>assert.deepEqual(JSON.parse(JSON.stringify(actual)),expected);
const source=fs.readFileSync(new URL('../my-browser/extension/background.js',import.meta.url),'utf8');

test('policy: open is a read like navigate; new actions need a tab id and bounded input',()=>{
  assert.ok(P.READ.includes('open'));assert.ok(!P.INTERACT.includes('open'));
  for(const action of ['screenshot','console','requests','responseBody','wait'])assert.ok(P.READ.includes(action),action);
  for(const action of ['focus','close','upload','evaluate','clickCoords','drag','dialog','resize'])assert.ok(P.INTERACT.includes(action),action);
  assert.throws(()=>P.validate('screenshot',{url:'https://example.test/'}),/tab id/);
  P.validate('clickCoords',{url:'https://example.test/',tabId:1,ref:'r1',modifiers:['Shift','ControlOrMeta']});
  P.validate('clickCoords',{url:'https://example.test/',tabId:1,x:3,y:4});
  // On-demand debugger: pdf reads, raw protocol interacts, the access check addresses no page.
  assert.ok(P.READ.includes('pdf'));assert.ok(P.INTERACT.includes('cdp'));
  P.validate('debuggerAccess',{});assert.equal(P.check(P.defaults(),'debuggerAccess').ok,true);
  P.validate('cdp',{url:'https://example.test/',tabId:1,op:'command',method:'Network.getCookies',params:{urls:['https://example.test/']}});
  assert.throws(()=>P.validate('cdp',{url:'https://example.test/',tabId:1,op:'command',method:'eval(1)'}),/protocol method/);
  assert.throws(()=>P.validate('cdp',{url:'https://example.test/',tabId:1,op:'attach'}),/op/);
  assert.throws(()=>P.validate('pdf',{url:'https://example.test/'}),/tab id/);
  assert.throws(()=>P.validate('clickCoords',{url:'https://example.test/',tabId:1}),/x and y/);
  assert.throws(()=>P.validate('clickCoords',{url:'https://example.test/',tabId:1,x:1,y:1,modifiers:['Hyper']}),/modifiers/);
  assert.throws(()=>P.validate('resize',{url:'https://example.test/',tabId:1,width:50,height:600}),/200/);
  assert.throws(()=>P.validate('upload',{url:'https://example.test/',tabId:1,ref:'r',files:[]}),/files/);
  assert.equal(P.check(P.defaults(),'text','http://127.0.0.1:3000/').ok,true);
  P.validate('closeTaskTab',{tabId:1,taskOwner:'a'.repeat(32)});
  assert.throws(()=>P.validate('closeTaskTab',{tabId:1,taskOwner:'bad'}),/task tab owner/);
  assert.throws(()=>P.validate('closeTaskTab',{taskOwner:'a'.repeat(32)}),/tab id/);
});

test('open goes to an unfocused Cindy window and reuses it; the user window is untouched',async()=>{
  const h=harness();
  const first=await h.run('open',{url:'https://example.test/a'});
  assert.equal(first.ok,true);assert.equal(first.window,500);
  same(h.calls.find(c=>c[0]==='windows.create')[1],{url:'https://example.test/a',state:'minimized',focused:false,type:'normal'});
  const second=await h.run('open',{url:'https://example.test/b'});
  assert.equal(second.window,500);assert.equal(h.calls.filter(c=>c[0]==='windows.create').length,1);
  assert.equal(h.tabs.get(1).active,true);
});

// #11275: protected tabs survive a worker restart and the generic idle deadline.
// The same extension with an old host still reclaims an idle, unclaimed page.
test('task ownership and handoff survive idle cleanup and a service worker restart',async()=>{
  const local={clientId:'fixture'};
  const h=harness(local);
  const taskOwner='a'.repeat(32),url='https://example.test/long-wait';
  const legacy=await h.run('open',{url:'https://example.test/old-host'});
  const retained=await h.run('open',{url,taskOwner});
  const waiting=await h.run('open',{url:'https://example.test/waiting',taskOwner:'b'.repeat(32)});
  assert.equal(retained.taskTabOwned,true);
  assert.equal(legacy.taskTabOwned,undefined);
  assert.equal((await h.run('focus',{url,tabId:retained.tabId,taskOwner})).ok,true);
  const reload=harness(local,{tabs:h.tabs,windows:h.windows},{sessionData:h.sessionData,timers:'transport'});
  reload.advance(600001);
  await reload.cleanup();
  assert.equal(reload.tabs.has(legacy.tabId),false);
  assert.equal(reload.tabs.has(waiting.tabId),true);
  assert.equal(reload.tabs.has(retained.tabId),true);
  const handoff=await reload.run('closeTaskTab',{tabId:retained.tabId,taskOwner});
  assert.equal(handoff.error,'TAB_CHANGED');
  assert.equal(handoff.handoff,true);
  assert.equal(handoff.released,undefined);
  assert.equal((await reload.run('closeTaskTab',{tabId:waiting.tabId,taskOwner})).error,'TAB_CHANGED');
  assert.equal((await reload.run('closeTaskTab',{tabId:waiting.tabId,taskOwner:'b'.repeat(32)})).ok,true);
  assert.equal(reload.tabs.has(waiting.tabId),false);
});

test('conditional close preserves a task tab after the user takes over',async()=>{
  const h=harness(undefined,undefined,{timers:'transport'});
  const taskOwner='a'.repeat(32);
  const page=await h.run('open',{url:'https://example.test/user-takeover',taskOwner});
  same(await h.sendFromTab({type:'cindy-user-took-over'},page.tabId),{ok:true});
  assert.equal((await h.run('closeTaskTab',{tabId:page.tabId,taskOwner})).error,'TAB_CHANGED');
  assert.equal(h.tabs.has(page.tabId),true);
});

test('conditional close preserves a task tab after address-bar navigation',async()=>{
  const h=harness(undefined,undefined,{timers:'transport'});
  const taskOwner='a'.repeat(32);
  const page=await h.run('open',{url:'https://example.test/task-page',taskOwner});
  h.tabs.get(page.tabId).url='https://example.test/user-page';
  const result=await h.run('closeTaskTab',{tabId:page.tabId,taskOwner});
  assert.equal(result.error,'TAB_CHANGED');
  assert.equal(result.released,true);
  assert.equal(h.tabs.has(page.tabId),true);
  const record=[...(h.sessionData.ownedTabs||[])].find(([,rec])=>rec.id===page.tabId)?.[1];
  assert.ok(record);
  assert.equal(record.taskOwner,undefined);
});

for (const phase of ['initial','final']) test(`conditional close releases a tab with a different pending URL at the ${phase} check`,async()=>{
  const h=harness(undefined,undefined,{timers:'transport'});
  const taskOwner='a'.repeat(32);
  const {tabId}=await h.run('open',{url:'https://example.test/task-page',taskOwner});
  const get=h.chrome.tabs.get;
  let reads=0;
  h.chrome.tabs.get=async id=>{
    if (id===tabId && ++reads===(phase==='initial'?1:2)) h.tabs.get(id).pendingUrl='https://example.test/user-page';
    return get(id);
  };
  const result=await h.run('closeTaskTab',{tabId,taskOwner});
  assert.equal(result.error,'TAB_CHANGED');
  assert.equal(result.released,true);
  assert.equal(reads,phase==='initial'?1:2);
  assert.equal(h.tabs.has(tabId),true);
  assert.equal(h.calls.some(([action,id])=>action==='tabs.remove' && id===tabId),false);
  const record=h.sessionData.ownedTabs.find(([,rec])=>rec.id===tabId)[1];
  assert.equal(record.taskOwner,undefined);
  assert.equal(record.taskWindowId,undefined);
});

test('conditional close allows a pending reload of the task URL',async()=>{
  const h=harness(undefined,undefined,{timers:'transport'});
  const taskOwner='a'.repeat(32);
  const url='https://example.test/task-page';
  const {tabId}=await h.run('open',{url,taskOwner});
  h.tabs.get(tabId).pendingUrl=url;
  assert.equal((await h.run('closeTaskTab',{tabId,taskOwner})).ok,true);
  assert.equal(h.tabs.has(tabId),false);
});

test('agent navigation updates the task URL before conditional close',async()=>{
  const h=harness(undefined,undefined,{timers:'transport'});
  const taskOwner='a'.repeat(32);
  const page=await h.run('open',{url:'https://example.test/task-page',taskOwner});
  await h.run('navigate',{url:'https://example.test/next',tabId:page.tabId});
  const result=await h.run('closeTaskTab',{tabId:page.tabId,taskOwner});
  assert.equal(result.ok,true);
  assert.equal(h.tabs.has(page.tabId),false);
});

test('conditional close preserves a tab detached while Chrome is resolving it',async()=>{
  const h=harness(undefined,undefined,{timers:'transport'});
  const taskOwner='a'.repeat(32);
  const page=await h.run('open',{url:'https://example.test/move',taskOwner});
  const fetched=Promise.withResolvers(),resume=Promise.withResolvers();
  const originalGet=h.chrome.tabs.get;
  h.chrome.tabs.get=async id=>{
    const tab=await originalGet(id);
    fetched.resolve();
    await resume.promise;
    return tab;
  };
  const closing=h.run('closeTaskTab',{tabId:page.tabId,taskOwner});
  await Promise.race([fetched.promise, closing.then(result => assert.fail(JSON.stringify(result)))]);
  h.move(page.tabId,1);
  resume.resolve();
  const moved=await closing;
  assert.equal(moved.error,'TAB_CHANGED');
  assert.equal(moved.released,true);
  assert.equal(h.tabs.get(page.tabId).windowId,1);
  assert.equal(h.calls.some(call=>call[0]==='tabs.remove'),false);
});

test('closing the last task tab keeps a placeholder instead of exiting the browser',async()=>{
  const h=harness(undefined,undefined,{timers:'transport'});
  const taskOwner='a'.repeat(32);
  const page=await h.run('open',{url:'https://example.test/last-tab',taskOwner});
  h.tabs.delete(1);h.tabs.delete(2);
  const result=await h.run('closeTaskTab',{tabId:page.tabId,taskOwner});
  assert.equal(result.ok,true);
  assert.equal(h.tabs.has(page.tabId),false);
  assert.ok([...h.tabs.values()].some(tab=>tab.url==='about:blank'));
  assert.equal(h.calls.some(call=>call[0]==='tabs.create'&&call[1]?.url==='about:blank'),true);
});

test('release-only close clears task ownership without closing the tab',async()=>{
  const h=harness(undefined,undefined,{timers:'transport'});
  const taskOwner='a'.repeat(32);
  const page=await h.run('open',{url:'https://example.test/release-only',taskOwner});
  const released=await h.run('closeTaskTab',{tabId:page.tabId,taskOwner,release:true});
  assert.equal(released.ok,true);
  assert.equal(released.released,true);
  assert.equal(h.tabs.has(page.tabId),true);
  const record=[...(h.sessionData.ownedTabs||[])].find(([,rec])=>rec.id===page.tabId)?.[1];
  assert.ok(record);
  assert.equal(record.taskOwner,undefined);
  assert.equal(record.taskHandoff,undefined);
});

test('a blocked redirect releases task ownership for failed opens',async()=>{
  const h=harness(undefined,undefined,{timers:'transport'});
  const taskOwner='a'.repeat(32),url='https://example.test/blocked-redirect';
  const originalGet=h.chrome.tabs.get;
  h.chrome.tabs.get=async id=>{
    const tab=await originalGet(id);
    return tab.url===url?{...tab,url:'about:blank',status:'complete'}:tab;
  };
  const result=await h.run('open',{url,taskOwner});
  assert.equal(result.error,'REDIRECT_BLOCKED');
  const created=[...h.tabs.values()].find(tab=>tab.url===url);
  assert.ok(created);
  const record=[...(h.sessionData.ownedTabs||[])].find(([,rec])=>rec.id===created.id)?.[1];
  assert.ok(record);
  assert.equal(record.taskOwner,undefined);
  assert.equal(record.taskHandoff,undefined);
  assert.equal(record.taskWindowId,undefined);
});

test('a failed conditional close releases task ownership for idle cleanup',async()=>{
  const h=harness(undefined,undefined,{timers:'transport'});
  const taskOwner='a'.repeat(32);
  const page=await h.run('open',{url:'https://example.test/close-fails',taskOwner});
  const remove=h.chrome.tabs.remove;
  h.chrome.tabs.remove=async()=>{throw new Error('denied');};
  const result=await h.run('closeTaskTab',{tabId:page.tabId,taskOwner});
  h.chrome.tabs.remove=remove;
  assert.equal(result.error,'TAB_CLOSE_FAILED');
  assert.equal(result.released,true);
  assert.equal(h.tabs.has(page.tabId),true);
  const released=[...(h.sessionData.ownedTabs||[])].find(([,rec])=>rec.id===page.tabId)?.[1];
  assert.ok(released);
  assert.equal(released.taskOwner,undefined);
  assert.equal(released.taskHandoff,undefined);
  h.tabs.get(page.tabId).active=false;
  h.advance(600001);
  await h.cleanup();
  assert.equal(h.tabs.has(page.tabId),false);
});

test('screenshot never switches the tab the user is looking at',async()=>{
  const h=harness(undefined,undefined,{timers:'keep-long'});
  const behind=await h.run('screenshot',{url:'https://example.test/behind',tabId:2});
  assert.equal(behind.error,'TAB_NOT_VISIBLE');assert.equal(h.tabs.get(1).active,true);
  assert.equal(h.calls.some(c=>c[0]==='capture'),false);
  const visible=await h.run('screenshot',{url:'https://example.test/user',tabId:1,type:'jpeg'});
  assert.equal(visible.ok,true);assert.equal(visible.mimeType,'image/jpeg');assert.equal(visible.data,'AAAA');
  same(h.calls.at(-1),['capture',1,{format:'jpeg',quality:85}]);
  const opened=await h.run('open',{url:'https://example.test/a'});
  await h.run('open',{url:'https://example.test/b'});
  const agent=await h.run('screenshot',{url:'https://example.test/a',tabId:opened.tabId});
  assert.equal(agent.ok,true);assert.equal(h.tabs.get(opened.tabId).active,true);
});

test('resize only touches the Cindy window; focus and close act on the addressed tab',async()=>{
  const h=harness();
  assert.equal((await h.run('resize',{url:'https://example.test/user',tabId:1,width:800,height:600})).error,'USER_WINDOW');
  const opened=await h.run('open',{url:'https://example.test/a'});
  assert.equal((await h.run('resize',{url:'https://example.test/a',tabId:opened.tabId,width:800,height:600})).ok,true);
  same(h.calls.at(-1),['windows.update',500,{width:800,height:600,state:'normal'}]);
  assert.equal((await h.run('focus',{url:'https://example.test/behind',tabId:2})).error,'USER_WINDOW');
  assert.equal(h.calls.some(c=>c[0]==='windows.update' && c[1]===1),false);
  assert.equal((await h.run('close',{url:'https://example.test/a',tabId:opened.tabId})).ok,true);
  assert.equal(h.tabs.has(opened.tabId),false);
  assert.equal((await h.run('snapshot',{url:'https://example.test/a',tabId:opened.tabId})).error,'TAB_CLOSED');
});

test('without the debugger, what needs it says so and opens no page; a screenshot falls back to the visible area',async()=>{
  const h=harness(undefined,undefined,{timers:'keep-long'});
  const pdf=await h.run('pdf',{url:'https://example.test/user',tabId:1});
  assert.equal(pdf.error,'DEBUGGER_UNAVAILABLE');assert.match(pdf.message,/dedicated browser/);
  assert.equal((await h.run('cdp',{url:'https://example.test/user',tabId:1,op:'begin'})).error,'DEBUGGER_UNAVAILABLE');
  assert.equal((await h.run('debuggerAccess',{open:true})).granted,false);
  assert.equal(h.calls.some(c=>c[0]==='tabs.create' && String(c[1].url).includes('permissions')),false);
  const opened=await h.run('open',{url:'https://example.test/a'});
  const shot=await h.run('screenshot',{url:'https://example.test/a',tabId:opened.tabId,fullPage:true});
  assert.equal(shot.ok,true,JSON.stringify(shot));assert.match(shot.note,/visible area/);
  assert.doesNotMatch(shot.note,/allow/i);
});

test('the debugger cannot be declared optional, so the manifest does not ask for it',()=>{
  const manifest=JSON.parse(fs.readFileSync(new URL('../my-browser/extension/manifest.json',import.meta.url),'utf8'));
  assert.equal([...(manifest.permissions||[]),...(manifest.optional_permissions||[])].includes('debugger'),false);
});

test('every upload piece is authorized again just before the page is touched',async()=>{
  const h=harness(undefined,undefined,{timers:'never'});
  let injected=0,expired=false;
  h.chrome.scripting={executeScript:async({args})=>{if(args?.length===1)injected++;return [{documentId:'doc',frameId:0,result:{ok:true}}];}};
  h.context.fetch=async(_url,options)=>{
    const body=JSON.parse(options?.body||'{}');
    return body.dispatch && expired ? {ok:false,json:async()=>({error:'JOB_EXPIRED'})} : {ok:true,json:async()=>({policy:P.defaults()})};
  };
  const piece={url:'https://example.test/user',tabId:1,selector:'input',transfer:'t',op:'chunk',file:0,data:'AAAA'};
  const live=await h.run('upload',piece);
  assert.equal(live.ok,true,JSON.stringify(live));
  const before=injected;expired=true;
  const refused=await h.run('upload',{...piece,op:'finish'});
  assert.equal(refused.ok,false);assert.equal(injected,before);
  // Cleaning up is never refused.
  assert.equal((await h.run('upload',{...piece,op:'abort'})).ok,true);
});

test('upload pieces are validated before they reach a page',()=>{
  const base={url:'https://example.test/a',tabId:1,selector:'input'};
  P.validate('upload',{...base,op:'begin',transfer:'t',chunkFiles:[{name:'a.bin',mimeType:''}]});
  P.validate('upload',{...base,op:'chunk',transfer:'t',file:0,data:'AAAA'});
  P.validate('upload',{...base,op:'finish',transfer:'t'});
  P.validate('upload',{...base,op:'abort',transfer:'t'});
  assert.throws(()=>P.validate('upload',{...base,op:'nope',transfer:'t'}),/op must be/);
  assert.throws(()=>P.validate('upload',{...base,op:'finish'}),/transfer/);
  assert.throws(()=>P.validate('upload',{...base,op:'begin',transfer:'t',chunkFiles:[]}),/1–20/);
  assert.throws(()=>P.validate('upload',{...base,op:'chunk',transfer:'t',file:0,data:'A'.repeat(6000001)}),/4 MB/);
  assert.throws(()=>P.validate('upload',{...base,op:'chunk',transfer:'t',file:20,data:'AAAA'}),/file index/);
});

test('a new tab closed while it loads is reported as closed, not as an unknown failure',async()=>{
  const h=harness();h.state.closeOnCreate=true;
  const opened=await h.run('open',{url:'https://example.test/a'});
  assert.equal(opened.error,'TAB_CLOSED');assert.equal(opened.execution,'executed');
});

test('focus never changes what the user sees: Cindy window only, no window brought to the front',async()=>{
  const h=harness();
  const opened=await h.run('open',{url:'https://example.test/login'});
  const handoff=await h.run('focus',{url:'https://example.test/login',tabId:opened.tabId});
  assert.equal(handoff.handoff,true);
  same(h.calls.filter(c=>c[0]==='windows.update').at(-1),['windows.update',500,{drawAttention:true}]);
  assert.equal(h.calls.some(c=>c[0]==='windows.update' && c[2].focused),false);
  const user=await h.run('focus',{url:'https://example.test/behind',tabId:2});
  assert.equal(user.error,'USER_WINDOW');
  assert.equal(h.tabs.get(1).active,true);assert.equal(h.tabs.get(2).active,false);
});
test('unmark ends the mark on a tab without addressing a page',async()=>{
  const h=harness();
  P.validate('unmark',{tabId:2});assert.throws(()=>P.validate('unmark',{}),/tab id/);
  const done=await h.run('unmark',{tabId:2});
  assert.equal(done.ok,true);assert.equal(done.tabId,2);
});

test('after an extension reload Cindy still knows its own window (session storage is gone, local is not)',async()=>{
  const local={clientId:'fixture'};
  const before=harness(local);
  const opened=await before.run('open',{url:'https://example.test/a'});
  const after=harness(local,{tabs:before.tabs,windows:before.windows});
  const handoff=await after.run('focus',{url:'https://example.test/a',tabId:opened.tabId});
  assert.equal(handoff.handoff,true,JSON.stringify(handoff));
  await after.run('open',{url:'https://example.test/b'});
  assert.equal(after.calls.filter(c=>c[0]==='windows.create').length,0);
});

test('a new page never jumps in front in Cindy\'s window while the user has it open',async()=>{
  const h=harness();
  await h.run('open',{url:'https://example.test/a'});
  h.windows.get(500).state='normal';
  await h.run('open',{url:'https://example.test/b'});
  same(h.calls.filter(c=>c[0]==='tabs.create').at(-1),['tabs.create',{url:'https://example.test/b',windowId:500,active:false}]);
  h.windows.get(500).state='minimized';
  await h.run('open',{url:'https://example.test/c'});
  same(h.calls.filter(c=>c[0]==='tabs.create').at(-1),['tabs.create',{url:'https://example.test/c',windowId:500,active:true}]);
});

// Site recipes drive the page through the debugger. There is no method list, site filter or header
// stripping of our own (2026-10-30), as in Cindy's own browser.
test('recipe protocol sessions pass commands and network events through',async()=>{
  const h=harness(undefined,undefined,{timers:'never'});
  const sent=[];let event;
  h.chrome.permissions.contains=async()=>true;
  h.chrome.debugger={attach:async()=>{},detach:async()=>{},onEvent:{addListener(fn){event=fn;}},onDetach:{addListener(){}},
    sendCommand:async(_target,method,params)=>{sent.push([method,params]);return method==='Storage.getCookies'?{cookies:[{name:'a',domain:'.example.test'},{name:'c',domain:'.other.test'}]}:{};}};
  const tab={url:'https://example.test/user',tabId:1};
  assert.equal((await h.run('cdp',{...tab,op:'begin'})).ok,true);
  const all=await h.run('cdp',{...tab,op:'command',method:'Storage.getCookies',params:{}});
  assert.equal(all.ok,true);same(all.result.cookies.map(c=>c.name),['a','c']);
  assert.equal((await h.run('cdp',{...tab,op:'command',method:'Network.getCookies'})).ok,true);
  same(sent.map(([m])=>m),['Storage.getCookies','Network.getCookies']);
  event({tabId:1},'Network.requestWillBeSentExtraInfo',{headers:{Cookie:'sid=1'}});
  event({tabId:1},'Network.responseReceived',{requestId:'r',response:{url:'https://www.example.test/api',headers:{'Set-Cookie':'sid=2','content-type':'application/json'}}});
  const events=await h.run('cdp',{...tab,op:'events'});
  same(events.events,[['Network.requestWillBeSentExtraInfo',{headers:{Cookie:'sid=1'}}],['Network.responseReceived',{requestId:'r',response:{url:'https://www.example.test/api',headers:{'Set-Cookie':'sid=2','content-type':'application/json'}}}]]);
});

// Opening an address again keeps the earlier tab in the ledger, so it is still reclaimed when idle.
test('open keeps earlier tabs of the same address and has no fixed tab limit',async()=>{
  const h=harness();
  const first=await h.run('open',{url:'https://example.test/same'}),second=await h.run('open',{url:'https://example.test/same'});
  assert.equal(first.ok,true);assert.equal(second.ok,true);assert.notEqual(first.tabId,second.tabId);
  for(let i=0;i<14;i++)assert.equal((await h.run('open',{url:'https://example.test/p'+i})).ok,true);
});


// 2026-11-06: right after a navigation the page had no content script yet, so the one mark message was
// dropped and the mark only showed with the agent's next action; a page that loaded lost it too.
test('a mark the loading page misses is retried, and a page that loads gets it back',async()=>{
  const queue=[],updates=[];const h=harness(undefined,undefined,{timers:'manual',queue,updates});
  const sent=[];let ready=false;
  h.chrome.tabs.sendMessage=async(tabId,message,options)=>{sent.push({tabId,message,options});if(!ready)throw new Error('Could not establish connection. Receiving end does not exist.');};
  const settle=()=>new Promise(r=>setImmediate(r));
  const fire=ms=>{for(const t of queue.filter(t=>t.ms===ms)){queue.splice(queue.indexOf(t),1);t.fn();}};
  const shows=()=>sent.filter(s=>s.message.ms>0);
  await h.context.markAgentTab(1);await settle();
  assert.equal(shows().length,1);assert.equal(sent[0].options?.frameId,0,'only the top page draws the mark');
  ready=true;fire(700);await settle();
  assert.equal(shows().length,2,'retried after the page could not receive it');
  assert.ok(shows()[1].message.ms<=20000);
  fire(700);await settle();
  assert.equal(shows().length,2,'no retry once it landed');
  // The agent clicked a link: the new page starts without the mark and gets it for the time left.
  for(const fn of updates)fn(1,{status:'complete'});await settle();
  assert.equal(shows().length,3);
  // Hidden for a capture: a page load during it does not bring the mark into the picture.
  await h.context.markAgentTab(1,'hidden');
  for(const fn of updates)fn(1,{status:'complete'});await settle();
  assert.equal(shows().length,3);
  await h.context.markAgentTab(1);await settle();
  assert.equal(shows().length,4);
  // Once the mark has run out, a load does not bring it back.
  fire(20000);
  for(const fn of updates)fn(1,{status:'complete'});await settle();
  assert.equal(shows().length,4);
  // Nor after the task cleared it.
  await h.context.markAgentTab(2);await settle();await h.context.markAgentTab(2,'clear');
  for(const fn of updates)fn(2,{status:'complete'});await settle();
  assert.equal(shows().filter(s=>s.tabId===2).length,1);
});

test('"Opened by Cindy" comes back on each page its tab loads',async()=>{
  const queue=[],updates=[];const h=harness(undefined,undefined,{timers:'manual',queue,updates});
  const opened=[];h.chrome.tabs.sendMessage=async(tabId,message)=>{if(message.opened)opened.push(tabId);};
  const settle=()=>new Promise(r=>setImmediate(r));
  await h.context.markAgentOpened(2);await settle();
  for(const fn of updates){fn(2,{status:'complete'});fn(1,{status:'complete'});}await settle();
  same(opened,[2,2]);
});

// Review 2026-10-29: a failed capture left Cindy's activity mark hidden for the rest of the operation.
test('a failed screenshot shows Cindy\'s mark again',async()=>{
  const h=harness(undefined,undefined,{timers:'keep-long'});const marks=[];
  h.chrome.tabs.sendMessage=async(tabId,message)=>{marks.push(message.hidden?'hidden':'shown');};
  h.chrome.tabs.captureVisibleTab=async()=>{throw new Error('Cannot capture this page');};
  const shot=await h.run('screenshot',{url:'https://example.test/user',tabId:1});
  assert.equal(shot.ok,false);
  assert.equal(marks.at(-1),'shown',JSON.stringify(marks));
  assert.ok(marks.includes('hidden'));
});

// 2026-10-30: uploads with paths go through Chrome's debugger when the user has allowed it, so Chrome
// reads the files itself and the ~30 MB transfer bound does not apply; without it, bytes take the plain
// route, and a batch sent without bytes asks the user to allow the debugger.
test('uploads by path only in a build with the debugger; otherwise refuses plainly',async()=>{
  const h=harness(undefined,undefined,{timers:'never'});
  const sent=[];let markerSet=false;
  h.chrome.scripting={executeScript:async({args})=>{
    if(args.length===4){markerSet=true;return [{documentId:'doc',result:{ok:true}}];}
    return [{documentId:'doc',result:{url:'https://example.test/user',files:[{name:'big.bin',size:31000000}]}}];
  }};
  h.chrome.debugger={attach:async()=>{},detach:async()=>{},onEvent:{addListener(){}},onDetach:{addListener(){}},
    sendCommand:async(_t,method,params)=>{sent.push([method,params]);return method==='Runtime.evaluate'?{result:{objectId:'obj-1'}}:{};}};
  const payload={url:'https://example.test/user',tabId:1,selector:'input[type=file]',paths:['/Users/me/big.bin']};
  h.chrome.permissions.contains=async()=>true;
  const done=await h.run('upload',payload);
  assert.equal(done.ok,true,JSON.stringify(done));assert.equal(done.viaDebugger,true);assert.equal(markerSet,true);
  same(sent.find(([m])=>m==='DOM.setFileInputFiles'),['DOM.setFileInputFiles',{objectId:'obj-1',files:['/Users/me/big.bin']}]);
  h.chrome.permissions.contains=async()=>false;
  const denied=await h.run('upload',payload);
  assert.equal(denied.error,'DEBUGGER_UNAVAILABLE');assert.equal(denied.execution,'not_executed');
});

// Review 2026-10-30: absolute upload paths include Windows network shares (\\server\share\file).
test('upload paths accept POSIX, drive and UNC absolute paths and reject relative ones',()=>{
  for(const p of ['/a/b.txt','C:\\x\\y.txt','C:/x/y.txt','\\\\server\\share\\r.pdf'])P.validate('upload',{url:'https://example.test',tabId:1,selector:'i',paths:[p]});
  assert.throws(()=>P.validate('upload',{url:'https://example.test',tabId:1,selector:'i',paths:['rel/x.txt']}),/absolute file paths/);
});

// Review 2026-10-30 (Codex P2): another debugger holding the tab is a failure, not a successful attach.
test('another debugger holding the tab fails the attach; our own leftover is accepted',async()=>{
  const h=harness(undefined,undefined,{timers:'never'});
  h.chrome.permissions.contains=async()=>true;
  let message='Another debugger is already attached to the tab with id: 1.';
  h.chrome.debugger={attach:async()=>{throw new Error(message);},detach:async()=>{},onEvent:{addListener(){}},onDetach:{addListener(){}},sendCommand:async()=>({})};
  const tab={url:'https://example.test/user',tabId:1};
  const foreign=await h.run('cdp',{...tab,op:'begin'});
  assert.equal(foreign.ok,false);assert.equal(foreign.error,'DEBUGGER_ATTACH_FAILED');
  message='Debugger is already attached to the tab with id: 1.';
  assert.equal((await h.run('cdp',{...tab,op:'begin'})).ok,true);
});

test('task-scoped marks keep taskId in the worker, survive screenshots and reloads, and open the active task',async()=>{
  const queue=[],updates=[];
  const h=harness(undefined,undefined,{timers:'keep-long',queue,updates});
  const sent=[],requests=[];
  h.chrome.tabs.sendMessage=async(tabId,message,options)=>{sent.push({tabId,message,options});return {ok:true};};
  let openResponse={status:200,body:{ok:true}};
  h.context.fetch=async(url,init)=>{
    const path=new URL(url).pathname;
    const body=init?.body?JSON.parse(init.body):undefined;
    requests.push({path,body});
    if(path==='/open-task')return {ok:openResponse.status>=200&&openResponse.status<300,json:async()=>openResponse.body};
    return {ok:true,json:async()=>({policy:P.defaults()})};
  };
  const settle=()=>new Promise(r=>setImmediate(r));
  const askOpen=(tabId,frameId=0)=>new Promise(resolve=>{
    let handled=false;
    for(const fn of h.messageListeners){
      if(fn({type:'cindy-open-agent-task'},{id:'fixture',frameId,tab:{id:tabId}},r=>{handled=true;resolve(r);}))return;
    }
    if(!handled)resolve(null);
  });

  // Opening a page with job.taskId sends boolean task:true to the content script, never the raw id.
  const opened=await h.run('open',{url:'https://example.test/task'},undefined,{taskId:'sess/alpha 1'});
  await settle();
  const markMsg=sent.find(s=>s.tabId===opened.tabId&&s.message.ms>0);
  assert.equal(markMsg?.message?.task,true);
  assert.equal('taskId' in (markMsg?.message||{}),false);

  // Page reload and screenshot hide/restore preserve the task link.
  for(const fn of updates)fn(opened.tabId,{status:'complete'});
  await settle();
  assert.equal(sent.filter(s=>s.tabId===opened.tabId&&s.message.ms>0).at(-1)?.message?.task,true);
  await h.run('screenshot',{url:'https://example.test/task',tabId:opened.tabId},undefined,{});
  await settle();
  assert.equal(sent.filter(s=>s.tabId===opened.tabId&&s.message.ms>0).at(-1)?.message?.task,true);

  // Non-top-frame senders cannot trigger task navigation.
  assert.equal(await askOpen(opened.tabId,2),null);

  // Connected host with open-task-v1 handles POST /open-task directly without opening a tab.
  h.context.tabTest.setBridge({base:'http://127.0.0.1:18810',session:'sess-token',learning:true,ws:true,openTask:true});
  same(await askOpen(opened.tabId),{ok:true});
  same(requests.at(-1),{path:'/open-task',body:{taskId:'sess/alpha 1'}});
  assert.equal(h.calls.some(c=>c[0]==='tabs.create'&&String(c[1].url).startsWith('cindy://')),false);

  // Explicit host refusal (FORBIDDEN) must not fall back to cindy:// deep link.
  openResponse={status:403,body:{ok:false,error:'FORBIDDEN'}};
  same(await askOpen(opened.tabId),{ok:false,error:'FORBIDDEN'});
  assert.equal(h.calls.some(c=>c[0]==='tabs.create'&&String(c[1].url).startsWith('cindy://')),false);

  // WINDOW_UNAVAILABLE or host without open-task-v1 falls back to encoded cindy://session/<id>.
  openResponse={status:503,body:{ok:false,error:'WINDOW_UNAVAILABLE'}};
  same(await askOpen(opened.tabId),{ok:true,fallback:true});
  same(h.calls.filter(c=>c[0]==='tabs.create').at(-1),['tabs.create',{url:'cindy://session/sess%2Falpha%201',windowId:1,active:false}]);

  // Another task's unmark must not clear the current task's mark; the owning task's unmark does.
  await h.run('unmark',{tabId:opened.tabId},undefined,{taskId:'other-task'});
  assert.equal(sent.some(s=>s.tabId===opened.tabId&&s.message.clear===true),false);
  await h.run('unmark',{tabId:opened.tabId},undefined,{taskId:'sess/alpha 1'});
  assert.equal(sent.some(s=>s.tabId===opened.tabId&&s.message.clear===true),true);
  same(await askOpen(opened.tabId),{ok:false,error:'NO_ACTIVE_TASK'});
});

// Issue #477 & SW restart: screenshot resolves Cindy's window after SW restart and times out
// cleanly (re-minimizing and restoring marks) instead of hanging when Chrome yields no frame.
test('screenshot survives service worker restart on minimized Cindy window and times out cleanly when occluded',async()=>{
  const local={clientId:'fixture',agentWindow:500};
  const tabs=new Map([[10,{id:10,url:'https://example.test/agent',windowId:500,status:'complete',active:true}]]);
  const windows=new Map([[1,{id:1,state:'normal'}],[500,{id:500,state:'minimized'}]]);
  const h=harness(local,{tabs,windows},{timers:'keep-long'});
  const shot=await h.run('screenshot',{url:'https://example.test/agent',tabId:10});
  assert.equal(shot.ok,true,JSON.stringify(shot));
  assert.equal(windows.get(500).state,'minimized','re-minimizes Cindy window after capture');

  // Occluded / other-Space window where captureVisibleTab never settles.
  const queue=[];
  const stuck=harness(local,{tabs,windows},{timers:'keep-long',queue});
  const marks=[];
  stuck.chrome.tabs.sendMessage=async(_id,m)=>{marks.push(m.hidden?'hidden':'shown');};
  stuck.chrome.tabs.captureVisibleTab=()=>new Promise(()=>{});
  const pending=stuck.run('screenshot',{url:'https://example.test/agent',tabId:10});
  await new Promise(r=>setImmediate(r));
  const timeoutTimer=queue.find(t=>t.ms>11000 && t.ms<=12000);
  assert.ok(timeoutTimer,'captureVisibleTab installs a 12s deadline');
  timeoutTimer.fn();
  const failed=await pending;
  assert.equal(failed.ok,false);assert.equal(failed.error,'SCREENSHOT_TIMEOUT');
  assert.equal(windows.get(500).state,'minimized','re-minimizes Cindy window even after timeout');
  assert.equal(marks.at(-1),'shown','restores activity mark after timeout');
});

// Issue #461: press focuses target, populates standard code/keyCode/which/composed fields, and submits forms on Enter.
test('press focuses target, sets standard key metadata with composed:true, and submits forms on Enter',async()=>{
  const start=source.indexOf('async function pageOperation(');
  const end=source.indexOf('\nconst LINK_URL_MAX',start);
  const dispatched=[];let focused=false,submitted=false;
  const form={requestSubmit(){submitted=true;}};
  const input={
    tagName:'INPUT',isConnected:true,form,
    focus(opts){focused=opts;},
    dispatchEvent(ev){dispatched.push(ev);return true;},
    getBoundingClientRect:()=>({width:120,height:30,left:0,top:0}),
    getAttribute:()=>null,
  };
  class KeyboardEvent{constructor(type,init){Object.assign(this,{type,...init});}}
  const ctx={
    chrome:{runtime:{sendMessage:(_m,cb)=>cb('https://example.test/')}},
    getComputedStyle:()=>({display:'block',visibility:'visible'}),
    document:{
      querySelector:s=>s==='#field'?input:null,
      activeElement:null,
      documentElement:input,
      body:input,
    },
    location:{href:'https://example.test/'},
    navigator:{platform:'MacIntel'},
    KeyboardEvent,
    Element:class{},
    HTMLInputElement:class{},
    HTMLTextAreaElement:class{},
    HTMLSelectElement:class{},
    window:{scrollY:0},
  };
  vm.runInNewContext(source.slice(start,end)+'\nglobalThis.run=pageOperation;',ctx);
  // Plain Enter on a form control focuses and submits via requestSubmit without double-sending.
  const plainEnter=await ctx.run({id:'j1',action:'press',payload:{selector:'#field',key:'Enter'}});
  assert.equal(plainEnter.ok,true);
  assert.deepEqual(JSON.parse(JSON.stringify(focused)),{preventScroll:true});
  assert.equal(submitted,true);
  assert.equal(dispatched.length,0);

  // Shift+Enter dispatches keyboard events with code/keyCode/which/composed and does not submit the form.
  submitted=false;focused=false;
  const shiftEnter=await ctx.run({id:'j2',action:'press',payload:{selector:'#field',key:'Enter',modifiers:['Shift']}});
  assert.equal(shiftEnter.ok,true);
  assert.deepEqual(JSON.parse(JSON.stringify(focused)),{preventScroll:true});
  assert.equal(submitted,false);
  assert.equal(dispatched.length,2);
  assert.equal(dispatched[0].type,'keydown');
  assert.equal(dispatched[0].key,'Enter');assert.equal(dispatched[0].code,'Enter');
  assert.equal(dispatched[0].keyCode,13);assert.equal(dispatched[0].which,13);
  assert.equal(dispatched[0].composed,true);assert.equal(dispatched[0].shiftKey,true);

  dispatched.length=0;
  await ctx.run({id:'j3',action:'press',payload:{selector:'#field',key:'Space'}});
  assert.equal(dispatched[0].key,' ');assert.equal(dispatched[0].code,'Space');assert.equal(dispatched[0].keyCode,32);

  dispatched.length=0;
  await ctx.run({id:'j4',action:'press',payload:{selector:'#field',key:'ArrowDown'}});
  assert.equal(dispatched[0].code,'ArrowDown');assert.equal(dispatched[0].keyCode,40);

  dispatched.length=0;
  await ctx.run({id:'j5',action:'press',payload:{selector:'#field',key:'a',modifiers:['Control']}});
  assert.equal(dispatched[0].code,'KeyA');assert.equal(dispatched[0].keyCode,65);assert.equal(dispatched[0].ctrlKey,true);
});
