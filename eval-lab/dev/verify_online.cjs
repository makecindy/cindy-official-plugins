// Uses release assets on disk as transport: no claim of a published GitHub release.
// Usage: node dev/verify_online.cjs <assets-dir> <scratch-root>
// Installs every question of <assets-dir>/index.json through the stepped online installer,
// reinstalls one from cache, then prepares and grades the untouched starter of each question.
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {service}=require('../node/online.cjs'),{dispatch,within,runCommand}=require('../node/engine.cjs');
(async()=>{
 const [assets,root]=process.argv.slice(2);
 if(!assets||!root)throw Error('Usage: node dev/verify_online.cjs <assets-dir> <scratch-root>');
 await fs.mkdir(root,{recursive:true});
 let transfers=0;
 const index=JSON.parse(await fs.readFile(path.join(assets,'index.json'),'utf8'));
 const url=Object.values(index.artifacts)[0].url.replace(/[^/]+$/,'index.json');
 const svc=service({
  base:async r=>{const d=path.join(await fs.realpath(r),'eval-lab-data');await fs.mkdir(d,{recursive:true});return d;},
  within,runCommand,
  fetchFile:async(u,d)=>{transfers++;await fs.copyFile(path.join(assets,new URL(u).pathname.split('/').pop()),d);const b=await fs.readFile(d);return {sha256:crypto.createHash('sha256').update(b).digest('hex'),bytes:b.length};},
 });
 const found=await svc.inspect({root,url});
 const install=async question=>{
  const p={root,indexId:found.indexId,question,...svc.begin({root})};
  try{
   let step;
   do{step=await svc.step(p);}while(!step.done&&step.phase==='cached');
   if(step.done)return step.result;
   const plan=await svc.plan(p);
   p.downloads=Object.fromEntries(plan.artifacts.map(a=>['artifact_'+a.sha256,path.join(assets,new URL(a.url).pathname.split('/').pop())]));
   do{step=await svc.step(p);}while(!step.done);
   return step.result;
  }finally{await svc.cancel(p);}
 };
 const installed=[];
 for(const q of found.questions){installed.push(await install(q.key));process.stdout.write(q.key+' installed\n');}
 const catalog=await dispatch('bank',{root});
 if(catalog.questions.length!==found.questions.length)throw Error('Catalog mismatch');
 const starters={};
 for(const q of catalog.questions){
  const run=await dispatch('prepare',{root,question:q.key,model:'fixture',harness:'test',effort:'test',provider:'test'});
  const grade=await dispatch('grade',{root,runId:run.runId,receipt:{channel:'Orca Worker',sessionId:'test-only-mock-receipt',completedAt:new Date().toISOString()}});
  if(grade.status!=='graded'||!(grade.score<1))throw Error('Starter grading failed for '+q.key+': '+JSON.stringify(grade).slice(0,400));
  starters[q.key.split(':').pop()]=grade.score;
  process.stdout.write(q.key.split(':').pop()+' starter graded '+grade.score+'\n');
 }
 const before=transfers;await install(found.questions[0].key);
 if(transfers!==before)throw Error('Cached reinstall downloaded again');
 await fs.writeFile(path.join(root,'verification.json'),JSON.stringify({transport:'local release-asset fixture, not live GitHub',suite:index.suite,questions:installed.length,transfers,artifacts:Object.keys(index.artifacts).length,starterScores:starters},null,2));
 console.log(`PASS: ${installed.length} stepped installs, offline reuse, starter grading below full score`);
})().catch(e=>{console.error(e);process.exitCode=1;});
