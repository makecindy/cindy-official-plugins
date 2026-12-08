import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createHost } from './host-harness.mjs';
import { Store } from '../../../feishu/tooling/help/store.mjs';
import { Feishu } from '../../../feishu/tooling/help/feishu.mjs';
import { HelpService } from '../../../feishu/tooling/help/service.mjs';
import { invitation, SHARE_NOTICE, messageContent } from '../../../feishu/tooling/help/core.mjs';

const SESSION = 'source-task';
const SUMMARY = { title: '需要确认回收行为', summary: '当前在核对回收逻辑，希望一起确认满仓时是否走邮件。' };
const LINK = `https://relay.example.test/shared-task/join#${'A'.repeat(43)}`;
function fixture() {
  const files = new Map(), calls = [];
  const controls = { time: 1000000, failWrite: false, failSentWrite: false, failRead: false, connected: true, scopeStale: false, timeout: false,
    sender: 'ou_sender', tenant: 'tenant-a', status: 200, code: 0, truncated: false, invalidReceipt: false, receiptOverride: {},
    contacts: [{ open_id: 'ou_person1', name: '同名同事', email: 'one@example.test' }, { open_id: 'ou_person2', name: '同名同事', email: 'two@example.test' }], hasMore: false };
  async function fs(request) {
    if (request.op === 'read') {
      if (controls.failRead) return { ok: false, errorCode: 'IO_ERROR' };
      return files.has(request.path) ? { ok: true, content: files.get(request.path) } : { ok: false, errorCode: 'NOT_FOUND' };
    }
    if (controls.failWrite || (controls.failSentWrite && JSON.parse(request.content).state === 'sent')) return { ok: false, errorCode: 'DISK_FULL' };
    files.set(request.path, request.content); controls.afterWrite?.(JSON.parse(request.content)); return { ok: true };
  }
  async function fetcher(request) {
    calls.push(structuredClone(request));
    let data;
    if (request.url.includes('/user_info')) { controls.afterIdentity?.(); data = { open_id: controls.sender, name: '求助人', tenant_key: controls.tenant }; }
    else if (request.url.includes('/search/v1/user')) data = { users: controls.contacts, has_more: controls.hasMore, page_token: controls.hasMore ? 'next-page' : '' };
    else if (request.url.includes('/contact/v3/users/batch')) data = { items: [] };
    else if (request.url.includes('/im/v1/messages')) {
      if (controls.timeout) { const error = new Error('transport timeout with sensitive backend detail'); error.code = 'TRANSPORT_TIMEOUT'; throw error; }
      if (controls.invalidReceipt) data = {};
      else data = { message_id: 'om_sent1', chat_id: 'oc_target1', msg_type: 'post', sender: { id_type: 'open_id', sender_type: 'user', id: controls.sender }, ...controls.receiptOverride };
      return { ok: true, status: controls.status, truncated: controls.truncated, body: JSON.stringify({ code: controls.code, msg: 'not safe to expose raw backend details', data }) };
    } else throw new Error('Unexpected network request');
    return { ok: true, status: 200, body: JSON.stringify({ code: 0, data }) };
  }
  const host = createHost({ fetcher, fs });
  function newService() {
    return new HelpService({ store: new Store(fs), api: new Feishu(host.operations), uuid: randomUUID, now: function () { return controls.time; },
      accounts: async function () { return [{ id: 'account-a', status: controls.connected ? 'connected' : 'disconnected', scopeStale: controls.scopeStale }]; } });
  }
  const service = newService(), id = randomUUID();
  async function ready() {
    await service.prepare({ requestId: id, ...SUMMARY }, SESSION);
    await service.bindSharing(id, SESSION, { sourceSessionId: SESSION, sharedTaskId: 'shared-task', invitationLink: LINK });
    const result = await service.search(id, SESSION, { accountId: 'account-a', query: '同事' }, 'call-search');
    return service.review(id, SESSION, { accountId: 'account-a', selectionToken: result.users[1].selectionToken }, 'call-review');
  }
  function sends() { return calls.filter(function (request) { return request.url.includes('/im/v1/messages'); }); }
  return { service, newService, controls, files, calls, id, ready, sends };
}
function sendInput(record, extra = {}) { return { reviewToken: record.reviewToken, shareAcknowledged: true, ...extra }; }

// 2026-11-06 release review, unit tier: real service/API entry with in-memory I/O.
// Existing selection tests bound tokens but never rejected indistinguishable names.
// Minimum failure: two different IDs with the same visible name and no email;
// include incomplete pages and recovered old previews so UI-only blocking cannot pass.
test('indistinguishable or incomplete name identities cannot be previewed, restored or sent', async function () {
  for (const mode of ['same-page', 'first-page', 'next-page']) {
    const f = fixture();
    f.controls.contacts = mode === 'same-page'
      ? [{ open_id: 'ou_person1', name: '同名同事' }, { open_id: 'ou_person2', name: '同名同事' }]
      : [{ open_id: 'ou_person1', name: '同名同事' }];
    f.controls.hasMore = mode === 'first-page';
    await f.service.prepare({ requestId: f.id, ...SUMMARY }, SESSION);
    const result = await f.service.search(f.id, SESSION, { accountId: 'account-a', query: '同事', ...(mode === 'next-page' ? { pageToken: 'next-page' } : {}) });
    await assert.rejects(f.service.review(f.id, SESSION, { accountId: 'account-a', selectionToken: result.users[0].selectionToken }), { code: 'AMBIGUOUS_RECIPIENT' });
    assert.equal(result.users[0].selectable, false);
    assert.equal(f.sends().length, 0);
  }
  const f = fixture(), ready = await f.ready(), path = `helping/requests/${f.id}.json`;
  const old = JSON.parse(f.files.get(path)); old.recipient.email = '';
  for (const person of old.contactSearch.users) person.email = '';
  f.files.set(path, JSON.stringify(old));
  const restored = f.newService(), view = restored.view(await restored.read(f.id, SESSION));
  assert.equal(view.recipientSelectionRequired, true); assert.equal(view.reviewToken, null); assert.equal(view.message, null);
  await assert.rejects(restored.review(f.id, SESSION, { accountId: 'account-a' }), { code: 'AMBIGUOUS_RECIPIENT' });
  await assert.rejects(restored.send(f.id, SESSION, sendInput(ready)), { code: 'AMBIGUOUS_RECIPIENT' });
  assert.equal(f.sends().length, 0); assert.equal((await restored.read(f.id, SESSION)).recipient.openId, 'ou_person2');
  old.state = 'unknown'; old.firstAttempt = f.controls.time;
  old.payload = { receive_id: old.recipient.openId, msg_type: 'post', uuid: f.id, content: JSON.stringify(messageContent(old)) };
  f.files.set(path, JSON.stringify(old));
  assert.equal(restored.view(await restored.read(f.id, SESSION)).canRetry, false);
  await assert.rejects(restored.send(f.id, SESSION, sendInput(ready, { retrySameRequest: true })), { code: 'AMBIGUOUS_RECIPIENT' });
  assert.deepEqual((await restored.read(f.id, SESSION)).payload, old.payload); assert.equal(f.sends().length, 0);
  // A complete unique name remains usable even when Feishu cannot return email.
  const unique = fixture(); unique.controls.contacts = [{ open_id: 'ou_unique', name: '唯一同事' }];
  await unique.service.prepare({ requestId: unique.id, ...SUMMARY }, SESSION);
  await unique.service.bindSharing(unique.id, SESSION, { sourceSessionId: SESSION, sharedTaskId: 'shared-task', invitationLink: LINK });
  const only = await unique.service.search(unique.id, SESSION, { accountId: 'account-a', query: '唯一同事' });
  const preview = await unique.service.review(unique.id, SESSION, { accountId: 'account-a', selectionToken: only.users[0].selectionToken });
  assert.equal((await unique.service.send(unique.id, SESSION, sendInput(preview))).state, 'sent');
  assert.equal(unique.sends().length, 1);
});

// 2026-11-06 release review, unit tier: advancing the injected clock during an
// awaited identity read / intent write must stop the second POST. Previous tests
// only expired the window before send() began; no real sleeps or remote messages.
test('retry rechecks its original deadline after identity and durable intent waits', async function () {
  for (const wait of ['identity', 'storage']) {
    const f = fixture(), draft = await f.ready(); f.controls.timeout = true;
    const unknown = await f.service.send(f.id, SESSION, sendInput(draft));
    f.controls.timeout = false; f.controls.time = unknown.firstAttempt + 54 * 60000;
    const advance = function () { f.controls.time = unknown.firstAttempt + 61 * 60000; };
    if (wait === 'identity') f.controls.afterIdentity = advance;
    else f.controls.afterWrite = advance;
    await assert.rejects(f.service.send(f.id, SESSION, sendInput(draft, { retrySameRequest: true })), { code: 'RESULT_UNKNOWN' });
    assert.equal(f.sends().length, 1);
    const saved = await f.newService().read(f.id, SESSION);
    assert.equal(saved.state, 'unknown'); assert.equal(saved.firstAttempt, unknown.firstAttempt);
    assert.deepEqual(saved.payload, unknown.payload);
  }
});

test('real flow preserves selected identity, exact rich text and returned message IDs; duplicate concurrent clicks send once', async function () {
  const f = fixture(), draft = await f.ready();
  const [first, second] = await Promise.all([f.service.send(f.id, SESSION, sendInput(draft), 'call-send'), f.service.send(f.id, SESSION, sendInput(draft), 'call-send-2')]);
  assert.equal(f.sends().length, 1); assert.equal(first.state, 'sent'); assert.equal(second.receipt.messageId, 'om_sent1');
  const request = f.sends()[0], payload = JSON.parse(request.body), content = JSON.parse(payload.content);
  assert.equal(request.authAccount, 'account-a'); assert.equal(request.callId, 'call-send'); assert.equal(payload.receive_id, 'ou_person2'); assert.equal(payload.uuid, f.id);
  assert.equal(content.zh_cn.content[1][0].href, LINK); assert.match(content.zh_cn.content[2][0].text, /满仓/);
  const resumed = f.newService(); assert.equal((await resumed.send(f.id, SESSION, sendInput(draft))).receipt.chatId, 'oc_target1'); assert.equal(f.sends().length, 1);
});
test('draft re-entry is idempotent, conflicts and foreign-task access cannot overwrite or send', async function () {
  const f = fixture(), input = { requestId: f.id, ...SUMMARY };
  const first = await f.service.prepare(input, SESSION), second = await f.service.prepare(input, SESSION);
  assert.equal(first.id, second.id);
  const updated = await f.service.prepare({ ...input, title: '最新会话标题' }, SESSION); assert.equal(updated.fields.title, '最新会话标题');
  await assert.rejects(f.service.prepare(input, 'another-task'), { code: 'REQUEST_CONFLICT' });
  await assert.rejects(f.service.read(f.id, 'another-task'), { code: 'NOT_FOUND' });
  await assert.rejects(f.service.send(f.id, 'another-task', {}), { code: 'NOT_FOUND' });
  assert.equal(f.sends().length, 0);
});
test('normal session deep links, malformed invitations and wrong originating tasks are rejected', async function () {
  for (const link of ['cindy://session/source-task', 'https://example.test/session/source-task', LINK + '&x=1', LINK.replace('https:', 'javascript:'), LINK.replace('relay.', 'user:password@relay.')])
    assert.throws(function () { invitation(link); });
  assert.equal(invitation(LINK), LINK);
  const f = fixture(); await f.service.prepare({ requestId: f.id, ...SUMMARY }, SESSION);
  await assert.rejects(f.service.bindSharing(f.id, SESSION, { sourceSessionId: 'other', invitationLink: LINK, sharedTaskId: 'shared-task' }), { code: 'SESSION_MISMATCH' });
});
test('missing native invitation shows a saved draft preview but cannot send', async function () {
  const f = fixture(); await f.service.prepare({ requestId: f.id, ...SUMMARY }, SESSION);
  const search = await f.service.search(f.id, SESSION, { accountId: 'account-a', query: '同事' });
  const reviewed = await f.service.review(f.id, SESSION, { note: '请关注容量边界', accountId: 'account-a', selectionToken: search.users[0].selectionToken });
  assert.equal(reviewed.reviewToken, null); assert.equal((await f.newService().read(f.id, SESSION)).note, '请关注容量边界');
  const view = f.service.view(reviewed);
  assert.match(JSON.stringify(view.message), /请关注容量边界/);
  assert.match(JSON.stringify(view.message), /共享入口尚未生成/);
  assert.equal(view.message.zh_cn.content.flat().some(function (part) { return part.tag === 'a'; }), false);
  assert.throws(function () { messageContent(reviewed); }, { code: 'INVITATION_REQUIRED' });
  await assert.rejects(f.service.send(f.id, SESSION, sendInput(reviewed)), { code: 'INVITATION_REQUIRED' }); assert.equal(f.sends().length, 0);
  const resumed = f.newService();
  assert.deepEqual(resumed.view(await resumed.read(f.id, SESSION)).message, view.message);
});

test('attaching a real invitation replaces the draft placeholder and still requires a fresh send preview', async function () {
  const f = fixture(); await f.service.prepare({ requestId: f.id, ...SUMMARY }, SESSION);
  const search = await f.service.search(f.id, SESSION, { accountId: 'account-a', query: '同事' });
  await f.service.review(f.id, SESSION, { accountId: 'account-a', selectionToken: search.users[0].selectionToken, note: '保留补充' });
  const bound = await f.service.bindSharing(f.id, SESSION, { sourceSessionId: SESSION, sharedTaskId: 'shared-task', invitationLink: LINK });
  assert.equal(bound.reviewToken, null);
  const beforeReview = f.service.view(bound);
  assert.equal(beforeReview.message.zh_cn.content[1][0].href, LINK);
  assert.doesNotMatch(JSON.stringify(beforeReview.message), /共享入口尚未生成/);
  await assert.rejects(f.service.send(f.id, SESSION, sendInput(bound)), { code: 'REVIEW_REQUIRED' });
  const ready = await f.service.review(f.id, SESSION, { accountId: 'account-a', note: bound.note });
  await f.service.send(f.id, SESSION, sendInput(ready));
  assert.equal(f.sends().length, 1); assert.match(f.sends()[0].body, /保留补充/);
});
test('selection belongs to exact account, request and task; no automatically picked same-name candidate', async function () {
  const f = fixture(); await f.service.prepare({ requestId: f.id, ...SUMMARY }, SESSION);
  const candidates = await f.service.search(f.id, SESSION, { accountId: 'account-a', query: '同事' });
  assert.equal(candidates.users.length, 2);
  await assert.rejects(f.service.review(f.id, SESSION, { accountId: 'account-a' }), { code: 'RECIPIENT_REQUIRED' });
  f.controls.time += 31 * 60000;
  await assert.rejects(f.service.review(f.id, SESSION, { accountId: 'account-a', selectionToken: candidates.users[0].selectionToken }), { code: 'SELECTION_EXPIRED' });
});
test('latest contact page survives service restart without network calls or repeated writes; tokens remain request scoped', async function () {
  const f = fixture(); await f.service.prepare({ requestId: f.id, ...SUMMARY, recipientQuery: '同事' }, SESSION);
  const candidates = await f.service.search(f.id, SESSION, { accountId: 'account-a', query: '同事' });
  const persisted = f.files.get(`helping/requests/${f.id}.json`), before = f.calls.length;
  const restored = f.newService();
  for (let i = 0; i < 10; i++) {
    const view = restored.view(await restored.read(f.id, SESSION));
    assert.equal(view.contactSearch.query, '同事'); assert.equal(view.contactSearch.expired, false);
    assert.equal(view.contactSearch.users[1].selectionToken, candidates.users[1].selectionToken);
  }
  assert.equal(f.calls.length, before); assert.equal(f.files.get(`helping/requests/${f.id}.json`), persisted);
  const otherId = randomUUID(); await restored.prepare({ requestId: otherId, ...SUMMARY }, SESSION);
  await assert.rejects(restored.review(otherId, SESSION, { accountId: 'account-a', selectionToken: candidates.users[1].selectionToken }), { code: 'SELECTION_EXPIRED' });
  const reviewed = await restored.review(f.id, SESSION, { accountId: 'account-a', selectionToken: candidates.users[1].selectionToken });
  assert.equal(reviewed.recipient.openId, 'ou_person2');
  const next = await restored.search(f.id, SESSION, { accountId: 'account-a', query: '其他同事' });
  assert.notEqual(next.users[1].selectionToken, candidates.users[1].selectionToken);
  await assert.rejects(restored.review(f.id, SESSION, { accountId: 'account-a', selectionToken: candidates.users[1].selectionToken }), { code: 'SELECTION_EXPIRED' });
});

test('expired or backward-clock cached candidates cannot be selected; changing intended person clears cache', async function () {
  const f = fixture(); await f.service.prepare({ requestId: f.id, ...SUMMARY, recipientQuery: '同事' }, SESSION);
  const result = await f.service.search(f.id, SESSION, { accountId: 'account-a', query: '同事' });
  const createdAt = f.controls.time;
  for (const time of [createdAt - 1, createdAt + 30 * 60000]) {
    f.controls.time = time;
    const view = f.service.view(await f.service.read(f.id, SESSION));
    assert.equal(view.contactSearch.expired, true); assert.deepEqual(view.contactSearch.users, []);
    await assert.rejects(f.service.review(f.id, SESSION, { accountId: 'account-a', selectionToken: result.users[0].selectionToken }), { code: 'SELECTION_EXPIRED' });
  }
  await f.service.prepare({ requestId: f.id, ...SUMMARY, recipientQuery: '另一同事' }, SESSION);
  assert.equal(f.service.view(await f.service.read(f.id, SESSION)).contactSearch, null);
});

test('send requires current preview and sharing acknowledgement; meaningful edits invalidate only the affected review', async function () {
  const f = fixture(), first = await f.ready();
  await assert.rejects(f.service.send(f.id, SESSION, sendInput(first, { shareAcknowledged: false })), { code: 'REVIEW_REQUIRED' });
  const unchanged = await f.service.review(f.id, SESSION, { accountId: 'account-a' }); assert.equal(unchanged.reviewToken, first.reviewToken);
  const changed = await f.service.review(f.id, SESSION, { note: '还请关注回收后的数量', accountId: 'account-a' });
  await assert.rejects(f.service.send(f.id, SESSION, sendInput(first)), { code: 'REVIEW_REQUIRED' });
  assert.notEqual(changed.reviewToken, first.reviewToken); assert.equal(f.sends().length, 0); assert.match(SHARE_NOTICE, /完整历史/);
});
test('revoked permissions and changed sender are rejected before any send', async function () {
  const f = fixture(), draft = await f.ready();
  f.controls.scopeStale = true; await assert.rejects(f.service.send(f.id, SESSION, sendInput(draft)), { code: 'AUTH_REQUIRED' });
  f.controls.scopeStale = false; f.controls.sender = 'ou_someone_else';
  await assert.rejects(f.service.send(f.id, SESSION, sendInput(draft)), { code: 'IDENTITY_CHANGED' }); assert.equal(f.sends().length, 0);
});
test('intent write failure prevents external effect and read failure is never interpreted as an empty store', async function () {
  const f = fixture(), draft = await f.ready(); f.controls.failWrite = true;
  await assert.rejects(f.service.send(f.id, SESSION, sendInput(draft)), { code: 'STORAGE_UNAVAILABLE' }); assert.equal(f.sends().length, 0);
  f.controls.failRead = true; await assert.rejects(f.service.read(f.id, SESSION), { code: 'STORAGE_UNAVAILABLE' });
});
test('unknown send survives restart; explicit retry freezes UUID/body/identity and does not re-authorize edits', async function () {
  const f = fixture(), draft = await f.ready(); f.controls.timeout = true;
  const unknown = await f.service.send(f.id, SESSION, sendInput(draft)); assert.equal(unknown.state, 'unknown');
  assert.doesNotMatch(unknown.error.message, /sensitive/);
  const resumed = f.newService();
  await assert.rejects(resumed.send(f.id, SESSION, sendInput(draft)), { code: 'RESULT_UNKNOWN' });
  await assert.rejects(resumed.review(f.id, SESSION, { accountId: 'account-a' }), { code: 'ALREADY_ATTEMPTED' });
  f.controls.timeout = false;
  const sent = await resumed.send(f.id, SESSION, sendInput(draft, { retrySameRequest: true }));
  assert.equal(sent.state, 'sent'); assert.equal(f.sends().length, 2); assert.equal(f.sends()[0].body, f.sends()[1].body);
});
test('retry beyond deduplication window is blocked even after restarting', async function () {
  const f = fixture(), draft = await f.ready(); f.controls.timeout = true; await f.service.send(f.id, SESSION, sendInput(draft));
  f.controls.time += 55 * 60000;
  await assert.rejects(f.newService().send(f.id, SESSION, sendInput(draft, { retrySameRequest: true })), { code: 'RESULT_UNKNOWN' });
  assert.equal(f.sends().length, 1);
});
test('acceptance followed by local receipt failure is reported with actual message ID and durable unknown intent', async function () {
  const f = fixture(), draft = await f.ready(); f.controls.failSentWrite = true;
  await assert.rejects(f.service.send(f.id, SESSION, sendInput(draft)), function (error) { return error.code === 'RECEIPT_NOT_SAVED' && error.message.includes('om_sent1'); });
  assert.equal((await f.newService().read(f.id, SESSION)).state, 'unknown'); assert.equal(f.sends().length, 1);
});
test('receipt from another sender, a bot or another message type remains unknown', async function () {
  for (const receiptOverride of [
    { sender: { id_type: 'open_id', sender_type: 'user', id: 'ou_other' } },
    { sender: { id_type: 'app_id', sender_type: 'app', id: 'cli_bot' } },
    { msg_type: 'text' }
  ]) {
    const f = fixture(), draft = await f.ready(); f.controls.receiptOverride = receiptOverride;
    const result = await f.service.send(f.id, SESSION, sendInput(draft));
    assert.equal(result.state, 'unknown'); assert.equal(result.receipt, undefined);
    assert.equal(result.error.code, 'RECEIPT_IDENTITY_UNKNOWN'); assert.match(result.error.message, /om_sent1/);
    assert.equal((await f.newService().read(f.id, SESSION)).state, 'unknown');
    assert.equal(f.sends().length, 1);
  }
});
test('clock moving backwards never opens the retry window', async function () {
  const f = fixture(), draft = await f.ready(); f.controls.timeout = true;
  const original = await f.service.send(f.id, SESSION, sendInput(draft));
  f.controls.time--;
  assert.equal(f.service.view(original).canRetry, false);
  await assert.rejects(f.newService().send(f.id, SESSION, sendInput(draft, { retrySameRequest: true })), { code: 'RESULT_UNKNOWN' });
  assert.equal(f.sends().length, 1);
});
test('HTTP failure, malformed success and truncated response never count as sent or leak backend body', async function () {
  for (const mode of [{ status: 429, code: 99991400 }, { status: 403, code: 230027 }, { status: 500, code: 0 }, { invalidReceipt: true }, { truncated: true }]) {
    const f = fixture(), draft = await f.ready(); Object.assign(f.controls, mode);
    const result = await f.service.send(f.id, SESSION, sendInput(draft));
    assert.equal(result.state, 'unknown'); assert.equal(result.receipt, undefined); assert.doesNotMatch(result.error.message, /not safe/); assert.equal(f.sends().length, 1);
  }
});
test('human answer is explicitly user-provided, persists and makes no extra network or sharing calls', async function () {
  const f = fixture(), draft = await f.ready(); await f.service.send(f.id, SESSION, sendInput(draft)); const count = f.calls.length;
  const resolved = await f.service.resolve(f.id, SESSION, '对方确认沿用邮件兜底。');
  assert.equal(resolved.state, 'resolved'); assert.equal(resolved.resolution.source, 'user-provided'); assert.equal(f.calls.length, count);
  assert.equal((await f.newService().read(f.id, SESSION)).sharing.invitationLink, LINK);
});

test('Agent supplies context while title and user supplement stay optional', async function () {
  const f = fixture(); await f.service.prepare({ requestId: f.id, summary: SUMMARY.summary }, SESSION);
  await f.service.bindSharing(f.id, SESSION, { sourceSessionId: SESSION, sharedTaskId: 'shared-task', invitationLink: LINK });
  const search = await f.service.search(f.id, SESSION, { accountId: 'account-a', query: '同事' });
  const reviewed = await f.service.review(f.id, SESSION, { accountId: 'account-a', selectionToken: search.users[0].selectionToken, note: '   ' });
  assert.equal(reviewed.note, ''); assert.doesNotMatch(JSON.stringify(f.service.view(reviewed)), /待补充|当前目标|已尝试/);
  assert.equal(f.service.view(reviewed).message.zh_cn.content[1][0].href, LINK);
  const sent = await f.service.send(f.id, SESSION, sendInput(reviewed));
  assert.equal(sent.state, 'sent'); assert.doesNotMatch(JSON.parse(f.sends()[0].body).content, /附加补充/);
});

test('agent refreshes an unsent context without erasing user supplement; old preview can no longer send', async function () {
  const f = fixture(); await f.ready();
  const reviewed = await f.service.review(f.id, SESSION, { accountId: 'account-a', note: '请重点看重试顺序。' });
  const updated = await f.service.prepare({ requestId: f.id, ...SUMMARY, summary: 'Agent 已从当前会话补充了最新结论。' }, SESSION);
  assert.equal(updated.note, '请重点看重试顺序。'); assert.equal(updated.reviewToken, null);
  await assert.rejects(f.service.send(f.id, SESSION, sendInput(reviewed)), { code: 'REVIEW_REQUIRED' });
  const preview = await f.service.review(f.id, SESSION, { accountId: 'account-a', note: updated.note });
  assert.match(JSON.stringify(f.service.view(preview).message), /最新结论/);
  await f.service.send(f.id, SESSION, sendInput(preview));
  await assert.rejects(f.service.prepare({ requestId: f.id, ...SUMMARY }, SESSION), { code: 'ALREADY_ATTEMPTED' });
});

test('legacy draft requires a new invitation preview; legacy unknown retry uses its exact frozen message', async function () {
  const f = fixture(), ready = await f.ready();
  const path = `helping/requests/${f.id}.json`, old = JSON.parse(f.files.get(path));
  old.fields = { title: '向同事求助（待补充具体问题）', goal: '待补充：当前目标', blocker: '待补充：问题', tried: '本轮尚未提供', question: '待补充：需要帮助什么' };
  old.reviewFormat = 'current-session-invitation'; delete old.note;
  // Legacy questionnaire placeholders and the 2.4.5 generated fallback both need
  // Agent repair; merely clicking preview must not make an empty invitation sendable.
  for (const legacyFields of [old.fields, { title: '当前会话', summary: '邀请你加入当前会话，一起查看上下文并协助处理。' }]) {
    old.fields = legacyFields;
    f.files.set(path, JSON.stringify(old));
    const view = f.service.view(await f.service.read(f.id, SESSION));
    assert.equal(view.summaryRequired, true); assert.equal(view.message, null);
    assert.equal(view.reviewToken, null); assert.doesNotMatch(view.fields.summary, /待补充/); assert.equal(view.fields.title, '当前会话');
    await assert.rejects(f.service.review(f.id, SESSION, { accountId: 'account-a' }), { code: 'SUMMARY_REQUIRED' });
    await assert.rejects(f.service.send(f.id, SESSION, sendInput(ready)), { code: 'SUMMARY_REQUIRED' });
    assert.equal(f.sends().length, 0);
  }
  old.fields = SUMMARY;
  for (const format of ['current-session-invitation', 'current-session-invitation-context-v2']) {
    old.reviewFormat = format;
    f.files.set(path, JSON.stringify(old));
    assert.equal(f.service.view(await f.service.read(f.id, SESSION)).summaryRequired, false);
    assert.equal(f.service.view(await f.service.read(f.id, SESSION)).reviewToken, null);
    await assert.rejects(f.service.send(f.id, SESSION, sendInput(ready)), { code: 'REVIEW_REQUIRED' });
  }
  assert.ok((await f.service.review(f.id, SESSION, { accountId: 'account-a' })).reviewToken);
  const originalPost = { zh_cn: { title: '旧版本原消息', content: [[{ tag: 'text', text: `旧版本正文，重试不能替换。求助编号：${f.id}` }]] } };
  old.state = 'unknown'; old.firstAttempt = f.controls.time;
  old.fields = { title: '旧会话', summary: '邀请你加入当前会话，一起查看上下文并协助处理。' };
  old.payload = { receive_id: 'ou_person2', msg_type: 'post', content: JSON.stringify(originalPost), uuid: f.id };
  f.files.set(path, JSON.stringify(old));
  assert.equal(f.service.view(await f.service.read(f.id, SESSION)).summaryRequired, false);
  assert.deepEqual(f.service.view(await f.service.read(f.id, SESSION)).message, originalPost);
  const sent = await f.service.send(f.id, SESSION, sendInput(ready, { retrySameRequest: true }));
  assert.equal(sent.state, 'sent'); assert.equal(f.sends()[0].body, JSON.stringify(old.payload));
});
