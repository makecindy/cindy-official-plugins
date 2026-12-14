const { test } = require('node:test');
const assert = require('node:assert/strict');
require('../../cindy-hooks/poller.js');

const local = { deviceId: 'machine', deviceName: 'Local', available: true, local: true };
const remote = { deviceId: 'remote', deviceName: 'Remote', available: true, local: false };
const page = (ids, nextCursor = null) => ({
  ok: true, sessions: ids.map(id => ({ id, status: 'active', title: 'Allowed title' })),
  nextCursor, hasMore: !!nextCursor
});
const group = data => ({ ok: true, groups: [{ deviceId: 'remote', ...data }] });
const runtime = (id, phase = 'running') => ({
  ok: true, session_id: id, phase, turn_generation: 4, current_action_summary: 'never forward'
});
function harness(handler) {
  const samples = [], views = [], calls = [];
  const ctx = { now: 0, selected: null };
  const poller = new HookPoller({
    call: async (name, args) => { calls.push([name, args]); return handler(name, args, ctx); },
    onSample: (id, sample) => samples.push([id, sample]),
    onList: (list, status) => views.push({ list, status }),
    getState: id => samples.findLast(([task]) => task === id)?.[1].state ?? 'unknown',
    getSelected: () => ctx.selected, getInterval: () => 15000, now: () => ctx.now
  });
  return { ctx, poller, samples, views, calls };
}

test('Per-device cursor advances while busy and selected tasks receive priority within a fixed budget', async () => {
  const { ctx, poller, samples, views, calls } = harness((name, args) => {
    if (name === 'list_history_devices') return { ok: true, devices: [local, remote] };
    if (name === 'list_sessions') {
      assert.equal(args.limit, 3);
      const start = Number(args.cursor || 0);
      const prefix = args.device === 'local' ? '' : 'remote::';
      const data = page([1, 2, 3].map(i => prefix + (start + i)), String(start + 3));
      return args.device === 'local' ? data : group(data);
    }
    return runtime(args.session_id);
  });
  ctx.selected = 'remote::selected';
  for (let i = 0; i < 14; i++) {
    const start = calls.length;
    await poller.refresh();
    const tick = calls.slice(start);
    assert.ok(tick.length <= 7);
    assert.equal(tick.find(([name]) => name === 'get_session_runtime')[1].session_id, ctx.selected);
  }
  assert.ok(samples.some(([id]) => id === 'remote::17'));
  assert.ok(samples.some(([id]) => id === '17'));
  assert.ok(samples.every(([, snapshot]) => Object.keys(snapshot).sort().join() === 'state,turnId'));
  assert.ok(views.at(-1).list.every(row => Object.keys(row).sort().join() === 'device,id,title'));
});

test('Overlapping refreshes share one run and an event invalidates its pending result; stop suppresses the view', async () => {
  let enter, resolve;
  const started = new Promise(r => { enter = r; });
  const blocked = new Promise(r => { resolve = r; });
  const { poller, samples, views } = harness((name) => {
    if (name === 'list_history_devices') return { ok: true, devices: [local] };
    if (name === 'list_sessions') return page(['A']);
    enter();
    return blocked;
  });
  const pending = poller.refresh();
  await started;
  assert.equal(poller.refresh(), pending);
  poller.invalidate('A');
  resolve(runtime('A'));
  await pending;
  assert.deepEqual(samples, []);
  poller.stop();
  await poller.refresh();
  assert.equal(views.length, 1);
});

test('An old peer cannot receive another runtime request before backoff; other devices continue', async () => {
  let attempts = 0;
  const { ctx, poller, samples, views } = harness((name, args) => {
    if (name === 'list_history_devices') return { ok: true, devices: [remote, local] };
    if (name === 'list_sessions') return args.device === 'local' ? page(['A']) : group(page(['remote::B']));
    if (args.session_id === 'A') return runtime('A');
    attempts++;
    return attempts === 1 ? { ok: false, errorCode: 'REMOTE_UNSUPPORTED' } : runtime('remote::B', 'completed');
  });
  ctx.selected = 'remote::B';
  await poller.refresh();
  assert.equal(attempts, 1);
  assert.deepEqual(samples[0][1], { state: 'unknown', turnId: null });
  assert.match(views[0].status, /REMOTE_UNSUPPORTED/);
  ctx.now = 14999;
  await poller.refresh();
  assert.equal(attempts, 1);
  assert.ok(samples.some(([id,s]) => id === 'A' && s.state === 'running'));
  ctx.now++;
  await poller.refresh();
  assert.equal(attempts, 2);
  assert.ok(samples.some(([id,s]) => id === 'remote::B' && s.state === 'completed'));
});

test('Offline inventory retracts previously observed state and excludes its cached options', async () => {
  const { ctx, poller, samples, views } = harness((name,args) => {
    if (name === 'list_history_devices') return { ok:true, devices:[{...remote, available: ctx.now === 0}] };
    if (name === 'list_sessions') return group(page(['remote::B']));
    return runtime(args.session_id);
  });
  await poller.refresh();
  ctx.now = 60000;
  await poller.refresh();
  assert.deepEqual(samples.at(-1), ['remote::B', {state:'unknown', turnId:null}]);
  assert.deepEqual(views.at(-1).list, []);
});

for (const [reason, retirement, phase, live] of [
  ['archived', { status: 'archived' }, 'running', {}],
  ['hidden', { hiddenAt: 1234 }, 'waiting_authorization', { phase: 'needs-interaction', interaction_kind: 'permission' }]
]) {
  test(`A remote task that becomes ${reason} withdraws its last known sample once, then leaves polling`, async () => {
    const id = 'remote::task';
    let retired = false;
    const { poller, samples, views, calls } = harness((name, args) => {
      if (name === 'list_history_devices') return { ok: true, devices: [remote] };
      if (name === 'list_sessions') {
        const data = page([id, 'remote::unknown']);
        if (retired) {
          data.sessions.push({ id: 'remote::never-seen' });
          for (const item of data.sessions) Object.assign(item, { status: 'active' }, retirement);
        }
        return group(data);
      }
      if (args.session_id !== id) return { ok: false, errorCode: 'NOT_FOUND' };
      return { ...runtime(id), ...live };
    });
    await poller.refresh();
    assert.deepEqual(samples[0], [id, { state: phase, turnId: '4' }]);
    retired = true;
    await poller.refresh();
    assert.deepEqual(samples.at(-1), [id, { state: 'unknown', turnId: null }]);
    assert.deepEqual(views.at(-1).list, []);
    const callCount = calls.length;
    await poller.refresh();
    assert.equal(calls.slice(callCount).some(([name]) => name === 'get_session_runtime'), false);
    assert.deepEqual(samples.filter(([, value]) => value.state === 'unknown').map(([task]) => task),
      ['remote::unknown', id]);
  });
}

test('Retirement preserves an outstanding withdrawal after a peer reconnects', async () => {
  const ids = Array.from({ length: 9 }, (_, index) => `remote::${index + 1}`);
  let offset = 0;
  const { ctx, poller, samples } = harness((name, args) => {
    if (name === 'list_history_devices') return { ok: true, devices: [{ ...remote, available: ctx.now !== 60000 }] };
    if (name === 'list_sessions') {
      if (ctx.now === 0) {
        const data = page(ids.slice(offset, offset + 3));
        offset += 3;
        return group(data);
      }
      return group({ ok: true, sessions: ids.slice(6).map(id => ({ id, status: 'archived' })) });
    }
    return runtime(args.session_id, 'completed');
  });
  for (let i = 0; i < 3; i++) await poller.refresh();
  ctx.now = 60000;
  await poller.refresh();
  ctx.now = 120000;
  await poller.refresh();
  await poller.refresh();
  assert.deepEqual(samples.filter(([, sample]) => sample.state === 'unknown').map(([id]) => id), ids);
});

test('A hidden foreground task stays withdrawn until the directory shows it active again', async () => {
  const id = 'remote::selected';
  let hidden = true;
  const { ctx, poller, calls, samples } = harness((name, args) => {
    if (name === 'list_history_devices') return { ok: true, devices: [remote] };
    if (name === 'list_sessions') {
      const data = page([id]);
      if (hidden) data.sessions[0].hiddenAt = 1234;
      return group(data);
    }
    return runtime(args.session_id);
  });
  ctx.selected = id;
  await poller.refresh();
  assert.deepEqual(samples.map(([, sample]) => sample.state), ['running', 'unknown']);
  const callCount = calls.length;
  await poller.refresh();
  assert.deepEqual(calls.slice(callCount).map(([name]) => name), ['list_sessions']);
  hidden = false;
  await poller.refresh();
  assert.deepEqual(samples.map(([, sample]) => sample.state), ['running', 'unknown', 'running']);
});

test('The directory can retire a previously selected task before it ever appeared on an active page', async () => {
  const id = 'remote::former-selection';
  let archived = false;
  const { ctx, poller, samples } = harness((name, args) => {
    if (name === 'list_history_devices') return { ok: true, devices: [remote] };
    if (name === 'list_sessions') return group({ ok: true, sessions: archived ? [{ id, status: 'archived' }] : [] });
    return runtime(args.session_id, 'completed');
  });
  ctx.selected = id;
  await poller.refresh();
  ctx.selected = null;
  archived = true;
  await poller.refresh();
  await poller.refresh();
  assert.deepEqual(samples.map(([, sample]) => sample.state), ['completed', 'unknown']);
});

test('Unverified task identity, missing turn identity and unspecific waiting never manufacture precise phases', async () => {
  const { poller, samples } = harness((name,args) => {
    if (name === 'list_history_devices') return { ok: true, devices: [local] };
    if (name === 'list_sessions') return page(['A', 'B', 'C']);
    if (args.session_id === 'A') return runtime('wrong', 'completed');
    if (args.session_id === 'B') return { ...runtime('B', 'completed'), turn_generation:null };
    return runtime('C', 'needs-interaction');
  });
  await poller.refresh();
  assert.deepEqual(samples.map(([,s]) => s), [
    {state:'unknown',turnId:null}, {state:'unknown',turnId:null}, {state:'unknown',turnId:null,coarseWaitTurn:'4'}
  ]);
});

test('Desktop 0.1.160 live runtime returns fixed action labels only for precise wait reasons', async () => {
  let reply;
  const { poller, samples } = harness((name,args) => {
    if (name === 'list_history_devices') return { ok: true, devices: [remote] };
    if (name === 'list_sessions') return group(page(['remote::S']));
    return { ok: true, session_id: args.session_id, active: true, record_status: 'active',
      phase: 'needs-interaction', source: 'live', turn_generation: null,
      started_at: '2026-12-07T16:15:35.011Z', attention: true, ...reply };
  });
  for (const [fields, expected] of [
    [{current_action_summary:'等待权限确认'}, 'waiting_authorization'],
    [{current_action_summary:'等待用户回答'}, 'waiting_answer'],
    [{current_action_summary:'等待计划确认'}, 'unknown'],
    [{current_action_summary:'正在处理：等待用户回答'}, 'unknown'],
    [{current_action_summary:'等待用户回答 '}, 'unknown'],
    [{current_action_summary:'等待用户回答', phase:'running'}, 'running'],
    [{current_action_summary:'等待权限确认', source:'fallback'}, 'unknown'],
    [{current_action_summary:'等待权限确认', interaction_kind:'plan_review'}, 'unknown'],
    [{current_action_summary:'', interaction_kind:'ask_user_question'}, 'waiting_answer']
  ]) {
    reply = fields;
    await poller.refresh();
    const [id, snapshot] = samples.at(-1);
    assert.equal(id, 'remote::S');
    assert.equal(snapshot.state, expected);
    assert.equal(snapshot.turnId, expected === 'unknown' ? null : '2026-12-07T16:15:35.011Z');
    assert.ok(!Object.hasOwn(snapshot, 'current_action_summary'));
  }
});
