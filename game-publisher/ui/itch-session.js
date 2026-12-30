const $=id=>document.getElementById(id);
let app, model={}, timer, disposed=false, busy=false, url='', watching=0;
$('game').textContent=config.title;
$('project').value=config.project;
$('channel').value=config.channel;
$('version').value=config.version;
$('title').textContent=config.status?'itch.io 频道进度':'发布到 itch.io';
for(const id of ['versionField','create','draft'])$(id).hidden=config.status;
const notify=(text,error=false)=>{ $('notice').textContent=text; $('notice').dataset.error=String(error); };
const link=url=>app.openLink({url}).then(r=>{if(r?.isError)throw new Error('无法打开官网，请重试。');});
function dest(){return {project:$('project').value.trim(),channel:$('channel').value.trim(),version:$('version').value.trim()};}
async function call(action,extra={}){
  const write=!['state','status'].includes(action);
  const ms=write?1800000:90000;
  const r=await app.callServerTool({name:write?'itch_session_action':'itch_session_read',
    arguments:{gameKey:config.gameKey,flow:config.flow,action,...extra}},{timeout:ms,maxTotalTimeout:ms});
  if(r.isError || !r._meta?.data)throw new Error(r.content?.[0]?.text||'未收到回执，请先刷新核对。');
  return r._meta.data;
}
function show(title,detail,page){
  $('record').hidden=false;
  $('result').textContent=title;
  $('detail').textContent=detail;
  url=page||'';
  $('open').hidden=!url;
}
function render(m){
  model=m;
  const {connected,authorizing,installed,last}=m;
  const unknown=last?.state==='unknown';
  $('connection').textContent=!installed?'需要安装 butler':authorizing?'等待官网授权':connected?'本机已有 butler 授权':'连接 itch.io';
  $('connection').dataset.ok=String(!!connected);
  $('hint').textContent=!installed?'安装官方工具后可直传，也可先导出 ZIP。':authorizing?'在本机浏览器同意后，这里会自动继续。':connected?'查询频道时核对权限。上传前会再次请你确认。':config.status?'请在发布卡片完成授权后刷新。':'仅首次或授权过期时需要在官网登录。';
  $('connect').hidden=config.status||connected;
  $('connect').textContent=!installed?'请 Cindy 安装':authorizing?'重新打开 ↗':'授权登录 ↗';
  $('cancel').hidden=!authorizing;
  $('form').hidden=!(connected||config.status)||(!config.status && (unknown||m.busy));
  $('export').hidden=config.status||unknown||m.busy;
  $('upload').hidden=config.status||!connected||unknown||m.busy||!!m.issues?.length;
  $('resolve').hidden=config.status||!unknown;
  if(last){
    show((last.current?'':'历史版本 · ')+(m.busy?'正在上传':last.state==='done'?'上传回执':last.state==='unknown'?'需要核对上次上传':'未上传'),
      last.dest.project+':'+last.dest.channel+' · '+(last.message||'等待 butler 返回结果。'),last.dest.url);
  }
  if(m.issues?.length)notify('打包前请处理 '+m.issues.join('、'),true);
  else if(m.loginError && !connected)notify('授权已取消或过期。可以重新连接。');
}
const guidance='首次上传后，在创作后台勾选 This file will be played in the browser，试玩后再决定是否设为 Public。';
async function status(){
  const fields=dest();
  const r=await call('status',fields);
  if(JSON.stringify(dest())!==JSON.stringify(fields))return;
  const build=r.pending||r.head;
  const label=build?'#'+build.id+(build.version?' · '+build.version:'')+' · '+build.state:'';
  const failed=/failed|broken|error/i.test(build?.state||'');
  const where=r.dest.project+':'+r.dest.channel;
  const last=model.last;
  const same=last?.dest.project===r.dest.project && last?.dest.channel===r.dest.channel;
  const waiting=same && last.state==='done' && last.buildId && last.buildId!==build?.id;
  const receipt=same && last.message && (!build || waiting || last.state!=='done')?last.message+'\n':'';
  show(failed?'构建处理失败':r.pending?'平台正在处理':waiting?'频道和上传回执尚未一致':r.head?'频道当前版本':r.exists?'频道暂无构建':'项目可访问，频道尚未创建',
    where+(label?'\n'+label:'')+'\n'+receipt+(failed?'请到后台查看错误。':r.exists||waiting?guidance:'上传时会新建这个频道。'),r.dest.url);
  if(!failed && (r.pending||waiting) && watching<12 && !model.busy){watching++;schedule(6000,true);}
  if(build)app.updateModelContext?.({content:[{type:'text',text:JSON.stringify({platform:'itch',project:r.dest.project,channel:r.dest.channel,buildId:build.id,state:failed?'failed':r.pending?'processing':'channel',visibility:'unverified'})}]}).catch(()=>{});
}
function schedule(delay,remote=false){
  clearTimeout(timer);
  if(!disposed)timer=setTimeout(()=>{
    if(busy){schedule(500,remote);return;}
    perform(()=>refresh(remote));
  },delay);
}
async function refresh(remote=false){
  clearTimeout(timer);
  const prev=model;
  const m=await call('state');
  render(m);
  if(m.authorizing || m.busy){schedule(1800);return;}
  if(prev.authorizing && m.connected)notify('已完成授权，继续核对作品。');
  if(prev.busy && m.last)notify('');
  // Reconciliation controls must always refer to the visible attempt.
  if(!config.status && m.last?.state==='unknown')return;
  if(m.connected && dest().project && (remote || prev.authorizing || prev.busy))await status();
}
async function perform(fn){
  if(disposed||busy)return;
  busy=true;
  for(const el of document.querySelectorAll('button,input'))el.disabled=true;
  try{await fn();}catch(e){notify(e.message||'未能完成，请刷新状态。',true);}
  finally{busy=false;for(const el of document.querySelectorAll('button,input'))el.disabled=false;}
}
function click(id,fn){$(id).onclick=()=>perform(async()=>{notify('');await fn();});}
click('connect',async()=>{
  if(!model.installed){
    await app.sendMessage({role:'user',content:[{type:'text',text:'请从 itch.io 官方渠道为本机安装 butler，完成后回到当前发布卡片。不要登录或上传。'}]});
    notify('安装完成后点“刷新状态”。');return;
  }
  const r=await call('login');
  try { if(r.url)await link(r.url); }
  finally { await refresh(); }
});
click('cancel',async()=>{render(await call('cancel'));clearTimeout(timer);});
click('refresh',async()=>{watching=0;if(model.installed===undefined)return connect();await refresh(true);});
click('create',()=>link('https://itch.io/game/new'));
click('dashboard',()=>link('https://itch.io/dashboard'));
click('open',()=>link(url));
click('export',async()=>{const r=await call('export');notify('ZIP 已导出到 '+r.file+'，尚未上传。');});
click('upload',async()=>{
  if(!dest().project){throw new Error('请先填入已保存的作品网址。');}
  notify('正在核对频道并运行 butler 预检…');
  await call('upload',dest());
  model.busy=true;
  notify('正在等待上传回执…');
  watching=0;
  await refresh(true);
});
for(const action of ['received','missing'])click(action,async()=>{
  await call(action,{attemptId:model.last.id});
  await refresh(true);
});
for(const id of ['project','channel','version'])$(id).oninput=()=>{watching=0;$('record').hidden=true;notify('');if(!model.busy && !model.authorizing)clearTimeout(timer);};
function theme(ctx){if(ctx?.theme)document.documentElement.style.colorScheme=ctx.theme;}
async function connect(){
  if(app)await app.close().catch(()=>{});
  disposed=false;
  app=new App({name:'游戏发行台 · itch.io',version:'0.20.0'});
  app.onhostcontextchanged=theme;
  app.onteardown=async()=>{disposed=true;clearTimeout(timer);return {};};
  await app.connect(undefined,{timeout:10000,maxTotalTimeout:10000});
  theme(app.getHostContext?.());
  await refresh(true);
}
perform(connect);
