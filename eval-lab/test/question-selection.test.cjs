const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const EvalStandings=require('../standings.js');
const {translate}=require('../i18n.js');

function loadSelectionHelpers(initial){
 const code=fs.readFileSync(path.join(__dirname,'../view.js'),'utf8');
 const start=code.indexOf('const selectedQuestionsByBank=new Map();');
 const end=code.indexOf('\n// Display only:');
 const snippet=code.slice(start,end);
 const elements=new Map();
 const $=id=>{
  if(!elements.has(id))elements.set(id,{id,attrs:{},textContent:'',innerHTML:'',hidden:false,disabled:false,title:'',setAttribute(k,v){this.attrs[k]=String(v);},getAttribute(k){return this.attrs[k];}});
  return elements.get(id);
 };
 const ctx={
  $,EvalStandings,
  state:initial.state,
  picks:initial.picks||[],
  busy:false,
  ICON:{check:'[v]'},
  esc:x=>String(x??''),
  tr:(t,p)=>translate(initial.locale||'zh-CN',t,p),
  bank:()=>ctx.state.banks[0],
  configs:()=>initial.configs||[],
  catalogRow:p=>initial.catalogRow?initial.catalogRow(p):null,
  validEfforts:()=>['high'],
  permissionModes:()=>initial.permissionModes||['auto','bypassPermissions'],
  chosenPermission:()=>initial.permission||'bypassPermissions',
  permissionLabel:m=>m==='bypassPermissions'?'完全权限':'Auto 审批',
 };
 vm.runInNewContext(snippet+';this.__sel=selectedQuestionsByBank;this.__missingOnly=missingOnly;',ctx);
 return {ctx,elements,$};
}

test('questionCoverage detects unchanged v2 scores on v3 bank and computes exact missing subset',()=>{
 const qs=[
  {key:'perf-jsonl-hotpaths@v2',questionId:'perf-jsonl-hotpaths',title:'JSONL',revision:'v2',releaseHash:'r-jsonl-v2',distributionHash:'r-jsonl-v2',sourceKeys:[]},
  {key:'opt-cshare-compression@v2',questionId:'opt-cshare-compression',title:'CShare',revision:'v2',releaseHash:'r-cshare-v2',distributionHash:'r-cshare-v2',sourceKeys:['src-cshare']},
  {key:'opt-routing-cost-sim@v1',questionId:'opt-routing-cost-sim',title:'Routing',revision:'v1',releaseHash:'r-route-v1',distributionHash:'r-route-v1',sourceKeys:[]},
 ];
 const runs=[
  {runId:'r1',sourceKey:'src-cshare',questionId:'opt-cshare-compression',revision:'v2',releaseHash:'r-cshare-v2',distributionHash:'r-cshare-v2',model:'claude-opus-5-5',harness:'claude-code',effort:'medium',provider:'anthropic',permissionMode:'bypassPermissions',status:'graded',scoreExact:'0.80'},
 ];
 const cfg={model:'claude-opus-5-5',harness:'claude-code',effort:'medium',provider:'anthropic'};
 const {ctx,$}=loadSelectionHelpers({
  state:{banks:[{id:'default',description:'跨平台',questions:qs}],runs},
  configs:[cfg],
  permission:'bypassPermissions',
 });
 const cov=ctx.questionCoverage();
 assert.deepEqual(Array.from(cov.missingKeys),['perf-jsonl-hotpaths@v2','opt-routing-cost-sim@v1']);
 assert.equal(cov.byKey.get('opt-cshare-compression@v2').missing,0);
 assert.equal(cov.byKey.get('perf-jsonl-hotpaths@v2').missing,1);

 ctx.summary();
 assert.equal($('#missing-only').hidden,false);
 assert.equal($('#missing-only').getAttribute('aria-pressed'),'false');
 assert.match($('#missing-only').innerHTML,/仅补测缺失 \(2\)/);
 assert.equal($('#bank-description').textContent,'3 道题 · 跨平台');

 ctx.__sel.set('default',ctx.__missingOnly);
 ctx.summary();
 assert.equal(ctx.selectedBankQuestions().length,2);
 assert.equal($('#missing-only').getAttribute('aria-pressed'),'true');
 assert.equal($('#bank-description').textContent,'已选 2 / 3 道题 · 跨平台');
 assert.equal($('#view-bank').textContent,'选择题目 (2/3) ↗');
 assert.match($('#summary').innerHTML,/<b>2<\/b>/);

 // Switching permission mode to Auto (no Auto runs yet) hides missing-only because all 3 are missing.
 const {ctx:autoCtx,$:$auto}=loadSelectionHelpers({
  state:{banks:[{id:'default',description:'跨平台',questions:qs}],runs},
  configs:[cfg],
  permission:'auto',
 });
 autoCtx.summary();
 assert.equal($auto('#missing-only').hidden,true);
});

test('missing-only schedules configuration × question gaps even when every question is partially covered',()=>{
 const qs=['a','b'].map(questionId=>({key:questionId+'@v1',questionId,title:questionId,revision:'v1',sourceKey:'source'}));
 const first={model:'m',harness:'codex',effort:'high',provider:'p'};
 const second={...first,effort:'low'};
 const runs=[{...qs[0],...first,runId:'a',status:'graded',scoreExact:'0',permissionMode:'auto'}, {...qs[1],...second,runId:'b',status:'graded',scoreExact:'1',permissionMode:'auto'}];
 const {ctx,$}=loadSelectionHelpers({state:{banks:[{id:'default',questions:qs}],runs},configs:[first,second],permission:'auto'});
 ctx.summary();
 assert.equal($('#missing-only').hidden,false);
 ctx.__sel.set('default',ctx.__missingOnly);
 const selection=ctx.launchSelection();
 assert.deepEqual(Array.from(selection.questions),['a@v1','b@v1']);
 assert.deepEqual(Array.from(selection.configurationIndexes,indexes=>Array.from(indexes)),[[1],[0]]);
 ctx.summary();
 assert.match($('#summary').innerHTML,/<b>2<\/b>/);
 runs.push({...runs[0],...second,runId:'c'}, {...runs[1],...first,runId:'d'});
 ctx.summary();
 assert.equal($('#start').disabled,true);
 ctx.__sel.set('default',new Set(['a@v1']));
 ctx.summary();
 assert.equal(ctx.launchSelection().configurationIndexes,null);
 assert.equal($('#start').disabled,false);
});

test('question selection English translations leave no Chinese characters',()=>{
 const qs=[
  {key:'a@v1',questionId:'a',title:'A',revision:'v1',releaseHash:'ra',distributionHash:'ra',sourceKeys:['sa']},
  {key:'b@v2',questionId:'b',title:'B',revision:'v2',releaseHash:'rb',distributionHash:'rb',sourceKeys:[]},
 ];
 const runs=[{runId:'r1',sourceKey:'sa',questionId:'a',revision:'v1',releaseHash:'ra',distributionHash:'ra',model:'m',harness:'codex',effort:'high',provider:'p',permissionMode:'auto',status:'graded',scoreExact:'1'}];
 const {ctx,$}=loadSelectionHelpers({
  locale:'en',
  state:{banks:[{id:'default',description:'跨平台，数值优化与根因修复，独立验收',questions:qs}],runs},
  configs:[{model:'m',harness:'codex',effort:'high',provider:'p'}],
  permission:'auto',
 });
 ctx.__sel.set('default',new Set(['b@v2']));
 ctx.summary();
 for(const id of ['#bank-description','#view-bank','#missing-only']){
  const el=$(id);
  assert.doesNotMatch((el.textContent||'')+(el.innerHTML||'')+(el.title||''),/[\u3400-\u9fff]/,id);
 }
});
