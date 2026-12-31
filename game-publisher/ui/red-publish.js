'use strict';
// Shared by the workbench and the inline Session card. QR data is never written to settings, messages or history.
function openRedPublish(gameKey,embedded=null) {
  const game=state?.game;
  if(!game || game.key!==gameKey || document.querySelector('dialog.red-publish'))return;
  const flow=embedded?.flow||crypto.randomUUID(), head=el('h2',{},'发布到小红书');
  const body=el('div',{class:'red-body'}), notice=el('p',{class:'red-notice',role:'alert'});
  const steps=el('ol',{class:'red-steps','aria-label':'发布进度'},...['连接账号','核对资料','审核进度'].map((label,i)=>el('li',{},el('span',{},String(i+1)),label)));
  const stage=n=>Array.from(steps.children).forEach((li,i)=>{
    li.className=i===n?'active':i<n?'complete':'';
    li.firstChild.textContent=i<n?'✓':String(i+1);
    if(i===n)li.setAttribute('aria-current','step');else li.removeAttribute('aria-current');
  });
  stage(0);
  const footer=el('div',{class:'red-footer'});
  const dialog=el('dialog',{class:'red-publish','aria-label':'发布到小红书'},
    el('header',{},glyph('xiaohongshu'),head,button('关闭',()=>dialog.close(),{kind:'link'})),steps,body,notice,footer);
  if(embedded)dialog.querySelector('header').insertBefore(button('工作台',()=>request('workbench'),{kind:'link'}),dialog.querySelector('header').lastChild);
  document.body.append(dialog);
  const live=()=>!embedded?.stopped && dialog.open && state?.game?.key===gameKey;
  const request=(name,args={},timeout=135000)=>call(name,{...args,gameKey,flow},{timeout});
  const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const text=s=>el('p',{class:'red-muted'},s);
  const shortAccount=s=>/^[a-zA-Z0-9_-]{20,}$/.test(String(s||''))?`${s.slice(0,6)}…${s.slice(-5)}`:String(s||'');
  const primary=(label,fn)=>button(label,fn,{kind:'primary'});
  const show=(...nodes)=>{if(live()){notice.textContent='';body.replaceChildren(...nodes);body.scrollTop=0;footer.replaceChildren();}};
  let loginId=null, generation=0, flushDraft=async()=>{}, expiry=null;
  const cancel=()=>{const id=loginId;loginId=null;return id?request('redPoll',{loginId:id,cancel:true}).catch(()=>{}):null;};
  const watch=setInterval(()=>{
    if(!live()&&dialog.open)dialog.close();
    if(expiry && expiry.node.isConnected){
      const left=Math.max(0,Math.ceil((expiry.at-Date.now())/1000));
      expiry.node.textContent=left?'二维码 '+Math.floor(left/60)+':'+String(left%60).padStart(2,'0')+' 后过期':'二维码已过期，请重新获取';
      if(!left){expiry=null;if(embedded)loginId=null;else cancel();generation++;retry(new Error('二维码已过期，请重新连接。'));}
    }
  },500);
  dialog.addEventListener('close',()=>{
    generation++;clearInterval(watch);
    if(!embedded?.stopped){cancel();flushDraft();}
    dialog.remove();load(true);
    if(embedded&&!embedded.stopped)embedded.closed();
  },{once:true});
  if(embedded){embedded.stop=()=>{clearInterval(watch);dialog.remove();};dialog.show();}
  else dialog.showModal();
  function retry(e){
    if(!live())return;
    const portalNode=embedded
      ?button('打开小红书创作后台 ↗',()=>embedded.portal())
      :el('a',{class:'button',href:channelArt.xiaohongshu.url,rel:'noopener noreferrer'},'打开小红书创作后台 ↗');
    const exportBtn=(e.code==='WINDOWS_FCHMOD'||e.code==='NO_TOOL')
      ?button('导出合规 ZIP',async()=>{
        show(el('h3',{},'正在打包并导出小红书合规 ZIP…'),text('完成后可直接前往小红书创作服务平台手动导入。'));
        try{
          let res;
          if(embedded) res=await request('redExport',{},180000);
          else{
            await call('build',{platform:'xiaohongshu',gameKey},{timeout:150000});
            res=await call('export',{platform:'xiaohongshu',gameKey});
          }
          if(!live())return;
          show(el('div',{class:'red-result'},el('h3',{},'合规 ZIP 已导出到电脑'),text((res?.file?res.file+' · ':'')+'请在小红书创作服务平台手动导入并填资料提审。')));
          footer.append(portalNode,primary('完成',()=>dialog.close()));
          await load(true);
        }catch(err){
          if(!live())return;
          retry(err);
        }
      },{kind:e.code==='WINDOWS_FCHMOD'?'primary':''})
      :'';
    const actionNode=e.code==='NO_TOOL'
      ?primary('一键安装官方工具',async()=>{
        show(el('h3',{},'正在安装小红书官方工具…'),text('正在从 npm 官方源安装 @skillbuilder/minitool-cli，完成后会自动继续连接。'));
        try{
          if(embedded) await request('redInstall',{},240000);
          else await call('installTool',{platform:'xiaohongshu'},{timeout:240000});
          return connect(false,false,true);
        }catch(err){
          if(!live())return;
          if(err?.code==='CANCELLED')return retry(e);
          retry(err);
        }
      })
      :e.code==='WINDOWS_FCHMOD'
        ?''
        :primary('重新连接',()=>connect(false,false,true));
    show(el('h3',{},e.code==='WINDOWS_FCHMOD'?'Windows 下建议导出 ZIP 上传':'暂未连接'),text(e.message));
    footer.append(button('返回',()=>dialog.close()),portalNode,exportBtn,actionNode);
  }
  async function connect(switchAccount=false,editVersion=false,explicit=false){
    const seq=++generation;
    stage(0);
    const replaceLogin=embedded&&explicit?loginId:null;
    if(replaceLogin)loginId=null;
    expiry=null;
    await Promise.all([cancel(),flushDraft()]);
    flushDraft=async()=>{};
    if(!live()||seq!==generation)return;
    show(el('h3',{},'正在连接《'+game.title+'》'),text('首次使用需要允许管理这个项目。登录信息由小红书官方工具保管。'));
    try{
      const result=await request(embedded&&!switchAccount&&!explicit?'redResume':'redConnect',{switchAccount,loginId:replaceLogin||undefined});
      if(!live()||seq!==generation){
        if(result.loginId&&!embedded)request('redPoll',{loginId:result.loginId,cancel:true}).catch(()=>{});
        return;
      }
      if(result.consent||result.needsLogin){
        show(el('h3',{},'《'+game.title+'》'),text(result.consent?'首次发布需要允许游戏发行台管理本机这个项目。登录后可以查看账号和作品，上传前还会请你确认。':'小红书登录已失效或尚未登录。扫码后会自动继续。'));
        footer.append(primary(result.consent?'允许管理并继续':'获取登录二维码',()=>connect(false,editVersion,true)));
        return;
      }
      if(result.loginId){
        loginId=result.loginId;
        let displayed=false;
        while(live()&&seq===generation){
          const r=await request('redPoll',{loginId});
          if(!live()||seq!==generation)return;
          if(r.state==='failed'){loginId=null;throw new Error(r.error);}
          if(r.state==='ready'){loginId=null;break;}
          if(r.image&&!displayed){
            displayed=true;
            expiry={at:r.expiresAt||Date.now()+300000,node:text('等待扫码')};
            const authBtn=r.authUrl
              ?(embedded
                ?primary('无法扫码？打开小红书授权页 ↗',()=>embedded.openAuth(r.authUrl))
                :el('a',{class:'button primary',href:r.authUrl,rel:'noopener noreferrer'},'直接打开小红书授权页 ↗'))
              :'';
            const copyBtn=r.userCode&&navigator.clipboard?.writeText
              ?button('复制授权码',async()=>{await navigator.clipboard.writeText(r.userCode);notice.textContent='已复制终端授权码：'+r.userCode;})
              :'';
            show(el('div',{class:'red-qr'},el('h3',{},'用小红书 App 扫码或直接打开授权页'),
              el('img',{src:r.image,alt:'本次登录二维码'}),text('手机提示输入终端授权码时，输入下面的代码。'),
              el('strong',{},r.userCode),expiry.node,
              authBtn,
              el('div',{class:'red-qr-actions'},copyBtn,button('重新获取二维码',()=>connect(false,editVersion,true),{kind:'link'})),
              embedded?text('登录后会自动核对作品并在这条对话里跟进，无需回复。'):''));
          }
          await pause(1100);
        }
      }
      if(!live()||seq!==generation)return;
      show(el('h3',{},result.loginId?'扫码成功，正在核对账号和已有作品…':'正在核对账号和已有作品…'));
      const [form,art]=await Promise.all([request('redForm',{resumeJob:!!embedded&&!editVersion&&!switchAccount}),request('materials',{platform:'xiaohongshu'})]);
      if(!live()||seq!==generation)return;
      if(form.recover){
        stage(1);
        while(live()&&seq===generation){
          const job=await request('redResult',{formId:form.formId,attemptId:form.recover});
          if(!live()||seq!==generation)return;
          if(job.state==='running'){show(el('h3',{},job.message),text('正在继续上一次操作。'));await pause(1300);continue;}
          if(job.previewImage){
            show(el('div',{class:'red-qr'},el('h3',{},'用小红书 App 扫码试玩'),el('img',{src:job.previewImage,alt:'手机试玩码'}),text('已恢复上次试玩码，尚未提审。')));
            footer.append(primary('继续核对资料',()=>connect(false,true)));
          }else if(job.state==='done')return connect();
          else{
            show(el('h3',{},job.state==='unknown'?'需要核对结果':'未完成上传'),text(job.message));
            footer.append(button('查看小红书后台',embedded.portal),button('核对资料',()=>connect(false,true)));
          }
          return;
        }
        return;
      }
      if(!live()||seq!==generation)return;
      if(!editVersion && ((embedded?.status && form.defaults.appId)||(form.lastSubmitted && !form.draft)))return reviewStatus(form,art,form.defaults.appId);
      if(embedded?.status&&!editVersion&&!form.defaults.appId){
        stage(2);show(el('h3',{},'未找到《'+game.title+'》的提审记录'),text('请核对当前账号和游戏。'));
        footer.append(button('切换账号',()=>connect(true)),primary('核对资料',()=>renderForm(form,art)));
        return;
      }
      await renderForm(form,art);
    }catch(e){if(seq===generation){if(embedded)loginId=null;else cancel();if(e.code==='CANCELLED')dialog.close();else retry(e);}}
  }
  async function reviewStatus(f,art,appId){
    stage(2);
    show(el('h3',{},'正在向小红书查询审核进度…'));
    try{
      const r=await request('redReviewStatus',{formId:f.formId,appId});
      if(!live())return;
      const names={reviewing:'审核中',live:'已上线',approved:'审核通过，等待上线',rejected:'审核未通过',withdrawn:'已撤回',offline:'已下架',pending:'等待平台更新',different:'平台版本与提审版本不同'};
      load(true);
      const box=el('div',{class:'red-result'},el('small',{title:f.account},shortAccount(f.account)+' · '+r.appName),el('h3',{},names[r.phase]||names.pending),
        text('提审版本 '+r.version+' · 平台版本 '+(r.currentVersion||'暂未返回')),text('作品编号 '+appId));
      show(box);
      if(embedded){
        box.append(el('div',{class:'red-row'},button('查看小红书后台',embedded.portal,{kind:'link'}),button('切换账号',()=>connect(true),{kind:'link'})));
        embedded.report(r.phase,appId,r.version);
      }
      footer.append(button('刷新进度',()=>reviewStatus(f,art,appId)),
        ['reviewing','pending','approved'].includes(r.phase)?primary('完成',()=>dialog.close()):primary('准备新版本',()=>connect(false,true)));
    }catch(e){
      show(el('h3',{},'尚未取得审核进度'),text(e.message));
      footer.append(primary('重新查询',()=>connect()));
    }
  }
  async function renderForm(f,art){
    stage(1);
    const d=f.defaults||{}, draft=f.draft;
    const saved=el('small',{class:'red-saved',role:'status'},draft?'已恢复本机草稿':'');
    const field=(label,node)=>el('label',{class:'red-field'},el('span',{},label),node);
    const input=(val,max,placeholder)=>el('input',{value:val||'',maxlength:max,placeholder,type:'text'});
    const select=(opts,value)=>{
      const node=el('select',{},...opts.map(([v,t])=>el('option',{value:v},t)));
      if(opts.some(([v])=>v===value))node.value=value;
      return node;
    };
    const account=el('div',{class:'red-row red-account'},el('b',{title:f.account},shortAccount(f.account)),saved,
      d.appId?button('上次提审',async()=>{await flushDraft();return reviewStatus(f,art,d.appId);},{kind:'link'}):'',button('切换账号',()=>connect(true),{kind:'link'}));
    const apps=f.apps, existing=apps.find(a=>a.appId===(draft?.appId??d.appId));
    const sameName=apps.filter(a=>a.appName===game.title);
    const app=select([['','创建新作品'],...apps.map(a=>[a.appId,(a.appName||a.appId)+' · '+(a.version||'未知版本')+' · '+a.appId])],existing?.appId);
    const name=input(d.appName||game.title,14,'最多 14 字'), slogan=input(d.slogan,14,'用一句话介绍游戏，最多 14 字');
    const version=input('1.0.0',29,'例如 1.0.0');
    const category=select([['','选择游戏类目'],...f.categories.map(c=>[c.code,c.name])],d.category||f.categories.find(c=>c.name==='休闲玩法')?.code);
    const mode=select([['','请选择'],['free','免费'],...(f.price?[['paid','付费']]:[])]);
    const price=input('',9,f.price?'¥ '+f.price.min+' 至 '+f.price.max:'');
    price.setAttribute('aria-label','付费金额（元）');
    price.inputMode='decimal';
    const check=(label)=>{const box=el('input',{type:'checkbox'});return {box,node:el('label',{class:'red-check'},box,label)};};
    const reward=check('开启赞赏'), change=check('修改已有权限和高级能力');
    const payment=el('div',{class:'red-block'},el('div',{class:'red-price'},field('首次定价',mode),price,f.reward?reward.node:''),text('提审前请选择，发布后无法切换免费和付费。'));
    const priceChanged=()=>price.hidden=mode.value!=='paid';
    mode.onchange=priceChanged;priceChanged();
    const perms=f.permissions.map(o=>({...check(o.name),code:o.code})),abilities=f.abilities.map(o=>({...check(o.name),code:o.code}));
    const group=el('div',{class:'red-options'},...[...perms,...abilities].map(o=>o.node));
    const uncommon=el('div',{class:'red-block',hidden:true},text('未在游戏包里检测到小红书排行榜或云存储接口。勾选权限不会自动给游戏添加排行榜。'),
      button('取消排行榜和头像昵称申请',()=>{
        for(const o of [...perms,...abilities])if(o.code==='apiCloudStore')o.box.checked=false;
        uncommon.hidden=true;
      },{kind:'link'}));
    const checkGrant=()=>{uncommon.hidden=f.hits.some(x=>/头像|榜|云存储/.test(x))||![...perms,...abilities].some(o=>o.code==='apiCloudStore'&&o.box.checked);};
    group.addEventListener('change',checkGrant);
    const info=text('');
    const statusNames=['未发布','审核中','已发布','未通过','已下架'];
    const previewButton=button('手机试玩',()=>send(true));
    const submitButton=primary('提交审核',()=>send(false));
    const useExisting=button('选择同名作品',()=>{app.value=sameName[0].appId;choose();queueDraft();},{kind:'link'});
    function choose(){
      const a=apps.find(x=>x.appId===app.value);
      payment.hidden=!!a;change.node.hidden=!a;change.box.checked=false;group.hidden=!!a;
      for(const o of [...perms,...abilities])o.box.checked=false;
      checkGrant();
      const v=a?.version?.split('.');
      version.value=v?.length===3?[v[0],v[1],Number(v[2])+1].join('.'):'1.0.0';
      name.value=a?.appName||game.title;
      slogan.value=!a||a.appId===d.appId?d.slogan||'':'';
      const reviewing=a?.status===1||a?.auditStatus===1;
      submitButton.disabled=reviewing;
      submitButton.textContent=reviewing?'审核中':'提交审核';
      useExisting.hidden=Boolean(a)||sameName.length!==1;
      info.textContent=a?'当前版本 '+(a.version||'未知')+' · '+(reviewing?'审核中，暂不可重复提审':statusNames[a.status]||'待核对')+'。沿用原定价和赞赏设置。':
        sameName.length?'当前账号有同名作品，更新时请选中原作品。':d.appId?'未在当前账号找到上次提审的作品，请核对发布目标。':'';
    }
    app.onchange=choose;choose();change.box.onchange=()=>{group.hidden=!change.box.checked;if(group.hidden)uncommon.hidden=true;else checkGrant();};
    if(draft && app.value===draft.appId){
      name.value=draft.appName;slogan.value=draft.slogan;version.value=draft.version;
      if(f.categories.some(c=>c.code===draft.category))category.value=draft.category;
    }
    const pics=el('div',{class:'red-pics'});
    const pending=new Set();
    async function artwork(slot,src,img){
      pending.add(slot);
      const image=new Image();
      try{
        image.src=src;await image.decode();if(!live())return;
        const [w,h]=channelArt.xiaohongshu[slot], canvas=el('canvas',{width:w,height:h});
        const ctx=canvas.getContext('2d');
        ctx.drawImage(image,...centerCrop(image.naturalWidth,image.naturalHeight,w,h),0,0,w,h);
        const jpeg=canvas.toDataURL('image/jpeg',0.91);
        await request('materials',{platform:'xiaohongshu',kind:slot,image:jpeg});
        art[slot]=jpeg; img.src=jpeg;img.hidden=false;
      }finally{pending.delete(slot);}
    }
    for(const [slot,title] of [['icon','图标 1∶1'],['cover','封面 3∶4']]){
      const img=el('img',{alt:title}), file=el('input',{type:'file',hidden:true,accept:'image/png,image/jpeg,image/webp'});
      if(art[slot])img.src=art[slot];
      else if(game.thumb){
        try{const r=await request('image',{id:game.thumb});await artwork(slot,r.image,img);}catch{/* choose manually */}
      }
      const pick=button(title,()=>file.click(),{kind:'link',title:'更换'+title});
      img.hidden=!art[slot];
      img.onclick=()=>file.click();
      file.onchange=async()=>{
        const selected=file.files[0];
        if(!selected||pending.has(slot))return;
        if(selected.size>10*1024*1024){notice.textContent='图片过大，请选择 10 MB 以内的图片。';return;}
        const url=URL.createObjectURL(selected);
        pick.disabled=true;
        try{await artwork(slot,url,img);notice.textContent='';}
        catch{notice.textContent='图片处理失败，请重新选择。';}
        finally{URL.revokeObjectURL(url);pick.disabled=false;file.value='';}
      };
      pics.append(el('div',{'data-slot':slot},img,pick,file));
    }
    const selected=rows=>rows.filter(o=>o.box.checked).map(o=>o.code);
    const data=()=>({appId:app.value,appName:name.value,slogan:slogan.value,category:category.value,version:version.value,
      priceMode:mode.value,price:price.value,reward:reward.box.checked,authorizations:selected(perms),advancedAbilities:selected(abilities),changePermissions:change.box.checked});
    const form=el('div',{class:'red-form'},account,apps.length||d.appId?field('发布目标',app):'',info,useExisting,
      el('div',{class:'red-package'},pics,el('div',{class:'red-meta'},field('游戏名称',name),field('一句话简介',slogan))),
      el('div',{class:'red-cols'},field('类目',category),field('版本号',version)),payment,
      el('details',{},el('summary',{},'权限和高级能力'),text(f.hits.length?'代码中检测到 '+f.hits.join('、')+'，请按实际使用情况选择。':'新作品默认不申请额外权限。'),change.node,group),uncommon);
    let busy=false,timer,dirty=false,save=Promise.resolve();
    function queueDraft(){
      dirty=true;
      if(embedded){saved.textContent='有未保存的修改';return;}
      saved.textContent='保存中…';
      clearTimeout(timer);
      timer=setTimeout(()=>flushDraft(),450);
    }
    flushDraft=()=>{
      clearTimeout(timer);
      if(embedded||!dirty)return save;
      dirty=false;
      const {appId,appName,slogan,category,version}=data();
      save=save.then(()=>request('redDraft',{formId:f.formId,fields:{appId,appName,slogan,category,version}}))
        .then(()=>{if(!dirty)saved.textContent='资料已存本机';},()=>{saved.textContent='草稿未保存';});
      return save;
    };
    for(const node of [app,name,slogan,version,category])node.addEventListener('input',queueDraft);
    const saveButton=button('保存草稿',async()=>{
      if(pending.size||busy)return warn('正在处理，请稍候。');
      const snapshot=data();
      await request('redSave',{formId:f.formId,fields:snapshot});
      if(JSON.stringify(snapshot)===JSON.stringify(data())){dirty=false;saved.textContent='基础资料已存本机';}
    },{kind:'link'});
    const edit=()=>{stage(1);show(form);footer.replaceChildren(...(embedded?[saveButton]:[]),previewButton,submitButton);};
    const warn=(message,node)=>{notice.textContent=message;node?.focus();};
    edit();
    async function send(preview){
      if(busy||!live())return;
      if(pending.size)return warn('正在处理图片，请稍候。');
      const fields=data();
      if(!preview&&!fields.appId&&apps.some(a=>a.appName===fields.appName.trim()))return warn('当前账号已有同名作品，请选择原作品更新。',app);
      if(!fields.appName.trim()||fields.appName.trim().length>14)return warn('请填写 1 至 14 个字符的游戏名称。',name);
      if(!/^(0|[1-9]\d{0,8})(\.(0|[1-9]\d{0,8})){2}$/.test(fields.version.trim()))return warn('请填写版本号，例如 1.0.0。',version);
      if(!preview){
        if(!art.icon||!art.cover)return warn('提审前请补齐图标和封面。');
        if(!fields.slogan.trim())return warn('提审前请填写一句话简介。',slogan);
        if(!fields.category)return warn('请选择游戏类目。',category);
        if(!fields.appId&&!fields.priceMode)return warn('请选择首次定价，发布后无法切换免费和付费。',mode);
        if(!fields.appId&&fields.priceMode==='paid'&&!fields.price)return warn('请填写付费金额。',price);
      }
      busy=true;
      if(!preview)stage(2);
      queueDraft();
      const progress=el('h3',{role:'status'},'正在打包并核对作品…');
      show(progress,text('确认前不会上传游戏。'));
      try{
        await flushDraft();
        if(!live())return;
        const {attemptId}=await request('redPublish',{fields,formId:f.formId,preview},300000);
        if(!live())return;
        if(embedded)saved.textContent='基础资料已存本机';
        show(progress,text(embedded?'可重新打开这张卡片查看结果，请勿重复上传。':'关闭窗口不会中断已经确认的上传，可在发布记录查看结果。'));
        while(live()){
          const r=await request('redResult',{formId:f.formId,attemptId});
          progress.textContent=r.message;
          if(r.state==='running'){await pause(1300);continue;}
          if(r.state==='failed')throw new Error(r.message);
          if(!live())return;
          if(r.previewImage){
            show(el('div',{class:'red-qr'},el('h3',{},'用小红书 App 扫码试玩'),el('img',{src:r.previewImage,alt:'手机试玩码'}),text('《'+fields.appName+'》 v'+fields.version+' · 尚未提审')));
            footer.append(button('返回修改',edit));
            if(!submitButton.disabled)footer.append(primary('试玩完成，继续提审',()=>{edit();return send(false);}));
          }else{
            show(el('div',{class:'red-result'},el('h3',{},r.state==='done'?'已提交审核':'需要核对结果'),text(r.message)));
            if(r.state==='done')footer.append(button('查看审核进度',()=>reviewStatus(f,art,r.appId)));
            if(embedded){
              footer.append(button('查看小红书后台',embedded.portal,{kind:'link'}));
              embedded.report(r.state==='done'?'submitted':'unknown',r.appId,fields.version);
            }
            footer.append(primary('完成',()=>dialog.close()));
          }
          await load(true);break;
        }
      }catch(e){
        if(!live())return;
        if(['ACCOUNT_CHANGED','EXPIRED','NO_LOGIN'].includes(e.code))return retry(e);
        edit();
        if(e.code!=='CANCELLED'){
          const msg=String(e.message||'提交未完成，请重试。');
          if(/9003|实名认证/.test(msg)){
            const portalBtn=embedded
              ?button('打开小红书创作后台 ↗',()=>embedded.portal(),{kind:'link'})
              :el('a',{class:'button link',href:channelArt.xiaohongshu.url,rel:'noopener noreferrer'},'打开小红书创作后台 ↗');
            notice.replaceChildren(
              el('span',{},msg),
              el('div',{class:'red-row',style:'margin-top:6px;gap:8px;flex-wrap:wrap'},
                button('切换已实名账号',()=>connect(true,false,true)),
                portalBtn));
          }else{
            notice.textContent=msg;
          }
        }
      }
      finally{busy=false;}
    }
  }
  if(embedded)embedded.retry=()=>connect(false,false,true);
  connect();
}
