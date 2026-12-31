'use strict';
const channelArt={
  bilibili:{cover:[1200,900],icon:[500,500],url:'https://www.bilibili.com/toy/publish'},
  xiaohongshu:{cover:[900,1200],icon:[500,500],url:'https://creator.xiaohongshu.com/new/red-app'},
  douyin:{cover:[1080,1920],pc_cover:[1920,1080],icon:[500,500],url:'https://creator.douyin.com/doubridge',coverOnly:true}
};
function centerCrop(sw,sh,w,h,offset=50){
  const scale=Math.max(w/sw,h/sh);
  const width=Math.min(sw,w/scale),height=Math.min(sh,h/scale);
  return [(sw-width)*offset/100,(sh-height)*offset/100,width,height];
}
function inspectArtwork(source,label){
  const image=source?.querySelector('img,canvas');
  if(!image)return toast('画面还没准备好，请稍后再试。');
  const src=image.tagName==='CANVAS'?image.toDataURL():image.src;
  const ratio=source.clientWidth/Math.max(1,source.clientHeight);
  const dialog=el('dialog',{style:'--preview-width:min(78vw,620px,'+ratio*72+'dvh)',class:'preview-artwork','aria-label':label},
    groupTitle(label,toolIcon('close','关闭预览',()=>dialog.close())),
    el('img',{src,alt:label,style:'aspect-ratio:'+ratio+';object-position:'+getComputedStyle(image).objectPosition}));
  dialog.addEventListener('click',e=>{if(e.target===dialog)dialog.close();});
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  $('work').append(dialog);
  dialog.showModal();
}
function channelMaterials(id,game,screen,refresh){
  const spec=channelArt[id],bili=id==='bilibili',dy=id==='douyin';
  const request=values=>call('materials',{platform:id,gameKey:game.key,...values});
  let saved,loading,kind='cover',scene='note',crop,example;
  const valid=()=>state.game?.key===game.key;
  async function choose(data,slot){
    if(!data)return;
    if(crop)return toast('请先保存或取消当前裁剪。');
    if(data instanceof File && (!/^image\/(png|jpeg)$/.test(data.type)||data.size>(bili?16:slot==='icon'?5:10)*1024*1024))throw new Error('请按大小提示选择 JPG 或 PNG 文件。');
    const img=new Image();
    img.src=typeof data==='string'?data:URL.createObjectURL(data);
    try{await img.decode();}finally{if(typeof data!=='string')URL.revokeObjectURL(img.src);}
    if(!valid())return;
    kind=slot;
    if(slot==='cover'&&scene==='entry')scene='note';
    crop={img,offset:50};
    refresh();
  }
  async function snap(slot=kind){
    const r=screen(),src=await capture(r.frame);
    if(!src||!r.frame.isConnected)throw new Error('未捕获到画布，请从本机选图。');
    await choose(src,slot);
  }
  function render(){
    const panel=el('div',{class:'channel-art'});
    if(!saved){
      panel.append(miniText('正在读取本机素材…'));
      loading ||= request({}).catch(err=>{loading=null;throw err;});
      loading.then(data=>{saved=data;if(panel.isConnected&&valid())refresh();},err=>{
        panel.replaceChildren(miniText(err.message),trialBtn('重新读取',refresh));
      });
      return [panel];
    }
    const [w,h]=spec[kind],title=kind==='icon'?'图标':kind==='pc_cover'?'PC 横版封面':'封面';
    const select=slot=>{
      if(crop)return toast('请先保存或取消当前裁剪。');
      if(kind===slot)return;
      kind=slot;
      if(!bili&&scene==='entry'&&slot==='cover')scene='note';
      refresh();
    };
    const element=(slot,cls)=>{
      const box=el('div',{class:cls,'data-art':slot});
      if(!crop){
        box.setAttribute('role','button');
        box.tabIndex=0;
        box.title=slot==='cover'?'选择封面':slot==='pc_cover'?'选择 PC 横版封面':'选择图标';
        box.setAttribute('aria-label',box.title);
        box.onclick=()=>select(slot);
        box.onkeydown=e=>{if(['Enter',' '].includes(e.key)){e.preventDefault();select(slot);}};
      }
      if(saved[slot])box.append(el('img',{src:saved[slot],alt:slot==='cover'?'本机封面':slot==='pc_cover'?'本机 PC 封面':'本机图标'}));
      else if(slot==='icon')box.append(el('b',{},Array.from(game.title)[0]||'✦'));
      else {
        box.append(el('b',{},game.title));
        const show=src=>{
          if(!src||!box.isConnected||box.querySelector('canvas'))return;
          box.replaceChildren(el('img',{src,alt:'试玩画面示意'}));
          panel.querySelector('.material-cover')?.replaceChildren(el('img',{src,alt:'试玩画面示意'}));
        };
        if(example)box.replaceChildren(el('img',{src:example,alt:'试玩画面示意'}));
        else screen().previewPicture().then(src=>{if(src){example=src;show(src);}}).catch(()=>{});
      }
      return box;
    };
    const iconBox=element('icon','channel-icon');
    const cover=element('cover','channel-poster');
    const pcCover=dy?element('pc_cover','channel-poster'):null;
    const activeCover=dy&&kind==='pc_cover'?pcCover:cover;
    const caption=crop?'裁剪中':kind==='icon'?(saved.icon?'本机图标':'图标示意'):kind==='pc_cover'?(saved.pc_cover?'本机 PC 封面':'试玩画面示意'):saved.cover?'本机封面':'试玩画面示意';
    const sceneSwitch=segmented([['note','图文笔记'],['profile','个人页作品'],['entry','挂载入口']],scene,next=>{if(next==='entry'&&crop&&kind==='cover')return toast('请先保存或取消当前封面裁剪。');scene=next;if(next==='entry')kind='icon';refresh();},'展示场景');
    const miniSvg=(d,fill='none')=>svg('svg',{viewBox:'0 0 20 20',width:13,height:13,'aria-hidden':'true',fill,stroke:'currentColor','stroke-width':1.6,'stroke-linecap':'round','stroke-linejoin':'round'},svg('path',{d}));
    const card=bili?el('div',{class:'toy-post'},
      el('div',{class:'bili-dyn-head'},
        el('span',{class:'bili-dyn-av'},Array.from(game.title)[0]||'B'),
        el('div',{class:'bili-dyn-meta'},el('b',{},game.title),miniText('互动作品 · 4∶3 动态封面')),
        el('span',{class:'bili-dyn-tag'},'Toy')),
      cover,
      el('div',{class:'bili-dyn-foot'},iconBox,el('div',{class:'bili-dyn-meta'},el('b',{},game.title),miniText('哔哩哔哩 · 点开即玩')),el('span',{class:'grow'}),el('span',{class:'channel-link'},'打开 Toy')),
      el('div',{class:'bili-dyn-actions'},
        el('span',{},miniSvg('M13 5l4 4-4 4M17 9H9a5 5 0 0 0-5 5v1'),'转发'),
        el('span',{},miniSvg('M4 5h12v8.5H9.5L6 16.5v-3H4z'),'评论'),
        el('span',{class:'bili-like'},miniSvg('M7 9.5v7H4v-7zm3 0l2.2-5a1.4 1.4 0 0 1 2.5.8V8.5h3a1.4 1.4 0 0 1 1.3 1.8l-1.2 4.8a1.5 1.5 0 0 1-1.4 1.4H10z'),'点赞'))):
      dy?el('div',{class:'douyin-scene'},activeCover,row(el('div',{},el('b',{},game.title),miniText((kind==='pc_cover'?'16∶9 PC 横版封面 · ':'9∶16 竖屏封面 · ')+Array.from(game.title).length+'/30 字')),el('span',{class:'grow'}),el('span',{class:'channel-link'},'进入详情'))):
      scene==='entry'?el('div',{class:'note-entry'},row(iconBox,el('div',{},el('b',{},game.title),miniText('小工具')),el('span',{class:'grow'}),el('span',{class:'channel-link'},'使用'))):
      el('div',{class:'red-scene '+scene},cover,scene==='note'?el('div',{class:'xhs-note-body'},
        el('div',{class:'xhs-note-title'},game.title),
        el('div',{class:'xhs-attach-bar'},iconBox,el('div',{class:'xhs-attach-meta'},el('b',{},game.title),miniText('小工具 · 点开即玩')),el('span',{class:'xhs-attach-cta'},'去体验')),
        el('div',{class:'xhs-note-foot'},el('span',{},'图文笔记展示'),el('span',{class:'xhs-heart-stat'},miniSvg('M10 16.5l-5.6-5.4a3.6 3.6 0 0 1 5.1-5.1l.5.5.5-.5a3.6 3.6 0 1 1 5.1 5.1z'),'收藏'))):el('b',{},game.title));
    const enlarge=toolIcon('focus','放大预览',()=>inspectArtwork(kind==='icon'?iconBox:activeCover,game.title+' · '+title+(crop?'裁剪预览':saved[kind]?'':'示意')));
    if(kind==='icon'&&!saved.icon&&!crop)enlarge.hidden=true;
    panel.append(groupTitle(bili?'动态卡片示意':dy?'抖音小站封面示意':'小工具展示示意',miniText(caption),enlarge));
    if(!bili&&!dy)panel.append(sceneSwitch);
    panel.append(bili||dy?card:el('div',{class:'note-stage'},card));
    if(!bili&&!dy&&scene==='profile')panel.append(row(iconBox,miniText('小工具图标')));
    const targets=el('div',{class:'material-list',role:'group','aria-label':'本机素材'});
    for(const slot of (dy?['cover','pc_cover']:['cover','icon'])){
      const url=saved[slot]||(slot==='cover'||slot==='pc_cover'?example:null);
      const name=slot==='cover'?(dy?'竖屏封面':'封面'):slot==='pc_cover'?'PC 横版封面':'图标';
      const ratio=slot==='icon'?'1∶1':slot==='pc_cover'?'16∶9':bili?'4∶3':dy?'9∶16':'3∶4';
      targets.append(el('button',{'aria-pressed':String(kind===slot),onclick:()=>select(slot),disabled:!!crop},
        el('span',{class:'material-thumb material-'+slot},url?el('img',{src:url,alt:saved[slot]?'':'试玩画面示意'}):slot==='icon'?Array.from(game.title)[0]:studioIcon('camera')),
        el('span',{class:'material-name'},el('b',{},name+' · '+ratio),miniText((bili?'建议 ':'导出 ')+spec[slot].join(' × ')+' px')),
        el('span',{class:'grow'}),miniText(kind===slot&&crop?'裁剪中':saved[slot]?'已保存':'待设置'),el('i')));
    }
    panel.append(groupTitle('发布素材',miniText(dy?'CLI 上传可自动附带':'仅本机')),targets);
    if(crop){
      const edit=crop;
      const canvas=el('canvas',{width:w,height:h});
      (kind==='icon'?iconBox:activeCover).replaceChildren(canvas);
      const draw=()=>canvas.getContext('2d').drawImage(edit.img,...centerCrop(edit.img.naturalWidth,edit.img.naturalHeight,w,h,edit.offset),0,0,w,h);
      draw();
      panel.append(el('label',{class:'slider-row'},'取景',el('input',{type:'range',min:0,max:100,value:edit.offset,'aria-label':'调整取景',oninput:e=>{edit.offset=Number(e.target.value);draw();}})),
        row(button('保存'+title,async()=>{
          const slot=kind;
          const limit=dy?3900000:1950000;
          let src=canvas.toDataURL('image/jpeg',.91);
          for(const q of [.84,.76,.66]){
            if(src.length<=limit)break;
            src=canvas.toDataURL('image/jpeg',q);
          }
          await request({kind:slot,image:src});
          saved[slot]=src;
          if(crop===edit)crop=null;
          if(valid())refresh();
        },{kind:'primary'}),trialBtn('取消',()=>{crop=null;refresh();})));
    }else{
      const slot=kind;
      const picker=el('input',{type:'file',hidden:true,accept:'image/png,image/jpeg',onchange:e=>attempt(null,()=>choose(e.target.files[0],slot))});
      panel.append(miniText('JPG / PNG · '+(bili?'本机选图上限 16 MB':slot==='icon'?'图标上限 5 MB':'封面上限 10 MB')),picker,
        row(button('截取画面',()=>snap(slot),{image:'camera'}),button('从本机选图',()=>picker.click(),{image:'folder'})));
    }
    if(saved.cover||saved.icon||saved.pc_cover)panel.append(button('打开素材文件夹',()=>request({reveal:true}),{image:'folder'}));
    panel.append(miniText(dy?'本机保存后，CLI 上传自动附带 --cover / --pc-cover；手动上传时也可直接从文件夹选用。':'素材只保存在本机，需到平台后台上传。'),
      row(el('a',{href:spec.url,rel:'noopener noreferrer'},bili?'Toy 发布平台 ↗':dy?'抖音小站门户 ↗':'小红书创作服务平台 ↗'),el('span',{class:'grow'}),trialBtn('让 Cindy 制作素材草稿',()=>askCindy(id,'cover'))));
    return [panel];
  }
  let previewLoading=null;
  function refreshPreview(){
    if(example||saved?.cover||previewLoading||!valid())return;
    previewLoading=screen()?.previewPicture?.().then(src=>{
      previewLoading=null;
      if(src&&!example&&valid()){example=src;refresh();}
    },()=>{previewLoading=null;});
  }
  return {render,snap,art:()=>saved,refreshPreview};
}

function channelLinks(id){
  const links=id==='bilibili'?[['Toy 发布平台',channelArt[id].url],['开发者 FAQ','https://www.bilibili.com/opus/1241171666570051585'],['SDK 和 CLI','https://www.bilibili.com/toy/publish/sdk']]:
    id==='douyin'?[['抖音小站门户',channelArt[id].url],['CLI 安装指南','https://creator.douyin.com/doubridge/interact_bridge_cli/install.md'],['使用手册','https://creator.douyin.com/doubridge/portal/guide'],['资格申请问卷','https://wj.toutiao.com/q/v2/7714997696545046591/tq44Q4V1/414b/#/']]:
    [['创作服务平台',channelArt[id].url],['窗口规范','https://miniapp-sandbox.xiaohongshu.com/minitool/guide/docs/platform-api-window-info'],['权限公告','https://miniapp-sandbox.xiaohongshu.com/minitool/guide/docs/notice-permission-check']];
  return el('nav',{class:'channel-links','aria-label':'平台资料'},...links.map(([name,href])=>el('a',{href,rel:'noopener noreferrer'},name+' ↗')));
}
function channelGuide(id){
  const docs='https://miniapp-sandbox.xiaohongshu.com/minitool/guide/docs/';
  return (id==='bilibili'?[
    ['动态与图标','Toy 发布页使用 4∶3 横版封面，建议 1200 × 900。图标单独准备，建议 500 × 500。本机素材需要另行上传。'],
    ['普通与沉浸','普通模式预留顶栏和互动栏。沉浸模式默认隐藏评论栏，顶栏悬浮，底部仍要避开系统手势区。[开发者 FAQ](https://www.bilibili.com/opus/1241171666570051585) 边看边玩模式把游戏放到视频下方。尺寸按发布平台预览估算。'],
    ['自检与资源路径','入口 index.html 解压后上限 1 MiB，常规作品按 50 MB 检查。使用相对路径，核对外部请求域名与授权清单。静态匹配可能包含未使用的地址。[Toy 预检清单](https://github.com/bilibili/toy/blob/main/skills/toy/references/content-checklist.md)'],
    ['性能与日志','普通、沉浸和视频半屏分别测一次。比较游戏视口和安全区，拖动视频进度后到日志筛选「视频」。帧率与堆内存来自本机浏览器，需在 App 复测。'],
    ['版本与预览','先生成预览，再在 App 检查旋转和前后台恢复。版本页只把当前包与当前设置的回执用作试玩入口。送审后的实际状态看 [Toy 发布平台](https://www.bilibili.com/toy/publish)。'],
    ['发布与审核','核对访问范围，再上传预览。公开发布会生成关联动态。密码访问可在「版本」导出 Toy ZIP，前往官方后台设置。工作台只保存本机导出记录。'],
    ['官方工具','[Toy 开源工作台与 CLI](https://github.com/bilibili/toy) 提供作品管理、预览、审核和数据工具。']
  ]:id==='douyin'?[
    ['Feed 与详情双场景','抖音小站互动内容支持在 Feed 推荐流里直接点玩，再点击进入详情页继续完整局。通过 dy.onLifecycleChange() 响应 scene（feed / detail）和前后台变化，并用 dy.deferFeedReady() 上报首屏就绪。'],
    ['安全区与右侧避让','调用 dy.watchSafeArea() 避开 Feed 顶部栏、底部文案区与右侧赞藏评转热区；详情页右侧需留出 ≥ 44pt 空白防止触发「左滑进主页」。尺寸为本机估算，提交前请在真机复测。'],
    ['9∶16 竖屏封面','抖音小站要求 9∶16 竖屏封面（推荐 1080 × 1920，JPG/PNG，≤ 10 MB）。在「小站」页保存封面后，上传新作品时会自动带上封面。'],
    ['离线包与云存档','最终压缩包须小于 50 MB、解压 ≤ 256 MiB、文件数 ≤ 10,000，素材全部本地离线无外链，避免文本输入框。云存档用 dy.loadArchive() / dy.saveArchive()，单份上限 500 KB，先读档再保存。'],
    ['上传、真机扫码与一次性投稿','官方工具为 douyin-interact-bridge-cli。上传调试包后，可在「版本」查看云端处理进度并生成二维码，用抖音 App（41.6.0 及以上）扫码真机验收，确认无误后再去投稿。每个作品仅可投稿一次，投稿后不可覆盖更新。'],
    ['白名单资格与导出兜底','若账号尚未开通使用资格（40380），请先填写 [资格申请问卷](https://wj.toutiao.com/q/v2/7714997696545046591/tq44Q4V1/414b/#/)；未装工具或未开通前，可随时导出压缩包前往 [抖音小站门户](https://creator.douyin.com/doubridge) 手动上传。']
  ]:[
    ['笔记与个人页','封面按 3∶4 裁剪。工作台默认导出 900 × 1200 像素的封面和 500 × 500 像素的图标。图文笔记、个人页与挂载入口均为本地示意。预览时检查主要内容是否清楚，进入后主要操作能否直接触达。[全屏笔记体验]('+docs+'fullscreen-experience)'],
    ['授权与降级','自 2026 年 12 月 22 日起，调用上传时未勾选的权限会被拦截。对照「权限」中的文件与方法，逐项确认实际使用的相机、麦克风、头像昵称等权限。[权限公告]('+docs+'notice-permission-check) 用户拒绝授权时，仍要允许使用不依赖该能力的部分。[平台接口清单]('+docs+'platform-api-list)'],
    ['榜单与好友榜','公开榜单和好友榜独立。好友榜由客户端显示，接口不返回好友列表。当前工作台仅模拟公开榜单的单人最高分。[好友榜文档]('+docs+'platform-api-friend-rank)'],
    ['性能预算与降级','ZIP 建议 ≤ 2 MiB。单个文本超过 2 MiB 或文本合计超过 5 MiB 时要检查解析开销。单条 Base64 解码超过 100 KiB 建议外置，超过 1 MiB 需拆分。WebGL 先以 30 FPS 为目标，低档可降至 24–30 FPS。[官方性能预算]('+docs+'performance-budget)'],
    ['窗口与日志','先在全屏核对胶囊避让，再切半屏观察可用高度。在日志筛选窗口、权限和存储。模拟授权只覆盖部分接口，平台权限以真机调用为准。[窗口接口]('+docs+'platform-api-window-info)'],
    ['版本与真机复测','版本页对照 ZIP 的内容编号和导出时间。上传预检不会正式提审。用同一份包在官方模拟器、iOS 和 Android 复测首屏、离线、拒绝授权和前后台切换，再回发行台点击「提交审核」。'],
    ['离线验收','ZIP 根目录放 index.html。压缩包最多 10 MiB，解压最多 30 MiB，最多 2000 个条目。请在官方模拟器和真机验收同一份 ZIP。[打包与验收]('+docs+'h5-zip)']
  ]).map(([title,body])=>({title,body}));
}

function channelCover(platform,game){
  const box=el('span',{class:'listing-art '+platform},el('b',{},Array.from(game.title)[0]||'✦'));
  let hasSaved=false;
  if(game.thumb){
    if(!pictures.has(game.thumb))pictures.set(game.thumb,call('image',{id:game.thumb}).then(r=>r.image));
    pictures.get(game.thumb).then(src=>{
      if(!hasSaved&&src&&box.isConnected)box.replaceChildren(el('img',{src,alt:game.title}));
    },()=>{pictures.delete(game.thumb);});
  }else{
    $('trial')?.previewPicture?.().then(src=>{
      if(!hasSaved&&src&&box.isConnected)box.replaceChildren(el('img',{src,alt:'试玩画面示意'}));
    }).catch(()=>{});
  }
  call('materials',{platform,gameKey:game.key}).then(art=>{
    if(art.cover&&box.isConnected){hasSaved=true;box.replaceChildren(el('img',{src:art.cover,alt:'当前平台本机封面'}));}
  }).catch(()=>{box.title='未能读取本机素材';});
  return box;
}
