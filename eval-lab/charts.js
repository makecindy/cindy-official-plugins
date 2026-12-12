/* Shared benchmark horizontal comparison & Pareto frontier engine for the History page and standalone shared HTML reports. Zero external dependencies, CSP-safe pure HTML/CSS + SVG. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.EvalCharts=api;})(globalThis,()=>{
 const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const defaultT=(s,p)=>p?String(s).replace(/\{(\w+)\}/g,(_,k)=>p[k]??''):String(s);
 const FAMILIES=[
  {id:'anthropic',label:'Anthropic',color:'#b86443',re:/claude|opus|sonnet|haiku|fable/i},
  {id:'openai',label:'OpenAI',color:'var(--chart-openai,#262626)',solid:'#262626',re:/\bgpt|codex|\bo[134](?:[-.\s]|$)|chatgpt/i},
  {id:'google',label:'Google',color:'#1e8e4a',re:/gemini|gemma|palm/i},
  {id:'xai',label:'xAI',color:'#6d4cc7',re:/grok/i},
  {id:'deepseek',label:'DeepSeek',color:'#2563eb',re:/deepseek/i},
  {id:'alibaba',label:'Alibaba',color:'#ea6a0a',re:/qwen|qwq/i},
  {id:'meta',label:'Meta',color:'#0284c7',re:/llama|muse/i},
  {id:'kimi',label:'Kimi',color:'#4f46e5',re:/kimi|moonshot/i},
  {id:'minimax',label:'MiniMax',color:'#e11d48',re:/minimax/i},
  {id:'mistral',label:'Mistral',color:'#dc2626',re:/mistral|codestral|devstral|mixtral|pixtral/i},
  {id:'zhipu',label:'Zhipu',color:'#0891b2',re:/\bglm|chatglm/i},
 ];
 const OTHER_FAMILY={id:'other',label:'Other',color:'#64748b'};
 function inferFamily(model){
  const s=String(model||'');
  for(const f of FAMILIES)if(f.re.test(s))return f;
  return OTHER_FAMILY;
 }
 function fmtDurationShort(sec){
  if(!Number.isFinite(sec)||sec<0)return '—';
  if(sec<60)return Math.round(sec)+'s';
  const m=sec/60;
  if(m<10)return m.toFixed(1)+'m';
  if(m<60)return Math.round(m)+'m';
  return (m/60).toFixed(1)+'h';
 }
 function fmtCostShort(usd){
  if(!Number.isFinite(usd)||usd<=0)return '—';
  if(usd<0.01)return '$'+usd.toFixed(4);
  if(usd<0.1)return '$'+usd.toFixed(3);
  if(usd<10)return '$'+usd.toFixed(2);
  if(usd<100)return '$'+usd.toFixed(1);
  return '$'+Math.round(usd);
 }
 function fmtCostTotal(usd){
  if(!Number.isFinite(usd)||usd<0)return '—';
  if(usd>0&&usd<0.01)return '$'+usd.toFixed(4);
  if(usd>0&&usd<0.1)return '$'+usd.toFixed(3);
  return '$'+usd.toFixed(2);
 }
 function fmtTokensShort(n){
  if(!Number.isFinite(n)||n<=0)return '—';
  if(n>=1e6)return (n/1e6).toFixed(n>=10e6?1:2)+'M';
  if(n>=1e3)return (n/1e3).toFixed(n>=100e3?0:1)+'K';
  return String(Math.round(n));
 }
 function truncate(str,max){
  const s=String(str||'');
  return s.length>max?s.slice(0,Math.max(1,max-1))+'…':s;
 }
 function modelGroupKey(r){
  return JSON.stringify([r.model||'',r.harness||'',r.provider||'',r.agentDeviceId||'',r.permissionMode||'']);
 }
 function perQuestionAverage(questions,metric,allowZero=true){
  if(!questions.length)return null;
  let sum=0;
  for(const {selected} of questions){
   let total=0;
   for(const attempt of selected){
    const value=attempt[metric];
    if(!Number.isFinite(value)||value<0||(!allowZero&&value===0))return null;
    total+=value;
   }
   sum+=total/selected.length;
  }
  return sum>0?sum/questions.length:null;
 }
 function enrichRows(rows,opts={}){
  const list=(rows||[]).filter(r=>(Number(r?.answered)||0)>0);
  const permSet=new Set(list.map(r=>r.permissionMode||null));
  const mixedPerm=permSet.size>1;
  const getLabel=opts.label||(r=>r.model);
  const getEffort=opts.effort||(r=>r.executedEfforts?.length?r.effort+'→'+r.executedEfforts.join('/'):r.effort||'');
  const getTags=opts.tags||((r,mp)=>[...(r.fast==='ultrafast'?['Ultrafast']:r.fast===true?['Fast']:[]),...(mp&&r.permissionMode?[r.permissionMode]:[])]);
  const getShortLabel=opts.shortLabel||(r=>{
   const name=getLabel(r),eff=getEffort(r),rawTags=getTags(r,mixedPerm);
   const extra=[eff,...rawTags].filter(Boolean).join(' · ');
   return extra?`${name} (${extra})`:name;
  });
  return list.map(r=>{
   const answered=Number(r.answered)||0,required=Number(r.required)||0;
   const scorePct=required>0?(r.total/required)*100:0;
   const avgScorePct=answered>0?(r.total/answered)*100:0;
   const questions=r.details.filter(d=>d.selected.length);
   const avgDurationSeconds=perQuestionAverage(questions,'durationSeconds');
   const avgCostUSD=perQuestionAverage(questions,'costUSD');
   const avgTokens=perQuestionAverage(questions,'totalTokens',false);
   const fam=inferFamily(r.model);
   const effortText=getEffort(r);
   const tags=getTags(r,mixedPerm).filter(Boolean);
   const variantLabel=[effortText,...tags].filter(Boolean).join(' · ');
   return {
    row:r,
    key:r.key||`${r.model}|${r.effort}|${r.harness}`,
    groupKey:modelGroupKey(r),
    name:getLabel(r),
    effortText,
    tags,
    variantLabel,
    shortLabel:getShortLabel(r),
    family:fam,
    complete:!!r.complete,
    answered,
    required,
    total:Number(r.total)||0,
    scorePct,
    avgScorePct,
    totalDurationSeconds:Number.isFinite(r.totalDurationSeconds)&&r.totalDurationSeconds>=0?r.totalDurationSeconds:null,
    avgDurationSeconds,
    costUSD:Number.isFinite(r.costUSD)&&r.costUSD>0?r.costUSD:null,
    avgCostUSD,
    costApproximate:!!r.costApproximate,
    totalTokens:Number.isFinite(r.totalTokens)&&r.totalTokens>0?r.totalTokens:null,
    avgTokens,
   };
  });
 }
 const compareBestScore=(a,b)=>
  Number(b.complete)-Number(a.complete)||
  b.scorePct-a.scorePct||
  b.total-a.total||
  (a.avgCostUSD??Infinity)-(b.avgCostUSD??Infinity)||
  (a.avgDurationSeconds??Infinity)-(b.avgDurationSeconds??Infinity);

 function groupEntriesByModel(entries){
  const map=new Map();
  for(const e of entries||[]){
   if(!map.has(e.groupKey))map.set(e.groupKey,[]);
   map.get(e.groupKey).push(e);
  }
  const groups=[];
  for(const [groupKey,members]of map){
   const sorted=[...members].sort(compareBestScore);
   groups.push({groupKey,best:sorted[0],siblings:sorted.slice(1),members:sorted});
  }
  return groups;
 }
 function hasMultiEffortModels(entries){
  return groupEntriesByModel(entries).some(g=>g.members.length>1);
 }
 function shouldAutoCollapseEfforts(entries,threshold=5){
  return (entries?.length||0)>threshold&&hasMultiEffortModels(entries);
 }
 const EFFORT_RANK={default:0,minimal:1,low:2,medium:3,high:4,xhigh:5,max:6,ultra:7};
 function effortOrderValue(e){
  const raw=String(e?.row?.effort||'').trim().toLowerCase();
  return Object.hasOwn(EFFORT_RANK,raw)?EFFORT_RANK[raw]:99;
 }
 function analyzeEffortScaling(entries,axis='cost'){
  const xOf=axis==='cost'?(e=>e.avgCostUSD):(e=>e.avgDurationSeconds);
  // Speed mode (Fast/Ultrafast) is a separate axis from reasoning effort: split each model group by it,
  // and only keep sub-groups that really span two or more distinct efforts.
  const speedOf=e=>e.row?.fast==='ultrafast'?'ultrafast':e.row?.fast===true?'fast':'';
  const groups=[];
  for(const g of groupEntriesByModel(entries||[])){
   const bySpeed=new Map();
   for(const m of g.members){const k=speedOf(m);if(!bySpeed.has(k))bySpeed.set(k,[]);bySpeed.get(k).push(m);}
   for(const [speed,members]of bySpeed){
    if(members.length<2||new Set(members.map(m=>String(m.row?.effort||'').trim().toLowerCase())).size<2)continue;
    groups.push({groupKey:g.groupKey+'|'+speed,speed,best:members[0],siblings:members.slice(1),members});
   }
  }
  const dominatedByKey=new Map();
  const analyzed=[];
  for(const g of groups){
   const tiers=[...g.members].sort((a,b)=>{
    const ra=effortOrderValue(a),rb=effortOrderValue(b);
    if(ra!==rb)return ra-rb;
    const xa=xOf(a),xb=xOf(b);
    if(Number.isFinite(xa)&&Number.isFinite(xb)&&xa!==xb)return xa-xb;
    return String(a.row?.effort||'').localeCompare(String(b.row?.effort||''));
   });
   const plottedTiers=tiers.filter(e=>{const x=xOf(e);return Number.isFinite(x)&&x>0;}).map(e=>({...e,x:xOf(e),y:e.scorePct}));
   const dominated=[];
   for(const b of plottedTiers){
    let bestBetter=null;
    for(const a of plottedTiers){
     if(a.key===b.key)continue;
     if(b.complete&&!a.complete)continue;
     if(a.x<b.x*(1-1e-6)&&a.scorePct>=b.scorePct-1e-6){
      if(!bestBetter||a.scorePct>bestBetter.scorePct+1e-6||(Math.abs(a.scorePct-bestBetter.scorePct)<=1e-6&&a.x<bestBetter.x))bestBetter=a;
     }
    }
    if(bestBetter){
     const info={entry:b,better:bestBetter,scoreDelta:b.scorePct-bestBetter.scorePct,xRatio:bestBetter.x>0?b.x/bestBetter.x:null};
     dominated.push(info);
     dominatedByKey.set(b.key,info);
    }
   }
   const nonDominated=plottedTiers.filter(e=>!dominatedByKey.has(e.key));
   const sweetSpot=nonDominated.length?[...nonDominated].sort(compareBestScore)[0]:(plottedTiers.length?[...plottedTiers].sort(compareBestScore)[0]:g.best);
   analyzed.push({
    groupKey:g.groupKey,
    speed:g.speed,
    name:g.best.name,
    family:g.best.family,
    best:g.best,
    sweetSpot,
    tiers,
    plottedTiers,
    dominated,
   });
  }
  return {groups:analyzed,dominatedByKey};
 }
 function visibleEntriesForScatter(entries,collapse,expandedGroups,opts={}){
  if(!collapse)return entries||[];
  const groups=groupEntriesByModel(entries);
  const exp=expandedGroups instanceof Set?expandedGroups:new Set(expandedGroups||[]);
  const axis=opts?.axis;
  const hasMetric=axis==='cost'
   ?(e=>Number.isFinite(e.avgCostUSD)&&e.avgCostUSD>0)
   :axis==='time'
    ?(e=>Number.isFinite(e.avgDurationSeconds)&&e.avgDurationSeconds>0)
    :null;
  const out=[];
  for(const g of groups){
   const rep=hasMetric?(g.members.find(hasMetric)||g.best):g.best;
   out.push(rep);
   if(exp.has(g.groupKey))for(const m of g.members)if(m!==rep)out.push(m);
  }
  return out;
 }
 // Upper-left Pareto frontier: lower x (cost/time) and higher y (score) is better.
 function computePareto(points){
  const valid=points.filter(p=>Number.isFinite(p.x)&&p.x>0&&Number.isFinite(p.y));
  if(!valid.length)return {frontier:[],frontierKeys:new Set(),picks:{}};
  const pool=valid.some(p=>p.complete)?valid.filter(p=>p.complete):valid;
  const sorted=[...pool].sort((a,b)=>a.x-b.x||b.y-a.y);
  const frontier=[];
  let bestY=-Infinity;
  for(const p of sorted){
   if(p.y>bestY+1e-9){frontier.push(p);bestY=p.y;}
  }
  const frontierKeys=new Set(frontier.map(p=>p.key));
  const picks={};
  if(frontier.length){
   picks.efficient=frontier[0];
   picks.top=frontier[frontier.length-1];
   if(frontier.length>=3){
    const minLx=Math.log10(frontier[0].x),maxLx=Math.log10(frontier[frontier.length-1].x);
    const minY=frontier[0].y,maxY=frontier[frontier.length-1].y;
    const spanX=Math.max(1e-6,maxLx-minLx),spanY=Math.max(1e-6,maxY-minY);
    let bestKnee=null,bestScore=-Infinity;
    for(let i=1;i<frontier.length-1;i++){
     const p=frontier[i];
     const nx=(Math.log10(p.x)-minLx)/spanX;
     const ny=(p.y-minY)/spanY;
     const gain=ny-nx;
     if(gain>bestScore){bestScore=gain;bestKnee=p;}
    }
    if(bestKnee)picks.balanced=bestKnee;
   }
  }
  return {frontier,frontierKeys,picks};
 }
 function logTicks(minVal,maxVal,kind){
  if(kind==='time'){
   const cands=[5,10,15,30,60,120,180,300,600,900,1200,1800,3600,7200,14400];
   const picked=cands.filter(v=>v>=minVal*0.92&&v<=maxVal*1.08);
   if(picked.length>=3)return picked;
  }
  const minExp=Math.floor(Math.log10(minVal)),maxExp=Math.ceil(Math.log10(maxVal));
  const mults=[1,2,3,5];
  const all=[];
  for(let e=minExp-1;e<=maxExp+1;e++){
   const base=Math.pow(10,e);
   for(const m of mults){
    const v=m*base;
    if(v>=minVal*0.95&&v<=maxVal*1.05)all.push(v);
   }
  }
  if(all.length<=8&&all.length>=2)return all;
  const sparse=[];
  for(let e=minExp-1;e<=maxExp+1;e++){
   const base=Math.pow(10,e);
   for(const m of [1,2,5]){
    const v=m*base;
    if(v>=minVal*0.95&&v<=maxVal*1.05)sparse.push(v);
   }
  }
  if(sparse.length>=2&&sparse.length<=9)return sparse;
  const dec=[];
  for(let e=minExp;e<=maxExp;e++)dec.push(Math.pow(10,e));
  return dec.length>=2?dec:[minVal,Math.sqrt(minVal*maxVal),maxVal];
 }
 function buildTooltip(e,t,extra){
  const parts=[
   e.shortLabel,
   `${t('得分')}: ${e.total.toFixed(2)} / ${e.required} (${e.scorePct.toFixed(1)}%)`+(e.complete?'':` · ${t('已测')} ${e.answered}/${e.required}`),
  ];
  const multiAttempts=(e.row?.runIds?.length||0)>e.answered?` · ${t('累计 {count} 次作答',{count:e.row.runIds.length})}`:'';
  if(e.avgDurationSeconds!=null)parts.push(`${t('单题耗时')}: ${fmtDurationShort(e.avgDurationSeconds)} (${t('总耗时')} ${fmtDurationShort(e.totalDurationSeconds)}${multiAttempts})`);
  if(e.avgCostUSD!=null)parts.push(`${t('单题费用')}: ${fmtCostShort(e.avgCostUSD)} (${t('总费用')} ${fmtCostTotal(e.costUSD)}${multiAttempts})${e.costApproximate?' · '+t('含官方牌价折算'):''}`);
  else if((e.row?.costKnownCount||0)>0&&e.answered>0)parts.push(`${t('单题费用')}: ${t('未知')} (${t('已记录 {known}/{total} 题费用',{known:e.row.costKnownCount,total:e.answered})})`);
  if(e.avgTokens!=null)parts.push(`${t('单题 Token')}: ${fmtTokensShort(e.avgTokens)} (${t('总计')} ${fmtTokensShort(e.totalTokens)})`);
  if(extra?.dominatedBy){
   const b=extra.dominatedBy.better;
   const betterEff=b.effortText||b.row?.effort||'';
   parts.push(t('边际收益提示：同模型「{effort}」档更低花费已达 {score}%',{effort:betterEff,score:b.scorePct.toFixed(1)}));
  }
  return parts.join('\n');
 }
 const BAR_SPECS={
  score:{
   dot:'#7c3aed',
   tab:'综合成绩',
   title:'综合成绩',
   sub:'百分制总分 · 越高越好',
   valOf:e=>e.scorePct,
   isValid:e=>Number.isFinite(e.scorePct),
   fmtPrimary:e=>e.scorePct>=99.95?'100%':e.scorePct.toFixed(1)+'%',
   fmtSecondary:(e,t)=>`${e.total.toFixed(2)} / ${e.required}`+(e.complete?'':` · ${t('已测')} ${e.answered}/${e.required}`),
   sort:(a,b)=>compareBestScore(a,b),
   fixedMax:100,
   ticks:()=>['0%','25%','50%','75%','100%'],
   empty:'暂无可用成绩数据',
  },
  cost:{
   dot:'#f97316',
   tab:'单题费用 (USD)',
   title:'单题平均费用',
   sub:'每题平均花费 (USD) · 越低越好',
   valOf:e=>e.avgCostUSD,
   isValid:e=>e.avgCostUSD!=null&&e.avgCostUSD>0,
   fmtPrimary:(e,t)=>`${fmtCostShort(e.avgCostUSD)}/${t('题')}`,
   fmtSecondary:(e,t)=>`${t('总计')} ${fmtCostTotal(e.costUSD)} · ${e.scorePct.toFixed(1)}%`,
   sort:(a,b)=>a.avgCostUSD-b.avgCostUSD||compareBestScore(a,b),
   fixedMax:null,
   ticks:(max)=>['$0',fmtCostShort(max*0.25),fmtCostShort(max*0.5),fmtCostShort(max*0.75),fmtCostShort(max)],
   empty:'当前记录暂无 USD 费用数据（升级 Cindy 后将自动按官方牌价折算等价 USD）',
  },
  time:{
   dot:'#eab308',
   tab:'单题耗时',
   title:'单题平均耗时',
   sub:'每题平均用时 · 越短越好',
   valOf:e=>e.avgDurationSeconds,
   isValid:e=>e.avgDurationSeconds!=null&&e.avgDurationSeconds>0,
   fmtPrimary:(e,t)=>`${fmtDurationShort(e.avgDurationSeconds)}/${t('题')}`,
   fmtSecondary:(e,t)=>`${t('总计')} ${fmtDurationShort(e.totalDurationSeconds)} · ${e.scorePct.toFixed(1)}%`,
   sort:(a,b)=>a.avgDurationSeconds-b.avgDurationSeconds||compareBestScore(a,b),
   fixedMax:null,
   ticks:(max)=>['0s',fmtDurationShort(max*0.25),fmtDurationShort(max*0.5),fmtDurationShort(max*0.75),fmtDurationShort(max)],
   empty:'暂无可用耗时数据',
  },
 };
 function renderHBarRowInner(e,rankLabel,spec,maxVal,opts){
  const t=opts.t,isSub=!!opts.isSub,expandChip=opts.expandChip||'';
  const val=spec.valOf(e);
  const rawPct=maxVal>0?(val/maxVal)*100:0;
  const barPct=Math.max(val>0?2.5:0,Math.min(100,rawPct)).toFixed(2);
  const variantBadge=e.variantLabel?`<span class="aa-hbar-eff">${esc(e.variantLabel)}</span>`:'';
  const partialBadge=!e.complete?`<span class="aa-hbar-part">${esc(e.answered+'/'+e.required)}</span>`:'';
  const nameHtml=isSub
   ?`<span class="aa-hbar-sub-indent" aria-hidden="true">↳</span>${variantBadge||`<span class="aa-hbar-name">${esc(e.name)}</span>`}${partialBadge}`
   :`<span class="aa-hbar-name">${esc(e.name)}</span>${variantBadge}${partialBadge}${expandChip}`;
  const fillStyle=`width:${barPct}%;background-color:${esc(e.family.color)}`;
  const hatchCls=e.complete?'':' is-incomplete';
  const rankHtml=isSub
   ?`<span class="aa-hbar-rank is-sub" aria-hidden="true"></span>`
   :`<span class="aa-hbar-rank${rankLabel==='1'?' is-first':''}">${esc(rankLabel)}</span>`;
  return `${rankHtml}<div class="aa-hbar-label">${nameHtml}</div><div class="aa-hbar-track" aria-hidden="true"><div class="aa-hbar-bar${hatchCls}" style="${fillStyle}"></div></div><div class="aa-hbar-val"><strong>${esc(spec.fmtPrimary(e,t))}</strong><small>${esc(spec.fmtSecondary(e,t))}</small></div>`;
 }
 function renderHorizontalPanelHTML(entries,metric,opts={}){
  const t=opts.t||defaultT;
  const spec=BAR_SPECS[metric]||BAR_SPECS.score;
  const validAll=(entries||[]).filter(spec.isValid);
  const missing=entries.length-validAll.length;
  if(!validAll.length){
   const actions=metric==='cost'&&opts.costActionsHtml?`<div class="aa-empty-actions">${opts.costActionsHtml}</div>`:'';
   const note=metric==='cost'&&opts.costNotice?`<p class="aa-missing-note">${esc(opts.costNotice)}</p>`:'';
   return `<div class="aa-empty"><p>${esc(t(spec.empty))}</p>${actions}${note}</div>`;
  }
  const collapse=!!opts.collapseEfforts;
  const expandedSet=opts.expandedGroups instanceof Set?opts.expandedGroups:new Set(opts.expandedGroups||[]);
  const staticMode=!!opts.staticDetails;
  const interactive=!!opts.interactive;
  const maxVal=spec.fixedMax||Math.max(1e-9,...validAll.map(spec.valOf));
  let rowsHtml='';
  let shownGroupsCount=0;
  let hiddenEffortsCount=0;
  let hasIncomplete=false;
  if(collapse){
   // Group all valid entries by model; representative is always the highest-scoring effort (matching "仅展示成绩最好的那个思考强度").
   const groups=groupEntriesByModel(validAll);
   groups.sort((a,b)=>spec.sort(a.best,b.best));
   shownGroupsCount=groups.length;
   let rank=0;
   rowsHtml=groups.map(g=>{
    const e=g.best;
    const hasSibs=g.siblings.length>0;
    const isOpen=expandedSet.has(g.groupKey);
    if(hasSibs&&!isOpen)hiddenEffortsCount+=g.siblings.length;
    if(!e.complete||g.siblings.some(s=>!s.complete))hasIncomplete=true;
    const rankLbl=(metric!=='score'||e.complete)?String(++rank):'—';
    const sortedSibs=[...g.siblings].sort(spec.sort);
    const tip=buildTooltip(e,t);
    if(!hasSibs){
     const clickAttr=interactive?` data-chart-key="${esc(e.key)}" class="aa-hbar-row is-clickable"`:' class="aa-hbar-row"';
     return `<div${clickAttr} title="${esc(tip)}">${renderHBarRowInner(e,rankLbl,spec,maxVal,{t})}</div>`;
    }
    if(staticMode){
     const chip=`<span class="aa-expand-chip"><span class="aa-expand-closed">${esc(t('+{count} 档强度 ▾',{count:g.siblings.length}))}</span><span class="aa-expand-open">${esc(t('收起 ▴'))}</span></span>`;
     const children=sortedSibs.map(s=>`<div class="aa-hbar-row is-sub" title="${esc(buildTooltip(s,t))}">${renderHBarRowInner(s,'',spec,maxVal,{t,isSub:true})}</div>`).join('');
     return `<details class="aa-hbar-group"${isOpen?' open':''}><summary class="aa-hbar-row is-expandable" title="${esc(tip)}">${renderHBarRowInner(e,rankLbl,spec,maxVal,{t,expandChip:chip})}</summary><div class="aa-hbar-children">${children}</div></details>`;
    }
    const chipLabel=isOpen?t('收起 ▴'):t('+{count} 档强度 ▾',{count:g.siblings.length});
    const chip=`<span class="aa-expand-chip${isOpen?' is-open':''}">${esc(chipLabel)}</span>`;
    const headRow=`<button type="button" class="aa-hbar-row is-expandable${isOpen?' is-open':''}" data-expand-group="${esc(g.groupKey)}" aria-expanded="${isOpen}" title="${esc(tip)}">${renderHBarRowInner(e,rankLbl,spec,maxVal,{t,expandChip:chip})}</button>`;
    const childrenHtml=isOpen?`<div class="aa-hbar-children">${sortedSibs.map(s=>{
     const subAttr=interactive?` data-chart-key="${esc(s.key)}" class="aa-hbar-row is-sub is-clickable"`:' class="aa-hbar-row is-sub"';
     return `<div${subAttr} title="${esc(buildTooltip(s,t))}">${renderHBarRowInner(s,'',spec,maxVal,{t,isSub:true})}</div>`;
    }).join('')}</div>`:'';
    return `<div class="aa-hbar-group${isOpen?' is-open':''}">${headRow}${childrenHtml}</div>`;
   }).join('');
  }else{
   const sorted=[...validAll].sort(spec.sort);
   shownGroupsCount=sorted.length;
   let rank=0;
   rowsHtml=sorted.map(e=>{
    if(!e.complete)hasIncomplete=true;
    const rankLbl=(metric!=='score'||e.complete)?String(++rank):'—';
    const clickAttr=interactive?` data-chart-key="${esc(e.key)}" class="aa-hbar-row is-clickable"`:' class="aa-hbar-row"';
    return `<div${clickAttr} title="${esc(buildTooltip(e,t))}">${renderHBarRowInner(e,rankLbl,spec,maxVal,{t})}</div>`;
   }).join('');
  }
  const ticks=spec.ticks(maxVal);
  const tickPos=['left:0','left:25%;transform:translateX(-50%)','left:50%;transform:translateX(-50%)','left:75%;transform:translateX(-50%)','right:0'];
  const axisHtml=`<div class="aa-hbar-axis"><span></span><span></span><div class="aa-hbar-ticks">${ticks.map((lb,i)=>`<span style="${tickPos[i]||''}">${esc(lb)}</span>`).join('')}</div><span></span></div>`;
  const footParts=[];
  if(collapse&&hiddenEffortsCount>0)footParts.push(t('同模型仅展示成绩最佳的思考强度，点击「+N 档强度」可展开对比其余 {count} 项',{count:hiddenEffortsCount}));
  if(metric==='cost'&&validAll.some(e=>e.costApproximate))footParts.push(t('订阅与插件账号按官方公开 API 牌价折算等价 USD'));
  if(hasIncomplete)footParts.push(t('斜纹柱表示尚未测齐全部题目'));
  if(missing>0)footParts.push(metric==='cost'?t('另 {count} 组费用未知（不记零），未计入',{count:missing}):t('另 {count} 组耗时未知，未计入',{count:missing}));
  const costNote=metric==='cost'&&opts.costNotice?`<p class="aa-missing-note">${esc(opts.costNotice)}</p>`:'';
  const missingCostStrip=metric==='cost'&&missing>0&&(opts.costActionsHtml||costNote)?`<div class="aa-missing-strip"><div class="aa-missing-head"><span class="aa-missing-title">${esc(t('另 {count} 组费用未知（不记零），未计入',{count:missing}))}</span>${opts.costActionsHtml?`<div class="aa-missing-actions">${opts.costActionsHtml}</div>`:''}</div>${costNote}</div>`:'';
  const filteredFoot=missingCostStrip?footParts.filter(p=>p!==t('另 {count} 组费用未知（不记零），未计入',{count:missing})):footParts;
  return `<div class="aa-hbar-list">${rowsHtml}${axisHtml}</div>${missingCostStrip}${filteredFoot.length?`<p class="aa-foot">${esc(filteredFoot.join(' · '))}</p>`:''}`;
 }
 function renderHorizontalComparisonHTML(entries,opts={}){
  const t=opts.t||defaultT;
  if(!entries?.length)return '';
  const hasMulti=hasMultiEffortModels(entries);
  const collapse=opts.collapseEfforts!==undefined?!!opts.collapseEfforts:shouldAutoCollapseEfforts(entries);
  const expandedGroups=opts.expandedGroups instanceof Set?opts.expandedGroups:new Set(opts.expandedGroups||[]);
  const metrics=['score','cost','time'];
  if(opts.staticTabs){
   const uid=opts.uid||'hbar';
   const radios=metrics.map((m,idx)=>`<input type="radio" class="aa-tab-radio" name="${esc(uid)}-tab" id="${esc(uid)}-${m}"${idx===0?' checked':''}>`).join('');
   const labels=metrics.map(m=>`<label class="aa-tab-lbl" for="${esc(uid)}-${m}">${esc(t(BAR_SPECS[m].tab))}</label>`).join('');
   const panels=metrics.map(m=>{
    const sp=BAR_SPECS[m];
    const body=renderHorizontalPanelHTML(entries,m,{t,collapseEfforts:collapse,expandedGroups,staticDetails:true});
    return `<div class="aa-tab-panel aa-panel-${m}"><div class="aa-hbar-subline"><span class="aa-dot" style="background:${esc(sp.dot)}" aria-hidden="true"></span><span>${esc(t(sp.title))} · ${esc(t(sp.sub))}</span></div>${body}</div>`;
   }).join('');
   return `<article class="aa-card aa-hbar-card aa-static-tabs">${radios}<div class="aa-hbar-head"><div><h3>${esc(t('模型横向对比'))}</h3><p class="aa-sub">${esc(t('切换页签对比成绩、费用与耗时'))}</p></div><div class="aa-axis-tabs aa-static-tab-bar" role="tablist">${labels}</div></div>${panels}</article>`;
  }
  const activeMetric=BAR_SPECS[opts.metric]?opts.metric:'score';
  const sp=BAR_SPECS[activeMetric];
  const tabsHtml=`<div class="aa-axis-tabs" role="group" aria-label="${esc(t('切换比较方式'))}">${metrics.map(m=>`<button type="button" data-bar-metric="${m}" aria-pressed="${activeMetric===m}">${esc(t(BAR_SPECS[m].tab))}</button>`).join('')}</div>`;
  const collapseBtn=hasMulti?`<button type="button" class="aa-collapse-btn" data-toggle-collapse aria-pressed="${collapse}" title="${esc(t('模型较多时，同一模型仅展示成绩最佳的思考强度，点击可展开'))}">${esc(collapse?t('仅看最佳强度 · 展开全部 ({count})',{count:entries.length}):t('合并同模型强度'))}</button>`:'';
  const body=renderHorizontalPanelHTML(entries,activeMetric,{t,collapseEfforts:collapse,expandedGroups,interactive:opts.interactive,costActionsHtml:opts.costActionsHtml,costNotice:opts.costNotice});
  return `<article class="aa-card aa-hbar-card"><div class="aa-hbar-head"><div class="aa-card-head" style="margin:0"><span class="aa-dot" style="background:${esc(sp.dot)}" aria-hidden="true"></span><div><h3>${esc(t(sp.title))}</h3><p class="aa-sub">${esc(t(sp.sub))}</p></div></div><div class="aa-hbar-controls">${tabsHtml}${collapseBtn}</div></div>${body}</article>`;
 }
 // Legacy alias kept for tests/callers expecting a single call.
 function renderBarTrioHTML(entries,opts={}){
  return renderHorizontalComparisonHTML(entries,opts);
 }
 function placeLabels(nodes,box,frontierSegs=[]){
  const placed=[];
  const overlapArea=(a,b)=>{
   const ox=Math.min(a.x2,b.x2)-Math.max(a.x1,b.x1);
   if(ox<=0)return 0;
   const oy=Math.min(a.y2,b.y2)-Math.max(a.y1,b.y1);
   return oy>0?ox*oy:0;
  };
  const outOfBounds=r=>r.x1<box.x1||r.x2>box.x2||r.y1<box.y1||r.y2>box.y2;
  const segHitsRect=(s,r)=>{
   for(let k=1;k<=19;k++){
    const f=k/20,px=s.x1+(s.x2-s.x1)*f,py=s.y1+(s.y2-s.y1)*f;
    if(px>=r.x1&&px<=r.x2&&py>=r.y1&&py<=r.y2)return true;
   }
   return false;
  };
  const estTextW=text=>Math.max(44,[...text].reduce((w,ch)=>w+(/[\u3000-\u9fff\uff00-\uffef]/.test(ch)?12.2:6.7),10));
  const order=[...nodes].sort((a,b)=>Number(b.isFrontier)-Number(a.isFrontier)||b.yVal-a.yVal||a.xPx-b.xPx);
  const out=new Map();
  for(const n of order){
   const namePart=typeof n.labelName==='string'&&n.labelName?n.labelName:truncate(n.shortLabel,26);
   const metricPart=typeof n.labelMetric==='string'&&n.labelMetric?n.labelMetric:'';
   const lbl=typeof n.scatterLabel==='string'&&n.scatterLabel?n.scatterLabel:(metricPart?`${namePart} · ${metricPart}`:namePart);
   const estW=estTextW(lbl),estH=15;
   const baseCands=n.isFrontier?[
    {dx:0,dy:-13,anchor:'middle'},
    {dx:-10,dy:-12,anchor:'end'},
    {dx:10,dy:-11,anchor:'start'},
    {dx:10,dy:4,anchor:'start'},
    {dx:-10,dy:4,anchor:'end'},
    {dx:10,dy:17,anchor:'start'},
    {dx:-10,dy:17,anchor:'end'},
    {dx:0,dy:21,anchor:'middle'},
    {dx:-14,dy:-25,anchor:'end'},
    {dx:14,dy:-25,anchor:'start'},
    {dx:0,dy:-29,anchor:'middle'},
    {dx:20,dy:-14,anchor:'start'},
    {dx:-20,dy:-14,anchor:'end'},
    {dx:20,dy:18,anchor:'start'},
    {dx:-20,dy:18,anchor:'end'},
    {dx:16,dy:30,anchor:'start'},
    {dx:-16,dy:30,anchor:'end'},
    {dx:0,dy:36,anchor:'middle'},
    {dx:28,dy:-26,anchor:'start'},
    {dx:-28,dy:-26,anchor:'end'},
    {dx:32,dy:4,anchor:'start'},
    {dx:-32,dy:4,anchor:'end'},
    {dx:28,dy:32,anchor:'start'},
    {dx:-28,dy:32,anchor:'end'},
    {dx:0,dy:-44,anchor:'middle'},
    {dx:0,dy:48,anchor:'middle'},
   ]:[
    {dx:10,dy:4,anchor:'start'},
    {dx:10,dy:16,anchor:'start'},
    {dx:-10,dy:4,anchor:'end'},
    {dx:-10,dy:16,anchor:'end'},
    {dx:10,dy:-10,anchor:'start'},
    {dx:-10,dy:-10,anchor:'end'},
    {dx:0,dy:21,anchor:'middle'},
    {dx:0,dy:-13,anchor:'middle'},
    {dx:16,dy:27,anchor:'start'},
    {dx:-16,dy:27,anchor:'end'},
    {dx:16,dy:-22,anchor:'start'},
    {dx:-16,dy:-22,anchor:'end'},
    {dx:26,dy:4,anchor:'start'},
    {dx:-26,dy:4,anchor:'end'},
    {dx:24,dy:20,anchor:'start'},
    {dx:-24,dy:20,anchor:'end'},
    {dx:24,dy:-16,anchor:'start'},
    {dx:-24,dy:-16,anchor:'end'},
    {dx:0,dy:35,anchor:'middle'},
    {dx:0,dy:-28,anchor:'middle'},
    {dx:34,dy:30,anchor:'start'},
    {dx:-34,dy:30,anchor:'end'},
    {dx:34,dy:-26,anchor:'start'},
    {dx:-34,dy:-26,anchor:'end'},
    {dx:0,dy:48,anchor:'middle'},
    {dx:0,dy:-42,anchor:'middle'},
   ];
   let best=null,bestCost=Infinity;
   const evalPlacement=(tx,ty,anchor,clampPenalty)=>{
    const x1=anchor==='start'?tx:anchor==='end'?tx-estW:tx-estW/2;
    const rect={x1:x1-2,y1:ty-estH+1,x2:x1+estW+2,y2:ty+4};
    const leaderX=Math.max(rect.x1+1,Math.min(rect.x2-1,n.xPx));
    const leaderY=Math.max(rect.y1+1,Math.min(rect.y2-1,n.yPx));
    const dist=Math.hypot(leaderX-n.xPx,leaderY-n.yPx);
    let cost=dist*0.14+clampPenalty;
    if(outOfBounds(rect)){
     const ox=Math.max(0,box.x1-rect.x1)+Math.max(0,rect.x2-box.x2);
     const oy=Math.max(0,box.y1-rect.y1)+Math.max(0,rect.y2-box.y2);
     cost+=5000+(ox+oy)*12;
    }
    for(const prev of placed){
     const area=overlapArea(rect,prev);
     if(area>0)cost+=95+area*0.45;
    }
    for(const seg of frontierSegs)if(segHitsRect(seg,rect))cost+=55;
    for(const other of nodes){
     const pad=other===n?6:9;
     const dotRect={x1:other.xPx-pad,y1:other.yPx-pad,x2:other.xPx+pad,y2:other.yPx+pad};
     if(overlapArea(rect,dotRect)>0)cost+=other===n?110:75;
    }
    if(cost<bestCost){
     bestCost=cost;
     best={tx,ty,anchor,rect,lbl,namePart,metricPart,leader:dist>14,leaderX,leaderY};
    }
   };
   const minTy=box.y1+estH-1,maxTy=box.y2-4;
   for(const c of baseCands){
    const tx=n.xPx+c.dx,ty=n.yPx+c.dy;
    evalPlacement(tx,ty,c.anchor,0);
    const x1=c.anchor==='start'?tx:c.anchor==='end'?tx-estW:tx-estW/2;
    const xOut=x1-2<box.x1||x1+estW+2>box.x2;
    const yOut=ty<minTy||ty>maxTy;
    if(xOut||yOut){
     const clampedX1=Math.max(box.x1+2,Math.min(box.x2-estW-2,x1));
     const clampedTy=Math.max(minTy,Math.min(maxTy,ty));
     evalPlacement(clampedX1,clampedTy,'start',5);
    }
   }
   placed.push(best.rect);
   out.set(n.key,best);
  }
  return out;
 }
 function renderParetoSVG(entries,axis,opts={}){
  const t=opts.t||defaultT;
  const spec={
   cost:{xOf:e=>e.avgCostUSD,fmtX:fmtCostShort,axisLabel:t('单题平均费用 (USD，对数刻度)'),title:t('成绩与费用性价比前沿')},
   time:{xOf:e=>e.avgDurationSeconds,fmtX:fmtDurationShort,axisLabel:t('单题平均耗时（对数刻度）'),title:t('成绩与速度效率前沿')},
  }[axis];
  if(!spec)return {svg:'',points:[],missingEntries:[...(entries||[])],frontier:[],frontierKeys:new Set(),picks:{},count:0,missing:(entries||[]).length};
  const pts=[],missingEntries=[];
  for(const e of entries||[]){
   const x=spec.xOf(e);
   if(Number.isFinite(x)&&x>0)pts.push({...e,x,y:e.scorePct});
   else missingEntries.push(e);
  }
  if(pts.length<2)return {svg:'',points:pts,missingEntries,frontier:[],frontierKeys:new Set(),picks:{},effortScaling:{groups:[],dominatedByKey:new Map()},count:pts.length,missing:missingEntries.length};
  const {frontier,frontierKeys,picks}=computePareto(pts);
  const effortScaling=analyzeEffortScaling(pts,axis);
  const w=860,h=404,padL=58,padR=34,padT=30,padB=52;
  const plotW=w-padL-padR,plotH=h-padT-padB;
  const xs=pts.map(p=>p.x),ys=pts.map(p=>p.y);
  let minX=Math.min(...xs),maxX=Math.max(...xs);
  if(maxX/minX<1.35){minX*=0.72;maxX*=1.38;}else{minX*=0.82;maxX*=1.28;}
  const logMin=Math.log10(minX),logMax=Math.log10(maxX),logSpan=Math.max(1e-6,logMax-logMin);
  const minYRaw=Math.min(...ys);
  const yMin=minYRaw>=40?Math.max(0,Math.floor((minYRaw-10)/10)*10):0;
  const yMax=100,ySpan=Math.max(10,yMax-yMin);
  const xPx=v=>padL+((Math.log10(v)-logMin)/logSpan)*plotW;
  const yPx=v=>padT+((yMax-v)/ySpan)*plotH;
  const quadW=(plotW*0.52).toFixed(1),quadH=(plotH*0.5).toFixed(1);
  const yStep=ySpan<=40?10:20;
  const yTicks=[];for(let v=yMin;v<=yMax;v+=yStep)yTicks.push(v);
  if(yTicks[yTicks.length-1]!==yMax)yTicks.push(yMax);
  const xTicks=logTicks(minX,maxX,axis);
  const gridY=yTicks.map(v=>{
   const y=yPx(v).toFixed(1);
   return `<line x1="${padL}" y1="${y}" x2="${w-padR}" y2="${y}" class="aa-grid"/><text x="${padL-10}" y="${(Number(y)+4).toFixed(1)}" text-anchor="end" class="aa-tick">${v}%</text>`;
  }).join('');
  const gridX=xTicks.filter(v=>v>=minX&&v<=maxX).map(v=>{
   const x=xPx(v).toFixed(1);
   return `<line x1="${x}" y1="${padT}" x2="${x}" y2="${padT+plotH}" class="aa-grid-v"/><text x="${x}" y="${padT+plotH+18}" text-anchor="middle" class="aa-tick">${esc(spec.fmtX(v))}</text>`;
  }).join('');
  const nodes=pts.map(p=>{
   const labelName=truncate(p.shortLabel,22),labelMetric=spec.fmtX(p.x);
   const dominatedBy=effortScaling.dominatedByKey.get(p.key)||null;
   return {...p,xPx:xPx(p.x),yPx:yPx(p.y),yVal:p.y,isFrontier:frontierKeys.has(p.key),dominatedBy,labelName,labelMetric,scatterLabel:`${labelName} · ${labelMetric}`};
  });
  const frontierSegs=[];for(let i=0;i<frontier.length-1;i++)frontierSegs.push({x1:xPx(frontier[i].x),y1:yPx(frontier[i].y),x2:xPx(frontier[i+1].x),y2:yPx(frontier[i+1].y)});
  const effortPaths=[];
  for(const g of effortScaling.groups){
   if(g.plottedTiers.length<2)continue;
   for(let i=0;i<g.plottedTiers.length-1;i++){
    const a=g.plottedTiers[i],b=g.plottedTiers[i+1];
    const regress=b.x>a.x*(1+1e-6)&&b.y<=a.y+1e-6;
    effortPaths.push(`<line x1="${xPx(a.x).toFixed(1)}" y1="${yPx(a.y).toFixed(1)}" x2="${xPx(b.x).toFixed(1)}" y2="${yPx(b.y).toFixed(1)}" class="aa-effort-path${regress?' is-regress':''}" stroke="${esc(g.family.color)}"/>`);
   }
  }
  const effortPathsHtml=effortPaths.join('');
  const labels=placeLabels(nodes,{x1:padL+4,y1:padT+2,x2:w-padR-4,y2:padT+plotH-4},frontierSegs);
  const paretoLine=frontier.length>=2?`<polyline fill="none" class="aa-pareto-line" points="${frontier.map(p=>`${xPx(p.x).toFixed(1)},${yPx(p.y).toFixed(1)}`).join(' ')}"/>`:'';
  const dots=nodes.map(n=>{
   const lb=labels.get(n.key);
   const r=n.isFrontier?6.5:n.dominatedBy?4.8:5.5;
   const fill=n.family.color;
   const halo=n.isFrontier?`<circle cx="${n.xPx.toFixed(1)}" cy="${n.yPx.toFixed(1)}" r="10.5" fill="${esc(fill)}" opacity="0.16"/>`:'';
   const domCls=n.dominatedBy&&!n.isFrontier?' is-dominated':'';
   const circle=n.complete
    ?`<circle cx="${n.xPx.toFixed(1)}" cy="${n.yPx.toFixed(1)}" r="${r}" fill="${esc(fill)}" class="aa-pt-stroke${domCls}"/>`
    :`<circle cx="${n.xPx.toFixed(1)}" cy="${n.yPx.toFixed(1)}" r="${r}" fill="var(--paper,#fff)" stroke="${esc(fill)}" stroke-width="2.2" stroke-dasharray="2 1.5"${domCls?` class="${domCls.trim()}"`:''}/>`;
   const leader=lb?.leader?`<line x1="${n.xPx.toFixed(1)}" y1="${n.yPx.toFixed(1)}" x2="${lb.leaderX.toFixed(1)}" y2="${lb.leaderY.toFixed(1)}" class="aa-leader"/>`:'';
   const clickAttr=opts.interactive?` data-chart-key="${esc(n.key)}" class="aa-pt-group is-clickable${domCls}"`:` class="aa-pt-group${domCls}"`;
   const textInner=lb.metricPart?`${esc(lb.namePart)}<tspan class="aa-pt-val"> · ${esc(lb.metricPart)}</tspan>`:esc(lb.lbl);
   return `<g${clickAttr}><title>${esc(buildTooltip(n,t,{dominatedBy:n.dominatedBy}))}</title>${leader}${halo}${circle}<text x="${lb.tx.toFixed(1)}" y="${lb.ty.toFixed(1)}" text-anchor="${lb.anchor}" class="aa-pt-lbl${n.isFrontier?' is-frontier':''}${domCls}">${textInner}</text></g>`;
  }).join('');
  const svg=`<svg class="aa-svg aa-scatter-svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(spec.title)}"><rect x="${padL}" y="${padT}" width="${quadW}" height="${quadH}" class="aa-quad"/>${gridY}${gridX}<line x1="${padL}" y1="${padT+plotH}" x2="${w-padR}" y2="${padT+plotH}" class="aa-axis"/><line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT+plotH}" class="aa-axis"/>${effortPathsHtml}${paretoLine}${dots}<text x="${(padL+plotW/2).toFixed(1)}" y="${h-10}" text-anchor="middle" class="aa-axis-title">${esc(spec.axisLabel)}</text><text transform="translate(16,${(padT+plotH/2).toFixed(1)}) rotate(-90)" text-anchor="middle" class="aa-axis-title">${esc(t('综合得分 (%)'))}</text></svg>`;
  return {svg,points:pts,missingEntries,frontier,frontierKeys,picks,effortScaling,hasScalingPaths:effortPaths.length>0,count:pts.length,missing:missingEntries.length};
 }
 function renderMissingEntriesStrip(missingEntries,axis,opts={}){
  if(!missingEntries?.length)return '';
  const t=opts.t||defaultT;
  const sorted=[...missingEntries].sort(compareBestScore);
  const maxShow=10;
  const renderPill=e=>{
   const partialCost=axis==='cost'&&(e.row?.costKnownCount||0)>0&&e.answered>0?` (${e.row.costKnownCount}/${e.answered})`:'';
   const label=`${e.shortLabel} · ${e.scorePct.toFixed(1)}%${partialCost}`;
   const clickAttr=opts.interactive?` data-chart-key="${esc(e.key)}" class="aa-miss-pill is-clickable"`:' class="aa-miss-pill"';
   return `<span${clickAttr} title="${esc(buildTooltip(e,t))}"><i class="aa-leg-dot" style="background:${esc(e.family.color)}"></i>${esc(label)}</span>`;
  };
  const pills=sorted.slice(0,maxShow).map(renderPill).join('');
  const extra=sorted.length>maxShow
   ?`<details class="aa-miss-more-details"><summary class="aa-miss-pill is-more is-clickable">${esc(t('+{count} 组 ▾',{count:sorted.length-maxShow}))}</summary><div class="aa-missing-list">${sorted.slice(maxShow).map(renderPill).join('')}</div></details>`
   :'';
  const heading=axis==='cost'
   ?t('未入图（{count} 组费用未知，不记零）',{count:sorted.length})
   :t('未入图（{count} 组耗时未知）',{count:sorted.length});
  const actions=opts.missingActionsHtml?`<div class="aa-missing-actions">${opts.missingActionsHtml}</div>`:'';
  const notice=opts.missingNotice?`<p class="aa-missing-note">${esc(opts.missingNotice)}</p>`:'';
  return `<div class="aa-missing-strip"><div class="aa-missing-head"><span class="aa-missing-title">${esc(heading)}</span>${actions}</div><div class="aa-missing-list">${pills}</div>${extra}${notice}</div>`;
 }
 function renderFamilyLegend(entries,t,opts={}){
  const seen=new Map();
  for(const e of entries)if(!seen.has(e.family.id))seen.set(e.family.id,e.family);
  const fams=[...seen.values()].map(f=>`<span class="aa-leg-item"><i class="aa-leg-dot" style="background:${esc(f.color)}"></i>${esc(f.id==='other'?t('其他'):f.label)}</span>`).join('');
  const incomplete=entries.some(e=>!e.complete)?`<span class="aa-leg-item"><i class="aa-leg-ring"></i>${esc(t('空心：未测齐'))}</span>`:'';
  const scaling=opts.hasScalingPaths?`<span class="aa-leg-item"><i class="aa-leg-effort"></i>${esc(t('同模型强度轨迹'))}</span>`:'';
  return `<div class="aa-legend"><span class="aa-leg-item"><i class="aa-leg-quad"></i>${esc(t('最具性价比区间'))}</span><span class="aa-leg-item"><i class="aa-leg-line"></i>${esc(t('帕累托最优线'))}</span>${scaling}${incomplete}${fams}</div>`;
 }
 function renderEffortScalingStrip(scaling,axis,t){
  const flagged=(scaling?.groups||[]).filter(g=>g.dominated.length>0);
  if(!flagged.length)return '';
  const fmtX=axis==='cost'?fmtCostShort:fmtDurationShort;
  const items=flagged.flatMap(g=>{
   // Compare each regressed tier with the tier that actually beats it, not with the group's overall sweet spot.
   const byBetter=new Map();
   for(const d of g.dominated){
    const k=d.better.key;
    if(!byBetter.has(k))byBetter.set(k,{better:d.better,entries:[]});
    byBetter.get(k).entries.push(d.entry);
   }
   const speedTag=g.speed==='ultrafast'?' · Ultrafast':g.speed==='fast'?' · Fast':'';
   return [...byBetter.values()].map(({better,entries:worse})=>{
    const sweetEff=better.effortText||better.row?.effort||'';
    const domNames=worse.map(e=>e.effortText||e.row?.effort||'').filter(Boolean).join(' / ');
    const params={name:g.name+speedTag,sweet:sweetEff,score:better.scorePct.toFixed(1),metric:fmtX(better.x),higher:domNames};
    const msg=axis==='cost'
     ?t('{name}：{sweet} 已达 {score}% ({metric})，{higher} 花费更高但未提分',params)
     :t('{name}：{sweet} 已达 {score}% ({metric})，{higher} 耗时更长但未提分',params);
    return `<span class="aa-scaling-chip"><i class="aa-leg-dot" style="background:${esc(g.family.color)}"></i>${esc(msg)}</span>`;
   });
  }).join('');
  return `<div class="aa-scaling-strip"><span class="aa-scaling-title">${esc(t('边际收益拐点'))}</span><div class="aa-scaling-list">${items}</div></div>`;
 }
 function renderFrontierPicks(picks,axis,t){
  const fmtX=axis==='cost'?fmtCostShort:fmtDurationShort;
  const cards=[];
  const seen=new Set();
  const push=(tag,p,tone)=>{
   if(!p||seen.has(p.key))return;seen.add(p.key);
   cards.push(`<div class="aa-pick-chip ${tone}"><span class="aa-pick-tag">${esc(tag)}</span><strong>${esc(p.shortLabel)}</strong><span class="aa-pick-meta">${p.scorePct.toFixed(1)}% · ${esc(fmtX(p.x))}</span></div>`);
  };
  push(axis==='cost'?t('最低价前沿'):t('最快速前沿'),picks.efficient,'is-fast');
  push(t('均衡性价比推荐'),picks.balanced,'is-sweet');
  push(t('最高成绩前沿'),picks.top,'is-top');
  return cards.length?`<div class="aa-picks">${cards.join('')}</div>`:'';
 }
 function renderParetoSectionHTML(entries,axis,opts={}){
  const t=opts.t||defaultT;
  const res=renderParetoSVG(entries,axis,opts);
  if(!res.svg)return {...res,html:''};
  const titles={
   cost:{title:t('不同价格下的最优模型（帕累托前沿）'),sub:t('越靠近左上角越优：同等单题费用下得分最高，或同等得分下最省钱')},
   time:{title:t('不同耗时下的最优模型（速度帕累托前沿）'),sub:t('越靠近左上角越优：同等单题耗时下得分最高，或同等得分下最快')},
  }[axis];
  if(!titles)return {...res,html:''};
  const footParts=[];
  if(opts.collapsedHiddenCount>0)footParts.push(t('已折叠同模型其余 {count} 档思考强度（仅显示每模型最高分强度）',{count:opts.collapsedHiddenCount}));
  if(axis==='cost'&&res.points.some(e=>e.costApproximate))footParts.push(t('订阅与插件账号按官方公开 API 牌价折算等价 USD'));
  const scalingStrip=renderEffortScalingStrip(res.effortScaling,axis,t);
  const missingStrip=renderMissingEntriesStrip(res.missingEntries,axis,{t,interactive:opts.interactive,missingActionsHtml:opts.missingActionsHtml,missingNotice:opts.missingNotice});
  const note=footParts.length?`<p class="aa-foot">${esc(footParts.join(' · '))}</p>`:'';
  const html=`<article class="aa-card aa-pareto-card"><div class="aa-pareto-head"><div><h3>${esc(titles.title)}</h3><p class="aa-sub">${esc(titles.sub)}</p></div>${opts.controlsHtml||''}</div>${renderFamilyLegend(res.points,t,{hasScalingPaths:res.hasScalingPaths})}${res.svg}${renderFrontierPicks(res.picks,axis,t)}${scalingStrip}${missingStrip}${note}</article>`;
  return {...res,html};
 }
 const SHARED_CSS=`
:root{--chart-openai:#262626;--chart-grid:rgba(0,0,0,.09);--chart-axis:rgba(0,0,0,.22);--chart-quad:rgba(34,197,94,.085);--chart-pareto:#525252;--chart-track:rgba(0,0,0,.055)}
@media(prefers-color-scheme:dark){:root{--chart-openai:#64646e;--chart-grid:rgba(255,255,255,.11);--chart-axis:rgba(255,255,255,.26);--chart-quad:rgba(74,222,128,.11);--chart-pareto:#a3a3a3;--chart-track:rgba(255,255,255,.07)}}
.aa-card{background:var(--paper,#fff);border:1px solid var(--line,#d7d7d4);border-radius:14px;padding:18px 20px;min-width:0}
.aa-card-head{display:flex;align-items:flex-start;gap:10px;margin-bottom:8px}
.aa-card-head h3{font-size:16px;font-weight:650;margin:0;line-height:1.3}
.aa-dot{width:11px;height:11px;border-radius:3px;flex:none;margin-top:4px}
.aa-sub{font-size:12px;color:var(--muted,#737373);margin:2px 0 0;line-height:1.4}
.aa-foot{font-size:11px;color:var(--muted,#737373);margin:10px 0 0;line-height:1.45}
.aa-empty{font-size:12px;color:var(--muted,#737373);padding:32px 12px;text-align:center;margin:0}
.aa-empty p{margin:0}
.aa-empty-actions{display:flex;justify-content:center;gap:8px;flex-wrap:wrap;margin-top:12px}
.aa-missing-strip{margin-top:12px;padding:10px 12px;border-radius:10px;border:1px dashed var(--line,#d7d7d4);background:color-mix(in srgb,var(--hover,#e9e9e6) 34%,transparent)}
.aa-missing-head{display:flex;align-items:center;justify-content:space-between;gap:8px 12px;flex-wrap:wrap}
.aa-missing-title{font-size:11.5px;font-weight:600;color:var(--muted,#737373)}
.aa-missing-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.aa-missing-btn{border:1px solid var(--line,#d7d7d4);background:var(--paper,#fff);border-radius:999px;min-height:28px;padding:3px 11px;font-size:11.5px;font-weight:500;color:var(--text,#262626);cursor:pointer;white-space:nowrap}
.aa-missing-btn:hover:not(:disabled){background:var(--hover,#e9e9e6)}
.aa-missing-btn:disabled{opacity:.55;cursor:default}
.aa-missing-list{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
.aa-miss-pill{display:inline-flex;align-items:center;gap:5px;font-size:11.5px;padding:2px 9px;border-radius:999px;background:var(--paper,#fff);border:1px solid var(--line,#d7d7d4);color:var(--text,#262626);font-variant-numeric:tabular-nums;max-width:100%}
.aa-miss-pill.is-clickable{cursor:pointer}
.aa-miss-pill.is-clickable:hover{border-color:var(--text,#262626)}
.aa-miss-pill.is-more{color:var(--muted,#737373);background:transparent}
.aa-miss-more-details{margin-top:6px}
.aa-miss-more-details>summary{list-style:none}
.aa-miss-more-details>summary::-webkit-details-marker{display:none}
.aa-missing-note{font-size:11.5px;color:var(--muted,#737373);margin:8px 0 0;line-height:1.45}
.aa-hbar-card{margin:0 0 16px}
.aa-hbar-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:14px}
.aa-hbar-head h3{font-size:16px;font-weight:650;margin:0;line-height:1.3}
.aa-hbar-controls{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.aa-collapse-btn{border:1px solid var(--line,#d7d7d4);background:transparent;border-radius:999px;min-height:32px;padding:4px 12px;font-size:12px;color:var(--text,#262626);cursor:pointer;white-space:nowrap}
.aa-collapse-btn:hover{background:var(--hover,#e9e9e6)}
.aa-collapse-btn[aria-pressed=true]{background:color-mix(in srgb,var(--hover,#e9e9e6) 70%,transparent);font-weight:600}
.aa-hbar-subline{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--muted,#737373);margin:0 0 10px}
.aa-hbar-subline .aa-dot{margin-top:0;width:9px;height:9px}
.aa-hbar-list{display:flex;flex-direction:column;gap:4px;--hbar-cols:28px clamp(190px,28%,275px) minmax(140px,1fr) 128px}
.aa-hbar-group{border-radius:10px}
.aa-hbar-group.is-open,.aa-hbar-group[open]{background:color-mix(in srgb,var(--hover,#e9e9e6) 24%,transparent);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--line,#d7d7d4) 65%,transparent);padding-bottom:6px}
.aa-hbar-group>summary{list-style:none}
.aa-hbar-group>summary::-webkit-details-marker{display:none}
.aa-hbar-row{display:grid;grid-template-columns:var(--hbar-cols);align-items:center;gap:12px;padding:7px 10px;border-radius:10px;width:100%;border:0;background:transparent;color:inherit;font:inherit;text-align:left}
.aa-hbar-row.is-clickable,.aa-hbar-row.is-expandable{cursor:pointer}
.aa-hbar-row.is-clickable:hover,.aa-hbar-row.is-expandable:hover{background:color-mix(in srgb,var(--hover,#e9e9e6) 55%,transparent)}
.aa-hbar-row.is-sub{padding:5px 10px;opacity:.92}
.aa-hbar-rank{display:inline-grid;place-items:center;width:24px;height:24px;border-radius:7px;background:var(--hover,#e9e9e6);color:var(--muted,#737373);font-size:11.5px;font-weight:700;font-variant-numeric:tabular-nums}
.aa-hbar-rank.is-first{background:var(--text,#262626);color:var(--bg,#f8f8f6)}
.aa-hbar-rank.is-sub{background:transparent;width:24px;height:18px}
.aa-hbar-label{display:flex;align-items:center;gap:6px;min-width:0;flex-wrap:wrap;line-height:1.3}
.aa-hbar-name{font-size:13px;font-weight:650;color:var(--text,#262626);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}
.aa-hbar-eff{font-size:11px;padding:1px 7px;border-radius:999px;background:var(--hover,#e9e9e6);color:var(--text,#262626);font-weight:500;white-space:nowrap}
.aa-hbar-part{font-size:10.5px;padding:1px 6px;border-radius:999px;border:1px dashed var(--line,#d7d7d4);color:var(--muted,#737373);white-space:nowrap}
.aa-expand-chip{font-size:11px;padding:1px 8px;border-radius:999px;border:1px solid var(--line,#d7d7d4);background:var(--paper,#fff);color:var(--muted,#737373);font-weight:600;white-space:nowrap}
.aa-hbar-row.is-expandable:hover .aa-expand-chip,.aa-expand-chip.is-open{border-color:var(--text,#262626);color:var(--text,#262626)}
.aa-hbar-group>summary .aa-expand-open{display:none}
.aa-hbar-group[open]>summary .aa-expand-closed{display:none}
.aa-hbar-group[open]>summary .aa-expand-open{display:inline}
.aa-hbar-sub-indent{color:var(--muted,#737373);font-size:12px;margin-left:4px;flex:none}
.aa-hbar-children{position:relative;display:flex;flex-direction:column;gap:2px}
.aa-hbar-children::before{content:"";position:absolute;left:21px;top:4px;bottom:8px;width:2px;border-radius:2px;background:var(--line,#d7d7d4);pointer-events:none}
.aa-hbar-track{position:relative;height:22px;border-radius:6px;background:var(--chart-track);overflow:hidden;background-image:linear-gradient(to right,transparent calc(25% - 1px),var(--chart-grid) 25%,transparent calc(25% + 1px),transparent calc(50% - 1px),var(--chart-grid) 50%,transparent calc(50% + 1px),transparent calc(75% - 1px),var(--chart-grid) 75%,transparent calc(75% + 1px))}
.aa-hbar-row.is-sub .aa-hbar-track{height:16px}
.aa-hbar-bar{height:100%;border-radius:6px;min-width:4px;transition:width .2s ease}
.aa-hbar-bar.is-incomplete{background-image:repeating-linear-gradient(45deg,rgba(255,255,255,.28) 0,rgba(255,255,255,.28) 4px,transparent 4px,transparent 8px)}
.aa-hbar-val{display:flex;flex-direction:column;align-items:flex-end;line-height:1.25;font-variant-numeric:tabular-nums;white-space:nowrap}
.aa-hbar-val strong{font-size:13.5px;font-weight:700;color:var(--text,#262626)}
.aa-hbar-row.is-sub .aa-hbar-val strong{font-size:12.5px;font-weight:600}
.aa-hbar-val small{font-size:11px;color:var(--muted,#737373);margin:0}
.aa-hbar-axis{display:grid;grid-template-columns:var(--hbar-cols);gap:12px;padding:4px 10px 0}
.aa-hbar-ticks{position:relative;height:16px;font-size:10.5px;color:var(--muted,#737373);font-variant-numeric:tabular-nums}
.aa-hbar-ticks span{position:absolute;top:0;white-space:nowrap}
.aa-tab-radio{position:absolute;opacity:0;pointer-events:none;width:1px;height:1px}
.aa-static-tabs{position:relative}
.aa-static-tab-bar label.aa-tab-lbl{display:inline-flex;align-items:center;border-radius:999px;min-height:30px;padding:4px 12px;font-size:12px;color:var(--muted,#737373);cursor:pointer;user-select:none}
.aa-static-tabs .aa-tab-panel{display:none}
.aa-static-tabs input[id$="-score"]:checked ~ .aa-panel-score,
.aa-static-tabs input[id$="-cost"]:checked ~ .aa-panel-cost,
.aa-static-tabs input[id$="-time"]:checked ~ .aa-panel-time{display:block}
.aa-static-tabs input[id$="-score"]:checked ~ .aa-hbar-head label[for$="-score"],
.aa-static-tabs input[id$="-cost"]:checked ~ .aa-hbar-head label[for$="-cost"],
.aa-static-tabs input[id$="-time"]:checked ~ .aa-hbar-head label[for$="-time"]{background:var(--hover,#e9e9e6);color:var(--text,#262626);font-weight:600}
.aa-svg{display:block;width:100%;height:auto;overflow:visible}
.aa-grid{stroke:var(--chart-grid);stroke-dasharray:2 3;stroke-width:1}
.aa-grid-v{stroke:var(--chart-grid);stroke-width:1}
.aa-axis{stroke:var(--chart-axis);stroke-width:1}
.aa-quad{fill:var(--chart-quad)}
.aa-pareto-line{stroke:var(--chart-pareto);stroke-width:1.8;stroke-dasharray:2.5 4.5;stroke-linecap:round}
.aa-effort-path{fill:none;stroke-width:1.6;stroke-opacity:.42;stroke-dasharray:5 3.5;stroke-linecap:round}
.aa-effort-path.is-regress{stroke-opacity:.62;stroke-dasharray:2.5 2.5}
.aa-pt-group.is-dominated circle{opacity:.72}
.aa-pt-lbl.is-dominated{opacity:.82}
.aa-leg-effort{width:18px;border-top:2px dashed var(--muted,#737373);opacity:.7;display:inline-block}
.aa-scaling-strip{margin-top:10px;padding:9px 12px;border-radius:10px;border:1px solid color-mix(in srgb,#d97706 32%,var(--line,#d7d7d4));background:color-mix(in srgb,#f59e0b 8%,var(--paper,#fff));display:flex;flex-direction:column;gap:6px}
.aa-scaling-title{font-size:11.5px;font-weight:650;color:#b45309}
@media(prefers-color-scheme:dark){.aa-scaling-title{color:#fbbf24}}
.aa-scaling-list{display:flex;flex-wrap:wrap;gap:6px}
.aa-scaling-chip{display:inline-flex;align-items:center;gap:6px;font-size:11.5px;padding:3px 9px;border-radius:999px;background:var(--paper,#fff);border:1px solid var(--line,#d7d7d4);color:var(--text,#262626);font-variant-numeric:tabular-nums;line-height:1.35}
.aa-tick{font-size:11px;fill:var(--muted,#737373);font-variant-numeric:tabular-nums}
.aa-axis-title{font-size:11.5px;fill:var(--muted,#737373);font-weight:500}
.aa-pt-stroke{stroke:var(--paper,#fff);stroke-width:1.8}
.aa-pt-lbl{font-size:11.5px;fill:var(--text,#262626);font-weight:500;paint-order:stroke;stroke:var(--paper,#fff);stroke-width:3px;stroke-linejoin:round}
.aa-pt-lbl.is-frontier{font-weight:700}
.aa-pt-val{fill:var(--muted,#737373);font-weight:500;font-variant-numeric:tabular-nums}
.aa-leader{stroke:var(--chart-axis);stroke-width:1}
.aa-pt-group.is-clickable{cursor:pointer}
.aa-pt-group.is-clickable:hover circle{opacity:.82}
.aa-pareto-card{margin:0 0 18px}
.aa-pareto-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:10px}
.aa-pareto-head h3{font-size:16px;font-weight:650;margin:0}
.aa-axis-tabs{display:inline-flex;border:1px solid var(--line,#d7d7d4);border-radius:999px;padding:3px;gap:2px;flex-wrap:wrap}
.aa-axis-tabs button{border:0;background:transparent;border-radius:999px;min-height:30px;padding:4px 12px;font-size:12px;color:var(--muted,#737373);cursor:pointer}
.aa-axis-tabs button[aria-pressed=true]{background:var(--hover,#e9e9e6);color:var(--text,#262626);font-weight:600}
.aa-legend{display:flex;flex-wrap:wrap;gap:6px 14px;align-items:center;font-size:12px;color:var(--muted,#737373);margin:0 0 10px}
.aa-leg-item{display:inline-flex;align-items:center;gap:6px;white-space:nowrap}
.aa-leg-dot{width:9px;height:9px;border-radius:999px;display:inline-block}
.aa-leg-quad{width:12px;height:12px;border-radius:3px;background:var(--chart-quad);border:1px solid rgba(34,197,94,.35);display:inline-block}
.aa-leg-line{width:18px;border-top:2px dotted var(--chart-pareto);display:inline-block}
.aa-leg-ring{width:9px;height:9px;border-radius:999px;border:2px dashed var(--muted,#737373);display:inline-block}
.aa-picks{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:10px;margin-top:12px}
.aa-pick-chip{padding:10px 12px;border-radius:10px;border:1px solid var(--line,#d7d7d4);background:var(--bg,#f8f8f6);display:flex;flex-direction:column;gap:2px;min-width:0}
.aa-pick-chip.is-sweet{border-color:rgba(34,197,94,.45);background:var(--chart-quad)}
.aa-pick-tag{font-size:11px;font-weight:600;color:var(--muted,#737373)}
.aa-pick-chip strong{font-size:13px;font-weight:650;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.aa-pick-meta{font-size:12px;color:var(--muted,#737373);font-variant-numeric:tabular-nums}
@media(max-width:720px){
 .aa-hbar-row{grid-template-columns:24px 1fr auto;gap:6px 10px;padding:8px}
 .aa-hbar-track{grid-column:2 / -1;grid-row:2;height:16px}
 .aa-hbar-val{grid-column:3;grid-row:1}
 .aa-hbar-axis{display:none}
 .aa-hbar-children::before{left:19px}
}
`;
 return {
  inferFamily,fmtDurationShort,fmtCostShort,fmtCostTotal,fmtTokensShort,
  enrichRows,modelGroupKey,groupEntriesByModel,hasMultiEffortModels,shouldAutoCollapseEfforts,visibleEntriesForScatter,analyzeEffortScaling,
  computePareto,logTicks,placeLabels,renderHorizontalComparisonHTML,renderBarTrioHTML,renderParetoSVG,renderParetoSectionHTML,SHARED_CSS,
 };
});
