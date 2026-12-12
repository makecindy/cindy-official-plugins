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
  for(const id of ['#bank-description','#view-bank','#missing-only','#launch-mode-missing','#launch-mode-all','#launch-savings','#start','#launch-hint']){
   const el=$(id);
   assert.doesNotMatch((el.textContent||'')+(el.innerHTML||'')+(el.title||''),/[\u3400-\u9fff]/,id);
  }
  ctx.__sel.set('default',ctx.__missingOnly);
  ctx.summary();
  assert.equal($('#start').textContent,'Fill missing');
  assert.match($('#launch-savings').textContent,/Skipping 1 already graded/);
  for(const id of ['#launch-mode-missing','#launch-mode-all','#launch-savings','#start','#launch-hint']){
   const el=$(id);
   assert.doesNotMatch((el.textContent||'')+(el.innerHTML||'')+(el.title||''),/[\u3400-\u9fff]/,id+' (missingOnly)');
  }
 });

 test('launch dock mode bar reports exact savings, switches button label, and handles full coverage',()=>{
  const qs=['q1','q2','q3'].map(id=>({key:id+'@v1',questionId:id,title:id,revision:'v1',sourceKey:'s'}));
  const cfg={model:'m',harness:'codex',effort:'high',provider:'p'};
  const runs=[{...qs[0],...cfg,runId:'r1',status:'graded',scoreExact:'1',permissionMode:'auto'}];
  const {ctx,$}=loadSelectionHelpers({state:{banks:[{id:'default',questions:qs}],runs},configs:[cfg],permission:'auto'});
  ctx.summary();
  assert.equal($('#launch-mode-bar').hidden,false);
  assert.equal($('#launch-mode-missing').getAttribute('aria-pressed'),'false');
  assert.equal($('#launch-mode-all').getAttribute('aria-pressed'),'true');
  assert.match($('#launch-mode-missing').textContent,/2 次/);
  assert.match($('#launch-mode-all').textContent,/3 次/);
  assert.match($('#launch-savings').textContent,/含 1 份已有成绩/);
  assert.equal($('#start').textContent,'开始测试');

  ctx.__sel.set('default',ctx.__missingOnly);
  ctx.summary();
  assert.equal($('#launch-mode-missing').getAttribute('aria-pressed'),'true');
  assert.equal($('#launch-mode-all').getAttribute('aria-pressed'),'false');
  assert.match($('#launch-savings').textContent,/已跳过 1 份已有成绩/);
  assert.equal($('#start').textContent,'补测缺失');

  // Manually selecting only the 2 ungraded questions should not claim overlap savings.
  ctx.__sel.set('default',new Set(['q2@v1','q3@v1']));
  ctx.summary();
  assert.match($('#launch-savings').textContent,/已自选 2 \/ 3 道题/);

  // Fully graded bank disables Start in missing-only mode with clear guidance.
  runs.push({...qs[1],...cfg,runId:'r2',status:'graded',scoreExact:'1',permissionMode:'auto'},{...qs[2],...cfg,runId:'r3',status:'graded',scoreExact:'1',permissionMode:'auto'});
  ctx.__sel.set('default',ctx.__missingOnly);
  ctx.summary();
  assert.equal($('#start').disabled,true);
  assert.match($('#launch-hint').textContent,/已全部测齐/);
 });

 test('coverage cockpit, effort pills, and one-click topup loader with undo stay consistent',()=>{
  const code=fs.readFileSync(path.join(__dirname,'../view.js'),'utf8');
  const start=code.indexOf('const selectedQuestionsByBank=new Map();');
  const end=code.indexOf('function emptyState(){');
  const snippet=code.slice(start,end);
  const elements=new Map();
  const makeEl=id=>({id,attrs:{},textContent:'',innerHTML:'',hidden:false,disabled:false,title:'',value:'',className:'',style:{},classList:{toggle(c,v){this[c]=!!v;}},setAttribute(k,v){this.attrs[k]=String(v);},getAttribute(k){return this.attrs[k];}});
  const $=id=>{if(!elements.has(id))elements.set(id,makeEl(id));return elements.get(id);};
  const qs=['q1','q2','q3'].map(id=>({key:id+'@v1',questionId:id,title:id,revision:'v1',sourceKey:'s'}));
  const modelA={model:'gpt-6-luna',label:'GPT-6 Luna',harness:'codex',provider:'openai',providerLabel:'OpenAI',efforts:['low','medium','high','xhigh'],defaultEffort:'high',fast:true};
  const modelB={model:'claude-opus-5-5',label:'Claude Opus 5.5',harness:'claude-code',provider:'anthropic',providerLabel:'Anthropic',efforts:['medium','high'],defaultEffort:'high'};
  const runs=[
   {...qs[0],model:'gpt-6-luna',harness:'codex',provider:'openai',effort:'high',permissionMode:'bypassPermissions',runId:'r1',status:'graded',scoreExact:'1'},
   {...qs[1],model:'gpt-6-luna',harness:'codex',provider:'openai',effort:'high',permissionMode:'bypassPermissions',runId:'r2',status:'graded',scoreExact:'0.5'},
   {...qs[0],model:'claude-opus-5-5',harness:'claude-code',provider:'anthropic',effort:'high',permissionMode:'bypassPermissions',runId:'r3',status:'graded',scoreExact:'1'},
   {...qs[1],model:'claude-opus-5-5',harness:'claude-code',provider:'anthropic',effort:'high',permissionMode:'bypassPermissions',runId:'r4',status:'graded',scoreExact:'1'},
   {...qs[2],model:'claude-opus-5-5',harness:'claude-code',provider:'anthropic',effort:'high',permissionMode:'bypassPermissions',runId:'r5',status:'graded',scoreExact:'1'},
  ];
  let lastNotice=null,renderCount=0,switchedTab=null;
  const pickKey=x=>JSON.stringify([x.provider,x.harness,x.model,x.agentDeviceId||'']);
  const ctx={
   $,EvalStandings,
   document:{querySelector:()=>null},
   localStorage:{setItem(){}},
   PERMISSION_KEY:'eval-permission',
   state:{banks:[{id:'default',name:'Default',questions:qs}],models:[modelA,modelB],runs,permissionModes:['auto','bypassPermissions']},
   bankId:'default',
   permissionChoice:'auto',
   picks:[{model:modelB.model,harness:modelB.harness,provider:modelB.provider,efforts:new Set(['medium']),fast:false}],
   busy:false,modelsLoaded:true,highlightKey:null,
   esc:x=>String(x??''),
   tr:(t,p)=>translate('zh-CN',t,p),
   pickKey,
   bank:()=>ctx.state.banks.find(b=>b.id===ctx.bankId),
   catalogRow:p=>ctx.state.models.find(m=>m.model===p.model&&m.harness===p.harness&&m.provider===p.provider&&(m.agentDeviceId||'')===(p.agentDeviceId||'')),
   connectableCatalogRow(r){
    if(!r)return null;
    const exact=ctx.catalogRow(r);
    if(exact&&(!r.effort||exact.efforts.includes(r.effort)))return exact;
    if(Array.isArray(r.agentDeviceIds)){
     for(const dev of r.agentDeviceIds){
      const cand=ctx.catalogRow({...r,agentDeviceId:dev==='local'?undefined:dev});
      if(cand&&(!r.effort||cand.efforts.includes(r.effort)))return cand;
     }
    }
    return ctx.state.models.find(m=>m.model===r.model&&m.harness===r.harness&&m.provider===r.provider&&(!r.effort||m.efforts.includes(r.effort)))||exact||ctx.state.models.find(m=>m.model===r.model&&m.harness===r.harness&&m.provider===r.provider)||null;
   },
   defaultEffort:m=>m.defaultEffort||m.efforts[0],
   validEfforts:(p,m)=>m.efforts.filter(e=>p.efforts.has(e)),
   configs:()=>ctx.picks.flatMap(p=>{const m=ctx.catalogRow(p);return m?ctx.validEfforts(p,m).map(effort=>({model:p.model,harness:p.harness,provider:p.provider,effort,...(p.fast?{fast:p.fast}:{})})):[];}),
   permissionModes:()=>ctx.state.permissionModes,
   chosenPermission:()=>ctx.permissionModes().includes(ctx.permissionChoice)?ctx.permissionChoice:'auto',
   permissionLabel:m=>m==='bypassPermissions'?'完全权限':'Auto 审批',
   modelPicker:()=>'catalog',
   savePicks(){},
   renderModels(){renderCount++;ctx.summary();},
   tab(id){switchedTab=id;},
   notify(text,opts){lastNotice={text,opts};},
  };
  vm.runInNewContext(snippet+';this.__sel=selectedQuestionsByBank;this.__missingOnly=missingOnly;',ctx);
  // Runs are in bypassPermissions while UI defaults to auto -> cockpit detects dominant bypassPermissions runs cleanly.
  const ov=ctx.bankCoverageOverview();
  assert.equal(ov.effectivePerm,'bypassPermissions');
  assert.equal(ov.permMismatch,true);
  assert.equal(ov.incompleteConnectable.length,1);
  assert.equal(ov.totalMissingPairs,1);
  ctx.renderCoverageCockpit();
  assert.equal($('#coverage-cockpit').hidden,false);
  assert.match($('#load-incomplete').textContent,/一键载入待补配置 \(1 组 · 1 次\)/);

  // Loading incomplete configs switches permissionMode, activates missingOnly, replaces picks, and offers Undo.
  ctx.loadConfigsForTopup(ctx.bank(),ov.incompleteConnectable.map(x=>({m:x.m,effort:x.row.effort,fast:x.fast})),{switchTab:true,permissionMode:ov.effectivePerm});
  assert.equal(switchedTab,'tab-run');
  assert.equal(ctx.permissionChoice,'bypassPermissions');
  assert.equal(ctx.picks.length,1);
  assert.equal(ctx.picks[0].model,'gpt-6-luna');
  assert.equal(ctx.__sel.get('default'),ctx.__missingOnly);
  assert.match($('#summary').innerHTML,/<b>1<\/b>/);
  assert.equal(typeof lastNotice?.opts?.onAction,'function');

  // pickRow shows 2/3 pill ONLY on tested effort (high), leaves untested effort (xhigh) clean, and never reuses .badge.
  const rowHtml=ctx.pickRow(ctx.picks[0],0,ctx.bankStandingsMap());
  assert.match(rowHtml,/data-value="high"[^>]*>.*<span class="effort-cov is-part">2\/3<\/span>/);
  assert.doesNotMatch(rowHtml,/data-value="xhigh"[^>]*>.*effort-cov/);
  assert.equal((rowHtml.match(/class="badge"/g)||[]).length,1);
  assert.match(rowHtml,/class="pick-cov is-part">缺 1 份/);

  // Clicking Undo restores previous picks, permissionChoice, and question selection.
  lastNotice.opts.onAction();
  assert.equal(ctx.permissionChoice,'auto');
  assert.equal(ctx.picks[0].model,'claude-opus-5-5');
  assert.equal(ctx.__sel.has('default'),false);
  assert.ok(renderCount>=2);
 });

 test('cross-device topup falls back to another connected machine and renders multi-device route badge cleanly',()=>{
  const code=fs.readFileSync(path.join(__dirname,'../view.js'),'utf8');
  const fnStart=code.indexOf('const catalogRow=');
  const fnEnd=code.indexOf('const defaultEffort=');
  const start=code.indexOf('const selectedQuestionsByBank=new Map();');
  const end=code.indexOf('function emptyState(){');
  const snippet=code.slice(fnStart,fnEnd)+'\n'+code.slice(start,end);
  const elements=new Map();
  const makeEl=id=>({id,attrs:{},textContent:'',innerHTML:'',hidden:false,disabled:false,title:'',value:'',className:'',style:{},classList:{toggle(c,v){this[c]=!!v;}},setAttribute(k,v){this.attrs[k]=String(v);},getAttribute(k){return this.attrs[k];}});
  const $=id=>{if(!elements.has(id))elements.set(id,makeEl(id));return elements.get(id);};
  const qs=['q1','q2'].map(id=>({key:id+'@v1',questionId:id,title:id,revision:'v1',sourceKey:'s'}));
  const studioCarbon={model:'gemini-4-carbon',label:'Gemini 4 Carbon',harness:'acp',provider:'acp-plugin:_root__cindy-antigravity-acp:agy',providerLabel:'Google Gemini',harnessName:'Google Gemini',agentDeviceId:'mac-studio',locationName:'Mac Studio',efforts:['low','medium','high'],defaultEffort:'medium'};
  // q1 ran on offline mac-mini; only mac-studio is currently connected.
  const runs=[
   {...qs[0],model:'gemini-4-carbon',harness:'acp',provider:'acp-plugin:_root__cindy-antigravity-acp:agy',effort:'high',agentDeviceId:'mac-mini',runId:'r-mini',status:'graded',scoreExact:'1',gradedAt:'2026-01-01'},
  ];
  const pickKey=x=>JSON.stringify([x.provider,x.harness,x.model,x.agentDeviceId||'']);
  const ctx={
   $,EvalStandings,
   document:{querySelector:()=>null},
   localStorage:{setItem(){}},
   PERMISSION_KEY:'eval-permission',
   state:{banks:[{id:'default',name:'Default',questions:qs}],models:[studioCarbon],runs,permissionModes:['auto']},
   bankId:'default',
   permissionChoice:'auto',
   picks:[{model:studioCarbon.model,harness:studioCarbon.harness,provider:studioCarbon.provider,agentDeviceId:studioCarbon.agentDeviceId,efforts:new Set(['high']),fast:false}],
   busy:false,modelsLoaded:true,highlightKey:null,
   esc:x=>String(x??''),
   tr:(t,p)=>translate('zh-CN',t,p),
   pickKey,
   bank:()=>ctx.state.banks.find(b=>b.id===ctx.bankId),
   defaultEffort:m=>m.defaultEffort||m.efforts[0],
   validEfforts:(p,m)=>m.efforts.filter(e=>p.efforts.has(e)),
   configs:()=>ctx.picks.flatMap(p=>{const m=ctx.catalogRow(p);return m?ctx.validEfforts(p,m).map(effort=>({model:p.model,harness:p.harness,provider:p.provider,effort,...(p.agentDeviceId?{agentDeviceId:p.agentDeviceId}:{})})):[];}),
   permissionModes:()=>ctx.state.permissionModes,
   chosenPermission:()=>'auto',
   permissionLabel:()=>'Auto 审批',
   modelPicker:()=>'catalog',
   savePicks(){},
   renderModels(){ctx.summary();},
   tab(){},
   notify(){},
  };
  vm.runInNewContext(snippet+';this.catalogRow=catalogRow;',ctx);
  // Coverage on mac-studio sees the q1 score from mac-mini and only flags q2 as missing.
  const cov=ctx.questionCoverage();
  assert.deepEqual([...cov.missingKeys],['q2@v1']);
  const ov=ctx.bankCoverageOverview();
  assert.equal(ov.incompleteConnectable.length,1);
  assert.equal(ov.incompleteConnectable[0].m.agentDeviceId,'mac-studio');
  assert.equal(ov.alreadyLoadedExact,true);

  // Duplicate effort across two connected machines is not treated as exact topup readiness.
  ctx.state.models.push({...studioCarbon,agentDeviceId:'mac-mini',locationName:'Mac mini'});
  ctx.picks.push({model:studioCarbon.model,harness:studioCarbon.harness,provider:studioCarbon.provider,agentDeviceId:'mac-mini',efforts:new Set(['high']),fast:false});
  assert.equal(ctx.bankCoverageOverview().alreadyLoadedExact,false);
  ctx.picks.pop();
  ctx.state.models.pop();

  // A pick that still points at the offline machine cannot run, so it is neither "ready" nor counted as already loaded.
  const onlinePick=ctx.picks.pop();
  ctx.picks.push({model:studioCarbon.model,harness:studioCarbon.harness,provider:studioCarbon.provider,agentDeviceId:'mac-mini',efforts:new Set(['high']),fast:false});
  const offlineOv=ctx.bankCoverageOverview();
  assert.equal(offlineOv.alreadyLoadedExact,false);
  assert.equal(offlineOv.alreadyIncludesAll,false);
  ctx.picks.pop();
  ctx.picks.push(onlinePick);

  // Fallback devices must offer the same speed mode; never downgrade a Fast row into normal mode.
  const fastRow={model:studioCarbon.model,harness:studioCarbon.harness,provider:studioCarbon.provider,effort:'high',agentDeviceId:'mac-mini',agentDeviceIds:['mac-mini'],fast:true};
  assert.equal(ctx.connectableCatalogRow(fastRow),null);
  ctx.state.models.push({...studioCarbon,agentDeviceId:'mac-fast',fast:true});
  assert.equal(ctx.connectableCatalogRow(fastRow).agentDeviceId,'mac-fast');
  ctx.state.models.pop();

  // Multi-device route badge renders cleanly in zh-CN and en without leaking Chinese in English mode.
  const zhBadge=ctx.routeBadgeHtml({provider:studioCarbon.provider,agentDeviceId:'mac-studio',agentDeviceIds:['mac-studio','local']});
  assert.match(zhBadge,/Mac Studio \+ 本机/);
  assert.match(zhBadge,/跨多台设备合并成绩：Mac Studio \+ 本机/);
  ctx.tr=(t,p)=>translate('en',t,p);
  const enBadge=ctx.routeBadgeHtml({provider:studioCarbon.provider,agentDeviceId:'mac-studio',agentDeviceIds:['mac-studio','local']});
  assert.match(enBadge,/Mac Studio \+ This computer/);
  assert.match(enBadge,/Merged across multiple devices: Mac Studio \+ This computer/);
  assert.doesNotMatch(enBadge,/[\u3400-\u9fff、]/);
 });
