import { HelpError, fail, text, fields, requestId, openId, contactChoices, invitation, invitationFields, requireContextSummary, needsContextSummary, messageContent, publicReceipt, SHARE_NOTICE, REVIEW_FORMAT } from './core.mjs';

const RETRY_WINDOW_MS = 55 * 60 * 1000;
const CONTACT_CACHE_MS = 30 * 60 * 1000;
export class HelpService {
  constructor({ store, api, accounts, uuid = function () { return crypto.randomUUID(); }, now = Date.now }) {
    this.store = store; this.api = api; this.accounts = accounts; this.uuid = uuid; this.now = now;
  }
  async account(id) {
    const list = await this.accounts();
    const account = list.find(function (item) { return item.id === id; });
    if (!account || account.status !== 'connected' || account.scopeStale)
      fail('AUTH_REQUIRED', '请在 飞书插件设置中连接本人飞书账号并补齐发送权限。');
    return account;
  }
  async read(id, sessionId) {
    const record = await this.store.get(requestId(id));
    if (!record || record.sessionId !== sessionId) fail('NOT_FOUND', '当前任务没有这条求助记录。');
    return record;
  }
  async prepare(input, sessionId) {
    const id = requestId(input.requestId), summary = fields(input);
    const recipientQuery = text(input.recipientQuery, '邀请对象姓名或邮箱', 100, true);
    return this.store.serial(id, async () => {
      const existing = await this.store.get(id);
      if (existing) {
        if (existing.sessionId !== sessionId) fail('REQUEST_CONFLICT', '该求助编号已用于其他任务，请打开当前任务的邀请。');
        const targetChanged = recipientQuery && recipientQuery !== existing.recipientQuery;
        if (JSON.stringify(existing.fields) !== JSON.stringify(summary) || targetChanged) {
          if (existing.state !== 'draft') fail('ALREADY_ATTEMPTED', '发送开始后不能更新会话说明，请先核对原邀请。');
          existing.fields = summary; existing.reviewToken = null; existing.revision++;
          if (targetChanged) { existing.recipientQuery = recipientQuery; existing.recipient = null; delete existing.contactSearch; }
          await this.store.put(existing);
        }
        return existing;
      }
      const record = { schema: 1, id, sessionId, fields: summary,
        state: 'draft', revision: 1, createdAt: this.now(), reviewToken: null, recipientQuery, note: '' };
      await this.store.put(record);
      return record;
    });
  }
  async bindSharing(id, sessionId, input) {
    if (input.sourceSessionId !== sessionId) fail('SESSION_MISMATCH', '共享邀请必须属于当前原任务。');
    const sharing = { invitationLink: invitation(input.invitationLink), sharedTaskId: text(input.sharedTaskId, '共享任务编号', 128),
      sourceSessionId: sessionId };
    return this.store.serial(id, async () => {
      const record = await this.read(id, sessionId);
      if (JSON.stringify(record.sharing) === JSON.stringify(sharing)) return record;
      if (record.state !== 'draft') fail('ALREADY_ATTEMPTED', '发送开始后不能替换共享邀请。');
      if (JSON.stringify(record.sharing) !== JSON.stringify(sharing)) {
        record.sharing = sharing; record.reviewToken = null; record.revision++;
        await this.store.put(record);
      }
      return record;
    });
  }
  async search(id, sessionId, input, callId) {
    return this.store.serial(id, async () => {
      const record = await this.read(id, sessionId);
      if (record.state !== 'draft') fail('ALREADY_ATTEMPTED', '发送已开始，请先核对这条求助的结果。');
      await this.account(input.accountId);
      const query = text(input.query, '姓名或邮箱', 100);
      const result = await this.api.search(input.accountId, query, input.pageToken, callId);
      for (const person of result.users) person.selectionToken = this.uuid();
      // Keep only this request's latest page; survives page and plugin reloads without a global cache.
      record.contactSearch = { ...result, accountId: input.accountId, query, firstPage: !input.pageToken, createdAt: this.now() };
      result.users = record.contactSearch.users = contactChoices(record.contactSearch);
      await this.store.put(record);
      return result;
    });
  }
  contactCache(record) {
    const cache = record.contactSearch;
    if (!cache || record.state !== 'draft') return null;
    const expired = !Number.isFinite(cache.createdAt) || this.now() < cache.createdAt || this.now() - cache.createdAt >= CONTACT_CACHE_MS;
    return { ...cache, expired, users: expired ? [] : contactChoices(cache) };
  }
  recipientSelectable(record) {
    const recipient = record.recipient, cache = record.contactSearch;
    if (!recipient || !cache || cache.accountId !== record.accountId) return false;
    // A saved recipient need not reuse an unexpired search token, but must still
    // match the exact visible identity in its saved selection evidence.
    return contactChoices(cache).some(function (person) {
      return person.selectable && person.openId === recipient.openId && person.name === recipient.name && (person.email || '') === (recipient.email || '');
    });
  }
  requireRecipient(record) {
    if (!this.recipientSelectable(record)) fail('AMBIGUOUS_RECIPIENT', record.state === 'draft'
      ? '现有资料无法区分邀请对象，请核对完整邮箱后重新搜索并选择。原草稿和补充已保留。'
      : '原收件人资料不足以确认身份，已停止重试。请先在飞书核对原消息，不要新建请求重复发送。');
  }
  requireRetryWindow(record, input) {
    const now = this.now();
    if (input.retrySameRequest !== true || now < record.firstAttempt || now - record.firstAttempt >= RETRY_WINDOW_MS)
      fail('RESULT_UNKNOWN', '原请求结果待核对；仅在首次发送后 55 分钟内可手动重试同一编号，超时后请先在飞书核对。');
  }
  async review(id, sessionId, input, callId) {
    const note = text(input.note, '附加补充', 1600, true);
    return this.store.serial(id, async () => {
      const record = await this.read(id, sessionId);
      if (record.state !== 'draft') fail('ALREADY_ATTEMPTED', '发送已开始，请先核对这条求助的结果。');
      requireContextSummary(invitationFields(record).summary);
      await this.account(input.accountId);
      let recipient;
      if (input.selectionToken) {
        const cache = this.contactCache(record);
        const person = cache?.users.find(function (item) { return item.selectionToken === input.selectionToken; });
        if (!person || cache.expired || cache.accountId !== input.accountId)
          fail('SELECTION_EXPIRED', '联系人选择已过期，请重新搜索并选择。');
        if (!person.selectable) fail('AMBIGUOUS_RECIPIENT', '现有资料无法区分这位联系人，请核对完整邮箱后重新搜索。');
        recipient = { openId: openId(person.openId), name: person.name, email: person.email || '', departmentIds: person.departmentIds };
      } else if (record.accountId === input.accountId && record.recipient) { this.requireRecipient(record); recipient = record.recipient; }
      else fail('RECIPIENT_REQUIRED', '请搜索并选择准确联系人。');
      const sender = await this.api.identity(input.accountId, callId);
      if (recipient.openId === sender.openId) fail('SELF_REQUEST', '邀请对象与发送账号相同，请选择其他同事协助。');
      const changed = record.reviewFormat !== REVIEW_FORMAT || JSON.stringify([record.note, record.accountId, record.recipient, record.sender]) !== JSON.stringify([note, input.accountId, recipient, sender]);
      Object.assign(record, { note, accountId: input.accountId, recipient, sender, reviewFormat: REVIEW_FORMAT });
      if (changed || !record.reviewToken) { record.revision++; record.reviewToken = record.sharing ? this.uuid() : null; }
      await this.store.put(record);
      return record;
    });
  }
  async send(id, sessionId, input, callId) {
    return this.store.serial(id, async () => {
      const record = await this.read(id, sessionId);
      if (record.state === 'sent' || record.state === 'resolved') return record;
      if (record.state === 'draft') requireContextSummary(invitationFields(record).summary);
      if (record.state === 'draft' && !record.sharing)
        fail('INVITATION_REQUIRED', '共享链接尚未就绪，暂不能发送；需先取得当前会话的原生共享邀请。');
      if (record.state === 'draft' && record.reviewFormat !== REVIEW_FORMAT)
        fail('REVIEW_REQUIRED', '邀请页面已更新，请重新预览当前会话邀请后发送。');
      if (input.shareAcknowledged !== true || !record.reviewToken || input.reviewToken !== record.reviewToken)
        fail('REVIEW_REQUIRED', '请重新预览收件人、完整正文和任务共享范围后发送。');
      this.requireRecipient(record);
      const retry = record.state === 'unknown';
      if (retry) this.requireRetryWindow(record, input);
      await this.account(record.accountId);
      const sender = await this.api.identity(record.accountId, callId);
      if (sender.openId !== record.sender.openId || sender.tenantKey !== record.sender.tenantKey)
        fail('IDENTITY_CHANGED', '当前飞书身份与预览不一致，请恢复原账号后核对。');
      if (record.recipient.openId === sender.openId) fail('SELF_REQUEST', '邀请对象与发送账号相同，请选择其他同事协助。');
      if (!retry) {
        record.payload = { receive_id: record.recipient.openId, msg_type: 'post', content: JSON.stringify(messageContent(record)), uuid: record.id };
        if (new TextEncoder().encode(record.payload.content).length > 28000)
          fail('MESSAGE_TOO_LARGE', '飞书消息过长，请缩短摘要后重新预览。');
        record.firstAttempt = this.now();
      }
      if (!record.payload || record.payload.uuid !== record.id) fail('STORAGE_INVALID', '原请求内容不完整，已停止发送。');
      record.state = 'unknown'; record.error = null;
      await this.store.put(record); // Persist intent before any external side effect.
      // Identity lookup, approval or durable storage may have waited through a
      // suspend/resume. Recheck after all preflight awaits, not just at entry.
      if (retry) this.requireRetryWindow(record, input);
      try {
        const receipt = await this.api.send(record.accountId, record.payload, callId, record.sender);
        record.receipt = { ...receipt, acceptedAt: this.now() }; record.state = 'sent';
        await this.store.put(record);
      } catch (error) {
        if (record.receipt) fail('RECEIPT_NOT_SAVED', `飞书已返回消息 ${record.receipt.messageId}，但本机回执保存失败。请在飞书核对，不要新建请求重复发送。`);
        record.error = { code: error instanceof HelpError ? error.code : 'RESULT_UNKNOWN',
          message: error instanceof HelpError ? error.message : '请求结果未取得，请核对飞书后再决定是否重试原请求。' };
        await this.store.put(record);
      }
      return record;
    });
  }
  async resolve(id, sessionId, summary) {
    return this.store.serial(id, async () => {
      const record = await this.read(id, sessionId);
      if (!['sent', 'resolved'].includes(record.state)) fail('SEND_NOT_CONFIRMED', '只有已确认发送的求助才能记录答复。');
      record.resolution = { summary: text(summary, '人工带回的答复', 4000), recordedAt: this.now(), source: 'user-provided' };
      record.state = 'resolved'; await this.store.put(record); return record;
    });
  }
  view(record) {
    let message = null;
    const summaryRequired = needsContextSummary(record);
    const recipientSelectionRequired = Boolean(record.recipient && !this.recipientSelectable(record));
    if (record.payload) {
      try { message = JSON.parse(record.payload.content); } catch { fail('STORAGE_INVALID', '原邀请正文无法读取，请保留原记录并核对。'); }
    } else if (!summaryRequired && !recipientSelectionRequired && record.recipient && record.sender && record.reviewFormat === REVIEW_FORMAT) message = messageContent(record, true);
    return { ...publicReceipt(record), fields: invitationFields(record), note: record.note || '', recipientQuery: record.recipientQuery || '', accountId: record.accountId || '', recipientSelectionRequired,
      sharing: record.sharing || null, reviewToken: !summaryRequired && !recipientSelectionRequired && (record.state !== 'draft' || record.reviewFormat === REVIEW_FORMAT) ? record.reviewToken : null, shareNotice: SHARE_NOTICE,
      message, contactSearch: this.contactCache(record),
      canRetry: record.state === 'unknown' && !recipientSelectionRequired && record.recipient?.openId !== record.sender?.openId && this.now() >= record.firstAttempt && this.now() - record.firstAttempt < RETRY_WINDOW_MS };
  }
}
