const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),vm=require('node:vm');
const {dispatch,files}=require('../node/engine.cjs');
const {sha,candidateHash}=require('../lib/core.cjs');
const {DEFAULT_INDEX_URL}=require('../node/online.cjs');

async function makeQuestionBank(dir,{id,revision,title,candidateText,graderPy,spec}){
 const qRel=`questions/${id}/${revision}`,qDir=path.join(dir,qRel);
 await fs.mkdir(path.join(qDir,'candidate'),{recursive:true});
 await fs.mkdir(path.join(qDir,'author'),{recursive:true});
 await fs.writeFile(path.join(qDir,'candidate/solution.txt'),candidateText,'utf8');
 await fs.writeFile(path.join(qDir,'author/grade.py'),graderPy,'utf8');
 await fs.writeFile(path.join(qDir,'question.json'),JSON.stringify(spec,null,2),'utf8');
 const fileMap=await files(qDir);
 const q={key:`${id}@${revision}`,title,revision,path:qRel,sourceManifestSha256:sha(JSON.stringify(fileMap)),files:fileMap};
 await fs.writeFile(path.join(dir,'distribution.json'),JSON.stringify({format:'eval-lab-bank-v1',questions:[q]},null,2),'utf8');
 return {q,distributionHash:sha(JSON.stringify(fileMap)),candidateSha256:candidateHash(fileMap)};
}

test('offline re-grade verifies byte-identical candidate hashes, preserves telemetry, is idempotent, and rejects changed candidates or tampered submissions',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'eval-regrade-'));
 try{
  const specBase=(id,revision,title)=>({id,revision,title,scoringVersion:'v1',groups:[{id:'main',weight:'1',mode:'ratio',items:['a','b']}]});
  const graderWithScore=bPass=>`import json, pathlib, sys
ws, out = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
text = (ws / 'solution.txt').read_text(encoding='utf-8').strip()
ok = text == 'fixed'
out.write_text(json.dumps({'status':'graded','items':{'a':bool(ok),'b':bool(ok and ${bPass})}}), encoding='utf-8')
`;
  const v3SameDir=path.join(root,'bank-v3-same'),v4SameDir=path.join(root,'bank-v4-same');
  const v3DiffDir=path.join(root,'bank-v3-diff'),v4DiffDir=path.join(root,'bank-v4-diff');
  const v3Same=await makeQuestionBank(v3SameDir,{id:'demo',revision:'v1',title:'Demo',candidateText:'initial\n',graderPy:graderWithScore('False'),spec:specBase('demo','v1','Demo')});
  const v4Same=await makeQuestionBank(v4SameDir,{id:'demo',revision:'v2',title:'Demo v2',candidateText:'initial\n',graderPy:graderWithScore('True'),spec:specBase('demo','v2','Demo v2')});
  const v3Diff=await makeQuestionBank(v3DiffDir,{id:'changed',revision:'v1',title:'Changed',candidateText:'old-prompt\n',graderPy:graderWithScore('False'),spec:specBase('changed','v1','Changed')});
  const v4Diff=await makeQuestionBank(v4DiffDir,{id:'changed',revision:'v2',title:'Changed v2',candidateText:'new-prompt\n',graderPy:graderWithScore('True'),spec:specBase('changed','v2','Changed v2')});

  assert.equal(v3Same.candidateSha256,v4Same.candidateSha256);
  assert.notEqual(v3Diff.candidateSha256,v4Diff.candidateSha256);

  const importedBanks=[
   {id:'v3s',path:v3SameDir},{id:'v4s',path:v4SameDir},
   {id:'v3d',path:v3DiffDir},{id:'v4d',path:v4DiffDir},
  ];
  // Prepare and grade both v3 runs with telemetry (duration, tokens, costUSD).
  const pSame=await dispatch('prepare',{root,importedBanks,question:'imported:v3s:demo@v1',model:'model-a',harness:'codex',effort:'high',provider:'openai',permissionMode:'auto'});
  await fs.writeFile(path.join(pSame.workspace,'solution.txt'),'fixed\n','utf8');
  const gSame=await dispatch('grade',{root,importedBanks,runId:pSame.runId,receipt:{channel:'Orca Worker',sessionId:'sess-1',startedAt:1000,completedAt:61000,timingBasis:'host-activity',usage:{tokens:125000,costUSD:0.42,costBasis:'host-reported'}}});
  assert.equal(gSame.status,'graded');assert.equal(gSame.score,0.5);

  const pDiff=await dispatch('prepare',{root,importedBanks,question:'imported:v3d:changed@v1',model:'model-a',harness:'codex',effort:'high',provider:'openai',permissionMode:'auto'});
  await fs.writeFile(path.join(pDiff.workspace,'solution.txt'),'fixed\n','utf8');
  const gDiff=await dispatch('grade',{root,importedBanks,runId:pDiff.runId,receipt:{channel:'Orca Worker',sessionId:'sess-2',startedAt:1000,completedAt:31000,timingBasis:'host-activity',usage:{tokens:50000,costUSD:0.15,costBasis:'host-reported'}}});
  assert.equal(gDiff.status,'graded');

  // Plan: only demo@v2 (identical candidate) is eligible; changed@v2 (modified candidate) is excluded.
  const targets=[
   {key:'demo@v2',questionId:'demo',title:'Demo v2',revision:'v2',releaseHash:v4Same.q.sourceManifestSha256,distributionHash:v4Same.distributionHash,candidateSha256:v4Same.candidateSha256,sourceKeys:[]},
   {key:'changed@v2',questionId:'changed',title:'Changed v2',revision:'v2',releaseHash:v4Diff.q.sourceManifestSha256,distributionHash:v4Diff.distributionHash,candidateSha256:v4Diff.candidateSha256,sourceKeys:[]},
  ];
  const plan1=await dispatch('regrade_plan',{root,importedBanks,targets});
  assert.equal(plan1.eligibleCount,1);
  assert.equal(plan1.questionCount,1);
  assert.equal(plan1.configCount,1);
  assert.deepEqual(plan1.questionKeys,['demo@v2']);
  assert.equal(plan1.items[0].sourceRunId,pSame.runId);

  // Reject direct regrade_run on changed@v2 (candidate mismatch).
  await assert.rejects(
   dispatch('regrade_run',{root,importedBanks,sourceRunId:pDiff.runId,question:'imported:v4d:changed@v2',batchId:'rg-bad'}),
   /candidate 文件不一致/,
  );

  // Execute real offline re-grade on demo@v2.
  const rg=await dispatch('regrade_run',{root,importedBanks,sourceRunId:pSame.runId,question:'imported:v4s:demo@v2',batchId:'rg-1'});
  assert.equal(rg.status,'graded');
  assert.equal(rg.score,1);
  assert.equal(rg.durationSeconds,60);
  assert.equal(rg.totalTokens,125000);
  assert.equal(rg.costUSD,0.42);
  assert.equal(rg.regradedFromRunId,pSame.runId);
  assert.equal(rg.regradedFromRevision,'v1');

  // Idempotency: second plan reports 0 eligible; second regrade_run reuses existing result.
  const plan2=await dispatch('regrade_plan',{root,importedBanks,targets});
  assert.equal(plan2.eligibleCount,0);
  const rgAgain=await dispatch('regrade_run',{root,importedBanks,sourceRunId:pSame.runId,question:'imported:v4s:demo@v2',batchId:'rg-2'});
  assert.equal(rgAgain.reused,true);
  assert.equal(rgAgain.runId,rg.runId);

  // Original v3 score remains untouched on disk.
  const allRuns=await dispatch('runs',{root});
  assert.equal(allRuns.find(r=>r.runId===pSame.runId).score,0.5);
  assert.equal(allRuns.find(r=>r.runId===rg.runId).score,1);

  // Tampering a byte in source submission snapshot fails closed.
  const v4ThirdDir=path.join(root,'bank-v4-third');
  await makeQuestionBank(v4ThirdDir,{id:'demo',revision:'v3',title:'Demo v3',candidateText:'initial\n',graderPy:graderWithScore('True'),spec:specBase('demo','v3','Demo v3')});
  const execMeta=JSON.parse(await fs.readFile(path.join(root,'eval-lab-data/runs',pSame.runId,'grader-execution.json'),'utf8'));
  await fs.writeFile(path.join(root,'eval-lab-data/runs',pSame.runId,execMeta.attempt,'submission/solution.txt'),'tampered\n','utf8');
  await assert.rejects(
   dispatch('regrade_run',{root,importedBanks:[...importedBanks,{id:'v4t',path:v4ThirdDir}],sourceRunId:pSame.runId,question:'imported:v4t:demo@v3',batchId:'rg-tamper'}),
   /快照校验失败/,
  );
 }finally{await fs.rm(root,{recursive:true,force:true});}
});

test('delete_historical_bank removes only exclusive runs/banks/index and preserves runs shared with other suites',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'eval-delete-hist-'));
 try{
  const realRoot=await fs.realpath(root),onlineDir=path.join(realRoot,'eval-lab-data/online');
  const mkArt=(tag,hex)=>({name:`${hex}.zip`,meta:{url:`https://github.com/makecindy/eval-bank/releases/download/${tag}/${hex}.zip`,sha256:hex,bytes:100,expandedBytes:200}});
  const qShared={key:'shared@v1',title:'Shared',revision:'v1',path:'questions/shared/v1',sourceManifestSha256:'1'.repeat(64),files:{'candidate/a.txt':'1'.repeat(64),'question.json':'1'.repeat(64)},layers:[{artifact:'a'.repeat(64)+'.zip',mount:''}]};
  const qV2Only={key:'v2only@v1',title:'V2 Only',revision:'v1',path:'questions/v2only/v1',sourceManifestSha256:'2'.repeat(64),files:{'candidate/b.txt':'2'.repeat(64),'question.json':'2'.repeat(64)},layers:[{artifact:'b'.repeat(64)+'.zip',mount:''}]};
  const qV3Only={key:'v3only@v1',title:'V3 Only',revision:'v1',path:'questions/v3only/v1',sourceManifestSha256:'3'.repeat(64),files:{'candidate/c.txt':'3'.repeat(64),'question.json':'3'.repeat(64)},layers:[{artifact:'c'.repeat(64)+'.zip',mount:''}]};

  const writeSuite=async(tag,qs,artSpecs)=>{
   const url=`https://github.com/makecindy/eval-bank/releases/download/${tag}/index.json`;
   const artifacts=Object.fromEntries(artSpecs.map(h=>{const a=mkArt(tag,h);return [a.name,a.meta];}));
   const raw=JSON.stringify({format:'eval-lab-online-v1',platform:'any',suite:tag,artifacts,questions:qs});
   const indexId=sha(raw);
   await fs.mkdir(path.join(onlineDir,'indices',indexId),{recursive:true});
   await fs.writeFile(path.join(onlineDir,'indices',indexId,'index.json'),JSON.stringify({url,raw}));
   for(const q of qs){
    const rel=sha(JSON.stringify(q)),bDir=path.join(onlineDir,'banks',rel);
    await fs.mkdir(bDir,{recursive:true});
    await fs.writeFile(path.join(bDir,'distribution.json'),JSON.stringify({format:'eval-lab-bank-v1',platform:'any',suite:tag,online:{indexId,url},questions:[q]}));
   }
   return {indexId,url};
  };

  const v2=await writeSuite('cindy-eval-v2-20991206',[qShared,qV2Only],['a'.repeat(64),'b'.repeat(64)]);
  const v3=await writeSuite('cindy-eval-v3-20991210',[qShared,qV3Only],['a'.repeat(64),'c'.repeat(64)]);

  const writeRun=async(runId,q)=>{
   const rel=sha(JSON.stringify(q)),bankPath=path.join(onlineDir,'banks',rel);
   const rDir=path.join(realRoot,'eval-lab-data/runs',runId);
   await fs.mkdir(rDir,{recursive:true});
   await fs.writeFile(path.join(rDir,'result.json'),JSON.stringify({runId,bank:bankPath,question:q.key,questionId:q.key.split('@')[0],title:q.title,revision:q.revision,releaseHash:q.sourceManifestSha256,distributionHash:sha(JSON.stringify(q.files)),model:'m',provider:'p',harness:'codex',effort:'high',status:'graded',scoreExact:'1',gradedAt:'2026-12-10T00:00:00Z'}));
   return {rel,bankPath};
  };
  const rShared=await writeRun('run-shared',qShared);
  const rV2=await writeRun('run-v2',qV2Only);
  const rV3=await writeRun('run-v3',qV3Only);

  // Spin up main.js bridge wired directly to real engine.cjs dispatch!
  let bc,cfg={root:realRoot};const replies=[];
  const cindy={
   downloads:{start:async()=>({ok:true,token:'t'})},
   library:async x=>{if(x.op==='write'){cfg=JSON.parse(x.content);return {ok:true};}return {ok:true,content:JSON.stringify(cfg)};},
   node:{request:async x=>({ok:true,result:await dispatch(x.method,x.params)})},
   tasks:{capabilities:async()=>({operations:['create','send','getRun']})},
   onHostMessage(){},send:async()=>{},
  };
  const mainCode=await fs.readFile(path.join(__dirname,'../main.js'),'utf8');
  vm.runInNewContext(mainCode,{cindy,crypto,fetch:async url=>url==='agent-models'?{ok:true,status:200,json:async()=>({ok:true,models:[]})}:url==='bank/official.json'?{ok:true,json:async()=>[]}:{ok:true,json:async()=>[{key:'fresh@v1',title:'Fresh',revision:'v1',releaseHash:'9'.repeat(64),distributionHash:'9'.repeat(64),installedKey:'online:'+'9'.repeat(64)+':fresh@v1'}]},BroadcastChannel:class{constructor(){bc=this;}postMessage(x){replies.push(x);}},Map,Error,JSON,Date,Set});
  const ui=async(id,action,args={})=>{await bc.onmessage({data:{type:'request',id,action,args}});return replies.find(r=>r.id===id);};

  // Refuses deleting active default bank.
  const badDel=await ui('del-default','delete_historical_bank',{bankId:'default'});
  assert.equal(badDel.ok,false);

  // Delete archived v2: removes v2only run, v2only bank, and v2 index; preserves shared run & bank for v3!
  const delV2=await ui('del-v2','delete_historical_bank',{bankId:'history-suite:'+v2.indexId});
  assert.equal(delV2.ok,true);
  assert.equal(delV2.result.deletedRuns,1);
  assert.equal(delV2.result.preservedSharedRuns,1);
  assert.equal(delV2.result.deletedBanks,1);
  assert.equal(delV2.result.deletedIndex,true);

  await assert.rejects(fs.access(path.join(realRoot,'eval-lab-data/runs/run-v2')));
  await assert.rejects(fs.access(path.join(onlineDir,'banks',rV2.rel)));
  await assert.rejects(fs.access(path.join(onlineDir,'indices',v2.indexId)));
  await fs.access(path.join(realRoot,'eval-lab-data/runs/run-shared'));
  await fs.access(path.join(onlineDir,'banks',rShared.rel));
  await fs.access(path.join(realRoot,'eval-lab-data/runs/run-v3'));
  await fs.access(path.join(onlineDir,'banks',rV3.rel));

  // Verify status now lists ONLY v3 in historicalBanks (v2 is completely gone).
  const st=await ui('st-after','status');
  assert.equal(st.ok,true);
  assert.deepEqual(JSON.parse(JSON.stringify(st.result.historicalBanks.map(b=>b.id))),['history-suite:'+v3.indexId]);
  assert.ok(DEFAULT_INDEX_URL.includes('cindy-eval-v4'));
 }finally{await fs.rm(root,{recursive:true,force:true});}
});

test('main.js regrade_preview, regrade_start, and status.regrade coordinate download confirmation, progress broadcasts, and zero-cost offline re-grading',async()=>{
 const candSha='a'.repeat(64),relHex='b'.repeat(64),idxHex='c'.repeat(64);
 const defaultEntries=[
  {key:'demo@v2',title:'Demo v2',revision:'v2',releaseHash:'2'.repeat(64),distributionHash:'2'.repeat(64),candidateSha256:candSha,installedKey:`online:${relHex}:demo@v2`},
  {key:'brand-new@v1',title:'Brand New',revision:'v1',releaseHash:'3'.repeat(64),distributionHash:'3'.repeat(64),candidateSha256:'d'.repeat(64),installedKey:`online:${'e'.repeat(64)}:brand-new@v1`},
 ];
 let bc,cfg={root:'/selected'},installed=false,regradedDone=false;
 const replies=[],progressEvents=[],regradeRunCalls=[];
 const cindy={
  downloads:{start:async()=>({ok:true,token:'dl-tok'})},
  library:async x=>{if(x.op==='write'){cfg=JSON.parse(x.content);return {ok:true};}return {ok:true,content:JSON.stringify(cfg)};},
  node:{request:async x=>{
   if(x.method==='bank')return {ok:true,result:{questions:installed?[{key:`online:${relHex}:demo@v2`,questionId:'demo',title:'Demo v2',revision:'v2',releaseHash:'2'.repeat(64),distributionHash:'2'.repeat(64),candidateSha256:candSha,sourceKey:'src-v4-demo',sourceIndexUrl:DEFAULT_INDEX_URL}]:[],onlineSuites:[]}};
   if(x.method==='runs')return {ok:true,result:[{runId:'src-run-1',sourceKey:'src-v3-demo',questionId:'demo',question:'Demo',revision:'v1',releaseHash:'1'.repeat(64),distributionHash:'1'.repeat(64),model:'gpt-6',provider:'openai',harness:'codex',effort:'high',status:'graded',scoreExact:'1/2',gradedAt:'2026-12-10T00:00:00Z'}]};
   if(x.method==='drafts')return {ok:true,result:[]};
   if(x.method==='online_cached')return {ok:true,result:{questions:[]}};
   if(x.method==='online_inspect')return {ok:true,result:{indexId:idxHex,pinned:true,questions:[{key:'demo@v2',title:'Demo v2',revision:'v2',questionId:'demo',releaseHash:'2'.repeat(64),distributionHash:'2'.repeat(64),candidateSha256:candSha,installedKey:`online:${relHex}:demo@v2`,bytes:4096,expandedBytes:8192}]}};
   if(x.method==='online_begin')return {ok:true,result:{operationId:'op-1'}};
   if(x.method==='online_step'){if(!installed&&!x.downloadTokens)return {ok:true,result:{done:false,phase:'copy'}};installed=true;return {ok:true,result:{done:true,result:{bank:`/online/banks/${relHex}`,key:'demo@v2'}}};}
   if(x.method==='online_plan')return {ok:true,result:{artifacts:[{sha256:'f'.repeat(64),url:`https://github.com/makecindy/eval-bank/releases/download/cindy-eval-v4-20261212/${'f'.repeat(64)}.zip`,bytes:4096}]}};
   if(x.method==='online_cancel')return {ok:true,result:{ok:true}};
   if(x.method==='regrade_plan')return {ok:true,result:regradedDone?{eligibleCount:0,questionCount:0,configCount:0,questionKeys:[],items:[]}:{eligibleCount:1,questionCount:1,configCount:1,questionKeys:['demo@v2'],items:[{targetKey:'demo@v2',targetTitle:'Demo v2',targetRevision:'v2',sourceRunId:'src-run-1',sourceRevision:'v1',sourceStatus:'graded',model:'gpt-6',effort:'high',harness:'codex',provider:'openai',configKey:'cfg-1'}]}};
   if(x.method==='regrade_run'){regradeRunCalls.push(x.params);regradedDone=true;return {ok:true,result:{runId:'new-run-1',status:'graded',score:0.9,scoreExact:'9/10',regradedFromRunId:'src-run-1',regradedFromRevision:'v1'}};}
   return {ok:true,result:{ok:true}};
  }},
  tasks:{capabilities:async()=>({operations:['create','send','getRun']})},
  onHostMessage(){},send:async()=>{},
 };
 const mainCode=await fs.readFile(path.join(__dirname,'../main.js'),'utf8');
 vm.runInNewContext(mainCode,{cindy,crypto,fetch:async url=>url==='agent-models'?{ok:true,status:200,json:async()=>({ok:true,models:[]})}:url==='bank/official.json'?{ok:true,json:async()=>[]}:{ok:true,json:async()=>defaultEntries},BroadcastChannel:class{constructor(){bc=this;}postMessage(x){if(x?.type==='regrade-progress')progressEvents.push(x.regrade);replies.push(x);}},Map,Error,JSON,Date,Set});
 const ui=async(id,action,args={})=>{await bc.onmessage({data:{type:'request',id,action,args}});return replies.find(r=>r.id===id);};

 const st1=await ui('st1','status');
 assert.equal(st1.ok,true);
 assert.equal(st1.result.regrade.eligibleCount,1);
 assert.equal(st1.result.regrade.questionCount,1);
 assert.equal(st1.result.regrade.active,false);

 const prev=await ui('prev','regrade_preview');
 assert.equal(prev.ok,true);
 assert.equal(prev.result.eligibleCount,1);
 assert.equal(prev.result.download.needsDownload,true);
 assert.equal(prev.result.download.indexId,idxHex);

 const start=await ui('go','regrade_start',{downloadConfirmed:true,expectedIndexId:idxHex});
 assert.equal(start.ok,true);
 assert.equal(start.result.completed,1);
 assert.equal(start.result.graded,1);
 assert.equal(start.result.errors,0);
 assert.equal(regradeRunCalls.length,1);
 assert.equal(regradeRunCalls[0].sourceRunId,'src-run-1');
 assert.equal(regradeRunCalls[0].question,`online:${relHex}:demo@v2`);
 assert.ok(progressEvents.some(e=>e?.phase==='downloading'));
 assert.ok(progressEvents.some(e=>e?.phase==='grading'&&e.current===1&&e.total===1));
 assert.equal(progressEvents.at(-1),null);

 const st2=await ui('st2','status');
 assert.equal(st2.result.regrade,null);
});

test('offline re-grade retries environment_invalid attempts after environment recovery while preserving failed records',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'eval-regrade-retry-'));
 try{
  const realRoot=await fs.realpath(root),depStateFile=path.join(realRoot,'dep-state.txt');
  const specBase=(revision,title)=>({id:'demo',revision,title,scoringVersion:'v1',groups:[{id:'main',weight:'1',mode:'ratio',items:['a','b']}]});
  const v3Grader=`import json, pathlib, sys
ws, out = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
ok = (ws / 'solution.txt').read_text(encoding='utf-8').strip() == 'fixed'
out.write_text(json.dumps({'status':'graded','items':{'a':bool(ok),'b':False}}), encoding='utf-8')
`;
  const v4Grader=`import json, pathlib, sys
ws, out = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
flag = pathlib.Path(${JSON.stringify(depStateFile)})
if not flag.exists():
 sys.exit(1)
mode = flag.read_text(encoding='utf-8').strip()
if mode == 'blocked':
 out.write_text(json.dumps({'status':'environment_invalid','reason':'dep temporarily blocked'}), encoding='utf-8')
 sys.exit(0)
ok = (ws / 'solution.txt').read_text(encoding='utf-8').strip() == 'fixed'
out.write_text(json.dumps({'status':'graded','items':{'a':bool(ok),'b':bool(ok)}}), encoding='utf-8')
`;
  const v3Dir=path.join(realRoot,'bank-v3'),v4Dir=path.join(realRoot,'bank-v4');
  await makeQuestionBank(v3Dir,{id:'demo',revision:'v1',title:'Demo',candidateText:'initial\n',graderPy:v3Grader,spec:specBase('v1','Demo')});
  const v4=await makeQuestionBank(v4Dir,{id:'demo',revision:'v2',title:'Demo v2',candidateText:'initial\n',graderPy:v4Grader,spec:specBase('v2','Demo v2')});
  const importedBanks=[{id:'v3',path:v3Dir},{id:'v4',path:v4Dir}];

  const prep=await dispatch('prepare',{root:realRoot,importedBanks,question:'imported:v3:demo@v1',model:'model-a',harness:'codex',effort:'high',provider:'openai',permissionMode:'auto'});
  await fs.writeFile(path.join(prep.workspace,'solution.txt'),'fixed\n','utf8');
  const gradedV3=await dispatch('grade',{root:realRoot,importedBanks,runId:prep.runId,receipt:{channel:'Orca Worker',sessionId:'sess-retry',startedAt:1000,completedAt:31000,timingBasis:'host-activity',usage:{tokens:1000,costUSD:0.05,costBasis:'host-reported'}}});
  assert.equal(gradedV3.status,'graded');
  assert.equal(gradedV3.score,0.5);

  const targets=[{key:'demo@v2',questionId:'demo',title:'Demo v2',revision:'v2',releaseHash:v4.q.sourceManifestSha256,distributionHash:v4.distributionHash,candidateSha256:v4.candidateSha256,sourceKeys:[]}];
  assert.equal((await dispatch('regrade_plan',{root:realRoot,importedBanks,targets})).eligibleCount,1);

  // Attempt 1: grader exits non-zero -> environment_invalid; must remain retryable.
  const rgCrash=await dispatch('regrade_run',{root:realRoot,importedBanks,sourceRunId:prep.runId,question:'imported:v4:demo@v2',batchId:'rg-crash'});
  assert.equal(rgCrash.status,'environment_invalid');
  assert.equal(rgCrash.reused,undefined);
  const planAfterCrash=await dispatch('regrade_plan',{root:realRoot,importedBanks,targets});
  assert.equal(planAfterCrash.eligibleCount,1);
  assert.equal(planAfterCrash.items[0].sourceRunId,prep.runId);

  // Attempt 2: grader returns explicit environment_invalid JSON -> must not reuse rgCrash and must stay retryable.
  await fs.writeFile(depStateFile,'blocked','utf8');
  const rgBlocked=await dispatch('regrade_run',{root:realRoot,importedBanks,sourceRunId:prep.runId,question:'imported:v4:demo@v2',batchId:'rg-blocked'});
  assert.equal(rgBlocked.status,'environment_invalid');
  assert.equal(rgBlocked.reused,undefined);
  assert.notEqual(rgBlocked.runId,rgCrash.runId);
  const planAfterBlocked=await dispatch('regrade_plan',{root:realRoot,importedBanks,targets});
  assert.equal(planAfterBlocked.eligibleCount,1);
  assert.equal(planAfterBlocked.items[0].sourceRunId,prep.runId);

  // Attempt 3: environment recovered -> regrade_run succeeds, keeps old invalid records, and becomes idempotent.
  await new Promise(r=>setTimeout(r,15));
  await fs.writeFile(depStateFile,'ready','utf8');
  const rgOk=await dispatch('regrade_run',{root:realRoot,importedBanks,sourceRunId:prep.runId,question:'imported:v4:demo@v2',batchId:'rg-ok'});
  assert.equal(rgOk.status,'graded');
  assert.equal(rgOk.score,1);
  assert.equal(rgOk.reused,undefined);
  assert.notEqual(rgOk.runId,rgCrash.runId);
  assert.notEqual(rgOk.runId,rgBlocked.runId);
  assert.equal(rgOk.regradedFromRunId,prep.runId);

  const runs=await dispatch('runs',{root:realRoot});
  assert.equal(runs.find(r=>r.runId===rgCrash.runId)?.status,'environment_invalid');
  assert.equal(runs.find(r=>r.runId===rgBlocked.runId)?.status,'environment_invalid');
  assert.equal(runs.find(r=>r.runId===rgOk.runId)?.status,'graded');
  assert.equal(runs.find(r=>r.runId===prep.runId)?.score,0.5);

  const st=await dispatch('standings',{root:realRoot,questions:[{key:'demo@v2',questionId:'demo',title:'Demo v2',revision:'v2',releaseHash:v4.q.sourceManifestSha256,distributionHash:v4.distributionHash}]});
  assert.equal(st.standings[0].total,1);
  assert.equal(st.standings[0].details[0].score,1);
  assert.equal(st.standings[0].details[0].attempts,3);
  assert.equal(st.standings[0].details[0].recentBlocked,false);
  assert.equal(st.runSummary.graded,1);
  assert.equal(st.runSummary.environment_invalid,2);

  assert.equal((await dispatch('regrade_plan',{root:realRoot,importedBanks,targets})).eligibleCount,0);
  const rgReused=await dispatch('regrade_run',{root:realRoot,importedBanks,sourceRunId:prep.runId,question:'imported:v4:demo@v2',batchId:'rg-reuse'});
  assert.equal(rgReused.reused,true);
  assert.equal(rgReused.runId,rgOk.runId);
  assert.equal(rgReused.score,1);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});

test('chained regrade preserves original runId and execution batchId after deleting intermediate archived runs',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'eval-regrade-chain-'));
 try{
  const specBase=(id,revision,title)=>({id,revision,title,scoringVersion:'v1',groups:[{id:'main',weight:'1',mode:'ratio',items:['a','b']}]});
  const graderWithScore=bPass=>`import json, pathlib, sys
ws, out = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
text = (ws / 'solution.txt').read_text(encoding='utf-8').strip()
ok = text == 'fixed'
out.write_text(json.dumps({'status':'graded','items':{'a':bool(ok),'b':bool(ok and ${bPass})}}), encoding='utf-8')
`;
  const b1=path.join(root,'bank-v1'),b2=path.join(root,'bank-v2'),b3=path.join(root,'bank-v3');
  await makeQuestionBank(b1,{id:'demo',revision:'v1',title:'Demo v1',candidateText:'initial\n',graderPy:graderWithScore('False'),spec:specBase('demo','v1','Demo v1')});
  await makeQuestionBank(b2,{id:'demo',revision:'v2',title:'Demo v2',candidateText:'initial\n',graderPy:graderWithScore('True'),spec:specBase('demo','v2','Demo v2')});
  await makeQuestionBank(b3,{id:'demo',revision:'v3',title:'Demo v3',candidateText:'initial\n',graderPy:graderWithScore('True'),spec:specBase('demo','v3','Demo v3')});
  const importedBanks=[{id:'v1',path:b1},{id:'v2',path:b2},{id:'v3',path:b3}];

  const p1=await dispatch('prepare',{root,importedBanks,question:'imported:v1:demo@v1',batchId:'batch-orig-1',model:'gpt-6.2-sol',harness:'codex',effort:'high',provider:'openai'});
  await fs.writeFile(path.join(p1.workspace,'solution.txt'),'fixed\n','utf8');
  const g1=await dispatch('grade',{root,importedBanks,runId:p1.runId,receipt:{channel:'Orca Worker',sessionId:'sess-1',startedAt:1000,completedAt:41000,timingBasis:'host-activity',usage:{tokens:80000}}});
  assert.equal(g1.status,'graded');
  assert.equal(g1.costUSD,null);

  const rg2=await dispatch('regrade_run',{root,importedBanks,sourceRunId:p1.runId,question:'imported:v2:demo@v2',batchId:'regrade-step-1'});
  assert.equal(rg2.status,'graded');
  assert.equal(rg2.batchId,'regrade-step-1');
  assert.equal(rg2.regradedFromRunId,p1.runId);
  assert.equal(rg2.originRunId,p1.runId);
  assert.equal(rg2.originBatchId,'batch-orig-1');
  assert.equal(rg2.regradedFromBatchId,'batch-orig-1');

  const rg3=await dispatch('regrade_run',{root,importedBanks,sourceRunId:rg2.runId,question:'imported:v3:demo@v3',batchId:'regrade-step-2'});
  assert.equal(rg3.status,'graded');
  assert.equal(rg3.batchId,'regrade-step-2');
  assert.equal(rg3.regradedFromRunId,rg2.runId);
  assert.equal(rg3.originRunId,p1.runId);
  assert.equal(rg3.originBatchId,'batch-orig-1');
  assert.equal(rg3.regradedFromBatchId,'batch-orig-1');

  const del=await dispatch('delete_historical_bank',{root,runIds:[rg2.runId,p1.runId]});
  assert.equal(del.deletedRuns,2);

  const remaining=await dispatch('runs',{root});
  assert.equal(remaining.length,1);
  assert.equal(remaining[0].runId,rg3.runId);
  assert.equal(remaining[0].regradedFromRunId,rg2.runId);
  assert.equal(remaining[0].originRunId,p1.runId);
  assert.equal(remaining[0].originBatchId,'batch-orig-1');
  assert.equal(remaining[0].regradedFromBatchId,'batch-orig-1');
 }finally{await fs.rm(root,{recursive:true,force:true});}
});

test('delete_runs safely deletes requested failed or batch runs, refuses while a batch is active, and keeps other runs intact',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'eval-delete-runs-'));
 try{
  const realRoot=await fs.realpath(root);
  const mkRun=async(runId,status)=>{
   const dir=path.join(realRoot,'eval-lab-data/runs',runId);
   await fs.mkdir(dir,{recursive:true});
   await fs.writeFile(path.join(dir,'result.json'),JSON.stringify({runId,bank:'/b',question:'demo@v1',questionId:'demo',title:'Demo',revision:'v1',releaseHash:'1'.repeat(64),distributionHash:'1'.repeat(64),model:'m',provider:'p',harness:'codex',effort:'high',status,scoreExact:status==='graded'?'1':null,gradedAt:'2026-12-12T00:00:00Z'}));
  };
  await mkRun('run-keep','graded');
  await mkRun('run-fail','failed');
  await mkRun('run-invalid','environment_invalid');

  let bc,cfg={root:realRoot,batch:{id:'active-b',status:'running',items:[]}};const replies=[];
  const cindy={
   downloads:{start:async()=>({ok:true,token:'t'})},
   library:async x=>{if(x.op==='write'){cfg=JSON.parse(x.content);return {ok:true};}return {ok:true,content:JSON.stringify(cfg)};},
   node:{request:async x=>({ok:true,result:await dispatch(x.method,x.params)})},
   tasks:{capabilities:async()=>({operations:['create','send','getRun']})},
   onHostMessage(){},send:async()=>{},
  };
  const mainCode=await fs.readFile(path.join(__dirname,'../main.js'),'utf8');
  vm.runInNewContext(mainCode,{cindy,crypto,fetch:async url=>url==='agent-models'?{ok:true,status:200,json:async()=>({ok:true,models:[]})}:url==='bank/official.json'?{ok:true,json:async()=>[]}:{ok:true,json:async()=>[]},BroadcastChannel:class{constructor(){bc=this;}postMessage(x){replies.push(x);}},Map,Error,JSON,Date,Set});
  const ui=async(id,action,args={})=>{await bc.onmessage({data:{type:'request',id,action,args}});return replies.find(r=>r.id===id);};

  const blocked=await ui('del-active','delete_runs',{runIds:['run-fail']});
  assert.equal(blocked.ok,false);

  cfg={root:realRoot,batch:{id:'done-b',status:'completed',items:[]}};
  const okDel=await ui('del-failed','delete_runs',{runIds:['run-fail','run-invalid']});
  assert.equal(okDel.ok,true);
  assert.equal(okDel.result.deletedRuns,2);

  await assert.rejects(fs.access(path.join(realRoot,'eval-lab-data/runs/run-fail')));
  await assert.rejects(fs.access(path.join(realRoot,'eval-lab-data/runs/run-invalid')));
  await fs.access(path.join(realRoot,'eval-lab-data/runs/run-keep'));
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
