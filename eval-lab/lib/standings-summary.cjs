'use strict';
const {aggregate,configKey,questionKey,value}=require('../standings.js');
const EvalCharts=require('../charts.js');
const EvalShareCard=require('../share-card.js');
const {publicResult}=require('./core.cjs');
const {translate}=require('../i18n.js');

const roundNum=(n,digits=4)=>Number.isFinite(n)?Number(n.toFixed(digits)):null;

function compactParetoPoint(pt){
 if(!pt)return null;
 return {
  model:pt.row?.model||pt.name,
  harness:pt.row?.harness||null,
  effort:pt.row?.effort||null,
  ...(pt.row?.executedEffort?{executedEffort:pt.row.executedEffort}:{}),
  ...(pt.row?.fast?{fast:pt.row.fast}:{}),
  ...(pt.row?.permissionMode?{permissionMode:pt.row.permissionMode}:{}),
  ...(pt.row?.agentDeviceId?{agentDeviceId:pt.row.agentDeviceId}:{}),
  ...(pt.row?.agentDeviceIds?.length?{agentDeviceIds:pt.row.agentDeviceIds}:{}),
  complete:!!pt.complete,
  scorePct:roundNum(pt.scorePct,2),
  total:roundNum(pt.total,4),
  required:pt.required,
  avgCostUSD:roundNum(pt.avgCostUSD,4),
  avgDurationSeconds:roundNum(pt.avgDurationSeconds,2),
 };
}

function summarizePareto(entries,axis){
 const xOf=axis==='cost'?(e=>e.avgCostUSD):(e=>e.avgDurationSeconds);
 const valid=[],missing=[];
 for(const e of entries){
  const x=xOf(e);
  if(Number.isFinite(x)&&x>0)valid.push(e);
  else missing.push(e);
 }
 const missingModels=missing.map(e=>({
  model:e.row?.model||e.name,
  effort:e.row?.effort||null,
  scorePct:roundNum(e.scorePct,2),
  answered:e.answered,
  required:e.required,
  ...(axis==='cost'&&Number.isInteger(e.row?.costKnownCount)?{costKnownCount:e.row.costKnownCount}:{}),
 }));
 if(valid.length<2)return {axis,available:false,frontier:[],frontierKeys:new Set(),picks:{},missingCount:missing.length,missingModels};
 const pts=valid.map(e=>({...e,x:xOf(e),y:e.scorePct}));
 const res=EvalCharts.computePareto(pts);
 return {
  axis,
  available:true,
  frontier:res.frontier.map(compactParetoPoint),
  frontierKeys:res.frontierKeys,
  picks:{
   efficient:compactParetoPoint(res.picks?.efficient),
   balanced:compactParetoPoint(res.picks?.balanced),
   top:compactParetoPoint(res.picks?.top),
  },
  missingCount:missing.length,
  missingModels,
 };
}

function summarizeEffortScaling(entries){
 const costScaling=EvalCharts.analyzeEffortScaling(entries,'cost');
 const timeScaling=EvalCharts.analyzeEffortScaling(entries,'time');
 const timeByGroup=new Map(timeScaling.groups.map(g=>[g.groupKey,g]));
 return costScaling.groups.map(g=>{
  const tg=timeByGroup.get(g.groupKey);
  const sample=g.best.row||{};
  const devs=[...new Set(g.tiers.flatMap(t=>Array.isArray(t.row?.agentDeviceIds)&&t.row.agentDeviceIds.length?t.row.agentDeviceIds:[t.row?.agentDeviceId||'local']))];
  const deviceFields=devs.length===1&&devs[0]!=='local'?{agentDeviceId:devs[0]}:devs.length>1?{...(sample.agentDeviceId?{agentDeviceId:sample.agentDeviceId}:{}),agentDeviceIds:devs}:{};
  return {
   model:sample.model||g.name,
   harness:sample.harness||null,
   provider:sample.provider||null,
   ...deviceFields,
   ...(sample.permissionMode?{permissionMode:sample.permissionMode}:{}),
   ...(g.speed?{fast:g.speed==='ultrafast'?'ultrafast':true}:{}),
   bestEffort:g.best.row?.effort||null,
   tiers:g.tiers.map(t=>({
    effort:t.row?.effort||null,
    ...(t.row?.executedEfforts?.length?{executedEfforts:t.row.executedEfforts}:{}),
    complete:!!t.complete,
    scorePct:roundNum(t.scorePct,2),
    avgCostUSD:roundNum(t.avgCostUSD,4),
    avgDurationSeconds:roundNum(t.avgDurationSeconds,2),
    costDominated:costScaling.dominatedByKey.has(t.key),
    timeDominated:timeScaling.dominatedByKey.has(t.key),
   })),
   costInflection:g.dominated.length?{
    sweetSpotEffort:g.sweetSpot?.row?.effort||null,
    sweetSpotScorePct:roundNum(g.sweetSpot?.scorePct,2),
    sweetSpotAvgCostUSD:roundNum(g.sweetSpot?.avgCostUSD,4),
    dominatedEfforts:g.dominated.map(d=>d.entry.row?.effort).filter(Boolean),
   }:null,
   timeInflection:tg&&tg.dominated.length?{
    sweetSpotEffort:tg.sweetSpot?.row?.effort||null,
    sweetSpotScorePct:roundNum(tg.sweetSpot?.scorePct,2),
    sweetSpotAvgDurationSeconds:roundNum(tg.sweetSpot?.avgDurationSeconds,2),
    dominatedEfforts:tg.dominated.map(d=>d.entry.row?.effort).filter(Boolean),
   }:null,
  };
 });
}

function summarizeStandings(rawRuns,questions,options={}){
 const mode=options.mode==='average'?'average':'latest';
 const includeDetails=options.includeQuestionMatrix!==false;
 const filteredRuns=options.batchId?rawRuns.filter(r=>r.batchId===options.batchId):rawRuns;
 const groups=aggregate(filteredRuns,questions||[],mode);
 const entries=EvalCharts.enrichRows(groups,{
  label:g=>g.model,
  effort:g=>g.executedEfforts?.length?g.effort+' → '+g.executedEfforts.join('/'):g.effort,
 });
 const entryByKey=new Map(entries.map(e=>[e.key,e]));
 const collapse=options.collapseEfforts!==undefined?!!options.collapseEfforts:EvalCharts.shouldAutoCollapseEfforts(entries);
 const costScatterPool=EvalCharts.visibleEntriesForScatter(entries,collapse,[],{axis:'cost'});
 const timeScatterPool=EvalCharts.visibleEntriesForScatter(entries,collapse,[],{axis:'time'});
 const costPareto=summarizePareto(costScatterPool.filter(e=>e.avgCostUSD!=null).length>=2?costScatterPool:entries,'cost');
 const timePareto=summarizePareto(timeScatterPool.filter(e=>e.avgDurationSeconds!=null).length>=2?timeScatterPool:entries,'time');

 let rank=0;
 const standings=groups.map(g=>{
  const e=entryByKey.get(g.key);
  const assignedRank=g.complete?++rank:null;
  const missingQuestions=g.details.filter(d=>d.score===null).map(d=>({
   key:d.question.key||`${d.question.questionId}@${d.question.revision}`,
   questionId:d.question.questionId||String(d.question.key||'').split(':').pop().split('@')[0],
   title:d.question.title||d.question.questionId||'',
   recentBlocked:!!d.recentBlocked,
  }));
  const row={
   rank:assignedRank,
   complete:g.complete,
   model:g.model,
   harness:g.harness,
   effort:g.effort,
   ...(g.executedEffort?{executedEffort:g.executedEffort}:{}),
   ...(g.executedEfforts?.length?{executedEfforts:g.executedEfforts}:{}),
   provider:g.provider,
   ...(g.agentDeviceId?{agentDeviceId:g.agentDeviceId}:{}),
   ...(g.agentDeviceIds?.length?{agentDeviceIds:g.agentDeviceIds}:{}),
   ...(g.fast?{fast:g.fast}:{}),
   ...(g.permissionMode?{permissionMode:g.permissionMode}:{}),
   total:roundNum(g.total,4),
   required:g.required,
   scorePct:g.required?roundNum((g.total/g.required)*100,2):0,
   answered:g.answered,
   missingCount:missingQuestions.length,
   ...(missingQuestions.length?{missingQuestions}:{}),
   avgDurationSeconds:roundNum(e?.avgDurationSeconds,2),
   totalDurationSeconds:roundNum(g.totalDurationSeconds,2),
   avgCostUSD:roundNum(e?.avgCostUSD,4),
   costUSD:roundNum(g.costUSD,4),
   ...(g.costUSD==null&&g.costKnownCount>0?{costKnownCount:g.costKnownCount}:{}),
   ...(g.costApproximate?{costApproximate:true}:{}),
   avgTokens:e?.avgTokens!=null?Math.round(e.avgTokens):null,
   totalTokens:g.totalTokens,
   isCostFrontier:costPareto.frontierKeys.has(g.key),
   isSpeedFrontier:timePareto.frontierKeys.has(g.key),
   attempts:g.attempts,
   ...(g.interruptedCount?{interruptedCount:g.interruptedCount,interruptedGapSeconds:g.interruptedGapSeconds||0}:{}),
   runIds:g.runIds,
  };
  if(includeDetails){
   row.details=g.details.map(d=>({
    key:d.question.key||`${d.question.questionId}@${d.question.revision}`,
    questionId:d.question.questionId||String(d.question.key||'').split(':').pop().split('@')[0],
    title:d.question.title||d.question.questionId||'',
    revision:d.question.revision||'',
    score:d.score===null?null:roundNum(d.score,4),
    ...(d.metrics?{metrics:d.metrics}:{}),
    durationSeconds:roundNum(d.durationSeconds,2),
    attempts:d.records.length,
    recentBlocked:!!d.recentBlocked,
    ...(d.interrupted?{interrupted:true}:{}),
   }));
  }
  return row;
 });

 const completePool=entries.filter(e=>e.complete);
 const kpiPool=completePool.length?completePool:entries;
 const top=entries[0]||null;
 const cheapest=[...kpiPool].filter(e=>e.avgCostUSD!=null&&e.avgCostUSD>0).sort((a,b)=>a.avgCostUSD-b.avgCostUSD)[0]||null;
 const fastest=[...kpiPool].filter(e=>e.avgDurationSeconds!=null&&e.avgDurationSeconds>0).sort((a,b)=>a.avgDurationSeconds-b.avgDurationSeconds)[0]||null;

 const qKeySet=new Set((questions||[]).filter(q=>!q.unresolved).map(questionKey));
 const matchingRuns=filteredRuns.filter(r=>qKeySet.has(questionKey(r)));
 const statusCounts={total:matchingRuns.length,graded:0,failed:0,environment_invalid:0,cancelled:0,prepared:0};
 for(const r of matchingRuns){
  if(Object.hasOwn(statusCounts,r.status))statusCounts[r.status]++;
 }

 const effortScaling=summarizeEffortScaling(entries);
 return {
  title:options.title||'',
  mode,
  questionCount:(questions||[]).length,
  totalConfigs:standings.length,
  completeConfigs:standings.filter(s=>s.complete).length,
  collapseEfforts:collapse,
  kpis:{
   topScore:compactParetoPoint(top),
   balancedCostPick:costPareto.picks?.balanced||null,
   lowestCost:compactParetoPoint(cheapest),
   fastestTime:compactParetoPoint(fastest),
  },
  pareto:{
   cost:{available:costPareto.available,frontier:costPareto.frontier,picks:costPareto.picks,missingCount:costPareto.missingCount,...(costPareto.missingModels.length?{missingModels:costPareto.missingModels}:{})},
   time:{available:timePareto.available,frontier:timePareto.frontier,picks:timePareto.picks,missingCount:timePareto.missingCount,...(timePareto.missingModels.length?{missingModels:timePareto.missingModels}:{})},
  },
  ...(effortScaling.length?{effortScaling}:{}),
  standings,
  runSummary:statusCounts,
 };
}

function computeMissingCoverage(rawRuns,questions,configurations,permissionMode){
 const qs=Array.isArray(questions)?questions:[];
 const cfgs=(Array.isArray(configurations)?configurations:[]).map(c=>({
  model:c.model,
  harness:c.harness,
  effort:c.effort,
  provider:c.provider,
  ...(c.agentDeviceId?{agentDeviceId:c.agentDeviceId}:{}),
  ...(c.fast==='ultrafast'?{fast:'ultrafast'}:c.fast===true?{fast:true}:{}),
  ...(permissionMode?{permissionMode}:c.permissionMode?{permissionMode:c.permissionMode}:{}),
 }));
 const cfgKeys=cfgs.map(configKey);
 const scored=new Set();
 for(const r of rawRuns||[]){
  if(value(r)!==null)scored.add(questionKey(r)+'\0'+configKey(r));
 }
 const missingQuestions=[];
 const configurationIndexes=[];
 const byQuestion=[];
 let alreadyScoredPairs=0,missingPairs=0;
 for(const q of qs){
  const qk=questionKey(q);
  const missingIdx=[];
  for(let i=0;i<cfgKeys.length;i++){
   if(!q.unresolved&&scored.has(qk+'\0'+cfgKeys[i]))alreadyScoredPairs++;
   else{missingPairs++;missingIdx.push(i);}
  }
  byQuestion.push({
   key:q.key,
   questionId:q.questionId||String(q.key||'').split(':').pop().split('@')[0],
   title:q.title||q.key,
   unresolved:!!q.unresolved,
   scoredConfigs:cfgKeys.length-missingIdx.length,
   missingConfigs:missingIdx.length,
  });
  if(missingIdx.length){
   missingQuestions.push(q.key);
   configurationIndexes.push(missingIdx);
  }
 }
 return {
  totalQuestions:qs.length,
  totalConfigs:cfgs.length,
  totalPairs:qs.length*cfgs.length,
  alreadyScoredPairs,
  missingPairs,
  questions:missingQuestions,
  configurationIndexes,
  byQuestion,
 };
}

function exportPosterSvg(rawRuns,options={}){
 if(!Array.isArray(options.questions)||!options.questions.length||options.questions.length>1000)throw Error('Invalid standings options');
 const mode=options.mode==='average'?'average':'latest';
 const locale=options.locale==='zh-CN'?'zh-CN':'en';
 const theme=options.theme==='dark'?'dark':'light';
 const t=(text,params)=>translate(locale,text,params);
 const safeRows=(rawRuns||[]).map(publicResult);
 const groups=aggregate(safeRows,options.questions,mode);
 if(!groups.length)throw Error('No graded results available for the selected scope');
 const model=EvalShareCard.buildShareCardModel(groups,{
  t,
  title:options.title||t('模型成绩'),
  subtitle:options.subtitle||t('真实工程任务 · 独立自动化验收 · 客观分值评测'),
  mode,
  questionCount:options.questions.length,
  ...(options.collapseEfforts!==undefined?{collapseEfforts:!!options.collapseEfforts}:{}),
  ...(Number.isInteger(options.maxRows)&&options.maxRows>0?{maxRows:Math.min(30,options.maxRows)}:{}),
  includePareto:options.includePareto!==false,
 });
 const rendered=EvalShareCard.renderShareCardSVG(model,{t,theme});
 return {
  format:'poster_svg',
  svg:rendered.svg,
  width:rendered.width,
  height:rendered.height,
  name:EvalShareCard.buildShareFilename(options.title||'standings',theme,'svg'),
  summary:{
   title:model.title,
   mode,
   theme,
   questionCount:model.questionCount,
   totalConfigs:model.totalConfigs,
   visibleConfigs:model.visibleConfigs,
   completeConfigs:groups.filter(g=>g.complete).length,
   topScore:model.kpis[0]||null,
  },
 };
}

module.exports={summarizeStandings,computeMissingCoverage,exportPosterSvg};
