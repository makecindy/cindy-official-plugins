/* Shared by the settings page and exported reports. No host access. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.EvalStandings=api;})(globalThis,()=>{
 const configKey=r=>JSON.stringify([r.model,r.harness,r.effort,r.provider,...(r.fast==='ultrafast'?['ultrafast']:r.fast===true?['fast']:[]),...(r.permissionMode?[r.permissionMode]:[])]);
 const configTags=(r,t=x=>x)=>[...(r.fast==='ultrafast'?['Ultrafast']:r.fast===true?['Fast']:[]),...(r.permissionMode==='bypassPermissions'?[t('完全权限')]:r.permissionMode==='auto'?[t('Auto 审批')]:[])];
 const questionKey=q=>JSON.stringify([q.questionId||q.key?.split(':').pop().split('@')[0],q.revision,q.releaseHash||'',q.distributionHash||'']);
 const stamp=r=>Date.parse(r.gradedAt||r.createdAt||'')||0;
 const newest=(a,b)=>stamp(b)-stamp(a)||String(b.runId).localeCompare(String(a.runId));
 const value=r=>{if(r.status!=='graded'||(r.scoreExact==null&&r.score==null))return null;const p=String(r.scoreExact??r.score??'').split('/').map(Number);const n=p.length===2?p[0]/p[1]:p[0];return Number.isFinite(n)&&n>=0&&n<=1?n:null;};
 const formatTokens=n=>!Number.isFinite(n)||n<=0?null:n>=1e6?(n/1e6).toFixed(2)+'M':n>=1e3?(n/1e3).toFixed(1)+'K':String(Math.round(n));
 const fmtNum=n=>{const a=Math.abs(n);if(Number.isInteger(n)||a>=1000)return String(Math.round(n));if(a>=100)return String(Math.round(n*10)/10);if(a>=10)return String(Math.round(n*100)/100);return String(Math.round(n*1000)/1000);};
 const formatMetric=(m,gateFailed='未过门禁')=>{if(!m||!Number.isFinite(m.value))return '';const unit=m.unit||'',sep=unit&&!/^[×x%]/.test(unit)?' ':'';let delta='';if(Number.isFinite(m.baseline)&&m.baseline>0){const ratio=m.value/m.baseline;if(Number.isFinite(ratio)){if(m.direction==='lower'&&m.value<m.baseline)delta=` (-${((1-ratio)*100).toFixed(1)}%)`;else if(m.direction==='higher'&&m.value>m.baseline&&unit!=='×'&&unit!=='x')delta=` (+${((ratio-1)*100).toFixed(1)}%)`;}}return `${m.label||m.id}: ${fmtNum(m.value)}${sep}${unit}${delta}${m.gatePassed===false?' ['+gateFailed+']':m.beatTarget?' ★':''}`;};
 function mergeMetrics(selected){
  const validEntry=m=>m&&typeof m==='object'&&typeof m.id==='string'&&Number.isFinite(m.value);
  if(!selected.length||!selected.every(r=>Array.isArray(r.metrics)&&r.metrics.length&&r.metrics.every(validEntry)))return null;
  if(selected.length===1)return selected[0].metrics;
  const base=selected[0].metrics;
  if(!selected.every(r=>r.metrics.length===base.length&&r.metrics.every((m,i)=>m.id===base[i].id)))return null;
  return base.map((m,i)=>{
   const avgVal=selected.reduce((n,r)=>n+r.metrics[i].value,0)/selected.length;
   const avgScore=selected.reduce((n,r)=>n+(r.metrics[i].score??0),0)/selected.length;
   const gatePassed=selected.every(r=>r.metrics[i].gatePassed!==false);
   return {...m,value:avgVal,score:avgScore,gatePassed,beatTarget:gatePassed&&(m.direction==='lower'?avgVal<m.target:avgVal>m.target)};
  });
 }
 function observedDevices(rows){
  const sorted=[...(rows||[])].sort(newest);
  const locs=[...new Set(sorted.map(r=>typeof r.agentDeviceId==='string'&&r.agentDeviceId?r.agentDeviceId:'local'))];
  const latest=sorted[0]&&typeof sorted[0].agentDeviceId==='string'&&sorted[0].agentDeviceId?sorted[0].agentDeviceId:null;
  if(locs.length===1)return locs[0]!=='local'?{agentDeviceId:locs[0]}:{};
  if(locs.length>1)return {...(latest?{agentDeviceId:latest}:{}),agentDeviceIds:locs};
  return {};
 }
 function aggregate(runs,questions,mode='latest'){
  const qs=[...new Map(questions.map(q=>[questionKey(q),q])).values()];const keys=new Set(qs.filter(q=>!q.unresolved).map(questionKey));
  const groups=new Map();for(const r of runs){if(!keys.has(questionKey(r)))continue;const k=configKey(r);if(!groups.has(k))groups.set(k,[]);groups.get(k).push(r);}
  return [...groups].map(([key,rs])=>{
   const details=qs.map(q=>{const all=rs.filter(r=>questionKey(r)===questionKey(q)).sort(newest),valid=all.filter(r=>value(r)!==null),selected=mode==='average'?valid:valid.slice(0,1),dur=selected.length&&selected.every(r=>Number.isFinite(r.durationSeconds)&&r.durationSeconds>=0)?selected.reduce((n,r)=>n+r.durationSeconds,0)/selected.length:null;return {question:q,records:all,selected,score:selected.length?selected.reduce((n,r)=>n+value(r),0)/selected.length:null,metrics:mergeMetrics(selected),durationSeconds:dur,recentBlocked:all[0]?.status==='environment_invalid',interrupted:selected.some(r=>r.interrupted===true)};});
   const used=details.flatMap(d=>d.selected),complete=details.length>0&&details.every(d=>d.score!==null);
   const executedEfforts=[...new Set(used.map(r=>typeof r.executedEffort==='string'?r.executedEffort.trim():'').filter(e=>e&&e!=='default'&&e!==rs[0].effort))];
   const interruptedCount=used.filter(r=>r.interrupted===true).length;
   const interruptedGapSeconds=used.reduce((n,r)=>n+(Number.isFinite(r.interruptedGapSeconds)&&r.interruptedGapSeconds>0?r.interruptedGapSeconds:0),0);
   const allCost=used.length>0&&used.every(r=>Number.isFinite(r.costUSD));
   const costKnownCount=details.filter(d=>d.selected.length>0&&d.selected.every(r=>Number.isFinite(r.costUSD))).length;
   const costApproximate=allCost&&used.some(r=>r.costBasis==='host-session-estimate'||r.costBasis==='reference-estimate');
   const devices=observedDevices(used.length?used:rs);
   return {key,model:rs[0].model,harness:rs[0].harness,provider:rs[0].provider,effort:rs[0].effort,...(executedEfforts.length?{executedEfforts,...(executedEfforts.length===1?{executedEffort:executedEfforts[0]}:{})}:{}),...(interruptedCount>0?{interruptedCount,...(interruptedGapSeconds>0?{interruptedGapSeconds:Math.round(interruptedGapSeconds)}:{})}:{}),...devices,...(rs[0].fast==='ultrafast'?{fast:'ultrafast'}:rs[0].fast===true?{fast:true}:{}),...(rs[0].permissionMode?{permissionMode:rs[0].permissionMode}:{}),details,complete,required:qs.length,answered:details.filter(d=>d.score!==null).length,total:details.reduce((n,d)=>n+(d.score??0),0),updatedAt:Math.max(0,...used.map(stamp)),runIds:used.map(r=>r.runId),attempts:rs.length,totalDurationSeconds:used.length&&used.every(r=>Number.isFinite(r.durationSeconds)&&r.durationSeconds>=0)?used.reduce((n,r)=>n+r.durationSeconds,0):null,totalTokens:used.length&&used.every(r=>Number.isFinite(r.totalTokens)&&r.totalTokens>0)?used.reduce((n,r)=>n+r.totalTokens,0):null,costUSD:allCost?used.reduce((n,r)=>n+r.costUSD,0):null,costKnownCount,...(costApproximate?{costApproximate:true}:{})};
  }).sort((a,b)=>Number(b.complete)-Number(a.complete)||(a.complete?b.total-a.total:b.answered-a.answered)||b.updatedAt-a.updatedAt||a.key.localeCompare(b.key));
 }
 return {aggregate,questionKey,configKey,configTags,observedDevices,stamp,value,formatTokens,formatMetric};
});
