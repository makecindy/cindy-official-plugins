import { HelpError, text, publicReceipt, INVITATION_VERSION } from './core.mjs';
import { Store } from './store.mjs';
import { Feishu } from './feishu.mjs';
import { HelpService } from './service.mjs';

async function accounts() {
  const response = await fetch('/oauth');
  if (!response.ok) throw new HelpError('HOST_ACCESS_FAILED', `Cindy 账号配置暂不可用（HTTP ${response.status}），请在 飞书插件设置中重试。`);
  const providers = await response.json();
  if (!Array.isArray(providers)) throw new HelpError('HOST_RESPONSE_INVALID', 'Cindy 账号列表格式无效，请刷新插件。');
  const source = providers.find(function (item) { return item.key === 'feishu_account'; });
  if (!source || !Array.isArray(source.accounts)) return [];
  return source.accounts.map(function (account) {
    return { id: account.id, label: account.label, status: account.status, scopeStale: account.scopeStale === true };
  });
}
const store = new Store(function (request) { return cindy.fs(request); });
const feishu = new Feishu({
  identity: function (callId, options) { return fetchConnectedAccount(callId, options); },
  search: function (query, size, token, callId, options) { return searchFeishuUsers(query, size, token, callId, options); },
  // Reuse the Feishu plugin's existing contact email-search API contract with the explicitly selected account.
  searchEmail: function (query, size, token, callId, options) {
    return api(Object.assign({}, options, { url: API + '/open-apis/contact/v3/users/search' + qs({ page_size: size, page_token: token }),
      method: 'POST', body: { query }, callId }));
  },
  batchUsers: function (ids, callId, options) { return OPS.contact_batch_get_users.run({ open_ids: ids }, callId, options); },
  send: function (payload, callId, options) { return OPS.im_send_message.run(payload, callId, options); }
});
const service = new HelpService({ store, api: feishu, accounts });
const modelTools = ['help_prepare', 'help_attach_invitation', 'help_get', 'help_record_answer'];
const appTools = ['help_read_form', 'help_list_accounts', 'help_search_people', 'help_review', 'help_send'];
export function handles(name) { return modelTools.includes(name) || appTools.includes(name); }
export function catalog() {
  return { category: 'help', version: INVITATION_VERSION, tools: modelTools, manual: 'helping',
    instructions: '默认邀请同事加入当前会话。先读 helping 手册。Agent 必须根据当前任务上下文自动填写 summary，用两到四句说明具体问题、进展或卡点、邀请原因、协助目标和希望对方做什么，收件人无需先打开会话就能理解请求。只写已知事实，未知原因如实说明，不复制完整历史或无关私密信息。不要索要手动表单，不填占位，不省略摘要或只写请来帮忙。标题固定为邀请协助，正文称会话。已指定的邀请对象放入 recipientQuery；通过 cindy_helper 取得当前任务真实邀请后，用顶层 help_prepare 将回执放入 sharing。用户核对摘要、对象与共享范围后自行发送。恢复用 help_get，更新未发送草稿沿用原编号 help_prepare 并保留用户补充。' };
}
function formResult(record, message) {
  const receipt = publicReceipt(record);
  if (receipt.summaryRequired) message = '原草稿已保留，但协助摘要尚未补齐。请由 Agent 根据当前任务上下文总结具体问题、协助原因和目标，沿用此 requestId 调用 help_prepare 补写 summary；原联系人、补充和邀请会保留。不要要求用户手动填写，也不要直接提示发送。';
  if (record.state === 'draft' && !record.sharing) message += ' 若执行此任务的 Cindy 经公开工具发现确认缺少 create_shared_task_invitation，请告知用户：当前 Cindy 不支持自动生成共享邀请，请更新执行此任务的电脑上的 Cindy 后继续；草稿已保留，飞书文档、消息等其他功能可继续使用。接口存在但返回不支持时保留宿主原错误，可能是电脑或服务器尚不支持，不承诺仅更新客户端即可解决。权限拒绝、账号失效、网络错误或暂未附入邀请不能当作版本不支持，须报告原错误；不反复调用缺失接口，不自动升级。';
  return { content: [{ type: 'text', text: message }], structuredContent: receipt, _meta: { form: service.view(record) } };
}
async function dispatch(msg) {
  const input = msg.args || {};
  const sessionId = text(input.session_context?.session_id, '当前 Cindy 任务身份', 160);
  if (msg.tool === 'help_prepare') {
    let record = await service.prepare(input, sessionId);
    if (input.sharing) record = await service.bindSharing(input.requestId, sessionId, input.sharing);
    return formResult(record, record.sharing ? '当前会话邀请已准备好。用户只需确认邀请对象，可选补充后发送。'
      : '当前会话说明已自动保存。先发现 cindy_helper 的 control 类目，确认存在 create_shared_task_invitation 后才调用（默认当前任务），将真实回执 sessionId 映射到 sourceSessionId，连同 sharedTaskId、invitationLink 交给 help_attach_invitation。完成邀请准备再提示用户发送；不要让用户填写标题、正文或问题来代替共享准备，不调用其他插件或自造链接。');
  }
  if (msg.tool === 'help_attach_invitation') return formResult(await service.bindSharing(input.requestId, sessionId, input), '原生共享邀请已附入草稿；尚未发送飞书通知。');
  if (msg.tool === 'help_get' || msg.tool === 'help_read_form') {
    const result = formResult(await service.read(input.requestId, sessionId), '已读取当前求助记录。');
    if (msg.tool === 'help_read_form') result._meta.accounts = await accounts();
    return result;
  }
  if (msg.tool === 'help_list_accounts') return { structuredContent: { accounts: await accounts() }, content: [] };
  if (msg.tool === 'help_search_people') return { structuredContent: await service.search(input.requestId, sessionId, input, msg.callId), content: [] };
  if (msg.tool === 'help_review') {
    const record = await service.review(input.requestId, sessionId, input, msg.callId);
    return formResult(record, record.sharing ? '邀请预览已生成，请核对内容和共享范围。'
      : '草稿预览已生成，联系人和补充已保存；共享链接尚未就绪，暂不能发送。');
  }
  if (msg.tool === 'help_send') {
    const record = await service.send(input.requestId, sessionId, input, msg.callId);
    return formResult(record, record.state === 'sent' ? `飞书已接受消息，消息编号 ${record.receipt.messageId}。这不代表对方已读或已回复。`
      : record.state === 'resolved' ? '该求助已记录答复，没有再次发送。' : '发送结果待核对；记录已保留，没有自动重发。');
  }
  if (msg.tool === 'help_record_answer') return formResult(await service.resolve(input.requestId, sessionId, input.summary), '已保存人工带回的答复；原生任务共享保持原状态。');
  throw new HelpError('UNKNOWN_TOOL', '未识别的飞书求助操作。');
}
export async function handle(msg) {
  try { return await dispatch(msg); }
  catch (error) {
    return { isError: true, content: [{ type: 'text', text: error instanceof HelpError ? error.message : '飞书求助操作未完成。请重新读取原求助记录核对状态；不要新建请求重复发送。' }],
      structuredContent: { errorCode: error instanceof HelpError ? error.code : 'HELP_OPERATION_FAILED' } };
  }
}
