'use strict';

const path = require('node:path');
const fs = require('node:fs');
const T = require('./tools.cjs');
const F = require('./files.cjs');
const R = require('./play-remote.cjs');
const play = require('../platforms/taptap.cjs');

function file(home,key) {
  if (!/^[a-f0-9]{16}$/.test(key)) R.fail('无效的本地项目。');
  return path.join(home,'play-follow',key+'.json');
}

const read=(home,key)=>F.readJson(file(home,key),null);

function command(key) {
  const runtime = process.versions.electron ? path.join(process.resourcesPath || '', 'remote-daemon','release','native',T.WINDOWS?'node.exe':'node') : process.execPath;
  const node=path.isAbsolute(runtime) && fs.existsSync(runtime) ? runtime : T.which('node');
  if (!node || [node,__filename].some(x=>/["$\x60%!\r\n]/.test(x))) R.fail('无法定位可用的 Node 或插件目录。');
  return '"'+node+'" "'+__filename+'" '+key;
}

function describe(home,game,session,ctx) {
  const previous=read(home,game.key);
  if (previous?.enabled && previous.session!==session && previous.expires>Date.now()) R.fail('已由其他任务跟进，请在原任务中停止跟进。','BUSY');
  if (!ctx && !previous) R.fail('尚未设置跟进。','NO_FOLLOW');
  return {key:game.key,id:ctx?.bound.id||previous.id,command:command(game.key),scheduleId:previous?.scheduleId,
    title:ctx?.remote.title||previous.title,accountKey:ctx?.accountKey,stamp:ctx?R.transition(ctx.remote):null};
}

function save(service,params) {
  const {session, key, id, scheduleId, enabled, expires, stamp, accountKey, title} = params;
  const game=service.requireGame(session,key);
  if (!game || (enabled && R.binding(game)?.id!==id)) R.fail('Play 项目绑定发生变化。','STALE');
  const prev=read(service.home,key);
  if (prev?.enabled && prev.session!==session && prev.expires>service.now()) R.fail('请在原任务管理跟进。','BUSY');
  F.writeJson(file(service.home,key),{session,key,id,root:game.root,dir:game.dir,scheduleId,enabled,expires,stamp,accountKey,title});
  return {enabled,scheduleId};
}

async function gate(home,key,now=Date.now()) {
  const rec=read(home,key);
  if(!rec?.enabled || rec.expires<=now) return {skip:true};
  const bound=R.binding(rec);
  if(bound?.id!==rec.id) R.fail('绑定变化，请核对作品。');
  const tool=play.find();
  if(!tool) R.fail('未找到 Play 工具。');
  const status=await play.status(tool);
  if(R.accountKey({...status,tool})!==rec.accountKey) R.fail('账号变化，请核对登录。');
  const remote=await R.readRemote(tool,bound);
  if(!remote.reviewAvailable) R.fail('暂时无法读取评审。');
  const stamp=R.transition(remote);
  const latest=read(home,key);
  if(!latest?.enabled || latest.scheduleId!==rec.scheduleId || latest.stamp!==rec.stamp || stamp===rec.stamp) return {skip:true};
  F.writeJson(file(home,key),{...latest,stamp,checkedAt:now});
  const code=v=>/^[a-z_]{1,40}$/.test(v)?v:'unknown';
  return {skip:false,event:{game:key,stage:code(remote.stage),check:code(remote.check),round:remote.round,live:remote.live,community:remote.community,review:remote.reviewSnapshot}};
}

if(require.main===module) gate(T.dataHome(),process.argv[2]).then(result=>{
  if(result.event)console.log(JSON.stringify(result.event));
  console.log('CINDY_PRECHECK_OK');
  process.exitCode=result.skip?2:0;
},()=>{
  console.log('TapTap Play 状态暂不可用，请核对账号、作品和网络。');
  console.log('CINDY_NEXT_CHECK_AT='+(Date.now()+900000));
  process.exitCode=2;
});

module.exports={read,describe,save,gate};
