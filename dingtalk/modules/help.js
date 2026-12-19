// Invite a colleague or a group to help with the current Cindy session, sent as
// the user through DingTalk's chat.send_personal_message. The page searches,
// previews and sends; the agent only prepares the summary and the invitation.
const DingtalkHelp = (() => {
  const MODEL_TOOLS = new Set(['help_prepare', 'help_attach_invitation', 'help_get', 'help_record_answer']);
  const APP_TOOLS = new Set(['help_read_form', 'help_search_people', 'help_review', 'help_send']);
  const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const PERSON_ID = /^[A-Za-z0-9_-]{1,64}$/;
  const GROUP_ID = /^[!-~]{1,128}$/;
  const RETRY_WINDOW_MS = 55 * 60 * 1000;
  const SEARCH_MS = 30 * 60 * 1000;
  const TEXT_LIMIT = 5000;
  const SHARE_NOTICE = '对方将查看原任务的完整历史、工具结果和附件，并可使用同一个 Agent 及任务现有权限。邀请可转发；关闭求助不会停止任务共享。';
  const queues = new Map();

  class HelpError extends Error {
    constructor(code, message) { super(message); this.code = code; }
  }
  const fail = (code, message) => { throw new HelpError(code, message); };

  function text(value, label, max, optional = false) {
    if (optional && (value === undefined || (typeof value === 'string' && !value.trim()))) return '';
    if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) {
      fail('INVALID_INPUT', `${label}不能为空且不能超过 ${max} 字符。`);
    }
    return value.trim();
  }

  function requestId(value) {
    if (typeof value !== 'string' || !REQUEST_ID.test(value)) fail('INVALID_INPUT', '求助编号无效，请使用 UUID v4。');
    return value.toLowerCase();
  }

  function invitation(value) {
    const input = text(value, '共享邀请', 2048);
    let url;
    try { url = new URL(input); } catch { fail('INVALID_INVITATION', '请使用 Cindy 原生「共享任务」生成的完整邀请链接。'); }
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search ||
        !url.pathname.endsWith('/shared-task/join') || !/^#[A-Za-z0-9_-]{43}(\?app=(cindy|cindycn|cindydev))?$/.test(url.hash)) {
      fail('INVALID_INVITATION', '这不是原生共享任务邀请；普通会话链接不能用于跨账号加入。');
    }
    return input;
  }

  function storePath(id) { return `helping/requests/${requestId(id)}.json`; }

  async function load(id) {
    const response = await cindy.fs({ op: 'read', root: 'data', path: storePath(id) });
    if (!response?.ok) {
      if (response?.errorCode === 'NOT_FOUND') return null;
      fail('STORAGE_UNAVAILABLE', '求助记录无法读取，已停止操作。');
    }
    const record = jsonBody(response.content);
    if (record?.schema !== 1 || record.id !== id || !record.sessionId || !object(record.fields) ||
        !['draft', 'unknown', 'sent', 'resolved'].includes(record.state)) fail('STORAGE_INVALID', '求助记录格式不兼容，请保留文件后联系维护者。');
    return record;
  }

  async function save(record) {
    const response = await cindy.fs({ op: 'write', root: 'data', path: storePath(record.id), content: JSON.stringify(record) });
    if (!response?.ok) fail('STORAGE_UNAVAILABLE', '求助记录未能保存，请恢复存储后核对原请求。');
  }

  async function read(id, sessionId) {
    const record = await load(requestId(id));
    if (!record || record.sessionId !== sessionId) fail('NOT_FOUND', '当前任务没有这条求助记录。');
    return record;
  }

  function invalidate(record) {
    record.reviewToken = null;
    record.revision++;
  }

  // Lists in DingTalk MCP answers sit under a few different keys.
  function listOf(data, depth = 0) {
    if (Array.isArray(data)) return data;
    if (!object(data) || depth > 3) return [];
    for (const key of ['result', 'data', 'items', 'list', 'users', 'groups', 'userList', 'groupList', 'records']) {
      const found = listOf(data[key], depth + 1);
      if (found.length) return found;
    }
    return [];
  }

  function pick(item, keys, pattern, max = 64) {
    for (const key of keys) {
      const value = item?.[key];
      if (typeof value === 'string' && value.trim() && value.length <= max && (!pattern || pattern.test(value))) return value.trim();
      if (typeof value === 'number' && pattern && pattern.test(String(value))) return String(value);
    }
    return '';
  }

  function deepPick(data, keys, pattern, depth = 0) {
    if (!object(data) || depth > 3) return '';
    const direct = pick(data, keys, pattern);
    if (direct) return direct;
    for (const value of Object.values(data)) {
      const nested = deepPick(value, keys, pattern, depth + 1);
      if (nested) return nested;
    }
    return '';
  }

  async function searchPeople(query, callId) {
    const data = await mcpData('contact', 'search_contact_by_key_word', { keyword: query }, callId);
    return listOf(data).slice(0, 20).map((item) => ({
      kind: 'person',
      id: pick(item, ['userId', 'orgUserId', 'staffId', 'userid'], PERSON_ID),
      name: cleanText(pick(item, ['name', 'nick', 'userName', 'realName'], null, 200), 60),
      detail: cleanText([pick(item, ['deptName', 'department', 'orgName'], null, 200), pick(item, ['title', 'position'], null, 200)].filter(Boolean).join(' · '), 80),
    })).filter((item) => item.id && item.name);
  }

  async function searchGroups(query, callId) {
    const data = await mcpData('im', 'search_groups', { keyword: query, limit: 20 }, callId);
    return listOf(data).slice(0, 20).map((item) => {
      const members = Number(item?.memberCount ?? item?.memberAmount);
      return {
        kind: 'group',
        id: pick(item, ['openConversationId', 'conversationId', 'openCid'], GROUP_ID, 128),
        name: cleanText(pick(item, ['title', 'name', 'groupName'], null, 200), 60),
        detail: Number.isInteger(members) && members > 0 ? members + ' 人' : '',
      };
    }).filter((item) => item.id && item.name);
  }

  async function currentUser(callId) {
    const data = await mcpData('contact', 'get_current_user_profile', {}, callId);
    const userId = deepPick(data, ['userId', 'staffId', 'orgUserId', 'userid'], PERSON_ID);
    const name = cleanText(deepPick(data, ['name', 'nick', 'userName'], null), 60);
    if (!userId || !name) fail('IDENTITY_UNKNOWN', '无法读取当前钉钉账号资料，请在插件设置测试连接。');
    return { userId, name };
  }

  function messageBody(record) {
    const lines = [
      `${record.recipient.kind === 'group' ? '各位' : record.recipient.name}，${record.sender.name} 邀请你加入 Cindy 会话，一起协助处理。`,
      '',
      record.sharing ? `[加入会话，一起协助](${record.sharing.invitationLink})` : '【共享入口尚未生成，此草稿暂不能发送】',
      '',
      record.fields.summary,
    ];
    if (record.note) lines.push('', '附加补充：', record.note);
    lines.push('', '点上方链接进入会话查看完整上下文并一起讨论；也可以直接在钉钉回复我。');
    return { title: '邀请协助：' + record.fields.title, text: lines.join('\n') };
  }

  function canRetry(record) {
    const now = Date.now();
    return record.state === 'unknown' && Number.isFinite(record.firstAttempt) && now >= record.firstAttempt && now - record.firstAttempt < RETRY_WINDOW_MS;
  }

  function view(record) {
    const search = record.search && Date.now() - record.search.createdAt < SEARCH_MS ? record.search : null;
    const previewable = record.state !== 'draft' || (record.recipient && record.sender);
    return {
      requestId: record.id,
      title: record.fields.title,
      summary: record.fields.summary,
      state: record.state,
      note: record.note || '',
      recipientQuery: record.recipientQuery || '',
      recipient: record.recipient ? { kind: record.recipient.kind, name: record.recipient.name, detail: record.recipient.detail || '' } : null,
      sender: record.sender ? { name: record.sender.name } : null,
      invitationReady: !!record.sharing,
      preview: previewable && record.recipient ? (record.payload ? jsonBody(record.payload.arguments.content) : messageBody(record)) : null,
      reviewToken: record.state !== 'resolved' && record.sharing ? record.reviewToken : null,
      shareNotice: SHARE_NOTICE,
      search: search ? { kind: search.kind, query: search.query, items: search.items.map(({ token, kind, name, detail }) => ({ token, kind, name, detail })) } : null,
      receipt: record.receipt ? { messageId: record.receipt.messageId || '', acceptedAt: record.receipt.acceptedAt } : null,
      error: record.error || null,
      resolution: record.resolution || null,
      canRetry: canRetry(record),
    };
  }

  function receipt(record) {
    return {
      requestId: record.id, title: record.fields.title, state: record.state, revision: record.revision,
      recipient: record.recipient ? { kind: record.recipient.kind, name: record.recipient.name } : null,
      messageId: record.receipt?.messageId || null, acceptedAt: record.receipt?.acceptedAt || null,
      resolution: record.resolution || null, error: record.error || null,
      sharing: record.sharing ? 'invitation-attached' : 'invitation-required',
    };
  }

  function form(record, message) {
    return { content: [{ type: 'text', text: message }], structuredContent: receipt(record), _meta: { form: view(record) } };
  }

  async function prepare(input, sessionId) {
    const id = requestId(input.requestId);
    const fields = {
      title: text(input.title, '会话标题', 100, true) || '当前会话',
      summary: text(input.summary, '协助摘要', 1600),
    };
    const recipientQuery = text(input.recipientQuery, '邀请对象', 100, true);
    return serial(queues, id, async () => {
      const existing = await load(id);
      if (existing) {
        if (existing.sessionId !== sessionId) fail('REQUEST_CONFLICT', '该求助编号已用于其他任务。');
        const changed = JSON.stringify(existing.fields) !== JSON.stringify(fields) || (recipientQuery && recipientQuery !== existing.recipientQuery);
        if (changed) {
          if (existing.state !== 'draft') fail('ALREADY_ATTEMPTED', '发送开始后不能更新会话说明，请先核对原邀请。');
          existing.fields = fields;
          if (recipientQuery) existing.recipientQuery = recipientQuery;
          invalidate(existing);
          await save(existing);
        }
        return existing;
      }
      const record = {
        schema: 1, id, sessionId, fields, state: 'draft', revision: 1, createdAt: Date.now(),
        reviewToken: null, recipientQuery, note: '',
      };
      await save(record);
      return record;
    });
  }

  async function attach(id, sessionId, input) {
    if (input.sourceSessionId !== sessionId) fail('SESSION_MISMATCH', '共享邀请必须属于当前原任务。');
    const sharing = {
      invitationLink: invitation(input.invitationLink),
      sharedTaskId: text(input.sharedTaskId, '共享任务编号', 128),
      sourceSessionId: sessionId,
    };
    return serial(queues, id, async () => {
      const record = await read(id, sessionId);
      if (JSON.stringify(record.sharing) === JSON.stringify(sharing)) return record;
      if (record.state !== 'draft') fail('ALREADY_ATTEMPTED', '发送开始后不能替换共享邀请。');
      record.sharing = sharing;
      invalidate(record);
      await save(record);
      return record;
    });
  }

  async function search(id, sessionId, input, callId) {
    const kind = input.kind === 'group' ? 'group' : 'person';
    const query = text(input.query, '姓名或群名', 100);
    return serial(queues, id, async () => {
      const record = await read(id, sessionId);
      if (record.state !== 'draft') fail('ALREADY_ATTEMPTED', '发送已开始，请先核对这条求助的结果。');
      const items = kind === 'group' ? await searchGroups(query, callId) : await searchPeople(query, callId);
      record.search = { kind, query, createdAt: Date.now(), items: items.map((item) => ({ ...item, token: crypto.randomUUID() })) };
      await save(record);
      return record;
    });
  }

  async function review(id, sessionId, input, callId) {
    const note = text(input.note, '附加补充', 600, true);
    return serial(queues, id, async () => {
      const record = await read(id, sessionId);
      if (record.state !== 'draft') fail('ALREADY_ATTEMPTED', '发送已开始，请先核对这条求助的结果。');
      let recipient = record.recipient;
      if (input.selectionToken) {
        const fresh = record.search && Date.now() - record.search.createdAt < SEARCH_MS;
        const item = fresh ? record.search.items.find((entry) => entry.token === input.selectionToken) : null;
        if (!item) fail('SELECTION_EXPIRED', '选择已过期，请重新搜索并选择。');
        recipient = { kind: item.kind, id: item.id, name: item.name, detail: item.detail };
      }
      if (!recipient) fail('RECIPIENT_REQUIRED', '请先搜索并选择邀请对象。');
      const sender = await currentUser(callId);
      if (recipient.kind === 'person' && recipient.id === sender.userId) fail('SELF_REQUEST', '邀请对象与发送账号相同，请选择其他同事。');
      const changed = JSON.stringify([record.note, record.recipient, record.sender]) !== JSON.stringify([note, recipient, sender]);
      Object.assign(record, { note, recipient, sender });
      if (changed || !record.reviewToken) {
        record.revision++;
        record.reviewToken = record.sharing ? crypto.randomUUID() : null;
      }
      const body = messageBody(record);
      if (body.text.length > TEXT_LIMIT) fail('MESSAGE_TOO_LARGE', '钉钉消息过长，请缩短摘要或补充后重新预览。');
      await save(record);
      return record;
    });
  }

  function sendArguments(record) {
    const body = messageBody(record);
    return {
      ...(record.recipient.kind === 'group' ? { openConversationId: record.recipient.id } : { receiverUserId: record.recipient.id }),
      msgType: 'markdown',
      content: JSON.stringify(body),
      uuid: record.id,
    };
  }

  async function send(id, sessionId, input, callId) {
    return serial(queues, id, async () => {
      const record = await read(id, sessionId);
      if (record.state === 'sent' || record.state === 'resolved') return record;
      const retry = record.state === 'unknown';
      if (retry && (input.retrySameRequest !== true || !canRetry(record))) {
        fail('RESULT_UNKNOWN', '原请求结果待核对；仅在首次发送后 55 分钟内可手动重试同一编号，超时请先在钉钉核对。');
      }
      if (!record.sharing) fail('INVITATION_REQUIRED', '共享链接尚未就绪，暂不能发送。');
      if (input.shareAcknowledged !== true || !record.reviewToken || input.reviewToken !== record.reviewToken) {
        fail('REVIEW_REQUIRED', '请重新预览邀请对象、完整正文和任务共享范围后发送。');
      }
      if (!record.recipient || !record.sender) fail('RECIPIENT_REQUIRED', '请先搜索并选择邀请对象。');
      const sender = await currentUser(callId);
      if (sender.userId !== record.sender.userId) fail('IDENTITY_CHANGED', '当前钉钉账号与预览时不一致，请恢复原账号后再发送。');
      if (!retry) {
        record.payload = { arguments: sendArguments(record) };
        record.firstAttempt = Date.now();
      }
      record.state = 'unknown';
      record.error = null;
      await save(record);
      let data;
      try {
        const payload = await mcpCall('chat', 'send_personal_message', record.payload.arguments, callId);
        if (payload.isError) {
          const detail = cleanText(JSON.stringify(payload.data), 300);
          throw problem('DINGTALK_TOOL_ERROR', detail || DT_ERRORS.DINGTALK_TOOL_ERROR, { outcome: looksLikeValidation(detail) ? 'not_executed' : 'unknown' });
        }
        data = payload.data;
      } catch (error) {
        const notSent = error instanceof DingtalkError && error.outcome === 'not_executed';
        if (notSent) {
          record.state = 'draft';
          delete record.payload;
          delete record.firstAttempt;
        }
        record.error = {
          code: error instanceof DingtalkError ? error.code : 'RESULT_UNKNOWN',
          message: notSent ? (error.message || '钉钉未接受这条消息。') : '发送结果未取得，请先在钉钉核对后再决定是否重试原请求。',
        };
        await save(record);
        return record;
      }
      record.receipt = {
        messageId: deepPick(data, ['openMsgId', 'messageId', 'msgId', 'processQueryKey', 'openMessageId'], /^[!-~]{1,128}$/),
        acceptedAt: Date.now(),
      };
      record.state = 'sent';
      await save(record);
      return record;
    });
  }

  async function resolve(id, sessionId, summary) {
    return serial(queues, id, async () => {
      const record = await read(id, sessionId);
      if (record.state !== 'sent' && record.state !== 'resolved') fail('SEND_NOT_CONFIRMED', '只有已确认发送的求助才能记录答复。');
      record.resolution = { summary: text(summary, '人工带回的答复', 4000), recordedAt: Date.now(), source: 'user-provided' };
      record.state = 'resolved';
      await save(record);
      return record;
    });
  }

  async function dispatch(msg) {
    const input = object(msg.args) ? msg.args : {};
    const sessionId = text(input.session_context?.session_id, '当前 Cindy 任务身份', 160);
    switch (msg.tool) {
      case 'help_prepare': {
        let record = await prepare(input, sessionId);
        if (input.sharing) record = await attach(record.id, sessionId, input.sharing);
        return form(record, record.sharing
          ? '当前会话邀请已准备好。请用户在页面搜索并选择钉钉同事或群，预览后发送。'
          : '会话说明已保存。先发现 cindy_helper 的 control 类目，确认存在 create_shared_task_invitation 后再调用（默认当前任务），把真实回执的 sessionId 作为 sourceSessionId，连同 sharedTaskId、invitationLink 交给 help_attach_invitation。不要自造链接。');
      }
      case 'help_attach_invitation':
        return form(await attach(requestId(input.requestId), sessionId, input), '原生共享邀请已附入草稿；尚未发送钉钉消息。');
      case 'help_get':
      case 'help_read_form':
        return form(await read(input.requestId, sessionId), '已读取当前求助记录。');
      case 'help_search_people':
        return form(await search(requestId(input.requestId), sessionId, input, msg.callId), '已搜索钉钉联系人。');
      case 'help_review': {
        const record = await review(requestId(input.requestId), sessionId, input, msg.callId);
        return form(record, record.sharing ? '邀请预览已生成，请核对内容和共享范围。' : '预览已生成；共享链接尚未就绪，暂不能发送。');
      }
      case 'help_send': {
        const record = await send(requestId(input.requestId), sessionId, input, msg.callId);
        const message = record.state === 'sent' ? '钉钉已接受消息。这不代表对方已读或已回复。'
          : record.state === 'resolved' ? '该求助已记录答复，没有再次发送。'
            : record.state === 'draft' ? '钉钉未接受这条消息，草稿已保留，可修改后重新预览。'
              : '发送结果待核对；记录已保留，没有自动重发。';
        return form(record, message);
      }
      case 'help_record_answer':
        return form(await resolve(requestId(input.requestId), sessionId, input.summary), '已保存人工带回的答复。');
      default:
        fail('UNKNOWN_TOOL', '未识别的钉钉求助操作。');
    }
  }

  async function handle(msg) {
    try {
      return await dispatch(msg);
    } catch (error) {
      const known = error instanceof HelpError || error instanceof DingtalkError;
      return {
        isError: true,
        content: [{ type: 'text', text: known ? error.message : '钉钉求助操作未完成。请重新读取原求助记录核对状态；不要新建请求重复发送。' }],
        structuredContent: { errorCode: known ? error.code : 'HELP_OPERATION_FAILED' },
      };
    }
  }

  return { handles: (name) => MODEL_TOOLS.has(name) || APP_TOOLS.has(name), handle };
})();
