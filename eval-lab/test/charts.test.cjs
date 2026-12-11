const {test}=require('node:test'),assert=require('node:assert/strict');
const EvalCharts=require('../charts.js');
const {aggregate}=require('../standings.js');
const report=require('../lib/standings-report.cjs');
const {translate}=require('../i18n.js');

const q=id=>({questionId:id,title:'Q '+id,revision:'v1',releaseHash:'rel',distributionHash:'dist'});
const run=(qid,model,score,extra={})=>({...q(qid),runId:`${model}-${qid}-${extra.effort||'high'}`,model,harness:'codex',provider:'prov-'+model,effort:extra.effort||'high',status:'graded',scoreExact:String(score),gradedAt:'2026-12-10T00:00:00Z',...extra});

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

test('renderBarTrioHTML and renderParetoSectionHTML produce valid CSP-safe SVG without NaN and always keep Cost USD (never token Pareto)',()=>{
 const qs=[q('a'),q('b')];
 // When USD cost is absent, 3rd bar card stays Cost per task (USD) with empty state, and Token Pareto is never rendered.
 const subRows=[
  run('a','gpt-6-luna','0.4',{effort:'medium',durationSeconds:120,totalTokens:600000,costUSD:null}),
  run('b','gpt-6-luna','0.5',{effort:'medium',durationSeconds:180,totalTokens:680000,costUSD:null}),
  run('a','gpt-6.2-astra','0.9',{effort:'xhigh',durationSeconds:340,totalTokens:1100000,costUSD:null}),
  run('b','gpt-6.2-astra','0.94',{effort:'xhigh',durationSeconds:400,totalTokens:1120000,costUSD:null}),
  run('a','gemini-4-neon','0.95',{effort:'default',harness:'acp',durationSeconds:960,totalTokens:null,costUSD:null}),
  run('b','gemini-4-neon','0.95',{effort:'default',harness:'acp',durationSeconds:1200,totalTokens:null,costUSD:null}),
 ];
 const subAgg=aggregate(subRows,qs,'latest');
 const subEntries=EvalCharts.enrichRows(subAgg);
 const trio=EvalCharts.renderBarTrioHTML(subEntries,{t:x=>translate('zh-CN',x)});
 assert.match(trio,/综合成绩/);
 assert.match(trio,/单题平均耗时/);
 assert.match(trio,/单题平均费用/);
 assert.doesNotMatch(trio,/单题平均 Token/);
 assert.doesNotMatch(trio,/NaN|Infinity|undefined|<script/i);

 const costPareto=EvalCharts.renderParetoSectionHTML(subEntries,'cost',{t:x=>translate('zh-CN',x)});
 assert.equal(costPareto.html,'','cost Pareto must not plot missing/null costs');
 const tokPareto=EvalCharts.renderParetoSectionHTML(subEntries,'tokens',{t:x=>translate('zh-CN',x)});
 assert.equal(tokPareto.html,'','token Pareto must not be rendered');
 const timePareto=EvalCharts.renderParetoSectionHTML(subEntries,'time',{t:x=>translate('zh-CN',x)});
 assert.match(timePareto.html,/<polyline[^>]+aa-pareto-line/);
 assert.match(timePareto.html,/最具性价比区间/);
 assert.doesNotMatch(timePareto.html,/NaN|Infinity|undefined|<script/i);
 assert.deepEqual(timePareto.frontier.map(p=>p.row.model),['gpt-6-luna','gpt-6.2-astra','gemini-4-neon']);
});

test('shared standings HTML includes trio bars, cost & time Pareto charts, reference-price note, matrix, and clean localization without leaks',()=>{
 const qs=[q('a'),q('b')];
 const rows=[
  run('a','gpt-6-luna','0.45',{effort:'medium',provider:'secret-openai',durationSeconds:120,totalTokens:500000,costUSD:0.014,costBasis:'host-session-estimate'}),
  run('b','gpt-6-luna','0.55',{effort:'medium',provider:'secret-openai',durationSeconds:160,totalTokens:600000,costUSD:0.016,costBasis:'host-session-estimate'}),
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
  // Trio bar cards + both Cost Pareto and Time Pareto SVGs + comparison matrix present; no Token Pareto.
  assert.match(html,/class="aa-trio"/);
  assert.equal((html.match(/class="aa-svg aa-scatter-svg"/g)||[]).length,2,'both cost and time Pareto scatter charts rendered');
  assert.doesNotMatch(html,/Token 预算|token budget/i);
  assert.match(html,/class="aa-pareto-line"/);
  assert.match(html,/class="matrix"/);
  assert.match(html,/\$0\.030/);
  assert.match(html,/\$1\.80/);
  assert.match(html,/\$5\.40/);
  assert.match(html,/\$8\.20/);
  assert.match(html,locale==='zh-CN'?/官方公开 API 牌价折算等价 USD/:/official public API rates/);
  if(locale!=='zh-CN')assert.doesNotMatch(html,/[\u3400-\u9fff]/,`Chinese leaked in ${locale} report`);
 }
});
