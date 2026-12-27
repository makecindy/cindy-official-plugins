import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs/promises';
const source=await fs.readFile(new URL('../my-browser/extension/content.js',import.meta.url),'utf8');
const settle=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(send=async()=>({enabled:false}),preferences={},page={}){
  const hostname=page.hostname||'example.test';
  const timers=new Map(),sent=[],listeners=new Set(),nodes=[],storageListeners=new Set(),documentHandlers={};let sequence=0,stored={...preferences};
  class Node extends EventTarget {
    constructor(){super();nodes.push(this);this.handlers={};this.attrs={};this.children=[];this.className='';this.isConnected=true;this.style={props:Object.create(null),setProperty(k,v){this.props[k]=v;},getPropertyValue(k){return this.props[k]||'';},removeProperty(k){delete this.props[k];}};}
    dataset={};textContent='';
    addEventListener(name,fn){this.handlers[name]=fn;super.addEventListener(name,fn);}
    append(...items){for(const n of items){if(n.parentNode)n.parentNode.children=n.parentNode.children.filter(child=>child!==n);this.children.push(n);n.parentNode=this;n.isConnected=true;}}
    setAttribute(k,v){this.attrs[k]=v;} remove(){this.isConnected=false;} attachShadow(){return new Node();}
    querySelector(sel){
      if(typeof sel==='string'&&sel.startsWith('.')){
        const cls=sel.slice(1);
        const match=n=>typeof n.className==='string'&&n.className.split(/\s+/).includes(cls);
        const walk=list=>{for(const n of list||[]){if(match(n))return n;const found=walk(n.children);if(found)return found;}return null;};
        return walk(this.children);
      }
      return {disabled:false};
    }
    querySelectorAll(){return [];}
    replaceChildren(...items){for(const n of this.children)n.isConnected=false;this.children=items;for(const n of items)n.isConnected=true;}
    closest(){return null;} getClientRects(){return [];}
    getBoundingClientRect(){return {top:0,bottom:0,left:0,right:0,width:0,height:0};}
  }
  const document=new EventTarget();let video=null;document.querySelector=sel=>page.video&&/(^|,)\s*video\b/.test(sel)?(video||=new Node()):null;document.title='Fixture';
  const addDocumentListener=document.addEventListener.bind(document);
  document.addEventListener=(name,fn,options)=>{documentHandlers[name]=fn;addDocumentListener(name,fn,options);};
  document.querySelectorAll=()=>[];
  document.createElement=document.createElementNS=()=>new Node();document.documentElement=new Node();document.body=new Node();
  function setPreferences(value){const oldValue=stored;stored={...value};for(const fn of storageListeners)fn({cindyReadingPreferences:{oldValue,newValue:stored}},'local');}
  const chrome={runtime:{id:'fixture',getURL:p=>'chrome-extension://fixture/'+p,sendMessage:m=>{sent.push(m);return send(m);},onMessage:{addListener:fn=>listeners.add(fn),removeListener:fn=>listeners.delete(fn)}},storage:{local:{get:async()=>({cindyReadingPreferences:{...stored}}),set:async data=>setPreferences(data.cindyReadingPreferences)},onChanged:{addListener:fn=>storageListeners.add(fn),removeListener:fn=>storageListeners.delete(fn)}}};
  const context={chrome,document,Event,window:new EventTarget(),location:{href:'https://'+hostname+'/start',hostname,origin:'https://'+hostname},AbortController,getComputedStyle:()=>({backgroundColor:'rgb(255,255,255)'}),CindyLearning:{uuid:()=> 'fixture-request-'+(++sequence),validTarget:()=>false,languageName:v=>v},CindyUI:{copy:()=>({close:"Close"}),css:'',languagePicker:()=>new Node(),error:()=>'err'},speechSynthesis:{cancel(){}},MutationObserver:class{observe(){} disconnect(){}},setInterval:fn=>{timers.set(++sequence,fn);return sequence;},clearInterval:id=>timers.delete(id),clearTimeout(){},setTimeout};
  vm.runInNewContext(source,context);
  return {chrome,context,timers,sent,listeners,nodes,documentHandlers,setPreferences,preferences:()=>stored};
}

function dragSelection(f){
  f.context.window.getSelection=()=>({anchorNode:{parentElement:{closest:()=>null,innerText:'Fixture text'}},toString:()=> 'Fixture text'});
  f.context.innerWidth=1200;f.context.innerHeight=800;
  const event={isTrusted:true,button:0,clientX:20,clientY:20,composedPath:()=>[]};
  f.documentHandlers.mousedown(event);
  f.documentHandlers.mousemove({...event,clientX:80});
  f.documentHandlers.mouseup({...event,clientX:80});
}
const visibleSelectionButtons=f=>f.nodes.filter(n=>n.dataset.cindySelectionEntry==='true'&&n.isConnected);

test('selection popup is off by default and a saved opt-in is read without opening a panel',async()=>{
  const disabled=fixture(),enabled=fixture(undefined,{selectionButton:true});await settle();
  dragSelection(disabled);dragSelection(enabled);
  assert.equal(visibleSelectionButtons(disabled).length,0);
  assert.equal(visibleSelectionButtons(enabled).length,1);
});

test('selection preference changes hide a visible popup and apply to later drags',async()=>{
  const f=fixture(undefined,{selectionButton:true});await settle();dragSelection(f);
  assert.equal(visibleSelectionButtons(f).length,1);
  f.setPreferences({selectionButton:false});
  assert.equal(visibleSelectionButtons(f).length,0);
  dragSelection(f);assert.equal(visibleSelectionButtons(f).length,0);
  f.setPreferences({selectionButton:true});dragSelection(f);
  assert.equal(visibleSelectionButtons(f).length,1);
});

test('a late startup preference read cannot undo a newer storage change',async()=>{
  let resolveRead;const f=fixture();
  f.chrome.storage.local.get=()=>new Promise(resolve=>{resolveRead=resolve;});await settle();
  f.setPreferences({selectionButton:false});
  resolveRead({cindyReadingPreferences:{selectionButton:true}});await settle();
  dragSelection(f);assert.equal(visibleSelectionButtons(f).length,0);
});

test('configure keeps a newer selection setting while legacy preferences are pending',async()=>{
  let resolveLegacy;
  const f=fixture(m=>m.request?.op==='preferences'?new Promise(resolve=>{resolveLegacy=resolve;}):Promise.resolve({ok:true,enabled:false}),{selectionButton:true});
  await settle();const replies=[];
  [...f.listeners][0]({type:'cindy-ui',action:'open'},{id:'fixture'},r=>replies.push(r));
  await settle();assert.equal(typeof resolveLegacy,'function');
  f.setPreferences({selectionButton:false});
  resolveLegacy({ok:true,target:'zh-CN'});await settle();await settle();
  assert.equal(replies[0]?.ok,true);
  dragSelection(f);assert.equal(visibleSelectionButtons(f).length,0);
});

test('configure preserves a saved selection setting when no update intervenes',async()=>{
  const f=fixture(async()=>({ok:true,enabled:false}),{selectionButton:true});await settle();
  [...f.listeners][0]({type:'cindy-ui',action:'open'},{id:'fixture'},()=>{});
  await settle();await settle();
  dragSelection(f);assert.equal(visibleSelectionButtons(f).length,1);
});

test('a reloaded extension leaves no URL polling or page listeners after runtime disappears',async()=>{
  const f=fixture();await settle();const tick=[...f.timers.values()][0];
  f.chrome.runtime=undefined;f.context.location.href+='?photo=1';
  assert.doesNotThrow(tick);assert.equal(f.timers.size,0);
  const count=f.sent.length;f.context.document.dispatchEvent(new Event('yt-navigate-finish'));tick();await settle();
  assert.equal(f.sent.length,count,'invalidated script never sends again');
});
// Bug regression (review 2026-10-29): any page script could dispatch the start event and make the
// live content script tear itself down (the "Cindy is operating this page" mark vanished until reload).
test('a forged start event cannot retire a live content script; an orphaned copy still leaves',async()=>{
  const f=fixture();await settle();
  assert.equal(f.timers.size,1);assert.equal(f.listeners.size,1);
  f.context.document.dispatchEvent(new Event('cindy-content-script-start'));await settle();
  assert.equal(f.timers.size,1,'the live copy keeps polling');assert.equal(f.listeners.size,1,'and keeps its runtime listener');
  // After an extension reload this copy's context is gone: the new copy's announcement retires it at once.
  f.chrome.runtime=undefined;
  f.context.document.dispatchEvent(new Event('cindy-content-script-start'));
  assert.equal(f.timers.size,0);
});
test('synchronous invalidation during video-state send is caught and disposes the old script',async()=>{
  let invalidate=false;const f=fixture(()=>{if(invalidate)throw Error('Extension context invalidated.');return Promise.resolve({enabled:false});});await settle();
  const tick=[...f.timers.values()][0];invalidate=true;f.context.location.href+='?photo=2';
  assert.doesNotThrow(tick);await settle();assert.equal(f.timers.size,0);assert.equal(f.listeners.size,0);
});
test('a temporary message failure does not disable a valid extension context',async()=>{
  let unavailable=true;const f=fixture(()=>{if(unavailable)throw Error('Could not establish connection. Receiving end does not exist.');return Promise.resolve({enabled:false});});await settle();
  assert.equal(f.timers.size,1);assert.equal(f.listeners.size,1);
  unavailable=false;f.context.location.href+='?photo=3';[...f.timers.values()][0]();await settle();
  assert.ok(f.sent.some(m=>m.type==='cindy-video-state'));assert.equal(f.timers.size,1);
});
test('a late startup reply after invalidation cannot reopen UI or restart polling',async()=>{
  let resolve;const f=fixture(()=>new Promise(r=>{resolve=r;}));await settle();
  f.chrome.runtime=undefined;[...f.timers.values()][0]();resolve({enabled:true});await settle();assert.equal(f.timers.size,0);
});

// Automatic subtitles on single-player sites must not override page translation.
function watchPage(f){const counts={observe:0,disconnect:0};f.context.MutationObserver=class{observe(){counts.observe++;}disconnect(){counts.disconnect++;}};return counts;}
test('an enabled per-site translation wins over default-on subtitles on a video site',{timeout:5000},async()=>{
  const f=fixture(async m=>m.request?.op==='translate'?{ok:true,translations:[]}:{ok:true,enabled:false},{autoSites:{'https://vimeo.com':true}},{hostname:'vimeo.com',video:true});
  const page=watchPage(f);await settle();await settle();await settle();
  assert.equal(page.observe,1,'the page is translated');assert.equal(page.disconnect,0,'subtitles did not replace it');
});
test('turning automatic subtitles on does not interrupt a page translation in progress',{timeout:5000},async()=>{
  const f=fixture(async m=>m.request?.op==='translate'?new Promise(()=>{}):{ok:true,enabled:false},{autoVideo:false},{hostname:'vimeo.com',video:true});
  const page=watchPage(f);await settle();
  [...f.listeners][0]({type:'cindy-ui',action:'translate-page'},{id:'fixture'},()=>{});await settle();await settle();
  assert.equal(page.observe,1);
  f.setPreferences({...f.preferences(),autoVideo:true});await settle();await settle();await settle();
  assert.equal(page.disconnect,0,'the reader keeps the page translation');
});

test('native cues share safe markup cleanup and disabled YouTube auto-open stops retry polling',()=>{
  assert.match(source,/text:L\.cleanSubtitleText\(c\.text\)\.slice\(0,4000\)/);
  assert.match(source,/if\(!siteEnabled&&!videoEnabled\)\{[\s\S]*?if\(youtube\)prefs\.autoVideo=false;[\s\S]*?nextAutoAttempt=Date\.now\(\)\+5000;[\s\S]*?return;/);
});

test('an interrupted panel open cannot recreate removed UI when its config reply arrives',async()=>{
  let resolveConfig;const f=fixture(m=>m.type==='cindy-learning'?new Promise(r=>{resolveConfig=r;}):Promise.resolve({enabled:false}));await settle();
  const replies=[];[...f.listeners][0]({type:'cindy-ui',action:'open'},{id:'fixture'},r=>replies.push(r));await settle();
  f.chrome.runtime=undefined;[...f.timers.values()][0]();resolveConfig({ok:true,locale:'en'});await settle();
  assert.equal(f.timers.size,0);assert.deepEqual(replies,[]);
});
test('translate-page issued while config is pending still runs after configure finishes',async()=>{
  let resolveConfig;const observed=[];
  const configReady=new Promise(r=>{resolveConfig=r;});
  const f=fixture(m=>{
    if(m.type==='cindy-learning'){
      if(m.request?.op==='config')return configReady;
      return Promise.resolve({ok:true,translations:['x']});
    }
    return Promise.resolve({enabled:false});
  });
  f.context.MutationObserver=class{observe(target){observed.push(target);}disconnect(){}};
  await settle();
  const replies=[];const listener=[...f.listeners][0];
  listener({type:'cindy-ui',action:'open'},{id:'fixture'},r=>replies.push(['open',r]));await settle();
  listener({type:'cindy-ui',action:'translate-page'},{id:'fixture'},r=>replies.push(['translate',r]));await settle();
  assert.equal(observed.length,0,'translate must wait for the in-flight config');
  resolveConfig({ok:true,locale:'en',features:[]});
  await settle();await settle();await settle();
  assert.equal(replies.length,2);
  assert.equal(replies[0][0],'open');assert.equal(replies[1][0],'translate');
  assert.equal(replies[1][1]?.ok,true);
  assert.ok(observed.includes(f.context.document.body),'queued translate-page must start page translation');
});

test('closing during shared setup discards all waiting clicks but permits a new click',async()=>{
  let resolveConfig;let observed=0;
  const config=new Promise(r=>{resolveConfig=r;});
  const f=fixture(m=>m.request?.op==='config'?config:Promise.resolve({ok:true,enabled:false}));
  f.context.MutationObserver=class{observe(){observed++;}disconnect(){}};
  await settle();const listener=[...f.listeners][0],replies=[];
  listener({type:'cindy-ui',action:'open'},{id:'fixture'},r=>replies.push(r));await settle();
  listener({type:'cindy-ui',action:'translate-page'},{id:'fixture'},r=>replies.push(r));await settle();
  const close=f.nodes.find(n=>n.attrs['aria-label']==='Close');
  close.handlers.click({isTrusted:true});await settle();
  resolveConfig({ok:true,locale:'en'});await settle();await settle();
  assert.equal(replies.length,2);assert.equal(observed,0,'dismissed translate never starts');
  listener({type:'cindy-ui',action:'translate-page'},{id:'fixture'},r=>replies.push(r));
  await settle();await settle();assert.equal(observed,1,'a new explicit click works');
});

test('restore and settings complete while the previous model request is pending',async()=>{
  let resolveModel;const pending=new Promise(r=>{resolveModel=r;});
  const f=fixture(m=>m.request?.op==='translate'?pending:Promise.resolve({ok:true,enabled:false}));
  const paragraph={innerText:'Visible paragraph',closest:()=>null,getClientRects:()=>[{}],querySelector:()=>null,getBoundingClientRect:()=>({top:1,bottom:50})};
  f.context.innerHeight=800;f.context.document.body.querySelectorAll=()=>[paragraph];
  await settle();const listener=[...f.listeners][0],replies=[];
  listener({type:'cindy-ui',action:'translate-page'},{id:'fixture'},r=>replies.push(['first',r]));await settle();await settle();
  assert.ok(f.sent.some(m=>m.request?.op==='translate'));assert.equal(replies.length,0);
  listener({type:'cindy-ui',action:'translate-page'},{id:'fixture'},r=>replies.push(['restore',r]));await settle();await settle();
  assert.equal(replies[0]?.[0],'restore');assert.ok(f.sent.some(m=>m.type==='cindy-cancel'));
  listener({type:'cindy-ui',action:'settings'},{id:'fixture'},r=>replies.push(['settings',r]));await settle();await settle();
  assert.equal(replies[1]?.[0],'settings');
  resolveModel({ok:true,translations:['late']});await settle();assert.equal(replies[2]?.[0],'first');
});

test('restore does not wait for an in-flight page translation request',async()=>{
  let resolveConfig,resolveTranslate;let translates=0;
  const configReady=new Promise(r=>{resolveConfig=r;});
  const f=fixture(m=>{
    if(m.type==='cindy-learning'){
      if(m.request?.op==='config')return configReady;
      if(m.request?.op==='translate'){translates++;return new Promise(r=>{resolveTranslate=r;});}
      return Promise.resolve({ok:true});
    }
    return Promise.resolve({enabled:false});
  });
  f.context.innerHeight=800;f.context.innerWidth=1200;
  f.context.MutationObserver=class{observe(){} disconnect(){}};
  const paragraph={innerText:'Hello from the fixture page',getClientRects:()=>[{}],getBoundingClientRect:()=>({top:10,bottom:40,left:0,right:100,width:100,height:30}),closest:()=>null,querySelector:()=>null,isConnected:true,hasAttribute:()=>false,after(){}};
  f.context.document.body.querySelectorAll=()=>[paragraph];
  await settle();
  const replies=[];const listener=[...f.listeners][0];
  resolveConfig({ok:true,locale:'en',features:[]});
  listener({type:'cindy-ui',action:'translate-page'},{id:'fixture'},r=>replies.push(['start',r]));
  await settle();await settle();
  assert.equal(translates,1);
  listener({type:'cindy-ui',action:'translate-page'},{id:'fixture'},r=>replies.push(['restore',r]));
  await settle();await settle();
  assert.equal(replies.some(r=>r[0]==='restore'&&r[1]?.ok),true,'restore must finish while translation is still pending');
  assert.equal(translates,1,'restore cancels rather than queueing behind the model');
  resolveTranslate({ok:true,translations:['x']});
  await settle();
});
test('restoring an in-flight page translation lets the next translate start immediately',async()=>{
  const pending=[];let translates=0;
  const f=fixture(m=>{
    if(m.type==='cindy-learning'){
      if(m.request?.op==='config')return Promise.resolve({ok:true,locale:'en',features:[]});
      if(m.request?.op==='translate'){translates++;return new Promise(r=>pending.push(r));}
      return Promise.resolve({ok:true});
    }
    return Promise.resolve({enabled:false});
  });
  f.context.innerHeight=800;f.context.innerWidth=1200;
  f.context.MutationObserver=class{observe(){} disconnect(){}};
  const paragraph={innerText:'Hello from the fixture page',getClientRects:()=>[{}],getBoundingClientRect:()=>({top:10,bottom:40,left:0,right:100,width:100,height:30}),closest:()=>null,querySelector:()=>null,isConnected:true,hasAttribute:()=>false,after(){}};
  f.context.document.body.querySelectorAll=()=>[paragraph];
  await settle();
  const replies=[];const listener=[...f.listeners][0];
  listener({type:'cindy-ui',action:'translate-page'},{id:'fixture'},r=>replies.push(['start',r]));
  await settle();await settle();
  assert.equal(translates,1);
  listener({type:'cindy-ui',action:'translate-page'},{id:'fixture'},r=>replies.push(['restore',r]));
  await settle();await settle();
  listener({type:'cindy-ui',action:'translate-page'},{id:'fixture'},r=>replies.push(['restart',r]));
  await settle();await settle();
  assert.equal(translates,2,'restore must drop the running lock so a new translate can start');
  assert.equal(replies.some(r=>r[0]==='restart'),false,'restart must wait for the new model request');
  pending[0]({ok:true,translations:['stale']});
  await settle();await settle();
  assert.equal(replies.some(r=>r[0]==='restart'),false,'a stale reply must not finish the new session');
  pending[1]({ok:true,translations:['fresh']});
  await settle();await settle();
  assert.equal(replies.some(r=>r[0]==='restart'&&r[1]?.ok),true);
});
test('a pending selection reply does not error after switching to page translation',async()=>{
  let resolveSelection;let pageTranslates=0;
  const f=fixture(m=>{
    if(m.type==='cindy-learning'){
      if(m.request?.op==='config')return Promise.resolve({ok:true,locale:'en',features:[]});
      if(m.request?.op==='translate'&&m.request?.text)return new Promise(r=>{resolveSelection=r;});
      if(m.request?.op==='translate'&&m.request?.texts){pageTranslates++;return new Promise(()=>{});}
      return Promise.resolve({ok:true});
    }
    return Promise.resolve({enabled:false});
  });
  f.context.innerHeight=800;f.context.innerWidth=1200;
  f.context.window.getSelection=()=>({toString:()=>'selected phrase',anchorNode:{parentElement:{closest:()=>null,innerText:'selected phrase'}}});
  const paragraph={innerText:'Hello from the fixture page',getClientRects:()=>[{}],getBoundingClientRect:()=>({top:10,bottom:40,left:0,right:100,width:100,height:30}),closest:()=>null,querySelector:()=>null,isConnected:true,hasAttribute:()=>false,after(){}};
  f.context.document.body.querySelectorAll=()=>[paragraph];
  await settle();
  const replies=[];const listener=[...f.listeners][0];
  listener({type:'cindy-ui',action:'selection'},{id:'fixture'},r=>replies.push(['selection',r]));
  await settle();await settle();
  const status=f.nodes.find(n=>n.attrs.role==='status');
  listener({type:'cindy-ui',action:'translate-page'},{id:'fixture'},r=>replies.push(['page',r]));
  await settle();await settle();
  assert.equal(pageTranslates,1);
  resolveSelection({ok:true,translations:['late selection']});
  await settle();await settle();
  assert.equal(replies.find(r=>r[0]==='selection')?.[1]?.ok,true);
  assert.notEqual(status?.className,'status error');
  assert.notEqual(status?.textContent,'err');
});
test('hiding the panel while config is pending drops queued translate-page',async()=>{
  let resolveConfig;const observed=[];
  const configReady=new Promise(r=>{resolveConfig=r;});
  const f=fixture(m=>{
    if(m.type==='cindy-learning'){
      if(m.request?.op==='config')return configReady;
      return Promise.resolve({ok:true,translations:['x']});
    }
    return Promise.resolve({enabled:false});
  });
  f.context.MutationObserver=class{observe(target){observed.push(target);}disconnect(){}};
  await settle();
  const replies=[];const listener=[...f.listeners][0];
  listener({type:'cindy-ui',action:'open'},{id:'fixture'},r=>replies.push(['open',r]));await settle();
  listener({type:'cindy-ui',action:'translate-page'},{id:'fixture'},r=>replies.push(['translate',r]));await settle();
  const ev=new Event('keydown');ev.key='Escape';f.context.document.dispatchEvent(ev);
  resolveConfig({ok:true,locale:'en',features:[]});
  await settle();await settle();await settle();
  assert.equal(observed.length,0,'closed panel must not start queued translation');
});

test('a newer copy of the content script announcing itself disposes the running one',async()=>{
  // Bug regression (2026-10-28): after an extension reload the old copy kept mounting player entries.
  // The reload invalidates the old copy's extension context; the new copy's announcement then retires it
  // at once instead of on its next poll.
  const f=fixture();await settle();assert.equal(f.timers.size,1);
  f.chrome.runtime=undefined;
  f.context.document.dispatchEvent(new Event('cindy-content-script-start'));
  assert.equal(f.timers.size,0);
});
test('the brand icon is inlined and no extension resource is web-accessible',async()=>{
  const manifest=JSON.parse(await fs.readFile(new URL('../my-browser/extension/manifest.json',import.meta.url),'utf8'));
  assert.equal(manifest.web_accessible_resources,undefined);
  assert.equal(manifest.content_scripts[0].js[0],'brand-icon.js');
  const icon=await fs.readFile(new URL('../my-browser/extension/brand-icon.js',import.meta.url),'utf8');
  assert.match(icon,/globalThis\.CindyBrandIcon='data:image\/png;base64,[A-Za-z0-9+\/=]+'/);
  assert.match(source,/globalThis\.CindyBrandIcon\|\|api\.runtime\.getURL/);
});

// Regression: ownership used to be invisible in the tab strip unless the user found and granted
// tabGroups. Exercise the real content-script message entry and DOM in Chromium, without that API.
test('tab titles mark ownership by default and restore on takeover or extension disposal',{
  skip:!process.env.PLAYWRIGHT_CORE,timeout:30000,
},async t=>{
  const {createRequire}=await import('node:module');
  const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE);
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH});
  t.after(()=>browser.close());
  for(const colorScheme of ['light','dark']){
    const page=await browser.newPage({colorScheme});
    await page.route('https://example.test/**',route=>route.fulfill({contentType:'text/html',body:'<title>Original</title><button id="takeover">Take over</button>'}));
    await page.goto('https://example.test/');
    async function loadContent(){
      await page.evaluate(()=>{
        globalThis.sent=[];
        globalThis.browser={runtime:{id:'fixture',getURL:()=>'',onMessage:{addListener(fn){globalThis.command=fn;},removeListener(){}},
          async sendMessage(m){sent.push(m);return m.type==='cindy-learning'?{ok:true,locale:'zh-CN',features:[]}:{ok:true,opened:false};}},
          storage:{local:{async get(){return {cindyReadingPreferences:{autoVideo:false}};}},onChanged:{addListener(){},removeListener(){}}}};
      });
      for(const name of ['brand-icon','learning-core','subtitle-playback','ui','reading-ui','content'])
        await page.addScriptTag({path:new URL('../my-browser/extension/'+name+'.js',import.meta.url).pathname});
    }
    await loadContent();
    const mark=()=>page.evaluate(()=>new Promise(resolve=>command({type:'cindy-agent-mark',opened:true},{id:'fixture'},resolve)));
    assert.equal(await page.title(),'Original','user tabs stay unchanged');
    await mark();assert.equal(await page.title(),'[Cindy] Original');
    await mark();assert.equal(await page.title(),'[Cindy] Original','repeated messages do not stack prefixes');
    await page.evaluate(()=>{document.title='Updated';});
    await page.waitForFunction(()=>document.title==='[Cindy] Updated');
    await page.evaluate(()=>document.querySelector('title').remove());
    await page.waitForFunction(()=>document.title==='[Cindy]');
    await page.evaluate(()=>{document.title='Latest';document.getElementById('takeover').click();});
    await page.waitForFunction(()=>document.title==='[Cindy] Latest');
    await page.locator('#takeover').click();
    assert.equal(await page.title(),'Latest','real user input restores the latest site title');
    await mark();assert.equal(await page.title(),'Latest','late ownership messages cannot undo takeover');
    await page.evaluate(()=>{document.title='User title';});
    assert.equal(await page.title(),'User title');
    assert.equal(await page.evaluate(()=>sent.filter(m=>m.type==='cindy-user-took-over').length),1);
    await page.evaluate(()=>new Promise(resolve=>command({type:'cindy-ui',action:'settings'},{id:'fixture'},resolve)));
    // Settings live in the side panel now; the page only asks the extension to open it there.
    await page.waitForFunction(()=>sent.some(m=>m.type==='cindy-open-sidepanel'&&m.view==='settings'));
    // Bound the fixture itself so a regression cannot hang the browser.
    await page.reload();
    await loadContent();
    await page.evaluate(()=>{
      globalThis.restores=0;
      new MutationObserver(()=>{
        if(document.title!=='Original'&&restores<50){restores++;document.title='Original';}
      }).observe(document.head,{childList:true,subtree:true,characterData:true});
    });
    await mark();
    const restores=await page.evaluate(()=>globalThis.restores);
    assert.ok(restores>0&&restores<50);
    assert.equal(await page.title(),'Original');
    await mark();
    assert.equal(await page.evaluate(()=>globalThis.restores),restores,'repeated marks cannot restart the loop');
    await page.locator('#takeover').click();
    assert.equal(await page.evaluate(()=>sent.filter(m=>m.type==='cindy-user-took-over').length),1);
    // A fresh document obtains ownership again through the normal message path.
    await page.reload();
    await page.evaluate(()=>{
      globalThis.browser={runtime:{id:'fixture',getURL:()=>'',onMessage:{addListener(fn){globalThis.command=fn;},removeListener(){}},async sendMessage(m){return m.type==='cindy-agent-tab'?{opened:true}:{ok:true,locale:'en'};}},storage:{local:{async get(){return {};}},onChanged:{addListener(){},removeListener(){}}}};
    });
    for(const name of ['brand-icon','learning-core','subtitle-playback','ui','reading-ui','content'])
      await page.addScriptTag({path:new URL('../my-browser/extension/'+name+'.js',import.meta.url).pathname});
    await page.waitForFunction(()=>document.title==='[Cindy] Original');
    await page.evaluate(()=>{browser.runtime.id=undefined;document.dispatchEvent(new Event('cindy-content-script-start'));});
    assert.equal(await page.title(),'Original','extension disposal removes its own title prefix');
    await page.close();
  }
});

test('activity badge links to the active task without leaking clicks or triggering takeover',{
  skip:!process.env.PLAYWRIGHT_CORE,timeout:30000,
},async t=>{
  const {createRequire}=await import('node:module');
  const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE);
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH});
  t.after(()=>browser.close());
  for(const [colorScheme,locale] of [['light','zh-CN'],['dark','en']]){
    const page=await browser.newPage({colorScheme,viewport:{width:1280,height:720}});
    await page.route('https://example.test/**',route=>route.fulfill({contentType:'text/html',body:'<title>Original</title><button id="top-bar" style="position:fixed;top:0;left:0;width:100%;height:48px">Top bar</button>'}));
    await page.goto('https://example.test/');
    await page.evaluate(loc=>{
      globalThis.sent=[];
      globalThis.topBarEvents=0;
      document.getElementById('top-bar').addEventListener('click',()=>{globalThis.topBarEvents++;});
      document.getElementById('top-bar').addEventListener('pointerdown',()=>{globalThis.topBarEvents++;});
      globalThis.browser={runtime:{id:'fixture',getURL:()=>'',onMessage:{addListener(fn){globalThis.command=fn;},removeListener(){}},
        async sendMessage(m){sent.push(m);return m.type==='cindy-learning'?{ok:true,locale:loc,features:[]}:{ok:true,opened:false};}},
        storage:{local:{async get(){return {cindyReadingPreferences:{autoVideo:false}};}},onChanged:{addListener(){},removeListener(){}}}};
    },locale);
    for(const name of ['brand-icon','learning-core','subtitle-playback','ui','reading-ui','content'])
      await page.addScriptTag({path:new URL('../my-browser/extension/'+name+'.js',import.meta.url).pathname});

    // Without task:true (older Cindy host), clicks pass right through to the underlying page.
    await page.evaluate(()=>new Promise(resolve=>command({type:'cindy-agent-mark',ms:20000},{id:'fixture'},resolve)));
    await page.mouse.click(640,22);
    assert.equal(await page.evaluate(()=>globalThis.topBarEvents>0),true,'non-task badge lets clicks reach the page');
    assert.equal(await page.evaluate(()=>sent.some(m=>m.type==='cindy-open-agent-task')),false);

    // With opened:true + task:true, clicking the badge asks to open the task without leaking to the page or taking over.
    await page.evaluate(()=>{globalThis.topBarEvents=0;});
    await page.evaluate(()=>new Promise(resolve=>command({type:'cindy-agent-mark',opened:true},{id:'fixture'},resolve)));
    await page.evaluate(()=>new Promise(resolve=>command({type:'cindy-agent-mark',ms:20000,task:true},{id:'fixture'},resolve)));
    assert.equal(await page.title(),'[Cindy] Original');

    // Untrusted synthetic clicks on the host element must not open a task.
    await page.evaluate(()=>{document.querySelector('[data-cindy-agent-mark]')?.dispatchEvent(new MouseEvent('click',{bubbles:true}));});
    assert.equal(await page.evaluate(()=>sent.some(m=>m.type==='cindy-open-agent-task')),false);

    // Real click on the pill sends cindy-open-agent-task, keeps [Cindy] title, and does not hit #top-bar.
    await page.mouse.click(640,22);
    await page.waitForFunction(()=>sent.filter(m=>m.type==='cindy-open-agent-task').length===1);
    assert.equal(await page.evaluate(()=>globalThis.topBarEvents),0,'badge click never leaks to page controls behind it');
    assert.equal(await page.evaluate(()=>sent.some(m=>m.type==='cindy-user-took-over')),false,'badge click never marks tab as user-claimed');
    assert.equal(await page.title(),'[Cindy] Original');

    // Coordinate hit-testing skips the Cindy mark host and reaches #top-bar underneath.
    const hitId=await page.evaluate(()=>{
      const node=document.elementsFromPoint(640,22).find(n=>!n.hasAttribute('data-cindy-agent-mark')&&!n.hasAttribute('data-cindy-agent-tab'));
      return node?.id||null;
    });
    assert.equal(hitId,'top-bar');

    // Clearing the mark removes the host after fade-out.
    await page.evaluate(()=>new Promise(resolve=>command({type:'cindy-agent-mark',clear:true},{id:'fixture'},resolve)));
    await page.waitForFunction(()=>!document.querySelector('[data-cindy-agent-mark]'));
    await page.close();
  }
});
