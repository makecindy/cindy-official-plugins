const {test}=require('node:test'),assert=require('node:assert/strict');
const {aggregate,configTags}=require('../standings.js');const report=require('../lib/standings-report.cjs');
const q=id=>({questionId:id,title:id,revision:'v1',releaseHash:'release',distributionHash:'content'});
const r=(id,score,at,extra={})=>({...q(id),runId:id+at,model:'Luna',harness:'codex',provider:'openai',effort:'medium',status:'graded',scoreExact:String(score),gradedAt:at,...extra});
test('latest valid retest fills a bank across batches; blocked result never replaces valid',()=>{
 const rows=[r('a','1/2','2026-01-01',{durationSeconds:12}),r('a','1','2026-01-02',{durationSeconds:20}),r('a',null,'2026-01-03',{status:'environment_invalid'}),r('b','1/4','2026-01-04',{durationSeconds:30})];
 const [g]=aggregate(rows,[q('a'),q('b')]);assert.equal(g.total,1.25);assert.equal(g.complete,true);assert.equal(g.details[0].recentBlocked,true);assert.equal(g.runIds.length,2);assert.equal(g.totalDurationSeconds,50);assert.equal(g.details[0].durationSeconds,20);assert.equal(g.details[1].durationSeconds,30);
});
test('average uses question means, not attempt-weighted average; exact versions and configurations isolated',()=>{
 const rows=[r('a','0','2026-01-01'),r('a','1','2026-01-02'),r('b','1','2026-01-03'),r('a','1','2026-01-04',{distributionHash:'other'}),r('a','1','2026-01-05',{effort:'high'})];
 const gs=aggregate(rows,[q('a'),q('b')],'average');assert.equal(gs[0].total,1.5);assert.equal(gs[0].complete,true);assert.equal(gs[1].answered,1);assert.equal(gs[1].complete,false);assert.equal(gs[0].costUSD,null);
});
test('ungraded and unresolved banks cannot create complete scores; sharing uses same aggregation and escapes content',()=>{
 assert.equal(aggregate([r('a',null,'2026-01-01',{scoreExact:null})],[q('a')])[0].complete,false);
 assert.equal(aggregate([r('a','1','2026-01-01')],[{...q('a'),unresolved:true}]).length,0);
 const rows=[r('a','1/2','2026-01-01',{model:'<script>bad</script>'})];
 const html=report(rows,{title:'<img>',mode:'latest',questions:[q('a'),q('b')]});assert.match(html,/0.50/);assert.match(html,/待补测/);assert.ok(!html.includes('<script>'));assert.match(html,/&lt;img&gt;/);
});

test('shared standings uses report-local provider labels in totals and details',()=>{
 const rows=[r('a',1,1,{provider:'private-account-a',costUSD:1}),r('a',0,2,{provider:'private-account-b',costUSD:2})];
 for(const locale of ['zh-CN','en','ja','ko']){
  const html=report(rows,{title:'Bank',mode:'latest',questions:[q('a')],locale});
  const label=locale==='zh-CN'?'来源':'Source';
  for(const n of [1,2])assert.equal(html.split(label+' '+n).length-1,2);
  assert.ok(!html.includes('private-account'));assert.match(html,/\$1.00/);assert.match(html,/\$2.00/);
 }
});
test('Fast and pinned permission rank as separate configurations; older records keep their own row',()=>{
 const rows=[r('a','1','2026-01-01'),r('a','1/2','2026-01-02',{permissionMode:'auto'}),r('a','0','2026-01-03',{permissionMode:'bypassPermissions'}),r('a','1/4','2026-01-04',{permissionMode:'bypassPermissions',fast:true})];
 const gs=aggregate(rows,[q('a')]);
 assert.deepEqual(gs.map(g=>[g.permissionMode??null,g.fast===true,g.total]),[[null,false,1],['auto',false,0.5],['bypassPermissions',true,0.25],['bypassPermissions',false,0]]);
 assert.deepEqual(configTags(gs[2]),['Fast','完全权限']);assert.deepEqual(configTags(gs[0]),[]);
 const html=report(rows,{questions:[q('a')],mode:'latest',title:'T',locale:'en'});assert.match(html,/Full access/);assert.match(html,/Auto approval/);
});
test('same model/harness/provider merges across devices while Ultrafast and distinct providers rank separately without leaking agentDeviceId',()=>{
 const rows=[
  r('a','1','2026-01-01',{provider:'anthropic',agentDeviceId:'dev-mac-mini'}),
  r('b','3/4','2026-01-02',{provider:'anthropic',agentDeviceId:'share:secret-share-99'}),
  r('a','1/2','2026-01-03',{provider:'anthropic',agentDeviceId:'dev-remote-42',fast:'ultrafast'}),
  r('a','1/4','2026-01-04',{provider:'private-other-provider',agentDeviceId:'dev-mac-mini'}),
 ];
 const gs=aggregate(rows,[q('a'),q('b')]);
 assert.equal(gs.length,3);
 assert.equal(gs[0].complete,true);
 assert.equal(gs[0].total,1.75);
 assert.equal(gs[0].agentDeviceId,'share:secret-share-99');
 assert.deepEqual(gs[0].agentDeviceIds,['share:secret-share-99','dev-mac-mini']);
 const ultra=gs.find(g=>g.fast==='ultrafast');
 assert.ok(ultra);
 assert.equal(ultra.agentDeviceId,'dev-remote-42');
 assert.equal(ultra.agentDeviceIds,undefined);
 assert.deepEqual(configTags(ultra),['Ultrafast']);
 const otherProv=gs.find(g=>g.provider==='private-other-provider');
 assert.ok(otherProv);
 assert.equal(otherProv.agentDeviceId,'dev-mac-mini');
 const {report:detailReport,totals}=require('../lib/core.cjs');
 const ts=totals(rows.slice(0,2));
 assert.equal(ts.length,1);
 assert.equal(ts[0].complete,true);
 assert.equal(ts[0].total,'7/4');
 assert.deepEqual(ts[0].agentDeviceIds,['share:secret-share-99','dev-mac-mini']);
 for(const html of [
  report(rows,{questions:[q('a'),q('b')],mode:'latest',title:'Bank',locale:'zh-CN'}),
  report(rows,{questions:[q('a'),q('b')],mode:'latest',title:'Bank',locale:'en'}),
  detailReport(rows,'zh-CN'),
  detailReport(rows,'en'),
 ]){
  assert.doesNotMatch(html,/secret-share-99|dev-remote-42|dev-mac-mini|share:/);
  assert.match(html,/Ultrafast/);
  assert.match(html,/来源 1|Source 1/);
  assert.match(html,/来源 2|Source 2/);
  assert.doesNotMatch(html,/来源 3|Source 3/);
 }
 // Retesting the same question on a new device replaces provenance in latest mode, while average keeps both.
 const retest=[
  r('a','1/2','2026-01-01',{provider:'anthropic',agentDeviceId:'dev-mac-mini'}),
  r('a','1','2026-01-02',{provider:'anthropic'}),
 ];
 const [latestRow]=aggregate(retest,[q('a')],'latest');
 assert.equal(latestRow.total,1);
 assert.equal(latestRow.agentDeviceId,undefined);
 assert.equal(latestRow.agentDeviceIds,undefined);
 const [avgRow]=aggregate(retest,[q('a')],'average');
 assert.equal(avgRow.total,0.75);
 assert.equal(avgRow.agentDeviceId,undefined);
 assert.deepEqual(avgRow.agentDeviceIds,['local','dev-mac-mini']);
});
test('zero tokens remain unknown, executedEffort displays without splitting configKey, and app-restart interruptions surface in exports',()=>{
 const {publicResult,formatTokens,report:detailReport}=require('../lib/core.cjs');
 assert.equal(formatTokens(0),null);
 assert.equal(publicResult({...r('a','1','2026-01-01'),totalTokens:0,executedEffort:'high',interrupted:true,interruptionCount:1,interruptedGapSeconds:420}).totalTokens,null);
 const rows=[
  publicResult({...r('a','1','2026-01-01'),harness:'acp',effort:'default',executedEffort:'high',totalTokens:0,interrupted:true,interruptionCount:1,interruptedGapSeconds:420,durationSeconds:600}),
  publicResult({...r('b','1/2','2026-01-02'),harness:'acp',effort:'default',executedEffort:'high',totalTokens:12000,durationSeconds:90}),
 ];
 const gs=aggregate(rows,[q('a'),q('b')]);
 assert.equal(gs.length,1);
 assert.equal(gs[0].effort,'default');
 assert.deepEqual(gs[0].executedEfforts,['high']);
 assert.equal(gs[0].executedEffort,'high');
 assert.equal(gs[0].totalTokens,null);
 assert.equal(gs[0].interruptedCount,1);
 assert.equal(gs[0].interruptedGapSeconds,420);
 assert.equal(gs[0].details[0].interrupted,true);
 assert.equal(gs[0].details[1].interrupted,false);
 for(const locale of ['zh-CN','en','ja']){
  const html=report(rows,{questions:[q('a'),q('b')],mode:'latest',title:'Bank',locale});
  const det=detailReport(rows,locale);
  assert.match(html,/default → high/);
  assert.match(det,/default → high/);
  assert.match(html,locale==='zh-CN'?/含应用重启中断/:/Includes app-restart downtime/);
  assert.match(det,locale==='zh-CN'?/含应用重启中断/:/Includes app-restart downtime/);
  assert.doesNotMatch(html,/>0</);
  if(locale!=='zh-CN'){assert.doesNotMatch(html,/[\u3400-\u9fff]/);assert.doesNotMatch(det,/[\u3400-\u9fff]/);}
 }
});
