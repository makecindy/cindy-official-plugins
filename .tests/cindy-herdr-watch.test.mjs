import assert from 'node:assert/strict';
import test from 'node:test';
import { createRemoteWatch } from '../cindy-herdr/node/remote-watch.cjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
const failure = code => Object.assign(new Error('diagnostics must stay private'), { code });
const grant = (machine = 'dev', binding = 'grant-' + machine, session = 'default') =>
  ({ machine, session, binding, label: 'Server ' + machine, enabled: true });
const agent = (state, seq, completion, overrides = {}) => ({
  terminal_id: 'term-1', pane_id: 'w1:p1', tab_id: 'w1:t1', workspace_id: 'w1', agent: 'codex',
  name: 'Reviewer', agent_status: state, state_change_seq: seq, completion_seq: completion,
  terminal_title: 'SECRET-SCREEN', cwd: '/SECRET', ...overrides
});
const snap = (agents, options = {}) => ({ machine: 'dev', session: 'default', truncated: false,
  snapshot: { workspaces: [{ workspace_id: 'w1', label: 'Project' }], agents }, ...options });

function fixture() {
  let time = 1000, next = 0, implementation = p => snap([], { machine: p.machine, session: p.session });
  const timers = new Map(), calls = [], batches = [];
  const manager = createRemoteWatch({
    snapshot(p, opts) { calls.push([p, opts]); return implementation(p, opts); },
    onChanges(b) { batches.push(b); },
    now: () => time, setTimer(fn, n) { timers.set(++next, { fn, when: time + n }); return next; },
    clearTimer: i => timers.delete(i)
  });
  async function advance(n) {
    const until = time + n;
    for (;;) {
      const job = [...timers.entries()].sort((a,b) => a[1].when - b[1].when)[0];
      if (!job || job[1].when > until) break;
      timers.delete(job[0]); time = job[1].when;
      job[1].fn(); await tick();
    }
    time = until;
  }
  async function observe(rows, options = {}) {
    implementation = () => snap(rows, options);
    return manager.refresh(options.machine || 'dev');
  }
  return { manager, timers, batches, calls, now: () => time, advance, observe,
    use(fn) { implementation = fn; }, kinds: () => batches.flatMap(b => b.changes.map(c => c.kind)),
    delay: (machine = 'dev') => manager.status(machine).nextPollAt - time };
}

test('watch never polls without explicit exact remote binding; initial enable schedules one silent baseline', async () => {
  const f = fixture(), m = f.manager;
  assert.equal((await m.refresh('dev')).enabled, false);
  m.hint('dev'); await f.advance(360_000);
  assert.equal(f.calls.length, 0);
  for (const bad of [{...grant(), machine:'local'}, {...grant(), binding:''}, {...grant(), enabled:'true'}])
    assert.throws(() => m.set(bad), { code: 'MACHINE_TARGET_INVALID' });
  f.use(() => snap([agent('blocked', 12)]));
  m.set(grant()); m.set(grant()); assert.equal(f.calls.length, 0);
  await f.advance(0); assert.equal(f.calls.length, 1);
  assert.deepEqual(f.calls[0][0], {machine:'dev',session:'default',binding:'grant-dev'});
  assert.deepEqual(f.kinds(), []); assert.equal(m.status('dev').state, 'online');
  await f.observe([agent('blocked', 12)]); assert.deepEqual(f.kinds(), []);
  m.close(); assert.equal(f.timers.size, 0);
});

test('blocked repeats require a new transition; done survives read acknowledgements; no invented history', async () => {
  const f = fixture(); f.manager.set(grant());
  await f.observe([agent('working', 1)]);
  await f.observe([agent('blocked', 2)]);
  await f.observe([agent('blocked', 2)]);
  await f.observe([agent('blocked', 7)]); // one proven current block, not all four intervening seqs
  await f.observe([agent('working', 8)]);
  await f.observe([agent('idle', 10, 10)]); // completion seen by another client
  await f.observe([agent('done', 10, 10)]);
  await f.observe([agent('idle', 10, 10)]);
  await f.observe([agent('done', 16, 16)]);
  await f.observe([agent('idle', 16, 16)]);
  await f.observe([agent('idle', 18)]); // startup/restored conversation, no completion proof
  await f.observe([agent('idle', 20, 15)]); // stale unrelated token
  assert.deepEqual(f.kinds(), ['blocked','blocked','done','done']);
  const b = f.batches[0], c = b.changes[0];
  assert.equal(c.terminal_id, 'term-1'); assert.equal(c.workspaceLabel,'Project'); assert.equal(c.agentLabel,'Reviewer');
  assert.equal(b.machineLabel,'Server dev'); assert.equal(b.binding,'grant-dev');
  assert.doesNotMatch(JSON.stringify(f.batches), /SECRET/); f.manager.close();
});

test('legacy/missing fields degrade conservatively; never join agents lacking terminal identity by pane', async () => {
  const f = fixture(); f.manager.set(grant());
  await f.observe([agent('working')]); await f.observe([agent('blocked')]); await f.observe([agent('blocked')]);
  await f.observe([agent('idle')]); await f.observe([agent('working')]); await f.observe([agent('done')]);
  await f.observe([agent('idle')]); await f.observe([agent('blocked', undefined, undefined, { terminal_id:null })]);
  assert.deepEqual(f.kinds(), ['blocked','done']);
  f.manager.close();
});

test('machine-wide rollback rebaselines before delivering; replacements, missing terminals and full removals start silent', async () => {
  const f = fixture(); f.manager.set(grant());
  const two = (a,b) => [a, {...b, terminal_id:'term-2', pane_id:'w1:p2'}];
  await f.observe(two(agent('working',12), agent('blocked',20)));
  await f.observe(two(agent('blocked',14), agent('working',1))); // second row rolled back
  await f.observe(two(agent('blocked',14), agent('working',1)));
  assert.deepEqual(f.kinds(), []);
  await f.observe([agent('done',15,15,{terminal_id:'replacement',revision:200})]);
  await f.observe([agent('blocked',17,undefined,{terminal_id:'replacement',revision:2})]); // observable restart
  await f.observe([]); await f.observe([agent('blocked',30,undefined,{terminal_id:'replacement'})]);
  assert.deepEqual(f.kinds(), []);
  await f.observe([agent('blocked',32,undefined,{terminal_id:'replacement'})]);
  assert.deepEqual(f.kinds(), ['blocked']); f.manager.close();
});

test('truncated snapshots do not remove baseline and do not repeat previously delivered changes', async () => {
  const f = fixture(); f.manager.set(grant());
  await f.observe([agent('working',1)]); await f.observe([], {truncated:true});
  await f.observe([agent('done',3,3)]); await f.observe([], {truncated:true});
  await f.observe([agent('idle',3,3)]);
  assert.deepEqual(f.kinds(), ['done']); f.manager.close();
});

test('summaries are bounded, one batch per poll; omitted events advance baseline too', async () => {
  const f = fixture(); f.manager.set(grant());
  const rows = (state, seq) => Array.from({length:60}, (_, i) => agent(state,seq,undefined,{
    terminal_id:'t'+i,pane_id:'w1:p'+i,name:'\x1b[31mSECRET',agent:'codex'
  }));
  await f.observe(rows('working',1)); await f.observe(rows('blocked',2)); await f.observe(rows('blocked',2));
  assert.equal(f.batches.length,1); const b = f.batches[0];
  assert.equal(b.changes.length,32); assert.equal(b.omitted,28); assert.equal(b.truncated,true);
  assert.equal(b.changes[0].agentLabel,'codex'); assert.doesNotMatch(JSON.stringify(b), /SECRET/); f.manager.close();
});

test('each machine acts independently for identical pane and terminal IDs, including a stalled read', async () => {
  const f = fixture(), m = f.manager; m.set(grant()); m.set(grant('build'));
  await Promise.all(['dev','build'].map(machine => {
    f.use(p => snap([agent('working',1)],{machine:p.machine}));
    return m.refresh(machine);
  }));
  let resolveDev;
  f.use(p => p.machine === 'dev' ? new Promise(r=>{resolveDev=r;}) : snap([agent('blocked',2)], {machine:'build'}));
  const slow=m.refresh('dev'); await m.refresh('build');
  assert.equal(m.status('dev').inFlight,true); assert.deepEqual(f.batches.map(b=>b.machine),['build']);
  resolveDev(snap([agent('blocked',2)])); await slow;
  assert.deepEqual(f.batches.map(b=>b.machine),['build','dev']); m.close();
});

test('non-overlap, foreground/background/idle cadence and minimum 5× observed duration', async () => {
  const f = fixture(), m=f.manager; m.set({...grant(),foreground:true});
  await f.observe([agent('working',1)]); assert.equal(f.delay(),5_000);
  m.set({...grant(),foreground:false}); assert.equal(f.delay(),15_000);
  m.set({...grant(),foreground:true});
  let release; f.use(()=>new Promise(r=>{release=r;})); await f.advance(5_000);
  const a=m.refresh('dev'), b=m.refresh('dev'); assert.equal(a,b);
  await f.advance(8_000); assert.equal(f.calls.length,2);
  release(snap([agent('working',2)])); await a; assert.equal(f.delay(),40_000);
  await f.observe([agent('idle',3)]); assert.equal(f.delay(),60_000);
  m.close();
});

test('repeated offline backs off up to five minutes; recovery retains baseline and posts only confirmed current change', async () => {
  const f=fixture(),m=f.manager; m.set(grant()); await f.observe([agent('working',10)]);
  f.use(()=>{throw failure('MACHINE_OFFLINE');});
  for (const delay of [15_000,30_000,60_000,120_000,240_000,300_000,300_000]) {
    const r=await m.refresh('dev'); assert.equal(r.state,'offline'); assert.equal(f.delay(),delay);
    m.hint('dev'); assert.equal(f.delay(),delay);
  }
  await f.observe([agent('idle',21,21)]); await f.observe([agent('idle',21,21)]);
  assert.deepEqual(f.kinds(),['done']); m.close();
});

for (const [code,state] of [['MACHINE_AUTH_REQUIRED','auth_required'], ['MACHINE_HOST_KEY','host_key']]) {
  test(code+' stops polling/stream hints; only an explicit retry resumes', async () => {
    const f=fixture(),m=f.manager; m.set(grant());
    f.use(()=>{throw failure(code);}); assert.equal((await m.refresh('dev')).state,state);
    m.set(grant()); m.hint('dev'); await f.advance(500_000);
    assert.equal(f.calls.length,1); assert.equal(m.status('dev').nextPollAt,null);
    await f.observe([agent('working',2)]); assert.equal(m.status('dev').state,'online');
    m.pause('dev',code); assert.equal(m.status('dev').state,state); assert.equal(f.timers.size,0); m.close();
  });
}

test('timeout aborts transport, clears watchdog and ignores late response', async () => {
  const f=fixture(),m=f.manager; m.set(grant()); await f.observe([agent('working',1)]);
  let release; f.use(()=>new Promise(r=>{release=r;}));
  const waiting=m.refresh('dev'); await tick(); await f.advance(30_000);
  const q=await waiting; assert.equal(q.state,'timeout'); assert.equal(f.calls[1][1].signal.aborted,true);
  assert.equal(f.delay(),150_000); release(snap([agent('done',2,2)])); await tick();
  assert.deepEqual(f.kinds(),[]); assert.equal(q.lastSuccessAt,1000); m.close(); assert.equal(f.timers.size,0);
});

test('revocation, rebind, invalid catalog and shutdown ignore late reads and release timers', async () => {
  const f=fixture(),m=f.manager; m.set(grant()); await f.observe([agent('working',1)]);
  let release; f.use(()=>new Promise(r=>{release=r;}));
  const flight=m.refresh('dev'); await tick();
  m.remove('dev'); assert.equal(f.calls.at(-1)[1].signal.aborted,true);
  m.set(grant('dev','new','other')); release(snap([agent('done',2,2)])); await flight;
  assert.equal(m.status('dev').session,'other'); assert.deepEqual(f.kinds(),[]);
  await f.observe([agent('blocked',2)],{session:'other',binding:'new'});
  await f.observe([agent('done',4,4)],{session:'other',binding:'stale'});
  assert.equal(m.status('dev').enabled,false); assert.equal(f.timers.size,0);
  for (const code of ['MACHINE_NOT_FOUND','MACHINE_BINDING_CHANGED']) {
    m.set(grant()); f.use(()=>{throw failure(code);}); assert.equal((await m.refresh('dev')).enabled,false);
  }
  m.set(grant()); f.use(()=>new Promise(()=>{})); const last=m.refresh('dev'); await tick();
  m.close(); await last; assert.deepEqual(m.status(),[]); assert.equal(f.timers.size,0);
  assert.equal(m.set(grant()).enabled,false);
});

test('stream bursts only hint/reconcile, respect observed cost and do not lose a hint racing a snapshot', async () => {
  const f=fixture(),m=f.manager; m.set(grant()); await f.observe([agent('working',1)]);
  let release; f.use(()=>new Promise(r=>{release=r;}));
  for(let i=0;i<100;i++) m.hint('dev');
  assert.equal(f.delay(),1000); await f.advance(1000); await f.advance(2000);
  for(let i=0;i<100;i++) m.hint('dev'); assert.equal(f.calls.length,2);
  const q=m.refresh('dev'); release(snap([agent('blocked',2)])); await q;
  assert.equal(f.delay(),10_000); f.use(()=>snap([agent('blocked',2)]));
  await f.advance(10_000); assert.deepEqual(f.kinds(),['blocked']); assert.equal(f.calls.length,3); m.close();
});

test('healthy stream keeps only quiet low-frequency polls, fallback shares checkpoint and cannot resume an auth stop', async () => {
  const f=fixture(),m=f.manager; m.set({...grant(),foreground:true});
  await f.observe([agent('working',3)]); assert.equal(f.delay(),5_000);
  m.streaming('dev',true); assert.equal(f.delay(),60_000);
  f.use(()=>snap([agent('blocked',4)])); m.hint('dev'); await f.advance(1000);
  assert.deepEqual(f.kinds(),['blocked']); assert.equal(f.delay(),60_000);
  await f.observe([agent('working',5)]); m.streaming('dev',false); assert.equal(f.delay(),5_000);
  await f.observe([agent('done',6,6)]); m.streaming('dev',true);
  await f.observe([agent('idle',6,6)]); assert.deepEqual(f.kinds(),['blocked','done']);
  m.pause('dev','MACHINE_HOST_KEY'); m.streaming('dev',false); m.hint('dev');
  assert.equal(m.status('dev').nextPollAt,null); m.close();
});
