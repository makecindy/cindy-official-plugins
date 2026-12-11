/* Social-ready benchmark share poster renderer (2x Retina Canvas2D + official Cindy vector wordmark). Zero external dependencies, works offline in browser WebViews and unit-tested in Node.js. */
(function(root,factory){
 const charts=typeof module==='object'&&module.exports?require('./charts.js'):root.EvalCharts;
 const api=factory(charts);
 if(typeof module==='object'&&module.exports)module.exports=api;
 else root.EvalShareCard=api;
})(globalThis,(EvalCharts)=>{
 const defaultT=(s,p)=>p?String(s).replace(/\{(\w+)\}/g,(_,k)=>p[k]??''):String(s);

 // Official Cindy wordmark vector paths (viewBox 0 0 6828 2332, inner group translate(0,2332) scale(0.1,-0.1)).
 const WORDMARK_W=6828,WORDMARK_H=2332;
 const CINDY_RED='#F70121';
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

 const THEMES={
  light:{
   id:'light',
   bg:'#f5f5f2',
   card:'#ffffff',
   cardBorder:'#e2e2dd',
   kpiBg:'#ffffff',
   kpiSweetBg:'#eefaf2',
   kpiSweetBorder:'rgba(22,163,74,.38)',
   text:'#181816',
   muted:'#6c6c66',
   subtle:'#8d8d86',
   divider:'#e7e7e2',
   pillBg:'#f0f0ec',
   pillText:'#2b2b28',
   pillBorder:'#deded8',
   rank1Bg:'#181816',
   rank1Text:'#f8f8f6',
   rankBg:'#eeeeea',
   rankText:'#6c6c66',
   track:'#efefe9',
   grid:'rgba(24,24,22,.08)',
   axis:'rgba(24,24,22,.22)',
   quad:'rgba(34,197,94,.085)',
   pareto:'#52524c',
   frontierPillBg:'rgba(21,128,61,.11)',
   frontierPillText:'#15803d',
   openai:'#262624',
   wordmark:'#040303',
   hatch:'rgba(255,255,255,.32)',
   haloAlpha:0.17,
   chipBg:'#f7f7f4',
   shadow:'rgba(0,0,0,.04)',
  },
  dark:{
   id:'dark',
   bg:'#141413',
   card:'#1f1f1d',
   cardBorder:'#343430',
   kpiBg:'#1f1f1d',
   kpiSweetBg:'rgba(34,197,94,.11)',
   kpiSweetBorder:'rgba(74,222,128,.35)',
   text:'#f2f2ef',
   muted:'#a1a19a',
   subtle:'#7e7e78',
   divider:'#2f2f2b',
   pillBg:'#2c2c29',
   pillText:'#e7e7e3',
   pillBorder:'#3d3d38',
   rank1Bg:'#f2f2ef',
   rank1Text:'#141413',
   rankBg:'#2d2d29',
   rankText:'#a1a19a',
   track:'#2b2b28',
   grid:'rgba(255,255,255,.10)',
   axis:'rgba(255,255,255,.26)',
   quad:'rgba(74,222,128,.105)',
   pareto:'#b0b0a8',
   frontierPillBg:'rgba(74,222,128,.16)',
   frontierPillText:'#4ade80',
   openai:'#8c8e99',
   wordmark:'#ffffff',
   hatch:'rgba(255,255,255,.24)',
   haloAlpha:0.22,
   chipBg:'#262623',
   shadow:'rgba(0,0,0,.28)',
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

  // Pareto frontier on the visible poster pool (fall back to all entries if collapsed pool has < 2 priced/timed points).
  const hasCostPool=entries.filter(e=>e.avgCostUSD!=null&&e.avgCostUSD>0).length>=2;
  const hasTimePool=entries.filter(e=>e.avgDurationSeconds!=null&&e.avgDurationSeconds>0).length>=2;
  const paretoAxis=opts.includePareto===false?null:(hasCostPool?'cost':hasTimePool?'time':null);
  let pareto=null;
  let frontierKeys=new Set();
  if(paretoAxis){
   const xOf=paretoAxis==='cost'?(e=>e.avgCostUSD):(e=>e.avgDurationSeconds);
   const visValid=displayEntries.filter(e=>Number.isFinite(xOf(e))&&xOf(e)>0);
   const pool=visValid.length>=2?visValid:entries.filter(e=>Number.isFinite(xOf(e))&&xOf(e)>0);
   if(pool.length>=2){
    const pts=pool.map(e=>({...e,x:xOf(e),y:e.scorePct}));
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
     missing:Math.max(0,(visValid.length>=2?displayEntries.length:entries.length)-pool.length),
    };
   }
  }

  // KPI highlight cards computed from displayEntries (respects collapse so low-scoring fast attempts don't hijack the headline).
  const kpis=[];
  const top=displayEntries[0]||null;
  const completePool=displayEntries.filter(e=>e.complete);
  const kpiPool=completePool.length?completePool:displayEntries;
  if(top){
   kpis.push({
    label:t('综合最高分'),
    value:top.scorePct>=99.95?'100%':top.scorePct.toFixed(1)+'%',
    unit:`${top.total.toFixed(2)} / ${top.required}`,
    sub:[top.name,top.variantLabel].filter(Boolean).join(' · '),
    tone:'default',
   });
  }
  const costPool=kpiPool.filter(e=>e.avgCostUSD!=null&&e.avgCostUSD>0).sort((a,b)=>a.avgCostUSD-b.avgCostUSD);
  const speedPool=kpiPool.filter(e=>e.avgDurationSeconds!=null&&e.avgDurationSeconds>0).sort((a,b)=>a.avgDurationSeconds-b.avgDurationSeconds);
  const sweet=pareto?.axis==='cost'&&pareto.picks?.balanced?pareto.picks.balanced:null;
  if(sweet){
   kpis.push({
    label:t('均衡性价比推荐'),
    value:EvalCharts.fmtCostShort(sweet.avgCostUSD),
    unit:'/ '+t('题'),
    sub:`${sweet.name}${sweet.variantLabel?' · '+sweet.variantLabel:''} · ${sweet.scorePct.toFixed(1)}%`,
    tone:'sweet',
   });
  }else if(costPool[0]){
   const c=costPool[0];
   kpis.push({
    label:t('最低单题费用'),
    value:EvalCharts.fmtCostShort(c.avgCostUSD),
    unit:'/ '+t('题'),
    sub:`${c.name}${c.variantLabel?' · '+c.variantLabel:''} · ${c.scorePct.toFixed(1)}%`,
    tone:'default',
   });
  }else{
   const cc=entries.filter(e=>e.complete).length;
   kpis.push({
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
    label:t('最快单题耗时'),
    value:EvalCharts.fmtDurationShort(sp.avgDurationSeconds),
    unit:'/ '+t('题'),
    sub:`${sp.name}${sp.variantLabel?' · '+sp.variantLabel:''} · ${sp.scorePct.toFixed(1)}%`,
    tone:'default',
   });
  }else{
   const cc=entries.filter(e=>e.complete).length;
   kpis.push({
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
   trustNote:hasApproxCost
    ?t('按公开 API 牌价折算等价 USD · 不含源码与账号')
    :t('客观自动化验收 · 不含源码与账号'),
  };
 }

 // ---- Canvas2D Drawing Helpers ----
 const FONT_STACK='Inter, -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Segoe UI", system-ui, sans-serif';
 function fontSpec(weight,size){return `${weight} ${size}px ${FONT_STACK}`;}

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

 function fillRoundRect(ctx,x,y,w,h,r,fill,stroke,lineWidth=1){
  roundRectPath(ctx,x,y,w,h,r);
  if(fill){ctx.fillStyle=fill;ctx.fill();}
  if(stroke){ctx.strokeStyle=stroke;ctx.lineWidth=lineWidth;ctx.stroke();}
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

 function drawPill(ctx,x,y,text,opts={}){
  const padX=opts.padX??8,h=opts.height??20,fs=opts.fontSize??11.5,weight=opts.weight??600;
  ctx.font=fontSpec(weight,fs);
  const tw=ctx.measureText(text).width;
  const w=tw+padX*2;
  roundRectPath(ctx,x,y,w,h,h/2);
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

 function drawCindyWordmark(ctx,x,y,targetH,letterColor){
  const scale=(targetH/WORDMARK_H)*0.1;
  const width=targetH*(WORDMARK_W/WORDMARK_H);
  ctx.save();
  ctx.translate(x,y+targetH);
  ctx.scale(scale,-scale);
  if(typeof Path2D==='function'){
   ctx.fillStyle=letterColor;
   for(const d of CINDY_LETTER_PATHS)ctx.fill(new Path2D(d));
   ctx.fillStyle=CINDY_RED;
   for(const d of CINDY_MARK_PATHS)ctx.fill(new Path2D(d));
  }else{
   ctx.restore();
   ctx.save();
   ctx.font=fontSpec(800,targetH);
   ctx.fillStyle=letterColor;
   ctx.textBaseline='top';
   ctx.textAlign='left';
   ctx.fillText('CiNDY_',x,y);
  }
  ctx.restore();
  return width;
 }

 function computePosterLayout(model){
  const W=1080,PAD=42,INNER=W-PAD*2; // 996
  const headerH=48;
  const heroH=72;
  const kpiH=model.kpis.length?98:0;
  const kpiGap=kpiH?18:0;

  const rowH=60,rowGap=4;
  const lbHeadH=58;
  const lbAxisH=28;
  const lbFootH=(model.truncatedRows>0||model.hasIncomplete||model.collapseEfforts)?28:8;
  const lbCardH=24+lbHeadH+(model.rows.length*rowH)+Math.max(0,model.rows.length-1)*rowGap+lbAxisH+lbFootH+18;

  let paretoCardH=0,paretoPlotH=360,paretoPicksH=0;
  if(model.pareto&&model.pareto.points.length>=2){
   const picksCount=['efficient','balanced','top'].filter(k=>model.pareto.picks?.[k]).length;
   paretoPicksH=picksCount?74:0;
   const pFootH=(model.collapseEfforts&&model.hiddenEffortsTotal>0)||model.pareto.missing>0||model.hasApproxCost?26:4;
   paretoCardH=24+56+30+paretoPlotH+paretoPicksH+pFootH+20;
  }
  const paretoGap=paretoCardH?18:0;
  const footerH=66;
  const H=PAD+headerH+14+heroH+18+kpiH+kpiGap+lbCardH+paretoGap+paretoCardH+22+footerH+PAD-10;
  return {W,H,PAD,INNER,headerH,heroH,kpiH,kpiGap,rowH,rowGap,lbCardH,paretoCardH,paretoGap,paretoPlotH,paretoPicksH,footerH};
 }

 function renderShareCardToCanvas(canvas,model,opts={}){
  const t=opts.t||defaultT;
  const theme=THEMES[opts.theme==='dark'?'dark':'light'];
  const scale=opts.scale||2;
  const L=computePosterLayout(model);

  canvas.width=Math.round(L.W*scale);
  canvas.height=Math.round(L.H*scale);
  const ctx=canvas.getContext('2d');
  ctx.save();
  ctx.scale(scale,scale);

  // Page background
  ctx.fillStyle=theme.bg;
  ctx.fillRect(0,0,L.W,L.H);

  let y=L.PAD;

  // 1) Top Brand Header Bar
  const wmH=24;
  const wmW=drawCindyWordmark(ctx,L.PAD,y+(L.headerH-wmH)/2,wmH,theme.wordmark);
  // Subtle vertical divider
  ctx.fillStyle=theme.cardBorder;
  ctx.fillRect(L.PAD+wmW+16,y+12,1.5,24);
  // Module label
  ctx.font=fontSpec(650,15);
  ctx.fillStyle=theme.muted;
  ctx.textBaseline='middle';
  ctx.textAlign='left';
  ctx.fillText(model.brandModule,L.PAD+wmW+30,y+L.headerH/2+0.5);

  // Right meta pill (date · N questions · mode)
  const metaParts=[model.dateStr,model.questionCount?t('{count} 道题',{count:model.questionCount}):'',model.modeLabel].filter(Boolean).join(' · ');
  ctx.font=fontSpec(500,12.5);
  const metaW=ctx.measureText(metaParts).width+24;
  fillRoundRect(ctx,L.W-L.PAD-metaW,y+(L.headerH-30)/2,metaW,30,15,theme.card,theme.cardBorder,1);
  ctx.fillStyle=theme.muted;
  ctx.textBaseline='middle';
  ctx.textAlign='center';
  ctx.fillText(metaParts,L.W-L.PAD-metaW/2,y+L.headerH/2+0.5);

  y+=L.headerH+14;

  // 2) Hero Bank Title + Subtitle
  ctx.font=fontSpec(750,30);
  ctx.fillStyle=theme.text;
  ctx.textBaseline='top';
  ctx.textAlign='left';
  ctx.fillText(fitText(ctx,model.title,L.INNER),L.PAD,y);

  ctx.font=fontSpec(450,14.5);
  ctx.fillStyle=theme.muted;
  ctx.fillText(fitText(ctx,model.subtitle,L.INNER),L.PAD,y+40);

  y+=L.heroH+18;

  // 3) 3-Card KPI Highlight Strip
  if(model.kpis.length){
   const gap=14;
   const cols=model.kpis.length;
   const cw=(L.INNER-gap*(cols-1))/cols;
   model.kpis.forEach((k,i)=>{
    const kx=L.PAD+i*(cw+gap);
    const isSweet=k.tone==='sweet';
    fillRoundRect(ctx,kx,y,cw,L.kpiH,14,isSweet?theme.kpiSweetBg:theme.kpiBg,isSweet?theme.kpiSweetBorder:theme.cardBorder,1);
    ctx.textAlign='left';
    ctx.textBaseline='top';
    ctx.font=fontSpec(600,12);
    ctx.fillStyle=isSweet?theme.frontierPillText:theme.muted;
    ctx.fillText(k.label,kx+18,y+15);

    ctx.font=fontSpec(750,27);
    ctx.fillStyle=theme.text;
    const valStr=String(k.value);
    ctx.fillText(valStr,kx+18,y+36);
    if(k.unit){
     const vw=ctx.measureText(valStr).width;
     ctx.font=fontSpec(500,13.5);
     ctx.fillStyle=theme.muted;
     ctx.fillText(' '+k.unit,kx+18+vw+2,y+47);
    }

    ctx.font=fontSpec(500,12.5);
    ctx.fillStyle=theme.muted;
    ctx.fillText(fitText(ctx,k.sub,cw-36),kx+18,y+71);
   });
   y+=L.kpiH+L.kpiGap;
  }

  // 4) Horizontal Score Leaderboard Card
  const lbX=L.PAD,lbY=y,lbW=L.INNER;
  fillRoundRect(ctx,lbX,lbY,lbW,L.lbCardH,16,theme.card,theme.cardBorder,1);

  // Leaderboard card header
  let cy=lbY+22;
  fillRoundRect(ctx,lbX+24,cy+4,11,11,3,'#7c3aed');
  ctx.textAlign='left';ctx.textBaseline='top';
  ctx.font=fontSpec(700,17);ctx.fillStyle=theme.text;
  ctx.fillText(t('综合成绩排行'),lbX+44,cy);
  ctx.font=fontSpec(450,12.5);ctx.fillStyle=theme.muted;
  ctx.fillText(t('百分制总分 · 越高越好 · 右侧同步列出单题费用与耗时'),lbX+44,cy+23);

  if(model.collapseEfforts&&model.hiddenEffortsTotal>0){
   const badgeTxt=t('同模型展示最佳强度 · 覆盖 {count} 组配置',{count:model.totalConfigs});
   ctx.font=fontSpec(550,11.5);
   const bw=ctx.measureText(badgeTxt).width+20;
   fillRoundRect(ctx,lbX+lbW-24-bw,cy+3,bw,24,12,theme.pillBg,theme.pillBorder,1);
   ctx.fillStyle=theme.muted;ctx.textBaseline='middle';ctx.textAlign='center';
   ctx.fillText(badgeTxt,lbX+lbW-24-bw/2,cy+15.5);
  }

  cy+=58;

  // Column geometry inside leaderboard card (padding 24px left/right -> 948px inner)
  const colRankX=lbX+24,colRankW=30;
  const colLblX=colRankX+colRankW+12,colLblW=272;
  const colTrackX=colLblX+colLblW+16,colTrackW=418;
  const colValR=lbX+lbW-24; // right edge for right-aligned metrics (~188px)

  model.rows.forEach((row,idx)=>{
   const ry=cy+idx*(L.rowH+L.rowGap);
   const e=row.entry;
   // Subtle alternating tint for scanability
   if(idx%2===1){
    fillRoundRect(ctx,lbX+14,ry,lbW-28,L.rowH,10,theme.id==='dark'?'rgba(255,255,255,.024)':'rgba(0,0,0,.018)');
   }
   // Rank badge
   const rankSize=26;
   fillRoundRect(ctx,colRankX,ry+(L.rowH-rankSize)/2,rankSize,rankSize,7,row.isFirst?theme.rank1Bg:theme.rankBg);
   ctx.font=fontSpec(700,12.5);
   ctx.fillStyle=row.isFirst?theme.rank1Text:theme.rankText;
   ctx.textAlign='center';ctx.textBaseline='middle';
   ctx.fillText(row.rankLabel,colRankX+rankSize/2,ry+L.rowH/2+0.5);

   // Line 1 of Label: Model name + Effort pill
   const effText=e.variantLabel||'';
   let effW=0;
   if(effText){
    ctx.font=fontSpec(550,11.5);
    effW=ctx.measureText(effText).width+14;
   }
   const nameMaxW=colLblW-(effW?effW+8:0);
   ctx.font=fontSpec(650,14.5);
   ctx.fillStyle=theme.text;
   ctx.textAlign='left';ctx.textBaseline='top';
   const fittedName=fitText(ctx,e.name,Math.max(80,nameMaxW));
   ctx.fillText(fittedName,colLblX,ry+10);
   if(effText){
    const nw=ctx.measureText(fittedName).width;
    drawPill(ctx,colLblX+nw+7,ry+8,effText,{bg:theme.pillBg,color:theme.pillText,height:20,fontSize:11,weight:550,padX:7});
   }

   // Line 2 of Label: vendor dot + vendor name + optional partial + optional +N collapsed + optional ★ frontier
   let tagX=colLblX;
   const tagY=ry+34;
   const barColor=familyColor(e,theme);
   ctx.beginPath();
   ctx.arc(tagX+4,tagY+8,3.5,0,Math.PI*2);
   ctx.fillStyle=barColor;ctx.fill();
   ctx.font=fontSpec(500,11.5);ctx.fillStyle=theme.muted;
   ctx.textAlign='left';ctx.textBaseline='middle';
   const famLbl=e.family.id==='other'?t('其他'):e.family.label;
   ctx.fillText(famLbl,tagX+12,tagY+8.5);
   tagX+=12+ctx.measureText(famLbl).width+8;

   if(!e.complete){
    const pw=drawPill(ctx,tagX,tagY-1,`${e.answered}/${e.required}`,{border:theme.pillBorder,dashed:true,color:theme.muted,height:17,fontSize:10.5,weight:550,padX:6});
    tagX+=pw+6;
   }
   if(row.siblingCount>0&&tagX<colLblX+colLblW-60){
    const cw=drawPill(ctx,tagX,tagY-1,t('+{count} 档',{count:row.siblingCount}),{bg:theme.card,border:theme.pillBorder,color:theme.muted,height:17,fontSize:10.5,weight:600,padX:6});
    tagX+=cw+6;
   }
   if(row.isFrontier&&tagX<colLblX+colLblW-72){
    const fLbl=row.frontierKind==='cost'?'★ '+t('性价比前沿'):'★ '+t('速度前沿');
    drawPill(ctx,tagX,tagY-1,fLbl,{bg:theme.frontierPillBg,color:theme.frontierPillText,height:17,fontSize:10.5,weight:650,padX:6});
   }

   // Horizontal bar track + 25/50/75 gridlines
   const trackH=22,trackY=ry+(L.rowH-trackH)/2;
   fillRoundRect(ctx,colTrackX,trackY,colTrackW,trackH,6,theme.track);
   ctx.strokeStyle=theme.grid;ctx.lineWidth=1;
   for(const frac of [0.25,0.5,0.75]){
    const gx=Math.round(colTrackX+colTrackW*frac)+0.5;
    ctx.beginPath();ctx.moveTo(gx,trackY);ctx.lineTo(gx,trackY+trackH);ctx.stroke();
   }
   const fillW=Math.max(e.scorePct>0?6:0,Math.min(colTrackW,(e.scorePct/100)*colTrackW));
   if(fillW>0){
    ctx.save();
    roundRectPath(ctx,colTrackX,trackY,fillW,trackH,6);
    ctx.clip();
    ctx.fillStyle=barColor;
    ctx.fillRect(colTrackX,trackY,fillW,trackH);
    if(!e.complete){
     ctx.strokeStyle=theme.hatch;
     ctx.lineWidth=4;
     for(let hx=colTrackX-trackH;hx<colTrackX+fillW+trackH;hx+=11){
      ctx.beginPath();ctx.moveTo(hx,trackY+trackH+2);ctx.lineTo(hx+trackH+4,trackY-2);ctx.stroke();
     }
    }
    ctx.restore();
   }

   // Right metrics column: Score + inline Cost & Time
   const pctStr=e.scorePct>=99.95?'100%':e.scorePct.toFixed(1)+'%';
   const rawStr=`${e.total.toFixed(2)}/${e.required}`;
   ctx.textAlign='right';ctx.textBaseline='top';
   ctx.font=fontSpec(500,12);ctx.fillStyle=theme.muted;
   const rawW=ctx.measureText(rawStr).width;
   ctx.fillText(rawStr,colValR,ry+15);
   ctx.font=fontSpec(750,17.5);ctx.fillStyle=theme.text;
   ctx.fillText(pctStr,colValR-rawW-7,ry+10);

   const subMetrics=[];
   if(e.avgCostUSD!=null)subMetrics.push(`${EvalCharts.fmtCostShort(e.avgCostUSD)}/${t('题')}`);
   if(e.avgDurationSeconds!=null)subMetrics.push(`${EvalCharts.fmtDurationShort(e.avgDurationSeconds)}/${t('题')}`);
   if(!subMetrics.length)subMetrics.push(e.complete?t('已测齐'):t('已测 {a}/{r}',{a:e.answered,r:e.required}));
   ctx.font=fontSpec(500,12);ctx.fillStyle=theme.muted;
   ctx.fillText(subMetrics.join(' · '),colValR,ry+35);
  });

  // Bottom pixel-exact tick axis directly under tracks
  const axisY=cy+model.rows.length*(L.rowH+L.rowGap)+4;
  ctx.font=fontSpec(500,11);ctx.fillStyle=theme.subtle;ctx.textBaseline='top';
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

  // 5) Pareto Frontier Scatter Card (Price or Speed)
  if(model.pareto&&L.paretoCardH>0){
   const p=model.pareto;
   const px=L.PAD,py=y,pw=L.INNER;
   fillRoundRect(ctx,px,py,pw,L.paretoCardH,16,theme.card,theme.cardBorder,1);

   let scy=py+22;
   ctx.textAlign='left';ctx.textBaseline='top';
   ctx.font=fontSpec(700,17);ctx.fillStyle=theme.text;
   ctx.fillText(p.title,px+24,scy);
   ctx.font=fontSpec(450,12.5);ctx.fillStyle=theme.muted;
   ctx.fillText(p.sub,px+24,scy+23);
   scy+=52;

   // Legend row
   let lx=px+24;
   const ly=scy+8;
   // Green quadrant swatch
   fillRoundRect(ctx,lx,ly-6,12,12,3,theme.quad,'rgba(34,197,94,.4)',1);
   ctx.font=fontSpec(500,11.5);ctx.fillStyle=theme.muted;ctx.textBaseline='middle';ctx.textAlign='left';
   const qLbl=t('最具性价比区间');
   ctx.fillText(qLbl,lx+17,ly+0.5);lx+=17+ctx.measureText(qLbl).width+16;
   // Dotted Pareto line swatch
   ctx.save();ctx.strokeStyle=theme.pareto;ctx.lineWidth=2;ctx.setLineDash([2.5,4]);
   ctx.beginPath();ctx.moveTo(lx,ly);ctx.lineTo(lx+18,ly);ctx.stroke();ctx.restore();
   const pLbl=t('帕累托最优线');
   ctx.fillText(pLbl,lx+24,ly+0.5);lx+=24+ctx.measureText(pLbl).width+16;
   // Incomplete ring legend
   if(p.points.some(pt=>!pt.complete)){
    ctx.save();ctx.strokeStyle=theme.muted;ctx.lineWidth=1.8;ctx.setLineDash([2,1.5]);
    ctx.beginPath();ctx.arc(lx+5,ly,4.5,0,Math.PI*2);ctx.stroke();ctx.restore();
    const incLbl=t('空心：未测齐');
    ctx.fillText(incLbl,lx+15,ly+0.5);lx+=15+ctx.measureText(incLbl).width+16;
   }
   // Vendor families
   const seenFam=new Map();
   for(const pt of p.points)if(!seenFam.has(pt.family.id))seenFam.set(pt.family.id,pt);
   for(const pt of seenFam.values()){
    if(lx>px+pw-90)break;
    ctx.beginPath();ctx.arc(lx+4.5,ly,4.5,0,Math.PI*2);ctx.fillStyle=familyColor(pt,theme);ctx.fill();
    const fl=pt.family.id==='other'?t('其他'):pt.family.label;
    ctx.fillStyle=theme.muted;ctx.fillText(fl,lx+14,ly+0.5);
    lx+=14+ctx.measureText(fl).width+14;
   }

   scy+=28;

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
   ctx.font=fontSpec(500,11.5);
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
   ctx.translate(plotBoxX+14,plotY+plotH/2);
   ctx.rotate(-Math.PI/2);
   ctx.textAlign='center';ctx.textBaseline='middle';
   ctx.fillText(t('综合得分 (%)'),0,0);
   ctx.restore();

   // Pareto frontier dashed line
   if(p.frontier.length>=2){
    ctx.save();
    ctx.strokeStyle=theme.pareto;ctx.lineWidth=2;ctx.setLineDash([3,5]);ctx.lineCap='round';
    ctx.beginPath();
    p.frontier.forEach((fp,i)=>{
     const fx=xPx(fp.x),fy=yPx(fp.y);
     if(i===0)ctx.moveTo(fx,fy);else ctx.lineTo(fx,fy);
    });
    ctx.stroke();
    ctx.restore();
   }

   // Collision-free label placement using EvalCharts.placeLabels
   const nodes=p.points.map(pt=>({...pt,xPx:xPx(pt.x),yPx:yPx(pt.y),yVal:pt.y,isFrontier:p.frontierKeys.has(pt.key)}));
   const segs=[];
   for(let i=0;i<p.frontier.length-1;i++)segs.push({x1:xPx(p.frontier[i].x),y1:yPx(p.frontier[i].y),x2:xPx(p.frontier[i+1].x),y2:yPx(p.frontier[i+1].y)});
   const labels=EvalCharts.placeLabels(nodes,{x1:plotX+4,y1:plotY+4,x2:plotX+plotW-4,y2:plotY+plotH-4},segs);

   // Draw dots + leader lines + labels
   for(const n of nodes){
    const lb=labels.get(n.key);
    const col=familyColor(n,theme);
    const r=n.isFrontier?7:5.8;
    if(lb?.leader){
     ctx.strokeStyle=theme.axis;ctx.lineWidth=1;
     ctx.beginPath();ctx.moveTo(n.xPx,n.yPx);ctx.lineTo(lb.tx,lb.ty-3);ctx.stroke();
    }
    if(n.isFrontier){
     ctx.save();ctx.globalAlpha=theme.haloAlpha;ctx.fillStyle=col;
     ctx.beginPath();ctx.arc(n.xPx,n.yPx,11.5,0,Math.PI*2);ctx.fill();
     ctx.restore();
    }
    if(n.complete){
     ctx.beginPath();ctx.arc(n.xPx,n.yPx,r,0,Math.PI*2);
     ctx.fillStyle=col;ctx.fill();
     ctx.strokeStyle=theme.card;ctx.lineWidth=2;ctx.stroke();
    }else{
     ctx.save();ctx.beginPath();ctx.arc(n.xPx,n.yPx,r,0,Math.PI*2);
     ctx.fillStyle=theme.card;ctx.fill();
     ctx.strokeStyle=col;ctx.lineWidth=2.4;ctx.setLineDash([2.5,2]);ctx.stroke();
     ctx.restore();
    }
    if(lb){
     ctx.font=fontSpec(n.isFrontier?700:500,12);
     ctx.fillStyle=theme.text;
     ctx.textAlign=lb.anchor==='end'?'right':lb.anchor==='middle'?'center':'left';
     ctx.textBaseline='alphabetic';
     ctx.fillText(lb.lbl,lb.tx,lb.ty);
    }
   }

   // Frontier pick chips underneath plot
   let chipY=plotBoxY+plotBoxH+4;
   const pickEntries=[];
   const seenPick=new Set();
   const pushPick=(tag,pt,sweetChip)=>{
    if(!pt||seenPick.has(pt.key))return;seenPick.add(pt.key);
    pickEntries.push({tag,pt,sweetChip});
   };
   pushPick(p.axis==='cost'?t('最低价前沿'):t('最快速前沿'),p.picks?.efficient,false);
   pushPick(t('均衡性价比推荐'),p.picks?.balanced,true);
   pushPick(t('最高成绩前沿'),p.picks?.top,false);

   if(pickEntries.length){
    const cGap=12;
    const cw=(pw-48-cGap*(pickEntries.length-1))/pickEntries.length;
    pickEntries.forEach((pk,i)=>{
     const cx=px+24+i*(cw+cGap);
     fillRoundRect(ctx,cx,chipY,cw,64,11,pk.sweetChip?theme.kpiSweetBg:theme.chipBg,pk.sweetChip?theme.kpiSweetBorder:theme.cardBorder,1);
     ctx.textAlign='left';ctx.textBaseline='top';
     ctx.font=fontSpec(600,11);ctx.fillStyle=pk.sweetChip?theme.frontierPillText:theme.muted;
     ctx.fillText(pk.tag,cx+14,chipY+10);
     ctx.font=fontSpec(700,13.5);ctx.fillStyle=theme.text;
     ctx.fillText(fitText(ctx,pk.pt.shortLabel,cw-28),cx+14,chipY+26);
     ctx.font=fontSpec(500,12);ctx.fillStyle=theme.muted;
     ctx.fillText(`${pk.pt.scorePct.toFixed(1)}% · ${fmtX(pk.pt.x)}`,cx+14,chipY+44);
    });
    chipY+=72;
   }

   const pNotes=[];
   if(model.collapseEfforts&&model.hiddenEffortsTotal>0)pNotes.push(t('已折叠同模型其余 {count} 档思考强度（仅显示每模型最高分强度）',{count:model.hiddenEffortsTotal}));
   if(p.axis==='cost'&&model.hasApproxCost)pNotes.push(t('订阅与插件账号按官方公开 API 牌价折算等价 USD'));
   if(p.missing>0)pNotes.push(p.axis==='cost'?t('另 {count} 组费用未知（不记零）未入图',{count:p.missing}):t('另 {count} 组耗时未知未入图',{count:p.missing}));
   if(pNotes.length){
    ctx.font=fontSpec(450,11.5);ctx.fillStyle=theme.subtle;ctx.textAlign='left';ctx.textBaseline='top';
    ctx.fillText(fitText(ctx,pNotes.join(' · '),pw-48),px+24,chipY+4);
   }
   y+=L.paretoCardH;
  }

  // 6) Bottom Cindy Attribution Footer
  y+=20;
  ctx.fillStyle=theme.divider;
  ctx.fillRect(L.PAD,y,L.INNER,1);

  const footY=y+18;
  const fwmH=17;
  const fwmW=drawCindyWordmark(ctx,L.PAD,footY+3,fwmH,theme.wordmark);
  ctx.font=fontSpec(600,13);ctx.fillStyle=theme.text;ctx.textAlign='left';ctx.textBaseline='middle';
  ctx.fillText('·  '+model.brandTagline,L.PAD+fwmW+12,footY+12);

  ctx.font=fontSpec(450,12);ctx.fillStyle=theme.subtle;ctx.textAlign='right';ctx.textBaseline='middle';
  ctx.fillText(fitText(ctx,model.trustNote,420),L.W-L.PAD,footY+12);

  ctx.restore();
  return {width:L.W,height:L.H,pixelWidth:canvas.width,pixelHeight:canvas.height};
 }

 function pngDataUrlToBase64(dataUrl){
  const s=String(dataUrl||'');
  const idx=s.indexOf('base64,');
  if(!s.startsWith('data:image/png;')||idx<0)throw Error('Invalid PNG data URL');
  return s.slice(idx+7);
 }

 function buildShareFilename(title,theme){
  const slug=String(title||'standings').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/gi,'-').replace(/^-+|-+$/g,'').slice(0,32)||'standings';
  const date=new Date().toISOString().slice(0,10);
  return `cindy-eval-${slug}-${date}${theme==='dark'?'-dark':''}.png`;
 }

 return {
  WORDMARK_W,WORDMARK_H,CINDY_RED,CINDY_LETTER_PATHS,CINDY_MARK_PATHS,THEMES,
  renderCindyWordmarkSVG,buildShareCardModel,computePosterLayout,renderShareCardToCanvas,
  pngDataUrlToBase64,buildShareFilename,
 };
});
