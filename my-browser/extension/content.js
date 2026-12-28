'use strict';
(() => {
  if(globalThis.__cindyReading)return;
  const api=globalThis.browser||globalThis.chrome,L=globalThis.CindyLearning,U=globalThis.CindyUI;
  if(!api?.runtime?.id)return;
  const brandURL=globalThis.CindyBrandIcon||api.runtime.getURL('icons/48.png'),lifecycle=new AbortController();
  globalThis.__cindyReading=true;
  let disposed=false,navigationTimer,preferenceRevision=0,playerSubtitleButtonReady=false;
  // A fresh copy of this script (extension update or reload) tells the copy still running on the page to
  // leave. The page shares the DOM and can dispatch the same event, and neither sender's event is trusted,
  // so the event only asks each copy to check itself: a copy whose extension context is gone (the old one)
  // leaves; a live copy ignores it, whoever sent it. The old copy cannot read any extension-only token
  // (its chrome.* APIs are invalidated), so its own liveness is the one signal a page cannot forge.
  document.dispatchEvent(new Event('cindy-content-script-start'));
  document.addEventListener('cindy-content-script-start',()=>{runtimeReady();},{signal:lifecycle.signal});
  function runtimeReady(){if(disposed)return false;if(!api?.runtime?.id||typeof api.runtime.sendMessage!=='function'){dispose();return false;}return true;}
  async function extensionCall(fn){
    // Defer even synchronous API access so callers can catch invalid contexts.
    await Promise.resolve();
    if(!runtimeReady())throw Error('REQUEST_CANCELLED');
    try{const result=await fn();if(!runtimeReady())throw Error('REQUEST_CANCELLED');return result;}
    catch(e){if(!api?.runtime?.id||/extension context invalidated/i.test(e?.message||'')){dispose();throw Error('REQUEST_CANCELLED');}throw e;}
  }
  const sendMessage=message=>extensionCall(()=>api.runtime.sendMessage(message));
  function dispose(){
    if(disposed)return;disposed=true;panelEpoch++;generation++;lifecycle.abort();clearInterval(navigationTimer);
    requests.clear();progressHandlers.clear();stopPage();stopVideo();
    for(const rec of translations.values())unpresent(rec);translations.clear();
    for(const entry of document.querySelectorAll('[data-cindy-player-entry]'))entry.remove();
    selectionButton?.remove();selectionButton=null;host?.remove();host=null;shadow=null;footer=null;status=null;
    clearTimeout(agentMarkTimer);agentMark?.remove();agentMark=null;agentLabelNode=agentLabelText=agentTaskAction=agentTaskText=null;openedMark?.remove();openedMark=null;clearOpenedTitle();
    try{api?.runtime?.onMessage?.removeListener(onRuntimeMessage);api?.storage?.onChanged?.removeListener(onPreferencesChanged);}catch{}
  }
  let localeKnown=false,subtitleCacheSupported=false,expandedLanguages=false,prefs={selectionButton:false,playerSubtitleButton:true,videoTarget:'zh-CN',videoMode:'both',videoSize:'medium',autoVideo:true,bufferPause:false,backgroundFill:false,captionTheme:'dark',autoSites:{}},selectionPoint=null,configuring=null,subtitleSegmentation=false,subtitleEditorial=false,locale=/^zh/i.test(globalThis.navigator?.language||'')?'zh-CN':'en',t=U.copy(locale),target='zh-CN',host,shadow,body,status,footer,cancelButton,selected='',selectedContext='',lastResult='',taskKey='',taskPayload='',generation=0,translated=false;
  let cueMedia,cueMediaSource='',video,cues=[],activeCue=-1,repeat=false,autoPause=false,previousCue=-1,videoHandler,videoSession,videoTimer;
  const progressHandlers=new Map(),requests=new Set(),translations=new Map();let observer,translateRunning=null;
  function el(tag,text,cls){const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;}
  function button(text,fn,cls=''){const b=el('button',text,cls);b.type='button';b.addEventListener('click',e=>{if(e.isTrusted&&runtimeReady())Promise.resolve().then(fn).catch(report);});return b;}
  function report(e){if(disposed)return;const code=e?.message||e,message=code==='TIMEOUT'&&videoSession&&!cues.some(c=>c.translation)?U.subtitleStatusCopy(locale).emptyTimeout:U.error(code,locale,e?.reason),detail=U.errorDetail(code,e?.reason);videoSession?.overlay?.notify(message,true,detail);if(status){status.textContent=message;status.title=detail;status.className='status error';updateFooter();}}
  function note(text){if(disposed)return;const failed=videoSession?.chunks?.find(c=>c.error);videoSession?.overlay?.notify(failed?U.error(failed.error,locale):text,!!failed);if(!status)return;status.textContent=text;status.className='status';updateFooter();}
  function updateFooter(){if(!footer)return;cancelButton.hidden=!requests.size;footer.hidden=!requests.size&&!status.textContent;}
  function isolateHost(node,layout){node.style.setProperty('all','initial','important');for(const [key,value]of Object.entries(layout))node.style.setProperty(key,value,'important');}
  // Cindy's silhouette with a caption bubble: whose subtitles these are, in any language. The bubble
  // turns Cindy red while Cindy subtitles are on.
  function captionIcon(active){const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');
    const node=(tag,attrs)=>{const n=document.createElementNS(ns,tag);for(const [k,v] of Object.entries(attrs))n.setAttribute(k,v);return n;};
    if(globalThis.CindyMarkPath)svg.append(node('path',{d:globalThis.CindyMarkPath,fill:'currentColor',transform:'translate(10.5 11) scale(0.78) translate(-11.97 -11.58)'}));
    svg.append(node('rect',{x:'13.2',y:'14.2',width:'9.6',height:'7.4',rx:'1.8',fill:active?'#F70121':'currentColor',stroke:'#000','stroke-opacity':'.35','stroke-width':'.6'}),
      node('rect',{x:'15',y:'16.5',width:'6',height:'1.2',rx:'.6',fill:active?'#fff':'#111'}),node('rect',{x:'15',y:'18.6',width:'4',height:'1.2',rx:'.6',fill:active?'#fff':'#111'}));
    return svg;}
  function iconButton(label,path,fn){const b=button('',fn,'quiet icon');b.setAttribute('aria-label',label);b.title=label;const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');const shape=document.createElementNS(svg.namespaceURI,'path');shape.setAttribute('d',path);svg.append(shape);b.append(svg);return b;}
  // X plays many videos under one page address, so a video is identified by its
  // media id (shared by reposts) or its post, never by the feed's URL.
  const xSite=/(^|\.)(x|twitter)\.com$/.test(location.hostname);
  // Adapted players. anchor: the site's captions control, Cindy's button goes beside it; barEnd: when that
  // control is missing, the end of the control bar instead (see barEnd).
  // hide: the site's own caption layer. floating: no stable control bar, so the entry sits on the video.
  // multi: several players per page, each with its own entry. external: captions come from site-captions.js.
  const site=[
    {id:'youtube',host:/(^|\.)(youtube|youtube-nocookie)\.com$/,player:'#movie_player,.html5-video-player',bar:'.ytp-right-controls',hide:'.ytp-caption-window-container'},
    {id:'x',host:/(^|\.)(x|twitter)\.com$/,player:'[data-testid="videoPlayer"]',anchor:'[data-testid="captions"]',barEnd:true,multi:true},
    {id:'vimeo',host:/(^|\.)vimeo\.com$/,player:'.player,#player',anchor:'button[data-cc-button]',hide:'.vp-captions'},
    {id:'ted',host:/(^|\.)ted\.com$/,player:'media-controller',anchor:'button[aria-label="Subtitles"]',hide:'div:has(> span > .whitespace-pre-line)'},
    {id:'bilibili',host:/(^|\.)bilibili\.com$/,player:'.bpx-player-container',anchor:'.bpx-player-ctrl-subtitle',hide:'.bpx-player-subtitle-wrap',external:true},
    {id:'tiktok',host:/(^|\.)tiktok\.com$/,player:'[class*="DivVideoPlayerContainer"]',hide:'[class*="DivCaptionContainer"]',floating:true,multi:true,external:true},
    {id:'dailymotion',host:/(^|\.)dailymotion\.com$/,player:'.player.video_player',hide:'.subtitles_placeholder',floating:true,external:true},
  ].find(entry=>entry.host.test(location.hostname))||{id:'generic',player:'#movie_player,.html5-video-player',bar:'.ytp-right-controls',hide:'.ytp-caption-window-container'};
  // Sites with one main player start subtitles on their own. X and TikTok are scrolling feeds: starting there
  // would translate every video scrolled past, so they wait for the player button.
  const youtubeSite=site.id==='youtube',autoVideoSite=['youtube','vimeo','ted','bilibili','dailymotion'].includes(site.id),inFrame=!!window.parent&&window.parent!==window;
  const playerSelector=site.player;
  // Embeds that run this script in their own frame (see manifest) and so mount the in-player entry.
  const framedPlayers='iframe[src*="youtube.com/embed/"],iframe[src*="youtube-nocookie.com/embed/"],iframe[src*="player.vimeo.com/video/"]';
  const embeddedPlayers='iframe[src*="youtube.com/embed/"],iframe[src*="youtube-nocookie.com/embed/"],iframe[src*="player.vimeo.com/video/"],iframe[src*="geo.dailymotion.com/player/"],iframe[src*="player.bilibili.com/player.html"]';
  // Both ids a player can be known by: its media (from the poster, the stream or the thumbnail the
  // feed draws before playing) and the post holding it (its timestamp links to it). A player outside
  // any post (the media viewer) takes the post from the address; one inside a post never does, or a
  // reply's video would pass for the post the page is about.
  function xVideoIds(media){
    const thumb=/\/(?:amplify_video_thumb|ext_tw_video_thumb|tweet_video_thumb|amplify_video|ext_tw_video|tweet_video)\/(\d{1,25})\//;
    const box=media.closest('[data-testid="videoPlayer"],[data-testid="videoComponent"]');
    const sources=[media.poster,media.currentSrc,media.getAttribute('src'),...[...media.querySelectorAll('source')].map(s=>s.src),...(box?[...box.querySelectorAll('img')].map(i=>i.currentSrc||i.src):[])];
    const mediaId=sources.map(s=>String(s||'').match(thumb)?.[1]).find(Boolean);
    const post=media.closest('article,[data-testid="tweet"]');
    const link=post?[...post.querySelectorAll('time')].map(t=>t.closest('a[href*="/status/"]')).find(Boolean)?.getAttribute('href'):location.pathname;
    const postId=link?.match(/\/status\/(\d{1,25})/)?.[1];
    return {media:mediaId&&'x:'+mediaId,post:postId&&'x:'+postId};
  }
  const xVideoId=media=>{const ids=xVideoIds(media);return ids.media||ids.post;};
  // Where a Cindy button sits in the site's own control bar. X only renders its
  // bar while the pointer is over the player, so a missing slot is normal there.
  function controlSlot(player){
    const bar=site.bar&&player?.querySelector(site.bar);if(bar)return {parent:bar,before:bar.firstChild};
    let node=site.anchor&&player?.querySelector(site.anchor)||(site.barEnd?barEnd(player):null);
    while(node&&node.parentElement&&node.parentElement!==player&&node.parentElement.children.length===1)node=node.parentElement;
    return node?.parentElement?{parent:node.parentElement,before:node}:null;
  }
  // X leaves its captions button out of some players whose video still carries a caption track.
  // The entry then sits before the bar's last button (fullscreen), in the row showing "0:08 / 0:40":
  // no labels, so any interface language works, and still only where there are captions to read.
  function barEnd(player){
    const media=player?.querySelector('video'),buttons=player?.querySelectorAll('button');
    if(!buttons?.length||![...(media?.textTracks||[])].some(x=>(x.kind==='subtitles'||x.kind==='captions')&&x.label!=='clone'))return null;
    let node=buttons[buttons.length-1];
    while(node.parentElement&&node.parentElement!==player&&node.parentElement.children.length===1)node=node.parentElement;
    return node.parentElement!==player&&/\d:\d\d\s*\/\s*\d+:\d\d/.test(node.parentElement?.textContent||'')?node:null;
  }
  // Walks shadow roots too: BBC, Reddit and Archive.org keep their <video> inside web components.
  function allMedia(){
    const found=[];
    const walk=(scope,depth)=>{for(const node of scope.querySelectorAll('*')){if(node.tagName==='VIDEO'||node.tagName==='AUDIO')found.push(node);let shadow=node.shadowRoot;if(!shadow&&node instanceof HTMLElement&&api.dom?.openOrClosedShadowRoot){try{shadow=api.dom.openOrClosedShadowRoot(node);}catch{}}if(shadow&&depth<8)walk(shadow,depth+1);}};
    walk(document,0);return found;
  }
  function pageVideoId(media){
    if(videoSession?.videoId)return videoSession.videoId;
    if(site.multi){
      // A session keeps the identity it first sent, so its passages stay in one task and cache.
      // A feed's address names no video: an unrecognised player gets its own identity rather than sharing the page's.
      const id=xSite?xVideoId(media):undefined;if(!videoSession||media!==video)return id;
      videoSession.videoId=id||site.id+':s-'+L.uuid();return videoSession.videoId;
    }
    if(youtubeSite&&inFrame){const id=location.pathname.match(/\/embed\/([\w-]{1,48})/)?.[1];return id?'youtube:'+id:undefined;}
    return undefined;
  }
  function source(){const videoId=video?pageVideoId(video):undefined;return {url:location.href,title:document.title.slice(0,500),...(video?{time:video.currentTime}:{}),...(videoId?{videoId}:{})};}
  async function request(req,onProgress){
    const id=L.uuid(),url=location.href;requests.add(id);if(onProgress)progressHandlers.set(id,onProgress);updateFooter();
    try{const r=await sendMessage({type:'cindy-learning',id,request:{...(!['config','preferences'].includes(req.op)?{target}:{}),...req,source:req.source||source()}});if(location.href!==url)throw Error('PAGE_CHANGED');if(!r?.ok)throw Object.assign(Error(r?.error||'MODEL_UNAVAILABLE'),{stage:r?.stage,reason:r?.reason});return r;}
    finally{requests.delete(id);progressHandlers.delete(id);updateFooter();}
  }
  function cancel(){generation++;for(const id of requests)sendMessage({type:'cindy-cancel',id}).catch(()=>{});requests.clear();progressHandlers.clear();updateFooter();}
  function speak(text,language){speechSynthesis.cancel();const u=new SpeechSynthesisUtterance(text);u.lang=language||target;u.rate=0.9;speechSynthesis.speak(u);}
  async function configure(){
    if(configuring)return configuring;
    configuring=(async()=>{const r=await request({op:'config'});subtitleSegmentation=r.features?.includes('subtitle-segmentation-v1')===true;subtitleEditorial=r.features?.includes('subtitle-editorial-v1')===true;subtitleCacheSupported=r.features?.includes('subtitle-cache-v1')===true;expandedLanguages=r.features?.includes('language-target-v1')===true;locale=r.locale||'en';localeKnown=true;t=U.copy(locale);
      const prefRevision=preferenceRevision;
      const stored=(await extensionCall(()=>api.storage.local.get('cindyReadingPreferences'))).cindyReadingPreferences||{};
      const legacy=stored.webTarget?{}:await request({op:'preferences'});
      const selectionButtonEnabled=prefRevision===preferenceRevision?stored.selectionButton===true:prefs.selectionButton;
      const playerSubtitleButtonEnabled=prefRevision===preferenceRevision?stored.playerSubtitleButton!==false:prefs.playerSubtitleButton;
      target=L.validTarget(stored.webTarget)?stored.webTarget:L.validTarget(legacy.target)?legacy.target:'zh-CN';
      prefs={selectionButton:selectionButtonEnabled,playerSubtitleButton:playerSubtitleButtonEnabled,webTarget:target,webMode:stored.webMode==='translation'?'translation':'both',videoTarget:L.validTarget(stored.videoTarget)?stored.videoTarget:target,videoMode:stored.videoMode==='original'?'off':['both','translation','off'].includes(stored.videoMode)?stored.videoMode:'both',lastVideoMode:stored.lastVideoMode==='translation'?'translation':'both',videoSize:['small','medium','large'].includes(stored.videoSize)?stored.videoSize:'medium',autoVideo:stored.autoVideo!==false,bufferPause:stored.bufferPause===true,backgroundFill:stored.backgroundFill===true,captionTheme:stored.captionTheme==='light'?'light':'dark',autoSites:stored.autoSites&&typeof stored.autoSites==='object'?stored.autoSites:{}};
      playerSubtitleButtonReady=true;syncPlayerSubtitleButton();
    })();try{await configuring;}finally{configuring=null;}
  }
  let preferenceSave=Promise.resolve();
  function savePreferences(changes={}){
    preferenceSave=preferenceSave.catch(()=>{}).then(async()=>{
      const stored=(await extensionCall(()=>api.storage.local.get('cindyReadingPreferences'))).cindyReadingPreferences||{};
      const merged={...stored,...changes};
      if(changes.autoSites){const autoSites={...(stored.autoSites&&typeof stored.autoSites==='object'?stored.autoSites:{})};for(const [origin,value]of Object.entries(changes.autoSites)){if(value===undefined)delete autoSites[origin];else autoSites[origin]=value;}merged.autoSites=autoSites;}
      await extensionCall(()=>api.storage.local.set({cindyReadingPreferences:merged}));
      Object.assign(prefs,merged);prefs.autoSites=merged.autoSites&&typeof merged.autoSites==='object'?merged.autoSites:{};
    });
    return preferenceSave;
  }
  // Same-language automatic sessions leave the site's captions alone, regardless of display mode.
  function captionsEnabled(){return prefs.videoMode!=='off'&&!videoSession?.sameLanguage;}
  function needsTranslation(){if(videoSession?.sameLanguage)return false;return prefs.videoMode==='both'||prefs.videoMode==='translation';}
  function field(label,control){const row=el('div',undefined,'field');row.append(el('span',label),control);return row;}
  function switchControl(label,value,change){const b=button('',()=>{const next=b.getAttribute('aria-checked')!=='true';b.setAttribute('aria-checked',String(next));return change(next);},'switch');b.setAttribute('role','switch');b.setAttribute('aria-label',label);b.setAttribute('aria-checked',String(value));return b;}
  // One switch for a new subtitle language, whether chosen here or in another tab: forget the old machine
  // translation and re-judge whether the captions are already in that language, or a page that skipped
  // translation would never start it.
  function reapplyVideoTarget(value){if(!videoSession)return;videoSession.machineCues=[];videoSession.fullTranscript=false;videoSession.nextRead=0;videoSession.sameLanguage=!!(videoSession.language&&L.sameLanguage(videoSession.language,value));resetSubtitleTranslation();videoSession.overlay?.update();}
  function setVideoTarget(value){prefs.videoTarget=value;reapplyVideoTarget(value);savePreferences({videoTarget:value}).catch(report);}
  function languageControl(videoLanguage=false){return U.languagePicker({locale,value:videoLanguage?prefs.videoTarget:target,expanded:expandedLanguages,onchange:value=>{
    if(videoLanguage){setVideoTarget(value);if(videoSession)videoSettings();}else{target=value;prefs.webTarget=value;request({op:'preferences',target:value}).catch(report);if(translated){restorePage();togglePage();}savePreferences({webTarget:value}).catch(report);}
  }});}
  function resetSubtitleTranslation(){if(!videoSession)return;cancel();for(const chunk of videoSession.chunks||[]){chunk.done=false;delete chunk.error;delete chunk.recovery;delete chunk.retryAt;delete chunk.retries;delete chunk.cache;delete chunk.context;}cues=[];videoSession.paused=false;videoSession.failed=false;videoHandler?.();translateCues();}
  function applyVideoMode(mode){prefs.videoMode=mode;if(mode==='both'||mode==='translation')prefs.lastVideoMode=mode;savePreferences({videoMode:mode,lastVideoMode:prefs.lastVideoMode}).catch(report);if(!needsTranslation())cancel();else if(videoSession){videoSession.paused=false;videoSession.failed=false;translateCues();}videoSession?.playback?.update();videoHandler?.();videoSession?.overlay?.update();}
  function stopPage(){translated=false;observer?.disconnect();observer=null;clearTimeout(translateTimer);translateTimer=null;}
  function rememberVideo(enabled){if(disposed)return;sendMessage({type:'cindy-video-state',enabled}).catch(()=>{});}
  function close(){panelEpoch++;rememberVideo(false);cancel();stopVideo();speechSynthesis.cancel();host?.remove();host=null;shadow=null;footer=null;status=null;ensureVideoEntry();}
  function hidePanel(){panelEpoch++;host?.style.setProperty('display','none','important');}
  function makePanel(){
    if(host){host.style.setProperty('display','block','important');host.style.removeProperty('left');host.style.setProperty('right','16px','important');host.style.setProperty('top','16px','important');host.style.removeProperty('bottom');host.style.removeProperty('--panel-max');return;}
    host=el('div');host.setAttribute('data-cindy-panel','');isolateHost(host,{position:'fixed',display:'block','z-index':'2147483646',top:'16px',right:'16px',width:'min(336px,calc(100vw - 32px))','max-height':'calc(100vh - 32px)'});
    shadow=host.attachShadow({mode:'closed'});shadow.append(el('style',U.css+`.selection-actions{gap:4px}.selection-actions button.active{background:var(--hover);font-weight:500}.panel{display:flex;flex-direction:column;max-height:var(--panel-max,calc(100vh - 32px));background:var(--card);border:1px solid var(--board);border-radius:12px;overflow:hidden}header{padding:12px 16px;border-bottom:1px solid var(--board)}.heading{flex-wrap:nowrap}main{padding:20px;overflow:auto;min-height:0}footer{display:flex;align-items:center;gap:8px;padding:10px 16px;border-top:1px solid var(--board)}footer .status{flex:1;min-width:0}footer button{flex:none}.selection-source{font-size:12px;color:var(--muted);max-height:90px;overflow:auto}.result{font-size:16px;line-height:1.7}.result:empty{display:none}details{border-top:1px solid var(--board);padding-top:12px}summary{cursor:pointer;font-size:12px;color:var(--muted)}details .stack{margin-top:12px}`));
    const panel=el('section',undefined,'panel cindy-root');panel.setAttribute('aria-label','Cindy');const header=el('header',undefined,'row heading'),brand=el('img');brand.className='brand';brand.src=brandURL;brand.alt='';
    header.append(brand,el('h1','Cindy','grow'),iconButton(t.settings,'M4 7h9M17 7h3M15 5v4M4 17h3M11 17h9M9 15v4',showSettings),iconButton(t.close,'M6 6l12 12M18 6 6 18',hidePanel));
    body=el('main',undefined,'stack');status=el('div','','status');status.setAttribute('role','status');footer=el('footer');cancelButton=button(t.cancel,()=>{if(videoSession){videoSession.paused=true;videoSession.retryButton.hidden=false;}cancel();videoSession?.playback?.update();if(!videoSession)stopPage();note(t.cancel);},'quiet');footer.append(status,cancelButton);panel.append(header,body,footer);shadow.append(panel);document.documentElement.append(host);updateFooter();
  }
  function clear(mode){if(mode!=='settings'){cancel();stopVideo();}body.onkeydown=null;body.replaceChildren();note('');}
  // One primary action per page: translating it. Adapted sites and framed YouTube / Vimeo embeds put the
  // subtitle entry in the player itself; the panel offers it only for players that have no entry of their own.
  // The model lives in settings, behind the header button.
  function pageOffersVideoAction(){const embedded=document.querySelector(embeddedPlayers);return !!((site.id==='generic'||!playerSubtitleButtonVisible())&&(allMedia()[0]||embedded&&(!playerSubtitleButtonVisible()||!embedded.matches(framedPlayers))));}
  function showPageHome(preserveWork=false){clear(preserveWork?'settings':'page');
    body.append(field(t.target,languageControl()),button(translated?t.restore:t.translatePage,()=>{const work=togglePage();if(host)showPageHome(true);return work;},'primary full'),el('small',translated?t.restoreHint:t.readHint));
    if(pageOffersVideoAction())body.append(button(t.videoTranslate,()=>showVideo(),'full'));
    body.append(field(t.autoSite,switchControl(t.autoSite,prefs.autoSites[location.origin]===true,value=>{if(value)prefs.autoSites[location.origin]=true;else delete prefs.autoSites[location.origin];return savePreferences({autoSites:{[location.origin]:value?true:undefined}});})));}
  // Connection problems get a guide with ways out, not a red sentence in an empty panel.
  const CONNECTION_CODES=new Set(['CINDY_DISCONNECTED','UPDATE_CINDY_CHROME','NATIVE_BINDING_UNAVAILABLE','PAIRING_REQUIRED','BRIDGE_REQUEST_FAILED','SESSION_CHANGED']);
  function isConnectionProblem(e){return CONNECTION_CODES.has(e?.message||e);}
  function showDisconnected(e){
    if(!body)return;const code=e?.message||e;body.replaceChildren();note('');
    const intro=el('p',code==='CINDY_DISCONNECTED'||code==='BRIDGE_REQUEST_FAILED'||code==='SESSION_CHANGED'?t.clientGuideBody:U.error(code,locale),'muted');
    const steps=el('ol',undefined,'guide-steps');for(const text of [t.clientGuideStep1,t.clientGuideStep2,t.clientGuideStep3])steps.append(el('li',text));
    const openApp=el('a',t.openCindy,'button-link primary');openApp.href='cindy://focus';
    const openPlugins=el('a',t.openPluginSettings,'button-link');openPlugins.href='cindy://plugins/my-browser';
    const recheck=button(t.recheck,async()=>{recheck.disabled=true;note(t.checking);try{const r=await sendMessage({type:'connection-status'});if(r?.connection?.connected){note('');await open('open');return;}if(status){status.textContent=t.stillDisconnected;status.className='status error';updateFooter();}}catch(err){report(err);}finally{recheck.disabled=false;}},'quiet');
    const actions=el('div',undefined,'row');actions.append(openApp,openPlugins,recheck);
    const download=el('a',t.downloadCindy,'text-link');download.href='https://cindy.app/download/';download.target='_blank';download.rel='noopener';
    body.append(el('h2',t.clientGuideTitle),intro,steps,actions,el('small',t.clientGuideNote),download);
  }
  // Settings live in the side panel; the page panel only opens them there (the click is the user
  // gesture Chrome needs). If Chrome refuses, say where to find them.
  async function showSettings(){
    const r=await sendMessage({type:'cindy-open-sidepanel',view:'settings'}).catch(()=>null);
    if(!r?.ok)note(String(localeKnown?locale:globalThis.navigator?.language||'').startsWith('zh')?'点浏览器工具栏上的 Cindy 图标，在侧边栏的设置里修改。':'Click the Cindy icon in the toolbar and change it in the side panel settings.');
  }
  function onPreferencesChanged(changes,area){
    const change=changes?.cindyReadingPreferences;
    if(area!=='local'||!change?.newValue)return;
    const stored=change.newValue,previous=change.oldValue||{};
    const videoWasEnabled=previous.autoVideo!==false,videoIsEnabled=stored.autoVideo!==false;
    const siteWasEnabled=previous.autoSites?.[location.origin]===true,siteIsEnabled=stored.autoSites?.[location.origin]===true;
    const nextVideoTarget=L.validTarget(stored.videoTarget)?stored.videoTarget:prefs.videoTarget;
    const videoTargetChanged=nextVideoTarget!==prefs.videoTarget;
    const webTargetChanged=L.validTarget(stored.webTarget)&&stored.webTarget!==target;
    target=L.validTarget(stored.webTarget)?stored.webTarget:target;
    const webMode=stored.webMode==='translation'?'translation':'both';
    // Switching bilingual / translation only re-presents what is already translated, without new model calls.
    if(webMode!==prefs.webMode){prefs.webMode=webMode;for(const [n,r] of translations)if(n.isConnected){unpresent(r);present(n,r);}}
    prefs.webTarget=target;
    // A new language from settings (now in the side panel) re-translates a translated page, so it
    // never mixes old-language blocks with new ones loaded while scrolling.
    if(webTargetChanged&&translated){restorePage();togglePage().catch(report);}
    const prevVideoMode=prefs.videoMode,prevVideoSize=prefs.videoSize,prevCaptionTheme=prefs.captionTheme,prevBufferPause=prefs.bufferPause,prevBackgroundFill=prefs.backgroundFill,prevPlayerSubtitleButton=prefs.playerSubtitleButton;
    prefs.videoTarget=nextVideoTarget;
    prefs.videoMode=stored.videoMode==='original'?'off':['both','translation','off'].includes(stored.videoMode)?stored.videoMode:prefs.videoMode;
    if(['both','translation'].includes(stored.lastVideoMode))prefs.lastVideoMode=stored.lastVideoMode;
    prefs.videoSize=['small','medium','large'].includes(stored.videoSize)?stored.videoSize:prefs.videoSize;
    prefs.captionTheme=stored.captionTheme==='light'?'light':'dark';
    preferenceRevision++;
    prefs.selectionButton=stored.selectionButton===true;
    if(!prefs.selectionButton){selectionButton?.remove();selectionButton=null;}
    prefs.playerSubtitleButton=stored.playerSubtitleButton!==false;
    playerSubtitleButtonReady=true;
    syncPlayerSubtitleButton();
    if(videoSession&&videoTab==='options'&&!videoSubpage&&prefs.playerSubtitleButton!==prevPlayerSubtitleButton)videoSettings();
    prefs.bufferPause=stored.bufferPause===true;
    prefs.backgroundFill=stored.backgroundFill===true;
    prefs.autoVideo=stored.autoVideo!==false;
    prefs.autoSites=stored.autoSites&&typeof stored.autoSites==='object'?stored.autoSites:{};
    if(videoTargetChanged&&videoSession)reapplyVideoTarget(nextVideoTarget);
    else if(videoSession&&(prefs.videoMode!==prevVideoMode||prefs.videoSize!==prevVideoSize||prefs.captionTheme!==prevCaptionTheme||prefs.bufferPause!==prevBufferPause||prefs.backgroundFill!==prevBackgroundFill)){
      if(!needsTranslation()){if(prefs.videoMode!==prevVideoMode)cancel();}
      else if(prefs.videoMode!==prevVideoMode||prefs.backgroundFill&&!prevBackgroundFill){videoSession.paused=false;videoSession.failed=false;translateCues();}
      videoSession.playback?.update();videoHandler?.();videoSession.overlay?.update();
    }
    const youtube=autoVideoSite;
    const relevantEnable=youtube&&!videoWasEnabled&&videoIsEnabled||!siteWasEnabled&&siteIsEnabled;
    if(!siteWasEnabled&&siteIsEnabled)autoTranslatedURL='';
    if(relevantEnable){nextAutoAttempt=0;if(!videoSession)autoOpen();}
    else if(!videoIsEnabled)nextAutoAttempt=Date.now()+5000;
  }
  api.storage?.onChanged?.addListener(onPreferencesChanged);
  function selection(){
    const s=window.getSelection();const node=s?.anchorNode?.parentElement;
    if(!s||!node||node.closest('input,textarea,[contenteditable]')){selected='';selectedContext='';return;}
    const value=s.toString().trim();if(value&&value.length<=20000){selected=value;selectedContext=(node.closest('p,li,article')?.innerText||node.innerText||'').slice(0,4000);lastResult='';}
  }
  let panelSetup=null,panelEpoch=0;
  function preparePanel(epoch){
    if(panelSetup?.epoch===epoch)return panelSetup.promise;
    const openingNewPanel=!host;
    makePanel();note(t.working);
    const openingPanel=host;
    const setup={epoch};
    setup.promise=(async()=>{
      try{await configure();}catch(e){if(!disposed&&epoch===panelEpoch){if(isConnectionProblem(e))showDisconnected(e);else report(e);}return false;}
      if(!runtimeReady()||epoch!==panelEpoch||host!==openingPanel||host.style.getPropertyValue('display')==='none')return false;
      if(openingNewPanel){host.remove();host=null;}
      makePanel();return true;
    })().finally(()=>{if(panelSetup===setup)panelSetup=null;});
    panelSetup=setup;return setup.promise;
  }
  async function open(action){
    carried=resuming=null;const epoch=panelEpoch;
    if((action==='selection'||action==='selection-explain')&&window.getSelection()?.toString().trim())selection();
    if(action==='settings'&&videoSession){showSettings();videoSession.overlay?.openSettings(false);return;}
    // Choosing another player on the page moves the session there.
    if(action==='video'&&videoSession&&requestedMedia&&requestedMedia!==video)stopVideo();
    if((action==='video'||action==='open'&&youtubeSite)&&videoSession){videoSession.overlay?.openSettings();return;}
    // Share only setup, never the model operation. Close invalidates all clicks
    // already waiting here; a new explicit click gets the new panel epoch.
    if(!await preparePanel(epoch)||epoch!==panelEpoch||!runtimeReady())return;
    if(action==='translate-page'){const work=togglePage();showPageHome(true);await work;return;}
    if(action==='settings'){showSettings();return;}
    if(action==='selection-explain'&&selected){showSelection('explain');await analyze('explain');return;}
    if(action==='video'||(youtubeSite&&action!=='selection'&&action!=='selection-explain')){await showVideo();if(action!=='auto')videoSession?.overlay?.openSettings();return;}
    if(action==='selection'&&selected){showSelection();await translateSelection();return;}
    showPageHome();
  }
  // Selection card: the result and three actions (translate, explain, copy). The card fits between
  // its top and the bottom of the window; a long result scrolls inside it.
  function selectionLabels(){return String(localeKnown?locale:globalThis.navigator?.language||'').startsWith('zh')?{translate:'翻译',explain:'解释',copy:'复制',copied:'已复制'}:{translate:'Translate',explain:'Explain',copy:'Copy',copied:'Copied'};}
  function showSelection(mode='translate'){clear('selection');
    if(selectionPoint){
      // Below the selection when there is room, otherwise above it: the card never covers the selected line.
      const below=innerHeight-selectionPoint.y-12,above=(selectionPoint.above??selectionPoint.y)-12,useBelow=below>=260||below>=above;
      host.style.setProperty('left',Math.max(12,Math.min(selectionPoint.x,innerWidth-348))+'px','important');host.style.removeProperty('right');
      if(useBelow){host.style.setProperty('top',Math.max(12,selectionPoint.y)+'px','important');host.style.removeProperty('bottom');}
      else{host.style.setProperty('bottom',(innerHeight-above-12)+'px','important');host.style.removeProperty('top');}
      host.style.setProperty('--panel-max',Math.max(160,useBelow?below:above)+'px');}
    const labels=selectionLabels();
    body.append(el('p',selected,'selection-source'),el('p',lastResult,'result'));const actions=el('div',undefined,'row selection-actions');
    const pick=(label,next,run)=>{const b=button(label,()=>{if(mode!==next){mode=next;paint();}return run();},mode===next?'quiet active':'quiet');b.setAttribute('aria-pressed',String(mode===next));return b;};
    const paint=()=>actions.replaceChildren(pick(labels.translate,'translate',translateSelection),pick(labels.explain,'explain',()=>analyze('explain')),button(labels.copy,async()=>{if(!lastResult)return;await navigator.clipboard.writeText(lastResult);note(labels.copied);},'quiet'));
    paint();body.append(actions);
  }
  async function translateSelection(){if(!selected.trim())return;const g=++generation,result=body.querySelector('.result');note(t.working);
    try{const r=await request({op:'translate',text:selected});if(g!==generation||!result?.isConnected||body.querySelector('.result')!==result)return;lastResult=r.translations[0];result.textContent=lastResult;note('');}
    catch(e){if(g===generation&&result?.isConnected&&body.querySelector('.result')===result)throw e;}
  }
  async function analyze(op){if(!selected.trim())return;const g=++generation,result=body.querySelector('.result');note(t.working);
    try{const r=await request({op,text:selected,context:selectedContext});if(g!==generation||!result?.isConnected||body.querySelector('.result')!==result)return;lastResult=r.text;result.textContent=lastResult;note('');}
    catch(e){if(g===generation&&result?.isConnected&&body.querySelector('.result')===result)throw e;}
  }
  function restorePage(){cancel();stopPage();for(const rec of translations.values())unpresent(rec);translations.clear();if(status)note(t.restore);}
  // Bilingual: the translation is added under the original (as its next sibling, or inside a div-built
  // block). Translation only: the block's visible text is replaced in place and put back on restore
  // unless the page has rewritten it meanwhile. Hidden text is left alone (writing there would hide
  // the translation), and a block with links or controls is shown bilingually instead, so their
  // labels and click areas stay intact.
  const interactive='a[href],button,input,select,textarea,summary,label,[role="button"],[role="link"],[contenteditable]';
  const visibleText=tn=>{const e=tn.parentElement;return !!e&&(typeof e.checkVisibility==='function'?e.checkVisibility():typeof e.getClientRects!=='function'||e.getClientRects().length>0);};
  function inPlace(node,translation){
    if(node.querySelector?.(interactive))return null;
    const walker=document.createTreeWalker(node,NodeFilter.SHOW_TEXT),originals=[];let first=true,tn;
    while((tn=walker.nextNode())){if(!tn.data.trim()||tn.parentElement?.closest('[data-cindy-translation]')||!visibleText(tn))continue;const next=first?translation:'';originals.push([tn,tn.data,next]);first=false;}
    if(!originals.length)return null;
    for(const [n,,next] of originals)n.data=next;return originals;
  }
  function present(node,rec){
    rec.host=null;rec.originals=rec.translation!=null&&prefs.webMode==='translation'?inPlace(node,rec.translation):null;
    if(!rec.originals&&rec.translation!=null){
      const h=el('span');
      // Named-slot content (e.g. Reddit post titles) has no visible default
      // slot. Project the sibling into the same slot without editing the link.
      if(node.hasAttribute('slot'))h.slot=node.slot;
      h.setAttribute('data-cindy-translation','');
      const root=h.attachShadow({mode:'closed'});root.append(el('style',':host{display:block;margin:'+(rec.inside?'2px 0 0':'6px 0 12px')+';font:inherit;color:inherit;opacity:.8}'),el('span',rec.translation));if(rec.inside)node.append(h);else node.after(h);rec.host=h;
    }
    rec.text=node.innerText;
  }
  function unpresent(rec){rec.host?.remove();for(const [n,data,set] of rec.originals||[])if(n.isConnected&&n.data===set)n.data=data;rec.host=null;rec.originals=null;}
  const shown=rec=>!!(rec.host?.isConnected||rec.originals);
  const pageTextSelector='p,h1,h2,h3,h4,h5,h6,li,blockquote,figcaption,th,[slot="title"]';
  const skipTranslation='pre,code,nav,footer,header,textarea,input,select,button,[contenteditable],script,style,svg,[aria-hidden="true"],[data-cindy-translation],[data-cindy-panel]';
  const nearViewport=n=>{if(!n.getClientRects().length)return false;const r=n.getBoundingClientRect();return r.top<innerHeight*2&&r.bottom>0;};
  const readable=n=>{const text=n.innerText?.trim()||'';return text.length>2&&text.length<=4000&&(text.match(/\p{L}/gu)||[]).length>=2;};
  const inlineDisplay=d=>d==='inline'||d==='inline-block'||d==='inline-flex'||d==='contents'||d==='none'||d==='ruby';
  // Paragraph tags keep their translation as the next sibling. Many sites (feeds, cards, hot lists)
  // are built from divs instead: their innermost text block takes the translation inside, so a
  // horizontal card or flex row keeps its layout.
  function candidates(){
    // The whole visible page: portals and feeds put hot lists and cards outside the first article.
    const root=document.body,picked=[];
    for(const n of root.querySelectorAll(pageTextSelector))
      if(!translations.has(n)&&!n.closest(skipTranslation)&&readable(n)&&!n.querySelector(pageTextSelector)&&nearViewport(n))picked.push({node:n,inside:false});
    const seen=new Set(picked.map(c=>c.node)),blocks=[];
    for(const n of root.querySelectorAll('div,section,td,dd,dt,a,span,label'))
      if(!seen.has(n)&&nearViewport(n)&&!inlineDisplay(getComputedStyle(n).display)&&!n.closest(skipTranslation)&&!n.closest(pageTextSelector)&&!n.querySelector(pageTextSelector)&&readable(n))blocks.push(n);
    const outer=new Set();for(const n of blocks){let a=n.parentElement;while(a&&a!==root&&!outer.has(a)){outer.add(a);a=a.parentElement;}}
    const leaves=blocks.filter(n=>!outer.has(n)&&!translations.has(n));if(!leaves.length)return picked;
    // Top of the page first, whichever rule found the text.
    return picked.concat(leaves.map(node=>({node,inside:true}))).sort((a,b)=>a.node.compareDocumentPosition(b.node)&Node.DOCUMENT_POSITION_FOLLOWING?-1:1);
  }
  // The side panel translates without opening the page panel, and shows the state on its own button.
  let pageError=null;
  async function pageCommand(action){
    if(action==='state'){await preferencesReady;return {ok:true,translated:translated||translations.size>0,video:pageOffersVideoAction(),videoActive:!!videoSession};}
    if(action==='video'){await open('video');return {ok:true,translated:translated||translations.size>0,video:pageOffersVideoAction(),videoActive:!!videoSession};}
    if(translated||translations.size){restorePage();return {ok:true,translated:false};}
    await configure();pageError=null;await togglePage();
    return pageError?{ok:false,error:pageError,translated:false}:{ok:true,translated};
  }
  const isOwnMutationNode=n=>n instanceof Element&&(n.hasAttribute('data-cindy-translation')||n.hasAttribute('data-cindy-panel')||n.hasAttribute('data-cindy-captions')||n.hasAttribute('data-cindy-agent-mark')||n.hasAttribute('data-cindy-agent-tab')||n.hasAttribute('data-cindy-selection-entry'));
  function pruneTranslations(){for(const [n,r]of translations)if(!n.isConnected||n.innerText!==r.text){unpresent(r);translations.delete(n);}}
  async function translateVisible(){
    const g=generation;
    if(!translated||translateRunning===g)return;
    // A cancelled generation must not block (or unlock) its replacement.
    translateRunning=g;
    try{
      pruneTranslations();
      const all=candidates(),texts=[],accepted=[];let skipped=0,batchChars=0;
      const pageLang=document.documentElement?.lang||'';
      for(const c of all){
        const n=c.node,text=(n.innerText||'').trim();
        if(!text)continue;
        if(L.textMatchesTarget?.(text,target,pageLang)){
          const rec={inside:c.inside,translation:null,text:n.innerText,host:null,originals:null};
          translations.set(n,rec);
          if(++skipped>=200&&accepted.length)break;
          continue;
        }
        if(accepted.length>=12)break;
        if(batchChars+text.length>18000)break;
        batchChars+=text.length;texts.push(text);accepted.push(c);
      }
      if(!accepted.length){
        if(status&&translations.size&&![...translations.values()].some(shown))note((t.pageSameLanguage||t.sameLanguage||'').replace('{language}',L.languageName(target)||target));
        return;
      }
      const r=await request({op:'translate',texts});if(g!==generation||!translated)return;
      const normalize=s=>s.replace(/\s+/g,' ').trim();
      accepted.forEach(({node,inside},i)=>{
        if(!node.isConnected||(node.innerText||'').trim()!==texts[i])return;
        // Text already in the reader's language needs no second copy.
        const same=typeof r.translations[i]!=='string'||normalize(r.translations[i])===normalize(texts[i]);
        const rec={inside,translation:same?null:r.translations[i]};present(node,rec);translations.set(node,rec);
      });
      if(status){
        const count=[...translations.values()].filter(shown).length;
        note(count?`${t.progress} ${count}`:(t.pageSameLanguage||t.sameLanguage||'').replace('{language}',L.languageName(target)||target));
      }
    }catch(e){if(g===generation){translated=false;observer?.disconnect();pageError=e?.message||String(e);report(e);}}
    finally{if(translateRunning===g)translateRunning=null;if(translated&&g===generation&&candidates().length)queueTranslate();}
  }
  async function togglePage(){if(translated||translations.size){restorePage();return;}translated=true;note(t.working);
    observer=new MutationObserver(records=>{
      let external=false;
      for(const rec of records){
        if(rec.type==='characterData'){external=true;break;}
        const touched=[...rec.addedNodes,...rec.removedNodes];
        if(!touched.length||touched.some(n=>!isOwnMutationNode(n))){external=true;break;}
      }
      if(!external)return;
      for(const [n,r]of translations)if(!n.isConnected){unpresent(r);translations.delete(n);}
      queueTranslate();
    });observer.observe(document.body,{subtree:true,childList:true,characterData:true});await translateVisible();}
  let translateTimer=null;function queueTranslate(){if(translateTimer)return;translateTimer=setTimeout(()=>{translateTimer=null;translateVisible();},350);}
  window.addEventListener('scroll',()=>{if(translated)queueTranslate();},{passive:true,signal:lifecycle.signal});
  function stopVideo(){if(videoSession)rememberVideo(false);clearTimeout(videoTimer);if(video&&videoSession?.seekHandler)video.removeEventListener('seeked',videoSession.seekHandler);videoSession?.playback?.dispose();videoSession?.overlay?.destroy();videoSession=null;if(video&&videoHandler)video.removeEventListener('timeupdate',videoHandler);videoHandler=null;video=null;activeCue=-1;previousCue=-1;}
  function playerSubtitleButtonVisible(){return playerSubtitleButtonReady&&prefs.playerSubtitleButton!==false;}
  function syncPlayerSubtitleButton(){if(!runtimeReady())return;ensureVideoEntry();videoSession?.overlay?.syncControl?.();}
  function ensureVideoEntry(){
    if(!runtimeReady())return;
    if(!playerSubtitleButtonVisible()){for(const entry of document.querySelectorAll('[data-cindy-player-entry]'))entry.remove();return;}
    // A running subtitle session mounts its own settings toggle in the control
    // bar; the entry must never sit beside it. YouTube fires yt-navigate-finish
    // after the session may already have auto-started, so remove, don't add.
    if(videoSession&&!site?.multi){for(const entry of document.querySelectorAll('[data-cindy-player-entry]'))entry.remove();return;}
    // X keeps several players on a page: each gets its own entry, except the one
    // the session already runs on. Other sites have one main player.
    const slots=new Map();
    for(const media of site?.multi?document.querySelectorAll('video'):[document.querySelector('video')]){
      if(!media||media===video&&videoSession||!site)continue;
      const player=media.closest(playerSelector);
      const slot=site.floating?(player&&media.getClientRects().length?{parent:player,before:null}:null):controlSlot(player);
      if(slot)slots.set(slot.parent,{slot,media});
    }
    // Only mount in an adapted control bar. A generic video's parent can be
    // part of the page layout (e.g. a short-video feed), not player controls.
    for(const entry of document.querySelectorAll('[data-cindy-player-entry]'))if(!slots.has(entry.parentElement))entry.remove();
    for(const [native,{slot,media}]of slots)mountVideoEntry(native,slot,media);
  }
  function mountVideoEntry(native,slot,media){
    let host=[...native.children].find(n=>n.hasAttribute('data-cindy-player-entry'));
    if(!host){
      host=el('div');host.setAttribute('data-cindy-player-entry','');isolateHost(host,site?.floating?{position:'absolute',top:'12px',left:'12px','z-index':'60',display:'inline-flex','background-color':'rgba(18,18,17,.55)','border-radius':'9999px'}:{display:'inline-flex',height:'100%','vertical-align':'top'});
      const root=host.attachShadow({mode:'closed'});root.append(el('style',U.css+'.cindy-root{display:flex;align-items:center;height:100%;background:transparent}button{color:#fff!important;background:transparent!important;border:0!important;min-height:36px;width:36px;padding:0;font-weight:600;display:inline-flex;align-items:center;justify-content:center}button svg{width:24px;height:24px;display:block}'));const control=el('div',undefined,'cindy-root'),entry=button('',()=>{requestedMedia=site.multi?host.__cindyMedia:null;return open('video');},'quiet');entry.setAttribute('aria-label','Cindy · '+t.video);entry.title='Cindy · '+t.video;entry.append(captionIcon(false));control.append(entry);root.append(control);
      for(const event of ['click','dblclick','pointerdown','pointerup','keydown','keyup','keypress'])host.addEventListener(event,e=>e.stopPropagation());
    }
    host.__cindyMedia=media;
    if(host.parentElement!==native)native.insertBefore(host,slot.before);
  }
  function mountVideoCaptions(media){
    const player=media.closest(playerSelector)||media.parentElement||media.getRootNode?.()?.host;
    if(!player)return null;
    player.querySelector('[data-cindy-player-entry]')?.remove();
    const overlayHost=el('div');overlayHost.setAttribute('data-cindy-captions','');
    const oldPosition=player.style.getPropertyValue('position'),oldPriority=player.style.getPropertyPriority('position');
    const positioned=getComputedStyle(player).position==='static';if(positioned)player.style.setProperty('position','relative');
    isolateHost(overlayHost,{position:'absolute',display:'block','z-index':'60','pointer-events':'none',overflow:'visible'});
    const root=overlayHost.attachShadow({mode:'closed'});
    const css=U.css+`
      .captions-root{position:absolute;inset:0;pointer-events:none}
      .caption-box{position:absolute;bottom:var(--caption-bottom,16px);transition:bottom .18s ease-out,left .18s ease-out;left:50%;transform:translateX(-50%);width:max-content;max-width:min(90%,1400px);padding:6px 14px 8px;border-radius:8px;background:rgba(18,18,17,.55);color:#fff;text-align:center;font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;font-weight:400;text-shadow:0 1px 2px rgba(0,0,0,.6);line-height:1.3;overflow-wrap:anywhere}.caption-box[data-caption-theme=light]{background:rgba(255,255,255,.8);color:#1a1a1a;text-shadow:none}.caption-box[data-provisional=true] .caption-translation{opacity:.82}.caption-hint{position:absolute;bottom:var(--caption-bottom,16px);left:50%;transform:translateX(-50%);max-width:88%;padding:6px 14px;border-radius:9999px;background:rgba(18,18,17,.6);color:#fff;font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;font-size:13px;line-height:18px;text-align:center}
      .caption-original{font-size:calc(var(--caption-size)*.78);font-weight:400;opacity:.86;white-space:pre-line}
      .caption-translation{font-size:var(--caption-size);margin-top:5px;white-space:pre-line}
      .caption-box[data-measuring=true] .caption-original,.caption-box[data-measuring=true] .caption-translation{white-space:pre}
      @media(prefers-reduced-motion:reduce){.caption-box{transition:none}}
      .caption-bar{position:absolute;bottom:8px;right:70px;display:flex;gap:4px;align-items:center;padding:3px;border-radius:9999px;background:rgba(18,18,17,.55);pointer-events:auto;opacity:0;transition:opacity .15s}
      .captions-root[data-controls=true] .caption-bar,.caption-bar:hover,.caption-bar:focus-within{opacity:1}.caption-bar .label{font-size:12px;padding:0 8px}.caption-bar button{min-height:0;padding:2px 6px;background:transparent;border:0}.caption-bar button svg{width:24px;height:24px;display:block}
      .caption-settings{position:absolute;bottom:56px;right:12px;width:min(292px,calc(100% - 24px));max-height:calc(100% - 68px);overflow:auto;overscroll-behavior:contain;pointer-events:auto;background:var(--card);border:1px solid var(--board);border-radius:12px}
      .caption-heading{position:sticky;top:0;z-index:1;background:var(--card);padding:10px 12px;border-bottom:1px solid var(--board);flex-wrap:nowrap}.caption-settings .status{display:none}.caption-settings footer:has(button[hidden]){display:none}.captions-root:not([data-wide=true]):has(.caption-settings:not([hidden])) .caption-box{visibility:hidden}.captions-root[data-wide=true]:has(.caption-settings:not([hidden])) .caption-box{left:calc((100% - 316px)/2);max-width:calc(100% - 340px)}.captions-root[data-compact=true] .caption-settings{left:0;right:0;width:auto;border-radius:12px 12px 0 0}.caption-notice[data-ready=true]:not(.error) .preparation-track{display:none}main{padding:12px}footer{padding:8px 12px;border-top:1px solid var(--board)}.video-list>button{flex-shrink:0}.cue small{display:block}.status.error{color:var(--danger)}
      .caption-notice{padding:12px;border-bottom:1px solid var(--board);background:var(--surface);color:var(--text);font-size:12px;line-height:18px;pointer-events:auto}.preparation-heading{display:flex;justify-content:space-between;gap:8px;font-weight:500}.preparation-track{height:4px;background:var(--board);border-radius:2px;overflow:hidden;margin:8px 0}.preparation-fill{height:100%;background:var(--text);width:0}.preparation-detail,.preparation-cache{color:var(--muted);margin-top:4px}.preparation-error{color:var(--danger);margin-top:6px;overflow-wrap:anywhere}.preparation-error:empty{display:none}.caption-notice button{margin-top:8px}
      .caption-notice[data-mode=compact]{display:none}.ready-dot{min-height:0;width:10px;height:10px;padding:0;border:0;border-radius:50%;background:var(--muted);flex:none;margin:0 auto 0 8px;opacity:.55}.ready-dot[data-state=ready]{background:#3aa65f;opacity:1}.ready-dot[data-state=problem]{background:var(--danger);opacity:1}.ready-dot[data-state=preparing]{animation:cindy-dot-pulse 1.6s ease-in-out infinite}@keyframes cindy-dot-pulse{0%,100%{opacity:.35}50%{opacity:.9}}@media(prefers-reduced-motion:reduce){.ready-dot[data-state=preparing]{animation:none;opacity:.6}}.ready-dot:hover{background:var(--text)}.ready-dot:focus-visible{outline:2px solid var(--focus);outline-offset:3px}.preparation-detail[role=button]{cursor:pointer}.preparation-detail[role=button]:focus-visible{outline:2px solid var(--focus);outline-offset:2px;border-radius:4px}.preparation-stage{color:var(--muted);margin-top:2px}.preparation-stage:empty{display:none}.caption-notice.error .preparation-heading{color:var(--danger)}.caption-notice .preparation-error{color:var(--text)}.preparation-cache.warning{color:var(--danger)}.detail-code{font-size:11px;color:var(--muted);margin-top:4px;overflow-wrap:anywhere}.detail-code:empty{display:none}.caption-actions{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}.caption-actions:not(:has(button:not([hidden]))){display:none}.caption-notice button{margin-top:0}
    `;
    root.append(el('style',css));const surface=el('div',undefined,'cindy-root captions-root');
    const box=el('div',undefined,'caption-box');box.setAttribute('aria-label',t.bilingualSubtitles);box.hidden=true;
    const original=el('div','', 'caption-original'),translation=el('div','', 'caption-translation');box.append(original,translation);
    const settings=el('section',undefined,'caption-settings');settings.setAttribute('aria-label',t.subtitleSettings);settings.hidden=true;
    let noticeExpanded=false;
    const originalParent=body.parentElement;const settingsHeader=el('div',undefined,'row caption-heading');const readyDot=button('',()=>{noticeExpanded=!noticeExpanded;progress();},'ready-dot');readyDot.setAttribute('aria-live','polite');settingsHeader.append(el('h2','Cindy · '+t.video),readyDot,iconButton(t.closeSettings,'M6 6l12 12M18 6 6 18',()=>{settings.hidden=true;toggle.setAttribute('aria-expanded','false');}));settings.append(settingsHeader,body,footer);
    const bar=el('div',undefined,'caption-bar'),toggle=button('',()=>{settings.hidden=!settings.hidden;if(!settings.hidden)videoSettings();toggle.setAttribute('aria-expanded',String(!settings.hidden));surface.dataset.controls='true';});toggle.setAttribute('aria-expanded','false');toggle.setAttribute('aria-label',t.subtitleSettings);toggle.title=t.subtitleSettings;toggle.append(captionIcon(true));
    bar.append(toggle);
    const controlHost=el('div');controlHost.setAttribute('data-cindy-player-control','');isolateHost(controlHost,{display:'inline-flex',height:'100%','vertical-align':'top'});
    const cr=controlHost.attachShadow({mode:'closed'});cr.append(el('style',U.css+'.cindy-root{display:flex;align-items:center;height:100%;background:transparent}button{color:#fff!important;background:transparent!important;border:0!important;min-height:36px;padding:0 10px}button svg{width:24px;height:24px;display:block}'));const control=el('div',undefined,'cindy-root');cr.append(control);
    const placeControl=()=>{if(!playerSubtitleButtonVisible()){controlHost.remove();bar.hidden=true;return;}const slot=controlSlot(player),native=slot?.parent;if(native){if(controlHost.parentElement!==native)native.insertBefore(controlHost,slot.before);if(toggle.parentElement!==control)control.append(toggle);bar.hidden=true;}else{if(toggle.parentElement!==bar)bar.append(toggle);controlHost.remove();bar.hidden=xSite&&media.textTracks?.length>0;}};placeControl();
    for(const event of ['click','dblclick','pointerdown','pointerup','keydown','keyup','keypress'])controlHost.addEventListener(event,e=>e.stopPropagation());
    const st=U.subtitleStatusCopy(locale),notice=el('div','', 'caption-notice'),noticeText=el('div','','preparation-error'),codeText=el('div','','detail-code'),retry=button(t.retrySubtitles,()=>videoSession?.retry(),'quiet');retry.hidden=true;const useSite=button(t.useSiteCaptions,()=>videoSession?.retry(),'quiet'),importBtn=button(t.subtitles,importSubtitleFile,'quiet'),actions=el('div',undefined,'caption-actions'),hint=el('div','','caption-hint');hint.hidden=true;useSite.hidden=true;importBtn.hidden=true;let noticeCode='';
    const heading=el('div',undefined,'preparation-heading'),percent=el('span','0%'),track=el('div',undefined,'preparation-track'),fill=el('div',undefined,'preparation-fill'),detail=el('div','','preparation-detail'),cacheDetail=el('div','','preparation-cache');
    const title=el('span',st.title);heading.append(title,percent);track.append(fill);const stage=el('div','','preparation-stage');const toggleNotice=()=>{noticeExpanded=!noticeExpanded;progress();};detail.setAttribute('role','button');detail.tabIndex=0;detail.addEventListener('click',e=>{if(e.isTrusted)toggleNotice();});detail.addEventListener('keydown',e=>{if(e.isTrusted&&(e.key==='Enter'||e.key===' ')){e.preventDefault();toggleNotice();}});heading.addEventListener('click',e=>{if(e.isTrusted)toggleNotice();});track.setAttribute('role','progressbar');track.setAttribute('aria-label',st.title);track.setAttribute('aria-valuemin','0');track.setAttribute('aria-valuemax','100');actions.append(useSite,importBtn,retry);notice.append(heading,track,detail,stage,cacheDetail,noticeText,codeText,actions);
    const clock=seconds=>{if(!Number.isFinite(seconds))return '—';const value=Math.max(0,Math.floor(seconds));return Math.floor(value/60)+':'+String(value%60).padStart(2,'0');};
    let noticeError=false;
    const progress=()=>{
      const session=videoSession;if(!session)return;
      const empty=session.noCaptions&&!noticeError;
      // A missing caption source is a page problem with its own next steps, not a translation failure.
      const sourceProblem=noticeError&&/^(SUBTITLE_|INVALID_SUBTITLE)/.test(noticeCode)&&!session.words?.length;
      notice.hidden=!needsTranslation()&&!empty&&!sourceProblem;
      const label=t.video+' · '+(prefs.videoMode==='off'?t.off:prefs.videoMode==='original'?t.source:L.languageName(prefs.videoTarget));toggle.title=label;
      const buffer=L.subtitleBuffer(session.chunks,media.currentTime,media.playbackRate),ready=buffer.ready&&!empty&&!noticeError;
      const until=Number.isFinite(buffer.ahead)?clock(media.currentTime+buffer.ahead):null;
      const buffering=!!session.playback?.buffering;
      hint.hidden=!buffering;if(buffering)hint.textContent=t.waitingPlayback+' '+st.preparingTo.replace('{time}',until||clock(media.currentTime));
      readyDot.hidden=notice.hidden;if(notice.hidden)return;
      const p=L.subtitlePreparation(session.chunks,media.currentTime),phase=session.paused?'paused':p.stage;
      const value=ready?100:Math.min(99,Math.floor(buffer.ahead/15*100));
      percent.textContent=noticeError?st.needsRetry:empty?'—':ready?st.ready:session.paused?st.stages.paused:st.preparingShort;
      title.textContent=empty||sourceProblem?t.captionsUnavailableTitle:st.title;
      fill.style.width=value+'%';if(p.total)track.setAttribute('aria-valuenow',String(value));else track.removeAttribute('aria-valuenow');
      track.setAttribute('aria-valuetext',percent.textContent);notice.dataset.ready=String(ready);notice.classList.toggle('error',noticeError);
      if(!ready)toggle.title=t.video+' · '+(noticeError?st.needsRetry:session.paused?st.paused:st.preparingShort);
      const stageText=st.stages[phase]||st.preparing;
      detail.textContent=empty||sourceProblem?(noticeCode==='SUBTITLE_LOGIN_REQUIRED'?U.error(noticeCode,locale):youtubeSite?t.captionsUnavailableBody:t.captionsUnavailableSite):session.paused?st.stages.paused:ready?(buffer.complete?st.stages.prepared:st.preparedTo.replace('{time}',until)):p.stage==='failed'?st.stages.failed:(session.words?.length&&until?st.preparingTo.replace('{time}',until):st.preparingStart);
      stage.textContent=ready||empty||sourceProblem||p.stage==='failed'||session.paused?'':stageText;
      cacheDetail.textContent=empty||sourceProblem?'':p.cacheError?st.cacheFailed+' · '+t.errorDetails+' '+U.errorDetail(p.cacheError):p.saved?st.saved+(p.cached?' · '+st.cacheHit+' '+p.cached:''):p.complete?st.temporary:'';
      cacheDetail.classList.toggle('warning',!!p.cacheError);
      notice.dataset.complete=String(p.complete&&!noticeError&&!p.cacheError);
      const chunkError=session.chunks?.some(c=>c.error);
      retry.hidden=!(noticeError&&!sourceProblem)&&!chunkError;useSite.hidden=!(empty||sourceProblem);importBtn.hidden=!(empty||sourceProblem);
      noticeText.hidden=sourceProblem;codeText.hidden=!noticeError;
      // Quiet by default: one muted line while preparing or ready. The full card (progress,
      // stage, cache, codes, actions) only appears for problems or when someone asks for it.
      const problem=noticeError||empty||sourceProblem||!!p.cacheError||chunkError||session.paused;
      notice.dataset.mode=problem||noticeExpanded?'expanded':'compact';detail.setAttribute('aria-expanded',String(problem||noticeExpanded));
      const state=problem?'problem':ready?'ready':'preparing';readyDot.dataset.state=state;readyDot.hidden=notice.hidden;const dotLabel=t.video+' · '+(problem?st.needsRetry:ready?st.ready:st.preparingShort);readyDot.title=dotLabel;readyDot.setAttribute('aria-label',dotLabel);readyDot.setAttribute('aria-expanded',String(problem||noticeExpanded));
    };
    const progressTimer=setInterval(progress,1000);progress();
    settings.insertBefore(notice,body);surface.append(box,hint,bar,settings);root.append(surface);player.append(overlayHost);host.style.setProperty('display','none','important');
    const nativeNodes=new Map(),nativeTracks=new Map();let currentText='',frame=0,lastFrame=0,controlsTimer,captionSize=16,fitKey='';
    const fitCaption=()=>{
      if(box.hidden)return;
      const bounds=overlayHost.getBoundingClientRect(),bottom=parseFloat(surface.style.getPropertyValue('--caption-bottom'))||16;
      if(bounds.width<=0||bounds.height<=0)return;
      const key=[original.textContent,translation.textContent,original.hidden,translation.hidden,bounds.width,bounds.height,bottom,captionSize].join('|');
      if(key===fitKey)return;fitKey=key;
      let size=captionSize;surface.style.setProperty('--caption-size',size+'px');
      // Keep each caption on one line when a slightly smaller font is enough; longer captions still wrap.
      box.dataset.measuring='true';
      const ratio=Math.min(1,...[original,translation].filter(n=>!n.hidden&&n.textContent).map(n=>n.scrollWidth>0?n.clientWidth/n.scrollWidth:1));
      delete box.dataset.measuring;
      if(ratio<1&&ratio>=.8){size=Math.max(11,size*ratio*.98);surface.style.setProperty('--caption-size',size+'px');}
      const available=Math.max(24,bounds.height-bottom-12);
      for(let step=0;step<5&&box.getBoundingClientRect().height>available&&size>11;step++){
        size=Math.max(11,size*.87);surface.style.setProperty('--caption-size',size+'px');
      }
    };
    // X fullscreens an element inside its player, which keeps its small page-layout size.
    const frameOf=()=>{const full=document.fullscreenElement;return full&&player.contains(full)&&full.contains(media)?full:player;};
    // Several players fade their bar with CSS rather than removing it: its button must actually be showing.
    const siteControl=()=>{const anchor=site.anchor&&player.querySelector(site.anchor);if(!anchor||!anchor.getClientRects().length)return null;for(let node=anchor;node&&node!==player.parentElement;node=node.parentElement){const style=getComputedStyle(node);if(style.visibility==='hidden'||Number(style.opacity)<.1)return null;}return anchor;};
    const syncControls=()=>{
      const native=player.querySelector('.ytp-chrome-bottom'),hasNative=!!native||!!player.querySelector('.ytp-right-controls');
      const visible=hasNative?!player.classList.contains('ytp-autohide'):media.paused||surface.dataset.controls==='true'||!!siteControl();
      const p=frameOf().getBoundingClientRect(),barRect=native?.getBoundingClientRect();
      const nativeRight=player.querySelector('.ytp-right-controls');
      if(nativeRight){
        const others=[...nativeRight.children].filter(n=>n!==controlHost).reduce((sum,n)=>sum+n.getBoundingClientRect().width,0);
        const left=player.querySelector('.ytp-left-controls')?.getBoundingClientRect().width||0;
        toggle.style.maxWidth=Math.min(190,Math.max(36,p.width-left-others-32))+'px';
        // The player entry is icon-only; its current mode remains available
        // through the tooltip and accessible label.
      }
      // A scrolled or short player must still expose the menu and close button.
      const visibleTop=Math.max(0,-p.top),visibleBottom=Math.min(p.height,innerHeight-p.top);
      const menuBottom=Math.max(56,p.height-visibleBottom+8);
      settings.style.bottom=menuBottom+'px';settings.style.maxHeight=Math.max(0,p.height-visibleTop-menuBottom-8)+'px';
      const control=siteControl(),clearance=barRect?.height?Math.max(0,p.bottom-barRect.top)+12:control?Math.max(80,p.bottom-control.getBoundingClientRect().top+24):60;
      surface.style.setProperty('--caption-bottom',(visible?Math.max(52,Math.min(p.height*.35,clearance)):Math.max(12,Math.min(28,p.height*.025)))+'px');fitCaption();
    };
    const showControls=()=>{surface.dataset.controls='true';syncControls();clearTimeout(controlsTimer);controlsTimer=setTimeout(()=>{if(settings.hidden)surface.dataset.controls='false';syncControls();},2200);};player.addEventListener('pointermove',showControls);showControls();
    // YouTube owns control visibility, including keyboard, pause and fullscreen.
    const controlsObserver=new MutationObserver(syncControls);controlsObserver.observe(player,{attributes:true,attributeFilter:['class']});
    for(const event of ['click','dblclick','pointerdown','pointerup','keydown','keyup','keypress'])overlayHost.addEventListener(event,e=>e.stopPropagation());
    const restoreTracks=()=>{for(const [track,mode]of nativeTracks)if(track.mode==='hidden')track.mode=mode;};
    const restoreNodes=()=>{for(const [node,old]of nativeNodes){if(node.style.getPropertyValue('visibility')==='hidden'){if(old.value)node.style.setProperty('visibility',old.value,old.priority);else node.style.removeProperty('visibility');}}nativeNodes.clear();};
    const suppressNative=()=>{if(!site?.hide)return;for(const node of player.querySelectorAll(site.hide)){if(!nativeNodes.has(node))nativeNodes.set(node,{value:node.style.getPropertyValue('visibility'),priority:node.style.getPropertyPriority('visibility')});node.style.setProperty('visibility','hidden','important');}};
    const playerFrame=player.matches(playerSelector);
    const position=()=>{
      const p=frameOf().getBoundingClientRect(),r=playerFrame?p:media.getBoundingClientRect();
      // YouTube temporarily moves the video outside its viewport while loading.
      // Its return can be position-only (no ResizeObserver notification), so anchor
      // captions and settings to the stable player, not that transient video rect.
      const bounds=playerFrame?{left:'0px',top:'0px',width:'100%',height:'100%'}:{left:(r.left-p.left+player.scrollLeft)+'px',top:(r.top-p.top+player.scrollTop)+'px',width:r.width+'px',height:r.height+'px'};
      for(const [key,value]of Object.entries(bounds))overlayHost.style.setProperty(key,value,'important');
      syncControls();
      surface.dataset.wide=String(r.width>=640);surface.dataset.compact=String(r.width<480);
      captionSize=Math.max(16,Math.min(40,r.width*.027))*({small:.85,medium:1,large:1.18}[prefs.videoSize]||1);fitCaption();
    };
    const resize=new ResizeObserver(position);resize.observe(media);resize.observe(player);position();
    const observer=new MutationObserver(()=>{placeControl();syncControls();if(currentText&&captionsEnabled())suppressNative();else{restoreNodes();if(!captionsEnabled())restoreTracks();}});observer.observe(player,{childList:true,subtree:true});
    let lastControlSync=0;const tick=time=>{if(time-lastFrame>=50){lastFrame=time;videoHandler?.();}if(site.anchor&&time-lastControlSync>=500){lastControlSync=time;syncControls();}if(!media.paused&&!media.ended)frame=requestAnimationFrame(tick);};
    const play=()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(tick);},sync=()=>{if(overlayHost.parentElement!==frameOf())frameOf().append(overlayHost);position();videoHandler?.();};
    media.addEventListener('play',play);media.addEventListener('seeked',sync);media.addEventListener('loadedmetadata',sync);document.addEventListener('fullscreenchange',sync);window.addEventListener('scroll',position,{passive:true});window.addEventListener('resize',position);if(!media.paused)play();
    let iconOn=null;const update=()=>{box.dataset.captionTheme=prefs.captionTheme||'dark';if(iconOn!==captionsEnabled()){iconOn=captionsEnabled();toggle.replaceChildren(captionIcon(iconOn));}toggle.title=t.video+' · '+(prefs.videoMode==='off'?t.off:prefs.videoMode==='original'?t.source:L.languageName(prefs.videoTarget));position();progress();};update();
    // While the settings card is open it must sit above the player's own layers (YouTube's end-screen
    // grid otherwise covers it); closed, captions return below the player's controls and menus.
    const zIndexObserver=new MutationObserver(()=>overlayHost.style.setProperty('z-index',settings.hidden?'60':'2147483000','important'));
    zIndexObserver.observe(settings,{attributes:true,attributeFilter:['hidden']});
    overlayHost.addEventListener('keydown',e=>{if(e.key==='Escape'){settings.hidden=true;toggle.setAttribute('aria-expanded','false');if(playerSubtitleButtonVisible())toggle.focus();}});
    const outside=e=>{if(!e.composedPath().includes(overlayHost)&&!e.composedPath().includes(controlHost)){settings.hidden=true;toggle.setAttribute('aria-expanded','false');}};document.addEventListener('pointerdown',outside);
    return {
      update,progress,syncControl:placeControl,openSettings(render=true){if(render)videoSettings();settings.hidden=false;toggle.setAttribute('aria-expanded','true');surface.dataset.controls='true';},closeSettings(){settings.hidden=true;toggle.setAttribute('aria-expanded','false');},
      track(track){if(!nativeTracks.has(track))nativeTracks.set(track,track.mode);if(!captionsEnabled()){restoreTracks();return;}if(track.mode!=='hidden')track.mode='hidden';},
      render(cue){const text=cue?.text||'',translated=cue?.translation||'';box.dataset.provisional=String(!!cue?.provisional);currentText=text;box.hidden=!text||!captionsEnabled();original.hidden=prefs.videoMode==='translation'&&!!translated;translation.hidden=!translated||prefs.videoMode==='original';if(original.textContent!==text)original.textContent=text;if(translation.textContent!==translated)translation.textContent=translated;// Off and same-language sessions preserve the site's caption state.
        if(text&&captionsEnabled())suppressNative();else{restoreNodes();if(!captionsEnabled())restoreTracks();}if(!needsTranslation())notice.hidden=true;fitCaption();},
      notify(text,error=false,detail=''){noticeError=error;noticeCode=error?detail:'';noticeText.textContent=error?text:'';codeText.textContent=error&&detail?t.errorDetails+' · '+detail:'';progress();},
      destroy(){clearInterval(progressTimer);document.removeEventListener('pointerdown',outside);controlHost.remove();clearTimeout(controlsTimer);player.removeEventListener('pointermove',showControls);cancelAnimationFrame(frame);resize.disconnect();observer.disconnect();controlsObserver.disconnect();zIndexObserver.disconnect();media.removeEventListener('play',play);media.removeEventListener('seeked',sync);media.removeEventListener('loadedmetadata',sync);document.removeEventListener('fullscreenchange',sync);window.removeEventListener('scroll',position);window.removeEventListener('resize',position);restoreNodes();for(const [track,mode]of nativeTracks)if(track.mode==='hidden')track.mode=mode;originalParent.append(body,footer);overlayHost.remove();host?.style.setProperty('display','block','important');if(positioned&&player.style.position==='relative'){if(oldPosition)player.style.setProperty('position',oldPosition,oldPriority);else player.style.removeProperty('position');}}
    };
  }
  function cueList(){if(!body)return;const article=body.querySelector('.subtitle-document');if(article){article.replaceChildren();for(const p of L.subtitleDocument(cues)){article.append(el('p',p.text),el('p',p.translation,'muted'));}}const list=body.querySelector('.video-list');if(!list)return;list.replaceChildren();cues.forEach((c,i)=>{const b=button(c.text,()=>jump(i),'cue');b.dataset.index=String(i);b.classList.toggle('active',i===activeCue);if(c.translation)b.append(el('small',c.translation));list.append(b);});}
  function jump(i){if(!video||!cues[i])return;video.currentTime=cues[i].start;activeCue=i;previousCue=i;video.play().catch(report);}
  async function translateCues(){
    const session=videoSession;if(!needsTranslation()||!session||session.running||session.paused||session.failed)return;
    if(!L.pendingSubtitleChunks(session.chunks,video.currentTime,video.playbackRate).length&&!(prefs.backgroundFill&&L.backgroundSubtitleChunk(session.chunks,video.currentTime,Date.now(),1800)))return;
    if(!subtitleSegmentation||!subtitleEditorial){session.failed=true;session.retryButton.hidden=false;report('UPDATE_CINDY_CHROME');session.playback?.update();return;}
    session.running=true;const g=generation,revision=session.revision;
    const current=()=>session===videoSession&&g===generation&&revision===session.revision&&!session.paused;
    try {
      const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
      async function worker(index){
        while(current()&&!session.failed){
          const pending=L.pendingSubtitleChunks(session.chunks,video.currentTime,video.playbackRate);
          // Near the playhead both workers run; beyond the window only one continues, so a seek never queues behind background work.
          let chunk=pending[0]||(index===0&&prefs.backgroundFill?L.backgroundSubtitleChunk(session.chunks,video.currentTime,Date.now(),1800):null);
          if(!chunk){if(!prefs.backgroundFill||!L.backgroundSubtitleChunk(session.chunks,video.currentTime,Date.now(),1800))return;await sleep(1000);continue;}chunk.busy=true;chunk.progress={stage:'accepted',updatedAt:Date.now(),attempt:1};session.overlay?.progress();
          // The translation runs in one persistent task, so earlier passages and their wording are already in the model's context; send only what it cannot know: the title and the words right before this passage.
          const lead=L.joinWords(session.words.slice(Math.max(0,chunk.start-40),chunk.start));
          const context=chunk.context||=('Video title: '+document.title.slice(0,300)+(lead?'\nWords just before this passage: '+lead:'')).slice(0,2000);
          try{
            // The last captions already translated before this passage. The plugin only shows them to a
            // fresh task (rollover, revisit, restart) so names and terms keep the wording used so far.
            const reference=cues.filter(c=>c.end<=chunk.words[0].start&&c.translation&&!c.provisional).slice(-12).map(c=>({text:c.text,translation:c.translation}));
            const r=await request({op:'subtitles',target:prefs.videoTarget,editorial:true,words:chunk.words,nextStart:chunk.nextStart,context,...(reference.length?{reference}:{})},progress=>{if(current()){chunk.progress=progress;session.overlay?.progress();}});if(!current())return;
            chunk.done=true;chunk.cues=r.cues;chunk.cache=r.cache;session.overlay?.progress();cues=session.chunks.flatMap(c=>c.done?c.cues:[]).sort((a,b)=>a.start-b.start);previousCue=-1;activeCue=-1;cueList();videoHandler?.();
            if(!session.playback?.buffering)note(`${t.progress} ${session.chunks.filter(c=>c.done).length} / ${session.chunks.length}`);
          }catch(e){
            if(!current())return;
            chunk.progress={...chunk.progress,...(e.stage?{stage:e.stage}:{}),finishedAt:Date.now()};
            if(['TIMEOUT','BUSY','BRIDGE_REQUEST_FAILED','SESSION_CHANGED','TASK_FAILED'].includes(e.message)){
              chunk.retries=(chunk.retries||0)+1;
              if(chunk.retries<=2){
                if(e.message==='TIMEOUT'&&chunk.retries===1){
                  const parts=L.splitSubtitleChunk(chunk);
                  if(parts.length){for(const part of parts){part.context=context;part.retries=2;part.recovery=chunk.recovery;}session.chunks.splice(session.chunks.indexOf(chunk),1,...parts);continue;}
                }
                chunk.retryAt=Date.now()+1500*chunk.retries;continue;
              }
              chunk.error=e.message;session.failed=true;session.retryButton.hidden=false;report(e);session.playback?.update();return;
            }
            if(!['BAD_MODEL_OUTPUT','SUBTITLE_FORMAT','SUBTITLE_COVERAGE','SUBTITLE_TRANSLATION','SUBTITLE_PAUSE','SUBTITLE_DURATION','SUBTITLE_LENGTH'].includes(e.message)){chunk.error=e.message;session.failed=true;session.retryButton.hidden=false;report(e);session.playback?.update();return;}
            const recovery=chunk.recovery||(chunk.recovery={count:0});
            if((chunk.depth||0)<4&&recovery.count<8){const parts=L.splitSubtitleChunk(chunk);if(parts.length){recovery.count++;for(const part of parts){part.recovery=recovery;part.context=context;}session.chunks.splice(session.chunks.indexOf(chunk),1,...parts);if(!session.playback?.buffering)note(t.repairingSubtitles);continue;}}
            chunk.error=e.message;session.retryButton.hidden=false;report(e);
            if(session.chunks.filter(c=>c.error).length>=2)session.failed=true;
          }finally{chunk.busy=false;session.overlay?.progress();}
        }
      }
      // Prepare the current passage and its successor concurrently, then stop at the look-ahead limit.
      await Promise.all([worker(0),worker(1)]);
      if(current()){const failed=session.chunks.find(c=>c.error);if(failed)report(failed.error);session.playback?.update();}
    }catch(e){if(current()){session.failed=true;session.retryButton.hidden=false;report(e);}}
    finally{session.running=false;if(session===videoSession&&(g!==generation||revision!==session.revision)&&!session.paused&&!session.failed)translateCues();}
  }
  // Only automatic sessions skip translation; a person who opened subtitles on purpose keeps the choice.
  function checkSameLanguage(session,language){if(session.languageChecked||!session.auto)return;session.languageChecked=true;session.language=language||null;if(language&&L.sameLanguage(language,prefs.videoTarget)){session.sameLanguage=true;cancel();videoSettings();session.overlay?.update();}}
  // Choosing another caption source takes the old source's timeline down at once: no stale subtitles, no translation of them.
  // Its language judgment goes with it, so the new source is checked again on its first read.
  function dropTimeline(session){session.languageChecked=false;session.sameLanguage=false;session.language=null;session.transcript=undefined;session.originalCues=undefined;session.words=[];session.chunks=[];session.revision=(session.revision||0)+1;cancel();cues=[];cueList();videoHandler?.();}
  function mergeCues(next){
    const session=videoSession;if(!session)return;
    const signature=JSON.stringify(next);if(signature===session.transcript)return;
    // Build the entire transcript timeline before asking for semantic grouping and translation.
    const words=L.subtitleWords(next,true);session.transcript=signature;session.originalCues=next;session.failed=false;session.words=words;session.chunks=L.subtitleChunks(words,true);session.revision=(session.revision||0)+1;
    cancel();cues=[];cueList();videoHandler?.();note(words.length?t.organizingSubtitles:t.waitSubtitles);
  }
  async function readCues(session){
    if(session!==videoSession||session.reading)return;
    session.reading=true;clearTimeout(videoTimer);
    try {
      if(!video.isConnected||(video.currentSrc&&video.currentSrc!==session.src)){
        // X drops players scrolled far away. Picking another one would start paid translation nobody asked for.
        if(site?.multi){carryVideo();close();}else showVideo(session.auto);
        return;
      }
      const youtube=youtubeSite;
      if(!session.imported){
        const tracks=[...video.textTracks].filter(x=>(x.kind==='subtitles'||x.kind==='captions')&&x.label!=='clone');
        // A site can list dozens of languages in any order: never just take the first.
        const track=tracks.includes(session.nativeTrack)?session.nativeTrack:tracks[L.pickCaptionTrack(tracks,{page:document.documentElement.lang,target:prefs.videoTarget})];
        if(tracks.length>1&&session.trackOptions?.length!==tracks.length){session.trackOptions=tracks.map((x,index)=>({id:String(index),label:x.label||x.language||String(index)}));session.trackId=String(tracks.indexOf(track));session.chooseTrack=id=>{session.nativeTrack=tracks[Number(id)];session.trackId=id;session.imported=false;dropTimeline(session);};videoSettings();}
        // X draws its own captions through a "clone"; other sites through whichever track they show.
        for(const x of video.textTracks)if(x!==track&&x.mode==='showing'&&(x.kind==='subtitles'||x.kind==='captions'))session.overlay?.track(x);
        if(track){session.nativeTrack=track;session.overlay?.track(track);const next=[...(track.cues||[])].map(c=>({start:c.startTime,end:c.endTime,text:L.cleanSubtitleText(c.text).slice(0,4000)})).filter(c=>c.text&&c.end>c.start);if(next.length&&!youtube){
          // Segmented captions arrive as the video buffers. Rebuilding on each batch cancels paid requests
          // in flight, so a longer transcript waits until playback gets close to the end of what is known.
          const known=session.originalCues,growing=known?.length&&next.length>known.length&&next[0].start===known[0].start&&known.at(-1).end-video.currentTime>30;
          if(!growing){checkSameLanguage(session,track.language);mergeCues(next);}
        }}
        if(youtube&&!session.fullTranscript&&!session.readBlocked&&Date.now()>=session.nextRead){
          session.attempts++;session.nextRead=Date.now()+Math.min(30000,3000*session.attempts);
          const requestedTarget=prefs.videoTarget,result=await sendMessage({type:'cindy-captions',language:'auto',target:requestedTarget});
          if(session!==videoSession)return;
          // The language was changed while the request was out: its machine translation is for the old target, so it is dropped and read again.
          if(result?.ok&&prefs.videoTarget!==requestedTarget){session.nextRead=0;return;}
          if(result?.ok){session.machineCues=Array.isArray(result.machine)?result.machine:[];session.machineTarget=requestedTarget;if(result.cues?.length){session.fullTranscript=true;checkSameLanguage(session,result.language);mergeCues(result.cues);}}else throw Object.assign(Error(result?.error||'SUBTITLE_UNAVAILABLE'),{reason:result?.reason});
        }
      }
      if(site?.external&&!session.imported&&!session.fullTranscript&&!session.readBlocked&&Date.now()>=session.nextRead){
        session.attempts++;session.nextRead=Date.now()+Math.min(30000,3000*session.attempts);
        const result=await sendMessage({type:'cindy-site-captions',target:prefs.videoTarget,track:session.trackId,id:siteMediaId(video)});
        if(session!==videoSession)return;
        if(!result?.ok)throw Object.assign(Error(result?.error||'SUBTITLE_UNAVAILABLE'),{reason:result?.reason});
        if(result.videoId)session.videoId=result.videoId;
        if(result.tracks?.length>1&&session.trackOptions?.length!==result.tracks.length){session.trackOptions=result.tracks.map(x=>({id:x.id,label:x.label||x.language||x.id}));session.trackId=result.chosen;session.chooseTrack=id=>{session.trackId=id;session.imported=false;session.fullTranscript=false;session.nextRead=0;dropTimeline(session);};videoSettings();}
        if(result.cues?.length){session.fullTranscript=true;checkSameLanguage(session,result.language);mergeCues(result.cues);}
      }
      // A page without any caption track also deserves a clear answer instead of an endless wait.
      if(!youtube&&!site?.external&&!session.imported&&!session.words?.length)session.attempts++;
      if(session.words?.length){session.noCaptions=false;translateCues();}else if(!session.readBlocked){session.noCaptions=session.attempts>=(youtube||site?.external?3:8);note(session.noCaptions?t.noCaptions:t.waitSubtitles);session.playback?.update();}
    }catch(e){if(session===videoSession){session.readBlocked=e.message!=='SUBTITLE_UNAVAILABLE';session.noCaptions=session.readBlocked||session.attempts>=3;session.playback?.update();session.retryButton.hidden=false;report(e);}}
    finally{session.reading=false;if(session===videoSession)videoTimer=setTimeout(()=>readCues(session),1200);}
  }
  let videoTab='subtitles',videoSubpage=null;
  function videoSettings(){
    const session=videoSession;if(!session||!body)return;body.replaceChildren();
    if(videoSubpage==='language'){
      // Second level: the whole language directory, with a way back.
      const head=el('div',undefined,'subpage-head');head.append(button('‹ '+t.back,()=>{videoSubpage=null;videoSettings();}),el('strong',t.videoLanguage));
      body.append(head,U.languageList({locale,value:prefs.videoTarget,onchange:value=>{setVideoTarget(value);videoSubpage=null;videoSettings();}}));
      body.querySelector('input[type=search]')?.focus();return;
    }
    // Three short pages instead of one long scroll: what to show, how to learn, how it behaves.
    const tabs=el('div',undefined,'tabs');for(const [id,label]of [['subtitles',t.video],['learning',t.learning],['options',t.options]]){const b=button(label,()=>{videoTab=id;videoSubpage=null;videoSettings();});b.setAttribute('aria-pressed',String(videoTab===id));tabs.append(b);}body.append(tabs);
    const segmented=(entries,current,pick)=>{const row=el('div',undefined,'segmented');for(const [value,label]of entries){const b=button(label,()=>pick(value));b.setAttribute('aria-pressed',String(current===value));row.append(b);}return row;};
    if(videoTab==='subtitles'){
      // One switch for Cindy's subtitles; when on, choose what they show. Turning them off keeps
      // the last display choice for the next time they are turned on.
      const on=prefs.videoMode!=='off';
      body.append(field(t.cindySubtitles,switchControl(t.cindySubtitles,on,next=>{applyVideoMode(next?(prefs.lastVideoMode||'both'):'off');videoSettings();})));
      if(on)body.append(field(t.show,segmented([['both',t.both],['translation',t.translationShort]],prefs.videoMode,mode=>{applyVideoMode(mode);videoSettings();})));
      // The target language can be changed at any time, even when the captions already match it.
      if(session.trackOptions?.length>1&&session.chooseTrack){const sourceTrack=el('select');sourceTrack.setAttribute('aria-label',t.subtitleSource);for(const option of session.trackOptions){const o=el('option',option.label);o.value=option.id;sourceTrack.append(o);}sourceTrack.value=session.trackId;sourceTrack.onchange=()=>{session.chooseTrack(sourceTrack.value);clearTimeout(videoTimer);readCues(session);};body.append(field(t.subtitleSource,sourceTrack));}
      const languageRow=button('',()=>{videoSubpage='language';videoSettings();},'nav-row');languageRow.append(el('span',t.videoLanguage),el('span',(L.languageName(prefs.videoTarget)||prefs.videoTarget)+'  ›','nav-value'));body.append(languageRow);
      if(on&&session.sameLanguage){const same=el('small',undefined,'inline-note');same.append(el('span',t.sameLanguage.replace('{language}',L.languageName(prefs.videoTarget)||prefs.videoTarget)),button(t.translateAnyway,()=>{session.sameLanguage=false;session.paused=false;session.failed=false;translateCues();session.playback?.update();videoHandler?.();session.overlay?.update();videoSettings();},'text-link'));body.append(same);}
      if(!on)body.append(el('small',t.offHint));
      if(on)body.append(field(t.subtitleSize,segmented([['small',t.small],['medium',t.medium],['large',t.large]],prefs.videoSize,size=>{prefs.videoSize=size;savePreferences({videoSize:size}).catch(report);session.overlay?.update();videoSettings();})),field(t.captionTheme,segmented([['dark',t.dark],['light',t.light]],prefs.captionTheme||'dark',value=>{prefs.captionTheme=value;savePreferences({captionTheme:value}).catch(report);session.overlay?.update();videoSettings();})));
    }else if(videoTab==='learning'){
      const keyed=(text,key,fn)=>{const b=button(text,fn);b.append(el('kbd',key));b.setAttribute('aria-keyshortcuts',key);return b;};
      const controls=el('div',undefined,'tool-row');controls.append(keyed(t.previous,'A',()=>jump(Math.max(0,activeCue-1))),keyed(t.replay,'S',()=>jump(Math.max(0,activeCue))),keyed(t.next,'D',()=>jump(Math.min(cues.length-1,activeCue+1))));body.append(controls);
      const speed=el('select');speed.setAttribute('aria-label',t.playbackSpeed);for(const n of [.5,.75,1,1.25,1.5,2]){const o=el('option',n+'×');o.value=n;speed.append(o);}speed.value=video.playbackRate;speed.onchange=()=>video.playbackRate=Number(speed.value);
      body.append(field(t.playbackSpeed,speed),field(t.repeat+' · R',switchControl(t.repeat,repeat,v=>repeat=v)),field(t.pause+' · Q',switchControl(t.pause,autoPause,v=>autoPause=v)),el('small',t.shortcutsHint));
      const documentView=el('details');documentView.append(el('summary',t.readTranscript),el('article',undefined,'subtitle-document'));body.append(documentView,el('div',undefined,'list video-list'));
    }else{
      body.append(field(t.bufferPause,switchControl(t.bufferPause,prefs.bufferPause,v=>{prefs.bufferPause=v;session.playback?.update();return savePreferences({bufferPause:v});})),field(t.autoVideo,switchControl(t.autoVideo,prefs.autoVideo,v=>{prefs.autoVideo=v;return savePreferences({autoVideo:v});})),field(t.playerSubtitleButton,switchControl(t.playerSubtitleButton,prefs.playerSubtitleButton,v=>{preferenceRevision++;prefs.playerSubtitleButton=v;playerSubtitleButtonReady=true;syncPlayerSubtitleButton();return savePreferences({playerSubtitleButton:v});})),field(t.backgroundFill,switchControl(t.backgroundFill,prefs.backgroundFill,v=>{prefs.backgroundFill=v;if(v)translateCues();return savePreferences({backgroundFill:v});})),el('small',t.backgroundFillHint));
      const files=el('div',undefined,'stack');files.append(el('h3',t.subtitleFiles,'section-title'));const fileRow=el('div',undefined,'row');fileRow.append(button(t.subtitles,importSubtitleFile),button(t.export,()=>download(L.exportSubtitles(cues),'subtitles.srt')),...(subtitleCacheSupported?[button(U.subtitleStatusCopy(locale).retranslate,async()=>{cancel();session.paused=true;session.playback?.update();await request({op:'subtitle-cache-clear',target:prefs.videoTarget});if(session!==videoSession)return;resetSubtitleTranslation();})]:[]),session.retryButton);files.append(fileRow);body.append(files);
      body.append(button(t.modelSettings,showSettings,'text-link'));
    }
    cueList();
  }
  function importSubtitleFile(){const session=videoSession;if(!session)return;const file=el('input');file.type='file';file.accept='.srt,.vtt';file.hidden=true;file.onchange=async()=>{try{const f=file.files[0];if(!f)return;if(f.size>2000000)throw Error('SUBTITLE_TOO_LARGE');const next=L.parseSubtitles(await f.text());if(session!==videoSession)return;session.imported=true;session.failed=false;session.paused=false;session.noCaptions=false;session.sameLanguage=false;mergeCues(next);translateCues();session.overlay?.update();}catch(e){report(e);}finally{file.remove();}};body.append(file);file.click();}
  let requestedMedia=null,carried=null,resuming=null;
  // X replaces the player when a post opens from the feed (or the feed comes back): the same video in
  // another element. Subtitles someone turned on follow it there, keeping the session's identity so the
  // finished passages come from the cache and the same task. Any explicit Cindy action drops the carry.
  function carryVideo(){
    // A session the person cancelled, or that failed, stays stopped: only a deliberate click starts paid work again.
    // Without a session there is nothing new to say: a record the player-removal check saved a moment ago must survive the navigation check.
    if(!xSite||!videoSession||!video)return;
    if(videoSession.paused||videoSession.failed){carried=null;return;}
    // A post can hold several videos: its own id only stands in when no media id was ever seen.
    const now=xVideoIds(video),media=videoSession.ids?.media||now.media,id=media?{media}:{post:videoSession.ids?.post||now.post};
    carried=id.media||id.post?{...id,videoId:videoSession.videoId,auto:videoSession.auto,until:Date.now()+10000}:null;
  }
  function resumeCarried(){
    const carry=carried;if(!carry||videoSession||disposed)return;
    // Like automatic subtitles, a carried session never takes over a page being translated.
    if(translated||translations.size){carried=null;return;}
    if(Date.now()>carry.until){carried=null;return;}
    const found=[...document.querySelectorAll('video')].filter(m=>{const ids=xVideoIds(m);return carry.media?ids.media===carry.media:ids.post===carry.post;}),media=found.length===1?found[0]:null;if(!media)return;
    // While the panel is prepared, a click on Cindy (open clears resuming) or a page translation that
    // another automatic start began (it shares configure()) must win: showVideo would cancel that work.
    carried=null;resuming=carry;const epoch=panelEpoch;
    preparePanel(epoch).then(ok=>{
      if(resuming!==carry)return;resuming=null;
      if(!ok||epoch!==panelEpoch||!runtimeReady()||videoSession||translated||translations.size)return;
      if(media.isConnected){requestedMedia=media;return showVideo(carry.auto,carry.videoId);}
      // X swapped the player while the panel was being prepared: keep the record, and its original expiry, for the next match.
      carried=carry;
    }).catch(()=>{resuming=null;});
  }
  // A feed holds many players; the one playing on screen is the one meant.
  function siteMediaId(media){
    if(site?.id==='tiktok')return (media.closest('[id^="xgwrapper-"]')?.id.match(/(\d+)$/)||location.pathname.match(/\/video\/(\d+)/))?.[1];
    return undefined;
  }
  function pickMedia(){
    const all=allMedia(),shown=all.filter(v=>v.getClientRects().length);
    // TikTok draws on a canvas over a zero-height <video>: the player's box is the visible one.
    const area=v=>{const r=(v.closest(playerSelector)||v).getBoundingClientRect();return Math.max(0,Math.min(r.right,innerWidth)-Math.max(r.left,0))*Math.max(0,Math.min(r.bottom,innerHeight)-Math.max(r.top,0));};
    // One player can hold an ad and the programme: the programme is the one with captions.
    const captioned=v=>site.multi||!v.textTracks?0:[...v.textTracks].some(x=>x.kind==='subtitles'||x.kind==='captions')?0:1;
    return shown.filter(v=>area(v)>0).sort((a,b)=>captioned(a)-captioned(b)||Number(a.paused)-Number(b.paused)||area(b)-area(a))[0]||shown[0]||all[0];
  }
  // auto marks a session the page started on its own; the first caption read already checks the language with it.
  async function showVideo(auto=false,videoId){
    clear('video');video=requestedMedia?.isConnected?requestedMedia:pickMedia();requestedMedia=null;
    // The player lives in an embedded frame, which runs its own copy of this script.
    if(!video&&document.querySelector(embeddedPlayers)){
      // Several embedded players can share a page: start only the one most on screen, never all of them.
      const onScreen=f=>{const r=f.getBoundingClientRect();return Math.max(0,Math.min(r.right,innerWidth)-Math.max(r.left,0))*Math.max(0,Math.min(r.bottom,innerHeight)-Math.max(r.top,0));};
      const frame=[...document.querySelectorAll(embeddedPlayers)].sort((a,b)=>onScreen(b)-onScreen(a))[0];
      if(frame&&onScreen(frame)>0)sendMessage({type:'cindy-frame-video',src:frame.src}).catch(()=>{});
      close();return;
    }
    if(!video){body.append(el('p',t.noVideo));videoTimer=setTimeout(()=>{if(!disposed&&!videoSession&&host?.style.getPropertyValue('display')!=='none')showVideo(auto,videoId);},1200);return;}
    const media=video;
    if(cueMedia!==media||media.currentSrc!==cueMediaSource){cues=[];cueMedia=media;cueMediaSource=media.currentSrc;}
    cues=[];const session=videoSession={src:media.currentSrc,auto,running:false,paused:false,failed:false,imported:false,attempts:0,nextRead:0,...(videoId?{videoId}:{}),...(xSite?{ids:xVideoIds(media)}:{})};
    session.retry=async()=>{if(!subtitleSegmentation||!subtitleEditorial)await configure();session.retryButton.hidden=true;for(const chunk of session.chunks||[]){delete chunk.error;delete chunk.recovery;delete chunk.retryAt;delete chunk.retries;}session.failed=false;session.paused=false;session.attempts=0;session.nextRead=0;session.readBlocked=false;clearTimeout(videoTimer);return readCues(session);};
    // A manually opened player session is restorable on every supported site,
    // including YouTube when automatic opening is disabled. An X feed is the
    // exception: after a reload its address no longer says which video was meant.
    if(!xSite||/\/status\/\d+/.test(location.pathname))rememberVideo(true);
    session.retryButton=button(t.retrySubtitles,session.retry);session.retryButton.hidden=true;videoSettings();session.overlay=mountVideoCaptions(media);note(t.waitSubtitles);
    videoHandler=()=>{
      session.playback?.update();
      if(captionsEnabled()&&previousCue>=0&&cues[previousCue]&&media.currentTime>=cues[previousCue].end&&media.currentTime<cues[previousCue].end+1){if(repeat){media.currentTime=cues[previousCue].start;return;}if(autoPause){session.playback?.pauseByUser();previousCue=-1;}}
      const i=cues.findIndex(c=>media.currentTime>=c.start&&media.currentTime<c.end),changed=i!==activeCue;activeCue=i;if(i>=0)previousCue=i;
      const pending=session.chunks?.some(c=>!c.done&&media.currentTime>=c.words[0].start&&media.currentTime<c.words.at(-1).end);const raw=session.originalCues?.find(c=>media.currentTime>=c.start&&media.currentTime<c.end);let shown=prefs.videoMode==='original'?raw:cues[i]||((pending||session.failed)?raw:undefined);
      if(shown&&shown===raw&&needsTranslation()&&session.machineCues?.length&&session.machineTarget===prefs.videoTarget){const machine=session.machineCues.find(c=>media.currentTime>=c.start&&media.currentTime<c.end);if(machine?.text)shown={...raw,translation:machine.text,provisional:true};}
      session.overlay?.render(shown);
      if(changed)for(const b of body.querySelectorAll('[data-index]'))b.classList.toggle('active',Number(b.dataset.index)===i);
    };media.addEventListener('timeupdate',videoHandler);session.playback=globalThis.CindySubtitlePlayback.create(media,{state:()=>!needsTranslation()||!prefs.bufferPause||session.paused||session.noCaptions?{ready:true,ahead:Infinity}:session.failed||session.chunks?.some(c=>c.error&&c.words.at(-1).end>media.currentTime&&c.words[0].start<=media.currentTime+15*media.playbackRate)?{blocked:true}:!session.words?.length?{ahead:0,ready:false}:L.subtitleBuffer(session.chunks,media.currentTime,media.playbackRate),waiting:()=>note(t.bufferingSubtitles),ready:()=>{if(!session.failed)note(t.subtitlesReady);},error:report});
    session.seekHandler=()=>{const time=media.currentTime,until=time+90*media.playbackRate,busy=(session.chunks||[]).filter(c=>c.busy);if(busy.length&&!busy.some(c=>c.words.at(-1).end>time&&c.words[0].start<=until))cancel();if(L.pendingSubtitleChunks(session.chunks,time,media.playbackRate).length)session.failed=false;translateCues();};media.addEventListener('seeked',session.seekHandler);videoHandler();readCues(session);
  }
  function download(text,name){const u=URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'})),a=el('a');a.href=u;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(u),1000);}
  let selectionButton, selectionStart, selectionDragged=false;
  const startupPreferenceRevision=preferenceRevision;
  const preferencesReady=extensionCall(()=>api.storage?.local?.get?.('cindyReadingPreferences')||{}).then(data=>{
    if(startupPreferenceRevision===preferenceRevision){
      const stored=data?.cindyReadingPreferences||{};
      prefs.selectionButton=stored.selectionButton===true;
      prefs.playerSubtitleButton=stored.playerSubtitleButton!==false;
    }
    playerSubtitleButtonReady=true;syncPlayerSubtitleButton();
  }).catch(()=>{playerSubtitleButtonReady=true;syncPlayerSubtitleButton();});
  const selectionEventIsOurs=e=>e.composedPath().includes(host)||e.composedPath().some(n=>n instanceof Element&&(n.hasAttribute('data-cindy-captions')||n.hasAttribute('data-cindy-selection-entry')));
  document.addEventListener('mousedown',e=>{
    if(!e.isTrusted||e.button!==0||selectionEventIsOurs(e))return;
    selectionButton?.remove();selectionButton=null;
    selectionStart={x:e.clientX,y:e.clientY};selectionDragged=false;
  },{signal:lifecycle.signal});
  document.addEventListener('mousemove',e=>{
    if(!selectionStart||selectionDragged)return;
    selectionDragged=Math.abs(e.clientX-selectionStart.x)>4||Math.abs(e.clientY-selectionStart.y)>4;
  },{passive:true,signal:lifecycle.signal});
  document.addEventListener('mouseup',e=>{
    const dragged=selectionDragged;selectionStart=null;selectionDragged=false;
    if(!e.isTrusted||selectionEventIsOurs(e))return;
    selection();selectionButton?.remove();selectionButton=null;
    // A click or double-click selects text on the page but is not an explicit
    // request for Cindy. Only a real drag may create the contextual entry.
    if(prefs.selectionButton!==true||!dragged||!window.getSelection()?.toString().trim()||!selected)return;
    if(!runtimeReady())return;
    let rect;try{rect=window.getSelection().getRangeAt(0).getBoundingClientRect();}catch{}
    if(!rect||!rect.width&&!rect.height)rect={left:e.clientX,right:e.clientX,top:e.clientY,bottom:e.clientY};
    selectionPoint={x:rect.left,y:rect.bottom+8,above:rect.top-8};
    // Before Cindy has told the page its interface language, follow the browser's.
    const zh=String(localeKnown?locale:globalThis.navigator?.language||'').startsWith('zh'),labels=zh?{translate:'翻译',explain:'解释'}:{translate:'Translate',explain:'Explain'};
    const h=el('div');h.dataset.cindySelectionEntry='true';
    const above=rect.top>52,top=above?rect.top-44:Math.min(rect.bottom+8,innerHeight-44),left=Math.max(8,Math.min(rect.left,innerWidth-200));
    isolateHost(h,{position:'fixed',left:left+'px',top:Math.max(8,top)+'px','z-index':'2147483645'});
    const s=h.attachShadow({mode:'closed'}),bar=el('div',undefined,'bar');bar.setAttribute('role','toolbar');bar.setAttribute('aria-label','Cindy');
    const mark=el('img');mark.src=brandURL;mark.alt='';mark.className='mark';bar.append(mark);
    for(const [label,action] of [[labels.translate,'selection'],[labels.explain,'selection-explain']]){const b=el('button',label);b.type='button';b.onclick=()=>{h.remove();selectionButton=null;return open(action);};bar.append(b);}
    s.append(el('style',`:host{all:initial}.bar{display:flex;align-items:center;gap:2px;height:36px;padding:0 4px 0 6px;border:1px solid #d7d7d4;border-radius:10px;background:#fff;box-shadow:0 4px 16px rgba(0,0,0,.15);font:13px/18px -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",Inter,sans-serif;color:#262626;animation:in .12s ease-out}
      .mark{width:18px;height:18px;border-radius:5px;margin-right:4px}button{all:unset;height:28px;padding:0 10px;border-radius:7px;cursor:pointer;color:inherit;white-space:nowrap}button:hover{background:#e5e5e5}button:focus-visible{box-shadow:0 0 0 2px rgba(65,124,221,.5)}
      @keyframes in{from{opacity:0;transform:translateY(4px)}}@media(prefers-reduced-motion:reduce){.bar{animation:none}}
      @media(prefers-color-scheme:dark){.bar{background:#2c2c2a;border-color:#3c3c3a;color:#d4d4d4;box-shadow:0 4px 16px rgba(0,0,0,.5)}button:hover{background:#3c3c3a}}`),bar);
    document.documentElement.append(h);selectionButton=h;
  },{signal:lifecycle.signal});
  // While the agent works on this page: a thin Cindy-red glow around the viewport and a small label.
  // The glow never takes clicks; when a Cindy task owns the activity, the label offers a "View task"
  // link to jump back to that task. Everything lives in a closed shadow root (so page reads do not
  // see it) and fades a few seconds after the last action (long enough to bridge thinking between
  // steps). Screenshots hide it first.
  const AGENT_MARK_MS=20000;
  let agentMark,agentMarkTimer,agentCopy,agentMarkSeq=0,agentLabelNode,agentLabelText,agentTaskAction,agentTaskText;
  function endAgentMark(){agentMarkSeq++;clearTimeout(agentMarkTimer);const leaving=agentMark;if(!leaving)return;leaving.classList.add('leaving');agentMarkTimer=setTimeout(()=>{leaving.remove();if(agentMark===leaving){agentMark=null;agentLabelNode=agentLabelText=agentTaskAction=agentTaskText=null;}},800);}
  async function agentStrings(){
    if(!agentCopy){agentCopy=t;try{const r=await request({op:'config'});agentCopy=U.copy(r.locale||'en');sendMessage({type:'cindy-ui-locale',locale:r.locale||'en'}).catch(()=>{});}catch{}}
    return agentCopy;
  }
  // A page Browser Use opened says so until the user acts on it with real input (agent events are not trusted).
  let openedMark,openedTitleObserver,originalTitle,markedTitle,openedByCindy=false,userClaimed=false;
  let titleBurstStart=0,titleWrites=0,titlePaused=false;
  // The tab strip must identify Cindy's pages even without optional tabGroups permission.
  // Observe the head only: page content changes must not turn this into a full-page observer.
  function updateOpenedTitle(){
    if(!openedByCindy||titlePaused||!runtimeReady()||document.title===markedTitle)return;
    // A page observer can undo each prefix in the same microtask checkpoint.
    // Yield the title for this document, keeping the badge and takeover listeners.
    const now=performance.now();
    if(now-titleBurstStart>=100){titleBurstStart=now;titleWrites=0;}
    if(++titleWrites>8){
      titlePaused=true;openedTitleObserver?.disconnect();
      originalTitle=markedTitle=undefined;
      return;
    }
    originalTitle=document.title;document.title='[Cindy] '+originalTitle;markedTitle=document.title;
  }
  function clearOpenedTitle(){
    openedByCindy=false;titlePaused=false;titleWrites=0;openedTitleObserver?.disconnect();openedTitleObserver=null;
    if(markedTitle!==undefined&&document.title===markedTitle)document.title=originalTitle;
    originalTitle=markedTitle=undefined;
  }
  function tookOver(e){
    if(!e.isTrusted||!openedByCindy||e.target===agentMark)return;
    userClaimed=true;clearOpenedTitle();openedMark?.remove();openedMark=null;
    for(const type of ['pointerdown','keydown'])document.removeEventListener(type,tookOver,true);
    sendMessage({type:'cindy-user-took-over'}).catch(()=>{});
  }
  async function showOpenedMark(){
    if(disposed||userClaimed)return;
    openedByCindy=true;updateOpenedTitle();
    if(!titlePaused&&!openedTitleObserver&&document.head){openedTitleObserver=new MutationObserver(updateOpenedTitle);openedTitleObserver.observe(document.head,{subtree:true,childList:true,characterData:true});}
    for(const type of ['pointerdown','keydown'])document.addEventListener(type,tookOver,{capture:true,signal:lifecycle.signal});
    const copy=await agentStrings();
    if(disposed||userClaimed||openedMark?.isConnected)return;
    openedMark=el('div');openedMark.setAttribute('data-cindy-agent-tab','');
    isolateHost(openedMark,{position:'fixed',right:'12px',bottom:'12px',display:'block','z-index':'2147483644','pointer-events':'none'});
    const root=openedMark.attachShadow({mode:'closed'});
    root.append(el('style',`.pill{display:flex;align-items:center;gap:6px;padding:5px 11px 5px 6px;border-radius:999px;background:rgba(32,32,32,.86);color:#fff;font:600 12px/1.2 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;box-shadow:0 3px 12px rgba(0,0,0,.2);white-space:nowrap}
.pill img{width:15px;height:15px;border-radius:50%;background:#fff}.dot{width:6px;height:6px;border-radius:50%;background:#d93a3a}`));
    const pill=el('div',undefined,'pill');const icon=el('img');icon.src=brandURL;icon.alt='';pill.append(icon,el('span',copy.agentOpened),el('span',undefined,'dot'));
    root.append(pill);document.documentElement.append(openedMark);
  }
  async function markAgent(hidden,clear,opened,ms,hasTask){
    if(opened){await showOpenedMark();return;}
    if(clear){endAgentMark();return;}
    if(hidden){agentMarkSeq++;agentMark?.style.setProperty('display','none','important');openedMark?.style.setProperty('display','none','important');return;}
    const seq=++agentMarkSeq;
    openedMark?.style.setProperty('display','block','important');
    await agentStrings();
    if(disposed||seq!==agentMarkSeq)return;
    if(!agentMark?.isConnected){
      agentMark=el('div');agentMark.setAttribute('data-cindy-agent-mark','');
      isolateHost(agentMark,{position:'fixed',inset:'0',display:'block','z-index':'2147483645','pointer-events':'none'});
      const root=agentMark.attachShadow({mode:'closed'});
      root.append(el('style',`@keyframes fade{to{opacity:0}}:host(.leaving) .frame,:host(.leaving) .label{animation:fade .8s ease forwards;pointer-events:none}
.frame{position:fixed;inset:0;pointer-events:none;box-shadow:inset 0 0 0 2px rgba(217,58,58,.85),inset 0 0 22px rgba(217,58,58,.35);animation:glow 1.6s ease-in-out infinite alternate}
.label{position:fixed;top:10px;left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:7px;padding:6px 12px 6px 8px;border-radius:999px;background:#d93a3a;color:#fff;font:600 12px/1.2 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;box-shadow:0 4px 14px rgba(0,0,0,.18);white-space:nowrap;pointer-events:none}
.label.has-task{padding:4px 5px 4px 8px;pointer-events:auto;cursor:pointer;transition:background-color .15s ease,box-shadow .15s ease}
.label.has-task:hover{background:#c53030;box-shadow:0 6px 18px rgba(0,0,0,.24)}
.label.has-task:active{background:#b52828}
.label img{width:16px;height:16px;border-radius:50%;background:#fff;flex:none}
.task-link{all:unset;display:inline-flex;align-items:center;gap:3px;padding:2px 8px;margin-left:1px;border-radius:999px;background:rgba(255,255,255,.18);color:#fff;font-family:inherit;font-size:11px;font-weight:600;line-height:1.2;cursor:pointer;transition:background-color .15s ease}
.label.has-task:hover .task-link,.task-link:hover{background:rgba(255,255,255,.28)}
.task-link:focus-visible{outline:2px solid #fff;outline-offset:2px}
.task-link .arrow{font-size:11px;line-height:1}
.task-link[hidden]{display:none}
@keyframes glow{from{opacity:.65}to{opacity:1}}@media (prefers-reduced-motion:reduce){.frame{animation:none}.label.has-task,.task-link{transition:none}}`));
      agentLabelNode=el('div',undefined,'label');const icon=el('img');icon.src=brandURL;icon.alt='';
      agentLabelText=el('span',agentCopy.agentWorking);
      agentTaskAction=el('button',undefined,'task-link');agentTaskAction.type='button';agentTaskAction.hidden=true;
      agentTaskText=el('span',agentCopy.viewTask);const arrow=el('span','↗','arrow');arrow.setAttribute('aria-hidden','true');
      agentTaskAction.append(agentTaskText,arrow);
      const stopPageEvent=e=>{if(agentLabelNode?.classList.contains('has-task'))e.stopPropagation();};
      agentLabelNode.addEventListener('pointerdown',stopPageEvent);
      agentLabelNode.addEventListener('mousedown',stopPageEvent);
      agentLabelNode.addEventListener('click',e=>{
        if(!e.isTrusted||!agentLabelNode?.classList.contains('has-task')||agentMark?.classList.contains('leaving')||!runtimeReady())return;
        e.preventDefault();e.stopPropagation();
        sendMessage({type:'cindy-open-agent-task'}).catch(()=>{});
      });
      agentLabelNode.append(icon,agentLabelText,agentTaskAction);
      root.append(el('div',undefined,'frame'),agentLabelNode);
      document.documentElement.append(agentMark);
    }
    const actionable=hasTask===true;
    agentLabelText.textContent=agentCopy.agentWorking;
    agentTaskText.textContent=agentCopy.viewTask;
    agentLabelNode.classList.toggle('has-task',actionable);
    agentTaskAction.hidden=!actionable;
    agentMark.style.setProperty('display','block','important');agentMark.classList.remove('leaving');
    clearTimeout(agentMarkTimer);
    // A mark re-sent after the page loaded only lasts for the time the worker has left.
    agentMarkTimer=setTimeout(endAgentMark,Number.isFinite(ms)&&ms>0?Math.min(ms,AGENT_MARK_MS):AGENT_MARK_MS);
  }
  function onRuntimeMessage(m,_sender,reply){if(!runtimeReady())return;if(m?.type==='cindy-agent-mark'&&_sender.id===api.runtime.id){markAgent(m.hidden===true,m.clear===true,m.opened===true,m.ms,m.task===true).then(()=>reply({ok:true}),()=>reply({ok:false}));return true;}if(m?.type==='cindy-learning-progress'){if(_sender.id===api.runtime.id)progressHandlers.get(m.id)?.(m.progress);return;}// Side panel page commands use their own type: older page scripts open their panel for any unknown cindy-ui action.
    if(m?.type==='cindy-page'&&_sender.id===api.runtime.id&&!inFrame&&['state','translate','video'].includes(m.action)){pageCommand(m.action).then(r=>{if(!disposed)reply(r);},e=>{if(!disposed)reply({ok:false,error:e?.message||String(e)});});return true;}
    if(m?.type!=='cindy-ui')return;if(inFrame?!m.frame||!allMedia().length:m.frame)return;open(m.action).then(()=>{if(!disposed)reply({ok:true});},e=>{report(e);if(!disposed)reply({ok:false,error:e.message});}).catch(()=>{});return true;}
  api.runtime.onMessage.addListener(onRuntimeMessage);
  let autoOpening=false,nextAutoAttempt=0,autoTranslatedURL='';
  async function autoOpen(){
    if(!runtimeReady()||autoOpening||videoSession)return;
    if(document.querySelector('video,audio'))ensureVideoEntry();
    // An embedded player only starts when someone asks for it.
    if(inFrame)return;
    const youtube=autoVideoSite&&!!document.querySelector('video');
    // Automatic subtitles never take over a page the reader is translating:
    // starting them would cancel the page translation and move the panel.
    if(translated||translations.size)return;
    let stored;
    try{stored=(await extensionCall(()=>api.storage.local.get('cindyReadingPreferences'))).cindyReadingPreferences||{};}catch{return;}
    // Video subtitles are enabled on a fresh install. An explicit false is
    // the only opt-out; site translation remains opt-in per origin. The two
    // settings are read separately, and the explicit per-site choice wins.
    const siteEnabled=stored.autoSites?.[location.origin]===true,videoEnabled=youtube&&stored.autoVideo!==false;
    if(!siteEnabled&&!videoEnabled){
      // Keep the one-second navigation timer from re-reading the stored opt-out
      // forever. An explicit settings change runs configure() and restores the
      // current persisted preference before the next automatic attempt.
      if(youtube)prefs.autoVideo=false;
      if(prefs.autoSites&&typeof prefs.autoSites==='object')prefs.autoSites[location.origin]=false;
      nextAutoAttempt=Date.now()+5000;
      return;
    }
    autoOpening=true;nextAutoAttempt=Date.now()+5000;
    // Translate a page automatically once per address: restoring the original stays restored.
    try{await configure();if(prefs.autoSites[location.origin]===true){nextAutoAttempt=Infinity;if(autoTranslatedURL!==location.href){autoTranslatedURL=location.href;await togglePage();}}else if(youtube&&prefs.autoVideo){makePanel();await showVideo(true);}}catch{}finally{autoOpening=false;}
  }
  if(!inFrame)sendMessage({type:'cindy-agent-tab'}).then(r=>{if(r?.opened)showOpenedMark();}).catch(()=>{});
  sendMessage({type:'cindy-video-resume'}).then(r=>{if(r?.enabled)open('video').catch(()=>{});else autoOpen();}).catch(()=>{});
  const scheme=!inFrame&&globalThis.matchMedia?.('(prefers-color-scheme: dark)');
  if(scheme){
    const reportScheme=()=>{
      if(!document.hidden&&runtimeReady())sendMessage({type:'cindy-color-scheme',dark:scheme.matches}).catch(()=>{});
    };
    reportScheme();
    scheme.addEventListener?.('change',reportScheme,{signal:lifecycle.signal});
    document.addEventListener('visibilitychange',reportScheme,{signal:lifecycle.signal});
  }
  let lastURL=location.href;navigationTimer=setInterval(()=>{if(!runtimeReady())return;const youtube=autoVideoSite;if(!videoSession||site?.multi)ensureVideoEntry();if(lastURL!==location.href){lastURL=location.href;restorePage();carryVideo();close();selectionButton?.remove();selected='';cues=[];autoOpen();}else if(!videoSession&&youtube&&prefs.autoVideo&&Date.now()>=nextAutoAttempt)autoOpen();resumeCarried();},1000);
  document.addEventListener('yt-navigate-finish',()=>{ensureVideoEntry();autoOpen();},{signal:lifecycle.signal});
  // Several players render their control bar on hover; do not leave the entry to the one-second timer.
  if(site.id!=='generic'&&!youtubeSite){let entryTimer;document.addEventListener('pointerover',e=>{if(!e.target.closest?.(playerSelector))return;clearTimeout(entryTimer);entryTimer=setTimeout(()=>{if(runtimeReady())ensureVideoEntry();},120);},{capture:true,passive:true,signal:lifecycle.signal});}
  document.addEventListener('keydown',e=>{if(e.key==='Escape'){videoSession?.overlay?.closeSettings();if(!videoSession)hidePanel();selectionButton?.remove();}},{signal:lifecycle.signal});
  // Learning shortcuts follow the video, not the panel: they are only skipped inside editable fields and Cindy's own surfaces.
  function videoShortcut(e){if(!videoSession||!e.isTrusted||e.metaKey||e.ctrlKey||e.altKey||e.shiftKey||!captionsEnabled())return;const path=e.composedPath(),target=path[0];if(target instanceof Element&&(/INPUT|TEXTAREA|SELECT/.test(target.tagName)||target.isContentEditable))return;if(path.some(n=>n instanceof Element&&(n.hasAttribute('data-cindy-panel')||n.hasAttribute('data-cindy-captions'))))return;const actions={a:()=>jump(Math.max(0,activeCue-1)),s:()=>jump(Math.max(0,activeCue)),d:()=>jump(Math.min(cues.length-1,activeCue+1)),q:()=>{autoPause=!autoPause;videoSettings();},r:()=>{repeat=!repeat;videoSettings();}};const run=actions[e.key];if(!run)return;e.preventDefault();e.stopPropagation();run();}
  document.addEventListener('keydown',videoShortcut,{capture:true,signal:lifecycle.signal});
})();
