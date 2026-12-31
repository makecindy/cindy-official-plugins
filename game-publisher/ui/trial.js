'use strict';
const trialPrefs = { sdk:false, lang:'zh-CN', rail:true, safe:false, drawer:true, drawerWidth:364, wall:'review', pane:'运行', layouts:{ bilibili:'immersive', xiaohongshu:'capsule', douyin:'feed' },halfRatio:75 };
const THEME_LABEL = {
  taptap:'TapTap Play · 青绿精工',
  bilibili:'B 站 Toy · 樱粉小电视',
  xiaohongshu:'小红书 · 纯白画报笔记',
  douyin:'抖音小站 · 暗夜霓虹',
  itch:'itch.io · HTML5 网页试玩',
  original:'原版游戏',
  compare:'五端同屏对比',
};
const row = (...children) => el('div',{class:'trial-row'},...children);
const inspectorGroup=(...nodes)=>el('section',{class:'inspect-group'},...nodes);
const groupTitle=(title,...actions)=>row(el('h3',{},title),el('span',{class:'grow'}),...actions);
const miniText = text => el('small',{},text);
const trialBtn = (text,fn,title) => button(text,fn,{title});
const pickOne = (label,items,value,fn) => el('select',{'aria-label':label,title:label,onchange:e=>fn(e.target.value)},
  ...items.map(([id,text])=>el('option',{value:id,selected:id===value},text)));
let deviceSizer;
function fitDeviceLabel(entries){
  for(const {target,contentRect} of entries){
    const selected=target.selectedOptions[0];
    if(!selected)continue;
    const item=trialDevices.find(d=>d.id===target.value);
    if(!item?.w)continue;
    const name=item.id==='phone'?'iPhone':item.name;
    const dimensions=item.w+'×'+item.h;
    target.title=name+' · '+dimensions;
    writeText(target.querySelector('.device-caption')||selected,contentRect.width<(name.length>4?139:128)?name:target.title);
  }
}
function devicePicker(prefs,device){
  deviceSizer ??= new ResizeObserver(fitDeviceLabel);
  const picker=pickOne('设备',[...trialDevices.map(d=>[d.id,d.w?(d.id==='phone'?'iPhone':d.name)+' · '+d.w+'×'+d.h:d.name]),['all','五屏对比']],view.device,v=>{if(v!=='all')prefs.last=v;device(v);});
  if(CSS.supports('appearance:base-select')&&CSS.supports('selector(::picker(select))')){
    picker.prepend(el('button',{class:'device-caption',type:'button'},picker.selectedOptions[0]?.textContent||'自适应'));
  }
  deviceSizer.observe(picker);
  return picker;
}
let disposeTrial = () => {};
let comparison=null;
let shareDismissed='';
let shareContext='';
function snapshotOf(r) {
  const samples=r.samples?.slice(-10) || [];
  if(samples.length<2)return null;
  return {device:r.d.name,n:samples.length,
    fps:Math.round(samples.reduce((sum,v)=>sum+v.fps,0)/samples.length*10)/10,
    gap:Math.max(...samples.map(v=>v.gap)),slow:samples.reduce((n,v)=>n+v.slow,0)};
}
const studioPaths={
  close:'M5 5l10 10M15 5 5 15',
  pause:'M6 4v12M14 4v12',
  rewind:'M3 5v10M16 5l-8 5 8 5z',
  tick:'M3 10l4.5 4.5L17 5',
  tv:'M6 2l3 3m5-3-3 3M4 5h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM7 9v2.5M13 9v2.5',
  note:'M4 3h9l3 3v11H4zM12 3v4h4M7.5 10h5M7.5 13h3',
  lens:'M14 8.5a5.5 5.5 0 1 1-11 0 5.5 5.5 0 0 1 11 0zM12.5 12.5l4.5 4.5',
  arrow:'M8 5l5 5-5 5',
  alert:'M17.5 10a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0zM10 6.5v4M10 14v.1',
  erase:'M3 5h14M8 5V3h4v2M5 5l1 12h8l1-12M8.5 8v6m3-6v6',
  playback:'M3 4h14v12H3zM8.5 7l4.5 3-4.5 3z',
  wall:'M3 3h5v5H3zM12 3h5v5h-5zM3 12h5v5H3zM12 12h5v5h-5z',
  monitor:'M2 3h16v11H2zM10 14v3M6 17h8',
  scan:'M7 3H3v4M13 3h4v4M3 13v4h4M17 13v4h-4M3 10h14',
  book:'M10 5Q6 2 2 4v12q4-2 8 1 4-3 8-1V4q-4-2-8 1v12',
  save:'M3 3h11l3 3v11H3zM7 3v5h6V3M6 17v-6h8v6',
  log:'M3 5l5 5-5 5M10 15h7',
  art:'M2 3h16v14H2zM2 14l5-5 3 3 3-2 5 5M12 7h1',
  stack:'M2 6l8-4 8 4-8 4zM2 10l8 4 8-4M2 14l8 4 8-4',
  focus:'M3 8V3h5M12 3h5v5M17 12v5h-5M8 17H3v-5',
  exitFocus:'M8 3v5H3M17 8h-5V3M12 17v-5h5M3 12h5v5',
  safe:'M3 7V3h4M13 3h4v4M17 13v4h-4M7 17H3v-4M6 6h8v8H6z',
  rail:'M5 2.5h10v15H5zM12 7h.1M12 10h.1M12 13h.1',
  drawer:'M2 3.5h16v13H2zM12 4v12',
  hub:'M6 3h8v5a4 4 0 1 1-8 0zM6 5H3a5 5 0 0 0 4 5M14 5h3a5 5 0 0 1-4 5M10 12v4M6 17h8',
  replay:'M3 9a7 7 0 1 1 1 5M3 4v5h5',
  sound:'M2 8h3l4-4v12l-4-4H2zM13 7q3 3 0 6M15 4q6 6 0 12',
  quiet:'M2 8h3l4-4v12l-4-4H2zM13 7l5 6M13 13l5-6',
  compare:'M3 3v14h14M6 13V9M10 13V4M14 13V7',
  demo:'M3 5h14v10H3zM10 2v3M6.5 9v2M13.5 9v2',
  music:'M11.5 3.5v9.2a2.8 2.8 0 1 1-2-2.68V5.2l7-1.7v3l-5 1.2',
};
const studioIcon=name=>svg('svg',{viewBox:'0 0 20 20',class:'icon','aria-hidden':'true'},svg('path',{d:studioPaths[name]||ICONS[name]}));
function platformMark(id){
  return brandLogo(id,18);
}
function toolIcon(name,title,action,on) {
  return el('button',{class:'studio-icon','data-tool':name,title,'aria-label':title,'aria-pressed':on==null?null:String(on),onclick:e=>attempt(e.currentTarget,action)},studioIcon(name));
}
function writeText(node,value) {
  const text=String(value??'—');
  if(node && node.textContent!==text)node.textContent=text;
}

function notifyTrialSelection() {
  if (!state?.game?.key || trialPrefs.compare || view.tab !== 'play') return;
  channel.postMessage({type:'trialSelection',session,gameKey:state.game.key,variant:view.variant,wall:view.device==='all'});
}

const lastPaneByPlatform=new Map();
function selectTrialPlatform(id) {
  if(!trialPrefs.compare)lastPaneByPlatform.set(view.variant,trialPrefs.pane);
  trialPrefs.pane=lastPaneByPlatform.get(id) || (id==='bilibili'?'动态':id==='xiaohongshu'?'笔记':id==='douyin'?'小站':id==='itch'?'嵌入':'运行');
  view.variant=id;
  trialPrefs.compare=false;
}

function syncPlatformPicker(selection,onPick) {
  const host=$('platforms');
  if(!host)return;
  const pick = onPick || (id => {
    if(id==='compare'){
      if(!trialPrefs.compare)lastPaneByPlatform.set(view.variant,trialPrefs.pane);
      trialPrefs.compare=true;
      if(view.device==='all')view.device=trialPrefs.last||'phone';
      go('play');
      return;
    }
    if(view.tab==='publish' && id!=='original'){go('publish',{platform:id});return;}
    if(view.tab==='check'){go('check',{checkVariant:id});return;}
    if(view.tab==='versions'){go('versions',{versionPlatform:id});return;}
    if(view.tab==='data' && id!=='original'){go('data',{source:id,demo:false});return;}
    selectTrialPlatform(id);
    go('play');
  });
  host._onPick = pick;
  if(host.dataset.selected===selection && host.childElementCount)return;
  const choices = [
    ['taptap','Play Studio','TapTap Play · App 预览与 SDK'],
    ['bilibili','B 站','互动容器 · 沉浸与普通模式'],
    ['xiaohongshu','小红书','小工具 · 笔记预览与窗口适配'],
    ['douyin','抖音小站','互动内容 · Feed 与详情双场景'],
    ['itch','itch.io','HTML5 网页游戏 · butler 上传'],
    ['original','原版游戏','仅运行项目原件'],
    ['compare','五端对比','同屏查看五个平台']
  ];
  const mark=platformMark;
  const menu=el('div',{id:'platform-list',popover:'auto','aria-label':'选择试玩平台'},...choices.map(([id,label,note])=>
    el('button',{'data-target':id,'aria-pressed':String(id===selection),onclick:()=>{
      menu.hidePopover();host._onPick?.(id);$('platform-trigger')?.focus({preventScroll:true});
    }},mark(id),el('span',{},el('b',{},label),miniText(note)),id===selection?studioIcon('tick'):'')));
  const selected=choices.find(x=>x[0]===selection)||choices[0];
  const trigger=el('button',{id:'platform-trigger',popovertarget:menu.id,title:'切换平台','aria-label':'切换平台，当前为'+selected[1]},
    mark(selected[0]),el('strong',{},selected[1]),el('i',{class:'caret'}));
  menu.addEventListener('keydown',e=>{
    if(!['ArrowUp','ArrowDown','Home','End'].includes(e.key))return;
    e.preventDefault();
    const list=[...menu.children],pos=list.indexOf(document.activeElement);
    list[e.key==='Home'?0:e.key==='End'?list.length-1:(pos+(e.key==='ArrowUp'?-1:1)+list.length)%list.length].focus();
  });
  menu.addEventListener('toggle',()=>{if(menu.matches(':popover-open'))menu.querySelector('[aria-pressed=true]')?.focus({preventScroll:true});});
  host.dataset.selected = selection;
  host.replaceChildren(trigger,menu);
}

function playPage() {
  const variant = state.variants.find(v=>v.id===view.variant) || state.variants[0];
  const prefs = trialPrefs, wall = view.device === 'all';
  const update = patch => { Object.assign(prefs,patch); render(); };
  const device = id => { if(id==='all')prefs.compare=false;view.device = id; render(); notifyTrialSelection(); };
  const platform = id => {
    if(id==='compare'){
      if(!prefs.compare)lastPaneByPlatform.set(view.variant,prefs.pane);
      prefs.compare=true;
      if(view.device==='all')view.device=prefs.last||'phone';
      render();
      return;
    }
    if (!prefs.compare && id === variant.id) return;
    selectTrialPlatform(id);
    render();
    notifyTrialSelection();
  };
  const studio=variant.id==='taptap';
  const toggle=k=>{
    prefs[k]=!prefs[k];
    $('trial')?.toggleAttribute('data-compact',!prefs.drawer);
    $('trial')?.applyPrefs(k);
    render();
  };
  const selection = prefs.compare ? 'compare' : variant.id;
  syncPlatformPicker(selection, platform);
  $('work').dataset.platform = selection;
  syncTopPublish(selection);
  const modeItems=[['open','开放发布'],['sdk','第一方 SDK']];
  const mode=prefs.sdk?'sdk':'open';
  const switchMode=v=>{
    if(v===mode)return;
    if(['成就','榜单'].includes(prefs.pane))prefs.pane='运行';
    update({sdk:v==='sdk'});
  };
  const controls = () => {
    deviceSizer?.disconnect();
    const langBtn = studio && !prefs.compare ? trialBtn(prefs.lang === 'en' ? 'EN' : '中', () => update({ lang: prefs.lang === 'en' ? 'zh-CN' : 'en' }), '切换游戏语言') : '';
    if (langBtn) langBtn.dataset.tool = 'lang';
    return [
      row(el('div',{class:'layout-toggle'},toolIcon('phone','单屏',()=>{prefs.compare=false;device(wall?prefs.last||'phone':view.device);},!wall&&!prefs.compare),
        toolIcon('wall','五屏对比',()=>device('all'),wall)),
        wall ? pickOne('对比设备',[['review','评审五屏'],['wide','手机、平板与电脑'],['single','返回单屏']],prefs.wall,v=>{if(v==='single')device(prefs.last||'phone');else update({wall:v});})
          : devicePicker(prefs,device)),
      row(langBtn,
        ...[['safe','安全区'],['rail','平台按钮'],['drawer','调试台']].filter(([k])=>(variant.id!=='itch'||prefs.compare||k==='drawer')&&(variant.id!=='original'||prefs.compare||k!=='rail')&&(!prefs.compare||k!=='drawer')).map(([k,title])=>
          toolIcon(k,title,()=>toggle(k),prefs[k])))
    ];
  };
  const key = [state.game.key,variant.id,prefs.compare?state.variants.map(v=>[v.url,v.changed]):[variant.url,variant.changed],view.device,prefs.wall,prefs.lang,prefs.sdk,prefs.compare];
  return [
    ['tools',[...key,prefs.safe,prefs.rail,prefs.drawer],controls],
    ['trial',key,()=>prefs.compare?comparePlatforms(platform,device):buildTrial(variant,wall,device,false,{platform,modeItems,mode,switchMode})],
    ...(shareCode && state.share && shareDismissed !== shareCode.url && shareContext === (prefs.compare ? 'compare' : variant.id) ? [['share',[shareCode.url,shareContext],()=>el('div',{class:'share'},qrCode(shareCode.code),
      el('div',{},el('h2',{},'用手机扫码玩 · '+(state.variants.find(v=>v.id===state.share.variant)?.name || '')),
      el('p',{class:'soft'},'同一 Wi-Fi 下打开游戏文件，30 分钟有效。桌面调试环境和存档不会传到手机。'),
      row(trialBtn('收起',()=>{shareDismissed=shareCode.url;render();}),trialBtn('现在关闭',async()=>{await call('stopShare');shareCode=null;shareDismissed='';shareContext='';await load();}))))]]:[]),
  ];
}

function viewportNote(kind,r){
  const g=r.geo, red=kind===true||kind==='xiaohongshu', dy=kind==='douyin';
  if(dy){
    if(r.profile)return '参数回放 · '+(g.scene==='detail'?'详情页':'Feed 推荐流');
    return g.scene==='detail'?'详情页 · 右侧预留 ≥ 44pt 防止左滑进主页':'Feed 推荐流 · 避让顶部栏、右侧赞藏评转与底部文案区';
  }
  if(red){
    const gesture='左滑热区 '+g.gestureArea.width+' px';
    if(r.profile)return '参数回放 · '+gesture;
    if(r.layout==='half')return '模拟半屏 · 窗口高度 '+r.ratio+'%';
    const capsule=g.menuButtons.capsule;
    if(capsule?.width>0)return '胶囊估算 '+capsule.width+' × '+capsule.height+' px · '+gesture;
    return (r.layout==='creator'?'创作预览':'独立按钮估算')+' · '+gesture;
  }
  if(r.profile)return '参数回放 · 使用导入的视口与安全区';
  if(g.deviceType==='desktop')return 'Web 预览 · 无 App 容器';
  if(g.immersive)return '沉浸模式 · 估算的顶部安全区包含工具栏';
  if(g.deviceType!=='phone')return '平板预览 · 上下边距为估算值';
  return (r.layout==='video'?'视频半屏':'普通模式')+' · 底部互动栏估算 '+trialViewport.toyBarHeight+' px';
}
function layoutOptions(id,device){
  if(id==='douyin')return [['feed','Feed 流'],['detail','详情页']];
  return id==='bilibili'?[['normal','普通'],['immersive','沉浸'],...(trialViewport.type(device)==='phone'?[['video','边看边玩']]:[])]:
    [['capsule','胶囊'],['legacy','独立按钮'],['creator','创作预览'],['half','半屏']];
}
function comparePlatforms(platform,device) {
  disposeTrial();
  const shell=el('div',{id:'trial',class:'compare-shell'});
  const grid=el('div',{class:'platform-grid'});
  const peers=['taptap','bilibili','xiaohongshu','douyin','itch'].map(id=>{
    const v=state.variants.find(x=>x.id===id);
    const peer=buildTrial(v,false,device,true);
    const launch=button('单独试玩',()=>platform(id));
    const options=layoutOptions(id,view.device);
    const layout=id==='itch'?miniText('HTML5'):id==='taptap'?miniText('App 预览'):id==='bilibili'&&view.device==='desktop'?miniText('Web'):
      pickOne(platformOf(id).name+'布局',options,peer.layout(),next=>peer.layout(next));
    peer.onLayout=next=>{if(layout.tagName==='SELECT')layout.value=next;};
    const title=row(glyph(id),el('strong',{},platformOf(id).name),layout,el('span',{class:'grow'}),launch);
    const item=el('section',{'data-side':id},title,peer);
    grid.append(item);
    return peer;
  });
  shell.append(grid);
  shell.previewPicture=()=>peers[0].previewPicture();
  const release=attachRelease(shell,null,'original',state.game.key);
  const sync=shell.syncRelease;
  shell.syncRelease=()=>{sync();for(const peer of peers)peer.syncRelease();};
  shell.applyPrefs=k=>{for(const peer of peers)peer.applyPrefs(k);};
  disposeTrial=()=>{release();for(const peer of peers)peer.dispose();disposeTrial=()=>{};};
  return shell;
}

function buildTrial(variant,wall,device,peer=false,host=null) {
  if(!peer)disposeTrial();
  const p = peer?{...trialPrefs,sdk:false,drawer:false,pane:'运行'}:trialPrefs, id = variant.id, tap = id==='taptap', red = id==='xiaohongshu', bili = id==='bilibili', dy = id==='douyin';
  const game = state.game, sdk = tap && p.sdk;
  const nativeChannel=bili||red||dy, isItch=id==='itch';
  const primaryPane=bili?'动态':red?'笔记':dy?'小站':isItch?'嵌入':'运行';
  const windowPane=bili?'容器':dy?'场景':'窗口';
  const storagePane=bili?'云端':red?'存储':dy?'云档':'存档';
  const material=nativeChannel&&!peer?channelMaterials(id,game,()=>active,()=>{if(root.isConnected && p.pane===primaryPane){showPane();fit(active);}}):null;
  if(comparison?.key!==game.key)comparison=null;
  const ids = !wall ? [view.device] : p.wall==='review' ? ['small','phone','large','fold','wide'] : ['small','phone','land','tablet','desktop'];
  const root = el('div',{id:peer?'compare-'+id:'trial',class:'trial play-studio '+(wall?'multi ':'')+(peer?'peer':''),'data-kind':id,'data-compact':!p.drawer});
  if(!peer && p.drawerWidth)root.style.setProperty('--drawer-w',p.drawerWidth+'px');
  const stage = el('div',{class:'trial-stage stage'}), dock = row(), panel = el('aside',{class:'trial-panel'});
  const tabs = el('div',{class:'trial-row trial-tabs'}), content = el('div',{class:'trial-content'});
  const tabIndicator = el('i',{class:'tab-indicator','aria-hidden':'true'});
  const heading = el('strong'), badge = miniText('加载中'), surface = el('div',{class:'trial-work'},stage,dock);
  const resizer = !peer ? el('div',{class:'trial-resizer',role:'separator','aria-orientation':'vertical','aria-label':'调整右侧调试台宽度',title:'拖动调整调试台宽度'}) : null;
  if(resizer){
    let dragging=false;
    const stopDrag=()=>{
      if(!dragging)return;
      dragging=false;
      resizer.classList.remove('dragging');
      document.body.style.cursor='';
      for(const r of records)r.frame.style.pointerEvents='';
    };
    resizer.addEventListener('pointerdown',e=>{
      if(e.button!==0)return;
      dragging=true;
      resizer.classList.add('dragging');
      resizer.setPointerCapture(e.pointerId);
      document.body.style.cursor='col-resize';
      for(const r of records)r.frame.style.pointerEvents='none';
    });
    resizer.addEventListener('pointermove',e=>{
      if(!dragging)return;
      const w=Math.round(Math.max(290,Math.min(520,root.getBoundingClientRect().right-e.clientX)));
      p.drawerWidth=w;
      root.style.setProperty('--drawer-w',w+'px');
      syncTabIndicator();
    });
    resizer.addEventListener('pointerup',stopDrag);
    resizer.addEventListener('pointercancel',stopDrag);
    root.append(surface,resizer,panel);
  } else {
    root.append(surface,panel);
  }
  const paneTitle=el('h2');
  const status=el('div',{class:'stage-status'});
  const modeLabel=el('b');
  const modeNote=el('span',{class:'stage-note'});
  const context=el('div',{class:'stage-context'+(sdk?' is-sdk':'')},el('i'),modeLabel,modeNote,el('span',{class:'grow'}),el('small'));
  const stageDim=el('span',{class:'stage-dim'});
  if(!peer){
    const modeCtrl=tap&&host?el('div',{class:'mode-choice'},
      segmented(host.modeItems,host.mode,host.switchMode,'选择运行模式'),
      pickOne('试玩模式',host.modeItems,host.mode,host.switchMode)):
      nativeChannel?el('div',{id:'layout-choice',class:'mode-choice'}):'';
    const stageHead=el('div',{class:'stage-head'},
      context,
      el('div',{class:'stage-head-right'},modeCtrl,stageDim));
    surface.prepend(stageHead);
  }
  const health=el('button',{class:'stage-health',title:'查看运行日志',onclick:()=>{
    if(isItch&&!peer&&(itch.issues(active).protocol||itch.issues(active).errors.length)){openPane('自检');return;}
    p.logFilter=active.errors||active.tick?.errors?'异常':'全部';
    if(!peer){openPane('日志');return;}
    p.pane='日志';
    const popup=el('section',{class:'peer-log',popover:'auto'},
      groupTitle(platformOf(id).name+' · 运行日志',trialBtn('关闭',()=>popup.hidePopover())),logTools().at(-1));
    popup.ontoggle=()=>{if(!popup.matches(':popover-open')){popup.remove();p.pane='运行';}};
    surface.append(popup);
    const rect=health.getBoundingClientRect();
    popup.style.right=Math.max(10,Math.min(innerWidth-rect.right,innerWidth-380))+'px';
    popup.style.bottom=Math.min(innerHeight/2,innerHeight-rect.top+6)+'px';
    popup.showPopover();
  }});
  function syncTabIndicator(){
    const btn=tabs.querySelector('button[aria-pressed=true]');
    if(!btn||!btn.offsetWidth)return;
    tabIndicator.style.width=btn.offsetWidth+'px';
    tabIndicator.style.transform='translateX('+btn.offsetLeft+'px)';
  }
  const tabObserver=new ResizeObserver(syncTabIndicator);
  if(!peer)tabObserver.observe(tabs);
  tabs.setAttribute('role','group');
  tabs.setAttribute('aria-label','调试工具');
  tabs.onkeydown=e=>{
    const buttons=[...tabs.querySelectorAll('button')],i=buttons.indexOf(e.target);
    if(i<0||!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
    e.preventDefault();
    const target=e.key==='Home'?0:e.key==='End'?buttons.length-1:(i+(e.key==='ArrowRight'?1:-1)+buttons.length)%buttons.length;
    buttons[target].click();
    buttons[target]?.focus({preventScroll:true});
  };
  const launch=el('div',{class:'next-action'});
  panel.append(tabs,el('div',{class:'inspector'},row(paneTitle,el('span',{class:'grow'}),badge),content,launch));
  surface.append(status);
  const sendTo = (r,cmd,values={}) => r.frame.contentWindow?.postMessage({...(tap?{__tpCtrl:1}:{__trial:1}),cmd,...values},new URL(r.frame.src).origin);
  let active, refreshing = false, timer=0, lastDraw=0, logsDirty=false;
  function schedule() {
    if (timer || document.hidden || !root.isConnected) return;
    timer=setTimeout(()=>{
      timer=0;
      if (!root.isConnected || document.hidden) return;
      lastDraw=performance.now();
      if(logsDirty && p.pane==='日志')renderLogs();
      logsDirty=false;
      refresh();
    },Math.max(0,125-(performance.now()-lastDraw)));
  }
  const sendCmd = (...args) => sendTo(active,...args);
  const logs = (r,text) => {
    r.logs.unshift(new Date().toTimeString().slice(0,8)+'  '+String(text).slice(0,1024).replace(/https?:\/\/127\.0\.0\.1:\d+\/[^/]+\//gi,'./').replace(/((?:access[_-]?token|token|password|authorization|session|secret|cookie|api[_-]?key)["']?\s*[:=]\s*["']?)(?:Bearer\s+)?[^\s"'&,}]+/gi,'$1***').slice(0,440));
    r.logs.length = Math.min(120,r.logs.length);
    if (active===r && p.pane==='日志') logsDirty=true;
  };
  const observer = new ResizeObserver(()=>records.forEach(r=>{
    const h=r.screenHeight;
    fit(r);
    if((bili||dy||red&&r.layout==='half')&&r.screenHeight!==h)env(r);
  }));
  const itch=isItch?itchTrial({
    game,root,peer,wall,current:()=>active,openPane,reset:resetMetrics,record:logs,select:focus,
    redraw:panelToo=>{
      records.forEach(fit);
      if(panelToo===true || panelToo==='art'&&['页面','嵌入'].includes(p.pane))showPane();
      else refresh();
    }
  }):null;
  const records = ids.map((name,i)=>{
    const d = trialDevices.find(d=>d.id===name);
    const f = crypto.randomUUID(), url = new URL(variant.url+(tap?'':'index.html'));
    if (tap) url.pathname = url.pathname.replace('/g/','/play/');
    const initialLayout=trialViewport.resolveLayout(id,d.id,d.w,d.h,p.layouts[id]);
    const params = {frame:f,lang:tap?p.lang:null,preset:d.preset,device:d.id,width:d.w,height:d.h,layout:initialLayout||'none'};
    for (const [k,v] of Object.entries({ ...params,quiet:i>0,wall,touch:d.id!=='desktop',safe:p.safe,noRail:!p.rail,sdk })) {
      if (v) url.searchParams.set(k,v===true?'1':v);
    }
    const frame = el('iframe',{title:variant.name+' · '+d.name,src:isItch?null:url.href,'data-frame':f,allow:'autoplay; fullscreen',sandbox:'allow-scripts allow-same-origin allow-pointer-lock allow-forms'});
    const bar = el('div',{class:'trial-bar'}), overlay = el('div',{class:'trial-overlay'});
    const glass = el('div',{class:'glass'},frame,bar,overlay);
    const size = miniText(''), fps = el('b',{},'加载中');
    const viewport = el('div',{class:'trial-viewport'},glass);
    const select = el('button',{class:'trial-label',title:'查看此屏幕的调试数据',onclick:()=>focus(r)},el('strong',{},d.name),size,el('span',{class:'grow'}),fps);
    const card = el('div',{class:'trial-card'},row(select,wall?trialBtn('↗',()=>{p.last=d.id;device(d.id);},'单独查看'+d.name):''),viewport);
    const r = { d,frame,glass,bar,overlay,card,size,fps,select,viewport,logs:[],trail:[],samples:[],layout:initialLayout,ratio:p.halfRatio,denied:false,offline:false,errors:0 };
    if (!active) active=r;
    itch?.setup(r,url.href);
    r.previewPicture=()=>{
      if(isItch&&!r.started)return Promise.resolve(null);
      if(r.still)return r.still;
      if(!r.tick&&r.ready==null){
        if(!r.firstPicture){
          r.firstPicture=new Promise(resolve=>{
            const timer=setTimeout(()=>r.takePicture(),2200);
            r.takePicture=(cancel=false)=>{
              clearTimeout(timer);
              r.firstPicture=null;
              r.takePicture=null;
              resolve(!cancel&&frame.isConnected?takePicture():null);
            };
          });
        }
        return r.firstPicture;
      }
      return takePicture();
    };
    function takePicture(){
      if(r.still)return r.still;
      const pending=capture(frame).then(image=>{if(!image&&r.still===pending)r.still=null;return image;});
      return r.still=pending;
    }
    frame.receiveTrial = (kind,data,studio)=>receive(r,kind,data,studio);
    stage.append(card);
    observer.observe(viewport);
    return r;
  });
  root.previewPicture=()=>active.previewPicture();
  function fit(r) {
    const {d,viewport,glass,frame,overlay,bar,profile} = r;
    const rawW=d.w || Math.max(1,viewport.clientWidth-14), rawH=d.h || Math.max(1,viewport.clientHeight-14);
    const [w,h]=profile?(red?[profile.windowWidth,profile.screenHeight]:dy?[profile.windowWidth,profile.windowHeight]:[profile.viewport.width,profile.viewport.height])
      :r.rotated?[rawH,rawW]:[rawW,rawH];
    r.screenHeight=h;
    r.landscape=w>h;
    const strip=tap && p.rail && r.full!==false ? d.strip : 0;
    const half=red && r.layout==='half', nativePhone=trialViewport.type(d.id)==='phone';
    const toy=bili&&!profile?trialViewport.toyFrame(d.id,w,h,r.layout):null;
    const sys=trialViewport.insets(d.id,w,h);
    const offset=profile&&red?profile.screenTop:half?h-trialViewport.windowHeight(id,d.id,w,h,r.layout,r.ratio):toy?.top||0;
    const height=profile&&red?profile.windowHeight:toy?.height??Math.max(1,h-offset);
    const scale=Math.min(1,(viewport.clientWidth-14)/(w+strip),(viewport.clientHeight-14)/h);
    if (scale<=0) return;
    glass.style.cssText = 'width:'+(w+strip)+'px;height:'+h+'px;transform:translate(-50%,-50%) scale('+scale+')';
    frame.style.cssText = 'width:'+w+'px;height:'+height+'px;top:'+offset+'px';
    bar.hidden = !strip;
    overlay.style.top = offset+'px';
    overlay.style.height = height+'px';
    if(!wall)r.card.classList.toggle('no-label',viewport.clientWidth-(w+strip)*scale<248);
    r.size.textContent = w+'×'+height+' · '+Math.round(scale*100)+'%';
    if (tap) return;
    if (itch) return itch.fit(r,w,h,scale);
    overlay.replaceChildren();
    glass.dataset.layout=r.layout||'original';
    glass.dataset.shell=toy?.sheet?'video':toy?.mobile?'toy':half?'sheet':'';
    if(toy && d.id!=='desktop' && p.rail)toyChrome(r,toy,sys,offset);
    if(red && half && !profile && p.rail)noteSheet(r,offset,h,scale,sys);
    if(dy && !profile && d.id!=='desktop' && p.rail)douyinChrome(r,sys);
    if((red||bili||dy)&&p.rail&&!profile&&d.id!=='desktop'){
      if(sys.top>=20 && !r.landscape){
        overlay.append(el('div',{class:'system-strip'+(sys.top>34&&nativePhone?' cutout':''),style:'top:'+(-offset)+'px;height:'+sys.top+'px'},
          el('span',{},'9:41'),el('i'),el('span',{class:'reception'},el('i'),el('i'),el('i'),el('i'),el('b'))));
      }
      if(sys.bottom>0)overlay.append(el('div',{class:'home-line',style:'bottom:'+(9-(toy?.bar||0))+'px'}));
    }
    const g=r.geo;
    const edges=g?trialViewport.edges(dy?'douyin':red,g):{top:sys.top,bottom:sys.bottom,left:sys.side,right:sys.side};
    const shade=(left,top,width,height,kind='')=>{
      if(width>0 && height>0)overlay.append(el('div',{class:'shade '+kind,style:boxStyle({left,top,width,height})}));
    };
    if (p.safe) {
      shade(0,0,w,edges.top);
      shade(0,height-edges.bottom,w,edges.bottom);
      shade(0,edges.top,edges.left,height-edges.top-edges.bottom);
      shade(w-edges.right,edges.top,edges.right,height-edges.top-edges.bottom);
      const a=g?.gestureArea;
      if(a)shade(a.left,a.top,a.width,a.height,'gesture');
      if(dy&&Array.isArray(g?.avoidAreas))for(const box of g.avoidAreas)shade(box.left,box.top,box.width,box.height,'gesture');
    }
    if (!g || !(bili||red)) return;
    if(bili)return;
    const menus=trialViewport.buttons(red,g);
    if(r.layout==='creator'&&!profile)menus.more={top:50,left:w-40,width:32,height:32};
    for(const [key,a] of Object.entries(menus)) {
      if(!a?.width||!a.height||(!p.rail&&!p.safe))continue;
      const title={more:'更多',capsule:'更多与关闭',back:'返回',me:'作者',share:'分享'}[key];
      const item=el('div',{class:'trial-capsule menu-'+key+(p.safe?' outlined':'')+(p.rail?'':' guide-only'),style:boxStyle(a),title,'data-menu':key});
      if(p.rail) {
        const icons={more:['more'],capsule:['more','close'],back:['back'],me:['me'],share:['share']};
        item.append(...icons[key].map(menuIcon));
        item.addEventListener('pointerdown',()=>{if(active!==r)focus(r);logs(r,title+' · 平台占用区域');});
      }
      overlay.append(item);
    }
    function boxStyle(a){return 'left:'+a.left+'px;top:'+a.top+'px;width:'+a.width+'px;height:'+a.height+'px';}
  }
  function shellPicture(r,kind,cls) {
    const box=el('div',{class:cls},Array.from(game.title)[0]);
    const src=material?.art()?.[kind]||material?.art()?.cover;
    const paint=image=>{if(image)box.replaceChildren(el('img',{src:image,alt:''}));};
    if(src)paint(src);
    else if(r.still||r.ready!=null)r.previewPicture().then(paint).catch(()=>{});
    return box;
  }
  function toyChrome(r,toy,sys,offset){
    const {overlay}=r;
    const tool=(label,icon,action)=>el('div',{class:'toy-tool',title:label,onclick:()=>{
      if(active!==r)focus(r);
      if(action)action();
      else {logs(r,label+' · 本机模拟');toast(label+' · 仅预览布局');}
    }},menuIcon(icon));
    if(toy.sheet){
      const video=el('div',{class:'toy-movie',style:'height:'+toy.video+'px;top:'+(sys.top-offset)+'px',title:'播放 / 暂停模拟视频',
        onclick:()=>sendTo(r,'video',{value:{playing:!r.video?.playing}})},menuIcon('movie'),el('i'));
      const expand=()=>root.layout('immersive');
      overlay.append(video,el('div',{class:'toy-sheet-nav'},el('b',{},'bilibili TOY'),el('span',{class:'grow'}),
        tool('分享','share'),tool('切换静音','mute',()=>sendCmd('video',{value:{muted:!r.video?.muted}})),
        tool('切到全屏','expand',expand),el('i'),tool('关闭半屏预览','close',()=>root.layout('normal'))));
      updateMovie(r);
    }else{
      const side=sys.side+12;
      const y=toy.toolsTop;
      const top=el('div',{class:'toy-tools',style:'top:'+y+'px;left:'+side+'px;right:'+side+'px'},
        el('div',{class:'toy-follow',title:'关注作者 · 位置示意'},el('i'),menuIcon('follow'),'关注'),
        el('div',{class:'toy-actions','data-menu':'toy'},tool('Toy 入口','pad'),tool('分享','share'),tool('模拟关闭通知','close',()=>sendCmd('close'))));
      overlay.append(top);
    }
    if(!toy.mobile||!toy.bar)return;
    const item=(title,icon)=>el('div',{class:'toy-counter',title},menuIcon(icon),el('span',{},title));
    overlay.append(el('div',{class:'toy-engagement',style:'height:'+toy.bar+'px'},
      el('div',{class:'toy-summary'},shellPicture(r,'icon','toy-thumbnail'),
        el('div',{},el('strong',{},game.title),el('small',{},'本机预览'))),
      item('评论','comment'),item('收藏','starOutline'),item('点赞','thumb')));
  }
  function updateMovie(r){
    const movie=r.overlay.querySelector('.toy-movie');
    if(!movie||!r.video)return;
    const v=r.video, frac=Math.min(1,(v.position+(Date.now()-v.timestamp)*v.rate)/v.duration);
    const playing=v.playing&&frac<1;
    if(movie.dataset.playing!==String(playing)){
      movie.dataset.playing=String(playing);
      movie.firstElementChild.replaceWith(menuIcon(playing?'pauseVideo':'movie'));
    }
    movie.lastElementChild.style.transform='scaleX('+frac+')';
  }
  function noteSheet(r,offset,h,scale,sys){
    const backdrop=el('div',{class:'note-scrim',style:'height:'+offset+'px;padding-top:'+sys.top+'px'},
      el('div',{class:'note-nav'},menuIcon('back'),el('i'),el('span',{},'小红书用户'),el('b',{},'关注'),menuIcon('share')),
      shellPicture(r,'cover','note-hero'));
    const grip=el('div',{class:'sheet-grip',title:'拖动调整高度，上拖展开'},el('i'));
    grip.addEventListener('pointerdown',e=>{
      if(e.button!==0||!e.isPrimary||r.stopDrag)return;
      e.preventDefault();
      r.overlay.setPointerCapture(e.pointerId);
      if(active!==r)focus(r);
      const start=e.clientY,ratio=r.ratio;
      const move=ev=>{
        if(ev.pointerId!==e.pointerId)return;
        const value=Math.max(50,Math.min(100,ratio+(start-ev.clientY)*100/(h*scale)));
        r.ratio=Math.round(value);
        fit(r);env(r);
      };
      const end=ev=>{
        if(ev.pointerId!==undefined&&ev.pointerId!==e.pointerId)return;
        if(r.overlay.hasPointerCapture(e.pointerId))r.overlay.releasePointerCapture(e.pointerId);
        window.removeEventListener('pointermove',move);
        window.removeEventListener('pointerup',end);
        window.removeEventListener('pointercancel',end);
        r.stopDrag=null;
        const expand=ev.type==='pointerup'&&r.ratio>ratio+(100-ratio)*.55;
        if(expand||ev.type==='pointercancel')r.ratio=ratio;
        else trialPrefs.halfRatio=r.ratio=Math.min(95,r.ratio);
        if(expand)root.layout('creator');
        else {fit(r);env(r);showPane();}
      };
      r.stopDrag=()=>end({type:'pointercancel'});
      window.addEventListener('pointermove',move);
      window.addEventListener('pointerup',end);
      window.addEventListener('pointercancel',end);
    });
    r.overlay.append(backdrop,grip);
  }
  function douyinChrome(r,sys){
    const {overlay}=r;
    if(r.layout==='detail'){
      const top=Math.max(12,sys.top+8);
      overlay.append(el('div',{class:'dy-detail-top',style:'top:'+top+'px'},
        el('button',{class:'dy-detail-btn',type:'button',title:'返回 Feed 推荐流',onclick:()=>{if(active!==r)focus(r);root.layout('feed');}},menuIcon('back')),
        el('div',{class:'trial-row'},
          el('button',{class:'dy-detail-btn',type:'button',title:'分享（本机示意）',onclick:()=>toast('分享 · 仅预览布局')},menuIcon('share')),
          el('button',{class:'dy-detail-btn',type:'button',title:'更多（本机示意）',onclick:()=>toast('更多 · 仅预览布局')},menuIcon('more')))));
      return;
    }
    const railItem=(label,iconName)=>el('div',{class:'dy-feed-btn',title:label+' · 位置示意'},menuIcon(iconName),el('span',{},label));
    overlay.append(
      el('div',{class:'dy-feed-rail'},railItem('赞','thumb'),railItem('评','comment'),railItem('藏','starOutline'),railItem('转','share')),
      el('div',{class:'dy-feed-bottom'},
        el('strong',{},'@抖音小站'),
        el('small',{},game.title+' · Feed 推荐流预览'),
        r.hideEnterBtn?'':el('button',{class:'dy-enter-pill',type:'button',onclick:()=>{if(active!==r)focus(r);root.layout('detail');}},'进入详情')));
  }
  function menuIcon(name) {
    const paths={
      comment:'M2 5Q2 3 4 3H16Q18 3 18 5V13Q18 15 16 15H11L7 18V15H4Q2 15 2 13ZM6 8H14M6 11H11',
      thumb:'M6 17H3V8H6M6 17V8L10 2Q13 2 12 7H16Q19 7 18 10L16 16Q16 17 14 17Z',
      starOutline:'M10 2L12.7 7.1L18.5 8L14.3 12L15.3 18L10 15.2L4.7 18L5.7 12L1.5 8L7.3 7Z',
      pad:'M2 6H18V16H2ZM5 11H9M7 9V13M13 12H13.4M15 10H15.4M10 3V6',
      expand:'M5 7L10 2L15 7M5 13L10 18L15 13',movie:'M5 3L17 10L5 17Z',pauseVideo:'M7 4V16M13 4V16',
      more:'M4 10h.3M10 10h.3M16 10h.3',close:'M5 5l10 10M15 5 5 15',back:'M12.5 3.5 6 10l6.5 6.5',
      me:'M10 10a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7M3.5 17a6.5 5 0 0 1 13 0',
      share:'M3 16Q3 7 11 7V3l6 6-6 6v-4Q5 11 3 16Z',bookmark:'M5 3h10v14l-5-4-5 4Z',
      discover:'M3 3h5v5H3zM12 3h5v5h-5zM3 12h5v5H3zM12 12h5v5h-5z',mute:'M2 8h3l4-4v12l-4-4H2zM13 7l5 6M13 13l5-6',sound:'M2 8h3l4-4v12l-4-4H2zM13 7q3 3 0 6M15 4q6 6 0 12',
      next:'M4 7l6 6 6-6',follow:'M4 10h12M10 4v12'};
    return svg('svg',{viewBox:'0 0 20 20','aria-hidden':'true',fill:'none',stroke:'currentColor','stroke-linecap':'round','stroke-linejoin':'round','stroke-width':name==='more'?2.8:1.65},svg('path',{d:paths[name]||ICONS[name]}));
  }
  function playStrip(r,s) {
    const short=r.d.h<700, open=s.overlay>0;
    const main=[open?'back':s.playing&&'exit',!(short&&s.playing)&&'discover',!short&&'history','mute','me'];
    const social=s.rail&&!open?[!(short&&s.playing)&&'creator',!short&&s.canFollow&&!s.followed&&'follow','like','comments','bookmark','share',s.playing&&'next']:[];
    const labels={back:'返回',exit:'退出',discover:'发现',history:'最近玩过',mute:s.muted?'开声':'静音',me:'我的',creator:'作者',follow:'关注',like:'喜欢',comments:'评论',bookmark:'收藏',share:'分享',next:'下一个'};
    const glyphs={exit:'close',history:'clock',mute:s.muted?'mute':'sound',like:'heart',comments:'chat'};
    const group=names=>el('div',{},...names.filter(Boolean).map(name=>{
      const on=name==='like'?s.liked:name==='bookmark'?s.bookmarked:null;
      return el('button',{title:labels[name],'aria-label':labels[name],'data-act':name,'aria-pressed':on==null?null:String(on),onclick:()=>{
        if(active!==r)focus(r);
        sendTo(r,'act',{name});
      }},name==='creator'?el('b',{},s.creator?.short||'·'):menuIcon(glyphs[name]||name));
    }));
    const signature=JSON.stringify([main,social,s.muted,s.liked,s.bookmarked,s.creator?.short]);
    if(signature===r.stripKey)return;
    r.stripKey=signature;
    r.bar.replaceChildren(el('time',{},'9:41'),group(main),...(social.length?[group(social)]:[]));
  }
  function focus(r) {
    active = r;
    for (const item of records) item.select.setAttribute('aria-pressed',String(item===r));
    heading.textContent = r.profile?'参数回放':r.d.name;
    showPane();
    refresh();
  }
  function resetMetrics(r){
    Object.assign(r,{stats:null,ready:null,loaded:false,tick:null,trail:[],samples:[],level:null,haptic:null,still:null,errors:0,playProtocol:false});
    r.fps.textContent='等待采样';r.fps.className='';
    if(r===active&&plot){plot.querySelector('circle')?.setAttribute('r',0);plot.querySelector('polyline')?.setAttribute('points','');plot.querySelector('polygon')?.setAttribute('points','');}
  }
  function receive(r,kind,data,studio) {
    if (!data && data!==0 && data!==false || typeof data!=='object' && typeof data!=='string' && typeof data!=='boolean') return;
    if(itch){
      if(!r.started)return;
      if(kind==='exitEmbed'){itch.exit(r);return;}
      if(kind==='loaded'){r.loaded=true;if(active===r&&!peer)r.frame.focus({preventScroll:true});}
    }
    if(kind==='starting' && !tap){
      resetMetrics(r);r.logs=[];r.events=[];r.lastGeometry=null;r.hideEnterBtn=false;
      if(active===r)logsDirty=true;
    }
    if (kind==='refresh') {
      if (refreshing) return;
      refreshing=true;
      records.forEach(other=>{if((tap || other!==r) && (!itch || other.started)){resetMetrics(other);other.frame.src=other.frame.src;}});
      setTimeout(()=>{refreshing=false;},500);
      return;
    }
    if (kind==='loaded' && (red || bili || dy)) {
      env(r);
      if (r.background) sendTo(r,'background',{on:true});
    }
    if (kind==='focus' && r!==active) focus(r);
    if(kind==='switchFrame'){
      resetMetrics(r);
      if(active===r)schedule();
      return;
    }
    if (kind==='tick') {
      if(tap&&(r.chrome?.running===false||r.chrome?.paused))return;
      const hadTick=Boolean(r.tick);
      r.tick=data;
      r.takePicture?.();
      if(!hadTick && r===active) material?.refreshPreview?.();
      r.trail.push(data.fps); if(r.trail.length>60)r.trail.shift();
      r.samples.push({fps:data.fps,gap:data.gap,slow:data.slow,p95:data.p95});
      if(r.samples.length>60)r.samples.shift();
      writeText(r.fps,Number.isFinite(data.fps)?data.fps+' FPS':'等待采样');
    } else if (kind==='shell') {
      r.full=data.full;
      sendTo(r,'setSafe',{on:p.safe});
      sendTo(r,'setRail',{on:p.rail});
      fit(r);
      logs(r,r.full?'Play App 界面':'离线简化界面');
    } else if (kind==='geometry' && (red||bili||dy) && data.safeArea && (red?data.menuButtons&&data.gestureArea:dy?data.windowWidth:data.viewport)) {
      const size=red||dy?[data.windowWidth,data.windowHeight]:[data.viewport.width,data.viewport.height];
      const area=trialViewport.edges(dy?'douyin':red,data);
      const geometry=[red?'窗口':dy?'场景':'容器',({normal:'普通',immersive:'沉浸',video:'视频半屏',capsule:'胶囊',legacy:'独立按钮',creator:'创作预览',half:'半屏',feed:'Feed 流',detail:'详情页'})[r.layout]||r.layout,size.join(' × '),'安全区 '+[area.top,area.right,area.bottom,area.left].join('/')].join(' · ');
      if(r.lastGeometry!==geometry){logs(r,geometry);r.lastGeometry=geometry;}
      r.geo=data;
      fit(r);
    }
    else if (kind==='btnVisibility' && dy) {
      r.hideEnterBtn=!data;
      fit(r);
    } else if (kind==='layout' && (bili||dy)) {
      r.layout=data.layout;
      if(dy)p.layouts.douyin=r.layout;
      root.onLayout?.(r.layout);
      if(bili){
        if(data.orientation==='auto')r.rotated=false;
        else if (['portrait','landscape'].includes(data.orientation)) r.rotated=(data.orientation==='landscape')!==(r.landscape!==!!r.rotated);
      }
      fit(r);env(r);
      if(r===active&&(p.pane===windowPane||p.pane==='视频'))showPane();
    } else if (kind==='chrome' && studio) {
      if(data.running===false||data.paused||r.chrome?.paused){
        r.tick=null;
        r.fps.textContent=data.paused?'暂停':'等待采样';
        r.fps.className='';
      }
      r.chrome=data;
      const s=data.shell;
      if (s && r.d.strip) playStrip(r,s);
    } else if (kind==='store') {
      r.save=studio?data.data:data;
      if (active===r && p.pane===storagePane) syncSave();
    } else if (kind==='mock_state') {
      r.mock=data;
      if(active===r && sdk && p.pendingHub){
        p.pendingHub=false;
        sendCmd('openHub',{tab:'achievements'});
      }
      if (active===r && ['成就','榜单'].includes(p.pane) && !content.querySelector('input:focus,select:focus')) showPane();
    } else if (kind==='state') r.stats=data;
    else if (kind==='ready') { r.ready=data.ms;if(r.takePicture)requestAnimationFrame(()=>r.takePicture?.());if(bili||red||dy)fit(r);logs(r,'Ready · '+data.ms+' ms'); }
    else if (kind==='video'&&bili) {
      if(r.video)logs(r,'视频 · '+(data.playing?'播放':'暂停')+' · '+Math.floor(data.position/1000)+' s · '+data.rate+'×'+(data.muted?' · 静音':''));
      r.video=data;updateMovie(r);
    }
    else if (kind==='result') {
      r.results=data;
      if (active===r && p.pane===windowPane) showPane();
    } else if (kind==='playProtocol' && (nativeChannel||itch)) {
      if(!r.playProtocol){
        r.playProtocol=true;
        if(itch&&r===active&&['嵌入','自检'].includes(p.pane))showPane();
        logs(r,'异常 · 检测到 TapTap Play 协议消息（__g），当前平台不会下发 TapTap 启动信号，请让 Cindy 适配本平台');
      }
    } else if (kind==='failure') {logs(r,'失败 · '+String(data));toast(String(data));}
    else if (kind==='log') logs(r,typeof data==='string'?data.replace(/^blocked · script-src(?:-elem|-attr)? inline$/,m=>'平台限制了内联脚本，改用独立 JS 文件 · '+m):data);
    else if (['level','haptic','sdk','error'].includes(kind)) {
      if (kind==='error') r.errors++;
      if (kind==='haptic') { r.haptic=studio ? data.payload?.preset || data.payload?.kind || '触感' : data; r.card.animate([{opacity:.68},{opacity:1}],{duration:230}); }
      if (kind==='level') {
        r.level=data;
        r.events ||= [];
        const item=data.payload||data;
        r.events.unshift([item.level!=null?'第 '+item.level+' 关':'关卡',item.event,item.outcome].filter(Boolean).join(' · '));
        r.events.length=Math.min(r.events.length,80);
      }
      try {logs(r,kind+' · '+JSON.stringify(data).slice(0,360));} catch {logs(r,kind);}
    }
    if (active===r) schedule();
  }
  const stopItch=itch?button('结束试玩',()=>itch.exit(active)):null;
  const fields = {};
  const set = (k,v) => writeText(fields[k],v);
  const metric = (k,text) => el('div',{'data-metric':k},el('dt',{},text),fields[k]=el('dd',{},'—'));
  status.append(el('i'),fields.phase=el('b'),heading,fields.dimensions=miniText(''),!peer?el('span',{class:'theme-pill-sb'},THEME_LABEL[id]||id):'',el('span',{class:'grow'}),fields.pulse=el('b'),health);
  let editor, saveInfo, backupInfo, dirty, list, plot, backupBtn, restoreBtn, deleteBtn, clearBtn, writeBtn;
  const take = trialBtn('开玩',()=>sendCmd('enterHuman'));
  const takeLabel=el('span',{},'开玩');
  take.replaceChildren(studioIcon('play'),takeLabel);
  take.classList.add('primary');
  const audio = toolIcon('sound','静音',()=>sendCmd('setMute',{muted:!active.chrome?.muted}));
  function refresh() {
    const r=active,t=r.tick||{}, c=r.chrome;
    syncLayoutChoice();
    writeText(badge,itch?'itch.io · HTML5':tap ? (r.full===false?'简化界面':sdk?'第一方 SDK':r.full?'Play App':'正在加载') : id==='original'?'原版':(red?'小红书':dy?'抖音小站':'B 站')+(r.profile?' · 参数回放':' · 布局估算'));
    writeText(takeLabel,c?.paused?'继续玩':c?.mode==='human'?'游玩中':'开玩');
    if(audio.dataset.muted!==String(!!c?.muted)){
      audio.dataset.muted=String(!!c?.muted);
      audio.title=c?.muted?'打开声音':'静音';
      audio.setAttribute('aria-label',audio.title);
      audio.replaceChildren(studioIcon(c?.muted?'quiet':'sound'),el('span',{},c?.muted?'静音':'有声'));
    }
    const waiting=tap&&(r.full==null||r.ready==null||c?.running===false&&!c.paused);
    writeText(modeLabel,itch?'itch.io':tap?(sdk?'第一方 SDK':r.full===false?'简化预览':'Play App'):bili?'B 站 Toy':red?'小红书小工具':dy?'抖音小站':'游戏预览');
    writeText(modeNote,itch?itch.mode(r):waiting?'正在载入游戏…':tap?(c?.paused?'游戏已暂停，点「继续玩」返回':c?.mode==='human'?'正在试玩，退出后可继续':sdk?'模拟账号、成就和榜单，数据只保存在本机':'点画面或「开玩」接手演示'):nativeChannel&&r.playProtocol?'检测到 TapTap 启动协议 · 需适配本平台才能开玩':r.profile?'按导入的窗口参数回放':nativeChannel&&!p.rail?'已隐藏平台控件 · 游戏视口不变':bili?(r.d.id==='desktop'?'桌面 Web':r.layout==='video'?'边看边玩 · 半屏估算':r.layout==='normal'?'普通模式 · 上下栏估算':'沉浸模式 · 顶部避让估算'):red?(r.layout==='half'?'笔记半屏 · 拖动调整模拟高度':r.layout==='creator'?'创作平台 · 全屏预览':r.layout==='legacy'?'独立按钮 · 位置估算':'胶囊容器 · 位置估算'):dy?(r.layout==='detail'?'详情页 · 右侧避让 ≥ 44pt':'Feed 推荐流 · 双场景估算'):'仅显示游戏内容');
    writeText(context.lastElementChild,r.size.textContent);
    const idle=itch&&itch.waiting(r);
    writeText(stageDim,r.size.textContent+(waiting||idle?'':' · '+r.fps.textContent));
    writeText(fields.pulse,idle?'':waiting?'等待采样':r.fps.textContent);
    writeText(fields.dimensions,peer?r.size.textContent:'');
    const errorCount=r.errors+(t.errors||0);
    if(!itch) {
      writeText(fields.phase,waiting?'加载中':tap?(c?.paused?'已暂停':c?.mode==='human'?'游玩中':'演示中'):r.background?'后台':nativeChannel&&r.playProtocol?'需适配':'运行中');
      fields.phase.classList.toggle('fair',Boolean(nativeChannel&&r.playProtocol));
      writeText(health,waiting&&!errorCount?'检查中':errorCount?'异常 '+errorCount:'无异常');
    }
    health.classList.toggle('poor',errorCount>0);
    if(itch){
      const {errors,protocol}=itch.issues(r);
      stopItch.hidden=!(r.expanded&&itch.force(r));
      const phase=protocol?'需适配':errors.length?'需修复':idle?'等待点击':!r.loaded&&!r.tick?'加载中':errorCount?'运行异常':'运行中';
      const problem=protocol||errors.length>0;
      writeText(fields.phase,phase);
      fields.phase.classList.toggle('fair',problem);
      status.classList.toggle('itch-warning',problem||errorCount>0);
      writeText(health,protocol?'TapTap 协议':errors.length?errors.length+' 项需修复':errorCount?'异常 '+errorCount:idle?'尚未运行':!r.tick?'检查中':'无异常');
      health.title=problem?'查看自检':'查看运行日志';
      set('viewport',r.started?r.itchSize:'—');set('startup',itch.mode(r));
    }
    if(!p.drawer || root.classList.contains('focused'))return;
    set('recentHaptic',r.haptic || '等待游戏触发');
    if (p.pane==='日志') updateLevels();
    set('fps',waiting?'等待采样':r.fps.textContent);
    set('gap',msText(t.gap));set('paint',msText(t.paint));set('load',msText(t.load));
    set('memory',t.memory!=null?t.memory+' MB':'—');set('requests',t.requests);
    set('errors',errorCount);
    if(fields.errors?.isConnected)fields.errors.classList.toggle('poor',errorCount>0);
    set('ready',r.ready==null?'等待上报':msText(r.ready));
    set('pixels',t.pixels?(t.pixels/10000).toFixed(1)+' 万像素':'未检测到');
    set('beats',r.stats?msText(r.stats.maxGapMs):'—');
    set('mode',c?.paused?'已暂停':c?.mode==='human'?'游玩':'演示');
    set('score',r.stats?.score??r.stats?.label);set('haptic',r.haptic);
    const area=c?.safe||(r.geo&&trialViewport.edges(dy?'douyin':red,r.geo));
    const px=v=>Math.round((v||0)*100)/100;
    set('safe',area?[area.top,area.right,area.bottom,area.left].map(px).join(' / '):'—');
    if(r.geo && (red||bili||dy)) {
      const buttons=Object.values(trialViewport.buttons(red,r.geo)).filter(a=>a?.height>0&&a.width>0);
      if(fields.diagram?.isConnected)drawViewport(fields.diagram,r,area,buttons);
      const limit=red?Math.max(area.top,...buttons.map(a=>a.bottom)):area.top;
      set('screenInfo',red||dy?r.geo.windowWidth+' × '+r.geo.windowHeight:r.geo.viewport.width+' × '+r.geo.viewport.height);
      if(red)set('dpr',px(r.geo.pixelRatio)+'×');
      set('topInset',px(area.top)+' px');
      set('bottomInset',px(area.bottom)+' px');
      set('menuInset',red?(buttons.length?px(limit)+' px':'无按钮'):dy?px(area.right)+' px':r.geo.deviceType==='desktop'?'无菜单':r.geo.immersive?'已计入顶部':'视口外');
      set('layoutInfo',viewportNote(dy?'douyin':red,r));
    }
    const level=r.level?.payload||r.level;
    set('level',level?.level!=null?'关卡 '+level.level+' · '+({start:'开始',end:'结束',pass:'通过',fail:'失败'}[level.event]||level.event||'进行中'):'');
    set('error',t.last?.text || '');
    if (r.video) {
      if(bili&&r.layout==='video')updateMovie(r);
      const v=r.video;
      const slider=content.querySelector('[data-role="video-seek"]');
      const elapsed=Math.max(0,Math.min(120,Math.floor((v.position+(Date.now()-v.timestamp)*v.rate)/1000)));
      const playing=v.playing&&elapsed<120;
      if(slider&&!slider.matches(':active'))slider.value=elapsed;
      const time=Math.floor(elapsed/60)+':'+String(elapsed%60).padStart(2,'0')+' / 2:00';
      set('video',(playing?'播放':'暂停')+' · '+time+(v.muted?' · 静音':''));
      set('timecode',time);
      if(fields.transport?.isConnected){
        for(const [control,icon,label] of [[fields.transport,playing?'pause':'play',playing?'暂停':elapsed===120?'重新播放':'播放'],[fields.volume,v.muted?'quiet':'sound',v.muted?'取消静音':'静音']]){
          if(control.title===label)continue;
          control.title=label;control.setAttribute('aria-label',label);control.replaceChildren(studioIcon(icon));
        }
      }
    }
    if (plot?.isConnected && plot.sample!==r.tick) {
      plot.sample=r.tick;
      const max=Math.max(60,...r.trail);
      const pts=r.trail.map((v,i)=>[i*240/Math.max(1,r.trail.length-1),44-v/max*37]);
      const path=pts.map(([x,y])=>x.toFixed(1)+','+y.toFixed(1)).join(' ');
      plot.querySelector('polyline').setAttribute('points',path);
      const tip=plot.querySelector('circle');
      tip.setAttribute('r',pts.length?2.4:0);
      if(pts.length){
        tip.setAttribute('cx',pts.at(-1)[0]);
        tip.setAttribute('cy',pts.at(-1)[1]);
      }
      plot.querySelector('polygon').setAttribute('points',pts.length>1?'0,48 '+path+' 240,48':'');
      if (tap || nativeChannel || itch) {
        if(comparison && fields.snapshot?.isConnected){
          const sample=snapshotOf(r);
          set('snapshot',sample?sample.device+' · '+sample.n+' 秒平均 '+sample.fps+' FPS，最长 '+sample.gap+' ms':'等待当前画面采样…');
        }
        const slow=r.samples?.reduce((n,v)=>n+(v.slow||0),0);
        set('p95',t.p95!=null?t.p95+' ms':'—');
        set('slow',slow??'—');
        set('window',r.trail.length?'本机 · '+r.trail.length+' 次采样':'等待采样');
      }
    }
    if(tap && fields.readiness?.isConnected) {
      fields.readiness.classList.toggle('online',!waiting&&r.ready!=null);
      set('readiness',waiting?'等待就绪':r.ready!=null?'已就绪':r.full===false?'简化预览':'等待游戏就绪');
      if(fields.troubleshoot.hidden!==(r.ready!=null))fields.troubleshoot.hidden=r.ready!=null;
    }
  }
  function comparePerformance(){
    const snap=snapshotOf(active);
    if(!snap)return toast('等两秒采样完成后再记录。');
    comparison={...snap,key:game.key,mode:sdk?'第一方 SDK':'开放发布',wall};
    p.pane='运行';
    p.drawer=true;
    root.removeAttribute('data-compact');
    if(root.classList.contains('focused'))exitFocus();
    showPane(); render();
    toast('已记下当前表现，可切换设备或重载后对比。');
  }
  function playCheck() {
    const target=platformOf('taptap');
    const issues=target.audit || target.issues || [];
    const count=issues.filter(i=>i.level==='error').length;
    const quality=qualityBlock(state.quality);
    const actions=quality.querySelector('.actions');
    const buttons=actions?[...actions.children]:[];
    if(!state.quality.report)actions?.remove();
    return [inspectorGroup(groupTitle('Play Studio',button('打开 Play Studio',()=>openPlayStudio())),
      row(button('多屏对照',()=>openPlayStudio(true)),target.studioEditing?button('保存 Play 版本',savePlayStudio,{kind:'primary'}):'')),
      inspectorGroup(groupTitle('本地自检',...(!state.quality.report?buttons:[])),el('div',{class:'play-quality'},quality),
      el('dl',{class:'telemetry'},metric('ready','游戏就绪'),metric('beats','最大心跳间隔'),metric('score','当前分数'),metric('errors','异常与拦截'),
      el('div',{},el('dt',{},'包体 / 入口引用估算'),el('dd',{},sizeText(target.size)+' / '+auditBytes(target.metrics?.first))),metric('safe','安全区 上 / 右 / 下 / 左'))),
      inspectorGroup(
      row(el('h3',{},'发布前检查'),el('span',{class:'grow'}),el('strong',{class:count?'poor':'good'},count?count+' 项待修复':'无阻断问题')),
      issues.length?issueList(issues):miniText('当前版本通过了本地静态检查。'),
      row(trialBtn('检查这一版',()=>{checked=null;go('check',{checkVariant:id});if(!checking)runCheck();}),
        issues.length?trialBtn('让 Cindy 修复',()=>askCindy(id,'fix',issues)):'',trialBtn('版本记录',()=>openPane('版本')))),auditPackage(target),auditChecklist(target,game.key,openPane)];
  }
  function channelCheck(){
    const target=platformOf(id),issues=target.audit||target.issues;
    const errors=issues.filter(i=>i.level==='error'),warnings=issues.filter(i=>i.level!=='error');
    return [inspectorGroup(groupTitle(itch?'itch.io 自检':red?'小工具自检':dy?'抖音小站自检':'Toy 自检',trialBtn('多屏实测',()=>{checked=null;go('check',{checkVariant:id});if(!checking)runCheck();})),
      el('div',{class:'check-count'},el('span',{class:errors.length?'poor':''},errors.length+' 项需修复'),miniText(warnings.length+' 项提醒')),
      itch&&active.playProtocol?itch.alert(active):'',
      errors.length?issueList(errors):miniText(target.headline),
      warnings.length?el('details',{open:!errors.length,class:'audit-files'},el('summary',{},'优化建议'),issueList(warnings)):'',
      issues.length||!variant.changed?button(errors.length?'让 Cindy 修复并适配':'让 Cindy 适配'+target.name,()=>askCindy(id,'adapt',issues),{kind:'primary'}):''),
      auditPackage(target),auditChecklist(target,game.key,openPane),itch?itch.versions():channelLinks(id)];
  }
  function summary() {
    plot=svg('svg',{viewBox:'0 0 240 48',preserveAspectRatio:'none','aria-hidden':'true'},
      svg('polygon',{fill:'currentColor',opacity:'.065',stroke:'none'}),svg('polyline',{'vector-effect':'non-scaling-stroke'}),svg('circle',{r:0,fill:'currentColor',stroke:'none'}));
    if(tap||nativeChannel){
      const graph=el('div',{class:'play-graph'},plot);
      const cursor=el('span',{class:'graph-cursor',hidden:true});
      graph.append(cursor);
      graph.onpointermove=e=>{
        const samples=active.samples;
        if(!samples?.length)return;
        const box=graph.getBoundingClientRect();
        const span=Math.max(1,samples.length-1);
        const back=Math.min(samples.length-1,Math.max(0,Math.round((box.right-e.clientX)*span/box.width)));
        const sample=samples.at(-1-back);
        cursor.hidden=false;
        cursor.style.left=(1-back/span)*100+'%';
        cursor.dataset.label=(back?back+' 秒前':'刚刚')+' · '+sample.fps+' FPS · 最长 '+sample.gap+' ms';
        cursor.classList.toggle('left',back>span/2);
      };
      graph.onpointerleave=()=>{cursor.hidden=true;};
      const chart=el('div',{class:'play-chart'},
        row(el('h3',{},'帧率'),el('span',{class:'grow'}),fields.window=miniText('等待采样'),tap?toolIcon('compare','记录性能对比',comparePerformance):''),
        el('div',{class:'fps-strip'},fields.fps=el('strong',{},'…'),graph),
        el('div',{class:'fps-legend'},el('span',{title:'最近一秒内，95% 的帧间隔不超过此值'},'帧间隔 P95'),fields.p95=el('b'),
          el('span',{title:'本机统计，仅供排查卡顿'},'超过 33.5 ms'),fields.slow=el('b')));
      if(nativeChannel){
        const target=platformOf(id);
        return [chart,
          inspectorGroup(groupTitle(red?'小工具窗口':dy?'抖音小站场景':'Toy 容器',trialBtn(windowPane,()=>openPane(windowPane))),
          el('dl',{class:'telemetry'},metric('screenInfo','游戏视口'),metric('menuInset',red?'顶部避让':dy?'右侧避让':'顶栏位置'),
            metric('topInset','顶部安全区'),metric('bottomInset','底部安全区'),...(red?[metric('pixels','最大画布'),metric('dpr','窗口像素比')]:[])),
          fields.layoutInfo=miniText('等待窗口数据'),
          red?(target.metrics?.webgl?miniText('小红书 WebGL 建议约 200 万像素、30 FPS，低档约 100 万、24–30 FPS。请在真机复测。'):miniText('切到半屏和后台再恢复，观察画面和输入。')):
            dy?miniText('分别验证 Feed 推荐流与详情页切换、安全区避让和前后台恢复。'):
            row(fields.video=miniText('等待视频状态'),trialBtn('视频联动',()=>openPane('视频')))),
          inspectorGroup(groupTitle('加载与运行',trialBtn('日志',()=>openPane('日志'))),
          el('dl',{class:'telemetry'},metric('gap','最长帧间隔'),metric('paint','首次绘制'),metric('load','窗口加载'),metric('requests','加载文件'),metric('memory','JS 堆内存'),metric('errors','异常')),
          fields.error=el('p',{class:'poor'})),auditCost(target),row(trialBtn('查看自检',()=>openPane('自检')),trialBtn('复制诊断',copyReport))];
      }
      return [chart,
        comparison?el('section',{class:'performance-diff'},row(el('b',{},'性能对比'),el('span',{class:'grow'}),trialBtn('清除',()=>{comparison=null;showPane();})),
          miniText('已记录 · '+comparison.mode+(comparison.wall?' · 多屏':' · 单屏')),
          el('div',{},comparison.device+' · '+comparison.n+' 秒平均 '+comparison.fps+' FPS，最长 '+comparison.gap+' ms'),
          miniText('当前 · '+(sdk?'第一方 SDK':'开放发布')+(wall?' · 多屏':' · 单屏')),fields.snapshot=el('div',{},'等待当前画面采样…')):'',
        inspectorGroup(
          row(el('h3',{},'实时数据'),el('span',{class:'grow'}),fields.readiness=el('small',{class:'ready-mark'})),
          el('dl',{class:'telemetry'},metric('ready','游戏就绪'),metric('paint','首次绘制'),metric('gap','最长帧间隔'),metric('beats','最大心跳间隔'),metric('mode','当前模式'),metric('score','得分'),metric('memory','JS 堆内存'),metric('errors','异常')),
          fields.error=el('p',{class:'poor'}),fields.level=miniText(''),
          el('div',{class:'play-insets'},el('small',{},'安全边距 · 上 / 右 / 下 / 左'),fields.safe=el('b',{})),
          fields.troubleshoot=el('div',{class:'play-help'},miniText('等待游戏发送 Ready 消息。'),
            trialBtn('查看日志',()=>openPane('日志')))),
        inspectorGroup(
          el('details',{class:'extra-metrics'},el('summary',{},'加载和触感'),el('dl',{class:'telemetry'},metric('load','打开用时'),metric('requests','加载文件'),metric('haptic','最近触感')),miniText('包体 '+sizeText(platformOf(id)?.size??game.bytes)+' · 入口引用估算 '+auditBytes(platformOf(id)?.metrics?.first))),
          row(button('查看自检',()=>{p.pane='自检';showPane();},{image:'check'}),button('复制诊断',copyReport,{image:'copy'})))];
    }
    return [el('div',{class:'speed'},fields.fps=el('strong',{},'…'),plot),
      el('dl',{class:'telemetry'},metric('gap','最长帧间隔'),metric('load','打开用时'),metric('paint','首次绘制'),metric('memory','内存'),metric('requests','加载文件'),metric('errors','异常'),

        ...(itch?[metric('viewport','游戏视口'),metric('startup','启动方式')]:[])),
      fields.error=el('p',{class:'poor'}),

      miniText('包体 '+sizeText(platformOf(id)?.size??game.bytes)+' · 原版首屏估算 '+sizeText(game.pack.first)),
      row(trialBtn('检查这一版',()=>{checked=null;go('check',{checkVariant:id});if(!checking)runCheck();}),trialBtn('版本记录',()=>go('versions'))),
      itch?itch.alert(active):''];
  }
  const env = r => sendTo(r,'env',{screenHeight:r.screenHeight,denied:r.denied,offline:r.offline,layout:r.layout});
  root.layout=layout=>{
    const r=active;
    if(!layout)return r.layout;
    if(bili && layout==='video' && trialViewport.type(r.d.id)!=='phone')return;
    if(bili && layout!=='immersive' && r.landscape && trialViewport.type(r.d.id)==='phone'){
      r.rotated=!r.rotated;
      toast('已切到竖屏预览。');
    }
    r.layout=layout;p.layouts[id]=layout;fit(r);env(r);root.onLayout?.(layout);
    if(p.pane===windowPane||p.pane==='视频')showPane();else refresh();
  };
  function syncLayoutChoice(){
    if(!nativeChannel||peer||!active)return;
    const bar=root.querySelector('#layout-choice')||$('layout-choice');
    if(!bar)return;
    const r=active,device=trialViewport.type(r.d.id);
    const mode=r.profile?'参数回放':bili&&device==='desktop'?'桌面 Web':'';
    const stamp=[id,device,mode].join('/');
    if(bar.owner!==root||bar.dataset.stamp!==stamp){
      bar.owner=root;
      bar.dataset.stamp=stamp;
      bar.options=layoutOptions(id,r.d.id);
      const select=value=>{if(value!==active.layout)root.layout(value);};
      const title=red?'小工具窗口':dy?'抖音小站场景':'Toy 容器';
      if(mode)bar.replaceChildren(miniText(mode));
      else bar.replaceChildren(segmented(bar.options,r.layout,select,title),pickOne(title,bar.options,r.layout,select));
      bar.dataset.layout=r.layout;
    }else if(!mode&&bar.dataset.layout!==r.layout){
      bar.dataset.layout=r.layout;
      bar.querySelectorAll('button').forEach((node,i)=>node.setAttribute('aria-pressed',String(bar.options[i][0]===r.layout)));
      bar.querySelector('select').value=r.layout;
    }
  }
  function drawViewport(node,r,area,buttons){
    if(node.geo===r.geo&&node.layout===r.layout&&node.height===r.screenHeight)return;
    node.geo=r.geo;node.layout=r.layout;node.height=r.screenHeight;
    const g=r.geo,w=red||dy?g.windowWidth:g.viewport.width,h=red||dy?g.windowHeight:g.viewport.height;
    const frame=bili&&!r.profile?trialViewport.toyFrame(r.d.id,w,r.screenHeight,r.layout):null;
    const y=red?g.screenTop:frame?.top||0,full=red?g.screenHeight:frame?r.screenHeight:h;
    const rect=(x,y,width,height,cls)=>svg('rect',{x,y,width:Math.max(0,width),height:Math.max(0,height),class:cls,'vector-effect':'non-scaling-stroke'});
    const extras=dy&&Array.isArray(g.avoidAreas)?g.avoidAreas:buttons;
    node.replaceChildren(svg('svg',{viewBox:'0 0 '+w+' '+full,'aria-hidden':'true'},
      rect(0,0,w,full,'device-bounds'),rect(0,y,w,h,'game-bounds'),
      rect(area.left,y+area.top,w-area.left-area.right,h-area.top-area.bottom,'safe-bounds'),
      ...extras.map(a=>rect(a.left,y+a.top,a.width,a.height,'menu-bounds'))));
  }
  function platformTools() {
    const r=active;
    const isDesktop=bili && (r.profile?.deviceType||trialViewport.type(r.d.id))==='desktop';
    const rotate=()=>{
      r.rotated=!r.rotated;
      if(!r.landscape && trialViewport.type(r.d.id)==='phone')r.layout='immersive';
      fit(r);env(r);showPane();
    };
    const input=el('textarea',{'aria-label':'真机窗口参数',placeholder:red?'粘贴 getWindowInfo() 返回的 JSON':dy?'粘贴含 windowWidth / windowHeight / safeArea 的 JSON':'粘贴 getContainerState() 返回的 JSON',spellcheck:false,maxlength:12000});
    const apply=profile=>{
      if(active!==r||!root.isConnected)return;
      r.profile=profile;
      r.geo=null;
      r.rotated=false;
      r.layout=profile?(red?profile.screenTop>0?'half':profile.menuButtons.capsule?.width>0?'capsule':'legacy':dy?profile.scene:profile.immersive?'immersive':'normal')
        :trialViewport.resolveLayout(id,r.d.id,r.d.w,r.d.h,p.layouts[id]);
      heading.textContent=profile?'参数回放':r.d.name;
      r.select.querySelector('strong').textContent=heading.textContent;
      fit(r);reload();
    };
    const calibration=r.profile?trialBtn('退出回放',()=>apply(null)):el('details',{class:'calibrate'},
      el('summary',{},'导入真机窗口参数'),miniText('在目标 App 中调用下方接口，粘贴返回的 JSON。仅回放本次窗口数据，帧率仍由本机采样。'),
      el('code',{},red?'await xhs.miniTool.getWindowInfo()':dy?'({ windowWidth: innerWidth, windowHeight: innerHeight, scene: "feed", ...dy.getSafeArea() })':'await toy.getContainerState()'),input,
      trialBtn('按参数回放',()=>apply(trialViewport.readProfile(dy?'douyin':red,input.value))));

    const dimensions=el('dl',{class:'telemetry geometry-readout'},metric('screenInfo','游戏视口'),metric('menuInset',red?'整体避让至':dy?'右侧避让':'顶部菜单'),metric('topInset',red?'系统顶部':'顶部边距'),metric('bottomInset','底部边距'));
    const heightLabel=el('output',{},r.ratio+'%');
    return [inspectorGroup(
      groupTitle(dy?'场景与安全区':'窗口布局',miniText(r.profile?'参数回放':isDesktop?'Web 预览':'布局估算'),r.profile||isDesktop||red?'':dy?trialBtn(r.layout==='detail'?'切回 Feed':'进入详情',()=>root.layout(r.layout==='detail'?'feed':'detail')):trialBtn('旋转屏幕',rotate)),
      dy&&!r.profile?el('div',{class:'dy-scene-grid',role:'group','aria-label':'抖音双场景切换'},
        el('button',{class:'dy-scene-card','aria-pressed':String(r.layout!=='detail'),onclick:()=>root.layout('feed')},
          el('div',{class:'dy-mini-wire','aria-hidden':'true'},
            el('i',{class:'dy-w-top'}),
            el('span',{class:'dy-w-rail'},el('i'),el('i'),el('i')),
            el('span',{class:'dy-w-bot'},el('i'),el('i'))),
          el('b',{},'Feed 推荐流'),
          miniText('避让顶栏、右赞藏评转与底栏')),
        el('button',{class:'dy-scene-card','aria-pressed':String(r.layout==='detail'),onclick:()=>root.layout('detail')},
          el('div',{class:'dy-mini-wire','aria-hidden':'true'},
            el('i',{class:'dy-w-top'}),
            el('span',{class:'dy-w-safe44'},'44pt')),
          el('b',{},'详情页完整局'),
          miniText('右侧留空 ≥ 44pt 防左滑进主页'))):'',
      red&&!r.profile&&r.layout==='half'?el('label',{class:'slider-row'},'高度',el('input',{type:'range',min:50,max:95,value:r.ratio,'aria-label':'半屏高度',oninput:e=>{
        trialPrefs.halfRatio=r.ratio=Number(e.target.value);heightLabel.textContent=r.ratio+'%';fit(r);env(r);
      }}),heightLabel):'',
      el('div',{class:'viewport-spec'},fields.diagram=el('div',{class:'view-diagram',title:'屏幕、游戏窗口与安全区示意'}),dimensions),fields.layoutInfo=miniText('等待窗口信息…'),
      row(trialBtn(p.safe?'隐藏安全区':'显示安全区',()=>{p.safe=!p.safe;root.applyPrefs('safe');render();}),
        trialBtn(r.profile?'复制回放参数':'复制模拟参数',async()=>{if(!r.geo)throw new Error('尚未收到窗口信息');await navigator.clipboard.writeText(JSON.stringify(r.geo,null,2));toast(r.profile?'已复制回放参数':'已复制本机模拟参数');})),
      calibration,
      el('details',{class:'calibrate'},el('summary',{},'查看布局依据'),
        miniText(red?'创作预览和半屏按发布后台模拟器。全屏右侧是分享和更多，更多仅作示意。半屏默认 75%，拖杆浮在内容上方。独立按钮参考开源预览器。新版胶囊尺寸为估算，实际位置请用 getWindowInfo 回放。':dy?'按抖音小站竖屏 9∶16（390×761 / 720×1560）估算。Feed 场景避让顶部栏、底部文案与右侧赞藏评转热区；详情页右侧预留 ≥ 44pt 防止触发左滑进主页。请以抖音小站 CLI 模拟器与真机扫码为准。':'竖屏参照 Toy 发布页手机预览。普通模式互动栏估算 44 px，沉浸模式默认隐藏，保留底部安全区。边看边玩按 375 px 宽、210 px 高的视频等比缩放。其它机型为适配值，实际以 SDK 为准。'),
        channelLinks(id),red?el('a',{href:'https://github.com/tankxu/xhs-minitool-preview/blob/main/assets/shell.html',rel:'noopener noreferrer'},'独立按钮参考 ↗'):'')),
      ...(red?[inspectorGroup(groupTitle('陀螺仪',miniText('rad/s'),trialBtn('归零',()=>{r.motion={x:0,y:0,z:0};sendCmd('motion',{value:r.motion});showPane();})),
          ...['x','y','z'].map(k=>{
            const out=el('output',{},Number(r.motion?.[k]||0).toFixed(1));
            return el('label',{class:'slider-row'},k.toUpperCase(),el('input',{type:'range',min:-5,max:5,step:.1,value:r.motion?.[k]||0,'aria-label':'角速度 '+k,oninput:e=>{
              r.motion={x:0,y:0,z:0,...r.motion,[k]:Number(e.target.value)};out.textContent=r.motion[k].toFixed(1);sendCmd('motion',{value:r.motion});
            }}),out);
          }),trialBtn(r.background?'切回前台':'模拟切到后台',()=>{r.background=!r.background;sendCmd('background',{on:r.background});showPane();}))]:[]),
      ...(dy?[inspectorGroup(groupTitle('生命周期',miniText(r.background?'后台':'前台')),
        miniText('模拟切到后台/回到前台，验证 dy.onLifecycleChange() 是否正确暂停音频与保存进度。'),
        trialBtn(r.background?'切回前台':'模拟切到后台',()=>{r.background=!r.background;sendCmd('background',{on:r.background});showPane();}))]:[]),
      inspectorGroup(groupTitle('接口测试',trialBtn('测试接口',()=>sendCmd('test'))),
        ...[['denied','拒绝数据授权'],['offline','云端离线']].map(([k,name])=>el('label',{class:'state-switch'},name,el('input',{type:'checkbox',checked:r[k],onchange:e=>{r[k]=e.target.checked;env(r);r.results=null;showPane();}}))),
        ...(r.results||[]).map(([k,v])=>row(miniText(k),el('span',{class:v==='通过'?'good':'poor'},v))),
        miniText('模拟数据只保存在本机。分享仅记录调用。'))];
  }
  function toyVideo(){
    const r=active;
    if((r.profile?.deviceType||trialViewport.type(r.d.id))==='desktop')return [groupTitle('视频联动'),miniText('视频联动模拟仅用于 App。请切换到手机或平板。')];
    const video=value=>sendCmd('video',{value});
    const toggle=()=>{
      const v=r.video;
      if(v&&v.position+(Date.now()-v.timestamp)*v.rate>=v.duration)return video({position:0,playing:true});
      video({playing:!v?.playing});
    };
    return [inspectorGroup(groupTitle('宿主视频',miniText('本机模拟')),
      el('div',{class:'bili-video-box'},
        el('div',{class:'video-transport'},
          row(fields.transport=toolIcon('play','播放',toggle),toolIcon('rewind','回到开头',()=>video({position:0})),
            fields.timecode=el('output',{},'0:00 / 2:00'),el('span',{class:'grow'}),
            fields.volume=toolIcon('sound','静音',()=>video({muted:!r.video?.muted}))),
          el('input',{type:'range',min:0,max:120,value:Math.floor((r.video?.position||0)/1000),'data-role':'video-seek','aria-label':'视频播放位置',oninput:e=>video({position:Number(e.target.value)*1000})}))),
      !r.profile&&trialViewport.type(r.d.id)==='phone'?trialBtn(r.layout==='video'?'返回全屏试玩':'预览边看边玩',()=>root.layout(r.layout==='video'?'immersive':'video')):'',
      miniText('拖动进度条调试 toy.onPlayerChange。这里不播放真实视频，也不会绑定视频。')),
      inspectorGroup(groupTitle('离开页面'),miniText('触发页面关闭通知，检查作品能否保存进度并释放资源。'),trialBtn('模拟页面关闭',()=>sendCmd('close'))),
      channelLinks(id)];
  }
  function permissions(){
    const count=miniText('');
    const results=el('div',{class:'cap-list'},miniText('正在扫描小红书版本…'));
    call('xhsCapabilities',{gameKey:game.key}).then(({hits})=>{
      if(!results.isConnected)return;
      count.textContent=hits.length+' 处匹配';
      results.replaceChildren(...(hits.length?hits.map(hit=>el('div',{},row(el('b',{},hit.title),el('code',{},hit.method)),miniText(hit.file))):[miniText('没有找到已知接口。动态调用和第三方封装仍需真机检查。')]));
    },error=>results.replaceChildren(miniText(error.message)));
    return [inspectorGroup(groupTitle('接口与权限线索',count,trialBtn('重新扫描',showPane)),results,
      miniText('按文件内容匹配接口名，可能命中注释或未使用的代码。请在发布面板核对实际使用的权限。')),
      inspectorGroup(groupTitle('授权与降级'),miniText('模拟拒绝数据授权后，触发游戏里的云存储或排行榜，再查看日志。此操作不会修改账号权限。'),
      el('label',{class:'state-switch'},'拒绝数据授权',el('input',{type:'checkbox',checked:active.denied,onchange:e=>{active.denied=e.target.checked;active.results=null;env(active);}})),
      trialBtn('查看调用日志',()=>openPane('日志'))),channelLinks(id)];
  }
  function toyExport(target){
    return inspectorGroup(groupTitle('在 Toy 后台手动发布'),miniText('需要密码访问时，导出当前 ZIP，在 B 站后台选择访问范围并设置密码。工作台不接收密码。'),
      target.audit?.some(i=>i.level==='error')?trialBtn('先解决阻断项',()=>openPane('自检')):
      trialBtn('导出 Toy ZIP 到电脑',async()=>{
        const result=await call('export',{platform:id,gameKey:game.key,digest:target.digest});
        await load();toast('已导出 '+auditBytes(result.bytes)+'，未上传');
      }));
  }
  function douyinExport(target){
    return inspectorGroup(groupTitle('在抖音小站门户手动上传'),miniText('未安装工具或资格未开通时，可先导出抖音小站压缩包（小于 50 MB）到电脑，前往门户上传、预览并投稿。'),
      target.audit?.some(i=>i.level==='error')?trialBtn('先解决阻断项',()=>openPane('自检')):
      trialBtn('导出抖音小站 ZIP 到电脑',async()=>{
        const result=await call('export',{platform:id,gameKey:game.key,digest:target.digest});
        await load();toast('已导出 '+auditBytes(result.bytes)+'，未上传');
      }));
  }
  function publication(){
    const target=platformOf(id);
    const steps=red?[
      ['连接账号','点「发布到小红书」，首次允许管理本项目，按提示扫码登录。'],
      ['核对资料','名称、简介和图片会自动填入，核对账号与发布目标。','笔记'],
      ['手机试玩（可选）','点「手机试玩」，用小红书 App 扫试玩码。试玩不会提审。'],
      ['提交审核','确认定价与权限后提交。点「查看审核进度」核对该版本是否上线。','版本']
    ]:dy?[
      ['9∶16 竖屏封面','准备 1080 × 1920 竖屏封面（JPG/PNG ≤ 10 MB），上传新作品会自动带上。','小站'],
      ['检查离线包与双场景','确认离线无外链、零文本输入、Feed 与详情安全区避让及压缩包小于 50 MB。','自检'],
      ['上传调试与真机扫码','上传调试包后，在「版本」查看云端处理进度并生成抖音 App 真机预览码。','版本'],
      ['打开发布页投稿','真机确认无误后再打开投稿页。每个作品仅可投稿一次，投稿后不可覆盖更新。']
    ]:[
      ['动态与图标','准备横版封面和独立图标。','动态'],
      ['访问与预检','确认可见范围，检查文件和屏幕适配。','自检'],
      ['上传预览','打开 Toy 预览链接，检查评论区、横竖屏和视频联动。'],
      ['提交审核','确认预览后再送审。公开发布会产生关联动态。']
    ];
    return [inspectorGroup(groupTitle(red?'小工具提审':dy?'发布到抖音小站':'发布 Toy',miniText('当前步骤')),el('strong',{},target.headline),
      dy?el('div',{class:'dy-alert'},'一次性投稿提示：每个互动内容在抖音小站仅可投稿一次，投稿后不可覆盖更新。请先上传调试包并用抖音 App（41.6.0+）扫码确认真机画面。'):'',
      row(target.issues?.some(issue=>issue.level==='error')?button('查看待修复项',()=>openPane('自检'),{kind:'primary'}):button(releaseLabel(target),()=>root.openRelease(id,false),{image:'send',kind:'primary'}),
        !target.issues?.some(issue=>issue.level==='error')&&(target.issues?.length||!variant.changed)?trialBtn('让 Cindy 适配'+target.name,()=>askCindy(id,'adapt',target.audit||target.issues)):'',
        trialBtn('设置与记录',()=>go('publish',{platform:id})))),
      ...(bili?[toyExport(target)]:dy?[douyinExport(target)]:[]),
      inspectorGroup(groupTitle('操作指南'),el('ol',{class:'channel-flow'},...steps.map(([title,note,tab],i)=>el('li',{},el('span',{},i+1),el('div',{},row(el('b',{},title),el('span',{class:'grow'}),tab?trialBtn('查看',()=>openPane(tab)):''),miniText(note))))),
        miniText(red?'发行台通过小红书官方工具打包并上传，确认提审时会带上图标和封面。':dy?'如账号尚未开通资格（40380），可先导出压缩包到抖音小站门户手动上传。':'工作台素材需在平台后台单独上传。')),
      channelLinks(id)];
  }
  function openHub() {
    if(sdk)return sendCmd('openHub',{tab:'achievements'});
    verify('打开 Hub 需要切换到第一方 SDK，将重新加载游戏。继续吗？',()=>{
      Object.assign(p,{pendingHub:true,sdk:true,pane:'成就',drawer:true});
      render();
    });
  }
  function sdkTools() {
    const m=active.mock;
    if(!m || !Array.isArray(m.achievements)) return [miniText('等待 SDK 启动…')];
    if(p.pane==='榜单'){
      const rivals=m.rivals||[],edit=next=>sendCmd('updateRivals',{rivals:next});
      return [inspectorGroup(groupTitle('玩家身份与隐私',trialBtn('打开榜单',()=>sendCmd('openHub',{tab:'boards'}))),
        el('input',{'aria-label':'玩家昵称',value:m.nickname,onchange:e=>sendCmd('setAccount',{nickname:e.target.value})}),
        row(trialBtn(m.signedIn?'切换游客':'模拟登录',()=>sendCmd('setAccount',{signedIn:!m.signedIn})),trialBtn(m.privacyAllowed?'撤销好友授权':'允许好友',()=>sendCmd('setAccount',{privacyAllowed:!m.privacyAllowed}))),
        miniText(m.signedIn&&m.privacyAllowed?'已登录 · 游戏可读取好友目标':'好友目标已隐藏，可检查游戏是否同步清空。')),
        inspectorGroup(groupTitle('好友目标',trialBtn('添加好友',()=>edit([...rivals,{id:crypto.randomUUID(),nickname:'新好友',score:500,avatarColor:'#188e70'}]))),
          ...(rivals.length?rivals.map((a,i)=>el('div',{class:'rival'},el('small',{},i+1),
            ...['nickname','score'].map(k=>el('input',{'aria-label':(k==='score'?'分数':'昵称')+(i+1),value:a[k],type:k==='score'?'number':'text',onchange:e=>{
              const value=k==='score'?Number(e.target.value):e.target.value;
              edit(rivals.map((other,j)=>i===j?{...other,[k]:value}:other));
            }})),trialBtn('×',()=>edit(rivals.filter((_,j)=>j!==i)),'移除好友'))):[miniText('暂无好友目标，点「添加好友」新增测试对手。')])),
        inspectorGroup(groupTitle('成绩提交'),...(m.boards||[]).map(b=>miniText((b.name||b.id)+' · '+(b.order==='asc'?'低分优先':'高分优先'))),
          ...(m.submissions||[]).slice(-8).reverse().map(s=>row(el('b',{},s.board),miniText(s.score+' 分 · '+s.status))),
          !m.submissions?.length?miniText('等待游戏上报成绩。'):'')];
    }
    const data=active.newAch ||= {id:'',name:'',kind:'event',target:1};
    const input=(k,label)=>el('input',{placeholder:label,'aria-label':label,value:data[k],oninput:e=>{data[k]=e.target.value;}});
    const kind=pickOne('成就类型',[['event','一次事件'],['metric','累计数值'],['mark','跨关去重']],data.kind,v=>{data.kind=v;});
    const target=el('input',{type:'number',min:1,value:data.target,'aria-label':'目标值',oninput:e=>{data.target=e.target.value;}});
    return [inspectorGroup(groupTitle('虚拟成就',miniText(m.achievements.filter(a=>a.unlocked).length+' / '+m.achievements.length),trialBtn('全部重置',()=>verify('重置当前模拟成就？',()=>sendCmd('resetAch')))),
      ...m.achievements.map(a=>el('div',{class:'medal'},el('span',{},a.icon||'🏅'),
        el('div',{},el('strong',{},a.name),miniText([a.desc,(a.progress||0)+' / '+a.target].filter(Boolean).join(' · ')),el('progress',{max:a.target||1,value:a.unlocked?a.target:a.progress||0})),
        trialBtn(a.unlocked?'重播':'解锁',()=>sendCmd('triggerAch',{id:a.id}))))),
      inspectorGroup(groupTitle('新增测试成就'),row(input('id','成就标识'),input('name','成就名')),row(kind,target),
        trialBtn('添加到虚拟 SDK',()=>{
          const key=data.id.trim();if(!key||m.achievements.some(a=>a.id===key))throw new Error('请填写唯一标识');
          sendCmd('addAch',{ach:{id:key,key,name:data.name.trim()||key,kind:data.kind,target:Math.max(1,+data.target||1),icon:'🏅'}});
          active.newAch=null;
        })),
      inspectorGroup(groupTitle('显示画质',pickOne('画质',[['full','120 Hz'],['balanced','60 Hz'],['reduced','热降档'],['minimal','30 FPS']],m.displayQuality,quality=>sendCmd('setQuality',{quality}))))];
  }
  const checkpoint = () => ['gp-backup',game.key,id,sdk?'sdk':'open',wall?active.d.id:'single'].join('/');
  function syncSave() {
    const save=active.save??null;
    if (!dirty) editor.value=JSON.stringify(save,null,2);
    if(nativeChannel && fields.buckets){
      const groups=red?[['本地缓存',save?.cache],['云记录',save?.rows],['公开榜单',save?.boards]]:dy?[['云存档（archive）',save?.archive!=null?{archive:save.archive}:{}]]:[['云存档',save?.cloud],['榜位',save?.boards]];
      fields.buckets.replaceChildren(...groups.map(([title,values])=>{
        const count=Object.keys(values||{}).length;
        return el('details',{},el('summary',{},title+' · '+count),count?el('pre',{},JSON.stringify(values,null,2)):miniText('暂无记录，试玩游戏写入数据后会显示在这里。'));
      }));
    }
    if(tap)fields.saveMeter.value=save?new TextEncoder().encode(JSON.stringify(save)).length:0;
    const bytes=save?new TextEncoder().encode(JSON.stringify(save)).length:0;
    saveInfo.textContent=tap?(bytes<1024?bytes+' B':sizeText(bytes))+' / 1 MB · '+(bytes/10485.76).toFixed(1)+'%':save?new TextEncoder().encode(JSON.stringify(save)).length+' 字节 · 当前进度':'还没有存档';
    backupBtn.disabled=clearBtn.disabled=!save;
    if(writeBtn)writeBtn.disabled=!dirty&&!save;
    restoreBtn.disabled=deleteBtn.disabled=true;
    try {const b=JSON.parse(localStorage.getItem(checkpoint()));restoreBtn.disabled=deleteBtn.disabled=!b;backupInfo.textContent=b?'备份于 '+new Date(b.at).toLocaleString():'尚未备份';}
    catch {backupInfo.textContent='本机备份不可用';}
  }
  function verify(title,fn) {
    const dialog=el('dialog',{class:'trial-confirm'},el('h3',{},title),row(trialBtn('取消',()=>dialog.close()),button('确认',()=>{dialog.close();fn();},{kind:'primary'})));
    dialog.addEventListener('click',e=>{if(e.target===dialog)dialog.close();});
    dialog.onclose=()=>dialog.remove();root.append(dialog);dialog.showModal();
  }
  function saves() {
    dirty=active.pendingSave!=null;
    editor=el('textarea',{'aria-label':'存档 JSON',spellcheck:'false',oninput:()=>{dirty=true;active.pendingSave=editor.value;if(writeBtn)writeBtn.disabled=false;}},active.pendingSave||'');
    saveInfo=miniText('');backupInfo=miniText('');
    const replace=value=>{dirty=false;active.pendingSave=null;tap?sendCmd(value?'setStore':'clearStore',{value}):sendCmd('save',{value});};
    const controls=[...(nativeChannel?[inspectorGroup(groupTitle(red?'小工具存储':dy?'抖音小站云存档':'Toy 云存档与排行榜',miniText('本机模拟')),fields.buckets=el('div',{class:'db-groups'}),miniText(red?'缓存、云记录和公开榜单分别保存。好友榜由客户端展示。':dy?'模拟 dy.loadArchive() / dy.saveArchive()，单份上限 500 KB，建议先读档再保存。':'模拟单个玩家的最高分，不区分排行周期。'))]:[]),
      inspectorGroup(groupTitle(tap?'本机存档':'编辑模拟数据',clearBtn=trialBtn('清空',()=>verify('清空此模拟进度？备份会保留。',()=>replace(null))),writeBtn=trialBtn('写回游戏',()=>{
      let value;
      try{value=JSON.parse(editor.value);}catch{throw new Error('存档 JSON 格式有误，请检查括号、引号和逗号。');}
      if(!value || Array.isArray(value)||typeof value!=='object'||(tap&&new TextEncoder().encode(editor.value).length>1048576))throw new Error(tap?'请输入有效存档对象，Play 上限为 1 MB':'请输入有效的模拟数据对象');
      verify('替换当前模拟进度并重载？',()=>replace(value));
    })),saveInfo,tap?fields.saveMeter=el('progress',{max:1048576,value:0,'aria-label':'存档占用'}):'',editor,
      row(backupBtn=trialBtn('备份进度',()=>{
        if(!active.save)throw new Error('没有可备份的进度');
        const key=checkpoint(), text=JSON.stringify({at:Date.now(),data:active.save});
        const write=()=>{localStorage.setItem(key,text);syncSave();};
        if(localStorage.getItem(key))verify('覆盖已有备份？',write);else write();
      }),restoreBtn=trialBtn('恢复',()=>{
        const b=JSON.parse(localStorage.getItem(checkpoint()));if(!b)throw new Error('还没有备份');
        verify('恢复备份并重载？',()=>replace(b.data));
      }),deleteBtn=trialBtn('删除备份',()=>verify('只删除备份？',()=>{localStorage.removeItem(checkpoint());syncSave();}))),
      backupInfo,miniText('备份仅保存在本机，按游戏、平台和模式区分。')),
      ...(tap?[inspectorGroup(groupTitle('触感',miniText('本机模拟')),el('div',{class:'haptic-state'},studioIcon('phone'),fields.recentHaptic=miniText('等待游戏触发')))]:[])];
    syncSave();
    return controls;
  }
  let logQuery='',logCount,logCopyBtn,logEraseBtn;
  const logTypes={
    '异常':/error|fail|失败|异常|未授权|离线|blocked|resource|拒绝|不可用|denied|拦截|未开通/i,
    ...(bili?{'容器':/容器|Container|PageClose|前台|后台|Orientation/i,'视频':/视频|player|video/i,'云端':/cloud|score|rank|授权|离线/i}
      :red?{'窗口':/窗口|Window|前台|后台|陀螺仪|Gyroscope/i,'权限':/权限|授权|相机|位置|麦克风|profile|location|camera|userMedia|denied|拒绝/i,'存储':/storage|cache|cloud|rank|score|缓存|存储/i}
      :dy?{'场景':/场景|Feed|详情|enterDetail|exitDetail|deferFeedReady|前台|后台|进入详情按钮/i,'云档':/Archive|存档|离线|授权/i}
      :tap?{'接管':/ready|init|run\b|mode|接管|暂停/i,'关卡':/level|关卡/i,'存档':/store|save|存档/i}:{}),
    'SDK':/sdk|✓|登录|授权/i,
    ...(tap?{'触感':/haptic|触感/i}:red||dy?{'振动':/vibrate|振动|触感/i}:{})
  };
  function visibleLogs(){
    const filter=logTypes[p.logFilter],query=logQuery.trim().toLowerCase();
    return active.logs.filter(text=>(!filter||filter.test(text))&&(!query||text.toLowerCase().includes(query)));
  }
  function renderLogs(){
    if(!list)return;
    const entries=visibleLogs();
    writeText(logCount,entries.length+' / '+active.logs.length+' 条');
    if(logCopyBtn)logCopyBtn.disabled=!entries.length;
    if(logEraseBtn)logEraseBtn.disabled=!active.logs.length;
    const stamp=[p.logFilter,logQuery.trim(),...entries].join('|');
    if(list.stamp===stamp)return;
    list.stamp=stamp;
    list.replaceChildren(...entries.map(text=>el('li',{class:logTypes['异常'].test(text)?'poor':''},el('time',{},text.slice(0,8)),el('span',{},text.slice(10)))));
    if(!entries.length)list.append(el('li',{class:'log-empty'},logQuery.trim()||p.logFilter&&p.logFilter!=='全部'?'暂无匹配事件':'等待游戏事件…'));
  }
  function updateLevels(){
    if (!fields.levels?.isConnected) return;
    const entries=active.events||[];
    const stamp=JSON.stringify([entries,active.mock?.levels]);
    if (fields.levels.stamp===stamp) return;
    fields.levels.stamp=stamp;
    const data=(active.mock?.levels||[]).slice(-8).reverse().map(v=>'第 '+v.level+' 关 · 第 '+v.attempt+' 次 · '+v.outcome);
    fields.levels.replaceChildren(...(data.length?data:entries.length?entries.slice(0,8):['等待关卡事件']).map(s=>el('li',{},s)));
  }
  function logTools() {
    const filters=['全部',...Object.keys(logTypes)];
    if(!filters.includes(p.logFilter))p.logFilter='全部';
    logCount=miniText('');
    const search=el('input',{type:'search',placeholder:bili?'搜索 Toy 事件或接口':red?'搜索小工具事件或接口':dy?'搜索抖音小站事件或接口':'搜索事件或接口','aria-label':'搜索日志',value:logQuery,oninput:()=>{logQuery=search.value;renderLogs();}});
    list=el('ul',{class:'trial-log'});
    renderLogs();
    const filter=segmented(filters.map(v=>[v,v]),p.logFilter||'全部',v=>{
      p.logFilter=v;
      [...filter.children].forEach((b,i)=>b.setAttribute('aria-pressed',String(filters[i]===v)));renderLogs();
    },'筛选日志');
    filter.classList.add('audit-filter');
    const copy=async()=>{
      const entries=visibleLogs();
      if(!entries.length)return toast('暂无匹配事件');
      const text=entries.join('\n');
      try{await navigator.clipboard.writeText(text);toast('已复制 '+entries.length+' 条日志');}
      catch{const box=el('textarea',{readonly:true},text);list.before(box);box.select();toast('按 Ctrl+C 或 ⌘C 复制');}
    };
    logCopyBtn=toolIcon('copy','复制筛选结果',copy);
    logEraseBtn=el('button',{class:'studio-icon',title:'清空日志','aria-label':'清空日志',onclick:()=>{active.logs=[];renderLogs();}},studioIcon('erase'));
    renderLogs();
    return [...(tap?[inspectorGroup(groupTitle('关卡分析'),fields.levels=el('ul',{class:'trial-log'}))]:[]),
      inspectorGroup(groupTitle(peer?'当前画面':bili?'Toy 事件':red?'小工具事件':dy?'抖音小站事件':'协议与异常',logCount,
        logCopyBtn,logEraseBtn),
        el('div',{class:'log-search'},studioIcon('lens'),search),filter,list,
        button('复制诊断',copyReport,{image:'copy'}))];
  }
  async function copyReport(){
      const {d,tick,stats,ready,logs,errors}=active;
      const report=JSON.stringify({platform:id,device:d.name,mode:sdk?'SDK':id,lang:p.lang,comparison:tap?comparison:null,ready,score:stats?.score,maxGap:stats?.maxGapMs,
        fps:tick?.fps,load:tick?.load,p95:tick?.p95,safe:active.chrome?.safe||(nativeChannel&&active.geo?trialViewport.edges(dy?'douyin':red,active.geo):undefined),layout:active.layout,content:platformOf(id)?.digest?.slice(0,10),samples:active.samples,errors:errors+(tick?.errors||0),logs:logs.slice(0,20)},null,2).replace(/https?:\/\/127\.0\.0\.1:\d+\/[^/]+\//g,'./');
      try {await navigator.clipboard.writeText(report);toast('诊断已复制');}
      catch {const box=el('textarea',{readonly:true},report);content.prepend(box);box.select();toast('按 Ctrl+C 或 ⌘C 复制');}

  }
  let draft=null, showDraft=false;
  async function draftFrame() {
    if(material){
      if(!p.drawer)p.drawer=true;
      openPane(primaryPane);
      await material.snap('cover');
      return;
    }
    const r=active,image=await capture(r.frame);
    if(!image || !r.frame.isConnected || state.game.key!==game.key)throw new Error('无法读取游戏画布，可以从本机选图。');
    draft=image;showDraft=true;p.pane='外观';showPane();
  }
  async function importPicture(file) {
    if(!file)return;
    if(!/^image\/(png|jpeg|webp)$/.test(file.type)||file.size>16000000)throw new Error('请选择 16 MB 内的 PNG、JPEG 或 WebP 图片。');
    const src=await createImageBitmap(file);
    try {
      const canvas=document.createElement('canvas'),scale=Math.min(1,1600/Math.max(src.width,src.height));
      canvas.width=Math.max(1,Math.round(src.width*scale));canvas.height=Math.max(1,Math.round(src.height*scale));
      canvas.getContext('2d').drawImage(src,0,0,canvas.width,canvas.height);
      const webp=canvas.toDataURL('image/webp',.95);
      draft=webp.startsWith('data:image/webp')?webp:canvas.toDataURL('image/png');
      showDraft=true;
      if(root.isConnected&&p.pane==='外观')showPane();
    } finally {src.close();}
  }
  async function thumbFromDraft(source) {
    const picture=new Image();picture.src=source;await picture.decode();
    const canvas=document.createElement('canvas'),scale=Math.min(1,480/Math.max(picture.width,picture.height));
    canvas.width=Math.max(1,Math.round(picture.width*scale));canvas.height=Math.max(1,Math.round(picture.height*scale));
    canvas.getContext('2d').drawImage(picture,0,0,canvas.width,canvas.height);
    return canvas.toDataURL('image/jpeg',.82);
  }
  function appearance() {
    const g=state.game;
    const cover=platformOf('taptap')?.coverThumb;
    const fallback=!cover&&!(draft&&showDraft);
    const sample=fallback?active.previewPicture?.():null;
    const pic=()=>draft&&showDraft?el('span',{class:'art'},el('img',{src:draft,alt:'草稿'})):art(cover,g.title);
    const picker=el('input',{type:'file',hidden:true,accept:'image/png,image/jpeg,image/webp',onchange:e=>attempt(null,()=>importPicture(e.target.files[0]))});
    const preview=el('div',{class:'trial-look'},el('div',{},miniText('发现页'),pic(),el('strong',{},g.title)),el('div',{},miniText('加载时'),el('div',{class:'trial-loader'},pic(),miniText('加载中…'))));
    if(sample)sample.then(image=>{
      if(image&&preview.isConnected)for(const node of preview.querySelectorAll('.art'))node.replaceChildren(el('img',{src:image,alt:'试玩画面示意'}));
    });
    return [groupTitle('上架外观',miniText(fallback?'未设封面 · 画面示意':draft&&showDraft?'草稿':'Play 版本封面'),toolIcon('focus','放大预览',()=>inspectArtwork(preview.querySelector('.art'),g.title+' · Play 封面'))),draft?segmented([['now','当前'],['new','草稿']],showDraft?'new':'now',v=>{showDraft=v==='new';showPane();},'预览封面'):'',
      preview,groupTitle('设置封面',miniText('本机导出 600 × 800 WebP')),
      miniText('Play 推荐 600 × 800 像素，支持 PNG、JPG、WebP，最大 300 KiB。确认后只更新本地 Play 版本。'),
      picker,row(button('截取画面',draftFrame,{image:'camera'}),button('从本机选图',()=>picker.click(),{image:'folder'})),
      draft&&tap?button('设为 Play 封面',async()=>{
        const picture=new Image();picture.src=draft;await picture.decode();
        const canvas=document.createElement('canvas');canvas.width=600;canvas.height=800;
        const ratio=Math.max(600/picture.width,800/picture.height);
        const w=picture.width*ratio,h=picture.height*ratio;
        canvas.getContext('2d').drawImage(picture,(600-w)/2,(800-h)/2,w,h);
        let image;
        const maxLength='data:image/webp;base64,'.length+4*Math.ceil(300*1024/3);
        for(const q of [.94,.86,.76,.62,.48]){
          image=canvas.toDataURL('image/webp',q);
          if(image.length<=maxLength)break;
        }
        if(image.length>maxLength)throw new Error('压缩后的封面仍超过 300 KiB，请选择细节更少的图片。');
        if(!root.isConnected||state.game.key!==game.key)return;
        await call('applyPlayCover',{gameKey:game.key,image});
        draft=null;showDraft=false;await load();if(root.isConnected)showPane();toast('Play 封面已保存到本机平台版本。');
      },{kind:'primary'}):'',
      draft?row(!g.ownCover?trialBtn('用作工作台封面',async()=>{
        if(!root.isConnected||state.game.key!==game.key)return;
        const image=await thumbFromDraft(draft);
        if(!root.isConnected||state.game.key!==game.key)return;
        await call('thumb',{image});draft=null;showDraft=false;await load();if(root.isConnected)showPane();toast('工作台封面已更新');
      }):'',trialBtn('放弃草稿',()=>{draft=null;showDraft=false;showPane();})): '',
      trialBtn('让 Cindy 制作封面草稿',()=>askCindy(id,'cover'))];
  }
  const guideState={query:'',expanded:new Map(),sections:null};
  function guide() {
    const tips=[
      '设备与对比｜选择自适应可铺满窗口。五屏对比时点屏幕标题切换调试对象，点右上角「单独试玩」单独查看。',
      '自动刷新｜保存游戏文件后，预览会自动重载。未保存的游戏进度可能会丢失。',
      '手机试玩｜手机 Cindy 打开本次对话的试玩卡。也可以在同一 Wi-Fi 下扫码。手机只加载游戏文件，桌面模拟数据不会同步。',
      (red?'存储':bili?'云端':dy?'云档':'存档')+'｜先备份，再清空或修改 JSON。备份只保存在本机。切换屏幕前请先应用编辑。',
      ...(tap?['接管｜游戏向父窗口发送 __g: 1、type: ready，收到宿主的 init、run 和 mode 后启动，并持续上报 state。若一直未就绪，可在日志中检查接管消息。',
        '调试｜游戏用 window.xdPreview?.panel({ 重试: restart }) 注册动作。进入开玩模式后，点游戏里的调试按钮。',
        '开放发布｜按 game.json 中的配置模拟榜单、成就和联机。第一方 SDK 供使用 parent.xdGame.connect(window, { api: 2 }) 的游戏测试。',
        '本机实测｜到检查页选择快速自检或完整自检。模拟游玩结果不会提交到线上。']:[]),
      ...(bili?['视频联动｜用 window.toy.onPlayerChange 订阅宿主视频。到「视频」控制播放、进度和静音，查看游戏是否同步。',
        '容器｜使用 onContainerChange 检测沉浸模式和旋转后的安全区。通知关闭会触发 onPageClose，不会关闭工作台。',
        '存档与榜单｜可调用 getCloudStorage、setCloudStorage、submitScore 和 getMyRank。试试拒绝授权与云端离线。']:[]),
      ...(dy?['双场景｜使用 dy.onLifecycleChange() 响应 Feed 与详情页切换，调用 dy.enterDetail() / dy.exitDetail() 或点击预览浮层切场。',
        '安全区｜使用 dy.watchSafeArea() 避让 Feed 顶栏、底部文案与右侧 ≥ 44pt 热区；调用 dy.deferFeedReady() 上报首屏就绪。',
        '云存档｜通过 dy.loadArchive() / dy.saveArchive() 读写云端存档（单份 ≤ 500 KB，先读档再保存），可测试离线降级。']:[]),
      ...(red?['窗口｜使用 xhs.miniTool.getWindowInfo() 读取 safeArea、menuButtons 和半屏高度。切换按钮布局，检查控件是否被遮住。',
        '陀螺仪｜调用 startGyroscope 和 onGyroscopeChange 后拖动滑块。模拟切到后台时事件会暂停。',
        '缓存与云数据｜本地缓存、云记录和榜单可在「存储」里查看。分享和发笔记仅记录调用，不会对外发送。']:[])
    ];
    const results=el('div',{class:'trial-guide'});
    const local=tips.map(v=>{const [title,...body]=v.split('｜');return {title,body:body.join('｜')};});
    if(nativeChannel){
      local.unshift(...local.splice(4));
      local.unshift(...channelGuide(id));
    }
    if(tap)local.unshift(
      {title:'自检与官方检查',body:'快速自检查看本地运行情况。打包时调用 TapTap 官方 check，结果列在自检页。第一方 SDK 模拟数据保存在本机。'},
      {title:'运行与日志',body:'用性能对比记录同一场景的帧率、慢帧和最长间隔。切换设备后观察差值。日志按接管、关卡、存档或异常筛选，可复制筛选结果。'},
      {title:'版本与试玩链接',body:'关联已发布作品并登录后刷新线上记录。试玩链接只展示未过期且与官方快照匹配的地址。恢复本机原版不会回退已发布的内容。'}
    );
    const search=el('input',{type:'search','aria-label':'搜索试玩指南',placeholder:tap?'搜索 CLI 创作与发布指南':red?'搜索小红书接口与试玩指南':dy?'搜索抖音小站接口与试玩指南':bili?'搜索 B 站接口与试玩指南':'搜索试玩指南',value:guideState.query,oninput:()=>{
      guideState.query=search.value;draw();content.scrollTop=0;
    }});
    const tools=el('div',{class:'guide-search'},studioIcon('lens'),search);
    function draw(){
      const q=search.value.trim().toLowerCase();
      renderChapters(results,[...(guideState.sections||[]),...local],q,guideState.expanded);
    }
    if(!tap||guideState.sections){draw();return nativeChannel?[tools,channelLinks(id),results]:[tools,results];}
    const more=trialBtn('重新载入 Play 官方指南',()=>fetchGuide());
    async function fetchGuide(){
      more.textContent='正在读取 Play 官方指南…';more.disabled=true;
      try{
        const raw=await (guideState.request ||= call('guide'));
        guideState.sections=guideChapters(raw.text);
        more.remove();draw();
      }catch{
        guideState.request=null;more.disabled=false;more.textContent='重新载入 Play 官方指南';draw();
      }
    }
    draw();fetchGuide();
    return [tools,more,results];
  }
  let panelStamp='';
  function versionTools(){
    if(tap && liveVersions===null)loadLive();
    if(dy && douyinCloud===null)loadDouyinCloud();
    const target=platformOf(id);
    const link=tap?liveVersions?.playtest:null;
    const url=tap?link?.url:bili?target?.history.find(a=>a.stepId==='preview'&&a.current&&a.state==='done'&&a.url)?.url:dy?(douyinCloud?.current?.url||target?.history.find(a=>['upload','publish'].includes(a.stepId)&&a.current&&a.state==='done'&&a.url)?.url):null;
    const recent=state.versions.slice(0,5);
    const saveSnapshotBtn=trialBtn('保存当前版本',async()=>{await call('saveVersion',{label:versionLabel.value.trim()});active.versionNote='';await load();toast('已保存本机版本');});
    const versionLabel=el('input',{'aria-label':'版本备注',placeholder:'版本备注（可选）',maxlength:48,value:active.versionNote||'',oninput:e=>{active.versionNote=e.target.value;},onkeydown:e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();saveSnapshotBtn.click();}}});
    return [
      itch?itch.versions():inspectorGroup(groupTitle(red?'小工具版本':bili?'Toy 链接':dy?'抖音小站链接':'试玩链接',trialBtn('刷新',()=>{if(tap)loadLive();if(dy)loadDouyinCloud({notify:true,refresh:true});return load(true);})),
      red?trialBtn(target?.next?.kind==='red'?target.next.label:'查看发布进度',()=>target?.next?.kind==='red'?openRedPublish(state.game.key):go('publish',{platform:id})):url?el('a',{class:'button',href:url},bili?'打开 Toy 链接':dy?'打开抖音小站作品页':link?.public?'打开公开版本':'打开试玩链接'):miniText(bili?'当前包暂无预览链接。旧包链接不会用于本次验收。':dy?'当前版本还没有上传到抖音小站。上传后可在此打开作品页并生成真机预览码。':'暂无可用的平台试玩链接。'),
      bili?el('a',{href:channelArt[id].url,rel:'noopener noreferrer'},'前往 Toy 发布后台 ↗'):dy?el('a',{href:channelArt[id].url,rel:'noopener noreferrer'},'前往抖音小站门户 ↗'):'',
      nativeChannel?miniText('局域网扫码仅打开本机游戏文件。平台真机体验请使用官方预览。'):'',
      row(trialBtn('局域网扫码试玩',()=>dock.querySelector('[data-tool="qr"]')?.click()),url?trialBtn('复制链接',async()=>{await navigator.clipboard.writeText(url);toast('链接已复制');}):''),
      link?.code?el('div',{class:'test-link'},qrCode(link.code),miniText('版本 '+link.snapshot.slice(0,10)+(link.expiresAt?' · 有效至 '+new Date(link.expiresAt).toLocaleString():''))):'',
      ),
      ...(tap?[inspectorGroup(el('h3',{},'TapTap Play 线上版本'),...(liveVersions?.items?.length?liveVersions.items.map(v=>
        row(el('strong',{},v.id.slice(0,10)),miniText(ago(v.at||v.liveAt)),miniText(v.live?'当前在线':v.recommended?'已推荐':'历史版本'))):
        [miniText(!liveVersions?.loaded?'正在读取…':liveVersions.message||'登录并关联已发布的作品后显示。')]))]:[]),
      ...(dy?[douyinCloudPanel({compact:true})]:[]),
      ...(target?[auditHistory(target)]:[]),
      ...(bili?[toyExport(target)]:dy?[douyinExport(target)]:[]),
      inspectorGroup(groupTitle('原版快照',saveSnapshotBtn),miniText('各平台共用原版快照。恢复只修改本机原版文件。'),versionLabel,
      ...(recent.length?recent.map(v=>row(el('b',{},v.label||'自动保存'),miniText(ago(v.at)),miniText(v.current?'当前版本':sizeText(v.bytes)))):[miniText('还没有保存过版本。')]),
      trialBtn('全部版本与恢复',()=>go('versions')))];
  }
  function openPane(name){
    if(peer)return;
    p.drawer=true;
    root.removeAttribute('data-compact');
    p.pane=name;
    showPane();
    render();
    if(matchMedia('(max-width:760px)').matches)panel.scrollIntoView({block:'start'});
  }
  if(material)root.openMaterials=()=>openPane(primaryPane);
  function syncPanel(){
    const current=platformOf(id);
    if(itch)itch.read();
    const stamp=JSON.stringify([current?.coverThumb,current?.digest,current?.build,current?.history,current?.headline,current?.tone,current?.next,liveVersions,dy?douyinCloud:null,state.versions[0],state.activity[0],state.game.thumb,state.quality?.running,state.quality?.report?.at]);
    if(stamp===panelStamp)return;
    panelStamp=stamp;
    if(current && !peer){
      const issues=current.audit||current.issues;
      const problems=issues.filter(i=>i.level==='error').length;
      const line=problems?problems+' 项需修复':issues.length?issues.length+' 项提醒':'自检';
      launch.replaceChildren(el('button',{class:'check-link',title:'查看自检',onclick:()=>openPane('自检')},
        studioIcon(issues.length?'alert':'check'),el('span',{},line)),
        el('span',{class:'grow'}),el('button',{class:'build-link',title:'查看版本',onclick:()=>openPane('版本')},
          studioIcon('stack'),el('span',{},current.build?'已打包':'本机版本'),studioIcon('arrow')));
    } else launch.hidden=true;
    if(['版本','自检','提审','发布','投稿','性能','外观','嵌入','页面'].includes(p.pane))showPane();
  }
  root.syncPanel=()=>{syncLayoutChoice();syncPanel();};
  function showPane() {
    const check=()=>[el('h3',{},red?'小工具离线包':bili?'Toy 发布检查':dy?'抖音小站检查':'当前版本'),miniText(platformOf(id)?.headline||'原版游戏'),
      ...(platformOf(id)?.issues?.length?[issueList(platformOf(id).issues)]:[]),
      trialBtn('检查这一版',()=>{checked=null;go('check',{checkVariant:id});if(!checking)runCheck();})];
    const general={'自检':channelCheck,'性能':summary,'日志':logTools,'版本':versionTools,'指南':guide};
    const panes=itch?{'嵌入':itch.embed,'页面':itch.listing,...general,'指南':itch.guide}:bili?{'动态':material?.render,'容器':platformTools,'视频':toyVideo,'云端':saves,'发布':publication,...general}:
      red?{'笔记':material?.render,'窗口':platformTools,'权限':permissions,'存储':saves,'提审':publication,...general}:
      dy?{'小站':material?.render,'场景':platformTools,'云档':saves,'投稿':publication,...general}:
      tap?{'运行':summary,'自检':playCheck,'外观':appearance,'指南':guide,'存档':saves,'日志':logTools,'版本':versionTools,...(sdk&&{'成就':sdkTools,'榜单':sdkTools})}:{'运行':summary,'自检':check,'日志':logTools,'版本':versionTools,'指南':guide};
    if(!Object.hasOwn(panes,p.pane))p.pane=primaryPane;
    if(peer)return;
    writeText(paneTitle,({'嵌入':'itch.io · HTML5','页面':'作品页与素材','运行':'运行监测','动态':'Toy 动态','笔记':'笔记与个人页','小站':'抖音小站封面','场景':'Feed 与详情场景','云档':'云存档（500 KB）','投稿':'发布到抖音小站','视频':'视频联动','权限':'权限检查','窗口':'小工具窗口','容器':'Toy 容器','云端':'云存档与榜单','发布':'发布 Toy','提审':'小工具提审','存储':'小工具存储','性能':'运行监测','自检':'发布前自检','版本':'版本与链接','日志':'事件日志','外观':'上架外观','指南':'试玩指南','成就':'成就','榜单':'榜单','存档':'本地进度'})[p.pane]);
    if(content.dataset.pane!==p.pane)content.scrollTop=0;
    content.dataset.pane=p.pane;
    tabs.dataset.count=Object.keys(panes).length;
    if(tabs.dataset.active!==p.pane){
      tabs.dataset.active=p.pane;
      tabs.replaceChildren(...Object.keys(panes).map(k=>el('button',{'aria-pressed':String(p.pane===k),title:k,onclick:()=>{openPane(k);content.scrollTop=0;if(matchMedia('(max-width:760px)').matches)panel.scrollIntoView({behavior:calm.matches?'auto':'smooth',block:'start'});}},el('span',{},k))),tabIndicator);
    }
    requestAnimationFrame(()=>{
      tabs.querySelector('button[aria-pressed=true]')?.scrollIntoView({inline:'nearest',block:'nearest'});
      syncTabIndicator();
    });
    content.replaceChildren(...panes[p.pane]());refresh();
  }
  const reload = (complete=false) => {
    active.events=[];active.still=null;
    const r=active;
    if(itch){itch.restart(r);fit(r);showPane();return;}
    if(tap && r.full && r.ready!=null && !complete) {
      resetMetrics(r);r.logs=[];
      r.fps.textContent='重载中';
      sendCmd('reload');
      showPane();
      return;
    }
    resetMetrics(r);Object.assign(r,{logs:[],mock:null,save:null,chrome:null,results:null,background:false,hideEnterBtn:false});
    r.fps.textContent='重载中';
    const url=new URL(r.frame.src);
    for(const [k,v] of Object.entries({safe:p.safe,noRail:!p.rail,denied:r.denied,offline:r.offline,layout:r.layout})) {
      if(v)url.searchParams.set(k,v===true?'1':v);else url.searchParams.delete(k);
    }
    if((bili||dy)&&r.screenHeight)url.searchParams.set('height',r.screenHeight);
    if(r.profile)url.searchParams.set('profile',JSON.stringify(r.profile));else url.searchParams.delete('profile');
    r.frame.src=url.href; showPane();
  };
  dock.classList.add('trial-dock');
  const exitFocus=()=>{root.classList.remove('focused');refresh();focusBtn.replaceChildren(studioIcon('focus'));focusBtn.setAttribute('aria-label','专注试玩');focusBtn.title='专注试玩';};
  const focusBtn=toolIcon('focus','专注试玩',()=>{
    if(root.classList.contains('focused'))return exitFocus();
    root.classList.add('focused');
    focusBtn.replaceChildren(studioIcon('exitFocus'));
    focusBtn.setAttribute('aria-label','退出专注');
    focusBtn.title='退出专注';
  });
  const escape=e=>{if(e.key!=='Escape')return;if(itch&&active.expanded)itch.exit(active);else if(root.classList.contains('focused'))exitFocus();};
  const command=(name,label,cmd)=>el('button',{title:label,'aria-label':label,onclick:()=>sendCmd(cmd)},studioIcon(name),el('span',{},label));
  if(!peer)addEventListener('keydown',escape);
  if(tap){
    const hub=toolIcon('hub','Play Hub',openHub);
    hub.append(el('span',{},'Hub'));
    dock.append(take,command('demo','看演示','exitToAi'),command('replay','重开','restart'),el('button',{'aria-label':'重载',title:'重载游戏 · 按住 Shift 同时重载 Play 界面',onclick:e=>reload(e.shiftKey)},studioIcon('reload'),el('span',{},'重载')),audio,
      el('i',{class:'dock-rule'}),hub,
      toolIcon('copy','复制诊断',copyReport),
      toolIcon('compare','记录性能对比',comparePerformance),toolIcon('camera','截取封面',draftFrame),focusBtn);
  }else{
    if(itch&&!peer)dock.append(stopItch,button('嵌入设置',()=>openPane('嵌入'),{kind:'channel-shortcut'}));
    if(nativeChannel&&!peer){
      const desktop=bili&&view.device==='desktop';
      const shortcut=button(red?'检查权限':dy?'场景与安全区':desktop?'查看容器':'视频联动',()=>openPane(red?'权限':dy?'场景':desktop?'容器':'视频'),{kind:'channel-shortcut'});
      shortcut.prepend(studioIcon(red?'check':dy?'safe':desktop?'monitor':'playback'));
      dock.append(shortcut,el('i',{class:'dock-rule'}));
    }
    dock.append(button('重载',reload,{image:'reload'}),toolIcon('copy','复制诊断',copyReport),toolIcon('camera','截取封面',draftFrame),focusBtn);
  }
  dock.append(button('扫码试玩',async()=>{
    shareCode=await call('share',{variant:id},{timeout:150000});shareDismissed='';shareContext=peer?'compare':id;await load();
    document.querySelector('.sec-share')?.scrollIntoView({behavior:'smooth',block:'nearest'});
  },{image:'phone'}));
  {
    const qr=dock.lastElementChild;
    qr.dataset.tool='qr';
    qr.title='扫码试玩';qr.setAttribute('aria-label','扫码试玩');qr.replaceChildren(icon('phone'));
    root.updateCheck=()=>{if(p.pane==='自检')showPane();};
  }
  if(!tap&&!nativeChannel)dock.querySelector('[data-tool="camera"]')?.remove();
  if(!peer){
    const extras=el('div',{id:'play-extras',popover:'auto','aria-label':'更多试玩工具'});
    const trigger=el('button',{popovertarget:extras.id,title:'更多试玩工具','aria-label':'更多试玩工具'},'•••');
    for(const btn of [...dock.querySelectorAll('.studio-icon')]){
      const title=btn.getAttribute('aria-label');
      if(btn===audio||btn.dataset.tool==='hub'||btn===focusBtn)continue;
      btn.append(el('span',{},title));
      extras.append(btn);
    }
    const qr=dock.querySelector('[data-tool="qr"]');
    qr.append(el('span',{},'扫码试玩'));
    extras.prepend(qr);
    extras.addEventListener('click',e=>{if(e.target.closest('button'))extras.hidePopover();});
    extras.addEventListener('beforetoggle',e=>{
      if(e.newState!=='open')return;
      const {left,top,bottom}=trigger.getBoundingClientRect();
      extras.style.left=Math.max(6,Math.min(innerWidth-182,left-76))+'px';
      extras.style.bottom=top>217?innerHeight-top+7+'px':'auto';
      extras.style.top=top>217?'auto':bottom+6+'px';
    });
    dock.append(trigger,extras);
  }
  const release=attachRelease(root,null,id,game.key);
  root.applyPrefs=k=>{
    if(peer)p[k]=trialPrefs[k];
    if(k==='drawer'){if(p.drawer){refresh();requestAnimationFrame(syncTabIndicator);}return;}
    for(const r of records) {
      if(!tap||k==='rail')fit(r);
      if(tap)sendTo(r,k==='safe'?'setSafe':'setRail',{on:p[k]});
      if(k==='safe'&&p.pane===windowPane&&active===r)showPane();
    }
  };
  focus(active);
  syncPanel();
  root.dispose=()=>{release();clearTimeout(timer);removeEventListener('keydown',escape);observer.disconnect();tabObserver.disconnect();for(const r of records){r.stopDrag?.();r.takePicture?.(true);r.frame.receiveTrial=null;}};
  if(!peer)disposeTrial=()=>{if(sdk)p.pendingHub=false;root.dispose();disposeTrial=()=>{};};
  return root;
}

function releaseLabel(p) {
  if(!p)return '选平台发布';
  if(p.next?.kind==='red')return p.next.label;
  if(p.next?.kind==='action')return p.next.step==='preview'?'上传预览':p.next.label;
  if(p.tone==='done')return '发布结果';
  if(p.tone==='busy')return '发布进度';
  if(p.next?.kind==='export')return p.alternate?'上传或导出':'导出 ZIP';
  if(p.next?.kind==='build')return '打包发布';
  return p.id==='xiaohongshu'?'发布到小红书':'发布到 '+(p.id==='taptap'?'Play':p.name);
}

function attachRelease(root,dock,variant,gameKey) {
  const sheet=el('dialog',{class:'release-sheet','aria-label':'试玩后发布'});
  const body=el('div',{class:'release-body'});
  const close=button('继续试玩',()=>sheet.close());
  const more=button('作品设置与记录',()=>{
    sheet.close();
    go('publish',{platform:target});
  },{kind:'link'});
  sheet.dataset.owner=root.id||'release';
  const sheetHost=$('work')||document.body;
  for(const old of sheetHost.querySelectorAll(':scope > dialog.release-sheet')){
    if(old.dataset.owner===sheet.dataset.owner||!document.getElementById(old.dataset.owner)){if(old.open)old.close();old.remove();}
  }
  sheet.append(body,el('footer',{},more,close));
  sheetHost.append(sheet);
  sheet.addEventListener('click',e=>{if(e.target===sheet)sheet.close();});
  const platform=variant==='original'?null:variant;
  let target=platform,busy=false,stamp='',message='';
  const valid=()=>root.isConnected && state.game?.key===gameKey;
  const shortcut=dock && button('发布',()=>choose(platform),{kind:'release-trigger',image:'send'});
  if(shortcut)dock.append(shortcut);
  function sync() {
    if(!valid())return;
    if(!dock && root.id==='trial' && view.tab==='play')syncTopPublish(trialPrefs.compare?'compare':variant);
    if(shortcut){
      const current=platform && platformOf(platform);
      const title=releaseLabel(current);
      if(shortcut.textContent!==title)shortcut.replaceChildren(icon('send'),title);
      const hint=current?current.name+' · '+current.headline:'选择要发布的版本';
      if(shortcut.title!==hint)shortcut.title=hint;
    }
    if(!sheet.open)return;
    close.textContent=view.tab==='play'?'继续试玩':'关闭';
    const p=target&&platformOf(target);
    if(p)sheet.dataset.side=p.id; else delete sheet.dataset.side;
    const loginFlow=p&&typeof loginFlows!=='undefined'?loginFlows.get(p.id)||null:null;
    const next=JSON.stringify([p||state.platforms.map(x=>[x.headline,x.tone]),message,busy,loginFlow]);
    if(next===stamp)return;
    stamp=next;
    more.hidden=!p;
    more.disabled=busy;
    const head=el('header',{},el('h2',{},p?[platformMark(p.id),p.name]:'选择发布平台'),el('small',{},state.game.title));
    if(!p){
      body.replaceChildren(head,...state.platforms.map(item=>el('button',{class:'release-option',onclick:()=>attempt(null,()=>choose(item.id))},
        platformMark(item.id),el('strong',{},item.name),el('small',{},item.headline),studioIcon('arrow'))));
      return;
    }
    const nextStep=p.next?.step;
    const note=nextStep==='publish'?(p.id==='douyin'?'确认真机预览无误后打开发布页投稿。单个作品仅可投稿一次，投稿后不可覆盖更新。':'确认后会直接公开，所有人都能玩。'):nextStep==='upload'&&p.id==='douyin'?'先上传调试包并生成抖音 App 真机预览码，确认效果后再打开投稿页。':nextStep==='preview'?'先上传到 B 站生成预览链接，看过后再单独送审。':
      nextStep==='submit'?'确认预览效果后再提交审核。':nextStep==='export'?(p.id==='douyin'?'导出压缩包后，前往抖音小站门户手动上传、预览并投稿。':'导出后在小红书后台导入 ZIP。'+(p.alternate?'也可以直接上传，随后到后台提交。':'')):'';
    const errors=p.issues.filter(i=>i.level==='error');
    const facts=[p.account,p.build&&sizeText(p.build.bytes),p.workId&&(p.id==='douyin'?'任务 ':'作品 ')+p.workId].filter(Boolean);
    const actions=busy?[]:platformActions(p,run,gameKey);
    const loginPanel=typeof oauthLoginBox==='function'?oauthLoginBox(p):'';
    const statusTone=loginFlow?.state==='blocked'?'warn':p.tone;
    const statusTitle=message||(loginFlow?.state==='blocked'?'账号还没开通':p.headline);
    const statusDetail=(loginFlow?.state==='blocked'||loginFlow?.state==='pending')?'':p.detail;
    body.replaceChildren(head,el('div',{class:'release-status','aria-live':'polite'},
      el('h3',{},el('i',{class:'lamp '+statusTone}),statusTitle),
      statusDetail?el('p',{},statusDetail):'',facts.length?el('small',{},facts.join(' · ')):''),
      loginPanel,
      note?el('p',{class:'release-note'},note):'',
      channelArt[p.id]?el('p',{class:'release-note'},p.id==='bilibili'?'另备 4∶3 封面与方形图标。本机保存后，B 站上传时会自动一并带上。':p.id==='douyin'?'另备 9∶16 竖屏封面（1080 × 1920，≤ 10 MB）。本机保存后上传新作品会自动带上。':'连接账号后可在发行台内选择图标和封面、生成试玩码并提审。'):'',
      errors.length?issueList(errors.slice(0,3)):'',
      actions.length?el('div',{class:'actions'},...actions):'',
      !busy?button('换个平台',()=>choose(null),{kind:'link'}):'');
  }
  function show() {
    if(!sheet.open)sheet.showModal();
    sync();
  }
  async function run(work, actionKind = '') {
    if(busy||!valid())return;
    busy=true;
    const kind=actionKind||platformOf(target)?.next?.kind;
    message=kind==='export'?'正在导出 ZIP…':kind==='build'?'正在打包并检查…':kind==='install'?'正在安装官方工具…':kind==='upgrade'?'正在升级官方工具…':'正在处理…';
    sync();
    try {
      await work();
      message='';
    } catch(err) {
      message=err.code==='CANCELLED'?'':err.message;
    } finally {
      await load();
      busy=false;
      if(valid()){stamp='';sync();}
    }
  }
  async function choose(id,act=true) {
    if(!valid()||busy)return;
    target=id;message='';stamp='';
    const p=id&&platformOf(id);
    if(id==='xiaohongshu'&&p?.next?.kind==='red'){if(sheet.open)sheet.close();return openRedPublish(gameKey);}
    show();
    if(!act)return;
    if(p?.next?.kind==='action' && p.tone==='ready'){
      await run(()=>call('publish',{platform:id,step:p.next.step,gameKey},{timeout:180000}));
    }else if(p?.next?.kind==='build'){
      await run(()=>call('build',{platform:id,gameKey},{timeout:150000}));
    }
  }
  root.openRelease=choose;
  root.syncRelease=sync;
  return ()=>{if(sheet.open)sheet.close();sheet.remove();};
}
