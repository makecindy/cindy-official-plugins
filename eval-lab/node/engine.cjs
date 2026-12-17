'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto'),cp=require('node:child_process'),os=require('node:os');
const {createReadStream}=require('node:fs');
const {validateStorage,link}=require('./storage.cjs');
const {dedupOnlineBanks}=require('./cow-dedup.cjs');
const inputError=require('./input-error.cjs');
const {sha,candidateHash,id,validateSpec,score,report,publicResult,PERMISSION_MODES}=require('../lib/core.cjs');
const {configKey,stamp}=require('../standings.js');
const readMetadata=require('./read-metadata.cjs');
const read=async(p,expectedHash)=>['distribution.json','question.json'].includes(path.basename(p))?readMetadata(p,expectedHash):['external-grade.json','grade.json'].includes(path.basename(p))?readMetadata(p,undefined,'Grader output exceeds 16 MiB; reduce the result file and recalibrate the question.'):JSON.parse(await fs.readFile(p,'utf8'));
// Immutable JSON becomes visible only after the complete file is closed; never replace a winner.
const write=async(p,x)=>{
 await fs.mkdir(path.dirname(p),{recursive:true});
 const tmp=path.join(path.dirname(p),path.parse(p).name+'-'+crypto.randomUUID()+'.tmp');let handle;
 try{handle=await fs.open(tmp,'wx');await handle.writeFile(JSON.stringify(x,null,2)+'\n');await handle.close();handle=null;await link(tmp,p);}
 finally{if(handle)await handle.close();await fs.unlink(tmp).catch(()=>{});}
};
async function within(root,rel){if(typeof rel!=='string'||rel.includes('\\')||path.isAbsolute(rel)||rel.split(/[\\/]/).some(s=>!s||s==='.'||s==='..'))throw Error('Unsafe path');const base=await fs.realpath(root),p=path.resolve(base,rel);if(!p.startsWith(base+path.sep))throw Error('Outside root');let cur=base;for(const segment of rel.split('/')){cur=path.join(cur,segment);try{if((await fs.lstat(cur)).isSymbolicLink())throw Error('Symlink refused');}catch(e){if(e.code!=='ENOENT')throw e;}}return p;}
async function files(root,dir='',signal){signal?.throwIfAborted();const rows={};for(const e of (await fs.readdir(path.join(root,dir),{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){signal?.throwIfAborted();const rel=dir?dir+'/'+e.name:e.name;if(e.isSymbolicLink())throw Object.assign(Error('Symlink refused'),{code:'SYMLINK_REFUSED'});if(e.isDirectory())Object.assign(rows,await files(root,rel,signal));else if(e.isFile()){const hash=crypto.createHash('sha256');for await(const chunk of createReadStream(path.join(root,rel),{signal}))hash.update(chunk);rows[rel]=hash.digest('hex');}}return rows;}
async function base(root){if(!path.isAbsolute(root))throw Error('Choose an absolute storage directory');root=await fs.realpath(root);const out=await within(root,'eval-lab-data');await fs.mkdir(out,{recursive:true});return out;}
async function bankInfo(bank){const root=await fs.realpath(bank);const manifest=await read(path.join(root,'distribution.json'));if(!manifest||manifest.format!=='eval-lab-bank-v1'||!Array.isArray(manifest.questions)||manifest.questions.some(q=>!q||typeof q.key!=='string'||!q.key))throw Error('Not an Eval Lab bank');return {root,manifest};}
async function verifyQuestion(bank,key){const {root,manifest}=await bankInfo(bank);const q=manifest.questions.find(q=>q.key===key);if(!q)throw Error('Question not found');const dir=await within(root,q.path);const actual=await files(dir);if(Object.keys(actual).length!==Object.keys(q.files).length)throw Error('Question package has unregistered or missing files');for(const [rel,h] of Object.entries(q.files)){if(actual[rel]!==h)throw Error('Question package changed: '+rel);}const spec=await read(path.join(dir,'question.json'),q.files['question.json']||'');validateSpec(spec);if(q.key!==spec.id+'@'+spec.revision||(q.revision!==undefined&&q.revision!==spec.revision))throw Error('Question identity mismatch');return {q,dir,spec};}
async function runCommand(command,args,{cwd,timeout=840000,signal,input}={}){
 signal?.throwIfAborted();
 return new Promise(resolve=>{
  const p=cp.spawn(command,args,{cwd,detached:process.platform!=='win32',env:{PATH:process.env.PATH,HOME:process.env.HOME,TMPDIR:process.env.TMPDIR,LANG:'en_US.UTF-8',PYTHONDONTWRITEBYTECODE:'1'},stdio:[input===undefined?'ignore':'pipe','pipe','pipe']});
  if(input!==undefined){p.stdin.on('error',()=>{});p.stdin.end(input);}
  let out='',err='',timedOut=false;
  const kill=()=>{try{process.platform==='win32'?p.kill('SIGKILL'):process.kill(-p.pid,'SIGKILL');}catch{}};
  const timer=setTimeout(()=>{timedOut=true;kill();},timeout);
  const cleanup=()=>{clearTimeout(timer);signal?.removeEventListener('abort',kill);};
  signal?.addEventListener('abort',kill,{once:true});if(signal?.aborted)kill();
  p.stdout.on('data',d=>out=(out+d).slice(-100000));p.stderr.on('data',d=>err=(err+d).slice(-100000));
  p.on('error',e=>{cleanup();resolve({code:null,error:e.message,errorCode:e.code,timedOut,stdout:out,stderr:err});});
  // Wait for close before callers remove staging files the child may be writing.
  p.on('close',(code,exitSignal)=>{cleanup();resolve({code,signal:exitSignal,timedOut,stdout:out,stderr:err});});
 });
}
const {environmentEvidence,timing,ms}=require('./execution-quality.cjs');
const {taskScope}=require('./task-scope.cjs');
const online=require('./online.cjs').service({base,within,files,runCommand});
const RUN_PROMPT='独立检查此项目，依据 TASK.md 与产品约定修复可证实的问题，运行验证，在 BUGS_FOUND.md 记录问题、证据与结果并报告。仅使用本工作目录，不修改题面、已有测试或运行环境，不委派。';
async function preflight(){return require('./python-runtime.cjs').preflight(runCommand);}
async function resolveBankQuestion(p){
 if(typeof p.question!=='string'||!p.question)throw Error('Question is required');
 if(p.question.startsWith('imported:')){const [,bankId,...keys]=p.question.split(':');const b=(p.importedBanks||[]).find(b=>b.id===bankId);if(!b)throw Error('Imported bank unavailable');return {bank:b.path,question:keys.join(':')};}
 if(p.question.startsWith('online:')){const [,release,...key]=p.question.split(':');if(!/^[a-f0-9]{64}$/.test(release))throw Error('Invalid release');return {bank:await within(await base(p.root),'online/banks/'+release),question:key.join(':')};}
 if(p.question.startsWith('custom:'))return {bank:path.join(await base(p.root),'custom-bank'),question:p.question.slice(7)};
 if(!p.bank)throw Error('Question bank unavailable');
 return {bank:p.bank,question:p.question};
}
async function readBoundedText(file,maxBytes=65536){
 let st;try{st=await fs.lstat(file);}catch(e){if(e.code==='ENOENT')return null;throw e;}
 if(st.isSymbolicLink()||!st.isFile())return null;
 let handle;
 try{
  handle=await fs.open(file,'r');
  const buf=Buffer.alloc(Math.min(st.size,maxBytes+1));
  const {bytesRead}=await handle.read(buf,0,buf.length,0);
  const truncated=bytesRead>maxBytes;
  const text=buf.subarray(0,truncated?maxBytes:bytesRead).toString('utf8');
  return {text,bytes:st.size,truncated};
 }finally{if(handle)await handle.close();}
}
async function existsDir(dir){try{return (await fs.lstat(dir)).isDirectory();}catch(e){if(e.code==='ENOENT')return false;throw e;}}
async function dirBytes(dir){
 let total=0;
 let entries;
 try{entries=await fs.readdir(dir,{withFileTypes:true});}catch(e){if(e.code==='ENOENT')return 0;throw e;}
 for(const entry of entries){
  const p=path.join(dir,entry.name);
  if(entry.isSymbolicLink())continue;
  if(entry.isDirectory())total+=await dirBytes(p);
  else if(entry.isFile()){try{total+=(await fs.lstat(p)).size;}catch{}}
 }
 return total;
}
async function isManagedWorkspace(home,runId,workspace){
 if(typeof workspace!=='string'||!path.isAbsolute(workspace))return null;
 let safeRunId;
 try{safeRunId=id(runId);}catch{return null;}
 let st;
 try{st=await fs.lstat(workspace);}catch(e){if(e.code==='ENOENT')return null;throw e;}
 if(st.isSymbolicLink()||!st.isDirectory())return null;
 const parent=path.dirname(workspace);
 try{if((await fs.lstat(parent)).isSymbolicLink())return null;}catch{return null;}
 const realWs=await fs.realpath(workspace),realHome=await fs.realpath(home);
 if(realWs===path.join(realHome,'runs',safeRunId,'workspace'))return realWs;
 const runsPrefix=path.join(realHome,'runs')+path.sep;
 if(!realWs.startsWith(runsPrefix)&&path.basename(realWs)===safeRunId&&path.basename(path.dirname(realWs))==='eval-runs')return realWs;
 return null;
}
async function cleanupAbandonedGradingAttempts(runDir,keepAttempt){
 let entries;
 try{entries=await fs.readdir(runDir,{withFileTypes:true});}catch(e){if(e.code==='ENOENT')return 0;throw e;}
 let removed=0;
 for(const entry of entries){
  if(!entry.isDirectory()||!/^grading-/.test(entry.name)||entry.name===keepAttempt)continue;
  await fs.rm(path.join(runDir,entry.name),{recursive:true,force:true}).catch(()=>{});
  removed++;
 }
 return removed;
}
async function writeSubmissionRef(runDir,ref){
 const target=path.join(runDir,'submission-ref.json');
 const tmp=path.join(runDir,'submission-ref-'+crypto.randomUUID()+'.tmp');
 try{await write(tmp,{version:1,targetRunId:id(ref.targetRunId),...(ref.targetAttempt?{targetAttempt:id(ref.targetAttempt)}:{})});await fs.rename(tmp,target);}
 finally{await fs.unlink(tmp).catch(e=>{if(e.code!=='ENOENT')throw e;});}
}
async function readSubmissionRef(runDir){
 let ref;
 try{ref=await read(path.join(runDir,'submission-ref.json'));}catch(e){if(e.code==='ENOENT'||e instanceof SyntaxError)return null;throw e;}
 if(!ref||typeof ref!=='object'||Array.isArray(ref)||ref.version!==1||typeof ref.targetRunId!=='string')return null;
 try{
  const targetRunId=id(ref.targetRunId);
  const targetAttempt=typeof ref.targetAttempt==='string'&&ref.targetAttempt?id(ref.targetAttempt):null;
  return {version:1,targetRunId,targetAttempt};
 }catch{return null;}
}
async function prepare(p){await preflight();const resolved=await resolveBankQuestion(p);p={...p,bank:resolved.bank,question:resolved.question};const home=await base(p.root);const {q,dir,spec}=await verifyQuestion(p.bank,p.question);const authorizationScope=await taskScope(path.join(dir,'candidate'),RUN_PROMPT,q.files);require('./question-platform.cjs').checkPlatform(spec.environment);for(const k of ['model','harness','effort','provider'])if(typeof p[k]!=='string'||!p[k].trim())throw Error('Actual '+k+' is required');if(p.agentDeviceId!==undefined&&(typeof p.agentDeviceId!=='string'||!/^[A-Za-z0-9_.:-]{1,128}$/.test(p.agentDeviceId)||p.agentDeviceId==='local'))throw Error('Invalid agent device');if(p.fast!==undefined&&typeof p.fast!=='boolean'&&p.fast!=='ultrafast')throw Error('Invalid fast');if(p.permissionMode!==undefined&&!PERMISSION_MODES.includes(p.permissionMode))throw Error('Invalid permission mode');const runId=p.runId?id(p.runId):crypto.randomUUID(),runDir=await within(home,'runs/'+runId);await fs.mkdir(runDir,{recursive:true});const workspace=p.workspaceRoot?await within(await coordinatorWorkspace({workspace:p.workspaceRoot}),'eval-runs/'+runId):p.workspace?await fs.realpath(p.workspace):path.join(runDir,'workspace');if(p.workspace&&!p.workspaceRoot){if(!path.isAbsolute(p.workspace)||(await fs.lstat(p.workspace)).isSymbolicLink())throw Error('Workspace must be a real absolute directory');}const fastVal=p.fast==='ultrafast'?'ultrafast':p.fast===true;try{const old=await read(path.join(runDir,'run.json'));const oldFast=old.fast==='ultrafast'?'ultrafast':old.fast===true;if(old.bank!==await fs.realpath(p.bank)||old.distributionHash!==sha(JSON.stringify(q.files))||old.question!==p.question||old.model!==p.model||old.provider!==p.provider||old.effort!==p.effort||old.harness!==p.harness||(old.agentDeviceId??null)!==(p.agentDeviceId??null)||oldFast!==fastVal||(old.permissionMode??null)!==(p.permissionMode??null)||old.workspace!==workspace)throw Error('Run identity conflict');return {...old,workspace,prompt:RUN_PROMPT,authorizationScope};}catch(e){if(e.code!=='ENOENT')throw e;}const record={runId,batchId:p.batchId??null,questionId:spec.id,title:spec.title,revision:spec.revision,releaseHash:q.sourceManifestSha256,distributionHash:sha(JSON.stringify(q.files)),bank:await fs.realpath(p.bank),question:p.question,model:p.model,harness:p.harness,effort:p.effort,provider:p.provider,...(p.agentDeviceId?{agentDeviceId:p.agentDeviceId}:{}),...(fastVal?{fast:fastVal}:{}),...(p.permissionMode?{permissionMode:p.permissionMode}:{}),status:'prepared',createdAt:new Date().toISOString(),workspace,executionChannel:p.executionChannel==='Cindy task'?'Cindy task':'Orca Worker',costUSD:null};const r=await require('./prepare-copy.cjs')({runDir,workspace,candidate:path.join(dir,'candidate'),expectedHashes:Object.fromEntries(Object.entries(q.files).filter(([name])=>name.startsWith('candidate/')).map(([name,hash])=>[name.slice(10),hash])),record,read,write,files,within});return {...r,workspace,prompt:RUN_PROMPT,authorizationScope};}

async function loadRun(p){const dir=await within(await base(p.root),'runs/'+id(p.runId));return {dir,r:await read(path.join(dir,'run.json'))};}
// Keep ungraded terminal failures in the existing run record before freeing a Worker slot.
async function recordFailure(p){
 const {dir,r}=await loadRun(p),receipt=p.receipt;
 if(!receipt?.workerId||!receipt.sessionId||(!Number.isFinite(ms(receipt.completedAt))||ms(receipt.completedAt)<=0)||!['done','error'].includes(receipt.status))throw Error('Terminal receipt required');
 try{return publicResult(await effectiveResult(dir));}catch(e){if(e.code!=='ENOENT')throw e;}
 if(r.status==='failed'){
  if(['workerId','sessionId','completedAt','status'].some(k=>r.terminalReceipt?.[k]!==receipt[k]))throw Error('Terminal receipt conflict');
  return publicResult(r);
 }
 const failed={...r,status:'failed',score:null,scoreExact:null,...timing(receipt),reason:typeof p.reason==='string'?p.reason:'Worker did not complete',terminalReceipt:receipt};
 const target=await within(dir,'run.json'),tmp=await within(dir,'run-'+crypto.randomUUID()+'.tmp');
 try{await write(tmp,failed);await fs.rename(tmp,target);}finally{await fs.unlink(tmp).catch(e=>{if(e.code!=='ENOENT')throw e;});}
 return publicResult(failed);
}
const isShareDeviceId=v=>typeof v==='string'&&v.startsWith('share:');
function subscriptionProviderFamily(providerId){
 if(typeof providerId!=='string')return null;
 if(providerId==='anthropic'||/^anthropic-sub-[a-f0-9]{8}$/.test(providerId))return 'anthropic';
 if(providerId==='openai'||/^openai-sub-[a-f0-9]{8}$/.test(providerId))return 'openai';
 return null;
}
function providerMatches(expected,actual){
 if(actual===expected)return true;
 const ef=subscriptionProviderFamily(expected),af=subscriptionProviderFamily(actual);
 return !!ef&&ef===af;
}
function deviceMatches(expectedDevice,actualDevice){
 if(actualDevice===undefined)return true;
 const exp=expectedDevice||null,act=actualDevice||null;
 if(act===exp)return true;
 return !isShareDeviceId(exp)&&!isShareDeviceId(act);
}
async function grade(p){
 const {dir,r}=await loadRun(p);
 if(!['Orca Worker','Cindy task'].includes(p.receipt?.channel)||!p.receipt.sessionId||!p.receipt.completedAt)throw Error('Terminal receipt required');
 const effortOk=(a,b,h)=>(h==='acp'&&(b==null||b===''||b==='default'))||(a==null||a===''||a==='default'?'default':a)===(b==null||b===''||b==='default'?'default':b);
 const configMismatch=cfg=>!cfg||cfg.model!==r.model||!providerMatches(r.provider,cfg.providerId)||!effortOk(cfg.effort,r.effort,r.harness)||!deviceMatches(r.agentDeviceId,cfg.agentDeviceId);
 if(p.receipt.channel==='Cindy task'&&(!p.receipt.runId||!p.receipt.execution||configMismatch(p.receipt.acceptedConfig)))throw Error('Host execution receipt mismatch');
 if(p.receipt.channel==='Orca Worker'&&p.receipt.acceptedConfig&&configMismatch(p.receipt.acceptedConfig))throw Error('Host execution receipt mismatch');
 try{return publicResult(await effectiveResult(dir));}catch(e){if(e.code!=='ENOENT')throw e;}
 const resultPath=path.join(dir,'result.json'),completionPath=path.join(dir,'grading-completion.json');
 async function publish(result){
  if(result.runId!==r.runId||result.distributionHash!==r.distributionHash||!['graded','environment_invalid'].includes(result.status))throw Error('Grading receipt mismatch');
  try{await write(resultPath,result);}catch(e){if(e.code!=='EEXIST')throw e;if(JSON.stringify(await read(resultPath))!==JSON.stringify(result))throw e;}
  try{const ex=await read(path.join(dir,'grader-execution.json'));if(ex?.attempt)await cleanupAbandonedGradingAttempts(dir,ex.attempt);}catch{}
  return {...publicResult(result),runId:r.runId};
 }
 try{return await publish(await read(completionPath));}catch(e){if(e.code!=='ENOENT')throw e;}
 const {q,dir:questionDir,spec}=await verifyQuestion(r.bank,r.question);
 if(sha(JSON.stringify(q.files))!==r.distributionHash)throw Error('Distribution changed');
 let execution;
 try{execution=await read(path.join(dir,'grader-execution.json'));}catch(e){if(e.code!=='ENOENT')throw e;}
 if(!execution){
  await preflight();
  const processResult=await runCommand('python3',['-B',path.join(__dirname,'grade-run.py'),dir,r.workspace||path.join(dir,'workspace'),path.join(questionDir,'author/grade.py'),q.files['author/grade.py']],{input:JSON.stringify(p.receipt)});
  if(processResult.errorCode)throw require('./python-runtime.cjs').startupError(processResult.errorCode);
  if(processResult.code===76)throw Error('Grader changed; restore the question version and resume grading.');
  if(processResult.code===75)throw Error('评分仍在运行或执行状态未知，已有作答保留，不会重复评分。');
  if(processResult.code===74){const code=/EVAL_INPUT_ERROR:([A-Z_]+)/.exec(processResult.stderr)?.[1]||'EIO';throw inputError({code},false,'评分快照');}
  if(processResult.code!==0||processResult.timedOut)throw Error('本地评分中断，请恢复评测以重新评分；已有作答保留，不会重新调用模型。');
  execution=await read(path.join(dir,'grader-execution.json'));
 }
 if(typeof execution.timedOut!=='boolean'||!(execution.code===null||Number.isInteger(execution.code)))throw Error('Grading receipt mismatch');
 const attempt=execution.attempt?await within(dir,id(execution.attempt)):dir;
 const snapshot=path.join(attempt,'submission'),output=path.join(attempt,'external-grade.json');
 const expected=execution.submissionHashes,actual=await files(snapshot);
 if(!expected||Object.keys(expected).length!==Object.keys(actual).length||Object.entries(expected).some(([name,hash])=>actual[name]!==hash))throw Error('Submission changed; existing evidence preserved');
 const context=await read(path.join(attempt,'grading-context.json'));
 if(!context.receipt||context.receipt.sessionId!==p.receipt.sessionId||context.receipt.completedAt!==p.receipt.completedAt)throw Error('Terminal receipt conflict');
 let raw;try{raw=await read(output);}catch(e){raw={status:'environment_invalid',reason:e.code==='PACKAGE_INVALID'?e.message:'Grader produced no result'};}
 const environmentDiagnostic=await environmentEvidence(r.workspace,path.join(questionDir,'candidate'));
 if(execution.code!==0||execution.timedOut)raw={status:'environment_invalid',reason:'Grader process failed or timed out'};
 let calculated=null;if(raw?.status==='graded'){try{calculated=score(spec,raw.items,raw.metrics);}catch(e){raw={status:'environment_invalid',reason:e.message};}}
 const receipt=context.receipt;
 const executedEffort=observedExecutedEffort(r.effort,receipt);
 const hasObservedDevice=receipt?.acceptedConfig?.agentDeviceId!==undefined;
 const observedDevice=hasObservedDevice?(typeof receipt.acceptedConfig.agentDeviceId==='string'&&receipt.acceptedConfig.agentDeviceId?receipt.acceptedConfig.agentDeviceId:null):undefined;
 const baseRecord={...r};
 if(hasObservedDevice){
  const requestedDevice=r.agentDeviceId||null;
  if(observedDevice)baseRecord.agentDeviceId=observedDevice;
  else delete baseRecord.agentDeviceId;
  if(observedDevice!==requestedDevice)baseRecord.requestedAgentDeviceId=requestedDevice||'local';
 }
 const result={...baseRecord,environmentDiagnostic,status:raw?.status==='graded'?'graded':'environment_invalid',score:calculated?.value??null,scoreExact:calculated?.exact??null,...(calculated?.metrics?{metrics:calculated.metrics}:{}),...(executedEffort?{executedEffort}:{}),receipt:{...receipt,provenance:receipt.channel==='Cindy task'?'host-api-observed':receipt.provenance==='host-team-observed'?'host-team-observed':'coordinator-reported'},gradedAt:new Date().toISOString(),...timing(receipt,context.gradingStartedAt,Date.now()),reason:raw?.reason??null};
 try{await write(completionPath,result);}catch(e){if(e.code!=='EEXIST')throw e;return publish(await read(completionPath));}
 return publish(result);
}
function observedExecutedEffort(configured,receipt){
 const raw=typeof receipt?.acceptedConfig?.effort==='string'?receipt.acceptedConfig.effort.trim():'';
 if(!raw||raw==='default'||raw===configured)return null;
 return raw;
}
// Review sidecars may add timing and diagnostics, never overwrite independent scores.
function reviewMetadata(review){const out={};if(!review||typeof review!=='object'||Array.isArray(review))return out;for(const k of ['qualityVersion','environmentDiagnostic','durationSeconds','queueSeconds','gradingSeconds','timingBasis','totalTokens','costUSD','costBasis','executedEffort','interrupted','interruptionCount','interruptedGapSeconds'])if(review[k]!==undefined)out[k]=review[k];return out;}
async function readReview(file){try{const review=await readMetadata(file);return review&&typeof review==='object'&&!Array.isArray(review)?review:null;}catch(e){if(e.code==='ENOENT')return {};if(e.code==='PACKAGE_INVALID'||e instanceof SyntaxError)return null;throw e;}}
async function effectiveResult(dir){const result=await read(path.join(dir,'result.json'));return {...result,...reviewMetadata(await readReview(path.join(dir,'assessment-review.json')))};}
async function reconcileResult(p){
 const {dir,r}=await loadRun(p),old=await effectiveResult(dir),prior=await readReview(path.join(dir,'assessment-review.json'));if(prior===null)throw Error('评分诊断损坏，请恢复诊断文件后重试费用复核；原成绩保留。');
 let updates;
 if(p.usageOnly===true){
  updates={qualityVersion:2};
  let changed=false;
  if(p.receipt){
   const t=timing(p.receipt);
   if(old.costUSD==null&&t.costUSD!=null){updates.costUSD=t.costUSD;if(t.costBasis&&t.costBasis!=='unknown')updates.costBasis=t.costBasis;changed=true;}
   for(const k of ['totalTokens','durationSeconds','queueSeconds','timingBasis']){
    const v=t[k];
    if((old[k]==null||old[k]==='unavailable'||old[k]==='unknown')&&v!=null&&v!=='unavailable'&&v!=='unknown'){updates[k]=v;changed=true;}
   }
   const eff=observedExecutedEffort(r.effort,p.receipt);
   if(!old.executedEffort&&eff){updates.executedEffort=eff;changed=true;}
  }
  if(!changed)return {...publicResult(old),runId:r.runId};
 }else{
  const bank=await bankInfo(r.bank),questionDir=await within(bank.root,bank.manifest.questions.find(q=>q.key===r.question).path);
  const environmentDiagnostic=(await existsDir(r.workspace))?await environmentEvidence(r.workspace,path.join(questionDir,'candidate')):(old.environmentDiagnostic??null);
  updates={qualityVersion:2,environmentDiagnostic};
  if(p.receipt){const t=timing(p.receipt);for(const [k,v] of Object.entries(t))if(v!=null&&v!=='unavailable'&&v!=='unknown')updates[k]=v;const eff=observedExecutedEffort(r.effort,p.receipt);if(eff)updates.executedEffort=eff;}
 }
 const target=path.join(dir,'assessment-review.json'),tmp=target+'.'+crypto.randomUUID()+'.tmp';
 // Keep old review records for audit, but retire their untrusted score overrides.
 if(prior.qualityVersion===1)await fs.copyFile(target,path.join(dir,'assessment-review-v1.json'),require('node:fs').constants.COPYFILE_EXCL).catch(e=>{if(e.code!=='EEXIST')throw e;});
 await write(tmp,{...reviewMetadata(prior),...updates});await fs.rename(tmp,target);
 return {...publicResult({...old,...updates}),runId:r.runId};
}
async function listRawRuns(home){
 let names;try{names=await fs.readdir(path.join(home,'runs'),{withFileTypes:true});}catch(e){if(e.code==='ENOENT')return [];throw e;}
 const out=[];
 for(const entry of names){
  if(!entry.isDirectory()||!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(entry.name))continue;
  const dir=await within(home,'runs/'+id(entry.name));
  try{
   let r;try{r=await effectiveResult(dir);}catch(e){if(e.code!=='ENOENT')throw e;r=await read(path.join(dir,'run.json'));}
   if(!r||Array.isArray(r)||typeof r.runId!=='string'||typeof r.status!=='string')continue;
   out.push({dir,r});
  }catch(e){if(e.code==='ENOENT'||e instanceof SyntaxError)continue;throw e;}
 }
 return out;
}
async function resolveSourceCandidateHash(src,bankCache,cachedSuitesList){
 if(typeof src?.bank==='string'&&src.bank&&typeof src.distributionHash==='string'&&src.distributionHash){
  let info=bankCache.get(src.bank);
  if(info===undefined){
   try{info=await bankInfo(src.bank);}catch{info=null;}
   bankCache.set(src.bank,info);
  }
  const matchedQ=info?.manifest?.questions?.find(q=>q.key===src.question);
  if(matchedQ?.files&&sha(JSON.stringify(matchedQ.files))===src.distributionHash){
   const ch=candidateHash(matchedQ.files);
   if(ch)return ch;
  }
  const srcKey=sha(src.bank);
  for(const s of cachedSuitesList||[]){
   const q=(s.questions||[]).find(x=>x.expectedSourceKey===srcKey&&x.distributionHash===src.distributionHash&&x.candidateSha256);
   if(q)return q.candidateSha256;
  }
 }
 return null;
}
async function resolveSubmissionSnapshot(home,runId,attemptName){
 const startId=id(runId);
 const startDir=await within(home,'runs/'+startId);
 const localAttempt=attemptName?await within(startDir,id(attemptName)):startDir;
 const localSnapshot=await within(localAttempt,'submission');
 if(await existsDir(localSnapshot)){
  return {snapshot:localSnapshot,snapshotOwnerRunId:startId,snapshotOwnerAttempt:attemptName||null,viaRef:false};
 }
 const visited=new Set([startId]);
 let curDir=startDir;
 for(let hop=0;hop<8;hop++){
  const ref=await readSubmissionRef(curDir);
  if(!ref||visited.has(ref.targetRunId))break;
  visited.add(ref.targetRunId);
  const targetDir=await within(home,'runs/'+ref.targetRunId);
  let targetAttempt=ref.targetAttempt;
  if(!targetAttempt){
   try{const ex=await read(path.join(targetDir,'grader-execution.json'));if(typeof ex?.attempt==='string'&&ex.attempt)targetAttempt=id(ex.attempt);}catch{}
  }
  const targetAttemptDir=targetAttempt?await within(targetDir,targetAttempt):targetDir;
  const targetSnapshot=await within(targetAttemptDir,'submission');
  if(await existsDir(targetSnapshot)){
   return {snapshot:targetSnapshot,snapshotOwnerRunId:ref.targetRunId,snapshotOwnerAttempt:targetAttempt||null,viaRef:true};
  }
  curDir=targetDir;
 }
 return null;
}
async function verifySourceSubmission(home,srcRunId,{verifyHashes=false}={}){
 const srcDir=await within(home,'runs/'+id(srcRunId));
 const execution=await read(path.join(srcDir,'grader-execution.json'));
 if(!execution||typeof execution!=='object'||!execution.submissionHashes||typeof execution.submissionHashes!=='object'||Array.isArray(execution.submissionHashes))throw Error('源作答缺少不可变提交快照，无法离线重评。');
 const attempt=execution.attempt?await within(srcDir,id(execution.attempt)):srcDir;
 const resolved=await resolveSubmissionSnapshot(home,srcRunId,execution.attempt||null);
 if(!resolved)throw Error('源作答提交目录不存在，无法离线重评。');
 const {snapshot,snapshotOwnerRunId,snapshotOwnerAttempt}=resolved;
 if(verifyHashes){
  const actual=await files(snapshot),expected=execution.submissionHashes;
  if(Object.keys(actual).length!==Object.keys(expected).length||Object.entries(expected).some(([name,hash])=>actual[name]!==hash))throw Error('源作答快照校验失败，已拒绝离线重评。');
 }
 let context=null;
 try{context=await read(path.join(attempt,'grading-context.json'));}catch(e){if(e.code!=='ENOENT')throw e;}
 return {srcDir,attempt,snapshot,snapshotOwnerRunId,snapshotOwnerAttempt,execution,context};
}
async function handoffSnapshotsBeforeDelete(home,deleteSet){
 if(!deleteSet.size)return;
 let entries;
 try{entries=await fs.readdir(path.join(home,'runs'),{withFileTypes:true});}catch(e){if(e.code==='ENOENT')return;throw e;}
 const dependentsByOwner=new Map();
 for(const entry of entries){
  if(!entry.isDirectory()||deleteSet.has(entry.name))continue;
  let safeId;try{safeId=id(entry.name);}catch{continue;}
  const dir=await within(home,'runs/'+safeId);
  const ref=await readSubmissionRef(dir);
  if(!ref)continue;
  let execution=null;
  try{execution=await read(path.join(dir,'grader-execution.json'));}catch{}
  const resolved=await resolveSubmissionSnapshot(home,safeId,execution?.attempt||null);
  if(!resolved||!resolved.viaRef)continue;
  if(!deleteSet.has(resolved.snapshotOwnerRunId)){
   // An intermediate hop is being deleted while the real snapshot owner survives: collapse ref directly to owner.
   if(deleteSet.has(ref.targetRunId)){
    await writeSubmissionRef(dir,{targetRunId:resolved.snapshotOwnerRunId,targetAttempt:resolved.snapshotOwnerAttempt});
   }
   continue;
  }
  const key=resolved.snapshotOwnerRunId;
  if(!dependentsByOwner.has(key))dependentsByOwner.set(key,{ownerAttempt:resolved.snapshotOwnerAttempt,ownerSnapshot:resolved.snapshot,dependents:[]});
  dependentsByOwner.get(key).dependents.push({runId:safeId,dir,attempt:typeof execution?.attempt==='string'&&execution.attempt?id(execution.attempt):null});
 }
 for(const [,group]of dependentsByOwner){
  if(!(await existsDir(group.ownerSnapshot)))continue;
  // Deterministic heir so a retried handoff never picks a different heir and forms a reference cycle.
  group.dependents.sort((a,b)=>(Number(!!b.attempt)-Number(!!a.attempt))||a.runId.localeCompare(b.runId));
  const heir=group.dependents[0];
  if(!heir)continue;
  // 1) Forward siblings to the heir first. The heir still references the owner, so every sibling stays resolvable
  //    whether this step, the move or the cleanup is interrupted; a retry converges on the same heir.
  for(const sib of group.dependents.slice(1)){
   await writeSubmissionRef(sib.dir,{targetRunId:heir.runId,targetAttempt:heir.attempt});
  }
  // 2) Move the only snapshot copy to the heir. A local snapshot always wins over a stale reference.
  const heirAttemptDir=heir.attempt?await within(heir.dir,heir.attempt):heir.dir;
  await fs.mkdir(heirAttemptDir,{recursive:true});
  const heirSnapshot=await within(heirAttemptDir,'submission');
  if(!(await existsDir(heirSnapshot))){
   await fs.rename(group.ownerSnapshot,heirSnapshot);
  }
  // 3) Only now drop the heir's own reference.
  await fs.unlink(path.join(heir.dir,'submission-ref.json')).catch(e=>{if(e.code!=='ENOENT')throw e;});
 }
}
async function removeRunWithWorkspace(home,runId){
 const safeId=id(runId);
 const dir=await within(home,'runs/'+safeId);
 let workspace=null;
 try{await fs.lstat(dir);}catch(e){if(e.code==='ENOENT')return {deletedRun:false,deletedWorkspace:false};throw e;}
 for(const fn of ['result.json','run.json']){
  try{const rec=await read(path.join(dir,fn));if(typeof rec?.workspace==='string'&&rec.workspace){workspace=rec.workspace;break;}}catch{}
 }
 let deletedWorkspace=false;
 if(workspace){
  const managed=await isManagedWorkspace(home,safeId,workspace);
  if(managed&&!managed.startsWith(dir+path.sep)){
   await fs.rm(managed,{recursive:true,force:true}).catch(()=>{});
   deletedWorkspace=true;
  }
 }
 await fs.rm(dir,{recursive:true,force:true});
 return {deletedRun:true,deletedWorkspace};
}
async function deleteRuns(p){
 const home=await base(p.root);
 const ids=[...new Set((Array.isArray(p.runIds)?p.runIds:[]).filter(x=>typeof x==='string'&&x.trim()))];
 const deleteSet=new Set(ids.map(x=>id(x)));
 await handoffSnapshotsBeforeDelete(home,deleteSet);
 let deletedRuns=0,deletedWorkspaces=0;
 for(const runId of ids){
  const res=await removeRunWithWorkspace(home,runId);
  if(res.deletedRun)deletedRuns++;
  if(res.deletedWorkspace)deletedWorkspaces++;
 }
 return {deletedRuns,deletedWorkspaces};
}
async function deleteHistoricalBank(p){
 const home=await base(p.root);
 const ids=[...new Set((Array.isArray(p.runIds)?p.runIds:[]).filter(x=>typeof x==='string'&&x.trim()))];
 const deleteSet=new Set(ids.map(x=>id(x)));
 await handoffSnapshotsBeforeDelete(home,deleteSet);
 let deletedRuns=0,deletedWorkspaces=0,deletedBanks=0,deletedIndex=false;
 for(const runId of ids){
  const res=await removeRunWithWorkspace(home,runId);
  if(res.deletedRun)deletedRuns++;
  if(res.deletedWorkspace)deletedWorkspaces++;
 }
 for(const bankId of [...new Set(Array.isArray(p.onlineBankIds)?p.onlineBankIds:[])]){
  if(typeof bankId!=='string'||!/^[a-f0-9]{64}$/.test(bankId))throw Error('Invalid online bank ID');
  const dir=await within(home,'online/banks/'+bankId);
  try{await fs.lstat(dir);await fs.rm(dir,{recursive:true,force:true});deletedBanks++;}catch(e){if(e.code!=='ENOENT')throw e;}
 }
 if(typeof p.indexId==='string'&&p.indexId){
  if(!/^[a-f0-9]{64}$/.test(p.indexId))throw Error('Invalid index ID');
  const dir=await within(home,'online/indices/'+p.indexId);
  try{await fs.lstat(dir);await fs.rm(dir,{recursive:true,force:true});deletedIndex=true;}catch(e){if(e.code!=='ENOENT')throw e;}
 }
 return {deletedRuns,deletedWorkspaces,deletedBanks,deletedIndex};
}
async function regradePlan(p){
 const home=await base(p.root);
 const targets=(Array.isArray(p.targets)?p.targets:[]).filter(t=>t&&typeof t.key==='string'&&typeof t.candidateSha256==='string'&&/^[a-f0-9]{64}$/.test(t.candidateSha256)&&typeof t.distributionHash==='string'&&t.distributionHash);
 if(!targets.length)return {eligibleCount:0,questionCount:0,configCount:0,questionKeys:[],items:[]};
 const rawRuns=await listRawRuns(home);
 if(!rawRuns.length)return {eligibleCount:0,questionCount:0,configCount:0,questionKeys:[],items:[]};
 const cachedSuitesList=await online.cachedSuites(p),bankCache=new Map();
 const coveredByTarget=new Map(),gradedSourcePairs=new Set();
 for(const {r}of rawRuns){
  const pub=publicResult(r),ck=configKey(pub);
  if(r.status==='graded'&&r.distributionHash){
   const k=r.questionId+'\0'+r.revision+'\0'+r.releaseHash+'\0'+r.distributionHash+'\0'+ck;
   if(!coveredByTarget.has(k))coveredByTarget.set(k,new Set());
   if(pub.sourceKey)coveredByTarget.get(k).add(pub.sourceKey);
   if(r.regradedFromRunId)gradedSourcePairs.add(r.distributionHash+'\0'+r.regradedFromRunId);
  }
 }
 const items=[],targetQuestionSet=new Set(),configSet=new Set();
 for(const t of targets){
  const qid=t.questionId||t.key.split(':').pop().split('@')[0];
  const tSources=new Set((Array.isArray(t.sourceKeys)?t.sourceKeys:[t.sourceKey]).filter(Boolean));
  const byConfig=new Map();
  for(const {r}of rawRuns){
   if(r.questionId!==qid||r.distributionHash===t.distributionHash)continue;
   if(!['graded','environment_invalid'].includes(r.status))continue;
   if(gradedSourcePairs.has(t.distributionHash+'\0'+r.runId))continue;
   const srcCand=await resolveSourceCandidateHash(r,bankCache,cachedSuitesList);
   if(srcCand!==t.candidateSha256)continue;
   try{await verifySourceSubmission(home,r.runId,{verifyHashes:false});}catch{continue;}
   const pub=publicResult(r),ck=configKey(pub);
   const existingSources=coveredByTarget.get(qid+'\0'+t.revision+'\0'+t.releaseHash+'\0'+t.distributionHash+'\0'+ck);
   if(existingSources&&(tSources.size===0||[...existingSources].some(sk=>tSources.has(sk))))continue;
   if(!byConfig.has(ck))byConfig.set(ck,[]);
   byConfig.get(ck).push(r);
  }
  for(const [ck,list]of byConfig){
   list.sort((a,b)=>(Number(b.status==='graded')-Number(a.status==='graded'))||(stamp(b)-stamp(a))||String(b.runId).localeCompare(String(a.runId)));
   const best=list[0];
   targetQuestionSet.add(t.key);configSet.add(ck);
   items.push({targetKey:t.key,targetTitle:t.title||qid,targetRevision:t.revision,sourceRunId:best.runId,sourceRevision:best.revision||'',sourceStatus:best.status,model:best.model,effort:best.effort,harness:best.harness,provider:best.provider,configKey:ck});
  }
 }
 return {eligibleCount:items.length,questionCount:targetQuestionSet.size,configCount:configSet.size,questionKeys:[...targetQuestionSet],items};
}
async function coordinationBatchMap(home){
 const batches=new Map();
 try{
  for(const f of await fs.readdir(path.join(home,'coordination'))){
   if(!f.endsWith('.json')||f.endsWith('-state.json'))continue;
   try{
    const plan=await read(path.join(home,'coordination',f));
    for(const item of plan.items||[])if(item.runId)batches.set(item.runId,f.slice(0,-5));
   }catch{}
  }
 }catch(e){if(e.code!=='ENOENT')throw e;}
 return batches;
}
async function regradeRun(p){
 const home=await base(p.root);
 const srcRunId=id(p.sourceRunId);
 const resolved=await resolveBankQuestion(p);
 const {q:targetQ,dir:targetDir,spec:targetSpec}=await verifyQuestion(resolved.bank,resolved.question);
 require('./question-platform.cjs').checkPlatform(targetSpec.environment);
 const targetCandidateHash=candidateHash(targetQ.files);
 if(!targetCandidateHash)throw Error('目标题目缺少 candidate 文件清单，无法离线重评。');
 const targetDistributionHash=sha(JSON.stringify(targetQ.files));
 const targetBankReal=await fs.realpath(resolved.bank);
 const srcDir=await within(home,'runs/'+srcRunId);
 const src=await effectiveResult(srcDir);
 if(!src||!['graded','environment_invalid'].includes(src.status))throw Error('源评测记录未完成评分，无法离线重评。');
 if(src.questionId!==targetSpec.id)throw Error('源题与目标题不是同一道题，禁止离线重评。');
 if(src.distributionHash===targetDistributionHash)throw Error('源记录已是目标题库版本，无需离线重评。');
 const sourceCandidateHash=await resolveSourceCandidateHash(src,new Map(),await online.cachedSuites(p));
 if(!sourceCandidateHash||sourceCandidateHash!==targetCandidateHash)throw Error('源题与目标题的 candidate 文件不一致，禁止离线重评。');
 const {snapshot:srcSnapshot,snapshotOwnerRunId,snapshotOwnerAttempt,execution:srcExecution,context:srcContext}=await verifySourceSubmission(home,srcRunId,{verifyHashes:true});
 const rawRuns=await listRawRuns(home);
 for(const {r}of rawRuns){
  if(r.status==='graded'&&r.regradedFromRunId===srcRunId&&r.distributionHash===targetDistributionHash&&r.bank===targetBankReal){
   return {...publicResult(r),runId:r.runId,reused:true};
  }
 }
 const rawById=new Map(rawRuns.map(({r})=>[r.runId,r]));
 const lineage=[];
 const seenAnc=new Set();
 let curAnc=src;
 while(curAnc&&typeof curAnc.runId==='string'&&curAnc.runId&&!seenAnc.has(curAnc.runId)&&lineage.length<16){
  seenAnc.add(curAnc.runId);
  lineage.push(curAnc);
  const pid=typeof curAnc.regradedFromRunId==='string'&&curAnc.regradedFromRunId?curAnc.regradedFromRunId:null;
  const oid=typeof curAnc.originRunId==='string'&&curAnc.originRunId?curAnc.originRunId:null;
  if(pid&&!seenAnc.has(pid)&&rawById.has(pid)){curAnc=rawById.get(pid);continue;}
  if(oid&&!seenAnc.has(oid)&&rawById.has(oid)){curAnc=rawById.get(oid);continue;}
  break;
 }
 const rootAnc=lineage[lineage.length-1]||src;
 const originRunId=(typeof rootAnc.originRunId==='string'&&rootAnc.originRunId)
  ||(typeof src.originRunId==='string'&&src.originRunId)
  ||(typeof rootAnc.regradedFromRunId==='string'&&rootAnc.regradedFromRunId)
  ||rootAnc.runId
  ||srcRunId;
 let originBatchId=[
  rootAnc.originBatchId,
  rootAnc.regradedFromBatchId,
  src.originBatchId,
  src.regradedFromBatchId,
  !rootAnc.regradedFromRunId?rootAnc.batchId:null,
 ].find(v=>typeof v==='string'&&v)||null;
 if(!originBatchId){
  const batches=await coordinationBatchMap(home);
  originBatchId=batches.get(originRunId)||null;
 }
 const costSrc=lineage.find(x=>Number.isFinite(x.costUSD))||src;
 await preflight();
 const newRunId=crypto.randomUUID(),newRunDir=await within(home,'runs/'+newRunId);
 await fs.mkdir(newRunDir,{recursive:true});
 let published=false;
 try{
  const receipt=(src.receipt&&typeof src.receipt==='object')?src.receipt:(srcContext?.receipt&&typeof srcContext.receipt==='object')?srcContext.receipt:{channel:src.executionChannel==='Cindy task'?'Cindy task':'Orca Worker',sessionId:'regrade:'+srcRunId,completedAt:src.gradedAt||src.createdAt||new Date().toISOString(),provenance:'offline-regrade'};
  const record={
   runId:newRunId,
   batchId:p.batchId??null,
   questionId:targetSpec.id,
   title:targetSpec.title,
   revision:targetSpec.revision,
   releaseHash:targetQ.sourceManifestSha256,
   distributionHash:targetDistributionHash,
   bank:targetBankReal,
   question:resolved.question,
   model:src.model,
   harness:src.harness,
   effort:src.effort,
   provider:src.provider,
   ...(src.agentDeviceId?{agentDeviceId:src.agentDeviceId}:{}),
   ...(src.fast?{fast:src.fast}:{}),
   ...(src.permissionMode?{permissionMode:src.permissionMode}:{}),
   status:'prepared',
   createdAt:src.createdAt||new Date().toISOString(),
   workspace:srcSnapshot,
   executionChannel:src.executionChannel==='Cindy task'?'Cindy task':'Orca Worker',
   costUSD:null,
   regradedFromRunId:srcRunId,
   originRunId,
   ...(originBatchId?{originBatchId,regradedFromBatchId:originBatchId}:{}),
   regradedFromRevision:src.revision||'',
   regradedFromReleaseHash:src.releaseHash||'',
  };
  await write(path.join(newRunDir,'run.json'),record);
  const processResult=await runCommand('python3',['-B',path.join(__dirname,'grade-run.py'),newRunDir,srcSnapshot,path.join(targetDir,'author/grade.py'),targetQ.files['author/grade.py']],{input:JSON.stringify(receipt)});
  if(processResult.errorCode)throw require('./python-runtime.cjs').startupError(processResult.errorCode);
  if(processResult.code===76)throw Error('Grader changed; restore the question version and resume grading.');
  if(processResult.code===75)throw Error('评分仍在运行或执行状态未知，已有作答保留，不会重复评分。');
  if(processResult.code===74){const code=/EVAL_INPUT_ERROR:([A-Z_]+)/.exec(processResult.stderr)?.[1]||'EIO';throw inputError({code},false,'评分快照');}
  if(processResult.code!==0||processResult.timedOut)throw Error('本地评分中断，请重试离线重评；已有成绩保留。');
  const execution=await read(path.join(newRunDir,'grader-execution.json'));
  if(typeof execution.timedOut!=='boolean'||!(execution.code===null||Number.isInteger(execution.code)))throw Error('Grading receipt mismatch');
  const attempt=execution.attempt?await within(newRunDir,id(execution.attempt)):newRunDir;
  const snapshot=path.join(attempt,'submission'),output=path.join(attempt,'external-grade.json');
  const expected=srcExecution.submissionHashes,actual=await files(snapshot);
  if(Object.keys(expected).length!==Object.keys(actual).length||Object.entries(expected).some(([name,hash])=>actual[name]!==hash))throw Error('Submission changed; existing evidence preserved');
  const context=await read(path.join(attempt,'grading-context.json'));
  let raw;try{raw=await read(output);}catch(e){raw={status:'environment_invalid',reason:e.code==='PACKAGE_INVALID'?e.message:'Grader produced no result'};}
  const environmentDiagnostic=await environmentEvidence(snapshot,path.join(targetDir,'candidate'));
  if(execution.code!==0||execution.timedOut)raw={status:'environment_invalid',reason:'Grader process failed or timed out'};
  let calculated=null;if(raw?.status==='graded'){try{calculated=score(targetSpec,raw.items,raw.metrics);}catch(e){raw={status:'environment_invalid',reason:e.message};}}
  const gradingSeconds=Number.isFinite(context?.gradingStartedAt)?Math.max(0,Math.round((Date.now()-context.gradingStartedAt)/1000)):null;
  const result={
   ...record,
   environmentDiagnostic,
   status:raw?.status==='graded'?'graded':'environment_invalid',
   score:calculated?.value??null,
   scoreExact:calculated?.exact??null,
   ...(calculated?.metrics?{metrics:calculated.metrics}:{}),
   ...(src.executedEffort?{executedEffort:src.executedEffort}:{}),
   ...(src.interrupted===true?{interrupted:true,...(Number.isInteger(src.interruptionCount)?{interruptionCount:src.interruptionCount}:{}),...(Number.isFinite(src.interruptedGapSeconds)?{interruptedGapSeconds:src.interruptedGapSeconds}:{})}:{}),
   receipt:{...receipt,provenance:receipt.provenance||'offline-regrade'},
   gradedAt:new Date().toISOString(),
   durationSeconds:src.durationSeconds??null,
   queueSeconds:src.queueSeconds??null,
   gradingSeconds,
   timingBasis:src.timingBasis??'unknown',
   totalTokens:costSrc.totalTokens??src.totalTokens??null,
   costUSD:costSrc.costUSD??null,
   costBasis:costSrc.costBasis??'unknown',
   reason:raw?.reason??null,
  };
  const completionPath=path.join(newRunDir,'grading-completion.json'),resultPath=path.join(newRunDir,'result.json');
  await write(completionPath,result);
  await write(resultPath,result);
  published=true;
  // Deduplicate byte-identical regrade submission by referencing the verified source snapshot.
  try{
   if(snapshotOwnerRunId&&await existsDir(srcSnapshot)){
    await writeSubmissionRef(newRunDir,{targetRunId:snapshotOwnerRunId,targetAttempt:snapshotOwnerAttempt});
    if(await existsDir(srcSnapshot))await fs.rm(snapshot,{recursive:true,force:true}).catch(()=>{});
   }
   await cleanupAbandonedGradingAttempts(newRunDir,execution.attempt);
  }catch{}
  return {...publicResult(result),runId:newRunId};
 }finally{
  if(!published)await fs.rm(newRunDir,{recursive:true,force:true}).catch(()=>{});
 }
}
async function list(p){const home=await base(p.root);let names;try{names=await fs.readdir(path.join(home,'runs'),{withFileTypes:true});}catch(e){if(e.code==='ENOENT')return [];throw e;}const batches=await coordinationBatchMap(home);const out=[];for(const entry of names){if(!entry.isDirectory()||!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(entry.name))continue;const name=entry.name;const dir=await within(home,'runs/'+id(name));try{let r;try{r=await effectiveResult(dir);}catch(e){if(e.code!=='ENOENT')throw e;r=await read(path.join(dir,'run.json'));}if(!r||Array.isArray(r)||typeof r.runId!=='string'||typeof r.status!=='string')throw SyntaxError('Invalid run record');const pub=publicResult(r);const inferredOriginBatch=!pub.originBatchId&&(pub.originRunId||pub.regradedFromRunId)?batches.get(pub.originRunId||pub.regradedFromRunId)||null:null;out.push({...pub,runId:r.runId,batchId:r.batchId||batches.get(r.runId)||null,...(inferredOriginBatch?{originBatchId:inferredOriginBatch,...(!pub.regradedFromBatchId?{regradedFromBatchId:inferredOriginBatch}:{})}:{})});}catch(e){if(e.code==='ENOENT')continue;if(!(e instanceof SyntaxError))throw e;out.push({runId:name,recordError:'评测记录损坏，请恢复该记录文件后刷新；原文件保留，未计分。'});}}return out;}
async function loadSelectedRuns(p){
 if(Array.isArray(p.runIds)&&p.runIds.length){
  const selected=[];
  for(const runId of [...new Set(p.runIds)]){const {dir}=await loadRun({...p,runId});try{selected.push(await effectiveResult(dir));}catch(e){if(e.code!=='ENOENT')throw e;selected.push(await read(path.join(dir,'run.json')));}}
  return selected;
 }
 if(p.standings){
  const all=await list(p);
  return p.batchId?all.filter(r=>r.batchId===p.batchId):all;
 }
 throw Error('Select results');
}
function deriveStandingsFromRuns(runs,p){
 const {questionKey}=require('../standings.js');
 const byKey=new Map();
 for(const r of runs){
  const qid=r?.questionId||String(r?.key||'').split(':').pop().split('@')[0];
  if(!qid)continue;
  const q={key:`${qid}@${r.revision||'v1'}`,questionId:qid,title:r.title||r.question||qid,revision:r.revision||'',releaseHash:r.releaseHash||'',distributionHash:r.distributionHash||''};
  const k=questionKey(q);
  if(!byKey.has(k))byKey.set(k,q);
 }
 const questions=[...byKey.values()];
 const defaultTitle=questions.length===1?(questions[0].title||questions[0].questionId):(p.locale==='zh-CN'?'评测成绩':'Evaluation Standings');
 return {title:typeof p.title==='string'&&p.title.trim()?p.title.trim():defaultTitle,mode:p.mode==='average'?'average':'latest',questions};
}
async function exportReport(p){
 const selected=await loadSelectedRuns(p);
 if(p.format==='poster_svg'){
  const standingsOpts=p.standings||deriveStandingsFromRuns(selected,p);
  return require('../lib/standings-summary.cjs').exportPosterSvg(selected,{...standingsOpts,locale:p.locale,theme:p.theme,collapseEfforts:p.collapseEfforts,maxRows:p.maxRows});
 }
 return {format:'html',html:p.standings?require('../lib/standings-report.cjs')(selected.map(publicResult),{...p.standings,locale:p.locale}):report(selected,p.locale),name:'evaluation-'+new Date().toISOString().slice(0,10)+'.html'};
}
async function standings(p){
 const rows=await list(p);
 return require('../lib/standings-summary.cjs').summarizeStandings(rows,p.questions||[],p);
}
async function missingCoverage(p){
 const rows=await list(p);
 return require('../lib/standings-summary.cjs').computeMissingCoverage(rows,p.questions||[],p.configurations||[],p.permissionMode);
}
async function draft(p){
 const home=await base(p.root);id(p.id);id(p.revision);
 const dir=await within(home,'drafts/'+p.id+'/'+p.revision);await fs.mkdir(dir,{recursive:true});
 const source=await within(dir,'sources.private.json');
 if(typeof p.forkFromQuestion==='string'&&p.forkFromQuestion.trim()){
  let published=[];try{published=(await customBankInfo(home))?.manifest.questions||[];}catch(e){if(e.code!=='ENOENT'&&!corruptBank(e))throw e;}
  if(published.some(q=>q.key===p.id+'@'+p.revision))throw Error('Frozen version already exists; choose a new revision');
  const resolved=await resolveBankQuestion({...p,question:p.forkFromQuestion.trim()});
  const {dir:srcDir,spec:srcSpec}=await verifyQuestion(resolved.bank,resolved.question);
  const changeNote=typeof p.changeNote==='string'&&p.changeNote.trim()?p.changeNote.trim().slice(0,2000):undefined;
  const forkRecords=[{sessionId:'fork:'+p.forkFromQuestion.trim(),text:'Forked from existing question '+p.forkFromQuestion.trim()+' ('+srcSpec.title+')'+(changeNote?'\nOptimization goal: '+changeNote:'')}];
  try{await write(source,forkRecords);}catch(e){
   if(e.code!=='EEXIST')throw e;
   const old=await read(source);
   if(JSON.stringify(old)!==JSON.stringify(forkRecords))throw Error('Draft source conflict; existing records preserved');
  }
  const hasSrcRef=await existsDir(path.join(srcDir,'reference'));
  const hasSrcInc=await existsDir(path.join(srcDir,'controls/incomplete'));
  const copiedEntries=['candidate','author',...(hasSrcRef?['reference']:[]),...(hasSrcInc?['controls/incomplete']:[])];
  const initializedFromCandidate=[...(hasSrcRef?[]:['reference']),...(hasSrcInc?[]:['controls/incomplete'])];
  for(const sub of ['candidate','author']){
   const destSub=await within(dir,sub);
   if(!(await existsDir(destSub)))await fs.cp(await within(srcDir,sub),destSub,{recursive:true,errorOnExist:true,force:false});
  }
  const refDest=await within(dir,'reference');
  if(!(await existsDir(refDest))){
   await fs.cp(await within(srcDir,hasSrcRef?'reference':'candidate'),refDest,{recursive:true,errorOnExist:true,force:false});
  }
  const incDest=await within(dir,'controls/incomplete');
  if(!(await existsDir(incDest))){
   await fs.mkdir(path.dirname(incDest),{recursive:true});
   await fs.cp(await within(srcDir,hasSrcInc?'controls/incomplete':'candidate'),incDest,{recursive:true,errorOnExist:true,force:false});
  }
  const nextSpec={...srcSpec,id:p.id,revision:p.revision,...(changeNote?{changeNote}:{})};
  validateSpec(nextSpec);
  const specPath=await within(dir,'question.json');
  try{await write(specPath,nextSpec);}catch(e){if(e.code!=='EEXIST')throw e;}
  const basePrompt=await fs.readFile(path.join(__dirname,'../manual/workflows/author-prompt.md'),'utf8');
  const forkNote='\n\n---\n\n## Fork Optimization Context\n- Forked from: `'+p.forkFromQuestion.trim()+'`\n- Target identity: `'+p.id+'@'+p.revision+'`\n'+(changeNote?'- Goal: '+changeNote+'\n':'')+(initializedFromCandidate.length?'- Note: Source runtime distribution did not include '+initializedFromCandidate.join(', ')+', so those directories were scaffolded from `candidate/`. Update them before running `calibrate_question`.\n':'');
  const task=basePrompt+forkNote,promptPath=await within(dir,'AUTHOR_TASK.md');
  try{await fs.writeFile(promptPath,task,{flag:'wx'});}catch(e){
   if(e.code!=='EEXIST')throw e;
   if(await fs.readFile(promptPath,'utf8')!==task)throw Error('Draft prompt conflict; existing files preserved');
  }
  let editablePaths=null;
  try{const ed=await readBoundedText(await within(dir,'author/editable.json'),16384);if(ed)editablePaths=JSON.parse(ed.text);}catch{}
  return {directory:dir,prompt:task,status:'draft',forkedFrom:p.forkFromQuestion.trim(),spec:nextSpec,copiedEntries,initializedFromCandidate,editablePaths};
 }
 let records;
 try{records=p.records===undefined&&p.resume?await read(source):p.records;}catch(e){if(e.code==='ENOENT'||e instanceof SyntaxError)return {status:'input_required'};throw e;}
 if(!Array.isArray(records)||!records.length||records.some(r=>!r||typeof r.text!=='string'||!r.text.trim()||!r.sessionId||r.text.length>60000))return {status:'input_required'};
 const normalized=records.map(r=>{if(typeof r.text!=='string'||!r.text.trim()||!r.sessionId)throw Error('Source records need sessionId and text');if(r.text.length>60000)throw Error('单段记录超过60000字符，请缩小选择范围');return {sessionId:String(r.sessionId),text:r.text};});
 try{await write(source,normalized);}catch(e){
  if(e.code!=='EEXIST')throw e;
  let old;try{old=await read(source);}catch(error){if(error instanceof SyntaxError)return {status:'input_required'};throw error;}
  if(JSON.stringify(old)!==JSON.stringify(normalized))throw Error('Draft source conflict; existing records preserved');
 }
 const task=await fs.readFile(path.join(__dirname,'../manual/workflows/author-prompt.md'),'utf8'),prompt=await within(dir,'AUTHOR_TASK.md');
 try{await fs.writeFile(prompt,task,{flag:'wx'});}catch(e){
  if(e.code!=='EEXIST')throw e;
  if(await fs.readFile(prompt,'utf8')!==task)throw Error('Draft prompt conflict; existing files preserved');
 }
 return {directory:dir,prompt:task,status:'draft'};
}
async function inspectQuestion(p){
 const home=await base(p.root),includeAuthor=p.includeAuthor===true;
 if(p.draftId||p.revision){
  id(p.draftId);id(p.revision);
  const dir=await authorHandoff.directory({root:p.root,id:p.draftId,revision:p.revision});
  if(!(await existsDir(dir)))throw Error('Draft not found');
  const fileMap=await files(dir),allFiles=Object.keys(fileMap);
  let spec=null;try{spec=await read(path.join(dir,'question.json'),fileMap['question.json']||'');}catch(e){if(e.code!=='ENOENT')throw e;}
  const taskMd=await readBoundedText(path.join(dir,'candidate/TASK.md'),65536);
  let editablePaths=null;try{const ed=await readBoundedText(path.join(dir,'author/editable.json'),16384);if(ed)editablePaths=JSON.parse(ed.text);}catch{}
  const authorGradePy=includeAuthor?await readBoundedText(path.join(dir,'author/grade.py'),65536):null;
  const calibrations=[];
  try{
   for(const entry of await fs.readdir(path.join(home,'calibrations'),{withFileTypes:true})){
    if(!entry.isDirectory()||!/^(snapshot|retry)-[a-f0-9]{64}$/.test(entry.name))continue;
    try{
     const cal=await read(await within(home,'calibrations/'+id(entry.name)+'/calibration.json'));
     if(cal.id!==p.draftId||cal.revision!==p.revision)continue;
     calibrations.push({checkId:cal.checkId,ok:cal.ok,retryFrom:cal.retryFrom||null,results:(cal.results||[]).map(r=>({name:r.name,status:r.status,score:r.score??null,scoreExact:r.scoreExact??null,...(r.metrics?{metrics:r.metrics}:{})}))});
    }catch(e){if(e.code!=='ENOENT')throw e;}
   }
  }catch(e){if(e.code!=='ENOENT')throw e;}
  let frozen=false;try{frozen=((await customBankInfo(home))?.manifest.questions||[]).some(q=>q.key===p.draftId+'@'+p.revision);}catch{}
  return {kind:'draft',id:p.draftId,revision:p.revision,directory:dir,frozen,spec,taskMd,editablePaths,files:allFiles,hasReference:await existsDir(path.join(dir,'reference')),hasIncompleteControl:await existsDir(path.join(dir,'controls/incomplete')),...(includeAuthor?{authorGradePy}:{}),calibrations};
 }
 const resolved=await resolveBankQuestion(p);
 const {q,dir,spec}=await verifyQuestion(resolved.bank,resolved.question);
 const allFiles=Object.keys(q.files).sort();
 const candidateFiles=allFiles.filter(f=>f==='question.json'||f.startsWith('candidate/'));
 const taskMd=await readBoundedText(path.join(dir,'candidate/TASK.md'),65536);
 const result={kind:'question',key:p.question,questionId:spec.id,revision:spec.revision,title:spec.title,scoringVersion:spec.scoringVersion,environment:spec.environment||null,changeNote:spec.changeNote||null,releaseHash:q.sourceManifestSha256,distributionHash:sha(JSON.stringify(q.files)),spec,taskMd,candidateFiles};
 if(includeAuthor){
  result.authorFiles=allFiles.filter(f=>f.startsWith('author/'));
  result.referenceFiles=allFiles.filter(f=>f.startsWith('reference/'));
  result.controlFiles=allFiles.filter(f=>f.startsWith('controls/'));
  result.hasReference=result.referenceFiles.length>0;
  result.hasIncompleteControl=result.controlFiles.some(f=>f.startsWith('controls/incomplete/'));
  let editablePaths=null;try{const ed=await readBoundedText(path.join(dir,'author/editable.json'),16384);if(ed)editablePaths=JSON.parse(ed.text);}catch{}
  result.editablePaths=editablePaths;
  result.authorGradePy=await readBoundedText(path.join(dir,'author/grade.py'),65536);
 }
 return result;
}
const authorHandoff=require('./author-handoff.cjs')({base,within,files,read,write,id,validateSpec});
const calibration=require('./calibration.cjs')({base,within,files,read,write,id,validateSpec,score,runCommand,draftDirectory:authorHandoff.directory});
async function freezeUnlocked(p){
 const home=await base(p.root),cal=await read(await within(home,'calibrations/'+id(p.checkId)+'/calibration.json'));if(!cal.ok)throw Error('Calibration did not pass');const dir=await authorHandoff.directory({...p,id:cal.id,revision:cal.revision});if(JSON.stringify(cal.hashes)!==JSON.stringify(await files(dir)))throw Error('Draft changed; recalibrate');
 const bank=path.join(home,'custom-bank');if(await fs.mkdir(bank,{recursive:true})){try{await write(path.join(bank,'distribution.json'),{format:'eval-lab-bank-v1',questions:[]});}catch(e){if(e.code!=='EEXIST')throw e;}}
 const key=cal.id+'@'+cal.revision;
 const expected=Object.fromEntries(Object.entries(cal.hashes).filter(([name])=>name==='question.json'||/^(candidate|reference|author)\//.test(name)));
 let existing;try{existing=(await read(path.join(bank,'distribution.json'))).questions.find(q=>q.key===key);}catch(e){if(e.code!=='ENOENT')throw e;}
 if(existing){
  if(Object.keys(existing.files).length!==Object.keys(expected).length||Object.entries(expected).some(([name,hash])=>existing.files[name]!==hash))throw Error('Frozen version conflict');
  await verifyQuestion(bank,key);return {key:'custom:'+key,status:'frozen'};
 }
 await preflight();
 const staging=await fs.mkdtemp(path.join(bank,'staging-'));let published=false,confirmed=false;
 try{
  for(const f of ['candidate','reference','author'])await fs.cp(path.join(dir,f),path.join(staging,f),{recursive:true,errorOnExist:true,force:false});await fs.copyFile(path.join(dir,'question.json'),path.join(staging,'question.json'));
  const hashes=await files(staging),spec=await read(path.join(staging,'question.json'),hashes['question.json']||''),hash=sha(JSON.stringify(hashes));
  if(Object.keys(hashes).length!==Object.keys(expected).length||Object.entries(expected).some(([name,hash])=>hashes[name]!==hash))throw Error('Draft changed; recalibrate');
  const rel='questions/'+cal.id+'/'+cal.revision+'-'+hash.slice(0,16),dest=await within(bank,rel);await fs.mkdir(path.dirname(dest),{recursive:true});
  try{await fs.rename(staging,dest);published=true;}catch(e){if(!['EEXIST','ENOTEMPTY'].includes(e.code))throw e;if(JSON.stringify(await files(dest))!==JSON.stringify(hashes))throw Error('Unregistered release conflicts');}
  const entry={key,title:spec.title,revision:spec.revision,environment:spec.environment,path:rel,sourceManifestSha256:hash,files:hashes};
  const request=path.join(bank,'freeze-'+crypto.randomUUID()+'.json');
  try{await write(request,entry);const execution=await runCommand('python3',['-I',path.join(__dirname,'freeze-publish.py'),bank,request,String(readMetadata.limit)],{timeout:30000});if(execution.errorCode)throw require('./python-runtime.cjs').startupError(execution.errorCode);if(execution.code===65)throw Error('题库清单超过16 MiB，请减少题库元数据后重试；已有题目与材料保留。');if(execution.code!==0||execution.timedOut)throw Error('题库发布尚未确认，请重试核对；已有题目与材料保留。');}finally{await fs.unlink(request).catch(()=>{});}
  confirmed=true;return {key:'custom:'+key,status:'frozen'};
 }catch(error){if(error.pythonStartup||error.code==='PYTHON_UNAVAILABLE')throw error;if(error.code)throw inputError(error,false,'冻结材料');throw error;}
 finally{if(!published)try{await fs.rm(staging,{recursive:true,force:true});}catch(error){if(!confirmed)throw inputError(error,true,'冻结材料');}}
}
async function freeze(p){return freezeUnlocked(p);}
async function customBankInfo(home){
 const dir=path.join(home,'custom-bank');
 try{return await bankInfo(dir);}catch(e){
  if(e.code!=='ENOENT')throw e;
  try{await fs.lstat(dir);}catch(missing){if(missing.code==='ENOENT')return null;throw missing;}
  throw Object.assign(Error('Not an Eval Lab bank'),{code:'PACKAGE_INVALID'});
 }
}
const corruptBank=e=>e instanceof SyntaxError||e.code==='PACKAGE_INVALID'||e.message==='Not an Eval Lab bank';
async function catalog(p){
 const questions=[],errors=[],home=await base(p.root);
 const append=(info,prefix='',onlineSource=false)=>{for(const q of info.manifest.questions)questions.push({...q,key:prefix+q.key,sourceKey:sha(info.root),...(onlineSource&&typeof info.manifest.online?.url==='string'?{sourceIndexUrl:info.manifest.online.url}:{}),...(onlineSource&&typeof info.manifest.suite==='string'&&info.manifest.suite?{sourceSuite:info.manifest.suite}:{}),...(onlineSource&&typeof info.manifest.online?.indexId==='string'&&/^[a-f0-9]{64}$/.test(info.manifest.online.indexId)?{sourceIndexId:info.manifest.online.indexId}:{})});};
 if(p.bank)append(await bankInfo(p.bank));
 for(const b of await online.banks(p)){try{const m=await bankInfo(b.path);if(!Array.isArray(m.manifest.questions))throw Error('Invalid online manifest');append(m,'online:'+b.id+':',true);}catch(e){if(!['ENOENT','PACKAGE_INVALID'].includes(e.code)&&!(e instanceof SyntaxError)&&!['Not an Eval Lab bank','Invalid online manifest'].includes(e.message))throw e;errors.push({id:'online:'+b.id,message:'已安装题库损坏，请重新运行默认题库以下载修复；已有成绩保留。'});}}
 try{const custom=await customBankInfo(home);if(custom)append(custom,'custom:');}catch(e){if(corruptBank(e))errors.push({id:'custom',message:'私人题库清单损坏，请恢复题库清单或联系维护者；已有题目和成绩保留。'});else if(e.code!=='ENOENT')throw e;}
 for(const b of p.importedBanks||[]){try{append(await bankInfo(b.path),'imported:'+b.id+':');}catch{errors.push({id:b.id,message:'导入题库不可用，请重新连接存储设备或在高级设置中重新导入。'});}}
 const onlineSuites=await online.cachedSuites(p);
 return {errors,onlineSuites,questions:questions.map(({key,title,revision,environment,sourceManifestSha256,files,sourceKey,sourceIndexUrl,sourceSuite,sourceIndexId})=>{const candSha=candidateHash(files);return {key,title,revision,environment,sourceKey,...(sourceIndexUrl?{sourceIndexUrl}:{}),...(sourceSuite?{sourceSuite}:{}),...(sourceIndexId?{sourceIndexId}:{}),questionId:key.split(':').pop().split('@')[0],releaseHash:sourceManifestSha256,distributionHash:files?sha(JSON.stringify(files)):undefined,...(candSha?{candidateSha256:candSha}:{})};})};
}

function summarizeCalibrationStep(r){
 const failedItems=r?.raw?.items&&typeof r.raw.items==='object'&&!Array.isArray(r.raw.items)?Object.entries(r.raw.items).filter(([,v])=>v!==true).map(([k])=>k):[];
 const reason=r?.status!=='graded'&&typeof r?.raw?.reason==='string'&&r.raw.reason.trim()?r.raw.reason.trim().slice(0,500):null;
 return {name:r.name,status:r.status,score:r.score??null,scoreExact:r.scoreExact??null,...(r.metrics?{metrics:r.metrics}:{}),...(failedItems.length?{failedItems}:{}),...(reason?{reason}:{})};
}
async function drafts(p){
 const home=await base(p.root);
 let dirs;try{dirs=await fs.readdir(path.join(home,'calibrations'),{withFileTypes:true});}catch(e){if(e.code==='ENOENT')return [];throw e;}
 let published=[];try{published=(await customBankInfo(home))?.manifest.questions||[];}catch(e){if(corruptBank(e))return [];if(e.code!=='ENOENT')throw e;}
 const raw=[];
 for(const entry of dirs){
  if(!entry.isDirectory()||!/^(snapshot|retry)-[a-f0-9]{64}$/.test(entry.name))continue;
  const x=entry.name;
  try{
   const calPath=await within(home,'calibrations/'+id(x)+'/calibration.json');
   const c=await read(calPath);
   if(published.some(q=>q.key===c.id+'@'+c.revision))continue;
   let mtimeMs=0;try{mtimeMs=(await fs.stat(calPath)).mtimeMs||0;}catch{}
   raw.push({c,mtimeMs});
  }catch(e){if(e.code!=='ENOENT')throw e;}
 }
 const superseded=new Set(raw.map(({c})=>c.retryFrom).filter(Boolean));
 const out=[];
 for(const {c,mtimeMs}of raw){
  if(superseded.has(c.checkId))continue;
  let title=null;
  try{
   const dir=await authorHandoff.directory({root:p.root,id:c.id,revision:c.revision});
   const spec=await read(await within(dir,'question.json'));
   if(typeof spec?.title==='string'&&spec.title.trim())title=spec.title.trim();
  }catch{}
  out.push({
   checkId:c.checkId,id:c.id,revision:c.revision,passed:c.ok,
   ...(title?{title}:{}),
   ...(c.retryFrom?{retryFrom:c.retryFrom}:{}),
   ...(mtimeMs?{updatedAt:new Date(mtimeMs).toISOString()}:{}),
   ...(Array.isArray(c.results)?{results:c.results.map(summarizeCalibrationStep)}:{}),
  });
 }
 out.sort((a,b)=>(Date.parse(b.updatedAt||'')||0)-(Date.parse(a.updatedAt||'')||0)||String(a.checkId).localeCompare(String(b.checkId)));
 return out;
}
async function collectAuthorForce(p){
 if(p.force===true){
  const home=await base(p.root);id(p.id);id(p.revision);
  let published=[];try{published=(await customBankInfo(home))?.manifest.questions||[];}catch(e){if(e.code!=='ENOENT'&&!corruptBank(e))throw e;}
  if(published.some(q=>q.key===p.id+'@'+p.revision))throw Error('Frozen version cannot be overwritten');
  await calibration.idle(p);
 }
 return authorHandoff.collect(p);
}
const SKIP_SOURCE_DIRS=new Set(['.git','node_modules','.next','dist','build','out','target','__pycache__','.venv','venv','.cache','coverage','.turbo','.idea','.vscode','.cindy-worktrees','.hg','.svn']);
const SKIP_SOURCE_FILE_RE=/^(?:\.env(?:\..+)?|id_rsa.*|id_ed25519.*|\.npmrc|\.pypirc|\.netrc|credentials\.json|secrets?\..*)$|\.(?:pem|key|p12|pfx|jks|sqlite|sqlite3|db|lock|png|jpg|jpeg|gif|webp|ico|pdf|zip|tar|gz|woff2?|ttf|eot|mp4|mp3|wav)$/i;
const SENSITIVE_NAME_RE=/secret|token|password|passwd|private[_-]?key|credential/i;
function scrubSecrets(text){
 return String(text||'').replace(/(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{20,}|Bearer\s+[A-Za-z0-9._-]{16,}|(?:api[_-]?key|token|secret|password)\s*[:=]\s*['"]?[A-Za-z0-9._/+=-]{10,}['"]?)/gi,'[REDACTED]');
}
async function inspectSourceDir(p){
 if(typeof p?.dir!=='string'||!path.isAbsolute(p.dir))throw Error('请选择有效的本地项目目录');
 const st=await fs.lstat(p.dir);
 if(st.isSymbolicLink()||!st.isDirectory())throw Error('请选择真实的本地目录（不支持符号链接）');
 const realDir=await fs.realpath(p.dir);
 const collected=[];let truncated=false;
 async function walk(rel,depth){
  if(depth>4||collected.length>=80){if(collected.length>=80)truncated=true;return;}
  let entries;
  try{entries=(await fs.readdir(rel?path.join(realDir,rel):realDir,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name));}catch{return;}
  for(const e of entries){
   if(collected.length>=80){truncated=true;return;}
   if(e.isSymbolicLink())continue;
   const childRel=rel?rel+'/'+e.name:e.name;
   if(e.isDirectory()){
    if(SKIP_SOURCE_DIRS.has(e.name)||e.name.startsWith('.'))continue;
    await walk(childRel,depth+1);
   }else if(e.isFile()){
    if(SKIP_SOURCE_FILE_RE.test(e.name)||SENSITIVE_NAME_RE.test(e.name))continue;
    collected.push(childRel);
   }
  }
 }
 await walk('',0);
 const sections=['项目目录名：'+path.basename(realDir),'相对文件清单（已自动排除依赖目录与敏感文件，共 '+collected.length+(truncated?'+':'')+' 项）：',collected.length?collected.map(f=>'- '+f).join('\n'):'（未发现常见源码文件）'];
 const pkg=await readBoundedText(path.join(realDir,'package.json'),16384).catch(()=>null);
 if(pkg?.text){
  try{
   const parsed=JSON.parse(pkg.text);
   const scripts=parsed?.scripts&&typeof parsed.scripts==='object'?Object.keys(parsed.scripts).slice(0,20):[];
   const deps=[...Object.keys(parsed?.dependencies||{}),...Object.keys(parsed?.devDependencies||{})].slice(0,30);
   sections.push('package.json 概览：name='+String(parsed?.name||'')+(scripts.length?' | scripts='+scripts.join(', '):'')+(deps.length?' | deps='+deps.join(', '):''));
  }catch{}
 }
 for(const manifestFile of ['pyproject.toml','Cargo.toml','go.mod']){
  const mf=await readBoundedText(path.join(realDir,manifestFile),1200).catch(()=>null);
  if(mf?.text){
   const head=scrubSecrets(mf.text).split('\n').slice(0,25).join('\n').trim();
   if(head)sections.push(manifestFile+' 片段：\n'+head);
   break;
  }
 }
 const readme=await readBoundedText(path.join(realDir,'README.md'),1600).catch(()=>null);
 if(readme?.text){
  const head=scrubSecrets(readme.text).trim().slice(0,1500);
  if(head)sections.push('README.md 摘录：\n'+head);
 }
 let gitCommits=[];
 if(await existsDir(path.join(realDir,'.git'))){
  const gl=await runCommand('git',['log','-n','5','--format=%h %s'],{cwd:realDir,timeout:5000});
  if(gl.code===0&&gl.stdout.trim()){
   gitCommits=gl.stdout.trim().split('\n').map(l=>scrubSecrets(l.trim())).filter(Boolean).slice(0,5);
   if(gitCommits.length)sections.push('最近提交主题：\n'+gitCommits.map(l=>'- '+l).join('\n'));
  }
 }
 const summaryText=sections.join('\n\n').slice(0,10000);
 return {name:path.basename(realDir),fileCount:collected.length,truncated,files:collected,gitCommits,summaryText};
}
async function discardDraft(p){
 const home=await base(p.root);id(p.id);id(p.revision);
 let published=[];try{published=(await customBankInfo(home))?.manifest.questions||[];}catch(e){if(e.code!=='ENOENT'&&!corruptBank(e))throw e;}
 if(published.some(q=>q.key===p.id+'@'+p.revision))throw Error('该题目已冻结发布，不能作为草稿放弃；如需删除请在题库管理中删除。');
 await calibration.idle(p);
 let removedCalibrations=0;
 const calRoot=path.join(home,'calibrations');
 try{
  for(const item of await fs.readdir(calRoot,{withFileTypes:true})){
   if(!item.isDirectory()||!/^(snapshot|retry)-[a-f0-9]{64}$/.test(item.name))continue;
   const folder=await within(home,'calibrations/'+id(item.name));
   let plan;try{plan=await read(path.join(folder,'plan.json'));}catch{continue;}
   if(plan?.id===p.id&&plan?.revision===p.revision){
    await fs.rm(folder,{recursive:true,force:true});
    removedCalibrations++;
   }
  }
 }catch(e){if(e.code!=='ENOENT')throw e;}
 const draftDir=await within(home,'drafts/'+p.id+'/'+p.revision);
 await fs.rm(draftDir,{recursive:true,force:true});
 const parentDir=await within(home,'drafts/'+p.id);
 try{const rem=await fs.readdir(parentDir);if(!rem.length)await fs.rmdir(parentDir);}catch{}
 return {ok:true,id:p.id,revision:p.revision,removedCalibrations};
}
async function deleteCustomQuestion(p){
 const home=await base(p.root);
 const rawKey=typeof p?.key==='string'?p.key.trim().replace(/^custom:/,''):'';
 const parts=rawKey.split('@');
 if(parts.length!==2||!parts[0]||!parts[1])throw Error('请提供有效的私人题目 key');
 id(parts[0]);id(parts[1]);
 const bank=path.join(home,'custom-bank');
 if(!(await existsDir(bank)))return {ok:true,key:'custom:'+rawKey,removed:false};
 await preflight();
 const execution=await runCommand('python3',['-I',path.join(__dirname,'freeze-publish.py'),'--remove',bank,rawKey,String(readMetadata.limit)],{timeout:30000});
 if(execution.errorCode)throw require('./python-runtime.cjs').startupError(execution.errorCode);
 if(execution.code===65)throw Error('题库清单超过16 MiB，请减少题库元数据后重试；已有题目与材料保留。');
 if(execution.code!==0||execution.timedOut)throw Error('删除私人题目未确认，请重试核对；已有成绩保留。');
 let out;try{out=JSON.parse(execution.stdout.trim());}catch{throw Error('删除私人题目结果异常，请重试。');}
 if(out?.removed&&typeof out.path==='string'&&out.path.startsWith('questions/')&&out.path.split('/').length>=3){
  const target=await within(bank,out.path);
  await fs.rm(target,{recursive:true,force:true});
  const parent=path.dirname(target);
  try{if(parent.startsWith(path.join(await fs.realpath(bank),'questions')+path.sep)&&(await fs.readdir(parent)).length===0)await fs.rmdir(parent);}catch{}
 }
 return {ok:true,key:'custom:'+rawKey,removed:!!out?.removed};
}
async function exportCustomBank(p){
 const home=await base(p.root);
 const keys=[...new Set((Array.isArray(p?.keys)?p.keys:[]).filter(k=>typeof k==='string'&&k.trim()).map(k=>k.trim()))];
 if(!keys.length)throw Error('请至少选择一道私人题目导出');
 if(keys.length>100)throw Error('单次最多导出 100 道题目');
 const bank=path.join(home,'custom-bank');
 if(!(await existsDir(bank)))throw Error('私人题库不存在');
 await preflight();
 const rawName=typeof p?.name==='string'&&p.name.trim()?p.name.trim():'custom-eval-bank';
 const safeFolder=(rawName.replace(/\.zip$/i,'').replace(/[^a-zA-Z0-9\u4e00-\u9fff_-]+/g,'-').replace(/^-+|-+$/g,'')||'custom-eval-bank').slice(0,60);
 const manifestQuestions=[],entries=[];
 for(const fullKey of keys){
  if(!fullKey.startsWith('custom:'))throw Error('仅支持导出私人自建题目');
  const rawKey=fullKey.slice(7);
  const {q,dir,spec}=await verifyQuestion(bank,rawKey);
  const cleanFiles=Object.fromEntries(Object.entries(q.files||{}).filter(([rel])=>rel!=='sources.private.json'&&!rel.endsWith('/sources.private.json')));
  const exportPath='questions/'+id(spec.id)+'/'+id(spec.revision);
  manifestQuestions.push({key:q.key,title:q.title||spec.title,revision:spec.revision,environment:q.environment??spec.environment,path:exportPath,sourceManifestSha256:q.sourceManifestSha256,files:cleanFiles});
  entries.push({dir,exportPath,files:Object.keys(cleanFiles)});
 }
 const manifest={format:'eval-lab-bank-v1',suite:rawName.slice(0,80),questions:manifestQuestions};
 const tmpDir=await fs.mkdtemp(path.join(os.tmpdir(),'eval-export-bank-'));
 try{
  const outZip=path.join(tmpDir,safeFolder+'.zip'),planPath=path.join(tmpDir,'plan.json');
  await write(planPath,{outZip,folder:safeFolder,manifest,entries});
  const execution=await runCommand('python3',['-I',path.join(__dirname,'export-bank.py'),planPath,String(64*1024*1024)],{timeout:60000});
  if(execution.errorCode)throw require('./python-runtime.cjs').startupError(execution.errorCode);
  if(execution.code===66)throw Error('导出题包体积超过 64 MiB 上限，请减少单次导出题目数量。');
  if(execution.code!==0||execution.timedOut)throw Error('导出离线题包失败，请检查题目完整性后重试。');
  const buf=await fs.readFile(outZip);
  if(buf.length>24*1024*1024)throw Error('导出压缩包超过 24 MiB，请分批导出。');
  return {zipBase64:buf.toString('base64'),bytes:buf.length,fileName:safeFolder+'.zip',questionCount:entries.length};
 }finally{
  await fs.rm(tmpDir,{recursive:true,force:true}).catch(()=>{});
 }
}

async function coordinatorWorkspace(p){
 if(typeof p.workspace!=='string'||!path.isAbsolute(p.workspace)||(await fs.lstat(p.workspace)).isSymbolicLink())throw Error('评测主任务目录不可用，请检查任务目录后重试；已有作答保留。');
 return fs.realpath(p.workspace);
}
async function coordinatorState(p){const dest=await within(await coordinatorWorkspace(p),'eval-coordination/'+id(p.id)+'-state.json');const tmp=dest+'.'+crypto.randomUUID()+'.tmp';await write(tmp,{assignments:p.assignments,active:p.active,settled:p.settled,capacity:p.capacity});await fs.rename(tmp,dest);return {path:dest};}
async function coordinatorPlan(p){
 const workspace=await coordinatorWorkspace(p),dest=await within(workspace,'eval-coordination/'+id(p.id)+'.json');
 const concurrency=p.concurrency??null;if(concurrency!==null&&(!Number.isInteger(concurrency)||concurrency<1))throw Error('同时作答数必须为正整数');
 const data={concurrency,items:p.items};
 try{await write(dest,data);}catch(e){if(e.code!=='EEXIST')throw e;if(JSON.stringify(await read(dest))!==JSON.stringify(data))throw Error('Coordinator plan changed');}
 return {workspace,path:dest,prompt:'你是此批评测的主任务。读取 '+JSON.stringify(dest)+'，通过 Orca 协同完成计划。每次派发前读取同目录 '+id(p.id)+'-state.json，只创建 assignments 中的 Worker；active 和 settled 不得再派发。插件更新此清单并负责评分后释放槽位。按宿主登记的计划为每份作答创建独立 Worker。每份使用计划指定的模型（model）、引擎（agent 取 config.harness）、来源（provider_id 取 config.provider）、模型位置（agent_device_id 取 config.agentDeviceId，未写时显式传 "local"；不传 execution_device_id，始终在本地 workingDir 运行）、强度（effort，acp 引擎若为 "default" 则省略或传 ""）、workingDir 和唯一 label；fast 取该项 config.fast（true 或 "ultrafast"），未写时为 false（acp 引擎不传或传 false）；不传 model_group；Worker 权限由宿主按团队设置决定，不要另行指定；initial_task 只包含该项 prompt，不泄漏其他作答或评分材料。各 Worker 仅在各自指定的独立 workingDir 内自主阅读代码、修改文件并运行本地测试与验证命令完成作答，不得修改 workingDir 之外的文件。并行执行：'+(concurrency===null?'默认填满宿主实际可用 Worker 槽位':('同时最多 '+concurrency+' 份作答，并受宿主实际槽位上限约束'))+'。用 create_workers 批量派发可容纳的作答，依据返回的实际派发结果与 remainingSlots/hard_limit 安排剩余作答，不把 ui_capacity 当作并发上限。容量不足时等待已有 Worker 回报，不忙重试、不提高宿主限制。每完成一份即补充空闲名额；已完成且插件已记录终态的闲置 Worker 可按宿主规则释放槽位，不删除作答文件或成绩。创建前核对现有 label 和队列，恢复时不得重复派发；配置不可用不得替换模型。若单个模型或来源因配额耗尽、账号受限或创建失败而受阻，保留证据后立即继续派发清单中的其他健康模型，不要让单个受阻配置阻塞整批。若宿主在同账号自有设备间对完全相同的模型/框架/强度/速度/权限自动容灾切换位置，保留该 Worker 继续完成作答。你只协调，不修改候选答案、不自行评分；插件按宿主 Worker 终态独立评分。单题失败保留证据后继续其他题。报告每份 label、Worker 身份、实际配置、完成或受阻原因。派发后结束当前轮次，等待 Worker 回报，不轮询空等。'};
}
async function cleanupWorkspace(p){
 const home=await base(p.root);
 const safeId=id(p.runId);
 const dir=await within(home,'runs/'+safeId);
 let rec=null,hasResult=false;
 try{rec=await read(path.join(dir,'result.json'));hasResult=true;}catch(e){if(e.code!=='ENOENT')throw e;}
 if(!rec){
  try{rec=await read(path.join(dir,'run.json'));}catch(e){if(e.code==='ENOENT')return {cleaned:false,freedBytes:0};throw e;}
 }
 if(hasResult&&['graded','environment_invalid'].includes(rec.status)){
  try{await verifySourceSubmission(home,safeId,{verifyHashes:false});}catch{return {cleaned:false,freedBytes:0};}
 }else if(!((rec.status==='failed'&&rec.terminalReceipt?.status==='error')||(p.allowCancelled===true&&['prepared','cancelled'].includes(rec.status)))){
  // A failed record whose Worker finished normally may still be re-graded from the saved answer; keep its workspace.
  return {cleaned:false,freedBytes:0};
 }
 const managed=await isManagedWorkspace(home,safeId,rec.workspace);
 if(!managed)return {cleaned:false,freedBytes:0};
 const freedBytes=await dirBytes(managed);
 await fs.rm(managed,{recursive:true,force:true});
 return {cleaned:true,freedBytes};
}
async function readRunMetaMap(home){
 const runsDir=path.join(home,'runs');
 const map=new Map();
 let entries;
 try{entries=await fs.readdir(runsDir,{withFileTypes:true});}catch(e){if(e.code==='ENOENT')return map;throw e;}
 for(const entry of entries){
  if(!entry.isDirectory()||!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(entry.name))continue;
  let safeId;try{safeId=id(entry.name);}catch{continue;}
  const dir=await within(home,'runs/'+safeId);
  let rec=null,hasResult=false,execution=null;
  try{rec=await read(path.join(dir,'result.json'));hasResult=true;}catch(e){if(e.code!=='ENOENT'&&!(e instanceof SyntaxError))throw e;}
  if(!rec){
   try{rec=await read(path.join(dir,'run.json'));}catch(e){if(e.code!=='ENOENT'&&!(e instanceof SyntaxError))throw e;}
  }
  try{execution=await read(path.join(dir,'grader-execution.json'));}catch{}
  map.set(safeId,{runId:safeId,dir,rec,hasResult,execution});
 }
 return map;
}
async function findReusableSnapshotAncestor(home,runId,runMap,{verifyHashes=false}={}){
 const info=runMap.get(runId);
 if(!info?.execution?.submissionHashes)return null;
 const wantHashes=info.execution.submissionHashes;
 const wantJson=JSON.stringify(wantHashes);
 const chain=[];
 const seen=new Set([runId]);
 let cur=info.rec?.regradedFromRunId;
 while(typeof cur==='string'&&cur&&!seen.has(cur)&&chain.length<16){
  seen.add(cur);
  chain.push(cur);
  cur=runMap.get(cur)?.rec?.regradedFromRunId;
 }
 // Prefer the earliest surviving ancestor (root-most) so every ref points directly in one hop.
 for(let i=chain.length-1;i>=0;i--){
  const candId=chain[i],cand=runMap.get(candId);
  if(!cand?.execution?.submissionHashes)continue;
  if(JSON.stringify(cand.execution.submissionHashes)!==wantJson)continue;
  const resolved=await resolveSubmissionSnapshot(home,candId,cand.execution.attempt||null);
  if(!resolved||resolved.snapshotOwnerRunId===runId)continue;
  if(verifyHashes){
   try{
    const actual=await files(resolved.snapshot);
    if(Object.keys(actual).length!==Object.keys(wantHashes).length||Object.entries(wantHashes).some(([k,h])=>actual[k]!==h))continue;
   }catch{continue;}
  }
  return resolved;
 }
 return null;
}
async function storageSummary(p){
 const home=await base(p.root);
 const onlineBanksDir=path.join(home,'online/banks');
 const onlineIndicesDir=path.join(home,'online/indices');
 const onlineBackupsDir=path.join(home,'online/backups');
 let onlineBanksCount=0,onlineBackupsCount=0;
 try{onlineBanksCount=(await fs.readdir(onlineBanksDir,{withFileTypes:true})).filter(e=>e.isDirectory()&&/^[a-f0-9]{64}$/.test(e.name)).length;}catch{}
 try{onlineBackupsCount=(await fs.readdir(onlineBackupsDir,{withFileTypes:true})).filter(e=>!e.name.startsWith('.')).length;}catch{}
 const onlineBanksBytes=(await dirBytes(onlineBanksDir))+(await dirBytes(onlineIndicesDir));
 const onlineBackupsBytes=await dirBytes(onlineBackupsDir);
 const runsBytes=await dirBytes(path.join(home,'runs'));
 let otherDataBytes=0;
 try{
  for(const e of await fs.readdir(home,{withFileTypes:true})){
   if(['online','runs'].includes(e.name)||e.isSymbolicLink())continue;
   const fp=path.join(home,e.name);
   if(e.isDirectory())otherDataBytes+=await dirBytes(fp);
   else if(e.isFile()){try{otherDataBytes+=(await fs.lstat(fp)).size;}catch{}}
  }
 }catch{}
 const runMap=await readRunMetaMap(home);
 let managedWorkspacesBytes=0,managedWorkspacesCount=0,externalManagedWsBytes=0;
 let abandonedAttemptsBytes=0,abandonedAttemptsCount=0;
 let duplicateRegradeSnapshotsBytes=0,duplicateRegradeSnapshotsCount=0;
 let snapshotsBytes=0,snapshotsCount=0;
 const seenWs=new Set();
 for(const [runId,info]of runMap){
  const {dir,rec,hasResult,execution}=info;
  if(rec?.workspace){
   const managed=await isManagedWorkspace(home,runId,rec.workspace);
   if(managed&&!seenWs.has(managed)){
    seenWs.add(managed);
    const wsBytes=await dirBytes(managed);
    const insideRunDir=managed.startsWith(dir+path.sep);
    if(!insideRunDir)externalManagedWsBytes+=wsBytes;
    const isTerminal=(hasResult&&['graded','environment_invalid'].includes(rec.status)&&Boolean(await resolveSubmissionSnapshot(home,runId,execution?.attempt||null)))||(rec.status==='failed'&&rec.terminalReceipt?.status==='error')||rec.status==='cancelled';
    if(isTerminal){managedWorkspacesBytes+=wsBytes;managedWorkspacesCount++;}
   }
  }
  if(!hasResult||!['graded','environment_invalid'].includes(rec?.status))continue;
  const keepAttempt=typeof execution?.attempt==='string'&&execution.attempt?execution.attempt:null;
  try{
   for(const e of await fs.readdir(dir,{withFileTypes:true})){
    if(e.isDirectory()&&/^grading-/.test(e.name)&&e.name!==keepAttempt){
     abandonedAttemptsBytes+=await dirBytes(path.join(dir,e.name));
     abandonedAttemptsCount++;
    }
   }
  }catch{}
  const attemptDir=keepAttempt?path.join(dir,keepAttempt):dir;
  const localSub=path.join(attemptDir,'submission');
  if(await existsDir(localSub)){
   const subBytes=await dirBytes(localSub);
   const dupAncestor=rec.regradedFromRunId?await findReusableSnapshotAncestor(home,runId,runMap,{verifyHashes:false}):null;
   if(dupAncestor){
    duplicateRegradeSnapshotsBytes+=subBytes;
    duplicateRegradeSnapshotsCount++;
   }else{
    snapshotsBytes+=subBytes;
    snapshotsCount++;
   }
  }
 }
 const reclaimableSafeBytes=managedWorkspacesBytes+duplicateRegradeSnapshotsBytes+abandonedAttemptsBytes+onlineBackupsBytes;
 const totalBytes=onlineBanksBytes+onlineBackupsBytes+runsBytes+externalManagedWsBytes+otherDataBytes;
 return {
  totalBytes,
  onlineBanksBytes,
  onlineBanksCount,
  onlineBackupsBytes,
  onlineBackupsCount,
  runsBytes,
  runsCount:runMap.size,
  managedWorkspacesBytes,
  managedWorkspacesCount,
  abandonedAttemptsBytes,
  abandonedAttemptsCount,
  duplicateRegradeSnapshotsBytes,
  duplicateRegradeSnapshotsCount,
  snapshotsBytes,
  snapshotsCount,
  reclaimableSafeBytes,
  prunableSnapshotsBytes:snapshotsBytes,
  prunableSnapshotsCount:snapshotsCount,
 };
}
async function pruneStorage(p){
 const home=await base(p.root);
 const mode=p.mode==='prune_snapshots'?'prune_snapshots':'safe';
 const runMap=await readRunMetaMap(home);
 let freedBytes=0,cleanedWorkspaces=0,deduplicatedRegrades=0,cleanedAttempts=0,cleanedBackups=0,prunedSnapshots=0;
 // 1. Clean managed workspaces of terminal runs and abandoned grading-* attempts.
 for(const [runId,info]of runMap){
  const {dir,rec,hasResult,execution}=info;
  if(rec?.workspace){
   const canClean=(hasResult&&['graded','environment_invalid'].includes(rec.status)&&Boolean(await resolveSubmissionSnapshot(home,runId,execution?.attempt||null)))||(rec.status==='failed'&&rec.terminalReceipt?.status==='error')||rec.status==='cancelled';
   if(canClean){
    const managed=await isManagedWorkspace(home,runId,rec.workspace);
    if(managed){
     const sz=await dirBytes(managed);
     await fs.rm(managed,{recursive:true,force:true}).catch(()=>{});
     freedBytes+=sz;cleanedWorkspaces++;
    }
   }
  }
  if(hasResult&&['graded','environment_invalid'].includes(rec?.status)&&execution?.attempt){
   try{
    for(const e of await fs.readdir(dir,{withFileTypes:true})){
     if(e.isDirectory()&&/^grading-/.test(e.name)&&e.name!==execution.attempt){
      const pAttempt=path.join(dir,e.name);
      const sz=await dirBytes(pAttempt);
      await fs.rm(pAttempt,{recursive:true,force:true}).catch(()=>{});
      freedBytes+=sz;cleanedAttempts++;
     }
    }
   }catch{}
  }
 }
 // 2. Deduplicate legacy regrade runs whose local submission matches a verified surviving ancestor.
 for(const [runId,info]of runMap){
  const {dir,rec,hasResult,execution}=info;
  if(!hasResult||!rec?.regradedFromRunId||!execution?.submissionHashes)continue;
  const attemptDir=execution.attempt?await within(dir,id(execution.attempt)):dir;
  const localSub=await within(attemptDir,'submission');
  if(!(await existsDir(localSub)))continue;
  const ancestor=await findReusableSnapshotAncestor(home,runId,runMap,{verifyHashes:true});
  if(!ancestor||ancestor.snapshotOwnerRunId===runId)continue;
  const sz=await dirBytes(localSub);
  await writeSubmissionRef(dir,{targetRunId:ancestor.snapshotOwnerRunId,targetAttempt:ancestor.snapshotOwnerAttempt});
  if(await existsDir(ancestor.snapshot)){
   await fs.rm(localSub,{recursive:true,force:true}).catch(()=>{});
   freedBytes+=sz;deduplicatedRegrades++;
  }
 }
 // 3. Remove online/backups/* leftovers from previous tampered-bank repairs.
 const backupsDir=path.join(home,'online/backups');
 try{
  for(const e of await fs.readdir(backupsDir,{withFileTypes:true})){
   const bp=path.join(backupsDir,e.name);
   const sz=e.isDirectory()?await dirBytes(bp):(await fs.lstat(bp)).size;
   await fs.rm(bp,{recursive:true,force:true}).catch(()=>{});
   freedBytes+=sz;cleanedBackups++;
  }
 }catch(e){if(e.code!=='ENOENT')throw e;}
 // 4. CoW-deduplicate identical large files across already-installed online/banks (macOS APFS / Linux reflink).
 let dedupedBankFiles=0,dedupedBankBytes=0;
 try{
  const dedupRes=await dedupOnlineBanks(path.join(home,'online/banks'));
  dedupedBankFiles=dedupRes?.deduped||0;
  dedupedBankBytes=dedupRes?.savedBytes||0;
 }catch{}
 // 5. Optional: prune all completed runs' submission snapshots while keeping result.json / scores / metrics / costs intact.
 if(mode==='prune_snapshots'){
  for(const [,info]of runMap){
   const {dir,rec,hasResult,execution}=info;
   if(!hasResult||!['graded','environment_invalid'].includes(rec?.status))continue;
   const targets=[];
   if(execution?.attempt){
    try{targets.push(await within(dir,id(execution.attempt)+'/submission'));}catch{}
   }
   targets.push(path.join(dir,'submission'));
   let removedAny=false;
   for(const sub of [...new Set(targets)]){
    if(await existsDir(sub)){
     const sz=await dirBytes(sub);
     await fs.rm(sub,{recursive:true,force:true}).catch(()=>{});
     freedBytes+=sz;removedAny=true;
    }
   }
   await fs.unlink(path.join(dir,'submission-ref.json')).catch(e=>{if(e.code!=='ENOENT')throw e;});
   if(removedAny)prunedSnapshots++;
  }
 }
 const summary=await storageSummary(p);
 return {ok:true,mode,freedBytes,cleanedWorkspaces,deduplicatedRegrades,cleanedAttempts,cleanedBackups,dedupedBankFiles,dedupedBankBytes,prunedSnapshots,summary};
}
async function dispatch(method,p){if(method==='validate_storage')return validateStorage(await base(p.root));switch(method){case 'preflight':return preflight();case 'author_stage':return authorHandoff.stage(p);case 'author_collect':return collectAuthorForce(p);case 'inspect_source_dir':return inspectSourceDir(p);case 'discard_draft':return discardDraft(p);case 'delete_custom_question':return deleteCustomQuestion(p);case 'export_custom_bank':return exportCustomBank(p);case 'record_failure':return recordFailure(p);case 'coordinator_state':return coordinatorState(p);case 'coordinator_plan':return coordinatorPlan(p);case 'defaults':{const result=await require('./defaults.cjs').defaultRoot(p.profile);await validateStorage(await base(result.root));return result;}case 'online_inspect':return online.inspect(p);case 'online_cached':return online.cached(p);case 'online_plan':return online.plan(p);case 'online_begin':return online.begin(p);case 'online_cancel':return online.cancel(p);case 'online_step':return online.step(p);case 'bank':return catalog(p);case 'drafts':return drafts(p);case 'inspect_question':return inspectQuestion(p);case 'standings':return standings(p);case 'missing_coverage':return missingCoverage(p);case 'calibrate_idle':return calibration.idle(p);case 'calibrate':return calibration.all(p);case 'calibrate_begin':return calibration.begin(p);case 'calibrate_step':return calibration.step(p);case 'calibrate_finish':return calibration.finish(p);case 'freeze':return freeze(p);case 'prepare':return prepare(p);case 'grade':return grade(p);case 'reconcile_result':return reconcileResult(p);case 'cleanup_workspace':return cleanupWorkspace(p);case 'storage_summary':return storageSummary(p);case 'prune_storage':return pruneStorage(p);case 'delete_runs':return deleteRuns(p);case 'delete_historical_bank':return deleteHistoricalBank(p);case 'regrade_plan':return regradePlan(p);case 'regrade_run':return regradeRun(p);case 'runs':return list(p);case 'export':return exportReport(p);case 'draft':return draft(p);default:throw Error('Unknown operation');}}
module.exports={dispatch,within,files,runCommand};
