const channel=new BroadcastChannel('eval-lab'),pending=new Map();
function resetPendingDeadline(actionName,ms){for(const [id,p]of pending){if(p.action!==actionName)continue;clearTimeout(p.deadline);p.deadline=setTimeout(()=>{clearInterval(p.timer);pending.delete(id);p.reject(Error('响应尚未到达，请查看任务状态；不要重复启动评测。'));},ms);}}
channel.onmessage=({data:m})=>{if(m?.type==='job-progress'){state.job=m.job;renderJob();return;}if(m?.type==='regrade-progress'){state.regrade=m.regrade;if(m.regrade?.active)resetPendingDeadline('regrade_start',900000);if(typeof renderRegradeBanner==='function')renderRegradeBanner();return;}if(m?.type==='download-progress'){resetPendingDeadline('regrade_start',900000);downloadProgress(m);return;}if(m?.type==='progress'){message(m.message);return;}if(m?.type==='response'&&pending.has(m.id)){const p=pending.get(m.id);clearInterval(p.timer);clearTimeout(p.deadline);pending.delete(m.id);m.ok?p.resolve(m.result):p.reject(Error(m.message));}};
async function rpc(action,args={}){const wake=await fetch('/wake');if(!wake.ok)throw Error('插件未能唤醒');return new Promise((resolve,reject)=>{const id=crypto.randomUUID(),m={type:'request',id,action,args};const send=()=>channel.postMessage(m);const ms=action==='status'?15000:900000;const timer=setInterval(send,700),deadline=setTimeout(()=>{clearInterval(timer);pending.delete(id);reject(Error('响应尚未到达，请查看任务状态；不要重复启动评测。'));},ms);pending.set(id,{action,resolve,reject,timer,deadline});send();});}
const $=s=>document.querySelector(s),tr=(t,params)=>window.evalTranslate?window.evalTranslate(t,params):t;
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let state={banks:[],models:[],runs:[],drafts:[]},bankId='default',busy=false,refreshing=false,modelStamp='',onlineIndex=null,dismissedJobId=null,modelsLoaded=false;
// Configurations to test, kept across visits on this device. Catalog rows are matched by identity, never by list position.
const PICKS_KEY='eval-picks-v1',PERMISSION_KEY='eval-permission',PRESETS_KEY='eval-presets-v1';
const pickKey=x=>JSON.stringify([x.provider,x.harness,x.model,x.agentDeviceId||'']);
let picks=[];try{picks=(JSON.parse(localStorage.getItem(PICKS_KEY)||'[]')||[]).filter(x=>x&&['model','harness','provider'].every(k=>typeof x[k]==='string')).map(x=>({model:x.model,harness:x.harness,provider:x.provider,...(typeof x.agentDeviceId==='string'&&x.agentDeviceId?{agentDeviceId:x.agentDeviceId}:{}),efforts:new Set((Array.isArray(x.efforts)?x.efforts:[]).filter(e=>typeof e==='string')),fast:x.fast==='ultrafast'?'ultrafast':x.fast===true}));}catch{picks=[];}
let presets=[];try{presets=(JSON.parse(localStorage.getItem(PRESETS_KEY)||'[]')||[]).filter(x=>x&&typeof x.id==='string'&&typeof x.name==='string'&&x.name.trim()&&Array.isArray(x.picks)&&x.picks.length);}catch{presets=[];}
let permissionChoice='auto';try{if(localStorage.getItem(PERMISSION_KEY)==='bypassPermissions')permissionChoice='bypassPermissions';}catch{}
function savePicks(){try{localStorage.setItem(PICKS_KEY,JSON.stringify(picks.map(p=>({model:p.model,harness:p.harness,provider:p.provider,...(p.agentDeviceId?{agentDeviceId:p.agentDeviceId}:{}),efforts:[...p.efforts],...(p.fast==='ultrafast'?{fast:'ultrafast'}:p.fast===true?{fast:true}:{})}))))}catch{}}
function savePresets(){try{localStorage.setItem(PRESETS_KEY,JSON.stringify(presets.slice(0,24)));}catch{}}
const catalogRow=p=>state.models.find(m=>m.model===p.model&&m.harness===p.harness&&m.provider===p.provider&&(m.agentDeviceId||'')===(p.agentDeviceId||''));
function connectableCatalogRow(r){
 if(!r)return null;
 // A fallback device must offer the same effort and the same speed mode: speed modes are scored separately, so never downgrade to another set.
 const fastOk=m=>!r.fast||(r.fast==='ultrafast'?m.ultrafast===true:m.fast===true);
 const fits=m=>!!m&&fastOk(m)&&(!r.effort||m.efforts.includes(r.effort));
 const exact=catalogRow(r);
 if(fits(exact))return exact;
 if(Array.isArray(r.agentDeviceIds)){
  for(const dev of r.agentDeviceIds){
   const cand=catalogRow({...r,agentDeviceId:dev==='local'?undefined:dev});
   if(fits(cand))return cand;
  }
 }
 const sameModel=m=>m.model===r.model&&m.harness===r.harness&&m.provider===r.provider;
 return state.models.find(m=>sameModel(m)&&fits(m))||(exact&&fastOk(exact)?exact:null)||state.models.find(m=>sameModel(m)&&fastOk(m))||null;
}
const defaultEffort=m=>m.defaultEffort&&m.efforts.includes(m.defaultEffort)?m.defaultEffort:m.efforts.includes('medium')?'medium':m.efforts[0];
const validEfforts=(p,m)=>m.efforts.filter(e=>p.efforts.has(e));
function message(t){$('#status').textContent=tr(t);$('#launch-status').textContent='';}
function bank(){return state.banks.find(b=>b.id===bankId);}
function configs(){return picks.flatMap(p=>{const m=catalogRow(p);if(!m)return [];const fast=p.fast==='ultrafast'&&m.ultrafast?'ultrafast':p.fast===true&&m.fast?true:false;return validEfforts(p,m).map(effort=>({model:p.model,harness:p.harness,provider:p.provider,effort,...(p.agentDeviceId?{agentDeviceId:p.agentDeviceId}:{}),...(fast?{fast}:{})}));});}
const permissionModes=()=>Array.isArray(state.permissionModes)&&state.permissionModes.length?state.permissionModes:['auto'];
const chosenPermission=()=>permissionModes().includes(permissionChoice)?permissionChoice:'auto';
const permissionLabel=mode=>tr(mode==='bypassPermissions'?'完全权限':'Auto 审批');
const selectedQuestionsByBank=new Map();
const missingOnly=Symbol('missingOnly');
function selectedBankQuestions(b=bank(),coverage){
 const all=b?.questions||[],sel=selectedQuestionsByBank.get(b?.id);
 if(sel===missingOnly){const missing=new Set((coverage||questionCoverage(b)).missingKeys);return all.filter(q=>missing.has(q.key));}
 if(!sel)return all;
 const chosen=all.filter(q=>sel.has(q.key));return chosen.length?chosen:all;
}
function questionCoverage(b=bank()){
 const all=(b?.questions||[]).map(q=>({...q,questionId:q.questionId||q.key.split(':').pop().split('@')[0]}));
 const cfgs=configs();
 if(!all.length||!cfgs.length||typeof EvalStandings==='undefined')return {cfgs,byKey:new Map(),missingKeys:[],hasGraded:false};
 const sources=new Set(all.flatMap(q=>q.sourceKeys||[q.sourceKey]).filter(Boolean));
 const runs=(state.runs||[]).filter(r=>r.sourceKey&&sources.has(r.sourceKey));
 const agg=EvalStandings.aggregate(runs,all,'latest');
 const byConfig=new Map(agg.map(r=>[r.key,r]));
 const perm=permissionModes().length>1?chosenPermission():null;
 const cfgKeys=cfgs.map(c=>EvalStandings.configKey(perm?{...c,permissionMode:perm}:c));
 const byKey=new Map(),missingKeys=[];
 let hasGraded=false;
 for(const q of all){
  const qk=EvalStandings.questionKey(q);
  const missingIndexes=[];
  for(const [index,ck] of cfgKeys.entries()){
   const row=byConfig.get(ck);
   if(row?.details?.find(d=>EvalStandings.questionKey(d.question)===qk)?.score!=null)hasGraded=true;
   else missingIndexes.push(index);
  }
  const missing=missingIndexes.length;
  byKey.set(q.key,{graded:cfgKeys.length-missing,total:cfgKeys.length,missing,missingIndexes});
  if(missing>0)missingKeys.push(q.key);
 }
 return {cfgs,byKey,missingKeys,hasGraded};
}
function launchSelection(b=bank(),coverage=questionCoverage(b)){
 const questions=selectedBankQuestions(b,coverage).map(q=>q.key),configurations=coverage.cfgs;
 const configurationIndexes=selectedQuestionsByBank.get(b?.id)===missingOnly?questions.map(key=>coverage.byKey.get(key).missingIndexes):null;
 return {questions,configurations,configurationIndexes};
}
function summary(){
 const b=bank(),total=b?.questions?.length||0,cov=questionCoverage(b),{questions,configurations,configurationIndexes}=launchSelection(b,cov),n=questions.length,c=configurations.length,missing=picks.some(p=>{const m=catalogRow(p);return m&&!validEfforts(p,m).length;});
 const desc=$('#bank-description');
 if(desc)desc.textContent=b?.error?tr(b.error):(n<total?tr('已选 {selected} / {total} 道题',{selected:n,total}):`${total} ${tr('道题')}`)+' · '+tr(b?.description||'自主查错，独立验收');
 const viewBtn=$('#view-bank');
 if(viewBtn)viewBtn.textContent=n<total?tr('选择题目 ({selected}/{total}) ↗',{selected:n,total}):tr('选择题目 ↗');
 const missBtn=$('#missing-only');
 if(missBtn){
  const mc=cov.missingKeys.length,active=configurationIndexes!==null,show=active||(cov.hasGraded&&mc>0);
  missBtn.hidden=!show;
  missBtn.setAttribute('aria-pressed',String(active));
  missBtn.title=tr('只选当前待测配置尚未有有效成绩的题目');
  if(show)missBtn.innerHTML=`${ICON.check}<span>${esc(tr('仅补测缺失 ({count})',{count:mc}))}</span>`;
 }
 const count=configurationIndexes?configurationIndexes.reduce((sum,indexes)=>sum+indexes.length,0):n*c;
 const participating=configurationIndexes?new Set(configurationIndexes.flat()).size:c;
 const totalPairs=total*c,missingPairs=[...cov.byKey.values()].reduce((s,v)=>s+v.missing,0),skippedPairs=Math.max(0,totalPairs-missingPairs);
 const selectedOverlap=configurationIndexes===null?questions.reduce((s,key)=>{const v=cov.byKey.get(key);return s+(v?v.graded:0);},0):0;
 const modeBar=$('#launch-mode-bar');
 if(modeBar){
  const showMode=configurationIndexes!==null||(cov.hasGraded&&c>0);
  modeBar.hidden=!showMode;
  if(showMode){
   const mBtn=$('#launch-mode-missing'),aBtn=$('#launch-mode-all'),sav=$('#launch-savings');
   if(mBtn){mBtn.setAttribute('aria-pressed',String(configurationIndexes!==null));mBtn.textContent=tr('仅补缺失 ({count} 次)',{count:missingPairs});}
   if(aBtn){aBtn.setAttribute('aria-pressed',String(configurationIndexes===null&&n===total));aBtn.textContent=tr('全部重测 ({count} 次)',{count:totalPairs});}
   if(sav){
    if(configurationIndexes!==null){sav.className='launch-savings is-active';sav.textContent=skippedPairs>0?tr('已跳过 {skipped} 份已有成绩',{skipped:skippedPairs}):'';}
    else if(selectedOverlap>0){sav.className='launch-savings is-warn';sav.textContent=tr('含 {skipped} 份已有成绩 · 切「仅补缺失」可省费用',{skipped:selectedOverlap});}
    else if(n<total){sav.className='launch-savings';sav.textContent=tr('已自选 {selected} / {total} 道题',{selected:n,total});}
    else{sav.className='launch-savings';sav.textContent='';}
   }
  }
 }
 $('#summary').innerHTML=`<b>${count}</b> ${esc(tr('次作答'))}<span class="summary-detail">${esc(`${n} ${tr('道题')}${configurationIndexes?' · ':' × '}${participating} ${tr('组配置')}`+(permissionModes().length>1?' · '+permissionLabel(chosenPermission()):''))}</span>`;$('#models-meta').textContent=picks.length?tr('{models} 个模型 · {configs} 组配置',{models:picks.length,configs:c}):'';$('#start').disabled=busy||['running','stopping'].includes(state.job?.status)||!count||missing;$('#start').textContent=tr(['running','stopping'].includes(state.job?.status)?'评测进行中':busy?'正在准备…':configurationIndexes!==null&&count>0?'补测缺失':'开始测试');$('#start').setAttribute('aria-busy',String(busy));$('#launch-hint').textContent=tr(!c?'请先选择模型和思考强度。':missing?'请为已选模型选择至少一个强度。':configurationIndexes!==null&&!count&&cov.hasGraded?'所选配置在当前题库已全部测齐；可添加新模型、勾选其他思考强度，或切到「全部重测」。':'');
 if(typeof renderCoverageCockpit==='function')renderCoverageCockpit(b);
}
// Display only: every stored or exported value keeps the catalog effort id.
const ENGINE_LABELS={'claude-code':'Claude Code',codex:'Codex',pi:'Pi',acp:'插件引擎'},EFFORT_LABELS={default:'默认',minimal:'最低',low:'低',medium:'中',high:'高',xhigh:'超高',max:'最高',ultra:'极高'},EFFORT_ORDER=Object.keys(EFFORT_LABELS);
const engineLabel=h=>tr(ENGINE_LABELS[h]||h||'');
const harnessLabel=m=>m?.harness==='acp'&&m?.harnessName?m.harnessName:engineLabel(m?.harness);
const cleanProviderId=p=>{if(!p||!String(p).startsWith('acp-plugin:'))return p||'';const parts=String(p).split(':');if(parts.length<3)return p;const pl=parts[1].replace(/^(?:_root__|_ns__[^_]+__)/,''),en=parts.slice(2).join(':');return pl?pl+' / '+en:en;};
const effortLabel=(m,e)=>EFFORT_LABELS[e]?tr(EFFORT_LABELS[e]):(m?.effortNames?.[e]||e);
function displayEffort(m,effort,executed){
 const base=effort?effortLabel(m,effort):'';
 if(!base)return '';
 const list=Array.isArray(executed)?executed:executed?[executed]:[];
 const extra=[...new Set(list.filter(x=>typeof x==='string'&&x&&x!=='default'&&x!==effort))];
 return extra.length?`${base} → ${extra.map(x=>effortLabel(m,x)).join('/')}`:base;
}
const locationLabel=m=>!m?.agentDeviceId?'':m.locationName?tr(m.locationName):tr(m.agentDeviceId.startsWith('share:')?'共享来源':'远程电脑');
function deviceDisplayName(deviceId,provider){
 if(!deviceId||deviceId==='local')return tr('本机');
 const matched=state.models.find(m=>m.agentDeviceId===deviceId&&(!provider||m.provider===provider))||state.models.find(m=>m.agentDeviceId===deviceId);
 return matched?.locationName?tr(matched.locationName):tr(deviceId.startsWith('share:')?'共享来源':'远程电脑');
}
function routeBadgeHtml(item){
 if(Array.isArray(item?.agentDeviceIds)&&item.agentDeviceIds.length>1){
  const labels=[...new Set(item.agentDeviceIds.map(id=>deviceDisplayName(id,item.provider)).filter(Boolean))];
  const isShare=item.agentDeviceIds.some(id=>String(id).startsWith('share:'));
  const text=labels.length<=2?labels.join(' + '):`${labels[0]} +${labels.length-1}`;
  const tip=tr('跨多台设备合并成绩：{names}',{names:labels.join(' + ')});
  return `<span class="route-pill${isShare?' is-share':''}" title="${esc(tip)}">${esc(text)}</span>`;
 }
 if(!item?.agentDeviceId)return '';
 const matched=state.models.find(m=>m.agentDeviceId===item.agentDeviceId&&(!item.provider||m.provider===item.provider))||state.models.find(m=>m.agentDeviceId===item.agentDeviceId);
 const isShare=item.agentDeviceId.startsWith('share:');
 const loc=matched?.locationName?tr(matched.locationName):item.locationName?tr(item.locationName):tr(isShare?'共享来源':'远程电脑');
 const tip=isShare?tr('通过共享来源 {name} 路由调用',{name:loc}):tr('通过远程设备 {name} 路由调用',{name:loc});
 return `<span class="route-pill${isShare?' is-share':''}" title="${esc(tip)}">${esc(loc)}</span>`;
}
function sourceText(m){const prov=m.providerLabel||m.provider,parts=[];if(m.agentDeviceId){const loc=locationLabel(m);if(m.agentDeviceId.startsWith('share:')){parts.push(tr('共享'));if(loc&&prov&&loc.toLowerCase().startsWith(prov.toLowerCase()))parts.push(loc);else{if(loc&&loc!==tr('共享来源'))parts.push(loc);if(prov)parts.push(prov);}}else{if(loc)parts.push(loc);if(prov)parts.push(prov);}}else if(prov)parts.push(prov);const eng=harnessLabel(m);const redundantAcp=m.harness==='acp'&&m.harnessName&&parts.some(p=>p.toLowerCase()===eng.toLowerCase()||p.toLowerCase().startsWith(eng.toLowerCase()+' '));if(eng&&!redundantAcp)parts.push(eng);return parts.join(' · ');}
// First and last word initials keep same-family models apart (GPT-6 Astra → GA, Grok 4.7 → G4).
const monogram=label=>{const w=String(label||'').split(/[\s\-_·/]+/).map(x=>x.match(/[\p{L}\p{N}]/u)?.[0]).filter(Boolean);return (w.length>1?w[0]+w[w.length-1]:w[0]||'?').toUpperCase();};
const ICON={check:'<svg class="i-check" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.4 6.6 11.4 12.5 4.8"/></svg>',bolt:'<svg class="i-bolt" viewBox="0 0 16 16" aria-hidden="true"><path d="M9.2 1.6 3.6 9.1h4l-.8 5.3 5.6-7.5h-4z"/></svg>',close:'<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 4.5l7 7m0-7-7 7"/></svg>',top:'<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 2.8h9M8 13.2V5.8M5.2 8.4 8 5.6l2.8 2.8"/></svg>',compare:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 19.5h14M7.5 16V11M12 16V6M16.5 16v-3"/></svg>'};
// The same model offered by other connected sources (local, shared, or remote); switching keeps the pick's efforts where supported.
const alternatives=m=>state.models.filter(x=>(x.model===m.model||String(x.label).toLowerCase()===String(m.label).toLowerCase())&&(x.visible!==false||pickKey(x)===pickKey(m)));
function addPick(m,{effort,fast}={}){const key=pickKey(m);let p=picks.find(x=>pickKey(x)===key);const isNew=!p;if(!p){p={model:m.model,harness:m.harness,provider:m.provider,...(m.agentDeviceId?{agentDeviceId:m.agentDeviceId}:{}),efforts:new Set(),fast:false};picks.push(p);}const e=effort&&m.efforts.includes(effort)?effort:isNew||!p.efforts.size?defaultEffort(m):null,added=e&&!p.efforts.has(e)?e:null;if(e)p.efforts.add(e);if(fast==='ultrafast'&&m.ultrafast)p.fast='ultrafast';else if(fast===true&&m.fast)p.fast=true;savePicks();highlightKey=key;renderModels();return {isNew,added};}
function bankStandingsMap(b=bank()){
 const all=(b?.questions||[]).map(q=>({...q,questionId:q.questionId||q.key.split(':').pop().split('@')[0]}));
 const perm=permissionModes().length>1?chosenPermission():null;
 if(!all.length||typeof EvalStandings==='undefined')return {all,agg:[],byConfig:new Map(),perm};
 const sources=new Set(all.flatMap(q=>q.sourceKeys||[q.sourceKey]).filter(Boolean));
 const runs=(state.runs||[]).filter(r=>r.sourceKey&&sources.has(r.sourceKey));
 const agg=EvalStandings.aggregate(runs,all,'latest');
 return {all,agg,byConfig:new Map(agg.map(r=>[r.key,r])),perm};
}
function effortCoverage(p,effort,map,permOverride){
 if(!map?.all?.length||typeof EvalStandings==='undefined')return {answered:0,required:0,complete:false,missing:0};
 const fast=p.fast==='ultrafast'?'ultrafast':p.fast===true?true:false;
 const perm=permOverride!==undefined?permOverride:map.perm;
 const cfg={model:p.model,harness:p.harness,provider:p.provider,effort,...(p.agentDeviceId?{agentDeviceId:p.agentDeviceId}:{}),...(fast?{fast}:{}),...(perm?{permissionMode:perm}:{})};
 const row=map.byConfig.get(EvalStandings.configKey(cfg));
 const required=map.all.length,answered=row?.answered||0;
 return {answered,required,complete:Boolean(row?.complete),missing:Math.max(0,required-answered)};
}
function bankCoverageOverview(b=bank(),map=bankStandingsMap(b),{allPermissions=false}={}){
 const modes=permissionModes();
 let effectivePerm=map.perm,permMismatch=false;
 let rows=allPermissions||!map.perm?map.agg:map.agg.filter(r=>r.permissionMode===map.perm);
 if(!allPermissions&&map.perm&&!rows.length&&map.agg.length){
  const byPerm=new Map();
  for(const r of map.agg){
   if(!r.permissionMode||!modes.includes(r.permissionMode))continue;
   if(!byPerm.has(r.permissionMode))byPerm.set(r.permissionMode,{total:0,incomplete:0});
   const st=byPerm.get(r.permissionMode);st.total++;if(!r.complete&&r.answered>0)st.incomplete++;
  }
  const best=[...byPerm.entries()].sort((a,b)=>b[1].incomplete-a[1].incomplete||b[1].total-a[1].total)[0];
  if(best){effectivePerm=best[0];rows=map.agg.filter(r=>r.permissionMode===effectivePerm);permMismatch=effectivePerm!==map.perm;}
 }
 if(allPermissions&&modes.length>1&&rows.some(r=>!r.complete&&r.answered>0)){
  const byPerm=new Map();
  for(const r of rows){
   if(r.complete||!(r.answered>0))continue;
   const pm=r.permissionMode||'';
   if(pm&&!modes.includes(pm))continue;
   const m=connectableCatalogRow(r);if(!m||!m.efforts.includes(r.effort))continue;
   if(!byPerm.has(pm))byPerm.set(pm,{count:0,missing:0});
   const st=byPerm.get(pm);st.count++;st.missing+=Math.max(0,r.required-r.answered);
  }
  const best=[...byPerm.entries()].sort((a,b)=>b[1].missing-a[1].missing||Number(b[0]===chosenPermission())-Number(a[0]===chosenPermission()))[0];
  if(best&&best[0])effectivePerm=best[0];
 }
 const completeRows=rows.filter(r=>r.complete);
 const incompleteRows=rows.filter(r=>!r.complete&&r.answered>0);
 const incompleteAll=incompleteRows.filter(r=>!allPermissions||!effectivePerm||!r.permissionMode||r.permissionMode===effectivePerm);
 const modelIdentity=x=>JSON.stringify([x.provider,x.harness,x.model]);
 const seenFastByModel=new Map(),incompleteConnectable=[];
 for(const r of incompleteAll){
  const m=connectableCatalogRow(r);if(!m||!m.efforts.includes(r.effort))continue;
  const rowFast=r.fast==='ultrafast'?(m.ultrafast?'ultrafast':false):r.fast===true?(m.fast?true:false):false;
  if((r.fast==='ultrafast'&&rowFast!=='ultrafast')||(r.fast===true&&rowFast!==true))continue;
  const mk=modelIdentity(m);
  if(seenFastByModel.has(mk)&&seenFastByModel.get(mk)!==rowFast)continue;
  seenFastByModel.set(mk,rowFast);
  incompleteConnectable.push({row:r,m,fast:rowFast,missing:Math.max(0,r.required-r.answered)});
 }
 const totalMissingPairs=incompleteConnectable.reduce((n,x)=>n+x.missing,0);
 const totalAnswered=rows.reduce((n,r)=>n+r.answered,0),totalSlots=rows.reduce((n,r)=>n+r.required,0);
 const expectedByModel=new Map();
 for(const x of incompleteConnectable){
  const mk=modelIdentity(x.m);
  if(!expectedByModel.has(mk))expectedByModel.set(mk,{fast:x.fast,efforts:new Set()});
  expectedByModel.get(mk).efforts.add(x.row.effort);
 }
 const loadedByModel=new Map();
 let totalPickEfforts=0;
 // Only picks that can still run count as loaded; a pick on an offline device does not satisfy the plan.
 for(const p of picks){
  const cm=catalogRow(p);if(!cm)continue;
  const mk=modelIdentity(p),pf=p.fast==='ultrafast'&&cm.ultrafast?'ultrafast':p.fast===true&&cm.fast?true:false;
  const effs=validEfforts(p,cm);if(!effs.length)continue;
  if(!loadedByModel.has(mk))loadedByModel.set(mk,{fasts:new Set(),efforts:new Set()});
  const st=loadedByModel.get(mk);st.fasts.add(pf);
  for(const e of effs){st.efforts.add(e);totalPickEfforts++;}
 }
 const expectedEffortCount=[...expectedByModel.values()].reduce((n,exp)=>n+exp.efforts.size,0);
 const alreadyLoadedExact=incompleteConnectable.length>0&&!permMismatch&&loadedByModel.size===expectedByModel.size&&totalPickEfforts===expectedEffortCount&&[...loadedByModel.entries()].every(([mk,st])=>{
  const exp=expectedByModel.get(mk);
  return exp&&st.fasts.size===1&&st.fasts.has(exp.fast)&&st.efforts.size===exp.efforts.size&&[...exp.efforts].every(e=>st.efforts.has(e));
 });
 const alreadyIncludesAll=incompleteConnectable.length>0&&!permMismatch&&[...expectedByModel.entries()].every(([mk,exp])=>{
  const st=loadedByModel.get(mk);
  return st&&st.fasts.has(exp.fast)&&[...exp.efforts].every(e=>st.efforts.has(e));
 });
 return {rows,completeRows,incompleteRows,incompleteConnectable,totalMissingPairs,totalAnswered,totalSlots,alreadyLoadedExact,alreadyIncludesAll,totalConfigs:rows.length,effectivePerm,permMismatch,map};
}
function renderCoverageCockpit(b=bank()){
 const box=$('#coverage-cockpit');if(!box)return;
 const ov=bankCoverageOverview(b);
 if(!ov.totalConfigs){box.hidden=true;return;}
 box.hidden=false;
 const pct=ov.totalSlots?Math.round((ov.totalAnswered/ov.totalSlots)*100):0;
 const titleEl=$('#coverage-cockpit-title'),pillEl=$('#coverage-cockpit-pill'),subEl=$('#coverage-cockpit-sub'),fillEl=$('#coverage-track-fill'),loadBtn=$('#load-incomplete'),addBtn=$('#cockpit-add-model');
 if(fillEl){fillEl.style.width=pct+'%';fillEl.className='coverage-track-fill'+(ov.incompleteRows.length?' is-part':' is-done');}
 const permTag=ov.permMismatch&&ov.effectivePerm?' · '+permissionLabel(ov.effectivePerm):'';
 if(ov.incompleteRows.length){
  if(titleEl)titleEl.textContent=tr('当前题库已有 {total} 组配置 · {incomplete} 组待补齐',{total:ov.totalConfigs,incomplete:ov.incompleteRows.length})+permTag;
  if(pillEl){pillEl.className='pill tone-mid';pillEl.textContent=tr('缺 {pairs} 份',{pairs:ov.totalMissingPairs||ov.incompleteRows.reduce((n,r)=>n+(r.required-r.answered),0)});}
  if(subEl)subEl.textContent=ov.completeRows.length?tr('已测齐 {complete} 组 · 一键载入待补配置后仅补跑缺失题目',{complete:ov.completeRows.length}):tr('一键载入待补配置，自动跳过已有成绩，仅补跑缺失题目');
  if(loadBtn){
   loadBtn.hidden=!ov.incompleteConnectable.length;
   const ready=ov.alreadyLoadedExact&&selectedQuestionsByBank.get(b?.id)===missingOnly;
   const includes=ov.alreadyIncludesAll&&!ready&&selectedQuestionsByBank.get(b?.id)===missingOnly;
   loadBtn.textContent=ready?tr('✓ 待补配置已就绪 ({pairs} 次)',{pairs:ov.totalMissingPairs}):includes?tr('仅保留待补配置 ({count} 组 · {pairs} 次)',{count:ov.incompleteConnectable.length,pairs:ov.totalMissingPairs}):tr('一键载入待补配置 ({count} 组 · {pairs} 次)',{count:ov.incompleteConnectable.length,pairs:ov.totalMissingPairs});
   loadBtn.classList.toggle('is-ready',ready);
  }
  if(addBtn)addBtn.hidden=true;
 }else{
  if(titleEl)titleEl.textContent=tr('当前题库 {complete} 组配置已全部测齐',{complete:ov.completeRows.length})+permTag;
  if(pillEl){pillEl.className='pill tone-high';pillEl.textContent='100%';}
  if(subEl)subEl.textContent=tr('添加未测模型，或在模型卡片上勾选新思考强度即可扩展对比');
  if(loadBtn)loadBtn.hidden=true;
  const canAdd=!(modelsLoaded&&!state.models.length&&modelPicker()==='catalog');
  if(addBtn)addBtn.hidden=!canAdd;
 }
}
function loadConfigsForTopup(targetBank,entries,{noticeText,switchTab=false,replace=true,permissionMode}={}){
 if(!targetBank||!entries?.length)return;
 const prevPicks=picks.map(p=>({...p,efforts:new Set(p.efforts)}));
 const prevBankId=bankId,prevPerm=permissionChoice;
 const prevSel=selectedQuestionsByBank.has(targetBank.id)?(selectedQuestionsByBank.get(targetBank.id)===missingOnly?missingOnly:new Set(selectedQuestionsByBank.get(targetBank.id))):undefined;
 bankId=targetBank.id;
 if($('#bank'))$('#bank').value=bankId;
 if(permissionMode&&permissionModes().includes(permissionMode)){
  permissionChoice=permissionMode;
  try{localStorage.setItem(PERMISSION_KEY,permissionChoice);}catch{}
 }
 if(replace)picks=[];
 for(const {m,effort,fast}of entries){
  if(!m)continue;
  const key=pickKey(m);
  let p=picks.find(x=>pickKey(x)===key);
  if(!p){p={model:m.model,harness:m.harness,provider:m.provider,...(m.agentDeviceId?{agentDeviceId:m.agentDeviceId}:{}),efforts:new Set(),fast:false};picks.push(p);}
  const e=effort&&m.efforts.includes(effort)?effort:defaultEffort(m);
  if(e)p.efforts.add(e);
  if(fast==='ultrafast'&&m.ultrafast)p.fast='ultrafast';
  else if(fast===true&&m.fast)p.fast=true;
 }
 savePicks();
 selectedQuestionsByBank.set(targetBank.id,missingOnly);
 if(entries[0]?.m)highlightKey=pickKey(entries[0].m);
 renderModels();
 if(switchTab&&typeof tab==='function')tab('tab-run');
 const msg=noticeText||tr('已载入 {count} 组待补配置，并开启「仅补缺失」（自动跳过已有成绩）',{count:entries.length});
 const undoOpts=replace&&prevPicks.length?{action:tr('撤销'),onAction:()=>{
  picks=prevPicks;savePicks();bankId=prevBankId;if($('#bank'))$('#bank').value=bankId;
  permissionChoice=prevPerm;try{localStorage.setItem(PERMISSION_KEY,permissionChoice);}catch{}
  if(prevSel===undefined)selectedQuestionsByBank.delete(targetBank.id);else selectedQuestionsByBank.set(targetBank.id,prevSel);
  renderModels();notify(tr('已恢复之前的待测清单'));
 }}:{};
 notify(msg,undoOpts);
 const dock=document.querySelector('.launch-dock');
 if(dock)dock.scrollIntoView?.({behavior:'smooth',block:'nearest'});
}
// Recently tested configurations that are still connected, newest first.
function recentConfigs(map=bankStandingsMap()){const seen=new Set(),out=[];for(const r of [...state.runs].filter(r=>r.model).sort((a,b)=>EvalStandings.stamp(b)-EvalStandings.stamp(a))){const m=connectableCatalogRow(r);if(!m||!m.efforts.includes(r.effort))continue;const fast=r.fast==='ultrafast'&&m.ultrafast?'ultrafast':r.fast===true&&m.fast?true:false;const k=JSON.stringify([pickKey(m),r.effort,fast]);if(seen.has(k))continue;seen.add(k);const p=picks.find(x=>pickKey(x)===pickKey(m));if(p&&p.efforts.has(r.effort)&&(!fast||p.fast===fast))continue;const cov=effortCoverage({model:m.model,harness:m.harness,provider:m.provider,agentDeviceId:m.agentDeviceId,fast},r.effort,map);out.push({m,effort:r.effort,fast,cov});if(out.length>=6)break;}out.sort((a,b)=>Number(b.cov.answered>0&&!b.cov.complete)-Number(a.cov.answered>0&&!a.cov.complete));return out.slice(0,5);}
let recent=[],highlightKey=null,picking=false,noticeTimer=null,pendingRemoval=null;
function pickRow(p,i,map=bankStandingsMap()){
 const m=catalogRow(p),label=m?.label||p.model,key=pickKey(p),k=x=>esc(x+'|'+key),alts=m?alternatives(m):[];
 const missingSrc=[...(p.agentDeviceId?[tr(p.agentDeviceId.startsWith('share:')?'共享来源':'远程电脑')]:[]),cleanProviderId(p.provider),engineLabel(p.harness)].filter(Boolean).join(' · ');
 const source=m?(alts.length>1?`<select class="source-select" data-act="source" data-i="${i}" data-k="${k('source')}" aria-label="${esc(tr('来源')+' · '+label)}">${alts.map(a=>`<option value="${esc(pickKey(a))}"${pickKey(a)===key?' selected':''}>${esc(sourceText(a))}</option>`).join('')}</select>`:`<span>${esc(sourceText(m))}</span>`):`<span${modelsLoaded?' class="warn"':''}>${esc(missingSrc)} · ${esc(tr(modelsLoaded?'这个来源当前不可用，不会参与评测':'正在读取…'))}</span>`;
 const fastHtml=m&&(m.fast||m.ultrafast)?`<span class="sep" aria-hidden="true"></span>${m.fast?`<button type="button" class="toggle fast" data-act="fast" data-i="${i}" data-fast="${i}" data-k="${k('fast')}" aria-pressed="${p.fast===true}" title="${esc(tr('Fast 单独计分'))}">${ICON.bolt}<span>Fast</span></button>`:''}${m.ultrafast?`<button type="button" class="toggle fast" data-act="ultrafast" data-i="${i}" data-ultrafast="${i}" data-k="${k('ultrafast')}" aria-pressed="${p.fast==='ultrafast'}" title="${esc(tr('Ultrafast 单独计分'))}">${ICON.bolt}<span>Ultrafast</span></button>`:''}`:'';
 let selAnswered=0,selRequired=0;
 const options=m?`<div class="pick-options" role="group" aria-label="${esc(tr('思考强度')+' · '+label)}" data-empty="${esc(tr('至少选一个强度'))}">${m.efforts.map(e=>{
  const cov=effortCoverage(p,e,map);
  if(p.efforts.has(e)){selAnswered+=cov.answered;selRequired+=cov.required;}
  const covPill=cov.answered>0?`<span class="effort-cov ${cov.complete?'is-done':'is-part'}">${cov.answered}/${cov.required}</span>`:'';
  const tip=cov.answered>0?(cov.complete?tr('当前题库已测齐 ({a}/{r})',{a:cov.answered,r:cov.required}):tr('当前题库已测 {a}/{r}，缺 {m} 题',{a:cov.answered,r:cov.required,m:cov.missing})):'';
  return `<button type="button" class="toggle" data-act="effort" data-i="${i}" data-effort="${i}" data-value="${esc(e)}" data-k="${k('effort:'+e)}" aria-pressed="${p.efforts.has(e)}"${tip?` title="${esc(tip)}"`:''}>${ICON.check}<span>${esc(effortLabel(m,e))}</span>${covPill}</button>`;
 }).join('')}${fastHtml}</div>`:modelsLoaded?'':'<div class="pick-options skeleton" aria-hidden="true"><span></span><span></span><span></span></div>';
 const badge=i===0?`<span class="badge" title="${esc(tr('评测主任务用这个模型协调，作答仍按各自配置。'))}">${esc(tr('主任务'))}</span>`:'';
 const rBadge=typeof routeBadgeHtml==='function'?routeBadgeHtml(m||p):'';
 const selMissing=Math.max(0,selRequired-selAnswered);
 const covTag=m&&selRequired>0&&selAnswered>0?(selMissing===0?`<span class="pick-cov is-done">✓ ${esc(tr('已测齐'))}</span>`:`<span class="pick-cov is-part">${esc(tr('缺 {count} 份',{count:selMissing}))}</span>`):'';
 const progressBar=m&&selRequired>0&&selAnswered>0?`<div class="pick-progress" aria-hidden="true"><span class="${selMissing===0?'is-done':'is-part'}" style="width:${Math.round((selAnswered/selRequired)*100)}%"></span></div>`:'';
 return `<li class="pick${m?'':' is-unavailable'}${m&&!validEfforts(p,m).length?' needs-effort':''}" data-key="${esc(key)}"><span class="pick-mark" aria-hidden="true">${esc(monogram(label))}</span><div class="pick-body"><div class="pick-title"><strong title="${esc(label)}">${esc(label)}</strong>${badge}${rBadge}${covTag}</div><div class="pick-source">${source}</div>${options}</div><div class="pick-actions">${i>0?`<button type="button" class="icon-button promote" data-act="primary" data-i="${i}" data-k="${k('primary')}" title="${esc(tr('设为主任务模型'))}" aria-label="${esc(tr('设为主任务模型')+' · '+label)}">${ICON.top}</button>`:''}<button type="button" class="icon-button" data-act="remove" data-i="${i}" data-remove="${i}" data-k="${k('remove')}" title="${esc(tr('移除'))}" aria-label="${esc(tr('移除')+' '+label)}">${ICON.close}</button></div>${progressBar}</li>`;
}
function emptyState(){const none=modelsLoaded&&!state.models.length&&modelPicker()==='catalog';return `<li class="pick-empty"><span class="empty-mark">${ICON.compare}</span><strong>${esc(tr(none?'还没有可用的模型':'挑几个模型来比一比'))}</strong><p class="hint">${esc(tr(none?'暂无可用模型，请先在 Cindy 中连接模型来源。':'每个模型可以选多个思考强度，分别计分。'))}</p>${none?'':`<button type="button" class="primary small add-cta" data-add-model><span class="plus" aria-hidden="true">+</span><span>${esc(tr('添加模型'))}</span></button>`}</li>`;}
function renderModels(){
 let migrated=false;for(const p of picks){const m=catalogRow(p);if(m&&p.efforts.size===1&&p.efforts.has('default')&&!m.efforts.includes('default')){p.efforts=new Set([defaultEffort(m)]);migrated=true;}}if(migrated)savePicks();
 const map=bankStandingsMap();
 const focused=document.activeElement?.dataset?.k,addFocused=document.activeElement?.hasAttribute?.('data-add-model');
 $('#models').innerHTML=picks.length?picks.map((p,i)=>pickRow(p,i,map)).join(''):emptyState();$('#add-model').hidden=!picks.length;
 if(highlightKey){const row=[...document.querySelectorAll('#models .pick')].find(r=>r.dataset.key===highlightKey);highlightKey=null;if(row){row.classList.add('is-new');row.addEventListener('animationend',e=>{if(e.animationName==='pick-glow')row.classList.remove('is-new');});if(!picking)row.scrollIntoView?.({block:'nearest'});}}
 if(focused){const next=[...document.querySelectorAll('[data-k]')].find(x=>x.dataset.k===focused);(next||($('#models-notice-action').hidden?null:$('#models-notice-action')))?.focus();}else if(addFocused)document.querySelector('[data-add-model]:not([hidden])')?.focus();
 renderBulk();renderPresets();renderRecent(map);if($('#model-browser').open)renderBrowser(map);renderPermission();summary();
}
function renderPresets(){
 const bar=$('#preset-bar');if(!bar)return;
 const hasActivePicks=picks.some(p=>catalogRow(p)&&validEfforts(p,catalogRow(p)).length);
 const show=presets.length>0||hasActivePicks;
 bar.hidden=!show;
 if(!show){bar.innerHTML='';return;}
 const chips=presets.map(pr=>`<span class="preset-chip-group"><button type="button" class="preset-chip-apply" data-preset-apply="${esc(pr.id)}">${esc(pr.name)} (${pr.picks.length})</button><button type="button" class="preset-chip-del" data-preset-delete="${esc(pr.id)}" title="${esc(tr('删除组合'))}" aria-label="${esc(tr('删除组合')+' · '+pr.name)}">×</button></span>`).join('');
 const saveBtn=hasActivePicks?`<button type="button" class="quiet small" data-preset-save="1">${esc(tr('+ 保存当前组合'))}</button>`:'';
 bar.innerHTML=`<span class="hint">${esc(tr('常用组合'))}</span>${chips}${saveBtn}`;
}
function applyPreset(presetId){
 const pr=presets.find(x=>x.id===presetId);if(!pr)return;
 const prevPicks=picks.map(p=>({...p,efforts:new Set(p.efforts)}));
 const next=[];let missing=0;
 for(const item of pr.picks){
  const m=catalogRow(item);
  if(!m){missing++;continue;}
  const effs=(Array.isArray(item.efforts)?item.efforts:[]).filter(e=>m.efforts.includes(e));
  next.push({model:m.model,harness:m.harness,provider:m.provider,...(m.agentDeviceId?{agentDeviceId:m.agentDeviceId}:{}),efforts:new Set(effs.length?effs:[defaultEffort(m)]),fast:item.fast==='ultrafast'&&m.ultrafast?'ultrafast':item.fast===true&&m.fast?true:false});
 }
 if(!next.length){notify(tr('组合「{name}」中的模型当前均未连接。',{name:pr.name}),{error:true});return;}
 picks=next;savePicks();highlightKey=pickKey(next[0]);renderModels();
 const msg=missing>0?tr('已载入组合「{name}」({count} 个模型，{missing} 个当前未连接已跳过)',{name:pr.name,count:next.length,missing}):tr('已载入组合「{name}」({count} 个模型)',{name:pr.name,count:next.length});
 notify(msg,prevPicks.length?{action:tr('撤销'),onAction:()=>{picks=prevPicks;savePicks();renderModels();notify(tr('已恢复之前的待测清单'));}}:{});
}
function renderBulk(){
 const rows=picks.map(catalogRow).filter(Boolean),show=rows.length>1;$('#bulk-row').hidden=!show;if(!show)return;
 const ids=[...new Set(rows.flatMap(m=>m.efforts))].sort((a,b)=>(EFFORT_ORDER.indexOf(a)+1||99)-(EFFORT_ORDER.indexOf(b)+1||99));
 const only=e=>picks.every(p=>{const m=catalogRow(p);return !m||!m.efforts.includes(e)||(p.efforts.size===1&&p.efforts.has(e));})&&rows.some(m=>m.efforts.includes(e)),all=picks.every(p=>{const m=catalogRow(p);return !m||m.efforts.every(e=>p.efforts.has(e));});
 $('#bulk-chips').innerHTML=ids.map(e=>`<button type="button" class="toggle small" data-bulk="${esc(e)}" data-k="bulk|${esc(e)}" aria-pressed="${only(e)}">${ICON.check}<span>${esc(effortLabel(rows.find(m=>m.efforts.includes(e)),e))}</span></button>`).join('')+`<button type="button" class="toggle small" data-bulk="all" data-k="bulk|all" aria-pressed="${all}">${ICON.check}<span>${esc(tr('全部'))}</span></button>`;
}
function renderRecent(map=bankStandingsMap()){recent=modelsLoaded?recentConfigs(map):[];$('#recent-models').hidden=!recent.length;$('#recent-models').innerHTML=recent.length?`<span class="hint">${esc(tr('最近测过'))}</span>`+recent.map((x,i)=>{const cov=x.cov?.answered>0?` <span class="effort-cov ${x.cov.complete?'is-done':'is-part'}">${x.cov.answered}/${x.cov.required}</span>`:'';return `<button class="chip" type="button" data-recent="${i}"><span class="plus" aria-hidden="true">+</span>${esc(x.m.label)} · ${esc(effortLabel(x.m,x.effort))}${x.fast==='ultrafast'?' · Ultrafast':x.fast===true?' · Fast':''}${cov}</button>`;}).join(''):'';}
// One inline line under the list for every model-list outcome; removals stay undoable until it fades.
function notify(text,{action,onAction,error}={}){
 clearTimeout(noticeTimer);if(!action)commitRemoval();
 const box=$('#models-notice'),b=$('#models-notice-action');$('#models-notice-text').textContent=text||'';box.hidden=!text;box.classList.toggle('is-error',!!error);b.hidden=!action;b.textContent=action||'';b.onclick=action?()=>{b.onclick=null;onAction();}:null;
 if(text&&!error){const fade=()=>{if(picking){noticeTimer=setTimeout(fade,1000);return;}box.hidden=true;commitRemoval();};noticeTimer=setTimeout(fade,action?8000:4000);}
}
function removePicks(indices){
 commitRemoval();const removed=indices.map(i=>({p:picks[i],index:i})).filter(x=>x.p);if(!removed.length)return;
 picks=picks.filter((_,i)=>!indices.includes(i));savePicks();renderModels();pendingRemoval=removed;
 const one=removed.length===1?catalogRow(removed[0].p)?.label||removed[0].p.model:null;
 notify(one?tr('已移除 {name}',{name:one}):tr('已清空 {count} 个模型',{count:removed.length}),{action:tr('撤销'),onAction:()=>{const back=pendingRemoval||[];pendingRemoval=null;for(const {p,index} of back)if(!picks.some(x=>pickKey(x)===pickKey(p)))picks.splice(Math.min(index,picks.length),0,p);savePicks();highlightKey=back[0]&&pickKey(back[0].p);renderModels();notify(tr('已恢复'));}});
}
// Custom plugin-engine entries leave the saved catalog only once the undo window has passed.
function commitRemoval(){const removed=pendingRemoval;pendingRemoval=null;const custom=(removed||[]).map(x=>catalogRow(x.p)).filter(m=>m?.custom&&!picks.some(p=>pickKey(p)===pickKey(m)));if(custom.length)(async()=>{for(const m of custom)await rpc('remove_custom_model',{harness:m.harness,provider:m.provider,model:m.model,...(m.agentDeviceId?{agentDeviceId:m.agentDeviceId}:{})}).catch(()=>{});await refresh().catch(()=>{});})();}
function changeSource(i,key){
 const p=picks[i],to=state.models.find(m=>pickKey(m)===key);if(!p||!to||pickKey(p)===key)return;
 const efforts=to.efforts.filter(e=>p.efforts.has(e)),existing=picks.find(x=>x!==p&&pickKey(x)===key);
 const nextFast=p.fast==='ultrafast'?(to.ultrafast?'ultrafast':to.fast?true:false):p.fast===true&&to.fast===true;
 if(existing){for(const e of efforts)existing.efforts.add(e);if(nextFast)existing.fast=nextFast;picks.splice(i,1);}
 else{Object.assign(p,{model:to.model,harness:to.harness,provider:to.provider,efforts:new Set(efforts.length?efforts:[defaultEffort(to)]),fast:nextFast});if(to.agentDeviceId)p.agentDeviceId=to.agentDeviceId;else delete p.agentDeviceId;}
 savePicks();highlightKey=key;renderModels();notify(tr('{name} 改用 {source}',{name:to.label,source:sourceText(to)}));
}
function setBulk(e){
 const missed=[];for(const p of picks){const m=catalogRow(p);if(!m)continue;if(e==='all')p.efforts=new Set(m.efforts);else if(m.efforts.includes(e))p.efforts=new Set([e]);else missed.push(m.label);}
 savePicks();renderModels();if(missed.length)notify(tr('{names} 不支持「{effort}」，保持原选择',{names:missed.join('、'),effort:effortLabel(null,e)}));
}
// Cindy's own picker answers with one route; the plugin maps it to a verified source (local, shared, remote or ACP) before listing it.
function modelPicker(){return typeof window.cindyUI?.pickModel==='function'?'page':state.canPickModel?'host':'catalog';}
function allowRemoteRoutes(){return state.canUseRemoteRoutes===true;}
async function addRoute(route){
 if(!route||typeof route!=='object')throw Error('未获取到有效模型配置');
 if(route.agentDeviceId&&!allowRemoteRoutes())throw Error('当前 Cindy 版本不支持共享或远程模型来源，请升级 Cindy 后重试，或选择本机来源。');
 await acceptPicked(await rpc('add_picked_model',{route}));
}
async function resolvePickedModel(model){
 if(!model)throw Error('未获取到有效模型配置');
 const cur=catalogRow(model);
 if(!cur||(cur.custom&&!model.custom)){await refresh().catch(()=>{});const after=catalogRow(model);if(!after)state.models=[...state.models,model];else if(after.custom&&!model.custom)state.models=state.models.map(x=>pickKey(x)===pickKey(model)?model:x);}
 const resolved=catalogRow(model);if(!resolved)throw Error('这个模型的来源暂时不能用于评测，请换一个来源。');
 return resolved;
}
async function acceptPicked(r){
 const m=await resolvePickedModel(r?.model);
 const res=addPick(m,{effort:r.effort,fast:r.fast});
 notify(res.isNew?tr('已加入 {name} · {source}',{name:m.label,source:sourceText(m)}):res.added?tr('{name} 已在清单中，加上了「{effort}」',{name:m.label,effort:effortLabel(m,res.added)}):tr('{name} 已在清单中',{name:m.label}));
}
const nextFrame=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
async function addModel(anchor){
 const picker=modelPicker();
 if(picker==='catalog'){openBrowser();return;}
 if(picker==='host'){
  const r=await rpc('add_picked_model');if(r?.cancelled)return;await acceptPicked(r);return;
 }
 // Cindy closes its picker when the page scrolls or the anchor is clipped, so settle the button in view first.
 let rect=anchor.getBoundingClientRect();if(rect.top<0||rect.left<0||rect.bottom>innerHeight||rect.right>innerWidth){anchor.scrollIntoView({block:'center'});await nextFrame();rect=anchor.getBoundingClientRect();}
 const at={x:rect.x,y:rect.y,width:rect.width,height:rect.height};
 let picked;picking=true;try{picked=await window.cindyUI.pickModel({anchor:at,allowRemote:allowRemoteRoutes()});if(!picked?.ok&&picked?.errorCode==='INVALID_REQUEST')picked=await window.cindyUI.pickModel({anchor:at});}finally{picking=false;}
 if(!picked?.ok){if(picked?.errorCode!=='CANCELLED')throw Error(picked?.message||'未选择模型');return;}
 await addRoute(picked.route);
}
async function onAddModel(button){
 const buttons=[...document.querySelectorAll('[data-add-model],#cockpit-add-model')];for(const b of buttons)b.disabled=true;button.setAttribute('aria-busy','true');
 try{await addModel(button);}catch(e){notify(tr(e.message),{error:true});}finally{for(const b of document.querySelectorAll('[data-add-model],#cockpit-add-model'))b.disabled=false;button.removeAttribute('aria-busy');summary();}
}
function openBrowser(){const d=$('#model-browser');d.hidden=false;d.open=true;renderBrowser();$('#model-search').focus();}
$('#models-section').addEventListener('click',e=>{
 const b=e.target.closest('button');if(!b||b.disabled)return;
 if(b.hasAttribute('data-add-model')){onAddModel(b);return;}
 if(b.id==='clear-models'){removePicks(picks.map((_,i)=>i));return;}
 if(b.dataset.bulk){setBulk(b.dataset.bulk);return;}
 if(b.dataset.presetSave){const dlg=$('#preset-dialog');if(dlg){$('#preset-name').value='';$('#preset-dialog-error').textContent='';dlg.showModal();$('#preset-name').focus();}return;}
 if(b.dataset.presetApply){applyPreset(b.dataset.presetApply);return;}
 if(b.dataset.presetDelete){const idx=presets.findIndex(x=>x.id===b.dataset.presetDelete);if(idx>=0){const [removed]=presets.splice(idx,1);savePresets();renderPresets();notify(tr('已删除组合「{name}」',{name:removed.name}));}return;}
 if(b.dataset.recent){const x=recent[Number(b.dataset.recent)];if(x){const r=addPick(x.m,{effort:x.effort,fast:x.fast});notify(r.isNew?tr('已加入 {name} · {source}',{name:x.m.label,source:sourceText(x.m)}):tr('{name} 已在清单中，加上了「{effort}」',{name:x.m.label,effort:effortLabel(x.m,x.effort)}));}return;}
 if(b.dataset.add){const m=state.models.find(m=>pickKey(m)===b.dataset.add);if(m){const r=addPick(m);notify(r.isNew?tr('已加入 {name} · {source}',{name:m.label,source:sourceText(m)}):tr('{name} 已在清单中',{name:m.label}));}return;}
 const i=Number(b.dataset.i),p=picks[i];if(!p)return;
 if(b.dataset.act==='effort'){const v=b.dataset.value;p.efforts.has(v)?p.efforts.delete(v):p.efforts.add(v);savePicks();renderModels();}
 else if(b.dataset.act==='fast'||b.dataset.act==='ultrafast'){const next=b.dataset.act==='ultrafast'?'ultrafast':true;p.fast=p.fast===next?false:next;savePicks();renderModels();}
 else if(b.dataset.act==='remove')removePicks([i]);
 else if(b.dataset.act==='primary'){picks.splice(i,1);picks.unshift(p);savePicks();highlightKey=pickKey(p);renderModels();notify(tr('主任务改用 {name}',{name:catalogRow(p)?.label||p.model}));}
});
$('#models').addEventListener('change',e=>{const s=e.target.closest('select[data-act=source]');if(s)changeSource(Number(s.dataset.i),s.value);});
const BROWSER_LIMIT=60;
// Rendered only while open: the connected catalog can hold hundreds of model × source routes.
function renderBrowser(map){
 if(!map||!Array.isArray(map.agg))map=bankStandingsMap();
 const q=$('#model-search').value.trim().toLowerCase(),withHidden=$('#show-hidden').checked,hasRuns=map.agg.length>0;
 if($('#only-untested-wrap'))$('#only-untested-wrap').hidden=!hasRuns;
 const onlyUntested=hasRuns&&$('#only-untested-models')?.checked;
 const modelStatus=m=>{
  if(!hasRuns)return null;
  const covs=m.efforts.map(e=>effortCoverage({model:m.model,harness:m.harness,provider:m.provider,agentDeviceId:m.agentDeviceId},e,map));
  const completeCount=covs.filter(c=>c.complete).length;
  const partialCount=covs.filter(c=>!c.complete&&c.answered>0).length;
  const best=covs.reduce((a,b)=>b.answered>a.answered?b:a,{answered:0,required:map.all.length,complete:false,missing:map.all.length});
  return {best,completeCount,partialCount,anyTested:best.answered>0};
 };
 const rows=state.models.filter(m=>{
  if(!(withHidden||m.visible!==false))return false;
  if(q&&![m.label,m.model,m.providerLabel,m.harnessName,m.locationName,m.harness,m.group].some(x=>String(x||'').toLowerCase().includes(q)))return false;
  if(onlyUntested){const st=modelStatus(m);if(st?.anyTested)return false;}
  return true;
 });
 const groups=new Map();for(const m of rows.slice(0,BROWSER_LIMIT)){const g=sourceText(m);if(!groups.has(g))groups.set(g,[]);groups.get(g).push(m);}
 $('#model-results').innerHTML=rows.length?[...groups].map(([g,ms])=>`<div class="result-group"><p class="hint">${esc(g)}</p>${ms.map(m=>{const picked=picks.some(p=>pickKey(p)===pickKey(m)),st=modelStatus(m);const stText=!st?'':st.completeCount>0&&st.partialCount>0?' · '+esc(tr('已测齐 {c} 档 · 待补 {p} 档',{c:st.completeCount,p:st.partialCount})):st.completeCount>0?(m.efforts.length>1?' · '+esc(tr('已测齐 {c} 档',{c:st.completeCount})):' · '+esc(tr('已测齐'))):st.anyTested?' · '+esc(tr('已测 {a}/{r}',{a:st.best.answered,r:st.best.required})):' · '+esc(tr('未测'));return `<button class="model-option" type="button" data-add="${esc(pickKey(m))}" aria-pressed="${picked}"><b>${esc(m.label)}</b><small>${esc(m.model)}${m.ultrafast?' · Fast / Ultrafast':m.fast?' · Fast':''}${stText}${picked?' · '+esc(tr('已加入')):''}</small></button>`;}).join('')}</div>`).join('')+(rows.length>BROWSER_LIMIT?`<p class="hint">${esc(tr('还有 {count} 个，输入关键词缩小范围',{count:rows.length-BROWSER_LIMIT}))}</p>`:''):`<p class="empty">${tr(state.models.length?'没有匹配的模型':'暂无可用模型，请先在 Cindy 中连接模型来源。')}</p>`;
}
function renderPermission(){
 const modes=permissionModes(),mode=chosenPermission();$('#permission-section').hidden=modes.length<2;
 for(const b of document.querySelectorAll('[data-permission]')){b.setAttribute('aria-checked',String(b.dataset.permission===mode));b.tabIndex=b.dataset.permission===mode?0:-1;}
 $('#permission-note').textContent=tr(mode==='bypassPermissions'?'主任务和 Worker 不再逐项审批，耗时通常更短；只在信任题库时使用。成绩按权限分开记录。':'主任务和 Worker 的操作由 Cindy 自动审批，遇到需要确认的操作会暂停。成绩按权限分开记录。');
}
let historyBankId=null,scoreMode='latest',historyQuestion='',historyBatch='',standingsRows=[],standingsQuestions=[],historySourceNumber=null,paretoAxis='auto',barMetric='score',collapseEfforts='auto',expandedModelGroups=new Set(),costRefreshBusy=false,costRefreshNotice='',showArchivedBanks=false,regradeBusyUi=false;
try{historyBankId=localStorage.getItem('eval-history-bank');showArchivedBanks=localStorage.getItem('eval-show-archived-banks')==='1';}catch{}
const scoreText=n=>Number(n).toFixed(2);
const dateText=at=>at?new Date(at).toLocaleDateString(window.evalLocale==='zh-CN'?'zh-CN':'en'):tr('时间未知');
const scoreTone=n=>n==null?'tone-neutral':n>=0.8?'tone-high':n>=0.4?'tone-mid':'tone-low';
const fmtDuration=s=>{if(!Number.isFinite(s)||s<0)return tr('未知');const r=Math.round(s);if(r<60)return r+' s';const m=Math.floor(r/60),sec=r%60;if(m<60)return `${m}m ${sec}s`;return `${Math.floor(m/60)}h ${m%60}m`;};
const questionMatches=(q,key)=>!!q&&!!key&&(q.key===key||q.installedKey===key||(!String(q.key||'').includes(':')&&String(key).endsWith(':'+q.key)));
function modelDisplayName(r){const m=state.models.find(x=>x.model===r.model&&(!r.provider||x.provider===r.provider)&&(!r.harness||x.harness===r.harness)&&(x.agentDeviceId||'')===(r.agentDeviceId||''))||state.models.find(x=>x.model===r.model&&(!r.provider||x.provider===r.provider)&&(!r.harness||x.harness===r.harness));return m?.label||r.model;}
function providerDisplayName(r){const m=state.models.find(x=>x.provider===r.provider&&(x.agentDeviceId||'')===(r.agentDeviceId||''))||state.models.find(x=>x.provider===r.provider);const prov=m?.providerLabel||cleanProviderId(r.provider)||'';if(Array.isArray(r.agentDeviceIds)&&r.agentDeviceIds.length>1){const labels=[...new Set(r.agentDeviceIds.map(id=>deviceDisplayName(id,r.provider)).filter(Boolean))];return [labels.join(' + '),prov].filter(Boolean).join(' · ');}if(r.agentDeviceId){const loc=m?.locationName?tr(m.locationName):tr(r.agentDeviceId.startsWith('share:')?'共享来源':'远程电脑');if(r.agentDeviceId.startsWith('share:'))return [tr('共享'),loc&&prov&&loc.toLowerCase().startsWith(prov.toLowerCase())?loc:[loc!==tr('共享来源')?loc:'',prov].filter(Boolean).join(' · ')].filter(Boolean).join(' · ');return [loc,prov].filter(Boolean).join(' · ');}return prov;}
function openRunDetail(r){
 if(!r)return;
 const val=EvalStandings.value(r),tone=scoreTone(val);
 $('#detail-title').textContent=(r.question||questionTitle(r.questionKey||''))+(r.revision?' · '+r.revision:'');
 $('#detail-note').textContent=modelTitle(r)+(r.regradedFromRevision?' · '+tr('离线重评自 {rev}',{rev:r.regradedFromRevision}):'');
 const scoreDisplay=r.status==='graded'&&val!=null?`${scoreText(val)} / 1`:window.evalRunStatus(r.status);
 const exactNote=r.scoreExact!=null&&r.scoreExact!==scoreText(val)?` (${r.scoreExact})`:'';
 const metricsHtml=r.metrics?.length?`<div class="detail-metrics">${r.metrics.map(m=>{const gate=m.gatePassed===false?`<span class="pill tone-low">${esc(tr('未过门禁'))}</span>`:m.beatTarget?`<span class="pill tone-high">${esc(tr('达标'))} ★</span>`:`<span class="pill tone-high">${esc(tr('门禁通过'))}</span>`;return `<div class="detail-metric-row"><span>${esc(EvalStandings.formatMetric(m,tr('未过门禁')))}</span>${gate}</div>`;}).join('')}</div>`:'';
 const intrHtml=r.interrupted?`<p class="detail-warning">${esc(r.interruptedGapSeconds>0?tr('本次作答期间发生应用重启中断（停机约 {gap}），耗时仅供参考。',{gap:fmtDuration(r.interruptedGapSeconds)}):tr('本次作答期间发生应用重启中断，耗时仅供参考。'))}</p>`:'';
 const fmtRunUsd=u=>u==null?tr('未知'):(typeof EvalCharts!=='undefined'?EvalCharts.fmtCostTotal(Number(u)):'$'+Number(u).toFixed(2));
 const costNote=r.costUSD!=null&&(r.costBasis==='host-session-estimate'||r.costBasis==='reference-estimate')?' ('+tr('官方牌价折算')+')':'';
 $('#detail-items').innerHTML=`<div class="detail-hero"><div><span class="hint">${esc(tr('得分'))}</span><div class="detail-hero-score">${esc(scoreDisplay)}<span class="hint">${esc(exactNote)}</span></div></div><span class="score-pill ${tone}">${esc(r.scoreExact??tr('未能评分'))}</span></div>${metricsHtml}<div class="detail-grid"><div class="detail-stat"><span>${esc(tr('耗时'))}</span><strong>${esc(duration(r.durationSeconds))}</strong></div><div class="detail-stat"><span>${esc(tr('排队'))}</span><strong>${esc(duration(r.queueSeconds))}</strong></div><div class="detail-stat"><span>${esc(tr('评分'))}</span><strong>${esc(duration(r.gradingSeconds))}</strong></div><div class="detail-stat"><span>Tokens</span><strong>${esc(r.totalTokens==null||r.totalTokens<=0?tr('未知'):EvalStandings.formatTokens(r.totalTokens))}</strong></div><div class="detail-stat"><span>USD</span><strong>${esc(fmtRunUsd(r.costUSD)+costNote)}</strong></div><div class="detail-stat"><span>${esc(tr('日期'))}</span><strong>${esc(dateText(EvalStandings.stamp(r)))}</strong></div></div>${intrHtml}${r.reason?`<p class="detail-reason">${esc(tr(r.reason))}</p>`:''}`;
 $('#detail-dialog').showModal();
}
async function triggerCostRefresh(){
 if(costRefreshBusy)return;
 costRefreshBusy=true;costRefreshNotice='';history();
 try{
  const res=await rpc('refresh_costs',{});
  if(res?.updatedCount>0){
   costRefreshNotice=tr('已补齐 {count} 条历史作答的 USD 费用。',{count:res.updatedCount});
   await refresh();
  }else if(res?.checkedRuns===0&&res?.skippedNoCoordinator>0){
   costRefreshNotice=tr('未找到可查询的历史主控任务记录，无法自动补齐。');
  }else{
   costRefreshNotice=tr('暂未获取到新的 USD 费用（订阅与插件账号需升级 Cindy 至含官方牌价折算的版本后重试）。');
  }
 }catch(e){
  costRefreshNotice=tr(e.message||'费用同步失败，请稍后重试。');
 }finally{
  costRefreshBusy=false;
  history();
 }
}
function renderHistoryCharts(rows){
 const box=$('#history-charts');
 if(!box||typeof EvalCharts==='undefined'||!rows.length){if(box){box.hidden=true;box.innerHTML='';}return {costFrontier:new Set(),timeFrontier:new Set(),entries:[]};}
 const entries=EvalCharts.enrichRows(rows,{
  label:r=>modelDisplayName(r),
  effort:r=>displayEffort(null,r.effort,r.executedEfforts),
  tags:(r,mixedPerm)=>[...(r.fast==='ultrafast'?['Ultrafast']:r.fast===true?['Fast']:[]),...(mixedPerm&&r.permissionMode?[tr(r.permissionMode==='bypassPermissions'?'完全权限':'Auto 审批')]:[])],
 });
 if(!entries.length){box.hidden=true;box.innerHTML='';return {costFrontier:new Set(),timeFrontier:new Set(),entries:[]};}
 const isCollapsed=collapseEfforts==='auto'?EvalCharts.shouldAutoCollapseEfforts(entries):collapseEfforts===true;
 const refreshBtnHtml=state.canRefreshCosts===true?`<button type="button" class="aa-missing-btn" data-refresh-costs${costRefreshBusy?' disabled':''}>${esc(tr(costRefreshBusy?'正在同步费用…':'重新同步费用'))}</button>`:'';
 const barHtml=EvalCharts.renderHorizontalComparisonHTML(entries,{t:tr,metric:barMetric,collapseEfforts:isCollapsed,expandedGroups:expandedModelGroups,interactive:true,uid:'live',costActionsHtml:refreshBtnHtml,costNotice:costRefreshNotice});
 const costScatterPool=EvalCharts.visibleEntriesForScatter(entries,isCollapsed,expandedModelGroups,{axis:'cost'});
 const timeScatterPool=EvalCharts.visibleEntriesForScatter(entries,isCollapsed,expandedModelGroups,{axis:'time'});
 const costPoolAll=entries.filter(e=>e.avgCostUSD!=null);
 const timePoolAll=entries.filter(e=>e.avgDurationSeconds!=null);
 const costScatter=costScatterPool.filter(e=>e.avgCostUSD!=null).length>=2?costScatterPool:entries;
 const timeScatter=timeScatterPool.filter(e=>e.avgDurationSeconds!=null).length>=2?timeScatterPool:entries;
 const hasCost=costPoolAll.length>=2,hasTime=timePoolAll.length>=2;
 const activeAxis=(paretoAxis==='cost'&&hasCost)?'cost':(paretoAxis==='time'&&hasTime)?'time':(hasCost?'cost':hasTime?'time':null);
 let paretoHtml='';
 const costFrontier=hasCost?EvalCharts.computePareto(costPoolAll.map(e=>({...e,x:e.avgCostUSD,y:e.scorePct}))).frontierKeys:new Set();
 const timeFrontier=hasTime?EvalCharts.computePareto(timePoolAll.map(e=>({...e,x:e.avgDurationSeconds,y:e.scorePct}))).frontierKeys:new Set();
 if(activeAxis){
  const tabs=[
   {id:'cost',label:tr('费用性价比 (USD)'),ok:hasCost,tip:tr('需至少 2 组含已知 USD 费用的配置')},
   {id:'time',label:tr('速度效率 (耗时)'),ok:hasTime,tip:tr('需至少 2 组含耗时记录的配置')},
  ];
  const controlsHtml=`<div class="aa-axis-tabs" role="group" aria-label="${esc(tr('切换图表横轴'))}">${tabs.map(tb=>`<button type="button" data-pareto-axis="${tb.id}" aria-pressed="${activeAxis===tb.id}"${tb.ok?'':' disabled title="'+esc(tb.tip)+'"'}>${esc(tb.label)}</button>`).join('')}</div>`;
  const activePool=activeAxis==='cost'?costScatter:timeScatter;
  const hiddenCount=Math.max(0,entries.length-activePool.length);
  const missingActionsHtml=activeAxis==='cost'
   ?[refreshBtnHtml,hasTime?`<button type="button" class="aa-missing-btn" data-pareto-axis="time">${esc(tr('改看耗时前沿'))}</button>`:''].filter(Boolean).join('')
   :'';
  paretoHtml=EvalCharts.renderParetoSectionHTML(activePool,activeAxis,{t:tr,interactive:true,controlsHtml,collapsedHiddenCount:hiddenCount,missingActionsHtml,missingNotice:activeAxis==='cost'?costRefreshNotice:''}).html;
 }
 box.hidden=false;
 box.innerHTML=barHtml+paretoHtml;
 for(const btn of box.querySelectorAll('[data-bar-metric]'))btn.onclick=()=>{barMetric=btn.dataset.barMetric;history();};
 const toggleBtn=box.querySelector('[data-toggle-collapse]');
 if(toggleBtn)toggleBtn.onclick=()=>{collapseEfforts=!isCollapsed;if(!collapseEfforts)expandedModelGroups.clear();history();};
 for(const btn of box.querySelectorAll('[data-expand-group]'))btn.onclick=()=>{
  const gk=btn.dataset.expandGroup;
  if(expandedModelGroups.has(gk))expandedModelGroups.delete(gk);else expandedModelGroups.add(gk);
  history();
 };
 for(const btn of box.querySelectorAll('[data-pareto-axis]'))btn.onclick=()=>{paretoAxis=btn.dataset.paretoAxis;history();};
 for(const btn of box.querySelectorAll('[data-refresh-costs]'))btn.onclick=()=>{void triggerCostRefresh();};
 for(const g of box.querySelectorAll('[data-chart-key]'))g.onclick=()=>{
  const target=[...document.querySelectorAll('[data-standing]')].find(el=>el.dataset.standing===g.dataset.chartKey);
  if(!target)return;
  target.open=true;
  target.scrollIntoView?.({behavior:'smooth',block:'center'});
  target.classList.add('is-highlight');
  setTimeout(()=>target.classList.remove('is-highlight'),1600);
 };
 return {costFrontier,timeFrontier,entries};
}
function renderHistoryMatrix(rows,questions){
 const box=$('#history-matrix');
 if(!rows.length||!questions.length){box.hidden=true;box.innerHTML='';return;}
 box.hidden=false;
 if(rows.length===1){
  const r=rows[0];
  box.innerHTML=`<div class="matrix-head"><h3>${esc(tr('逐题成绩总览'))}</h3><span class="hint">${esc(tr('点击任意题目查看完整实测指标与耗时明细'))}</span></div><div class="matrix-card"><div class="matrix-scroll"><table class="matrix-table"><thead><tr><th class="matrix-q-idx">#</th><th>${esc(tr('题目'))}</th><th>${esc(tr('得分'))}</th><th>${esc(tr('实测指标'))}</th><th style="text-align:right">${esc(tr('耗时'))}</th><th style="text-align:right">Tokens</th></tr></thead><tbody>${r.details.map((d,idx)=>{const pct=d.score==null?0:Math.round(d.score*100),tone=scoreTone(d.score),run=d.selected[0]||d.records[0],tok=d.selected.length&&d.selected.every(x=>Number.isFinite(x.totalTokens)&&x.totalTokens>0)?EvalStandings.formatTokens(d.selected.reduce((n,x)=>n+x.totalTokens,0)/d.selected.length):null;const scoreCell=d.score==null?`<span class="score-pill tone-neutral">${esc(tr(d.recentBlocked?'环境受阻':'待补测'))}</span>`:`<div class="scorecard-score-wrap"><span class="score-pill ${tone}">${scoreText(d.score)}</span><div class="score-bar"><div class="score-fill ${tone}" style="width:${pct}%"></div></div></div>`;const metricCell=d.metrics?.length?d.metrics.map(m=>esc(EvalStandings.formatMetric(m,tr('未过门禁')))).join('<br>'):'<span class="hint">—</span>';const durCell=d.durationSeconds==null?'—':esc(fmtDuration(d.durationSeconds))+(d.interrupted?` <span class="pill tone-mid" title="${esc(tr('含应用重启中断'))}">${esc(tr('含重启中断'))}</span>`:'');return `<tr${run?` data-run-detail="${esc(run.runId)}" style="cursor:pointer"`:''}><td class="matrix-q-idx">${idx+1}</td><td class="matrix-q-title">${esc(d.question.title||d.question.questionId)}<small>${esc(d.question.revision||'')}${d.records.length>1?' · '+d.records.length+' '+esc(tr('份记录')):''}</small></td><td class="scorecard-score-cell">${scoreCell}</td><td class="scorecard-metrics">${metricCell}</td><td class="scorecard-num">${durCell}</td><td class="scorecard-num">${esc(tok||'—')}</td></tr>`;}).join('')}</tbody></table></div></div>`;
  return;
 }
 const bestByQ=questions.map((_,qi)=>{const scores=rows.map(r=>r.details[qi]?.score).filter(s=>s!=null);return scores.length?Math.max(...scores):null;});
 box.innerHTML=`<div class="matrix-head"><h3>${esc(tr('多模型逐题对比'))}</h3><span class="hint">${esc(tr('点击任意成绩格查看完整实测指标与耗时明细'))}</span></div><div class="matrix-card"><div class="matrix-scroll"><table class="matrix-table"><thead><tr><th class="matrix-q-idx">#</th><th>${esc(tr('题目'))}</th>${rows.map((r,ri)=>`<th class="matrix-col-head"><strong>${r.complete?'#'+(ri+1)+' ':''}${esc(modelDisplayName(r))}</strong><span class="matrix-col-sub">${esc([displayEffort(null,r.effort,r.executedEfforts),...EvalStandings.configTags(r,tr)].join(' · '))}</span><span class="matrix-col-total">${scoreText(r.total)} / ${r.required}</span></th>`).join('')}</tr></thead><tbody>${questions.map((q,qi)=>`<tr><td class="matrix-q-idx">${qi+1}</td><td class="matrix-q-title">${esc(q.title||q.questionId)}<small>${esc(q.revision||'')}</small></td>${rows.map(r=>{const d=r.details[qi],run=d?.selected?.[0]||d?.records?.[0],s=d?.score,tone=scoreTone(s),isBest=s!=null&&bestByQ[qi]!=null&&s===bestByQ[qi]&&s>0,firstMetric=d?.metrics?.[0]?EvalStandings.formatMetric(d.metrics[0],tr('未过门禁')):'';const inner=`<span class="score-pill ${tone}">${s==null?esc(tr(d?.recentBlocked?'受阻':'—')):scoreText(s)}</span>${firstMetric?`<span class="matrix-cell-metric" title="${esc(firstMetric)}">${esc(firstMetric)}</span>`:''}`;return `<td class="matrix-cell">${run?`<button type="button" class="matrix-cell-btn${isBest?' is-best':''}" data-run-detail="${esc(run.runId)}">${inner}</button>`:`<span class="hint">—</span>`}</td>`;}).join('')}</tr>`).join('')}</tbody></table></div></div>`;
}
function history(){
 const toneOf=n=>n==null?'tone-neutral':n>=0.8?'tone-high':n>=0.4?'tone-mid':'tone-low';
 const fmtDur=s=>{if(!Number.isFinite(s)||s<0)return tr('未知');const r=Math.round(s);if(r<60)return r+' s';const m=Math.floor(r/60),sec=r%60;if(m<60)return `${m}m ${sec}s`;return `${Math.floor(m/60)}h ${m%60}m`;};
 const modelName=r=>(state.models.find(x=>x.model===r.model&&(!r.provider||x.provider===r.provider)&&(!r.harness||x.harness===r.harness)&&(x.agentDeviceId||'')===(r.agentDeviceId||''))||state.models.find(x=>x.model===r.model&&(!r.provider||x.provider===r.provider)&&(!r.harness||x.harness===r.harness)))?.label||r.model;
 const provName=r=>{const m=state.models.find(x=>x.provider===r.provider&&(x.agentDeviceId||'')===(r.agentDeviceId||''))||state.models.find(x=>x.provider===r.provider);const fallback=typeof cleanProviderId==='function'?cleanProviderId(r.provider):r.provider||'';const prov=m?.providerLabel||fallback;if(Array.isArray(r.agentDeviceIds)&&r.agentDeviceIds.length>1){const labels=[...new Set(r.agentDeviceIds.map(id=>deviceDisplayName(id,r.provider)).filter(Boolean))];return [labels.join(' + '),prov].filter(Boolean).join(' · ');}if(r.agentDeviceId){const loc=m?.locationName?tr(m.locationName):tr(r.agentDeviceId.startsWith('share:')?'共享来源':'远程电脑');if(r.agentDeviceId.startsWith('share:'))return [tr('共享'),loc&&prov&&loc.toLowerCase().startsWith(prov.toLowerCase())?loc:[loc!==tr('共享来源')?loc:'',prov].filter(Boolean).join(' · ')].filter(Boolean).join(' · ');return [loc,prov].filter(Boolean).join(' · ');}return prov;};
 const effLbl=(e,exec)=>typeof displayEffort==='function'?displayEffort(null,e,exec):(typeof effortLabel==='function'?effortLabel(null,e):e);
 const engLbl=r=>{const m=state.models.find(x=>x.provider===r.provider&&x.harness===r.harness&&(x.agentDeviceId||'')===(r.agentDeviceId||''))||state.models.find(x=>x.provider===r.provider&&x.harness===r.harness);if(r.harness==='acp'&&m?.harnessName)return m.harnessName;return typeof engineLabel==='function'?engineLabel(r.harness):r.harness||'';};
 const open=new Set([...document.querySelectorAll('[data-standing][open]')].map(e=>e.dataset.standing));const openQuestions=new Set([...document.querySelectorAll('[data-question-score][open]')].map(e=>e.dataset.questionScore));
 const historicalBanks=Array.isArray(state.historicalBanks)?state.historicalBanks:[];
 const includeArchived=typeof showArchivedBanks==='boolean'?showArchivedBanks:true;
 const knownSources=new Set([...state.banks,...historicalBanks].flatMap(b=>(b.questions||[]).flatMap(q=>q.sourceKeys||[q.sourceKey])).filter(Boolean)),unlinked=new Map();
 const banks=includeArchived?[...state.banks,...historicalBanks]:[...state.banks];
 for(const r of state.runs)if(r.sourceKey&&!knownSources.has(r.sourceKey)){if(!unlinked.has(r.sourceKey))unlinked.set(r.sourceKey,new Map());unlinked.get(r.sourceKey).set(EvalStandings.questionKey(r),{questionId:r.questionId,title:r.question,revision:r.revision,releaseHash:r.releaseHash,distributionHash:r.distributionHash,sourceKey:r.sourceKey});}
 const unlinkedOffset=banks.length;
 for(const [source,versions]of [...unlinked].sort(([a],[b])=>a.localeCompare(b)))banks.push({id:'history-source:'+source,name:tr('未关联题库')+' '+(banks.length-unlinkedOffset+1),historicalOnly:true,sourceNumber:banks.length-unlinkedOffset+1,questions:[...versions.values()]});
 if(!banks.some(b=>b.id===historyBankId))historyBankId=bankId;
 const selectedBank=banks.find(b=>b.id===historyBankId)||banks[0];
 $('#history-filter').innerHTML=banks.map(b=>`<option value="${esc(b.id)}">${esc(b.name)}</option>`).join('');$('#history-filter').value=selectedBank?.id||'';
 if($('#history-archived-wrap'))$('#history-archived-wrap').hidden=!historicalBanks.length&&!includeArchived;
 if($('#show-archived-banks'))$('#show-archived-banks').checked=includeArchived;
 if($('#show-archived-banks-label'))$('#show-archived-banks-label').textContent=historicalBanks.length?tr('显示历史题库 ({count})',{count:historicalBanks.length}):tr('显示历史题库');
 if($('#archived-bank-bar'))$('#archived-bank-bar').hidden=!selectedBank?.historicalSuite;
 if($('#archived-bank-meta')&&selectedBank?.historicalSuite)$('#archived-bank-meta').textContent=tr('正在查看只读历史题库；不需要时可清理该版本成绩与独占缓存。');
 if(typeof renderRegradeBanner==='function')renderRegradeBanner(selectedBank);
 historySourceNumber=selectedBank?.sourceNumber??null;
 const current=(selectedBank?.questions||[]).map(q=>({...q,questionId:q.questionId||q.key.split(':').pop().split('@')[0]}));
 const sources=new Set(current.flatMap(q=>q.sourceKeys||[q.sourceKey]).filter(Boolean));
 const runs=state.runs.filter(r=>r.sourceKey&&sources.has(r.sourceKey));
 const ids=new Set(current.map(q=>q.questionId));const versions=new Map(current.map(q=>[EvalStandings.questionKey(q),q]));
 for(const r of runs)if(ids.has(r.questionId)&&!versions.has(EvalStandings.questionKey(r)))versions.set(EvalStandings.questionKey(r),{questionId:r.questionId,title:r.question,revision:r.revision,releaseHash:r.releaseHash,distributionHash:r.distributionHash});
 $('#history-question').innerHTML=`<option value="" ${selectedBank?.historicalOnly?'disabled':''}>${tr(selectedBank?.historicalOnly?'题目与版本':selectedBank?.historicalSuite?'全部历史题目':'全部现行题目')}</option>`+[...versions].map(([k,q])=>`<option value="${esc(k)}">${esc(q.title)} · ${esc(q.revision)}${current.some(c=>EvalStandings.questionKey(c)===k)?'':' · '+tr('历史版本')}${q.distributionHash?' · '+esc(q.distributionHash.slice(0,6)):''}</option>`).join('');
 if(selectedBank?.historicalOnly&&!versions.has(historyQuestion))historyQuestion=versions.keys().next().value||'';
 if(!versions.has(historyQuestion))historyQuestion='';$('#history-question').value=historyQuestion;
 standingsQuestions=historyQuestion?[versions.get(historyQuestion)]:current;
 const eligible=runs.filter(r=>standingsQuestions.some(q=>EvalStandings.questionKey(q)===EvalStandings.questionKey(r)));
 const batches=new Map();for(const r of eligible){const k=r.batchId||r.runId;if(!batches.has(k))batches.set(k,[]);batches.get(k).push(r);}
 $('#history-batch').innerHTML=`<option value="">${tr('全部测试')}</option>`+[...batches].sort((a,b)=>Math.max(...b[1].map(EvalStandings.stamp))-Math.max(...a[1].map(EvalStandings.stamp))).map(([k,rs])=>`<option value="${esc(k)}">${esc(dateText(Math.max(...rs.map(EvalStandings.stamp))))} · ${rs.length} ${tr('份记录')} · ${esc(k.slice(0,8))}</option>`).join('');
 if(!batches.has(historyBatch))historyBatch='';$('#history-batch').value=historyBatch;
 const rows=historyBatch?batches.get(historyBatch):eligible;standingsRows=EvalStandings.aggregate(rows,standingsQuestions,scoreMode);
 $('#history-count').textContent=standingsRows.length||'';
 if($('#history-subtitle'))$('#history-subtitle').textContent=selectedBank?`${selectedBank.name} · ${standingsQuestions.length} ${tr('道题')}${selectedBank.description?' · '+tr(selectedBank.description):''}`:tr('选一个题库，看看谁更适合你的工作。');
 $('#standings-note').textContent=state.runs.filter(r=>r.recordError).map(r=>r.runId+': '+tr(r.recordError)).join(' ')+' '+(selectedBank?.historicalSuite?tr('历史版本题库（只读）；旧成绩完整保留，不与当前默认题库混算。')+' '+(selectedBank.partialSuite?tr('仅包含本机已安装的历史题目。')+' ':''):'')+(selectedBank?.historicalOnly?tr('题库已不在当前目录；旧成绩按原来源单独保留，请选择题目版本查看，不与新题库合并。')+' ':'')+(current.some(q=>q.cached)?tr('按最近核验的题库版本显示；开始评测时检查在线更新。')+' ':'')+(current.some(q=>q.unresolved)?tr('无法核对现行题库版本；可在高级筛选中查看已安装版本，版本之间不混算。')+' ':'')+standingsQuestions.length+' '+tr('道题')+' · '+tr(scoreMode==='latest'?'每题取最近一次有效成绩，补测自动合并。':'每题先取有效作答平均分，再合计；重复测试不增加题目权重。');
 const chartMeta=typeof renderHistoryCharts==='function'?renderHistoryCharts(standingsRows):{costFrontier:new Set(),timeFrontier:new Set(),entries:[]};
 const kpiBox=$('#history-kpis');
 if(kpiBox){
  if(!standingsRows.length){kpiBox.hidden=true;kpiBox.innerHTML='';}
  else{
   const top=standingsRows[0],topPct=top.required?(top.total/top.required*100).toFixed(1)+'%':'0%',completeCount=standingsRows.filter(x=>x.complete).length;
   const entries=chartMeta.entries||[];
   const completeEntries=entries.filter(e=>e.complete);
   const speedPool=(completeEntries.length?completeEntries:entries).filter(e=>e.avgDurationSeconds!=null).sort((a,b)=>a.avgDurationSeconds-b.avgDurationSeconds);
   const costPool=(completeEntries.length?completeEntries:entries).filter(e=>e.avgCostUSD!=null).sort((a,b)=>a.avgCostUSD-b.avgCostUSD);
   const fastest=speedPool[0],cheapest=costPool[0];
   const fmtShortDur=s=>typeof EvalCharts!=='undefined'?EvalCharts.fmtDurationShort(s):fmtDur(s);
   const fmtShortCost=u=>typeof EvalCharts!=='undefined'?EvalCharts.fmtCostShort(u):'$'+u.toFixed(2);
   const card2=fastest
    ?`<div class="kpi-card"><div class="kpi-label">${esc(tr('最快单题耗时'))}</div><div class="kpi-value">${esc(fmtShortDur(fastest.avgDurationSeconds))} <span class="hint">/ ${esc(tr('题'))}</span></div><div class="kpi-sub">${esc(fastest.name)} · ${fastest.scorePct.toFixed(1)}%</div></div>`
    :`<div class="kpi-card"><div class="kpi-label">${esc(tr('参评配置'))}</div><div class="kpi-value">${standingsRows.length}</div><div class="kpi-sub">${esc(completeCount?tr('{count} 组已测齐',{count:completeCount}):tr('尚无完整测齐配置'))}</div></div>`;
   const card3=cheapest
    ?`<div class="kpi-card"><div class="kpi-label">${esc(tr('最低单题费用'))}</div><div class="kpi-value">${esc(fmtShortCost(cheapest.avgCostUSD))} <span class="hint">/ ${esc(tr('题'))}</span></div><div class="kpi-sub">${esc(cheapest.name)} · ${cheapest.scorePct.toFixed(1)}%</div></div>`
    :`<div class="kpi-card"><div class="kpi-label">${esc(tr('最高分耗时 / 费用'))}</div><div class="kpi-value">${esc(top.totalDurationSeconds==null?tr('未知'):fmtDur(top.totalDurationSeconds))}</div><div class="kpi-sub">${esc(top.totalTokens==null?tr('未知'):EvalStandings.formatTokens(top.totalTokens)+' tokens')} · ${esc(top.costUSD==null?tr('未知'):'$'+top.costUSD.toFixed(2))}</div></div>`;
   kpiBox.hidden=false;
   kpiBox.innerHTML=`<div class="kpi-card"><div class="kpi-label">${esc(tr('当前最高分'))}</div><div class="kpi-value">${scoreText(top.total)} <span class="hint">/ ${top.required} · ${topPct}</span></div><div class="kpi-sub">${esc(modelName(top))} · ${esc(effLbl(top.effort,top.executedEfforts))}</div></div>${card2}${card3}<div class="kpi-card"><div class="kpi-label">${esc(tr('题库与参评规模'))}</div><div class="kpi-value">${standingsQuestions.length} ${esc(tr('道题'))} <span class="hint">· ${standingsRows.length} ${esc(tr('组'))}</span></div><div class="kpi-sub">${esc(completeCount?tr('{count} 组已测齐',{count:completeCount}):tr('尚无完整测齐配置'))} · ${esc(tr(scoreMode==='latest'?'最新成绩':'历次平均'))}</div></div>`;
  }
 }
 const entriesByKey=new Map(chartMeta.entries.map(entry=>[entry.key,entry]));
 const canTopupBank=Boolean(selectedBank&&!selectedBank.historicalOnly&&!selectedBank.historicalSuite&&state.banks.some(b=>b.id===selectedBank.id));
 const historyMap=canTopupBank&&typeof bankStandingsMap==='function'?bankStandingsMap(selectedBank):null;
 const historyOv=canTopupBank&&typeof bankCoverageOverview==='function'&&historyMap?bankCoverageOverview(selectedBank,historyMap,{allPermissions:true}):null;
 const topupAllBtn=$('#history-topup-all');
 if(topupAllBtn){
  const showTopup=Boolean(historyOv?.incompleteConnectable?.length&&historyOv.totalMissingPairs>0);
  topupAllBtn.hidden=!showTopup;
  if(showTopup)topupAllBtn.textContent=tr('补齐缺失 ({pairs} 次)',{pairs:historyOv.totalMissingPairs});
 }
 const cleanupBar=$('#history-cleanup-bar');
 if(cleanupBar){
  const failedRuns=eligible.filter(r=>['failed','environment_invalid'].includes(r.status)&&typeof r.runId==='string'&&r.runId);
  const failedConfigs=[];
  if(canTopupBank&&failedRuns.length&&typeof connectableCatalogRow==='function'&&typeof pickKey==='function'){
   const seenFailCfg=new Set();
   for(const fr of failedRuns){
    const m=connectableCatalogRow(fr);if(!m||!m.efforts.includes(fr.effort))continue;
    const fast=fr.fast==='ultrafast'&&m.ultrafast?'ultrafast':fr.fast===true&&m.fast?true:false;
    const ck=EvalStandings.configKey({model:m.model,harness:m.harness,provider:m.provider,effort:fr.effort,...(fast?{fast}:{}),...(fr.permissionMode?{permissionMode:fr.permissionMode}:{})});
    if(seenFailCfg.has(ck))continue;
    const cov=typeof effortCoverage==='function'&&historyMap?effortCoverage({model:m.model,harness:m.harness,provider:m.provider,agentDeviceId:m.agentDeviceId,fast},fr.effort,historyMap,fr.permissionMode||null):null;
    if(cov&&cov.complete)continue;
    seenFailCfg.add(ck);
    failedConfigs.push({m,effort:fr.effort,fast,permissionMode:fr.permissionMode});
   }
  }
  const batchRuns=historyBatch?(batches.get(historyBatch)||[]).filter(r=>typeof r.runId==='string'&&r.runId):[];
  const showCleanup=!selectedBank?.historicalOnly&&!selectedBank?.historicalSuite&&(failedRuns.length>0||batchRuns.length>0);
  cleanupBar.hidden=!showCleanup;
  if(showCleanup){
   const metaParts=[];
   if(failedRuns.length)metaParts.push(tr('发现 {count} 条失败/受阻记录',{count:failedRuns.length}));
   if(batchRuns.length)metaParts.push(tr('当前已选批次包含 {count} 条记录',{count:batchRuns.length}));
   if($('#history-cleanup-meta'))$('#history-cleanup-meta').textContent=metaParts.join(' · ');
   const rerunBtn=$('#history-rerun-failed'),delFailBtn=$('#history-delete-failed'),delBatchBtn=$('#history-delete-batch');
   if(rerunBtn){
    rerunBtn.hidden=!failedConfigs.length;
    if(failedConfigs.length){
     // One run can only express a single permission mode and one speed mode per model, so split the
     // failed configs into compatible groups and load the first; the rest stay available on the next click.
     const rerunGroups=[];
     for(const c of failedConfigs){
      const perm=c.permissionMode||'';
      const g=rerunGroups.find(x=>x.perm===perm&&!x.items.some(y=>pickKey(y.m)===pickKey(c.m)&&y.fast!==c.fast));
      if(g)g.items.push(c);else rerunGroups.push({perm,items:[c]});
     }
     const firstGroup=rerunGroups[0];
     rerunBtn.textContent=rerunGroups.length>1?tr('重测失败/受阻 ({count} 组，分 {batches} 批)',{count:failedConfigs.length,batches:rerunGroups.length}):tr('重测失败/受阻 ({count} 组)',{count:failedConfigs.length});
     rerunBtn.onclick=()=>loadConfigsForTopup(selectedBank,firstGroup.items,{switchTab:true,permissionMode:firstGroup.perm||undefined,noticeText:rerunGroups.length>1?tr('已载入第 1/{batches} 批（{count} 组配置，权限或速度模式一致），仅补测缺失题目；其余配置请在本批完成后再次点击重测',{batches:rerunGroups.length,count:firstGroup.items.length}):tr('已载入 {count} 组含失败/受阻记录的配置，仅补测缺失题目',{count:failedConfigs.length})});
    }
   }
   if(delFailBtn){
    delFailBtn.hidden=!failedRuns.length;
    if(failedRuns.length){
     delFailBtn.textContent=tr('清理失败记录 ({count})',{count:failedRuns.length});
     delFailBtn.onclick=()=>openDeleteRunsDialog(failedRuns.map(r=>r.runId),tr('确定清理当前题库下的 {count} 条失败/环境受阻记录吗？所有已评分成绩都会完整保留。',{count:failedRuns.length}));
    }
   }
   if(delBatchBtn){
    delBatchBtn.hidden=!batchRuns.length;
    if(batchRuns.length){
     delBatchBtn.textContent=tr('删除该批次 ({count} 份)',{count:batchRuns.length});
     delBatchBtn.onclick=()=>openDeleteRunsDialog(batchRuns.map(r=>r.runId),tr('确定删除所选批次（{batch}）下的 {count} 条记录吗？',{batch:historyBatch.slice(0,8),count:batchRuns.length}));
    }
   }
  }
 }
 $('#history').innerHTML=standingsRows.map((r,i)=>{
  const pct=r.required?Math.min(100,Math.max(0,r.total/r.required*100)):0,ratio=r.required?r.total/r.required:0,tone=toneOf(r.answered?ratio:null),rankText=r.complete?String(i+1):'—';
  const frontierTag=chartMeta.costFrontier?.has(r.key)?`<span class="pill tone-high" title="${esc(tr('同等单题费用下得分最高'))}">★ ${esc(tr('性价比前沿'))}</span>`:chartMeta.timeFrontier?.has(r.key)?`<span class="pill tone-info" title="${esc(tr('同等单题耗时下得分最高'))}">★ ${esc(tr('速度前沿'))}</span>`:'';
  const rBadge=typeof routeBadgeHtml==='function'?routeBadgeHtml(r):'';
  const tags=frontierTag+rBadge+[effLbl(r.effort,r.executedEfforts),...EvalStandings.configTags(r,tr)].filter(Boolean).map(t=>`<span class="pill subtle">${esc(t)}</span>`).join('')+(r.interruptedCount?`<span class="pill tone-mid" title="${esc(r.interruptedGapSeconds>0?tr('含应用重启中断（停机约 {gap}）',{gap:fmtDur(r.interruptedGapSeconds)}):tr('含应用重启中断'))}">${esc(tr('含重启中断'))}</span>`:'');
  const miniStrip=r.details.length>1?`<div class="mini-strip" aria-hidden="true">${r.details.map(d=>`<span class="mini-cell ${toneOf(d.score)}" title="${esc((d.question.title||d.question.questionId)+' · '+(d.score==null?tr('待补测'):scoreText(d.score)+' / 1'))}"></span>`).join('')}</div>`:'';
  const {avgDurationSeconds:avgDur,avgCostUSD:avgCost}=entriesByKey.get(r.key)||{};
  const fmtS=s=>typeof EvalCharts!=='undefined'?EvalCharts.fmtDurationShort(s):fmtDur(s);
  const fmtC=u=>typeof EvalCharts!=='undefined'?EvalCharts.fmtCostShort(u):'$'+u.toFixed(2);
  const fmtCTot=u=>typeof EvalCharts!=='undefined'?EvalCharts.fmtCostTotal(u):'$'+u.toFixed(2);
  const statLines=[avgDur==null?(r.totalDurationSeconds==null?null:fmtDur(r.totalDurationSeconds)):`${fmtS(avgDur)}/${tr('题')} (${fmtDur(r.totalDurationSeconds)})`,r.totalTokens==null?null:`${EvalStandings.formatTokens(r.totalTokens)} tok`,avgCost==null?(r.costUSD==null?null:fmtCTot(r.costUSD)):`${fmtC(avgCost)}/${tr('题')} (${fmtCTot(r.costUSD)})`].filter(Boolean);
  const subEngine=engLbl(r),subProv=provName(r),showSubEngine=subEngine&&!(r.harness==='acp'&&subProv.toLowerCase().includes(subEngine.toLowerCase()));
  const costDetailText=r.costUSD==null
   ?(r.costKnownCount>0&&r.answered>0?`${tr('未知')} (${tr('已记录 {known}/{total} 题费用',{known:r.costKnownCount,total:r.answered})})`:tr('未知'))
   :(esc(fmtCTot(r.costUSD))+(r.costApproximate?' ('+tr('官方牌价折算')+')':''));
  // The row's agentDeviceIds only covers counted attempts; check every attempt so history from other devices is labelled too.
  const showAttemptDevice=(Array.isArray(r.agentDeviceIds)&&r.agentDeviceIds.length>1)||new Set(r.details.flatMap(d=>d.records.map(x=>x.agentDeviceId||'local'))).size>1;
  let topupBar='';
  if(canTopupBank&&!historyQuestion&&!historyBatch&&typeof connectableCatalogRow==='function'&&typeof effortCoverage==='function'&&typeof pickKey==='function'&&historyMap){
   const cm=connectableCatalogRow(r);
   if(cm){
    const fastOk=!r.fast||(r.fast==='ultrafast'?cm.ultrafast===true:r.fast===true&&cm.fast===true);
    const missBtn=!r.complete&&fastOk&&cm.efforts.includes(r.effort)?`<button type="button" class="small primary standing-topup-btn" data-topup-row="${esc(r.key)}">${esc(tr('补测缺题 (+{count})',{count:Math.max(1,r.required-r.answered)}))}</button>`:'';
    const permForRow=r.permissionMode||null;
    const untestedEfforts=fastOk?cm.efforts.filter(e=>e!==r.effort&&effortCoverage({model:cm.model,harness:cm.harness,provider:cm.provider,agentDeviceId:cm.agentDeviceId,fast:r.fast||false},e,historyMap,permForRow).answered===0):[];
    const fastAttr=r.fast==='ultrafast'?'ultrafast':r.fast===true?'fast':'';
    const effChips=untestedEfforts.length?`<div class="standing-effort-chips"><span class="hint">${esc(tr('补充强度'))}</span>${untestedEfforts.map(e=>`<button type="button" class="chip" data-topup-model="${esc(pickKey(cm))}" data-topup-effort="${esc(e)}" data-topup-fast="${fastAttr}" data-topup-perm="${esc(r.permissionMode||'')}">+ ${esc(typeof effortLabel==='function'?effortLabel(cm,e):e)}</button>`).join('')}</div>`:'';
    if(missBtn||effChips)topupBar=`<div class="standing-topup-bar">${missBtn}${effChips}</div>`;
   }
  }
  return `<details class="standing" data-standing="${esc(r.key)}" ${open.has(r.key)?'open':''}><summary><span class="rank${r.complete&&i===0?' rank-1':''}">${rankText}</span><span class="standing-model"><span class="standing-head-row"><strong>${esc(modelName(r))}</strong>${tags}</span><span class="standing-sub">${[showSubEngine?esc(subEngine):'',esc(subProv),esc(dateText(r.updatedAt)),`${r.attempts} ${esc(tr('份记录'))}`].filter(Boolean).join(' · ')}</span>${miniStrip}</span><span class="standing-stats">${statLines.length?statLines.map(l=>`<span>${esc(l)}</span>`).join(''):`<span>${esc(tr('费用未知'))}</span>`}</span><span class="standing-score standing-score-col"><span class="standing-score-line"><strong>${scoreText(r.total)}</strong><span class="score-denom">/ ${r.required}</span><span class="pill ${tone}">${pct.toFixed(0)}%</span></span><span class="score-bar"><span class="score-fill ${tone}" style="width:${pct.toFixed(1)}%"></span></span><small>${r.complete?tr('已测齐'):tr('已得分')+' · '+tr('已测')+' '+r.answered+' / '+r.required}</small></span><span class="standing-chevron" aria-hidden="true">⌄</span></summary><div class="standing-details">${topupBar}<p class="hint">${tr('耗时')}：${r.totalDurationSeconds==null?tr('未知'):esc(fmtDur(r.totalDurationSeconds))} · ${tr('Token 用量')}：${r.totalTokens==null?tr('未知'):esc(EvalStandings.formatTokens(r.totalTokens))} · ${tr('费用 USD')}：${costDetailText} · ${tr('未知费用不记零；完整成绩与未测齐成绩分开排序。')}</p>${r.details.map(d=>`<details class="question-scores" data-question-score="${esc(r.key+EvalStandings.questionKey(d.question))}" ${openQuestions.has(r.key+EvalStandings.questionKey(d.question))?'open':''}><summary><span>${esc(d.question.title||d.question.questionId)}${d.metrics?`<small>${d.metrics.map(m=>esc(EvalStandings.formatMetric(m,tr('未过门禁')))).join(' · ')}</small>`:''}</span><span>${d.score==null?tr('待补测'):scoreText(d.score)+' / 1'}${d.recentBlocked?' · '+tr('最近一次环境受阻'):''}<small>${d.records.length} ${tr('份记录')}</small></span></summary>${d.records.length?d.records.map(x=>`<div class="attempt"><span>${esc(dateText(EvalStandings.stamp(x)))} · ${x.status==='graded'?scoreText(EvalStandings.value(x))+' / 1':esc(window.evalRunStatus(x.status))}${showAttemptDevice?' · '+esc(deviceDisplayName(x.agentDeviceId,x.provider)):''}${d.selected.includes(x)?' · '+tr('已计入'):''}${x.interrupted?' · '+esc(tr('含重启中断')):''}${x.metrics?`<small>${x.metrics.map(m=>esc(EvalStandings.formatMetric(m,tr('未过门禁')))).join(' · ')}</small>`:''}</span><button class="quiet" data-detail="${esc(x.runId)}">${tr('详情')}</button></div>`).join(''):`<p class="hint">${tr('尚无此版本的有效成绩')}</p>`}</details>`).join('')}</div></details>`;
 }).join('')||`<p class="empty">${tr('这个题库还没有成绩。开始评测后，模型总成绩会显示在这里。')}</p>`;
 if(typeof renderHistoryMatrix==='function')renderHistoryMatrix(standingsRows,standingsQuestions);
 if(typeof openRunDetail==='function'){
  for(const b of document.querySelectorAll('[data-detail]'))b.onclick=()=>openRunDetail(state.runs.find(x=>x.runId===b.dataset.detail));
  for(const b of document.querySelectorAll('[data-run-detail]'))b.onclick=()=>openRunDetail(state.runs.find(x=>x.runId===b.dataset.runDetail));
 }
 const canShare=standingsRows.some(r=>r.attempts);
 $('#export').disabled=!canShare;
 if($('#share-card'))$('#share-card').disabled=!canShare;
}
const settledStatus=s=>['graded','failed','cancelled','environment_invalid'].includes(s);
function questionTitle(key){const q=state.banks.flatMap(b=>b.questions||[]).find(q=>questionMatches(q,key));if(q)return q.title;const id=key?.split(':').pop()?.split('@')[0];return tr(({audio:'音频重采样',island:'灵动岛交互',recovery:'自动恢复',composer:'输入框发送','mobile-stream-order':'手机消息顺序','remote-files-bughunt':'远程文件','task-switch-cache':'消息缓存'})[id]||key?.split(':').pop()||'正在准备题目');}
function modelTitle(item){const model=state.models.find(m=>m.model===item.model&&(!item.harness||m.harness===item.harness)&&(!item.provider||m.provider===item.provider)&&(m.agentDeviceId||'')===(item.agentDeviceId||''))||state.models.find(m=>m.model===item.model&&(!item.harness||m.harness===item.harness)&&(!item.provider||m.provider===item.provider));const eng=(item.harness||model?.harness)==='acp'&&model?.harnessName?model.harnessName:engineLabel(item.harness||model?.harness),prov=providerDisplayName(item),showEng=eng&&!((item.harness||model?.harness)==='acp'&&model?.harnessName&&prov.toLowerCase().includes(eng.toLowerCase()));return [model?.label||item.model,item.effort?displayEffort(model,item.effort,item.executedEfforts?.length?item.executedEfforts:item.executedEffort):'',...EvalStandings.configTags(item,tr),showEng?eng:'',prov].filter(Boolean).join(' · ');}
function duration(s){return Number.isFinite(s)?Math.round(s)+' s':tr('未知');}
function elapsed(at){return typeof at==='number'&&at>0?duration(Math.max(0,(Date.now()-at)/1000)):tr('等待开始');}
function renderJob(){
 const j=state.job,show=!!j?.items&&(!j.id||j.id!==dismissedJobId),locked=busy||show;
 $('#cancel-preparation').hidden=!busy||show;$('#setup').hidden=locked;$('#setup').disabled=locked;$('footer').hidden=locked;$('#execution').hidden=!show;$('#tab-run').textContent=tr(show?'评测进度':'开始评测');
 if(!show)return;
 $('#download-panel').hidden=true;
 const terminal=['completed','cancelled'].includes(j.status),labels={recovering:'正在自动恢复',awaiting_confirmation:'等待主任务确认',stopping:'正在停止评测',coordinating:'主任务正在协调',permission:'等待授权',preparing:'正在准备作答目录',queued:'等待模型开始',answering:'模型正在作答',grading:'正在独立评分',reconciling:'正在核对执行状态',blocked:'评测暂停，需要处理'};
 const stage=tr(j.status==='completed'?'评测已结束':j.status==='cancelled'?'已停止评测':labels[j.phase]||'正在准备评测');
 const cfgKey=item=>JSON.stringify([item.model,item.harness,item.provider,item.effort,item.agentDeviceId||'',item.fast==='ultrafast'?'ultrafast':item.fast===true?'fast':'']);
 const activeItems=j.items.filter(x=>!(x.status==='cancelled'&&x.removedByUser));
 const displayItems=activeItems.length?activeItems:j.items;
 const total=j.total??displayItems.length,finished=j.finished??displayItems.filter(x=>settledStatus(x.status)).length;
 $('#job-state').textContent=j.phase==='answering'?tr('评测进行中'):stage;$('#job-count').textContent=`${finished} / ${total}`;$('#job-meter').max=Math.max(1,total);$('#job-meter').value=finished;
 const pillsEl=$('#job-status-pills');
 if(pillsEl){
  const gradedN=j.counts?.graded??displayItems.filter(x=>x.status==='graded').length;
  const runningN=j.counts?.running??displayItems.filter(x=>!x.cancelRequested&&['running','queued','grading','awaiting_confirmation','queue_paused'].includes(x.status)).length;
  const deferredN=j.counts?.deferredTiming??displayItems.filter(x=>x.deferredTimingGrade&&x.status!=='blocked'&&!settledStatus(x.status)&&!x.cancelRequested).length;
  const pendingN=j.counts?.pending??displayItems.filter(x=>!settledStatus(x.status)&&!x.cancelRequested&&!x.deferredTimingGrade&&['pending','completed'].includes(x.status)).length;
  const issueN=(j.counts?.blocked??displayItems.filter(x=>x.status==='blocked').length)+(j.counts?.failed??displayItems.filter(x=>x.status==='failed').length)+(j.counts?.environmentInvalid??displayItems.filter(x=>x.status==='environment_invalid').length);
  const pills=[
   gradedN>0?`<span class="pill tone-high">${esc(tr('已评分 {count}',{count:gradedN}))}</span>`:'',
   runningN>0?`<span class="pill tone-info">${esc(tr('正在作答 {count}',{count:runningN}))}</span>`:'',
   deferredN>0?`<span class="pill tone-mid" title="${esc(tr('这些计时题已交卷并释放了 Worker 槽位，将在本机无并发作答时自动串行评分以保证计时准确'))}">${esc(tr('等待空闲计时 {count}（已释放槽位）',{count:deferredN}))}</span>`:'',
   pendingN>0?`<span class="pill subtle">${esc(tr('待派发 {count}',{count:pendingN}))}</span>`:'',
   issueN>0?`<span class="pill tone-low">${esc(tr('受阻/失败 {count}',{count:issueN}))}</span>`:'',
  ].filter(Boolean);
  pillsEl.hidden=!pills.length;
  pillsEl.innerHTML=pills.join('');
 }
 const matchQ=(q,key)=>!!q&&!!key&&(q.key===key||q.installedKey===key||(!String(q.key||'').includes(':')&&String(key).endsWith(':'+q.key)));
 const banks=(state.banks||[]).filter(b=>displayItems.some(i=>b.questions?.some(q=>matchQ(q,i.question)))).map(b=>b.name),configCount=new Set(displayItems.map(cfgKey)).size;
 const permText=mode=>tr(mode==='bypassPermissions'?'完全权限':'Auto 审批');
 $('#job-config').textContent=([...new Set(banks)].join('、')||tr('本次评测'))+` · ${new Set(displayItems.map(i=>i.question)).size} ${tr('道题')} × ${configCount} ${tr('组模型配置')}`+(j.permissionPinned&&j.permissionMode?' · '+permText(j.permissionMode):'');
 const fmtTok=n=>!Number.isFinite(n)||n<=0?tr('未知'):n>=1e6?(n/1e6).toFixed(2)+'M':n>=1e3?(n/1e3).toFixed(1)+'K':String(Math.round(n));
 const fmtDur=s=>{if(!Number.isFinite(s)||s<0)return null;const r=Math.round(s);return r<60?r+' s':`${Math.floor(r/60)}m ${r%60}s`;};
 const parseScore=x=>{if(x==null)return null;if(typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=1)return x;const p=String(x).split('/').map(Number);const n=p.length===2?p[0]/p[1]:p[0];return Number.isFinite(n)&&n>=0&&n<=1?n:null;};
 const toneOf=n=>n==null?'tone-neutral':n>=0.8?'tone-high':n>=0.4?'tone-mid':'tone-low';
 const runsById=new Map((state.runs||[]).filter(r=>r?.runId).map(r=>[r.runId,r]));
 const resolvedItem=item=>{const r=item.runId?runsById.get(item.runId):null;const scoreVal=item.status==='graded'?parseScore(item.scoreExact??item.score??r?.scoreExact??r?.score):null;const metrics=Array.isArray(item.metrics)&&item.metrics.length?item.metrics:Array.isArray(r?.metrics)&&r.metrics.length?r.metrics:null;const durationSeconds=Number.isFinite(item.durationSeconds)?item.durationSeconds:Number.isFinite(r?.durationSeconds)?r.durationSeconds:null;const totalTokens=Number.isFinite(item.totalTokens)&&item.totalTokens>0?item.totalTokens:Number.isFinite(r?.totalTokens)&&r.totalTokens>0?r.totalTokens:null;const costUSD=Number.isFinite(item.costUSD)?item.costUSD:Number.isFinite(r?.costUSD)?r.costUSD:null;const executedEffort=item.executedEffort||r?.executedEffort||null;const interrupted=item.interrupted===true||r?.interrupted===true;const interruptedGapSeconds=Number.isFinite(item.interruptedGapSeconds)?item.interruptedGapSeconds:Number.isFinite(r?.interruptedGapSeconds)?r.interruptedGapSeconds:null;return {run:r,scoreVal,metrics,durationSeconds,totalTokens,costUSD,executedEffort,interrupted,interruptedGapSeconds};};
 const formatMetrics=ms=>ms&&typeof EvalStandings!=='undefined'?ms.map(m=>EvalStandings.formatMetric(m,tr('未过门禁'))).filter(Boolean).join(' · '):'';
 // Live per-configuration scoreboard (updates in real time as each item grades).
 const cfgGroups=new Map();
 for(const item of j.items){
  const ck=cfgKey(item);
  if(!cfgGroups.has(ck))cfgGroups.set(ck,{key:ck,item,executedEfforts:new Set(),activeTotal:0,allTotal:0,graded:0,earned:0,unsettled:0,stopping:0,cancelledRemoved:0,durSum:0,durAll:true,tokSum:0,tokAll:true,costSum:0,costAll:true});
  const g=cfgGroups.get(ck),info=resolvedItem(item);
  if(info.executedEffort&&info.executedEffort!=='default'&&info.executedEffort!==item.effort)g.executedEfforts.add(info.executedEffort);
  g.allTotal++;
  if(item.status==='cancelled'&&item.removedByUser){g.cancelledRemoved++;}
  else{
   g.activeTotal++;
   if(item.cancelRequested&&!settledStatus(item.status))g.stopping++;
   else if(!settledStatus(item.status))g.unsettled++;
  }
  if(info.scoreVal!=null){
   g.graded++;g.earned+=info.scoreVal;
   if(info.durationSeconds!=null)g.durSum+=info.durationSeconds;else g.durAll=false;
   if(info.totalTokens!=null)g.tokSum+=info.totalTokens;else g.tokAll=false;
   if(info.costUSD!=null)g.costSum+=info.costUSD;else g.costAll=false;
  }
 }
 const boardRows=[...cfgGroups.values()].filter(g=>g.activeTotal>0||!activeItems.length).map(g=>({...g,total:g.activeTotal>0?g.activeTotal:g.allTotal,removed:g.unsettled===0&&g.stopping===0&&g.cancelledRemoved>0})).sort((a,b)=>(a.removed===b.removed?0:a.removed?1:-1)||b.earned-a.earned||b.graded-a.graded);
 const canMod=j.canModifyModels===true&&!terminal;
 const modelsHead=$('#job-models-head'),modelsMeta=$('#job-models-meta'),addBtn=$('#job-add-model');
 if(modelsHead)modelsHead.hidden=!boardRows.length&&!canMod;
 if(modelsMeta){const activeCfgCount=boardRows.filter(g=>!g.removed).length;modelsMeta.textContent=boardRows.length?tr('{count} 组配置',{count:activeCfgCount||boardRows.length}):'';}
 if(addBtn)addBtn.hidden=!canMod;
 const boardEl=$('#job-scoreboard');
 if(boardEl){
  boardEl.hidden=!boardRows.length;
  let activeRank=0;
  boardEl.innerHTML=boardRows.map(g=>{
   if(!g.removed)activeRank++;
   const itemForTitle=g.executedEfforts.size?{...g.item,executedEfforts:[...g.executedEfforts]}:g.item;
   const earnedPct=g.total?Math.min(100,g.earned/g.total*100):0,gradedPct=g.total?Math.min(100,g.graded/g.total*100):0,avg=g.graded?g.earned/g.graded:null,tone=toneOf(g.graded?(terminal||g.removed?g.earned/g.total:avg):null);
   const meta=[`${tr('已评')} ${g.graded} / ${g.total}`,avg!=null&&!terminal&&!g.removed?`${tr('当前均分')} ${avg.toFixed(2)}`:null,g.graded&&g.durAll?`${tr('耗时')} ${fmtDur(g.durSum)}`:null,g.graded&&g.tokAll?`${fmtTok(g.tokSum)} tokens`:null,g.graded&&g.costAll?`$${g.costSum.toFixed(2)}`:null].filter(Boolean);
   const valueHtml=g.graded?`<b>${g.earned.toFixed(2)}</b><span class="score-denom">/ ${g.total}</span><span class="pill live-score-pct ${tone}">${earnedPct.toFixed(0)}%</span>`:`<b>—</b><span class="score-denom">/ ${g.total}</span>`;
   const statusBadge=g.stopping>0?`<span class="pill tone-mid">${esc(tr('正在移除…'))}</span>`:g.removed?`<span class="pill subtle">${esc(tr(g.graded?'已移除 · 保留已评':'已移除'))}</span>`:'';
   const rBadge=typeof routeBadgeHtml==='function'?routeBadgeHtml(g.item):'';
   const removeBtn=canMod&&g.unsettled>0?`<button type="button" class="quiet live-remove-btn" data-job-remove="${esc(g.key)}" aria-label="${esc(tr('移除')+' '+modelTitle(itemForTitle))}">${esc(tr('移除'))}</button>`:'';
   return `<article class="live-score-card${g.removed?' is-removed':''}"><div class="live-score-top"><div class="live-score-model">${boardRows.length>1&&!g.removed?`<span class="pill subtle">#${activeRank}</span>`:''}<strong>${esc(modelTitle(itemForTitle))}</strong>${rBadge}${statusBadge}</div><div class="live-score-value">${valueHtml}</div></div><div class="score-bar"><div class="score-graded" style="width:${gradedPct.toFixed(1)}%"></div><div class="score-fill ${tone}" style="width:${earnedPct.toFixed(1)}%"></div></div><div class="live-score-foot"><div class="live-score-meta">${meta.map(x=>`<span>${esc(x)}</span>`).join('')||`<span>${esc(tr('等待首题评分'))}</span>`}</div>${removeBtn}</div></article>`;
  }).join('');
 }
 if(typeof document!=='undefined'&&typeof removeJobConfig==='function'){for(const b of document.querySelectorAll('[data-job-remove]'))b.onclick=()=>removeJobConfig(b.dataset.jobRemove,b);}
 // Live coordinator status strip (always visible when coordinator or usage info exists).
 const coord=j.coordinator,hasCoord=!!(j.coordinatorTaskId||coord||j.capacity||j.coordinatorUsage);
 const coordBar=$('#coordinator-bar');
 if(coordBar){
  coordBar.hidden=!hasCoord;
  const dot=$('#coordinator-dot'),st=$('#coordinator-status-text'),vis=$('#coordinator-visibility'),btn=$('#inspect-coordinator'),visBtn=$('#toggle-coordinator-hidden'),wavesEl=$('#coordinator-waves');
  const coordWorking=!terminal&&(coord?.leadWorking||['preparing','coordinating','answering','grading','stopping','recovering'].includes(j.phase));
  const coordWarn=j.phase==='awaiting_confirmation'||j.phase==='permission'||j.phase==='blocked'||coord?.waitingForUser;
  if(dot)dot.className='status-dot '+(coordWarn?'dot-warn is-pulse':coordWorking?'dot-running is-pulse':j.status==='completed'?'dot-done':'dot-idle');
  const coordLabel=j.status==='completed'?'主控任务 · 已完成':j.status==='cancelled'?'主控任务 · 已停止':coordWarn?'主控任务 · 等待处理':coordWorking?'主控任务 · 运行中':'主控任务 · 待命';
  if(st)st.textContent=tr(coordLabel);
  if(vis){vis.hidden=!coord;if(coord)vis.textContent=tr(coord.hidden?'后台隐藏':'侧栏可见');}
  if(visBtn){visBtn.hidden=!(coord&&state.canToggleHidden===true);if(coord)visBtn.textContent=tr(coord.hidden?'显示到侧栏':'隐藏回后台');}
  if(btn){btn.hidden=!j.coordinatorTaskId;btn.textContent=state.canOpenTask?tr('打开主控任务')+' ↗':tr('查看主控任务');}
  const coords=Array.isArray(j.coordinators)?j.coordinators:[];
  if(wavesEl){
   wavesEl.hidden=coords.length<2;
   wavesEl.innerHTML=coords.length>1?coords.map(c=>`<button type="button" class="coord-wave-btn" data-open-coordinator="${esc(c.taskId)}">${esc(c.waveIndex===0?tr('主控 #{n}',{n:1}):tr('追加 #{n}',{n:c.waveIndex+1}))}${c.activeCount?` (${c.activeCount}/${c.totalCount})`:''}${state.canOpenTask?' ↗':''}</button>`).join(''):'';
   if(typeof document!=='undefined'&&typeof openOrInspectCoordinator==='function'){for(const wb of document.querySelectorAll('[data-open-coordinator]'))wb.onclick=()=>openOrInspectCoordinator(wb.dataset.openCoordinator);}
  }
 }
 const usage=j.coordinatorUsage;$('#job-usage').textContent=(j.capacity?`${tr('并发上限')} ${j.capacity.hardLimit} · `:'')+`${tr('协调 Token')}：${fmtTok(usage?.tokens)} · ${tr('协调费用 USD')}：${usage?.costUSD==null?tr('未知'):(usage.approximate?tr('约')+' ':'')+'$'+usage.costUSD} (${tr('单列，不计入模型作答费用')})`;
 const running=j.items.filter(x=>!x.cancelRequested&&['running','grading','awaiting_confirmation'].includes(x.status));
 const active=j.items.find(x=>!x.cancelRequested&&x.runId&&x.runId===j.currentRunId)||j.items.find(x=>!x.cancelRequested&&['running','grading'].includes(x.status))||j.items.find(x=>!x.cancelRequested&&!settledStatus(x.status)&&x.status!=='blocked');
 $('#current-test').hidden=terminal||!active;$('#current-stage').textContent=stage+(running.length?' · '+tr('{count} 份同时作答',{count:running.length}):'');$('#current-question').textContent=active?questionTitle(active.question):'';$('#current-model').textContent=active?modelTitle(active):'';
 $('#current-test').hidden=terminal||!active||running.length>1;
 $('#active-tests').innerHTML=terminal||running.length<2?'':running.map(i=>`<article class="active-answer"><strong>${esc(questionTitle(i.question))}</strong><p class="hint">${esc(modelTitle(i))} ${typeof routeBadgeHtml==='function'?routeBadgeHtml(i):''}</p><p class="hint">${esc(tr(i.waitReason||'模型正在执行'))} · ${esc(elapsed(i.telemetry?.startedAt))}</p></article>`).join('');
 $('#job-note').textContent=tr(j.message)|| (terminal?tr('成绩已保存，可随时查看与分享。'):'');
 const statuses={graded:'已评分',failed:'未能评分',cancelled:'已停止',environment_invalid:'环境受阻',awaiting_confirmation:'等待审批',queue_paused:'队列暂停',blocked:'需要处理',running:'正在作答',queued:'等待开始',pending:'等待开始',completed:'等待评分',grading:'正在评分'};
 $('#job-items').innerHTML=displayItems.map((item,i)=>{
  const current=!terminal&&!item.cancelRequested&&(item===active||running.includes(item)),info=resolvedItem(item),tone=toneOf(info.scoreVal);
  const itemForTitle=info.executedEffort&&!item.executedEffort?{...item,executedEffort:info.executedEffort}:item;
  const metricText=formatMetrics(info.metrics),extraParts=[metricText||null,info.durationSeconds!=null?`${tr('耗时')} ${fmtDur(info.durationSeconds)}`:null,info.totalTokens!=null?`${fmtTok(info.totalTokens)} tokens`:null,info.interrupted?tr('含重启中断'):null].filter(Boolean);
  const statusPill=info.scoreVal!=null?`<span class="score-pill ${tone}">${info.scoreVal.toFixed(2)} / 1</span>`:item.cancelRequested&&!settledStatus(item.status)?`<span class="pill tone-mid">${esc(tr('正在移除'))}</span>`:item.deferredTimingGrade&&item.status!=='blocked'&&!settledStatus(item.status)?`<span class="pill tone-info">${esc(tr('等待空闲计时'))}</span>`:`<span class="item-status">${esc(tr(current&&j.phase==='grading'?'正在评分':statuses[item.status]||'等待开始'))}</span>`;
  const detailBtn=info.run?`<button type="button" class="quiet item-detail-btn" data-job-detail="${esc(item.runId)}">${esc(tr('详情'))}</button>`:'';
  return `<li ${current?'aria-current="step"':''}><span class="item-number">${item.status==='graded'?'✓':['failed','cancelled'].includes(item.status)?'—':i+1}</span><div><strong>${esc(questionTitle(item.question))}</strong><p class="hint">${esc(modelTitle(itemForTitle))}</p>${extraParts.length?`<p class="item-metrics">${esc(extraParts.join(' · '))}</p>`:''}${item.error?`<p class="hint">${esc(tr(item.error))}</p>`:''}${item.qualityReviewError?`<p class="hint">${esc(tr(item.qualityReviewError))}</p>`:''}${!settledStatus(item.status)&&item.waitReason?`<p class="hint">${esc(tr(item.waitReason))}${item.deferredTimingGrade?'':' · '+esc(elapsed(item.telemetry?.startedAt))}</p>`:''}</div><div class="item-right">${statusPill}${detailBtn}</div></li>`;
 }).join('');
 if(typeof document!=='undefined'&&typeof openRunDetail==='function'){for(const b of document.querySelectorAll('[data-job-detail]'))b.onclick=()=>openRunDetail(runsById.get(b.dataset.jobDetail));}
 $('#allow-write').hidden=j.status!=='running'||j.phase!=='permission';$('#allow-write').textContent=tr(!j.coordinatorTaskId?'允许修改并继续':j.permissionMode==='bypassPermissions'?'开启完全权限并继续':'启用 Auto 并继续');
 $('#job').hidden=!(['running','needs_attention'].includes(j.status)&&j.phase==='blocked');$('#cancel').hidden=terminal;$('#cancel').disabled=j.status==='stopping';$('#view-results').hidden=finished===0;$('#new-run').hidden=!terminal;
}

function formatHistoricalBankName(b,rawName){
 if(b?.versionLabel){
  const suffix=b.dateLabel?`${b.versionLabel} (${b.dateLabel} · ${tr('历史')})`:`${b.versionLabel} (${tr('历史')})`;
  return `${tr('Cindy 实战题库')} ${suffix}`;
 }
 if(b?.fallbackName)return `${b.fallbackName} (${tr('历史')})`;
 return rawName||tr('历史题库');
}
async function refresh(){if(refreshing)return;refreshing=true;try{const s=await rpc('status');state={...state,...s};state.banks=(s.banks||[{id:'default',questions:s.bank?.questions||[]}]).map(b=>b.id==='default'?{...b,get name(){return tr('Cindy 实战题库');}}:b.id.startsWith('official:')?{...b,label:b.name,get name(){return tr(this.label);}}:b.id==='custom'&&b.error?{...b,get name(){return tr('私人题库');}}:b);state.historicalBanks=(s.historicalBanks||[]).map(b=>{const rawName=b.name;return {...b,get name(){return formatHistoricalBankName(this,rawName);}};});if(!bank())bankId=state.banks[0]?.id||'default';renderBankSelector();$('#bank-description').textContent=bank()?.error?tr(bank().error):`${bank()?.questions.length||0} ${tr('道题')} · ${tr(bank()?.description||'自主查错，独立验收')}`;
 // New runs can change the recently tested shortcuts, so their count joins the catalog stamp.
 modelsLoaded=!state.modelError;const stamp=JSON.stringify([state.models,modelsLoaded,modelPicker(),state.canUseRemoteRoutes===true,state.permissionModes,state.runs?.length||0,bankId,typeof chosenPermission==='function'?chosenPermission():'']);if(stamp!==modelStamp){modelStamp=stamp;renderModels();}summary();history();renderJob();$('#model-note').textContent=tr(state.modelError||'模型来自 Cindy 已连接的来源，读取不产生模型费用。');
 $('#setup-state').textContent=tr(s.automaticRoot?'资料保存在插件默认位置，无需选择目录。':'正在使用你选择的保存位置。');if(!$('#bank-url').value)$('#bank-url').value=s.indexUrl||'';
 const selectedCheckId=$('#check-id').value;$('#check-id').innerHTML=state.drafts.map(d=>`<option value="${esc(d.checkId)}" ${d.passed?'':'disabled'}>${esc(d.displayName||d.title||d.id)} · ${esc(d.revision)} ${d.passed?'✓':tr('校准未通过')}</option>`).join('');$('#freeze-section').hidden=!state.drafts.length;$('#freeze').disabled=!state.drafts.some(d=>d.passed);const passed=state.drafts.find(d=>d.passed&&d.checkId===selectedCheckId)||state.drafts.find(d=>d.passed);$('#check-id').value=passed?.checkId||'';
 $('#sync-state').textContent=tr('进度自动更新');
 $('#resume-author').hidden=!(state.author?.canResume&&!state.author?.canAllowWrite);
 $('#retry-calibration').hidden=!state.author?.canRetry;$('#end-author').hidden=!state.author?.canEnd;
 if(typeof renderAuthorWorkbench==='function')renderAuthorWorkbench();
 if(typeof renderCustomBankBar==='function')renderCustomBankBar();
 if(state.author?.error)message(tr('出题未完成，请查看出题任务并检查草稿；已有成绩保留。')+' '+tr(state.author.error));
 }finally{refreshing=false;}}
function renderBankSelector(){$('#bank').innerHTML=state.banks.map(b=>`<option value="${esc(b.id)}">${esc(b.name)}</option>`).join('')+`<option value="create">＋ ${tr('创建自己的题库')}</option>`;$('#bank').value=bankId;}
function bind(selector,fn){$(selector).onclick=async()=>{const b=$(selector);b.disabled=true;try{await fn();}catch(e){message(e.message);const dialog=b.closest('dialog');if(dialog)dialog.querySelector('[role=status]')?.replaceChildren(document.createTextNode(tr(e.message)));}finally{b.disabled=false;summary();if(selector==='#export')b.disabled=!standingsRows.some(r=>r.attempts);}};}
function tab(id){for(const b of document.querySelectorAll('nav [role=tab]')){const yes=b.id===id;b.setAttribute('aria-selected',yes);b.tabIndex=yes?0:-1;const ctrl=b.getAttribute('aria-controls');if(ctrl&&$('#'+ctrl))$('#'+ctrl).hidden=!yes;}}
for(const b of document.querySelectorAll('nav [role=tab]')){b.onclick=()=>tab(b.id);b.onkeydown=e=>{if(['ArrowLeft','ArrowRight','Home','End'].includes(e.key)){e.preventDefault();const other=$('#'+(b.id==='tab-run'?'tab-history':'tab-run'));tab(other.id);other.focus();}};}tab('tab-run');
for(const b of document.querySelectorAll('[data-close]'))b.onclick=()=>b.closest('dialog').close();
$('#bank').onchange=()=>{if($('#bank').value==='create'){$('#bank').value=bankId;openAuthorDialog({mode:'new'});return;}bankId=$('#bank').value;renderModels();if(typeof renderCustomBankBar==='function')renderCustomBankBar();refresh().catch(e=>message(e.message));};
if($('#load-incomplete'))$('#load-incomplete').onclick=()=>{
 const b=bank();if(!b)return;
 const ov=bankCoverageOverview(b);
 if(!ov.incompleteConnectable.length)return;
 if(ov.alreadyLoadedExact&&selectedQuestionsByBank.get(b.id)===missingOnly){
  const dock=document.querySelector('.launch-dock');
  if(dock)dock.scrollIntoView?.({behavior:'smooth',block:'nearest'});
  $('#start')?.focus();
  return;
 }
 loadConfigsForTopup(b,ov.incompleteConnectable.map(x=>({m:x.m,effort:x.row.effort,fast:x.fast})),{permissionMode:ov.effectivePerm});
};
if($('#cockpit-add-model'))$('#cockpit-add-model').onclick=()=>onAddModel($('#cockpit-add-model'));
if($('#launch-mode-missing'))$('#launch-mode-missing').onclick=()=>{
 const b=bank();if(!b)return;
 selectedQuestionsByBank.set(b.id,missingOnly);
 summary();
};
if($('#launch-mode-all'))$('#launch-mode-all').onclick=()=>{
 const b=bank();if(!b)return;
 selectedQuestionsByBank.delete(b.id);
 summary();
};
if($('#history-topup-all'))$('#history-topup-all').onclick=()=>{
 const targetBank=state.banks.find(b=>b.id===historyBankId)||state.banks.find(b=>b.id==='default');
 if(!targetBank)return;
 const ov=bankCoverageOverview(targetBank,bankStandingsMap(targetBank),{allPermissions:true});
 if(!ov.incompleteConnectable.length)return;
 loadConfigsForTopup(targetBank,ov.incompleteConnectable.map(x=>({m:x.m,effort:x.row.effort,fast:x.fast})),{switchTab:true,permissionMode:ov.effectivePerm});
};
if($('#history'))$('#history').addEventListener('click',e=>{
 const rowBtn=e.target.closest('[data-topup-row]');
 if(rowBtn){
  e.preventDefault();e.stopPropagation();
  const targetBank=state.banks.find(b=>b.id===historyBankId)||state.banks.find(b=>b.id==='default');
  const row=standingsRows.find(r=>r.key===rowBtn.dataset.topupRow);
  const m=row?connectableCatalogRow(row):null;
  if(!targetBank||!row||!m)return;
  const fast=row.fast==='ultrafast'&&m.ultrafast?'ultrafast':row.fast===true&&m.fast?true:false;
  const missing=Math.max(1,row.required-row.answered);
  loadConfigsForTopup(targetBank,[{m,effort:row.effort,fast}],{
   switchTab:true,
   permissionMode:row.permissionMode,
   noticeText:tr('已载入 {name} · {effort}，仅补测缺失的 {count} 道题',{name:m.label,effort:effortLabel(m,row.effort),count:missing}),
  });
  return;
 }
 const effBtn=e.target.closest('[data-topup-effort]');
 if(effBtn){
  e.preventDefault();e.stopPropagation();
  const targetBank=state.banks.find(b=>b.id===historyBankId)||state.banks.find(b=>b.id==='default');
  const m=state.models.find(x=>pickKey(x)===effBtn.dataset.topupModel);
  const effort=effBtn.dataset.topupEffort;
  if(!targetBank||!m||!effort||!m.efforts.includes(effort))return;
  const fast=effBtn.dataset.topupFast==='ultrafast'&&m.ultrafast?'ultrafast':effBtn.dataset.topupFast==='fast'&&m.fast?true:false;
  const perm=effBtn.dataset.topupPerm||undefined;
  loadConfigsForTopup(targetBank,[{m,effort,fast}],{
   switchTab:true,
   permissionMode:perm,
   noticeText:tr('已载入 {name} · 补充「{effort}」思考强度（仅补缺失）',{name:m.label,effort:effortLabel(m,effort)}),
  });
 }
});
$('#model-browser').ontoggle=()=>{if($('#model-browser').open)renderBrowser();};
$('#model-search').oninput=()=>renderBrowser();$('#show-hidden').onchange=()=>renderBrowser();if($('#only-untested-models'))$('#only-untested-models').onchange=()=>renderBrowser();
for(const b of document.querySelectorAll('[data-permission]')){b.onclick=()=>{permissionChoice=b.dataset.permission;try{localStorage.setItem(PERMISSION_KEY,permissionChoice);}catch{}renderModels();};b.onkeydown=e=>{if(['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)){e.preventDefault();const next=[...document.querySelectorAll('[data-permission]')].find(x=>x!==b);next.click();next.focus();}};}
let bankDialogKeys=new Set(),bankDialogMissingOnly=false;
function renderBankDialog(){
 const b=bank(),all=b?.questions||[],cov=questionCoverage(b),mc=cov.missingKeys.length,showMissing=bankDialogMissingOnly||(cov.hasGraded&&mc>0);
 $('#bank-title').textContent=b?.name||'';
 $('#bank-modal-note').textContent=tr(b?.note||'每题 1 分，按考核点完成度计分。');
 const bar=$('#bank-pick-bar');if(bar)bar.hidden=all.length<2&&!showMissing;
 const allBtn=$('#bank-pick-all'),missBtn=$('#bank-pick-missing'),countEl=$('#bank-pick-count');
 if(allBtn)allBtn.setAttribute('aria-pressed',String(!bankDialogMissingOnly&&all.length>0&&bankDialogKeys.size===all.length));
 if(missBtn){
  missBtn.hidden=!showMissing;
  missBtn.setAttribute('aria-pressed',String(bankDialogMissingOnly));
  missBtn.textContent=tr('仅选待补测 ({count})',{count:mc});
 }
 if(countEl)countEl.textContent=bankDialogKeys.size?tr('已选 {selected} / {total} 道题',{selected:bankDialogKeys.size,total:all.length}):tr('请至少选择 1 道题');
 $('#confirm-bank').disabled=all.length>0&&bankDialogKeys.size===0;
 $('#bank-questions').innerHTML=all.map(q=>{
  const info=cov.byKey.get(q.key);
  let badge='';
  if(info){
   if(info.missing===0)badge=`<span class="pill subtle question-pick-badge">${esc(tr('已测'))}</span>`;
   else if(info.graded>0)badge=`<span class="pill tone-mid question-pick-badge">${esc(tr('缺 {missing}/{total}',{missing:info.missing,total:info.total}))}</span>`;
   else badge=`<span class="pill tone-info question-pick-badge">${esc(tr('待补测'))}</span>`;
  }
  return `<div class="question-pick-row"><label class="question-item question-pick"><input type="checkbox" data-q-pick value="${esc(q.key)}"${bankDialogKeys.has(q.key)?' checked':''}><span class="question-pick-main">${esc(q.title)}<small>${esc(q.revision||'')}</small></span>${badge}</label><button type="button" class="quiet question-fork-btn" data-fork-question="${esc(q.key)}">${esc(tr('优化新版本'))}</button></div>`;
 }).join('');
}
if($('#bank-questions'))$('#bank-questions').addEventListener('click',e=>{
 const forkBtn=e.target.closest('[data-fork-question]');
 if(!forkBtn)return;
 e.preventDefault();e.stopPropagation();
 $('#bank-dialog')?.close();
 openAuthorDialog({mode:'fork',forkKey:forkBtn.dataset.forkQuestion});
});
if($('#missing-only'))$('#missing-only').onclick=()=>{
 const b=bank();if(!b)return;
 if(selectedQuestionsByBank.get(b.id)===missingOnly)selectedQuestionsByBank.delete(b.id);
 else if(questionCoverage(b).missingKeys.length)selectedQuestionsByBank.set(b.id,missingOnly);
 summary();
};
$('#view-bank').onclick=()=>{bankDialogMissingOnly=selectedQuestionsByBank.get(bank()?.id)===missingOnly;bankDialogKeys=new Set(selectedBankQuestions().map(q=>q.key));renderBankDialog();$('#bank-dialog').showModal();};
$('#bank-questions').addEventListener('change',e=>{
 const input=e.target.closest('input[data-q-pick]');if(!input)return;
 bankDialogMissingOnly=false;
 if(input.checked)bankDialogKeys.add(input.value);else bankDialogKeys.delete(input.value);
 renderBankDialog();
});
if($('#bank-pick-all'))$('#bank-pick-all').onclick=()=>{bankDialogMissingOnly=false;bankDialogKeys=new Set((bank()?.questions||[]).map(q=>q.key));renderBankDialog();};
if($('#bank-pick-missing'))$('#bank-pick-missing').onclick=()=>{bankDialogMissingOnly=true;bankDialogKeys=new Set(questionCoverage().missingKeys);renderBankDialog();};
if($('#bank-pick-clear'))$('#bank-pick-clear').onclick=()=>{bankDialogMissingOnly=false;bankDialogKeys.clear();renderBankDialog();};
$('#confirm-bank').onclick=()=>{
 const b=bank(),all=b?.questions||[];
 if(b&&all.length&&bankDialogKeys.size>0){
  if(bankDialogMissingOnly)selectedQuestionsByBank.set(b.id,missingOnly);
  else if(bankDialogKeys.size>=all.length)selectedQuestionsByBank.delete(b.id);
  else selectedQuestionsByBank.set(b.id,new Set(bankDialogKeys));
  summary();
 }
 $('#bank-dialog').close();
};
$('#history-filter').onchange=()=>{historyBankId=$('#history-filter').value;historyQuestion='';historyBatch='';expandedModelGroups.clear();collapseEfforts='auto';costRefreshNotice='';try{localStorage.setItem('eval-history-bank',historyBankId);}catch{}history();};
if($('#show-archived-banks'))$('#show-archived-banks').onchange=()=>{showArchivedBanks=$('#show-archived-banks').checked;try{localStorage.setItem('eval-show-archived-banks',showArchivedBanks?'1':'0');}catch{}if(!showArchivedBanks&&(state.historicalBanks||[]).some(b=>b.id===historyBankId)){historyBankId=bankId||'default';historyQuestion='';historyBatch='';try{localStorage.setItem('eval-history-bank',historyBankId);}catch{}}history();};
let pendingDeleteArchived=null;
if($('#delete-archived-bank'))$('#delete-archived-bank').onclick=()=>{
 const target=(state.historicalBanks||[]).find(b=>b.id===historyBankId);
 if(!target)return;
 pendingDeleteArchived=target;
 const tSources=new Set((target.questions||[]).flatMap(q=>q.sourceKeys||[q.sourceKey]).filter(Boolean));
 const tKeys=new Set((target.questions||[]).map(q=>EvalStandings.questionKey(q)));
 const matchedCount=(state.runs||[]).filter(r=>r?.sourceKey&&tSources.has(r.sourceKey)&&tKeys.has(EvalStandings.questionKey(r))).length;
 if($('#delete-archived-summary'))$('#delete-archived-summary').textContent=tr('确定删除历史题库「{name}」吗？该题库关联 {count} 条历史记录，将同时清理其独占的旧题包与索引缓存。',{name:target.name,count:matchedCount});
 $('#delete-archived-dialog')?.showModal();
};
if($('#confirm-delete-archived'))bind('#confirm-delete-archived',async()=>{
 const target=pendingDeleteArchived;if(!target)return;
 const res=await rpc('delete_historical_bank',{bankId:target.id});
 $('#delete-archived-dialog')?.close();
 pendingDeleteArchived=null;
 historyBankId=bankId||'default';historyQuestion='';historyBatch='';
 try{localStorage.setItem('eval-history-bank',historyBankId);}catch{}
 await refresh();
 if($('#advanced')?.open)void refreshStorageSummary();
 const sharedNote=res?.preservedSharedRuns>0?tr('（已保留 {count} 条与其他题库共用的记录）',{count:res.preservedSharedRuns}):'';
 message(tr('已删除历史题库「{name}」：清理 {runs} 条成绩记录、{banks} 个独占题包缓存。',{name:target.name,runs:res?.deletedRuns||0,banks:res?.deletedBanks||0})+sharedNote);
});
let pendingDeleteRunIds=[];
function openDeleteRunsDialog(runIds,summaryText){
 if(!Array.isArray(runIds)||!runIds.length)return;
 pendingDeleteRunIds=[...new Set(runIds)];
 if($('#delete-runs-summary'))$('#delete-runs-summary').textContent=summaryText||'';
 $('#delete-runs-dialog')?.showModal();
}
if($('#confirm-delete-runs'))bind('#confirm-delete-runs',async()=>{
 const ids=pendingDeleteRunIds;if(!ids.length)return;
 // The backend accepts at most 500 run ids per call, so submit the confirmed set in chunks.
 let deletedRuns=0;
 try{for(let i=0;i<ids.length;i+=500){const part=await rpc('delete_runs',{runIds:ids.slice(i,i+500)});deletedRuns+=part?.deletedRuns||0;}}
 catch(e){await refresh();throw e;}
 const res={deletedRuns};
 $('#delete-runs-dialog')?.close();
 pendingDeleteRunIds=[];
 historyBatch='';
 await refresh();
 if($('#advanced')?.open)void refreshStorageSummary();
 message(tr('已清理 {count} 条评测记录。',{count:res?.deletedRuns||0}));
});
if($('#preset-name'))$('#preset-name').onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();$('#confirm-save-preset')?.click();}};
if($('#confirm-save-preset'))$('#confirm-save-preset').onclick=()=>{
 const name=($('#preset-name')?.value||'').trim().slice(0,40);
 if(!name){if($('#preset-dialog-error'))$('#preset-dialog-error').textContent=tr('请输入组合名称。');return;}
 const snapshot=picks.filter(p=>catalogRow(p)&&validEfforts(p,catalogRow(p)).length).map(p=>({model:p.model,harness:p.harness,provider:p.provider,...(p.agentDeviceId?{agentDeviceId:p.agentDeviceId}:{}),efforts:[...p.efforts],...(p.fast==='ultrafast'?{fast:'ultrafast'}:p.fast===true?{fast:true}:{})}));
 if(!snapshot.length)return;
 const existingIdx=presets.findIndex(x=>x.name===name);
 const entry={id:existingIdx>=0?presets[existingIdx].id:crypto.randomUUID(),name,picks:snapshot};
 if(existingIdx>=0)presets[existingIdx]=entry;else presets.unshift(entry);
 savePresets();renderPresets();
 $('#preset-dialog')?.close();
 notify(tr('已保存组合「{name}」',{name}));
};
function renderRegradeBanner(selectedBank){
 const box=$('#regrade-banner');if(!box)return;
 const cur=selectedBank||[...state.banks,...(state.historicalBanks||[])].find(b=>b.id===historyBankId)||state.banks[0];
 const rg=state.regrade;
 if(cur?.id!=='default'||!rg||(!rg.active&&!(rg.eligibleCount>0))){box.hidden=true;return;}
 box.hidden=false;
 const titleEl=$('#regrade-banner-title'),detailEl=$('#regrade-banner-detail'),meterEl=$('#regrade-meter'),startBtn=$('#regrade-start'),cancelBtn=$('#regrade-cancel');
 if(rg.active){
  if(titleEl)titleEl.textContent=rg.phase==='downloading'?tr('正在准备目标题库以进行离线重评…'):tr('正在离线重评历史答卷 ({current} / {total})',{current:rg.current||0,total:rg.total||0});
  if(detailEl)detailEl.textContent=rg.phase==='downloading'?tr('仅下载并校验题面一致的目标题包，不调用任何模型。'):`${rg.model||''}${rg.effort?' · '+effortLabel(null,rg.effort):''}${rg.questionTitle?' · '+rg.questionTitle:''}`;
  if(meterEl){meterEl.hidden=false;meterEl.max=Math.max(1,rg.total||1);meterEl.value=rg.completed||0;}
  if(startBtn)startBtn.hidden=true;
  if(cancelBtn){cancelBtn.hidden=false;cancelBtn.disabled=false;}
 }else{
  const totalQ=(state.banks.find(b=>b.id==='default')?.questions||[]).length;
  const remainQ=Math.max(0,totalQ-(rg.questionCount||0));
  if(titleEl)titleEl.textContent=tr('检测到 {questions} 道题与历史版本题面完全一致，有 {runs} 份旧答卷可 0 费用离线重评',{questions:rg.questionCount||0,runs:rg.eligibleCount||0});
  if(detailEl)detailEl.textContent=remainQ>0?tr('覆盖 {configs} 组模型配置；仅用新评分器本地重算已有答卷快照，不产生模型费用。完成后可在「开始评测」点「仅选待补测」只补跑其余 {remain} 道题。',{configs:rg.configCount||0,remain:remainQ}):tr('覆盖 {configs} 组模型配置；仅用新评分器本地重算已有答卷快照，不产生模型费用。',{configs:rg.configCount||0});
  if(meterEl)meterEl.hidden=true;
  if(startBtn){startBtn.hidden=false;startBtn.disabled=regradeBusyUi;startBtn.textContent=tr('0 费用离线重评 ({count} 份)',{count:rg.eligibleCount||0});}
  if(cancelBtn)cancelBtn.hidden=true;
 }
}
if($('#regrade-start'))bind('#regrade-start',async()=>{
 if(regradeBusyUi)return;
 regradeBusyUi=true;renderRegradeBanner();
 try{
  message('正在核对可离线重评的题包与下载体积…');
  const preview=await rpc('regrade_preview');
  if(!preview?.eligibleCount){message('当前没有可离线重评的历史答卷。');await refresh();return;}
  const dl=preview.download;
  if(dl?.needsDownload){
   const ok=await confirmDownload(dl);
   if(!ok){message('已取消离线重评。');return;}
  }
  const res=await rpc('regrade_start',{
   downloadConfirmed:Boolean(dl?.needsDownload),
   ...(dl?.indexId?{expectedIndexId:dl.indexId}:{}),
   ...(dl?.indexIds?{expectedIndexIds:dl.indexIds}:{}),
  });
  await refresh();
  if(res?.cancelled){
   message(tr('离线重评已停止：已完成 {completed} / {total} 份（已生成成绩保留，可随时继续）。',{completed:res.completed||0,total:res.total||0}));
  }else{
   const errNote=res?.errors>0?tr('，{errors} 份跳过',{errors:res.errors}):'';
   message(tr('离线重评完成：已生成 {graded} 份新成绩（0 模型费用{err}）；可在「开始评测」点击「仅选待补测」补跑其余题目。',{graded:res?.graded||0,err:errNote}));
  }
 }finally{regradeBusyUi=false;renderRegradeBanner();}
});
if($('#regrade-cancel'))$('#regrade-cancel').onclick=async()=>{
 $('#regrade-cancel').disabled=true;
 try{await rpc('regrade_cancel');message('正在停止离线重评（等待当前单题评分收尾）…');}catch(e){message(e.message);}
};
$('#history-question').onchange=()=>{historyQuestion=$('#history-question').value;historyBatch='';history();};$('#history-batch').onchange=()=>{historyBatch=$('#history-batch').value;history();};
for(const b of document.querySelectorAll('[data-score-mode]'))b.onclick=()=>{scoreMode=b.dataset.scoreMode;for(const x of document.querySelectorAll('[data-score-mode]'))x.setAttribute('aria-pressed',String(x===b));history();};
$('#view-results').onclick=()=>{const jb=state.job&&state.banks.find(b=>state.job.items?.some(i=>b.questions?.some(q=>questionMatches(q,i.question))));if(jb){historyBankId=jb.id;historyQuestion='';historyBatch='';try{localStorage.setItem('eval-history-bank',historyBankId);}catch{}history();}tab('tab-history');};
let coordinatorInfo=null;
function renderCoordinatorDialog(info){
 coordinatorInfo=info;
 $('#coordinator-dialog-title').textContent=info.title||tr('评测主任务');
 const modelLine=info.model?modelTitle(info):'';
 $('#coordinator-dialog-sub').textContent=modelLine||(info.permissionMode?permissionLabel(info.permissionMode):'');
 const stateBadge=info.waitingForUser?`<span class="pill tone-mid">${esc(tr('等待确认'))}</span>`:info.leadWorking?`<span class="pill tone-info">${esc(tr('运行中'))}</span>`:(info.hasActiveWorkers||info.batchStatus==='running')?`<span class="pill tone-info">${esc(tr('等待作答'))}</span>`:info.status==='archived'?`<span class="pill subtle">${esc(tr('已归档'))}</span>`:`<span class="pill tone-high">${esc(tr('已完成'))}</span>`;
 const visBadge=`<span class="pill subtle">${esc(tr(info.hidden?'后台隐藏':'侧栏可见'))}</span>`;
 $('#coordinator-dialog-badges').innerHTML=stateBadge+visBadge;
 const dlgWaves=$('#coordinator-dialog-waves'),coords=Array.isArray(info.coordinators)?info.coordinators:[];
 if(dlgWaves){
  dlgWaves.hidden=coords.length<2;
  dlgWaves.innerHTML=coords.length>1?coords.map(c=>`<button type="button" class="coord-wave-btn" data-switch-coordinator="${esc(c.taskId)}" aria-pressed="${c.taskId===info.taskId}">${esc(c.waveIndex===0?tr('主控 #{n}',{n:1}):tr('追加 #{n}',{n:c.waveIndex+1}))}</button>`).join(''):'';
  for(const sb of dlgWaves.querySelectorAll('[data-switch-coordinator]'))sb.onclick=()=>loadCoordinatorDialog(sb.dataset.switchCoordinator).catch(e=>{$('#coordinator-dialog-status').textContent=tr(e.message);});
 }
 const openBtn=$('#coordinator-open-btn'),toggleBtn=$('#coordinator-toggle-hidden');
 if(openBtn)openBtn.hidden=!info.canOpenTask;
 if(toggleBtn){toggleBtn.hidden=!info.canToggleHidden;toggleBtn.textContent=tr(info.hidden?'显示到侧栏':'隐藏回后台');}
 const workerLabels={running:'正在作答',queued:'排队中',awaiting_confirmation:'等待确认',queue_paused:'队列暂停',done:'已完成',error:'异常',idle:'空闲'};
 const roleLabels={user:'指令',assistant:'主任务',tool_result:'工具回执',system:'系统'};
 const fmtTime=ts=>ts?new Date(ts).toLocaleTimeString(window.evalLocale==='zh-CN'?'zh-CN':'en',{hour:'2-digit',minute:'2-digit',second:'2-digit'}):'';
 const workersHtml=info.workers?.length?`<div class="coord-section"><h3>${esc(tr('Worker 状态'))} (${info.workers.length})</h3><div class="coord-workers">${info.workers.map(w=>`<div class="coord-worker"><div class="coord-worker-top"><strong title="${esc(w.question?questionTitle(w.question):w.label)}">${esc(w.question?questionTitle(w.question):w.label)}</strong><span class="pill ${w.status==='done'?'tone-high':w.status==='error'?'tone-low':w.status==='running'?'tone-info':'subtle'}">${esc(tr(workerLabels[w.status]||w.status))}</span></div><div class="hint">${esc([w.model,w.effort?effortLabel(null,w.effort):''].filter(Boolean).join(' · '))}</div></div>`).join('')}</div></div>`:'';
 const msgsHtml=`<div class="coord-section"><h3>${esc(tr('主控任务动态'))}</h3>${info.messages?.length?`<div class="coord-messages">${[...info.messages].reverse().map(m=>`<div class="coord-msg"><div class="coord-msg-head"><span>${esc(tr(roleLabels[m.role]||m.role))}</span><span>${esc(fmtTime(m.createdAt))}</span></div><pre>${esc(m.text)}</pre></div>`).join('')}</div>`:`<p class="hint">${esc(tr('暂无主控任务消息记录。'))}</p>`}</div>`;
 $('#coordinator-dialog-body').innerHTML=workersHtml+msgsHtml;
}
async function loadCoordinatorDialog(taskId){
 $('#coordinator-dialog-status').textContent=tr('正在读取主控任务状态…');
 const info=await rpc('coordinator_inspect',taskId?{taskId}:{});
 renderCoordinatorDialog(info);
 $('#coordinator-dialog-status').textContent='';
}
async function openOrInspectCoordinator(taskId){
 const dialog=$('#coordinator-dialog');
 try{
  if(state.canOpenTask){
   const r=await rpc('coordinator_open',taskId?{taskId}:{});
   if(r?.opened)return;
  }
  dialog.showModal();
  await loadCoordinatorDialog(taskId);
 }catch(e){
  message(e.message);
  if(dialog.open)$('#coordinator-dialog-status').textContent=tr(e.message);
 }
}
bind('#inspect-coordinator',async()=>{await openOrInspectCoordinator();});
bind('#toggle-coordinator-hidden',async()=>{
 const coord=state.job?.coordinator;if(!coord)return;
 const r=await rpc('coordinator_set_hidden',{hidden:!coord.hidden});
 if(r.job){state.job=r.job;renderJob();}
 message(r.hidden?'主控任务已重新隐藏到后台。':'主控任务已显示到侧栏任务列表。');
});
bind('#coordinator-refresh',async()=>{await loadCoordinatorDialog(coordinatorInfo?.taskId);});
bind('#coordinator-toggle-hidden',async()=>{
 if(!coordinatorInfo)return;
 const nextHidden=!coordinatorInfo.hidden;
 const r=await rpc('coordinator_set_hidden',{hidden:nextHidden});
 if(r.job){state.job=r.job;renderJob();}
 await loadCoordinatorDialog(coordinatorInfo?.taskId);
 $('#coordinator-dialog-status').textContent=tr(r.hidden?'主控任务已重新隐藏到后台。':'主控任务已显示到侧栏任务列表。');
});
bind('#coordinator-open-btn',async()=>{
 const r=await rpc('coordinator_open',coordinatorInfo?.taskId?{taskId:coordinatorInfo.taskId}:{});
 if(r?.opened)$('#coordinator-dialog').close();
 else $('#coordinator-dialog-status').textContent=tr('当前版本暂不支持直接跳转；请点击「显示到侧栏」或在插件详情「后台任务」中打开。');
});
$('#new-run').onclick=()=>{dismissedJobId=state.job?.id;renderJob();summary();$('#bank').focus();};
const jobConfigKey=item=>JSON.stringify([item.model,item.harness,item.provider,item.effort,item.agentDeviceId||'',item.fast==='ultrafast'?'ultrafast':item.fast===true?'fast':'']);
function activeJobConfigKeys(){return new Set((state.job?.items||[]).filter(x=>x.status!=='cancelled'&&!x.cancelRequested).map(jobConfigKey));}
let jobNoticeTimer=null;
function notifyJobModels(text,{error}={}){
 clearTimeout(jobNoticeTimer);
 const box=$('#job-models-notice'),span=$('#job-models-notice-text');
 if(!box||!span)return;
 span.textContent=text||'';box.hidden=!text;box.classList.toggle('is-error',!!error);
 if(text&&!error)jobNoticeTimer=setTimeout(()=>{box.hidden=true;},6000);
}
async function removeJobConfig(configKey,btn){
 if(!configKey)return;
 if(btn){btn.disabled=true;btn.setAttribute('aria-busy','true');}
 try{
  const sample=(state.job?.items||[]).find(x=>jobConfigKey(x)===configKey);
  const name=sample?modelTitle(sample):tr('该模型配置');
  const r=await rpc('batch_remove_config',{configKey});
  if(r?.job){state.job=r.job;renderJob();}
  if(r?.alreadySettled)notifyJobModels(tr('该配置已全部评分完成，已保留成绩。'));
  else if(r?.stopping>0&&r?.cancelled>0)notifyJobModels(tr('已移除 {name}（取消 {cancelled} 份未开始作答，正在停止 {stopping} 份运行中作答；已评分成绩保留）',{name,cancelled:r.cancelled,stopping:r.stopping}));
  else if(r?.stopping>0)notifyJobModels(tr('已请求移除 {name}（正在停止 {stopping} 份运行中作答；已评分成绩保留）',{name,stopping:r.stopping}));
  else notifyJobModels(tr('已移除 {name}（取消 {cancelled} 份未开始作答；已评分成绩保留）',{name,cancelled:r?.cancelled||0}));
  await refresh().catch(()=>{});
 }catch(e){notifyJobModels(tr(e.message),{error:true});}
 finally{if(btn){btn.disabled=false;btn.removeAttribute('aria-busy');}}
}
let jobAddState={selectedKey:null,efforts:new Set(),fast:false};
function selectJobAddModel(m){
 jobAddState.selectedKey=m?pickKey(m):null;
 jobAddState.efforts=new Set();
 jobAddState.fast=false;
 if(m){
  const active=activeJobConfigKeys();
  const unused=m.efforts.find(e=>!active.has(jobConfigKey({model:m.model,harness:m.harness,provider:m.provider,effort:e,agentDeviceId:m.agentDeviceId||''})));
  jobAddState.efforts.add(unused||defaultEffort(m));
 }
 renderJobAddDialog();
}
function renderJobAddDialog(){
 const list=$('#job-add-list'),opts=$('#job-add-options'),q=($('#job-add-search')?.value||'').trim().toLowerCase();
 if(!list||!opts)return;
 const active=activeJobConfigKeys();
 const rows=state.models.filter(m=>(m.visible!==false||pickKey(m)===jobAddState.selectedKey)&&(!q||[m.label,m.model,m.providerLabel,m.locationName,m.harness,m.group].some(x=>String(x||'').toLowerCase().includes(q))));
 const groups=new Map();for(const m of rows.slice(0,BROWSER_LIMIT)){const g=sourceText(m);if(!groups.has(g))groups.set(g,[]);groups.get(g).push(m);}
 list.innerHTML=rows.length?[...groups].map(([g,ms])=>`<div class="result-group"><p class="hint">${esc(g)}</p>${ms.map(m=>{const k=pickKey(m),sel=k===jobAddState.selectedKey,inRun=m.efforts.some(e=>active.has(jobConfigKey({model:m.model,harness:m.harness,provider:m.provider,effort:e,agentDeviceId:m.agentDeviceId||''}))||(m.fast&&active.has(jobConfigKey({model:m.model,harness:m.harness,provider:m.provider,effort:e,agentDeviceId:m.agentDeviceId||'',fast:true})))||(m.ultrafast&&active.has(jobConfigKey({model:m.model,harness:m.harness,provider:m.provider,effort:e,agentDeviceId:m.agentDeviceId||'',fast:'ultrafast'}))));return `<button type="button" class="model-option job-add-item${sel?' is-selected':''}" role="option" aria-selected="${sel}" data-job-add-pick="${esc(k)}"><b>${esc(m.label)}</b><small>${esc(m.model)}${m.ultrafast?' · Fast / Ultrafast':m.fast?' · Fast':''}${inRun?' · '+esc(tr('已参评')):''}</small></button>`;}).join('')}</div>`).join('')+(rows.length>BROWSER_LIMIT?`<p class="hint">${esc(tr('还有 {count} 个，输入关键词缩小范围',{count:rows.length-BROWSER_LIMIT}))}</p>`:''):`<p class="empty">${tr(state.models.length?'没有匹配的模型':'暂无可用模型，请先在 Cindy 中连接模型来源。')}</p>`;
 const selModel=jobAddState.selectedKey?state.models.find(m=>pickKey(m)===jobAddState.selectedKey):null;
 if(!selModel){opts.hidden=true;opts.innerHTML='';$('#job-add-confirm').disabled=true;return;}
 opts.hidden=false;
 const fastMode=jobAddState.fast;
 const fastHtml=selModel.fast||selModel.ultrafast?`<span class="sep" aria-hidden="true"></span>${selModel.fast?`<button type="button" class="toggle fast" data-job-add-fast="fast" aria-pressed="${fastMode===true}" title="${esc(tr('Fast 单独计分'))}">${ICON.bolt}<span>Fast</span></button>`:''}${selModel.ultrafast?`<button type="button" class="toggle fast" data-job-add-fast="ultrafast" aria-pressed="${fastMode==='ultrafast'}" title="${esc(tr('Ultrafast 单独计分'))}">${ICON.bolt}<span>Ultrafast</span></button>`:''}`:'';
 opts.innerHTML=`<div class="job-add-opts-head"><strong>${esc(selModel.label)}</strong><span class="hint">${esc(sourceText(selModel))}</span></div><div class="pick-options" role="group" aria-label="${esc(tr('思考强度')+' · '+selModel.label)}">${selModel.efforts.map(e=>{const exists=active.has(jobConfigKey({model:selModel.model,harness:selModel.harness,provider:selModel.provider,effort:e,agentDeviceId:selModel.agentDeviceId||'',fast:fastMode}));return `<button type="button" class="toggle" data-job-add-effort="${esc(e)}" aria-pressed="${jobAddState.efforts.has(e)}">${ICON.check}<span>${esc(effortLabel(selModel,e))}${exists?' · '+esc(tr('已参评')):''}</span></button>`;}).join('')}${fastHtml}</div>`;
 const selectedConfigs=[...jobAddState.efforts].filter(e=>selModel.efforts.includes(e)).map(e=>({model:selModel.model,harness:selModel.harness,provider:selModel.provider,effort:e,...(selModel.agentDeviceId?{agentDeviceId:selModel.agentDeviceId}:{}),...(fastMode?{fast:fastMode}:{})}));
 $('#job-add-confirm').disabled=!selectedConfigs.some(c=>!active.has(jobConfigKey(c)));
}
function openJobAddDialog(preselectModel,hint){
 const dlg=$('#job-add-dialog');if(!dlg)return;
 $('#job-add-search').value='';
 const err=$('#job-add-error');err.textContent=hint||'';err.classList.toggle('is-hint',!!hint);
 selectJobAddModel(preselectModel||null);
 if(!dlg.open)dlg.showModal();
 $('#job-add-search').focus();
}
async function submitJobAddConfigs(configurations){
 const res=await rpc('batch_add_models',{configurations});
 if(res?.job){state.job=res.job;renderJob();}
 const label=configurations.length===1?modelTitle(configurations[0]):tr('{count} 组模型配置',{count:configurations.length});
 notifyJobModels(tr('已加入 {name}（追加 {count} 份作答）',{name:label,count:res.added}));
 await refresh().catch(()=>{});
}
async function onJobAddModel(button){
 button.disabled=true;button.setAttribute('aria-busy','true');
 try{
  const picker=modelPicker();
  if(picker==='catalog'){openJobAddDialog();return;}
  let r;
  if(picker==='host'){
   r=await rpc('add_picked_model');if(r?.cancelled)return;
  }else{
   let rect=button.getBoundingClientRect();if(rect.top<0||rect.left<0||rect.bottom>innerHeight||rect.right>innerWidth){button.scrollIntoView({block:'center'});await nextFrame();rect=button.getBoundingClientRect();}
   const at={x:rect.x,y:rect.y,width:rect.width,height:rect.height};
   let picked;picking=true;try{picked=await window.cindyUI.pickModel({anchor:at,allowRemote:allowRemoteRoutes()});if(!picked?.ok&&picked?.errorCode==='INVALID_REQUEST')picked=await window.cindyUI.pickModel({anchor:at});}finally{picking=false;}
   if(!picked?.ok){if(picked?.errorCode!=='CANCELLED')throw Error(picked?.message||'未选择模型');return;}
   if(picked.route?.agentDeviceId&&!allowRemoteRoutes())throw Error('当前 Cindy 版本不支持共享或远程模型来源，请升级 Cindy 后重试，或选择本机来源。');
   r=await rpc('add_picked_model',{route:picked.route});
  }
  const m=await resolvePickedModel(r?.model);
  const effort=r.effort&&m.efforts.includes(r.effort)?r.effort:defaultEffort(m);
  const fast=r.fast==='ultrafast'&&m.ultrafast?'ultrafast':r.fast===true&&m.fast?true:false;
  const cfg={model:m.model,harness:m.harness,provider:m.provider,effort,...(m.agentDeviceId?{agentDeviceId:m.agentDeviceId}:{}),...(fast?{fast}:{})};
  if(activeJobConfigKeys().has(jobConfigKey(cfg))){openJobAddDialog(m,tr('已按该模型打开强度选择，可勾选其他强度加入当前评测。'));return;}
  await submitJobAddConfigs([cfg]);
 }catch(e){notifyJobModels(tr(e.message),{error:true});}
 finally{button.disabled=false;button.removeAttribute('aria-busy');}
}
if($('#job-add-model'))$('#job-add-model').onclick=()=>onJobAddModel($('#job-add-model'));
if($('#job-add-search'))$('#job-add-search').oninput=renderJobAddDialog;
if($('#job-add-list'))$('#job-add-list').addEventListener('click',e=>{const b=e.target.closest('[data-job-add-pick]');if(!b)return;const m=state.models.find(x=>pickKey(x)===b.dataset.jobAddPick);if(m){$('#job-add-error').textContent='';selectJobAddModel(m);}});
if($('#job-add-options'))$('#job-add-options').addEventListener('click',e=>{
 const b=e.target.closest('button');if(!b)return;
 if(b.dataset.jobAddEffort){const v=b.dataset.jobAddEffort;jobAddState.efforts.has(v)?jobAddState.efforts.delete(v):jobAddState.efforts.add(v);$('#job-add-error').textContent='';renderJobAddDialog();}
 else if(b.dataset.jobAddFast){const next=b.dataset.jobAddFast==='ultrafast'?'ultrafast':true;jobAddState.fast=jobAddState.fast===next?false:next;$('#job-add-error').textContent='';renderJobAddDialog();}
});
bind('#job-add-confirm',async()=>{
 $('#job-add-error').classList.remove('is-hint');
 const m=jobAddState.selectedKey?state.models.find(x=>pickKey(x)===jobAddState.selectedKey):null;
 const active=activeJobConfigKeys();
 const fast=jobAddState.fast==='ultrafast'&&m?.ultrafast?'ultrafast':jobAddState.fast===true&&m?.fast?true:false;
 const configurations=m?[...jobAddState.efforts].filter(e=>m.efforts.includes(e)).map(effort=>({model:m.model,harness:m.harness,provider:m.provider,effort,...(m.agentDeviceId?{agentDeviceId:m.agentDeviceId}:{}),...(fast?{fast}:{})})).filter(c=>!active.has(jobConfigKey(c))):[];
 if(!configurations.length)throw Error('请先选择要追加的模型和思考强度。');
 await submitJobAddConfigs(configurations);
 $('#job-add-dialog').close();
});
function formatBytes(bytes){if(!Number.isFinite(bytes)||bytes<=0)return '0 MiB';return bytes>=1073741824?(bytes/1073741824).toFixed(2)+' GiB':(bytes/1048576).toFixed(1)+' MiB';}
function confirmDownload(plan){
 const dialog=$('#download-confirm-dialog');if(!dialog||typeof dialog.showModal!=='function')return Promise.resolve(true);
 $('#download-confirm-summary').textContent=tr('即将下载 {count} 道题（下载约 {download}，展开约 {expanded}）。',{count:plan.items.length,download:formatBytes(plan.totalDownloadBytes),expanded:formatBytes(plan.totalExpandedBytes)});
 $('#download-confirm-trust').textContent=plan.pinned?tr('来源已通过内置 SHA-256 校验钉死。'):tr('自定义发布源未内置钉死，请核对索引 SHA-256：{sha}',{sha:(plan.sources||[]).filter(x=>!x.pinned).map(x=>x.indexId).join(', ')||plan.indexId||''});
 return new Promise(resolve=>{
  let settled=false;
  const finish=ok=>{if(settled)return;settled=true;dialog.onclose=null;$('#confirm-download-run').onclick=null;if(dialog.open)dialog.close();resolve(ok);};
  $('#confirm-download-run').onclick=()=>finish(true);
  dialog.onclose=()=>finish(false);
  dialog.showModal();
 });
}
let prepCancelled=false;
bind('#start',async()=>{busy=true;prepCancelled=false;state.job=null;dismissedJobId=null;renderJob();message('正在检查题库与模型配置…');summary();try{const {questions,configurations,configurationIndexes}=launchSelection(),permissionMode=permissionModes().length>1?chosenPermission():null;const preview=await rpc('preview_download',{questions});if(prepCancelled){message('已停止准备。');return;}if(preview?.needsDownload){const ok=await confirmDownload(preview);if(!ok||prepCancelled){message(prepCancelled?'已停止准备。':'下载已取消');return;}}const r=await rpc('start',{questions,configurations,...(configurationIndexes?{configurationIndexes}:{}),...(permissionMode?{permissionMode}:{}),concurrency:$('#concurrency').value===''?null:Number($('#concurrency').value),...(preview?.indexId?{expectedIndexId:preview.indexId}:{}),...(preview?.indexIds?{expectedIndexIds:preview.indexIds}:{}),downloadConfirmed:Boolean(preview?.needsDownload)});state.job=r;renderJob();message(r.items?'':r.message||'评测批次已创建，正在准备任务。');$('#execution').scrollIntoView({block:'nearest'});await refresh();}finally{busy=false;renderJob();}});
bind('#allow-write',async()=>{state.job=await rpc('allow_write');renderJob();await refresh();});
bind('#job',async()=>{state.job=await rpc('resume_coordination');renderJob();await refresh();});
bind('#cancel-preparation',async()=>{prepCancelled=true;const d=$('#download-confirm-dialog');if(d?.open)d.close();state.job=await rpc('cancel');renderJob();message('已收到停止请求。');});
bind('#cancel',async()=>{state.job=await rpc('cancel');renderJob();await refresh();});
const CAL_CONTROL_LABELS={candidate:'原版项目',reference:'参考修复','controls/incomplete':'不完整修复'};
function calStepTone(step,all){
 if(!step)return 'neutral';
 if(step.status!=='graded')return 'bad';
 if(step.name==='reference'){
  const gateFailed=Array.isArray(step.metrics)&&step.metrics.some(m=>m.gatePassed===false);
  if(gateFailed)return 'bad';
  if(Array.isArray(step.metrics)&&step.metrics.length){
   const others=(all||[]).filter(r=>r&&r.name!=='reference'&&r.status==='graded');
   return others.every(r=>Number(step.score)>Number(r.score))&&others.length>0?'ok':'bad';
  }
  return step.score>=1?'ok':'bad';
 }
 return step.score<1?'ok':'bad';
}
function renderCalibrationCells(results){
 if(!Array.isArray(results)||!results.length)return '';
 return results.map(r=>{
  const tone=calStepTone(r,results);
  const label=tr(CAL_CONTROL_LABELS[r.name]||r.name);
  const val=r.status==='graded'?(r.scoreExact!=null?`${r.scoreExact} / 1`:(r.score!=null?`${Number(r.score).toFixed(2)} / 1`:'—')):tr('环境受阻');
  const pill=r.status==='graded'?`<span class="pill ${tone==='ok'?'tone-high':'tone-low'}">${esc(tr(r.name==='reference'?(tone==='ok'?'达标':'未达标'):(tone==='ok'?'暴露缺陷':'误判满分')))}</span>`:`<span class="pill tone-low">${esc(tr('异常'))}</span>`;
  const metas=[];
  if(Array.isArray(r.metrics)&&r.metrics.length)metas.push(r.metrics.map(m=>`${m.label||m.id}: ${m.value}${m.unit?' '+m.unit:''}${m.gatePassed===false?' ('+tr('未过门禁')+')':''}`).join(' · '));
  if(Array.isArray(r.failedItems)&&r.failedItems.length)metas.push(tr('未通过：{items}',{items:r.failedItems.slice(0,4).join(', ')+(r.failedItems.length>4?` +${r.failedItems.length-4}`:'')}));
  if(r.reason)metas.push(tr(r.reason));
  return `<div class="author-cal-cell is-${tone}"><div class="author-cal-cell-top"><span>${esc(label)}</span>${pill}</div><strong>${esc(val)}</strong>${metas.length?`<div class="author-cal-meta">${esc(metas.join(' · '))}</div>`:''}</div>`;
 }).join('');
}
function populateSuiteSelect(selectEl,selectedVal,{includeNew=true}={}){
 if(!selectEl)return;
 const suites=Array.isArray(state.customSuites)?state.customSuites:[];
 const opts=[`<option value="">${esc(tr('独立私人题目（不分组）'))}</option>`,...suites.map(s=>`<option value="${esc(s.id)}">${esc(s.name)} (${(s.questionKeys||[]).length} ${esc(tr('道题'))})</option>`),...(includeNew?[`<option value="__new__">＋ ${esc(tr('新建自定义题库…'))}</option>`]:[])];
 selectEl.innerHTML=opts.join('');
 if(selectedVal!==undefined&&selectedVal!==null){
  const exists=[...selectEl.options].some(o=>o.value===selectedVal);
  selectEl.value=exists?selectedVal:'';
 }
}
function syncFreezeSuiteInput(){
 const sel=$('#freeze-suite'),inp=$('#freeze-suite-name');
 if(!sel||!inp)return;
 inp.hidden=sel.value!=='__new__';
}
function syncAuthorTargetSuiteInput(){
 const sel=$('#author-target-suite'),inp=$('#author-target-suite-name');
 if(!sel||!inp)return;
 inp.hidden=sel.value!=='__new__';
}
let lastFreezeDraftKey='';
function renderAuthorWorkbench(){
 const wb=$('#author-workbench'),card=$('#author-active-card'),a=state.author,drafts=Array.isArray(state.drafts)?state.drafts:[];
 if(!wb)return;
 wb.hidden=!a&&!drafts.length;
 if(card){
  card.hidden=!a;
  if(a){
   const stageMap={
    drafting:{text:'准备材料中',tone:'tone-info',dot:'dot-running is-pulse'},
    creating:{text:'正在创建出题任务',tone:'tone-info',dot:'dot-running is-pulse'},
    sending:{text:a.permissionPending?'等待写文件授权':'正在派发出题任务',tone:a.permissionPending?'tone-mid':'tone-info',dot:a.permissionPending?'dot-warn':'dot-running is-pulse'},
    queued:{text:'出题任务排队中',tone:'tone-info',dot:'dot-running is-pulse'},
    running:{text:'AI 正在生成题包与自检…',tone:'tone-info',dot:'dot-running is-pulse'},
    completed:{text:'正在导回并执行三组独立校准…',tone:'tone-info',dot:'dot-running is-pulse'},
    calibrated:{text:'三组校准通过 · 待发布',tone:'tone-high',dot:'dot-done'},
    failed:{text:a.calibration?'校准未通过':'出题未完成',tone:'tone-low',dot:'dot-bad'},
   };
   const st=stageMap[a.status]||{text:a.status||'处理中…',tone:'subtle',dot:''};
   const dot=$('#author-stage-dot'),title=$('#author-card-title'),pill=$('#author-stage-pill'),mPill=$('#author-model-pill'),sub=$('#author-card-sub'),grid=$('#author-calibration-grid'),errEl=$('#author-card-error');
   if(dot)dot.className='status-dot '+(st.dot||'');
   if(title)title.textContent=a.name||tr('当前出题');
   if(pill){pill.className='pill '+st.tone;pill.textContent=tr(st.text);}
   if(mPill){mPill.hidden=!a.modelLabel;mPill.textContent=a.modelLabel||'';}
   const subParts=[`${a.id} · ${a.revision}`];
   if(a.forkFromQuestion)subParts.push(tr('基于 {key} 优化',{key:a.forkFromQuestion}));
   if(a.targetSuiteName)subParts.push(tr('目标题库：{name}',{name:a.targetSuiteName}));
   else if(a.targetSuiteId){const ts=(state.customSuites||[]).find(s=>s.id===a.targetSuiteId);if(ts)subParts.push(tr('目标题库：{name}',{name:ts.name}));}
   if(sub)sub.textContent=subParts.join(' · ');
   if($('#author-open-task'))$('#author-open-task').hidden=!a.canOpenTask;
   if(grid){
    const hasCal=Array.isArray(a.calibration?.results)&&a.calibration.results.length>0;
    grid.hidden=!hasCal;
    grid.innerHTML=hasCal?renderCalibrationCells(a.calibration.results):'';
   }
   if(errEl){errEl.hidden=!a.error;errEl.textContent=a.error?tr(a.error):'';}
   if($('#author-allow-write'))$('#author-allow-write').hidden=!a.canAllowWrite;
   if($('#resume-author'))$('#resume-author').hidden=!(a.canResume&&!a.canAllowWrite);
   if($('#author-autofix')){
    $('#author-autofix').hidden=!a.canAutoFix;
    $('#author-autofix').textContent=a.fixAttempt>0?tr('再次让 AI 自动修复并重校 (第 {n} 轮)',{n:a.fixAttempt+1}):tr('让 AI 自动修复并重校');
   }
   if($('#author-preview-active'))$('#author-preview-active').hidden=!(a.calibration||['calibrated','failed'].includes(a.status));
   if($('#retry-calibration'))$('#retry-calibration').hidden=!a.canRetry;
   if($('#end-author'))$('#end-author').hidden=!a.canEnd;
  }
 }
 const cardsEl=$('#draft-cards'),countEl=$('#freeze-count');
 if(countEl)countEl.textContent=drafts.length?tr('{passed} / {total} 份校准通过',{passed:drafts.filter(d=>d.passed).length,total:drafts.length}):'';
 if(cardsEl){
  cardsEl.innerHTML=drafts.map(d=>{
   const name=d.displayName||d.title||d.id;
   const calSummary=Array.isArray(d.results)&&d.results.length?d.results.map(r=>`${tr(CAL_CONTROL_LABELS[r.name]||r.name)} ${r.status==='graded'?(r.scoreExact??(r.score!=null?Number(r.score).toFixed(2):'—')):tr('异常')}`).join(' · '):'';
   return `<div class="draft-card"><div class="draft-card-main"><div class="draft-card-title"><strong>${esc(name)}</strong><span class="pill ${d.passed?'tone-high':'tone-low'}">${esc(tr(d.passed?'校准通过':'校准未通过'))}</span></div><div class="draft-card-meta">${esc(d.id)} · ${esc(d.revision)}${calSummary?' · '+esc(calSummary):''}</div></div><div class="draft-card-actions"><button type="button" class="small quiet" data-preview-draft="${esc(d.id)}" data-preview-rev="${esc(d.revision)}">${esc(tr('预览题面'))}</button><button type="button" class="small danger-quiet" data-discard-draft="${esc(d.id)}" data-discard-rev="${esc(d.revision)}" data-discard-name="${esc(name)}">${esc(tr('放弃'))}</button></div></div>`;
  }).join('');
 }
 const fSuite=$('#freeze-suite'),selCheck=$('#check-id')?.value||'';
 if(fSuite&&drafts.length){
  const chosen=drafts.find(d=>d.checkId===selCheck)||drafts.find(d=>d.passed)||drafts[0];
  const draftKey=chosen?`${chosen.id}@${chosen.revision}`:'';
  const prevVal=fSuite.value;
  let wantVal=prevVal;
  if(draftKey&&draftKey!==lastFreezeDraftKey){
   lastFreezeDraftKey=draftKey;
   if(chosen?.targetSuiteId)wantVal=chosen.targetSuiteId;
   else if(chosen?.targetSuiteName){wantVal='__new__';if($('#freeze-suite-name'))$('#freeze-suite-name').value=chosen.targetSuiteName;}
   else wantVal='';
  }
  populateSuiteSelect(fSuite,wantVal,{includeNew:true});
  syncFreezeSuiteInput();
 }
}
function renderCustomBankBar(){
 const manageBtn=$('#manage-suites');
 const hasCustom=(state.customQuestions||[]).length>0||(state.customSuites||[]).length>0;
 if(manageBtn)manageBtn.hidden=!hasCustom;
 const bar=$('#custom-bank-bar'),b=bank();
 if(!bar)return;
 const isSuite=Boolean(b?.customSuite),isSingleCustom=Boolean(b?.customQuestion);
 bar.hidden=!isSuite&&!isSingleCustom;
 if(bar.hidden)return;
 const badge=$('#custom-bank-badge');
 if(badge)badge.textContent=tr(isSuite?'自定义题库':'私人题目');
 if($('#custom-bank-edit')){$('#custom-bank-edit').hidden=false;$('#custom-bank-edit').textContent=tr(isSuite?'编辑题库':'加入自定义题库');}
 if($('#custom-bank-rename'))$('#custom-bank-rename').hidden=!isSingleCustom;
 if($('#custom-bank-export'))$('#custom-bank-export').hidden=false;
 if($('#custom-bank-delete'))$('#custom-bank-delete').hidden=!isSingleCustom;
}
let authorMode='new',authorSourceDir=null;
function setAuthorMode(mode){
 authorMode=mode==='fork'||mode==='chat'?mode:'new';
 for(const btn of document.querySelectorAll('[data-author-mode]'))btn.setAttribute('aria-selected',String(btn.dataset.authorMode===authorMode));
 if($('#author-pane-new'))$('#author-pane-new').hidden=authorMode!=='new';
 if($('#author-pane-fork'))$('#author-pane-fork').hidden=authorMode!=='fork';
 if($('#author-pane-chat'))$('#author-pane-chat').hidden=authorMode!=='chat';
 if($('#author-shared-options'))$('#author-shared-options').hidden=authorMode==='chat';
 if($('#author-dialog-actions'))$('#author-dialog-actions').hidden=authorMode==='chat';
 if($('#create-bank'))$('#create-bank').textContent=tr(authorMode==='fork'?'派生并优化校准':'生成并校准题目');
 if($('#author-error'))$('#author-error').textContent='';
}
function populateAuthorModelSelect(){
 const sel=$('#author-model');if(!sel)return;
 const prev=sel.value;
 const visible=(state.models||[]).filter(m=>m.visible!==false);
 const opts=[`<option value="">${esc(tr('跟随 Cindy 默认模型'))}</option>`];
 for(const m of visible){
  const eff=defaultEffort(m)||'default';
  const val=JSON.stringify({model:m.model,harness:m.harness,provider:m.provider,effort:eff,...(m.agentDeviceId?{agentDeviceId:m.agentDeviceId}:{})});
  opts.push(`<option value="${esc(val)}">${esc(m.label)} · ${esc(effortLabel(m,eff))} (${esc(sourceText(m))})</option>`);
 }
 sel.innerHTML=opts.join('');
 if(prev&&[...sel.options].some(o=>o.value===prev))sel.value=prev;
}
function populateAuthorForkSelect(preselectKey){
 const sel=$('#author-fork-question');if(!sel)return;
 const seen=new Set(),groups=[];
 for(const b of state.banks||[]){
  if(!Array.isArray(b.questions)||!b.questions.length)continue;
  const fresh=b.questions.filter(q=>q&&q.key&&!seen.has(q.key));
  for(const q of fresh)seen.add(q.key);
  if(!fresh.length)continue;
  groups.push(`<optgroup label="${esc(b.name)}">${fresh.map(q=>`<option value="${esc(q.key)}">${esc(q.title)} (${esc(q.revision||'')})</option>`).join('')}</optgroup>`);
 }
 const missing=Boolean(preselectKey)&&!seen.has(preselectKey);
 const placeholder=missing||!groups.length?`<option value="">${esc(tr(missing?'未找到指定的源题目，请重新选择':'暂无可优化题目'))}</option>`:'';
 sel.innerHTML=placeholder+groups.join('');
 if(missing||!groups.length)sel.value='';
 else if(preselectKey)sel.value=preselectKey;
}
function openAuthorDialog({mode='new',forkKey}={}){
 const dlg=$('#author-dialog');if(!dlg)return;
 populateAuthorModelSelect();
 populateAuthorForkSelect(forkKey);
 const curBank=bank();
 populateSuiteSelect($('#author-target-suite'),curBank?.customSuite?curBank.suiteId:'',{includeNew:true});
 syncAuthorTargetSuiteInput();
 if($('#author-target-suite-name'))$('#author-target-suite-name').value='';
 if($('#author-error'))$('#author-error').textContent='';
 setAuthorMode(mode);
 if(!dlg.open)dlg.showModal();
}
if($('#open-author'))$('#open-author').onclick=()=>openAuthorDialog({mode:'new'});
for(const btn of document.querySelectorAll('[data-author-mode]'))btn.onclick=()=>setAuthorMode(btn.dataset.authorMode);
if($('#author-target-suite'))$('#author-target-suite').onchange=syncAuthorTargetSuiteInput;
if($('#freeze-suite'))$('#freeze-suite').onchange=syncFreezeSuiteInput;
if($('#check-id'))$('#check-id').onchange=()=>{lastFreezeDraftKey='';renderAuthorWorkbench();};
if($('#author-pick-dir'))bind('#author-pick-dir',async()=>{
 const res=await rpc('pick_author_source_dir');
 if(res?.cancelled)return;
 authorSourceDir=res;
 if($('#author-dir-badge'))$('#author-dir-badge').hidden=false;
 if($('#author-dir-name'))$('#author-dir-name').textContent=`${res.name} · ${tr('{count} 个文件',{count:res.fileCount||0})}${res.truncated?'+':''}`;
});
if($('#author-clear-dir'))$('#author-clear-dir').onclick=()=>{
 authorSourceDir=null;
 if($('#author-dir-badge'))$('#author-dir-badge').hidden=true;
 if($('#author-dir-name'))$('#author-dir-name').textContent='';
};
if($('#copy-chat-prompt'))bind('#copy-chat-prompt',async()=>{
 const text=$('#author-chat-prompt')?.textContent||'';
 if(!text)return;
 if(typeof navigator!=='undefined'&&navigator.clipboard?.writeText){
  await navigator.clipboard.writeText(text);
  message('已复制出题指令，可直接在 Cindy 对话框粘贴发送。');
  if($('#author-error'))$('#author-error').textContent=tr('已复制出题指令，可直接在 Cindy 对话框粘贴发送。');
 }else{
  throw Error('当前环境不支持一键复制，请手动选中上方指令复制。');
 }
});
async function openDraftPreview(draftId,revision){
 const dlg=$('#draft-preview-dialog'),body=$('#draft-preview-body'),titleEl=$('#draft-preview-title'),subEl=$('#draft-preview-sub');
 if(!dlg||!body)return;
 titleEl.textContent=tr('草稿预览');
 subEl.textContent=`${draftId} · ${revision}`;
 body.innerHTML=`<p class="hint">${esc(tr('正在读取草稿内容…'))}</p>`;
 if(!dlg.open)dlg.showModal();
 try{
  const info=await rpc('draft_preview',{draftId,revision});
  titleEl.textContent=info.displayName||info.spec?.title||draftId;
  subEl.textContent=[`${draftId} · ${revision}`,info.spec?.environment?tr('环境：{env}',{env:info.spec.environment}):null,info.files?.length?tr('{count} 个文件',{count:info.files.length}):null].filter(Boolean).join(' · ');
  const sections=[];
  const latestCal=Array.isArray(info.calibrations)&&info.calibrations.length?info.calibrations.at(-1):null;
  if(latestCal?.results?.length){
   sections.push(`<div class="preview-section"><h3>${esc(tr('三组独立校准结果'))}</h3><div class="author-cal-grid">${renderCalibrationCells(latestCal.results)}</div></div>`);
  }
  if(Array.isArray(info.spec?.groups)&&info.spec.groups.length){
   const gHtml=info.spec.groups.map(g=>{
    const modeLabel=g.mode==='metric'?tr('连续数值指标'):g.mode==='all'?tr('全部通过'):tr('按比例计分');
    const detail=g.mode==='metric'&&g.metric?`${g.metric.label||g.metric.id}: ${g.metric.baseline} → ${g.metric.target}${g.metric.unit?' '+g.metric.unit:''}${Array.isArray(g.gate)&&g.gate.length?' · '+tr('门禁：{items}',{items:g.gate.join(', ')}):''}`:(Array.isArray(g.items)?g.items.join(' · '):'');
    return `<div class="preview-group-card"><div class="preview-group-head"><strong>${esc(g.id)}</strong><span class="pill subtle">${esc(modeLabel)} · ${esc(tr('权重'))} ${esc(g.weight)}</span></div>${detail?`<div class="hint">${esc(detail)}</div>`:''}</div>`;
   }).join('');
   sections.push(`<div class="preview-section"><h3>${esc(tr('评分规则'))}</h3><div class="preview-groups">${gHtml}</div></div>`);
  }
  if(info.taskMd?.text){
   sections.push(`<div class="preview-section"><h3>${esc(tr('公开题面 (TASK.md)'))}</h3><pre class="preview-md">${esc(info.taskMd.text)}</pre></div>`);
  }else{
   sections.push(`<p class="hint">${esc(tr('当前草稿尚未生成 candidate/TASK.md。'))}</p>`);
  }
  body.innerHTML=sections.join('');
 }catch(e){
  body.innerHTML=`<p class="author-card-error">${esc(tr(e.message))}</p>`;
 }
}
let pendingDiscardDraft=null;
function openDiscardDraftDialog(id,revision,name){
 pendingDiscardDraft={id,revision,name};
 if($('#discard-draft-summary'))$('#discard-draft-summary').textContent=tr('确定放弃未发布草稿「{name}」（{id} · {rev}）吗？',{name:name||id,id,rev:revision});
 $('#discard-draft-dialog')?.showModal();
}
if($('#draft-cards'))$('#draft-cards').addEventListener('click',e=>{
 const pBtn=e.target.closest('[data-preview-draft]');
 if(pBtn){void openDraftPreview(pBtn.dataset.previewDraft,pBtn.dataset.previewRev);return;}
 const dBtn=e.target.closest('[data-discard-draft]');
 if(dBtn)openDiscardDraftDialog(dBtn.dataset.discardDraft,dBtn.dataset.discardRev,dBtn.dataset.discardName);
});
if($('#confirm-discard-draft'))bind('#confirm-discard-draft',async()=>{
 const target=pendingDiscardDraft;if(!target)return;
 await rpc('discard_draft',{id:target.id,revision:target.revision});
 $('#discard-draft-dialog')?.close();
 pendingDiscardDraft=null;
 await refresh();
 message('已放弃该未发布草稿。');
});
if($('#author-open-task'))bind('#author-open-task',async()=>{
 const r=await rpc('author_open');
 if(!r?.opened)message('当前版本暂不支持直接跳转；请在插件详情「后台任务」中查看出题任务。');
});
if($('#author-allow-write'))bind('#author-allow-write',async()=>{await rpc('author_allow_write');await refresh();message('已授予写文件权限，正在继续出题。');});
if($('#author-autofix'))bind('#author-autofix',async()=>{
 const a=state.author;if(!a)return;
 await rpc('author_autofix',{id:a.id,revision:a.revision});
 await refresh();
 message('已把校准失败详情发回出题任务，AI 正在自动修复并准备重新校准。');
});
if($('#author-preview-active'))$('#author-preview-active').onclick=()=>{const a=state.author;if(a)void openDraftPreview(a.id,a.revision);};
bind('#resume-author',async()=>{await rpc('author');await refresh();});
bind('#retry-calibration',async()=>{const a=state.author;await rpc('retry_calibration',{id:a.id,revision:a.revision,checkId:a.checkId});await refresh();});
let endingAuthor;
bind('#end-author',async()=>{endingAuthor={id:state.author.id,revision:state.author.revision};$('#end-author-dialog').showModal();});
bind('#confirm-end-author',async()=>{await rpc('end_author',endingAuthor);$('#end-author-dialog').close();await refresh();});
bind('#create-bank',async()=>{
 const modelSelVal=$('#author-model')?.value||'';
 let modelConfig=null;if(modelSelVal){try{modelConfig=JSON.parse(modelSelVal);}catch{}}
 const targetSel=$('#author-target-suite')?.value||'';
 const targetSuiteId=targetSel&&targetSel!=='__new__'?targetSel:undefined;
 const targetSuiteName=targetSel==='__new__'?($('#author-target-suite-name')?.value||'').trim():undefined;
 if(targetSel==='__new__'&&!targetSuiteName)throw Error('请输入新自定义题库的名称');
 if(authorMode==='fork'){
  const srcKey=$('#author-fork-question')?.value||'';
  if(!srcKey)throw Error('请选择要优化的源题目');
  const changeNote=($('#author-fork-note')?.value||'').trim();
  const forkName=($('#author-fork-name')?.value||'').trim();
  const forkRev=($('#author-fork-rev')?.value||'').trim();
  const payload={forkFromQuestion:srcKey,...(changeNote?{changeNote}:{}),...(forkName?{name:forkName}:{}),...(forkRev?{revision:forkRev}:{}),...(modelConfig?{modelConfig}:{}),...(targetSuiteId?{targetSuiteId}:{}),...(targetSuiteName?{targetSuiteName}:{})};
  let res=await rpc('author',payload);
  if(res?.status==='download_required'){
   const ok=await confirmDownload(res);
   if(!ok){message('下载已取消');return;}
   res=await rpc('author',{...payload,downloadConfirmed:true,...(res.indexId?{expectedIndexId:res.indexId}:{}),...(res.indexIds?{expectedIndexIds:res.indexIds}:{})});
  }
  $('#author-dialog').close();
  if($('#author-fork-note'))$('#author-fork-note').value='';
  if($('#author-fork-name'))$('#author-fork-name').value='';
  if($('#author-fork-rev'))$('#author-fork-rev').value='';
  await refresh();
  message('已派生新版本草稿并启动 AI 优化，完成后会自动执行三组独立校准。');
  return;
 }
 const name=$('#bank-name').value.trim(),srcText=$('#source').value.trim();
 if(!name||(!srcText&&!authorSourceDir))throw Error('请填写名称与选定的任务记录');
 const bodyText=srcText||tr('基于附带的本地项目目录摘要提炼一道真实工程查错题：{name}',{name});
 await rpc('author',{name,records:[{sessionId:'user-selected-excerpts',text:'题目名称：'+name+'\n'+bodyText}],...(authorSourceDir?.summaryText?{sourceSummary:authorSourceDir.summaryText}:{}),...(modelConfig?{modelConfig}:{}),...(targetSuiteId?{targetSuiteId}:{}),...(targetSuiteName?{targetSuiteName}:{})});
 $('#author-dialog').close();
 $('#bank-name').value='';$('#source').value='';
 authorSourceDir=null;if($('#author-dir-badge'))$('#author-dir-badge').hidden=true;
 await refresh();
 message('正在整理题目，完成后会出现在待加入列表。');
});
bind('#freeze',async()=>{
 const fSuite=$('#freeze-suite')?.value||'';
 const suiteId=fSuite&&fSuite!=='__new__'?fSuite:undefined;
 const suiteName=fSuite==='__new__'?($('#freeze-suite-name')?.value||'').trim():undefined;
 if(fSuite==='__new__'&&!suiteName)throw Error('请输入新自定义题库的名称');
 const r=await rpc('freeze',{checkId:$('#check-id').value,...(suiteId?{suiteId}:{}),...(suiteName?{suiteName}:{})});
 bankId=r.suiteBankId||r.key;
 if($('#freeze-suite-name'))$('#freeze-suite-name').value='';
 lastFreezeDraftKey='';
 await refresh();
 message(r.suiteBankId?'新版本已冻结并加入所选自定义题库。':'新版本已加入本地题库。');
});
let suiteTab='suites',editingSuiteId=null,editingSuiteKeys=new Set(),pendingRenameCustomKey=null,pendingDeleteCustom=null;
function setSuiteTab(t){
 suiteTab=t==='questions'?'questions':'suites';
 for(const btn of document.querySelectorAll('[data-suite-tab]'))btn.setAttribute('aria-selected',String(btn.dataset.suiteTab===suiteTab));
 if($('#suite-pane-suites'))$('#suite-pane-suites').hidden=suiteTab!=='suites';
 if($('#suite-pane-questions'))$('#suite-pane-questions').hidden=suiteTab!=='questions';
}
function renderSuiteQuestionPicker(){
 const box=$('#suite-question-list');if(!box)return;
 const includeOfficial=$('#suite-include-official')?.checked===true;
 const customs=Array.isArray(state.customQuestions)?state.customQuestions:[];
 const items=[...customs.map(q=>({key:q.key,title:q.displayName||q.title,revision:q.revision,tag:tr('私人题目')}))];
 if(includeOfficial){
  const seen=new Set(items.map(i=>i.key));
  for(const b of state.banks||[]){
   if(b.customSuite||b.customQuestion)continue;
   for(const q of b.questions||[]){
    if(seen.has(q.key))continue;seen.add(q.key);
    items.push({key:q.key,title:q.title,revision:q.revision||'',tag:b.name});
   }
  }
 }
 box.innerHTML=items.length?items.map(q=>`<label class="question-pick"><input type="checkbox" data-suite-q="${esc(q.key)}"${editingSuiteKeys.has(q.key)?' checked':''}><span class="question-pick-main">${esc(q.title)}<small>${esc(q.revision)}</small></span><span class="pill subtle">${esc(q.tag)}</span></label>`).join(''):`<p class="empty">${esc(tr('还没有已发布的私人题目，请先创建并校准题目。'))}</p>`;
}
function openSuiteEditor(suite,{preselectKeys}={}){
 const ed=$('#suite-editor');if(!ed)return;
 editingSuiteId=suite?.id||null;
 editingSuiteKeys=new Set(preselectKeys||suite?.questionKeys||[]);
 if($('#suite-editor-title'))$('#suite-editor-title').textContent=tr(suite?'编辑自定义题库':'新建自定义题库');
 if($('#suite-name-input'))$('#suite-name-input').value=suite?.name||'';
 if($('#suite-desc-input'))$('#suite-desc-input').value=suite?.description||'';
 const hasNonCustom=[...editingSuiteKeys].some(k=>!k.startsWith('custom:'));
 if($('#suite-include-official'))$('#suite-include-official').checked=hasNonCustom;
 renderSuiteQuestionPicker();
 ed.hidden=false;
 $('#suite-name-input')?.focus();
}
function renderSuiteManager(){
 const suites=Array.isArray(state.customSuites)?state.customSuites:[];
 const customs=Array.isArray(state.customQuestions)?state.customQuestions:[];
 if($('#suite-list-hint'))$('#suite-list-hint').textContent=tr('已有 {suites} 个自定义题库 · {questions} 道私人题目',{suites:suites.length,questions:customs.length});
 const listEl=$('#suite-list');
 if(listEl){
  listEl.innerHTML=suites.length?suites.map(s=>{
   const customKeys=(s.questionKeys||[]).filter(k=>k.startsWith('custom:'));
   return `<div class="suite-row"><div class="suite-row-main"><strong>${esc(s.name)}</strong><span class="hint">${esc(tr('{count} 道题',{count:(s.questionKeys||[]).length}))}${s.description?' · '+esc(s.description):''}</span></div><div class="suite-row-actions"><button type="button" class="small quiet" data-suite-use="${esc(s.id)}">${esc(tr('切换使用'))}</button><button type="button" class="small quiet" data-suite-edit="${esc(s.id)}">${esc(tr('编辑'))}</button>${customKeys.length?`<button type="button" class="small quiet" data-suite-export="${esc(s.id)}">${esc(tr('导出 .zip'))}</button>`:''}<button type="button" class="small danger-quiet" data-suite-del="${esc(s.id)}">${esc(tr('解散'))}</button></div></div>`;
  }).join(''):`<p class="empty">${esc(tr('尚未建立自定义题库分组；点击「＋ 新建自定义题库」可将多道私人题目组合为一套题库一起评测与排行。'))}</p>`;
 }
 const qList=$('#custom-questions-list');
 if(qList){
  qList.innerHTML=customs.length?customs.map(q=>{
   const suiteNames=(q.suiteIds||[]).map(sid=>suites.find(s=>s.id===sid)?.name).filter(Boolean);
   return `<div class="custom-q-row"><div class="custom-q-main"><strong>${esc(q.displayName)}</strong><span class="hint">${esc(q.questionId)} · ${esc(q.revision)}${suiteNames.length?' · '+esc(suiteNames.join(', ')):''}</span></div><div class="custom-q-actions"><button type="button" class="small quiet" data-cq-rename="${esc(q.key)}" data-cq-name="${esc(q.displayName)}">${esc(tr('重命名'))}</button><button type="button" class="small quiet" data-cq-fork="${esc(q.key)}">${esc(tr('优化新版本'))}</button><button type="button" class="small quiet" data-cq-export="${esc(q.key)}" data-cq-name="${esc(q.displayName)}">${esc(tr('导出 .zip'))}</button><button type="button" class="small danger-quiet" data-cq-delete="${esc(q.key)}" data-cq-name="${esc(q.displayName)}">${esc(tr('删除'))}</button></div></div>`;
  }).join(''):`<p class="empty">${esc(tr('还没有已发布的私人题目。'))}</p>`;
 }
}
function openSuiteDialog({tabName='suites',editSuite=null,preselectKeys=null}={}){
 const dlg=$('#suite-dialog');if(!dlg)return;
 if($('#suite-dialog-status'))$('#suite-dialog-status').textContent='';
 setSuiteTab(tabName);
 renderSuiteManager();
 if(editSuite||preselectKeys)openSuiteEditor(editSuite,{preselectKeys});
 else if($('#suite-editor'))$('#suite-editor').hidden=true;
 if(!dlg.open)dlg.showModal();
}
function openRenameCustomDialog(key,currentName){
 pendingRenameCustomKey=key;
 if($('#rename-custom-input'))$('#rename-custom-input').value=currentName||'';
 if($('#rename-custom-error'))$('#rename-custom-error').textContent='';
 $('#rename-custom-dialog')?.showModal();
 $('#rename-custom-input')?.focus();
}
function openDeleteCustomDialog(key,currentName){
 pendingDeleteCustom={key,name:currentName||key};
 if($('#delete-custom-summary'))$('#delete-custom-summary').textContent=tr('确定删除私人题目「{name}」吗？',{name:currentName||key});
 $('#delete-custom-dialog')?.showModal();
}
async function exportCustomKeys(keys,name){
 const res=await rpc('export_custom_bank',{keys,name});
 const msg=res?.saved?tr('已导出离线题包「{file}」（{count} 道题，解压后可通过「导入题库」载入）。',{file:res.fileName,count:res.questionCount||keys.length}):tr('已取消另存，离线题包仍保留在本地作品库。');
 message(msg);
 if($('#suite-dialog-status'))$('#suite-dialog-status').textContent=msg;
}
if($('#manage-suites'))$('#manage-suites').onclick=()=>openSuiteDialog({tabName:'suites'});
for(const btn of document.querySelectorAll('[data-suite-tab]'))btn.onclick=()=>setSuiteTab(btn.dataset.suiteTab);
if($('#suite-new-btn'))$('#suite-new-btn').onclick=()=>openSuiteEditor(null);
if($('#suite-editor-cancel'))$('#suite-editor-cancel').onclick=()=>{if($('#suite-editor'))$('#suite-editor').hidden=true;editingSuiteId=null;};
if($('#suite-include-official'))$('#suite-include-official').onchange=renderSuiteQuestionPicker;
if($('#suite-question-list'))$('#suite-question-list').addEventListener('change',e=>{
 const inp=e.target.closest('input[data-suite-q]');if(!inp)return;
 if(inp.checked)editingSuiteKeys.add(inp.value);else editingSuiteKeys.delete(inp.value);
});
if($('#suite-editor-save'))bind('#suite-editor-save',async()=>{
 const name=($('#suite-name-input')?.value||'').trim(),description=($('#suite-desc-input')?.value||'').trim();
 if(!name)throw Error('请填写自定义题库名称。');
 if(!editingSuiteKeys.size)throw Error('请至少选择一道题目加入题库。');
 const res=await rpc('save_custom_suite',{...(editingSuiteId?{id:editingSuiteId}:{}),name,description,questionKeys:[...editingSuiteKeys]});
 if($('#suite-editor'))$('#suite-editor').hidden=true;
 editingSuiteId=null;
 bankId=res.bankId||bankId;
 await refresh();
 renderSuiteManager();
 if($('#suite-dialog-status'))$('#suite-dialog-status').textContent=tr('已保存自定义题库「{name}」。',{name});
 message(tr('已保存自定义题库「{name}」。',{name}));
});
if($('#suite-list'))$('#suite-list').addEventListener('click',async e=>{
 const btn=e.target.closest('button');if(!btn)return;
 const suites=state.customSuites||[];
 if(btn.dataset.suiteUse){bankId='suite:'+btn.dataset.suiteUse;$('#suite-dialog')?.close();renderModels();await refresh();return;}
 if(btn.dataset.suiteEdit){const s=suites.find(x=>x.id===btn.dataset.suiteEdit);if(s)openSuiteEditor(s);return;}
 if(btn.dataset.suiteExport){
  const s=suites.find(x=>x.id===btn.dataset.suiteExport);if(!s)return;
  const customKeys=(s.questionKeys||[]).filter(k=>k.startsWith('custom:'));
  if(!customKeys.length)return;
  btn.disabled=true;try{await exportCustomKeys(customKeys,s.name);}catch(err){if($('#suite-dialog-status'))$('#suite-dialog-status').textContent=tr(err.message);}finally{btn.disabled=false;}
  return;
 }
 if(btn.dataset.suiteDel){
  btn.disabled=true;
  try{
   await rpc('delete_custom_suite',{id:btn.dataset.suiteDel});
   if(bankId==='suite:'+btn.dataset.suiteDel)bankId='default';
   await refresh();renderSuiteManager();
   if($('#suite-dialog-status'))$('#suite-dialog-status').textContent=tr('已解散自定义题库分组（原私人题目与成绩均保留）。');
  }catch(err){if($('#suite-dialog-status'))$('#suite-dialog-status').textContent=tr(err.message);}finally{btn.disabled=false;}
 }
});
if($('#custom-questions-list'))$('#custom-questions-list').addEventListener('click',async e=>{
 const btn=e.target.closest('button');if(!btn)return;
 if(btn.dataset.cqRename){openRenameCustomDialog(btn.dataset.cqRename,btn.dataset.cqName);return;}
 if(btn.dataset.cqFork){$('#suite-dialog')?.close();openAuthorDialog({mode:'fork',forkKey:btn.dataset.cqFork});return;}
 if(btn.dataset.cqExport){btn.disabled=true;try{await exportCustomKeys([btn.dataset.cqExport],btn.dataset.cqName||'custom-question');}catch(err){if($('#suite-dialog-status'))$('#suite-dialog-status').textContent=tr(err.message);}finally{btn.disabled=false;}return;}
 if(btn.dataset.cqDelete){openDeleteCustomDialog(btn.dataset.cqDelete,btn.dataset.cqName);return;}
});
if($('#confirm-rename-custom'))bind('#confirm-rename-custom',async()=>{
 const name=($('#rename-custom-input')?.value||'').trim();
 if(!pendingRenameCustomKey||!name)throw Error('请输入题目名称。');
 await rpc('rename_custom_question',{key:pendingRenameCustomKey,name});
 $('#rename-custom-dialog')?.close();
 pendingRenameCustomKey=null;
 await refresh();
 if($('#suite-dialog')?.open)renderSuiteManager();
 message('已更新私人题目名称。');
});
if($('#confirm-delete-custom'))bind('#confirm-delete-custom',async()=>{
 const target=pendingDeleteCustom;if(!target)return;
 await rpc('delete_custom_question',{key:target.key});
 $('#delete-custom-dialog')?.close();
 pendingDeleteCustom=null;
 if(bankId===target.key)bankId='default';
 await refresh();
 if($('#suite-dialog')?.open)renderSuiteManager();
 message(tr('已删除私人题目「{name}」（历史评测成绩已保留）。',{name:target.name}));
});
if($('#custom-bank-edit'))$('#custom-bank-edit').onclick=()=>{
 const b=bank();if(!b)return;
 if(b.customSuite){const s=(state.customSuites||[]).find(x=>x.id===b.suiteId);openSuiteDialog({tabName:'suites',editSuite:s});}
 else if(b.customQuestion)openSuiteDialog({tabName:'suites',preselectKeys:[b.id]});
};
if($('#custom-bank-rename'))$('#custom-bank-rename').onclick=()=>{const b=bank();if(b?.customQuestion)openRenameCustomDialog(b.id,b.name);};
if($('#custom-bank-export'))bind('#custom-bank-export',async()=>{
 const b=bank();if(!b)return;
 const keys=(b.questions||[]).map(q=>q.key).filter(k=>k.startsWith('custom:'));
 if(!keys.length)throw Error('当前题库中没有可导出的私人自建题目。');
 await exportCustomKeys(keys,b.name);
});
if($('#custom-bank-delete'))$('#custom-bank-delete').onclick=()=>{const b=bank();if(b?.customQuestion)openDeleteCustomDialog(b.id,b.name);};
bind('#export',async()=>{const runIds=[...new Set(standingsRows.flatMap(r=>r.details.flatMap(d=>d.records.map(x=>x.runId))))];const r=await rpc('export',{runIds,standings:{title:[...state.banks,...(state.historicalBanks||[])].find(b=>b.id===historyBankId)?.name||(historySourceNumber?tr('未关联题库')+' '+historySourceNumber:tr('模型成绩')),mode:scoreMode,questions:standingsQuestions}});const msg=r.saved?'网页已导出。':'已取消另存，报告仍保留在本地作品库。';message(msg);if(typeof $==='function'&&$('#share-status'))$('#share-status').textContent=tr(msg);});
let shareTheme='light',shareCollapse=true,shareIncludePareto=true,shareModel=null,shareCharImg=null,shareRenderSeq=0;
function shareTitleAndSub(){
 const b=[...state.banks,...(state.historicalBanks||[])].find(x=>x.id===historyBankId);
 const title=b?.name||(historySourceNumber?tr('未关联题库')+' '+historySourceNumber:tr('模型成绩'));
 const subtitle=b?.description?tr(b.description):tr('真实工程任务 · 独立自动化验收 · 客观分值评测');
 return {title,subtitle};
}
async function renderSharePreview(){
 if(typeof EvalShareCard==='undefined'||!$('#share-canvas'))return null;
 const seq=++shareRenderSeq;
 if(!shareCharImg&&typeof EvalShareCard.loadBrandCharacter==='function'){
  shareCharImg=await EvalShareCard.loadBrandCharacter().catch(()=>null);
 }
 if(seq!==shareRenderSeq)return shareModel;
 const {title,subtitle}=shareTitleAndSub();
 const gradedRows=standingsRows.filter(r=>(Number(r?.answered)||0)>0);
 shareModel=EvalShareCard.buildShareCardModel(gradedRows.length?gradedRows:standingsRows,{
  t:tr,title,subtitle,mode:scoreMode,questionCount:standingsQuestions.length,
  collapseEfforts:shareCollapse,includePareto:shareIncludePareto,
  label:r=>modelDisplayName(r),
  effort:r=>displayEffort(null,r.effort,r.executedEfforts),
  tags:(r,mixedPerm)=>[...(r.fast==='ultrafast'?['Ultrafast']:r.fast===true?['Fast']:[]),...(mixedPerm&&r.permissionMode?[tr(r.permissionMode==='bypassPermissions'?'完全权限':'Auto 审批')]:[])],
 });
 for(const btn of document.querySelectorAll('[data-share-theme]'))btn.setAttribute('aria-pressed',String(btn.dataset.shareTheme===shareTheme));
 const colBtn=$('#share-collapse');
 if(colBtn){colBtn.hidden=!shareModel.hasMulti;colBtn.setAttribute('aria-pressed',String(shareCollapse));}
 const parBtn=$('#share-pareto');
 const entriesAll=EvalCharts.enrichRows(gradedRows.length?gradedRows:standingsRows);
 const canPareto=entriesAll.filter(e=>e.avgCostUSD!=null).length>=2||entriesAll.filter(e=>e.avgDurationSeconds!=null).length>=2;
 if(parBtn){parBtn.hidden=!canPareto;parBtn.setAttribute('aria-pressed',String(shareIncludePareto));}
 EvalShareCard.renderShareCardToCanvas($('#share-canvas'),shareModel,{t:tr,theme:shareTheme,scale:2,characterImg:shareCharImg});
 const canAct=shareModel.rows.length>0;
 if($('#share-save'))$('#share-save').disabled=!canAct;
 if($('#share-copy'))$('#share-copy').disabled=!canAct;
 return shareModel;
}
if($('#share-card'))$('#share-card').onclick=()=>{
 const dlg=$('#share-dialog');if(!dlg||typeof EvalShareCard==='undefined')return;
 const prefersDark=typeof window.matchMedia==='function'&&window.matchMedia('(prefers-color-scheme: dark)').matches;
 shareTheme=prefersDark?'dark':'light';
 const entries=typeof EvalCharts!=='undefined'?EvalCharts.enrichRows(standingsRows):[];
 shareCollapse=collapseEfforts==='auto'?(typeof EvalCharts!=='undefined'?EvalCharts.shouldAutoCollapseEfforts(entries):true):collapseEfforts===true;
 shareIncludePareto=true;
 if($('#share-status'))$('#share-status').textContent='';
 if(!dlg.open)dlg.showModal();
 void renderSharePreview();
};
for(const btn of document.querySelectorAll('[data-share-theme]'))btn.onclick=()=>{shareTheme=btn.dataset.shareTheme==='dark'?'dark':'light';if($('#share-status'))$('#share-status').textContent='';void renderSharePreview();};
if($('#share-collapse'))$('#share-collapse').onclick=()=>{shareCollapse=!shareCollapse;if($('#share-status'))$('#share-status').textContent='';void renderSharePreview();};
if($('#share-pareto'))$('#share-pareto').onclick=()=>{shareIncludePareto=!shareIncludePareto;if($('#share-status'))$('#share-status').textContent='';void renderSharePreview();};
async function captureSharePng(){
 const canvas=$('#share-canvas');if(!canvas)throw Error('分享图片尚未生成');
 if(!shareModel||!shareCharImg)await renderSharePreview();
 const dataUrl=canvas.toDataURL('image/png');
 return {dataUrl,pngBase64:EvalShareCard.pngDataUrlToBase64(dataUrl),name:EvalShareCard.buildShareFilename(shareModel?.title,shareTheme)};
}
if($('#share-save'))bind('#share-save',async()=>{
 const {pngBase64,name}=await captureSharePng();
 const r=await rpc('save_share_image',{pngBase64,name});
 const msg=r.saved?'分享图片已保存。':'已取消另存，分享图片仍保留在本地作品库。';
 message(msg);if($('#share-status'))$('#share-status').textContent=tr(msg);
});
if($('#share-copy'))bind('#share-copy',async()=>{
 const {pngBase64}=await captureSharePng();
 const r=await rpc('copy_share_image',{pngBase64});
 if(r?.copied){
  const msg='已复制高清分享图到剪贴板，可直接粘贴到社交平台。';
  message(msg);if($('#share-status'))$('#share-status').textContent=tr(msg);return;
 }
 if(typeof navigator!=='undefined'&&navigator.clipboard?.write&&typeof ClipboardItem==='function'){
  const blob=await new Promise(resolve=>$('#share-canvas').toBlob(resolve,'image/png'));
  if(blob){
   await navigator.clipboard.write([new ClipboardItem({'image/png':blob})]);
   const msg='已复制高清分享图到剪贴板，可直接粘贴到社交平台。';
   message(msg);if($('#share-status'))$('#share-status').textContent=tr(msg);return;
  }
 }
 throw Error(r?.message||'当前版本暂不支持直接复制图片，请点击「保存图片 (.png)」保存后发送。');
});
bind('#pick-root',async()=>{await rpc('setup_root');await refresh();if($('#advanced')?.open)void refreshStorageSummary();});bind('#pick-bank',async()=>{await rpc('setup_bank');await refresh();});bind('#import',async()=>{await rpc('setup_bank');await refresh();message('题库已载入。');});
let latestStorageSummary=null;
function renderStorageSummary(s){
 latestStorageSummary=s||null;
 const totalEl=$('#storage-total'),bdEl=$('#storage-breakdown'),safeBtn=$('#prune-safe'),snapBtn=$('#prune-snapshots');
 if(!s){
  if(totalEl)totalEl.textContent='--';
  if(safeBtn)safeBtn.disabled=true;
  if(snapBtn)snapBtn.disabled=true;
  return;
 }
 if(totalEl)totalEl.textContent=formatBytes(s.totalBytes||0);
 const parts=[
  tr('题包缓存 {size}',{size:formatBytes(s.onlineBanksBytes||0)}),
  tr('评测记录 {size}',{size:formatBytes(s.runsBytes||0)}),
 ];
 if(s.reclaimableSafeBytes>0){
  parts.push(tr('可无损释放 {size}',{size:formatBytes(s.reclaimableSafeBytes)}));
 }
 if(s.prunableSnapshotsBytes>0){
  parts.push(tr('答卷快照 {size} ({count} 份)',{size:formatBytes(s.prunableSnapshotsBytes),count:s.prunableSnapshotsCount||0}));
 }
 if(bdEl)bdEl.textContent=parts.join(' · ');
 if(safeBtn){
  safeBtn.disabled=false;
  safeBtn.textContent=s.reclaimableSafeBytes>0?tr('一键释放冗余空间 ({size})',{size:formatBytes(s.reclaimableSafeBytes)}):tr('优化与去重缓存');
 }
 if(snapBtn){
  snapBtn.disabled=!(s.prunableSnapshotsCount>0);
  snapBtn.textContent=s.prunableSnapshotsCount>0?tr('清理答卷快照 ({size})',{size:formatBytes(s.prunableSnapshotsBytes)}):tr('清理答卷快照（保留成绩）');
 }
}
async function refreshStorageSummary(){
 if(!$('#storage-card'))return;
 try{renderStorageSummary(await rpc('storage_summary'));}
 catch(e){if($('#storage-breakdown'))$('#storage-breakdown').textContent=tr(e.message);}
}
if($('#advanced'))$('#advanced').addEventListener('toggle',()=>{if($('#advanced').open)void refreshStorageSummary();});
if($('#storage-refresh'))bind('#storage-refresh',async()=>{await refreshStorageSummary();});
if($('#prune-safe'))bind('#prune-safe',async()=>{
 const res=await rpc('prune_storage',{mode:'safe'});
 if(res?.summary)renderStorageSummary(res.summary);else await refreshStorageSummary();
 const totalReclaimed=(res?.freedBytes||0)+(res?.dedupedBankBytes||0);
 if(totalReclaimed>0){
  message(tr('已释放/去重 {size}（保留全部成绩与离线重评能力）。',{size:formatBytes(totalReclaimed)}));
 }else{
  message(tr('当前没有可释放的冗余缓存。'));
 }
});
if($('#prune-snapshots'))$('#prune-snapshots').onclick=()=>{
 const s=latestStorageSummary;
 if(!s||!(s.prunableSnapshotsCount>0))return;
 if($('#prune-snapshots-summary'))$('#prune-snapshots-summary').textContent=tr('确定清理 {count} 份历史答卷快照（约 {size}）并同时释放冗余工作区吗？',{count:s.prunableSnapshotsCount,size:formatBytes((s.prunableSnapshotsBytes||0)+(s.reclaimableSafeBytes||0))});
 $('#prune-snapshots-dialog')?.showModal();
};
if($('#confirm-prune-snapshots'))bind('#confirm-prune-snapshots',async()=>{
 const res=await rpc('prune_storage',{mode:'prune_snapshots'});
 $('#prune-snapshots-dialog')?.close();
 if(res?.summary)renderStorageSummary(res.summary);else await refreshStorageSummary();
 await refresh();
 const totalReclaimed=(res?.freedBytes||0)+(res?.dedupedBankBytes||0);
 message(tr('已清理 {count} 份历史答卷快照，共释放 {size}；全部成绩已保留。',{count:res?.prunedSnapshots||0,size:formatBytes(totalReclaimed)}));
});
let onlineQuestionsMeta=[],onlinePinned=false;
bind('#online-check',async()=>{const url=$('#bank-url').value.trim(),r=await rpc('online_inspect',{url});await rpc('save_source',{url});onlineIndex=r.indexId;onlinePinned=!!r.pinned;onlineQuestionsMeta=r.questions||[];$('#online-questions').innerHTML=onlineQuestionsMeta.map(q=>`<label class="question-item"><input name="online-question" type="checkbox" value="${esc(q.key)}"> ${esc(q.title)} · ${formatBytes(q.bytes)}${q.expandedBytes?' / '+tr('展开约')+' '+formatBytes(q.expandedBytes):''}</label>`).join('');message(r.pinned?'题库索引已通过内置 SHA-256 校验。':tr('自定义发布源未内置钉死，请核对索引 SHA-256：{sha}',{sha:r.indexId||''}));});
bind('#online-download',async()=>{const qs=[...document.querySelectorAll('[name=online-question]:checked')].map(e=>e.value);if(!onlineIndex||!qs.length)throw Error('请先检查题库并选择题目');const selected=onlineQuestionsMeta.filter(q=>qs.includes(q.key));const ok=await confirmDownload({indexId:onlineIndex,pinned:onlinePinned,items:selected.length?selected:qs.map(k=>({key:k,bytes:0,expandedBytes:0})),totalDownloadBytes:selected.reduce((n,x)=>n+(x.bytes||0),0),totalExpandedBytes:selected.reduce((n,x)=>n+(x.expandedBytes||0),0)});if(!ok){message('下载已取消');return;}for(const question of qs)await rpc('online_install',{indexId:onlineIndex,question});await refresh();message('题库已下载并校验，可离线运行。');});
async function syncProgress(){if(document.hidden)return;try{await refresh();}catch(e){$('#sync-state').textContent=tr('连接暂时中断，正在自动重连；已有进度保留。');if(!state.job)message(e.message);}}
syncProgress();setInterval(syncProgress,5000);document.addEventListener('visibilitychange',()=>{if(!document.hidden)syncProgress();});window.addEventListener('online',syncProgress);window.addEventListener('focus',syncProgress);
window.evalLocaleReady.then(()=>{renderBankSelector();renderModels();summary();history();renderJob();if(typeof renderAuthorWorkbench==='function')renderAuthorWorkbench();if(typeof renderCustomBankBar==='function')renderCustomBankBar();syncProgress();});

function downloadProgress(p){
 const panel=$('#download-panel'),meter=$('#download-meter'),cancel=$('#download-cancel');
 panel.hidden=false;
 const labels={stopping:'正在停止评测',queued:'等待下载',downloading:'正在下载题库',verifying:'正在校验文件',retrying:'网络重试中',unpacking:'正在解包并校验题库',ready:'题库已就绪',completed:p.fromCache?'已使用缓存文件':'文件下载完成',cancelled:'下载已取消',failed:'下载失败，请重试'};
 $('#download-label').textContent=tr(labels[p.phase]||'正在准备题库');
 if(p.phase==='downloading'&&p.total>0){meter.value=Math.min(100,p.loaded/p.total*100);$('#download-detail').textContent=(p.loaded/1048576).toFixed(1)+' / '+(p.total/1048576).toFixed(1)+' MiB · '+(p.speedBps/1048576).toFixed(1)+' MiB/s';}
 else{meter.removeAttribute('value');$('#download-detail').textContent='';}
 if(['ready','completed'].includes(p.phase))meter.value=100;
 cancel.hidden=['ready','cancelled','failed'].includes(p.phase);
 cancel.onclick=()=>rpc('cancel_download').catch(e=>message(e.message));
}
