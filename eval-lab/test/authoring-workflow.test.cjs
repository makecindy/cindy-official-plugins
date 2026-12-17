'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
const {dispatch,runCommand}=require('../node/engine.cjs');
const {translate}=require('../i18n.js');

const SPEC_BASE=(id,revision,title='Sample Question')=>({
 id,revision,title,scoringVersion:'v1',
 groups:[{id:'core',weight:'1',mode:'all',items:['fix_ok']}],
});
const GOOD_GRADER="import pathlib,json,sys\np=pathlib.Path(sys.argv[1])\nv=(p/'answer.txt').read_text().strip()=='fixed'\npathlib.Path(sys.argv[2]).write_text(json.dumps({'status':'graded','items':{'fix_ok':v}}))\n";
const BAD_GRADER="import pathlib,json,sys\npathlib.Path(sys.argv[2]).write_text(json.dumps({'status':'graded','items':{'fix_ok':True}}))\n";

async function populateQuestionTree(dir,{id='q1',revision='v1',title='Sample Question',grader=GOOD_GRADER}={}){
 for(const sub of ['candidate','reference','controls/incomplete','author'])await fs.mkdir(path.join(dir,sub),{recursive:true});
 await fs.writeFile(path.join(dir,'question.json'),JSON.stringify(SPEC_BASE(id,revision,title),null,2));
 await fs.writeFile(path.join(dir,'candidate/TASK.md'),'# Task\nFix the bug in answer.txt.\n');
 await fs.writeFile(path.join(dir,'candidate/answer.txt'),'buggy\n');
 await fs.writeFile(path.join(dir,'reference/TASK.md'),'# Task\nFix the bug in answer.txt.\n');
 await fs.writeFile(path.join(dir,'reference/answer.txt'),'fixed\n');
 await fs.writeFile(path.join(dir,'controls/incomplete/TASK.md'),'# Task\nFix the bug in answer.txt.\n');
 await fs.writeFile(path.join(dir,'controls/incomplete/answer.txt'),'partial\n');
 await fs.writeFile(path.join(dir,'author/grade.py'),grader);
 await fs.writeFile(path.join(dir,'author/editable.json'),JSON.stringify(['answer.txt']));
}

async function loadMainBridge(initialConfig={}){
 const mainCode=await fs.readFile(path.join(__dirname,'../main.js'),'utf8');
 let cfg={root:'/selected',...initialConfig};
 const libraryWrites=[];
 const calls=[];
 let onMessage=null;
 const replies=[];
 const tasks=new Map(),runs=new Map();
 let taskSeq=0,runSeq=0;
 const modelsCatalog={ok:true,models:[
  {id:'gpt-6-astra',name:'GPT-6 Astra',agent:'codex',providerId:'openai',providerName:'OpenAI',efforts:['low','medium','high'],defaultEffort:'high'},
 ]};
 const cindy={
  request:async req=>{
   if(req?.kind==='capabilities')return {capabilities:{hiddenTasks:true,openTask:true,remoteRoutes:true,teamWorkerPermissions:true}};
   if(req?.kind==='app-context')return {context:{locale:'zh-CN'}};
   if(req?.kind==='list-models')return modelsCatalog;
   return {ok:true};
  },
  pick:async opts=>{calls.push({pick:opts});return {ok:true,cancelled:false,path:cfg._pickPath||'/tmp/project',name:'project'};},
  library:async req=>{
   if(req.op==='read')return {ok:true,content:JSON.stringify(cfg)};
   if(req.op==='write'&&!String(req.path||'').startsWith('exports/')){cfg=JSON.parse(req.content);return {ok:true};}
   if(req.op==='write'){libraryWrites.push(req);return {ok:true};}
   if(req.op==='saveAs'){calls.push({saveAs:req});return {ok:true,cancelled:false};}
   return {ok:true};
  },
  tasks:{
   capabilities:async()=>({operations:['create','send','getRun','open'],hiddenTasks:true,openTask:true,remoteRoutes:true,teamWorkerPermissions:true}),
   create:async opts=>{
    calls.push({create:opts});
    const taskId='author-task-'+(++taskSeq);
    const t={taskId,revision:1,workingDir:cfg._taskWorkspace||'/tmp/ws',permissionMode:cfg._initialPerm||'auto',status:'active'};
    tasks.set(taskId,t);
    return t;
   },
   get:async ({taskId})=>{
    const t=tasks.get(taskId);
    if(!t)throw Error('Task not found');
    return {...t};
   },
   requestWriteAccess:async ({taskId,mode})=>{
    calls.push({requestWriteAccess:{taskId,mode}});
    if(cfg._denyFirstWrite){cfg._denyFirstWrite=false;return {granted:false};}
    const t=tasks.get(taskId);
    t.permissionMode=mode;t.revision++;
    return {granted:true,task:{...t}};
   },
   send:async opts=>{
    calls.push({send:opts});
    const t=tasks.get(opts.taskId);if(t)t.revision++;
    const runId='author-run-'+(++runSeq);
    const r={runId,taskId:opts.taskId,status:'running'};
    runs.set(runId,r);
    return {...r};
   },
   getRun:async ({runId})=>{
    const r=runs.get(runId);
    if(!r)throw Error('Run not found');
    return {...r};
   },
   listRuns:async ({taskId})=>({items:[...runs.values()].filter(r=>r.taskId===taskId)}),
   open:async opts=>{calls.push({open:opts});return {ok:true};},
  },
  node:{
   request:async req=>{
    calls.push({node:req});
    try{
     const result=await dispatch(req.method,{...(req.params||{}),root:req.params?.root||cfg.root});
     return {ok:true,result};
    }catch(e){
     return {ok:false,message:e.message,code:e.code};
    }
   },
  },
  onHostMessage:()=>{},
  send:async()=>{},
 };
 class FakeChannel{
  postMessage(msg){if(msg?.type==='response')replies.push(msg);}
  set onmessage(fn){onMessage=fn;}
 }
 const fetch=async rel=>rel==='agent-models'?{ok:true,status:200,json:async()=>modelsCatalog}:{ok:true,json:async()=>JSON.parse(await fs.readFile(path.join(__dirname,'..',rel),'utf8'))};
 const sandbox={cindy,fetch,BroadcastChannel:FakeChannel,crypto:require('node:crypto'),console,setTimeout,clearTimeout,setInterval,clearInterval,URL,URLSearchParams,Buffer,TextEncoder,TextDecoder};
 vm.runInNewContext(mainCode,sandbox);
 async function ui(action,args={}){
  const id='req-'+Math.random().toString(36).slice(2);
  await onMessage({data:{type:'request',id,action,args}});
  const res=replies.find(r=>r.id===id);
  return res;
 }
 return {ui,calls,libraryWrites,tasks,runs,get config(){return cfg;},setConfig(fn){cfg=fn(cfg);}};
}

test('inspect_source_dir summarizes relative files safely without leaking secrets or host paths',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'eval-src-dir-'));
 try{
  const proj=path.join(root,'my-demo-app');
  await fs.mkdir(path.join(proj,'src'),{recursive:true});
  await fs.mkdir(path.join(proj,'node_modules/pkg'),{recursive:true});
  await fs.writeFile(path.join(proj,'src/index.js'),'export const ok = 1;\n');
  await fs.writeFile(path.join(proj,'node_modules/pkg/dep.js'),'ignored\n');
  await fs.writeFile(path.join(proj,'.env'),'API_KEY=sk-1234567890abcdefghij\n');
  await fs.writeFile(path.join(proj,'private.pem'),'-----BEGIN PRIVATE KEY-----');
  await fs.writeFile(path.join(proj,'package.json'),JSON.stringify({name:'my-demo-app',scripts:{test:'node --test'},dependencies:{foo:'1.0.0'}}));
  await fs.writeFile(path.join(proj,'README.md'),'# Demo\nUse token sk-supersecretvalue1234567890 for testing.\n');

  const info=await dispatch('inspect_source_dir',{root,dir:proj});
  assert.equal(info.name,'my-demo-app');
  assert.ok(info.files.includes('src/index.js'));
  assert.ok(info.files.includes('package.json'));
  assert.ok(!info.files.some(f=>f.includes('node_modules')||f.includes('.env')||f.includes('.pem')));
  assert.ok(!info.summaryText.includes(root),'must never leak absolute host path');
  assert.ok(!info.summaryText.includes('sk-supersecretvalue1234567890'),'must redact inline secrets');
  assert.match(info.summaryText,/\[REDACTED\]/);

  const sym=path.join(root,'link-dir');
  await fs.symlink(proj,sym);
  await assert.rejects(dispatch('inspect_source_dir',{root,dir:sym}),/符号链接/);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});

test('resuming a drafting author keeps the explicitly chosen model route, fork source and target suite',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'eval-resume-route-'));
 const ws=path.join(root,'host-ws');
 await fs.mkdir(ws,{recursive:true});
 try{
  const b=await loadMainBridge({root,_taskWorkspace:ws});
  const first=await b.ui('author',{id:'resume-q',revision:'v1',name:'恢复题',records:[{sessionId:'s',text:'material'}],modelConfig:{model:'gpt-6-astra',harness:'codex',provider:'openai',effort:'high'},targetSuiteName:'恢复题库'});
  assert.equal(first.ok,true,first.message);
  const saved=b.config.author;
  const route=b.calls.find(c=>c.create).create.route;
  assert.equal(route.model,'gpt-6-astra');
  b.setConfig(c=>({...c,author:{id:'resume-q',revision:'v1',status:'drafting',modelLabel:saved.modelLabel,authorRoute:route,targetSuiteName:saved.targetSuiteName}}));
  await b.ui('author',{id:'resume-q',revision:'v1'});
  const creates=b.calls.filter(c=>c.create);
  assert.equal(creates.length,2);
  assert.equal(creates[1].create.route.model,'gpt-6-astra');
  assert.equal(creates[1].create.route.effort,'high');
  assert.equal(b.config.author.modelLabel,saved.modelLabel);
  assert.equal(b.config.author.targetSuiteName,'恢复题库');
 }finally{await fs.rm(root,{recursive:true,force:true});}
});

test('author_autofix re-collects fixed output atomically, retries calibration, supports preview, and freezes into a custom suite',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'eval-autofix-'));
 const ws=path.join(root,'host-ws');
 await fs.mkdir(ws,{recursive:true});
 try{
  const b=await loadMainBridge({root,_taskWorkspace:ws});
  // 1. Start authoring with an explicit modelConfig and target custom suite name.
  const startRes=await b.ui('author',{
   id:'race-fix',
   revision:'v1',
   name:'异步队列竞态修复',
   records:[{sessionId:'user-selected-excerpts',text:'Async race condition investigation'}],
   sourceSummary:'Project files: src/queue.js',
   modelConfig:{model:'gpt-6-astra',harness:'codex',provider:'openai',effort:'high'},
   targetSuiteName:'我的工程实战题库',
  });
  assert.equal(startRes.ok,true,startRes.message);
  const createCall=b.calls.find(c=>c.create);
  assert.equal(createCall.create.route.model,'gpt-6-astra');
  assert.equal(createCall.create.route.effort,'high');

  // Verify author_open opens the active authoring task.
  const openRes=await b.ui('author_open');
  assert.equal(openRes.ok,true);
  assert.equal(openRes.result.opened,true);
  assert.equal(b.calls.find(c=>c.open).open.taskId,b.config.author.taskId);

  // 2. Authoring task writes an initially broken grader (passes candidate too) and finishes.
  const staged=(await dispatch('author_stage',{root,id:'race-fix',revision:'v1',taskId:b.config.author.taskId,workspace:ws})).directory;
  await populateQuestionTree(staged,{id:'race-fix',revision:'v1',title:'异步队列竞态修复',grader:BAD_GRADER});
  b.runs.get(b.config.author.runId).status='completed';

  const st1=await b.ui('status');
  assert.equal(st1.ok,true);
  assert.equal(st1.result.author.status,'failed');
  assert.equal(st1.result.author.calibration.ok,false);
  assert.equal(st1.result.author.canAutoFix,true);
  assert.equal(st1.result.author.modelLabel,'gpt-6-astra · high');
  const firstCheckId=st1.result.author.checkId;

  // 3. Trigger one-click AI auto-fix: diagnostic prompt sent to same task, retryFrom + pendingRecollect persisted.
  const fixRes=await b.ui('author_autofix',{id:'race-fix',revision:'v1'});
  assert.equal(fixRes.ok,true,fixRes.message);
  assert.equal(b.config.author.pendingRecollect,true);
  assert.equal(b.config.author.retryFrom,firstCheckId);
  assert.equal(b.config.author.fixAttempt,1);
  const fixSend=b.calls.filter(c=>c.send).at(-1).send;
  assert.match(fixSend.text,/candidate.*status=graded/);
  assert.match(fixSend.text,/race-fix/);

  // 4. Authoring task repairs grade.py in the same workspace and finishes.
  await fs.writeFile(path.join(staged,'author/grade.py'),GOOD_GRADER);
  b.runs.get(b.config.author.runId).status='completed';

  const st2=await b.ui('status');
  assert.equal(st2.ok,true);
  assert.equal(st2.result.author.status,'calibrated');
  assert.equal(st2.result.author.calibration.ok,true);
  assert.equal(st2.result.author.pendingRecollect,undefined);
  // Superseded failed calibration is deduplicated from drafts list while preserved on disk.
  assert.equal(st2.result.drafts.length,1);
  assert.notEqual(st2.result.drafts[0].checkId,firstCheckId);
  assert.equal(st2.result.drafts[0].passed,true);
  assert.equal(st2.result.drafts[0].displayName,'异步队列竞态修复');
  assert.equal(st2.result.drafts[0].targetSuiteName,'我的工程实战题库');
  await fs.access(path.join(root,'eval-lab-data/calibrations',firstCheckId,'calibration.json'));
  const draftDirEntries=await fs.readdir(path.join(root,'eval-lab-data/drafts/race-fix/v1'));
  assert.equal(draftDirEntries.some(n=>n.startsWith('.authored-')),false);

  // 5. Draft preview exposes TASK.md, scoring groups, and calibration report before freezing.
  const prevRes=await b.ui('draft_preview',{draftId:'race-fix',revision:'v1'});
  assert.equal(prevRes.ok,true,prevRes.message);
  assert.match(prevRes.result.taskMd.text,/Fix the bug in answer\.txt/);
  assert.equal(prevRes.result.spec.groups.length,1);
  assert.equal(prevRes.result.displayName,'异步队列竞态修复');

  // 6. Freeze directly into the target custom suite; clears active author card cleanly.
  const frzRes=await b.ui('freeze',{checkId:st2.result.drafts[0].checkId,suiteName:'我的工程实战题库'});
  assert.equal(frzRes.ok,true,frzRes.message);
  assert.equal(frzRes.result.key,'custom:race-fix@v1');
  assert.match(frzRes.result.suiteBankId,/^suite:/);
  assert.equal(b.config.author,null);

  const st3=await b.ui('status');
  const suiteBank=st3.result.banks.find(x=>x.id===frzRes.result.suiteBankId);
  assert.ok(suiteBank,'custom suite must appear in runnable banks');
  assert.equal(suiteBank.name,'我的工程实战题库');
  assert.equal(suiteBank.customSuite,true);
  assert.equal(suiteBank.questions.length,1);
  // Grouped custom question is not duplicated as a standalone bank entry.
  assert.equal(st3.result.banks.some(x=>x.id==='custom:race-fix@v1'),false);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});

test('fork-in-UI stages seed files, custom suites group multiple questions, export produces importable offline bank zip, and delete preserves runs',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'eval-suites-'));
 const ws=path.join(root,'host-ws');
 await fs.mkdir(ws,{recursive:true});
 try{
  // Create & freeze two custom questions first.
  for(const [qid,title]of [['q-alpha','Alpha Task'],['q-beta','Beta Task']]){
   const d=await dispatch('draft',{root,id:qid,revision:'v1',records:[{sessionId:'s',text:'material '+qid}]});
   await populateQuestionTree(d.directory,{id:qid,revision:'v1',title});
   const cal=await dispatch('calibrate',{root,id:qid,revision:'v1'});
   assert.equal(cal.ok,true);
   const frz=await dispatch('freeze',{root,checkId:cal.checkId});
   assert.equal(frz.key,`custom:${qid}@v1`);
  }
  // Write a fake historical graded run for q-alpha to confirm deletion never wipes scores.
  const runDir=path.join(root,'eval-lab-data/runs/keep-me-run');
  await fs.mkdir(runDir,{recursive:true});
  await fs.writeFile(path.join(runDir,'result.json'),JSON.stringify({runId:'keep-me-run',questionId:'q-alpha',revision:'v1',model:'m',status:'graded',score:1,scoreExact:'1'}));

  const b=await loadMainBridge({root,_taskWorkspace:ws});
  // Group both into a custom suite.
  const saveRes=await b.ui('save_custom_suite',{name:'双题实战套卷',description:'涵盖 Alpha 与 Beta',questionKeys:['custom:q-alpha@v1','custom:q-beta@v1']});
  assert.equal(saveRes.ok,true,saveRes.message);
  const suiteId=saveRes.result.suite.id;
  const st=await b.ui('status');
  const suiteBank=st.result.banks.find(x=>x.id==='suite:'+suiteId);
  assert.equal(suiteBank.questions.length,2);
  assert.equal(st.result.customQuestions.length,2);

  // Rename q-alpha.
  const renRes=await b.ui('rename_custom_question',{key:'custom:q-alpha@v1',name:'Alpha 重命名版'});
  assert.equal(renRes.ok,true);
  assert.equal((await b.ui('status')).result.customQuestions.find(q=>q.key==='custom:q-alpha@v1').displayName,'Alpha 重命名版');

  // Fork q-alpha from UI: auto-picks revision v2 and author_stage copies seed files into host workspace.
  const forkRes=await b.ui('author',{forkFromQuestion:'custom:q-alpha@v1',changeNote:'Add edge case'});
  assert.equal(forkRes.ok,true,forkRes.message);
  assert.equal(b.config.author.id,'q-alpha');
  assert.equal(b.config.author.revision,'v2');
  const stagedDir=(await dispatch('author_stage',{root,id:'q-alpha',revision:'v2',taskId:b.config.author.taskId,workspace:ws})).directory;
  const stagedTask=await fs.readFile(path.join(stagedDir,'candidate/TASK.md'),'utf8');
  assert.match(stagedTask,/Fix the bug/);

  // Discard the forked draft after marking run terminal.
  b.runs.get(b.config.author.runId).status='completed';
  const discRes=await b.ui('discard_draft',{id:'q-alpha',revision:'v2'});
  assert.equal(discRes.ok,true,discRes.message);
  assert.equal(b.config.author,null);
  await assert.rejects(fs.access(path.join(root,'eval-lab-data/drafts/q-alpha/v2')),{code:'ENOENT'});

  // Export custom bank zip -> unpack -> verify importable via dispatch('bank') and zero sources.private.json!
  const expRes=await b.ui('export_custom_bank',{keys:['custom:q-alpha@v1','custom:q-beta@v1'],name:'双题实战套卷'});
  assert.equal(expRes.ok,true,expRes.message);
  assert.equal(expRes.result.saved,true);
  assert.equal(expRes.result.questionCount,2);
  const written=b.libraryWrites.at(-1);
  const zipPath=path.join(root,'exported.zip');
  await fs.writeFile(zipPath,Buffer.from(written.content,'base64'));
  const unpackDir=path.join(root,'unpacked');
  await fs.mkdir(unpackDir,{recursive:true});
  const pyUnzip=await runCommand('python3',['-c',"import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); names=z.namelist(); assert not any('sources.private.json' in n for n in names); z.extractall(sys.argv[2]); print(names[0].split('/')[0])",zipPath,unpackDir]);
  assert.equal(pyUnzip.code,0,pyUnzip.stderr);
  const extractedBank=path.join(unpackDir,pyUnzip.stdout.trim());
  const importedCatalog=await dispatch('bank',{root,importedBanks:[{id:'imp1',path:extractedBank}]});
  assert.deepEqual(importedCatalog.errors,[]);
  const impQs=importedCatalog.questions.filter(q=>q.key.startsWith('imported:imp1:'));
  assert.equal(impQs.length,2);

  // Delete q-alpha -> refused while active in batch, succeeds when idle, removes from suite, preserves runs!
  b.setConfig(c=>({...c,batch:{id:'b1',status:'running',items:[{question:'custom:q-alpha@v1',status:'running'}]}}));
  const blockedDel=await b.ui('delete_custom_question',{key:'custom:q-alpha@v1'});
  assert.equal(blockedDel.ok,false);
  assert.match(blockedDel.message,/正在评测/);
  b.setConfig(c=>({...c,batch:null}));

  const delRes=await b.ui('delete_custom_question',{key:'custom:q-alpha@v1'});
  assert.equal(delRes.ok,true,delRes.message);
  assert.equal(delRes.result.removed,true);
  const afterDel=await b.ui('status');
  assert.equal(afterDel.result.customQuestions.length,1);
  assert.equal(afterDel.result.customQuestions[0].key,'custom:q-beta@v1');
  // Historical run preserved!
  await fs.access(path.join(runDir,'result.json'));

  // Dissolving custom suite keeps underlying custom:q-beta@v1 intact as standalone bank.
  const delSuite=await b.ui('delete_custom_suite',{id:suiteId});
  assert.equal(delSuite.ok,true);
  const afterDissolve=await b.ui('status');
  assert.ok(afterDissolve.result.banks.some(x=>x.id==='custom:q-beta@v1'&&x.customQuestion===true));
 }finally{await fs.rm(root,{recursive:true,force:true});}
});

test('author_allow_write recovers pending plan-mode permission without duplicate task creation',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'eval-perm-'));
 const ws=path.join(root,'host-ws');
 await fs.mkdir(ws,{recursive:true});
 try{
  const b=await loadMainBridge({root,_taskWorkspace:ws,_initialPerm:'plan',_denyFirstWrite:true});
  const first=await b.ui('author',{id:'perm-q',revision:'v1',name:'权限测试题',records:[{sessionId:'s',text:'material'}]});
  assert.equal(first.ok,false);
  assert.equal(b.config.author.permissionPending,true);
  const st=await b.ui('status');
  assert.equal(st.result.author.canAllowWrite,true);
  const recover=await b.ui('author_allow_write');
  assert.equal(recover.ok,true,recover.message);
  assert.equal(b.calls.filter(c=>c.create).length,1,'must not create a duplicate authoring task');
  assert.equal(b.calls.filter(c=>c.requestWriteAccess).length,2);
  assert.equal(b.config.author.permissionPending,false);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});

test('all new authoring & custom-suite static texts and dynamic diagnostics translate to English cleanly',async()=>{
 const html=await fs.readFile(path.join(__dirname,'../main-view.html'),'utf8');
 const texts=[...html.matchAll(/>([^<]+)</g)].map(m=>m[1].trim()).filter(t=>/[\u3400-\u9fff]/.test(t));
 for(const t of texts){
  assert.equal(translate('zh-CN',t),t);
  assert.doesNotMatch(translate('en',t),/[\u3400-\u9fff]/,'Missing English translation for HTML text: '+t);
 }
 for(const phrase of [
  '自定义题库，多题组合评测',
  '当前出题草稿未关联可自动修复的后台出题任务。',
  '仅在出题或校准未通过时可发起自动修复。',
  '已把校准失败详情发回出题任务，AI 正在自动修复并准备重新校准。',
  '已导出离线题包「{file}」（{count} 道题，解压后可通过「导入题库」载入）。',
  '已删除私人题目「{name}」（历史评测成绩已保留）。',
  '再次让 AI 自动修复并重校 (第 {n} 轮)',
  '三组校准通过 · 待发布',
 ]){
  assert.doesNotMatch(translate('en',phrase,{file:'bank.zip',count:2,name:'Demo',n:2}),/[\u3400-\u9fff]/,phrase);
 }
});
