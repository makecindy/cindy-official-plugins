import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const main = readFileSync(new URL('../cindy-herdr/main.js', import.meta.url), 'utf8');
function host() {
  const calls = [], sent = [], listeners = [], timers = [];
  let now = Date.now();
  const fixture = { granted: true, automation: true };
  const change = { machine: 'dev', machineLabel: 'Build', session: 'suite', workspace_id: 'w1',
    workspaceLabel: 'Project', agentLabel: 'Agent', terminal_id: 'T', kind: 'blocked',
    text: 'private-screen-fixture', title: 'private-title-fixture' };
  const box = vm.createContext({
    BroadcastChannel: class { addEventListener() {} postMessage() {} },
    fetch: async () => ({ ok: true, json: async () => ({ herdrSubscribed: false, herdrScheduleId: 'LOCAL', herdrRemoteScheduleId: 'S1' }) }),
    Date: class extends Date { static now() { return now; } },
    setTimeout: (fn, delay) => { const t = {fn: () => { now += delay; return fn(); },delay}; timers.push(t); return t; },
    clearTimeout: () => {},
    cindy: {
      onHostMessage: fn => listeners.push(fn),
      request: async () => ({context:{locale:'en'}}),
      send: async msg => sent.push(msg),
      node: { request: async ({method,params}) => {
        calls.push({method,params});
        const rs = method === 'herdr/watch-wake' ? { authorized: fixture.granted && fixture.automation }
          : method === 'herdr/watch-receipt' ? { automation: fixture.automation, changes: fixture.granted ? [change] : [] }
          : {};
        return {ok:true,result:rs};
      } },
      host: { call: async (_tool, method) => {
        calls.push({method});
        const data = method === 'schedule_get' ? { id:'S1', manual:true, status:'active', prompt:fixture.prompt } : {};
        return {content:[{type:'text',text:JSON.stringify({ok:true,data})}]};
      } }
    }
  });
  vm.runInContext(main,box);
  fixture.prompt = vm.runInContext("AUTOMATION_PROMPT_DEFAULT + '\\n\\n' + AUTOMATION_MARK",box);
  async function event(receipt) {
    for (const listener of listeners) await listener({ type:'event', name:'node-notification', method:'herdr/remote-change', params:{receipt} });
  }
  return {calls,sent,timers,fixture,event,box};
}
test('remote host notification includes only bounded approved metadata, wakes an existing read-only schedule', async () => {
  const h = host();
  await h.event('e1');
  assert.equal(h.sent.filter(x => x.type === 'notify').length, 1);
  assert.match(h.sent.find(x=>x.type==='notify').text, /Build.*Project.*Agent/);
  assert.doesNotMatch(JSON.stringify(h.sent), /private-/);
  assert.ok(h.sent.some(x=>x.type==='badge'));
  assert.deepEqual(h.calls.filter(x=>x.method.startsWith('schedule_')).map(x=>x.method), ['schedule_get','schedule_run_now']);
  assert.ok(!h.calls.some(x=>/send|compose|tmux|automation_setup/.test(x.method)));
  await h.event('e2');
  assert.equal(h.calls.filter(x=>x.method==='schedule_run_now').length, 1);
  h.fixture.granted=false;
  await h.timers.at(-1).fn();
  assert.equal(h.calls.filter(x=>x.method==='schedule_run_now').length, 1);
  await h.event('revoked');
  assert.equal(h.sent.filter(x=>x.type==='notify').length, 2);
});
test('remote events never create a schedule or dispatch custom local-control automations', async () => {
  for (const mode of ['custom','no_grant','notifications_only']) {
    const h=host();
    if(mode==='custom') h.fixture.prompt='custom local write instruction';
    if(mode==='no_grant') h.fixture.granted=false;
    if(mode==='notifications_only') h.fixture.automation=false;
    await h.event('e');
    assert.ok(!h.calls.some(x=>['schedule_run_now','schedule_create','schedule_update','schedule_delete'].includes(x.method)));
    assert.equal(h.sent.some(x=>x.type==='notify'),mode!=='no_grant');
  }
});
test('local panel mutations reject new qualified remote identities at the main boundary', async () => {
  const h=host();
  for (const action of ['send','focus','close','prompt','tmux_send','setup_automation']) {
    await assert.rejects(h.box.handlePanelRequest({action,machineId:'one',pane_id:'w1:p1',text:'test'}));
    await assert.rejects(h.box.handlePanelRequest({action,params:{binding:'stale'}}));
  }
  assert.ok(!h.calls.some(x=>/herdr\/request|tmux\/send/.test(x.method)));
});
test('panel translates only known read-only actions and preserves all selector components', async () => {
  const h = host();
  h.box.cindy.node.request = async ({ method, params }) => {
    h.calls.push({ method, params });
    return { ok:true, result: { machine: params.machine, session:params.session,binding:params.binding,snapshot:{},truncated:false } };
  };
  const id = {machineId:'A',sessionId:'session',binding:'binding'};
  const snap=await h.box.handlePanelRequest({action:'machineRefresh', ...id, watchedOnly:true});
  assert.equal(snap.machine,'A'); assert.equal(snap.binding,id.binding);
  const cached=await h.box.handlePanelRequest({action:'machineCached', ...id});
  assert.equal(cached.binding,id.binding);
  assert.equal(h.calls.at(-1).method,'herdr/watch-cache');
  const r=await h.box.handlePanelRequest({action:'machineReadPane', ...id, paneId:'p1',terminalId:'t1',text:'not-sent'});
  assert.equal(r.machine,'A');
  const last=h.calls.at(-1);
  assert.equal(last.method,'herdr/watch-read');
  assert.equal(last.params.terminal_id,'t1');
  assert.equal(last.params.session,'session');
  assert.ok(!('text' in last.params));
});

test('worker bridge entry requires a separate current grant and an auth failure stops snapshot fallback', async t => {
  // Use the actual worker dispatch/poller and injected read-only transports.
  // Neither OpenSSH nor a user profile is opened by this test.
  const { createRequire } = await import('node:module');
  const { EventEmitter } = await import('node:events');
  const url = new URL('../cindy-herdr/node/worker.cjs', import.meta.url);
  const real = createRequire(url);
  const { MachineError } = real('./remote-cli.cjs');
  const input=new EventEmitter(), proc=new EventEmitter(), pending=new Map();
  const profile={id:'test',session:'suite',binding:'B',enabled:true,target:'fixture.example.test',label:'Fake'};
  const identity={machine:'test',session:'suite',binding:'B'};
  let bridge, invalidated, reads=0, serial=0, now=Date.now(), huge=false;
  class Clock extends Date { static now() { return now; } }
  const reconciles=[], stops=[];
  proc.stdout = {write: line => { const msg=JSON.parse(line); pending.get(msg.id)?.(msg); }};
  const fakeCli = {
    boundProfile: async p => {
      if (p.machine!==identity.machine || p.binding!==identity.binding || p.session!==identity.session) throw new MachineError('MACHINE_NOT_FOUND');
      return profile;
    },
    machines:async()=>({machines:[profile]}),
    snapshot:async(params, options)=>{
      assert.equal(options.bound,true); assert.deepEqual({machine:params.machine,session:params.session,binding:params.binding}, identity);
      reads++; return {...identity,truncated:false,snapshot:{workspaces:[{workspace_id:'w1',label:huge ? 'A'.repeat(129*1024) : 'demo'}],
        tabs:[], agents:[],panes:[{pane_id:'w1:p1',terminal_id:'T',agent_status:'working',cwd:'/private-path',terminal_title:'private-title',text:'private-screen'}]}};
    },
    read:async()=>{throw Error('unexpected remote screen request');},
    close(){}
  };
  const modules = {
    './remote-bridge.cjs':{bridgeAvailable:()=>true,createRemoteBridges: hooks => {
      bridge=hooks;
      return {reconcile:(...a)=>reconciles.push(a),stop:id=>stops.push(id),close(){}};
    }},
    './remote-cli.cjs':{MachineError,createRemoteCli:(_timeout,onInvalidated)=>{invalidated=onInvalidated;return fakeCli;}},
    'node:readline':{createInterface:()=>input}
  };
  vm.runInNewContext(readFileSync(url,'utf8'), {require: key=> modules[key] || real(key),
    process:proc, setTimeout,clearTimeout, Date:Clock, AbortController, Buffer});
  t.after(()=>input.emit('close'));
  function rpc(method, params) {
    const id=++serial;
    return new Promise(resolve=>{pending.set(id,msg=>{pending.delete(id);resolve(msg);});input.emit('line',JSON.stringify({id,method,params}));});
  }
  const set = async patch => {
    const { revision } = (await rpc('herdr/watch-profiles',{})).result.machines[0].watch;
    const response = await rpc('herdr/watch-set',{...identity,revision,...(Object.keys(patch).length ? patch : {enabled:true})});
    assert.equal(response.error,undefined);
    return response;
  };
  const refresh = (watchedOnly = false) => rpc('herdr/watch-snapshot',{...identity,watchedOnly});
  const cache = () => rpc('herdr/watch-cache',identity);
  assert.equal((await cache()).result,null);
  const manual = (await refresh()).result;
  assert.ok(manual.version > 0);
  assert.equal((await cache()).result,null); // manual inspection alone never grants background cache
  await set({});
  const watched = (await refresh()).result;
  assert.equal(reconciles.length,0);
  const beforeCache = reads;
  const found = (await cache()).result;
  assert.equal(reads,beforeCache);
  assert.equal(found.version,watched.version);
  assert.ok(found.version>manual.version);
  assert.equal(found.capturedAt,now);
  assert.equal(found.snapshot.panes[0].agent_status,'working');
  assert.doesNotMatch(JSON.stringify(found), /private-/);
  const catalog = await rpc('herdr/watch-profiles',{});
  assert.equal(catalog.result.machines[0].watch.snapshotVersion,found.version);
  assert.equal((await rpc('herdr/watch-cache',{...identity,binding:'other'})).error.message,'MACHINE_NOT_FOUND');
  now+=300_001;
  assert.equal((await cache()).result,null);
  huge=true;
  await refresh();
  assert.equal((await cache()).result,null); // capped per machine
  huge=false;
  await set({realtime:true}); await refresh(); assert.equal(reconciles.length,1);
  assert.deepEqual(reconciles[0].slice(0,3),['test','suite','B']);
  assert.equal((await bridge.resolveProfile('test','suite','wrong')),null);
  bridge.onStatus('test','suite','B','polling','MACHINE_HOST_KEY');
  const n=reads;
  assert.equal((await refresh(true)).error.message,'MACHINE_HOST_KEY');
  assert.equal(reads,n);
  assert.equal((await refresh(false)).result.binding,'B'); assert.ok(reads>n);
  invalidated('test');  // catalog detected delete/rebind
  assert.equal((await cache()).result,null);
  assert.equal(await bridge.resolveProfile('test','suite','B'),null);
  await set({});
  await refresh();
  assert.ok((await cache()).result.version>found.version);
  await set({enabled:false});
  assert.equal((await cache()).result,null);
  assert.equal(await bridge.resolveProfile('test','suite','B'),null);
  assert.ok(stops.includes('test'));
});

test('remote setup preserves the current local schedule, local preference and independent wakeups', async () => {
  const h=host();
  let kv={herdrScheduleId:'L',herdrSubscribed:false};
  h.box.fetch=async (_,req)=>{
    if (req?.method==='PUT') kv=JSON.parse(req.body);
    return {ok:true,json:async()=>({...kv})};
  };
  const jobs={L:{id:'L',name:'Local',manual:true,prompt:'custom'}},runs=[];
  h.box.cindy.host.call=async (_,method,params)=>{
    let data={};
    if(method==='schedule_create'){
      assert.ok(!jobs.R);
      data=jobs.R={...params,id:'R'};
    } else if(method==='schedule_get') data=jobs[params.id];
    else if(method==='schedule_run_now') runs.push(params.id);
    else assert.fail(method);
    return {content:[{type:'text',text:JSON.stringify({ok:true,data})}]};
  };
  const setup=vm.runInContext('tools.herdr_automation_setup',h.box);
  await h.event('without-remote-task');
  assert.deepEqual(runs,[]);
  await assert.rejects(setup({name:'Test'}));
  await assert.rejects(setup({scope:'remote',prompt:'custom'}));
  for(let i=0;i<2;i++) assert.equal((await setup({scope:'remote',name:'Test'})).schedule_id,'R');
  assert.deepEqual(kv,{herdrScheduleId:'L',herdrSubscribed:false,herdrRemoteScheduleId:'R'});
  assert.ok(!h.calls.some(x=>x.method==='herdr/subscribe'));
  await h.box.triggerAutomation();
  await h.event('new-change');
  await h.timers.at(-1).fn();
  assert.deepEqual(runs,['L','R']);
});
