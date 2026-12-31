import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../cindy-gitlab/main.js', import.meta.url), 'utf8');
const url = 'https://git.team.test/group/sub/repo/-/merge_requests/2';

function runtime(draft = false, followModel = null, nativeScheduler = true, onCreateSchedule = null, withModelPickerOrOpts = false) {
  const extraOpts = typeof withModelPickerOrOpts === 'object' && withModelPickerOrOpts ? withModelPickerOrOpts : {};
  const withModelPicker = withModelPickerOrOpts === true || Boolean(extraOpts.pickModel);
  let handler, card, result, call = 0, channel = null;
  const files = new Map(), schedules = new Map(), requests = [], merges = [], createAttempts = [], updateAttempts = [];
  const failures = new Set(), handoffs = [], acks = [];
  const viewer = { id: 19 };
  let mergeOutcome = 'merged';
  let settingsReadable = true;
  const mr = { iid: 2, title: 'Fix rendering', state: 'opened', draft, target_branch: 'main', source_branch: 'fix' };
  const extraMrs = extraOpts.mrs ?? null;
  let kv = { prCard: { autoFollow: true, autoRename: true, autoArchive: true, followModel } };
  const VALID_AGENTS = new Set(['codex', 'claude-code', 'pi', 'acp']);
  const VALID_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
  runInNewContext(source, {
    BroadcastChannel: class {
      constructor() { channel = this; this.posted = []; }
      postMessage(msg) { this.posted.push(msg); }
    },
    setTimeout, clearTimeout, URL, encodeURIComponent,
    async fetch(path, init) {
      if (path === '/connections') return { json: async () => [{ key: 'gitlab_conn', connections: [
        { host: 'other.team.test', id: 'other', isDefault: true }, { host: 'git.team.test', id: 'team' },
      ] }] };
      if (String(path).startsWith('/agent-models')) {
        const device = new URL(path, 'http://plugin').searchParams.get('agent_device_id');
        const models = typeof extraOpts.agentModels === 'function' ? extraOpts.agentModels(device) : (extraOpts.agentModels ?? []);
        return {
          ok: true,
          json: async () => ({
            ok: true,
            models,
            ...(device
              ? { agentDeviceId: device }
              : {
                  locations: extraOpts.agentLocations ?? [],
                  ...(extraOpts.agentModelGroups ? { modelGroups: extraOpts.agentModelGroups } : {}),
                }),
          }),
        };
      }
      assert.equal(path, '/kv');
      if (!settingsReadable) return { ok: false, status: 503 };
      if (init?.method === 'PUT') kv = JSON.parse(init.body);
      return { ok: true, json: async () => kv };
    },
    cindy: {
      onHostMessage(fn) { handler = fn; },
      ...(withModelPicker ? { pickModel: extraOpts.pickModel ?? (async () => ({ ok: false, errorCode: 'CANCELLED' })) } : {}),
      request: async () => ({ ok: true, context: { locale: 'en' } }),
      async fetch(req) {
        requests.push(req.url);
        if (req.url === 'https://git.team.test/api/v4/user') {
          return { ok: true, status: 200, body: JSON.stringify(viewer) };
        }
        if (req.method === 'PUT' && req.url.endsWith('/merge')) {
          assert.equal(req.url, 'https://git.team.test/api/v4/projects/group%2Fsub%2Frepo/merge_requests/2/merge');
          merges.push(JSON.parse(req.body));
          if (mergeOutcome === 'unknown') return { ok: false, message: 'connection lost' };
          if (mergeOutcome === 'conflict') return { ok: true, status: 409, body: '{}' };
          mr.state = 'merged';
          return { ok: true, status: 200, body: JSON.stringify(mr) };
        }
        if (req.method === 'POST' && req.url.endsWith('/merge_requests/2/notes')) {
          assert.deepEqual(JSON.parse(req.body), { body: '/ready' });
          mr.draft = false;
          return { ok: true, status: 201, body: '{}' };
        }
        if (extraMrs) {
          const match = /\/merge_requests\/(\d+)$/.exec(req.url);
          if (match && extraMrs[Number(match[1])]) {
            return { ok: true, status: 200, body: JSON.stringify(extraMrs[Number(match[1])]) };
          }
        }
        assert.equal(req.url, 'https://git.team.test/api/v4/projects/group%2Fsub%2Frepo/merge_requests/2');
        return { ok: true, status: 200, body: JSON.stringify(mr) };
      },
      async send(m) {
        if (m.type === 'card-action-ack') acks.push([m.clickId, m.status]);
        if (m.type === 'tool-result') result = m;
        if (m.type === 'card-update') {
          if (failures.has('card-update-receipt')) return { ok: false };
          if (failures.has('card-update-throw')) throw new Error('card refused');
          card = m;
        }
        if (m.type === 'fs-request') {
          if (m.op === 'list') return { ok: true, entries: [...files.keys()].map((path, mtime) => ({ path, mtime })) };
          if (m.op === 'read') return files.has(m.path)
            ? { ok: true, content: files.get(m.path) }
            : { ok: false, errorCode: 'NOT_FOUND' };
          if (m.op === 'write') files.set(m.path, m.content);
          if (m.op === 'delete') files.delete(m.path);
        }
        return { ok: true };
      },
      agent: { async run(message) { handoffs.push(message); return { ok: true }; } },
      host: nativeScheduler ? { async call(server, tool, args) {
        assert.equal(server, 'cindy_scheduler');
        if (failures.delete(tool)) throw new Error(tool + ' unavailable');
        let data;
        if (tool === 'schedule_list') data = [...schedules.values()];
        else if (tool === 'schedule_create') {
          createAttempts.push({ ...args });
          if (onCreateSchedule) {
            const rejected = onCreateSchedule(args);
            if (rejected) return { isError: true, content: [{ type: 'text', text: JSON.stringify(rejected) }] };
          }
          if (!extraOpts.allowMultipleSchedules) assert.equal(schedules.size, 0);
          let id = 'schedule';
          if (schedules.has(id)) {
            let n = 2;
            while (schedules.has(`schedule-${n}`)) n++;
            id = `schedule-${n}`;
          }
          data = { ...args, id, status: 'active' }; schedules.set(data.id, data);
        } else if (tool === 'schedule_update') {
          updateAttempts.push(JSON.parse(JSON.stringify(args)));
          if (extraOpts.onUpdateSchedule) {
            const rejected = extraOpts.onUpdateSchedule(args);
            if (rejected) return { isError: true, content: [{ type: 'text', text: JSON.stringify(rejected) }] };
          }
          const row = schedules.get(args.id);
          if (!row) throw new Error('Schedule not found: ' + args.id);
          if (args.agentKind !== undefined && !VALID_AGENTS.has(args.agentKind)) {
            return { isError: true, content: [{ type: 'text', text: JSON.stringify({ ok: false, errorCode: 'INVALID_ARGS', message: 'Invalid enum value agentKind' }) }] };
          }
          if (args.modelAgentKind !== undefined && args.modelAgentKind !== null && !VALID_AGENTS.has(args.modelAgentKind)) {
            return { isError: true, content: [{ type: 'text', text: JSON.stringify({ ok: false, errorCode: 'INVALID_ARGS', message: 'Invalid enum value modelAgentKind' }) }] };
          }
          if (args.effort !== undefined && args.effort !== null && !VALID_EFFORTS.has(args.effort)) {
            return { isError: true, content: [{ type: 'text', text: JSON.stringify({ ok: false, errorCode: 'INVALID_ARGS', message: 'Invalid enum value effort' }) }] };
          }
          if (args.modelGroup !== undefined && args.modelGroup !== null && (typeof args.modelGroup !== 'string' || !args.modelGroup || args.modelGroup.length > 64)) {
            return { isError: true, content: [{ type: 'text', text: JSON.stringify({ ok: false, errorCode: 'INVALID_ARGS', message: 'Invalid modelGroup' }) }] };
          }
          const next = { ...row };
          for (const [key, value] of Object.entries(args)) {
            if (key === 'device' || key === 'id') continue;
            if (value === null && ['model', 'providerId', 'effort', 'modelAgentKind', 'modelAgentDeviceId', 'modelGroup'].includes(key)) {
              delete next[key];
            } else {
              next[key] = value;
            }
          }
          schedules.set(args.id, next);
          data = { ...next };
        } else if (tool === 'schedule_get') data = schedules.get(args.id) ?? null;
        else if (tool === 'schedule_delete') { schedules.delete(args.id); data = true; }
        else throw new Error(tool);
        return { content: [{ type: 'text', text: JSON.stringify({ ok: true, data }) }] };
      } } : undefined,
    },
  });
  return {
    files, schedules, mr, viewer, requests, failures, merges, handoffs, createAttempts, updateAttempts, acks,
    get channel() { return channel; },
    setMergeOutcome(value) { mergeOutcome = value; },
    getKv: () => kv,
    lastCard: () => card,
    setSettingsReadable(value) { settingsReadable = value; },
    async show(args, session = 's1') {
      result = null;
      await handler({ type: 'tool-call', tool: 'mr_card', callId: 'c' + ++call,
        args: { session_context: { session_id: session }, ...args } });
      assert.equal(result?.ok, true, result?.message);
      return { ...result.result, html: card.html, anchor: card.callId };
    },
    async tool(tool, args = {}) {
      result = null;
      await handler({ type: 'tool-call', tool, callId: 'c' + ++call, args });
      return JSON.parse(JSON.stringify(result));
    },
    async click(callId, actionId, extra = {}) {
      await handler({ type: 'event', name: 'card-action', sessionId: 's1', callId, actionId, userActionToken: 'click', ...extra });
    },
  };
}

function mergeableMrRuntime() {
  const workspace = runtime();
  Object.assign(workspace.mr, { id: 82, sha: 'a'.repeat(40), detailed_merge_status: 'mergeable',
    user: { can_merge: true }, squash: true });
  return workspace;
}

test('the MR merge button appears only when GitLab explicitly permits the current account to merge', async () => {
  const workspace = mergeableMrRuntime();
  workspace.mr.user.can_merge = false;
  const view = await workspace.show({ mr: url });
  const button = /data-ghost-action="pr:merge"/;
  assert.doesNotMatch(view.html, button);
  workspace.mr.user.can_merge = true;
  assert.match((await workspace.show({ card_id: view.card_id })).html, button);
  for (const changes of [
    { detailed_merge_status: 'not_approved' }, { detailed_merge_status: 'checking' },
    { draft: true }, { has_conflicts: true }, { state: 'closed' }, { user: {} },
  ]) {
    const original = Object.fromEntries(Object.keys(changes).map((key) => [key, workspace.mr[key]]));
    Object.assign(workspace.mr, changes);
    assert.doesNotMatch((await workspace.show({ card_id: view.card_id })).html, button);
    Object.assign(workspace.mr, original);
  }
  assert.equal(workspace.merges.length, 0);
});

test('the MR merge confirmation sends the checked head to the exact instance and ends follow-up', async () => {
  const workspace = mergeableMrRuntime();
  const view = await workspace.show({ mr: url, published: true });
  assert.equal(workspace.schedules.size, 1);
  await workspace.click(view.anchor, 'pr:merge');
  const confirmation = workspace.lastCard().html;
  assert.match(confirmation, /data-ghost-action="pr:merge-confirm:1" aria-label="Confirm merge"/);
  assert.match(confirmation, /Merge commit aaaaaaaaaaaa into main\? · Squash and merge/);
  assert.equal(workspace.merges.length, 0);
  await workspace.click(view.anchor, 'pr:merge-confirm:1', { userActionToken: undefined });
  assert.equal(workspace.merges.length, 0);
  await Promise.all([workspace.click(view.anchor, 'pr:merge-confirm:1'), workspace.click(view.anchor, 'pr:merge-confirm:1')]);
  assert.deepEqual(workspace.merges, [{ sha: workspace.mr.sha }]);
  assert.equal(workspace.schedules.size, 0);
  assert.match(workspace.lastCard().html, /data-ghost-task-archive-state="merged"/);
  assert.doesNotMatch(workspace.lastCard().html, /data-ghost-action="pr:merge/);
});

test('the MR merge confirmation does not merge a different commit or an ineligible MR', async () => {
  for (const change of [
    (workspace) => { workspace.mr.sha = 'b'.repeat(40); },
    (workspace) => { workspace.mr.detailed_merge_status = 'not_approved'; },
    (workspace) => { workspace.mr.user.can_merge = false; },
    (workspace) => { workspace.viewer.id = 21; },
  ]) {
    const workspace = mergeableMrRuntime();
    const view = await workspace.show({ mr: url });
    await workspace.click(view.anchor, 'pr:merge');
    change(workspace);
    await workspace.click(view.anchor, 'pr:merge-confirm:1');
    assert.equal(workspace.merges.length, 0);
    assert.match(workspace.lastCard().html, /Merge not sent/);
  }
});

test('confirming a merge after the MR becomes a draft stops its follow-up without merging', async () => {
  const workspace = mergeableMrRuntime();
  const view = await workspace.show({ mr: url, published: true });
  assert.equal(workspace.schedules.size, 1);
  await workspace.click(view.anchor, 'pr:merge');
  workspace.mr.draft = true;
  await workspace.click(view.anchor, 'pr:merge-confirm:1');
  assert.equal(workspace.merges.length, 0);
  assert.equal(workspace.schedules.size, 0);
  assert.match(workspace.lastCard().html, /data-ghost-action="pr:ready"/);
});

test('the MR merge card does not repeat writes when the result is unknown', async () => {
  const workspace = mergeableMrRuntime();
  const view = await workspace.show({ mr: url });
  workspace.setMergeOutcome('unknown');
  await workspace.click(view.anchor, 'pr:merge');
  await workspace.click(view.anchor, 'pr:merge-confirm:1');
  assert.match(workspace.lastCard().html, /Could not confirm the merge result/);
  assert.doesNotMatch(workspace.lastCard().html, /data-ghost-action="pr:merge"/);
  await workspace.click(view.anchor, 'pr:merge-recheck');
  assert.equal(workspace.merges.length, 1);
  workspace.mr.state = 'merged';
  await workspace.click(view.anchor, 'pr:merge-recheck');
  assert.match(workspace.lastCard().html, /data-ghost-task-archive-state="merged"/);
  assert.equal(workspace.merges.length, 1);
});

test('published MR uses its host and original card, claims one follow-up, stops on verified merge', async () => {
  const r = runtime();
  const ask = await r.show({ project_path: 'group/sub/repo', instance: 'team', head: 'fix' });
  assert.equal(ask.stage, 'ask');
  const open = await r.show({ card_id: ask.card_id, mr: url, published: true });
  assert.equal(open.follow_state, 'active', open.note);
  assert.match(open.todo.join(' '), /!2/);
  assert.ok(open.html.includes('data-ghost-pr-status="' + url + '"'));
  assert.ok(open.html.includes('data-ghost-task-archive-auto'));
  assert.equal(r.schedules.get('schedule').prTrigger.url, url);
  assert.equal((await r.show({ mr: url }, 's2')).disposition, 'existing_task');
  r.mr.state = 'merged';
  const ended = await r.show({ card_id: ask.card_id, renamed: true });
  assert.equal(ended.stage, 'merged');
  assert.equal(r.schedules.size, 0);
});

test('opening an existing MR only displays it; explicit start and stop operate the task schedule', async () => {
  const r = runtime();
  const view = await r.show({ mr: url });
  assert.equal(view.todo, undefined);
  assert.equal(r.schedules.size, 0);
  await r.click(view.card_id, 'pr:follow');
  assert.equal(r.schedules.size, 1);
  await r.click(view.card_id, 'pr:stop');
  assert.equal(r.schedules.size, 0);
});

test('publishing a draft with auto-follow enabled does not start a schedule', async () => {
  const r = runtime(true);
  const view = await r.show({ mr: url, published: true });
  assert.equal(view.stage, 'draft');
  assert.equal(r.schedules.size, 0);
});

test('marking a published draft ready starts one schedule with the model configured on the card', async () => {
  const r = runtime(true, { route: { agentKind: 'codex', model: 'example-model', providerId: 'example-provider',
    effort: 'high', fastMode: false }, label: 'Example' });
  const view = await r.show({ mr: url, published: true });
  await r.click(view.card_id, 'pr:ready');
  assert.equal(r.mr.draft, false);
  assert.equal(r.schedules.get('schedule')?.model, 'example-model');
  assert.equal(r.schedules.get('schedule')?.effort, 'high');
  assert.equal(r.schedules.get('schedule')?.targetSessionId, 's1');
});

for (const nativeScheduler of [false, true]) {
  test('mark ready auto-follows even if published with following: false, and stays stopped after user stop (scheduler: ' + nativeScheduler + ')', async () => {
    const r = runtime(true, null, nativeScheduler);
    const view = await r.show({ mr: url, published: true, following: false });
    await r.click(view.anchor, 'pr:ready');
    assert.equal(r.mr.draft, false);
    assert.equal(r.schedules.size, nativeScheduler ? 1 : 0);
    assert.equal(r.handoffs.length, nativeScheduler ? 0 : 1);

    if (nativeScheduler) {
      await r.click(view.anchor, 'pr:stop');
      assert.equal(r.schedules.size, 0);
      r.mr.draft = true;
      await r.show({ card_id: view.card_id });
      r.mr.draft = false;
      const refreshed = await r.show({ card_id: view.card_id });
      assert.equal(refreshed.follow_state, 'stopped');
      assert.equal(r.schedules.size, 0);
      r.mr.draft = true;
      await r.show({ card_id: view.card_id });
      await r.click(view.anchor, 'pr:ready');
      assert.equal(r.mr.draft, false);
      assert.equal(r.schedules.size, 0);
    } else {
      await r.show({ card_id: view.card_id, renamed: true, following: true });
      await r.show({ card_id: view.card_id, following: false });
      r.mr.draft = true;
      await r.show({ card_id: view.card_id });
      r.mr.draft = false;
      const refreshed = await r.show({ card_id: view.card_id });
      assert.equal(refreshed.todo, undefined);
    }
  });
}

test('a draft published here auto-follows when refreshed as ready, while a viewed draft stays manual', async () => {
  for (const published of [true, false]) {
    const r = runtime(true);
    const view = await r.show({ mr: url, ...(published ? { published: true } : {}) });
    assert.equal(r.schedules.size, 0);
    r.mr.draft = false;
    const ready = await r.show({ card_id: view.card_id, following: false });
    assert.equal(r.schedules.size, published ? 1 : 0, `published=${published}`);
    assert.equal(ready.follow_state, published ? 'active' : undefined);
  }
});

test('a follow click rechecks a previously opened MR that has since become a draft', async () => {
  const r = runtime();
  const view = await r.show({ mr: url });
  r.mr.draft = true;
  await r.click(view.card_id, 'pr:follow');
  assert.equal(r.schedules.size, 0);
});

test('reusing a publish card to view an existing MR leaves automatic actions idle', async () => {
  const r = runtime();
  const ask = await r.show({ project_path: 'group/sub/repo', instance: 'team', head: 'fix' });
  for (const args of [{ card_id: ask.card_id, mr: url }, { card_id: ask.card_id }]) {
    const view = await r.show(args);
    assert.equal(view.card_id, ask.card_id);
    assert.equal(view.todo, undefined);
    assert.equal(view.follow_state, undefined);
    assert.equal(r.schedules.size, 0);
  }
});

for (const passFollowingFalse of [false, true]) {
  test('publication auto-follow survives settings failure even when following: false is passed (followingFalse: ' + passFollowingFalse + ')', async () => {
    const r = runtime();
    const ask = await r.show({ project_path: 'group/sub/repo', instance: 'team', head: 'fix' });
    const args = { card_id: ask.card_id, mr: url, published: true };
    r.setSettingsReadable(false);
    const published = await r.show(passFollowingFalse ? { ...args, following: false } : args);
    assert.equal(published.todo, undefined);
    assert.equal(r.schedules.size, 0);
    await r.show(args);
    r.setSettingsReadable(true);
    const recovered = await r.show({ card_id: ask.card_id });
    assert.equal(recovered.follow_state, 'active');
    assert.equal(recovered.todo?.length, 1);
    assert.equal(r.schedules.size, 1);
    const refreshed = await r.show({ card_id: ask.card_id, renamed: true });
    assert.equal(refreshed.todo, undefined);
    assert.equal(r.schedules.size, 1);
  });
}

for (const end of ['merged', 'closed', 'draft']) {
  test('a ' + end + ' MR cleans up its created but unverified schedule', async () => {
    const r = runtime();
    r.failures.add('schedule_get');
    const open = await r.show({ mr: url, published: true });
    assert.equal(open.follow_state, 'unverified');
    assert.equal(r.schedules.size, 1);

    if (end === 'draft') r.mr.draft = true;
    else r.mr.state = end;
    const owned = r.schedules.get('schedule');
    r.schedules.set('other-card', { ...owned, id: 'other-card', prompt: 'MR card: other-card' });

    r.failures.add('schedule_delete');
    const pending = await r.show({ card_id: open.card_id });
    assert.equal(pending.stage, end);
    assert.equal(pending.follow_state, 'unverified');
    assert.equal(r.schedules.size, 2);

    const ended = await r.show({ card_id: open.card_id });
    assert.equal(ended.stage, end);
    assert.equal(ended.follow_state, 'stopped');
    assert.deepEqual([...r.schedules.keys()], ['other-card']);
  });
}


test('card pruning preserves the current anchor of an active MR and drops its superseded anchor', async () => {
  const r = runtime();
  const open = await r.show({ mr: url, published: true });
  const previous = await r.show({ card_id: open.card_id, to_latest: true });
  const visible = await r.show({ card_id: open.card_id, to_latest: true });
  assert.notEqual(visible.anchor, previous.anchor);
  assert.equal(r.schedules.size, 1);

  for (let i = 0; i < 201; i++) {
    await r.show({ project_path: 'group/sub/repo', instance: 'team', head: 'other-' + i });
  }

  assert.equal(r.files.has('mr-cards/' + previous.anchor + '.json'), false);
  await r.click(visible.anchor, 'pr:stop');
  assert.equal(r.schedules.size, 0);
});

test('plugin-engine (acp) follow models survive card validation and reach auto-follow scheduling', async () => {
  const route = {
    agentKind: 'acp',
    providerId: 'acp-plugin:antigravity:agy',
    model: 'gemini-4-neon',
    effort: 'high',
    fastMode: false,
  };
  const r = runtime(true, { route, label: 'Gemini 4 Neon · Antigravity' });
  const view = await r.show({ mr: url, published: true });
  await r.click(view.card_id, 'pr:ready');
  assert.equal(r.mr.draft, false);
  assert.equal(r.schedules.get('schedule')?.modelAgentKind, 'acp');
  assert.equal(r.schedules.get('schedule')?.providerId, 'acp-plugin:antigravity:agy');
  assert.equal(r.schedules.get('schedule')?.model, 'gemini-4-neon');
  assert.equal(r.schedules.get('schedule')?.effort, 'high');
  assert.equal(r.schedules.get('schedule')?.fastMode, false);
  assert.equal(r.schedules.get('schedule')?.targetSessionId, 's1');
  assert.doesNotMatch(r.lastCard().html, /follow-up started with this task/);
});

test('malformed plugin-engine (acp) routes are dropped by card validation', async () => {
  for (const badRoute of [
    { agentKind: 'acp', providerId: 'not-a-plugin-prefix', model: 'gemini-4-neon', effort: 'high', fastMode: false },
    { agentKind: 'acp', providerId: 'acp-plugin:', model: 'gemini-4-neon', effort: 'high', fastMode: false },
    { agentKind: 'acp', providerId: 'acp-plugin:antigravity:agy', model: 'gemini-4-neon', effort: 'high', fastMode: true },
  ]) {
    const r = runtime(false, { route: badRoute, label: 'Invalid ACP' });
    const view = await r.show({ mr: url, published: true });
    assert.equal(view.follow_state, 'active');
    assert.equal(r.schedules.get('schedule')?.modelAgentKind, undefined);
    assert.equal(r.schedules.get('schedule')?.providerId, undefined);
    assert.equal(r.schedules.get('schedule')?.targetSessionId, 's1');
  }
});

test('bound ACP follow-up falls back to the task model when the host explicitly rejects bound ACP overrides', async () => {
  const route = {
    agentKind: 'acp',
    providerId: 'acp-plugin:antigravity:agy',
    model: 'gemini-4-neon',
    effort: 'high',
    fastMode: false,
  };
  const hostRejections = [
    { ok: false, message: 'A plugin engine schedule starts a new task each run' },
    { ok: false, message: 'Plugin engines run on the automation host only' },
    { ok: false, message: 'Explicit scheduled model Harness requires a supported Harness and model' },
    { ok: false, message: 'Collaborative tasks cannot switch to or from a plugin engine' },
    {
      ok: false,
      errorCode: 'INVALID_ARGS',
      data: {
        validation_errors: [
          { path: ['modelAgentKind'], message: "Invalid enum value. Expected 'claude-code' | 'codex' | 'pi', received 'acp'" },
        ],
      },
    },
  ];
  for (const rejection of hostRejections) {
    const r = runtime(false, { route, label: 'Gemini 4 Neon · Antigravity' }, true, (args) => {
      if (args.modelAgentKind === 'acp' && args.targetSessionId) return rejection;
      return null;
    });
    const view = await r.show({ mr: url, published: true });
    assert.equal(view.follow_state, 'active');
    assert.equal(view.follow_model_fallback, true);
    assert.match(view.note ?? '', /follow-up started with this task's current model/);
    assert.match(view.html, /follow-up started with this task&#39;s current model|follow-up started with this task's current model/);
    assert.equal(r.createAttempts.length, 2);
    assert.equal(r.createAttempts[0].modelAgentKind, 'acp');
    assert.equal(r.createAttempts[0].targetSessionId, 's1');
    assert.equal(r.createAttempts[1].modelAgentKind, undefined);
    assert.equal(r.createAttempts[1].model, undefined);
    assert.equal(r.createAttempts[1].providerId, undefined);
    assert.equal(r.createAttempts[1].modelAgentDeviceId, undefined);
    assert.equal(r.createAttempts[1].targetSessionId, 's1');
    assert.equal(r.schedules.size, 1);
    assert.equal(r.schedules.get('schedule')?.modelAgentKind, undefined);
    // Refreshing while active keeps the fallback notice; stopping clears it.
    const refreshed = await r.show({ card_id: view.card_id });
    assert.equal(refreshed.follow_model_fallback, true);
    assert.match(refreshed.note ?? '', /follow-up started with this task's current model/);
    await r.click(refreshed.anchor, 'pr:stop');
    assert.equal(r.schedules.size, 0);
    assert.doesNotMatch(r.lastCard().html, /follow-up started with this task/);
  }
});

test('bound ACP follow-up fails closed on non-compatibility errors and never falls back for non-ACP overrides', async () => {
  const acpRoute = {
    agentKind: 'acp',
    providerId: 'acp-plugin:antigravity:agy',
    model: 'gemini-4-neon',
    effort: 'high',
    fastMode: false,
  };
  for (const errorBody of [
    { ok: false, message: 'Plugin engine is currently unavailable' },
    { ok: false, message: 'A plugin engine schedule cannot use a persistent session' },
    { ok: false, errorCode: 'INVALID_ARGS', data: { validation_errors: [{ path: ['cronExpr'], message: 'Invalid cron' }] } },
  ]) {
    const r = runtime(false, { route: acpRoute, label: 'Gemini 4 Neon · Antigravity' }, true, () => errorBody);
    const view = await r.show({ mr: url, published: true });
    assert.equal(view.follow_state, 'failed');
    assert.equal(r.createAttempts.length, 1);
    assert.equal(r.schedules.size, 0);
  }

  const codexRoute = {
    agentKind: 'codex',
    providerId: 'openai',
    model: 'gpt-5.6',
    effort: 'high',
    fastMode: false,
  };
  const rCodex = runtime(false, { route: codexRoute, label: 'GPT-5.6' }, true, () => ({
    ok: false,
    message: 'A plugin engine schedule starts a new task each run',
  }));
  const viewCodex = await rCodex.show({ mr: url, published: true });
  assert.equal(viewCodex.follow_state, 'failed');
  assert.equal(rCodex.createAttempts.length, 1);
  assert.equal(rCodex.schedules.size, 0);
});

test('plugin-engine (acp) follow models are preserved in agent handoff when native scheduler is absent', async () => {
  const route = {
    agentKind: 'acp',
    providerId: 'acp-plugin:antigravity:agy',
    model: 'gemini-4-neon',
    effort: 'high',
    fastMode: false,
    agentDeviceId: 'mac-mini',
  };
  const r = runtime(false, { route, label: 'Gemini 4 Neon · Antigravity' }, false);
  const view = await r.show({ mr: url });
  await r.click(view.anchor, 'pr:follow');
  assert.equal(r.handoffs.length, 1);
  assert.deepEqual({ ...r.handoffs[0].event.follow_model }, {
    model_agent_kind: 'acp',
    provider_id: 'acp-plugin:antigravity:agy',
    model: 'gemini-4-neon',
    effort: 'high',
    fast_mode: false,
    label: 'Gemini 4 Neon · Antigravity',
    agent_device_id: 'mac-mini',
  });
});

test('live MR follow-up schedule in another task resolves to existing_task even when its peer card is missing', async () => {
  const r = runtime();
  const opened = await r.show({ mr: url, published: true }, 's-owner');
  assert.equal(opened.follow_state, 'active');
  assert.equal(r.schedules.size, 1);

  // Simulate the owning task's card being evicted/absent while its schedule keeps running.
  r.files.delete('mr-cards/' + opened.card_id + '.json');

  const viewed = await r.show({ mr: url }, 's-other');
  assert.equal(viewed.disposition, 'existing_task');
  assert.equal(viewed.owner_session_id, 's-owner');
  assert.equal(viewed.task_url, 'cindy://session/s-owner');
  assert.equal(viewed.follow_claimed, false);
  assert.match(viewed.html, /cindy:\/\/session\/s-owner/);
  assert.doesNotMatch(viewed.html, /data-ghost-action="pr:follow"/);

  // Legacy client fallback click on "Open follow-up task" resolves the live schedule owner.
  await r.click(viewed.anchor, 'pr:open-task', { sessionId: 's-other' });
  assert.equal(r.handoffs.length, 1);
  assert.equal(r.handoffs[0].event.action, 'open-task');
  assert.equal(r.handoffs[0].event.task_url, 'cindy://session/s-owner');

  // Clicking follow or calling published: true in another task stays read-only and creates no duplicate.
  await r.click(viewed.anchor, 'pr:follow', { sessionId: 's-other' });
  const pub = await r.show({ mr: url, published: true }, 's-third');
  assert.equal(pub.disposition, 'existing_task');
  assert.equal(pub.owner_session_id, 's-owner');
  assert.equal(r.schedules.size, 1);
});

test('unrecognized or ambiguous foreign MR schedules still fail closed without misdirecting', async () => {
  const r = runtime();
  r.schedules.set('custom', {
    id: 'custom', targetSessionId: 's-other', recurring: true, status: 'active',
    prTrigger: { url, change: 'any' }, prompt: 'Custom reminder for ' + url,
  });
  const pub = await r.show({ mr: url, published: true }, 's-orig');
  assert.equal(pub.disposition, undefined);
  assert.equal(pub.follow_state, 'failed');
  assert.equal(r.schedules.size, 1);
});

test('GitLab MR settings cascade 本 MR > 本项目 > 所有任务 with full per-MR overrides, per-field reset, and resetAll', async () => {
  const modelGlobal = { agentKind: 'cc', providerId: 'anthropic', model: 'sonnet-global', effort: 'medium', fastMode: false };
  const modelProject = { agentKind: 'codex', providerId: 'openai', model: 'gpt-project', effort: 'high', fastMode: false };
  const modelMr = { agentKind: 'codex', providerId: 'openai', model: 'gpt-mr', effort: 'xhigh', fastMode: false };
  const r = runtime(false, { route: modelGlobal, label: 'Sonnet · Anthropic' }, true, null, true);
  const shown = await r.show({ mr: url }, 's-1');
  await r.click(shown.anchor, 'prui:settings', { sessionId: 's-1' });
  let html = r.lastCard().html;
  assert.match(html, /<div data-ghost-pr-settings="MR settings"/);
  assert.match(html, /data-ghost-action="prset:scope:pr"[^>]*data-ghost-selected/);
  assert.match(html, /data-ghost-action="prset:follow" data-ghost-toggle="on"/);
  assert.match(html, /data-ghost-action="prset:modelPick"/);
  assert.match(html, /data-ghost-action="prset:rename" data-ghost-toggle="on"/);
  assert.match(html, /data-ghost-action="prset:archive" data-ghost-toggle="on"/);

  // Overriding autoFollow=off and autoRename=off on "本 MR" keeps followModel visible and resets cleanly via resetAll.
  await r.click(shown.anchor, 'prset:follow', { sessionId: 's-1' });
  await r.click(shown.anchor, 'prset:rename', { sessionId: 's-1' });
  html = r.lastCard().html;
  assert.match(html, /data-ghost-action="prset:follow" data-ghost-toggle="off"/);
  assert.match(html, /data-ghost-action="prset:modelPick"/);
  assert.match(html, /data-ghost-action="prset:rename" data-ghost-toggle="off"/);
  assert.match(html, /data-ghost-action="prset:resetAll"/);
  await r.click(shown.anchor, 'prset:resetAll', { sessionId: 's-1' });
  assert.equal(JSON.parse(r.files.get('mr-cards/' + shown.card_id + '.json')).overrides, undefined);

  // Switch to project scope, override autoArchive=off & followModel=modelProject
  await r.click(shown.anchor, 'prset:scope:repo', { sessionId: 's-1' });
  assert.match(r.lastCard().html, /data-ghost-action="prset:follow" data-ghost-toggle="on"/);
  await r.click(shown.anchor, 'prset:archive', { sessionId: 's-1' });
  await r.click(shown.anchor, 'prset:modelPick', { sessionId: 's-1', modelSelection: modelProject });
  const repoHtml = r.lastCard().html;
  assert.match(repoHtml, /data-ghost-action="prset:resetAll"/);
  assert.doesNotMatch(repoHtml, /From global|From project|继承全局|继承项目/);
  assert.match(repoHtml, /data-ghost-action="prset:reset:autoArchive"[^>]*style="[^"]*position:absolute;right:48px;/);
  assert.ok(
    repoHtml.indexOf('data-ghost-action="prset:reset:followModel"') < repoHtml.indexOf('data-ghost-action="prset:modelPick"'),
    'GitLab MR model reset button should precede the model trigger',
  );

  // MR scope inherits project autoArchive=off and overrides followModel=modelMr
  await r.click(shown.anchor, 'prset:scope:pr', { sessionId: 's-1' });
  assert.match(r.lastCard().html, /data-ghost-action="prset:archive" data-ghost-toggle="off"/);
  assert.doesNotMatch(r.lastCard().html, /data-ghost-task-archive-auto/);
  await r.click(shown.anchor, 'prset:modelPick', { sessionId: 's-1', modelSelection: modelMr });
  const saved = JSON.parse(r.files.get('mr-cards/' + shown.card_id + '.json'));
  assert.equal(saved.overrides.followModel.route.model, 'gpt-mr');

  // Per-field reset restores project model; repo resetAll restores global defaults
  await r.click(shown.anchor, 'prset:reset:followModel', { sessionId: 's-1' });
  assert.equal(JSON.parse(r.files.get('mr-cards/' + shown.card_id + '.json')).overrides, undefined);
  await r.click(shown.anchor, 'prset:scope:repo', { sessionId: 's-1' });
  await r.click(shown.anchor, 'prset:resetAll', { sessionId: 's-1' });
  await r.click(shown.anchor, 'prset:scope:pr', { sessionId: 's-1' });
  assert.match(r.lastCard().html, /data-ghost-task-archive-auto/);
});

test('GitLab mrCardFileCache avoids re-reading unchanged mr-cards files on settings open/close', async () => {
  let handler;
  const files = new Map();
  const baseTime = 1_760_000_000_000;
  for (let i = 0; i < 180; i++) {
    const id = 'old-' + i;
    files.set('mr-cards/' + id + '.json', JSON.stringify({
      id, repo: 'git.team.test/other/proj', head: 'h-' + i, stage: 'merged', sessionId: 's-old-' + i,
      pr: { number: i + 1, title: 'Old', url: 'https://git.team.test/other/proj/-/merge_requests/' + (i + 1), state: 'merged', draft: false },
    }));
  }
  const activeId = 'active-mr-card';
  files.set('mr-cards/' + activeId + '.json', JSON.stringify({
    id: activeId, repo: 'git.team.test/group/sub/repo', head: 'fix', base: 'main', stage: 'open', sessionId: 's1',
    pr: { number: 2, title: 'Fix', url, state: 'open', draft: false },
  }));
  let readCount = 0;
  let listCount = 0;
  let kv = { prCard: { autoFollow: true } };
  runInNewContext(source, {
    BroadcastChannel: class {}, setTimeout, clearTimeout,
    async fetch(p, init) {
      if (init?.method === 'PUT') kv = JSON.parse(init.body);
      return { ok: true, json: async () => kv };
    },
    cindy: {
      onHostMessage(fn) { handler = fn; },
      request: async () => ({ ok: true, context: { locale: 'en' } }),
      async send(m) {
        if (m.type === 'fs-request') {
          if (m.op === 'list') {
            listCount++;
            return {
              ok: true,
              entries: [...files.keys()].map((p, idx) => ({ path: p, bytes: Buffer.byteLength(files.get(p)), mtime: baseTime + idx })),
            };
          }
          if (m.op === 'read') {
            readCount++;
            return files.has(m.path) ? { ok: true, content: files.get(m.path) } : { ok: false, errorCode: 'NOT_FOUND' };
          }
          if (m.op === 'write') files.set(m.path, m.content);
        }
        return { ok: true };
      },
    },
  });
  // Warm once
  await handler({ type: 'event', name: 'card-action', callId: activeId, sessionId: 's1', actionId: 'prui:settings', userActionToken: 't' });
  readCount = 0;
  listCount = 0;
  // Open & close again
  await handler({ type: 'event', name: 'card-action', callId: activeId, sessionId: 's1', actionId: 'prui:settings', userActionToken: 't' });
  await handler({ type: 'event', name: 'card-action', callId: activeId, sessionId: 's1', actionId: 'prui:settings', userActionToken: 't' });
  assert.equal(listCount, 2);
  assert.ok(readCount <= 4, `expected <=4 reads across open+close with 181 cards, got ${readCount}`);
});

test('MR follow model preserves modelGroup, resolves group label, forwards to scheduler, and degrades safely on older hosts', async () => {
  const grouped = {
    agentKind: 'cc',
    providerId: 'anthropic',
    model: 'claude-opus-5-5',
    effort: 'high',
    fastMode: false,
    agentDeviceId: 'mac-mini',
    modelGroup: 'mr-follow',
  };
  const r = runtime(false, null, false, null, {
    pickModel: async () => ({ ok: false, errorCode: 'CANCELLED' }),
    agentModels: (device) => device === 'mac-mini'
      ? [{ id: 'claude-opus-5-5', name: 'Opus 5.5', providerId: 'anthropic', providerName: 'Anthropic' }]
      : [{ id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', providerId: 'openai', providerName: 'OpenAI' }],
    agentLocations: [{ agentDeviceId: 'mac-mini', name: 'Mac mini' }],
    agentModelGroups: [{ id: 'mr-follow', name: 'MR跟进', strategy: 'order', candidateCount: 2 }],
  });
  const view = await r.show({ mr: url });
  await r.click(view.anchor, 'prui:settings');
  await r.click(view.anchor, 'prset:scope:global');
  await r.click(view.anchor, 'prset:modelPick', { modelSelection: grouped });
  assert.deepEqual(r.getKv().prCard.followModel, { route: grouped, label: 'MR跟进' });
  assert.ok(r.lastCard().html.includes('MR跟进'));
  assert.ok(r.lastCard().html.includes(JSON.stringify(grouped).replace(/"/g, '&quot;')));

  await r.click(view.anchor, 'pr:follow');
  assert.equal(r.handoffs.at(-1).event.follow_model.model_group, 'mr-follow');

  // Invalid modelGroup values are rejected without clobbering the stored route.
  await r.click(view.anchor, 'prset:modelPick', { modelSelection: { ...grouped, modelGroup: '' } });
  await r.click(view.anchor, 'prset:modelPick', { modelSelection: { ...grouped, modelGroup: 'x'.repeat(129) } });
  assert.equal(r.getKv().prCard.followModel.route.modelGroup, 'mr-follow');

  // Switching to a concrete model clears modelGroup.
  const concrete = { agentKind: 'codex', providerId: 'openai', model: 'gpt-6.2-sol', effort: 'high', fastMode: false };
  await r.click(view.anchor, 'prset:modelPick', { modelSelection: concrete });
  assert.deepEqual(r.getKv().prCard.followModel, { route: concrete, label: 'GPT-6.2-Sol · OpenAI' });

  // Card-managed schedule_create forwards modelGroup on modern hosts.
  const modern = runtime(false, { route: grouped, label: 'MR跟进' }, true);
  const modernPub = await modern.show({ mr: url, published: true });
  assert.equal(modernPub.follow_state, 'active');
  assert.equal(modern.createAttempts.length, 1);
  assert.equal(modern.createAttempts[0].modelGroup, 'mr-follow');

  // Older hosts rejecting unknown modelGroup retry once with concrete 6-field route.
  const legacy = runtime(false, { route: grouped, label: 'MR跟进' }, true, (args) => (
    args.modelGroup
      ? { ok: false, errorCode: 'INVALID_ARGS', message: "Unrecognized key(s) in object: 'modelGroup'" }
      : null
  ));
  const legacyPub = await legacy.show({ mr: url, published: true });
  assert.equal(legacyPub.follow_state, 'active');
  assert.equal(legacy.createAttempts.length, 2);
  assert.equal(legacy.createAttempts[0].modelGroup, 'mr-follow');
  assert.equal(legacy.createAttempts[1].modelGroup, undefined);
  assert.equal(legacy.createAttempts[1].model, 'claude-opus-5-5');

  // Older bundled hosts where Zod v4 emits message="Invalid input" with structured unrecognized_keys
  // still trigger the modelGroup fallback cleanly.
  const legacyBundled = runtime(false, { route: grouped, label: 'MR跟进' }, true, (args) => (
    args.modelGroup
      ? {
          ok: false,
          errorCode: 'INVALID_ARGS',
          data: {
            tool: 'schedule_create',
            validation_errors: [
              { code: 'unrecognized_keys', keys: ['modelGroup'], path: [], message: 'Invalid input' },
            ],
          },
        }
      : null
  ));
  const legacyBundledPub = await legacyBundled.show({ mr: url, published: true });
  assert.equal(legacyBundledPub.follow_state, 'active');
  assert.equal(legacyBundled.createAttempts.length, 2);
  assert.equal(legacyBundled.createAttempts[0].modelGroup, 'mr-follow');
  assert.equal(legacyBundled.createAttempts[1].modelGroup, undefined);
  assert.equal(legacyBundled.createAttempts[1].model, 'claude-opus-5-5');
});

test('GitLab settings BroadcastChannel pr-settings-pick-model and syncLiveScheduleModel preserve modelGroup and nullable clears', async () => {
  const grouped = {
    agentKind: 'cc',
    providerId: 'anthropic',
    model: 'claude-opus-5-5',
    effort: 'high',
    fastMode: false,
    agentDeviceId: 'mac-mini',
    modelGroup: 'mr-follow',
  };
  const pickCalls = [];
  const r = runtime(false, null, true, null, {
    pickModel: async (opts) => {
      pickCalls.push(opts);
      return { ok: true, route: grouped };
    },
    agentModels: (device) => device === 'mac-mini'
      ? [{ id: 'claude-opus-5-5', name: 'Opus 5.5', providerId: 'anthropic', providerName: 'Anthropic' }]
      : [],
    agentLocations: [{ agentDeviceId: 'mac-mini', name: 'Mac mini' }],
    agentModelGroups: [{ id: 'mr-follow', name: 'MR跟进', strategy: 'order', candidateCount: 2 }],
  });

  // 1) BroadcastChannel pr-settings-pick-model resolves modelGroup label and writes global followModel.
  r.channel.onmessage({ data: { type: 'pr-settings-pick-model', reqId: 'mr-pick-1', scope: 'global', mobilePageId: 'mob-gl-1' } });
  await new Promise((resolve) => setTimeout(resolve, 20));
  const reply = r.channel.posted.find((m) => m.type === 'pr-settings-updated' && m.reqId === 'mr-pick-1');
  assert.equal(reply?.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(pickCalls[0])), { allowRemote: true, mobilePageId: 'mob-gl-1' });
  assert.deepEqual(r.getKv().prCard.followModel, { route: grouped, label: 'MR跟进' });

  // 2) Live schedule model sync forwards modelGroup and uses null (not empty strings) when clearing back to task model.
  const pub = await r.show({ mr: url, published: true });
  assert.equal(pub.follow_state, 'active');
  await r.click(pub.anchor, 'prui:settings');
  await r.click(pub.anchor, 'prset:modelTask');
  assert.equal(r.updateAttempts.length, 1);
  assert.equal(r.updateAttempts[0].modelAgentKind, null);
  assert.equal(r.updateAttempts[0].model, null);
  assert.equal(r.updateAttempts[0].providerId, null);
  assert.equal(r.updateAttempts[0].modelAgentDeviceId, null);
  assert.equal(r.updateAttempts[0].effort, null);
  assert.equal(r.updateAttempts[0].modelGroup, null);
});

test('changing or clearing MR followModel syncs unmodified live schedules with null clearing and fallbacks', async () => {
  const initialRoute = { agentKind: 'codex', providerId: 'openai-sub', model: 'gpt-6.2-sol', effort: 'xhigh', fastMode: false, modelGroup: 'mr-follow' };
  const autoRoute = { agentKind: 'codex', providerId: 'xd', model: 'auto', effort: 'high', fastMode: false };
  const acpRoute = { agentKind: 'acp', providerId: 'acp-plugin:antigravity:agy', model: 'gemini-4-neon', effort: 'high', fastMode: false };
  const url3 = 'https://git.team.test/group/sub/repo/-/merge_requests/3';
  let rejectModelGroupOnUpdate = false;
  let rejectAcpOnUpdate = false;

  const r = runtime(false, { route: initialRoute, label: 'MR跟进' }, true, null, {
    allowMultipleSchedules: true,
    mrs: {
      2: { iid: 2, title: 'Fix rendering', state: 'opened', draft: false, target_branch: 'main', source_branch: 'fix-2' },
      3: { iid: 3, title: 'Fix sync', state: 'opened', draft: false, target_branch: 'main', source_branch: 'fix-3' },
    },
    pickModel: async () => ({ ok: false, errorCode: 'CANCELLED' }),
    onUpdateSchedule(args) {
      if (rejectModelGroupOnUpdate && Object.prototype.hasOwnProperty.call(args, 'modelGroup')) {
        return { ok: false, errorCode: 'INVALID_ARGS', message: "Unrecognized key(s) in object: 'modelGroup'" };
      }
      if (rejectAcpOnUpdate && args.modelAgentKind === 'acp') {
        return { ok: false, errorCode: 'INVALID_PARAMS', message: 'This task cannot switch to or from a plugin engine' };
      }
      return null;
    },
  });

  const m2 = await r.show({ mr: url, published: true }, 's1');
  assert.equal(m2.follow_state, 'active');
  const m3 = await r.show({ mr: url3, published: true }, 's2');
  assert.equal(m3.follow_state, 'active');
  // Unowned manual schedule must never be touched by MR card model sync.
  r.schedules.set('manual-1', {
    id: 'manual-1', status: 'active', recurring: true, targetSessionId: 's9',
    prompt: 'Custom manual automation', agentKind: 'codex', modelAgentKind: 'codex',
    providerId: 'openai-sub', model: 'gpt-6.2-sol', effort: 'xhigh',
  });

  // Switching from modelGroup to concrete model on global scope clears modelGroup with null on both live MR schedules.
  await r.click(m2.anchor, 'prui:settings');
  await r.click(m2.anchor, 'prset:scope:global');
  await r.click(m2.anchor, 'prset:modelPick', { modelSelection: autoRoute });
  assert.equal(r.schedules.get('schedule').providerId, 'xd');
  assert.equal(r.schedules.get('schedule').model, 'auto');
  assert.equal(r.schedules.get('schedule').effort, 'high');
  assert.equal(r.schedules.get('schedule').modelGroup, undefined);
  assert.equal(r.schedules.get('schedule-2').providerId, 'xd');
  assert.equal(r.schedules.get('schedule-2').model, 'auto');
  assert.equal(r.schedules.get('schedule-2').modelGroup, undefined);
  assert.equal(r.schedules.get('manual-1').model, 'gpt-6.2-sol');

  // Cancelled picker sends no updates.
  const updatesBeforeCancel = r.updateAttempts.length;
  await r.click(m2.anchor, 'prset:modelPick');
  assert.equal(r.updateAttempts.length, updatesBeforeCancel);

  // Clearing to task model sends null (never '') for nullable fields and clears both MR schedules.
  await r.click(m2.anchor, 'prset:modelTask');
  const clearPatches = r.updateAttempts.slice(updatesBeforeCancel);
  assert.equal(clearPatches.length, 2);
  for (const patch of clearPatches) {
    assert.equal(patch.agentKind, 'codex');
    assert.equal(patch.modelAgentKind, null);
    assert.equal(patch.model, null);
    assert.equal(patch.providerId, null);
    assert.equal(patch.modelAgentDeviceId, null);
    assert.equal(patch.effort, null);
    assert.equal(patch.fastMode, false);
  }
  assert.equal(r.schedules.get('schedule').model, undefined);
  assert.equal(r.schedules.get('schedule-2').model, undefined);

  // Re-enabling lastFollowModel syncs both MR schedules back.
  await r.click(m2.anchor, 'prset:model');
  assert.equal(r.schedules.get('schedule').model, 'auto');
  assert.equal(r.schedules.get('schedule-2').model, 'auto');

  // Older host rejecting modelGroup retries once with concrete route.
  rejectModelGroupOnUpdate = true;
  const beforeGroupRetry = r.updateAttempts.length;
  await r.click(m2.anchor, 'prset:modelPick', { modelSelection: { ...initialRoute, effort: '' } });
  const groupRetries = r.updateAttempts.slice(beforeGroupRetry);
  assert.equal(groupRetries.length, 4); // 2 schedules x (initial with modelGroup + retry without)
  assert.equal(r.schedules.get('schedule').model, 'gpt-6.2-sol');
  assert.equal(r.schedules.get('schedule').effort, undefined);
  assert.equal(r.schedules.get('schedule-2').model, 'gpt-6.2-sol');

  // Rejected bound ACP falls back to task model and sets fallback notice on card.
  rejectModelGroupOnUpdate = false;
  rejectAcpOnUpdate = true;
  await r.click(m2.anchor, 'prset:modelPick', { modelSelection: acpRoute });
  assert.equal(r.schedules.get('schedule').model, undefined);
  assert.equal(r.schedules.get('schedule-2').model, undefined);
  assert.ok(r.lastCard().html.includes('does not support an explicit plugin-engine override'));
});

test('MR follow model changes preserve manual routes and schedules without a verified default', async () => {
  const initialRoute = { agentKind: 'codex', providerId: 'openai', model: 'gpt-6.2-sol', effort: 'high', fastMode: false };
  const autoRoute = { agentKind: 'codex', providerId: 'xd', model: 'auto', effort: 'high', fastMode: false };
  for (const legacy of [false, true]) {
    const r = runtime(false, { route: initialRoute, label: 'Original model' });
    const published = await r.show({ mr: url, published: true });
    assert.equal(published.follow_state, 'active');
    const schedule = r.schedules.get('schedule');
    if (legacy) {
      const cardEntry = [...r.files.entries()].find(([, content]) => JSON.parse(content).id === published.card_id);
      assert.ok(cardEntry);
      const [cardPath, content] = cardEntry;
      const card = JSON.parse(content);
      delete card.scheduleModelDefaults;
      r.files.set(cardPath, JSON.stringify(card));
    } else {
      schedule.effort = 'xhigh';
    }
    await r.click(published.anchor, 'prui:settings');
    await r.click(published.anchor, 'prset:scope:global');
    await r.click(published.anchor, 'prset:modelPick', { modelSelection: autoRoute });
    await r.click(published.anchor, 'prset:modelTask');
    assert.equal(r.getKv().prCard.followModel ?? null, null);
    assert.equal(r.updateAttempts.length, 0, legacy ? 'unknown defaults' : 'manual effort override');
    assert.deepEqual(r.schedules.get('schedule'), schedule);
  }
});

test('call_tool truncates oversized responses without writing to workdir unless out_file is explicit', async () => {
  const bigBody = 'y'.repeat(60000);
  const workdirWrites = [];
  let handler = null;
  let result = null;
  let writeOk = true;
  runInNewContext(source, {
    BroadcastChannel: class { postMessage() {} },
    setTimeout, clearTimeout, URL, encodeURIComponent,
    async fetch(path) {
      if (path === '/connections') return { json: async () => [{ key: 'gitlab_conn', connections: [{ host: 'git.team.test', id: 'team', isDefault: true }] }] };
      return { ok: true, json: async () => ({}) };
    },
    cindy: {
      onHostMessage(fn) { handler = fn; },
      request: async () => ({ ok: true, context: { locale: 'zh-CN' } }),
      async fetch(req) {
        if (req.url.endsWith('/issues/1')) return { ok: true, status: 200, body: JSON.stringify({ iid: 1, description: bigBody }) };
        if (req.url.endsWith('/issues/2')) return { ok: true, status: 200, body: JSON.stringify({ iid: 2, description: 'small' }) };
        throw new Error(`unexpected fetch: ${req.url}`);
      },
      async send(m) {
        if (m.type === 'tool-result') result = m;
        if (m.type === 'fs-request' && m.root === 'workdir' && m.op === 'write') {
          workdirWrites.push(m);
          return writeOk ? { ok: true, path: m.path, bytes: Buffer.byteLength(m.content) } : { ok: false, message: 'denied' };
        }
        return { ok: true };
      },
    },
  });

  // 1) Oversized response without out_file must never touch workdir.
  await handler({ type: 'tool-call', callId: 'call-gl-1', tool: 'call_tool', args: { name: 'get_issue', args: { project_path: 'group/repo', iid: 1 } } });
  assert.equal(result.ok, true);
  assert.equal(result.result.truncated, true);
  assert.ok(result.result.total_chars > 50000);
  assert.equal(result.result.preview.length, 50000);
  assert.match(result.result.hint, /out_file/);
  assert.equal(workdirWrites.length, 0);

  // 2) Whitespace-only out_file is treated as omitted and never writes to workdir.
  await handler({ type: 'tool-call', callId: 'call-gl-2', tool: 'call_tool', args: { name: 'get_issue', args: { project_path: 'group/repo', iid: 1 }, out_file: '   ' } });
  assert.equal(result.ok, true);
  assert.equal(result.result.truncated, true);
  assert.equal(workdirWrites.length, 0);

  // 3) Explicit out_file writes full JSON to workdir.
  await handler({ type: 'tool-call', callId: 'call-gl-3', tool: 'call_tool', args: { name: 'get_issue', args: { project_path: 'group/repo', iid: 1 }, out_file: 'tmp/gl-issue.json' } });
  assert.equal(result.ok, true);
  assert.equal(result.result.saved_to, 'tmp/gl-issue.json');
  assert.equal(workdirWrites.length, 1);
  assert.equal(workdirWrites[0].path, 'tmp/gl-issue.json');

  // 4) Small response with explicit out_file falls back inline with note when write is denied.
  writeOk = false;
  await handler({ type: 'tool-call', callId: 'call-gl-4', tool: 'call_tool', args: { name: 'get_issue', args: { project_path: 'group/repo', iid: 2 }, out_file: 'tmp/small.json' } });
  assert.equal(result.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(result.result.data)), { iid: 2, description: 'small' });
  assert.match(result.result.note, /denied/);
});

test('MR autoRename skips rename todo when session_context.has_tags is true and falls back to tag guard when omitted', async () => {
  // 1) Host reports has_tags: true -> no rename todo.
  {
    const r = runtime(false, null, true);
    const published = await r.show({ mr: url, published: true, session_context: { session_id: 'task-1', has_tags: true } });
    assert.equal(published.todo, undefined);
  }
  // 2) Host reports has_tags: false -> normal rename todo without tag-check guard.
  {
    const r = runtime(false, null, true);
    const published = await r.show({ mr: url, published: true, session_context: { session_id: 'task-1', has_tags: false } });
    assert.equal(published.todo?.length, 1);
    assert.match(published.todo[0], /set_current_session_title/);
    assert.doesNotMatch(published.todo[0], /get_task_tags/);
  }
  // 3) Older host omits has_tags -> append tag-check guard.
  {
    const r = runtime(false, null, true);
    const published = await r.show({ mr: url, published: true, session_context: { session_id: 'task-1' } });
    assert.equal(published.todo?.length, 1);
    assert.match(published.todo[0], /set_current_session_title/);
    assert.match(published.todo[0], /get_task_tags/);
  }
});

test('card clicks are acknowledged on a newer host and the publish button declares its processing text', async () => {
  const r = runtime();
  const ask = await r.show({ project_path: 'group/sub/repo', instance: 'team', head: 'fix' });
  assert.match(ask.html, /data-ghost-action="pr:publish" aria-label="[^"]*"[^>]*data-ghost-pending-label="Opening…"/);
  await r.click(ask.card_id, 'pr:publish');
  assert.deepEqual(r.acks, []);
  const view = await r.show({ mr: url });
  const drawn = r.lastCard();
  await r.click(view.card_id, 'pr:follow', { clickId: 'click000001' });
  assert.notEqual(r.lastCard(), drawn);
  assert.deepEqual(r.acks, [['click000001', 'accepted'], ['click000001', 'done']]);
  await r.click('missing-card', 'pr:follow', { clickId: 'click000002' });
  assert.deepEqual(r.acks.slice(2), [['click000002', 'accepted'], ['click000002', 'done']]);
});

for (const failure of ['card-update-receipt', 'card-update-throw']) {
  test('card clicks: finish after MR redraw fails with ' + failure, async () => {
    const runtimeInstance = runtime();
    const view = await runtimeInstance.show({ mr: url });
    await runtimeInstance.click(view.card_id, 'prset:scope:global');
    const previousCard = runtimeInstance.lastCard();
    runtimeInstance.failures.add(failure);

    await runtimeInstance.click(view.card_id, 'prset:follow', { clickId: 'click000001' });

    assert.equal(runtimeInstance.getKv().prCard.autoFollow, false);
    assert.equal(runtimeInstance.lastCard(), previousCard);
    assert.deepEqual(runtimeInstance.acks, [['click000001', 'accepted'], ['click000001', 'done']]);
  });
}

test('search_globally documents advanced-search scope limits and guides fallback on HTTP 400 capability errors without appending params', async () => {
  let handler = null;
  let result = null;
  const fetchResponses = new Map();
  runInNewContext(source, {
    BroadcastChannel: class { postMessage() {} },
    setTimeout, clearTimeout, URL, encodeURIComponent,
    async fetch(path) {
      if (path === '/connections') return { json: async () => [{ key: 'gitlab_conn', connections: [{ host: 'git.team.test', id: 'team', isDefault: true }] }] };
      return { ok: true, json: async () => ({}) };
    },
    cindy: {
      onHostMessage(fn) { handler = fn; },
      request: async () => ({ ok: true, context: { locale: 'zh-CN' } }),
      async fetch(req) {
        const parsed = new URL(req.url);
        const key = `${parsed.searchParams.get('scope')}:${parsed.searchParams.get('search')}`;
        if (fetchResponses.has(key)) return fetchResponses.get(key);
        throw new Error(`unexpected fetch: ${req.url}`);
      },
      async send(m) {
        if (m.type === 'tool-result') result = m;
        return { ok: true };
      },
    },
  });

  // 1) list_tools overview and category='search' document advanced-search requirements and fallback workflow.
  await handler({ type: 'tool-call', callId: 'search-list-0', tool: 'list_tools', args: {} });
  assert.equal(result.ok, true);
  assert.match(result.result.categories.search.description, /search_in_project/);

  await handler({ type: 'tool-call', callId: 'search-list-1', tool: 'list_tools', args: { category: 'search' } });
  assert.equal(result.ok, true);
  const globalTool = result.result.tools.find((t) => t.name === 'search_globally');
  const projectTool = result.result.tools.find((t) => t.name === 'search_in_project');
  assert.ok(globalTool);
  assert.ok(projectTool);
  assert.match(globalTool.description, /blobs.*wiki_blobs.*commits.*notes/);
  assert.match(globalTool.description, /Advanced Search/);
  assert.match(globalTool.description, /Exact Code Search/);
  assert.match(globalTool.description, /search_globally\(scope="projects"\)/);
  assert.match(globalTool.description, /list_projects/);
  assert.match(globalTool.description, /search_in_project/);
  assert.match(globalTool.params, /Advanced Search/);
  assert.match(globalTool.params, /Exact Code Search/);
  assert.match(projectTool.description, /project_path/);

  // 2) HTTP 400 advanced/exact code search capability errors return guided fallback and omit param dump.
  for (const [scope, query, body] of [
    ['blobs', 'foo', { message: 'Scope supported only with advanced search or exact code search' }],
    ['commits', 'bar', { message: 'Scope supported only with advanced search' }],
    ['wiki_blobs', 'baz', { message: 'Scope not supported with basic search' }],
    ['notes', 'qux', { message: 'Scope is not supported' }],
  ]) {
    fetchResponses.set(`${scope}:${query}`, { ok: true, status: 400, body: JSON.stringify(body) });
    await handler({
      type: 'tool-call',
      callId: `search-400-${scope}`,
      tool: 'call_tool',
      args: { name: 'search_globally', args: { scope, search: query } },
    });
    assert.equal(result.ok, false);
    assert.match(result.message, /未开启高级搜索/);
    assert.match(result.message, new RegExp(`scope="${scope}"`));
    assert.match(result.message, /blobs \/ wiki_blobs \/ commits \/ notes/);
    assert.match(result.message, /search_globally\(scope="projects"\)/);
    assert.match(result.message, /list_projects/);
    assert.match(result.message, /search_in_project/);
    assert.doesNotMatch(result.message, /该操作参数:/);
  }

  // 3) Genuine parameter errors still include the parameter hint for self-correction.
  await handler({
    type: 'tool-call',
    callId: 'search-missing-arg',
    tool: 'call_tool',
    args: { name: 'search_globally', args: { scope: 'blobs' } },
  });
  assert.equal(result.ok, false);
  assert.match(result.message, /需要 scope \/ search/);
  assert.match(result.message, /\n该操作参数:scope\*:projects/);

  await handler({
    type: 'tool-call',
    callId: 'search-bad-scope',
    tool: 'call_tool',
    args: { name: 'search_globally', args: { scope: 'invalid_scope', search: 'foo' } },
  });
  assert.equal(result.ok, false);
  assert.match(result.message, /未知 scope:invalid_scope/);
  assert.match(result.message, /\n该操作参数:scope\*:projects/);

  // 4) Unrelated HTTP 400 and non-400 errors are not rewritten as capability errors and keep the parameter hint.
  fetchResponses.set('projects:a', {
    ok: true,
    status: 400,
    body: JSON.stringify({ message: 'Search query is too short' }),
  });
  await handler({
    type: 'tool-call',
    callId: 'search-other-400',
    tool: 'call_tool',
    args: { name: 'search_globally', args: { scope: 'projects', search: 'a' } },
  });
  assert.equal(result.ok, false);
  assert.match(result.message, /Search query is too short/);
  assert.doesNotMatch(result.message, /未开启高级搜索/);
  assert.match(result.message, /\n该操作参数:scope\*:projects/);

  fetchResponses.set('blobs:perm', {
    ok: true,
    status: 403,
    body: JSON.stringify({ message: 'Scope supported only with advanced search' }),
  });
  await handler({
    type: 'tool-call',
    callId: 'search-403-blobs',
    tool: 'call_tool',
    args: { name: 'search_globally', args: { scope: 'blobs', search: 'perm' } },
  });
  assert.equal(result.ok, false);
  assert.match(result.message, /HTTP 403/);
  assert.doesNotMatch(result.message, /未开启高级搜索/);
  assert.match(result.message, /\n该操作参数:scope\*:projects/);
});

test('agents read and change MR follow settings through the shared save path', async () => {
  const manifest = JSON.parse(readFileSync(new URL('../cindy-gitlab/ghost.json', import.meta.url), 'utf8'));
  assert.deepEqual(manifest.agentSettings, [{ key: 'mr_follow', scope: 'device', readTool: 'read_settings', updateTool: 'update_settings' }]);
  const r = runtime(false, null, true, null, {
    agentModels: (device) => device === 'mini' ? []
      : [{ id: 'claude-sonnet-5-6', name: 'Sonnet 5.6', agent: 'claude-code', providerId: 'anthropic', providerName: 'Anthropic', efforts: ['high'], defaultEffort: 'high' }],
    agentModelGroups: [{ id: 'worker-route', name: '苦工' }],
  });
  const read = async () => (await r.tool('read_settings', { key: 'mr_follow' })).result;
  const update = async (value, revision) => (await r.tool('update_settings', { key: 'mr_follow', value, revision: revision ?? (await read()).revision })).result;
  const before = await read();
  assert.deepEqual(before.value, { defaults: { auto_follow: true, auto_rename: true, auto_archive: true, follow_model: null }, repos: {} });

  const model = { model_agent_kind: 'claude-code', provider_id: 'anthropic', model: 'claude-sonnet-5-6', model_group: 'worker-route' };
  const pub = await r.show({ mr: url, published: true });
  assert.equal(pub.follow_state, 'active');
  const saved = await update({ defaults: { follow_model: model, auto_rename: false } }, before.revision);
  assert.equal(saved.ok, true);
  assert.equal(saved.value.defaults.follow_model.label, '苦工');
  assert.equal(r.getKv().prCard.followModel.route.modelGroup, 'worker-route');
  // An active follow-up picks up the new model, as it does after a settings-page change.
  assert.deepEqual([r.updateAttempts.at(-1).model, r.updateAttempts.at(-1).modelGroup], ['claude-sonnet-5-6', 'worker-route']);
  assert.deepEqual(await read(), { value: saved.value, revision: saved.revision });
  assert.equal((await update({ defaults: { auto_rename: true } }, before.revision)).errorCode, 'SETTING_REVISION_CHANGED');
  const again = await update({ defaults: { auto_rename: false } });
  assert.notEqual(again.revision, saved.revision);

  const kept = structuredClone(r.getKv());
  for (const [value, code] of [
    [{ defaults: { follow_model: { ...model, model_group: undefined, agent_device_id: 'mini' } } }, 'MODEL_NOT_OFFERED'],
    [{ defaults: { follow_model: { ...model, model_group: 'gone' } } }, 'MODEL_GROUP_NOT_FOUND'],
    [{ defaults: { auto_follow: 'yes' } }, 'SETTING_VALUE_INVALID'], [{ repos: { nope: {} } }, 'SETTING_VALUE_INVALID'],
  ]) assert.equal((await update(value)).errorCode, code, JSON.stringify(value));
  assert.deepEqual(r.getKv(), kept);

  const scoped = await update({ repos: { 'Group/Sub/Repo': { auto_follow: false, follow_model: null } } });
  assert.deepEqual(scoped.value.repos, { 'group/sub/repo': { auto_follow: false, follow_model: null } });
  assert.deepEqual((await update({ repos: { 'group/sub/repo': { follow_model: 'inherit' } } })).value.repos, { 'group/sub/repo': { auto_follow: false } });
  assert.deepEqual((await update({ repos: { 'group/sub/repo': null } })).value.repos, {});
  r.setSettingsReadable(false);
  assert.equal((await r.tool('read_settings', { key: 'mr_follow' })).ok, false);
});
