import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {once} from 'node:events';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import readline from 'node:readline';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';

const root=fileURLToPath(new URL('../../game-publisher/',import.meta.url));
const source=fs.readFileSync(path.join(root,'main.js'),'utf8');
const manifest=JSON.parse(fs.readFileSync(path.join(root,'ghost.json'),'utf8'));
const official=JSON.parse(fs.readFileSync(path.join(root,'../taptap-play/ghost.json'),'utf8'));
function sandbox(node,workspace) {
  const events=[],opened=[];
  let listener;
  const cindy={
    node, request:async()=>({ok:true,context:{uiLocale:'zh-CN'}}),
    send:async m=>{events.push(m);return {ok:true};},preview:async m=>{opened.push(m);return {ok:true};},
    onHostMessage:fn=>{assert.equal(listener,undefined);listener=fn;}
  };
  const context=vm.createContext({cindy,BroadcastChannel:class{postMessage(){}},console,crypto:webcrypto,
    URL,URLSearchParams,TextEncoder,TextDecoder,btoa,atob,setTimeout,clearTimeout,setInterval,clearInterval});
  vm.runInContext(source,context);
  const session={session_id:'studio-test',workdir:workspace,workdir_is_local:true,workdir_is_read_only:false};
  let n=0;
  async function call(args,tool='manage_play'){
    const callId='test-'+(++n);
    await listener({type:'tool-call',callId,tool,args:{session_context:session,...args}});
    const m=events.find(x=>x.type==='tool-result'&&x.callId===callId);
    assert.ok(m,'missing tool reply: '+JSON.stringify(args));
    return m;
  }
  return {events,opened,call,listener,session,context};
}
test('Play Studio exposes every official command, every action, and the same sidebar entry',()=>{
  const h=sandbox({},'/project');
  const schemas=vm.runInContext('playSchemas',h.context);
  const publicSpec=manifest.tools.find(t=>t.name==='manage_play').parameters;
  const supported=official.tools.filter(t=>t.name!=='open_studio');
  assert.equal(supported.length,Object.keys(schemas).length);
  for(const t of supported){
    assert.ok(publicSpec.properties.command.enum.includes(t.name));
    assert.deepEqual(Object.keys(schemas[t.name].properties),Object.keys(t.parameters.properties));
    for(const [key,spec] of Object.entries(t.parameters.properties)){
      assert.ok(publicSpec.properties[key]);
      if(spec.enum)assert.deepEqual(Array.from(schemas[t.name].properties[key].enum),spec.enum);
    }
  }
  for(const action of ['status','sync','resolve_sync','apply','reply','recheck','shots','rollback','follow','unfollow','resolve']){
    assert.ok(publicSpec.properties.action.enum.includes(action));
  }
  assert.ok(publicSpec.properties.gameKey && publicSpec.properties.succeeded);
  assert.ok(manifest.mcpApps.host.contributions.some(x=>x.position==='workdir.menu'&&x.arguments.playStudio));
  assert.ok(manifest.tools.length<=16);
  assert.ok(manifest.agent.hostTools.includes('scheduler'));
  assert.ok(manifest.agent.hostTools.includes('browser'),'Xiaohongshu stats read through the connected browser');
  assert.match(vm.runInContext("playStudio.dispatch.toString()",h.context),/onCardAction/);
  assert.ok(source.includes('游戏发行台插件（game-publisher）的 manage_play(command=manage_game)'));
});

test('Play cannot use an app-only command, untrusted fields, a different command schema or read-only project to write',async()=>{
  const requests=[];
  const h=sandbox({request:async r=>{requests.push(r);return {ok:true,result:{ok:true}};}},'/project');
  for(const args of [
    {command:'open_studio'},{command:'manage_game',action:'claim'},
    {command:'review_fleet',action:'wishes_link'},{command:'verify_game',creatorApproval:'x'},
    {command:'preview_game',workdir:'other'},{command:'game_stats',limit:51},
    {command:'manage_game',action:'wishes_link',wishChoice:'approve'},
    {command:'publish_game',public:'true'},{command:'manage_game'},{command:'constructor'},
    {command:'manage_game',action:'guide',gameKey:'abc'},{action:'claim'},{}
  ])assert.equal((await h.call(args)).ok,false,JSON.stringify(args));
  h.session.workdir_is_read_only=true;
  for(const args of [{command:'publish_game',public:true},{command:'set_cover',action:'apply'},{command:'manage_game',action:'wishes_comment'},{command:'manage_game',action:'comments_reply'},{command:'manage_game',action:'announce'},{command:'review_fleet',action:'restart'}]){
    const response=await h.call(args);
    assert.equal(response.ok && response.result?.ok!==false,false,JSON.stringify(args));
  }
  assert.equal(requests.length,0);
});

async function start(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'publisher-studio-'));
  const env={...process.env,HOME:dir,USERPROFILE:dir,GAME_PUBLISHER_HOME:path.join(dir,'publisher'),
    TAPTAP_PLAY_STATE_FILE:path.join(dir,'studio','state.json'),TAPTAP_PLAY_FOLLOW_DIR:path.join(dir,'studio','follow')};
  delete env.TAPTAP_PLAY_CLI_BIN;
  const child=spawn(process.execPath,[path.join(root,'worker','index.cjs')],{env,cwd:dir,stdio:['pipe','pipe','pipe']});
  const pending=new Map();
  let id=0,stderr='';
  child.stderr.on('data',d=>{stderr+=d;});
  const closed=once(child,'exit');
  t.after(async()=>{
    child.stdin.end();
    const timer=setTimeout(()=>child.kill('SIGKILL'),4000);
    try{await closed;}finally{clearTimeout(timer);fs.rmSync(dir,{recursive:true,force:true});}
  });
  readline.createInterface({input:child.stdout}).on('line',line=>{
    const r=JSON.parse(line);
    if(r.id===undefined)return;
    const done=pending.get(r.id);
    assert.ok(done,'duplicate response for '+r.id);
    pending.delete(r.id);done(r.error?{ok:false,message:r.error.message}:{ok:true,result:r.result});
  });
  const request=({method,params,timeoutMs})=>{
    if(timeoutMs!==undefined)assert.ok(Number.isInteger(timeoutMs)&&timeoutMs>=1000&&timeoutMs<=120000,'timeoutMs out of host bounds: '+method+'='+timeoutMs);
    return new Promise((resolve,reject)=>{
    const key=++id;
    const timer=setTimeout(()=>reject(new Error('timeout '+method+': '+stderr.slice(-500))),30000);
    pending.set(key,r=>{clearTimeout(timer);resolve(r);});
    child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:key,method,params})+'\n');
  });};
  const rpc=async(method,params)=>{const r=await request({method,params});assert.ok(r.ok,r.message);return r.result;};
  return {dir,rpc,h:sandbox({request},dir)};
}
test('Single worker serves Studio and publisher, using real bundled init, offline guide, covers, checks and dual-origin preview',async t=>{
  const {dir,rpc,h}=await start(t);
  const studio=async args=>{const r=await h.call(args);assert.ok(r.ok,r.message);return r.result;};
  const spec=await studio({command:'describe',topic:'manage_game'});
  assert.ok(spec.commands.manage_game.schema.properties.action.enum.includes('recommend_reply'));
  const guide=await studio({command:'manage_game',action:'guide'});
  assert.ok(JSON.stringify(guide).length>500);
  const init=await studio({command:'init_game',dir:'demo',title:'Studio Demo',example:'play'});
  assert.ok(init.ok,JSON.stringify(init).slice(0,350));
  const target=path.join(dir,'demo');
  const original=fs.readFileSync(path.join(target,'game.json'),'utf8');
  const denied=await h.call({command:'publish_game',dir:'demo'});
  assert.equal(denied.result.ok,false);
  assert.equal(denied.result.error,'public_required');
  assert.equal(denied.result.execution,'not_executed');
  const outside=await h.call({command:'check_game',dir:'../'});
  assert.equal(outside.ok && outside.result?.ok!==false,false);
  const check=await h.call({command:'check_game',dir:'demo'});
  assert.ok(JSON.stringify(check).includes('issues'),JSON.stringify(check).slice(0,300));
  const cover=await h.call({command:'set_cover',action:'status',dir:'demo'});
  assert.ok(cover.ok,cover.message);
  const preview=await studio({command:'preview_game',dir:'demo',view:'wall',openBrowser:true});
  assert.match(preview.studioUrl,/view=wall/);
  assert.equal(h.opened.at(-1).linkedOrigins.length,2);
  assert.equal((await fetch(preview.studioUrl)).status,200);
  assert.ok(h.events.some(e=>e.type==='card-update'));
  const menu=await h.call({playStudio:true},'open_workbench');
  assert.ok(menu.ok,menu.message);
  assert.equal(h.opened.at(-1).slot,'studio');
  const session=h.session.session_id;
  await rpc('bind',{session,dir:target});
  const status=await rpc('state',{session,platform:'taptap'});
  const gameKey=status.value.game.key;
  assert.ok(gameKey);
  assert.equal((await rpc('studioTarget',{session,gameKey:'wrong'})).ok,false);
  const handle=vm.runInContext('handle',h.context);
  assert.ok((await handle('playStudio',{session,gameKey,wall:true},'studio-open')).opened);
  const edit=(await rpc('studioTarget',{session,gameKey})).value;
  assert.ok((await rpc('state',{session,platform:'taptap'})).value.platforms.find(x=>x.id==='taptap').studioEditing);
  assert.notEqual(edit.dir,target);
  fs.writeFileSync(path.join(edit.dir,'local-change.js'),'const edited=true;');
  const draft=path.join(edit.dir,'.taptap-play','cover-draft.webp');
  fs.mkdirSync(path.dirname(draft),{recursive:true});
  fs.writeFileSync(draft,'test');
  assert.equal((await rpc('studioSave',{session,gameKey})).code,'COVER_PENDING');
  fs.unlinkSync(draft);
  await handle('saveStudio',{session,gameKey},'studio-save');
  assert.equal(fs.existsSync(path.join(target,'local-change.js')),false);
  assert.equal(fs.readFileSync(path.join(target,'game.json'),'utf8'),original);
  assert.equal((await rpc('studioSave',{session,gameKey})).ok,false);
  assert.equal((await studio({command:'stop_preview',all:true})).stopped,1);
  // Packaged Cindy spawns worker/index.cjs with __taptap_cli and closed stdin; verify it runs CLI cleanly without booting Service/readline.
  const cliOut=await new Promise((resolve,reject)=>{
    const p=spawn(process.execPath,[path.join(root,'worker','index.cjs'),'__taptap_cli',target,'check','--json'],{stdio:['ignore','pipe','pipe']});
    let out='',err='';
    p.stdout.on('data',d=>{out+=d;});
    p.stderr.on('data',d=>{err+=d;});
    p.on('error',reject);
    p.on('close',code=>resolve({code,out,err}));
  });
  assert.equal(cliOut.err,'',cliOut.err);
  assert.ok(cliOut.out.includes('"issues"'),cliOut.out.slice(0,300));
});
