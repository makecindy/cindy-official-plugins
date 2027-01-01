'use strict';
const fs = require('node:fs/promises');
const {validSession} = require('./tasks.cjs');
const {deviceId, confirmedDevice} = require('./device-id.cjs');
const {commandBudget} = require('./budget.cjs');
const {readJsonRecord,recordUpdate} = require('./json-record.cjs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {createDeviceLifecycle,planReclamation}=require('./device-lifecycle.cjs');

// One owner for tools, settings and viewer actions. Polling never renews use.
// Idle shutdown skips devices still in use: an open viewer window, or another
// tool or script operating a device (`inUse`). `device_hold` keeps this worker
// alive while any device is running, so that rule outlives the host's idle
// recycling of on-demand workers.
const HOLD_MS = 100000, HOLD_POLL_MS = 10000;
const IDLE_OPTIONS = [0, 3, 5, 10, 15, 30, 60];
const AUDIO_POLICIES = ['always_muted', 'manual_only', 'allow'];
const MAX_RUNNING_OPTIONS = [0, 1, 2, 3, 4];
const IDLE_RETRY_MS = 60000, IDLE_MAX_RETRIES = 5;
function createRuntime({dispatch, settingsFile, applyAndroidGpuMode = async () => {}, cleanupHelpers = async () => {}, now = Date.now, inUse = async () => false, externalUse = null, viewing = () => false, activeViewing = null, forgetViewer = () => {},
  tasks = null, rotationOf = () => undefined, existingViewerUrl = () => null, phoneViewerOpen = () => false, pendingOperation = () => null, pendingJob = () => null, viewerWanted = () => true,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), holdMs = HOLD_MS, holdPollMs = HOLD_POLL_MS}) {
  const lifecycle=createDeviceLifecycle(settingsFile+'.devices.json',now);
  const activeReads=new Map();
  let reclaiming=false,deleteAttempts=0;
  let config, lastActivity = now(), lastStop = null, closing = false;
  // The existing saved viewer session carries reopen intent across workers;
  // explicit close retires it, while unexpected worker exit preserves it.
  let viewerClosed = !viewerWanted();
  // One operation at a time per device; '*' (settings, stop-all, idle) excludes everything.
  const busyKeys = new Map();
  const bootingDevices = new Set();
  let bootAdmissionQueue = Promise.resolve();
  let idleHandled = false, idleRetryAt = 0, idleFailures = 0;
  const assertEnabled=async()=>{if(!(await load()).enabled||closing)throw failure('RUNTIME_DISABLED','Device Simulator is paused. Open plugin settings.');};
  const manager=require('./device-manager.cjs').createDeviceManager({dispatch,exclusive,assertEnabled,touch,contextFile:settingsFile+'.apps.json',
    onSettled:async(entry,p)=>{await lifecycle.use(entry.activeUdid);if(tasks&&validSession(p.task)&&entry.activeUdid)await taskUpdate(entry,()=>tasks.bind(p.task,entry.activeUdid));}});
  const taskUpdate = (result, update) => recordUpdate(result, 'taskBindingError', update,
    'Task bindings could not be saved. The device outcome is retained; check the bindings file and storage, and do not repeat the device operation.');
  const failure = (code, message, execution = 'not_executed') => Object.assign(new Error(message), {code, execution});
  async function load() {
    if (config) return config;
    const value = await readJsonRecord(settingsFile, {initial:{enabled:true, idleMinutes:5, audioPolicy:'always_muted', maxRunningDevices:1, evictIdleOnLimit:true},
      validate:value=>typeof value.enabled === 'boolean' && IDLE_OPTIONS.includes(value.idleMinutes)
        && (value.androidGpuMode===undefined||['auto','host','software'].includes(value.androidGpuMode))
        && (value.audioPolicy===undefined||AUDIO_POLICIES.includes(value.audioPolicy))
        && (value.maxRunningDevices===undefined||MAX_RUNNING_OPTIONS.includes(value.maxRunningDevices))
        && (value.evictIdleOnLimit===undefined||typeof value.evictIdleOnLimit==='boolean'),
      code:'SETTINGS_UNREADABLE', message:'Cannot read Device Simulator settings. Restore the settings file before starting a device.'});
    config ||= {enabled: value.enabled, idleMinutes: value.idleMinutes,
      audioPolicy: AUDIO_POLICIES.includes(value.audioPolicy) ? value.audioPolicy : 'always_muted',
      maxRunningDevices: MAX_RUNNING_OPTIONS.includes(value.maxRunningDevices) ? value.maxRunningDevices : 1,
      evictIdleOnLimit: typeof value.evictIdleOnLimit === 'boolean' ? value.evictIdleOnLimit : true,
      ...(['desktop','clipboard'].includes(value.screenshotDestination) ? {screenshotDestination:value.screenshotDestination} : {}),
      ...(['auto','host','software'].includes(value.androidGpuMode) ? {androidGpuMode:value.androidGpuMode} : {androidGpuMode:'auto'})};
    return config;
  }
  async function save(value) {
    await fs.mkdir(path.dirname(settingsFile), {recursive: true, mode: 0o700});
    const temporary = settingsFile + '.' + randomUUID() + '.tmp';
    try {
      await fs.writeFile(temporary, JSON.stringify(value), {mode: 0o600});
      await fs.rename(temporary, settingsFile);
      config = value;
    } finally { await fs.rm(temporary, {force:true}).catch(() => {}); }
  }
  function touch() { lastActivity = now(); idleHandled = false; idleRetryAt = 0; idleFailures = 0; }
  async function status(deadline, knownDevices) {
    let settings, settingsError;
    try { settings = await load(); }
    catch (error) {
      if (error.code !== 'SETTINGS_UNREADABLE') throw error;
      // Read/stop controls survive damaged settings; this is not a saved default.
      settings = {enabled:false, idleMinutes:null};
      settingsError = {code:error.code, message:error.message};
    }
    if (!knownDevices) commandBudget(1, deadline, now);
    return {...(knownDevices || await dispatch('devices', {includeMemoryModes:true}, deadline)), settings: {...settings}, settingsError, lastStop,
      // Watching protects the device before the cleanup timer runs, too. Do not
      // show a shutdown countdown for a deadline that cannot shut it down.
      deviceJob:manager.snapshot(),idleDeadline: settings.idleMinutes && !viewing() ? lastActivity + settings.idleMinutes * 60000 : null};
  }
  async function muteAllBooted(deadline = now() + 30000) {
    const listed = await dispatch('devices', {_phones:false}, deadline);
    const booted = listed.devices.filter(d => d.kind !== 'physical' && d.state === 'Booted');
    const muted = [], androidRestartRequired = [], errors = [];
    await Promise.all(booted.map(async d => {
      if (d.platform === 'android') {
        try {
          const cur = await dispatch('audio', {udid:d.udid}, deadline);
          if (cur?.enabled === true) androidRestartRequired.push({udid:d.udid, name:d.name});
          else muted.push(d.udid);
        } catch (error) { errors.push({udid:d.udid, code:error.code||'AUDIO_UNCONFIRMED', message:error.message}); }
        return;
      }
      try { await dispatch('audio', {udid:d.udid, audioEnabled:false}, deadline); muted.push(d.udid); }
      catch (error) { errors.push({udid:d.udid, code:error.code||'AUDIO_UNCONFIRMED', message:error.message}); }
    }));
    return {muted, androidRestartRequired, errors};
  }
  async function stopAll(reason, deadline = now() + 110000) {
    const run = (method, params = {}) => {
      commandBudget(1, deadline, now);
      return dispatch(method, params, deadline);
    };
    const before = await run('devices');
    const outcomes = [];
    const force = reason === 'idle-retry' || reason === 'disabled' || reason === 'manual' || reason === 'worker-exit';
    // Enumerate exact private-set UDIDs; never use simctl shutdown all.
    // Keep sequential budget accounting so expired deadlines never spawn background work.
    for (const device of before.devices.filter(d => d.kind !== 'physical' && d.state !== 'Shutdown')) {
      try { await run('shutdown', {udid:device.udid, ...(force ? {force:true} : {})}); outcomes.push({udid:device.udid, execution:'executed'}); }
      catch (error) { outcomes.push({udid:device.udid, errorCode:error.code || 'STOP_FAILED', message:error.message, execution:error.execution || 'unknown'}); }
    }
    let viewerError, result;
    try { await run('close_viewer', {_stopControls:true}); }
    catch (error) { viewerError = {code:error.code || 'STOP_FAILED', message:error.message, execution:error.execution || 'unknown'}; }
    try { result = await status(deadline); }
    catch (error) {
      // A last-known list is not fresh shutdown evidence. Return it explicitly
      // marked, while preserving every command outcome and the saved switch.
      result = {...await status(deadline, before), devicesError:{code:error.code || 'STATUS_FAILED', message:error.message}};
    }
    const after = result.devices;
    const remaining = after.filter(d => d.kind !== 'physical' && d.state !== 'Shutdown').map(d => d.udid);
    if (!remaining.length) await cleanupHelpers().catch(() => {});
    const completed = outcomes.filter(o => o.execution === 'executed').map(o => o.udid);
    const unprocessed = outcomes.filter(o => o.execution === 'not_executed').map(o => o.udid);
    lastStop = {reason, at:now(), remaining, completed, unprocessed};
    const evidence = {remaining, completed, unprocessed, outcomes, ...(viewerError ? {viewerError} : {}), lastStop};
    if (remaining.length || before.platformErrors?.some(e=>e.platform!=='physical') || result.platformErrors?.some(e=>e.platform!=='physical') || result.devicesError || viewerError) return {...result, ...evidence, ok:false, errorCode:'STOP_INCOMPLETE', execution:'unknown'};
    return {...result, ...evidence, ok:true, execution:'executed'};
  }
  async function stopOne(udid, deadline) {
    await dispatch('shutdown', {udid}, deadline);
    let result;
    try { result = await status(deadline); }
    catch (error) { return {ok:false, errorCode:'STOP_UNCONFIRMED', execution:'unknown', completed:[udid], devicesError:{code:error.code || 'STATUS_FAILED', message:error.message}}; }
    const device = result.devices.find(d => deviceId(d.udid) === deviceId(udid));
    if (!device || device.state !== 'Shutdown') return {...result, ok:false, errorCode:'STOP_UNCONFIRMED', execution:'unknown', completed:[udid], remaining:[udid]};
    return {...result, ok:true, execution:'executed'};
  }
  async function admitSlot({targetId, method, actual, params, settings, deadline}) {
    const evicted = [];
    const runAdmit = async () => {
      const listed = await dispatch('devices', {_phones:false}, deadline);
      const list = Array.isArray(listed?.devices) ? listed.devices : null;
      const targetDevice = list ? list.find(d => deviceId(d.udid) === targetId) : null;
      const isRestart = method === 'settings_restart' || (actual === 'audio' && params.restart === true);
      if (method === 'settings_restart') {
        if (!targetDevice) throw failure('DEVICE_NOT_OWNED', 'Select an exact device from devices.');
        if (!/\.SimRuntime\.iOS-/.test(targetDevice.runtime || '')) throw failure('UNSUPPORTED_MEMORY_MODE', 'Memory modes are only supported for iOS simulators.');
      } else if (actual === 'audio' && params.restart === true) {
        if (!targetDevice || targetDevice.platform !== 'android' || targetDevice.kind === 'physical' || targetDevice.state === 'Shutdown') {
          return {evicted, admitted:false};
        }
        const currentAudio = await dispatch('audio', {udid:targetDevice.udid}, deadline).catch(() => null);
        if (currentAudio && currentAudio.enabled === params.audioEnabled) return {evicted, admitted:false};
      } else {
        if (targetDevice?.kind === 'physical' || targetDevice?.isAvailable === false) return {evicted, admitted:false};
        if (targetDevice && params.memoryMode !== undefined && !/\.SimRuntime\.iOS-/.test(targetDevice.runtime || '')) {
          throw failure('UNSUPPORTED_MEMORY_MODE', 'Memory modes are only supported for iOS simulators.');
        }
      }
      const runningSims = (list || []).filter(d => d.kind !== 'physical' && d.state !== 'Shutdown');
      const alreadyRunning = runningSims.some(d => deviceId(d.udid) === targetId) || bootingDevices.has(targetId);
      if (!isRestart && alreadyRunning) return {evicted, admitted:false};
      const activeIds = new Set([...runningSims.map(d => deviceId(d.udid)), ...bootingDevices, targetId]);
      const needed = activeIds.size - settings.maxRunningDevices;
      if (!targetDevice && list && !listed.platformErrors?.length) {
        if (needed > 0) throw failure('DEVICE_NOT_OWNED', 'Select an exact device from devices.');
        return {evicted, admitted:false};
      }
      if (!targetDevice) return {evicted, admitted:false};
      if (needed > 0) {
        const names = runningSims.map(d => `${d.name} (${d.udid})`).join(', ');
        if (!settings.evictIdleOnLimit) {
          throw failure('CONCURRENCY_LIMIT_REACHED', `Simulator concurrency limit (${settings.maxRunningDevices}) reached. Running: ${names || activeIds.size}. Shut down a simulator or raise the limit in plugin settings.`);
        }
        const isWatched = activeViewing || viewing;
        if (isWatched()) {
          throw failure('CONCURRENCY_LIMIT_REACHED', `Simulator concurrency limit (${settings.maxRunningDevices}) reached and a viewer is active (${names || activeIds.size}). Shut down a simulator or raise the limit in plugin settings.`);
        }
        const callerSession = sessionOf(params);
        const isProtectedByTask = id => {
          const use = tasks?.usage?.(id, callerSession, now());
          if (use?.explicitTasks > 0) return true;
          return !!(use?.activeTasks > 0 && !(use.thisTaskActive && use.activeTasks === 1));
        };
        const saved = await lifecycle.snapshot().catch(() => ({devices:{}}));
        let candidates = runningSims.filter(d => {
          const id = deviceId(d.udid);
          if (id === targetId || bootingDevices.has(id)) return false;
          if (busyKeys.has('device:' + id) || activeReads.get(id) || pendingOperation(id)) return false;
          if (isProtectedByTask(id)) return false;
          return true;
        });
        if (candidates.length >= needed) {
          if (externalUse) {
            const busyExternal = new Set((await externalUse(candidates.map(d => d.udid)).catch(() => candidates.map(d => d.udid))).map(deviceId));
            candidates = candidates.filter(d => !busyExternal.has(deviceId(d.udid)));
          } else if (await inUse().catch(() => true)) {
            candidates = [];
          }
        }
        if (candidates.length < needed) {
          throw failure('CONCURRENCY_LIMIT_REACHED', `Simulator concurrency limit (${settings.maxRunningDevices}) reached and running devices are busy, leased, externally used or watched (${names || activeIds.size}). Shut down a simulator or raise the limit in plugin settings.`);
        }
        candidates.sort((a, b) => {
          const idA = deviceId(a.udid), idB = deviceId(b.udid);
          const uA = tasks?.usage?.(idA, null, now()), uB = tasks?.usage?.(idB, null, now());
          const tsA = uA?.lastActivity || saved.devices?.[idA]?.lastUsedAt || 0;
          const tsB = uB?.lastActivity || saved.devices?.[idB]?.lastUsedAt || 0;
          if (tsA !== tsB) return tsA - tsB;
          return idA.localeCompare(idB);
        });
        for (const victim of candidates) {
          if (evicted.length >= needed) break;
          const victimId = deviceId(victim.udid);
          const victimKey = 'device:' + victimId;
          if (busyKeys.has('*') || busyKeys.has(victimKey) || activeReads.get(victimId) || pendingOperation(victimId)) continue;
          if (isWatched()) break;
          busyKeys.set(victimKey, {operation:'evict-shutdown', scope:'device', udid:victim.udid, sessionId:callerSession, startedAt:now()});
          try {
            if (isProtectedByTask(victimId)) continue;
            const externallyUsed = externalUse
              ? (await externalUse([victim.udid]).catch(() => [victim.udid])).some(u => deviceId(u) === victimId)
              : await inUse().catch(() => true);
            if (externallyUsed) continue;
            await dispatch('shutdown', {udid:victim.udid, force:true}, deadline);
            evicted.push({udid:victim.udid, name:victim.name});
          } catch (error) {
            throw Object.assign(
              failure('CONCURRENCY_LIMIT_REACHED', `Could not stop idle simulator ${victim.name} (${victim.udid}) to free a slot: ${error.message}`, evicted.length ? 'unknown' : 'not_executed'),
              ...(evicted.length ? [{evicted}] : [])
            );
          } finally {
            busyKeys.delete(victimKey);
          }
        }
        if (evicted.length < needed) {
          throw Object.assign(
            failure('CONCURRENCY_LIMIT_REACHED', `Simulator concurrency limit (${settings.maxRunningDevices}) reached and running devices are busy, leased, externally used or watched (${names || activeIds.size}). Shut down a simulator or raise the limit in plugin settings.`, evicted.length ? 'unknown' : 'not_executed'),
            ...(evicted.length ? [{evicted}] : [])
          );
        }
      }
      bootingDevices.add(targetId);
      return {evicted, admitted:true};
    };
    const gate = bootAdmissionQueue.then(runAdmit, runAdmit);
    bootAdmissionQueue = gate.catch(() => {});
    return gate;
  }
  async function exclusive(fn, key = '*', operation = {}) {
    const blocker = () => key === '*' ? busyKeys.values().next().value : busyKeys.get('*') || busyKeys.get(key);
    // Wait only before execution, at most one second and within this call's
    // budget. Never replay a mutation or queue global stop/settings commands.
    for (let attempt = 0; operation.wait && blocker() && !closing && attempt < 10; attempt++) {
      if (operation.deadline !== undefined && operation.deadline - now() <= 1100) break;
      await sleep(100);
    }
    const held = blocker();
    if (held || closing) {
      const job = held?.udid ? pendingJob(held.udid) : null;
      const busy = {operation:held?.operation || 'worker-stopping', scope:held?.scope || 'global',
        ...(held?.udid ? {udid:held.udid} : {}), ...(held?.sessionId ? {sessionId:held.sessionId} : {}),
        elapsedSeconds:held ? Math.max(0, Math.floor((now() - held.startedAt) / 1000)) : 0,
        ...(job ? {job:job.id} : {})};
      const next = job ? `Use app action=install_status udid=${busy.udid} job=${job.id}.`
        : 'Read devices for the active operation, then retry after it finishes.';
      throw Object.assign(failure('BUSY', `${busy.operation} is running ${busy.udid ? 'on device '+busy.udid : 'across devices'} (${busy.elapsedSeconds}s). This request was not executed. ${next}`), {busy});
    }
    if (operation.deadline !== undefined) commandBudget(1, operation.deadline, now);
    busyKeys.set(key, {...operation, operation:operation.operation || 'device-control', scope:key === '*' ? 'global' : 'device',
      udid:operation.udid || (key.startsWith('device:') ? key.slice(7) : undefined), startedAt:now()});
    try { return await fn(); } finally {
      // A tool may return a pollable install job; retain its existing lock until
      // the underlying write settles, including failure. Reads remain available.
      const pending = pendingOperation(key === '*' ? null : key.slice('device:'.length));
      if (pending) pending.then(() => busyKeys.delete(key), () => busyKeys.delete(key));
      else busyKeys.delete(key);
    }
  }
  // The Cindy task a call belongs to: injected session context for Agent tools,
  // or the task page's own task (main.js sets `_task` for page actions only).
  const sessionOf = params => params?.session_context?.session_id ?? params?._task;
  // Keep durable selection separate from recent multi-device activity.
  // No recent activity on a running device means unknown, never proven free.
  async function annotate(devices, session) {
    const counts = await tasks?.counts() || {};
    const mine = session ? (await tasks?.get(session))?.udid : null;
    let saved,retentionError;
    try { saved=await lifecycle.snapshot(); } catch(error) { retentionError={code:error.code,message:error.message}; }
    const plans=saved?planReclamation(devices,saved.devices,now()):[];
    return devices.map(d => {
      const id=deviceId(d.udid), held=busyKeys.get('device:'+id)||busyKeys.get('*');
      const activity=tasks?.usage?.(id,session,now()) || {activeTasks:0,thisTaskActive:false};
      const retention=d.kind==='physical'?undefined:retentionError?'unknown':saved?.devices[id]?.retention||'permanent';
      return {...d, ...(d.kind!=='physical'?{retention,...(saved?.devices[id]?{createdBy:saved.devices[id].createdBy,creationReason:saved.devices[id].creationReason,purpose:saved.devices[id].purpose,lastUsedAt:saved.devices[id].lastUsedAt,idleSince:saved.devices[id].idleSince}:{}),
        ...(plans.find(p=>deviceId(p.udid)===id)?{reclaimAt:plans.find(p=>deviceId(p.udid)===id).reclaimAt}:{}),...(retentionError?{retentionError}: {})}:{}), tasks:counts[id]||0, ...(session ? {thisTask:id===deviceId(mine)} : {}), ...activity,
        usage:held||activity.activeTasks ? 'active' : d.state==='Shutdown' ? 'idle' : 'unknown',
        ...(held ? {operation:{name:held.operation, scope:held.scope, udid:held.udid,
          elapsedSeconds:Math.max(0,Math.floor((now()-held.startedAt)/1000)), ...(pendingJob(id) ? {job:pendingJob(id).id} : {})}} : {})};
    });
  }
  const withTask = (url, session) => url.replace('#', `&task=${encodeURIComponent(session)}#`);
  // `viewer:false` is for a task page on another computer: it reads the state
  // but must not start this computer's viewer or count as someone watching here.
  async function taskState(session, locale, {viewer:wantViewer=true}={}) {
    if (!tasks || !validSession(session)) throw failure('INVALID_ARGUMENT', 'Unknown task.');
    const bound = (await tasks.get(session))?.udid;
    // An earlier read is enough to show a phone, but opening its screen needs this read to confirm it.
    // Wait for that when there is no screen yet: a list that is always slow but succeeds would
    // otherwise be found unfinished by every refresh, and the screen would never open.
    // Only ask here: existingViewerUrl hands the screen out, which keeps its server running.
    const opening = wantViewer && bound && !viewerClosed && !phoneViewerOpen(bound);
    const devices = await annotate((await dispatch('devices', {includeMemoryModes:true, [opening ? '_confirm' : '_need']:[bound]})).devices, session);
    const binding = await tasks.get(session);
    const device = binding ? devices.find(d => deviceId(d.udid) === deviceId(binding.udid)) || null : null;
    let settings;
    try { settings = await load(); } catch { settings = {enabled:false, idleMinutes:null}; }
    let viewer = null, waiting = false;
    const restarting = device?.operation?.name === 'settings_restart' || (device?.platform==='android'&&device?.operation?.name==='audio');
    if (wantViewer && device && (device.state === 'Booted' || restarting) && settings.enabled && !viewerClosed) {
      // Reuse a running viewer without taking the runtime lock, so a page refresh
      // never makes an Agent tool call fail with BUSY.
      let url = await existingViewerUrl(device.udid, locale);
      if (!url && !restarting && !device.stale) {
        try { url = (await request('open_viewer', {udid:device.udid, _locale:locale}))?.url || null; }
        catch (error) { if (error.code === 'BUSY') waiting = true; else throw error; }
      }
      if (url) viewer = {udid:device.udid, url:withTask(url, session)};
    }
    // Reuse the live stream's observed pose; no extra screen/orientation probe.
    const rotation = !wantViewer && device ? rotationOf(device.udid) : undefined;
    const selected = device && Number.isInteger(rotation) && rotation >= 0 && rotation <= 3 ? {...device, rotation} : device;
    return {ok:true, sessionId:session, device:selected, devices, settings:{...settings}, viewer, viewerClosed, busy:waiting};
  }
  // Agent tools grouped by intent → the worker's own operations.
  const ROUTES = {
    device: {create: 'create_device', retain:'retain_device', boot: 'boot', shutdown: 'shutdown', rename: 'rename_device', erase: 'erase_device', delete: 'delete_device', activity:'device_activity', release:'device_release', import_media:'import_media',audio:'audio',connect:'physical_connect',connect_status:'physical_status',disconnect:'physical_disconnect'},
    app: {install: 'app_install', install_status: 'app_install_status', info: 'app_info', launch: 'launch_app', terminate: 'app_terminate', uninstall: 'app_uninstall', open_url: 'open_url'},
    viewer: {open: 'open_viewer', close: 'close_viewer'},
  };
  // Reading a device never changes it, so it does not wait for (or block) input.
  const READ_ONLY = new Set(['describe_ui', 'wait_for', 'logs', 'app_info', 'app_install_status', 'viewer_screen', 'physical_status']);
  async function request(method, params = {}, deadline = now() + 110000) {
    // Normalize before routing, locks, lookups and binding writes. Do not mutate
    // the caller's object or bypass the existing device validation/ownership checks.
    params = {...params, ...(typeof params?.udid === 'string' ? {udid:deviceId(params.udid)} : {}),
      ...(typeof params?.targetUdid === 'string' ? {targetUdid:deviceId(params.targetUdid)} : {})};
    if (Object.hasOwn(ROUTES, method)) {
      const actual = ROUTES[method][params?.action];
      if (!actual) throw failure('INVALID_ARGUMENT', `action must be one of ${Object.keys(ROUTES[method]).join(', ')}`);
      return request(actual, params, deadline);
    }
    const reclaimRunning=()=>reclaiming||busyKeys.get('*')?.operation==='reclaim-devices';
    if(reclaimRunning() && !['devices','settings_status','manage_state','environment','resource_usage'].includes(method)){
      // A startup or hourly scan usually finishes within seconds without deleting anything. Wait
      // for it before execution (never mid-operation) instead of failing the first request after
      // a cold start. A request that overlaps an actual deletion is still rejected, never replayed.
      const startedDeletes=deleteAttempts,limit=Math.min(now()+10000,deadline===undefined?Infinity:deadline-1100);
      for(let attempt=0;reclaimRunning()&&deleteAttempts===startedDeletes&&!closing&&attempt<100&&now()<limit;attempt++)await sleep(100);
      if(reclaimRunning()||deleteAttempts!==startedDeletes)throw failure('BUSY','Device reclamation is running. Retry after it finishes.');
    }
    if (method === 'device_activity' || method === 'device_release') {
      activeReads.set(params.udid,(activeReads.get(params.udid)||0)+1);
      try {
      const session=sessionOf(params);
      if (!tasks || !validSession(session)) throw failure('INVALID_ARGUMENT','Device activity requires the calling task session context.');
      if (method==='device_activity') await assertEnabled();
      const listed=await dispatch('devices',{_confirm:[params.udid]},deadline);
      if (!confirmedDevice(listed,params.udid)) throw failure('DEVICE_NOT_OWNED','Select an exact device from devices.');
      if (method==='device_release') {tasks.release(session,params.udid);if(!tasks.usage(params.udid,session,now()).activeTasks)await lifecycle.release(params.udid);}
      else {await lifecycle.use(params.udid);tasks.activity(session,params.udid,now(),{explicit:true});touch();}
      return {ok:true,udid:params.udid,execution:'executed',...tasks.usage(params.udid,session,now()),
        note:method==='device_release'?'Task activity released; device and App keep running.':'Task activity recorded for 15 minutes. Renew during a long script; release when finished. This is not an exclusive reservation.'};
      } finally {const n=activeReads.get(params.udid)-1;if(n)activeReads.set(params.udid,n);else activeReads.delete(params.udid);}
    }
    if(method==='audio'&&params.audioEnabled===undefined)return dispatch(method,params,deadline);
    // Cancelling this device's owned setup job must remain possible while that
    // job holds its operation lock, and while plugin operation is paused.
    if (method === 'physical_disconnect') return dispatch(method, params, deadline);
    if (READ_ONLY.has(method) || (method === 'screenshot' && !params?.destination)) {
      activeReads.set(params.udid,(activeReads.get(params.udid)||0)+1);
      try {
      if (!(await load()).enabled) throw failure('RUNTIME_DISABLED', 'Device Simulator is paused. Enable simulator operation in Plugins → Device Simulator settings.');
      touch();
      if(method!=='app_install_status'&&method!=='app_info')await lifecycle.use(params.udid);
      const result=await dispatch(method, params, deadline);
      if(method==='app_info'&&result?.ok!==false)touch(); // Preserve existing shutdown timing, without extending retention.
      if (!['app_install_status','app_info'].includes(method) && result?.ok!==false) {
        tasks?.activity?.(sessionOf(params),params.udid,now());
        touch();
      }
      return result;
      } finally {const n=activeReads.get(params.udid)-1;if(n)activeReads.set(params.udid,n);else activeReads.delete(params.udid);}
    }
    // A settings refresh must not reject a user's stop/permission change.
    // Reading simulator state is safe while a command is in flight.
    if (method === 'settings_status') return status();
    if (method === 'resource_usage') return dispatch(method, params, deadline);
    if (method === 'viewer_switch') {
      return manager.start(params);
    }
    if (method === 'task_state') return taskState(params._task, params._locale);
    if (method === 'remote_task_state') return taskState(params._task, params._locale, {viewer:false});
    if (method === 'task_target') {
      const sessionId = tasks ? await tasks.latestForDevice(params.udid) : null;
      if (!sessionId) throw failure('TASK_NOT_BOUND', 'No task uses this device. Refresh the device list.');
      return {ok:true, sessionId};
    }
    if (method === 'task_bind') {
      activeReads.set(params.udid,(activeReads.get(params.udid)||0)+1);
      try {
      if (!tasks || !validSession(params._task)) throw failure('INVALID_ARGUMENT', 'Unknown task.');
      const listed = await dispatch('devices', {_confirm:[params.udid]});
      const chosen = confirmedDevice(listed, params.udid);
      if (!chosen) throw failure('INVALID_ARGUMENT', 'Unknown device. Refresh the list.');
      // The page may have offered a phone from an earlier read that has since disconnected.
      if (chosen.kind === 'physical' && !chosen.isAvailable) throw failure('DEVICE_UNAVAILABLE', 'This phone is not connected. Connect it and try again.');
      await lifecycle.use(params.udid);
      await tasks.bind(params._task, params.udid);
      if (!params._remote) viewerClosed = false;
      const result = {ok:true, execution:'executed', sessionId:params._task, boundUdid:params.udid};
      // Binding is already durable. Status/viewer failure cannot undo it or
      // make the caller believe that its previous device is still assigned.
      return await recordUpdate(result, 'taskStateError', async () => Object.assign(result, await taskState(params._task, params._locale, {viewer:!params._remote})),
        'Task binding was saved, but its status or screen could not be read. Refresh the task; do not repeat the binding.');
      } finally {const n=activeReads.get(params.udid)-1;if(n)activeReads.set(params.udid,n);else activeReads.delete(params.udid);}
    }
    if (method === 'manage_state') {
      // The management view passes the task in front (if any) so rows can say
      // which device it uses.
      const result = await status();
      const current = validSession(params._task) ? params._task : null;
      return {...result, ok:true, currentTask: current, devices: await annotate(result.devices, current)};
    }
    if (method === 'viewer_catalog') return dispatch('environment');
    if (method === 'android_setup_plan' || method === 'android_setup_status') return dispatch(method, params);
    if (method === 'device_hold') return hold();
    // Listing devices and the toolchain reads only; it never waits behind another device's operation, and works while paused.
    if (method === 'devices') {
      const result = await dispatch(method, {...params,includeMemoryModes:true});
      const devices=await annotate(result.devices, sessionOf(params));
      let history=[];try{history=(await lifecycle.snapshot()).history;}catch{}
      return {...result,devices,retentionPolicy:{idleDevicesToKeep:2,excessIdleHours:72,maxIdleDays:7},reclamationHistory:history};
    }
    if (method === 'environment') return dispatch(method, params);
    // Device operations are independent. The manager serializes only shared
    // record writes; stopping the shared viewer/settings still excludes all.
    const key = typeof params?.udid === 'string' && params.udid && !['settings_stop_all', 'settings_mute_all', 'settings_save', 'screenshot_destination', 'android_gpu_mode', 'close_viewer'].includes(method) ? `device:${params.udid}` : '*';
    return exclusive(async () => {
      // Emergency stop stays available even if settings are damaged.
      if (method === 'shutdown') return dispatch(method, params);
      if (method === 'close_viewer') {
        viewerClosed = true;
        forgetViewer();
        return dispatch(method, params);
      }
      if (method === 'settings_shutdown') return stopOne(params.udid, deadline);
      if (method === 'settings_stop_all') return stopAll('manual', deadline);
      if (method === 'settings_mute_all') {
        const result = await muteAllBooted(deadline);
        return {...await status(deadline), ...result, ok:result.errors.length === 0, execution:result.muted.length ? 'executed' : 'not_executed'};
      }
      // Managing devices never starts one, so it works while simulators are paused.
      if (method === 'reveal_screenshot') return dispatch(method, params);
      if (method === 'delete_device' || method === 'erase_device') {
        const result = await dispatch(method, params);
        if(result.outcome==='partial')return result;
        await manager.updateRecord(result, () => manager.forget(result.udid || params.udid));
        if (method === 'delete_device' && tasks) await taskUpdate(result, () => tasks.forgetDevice(params.udid));
        if (method === 'delete_device' && result.ok!==false) await recordUpdate(result,'retentionError',()=>lifecycle.forget(params.udid),'Device deleted; retention record could not be cleared.');
        // Erasing is a new operation: restart idle timing for a temporary device.
        if (method === 'erase_device' && result.ok!==false) await recordUpdate(result,'retentionError',()=>lifecycle.use(params.udid),'Device erased; retention timing could not be refreshed.');
        // The management page refreshes independently after the operation.
        // Do not start another core budget or replace a completed destructive
        // operation with an error from an optional device-list read.
        return result;
      }
      if(method==='retain_device'){
        const device=(await dispatch('devices',{_phones:false},deadline)).devices.find(d=>deviceId(d.udid)===params.udid&&d.kind!=='physical');
        if(!device)throw failure('DEVICE_NOT_OWNED','Select a simulator from devices.');
        await lifecycle.retain(params.udid);return {ok:true,udid:params.udid,retention:'permanent',execution:'executed'};
      }
      const settings = await load();
      if (method === 'screenshot_destination') {
        if (!['desktop','clipboard'].includes(params.destination)) throw failure('INVALID_ARGUMENT', 'Invalid screenshot destination.');
        await save({...settings, screenshotDestination:params.destination});
        return {ok:true, destination:params.destination, execution:'executed'};
      }
      if (method === 'android_gpu_mode') {
        if (!['auto','host','software'].includes(params.mode)) throw failure('INVALID_ARGUMENT', 'Invalid Android GPU mode.');
        await save({...settings, androidGpuMode:params.mode});
        // Apply the new choice right away so a later boot in this worker uses it.
        await applyAndroidGpuMode(params.mode);
        return {mode:params.mode, settings:{...(await load())}, ok:true, execution:'executed'};
      }
      if (method === 'settings_save') {
        if (typeof params.enabled !== 'boolean' || !IDLE_OPTIONS.includes(params.idleMinutes)) throw failure('INVALID_ARGUMENT', 'Invalid runtime settings. Refresh this page.');
        if (params.audioPolicy !== undefined && !AUDIO_POLICIES.includes(params.audioPolicy)) throw failure('INVALID_ARGUMENT', 'Invalid audio policy. Refresh this page.');
        if (params.maxRunningDevices !== undefined && !MAX_RUNNING_OPTIONS.includes(params.maxRunningDevices)) throw failure('INVALID_ARGUMENT', 'Invalid max running devices limit. Refresh this page.');
        if (params.evictIdleOnLimit !== undefined && typeof params.evictIdleOnLimit !== 'boolean') throw failure('INVALID_ARGUMENT', 'Invalid eviction setting. Refresh this page.');
        const next = {
          ...settings,
          enabled: params.enabled,
          idleMinutes: params.idleMinutes,
          ...(params.audioPolicy !== undefined ? {audioPolicy: params.audioPolicy} : {}),
          ...(params.maxRunningDevices !== undefined ? {maxRunningDevices: params.maxRunningDevices} : {}),
          ...(params.evictIdleOnLimit !== undefined ? {evictIdleOnLimit: params.evictIdleOnLimit} : {}),
        };
        // Persist the stop switch BEFORE touching devices. Partial failure must
        // not allow a new boot to undo the user's decision.
        await save(next);
        // Turning simulators off also retires the saved viewer address.
        if (!params.enabled) { const result = await stopAll('disabled', deadline); forgetViewer(); return result; }
        let muteResult;
        if (next.audioPolicy === 'always_muted') {
          try { muteResult = await muteAllBooted(deadline); }
          catch (error) { muteResult = {muted:[], androidRestartRequired:[], errors:[{code:error.code||'AUDIO_UNCONFIRMED', message:error.message}]}; }
        }
        touch();
        const current = await status();
        if (muteResult?.errors?.length) {
          return {...current, muteResult, ok:false, errorCode:'AUDIO_UNCONFIRMED', execution:'unknown'};
        }
        return {...current, ...(muteResult ? {muteResult} : {}), ok:true, execution:'executed'};
      }
      const actual = {settings_boot:'boot', settings_restart:'boot', settings_viewer:'open_viewer'}[method] || method;
      if (!settings.enabled) throw failure('RUNTIME_DISABLED', 'Device Simulator is paused. Enable simulator operation in Plugins → Device Simulator settings.');
      // Enforce global audio policy before any boot or audio mutation.
      if (actual === 'audio' && params.audioEnabled === true) {
        if (settings.audioPolicy === 'always_muted') throw failure('AUDIO_MUTED_BY_POLICY', 'Device Simulator is set to Always Mute. Change the sound policy in plugin settings before enabling audio.');
        if (settings.audioPolicy === 'manual_only' && params._agent === true) throw failure('AUDIO_MUTED_BY_POLICY', 'Simulator sound is restricted to manual control in plugin settings. AI cannot enable audio.');
      }
      if (actual === 'boot') {
        if (params.audioEnabled !== undefined && typeof params.audioEnabled !== 'boolean') {
          throw failure('INVALID_ARGUMENT', 'audioEnabled 必须为 true 或 false。');
        }
        if (params.memoryMode !== undefined && !['saving','standard','minimal'].includes(params.memoryMode)) {
          throw failure('INVALID_ARGUMENT', 'memoryMode must be saving, standard or minimal.');
        }
        if (params.audioEnabled === true) {
          if (settings.audioPolicy === 'always_muted') throw failure('AUDIO_MUTED_BY_POLICY', 'Device Simulator is set to Always Mute. Change the sound policy in plugin settings before enabling audio.');
          if (settings.audioPolicy === 'manual_only' && params._agent === true) throw failure('AUDIO_MUTED_BY_POLICY', 'Simulator sound is restricted to manual control in plugin settings. AI cannot enable audio.');
        }
        // Under always_muted, force audioEnabled=false even for warm boots.
        // Under manual_only, cold boots already default to muted; avoid muting or failing already-running devices.
        if (settings.audioPolicy === 'always_muted') {
          params = {...params, audioEnabled:false};
        }
      }
      // The saved renderer choice reaches the Android launcher here; it is a
      // plain process substitution, not a device operation.
      if (settings.androidGpuMode) await applyAndroidGpuMode(settings.androidGpuMode);
      if(actual==='create_device')return allocate(params,deadline);
      if (method === 'settings_restart' && !['saving','standard','minimal'].includes(params.memoryMode)) {
        throw failure('INVALID_ARGUMENT','Select an explicit memory mode before restarting.');
      }
      const targetId = deviceId(params.udid);
      const needsAdmission = settings.maxRunningDevices > 0 && (actual === 'boot' || (actual === 'audio' && params.restart === true && typeof params.audioEnabled === 'boolean'));
      let evicted = [], admittedBoot = false;
      if (needsAdmission) {
        const admission = await admitSlot({targetId, method, actual, params, settings, deadline});
        evicted = admission.evicted;
        admittedBoot = admission.admitted;
      } else if (method === 'settings_restart') {
        const devices = (await dispatch('devices', {}, deadline)).devices;
        const device = devices.find(d => deviceId(d.udid) === targetId);
        if (!device) throw failure('DEVICE_NOT_OWNED','Select an exact device from devices.');
        if (!/\.SimRuntime\.iOS-/.test(device.runtime || '')) throw failure('UNSUPPORTED_MEMORY_MODE','Memory modes are only supported for iOS simulators.');
      }
      // A command can mutate a device and then fail (e.g. bootstatus timeout).
      // Re-arm cleanup before dispatch, even when no success result follows.
      let result;
      try {
        if (method === 'settings_restart') {
          // Keep the existing per-device lock and reserved concurrency slot across both steps.
          const stopped = await stopOne(params.udid, deadline);
          if (!stopped.ok) return evicted.length ? {...stopped, evicted} : stopped;
        }
        touch();
        await lifecycle.use(params.udid);
        const dispatchParams = actual === 'launch_app' && settings.audioPolicy === 'always_muted' ? {...params, _enforceMute:true} : params;
        result = await dispatch(actual, dispatchParams, deadline);
      } catch (error) {
        if (evicted.length && error && typeof error === 'object') {
          error.evicted = evicted;
          if (error.execution === 'not_executed') error.execution = 'unknown';
        }
        throw error;
      } finally {
        if (admittedBoot) bootingDevices.delete(targetId);
      }
      if (evicted.length && result && typeof result === 'object') result.evicted = evicted;
      if (actual === 'app_uninstall') await manager.updateRecord(result, () => manager.forget(result.udid || params.udid, params.bundleId));
      if (actual === 'boot' || actual === 'open_viewer' || (actual === 'launch_app' && result?.viewer?.ready)) viewerClosed = false;
      if(actual==='launch_app'&&result?.appLaunched!==false)await manager.updateRecord(result, () => manager.remember(params.udid,params.bundleId));
      // Starting, opening or launching on a device from a task gives that task the device.
      if (tasks && validSession(sessionOf(params)) && ['boot','open_viewer','launch_app'].includes(actual) && result?.ok !== false && result?.appLaunched!==false) {
        await taskUpdate(result, () => tasks.bind(sessionOf(params), params.udid));
      }
      if (result?.ok!==false) tasks?.activity?.(sessionOf(params),params.udid,now());
      touch();
      return result;
    }, key, {operation:method,udid:params.udid,sessionId:sessionOf(params),deadline,wait:key!=='*'});
  }
  const protectedDevice=d=>!!activeReads.get(deviceId(d.udid))||!!pendingOperation(deviceId(d.udid))||!!tasks?.usage?.(d.udid,null,now()).activeTasks;
  async function allocate(params,deadline){
    // Origin is set by main.js for Agent calls, never inferred from a task name.
    const agent=params._agent===true;
    if(agent&&(typeof params.purpose!=='string'||!params.purpose.trim()||params.purpose.length>500))throw failure('INVALID_ARGUMENT','Provide purpose for this device request. Existing matching idle devices are reused; isolationReason is required for a separate clean environment.');
    if(params.isolationReason!==undefined&&(typeof params.isolationReason!=='string'||!params.isolationReason.trim()||params.isolationReason.length>500))throw failure('INVALID_ARGUMENT','Provide a non-empty isolationReason (at most 500 characters).');
    await lifecycle.snapshot(); // Fail before creation if provenance cannot be persisted.
    if(agent){
      const listed=await dispatch('devices',{_phones:false},deadline),saved=await lifecycle.snapshot();
      if(listed.platformErrors?.some(e=>e.platform!=='physical'))throw failure('DEVICE_LIST_INCOMPLETE','Cannot safely allocate with an incomplete simulator list.');
      const session=sessionOf(params);
      if(!params.isolationReason){
        const candidates=listed.devices.filter(d=>{
          if(d.kind==='physical'||d.isAvailable===false||!['Shutdown','Booted'].includes(d.state)||d.runtime!==params.runtime||d.deviceType!==params.deviceType)return false;
          const id=deviceId(d.udid),use=tasks?.usage?.(id,session,now());
          if(activeReads.has(id)||pendingOperation(id))return false;
          return (use?.thisTaskActive&&use.activeTasks===1)||
            (d.state==='Shutdown'&&!use?.activeTasks&&!(saved.devices[id]?.leaseUntil>now()));
        });
        const mine=await tasks?.get(session);
        candidates.sort((a,b)=>Number(deviceId(b.udid)===deviceId(mine?.udid))-Number(deviceId(a.udid)===deviceId(mine?.udid)));
        for(const d of candidates){
          await lifecycle.use(d.udid);
          // Another task may have registered use while we waited. Re-check synchronously with the commit.
          const use=tasks?.usage?.(d.udid,session,now());
          if(use?.activeTasks&&!(use.thisTaskActive&&use.activeTasks===1))continue;
          tasks?.activity?.(session,d.udid,now());
          return {ok:true,udid:d.udid,name:d.name,runtime:d.runtime,deviceType:d.deviceType,reused:true,retention:saved.devices[deviceId(d.udid)]?.retention||'permanent',execution:'executed',note:'Existing device reused without erasing its Apps or data.'};
        }
      }
    }
    // Reuse even an overdue matching device before considering deletion.
    if(agent)await collect(deadline);
    const result=await dispatch('create_device',params,deadline);
    if(result.udid&&result.ok!==false){
      await recordUpdate(result,'retentionError',()=>lifecycle.register(result.udid,{temporary:agent,purpose:params.purpose,isolationReason:params.isolationReason}),'Device created, but retention could not be saved. It is protected as permanent until repaired; do not repeat creation.');
      result.retention=result.retentionError?'permanent':agent?'temporary':'permanent';result.reused=false;
      tasks?.activity?.(sessionOf(params),result.udid,now());
    }
    return result;
  }
  // Caller owns the global operation lock. Observe first; re-check immediately
  // before each delete. No timer or caller can race allocation/boot against GC.
  async function collect(deadline=now()+110000){
    reclaiming=true;
    try {
      const listed=await dispatch('devices',{_phones:false},deadline);
      if(listed.platformErrors?.some(e=>e.platform!=='physical'))return;
      const visible=viewing();
      await lifecycle.observe(listed.devices,d=>visible||protectedDevice(d));
      if(visible||activeReads.size||await inUse().catch(()=>true))return;
      const saved=await lifecycle.snapshot();
      const plan=planReclamation(listed.devices,saved.devices,now()).filter(p=>p.reclaimAt<=now());
      for(const entry of plan){
        if(deadline-now()<5000)break;
        const current=await dispatch('devices',{_phones:false},deadline);
        if(current.platformErrors?.some(e=>e.platform!=='physical'))break;
        const d=current.devices.find(d=>deviceId(d.udid)===deviceId(entry.udid));
        if(!d||d.kind==='physical'||d.state!=='Shutdown'||protectedDevice(d)||viewing())continue;
        if(await inUse().catch(()=>true))break;
        let result;
        deleteAttempts++;
        try { result=await dispatch('delete_device',{udid:d.udid},deadline); }
        catch(error){await lifecycle.record({...entry,outcome:'failed',errorCode:error.code||'DELETE_FAILED',execution:error.execution||'unknown'});continue;}
        if(result.ok===false||result.outcome==='partial'){
          await lifecycle.record({...entry,outcome:'failed',execution:result.execution||'unknown',errorCode:result.errorCode||result.deviceError?.code||'DELETE_INCOMPLETE'});continue;
        }
        // Deletion already succeeded. A bookkeeping failure cannot turn it into
        // a failed native operation or justify replaying the deletion.
        await recordUpdate(result,'retentionError',()=>lifecycle.forget(d.udid),'Device deleted; retention record could not be cleared.');
        await manager.updateRecord(result,()=>manager.forget(d.udid));
        if(tasks)await taskUpdate(result,()=>tasks.forgetDevice(d.udid));
        await lifecycle.record({...entry,outcome:'deleted',execution:'executed',
          ...(result.retentionError?{retentionError:result.retentionError}:{}),
          ...(result.appContextError?{appContextError:result.appContextError}:{}),
          ...(result.taskBindingError?{taskBindingError:result.taskBindingError}:{})});
      }
    } finally {reclaiming=false;}
  }
  async function checkReclamation(){
    if(busyKeys.size||closing||activeReads.size)return;
    return exclusive(async()=>{if((await load()).enabled)return collect();},'*',{operation:'reclaim-devices'});
  }
  // Returns once no device is running and no viewer window is open (or at the
  // hold limit). A window can start a device itself, so it counts too. Never
  // renews use.
  async function hold() {
    const deadline = now() + holdMs;
    for (;;) {
      let running = false;
      try { running = viewing() || (await dispatch('devices')).devices.some(d => d.kind === 'physical' ? d.control?.ready || d.control?.state==='running' : d.state !== 'Shutdown'); } catch {}
      if (!running || closing) return {running:false};
      if (now() >= deadline) return {running:true};
      await sleep(Math.min(holdPollMs, deadline - now()));
    }
  }
  async function checkIdle() {
    if (busyKeys.size || closing || idleHandled) return;
    if (idleRetryAt && now() < idleRetryAt) return;
    return exclusive(async () => {
      const settings = await load();
      if (settings.enabled && (!settings.idleMinutes || now() - lastActivity < settings.idleMinutes * 60000)) return;
      // Someone is still watching, holds an explicit activity lease, or runs an external tool: start a new idle period.
      const explicitLease = tasks?.hasExplicitActivity ? tasks.hasExplicitActivity(now()) : tasks?.hasActivity?.(now());
      if (settings.enabled && (viewing() || explicitLease || await inUse().catch(() => true))) { touch(); return; }
      const reason = !settings.enabled ? 'disabled' : idleFailures > 0 ? 'idle-retry' : 'idle';
      const result = await stopAll(reason);
      if (result.ok) {
        idleHandled = true;
        idleFailures = 0;
        idleRetryAt = 0;
      } else {
        // Retry incomplete shutdown with backoff and force escalation, capped to avoid spinning forever.
        idleFailures++;
        if (idleFailures >= IDLE_MAX_RETRIES) idleHandled = true;
        else idleRetryAt = now() + IDLE_RETRY_MS;
      }
      return result;
    });
  }
  async function audioPolicy() {
    try { return (await load()).audioPolicy; } catch { return 'always_muted'; }
  }
  return {request, status, checkIdle, checkReclamation, touch, exclusive, currentApp:manager.currentApp, assertEnabled, audioPolicy,
    async close() { closing = true; return stopAll('worker-exit'); }};
}
module.exports = {createRuntime};
