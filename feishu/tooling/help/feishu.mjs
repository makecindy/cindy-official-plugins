import { fail, text, openId, HelpError } from './core.mjs';

function contactEmail(person) {
  for (const value of [person?.enterprise_email, person?.email]) {
    if (typeof value === 'string' && value.trim().length <= 320 && /^[^\s@<>\u0000-\u001f\u007f]+@[^\s@<>\u0000-\u001f\u007f]+$/.test(value.trim())) return value.trim();
  }
  return '';
}

function normalizedEmail(value) {
  return typeof value === 'string' && value.trim().length <= 320 &&
    /^[^\s@<>()（）\[\]{},;，；"'\\\u0000-\u001f\u007f]+@[^\s@<>()（）\[\]{},;，；"'\\\u0000-\u001f\u007f]+$/.test(value.trim())
    ? value.trim().toLowerCase() : '';
}
function queryEmail(query) {
  if (!query.includes('@')) return '';
  const wrapped = query.match(/^[^@<>()（）]*\(\s*([^()]+?)\s*\)$/) ||
    query.match(/^[^@<>()（）]*（\s*([^（）]+?)\s*）$/) ||
    query.match(/^[^@<>()（）]*<\s*([^<>]+?)\s*>$/);
  const email = normalizedEmail(wrapped ? wrapped[1] : query);
  if (!email) fail('INVALID_INPUT', '请只输入一个完整邮箱，或使用“姓名（邮箱）”格式。');
  return email;
}
function searchData(data, key) {
  if (!data || !Array.isArray(data[key]) || data[key].length > 20 || typeof data.has_more !== 'boolean' ||
      (data.has_more && (typeof data.page_token !== 'string' || !data.page_token || data.page_token.length > 4096)))
    fail('INVALID_RESPONSE', '联系人搜索返回不完整，请重试。');
  return data;
}

// All I/O uses the Feishu plugin's own existing functions. No other plugin is consulted.
export class Feishu {
  constructor(operations) { this.operations = operations; }
  options(account) { return { authAccount: text(account, '授权账号', 160), noRetry: true, requireEnvelope: true }; }
  checked(result) {
    if (!result || result.err) {
      const status = result?.status, code = result?.bizCode;
      if (!Number.isInteger(status)) fail('RESULT_UNKNOWN', '飞书响应未完整取得，请核对原请求；不要新建请求重复发送。');
      const hint = status === 401 || [99991663, 99991668, 20006].includes(code)
        ? '请在 飞书插件设置中重新连接本人账号。' : status === 403 || [230027, 99991672].includes(code)
          ? '请检查飞书应用授权权限及联系人可见范围。' : status === 429 ? '请稍后手动重试原请求。' : '请核对飞书授权与请求结果。';
      throw new HelpError('FEISHU_ERROR', `飞书返回 HTTP ${status} / ${Number.isInteger(code) ? code : 'UNKNOWN'}。${hint}`);
    }
    return result;
  }
  async identity(account, callId) {
    const result = this.checked(await this.operations.identity(callId, this.options(account)));
    return { openId: openId(result.account?.open_id), name: text(result.account?.name, '本人姓名', 200), tenantKey: text(result.tenantKey, '飞书租户', 200) };
  }
  async search(account, query, pageToken, callId) {
    const keyword = text(query, '姓名或邮箱', 100), email = queryEmail(keyword);
    const token = pageToken ? text(pageToken, '下一页标识', 4096) : undefined;
    if (email) return this.searchEmail(account, email, token, callId);
    const result = this.checked(await this.operations.search(keyword, 20, token, callId, this.options(account)));
    const data = searchData(result.data, 'users');
    const users = data.users.map(function (user) {
      return { openId: openId(user.open_id), name: text(user.name, '联系人姓名', 200), email: contactEmail(user),
        departmentIds: Array.isArray(user.department_ids) ? user.department_ids.filter(function (part) { return typeof part === 'string'; }).slice(0, 6) : [] };
    });
    const missing = users.filter(function (user) { return !user.email; });
    if (missing.length) {
      // One bounded lookup for this search page, using the same selected account.
      // Email is display-only; denied or unavailable profile data must not erase search results.
      try {
        const profiles = this.checked(await this.operations.batchUsers(missing.map(function (user) { return user.openId; }), callId, this.options(account)));
        if (Array.isArray(profiles.data?.items)) {
          for (const user of missing) {
            const profile = profiles.data.items.find(function (item) { return item?.open_id === user.openId; });
            user.email = contactEmail(profile);
          }
        }
      } catch { /* The UI explicitly shows that email was not provided. */ }
    }
    return { users, hasMore: data.has_more, pageToken: data.has_more ? data.page_token : '' };
  }
  async searchEmail(account, email, token, callId) {
    const result = this.checked(await this.operations.searchEmail(email, 20, token, callId, this.options(account)));
    const data = searchData(result.data, 'items'), users = [], seen = new Set();
    for (const item of data.items) {
      // This endpoint is fuzzy: only its returned email metadata proves a match.
      // Never fall back to name, highlighted text, or a different account.
      const matched = [item?.meta_data?.enterprise_mail_address, item?.meta_data?.mail_address]
        .find(function (value) { return normalizedEmail(value) === email; });
      if (!matched) continue;
      const id = openId(item.id);
      if (seen.has(id)) continue;
      seen.add(id);
      users.push({ openId: id, name: '邮箱匹配联系人', email: matched.trim(), departmentIds: [] });
    }
    if (users.length) {
      try {
        const profiles = this.checked(await this.operations.batchUsers(users.map(function (user) { return user.openId; }), callId, this.options(account)));
        if (Array.isArray(profiles.data?.items)) {
          for (const user of users) {
            const profile = profiles.data.items.find(function (item) { return item?.open_id === user.openId; });
            if (typeof profile?.name === 'string' && profile.name.trim() && profile.name.length <= 200)
              user.name = profile.name.trim();
            if (Array.isArray(profile?.department_ids)) user.departmentIds = profile.department_ids.filter(function (id) { return typeof id === 'string'; }).slice(0, 6);
          }
        }
      } catch { /* Exact email identity remains usable when optional profile data is unavailable. */ }
    }
    const labels = new Set();
    for (const user of users) {
      const label = user.name.replace(/\s+/g, ' ').toLowerCase();
      if (labels.has(label))
        fail('AMBIGUOUS_RECIPIENT', '这个邮箱匹配到多个无法区分的联系人，暂不能选择。请先在飞书核对准确联系人后重新搜索。');
      labels.add(label);
    }
    return { users, hasMore: data.has_more, pageToken: data.has_more ? data.page_token : '' };
  }
  async send(account, payload, callId, sender) {
    // Do not accept arbitrary operation names, reply IDs or receive_id_type here.
    const result = this.checked(await this.operations.send({ receive_id: openId(payload.receive_id), receive_id_type: 'open_id',
      msg_type: 'post', content: payload.content, uuid: payload.uuid }, callId, this.options(account)));
    const data = result.data;
    if (!data || !/^om_[A-Za-z0-9_-]+$/.test(data.message_id) || !/^oc_[A-Za-z0-9_-]+$/.test(data.chat_id))
      fail('RESULT_UNKNOWN', '飞书未返回完整消息回执，请先核对原请求。');
    if (data.sender?.id_type !== 'open_id' || data.sender?.sender_type !== 'user' || data.sender?.id !== sender.openId || data.msg_type !== 'post')
      fail('RECEIPT_IDENTITY_UNKNOWN', `消息 ${data.message_id} 的发送身份回执与预览不一致，请在飞书核对，不要新建请求重复发送。`);
    return { messageId: data.message_id, chatId: data.chat_id };
  }
}
