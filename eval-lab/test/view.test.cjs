const {test}=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),fs=require('node:fs/promises'),path=require('node:path');
const defaultFirstQuestionTitle=require('../bank/catalog.json')[0].title;
const ROOT=path.resolve(__dirname,'..'),runtime=process.env.EVAL_BROWSER_RUNTIME;
if(!runtime)throw Error('Set EVAL_BROWSER_RUNTIME');
const {chromium}=require(path.join(runtime,'node_modules/playwright-core'));
test('real view: banks, model matrix, author calibration, history export, mobile themes',async()=>{
 const assets=new Map(await Promise.all([
  ['/','main-view.html','text/html'],
  ['/view.css','view.css','text/css'],
  ['/i18n.js','i18n.js','text/javascript'],
  ['/standings.js','standings.js','text/javascript'],
  ['/charts.js','charts.js','text/javascript'],
  ['/brand-art.js','brand-art.js','text/javascript'],
  ['/share-card.js','share-card.js','text/javascript'],
  ['/view.js','view.js','text/javascript'],
 ].map(async([url,file,type])=>[url,{type,body:await fs.readFile(path.join(ROOT,file))}])));
 const server=http.createServer((req,res)=>{
  const asset=req.method==='GET'?assets.get(req.url):null;
  if(!asset){res.writeHead(404);res.end();return;}
  res.writeHead(200,{'Content-Type':asset.type});res.end(asset.body);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port;
 const browser=await chromium.launch({executablePath:path.join(runtime,'chromium_headless_shell-1228/chrome-headless-shell-mac-arm64/chrome-headless-shell'),headless:true});
 try{
 assert.equal((await fetch(origin+'/README.md')).status,404);
 assert.equal((await fetch(origin+'/',{method:'POST'})).status,404);
 for(const picker of ['page','host']){
  const emptyPage=await browser.newPage();
  await emptyPage.addInitScript({path:path.join(ROOT,'dev/preview-fixture.js')});
  await emptyPage.goto(origin);
  await emptyPage.waitForFunction(()=>modelsLoaded&&!refreshing);
  await emptyPage.evaluate(async()=>{__previewState.models=[];await refresh();});
  const add=emptyPage.locator('[data-add-model]:visible');
  assert.equal(await add.count(),0,'empty catalog without a picker');
  await emptyPage.evaluate(async picker=>{
   const model={model:'first-acp',label:'First ACP',harness:'acp',provider:'acp-plugin:fixture',efforts:['high'],defaultEffort:'high',custom:true};
   const route={agentKind:model.harness,providerId:model.provider,model:model.model,effort:'high'};
   window.__cancelPick=true;
   const post=channel.postMessage.bind(channel);
   channel.postMessage=message=>{
    if(message.action!=='add_picked_model')return post(message);
    const valid=picker==='host'?message.args.route===undefined:message.args.route?.model===model.model;
    const result=window.__cancelPick?{cancelled:true}:{model,effort:'high',fast:false};
    if(valid&&!result.cancelled)__previewState.models=[model];
    channel.onmessage({data:{type:'response',id:message.id,ok:valid,result,message:'Unexpected picker route'}});
   };
   if(picker==='page')window.cindyUI={pickModel:async()=>window.__cancelPick?{ok:false,errorCode:'CANCELLED'}:{ok:true,route}};
   else __previewState.canPickModel=true;
   await refresh();
  },picker);
  assert.equal(await add.count(),1,picker+' picker with no catalog entries');
  await add.click();
  await emptyPage.waitForFunction(()=>!document.querySelector('[data-add-model][aria-busy=true]'));
  assert.equal(await emptyPage.locator('.pick').count(),0,picker+' cancellation');
  assert.equal(await add.count(),1);
  await emptyPage.evaluate(()=>{window.__cancelPick=false;});
  await add.click();
  await emptyPage.locator('.pick').getByText('First ACP',{exact:true}).waitFor();
  await emptyPage.close();
 }
 const page=await browser.newPage({viewport:{width:1100,height:980}}),errors=[];page.on('pageerror',e=>errors.push(e.message));await page.addInitScript({path:path.join(ROOT,'dev/preview-fixture.js')});await page.goto(origin);await page.waitForFunction(()=>modelsLoaded);assert.equal(await page.locator('#start').isDisabled(),true);assert.equal(await page.locator('#pick-root').isVisible(),false);
 assert.equal(await page.locator('#bank option').count(),2);assert.equal(await page.locator('#bank option:checked').textContent(),'Cindy 实战题库');assert.match(await page.locator('#bank-description').textContent(),/10 道题 · 跨平台/);
 await page.waitForFunction(()=>!refreshing);await page.evaluate(async()=>{__previewState.author={status:'failed',error:'invalid draft'};await refresh();});assert.match(await page.locator('#status').textContent(),/出题未完成.*invalid draft/);await page.evaluate(()=>{__previewState.author=null;});
 await page.evaluate(()=>{state.job={status:'running',phase:'permission',finished:0,total:7,message:'需要授权',items:[{question:'audio@v2',model:'Luna',effort:'high',status:'pending'}]};renderJob();});
 assert.match(await page.locator('#job-state').textContent(),/等待授权/);assert.equal(await page.locator('#allow-write').isVisible(),true);
 for(const cost of [null,0,1.25]){
  await page.evaluate(cost=>{window.__zhTranslate??=window.evalTranslate;window.evalTranslate=(t,p)=>translate('en',t,p);state.job.capacity={hardLimit:4};state.job.coordinatorUsage={costUSD:cost,approximate:cost!==0};renderJob();},cost);
  const usage=await page.locator('#job-usage').textContent();assert.match(usage,/Concurrency limit 4.*Coordinator cost USD/);assert.doesNotMatch(usage,/[\u3400-\u9fff]/);
  assert.match(usage,cost===null?/Unknown/:cost===0?/\$0/:/Approx\. \$1\.25/);
 }
 await page.evaluate(()=>{window.evalTranslate=window.__zhTranslate;renderJob();});
 await page.evaluate(()=>{state.job.phase='grading';renderJob();});assert.match(await page.locator('#job-state').textContent(),/独立评分/);assert.equal(await page.locator('#allow-write').isVisible(),false);
 for(const phase of ['recovering','preparing','coordinating','answering','queued','grading','reconciling','permission','awaiting_confirmation']){await page.evaluate(phase=>{state.job.status='running';state.job.phase=phase;renderJob();},phase);assert.equal(await page.locator('#job').isVisible(),false,phase);}
 await page.evaluate(()=>{state.job.phase='blocked';renderJob();});assert.equal(await page.locator('#job').isVisible(),true);assert.equal(await page.locator('#job').textContent(),'恢复评测');
 for(const status of ['stopping','completed','cancelled']){await page.evaluate(status=>{state.job.status=status;renderJob();},status);assert.equal(await page.locator('#job').isVisible(),false,status);}
 await page.evaluate(()=>{state.job=null;renderJob();});
 // Only chosen configurations are listed; the empty state offers one clear way to add a model.
 assert.equal(await page.locator('.pick').count(),0);assert.equal(await page.locator('.pick-empty').isVisible(),true);assert.equal(await page.locator('#add-model').isVisible(),false);assert.equal(await page.locator('#model-browser').isVisible(),false);assert.equal(await page.locator('#permission-section').isVisible(),false);
 // Without Cindy's picker the connected catalog opens inline as the fallback.
 await page.locator('[data-add-model]:visible').first().click();assert.equal(await page.locator('#model-browser').evaluate(d=>!d.hidden&&d.open),true);assert.equal(await page.locator('[data-add]').count(),4);
 await page.locator('#show-hidden').check();assert.equal(await page.locator('[data-add]').count(),5);await page.locator('#model-search').fill('astra');assert.equal(await page.locator('[data-add]').count(),1);await page.locator('#model-search').fill('');
 for(let i=0;i<5;i++)await page.locator('[data-add]').nth(i).click();assert.equal(await page.locator('.pick').count(),5);assert.match(await page.locator('#summary').textContent(),/50 次/);assert.match(await page.locator('#models-meta').textContent(),/5 个模型/);
 assert.equal(await page.locator('#add-model').isVisible(),true);assert.equal(await page.locator('.pick').first().locator('.badge').textContent(),'主任务');assert.equal(await page.locator('.badge').count(),1);
 // Standard efforts stay localized even when host effortNames carry English labels (e.g. xhigh: "Extra High").
 assert.equal(await page.locator('.pick:first-child [data-act=effort][data-value=xhigh]').textContent(),'超高');
 // Coordinator badge must stay legible even when Cindy injects a dark/light solid --accent-soft equal to --text-primary.
 for(const vars of [':root{--panel-bg:#f8f8f6;--surface-elevated:#fff;--surface-chip:#e9e9e6;--text-primary:#262626;--accent-soft:#262626}',':root{--panel-bg:#1f1f1e;--surface-elevated:#2c2c2a;--surface-chip:#383836;--text-primary:#ffffff;--accent-soft:#ffffff}']){
  const tag=await page.addStyleTag({content:vars});
  const style=await page.locator('.pick').first().locator('.badge').evaluate(el=>({bg:getComputedStyle(el).backgroundColor,fg:getComputedStyle(el).color}));
  assert.notEqual(style.bg,style.fg,'badge contrast with host --accent-soft');
  await tag.evaluate(e=>e.remove());
 }
 assert.equal(await page.locator('#bank').evaluate(el=>getComputedStyle(el).appearance),'none');
 // Selected strength reads as selected: pressed and unpressed toggles must not look alike.
 const looks=await page.evaluate(()=>[...document.querySelectorAll('.pick:first-child [data-act=effort]')].map(b=>[b.getAttribute('aria-pressed'),getComputedStyle(b).backgroundColor]));assert.ok(looks.some(x=>x[0]==='true')&&looks.some(x=>x[0]==='false'));assert.notEqual(looks.find(x=>x[0]==='true')[1],looks.find(x=>x[0]==='false')[1]);
 assert.equal(await page.locator('[data-fast]').count(),1);await page.locator('[data-fast]').click();assert.equal(await page.locator('[data-fast]').getAttribute('aria-pressed'),'true');
 await page.reload();await page.waitForFunction(()=>modelsLoaded);assert.equal(await page.locator('.pick').count(),5);assert.equal(await page.locator('[data-fast]').getAttribute('aria-pressed'),'true');assert.equal(await page.locator('#model-browser').isVisible(),false);
 assert.equal(await page.locator('#bulk-row').isVisible(),true);await page.locator('[data-bulk="all"]').click();assert.match(await page.locator('#summary').textContent(),/180 次/);assert.equal(await page.locator('[data-bulk="all"]').getAttribute('aria-pressed'),'true');
 await page.locator('[data-bulk="high"]').click();assert.match(await page.locator('#models-notice-text').textContent(),/MiMo/);
 // Clearing and removing are undoable from the inline notice.
 await page.locator('#clear-models').click();assert.equal(await page.locator('.pick').count(),0);assert.match(await page.locator('#models-notice-text').textContent(),/已清空 5 个模型/);await page.locator('#models-notice-action').click();assert.equal(await page.locator('.pick').count(),5);assert.match(await page.locator('#models-notice-text').textContent(),/已恢复/);
 await page.locator('[data-remove="1"]').click();assert.equal(await page.locator('.pick').count(),4);assert.match(await page.locator('#models-notice-text').textContent(),/已移除 GPT-6 Astra/);await page.locator('#models-notice-action').click();assert.equal(await page.locator('.pick').count(),5);assert.match(await page.locator('.pick').nth(1).textContent(),/GPT-6 Astra/);
 await page.locator('#clear-models').click();assert.equal(await page.locator('.pick').count(),0);assert.equal(await page.locator('#start').isDisabled(),true);
 // Cindy's own picker: the chosen route maps back to the connected catalog with its effort.
 await page.evaluate(()=>{window.cindyUI={pickModel:async()=>({ok:true,route:{agentKind:'codex',providerId:'example-openai',model:'gpt-6-astra',effort:'xhigh',fastMode:true}})};});await page.locator('[data-add-model]:visible').first().click();await page.waitForFunction(()=>document.querySelectorAll('.pick').length===1);
 assert.equal(await page.locator('[data-effort="0"][data-value="xhigh"]').getAttribute('aria-pressed'),'true');assert.equal(await page.locator('[data-fast="0"]').getAttribute('aria-pressed'),'true');assert.match(await page.locator('#models-notice-text').textContent(),/已加入 GPT-6 Astra/);
 // Smart routes (several sources behind one entry) are accepted and pinned to the source they resolved to.
 await page.evaluate(()=>{window.cindyUI={pickModel:async()=>({ok:true,route:{agentKind:'codex',providerId:'example-team',model:'gpt-6-luna',effort:'high',modelGroup:'route:gpt-6-luna'}})};});await page.locator('#add-model').click();await page.waitForFunction(()=>document.querySelectorAll('.pick').length===2);
 assert.match(await page.locator('#models-notice-text').textContent(),/已加入 GPT-6 Luna · 示例团队账号/);assert.equal(await page.locator('[data-effort="1"][data-value="high"]').getAttribute('aria-pressed'),'true');
 // Shared and remote routes are accepted when the host supports remoteRoutes, with allowRemote:true passed to the picker.
 await page.evaluate(()=>{window.__lastPickOpts=null;window.cindyUI={pickModel:async o=>{window.__lastPickOpts=o;return {ok:true,route:{agentKind:'cc',providerId:'anthropic',model:'claude-opus-5-5',effort:'high',agentDeviceId:'share:alice',modelGroup:'merged:anthropic'}};}};});await page.locator('#add-model').click();await page.waitForFunction(()=>document.querySelectorAll('.pick').length===3);
 assert.equal(await page.evaluate(()=>window.__lastPickOpts.allowRemote),true);assert.match(await page.locator('#models-notice-text').textContent(),/已加入 claude-opus-5-5 · 共享/);assert.match(await page.locator('.pick').nth(2).textContent(),/共享 · Anthropic · 示例分享 · Claude Code/);
 // Remote plugin engine (acp) displays its real model name, harness name (without raw internal prefix), and full effort chips.
 await page.evaluate(()=>{window.cindyUI={pickModel:async()=>({ok:true,route:{agentKind:'acp',providerId:'acp-plugin:_root__cindy-antigravity-acp:agy',model:'gemini-4-neon',effort:'',fastMode:false,agentDeviceId:'mac-mini'}})};});await page.locator('#add-model').click();await page.waitForFunction(()=>document.querySelectorAll('.pick').length===4);
 assert.match(await page.locator('.pick').nth(3).textContent(),/Gemini 4 Neon/);
 assert.match(await page.locator('.pick').nth(3).textContent(),/Mac mini · Antigravity/);
 assert.doesNotMatch(await page.locator('.pick').nth(3).textContent(),/_root__|插件引擎/);
 assert.deepEqual(await page.locator('.pick').nth(3).locator('[data-act=effort]').allTextContents(),['低','中','高','超高']);
 await page.locator('[data-remove="3"]').click();assert.equal(await page.locator('.pick').count(),3);
 // On older hosts without remoteRoutes, remote routes are refused inline with allowRemote:false.
 await page.evaluate(async()=>{__previewState.canUseRemoteRoutes=false;await refresh();window.__lastPickOpts=null;window.cindyUI={pickModel:async o=>{window.__lastPickOpts=o;return {ok:true,route:{agentKind:'pi',providerId:'example-xai',model:'grok-4.7',effort:'high',agentDeviceId:'other-mac'}};}};});await page.locator('#add-model').click();await page.waitForFunction(()=>document.querySelector('#models-notice-text').textContent.includes('不支持共享或远程'));assert.equal(await page.evaluate(()=>window.__lastPickOpts.allowRemote),false);assert.equal(await page.locator('#models-notice').evaluate(n=>n.classList.contains('is-error')),true);assert.equal(await page.locator('.pick').count(),3);
 await page.evaluate(async()=>{__previewState.canUseRemoteRoutes=true;await refresh();});
 // Remove the shared pick before testing local source switching below.
 await page.locator('[data-remove="2"]').click();assert.equal(await page.locator('.pick').count(),2);
 // The same model from another connected source is one select away, and any pick can become the coordinator.
 await page.locator('.pick').nth(1).locator('select[data-act=source]').selectOption({label:'示例 OpenAI 账号 · Codex'});assert.match(await page.locator('#models-notice-text').textContent(),/GPT-6 Luna 改用 示例 OpenAI 账号/);assert.equal(await page.locator('[data-effort="1"][data-value="high"]').getAttribute('aria-pressed'),'true');
 await page.locator('.pick').nth(1).locator('[data-act=primary]').click();assert.match(await page.locator('.pick').first().textContent(),/GPT-6 Luna.*主任务/);assert.match(await page.locator('#models-notice-text').textContent(),/主任务改用 GPT-6 Luna/);
 await page.evaluate(()=>{delete window.cindyUI;});await page.locator('#clear-models').click();assert.equal(await page.locator('.pick').count(),0);
 // Permission choice appears only when Cindy can pin team Workers; it is sent with the batch.
 await page.evaluate(async()=>{__previewState.permissionModes=['auto','bypassPermissions'];await refresh();});assert.equal(await page.locator('#permission-section').isVisible(),true);await page.locator('[data-permission="bypassPermissions"]').click();assert.match(await page.locator('#summary').textContent(),/完全权限/);
 await page.locator('[data-add-model]:visible').first().click();await page.locator('[data-add]').first().click();await page.locator('[data-effort="0"][data-value="high"]').click();await page.locator('#model-browser summary').click();
 // Per-question selection dialog and one-click missing-only toggle work cleanly.
 await page.locator('#view-bank').click();await page.locator('#bank-dialog').waitFor({state:'visible'});
 assert.equal(await page.locator('#bank-questions [data-q-pick]').count(),10);
 await page.locator('#bank-questions [data-q-pick]').nth(0).uncheck();
 assert.match(await page.locator('#bank-pick-count').textContent(),/已选 9 \/ 10 道题/);
 await page.locator('#confirm-bank').click();
 assert.match(await page.locator('#bank-description').textContent(),/已选 9 \/ 10 道题/);
 assert.match(await page.locator('#summary').textContent(),/18 次/);
 await page.locator('#view-bank').click();await page.locator('#bank-pick-all').click();await page.locator('#confirm-bank').click();
 assert.match(await page.locator('#bank-description').textContent(),/10 道题 · 跨平台/);
 await page.screenshot({path:path.join(ROOT,'../eval-lab-verification/picker-desktop.png'),fullPage:true}).catch(async()=>{await fs.mkdir(path.join(ROOT,'../eval-lab-verification'),{recursive:true});await page.screenshot({path:path.join(ROOT,'../eval-lab-verification/picker-desktop.png'),fullPage:true});});
 await page.evaluate(()=>window.__startError='题库暂时无法获取：HTTP 404');await page.locator('#start').click();await page.waitForFunction(()=>document.querySelector('#status').textContent.includes('HTTP 404'));assert.equal(await page.locator('#start').isDisabled(),false);assert.ok(await page.locator('#status').isVisible());await page.evaluate(()=>{delete window.__startError;window.__holdStart=true;});await page.locator('#start').click();
 assert.equal(await page.locator('#cancel-preparation').isVisible(),true);assert.equal(await page.locator('#cancel-preparation').isEnabled(),true);assert.equal(await page.locator('#setup').isVisible(),false);
 await page.locator('#cancel-preparation').click();await page.waitForFunction(()=>state.job?.status==='cancelled');await page.evaluate(()=>{delete window.__holdStart;window.__releaseStart();});await page.waitForFunction(()=>!busy&&!refreshing);assert.equal(await page.locator('#new-run').isVisible(),true);await page.locator('#new-run').click();assert.equal(await page.locator('#setup').isVisible(),true);
 await page.locator('#start').click();await page.waitForFunction(()=>document.querySelector('#job-state').textContent.includes('评测进行中'));const start=await page.evaluate(()=>__previewCalls.find(x=>x.action==='start'));assert.equal(start.args.questions.length,10);assert.deepEqual(start.args.configurations.map(x=>x.effort),['medium','high']);assert.equal(start.args.permissionMode,'bypassPermissions');assert.equal(start.args.configurations[0].provider,'example-openai');
 assert.equal(await page.locator('#setup').isVisible(),false);assert.equal(await page.locator('#bank').isDisabled(),true);assert.equal(await page.locator('#advanced').isVisible(),false);assert.equal(await page.locator('#job').isVisible(),false);assert.equal(await page.getByRole('button',{name:'刷新进度',exact:true}).count(),0);assert.equal(await page.locator('#current-question').textContent(),defaultFirstQuestionTitle);assert.match(await page.locator('#current-model').textContent(),/GPT-6 Luna/);
 assert.match(await page.locator('#job-config').textContent(),/^Cindy 实战题库 · 10 道题 × 2 组模型配置/);
 // Coordinator status bar shows hidden background state, toggles visibility inline, opens fallback inspector when canOpenTask=false (never showing Idle/Done while workers run), and jumps directly to the task when canOpenTask=true.
 assert.equal(await page.locator('#coordinator-bar').isVisible(),true);
 assert.equal(await page.locator('#coordinator-visibility').textContent(),'后台隐藏');
 assert.equal(await page.locator('#toggle-coordinator-hidden').isVisible(),true);
 assert.equal(await page.locator('#toggle-coordinator-hidden').textContent(),'显示到侧栏');
 await page.evaluate(()=>{state.job.coordinator.leadWorking=false;__previewState.job=structuredClone(state.job);renderJob();});
 await page.locator('#inspect-coordinator').click();
 await page.locator('#coordinator-dialog').waitFor({state:'visible'});
 await page.waitForFunction(()=>document.querySelector('#coordinator-dialog-body').textContent.includes('已按并发上限派发'));
 assert.match(await page.locator('#coordinator-dialog-badges').textContent(),/等待作答/);
 assert.doesNotMatch(await page.locator('#coordinator-dialog-badges').textContent(),/空闲/);
 await page.locator('#coordinator-toggle-hidden').click();
 await page.waitForFunction(()=>document.querySelector('#coordinator-visibility').textContent==='侧栏可见');
 await page.locator('#coordinator-dialog [data-close]').click();
 await page.locator('#toggle-coordinator-hidden').click();
 await page.waitForFunction(()=>document.querySelector('#coordinator-visibility').textContent==='后台隐藏');
 // When Host supports cindy.tasks.open (canOpenTask=true), clicking #inspect-coordinator jumps straight to the task without opening a modal.
 await page.evaluate(async()=>{__previewState.canOpenTask=true;await refresh();});
 assert.match(await page.locator('#inspect-coordinator').textContent(),/打开主控任务/);
 await page.locator('#inspect-coordinator').click();
 await page.waitForFunction(()=>__previewCalls.some(x=>x.action==='coordinator_open'));
 assert.equal(await page.locator('#coordinator-dialog').evaluate(d=>d.open),false);
 await page.evaluate(async()=>{__previewState.canOpenTask=false;await refresh();});
 // Live scoreboard updates mid-run as items finish grading (while keeping items[0] running for concurrency check below).
 await page.evaluate(()=>{state.job.items[2].status='graded';state.job.items[2].scoreExact='19/20';state.job.items[2].score=0.95;state.job.items[2].durationSeconds=42;state.job.items[2].metrics=[{id:'speedup',label:'吞吐加速比',value:3.9,baseline:1,target:4,unit:'×',direction:'higher',gatePassed:true}];state.job.items[4].status='graded';state.job.items[4].scoreExact='4/5';state.job.items[4].score=0.8;state.job.items[4].durationSeconds=35;state.job.finished=2;__previewState.job=structuredClone(state.job);renderJob();});
 assert.equal(await page.locator('#job-scoreboard').isVisible(),true);
 assert.match(await page.locator('#job-scoreboard').textContent(),/1\.75/);
 assert.match(await page.locator('#job-items').textContent(),/0\.95 \/ 1/);
 assert.match(await page.locator('#job-items').textContent(),/吞吐加速比/);
 // Mid-run add & remove models directly from the live scoreboard (both catalog dialog and unified picker).
 assert.equal(await page.locator('#job-add-model').isVisible(),true);
 assert.equal(await page.locator('[data-job-remove]').count(),2);
 // 1) Catalog fallback dialog: add Grok 4.7 mid-run.
 await page.locator('#job-add-model').click();
 await page.locator('#job-add-dialog').waitFor({state:'visible'});
 await page.locator('#job-add-search').fill('Grok');
 await page.locator('[data-job-add-pick]').first().click();
 await page.locator('#job-add-confirm').click();
 await page.locator('#job-add-dialog').waitFor({state:'hidden'});
 await page.waitForFunction(()=>document.querySelectorAll('.live-score-card').length===3);
 assert.match(await page.locator('#job-models-notice-text').textContent(),/已加入 Grok 4\.7.*追加 10 份作答/);
 assert.match(await page.locator('#job-config').textContent(),/3 组模型配置/);
 // Multi-wave coordinator jump buttons appear when waves > 1 and target the chosen wave taskId.
 assert.equal(await page.locator('#coordinator-waves').isVisible(),true);
 assert.equal(await page.locator('[data-open-coordinator]').count(),2);
 await page.evaluate(async()=>{__previewState.canOpenTask=true;await refresh();});
 await page.locator('[data-open-coordinator]').nth(1).click();
 await page.waitForFunction(()=>__previewCalls.some(x=>x.action==='coordinator_open'&&x.args?.taskId==='preview-coord-2'));
 await page.evaluate(()=>{
  const post=channel.postMessage.bind(channel);
  channel.postMessage=request=>request.action==='coordinator_open'
   ?channel.onmessage({data:{type:'response',id:request.id,ok:false,message:'主控打开失败'}})
   :post(request);
  window.__restoreCoordinatorPost=()=>{channel.postMessage=post;};
 });
 await page.locator('[data-open-coordinator]').nth(1).click();
 await page.waitForFunction(()=>document.querySelector('#status').textContent==='主控打开失败');
 await page.evaluate(()=>{__restoreCoordinatorPost();delete window.__restoreCoordinatorPost;});
 await page.evaluate(async()=>{__previewState.canOpenTask=false;await refresh();});
 // Deferred timing status pill, executedEffort display, zero-token unknown fallback, and interruption indicator render cleanly.
 await page.evaluate(()=>{
  state.job.items[3].status='completed';state.job.items[3].deferredTimingGrade=true;state.job.items[3].waitReason='已交卷，等待本机空闲后独立计时评分';
  state.job.items[2].executedEffort='xhigh';state.job.items[2].totalTokens=0;state.job.items[2].interrupted=true;state.job.items[2].interruptedGapSeconds=180;
  renderJob();
 });
 assert.match(await page.locator('#job-items').textContent(),/等待空闲计时/);
 assert.match(await page.locator('#job-items').textContent(),/含重启中断/);
 assert.doesNotMatch(await page.locator('#job-items').textContent(),/\b0 tokens\b/);
 const groupTitle=await page.evaluate(()=>{
  const job=state.job;
  state.job={...job,items:[{...job.items[2],effort:'default',executedEffort:'high'},{...job.items[2],runId:'second-effort',effort:'default',executedEffort:'xhigh'}]};
  renderJob();
  const title=document.querySelector('.live-score-model strong').textContent;
  state.job=job;renderJob();return title;
 });
 assert.match(groupTitle,/默认 → 高\/超高/);
 await page.evaluate(()=>{delete state.job.items[3].deferredTimingGrade;delete state.job.items[3].waitReason;state.job.items[3].status='pending';delete state.job.items[2].executedEffort;delete state.job.items[2].totalTokens;delete state.job.items[2].interrupted;delete state.job.items[2].interruptedGapSeconds;renderJob();});
 // 2) Unified picker 1-click add: pick GPT-6 Astra high -> adds immediately; picking it again opens effort picker dialog.
 await page.evaluate(()=>{
  const model={...__previewState.models.find(m=>m.model==='gpt-6-astra'),agentDeviceId:'share:fixture',custom:false};
  const route={agentKind:model.harness,providerId:model.provider,model:model.model,agentDeviceId:model.agentDeviceId,effort:'high',fastMode:false};
  window.cindyUI={pickModel:async()=>({ok:true,route})};
  const post=channel.postMessage.bind(channel);
  channel.postMessage=message=>{
   if(message.action!=='add_picked_model')return post(message);
   const ok=message.args.route?.agentDeviceId===model.agentDeviceId;
   channel.onmessage({data:{type:'response',id:message.id,ok,result:{model,effort:'high',fast:false}}});
  };
  window.__restoreModelPicker=()=>{channel.postMessage=post;delete window.cindyUI;};
 });
 await page.locator('#job-add-model').click();
 await page.waitForFunction(()=>document.querySelectorAll('.live-score-card').length===4);
 assert.match(await page.locator('#job-models-notice-text').textContent(),/已加入 GPT-6 Astra/);
 assert.equal(await page.evaluate(()=>__previewState.job.items.some(item=>item.model==='gpt-6-astra'&&item.agentDeviceId==='share:fixture')),true);
 await page.locator('#job-add-model').click();
 await page.locator('#job-add-dialog').waitFor({state:'visible'});
 assert.match(await page.locator('#job-add-error').textContent(),/勾选其他强度/);
 await page.locator('#job-add-dialog [data-close]').first().click();
 await page.evaluate(()=>window.__restoreModelPicker());
 // 3) Remove GPT-6 Astra and Grok 4.7 mid-run -> scoreboard returns cleanly to the original 2 configurations.
 await page.locator('[data-job-remove]').last().click();
 await page.waitForFunction(()=>document.querySelectorAll('.live-score-card').length===3);
 assert.match(await page.locator('#job-models-notice-text').textContent(),/已移除/);
 await page.locator('[data-job-remove]').last().click();
 await page.waitForFunction(()=>document.querySelectorAll('.live-score-card').length===2);
 assert.match(await page.locator('#job-config').textContent(),/2 组模型配置/);
 await page.waitForFunction(()=>!busy&&!refreshing);await page.evaluate(()=>{state.job.items[1].status='running';state.job.items[1].waitReason='执行测试';renderJob();});assert.equal(await page.locator('#active-tests article').count(),2);assert.equal(await page.locator('#current-test').isVisible(),false);await page.evaluate(()=>{state.job.items[1].status='pending';renderJob();});
 const progressOut=path.join(ROOT,'../eval-lab-verification');await fs.mkdir(progressOut,{recursive:true});await page.screenshot({path:progressOut+'/progress-desktop.png',fullPage:true});await page.setViewportSize({width:390,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.screenshot({path:progressOut+'/progress-mobile-light.png',fullPage:true});const dark=await page.addStyleTag({content:':root{color-scheme:dark;--panel-bg:#1f1f1e;--surface:#1f1f1e;--surface-card:#2c2c2a;--text-primary:#eee;--text-secondary:#aaa;--border-default:#444;--surface-hover:#383836}'});await page.screenshot({path:progressOut+'/progress-mobile-dark.png',fullPage:true});await dark.evaluate(e=>e.remove());await page.setViewportSize({width:1100,height:980});
 await page.evaluate(()=>{window.__statusError='offline';window.dispatchEvent(new Event('online'));});await page.waitForFunction(()=>document.querySelector('#sync-state').textContent.includes('自动重连'));assert.equal(await page.locator('#setup').isVisible(),false);assert.equal(await page.locator('#current-question').textContent(),defaultFirstQuestionTitle);await page.evaluate(()=>{delete window.__statusError;window.dispatchEvent(new Event('online'));});await page.waitForFunction(()=>document.querySelector('#sync-state').textContent==='进度自动更新');
 await page.evaluate(()=>{const j=__previewState.job;j.finished=j.total;j.status='completed';j.phase='completed';j.items.forEach(i=>i.status='graded');});
 // No refresh click: the automatic status loop must reveal completion.
 await page.waitForFunction(()=>document.querySelector('#job-state').textContent.includes('评测已结束'),{},{timeout:9000});assert.equal(await page.locator('#current-test').isVisible(),false);assert.equal(await page.locator('#new-run').isVisible(),true);assert.equal(await page.locator('#setup').isVisible(),false);await page.locator('#new-run').click();assert.equal(await page.locator('#setup').isVisible(),true);await page.evaluate(()=>refresh());assert.equal(await page.locator('#setup').isVisible(),true);

 await page.locator('#bank').selectOption('create');await page.locator('#bank-name').fill('我的题库');await page.locator('#source').fill('选定的真实排查材料');await page.locator('#create-bank').click();await page.locator('#author-dialog').waitFor({state:'hidden'});await page.evaluate(()=>refresh());await page.locator('#freeze').click();await page.waitForFunction(()=>document.querySelector('#bank option:checked').textContent==='我的题库');assert.match(await page.locator('#summary').textContent(),/1 道题/);
 await page.locator('#tab-history').click();await page.locator('#history-filter').selectOption('default');assert.match(await page.locator('#history').textContent(),/0\.75/);assert.match(await page.locator('#history').textContent(),/1 \/ 10/);assert.equal(await page.locator('#history-kpis').isVisible(),true);assert.equal(await page.locator('#history-charts').isVisible(),true);assert.equal(await page.locator('#history-charts .aa-hbar-card').count(),1);await page.locator('#history-charts [data-bar-metric="time"]').click();assert.equal(await page.locator('#history-charts [data-bar-metric="time"]').getAttribute('aria-pressed'),'true');await page.locator('#history-charts [data-bar-metric="score"]').click();assert.equal(await page.locator('#history-matrix').isVisible(),true);assert.match(await page.locator('#history-matrix').textContent(),/逐题成绩总览/);await page.locator('#history-matrix [data-run-detail]').first().click();assert.match(await page.locator('#detail-items').textContent(),/3\/4/);await page.locator('#detail-dialog [data-close]').click();await page.locator('.standing>summary').click();await page.locator('.question-scores>summary').first().click();await page.locator('[data-detail]').click();assert.match(await page.locator('#detail-items').textContent(),/3\/4/);await page.locator('#detail-dialog [data-close]').click();assert.equal(await page.locator('[name=result]').count(),0);await page.locator('#share-card').click();await page.locator('#share-dialog').waitFor({state:'visible'});await page.waitForFunction(()=>$('#share-canvas').width>1000&&$('#share-canvas').height>600);await page.locator('[data-share-theme="dark"]').click();await page.locator('#share-copy').click();await page.waitForFunction(()=>document.querySelector('#share-status').textContent.includes('剪贴板'));await page.locator('#share-save').click();await page.waitForFunction(()=>document.querySelector('#share-status').textContent.includes('分享图片已保存'));await page.locator('#export').click();await page.waitForFunction(()=>document.querySelector('#status').textContent.includes('网页已导出'));await page.locator('#share-dialog [data-close]').click();assert.deepEqual(await page.evaluate(()=>__previewCalls.find(x=>x.action==='export').args.runIds),['example1']);assert.equal(await page.evaluate(()=>__previewCalls.find(x=>x.action==='export').args.standings.questions.length),10);await page.locator('[data-score-mode=average]').click();assert.equal(await page.locator('[data-score-mode=average]').getAttribute('aria-pressed'),'true');await page.evaluate(()=>refresh());assert.equal(await page.locator('.standing').getAttribute('open'),'');const shot=path.join(ROOT,'../eval-lab-verification');await page.screenshot({path:shot+'/standings-desktop.png',fullPage:true});await page.setViewportSize({width:390,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.screenshot({path:shot+'/standings-mobile-light.png',fullPage:true});const shade=await page.addStyleTag({content:':root{color-scheme:dark;--panel-bg:#1f1f1e;--surface-card:#2c2c2a;--text-primary:#eee;--text-secondary:#aaa;--border-default:#444;--surface-hover:#383836}'});await page.screenshot({path:shot+'/standings-mobile-dark.png',fullPage:true});await shade.evaluate(e=>e.remove());await page.setViewportSize({width:1100,height:980});
 await page.evaluate(async()=>{
  const sample=__previewState.runs.find(run=>run.runId==='example1');
  __previewState.runs.push({...sample,runId:'repeat',costUSD:0.58,durationSeconds:72});
  await refresh();
 });
 const stats=page.locator('.standing .standing-stats');
 assert.ok((await stats.textContent()).includes('1.0m/题 (2m 0s)'));
 assert.ok((await stats.textContent()).includes('$0.50/题 ($1.00)'));
 await page.evaluate(async()=>{__previewState.runs=__previewState.runs.filter(run=>run.runId!=='repeat');await refresh();});
 await page.locator('#tab-run').click();await page.locator('#import').click();await page.waitForFunction(()=>[...document.querySelectorAll('#bank option')].some(x=>x.textContent==='示例导入题库'));
 await page.locator('#advanced summary').click();await page.locator('#bank-url').fill('https://github.com/makecindy/eval-bank/releases/download/test/index.json');await page.locator('#online-check').click();await page.locator('[name=online-question]').check();await page.locator('#online-download').click();await page.locator('#confirm-download-run').click();await page.waitForFunction(()=>document.querySelector('#status').textContent.includes('可离线运行'));await page.locator('#advanced summary').click();
 const out=path.join(ROOT,'../eval-lab-verification');await fs.mkdir(out,{recursive:true});await page.screenshot({path:out+'/implemented-desktop.png',fullPage:true});await page.setViewportSize({width:390,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.screenshot({path:out+'/implemented-mobile-light.png',fullPage:true});await page.addStyleTag({content:':root{color-scheme:dark;--panel-bg:#1f1f1e;--surface:#1f1f1e;--surface-card:#2c2c2a;--text-primary:#eee;--text-secondary:#aaa;--border-default:#444;--surface-hover:#383836}'});await page.screenshot({path:out+'/implemented-mobile-dark.png',fullPage:true});assert.deepEqual(errors,[]);
 }finally{await browser.close();await new Promise(r=>server.close(r));}
});
