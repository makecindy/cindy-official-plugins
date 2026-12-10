// Shared by the invitation tool catalog and MCP Apps appInfo. Change it when
// the invitation interface changes, independently of the plugin release.
export const INVITATION_VERSION = '2.5.1';
export const REVIEW_FORMAT = 'current-session-invitation-context-v3';
const DEFAULT_SUMMARY = '邀请你加入当前会话，一起查看上下文并协助处理。';
export const SHARE_NOTICE = '对方将查看原任务的完整历史、工具结果和附件，并可使用同一个 Agent 及任务现有权限。邀请可转发；关闭求助不会停止任务共享。';

export class HelpError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
export function fail(code, message) { throw new HelpError(code, message); }
export function text(value, label, max = 2000, optional = false) {
  if (optional && (value === undefined || (typeof value === 'string' && !value.trim()))) return '';
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value))
    fail('INVALID_INPUT', `${label}不能为空且不能超过 ${max} 字符。`);
  return value.trim();
}
export function requestId(value) {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value))
    fail('INVALID_INPUT', '求助编号无效。');
  return value;
}
export function openId(value) {
  if (typeof value !== 'string' || !/^ou_[A-Za-z0-9_-]{4,128}$/.test(value)) fail('INVALID_IDENTITY', '飞书身份无效，请重新选择联系人。');
  return value;
}
// The same identity decision protects search, restored previews and sending.
// A name without email is usable only in a complete, unambiguous result set;
// unseen pages must not make a same-name person look unique.
export function contactChoices(cache) {
  const users = Array.isArray(cache?.users) ? cache.users : [];
  const normalize = function (value) { return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').toLowerCase() : ''; };
  const complete = cache?.firstPage === true && cache.hasMore === false;
  return users.map(function (person) {
    const name = normalize(person.name), email = normalize(person.email);
    const sameName = users.filter(function (other) { return other.openId !== person.openId && normalize(other.name) === name; });
    const duplicate = sameName.some(function (other) { return normalize(other.email) === email; });
    return { ...person, selectable: Boolean(name && !duplicate && (email || (complete && !sameName.length))) };
  });
}
export function invitation(value) {
  const input = text(value, '共享邀请', 4096);
  let url;
  try { url = new URL(input); } catch { fail('INVALID_INVITATION', '请使用 Cindy 原生“共享任务”生成的完整邀请链接。'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search ||
      !url.pathname.endsWith('/shared-task/join') || !/^#[A-Za-z0-9_-]{43}(\?app=(cindy|cindycn|cindydev))?$/.test(url.hash))
    fail('INVALID_INVITATION', '这不是原生共享任务邀请；普通 session 链接不能用于跨账号加入。');
  return input;
}
function hasContextSummary(value) {
  // Recognize the exact fallback emitted by older releases, not arbitrary prose.
  // The Agent owns semantic quality; the plugin never invents missing context.
  return typeof value === 'string' && value.trim() !== '' && value.trim() !== DEFAULT_SUMMARY;
}
export function requireContextSummary(value) {
  const summary = text(value, 'Agent 整理的协助摘要', 1600, true);
  if (!hasContextSummary(summary)) fail('SUMMARY_REQUIRED', '请由 Agent 根据当前会话补充协助摘要：正在解决的问题、需要协助的原因和希望对方帮助完成什么。不要要求用户手动填写；未知信息如实说明。');
  return summary;
}
export function fields(input) {
  const summary = requireContextSummary(input.summary);
  return {
    title: text(input.title, '当前会话标题', 100, true) || '当前会话',
    summary
  };
}
export function invitationFields(record) {
  if (typeof record.fields.summary === 'string') return record.fields;
  // Read old drafts without requiring the user to complete the previous questionnaire.
  const old = record.fields;
  const usable = function (value) { return typeof value === 'string' && value.trim() && !/待补充|待完善|本轮尚未提供/.test(value); };
  return { title: usable(old.title) ? old.title : '当前会话',
    summary: [old.goal, old.blocker, old.question].filter(usable).join('\n') || DEFAULT_SUMMARY };
}
export function needsContextSummary(record) {
  return record.state === 'draft' && !hasContextSummary(invitationFields(record).summary);
}
export function messageContent(record, preview = false) {
  if (!record.sharing && !preview) fail('INVITATION_REQUIRED', '共享链接尚未就绪，暂不能发送；需先取得当前会话的原生共享邀请。');
  const body = invitationFields(record);
  const content = [
    [{ tag: 'text', text: `${record.recipient.name}，${record.sender.name} 邀请你加入当前 Cindy 会话，一起协助处理。` }],
    [record.sharing ? { tag: 'a', text: '加入会话，一起协助', href: record.sharing.invitationLink }
      : { tag: 'text', text: '【共享入口尚未生成，此草稿暂不能发送】' }],
    [{ tag: 'text', text: body.summary }]
  ];
  if (record.note) content.push([{ tag: 'text', text: `附加补充\n${record.note}` }]);
  if (record.sharing) content.push([{ tag: 'text', text: '点击上方邀请进入会话，查看完整上下文并一起讨论；也可在飞书回复邀请人。' }]);
  return { zh_cn: { title: '邀请协助', content } };
}
export function publicReceipt(record) {
  return { requestId: record.id, title: record.fields.title, state: record.state, revision: record.revision,
    summaryRequired: needsContextSummary(record),
    sender: record.sender ? { name: record.sender.name, openId: record.sender.openId } : null,
    recipient: record.recipient ? { name: record.recipient.name, openId: record.recipient.openId, email: record.recipient.email || '' } : null,
    messageId: record.receipt?.messageId || null, chatId: record.receipt?.chatId || null,
    acceptedAt: record.receipt?.acceptedAt || null, resolution: record.resolution || null,
    error: record.error || null, sharing: record.sharing ? 'invitation-attached' : 'invitation-required' };
}
