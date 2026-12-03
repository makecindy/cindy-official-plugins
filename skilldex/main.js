'use strict';

const CHANNEL = 'cindy-plugin-skilldex';
const MAX_ANSWERED_CACHE = 256;

const CONFIRM_TEXTS = {
  'zh-CN': {
    archiveBody: (count) => `将选中的 ${count} 个技能无损移入同级 skills-archive 收纳箱？随时可一键恢复。`,
    archiveConfirm: '移入收纳箱',
    restoreBody: (count) => `从 skills-archive 收纳箱恢复选中的 ${count} 个技能？`,
    restoreConfirm: '恢复技能',
    dedupBody: (groupId) => `整理解除重复技能组「${groupId}」中的冗余软链或重复副本（真实源码不会删除）？`,
    dedupConfirm: '安全去重',
    cancel: '取消',
    cancelledMsg: '用户已取消操作。',
    confirmUnavailable: '当前无法弹出确认框，未执行任何修改。',
  },
  en: {
    archiveBody: (count) => `Move ${count} skill folder(s) into their sibling skills-archive directory? You can restore them anytime.`,
    archiveConfirm: 'Archive',
    restoreBody: (count) => `Restore ${count} archived skill folder(s) back to active use?`,
    restoreConfirm: 'Restore',
    dedupBody: (groupId) => `Resolve duplicate skill group "${groupId}" by unlinking redundant symlinks or archiving extra copies? Real source files are preserved.`,
    dedupConfirm: 'Deduplicate',
    cancel: 'Cancel',
    cancelledMsg: 'Operation cancelled by user.',
    confirmUnavailable: 'Confirmation dialog was unavailable; no changes were made.',
  },
  ja: {
    archiveBody: (count) => `選択した ${count} 件のスキルを skills-archive へ退避しますか？いつでも復元できます。`,
    archiveConfirm: 'アーカイブ',
    restoreBody: (count) => `選択した ${count} 件のスキルをアーカイブから復元しますか？`,
    restoreConfirm: '復元する',
    dedupBody: (groupId) => `重複スキルグループ「${groupId}」の冗長なシンボリックリンク解除またはアーカイブ退避を行いますか？（実体ファイルは保持されます）`,
    dedupConfirm: '整理する',
    cancel: 'キャンセル',
    cancelledMsg: 'ユーザーによりキャンセルされました。',
    confirmUnavailable: '確認ダイアログを表示できなかったため、変更は行われませんでした。',
  },
  ko: {
    archiveBody: (count) => `선택한 ${count}개의 스킬 폴더를 인접한 skills-archive 보관함으로 이동할까요? 언제든 복원할 수 있습니다.`,
    archiveConfirm: '보관하기',
    restoreBody: (count) => `보관된 ${count}개의 스킬 폴더를 다시 활성화할까요?`,
    restoreConfirm: '복원하기',
    dedupBody: (groupId) => `중복 스킬 그룹 "${groupId}"의 불필요한 심볼릭 링크를 해제하거나 추가 복사본을 보관함으로 이동할까요? 원본 파일은 유지됩니다.`,
    dedupConfirm: '중복 정리',
    cancel: '취소',
    cancelledMsg: '사용자가 작업을 취소했습니다.',
    confirmUnavailable: '확인 창을 표시할 수 없어 변경 작업을 수행하지 않았습니다.',
  },
};

async function getHostLocale() {
  try {
    const res = await cindy.request({ kind: 'app-context' });
    const ctx = (res && res.context) || {};
    const loc = ctx.uiLocale || ctx.locale || 'en';
    return CONFIRM_TEXTS[loc] ? loc : 'en';
  } catch (_) {
    return 'en';
  }
}

async function askConfirm({ body, confirmText, cancelText, danger = false }) {
  const locale = await getHostLocale();
  const L = CONFIRM_TEXTS[locale];
  const res = await cindy.confirm({
    body: String(body || '').slice(0, 300),
    confirmText: String(confirmText || '').slice(0, 12),
    cancelText: String(cancelText || L.cancel).slice(0, 12),
    danger: Boolean(danger),
  });
  if (res && res.ok && res.confirmed) return { allowed: true };
  if (res && res.ok) return { allowed: false, cancelled: true, message: L.cancelledMsg };
  return { allowed: false, cancelled: false, message: L.confirmUnavailable };
}

async function callWorker(method, params = {}, callId = undefined, timeoutMs = 45000) {
  const req = {
    method,
    params,
    timeoutMs,
  };
  if (callId) {
    req.callId = callId;
    req.cancelWithCall = true;
  }
  const res = await cindy.node.request(req);
  if (!res || !res.ok) {
    throw new Error((res && res.message) || 'SkillDex worker request failed');
  }
  return res.result;
}

let channel = null;
function broadcast(msg) {
  try {
    if (!channel) channel = new BroadcastChannel(CHANNEL);
    channel.postMessage(msg);
  } catch (_) {
    /* ignore when view is closed */
  }
}

async function runArchiveWithConfirm(params = {}, callId) {
  const mode = params.mode === 'restore' ? 'restore' : 'archive';
  const paths = Array.isArray(params.folder_paths || params.folderPaths)
    ? (params.folder_paths || params.folderPaths).filter((p) => typeof p === 'string' && p.trim())
    : [];
  if (paths.length === 0) {
    throw new Error('folder_paths must contain at least one path');
  }

  await callWorker('skilldex/verifyPaths', { mode, folder_paths: paths }, callId, 15000);

  const locale = await getHostLocale();
  const L = CONFIRM_TEXTS[locale];
  const check = await askConfirm({
    body: mode === 'restore' ? L.restoreBody(paths.length) : L.archiveBody(paths.length),
    confirmText: mode === 'restore' ? L.restoreConfirm : L.archiveConfirm,
    cancelText: L.cancel,
    danger: false,
  });
  if (!check.allowed) return { ok: false, cancelled: check.cancelled, message: check.message };

  const out = await callWorker('skilldex/archive', { mode, folder_paths: paths }, callId, 45000);
  broadcast({ kind: 'event', name: 'changed', audit: out.audit });
  return out;
}

async function runDeduplicateWithConfirm(params = {}, callId) {
  const groupId = String(params.group_id || params.groupId || '').trim();
  if (!groupId) throw new Error('group_id is required');

  const locale = await getHostLocale();
  const L = CONFIRM_TEXTS[locale];
  const check = await askConfirm({
    body: L.dedupBody(groupId),
    confirmText: L.dedupConfirm,
    cancelText: L.cancel,
    danger: false,
  });
  if (!check.allowed) return { ok: false, cancelled: check.cancelled, message: check.message };

  const out = await callWorker('skilldex/deduplicate', { group_id: groupId }, callId, 45000);
  broadcast({ kind: 'event', name: 'changed', audit: out.audit });
  return out;
}

const VIEW_METHODS = {
  reviewContent: (p) => callWorker('skilldex/reviewContent', { cursor: p && p.cursor, excerpts: true }),
  audit: (p) => callWorker('skilldex/audit', p || {}, undefined, 45000),
  inspect: (p) => callWorker('skilldex/inspect', { skill_path: p && p.skill_path }, undefined, 25000),
  archive: (p) => runArchiveWithConfirm(p || {}),
  deduplicate: (p) => runDeduplicateWithConfirm(p || {}),
  reveal: (p) => callWorker('skilldex/reveal', { skill_path: p && p.skill_path }, undefined, 15000),
};

const answered = new Map();

function rememberAnswer(id, replyPayload) {
  if (answered.size >= MAX_ANSWERED_CACHE) {
    const oldest = answered.keys().next().value;
    if (oldest !== undefined) answered.delete(oldest);
  }
  answered.set(id, replyPayload);
}

function startViewChannel() {
  let listener;
  try {
    listener = new BroadcastChannel(CHANNEL);
  } catch (_) {
    return;
  }
  listener.onmessage = async (ev) => {
    const msg = ev.data;
    if (!msg || msg.kind !== 'req' || typeof msg.id !== 'string') return;
    if (answered.has(msg.id)) {
      const cached = answered.get(msg.id);
      if (cached) broadcast(cached);
      return;
    }
    answered.set(msg.id, null);
    const fn = VIEW_METHODS[msg.method];
    let response;
    try {
      if (!fn) throw new Error(`Unknown view method: ${msg.method}`);
      const data = await fn(msg.params || {});
      response = { kind: 'res', id: msg.id, ok: true, data };
    } catch (err) {
      response = {
        kind: 'res',
        id: msg.id,
        ok: false,
        error: err && err.message ? String(err.message) : 'Request failed',
      };
    }
    rememberAnswer(msg.id, response);
    broadcast(response);
  };
}

startViewChannel();

cindy.onHostMessage(async (msg) => {
  if (!msg) return;
  if (msg.type === 'host-context-changed') {
    broadcast({ kind: 'event', name: 'host-context-changed', context: msg.context || {} });
    return;
  }
  if (msg.type !== 'tool-call') return;

  const args = msg.args || {};
  try {
    let result;
    if (msg.tool === 'skilldex_review_content') {
      // Keep verbatim instructions in the local view. The agent receives rule IDs and source locations.
      result = await callWorker('skilldex/reviewContent', { cursor: args.cursor }, msg.callId);
    } else if (msg.tool === 'skilldex_audit') {
      result = await callWorker('skilldex/audit', args, msg.callId, 45000);
    } else if (msg.tool === 'skilldex_inspect') {
      result = await callWorker('skilldex/inspect', { skill_path: args.skill_path }, msg.callId, 25000);
    } else if (msg.tool === 'skilldex_archive') {
      result = await runArchiveWithConfirm(args, msg.callId);
    } else if (msg.tool === 'skilldex_deduplicate') {
      result = await runDeduplicateWithConfirm(args, msg.callId);
    } else {
      throw new Error(`Unsupported tool: ${msg.tool}`);
    }
    cindy.send({ type: 'tool-result', callId: msg.callId, ok: true, result });
  } catch (err) {
    cindy.send({
      type: 'tool-result',
      callId: msg.callId,
      ok: false,
      error: err && err.message ? String(err.message) : 'Tool execution failed',
    });
  }
});
