import { App } from '@modelcontextprotocol/ext-apps';
const app = new App({ name: '飞书邀请协助', version: __INVITATION_VERSION__ }, {}, { autoResize: true });
const controller = new AbortController();
function el(id) { return document.getElementById(id); }
function contactLabel(person) { return `${person.name} · ${person.email || '邮箱未提供'}`; }
let record, busy = false, fresh = false, selectionToken = '', pageToken = '', searchQuery = '', searchAccount = '', initialized = false;
function theme(context) {
  if (context.theme) document.documentElement.style.colorScheme = context.theme;
  for (const [key, value] of Object.entries(context.styles?.variables || {})) document.documentElement.style.setProperty(key, value);
}
async function call(name, values = {}) {
  const result = await app.callServerTool({ name, arguments: values }, {
    timeout: 30 * 60 * 1000, maxTotalTimeout: 30 * 60 * 1000, signal: controller.signal
  });
  if (controller.signal.aborted) throw new Error('页面已关闭。');
  if (result.isError) throw new Error(result.content?.find(function (item) { return item.type === 'text'; })?.text || '操作未完成，请重试原请求。');
  return result;
}
function controls() {
  const draft = record?.state === 'draft';
  el('editor').disabled = busy || !fresh || !draft;
  el('review').disabled = Boolean(record?.summaryRequired);
  el('refresh').disabled = busy || !record;
  el('ack').disabled = busy || !fresh || record?.summaryRequired || record?.recipientSelectionRequired || !['draft', 'unknown'].includes(record?.state) || (draft && !record.sharing);
  el('send').hidden = !draft;
  el('send').disabled = busy || !fresh || record?.summaryRequired || !record?.sharing || !record?.reviewToken || !el('ack').checked;
  el('retry').hidden = !record?.canRetry;
  el('retry').disabled = busy || !fresh || !el('ack').checked;
}
async function action(work) {
  if (busy) return;
  busy = true; controls();
  try { await work(); }
  catch (error) { if (!controller.signal.aborted) el('status').textContent = error.message || '操作未完成，请核对原请求。'; }
  finally { if (!controller.signal.aborted) { busy = false; controls(); } }
}
function render(next) {
  record = next;
  el('task-title').textContent = record.fields.title;
  el('context-summary').textContent = record.summaryRequired ? '协助摘要尚未补齐，需由 Agent 根据当前会话整理。' : record.fields.summary;
  el('note').value = record.note;
  if (record.accountId && fresh) {
    const option = [...el('account').options].find(function (item) { return item.value === record.accountId && !item.disabled; });
    el('account').value = option ? record.accountId : '';
    if (!option) {
      el('account-choice').hidden = false;
      el('sender-label').textContent = '原发送账号需要重新授权，请核对账号后继续。';
    }
  }
  el('chosen').textContent = record.recipient ? `${record.recipientSelectionRequired ? '原选择（需重新核对）' : '已选择'}：${contactLabel(record.recipient)}` : '';
  el('sharing').textContent = record.sharing ? '邀请已准备好：对方点击后将加入当前会话。'
    : '共享邀请尚未就绪，暂不能发送。需由 Agent 取得当前会话的共享邀请；不需要你补填问题资料。若当前 Cindy 不支持自动邀请，请更新执行此任务的电脑上的 Cindy 后继续。草稿会保留，飞书文档、消息等其他功能可继续使用。';
  el('preview').hidden = !record.message;
  const missingInvitation = record.state === 'draft' && !record.sharing;
  el('preview-title').textContent = missingInvitation ? '邀请草稿预览' : '实际发送内容';
  el('preview-blocked').hidden = !missingInvitation;
  el('scope-choice').hidden = missingInvitation;
  el('ack').checked = false;
  el('scope').textContent = record.shareNotice;
  if (record.message) {
    const post = record.message.zh_cn;
    const heading = document.createElement('strong'); heading.textContent = post.title;
    el('message').replaceChildren(heading);
    for (const row of post.content) {
      const paragraph = document.createElement('p');
      for (const part of row) {
        const element = document.createElement(part.tag === 'a' ? 'a' : 'span');
        element.textContent = part.text;
        if (part.tag === 'a') { element.href = part.href; element.target = '_blank'; element.rel = 'noreferrer noopener'; }
        paragraph.append(element);
      }
      el('message').append(paragraph);
    }
  }
  const descriptions = { draft: record.summaryRequired ? '请让 Agent 根据当前会话补写协助摘要，再预览邀请。原联系人、补充和邀请已保留，无需手动填写摘要。'
      : record.reviewToken ? '请确认邀请对象与共享范围，然后发送邀请。'
      : record.message ? (missingInvitation ? '草稿预览已生成。共享链接尚未就绪，暂不能发送；需先取得当前会话的共享邀请。' : '请点击“预览邀请”确认最新内容后发送。')
        : '选择邀请对象后可查看草稿预览，附加补充可以留空。',
    sent: '飞书已接受邀请通知，对方可点击加入会话。这不代表对方已加入或已读。',
    unknown: '发送结果待核对。未自动重发；请在飞书查看，或在有效期内手动重试原编号。',
    resolved: '已记录人工带回的答复。关闭求助不会停止共享。' };
  el('status').textContent = (descriptions[record.state] || '状态待核对。') + (record.error ? '\n' + record.error.message : '');
  if (record.recipientSelectionRequired && ['draft', 'unknown'].includes(record.state)) el('status').textContent = record.state === 'draft'
    ? '原联系人资料不足以确认身份，请核对完整邮箱后重新搜索并选择。原草稿和补充已保留。'
    : '原收件人资料不足以确认身份，暂不能重试。请先在飞书核对原消息，不要新建请求重复发送。';
  el('receipt').textContent = `求助编号：${record.requestId}` + (record.messageId ? `\n消息编号：${record.messageId}\n会话编号：${record.chatId}` : '');
  el('answer').hidden = !record.resolution;
  el('answer-text').textContent = record.resolution?.summary || '';
  controls();
}
function renderAccounts(accounts) {
  const select = el('account'); select.replaceChildren(new Option('请选择本人飞书账号', ''));
  for (const account of accounts) {
    const option = new Option(`${account.label || account.id}${account.status !== 'connected' || account.scopeStale ? '（需重新授权）' : ''}`, account.id);
    option.disabled = account.status !== 'connected' || account.scopeStale;
    select.append(option);
  }
  const usable = accounts.filter(function (account) { return account.status === 'connected' && !account.scopeStale; });
  if (usable.length === 1) select.value = usable[0].id;
  el('account-choice').hidden = usable.length === 1;
  el('account-hint').hidden = usable.length > 0;
  el('sender-label').textContent = usable.length === 1 ? `通过 ${usable[0].label || '本人飞书账号'} 发送邀请` : '';
}
async function refresh() {
  fresh = false; controls();
  const result = await call('help_read_form', { requestId: record.requestId });
  renderAccounts(result._meta.accounts);
  fresh = true;
  render(result._meta.form);
  restoreContacts();
  if (record.state === 'draft' && !record.recipient && !record.contactSearch && record.recipientQuery && el('account').value) {
    await search(false);
  }
}
function showCandidates(data) {
  pageToken = data.pageToken; selectionToken = '';
  el('recipient').replaceChildren(new Option(data.users.length ? '请选择准确联系人' : '本页没有匹配联系人', ''));
  el('recipient').disabled = !data.users.length;
  for (const user of data.users) {
    const option = new Option(contactLabel(user) + (user.selectable === false ? '（请用完整邮箱核对）' : ''), user.selectionToken);
    option.disabled = user.selectable === false;
    el('recipient').append(option);
  }
  el('more').hidden = !data.hasMore;
}
function searchStatus(data, restored = false) {
  if (data.users.some(function (person) { return person.selectable === false; })) return '部分联系人资料不足以区分，已暂停选择。请核对完整邮箱后重新搜索；有明确身份的联系人仍可选择。';
  if (data.users.length) return restored ? '已恢复上次搜索结果，请确认邀请对象。' : '请确认邀请对象。';
  if (data.hasMore) return '本页未找到匹配联系人，可点击“下一页”继续查找。';
  return '未找到匹配联系人，请核对姓名或完整邮箱，以及飞书联系人可见范围；修改后点击“搜索联系人”。';
}
function restoreContacts() {
  const cache = record.contactSearch;
  if (!record.accountId && cache && [...el('account').options].some(function (item) { return item.value === cache.accountId && !item.disabled; }))
    el('account').value = cache.accountId;
  selectionToken = ''; pageToken = ''; el('more').hidden = true;
  el('query').value = record.recipientQuery;
  el('recipient').replaceChildren(new Option('请搜索联系人', ''));
  el('recipient').disabled = true;
  if (cache && cache.accountId === el('account').value) {
    el('query').value = searchQuery = cache.query; searchAccount = cache.accountId;
    if (!cache.expired) {
      showCandidates(cache);
      if ((!record.recipient || record.recipientSelectionRequired) && cache.firstPage && cache.users.length === 1 && !cache.hasMore && cache.users[0].selectable !== false) {
        selectionToken = cache.users[0].selectionToken; el('recipient').value = selectionToken;
      }
      if (!record.recipient) el('status').textContent = searchStatus(cache, true);
    } else if (!record.recipient) el('status').textContent = '上次搜索结果已过期，点击“搜索联系人”更新。';
  }
  if (record.recipient && !record.recipientSelectionRequired) {
    // The saved recipient remains valid without an expiring search token; sends still check identity.
    el('recipient').prepend(new Option(contactLabel(record.recipient), '', true, true));
    el('recipient').disabled = false;
    el('recipient').value = ''; selectionToken = '';
  }
}
async function search(nextPage) {
  if (!el('account').value || !el('query').value.trim()) throw new Error('请选择本人账号并输入联系人姓名或完整邮箱。');
  if (!nextPage) { pageToken = ''; searchQuery = el('query').value.trim(); searchAccount = el('account').value; }
  if (searchQuery !== el('query').value.trim() || searchAccount !== el('account').value) throw new Error('搜索条件已变化，请重新搜索。');
  selectionToken = ''; record.recipient = null; el('chosen').textContent = ''; invalidate();
  el('recipient').replaceChildren(new Option('正在搜索…', '')); el('recipient').disabled = true; el('more').hidden = true;
  el('status').textContent = '正在搜索联系人…';
  let result;
  try {
    result = await call('help_search_people', { requestId: record.requestId, accountId: searchAccount, query: searchQuery, pageToken });
  } catch (error) {
    el('recipient').replaceChildren(new Option('搜索未完成，请重新搜索', ''));
    throw error;
  }
  const data = result.structuredContent; showCandidates(data);
  el('status').textContent = searchStatus(data);
  if (data.users.length === 1 && !data.hasMore && !nextPage && data.users[0].selectable !== false) {
    selectionToken = data.users[0].selectionToken; el('recipient').value = selectionToken;
    await review();
  }
}
async function review() {
  if (!selectionToken && !record.recipient) throw new Error('请选择要邀请的同事。');
  el('status').textContent = '正在准备邀请预览…';
  const input = { requestId: record.requestId, accountId: el('account').value, note: el('note').value };
  if (selectionToken) input.selectionToken = selectionToken;
  const result = await call('help_review', input); render(result._meta.form);
  // The saved recipient has durable selection evidence; only new choices need a search token.
  selectionToken = '';
  if (record.message) el('preview').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}
function invalidate() {
  if (record?.state !== 'draft') return;
  record.reviewToken = null; el('preview').hidden = true; el('ack').checked = false; controls();
}
el('form').addEventListener('input', function (event) { if (event.target.id !== 'query') invalidate(); });
el('account').addEventListener('change', function () {
  selectionToken = ''; record.recipient = null; el('recipient').replaceChildren(new Option('请重新搜索', '')); el('chosen').textContent = '';
  el('more').hidden = true; invalidate();
});
el('recipient').addEventListener('change', function () {
  selectionToken = el('recipient').value; record.recipient = null; invalidate();
  if (selectionToken) action(review);
});
el('search').onclick = function () { action(function () { return search(false); }); };
el('more').onclick = function () { action(function () { return search(true); }); };
el('refresh').onclick = function () { action(refresh); };
el('ack').onchange = controls;
el('form').onsubmit = function (event) {
  event.preventDefault();
  if (!el('form').reportValidity()) return;
  action(review);
};
async function send(retrySameRequest) {
  if (!fresh || !record.reviewToken || !el('ack').checked) return;
  el('status').textContent = '正在提交飞书，请保留原请求…';
  const result = await call('help_send', { requestId: record.requestId, reviewToken: record.reviewToken, shareAcknowledged: true, retrySameRequest });
  render(result._meta.form);
}
el('send').onclick = function () { action(function () { return send(false); }); };
el('retry').onclick = function () { action(function () { return send(true); }); };
app.ontoolresult = function (result) {
  if (initialized || !result._meta?.form) return;
  initialized = true; record = result._meta.form;
  action(async function () { render(record); await refresh(); });
};
app.onhostcontextchanged = function () { theme(app.getHostContext() || {}); };
app.onteardown = async function () { controller.abort(); return {}; };
try { await app.connect(); theme(app.getHostContext() || {}); controls(); }
catch { el('status').textContent = '无法连接 Cindy，请核对执行端与查看端版本后重新打开。'; }
