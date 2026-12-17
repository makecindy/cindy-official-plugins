import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createHost } from './host-harness.mjs';

function mock() {
  const calls = [], controls = { searchFailure: false, incompleteSearch: false, sender: 'ou_owner', profileFailure: false,
    emailData: { items: [], has_more: false },
    searchUsers: [{ name: '同事', open_id: 'ou_target' }], profileItems: [{ name: '同事', open_id: 'ou_target', email: 'colleague@example.test' }] };
  const host = createHost({ accounts: [{ id: 'account-a', label: '原默认账号', status: 'connected' }, { id: 'account-b', label: '选定账号', status: 'connected' }],
    fetcher: async function (request) {
      calls.push(structuredClone(request));
      const url = new URL(request.url); let data;
      if (url.pathname.endsWith('/user_info')) data = { open_id: controls.sender, name: '本人', tenant_key: 'tenant-a' };
      else if (url.pathname.endsWith('/search/v1/user')) {
        if (controls.searchFailure) return { ok: true, status: 403, body: JSON.stringify({ code: 99991672, msg: 'private upstream detail' }) };
        data = { users: controls.searchUsers, ...(controls.incompleteSearch ? {} : { has_more: false }) };
      } else if (url.pathname.endsWith('/contact/v3/users/search')) {
        if (controls.searchFailure) return { ok: true, status: 403, body: JSON.stringify({ code: 99991672, msg: 'private upstream detail' }) };
        data = controls.emailData;
      } else if (url.pathname.endsWith('/contact/v3/users/batch')) {
        if (controls.profileFailure) return { ok: true, status: 403, body: JSON.stringify({ code: 99991672, msg: 'private profile detail' }) };
        data = { items: controls.profileItems };
      } else if (url.pathname.endsWith('/contact/v3/users')) data = { items: [{ name: '目标同事', open_id: 'ou_target' }], has_more: false };
      else if (url.pathname.endsWith('/contact/v3/users/ou_target')) data = { user: { name: '同事', open_id: 'ou_target' } };
      else if (url.pathname.includes('/im/v1/messages')) {
        const body = JSON.parse(request.body);
        data = { message_id: 'om_receipt', chat_id: 'oc_chat', msg_type: body.msg_type, sender: { id_type: 'open_id', sender_type: 'user', id: controls.sender } };
      } else throw new Error(`Unexpected URL ${request.url}`);
      return { ok: true, status: 200, body: JSON.stringify({ code: 0, data }) };
    }
  });
  return { ...host, calls, controls };
}
const summary = { title: '回收流程边界', summary: '当前正在核对满仓时的回收流程，容量不足时是否应转邮件尚未确认。希望明确一致的处理规则，请协助核对邮件兜底条件。' };

// User request (2026-11-05): remove sandbox-only self-invites. Built tool route,
// integration tier: same sender/recipient must never produce a new message,
// including an already stored draft or unknown intent from the sandbox versions.
for (const self of [false, true]) test(self ? 'full built tool route rejects self-invites including saved drafts and unknown intents' : 'full built tool route sends via selected connected account, persists isolated data and reopens without resend', async function () {
  const h = mock(), requestId = randomUUID();
  if (self) h.controls.sender = 'ou_target';
  let result = (await h.rpc('help_prepare', { requestId, ...summary })).result;
  assert.equal(result._meta.form.sharing, null); assert.equal(h.calls.length, 0);
  result = (await h.rpc('help_attach_invitation', { requestId, sourceSessionId: 'task-a', sharedTaskId: 'shared-a', invitationLink: `https://relay.example.test/shared-task/join#${'A'.repeat(43)}` })).result;
  const people = (await h.rpc('help_search_people', { requestId, accountId: 'account-b', query: '同事' })).result.structuredContent;
  result = (await h.rpc('help_review', { requestId, accountId: 'account-b', selectionToken: people.users[0].selectionToken })).result;
  if (self) {
    assert.equal(result.structuredContent.errorCode, 'SELF_REQUEST');
    assert.equal(h.calls.some(function (r) { return r.url.includes('/im/v1/messages'); }), false);
    // Persist a once-valid review, then restore a sandbox record with the same
    // sender and recipient. An old token must not bypass the send-time check.
    h.controls.sender = 'ou_owner';
    const reviewed = (await h.rpc('help_review', { requestId, accountId: 'account-b', selectionToken: people.users[0].selectionToken })).result;
    const path = `helping/requests/${requestId}.json`, saved = JSON.parse(h.files.get(path));
    saved.sender.openId = 'ou_target'; h.controls.sender = 'ou_target';
    const send = { requestId, reviewToken: reviewed._meta.form.reviewToken, shareAcknowledged: true, retrySameRequest: true };
    for (const state of ['draft', 'unknown']) {
      saved.state = state;
      if (state === 'unknown') {
        saved.firstAttempt = Date.now();
        saved.payload = { receive_id: 'ou_target', msg_type: 'post', content: JSON.stringify(reviewed._meta.form.message), uuid: requestId };
      }
      const original = JSON.stringify(saved); h.files.set(path, original);
      const denied = (await h.rpc('help_send', send)).result;
      assert.equal(denied.structuredContent.errorCode, 'SELF_REQUEST');
      assert.equal(h.files.get(path), original);
      assert.equal(h.calls.some(function (r) { return r.url.includes('/im/v1/messages'); }), false);
    }
    const restored = (await h.rpc('help_get', { requestId })).result;
    assert.equal(restored._meta.form.canRetry, false);
    assert.deepEqual(restored._meta.form.message, JSON.parse(saved.payload.content));
    saved.state = 'sent'; saved.receipt = { messageId: 'om_original', chatId: 'oc_original' }; h.files.set(path, JSON.stringify(saved));
    assert.equal((await h.rpc('help_send', send)).result.structuredContent.messageId, 'om_original');
    assert.equal(h.calls.some(function (r) { return r.url.includes('/im/v1/messages'); }), false);
    return;
  }
  assert.equal(result._meta.form.recipient.email, 'colleague@example.test');
  // User report (2026-11-05): recipients need the problem and requested help,
  // not just an invitation. Built-route integration checks preview -> wire text.
  const preview = result._meta.form.message;
  assert.equal(preview.zh_cn.title, '邀请协助');
  assert.equal(preview.zh_cn.content[2][0].text, summary.summary);
  assert.equal(preview.zh_cn.content[1][0].text, '加入会话，一起协助');
  assert.doesNotMatch(JSON.stringify(preview), /原生会话|原会话/);
  assert.equal(JSON.stringify(preview).includes(requestId), false);
  const input = { requestId, reviewToken: result._meta.form.reviewToken, shareAcknowledged: true };
  assert.ok(input.reviewToken);
  assert.equal(h.calls.filter(function (r) { return r.method === 'POST'; }).length, 0);
  const denied = await h.rpc('help_send', { ...input, shareAcknowledged: false });
  assert.equal(denied.result.structuredContent.errorCode, 'REVIEW_REQUIRED');
  assert.equal(h.calls.filter(function (r) { return r.method === 'POST'; }).length, 0);
  const [sent, duplicate] = await Promise.all([h.rpc('help_send', input), h.rpc('help_send', input)]);
  assert.equal(sent.result.structuredContent.state, 'sent'); assert.equal(duplicate.result.structuredContent.messageId, 'om_receipt');
  const sends = h.calls.filter(function (r) { return r.method === 'POST'; }); assert.equal(sends.length, 1);
  assert.ok(h.calls.every(function (r) { return r.authAccount === 'account-b'; }));
  assert.equal(JSON.parse(sends[0].body).uuid, requestId);
  assert.equal(JSON.parse(sends[0].body).receive_id, 'ou_target');
  assert.deepEqual(JSON.parse(JSON.parse(sends[0].body).content), preview);
  assert.deepEqual([...h.files.keys()], [`helping/requests/${requestId}.json`]);
  const reopened = (await h.rpc('help_get', { requestId })).result;
  assert.equal(reopened.structuredContent.messageId, 'om_receipt');
  assert.equal(reopened._meta.form.recipient.email, 'colleague@example.test');
  assert.deepEqual(reopened._meta.form.message, preview);
  const count = h.calls.length;
  const answered = (await h.rpc('help_record_answer', { requestId, summary: '同事确认按原方案执行。' })).result;
  assert.equal(answered.structuredContent.state, 'resolved'); assert.equal(h.calls.length, count);
  assert.equal((await h.rpc('help_get', { requestId }, 'other-task')).result.structuredContent.errorCode, 'NOT_FOUND');
});

test('help app actions are absent from generic dispatcher; context is mandatory and help catalog is discoverable', async function () {
  const h = mock();
  for (const name of ['help_send', 'help_review', 'help_list_accounts', 'help_search_people', 'help_attach_invitation']) {
    const result = await h.rpc('call_tool', { name, args: {} });
    assert.equal(result.ok, false);
  }
  assert.equal(h.calls.length, 0);
  const missing = await h.rpc('help_prepare', { requestId: randomUUID(), ...summary }, null);
  assert.equal(missing.result.structuredContent.errorCode, 'INVALID_INPUT');
  // Missing/blank Agent summary must fail before saving an empty invitation.
  // Existing coverage allowed a generic fallback; no user questionnaire is added.
  for (const empty of [undefined, '   ', '邀请你加入当前会话，一起查看上下文并协助处理。']) {
    const omitted = await h.rpc('help_prepare', { requestId: randomUUID(), summary: empty });
    assert.equal(omitted.result.structuredContent.errorCode, 'SUMMARY_REQUIRED');
    assert.match(omitted.result.content[0].text, /Agent/);
  }
  assert.equal(h.files.size, 0); assert.equal(h.calls.length, 0);
  const requestId = randomUUID();
  await h.rpc('help_prepare', { requestId, ...summary });
  const storedPath = `helping/requests/${requestId}.json`;
  const legacy = JSON.parse(h.files.get(storedPath));
  legacy.fields.summary = '邀请你加入当前会话，一起查看上下文并协助处理。';
  h.files.set(storedPath, JSON.stringify(legacy));
  const restored = (await h.rpc('help_get', { requestId })).result;
  assert.equal(restored.structuredContent.summaryRequired, true);
  assert.match(restored.content[0].text, /help_prepare/);
  assert.equal(restored._meta.form.summaryRequired, true);
  await h.rpc('help_prepare', { requestId, ...summary });
  assert.equal((await h.rpc('help_get', { requestId })).result.structuredContent.summaryRequired, false);
  const all = await h.rpc('list_tools'); assert.ok(all.result.categories.help);
  const catalog = await h.rpc('list_tools', { category: 'help' });
  assert.ok(catalog.result.tools.includes('help_prepare')); assert.ok(!catalog.result.tools.includes('help_send'));
});

test('ordinary text sends and thread replies retain original payloads, default account and UUID', async function () {
  const h = mock();
  let reply = await h.rpc('call_tool', { name: 'im_send_message', args: { receive_id: 'oc_group', receive_id_type: 'chat_id', content: '普通消息', uuid: 'legacy-id' } });
  assert.equal(reply.ok, true);
  assert.equal(h.calls[0].authAccount, undefined);
  assert.deepEqual(JSON.parse(h.calls[0].body), { receive_id: 'oc_group', msg_type: 'text', content: JSON.stringify({ text: '普通消息' }), uuid: 'legacy-id' });
  reply = await h.rpc('call_tool', { name: 'im_send_message', args: { message_id: 'om_old', content: '回复', uuid: 'reply-id' } });
  assert.equal(reply.ok, true); assert.ok(h.calls[1].url.endsWith('/im/v1/messages/om_old/reply'));
  assert.deepEqual(JSON.parse(h.calls[1].body), { msg_type: 'text', content: JSON.stringify({ text: '回复' }), reply_in_thread: true, uuid: 'reply-id' });
  await h.rpc('call_tool', { name: 'im_send_message', args: { message_id: 'om_old', content: '主聊天回复', reply_in_thread: false } });
  assert.equal(JSON.parse(h.calls[2].body).reply_in_thread, false);
});

test('shared search uses GET, exact lookup and legacy fallback still work; helping never enumerates contacts', async function () {
  const h = mock();
  let reply = await h.rpc('call_tool', { name: 'contact_search', args: { query: '同事&x=1' } });
  assert.equal(reply.ok, true);
  assert.equal(h.calls[0].method, 'GET'); assert.equal(h.calls[0].body, undefined);
  assert.equal(new URL(h.calls[0].url).searchParams.get('query'), '同事&x=1');
  await h.rpc('call_tool', { name: 'contact_search', args: { open_id: 'ou_target' } });
  assert.ok(h.calls[1].url.includes('/contact/v3/users/ou_target?'));
  h.controls.searchFailure = true;
  reply = await h.rpc('call_tool', { name: 'contact_search', args: { query: '同事' } }); assert.equal(reply.ok, true);
  assert.ok(h.calls.at(-1).url.includes('/contact/v3/users?'));
  const id = randomUUID(); await h.rpc('help_prepare', { requestId: id, ...summary });
  const before = h.calls.length;
  const failed = await h.rpc('help_search_people', { requestId: id, accountId: 'account-a', query: '同事' });
  assert.equal(failed.result.isError, true); assert.equal(h.calls.length - before, 1);
  assert.doesNotMatch(JSON.stringify(failed), /private upstream detail/);
  h.controls.searchFailure = false; h.controls.incompleteSearch = true;
  const malformed = await h.rpc('help_search_people', { requestId: id, accountId: 'account-a', query: '同事' });
  assert.equal(malformed.result.structuredContent.errorCode, 'INVALID_RESPONSE');
});

test('contact emails use one selected-account batch and match canonical IDs, not name or response order', async function () {
  const h = mock(), requestId = randomUUID();
  h.controls.searchUsers.push({ name: '同事', open_id: 'ou_other' });
  h.controls.profileItems = [
    { name: '同事', open_id: 'ou_unrelated', email: 'unrelated@example.test' },
    { name: '同事', open_id: 'ou_other', email: 'personal@example.test', enterprise_email: 'other@example.test' },
    { name: '同事', open_id: 'ou_target', email: 'target@example.test' }
  ];
  await h.rpc('help_prepare', { requestId, ...summary });
  const result = (await h.rpc('help_search_people', { requestId, accountId: 'account-b', query: '同事' })).result;
  assert.deepEqual(result.structuredContent.users.map(function (user) { return [user.openId, user.email]; }), [
    ['ou_target', 'target@example.test'], ['ou_other', 'other@example.test']
  ]);
  assert.equal(h.calls.length, 2);
  const request = h.calls[1], url = new URL(request.url);
  assert.ok(h.calls.every(function (call) { return call.authAccount === 'account-b'; }));
  assert.equal(request.method, 'GET'); assert.equal(url.searchParams.get('user_id_type'), 'open_id');
  assert.deepEqual(url.searchParams.getAll('user_ids'), ['ou_target', 'ou_other']);
  h.calls.length = 0; h.controls.searchUsers = [];
  await h.rpc('help_search_people', { requestId, accountId: 'account-b', query: '未命中' });
  assert.equal(h.calls.length, 1);
});

test('unavailable profile email preserves search results without IDs becoming labels or automatic retries', async function () {
  const h = mock(), requestId = randomUUID();
  await h.rpc('help_prepare', { requestId, ...summary });
  for (const denied of [true, false]) {
    h.controls.profileFailure = denied;
    h.controls.profileItems = [{ open_id: 'ou_not_target', email: 'wrong@example.test' }];
    const start = h.calls.length;
    const result = (await h.rpc('help_search_people', { requestId, accountId: 'account-b', query: '同事' })).result;
    assert.equal(result.isError, undefined); assert.equal(result.structuredContent.users[0].email, '');
    assert.equal(h.calls.length - start, 2); assert.doesNotMatch(JSON.stringify(result), /private profile detail|wrong@example/);
  }
});

// User report: the prepared query "姓名（邮箱）" was sent to name-only search,
// producing no candidates. Tier: integration, built tool entry with Feishu transport replaced.
test('email and combined queries select only exact returned email identities on the chosen account', async function () {
  const h = mock(), requestId = randomUUID();
  await h.rpc('help_prepare', { requestId, ...summary });
  h.controls.emailData.items = [
    { id: 'ou_unrelated', meta_data: { name: '同事', mail_address: 'other@example.test' } },
    { id: 'ou_target', meta_data: { enterprise_mail_address: 'Colleague@Example.Test' } },
    { id: 'ou_unverified', name: 'colleague@example.test', meta_data: {} }
  ];
  for (const query of ['colleague@example.test', '同事（Colleague@Example.Test）', '同事 (colleague@example.test)', '同事 <colleague@example.test>']) {
    h.calls.length = 0;
    const result = (await h.rpc('help_search_people', { requestId, accountId: 'account-b', query })).result;
    assert.equal(result.isError, undefined);
    const [person] = result.structuredContent.users;
    assert.equal(result.structuredContent.users.length, 1);
    assert.equal(person.openId, 'ou_target'); assert.equal(person.name, '同事');
    assert.equal(person.email.toLowerCase(), 'colleague@example.test');
    assert.equal(h.calls.length, 2);
    assert.ok(h.calls.every(function (call) { return call.authAccount === 'account-b'; }));
    assert.equal(h.calls[0].method, 'POST');
    const url = new URL(h.calls[0].url);
    assert.equal(url.pathname, '/open-apis/contact/v3/users/search');
    assert.equal(url.searchParams.get('page_size'), '20'); assert.equal(url.searchParams.has('user_id_type'), false);
    assert.deepEqual(JSON.parse(h.calls[0].body), { query: 'colleague@example.test' });
    assert.deepEqual(new URL(h.calls[1].url).searchParams.getAll('user_ids'), ['ou_target']);
    const review = (await h.rpc('help_review', { requestId, accountId: 'account-b', selectionToken: person.selectionToken })).result;
    assert.equal(review._meta.form.recipient.openId, 'ou_target');
  }
  // Optional profile denial retains one exact identity and duplicate hits collapse
  // by ID. Different IDs with indistinguishable labels must never become choices.
  h.controls.profileFailure = true;
  h.controls.emailData.items.push({ id: 'ou_target', meta_data: { mail_address: 'colleague@example.test' } });
  const withoutProfile = (await h.rpc('help_search_people', { requestId, accountId: 'account-b', query: 'colleague@example.test' })).result;
  assert.equal(withoutProfile.structuredContent.users.length, 1);
  assert.equal(withoutProfile.structuredContent.users[0].name, '邮箱匹配联系人');
  h.controls.emailData.items.push({ id: 'ou_second', meta_data: { mail_address: 'colleague@example.test' } });
  const sameEmail = (await h.rpc('help_search_people', { requestId, accountId: 'account-b', query: 'colleague@example.test' })).result;
  assert.equal(sameEmail.structuredContent.errorCode, 'AMBIGUOUS_RECIPIENT');
  assert.equal(sameEmail.structuredContent.users, undefined);
  h.controls.profileFailure = false;
  h.controls.profileItems.push({ open_id: 'ou_second', name: '另一位同事' });
  const distinct = (await h.rpc('help_search_people', { requestId, accountId: 'account-b', query: 'colleague@example.test' })).result;
  assert.deepEqual(distinct.structuredContent.users.map(function (person) { return [person.openId, person.name]; }), [['ou_target', '同事'], ['ou_second', '另一位同事']]);
  h.calls.length = 0;
  h.controls.emailData = { items: [{ id: 'ou_wrong', meta_data: { mail_address: 'other@example.test' } }], has_more: true, page_token: 'next-page' };
  const empty = (await h.rpc('help_search_people', { requestId, accountId: 'account-b', query: 'colleague@example.test' })).result;
  assert.equal(empty.structuredContent.users.length, 0); assert.equal(empty.structuredContent.hasMore, true);
  await h.rpc('help_search_people', { requestId, accountId: 'account-b', query: 'colleague@example.test', pageToken: empty.structuredContent.pageToken });
  assert.equal(new URL(h.calls[1].url).searchParams.get('page_token'), 'next-page');
  assert.equal(h.calls.length, 2); // No name fallback, directory scan or profile lookup for unmatched IDs.
  h.controls.emailData = { items: [], has_more: true };
  assert.equal((await h.rpc('help_search_people', { requestId, accountId: 'account-b', query: 'colleague@example.test' })).result.structuredContent.errorCode, 'INVALID_RESPONSE');
  h.controls.searchFailure = true;
  const denied = (await h.rpc('help_search_people', { requestId, accountId: 'account-b', query: 'colleague@example.test' })).result;
  assert.equal(denied.structuredContent.errorCode, 'FEISHU_ERROR');
  assert.doesNotMatch(JSON.stringify(denied), /private upstream detail/);
  const before = h.calls.length;
  const ambiguous = (await h.rpc('help_search_people', { requestId, accountId: 'account-b', query: 'a@example.test b@example.test' })).result;
  assert.equal(ambiguous.structuredContent.errorCode, 'INVALID_INPUT'); assert.equal(h.calls.length, before);
  assert.ok(h.calls.every(function (call) { return new URL(call.url).pathname === '/open-apis/contact/v3/users/search'; }));
});

test('existing whoami and document operations remain registered and do not inherit helping account selection', async function () {
  const h = mock();
  const result = await h.rpc('call_tool', { name: 'whoami', args: {} });
  assert.equal(result.ok, true); assert.match(JSON.stringify(result), /ou_owner/);
  assert.equal(h.calls[0].authAccount, undefined);
  assert.ok(h.context.OPS.docx_read); assert.ok(Object.keys(h.context.OPS).length > 180);
});
