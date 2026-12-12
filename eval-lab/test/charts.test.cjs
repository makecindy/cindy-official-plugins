const {test}=require('node:test'),assert=require('node:assert/strict');
const EvalCharts=require('../charts.js');
const EvalShareCard=require('../share-card.js');
const {aggregate}=require('../standings.js');
const report=require('../lib/standings-report.cjs');
const {translate}=require('../i18n.js');

const q=id=>({questionId:id,title:'Q '+id,revision:'v1',releaseHash:'rel',distributionHash:'dist'});
const run=(qid,model,score,extra={})=>({...q(qid),runId:`${model}-${qid}-${extra.effort||'high'}`,model,harness:'codex',provider:'prov-'+model,effort:extra.effort||'high',status:'graded',scoreExact:String(score),gradedAt:'2026-12-10T00:00:00Z',...extra});

test('historical averages weight each answered question equally and preserve actual totals',()=>{
 const rows=[
  run('a','model',1,{runId:'first',costUSD:1,durationSeconds:60,totalTokens:100}),
  run('a','model',1,{runId:'second',costUSD:3,durationSeconds:120,totalTokens:300}),
  run('b','model',1,{costUSD:4,durationSeconds:150,totalTokens:400}),
 ];
 const questions=[q('a'),q('b'),q('unanswered')];
 const [entry]=EvalCharts.enrichRows(aggregate(rows,questions,'average'));
 assert.deepEqual([entry.avgCostUSD,entry.avgDurationSeconds,entry.avgTokens],[3,120,300]);
 assert.deepEqual([entry.costUSD,entry.totalDurationSeconds,entry.totalTokens],[8,330,800]);
 rows[0].costUSD=null;
 const [unknown]=EvalCharts.enrichRows(aggregate(rows,questions,'average'));
 assert.equal(unknown.avgCostUSD,null);
 assert.equal(unknown.avgDurationSeconds,120);
});

test('exported leaderboard uses the same per-question metrics as the charts',()=>{
 const rows=[
  run('a','known',1,{runId:'first',costUSD:1,durationSeconds:60}),
  run('a','known',1,{runId:'second',costUSD:3,durationSeconds:120}),
  run('b','known',1,{costUSD:4,durationSeconds:150}),
  run('a','unknown',1,{costUSD:null,durationSeconds:null}),
  run('a','zero',1,{costUSD:0,durationSeconds:0}),
 ];
 const html=report(rows,{title:'Test Bank',mode:'average',questions:[q('a'),q('b')]});
 const leaderboardRow=model=>[...html.matchAll(/<tr>(.*?)<\/tr>/g)].find(([,row])=>row.includes('<div class="model-cell"><strong>'+model+'</strong>'))?.[1];
 assert.match(leaderboardRow('known'),/<strong>2\.0m\/题<\/strong><small>5m 30s<\/small>/);
 assert.match(leaderboardRow('known'),/<strong>\$3\.00\/题<\/strong><small>\$8\.00<\/small>/);
 assert.match(leaderboardRow('unknown'),/<td class="num">未知<\/td><td class="num">未知<\/td><td class="num">未知<\/td>/);
 assert.match(leaderboardRow('zero'),/<td class="num">0 s<\/td><td class="num">未知<\/td><td class="num">\$0\.00<\/td>/);
});

test('computePareto finds exact upper-left frontier and identifies efficient, balanced, and top picks',()=>{
 const pts=[
  {key:'cheap-ok',shortLabel:'Cheap',x:0.10,y:45,complete:true},
  {key:'dominated-1',shortLabel:'Dom1',x:0.40,y:40,complete:true},
  {key:'sweet-spot',shortLabel:'Sweet',x:0.50,y:88,complete:true},
  {key:'dominated-2',shortLabel:'Dom2',x:1.20,y:85,complete:true},
  {key:'top-model',shortLabel:'Top',x:5.00,y:96,complete:true},
  {key:'incomplete-cheat',shortLabel:'Inc',x:0.05,y:99,complete:false},
 ];
 const res=EvalCharts.computePareto(pts);
 assert.deepEqual(res.frontier.map(p=>p.key),['cheap-ok','sweet-spot','top-model']);
 assert.equal(res.frontierKeys.has('dominated-1'),false);
 assert.equal(res.frontierKeys.has('dominated-2'),false);
 assert.equal(res.frontierKeys.has('incomplete-cheat'),false);
 assert.equal(res.picks.efficient.key,'cheap-ok');
 assert.equal(res.picks.balanced.key,'sweet-spot');
 assert.equal(res.picks.top.key,'top-model');
});

test('renderHorizontalComparisonHTML renders full-width horizontal bars with tabs, filters 0-answered configs, and keeps Cost USD (never token Pareto)',()=>{
 const qs=[q('a'),q('b')];
 // Include an ungraded/0-answered config alongside graded configs; 0-answered must be filtered from charts.
 const subRows=[
  run('a','gpt-6-luna','0.4',{effort:'medium',durationSeconds:120,totalTokens:600000,costUSD:null}),
  run('b','gpt-6-luna','0.5',{effort:'medium',durationSeconds:180,totalTokens:680000,costUSD:null}),
  run('a','gpt-6.2-astra','0.9',{effort:'xhigh',durationSeconds:340,totalTokens:1100000,costUSD:null}),
  run('b','gpt-6.2-astra','0.94',{effort:'xhigh',durationSeconds:400,totalTokens:1120000,costUSD:null}),
  run('a','gemini-4-neon','0.95',{effort:'default',harness:'acp',durationSeconds:960,totalTokens:null,costUSD:null}),
  run('b','gemini-4-neon','0.95',{effort:'default',harness:'acp',durationSeconds:1200,totalTokens:null,costUSD:null}),
  {...q('a'),runId:'neon-zero',model:'gemini-4-neon',harness:'acp',provider:'prov-gemini-4-neon',effort:'high',status:'failed',gradedAt:'2026-12-10T00:00:00Z'},
 ];
 const subAgg=aggregate(subRows,qs,'latest');
 const subEntries=EvalCharts.enrichRows(subAgg);
 assert.equal(subEntries.length,3,'ungraded 0-answered config must not pollute charts');
 const t=(x,p)=>translate('zh-CN',x,p);
 const scoreCard=EvalCharts.renderHorizontalComparisonHTML(subEntries,{t,metric:'score',interactive:true});
 assert.match(scoreCard,/aa-hbar-card/);
 assert.match(scoreCard,/综合成绩/);
 assert.match(scoreCard,/data-bar-metric="cost"/);
 assert.match(scoreCard,/data-bar-metric="time"/);
 assert.doesNotMatch(scoreCard,/单题平均 Token/);
 assert.doesNotMatch(scoreCard,/NaN|Infinity|undefined|<script/i);

 const costCard=EvalCharts.renderHorizontalComparisonHTML(subEntries,{t,metric:'cost',interactive:true});
 assert.match(costCard,/当前记录暂无 USD 费用数据/);
 const timeCard=EvalCharts.renderHorizontalComparisonHTML(subEntries,{t,metric:'time',interactive:true});
 assert.match(timeCard,/单题平均耗时/);
 assert.match(timeCard,/2\.5m\/题/);

 const costPareto=EvalCharts.renderParetoSectionHTML(subEntries,'cost',{t});
 assert.equal(costPareto.html,'','cost Pareto must not plot missing/null costs');
 const tokPareto=EvalCharts.renderParetoSectionHTML(subEntries,'tokens',{t});
 assert.equal(tokPareto.html,'','token Pareto must not be rendered');
 const timePareto=EvalCharts.renderParetoSectionHTML(subEntries,'time',{t});
 assert.match(timePareto.html,/<polyline[^>]+aa-pareto-line/);
 assert.match(timePareto.html,/最具性价比区间/);
 assert.doesNotMatch(timePareto.html,/NaN|Infinity|undefined|<script/i);
 assert.deepEqual(timePareto.frontier.map(p=>p.row.model),['gpt-6-luna','gpt-6.2-astra','gemini-4-neon']);
});

test('multi-effort models auto-collapse to highest-scoring effort when >5 configs and expand siblings on click',()=>{
 const qs=[q('a'),q('b')];
 const rows=[
  run('a','gpt-6.2-astra','0.92',{effort:'xhigh',durationSeconds:320,costUSD:1.20}),
  run('b','gpt-6.2-astra','0.90',{effort:'xhigh',durationSeconds:340,costUSD:1.30}),
  run('a','claude-opus-5-5','0.88',{effort:'medium',harness:'claude-code',durationSeconds:480,costUSD:2.00}),
  run('b','claude-opus-5-5','0.86',{effort:'medium',harness:'claude-code',durationSeconds:500,costUSD:2.10}),
  // 4 efforts of the same model gpt-6-luna: max (0.70) > xhigh (0.50) > medium (0.40) > low (0.10)
  run('a','gpt-6-luna','0.70',{effort:'max',durationSeconds:400,costUSD:0.60}),
  run('b','gpt-6-luna','0.70',{effort:'max',durationSeconds:420,costUSD:0.64}),
  run('a','gpt-6-luna','0.50',{effort:'xhigh',durationSeconds:240,costUSD:0.35}),
  run('b','gpt-6-luna','0.50',{effort:'xhigh',durationSeconds:260,costUSD:0.39}),
  run('a','gpt-6-luna','0.40',{effort:'medium',durationSeconds:150,costUSD:0.20}),
  run('b','gpt-6-luna','0.40',{effort:'medium',durationSeconds:170,costUSD:0.22}),
  run('a','gpt-6-luna','0.10',{effort:'low',durationSeconds:30,costUSD:0.05}),
  run('b','gpt-6-luna','0.10',{effort:'low',durationSeconds:30,costUSD:0.05}),
 ];
 const entries=EvalCharts.enrichRows(aggregate(rows,qs,'latest'));
 assert.equal(entries.length,6);
 assert.equal(EvalCharts.shouldAutoCollapseEfforts(entries),true);
 const groups=EvalCharts.groupEntriesByModel(entries);
 const lunaGroup=groups.find(g=>g.best.row.model==='gpt-6-luna');
 assert.equal(lunaGroup.best.row.effort,'max','representative must be highest-scoring effort');
 assert.equal(lunaGroup.siblings.length,3);

 const t=(x,p)=>translate('zh-CN',x,p);
 const collapsed=EvalCharts.renderHorizontalComparisonHTML(entries,{t,metric:'score',interactive:true});
 assert.match(collapsed,/data-expand-group=/);
 assert.match(collapsed,/\+3 档强度/);
 assert.doesNotMatch(collapsed,/aa-hbar-children/,'siblings stay hidden until clicked');
 assert.match(collapsed,/仅看最佳强度 · 展开全部 \(6\)/);

 const expanded=EvalCharts.renderHorizontalComparisonHTML(entries,{t,metric:'score',interactive:true,expandedGroups:new Set([lunaGroup.groupKey])});
 assert.match(expanded,/aa-hbar-children/);
 assert.match(expanded,/收起 ▴/);
 assert.equal((expanded.match(/aa-hbar-row is-sub/g)||[]).length,3,'all 3 sibling efforts shown inline when expanded');

 // Scatter respects collapse + expand
 assert.equal(EvalCharts.visibleEntriesForScatter(entries,true,[]).length,3);
 assert.equal(EvalCharts.visibleEntriesForScatter(entries,true,[lunaGroup.groupKey]).length,6);
});

test('shared standings HTML includes horizontal tabbed comparison, zero-JS details expand, cost & time Pareto charts, and clean localization without leaks',()=>{
 const qs=[q('a'),q('b')];
 const rows=[
  run('a','gpt-6-luna','0.70',{effort:'max',provider:'secret-openai',durationSeconds:380,totalTokens:900000,costUSD:0.20,costBasis:'host-session-estimate'}),
  run('b','gpt-6-luna','0.72',{effort:'max',provider:'secret-openai',durationSeconds:400,totalTokens:950000,costUSD:0.22,costBasis:'host-session-estimate'}),
  run('a','gpt-6-luna','0.45',{effort:'medium',provider:'secret-openai',durationSeconds:120,totalTokens:500000,costUSD:0.014,costBasis:'host-session-estimate'}),
  run('b','gpt-6-luna','0.55',{effort:'medium',provider:'secret-openai',durationSeconds:160,totalTokens:600000,costUSD:0.016,costBasis:'host-session-estimate'}),
  run('a','gpt-6-luna','0.20',{effort:'low',provider:'secret-openai',durationSeconds:40,totalTokens:200000,costUSD:0.005,costBasis:'host-session-estimate'}),
  run('b','gpt-6-luna','0.20',{effort:'low',provider:'secret-openai',durationSeconds:40,totalTokens:200000,costUSD:0.005,costBasis:'host-session-estimate'}),
  run('a','gpt-6.2-astra','0.90',{effort:'xhigh',provider:'secret-openai',durationSeconds:320,totalTokens:1100000,costUSD:0.80,costBasis:'host-session-estimate'}),
  run('b','gpt-6.2-astra','0.94',{effort:'xhigh',provider:'secret-openai',durationSeconds:360,totalTokens:1200000,costUSD:1.00,costBasis:'host-session-estimate'}),
  run('a','claude-opus-5-5','0.88',{effort:'medium',provider:'secret-anthropic',harness:'claude-code',durationSeconds:560,totalTokens:1400000,costUSD:2.50,costBasis:'host-session-estimate'}),
  run('b','claude-opus-5-5','0.92',{effort:'medium',provider:'secret-anthropic',harness:'claude-code',durationSeconds:620,totalTokens:1500000,costUSD:2.90,costBasis:'host-session-estimate'}),
  run('a','gemini-4-neon','0.96',{effort:'high',provider:'secret-google',harness:'acp',durationSeconds:900,totalTokens:1800000,costUSD:4.00,costBasis:'host-session-estimate'}),
  run('b','gemini-4-neon','0.96',{effort:'high',provider:'secret-google',harness:'acp',durationSeconds:960,totalTokens:2000000,costUSD:4.20,costBasis:'host-session-estimate'}),
 ];
 for(const locale of ['zh-CN','en','ja','ko']){
  const html=report(rows,{title:'Cindy Bank v3',mode:'latest',questions:qs,locale});
  assert.match(html,/Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"/);
  assert.ok(!html.includes('<script'));
  assert.doesNotMatch(html,/secret-openai|secret-anthropic|secret-google/);
  assert.doesNotMatch(html,/NaN|Infinity/);
  // Full-width horizontal tabbed chart + zero-JS radio tabs + native <details> expand + both Cost & Time Pareto SVGs + comparison matrix; no Token Pareto.
  assert.match(html,/class="aa-card aa-hbar-card aa-static-tabs"/);
  assert.match(html,/class="aa-tab-panel aa-panel-score"/);
  assert.match(html,/class="aa-tab-panel aa-panel-cost"/);
  assert.match(html,/class="aa-tab-panel aa-panel-time"/);
  assert.match(html,/<details class="aa-hbar-group">/,'multi-effort models auto-collapse into native zero-JS <details>');
  assert.equal((html.match(/class="aa-svg aa-scatter-svg"/g)||[]).length,2,'both cost and time Pareto scatter charts rendered');
  assert.doesNotMatch(html,/Token 预算|token budget/i);
  assert.match(html,/class="aa-pareto-line"/);
  assert.match(html,/class="matrix"/);
  assert.match(html,/\$0\.030/);
  assert.match(html,/\$1\.80/);
  assert.match(html,/\$5\.40/);
  assert.match(html,/\$8\.20/);
  assert.match(html,/class="cindy-wordmark"/,'exported HTML includes official Cindy vector wordmark');
  assert.match(html,locale==='zh-CN'?/由 Cindy 评测工坊本地实测并生成/:/Evaluated &amp; shared with Cindy Eval Lab/);
  assert.match(html,locale==='zh-CN'?/官方公开 API 牌价折算等价 USD/:/official public API rates/);
  if(locale!=='zh-CN')assert.doesNotMatch(html,/[\u3400-\u9fff]/,`Chinese leaked in ${locale} report`);
 }
});

test('EvalShareCard builds sanitized social poster model with Cindy branding, collapsed KPIs, and clean localization',()=>{
 const qs=[q('a'),q('b')];
 const rows=[
  run('a','gpt-6.2-astra','0.92',{effort:'xhigh',provider:'secret-openai-key',durationSeconds:340,costUSD:1.40,costBasis:'host-session-estimate'}),
  run('b','gpt-6.2-astra','0.90',{effort:'xhigh',provider:'secret-openai-key',durationSeconds:360,costUSD:1.50,costBasis:'host-session-estimate'}),
  run('a','claude-opus-5-5','0.88',{effort:'medium',harness:'claude-code',provider:'secret-anthropic',durationSeconds:500,costUSD:3.20,costBasis:'host-session-estimate'}),
  run('b','claude-opus-5-5','0.86',{effort:'medium',harness:'claude-code',provider:'secret-anthropic',durationSeconds:520,costUSD:3.40,costBasis:'host-session-estimate'}),
  run('a','gpt-6-luna','0.70',{effort:'max',provider:'secret-openai-key',durationSeconds:420,costUSD:0.75,costBasis:'host-session-estimate'}),
  run('b','gpt-6-luna','0.68',{effort:'max',provider:'secret-openai-key',durationSeconds:440,costUSD:0.79,costBasis:'host-session-estimate'}),
  run('a','gpt-6-luna','0.40',{effort:'medium',provider:'secret-openai-key',durationSeconds:150,costUSD:0.28,costBasis:'host-session-estimate'}),
  run('b','gpt-6-luna','0.40',{effort:'medium',provider:'secret-openai-key',durationSeconds:170,costUSD:0.30,costBasis:'host-session-estimate'}),
  run('a','gpt-6-luna','0.05',{effort:'low',provider:'secret-openai-key',durationSeconds:25,costUSD:0.10,costBasis:'host-session-estimate'}),
  run('b','gpt-6-luna','0.05',{effort:'low',provider:'secret-openai-key',durationSeconds:25,costUSD:0.10,costBasis:'host-session-estimate'}),
  run('a','gemini-4-neon','0.80',{effort:'default',harness:'acp',provider:'secret-google',durationSeconds:900,costUSD:4.00,costBasis:'host-session-estimate'}),
 ];
 const agg=aggregate(rows,qs,'latest');
 for(const locale of ['zh-CN','en','ja','ko']){
  const t=(s,p)=>translate(locale,s,p);
  const model=EvalShareCard.buildShareCardModel(agg,{t,title:'Cindy Bank v3',mode:'latest',questionCount:2,collapseEfforts:true,date:'2026-12-11'});
  assert.equal(model.rows.length,4,'auto-collapses 3 gpt-6-luna efforts into 1 representative row');
  assert.equal(model.hiddenEffortsTotal,2);
  const luna=model.rows.find(r=>r.entry.row.model==='gpt-6-luna');
  assert.equal(luna.entry.row.effort,'max');
  assert.equal(luna.siblingCount,2);
  // KPIs reflect collapsed pool so ultra-low-scoring 5% low-effort attempt does not hijack Fastest/Lowest Cost!
  assert.equal(model.kpis.length,3);
  const kpiStr=JSON.stringify(model.kpis);
  assert.doesNotMatch(kpiStr,/25s|\$0\.10/);
  assert.doesNotMatch(JSON.stringify(model.kpis)+model.title+model.subtitle+model.brandTagline+model.trustNote,/secret-openai-key|secret-anthropic|secret-google/);
  assert.match(model.brandTagline,locale==='zh-CN'?/Cindy 评测工坊/:/Cindy Eval Lab/);
  if(locale!=='zh-CN'){
   const texts=[model.subtitle,model.modeLabel,model.brandTagline,model.brandModule,model.trustNote,model.pareto?.title||'',model.pareto?.sub||'',model.pareto?.axisLabel||'',...model.kpis.flatMap(k=>[k.label,k.unit,k.sub])].join(' ');
   assert.doesNotMatch(texts,/[\u3400-\u9fff]/,`Chinese leaked in ${locale} share card model`);
  }
  const layout=EvalShareCard.computePosterLayout(model);
  assert.equal(layout.W,1080);
  assert.ok(layout.H>700&&layout.H<2200);
 }
 // Official Cindy vector wordmark + PNG helpers
 const svg=EvalShareCard.renderCindyWordmarkSVG({height:24});
 assert.match(svg,/<svg[^>]+viewBox="0 0 6828 2332"/);
 assert.match(svg,/#F70121/);
 assert.equal(EvalShareCard.pngDataUrlToBase64('data:image/png;base64,iVBORw0KGgoAAA=='),'iVBORw0KGgoAAA==');
 assert.throws(()=>EvalShareCard.pngDataUrlToBase64('data:image/jpeg;base64,abc'));
 assert.match(EvalShareCard.buildShareFilename('Cindy 实战题库 v3','dark'),/^cindy-eval-.*-dark\.png$/);
});

test('Pareto legend lists only plotted families, excluded models show names & partial-cost counts, and all locales stay leak-free',()=>{
 const qs=[q('a'),q('b')];
 const rows=[
  run('a','gpt-6.2-astra','0.90',{effort:'xhigh',provider:'secret-openai',durationSeconds:300,costUSD:1.20,costBasis:'host-session-estimate'}),
  run('b','gpt-6.2-astra','0.88',{effort:'xhigh',provider:'secret-openai',durationSeconds:320,costUSD:1.40,costBasis:'host-session-estimate'}),
  run('a','claude-opus-5-5','0.86',{effort:'medium',harness:'claude-code',provider:'secret-anthropic',durationSeconds:480,costUSD:2.00,costBasis:'host-session-estimate'}),
  run('b','claude-opus-5-5','0.86',{effort:'medium',harness:'claude-code',provider:'secret-anthropic',durationSeconds:500,costUSD:2.20,costBasis:'host-session-estimate'}),
  // Excluded from cost Pareto: 0/2 priced (Google) + 1/2 partial-cost (xAI) + 0/2 priced (DeepSeek)
  run('a','gemini-4-neon','0.96',{effort:'xhigh',harness:'acp',provider:'secret-google',durationSeconds:600,costUSD:null}),
  run('b','gemini-4-neon','0.94',{effort:'xhigh',harness:'acp',provider:'secret-google',durationSeconds:620,costUSD:null}),
  run('a','grok-4.7','0.84',{effort:'xhigh',harness:'pi',provider:'secret-xai',durationSeconds:400,costUSD:0.90}),
  run('b','grok-4.7','0.82',{effort:'xhigh',harness:'pi',provider:'secret-xai',durationSeconds:420,costUSD:null}),
  run('a','deepseek-v4','0.78',{effort:'high',harness:'pi',provider:'secret-deepseek',durationSeconds:350,costUSD:null}),
  run('b','deepseek-v4','0.76',{effort:'high',harness:'pi',provider:'secret-deepseek',durationSeconds:370,costUSD:null}),
 ];
 const agg=aggregate(rows,qs,'latest');
 const grokAgg=agg.find(r=>r.model==='grok-4.7');
 assert.equal(grokAgg.costUSD,null,'partial cost must remain null, never $0 or distorted');
 assert.equal(grokAgg.costKnownCount,1,'partial cost coverage is tracked honestly');
 assert.equal(agg.find(r=>r.model==='gemini-4-neon').costKnownCount,0);
 assert.equal(agg.find(r=>r.model==='gpt-6.2-astra').costKnownCount,2);

 const entries=EvalCharts.enrichRows(agg);
 const tZh=(s,p)=>translate('zh-CN',s,p);
 const pareto=EvalCharts.renderParetoSectionHTML(entries,'cost',{t:tZh,interactive:true});
 assert.equal(pareto.points.length,2);
 assert.equal(pareto.missingEntries.length,3);
 // Legend contains ONLY plotted families (OpenAI & Anthropic), NEVER phantom Google/xAI/DeepSeek dots!
 const legendMatch=pareto.html.match(/<div class="aa-legend">[\s\S]*?<\/div>/);
 assert.ok(legendMatch,'legend rendered');
 assert.match(legendMatch[0],/OpenAI/);
 assert.match(legendMatch[0],/Anthropic/);
 assert.doesNotMatch(legendMatch[0],/Google|xAI|DeepSeek/);
 // Excluded models strip lists exact excluded models sorted by score descending, with partial-cost ratio for Grok!
 const stripMatch=pareto.html.match(/<div class="aa-missing-strip">[\s\S]*?<\/div><\/div>/);
 assert.ok(stripMatch,'excluded strip rendered');
 assert.match(pareto.html,/未入图（3 组费用未知，不记零）/);
 assert.match(pareto.html,/gemini-4-neon \(xhigh\) · 95\.0%/);
 assert.match(pareto.html,/grok-4\.7 \(xhigh\) · 83\.0% \(1\/2\)/);
 assert.match(pareto.html,/deepseek-v4 \(high\) · 77\.0%/);
 assert.ok(pareto.html.indexOf('gemini-4-neon') < pareto.html.indexOf('grok-4.7'),'highest-scoring excluded model appears first');

 // Exported HTML and ShareCard SVG localize cleanly across all 4 locales without leaking Chinese or secrets.
 for(const locale of ['zh-CN','en','ja','ko']){
  const html=report(rows,{title:'Missing Cost Test',mode:'latest',questions:qs,locale});
  assert.doesNotMatch(html,/secret-openai|secret-anthropic|secret-google|secret-xai|secret-deepseek/);
  assert.match(html,/class="aa-missing-strip"/);
  assert.match(html,/gemini-4-neon/);
  if(locale!=='zh-CN')assert.doesNotMatch(html,/[\u3400-\u9fff]/,`Chinese leaked in ${locale} report with missing costs`);

  const t=(s,p)=>translate(locale,s,p);
  const model=EvalShareCard.buildShareCardModel(agg,{t,title:'Missing Cost Test',mode:'latest',questionCount:2,collapseEfforts:false,date:'2026-12-12'});
  assert.equal(model.pareto.missing,3);
  assert.deepEqual(model.pareto.missingLabels,['gemini-4-neon (xhigh)','grok-4.7 (xhigh)','deepseek-v4 (high)']);
  const rendered=EvalShareCard.renderShareCardSVG(model,{t,theme:'dark'});
  assert.doesNotMatch(rendered.svg,/secret-openai|secret-google|secret-xai/);
  assert.match(rendered.svg,/gemini-4-neon/);
  if(locale!=='zh-CN'){
   const textOnly=rendered.svg.replace(/<[^>]+>/g,' ');
   assert.doesNotMatch(textOnly,/[\u3400-\u9fff]/,`Chinese leaked in ${locale} SVG poster with missing costs`);
  }
 }
});

test('cost-aware scatter collapse keeps priced effort visible, renders point prices, expands >10 missing models, and keeps dense labels inside plot bounds',()=>{
 const qs=[q('a'),q('b')];
 const rows=[
  // gpt-6.2-sol high scores higher (90%) with missing cost, while medium (85%) HAS cost ($0.40/q).
  run('a','gpt-6.2-sol','0.90',{effort:'high',provider:'p-oai',durationSeconds:240,costUSD:null}),
  run('b','gpt-6.2-sol','0.90',{effort:'high',provider:'p-oai',durationSeconds:260,costUSD:null}),
  run('a','gpt-6.2-sol','0.84',{effort:'medium',provider:'p-oai',durationSeconds:150,costUSD:0.40}),
  run('b','gpt-6.2-sol','0.86',{effort:'medium',provider:'p-oai',durationSeconds:170,costUSD:0.40}),
  run('a','claude-opus-5-5','0.94',{effort:'high',harness:'claude-code',provider:'p-ant',durationSeconds:500,costUSD:2.50}),
  run('b','claude-opus-5-5','0.94',{effort:'high',harness:'claude-code',provider:'p-ant',durationSeconds:520,costUSD:2.50}),
  // 11 unpriced models to exercise expandable overflow strip (>10)
  ...Array.from({length:11},(_,i)=>[
   run('a',`unpriced-${i+1}`,'0.60',{effort:'high',provider:`p-u${i+1}`,durationSeconds:120,costUSD:null}),
   run('b',`unpriced-${i+1}`,'0.60',{effort:'high',provider:`p-u${i+1}`,durationSeconds:120,costUSD:null}),
  ]).flat(),
 ];
 const agg=aggregate(rows,qs,'latest');
 const entries=EvalCharts.enrichRows(agg);
 const costVisible=EvalCharts.visibleEntriesForScatter(entries,true,[],{axis:'cost'});
 const solInCost=costVisible.find(e=>e.row.model==='gpt-6.2-sol');
 assert.equal(solInCost.row.effort,'medium','cost scatter picks highest-scoring priced effort instead of dropping model');
 const timeVisible=EvalCharts.visibleEntriesForScatter(entries,true,[],{axis:'time'});
 assert.equal(timeVisible.find(e=>e.row.model==='gpt-6.2-sol').row.effort,'high','time scatter keeps highest-scoring timed effort');

 for(const locale of ['zh-CN','en','ja','ko']){
  const t=(s,p)=>translate(locale,s,p);
  const pareto=EvalCharts.renderParetoSectionHTML(costVisible,'cost',{t,interactive:true});
  assert.equal(pareto.points.length,2,'both claude-opus-5-5 and priced gpt-6.2-sol (medium) plotted');
  assert.equal(pareto.missingEntries.length,11);
  assert.match(pareto.svg,/\$0\.40/,'scatter SVG labels include per-question cost');
  assert.match(pareto.svg,/\$2\.50/);
  assert.match(pareto.html,/<details class="aa-miss-more-details">/,'overflow missing models use expandable details');
  assert.match(pareto.html,/unpriced-11/,'11th missing model remains accessible inside expandable strip');
  if(locale!=='zh-CN')assert.doesNotMatch(pareto.html,/[\u3400-\u9fff]/,`Chinese leaked in ${locale} overflow strip`);

  const model=EvalShareCard.buildShareCardModel(agg,{t,title:'Cost Parity',mode:'latest',questionCount:2,collapseEfforts:true,date:'2026-12-12'});
  assert.ok(model.pareto.points.some(pt=>pt.row.model==='gpt-6.2-sol'&&pt.row.effort==='medium'));
  const rendered=EvalShareCard.renderShareCardSVG(model,{t,theme:'light'});
  assert.match(rendered.svg,/\$0\.40/);
  assert.match(rendered.svg,/\$2\.50/);
  if(locale!=='zh-CN'){
   const textOnly=rendered.svg.replace(/<[^>]+>/g,' ');
   assert.doesNotMatch(textOnly,/[\u3400-\u9fff]/,`Chinese leaked in ${locale} ShareCard SVG`);
  }
 }

 // High-density label placement keeps edge labels strictly inside the horizontal plot box.
 const box={x1:62,y1:32,x2:822,y2:348};
 const denseNodes=Array.from({length:14},(_,i)=>({
  key:`m-${i}`,
  shortLabel:`Model Long Name ${i+1} (high)`,
  labelName:`Model Long Name ${i+1} (high)`,
  labelMetric:`$${(0.05+i*0.3).toFixed(2)}`,
  scatterLabel:`Model Long Name ${i+1} (high) · $${(0.05+i*0.3).toFixed(2)}`,
  xPx:i===0?box.x1+4:i===13?box.x2-4:box.x1+80+i*48,
  yPx:80+(i%5)*22,
  yVal:95-i,
  isFrontier:i%4===0,
 }));
 const placed=EvalCharts.placeLabels(denseNodes,box,[]);
 assert.equal(placed.size,14);
 for(const lb of placed.values()){
  assert.ok(lb.rect.x1>=box.x1-1&&lb.rect.x2<=box.x2+1,`label ${lb.lbl} clipped outside x bounds [${lb.rect.x1}, ${lb.rect.x2}]`);
  assert.ok(Number.isFinite(lb.leaderX)&&Number.isFinite(lb.leaderY));
 }
});

test('effort scaling paths, diminishing-returns insight strip, and summarizeStandings effortScaling work across locales',()=>{
 const {summarizeStandings}=require('../lib/standings-summary.cjs');
 const qs=[q('a'),q('b')];
 const rows=[
  run('a','gpt-6.3-astra','0.70',{effort:'low',durationSeconds:90,costUSD:0.20}),
  run('b','gpt-6.3-astra','0.70',{effort:'low',durationSeconds:110,costUSD:0.20}),
  run('a','gpt-6.3-astra','0.92',{effort:'high',durationSeconds:220,costUSD:0.50}),
  run('b','gpt-6.3-astra','0.88',{effort:'high',durationSeconds:260,costUSD:0.50}),
  run('a','gpt-6.3-astra','0.86',{effort:'max',durationSeconds:480,costUSD:1.40}),
  run('b','gpt-6.3-astra','0.86',{effort:'max',durationSeconds:520,costUSD:1.60}),
  run('a','claude-opus-5-5','0.82',{effort:'medium',harness:'claude-code',durationSeconds:300,costUSD:0.90}),
  run('b','claude-opus-5-5','0.82',{effort:'medium',harness:'claude-code',durationSeconds:320,costUSD:0.90}),
 ];
 const agg=aggregate(rows,qs,'latest');
 const entries=EvalCharts.enrichRows(agg);
 const scaling=EvalCharts.analyzeEffortScaling(entries,'cost');
 assert.equal(scaling.groups.length,1);
 assert.equal(scaling.groups[0].sweetSpot.row.effort,'high');
 assert.deepEqual(scaling.groups[0].dominated.map(d=>d.entry.row.effort),['max']);

 for(const locale of ['zh-CN','en','ja','ko']){
  const t=(s,p)=>translate(locale,s,p);
  const pareto=EvalCharts.renderParetoSectionHTML(entries,'cost',{t,interactive:true});
  assert.equal(pareto.hasScalingPaths,true);
  assert.match(pareto.svg,/class="aa-effort-path"/);
  assert.match(pareto.svg,/class="aa-effort-path is-regress"/);
  assert.match(pareto.html,/aa-scaling-strip/);
  assert.match(pareto.html,/aa-leg-effort/);
  if(locale!=='zh-CN')assert.doesNotMatch(pareto.html,/[\u3400-\u9fff]/,`Chinese leaked in ${locale} scaling strip`);
 }

 const summary=summarizeStandings(rows,qs,{title:'Scaling Bank',mode:'latest',collapseEfforts:false});
 assert.equal(summary.effortScaling.length,1);
 assert.equal(summary.effortScaling[0].model,'gpt-6.3-astra');
 assert.equal(summary.effortScaling[0].bestEffort,'high');
 assert.deepEqual(summary.effortScaling[0].tiers.map(t=>t.effort),['low','high','max']);
 assert.equal(summary.effortScaling[0].costInflection.sweetSpotEffort,'high');
 assert.deepEqual(summary.effortScaling[0].costInflection.dominatedEfforts,['max']);
 assert.equal(summary.effortScaling[0].timeInflection.sweetSpotEffort,'high');
 assert.deepEqual(summary.effortScaling[0].timeInflection.dominatedEfforts,['max']);
});

test('effort scaling splits speed modes, requires distinct efforts, and strip compares against the tier that beats each regression',()=>{
 const qs=[q('a')];
 // Same effort at normal/Fast speed is not an effort ladder.
 const same=EvalCharts.enrichRows(aggregate([
  run('a','gpt-6.3-astra','0.70',{effort:'medium',costUSD:0.2,durationSeconds:100}),
  run('a','gpt-6.3-astra','0.70',{effort:'medium',fast:true,costUSD:0.5,durationSeconds:60}),
 ],qs,'latest'));
 assert.equal(EvalCharts.analyzeEffortScaling(same,'cost').groups.length,0);
 // 70%/$0.20, 60%/$0.30, 90%/$1.00: the middle tier regresses against the low tier, not the high one.
 const ladder=EvalCharts.enrichRows(aggregate([
  run('a','gpt-6.3-astra','0.70',{effort:'low',costUSD:0.2,durationSeconds:100}),
  run('a','gpt-6.3-astra','0.60',{effort:'medium',costUSD:0.3,durationSeconds:120}),
  run('a','gpt-6.3-astra','0.90',{effort:'high',costUSD:1,durationSeconds:300}),
 ],qs,'latest'));
 const strip=EvalCharts.renderParetoSectionHTML(ladder,'cost',{t:(s,p)=>translate('en',s,p),interactive:true}).html;
 assert.match(strip,/low already hits 70\.0%/);
 assert.doesNotMatch(strip,/high already hits 90\.0%/);
});

test('effort scaling and model grouping stay unified across different execution devices',()=>{
 const {summarizeStandings}=require('../lib/standings-summary.cjs');
 const qs=[q('a'),q('b')];
 const rows=[
  run('a','gemini-4-carbon','0.70',{harness:'acp',provider:'acp-plugin:_root__cindy-antigravity-acp:agy',effort:'low',agentDeviceId:'mac-mini',costUSD:0.20,durationSeconds:90,gradedAt:'2026-01-01'}),
  run('b','gemini-4-carbon','0.70',{harness:'acp',provider:'acp-plugin:_root__cindy-antigravity-acp:agy',effort:'low',agentDeviceId:'mac-studio',costUSD:0.22,durationSeconds:95,gradedAt:'2026-01-02'}),
  run('a','gemini-4-carbon','0.90',{harness:'acp',provider:'acp-plugin:_root__cindy-antigravity-acp:agy',effort:'high',agentDeviceId:'mac-studio',costUSD:0.60,durationSeconds:200,gradedAt:'2026-01-03'}),
  run('b','gemini-4-carbon','0.90',{harness:'acp',provider:'acp-plugin:_root__cindy-antigravity-acp:agy',effort:'high',agentDeviceId:'mac-studio',costUSD:0.62,durationSeconds:210,gradedAt:'2026-01-04'}),
 ];
 const summary=summarizeStandings(rows,qs,{title:'Cross-Device Bank',mode:'latest',collapseEfforts:false});
 assert.equal(summary.standings.length,2);
 assert.equal(summary.completeConfigs,2);
 assert.deepEqual(summary.standings.find(s=>s.effort==='low').agentDeviceIds,['mac-studio','mac-mini']);
 assert.equal(summary.standings.find(s=>s.effort==='high').agentDeviceId,'mac-studio');
 assert.equal(summary.effortScaling.length,1);
 assert.deepEqual(summary.effortScaling[0].tiers.map(t=>t.effort),['low','high']);
 assert.deepEqual(summary.effortScaling[0].agentDeviceIds,['mac-studio','mac-mini']);
});
