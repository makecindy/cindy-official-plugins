'use strict';
const crypto = require('node:crypto');
const {configKey,configTags,questionKey}=require('../standings.js');
const sha = x => crypto.createHash('sha256').update(x).digest('hex');
function candidateHash(files){
 if(!files||typeof files!=='object'||Array.isArray(files))return null;
 const entries=Object.entries(files).filter(([name,hash])=>name.startsWith('candidate/')&&typeof hash==='string'&&hash).sort(([a],[b])=>a.localeCompare(b));
 if(!entries.length)return null;
 return sha(JSON.stringify(Object.fromEntries(entries)));
}
const id = x => { if(typeof x !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(x)) throw Error('Invalid identifier'); return x; };
const gcd=(a,b)=>b?gcd(b,a%b):a;
function fraction(n,d=1n){n=BigInt(n);d=BigInt(d);if(d<=0n)throw Error('Invalid denominator');const g=gcd(n<0n?-n:n,d);return {n:n/g,d:d/g};}
function parse(s){if(!/^\d+(\/\d+)?$/.test(String(s)))throw Error('Weights must be positive rational numbers');return fraction(...String(s).split('/'));}
const add=(a,b)=>fraction(a.n*b.d+b.n*a.d,a.d*b.d);
const mul=(a,b)=>fraction(a.n*b.n,a.d*b.d);
const exact=a=>a.d===1n?String(a.n):`${a.n}/${a.d}`;
function parseSpec(s){
 id(s.id);id(s.revision);id(s.scoringVersion);
 if(!s.title || !Array.isArray(s.groups)||!s.groups.length)throw Error('Missing question fields');
 let total=fraction(0), groups=new Set(), items=new Set(), metrics=new Set();
 for(const g of s.groups){id(g.id);if(groups.has(g.id))throw Error('Duplicate group');groups.add(g.id);
  const w=parse(g.weight);if(w.n<=0n)throw Error('Invalid weight');total=add(total,w);
  if(g.mode==='metric'){
   if(g.items!==undefined)throw Error('Invalid metric group');
   const m=g.metric;
   if(!m||typeof m!=='object'||Array.isArray(m))throw Error('Invalid metric group');
   id(m.id);if(metrics.has(m.id))throw Error('Duplicate metric');metrics.add(m.id);
   if(!['lower','higher'].includes(m.direction)||!Number.isFinite(m.baseline)||!Number.isFinite(m.target)||!Number.isFinite(m.baseline-m.target))throw Error('Invalid metric specification');
   if(m.direction==='lower'?!(m.target<m.baseline):!(m.target>m.baseline))throw Error('Invalid metric bounds');
   const scale=m.scale??'linear';
   if(!['linear','log'].includes(scale)||(scale==='log'&&(!(m.baseline>0&&m.target>0)||Math.log(m.baseline)===Math.log(m.target))))throw Error('Invalid metric scale');
   if(m.label!==undefined&&(typeof m.label!=='string'||!m.label.trim()||m.label.length>80))throw Error('Invalid metric label');
   if(m.unit!==undefined&&(typeof m.unit!=='string'||m.unit.length>24))throw Error('Invalid metric unit');
   if(g.gate!==undefined){
    if(!Array.isArray(g.gate)||!g.gate.length)throw Error('Invalid metric gate');
    const local=new Set();for(const i of g.gate){id(i);if(local.has(i))throw Error('Duplicate assessment item');local.add(i);items.add(i);}
   }
  }else if(['ratio','all'].includes(g.mode)&&Array.isArray(g.items)&&g.items.length){
   const local=new Set();for(const i of g.items){id(i);if(local.has(i))throw Error('Duplicate assessment item');local.add(i);items.add(i);}
  }else throw Error('Invalid group');
 }
 if(exact(total)!=='1')throw Error('Weights must sum to one');return {items,metrics};
}
function validateSpec(s){return parseSpec(s).items;}
function metricRatio(m,val){
 if(typeof val!=='number'||!Number.isFinite(val))throw Error('Invalid metric value');
 const scale=m.scale??'linear';
 if(m.direction==='lower'){
  if(val>=m.baseline)return 0;if(val<=m.target)return 1;
  if(scale==='log')return val<=0?1:(Math.log(m.baseline)-Math.log(val))/(Math.log(m.baseline)-Math.log(m.target));
  return (m.baseline-val)/(m.baseline-m.target);
 }
 if(val<=m.baseline)return 0;if(val>=m.target)return 1;
 if(scale==='log')return val<=0?0:(Math.log(val)-Math.log(m.baseline))/(Math.log(m.target)-Math.log(m.baseline));
 return (val-m.baseline)/(m.target-m.baseline);
}
function score(s,items,metrics){
 const {items:expected,metrics:expectedMetrics}=parseSpec(s);
 if(expected.size>0){
  if(!items||typeof items!=='object'||Array.isArray(items)||Object.keys(items).length!==expected.size||[...expected].some(k=>!Object.hasOwn(items,k)||typeof items[k]!=='boolean'))throw Error('Missing or invalid assessment result');
 }else if(items!==undefined&&items!==null&&(typeof items!=='object'||Array.isArray(items)||Object.keys(items).length!==0))throw Error('Missing or invalid assessment result');
 if(expectedMetrics.size>0){
  if(!metrics||typeof metrics!=='object'||Array.isArray(metrics)||Object.keys(metrics).length!==expectedMetrics.size||[...expectedMetrics].some(k=>!Object.hasOwn(metrics,k)||typeof metrics[k]!=='number'||!Number.isFinite(metrics[k])))throw Error('Missing or invalid metric result');
 }else if(metrics!==undefined&&metrics!==null&&(typeof metrics!=='object'||Array.isArray(metrics)||Object.keys(metrics).length!==0))throw Error('Missing or invalid metric result');
 let total=fraction(0);const metricRows=[];
 for(const g of s.groups){
  if(g.mode==='metric'){
   const m=g.metric,val=metrics[m.id],gatePassed=!g.gate||g.gate.every(k=>items[k]===true);
   const rawRatio=gatePassed?metricRatio(m,val):0;
   if(!Number.isFinite(rawRatio))throw Error('Invalid metric ratio');
   const ratio=Math.max(0,Math.min(1,rawRatio));
   let milli=Math.round(ratio*1000);
   if(ratio<1&&milli>=1000)milli=999;
   total=add(total,mul(parse(g.weight),fraction(milli,1000n)));
   metricRows.push({id:m.id,label:m.label?m.label.trim():m.id,unit:m.unit||'',direction:m.direction,value:val,baseline:m.baseline,target:m.target,score:milli/1000,gatePassed,beatTarget:gatePassed&&(m.direction==='lower'?val<m.target:val>m.target)});
  }else{
   const n=g.items.filter(k=>items[k]).length;total=add(total,mul(parse(g.weight),g.mode==='all'?fraction(n===g.items.length?1:0):fraction(n,g.items.length)));
  }
 }
 const out={exact:exact(total),value:Number(total.n)/Number(total.d)};
 if(metricRows.length)out.metrics=metricRows;
 return out;
}
const escape=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const formatTokens=n=>!Number.isFinite(n)||n<=0?null:n>=1e6?(n/1e6).toFixed(2)+'M':n>=1e3?(n/1e3).toFixed(1)+'K':String(Math.round(n));
function sanitizeMetrics(list){
 if(!Array.isArray(list)||!list.length)return null;
 const out=[];
 for(const m of list.slice(0,20)){
  if(!m||typeof m!=='object'||typeof m.id!=='string'||!Number.isFinite(m.value)||!Number.isFinite(m.baseline)||!Number.isFinite(m.target)||!Number.isFinite(m.score))continue;
  out.push({id:m.id.slice(0,96),label:String(m.label||m.id).slice(0,80),unit:String(m.unit||'').slice(0,24),direction:m.direction==='higher'?'higher':'lower',value:m.value,baseline:m.baseline,target:m.target,score:m.score,gatePassed:m.gatePassed!==false,beatTarget:!!m.beatTarget});
 }
 return out.length?out:null;
}
function formatMetricNumber(n){
 if(!Number.isFinite(n))return '';
 const a=Math.abs(n);
 if(Number.isInteger(n)||a>=1000)return String(Math.round(n));
 if(a>=100)return String(Math.round(n*10)/10);
 if(a>=10)return String(Math.round(n*100)/100);
 return String(Math.round(n*1000)/1000);
}
function formatMetric(m,gateFailedText='未过门禁'){
 if(!m||!Number.isFinite(m.value))return '';
 const unit=m.unit||'',sep=unit&&!/^[×x%]/.test(unit)?' ':'';
 let delta='';
 if(Number.isFinite(m.baseline)&&m.baseline>0){
  const ratio=m.value/m.baseline;
  if(Number.isFinite(ratio)){
   if(m.direction==='lower'&&m.value<m.baseline)delta=` (-${((1-ratio)*100).toFixed(1)}%)`;
   else if(m.direction==='higher'&&m.value>m.baseline&&unit!=='×'&&unit!=='x')delta=` (+${((ratio-1)*100).toFixed(1)}%)`;
  }
 }
 return `${m.label||m.id}: ${formatMetricNumber(m.value)}${sep}${unit}${delta}${m.gatePassed===false?' ['+gateFailedText+']':m.beatTarget?' ★':''}`;
}
function publicResult(r){const execEff=typeof r.executedEffort==='string'&&r.executedEffort.trim()&&r.executedEffort.trim()!=='default'&&r.executedEffort.trim()!==r.effort?r.executedEffort.trim():null;const intr=r.interrupted===true?{interrupted:true,...(Number.isInteger(r.interruptionCount)&&r.interruptionCount>0?{interruptionCount:r.interruptionCount}:{}),...(Number.isFinite(r.interruptedGapSeconds)&&r.interruptedGapSeconds>=0?{interruptedGapSeconds:Math.round(r.interruptedGapSeconds)}:{})}:{};return {sourceKey:typeof r.bank==='string'?sha(r.bank):null,runId:r.runId,batchId:r.batchId??null,createdAt:r.createdAt??null,gradedAt:r.gradedAt??null,question:r.title,questionId:r.questionId,revision:r.revision,releaseHash:r.releaseHash,distributionHash:r.distributionHash,model:r.model,harness:r.harness,effort:r.effort,...(execEff?{executedEffort:execEff}:{}),provider:r.provider,...(typeof r.agentDeviceId==='string'&&r.agentDeviceId?{agentDeviceId:r.agentDeviceId}:{}),...(r.fast==='ultrafast'?{fast:'ultrafast'}:r.fast===true?{fast:true}:{}),...(PERMISSION_MODES.includes(r.permissionMode)?{permissionMode:r.permissionMode}:{}),status:r.status,score:r.score??null,scoreExact:r.scoreExact??null,metrics:sanitizeMetrics(r.metrics),durationSeconds:r.durationSeconds??null,queueSeconds:r.queueSeconds??null,gradingSeconds:r.gradingSeconds??null,timingBasis:r.timingBasis??'unknown',...intr,reason:r.status==='environment_invalid'?'环境未满足要求，详细诊断保留在本地。':r.status==='failed'?'本次未完成，详细诊断保留在本地。':null,totalTokens:Number.isFinite(r.totalTokens)&&r.totalTokens>0?Math.round(r.totalTokens):null,costUSD:r.costUSD??null,costBasis:r.costBasis??'unknown',executionChannel:r.executionChannel??'unknown',...(typeof r.regradedFromRunId==='string'&&r.regradedFromRunId?{regradedFromRunId:r.regradedFromRunId}:{}),...(typeof r.originRunId==='string'&&r.originRunId?{originRunId:r.originRunId}:{}),...(typeof r.originBatchId==='string'&&r.originBatchId?{originBatchId:r.originBatchId}:{}),...(typeof r.regradedFromBatchId==='string'&&r.regradedFromBatchId?{regradedFromBatchId:r.regradedFromBatchId}:{}),...(typeof r.regradedFromRevision==='string'&&r.regradedFromRevision?{regradedFromRevision:r.regradedFromRevision}:{})};}
function totals(rows){
 const required=new Set(rows.map(questionKey));const configs=new Map();
 for(const r of rows){const key=configKey(r);if(!configs.has(key))configs.set(key,[]);configs.get(key).push(r);}
 return [...configs.values()].map(rs=>{const by=new Map();for(const r of rs){const k=questionKey(r);if(!by.has(k))by.set(k,[]);by.get(k).push(r);}const complete=by.size===required.size&&[...by.values()].every(a=>a.length===1&&a[0].status==='graded'&&a[0].scoreExact!=null);let total=fraction(0);if(complete)for(const r of rs)total=add(total,parse(r.scoreExact));const {provider,model,harness,effort,fast,permissionMode,agentDeviceId}=rs[0];return {provider,model,harness,effort,fast,permissionMode,...(agentDeviceId?{agentDeviceId}:{}),complete,total:complete?exact(total):null,required:required.size};});
}
function report(runs,locale='zh-CN'){
 const {translate,runStatus}=require('../i18n.js'),t=text=>translate(locale,text);
 const rows=runs.map(publicResult),providers=new Map(),sourceKey=r=>JSON.stringify([r.provider,r.agentDeviceId||'']);for(const r of rows)if(!providers.has(sourceKey(r)))providers.set(sourceKey(r),providers.size+1);const source=r=>t('来源')+' '+providers.get(sourceKey(r)),effort=r=>[r.executedEffort?r.effort+' → '+r.executedEffort:r.effort,...configTags(r,t)].join(' · ');const summary=totals(rows).map(r=>'<p>'+escape(r.model)+' / '+escape(effort(r))+' / '+escape(r.harness)+' / '+escape(source(r))+'：'+(r.complete?escape(r.total)+' / '+r.required:t('未生成总分（缺题、无效结果或重复样本）'))+'</p>').join('');const body=rows.map(r=>`<tr><td>${escape(r.question)}<small>${escape(r.revision)}</small></td><td>${escape(r.model)}<small>${escape(r.harness)} · ${escape(effort(r))} · ${escape(source(r))}</small></td><td>${r.status==='graded'?escape(r.scoreExact)+' / 1':escape(runStatus(locale,r.status))}${r.metrics?'<small>'+r.metrics.map(m=>escape(formatMetric(m,t('未过门禁')))).join(' · ')+'</small>':''}${r.reason?'<small>'+escape(t(r.reason))+'</small>':''}</td><td>${r.durationSeconds==null?t('未知'):escape(r.durationSeconds)+' s'}<small>${t('排队')} ${r.queueSeconds==null?t('未知'):escape(r.queueSeconds)+' s'} · ${t('评分')} ${r.gradingSeconds==null?t('未知'):escape(r.gradingSeconds)+' s'}</small>${r.interrupted?'<small>'+escape(t('含应用重启中断'))+(r.interruptedGapSeconds>0?' (~'+escape(r.interruptedGapSeconds)+' s)':'')+'</small>':''}</td><td>${r.totalTokens==null?t('未知'):escape(formatTokens(r.totalTokens))}</td><td>${r.costUSD==null?t('未知'):'$'+escape(r.costUSD)}${r.costBasis==='host-session-estimate'?'<small>'+t('宿主估算')+'</small>':''}</td></tr>`).join('');
 return `<!doctype html><html lang="${locale==='zh-CN'?'zh-CN':'en'}"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${t("评测成绩")}</title><style>body{font:15px/1.6 system-ui;background:#f8f8f6;color:#262626;max-width:1000px;margin:32px auto;padding:0 20px}table{border-collapse:collapse;width:100%}td,th{text-align:left;padding:12px;border-bottom:1px solid #aaa}small{display:block;opacity:.7}.table{overflow:auto}@media(prefers-color-scheme:dark){body{background:#1f1f1e;color:#eee}}</style><h1>${t("评测成绩")}</h1><p>${t("每题 1 分，按冻结考核点完成度计分。不同版本分开比较；未知费用不记为零。作答耗时按宿主首个模型活动至终态的观测区间统计，不代表纯计算时间。结果来自本地评测，非第三方认证。")}</p>${summary}<div class="table"><table><thead><tr><th>${t("题目")}</th><th>${t("模型 / 框架 / 强度")}</th><th>${t("得分")}</th><th>${t("耗时")}</th><th>${t("Token 用量")}</th><th>${t("费用 USD")}</th></tr></thead><tbody>${body}</tbody></table></div><p>${t("报告不包含原始任务记录、源码、文件路径或账号标识。")}</p></html>`;
}
// Worker permissions a batch can pin; older records without one stay unlabelled.
const PERMISSION_MODES=['auto','bypassPermissions'];
module.exports={sha,candidateHash,id,validateSpec,score,report,publicResult,totals,formatTokens,formatMetric,PERMISSION_MODES};
