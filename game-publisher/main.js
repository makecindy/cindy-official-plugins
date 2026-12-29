'use strict';
const channel = new BroadcastChannel('game-publisher');
const seen = new Map();
const DIRECT = new Set(['xhsCapabilities', 'materials', 'guide', 'state', 'sample', 'check', 'build', 'follow', 'export', 'reveal', 'settings', 'resolve', 'switch', 'thumb', 'data', 'history', 'quality', 'shot', 'image', 'saveVersion', 'stopShare']);
const LONG = new Set(['build', 'follow', 'prepare', 'run', 'publishSession', 'data', 'history', 'quality']);
const EDIT_TOOLS = { start_platform_edit: 'startEdit', save_platform_edit: 'saveEdit' };

const fail = (message, code = 'FAILED') => Object.assign(new Error(message), { code });

async function worker(method, params, callId) {
  const timeoutMs = LONG.has(method) ? 120_000 : 45_000;
  const response = await cindy.node.request({ method, params, timeoutMs, ...(callId ? { callId } : {}) });
  if (!response?.ok) throw fail(response?.message || '插件后台没有回应，请重试。', response?.errorCode || 'WORKER');
  const result = response.result;
  if (!result?.ok) throw fail(result?.message || '没有完成。', result?.code);
  return result.value;
}

async function publish({ session, platform, step, gameKey }, mobilePageId) {
  const prepared = await worker('prepare', { session, platform, step, gameKey });
  const answer = await cindy.confirm({ ...prepared.confirm, ...(mobilePageId && { mobilePageId }) });
  if (!answer?.ok) throw fail(answer?.message || '没能打开确认窗口，没有上传。', answer?.errorCode);
  if (!answer.confirmed) throw fail('已取消，没有上传。', 'CANCELLED');
  return worker('run', { session, ticket: prepared.ticket });
}

async function pick({ session }) {
  const picked = await cindy.pick({ mode: 'directory', title: '选择网页游戏文件夹' });
  if (!picked?.ok) {
    if (picked?.errorCode === 'CANCELLED') return null;
    throw fail(picked?.message || '没能打开文件夹选择窗口，请稍后再试。', picked?.errorCode);
  }
  return worker('bind', { session, dir: picked.path });
}

async function restore({ session, id }) {
  const { confirm } = await worker('describeVersion', { session, id });
  const answer = await cindy.confirm(confirm);
  if (!answer?.ok) throw fail(answer?.message || '没能打开确认窗口，没有恢复。', answer?.errorCode);
  if (!answer.confirmed) throw fail('已取消。', 'CANCELLED');
  return worker('restoreVersion', { session, id });
}

async function share({ session, variant }) {
  const answer = await cindy.confirm({ body: '打开手机试玩？同一个 Wi-Fi 下拿到链接的人都能玩到这个游戏，30 分钟后自动关闭。系统可能会询问是否允许 Node.js 使用网络。', confirmText: '打开' });
  if (!answer?.ok) throw fail(answer?.message || '没能打开确认窗口。', answer?.errorCode);
  if (!answer.confirmed) throw fail('已取消。', 'CANCELLED');
  return worker('share', { session, variant });
}

async function ask({ session, platform, task, issues }, reqId) {
  if (typeof cindy.targets?.send !== 'function') throw fail('当前 Cindy 版本不支持从这里发消息，请直接在对话里告诉 Cindy。');
  const { text } = await worker('prompt', { session, platform, task, issues });
  const sent = await cindy.targets.send({ target: { kind: 'task', id: session }, requestKey: `ask-${reqId}`, text });
  if (!sent?.accepted) throw fail(sent?.message || '没能确认消息已送达，请先看看左边的对话。', sent?.errorCode);
  return { sent: true };
}

async function handle(method, params, reqId) {
  if (!params?.session) throw fail('请从任务右侧打开“一游多发”。');
  if (method === 'pick') return pick(params);
  if (method === 'publish') return publish(params);
  if (method === 'restore') return restore(params);
  if (method === 'applyPlayCover') {
    const answer=await cindy.confirm({body:'将这张图设为当前 TapTap Play 平台版本的封面？只更新本地平台文件，不修改游戏原件，也不会上传。',confirmText:'设置封面'});
    if(!answer?.ok||!answer.confirmed)throw fail('已取消设置封面。','CANCELLED');
    return worker('applyPlayCover',params);
  }
  if (method === 'share') return share(params);
  if (method === 'ask') return ask(params, reqId);
  if (DIRECT.has(method)) return worker(method, params);
  throw fail('不支持这个操作。');
}

const pendingTrials = new Map();
function requestTrial(session,variant,wall) {
  const request={type:'trial',session,variant,wall,nonce:crypto.randomUUID()};
  pendingTrials.set(session,request);
  channel.postMessage(request);
  setTimeout(()=>{if(pendingTrials.get(session)===request)pendingTrials.delete(session);},15000);
}
channel.onmessage = async ({ data }) => {
  const request=pendingTrials.get(data?.session);
  if(request && data.type==='trialReady') channel.postMessage(request);
  if(request && data.type==='trialAck' && request.nonce===data.nonce) pendingTrials.delete(data.session);
  if (data?.type !== 'request' || typeof data.reqId !== 'string') return;
  channel.postMessage({ type: 'ack', reqId: data.reqId });
  if (seen.has(data.reqId)) {
    const reply = seen.get(data.reqId);
    if (reply) channel.postMessage(reply);
    return;
  }
  seen.set(data.reqId, null);
  let reply;
  try {
    reply = { type: 'reply', reqId: data.reqId, ok: true, value: await handle(data.method, data.params, data.reqId) };
  } catch (error) {
    reply = { type: 'reply', reqId: data.reqId, ok: false, code: error.code, message: error.message };
  }
  seen.set(data.reqId, reply);
  if (seen.size > 80) seen.delete(seen.keys().next().value);
  channel.postMessage(reply);
};

const cardText=value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const activeReleases=new Set();
const releaseCode=step=>step?.kind==='action'?step.step:step?.kind==='cindy'?step.task:step?.kind;
function trialCard(callId,note,stopped=false,release='') {
  const actions = [['original','试玩'],['wall','五屏'],['bilibili','B 站'],['taptap','Play'],['xiaohongshu','小红书'],['stop','停止']];
  const buttons = stopped ? '' : actions.map(([id,label]) => '<button data-ghost-action="trial:'+id+'" data-ghost-restore-workspace data-ghost-pending-label="打开中" '+(id==='original'?'data-ghost-task-shortcut="gamepad" data-ghost-task-shortcut-title="一游多发"':'')+' style="padding:6px 10px;border-radius:8px;border:0;margin:3px">'+label+'</button>').join('');
  return cindy.send({type:'card-update',v:2,callId,height:release?236:180,html:'<div style="padding:10px"><h3 style="margin:0">一游多发 · 当前游戏</h3><p style="font-size:12px;margin:6px 0">'+cardText(note)+'</p>'+release+buttons+'</div>'});
}
async function releaseCard(msg,variant,expectedKey,command='show') {
  const {sessionId:session,callId,mobilePageId}=msg;
  const read=async refresh=>{
    const state=await worker('state',{session,refresh});
    if(!state.game||state.game.key!==expectedKey)throw fail('当前游戏已切换，请重新试玩。');
    return state;
  };
  const button=(id,code,label)=>'<button data-ghost-action="release:'+expectedKey+':'+id+':'+code+'" '+(!['show','refresh'].includes(code)?'data-ghost-primary ':'')+'data-ghost-restore-workspace data-ghost-pending-label="处理中" style="padding:7px 12px;border:0;border-radius:8px;margin:3px;font-weight:600">'+cardText(label)+'</button>';
  let state=await read(command==='refresh');
  if(variant==='original'){
    const options=state.platforms.map(p=>button(p.id,'show','发布到'+p.name)).join('');
    return trialCard(callId,'《'+state.game.title+'》试玩结束后，选择发布平台。',false,'<div>'+options+'</div>');
  }
  let p=state.platforms.find(item=>item.id===variant);
  if(!p)throw fail('没有找到这个平台。');
  const params={session,platform:variant,gameKey:expectedKey};
  let note='';
  if(command!=='show'&&command!=='refresh'){
    const step=[p.next,p.alternate].find(item=>item && releaseCode(item)===command);
    if(!step)note='发布状态有变化，请查看最新一步。';
    else {
      if(step.kind==='build')await worker('build',params);
      else if(step.kind==='export'){
        await worker('export',params);
        note='ZIP 已导出到电脑，请在小红书后台导入。';
      }else if(step.kind==='action'){
        await publish({...params,step:step.step},mobilePageId);
        note='已开始处理，稍后点刷新查看结果。';
      }else if(step.kind==='follow')await worker('follow',params);
      else if(step.kind==='cindy'){
        await ask({...params,task:step.task,issues:step.task==='fix'?p.issues:undefined},msg.clickId||crypto.randomUUID());
        note='已请 Cindy 处理，完成后点刷新。';
      }else throw fail('请先刷新发布状态。');
      channel.postMessage({type:'changed',session});
      state=await read(false);
      p=state.platforms.find(item=>item.id===variant);
    }
  }
  const actions=[];
  if(p.url && /^https:\/\//i.test(p.url))actions.push('<a data-ghost-link="'+cardText(p.url)+'">'+(p.tone==='done'?'打开作品':'打开预览')+'</a>');
  for(const step of [p.next,p.alternate]){
    if(!step || !['build','action','follow','cindy','export'].includes(step.kind))continue;
    const label=step.kind==='build'?'打包发布':step.kind==='export'?'导出 ZIP 到电脑':step.label;
    actions.push(button(variant,releaseCode(step),label));
  }
  actions.push(button(variant,'refresh','刷新'));
  if(!note && p.next?.kind==='unknown')note='请先在电脑核实上次上传结果。';
  if(!note && p.next?.kind==='link')note=p.detail;
  const text='《'+state.game.title.slice(0,30)+'》发布到 '+p.name+' · '+p.headline;
  return trialCard(callId,text+(note?'。'+note:''),false,'<div>'+actions.join('')+'</div>');
}
async function trialAction(msg) {
  const {sessionId:session,actionId,clickId,mobilePageId,callId}=msg;
  const ack=(status,note)=>clickId && cindy.send({type:'card-action-ack',clickId,status,note});
  const release=/^release:([0-9a-f]{16}):(bilibili|taptap|xiaohongshu):([a-z]+)$/.exec(actionId);
  if(session && release) {
    if(activeReleases.has(session))return ack('rejected','正在处理，请稍等。');
    activeReleases.add(session);
    try {
      await ack('accepted');
      await releaseCard(msg,release[2],release[1],release[3]);
      await ack('done');
    } catch(error) {
      await ack(error.code==='CANCELLED'?'done':'rejected',String(error.message).slice(0,180));
    } finally {activeReleases.delete(session);}
    return;
  }
  if(!session || !/^trial:(original|wall|taptap|bilibili|xiaohongshu|stop)$/.test(actionId)) return;
  await ack('accepted');
  const kind=actionId.slice(6), wall=kind==='wall', variant=wall?'original':kind;
  try {
    if (kind==='stop') {
      await worker('phone',{session,stop:true});
      pendingTrials.delete(session);
      channel.postMessage({type:'stopTrial',session});
      await trialCard(callId,'已停止此任务的跨设备预览。',true);
    } else if (mobilePageId) {
      const {url,gameKey}=await worker('phone',{session,variant,wall});
      const opened=await cindy.preview({url,mobilePageId});
      if(!opened?.ok) throw fail(opened?.errorCode==='RATE_LIMITED'?'请隔 5 秒后再打开。':'暂时无法在这台设备打开预览。');
      await releaseCard(msg,variant,gameKey);
    } else {
      const opened=await cindy.taskView({sessionId:session});
      if(!opened?.ok) throw fail('暂时无法打开工作台。');
      requestTrial(session,variant,wall);
    }
    await ack('done');
  } catch(error) { await ack('rejected',String(error.message).slice(0,180)); }
}

async function tool(msg) {
  const { session_context: context, dir, platform } = msg.args || {};
  if (!context?.session_id) throw fail('没有找到当前任务。');
  if (!context.workdir_is_local) throw fail('这个任务在另一台电脑上运行，请在那台电脑的 Cindy 里使用。');
  const session = context.session_id;
  const {preview,sample}=msg.args;
  if(msg.tool==='open_workbench'){
    if(preview!==undefined && !['original','taptap','bilibili','xiaohongshu'].includes(preview))throw fail('请选择有效的试玩平台。');
    if((sample!==undefined && typeof sample!=='boolean') || (sample && dir))throw fail('示例游戏和自选文件夹只能选一个。');
  }
  const current = async () => {
    if(msg.tool==='open_workbench' && sample)return worker('sample',{session},msg.callId);
    if (dir) return worker('bind', { session, dir }, msg.callId);
    const state = await worker('state', { session }, msg.callId);
    if (state.game) return state.game;
    if (msg.tool === 'open_workbench') return null;
    return worker('bind', { session, dir: context.workdir }, msg.callId);
  };
  const game = await current();
  if (msg.tool === 'open_workbench') {
    const opened = await cindy.taskView({ sessionId: session });
    if (!opened?.ok) throw fail(opened?.message || '没能打开工作台。', opened?.errorCode);
    if(preview && game)requestTrial(session,preview,false);
    else channel.postMessage({ type: 'changed', session });
    await trialCard(msg.callId,'点下方平台试玩，返回卡片即可继续发布。手机预览链接 30 分钟有效。');
    return { opened: true, previewRequested:game&&preview||null, game: game && { title: game.title, dir: game.dir } };
  }
  if (msg.tool === 'check_game') return { game: { title: game.title, dir: game.dir }, ...(await worker('check', { session, platform }, msg.callId)) };
  if (msg.tool === 'get_publish_status') {
    const state = await worker('state', { session, refresh: true }, msg.callId);
    return {
      game: state.game,
      checking: state.checking,
      platforms: state.platforms.map(({ id, name, headline, detail, account, needsTool, agentManagement, url, workId, next, build, issues, notes }) => ({
        id, name, headline, detail, account, needsTool, ...(agentManagement ? { agentManagement } : {}), url, workId, next, build: build ? { bytes: build.bytes, createdAt: build.createdAt, direct: Boolean(build.direct), verification: build.verification || null } : null, issues, notes,
      })),
    };
  }
  if (msg.tool === 'get_game_data') return worker('data', { session, platform: msg.args.platform, days: msg.args.days }, msg.callId);
  if (EDIT_TOOLS[msg.tool]) {
    if (context.workdir_is_read_only) throw fail('当前任务是只读的，不能修改平台版本。');
    const result = await worker(EDIT_TOOLS[msg.tool], { session, platform }, msg.callId);
    channel.postMessage({ type: 'changed', session });
    return result;
  }
  if (msg.tool === 'build_platform_package') {
    if (context.workdir_is_read_only) throw fail('当前任务是只读的，不能打包平台版本。');
    const result = await worker('build', { session, platform }, msg.callId);
    channel.postMessage({ type: 'changed', session });
    return { game: { title: game.title, dir: game.dir }, platform, ...result };
  }
  if (msg.tool === 'export_platform_package') {
    if (context.workdir_is_read_only) throw fail('当前任务是只读的，不能导出安装包。');
    const result = await worker('publishSession', { session, platform, exportOnly: true }, msg.callId);
    channel.postMessage({ type: 'changed', session });
    return { game: { title: game.title, dir: game.dir }, ...result };
  }
  if (msg.tool === 'publish_game') {
    if (context.workdir_is_read_only) throw fail('当前任务是只读的，不能上传或发布。');
    const { step, title, visibility, workId } = msg.args || {};
    const result = await worker('publishSession', { session, platform, step, title, visibility, workId }, msg.callId);
    channel.postMessage({ type: 'changed', session });
    return { game: { title: game.title, dir: game.dir }, ...result };
  }
  throw fail('没有这个工具。');
}

cindy.onHostMessage(async (msg) => {
  if (msg.type === 'event' && msg.name === 'card-action') return trialAction(msg);
  if (msg.type !== 'tool-call') return;
  try {
    cindy.send({ type: 'tool-result', callId: msg.callId, ok: true, result: await tool(msg) });
  } catch (error) {
    cindy.send({ type: 'tool-result', callId: msg.callId, ok: false, message: error.message });
  }
});
