/* Shared benchmark charts & Pareto frontier engine for the History page and standalone shared HTML reports. Zero external dependencies, CSP-safe pure SVG. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.EvalCharts=api;})(globalThis,()=>{
 const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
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
 function enrichRows(rows,opts={}){
  const list=rows||[];
  const permSet=new Set(list.map(r=>r.permissionMode||null));
  const mixedPerm=permSet.size>1;
  const getLabel=opts.label||(r=>r.model);
  const getShortLabel=opts.shortLabel||(r=>{
   const name=getLabel(r),eff=opts.effort?opts.effort(r):(r.executedEfforts?.length?r.effort+'→'+r.executedEfforts.join('/'):r.effort||'');
   const rawTags=opts.tags?opts.tags(r,mixedPerm):[];
   const extra=[eff,...rawTags].filter(Boolean).join(' · ');
   return extra?`${name} (${extra})`:name;
  });
  return list.map(r=>{
   const answered=Number(r.answered)||0,required=Number(r.required)||0;
   const scorePct=required>0?(r.total/required)*100:0;
   const avgScorePct=answered>0?(r.total/answered)*100:0;
   const avgDurationSeconds=answered>0&&Number.isFinite(r.totalDurationSeconds)&&r.totalDurationSeconds>0?r.totalDurationSeconds/answered:null;
   const avgCostUSD=answered>0&&Number.isFinite(r.costUSD)&&r.costUSD>0?r.costUSD/answered:null;
   const avgTokens=answered>0&&Number.isFinite(r.totalTokens)&&r.totalTokens>0?r.totalTokens/answered:null;
   const fam=inferFamily(r.model);
   return {
    row:r,
    key:r.key||`${r.model}|${r.effort}|${r.harness}`,
    name:getLabel(r),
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
    totalTokens:Number.isFinite(r.totalTokens)&&r.totalTokens>0?r.totalTokens:null,
    avgTokens,
   };
  });
 }
 // Upper-left Pareto frontier: lower x (cost/time/tokens) and higher y (score) is better.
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
 function barCardSVG(items,cfg){
  const t=cfg.t||(x=>x);
  const uid=cfg.uid||'c';
  const maxBars=cfg.maxBars||12;
  const shown=items.slice(0,maxBars);
  const w=380,h=264,padL=56,padR=14,padT=24,padB=94;
  const plotW=w-padL-padR,plotH=h-padT-padB;
  const maxVal=cfg.maxVal||Math.max(1e-9,...shown.map(d=>d.val));
  const step=plotW/Math.max(1,shown.length);
  const barW=Math.max(14,Math.min(36,step*0.64));
  const gridLines=[0.25,0.5,0.75,1].map(f=>{
   const y=(padT+plotH*(1-f)).toFixed(1);
   return `<line x1="${padL}" y1="${y}" x2="${w-padR}" y2="${y}" class="aa-grid"/>`;
  }).join('');
  const hasIncomplete=shown.some(d=>!d.complete);
  const defs=hasIncomplete?`<defs><pattern id="aa-hatch-${esc(uid)}" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" fill="rgba(255,255,255,0.22)"/><line x1="0" y1="0" x2="0" y2="6" stroke="rgba(255,255,255,0.48)" stroke-width="2.5"/></pattern></defs>`:'';
  const bars=shown.map((d,i)=>{
   const cx=padL+step*(i+0.5);
   const bh=Math.max(4,Math.min(plotH,(d.val/maxVal)*plotH));
   const x=(cx-barW/2).toFixed(1),y=(padT+plotH-bh).toFixed(1);
   const inside=bh>=30&&barW>=28&&d.valText.length<=5;
   const valY=inside?(padT+plotH-bh/2+4).toFixed(1):(padT+plotH-bh-5).toFixed(1);
   const valCls=inside?'aa-bar-val is-in':'aa-bar-val is-out';
   const lbl=truncate(d.shortLabel,20);
   const fill=d.family.color;
   const hatch=!d.complete?`<rect x="${x}" y="${y}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="5" fill="url(#aa-hatch-${esc(uid)})" pointer-events="none"/>`:'';
   const clickAttr=cfg.interactive?` data-chart-key="${esc(d.key)}" class="aa-bar-group is-clickable"`:' class="aa-bar-group"';
   return `<g${clickAttr}><title>${esc(d.tooltip)}</title><rect x="${x}" y="${y}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="5" fill="${esc(fill)}"/>${hatch}<text x="${cx.toFixed(1)}" y="${valY}" text-anchor="middle" class="${valCls}">${esc(d.valText)}</text><text transform="translate(${(cx+2).toFixed(1)},${(padT+plotH+10).toFixed(1)}) rotate(-38)" text-anchor="end" class="aa-bar-lbl">${esc(lbl)}</text></g>`;
  }).join('');
  return `<svg class="aa-svg aa-bar-svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(cfg.title)}">${defs}${gridLines}<line x1="${padL}" y1="${padT+plotH}" x2="${w-padR}" y2="${padT+plotH}" class="aa-axis"/>${bars}</svg>`;
 }
 function buildTooltip(e,t){
  const parts=[
   e.shortLabel,
   `${t('得分')}: ${e.total.toFixed(2)} / ${e.required} (${e.scorePct.toFixed(1)}%)`+(e.complete?'':` · ${t('已测')} ${e.answered}/${e.required}`),
  ];
  if(e.avgDurationSeconds!=null)parts.push(`${t('单题耗时')}: ${fmtDurationShort(e.avgDurationSeconds)} (${t('总耗时')} ${fmtDurationShort(e.totalDurationSeconds)})`);
  if(e.avgCostUSD!=null)parts.push(`${t('单题费用')}: ${fmtCostShort(e.avgCostUSD)} (${t('总费用')} ${fmtCostShort(e.costUSD)})`);
  if(e.avgTokens!=null)parts.push(`${t('单题 Token')}: ${fmtTokensShort(e.avgTokens)} (${t('总计')} ${fmtTokensShort(e.totalTokens)})`);
  return parts.join('\n');
 }
 function renderBarTrioHTML(entries,opts={}){
  const t=opts.t||(x=>x);
  if(!entries.length)return '';
  const hasCost=entries.some(e=>e.avgCostUSD!=null);
  const hasTokens=entries.some(e=>e.avgTokens!=null);
  const thirdMode=opts.thirdMode==='tokens'&&hasTokens?'tokens':hasCost?'cost':hasTokens?'tokens':'cost';
  const uidPrefix=opts.uid||'trio';
  const cards=[];
  // Card 1: Score (higher is better)
  const scoreItems=[...entries].sort((a,b)=>Number(b.complete)-Number(a.complete)||b.scorePct-a.scorePct||b.total-a.total).map(e=>({
   ...e,val:e.scorePct,valText:e.scorePct>=99.95?'100':e.scorePct.toFixed(1),tooltip:buildTooltip(e,t),
  }));
  const hasIncomplete=entries.some(e=>!e.complete);
  cards.push({
   dot:'#7c3aed',
   title:t('综合成绩'),
   sub:t('百分制总分 · 越高越好'),
   svg:barCardSVG(scoreItems,{t,uid:uidPrefix+'-score',maxVal:100,title:t('综合成绩'),interactive:opts.interactive}),
   foot:hasIncomplete?t('斜纹柱表示尚未测齐全部题目'):'',
  });
  // Card 2: Time per task (lower is better, fastest on left)
  const timeValid=entries.filter(e=>e.avgDurationSeconds!=null).sort((a,b)=>a.avgDurationSeconds-b.avgDurationSeconds||b.scorePct-a.scorePct);
  const timeMissing=entries.length-timeValid.length;
  cards.push({
   dot:'#eab308',
   title:t('单题平均耗时'),
   sub:t('每题平均用时 · 越短越好'),
   svg:timeValid.length?barCardSVG(timeValid.map(e=>({...e,val:e.avgDurationSeconds,valText:fmtDurationShort(e.avgDurationSeconds),tooltip:buildTooltip(e,t)})),{t,uid:uidPrefix+'-time',title:t('单题平均耗时'),interactive:opts.interactive}):`<p class="aa-empty">${esc(t('暂无可用耗时数据'))}</p>`,
   foot:timeMissing>0?t('另 {count} 组耗时未知，未计入',{count:timeMissing}):'',
  });
  // Card 3: Cost per task (lower is better) or Tokens per task fallback
  if(thirdMode==='cost'){
   const costValid=entries.filter(e=>e.avgCostUSD!=null).sort((a,b)=>a.avgCostUSD-b.avgCostUSD||b.scorePct-a.scorePct);
   const costMissing=entries.length-costValid.length;
   cards.push({
    dot:'#f97316',
    title:t('单题平均费用'),
    sub:t('每题平均花费 (USD) · 越低越好'),
    svg:costValid.length?barCardSVG(costValid.map(e=>({...e,val:e.avgCostUSD,valText:fmtCostShort(e.avgCostUSD),tooltip:buildTooltip(e,t)})),{t,uid:uidPrefix+'-cost',title:t('单题平均费用'),interactive:opts.interactive}):`<p class="aa-empty">${esc(t('当前记录暂无 USD 费用数据（订阅账号不记零）'))}</p>`,
    foot:costValid.length&&costMissing>0?t('另 {count} 组费用未知（不记零），未计入',{count:costMissing}):'',
   });
  }else{
   const tokValid=entries.filter(e=>e.avgTokens!=null).sort((a,b)=>a.avgTokens-b.avgTokens||b.scorePct-a.scorePct);
   const tokMissing=entries.length-tokValid.length;
   cards.push({
    dot:'#2563eb',
    title:t('单题平均 Token'),
    sub:t('每题平均消耗 · 越少越好'),
    svg:tokValid.length?barCardSVG(tokValid.map(e=>({...e,val:e.avgTokens,valText:fmtTokensShort(e.avgTokens),tooltip:buildTooltip(e,t)})),{t,uid:uidPrefix+'-tok',title:t('单题平均 Token'),interactive:opts.interactive}):`<p class="aa-empty">${esc(t('暂无可用 Token 数据'))}</p>`,
    foot:hasCost?(tokMissing>0?t('另 {count} 组 Token 未知，未计入',{count:tokMissing}):''):t('当前记录暂无 USD 费用数据，自动展示单题 Token 消耗')+(tokMissing>0?' · '+t('另 {count} 组未知',{count:tokMissing}):''),
   });
  }
  return `<div class="aa-trio">${cards.map(c=>`<article class="aa-card"><div class="aa-card-head"><span class="aa-dot" style="background:${esc(c.dot)}" aria-hidden="true"></span><div><h3>${esc(c.title)}</h3><p class="aa-sub">${esc(c.sub)}</p></div></div>${c.svg}${c.foot?`<p class="aa-foot">${esc(c.foot)}</p>`:''}</article>`).join('')}</div>`;
 }
 function placeLabels(nodes,box,frontierSegs=[]){
  const placed=[];
  const overlap=(a,b)=>!(a.x2<b.x1||a.x1>b.x2||a.y2<b.y1||a.y1>b.y2);
  const outOfBounds=r=>r.x1<box.x1||r.x2>box.x2||r.y1<box.y1||r.y2>box.y2;
  const segHitsRect=(s,r)=>{
   for(let k=1;k<=7;k++){
    const f=k/8,px=s.x1+(s.x2-s.x1)*f,py=s.y1+(s.y2-s.y1)*f;
    if(px>=r.x1&&px<=r.x2&&py>=r.y1&&py<=r.y2)return true;
   }
   return false;
  };
  const order=[...nodes].sort((a,b)=>Number(b.isFrontier)-Number(a.isFrontier)||b.yVal-a.yVal||a.xPx-b.xPx);
  const out=new Map();
  for(const n of order){
   const lbl=truncate(n.shortLabel,26);
   const estW=Math.max(44,lbl.length*6.8+10),estH=15;
   const cands=n.isFrontier?[
    {dx:0,dy:-13,anchor:'middle'},
    {dx:-8,dy:-12,anchor:'end'},
    {dx:10,dy:-10,anchor:'start'},
    {dx:10,dy:4,anchor:'start'},
    {dx:-10,dy:4,anchor:'end'},
    {dx:10,dy:17,anchor:'start'},
    {dx:-10,dy:17,anchor:'end'},
    {dx:0,dy:21,anchor:'middle'},
    {dx:-12,dy:-24,anchor:'end'},
    {dx:12,dy:-24,anchor:'start'},
   ]:[
    {dx:10,dy:4,anchor:'start'},
    {dx:10,dy:16,anchor:'start'},
    {dx:-10,dy:4,anchor:'end'},
    {dx:-10,dy:16,anchor:'end'},
    {dx:10,dy:-9,anchor:'start'},
    {dx:-10,dy:-9,anchor:'end'},
    {dx:0,dy:20,anchor:'middle'},
    {dx:0,dy:-13,anchor:'middle'},
    {dx:14,dy:26,anchor:'start'},
    {dx:-14,dy:26,anchor:'end'},
   ];
   let best=null,bestCost=Infinity;
   for(const c of cands){
    const tx=n.xPx+c.dx,ty=n.yPx+c.dy;
    const x1=c.anchor==='start'?tx:c.anchor==='end'?tx-estW:tx-estW/2;
    const rect={x1:x1-2,y1:ty-estH+1,x2:x1+estW+2,y2:ty+4};
    let cost=Math.hypot(c.dx,c.dy)*0.05;
    if(outOfBounds(rect))cost+=240;
    for(const prev of placed)if(overlap(rect,prev))cost+=120;
    for(const seg of frontierSegs)if(segHitsRect(seg,rect))cost+=55;
    for(const other of nodes){
     if(other===n)continue;
     const dotRect={x1:other.xPx-9,y1:other.yPx-9,x2:other.xPx+9,y2:other.yPx+9};
     if(overlap(rect,dotRect))cost+=60;
    }
    if(cost<bestCost){bestCost=cost;best={tx,ty,anchor:c.anchor,rect,lbl,leader:Math.hypot(c.dx,c.dy)>19};}
   }
   placed.push(best.rect);
   out.set(n.key,best);
  }
  return out;
 }
 function renderParetoSVG(entries,axis,opts={}){
  const t=opts.t||(x=>x);
  const spec={
   cost:{xOf:e=>e.avgCostUSD,fmtX:fmtCostShort,axisLabel:t('单题平均费用 (USD，对数刻度)'),title:t('成绩与费用性价比前沿')},
   time:{xOf:e=>e.avgDurationSeconds,fmtX:fmtDurationShort,axisLabel:t('单题平均耗时（对数刻度）'),title:t('成绩与速度效率前沿')},
   tokens:{xOf:e=>e.avgTokens,fmtX:fmtTokensShort,axisLabel:t('单题平均 Token（对数刻度）'),title:t('成绩与 Token 效率前沿')},
  }[axis];
  const pts=entries.map(e=>({...e,x:spec.xOf(e),y:e.scorePct})).filter(p=>Number.isFinite(p.x)&&p.x>0);
  if(pts.length<2)return {svg:'',frontier:[],frontierKeys:new Set(),picks:{},count:pts.length,missing:entries.length-pts.length};
  const {frontier,frontierKeys,picks}=computePareto(pts);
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
  // Attractive quadrant (upper-left): top half of Y range x left half of log-X range.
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
  const nodes=pts.map(p=>({...p,xPx:xPx(p.x),yPx:yPx(p.y),yVal:p.y,isFrontier:frontierKeys.has(p.key)}));
  const frontierSegs=[];for(let i=0;i<frontier.length-1;i++)frontierSegs.push({x1:xPx(frontier[i].x),y1:yPx(frontier[i].y),x2:xPx(frontier[i+1].x),y2:yPx(frontier[i+1].y)});
  const labels=placeLabels(nodes,{x1:padL+4,y1:padT+2,x2:w-padR-4,y2:padT+plotH-4},frontierSegs);
  const paretoLine=frontier.length>=2?`<polyline fill="none" class="aa-pareto-line" points="${frontier.map(p=>`${xPx(p.x).toFixed(1)},${yPx(p.y).toFixed(1)}`).join(' ')}"/>`:'';
  const dots=nodes.map(n=>{
   const lb=labels.get(n.key);
   const r=n.isFrontier?6.5:5.5;
   const fill=n.family.color;
   const halo=n.isFrontier?`<circle cx="${n.xPx.toFixed(1)}" cy="${n.yPx.toFixed(1)}" r="10.5" fill="${esc(fill)}" opacity="0.16"/>`:'';
   const circle=n.complete
    ?`<circle cx="${n.xPx.toFixed(1)}" cy="${n.yPx.toFixed(1)}" r="${r}" fill="${esc(fill)}" class="aa-pt-stroke"/>`
    :`<circle cx="${n.xPx.toFixed(1)}" cy="${n.yPx.toFixed(1)}" r="${r}" fill="var(--paper,#fff)" stroke="${esc(fill)}" stroke-width="2.2" stroke-dasharray="2 1.5"/>`;
   const leader=lb?.leader?`<line x1="${n.xPx.toFixed(1)}" y1="${n.yPx.toFixed(1)}" x2="${lb.tx.toFixed(1)}" y2="${(lb.ty-3).toFixed(1)}" class="aa-leader"/>`:'';
   const clickAttr=opts.interactive?` data-chart-key="${esc(n.key)}" class="aa-pt-group is-clickable"`:' class="aa-pt-group"';
   return `<g${clickAttr}><title>${esc(buildTooltip(n,t))}</title>${leader}${halo}${circle}<text x="${lb.tx.toFixed(1)}" y="${lb.ty.toFixed(1)}" text-anchor="${lb.anchor}" class="aa-pt-lbl${n.isFrontier?' is-frontier':''}">${esc(lb.lbl)}</text></g>`;
  }).join('');
  const svg=`<svg class="aa-svg aa-scatter-svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(spec.title)}"><rect x="${padL}" y="${padT}" width="${quadW}" height="${quadH}" class="aa-quad"/>${gridY}${gridX}<line x1="${padL}" y1="${padT+plotH}" x2="${w-padR}" y2="${padT+plotH}" class="aa-axis"/><line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT+plotH}" class="aa-axis"/>${paretoLine}${dots}<text x="${(padL+plotW/2).toFixed(1)}" y="${h-10}" text-anchor="middle" class="aa-axis-title">${esc(spec.axisLabel)}</text><text transform="translate(16,${(padT+plotH/2).toFixed(1)}) rotate(-90)" text-anchor="middle" class="aa-axis-title">${esc(t('综合得分 (%)'))}</text></svg>`;
  return {svg,frontier,frontierKeys,picks,count:pts.length,missing:entries.length-pts.length};
 }
 function renderFamilyLegend(entries,t){
  const seen=new Map();
  for(const e of entries)if(!seen.has(e.family.id))seen.set(e.family.id,e.family);
  const fams=[...seen.values()].map(f=>`<span class="aa-leg-item"><i class="aa-leg-dot" style="background:${esc(f.color)}"></i>${esc(f.id==='other'?t('其他'):f.label)}</span>`).join('');
  const incomplete=entries.some(e=>!e.complete)?`<span class="aa-leg-item"><i class="aa-leg-ring"></i>${esc(t('空心：未测齐'))}</span>`:'';
  return `<div class="aa-legend"><span class="aa-leg-item"><i class="aa-leg-quad"></i>${esc(t('最具性价比区间'))}</span><span class="aa-leg-item"><i class="aa-leg-line"></i>${esc(t('帕累托最优线'))}</span>${incomplete}${fams}</div>`;
 }
 function renderFrontierPicks(picks,axis,t){
  const fmtX=axis==='cost'?fmtCostShort:axis==='time'?fmtDurationShort:fmtTokensShort;
  const cards=[];
  const seen=new Set();
  const push=(tag,p,tone)=>{
   if(!p||seen.has(p.key))return;seen.add(p.key);
   cards.push(`<div class="aa-pick-chip ${tone}"><span class="aa-pick-tag">${esc(tag)}</span><strong>${esc(p.shortLabel)}</strong><span class="aa-pick-meta">${p.scorePct.toFixed(1)}% · ${esc(fmtX(p.x))}</span></div>`);
  };
  push(axis==='cost'?t('最低价前沿'):axis==='time'?t('最快速前沿'):t('最省 Token 前沿'),picks.efficient,'is-fast');
  push(t('均衡性价比推荐'),picks.balanced,'is-sweet');
  push(t('最高成绩前沿'),picks.top,'is-top');
  return cards.length?`<div class="aa-picks">${cards.join('')}</div>`:'';
 }
 function renderParetoSectionHTML(entries,axis,opts={}){
  const t=opts.t||(x=>x);
  const res=renderParetoSVG(entries,axis,opts);
  if(!res.svg)return {...res,html:''};
  const titles={
   cost:{title:t('不同价格下的最优模型（帕累托前沿）'),sub:t('越靠近左上角越优：同等单题费用下得分最高，或同等得分下最省钱')},
   time:{title:t('不同耗时下的最优模型（速度帕累托前沿）'),sub:t('越靠近左上角越优：同等单题耗时下得分最高，或同等得分下最快')},
   tokens:{title:t('不同 Token 预算下的最优模型（效率帕累托前沿）'),sub:t('越靠近左上角越优：同等单题 Token 消耗下得分最高')},
  }[axis];
  const note=res.missing>0?`<p class="aa-foot">${esc(axis==='cost'?t('仅展示含已知 USD 费用的 {shown} 组配置；另 {missing} 组费用未知（不记零）未入图',{shown:res.count,missing:res.missing}):axis==='time'?t('仅展示含耗时记录的 {shown} 组配置；另 {missing} 组耗时未知未入图',{shown:res.count,missing:res.missing}):t('仅展示含 Token 记录的 {shown} 组配置；另 {missing} 组未知未入图',{shown:res.count,missing:res.missing}))}</p>`:'';
  const html=`<article class="aa-card aa-pareto-card"><div class="aa-pareto-head"><div><h3>${esc(titles.title)}</h3><p class="aa-sub">${esc(titles.sub)}</p></div>${opts.controlsHtml||''}</div>${renderFamilyLegend(entries,t)}${res.svg}${renderFrontierPicks(res.picks,axis,t)}${note}</article>`;
  return {...res,html};
 }
 const SHARED_CSS=`
:root{--chart-openai:#262626;--chart-grid:rgba(0,0,0,.09);--chart-axis:rgba(0,0,0,.22);--chart-quad:rgba(34,197,94,.085);--chart-pareto:#525252}
@media(prefers-color-scheme:dark){:root{--chart-openai:#52525b;--chart-grid:rgba(255,255,255,.11);--chart-axis:rgba(255,255,255,.26);--chart-quad:rgba(74,222,128,.11);--chart-pareto:#a3a3a3}}
.aa-trio{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin:0 0 14px}
.aa-card{background:var(--paper,#fff);border:1px solid var(--line,#d7d7d4);border-radius:14px;padding:16px 18px;min-width:0}
.aa-card-head{display:flex;align-items:flex-start;gap:10px;margin-bottom:8px}
.aa-card-head h3{font-size:15px;font-weight:650;margin:0;line-height:1.3}
.aa-dot{width:11px;height:11px;border-radius:3px;flex:none;margin-top:4px}
.aa-sub{font-size:12px;color:var(--muted,#737373);margin:2px 0 0;line-height:1.4}
.aa-foot{font-size:11px;color:var(--muted,#737373);margin:8px 0 0;line-height:1.45}
.aa-empty{font-size:12px;color:var(--muted,#737373);padding:46px 12px;text-align:center;margin:0}
.aa-svg{display:block;width:100%;height:auto;overflow:visible}
.aa-grid{stroke:var(--chart-grid);stroke-dasharray:2 3;stroke-width:1}
.aa-grid-v{stroke:var(--chart-grid);stroke-width:1}
.aa-axis{stroke:var(--chart-axis);stroke-width:1}
.aa-quad{fill:var(--chart-quad)}
.aa-pareto-line{stroke:var(--chart-pareto);stroke-width:1.8;stroke-dasharray:2.5 4.5;stroke-linecap:round}
.aa-bar-val{font-size:10.5px;font-weight:650;font-variant-numeric:tabular-nums}
.aa-bar-val.is-in{fill:#fff}
.aa-bar-val.is-out{fill:var(--text,#262626)}
.aa-bar-lbl{font-size:10.5px;fill:var(--muted,#737373)}
.aa-tick{font-size:11px;fill:var(--muted,#737373);font-variant-numeric:tabular-nums}
.aa-axis-title{font-size:11.5px;fill:var(--muted,#737373);font-weight:500}
.aa-pt-stroke{stroke:var(--paper,#fff);stroke-width:1.8}
.aa-pt-lbl{font-size:11.5px;fill:var(--text,#262626);font-weight:500}
.aa-pt-lbl.is-frontier{font-weight:700}
.aa-leader{stroke:var(--chart-axis);stroke-width:1}
.aa-bar-group.is-clickable,.aa-pt-group.is-clickable{cursor:pointer}
.aa-bar-group.is-clickable:hover rect,.aa-pt-group.is-clickable:hover circle{opacity:.82}
.aa-pareto-card{margin:0 0 18px}
.aa-pareto-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:10px}
.aa-pareto-head h3{font-size:16px;font-weight:650;margin:0}
.aa-axis-tabs{display:inline-flex;border:1px solid var(--line,#d7d7d4);border-radius:999px;padding:3px;gap:2px;flex-wrap:wrap}
.aa-axis-tabs button{border:0;background:transparent;border-radius:999px;min-height:30px;padding:4px 12px;font-size:12px;color:var(--muted,#737373)}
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
@media(prefers-color-scheme:dark){.aa-bar-val.is-in{fill:#fff}}
@media(max-width:860px){.aa-trio{grid-template-columns:1fr}}
`;
 return {inferFamily,fmtDurationShort,fmtCostShort,fmtTokensShort,enrichRows,computePareto,renderBarTrioHTML,renderParetoSVG,renderParetoSectionHTML,SHARED_CSS};
});
