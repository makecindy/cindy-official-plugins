// Inline app adapter. Keep images in the mounted view until Save, Preview or Submit.
let app, controller;
const embedded={
  flow:state.flow,status:state.status,stopped:false,
  async portal(){await app.openLink({url:channelArt.xiaohongshu.url});},
  async openAuth(url){if(typeof url==='string'&&/^https:\/\//i.test(url))await app.openLink({url});},
  report(phase,appId,version){
    if(!app.updateModelContext||!appId)return;
    app.updateModelContext({content:[{type:'text',text:JSON.stringify({platform:'xiaohongshu',phase,appId,version})}]}).catch(()=>{});
  },
  closed(){
    const reopen=button('重新打开《'+state.game.title+'》的小红书发布卡片',()=>{
      reopen.remove();
      openRedPublish(state.game.key,embedded);
    });
    document.body.append(reopen);
  }
};
const art={};
const load=()=>{};
function el(tag,attrs,...children){
  const node=document.createElement(tag);
  for(const [k,v] of Object.entries(attrs)){
    if(v==null||v===false)continue;
    if(k==='class')node.className=v;
    else node.setAttribute(k,v===true?'':String(v));
  }
  node.append(...children.filter(v=>v!=null));
  return node;
}
function glyph(){return el('span',{class:'red-mark','aria-hidden':true},'小红书');}
function button(label,fn,opts={}){
  const node=el('button',{type:'button',class:opts.kind,title:opts.title},label);
  node.onclick=async()=>{
    if(node.disabled)return;
    node.disabled=true;
    try{await fn();}
    catch(e){
      const notice=document.querySelector('.red-notice')||document.getElementById('opening');
      if(notice)notice.textContent=e.message||'暂时无法完成，请重试。';
    }finally{node.disabled=false;}
  };
  return node;
}
async function askCindy(){
  const r=await app.sendMessage({role:'user',content:[{type:'text',text:'请安装小红书官方工具 redminitool，完成后回到当前对话的发布卡片，不要上传或提审。'}]});
  if(r?.isError)throw new Error('请在对话中说“安装小红书官方工具”。');
  document.querySelector('.red-notice')?.replaceChildren(button('已安装，重新连接',()=>embedded.retry()));
}
async function call(method,args){
  if(method==='materials'&&args.image){
    art[args.kind]=args.image;
    return {saved:false};
  }
  const action=method==='redPoll'&&args.cancel?'redCancel':method;
  const write=['redConnect','redCancel','redPublish','redSave','workbench'].includes(action);
  const payload={gameKey:state.game.key,flow:state.flow,action};
  for(const k of ['formId','appId','loginId','attemptId','switchAccount','fields','preview','resumeJob']){
    if(args[k]!==undefined)payload[k]=args[k];
  }
  if(action==='redSave'||action==='redPublish')payload.art={...art};
  const ms=write?1800000:130000;
  let r;
  try{
    r=await app.callServerTool({name:write?'red_session_action':'red_session_read',arguments:payload},
      {timeout:ms,maxTotalTimeout:ms,signal:controller.signal});
  }catch{
    throw new Error(write?'未收到操作结果，请重新打开卡片核对进度后再继续。':'暂未连接到游戏发行台，请重试。');
  }
  if(r.isError)throw Object.assign(new Error(r.content?.[0]?.text||'操作未完成，请重试。'),{code:r._meta?.code});
  const data=r._meta?.data;
  if(data==null)throw new Error('暂未收到结果，请重新打开卡片核对进度。');
  if(action==='materials')return {...data,...art};
  if(payload.art)for(const k of Object.keys(payload.art))if(art[k]===payload.art[k])delete art[k];
  return data;
}
function theme(ctx){if(ctx?.theme)document.documentElement.dataset.theme=ctx.theme;}
function dispose(){
  embedded.stopped=true;
  controller?.abort();embedded.stop?.();
  for(const k of Object.keys(art))delete art[k];
}
async function boot(){
  const opening=document.getElementById('opening');
  opening.textContent='正在连接小红书发布服务…';
  await app?.close().catch(()=>{});
  controller=new AbortController();
  app=new App({name:'游戏发行台 · 小红书',version:'0.20.0'});
  app.onhostcontextchanged=theme;
  app.onteardown=async()=>{dispose();return {};};
  try{
    await app.connect(undefined,{timeout:10000,maxTotalTimeout:10000});
    theme(app.getHostContext?.());
    embedded.stopped=false;
    openRedPublish(state.game.key,embedded);
    opening.remove();
  }catch{
    opening.replaceChildren('连接未完成。',button('重试',boot));
  }
}
window.addEventListener('pagehide',dispose,{once:true});
boot();
