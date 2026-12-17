const configIdentity=c=>JSON.stringify([c.model,c.harness,c.provider,c.effort,c.agentDeviceId||'',c.fast==='ultrafast'?'ultrafast':c.fast===true?'fast':'']);
const isShareDeviceId=v=>typeof v==='string'&&v.startsWith('share:');
const subscriptionProviderFamily=p=>p==='anthropic'||/^anthropic-sub-[a-f0-9]{8}$/.test(p||'')?'anthropic':p==='openai'||/^openai-sub-[a-f0-9]{8}$/.test(p||'')?'openai':null;
const providerMatches=(exp,act)=>{if(exp===act)return true;const ef=subscriptionProviderFamily(exp),af=subscriptionProviderFamily(act);return Boolean(ef&&ef===af);};
const deviceMatches=(exp,act)=>{if(act===undefined)return true;const e=exp||null,a=act||null;if(e===a)return true;return !isShareDeviceId(e)&&!isShareDeviceId(a);};
const COORDINATOR_ADMISSION_ROUTE_CODES=new Set(['ROUTE_UNAVAILABLE','PROVIDER_ROUTE_UNAVAILABLE','SUBSCRIPTION_ACCOUNT_LIMITED','ACCOUNT_LIMITED','PLAN_EXHAUSTED','PROVIDER_UNAVAILABLE','MODEL_UNAVAILABLE','DEVICE_OFFLINE','NO_AVAILABLE_ACCOUNT']);
const COORDINATOR_NON_RETRYABLE_CODES=new Set(['DELIVERY_UNKNOWN','PERMISSION_DENIED','TASK_BUSY','REQUEST_KEY_CONFLICT']);
const isCoordinatorAdmissionRouteError=e=>Boolean(e?.code&&COORDINATOR_ADMISSION_ROUTE_CODES.has(String(e.code)));
const isCoordinatorRouteOrQuotaError=e=>{
 if(e?.code&&COORDINATOR_NON_RETRYABLE_CODES.has(String(e.code)))return false;
 if(isCoordinatorAdmissionRouteError(e))return true;
 const msg=String(e?.message||''),code=String(e?.code||'');
 return /usage.?limit|rate.?limit|quota|429|SUBSCRIPTION_ACCOUNT_LIMITED|ACCOUNT_LIMITED|PLAN_EXHAUSTED|exhausted|cooldown|PROVIDER_UNAVAILABLE|MODEL_UNAVAILABLE|ROUTE_UNAVAILABLE|DEVICE_OFFLINE|NO_AVAILABLE_ACCOUNT/i.test(code+' '+msg);
};
const CONFIG_COOLDOWN_MS=300000;
function noteConfigOutcome(j,cfg,outcome,now=Date.now()){
 if(!j||!cfg)return;
 const key=configIdentity(cfg);
 j.configHealth=j.configHealth&&typeof j.configHealth==='object'?j.configHealth:{};
 const cur=j.configHealth[key]||{consecutiveErrors:0,totalErrors:0,cooldownUntil:0};
 if(outcome==='ok'){
  if(cur.consecutiveErrors||cur.cooldownUntil)j.configHealth[key]={...cur,consecutiveErrors:0,cooldownUntil:0,lastOkAt:now};
  return;
 }
 const consecutiveErrors=(cur.consecutiveErrors||0)+1;
 j.configHealth[key]={consecutiveErrors,totalErrors:(cur.totalErrors||0)+1,lastErrorAt:now,cooldownUntil:consecutiveErrors>=2?now+CONFIG_COOLDOWN_MS:0};
}
function configHealthTier(j,cfg){
 const h=j?.configHealth?.[configIdentity(cfg)];
 if(!h||!h.consecutiveErrors)return 0;
 return h.consecutiveErrors>=2?2:1;
}
function isConfigCooling(j,cfg,now=Date.now()){
 const h=j?.configHealth?.[configIdentity(cfg)];
 return Boolean(h&&h.consecutiveErrors>=2&&Number.isFinite(h.cooldownUntil)&&h.cooldownUntil>now);
}
function selectFairAssignments(j,wave,pending,activeWorkers,available,now=Date.now()){
 if(!available||!pending.length)return [];
 const st=wave.state;
 const activeByConfig=new Map();
 const activeLabels=new Set((activeWorkers||[]).map(w=>w.label));
 for(const item of wave.items){
  if(!activeLabels.has(workerLabel(item.runId)))continue;
  const k=configIdentity(item.config);
  activeByConfig.set(k,(activeByConfig.get(k)||0)+1);
 }
 const penalties=st.dispatchPenalties&&typeof st.dispatchPenalties==='object'?st.dispatchPenalties:{};
 const ordered=pending.map((item,index)=>{
  const k=configIdentity(item.config);
  return {item,index,timing:Number(isTimingSensitiveQuestion(item)),penalty:Number(penalties[k]||0),tier:configHealthTier(j,item.config)};
 }).sort((a,b)=>(a.timing-b.timing)||(a.penalty-b.penalty)||(a.tier-b.tier)||(a.index-b.index));
 const chosen=[],chosenByConfig=new Map();
 const hasHealthyPending=ordered.some(x=>x.penalty===0&&x.tier<2);
 for(const entry of ordered){
  if(chosen.length>=available)break;
  const k=configIdentity(entry.item.config);
  const inFlight=(activeByConfig.get(k)||0)+(chosenByConfig.get(k)||0);
  if(entry.tier>=2){
   if(inFlight>=1)continue;
   if(hasHealthyPending&&isConfigCooling(j,entry.item.config,now))continue;
  }
  chosen.push(entry.item);
  chosenByConfig.set(k,(chosenByConfig.get(k)||0)+1);
 }
 return chosen;
}
function pickHealthyCoordinatorConfigs(j,wave,items){
 const seen=new Set(),candidates=[];
 const add=cfg=>{if(!cfg)return;const k=configIdentity(cfg);if(seen.has(k))return;seen.add(k);candidates.push(cfg);};
 const leadItem=items.find(x=>!doneItem(x)&&!x.cancelRequested)||items[0];
 const primaryCfg=j.items[0]?.config;
 const primaryStillActive=primaryCfg&&j.items.some(x=>!x.removedByUser&&configIdentity(x.config)===configIdentity(primaryCfg));
 if(wave.id&&primaryStillActive&&configHealthTier(j,primaryCfg)===0)add(primaryCfg);
 if(!wave.id&&leadItem?.config&&configHealthTier(j,leadItem.config)===0)add(leadItem.config);
 for(const x of items){if(!doneItem(x)&&!x.cancelRequested&&configHealthTier(j,x.config)===0)add(x.config);}
 for(const x of j.items){if(!x.removedByUser&&configHealthTier(j,x.config)===0)add(x.config);}
 if(wave.id&&primaryStillActive)add(primaryCfg);
 if(leadItem?.config)add(leadItem.config);
 for(const x of items)add(x.config);
 for(const x of j.items)if(!x.removedByUser)add(x.config);
 return candidates;
}
const DETERMINISTIC_PERF_QUESTIONS=new Set(['perf-github-api-budget']);
const questionBaseId=q=>String(q||'').split(':').pop().split('@')[0];
const isTimingSensitiveQuestion=item=>{const qid=questionBaseId(item?.question);return qid.startsWith('perf-')&&!DETERMINISTIC_PERF_QUESTIONS.has(qid);};
const INTERRUPTION_RE=/\[UI_ACTION_TRIGGER\][\s\S]*app exited mid-run|The previous turn was interrupted because the app exited mid-run/i;
async function inspectWorkerInterruptions(sessionId,coordTaskId){
 if(!sessionId||sessionId===coordTaskId||typeof cindy.tasks?.readMessages!=='function')return null;
 try{
  let after;const items=[];
  for(let page=0;page<2;page++){
   const res=await cindy.tasks.readMessages({taskId:sessionId,limit:100,...(after?{after}:{})});
   if(!Array.isArray(res?.items))return undefined;
   items.push(...res.items);
   if(!res?.nextCursor)break;
   after=res.nextCursor;
  }
  let count=0,gapMs=0,prevTs=NaN;
  for(const m of items){
   const curTs=typeof m?.createdAt==='number'&&Number.isFinite(m.createdAt)?m.createdAt:typeof m?.createdAt==='string'?Date.parse(m.createdAt):NaN;
   if(m?.role==='user'&&INTERRUPTION_RE.test(formatMessageContent(m.content))){
    count++;
    if(Number.isFinite(prevTs)&&Number.isFinite(curTs)&&curTs>prevTs)gapMs+=curTs-prevTs;
   }
   if(Number.isFinite(curTs)&&(!Number.isFinite(prevTs)||curTs>prevTs))prevTs=curTs;
  }
  return count>0?{count,gapSeconds:Math.round(gapMs/1000)}:null;
 }catch{return undefined;}
}
async function refreshWorkerInterruptions(item,sessionId,coordTaskId){
 if(item.interruptionsChecked)return;
 const interruptions=await inspectWorkerInterruptions(sessionId,coordTaskId);
 if(interruptions===undefined)return;
 item.interruptions=interruptions;item.interruptionsChecked=true;
 if(interruptions&&item.terminalReceipt)item.terminalReceipt.interruptions=interruptions;
}
function batchWaves(j){
 const waves=[{id:null,index:0,state:j,items:j.items.filter(x=>!x.waveId),requestPrefix:j.id,planId:j.id}];
 for(let idx=0;idx<(j.waves||[]).length;idx++){
  const w=j.waves[idx];
  waves.push({id:w.id,index:idx+1,state:w,items:j.items.filter(x=>x.waveId===w.id),requestPrefix:j.id+':w:'+w.id,planId:j.id+'-w'+(idx+1)});
 }
 return waves;
}
function sumCoordinatorUsage(waves){
 const usages=waves.map(w=>w.state.coordinatorUsage).filter(Boolean);
 if(!usages.length)return null;
 const posTok=u=>Number.isFinite(u?.tokens)&&u.tokens>0?u.tokens:null;
 if(usages.length===1)return {...usages[0],tokens:posTok(usages[0])};
 const hasTok=usages.some(u=>posTok(u)!==null);
 const allCost=usages.every(u=>typeof u.costUSD==='number'&&Number.isFinite(u.costUSD));
 return {scope:'session-total',tokens:hasTok?usages.reduce((n,u)=>n+(posTok(u)||0),0):null,costUSD:allCost?Number(usages.reduce((n,u)=>n+u.costUSD,0).toFixed(6)):null,approximate:usages.some(u=>u.approximate)};
}
function applyAssessment(item,result,fallback='graded'){
 item.result=result;item.status=result.status==='environment_invalid'?'environment_invalid':fallback;item.error=result.reason||undefined;
 delete item.waitReason;delete item.deferredTimingGrade;
}
function clearTerminalResidue(j,waves){
 j.leadWorking=false;j.waitingForUser=false;
 for(const w of waves){w.state.leadWorking=false;w.state.waitingForUser=false;}
 for(const item of j.items)if(doneItem(item)){delete item.waitReason;delete item.deferredTimingGrade;}
}
const hasUngradedSubmission=item=>!doneItem(item)&&item.terminalReceipt?.status==='done'&&acceptedWorkerConfig(item,item.terminalReceipt.acceptedConfig,item.terminalReceipt.workingDir);
async function maybeCleanupWorkspace(item,{allowCancelled=false}={}){
 if(!item?.runId||item.workspaceCleaned)return;
 try{
  const res=await node('cleanup_workspace',{runId:item.runId,...(allowCancelled?{allowCancelled:true}:{})});
  if(res?.cleaned)item.workspaceCleaned=true;
 }catch{}
}
async function gradeDeferredTimingItems(j){
 const deferred=j.items.filter(x=>x.deferredTimingGrade&&!x.cancelRequested&&hasUngradedSubmission(x));
 if(!deferred.length)return;
 const waveById=new Map(batchWaves(j).map(w=>[w.id,w]));
 let unavailable;
 for(const item of deferred){
  try{if(unavailable)throw unavailable;await evaluationPreflight();}catch(e){unavailable=e;item.status='completed';continue;}
  await refreshWorkerInterruptions(item,item.terminalReceipt.sessionId,waveById.get(item.waveId||null)?.state.coordinator?.taskId);
  j.phase='grading';j.currentRunId=item.runId;await saveBatch(j);channel.postMessage({type:'job-progress',job:jobView(j)});
  try{
   applyAssessment(item,await node('grade',{runId:item.runId,receipt:{...item.terminalReceipt,channel:'Orca Worker'}}));
   if(item.status==='graded'){noteConfigOutcome(j,item.config,'ok');const waveSt=waveById.get(item.waveId||null)?.state;if(waveSt?.dispatchPenalties)delete waveSt.dispatchPenalties[configIdentity(item.config)];}
   delete item.qualityReviewError;
   if(item.result&&['graded','environment_invalid'].includes(item.result.status)&&!item.qualityReviewed){
    try{applyAssessment(item,await node('reconcile_result',{runId:item.runId,receipt:item.terminalReceipt}),item.status);item.qualityReviewed=true;delete item.qualityReviewError;}
    catch(e){item.qualityReviewError='诊断复核暂未完成：'+e.message;}
   }
   if(item.released&&item.qualityReviewed&&item.result&&['graded','environment_invalid'].includes(item.result.status)){
    await maybeCleanupWorkspace(item);
   }
   await saveBatch(j);
  }catch(e){
   if(isTransientReadError(e))throw e;
   item.status='blocked';delete item.waitReason;item.error='评分受阻：'+e.message;await saveBatch(j);
  }
 }
 delete j.currentRunId;
 if(unavailable)throw unavailable;
}
async function settleWorkers(j,team,wave,{otherActiveWorkers=0}={}){
  const items=wave?wave.items:j.items,coordTaskId=(wave?wave.state:j).coordinator.taskId;
  let unavailable;
  for(const item of items.filter(x=>x.released&&x.status==='blocked'&&!x.deferredTimingGrade&&hasUngradedSubmission(x))){
   if(isTimingSensitiveQuestion(item)&&otherActiveWorkers>0)continue;
   await refreshWorkerInterruptions(item,item.terminalReceipt.sessionId,coordTaskId);
   try{applyAssessment(item,await node('grade',{runId:item.runId,receipt:{...item.terminalReceipt,channel:'Orca Worker'}}));delete item.qualityReviewError;await saveBatch(j);}
   catch(e){if(isTransientReadError(e))throw e;item.error='评分受阻：'+e.message;}
  }
  for(const item of items){const w=team.workers.find(w=>w.label===workerLabel(item.runId));if(w){item.telemetry={acceptedAt:w.acceptedAt,startedAt:w.startedAt,completedAt:workerTerminalAt(w),timingBasis:w.timingBasis,usage:w.usage};if(typeof w.effort==='string'&&w.effort.trim())item.observedEffort=w.effort.trim();}}
  // Settle items explicitly removed by the user mid-run without grading or polluting results.
  for(const item of items.filter(x=>(x.cancelRequested&&!doneItem(x))||(x.status==='cancelled'&&x.removedByUser&&!['graded','environment_invalid'].includes(x.result?.status)))){
   const matches=team.workers.filter(w=>w.label===workerLabel(item.runId));
   if(!matches.length){
    if(item.cancelRequested){item.status='cancelled';delete item.cancelRequested;delete item.deferredTimingGrade;delete item.waitReason;delete item.error;}
    if(item.releaseRejectedAt){delete item.releaseReason;delete item.releaseRejectedAt;}
    if(item.status==='cancelled'&&item.prepared&&!item.workerId)await maybeCleanupWorkspace(item,{allowCancelled:true});
    continue;
   }
   const w=matches[0];item.workerId=w.worker_id;item.taskId=w.session_id;
   if(!workerPending(w)){
    item.status='cancelled';delete item.cancelRequested;delete item.deferredTimingGrade;delete item.waitReason;delete item.error;
    const releaseAt=workerTerminalAt(w);
    if(releaseAt&&!item.released&&item.releaseRejectedAt!==releaseAt){
     try{const release=await cindy.tasks.releaseWorker({taskId:coordTaskId,workerId:w.worker_id,completedAt:releaseAt});if(release?.ok){item.released=true;delete item.releaseReason;delete item.releaseRejectedAt;}}
     catch(e){if(e?.code==='PERMISSION_DENIED'||isTransientReadError(e))throw e;if(isUnreleasableTerminalError(w,e))item.releaseRejectedAt=releaseAt;}
    }
    if(item.released)await maybeCleanupWorkspace(item,{allowCancelled:true});
   }else{item.cancelRequested=true;if(item.status==='cancelled')item.status='running';item.waitReason='正在停止该作答';}
  }
  for(const item of items.filter(x=>!doneItem(x)&&!x.released&&!x.cancelRequested&&!x.deferredTimingGrade)){
   const matches=team.workers.filter(w=>w.label===workerLabel(item.runId));
   if(matches.length>1){item.status='blocked';item.error='同一作答出现多个 Worker，需主任务核对，不自动计分';continue;}
   const w=matches[0];if(!w)continue;
   item.workerId=w.worker_id;item.taskId=w.session_id;
   const observedDevice=w.agentDeviceId!==undefined?w.agentDeviceId:w.agent_device_id;
   const observedConfig={model:w.model,agentKind:w.agent_kind,effort:w.effort||'default',providerId:w.providerId,fastMode:w.fastMode,permissionMode:w.permissionMode,...(observedDevice!==undefined?{agentDeviceId:observedDevice||null}:{})};
   if(!acceptedWorkerConfig(item,observedConfig,w.working_dir)){
    item.status='blocked';item.error='Worker 实际配置或目录不匹配，未计分';
    if(!item.healthErrorNoted){item.healthErrorNoted=true;noteConfigOutcome(j,item.config,'error');}
    continue;
   }
   if(workerCompletedAt(w)&&w.status==='done'&&!workerPending(w)){
    await refreshWorkerInterruptions(item,w.session_id,coordTaskId);
    const receipt={channel:'Orca Worker',sessionId:w.session_id,workerId:w.worker_id,...item.telemetry,completedAt:item.telemetry.completedAt,acceptedConfig:observedConfig,provenance:'host-team-observed',...(item.interruptions?{interruptions:item.interruptions}:{})};
    if(isTimingSensitiveQuestion(item)&&otherActiveWorkers>0){
     item.terminalReceipt={...receipt,status:'done',workingDir:w.working_dir};
     item.status='completed';item.deferredTimingGrade=true;item.waitReason='已交卷，等待本机空闲后独立计时评分';delete item.error;
     await saveBatch(j);
     continue;
    }
    try{if(unavailable)throw unavailable;await evaluationPreflight();}catch(e){unavailable=e;item.status='completed';continue;}
    j.phase='grading';j.currentRunId=item.runId;await saveBatch(j);channel.postMessage({type:'job-progress',job:jobView(j)});
    try{applyAssessment(item,await node('grade',{runId:item.runId,receipt}));if(item.status==='graded'){noteConfigOutcome(j,item.config,'ok');const waveSt=(wave?wave.state:j);if(waveSt.dispatchPenalties)delete waveSt.dispatchPenalties[configIdentity(item.config)];}}
    catch(e){if(isTransientReadError(e))throw e;item.status='blocked';item.error='评分受阻：'+e.message;}
   }else if(w.status==='error'){item.status='blocked';item.error='Worker 异常结束，保留作答，未计分';if(!item.healthErrorNoted){item.healthErrorNoted=true;noteConfigOutcome(j,item.config,'error');}}
   else {delete item.error;item.status=w.waitingForUser?'awaiting_confirmation':w.queue_paused?'queue_paused':w.is_working?'running':w.queued_count?'queued':'pending';item.waitReason=w.waitingForUser?'等待自动审批或用户确认':w.queue_paused?'队列已暂停':w.is_working?'模型正在执行':w.queued_count?'宿主排队中':'等待终态核对';}
  }
  delete j.currentRunId;
  // Reconcile historical assessments before releasing their sessions; never delete raw grades.
  for(const item of items.filter(x=>doneItem(x)||x.status==='blocked'||x.deferredTimingGrade)){
   if(item.result&&['graded','environment_invalid'].includes(item.result.status)&&!item.qualityReviewed){
    const sessionId=item.terminalReceipt?.sessionId||team.workers.find(w=>w.worker_id===item.workerId&&w.session_id===item.taskId)?.session_id;
    if(sessionId)await refreshWorkerInterruptions(item,sessionId,coordTaskId);
    const reconcileReceipt={...item.telemetry,...(item.observedEffort?{acceptedConfig:{effort:item.observedEffort}}:{}),...(item.interruptions?{interruptions:item.interruptions}:{})};
    try{applyAssessment(item,await node('reconcile_result',{runId:item.runId,receipt:reconcileReceipt}),item.status);item.qualityReviewed=true;delete item.qualityReviewError;}catch(e){item.qualityReviewError='诊断复核暂未完成：'+e.message;}await saveBatch(j);
   }
   else if(item.result?.status==='failed'&&item.qualityReviewError){delete item.qualityReviewError;await saveBatch(j);}
   const matches=team.workers.filter(w=>w.label===workerLabel(item.runId));
   const w=matches.length===1?matches[0]:null;
   if(j.status==='stopping'&&w?.status==='done'&&!item.result&&!item.deferredTimingGrade)continue;
   if(item.status==='cancelled'&&item.removedByUser&&!['graded','environment_invalid'].includes(item.result?.status))continue;
   const releaseAt=w?workerTerminalAt(w):null;
   if(w&&(item.result||item.status==='blocked'||item.deferredTimingGrade)&&!item.released&&w.worker_id===item.workerId&&w.session_id===item.taskId&&releaseAt&&!workerPending(w)){
    // Persist the failure and exact observed terminal before freeing its slot.
    const terminalDevice=w.agentDeviceId!==undefined?w.agentDeviceId:w.agent_device_id;
    if(!item.deferredTimingGrade||!item.terminalReceipt){
     item.terminalReceipt={...item.telemetry,workerId:w.worker_id,sessionId:w.session_id,completedAt:releaseAt,status:w.status,provenance:'host-team-observed',acceptedConfig:{model:w.model,agentKind:w.agent_kind,effort:w.effort||'default',providerId:w.providerId,fastMode:w.fastMode,permissionMode:w.permissionMode,...(terminalDevice!==undefined?{agentDeviceId:terminalDevice||null}:{})},workingDir:w.working_dir,...(item.interruptions?{interruptions:item.interruptions}:{})};
    }
    if(!item.result&&!item.deferredTimingGrade){const result=await node('record_failure',{runId:item.runId,reason:item.error,receipt:item.terminalReceipt});if(['graded','environment_invalid'].includes(result.status))applyAssessment(item,result);else item.result=result;}
    await saveBatch(j);
    if(item.releaseRejectedAt!==releaseAt){
     try{
      const release=await cindy.tasks.releaseWorker({taskId:coordTaskId,workerId:w.worker_id,completedAt:releaseAt});
      if(release?.ok){item.released=true;delete item.releaseReason;delete item.releaseRejectedAt;await saveBatch(j);}
      else {item.releaseReason=release?.message||'Worker could not be released';await saveBatch(j);}
     }catch(e){
      if(e?.code==='PERMISSION_DENIED'||isTransientReadError(e))throw e;
      item.releaseReason=e?.message||'Worker could not be released';
      if(isUnreleasableTerminalError(w,e))item.releaseRejectedAt=releaseAt;
      await saveBatch(j);
     }
    }
   }
   if(item.released&&!item.workspaceCleaned&&!item.deferredTimingGrade&&((item.result&&['graded','environment_invalid'].includes(item.result.status)&&item.qualityReviewed)||(item.result?.status==='failed'&&item.terminalReceipt?.status==='error'))){
    await maybeCleanupWorkspace(item);
    if(item.workspaceCleaned)await saveBatch(j);
   }
  }
  if(unavailable)throw unavailable;
}
const normAgentKind=v=>v==='claude-code'?'cc':v;
function effortMatches(expected,actual,agentKind){
 const norm=v=>v==null||v===''||v==='default'?'default':v;
 if(normAgentKind(agentKind)==='acp'&&norm(expected)==='default')return true;
 return norm(expected)===norm(actual);
}
function routeMatches(expected,actual){
 if(!actual)return false;
 const expectedDevice=expected.agentDeviceId||null;
 // Allow Cindy Host own-device & same-subscription-family failover; still reject mismatched share:* devices and different/BYOK providers.
 if(!deviceMatches(expectedDevice,actual.agentDeviceId))return false;
 return Object.keys(expected).every(key=>key==='agentDeviceId'?true:key==='providerId'?providerMatches(expected[key],actual[key]):key==='agentKind'?normAgentKind(expected[key])===normAgentKind(actual[key]):key==='effort'?effortMatches(expected[key],actual[key],expected.agentKind):actual[key]===expected[key]);
}
function sameExactRoute(expected,actual){
 if(!expected||!actual)return false;
 const expDev=expected.agentDeviceId||null,actDev=actual.agentDeviceId||null;
 const expFast=expected.fastMode==='ultrafast'?'ultrafast':expected.fastMode===true;
 const actFast=actual.fastMode==='ultrafast'?'ultrafast':actual.fastMode===true;
 return normAgentKind(expected.agentKind)===normAgentKind(actual.agentKind)&&expected.providerId===actual.providerId&&expected.model===actual.model&&effortMatches(expected.effort,actual.effort,expected.agentKind)&&expFast===actFast&&expDev===actDev;
}
function acceptedWorkerConfig(item,route,workingDir){
 // Batches pinned to a team Worker permission only score Workers that really ran with it.
 return routeMatches(taskRoute(item.config),route)&&(!item.permissionMode||route.permissionMode===item.permissionMode)&&workingDir===item.prepared?.workspace;
}
const workerCompletedAt=w=>w.status==='done'?(w.lastTurnEndedAt||w.completedAt||null):null;
const workerTerminalAt=w=>w.status==='done'?(w.lastTurnEndedAt||w.completedAt||null):(w.failedAt||w.lastTurnEndedAt||w.completedAt||null);
const UNRELEASABLE_SLOTS_MSG='部分失败 Worker 无法自动释放槽位，已暂停派发；请升级 Cindy 或移除该模型后继续，已有成绩已保存。';
const WORKER_CONFIRMATION_MSG='部分作答 Worker 正在等待你的确认。请在侧栏打开评测主任务查看对应 Worker 处理确认；插件不会代替你批准或自动催办。';
const IDLE_UNSETTLED_SLOTS_MSG='部分 Worker 结束本轮后未产生有效终态且占满槽位（可能是审批超时被取消，或旧版 Cindy 未识别异常终态）。请打开评测主任务检查对应 Worker，或升级 Cindy 后重试；已有成绩已保存。';
const isStalledIdleWorker=(w,now)=>!workerPending(w)&&w.status==='idle'&&!workerCompletedAt(w)&&!w.failedAt&&Number.isFinite(w.lastTurnStartedAt)&&w.lastTurnStartedAt>0&&Number.isFinite(w.lastTurnEndedAt)&&w.lastTurnEndedAt>=w.lastTurnStartedAt&&now-w.lastTurnEndedAt>30000;
const isUnreleasableTerminalError=(w,e)=>w.status!=='done'&&(e?.code==='STALE_REVISION'||/Worker has no matching (?:successful|terminal) completion/i.test(e?.message||''));
const pendingWorkerRelease=(j,team)=>j.items.some(item=>{
 if(!item.terminalReceipt||!item.workerId||item.released)return false;
 if(item.status==='cancelled'&&item.removedByUser&&!['graded','environment_invalid'].includes(item.result?.status))return false;
 const w=team.workers.find(x=>x.worker_id===item.workerId);
 if(!w)return false;
 const releaseAt=workerTerminalAt(w);
 return !(item.releaseRejectedAt&&releaseAt&&item.releaseRejectedAt===releaseAt);
});
const workerLabel=runId=>'eval-'+runId.replaceAll('-','').slice(0,27);
const workerPending=w=>!!(w.is_working||w.queued_count||w.queue_paused||w.waitingForUser);
const terminalRun=r=>['completed','failed','cancelled','interrupted'].includes(r.status);
// Coordinator owns Orca dispatch. The plugin only prepares, observes and grades.
async function coordinatorMessage(j,text,key,wave){
 const st=wave?wave.state:j,prefix=wave?wave.requestPrefix:j.id;
 let currentTask=await cindy.tasks.get({taskId:st.coordinator.taskId});
 if(key!=='stop'&&(await config()).batch?.stopRequestedAt)throw Error('EVAL_STOP_REQUESTED');
 try{
  const run=await cindy.tasks.send({taskId:currentTask.taskId,expectedRevision:currentTask.revision,requestKey:prefix+':'+key,text});
  st.controlRun=run;await saveBatch(j);return run;
 }catch(e){
  if(key==='stop'||!isCoordinatorAdmissionRouteError(e))throw e;
  const caps=await hostCaps();
  if(!hostSupportsSetModel(caps)){e.coordinatorQuotaRetryable=true;throw e;}
  const curRoute=currentTask?.resolvedConfig||st.coordinator?.resolvedConfig||st.coordinatorRoute||null;
  const alts=pickHealthyCoordinatorConfigs(j,wave||{id:null,state:j,items:j.items},wave?wave.items:j.items)
   .filter(cfg=>!curRoute||!sameExactRoute(taskRoute(cfg),curRoute));
  for(let i=0;i<alts.length;i++){
   try{
    if((await config()).batch?.stopRequestedAt)throw Error('EVAL_STOP_REQUESTED');
    if(!Number.isSafeInteger(currentTask?.revision))currentTask=await cindy.tasks.get({taskId:st.coordinator.taskId});
    const nextRoute=taskRoute(alts[i]);
    const switched=await cindy.tasks.setModel({taskId:currentTask.taskId,expectedRevision:currentTask.revision,route:nextRoute});
    const updatedTask=switched?.task;
    if(!updatedTask||updatedTask.taskId!==currentTask.taskId||!Number.isSafeInteger(updatedTask.revision))throw Error('主任务切换模型失败，未返回有效任务状态');
    currentTask=updatedTask;
    st.coordinator=updatedTask;
    st.coordinatorRoute=updatedTask.resolvedConfig||nextRoute;
    await saveBatch(j);
    if((await config()).batch?.stopRequestedAt)throw Error('EVAL_STOP_REQUESTED');
    const run=await cindy.tasks.send({taskId:updatedTask.taskId,expectedRevision:updatedTask.revision,requestKey:prefix+':'+key,text});
    st.controlRun=run;await saveBatch(j);return run;
   }catch(retryErr){
    if(retryErr?.message==='EVAL_STOP_REQUESTED'||!isCoordinatorAdmissionRouteError(retryErr))throw retryErr;
   }
  }
  e.coordinatorQuotaRetryable=true;
  throw e;
 }
}
async function revealCoordinator(j,wave){
 const st=wave?wave.state:j;
 if(!st?.coordinator?.taskId||!st.coordinator.hidden||typeof cindy.tasks?.setHidden!=='function')return;
 const caps=await hostCaps();if(caps.hiddenTasks!==true)return;
 try{await cindy.tasks.setHidden({taskId:st.coordinator.taskId,hidden:false});st.coordinator={...st.coordinator,hidden:false};}catch{}
}
// Approval refusal/timeout is a pause condition, never a retry signal.
async function coordinatorApprovalBlocked(j,wave){
 const st=wave?wave.state:j;
 if(!cindy.tasks.readMessages)return false;
 let after=st.messageCursor,blocked=false;
 for(let page=0;page<4;page++){
  const result=await cindy.tasks.readMessages({taskId:st.coordinator.taskId,limit:100,...(after?{after}:{})});
  for(const m of result.items||[]){
   if(m.role==='tool_result'&&m.createdAt>(st.approvalAcknowledgedAt||0)&&typeof m.content==='string'&&m.content.trim()==='<tool_use_error>user rejected MCP tool call</tool_use_error>')blocked=true;
  }
  if(!result.nextCursor)break;
  after=result.nextCursor;st.messageCursor=after;
 }
 if(blocked){await revealCoordinator(j,wave);j.phase='blocked';j.message='主任务的工具授权未完成或已拒绝，自动催办已暂停。请打开评测主任务处理授权，再继续协调；已有成绩保留。';await saveBatch(j);}
 return blocked;
}
async function advanceCoordinator(j){
 try{
  if(j.stopRequestedAt||j.status==='stopping')return await stopBatch(j);
  if(!cindy.tasks.startTeam||!cindy.tasks.getTeam)throw Error('请更新 Cindy 以使用主任务协调评测');
  const waves=batchWaves(j),wanted=batchPermission(j);
  const permMessage=wanted==='bypassPermissions'?'开启完全权限后，主任务和 Worker 不再逐项审批，直接继续评测。':j.permissionPinned?'启用 Auto 自动审批后，主任务和 Worker 将按此权限继续评测。':'启用 Auto 自动审批后，主任务按此权限继续评测；Worker 沿用 Cindy 的 Worker 默认权限。';
  if(j.items.every(doneItem)&&waves.every(w=>!w.state.controlRun&&!w.state.plan)){
   j.status=j.items.some(x=>x.status==='graded')?'completed':'cancelled';j.phase=j.status;j.message=j.status==='cancelled'?'已移除全部待测模型，评测已停止。':'';clearTerminalResidue(j,waves);await saveBatch(j);return finishBatchView(j);
  }
  const permissionWaves=[],readyWaves=[];
  for(const wave of waves){
   const st=wave.state,items=wave.items;
   if(!st.controlRun&&!st.plan&&items.every(doneItem))continue;
   if(!st.coordinator){
    await evaluationPreflight();
    const caps=await hostCaps();
    const candidates=pickHealthyCoordinatorConfigs(j,wave,items);
    const baseKey=wave.id?(j.id+':coordinator:'+wave.id):(j.id+':coordinator');
    const title=(wave.id?'评测主任务（追加） · ':'评测主任务 · ')+items.length+' 份作答';
    let created=null,createdRoute=null,lastErr=null;
    for(let i=0;i<candidates.length;i++){
     try{
      const route=taskRoute(candidates[i]);
      created=await cindy.tasks.create({requestKey:i===0?baseKey:(baseKey+':alt:'+i),title,route,isolatedWorkspace:true,...(caps.hiddenTasks===true?{hidden:true}:{}),...(wave.id&&caps.createPermissionMode===true?{permissionMode:wanted}:{})});
      createdRoute=route;
      break;
     }catch(e){
      lastErr=e;
      if(!isCoordinatorRouteOrQuotaError(e)||i===candidates.length-1){
       if(isCoordinatorRouteOrQuotaError(e))e.coordinatorQuotaRetryable=true;
       throw e;
      }
     }
    }
    st.coordinator=created;
    if(created?.resolvedConfig||createdRoute)st.coordinatorRoute=created?.resolvedConfig||createdRoute;
    if(!st.coordinator&&lastErr)throw lastErr;
    await saveBatch(j);
   }
   st.coordinator=await cindy.tasks.get({taskId:st.coordinator.taskId});
   const granted=st.coordinator.permissionMode;
   // Auto batches may keep a Full access coordinator: the team still pins its Workers to Auto.
   if(!(granted===wanted||(wanted==='auto'&&j.permissionPinned&&granted==='bypassPermissions'))){
    permissionWaves.push(wave);
    if(waves.length===1){j.phase='permission';j.message=permMessage;await saveBatch(j);return finishBatchView(j);}
    continue;
   }
   if(!st.coordinator.workingDir)throw Error('评测主任务目录不可用，请检查任务目录后重试；已有作答保留。');
   if(!st.team){
    if(!readyWaves.length){j.phase='coordinating';await saveBatch(j);}
    const team=await cindy.tasks.startTeam({taskId:st.coordinator.taskId,...(j.permissionPinned?{workerPermissionMode:wanted}:{})});
    if(!team.ok)throw Error(team.message||'协同模式尚未就绪');
    st.team=team.teamId;await saveBatch(j);
   }
   if(!st.plan){
    await evaluationPreflight();
    if(!readyWaves.length){j.phase='preparing';await saveBatch(j);}
    for(const item of items.filter(x=>!doneItem(x)&&!x.cancelRequested)){
     if(!item.prepared){try{item.prepared=await node('prepare',{question:item.question,...item.config,...(item.permissionMode?{permissionMode:item.permissionMode}:{}),batchId:j.id,runId:item.runId,executionChannel:'Orca Worker',workspaceRoot:st.coordinator.workingDir});item.coordinatedWorkspace=true;delete item.error;item.status='pending';}catch(e){if(isTransientReadError(e))throw e;item.status='blocked';item.error='作答准备失败：'+e.message;}await saveBatch(j);}
    }
    if(!items.some(x=>!doneItem(x)&&!x.cancelRequested&&x.prepared)){
     if(items.every(doneItem))continue;
     throw Error('没有可开始的作答，请检查题包准备错误');
    }
    st.plan=await node('coordinator_plan',{id:wave.planId,workspace:st.coordinator.workingDir,capacity:st.capacity,coordinatorUsage:st.coordinatorUsage,concurrency:j.concurrency??null,items:items.filter(x=>!doneItem(x)&&!x.cancelRequested&&x.prepared).map(x=>({label:workerLabel(x.runId),runId:x.runId,config:x.config,workspace:x.prepared.workspace,prompt:x.prepared.prompt}))});
    await saveBatch(j);
   }
   if(st.registeredPlan!==2){
    if(items.some(x=>x.prepared&&!x.prepared.authorizationScope))await evaluationPreflight();
    for(const item of items.filter(x=>x.prepared&&!x.prepared.authorizationScope)){item.prepared=await node('prepare',{question:item.question,...item.config,...(item.permissionMode?{permissionMode:item.permissionMode}:{}),batchId:j.id,runId:item.runId,executionChannel:'Orca Worker',...(item.coordinatedWorkspace?{workspaceRoot:st.coordinator.workingDir}:{})});}
    if(!cindy.tasks.setTeamPlan)throw Error('请更新 Cindy 以使用带并发保护的评测');
    // Host admits plugin Workers only inside the coordinator's directory; batches
    // prepared by older versions kept answers in the data root and cannot register.
    try{await cindy.tasks.setTeamPlan({taskId:st.coordinator.taskId,plan:{concurrency:j.concurrency??null,task:st.plan.prompt,items:items.filter(x=>x.prepared&&(st.registeredPlan||(!doneItem(x)&&!x.cancelRequested))).map(x=>({label:workerLabel(x.runId),workingDir:x.prepared.workspace,route:taskRoute(x.config),task:x.prepared.authorizationScope||x.prepared.prompt}))}});}
    catch(e){if(/outside the plugin task scope/.test(e?.message||''))throw Error('这批评测的作答目录不在评测主任务目录内（由旧版插件准备），Cindy 不允许派发。请停止本批后重新开始；本批尚未开始作答，已有成绩不受影响。');throw e;}
    st.registeredPlan=2;await saveBatch(j);
   }
   readyWaves.push(wave);
  }
  const preObserved=[];
  for(const wave of [...readyWaves,...permissionWaves.filter(w=>w.state.team)]){
   const st=wave.state,team=await cindy.tasks.getTeam({taskId:st.coordinator.taskId});
   if(!team.ok)throw Error('无法核对协同状态');
   st.capacity=team.capacity;st.coordinatorUsage=team.coordinatorUsage;st.leadWorking=!!team.leadWorking;
   const activeWorkers=team.workers.filter(workerPending);
   const waitingWorkers=team.workers.filter(w=>!!w.waitingForUser);
   st.waitingForUser=!!team.waitingForUser||waitingWorkers.length>0;
   if(permissionWaves.includes(wave)){preObserved.push({wave,team,blocked:true,activeWorkers,waitingWorkers});continue;}
   if(team.waitingForUser){
    await revealCoordinator(j,wave);
    if(waves.length===1){j.phase='awaiting_confirmation';j.message='评测主任务正在等待你的确认。请在侧栏打开评测主任务处理确认；插件不会代替你批准或自动催办。';await saveBatch(j);return finishBatchView(j);}
    preObserved.push({wave,team,waiting:true,activeWorkers,waitingWorkers});continue;
   }
   if(waitingWorkers.length>0)await revealCoordinator(j,wave);
   if(j.status!=='stopping'&&await coordinatorApprovalBlocked(j,wave)){
    if(waves.length===1)return finishBatchView(j);
    preObserved.push({wave,team,blocked:true,activeWorkers,waitingWorkers});continue;
   }
   preObserved.push({wave,team,activeWorkers,waitingWorkers,runnable:true});
  }
  const totalActive=preObserved.reduce((n,o)=>n+o.activeWorkers.length,0);
  const observed=[];
  for(const o of preObserved){
   if(!o.runnable){observed.push(o);continue;}
   const {wave,team,activeWorkers,waitingWorkers}=o;
   await settleWorkers(j,team,wave,{otherActiveWorkers:totalActive});
   const pending=wave.items.filter(x=>!doneItem(x)&&!x.cancelRequested&&!x.deferredTimingGrade&&x.prepared&&x.status!=='blocked'&&!team.workers.some(w=>w.label===workerLabel(x.runId))).sort((a,b)=>Number(isTimingSensitiveQuestion(a))-Number(isTimingSensitiveQuestion(b)));
   const cancelActive=wave.items.filter(x=>x.cancelRequested&&!doneItem(x)).map(x=>team.workers.find(w=>w.label===workerLabel(x.runId))).filter(w=>w&&workerPending(w)).map(w=>w.label);
   const archiveRejected=wave.items.filter(x=>x.removedByUser&&x.status==='cancelled'&&!x.released&&x.releaseRejectedAt)
    .filter(x=>team.workers.some(w=>w.worker_id===x.workerId&&w.session_id===x.taskId&&w.label===workerLabel(x.runId)&&workerTerminalAt(w)===x.releaseRejectedAt))
    .map(x=>x.workerId);
   const teamRemaining=Math.max(0,(team.capacity?.remainingSlots??1)+wave.items.filter(x=>x.released&&team.workers.some(w=>w.worker_id===x.workerId)).length);
   observed.push({wave,team,activeWorkers,waitingWorkers,pending,cancelActive:[...cancelActive,...archiveRejected],archiveRejected,teamRemaining,quota:0});
  }
  if(totalActive===0)await gradeDeferredTimingItems(j);
  const runnable=observed.filter(o=>!o.waiting&&!o.blocked);
  const hardLimits=runnable.map(o=>o.team.capacity?.hardLimit).filter(n=>Number.isFinite(n)&&n>0);
  const limit=j.concurrency??(hardLimits.length?Math.min(...hardLimits):1);
  let globalBudget=Math.max(0,limit-totalActive),progressed=true;
  while(globalBudget>0&&progressed){
   progressed=false;
   for(const o of runnable){
    if(globalBudget>0&&o.quota<o.pending.length&&o.quota<o.teamRemaining){o.quota++;globalBudget--;progressed=true;}
   }
  }
  let stalled=false;
  for(const o of runnable){
   const {wave,team,activeWorkers,pending,cancelActive,quota:available}=o,st=wave.state;
   const assignNow=Date.now();
   const selectedPending=selectFairAssignments(j,wave,pending,activeWorkers,available,assignNow);
   const selectedRunIds=new Set(selectedPending.map(x=>x.runId));
   const assignments=selectedPending.map(x=>({label:workerLabel(x.runId),runId:x.runId,config:x.config,workspace:x.prepared.workspace,prompt:x.prepared.prompt}));
   if(assignments.length)await evaluationPreflight();
   const schedule=await node('coordinator_state',{id:wave.planId,workspace:st.coordinator.workingDir,assignments,active:activeWorkers.map(w=>({label:w.label,workerId:w.worker_id})),settled:wave.items.filter(x=>doneItem(x)||x.deferredTimingGrade).map(x=>({label:workerLabel(x.runId),status:x.status})),capacity:{limit,available}});
   for(const item of pending){
    item.waitReason=!selectedRunIds.has(item.runId)&&(configHealthTier(j,item.config)>=2||isConfigCooling(j,item.config,assignNow))?'同配置连续受阻，已降级让路并等待探活':available?'等待主任务派发':'等待可用 Worker 槽位';
   }
   let sentThisTick=false;
   if(cancelActive.length){
    const cancelSig=JSON.stringify(cancelActive);
    if(cancelSig!==st.cancelNoticeSignature&&!st.stopSent){
     const nextSeq=(st.cancelSequence||0)+1;
     try{
      await coordinatorMessage(j,'用户已从本批评测中移除部分模型配置。请立即通过 Orca 停止并归档以下 Worker（不要等待其完成）：'+cancelActive.join('、')+'。不要再派发已取消的作答；继续保留其他模型的作答，并按最新调度清单 '+JSON.stringify(schedule.path)+' 派发剩余任务。','cancel-models-'+nextSeq,wave);
      st.cancelNoticeSignature=cancelSig;st.cancelSequence=nextSeq;sentThisTick=true;
     }catch(e){if(e?.code!=='TASK_BUSY')throw e;}
    }
   }
   if(sentThisTick){
   }else if(!st.controlRun){
    if(wave.items.some(x=>!doneItem(x)&&!x.cancelRequested)){await coordinatorMessage(j,st.plan.prompt,'start',wave);st.schedulerVersion=2;st.scheduleSignature=JSON.stringify(assignments.map(x=>x.label));st.lastCheckAt=Date.now();}
   }else if(st.schedulerVersion!==2){
    if(pending.length||activeWorkers.length)await coordinatorMessage(j,'协调计划位于 '+JSON.stringify(st.plan.path)+'。改用程序调度清单：每次创建前读取 '+JSON.stringify(schedule.path)+'，仅派发 assignments，禁止重建 active/settled。插件确认交卷和评分后自动释放槽位；保留现有作答，不自行归档或重新作答。','scheduler-workspace-v1',wave);
    st.schedulerVersion=2;
   }else if(!team.leadWorking&&assignments.length){
    const signature=JSON.stringify(assignments.map(x=>x.label));
    if(signature!==st.scheduleSignature||Date.now()-(st.lastCheckAt||0)>120000){
     if(signature===st.scheduleSignature&&(st.checks||0)>=3){
      const stalledKeys=new Set(assignments.map(x=>configIdentity(x.config)));
      const hasAlternatePending=pending.some(x=>!stalledKeys.has(configIdentity(x.config)));
      if(hasAlternatePending&&(st.dispatchRotations||0)<6){
       st.dispatchPenalties=st.dispatchPenalties&&typeof st.dispatchPenalties==='object'?st.dispatchPenalties:{};
       const maxPenalty=Math.max(0,...Object.values(st.dispatchPenalties).map(n=>Number(n)||0));
       for(const k of stalledKeys)st.dispatchPenalties[k]=maxPenalty+1;
       const rotated=selectFairAssignments(j,wave,pending,activeWorkers,available,Date.now());
       const rotatedAssignments=rotated.map(x=>({label:workerLabel(x.runId),runId:x.runId,config:x.config,workspace:x.prepared.workspace,prompt:x.prepared.prompt}));
       const rotatedSig=JSON.stringify(rotatedAssignments.map(x=>x.label));
       if(rotatedAssignments.length&&rotatedSig!==signature){
        st.dispatchRotations=(st.dispatchRotations||0)+1;
        st.checks=0;st.scheduleSignature=rotatedSig;st.lastCheckAt=Date.now();st.checkSequence=(st.checkSequence||0)+1;
        const rotatedSchedule=await node('coordinator_state',{id:wave.planId,workspace:st.coordinator.workingDir,assignments:rotatedAssignments,active:activeWorkers.map(w=>({label:w.label,workerId:w.worker_id})),settled:wave.items.filter(x=>doneItem(x)||x.deferredTimingGrade).map(x=>({label:workerLabel(x.runId),status:x.status})),capacity:{limit,available}});
        await coordinatorMessage(j,'先前待派发配置多次未成功启动，已调整优先顺序。请读取最新调度清单 '+JSON.stringify(rotatedSchedule.path)+'，核对现有 label 后优先派发 assignments。容量不足等待回报；不要重发 active/settled。','schedule-'+st.checkSequence,wave);
        continue;
       }
      }
      stalled=true;if(waves.length===1){j.phase='blocked';j.message='派发尚未确认，已暂停自动催办；现有作答保留。';await saveBatch(j);return finishBatchView(j);}continue;
     }
     st.checks=signature===st.scheduleSignature?(st.checks||0)+1:0;st.scheduleSignature=signature;st.lastCheckAt=Date.now();st.checkSequence=(st.checkSequence||0)+1;
     await coordinatorMessage(j,'读取最新调度清单 '+JSON.stringify(schedule.path)+'，核对现有 label 后只派发 assignments。容量不足等待回报；不要重发 active/settled。','schedule-'+st.checkSequence,wave);
    }
   }
  }
  const anyWaiting=observed.some(o=>o.waiting),anyWorkerWaiting=observed.some(o=>o.waitingWorkers?.length>0),anyBlocked=observed.some(o=>o.blocked);
  const anyLeadWorking=observed.some(o=>o.team.leadWorking),anyPendingRelease=runnable.some(o=>pendingWorkerRelease({items:o.wave.items},o.team));
  const waitingForArchive=runnable.some(o=>o.archiveRejected.length&&o.pending.length&&o.teamRemaining===0);
  const now=Date.now();
  const stalledIdleWaves=runnable.filter(o=>o.team.workers.some(w=>isStalledIdleWorker(w,now)));
  j.leadWorking=anyLeadWorking;j.waitingForUser=anyWaiting||anyWorkerWaiting;
  if(permissionWaves.length){j.phase='permission';j.message=permMessage;}
  else if(anyWaiting){j.phase='awaiting_confirmation';j.message='评测主任务正在等待你的确认。请在侧栏打开评测主任务处理确认；插件不会代替你批准或自动催办。';}
  else if(anyWorkerWaiting){j.phase='awaiting_confirmation';j.message=WORKER_CONFIRMATION_MSG;}
  else if(anyBlocked){j.phase='blocked';}
  else if(stalled){j.phase='blocked';j.message='派发尚未确认，已暂停自动催办；现有作答保留。';}
  else if(anyPendingRelease||(!totalActive&&runnable.every(o=>o.quota===0)&&waitingForArchive)){j.phase='coordinating';j.message='正在确认 Worker 槽位释放，已有成绩已保存。';}
  else if(j.items.every(doneItem)&&!totalActive&&!anyLeadWorking){
   if(j.items.every(x=>x.status==='cancelled'&&x.removedByUser)){j.status='cancelled';j.phase='cancelled';j.message='已移除全部待测模型，评测已停止。';}
   else{j.status='completed';j.phase='completed';j.qualityVersion=1;j.message=j.items.some(x=>x.status==='environment_invalid')?'本批已结束；环境受阻的作答不计入正式总分。':'';}
   clearTerminalResidue(j,waves);
  }
  else if(j.items.every(x=>doneItem(x)||x.status==='blocked')&&!totalActive&&!anyLeadWorking){
   if(j.items.every(x=>doneItem(x)||!x.prepared)){j.status='completed';j.phase='completed';j.qualityVersion=1;j.message='本批已结束，未准备的作答未运行、未计分。修复准备错误后可对遗漏题目开始新评测；已有成绩保留。';clearTerminalResidue(j,waves);}
   else {j.status='needs_attention';j.phase='blocked';j.message='部分作答受阻，已有成绩已保存。';}
  }
  else if(!totalActive&&!anyLeadWorking&&runnable.every(o=>o.quota===0)&&j.items.some(x=>x.releaseRejectedAt&&!x.released)&&j.items.some(x=>!doneItem(x)&&!x.cancelRequested&&x.status!=='blocked')){
   j.phase='blocked';j.message=UNRELEASABLE_SLOTS_MSG;
  }
  else if(!totalActive&&!anyLeadWorking&&runnable.every(o=>o.quota===0)&&stalledIdleWaves.length>0&&j.items.some(x=>!doneItem(x)&&!x.cancelRequested&&x.status!=='blocked')){
   for(const o of stalledIdleWaves){
    await revealCoordinator(j,o.wave);
    for(const w of o.team.workers.filter(w=>isStalledIdleWorker(w,now))){
     const item=o.wave.items.find(x=>!doneItem(x)&&!x.cancelRequested&&workerLabel(x.runId)===w.label);
     if(item)item.waitReason='Worker 未返回有效终态，等待检查或处理';
    }
   }
   j.phase='blocked';j.message=IDLE_UNSETTLED_SLOTS_MSG;
  }
  else {j.phase=totalActive?'answering':'coordinating';j.message='主任务按调度清单并行派发，交卷后独立评分并释放槽位。';}
  delete j.retryAt;delete j.readRetryCount;delete j.coordinatorQuotaRetries;await saveBatch(j);
 }catch(e){if(e.message==='EVAL_STOP_REQUESTED')return stopBatch(j);await recordBatchError(j,e);}
 return finishBatchView(j);
}

const channel=new BroadcastChannel('eval-lab');
const inflight=new Map();
const emittedRoutineIds=new Set();
let routineSubscriptions=[],routineTimer=null,routineListeningReported=false;
async function emitRoutineEvent(type,deliveryId,subject,data){
 if(typeof cindy.routines?.request!=='function')return;
 if(!deliveryId||emittedRoutineIds.has(deliveryId))return;
 emittedRoutineIds.add(deliveryId);
 if(emittedRoutineIds.size>500)emittedRoutineIds.delete(emittedRoutineIds.values().next().value);
 try{
  await cindy.routines.request({action:'publish',event:{id:deliveryId,type,occurredAt:Date.now(),subject:String(subject||type).slice(0,200),data}});
 }catch{}
}
function notifyBatchRoutineEvents(j){
 if(!j||typeof cindy.routines?.request!=='function')return;
 const active=j.items.filter(x=>!(x.status==='cancelled'&&x.removedByUser));
 const base=active.length?active:j.items;
 const gradedCount=base.filter(x=>x.status==='graded').length;
 const failedCount=base.filter(x=>x.status==='failed').length;
 const invalidCount=base.filter(x=>x.status==='environment_invalid').length;
 if(j.status==='completed'||j.status==='cancelled'){
  void emitRoutineEvent('eval.batch.completed','batch-completed:'+j.id,j.status==='completed'?`评测批次已完成（${gradedCount}/${base.length} 已评分）`:'评测批次已停止',{batchId:j.id,status:j.status,total:base.length,finished:base.filter(doneItem).length,gradedCount,failedCount,invalidCount});
 }else if(['blocked','awaiting_confirmation','permission'].includes(j.phase)||j.status==='needs_attention'){
  const doneCount=base.filter(doneItem).length;
  void emitRoutineEvent('eval.batch.blocked',`batch-blocked:${j.id}:${j.status}:${j.phase}:${doneCount}`,`评测批次需要关注（${j.phase}）`,{batchId:j.id,phase:j.phase,status:j.status,message:String(j.message||'').slice(0,500)});
 }
}
function finishBatchView(j){
 notifyBatchRoutineEvents(j);
 return jobView(j);
}
function notifyCalibrationRoutineEvent(idVal,revision,result){
 if(!result?.checkId||typeof cindy.routines?.request!=='function')return;
 void emitRoutineEvent('eval.calibration.completed','calibration:'+result.checkId,`题目 ${idVal}@${revision} 校准${result.ok?'通过':'未通过'}`,{questionId:String(idVal),revision:String(revision),checkId:String(result.checkId),passed:result.ok===true});
}
function updateRoutinePolling(){
 const want=routineSubscriptions.length>0&&typeof setInterval==='function';
 if(!want&&routineTimer){clearInterval(routineTimer);routineTimer=null;return;}
 if(want&&!routineTimer){
  routineTimer=setInterval(async()=>{
   try{
    const c=await config();
    if(['running','stopping'].includes(c.batch?.status))await advanceBatch();
   }catch{}
  },15000);
 }
}
async function syncRoutineSubscriptions(list){
 routineSubscriptions=Array.isArray(list)?list:[];
 updateRoutinePolling();
 if(routineSubscriptions.length>0&&!routineListeningReported&&typeof cindy.routines?.request==='function'){
  routineListeningReported=true;
  try{await cindy.routines.request({action:'status',status:'listening'});}catch{routineListeningReported=false;}
 }
}
if(typeof cindy.routines?.request==='function'){
 void cindy.routines.request({action:'subscriptions'}).then(res=>{if(res?.ok&&Array.isArray(res.subscriptions))return syncRoutineSubscriptions(res.subscriptions);}).catch(()=>{});
}
function draftIdentifier(x){if(typeof x!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(x))throw Error('Invalid identifier');return x;}
async function checked(p){const r=await p;if(!r||!r.ok)throw Error(r?.message||r?.errorCode||'Host request failed');return r;}
const isTransientReadError=e=>e?.message==='读取身份校验失败(目标 identity 不一致)';
let configQueue=Promise.resolve();
function withConfigLock(fn){const work=configQueue.then(fn);configQueue=work.catch(()=>{});return work;}
async function readConfigUnlocked(){
 for(let attempt=0;attempt<3;attempt++){
  const r=await cindy.library({op:'read',path:'settings.json'});
  if(r.ok)return JSON.parse(r.content);
  if(r.errorCode==='NOT_FOUND')return {};
  const error=Error(r.message||'Library unavailable');
  if(!isTransientReadError(error)||attempt===2)throw error;
 }
}
function config(){return withConfigLock(readConfigUnlocked);}
async function saveConfig(x){await checked(cindy.library({op:'write',path:'settings.json',content:JSON.stringify(x)}));}
function updateConfig(change){return withConfigLock(async()=>{const c=await readConfigUnlocked();const next=await change(c);await saveConfig(next);return next;});}
async function recordBatchError(j,e){
 if(isTransientReadError(e)||e.evaluationUnavailable){
  j.readRetryCount=(j.readRetryCount||0)+1;j.retryAt=Date.now()+Math.min(60000,5000*2**Math.min(j.readRetryCount-1,4));
  j.phase='recovering';j.message=e.evaluationUnavailable?e.message:'进度读取暂时冲突，正在自动恢复；已有作答和成绩保留。';
 }else if((e.coordinatorQuotaRetryable||isCoordinatorRouteOrQuotaError(e))&&(j.coordinatorQuotaRetries||0)<8){
  j.coordinatorQuotaRetries=(j.coordinatorQuotaRetries||0)+1;
  j.retryAt=Date.now()+Math.min(300000,15000*2**Math.min(j.coordinatorQuotaRetries-1,4));
  j.phase='recovering';j.message='主任务当前账号或路由暂时受限，将自动重试恢复；已有作答和成绩保留。';
 }else {j.phase='blocked';j.message=e.message;}
 await saveBatch(j);
}
async function evaluationPreflight(){try{await node('preflight');}catch(e){e.evaluationUnavailable=true;e.message=e.message.replace('尚未开始模型作答。','已有作答和成绩保留。');throw e;}}
async function recoverLegacyRun(j,item){
 if(item.hostRun||!item.task)return;
 if(!cindy.tasks.listRuns)throw Error('无法核对主任务执行回执');
 let after;const runs=[],seen=new Set();
 do{const page=await cindy.tasks.listRuns({taskId:item.task.taskId,...(after?{after}:{})});
  if(!Array.isArray(page.items))throw Error('无法核对主任务执行回执');
  runs.push(...page.items);after=page.nextCursor;
  if(after&&seen.has(after))throw Error('主任务回执分页未完成');if(after)seen.add(after);
 }while(after);
 if(runs.length>1||runs.some(r=>r.taskId!==item.task.taskId))throw Error('执行回执与任务不匹配');
 if(runs.length){item.hostRun=runs[0];await saveBatch(j);}
}
async function readyConfig(){const c=await config();if(c.root)return c;const saved=await updateConfig(c=>c.root||c.profile?c:{...c,profile:crypto.randomUUID()});if(saved.root)return saved;const r=await checked(cindy.node.request({method:'defaults',params:{profile:saved.profile},timeoutMs:30000}));return {...saved,root:r.result.root,automaticRoot:true};}
async function node(method,args={},callId,downloadTokens){
 const c=await readyConfig();
 if(method==='export'){let locale='en';try{const context=await cindy.request({kind:'app-context'});if(context?.context?.locale==='zh-CN')locale='zh-CN';}catch{}args={...args,locale};}
 const request=async(method,args)=>{const r=await checked(cindy.node.request({method,params:{...args,root:c.root,bank:c.bank,importedBanks:c.importedBanks||[]},...(callId?{callId}:{}),...(downloadTokens?{downloadTokens}:{}),timeoutMs:120000,maxTotalMs:900000}));return r.result;};
 if(method==='calibrate'){
  const {checkId}=await request('calibrate_begin',args);
  for(let step=0;step<3;step++)await request('calibrate_step',{checkId,step});
  return request('calibrate_finish',{checkId});
 }
 return request(method,args);}
const DEFAULT_INDEX='https://github.com/makecindy/eval-bank/releases/download/cindy-eval-v4-20261212/index.json';
const DEFAULT_BANK_DESCRIPTION='跨平台，数值优化与根因修复，独立验收';
const DEFAULT_BANK_NOTE='每题 1 分：数值题从现行基线到目标连续计分，其中真实负载优化题的目标是测得的物理或信息下限；根因题按考核点完成度计分；正确性门禁不过记 0 分。';
const defaultCatalog=fetch('bank/catalog.json').then(r=>{if(!r.ok)throw Error('Default catalog unavailable');return r.json();});
// Further official banks, each pinned to its own Release index (see node/online.cjs PINNED_INDICES).
const officialCatalog=fetch('bank/official.json').then(r=>r.ok?r.json():[]).then(list=>(Array.isArray(list)?list:[]).filter(b=>b&&typeof b.id==='string'&&/^[\w.-]{1,64}$/.test(b.id)&&typeof b.name==='string'&&typeof b.indexUrl==='string'&&Array.isArray(b.questions)&&b.questions.every(q=>q&&typeof q.key==='string'&&!q.key.includes(':')))).catch(()=>[]);
// Index a default-catalog key comes from: an official bank's own index, otherwise the configured source.
async function questionSource(key,c){const b=(await officialCatalog).find(b=>b.questions.some(q=>q.key===key));return b?b.indexUrl:(c.indexUrl||DEFAULT_INDEX);}
function expectedFor(url,expectedIndexId,expectedIndexIds){const id=expectedIndexIds&&typeof expectedIndexIds==='object'&&Object.hasOwn(expectedIndexIds,url)?expectedIndexIds[url]:expectedIndexId;return typeof id==='string'&&id?id:undefined;}
function progress(message){channel.postMessage({type:'progress',message});}
let downloadCancelled=false,downloadBusy=false,activeDownload=null,activeInstall=null;
let regradeBusy=false,regradeCancelled=false,regradeState=null;
// Held for the whole storage prune so regrades, new batches and deletions cannot race snapshot removal.
let storageBusy=false;
async function cancelPreparation(){
 downloadCancelled=true;
 const download=activeDownload,install=activeInstall;
 const results=await Promise.allSettled([
  download?checked(Promise.resolve().then(()=>cindy.downloads.cancel({id:download}))):undefined,
  install?node('online_cancel',{operationId:install}):undefined
 ]);
 const failed=results.find(r=>r.status==='rejected');if(failed)throw failed.reason;
}
async function inspectQuestions(args,callId){
 if(downloadBusy)throw Error('题库正在准备，请稍候');
 downloadBusy=true;try{return await node('online_inspect',args,callId);}finally{downloadBusy=false;}
}
async function isCachedQuestionHealthy(indexId,question){
 let opId;
 try{
  opId=(await node('online_begin')).operationId;
  if(typeof opId!=='string')return false;
  let current;
  do{current=await node('online_step',{indexId,question,operationId:opId,requireHostDownloads:true});}while(!current.done&&current.phase==='cached');
  return !!current.done;
 }catch{return false;}
 finally{if(opId)await node('online_cancel',{operationId:opId}).catch(()=>{});}
}
async function installQuestion(args,fromLaunch=false,allowDownload=true){
 if(fromLaunch&&launchCancelled)throw Error('已停止准备。');
 if(downloadBusy)throw Error('题库正在准备，请稍候');
 downloadBusy=true;if(!fromLaunch)downloadCancelled=false;
 try{
 activeInstall=(await node('online_begin')).operationId;
 if(typeof activeInstall!=='string')throw Error('Install cancellation unavailable');
 let current;
 do{if(downloadCancelled)throw Error('下载已取消');current=await node('online_step',{...args,operationId:activeInstall,requireHostDownloads:true});}while(!current.done&&current.phase==='cached');
 if(!current.done){
 // Host downloads may outlive the Node process. Finish this cache probe first.
 await node('online_cancel',{operationId:activeInstall});activeInstall=null;
 if(!allowDownload)throw Error('检测到题库需要下载或修复，请重试以确认下载体积。');
 if(!cindy.downloads?.start)throw Error('请更新 Cindy 开发版以使用题库下载');
 const plan=await node('online_plan',args),downloadTokens={};
 for(const a of plan.artifacts){
  if(downloadCancelled)throw Error('下载已取消');
  activeDownload='bank-'+a.sha256;
  const r=await checked(cindy.downloads.start({id:activeDownload,url:a.url,sha256:a.sha256,bytes:a.bytes}));
  if(typeof r.token!=='string')throw Error('请更新 Cindy 以使用受管下载');
  downloadTokens['artifact_'+a.sha256]=r.token;
 }
 if(downloadCancelled)throw Error('下载已取消');
 activeInstall=(await node('online_begin')).operationId;
 if(typeof activeInstall!=='string')throw Error('Install cancellation unavailable');
 channel.postMessage({type:'download-progress',phase:'unpacking'});
 do{if(downloadCancelled)throw Error('下载已取消');current=await node('online_step',{...args,operationId:activeInstall,requireHostDownloads:true},undefined,downloadTokens);}while(!current.done);
 }
 const result=current.result;
 // Successful atomic publication is final even if cancellation arrives late.
 channel.postMessage({type:'download-progress',phase:'ready'});
 return result;
 }catch(e){channel.postMessage({type:'download-progress',phase:downloadCancelled?'cancelled':'failed'});throw e;}
 finally{try{if(activeInstall)await node('online_cancel',{operationId:activeInstall});}catch{/* Cleanup cannot replace the installation outcome. */}finally{downloadBusy=false;activeDownload=null;activeInstall=null;}}
}
async function resolveQuestions(wanted,fromLaunch=false,expectedIndexId,allowDownload=true,expectedIndexIds){
 const c=await readyConfig(),available=(await node('bank')).questions,resolved=[],remotes=new Map();
 for(const key of wanted){
  if(fromLaunch&&launchCancelled)throw Error('已停止准备。');
  const matches=available.filter(q=>q.key===key||(!key.includes(':')&&q.key.startsWith('online:')&&q.key.endsWith(':'+key)));
  const identities=new Set(matches.map(q=>q.distributionHash));
  if(key.includes(':')&&matches.length&&identities.size===1&&matches.every(q=>q.key===key)){resolved.push(matches[0].key);continue;}
  if(key.includes(':'))throw Error('所选题库版本不可用，请重新选择题库。');

  const url=await questionSource(key,c);let remote=remotes.get(url);
  if(!remote){progress('正在准备默认题库…');const expected=expectedFor(url,expectedIndexId,expectedIndexIds);remote=await inspectQuestions({url,...(expected?{expectedSha256:expected}:{})});remotes.set(url,remote);}
  if(fromLaunch&&launchCancelled)throw Error('已停止准备。');
  progress('正在下载并校验：'+key);
  const installed=await installQuestion({indexId:remote.indexId,question:key},fromLaunch,allowDownload);
  const after=(await node('bank')).questions,q=after.find(q=>q.key==='online:'+installed.bank.split(/[\\/]/).pop()+':'+installed.key);
  if(!q)throw Error('下载的题目不可用，请检查题库后重试。');resolved.push(q.key);
 }
 return resolved;
}
const stripAcpPrefix=s=>typeof s==='string'?s.replace(/^(?:_root__|_ns__[^_]+__)/,''):s;
function formatAcpProvider(providerId){const parts=String(providerId||'').split(':');if(parts.length<3)return providerId;const plugin=stripAcpPrefix(parts[1]),engine=parts.slice(2).join(':');return plugin?plugin+' / '+engine:engine;}
const validAgentDeviceId=v=>typeof v==='string'&&/^[A-Za-z0-9_.:-]{1,128}$/.test(v)&&v!=='local';
const defaultLocationLabel=id=>typeof id==='string'&&id.startsWith('share:')?'共享来源':'远程电脑';
const sameModelIdentity=(a,b)=>a.harness===b.harness&&a.provider===b.provider&&a.model===b.model&&(a.agentDeviceId||null)===(b.agentDeviceId||null);
// Cindy's picker returns one route. A smart route also names the source it picks right now; a batch pins that source.
function pickedRoute(route,allowRemote=false){
 if(!route||typeof route!=='object'||Array.isArray(route))throw Error('未获取到有效模型配置');
 if(route.agentDeviceId!==undefined){
  if(!allowRemote)throw Error('当前 Cindy 版本不支持共享或远程模型来源，请升级 Cindy 后重试，或选择本机来源。');
  if(!validAgentDeviceId(route.agentDeviceId))throw Error('未获取到有效模型配置');
 }
 if(typeof route.providerId!=='string'||!route.providerId||typeof route.model!=='string'||!route.model.trim())throw Error('未获取到有效模型配置');
 return route;
}
function normalizePickedAcpModel(route,allowRemote=false,locationName=null){
 pickedRoute(route,allowRemote);
 if(route.agentKind!=='acp')throw Error('内置模型已自动显示在列表中；此入口用于添加本机 ACP 插件执行引擎模型。');
 if(!route.providerId.startsWith('acp-plugin:'))throw Error('插件引擎模型配置无效，请重新选择。');
 const effort=typeof route.effort==='string'&&route.effort.trim()?route.effort.trim():'default';
 return {model:route.model.trim(),label:route.model.trim(),visible:true,harness:'acp',provider:route.providerId,providerLabel:formatAcpProvider(route.providerId),efforts:[effort],defaultEffort:effort,custom:true,...(route.agentDeviceId?{agentDeviceId:route.agentDeviceId,locationName:locationName||defaultLocationLabel(route.agentDeviceId)}:{})};
}
function mergeCustomModels(list,saved,allowRemote=false,locationMap=null){
 for(const item of saved||[]){
  if(!item||item.harness!=='acp'||typeof item.provider!=='string'||!item.provider.startsWith('acp-plugin:')||typeof item.model!=='string')continue;
  const dev=validAgentDeviceId(item.agentDeviceId)?item.agentDeviceId:undefined;
  if(item.agentDeviceId!==undefined&&(!allowRemote||!dev))continue;
  const efforts=Array.isArray(item.efforts)&&item.efforts.length?[...new Set(item.efforts)]:['default'];
  const locName=dev?(locationMap?.get(dev)||item.locationName||defaultLocationLabel(dev)):undefined;
  const existing=list.find(m=>sameModelIdentity(m,{harness:item.harness,provider:item.provider,model:item.model,agentDeviceId:dev}));
  if(existing){if(locName&&!existing.locationName)existing.locationName=locName;continue;}
  list.push({model:item.model,label:item.label||item.model,visible:true,harness:'acp',provider:item.provider,providerLabel:stripAcpPrefix(item.providerLabel)||formatAcpProvider(item.provider),...(typeof item.harnessName==='string'&&item.harnessName.trim()?{harnessName:item.harnessName.trim()}:{}),efforts,defaultEffort:item.defaultEffort||efforts[0],custom:true,...(dev?{agentDeviceId:dev,locationName:locName}:{})});
 }
 return list;
}
// Display names only; efforts stay as catalog ids everywhere else.
const effortNames=v=>{const o={};if(v&&typeof v==='object'&&!Array.isArray(v))for(const [k,n] of Object.entries(v))if(typeof n==='string'&&n.trim()&&n.length<=24)o[k]=n.trim();return Object.keys(o).length?{effortNames:o}:{};};
function projectAgentModel(m,agentDeviceId,locationName){
 return {model:m.id,label:m.name,visible:m.visible!==false,harness:m.agent,provider:m.providerId,providerLabel:m.providerName,...(typeof m.harnessName==='string'&&m.harnessName.trim()?{harnessName:m.harnessName.trim()}:{}),efforts:m.efforts.length?m.efforts:['default'],defaultEffort:m.defaultEffort,...(m.supportsFastMode===true?{fast:true}:{}),...(m.supportsUltrafastMode===true?{ultrafast:true}:{}),...(typeof m.group==='string'&&m.group?{group:m.group}:{}),...(typeof m.description==='string'&&m.description?{description:m.description}:{}),...effortNames(m.effortDisplayNames),...(agentDeviceId?{agentDeviceId,locationName:locationName||defaultLocationLabel(agentDeviceId)}:{})};
}
async function readCatalog(customModels,{allowRemote=false,extraDeviceIds=[]}={}){
 const r=await fetch('agent-models');
 if(r.status===404)throw Error('当前 Cindy 版本不支持模型目录，请升级后重试。');
 if(!r.ok)throw Error('模型目录暂时不可用，请刷新重试。');
 const data=await r.json();if(!data.ok||!Array.isArray(data.models))throw Error('模型目录暂时不可用，请刷新重试。');
 const list=data.models.map(m=>projectAgentModel(m));
 const locations=Array.isArray(data.locations)?data.locations.filter(l=>l&&validAgentDeviceId(l.agentDeviceId)):[];
 const locationMap=new Map(locations.map(l=>[l.agentDeviceId,typeof l.name==='string'&&l.name.trim()?l.name.trim():defaultLocationLabel(l.agentDeviceId)]));
 if(allowRemote){
  const deviceIds=[...new Set([...locations.map(l=>l.agentDeviceId),...extraDeviceIds.filter(validAgentDeviceId)])];
  if(deviceIds.length){
   const remoteResults=await Promise.allSettled(deviceIds.map(async id=>{
    const res=await fetch('agent-models?agent_device_id='+encodeURIComponent(id));
    if(!res.ok)return [];
    const payload=await res.json();
    if(!payload?.ok||!Array.isArray(payload.models))return [];
    const locName=locationMap.get(id)||defaultLocationLabel(id);
    return payload.models.map(m=>projectAgentModel(m,id,locName));
   }));
   for(const res of remoteResults){
    if(res.status!=='fulfilled')continue;
    for(const entry of res.value)if(!list.some(m=>sameModelIdentity(m,entry)))list.push(entry);
   }
  }
 }
 return {models:mergeCustomModels(list,customModels,allowRemote,locationMap),locationMap,supportsRemoteRoutes:data.supportsRemoteRoutes===true};
}
async function readModels(customModels,options){return (await readCatalog(customModels,options)).models;}
function verifiedConfiguration(x,models,allowRemote=false){
 const dev=x.agentDeviceId!==undefined?x.agentDeviceId:undefined;
 if(dev!==undefined){
  if(!allowRemote)throw Error('当前 Cindy 版本不支持共享或远程模型来源，请升级 Cindy 后重试，或选择本机来源。');
  if(!validAgentDeviceId(dev))throw Error('模型目录已变化，请重新读取并选择');
 }
 const row=models.find(m=>sameModelIdentity(m,{model:x.model,harness:x.harness,provider:x.provider,agentDeviceId:dev})&&m.efforts.includes(x.effort));
 if(!row)throw Error('模型目录已变化，请重新读取并选择');
 if(x.fast==='ultrafast'&&row.ultrafast!==true)throw Error('所选模型不支持 Ultrafast，请调整 Fast 模式后重试');
 if(x.fast===true&&row.fast!==true)throw Error('所选模型不支持 Fast，请关闭 Fast 后重试');
 return {model:row.model,harness:row.harness,provider:row.provider,effort:x.effort,...(dev?{agentDeviceId:dev}:{}),...(x.fast==='ultrafast'?{fast:'ultrafast'}:x.fast===true?{fast:true}:{})};
}
async function taskCapability(){
 if(!cindy.tasks?.create)throw Error('当前 Cindy 不支持普通任务接口，请使用配套开发版。');
 const cap=await cindy.tasks.capabilities();
 if(!cap.operations.includes('getRun'))throw Error('任务接口尚未就绪。');
}
let hostCapabilities=null;
// Host capabilities are fixed for one plugin process; only a successful read is cached.
async function hostCaps(){if(hostCapabilities)return hostCapabilities;if(typeof cindy.tasks?.capabilities!=='function')return {};try{hostCapabilities=await cindy.tasks.capabilities()||null;}catch{return {};}return hostCapabilities||{};}
const hostSupportsOpenTask=caps=>typeof cindy.tasks?.open==='function'&&(!Array.isArray(caps?.operations)||caps.operations.includes('open'));
const hostSupportsSetModel=caps=>typeof cindy.tasks?.setModel==='function'&&Array.isArray(caps?.operations)&&caps.operations.includes('setModel');
const hostSupportsArchivedTeamWorkers=caps=>caps?.teamArchivedWorkers===true;
async function permissionModes(){const c=await hostCaps();return c.teamWorkerPermissions===true&&c.fullAccessWriteRequest===true?['auto','bypassPermissions']:['auto'];}
const batchPermission=j=>j?.permissionMode==='bypassPermissions'?'bypassPermissions':'auto';
function taskRoute(c){return {agentKind:c.harness==='claude-code'?'cc':c.harness,providerId:c.provider,model:c.model,effort:c.harness==='acp'&&c.effort==='default'?'':c.effort,fastMode:c.fast==='ultrafast'?'ultrafast':c.fast===true,...(c.agentDeviceId?{agentDeviceId:c.agentDeviceId}:{})};}
const doneItem=x=>['graded','failed','cancelled','environment_invalid'].includes(x.status);
function jobView(j){
 if(!j)return null;
 const waves=batchWaves(j),lead=j.items[0]?.config,activeItems=j.items.filter(x=>!(x.status==='cancelled'&&x.removedByUser)),countBase=activeItems.length?activeItems:j.items,usage=sumCoordinatorUsage(waves),coordWaves=waves.filter(w=>w.state.coordinator?.taskId);
 const anyLeadWorking=coordWaves.length?coordWaves.some(w=>w.state.leadWorking===true):j.leadWorking===true;
 const anyWaitingForUser=coordWaves.length?coordWaves.some(w=>w.state.waitingForUser===true):j.waitingForUser===true;
 const coordinators=coordWaves.map(w=>{
  const wActive=w.items.filter(x=>!(x.status==='cancelled'&&x.removedByUser));
  const wBase=wActive.length?wActive:w.items;
  const wLead=(wBase[0]||w.items[0])?.config;
  return {taskId:w.state.coordinator.taskId,waveIndex:w.index,title:w.state.coordinator.title||((w.index?'评测主任务（追加） · ':'评测主任务 · ')+wBase.length+' 份作答'),hidden:w.state.coordinator.hidden===true,status:w.state.coordinator.status||'active',leadWorking:w.state.leadWorking===true,waitingForUser:w.state.waitingForUser===true,activeCount:wBase.filter(x=>!doneItem(x)&&!x.cancelRequested).length,totalCount:wBase.length,model:wLead?.model||null};
 });
 const counts={
  graded:countBase.filter(x=>x.status==='graded').length,
  running:countBase.filter(x=>!x.cancelRequested&&['running','queued','grading','awaiting_confirmation','queue_paused'].includes(x.status)).length,
  deferredTiming:countBase.filter(x=>x.deferredTimingGrade&&x.status!=='blocked'&&!doneItem(x)&&!x.cancelRequested).length,
  pending:countBase.filter(x=>!doneItem(x)&&!x.cancelRequested&&!x.deferredTimingGrade&&['pending','completed'].includes(x.status)).length,
  blocked:countBase.filter(x=>x.status==='blocked').length,
  failed:countBase.filter(x=>x.status==='failed').length,
  environmentInvalid:countBase.filter(x=>x.status==='environment_invalid').length,
 };
 return {id:j.id,permissionMode:j.permissionMode||null,permissionPinned:!!j.permissionPinned,capacity:j.capacity,coordinatorUsage:usage,concurrency:j.concurrency??null,canModifyModels:j.mode==='coordinator'&&j.status==='running'&&!j.stopRequestedAt,wavesCount:coordWaves.length,coordinators,coordinatorTaskId:j.coordinator?.taskId,coordinator:j.coordinator?{taskId:j.coordinator.taskId,title:coordWaves.length>1?('评测主任务 · '+countBase.length+' 份作答'):(j.coordinator.title||('评测主任务 · '+countBase.length+' 份作答')),hidden:coordWaves.length?coordWaves.every(w=>w.state.coordinator.hidden===true):j.coordinator.hidden===true,status:j.coordinator.status||'active',permissionMode:j.coordinator.permissionMode||null,leadWorking:anyLeadWorking,waitingForUser:anyWaitingForUser,model:lead?.model||null,effort:lead?.effort||null,harness:lead?.harness||null,provider:lead?.provider||null,...(lead?.agentDeviceId?{agentDeviceId:lead.agentDeviceId}:{}),fast:lead?.fast==='ultrafast'?'ultrafast':lead?.fast===true}:null,currentRunId:j.currentRunId,status:j.status,phase:j.phase||'preparing',total:countBase.length,finished:countBase.filter(doneItem).length,counts,message:j.message||'',items:j.items.map(x=>{
  const execEff=x.result?.executedEffort||(x.observedEffort&&x.observedEffort!=='default'&&x.observedEffort!==x.config.effort?x.observedEffort:null);
  return {question:x.question,model:x.config.model,effort:x.config.effort,...(execEff?{executedEffort:execEff}:{}),harness:x.config.harness,provider:x.config.provider,...(x.config.agentDeviceId?{agentDeviceId:x.config.agentDeviceId}:{}),...(x.config.fast==='ultrafast'?{fast:'ultrafast'}:x.config.fast===true?{fast:true}:{}),...(x.cancelRequested?{cancelRequested:true}:{}),...(x.removedByUser?{removedByUser:true}:{}),...(x.deferredTimingGrade?{deferredTimingGrade:true}:{}),status:x.status,taskId:x.task?.taskId||x.taskId,runId:x.runId,error:x.error,qualityReviewError:x.qualityReviewError,waitReason:x.waitReason,telemetry:x.telemetry,released:x.released,...(x.result?{score:x.result.score??null,scoreExact:x.result.scoreExact??null,...(Array.isArray(x.result.metrics)?{metrics:x.result.metrics}:{}),...(Number.isFinite(x.result.durationSeconds)?{durationSeconds:x.result.durationSeconds}:{}),...(Number.isFinite(x.result.totalTokens)&&x.result.totalTokens>0?{totalTokens:x.result.totalTokens}:{}),...(Number.isFinite(x.result.costUSD)?{costUSD:x.result.costUSD}:{}),...(x.result.interrupted?{interrupted:true,...(Number.isInteger(x.result.interruptionCount)?{interruptionCount:x.result.interruptionCount}:{}),...(Number.isFinite(x.result.interruptedGapSeconds)?{interruptedGapSeconds:x.result.interruptedGapSeconds}:{})}:{}),...(x.result.reason?{reason:x.result.reason}:{})}:{})};
 })};
}
function formatMessageContent(content){
 if(typeof content==='string')return content.trim();
 if(Array.isArray(content))return content.map(b=>typeof b==='string'?b:b?.text||b?.content||(b?.name?`[${b.name}]`:'')).filter(Boolean).join('\n').trim();
 if(content&&typeof content==='object'&&typeof content.text==='string')return content.text.trim();
 return '';
}
async function readRecentCoordinatorMessages(taskId,maxItems=24){
 if(typeof cindy.tasks?.readMessages!=='function')return [];
 let after;const all=[];
 for(let page=0;page<4;page++){
  const res=await cindy.tasks.readMessages({taskId,limit:100,...(after?{after}:{})});
  for(const m of res?.items||[]){
   if(m.role==='tool_result')continue;
   const text=formatMessageContent(m.content);
   if(!text)continue;
   all.push({id:m.id||null,role:m.role||'assistant',text:text.length>600?text.slice(0,600)+'…':text,createdAt:m.createdAt||null});
  }
  if(!res?.nextCursor)break;
  after=res.nextCursor;
 }
 return all.slice(-maxItems);
}
function collectBatchCoordinatorTaskIds(j){
 if(!j||j.mode!=='coordinator')return [];
 const ids=[];
 for(const w of batchWaves(j)){
  const tid=w.state?.coordinator?.taskId;
  if(typeof tid==='string'&&tid&&!ids.includes(tid))ids.push(tid);
 }
 return ids;
}
function withBatchCoordinators(c,j){
 const next={...(c?.batchCoordinators&&typeof c.batchCoordinators==='object'&&!Array.isArray(c.batchCoordinators)?c.batchCoordinators:{})};
 let touched=false;
 const record=b=>{
  if(!b?.id)return;
  const ids=collectBatchCoordinatorTaskIds(b);
  if(!ids.length)return;
  const prev=Array.isArray(next[b.id]?.taskIds)?next[b.id].taskIds:[];
  const merged=[...new Set([...prev,...ids])];
  if(merged.length===prev.length&&merged.every((v,i)=>v===prev[i]))return;
  next[b.id]={taskIds:merged,updatedAt:Date.now()};
  touched=true;
 };
 record(c?.batch);
 record(j);
 if(!touched)return c?.batchCoordinators;
 const entries=Object.entries(next).sort((a,b)=>(b[1]?.updatedAt||0)-(a[1]?.updatedAt||0)).slice(0,64);
 return Object.fromEntries(entries);
}
function runAncestorChain(r,runsById){
 const chain=[];
 const seen=new Set();
 let cur=r;
 while(cur&&typeof cur.runId==='string'&&cur.runId&&!seen.has(cur.runId)&&chain.length<16){
  seen.add(cur.runId);
  chain.push(cur);
  const parentId=typeof cur.regradedFromRunId==='string'&&cur.regradedFromRunId?cur.regradedFromRunId:null;
  if(parentId&&!seen.has(parentId)&&runsById?.has(parentId)){cur=runsById.get(parentId);continue;}
  const originId=typeof cur.originRunId==='string'&&cur.originRunId?cur.originRunId:null;
  if(originId&&!seen.has(originId)&&runsById?.has(originId)){cur=runsById.get(originId);continue;}
  break;
 }
 return chain;
}
function runOriginIds(r,runsById){
 const ids=[];
 const seen=new Set();
 const push=id=>{if(typeof id==='string'&&id&&!seen.has(id)){seen.add(id);ids.push(id);}};
 for(const item of runAncestorChain(r,runsById)){
  push(item.runId);
  if(typeof item.regradedFromRunId==='string'&&item.regradedFromRunId)push(item.regradedFromRunId);
  if(typeof item.originRunId==='string'&&item.originRunId)push(item.originRunId);
 }
 return ids;
}
function findPricedAncestor(r,runsById,updatedResults){
 const chain=runAncestorChain(r,runsById);
 for(let i=1;i<chain.length;i++){
  const anc=chain[i];
  const updated=updatedResults?.get(anc.runId);
  if(updated&&Number.isFinite(updated.costUSD))return updated;
  if(Number.isFinite(anc.costUSD))return anc;
 }
 return null;
}
function buildSourceCostReceipt(src){
 const isEst=src.costBasis==='host-session-estimate'||src.costBasis==='reference-estimate';
 return {
  usage:{
   costUSD:src.costUSD,
   approximate:isEst,
   costBasis:isEst?'reference':'actual',
   ...(Number.isFinite(src.totalTokens)&&src.totalTokens>0?{tokens:src.totalTokens}:{}),
  },
  ...(typeof src.executedEffort==='string'&&src.executedEffort.trim()?{acceptedConfig:{effort:src.executedEffort.trim()}}:{}),
 };
}
function coordinatorTaskIdsForRun(c,r,runsById){
 const ids=[];
 const push=tid=>{if(typeof tid==='string'&&tid&&!ids.includes(tid))ids.push(tid);};
 const chain=runsById?runAncestorChain(r,runsById):(r?[r]:[]);
 const runIds=new Set(runOriginIds(r,runsById));
 const batchIds=[];
 const pushBatch=bid=>{
  if(typeof bid!=='string'||!bid)return;
  if(!batchIds.includes(bid))batchIds.push(bid);
  const base=bid.replace(/-w\d+$/,'');
  if(base&&!batchIds.includes(base))batchIds.push(base);
 };
 for(const item of chain){
  pushBatch(item?.originBatchId);
  pushBatch(item?.regradedFromBatchId);
  pushBatch(item?.batchId);
 }
 const cur=c?.batch;
 if(cur&&cur.mode==='coordinator'){
  const item=Array.isArray(cur.items)?cur.items.find(x=>runIds.has(x.runId)):null;
  if(item){
   const w=batchWaves(cur).find(wv=>wv.id===(item.waveId||null));
   push(w?.state?.coordinator?.taskId);
   for(const tid of collectBatchCoordinatorTaskIds(cur))push(tid);
  }else if(cur.id&&batchIds.includes(cur.id)){
   for(const tid of collectBatchCoordinatorTaskIds(cur))push(tid);
  }
 }
 const map=c?.batchCoordinators;
 if(map&&typeof map==='object'){
  for(const bid of batchIds){
   if(!bid||!Array.isArray(map[bid]?.taskIds))continue;
   for(const tid of map[bid].taskIds)push(tid);
  }
 }
 return ids;
}
function workerMatchesRun(w,r,candidateRunIds){
 const ids=Array.isArray(candidateRunIds)&&candidateRunIds.length?candidateRunIds:[r?.runId];
 if(!w||!ids.some(id=>typeof id==='string'&&id&&w.label===workerLabel(id)))return false;
 if(typeof w.model==='string'&&w.model&&r.model&&w.model!==r.model)return false;
 if(typeof w.providerId==='string'&&w.providerId&&r.provider&&!providerMatches(r.provider,w.providerId))return false;
 if(w.agent_kind&&r.harness&&normAgentKind(w.agent_kind)!==normAgentKind(r.harness))return false;
 return true;
}
const attemptedCostSyncRuns=new Set();
const coordinatorPolledAt=new Map();let coordinatorPollSeq=0;
let costSyncInflight=null;
async function refreshMissingCosts({force=false,callId,runs:providedRuns}={}){
 const hasGetTeam=typeof cindy.tasks?.getTeam==='function';
 if(costSyncInflight){
  if(!force)return costSyncInflight;
  await costSyncInflight.catch(()=>{});
 }
 const work=(async()=>{
  if(force)attemptedCostSyncRuns.clear();
  const c=await readyConfig();
  const runs=Array.isArray(providedRuns)?providedRuns:await node('runs',{},callId);
  const runsById=new Map((runs||[]).filter(r=>typeof r?.runId==='string'&&r.runId).map(r=>[r.runId,r]));
  const missingRuns=(runs||[]).filter(r=>r?.status==='graded'&&typeof r.runId==='string'&&!Number.isFinite(r.costUSD));
  const stampOf=r=>Math.max(Date.parse(r?.gradedAt||'')||0,Date.parse(r?.createdAt||'')||0);
  const candidates=(force?missingRuns:missingRuns.filter(r=>!attemptedCostSyncRuns.has(r.runId)))
   .sort((a,b)=>runAncestorChain(a,runsById).length-runAncestorChain(b,runsById).length||stampOf(b)-stampOf(a));
  const includeArchived=hasGetTeam&&hostSupportsArchivedTeamWorkers(await hostCaps());
  if(!candidates.length){
   return {ok:true,supported:hasGetTeam,supportsArchivedWorkers:includeArchived,checkedRuns:0,updatedCount:0,stillMissingCount:missingRuns.length,checkedCoordinators:0,skippedNoCoordinator:0};
  }
  const byRunCoords=new Map();
  const neededCoordinators=[];
  const maxCoordinators=force?128:48;
  const byRecency=[...candidates].sort((a,b)=>stampOf(b)-stampOf(a));
  let skippedNoCoordinator=0,hasPricedAncestorCandidate=false;
  for(const r of byRecency){
   if(findPricedAncestor(r,runsById)){hasPricedAncestorCandidate=true;continue;}
   if(!hasGetTeam){skippedNoCoordinator++;continue;}
   const tids=coordinatorTaskIdsForRun(c,r,runsById);
   if(!tids.length){skippedNoCoordinator++;continue;}
   byRunCoords.set(r.runId,tids);
   for(const tid of [...tids].sort((a,b)=>(coordinatorPolledAt.get(a)||0)-(coordinatorPolledAt.get(b)||0)))if(!neededCoordinators.includes(tid)&&neededCoordinators.length<maxCoordinators)neededCoordinators.push(tid);
  }
  if(!hasGetTeam&&!hasPricedAncestorCandidate){
   return {ok:true,supported:false,supportsArchivedWorkers:false,checkedRuns:0,updatedCount:0,stillMissingCount:missingRuns.length,checkedCoordinators:0,skippedNoCoordinator:0};
  }
  if(!neededCoordinators.length&&!hasPricedAncestorCandidate){
   return {ok:true,supported:hasGetTeam,supportsArchivedWorkers:includeArchived,checkedRuns:0,updatedCount:0,stillMissingCount:missingRuns.length,checkedCoordinators:0,skippedNoCoordinator};
  }
  const teams=new Map(),queriedCoordinators=new Set();
  for(const tid of neededCoordinators){
   queriedCoordinators.add(tid);
   coordinatorPolledAt.set(tid,++coordinatorPollSeq);
   if(coordinatorPolledAt.size>4000)coordinatorPolledAt.delete(coordinatorPolledAt.keys().next().value);
   try{
    const team=await cindy.tasks.getTeam(includeArchived?{taskId:tid,includeArchived:true}:{taskId:tid});
    if(team?.ok&&Array.isArray(team.workers))teams.set(tid,team);
   }catch{}
  }
  let checkedRuns=0,updatedCount=0;
  const updatedResults=new Map();
  for(const r of candidates){
   const pricedAncestor=findPricedAncestor(r,runsById,updatedResults);
   if(pricedAncestor){
    checkedRuns++;
    attemptedCostSyncRuns.add(r.runId);
    if(attemptedCostSyncRuns.size>2000)attemptedCostSyncRuns.delete(attemptedCostSyncRuns.values().next().value);
    try{
     const updated=await node('reconcile_result',{runId:r.runId,usageOnly:true,receipt:buildSourceCostReceipt(pricedAncestor)},callId);
     if(Number.isFinite(updated?.costUSD)){
      updatedCount++;
      updatedResults.set(r.runId,updated);
     }
    }catch{}
    continue;
   }
   const tids=byRunCoords.get(r.runId);
   if(!tids||!tids.some(tid=>queriedCoordinators.has(tid)))continue;
   checkedRuns++;
   const originIds=runOriginIds(r,runsById);
   let matchedWorker=null;
   for(const tid of tids){
    const team=teams.get(tid);
    if(!team)continue;
    const found=team.workers.find(w=>w.status==='done'&&!workerPending(w)&&workerMatchesRun(w,r,originIds)&&Number.isFinite(w.usage?.costUSD)&&w.usage.costUSD>=0);
    if(found){matchedWorker=found;break;}
   }
   if(matchedWorker||tids.every(tid=>queriedCoordinators.has(tid))){
    attemptedCostSyncRuns.add(r.runId);
    if(attemptedCostSyncRuns.size>2000)attemptedCostSyncRuns.delete(attemptedCostSyncRuns.values().next().value);
   }
   if(!matchedWorker)continue;
   const receipt={
    acceptedAt:matchedWorker.acceptedAt,
    startedAt:matchedWorker.startedAt,
    completedAt:workerTerminalAt(matchedWorker),
    timingBasis:matchedWorker.timingBasis,
    usage:matchedWorker.usage,
    ...(typeof matchedWorker.effort==='string'&&matchedWorker.effort.trim()?{acceptedConfig:{effort:matchedWorker.effort.trim()}}:{}),
   };
   try{
    const updated=await node('reconcile_result',{runId:r.runId,usageOnly:true,receipt},callId);
    if(Number.isFinite(updated?.costUSD)){
     updatedCount++;
     updatedResults.set(r.runId,updated);
    }
   }catch{}
  }
  if(updatedResults.size>0||[...teams.values()].some(t=>Number.isFinite(t?.coordinatorUsage?.costUSD))){
   await updateConfig(cur=>{
    const b=cur.batch;
    if(!b||b.mode!=='coordinator')return cur;
    let changed=false;
    const nextItems=Array.isArray(b.items)?b.items.map(it=>{
     const u=updatedResults.get(it.runId);
     if(!u)return it;
     changed=true;
     return {...it,result:{...(it.result||{}),...u}};
    }):b.items;
    let nextCoordUsage=b.coordinatorUsage;
    const rootTeam=b.coordinator?.taskId?teams.get(b.coordinator.taskId):null;
    if(rootTeam?.coordinatorUsage&&Number.isFinite(rootTeam.coordinatorUsage.costUSD)&&!Number.isFinite(nextCoordUsage?.costUSD)){
     nextCoordUsage=rootTeam.coordinatorUsage;
     changed=true;
    }
    let nextWaves=b.waves;
    if(Array.isArray(b.waves)){
     nextWaves=b.waves.map(wv=>{
      const wt=wv.coordinator?.taskId?teams.get(wv.coordinator.taskId):null;
      if(wt?.coordinatorUsage&&Number.isFinite(wt.coordinatorUsage.costUSD)&&!Number.isFinite(wv.coordinatorUsage?.costUSD)){
       changed=true;
       return {...wv,coordinatorUsage:wt.coordinatorUsage};
      }
      return wv;
     });
    }
    return changed?{...cur,batch:{...b,items:nextItems,coordinatorUsage:nextCoordUsage,...(nextWaves?{waves:nextWaves}:{})}}:cur;
   }).catch(()=>{});
  }
  return {ok:true,supported:true,supportsArchivedWorkers:includeArchived,checkedRuns,updatedCount,stillMissingCount:Math.max(0,missingRuns.length-updatedCount),checkedCoordinators:teams.size,skippedNoCoordinator};
 })();
 costSyncInflight=work;
 const clear=()=>{if(costSyncInflight===work)costSyncInflight=null;};
 work.then(clear,clear);
 return work;
}
async function saveBatch(j){let stopped=false;await updateConfig(c=>{if(c.batch?.id!==j.id)throw Error('评测批次已变化');if(c.batch.stopRequestedAt){j.stopRequestedAt=c.batch.stopRequestedAt;stopped=!['stopping','cancelled'].includes(j.status);}const batchCoordinators=withBatchCoordinators(c,j);return {...c,batch:j,...(batchCoordinators?{batchCoordinators}:{})};});channel.postMessage({type:'job-progress',job:jobView(j)});if(stopped)throw Error('EVAL_STOP_REQUESTED');}
async function assessLegacyCompletion(j,item,run){
 if(run.taskId!==item.task.taskId)throw Error('执行回执与任务不匹配');
 const route=taskRoute(item.config);if(!routeMatches(route,run.acceptedConfig))throw Error('实际执行配置与所选模型不一致，未计分');
 if(!run.execution||!run.completedAt)throw Error('完成回执缺少执行身份，暂不评分');
 await evaluationPreflight();
 j.phase='grading';await saveBatch(j);channel.postMessage({type:'job-progress',job:jobView(j)});
 applyAssessment(item,await node('grade',{runId:item.runId,receipt:{channel:'Cindy task',sessionId:run.taskId,runId:run.runId,completedAt:new Date(run.completedAt).toISOString(),acceptedAt:run.acceptedAt,execution:run.execution,acceptedConfig:run.acceptedConfig,outputMessageId:run.outputMessageId}}));
 if(item.result&&['graded','environment_invalid'].includes(item.result.status))await maybeCleanupWorkspace(item);
 await saveBatch(j);
}
async function coordinatorRuns(taskId){
 let after,count=0,ended=true;const cursors=new Set();
 do{const page=await cindy.tasks.listRuns({taskId,...(after?{after}:{})});
  if(!Array.isArray(page.items))throw Error('无法核对主任务执行回执');
  count+=page.items.length;ended=ended&&page.items.every(terminalRun);after=page.nextCursor;
  if(after&&cursors.has(after))throw Error('主任务回执分页未完成');if(after)cursors.add(after);
 }while(after);
 return {count,ended};
}
async function stopBatch(j){
 if(j.mode!=='coordinator'){
  j.status='stopping';j.phase='stopping';await saveBatch(j);
  let pending=false;for(const item of j.items.filter(x=>!doneItem(x))){
   await recoverLegacyRun(j,item);
   if(item.hostRun){const run=await cindy.tasks.cancel({runId:item.hostRun.runId,requestKey:j.id+':stop:'+item.runId});if(!terminalRun(run)){pending=true;continue;}if(run.status==='completed'){await assessLegacyCompletion(j,item,run);continue;}}
   item.status='cancelled';
   await maybeCleanupWorkspace(item,{allowCancelled:true});
  }
  j.status=pending?'stopping':'cancelled';j.phase=j.status;j.message=pending?'等待任务停止回执；已完成成绩保留。':'评测已停止，已完成成绩保留。';await saveBatch(j);return finishBatchView(j);
 }
 const waves=batchWaves(j),startedWaves=[];
 for(const wave of waves){
  const st=wave.state;
  let unstarted=!st.controlRun&&!st.plan;
  if(!st.controlRun&&st.plan&&st.coordinator?.taskId){
   // A missing local send response is not proof that Host never accepted it.
   const runs=await coordinatorRuns(st.coordinator.taskId),team=await cindy.tasks.getTeam({taskId:st.coordinator.taskId});
   if(!team.ok||!Array.isArray(team.workers))throw Error('无法核对协同状态');
   unstarted=runs.count===0&&!team.leadWorking&&!team.waitingForUser&&team.workers.length===0;
  }
  if(!unstarted&&st.coordinator?.taskId)startedWaves.push(wave);
 }
 if(!startedWaves.length){j.status='cancelled';j.phase='cancelled';j.message='已停止准备，没有派发新的作答。';for(const i of j.items.filter(x=>!doneItem(x)))i.status='cancelled';await saveBatch(j);return finishBatchView(j);}
 j.status='stopping';j.phase='stopping';j.message='正在停止评测，已完成的作答和成绩保留。';await saveBatch(j);
 let allEnded=true,anyPendingRelease=false,anyLeadWorking=false,anyWaiting=false,anyActiveWorkers=false,anyUngraded=false;
 const stopObserved=[];
 for(const wave of startedWaves){
  const st=wave.state;
  let task=await cindy.tasks.get({taskId:st.coordinator.taskId});
  if(!st.stopSent&&task.status!=='archived'){
   try{await coordinatorMessage(j,'用户要求停止本批评测。停止派发新题；通过 Orca 停止本批仍在执行的 Worker，保留已完成结果与文件，并报告停止结果。','stop',wave);st.stopSent=true;await saveBatch(j);}
   catch(e){if(e.code!=='TASK_BUSY')throw e;task=await cindy.tasks.get({taskId:st.coordinator.taskId});if(task.status!=='archived')throw e;}
  }
  let ended=false;
  if(st.stopSent)ended=terminalRun(await cindy.tasks.getRun({runId:st.controlRun.runId}));
  else if(task.status==='archived'){
   // An archived task cannot accept stop input. Observe all accepted receipts,
   // including a start whose response was lost; never replay start to discover it.
   const runs=await coordinatorRuns(st.coordinator.taskId);ended=runs.ended&&runs.count>0;
  }
  const team=await cindy.tasks.getTeam({taskId:st.coordinator.taskId});
  if(!team.ok)throw Error('无法核对协同状态');
  stopObserved.push({wave,team,ended,activeCount:team.workers.filter(workerPending).length});
 }
 const totalStopActive=stopObserved.reduce((n,o)=>n+o.activeCount,0);
 for(const {wave,team,ended,activeCount} of stopObserved){
  await settleWorkers(j,team,wave,{otherActiveWorkers:totalStopActive});
  if(wave.items.some(item=>!doneItem(item)&&!item.cancelRequested&&!item.deferredTimingGrade&&team.workers.some(w=>w.label===workerLabel(item.runId)&&w.status==='done'&&workerCompletedAt(w)&&!workerPending(w))))anyUngraded=true;
  if(!ended)allEnded=false;
  if(pendingWorkerRelease({items:wave.items},team))anyPendingRelease=true;
  if(team.leadWorking)anyLeadWorking=true;
  if(team.waitingForUser)anyWaiting=true;
  if(activeCount>0)anyActiveWorkers=true;
 }
 if(!anyActiveWorkers)await gradeDeferredTimingItems(j);
 const anyDeferredPending=j.items.some(item=>item.deferredTimingGrade&&!doneItem(item)&&!item.cancelRequested);
 if(anyUngraded||j.items.some(item=>!item.cancelRequested&&hasUngradedSubmission(item)&&(!item.deferredTimingGrade||item.status==='blocked'))){j.phase='blocked';j.message='已停止派发，已交卷作答的评分尚未完成；文件保留，请处理评分错误后重试。';await saveBatch(j);return finishBatchView(j);}
 if(allEnded&&!anyPendingRelease&&!anyLeadWorking&&!anyWaiting&&!anyActiveWorkers&&!anyDeferredPending){j.status='cancelled';j.phase='cancelled';j.message='评测已停止，已完成成绩保留。';for(const item of j.items.filter(x=>!doneItem(x)))item.status='cancelled';clearTerminalResidue(j,waves);}
 else if(anyDeferredPending&&anyActiveWorkers)j.message='等待运行中作答结束；已有已交卷的计时题将在本机空闲后自动完成评分。';
 else j.message='等待主任务停止回执；未确认前不会开始新批次。';
 await saveBatch(j);return finishBatchView(j);
}
let advancing=null,batchWork=Promise.resolve();
function withBatchWork(fn){
 const work=batchWork.then(fn,fn);
 batchWork=work;
 return work;
}
function advanceBatch({afterCurrent=false}={}){
 if(!afterCurrent&&advancing&&advancing===batchWork)return advancing;
 const work=withBatchWork(advanceBatchOnce);
 advancing=work;
 const clear=()=>{if(advancing===work)advancing=null;};
 work.then(clear,clear);
 return work;
}
async function advanceBatchOnce(){
 const j=(await config()).batch;
 const recoverableBlocked=j?.mode==='coordinator'&&j.status==='needs_attention'&&j.items?.some(x=>(x.released&&x.status==='blocked'||x.deferredTimingGrade)&&hasUngradedSubmission(x));
 if(recoverableBlocked){j.status='running';j.phase='coordinating';await saveBatch(j);}
 if(!j||(!['running','stopping'].includes(j.status)&&!(j.mode==='coordinator'&&j.status==='completed'&&!j.qualityVersion)))return jobView(j);
 if(j.mode==='coordinator'){
  if(j.phase==='recovering'&&j.status!=='stopping'&&Date.now()<(j.retryAt||0))return jobView(j);
  if(j.phase==='blocked'&&j.status!=='stopping')return jobView(j);
  return advanceCoordinator(j);
 }
 if(j.stopRequestedAt)return stopBatch(j);
 if(j.phase==='recovering'&&Date.now()<(j.retryAt||0))return jobView(j);
 const item=j.items.find(x=>!doneItem(x));if(!item){j.status='completed';await saveBatch(j);return finishBatchView(j);}
 try{
  // Unpublished single-task batches may settle existing work, but never dispatch more.
  await recoverLegacyRun(j,item);
  if(!item.task||!item.hostRun)return jobView(j);
  const run=await cindy.tasks.getRun({runId:item.hostRun.runId});
  if(run.taskId!==item.task.taskId)throw Error('执行回执与任务不匹配');
  const route=taskRoute(item.config);if(!routeMatches(route,run.acceptedConfig))throw Error('实际执行配置与所选模型不一致，未计分');
  item.status=run.status;j.phase=run.status==='running'?'answering':run.status==='queued'?'queued':run.status==='reconciling'?'reconciling':'preparing';
  if(run.status==='completed'){
   await assessLegacyCompletion(j,item,run);
  }else if(['failed','cancelled','interrupted'].includes(run.status)){item.status=run.status==='cancelled'?'cancelled':'failed';item.error=run.error||'任务结束但未完成交卷，未计分';}
  else if(run.status==='reconciling'){item.error='宿主正在核对执行结果；不会重复发送，也不会计为零分。';}
  j.message=item.error||'';
  if(j.items.every(doneItem))j.status='completed';
  delete j.retryAt;delete j.readRetryCount;delete j.coordinatorQuotaRetries;await saveBatch(j);
 }catch(e){if(e.message==='EVAL_STOP_REQUESTED')return stopBatch(j);await recordBatchError(j,e);}
 return finishBatchView(j);
}
let authorChecking=false;
// Catalog entries of one index, resolved against its most recently verified cached version.
async function indexCatalog(entries,url,bank){
 let current=[],error;
 try{current=(await node('online_cached',{url})).questions||[];}catch(e){error=e.message;}
 const questions=entries.map(d=>{
  const baseEntry={key:d.key,title:d.title,revision:d.revision};
  const cachedVersion=current.find(q=>q.key===d.key);
  const pinnedVersion=!cachedVersion&&url===DEFAULT_INDEX&&d.installedKey&&d.releaseHash&&d.distributionHash?{questionId:d.key.split('@')[0],releaseHash:d.releaseHash,distributionHash:d.distributionHash,...(d.candidateSha256?{candidateSha256:d.candidateSha256}:{}),installedKey:d.installedKey}:undefined;
  const version=cachedVersion||pinnedVersion;
  const installed=version&&bank.questions.find(q=>q.key===version.installedKey);
  const candidateSha256=version?.candidateSha256||(url===DEFAULT_INDEX?d.candidateSha256:undefined)||installed?.candidateSha256;
  const sourceKeys=bank.questions.filter(q=>q.questionId===(version?.questionId||d.key.split('@')[0])&&(q.key===installed?.key||q.sourceIndexUrl===url)).map(q=>q.sourceKey).filter(Boolean);
  return {...baseEntry,...(version||{}),...(candidateSha256?{candidateSha256}:{}),sourceKeys:[...new Set(sourceKeys)],key:d.key,installedKey:installed?.key,unresolved:!version,cached:!!cachedVersion};
 });
 return {questions,error};
}
async function questionCatalog(){
 const bank=await node('bank'),c=await config();
 const main=await indexCatalog(await defaultCatalog,c.indexUrl||DEFAULT_INDEX,bank),defaults=main.questions;
 const official=[];
 for(const b of await officialCatalog){const r=await indexCatalog(b.questions,b.indexUrl,bank);official.push({id:'official:'+b.id,name:b.name,description:b.description,note:b.note,indexUrl:b.indexUrl,error:r.error,questions:r.questions});}
 const listed=[...defaults,...official.flatMap(b=>b.questions)];
 return {...bank,catalogError:main.error,availableQuestions:[...listed,...bank.questions],questions:[...listed,...bank.questions],defaults,official};
}
async function createAuthor(a){
 let task;
 try{task=await cindy.tasks.create(a.pendingCreate);}catch(e){
  // Only these Host codes prove rejection before a create receipt/session.
  // Permission, storage and transport failures may follow acceptance: retain identity.
  if(['INVALID_REQUEST','ROUTE_UNAVAILABLE'].includes(e.code)){
   const failed={...a,status:'failed',error:'出题请求未被受理，请检查任务配置和插件权限后重新创建。'};delete failed.pendingCreate;
   await updateConfig(c=>({...c,author:failed}));throw Error(failed.error);
  }
  throw e;
 }
 const author={...a,taskId:task.taskId,status:'sending',handoff:{ready:false},permissionPending:task.permissionMode==='plan',pendingSend:{taskId:task.taskId,requestKey:'author-send:'+a.id+':'+a.revision,expectedRevision:task.revision}};
 delete author.pendingCreate;
 await updateConfig(c=>({...c,author}));
 return sendAuthor(author);
}
async function sendAuthor(a){
 if(a.handoff&&!a.handoff.ready){
  const task=await cindy.tasks.get({taskId:a.taskId});
  const prepared=await node('author_stage',{id:a.id,revision:a.revision,taskId:a.taskId,workspace:task.workingDir});
  const text=a.forkFromQuestion
   ?'仅处理 '+JSON.stringify(prepared.directory)+' 中已派生复制的题包文件与 AUTHOR_TASK.md，按优化目标修改题面、评分器或对照组。题目 id 必须保持为 '+JSON.stringify(a.id)+'，revision 必须保持为 '+JSON.stringify(a.revision)+'，不要修改 sources.private.json 和 AUTHOR_TASK.md。完成后报告改动，由插件导回草稿并独立校准，无需调用 calibrate_question。不运行待测模型，不把聊天私密数据放进公开候选题。'
   :'仅处理 '+JSON.stringify(prepared.directory)+' 中用户选定的记录，按 AUTHOR_TASK.md 创建题包。题目 id 必须为 '+JSON.stringify(a.id)+'，revision 必须为 '+JSON.stringify(a.revision)+'。完成后报告，由插件导回草稿并独立校准，无需调用 calibrate_question。不运行待测模型，不把聊天私密数据放进公开候选题。';
  a={...a,handoff:{ready:true},pendingSend:{...a.pendingSend,text}};
  await updateConfig(c=>({...c,author:a}));
 }
 if(a.permissionPending){
  try{
  let task=await cindy.tasks.get({taskId:a.taskId});
  if(task.permissionMode==='plan'){
   if(!cindy.tasks.requestWriteAccess)throw Error('请更新 Cindy 以使用页面内授权');
   const access=await cindy.tasks.requestWriteAccess({taskId:a.taskId,mode:'auto'});
   if(!access.granted)throw Error('出题草稿已保存。请在插件详情允许修改文件后继续出题。');
   task=access.task;
  }
  a={...a,error:null,permissionPending:false,pendingSend:{...a.pendingSend,expectedRevision:task.revision}};
  await updateConfig(c=>({...c,author:a}));
  }catch(e){await updateConfig(c=>({...c,author:{...a,error:e.message}}));throw e;}
 }
 let run;
 try{run=await cindy.tasks.send(a.pendingSend);}catch(e){
  // These host errors occur before a send receipt exists. Unknown transport
  // failures retain the exact pending request for idempotent reconciliation.
  if(['REVISION_CONFLICT','TASK_BUSY'].includes(e.code)){
   const saved={...a,status:'failed',error:'出题请求未被受理，请检查任务配置和插件权限后重新创建。'};delete saved.pendingSend;delete saved.pendingRecollect;
   await updateConfig(c=>({...c,author:saved}));throw Error(saved.error);
  }
  throw e;
 }
 const saved={...a,runId:run.runId,status:run.status};delete saved.pendingSend;
 await updateConfig(c=>({...c,author:saved}));return {taskId:a.taskId,status:run.status};
}
async function collectAuthor(a,run){
 if(!a.handoff)return;
 run=run||await cindy.tasks.getRun({runId:a.runId});
 if(run.status!=='completed')throw Error('出题任务尚未完成，暂不能导回或校准。');
 const task=await cindy.tasks.get({taskId:a.taskId});
 await node('author_collect',{id:a.id,revision:a.revision,taskId:a.taskId,workspace:task.workingDir,...(a.pendingRecollect?{force:true}:{})});
}
function formatCalibrationAutoFixPrompt(a,preparedDir){
 const results=Array.isArray(a?.calibration?.results)?a.calibration.results:[];
 const lines=[];
 for(const r of results){
  const parts=[`- ${r.name}: status=${r.status}`,r.scoreExact!=null?`score=${r.scoreExact}`:null];
  if(Array.isArray(r.failedItems)&&r.failedItems.length)parts.push('failedItems='+r.failedItems.join(', '));
  if(Array.isArray(r.metrics)&&r.metrics.length)parts.push('metrics='+r.metrics.map(m=>`${m.id}=${m.value}(gate=${m.gatePassed})`).join(', '));
  if(r.reason)parts.push('reason='+r.reason);
  lines.push(parts.filter(Boolean).join(' | '));
 }
 const diag=lines.length?lines.join('\n'):(a?.error?'导回或结构校验失败：'+a.error:'校准未通过');
 return `上次生成的题包独立校验未通过。请在原出题目录 ${JSON.stringify(preparedDir)} 内直接定位并修复问题：\n\n${diag}\n\n要求：\n1. 保持 question.json 的 id=${JSON.stringify(a.id)} 与 revision=${JSON.stringify(a.revision)} 不变，不要修改 sources.private.json 和 AUTHOR_TASK.md。\n2. 确保存在完整的 question.json、candidate/、reference/、author/grade.py、author/editable.json、controls/incomplete/（仅常规文件与目录，不得含符号链接）。\n3. 本地运行 author/grade.py 分别验证 candidate、reference 与 controls/incomplete：布尔题要求 reference 得满分且 candidate 与 controls/incomplete 均非满分；数值 metric 题要求 reference 全部通过门禁、得分 >= 0.5 且严格高于 candidate 与 controls/incomplete。\n4. 验证通过后简述修复内容并结束本轮，插件会自动重新导回草稿并执行独立校准重试（无需手动调用 calibrate_question）。`;
}
function calibrationState(result){return {calibration:result,status:result?.ok===true?'calibrated':'failed',error:result?.ok===true?null:'校准未通过，请检查校准报告并修正草稿后重试。'};}
async function checkAuthor(){
 if(authorChecking||authorStarting)return;const a=(await config()).author;if(authorChecking||authorStarting||!a||!a.runId||['calibrated','failed'].includes(a.status))return;
 authorChecking=true;try{const r=await cindy.tasks.getRun({runId:a.runId});delete a.error;a.status=r.status;if(r.status==='completed'){await collectAuthor(a,r);if(a.pendingRecollect){delete a.pendingRecollect;await updateConfig(c=>{if(!c.author||c.author.id!==a.id||c.author.revision!==a.revision)return c;const next={...c.author};delete next.pendingRecollect;return {...c,author:next};});}const cal=await node('calibrate',{id:a.id,revision:a.revision,...(a.retryFrom?{retryFrom:a.retryFrom}:{})});delete a.retryFrom;Object.assign(a,calibrationState(cal));notifyCalibrationRoutineEvent(a.id,a.revision,cal);}else if(['failed','cancelled','interrupted'].includes(r.status))a.status='failed';await updateConfig(c=>({...c,author:a}));}catch(e){await updateConfig(c=>({...c,author:{...a,...(a.status==='completed'?{status:'failed'}:{}),error:e.message}}));}finally{authorChecking=false;}
}
function buildAuthorStatus(c,caps){
 const a=c.author;if(!a)return null;
 const canOpenTask=!!(a.taskId&&hostSupportsOpenTask(caps));
 const canAllowWrite=!!(a.permissionPending&&a.pendingSend);
 const canAutoFix=!!(a.taskId&&a.handoff?.ready&&!a.pendingSend&&!a.pendingCreate&&a.status==='failed'&&(a.calibration?.ok===false||Boolean(a.error)));
 return {
  id:a.id,
  revision:a.revision,
  name:(c.draftNames||{})[a.id]||a.name||null,
  taskId:a.taskId||null,
  forkFromQuestion:a.forkFromQuestion||null,
  modelLabel:a.modelLabel||null,
  checkId:a.retryFrom||a.calibration?.checkId,
  canRetry:!!(a.retryFrom||a.calibration?.ok===false),
  canEnd:['failed','completed','calibrated'].includes(a.status),
  status:a.status,
  error:a.error,
  canResume:!!(a.status==='drafting'||a.pendingCreate||a.pendingSend),
  permissionPending:a.permissionPending===true,
  canAllowWrite,
  canOpenTask,
  canAutoFix,
  fixAttempt:a.fixAttempt||0,
  calibration:a.calibration||null,
  targetSuiteId:a.targetSuiteId||null,
  targetSuiteName:a.targetSuiteName||null,
 };
}
function nextForkRevision(baseId,currentRev,usedKeys,history){
 const used=new Set(usedKeys||[]);
 for(const h of history||[])if(h?.id===baseId&&h?.revision)used.add(baseId+'@'+h.revision);
 const m=/^v(\d+)$/i.exec(String(currentRev||'').trim());
 if(m){
  let n=Number(m[1])+1;
  while(used.has(`${baseId}@v${n}`)&&n<999)n++;
  return 'v'+n;
 }
 for(let n=2;n<999;n++){
  const cand=(currentRev?currentRev+'-r':'v')+n;
  if(!used.has(baseId+'@'+cand))return cand;
 }
 return 'v-'+crypto.randomUUID().slice(0,8);
}
function parseOnlineReleaseTag(url){
 if(typeof url!=='string')return '';
 const m=/\/releases\/download\/([^/]+)\/[^/]+$/.exec(url);
 return m?m[1]:'';
}
function describeOnlineSuite(suite,url){
 const tag=parseOnlineReleaseTag(url),raw=tag||String(suite||'');
 let m=/^cindy-eval-v(\d+)-(\d{4})(\d{2})(\d{2})$/.exec(raw);
 if(m){
  const versionLabel='v'+m[1],dateLabel=`${m[2]}-${m[3]}-${m[4]}`;
  return {versionLabel,dateLabel,fallbackName:'',sortMajor:Number(m[1]),sortDate:Number(m[2]+m[3]+m[4]),name:`Cindy 实战题库 ${versionLabel} (${dateLabel} · 历史)`};
 }
 m=/^cindy-eval-([a-z0-9-]+)-v(\d+)-(\d{4})(\d{2})(\d{2})$/.exec(raw);
 if(m){
  const versionLabel=`${m[1]}-v${m[2]}`,dateLabel=`${m[3]}-${m[4]}-${m[5]}`;
  return {versionLabel,dateLabel,fallbackName:'',sortMajor:Number(m[2]),sortDate:Number(m[3]+m[4]+m[5]),name:`Cindy 实战题库 ${versionLabel} (${dateLabel} · 历史)`};
 }
 m=/^eval-bank-(\d{4})(\d{2})(\d{2})$/.exec(raw);
 if(m){
  const dateLabel=`${m[1]}-${m[2]}-${m[3]}`;
  return {versionLabel:'v1',dateLabel,fallbackName:'',sortMajor:1,sortDate:Number(m[1]+m[2]+m[3]),name:`Cindy 实战题库 v1 (${dateLabel} · 历史)`};
 }
 const fallbackName=String(suite||tag||'').trim();
 return {versionLabel:'',dateLabel:'',fallbackName,sortMajor:0,sortDate:0,name:`${fallbackName||'在线题库'} (历史)`};
}
const suiteQuestionSig=q=>JSON.stringify([q.questionId||questionBaseId(q.key),q.revision||'',q.releaseHash||'',q.distributionHash||'']);
function buildHistoricalBanks(bank,c,runs){
 const activeUrls=new Set([c.indexUrl||DEFAULT_INDEX,...(bank.official||[]).map(b=>b.indexUrl)].filter(Boolean));
 const installedOnline=new Map();
 for(const q of bank.questions||[])if(typeof q?.key==='string'&&q.key.startsWith('online:')&&!installedOnline.has(q.key))installedOnline.set(q.key,q);
 const coveredSources=new Set([...(bank.defaults||[]),...(bank.official||[]).flatMap(b=>b.questions||[])].flatMap(q=>q.sourceKeys||[q.sourceKey]).filter(Boolean));
 const suites=[],seenSignatures=new Set(),seenIds=new Set();
 for(const s of Array.isArray(bank.onlineSuites)?bank.onlineSuites:[]){
  if(!s||typeof s.indexId!=='string'||!Array.isArray(s.questions)||!s.questions.length)continue;
  if(s.url&&activeUrls.has(s.url))continue;
  const sig=(s.url||'')+'|'+s.questions.map(suiteQuestionSig).join(',');
  if(seenSignatures.has(sig))continue;
  seenSignatures.add(sig);
  const questions=s.questions.map(q=>{
   const installed=installedOnline.get(q.installedKey);
   const sourceKeys=[...new Set([installed?.sourceKey,q.expectedSourceKey].filter(Boolean))];
   for(const sk of sourceKeys)coveredSources.add(sk);
   return {key:q.key,questionId:q.questionId||questionBaseId(q.key),title:q.title,revision:q.revision,releaseHash:q.releaseHash,distributionHash:q.distributionHash,...(installed?{installedKey:installed.key}:{}),sourceKeys};
  });
  const meta=describeOnlineSuite(s.suite,s.url),id='history-suite:'+s.indexId;
  seenIds.add(id);
  suites.push({id,name:meta.name,suite:s.suite||'',indexUrl:s.url||'',indexId:s.indexId,versionLabel:meta.versionLabel,dateLabel:meta.dateLabel,fallbackName:meta.fallbackName,historicalSuite:true,questions,_sortMajor:meta.sortMajor,_sortDate:meta.sortDate,_mtime:Number(s.mtime)||0});
 }
 const orphanGroups=new Map();
 for(const q of installedOnline.values()){
  if(!q.sourceKey||coveredSources.has(q.sourceKey))continue;
  if(q.sourceIndexUrl&&activeUrls.has(q.sourceIndexUrl))continue;
  const groupKey=q.sourceIndexUrl||(q.sourceSuite?'suite:'+q.sourceSuite:'');
  if(!groupKey)continue;
  if(!orphanGroups.has(groupKey))orphanGroups.set(groupKey,[]);
  orphanGroups.get(groupKey).push(q);
 }
 for(const [,list]of orphanGroups){
  list.sort((a,b)=>a.key.localeCompare(b.key));
  const first=list[0],meta=describeOnlineSuite(first.sourceSuite,first.sourceIndexUrl);
  const stableId=first.sourceIndexId||parseOnlineReleaseTag(first.sourceIndexUrl)||first.sourceSuite||first.sourceKey;
  let id='history-suite:installed:'+stableId;
  if(seenIds.has(id))id+=':'+first.sourceKey.slice(0,8);
  seenIds.add(id);
  suites.push({
   id,
   name:meta.name,
   suite:first.sourceSuite||'',
   indexUrl:first.sourceIndexUrl||'',
   versionLabel:meta.versionLabel,
   dateLabel:meta.dateLabel,
   fallbackName:meta.fallbackName,
   historicalSuite:true,
   partialSuite:true,
   questions:list.map(q=>({key:q.key.split(':').pop(),questionId:q.questionId||questionBaseId(q.key),title:q.title,revision:q.revision,releaseHash:q.releaseHash,distributionHash:q.distributionHash,installedKey:q.key,sourceKeys:[q.sourceKey]})),
   _sortMajor:meta.sortMajor,_sortDate:meta.sortDate,_mtime:0,
  });
 }
 const filtered=Array.isArray(runs)?suites.filter(b=>{
  const sources=new Set(b.questions.flatMap(q=>q.sourceKeys||[q.sourceKey]).filter(Boolean));
  const qKeys=new Set(b.questions.map(suiteQuestionSig));
  return runs.some(r=>r?.sourceKey&&sources.has(r.sourceKey)&&qKeys.has(suiteQuestionSig(r)));
 }):suites;
 filtered.sort((a,b)=>(b._sortMajor-a._sortMajor)||(b._sortDate-a._sortDate)||(b._mtime-a._mtime)||a.id.localeCompare(b.id));
 return filtered.map(({_sortMajor,_sortDate,_mtime,...rest})=>rest);
}
function buildBanksList(bank,c){
 const defaults=bank.defaults,officialQuestions=bank.official.flatMap(b=>b.questions);
 const extra=bank.questions.filter(q=>!defaults.some(d=>q.key===d.key)&&!officialQuestions.some(d=>q.key===d.key));
 const allByKey=new Map();
 for(const q of [...defaults,...officialQuestions,...bank.questions]){
  if(q?.key&&!allByKey.has(q.key))allByKey.set(q.key,q);
  if(q?.installedKey&&!allByKey.has(q.installedKey))allByKey.set(q.installedKey,q);
 }
 const groupedCustomKeys=new Set();
 const customSuites=[];
 for(const s of Array.isArray(c.customSuites)?c.customSuites:[]){
  if(!s||typeof s.id!=='string'||!s.id||typeof s.name!=='string'||!s.name.trim())continue;
  const resolved=[];const seen=new Set();
  for(const k of Array.isArray(s.questionKeys)?s.questionKeys:[]){
   const found=allByKey.get(k);
   if(!found||seen.has(found.key))continue;
   seen.add(found.key);
   resolved.push(found);
   if(found.key.startsWith('custom:'))groupedCustomKeys.add(found.key);
  }
  if(!resolved.length)continue;
  customSuites.push({
   id:'suite:'+s.id,
   suiteId:s.id,
   name:s.name.trim(),
   description:typeof s.description==='string'&&s.description.trim()?s.description.trim():'自定义题库，多题组合评测',
   customSuite:true,
   questionKeys:resolved.map(q=>q.key),
   questions:resolved,
  });
 }
 const standaloneCustom=extra.filter(q=>!q.key.startsWith('imported:')&&!q.key.startsWith('online:')&&!groupedCustomKeys.has(q.key)).map(q=>({
  id:q.key,
  name:(c.draftNames||{})[q.key.split('@')[0].replace('custom:','')]||q.title,
  ...(q.key.startsWith('custom:')?{customQuestion:true}:{}),
  questions:[q],
 }));
 return [
  {id:'default',name:'Cindy 实战题库',description:DEFAULT_BANK_DESCRIPTION,note:DEFAULT_BANK_NOTE,error:bank.catalogError,questions:defaults},
  ...bank.official,
  ...(bank.errors||[]).filter(e=>e.id==='custom').map(e=>({id:e.id,name:'私人题库',error:e.message,questions:[]})),
  ...(c.importedBanks||[]).map(b=>({id:'imported:'+b.id,name:b.name,error:bank.errors?.find(e=>e.id===b.id)?.message,questions:bank.questions.filter(q=>q.key.startsWith('imported:'+b.id+':'))})),
  ...customSuites,
  ...standaloneCustom,
 ];
}
function listCustomQuestionsMeta(bank,c){
 const suites=Array.isArray(c.customSuites)?c.customSuites:[];
 return (bank.questions||[]).filter(q=>typeof q?.key==='string'&&q.key.startsWith('custom:')).map(q=>{
  const qid=q.key.slice(7).split('@')[0];
  const suiteIds=suites.filter(s=>Array.isArray(s?.questionKeys)&&s.questionKeys.includes(q.key)).map(s=>s.id);
  return {
   key:q.key,
   questionId:qid,
   revision:q.revision||q.key.split('@')[1]||'',
   title:q.title||qid,
   displayName:(c.draftNames||{})[qid]||q.title||qid,
   environment:q.environment||null,
   suiteIds,
  };
 });
}
function resolveBankScope(banks,bankId,questionKey){
 if(typeof questionKey==='string'&&questionKey.trim()){
  const key=questionKey.trim();
  for(const b of banks){
   const found=(b.questions||[]).find(q=>q.key===key||q.installedKey===key);
   if(found)return {bankId:found.key,title:found.title||found.key,questions:[found],isDefault:false};
  }
  throw Error(`未找到题目 ${key}，请先调用 list_questions 查看可用题目。`);
 }
 const targetId=typeof bankId==='string'&&bankId.trim()?bankId.trim():'default';
 const matchedBank=banks.find(b=>b.id===targetId);
 if(matchedBank)return {bankId:matchedBank.id,title:matchedBank.name,questions:matchedBank.questions||[],isDefault:matchedBank.id==='default'};
 for(const b of banks){
  const found=(b.questions||[]).find(q=>q.key===targetId||q.installedKey===targetId);
  if(found)return {bankId:found.key,title:found.title||found.key,questions:[found],isDefault:false};
 }
 const ids=banks.map(b=>b.id).slice(0,12).join(', ');
 throw Error(`未找到题库 ${targetId}（可用 bankId：${ids||'无'}），请先调用 list_questions 查看。`);
}
function isQuestionActiveInBatch(j,key){
 if(!j||!['running','stopping'].includes(j.status)||!Array.isArray(j.items))return false;
 const targetBase=questionBaseId(key);
 return j.items.some(item=>!doneItem(item)&&!item.cancelRequested&&(item.question===key||questionBaseId(item.question)===targetBase));
}
const isIndexSha256=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
function verifyDownloadConfirmation(preview,opts={}){
 if(!preview?.needsDownload){
  const hasCallerMap=opts.expectedIndexIds&&typeof opts.expectedIndexIds==='object'&&!Array.isArray(opts.expectedIndexIds)&&Object.keys(opts.expectedIndexIds).length>0;
  const hasCallerSingle=typeof opts.expectedIndexId==='string'&&opts.expectedIndexId.trim().length>0;
  return {
   ok:true,
   allowDownload:false,
   expectedIndexId:hasCallerSingle?opts.expectedIndexId.trim():(hasCallerMap?undefined:preview?.indexId),
   expectedIndexIds:hasCallerMap?opts.expectedIndexIds:(hasCallerSingle?undefined:preview?.indexIds),
  };
 }
 if(opts.downloadConfirmed!==true)return {ok:false,reason:'confirmation_required'};
 const sources=Array.isArray(preview.sources)?preview.sources:[];
 if(!sources.length)return {ok:false,reason:'confirmation_required'};
 const rawMap=opts.expectedIndexIds&&typeof opts.expectedIndexIds==='object'&&!Array.isArray(opts.expectedIndexIds)?opts.expectedIndexIds:null;
 const rawSingle=typeof opts.expectedIndexId==='string'?opts.expectedIndexId.trim():'';
 const verifiedIds={};
 for(const src of sources){
  const fromMap=rawMap&&Object.hasOwn(rawMap,src.url)&&typeof rawMap[src.url]==='string'?rawMap[src.url].trim():'';
  const fromSingle=sources.length===1?rawSingle:'';
  if(fromMap&&fromSingle&&fromMap!==fromSingle)return {ok:false,reason:'index_changed'};
  const confirmed=fromMap||fromSingle;
  if(!isIndexSha256(confirmed))return {ok:false,reason:'missing_index_confirmation'};
  if(confirmed!==src.indexId)return {ok:false,reason:'index_changed'};
  verifiedIds[src.url]=confirmed;
 }
 return {
  ok:true,
  allowDownload:true,
  expectedIndexId:sources.length===1?verifiedIds[sources[0].url]:undefined,
  expectedIndexIds:verifiedIds,
 };
}
function downloadConfirmationMessage(reason,preview,kind){
 const multi=(preview?.sources?.length||0)>1;
 const pinHint=multi?'downloadConfirmed: true 与预览返回的 expectedIndexIds':'downloadConfirmed: true 与预览返回的 expectedIndexId';
 if(reason==='index_changed'){
  return `题库索引哈希已发生变化（与用户先前确认的哈希不一致），已中止下载并返回最新预览。请向用户重新确认下载体积、展开空间与最新索引 SHA-256 后，传入 ${pinHint} 重新调用。`;
 }
 if(reason==='missing_index_confirmation'){
  return `缺少可校验的索引哈希确认。请先展示最新下载预览并由用户确认，再同时传入 ${pinHint} 重新调用。`;
 }
 if(kind==='batch'){
  return `需下载或修复在线题包。请先向用户告知下载体积、展开空间、索引 SHA-256 校验状态与本地 Python 评分执行风险，确认后传入 ${pinHint} 重新调用。`;
 }
 return `该官方题目尚未下载到本地或需要修复。请向用户确认下载体积、展开空间与索引 SHA-256 校验信息后，传入 ${pinHint} 重新调用。`;
}
async function resolveInstalledQuestionOrPreview(key,opts={},callId){
 const rawKey=typeof key==='string'?key.trim():'';
 if(!rawKey)throw Error('请提供有效的题目 key（来自 list_questions）。');
 const bank=await node('bank',{},callId);
 const matches=bank.questions.filter(q=>q.key===rawKey||(!rawKey.includes(':')&&q.key.startsWith('online:')&&q.key.endsWith(':'+rawKey)));
 const identities=new Set(matches.map(q=>q.distributionHash));
 if(rawKey.includes(':')){
  if(matches.length&&identities.size===1&&matches.every(q=>q.key===rawKey))return {installedKey:matches[0].key};
  throw Error(`所选题库版本 ${rawKey} 不可用，请调用 list_questions 检查可用 key。`);
 }
 const cat=await questionCatalog();
 const catalogMatch=[...cat.defaults,...cat.official.flatMap(b=>b.questions)].find(q=>q.key===rawKey&&q.installedKey);
 if(catalogMatch&&bank.questions.some(q=>q.key===catalogMatch.installedKey))return {installedKey:catalogMatch.installedKey};
 const preview=await action('preview_download',{questions:[rawKey]},callId);
 const conf=verifyDownloadConfirmation(preview,opts);
 if(!conf.ok){
  return {downloadRequired:{status:'download_required',reason:conf.reason,...preview,message:downloadConfirmationMessage(conf.reason,preview,'single')}};
 }
 const resolved=await resolveQuestions([rawKey],false,conf.expectedIndexId,conf.allowDownload,conf.expectedIndexIds);
 return {installedKey:resolved[0]};
}
function buildLiveScoreboard(j){
 if(!j||!Array.isArray(j.items))return [];
 const groups=new Map();
 for(const item of j.items){
  if(item.status==='cancelled'&&item.removedByUser)continue;
  const k=configIdentity(item.config);
  if(!groups.has(k))groups.set(k,{config:item.config,permissionMode:item.permissionMode||null,items:[]});
  groups.get(k).items.push(item);
 }
 return [...groups.values()].map(({config:cfg,permissionMode,items})=>{
  const graded=items.filter(x=>x.status==='graded'&&Number.isFinite(x.result?.score));
  const scoreSum=graded.reduce((n,x)=>n+x.result.score,0);
  const allCost=graded.length>0&&graded.every(x=>Number.isFinite(x.result?.costUSD));
  const allDur=graded.length>0&&graded.every(x=>Number.isFinite(x.result?.durationSeconds));
  const allTok=graded.length>0&&graded.every(x=>Number.isFinite(x.result?.totalTokens)&&x.result.totalTokens>0);
  const execEffs=[...new Set(items.map(x=>x.result?.executedEffort||(x.observedEffort&&x.observedEffort!=='default'&&x.observedEffort!==cfg.effort?x.observedEffort:null)).filter(Boolean))];
  return {
   model:cfg.model,harness:cfg.harness,effort:cfg.effort,
   ...(execEffs.length?{executedEfforts:execEffs}:{}),
   provider:cfg.provider,
   ...(cfg.agentDeviceId?{agentDeviceId:cfg.agentDeviceId}:{}),
   ...(cfg.fast?{fast:cfg.fast}:{}),
   ...(permissionMode?{permissionMode}:{}),
   total:items.length,
   graded:graded.length,
   running:items.filter(x=>['running','queued','awaiting_confirmation','queue_paused'].includes(x.status)).length,
   deferredTiming:items.filter(x=>x.deferredTimingGrade&&x.status!=='blocked'&&!doneItem(x)&&!x.cancelRequested).length,
   pending:items.filter(x=>['pending','completed'].includes(x.status)).length,
   blocked:items.filter(x=>x.status==='blocked').length,
   failed:items.filter(x=>x.status==='failed').length,
   environmentInvalid:items.filter(x=>x.status==='environment_invalid').length,
   scoreTotal:Number(scoreSum.toFixed(4)),
   scorePct:items.length?Number(((scoreSum/items.length)*100).toFixed(2)):0,
   avgGradedScorePct:graded.length?Number(((scoreSum/graded.length)*100).toFixed(2)):null,
   costUSD:allCost?Number(graded.reduce((n,x)=>n+x.result.costUSD,0).toFixed(4)):null,
   totalTokens:allTok?Math.round(graded.reduce((n,x)=>n+x.result.totalTokens,0)):null,
   totalDurationSeconds:allDur?Number(graded.reduce((n,x)=>n+x.result.durationSeconds,0).toFixed(1)):null,
  };
 }).sort((a,b)=>b.scoreTotal-a.scoreTotal||b.graded-a.graded);
}
function nextBatchHint(j){
 if(!j)return 'idle';
 if(j.status==='completed')return 'completed';
 if(j.status==='cancelled')return 'cancelled';
 if(j.status==='stopping')return 'stopping';
 if(j.phase==='permission')return 'call_control_evaluation_allow_write';
 if(j.phase==='awaiting_confirmation')return 'user_confirmation_required_in_coordinator';
 if(j.phase==='blocked'||j.status==='needs_attention')return 'inspect_errors_or_call_control_evaluation_resume';
 if(j.phase==='recovering')return 'auto_recovering_retry_status_later';
 return 'running_poll_status_later';
}
async function hostLocale(){
 try{const ctx=await cindy.request({kind:'app-context'});if(ctx?.context?.locale==='zh-CN')return 'zh-CN';}catch{}
 return 'en';
}
let launching=false,launchCancelled=false,authorStarting=false;
async function authorPending(a){
 if(!a||a.status==='calibrated')return false;
 if(a.status!=='failed'||a.calibration)return true;
 if(a.runId){const run=await cindy.tasks.getRun({runId:a.runId});return !['failed','cancelled','interrupted'].includes(run?.status);}
 return false;
}
async function assertRootChangeAllowed(c){
 if(downloadBusy)throw Error('题库正在准备，请稍候');
 if(regradeBusy)throw Error('离线重评正在进行，请完成后再更改数据目录。');
 const authorActive=await authorPending(c.author);
 if(authorStarting||authorChecking||authorActive)throw Error('出题尚未结束，请完成出题和校准后再更改数据目录。');
 if(launching||['running','stopping'].includes(c.batch?.status))throw Error('评测尚未结束，请完成或停止评测后再更改数据目录。');
}
function regradeTargetsForDefaults(defaults){
 return (defaults||[]).filter(q=>q&&!q.unresolved&&typeof q.candidateSha256==='string'&&/^[a-f0-9]{64}$/.test(q.candidateSha256)&&typeof q.distributionHash==='string'&&q.distributionHash).map(q=>({key:q.key,questionId:q.questionId||questionBaseId(q.key),title:q.title,revision:q.revision,releaseHash:q.releaseHash,distributionHash:q.distributionHash,candidateSha256:q.candidateSha256,sourceKeys:q.sourceKeys||[]}));
}
async function action(name,args={},callId,mobilePageId){
 if(['end_author','retry_calibration'].includes(name)){
  if(authorStarting||authorChecking)throw Error('已有出题任务正在启动，请等待完成。');
  authorStarting=true;
  try{
   const c=await readyConfig(),a=c.author;
   if(name==='end_author'&&(c.authorHistory||[]).some(x=>x.id===args.id&&x.revision===args.revision))return {ok:true};
   if(!a||a.id!==args.id||a.revision!==args.revision)throw Error('出题身份已变化，请刷新后重试。');
   if(a.pendingCreate||a.pendingSend||a.status==='drafting')throw Error('出题派发或材料状态未知，请先继续出题核对结果。');
   if(name==='retry_calibration'){
    const retryFrom=a.retryFrom||args.checkId;
    if(!retryFrom||(!a.retryFrom&&(a.calibration?.checkId!==retryFrom||a.calibration?.ok!==false)))throw Error('请从最新已结束的校准报告发起重试。');
    await updateConfig(c=>({...c,author:{...c.author,retryFrom}}));
    const result=await node('calibrate',{id:a.id,revision:a.revision,retryFrom},callId);
    await updateConfig(c=>{const author={...c.author,...calibrationState(result)};delete author.retryFrom;return {...c,author};});
    notifyCalibrationRoutineEvent(a.id,a.revision,result);
    return result;
   }
   if(a.retryFrom)throw Error('校准尚未结束或执行状态未知，不能结束出题。');
   if(a.runId){const run=await cindy.tasks.getRun({runId:a.runId});if(!run||run.runId!==a.runId||run.taskId!==a.taskId||!terminalRun(run))throw Error('出题仍在运行或状态未知，不能结束。');}
   if(a.taskId){
    let after;const seen=new Set();
    do{const page=await cindy.tasks.listRuns({taskId:a.taskId,...(after?{after}:{})});
     if(!Array.isArray(page.items)||page.items.some(r=>!r||r.taskId!==a.taskId||!terminalRun(r)))throw Error('出题仍在运行或状态未知，不能结束。');
     after=page.nextCursor;if(after&&seen.has(after))throw Error('出题仍在运行或状态未知，不能结束。');if(after)seen.add(after);
    }while(after);
   }
   await node('calibrate_idle',{id:a.id,revision:a.revision},callId);
   await updateConfig(c=>({...c,author:null,authorHistory:[...(c.authorHistory||[]),{...a,root:c.root||c.profile,endedAt:new Date().toISOString()}]}));
   return {ok:true};
  }finally{authorStarting=false;}
 }
 if(launching&&['setup_root','setup_bank','save_source'].includes(name))throw Error('评测正在准备，完成后可更改设置');
 if(name==='setup_root'||name==='setup_bank'){if(name==='setup_root')await assertRootChangeAllowed(await config());const r=await checked(cindy.pick({mode:'directory',title:name==='setup_root'?'选择评测数据保存目录':'选择解压后的评测题包目录'}));if(r.cancelled)return {cancelled:true};if(name==='setup_root'){await checked(cindy.node.request({method:'validate_storage',params:{root:r.path},timeoutMs:30000}));await updateConfig(async c=>{await assertRootChangeAllowed(c);return {...c,root:r.path};});}else {await checked(cindy.node.request({method:'bank',params:{root:(await readyConfig()).root,bank:r.path},timeoutMs:30000}));await updateConfig(c=>({...c,importedBanks:[...(c.importedBanks||[]).filter(b=>b.path!==r.path),{id:crypto.randomUUID(),name:r.name||'导入题库',path:r.path}]}));}return {name:r.name};}
 if(name==='refresh_costs'){
  return await refreshMissingCosts({force:true,callId});
 }
 if(name==='storage_summary'){
  return await node('storage_summary',{},callId);
 }
 if(name==='prune_storage'){
  const current=await config();
  if(storageBusy)throw Error('存储清理正在进行，请稍后再试。');
  if(launching||downloadBusy||regradeBusy||['running','stopping','needs_attention'].includes(current.batch?.status))throw Error('评测或离线重评正在进行，请完成后再清理存储。');
  const mode=args?.mode==='prune_snapshots'?'prune_snapshots':'safe';
  storageBusy=true;
  try{return await node('prune_storage',{mode},callId);}finally{storageBusy=false;}
 }
 if(name==='delete_runs'){
  const current=await config();
  if(storageBusy)throw Error('存储清理正在进行，请稍后再试。');
  if(launching||downloadBusy||regradeBusy||['running','stopping','needs_attention'].includes(current.batch?.status))throw Error('评测或离线重评正在进行，请完成后再清理历史记录。');
  // Hold the shared storage lock from this check until Node finishes, so a lossless prune cannot interleave with snapshot handoff.
  storageBusy=true;
  try{
  const rawIds=Array.isArray(args.runIds)?[...new Set(args.runIds.filter(x=>typeof x==='string'&&x.trim()).map(x=>x.trim()))]:[];
  if(!rawIds.length)throw Error('请指定要删除的评测记录。');
  if(rawIds.length>500)throw Error('单次最多删除 500 条评测记录。');
  const res=await node('delete_runs',{runIds:rawIds},callId);
  for(const rid of rawIds)attemptedCostSyncRuns.delete(rid);
  return {ok:true,deletedRuns:res?.deletedRuns||0};
  }finally{storageBusy=false;}
 }
 if(name==='delete_historical_bank'){
  const bankId=typeof args.bankId==='string'?args.bankId.trim():'';
  if(!bankId)throw Error('请指定要删除的历史题库。');
  const current=await config();
  if(storageBusy)throw Error('存储清理正在进行，请稍后再试。');
  if(launching||downloadBusy||regradeBusy||['running','stopping'].includes(current.batch?.status))throw Error('评测或离线重评正在进行，请完成后再删除历史题库。');
  storageBusy=true;
  try{
  const c=await readyConfig(),bank=await questionCatalog(),runs=await node('runs',{},callId);
  const activeBanks=buildBanksList(bank,c),historicalBanks=buildHistoricalBanks(bank,c,runs);
  const target=historicalBanks.find(b=>b.id===bankId);
  if(!target)throw Error('未找到该历史题库，或该题库为当前活动题库不能删除。');
  const others=[...activeBanks,...historicalBanks.filter(b=>b.id!==target.id)];
  const protectedSources=new Set(others.flatMap(b=>(b.questions||[]).flatMap(q=>q.sourceKeys||[q.sourceKey])).filter(Boolean));
  const protectedInstalled=new Set(others.flatMap(b=>(b.questions||[]).map(q=>q.installedKey||q.key)).filter(k=>typeof k==='string'&&k.startsWith('online:')));
  const targetSources=new Set((target.questions||[]).flatMap(q=>q.sourceKeys||[q.sourceKey]).filter(Boolean));
  const targetSigs=new Set((target.questions||[]).map(suiteQuestionSig));
  const targetRuns=runs.filter(r=>r?.sourceKey&&targetSources.has(r.sourceKey)&&targetSigs.has(suiteQuestionSig(r)));
  const deletableRunIds=targetRuns.filter(r=>!protectedSources.has(r.sourceKey)).map(r=>r.runId);
  const preservedSharedRuns=targetRuns.length-deletableRunIds.length;
  const onlineBankIds=[...new Set((target.questions||[]).filter(q=>{
   const qs=q.sourceKeys||[q.sourceKey];
   if(qs.some(sk=>protectedSources.has(sk)))return false;
   if(q.installedKey&&protectedInstalled.has(q.installedKey))return false;
   return typeof q.installedKey==='string'&&/^online:[a-f0-9]{64}:/.test(q.installedKey);
  }).map(q=>q.installedKey.split(':')[1]))];
  const indexId=typeof target.indexId==='string'&&/^[a-f0-9]{64}$/.test(target.indexId)?target.indexId:undefined;
  const res=await node('delete_historical_bank',{runIds:deletableRunIds,onlineBankIds,indexId},callId);
  return {ok:true,bankId:target.id,name:target.name,deletedRuns:res?.deletedRuns||0,preservedSharedRuns,deletedBanks:res?.deletedBanks||0,deletedIndex:!!res?.deletedIndex};
  }finally{storageBusy=false;}
 }
 if(name==='regrade_preview'){
  const bank=await questionCatalog(),targets=regradeTargetsForDefaults(bank.defaults);
  if(!targets.length)return {eligibleCount:0,questionCount:0,configCount:0,questionKeys:[],items:[],download:{needsDownload:false,items:[],totalDownloadBytes:0,totalExpandedBytes:0}};
  const plan=await node('regrade_plan',{targets},callId);
  if(!plan?.eligibleCount)return {eligibleCount:0,questionCount:0,configCount:0,questionKeys:[],items:[],download:{needsDownload:false,items:[],totalDownloadBytes:0,totalExpandedBytes:0}};
  const download=await action('preview_download',{questions:plan.questionKeys},callId);
  return {...plan,download};
 }
 if(name==='regrade_cancel'){
  regradeCancelled=true;
  if(downloadBusy)await cancelPreparation().catch(()=>{});
  return {ok:true};
 }
 if(name==='regrade_start'){
  const current=await config();
  if(storageBusy)throw Error('存储清理正在进行，请稍后再试。');
  if(launching||downloadBusy||regradeBusy||['running','stopping'].includes(current.batch?.status))throw Error('已有评测或离线重评正在进行，请先等待完成。');
  regradeBusy=true;regradeCancelled=false;
  try{
   const bank=await questionCatalog(),targets=regradeTargetsForDefaults(bank.defaults);
   const plan=targets.length?await node('regrade_plan',{targets},callId):{eligibleCount:0,items:[],questionKeys:[]};
   if(!plan?.eligibleCount)return {ok:true,cancelled:false,completed:0,graded:0,environmentInvalid:0,errors:0,total:0};
   const expectedIndexId=typeof args.expectedIndexId==='string'&&args.expectedIndexId?args.expectedIndexId:undefined;
   const expectedIndexIds=args.expectedIndexIds&&typeof args.expectedIndexIds==='object'&&!Array.isArray(args.expectedIndexIds)?args.expectedIndexIds:undefined;
   const allowDownload=args.downloadConfirmed!==false;
   regradeState={active:true,phase:'downloading',current:0,total:plan.items.length,completed:0,graded:0,environmentInvalid:0,errors:0};
   channel.postMessage({type:'regrade-progress',regrade:regradeState});
   const resolvedKeys=await resolveQuestions(plan.questionKeys,false,expectedIndexId,allowDownload,expectedIndexIds);
   const keyMap=new Map(plan.questionKeys.map((k,i)=>[k,resolvedKeys[i]]));
   const batchId='regrade-'+crypto.randomUUID();
   let completed=0,graded=0,environmentInvalid=0,errors=0;
   for(let i=0;i<plan.items.length;i++){
    if(regradeCancelled)break;
    const item=plan.items[i],installedKey=keyMap.get(item.targetKey);
    regradeState={active:true,phase:'grading',current:i+1,total:plan.items.length,completed,graded,environmentInvalid,errors,questionTitle:item.targetTitle,model:item.model,effort:item.effort};
    channel.postMessage({type:'regrade-progress',regrade:regradeState});
    if(!installedKey){errors++;continue;}
    try{
     const res=await node('regrade_run',{sourceRunId:item.sourceRunId,question:installedKey,batchId},callId);
     completed++;
     if(res?.status==='graded')graded++;else environmentInvalid++;
    }catch(e){
     if(e.pythonStartup||e.code==='PYTHON_UNAVAILABLE')throw e;
     errors++;
    }
   }
   return {ok:true,cancelled:regradeCancelled,completed,graded,environmentInvalid,errors,total:plan.items.length};
  }finally{
   regradeBusy=false;regradeState=null;
   channel.postMessage({type:'regrade-progress',regrade:null});
  }
 }
 if(name==='status'){await checkAuthor();const caps=await hostCaps(),canUseRemoteRoutes=caps.remoteRoutes===true;let models=[],locationMap=null,modelError=null;try{const cat=await readCatalog(undefined,{allowRemote:canUseRemoteRoutes});models=cat.models;locationMap=cat.locationMap;}catch(e){modelError=e.message;}void advanceBatch().catch(()=>{});let c=await readyConfig();if(!modelError){const staleCustom=(c.customModels||[]).some(x=>models.some(m=>!m.custom&&sameModelIdentity(m,x)));if(staleCustom)void updateConfig(cur=>({...cur,customModels:(cur.customModels||[]).filter(x=>!models.some(m=>!m.custom&&sameModelIdentity(m,x)))})).catch(()=>{});models=mergeCustomModels(models,c.customModels,canUseRemoteRoutes,locationMap);}const bank=await questionCatalog();const defaults=bank.defaults,officialQuestions=bank.official.flatMap(b=>b.questions);const extra=bank.questions.filter(q=>!defaults.some(d=>q.key===d.key)&&!officialQuestions.some(d=>q.key===d.key));let runs=await node('runs');try{const sync=await refreshMissingCosts({force:false,runs});if(sync?.updatedCount>0){runs=await node('runs');c=await readyConfig();}}catch{}const runsById=new Map((runs||[]).filter(r=>typeof r?.runId==='string'&&r.runId).map(r=>[r.runId,r]));const canRefreshCosts=runs.some(r=>r?.status==='graded'&&!Number.isFinite(r.costUSD)&&(Boolean(findPricedAncestor(r,runsById))||(typeof cindy.tasks?.getTeam==='function'&&coordinatorTaskIdsForRun(c,r,runsById).length>0)));let regrade=regradeState;if(!regrade){const rTargets=regradeTargetsForDefaults(defaults);if(rTargets.length&&runs.length){try{const plan=await node('regrade_plan',{targets:rTargets});if(Number.isInteger(plan?.eligibleCount)&&plan.eligibleCount>0)regrade={active:false,eligibleCount:plan.eligibleCount,questionCount:plan.questionCount||0,configCount:plan.configCount||0,questionKeys:plan.questionKeys||[]};}catch{}}}const job=jobView(c.batch);const rawDrafts=await node('drafts');const drafts=(Array.isArray(rawDrafts)?rawDrafts:[]).map(d=>({...d,displayName:(c.draftNames||{})[d.id]||d.title||d.id,targetSuiteId:(c.draftTargets||{})[d.id+'@'+d.revision]?.suiteId||null,targetSuiteName:(c.draftTargets||{})[d.id+'@'+d.revision]?.suiteName||null}));return {configured:true,models,modelError,modelsUpdatedAt:modelError?null:new Date().toISOString(),canPickModel:typeof cindy.pickModel==='function',canUseRemoteRoutes,canToggleHidden:caps.hiddenTasks===true&&typeof cindy.tasks?.setHidden==='function',canOpenTask:hostSupportsOpenTask(caps),canRefreshCosts,regrade,permissionModes:await permissionModes(),automaticRoot:!c.root||c.automaticRoot,bank:{questions:[...defaults,...officialQuestions,...extra]},banks:buildBanksList(bank,c),historicalBanks:buildHistoricalBanks(bank,c,runs),customQuestions:listCustomQuestionsMeta(bank,c),customSuites:Array.isArray(c.customSuites)?c.customSuites:[],runs,drafts,author:buildAuthorStatus(c,caps),job:job||c.job||null,indexUrl:c.indexUrl||DEFAULT_INDEX};}
 if(name==='coordinator_inspect'){
  const current=await config(),j=current.batch;
  const waves=j?batchWaves(j).filter(w=>w.state.coordinator?.taskId):[];
  if(!waves.length)throw Error('当前没有可查看的主控任务');
  const selected=waves.find(w=>w.state.coordinator.taskId===args.taskId)||waves[0];
  const taskId=selected.state.coordinator.taskId,caps=await hostCaps();
  let task=selected.state.coordinator;try{if(typeof cindy.tasks?.get==='function')task=await cindy.tasks.get({taskId})||task;}catch{}
  const byLabel=new Map(j.items.map(x=>[workerLabel(x.runId),x]));
  const workers=[],teamsByWave=new Map();
  for(const wv of waves){
   let t=null;try{if(typeof cindy.tasks?.getTeam==='function'){const res=await cindy.tasks.getTeam({taskId:wv.state.coordinator.taskId});if(res?.ok)t=res;}}catch{}
   if(t)teamsByWave.set(wv.state.coordinator.taskId,t);
   for(const w of t?.workers||[]){
    const item=byLabel.get(w.label);
    workers.push({workerId:w.worker_id,label:w.label,question:item?.question||null,model:w.model||item?.config?.model||null,effort:w.effort||item?.config?.effort||null,status:w.waitingForUser?'awaiting_confirmation':w.queue_paused?'queue_paused':w.is_working?'running':w.queued_count?'queued':w.status||'idle',startedAt:w.startedAt||null,completedAt:workerTerminalAt(w)||null});
   }
  }
  const team=teamsByWave.get(taskId)||null;
  let messages=[];try{messages=await readRecentCoordinatorMessages(taskId,24);}catch{}
  const hidden=task.hidden===true;
  if(selected.state.coordinator.hidden!==hidden||selected.state.coordinator.status!==task.status){
   await updateConfig(c=>{
    if(c.batch?.id!==j.id)return c;
    const patchCoord=orig=>({...orig,hidden,status:task.status||orig.status,permissionMode:task.permissionMode||orig.permissionMode});
    if(!selected.id)return {...c,batch:{...c.batch,coordinator:patchCoord(c.batch.coordinator),...(team?{leadWorking:!!team.leadWorking,waitingForUser:!!team.waitingForUser,capacity:team.capacity??c.batch.capacity,coordinatorUsage:team.coordinatorUsage??c.batch.coordinatorUsage}:{})}};
    return {...c,batch:{...c.batch,waves:(c.batch.waves||[]).map(w=>w.id===selected.id?{...w,coordinator:patchCoord(w.coordinator),...(team?{leadWorking:!!team.leadWorking,waitingForUser:!!team.waitingForUser,capacity:team.capacity??w.capacity,coordinatorUsage:team.coordinatorUsage??w.coordinatorUsage}:{})}:w)}};
   }).catch(()=>{});
  }
  const lead=(selected.items[0]||j.items[0])?.config;
  const anyLeadWorking=waves.some(w=>teamsByWave.get(w.state.coordinator.taskId)?.leadWorking??w.state.leadWorking===true);
  const anyWaiting=waves.some(w=>teamsByWave.get(w.state.coordinator.taskId)?.waitingForUser??w.state.waitingForUser===true);
  const hasActiveWorkers=workers.some(w=>['running','queued','awaiting_confirmation','queue_paused'].includes(w.status));
  const liveUsageWaves=waves.map(wv=>({state:{coordinatorUsage:teamsByWave.get(wv.state.coordinator.taskId)?.coordinatorUsage??wv.state.coordinatorUsage}}));
  const coordinators=waves.map(wv=>{const wActive=wv.items.filter(x=>!(x.status==='cancelled'&&x.removedByUser));const wBase=wActive.length?wActive:wv.items;const wt=teamsByWave.get(wv.state.coordinator.taskId);return {taskId:wv.state.coordinator.taskId,waveIndex:wv.index,title:wv.state.coordinator.title||((wv.index?'评测主任务（追加） · ':'评测主任务 · ')+wBase.length+' 份作答'),hidden:wv.state.coordinator.hidden===true,leadWorking:wt?.leadWorking??wv.state.leadWorking===true,waitingForUser:wt?.waitingForUser??wv.state.waitingForUser===true,activeCount:wBase.filter(x=>!doneItem(x)&&!x.cancelRequested).length,totalCount:wBase.length};});
  return {taskId,title:task.title||selected.state.coordinator.title||('评测主任务 · '+selected.items.length+' 份作答'),hidden,status:task.status||'active',batchStatus:j.status,hasActiveWorkers,permissionMode:task.permissionMode||j.permissionMode||null,leadWorking:anyLeadWorking,waitingForUser:anyWaiting,capacity:team?.capacity??j.capacity??null,coordinatorUsage:sumCoordinatorUsage(liveUsageWaves),model:lead?.model||null,effort:lead?.effort||null,harness:lead?.harness||null,provider:lead?.provider||null,...(lead?.agentDeviceId?{agentDeviceId:lead.agentDeviceId}:{}),fast:lead?.fast==='ultrafast'?'ultrafast':lead?.fast===true,workers,messages,wavesCount:waves.length,coordinators,canToggleHidden:caps.hiddenTasks===true&&typeof cindy.tasks?.setHidden==='function',canOpenTask:hostSupportsOpenTask(caps)};
 }
 if(name==='coordinator_set_hidden'){
  const current=await config(),j=current.batch;
  const waves=j?batchWaves(j).filter(w=>w.state.coordinator?.taskId):[];
  if(!waves.length)throw Error('当前没有可操作的主控任务');
  if(typeof args.hidden!=='boolean')throw Error('无效的显示状态');
  const caps=await hostCaps();
  if(caps.hiddenTasks!==true||typeof cindy.tasks?.setHidden!=='function')throw Error('当前 Cindy 版本不支持切换主控任务隐藏状态，请升级后重试。');
  const updated=new Map();
  for(const wv of waves){
   await cindy.tasks.setHidden({taskId:wv.state.coordinator.taskId,hidden:args.hidden});
   let task={...wv.state.coordinator,hidden:args.hidden};try{if(typeof cindy.tasks?.get==='function')task=await cindy.tasks.get({taskId:wv.state.coordinator.taskId})||task;}catch{}
   updated.set(wv.id,{...task,hidden:task.hidden===true});
  }
  const saved=await updateConfig(c=>{
   if(c.batch?.id!==j.id)return c;
   const next={...c.batch,...(updated.has(null)?{coordinator:{...c.batch.coordinator,...updated.get(null)}}:{})};
   if(Array.isArray(c.batch.waves))next.waves=c.batch.waves.map(w=>updated.has(w.id)?{...w,coordinator:{...w.coordinator,...updated.get(w.id)}}:w);
   return {...c,batch:next};
  });
  const job=jobView(saved.batch);channel.postMessage({type:'job-progress',job});
  return {ok:true,hidden:args.hidden,job};
 }
 if(name==='coordinator_open'){
  const current=await config(),j=current.batch;
  const waves=j?batchWaves(j).filter(w=>w.state.coordinator?.taskId):[];
  const matchedWave=args.taskId?waves.find(w=>w.state.coordinator.taskId===args.taskId):null;
  const activeWave=waves.find(w=>w.items.some(x=>!doneItem(x)&&!x.cancelRequested))||waves.at(-1);
  const targetId=matchedWave?.state.coordinator?.taskId||(!args.taskId?(activeWave?.state.coordinator?.taskId||j?.coordinator?.taskId):null);
  if(!targetId)throw Error('当前没有可打开的主控任务');
  const caps=await hostCaps();
  if(!hostSupportsOpenTask(caps))return {opened:false,unsupported:true};
  await cindy.tasks.open({taskId:targetId,...(mobilePageId?{mobilePageId}:{})});
  return {opened:true,taskId:targetId};
 }
 if(name==='save_source'){await updateConfig(c=>({...c,indexUrl:args.url}));return {ok:true};}
 if(name==='add_picked_model'){
  const allowRemote=(await hostCaps()).remoteRoutes===true;
  let route=args.route;
  if(!route){
   if(typeof cindy.pickModel!=='function')throw Error('当前 Cindy 版本不支持统一模型选择器，请升级后重试。');
   const opts={allowRemote,...(mobilePageId?{mobilePageId}:{})};
   let picked=await cindy.pickModel(opts);
   if(!picked?.ok&&picked?.errorCode==='INVALID_REQUEST')picked=await cindy.pickModel(mobilePageId?{mobilePageId}:{});
   if(!picked?.ok){if(picked?.errorCode==='CANCELLED')return {cancelled:true};throw Error(picked?.message||'未选择模型');}
   route=picked.route;
  }
  pickedRoute(route,allowRemote);
  const routed=typeof route.modelGroup==='string'&&!!route.modelGroup;
  const harness=route.agentKind==='cc'?'claude-code':route.agentKind;
  if(route.agentKind==='acp'){
   const currentCfg=await config();
   let catalog=null;
   try{catalog=await readCatalog(currentCfg.customModels,{allowRemote,extraDeviceIds:route.agentDeviceId?[route.agentDeviceId]:[]});}catch{}
   const matched=catalog?.models.find(m=>sameModelIdentity(m,{harness:'acp',provider:route.providerId,model:route.model.trim(),agentDeviceId:route.agentDeviceId}));
   if(matched&&!matched.custom){
    if((currentCfg.customModels||[]).some(x=>sameModelIdentity(x,matched))){
     await updateConfig(c=>({...c,customModels:(c.customModels||[]).filter(x=>!sameModelIdentity(x,matched))})).catch(()=>{});
    }
    return {ok:true,model:matched,effort:typeof route.effort==='string'&&matched.efforts.includes(route.effort)?route.effort:null,fast:false,routed};
   }
   const locName=route.agentDeviceId?(catalog?.locationMap?.get(route.agentDeviceId)||null):null;
   const entry=normalizePickedAcpModel(route,allowRemote,locName);
   await updateConfig(c=>{
    const prev=[...(c.customModels||[])];
    const idx=prev.findIndex(x=>sameModelIdentity(x,entry));
    if(idx>=0){const merged=[...new Set([...(prev[idx].efforts||[]),...entry.efforts])];prev[idx]={...prev[idx],providerLabel:entry.providerLabel,efforts:merged,...(entry.locationName?{locationName:entry.locationName}:{})};}
    else prev.push(entry);
    return {...c,customModels:prev};
   });
   return {ok:true,model:entry,effort:entry.defaultEffort,fast:false,routed};
  }
  const models=await readModels((await config()).customModels,{allowRemote,extraDeviceIds:route.agentDeviceId?[route.agentDeviceId]:[]});
  const model=models.find(m=>sameModelIdentity(m,{harness,provider:route.providerId,model:route.model.trim(),agentDeviceId:route.agentDeviceId}));
  if(!model)throw Error('这个模型的来源暂时不能用于评测，请换一个来源。');
  const fast=route.fastMode==='ultrafast'&&model.ultrafast===true?'ultrafast':route.fastMode===true&&model.fast===true;
  return {ok:true,model,effort:typeof route.effort==='string'&&model.efforts.includes(route.effort)?route.effort:null,fast,routed};
 }
 if(name==='remove_custom_model'){
  await updateConfig(c=>({...c,customModels:(c.customModels||[]).filter(x=>!sameModelIdentity(x,args))}));
  return {ok:true};
 }
 if(name==='preview_download'){
  const wanted=[...new Set((Array.isArray(args.questions)?args.questions:[]).filter(k=>typeof k==='string'))];
  const onlineWanted=wanted.filter(key=>!key.includes(':'));
  if(!onlineWanted.length)return {needsDownload:false,items:[],totalDownloadBytes:0,totalExpandedBytes:0};
  const c=await readyConfig(),available=new Set((await node('bank')).questions.map(q=>q.key));
  // Each question comes from its own bank's index; an explicit url applies to all of them.
  const groups=new Map();
  for(const key of onlineWanted){const url=args.url||await questionSource(key,c);if(!groups.has(url))groups.set(url,[]);groups.get(url).push(key);}
  const sources=[],missing=[];
  for(const [url,keys]of groups){
   const remote=await inspectQuestions({url},callId);
   sources.push({url,indexId:remote.indexId,pinned:!!remote.pinned});
   for(const key of keys){
    const q=remote.questions.find(x=>x.key===key);
    if(!q)continue;
    if(!available.has(q.installedKey)||!(await isCachedQuestionHealthy(remote.indexId,q.key)))missing.push(q);
   }
  }
  const single=sources.length===1?{url:sources[0].url,indexId:sources[0].indexId}:{};
  const indexIds=Object.fromEntries(sources.map(x=>[x.url,x.indexId])),pinned=sources.every(x=>x.pinned);
  if(!missing.length)return {needsDownload:false,...single,indexIds,sources,pinned,items:[],totalDownloadBytes:0,totalExpandedBytes:0};
  const items=missing.map(q=>({key:q.key,title:q.title,bytes:q.bytes||0,expandedBytes:q.expandedBytes||0}));
  const uniqueArtifacts=new Map();
  let hasLayerInfo=true;
  for(const q of missing){
   if(Array.isArray(q.layerArtifacts)&&q.layerArtifacts.length){for(const a of q.layerArtifacts)uniqueArtifacts.set(a.artifact,a.bytes||0);}
   else hasLayerInfo=false;
  }
  const totalDownloadBytes=hasLayerInfo?[...uniqueArtifacts.values()].reduce((n,b)=>n+b,0):items.reduce((n,x)=>n+x.bytes,0);
  return {needsDownload:true,...single,indexIds,sources,pinned,items,totalDownloadBytes,totalExpandedBytes:items.reduce((n,x)=>n+x.expandedBytes,0)};
 }
 if(name==='start'){
  if(launching)throw Error('评测正在准备，请勿重复启动');if(regradeBusy)throw Error('离线重评正在进行，请完成后再启动新评测。');if(storageBusy)throw Error('存储清理正在进行，请稍后再试。');launching=true;launchCancelled=false;downloadCancelled=false;
  try{
   await taskCapability();const current=await config();if(['running','stopping'].includes(current.batch?.status))throw Error('已有评测正在运行，请先等待或停止。');
   if(!Array.isArray(args.questions)||!args.questions.length)throw Error('至少选择一道题');
   const allowRemote=(await hostCaps()).remoteRoutes===true;
   const configurations=args.configurations;
   if(!Array.isArray(configurations)||!configurations.length)throw Error('请选择模型和强度');
   const extraDeviceIds=configurations.map(x=>x?.agentDeviceId).filter(validAgentDeviceId);
   const models=await readModels(current.customModels,{allowRemote,extraDeviceIds});
   const verified=configurations.map(x=>verifiedConfiguration(x,models,allowRemote));
   const unique=configs=>[...new Map(configs.map(cfg=>[configIdentity(cfg),cfg])).values()];
   const chosen=unique(verified),requested=[...new Set(args.questions)],indexes=args.configurationIndexes;
   let questionConfigs=requested.map(()=>chosen);
   if(indexes!==undefined){
    if(!Array.isArray(indexes)||indexes.length!==requested.length||requested.length!==args.questions.length||indexes.some(list=>!Array.isArray(list)||!list.length||list.some(index=>!Number.isInteger(index)||index<0||index>=verified.length)))throw Error('补测配置无效，请重新选择题目和模型。');
    questionConfigs=indexes.map(list=>unique(list.map(index=>verified[index])));
   }
   if(questionConfigs.reduce((sum,list)=>sum+list.length,0)>200)throw Error('单批最多 200 份作答，请分批运行');
   const concurrency=args.concurrency??null;if(concurrency!==null&&(!Number.isInteger(concurrency)||concurrency<1))throw Error('同时作答数必须为正整数');
   const permissionMode=args.permissionMode??'auto';if(!(await permissionModes()).includes(permissionMode))throw Error('当前 Cindy 不支持所选权限，请更新 Cindy 或改用 Auto');
   const permissionPinned=(await hostCaps()).teamWorkerPermissions===true;
   const expectedIndexId=typeof args.expectedIndexId==='string'&&args.expectedIndexId?args.expectedIndexId:undefined;
   const expectedIndexIds=args.expectedIndexIds&&typeof args.expectedIndexIds==='object'&&!Array.isArray(args.expectedIndexIds)?args.expectedIndexIds:undefined;
   const allowDownload=args.downloadConfirmed!==false;
   const questions=await resolveQuestions(requested,true,expectedIndexId,allowDownload,expectedIndexIds);
   if(launchCancelled)return {id:'preparation',status:'cancelled',phase:'cancelled',total:0,finished:0,items:[],message:'已停止准备。'};
   const batch={concurrency,permissionMode,...(permissionPinned?{permissionPinned:true}:{}),id:crypto.randomUUID(),mode:'coordinator',status:'running',createdAt:new Date().toISOString(),items:questions.flatMap((question,index)=>questionConfigs[index].map(config=>({runId:crypto.randomUUID(),question,config,status:'pending',...(permissionPinned?{permissionMode}:{})})))};
   await updateConfig(c=>{const batchCoordinators=withBatchCoordinators(c,batch);return {...c,batch,...(batchCoordinators?{batchCoordinators}:{})};});if(launchCancelled){batch.stopRequestedAt=Date.now();await updateConfig(c=>{const batchCoordinators=withBatchCoordinators(c,batch);return {...c,batch,...(batchCoordinators?{batchCoordinators}:{})};});return stopBatch(batch);}progress('题库已就绪，正在创建独立任务…');return await advanceBatch();
  }finally{launching=false;}
 }
 if(name==='batch_add_models'){
  const configurations=args.configurations;
  if(!Array.isArray(configurations)||!configurations.length)throw Error('请选择模型和强度');
  const allowRemote=(await hostCaps()).remoteRoutes===true;
  const current=await config();
  if(current.batch?.mode!=='coordinator'||current.batch?.status!=='running'||current.batch?.stopRequestedAt)throw Error('当前没有正在进行的评测，无法追加模型。');
  const extraDeviceIds=configurations.map(x=>x?.agentDeviceId).filter(validAgentDeviceId);
  const models=await readModels(current.customModels,{allowRemote,extraDeviceIds});
  const chosen=[...new Map(configurations.map(x=>{const c=verifiedConfiguration(x,models,allowRemote);return [configIdentity(c),c];})).values()];
  const result=await withBatchWork(async()=>{
   const j=(await config()).batch;
   if(j?.mode!=='coordinator'||j.status!=='running'||j.stopRequestedAt)throw Error('当前没有正在进行的评测，无法追加模型。');
   const questions=[...new Set(j.items.map(x=>x.question))];
   if(!questions.length)throw Error('当前评测没有可追加的题目。');
   const existingActive=new Set(j.items.filter(x=>x.status!=='cancelled'&&!x.cancelRequested).map(x=>x.question+'\0'+configIdentity(x.config)));
   const newItems=[];
   for(const question of questions){
    for(const cfg of chosen){
     if(existingActive.has(question+'\0'+configIdentity(cfg)))continue;
     newItems.push({runId:crypto.randomUUID(),question,config:cfg,status:'pending',...(j.permissionPinned?{permissionMode:batchPermission(j)}:{})});
    }
   }
   if(!newItems.length)throw Error('所选模型配置均已在当前评测中。');
   const activeCount=j.items.filter(x=>x.status!=='cancelled'&&!x.cancelRequested).length;
   if(activeCount+newItems.length>200)throw Error('单批最多 200 份作答，请减少追加配置');
   const openWave=!j.plan&&!j.registeredPlan&&!j.controlRun?{id:null}:(j.waves||[]).find(w=>!w.plan&&!w.registeredPlan&&!w.controlRun&&j.items.some(x=>x.waveId===w.id&&!doneItem(x)));
   if(openWave){
    if(openWave.id)for(const item of newItems)item.waveId=openWave.id;
    j.items.push(...newItems);
   }else{
    const waveId=crypto.randomUUID();
    for(const item of newItems)item.waveId=waveId;
    j.waves=[...(j.waves||[]),{id:waveId,createdAt:new Date().toISOString(),coordinator:null,team:null,plan:null,registeredPlan:0,controlRun:null,schedulerVersion:0}];
    j.items.push(...newItems);
   }
   delete j.retryAt;
   await saveBatch(j);
   return {added:newItems.length,configsAdded:chosen.length};
  });
  const job=await advanceBatch();
  return {ok:true,...result,job};
 }
 if(name==='batch_remove_config'){
  const targetKey=typeof args.configKey==='string'&&args.configKey?args.configKey:configIdentity(args);
  const outcome=await withBatchWork(async()=>{
   const j=(await config()).batch;
   if(j?.mode!=='coordinator'||j.status!=='running'||j.stopRequestedAt)throw Error('当前没有正在进行的评测，无法移除模型。');
   const targets=j.items.filter(x=>configIdentity(x.config)===targetKey);
   if(!targets.length)throw Error('当前评测中没有该模型配置。');
   const waveById=new Map(batchWaves(j).map(w=>[w.id,w]));
   let cancelled=0,stopping=0;
   for(const item of targets){
    if(doneItem(item)||hasUngradedSubmission(item))continue;
    if(item.cancelRequested){stopping++;continue;}
    const w=waveById.get(item.waveId||null);
    const hasWorker=!!(item.workerId||item.taskId)&&!!w?.state?.controlRun&&!item.released&&!item.deferredTimingGrade;
    if(hasWorker){item.cancelRequested=true;item.removedByUser=true;item.waitReason='正在停止该作答';stopping++;}
    else{item.status='cancelled';item.removedByUser=true;delete item.deferredTimingGrade;delete item.waitReason;delete item.error;cancelled++;}
   }
   if(cancelled===0&&stopping===0)return {alreadySettled:true,cancelled:0,stopping:0,job:jobView(j)};
   if(j.phase==='blocked'&&(j.message===UNRELEASABLE_SLOTS_MSG||/Worker has no matching (?:successful|terminal) completion/i.test(j.message||''))){j.phase='coordinating';j.message='';}
   delete j.retryAt;
   await saveBatch(j);
   return {alreadySettled:false,cancelled,stopping};
  });
  if(outcome.alreadySettled)return {ok:true,...outcome};
  const job=await advanceBatch();
  const liveStopping=(job?.items||[]).filter(x=>configIdentity(x)===targetKey&&x.cancelRequested).length;
  const totalAffected=outcome.cancelled+outcome.stopping;
  return {ok:true,alreadySettled:false,cancelled:Math.max(0,totalAffected-liveStopping),stopping:liveStopping,job};
 }
 if(name==='allow_write'){
  if(advancing)await advancing;
  const j=(await config()).batch;
  if(j?.mode!=='coordinator'||j.status!=='running'||!j.coordinator)throw Error('当前批次已变化，请刷新');
  if(!cindy.tasks.requestWriteAccess)throw Error('请更新 Cindy 以使用页面内授权');
  const wanted=batchPermission(j);
  let grantedAny=false;
  for(const wv of batchWaves(j)){
   const coord=wv.state.coordinator;if(!coord?.taskId)continue;
   const granted=coord.permissionMode;
   if(granted===wanted||(wanted==='auto'&&j.permissionPinned&&granted==='bypassPermissions'))continue;
   const result=await cindy.tasks.requestWriteAccess({taskId:coord.taskId,mode:wanted});
   if(!result.granted)return jobView(j);
   wv.state.coordinator=result.task;grantedAny=true;
  }
  if(grantedAny){j.phase='preparing';j.message='';await saveBatch(j);}
  return advanceBatch();
 }
 if(name==='resume_coordination'){
  const j=(await config()).batch;if(j?.mode!=='coordinator')return advanceBatch();
  if(batchWaves(j).some(w=>w.state.plan&&w.items.some(x=>!doneItem(x)&&!x.cancelRequested&&!x.prepared)))throw Error('旧批次的计划已冻结，无法补入未准备的作答。请先停止本批，再为遗漏题目开始新评测；已有成绩保留。');
  for(const w of batchWaves(j)){
   w.state.checks=0;w.state.lastCheckAt=0;w.state.approvalAcknowledgedAt=Date.now();
   delete w.state.dispatchPenalties;delete w.state.dispatchRotations;
   if(w.items.some(x=>x.removedByUser&&x.status==='cancelled'&&x.releaseRejectedAt&&!x.released))delete w.state.cancelNoticeSignature;
  }
  for(const item of j.items||[]){if(!item.released){delete item.releaseRejectedAt;delete item.releaseReason;}}
  delete j.configHealth;delete j.coordinatorQuotaRetries;delete j.retryAt;
  j.phase='coordinating';j.status='running';await saveBatch(j);return advanceBatch();
 }
 if(name==='cancel'){
  launchCancelled=true;downloadCancelled=true;
  const current=(await config()).batch;
  if(!current||!['running','stopping','needs_attention'].includes(current.status)){await cancelPreparation();return launching?{id:'preparation',status:'cancelled',phase:'cancelled',total:0,finished:0,items:[],message:'已停止准备。'}:jobView(current);}
  const saved=await updateConfig(c=>{if(c.batch?.id!==current.id)throw Error('评测批次已变化');return {...c,batch:{...c.batch,stopRequestedAt:Date.now(),status:'stopping',phase:'stopping',message:'已收到停止请求，正在结束当前操作；不再准备后续题目。'}};});
  const job=jobView(saved.batch);channel.postMessage({type:'job-progress',job});
  try{await cancelPreparation();}finally{void advanceBatch({afterCurrent:true}).catch(e=>progress('停止未完成：'+e.message));}return job;
 }
 if(name==='cancel_download'){await cancelPreparation();return {ok:true};}
 if(name==='online_install')return installQuestion(args);
 if(name==='online_inspect')return inspectQuestions(args,callId);
 if(name==='query')return advanceBatch();
 if(name==='export'){const r=await node('export',args,callId);const rel='exports/'+Date.now()+'-report.html';await checked(cindy.library({op:'write',path:rel,content:r.html}));const saved=await checked(cindy.library({op:'saveAs',path:rel,name:r.name}));return {saved:!saved.cancelled,path:rel};}
 if(name==='save_share_image'){
  const b64=typeof args?.pngBase64==='string'?args.pngBase64.trim():'';
  if(!b64.startsWith('iVBORw0KGgo')||b64.length>16*1024*1024)throw Error('分享图片数据无效或过大，请重新生成后重试。');
  const rawName=typeof args?.name==='string'?args.name.trim():'';
  const safeBase=(rawName.replace(/\.png$/i,'').replace(/[^a-zA-Z0-9\u4e00-\u9fff_-]+/g,'-').replace(/^-+|-+$/g,'')||'cindy-eval-standings').slice(0,80);
  const fileName=safeBase+'.png';
  const rel='exports/'+Date.now()+'-share.png';
  await checked(cindy.library({op:'write',path:rel,content:b64,encoding:'base64'}));
  const saved=await checked(cindy.library({op:'saveAs',path:rel,name:fileName}));
  return {saved:!saved.cancelled,path:rel,name:fileName};
 }
 if(name==='copy_share_image'){
  const b64=typeof args?.pngBase64==='string'?args.pngBase64.trim():'';
  if(!b64.startsWith('iVBORw0KGgo')||b64.length>16*1024*1024)throw Error('分享图片数据无效或过大，请重新生成后重试。');
  const res=await cindy.library({op:'clipboardWrite',content:b64,encoding:'base64'});
  if(res?.ok)return {copied:true,bytes:res.bytes};
  const unsupported=res?.errorCode==='UNSUPPORTED'||res?.reason==='IMPLEMENTATION_UNSUPPORTED';
  return {copied:false,unsupported,message:res?.message||''};
 }
 if(name==='pick_author_source_dir'){
  const r=await checked(cindy.pick({mode:'directory',title:'选择参考项目目录（仅读取结构摘要）'}));
  if(r.cancelled)return {cancelled:true};
  const info=await node('inspect_source_dir',{dir:r.path},callId);
  return {cancelled:false,...info};
 }
 if(name==='author_open'){
  const current=await config(),taskId=current.author?.taskId;
  if(!taskId)throw Error('当前没有可打开的出题任务');
  const caps=await hostCaps();
  if(!hostSupportsOpenTask(caps))return {opened:false,unsupported:true};
  await cindy.tasks.open({taskId,...(mobilePageId?{mobilePageId}:{})});
  return {opened:true,taskId};
 }
 if(name==='author_allow_write'){
  if(authorStarting||authorChecking)throw Error('已有出题任务正在启动，请等待完成。');
  authorStarting=true;
  try{
   const a=(await config()).author;
   if(!a||!a.pendingSend)throw Error('当前没有待授权的出题任务。');
   return await sendAuthor(a);
  }finally{authorStarting=false;}
 }
 if(name==='author_autofix'){
  if(authorStarting||authorChecking)throw Error('已有出题任务正在启动，请等待完成。');
  authorStarting=true;
  try{
   const c=await readyConfig(),a=c.author;
   if(!a||a.id!==args.id||a.revision!==args.revision)throw Error('出题身份已变化，请刷新后重试。');
   if(a.pendingCreate||a.pendingSend||a.status==='drafting')throw Error('出题派发或材料状态未知，请先继续出题核对结果。');
   if(!a.taskId||!a.handoff?.ready)throw Error('当前出题草稿未关联可自动修复的后台出题任务。');
   if(a.status!=='failed'||(a.calibration?.ok===true))throw Error('仅在出题或校准未通过时可发起自动修复。');
   if(a.runId){const run=await cindy.tasks.getRun({runId:a.runId});if(!run||run.runId!==a.runId||run.taskId!==a.taskId||!terminalRun(run))throw Error('出题仍在运行或状态未知，请稍后再试。');}
   if(a.taskId){
    let after;const seen=new Set();
    do{const page=await cindy.tasks.listRuns({taskId:a.taskId,...(after?{after}:{})});
     if(!Array.isArray(page.items)||page.items.some(r=>!r||r.taskId!==a.taskId||!terminalRun(r)))throw Error('出题仍在运行或状态未知，请稍后再试。');
     after=page.nextCursor;if(after&&seen.has(after))throw Error('出题仍在运行或状态未知，请稍后再试。');if(after)seen.add(after);
    }while(after);
   }
   await node('calibrate_idle',{id:a.id,revision:a.revision},callId);
   const task=await cindy.tasks.get({taskId:a.taskId});
   const prepared=await node('author_stage',{id:a.id,revision:a.revision,taskId:a.taskId,workspace:task.workingDir},callId);
   const fixAttempt=(a.fixAttempt||0)+1;
   const retryFrom=a.calibration?.ok===false?(a.retryFrom||a.calibration.checkId):undefined;
   const nextAuthor={
    ...a,
    status:'sending',
    error:null,
    fixAttempt,
    pendingRecollect:true,
    ...(retryFrom?{retryFrom}:{}),
    permissionPending:task.permissionMode==='plan',
    pendingSend:{
     taskId:a.taskId,
     requestKey:`author-fix:${a.id}:${a.revision}:${fixAttempt}`,
     expectedRevision:task.revision,
     text:formatCalibrationAutoFixPrompt(a,prepared.directory),
    },
   };
   await updateConfig(cur=>({...cur,author:nextAuthor}));
   return await sendAuthor(nextAuthor);
  }finally{authorStarting=false;}
 }
 if(name==='draft_preview'){
  const did=typeof args.draftId==='string'?args.draftId.trim():'',rev=typeof args.revision==='string'?args.revision.trim():'';
  draftIdentifier(did);draftIdentifier(rev);
  const c=await readyConfig();
  const detail=await node('inspect_question',{draftId:did,revision:rev,includeAuthor:false},callId);
  return {...detail,displayName:(c.draftNames||{})[did]||detail?.spec?.title||did};
 }
 if(name==='discard_draft'){
  if(authorStarting||authorChecking)throw Error('已有出题任务正在启动，请等待完成。');
  authorStarting=true;
  try{
   const did=typeof args.id==='string'?args.id.trim():'',rev=typeof args.revision==='string'?args.revision.trim():'';
   draftIdentifier(did);draftIdentifier(rev);
   const c=await readyConfig(),a=c.author,matching=a&&a.id===did&&a.revision===rev;
   if(matching){
    if(a.pendingCreate||a.pendingSend||a.status==='drafting')throw Error('出题派发或材料状态未知，请先继续出题核对结果。');
    if(a.runId){const run=await cindy.tasks.getRun({runId:a.runId});if(!run||run.runId!==a.runId||run.taskId!==a.taskId||!terminalRun(run))throw Error('出题仍在运行或状态未知，不能放弃草稿。');}
    if(a.taskId){
     let after;const seen=new Set();
     do{const page=await cindy.tasks.listRuns({taskId:a.taskId,...(after?{after}:{})});
      if(!Array.isArray(page.items)||page.items.some(r=>!r||r.taskId!==a.taskId||!terminalRun(r)))throw Error('出题仍在运行或状态未知，不能放弃草稿。');
      after=page.nextCursor;if(after&&seen.has(after))throw Error('出题仍在运行或状态未知，不能放弃草稿。');if(after)seen.add(after);
     }while(after);
    }
   }
   const res=await node('discard_draft',{id:did,revision:rev},callId);
   await updateConfig(cur=>{
    const nextTargets={...(cur.draftTargets||{})};delete nextTargets[did+'@'+rev];
    return {...cur,draftTargets:nextTargets,...(cur.author&&cur.author.id===did&&cur.author.revision===rev?{author:null}:{})};
   });
   return res;
  }finally{authorStarting=false;}
 }
 if(name==='save_custom_suite'){
  const suiteName=typeof args.name==='string'?args.name.trim().slice(0,60):'';
  if(!suiteName)throw Error('请填写自定义题库名称。');
  const desc=typeof args.description==='string'?args.description.trim().slice(0,160):'';
  const keys=[...new Set((Array.isArray(args.questionKeys)?args.questionKeys:[]).filter(k=>typeof k==='string'&&k.trim()).map(k=>k.trim()))];
  if(!keys.length)throw Error('请至少选择一道题目加入题库。');
  if(keys.length>100)throw Error('单个自定义题库最多包含 100 道题目。');
  const existingId=typeof args.id==='string'&&args.id.trim()?args.id.trim():null;
  let savedSuite=null;
  await updateConfig(c=>{
   const list=Array.isArray(c.customSuites)?[...c.customSuites]:[];
   const idx=existingId?list.findIndex(s=>s.id===existingId):-1;
   if(idx>=0){
    savedSuite={...list[idx],name:suiteName,description:desc,questionKeys:keys,updatedAt:new Date().toISOString()};
    list[idx]=savedSuite;
   }else{
    savedSuite={id:crypto.randomUUID(),name:suiteName,description:desc,questionKeys:keys,createdAt:new Date().toISOString()};
    list.push(savedSuite);
   }
   return {...c,customSuites:list};
  });
  return {ok:true,suite:savedSuite,bankId:'suite:'+savedSuite.id};
 }
 if(name==='delete_custom_suite'){
  const suiteId=typeof args.id==='string'?args.id.trim():'';
  if(!suiteId)throw Error('请指定要删除的自定义题库。');
  await updateConfig(c=>({...c,customSuites:(Array.isArray(c.customSuites)?c.customSuites:[]).filter(s=>s.id!==suiteId)}));
  return {ok:true,id:suiteId};
 }
 if(name==='rename_custom_question'){
  const key=typeof args.key==='string'?args.key.trim():'',newName=typeof args.name==='string'?args.name.trim().slice(0,60):'';
  if(!key.startsWith('custom:')||!key.includes('@'))throw Error('请指定有效的私人题目。');
  if(!newName)throw Error('请输入题目名称。');
  const qid=key.slice(7).split('@')[0];draftIdentifier(qid);
  await updateConfig(c=>({...c,draftNames:{...(c.draftNames||{}),[qid]:newName}}));
  return {ok:true,key,name:newName};
 }
 if(name==='delete_custom_question'){
  const key=typeof args.key==='string'?args.key.trim():'';
  if(!key.startsWith('custom:')||!key.includes('@'))throw Error('请指定有效的私人题目。');
  const current=await config();
  if(storageBusy)throw Error('存储清理正在进行，请稍后再试。');
  if(authorStarting||authorChecking)throw Error('已有出题任务正在进行，请稍后再试。');
  if(launching||regradeBusy||isQuestionActiveInBatch(current.batch,key))throw Error('当前正在评测或重评该题目，请完成后再删除。');
  storageBusy=true;
  try{
   const res=await node('delete_custom_question',{key},callId);
   await updateConfig(c=>{
    const nextSuites=(Array.isArray(c.customSuites)?c.customSuites:[]).map(s=>({...s,questionKeys:(s.questionKeys||[]).filter(k=>k!==key)})).filter(s=>s.questionKeys.length>0);
    return {...c,customSuites:nextSuites};
   });
   return res;
  }finally{storageBusy=false;}
 }
 if(name==='export_custom_bank'){
  const keys=[...new Set((Array.isArray(args.keys)?args.keys:[]).filter(k=>typeof k==='string'&&k.trim()).map(k=>k.trim()))];
  if(!keys.length)throw Error('请至少选择一道私人题目导出。');
  const bankName=typeof args.name==='string'&&args.name.trim()?args.name.trim().slice(0,60):'custom-eval-bank';
  const res=await node('export_custom_bank',{keys,name:bankName},callId);
  const rel='exports/'+Date.now()+'-'+res.fileName;
  await checked(cindy.library({op:'write',path:rel,content:res.zipBase64,encoding:'base64'}));
  const saved=await checked(cindy.library({op:'saveAs',path:rel,name:res.fileName}));
  return {saved:!saved.cancelled,path:rel,fileName:res.fileName,bytes:res.bytes,questionCount:res.questionCount};
 }
 if(name==='author'){
  if(authorStarting||authorChecking)throw Error('已有出题任务正在启动，请等待完成。');
  authorStarting=true;
  try{
  const current=(await config()).author;
  if(current?.pendingCreate)return await createAuthor(current);
  if(current?.pendingSend)return await sendAuthor(current);
  if(current?.status!=='drafting'&&await authorPending(current))throw Error('已有出题任务尚未结束，请等待完成后再创建。');
  await taskCapability();
  const c0=await readyConfig();
  const resuming=current?.status==='drafting';
  const hasFork=!resuming&&typeof args.forkFromQuestion==='string'&&args.forkFromQuestion.trim().length>0;
  let draftId,revision,draftArgs={...args,resume:resuming},forkMeta=null;
  if(resuming){
   draftId=current.id;revision=current.revision;
  }else if(hasFork){
   const srcKey=args.forkFromQuestion.trim();
   if(isQuestionActiveInBatch(c0.batch,srcKey))throw Error('当前批次正在评测该题目，请等待评测完成或停止后再基于该题创建修改草稿。');
   const resolved=await resolveInstalledQuestionOrPreview(srcKey,args,callId);
   if(resolved.downloadRequired)return resolved.downloadRequired;
   const bank=await node('bank',{},callId);
   const srcEntry=(bank.questions||[]).find(q=>q.key===resolved.installedKey);
   const baseId=srcEntry?.questionId||questionBaseId(resolved.installedKey);
   draftId=typeof args.id==='string'&&args.id.trim()?args.id.trim():baseId;
   const usedCustomKeys=(bank.questions||[]).filter(q=>q.key.startsWith('custom:')).map(q=>q.key.slice(7));
   revision=typeof args.revision==='string'&&args.revision.trim()?args.revision.trim():nextForkRevision(draftId,srcEntry?.revision||'v1',usedCustomKeys,c0.authorHistory);
   if(usedCustomKeys.includes(draftId+'@'+revision))throw Error('该版本已冻结发布，请填写新的版本号（或留空自动递增）。');
   draftArgs={...args,id:draftId,revision,forkFromQuestion:resolved.installedKey,resume:false};
   forkMeta={forkFromQuestion:srcKey};
  }else{
   draftId=args.id||'question-'+crypto.randomUUID();
   revision=args.revision||'v1';
   let nextRecords=args.records;
   if(typeof args.sourceSummary==='string'&&args.sourceSummary.trim()&&Array.isArray(nextRecords)){
    nextRecords=[...nextRecords,{sessionId:'selected-project-context',text:args.sourceSummary.trim().slice(0,55000)}];
   }
   draftArgs={...args,id:draftId,revision,records:nextRecords,resume:false};
  }
  draftIdentifier(draftId);draftIdentifier(revision);
  if(((await config()).authorHistory||[]).some(x=>x.id===draftId&&x.revision===revision))throw Error('此出题已结束并保留为历史，请使用新的题目标识或版本。');
  let authorRoute=resuming&&current.authorRoute&&typeof current.authorRoute==='object'?current.authorRoute:null,modelLabel=resuming?current.modelLabel||null:null;
  if(resuming&&current.forkFromQuestion&&!forkMeta)forkMeta={forkFromQuestion:current.forkFromQuestion};
  if(!resuming&&args.modelConfig&&typeof args.modelConfig==='object'){
   const caps=await hostCaps(),allowRemote=caps.remoteRoutes===true;
   const extraDeviceIds=validAgentDeviceId(args.modelConfig.agentDeviceId)?[args.modelConfig.agentDeviceId]:[];
   const models=await readModels(c0.customModels,{allowRemote,extraDeviceIds});
   const verified=verifiedConfiguration(args.modelConfig,models,allowRemote);
   authorRoute=taskRoute(verified);
   modelLabel=verified.model+(verified.effort&&verified.effort!=='default'?' · '+verified.effort:'');
  }
  const targetSuiteId=resuming?current.targetSuiteId||null:typeof args.targetSuiteId==='string'&&args.targetSuiteId.trim()?args.targetSuiteId.trim():null;
  const targetSuiteName=resuming?current.targetSuiteName||null:typeof args.targetSuiteName==='string'&&args.targetSuiteName.trim()?args.targetSuiteName.trim().slice(0,60):null;
  if(!resuming)await updateConfig(c=>({...c,author:{id:draftId,revision,status:'drafting',...(forkMeta||{}),...(modelLabel?{modelLabel}:{}),...(authorRoute?{authorRoute}:{}),...(targetSuiteId?{targetSuiteId}:{}),...(targetSuiteName?{targetSuiteName}:{})}}));
  const drafted=await node('draft',{...draftArgs,id:draftId,revision,resume:resuming},callId);
  if(drafted.status==='input_required'){
   const error='草稿材料缺失或不完整，请重新选择材料创建题目；原文件保留，尚未派发出题任务。';
   await updateConfig(c=>({...c,author:{id:draftId,revision,status:'failed',error}}));throw Error(error);
  }
  if(typeof args.name==='string'&&args.name.trim())await updateConfig(c=>({...c,draftNames:{...c.draftNames,[draftId]:args.name.trim().slice(0,60)}}));
  if(targetSuiteId||targetSuiteName)await updateConfig(c=>({...c,draftTargets:{...(c.draftTargets||{}),[draftId+'@'+revision]:{...(targetSuiteId?{suiteId:targetSuiteId}:{}),...(targetSuiteName?{suiteName:targetSuiteName}:{})}}}));
  const authorTitle=typeof args.name==='string'&&args.name.trim()?'评测工坊 · 出题：'+args.name.trim().slice(0,30):'评测工坊 · 创建题目';
  const author={
   id:draftId,revision,status:'creating',
   ...(typeof args.name==='string'&&args.name.trim()?{name:args.name.trim().slice(0,60)}:{}),
   ...(forkMeta||{}),
   ...(modelLabel?{modelLabel}:{}),
   ...(targetSuiteId?{targetSuiteId}:{}),
   ...(targetSuiteName?{targetSuiteName}:{}),
   pendingCreate:{requestKey:'author:'+draftId+':'+revision,title:authorTitle,isolatedWorkspace:true,...(authorRoute?{route:authorRoute}:{})},
  };
  await updateConfig(c=>({...c,author}));return await createAuthor(author);
  }finally{authorStarting=false;}
 }
 if(name==='list_models'){
  const caps=await hostCaps(),canUseRemoteRoutes=caps.remoteRoutes===true;
  const c=await readyConfig();
  const cat=await readCatalog(c.customModels,{allowRemote:canUseRemoteRoutes});
  let models=cat.models;
  if(args.includeHidden!==true)models=models.filter(m=>m.visible!==false);
  if(typeof args.harness==='string'&&args.harness.trim()){
   const want=normAgentKind(args.harness.trim().toLowerCase());
   models=models.filter(m=>normAgentKind(String(m.harness||'').toLowerCase())===want);
  }
  if(typeof args.query==='string'&&args.query.trim()){
   const needle=args.query.trim().toLowerCase();
   models=models.filter(m=>[m.model,m.label,m.provider,m.providerLabel,m.harness,m.harnessName,m.locationName,m.group].filter(Boolean).some(v=>String(v).toLowerCase().includes(needle)));
  }
  return {models,totalCount:cat.models.length,returnedCount:models.length,canUseRemoteRoutes,permissionModes:await permissionModes(),updatedAt:new Date().toISOString()};
 }
 if(name==='list_questions'){
  const c=await readyConfig(),{defaults,availableQuestions,...catalog}=await questionCatalog();
  const fullBank={defaults,official:catalog.official,questions:availableQuestions,errors:catalog.errors,catalogError:catalog.catalogError,onlineSuites:catalog.onlineSuites};
  const allBanks=buildBanksList(fullBank,c),allHistoricalBanks=buildHistoricalBanks(fullBank,c);
  let banks=allBanks,historicalBanks=allHistoricalBanks;
  if(typeof args.bankId==='string'&&args.bankId.trim()){
   const scope=resolveBankScope([...allBanks,...allHistoricalBanks],args.bankId);
   banks=allBanks.filter(b=>b.id===scope.bankId||b.questions?.some(q=>q.key===scope.bankId));
   historicalBanks=allHistoricalBanks.filter(b=>b.id===scope.bankId||b.questions?.some(q=>q.key===scope.bankId));
  }
  const drafts=await node('drafts',{},callId);
  let coverage;
  if(Array.isArray(args.configurations)&&args.configurations.length){
   const caps=await hostCaps(),allowRemote=caps.remoteRoutes===true;
   const extraDeviceIds=args.configurations.map(x=>x?.agentDeviceId).filter(validAgentDeviceId);
   const models=await readModels(c.customModels,{allowRemote,extraDeviceIds});
   const verified=args.configurations.map(x=>verifiedConfiguration(x,models,allowRemote));
   const perm=args.permissionMode??(caps.teamWorkerPermissions===true?'auto':undefined);
   const scopeQuestions=typeof args.bankId==='string'&&args.bankId.trim()?resolveBankScope([...allBanks,...allHistoricalBanks],args.bankId).questions:defaults;
   coverage=await node('missing_coverage',{questions:scopeQuestions,configurations:verified,...(perm?{permissionMode:perm}:{})},callId);
  }
  const author=c.author?{id:c.author.id,revision:c.author.revision,status:c.author.status,checkId:c.author.retryFrom||c.author.calibration?.checkId||null,canRetry:!!(c.author.retryFrom||c.author.calibration?.ok===false),error:c.author.error||null}:null;
  return {...catalog,questions:availableQuestions,banks,historicalBanks,drafts,author,...(coverage?{coverage}:{})};
 }
 if(name==='inspect_question'){
  const current=await config(),includeAuthor=args.includeAuthor===true;
  if(args.draftId||args.revision){
   if(typeof args.draftId!=='string'||!args.draftId.trim()||typeof args.revision!=='string'||!args.revision.trim())throw Error('查看草稿需要同时提供 draftId 和 revision。');
   if(includeAuthor&&isQuestionActiveInBatch(current.batch,args.draftId.trim()))throw Error('当前批次正在评测该题目，禁止读取作者评分器或参考答案，待评测结束后再查看。');
   return node('inspect_question',{draftId:args.draftId.trim(),revision:args.revision.trim(),includeAuthor},callId);
  }
  if(typeof args.key!=='string'||!args.key.trim())throw Error('请提供题目 key（来自 list_questions），或提供 draftId 与 revision 查看草稿。');
  if(includeAuthor&&isQuestionActiveInBatch(current.batch,args.key.trim()))throw Error('当前批次正在评测该题目，禁止读取作者评分器或参考答案，待评测结束后再查看。');
  const resolved=await resolveInstalledQuestionOrPreview(args.key.trim(),args,callId);
  if(resolved.downloadRequired)return resolved.downloadRequired;
  return node('inspect_question',{question:resolved.installedKey,includeAuthor},callId);
 }
 if(name==='get_standings'){
  try{await refreshMissingCosts({force:false,callId});}catch{}
  const c=await readyConfig(),bank=await questionCatalog(),banks=[...buildBanksList(bank,c),...buildHistoricalBanks(bank,c)];
  const scope=resolveBankScope(banks,args.bankId,args.questionKey);
  const mode=args.mode==='average'?'average':'latest';
  const result=await node('standings',{
   questions:scope.questions,
   title:scope.title,
   mode,
   ...(typeof args.batchId==='string'&&args.batchId.trim()?{batchId:args.batchId.trim()}:{}),
   ...(args.collapseEfforts!==undefined?{collapseEfforts:!!args.collapseEfforts}:{}),
   ...(args.includeQuestionMatrix!==undefined?{includeQuestionMatrix:!!args.includeQuestionMatrix}:{}),
  },callId);
  return {bankId:scope.bankId,...result};
 }
 if(name==='get_evaluation_status'){
  if(args.advance!==false)await advanceBatch();
  const c=await config(),batch=c.batch||null,job=jobView(batch);
  if(!job)return {hasBatch:false,batch:null,liveScoreboard:[],nextActionHint:'idle'};
  let coordinator=null;
  if(args.includeCoordinator!==false&&job.coordinatorTaskId){
   try{coordinator=await action('coordinator_inspect',{},callId);}catch{}
  }
  return {hasBatch:true,batch:job,liveScoreboard:buildLiveScoreboard(batch),...(coordinator?{coordinator}:{}),nextActionHint:nextBatchHint(batch)};
 }
 if(name==='start_evaluation'){
  const c=await readyConfig(),caps=await hostCaps(),allowRemote=caps.remoteRoutes===true;
  if(!Array.isArray(args.configurations)||!args.configurations.length)throw Error('请至少提供一组模型配置（可先调用 list_models 获取有效模型列表）。');
  const extraDeviceIds=args.configurations.map(x=>x?.agentDeviceId).filter(validAgentDeviceId);
  const models=await readModels(c.customModels,{allowRemote,extraDeviceIds});
  const verified=args.configurations.map(x=>verifiedConfiguration(x,models,allowRemote));
  const uniqueConfigs=[...new Map(verified.map(cfg=>[configIdentity(cfg),cfg])).values()];
  const permissionMode=args.permissionMode??'auto';
  if(!(await permissionModes()).includes(permissionMode))throw Error('当前 Cindy 不支持所选权限，请更新 Cindy 或改用 Auto');
  const bank=await questionCatalog(),banks=buildBanksList(bank,c);
  let targetQuestionObjs,targetKeys;
  if(Array.isArray(args.questions)&&args.questions.length){
   targetKeys=[...new Set(args.questions.filter(k=>typeof k==='string'&&k.trim()).map(k=>k.trim()))];
   if(!targetKeys.length)throw Error('至少选择一道题');
   const byKey=new Map();
   for(const b of banks)for(const q of b.questions||[]){byKey.set(q.key,q);if(q.installedKey)byKey.set(q.installedKey,q);}
   for(const q of bank.questions||[])if(!byKey.has(q.key))byKey.set(q.key,q);
   targetQuestionObjs=targetKeys.map(k=>byKey.get(k)||{key:k,questionId:questionBaseId(k),unresolved:true});
  }else{
   const scope=resolveBankScope(banks,args.bankId||'default');
   targetQuestionObjs=scope.questions;
   targetKeys=scope.questions.map(q=>q.key);
   if(!targetKeys.length)throw Error(`题库 ${scope.bankId} 下没有可用题目。`);
  }
  let plannedQuestions=targetKeys,plannedIndexes;
  if(args.missingOnly===true){
   const permForCov=caps.teamWorkerPermissions===true?permissionMode:undefined;
   const cov=await node('missing_coverage',{questions:targetQuestionObjs,configurations:uniqueConfigs,...(permForCov?{permissionMode:permForCov}:{})},callId);
   if(cov.missingPairs===0){
    return {status:'already_complete',queuedCount:0,totalPairs:cov.totalPairs,alreadyScoredPairs:cov.alreadyScoredPairs,message:'所选配置在目标题目上均已有有效成绩，无需重复评测。'};
   }
   plannedQuestions=cov.questions;
   plannedIndexes=cov.configurationIndexes;
  }
  const plannedRuns=plannedIndexes?plannedIndexes.reduce((n,list)=>n+list.length,0):plannedQuestions.length*uniqueConfigs.length;
  const preview=await action('preview_download',{questions:plannedQuestions},callId);
  const conf=verifyDownloadConfirmation(preview,args);
  if(!conf.ok){
   return {status:'download_required',reason:conf.reason,...preview,plannedRuns,missingOnly:args.missingOnly===true,message:downloadConfirmationMessage(conf.reason,preview,'batch')};
  }
  const job=await action('start',{
   questions:plannedQuestions,
   configurations:uniqueConfigs,
   ...(plannedIndexes?{configurationIndexes:plannedIndexes}:{}),
   concurrency:args.concurrency??null,
   permissionMode,
   downloadConfirmed:conf.allowDownload,
   ...(conf.expectedIndexId?{expectedIndexId:conf.expectedIndexId}:{}),
   ...(conf.expectedIndexIds?{expectedIndexIds:conf.expectedIndexIds}:{}),
  },callId);
  return {status:'started',batchId:job.id,plannedRuns,missingOnly:args.missingOnly===true,job};
 }
 if(name==='update_evaluation_models'){
  if(!['add','remove'].includes(args.action))throw Error('action 必须是 add 或 remove。');
  if(!Array.isArray(args.configurations)||!args.configurations.length)throw Error('请至少提供一组模型配置。');
  if(args.action==='add')return action('batch_add_models',{configurations:args.configurations},callId);
  let cancelled=0,stopping=0,alreadySettled=0,lastJob=null;
  for(const cfg of args.configurations){
   const res=await action('batch_remove_config',cfg,callId);
   cancelled+=res.cancelled||0;stopping+=res.stopping||0;if(res.alreadySettled)alreadySettled++;
   lastJob=res.job||lastJob;
  }
  return {ok:true,action:'remove',removedConfigs:args.configurations.length,cancelled,stopping,alreadySettled,job:lastJob};
 }
 if(name==='control_evaluation'){
  const op=args.action;
  if(op==='stop')return action('cancel',{},callId);
  if(op==='resume')return action('resume_coordination',{},callId);
  if(op==='allow_write')return action('allow_write',{},callId);
  if(op==='reveal_coordinator')return action('coordinator_set_hidden',{hidden:false},callId);
  if(op==='hide_coordinator')return action('coordinator_set_hidden',{hidden:true},callId);
  if(op==='open_coordinator')return action('coordinator_open',{taskId:args.taskId},callId,mobilePageId);
  throw Error('action 必须是 stop、resume、allow_write、reveal_coordinator、hide_coordinator 或 open_coordinator。');
 }
 if(name==='list_runs'){
  let rows=await node('runs',{},callId);
  const hasFilter=args&&(args.bankId||args.questionKey||args.batchId||args.status||args.model||Number.isInteger(args.limit));
  if(!hasFilter)return rows;
  if(args.bankId||args.questionKey){
   const c=await readyConfig(),bank=await questionCatalog(),banks=[...buildBanksList(bank,c),...buildHistoricalBanks(bank,c)];
   const scope=resolveBankScope(banks,args.bankId,args.questionKey);
   const allowed=new Set(scope.questions.map(q=>JSON.stringify([q.questionId||questionBaseId(q.key),q.revision||'',q.releaseHash||'',q.distributionHash||''])));
   rows=rows.filter(r=>allowed.has(JSON.stringify([r.questionId||'',r.revision||'',r.releaseHash||'',r.distributionHash||''])));
  }
  if(typeof args.batchId==='string'&&args.batchId.trim())rows=rows.filter(r=>r.batchId===args.batchId.trim());
  if(typeof args.status==='string'&&args.status.trim())rows=rows.filter(r=>r.status===args.status.trim());
  if(typeof args.model==='string'&&args.model.trim()){const m=args.model.trim().toLowerCase();rows=rows.filter(r=>String(r.model||'').toLowerCase().includes(m));}
  rows.sort((a,b)=>(Date.parse(b.gradedAt||b.createdAt||'')||0)-(Date.parse(a.gradedAt||a.createdAt||'')||0));
  if(Number.isInteger(args.limit)&&args.limit>0)rows=rows.slice(0,args.limit);
  return rows;
 }
 if(name==='export_report'){
  const format=args.format==='poster_svg'?'poster_svg':'html';
  const hasScope=!!(args.bankId||args.questionKey||args.standings);
  const hasRunIds=Array.isArray(args.runIds)&&args.runIds.length>0;
  if(!hasScope&&!hasRunIds)throw Error('请提供 bankId、questionKey 或 runIds 以导出报告。');
  let exportParams={...args,format};
  if(hasScope&&!args.standings){
   const c=await readyConfig(),bank=await questionCatalog(),banks=[...buildBanksList(bank,c),...buildHistoricalBanks(bank,c)];
   const scope=resolveBankScope(banks,args.bankId,args.questionKey);
   const locale=await hostLocale();
   const title=scope.isDefault&&locale!=='zh-CN'?'Cindy Practical Evaluation Bank':scope.title;
   exportParams.standings={title,mode:args.mode==='average'?'average':'latest',questions:scope.questions};
  }
  const result=await node('export',exportParams,callId);
  if(args.saveToLibrary===true){
   const ext=format==='poster_svg'?'share.svg':'report.html';
   const rel='exports/'+Date.now()+'-'+ext;
   await checked(cindy.library({op:'write',path:rel,content:format==='poster_svg'?result.svg:result.html}));
   return {...result,libraryPath:rel};
  }
  return result;
 }
 if(name==='prepare_run'){const current=await config(),allowRemote=(await hostCaps()).remoteRoutes===true;const configItem=verifiedConfiguration(args,await readModels(current.customModels,{allowRemote,extraDeviceIds:validAgentDeviceId(args.agentDeviceId)?[args.agentDeviceId]:[]}),allowRemote);return node('prepare',{...args,...configItem,question:(await resolveQuestions([args.question]))[0]},callId);}
 if(['calibrate_question','create_question_draft','freeze','freeze_question'].includes(name)){
  if(authorStarting||authorChecking)throw Error('已有出题任务正在启动，请等待完成。');
  authorStarting=true;
  try{
   const isFreeze=name==='freeze'||name==='freeze_question';
   const current=await config(),a=current.author,matching=a&&a.id===args.id&&a.revision===args.revision;
   if((current.authorHistory||[]).some(x=>x.id===args.id&&x.revision===args.revision))throw Error('此出题已结束并保留为历史，请使用新的题目标识或版本。');
   let freezeDraft=null;
   if(isFreeze){
    freezeDraft=(await node('drafts',{},callId)).find(x=>x.checkId===args.checkId);
    if(freezeDraft&&(current.authorHistory||[]).some(x=>x.id===freezeDraft.id&&x.revision===freezeDraft.revision))throw Error('此出题已结束并保留为历史，请使用新的题目标识或版本。');
   }
   if(name==='create_question_draft'){
    draftIdentifier(args.id);draftIdentifier(args.revision);
    const hasFork=typeof args.forkFromQuestion==='string'&&args.forkFromQuestion.trim().length>0;
    const hasRecords=Array.isArray(args.records)&&args.records.length>0;
    if(hasFork&&hasRecords)throw Error('records 与 forkFromQuestion 不能同时提供，请二选一。');
    if((!matching&&await authorPending(a))||(matching&&(a.runId||a.pendingCreate||a.pendingSend)))throw Error('已有出题任务尚未结束，请等待完成后再创建。');
    let draftArgs={...args,resume:!!matching};
    if(hasFork){
     const srcKey=args.forkFromQuestion.trim();
     if(isQuestionActiveInBatch(current.batch,srcKey))throw Error('当前批次正在评测该题目，请等待评测完成或停止后再基于该题创建修改草稿。');
     const resolved=await resolveInstalledQuestionOrPreview(srcKey,args,callId);
     if(resolved.downloadRequired)return resolved.downloadRequired;
     draftArgs={...draftArgs,forkFromQuestion:resolved.installedKey};
    }
    await updateConfig(c=>({...c,author:{id:args.id,revision:args.revision,status:'drafting'}}));
    const result=await node('draft',draftArgs,callId);
    if(result.status==='input_required'){
     const error='草稿材料缺失或不完整，请重新选择材料创建题目；原文件保留，尚未派发出题任务。';
     await updateConfig(c=>({...c,author:{id:args.id,revision:args.revision,status:'failed',error}}));throw Error(error);
    }
    if(typeof args.name==='string'&&args.name.trim()){
     await updateConfig(c=>({...c,draftNames:{...c.draftNames,[args.id]:args.name.trim().slice(0,60)},author:{...c.author,status:'completed'}}));
    }else{
     await updateConfig(c=>({...c,author:{...c.author,status:'completed'}}));
    }
    return result;
   }
   if(name==='calibrate_question'&&matching&&a.handoff)await collectAuthor(a);
   const result=await node(name==='calibrate_question'?'calibrate':isFreeze?'freeze':'draft',name==='calibrate_question'&&matching&&a.retryFrom?{...args,retryFrom:a.retryFrom}:isFreeze?{checkId:args.checkId}:args,callId);
   if(name==='calibrate_question'){
    if(matching)await updateConfig(c=>{const author={...c.author,...calibrationState(result)};delete author.retryFrom;return {...c,author};});
    notifyCalibrationRoutineEvent(args.id,args.revision,result);
   }
   if(isFreeze){
    const qid=freezeDraft?.id||String(result?.key||'').replace(/^custom:/,'').split('@')[0];
    const qrev=freezeDraft?.revision||String(result?.key||'').replace(/^custom:/,'').split('@')[1]||'';
    const wantSuiteId=typeof args.suiteId==='string'&&args.suiteId.trim()?args.suiteId.trim():null;
    const wantSuiteName=typeof args.suiteName==='string'&&args.suiteName.trim()?args.suiteName.trim().slice(0,60):null;
    let suiteBankId=null;
    await updateConfig(c=>{
     const next={...c};
     if(typeof args.name==='string'&&args.name.trim()&&qid)next.draftNames={...(c.draftNames||{}),[qid]:args.name.trim().slice(0,60)};
     if(result?.key&&(wantSuiteId||wantSuiteName)){
      const suites=Array.isArray(c.customSuites)?c.customSuites.map(s=>({...s,questionKeys:[...(s.questionKeys||[])]})):[];
      let target=wantSuiteId?suites.find(s=>s.id===wantSuiteId):suites.find(s=>s.name===wantSuiteName);
      if(target){
       if(!target.questionKeys.includes(result.key))target.questionKeys.push(result.key);
       target.updatedAt=new Date().toISOString();
      }else if(wantSuiteName){
       target={id:crypto.randomUUID(),name:wantSuiteName,description:'',questionKeys:[result.key],createdAt:new Date().toISOString()};
       suites.push(target);
      }
      if(target){next.customSuites=suites;suiteBankId='suite:'+target.id;}
     }
     if(c.draftTargets&&qid&&qrev&&c.draftTargets[qid+'@'+qrev]){
      const dt={...c.draftTargets};delete dt[qid+'@'+qrev];next.draftTargets=dt;
     }
     if(c.author&&qid&&qrev&&c.author.id===qid&&c.author.revision===qrev&&c.author.status==='calibrated'){
      next.author=null;
     }
     return next;
    });
    return suiteBankId?{...result,suiteBankId}:result;
   }
   return result;
  }finally{authorStarting=false;}
 }
 throw Error('Unknown action');
}
const inflightSettled=new Set();
channel.onmessage=async({data:m})=>{if(m?.type!=='request'||typeof m.id!=='string')return;if(!inflight.has(m.id)){const mobilePageId=typeof m.mobilePageId==='string'&&m.mobilePageId?m.mobilePageId:undefined;const p=action(m.action,m.args,undefined,mobilePageId).then(result=>({ok:true,result}),e=>({ok:false,message:e.message}));p.finally(()=>inflightSettled.add(m.id));inflight.set(m.id,p);if(inflight.size>200){for(const k of inflight.keys()){if(inflightSettled.has(k)){inflight.delete(k);inflightSettled.delete(k);if(inflight.size<=200)break;}}}}channel.postMessage({type:'response',id:m.id,...await inflight.get(m.id)});};
cindy.onHostMessage(async msg=>{if(msg.type==='routine-subscriptions'){await syncRoutineSubscriptions(msg.subscriptions);return;}if(msg.type==='event'&&msg.name==='download-progress'){if(msg.data?.id===activeDownload)channel.postMessage({type:'download-progress',...msg.data});return;}if(msg.type!=='tool-call')return;try{const result=await action(msg.tool,msg.args,msg.callId);await cindy.send({type:'tool-result',callId:msg.callId,ok:true,result});}catch(e){await cindy.send({type:'tool-result',callId:msg.callId,ok:false,errorCode:'EVALUATION_ERROR',message:e.message});}});
