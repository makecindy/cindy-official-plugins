'use strict';
(() => {
  const text={
    en:{title:'Mobile game network scenarios',description:'Local drafts, repeatable Android tests and evidence reports.',refresh:'Refresh',drafts:'Saved drafts',empty:'No local drafts yet.',new:'New draft',export:'Export scenario JSON text',preset:'Start from a preset',usePreset:'Use preset',presetHint:'Presets are templates. Replace the example package and visible text, then save. No test starts automatically.',name:'Scenario name',bundle:'Target Android package ID',descriptionField:'Description',steps:'Ordered steps',add:'Add step',save:'Save draft',json:'Import or copy scenario JSON',import:'Import JSON',runTitle:'Review and run',device:'Android simulator in the current task',deviceHint:'Use a booted simulator active in this task, with no other task using it. Ask Cindy to select it and register device activity if the list is empty.',warning:'Network shaping cannot be read back. Network tests require acceptance of restoring full speed/no delay and enabling Wi-Fi and mobile data. This is not exact restoration.',run:'Review saved scenario',preview:'Execution preview',details:'Technical preview',confirmCopy:'I reviewed the device, App, steps, log scope and launch effects below.',baselineCopy:'I accept the stated network restore baseline, including enabling Wi-Fi and mobile data.',confirm:'Confirm and run…',result:'Result',reports:'Saved reports',selectReport:'Choose a run',readReport:'View report',exportReport:'Export report JSON text',reportWarning:'Reports can contain screenshots, local paths, game text and App logs. Review the JSON before sharing. Scenario exports contain no evidence.',select:'Choose…',network:'Network',launch:'Launch App (keep process)',wait_text:'Wait for visible text',screenshot:'Screenshot',logs:'App logs',checkpoint:'Manual check',profile:'Network profile',waitText:'Visible text',timeout:'Timeout (seconds)',prompt:'What to check',remove:'Remove step',up:'Move step up',down:'Move step down',dirty:'Save your draft before previewing or exporting it.',failed:'Operation failed.',timeoutError:'No response. Inspect the device and saved reports before retrying; the request is never replayed.',missingPreview:'Review a new preview before running.',running:'Running… The native Cindy dialog asks for confirmation before changes.',reportMissing:'Choose a saved report first.',saved:'Draft saved.',imported:'Imported as a local draft; no device operation was sent.',exported:'Scenario JSON is selected below. Copy it into a .json file to share; no file was written.',needs_review:'Needs review',passed:'Assertions passed',failedRun:'Failed',restored:'Restore result',appRestart:'Launch without force-stop',logScope:'Log scope',networkChanges:'Network changes',noNetwork:'No network changes',privacy:'Report JSON is selected below. Review it before copying to a .json file; screenshot paths refer to this computer.',fileTooLarge:'Scenario JSON must be at most 128 KiB.',custom:'Custom profile (preserved)',yes:'yes',no:'no'},
    'zh-CN':{title:'手游网络场景',description:'本机保存草稿，重复执行 Android 测试并保留证据。',refresh:'刷新',drafts:'已保存的草稿',empty:'还没有本机草稿。',new:'新建草稿',export:'导出场景 JSON 文本',preset:'从预设开始',usePreset:'使用预设',presetHint:'预设是模板。请替换示例包名和界面文字后保存，不会自动执行测试。',name:'场景名称',bundle:'目标 Android 包名',descriptionField:'说明',steps:'执行步骤（按顺序）',add:'添加步骤',save:'保存草稿',json:'导入或复制场景 JSON',import:'导入 JSON',runTitle:'预览与执行',device:'当前任务中的 Android 模拟器',deviceHint:'只显示本任务正在使用、且没有其他任务占用的已开机模拟器。列表为空时，可让 Cindy 选择设备并登记 device activity。',warning:'网络整形无法读回。网络测试需要接受结束时恢复全速/无延迟，并开启 Wi-Fi 和移动数据；这不等于恢复原样。',run:'预览已保存的场景',preview:'执行预览',details:'查看完整预览',confirmCopy:'我已核对以下设备、App、步骤、日志范围与启动影响。',baselineCopy:'我接受预览中的网络恢复基线，包括开启 Wi-Fi 和移动数据。',confirm:'确认并执行…',result:'执行结果',reports:'已保存的报告',selectReport:'选择一次运行',readReport:'查看报告',exportReport:'导出报告 JSON 文本',reportWarning:'报告可能包含截图、本机路径、游戏内文字与 App 日志。分享前请检查 JSON；导出场景不会夹带这些证据。',select:'请选择…',network:'更改网络',launch:'启动 App（不强停）',wait_text:'等待界面文字',screenshot:'截图',logs:'目标 App 日志',checkpoint:'人工检查点',profile:'网络配置',waitText:'要等待的文字',timeout:'等待秒数',prompt:'需要检查什么',remove:'删除步骤',up:'上移步骤',down:'下移步骤',dirty:'请先保存当前草稿，再预览或导出。',failed:'操作未能完成。',timeoutError:'没有收到结果。请先核对设备与已保存报告，再决定下一步；不会自动重发。',missingPreview:'请重新预览后再运行。',running:'正在执行… Cindy 原生弹窗会在变更前请你确认。',reportMissing:'请先选择一份报告。',saved:'已保存本机草稿。',imported:'已导入为本机草稿，没有发送设备操作。',exported:'已在下方选中场景 JSON。可复制到 .json 文件分享；没有写入文件。',needs_review:'待人工判断',passed:'配置的断言已通过',failedRun:'测试失败',restored:'网络恢复结果',appRestart:'启动 App（不强停）',logScope:'日志范围',networkChanges:'网络变更',noNetwork:'无网络变更',privacy:'已在下方选中报告 JSON，请检查后再复制到 .json 文件；截图路径仅指向本机。',fileTooLarge:'场景 JSON 不能超过 128 KiB。',custom:'自定义配置（保留原值）',yes:'是',no:'否'}
  };
  const $=id=>document.getElementById(id),channel=new BroadcastChannel('baguette-scenarios'),pending=new Map();
  let T=text.en,selected=null,steps=[],presets=[],preview=null,reviewedArgs=null,dirty=false,busy=false;
  function invalidate(){preview=null;reviewedArgs=null;$('preview-wrap').hidden=true;$('confirm-wrap').hidden=true;$('baseline-wrap').hidden=true;$('confirm').checked=false;$('baseline-accept').checked=false;$('confirm-run').disabled=true;}
  function changed(){dirty=true;invalidate();}
  function error(value=''){$('error').textContent=value;}
  function display(value){$('result').textContent=JSON.stringify(value,null,2);if(value&&value.overall)$('result-summary').textContent=`${({passed:T.passed,failed:T.failedRun,needs_review:T.needs_review})[value.overall]||value.overall} · ${T.restored}: ${JSON.stringify(value.restore)}`;}
  function option(parent,label,value,chosen=false){const node=document.createElement('option');node.textContent=label;node.value=value;node.selected=chosen;parent.append(node);}
  async function request(action,args={}){
    const wake=await fetch('/wake',{signal:AbortSignal.timeout(15000)});if(!wake.ok)throw Error(T.timeoutError);
    const id=crypto.randomUUID();
    return new Promise((resolve,reject)=>{
      const expire=()=>{const p=pending.get(id);if(!p)return;clearInterval(p.retry);clearTimeout(p.timer);pending.delete(id);reject(Error(T.timeoutError));};
      const p={resolve,reject,send:()=>{clearTimeout(p.timer);p.timer=setTimeout(expire,action==='execute'?350000:125000);channel.postMessage({type:'request',id,action,args});}};
      p.timer=setTimeout(expire,125000);p.retry=setInterval(()=>channel.postMessage({type:'ping',id}),500);pending.set(id,p);channel.postMessage({type:'ping',id});
    });
  }
  channel.onmessage=({data:msg})=>{
    const p=pending.get(msg?.id);if(!p)return;
    if(msg.type==='ready'){if(!p.send)return;clearInterval(p.retry);const send=p.send;p.send=null;send();return;}
    if(msg.type!=='response')return;pending.delete(msg.id);clearTimeout(p.timer);clearInterval(p.retry);
    if(msg.result?.ok===false)p.reject(Error(`${msg.result.message||msg.result.errorCode||T.failed}${msg.result.execution==='unknown'?' '+T.timeoutError:''}`));else p.resolve(msg.result);
  };
  async function perform(fn){if(busy)return;busy=true;error();const controls=[...document.querySelectorAll('button,input,select,textarea')];const disabled=controls.map(n=>n.disabled);controls.forEach(n=>n.disabled=true);try{await fn();}catch(e){error(e.message||T.failed);}finally{controls.forEach((n,i)=>n.disabled=disabled[i]);busy=false;updateConfirm();}}
  function updateConfirm(){$('confirm-run').disabled=busy||!preview||!$('confirm').checked||(preview.preview.baselineConsentRequired&&!$('baseline-accept').checked);}
  function inputField(label,value,onChange,attrs={}){const wrapper=document.createElement('label'),caption=document.createElement('span'),input=document.createElement('input');caption.textContent=label;Object.assign(input,{value,...attrs});input.addEventListener('change',()=>{onChange(input.value);changed();});wrapper.append(caption,input);return wrapper;}
  function blank(type){return type==='network'?{type,profile:'lte'}:type==='wait_text'?{type,text:'',timeout:15}:type==='launch'||type==='logs'?{type,bundleId:$('bundle').value.trim()}:type==='checkpoint'?{type,prompt:''}:{type:'screenshot'};}
  function renderSteps(){
    const list=$('steps');list.replaceChildren();
    steps.forEach((step,index)=>{
      const row=document.createElement('div');row.className='step';const kindLabel=document.createElement('label'),kind=document.createElement('select'),label=document.createElement('span');label.textContent=String(index+1);
      for(const type of ['network','launch','wait_text','screenshot','logs','checkpoint'])option(kind,T[type],type,step.type===type);
      kind.addEventListener('change',()=>{steps[index]=blank(kind.value);changed();renderSteps();});kindLabel.append(label,kind);row.append(kindLabel);
      const fields=document.createElement('div');
      if(step.type==='network'){
        const label=document.createElement('label'),caption=document.createElement('span'),profile=document.createElement('select');caption.textContent=T.profile;
        for(const value of ['wifi','dsl','lte','3g','edge','very-bad-network','offline','clear'])option(profile,value,value,step.profile===value);
        if(typeof step.profile==='object'||step.profile==='100-loss')option(profile,typeof step.profile==='object'?T.custom:'100-loss','custom',true);
        profile.addEventListener('change',()=>{if(profile.value!=='custom')step.profile=profile.value;changed();});label.append(caption,profile);fields.append(label);
      }else if(step.type==='wait_text')fields.append(inputField(T.waitText,step.text||'',v=>step.text=v,{maxLength:160}),inputField(T.timeout,step.timeout||15,v=>step.timeout=Number(v),{type:'number',min:1,max:30}));
      else if(step.type==='launch'||step.type==='logs')fields.append(inputField(T.bundle,step.bundleId||'',v=>step.bundleId=v,{placeholder:'com.example.game',maxLength:100}));
      else if(step.type==='checkpoint')fields.append(inputField(T.prompt,step.prompt||'',v=>step.prompt=v,{maxLength:240}));
      row.append(fields);const controls=document.createElement('div');controls.className='controls';
      for(const [symbol,title,run]of [['↑',T.up,()=>{if(index>0)[steps[index-1],steps[index]]=[steps[index],steps[index-1]];}],['↓',T.down,()=>{if(index<steps.length-1)[steps[index+1],steps[index]]=[steps[index],steps[index+1]];}],['×',T.remove,()=>steps.splice(index,1)]]){
        const button=document.createElement('button');button.type='button';button.textContent=symbol;button.title=title;button.setAttribute('aria-label',`${title} ${index+1}`);button.addEventListener('click',()=>{run();changed();renderSteps();});controls.append(button);
      }
      row.append(controls);list.append(row);
    });
  }
  function data(){return {schemaVersion:1,name:$('name').value,platform:'android',bundleId:$('bundle').value.trim(),description:$('description').value,steps};}
  function fill(scenario,id=null){selected=id;$('name').value=scenario?.name||'';$('bundle').value=scenario?.bundleId||'';$('description').value=scenario?.description||'';steps=structuredClone(scenario?.steps||[]);dirty=!id;invalidate();renderSteps();}
  async function refresh(){
    const [drafts,catalog,templates,reports]=await Promise.all([request('list'),request('devices'),request('presets'),request('reports')]);
    $('drafts').replaceChildren();option($('drafts'),T.select,'');for(const d of drafts.scenarios||[])option($('drafts'),d.name,d.id,d.id===selected);$('empty').textContent=T.empty;$('empty').hidden=!!drafts.scenarios?.length;
    const device=$('udid').value;$('udid').replaceChildren();option($('udid'),T.select,'');for(const d of catalog.devices||[])if(d.platform==='android'&&d.kind!=='physical'&&d.state==='Booted'&&d.thisTaskActive===true&&d.activeTasks===1&&!d.operation)option($('udid'),`${d.name} · ${d.runtime}`,d.udid,d.udid===device);
    presets=templates.presets||[];$('presets').replaceChildren();for(const p of presets)option($('presets'),p.name,p.id);
    const prior=$('reports').value;$('reports').replaceChildren();option($('reports'),T.select,'');for(const r of reports.reports||[])option($('reports'),`${r.startedAt||r.runId} · ${r.scenario?.name||r.name||''} · ${r.overall||''}`,r.runId,r.runId===prior);
  }
  function selectJson(value){$('export-json').value=typeof value==='string'?value:JSON.stringify(value,null,2);$('export-wrap').hidden=false;$('export-json').disabled=false;$('export-json').focus();$('export-json').select();}
  async function save(){const result=await request('save',{scenario:data(),...(selected?{replaceId:selected}:{})});selected=result.scenario.id;dirty=false;invalidate();await refresh();error(T.saved);}
  async function makePreview(){if(dirty||!selected)throw Error(T.dirty);invalidate();reviewedArgs={id:selected,udid:$('udid').value};const result=await request('preview',reviewedArgs);preview=result;$('preview').textContent=JSON.stringify(result.preview,null,2);const p=result.preview;$('preview-summary').textContent=`${p.device.name} · ${p.device.udid}\nApp: ${p.app.bundleId}\n${T.networkChanges}: ${JSON.stringify(p.networkChanges)}\n${T.appRestart}: ${p.appLaunchRequested?T.yes:T.no}\n${T.logScope}: ${JSON.stringify(p.logScopes||p.logs||[])}\n${p.restore}\n${p.networkWarning||''}`;$('preview-wrap').hidden=false;$('confirm-wrap').hidden=false;$('baseline-wrap').hidden=!p.baselineConsentRequired;updateConfirm();}
  async function execute(){if(!preview||!reviewedArgs||!$('confirm').checked)throw Error(T.missingPreview);if(preview.preview.baselineConsentRequired&&!$('baseline-accept').checked)throw Error(T.baselineCopy);const args={...reviewedArgs,previewHash:preview.previewHash};invalidate();$('result-summary').textContent=T.running;try{const result=await request('execute',args);display(result.run);await refresh();}catch(e){$('result-summary').textContent=T.timeoutError;throw e;}}
  async function readReport(){const runId=$('reports').value;if(!runId)throw Error(T.reportMissing);const result=await request('report',{runId});display(result.run);return result.run;}
  async function mount(){
    try{const r=await(await fetch('/app-context')).json();T=text[r.context?.locale==='zh-CN'?'zh-CN':'en'];document.documentElement.lang=r.context?.locale==='zh-CN'?'zh-CN':'en';}catch{}
    document.title=T.title;
    for(const [id,key]of [['title','title'],['description-title','description'],['refresh','refresh'],['drafts-label','drafts'],['new','new'],['export','export'],['preset-label','preset'],['use-preset','usePreset'],['preset-hint','presetHint'],['name-label','name'],['bundle-label','bundle'],['description-label','descriptionField'],['steps-label','steps'],['add','add'],['save','save'],['json-label','json'],['import','import'],['run-title','runTitle'],['device-label','device'],['device-hint','deviceHint'],['warning','warning'],['execute','run'],['preview-label','preview'],['preview-detail-label','details'],['confirm-copy','confirmCopy'],['baseline-copy','baselineCopy'],['confirm-run','confirm'],['result-label','result'],['reports-label','reports'],['report-select-label','selectReport'],['read-report','readReport'],['export-report','exportReport'],['report-warning','reportWarning']])$(id).textContent=T[key];
    for(const id of ['name','bundle','description'])$(id).addEventListener('input',changed);
    $('udid').addEventListener('change',invalidate);$('confirm').addEventListener('change',updateConfirm);$('baseline-accept').addEventListener('change',updateConfirm);
    $('drafts').addEventListener('change',()=>perform(async()=>{const id=$('drafts').value;fill(id?(await request('get',{id})).scenario.scenario:null,id||null);}));
    $('new').addEventListener('click',()=>{fill(null);$('drafts').value='';});
    $('use-preset').addEventListener('click',()=>{const p=presets.find(p=>p.id===$('presets').value);if(p){fill(p.scenario);$('drafts').value='';error(T.presetHint);}});
    $('add').addEventListener('click',()=>{steps.push(blank('network'));changed();renderSteps();});
    $('save').addEventListener('click',()=>perform(save));$('refresh').addEventListener('click',()=>perform(refresh));
    $('import').addEventListener('click',()=>perform(async()=>{if(new TextEncoder().encode($('json').value).length>128*1024)throw Error(T.fileTooLarge);const r=await request('import',{json:$('json').value});fill(r.scenario.scenario,r.scenario.id);await refresh();error(T.imported);}));
    $('export').addEventListener('click',()=>perform(async()=>{if(dirty||!selected)throw Error(T.dirty);const r=await request('export',{id:selected});selectJson(r.json);error(T.exported);}));
    $('execute').addEventListener('click',()=>perform(makePreview));$('confirm-run').addEventListener('click',()=>perform(execute));
    $('read-report').addEventListener('click',()=>perform(readReport));$('export-report').addEventListener('click',()=>perform(async()=>{const run=await readReport();selectJson(run);error(T.privacy);}));
    await perform(refresh);
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',mount);else void mount();
})();
