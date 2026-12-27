// Background-window screenshots, Chrome failure causes and directional scroll (2026-12). Runs the real
// background.js against a fake chrome API, and the real in-page scroll against a fake DOM.
import {installScreenshotFixture} from './screenshot-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const P=require('../my-browser/extension/policy.js');
const {assertSupported}=require('../my-browser/extension/network-guard.js');
const source=fs.readFileSync(new URL('../my-browser/extension/background.js',import.meta.url),'utf8');
const plain=value=>JSON.parse(JSON.stringify(value));

function eventFixture() {
  const listeners=new Set();
  return {addListener:listener=>listeners.add(listener),removeListener:listener=>listeners.delete(listener),emit:(...args)=>{for(const listener of listeners)listener(...args);},listeners};
}

// Cindy's own window (500) is minimized and holds the agent's tab 10; the user's window 1 holds tab 1.
function harness() {
  const local={clientId:'fixture',agentWindow:500};
  const tabs=new Map([[1,{id:1,url:'https://example.test/user',windowId:1,status:'complete',active:true}],[10,{id:10,url:'https://example.test/agent',windowId:500,status:'complete',active:true}]]);
  const windows=new Map([[1,{id:1,state:'normal'}],[500,{id:500,state:'minimized'}]]);
  const calls=[],marks=[],timers=[],clock={now:null},authorizations=[];
  const documents=new Map([[1,'user-doc'],[10,'agent-doc']]);
  const chrome={permissions:{contains:async()=>false},action:{onClicked:{addListener(){}},setBadgeText:async()=>{},setBadgeBackgroundColor:async()=>{}},
    runtime:{id:'fixture',getURL:path=>'chrome-extension://fixture/'+(path||''),getManifest:()=>({version:'0.4.76'}),onStartup:{addListener(){}},onInstalled:{addListener(){}},onMessage:{addListener(){}}},
    storage:{local:{get:async key=>({[key]:structuredClone(local[key])}),set:async value=>Object.assign(local,structuredClone(value)),remove:async()=>{}},session:{get:async()=>({}),set:async()=>{}}},
    tabs:{get:async id=>{if(!tabs.has(id))throw new Error('No tab with id: '+id+'.');return {...tabs.get(id)};},query:async()=>[...tabs.values()].map(t=>({...t})),
      update:async(id,props)=>{calls.push(['tabs.update',id,props]);Object.assign(tabs.get(id),props);return {...tabs.get(id)};},
      remove:async id=>{calls.push(['tabs.remove',id]);tabs.delete(id);},
      sendMessage:async(_id,m)=>{if('hidden' in m || 'ms' in m)marks.push(m.hidden?'hidden':'shown');},
      captureVisibleTab:async(windowId,options)=>{calls.push(['capture',windowId,windows.get(windowId).state]);return 'data:image/'+options.format+';base64,AAAA';},
      onActivated:eventFixture(),onRemoved:eventFixture(),onDetached:eventFixture(),onReplaced:eventFixture(),onUpdated:eventFixture()},
    webNavigation:{onCommitted:eventFixture(),getFrame:async({tabId})=>({url:tabs.get(tabId)?.url,documentId:documents.get(tabId)})},
    alarms:{create(){},onAlarm:{addListener(){}}},
    windows:{get:async id=>{if(!windows.has(id))throw new Error('No window with id: '+id+'.');return {...windows.get(id)};},getLastFocused:async()=>({id:1}),getAll:async()=>[...windows.values()].map(w=>({...w,focused:w.id===1})),
      update:async(id,props)=>{calls.push(['windows.update',id,props]);Object.assign(windows.get(id),props);return {};}}};
  const context={chrome,MyBrowserPolicy:P,MyBrowserNetwork:{create:()=>({assertSupported,isReady:async()=>true,document:async()=>'doc'})},fetch:async(url,options)=>{
    if(url.endsWith('/authorize'))authorizations.push(JSON.parse(options.body));
    return {ok:true,json:async()=>({ok:true,policy:P.defaults()})};
  },
    navigator:{userAgent:'Chrome/140'},URL,crypto:globalThis.crypto,TextEncoder,btoa,AbortController,
    // A clock the test can move forward; real time otherwise.
    Date:class extends Date{static now(){return clock.now ?? Date.now();}},
    // Short waits run at once and are recorded; long ones (capture deadlines, idle timers) never fire.
    setTimeout(fn,ms){timers.push(ms);if(ms<1500)queueMicrotask(fn);return 0;},clearTimeout(){}};
  installScreenshotFixture(context);
  vm.runInNewContext(source.replace(/\nchain\(\);\s*$/,'')+'\nglobalThis.tabTest={handle};',context);
  const run=(action,payload)=>context.tabTest.handle({id:'job',action,payload},P.defaults(),{base:'http://fixture',session:'fixture'});
  return {run,tabs,windows,calls,marks,timers,clock,chrome,context,documents,authorizations};
}
const captures=h=>h.calls.filter(c=>c[0]==='capture');

test('a capture that finds no painted frame right after restoring Cindy\'s window is retried once',async()=>{
  const h=harness();const capture=h.chrome.tabs.captureVisibleTab;let failures=1;
  h.chrome.tabs.captureVisibleTab=async(...args)=>{if(failures-->0){h.calls.push(['capture',args[0],'failed']);throw new Error('Failed to capture tab: unknown error');}return capture(...args);};
  const shot=await h.run('screenshot',{url:'https://example.test/agent',tabId:10});
  assert.equal(shot.ok,true,JSON.stringify(shot));assert.equal(shot.data,'AAAA');
  assert.equal(captures(h).length,4);
  assert.deepEqual(h.authorizations,Array.from({length:8},()=>({id:'job',url:'https://example.test/agent'})));
  assert.ok(h.timers.includes(500),'waits for the window to paint before the second try');
  // Shown unfocused for the capture only, minimized again afterwards, Cindy's mark back on the page.
  assert.deepEqual(plain(h.calls.find(c=>c[0]==='windows.update')),['windows.update',500,{state:'normal',focused:false}]);
  assert.equal(h.windows.get(500).state,'minimized');
  assert.equal(h.marks.at(-1),'shown');
  assert.equal(h.calls.some(c=>c[0]==='windows.update' && c[1]===1),false,'the user\'s window is untouched');
});

test('a frame that never comes is retried only once and reported with a fixed cause, not Chrome\'s text',async()=>{
  const h=harness();
  h.chrome.tabs.captureVisibleTab=async windowId=>{h.calls.push(['capture',windowId]);throw new Error('Failed to capture tab: view is invisible');};
  const shot=await h.run('screenshot',{url:'https://example.test/agent',tabId:10});
  assert.equal(shot.ok,false);assert.equal(shot.error,'CHROME_OPERATION_FAILED');assert.equal(shot.cause,'FRAME_NOT_READY');
  assert.equal(shot.execution,'not_executed');assert.equal(shot.retryable,false);
  assert.match(shot.message,/FRAME_NOT_READY/);assert.match(shot.message,/snapshot/);
  assert.doesNotMatch(shot.message,/view is invisible|Browser access failed/);
  assert.equal(captures(h).length,2);
  assert.equal(h.windows.get(500).state,'minimized');assert.equal(h.marks.at(-1),'shown');
});

test('the retry shares the first capture\'s 12 s deadline, and none starts when too little is left',async()=>{
  const h=harness();const capture=h.chrome.tabs.captureVisibleTab;let failures=1;h.clock.now=1000000;
  h.chrome.tabs.captureVisibleTab=async(...args)=>{if(failures-->0){h.clock.now+=3000;throw new Error('Failed to capture tab: unknown error');}return capture(...args);};
  assert.equal((await h.run('screenshot',{url:'https://example.test/agent',tabId:10})).ok,true);
  assert.deepEqual(h.timers.filter(ms=>ms>=5000 && ms<=12000),[12000,12000,...Array(13).fill(9000)],'the second try gets only what is left');
  const late=harness();late.clock.now=1000000;
  late.chrome.tabs.captureVisibleTab=async windowId=>{late.calls.push(['capture',windowId]);late.clock.now+=11000;throw new Error('Failed to capture tab: unknown error');};
  const shot=await late.run('screenshot',{url:'https://example.test/agent',tabId:10});
  assert.equal(shot.cause,'FRAME_NOT_READY');assert.equal(captures(late).length,1);
  assert.equal(late.windows.get(500).state,'minimized');assert.equal(late.marks.at(-1),'shown');
});

test('a refusal is not retried and its page URL never reaches the result',async()=>{
  const h=harness();
  h.chrome.tabs.captureVisibleTab=async windowId=>{h.calls.push(['capture',windowId]);throw new Error('Cannot access contents of url "https://example.test/private/reset?token=fixture-secret". Extension manifest must request permission to access this host.');};
  const shot=await h.run('screenshot',{url:'https://example.test/agent',tabId:10});
  assert.equal(shot.error,'CHROME_OPERATION_FAILED');assert.equal(shot.cause,'PERMISSION_DENIED');
  assert.equal(captures(h).length,1);
  assert.doesNotMatch(JSON.stringify(shot),/example\.test|fixture-secret|private/);
  assert.equal(h.windows.get(500).state,'minimized');assert.equal(h.marks.at(-1),'shown');
});

test('the per-second capture limit still waits for the next slot',async()=>{
  const h=harness();const capture=h.chrome.tabs.captureVisibleTab;let failures=2;
  h.clock.now=1000000;
  const schedule=h.context.setTimeout;
  h.context.setTimeout=(fn,ms)=>schedule(()=>{h.clock.now+=ms;fn();},ms);
  h.chrome.tabs.captureVisibleTab=async(...args)=>{if(failures-->0){h.calls.push(['capture',args[0],'limited']);throw new Error('This request exceeds the MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND quota.');}return capture(...args);};
  const shot=await h.run('screenshot',{url:'https://example.test/user',tabId:1});
  assert.equal(shot.ok,true,JSON.stringify(shot));assert.equal(captures(h).length,5);
  assert.equal(h.timers.filter(ms=>ms===550).length,4);
});

function assertWithheld(h,shot,error='SCREENSHOT_TARGET_CHANGED') {
  assert.equal(shot.ok,false);
  assert.equal(shot.error,error);
  assert.equal(shot.retryable,false);
  assert.equal(shot.execution,'not_executed');
  assert.equal('data' in shot,false);
  assert.doesNotMatch(JSON.stringify(shot),/example.test|private-image/);
  assert.equal(h.windows.get(500).state,'minimized');
  assert.equal(h.marks.at(-1),'shown');
  assert.equal(h.chrome.webNavigation.onCommitted.listeners.size,0);
  assert.equal(h.chrome.tabs.onActivated.listeners.size,1);
}

for (const [scenario,change,message] of [
  ['switches tabs',h=>{h.tabs.get(10).active=false;},'Failed to capture tab: unknown error'],
  ['reloads the same URL',h=>h.documents.set(10,'different-doc'),'Failed to capture tab: unknown error'],
  ['closes the tab',h=>h.tabs.delete(10),'This request exceeds the MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND quota.'],
  ['changes URL',h=>{h.tabs.get(10).url='https://example.test/another-page';},'Failed to capture tab: unknown error'],
]) {
  test('screenshot does not retry when the target '+scenario+' during the wait',async()=>{
    const h=harness();
    const schedule=h.context.setTimeout;
    h.context.setTimeout=(fn,ms)=>schedule(()=>{if(ms===500 || ms===550)change(h);fn();},ms);
    h.chrome.tabs.captureVisibleTab=async windowId=>{h.calls.push(['capture',windowId]);throw new Error(message);};
    const shot=await h.run('screenshot',{url:'https://example.test/agent',tabId:10});
    assertWithheld(h,shot);
    assert.equal(captures(h).length,1);
    assert.equal(h.authorizations.length,1);
  });
}

test('screenshot withholds an image if the active tab changes and returns before capture settles',async()=>{
  const h=harness();
  h.chrome.tabs.captureVisibleTab=async windowId=>{
    h.chrome.tabs.onActivated.emit({windowId,tabId:11});
    h.chrome.tabs.onActivated.emit({windowId,tabId:10});
    return 'data:image/png;base64,private-image';
  };
  assertWithheld(h,await h.run('screenshot',{url:'https://example.test/agent',tabId:10}));
  assert.equal(h.authorizations.length,1);
});

test('screenshot rechecks the active tab even if it changes while authorization is in flight',async()=>{
  const h=harness();
  const fetch=h.context.fetch;
  h.context.fetch=async(url,options)=>{
    const response=await fetch(url,options);
    if(url.endsWith('/authorize'))h.tabs.get(10).active=false;
    return response;
  };
  assertWithheld(h,await h.run('screenshot',{url:'https://example.test/agent',tabId:10}));
  assert.equal(captures(h).length,0);
});

for (const afterCapture of [false,true]) {
  test('screenshot fails closed if authorization ends '+(afterCapture?'before image release':'before retry'),async()=>{
    const h=harness();
    const fetch=h.context.fetch;
    h.context.fetch=async(url,options)=>h.authorizations.length === 1
      ? {ok:false,json:async()=>({error:'JOB_EXPIRED'})} : fetch(url,options);
    h.chrome.tabs.captureVisibleTab=async windowId=>{
      h.calls.push(['capture',windowId]);
      if(!afterCapture)throw new Error('Failed to capture tab: unknown error');
      return 'data:image/png;base64,private-image';
    };
    assertWithheld(h,await h.run('screenshot',{url:'https://example.test/agent',tabId:10}),'SCREENSHOT_AUTH_UNVERIFIED');
    assert.equal(captures(h).length,1);
  });
}

test('Chrome errors map to fixed causes; our own codes pass through; other actions keep their own wording',async()=>{
  const h=harness();const cause=h.context.chromeErrorCause;
  for(const [text,expected] of [
    ['Failed to capture tab: unknown error','FRAME_NOT_READY'],
    ['No active web contents to capture','FRAME_NOT_READY'],
    ['No tab with id: 12.','TAB_OR_WINDOW_GONE'],
    ['No window with id: 500.','TAB_OR_WINDOW_GONE'],
    ["Either the '<all_urls>' or 'activeTab' permission is required.",'PERMISSION_DENIED'],
    ['Cannot access a chrome:// URL','PERMISSION_DENIED'],
    ['Frame with ID 0 is showing error page','PAGE_UNAVAILABLE'],
    ['Tabs cannot be edited right now (user may be dragging a tab).','BROWSER_BUSY'],
    ['Could not establish connection. Receiving end does not exist.','SCRIPT_CONNECTION_LOST'],
    ['FRAME_DEADLINE','FRAME_DEADLINE'],
    ['something new from Chrome at https://example.test/x','UNKNOWN'],
  ])assert.equal(cause(new Error(text)),expected,text);
  assert.equal(cause(undefined),'UNKNOWN');assert.equal(cause('No tab with id: 3.'),'TAB_OR_WINDOW_GONE');
  // "unknown error" outside a capture is not a missing frame: the generic cause, no screenshot advice.
  h.chrome.tabs.update=async()=>{throw new Error('Failed: unknown error');};
  const focus=await h.run('focus',{url:'https://example.test/agent',tabId:10});
  assert.equal(focus.error,'CHROME_OPERATION_FAILED');assert.equal(focus.cause,'UNKNOWN');assert.doesNotMatch(focus.message,/snapshot|screenshot/);
  h.chrome.tabs.remove=async id=>{throw new Error('No tab with id: '+id+'.');};
  const closed=await h.run('close',{url:'https://example.test/agent',tabId:10});
  assert.equal(closed.cause,'TAB_OR_WINDOW_GONE');assert.match(closed.message,/browser_tabs/);
  // Known codes keep their own error and message.
  h.chrome.tabs.captureVisibleTab=()=>Promise.reject(new Error('SCREENSHOT_TIMEOUT'));
  const late=await h.run('screenshot',{url:'https://example.test/user',tabId:1});
  assert.equal(late.error,'SCREENSHOT_TIMEOUT');assert.equal('cause' in late,false);
});

test('scroll amount is validated: direction, pixels and deltas within bounds',()=>{
  const base={url:'https://example.test/feed',kind:'scroll'};
  for(const extra of [{},{direction:'up'},{direction:'right',pixels:1200},{pixels:1},{deltaY:-20000},{deltaX:250.5,deltaY:0}])P.validate('scroll',{...base,...extra});
  assert.throws(()=>P.validate('scroll',{...base,direction:'sideways'}),/direction/);
  assert.throws(()=>P.validate('scroll',{...base,pixels:0}),/pixels/);
  assert.throws(()=>P.validate('scroll',{...base,pixels:20001}),/pixels/);
  assert.throws(()=>P.validate('scroll',{...base,pixels:'600'}),/pixels/);
  assert.throws(()=>P.validate('scroll',{...base,deltaY:Infinity}),/deltaY/);
  assert.throws(()=>P.validate('scroll',{...base,deltaX:-20001}),/deltaX/);
  const tool=JSON.parse(fs.readFileSync(new URL('../my-browser/ghost.json',import.meta.url),'utf8')).tools.find(t=>t.name==='browser_act');
  for(const key of ['direction','pixels','deltaX','deltaY'])assert.ok(tool.parameters.properties[key],key);
});

// The in-page half: pageOperation on a fake page whose viewport is 800×1000 over a 1000×5000 document.
function page() {
  const start=source.indexOf('async function pageOperation(');
  const end=source.indexOf('\nconst LINK_URL_MAX',start);
  const box=(name,{scrollWidth,scrollHeight,clientWidth,clientHeight,overflowX='visible',overflowY='visible'})=>{
    const node={name,nodeType:1,isConnected:true,scrollLeft:0,scrollTop:0,scrollWidth,scrollHeight,clientWidth,clientHeight,style:{overflowX,overflowY,display:'block',visibility:'visible'},parentElement:null,calls:[],
      getRootNode(){return ctx.document;},
      scrollBy(o){node.calls.push(plain(o));node.scrollLeft=Math.min(Math.max(0,node.scrollLeft+o.left),scrollWidth-clientWidth);node.scrollTop=Math.min(Math.max(0,node.scrollTop+o.top),scrollHeight-clientHeight);}};
    return node;
  };
  const html=box('html',{scrollWidth:1000,scrollHeight:5000,clientWidth:800,clientHeight:1000});
  const body=box('body',{scrollWidth:1000,scrollHeight:5000,clientWidth:1000,clientHeight:5000});body.parentElement=html;
  const feed=box('feed',{scrollWidth:400,scrollHeight:3000,clientWidth:400,clientHeight:600,overflowY:'auto'});feed.parentElement=body;
  const item=box('item',{scrollWidth:400,scrollHeight:100,clientWidth:400,clientHeight:100});item.parentElement=feed;
  const shadowRoot={host:feed};
  const shadowItem=box('shadowItem',{scrollWidth:400,scrollHeight:100,clientWidth:400,clientHeight:100});shadowItem.getRootNode=()=>shadowRoot;
  // A light-DOM item slotted into a component whose own shadow root scrolls around the <slot>.
  const panel=box('panel',{scrollWidth:400,scrollHeight:2000,clientWidth:400,clientHeight:500,overflowY:'auto'});
  const component=box('component',{scrollWidth:400,scrollHeight:500,clientWidth:400,clientHeight:500});component.parentElement=body;
  const slot=box('slot',{scrollWidth:400,scrollHeight:2000,clientWidth:400,clientHeight:2000});slot.parentElement=panel;
  const slotted=box('slotted',{scrollWidth:400,scrollHeight:100,clientWidth:400,clientHeight:100});slotted.parentElement=component;slotted.assignedSlot=slot;
  const win={scrollX:0,scrollY:0,calls:[],scrollBy(o){win.calls.push(plain(o));win.scrollX=Math.min(Math.max(0,win.scrollX+o.left),200);win.scrollY=Math.min(Math.max(0,win.scrollY+o.top),4000);}};
  const ctx={
    chrome:{runtime:{sendMessage:(_m,cb)=>cb('https://example.test/feed')}},
    getComputedStyle:node=>node.style,
    document:{querySelector:s=>({'#feed':feed,'#item':item,'#shadow-item':shadowItem})[s]||null,scrollingElement:html,documentElement:html,body,activeElement:null},
    location:{href:'https://example.test/feed'},navigator:{platform:'MacIntel'},
    Element:class{},HTMLInputElement:class{},HTMLTextAreaElement:class{},HTMLSelectElement:class{},
    __myBrowserSnapshot:{url:'https://example.test/feed',refs:new Map([['e1',item],['e2',shadowItem],['e3',slotted]])},
  };
  ctx.window=win;
  vm.runInNewContext(source.slice(start,end)+'\nglobalThis.run=pageOperation;',ctx);
  const run=payload=>ctx.run({id:'j',action:'scroll',payload:{url:'https://example.test/feed',...payload}}).then(plain);
  return {run,win,feed,html,panel};
}

test('scroll with no amount keeps the old 600 px step down the page and reports where it ended',async()=>{
  const p=page();
  const done=await p.run({});
  assert.equal(done.ok,true,JSON.stringify(done));assert.equal(done.execution,'executed');assert.equal(done.target,'page');
  assert.deepEqual(p.win.calls,[{left:0,top:600,behavior:'instant'}]);
  assert.deepEqual(done.scroll,{x:0,y:600,maxX:200,maxY:4000,movedX:0,movedY:600,atTop:false,atBottom:false,atLeft:true,atRight:false});
});

test('scroll follows direction and pixels, and explicit deltas take precedence',async()=>{
  const p=page();
  await p.run({direction:'down',pixels:3800});
  const up=await p.run({direction:'up',pixels:300});
  assert.deepEqual(p.win.calls.at(-1),{left:0,top:-300,behavior:'instant'});assert.equal(up.scroll.y,3500);
  const right=await p.run({direction:'right'});
  assert.deepEqual(p.win.calls.at(-1),{left:600,top:0,behavior:'instant'});
  assert.equal(right.scroll.x,200);assert.equal(right.scroll.movedX,200);assert.equal(right.scroll.atRight,true);
  const delta=await p.run({direction:'up',pixels:50,deltaX:0,deltaY:900});
  assert.deepEqual(p.win.calls.at(-1),{left:0,top:900,behavior:'instant'});
  assert.equal(delta.scroll.y,4000);assert.equal(delta.scroll.movedY,500);assert.equal(delta.scroll.atBottom,true);
  const end=await p.run({deltaY:400});
  assert.equal(end.scroll.movedY,0);assert.equal(end.scroll.atBottom,true);
});

test('a ref or selector scrolls the nearest scrollable box around it, across shadow roots',async()=>{
  const p=page();
  const byRef=await p.run({ref:'e1',direction:'down',pixels:1000});
  assert.equal(byRef.target,'element');assert.deepEqual(p.feed.calls,[{left:0,top:1000,behavior:'instant'}]);
  assert.equal(p.win.calls.length,0,'the page itself does not move');
  assert.deepEqual(byRef.scroll,{x:0,y:1000,maxX:0,maxY:2400,movedX:0,movedY:1000,atTop:false,atBottom:false,atLeft:true,atRight:true});
  const shadow=await p.run({ref:'e2',deltaY:5000});
  assert.equal(shadow.target,'element');assert.equal(shadow.scroll.atBottom,true);
  // The feed only scrolls vertically, so a horizontal scroll from inside it moves the page.
  const sideways=await p.run({selector:'#item',direction:'right',pixels:100});
  assert.equal(sideways.target,'page');assert.deepEqual(p.win.calls,[{left:100,top:0,behavior:'instant'}]);
  const slottedDone=await p.run({ref:'e3',deltaY:700});
  assert.equal(slottedDone.target,'element');assert.deepEqual(p.panel.calls,[{left:0,top:700,behavior:'instant'}]);assert.equal(slottedDone.scroll.y,700);
  const self=await p.run({selector:'#feed',direction:'up',pixels:20000});
  assert.equal(self.target,'element');assert.equal(self.scroll.atTop,true);
});

test('a selector that matches nothing scrolls nothing; a stale ref is refused as before',async()=>{
  const p=page();
  const missing=await p.run({selector:'#gone'});
  assert.equal(missing.ok,false);assert.equal(missing.error,'ELEMENT_NOT_FOUND');assert.equal(missing.execution,'not_executed');
  const stale=await p.run({ref:'e9'});
  assert.equal(stale.error,'STALE_REF');
  assert.equal(p.win.calls.length,0);assert.equal(p.feed.calls.length,0);
});

test('a successful API replay of an old unmarked frame is withheld',async()=>{
  const h=harness();
  h.chrome.tabs.captureVisibleTab=async()=> 'data:image/png;base64,AAAA';
  assertWithheld(h,await h.run('screenshot',{url:'https://example.test/agent',tabId:10}),'SCREENSHOT_FRAME_UNVERIFIED');
});

const screenshot = h => h.run('screenshot',{url:'https://example.test/agent',tabId:10});

for (const x of [0,31,120,235,255]) {
  test('the clean frame cannot replay even one changed pixel at x='+x,async()=>{
    const h=harness();
    h.context.frame.edit=(data,bits)=>{if(bits.length!==32)data[4*x]=1;};
    const result=await screenshot(h);
    assertWithheld(h,result,'SCREENSHOT_FRAME_UNVERIFIED');
    assert.match(result.message,/Retry once.*snapshot/);
    assert.equal(captures(h).length,6);
    assert.equal(h.context.frame.phase,null);
  });
}

test('a transient stale final frame requires two fresh probes on retry',async()=>{
  const h=harness(),patterns=new Set();
  h.context.frame.edit=(data,bits)=>{
    if(bits.length===32)patterns.add(bits);
    else if(patterns.size===2)data[0]=1;
  };
  assert.equal((await screenshot(h)).data,'AAAA');
  assert.equal(patterns.size,4);
  assert.equal(captures(h).length,6);
});

test('overlapping probe regions fail without releasing a candidate',async()=>{
  const h=harness();
  h.context.frame.width=67;
  assertWithheld(h,await screenshot(h),'SCREENSHOT_FRAME_UNVERIFIED');
  assert.equal(captures(h).length,4);
});

for(const denied of [2,3,4,5,6]) {
  test('authorization recheck '+denied+' prevents further captures and delivery',async()=>{
    const h=harness(),fetch=h.context.fetch;
    h.context.fetch=async(...args)=>h.authorizations.length===denied ? {ok:false} : fetch(...args);
    assertWithheld(h,await screenshot(h),'SCREENSHOT_AUTH_UNVERIFIED');
    assert.equal(captures(h).length,Math.ceil(denied/2));
    assert.equal(h.context.frame.phase,null);
  });
}

test('concurrent requests cannot replace an active probe',async()=>{
  const h=harness(),capture=h.chrome.tabs.captureVisibleTab;
  let concurrent;
  h.chrome.tabs.captureVisibleTab=async(...args)=>{
    concurrent ??= screenshot(h);
    return capture(...args);
  };
  assert.equal((await screenshot(h)).ok,true);
  assert.equal((await concurrent).error,'SCREENSHOT_FRAME_UNVERIFIED');
  assert.equal(captures(h).length,3);
});

test('rate limit and missing frame share one retry allowance across probes',async()=>{
  const h=harness(),capture=h.chrome.tabs.captureVisibleTab;
  let n=0;
  h.chrome.tabs.captureVisibleTab=async(...args)=>{
    n++;
    if(n===1)throw Error('This request exceeds the MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND quota.');
    if(n===2 || n===4)throw Error('Failed to capture tab: view is invisible');
    return capture(...args);
  };
  assert.equal((await screenshot(h)).cause,'FRAME_NOT_READY');
  assert.equal(n,4);
});

test('adjacent expanded regions still cover the entire candidate',async()=>{
  const h=harness();
  h.context.frame.width=68;
  assert.equal((await screenshot(h)).ok,true);
});

test('a residual first probe in both later images is rejected',async()=>{
  const h=harness();
  let first;
  h.context.frame.edit=data=>{
    if(h.context.frame.x===0 && h.context.frame.phase===null && !first)first=data.slice();
    else for(let i=0;i<data.length;i++)data[i]|=first[i];
  };
  assertWithheld(h,await screenshot(h),'SCREENSHOT_FRAME_UNVERIFIED');
});

test('a page without a painted probe returns no image and releases the lock',async()=>{
  const h=harness(),script=h.chrome.scripting.executeScript;
  h.chrome.scripting.executeScript=async options=>options.args[3]?script(options):[{result:null}];
  assertWithheld(h,await screenshot(h),'SCREENSHOT_FRAME_UNVERIFIED');
  assert.equal(captures(h).length,0);
  h.chrome.scripting.executeScript=script;
  assert.equal((await screenshot(h)).ok,true);
});

test('a failed decoder cannot return the captured payload or leak an exception',async()=>{
  const h=harness();
  h.context.createImageBitmap=async()=>{throw Error('private-image');};
  assertWithheld(h,await screenshot(h),'SCREENSHOT_FRAME_UNVERIFIED');
  assert.equal(captures(h).length,2);
});

test('switching away and back during final decode invalidates the result',async()=>{
  const h=harness();
  h.context.frame.edit=(_,bits)=>{
    if(bits.length!==32){
      h.chrome.tabs.onActivated.emit({windowId:500,tabId:11});
      h.chrome.tabs.onActivated.emit({windowId:500,tabId:10});
    }
  };
  assertWithheld(h,await screenshot(h));
  assert.equal(captures(h).length,3);
});

test('the previous round cannot supply the next probe image',async()=>{
  const h=harness(),capture=h.chrome.tabs.captureVisibleTab;
  let first,n=0;
  h.chrome.tabs.captureVisibleTab=async(...args)=>{
    const image=await capture(...args);
    n++;
    if(n===1)first=image;
    return n===1?image:first;
  };
  assertWithheld(h,await screenshot(h),'SCREENSHOT_FRAME_UNVERIFIED');
  assert.equal(n,3);
});

test('zoomed-out probes remain readable but still require all 32 bits',()=>{
  const {hasProbe}=harness().context;
  const bits='10110001'.repeat(4);
  const pixels=new Uint32Array(32*16);
  for(let i=0;i<pixels.length;i++){
    const bit=bits[Math.floor(i/128)*8+Math.floor(i%32/4)];
    pixels[i]=bit==='1'?0xff999999:0xff666666;
  }
  for(const dpr of [0.25,0.5,2/3]){
    const rect=[0,0,32/dpr,16/dpr],frame={width:32,height:16,pixels};
    assert.equal(hasProbe(frame,rect,bits,dpr),true);
    assert.equal(hasProbe(frame,rect,bits.slice(0,-1)+'0',dpr),false);
  }
});

test('frame probes stay visible above modal and fullscreen content at reduced zoom',
  {skip:!process.env.PLAYWRIGHT_CORE,timeout:60000},async()=>{
    const {chromium}=require(process.env.PLAYWRIGHT_CORE);
    const browser=await chromium.launch({headless:true});
    try {
      const {screenshotProbe,hasProbe,screenshotPixels}=harness().context;
      for(const dpr of [1,2/3,0.5,0.25]){
        const page=await browser.newPage({viewport:{width:1000,height:560},deviceScaleFactor:dpr});
        await page.setContent('<style>dialog::backdrop{background:green}</style><dialog><button>OK</button></dialog><canvas id="player"></canvas>');
        // Exercise the actual injected function and pixel reader in Chromium.
        await page.addScriptTag({content:[screenshotProbe,hasProbe,screenshotPixels].join('\n')});
        for(const fullscreen of [false,true]){
          await page.evaluate(async fullscreen=>{
            const dialog=document.querySelector('dialog');
            if(!fullscreen)return dialog.showModal();
            dialog.close();
            await document.querySelector('#player').requestFullscreen();
          },fullscreen);
          const state=()=>page.evaluate(()=>[document.querySelector('dialog').open,document.fullscreenElement?.id,document.activeElement.tagName]);
          const before=await state();
          assert.equal(before[0],!fullscreen);
          if(fullscreen)assert.equal(before[1],'player');
          for(const phase of [0,1]){
            const bits='10110001'.repeat(4);
            const probe=await page.evaluate(([phase,bits])=>screenshotProbe(phase,bits,Date.now()+500,false),[phase,bits]);
            const image=await page.screenshot({scale:'device'});
            const matched=await page.evaluate(async({probe,bits,url})=>{
              const frame=await screenshotPixels(url,'png',probe.view);
              return hasProbe(frame,probe.rect,bits,devicePixelRatio);
            },{probe,bits,url:'data:image/png;base64,'+image.toString('base64')});
            assert.equal(matched,true,JSON.stringify({dpr,fullscreen,phase}));
            await page.evaluate(bits=>screenshotProbe(0,bits,0,true),bits);
            assert.equal(await page.locator('canvas').count(),1);
            assert.deepEqual(await state(),before);
          }
        }
        await page.close();
      }
    } finally { await browser.close(); }
  });
