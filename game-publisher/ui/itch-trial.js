'use strict';

// A local model of itch.io embed options. Nothing in here changes the project on itch.io.
function itchTrial({game,root,peer,wall,current,openPane,redraw,reset,record,select}) {
  const key='gp-itch-embed/'+game.key;
  const options={mode:'embed',w:960,h:540,click:true,button:true,scroll:false,mobile:false,orientation:'any',art:true,backdrop:'game',gradient:true,tint:'#141529',columns:false};
  try {
    const saved=JSON.parse(localStorage.getItem(key));
    for(const k of Object.keys(options))if(typeof saved?.[k]===typeof options[k]){
      if(typeof options[k]==='number' && (!Number.isInteger(saved[k])||saved[k]<160||saved[k]>4096))continue;
      if(k==='mode' && !['embed','fullscreen'].includes(saved[k]))continue;
      if(k==='orientation' && !['any','landscape','portrait'].includes(saved[k]))continue;
      if(k==='backdrop'&&!['game','0','1','2','3'].includes(saved[k]))continue;
      if(k==='tint'&&!/^#[a-f0-9]{6}$/i.test(saved[k]))continue;
      options[k]=saved[k];
    }
  }catch{}
  const screens=[];
  const target=()=>platformOf('itch');
  const link=(text,href)=>el('a',{href,rel:'noopener noreferrer'},text+' ↗');
  let art='',kit=null,digest='',loading=false,problem='',serial=0;
  if(game.thumb)call('image',{id:game.thumb}).then(r=>{
    if(r.image && root.isConnected){art=r.image;redraw(false);}
  }).catch(()=>{});
  const cover=()=>kit?.images?.find(v=>v.slot===0)?.thumb;
  const title=()=>kit?.copy?.title||game.title;
  const mobile=r=>!['desktop','fit'].includes(r.d.id);
  const force=r=>mobile(r)||options.mode==='fullscreen';
  const waiting=r=>!r.started;
  const needClick=r=>force(r)||options.click;
  const actionLabel=r=>force(r)?'Launch game':'Run game';
  function source(r) {
    const url=new URL(r.itchSrc);
    url.searchParams.set('scroll',options.scroll?'1':'0');
    url.searchParams.set('layout',force(r)?'fullscreen':options.click?'embed':'autostart');
    return url.href;
  }
  function mount(r) {
    r.started=true;
    r.expanded=force(r);
    r.frame.setAttribute('scrolling',options.scroll?'yes':'no');
    r.frame.hidden=false;
    r.frame.src=source(r);
    r.fps.textContent='加载中';
  }
  function setup(r,url) {
    screens.push(r);
    r.itchSrc=url;
    r.frame.hidden=true;
    r.frame.setAttribute('allow','autoplay; fullscreen; gamepad');
    if(!needClick(r))mount(r);
    else r.fps.textContent='等待点击';
  }
  function restart(r) {
    reset(r);
    r.logs=[];
    r.started=r.expanded=false;
    r.frame.hidden=true;
    r.frame.removeAttribute('src');
    r.fps.textContent='等待点击';
    if(!needClick(r))mount(r);
  }
  function update(patch,restartGame=false) {
    Object.assign(options,patch);
    try{localStorage.setItem(key,JSON.stringify(options));}catch{}
    if(restartGame)for(const r of screens)if(!mobile(r)||'scroll' in patch)restart(r);
    redraw(true);
  }
  function launch(r) {
    if(!r.started)mount(r);
    else r.expanded=true;
    select(r);
    redraw(true);
    r.frame.focus({preventScroll:true});
    record(r,r.expanded?'itch.io · 全屏试玩':'itch.io · 页内嵌入');
  }
  function exit(r) {
    if(!r.expanded)return;
    if(force(r))restart(r);
    else r.expanded=false;
    redraw(true);
    if(r.started)r.frame.focus({preventScroll:true});
    else r.overlay.querySelector('button')?.focus({preventScroll:true});
  }
  function mode(r) {
    if(mobile(r))return '移动端 · 点击全屏';
    if(r.expanded||force(r))return '桌面 · 全屏';
    return options.click?'页内嵌入 · 点击运行':'页内嵌入 · 自动运行';
  }
  function fit(r,w,h,scale) {
    const {frame,glass,overlay}=r;
    const small=mobile(r), full=r.expanded;
    const width=full?w:force(r)?Math.min(w,920):options.w;
    const height=full?h:force(r)?Math.max(140,Math.min(h*.66,540)):options.h;
    const ratio=full?1:Math.min(1,(w-(small?24:48))/width,(h-(h<440?98:156))/height);
    const zoom=Math.max(.01,ratio);
    const left=Math.round((w-width*zoom)/2),top=Math.round((h-height*zoom)/2);
    const rect='left:'+left+'px;top:'+top+'px;width:'+Math.round(width*zoom)+'px;height:'+Math.round(height*zoom)+'px';
    r.itchSize=width+' × '+Math.round(height);
    r.size.textContent=(full||r.started?r.itchSize:w+' × '+h)+' · '+Math.round(scale*zoom*100)+'%';
    glass.dataset.layout='itch';
    glass.classList.toggle('itch-phone',small);
    glass.classList.toggle('itch-expanded',!!full);
    frame.style.cssText='width:'+width+'px;height:'+height+'px;left:'+left+'px;top:'+top+'px;transform:scale('+zoom+')';
    overlay.style.cssText='inset:0';
    overlay.replaceChildren();
    if(!full) {
      const head=el('div',{class:'itch-mast',style:'left:'+left+'px;bottom:'+(h-top+10)+'px;width:'+Math.round(width*zoom)+'px'},
        brandLogo('itch',small?22:28),el('b',{},'itch.io'),el('span',{},title()));
      const caption=small&&!options.mobile?'此游戏可能不适合移动设备，仍可尝试。':kit?.copy?.shortDescription||'HTML5';
      overlay.append(head,el('div',{class:'itch-caption'+(small&&!options.mobile?' warning':''),style:'left:'+left+'px;top:'+(top+height*zoom+10)+'px;width:'+Math.round(width*zoom)+'px'},caption));
    }
    if(!r.started) {
      const bg=options.art&&(kit?.images?.find(v=>String(v.slot)===options.backdrop)?.thumb||art||cover());
      const play=el('button',{class:'itch-start',onclick:()=>launch(r)},icon('play'),actionLabel(r));
      overlay.append(el('div',{class:'itch-splash'+(options.gradient?' shaded':''),style:rect+';--itch-tint:'+options.tint},
        bg?el('img',{src:bg,alt:''}):'',play));
    } else if(!force(r)&&(full||options.button)) {
      const label=full?'退出全屏':'全屏';
      const toggle=el('button',{class:'itch-expand','aria-label':label,title:label,style:'right:'+(w-left-width*zoom+10)+'px;bottom:'+(h-top-height*zoom+10)+'px',
        onclick:()=>{if(current()!==r)select(r);full?exit(r):launch(r);}},studioIcon(full?'exitFocus':'focus'));
      overlay.append(toggle);
    }
  }
  async function read(capture=false) {
    const stamp=target()?.digest;
    if(!stamp||peer||(!capture&&digest===stamp))return;
    const id=++serial;
    if(digest!==stamp)kit=null;
    digest=stamp;loading=true;problem='';
    if(capture)redraw(true);
    try {
      const data=await call('itchListing',{gameKey:game.key,digest:stamp,capture},{timeout:65000});
      if(id===serial && root.isConnected && stamp===target()?.digest)kit=data;
    } catch(e) {if(id===serial)problem=e.message;}
    finally {if(id===serial){loading=false;if(root.isConnected)redraw('art');}}
  }
  const toggle=(k,label,restartGame=false)=>el('label',{class:'itch-flag'},el('input',{type:'checkbox',checked:options[k],
    onchange:e=>update({[k]:e.target.checked},restartGame)}),label);
  function issues(r) {
    const found=target()?.audit||target()?.issues||[];
    return {errors:found.filter(i=>i.level==='error'),protocol:r.playProtocol||found.some(i=>i.id==='play-host')};
  }
  function alert(r) {
    const {errors,protocol}=issues(r);
    if(!errors.length&&!protocol)return '';
    return el('section',{class:'itch-alert'},el('b',{},protocol?'检测到 TapTap 启动协议':'有未解决的打包问题'),
      miniText(protocol?'itch.io 不会发送启动消息，请确认能直接操作游戏。':errors[0].detail),
      row(trialBtn('查看自检',()=>openPane('自检')),trialBtn('让 Cindy 适配',()=>askCindy('itch','adapt',target().audit))));
  }
  function embed() {
    const r=current();
    const dim=(k,name)=>el('input',{type:'number','aria-label':name,value:options[k],min:160,max:4096,step:1,onchange:e=>{
      const value=e.target.valueAsNumber;
      if(!Number.isInteger(value)||value<160||value>4096){e.target.value=options[k];toast('本机预览尺寸范围为 160–4096 px');return;}
      update({[k]:value});
    }});
    const wrong=options.orientation!=='any' && (options.orientation==='landscape')!==r.landscape;
    return [alert(r),inspectorGroup(groupTitle('当前试玩',miniText(r.started?r.itchSize:mode(r))),
      row(!r.started?button(actionLabel(r),()=>launch(r),{kind:'primary',image:'play'}):
        r.expanded?trialBtn(force(r)?'结束试玩':'退出全屏',()=>exit(r)):trialBtn('全屏',()=>launch(r)),
        mobile(r)?trialBtn('旋转设备',()=>{r.rotated=!r.rotated;redraw(true);}):'',
        wall?trialBtn('启动全部',()=>{for(const item of screens)if(!item.started)mount(item);redraw(true);}):'',
        trialBtn('页面与素材',()=>openPane('页面'))),
      miniText('仅在本机模拟，发布时请在 itch.io 后台核对相同设置。')),
      inspectorGroup(groupTitle('桌面嵌入',miniText('Embed options')),
        segmented([['embed','页内嵌入'],['fullscreen','点击全屏']],options.mode,mode=>update({mode},true),'桌面嵌入'),
        ...(options.mode==='embed'?[
          el('div',{class:'itch-dims'},dim('w','嵌入宽度'),'×',dim('h','嵌入高度'),'px'),
          toggle('click','点击后再加载',true),toggle('button','右下角全屏按钮'),
          !options.click?miniText('自动运行时，浏览器可能在首次交互前静音。'):'']:[]),
        toggle('scroll','显示滚动条',true),
        miniText('切换启动方式或滚动条会重载游戏。')),
      inspectorGroup(groupTitle('手机与平板',miniText('Mobile Friendly')),
        toggle('mobile','已针对移动端优化'),
        pickOne('屏幕方向',[['any','任意方向'],['landscape','优先横屏'],['portrait','优先竖屏']],options.orientation,orientation=>update({orientation})),
        mobile(r)&&wrong?el('small',{class:'fair'},'设备方向与首选方向不同，请旋转后再试。'):'',
        miniText('移动端始终点击后全屏。未勾选优化时会提醒玩家，仍可启动。')),
      inspectorGroup(groupTitle('启动画面'),toggle('art','显示背景图'),
        options.art&&kit?.images?.length?pickOne('背景图',[['game','游戏原图'],...kit.images.map(v=>[String(v.slot),v.slot?'截图 '+v.slot:'作品页封面'])],
          kit.images.some(v=>String(v.slot)===options.backdrop)?options.backdrop:'game',backdrop=>update({backdrop})): '',
        toggle('gradient','叠加渐变'),
        options.gradient?el('label',{class:'itch-flag'},el('input',{type:'color',value:options.tint,onchange:e=>update({tint:e.target.value})}),'渐变颜色'):''),

      ...(target()?.notes?.length?[inspectorGroup(groupTitle('副本适配'),...target().notes.map(miniText))]:[])];
  }
  function listing() {
    const copy=kit?.copy||{},shots=(kit?.images||[]).filter(x=>x.slot>0);
    const pic=cover()||art;
    const poster=el('button',{class:'itch-cover',title:'查看封面',disabled:!pic,onclick:e=>inspectArtwork(e.currentTarget,title())},pic?el('img',{src:pic,alt:title()}):brandLogo('itch',44));
    const copyBtn=(name,value)=>trialBtn(name,async()=>{
      try {await navigator.clipboard.writeText(value);toast('已复制');}
      catch {
        const text=el('textarea',{readonly:true,'aria-label':name});
        text.value=value;
        const popup=el('dialog',{class:'itch-copy'},text,trialBtn('关闭',()=>popup.close()));
        popup.onclose=()=>popup.remove();root.append(popup);popup.showModal();text.select();
      }
    });
    const images=()=>el('div',{class:'itch-shots'},...shots.map(s=>el('button',{title:'截图 '+s.slot,onclick:e=>inspectArtwork(e.currentTarget,title()+' · '+s.slot)},el('img',{src:s.thumb,alt:'截图 '+s.slot}))));
    return [inspectorGroup(groupTitle('发现页卡片',miniText(cover()?'315 ∶ 250':'封面示意')),
      el('div',{class:'itch-card'},poster,el('div',{},el('strong',{},title()),el('p',{},copy.shortDescription||''),miniText('HTML5 · Play in browser'))),
      miniText('建议封面 630 × 500 或等比例大图，另配 3–5 张不同的实机截图。')),
      inspectorGroup(groupTitle('作品页预览',miniText('HTML5')),toggle('columns','在右栏展示截图'),
        el('article',{class:'itch-detail'+(options.columns?' columns':'')},el('div',{},el('b',{},title()),el('p',{},copy.description||copy.shortDescription||'')),options.columns&&shots.length?images():''),
        !options.columns?miniText('HTML5 默认单栏，截图仍可用于发现页。'):'',
        copy.title?row(copyBtn('复制名称',copy.title),copyBtn('复制后缀',copy.slug),copyBtn('复制短简介',copy.shortDescription),copyBtn('复制详情',copy.description)):''),
      inspectorGroup(groupTitle('封面与实机截图',miniText(shots.length+' / 3')),
        shots.length?images():'',
        loading?miniText('正在读取或生成本机素材…'):row(button(shots.length?'重新取景':'生成封面与截图',()=>read(true),{image:'camera'}),trialBtn('在对话中发布',()=>askCindy('itch','itch'))),
        problem||kit?.warning?el('small',{class:'fair'},problem||kit.warning):'',
        miniText('取景使用当前平台副本。对话发布卡片可复制原图、编辑文案和打开素材文件夹。'))];
  }
  function versions() {
    const t=target(), url=/^https:\/\/[a-z0-9-]+\.itch\.io\/[a-z0-9_-]+\/?$/i.test(t.url||'')?t.url:'';
    return inspectorGroup(groupTitle('itch.io · HTML5',miniText(t.channel||'html5')),
      row(url?link('查看作品',url):link('新建作品','https://itch.io/game/new'),link('创作后台','https://itch.io/dashboard')),
      miniText('上传后请等待构建处理，勾选浏览器运行文件，核对草稿、受限或公开状态。'),
      row(trialBtn('在对话中发布',()=>askCindy('itch','itch')),trialBtn('导出 ZIP',async()=>{
        const result=await call('export',{platform:'itch',gameKey:game.key,digest:t.digest});
        await load();toast('已导出 '+auditBytes(result.bytes)+'，未上传');
      })));
  }
  function guide() {
    return [
      inspectorGroup(groupTitle('HTML5 嵌入'),miniText('使用相对路径和准确的文件名大小写。外部资源须支持 HTTPS 及跨域访问。'),
        miniText('在手势后启用音频，测试存储不可用、切后台和窗口变化。全屏在设备窗口内模拟，跨域隔离和方向锁请用草稿实测。'),
        link('官方嵌入与压缩规则','https://itch.io/docs/creators/html5')),
      inspectorGroup(groupTitle('创建项目'),miniText('选择 HTML 类型，先保存草稿。核对分类、最多 10 个相关标签、生成式 AI 使用情况和成人内容标记。'),
        link('首发指南','https://itch.io/docs/creators/getting-started'),link('主题与截图','https://itch.io/docs/creators/design'),link('内容质量','https://itch.io/docs/creators/quality-guidelines')),
      inspectorGroup(groupTitle('频道与可见性'),miniText('同一频道会更新原文件。上传、处理完成、公开和进入搜索是不同阶段。'),
        link('butler','https://itch.io/docs/butler/pushing.html'),link('访问范围','https://itch.io/docs/creators/access-control'),link('搜索收录','https://itch.io/docs/creators/getting-indexed'))];
  }
  return {setup,fit,read,waiting,mode,issues,alert,exit,restart,embed,listing,guide,versions,force};
}
