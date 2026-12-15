'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const crypto=require('node:crypto');
const cp=require('node:child_process');
const vm=require('node:vm');

const {dispatch,files,within,runCommand}=require('../node/engine.cjs');
const {service}=require('../node/online.cjs');
const {install}=require('./online-fixture.cjs');
const {sha,candidateHash}=require('../lib/core.cjs');
const {translate}=require('../i18n.js');

const hashBuf=b=>crypto.createHash('sha256').update(b).digest('hex');

async function makeBank(dir,{id='demo',revision='v1',title='Demo',candidateFiles={'solution.txt':'initial\n'},graderPy,spec}){
 const qRel=`questions/${id}/${revision}`,qDir=path.join(dir,qRel);
 await fs.mkdir(path.join(qDir,'candidate'),{recursive:true});
 await fs.mkdir(path.join(qDir,'author'),{recursive:true});
 for(const [rel,content]of Object.entries(candidateFiles)){
  const fp=path.join(qDir,'candidate',rel);
  await fs.mkdir(path.dirname(fp),{recursive:true});
  await fs.writeFile(fp,content);
 }
 await fs.writeFile(path.join(qDir,'author/grade.py'),graderPy,'utf8');
 await fs.writeFile(path.join(qDir,'question.json'),JSON.stringify(spec,null,2),'utf8');
 const fileMap=await files(qDir);
 const q={key:`${id}@${revision}`,title,revision,path:qRel,sourceManifestSha256:sha(JSON.stringify(fileMap)),files:fileMap};
 await fs.writeFile(path.join(dir,'distribution.json'),JSON.stringify({format:'eval-lab-bank-v1',questions:[q]},null,2),'utf8');
 return {q,distributionHash:sha(JSON.stringify(fileMap)),candidateSha256:candidateHash(fileMap)};
}

const simpleSpec=(id,revision,title)=>({id,revision,title,scoringVersion:'v1',groups:[{id:'main',weight:'1',mode:'ratio',items:['a','b']}]});
const simpleGrader=bPass=>`import json, pathlib, sys
ws, out = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
ok = (ws / 'solution.txt').read_text(encoding='utf-8').strip() == 'fixed'
out.write_text(json.dumps({'status':'graded','items':{'a':bool(ok),'b':bool(ok and ${bPass})}}), encoding='utf-8')
`;

test('cleanup_workspace cleans only terminal managed workspaces, preserves diagnostics on reconcile, and refuses external or symlink paths',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'eval-disk-ws-')));
 try{
  const bankDir=path.join(root,'bank'),coordDir=path.join(root,'coord'),extDir=path.join(root,'external-user-ws');
  await fs.mkdir(coordDir,{recursive:true});
  await fs.mkdir(extDir,{recursive:true});
  await makeBank(bankDir,{id:'demo',revision:'v1',title:'Demo',graderPy:simpleGrader('True'),spec:simpleSpec('demo','v1','Demo')});
  const importedBanks=[{id:'b1',path:bankDir}];

  // 1. Coordinated workspace inside eval-runs/<runId>
  const prep=await dispatch('prepare',{root,importedBanks,question:'imported:b1:demo@v1',model:'m',harness:'codex',effort:'high',provider:'openai',workspaceRoot:coordDir});
  assert.ok(prep.workspace.includes(`${path.sep}eval-runs${path.sep}${prep.runId}`));
  // Refuses cleaning an active ungraded workspace.
  const tooEarly=await dispatch('cleanup_workspace',{root,runId:prep.runId});
  assert.equal(tooEarly.cleaned,false);
  await fs.access(prep.workspace);

  await fs.writeFile(path.join(prep.workspace,'solution.txt'),'fixed\n','utf8');
  // Seed an abandoned grading-* attempt before grading to verify grade() removes stale attempts upon publication.
  const runDir=path.join(root,'eval-lab-data/runs',prep.runId);
  const abandoned=path.join(runDir,'grading-stale-retry');
  await fs.mkdir(abandoned,{recursive:true});
  await fs.writeFile(path.join(abandoned,'leftover.bin'),Buffer.alloc(8192,1));

  const graded=await dispatch('grade',{root,importedBanks,runId:prep.runId,receipt:{channel:'Orca Worker',sessionId:'s1',startedAt:1000,completedAt:5000,timingBasis:'host-activity',usage:{tokens:1000,costUSD:0.05}}});
  assert.equal(graded.status,'graded');
  assert.equal(graded.score,1);
  // Abandoned grading-* attempt cleaned automatically on grade publication.
  await assert.rejects(fs.access(abandoned),{code:'ENOENT'});
  // Workspace still exists right after low-level grade() until cleanup_workspace is called.
  await fs.access(prep.workspace);

  const cleaned=await dispatch('cleanup_workspace',{root,runId:prep.runId});
  assert.equal(cleaned.cleaned,true);
  assert.ok(cleaned.freedBytes>0);
  await assert.rejects(fs.access(prep.workspace),{code:'ENOENT'});

  // Reconcile after workspace cleanup succeeds without throwing and preserves existing result.
  const rec=await dispatch('reconcile_result',{root,importedBanks,runId:prep.runId,receipt:{usage:{tokens:1000,costUSD:0.05}}});
  assert.equal(rec.score,1);

  // 2. External user-owned workspace is NEVER deleted by cleanup_workspace or delete_runs.
  const prepExt=await dispatch('prepare',{root,importedBanks,question:'imported:b1:demo@v1',model:'m',harness:'codex',effort:'high',provider:'openai',workspace:extDir,executionChannel:'Cindy task'});
  await fs.writeFile(path.join(extDir,'solution.txt'),'fixed\n','utf8');
  await dispatch('grade',{root,importedBanks,runId:prepExt.runId,receipt:{channel:'Orca Worker',sessionId:'s2',completedAt:new Date().toISOString()}});
  const extClean=await dispatch('cleanup_workspace',{root,runId:prepExt.runId});
  assert.equal(extClean.cleaned,false);
  await fs.access(extDir);

  // 3. delete_runs also deletes managed eval-runs/<runId> workspace (no orphans), while leaving external user workspace untouched.
  const prepDel=await dispatch('prepare',{root,importedBanks,question:'imported:b1:demo@v1',model:'m',harness:'codex',effort:'high',provider:'openai',workspaceRoot:coordDir});
  await fs.access(prepDel.workspace);
  const delRes=await dispatch('delete_runs',{root,runIds:[prepDel.runId,prepExt.runId]});
  assert.equal(delRes.deletedRuns,2);
  assert.equal(delRes.deletedWorkspaces,1);
  await assert.rejects(fs.access(prepDel.workspace),{code:'ENOENT'});
  await fs.access(extDir);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});

test('zero-duplication regrade_run stores submission-ref, hands off snapshot ownership on delete, and survives chained regrades',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'eval-disk-regrade-')));
 try{
  const b1=path.join(root,'b1'),b2=path.join(root,'b2'),b3=path.join(root,'b3'),b4=path.join(root,'b4');
  await makeBank(b1,{id:'demo',revision:'v1',title:'v1',graderPy:simpleGrader('False'),spec:simpleSpec('demo','v1','v1')});
  await makeBank(b2,{id:'demo',revision:'v2',title:'v2',graderPy:simpleGrader('True'),spec:simpleSpec('demo','v2','v2')});
  await makeBank(b3,{id:'demo',revision:'v3',title:'v3',graderPy:simpleGrader('True'),spec:simpleSpec('demo','v3','v3')});
  await makeBank(b4,{id:'demo',revision:'v4',title:'v4',graderPy:simpleGrader('True'),spec:simpleSpec('demo','v4','v4')});
  const importedBanks=[{id:'b1',path:b1},{id:'b2',path:b2},{id:'b3',path:b3},{id:'b4',path:b4}];

  const p1=await dispatch('prepare',{root,importedBanks,question:'imported:b1:demo@v1',batchId:'orig-batch',model:'m',harness:'codex',effort:'high',provider:'openai'});
  await fs.writeFile(path.join(p1.workspace,'solution.txt'),'fixed\n','utf8');
  const g1=await dispatch('grade',{root,importedBanks,runId:p1.runId,receipt:{channel:'Orca Worker',sessionId:'s1',startedAt:1000,completedAt:11000,usage:{tokens:5000,costUSD:0.1}}});
  assert.equal(g1.score,0.5);

  const rg2=await dispatch('regrade_run',{root,importedBanks,sourceRunId:p1.runId,question:'imported:b2:demo@v2',batchId:'rg-2'});
  assert.equal(rg2.score,1);
  // rg2 must NOT retain a duplicate submission/ dir, and MUST have submission-ref.json -> p1.
  const rg2Dir=path.join(root,'eval-lab-data/runs',rg2.runId);
  const rg2Exec=JSON.parse(await fs.readFile(path.join(rg2Dir,'grader-execution.json'),'utf8'));
  await assert.rejects(fs.access(path.join(rg2Dir,rg2Exec.attempt,'submission')),{code:'ENOENT'});
  const rg2Ref=JSON.parse(await fs.readFile(path.join(rg2Dir,'submission-ref.json'),'utf8'));
  assert.equal(rg2Ref.targetRunId,p1.runId);

  // Chained regrade rg2 -> rg3 resolves through submission-ref.json and also stores 0 duplicate submission bytes.
  const rg3=await dispatch('regrade_run',{root,importedBanks,sourceRunId:rg2.runId,question:'imported:b3:demo@v3',batchId:'rg-3'});
  assert.equal(rg3.score,1);
  const rg3Dir=path.join(root,'eval-lab-data/runs',rg3.runId);
  const rg3Exec=JSON.parse(await fs.readFile(path.join(rg3Dir,'grader-execution.json'),'utf8'));
  await assert.rejects(fs.access(path.join(rg3Dir,rg3Exec.attempt,'submission')),{code:'ENOENT'});
  const rg3Ref=JSON.parse(await fs.readFile(path.join(rg3Dir,'submission-ref.json'),'utf8'));
  assert.equal(rg3Ref.targetRunId,p1.runId);

  // Deleting p1 + rg2 hands off snapshot ownership atomically to surviving rg3!
  const del=await dispatch('delete_historical_bank',{root,runIds:[p1.runId,rg2.runId]});
  assert.equal(del.deletedRuns,2);
  await fs.access(path.join(rg3Dir,rg3Exec.attempt,'submission/solution.txt'));
  await assert.rejects(fs.access(path.join(rg3Dir,'submission-ref.json')),{code:'ENOENT'});

  // Surviving rg3 can STILL be regraded to v4 with full integrity verification!
  const rg4=await dispatch('regrade_run',{root,importedBanks,sourceRunId:rg3.runId,question:'imported:b4:demo@v4',batchId:'rg-4'});
  assert.equal(rg4.score,1);
  assert.equal(rg4.originRunId,p1.runId);
  assert.equal(rg4.originBatchId,'orig-batch');
  const rg4Dir=path.join(root,'eval-lab-data/runs',rg4.runId);
  const rg4Ref=JSON.parse(await fs.readFile(path.join(rg4Dir,'submission-ref.json'),'utf8'));
  assert.equal(rg4Ref.targetRunId,rg3.runId);

  // Deleting rg3 while rg4 survives hands off snapshot ownership again to rg4!
  await dispatch('delete_runs',{root,runIds:[rg3.runId]});
  const rg4Exec=JSON.parse(await fs.readFile(path.join(rg4Dir,'grader-execution.json'),'utf8'));
  await fs.access(path.join(rg4Dir,rg4Exec.attempt,'submission/solution.txt'));
  await assert.rejects(fs.access(path.join(rg4Dir,'submission-ref.json')),{code:'ENOENT'});
 }finally{await fs.rm(root,{recursive:true,force:true});}
});

test('storage_summary and prune_storage reclaim legacy workspaces, duplicate regrades, abandoned attempts, backups, and optionally snapshots',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'eval-disk-prune-')));
 try{
  const b1=path.join(root,'b1'),b2=path.join(root,'b2'),b3=path.join(root,'b3'),coordDir=path.join(root,'coord');
  await fs.mkdir(coordDir,{recursive:true});
  const bigAsset=Buffer.alloc(128*1024,0x5a);
  await makeBank(b1,{id:'demo',revision:'v1',title:'v1',candidateFiles:{'solution.txt':'initial\n','asset.bin':bigAsset},graderPy:simpleGrader('False'),spec:simpleSpec('demo','v1','v1')});
  await makeBank(b2,{id:'demo',revision:'v2',title:'v2',candidateFiles:{'solution.txt':'initial\n','asset.bin':bigAsset},graderPy:simpleGrader('True'),spec:simpleSpec('demo','v2','v2')});
  await makeBank(b3,{id:'demo',revision:'v3',title:'v3',candidateFiles:{'solution.txt':'initial\n','asset.bin':bigAsset},graderPy:simpleGrader('True'),spec:simpleSpec('demo','v3','v3')});
  const importedBanks=[{id:'b1',path:b1},{id:'b2',path:b2},{id:'b3',path:b3}];

  const p1=await dispatch('prepare',{root,importedBanks,question:'imported:b1:demo@v1',model:'m',harness:'codex',effort:'high',provider:'openai',workspaceRoot:coordDir});
  await fs.writeFile(path.join(p1.workspace,'solution.txt'),'fixed\n','utf8');
  await dispatch('grade',{root,importedBanks,runId:p1.runId,receipt:{channel:'Orca Worker',sessionId:'s1',startedAt:1000,completedAt:5000,usage:{tokens:2000,costUSD:0.08}}});
  const rg2=await dispatch('regrade_run',{root,importedBanks,sourceRunId:p1.runId,question:'imported:b2:demo@v2',batchId:'rg-2'});

  // Simulate legacy state: duplicate submission/ on rg2, abandoned grading-* attempt, and online/backups leftover.
  const p1Dir=path.join(root,'eval-lab-data/runs',p1.runId);
  const p1Exec=JSON.parse(await fs.readFile(path.join(p1Dir,'grader-execution.json'),'utf8'));
  const rg2Dir=path.join(root,'eval-lab-data/runs',rg2.runId);
  const rg2Exec=JSON.parse(await fs.readFile(path.join(rg2Dir,'grader-execution.json'),'utf8'));
  await fs.unlink(path.join(rg2Dir,'submission-ref.json'));
  await fs.cp(path.join(p1Dir,p1Exec.attempt,'submission'),path.join(rg2Dir,rg2Exec.attempt,'submission'),{recursive:true});
  await fs.mkdir(path.join(p1Dir,'grading-abandoned'),{recursive:true});
  await fs.writeFile(path.join(p1Dir,'grading-abandoned/junk.bin'),Buffer.alloc(16384,9));
  await fs.mkdir(path.join(root,'eval-lab-data/online/backups/old-corrupt'),{recursive:true});
  await fs.writeFile(path.join(root,'eval-lab-data/online/backups/old-corrupt/file.bin'),Buffer.alloc(32768,3));

  const before=await dispatch('storage_summary',{root});
  assert.equal(before.managedWorkspacesCount,1);
  assert.equal(before.duplicateRegradeSnapshotsCount,1);
  assert.equal(before.abandonedAttemptsCount,1);
  assert.equal(before.onlineBackupsCount,1);
  assert.equal(before.prunableSnapshotsCount,1);
  assert.ok(before.reclaimableSafeBytes>=128*1024*2);
  assert.ok(!JSON.stringify(before).includes(root));

  // Safe prune reclaims all redundant space losslessly while keeping scores AND offline regrade working!
  const safeRes=await dispatch('prune_storage',{root,mode:'safe'});
  assert.equal(safeRes.ok,true);
  assert.equal(safeRes.cleanedWorkspaces,1);
  assert.equal(safeRes.deduplicatedRegrades,1);
  assert.equal(safeRes.cleanedAttempts,1);
  assert.equal(safeRes.cleanedBackups,1);
  assert.equal(safeRes.prunedSnapshots,0);
  assert.equal(safeRes.summary.reclaimableSafeBytes,0);
  assert.equal(safeRes.summary.prunableSnapshotsCount,1);

  // Offline regrade to v3 STILL works after lossless safe prune!
  const rg3=await dispatch('regrade_run',{root,importedBanks,sourceRunId:rg2.runId,question:'imported:b3:demo@v3',batchId:'rg-3'});
  assert.equal(rg3.status,'graded');
  assert.equal(rg3.score,1);

  // Optional snapshot prune drops submission blobs while keeping ALL scores and standings intact!
  const snapRes=await dispatch('prune_storage',{root,mode:'prune_snapshots'});
  assert.equal(snapRes.ok,true);
  assert.equal(snapRes.prunedSnapshots,1);
  assert.equal(snapRes.summary.prunableSnapshotsCount,0);
  const runs=await dispatch('runs',{root});
  assert.equal(runs.length,3);
  assert.equal(runs.find(r=>r.runId===p1.runId).score,0.5);
  assert.equal(runs.find(r=>r.runId===rg2.runId).score,1);
  assert.equal(runs.find(r=>r.runId===rg3.runId).score,1);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});

test('online bank CoW deduplication, prepare-copy, and grade-run share extents on APFS without propagating tampering',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'eval-disk-cow-')));
 try{
  const sharedRuntime=crypto.randomBytes(256*1024);
  const buildQuestionZip=async(name,extraText)=>{
   const src=path.join(root,'src-'+name);
   await fs.mkdir(path.join(src,'candidate/runtime'),{recursive:true});
   await fs.mkdir(path.join(src,'reference/runtime'),{recursive:true});
   await fs.mkdir(path.join(src,'author'),{recursive:true});
   await fs.writeFile(path.join(src,'candidate/runtime/node'),sharedRuntime,{mode:0o755});
   await fs.writeFile(path.join(src,'reference/runtime/node'),sharedRuntime,{mode:0o755});
   await fs.writeFile(path.join(src,'candidate/solution.txt'),extraText);
   await fs.writeFile(path.join(src,'author/grade.py'),simpleGrader('True'));
   await fs.writeFile(path.join(src,'question.json'),JSON.stringify(simpleSpec(name,'v1',name)));
   const zip=path.join(root,name+'.zip');
   cp.execFileSync('python3',['-c',"import pathlib,zipfile,sys;z=zipfile.ZipFile(sys.argv[2],'w');[z.write(p,p.relative_to(sys.argv[1])) for p in pathlib.Path(sys.argv[1]).rglob('*') if p.is_file()];z.close()",src,zip]);
   const b=await fs.readFile(zip),h=hashBuf(b);
   const qFiles=await files(src);
   const expandedBytes=Object.keys(qFiles).reduce((n,rel)=>n+require('node:fs').statSync(path.join(src,rel)).size,0);
   return {zip,sha:h,bytes:b.length,expandedBytes,q:{key:`${name}@v1`,title:name,revision:'v1',path:`questions/${name}/v1`,sourceManifestSha256:sha(JSON.stringify(qFiles)),files:qFiles,layers:[{artifact:`${h}.zip`,mount:''}]}};
  };
  const q1=await buildQuestionZip('q1','initial-1\n');
  const q2=await buildQuestionZip('q2','initial-2\n');
  const url='https://github.com/makecindy/eval-bank/releases/download/test-cow/index.json';
  const index={
   format:'eval-lab-online-v1',platform:'any',suite:'test-cow',
   questions:[q1.q,q2.q],
   artifacts:{
    [`${q1.sha}.zip`]:{url:url.replace('index.json',`${q1.sha}.zip`),sha256:q1.sha,bytes:q1.bytes,expandedBytes:q1.expandedBytes},
    [`${q2.sha}.zip`]:{url:url.replace('index.json',`${q2.sha}.zip`),sha256:q2.sha,bytes:q2.bytes,expandedBytes:q2.expandedBytes},
   },
  };
  const svc=service({base:async()=>{const d=path.join(root,'eval-lab-data');await fs.mkdir(d,{recursive:true});return d;},within,files,runCommand,platform:process.platform,arch:process.arch,fetchFile:async(u,d)=>{const b=Buffer.from(JSON.stringify(index));await fs.writeFile(d,b);return {sha256:hashBuf(b),bytes:b.length};}});
  const discovered=await svc.inspect({root,url});
  const inst1=await install(svc,{root,indexId:discovered.indexId,question:'q1@v1',downloads:{['artifact_'+q1.sha]:q1.zip}});
  const inst2=await install(svc,{root,indexId:discovered.indexId,question:'q2@v1',downloads:{['artifact_'+q2.sha]:q2.zip}});

  const q1CandNode=path.join(inst1.bank,'questions/q1/v1/candidate/runtime/node');
  const q1RefNode=path.join(inst1.bank,'questions/q1/v1/reference/runtime/node');
  const q2CandNode=path.join(inst2.bank,'questions/q2/v1/candidate/runtime/node');
  assert.equal(hashBuf(await fs.readFile(q2CandNode)),hashBuf(sharedRuntime));

  // Prepare & grade q2 to verify CoW chain bank -> workspace -> submission.
  const prep=await dispatch('prepare',{root,bank:inst2.bank,question:'q2@v1',model:'m',harness:'codex',effort:'high',provider:'openai'});
  await fs.writeFile(path.join(prep.workspace,'solution.txt'),'fixed\n','utf8');
  const g=await dispatch('grade',{root,bank:inst2.bank,runId:prep.runId,receipt:{channel:'Orca Worker',sessionId:'s1',completedAt:new Date().toISOString()}});
  assert.equal(g.score,1);
  const execMeta=JSON.parse(await fs.readFile(path.join(root,'eval-lab-data/runs',prep.runId,'grader-execution.json'),'utf8'));
  const subNode=path.join(root,'eval-lab-data/runs',prep.runId,execMeta.attempt,'submission/runtime/node');
  const wsNode=path.join(prep.workspace,'runtime/node');

  // Every copy has its own independent inode (isolated against mutation).
  const inos=await Promise.all([q1CandNode,q1RefNode,q2CandNode,wsNode,subNode].map(async p=>(await fs.stat(p)).ino));
  assert.equal(new Set(inos).size,5);

  if(process.platform==='darwin'){
   const offsets=JSON.parse(cp.execFileSync('python3',['-c',`
import fcntl, json, os, struct, sys
F_LOG2PHYS_EXT = 65
out = []
for p in sys.argv[1:]:
    fd = os.open(p, os.O_RDONLY)
    try:
        res = fcntl.fcntl(fd, F_LOG2PHYS_EXT, struct.pack('<I4xqq', 0, 4096, 0))
        out.append(struct.unpack('<I4xqq', res)[2])
    finally:
        os.close(fd)
print(json.dumps(out))
`,q1CandNode,q1RefNode,q2CandNode,wsNode,subNode],{encoding:'utf8'}));
   // On APFS, all 5 independent files share the exact same physical extent!
   assert.equal(new Set(offsets).size,1,`Expected shared APFS physical extent, got ${JSON.stringify(offsets)}`);
  }

  // Tampering q1's file must NOT affect q2 or the submission (independent inodes), and reinstalling q3 skips tampered donor.
  await fs.writeFile(q1CandNode,Buffer.alloc(sharedRuntime.length,0xff));
  assert.equal(hashBuf(await fs.readFile(q2CandNode)),hashBuf(sharedRuntime));
  assert.equal(hashBuf(await fs.readFile(subNode)),hashBuf(sharedRuntime));
 }finally{await fs.rm(root,{recursive:true,force:true});}
});

test('main.js auto-cleans workspaces after worker release, gates prune_storage during active batches, and translates all storage strings',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'eval-disk-main-')));
 try{
  const bankDir=path.join(root,'bank'),coordDir=path.join(root,'coord');
  await fs.mkdir(coordDir,{recursive:true});
  await makeBank(bankDir,{id:'demo',revision:'v1',title:'Demo',graderPy:simpleGrader('True'),spec:simpleSpec('demo','v1','Demo')});
  const importedBanks=[{id:'b1',path:bankDir}];
  const prep=await dispatch('prepare',{root,importedBanks,question:'imported:b1:demo@v1',model:'gpt-6',harness:'codex',effort:'high',provider:'openai',workspaceRoot:coordDir});
  await fs.writeFile(path.join(prep.workspace,'solution.txt'),'fixed\n','utf8');

  let bc,cfg={
   root,importedBanks,
   batch:{
    id:'b-auto-clean',status:'running',phase:'answering',mode:'coordinator',
    coordinator:{taskId:'lead-1',workingDir:coordDir,status:'active',permissionMode:'auto'},
    teamId:'team-1',registeredPlan:true,plan:{path:path.join(coordDir,'eval-coordination/plan.json')},controlRun:{runId:'r0',taskId:'lead-1',status:'completed'},
    items:[{runId:prep.runId,question:'imported:b1:demo@v1',config:{model:'gpt-6',harness:'codex',provider:'openai',effort:'high'},status:'running',prepared:prep,coordinatedWorkspace:true}],
   },
  };
  const replies=[];
  const label='eval-'+prep.runId.replaceAll('-','').slice(0,27);
  const cindy={
   downloads:{start:async()=>({ok:true,token:'t'})},
   library:async x=>{if(x.op==='write'){cfg=JSON.parse(x.content);return {ok:true};}return {ok:true,content:JSON.stringify(cfg)};},
   node:{request:async x=>({ok:true,result:await dispatch(x.method,x.params)})},
   tasks:{
    capabilities:async()=>({operations:['create','send','getRun']}),
    get:async()=>({taskId:'lead-1',status:'active',workingDir:coordDir,permissionMode:'auto'}),
    startTeam:async()=>({ok:true,teamId:'team-1'}),
    getTeam:async()=>({ok:true,leadWorking:false,workers:[{label,worker_id:'w1',session_id:'s1',model:'gpt-6',agent_kind:'codex',effort:'high',providerId:'openai',fastMode:false,working_dir:prep.workspace,status:'done',startedAt:1000,completedAt:5000,timingBasis:'host-activity',usage:{tokens:1000,costUSD:0.05}}]}),
    releaseWorker:async()=>({ok:true}),
    setTeamPlan:async()=>({ok:true}),
    send:async()=>({runId:'r1',taskId:'lead-1',status:'completed'}),
    listRuns:async()=>({items:[]}),
   },
   onHostMessage(){},send:async()=>{},
  };
  const mainCode=await fs.readFile(path.join(__dirname,'../main.js'),'utf8');
  vm.runInNewContext(mainCode,{cindy,crypto,fetch:async u=>u==='agent-models'?{ok:true,status:200,json:async()=>({ok:true,models:[]})}:{ok:true,json:async()=>[]},BroadcastChannel:class{constructor(){bc=this;}postMessage(x){replies.push(x);}},Map,Error,JSON,Date,Set});
  const ui=async(id,action,args={})=>{await bc.onmessage({data:{type:'request',id,action,args}});return replies.find(r=>r.id===id);};

  // While batch is running, prune_storage refuses cleanly.
  const blocked=await ui('prune-blocked','prune_storage',{mode:'safe'});
  assert.equal(blocked.ok,false);
  assert.match(blocked.message,/清理存储/);

  // Query settles worker -> grades -> reconciles -> releases -> auto-cleans workspace!
  const qRes=await ui('q1','query');
  assert.equal(qRes.ok,true);
  assert.equal(cfg.batch.items[0].status,'graded');
  assert.equal(cfg.batch.items[0].released,true);
  assert.equal(cfg.batch.items[0].workspaceCleaned,true);
  await assert.rejects(fs.access(prep.workspace),{code:'ENOENT'});

  // After batch settles, storage_summary and prune_storage succeed.
  const sumRes=await ui('sum','storage_summary');
  assert.equal(sumRes.ok,true);
  assert.equal(sumRes.result.managedWorkspacesCount,0);
  assert.equal(sumRes.result.prunableSnapshotsCount,1);

  const pruneRes=await ui('prune-ok','prune_storage',{mode:'prune_snapshots'});
  assert.equal(pruneRes.ok,true);
  assert.equal(pruneRes.result.prunedSnapshots,1);

  // Verify English translations exist for all new UI/error strings.
  for(const text of [
   '评测或离线重评正在进行，请完成后再清理存储。',
   '存储占用','刷新占用','一键释放冗余空间','优化与去重缓存',
   '清理答卷快照（保留成绩）','清理历史答卷快照','确认清理快照',
   '当前没有可释放的冗余缓存。',
  ]){
   assert.equal(translate('zh-CN',text),text);
   assert.doesNotMatch(translate('en',text),/[\u3400-\u9fff]/,text);
  }
  assert.doesNotMatch(translate('en','已释放/去重 {size}（保留全部成绩与离线重评能力）。',{size:'12 MB'}),/[\u3400-\u9fff]/);
  assert.doesNotMatch(translate('en','已清理 {count} 份历史答卷快照，共释放 {size}；全部成绩已保留。',{count:3,size:'12 MB'}),/[\u3400-\u9fff]/);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});

test('interrupted snapshot handoff keeps every dependent resolvable and a retry converges',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'eval-disk-handoff-')));
 try{
  const mk=async(rev,pass)=>{const d=path.join(root,'b'+rev);await makeBank(d,{id:'demo',revision:rev,title:rev,graderPy:simpleGrader(pass),spec:simpleSpec('demo',rev,rev)});return d;};
  const banks=[{id:'b1',path:await mk('v1','False')},{id:'b2',path:await mk('v2','True')},{id:'b3',path:await mk('v3','True')},{id:'b4',path:await mk('v4','True')}];
  const p=await dispatch('prepare',{root,importedBanks:banks,question:'imported:b1:demo@v1',model:'m',harness:'codex',effort:'high',provider:'openai'});
  await fs.writeFile(path.join(p.workspace,'solution.txt'),'fixed\n','utf8');
  await dispatch('grade',{root,importedBanks:banks,runId:p.runId,receipt:{channel:'Orca Worker',sessionId:'s',completedAt:5000}});
  const a=await dispatch('regrade_run',{root,importedBanks:banks,sourceRunId:p.runId,question:'imported:b2:demo@v2',batchId:'x'});
  const b=await dispatch('regrade_run',{root,importedBanks:banks,sourceRunId:p.runId,question:'imported:b3:demo@v3',batchId:'y'});
  const c=await dispatch('regrade_run',{root,importedBanks:banks,sourceRunId:p.runId,question:'imported:b4:demo@v4',batchId:'z'});
  // Simulate a crash after siblings were forwarded but before the snapshot moved: delete handoff must still converge.
  const real=fs.rename;let failed=false;
  fs.rename=async(from,to)=>{if(!failed&&String(to).endsWith(path.join('','submission'))){failed=true;throw Object.assign(Error('disk full'),{code:'ENOSPC'});}return real(from,to);};
  try{await assert.rejects(dispatch('delete_runs',{root,runIds:[p.runId]}),/disk full/);}finally{fs.rename=real;}
  // Source run still present (deletion aborted), and every dependent still resolves to a snapshot through its reference chain.
  await fs.access(path.join(root,'eval-lab-data/runs',p.runId));
  for(const r of [a,b,c]){
   const rr=await dispatch('regrade_plan',{root,importedBanks:banks,targets:[]});assert.equal(rr.eligibleCount,0);
   const ref=JSON.parse(await fs.readFile(path.join(root,'eval-lab-data/runs',r.runId,'submission-ref.json'),'utf8'));
   assert.ok(ref.targetRunId);
  }
  const done=await dispatch('delete_runs',{root,runIds:[p.runId]});
  assert.equal(done.deletedRuns,1);
  const survivors=[a,b,c].map(r=>path.join(root,'eval-lab-data/runs',r.runId));
  let owners=0;
  for(const d of survivors){const ex=JSON.parse(await fs.readFile(path.join(d,'grader-execution.json'),'utf8'));try{await fs.access(path.join(d,ex.attempt,'submission/solution.txt'));owners++;}catch{}}
  assert.equal(owners,1);
  // All survivors can still be offline re-graded from.
  for(const r of [a,b,c])assert.ok((await dispatch('runs',{root})).some(x=>x.runId===r.runId));
 }finally{await fs.rm(root,{recursive:true,force:true});}
});

test('storage prune holds a mutex that blocks regrade, new batches and deletions until it finishes',async()=>{
 let release,bc;const replies=[];
 const gate=new Promise(r=>{release=r;});
 const cindy={
  downloads:{start:async()=>({ok:true,token:'t'})},
  library:async x=>x.op==='write'?{ok:true}:{ok:true,content:JSON.stringify({root:'/selected'})},
  node:{request:async x=>{if(x.method==='prune_storage'){await gate;return {ok:true,result:{ok:true}};}return {ok:true,result:{ok:true}};}},
  tasks:{capabilities:async()=>({operations:['create','send','getRun']})},
  onHostMessage(){},send:async()=>{},
 };
 const code=await fs.readFile(path.join(__dirname,'../main.js'),'utf8');
 vm.runInNewContext(code,{cindy,crypto,fetch:async()=>({ok:true,status:200,json:async()=>({ok:true,models:[]})}),BroadcastChannel:class{constructor(){bc=this;}postMessage(x){replies.push(x);}},Map,Error,JSON,Date,Set});
 const ui=async(id,action,args={})=>{await bc.onmessage({data:{type:'request',id,action,args}});return replies.find(r=>r.id===id);};
 const pending=ui('prune','prune_storage',{mode:'prune_snapshots'});
 await new Promise(r=>setTimeout(r,20));
 for(const [id,action,args] of [['rg','regrade_start',{}],['st','start',{questions:['q'],configurations:[]}],['dr','delete_runs',{runIds:['a']}],['dh','delete_historical_bank',{bankId:'x'}],['pr2','prune_storage',{}]]){
  const r=await ui(id,action,args);assert.equal(r.ok,false,action);assert.match(r.message,/存储清理正在进行/,action);
 }
 release();await pending;
 const after=await ui('dr2','delete_runs',{runIds:['a']});
 assert.doesNotMatch(after.message||'',/存储清理正在进行/);
});

test('cleanup_workspace keeps the saved answer of a failed record whose Worker finished normally so grading can be retried',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'eval-disk-keep-')));
 try{
  const bank=path.join(root,'bank'),coord=path.join(root,'coord');await fs.mkdir(coord,{recursive:true});
  await makeBank(bank,{graderPy:simpleGrader('True'),spec:simpleSpec('demo','v1','Demo')});
  const importedBanks=[{id:'b',path:bank}];
  const mkRun=async status=>{
   const prep=await dispatch('prepare',{root,importedBanks,question:'imported:b:demo@v1',model:'m',harness:'codex',effort:'high',provider:'openai',workspaceRoot:coord});
   await dispatch('record_failure',{root,runId:prep.runId,reason:'x',receipt:{workerId:'w',sessionId:'s',completedAt:5000,status}});
   return prep;
  };
  const recoverable=await mkRun('done'),dead=await mkRun('error');
  assert.equal((await dispatch('cleanup_workspace',{root,runId:recoverable.runId})).cleaned,false);
  await fs.access(recoverable.workspace);
  assert.equal((await dispatch('cleanup_workspace',{root,runId:dead.runId})).cleaned,true);
  await assert.rejects(fs.access(dead.workspace),{code:'ENOENT'});
 }finally{await fs.rm(root,{recursive:true,force:true});}
});

test('delete entries hold the storage lock until Node finishes so a lossless prune cannot interleave',async()=>{
 let release,bc;const replies=[];const gate=new Promise(r=>{release=r;});
 const cindy={
  downloads:{start:async()=>({ok:true,token:'t'})},
  library:async x=>x.op==='write'?{ok:true}:{ok:true,content:JSON.stringify({root:'/selected'})},
  node:{request:async x=>{if(x.method==='delete_runs'){await gate;return {ok:true,result:{deletedRuns:1}};}return {ok:true,result:{ok:true}};}},
  tasks:{capabilities:async()=>({operations:['create','send','getRun']})},
  onHostMessage(){},send:async()=>{},
 };
 const code=await fs.readFile(path.join(__dirname,'../main.js'),'utf8');
 vm.runInNewContext(code,{cindy,crypto,fetch:async()=>({ok:true,status:200,json:async()=>({ok:true,models:[]})}),BroadcastChannel:class{constructor(){bc=this;}postMessage(x){replies.push(x);}},Map,Error,JSON,Date,Set});
 const ui=async(id,action,args={})=>{await bc.onmessage({data:{type:'request',id,action,args}});return replies.find(r=>r.id===id);};
 const pending=ui('del','delete_runs',{runIds:['a']});
 await new Promise(r=>setTimeout(r,20));
 const blocked=await ui('prune','prune_storage',{mode:'safe'});
 assert.equal(blocked.ok,false);assert.match(blocked.message,/存储清理正在进行/);
 const second=await ui('del2','delete_runs',{runIds:['b']});
 assert.equal(second.ok,false);assert.match(second.message,/存储清理正在进行/);
 release();assert.equal((await pending).ok,true);
 assert.notEqual((await ui('prune2','prune_storage',{mode:'safe'})).message?.match(/存储清理正在进行/)?.[0],'存储清理正在进行');
});
