const channel=new BroadcastChannel('eval-lab'),pending=new Map();
channel.onmessage=({data:m})=>{if(m?.type==='job-progress'){state.job=m.job;renderJob();return;}if(m?.type==='download-progress'){downloadProgress(m);return;}if(m?.type==='progress'){message(m.message);return;}if(m?.type==='response'&&pending.has(m.id)){const p=pending.get(m.id);clearInterval(p.timer);clearTimeout(p.deadline);pending.delete(m.id);m.ok?p.resolve(m.result):p.reject(Error(m.message));}};
async function rpc(action,args={}){const wake=await fetch('/wake');if(!wake.ok)throw Error('插件未能唤醒');return new Promise((resolve,reject)=>{const id=crypto.randomUUID(),m={type:'request',id,action,args};const send=()=>channel.postMessage(m);const timer=setInterval(send,700),deadline=setTimeout(()=>{clearInterval(timer);pending.delete(id);reject(Error('响应尚未到达，请查看任务状态；不要重复启动评测。'));},action==='status'?15000:900000);pending.set(id,{resolve,reject,timer,deadline});send();});}
const $=s=>document.querySelector(s),tr=(t,params)=>window.evalTranslate?window.evalTranslate(t,params):t;
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let state={banks:[],models:[],runs:[],drafts:[]},bankId='default',busy=false,refreshing=false,modelStamp='',onlineIndex=null,dismissedJobId=null,modelsLoaded=false;
// Configurations to test, kept across visits on this device. Catalog rows are matched by identity, never by list position.
const PICKS_KEY='eval-picks-v1',PERMISSION_KEY='eval-permission';
const pickKey=x=>JSON.stringify([x.provider,x.harness,x.model]);
let picks=[];try{picks=(JSON.parse(localStorage.getItem(PICKS_KEY)||'[]')||[]).filter(x=>x&&['model','harness','provider'].every(k=>typeof x[k]==='string')).map(x=>({model:x.model,harness:x.harness,provider:x.provider,efforts:new Set((Array.isArray(x.efforts)?x.efforts:[]).filter(e=>typeof e==='string')),fast:x.fast===true}));}catch{picks=[];}
let permissionChoice='auto';try{if(localStorage.getItem(PERMISSION_KEY)==='bypassPermissions')permissionChoice='bypassPermissions';}catch{}
function savePicks(){try{localStorage.setItem(PICKS_KEY,JSON.stringify(picks.map(p=>({model:p.model,harness:p.harness,provider:p.provider,efforts:[...p.efforts],...(p.fast?{fast:true}:{})}))));}catch{}}
const catalogRow=p=>state.models.find(m=>m.model===p.model&&m.harness===p.harness&&m.provider===p.provider);
const defaultEffort=m=>m.defaultEffort&&m.efforts.includes(m.defaultEffort)?m.defaultEffort:m.efforts.includes('medium')?'medium':m.efforts[0];
const validEfforts=(p,m)=>m.efforts.filter(e=>p.efforts.has(e));
function message(t){$('#status').textContent=tr(t);$('#launch-status').textContent='';}
function bank(){return state.banks.find(b=>b.id===bankId);}
function configs(){return picks.flatMap(p=>{const m=catalogRow(p);return m?validEfforts(p,m).map(effort=>({model:p.model,harness:p.harness,provider:p.provider,effort,...(p.fast&&m.fast?{fast:true}:{})})):[];});}
const permissionModes=()=>Array.isArray(state.permissionModes)&&state.permissionModes.length?state.permissionModes:['auto'];
const chosenPermission=()=>permissionModes().includes(permissionChoice)?permissionChoice:'auto';
const permissionLabel=mode=>tr(mode==='bypassPermissions'?'完全权限':'Auto 审批');
function summary(){const n=bank()?.questions.length||0,c=configs().length,missing=picks.some(p=>{const m=catalogRow(p);return m&&!validEfforts(p,m).length;});$('#summary').innerHTML=`<b>${n*c}</b> ${esc(tr('次作答'))}<span class="summary-detail">${esc(`${n} ${tr('道题')} × ${c} ${tr('组配置')}`+(permissionModes().length>1?' · '+permissionLabel(chosenPermission()):''))}</span>`;$('#models-meta').textContent=picks.length?tr('{models} 个模型 · {configs} 组配置',{models:picks.length,configs:c}):'';$('#start').disabled=busy||['running','stopping'].includes(state.job?.status)||!n||!c||missing;$('#start').textContent=tr(['running','stopping'].includes(state.job?.status)?'评测进行中':busy?'正在准备…':'开始测试');$('#start').setAttribute('aria-busy',String(busy));$('#launch-hint').textContent=tr(!c?'请先选择模型和思考强度。':missing?'请为已选模型选择至少一个强度。':'');}
// Display only: every stored or exported value keeps the catalog effort id.
const ENGINE_LABELS={'claude-code':'Claude Code',codex:'Codex',pi:'Pi',acp:'插件引擎'},EFFORT_LABELS={default:'默认',minimal:'最低',low:'低',medium:'中',high:'高',xhigh:'超高',max:'最高',ultra:'极高'},EFFORT_ORDER=Object.keys(EFFORT_LABELS);
const engineLabel=h=>tr(ENGINE_LABELS[h]||h||'');
const effortLabel=(m,e)=>EFFORT_LABELS[e]?tr(EFFORT_LABELS[e]):(m?.effortNames?.[e]||e);
const sourceText=m=>[m.providerLabel||m.provider,engineLabel(m.harness)].filter(Boolean).join(' · ');
// First and last word initials keep same-family models apart (GPT-6 Astra → GA, Grok 4.7 → G4).
const monogram=label=>{const w=String(label||'').split(/[\s\-_·/]+/).map(x=>x.match(/[\p{L}\p{N}]/u)?.[0]).filter(Boolean);return (w.length>1?w[0]+w[w.length-1]:w[0]||'?').toUpperCase();};
const ICON={check:'<svg class="i-check" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.4 6.6 11.4 12.5 4.8"/></svg>',bolt:'<svg class="i-bolt" viewBox="0 0 16 16" aria-hidden="true"><path d="M9.2 1.6 3.6 9.1h4l-.8 5.3 5.6-7.5h-4z"/></svg>',close:'<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 4.5l7 7m0-7-7 7"/></svg>',top:'<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 2.8h9M8 13.2V5.8M5.2 8.4 8 5.6l2.8 2.8"/></svg>',compare:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 19.5h14M7.5 16V11M12 16V6M16.5 16v-3"/></svg>'};
// The same model offered by other connected sources on this computer; switching keeps the pick's efforts where supported.
const alternatives=m=>state.models.filter(x=>(x.model===m.model||String(x.label).toLowerCase()===String(m.label).toLowerCase())&&(x.visible!==false||pickKey(x)===pickKey(m)));
function addPick(m,{effort,fast}={}){const key=pickKey(m);let p=picks.find(x=>pickKey(x)===key);const isNew=!p;if(!p){p={model:m.model,harness:m.harness,provider:m.provider,efforts:new Set(),fast:false};picks.push(p);}const e=effort&&m.efforts.includes(effort)?effort:isNew||!p.efforts.size?defaultEffort(m):null,added=e&&!p.efforts.has(e)?e:null;if(e)p.efforts.add(e);if(fast&&m.fast)p.fast=true;savePicks();highlightKey=key;renderModels();return {isNew,added};}
// Recently tested configurations that are still connected, newest first.
function recentConfigs(){const seen=new Set(),out=[];for(const r of [...state.runs].filter(r=>r.model).sort((a,b)=>EvalStandings.stamp(b)-EvalStandings.stamp(a))){const m=catalogRow(r);if(!m||!m.efforts.includes(r.effort))continue;const k=JSON.stringify([pickKey(r),r.effort,r.fast===true]);if(seen.has(k))continue;seen.add(k);const p=picks.find(x=>pickKey(x)===pickKey(m));if(p&&p.efforts.has(r.effort)&&(!r.fast||p.fast))continue;out.push({m,effort:r.effort,fast:r.fast===true&&m.fast===true});if(out.length>=5)break;}return out;}
let recent=[],highlightKey=null,picking=false,noticeTimer=null,pendingRemoval=null;
function pickRow(p,i){
 const m=catalogRow(p),label=m?.label||p.model,key=pickKey(p),k=x=>esc(x+'|'+key),alts=m?alternatives(m):[];
 const source=m?(alts.length>1?`<select class="source-select" data-act="source" data-i="${i}" data-k="${k('source')}" aria-label="${esc(tr('来源')+' · '+label)}">${alts.map(a=>`<option value="${esc(pickKey(a))}"${pickKey(a)===key?' selected':''}>${esc(sourceText(a))}</option>`).join('')}</select>`:`<span>${esc(sourceText(m))}</span>`):`<span${modelsLoaded?' class="warn"':''}>${esc([p.provider,engineLabel(p.harness)].join(' · '))} · ${esc(tr(modelsLoaded?'这个来源当前不可用，不会参与评测':'正在读取…'))}</span>`;
 const options=m?`<div class="pick-options" role="group" aria-label="${esc(tr('思考强度')+' · '+label)}" data-empty="${esc(tr('至少选一个强度'))}">${m.efforts.map(e=>`<button type="button" class="toggle" data-act="effort" data-i="${i}" data-effort="${i}" data-value="${esc(e)}" data-k="${k('effort:'+e)}" aria-pressed="${p.efforts.has(e)}">${ICON.check}<span>${esc(effortLabel(m,e))}</span></button>`).join('')}${m.fast?`<span class="sep" aria-hidden="true"></span><button type="button" class="toggle fast" data-act="fast" data-i="${i}" data-fast="${i}" data-k="${k('fast')}" aria-pressed="${p.fast}" title="${esc(tr('Fast 单独计分'))}">${ICON.bolt}<span>Fast</span></button>`:''}</div>`:modelsLoaded?'':'<div class="pick-options skeleton" aria-hidden="true"><span></span><span></span><span></span></div>';
 const badge=i===0?`<span class="badge" title="${esc(tr('评测主任务用这个模型协调，作答仍按各自配置。'))}">${esc(tr('主任务'))}</span>`:'';
 return `<li class="pick${m?'':' is-unavailable'}${m&&!validEfforts(p,m).length?' needs-effort':''}" data-key="${esc(key)}"><span class="pick-mark" aria-hidden="true">${esc(monogram(label))}</span><div class="pick-body"><div class="pick-title"><strong title="${esc(label)}">${esc(label)}</strong>${badge}</div><div class="pick-source">${source}</div>${options}</div><div class="pick-actions">${i>0?`<button type="button" class="icon-button promote" data-act="primary" data-i="${i}" data-k="${k('primary')}" title="${esc(tr('设为主任务模型'))}" aria-label="${esc(tr('设为主任务模型')+' · '+label)}">${ICON.top}</button>`:''}<button type="button" class="icon-button" data-act="remove" data-i="${i}" data-remove="${i}" data-k="${k('remove')}" title="${esc(tr('移除'))}" aria-label="${esc(tr('移除')+' '+label)}">${ICON.close}</button></div></li>`;
}
function emptyState(){const none=modelsLoaded&&!state.models.length&&modelPicker()==='catalog';return `<li class="pick-empty"><span class="empty-mark">${ICON.compare}</span><strong>${esc(tr(none?'还没有可用的模型':'挑几个模型来比一比'))}</strong><p class="hint">${esc(tr(none?'暂无可用模型，请先在 Cindy 中连接模型来源。':'每个模型可以选多个思考强度，分别计分。'))}</p>${none?'':`<button type="button" class="primary small add-cta" data-add-model><span class="plus" aria-hidden="true">+</span><span>${esc(tr('添加模型'))}</span></button>`}</li>`;}
function renderModels(){
 const focused=document.activeElement?.dataset?.k,addFocused=document.activeElement?.hasAttribute?.('data-add-model');
 $('#models').innerHTML=picks.length?picks.map(pickRow).join(''):emptyState();$('#add-model').hidden=!picks.length;
 if(highlightKey){const row=[...document.querySelectorAll('#models .pick')].find(r=>r.dataset.key===highlightKey);highlightKey=null;if(row){row.classList.add('is-new');row.addEventListener('animationend',e=>{if(e.animationName==='pick-glow')row.classList.remove('is-new');});if(!picking)row.scrollIntoView?.({block:'nearest'});}}
 if(focused){const next=[...document.querySelectorAll('[data-k]')].find(x=>x.dataset.k===focused);(next||($('#models-notice-action').hidden?null:$('#models-notice-action')))?.focus();}else if(addFocused)document.querySelector('[data-add-model]:not([hidden])')?.focus();
 renderBulk();renderRecent();if($('#model-browser').open)renderBrowser();renderPermission();summary();
}
function renderBulk(){
 const rows=picks.map(catalogRow).filter(Boolean),show=rows.length>1;$('#bulk-row').hidden=!show;if(!show)return;
 const ids=[...new Set(rows.flatMap(m=>m.efforts))].sort((a,b)=>(EFFORT_ORDER.indexOf(a)+1||99)-(EFFORT_ORDER.indexOf(b)+1||99));
 const only=e=>picks.every(p=>{const m=catalogRow(p);return !m||!m.efforts.includes(e)||(p.efforts.size===1&&p.efforts.has(e));})&&rows.some(m=>m.efforts.includes(e)),all=picks.every(p=>{const m=catalogRow(p);return !m||m.efforts.every(e=>p.efforts.has(e));});
 $('#bulk-chips').innerHTML=ids.map(e=>`<button type="button" class="toggle small" data-bulk="${esc(e)}" data-k="bulk|${esc(e)}" aria-pressed="${only(e)}">${ICON.check}<span>${esc(effortLabel(rows.find(m=>m.efforts.includes(e)),e))}</span></button>`).join('')+`<button type="button" class="toggle small" data-bulk="all" data-k="bulk|all" aria-pressed="${all}">${ICON.check}<span>${esc(tr('全部'))}</span></button>`;
}
function renderRecent(){recent=modelsLoaded?recentConfigs():[];$('#recent-models').hidden=!recent.length;$('#recent-models').innerHTML=recent.length?`<span class="hint">${esc(tr('最近测过'))}</span>`+recent.map((x,i)=>`<button class="chip" type="button" data-recent="${i}"><span class="plus" aria-hidden="true">+</span>${esc(x.m.label)} · ${esc(effortLabel(x.m,x.effort))}${x.fast?' · Fast':''}</button>`).join(''):'';}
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
function commitRemoval(){const removed=pendingRemoval;pendingRemoval=null;const custom=(removed||[]).map(x=>catalogRow(x.p)).filter(m=>m?.custom&&!picks.some(p=>pickKey(p)===pickKey(m)));if(custom.length)(async()=>{for(const m of custom)await rpc('remove_custom_model',{harness:m.harness,provider:m.provider,model:m.model}).catch(()=>{});await refresh().catch(()=>{});})();}
function changeSource(i,key){
 const p=picks[i],to=state.models.find(m=>pickKey(m)===key);if(!p||!to||pickKey(p)===key)return;
 const efforts=to.efforts.filter(e=>p.efforts.has(e)),existing=picks.find(x=>x!==p&&pickKey(x)===key);
 if(existing){for(const e of efforts)existing.efforts.add(e);if(p.fast&&to.fast)existing.fast=true;picks.splice(i,1);}
 else Object.assign(p,{model:to.model,harness:to.harness,provider:to.provider,efforts:new Set(efforts.length?efforts:[defaultEffort(to)]),fast:p.fast&&to.fast===true});
 savePicks();highlightKey=key;renderModels();notify(tr('{name} 改用 {source}',{name:to.label,source:sourceText(to)}));
}
function setBulk(e){
 const missed=[];for(const p of picks){const m=catalogRow(p);if(!m)continue;if(e==='all')p.efforts=new Set(m.efforts);else if(m.efforts.includes(e))p.efforts=new Set([e]);else missed.push(m.label);}
 savePicks();renderModels();if(missed.length)notify(tr('{names} 不支持「{effort}」，保持原选择',{names:missed.join('、'),effort:effortLabel(null,e)}));
}
// Cindy's own picker answers with one route; the plugin maps it to a verified local source before listing it.
function modelPicker(){return typeof window.cindyUI?.pickModel==='function'?'page':state.canPickModel?'host':'catalog';}
async function addRoute(route){
 if(!route||typeof route!=='object')throw Error('未获取到有效模型配置');
 if(route.agentDeviceId)throw Error('评测工坊只能使用这台电脑上的模型，请选择本机来源。');
 await acceptPicked(await rpc('add_picked_model',{route}));
}
async function acceptPicked(r){
 if(!r?.model)throw Error('未获取到有效模型配置');
 if(!catalogRow(r.model)){await refresh().catch(()=>{});if(!catalogRow(r.model)&&r.model.custom)state.models=[...state.models,r.model];}
 const m=catalogRow(r.model);if(!m)throw Error('这个模型的来源暂时不能用于评测，请换一个来源。');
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
 let picked;picking=true;try{picked=await window.cindyUI.pickModel({anchor:at,allowRemote:false});if(!picked?.ok&&picked?.errorCode==='INVALID_REQUEST')picked=await window.cindyUI.pickModel({anchor:at});}finally{picking=false;}
 if(!picked?.ok){if(picked?.errorCode!=='CANCELLED')throw Error(picked?.message||'未选择模型');return;}
 await addRoute(picked.route);
}
async function onAddModel(button){
 const buttons=[...document.querySelectorAll('[data-add-model]')];for(const b of buttons)b.disabled=true;button.setAttribute('aria-busy','true');
 try{await addModel(button);}catch(e){notify(tr(e.message),{error:true});}finally{for(const b of document.querySelectorAll('[data-add-model]'))b.disabled=false;button.removeAttribute('aria-busy');summary();}
}
function openBrowser(){const d=$('#model-browser');d.hidden=false;d.open=true;renderBrowser();$('#model-search').focus();}
$('#models-section').addEventListener('click',e=>{
 const b=e.target.closest('button');if(!b||b.disabled)return;
 if(b.hasAttribute('data-add-model')){onAddModel(b);return;}
 if(b.id==='clear-models'){removePicks(picks.map((_,i)=>i));return;}
 if(b.dataset.bulk){setBulk(b.dataset.bulk);return;}
 if(b.dataset.recent){const x=recent[Number(b.dataset.recent)];if(x){const r=addPick(x.m,{effort:x.effort,fast:x.fast});notify(r.isNew?tr('已加入 {name} · {source}',{name:x.m.label,source:sourceText(x.m)}):tr('{name} 已在清单中，加上了「{effort}」',{name:x.m.label,effort:effortLabel(x.m,x.effort)}));}return;}
 if(b.dataset.add){const m=state.models.find(m=>pickKey(m)===b.dataset.add);if(m){const r=addPick(m);notify(r.isNew?tr('已加入 {name} · {source}',{name:m.label,source:sourceText(m)}):tr('{name} 已在清单中',{name:m.label}));}return;}
 const i=Number(b.dataset.i),p=picks[i];if(!p)return;
 if(b.dataset.act==='effort'){const v=b.dataset.value;p.efforts.has(v)?p.efforts.delete(v):p.efforts.add(v);b.setAttribute('aria-pressed',String(p.efforts.has(v)));b.closest('.pick')?.classList.toggle('needs-effort',!p.efforts.size);savePicks();renderBulk();renderRecent();summary();}
 else if(b.dataset.act==='fast'){p.fast=!p.fast;b.setAttribute('aria-pressed',String(p.fast));savePicks();renderRecent();summary();}
 else if(b.dataset.act==='remove')removePicks([i]);
 else if(b.dataset.act==='primary'){picks.splice(i,1);picks.unshift(p);savePicks();highlightKey=pickKey(p);renderModels();notify(tr('主任务改用 {name}',{name:catalogRow(p)?.label||p.model}));}
});
$('#models').addEventListener('change',e=>{const s=e.target.closest('select[data-act=source]');if(s)changeSource(Number(s.dataset.i),s.value);});
const BROWSER_LIMIT=60;
// Rendered only while open: the connected catalog can hold hundreds of model × source routes.
function renderBrowser(){
 const q=$('#model-search').value.trim().toLowerCase(),withHidden=$('#show-hidden').checked;
 const rows=state.models.filter(m=>(withHidden||m.visible!==false)&&(!q||[m.label,m.model,m.providerLabel,m.harness,m.group].some(x=>String(x||'').toLowerCase().includes(q))));
 const groups=new Map();for(const m of rows.slice(0,BROWSER_LIMIT)){const g=m.providerLabel+' · '+m.harness;if(!groups.has(g))groups.set(g,[]);groups.get(g).push(m);}
 $('#model-results').innerHTML=rows.length?[...groups].map(([g,ms])=>`<div class="result-group"><p class="hint">${esc(g)}</p>${ms.map(m=>{const picked=picks.some(p=>pickKey(p)===pickKey(m));return `<button class="model-option" type="button" data-add="${esc(pickKey(m))}" aria-pressed="${picked}"><b>${esc(m.label)}</b><small>${esc(m.model)}${m.fast?' · Fast':''}${picked?' · '+esc(tr('已加入')):''}</small></button>`;}).join('')}</div>`).join('')+(rows.length>BROWSER_LIMIT?`<p class="hint">${esc(tr('还有 {count} 个，输入关键词缩小范围',{count:rows.length-BROWSER_LIMIT}))}</p>`:''):`<p class="empty">${tr(state.models.length?'没有匹配的模型':'暂无可用模型，请先在 Cindy 中连接模型来源。')}</p>`;
}
function renderPermission(){
 const modes=permissionModes(),mode=chosenPermission();$('#permission-section').hidden=modes.length<2;
 for(const b of document.querySelectorAll('[data-permission]')){b.setAttribute('aria-checked',String(b.dataset.permission===mode));b.tabIndex=b.dataset.permission===mode?0:-1;}
 $('#permission-note').textContent=tr(mode==='bypassPermissions'?'主任务和 Worker 不再逐项审批，耗时通常更短；只在信任题库时使用。成绩按权限分开记录。':'主任务和 Worker 的操作由 Cindy 自动审批，遇到需要确认的操作会暂停。成绩按权限分开记录。');
}
let historyBankId=null,scoreMode='latest',historyQuestion='',historyBatch='',standingsRows=[],standingsQuestions=[],historySourceNumber=null;
try{historyBankId=localStorage.getItem('eval-history-bank');}catch{}
const scoreText=n=>Number(n).toFixed(2);
const dateText=at=>at?new Date(at).toLocaleDateString(window.evalLocale==='zh-CN'?'zh-CN':'en'):tr('时间未知');
function history(){
 const open=new Set([...document.querySelectorAll('[data-standing][open]')].map(e=>e.dataset.standing));const openQuestions=new Set([...document.querySelectorAll('[data-question-score][open]')].map(e=>e.dataset.questionScore));
 const banks=[...state.banks],knownSources=new Set(banks.flatMap(b=>(b.questions||[]).flatMap(q=>q.sourceKeys||[q.sourceKey])).filter(Boolean)),unlinked=new Map();
 for(const r of state.runs)if(r.sourceKey&&!knownSources.has(r.sourceKey)){if(!unlinked.has(r.sourceKey))unlinked.set(r.sourceKey,new Map());unlinked.get(r.sourceKey).set(EvalStandings.questionKey(r),{questionId:r.questionId,title:r.question,revision:r.revision,releaseHash:r.releaseHash,distributionHash:r.distributionHash,sourceKey:r.sourceKey});}
 for(const [source,versions]of [...unlinked].sort(([a],[b])=>a.localeCompare(b)))banks.push({id:'history-source:'+source,name:tr('未关联题库')+' '+(banks.length-state.banks.length+1),historicalOnly:true,sourceNumber:banks.length-state.banks.length+1,questions:[...versions.values()]});
 if(!banks.some(b=>b.id===historyBankId))historyBankId=bankId;
 const selectedBank=banks.find(b=>b.id===historyBankId)||banks[0];
 $('#history-filter').innerHTML=banks.map(b=>`<option value="${esc(b.id)}">${esc(b.name)}</option>`).join('');$('#history-filter').value=selectedBank?.id||'';
 historySourceNumber=selectedBank?.sourceNumber??null;
 const current=(selectedBank?.questions||[]).map(q=>({...q,questionId:q.questionId||q.key.split(':').pop().split('@')[0]}));
 const sources=new Set(current.flatMap(q=>q.sourceKeys||[q.sourceKey]).filter(Boolean));
 const runs=state.runs.filter(r=>r.sourceKey&&sources.has(r.sourceKey));
 const ids=new Set(current.map(q=>q.questionId));const versions=new Map(current.map(q=>[EvalStandings.questionKey(q),q]));
 for(const r of runs)if(ids.has(r.questionId)&&!versions.has(EvalStandings.questionKey(r)))versions.set(EvalStandings.questionKey(r),{questionId:r.questionId,title:r.question,revision:r.revision,releaseHash:r.releaseHash,distributionHash:r.distributionHash});
 $('#history-question').innerHTML=`<option value="" ${selectedBank?.historicalOnly?'disabled':''}>${tr(selectedBank?.historicalOnly?'题目与版本':'全部现行题目')}</option>`+[...versions].map(([k,q])=>`<option value="${esc(k)}">${esc(q.title)} · ${esc(q.revision)}${current.some(c=>EvalStandings.questionKey(c)===k)?'':' · '+tr('历史版本')}${q.distributionHash?' · '+esc(q.distributionHash.slice(0,6)):''}</option>`).join('');
 if(selectedBank?.historicalOnly&&!versions.has(historyQuestion))historyQuestion=versions.keys().next().value||'';
 if(!versions.has(historyQuestion))historyQuestion='';$('#history-question').value=historyQuestion;
 standingsQuestions=historyQuestion?[versions.get(historyQuestion)]:current;
 const eligible=runs.filter(r=>standingsQuestions.some(q=>EvalStandings.questionKey(q)===EvalStandings.questionKey(r)));
 const batches=new Map();for(const r of eligible){const k=r.batchId||r.runId;if(!batches.has(k))batches.set(k,[]);batches.get(k).push(r);}
 $('#history-batch').innerHTML=`<option value="">${tr('全部测试')}</option>`+[...batches].sort((a,b)=>Math.max(...b[1].map(EvalStandings.stamp))-Math.max(...a[1].map(EvalStandings.stamp))).map(([k,rs])=>`<option value="${esc(k)}">${esc(dateText(Math.max(...rs.map(EvalStandings.stamp))))} · ${rs.length} ${tr('份记录')} · ${esc(k.slice(0,8))}</option>`).join('');
 if(!batches.has(historyBatch))historyBatch='';$('#history-batch').value=historyBatch;
 const rows=historyBatch?batches.get(historyBatch):eligible;standingsRows=EvalStandings.aggregate(rows,standingsQuestions,scoreMode);
 $('#history-count').textContent=standingsRows.length||'';
 $('#standings-note').textContent=state.runs.filter(r=>r.recordError).map(r=>r.runId+': '+tr(r.recordError)).join(' ')+' '+(selectedBank?.historicalOnly?tr('题库已不在当前目录；旧成绩按原来源单独保留，请选择题目版本查看，不与新题库合并。')+' ':'')+(current.some(q=>q.cached)?tr('按最近核验的题库版本显示；开始评测时检查在线更新。')+' ':'')+(current.some(q=>q.unresolved)?tr('无法核对现行题库版本；可在高级筛选中查看已安装版本，版本之间不混算。')+' ':'')+standingsQuestions.length+' '+tr('道题')+' · '+tr(scoreMode==='latest'?'每题取最近一次有效成绩，补测自动合并。':'每题先取有效作答平均分，再合计；重复测试不增加题目权重。');
 $('#history').innerHTML=standingsRows.map((r,i)=>`<details class="standing" data-standing="${esc(r.key)}" ${open.has(r.key)?'open':''}><summary><span class="rank">${r.complete?i+1:'—'}</span><span class="standing-model"><strong>${esc(state.models.find(m=>m.model===r.model&&m.provider===r.provider&&m.harness===r.harness)?.label||r.model)} <span class="hint">${esc([r.effort,...EvalStandings.configTags(r,tr)].join(' · '))}</span></strong><small>${esc(r.harness)} · ${esc(state.models.find(m=>m.provider===r.provider)?.providerLabel||r.provider)}</small></span><span class="standing-score"><strong>${scoreText(r.total)}${r.complete?' / '+r.required:''}</strong><small>${r.complete?tr('已测齐'):tr('已得分')+' · '+tr('已测')+' '+r.answered+' / '+r.required}</small></span><span class="standing-date">${esc(dateText(r.updatedAt))}<small>${r.attempts} ${tr('份记录')}</small></span><span aria-hidden="true">⌄</span></summary><div class="standing-details"><p class="hint">${tr('Token 用量')}：${r.totalTokens==null?tr('未知'):esc(EvalStandings.formatTokens(r.totalTokens))} · ${tr('费用 USD')}：${r.costUSD==null?tr('未知'):'$'+r.costUSD.toFixed(2)} · ${tr('未知费用不记零；完整成绩与未测齐成绩分开排序。')}</p>${r.details.map(d=>`<details class="question-scores" data-question-score="${esc(r.key+EvalStandings.questionKey(d.question))}" ${openQuestions.has(r.key+EvalStandings.questionKey(d.question))?'open':''}><summary><span>${esc(d.question.title||d.question.questionId)}${d.metrics?`<small>${d.metrics.map(m=>esc(EvalStandings.formatMetric(m,tr('未过门禁')))).join(' · ')}</small>`:''}</span><span>${d.score==null?tr('待补测'):scoreText(d.score)+' / 1'}${d.recentBlocked?' · '+tr('最近一次环境受阻'):''}<small>${d.records.length} ${tr('份记录')}</small></span></summary>${d.records.length?d.records.map(x=>`<div class="attempt"><span>${esc(dateText(EvalStandings.stamp(x)))} · ${x.status==='graded'?scoreText(EvalStandings.value(x))+' / 1':esc(window.evalRunStatus(x.status))}${d.selected.includes(x)?' · '+tr('已计入'):''}${x.metrics?`<small>${x.metrics.map(m=>esc(EvalStandings.formatMetric(m,tr('未过门禁')))).join(' · ')}</small>`:''}</span><button class="quiet" data-detail="${esc(x.runId)}">${tr('详情')}</button></div>`).join(''):`<p class="hint">${tr('尚无此版本的有效成绩')}</p>`}</details>`).join('')}</div></details>`).join('')||`<p class="empty">${tr('这个题库还没有成绩。开始评测后，模型总成绩会显示在这里。')}</p>`;
 for(const b of document.querySelectorAll('[data-detail]'))b.onclick=()=>{const r=state.runs.find(x=>x.runId===b.dataset.detail);$('#detail-title').textContent=r.question+' · '+r.revision;$('#detail-note').textContent=modelTitle(r);const metricText=r.metrics?.length?` · ${tr('实测指标')}：${r.metrics.map(m=>EvalStandings.formatMetric(m,tr('未过门禁'))).join(' ; ')}`:'';$('#detail-items').textContent=`${tr('得分')}：${r.scoreExact??tr('未能评分')}${metricText} · ${tr('耗时')}：${duration(r.durationSeconds)} · Tokens：${r.totalTokens==null?tr('未知'):EvalStandings.formatTokens(r.totalTokens)} · USD：${r.costUSD==null?tr('未知'):r.costUSD} · ${tr('排队')}：${duration(r.queueSeconds)} · ${tr('评分')}：${duration(r.gradingSeconds)} · ${tr(r.reason||'')}`;$('#detail-dialog').showModal();};
 $('#export').disabled=!standingsRows.some(r=>r.attempts);
}
const settledStatus=s=>['graded','failed','cancelled','environment_invalid'].includes(s);
function questionTitle(key){const q=state.banks.flatMap(b=>b.questions||[]).find(q=>q.key===key);if(q)return q.title;const id=key?.split(':').pop()?.split('@')[0];return tr(({audio:'音频重采样',island:'灵动岛交互',recovery:'自动恢复',composer:'输入框发送','mobile-stream-order':'手机消息顺序','remote-files-bughunt':'远程文件','task-switch-cache':'消息缓存'})[id]||key?.split(':').pop()||'正在准备题目');}
function modelTitle(item){const model=state.models.find(m=>m.model===item.model&&(!item.harness||m.harness===item.harness)&&(!item.provider||m.provider===item.provider));return [model?.label||item.model,item.effort,...EvalStandings.configTags(item,tr),item.harness||model?.harness,model?.providerLabel||item.provider].filter(Boolean).join(' · ');}
function duration(s){return Number.isFinite(s)?Math.round(s)+' s':tr('未知');}
function elapsed(at){return typeof at==='number'&&at>0?duration(Math.max(0,(Date.now()-at)/1000)):tr('等待开始');}
function renderJob(){
 const j=state.job,show=!!j?.items&&(!j.id||j.id!==dismissedJobId),locked=busy||show;
 $('#cancel-preparation').hidden=!busy||show;$('#setup').hidden=locked;$('#setup').disabled=locked;$('footer').hidden=locked;$('#execution').hidden=!show;$('#tab-run').textContent=tr(show?'评测进度':'开始评测');
 if(!show)return;
 $('#download-panel').hidden=true;
 const terminal=['completed','cancelled'].includes(j.status),labels={recovering:'正在自动恢复',awaiting_confirmation:'等待主任务确认',stopping:'正在停止评测',coordinating:'主任务正在协调',permission:'等待授权',preparing:'正在准备作答目录',queued:'等待模型开始',answering:'模型正在作答',grading:'正在独立评分',reconciling:'正在核对执行状态',blocked:'评测暂停，需要处理'};
 const stage=tr(j.status==='completed'?'评测已结束':j.status==='cancelled'?'已停止评测':labels[j.phase]||'正在准备评测');
 const total=j.total??j.items.length,finished=j.finished??j.items.filter(x=>settledStatus(x.status)).length;
 $('#job-state').textContent=j.phase==='answering'?tr('评测进行中'):stage;$('#job-count').textContent=`${finished} / ${total}`;$('#job-meter').max=Math.max(1,total);$('#job-meter').value=finished;
 const banks=state.banks.filter(b=>j.items.some(i=>b.questions?.some(q=>q.key===i.question))).map(b=>b.name),configCount=new Set(j.items.map(i=>JSON.stringify([i.model,i.effort,i.harness,i.provider,i.fast===true]))).size;
 $('#job-config').textContent=([...new Set(banks)].join('、')||tr('本次评测'))+` · ${new Set(j.items.map(i=>i.question)).size} ${tr('道题')} × ${configCount} ${tr('组模型配置')}`+(j.permissionPinned&&j.permissionMode?' · '+permissionLabel(j.permissionMode):'');
 const running=j.items.filter(x=>['running','grading','awaiting_confirmation'].includes(x.status));
 const active=j.items.find(x=>x.runId&&x.runId===j.currentRunId)||j.items.find(x=>['running','grading'].includes(x.status))||j.items.find(x=>!settledStatus(x.status)&&x.status!=='blocked');
 $('#current-test').hidden=terminal||!active;$('#current-stage').textContent=stage+(running.length?' · '+tr('{count} 份同时作答',{count:running.length}):'');$('#current-question').textContent=active?questionTitle(active.question):'';$('#current-model').textContent=active?modelTitle(active):'';
 $('#current-test').hidden=terminal||!active||running.length>1;
 $('#active-tests').innerHTML=terminal||running.length<2?'':running.map(i=>`<article class="active-answer"><strong>${esc(questionTitle(i.question))}</strong><p class="hint">${esc(modelTitle(i))}</p><p class="hint">${esc(tr(i.waitReason||'模型正在执行'))} · ${esc(elapsed(i.telemetry?.startedAt))}</p></article>`).join('');
 const usage=j.coordinatorUsage,fmtTok=n=>!Number.isFinite(n)||n<0?tr('未知'):n>=1e6?(n/1e6).toFixed(2)+'M':n>=1e3?(n/1e3).toFixed(1)+'K':String(Math.round(n));$('#job-usage').textContent=(j.capacity?`${tr('并发上限')} ${j.capacity.hardLimit} · `:'')+`${tr('协调 Token')}：${fmtTok(usage?.tokens)} · ${tr('协调费用 USD')}：${usage?.costUSD==null?tr('未知'):(usage.approximate?tr('约')+' ':'')+'$'+usage.costUSD} (${tr('单列，不计入模型作答费用')})`;
 $('#job-note').textContent=tr(j.message)|| (terminal?tr('成绩已保存，可随时查看与分享。'):'');
 const statuses={graded:'已评分',failed:'未能评分',cancelled:'已停止',environment_invalid:'环境受阻',awaiting_confirmation:'等待审批',queue_paused:'队列暂停',blocked:'需要处理',running:'正在作答',queued:'等待开始',pending:'等待开始',completed:'等待评分',grading:'正在评分'};
 $('#job-items').innerHTML=j.items.map((item,i)=>{const current=!terminal&&(item===active||running.includes(item));return `<li ${current?'aria-current="step"':''}><span class="item-number">${item.status==='graded'?'✓':['failed','cancelled'].includes(item.status)?'—':i+1}</span><div><strong>${esc(questionTitle(item.question))}</strong><p class="hint">${esc(modelTitle(item))}</p>${item.error?`<p class="hint">${esc(tr(item.error))}</p>`:''}${item.qualityReviewError?`<p class="hint">${esc(tr(item.qualityReviewError))}</p>`:''}${!settledStatus(item.status)&&item.waitReason?`<p class="hint">${esc(tr(item.waitReason))} · ${esc(elapsed(item.telemetry?.startedAt))}</p>`:''}</div><span class="item-status">${esc(tr(current&&j.phase==='grading'?'正在评分':statuses[item.status]||'等待开始'))}</span></li>`;}).join('');
 $('#allow-write').hidden=j.status!=='running'||j.phase!=='permission';$('#allow-write').textContent=tr(!j.coordinatorTaskId?'允许修改并继续':j.permissionMode==='bypassPermissions'?'开启完全权限并继续':'启用 Auto 并继续');
 $('#job').hidden=!(['running','needs_attention'].includes(j.status)&&j.phase==='blocked');$('#cancel').hidden=terminal;$('#cancel').disabled=j.status==='stopping';$('#view-results').hidden=finished===0;$('#new-run').hidden=!terminal;
}

async function refresh(){if(refreshing)return;refreshing=true;try{const s=await rpc('status');state={...state,...s};state.banks=(s.banks||[{id:'default',questions:s.bank?.questions||[]}]).map(b=>b.id==='default'?{...b,get name(){return tr('Cindy 实战题库');}}:b.id.startsWith('official:')?{...b,label:b.name,get name(){return tr(this.label);}}:b.id==='custom'&&b.error?{...b,get name(){return tr('私人题库');}}:b);if(!bank())bankId=state.banks[0]?.id||'default';renderBankSelector();$('#bank-description').textContent=bank()?.error?tr(bank().error):`${bank()?.questions.length||0} ${tr('道题')} · ${tr(bank()?.description||'自主查错，独立验收')}`;
 // New runs can change the recently tested shortcuts, so their count joins the catalog stamp.
 modelsLoaded=!state.modelError;const stamp=JSON.stringify([state.models,modelsLoaded,modelPicker(),state.permissionModes,state.runs?.length||0]);if(stamp!==modelStamp){modelStamp=stamp;renderModels();}summary();history();renderJob();$('#model-note').textContent=tr(state.modelError||'模型来自 Cindy 已连接的来源，读取不产生模型费用。');
 $('#setup-state').textContent=tr(s.automaticRoot?'资料保存在插件默认位置，无需选择目录。':'正在使用你选择的保存位置。');if(!$('#bank-url').value)$('#bank-url').value=s.indexUrl||'';
 const selectedCheckId=$('#check-id').value;$('#check-id').innerHTML=state.drafts.map(d=>`<option value="${esc(d.checkId)}" ${d.passed?'':'disabled'}>${esc(d.id)} · ${esc(d.revision)} ${d.passed?'✓':tr('校准未通过')}</option>`).join('');$('#freeze-section').hidden=!state.drafts.length;$('#freeze').disabled=!state.drafts.some(d=>d.passed);const passed=state.drafts.find(d=>d.passed&&d.checkId===selectedCheckId)||state.drafts.find(d=>d.passed);$('#check-id').value=passed?.checkId||'';
 $('#sync-state').textContent=tr('进度自动更新');
 $('#resume-author').hidden=!state.author?.canResume;
 $('#retry-calibration').hidden=!state.author?.canRetry;$('#end-author').hidden=!state.author?.canEnd;
 if(state.author?.error)message(tr('出题未完成，请查看出题任务并检查草稿；已有成绩保留。')+' '+tr(state.author.error));
 }finally{refreshing=false;}}
function renderBankSelector(){$('#bank').innerHTML=state.banks.map(b=>`<option value="${esc(b.id)}">${esc(b.name)}</option>`).join('')+`<option value="create">＋ ${tr('创建自己的题库')}</option>`;$('#bank').value=bankId;}
function bind(selector,fn){$(selector).onclick=async()=>{const b=$(selector);b.disabled=true;try{await fn();}catch(e){message(e.message);const dialog=b.closest('dialog');if(dialog)dialog.querySelector('[role=status]')?.replaceChildren(document.createTextNode(tr(e.message)));}finally{b.disabled=false;summary();if(selector==='#export')b.disabled=!standingsRows.some(r=>r.attempts);}};}
function tab(id){for(const b of document.querySelectorAll('[role=tab]')){const yes=b.id===id;b.setAttribute('aria-selected',yes);b.tabIndex=yes?0:-1;$('#'+b.getAttribute('aria-controls')).hidden=!yes;}}
for(const b of document.querySelectorAll('[role=tab]')){b.onclick=()=>tab(b.id);b.onkeydown=e=>{if(['ArrowLeft','ArrowRight','Home','End'].includes(e.key)){e.preventDefault();const other=$('#'+(b.id==='tab-run'?'tab-history':'tab-run'));tab(other.id);other.focus();}};}tab('tab-run');
for(const b of document.querySelectorAll('[data-close]'))b.onclick=()=>b.closest('dialog').close();
$('#bank').onchange=()=>{if($('#bank').value==='create'){$('#bank').value=bankId;$('#author-dialog').showModal();return;}bankId=$('#bank').value;refresh().catch(e=>message(e.message));summary();};
$('#model-browser').ontoggle=()=>{if($('#model-browser').open)renderBrowser();};
$('#model-search').oninput=renderBrowser;$('#show-hidden').onchange=renderBrowser;
for(const b of document.querySelectorAll('[data-permission]')){b.onclick=()=>{permissionChoice=b.dataset.permission;try{localStorage.setItem(PERMISSION_KEY,permissionChoice);}catch{}renderPermission();summary();};b.onkeydown=e=>{if(['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)){e.preventDefault();const next=[...document.querySelectorAll('[data-permission]')].find(x=>x!==b);next.click();next.focus();}};}
$('#view-bank').onclick=()=>{$('#bank-title').textContent=bank()?.name||'';$('#bank-modal-note').textContent=tr(bank()?.note||'每题 1 分，按考核点完成度计分。');$('#bank-questions').innerHTML=(bank()?.questions||[]).map(q=>`<div class="question-item">${esc(q.title)} <span class="hint">${esc(q.revision)}</span></div>`).join('');$('#bank-dialog').showModal();};$('#confirm-bank').onclick=()=>$('#bank-dialog').close();$('#history-filter').onchange=()=>{historyBankId=$('#history-filter').value;historyQuestion='';historyBatch='';try{localStorage.setItem('eval-history-bank',historyBankId);}catch{}history();};
$('#history-question').onchange=()=>{historyQuestion=$('#history-question').value;historyBatch='';history();};$('#history-batch').onchange=()=>{historyBatch=$('#history-batch').value;history();};
for(const b of document.querySelectorAll('[data-score-mode]'))b.onclick=()=>{scoreMode=b.dataset.scoreMode;for(const x of document.querySelectorAll('[data-score-mode]'))x.setAttribute('aria-pressed',String(x===b));history();};
$('#view-results').onclick=()=>tab('tab-history');
$('#new-run').onclick=()=>{dismissedJobId=state.job?.id;renderJob();summary();$('#bank').focus();};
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
bind('#start',async()=>{busy=true;prepCancelled=false;state.job=null;dismissedJobId=null;renderJob();message('正在检查题库与模型配置…');summary();try{const questions=(bank()?.questions||[]).map(q=>q.key),configurations=configs();const preview=await rpc('preview_download',{questions});if(prepCancelled){message('已停止准备。');return;}if(preview?.needsDownload){const ok=await confirmDownload(preview);if(!ok||prepCancelled){message(prepCancelled?'已停止准备。':'下载已取消');return;}}const r=await rpc('start',{questions,configurations,...(permissionModes().length>1?{permissionMode:chosenPermission()}:{}),concurrency:$('#concurrency').value===''?null:Number($('#concurrency').value),...(preview?.indexId?{expectedIndexId:preview.indexId}:{}),...(preview?.indexIds?{expectedIndexIds:preview.indexIds}:{}),downloadConfirmed:Boolean(preview?.needsDownload)});state.job=r;renderJob();message(r.items?'':r.message||'评测批次已创建，正在准备任务。');$('#execution').scrollIntoView({block:'nearest'});await refresh();}finally{busy=false;renderJob();}});
bind('#allow-write',async()=>{state.job=await rpc('allow_write');renderJob();await refresh();});
bind('#job',async()=>{state.job=await rpc('resume_coordination');renderJob();await refresh();});
bind('#cancel-preparation',async()=>{prepCancelled=true;const d=$('#download-confirm-dialog');if(d?.open)d.close();state.job=await rpc('cancel');renderJob();message('已收到停止请求。');});
bind('#cancel',async()=>{state.job=await rpc('cancel');renderJob();await refresh();});
bind('#resume-author',async()=>{await rpc('author');await refresh();});
bind('#retry-calibration',async()=>{const a=state.author;await rpc('retry_calibration',{id:a.id,revision:a.revision,checkId:a.checkId});await refresh();});
let endingAuthor;
bind('#end-author',async()=>{endingAuthor={id:state.author.id,revision:state.author.revision};$('#end-author-dialog').showModal();});
bind('#confirm-end-author',async()=>{await rpc('end_author',endingAuthor);$('#end-author-dialog').close();await refresh();});
bind('#create-bank',async()=>{if(!$('#bank-name').value.trim()||!$('#source').value.trim())throw Error('请填写名称与选定的任务记录');await rpc('author',{name:$('#bank-name').value.trim(),records:[{sessionId:'user-selected-excerpts',text:'题库名称：'+$('#bank-name').value+'\n'+$('#source').value}]});$('#author-dialog').close();message('正在整理题目，完成后会出现在待加入列表。');});
bind('#freeze',async()=>{const r=await rpc('freeze',{checkId:$('#check-id').value});bankId=r.key;await refresh();message('新版本已加入本地题库。');});
bind('#export',async()=>{const runIds=[...new Set(standingsRows.flatMap(r=>r.details.flatMap(d=>d.records.map(x=>x.runId))))];const r=await rpc('export',{runIds,standings:{title:state.banks.find(b=>b.id===historyBankId)?.name||(historySourceNumber?tr('未关联题库')+' '+historySourceNumber:tr('模型成绩')),mode:scoreMode,questions:standingsQuestions}});message(r.saved?'网页已导出。':'已取消另存，报告仍保留在本地作品库。');});
bind('#pick-root',async()=>{await rpc('setup_root');await refresh();});bind('#pick-bank',async()=>{await rpc('setup_bank');await refresh();});bind('#import',async()=>{await rpc('setup_bank');await refresh();message('题库已载入。');});
let onlineQuestionsMeta=[],onlinePinned=false;
bind('#online-check',async()=>{const url=$('#bank-url').value.trim(),r=await rpc('online_inspect',{url});await rpc('save_source',{url});onlineIndex=r.indexId;onlinePinned=!!r.pinned;onlineQuestionsMeta=r.questions||[];$('#online-questions').innerHTML=onlineQuestionsMeta.map(q=>`<label class="question-item"><input name="online-question" type="checkbox" value="${esc(q.key)}"> ${esc(q.title)} · ${formatBytes(q.bytes)}${q.expandedBytes?' / '+tr('展开约')+' '+formatBytes(q.expandedBytes):''}</label>`).join('');message(r.pinned?'题库索引已通过内置 SHA-256 校验。':tr('自定义发布源未内置钉死，请核对索引 SHA-256：{sha}',{sha:r.indexId||''}));});
bind('#online-download',async()=>{const qs=[...document.querySelectorAll('[name=online-question]:checked')].map(e=>e.value);if(!onlineIndex||!qs.length)throw Error('请先检查题库并选择题目');const selected=onlineQuestionsMeta.filter(q=>qs.includes(q.key));const ok=await confirmDownload({indexId:onlineIndex,pinned:onlinePinned,items:selected.length?selected:qs.map(k=>({key:k,bytes:0,expandedBytes:0})),totalDownloadBytes:selected.reduce((n,x)=>n+(x.bytes||0),0),totalExpandedBytes:selected.reduce((n,x)=>n+(x.expandedBytes||0),0)});if(!ok){message('下载已取消');return;}for(const question of qs)await rpc('online_install',{indexId:onlineIndex,question});await refresh();message('题库已下载并校验，可离线运行。');});
async function syncProgress(){if(document.hidden)return;try{await refresh();}catch(e){$('#sync-state').textContent=tr('连接暂时中断，正在自动重连；已有进度保留。');if(!state.job)message(e.message);}}
syncProgress();setInterval(syncProgress,5000);document.addEventListener('visibilitychange',()=>{if(!document.hidden)syncProgress();});window.addEventListener('online',syncProgress);window.addEventListener('focus',syncProgress);
window.evalLocaleReady.then(()=>{renderBankSelector();renderModels();summary();history();renderJob();syncProgress();});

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
