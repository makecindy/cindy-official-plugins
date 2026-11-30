'use strict';

const CHANNEL = 'cindy-plugin-worktree-cleaner';
const MAX_ANSWERED_CACHE = 256;

const CONFIRM_TEXTS = {
  'zh-CN': {
    slimBody: (name, size) => `将「${name}」内的可再生构建缓存（约 ${size}）移入系统废纸篓？源码与 Git 历史会完整保留。`,
    slimConfirm: '移入废纸篓',
    backupBody: (name) => `将「${name}」中未追踪的本地配置文件复制到主仓库（不会覆盖已有文件）？`,
    backupConfirm: '备份配置',
    pushBody: (name, branch) => `将工作树「${name}」的分支 ${branch} 推送到远端 origin？`,
    pushConfirm: '推送分支',
    pruneBody: '对已发现的主仓库执行 git worktree prune，清理失效的幽灵工作树记录？',
    pruneConfirm: '清理记录',
    cleanBody: (count, warn) => warn
      ? `将选中的 ${count} 个工作树移入系统废纸篓（含未提交改动或未推送提交）？`
      : `将选中的 ${count} 个闲置工作树移入系统废纸篓并清理 Git 记录？`,
    cleanConfirm: '移入废纸篓',
    cancel: '取消',
    cancelledMsg: '用户已取消操作。',
    confirmUnavailable: '当前无法弹出确认框，未执行任何修改。',
  },
  en: {
    slimBody: (name, size) => `Move regenerable build caches in "${name}" (${size}) to the system Trash? Source files and Git history stay intact.`,
    slimConfirm: 'Move to Trash',
    backupBody: (name) => `Copy untracked local config files from "${name}" to the main repository without overwriting existing files?`,
    backupConfirm: 'Back up files',
    pushBody: (name, branch) => `Push branch "${branch}" from worktree "${name}" to origin?`,
    pushConfirm: 'Push branch',
    pruneBody: 'Run git worktree prune across discovered repositories to remove missing administrative entries?',
    pruneConfirm: 'Prune entries',
    cleanBody: (count, warn) => warn
      ? `Move ${count} worktree(s) to the system Trash (includes uncommitted or unpushed work)?`
      : `Move ${count} worktree(s) to the system Trash and prune Git entries?`,
    cleanConfirm: 'Move to Trash',
    cancel: 'Cancel',
    cancelledMsg: 'Operation cancelled by user.',
    confirmUnavailable: 'Confirmation dialog was unavailable; no changes were made.',
  },
  ja: {
    slimBody: (name, size) => `「${name}」内の再生成可能なビルドキャッシュ（約 ${size}）をゴミ箱へ移動しますか？ソースと Git 履歴は保持されます。`,
    slimConfirm: 'ゴミ箱へ移動',
    backupBody: (name) => `「${name}」の未追跡設定ファイルを既存ファイルを上書きせずにメインリポジトリへコピーしますか？`,
    backupConfirm: 'コピーする',
    pushBody: (name, branch) => `worktree「${name}」のブランチ ${branch} を origin にプッシュしますか？`,
    pushConfirm: 'プッシュ',
    pruneBody: '検出されたリポジトリで git worktree prune を実行し、欠落した管理エントリを整理しますか？',
    pruneConfirm: '整理する',
    cleanBody: (count, warn) => warn
      ? `選択した ${count} 件の worktree（未コミットまたは未プッシュの変更を含む）をゴミ箱へ移動しますか？`
      : `選択した ${count} 件の worktree をゴミ箱へ移動し、Git エントリを整理しますか？`,
    cleanConfirm: 'ゴミ箱へ移動',
    cancel: 'キャンセル',
    cancelledMsg: 'ユーザーによりキャンセルされました。',
    confirmUnavailable: '確認ダイアログを表示できなかったため、変更は行われませんでした。',
  },
  ko: {
    slimBody: (name, size) => `"${name}" 내부의 재생성 가능한 빌드 캐시(약 ${size})를 휴지통으로 이동할까요? 소스 코드와 Git 기록은 유지됩니다.`,
    slimConfirm: '휴지통으로 이동',
    backupBody: (name) => `"${name}"의 미추적 설정 파일을 기존 파일을 덮어쓰지 않고 메인 저장소로 복사할까요?`,
    backupConfirm: '파일 백업',
    pushBody: (name, branch) => `worktree "${name}"의 "${branch}" 브랜치를 origin에 푸시할까요?`,
    pushConfirm: '브랜치 푸시',
    pruneBody: '발견된 저장소에서 git worktree prune을 실행하여 누락된 항목을 정리할까요?',
    pruneConfirm: '항목 정리',
    cleanBody: (count, warn) => warn
      ? `선택한 ${count}개의 worktree(미커밋 또는 미푸시 변경 포함)를 휴지통으로 이동할까요?`
      : `선택한 ${count}개의 worktree를 휴지통으로 이동하고 Git 항목을 정리할까요?`,
    cleanConfirm: '휴지통으로 이동',
    cancel: '취소',
    cancelledMsg: '사용자가 작업을 취소했습니다.',
    confirmUnavailable: '확인 창을 표시할 수 없어 변경 작업을 수행하지 않았습니다.',
  },
};

function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  if (value < 1024 * 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  return `${(value / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function baseName(rawPath) {
  const clean = String(rawPath || '').replace(/[\\/]+$/, '');
  const idx = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'));
  return idx >= 0 ? clean.slice(idx + 1) : clean || 'worktree';
}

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
    throw new Error((res && res.message) || 'Worktree Cleaner worker request failed');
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

async function runSlimWithConfirm(pathArg, callId) {
  const locale = await getHostLocale();
  const L = CONFIRM_TEXTS[locale];
  const precheck = await callWorker('worktree/verify', { path: pathArg }, callId, 15000);
  const wt = precheck.worktree;
  const check = await askConfirm({
    body: L.slimBody(wt.folderName, formatBytes(wt.cacheBytes)),
    confirmText: L.slimConfirm,
    cancelText: L.cancel,
    danger: true,
  });
  if (!check.allowed) return { ok: false, cancelled: check.cancelled, message: check.message };
  const out = await callWorker('worktree/slim', { path: pathArg }, callId, 60000);
  broadcast({ kind: 'event', name: 'changed', scan: out.scan });
  return out;
}

async function runBackupEnvWithConfirm(pathArg, callId) {
  const locale = await getHostLocale();
  const L = CONFIRM_TEXTS[locale];
  const precheck = await callWorker('worktree/verify', { path: pathArg }, callId, 15000);
  const wt = precheck.worktree;
  const check = await askConfirm({
    body: L.backupBody(wt.folderName),
    confirmText: L.backupConfirm,
    cancelText: L.cancel,
    danger: false,
  });
  if (!check.allowed) return { ok: false, cancelled: check.cancelled, message: check.message };
  return await callWorker('worktree/backupEnv', { path: pathArg }, callId, 30000);
}

async function runPushWithConfirm(pathArg, callId) {
  const locale = await getHostLocale();
  const L = CONFIRM_TEXTS[locale];
  const precheck = await callWorker('worktree/verify', { path: pathArg }, callId, 15000);
  const wt = precheck.worktree;
  const branch = wt.rawBranch || wt.branch;
  const check = await askConfirm({
    body: L.pushBody(wt.folderName, branch),
    confirmText: L.pushConfirm,
    cancelText: L.cancel,
    danger: false,
  });
  if (!check.allowed) return { ok: false, cancelled: check.cancelled, message: check.message };
  const out = await callWorker('worktree/push', { path: pathArg }, callId, 60000);
  broadcast({ kind: 'event', name: 'changed', scan: out.scan });
  return out;
}

async function runCleanWithConfirm(params = {}, callId) {
  const locale = await getHostLocale();
  const L = CONFIRM_TEXTS[locale];
  const pruneOnly = Boolean(params.prune_only ?? params.pruneOnly);
  const allowDirty = Boolean(params.allow_dirty_or_unpushed ?? params.allowDirtyOrUnpushed);

  if (pruneOnly) {
    const check = await askConfirm({
      body: L.pruneBody,
      confirmText: L.pruneConfirm,
      cancelText: L.cancel,
      danger: false,
    });
    if (!check.allowed) return { ok: false, cancelled: check.cancelled, message: check.message };
    const out = await callWorker('worktree/clean', { prune_only: true }, callId, 45000);
    broadcast({ kind: 'event', name: 'changed', scan: out.scan });
    return out;
  }

  const paths = Array.isArray(params.paths) ? params.paths.filter((p) => typeof p === 'string' && p.trim()) : [];
  if (paths.length === 0) {
    throw new Error('Provide at least one worktree path, or set prune_only to true');
  }

  let hasWarn = false;
  for (const p of paths) {
    const pre = await callWorker('worktree/verify', { path: p }, callId, 15000);
    const wt = pre.worktree;
    if (wt.status === 'unknown') {
      throw new Error(
        `Refused to clean ${wt.folderName || baseName(p)}: Git status or reachability check failed (${wt.checkError || 'unknown error'}).`,
      );
    }
    if (wt.status === 'dirty' || wt.status === 'unpushed') {
      if (!allowDirty) {
        throw new Error(
          `Refused to clean ${wt.folderName || baseName(p)} (${wt.status}). Commit/push changes first or set allow_dirty_or_unpushed to true.`,
        );
      }
      hasWarn = true;
    }
  }

  const check = await askConfirm({
    body: L.cleanBody(paths.length, hasWarn),
    confirmText: L.cleanConfirm,
    cancelText: L.cancel,
    danger: true,
  });
  if (!check.allowed) return { ok: false, cancelled: check.cancelled, message: check.message };

  const out = await callWorker(
    'worktree/clean',
    { paths, prune_only: false, allow_dirty_or_unpushed: allowDirty },
    callId,
    90000,
  );
  broadcast({ kind: 'event', name: 'changed', scan: out.scan });
  return out;
}

const VIEW_METHODS = {
  scan: (p) => callWorker('worktree/scan', p || {}, undefined, 45000),
  inspect: (p) => callWorker('worktree/inspect', { path: p && p.path }, undefined, 30000),
  slim: (p) => runSlimWithConfirm(p && p.path),
  backupEnv: (p) => runBackupEnvWithConfirm(p && p.path),
  push: (p) => runPushWithConfirm(p && p.path),
  clean: (p) => runCleanWithConfirm(p || {}),
  reveal: (p) => callWorker('worktree/reveal', { path: p && p.path }, undefined, 15000),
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
    if (msg.tool === 'worktree_scan') {
      result = await callWorker('worktree/scan', args, msg.callId, 45000);
    } else if (msg.tool === 'worktree_inspect') {
      result = await callWorker('worktree/inspect', { path: args.path }, msg.callId, 30000);
    } else if (msg.tool === 'worktree_slim') {
      result = await runSlimWithConfirm(args.path, msg.callId);
    } else if (msg.tool === 'worktree_backup_env') {
      result = await runBackupEnvWithConfirm(args.path, msg.callId);
    } else if (msg.tool === 'worktree_clean') {
      result = await runCleanWithConfirm(args, msg.callId);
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
