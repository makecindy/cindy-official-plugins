/* High-impact Cindy-branded social share poster renderer (2x Retina Canvas2D).
   Visual DNA aligned with cindy.app: Void Obsidian (#0F0E15), Electric Crimson (#F43D3F / #F70121),
   Warm Archival Parchment (#F3EDE2), chamfered geometry, blueprint gridlines, ghost numerals,
   official Cindy vector wordmark, and embedded Cindy character portrait. Zero external dependencies. */
(function(root,factory){
 const charts=typeof module==='object'&&module.exports?require('./charts.js'):root.EvalCharts;
 const brandArt=typeof module==='object'&&module.exports?require('./brand-art.js'):root.EvalBrandArt;
 const api=factory(charts,brandArt);
 if(typeof module==='object'&&module.exports)module.exports=api;
 else root.EvalShareCard=api;
})(globalThis,(EvalCharts,EvalBrandArt)=>{
 const defaultT=(s,p)=>p?String(s).replace(/\{(\w+)\}/g,(_,k)=>p[k]??''):String(s);

 // Official Cindy wordmark vector paths (viewBox 0 0 6828 2332, inner group translate(0,2332) scale(0.1,-0.1)).
 const WORDMARK_W=6828,WORDMARK_H=2332;
 const CINDY_RED='#F70121';
 const CINDY_UI_RED='#F43D3F';
 const CINDY_DEEP_RED='#CF2B30';
 const CINDY_VOID='#0F0E15';
 const CINDY_CREAM='#F3EDE2';
 const CINDY_SLATE='#A5A3B1';

 const CINDY_LETTER_PATHS=[
  'M5095 23309 c-2101 -114 -3626 -1029 -4433 -2661 -354 -717 -554 -1511 -639 -2538 -17 -203 -18 -562 -18 -6425 0 -5009 3 -6246 13 -6395 99 -1397 444 -2463 1081 -3340 256 -353 620 -715 980 -974 686 -495 1556 -810 2556 -925 334 -39 480 -46 925 -45 454 0 640 11 985 55 1440 183 2560 768 3341 1744 652 817 1047 1902 1168 3215 39 424 41 508 41 2385 l0 1830 -2017 3 -2018 2 0 -1807 c0 -1106 -4 -1874 -10 -1978 -49 -814 -305 -1263 -815 -1430 -341 -111 -856 -109 -1196 5 -277 92 -472 266 -604 535 -91 186 -145 383 -182 655 -17 129 -18 413 -18 6440 0 6042 1 6311 18 6440 60 440 180 745 376 952 212 225 506 338 926 355 313 12 613 -40 818 -143 414 -208 631 -655 677 -1399 6 -94 10 -748 10 -1578 l0 -1417 2018 2 2017 3 3 1195 c3 1220 -6 1775 -33 2110 -121 1473 -557 2634 -1310 3490 -118 134 -363 374 -482 472 -866 717 -1932 1094 -3303 1168 -211 11 -654 11 -875 -1z',
  'M21330 11660 l0 -11410 1938 2 1937 3 5 6728 5 6728 1804 -6678 c993 -3673 1811 -6702 1819 -6730 l15 -53 2113 0 2114 0 0 11410 0 11410 -1922 -2 -1923 -3 -5 -5335 -5 -5336 -1440 5338 -1439 5338 -2508 0 -2508 0 0 -11410z',
  'M36265 23058 c-3 -7 -4 -5141 -3 -11408 l3 -11395 3145 0 c3459 0 3268 -3 3770 60 1248 158 2227 594 2969 1320 582 570 988 1280 1241 2170 142 501 217 966 272 1685 16 212 24 11501 8 12015 -10 349 -27 604 -56 850 -150 1294 -564 2325 -1241 3095 -775 880 -1863 1401 -3270 1565 -440 51 -283 49 -3676 52 -2560 3 -3158 1 -3162 -9z m5973 -3908 c155 -12 309 -40 413 -75 491 -167 734 -597 789 -1393 14 -213 14 -11814 0 -12037 -52 -802 -297 -1236 -788 -1398 -239 -79 -350 -86 -1349 -87 l-813 0 0 7500 0 7500 808 0 c450 0 866 -5 940 -10z',
  'M48870 23055 c0 -8 1013 -3423 2250 -7590 l2250 -7575 0 -3820 0 -3820 2115 0 2115 0 0 3823 0 3823 2245 7560 c1236 4157 2249 7571 2252 7587 l6 27 -2052 0 -2051 0 -9 -22 c-4 -13 -534 -2022 -1177 -4465 -643 -2443 -1172 -4436 -1175 -4430 -4 7 -527 1990 -1164 4407 -636 2417 -1164 4421 -1173 4453 l-15 57 -2209 0 c-1923 0 -2208 -2 -2208 -15z',
  'M16013 13432 l-2112 -1447 0 -5867 -1 -5868 2109 0 2109 0 6 1743 c4 958 6 4249 4 7314 l-3 5571 -2112 -1446z',
 ];
 const CINDY_MARK_PATHS=[
  'M13122 21394 l3 -1627 1057 -731 c581 -402 1057 -733 1057 -736 0 -3 -476 -335 -1059 -738 l-1060 -733 0 -1630 0 -1630 133 91 c72 50 1427 978 3010 2063 l2877 1971 0 606 -1 605 -3000 2055 c-1650 1130 -3005 2057 -3010 2058 -5 2 -8 -635 -7 -1624z',
  'M61560 2360 l0 -2120 3360 0 3360 0 0 2120 0 2120 -3360 0 -3360 0 0 -2120z',
 ];

 function renderCindyWordmarkSVG(opts={}){
  const h=Number(opts.height)||22;
  const w=Math.round((h*WORDMARK_W/WORDMARK_H)*10)/10;
  const fill=opts.fill||'currentColor';
  return `<svg class="cindy-wordmark" width="${w}" height="${h}" viewBox="0 0 ${WORDMARK_W} ${WORDMARK_H}" role="img" aria-label="Cindy" xmlns="http://www.w3.org/2000/svg"><g transform="translate(0,${WORDMARK_H}) scale(0.1,-0.1)"><g fill="${fill}">${CINDY_LETTER_PATHS.map(d=>`<path d="${d}"/>`).join('')}</g><g fill="${CINDY_RED}">${CINDY_MARK_PATHS.map(d=>`<path d="${d}"/>`).join('')}</g></g></svg>`;
 }

 let cachedCharPromise=null;
 function loadBrandCharacter(){
  if(cachedCharPromise)return cachedCharPromise;
  const src=EvalBrandArt?.CINDY_CHARACTER_DATA_URI;
  if(!src||typeof Image==='undefined')return Promise.resolve(null);
  cachedCharPromise=new Promise(resolve=>{
   const img=new Image();
   img.onload=()=>resolve(img);
   img.onerror=()=>resolve(null);
   img.src=src;
  });
  return cachedCharPromise;
 }

 const THEMES={
  // Classic cindy.app editorial aesthetic: Void Obsidian Hero + Crimson Ticker + Warm Archival Parchment body
  light:{
   id:'light',
   bg:'#F3EDE2',
   dotColor:'rgba(15,14,21,.075)',
   card:'#FAF8F3',
   cardBorder:'#DCD4C5',
   cardShadow:'rgba(15,14,21,.055)',
   cardAccent1:'#F43D3F',
   cardAccent2:'#0F0E15',
   kpiSweetBg:'#F0F7F2',
   kpiSweetBorder:'rgba(21,128,61,.35)',
   text:'#0F0E15',
   muted:'#5D5B66',
   subtle:'#87848F',
   divider:'#E2DBCE',
   rowAlt:'rgba(15,14,21,.024)',
   rowTopBg:'rgba(244,61,63,.055)',
   pillBg:'#ECE6DA',
   pillText:'#1B1A23',
   pillBorder:'#D5CDBE',
   rank1Bg:'#F43D3F',
   rank1Text:'#FAF8F3',
   rankBg:'#1B1A24',
   rankText:'#F3EDE2',
   rankPartialBg:'#E4DDD0',
   rankPartialText:'#6A6773',
   track:'#EAE3D6',
   grid:'rgba(15,14,21,.085)',
   axis:'rgba(15,14,21,.28)',
   quad:'rgba(22,163,74,.085)',
   pareto:'#F43D3F',
   frontierPillBg:'rgba(244,61,63,.11)',
   frontierPillText:'#CF2B30',
   sweetText:'#15803D',
   openai:'#16151F',
   ghostNum:'rgba(15,14,21,.055)',
   hatch:'rgba(255,255,255,.34)',
   haloAlpha:0.20,
   chipBg:'#F5F0E6',
   heroScoreAccent:'#CF2B30',
  },
  // Full Void Obsidian Cyber-Editorial Dark Mode
  dark:{
   id:'dark',
   bg:'#0F0E15',
   gridColor:'rgba(243,237,226,.032)',
   card:'#161520',
   cardBorder:'#2B293A',
   cardShadow:'rgba(0,0,0,.35)',
   cardAccent1:'#F43D3F',
   cardAccent2:'#F3EDE2',
   kpiSweetBg:'rgba(34,197,94,.09)',
   kpiSweetBorder:'rgba(74,222,128,.35)',
   text:'#F3EDE2',
   muted:'#9B99AA',
   subtle:'#767486',
   divider:'#272536',
   rowAlt:'rgba(243,237,226,.024)',
   rowTopBg:'rgba(244,61,63,.085)',
   pillBg:'#232132',
   pillText:'#F3EDE2',
   pillBorder:'#37354A',
   rank1Bg:'#F43D3F',
   rank1Text:'#0F0E15',
   rankBg:'#262436',
   rankText:'#F3EDE2',
   rankPartialBg:'#201E2E',
   rankPartialText:'#848296',
   track:'#222030',
   grid:'rgba(243,237,226,.09)',
   axis:'rgba(243,237,226,.28)',
   quad:'rgba(74,222,128,.095)',
   pareto:'#F43D3F',
   frontierPillBg:'rgba(244,61,63,.18)',
   frontierPillText:'#FF6B6D',
   sweetText:'#4ADE80',
   openai:'#9E9CB0',
   ghostNum:'rgba(243,237,226,.055)',
   hatch:'rgba(255,255,255,.24)',
   haloAlpha:0.25,
   chipBg:'#1D1B29',
   heroScoreAccent:'#FF585A',
  },
 };

 function familyColor(entry,theme){
  if(entry.family?.id==='openai')return theme.openai;
  return entry.family?.color||'#64748b';
 }

 function buildShareCardModel(standingsRows,opts={}){
  const t=opts.t||defaultT;
  const maxRows=Number.isFinite(opts.maxRows)&&opts.maxRows>0?opts.maxRows:12;
  const entries=EvalCharts.enrichRows(standingsRows||[],{
   label:opts.label||(r=>r.model),
   effort:opts.effort||(r=>r.executedEfforts?.length?r.effort+'→'+r.executedEfforts.join('/'):r.effort||''),
   tags:opts.tags||((r,mp)=>[...(r.fast==='ultrafast'?['Ultrafast']:r.fast===true?['Fast']:[]),...(mp&&r.permissionMode?[t(r.permissionMode==='bypassPermissions'?'完全权限':'Auto 审批')]:[])]),
  });
  const hasMulti=EvalCharts.hasMultiEffortModels(entries);
  const collapseEfforts=opts.collapseEfforts!==undefined?!!opts.collapseEfforts:EvalCharts.shouldAutoCollapseEfforts(entries);
  let displayEntries=[];
  let hiddenEffortsTotal=0;
  const siblingCounts=new Map();
  if(collapseEfforts&&hasMulti){
   const groups=EvalCharts.groupEntriesByModel(entries);
   groups.sort((a,b)=>
    Number(b.best.complete)-Number(a.best.complete)||
    b.best.scorePct-a.best.scorePct||
    b.best.total-a.best.total||
    (a.best.avgCostUSD??Infinity)-(b.best.avgCostUSD??Infinity)||
    (a.best.avgDurationSeconds??Infinity)-(b.best.avgDurationSeconds??Infinity)
   );
   for(const g of groups){
    displayEntries.push(g.best);
    if(g.siblings.length>0){
     siblingCounts.set(g.best.key,g.siblings.length);
     hiddenEffortsTotal+=g.siblings.length;
    }
   }
  }else{
   displayEntries=[...entries].sort((a,b)=>
    Number(b.complete)-Number(a.complete)||
    b.scorePct-a.scorePct||
    b.total-a.total||
    (a.avgCostUSD??Infinity)-(b.avgCostUSD??Infinity)||
    (a.avgDurationSeconds??Infinity)-(b.avgDurationSeconds??Infinity)
   );
  }

  const hasCostPool=entries.filter(e=>e.avgCostUSD!=null&&e.avgCostUSD>0).length>=2;
  const hasTimePool=entries.filter(e=>e.avgDurationSeconds!=null&&e.avgDurationSeconds>0).length>=2;
  const paretoAxis=opts.includePareto===false?null:(hasCostPool?'cost':hasTimePool?'time':null);
  let pareto=null;
  let frontierKeys=new Set();
  if(paretoAxis){
   const xOf=paretoAxis==='cost'?(e=>e.avgCostUSD):(e=>e.avgDurationSeconds);
   const scatterBase=EvalCharts.visibleEntriesForScatter(entries,collapseEfforts&&hasMulti,[],{axis:paretoAxis});
   const visValid=scatterBase.filter(e=>Number.isFinite(xOf(e))&&xOf(e)>0);
   const basePool=visValid.length>=2?scatterBase:entries;
   const pool=visValid.length>=2?visValid:entries.filter(e=>Number.isFinite(xOf(e))&&xOf(e)>0);
   if(pool.length>=2){
    const pts=pool.map(e=>({...e,x:xOf(e),y:e.scorePct}));
    const missingEntries=basePool.filter(e=>!(Number.isFinite(xOf(e))&&xOf(e)>0)).sort((a,b)=>Number(b.complete)-Number(a.complete)||b.scorePct-a.scorePct||b.total-a.total);
    const res=EvalCharts.computePareto(pts);
    frontierKeys=res.frontierKeys;
    pareto={
     axis:paretoAxis,
     title:paretoAxis==='cost'?t('不同价格下的最优模型（帕累托前沿）'):t('不同耗时下的最优模型（速度帕累托前沿）'),
     sub:paretoAxis==='cost'?t('越靠近左上角越优：同等单题费用下得分最高，或同等得分下最省钱'):t('越靠近左上角越优：同等单题耗时下得分最高，或同等得分下最快'),
     axisLabel:paretoAxis==='cost'?t('单题平均费用 (USD，对数刻度)'):t('单题平均耗时（对数刻度）'),
     points:pts,
     frontier:res.frontier,
     frontierKeys:res.frontierKeys,
     picks:res.picks,
     missing:missingEntries.length,
     missingLabels:missingEntries.slice(0,5).map(e=>e.shortLabel),
    };
   }
  }

  const kpis=[];
  const top=displayEntries[0]||null;
  const completePool=displayEntries.filter(e=>e.complete);
  const kpiPool=completePool.length?completePool:displayEntries;
  if(top){
   kpis.push({
    idx:'01',
    label:t('综合最高分'),
    value:top.scorePct>=99.95?'100%':top.scorePct.toFixed(1)+'%',
    unit:`${top.total.toFixed(2)} / ${top.required}`,
    sub:[top.name,top.variantLabel].filter(Boolean).join(' · '),
    tone:'champion',
   });
  }
  const costPool=kpiPool.filter(e=>e.avgCostUSD!=null&&e.avgCostUSD>0).sort((a,b)=>a.avgCostUSD-b.avgCostUSD);
  const speedPool=kpiPool.filter(e=>e.avgDurationSeconds!=null&&e.avgDurationSeconds>0).sort((a,b)=>a.avgDurationSeconds-b.avgDurationSeconds);
  const sweet=pareto?.axis==='cost'&&pareto.picks?.balanced?pareto.picks.balanced:null;
  if(sweet){
   kpis.push({
    idx:'02',
    label:t('均衡性价比推荐'),
    value:EvalCharts.fmtCostShort(sweet.avgCostUSD),
    unit:'/ '+t('题'),
    sub:`${sweet.name}${sweet.variantLabel?' · '+sweet.variantLabel:''} · ${sweet.scorePct.toFixed(1)}%`,
    tone:'sweet',
   });
  }else if(costPool[0]){
   const c=costPool[0];
   kpis.push({
    idx:'02',
    label:t('最低单题费用'),
    value:EvalCharts.fmtCostShort(c.avgCostUSD),
    unit:'/ '+t('题'),
    sub:`${c.name}${c.variantLabel?' · '+c.variantLabel:''} · ${c.scorePct.toFixed(1)}%`,
    tone:'default',
   });
  }else{
   const cc=entries.filter(e=>e.complete).length;
   kpis.push({
    idx:'02',
    label:t('参评规模'),
    value:String(entries.length),
    unit:t('组配置'),
    sub:cc?t('{count} 组已测齐',{count:cc}):t('尚无完整测齐配置'),
    tone:'default',
   });
  }
  if(speedPool[0]){
   const sp=speedPool[0];
   kpis.push({
    idx:'03',
    label:t('最快单题耗时'),
    value:EvalCharts.fmtDurationShort(sp.avgDurationSeconds),
    unit:'/ '+t('题'),
    sub:`${sp.name}${sp.variantLabel?' · '+sp.variantLabel:''} · ${sp.scorePct.toFixed(1)}%`,
    tone:'default',
   });
  }else{
   const cc=entries.filter(e=>e.complete).length;
   kpis.push({
    idx:'03',
    label:t('测齐进度'),
    value:`${cc}/${entries.length}`,
    unit:t('组'),
    sub:t('{count} 道实战题',{count:opts.questionCount||top?.required||0}),
    tone:'default',
   });
  }

  let rank=0;
  const rows=displayEntries.slice(0,maxRows).map(e=>{
   const rankLabel=e.complete?String(++rank):'—';
   return {
    entry:e,
    rankLabel,
    isFirst:rankLabel==='1',
    siblingCount:siblingCounts.get(e.key)||0,
    isFrontier:frontierKeys.has(e.key),
    frontierKind:pareto?.axis||null,
   };
  });
  const truncatedRows=Math.max(0,displayEntries.length-rows.length);
  const questionCount=Number(opts.questionCount)||top?.required||0;
  const modeLabel=t(opts.mode==='average'?'历次平均':'最新成绩');
  const dateStr=opts.date||new Date().toISOString().slice(0,10);
  const hasApproxCost=entries.some(e=>e.avgCostUSD!=null&&e.costApproximate);
  const hasIncomplete=displayEntries.some(e=>!e.complete);

  return {
   title:String(opts.title||t('模型成绩')),
   subtitle:String(opts.subtitle||t('真实工程任务 · 独立自动化验收 · 客观分值评测')),
   dateStr,
   modeLabel,
   questionCount,
   totalConfigs:entries.length,
   visibleConfigs:displayEntries.length,
   collapseEfforts:collapseEfforts&&hasMulti,
   hasMulti,
   hiddenEffortsTotal,
   kpis,
   rows,
   truncatedRows,
   pareto,
   hasApproxCost,
   hasIncomplete,
   brandTagline:t('由 Cindy 评测工坊本地实测并生成'),
   brandModule:t('评测工坊'),
   tickerText:t('CINDY 评测工坊  ◆  真实工程任务  ◆  独立自动化验收  ◆  客观分值评测  ◆  CONSIDER IT DONE'),
   trustNote:hasApproxCost
    ?t('按公开 API 牌价折算等价 USD · 不含源码与账号')
    :t('客观自动化验收 · 不含源码与账号'),
  };
 }

 // ---- Canvas2D Drawing Primitives ----
 const FONT_STACK='Inter, -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Segoe UI", system-ui, sans-serif';
 const MONO_STACK='"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
 function fontSpec(weight,size){return `${weight} ${size}px ${FONT_STACK}`;}
 function monoSpec(weight,size){return `${weight} ${size}px ${MONO_STACK}`;}

 function roundRectPath(ctx,x,y,w,h,r){
  const rad=Math.min(r,w/2,h/2);
  ctx.beginPath();
  ctx.moveTo(x+rad,y);
  ctx.arcTo(x+w,y,x+w,y+h,rad);
  ctx.arcTo(x+w,y+h,x,y+h,rad);
  ctx.arcTo(x,y+h,x,y,rad);
  ctx.arcTo(x,y,x+w,y,rad);
  ctx.closePath();
 }

 function chamferPath(ctx,x,y,w,h,tl,tr,br,bl){
  ctx.beginPath();
  ctx.moveTo(x+tl,y);
  ctx.lineTo(x+w-tr,y);
  if(tr)ctx.lineTo(x+w,y+tr);
  ctx.lineTo(x+w,y+h-br);
  if(br)ctx.lineTo(x+w-br,y+h);
  ctx.lineTo(x+bl,y+h);
  if(bl)ctx.lineTo(x,y+h-bl);
  ctx.lineTo(x,y+tl);
  ctx.closePath();
 }

 function fillRectCard(ctx,x,y,w,h,theme,topAccentColor){
  ctx.save();
  ctx.shadowColor=theme.cardShadow;
  ctx.shadowBlur=18;
  ctx.shadowOffsetY=6;
  roundRectPath(ctx,x,y,w,h,4);
  ctx.fillStyle=theme.card;
  ctx.fill();
  ctx.restore();
  roundRectPath(ctx,x,y,w,h,4);
  ctx.strokeStyle=theme.cardBorder;
  ctx.lineWidth=1;
  ctx.stroke();
  if(topAccentColor){
   ctx.fillStyle=topAccentColor;
   ctx.fillRect(x,y,w,3);
  }
 }

 function fitText(ctx,str,maxW){
  const s=String(str??'');
  if(!s||ctx.measureText(s).width<=maxW)return s;
  let lo=0,hi=s.length;
  while(lo<hi){
   const mid=(lo+hi+1)>>1;
   if(ctx.measureText(s.slice(0,mid)+'…').width<=maxW)lo=mid;
   else hi=mid-1;
  }
  return s.slice(0,Math.max(1,lo))+'…';
 }

 function drawTag(ctx,x,y,text,opts={}){
  const padX=opts.padX??7,h=opts.height??19,fs=opts.fontSize??11,weight=opts.weight??600,rad=opts.radius??3;
  ctx.font=(opts.mono?monoSpec:fontSpec)(weight,fs);
  const tw=ctx.measureText(text).width;
  const w=tw+padX*2;
  roundRectPath(ctx,x,y,w,h,rad);
  if(opts.bg){ctx.fillStyle=opts.bg;ctx.fill();}
  if(opts.border){
   ctx.save();
   if(opts.dashed)ctx.setLineDash([3,2]);
   ctx.strokeStyle=opts.border;ctx.lineWidth=1;ctx.stroke();
   ctx.restore();
  }
  ctx.fillStyle=opts.color||'#333';
  ctx.textBaseline='middle';
  ctx.textAlign='left';
  ctx.fillText(text,x+padX,y+h/2+0.5);
  return w;
 }

 function drawCrosshair(ctx,cx,cy,size,color){
  ctx.save();
  ctx.strokeStyle=color;ctx.lineWidth=1.2;
  ctx.beginPath();
  ctx.moveTo(cx-size,cy);ctx.lineTo(cx+size,cy);
  ctx.moveTo(cx,cy-size);ctx.lineTo(cx,cy+size);
  ctx.stroke();
  ctx.restore();
 }

 function drawCindyWordmark(ctx,x,y,targetH,letterColor,opts={}){
  const scale=(targetH/WORDMARK_H)*0.1;
  const width=targetH*(WORDMARK_W/WORDMARK_H);
  ctx.save();
  ctx.translate(x,y+targetH);
  ctx.scale(scale,-scale);
  if(typeof Path2D==='function'){
   if(opts.strokeOnly){
    ctx.strokeStyle=letterColor;
    ctx.lineWidth=opts.strokeWidth||140;
    for(const d of CINDY_LETTER_PATHS)ctx.stroke(new Path2D(d));
    for(const d of CINDY_MARK_PATHS)ctx.stroke(new Path2D(d));
   }else{
    ctx.fillStyle=letterColor;
    for(const d of CINDY_LETTER_PATHS)ctx.fill(new Path2D(d));
    ctx.fillStyle=opts.redColor||CINDY_RED;
    for(const d of CINDY_MARK_PATHS)ctx.fill(new Path2D(d));
   }
  }else if(!opts.strokeOnly){
   ctx.restore();
   ctx.save();
   ctx.font=fontSpec(800,targetH);
   ctx.fillStyle=letterColor;
   ctx.textBaseline='top';ctx.textAlign='left';
   ctx.fillText('CiNDY_',x,y);
  }
  ctx.restore();
  return width;
 }

 function computePosterLayout(model){
  const W=1080,PAD=40,INNER=W-PAD*2; // 1000
  const heroH=304;
  const tickerH=36;
  const topBodyGap=28;
  const kpiH=model.kpis.length?108:0;
  const kpiGap=kpiH?22:0;

  const rowH=64,rowGap=4;
  const lbHeadH=74;
  const lbAxisH=28;
  const lbFootH=(model.truncatedRows>0||model.hasIncomplete||model.collapseEfforts)?28:8;
  const lbCardH=22+lbHeadH+(model.rows.length*rowH)+Math.max(0,model.rows.length-1)*rowGap+lbAxisH+lbFootH+18;

  let paretoCardH=0,paretoPlotH=356,paretoPicksH=0;
  if(model.pareto&&model.pareto.points.length>=2){
   const picksCount=['efficient','balanced','top'].filter(k=>model.pareto.picks?.[k]).length;
   paretoPicksH=picksCount?78:0;
   const pFootH=(model.collapseEfforts&&model.hiddenEffortsTotal>0)||model.pareto.missing>0||model.hasApproxCost?26:4;
   paretoCardH=22+72+28+paretoPlotH+paretoPicksH+pFootH+20;
  }
  const paretoGap=paretoCardH?22:0;
  const bottomBodyGap=32;
  const footerH=76;
  const H=heroH+tickerH+topBodyGap+kpiH+kpiGap+lbCardH+paretoGap+paretoCardH+bottomBodyGap+footerH;
  return {W,H,PAD,INNER,heroH,tickerH,topBodyGap,kpiH,kpiGap,rowH,rowGap,lbCardH,paretoCardH,paretoGap,paretoPlotH,paretoPicksH,bottomBodyGap,footerH};
 }

 function renderShareCardToCanvas(canvas,model,opts={}){
  const t=opts.t||defaultT;
  const theme=THEMES[opts.theme==='dark'?'dark':'light'];
  const scale=opts.scale||2;
  const charImg=opts.characterImg||null;
  const L=computePosterLayout(model);

  canvas.width=Math.round(L.W*scale);
  canvas.height=Math.round(L.H*scale);
  const ctx=canvas.getContext('2d');
  ctx.save();
  ctx.scale(scale,scale);

  // ==================== 1. FULL-BLEED BODY BACKGROUND ====================
  ctx.fillStyle=theme.bg;
  ctx.fillRect(0,0,L.W,L.H);

  // Subtle architectural grid/dot texture on data body
  const bodyTop=L.heroH+L.tickerH,bodyBottom=L.H-L.footerH;
  if(theme.id==='light'){
   ctx.fillStyle=theme.dotColor;
   for(let gx=20;gx<L.W;gx+=28){
    for(let gy=bodyTop+18;gy<bodyBottom;gy+=28){
     ctx.fillRect(gx,gy,1.5,1.5);
    }
   }
  }else{
   ctx.strokeStyle=theme.gridColor;ctx.lineWidth=1;
   for(let gx=0;gx<L.W;gx+=44){ctx.beginPath();ctx.moveTo(gx+0.5,bodyTop);ctx.lineTo(gx+0.5,bodyBottom);ctx.stroke();}
   for(let gy=bodyTop;gy<bodyBottom;gy+=44){ctx.beginPath();ctx.moveTo(0,gy+0.5);ctx.lineTo(L.W,gy+0.5);ctx.stroke();}
   const bgGlow=ctx.createRadialGradient(L.W*0.85,bodyBottom-120,20,L.W*0.85,bodyBottom-120,420);
   bgGlow.addColorStop(0,'rgba(244,61,63,.09)');
   bgGlow.addColorStop(1,'rgba(244,61,63,0)');
   ctx.fillStyle=bgGlow;
   ctx.fillRect(0,bodyTop,L.W,bodyBottom-bodyTop);
  }

  // ==================== 2. DRAMATIC VOID OBSIDIAN HERO BANNER ====================
  ctx.save();
  ctx.beginPath();ctx.rect(0,0,L.W,L.heroH);ctx.clip();
  ctx.fillStyle=CINDY_VOID;
  ctx.fillRect(0,0,L.W,L.heroH);

  // Blueprint grid inside Hero
  ctx.strokeStyle='rgba(243,237,226,.035)';ctx.lineWidth=1;
  for(let gx=0;gx<L.W;gx+=44){ctx.beginPath();ctx.moveTo(gx+0.5,0);ctx.lineTo(gx+0.5,L.heroH);ctx.stroke();}
  for(let gy=0;gy<L.heroH;gy+=44){ctx.beginPath();ctx.moveTo(0,gy+0.5);ctx.lineTo(L.W,gy+0.5);ctx.stroke();}

  // Crimson radial energy glow behind right character portrait
  const heroGlow=ctx.createRadialGradient(845,154,30,845,154,360);
  heroGlow.addColorStop(0,'rgba(244,61,63,.32)');
  heroGlow.addColorStop(0.55,'rgba(111,13,19,.16)');
  heroGlow.addColorStop(1,'rgba(15,14,21,0)');
  ctx.fillStyle=heroGlow;
  ctx.fillRect(0,0,L.W,L.heroH);

  // Giant ghost outlined CINDY backdrop watermark (straight from cindy.app hero)
  drawCindyWordmark(ctx,140,-18,220,'rgba(244,61,63,.08)',{strokeOnly:true,strokeWidth:110});

  // Top crimson accent bar (editorial signature)
  ctx.fillStyle=CINDY_UI_RED;
  ctx.fillRect(0,0,L.W,4);

  // Architectural crosshairs
  drawCrosshair(ctx,664,44,8,'rgba(243,237,226,.36)');
  drawCrosshair(ctx,684,264,6,'rgba(244,61,63,.55)');

  // Left Editorial Hero Stack
  const hx=L.PAD+4;
  // Kicker: —— CINDY // EVAL LAB
  ctx.fillStyle=CINDY_UI_RED;
  ctx.fillRect(hx,36,24,2);
  ctx.font=monoSpec(700,12);
  ctx.fillStyle=CINDY_UI_RED;
  ctx.textAlign='left';ctx.textBaseline='middle';
  ctx.fillText('CINDY // EVAL LAB',hx+34,37);

  // Official vector CINDY wordmark in warm cream + logo red
  drawCindyWordmark(ctx,hx,58,44,CINDY_CREAM,{redColor:CINDY_RED});

  // Bank Title + crimson accent dot
  const titleMaxW=612;
  ctx.font=fontSpec(800,35);
  ctx.fillStyle=CINDY_CREAM;
  ctx.textBaseline='top';ctx.textAlign='left';
  const fittedTitle=fitText(ctx,model.title,titleMaxW-18);
  ctx.fillText(fittedTitle,hx,118);
  const titleW=ctx.measureText(fittedTitle).width;
  ctx.fillStyle=CINDY_UI_RED;
  ctx.fillRect(hx+titleW+7,145,8,8);

  // Subtitle
  ctx.font=fontSpec(450,14.5);
  ctx.fillStyle=CINDY_SLATE;
  ctx.fillText(fitText(ctx,model.subtitle,titleMaxW),hx,166);

  // Chamfered metadata strip at bottom-left of Hero
  const metaParts=[model.dateStr,model.questionCount?t('{count} 道题',{count:model.questionCount}):'',model.modeLabel].filter(Boolean).join('  ·  ');
  ctx.font=monoSpec(600,12.5);
  const metaW=ctx.measureText(metaParts).width+36;
  const metaX=hx,metaY=218,metaH=34;
  chamferPath(ctx,metaX,metaY,metaW,metaH,0,0,10,0);
  ctx.fillStyle='rgba(243,237,226,.07)';
  ctx.fill();
  ctx.strokeStyle='rgba(243,237,226,.16)';
  ctx.lineWidth=1;ctx.stroke();
  ctx.fillStyle=CINDY_UI_RED;
  ctx.fillRect(metaX,metaY,3.5,metaH);
  ctx.fillStyle=CINDY_CREAM;
  ctx.textBaseline='middle';ctx.textAlign='left';
  ctx.fillText(metaParts,metaX+16,metaY+metaH/2+0.5);

  // Compact model count badge beside meta strip
  const cfgBadge=t('{count} 组实测配置',{count:model.totalConfigs});
  ctx.font=monoSpec(600,11.5);
  const cfgW=ctx.measureText(cfgBadge).width+24;
  const cfgX=metaX+metaW+12;
  if(cfgX+cfgW<670){
   chamferPath(ctx,cfgX,metaY,cfgW,metaH,0,8,0,0);
   ctx.strokeStyle='rgba(244,61,63,.45)';ctx.lineWidth=1;ctx.stroke();
   ctx.fillStyle='#FF7A7C';
   ctx.textAlign='center';
   ctx.fillText(cfgBadge,cfgX+cfgW/2,metaY+metaH/2+0.5);
  }

  // Right Character Portrait Composition (official Cindy share character art!)
  const portSize=234;
  const portX=L.W-L.PAD-portSize-16;
  const portY=32;

  // Offset solid crimson graphic backing block (chamfered)
  chamferPath(ctx,portX+10,portY+10,portSize,portSize,18,0,18,0);
  ctx.fillStyle=CINDY_UI_RED;
  ctx.fill();

  // Clipped chamfered character portrait
  ctx.save();
  chamferPath(ctx,portX,portY,portSize,portSize,18,0,18,0);
  ctx.clip();
  ctx.fillStyle=CINDY_DEEP_RED;
  ctx.fillRect(portX,portY,portSize,portSize);
  if(charImg&&charImg.naturalWidth>0){
   ctx.drawImage(charImg,portX,portY,portSize,portSize);
   // Subtle editorial vignette at bottom edge for nameplate legibility
   const vig=ctx.createLinearGradient(portX,portY+portSize*0.62,portX,portY+portSize);
   vig.addColorStop(0,'rgba(15,14,21,0)');
   vig.addColorStop(1,'rgba(15,14,21,.48)');
   ctx.fillStyle=vig;
   ctx.fillRect(portX,portY+portSize*0.62,portSize,portSize*0.38);
  }else{
   // Crisp geometric fallback if image not preloaded (e.g. headless Node unit test)
   drawCindyWordmark(ctx,portX+24,portY+86,60,CINDY_CREAM,{redColor:CINDY_VOID});
  }
  ctx.restore();

  // Sharp portrait rim border
  chamferPath(ctx,portX,portY,portSize,portSize,18,0,18,0);
  ctx.strokeStyle='rgba(243,237,226,.34)';
  ctx.lineWidth=1.5;ctx.stroke();

  // Diagonal crimson energy slash accent across lower-right corner (cindy.app motif)
  ctx.save();
  ctx.strokeStyle='rgba(244,61,63,.72)';ctx.lineWidth=2.2;
  ctx.beginPath();ctx.moveTo(portX+portSize-36,portY+portSize+18);ctx.lineTo(portX+portSize+22,portY+portSize-40);ctx.stroke();
  ctx.restore();

  // Overlapping tactical nameplate "CINDY // 评测工坊" (echoing "CINDY // ALTER EGO")
  const plateTxt=`CINDY // ${model.brandModule}`;
  ctx.font=monoSpec(700,11.5);
  const plateW=ctx.measureText(plateTxt).width+26;
  const plateX=portX-24,plateY=portY+portSize-32,plateH=26;
  ctx.fillStyle='rgba(15,14,21,.92)';
  ctx.fillRect(plateX,plateY,plateW,plateH);
  ctx.strokeStyle='rgba(243,237,226,.25)';ctx.lineWidth=1;
  ctx.strokeRect(plateX+0.5,plateY+0.5,plateW-1,plateH-1);
  ctx.fillStyle=CINDY_UI_RED;
  ctx.fillRect(plateX,plateY,3,plateH);
  ctx.fillStyle=CINDY_CREAM;
  ctx.textAlign='left';ctx.textBaseline='middle';
  ctx.fillText(plateTxt,plateX+13,plateY+plateH/2+0.5);

  // Subtle vertical right-margin coordinate stamp
  ctx.save();
  ctx.translate(L.W-18,L.heroH/2);
  ctx.rotate(Math.PI/2);
  ctx.font=monoSpec(600,9.5);
  ctx.fillStyle='rgba(243,237,226,.34)';
  ctx.textAlign='center';ctx.textBaseline='middle';
  ctx.fillText('PROJECT CINDY  ·  EVAL_LAB',0,0);
  ctx.restore();

  ctx.restore();

  // ==================== 3. ELECTRIC CRIMSON TICKER RIBBON ====================
  const tickY=L.heroH;
  ctx.fillStyle=CINDY_UI_RED;
  ctx.fillRect(0,tickY,L.W,L.tickerH);
  ctx.fillStyle=CINDY_VOID;
  ctx.fillRect(0,tickY,L.W,1.5);
  ctx.fillRect(0,tickY+L.tickerH-1.5,L.W,1.5);
  ctx.font=monoSpec(700,12);
  ctx.fillStyle=CINDY_CREAM;
  ctx.textAlign='center';ctx.textBaseline='middle';
  ctx.fillText(fitText(ctx,model.tickerText,L.W-48),L.W/2,tickY+L.tickerH/2+0.5);

  let y=L.heroH+L.tickerH+L.topBodyGap;

  // ==================== 4. 3 ARCHITECTURAL KPI HIGHLIGHT CARDS ====================
  if(model.kpis.length){
   const gap=16;
   const cols=model.kpis.length;
   const cw=(L.INNER-gap*(cols-1))/cols;
   model.kpis.forEach((k,i)=>{
    const kx=L.PAD+i*(cw+gap);
    const isChamp=k.tone==='champion';
    const isSweet=k.tone==='sweet';
    ctx.save();
    ctx.shadowColor=theme.cardShadow;ctx.shadowBlur=14;ctx.shadowOffsetY=4;
    roundRectPath(ctx,kx,y,cw,L.kpiH,4);
    ctx.fillStyle=isSweet?theme.kpiSweetBg:theme.card;
    ctx.fill();
    ctx.restore();
    roundRectPath(ctx,kx,y,cw,L.kpiH,4);
    ctx.strokeStyle=isSweet?theme.kpiSweetBorder:theme.cardBorder;
    ctx.lineWidth=1;ctx.stroke();
    // Signature top accent rule (crimson on #1 champion, emerald on sweet spot, ink/slate on others)
    ctx.fillStyle=isChamp?CINDY_UI_RED:isSweet?theme.sweetText:theme.cardAccent2;
    ctx.fillRect(kx,y,cw,3);

    // Mono index + label
    ctx.textAlign='left';ctx.textBaseline='top';
    ctx.font=monoSpec(700,11);
    ctx.fillStyle=isSweet?theme.sweetText:CINDY_UI_RED;
    ctx.fillText(k.idx||`0${i+1}`,kx+18,y+16);
    ctx.font=fontSpec(650,12);
    ctx.fillStyle=theme.muted;
    ctx.fillText('·  '+k.label,kx+38,y+15);

    // Big tabular metric
    ctx.font=fontSpec(800,31);
    ctx.fillStyle=isChamp?theme.heroScoreAccent:theme.text;
    const valStr=String(k.value);
    ctx.fillText(valStr,kx+18,y+37);
    if(k.unit){
     const vw=ctx.measureText(valStr).width;
     ctx.font=monoSpec(600,13);
     ctx.fillStyle=theme.muted;
     ctx.fillText(' '+k.unit,kx+18+vw+2,y+52);
    }

    // Sub model label
    ctx.font=fontSpec(550,12.5);
    ctx.fillStyle=theme.muted;
    ctx.fillText(fitText(ctx,k.sub,cw-36),kx+18,y+78);
   });
   y+=L.kpiH+L.kpiGap;
  }

  // ==================== 5. SECTION // 01 HORIZONTAL SCORE LEADERBOARD ====================
  const lbX=L.PAD,lbY=y,lbW=L.INNER;
  fillRectCard(ctx,lbX,lbY,lbW,L.lbCardH,theme,theme.cardAccent1);

  // Giant faint outlined ghost numeral "01" in top-right (signature cindy.app motif)
  ctx.save();
  ctx.font=fontSpec(900,88);
  ctx.strokeStyle=theme.ghostNum;
  ctx.lineWidth=1.8;
  ctx.textAlign='right';ctx.textBaseline='top';
  ctx.strokeText('01',lbX+lbW-20,lbY+8);
  ctx.restore();

  // Section kicker: ■ // 01  SCORE LEADERBOARD
  let cy=lbY+22;
  ctx.fillStyle=CINDY_UI_RED;
  ctx.fillRect(lbX+24,cy+2,7,7);
  ctx.font=monoSpec(700,11.5);ctx.fillStyle=CINDY_UI_RED;ctx.textAlign='left';ctx.textBaseline='top';
  ctx.fillText('// 01  SCORE LEADERBOARD',lbX+38,cy);

  ctx.font=fontSpec(800,20);ctx.fillStyle=theme.text;
  ctx.fillText(t('综合成绩排行'),lbX+24,cy+18);
  ctx.font=fontSpec(450,12.5);ctx.fillStyle=theme.muted;
  ctx.fillText(t('百分制总分 · 越高越好 · 右侧同步列出单题费用与耗时'),lbX+24,cy+44);

  if(model.collapseEfforts&&model.hiddenEffortsTotal>0){
   const badgeTxt=t('同模型展示最佳强度 · 覆盖 {count} 组配置',{count:model.totalConfigs});
   ctx.font=monoSpec(600,11);
   const bw=ctx.measureText(badgeTxt).width+20;
   const bx=lbX+lbW-132-bw;
   roundRectPath(ctx,bx,cy+41,bw,22,3);
   ctx.fillStyle=theme.pillBg;ctx.fill();
   ctx.strokeStyle=theme.pillBorder;ctx.lineWidth=1;ctx.stroke();
   ctx.fillStyle=theme.muted;ctx.textBaseline='middle';ctx.textAlign='center';
   ctx.fillText(badgeTxt,bx+bw/2,cy+52.5);
  }

  cy+=74;

  // Column geometry inside leaderboard card (padding 24px -> 952px inner)
  const colRankX=lbX+24,colRankW=30;
  const colLblX=colRankX+colRankW+14,colLblW=272;
  const colTrackX=colLblX+colLblW+16,colTrackW=414;
  const colValR=lbX+lbW-24;

  model.rows.forEach((row,idx)=>{
   const ry=cy+idx*(L.rowH+L.rowGap);
   const e=row.entry;
   if(row.isFirst){
    roundRectPath(ctx,lbX+14,ry,lbW-28,L.rowH,4);
    ctx.fillStyle=theme.rowTopBg;ctx.fill();
    ctx.fillStyle=CINDY_UI_RED;
    ctx.fillRect(lbX+14,ry+8,3,L.rowH-16);
   }else if(idx%2===1){
    roundRectPath(ctx,lbX+14,ry,lbW-28,L.rowH,4);
    ctx.fillStyle=theme.rowAlt;ctx.fill();
   }

   // Chamfered rank badge
   const rankSize=28;
   const rbx=colRankX,rby=ry+(L.rowH-rankSize)/2;
   chamferPath(ctx,rbx,rby,rankSize,rankSize,0,0,7,0);
   ctx.fillStyle=row.isFirst?theme.rank1Bg:e.complete?theme.rankBg:theme.rankPartialBg;
   ctx.fill();
   ctx.font=monoSpec(800,13);
   ctx.fillStyle=row.isFirst?theme.rank1Text:e.complete?theme.rankText:theme.rankPartialText;
   ctx.textAlign='center';ctx.textBaseline='middle';
   ctx.fillText(row.rankLabel,rbx+rankSize/2,ry+L.rowH/2+0.5);

   // Line 1: Model Name + sharp Effort Tag
   const effText=e.variantLabel||'';
   let effW=0;
   if(effText){ctx.font=fontSpec(600,11);effW=ctx.measureText(effText).width+14;}
   const nameMaxW=colLblW-(effW?effW+8:0);
   ctx.font=fontSpec(700,15);
   ctx.fillStyle=theme.text;
   ctx.textAlign='left';ctx.textBaseline='top';
   const fittedName=fitText(ctx,e.name,Math.max(80,nameMaxW));
   ctx.fillText(fittedName,colLblX,ry+11);
   if(effText){
    const nw=ctx.measureText(fittedName).width;
    drawTag(ctx,colLblX+nw+7,ry+9,effText,{bg:theme.pillBg,border:theme.pillBorder,color:theme.pillText,height:20,fontSize:11,weight:600,padX:7,radius:3});
   }

   // Line 2: Vendor color square + name + partial + collapsed + ★ frontier
   let tagX=colLblX;
   const tagY=ry+36;
   const barColor=familyColor(e,theme);
   ctx.fillStyle=barColor;
   ctx.fillRect(tagX,tagY+4,7,7);
   ctx.font=monoSpec(500,11);ctx.fillStyle=theme.muted;
   ctx.textAlign='left';ctx.textBaseline='middle';
   const famLbl=e.family.id==='other'?t('其他'):e.family.label;
   ctx.fillText(famLbl,tagX+12,tagY+8);
   tagX+=12+ctx.measureText(famLbl).width+8;

   if(!e.complete){
    const pw=drawTag(ctx,tagX,tagY-1,`${e.answered}/${e.required}`,{border:theme.pillBorder,dashed:true,color:theme.muted,height:17,fontSize:10.5,weight:600,padX:6,mono:true});
    tagX+=pw+6;
   }
   if(row.siblingCount>0&&tagX<colLblX+colLblW-60){
    const cw=drawTag(ctx,tagX,tagY-1,t('+{count} 档',{count:row.siblingCount}),{bg:theme.card,border:theme.pillBorder,color:theme.muted,height:17,fontSize:10.5,weight:600,padX:6});
    tagX+=cw+6;
   }
   if(row.isFrontier&&tagX<colLblX+colLblW-72){
    const fLbl=row.frontierKind==='cost'?'★ '+t('性价比前沿'):'★ '+t('速度前沿');
    drawTag(ctx,tagX,tagY-1,fLbl,{bg:theme.frontierPillBg,color:theme.frontierPillText,height:17,fontSize:10.5,weight:700,padX:6});
   }

   // Horizontal bar track (sharp 3px corners + crisp vertical gridlines)
   const trackH=22,trackY=ry+(L.rowH-trackH)/2;
   roundRectPath(ctx,colTrackX,trackY,colTrackW,trackH,3);
   ctx.fillStyle=theme.track;ctx.fill();
   ctx.strokeStyle=theme.grid;ctx.lineWidth=1;
   for(const frac of [0.25,0.5,0.75]){
    const gx=Math.round(colTrackX+colTrackW*frac)+0.5;
    ctx.beginPath();ctx.moveTo(gx,trackY);ctx.lineTo(gx,trackY+trackH);ctx.stroke();
   }
   const fillW=Math.max(e.scorePct>0?6:0,Math.min(colTrackW,(e.scorePct/100)*colTrackW));
   if(fillW>0){
    ctx.save();
    roundRectPath(ctx,colTrackX,trackY,fillW,trackH,3);
    ctx.clip();
    ctx.fillStyle=barColor;
    ctx.fillRect(colTrackX,trackY,fillW,trackH);
    if(row.isFirst){
     // Subtle crimson tip notch on #1 champion bar
     ctx.fillStyle=CINDY_UI_RED;
     ctx.fillRect(colTrackX+fillW-5,trackY,5,trackH);
    }
    if(!e.complete){
     ctx.strokeStyle=theme.hatch;ctx.lineWidth=4;
     for(let hx=colTrackX-trackH;hx<colTrackX+fillW+trackH;hx+=11){
      ctx.beginPath();ctx.moveTo(hx,trackY+trackH+2);ctx.lineTo(hx+trackH+4,trackY-2);ctx.stroke();
     }
    }
    ctx.restore();
   }

   // Right metrics: Bold Score + inline Cost & Time
   const pctStr=e.scorePct>=99.95?'100%':e.scorePct.toFixed(1)+'%';
   const rawStr=`${e.total.toFixed(2)}/${e.required}`;
   ctx.textAlign='right';ctx.textBaseline='top';
   ctx.font=monoSpec(500,11.5);ctx.fillStyle=theme.muted;
   const rawW=ctx.measureText(rawStr).width;
   ctx.fillText(rawStr,colValR,ry+16);
   ctx.font=fontSpec(800,18.5);ctx.fillStyle=row.isFirst?theme.heroScoreAccent:theme.text;
   ctx.fillText(pctStr,colValR-rawW-7,ry+11);

   const subMetrics=[];
   if(e.avgCostUSD!=null)subMetrics.push(`${EvalCharts.fmtCostShort(e.avgCostUSD)}/${t('题')}`);
   if(e.avgDurationSeconds!=null)subMetrics.push(`${EvalCharts.fmtDurationShort(e.avgDurationSeconds)}/${t('题')}`);
   if(!subMetrics.length)subMetrics.push(e.complete?t('已测齐'):t('已测 {a}/{r}',{a:e.answered,r:e.required}));
   ctx.font=monoSpec(500,11.5);ctx.fillStyle=theme.muted;
   ctx.fillText(subMetrics.join(' · '),colValR,ry+38);
  });

  // Pixel-exact bottom tick axis
  const axisY=cy+model.rows.length*(L.rowH+L.rowGap)+4;
  ctx.font=monoSpec(500,10.5);ctx.fillStyle=theme.subtle;ctx.textBaseline='top';
  const tickMeta=[
   {txt:'0%',x:colTrackX,align:'left'},
   {txt:'25%',x:colTrackX+colTrackW*0.25,align:'center'},
   {txt:'50%',x:colTrackX+colTrackW*0.5,align:'center'},
   {txt:'75%',x:colTrackX+colTrackW*0.75,align:'center'},
   {txt:'100%',x:colTrackX+colTrackW,align:'right'},
  ];
  for(const tk of tickMeta){ctx.textAlign=tk.align;ctx.fillText(tk.txt,tk.x,axisY);}

  const lbNotes=[];
  if(model.truncatedRows>0)lbNotes.push(t('另有 {count} 组排名靠后配置未展开',{count:model.truncatedRows}));
  if(model.collapseEfforts&&model.hiddenEffortsTotal>0)lbNotes.push(t('其余 {count} 档同模型思考强度已折叠，仅保留最高分档',{count:model.hiddenEffortsTotal}));
  if(model.hasIncomplete)lbNotes.push(t('斜纹柱表示尚未测齐全部题目'));
  if(lbNotes.length){
   ctx.font=fontSpec(450,11.5);ctx.fillStyle=theme.subtle;ctx.textAlign='left';ctx.textBaseline='top';
   ctx.fillText(lbNotes.join(' · '),lbX+24,axisY+22);
  }

  y+=L.lbCardH+L.paretoGap;

  // ==================== 6. SECTION // 02 PARETO FRONTIER CARD ====================
  if(model.pareto&&L.paretoCardH>0){
   const p=model.pareto;
   const px=L.PAD,py=y,pw=L.INNER;
   fillRectCard(ctx,px,py,pw,L.paretoCardH,theme,theme.cardAccent2);

   // Giant ghost outlined numeral "02"
   ctx.save();
   ctx.font=fontSpec(900,88);
   ctx.strokeStyle=theme.ghostNum;
   ctx.lineWidth=1.8;
   ctx.textAlign='right';ctx.textBaseline='top';
   ctx.strokeText('02',px+pw-20,py+8);
   ctx.restore();

   let scy=py+22;
   ctx.fillStyle=CINDY_UI_RED;
   ctx.fillRect(px+24,scy+2,7,7);
   ctx.font=monoSpec(700,11.5);ctx.fillStyle=CINDY_UI_RED;ctx.textAlign='left';ctx.textBaseline='top';
   ctx.fillText(p.axis==='cost'?'// 02  COST-EFFICIENCY PARETO FRONTIER':'// 02  SPEED-EFFICIENCY PARETO FRONTIER',px+38,scy);

   ctx.font=fontSpec(800,20);ctx.fillStyle=theme.text;
   ctx.fillText(p.title,px+24,scy+18);
   ctx.font=fontSpec(450,12.5);ctx.fillStyle=theme.muted;
   ctx.fillText(p.sub,px+24,scy+44);
   scy+=70;

   // Legend row
   let lx=px+24;
   const ly=scy+8;
   roundRectPath(ctx,lx,ly-6,12,12,2);
   ctx.fillStyle=theme.quad;ctx.fill();
   ctx.strokeStyle='rgba(34,197,94,.45)';ctx.lineWidth=1;ctx.stroke();
   ctx.font=fontSpec(500,11.5);ctx.fillStyle=theme.muted;ctx.textBaseline='middle';ctx.textAlign='left';
   const qLbl=t('最具性价比区间');
   ctx.fillText(qLbl,lx+17,ly+0.5);lx+=17+ctx.measureText(qLbl).width+16;

   ctx.save();ctx.strokeStyle=theme.pareto;ctx.lineWidth=2.2;ctx.setLineDash([3,4]);
   ctx.beginPath();ctx.moveTo(lx,ly);ctx.lineTo(lx+18,ly);ctx.stroke();ctx.restore();
   const pLbl=t('帕累托最优线');
   ctx.fillText(pLbl,lx+24,ly+0.5);lx+=24+ctx.measureText(pLbl).width+16;

   if(p.points.some(pt=>!pt.complete)){
    ctx.save();ctx.strokeStyle=theme.muted;ctx.lineWidth=1.8;ctx.setLineDash([2,1.5]);
    ctx.beginPath();ctx.arc(lx+5,ly,4.5,0,Math.PI*2);ctx.stroke();ctx.restore();
    const incLbl=t('空心：未测齐');
    ctx.fillText(incLbl,lx+15,ly+0.5);lx+=15+ctx.measureText(incLbl).width+16;
   }
   const seenFam=new Map();
   for(const pt of p.points)if(!seenFam.has(pt.family.id))seenFam.set(pt.family.id,pt);
   for(const pt of seenFam.values()){
    if(lx>px+pw-90)break;
    ctx.fillStyle=familyColor(pt,theme);
    ctx.fillRect(lx,ly-4,8,8);
    const fl=pt.family.id==='other'?t('其他'):pt.family.label;
    ctx.fillStyle=theme.muted;ctx.fillText(fl,lx+13,ly+0.5);
    lx+=13+ctx.measureText(fl).width+14;
   }

   scy+=26;

   // Plot area geometry
   const plotBoxX=px+24,plotBoxY=scy,plotBoxW=pw-48,plotBoxH=L.paretoPlotH;
   const padL=66,padR=28,padT=24,padB=48;
   const plotX=plotBoxX+padL,plotY=plotBoxY+padT;
   const plotW=plotBoxW-padL-padR,plotH=plotBoxH-padT-padB;

   const xs=p.points.map(pt=>pt.x),ys=p.points.map(pt=>pt.y);
   let minX=Math.min(...xs),maxX=Math.max(...xs);
   if(maxX/minX<1.35){minX*=0.72;maxX*=1.38;}else{minX*=0.82;maxX*=1.28;}
   const logMin=Math.log10(minX),logMax=Math.log10(maxX),logSpan=Math.max(1e-6,logMax-logMin);
   const minYRaw=Math.min(...ys);
   const yMin=minYRaw>=40?Math.max(0,Math.floor((minYRaw-10)/10)*10):0;
   const yMax=100,ySpan=Math.max(10,yMax-yMin);
   const xPx=v=>plotX+((Math.log10(v)-logMin)/logSpan)*plotW;
   const yPx=v=>plotY+((yMax-v)/ySpan)*plotH;

   // Upper-left attractive quadrant
   ctx.fillStyle=theme.quad;
   ctx.fillRect(plotX,plotY,plotW*0.52,plotH*0.5);

   // Horizontal score gridlines
   const yStep=ySpan<=40?10:20;
   const yTicks=[];for(let v=yMin;v<=yMax;v+=yStep)yTicks.push(v);
   if(yTicks[yTicks.length-1]!==yMax)yTicks.push(yMax);
   ctx.font=monoSpec(500,11);
   for(const v of yTicks){
    const gy=Math.round(yPx(v))+0.5;
    ctx.save();ctx.strokeStyle=theme.grid;ctx.lineWidth=1;ctx.setLineDash([2.5,3.5]);
    ctx.beginPath();ctx.moveTo(plotX,gy);ctx.lineTo(plotX+plotW,gy);ctx.stroke();ctx.restore();
    ctx.fillStyle=theme.muted;ctx.textAlign='right';ctx.textBaseline='middle';
    ctx.fillText(`${v}%`,plotX-10,gy);
   }

   // Vertical log ticks
   const xTicks=EvalCharts.logTicks(minX,maxX,p.axis).filter(v=>v>=minX&&v<=maxX);
   const fmtX=p.axis==='cost'?EvalCharts.fmtCostShort:EvalCharts.fmtDurationShort;
   for(const v of xTicks){
    const gx=Math.round(xPx(v))+0.5;
    ctx.strokeStyle=theme.grid;ctx.lineWidth=1;
    ctx.beginPath();ctx.moveTo(gx,plotY);ctx.lineTo(gx,plotY+plotH);ctx.stroke();
    ctx.fillStyle=theme.muted;ctx.textAlign='center';ctx.textBaseline='top';
    ctx.fillText(fmtX(v),gx,plotY+plotH+10);
   }

   // Axes lines
   ctx.strokeStyle=theme.axis;ctx.lineWidth=1.2;
   ctx.beginPath();
   ctx.moveTo(plotX,plotY);ctx.lineTo(plotX,plotY+plotH);ctx.lineTo(plotX+plotW,plotY+plotH);
   ctx.stroke();

   // Axis titles
   ctx.font=fontSpec(550,12);ctx.fillStyle=theme.muted;ctx.textAlign='center';ctx.textBaseline='top';
   ctx.fillText(p.axisLabel,plotX+plotW/2,plotY+plotH+30);
   ctx.save();
   ctx.translate(plotBoxX+12,plotY+plotH/2);
   ctx.rotate(-Math.PI/2);
   ctx.textAlign='center';ctx.textBaseline='middle';
   ctx.fillText(t('综合得分 (%)'),0,0);
   ctx.restore();

   // Electric Crimson dotted Pareto Frontier Line
   if(p.frontier.length>=2){
    ctx.save();
    ctx.strokeStyle=theme.pareto;ctx.lineWidth=2.2;ctx.setLineDash([3.5,5]);ctx.lineCap='round';
    ctx.beginPath();
    p.frontier.forEach((fp,i)=>{
     const fx=xPx(fp.x),fy=yPx(fp.y);
     if(i===0)ctx.moveTo(fx,fy);else ctx.lineTo(fx,fy);
    });
    ctx.stroke();
    ctx.restore();
   }

   const nodes=p.points.map(pt=>{
    const labelName=pt.shortLabel.length>22?pt.shortLabel.slice(0,21)+'…':pt.shortLabel;
    const labelMetric=fmtX(pt.x);
    return {...pt,xPx:xPx(pt.x),yPx:yPx(pt.y),yVal:pt.y,isFrontier:p.frontierKeys.has(pt.key),labelName,labelMetric,scatterLabel:`${labelName} · ${labelMetric}`};
   });
   const segs=[];
   for(let i=0;i<p.frontier.length-1;i++)segs.push({x1:xPx(p.frontier[i].x),y1:yPx(p.frontier[i].y),x2:xPx(p.frontier[i+1].x),y2:yPx(p.frontier[i+1].y)});
   const labels=EvalCharts.placeLabels(nodes,{x1:plotX+4,y1:plotY+4,x2:plotX+plotW-4,y2:plotY+plotH-4},segs);

   for(const n of nodes){
    const lb=labels.get(n.key);
    const col=familyColor(n,theme);
    const r=n.isFrontier?7:5.8;
    if(lb?.leader){
     ctx.strokeStyle=theme.axis;ctx.lineWidth=1;
     ctx.beginPath();ctx.moveTo(n.xPx,n.yPx);ctx.lineTo(lb.leaderX,lb.leaderY);ctx.stroke();
    }
    if(n.isFrontier){
     ctx.save();ctx.globalAlpha=theme.haloAlpha;ctx.fillStyle=CINDY_UI_RED;
     ctx.beginPath();ctx.arc(n.xPx,n.yPx,12,0,Math.PI*2);ctx.fill();
     ctx.restore();
    }
    if(n.complete){
     ctx.beginPath();ctx.arc(n.xPx,n.yPx,r,0,Math.PI*2);
     ctx.fillStyle=col;ctx.fill();
     ctx.strokeStyle=n.isFrontier?CINDY_UI_RED:theme.card;ctx.lineWidth=2;ctx.stroke();
    }else{
     ctx.save();ctx.beginPath();ctx.arc(n.xPx,n.yPx,r,0,Math.PI*2);
     ctx.fillStyle=theme.card;ctx.fill();
     ctx.strokeStyle=col;ctx.lineWidth=2.4;ctx.setLineDash([2.5,2]);ctx.stroke();
     ctx.restore();
    }
    if(lb){
     ctx.font=fontSpec(n.isFrontier?700:500,11.5);
     ctx.textAlign=lb.anchor==='end'?'right':lb.anchor==='middle'?'center':'left';
     ctx.textBaseline='alphabetic';
     ctx.save();
     ctx.strokeStyle=theme.card;ctx.lineWidth=3;ctx.lineJoin='round';
     ctx.strokeText(lb.lbl,lb.tx,lb.ty);
     ctx.restore();
     ctx.fillStyle=theme.text;
     ctx.fillText(lb.lbl,lb.tx,lb.ty);
    }
   }

   // Architectural Frontier Pick Chips
   let chipY=plotBoxY+plotBoxH+4;
   const pickEntries=[];
   const seenPick=new Set();
   const pushPick=(tag,pt,kind)=>{
    if(!pt||seenPick.has(pt.key))return;seenPick.add(pt.key);
    pickEntries.push({tag,pt,kind});
   };
   pushPick(p.axis==='cost'?t('最低价前沿'):t('最快速前沿'),p.picks?.efficient,'fast');
   pushPick(t('均衡性价比推荐'),p.picks?.balanced,'sweet');
   pushPick(t('最高成绩前沿'),p.picks?.top,'top');

   if(pickEntries.length){
    const cGap=12;
    const cw=(pw-48-cGap*(pickEntries.length-1))/pickEntries.length;
    pickEntries.forEach((pk,i)=>{
     const cx=px+24+i*(cw+cGap);
     const isSweet=pk.kind==='sweet',isTop=pk.kind==='top';
     roundRectPath(ctx,cx,chipY,cw,66,3);
     ctx.fillStyle=isSweet?theme.kpiSweetBg:theme.chipBg;ctx.fill();
     ctx.strokeStyle=isSweet?theme.kpiSweetBorder:theme.cardBorder;ctx.lineWidth=1;ctx.stroke();
     ctx.fillStyle=isTop?CINDY_UI_RED:isSweet?theme.sweetText:theme.cardAccent2;
     ctx.fillRect(cx,chipY,cw,2.5);

     ctx.textAlign='left';ctx.textBaseline='top';
     ctx.font=fontSpec(650,11);ctx.fillStyle=isTop?theme.heroScoreAccent:isSweet?theme.sweetText:theme.muted;
     ctx.fillText(pk.tag,cx+14,chipY+11);
     ctx.font=fontSpec(750,13.5);ctx.fillStyle=theme.text;
     ctx.fillText(fitText(ctx,pk.pt.shortLabel,cw-28),cx+14,chipY+27);
     ctx.font=monoSpec(500,11.5);ctx.fillStyle=theme.muted;
     ctx.fillText(`${pk.pt.scorePct.toFixed(1)}% · ${fmtX(pk.pt.x)}`,cx+14,chipY+46);
    });
    chipY+=76;
   }

   const pNotes=[];
   if(model.collapseEfforts&&model.hiddenEffortsTotal>0)pNotes.push(t('已折叠同模型其余 {count} 档思考强度（仅显示每模型最高分强度）',{count:model.hiddenEffortsTotal}));
   if(p.axis==='cost'&&model.hasApproxCost)pNotes.push(t('订阅与插件账号按官方公开 API 牌价折算等价 USD'));
   if(p.missing>0){
    const names=Array.isArray(p.missingLabels)&&p.missingLabels.length?`${p.missingLabels.join(' / ')}${p.missing>p.missingLabels.length?' …':''}`:'';
    pNotes.push(p.axis==='cost'
     ?(names?t('另 {count} 组费用未知（不记零）未入图：{names}',{count:p.missing,names}):t('另 {count} 组费用未知（不记零）未入图',{count:p.missing}))
     :(names?t('另 {count} 组耗时未知未入图：{names}',{count:p.missing,names}):t('另 {count} 组耗时未知未入图',{count:p.missing})));
   }
   if(pNotes.length){
    ctx.font=fontSpec(450,11.5);ctx.fillStyle=theme.subtle;ctx.textAlign='left';ctx.textBaseline='top';
    ctx.fillText(fitText(ctx,pNotes.join(' · '),pw-48),px+24,chipY+2);
   }
  }

  // ==================== 7. FULL-BLEED VOID OBSIDIAN BRAND FOOTER ====================
  const fy=L.H-L.footerH;
  ctx.fillStyle=CINDY_VOID;
  ctx.fillRect(0,fy,L.W,L.footerH);
  // Subtle border + signature crimson left accent rule
  ctx.fillStyle='#2B293A';
  ctx.fillRect(0,fy,L.W,1);
  ctx.fillStyle=CINDY_UI_RED;
  ctx.fillRect(0,fy,180,2.5);

  const fCenter=fy+L.footerH/2;
  const fwmH=19;
  const fwmW=drawCindyWordmark(ctx,L.PAD,fCenter-fwmH/2,fwmH,CINDY_CREAM,{redColor:CINDY_RED});
  ctx.font=monoSpec(700,13);ctx.fillStyle=CINDY_UI_RED;ctx.textAlign='left';ctx.textBaseline='middle';
  ctx.fillText('//',L.PAD+fwmW+14,fCenter+0.5);
  ctx.font=fontSpec(600,13.5);ctx.fillStyle=CINDY_CREAM;
  ctx.fillText(model.brandTagline,L.PAD+fwmW+36,fCenter+0.5);

  // Right methodology & privacy note + trailing red block
  ctx.fillStyle=CINDY_UI_RED;
  ctx.fillRect(L.W-L.PAD-7,fCenter-3.5,7,7);
  ctx.font=fontSpec(450,12);ctx.fillStyle=CINDY_SLATE;ctx.textAlign='right';ctx.textBaseline='middle';
  ctx.fillText(fitText(ctx,model.trustNote,420),L.W-L.PAD-16,fCenter+0.5);

  ctx.restore();
  return {width:L.W,height:L.H,pixelWidth:canvas.width,pixelHeight:canvas.height};
 }

 function pngDataUrlToBase64(dataUrl){
  const s=String(dataUrl||'');
  const idx=s.indexOf('base64,');
  if(!s.startsWith('data:image/png;')||idx<0)throw Error('Invalid PNG data URL');
  return s.slice(idx+7);
 }

 function buildShareFilename(title,theme,ext='png'){
  const slug=String(title||'standings').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/gi,'-').replace(/^-+|-+$/g,'').slice(0,32)||'standings';
  const date=new Date().toISOString().slice(0,10);
  const cleanExt=ext==='svg'?'svg':'png';
  return `cindy-eval-${slug}-${date}${theme==='dark'?'-dark':''}.${cleanExt}`;
 }

 // ---- Self-Contained Vector SVG Poster Renderer (1:1 visual parity with Canvas2D, zero browser needed) ----
 const escXml=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const isWideChar=cp=>(cp>=0x1100&&cp<=0x115f)||(cp>=0x2e80&&cp<=0xa4cf&&cp!==0x303f)||(cp>=0xac00&&cp<=0xd7a3)||(cp>=0xf900&&cp<=0xfaff)||(cp>=0xfe10&&cp<=0xfe19)||(cp>=0xfe30&&cp<=0xfe6f)||(cp>=0xff00&&cp<=0xff60)||(cp>=0xffe0&&cp<=0xffe6);
 function approxTextWidth(str,size,mono=false){
  let w=0;
  for(const ch of String(str??'')){
   const cp=ch.codePointAt(0)||0;
   if(isWideChar(cp))w+=size*(mono?1.04:1.02);
   else if(mono)w+=size*0.62;
   else if(ch===' ')w+=size*0.28;
   else if(/[.,:;!|'`·]/.test(ch))w+=size*0.30;
   else if(/[ilI1]/.test(ch))w+=size*0.38;
   else if(/[mwMW@%]/.test(ch))w+=size*0.82;
   else if(/[A-Z]/.test(ch))w+=size*0.66;
   else w+=size*0.56;
  }
  return w;
 }
 function fitTextSvg(str,maxW,size,mono=false){
  const s=String(str??'');
  if(!s||approxTextWidth(s,size,mono)<=maxW)return s;
  let lo=0,hi=s.length;
  while(lo<hi){
   const mid=(lo+hi+1)>>1;
   if(approxTextWidth(s.slice(0,mid)+'…',size,mono)<=maxW)lo=mid;
   else hi=mid-1;
  }
  return s.slice(0,Math.max(1,lo))+'…';
 }
 function chamferPoints(x,y,w,h,tl,tr,br,bl){
  const pts=[[x+tl,y],[x+w-tr,y]];
  if(tr)pts.push([x+w,y+tr]);
  pts.push([x+w,y+h-br]);
  if(br)pts.push([x+w-br,y+h]);
  pts.push([x+bl,y+h]);
  if(bl)pts.push([x,y+h-bl]);
  pts.push([x,y+tl]);
  return pts.map(([px,py])=>`${Math.round(px*10)/10},${Math.round(py*10)/10}`).join(' ');
 }
 function svgWordmarkGroup(x,y,targetH,letterColor,opts={}){
  const scale=(targetH/WORDMARK_H)*0.1;
  const width=targetH*(WORDMARK_W/WORDMARK_H);
  const xf=`translate(${x.toFixed(1)},${(y+targetH).toFixed(1)}) scale(${scale.toFixed(6)},${(-scale).toFixed(6)})`;
  let body;
  if(opts.strokeOnly){
   const sw=opts.strokeWidth||140;
   body=`<g fill="none" stroke="${escXml(letterColor)}" stroke-width="${sw}">${[...CINDY_LETTER_PATHS,...CINDY_MARK_PATHS].map(d=>`<path d="${d}"/>`).join('')}</g>`;
  }else{
   body=`<g fill="${escXml(letterColor)}">${CINDY_LETTER_PATHS.map(d=>`<path d="${d}"/>`).join('')}</g><g fill="${escXml(opts.redColor||CINDY_RED)}">${CINDY_MARK_PATHS.map(d=>`<path d="${d}"/>`).join('')}</g>`;
  }
  return {svg:`<g transform="${xf}">${body}</g>`,width};
 }
 function svgTag(x,y,text,opts={}){
  const padX=opts.padX??7,h=opts.height??19,fs=opts.fontSize??11,weight=opts.weight??600,rad=opts.radius??3,mono=!!opts.mono;
  const tw=approxTextWidth(text,fs,mono);
  const w=Math.ceil(tw+padX*2);
  const fillAttr=opts.bg?`fill="${escXml(opts.bg)}"`:'fill="none"';
  const strokeAttr=opts.border?` stroke="${escXml(opts.border)}" stroke-width="1"${opts.dashed?' stroke-dasharray="3 2"':''}`:'';
  const fam=mono?MONO_STACK:FONT_STACK;
  const svg=`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w}" height="${h}" rx="${rad}" ${fillAttr}${strokeAttr}/><text x="${(x+padX).toFixed(1)}" y="${(y+h/2+fs*0.36).toFixed(1)}" font-family='${escXml(fam)}' font-size="${fs}" font-weight="${weight}" fill="${escXml(opts.color||'#333')}">${escXml(text)}</text>`;
  return {svg,w};
 }
 function renderShareCardSVG(model,opts={}){
  const t=opts.t||defaultT;
  const theme=THEMES[opts.theme==='dark'?'dark':'light'];
  const L=computePosterLayout(model);
  const charUri=opts.includeCharacter===false?null:(EvalBrandArt?.CINDY_CHARACTER_DATA_URI||null);
  const out=[];
  const fontAttr=(weight,size,mono=false)=>`font-family='${escXml(mono?MONO_STACK:FONT_STACK)}' font-size="${size}" font-weight="${weight}"`;

  // SVG Header & Reusable Defs
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${L.W}" height="${L.H}" viewBox="0 0 ${L.W} ${L.H}" role="img" aria-label="${escXml(model.title)}">`);
  const portSize=234,portX=L.W-L.PAD-portSize-16,portY=32;
  out.push('<defs>');
  out.push(`<pattern id="eval-hero-grid" width="44" height="44" patternUnits="userSpaceOnUse"><path d="M 44 0 L 0 0 0 44" fill="none" stroke="rgba(243,237,226,0.038)" stroke-width="1"/></pattern>`);
  if(theme.id==='light'){
   out.push(`<pattern id="eval-body-tex" width="28" height="28" patternUnits="userSpaceOnUse"><rect x="20" y="18" width="1.6" height="1.6" fill="${escXml(theme.dotColor)}"/></pattern>`);
  }else{
   out.push(`<pattern id="eval-body-tex" width="44" height="44" patternUnits="userSpaceOnUse"><path d="M 44 0 L 0 0 0 44" fill="none" stroke="${escXml(theme.gridColor)}" stroke-width="1"/></pattern>`);
  }
  out.push(`<pattern id="eval-hatch" width="11" height="11" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="11" stroke="${escXml(theme.hatch)}" stroke-width="4"/></pattern>`);
  out.push(`<radialGradient id="eval-hero-glow" cx="845" cy="154" r="360" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="${CINDY_UI_RED}" stop-opacity="0.32"/><stop offset="55%" stop-color="#6F0D13" stop-opacity="0.16"/><stop offset="100%" stop-color="${CINDY_VOID}" stop-opacity="0"/></radialGradient>`);
  if(theme.id==='dark'){
   out.push(`<radialGradient id="eval-body-glow" cx="${(L.W*0.85).toFixed(1)}" cy="${(L.H-L.footerH-120).toFixed(1)}" r="420" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="${CINDY_UI_RED}" stop-opacity="0.09"/><stop offset="100%" stop-color="${CINDY_UI_RED}" stop-opacity="0"/></radialGradient>`);
  }
  out.push(`<linearGradient id="eval-port-vig" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${CINDY_VOID}" stop-opacity="0"/><stop offset="100%" stop-color="${CINDY_VOID}" stop-opacity="0.48"/></linearGradient>`);
  out.push(`<clipPath id="eval-hero-clip"><rect x="0" y="0" width="${L.W}" height="${L.heroH}"/></clipPath>`);
  out.push(`<clipPath id="eval-port-clip"><polygon points="${chamferPoints(portX,portY,portSize,portSize,18,0,18,0)}"/></clipPath>`);
  out.push(`<filter id="eval-card-shadow" x="-3%" y="-3%" width="106%" height="110%"><feDropShadow dx="0" dy="5" stdDeviation="7" flood-color="${theme.id==='dark'?'#000000':'#0F0E15'}" flood-opacity="${theme.id==='dark'?'0.32':'0.06'}"/></filter>`);
  out.push('</defs>');

  // 1. FULL-BLEED BODY BACKGROUND
  const bodyTop=L.heroH+L.tickerH,bodyH=L.H-L.footerH-bodyTop;
  out.push(`<rect x="0" y="0" width="${L.W}" height="${L.H}" fill="${escXml(theme.bg)}"/>`);
  out.push(`<rect x="0" y="${bodyTop}" width="${L.W}" height="${bodyH}" fill="url(#eval-body-tex)"/>`);
  if(theme.id==='dark')out.push(`<rect x="0" y="${bodyTop}" width="${L.W}" height="${bodyH}" fill="url(#eval-body-glow)"/>`);

  // 2. VOID OBSIDIAN HERO BANNER
  out.push(`<g clip-path="url(#eval-hero-clip)">`);
  out.push(`<rect x="0" y="0" width="${L.W}" height="${L.heroH}" fill="${CINDY_VOID}"/>`);
  out.push(`<rect x="0" y="0" width="${L.W}" height="${L.heroH}" fill="url(#eval-hero-grid)"/>`);
  out.push(`<rect x="0" y="0" width="${L.W}" height="${L.heroH}" fill="url(#eval-hero-glow)"/>`);
  out.push(svgWordmarkGroup(140,-18,220,'rgba(244,61,63,0.08)',{strokeOnly:true,strokeWidth:110}).svg);
  out.push(`<rect x="0" y="0" width="${L.W}" height="4" fill="${CINDY_UI_RED}"/>`);
  // Crosshairs
  out.push(`<path d="M656,44 H672 M664,36 V52" stroke="rgba(243,237,226,0.36)" stroke-width="1.2"/>`);
  out.push(`<path d="M678,264 H690 M684,258 V270" stroke="rgba(244,61,63,0.55)" stroke-width="1.2"/>`);
  // Left hero editorial stack
  const hx=L.PAD+4;
  out.push(`<rect x="${hx}" y="36" width="24" height="2" fill="${CINDY_UI_RED}"/>`);
  out.push(`<text x="${hx+34}" y="41" ${fontAttr(700,12,true)} fill="${CINDY_UI_RED}">CINDY // EVAL LAB</text>`);
  out.push(svgWordmarkGroup(hx,58,44,CINDY_CREAM,{redColor:CINDY_RED}).svg);
  const titleMaxW=612;
  const fittedTitle=fitTextSvg(model.title,titleMaxW-18,35,false);
  const titleW=approxTextWidth(fittedTitle,35,false);
  out.push(`<text x="${hx}" y="150" ${fontAttr(800,35)} fill="${CINDY_CREAM}">${escXml(fittedTitle)}</text>`);
  out.push(`<rect x="${Math.min(hx+titleMaxW-10,hx+titleW+8).toFixed(1)}" y="143" width="8" height="8" fill="${CINDY_UI_RED}"/>`);
  out.push(`<text x="${hx}" y="180" ${fontAttr(500,14.5)} fill="${CINDY_SLATE}">${escXml(fitTextSvg(model.subtitle,titleMaxW,14.5))}</text>`);
  // Chamfered meta strip
  const metaParts=[model.dateStr,model.questionCount?t('{count} 道题',{count:model.questionCount}):'',model.modeLabel].filter(Boolean).join('  ·  ');
  const metaW=Math.min(480,Math.ceil(approxTextWidth(metaParts,12.5,true)+36));
  const metaX=hx,metaY=218,metaH=34;
  out.push(`<polygon points="${chamferPoints(metaX,metaY,metaW,metaH,0,0,10,0)}" fill="rgba(243,237,226,0.07)" stroke="rgba(243,237,226,0.16)" stroke-width="1"/>`);
  out.push(`<rect x="${metaX}" y="${metaY}" width="3.5" height="${metaH}" fill="${CINDY_UI_RED}"/>`);
  out.push(`<text x="${metaX+16}" y="${metaY+metaH/2+4.5}" ${fontAttr(600,12.5,true)} fill="${CINDY_CREAM}">${escXml(metaParts)}</text>`);
  const cfgBadge=t('{count} 组实测配置',{count:model.totalConfigs});
  const cfgW=Math.ceil(approxTextWidth(cfgBadge,11.5,true)+24);
  const cfgX=metaX+metaW+12;
  if(cfgX+cfgW<670){
   out.push(`<polygon points="${chamferPoints(cfgX,metaY,cfgW,metaH,0,8,0,0)}" fill="none" stroke="rgba(244,61,63,0.45)" stroke-width="1"/>`);
   out.push(`<text x="${(cfgX+cfgW/2).toFixed(1)}" y="${metaY+metaH/2+4}" text-anchor="middle" ${fontAttr(600,11.5,true)} fill="#FF7A7C">${escXml(cfgBadge)}</text>`);
  }
  // Right character portrait
  out.push(`<polygon points="${chamferPoints(portX+10,portY+10,portSize,portSize,18,0,18,0)}" fill="${CINDY_UI_RED}"/>`);
  out.push(`<g clip-path="url(#eval-port-clip)"><rect x="${portX}" y="${portY}" width="${portSize}" height="${portSize}" fill="${CINDY_DEEP_RED}"/>`);
  if(charUri){
   out.push(`<image href="${charUri}" x="${portX}" y="${portY}" width="${portSize}" height="${portSize}" preserveAspectRatio="xMidYMid slice"/>`);
   out.push(`<rect x="${portX}" y="${(portY+portSize*0.62).toFixed(1)}" width="${portSize}" height="${(portSize*0.38).toFixed(1)}" fill="url(#eval-port-vig)"/>`);
  }else{
   out.push(svgWordmarkGroup(portX+24,portY+86,60,CINDY_CREAM,{redColor:CINDY_VOID}).svg);
  }
  out.push('</g>');
  out.push(`<polygon points="${chamferPoints(portX,portY,portSize,portSize,18,0,18,0)}" fill="none" stroke="rgba(243,237,226,0.34)" stroke-width="1.5"/>`);
  out.push(`<line x1="${portX+portSize-36}" y1="${portY+portSize+18}" x2="${portX+portSize+22}" y2="${portY+portSize-40}" stroke="rgba(244,61,63,0.72)" stroke-width="2.2"/>`);
  // Tactical nameplate
  const plateTxt=`CINDY // ${model.brandModule}`;
  const plateW=Math.ceil(approxTextWidth(plateTxt,11.5,true)+26);
  const plateX=portX-24,plateY=portY+portSize-32,plateH=26;
  out.push(`<rect x="${plateX}" y="${plateY}" width="${plateW}" height="${plateH}" fill="rgba(15,14,21,0.92)" stroke="rgba(243,237,226,0.25)" stroke-width="1"/>`);
  out.push(`<rect x="${plateX}" y="${plateY}" width="3" height="${plateH}" fill="${CINDY_UI_RED}"/>`);
  out.push(`<text x="${plateX+13}" y="${plateY+plateH/2+4}" ${fontAttr(700,11.5,true)} fill="${CINDY_CREAM}">${escXml(plateTxt)}</text>`);
  out.push(`<text x="0" y="0" transform="translate(${L.W-18},${L.heroH/2}) rotate(90)" text-anchor="middle" ${fontAttr(600,9.5,true)} fill="rgba(243,237,226,0.34)">PROJECT CINDY  ·  EVAL_LAB</text>`);
  out.push('</g>');

  // 3. ELECTRIC CRIMSON TICKER RIBBON
  const tickY=L.heroH;
  out.push(`<rect x="0" y="${tickY}" width="${L.W}" height="${L.tickerH}" fill="${CINDY_UI_RED}"/>`);
  out.push(`<rect x="0" y="${tickY}" width="${L.W}" height="1.5" fill="${CINDY_VOID}"/>`);
  out.push(`<rect x="0" y="${tickY+L.tickerH-1.5}" width="${L.W}" height="1.5" fill="${CINDY_VOID}"/>`);
  out.push(`<text x="${L.W/2}" y="${tickY+L.tickerH/2+4.5}" text-anchor="middle" ${fontAttr(700,12,true)} fill="${CINDY_CREAM}">${escXml(fitTextSvg(model.tickerText,L.W-48,12,true))}</text>`);

  let y=L.heroH+L.tickerH+L.topBodyGap;

  // 4. 3 ARCHITECTURAL KPI CARDS
  if(model.kpis.length){
   const gap=16,cols=model.kpis.length,cw=(L.INNER-gap*(cols-1))/cols;
   model.kpis.forEach((k,i)=>{
    const kx=L.PAD+i*(cw+gap),isChamp=k.tone==='champion',isSweet=k.tone==='sweet';
    const accent=isChamp?CINDY_UI_RED:isSweet?theme.sweetText:theme.cardAccent2;
    out.push(`<rect x="${kx.toFixed(1)}" y="${y}" width="${cw.toFixed(1)}" height="${L.kpiH}" rx="4" fill="${escXml(isSweet?theme.kpiSweetBg:theme.card)}" stroke="${escXml(isSweet?theme.kpiSweetBorder:theme.cardBorder)}" stroke-width="1" filter="url(#eval-card-shadow)"/>`);
    out.push(`<rect x="${kx.toFixed(1)}" y="${y}" width="${cw.toFixed(1)}" height="3" fill="${escXml(accent)}"/>`);
    out.push(`<text x="${(kx+18).toFixed(1)}" y="${y+25}" ${fontAttr(700,11,true)} fill="${escXml(isSweet?theme.sweetText:CINDY_UI_RED)}">${escXml(k.idx||`0${i+1}`)}</text>`);
    out.push(`<text x="${(kx+38).toFixed(1)}" y="${y+25}" ${fontAttr(600,12)} fill="${escXml(theme.muted)}">·  ${escXml(k.label)}</text>`);
    const valStr=String(k.value);
    const valFill=isChamp?theme.heroScoreAccent:theme.text;
    out.push(`<text x="${(kx+18).toFixed(1)}" y="${y+64}" ${fontAttr(800,31)} fill="${escXml(valFill)}">${escXml(valStr)}${k.unit?`<tspan dx="6" ${fontAttr(600,13,true)} fill="${escXml(theme.muted)}">${escXml(k.unit)}</tspan>`:''}</text>`);
    out.push(`<text x="${(kx+18).toFixed(1)}" y="${y+90}" ${fontAttr(500,12.5)} fill="${escXml(theme.muted)}">${escXml(fitTextSvg(k.sub,cw-36,12.5))}</text>`);
   });
   y+=L.kpiH+L.kpiGap;
  }

  // 5. SECTION // 01 HORIZONTAL SCORE LEADERBOARD
  const lbX=L.PAD,lbY=y,lbW=L.INNER;
  out.push(`<rect x="${lbX}" y="${lbY}" width="${lbW}" height="${L.lbCardH}" rx="4" fill="${escXml(theme.card)}" stroke="${escXml(theme.cardBorder)}" stroke-width="1" filter="url(#eval-card-shadow)"/>`);
  out.push(`<rect x="${lbX}" y="${lbY}" width="${lbW}" height="3" fill="${escXml(theme.cardAccent1)}"/>`);
  out.push(`<text x="${lbX+lbW-20}" y="${lbY+78}" text-anchor="end" ${fontAttr(900,88)} fill="none" stroke="${escXml(theme.ghostNum)}" stroke-width="1.8">01</text>`);
  let cy=lbY+22;
  out.push(`<rect x="${lbX+24}" y="${cy+2}" width="7" height="7" fill="${CINDY_UI_RED}"/>`);
  out.push(`<text x="${lbX+38}" y="${cy+10}" ${fontAttr(700,11.5,true)} fill="${CINDY_UI_RED}">// 01  SCORE LEADERBOARD</text>`);
  out.push(`<text x="${lbX+24}" y="${cy+36}" ${fontAttr(800,20)} fill="${escXml(theme.text)}">${escXml(t('综合成绩排行'))}</text>`);
  out.push(`<text x="${lbX+24}" y="${cy+56}" ${fontAttr(400,12.5)} fill="${escXml(theme.muted)}">${escXml(t('百分制总分 · 越高越好 · 右侧同步列出单题费用与耗时'))}</text>`);
  if(model.collapseEfforts&&model.hiddenEffortsTotal>0){
   const badgeTxt=t('同模型展示最佳强度 · 覆盖 {count} 组配置',{count:model.totalConfigs});
   const bw=Math.ceil(approxTextWidth(badgeTxt,11,true)+20),bx=lbX+lbW-132-bw;
   out.push(`<rect x="${bx}" y="${cy+41}" width="${bw}" height="22" rx="3" fill="${escXml(theme.pillBg)}" stroke="${escXml(theme.pillBorder)}" stroke-width="1"/>`);
   out.push(`<text x="${(bx+bw/2).toFixed(1)}" y="${cy+56}" text-anchor="middle" ${fontAttr(600,11,true)} fill="${escXml(theme.muted)}">${escXml(badgeTxt)}</text>`);
  }
  cy+=74;
  const colRankX=lbX+24,colRankW=30,colLblX=colRankX+colRankW+14,colLblW=272,colTrackX=colLblX+colLblW+16,colTrackW=414,colValR=lbX+lbW-24;
  model.rows.forEach((row,idx)=>{
   const ry=cy+idx*(L.rowH+L.rowGap),e=row.entry;
   if(row.isFirst){
    out.push(`<rect x="${lbX+14}" y="${ry}" width="${lbW-28}" height="${L.rowH}" rx="4" fill="${escXml(theme.rowTopBg)}"/>`);
    out.push(`<rect x="${lbX+14}" y="${ry+8}" width="3" height="${L.rowH-16}" fill="${CINDY_UI_RED}"/>`);
   }else if(idx%2===1){
    out.push(`<rect x="${lbX+14}" y="${ry}" width="${lbW-28}" height="${L.rowH}" rx="4" fill="${escXml(theme.rowAlt)}"/>`);
   }
   const rankSize=28,rbx=colRankX,rby=ry+(L.rowH-rankSize)/2;
   out.push(`<polygon points="${chamferPoints(rbx,rby,rankSize,rankSize,0,0,7,0)}" fill="${escXml(row.isFirst?theme.rank1Bg:e.complete?theme.rankBg:theme.rankPartialBg)}"/>`);
   out.push(`<text x="${(rbx+rankSize/2).toFixed(1)}" y="${(ry+L.rowH/2+4.5).toFixed(1)}" text-anchor="middle" ${fontAttr(800,13,true)} fill="${escXml(row.isFirst?theme.rank1Text:e.complete?theme.rankText:theme.rankPartialText)}">${escXml(row.rankLabel)}</text>`);
   const effText=e.variantLabel||'';
   const effW=effText?Math.ceil(approxTextWidth(effText,11)+14):0;
   const nameMaxW=colLblW-(effW?effW+8:0);
   const fittedName=fitTextSvg(e.name,Math.max(80,nameMaxW),15);
   out.push(`<text x="${colLblX}" y="${ry+25}" ${fontAttr(700,15)} fill="${escXml(theme.text)}">${escXml(fittedName)}</text>`);
   if(effText){
    const nw=approxTextWidth(fittedName,15);
    out.push(svgTag(Math.min(colLblX+colLblW-effW,colLblX+nw+7),ry+9,effText,{bg:theme.pillBg,border:theme.pillBorder,color:theme.pillText,height:20,fontSize:11,weight:600,padX:7,radius:3}).svg);
   }
   let tagX=colLblX;const tagY=ry+36,barColor=familyColor(e,theme);
   out.push(`<rect x="${tagX}" y="${tagY+4}" width="7" height="7" fill="${escXml(barColor)}"/>`);
   const famLbl=e.family.id==='other'?t('其他'):e.family.label;
   out.push(`<text x="${tagX+12}" y="${tagY+11.5}" ${fontAttr(500,11,true)} fill="${escXml(theme.muted)}">${escXml(famLbl)}</text>`);
   tagX+=12+approxTextWidth(famLbl,11,true)+8;
   if(!e.complete){
    const tg=svgTag(tagX,tagY-1,`${e.answered}/${e.required}`,{border:theme.pillBorder,dashed:true,color:theme.muted,height:17,fontSize:10.5,weight:600,padX:6,mono:true});
    out.push(tg.svg);tagX+=tg.w+6;
   }
   if(row.siblingCount>0&&tagX<colLblX+colLblW-60){
    const tg=svgTag(tagX,tagY-1,t('+{count} 档',{count:row.siblingCount}),{bg:theme.card,border:theme.pillBorder,color:theme.muted,height:17,fontSize:10.5,weight:600,padX:6});
    out.push(tg.svg);tagX+=tg.w+6;
   }
   if(row.isFrontier&&tagX<colLblX+colLblW-72){
    const fLbl=row.frontierKind==='cost'?'★ '+t('性价比前沿'):'★ '+t('速度前沿');
    out.push(svgTag(tagX,tagY-1,fLbl,{bg:theme.frontierPillBg,color:theme.frontierPillText,height:17,fontSize:10.5,weight:700,padX:6}).svg);
   }
   const trackH=22,trackY=ry+(L.rowH-trackH)/2;
   out.push(`<rect x="${colTrackX}" y="${trackY}" width="${colTrackW}" height="${trackH}" rx="3" fill="${escXml(theme.track)}"/>`);
   for(const frac of [0.25,0.5,0.75]){
    const gx=(colTrackX+colTrackW*frac).toFixed(1);
    out.push(`<line x1="${gx}" y1="${trackY}" x2="${gx}" y2="${trackY+trackH}" stroke="${escXml(theme.grid)}" stroke-width="1"/>`);
   }
   const fillW=Math.max(e.scorePct>0?6:0,Math.min(colTrackW,(e.scorePct/100)*colTrackW));
   if(fillW>0){
    out.push(`<rect x="${colTrackX}" y="${trackY}" width="${fillW.toFixed(1)}" height="${trackH}" rx="3" fill="${escXml(barColor)}"/>`);
    if(row.isFirst)out.push(`<rect x="${(colTrackX+Math.max(0,fillW-5)).toFixed(1)}" y="${trackY}" width="${Math.min(5,fillW).toFixed(1)}" height="${trackH}" fill="${CINDY_UI_RED}"/>`);
    if(!e.complete)out.push(`<rect x="${colTrackX}" y="${trackY}" width="${fillW.toFixed(1)}" height="${trackH}" rx="3" fill="url(#eval-hatch)"/>`);
   }
   const pctStr=e.scorePct>=99.95?'100%':e.scorePct.toFixed(1)+'%',rawStr=`${e.total.toFixed(2)}/${e.required}`;
   out.push(`<text x="${colValR}" y="${ry+27}" text-anchor="end" ${fontAttr(800,18.5)} fill="${escXml(row.isFirst?theme.heroScoreAccent:theme.text)}">${escXml(pctStr)}<tspan dx="6" ${fontAttr(500,11.5,true)} fill="${escXml(theme.muted)}">${escXml(rawStr)}</tspan></text>`);
   const subMetrics=[];
   if(e.avgCostUSD!=null)subMetrics.push(`${EvalCharts.fmtCostShort(e.avgCostUSD)}/${t('题')}`);
   if(e.avgDurationSeconds!=null)subMetrics.push(`${EvalCharts.fmtDurationShort(e.avgDurationSeconds)}/${t('题')}`);
   if(!subMetrics.length)subMetrics.push(e.complete?t('已测齐'):t('已测 {a}/{r}',{a:e.answered,r:e.required}));
   out.push(`<text x="${colValR}" y="${ry+49}" text-anchor="end" ${fontAttr(500,11.5,true)} fill="${escXml(theme.muted)}">${escXml(subMetrics.join(' · '))}</text>`);
  });
  const axisY=cy+model.rows.length*(L.rowH+L.rowGap)+14;
  for(const tk of [{txt:'0%',x:colTrackX,a:'start'},{txt:'25%',x:colTrackX+colTrackW*0.25,a:'middle'},{txt:'50%',x:colTrackX+colTrackW*0.5,a:'middle'},{txt:'75%',x:colTrackX+colTrackW*0.75,a:'middle'},{txt:'100%',x:colTrackX+colTrackW,a:'end'}]){
   out.push(`<text x="${tk.x.toFixed(1)}" y="${axisY}" text-anchor="${tk.a}" ${fontAttr(500,10.5,true)} fill="${escXml(theme.subtle)}">${tk.txt}</text>`);
  }
  const lbNotes=[];
  if(model.truncatedRows>0)lbNotes.push(t('另有 {count} 组排名靠后配置未展开',{count:model.truncatedRows}));
  if(model.collapseEfforts&&model.hiddenEffortsTotal>0)lbNotes.push(t('其余 {count} 档同模型思考强度已折叠，仅保留最高分档',{count:model.hiddenEffortsTotal}));
  if(model.hasIncomplete)lbNotes.push(t('斜纹柱表示尚未测齐全部题目'));
  if(lbNotes.length)out.push(`<text x="${lbX+24}" y="${axisY+22}" ${fontAttr(400,11.5)} fill="${escXml(theme.subtle)}">${escXml(lbNotes.join(' · '))}</text>`);
  y+=L.lbCardH+L.paretoGap;

  // 6. SECTION // 02 PARETO FRONTIER CARD
  if(model.pareto&&L.paretoCardH>0){
   const p=model.pareto,px=L.PAD,py=y,pw=L.INNER;
   out.push(`<rect x="${px}" y="${py}" width="${pw}" height="${L.paretoCardH}" rx="4" fill="${escXml(theme.card)}" stroke="${escXml(theme.cardBorder)}" stroke-width="1" filter="url(#eval-card-shadow)"/>`);
   out.push(`<rect x="${px}" y="${py}" width="${pw}" height="3" fill="${escXml(theme.cardAccent2)}"/>`);
   out.push(`<text x="${px+pw-20}" y="${py+78}" text-anchor="end" ${fontAttr(900,88)} fill="none" stroke="${escXml(theme.ghostNum)}" stroke-width="1.8">02</text>`);
   let scy=py+22;
   out.push(`<rect x="${px+24}" y="${scy+2}" width="7" height="7" fill="${CINDY_UI_RED}"/>`);
   out.push(`<text x="${px+38}" y="${scy+10}" ${fontAttr(700,11.5,true)} fill="${CINDY_UI_RED}">${p.axis==='cost'?'// 02  COST-EFFICIENCY PARETO FRONTIER':'// 02  SPEED-EFFICIENCY PARETO FRONTIER'}</text>`);
   out.push(`<text x="${px+24}" y="${scy+36}" ${fontAttr(800,20)} fill="${escXml(theme.text)}">${escXml(p.title)}</text>`);
   out.push(`<text x="${px+24}" y="${scy+56}" ${fontAttr(400,12.5)} fill="${escXml(theme.muted)}">${escXml(p.sub)}</text>`);
   scy+=70;
   // Legend row
   let lx=px+24;const ly=scy+8;
   out.push(`<rect x="${lx}" y="${ly-6}" width="12" height="12" rx="2" fill="${escXml(theme.quad)}" stroke="rgba(34,197,94,0.45)" stroke-width="1"/>`);
   const qLbl=t('最具性价比区间');
   out.push(`<text x="${lx+17}" y="${ly+4}" ${fontAttr(500,11.5)} fill="${escXml(theme.muted)}">${escXml(qLbl)}</text>`);
   lx+=17+approxTextWidth(qLbl,11.5)+16;
   out.push(`<line x1="${lx.toFixed(1)}" y1="${ly}" x2="${(lx+18).toFixed(1)}" y2="${ly}" stroke="${escXml(theme.pareto)}" stroke-width="2.2" stroke-dasharray="3 4"/>`);
   const pLbl=t('帕累托最优线');
   out.push(`<text x="${(lx+24).toFixed(1)}" y="${ly+4}" ${fontAttr(500,11.5)} fill="${escXml(theme.muted)}">${escXml(pLbl)}</text>`);
   lx+=24+approxTextWidth(pLbl,11.5)+16;
   if(p.points.some(pt=>!pt.complete)){
    out.push(`<circle cx="${(lx+5).toFixed(1)}" cy="${ly}" r="4.5" fill="none" stroke="${escXml(theme.muted)}" stroke-width="1.8" stroke-dasharray="2 1.5"/>`);
    const incLbl=t('空心：未测齐');
    out.push(`<text x="${(lx+15).toFixed(1)}" y="${ly+4}" ${fontAttr(500,11.5)} fill="${escXml(theme.muted)}">${escXml(incLbl)}</text>`);
    lx+=15+approxTextWidth(incLbl,11.5)+16;
   }
   const seenFam=new Map();
   for(const pt of p.points)if(!seenFam.has(pt.family.id))seenFam.set(pt.family.id,pt);
   for(const pt of seenFam.values()){
    if(lx>px+pw-90)break;
    out.push(`<rect x="${lx.toFixed(1)}" y="${ly-4}" width="8" height="8" fill="${escXml(familyColor(pt,theme))}"/>`);
    const fl=pt.family.id==='other'?t('其他'):pt.family.label;
    out.push(`<text x="${(lx+13).toFixed(1)}" y="${ly+4}" ${fontAttr(500,11.5)} fill="${escXml(theme.muted)}">${escXml(fl)}</text>`);
    lx+=13+approxTextWidth(fl,11.5)+14;
   }
   scy+=26;
   const plotBoxX=px+24,plotBoxY=scy,plotBoxW=pw-48,plotBoxH=L.paretoPlotH;
   const padL=66,padR=28,padT=24,padB=48,plotX=plotBoxX+padL,plotY=plotBoxY+padT,plotW=plotBoxW-padL-padR,plotH=plotBoxH-padT-padB;
   const xs=p.points.map(pt=>pt.x),ys=p.points.map(pt=>pt.y);
   let minX=Math.min(...xs),maxX=Math.max(...xs);
   if(maxX/minX<1.35){minX*=0.72;maxX*=1.38;}else{minX*=0.82;maxX*=1.28;}
   const logMin=Math.log10(minX),logMax=Math.log10(maxX),logSpan=Math.max(1e-6,logMax-logMin);
   const minYRaw=Math.min(...ys),yMin=minYRaw>=40?Math.max(0,Math.floor((minYRaw-10)/10)*10):0,yMax=100,ySpan=Math.max(10,yMax-yMin);
   const xPx=v=>plotX+((Math.log10(v)-logMin)/logSpan)*plotW,yPx=v=>plotY+((yMax-v)/ySpan)*plotH;
   out.push(`<rect x="${plotX}" y="${plotY}" width="${(plotW*0.52).toFixed(1)}" height="${(plotH*0.5).toFixed(1)}" fill="${escXml(theme.quad)}"/>`);
   const yStep=ySpan<=40?10:20,yTicks=[];for(let v=yMin;v<=yMax;v+=yStep)yTicks.push(v);if(yTicks[yTicks.length-1]!==yMax)yTicks.push(yMax);
   for(const v of yTicks){
    const gy=yPx(v).toFixed(1);
    out.push(`<line x1="${plotX}" y1="${gy}" x2="${plotX+plotW}" y2="${gy}" stroke="${escXml(theme.grid)}" stroke-width="1" stroke-dasharray="2.5 3.5"/>`);
    out.push(`<text x="${plotX-10}" y="${(Number(gy)+3.5).toFixed(1)}" text-anchor="end" ${fontAttr(500,11,true)} fill="${escXml(theme.muted)}">${v}%</text>`);
   }
   const xTicks=EvalCharts.logTicks(minX,maxX,p.axis).filter(v=>v>=minX&&v<=maxX),fmtX=p.axis==='cost'?EvalCharts.fmtCostShort:EvalCharts.fmtDurationShort;
   for(const v of xTicks){
    const gx=xPx(v).toFixed(1);
    out.push(`<line x1="${gx}" y1="${plotY}" x2="${gx}" y2="${plotY+plotH}" stroke="${escXml(theme.grid)}" stroke-width="1"/>`);
    out.push(`<text x="${gx}" y="${plotY+plotH+19}" text-anchor="middle" ${fontAttr(500,11,true)} fill="${escXml(theme.muted)}">${escXml(fmtX(v))}</text>`);
   }
   out.push(`<path d="M${plotX},${plotY} V${plotY+plotH} H${plotX+plotW}" fill="none" stroke="${escXml(theme.axis)}" stroke-width="1.2"/>`);
   out.push(`<text x="${(plotX+plotW/2).toFixed(1)}" y="${plotY+plotH+40}" text-anchor="middle" ${fontAttr(500,12)} fill="${escXml(theme.muted)}">${escXml(p.axisLabel)}</text>`);
   out.push(`<text x="0" y="0" transform="translate(${plotBoxX+14},${(plotY+plotH/2).toFixed(1)}) rotate(-90)" text-anchor="middle" ${fontAttr(500,12)} fill="${escXml(theme.muted)}">${escXml(t('综合得分 (%)'))}</text>`);
   if(p.frontier.length>=2){
    const pts=p.frontier.map(fp=>`${xPx(fp.x).toFixed(1)},${yPx(fp.y).toFixed(1)}`).join(' ');
    out.push(`<polyline points="${pts}" fill="none" stroke="${escXml(theme.pareto)}" stroke-width="2.2" stroke-dasharray="3.5 5" stroke-linecap="round"/>`);
   }
   const nodes=p.points.map(pt=>{
    const labelName=pt.shortLabel.length>22?pt.shortLabel.slice(0,21)+'…':pt.shortLabel;
    const labelMetric=fmtX(pt.x);
    return {...pt,xPx:xPx(pt.x),yPx:yPx(pt.y),yVal:pt.y,isFrontier:p.frontierKeys.has(pt.key),labelName,labelMetric,scatterLabel:`${labelName} · ${labelMetric}`};
   });
   const segs=[];for(let i=0;i<p.frontier.length-1;i++)segs.push({x1:xPx(p.frontier[i].x),y1:yPx(p.frontier[i].y),x2:xPx(p.frontier[i+1].x),y2:yPx(p.frontier[i+1].y)});
   const labels=EvalCharts.placeLabels(nodes,{x1:plotX+4,y1:plotY+4,x2:plotX+plotW-4,y2:plotY+plotH-4},segs);
   for(const n of nodes){
    const lb=labels.get(n.key),col=familyColor(n,theme),r=n.isFrontier?7:5.8;
    if(lb?.leader)out.push(`<line x1="${n.xPx.toFixed(1)}" y1="${n.yPx.toFixed(1)}" x2="${lb.leaderX.toFixed(1)}" y2="${lb.leaderY.toFixed(1)}" stroke="${escXml(theme.axis)}" stroke-width="1"/>`);
    if(n.isFrontier)out.push(`<circle cx="${n.xPx.toFixed(1)}" cy="${n.yPx.toFixed(1)}" r="12" fill="${CINDY_UI_RED}" fill-opacity="${theme.haloAlpha}"/>`);
    if(n.complete){
     out.push(`<circle cx="${n.xPx.toFixed(1)}" cy="${n.yPx.toFixed(1)}" r="${r}" fill="${escXml(col)}" stroke="${escXml(n.isFrontier?CINDY_UI_RED:theme.card)}" stroke-width="2"/>`);
    }else{
     out.push(`<circle cx="${n.xPx.toFixed(1)}" cy="${n.yPx.toFixed(1)}" r="${r}" fill="${escXml(theme.card)}" stroke="${escXml(col)}" stroke-width="2.4" stroke-dasharray="2.5 2"/>`);
    }
    if(lb){
     const anc=lb.anchor==='end'?'end':lb.anchor==='middle'?'middle':'start';
     const textInner=lb.metricPart?`${escXml(lb.namePart)}<tspan fill="${escXml(theme.muted)}" font-weight="500"> · ${escXml(lb.metricPart)}</tspan>`:escXml(lb.lbl);
     out.push(`<text x="${lb.tx.toFixed(1)}" y="${lb.ty.toFixed(1)}" text-anchor="${anc}" ${fontAttr(n.isFrontier?700:500,11.5)} fill="${escXml(theme.text)}" paint-order="stroke" stroke="${escXml(theme.card)}" stroke-width="3" stroke-linejoin="round">${textInner}</text>`);
    }
   }
   let chipY=plotBoxY+plotBoxH+4;
   const pickEntries=[],seenPick=new Set();
   const pushPick=(tag,pt,kind)=>{if(!pt||seenPick.has(pt.key))return;seenPick.add(pt.key);pickEntries.push({tag,pt,kind});};
   pushPick(p.axis==='cost'?t('最低价前沿'):t('最快速前沿'),p.picks?.efficient,'fast');
   pushPick(t('均衡性价比推荐'),p.picks?.balanced,'sweet');
   pushPick(t('最高成绩前沿'),p.picks?.top,'top');
   if(pickEntries.length){
    const cGap=12,cw=(pw-48-cGap*(pickEntries.length-1))/pickEntries.length;
    pickEntries.forEach((pk,i)=>{
     const cx=px+24+i*(cw+cGap),isSweet=pk.kind==='sweet',isTop=pk.kind==='top';
     out.push(`<rect x="${cx.toFixed(1)}" y="${chipY}" width="${cw.toFixed(1)}" height="66" rx="3" fill="${escXml(isSweet?theme.kpiSweetBg:theme.chipBg)}" stroke="${escXml(isSweet?theme.kpiSweetBorder:theme.cardBorder)}" stroke-width="1"/>`);
     out.push(`<rect x="${cx.toFixed(1)}" y="${chipY}" width="${cw.toFixed(1)}" height="2.5" fill="${escXml(isTop?CINDY_UI_RED:isSweet?theme.sweetText:theme.cardAccent2)}"/>`);
     out.push(`<text x="${(cx+14).toFixed(1)}" y="${chipY+20}" ${fontAttr(600,11)} fill="${escXml(isTop?theme.heroScoreAccent:isSweet?theme.sweetText:theme.muted)}">${escXml(pk.tag)}</text>`);
     out.push(`<text x="${(cx+14).toFixed(1)}" y="${chipY+39}" ${fontAttr(700,13.5)} fill="${escXml(theme.text)}">${escXml(fitTextSvg(pk.pt.shortLabel,cw-28,13.5))}</text>`);
     out.push(`<text x="${(cx+14).toFixed(1)}" y="${chipY+57}" ${fontAttr(500,11.5,true)} fill="${escXml(theme.muted)}">${escXml(`${pk.pt.scorePct.toFixed(1)}% · ${fmtX(pk.pt.x)}`)}</text>`);
    });
    chipY+=76;
   }
   const pNotes=[];
   if(model.collapseEfforts&&model.hiddenEffortsTotal>0)pNotes.push(t('已折叠同模型其余 {count} 档思考强度（仅显示每模型最高分强度）',{count:model.hiddenEffortsTotal}));
   if(p.axis==='cost'&&model.hasApproxCost)pNotes.push(t('订阅与插件账号按官方公开 API 牌价折算等价 USD'));
   if(p.missing>0){
    const names=Array.isArray(p.missingLabels)&&p.missingLabels.length?`${p.missingLabels.join(' / ')}${p.missing>p.missingLabels.length?' …':''}`:'';
    pNotes.push(p.axis==='cost'
     ?(names?t('另 {count} 组费用未知（不记零）未入图：{names}',{count:p.missing,names}):t('另 {count} 组费用未知（不记零）未入图',{count:p.missing}))
     :(names?t('另 {count} 组耗时未知未入图：{names}',{count:p.missing,names}):t('另 {count} 组耗时未知未入图',{count:p.missing})));
   }
   if(pNotes.length)out.push(`<text x="${px+24}" y="${chipY+13}" ${fontAttr(400,11.5)} fill="${escXml(theme.subtle)}">${escXml(fitTextSvg(pNotes.join(' · '),pw-48,11.5))}</text>`);
  }

  // 7. VOID OBSIDIAN BRAND FOOTER
  const fy=L.H-L.footerH,fCenter=fy+L.footerH/2,fwmH=19;
  out.push(`<rect x="0" y="${fy}" width="${L.W}" height="${L.footerH}" fill="${CINDY_VOID}"/>`);
  out.push(`<rect x="0" y="${fy}" width="${L.W}" height="1" fill="#2B293A"/>`);
  out.push(`<rect x="0" y="${fy}" width="180" height="2.5" fill="${CINDY_UI_RED}"/>`);
  const fwm=svgWordmarkGroup(L.PAD,fCenter-fwmH/2,fwmH,CINDY_CREAM,{redColor:CINDY_RED});
  out.push(fwm.svg);
  out.push(`<text x="${(L.PAD+fwm.width+14).toFixed(1)}" y="${(fCenter+4.5).toFixed(1)}" ${fontAttr(700,13,true)} fill="${CINDY_UI_RED}">//</text>`);
  out.push(`<text x="${(L.PAD+fwm.width+36).toFixed(1)}" y="${(fCenter+4.5).toFixed(1)}" ${fontAttr(600,13.5)} fill="${CINDY_CREAM}">${escXml(model.brandTagline)}</text>`);
  out.push(`<rect x="${L.W-L.PAD-7}" y="${(fCenter-3.5).toFixed(1)}" width="7" height="7" fill="${CINDY_UI_RED}"/>`);
  out.push(`<text x="${L.W-L.PAD-16}" y="${(fCenter+4.5).toFixed(1)}" text-anchor="end" ${fontAttr(400,12)} fill="${CINDY_SLATE}">${escXml(fitTextSvg(model.trustNote,420,12))}</text>`);
  out.push('</svg>');

  return {svg:out.join('\n'),width:L.W,height:L.H};
 }

 return {
  WORDMARK_W,WORDMARK_H,CINDY_RED,CINDY_UI_RED,CINDY_VOID,CINDY_CREAM,CINDY_LETTER_PATHS,CINDY_MARK_PATHS,THEMES,
  renderCindyWordmarkSVG,loadBrandCharacter,buildShareCardModel,computePosterLayout,renderShareCardToCanvas,renderShareCardSVG,
  pngDataUrlToBase64,buildShareFilename,
 };
});
