const helpQueue = new Map();
const helpTools = new Set(['help_prepare', 'help_attach_invitation', 'help_get', 'help_read_form', 'help_review']);
const HELP_DB_VERSION = 1;

function helpId(value) {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw problem('INVALID_REQUEST_ID', 'requestId 需要 UUID v4。');
  }
  return value.toLowerCase();
}

function helpPath(id) {
  return `helping/requests/${id}.json`;
}

async function readHelp(id, sessionId, create = false) {
  const response = await cindy.fs({ op: 'read', root: 'data', path: helpPath(id) });
  if (!response?.ok) {
    if (response?.errorCode === 'NOT_FOUND') {
      if (create) return null;
      throw problem('HELP_NOT_FOUND', '当前会话没有这个求助记录。');
    }
    throw problem('HELP_STORAGE_FAILED', '无法读取求助记录，请恢复插件存储后核对原编号。');
  }
  const record = jsonBody(response.content);
  if (record?.schema !== HELP_DB_VERSION || record.id !== id || record.state !== 'draft') {
    throw problem('HELP_STORAGE_FAILED', '原求助记录格式无效，请保留记录并联系维护者。');
  }
  if (record.sessionId !== sessionId) throw problem('HELP_NOT_FOUND', '当前会话没有这个求助记录。');
  return record;
}

async function saveHelp(record) {
  const result = await cindy.fs({
    op: 'write', root: 'data', path: helpPath(record.id), content: JSON.stringify(record),
  });
  if (!result?.ok) throw problem('HELP_STORAGE_FAILED', '求助记录未能保存，请核对原编号。');
}

function shareInvitation(input, sessionId) {
  const { sourceSessionId, sharedTaskId, invitationLink } = requireObject(input);
  if (sourceSessionId !== sessionId) throw problem('INVITATION_TASK_MISMATCH', '共享邀请必须来自当前 Cindy 会话。');
  const sharedId = textField(sharedTaskId, 'sharedTaskId', 128);
  const link = textField(invitationLink, 'invitationLink', 2048);
  let url;
  try { url = new URL(link); } catch { /* validate below */ }
  if (url?.protocol !== 'https:' || url.username || url.password || url.port || url.search ||
      !url.pathname.endsWith('/shared-task/join') || !/^#[A-Za-z0-9_-]{43}(?:\?app=(?:cindy|cindycn|cindydev))?$/.test(url.hash)) {
    throw problem('INVALID_INVITATION', '请使用 Cindy 原生共享任务返回的邀请链接。');
  }
  return { sharedTaskId: sharedId, invitationLink: link };
}

function helpView(record) {
  const preview = record.preview;
  return {
    requestId: record.id,
    state: record.state,
    title: record.title,
    summary: record.summary,
    note: record.note,
    recipientQuery: record.recipientQuery,
    invitationLink: record.sharing?.invitationLink,
    mode: 'manual',
    preview: preview ? {
      body: preview.body,
      description: preview.description,
      title: preview.title,
      mode: 'manual',
    } : null,
  };
}

function helpResult(record, failure) {
  const view = helpView(record);
  const structuredContent = {
    requestId: record.id,
    state: view.state,
    mode: 'manual',
    sharingReady: Boolean(record.sharing),
    ...(failure ? failureResult(failure) : {}),
  };
  const message = failure?.message ?? (
    !record.sharing
      ? '草稿已保存。先发现并调用 Cindy 的 create_shared_task_invitation，取得真实回执后附入原编号。'
      : '求助草稿已准备好。请用户复制协助正文和会话邀请，在企业微信中转发给同事。'
  );
  return { content: [{ type: 'text', text: message }], structuredContent, _meta: { form: view } };
}

async function helpFlow(msg) {
  const input = msg.args ?? {};
  const sessionId = textField(input.session_context?.session_id, '当前 Cindy 会话', 160);
  const id = helpId(input.requestId);
  return serial(helpQueue, id, async () => {
    let record = await readHelp(id, sessionId, msg.tool === 'help_prepare');
    if (msg.tool === 'help_prepare') {
      const title = textField(input.title, 'title', 100, true);
      const summary = textField(input.summary, 'summary', 1600);
      const recipientQuery = input.recipientQuery === undefined && record
        ? record.recipientQuery : textField(input.recipientQuery, 'recipientQuery', 100, true);
      const sharing = input.sharing === undefined ? record?.sharing : shareInvitation(input.sharing, sessionId);
      record = {
        schema: HELP_DB_VERSION, id, sessionId, state: 'draft', title, summary, recipientQuery,
        note: record?.note ?? '', sharing,
      };
      await saveHelp(record);
    }
    if (msg.tool === 'help_attach_invitation') {
      record.sharing = shareInvitation(input, sessionId);
      record.preview = null;
      await saveHelp(record);
    }
    if (msg.tool === 'help_review') {
      const note = textField(input.note, 'note', 600, true);
      const title = textField(input.cardTitle, 'cardTitle', 80, true) || '邀请协助';
      const description = [record.summary, note].filter(Boolean).join('\n\n');
      record.note = note;
      record.preview = {
        title,
        description,
        body: [title, description, record.sharing?.invitationLink].filter(Boolean).join('\n\n'),
        mode: 'manual',
      };
      await saveHelp(record);
    }
    return helpResult(record);
  });
}

async function handleHelp(msg) {
  try { return await helpFlow(msg); }
  catch (error) {
    const result = failureResult(error);
    return { isError: true, content: [{ type: 'text', text: result.message }], structuredContent: result };
  }
}
