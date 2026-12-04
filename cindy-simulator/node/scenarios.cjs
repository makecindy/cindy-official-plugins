'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {readJsonRecord}=require('./json-record.cjs');
const {deviceId}=require('./device-id.cjs');
const MAX_JSON=128*1024,MAX_STEPS=24,MAX_REPORT=4*1024*1024;
const NAME=/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,63}$/u,PACKAGE=/^[A-Za-z][\w]*(?:\.[A-Za-z][\w]*)+$/,UUID=/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const failure=(code,message,execution='not_executed')=>Object.assign(Error(message),{code,execution});
const sha=value=>crypto.createHash('sha256').update(value).digest('hex');
const packageOK=value=>typeof value==='string'&&value.length<=100&&PACKAGE.test(value);
function validateScenario(raw){
  let size;try{size=Buffer.byteLength(JSON.stringify(raw));}catch{throw failure('SCENARIO_INVALID','Scenario must be bounded JSON.');}
  if(size>MAX_JSON||!raw||typeof raw!=='object'||Array.isArray(raw))throw failure('SCENARIO_INVALID','Scenario must be a JSON object of at most 128 KiB.');
  const allowed=['schemaVersion','name','platform','bundleId','description','steps'];
  if(Object.keys(raw).some(key=>!allowed.includes(key)))throw failure('SCENARIO_INVALID','Scenario contains unsupported top-level fields.');
  if(raw.schemaVersion!==1)throw failure('SCENARIO_VERSION_UNSUPPORTED','Only scenario schemaVersion 1 is supported.');
  if(typeof raw.name!=='string'||!NAME.test(raw.name.trim()))throw failure('SCENARIO_INVALID','Use a 1–64 character name with letters, numbers, spaces, dot, dash or underscore.');
  if(raw.platform!=='android')throw failure('SCENARIO_INVALID','This release supports Android simulator scenarios only.');
  if(raw.bundleId!==undefined&&!packageOK(raw.bundleId))throw failure('SCENARIO_INVALID','bundleId must be an Android package ID.');
  if(raw.description!==undefined&&(typeof raw.description!=='string'||raw.description.length>500))throw failure('SCENARIO_INVALID','Description must be text of at most 500 characters.');
  if(!Array.isArray(raw.steps)||raw.steps.length<1||raw.steps.length>MAX_STEPS)throw failure('SCENARIO_INVALID',`Scenario must contain 1–${MAX_STEPS} steps.`);
  const integer=(value,min,max,fallback)=>value===undefined?fallback:Number.isInteger(value)&&value>=min&&value<=max?value:null;
  const steps=raw.steps.map((step,index)=>{
    if(!step||typeof step!=='object'||Array.isArray(step)||typeof step.type!=='string')throw failure('SCENARIO_INVALID',`Step ${index+1} is invalid.`);
    const schemas={network:['type','profile'],launch:['type','bundleId'],wait_text:['type','text','timeout'],screenshot:['type'],logs:['type','bundleId','last_seconds','level'],checkpoint:['type','prompt']};
    const fields=schemas[step.type];if(!fields||Object.keys(step).some(key=>!fields.includes(key)))throw failure('SCENARIO_INVALID',`Step ${index+1} contains unsupported fields or action.`);
    switch(step.type){
      case 'network': {
        const profile=step.profile;
        if(typeof profile==='string'){
          if(!['wifi','dsl','lte','3g','edge','very-bad-network','100-loss','offline','clear'].includes(profile))throw failure('SCENARIO_INVALID',`Step ${index+1} has an unsupported network profile.`);
        }else if(!profile||typeof profile!=='object'||Array.isArray(profile)||!Object.keys(profile).length||Object.keys(profile).some(k=>!['bandwidth','latency'].includes(k))||Object.values(profile).some(v=>typeof v!=='number'||!Number.isFinite(v))||profile.bandwidth!==undefined&&(profile.bandwidth<1||profile.bandwidth>10000000)||profile.latency!==undefined&&(profile.latency<0||profile.latency>60000))throw failure('SCENARIO_INVALID',`Step ${index+1} needs bounded numeric bandwidth/latency.`);
        return {type:'network',profile:typeof profile==='object'?{...profile}:profile};
      }
      case 'launch':
        if(!packageOK(step.bundleId))throw failure('SCENARIO_INVALID',`Step ${index+1} needs an Android package ID.`);
        return {type:'launch',bundleId:step.bundleId};
      case 'wait_text': {
        const timeout=integer(step.timeout,1,30,15);
        if(typeof step.text!=='string'||!step.text.trim()||step.text.length>160||timeout===null)throw failure('SCENARIO_INVALID',`Step ${index+1} needs visible text and a timeout of 1–30 seconds.`);
        return {type:'wait_text',text:step.text.trim(),timeout};
      }
      case 'screenshot': return {type:'screenshot'};
      case 'logs': {
        const last_seconds=integer(step.last_seconds,5,300,120),level=step.level??'default';
        if(!packageOK(step.bundleId)||last_seconds===null||!['error','default','info','debug'].includes(level))throw failure('SCENARIO_INVALID',`Step ${index+1} needs a package ID, 5–300 seconds and a supported log level.`);
        return {type:'logs',bundleId:step.bundleId,last_seconds,level};
      }
      case 'checkpoint':
        if(typeof step.prompt!=='string'||!step.prompt.trim()||step.prompt.length>240)throw failure('SCENARIO_INVALID',`Step ${index+1} needs a short manual checkpoint prompt.`);
        return {type:'checkpoint',prompt:step.prompt.trim()};
    }
  });
  return {schemaVersion:1,name:raw.name.trim(),platform:'android',...(raw.bundleId?{bundleId:raw.bundleId}:{}),description:raw.description||'',steps};
}
function templates(){
  const base={schemaVersion:1,platform:'android',bundleId:'com.example.game'};
  return [
    {id:'weak-network-login',name:'Weak-network login',scenario:{...base,name:'Weak network login',description:'Replace the example package and visible text. Prepare the login screen and credentials before running; this template never enters credentials.',steps:[{type:'network',profile:'3g'},{type:'launch',bundleId:base.bundleId},{type:'wait_text',text:'Login',timeout:15},{type:'screenshot'},{type:'logs',bundleId:base.bundleId,last_seconds:120,level:'info'},{type:'checkpoint',prompt:'Review login responsiveness and errors in the captured screen and logs. Business success requires manual review.'}]}},
    {id:'offline-reconnect',name:'Offline and reconnect',scenario:{...base,name:'Offline reconnect',description:'Replace the example package and reconnect/connected text. Prepare a running game session first.',steps:[{type:'launch',bundleId:base.bundleId},{type:'screenshot'},{type:'network',profile:'offline'},{type:'wait_text',text:'Reconnecting',timeout:15},{type:'network',profile:'clear'},{type:'wait_text',text:'Connected',timeout:15},{type:'screenshot'},{type:'logs',bundleId:base.bundleId,last_seconds:120,level:'info'},{type:'checkpoint',prompt:'Review whether play and session state recovered, without duplicated rewards or lost progress.'}]}}
  ];
}
function createScenarios({root,dispatch,now=Date.now}){
  const safeRoot=path.resolve(root),baseDir=path.join(safeRoot,'scenarios'),draftFile=path.join(baseDir,'drafts.json'),runDir=path.join(baseDir,'runs');
  let queue=Promise.resolve();
  const serial=fn=>{const run=queue.then(fn,fn);queue=run.catch(()=>{});return run;};
  const identity=scenario=>sha(JSON.stringify(scenario));
  const readDrafts=()=>readJsonRecord(draftFile,{initial:{version:1,drafts:[]},validate:v=>v.version===1&&Array.isArray(v.drafts)&&v.drafts.length<=500&&v.drafts.every(x=>x&&UUID.test(x.id)&&identity(validateScenario(x.scenario))===x.hash&&typeof x.updatedAt==='string'),code:'SCENARIOS_UNREADABLE',message:'Scenario drafts could not be read; inspect the plugin data before changing them.'});
  const atomicWrite=async(file,value)=>{await fs.mkdir(path.dirname(file),{recursive:true,mode:0o700});const temp=file+'.'+crypto.randomUUID()+'.tmp';try{await fs.writeFile(temp,JSON.stringify(value,null,2),{flag:'wx',mode:0o600});await fs.rename(temp,file);}finally{await fs.rm(temp,{force:true}).catch(()=>{});}};
  function save(scenario,{replaceId}={}){
    return serial(async()=>{
      const normalized=validateScenario(scenario),state=await readDrafts();
      const key=name=>name.normalize('NFC').toLowerCase(),existing=state.drafts.find(x=>key(x.scenario.name)===key(normalized.name));
      if(existing&&existing.id!==replaceId)throw failure('SCENARIO_NAME_EXISTS','A scenario with this name already exists. Choose another name or explicitly update its ID.');
      if(replaceId!==undefined&&!state.drafts.some(x=>x.id===replaceId))throw failure('SCENARIO_NOT_FOUND','The scenario ID to update was not found.');
      if(!replaceId&&state.drafts.length>=500)throw failure('SCENARIO_LIMIT','At most 500 local drafts are supported. Update an existing draft.');
      const id=replaceId||crypto.randomUUID(),record={id,scenario:normalized,hash:identity(normalized),updatedAt:new Date(now()).toISOString()};
      const drafts=replaceId?state.drafts.map(x=>x.id===replaceId?record:x):[...state.drafts,record];
      await atomicWrite(draftFile,{version:1,drafts});return {ok:true,scenario:record,execution:'executed'};
    });
  }
  async function get(id){const state=await readDrafts(),record=state.drafts.find(x=>x.id===id);if(!record)throw failure('SCENARIO_NOT_FOUND','Scenario not found.');return record;}
  async function persist(run){
    const encoded=()=>JSON.stringify(run,null,2),fits=(limit=MAX_REPORT)=>Buffer.byteLength(encoded())<=limit;
    try{
      // Keep saved reports within the same bound that report() enforces on
      // reads: truncating the scoped logs is disclosed in the report itself.
      if(!fits(MAX_REPORT-4096)){
        const logSteps=run.steps.filter(step=>step.type==='logs'&&Array.isArray(step.result?.lines));
        let linesRemoved=0;
        while(!fits(MAX_REPORT-4096)&&logSteps.some(step=>step.result.lines.length>0)){
          for(const step of logSteps){
            const before=step.result.lines.length;
            step.result.lines=step.result.lines.slice(0,Math.floor(before/2));
            linesRemoved+=before-step.result.lines.length;
          }
        }
        if(!fits(MAX_REPORT-4096))throw Error('Report exceeds the supported size after log truncation.');
        run.reportTruncation={reason:'Log lines were truncated so the saved report stays within the readable size limit.',limitBytes:MAX_REPORT,linesRemoved};
      }
      if(!fits())throw Error('Report exceeds the supported size.');
      await fs.mkdir(runDir,{recursive:true,mode:0o700});
      const realRoot=await fs.realpath(safeRoot),realRun=await fs.realpath(runDir);
      if(!realRun.startsWith(realRoot+path.sep))throw Error('Report directory is outside plugin data.');
      const file=path.join(runDir,run.runId+'.json');await atomicWrite(file,run);return {path:file,sha256:sha(encoded())};
    }catch(error){run.reportError={code:'REPORT_SAVE_FAILED',message:String(error.message||error).slice(0,300)};return null;}
  }
  async function report(runId){
    if(typeof runId!=='string'||!UUID.test(runId))throw failure('SCENARIO_REPORT_INVALID','Use an exact runId from reports.');
    try{
      const file=path.join(runDir,runId+'.json');if((await fs.stat(file)).size>MAX_REPORT)throw Error('Report exceeds the supported size.');
      const run=JSON.parse(await fs.readFile(file,'utf8'));
      if(run.schemaVersion!==1||run.runId!==runId||!Array.isArray(run.steps))throw Error('Invalid report.');
      return {ok:true,run,execution:'not_executed'};
    }catch(error){throw failure('SCENARIO_REPORT_UNREADABLE','Could not read this saved report: '+String(error.message).slice(0,200));}
  }
  async function reports(){
    let files;try{files=await fs.readdir(runDir);}catch(error){if(error.code==='ENOENT')return {ok:true,reports:[]};throw error;}
    const entries=await Promise.all(files.filter(f=>UUID.test(f.slice(0,-5))&&f.endsWith('.json')).map(async file=>({runId:file.slice(0,-5),at:(await fs.stat(path.join(runDir,file))).mtimeMs})));
    entries.sort((a,b)=>b.at-a.at);
    const rows=[];
    for(const entry of entries.slice(0,100)){
      try{const {run}=await report(entry.runId);rows.push({runId:run.runId,scenario:run.scenario,startedAt:run.startedAt,finishedAt:run.finishedAt,overall:run.overall,execution:run.execution,restore:run.restore});}
      catch(error){rows.push({runId:entry.runId,overall:'needs_review',reportError:{code:error.code,message:error.message}});}
    }
    return {ok:true,reports:rows,truncated:entries.length>100,execution:'not_executed'};
  }
  const callParams=(p,deadline)=>({udid:p.udid,session_context:p.session_context,_task:p._task,_scenarioExecuting:p._scenarioExecuting,_inline:false,_deadline:deadline});
  async function prepare(p){
    if(typeof p.id!=='string'||p.id.length>64)throw failure('SCENARIO_INVALID','A scenario ID is required.');
    if(typeof p.udid!=='string'||!UUID.test(p.udid))throw failure('SCENARIO_INVALID','An exact device UDID is required.');
    const record=await get(p.id),scenario=record.scenario,base=callParams(p,p._deadline);
    const list=await dispatch('devices',base,p._deadline),device=list.devices?.find(d=>deviceId(d.udid)===deviceId(p.udid));
    if(list.platformErrors?.some(e=>e.platform==='android')||!Array.isArray(list.devices))throw failure('SCENARIO_DEVICE_STATE_UNAVAILABLE','The Android device list could not be confirmed. No scenario changes were applied.');
    if(!device||device.kind==='physical'||device.platform!=='android')throw failure('SCENARIO_DEVICE_INVALID','Choose an exact Android simulator returned by devices.');
    if(device.state!=='Booted'||device.usage!=='active'||device.thisTaskActive!==true||device.activeTasks!==1||device.operation||device.scenarioReadBusy)throw failure('SCENARIO_DEVICE_NOT_READY','Use a booted Android simulator active only in this task, with no competing operation. No scenario changes were applied.');
    const bundleId=p.bundleId||scenario.bundleId||scenario.steps.find(s=>s.type==='launch'||s.type==='logs')?.bundleId;
    if(!packageOK(bundleId))throw failure('SCENARIO_APP_REQUIRED','Provide the Android package ID for this scenario.');
    if(scenario.steps.some(s=>(s.type==='launch'||s.type==='logs')&&s.bundleId!==bundleId))throw failure('SCENARIO_APP_MISMATCH','Every launch and log step must use the chosen package. Save a corrected draft first.');
    const app=await dispatch('app_info',{...base,bundleId},p._deadline);
    if(!app||app.ok===false||app.installed!==true||app.bundleId!==bundleId)throw failure('SCENARIO_APP_UNCONFIRMED','Confirm the chosen package is installed before running. Scenarios never install an App.');
    const networkChanges=scenario.steps.filter(s=>s.type==='network').map(s=>s.profile);
    let snapshot=null;
    if(networkChanges.length){
      const initial=await dispatch('scenario_network_snapshot',base,p._deadline);
      if(initial?.ok!==true||typeof initial.snapshot?.wifi!=='boolean'||typeof initial.snapshot?.mobileData!=='boolean')throw failure('NETWORK_STATE_UNAVAILABLE','Wi-Fi/mobile-data state is unavailable. No changes were applied.');
      snapshot=initial.snapshot;
    }
    const preview={task:p.session_context?.session_id||p._task||null,device:{udid:device.udid,name:device.name,runtime:device.runtime,deviceType:device.deviceType,renderer:device.renderer||null},app:{bundleId,versionCode:app.versionCode||null,versionName:app.versionName||null,fingerprint:app.fingerprint||null},steps:scenario.steps,networkChanges,initialRadios:snapshot?{wifi:snapshot.wifi,mobileData:snapshot.mobileData}:null,appLaunchRequested:scenario.steps.some(s=>s.type==='launch'),appMayRestart:false,launchPolicy:'Launch or bring to foreground without force-stop; App data is preserved.',logScopes:scenario.steps.filter(s=>s.type==='logs').map(s=>({bundleId:s.bundleId,last_seconds:s.last_seconds,level:s.level})),restore:networkChanges.length?'Restore full speed/no delay and enable Wi-Fi and mobile data; original emulator shaping cannot be read back.':'No network changes or network restoration.',networkWarning:snapshot?.warning||null,baselineConsentRequired:networkChanges.length>0,stepCount:scenario.steps.length,scenarioHash:record.hash};
    const previewHash=sha(JSON.stringify({id:record.id,preview}));
    if(p.expectedPreviewHash&&p.expectedPreviewHash!==previewHash)throw failure('SCENARIO_PREVIEW_STALE','The scenario, device, App, or radio state changed. Review a new preview before execution.');
    return {record,scenario,device,bundleId,preview,previewHash};
  }
  async function preview(p){const data=await prepare(p);return {ok:true,previewOnly:true,scenario:{id:data.record.id,name:data.scenario.name,hash:data.record.hash},device:data.preview.device,app:data.preview.app,preview:data.preview,previewHash:data.previewHash,execution:'not_executed'};}
  async function execute(p){
    if(p._scenarioConfirmed!==true||p.confirmed!==true||! /^[a-f0-9]{64}$/.test(p.previewHash||'')||p.expectedPreviewHash!==p.previewHash)throw failure('SCENARIO_CONFIRMATION_REQUIRED','Native confirmation of this exact preview is required before execution.');
    // The worker has 110s inside the host's 120s request window. Reserve 30s
    // for restoration and reporting before starting any network write.
    const deadline=Math.min(p._deadline??now()+110000,now()+110000),stepDeadline=deadline-30000,restoreDeadline=deadline-2000;
    if(stepDeadline-now()<5000)throw failure('TIME_BUDGET_EXHAUSTED','Insufficient time remains to run and restore the network. No changes were applied.');
    const {record,scenario,device,preview,previewHash}=await prepare({...p,_deadline:stepDeadline});
    if(p.previewHash!==previewHash)throw failure('SCENARIO_PREVIEW_STALE','The preflight changed; review a new preview before execution.');
    if(preview.baselineConsentRequired&&p.acceptBaseline!==true)throw failure('SCENARIO_CONFIRMATION_REQUIRED','Accept the disclosed network restoration baseline before execution.');
    const run={schemaVersion:1,runId:crypto.randomUUID(),scenario:{id:record.id,name:scenario.name,hash:record.hash},preview,startedAt:new Date(now()).toISOString(),steps:[],restore:null,overall:'needs_review',execution:'not_executed'};
    let networkAttempted=false,unknown=false,stopped=false;
    try{
      for(const [index,step] of scenario.steps.entries()){
        const item={index:index+1,type:step.type,parameters:step,startedAt:new Date(now()).toISOString(),execution:'not_executed',status:'not_run'};
        if(stopped){item.reason='Stopped after a failed or uncertain step; never replayed.';run.steps.push(item);continue;}
        const base=callParams(p,stepDeadline);
        try{
          if(now()>=stepDeadline)throw failure('TIME_BUDGET_EXHAUSTED','Scenario time limit reached; remaining time is reserved for network restoration.');
          if(step.type==='network'){
            const result=await dispatch('scenario_network_apply',{...base,profile:step.profile},stepDeadline);
            item.execution=result.execution||'unknown';networkAttempted ||= item.execution!=='not_executed'||!!result.applied?.length;
            item.status=result.ok===false?'failed':item.execution==='executed'?'completed':'needs_review';
            item.result={profile:step.profile,applied:result.applied||[],network:result.network||null,stateError:result.stateError||null,shapingVerified:false};
          }else if(step.type==='launch'){
            const result=await dispatch('launch_app',{...base,bundleId:step.bundleId,relaunch:false,showViewer:false},stepDeadline);
            item.execution=result.execution||'unknown';item.status=result.appLaunched===true&&item.execution==='executed'?'completed':'failed';
            item.result={appLaunched:result.appLaunched===true,launchError:result.launchError||null,appTerminated:result.appTerminated??null};
          }else if(step.type==='wait_text'){
            const result=await dispatch('wait_for',{...base,text:step.text,timeout:step.timeout,screenshot:true},stepDeadline);
            const observation=Array.isArray(result.observationErrors)?result.observationErrors.filter(x=>x&&typeof x.code==='string'):[];
            const uncertain=result.budgetExhausted===true||observation.length>0;
            item.execution=uncertain?'unknown':'executed';item.status=result.met===true?'passed':uncertain||result.met!==false?'needs_review':'failed';
            item.result={text:step.text,met:result.met??null,timedOut:result.timedOut===true,screenshot:result.screenshot?.path||null,screenshotError:result.screenshot?.error||null,budgetExhausted:result.budgetExhausted===true,observationErrors:observation};
          }else if(step.type==='screenshot'){
            const result=await dispatch('screenshot',base,stepDeadline);item.execution=result.path?'executed':'unknown';item.status=result.path?'captured':'needs_review';item.result={path:result.path||null,capturedAt:result.capturedAt||null,error:result.error||null};
          }else if(step.type==='logs'){
            const result=await dispatch('logs',{...base,bundleId:step.bundleId,last_seconds:step.last_seconds,level:step.level,limit:120},stepDeadline);
            item.execution='executed';item.status=result.ok===false||result.processRunning===false||!Array.isArray(result.lines)?'needs_review':'captured';
            item.result={process:result.process||step.bundleId,processRunning:result.processRunning??null,lastSeconds:step.last_seconds,level:step.level,truncated:result.truncated===true,total:result.total??null,lines:(result.lines||[]).slice(-120).map(line=>String(line).slice(0,800)),note:result.note||'Scoped logs do not establish absence of crashes.'};
          }else{
            item.status='needs_review';item.result={prompt:step.prompt,note:'Manual review is pending; later steps are not executed.'};
          }
        }catch(error){
          item.execution=error.execution||'unknown';item.status=['wait_text','screenshot','logs'].includes(step.type)?'needs_review':'failed';item.error={code:error.code||'STEP_FAILED',message:String(error.message||error).slice(0,500)};
          if(step.type==='network')networkAttempted ||= item.execution!=='not_executed';
        }
        unknown ||= item.execution==='unknown';item.finishedAt=new Date(now()).toISOString();run.steps.push(item);
        stopped=['failed','needs_review'].includes(item.status)||item.execution==='unknown';
      }
    }finally{
      if(networkAttempted){
        const restored=await dispatch('scenario_network_restore_baseline',callParams(p,restoreDeadline),restoreDeadline).catch(error=>({ok:false,execution:error.execution||'unknown',stateError:{code:error.code||'RESTORE_FAILED',message:error.message}}));
        run.restore={ok:restored.ok===true,execution:restored.execution||'unknown',radiosVerified:restored.radiosVerified===true||restored.verified===true,shapingVerified:false,exactOriginalRestored:false,applied:restored.applied||[],error:restored.stateError||null,finishedAt:new Date(now()).toISOString()};
        unknown ||= run.restore.execution==='unknown';
      }else run.restore={ok:true,execution:'not_executed',note:'No network mutation was attempted; network restoration was not sent.'};
    }
    run.finishedAt=new Date(now()).toISOString();run.execution=unknown?'unknown':run.steps.some(s=>s.execution==='executed')||run.restore.execution==='executed'?'executed':'not_executed';
    const states=run.steps.map(s=>s.status);
    run.overall=states.includes('failed')?'failed':states.includes('needs_review')||states.includes('not_run')||!run.restore.ok?'needs_review':states.includes('passed')?'passed':'needs_review';
    run.report=await persist(run);
    return {ok:true,execution:run.execution,run,report:run.report||null,...(!run.report?{nextAction:'Save this returned report before ending the task; do not rerun because report persistence failed.'}:{})};
  }
  async function importJson(p){
    if(typeof p.json!=='string'||Buffer.byteLength(p.json,'utf8')>MAX_JSON)throw failure('SCENARIO_INVALID','Provide scenario JSON of at most 128 KiB.');
    let parsed;try{parsed=JSON.parse(p.json);}catch{throw failure('SCENARIO_INVALID','Scenario JSON could not be parsed.');}
    return save(parsed,{replaceId:p.replaceId});
  }
  return {list:async()=>({ok:true,scenarios:(await readDrafts()).drafts.map(({id,scenario,hash,updatedAt})=>({id,name:scenario.name,platform:scenario.platform,bundleId:scenario.bundleId||null,steps:scenario.steps.length,hash,updatedAt})),execution:'not_executed'}),get,save,importJson,exportJson:async id=>({ok:true,json:JSON.stringify((await get(id)).scenario,null,2),execution:'not_executed'}),presets:()=>({ok:true,presets:templates(),execution:'not_executed'}),reports,report,preview,execute};
}
module.exports={createScenarios,validateScenario,MAX_JSON,MAX_STEPS};
