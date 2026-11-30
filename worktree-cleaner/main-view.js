'use strict';

const CHANNEL = 'cindy-plugin-worktree-cleaner';
const bc = new BroadcastChannel(CHANNEL);

const STRINGS = {
  'zh-CN': {
    worktrees: '衍生工作树',
    diskUsed: '总占用',
    caches: '可回收缓存',
    prune: '清理幽灵记录',
    cleanSafe: '清理闲置项',
    filterAll: '全部',
    filterSafe: '可安全清理',
    filterDirty: '有未提交改动',
    filterUnpushed: '未推送提交',
    filterMissing: '目录缺失',
    searchPlaceholder: '搜索仓库、分支或路径…',
    reveal: '打开目录',
    slimCaches: '瘦身缓存',
    backupEnv: '备份 .env',
    push: '推送分支',
    moveToTrash: '移入废纸篓',
    scanning: '扫描中…',
    empty: '未发现遗留的衍生 Git worktree',
    safe: '安全',
    dirty: '有改动',
    unpushed: '未推送',
    unknown: '未知',
    missing: '缺失',
    cacheTag: '缓存',
    envTag: '配置',
    commitsTitle: '最近提交',
    statusTitle: '变更文件',
    diffTitle: 'Diff 预览',
    cachesTitle: '构建缓存目录',
    preciousTitle: '未追踪本地配置',
    cleanDiff: '工作区干净，无未提交的追踪文件改动',
    inspectFailed: '无法完成 Git 状态核查，已拒绝自动标记为安全：',
    missingHint: '物理目录已不存在，点击顶部「清理幽灵记录」即可移除残留登记。',
    loadingDiff: '读取变更详情…',
    refreshLabel: '刷新',
    closeLabel: '关闭',
  },
  en: {
    worktrees: 'Worktrees',
    diskUsed: 'Disk Used',
    caches: 'Reclaimable Caches',
    prune: 'Prune Stale',
    cleanSafe: 'Clean Safe',
    filterAll: 'All',
    filterSafe: 'Safe',
    filterDirty: 'Modified',
    filterUnpushed: 'Unpushed',
    filterMissing: 'Missing',
    searchPlaceholder: 'Filter by repo, branch, or path…',
    reveal: 'Reveal',
    slimCaches: 'Slim Caches',
    backupEnv: 'Back Up .env',
    push: 'Push',
    moveToTrash: 'Move to Trash',
    scanning: 'Scanning…',
    empty: 'No linked Git worktrees found',
    safe: 'Safe',
    dirty: 'Modified',
    unpushed: 'Unpushed',
    unknown: 'Unknown',
    missing: 'Missing',
    cacheTag: 'Cache',
    envTag: 'Config',
    commitsTitle: 'Recent Commits',
    statusTitle: 'Working Tree Status',
    diffTitle: 'Diff Preview',
    cachesTitle: 'Build Caches',
    preciousTitle: 'Untracked Config Files',
    cleanDiff: 'No uncommitted changes in tracked files',
    inspectFailed: 'Git inspection failed; cleanup refused until resolved: ',
    missingHint: 'Directory is already gone on disk. Use Prune Stale to clean its Git metadata.',
    loadingDiff: 'Loading diff…',
    refreshLabel: 'Refresh',
    closeLabel: 'Close',
  },
  ja: {
    worktrees: 'Worktree',
    diskUsed: '合計サイズ',
    caches: '削減可能キャッシュ',
    prune: '孤立記録を整理',
    cleanSafe: '安全項目を整理',
    filterAll: 'すべて',
    filterSafe: '安全',
    filterDirty: '未コミット',
    filterUnpushed: '未プッシュ',
    filterMissing: '欠落',
    searchPlaceholder: 'リポジトリ・ブランチ・パスで検索…',
    reveal: 'フォルダを開く',
    slimCaches: 'キャッシュ削減',
    backupEnv: '.env 退避',
    push: 'プッシュ',
    moveToTrash: 'ゴミ箱へ移動',
    scanning: 'スキャン中…',
    empty: 'リンク済み Git worktree は見つかりませんでした',
    safe: '安全',
    dirty: '変更あり',
    unpushed: '未プッシュ',
    unknown: '不明',
    missing: '欠落',
    cacheTag: 'キャッシュ',
    envTag: '設定',
    commitsTitle: '直近のコミット',
    statusTitle: '変更ステータス',
    diffTitle: '差分プレビュー',
    cachesTitle: 'ビルドキャッシュ',
    preciousTitle: '未追跡の設定ファイル',
    cleanDiff: '追跡ファイルに未コミットの変更はありません',
    inspectFailed: 'Git の状態確認に失敗したため、安全とは判定できません: ',
    missingHint: 'ディレクトリは既に存在しません。「孤立記録を整理」でメタデータを削除できます。',
    loadingDiff: '差分を読み込み中…',
    refreshLabel: '更新',
    closeLabel: '閉じる',
  },
  ko: {
    worktrees: 'Worktree',
    diskUsed: '총 사용량',
    caches: '정리 가능 캐시',
    prune: '유령 항목 정리',
    cleanSafe: '안전 항목 정리',
    filterAll: '전체',
    filterSafe: '안전',
    filterDirty: '변경됨',
    filterUnpushed: '미푸시',
    filterMissing: '누락됨',
    searchPlaceholder: '저장소, 브랜치, 경로 검색…',
    reveal: '폴더 열기',
    slimCaches: '캐시 비우기',
    backupEnv: '.env 백업',
    push: '푸시',
    moveToTrash: '휴지통으로 이동',
    scanning: '스캔 중…',
    empty: '연결된 Git worktree가 없습니다',
    safe: '안전',
    dirty: '변경됨',
    unpushed: '미푸시',
    unknown: '알 수 없음',
    missing: '누락됨',
    cacheTag: '캐시',
    envTag: '설정',
    commitsTitle: '최근 커밋',
    statusTitle: '작업 트리 상태',
    diffTitle: 'Diff 미리보기',
    cachesTitle: '빌드 캐시',
    preciousTitle: '미추적 설정 파일',
    cleanDiff: '추적된 파일에 커밋되지 않은 변경 사항이 없습니다',
    inspectFailed: 'Git 상태 확인에 실패하여 안전 항목으로 표시되지 않았습니다: ',
    missingHint: '디스크에 디렉터리가 없습니다. 상단의 유령 항목 정리를 실행하세요.',
    loadingDiff: '변경 내역 불러오는 중…',
    refreshLabel: '새로고침',
    closeLabel: '닫기',
  },
};

let T = STRINGS.en;
let currentFilter = 'all';
let searchQuery = '';
let scanData = { summary: null, items: [] };
let selectedPath = null;
let pendingSeq = 0;
const pendingCalls = new Map();

function $(sel) {
  return document.querySelector(sel);
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function statusLabel(status) {
  if (status === 'safe') return T.safe;
  if (status === 'dirty') return T.dirty;
  if (status === 'unpushed') return T.unpushed;
  if (status === 'unknown') return T.unknown;
  if (status === 'missing') return T.missing;
  return status;
}

function setStatus(text, isError = false) {
  const el = $('#status-pill');
  el.textContent = text || '';
  el.classList.toggle('error', Boolean(isError));
}

async function callBrain(method, params = {}, timeoutMs = 60000) {
  await fetch('/wake').catch(() => {});
  const id = `wt-${Date.now()}-${(pendingSeq += 1)}`;
  const payload = { kind: 'req', id, method, params };

  return new Promise((resolve, reject) => {
    const retryTimer = setInterval(() => {
      bc.postMessage(payload);
    }, 450);
    const expireTimer = setTimeout(() => {
      clearInterval(retryTimer);
      pendingCalls.delete(id);
      reject(new Error('Request timed out'));
    }, timeoutMs);

    pendingCalls.set(id, {
      done(msg) {
        clearInterval(retryTimer);
        clearTimeout(expireTimer);
        pendingCalls.delete(id);
        if (msg.ok) resolve(msg.data);
        else reject(new Error(msg.error || 'Operation failed'));
      },
    });
    bc.postMessage(payload);
  });
}

bc.addEventListener('message', (ev) => {
  const msg = ev.data;
  if (!msg) return;
  if (msg.kind === 'res' && pendingCalls.has(msg.id)) {
    pendingCalls.get(msg.id).done(msg);
    return;
  }
  if (msg.kind === 'event' && msg.name === 'changed') {
    if (msg.scan && msg.scan.items) {
      applyScan(msg.scan);
    } else {
      refresh();
    }
    return;
  }
  if (msg.kind === 'event' && msg.name === 'host-context-changed') {
    loadLocale().then(() => renderAll());
  }
});

let localeSeq = 0;
async function loadLocale() {
  const seq = (localeSeq += 1);
  try {
    const res = await fetch('/app-context');
    if (seq !== localeSeq) return;
    const json = await res.json();
    const ctx = (json && json.context) || {};
    const code = ctx.uiLocale || ctx.locale || 'en';
    T = STRINGS[code] || STRINGS.en;
    document.documentElement.lang = STRINGS[code] ? code : 'en';
  } catch (_) {
    if (seq !== localeSeq) return;
    T = STRINGS.en;
  }
  applyStaticTranslations();
}

function applyStaticTranslations() {
  document.querySelectorAll('[data-i18n]').forEach((node) => {
    const key = node.getAttribute('data-i18n');
    if (key && T[key]) node.textContent = T[key];
  });
  $('#search-input').placeholder = T.searchPlaceholder;
  $('#btn-refresh').setAttribute('aria-label', T.refreshLabel);
  $('#btn-close-inspector').setAttribute('aria-label', T.closeLabel);
}

function filteredItems() {
  const q = searchQuery.trim().toLowerCase();
  return (scanData.items || []).filter((item) => {
    if (currentFilter !== 'all' && item.status !== currentFilter) return false;
    if (!q) return true;
    return (
      item.folderName.toLowerCase().includes(q) ||
      item.repoName.toLowerCase().includes(q) ||
      item.branch.toLowerCase().includes(q) ||
      item.path.toLowerCase().includes(q) ||
      item.source.toLowerCase().includes(q)
    );
  });
}

function renderSummary() {
  const s = scanData.summary || {
    totalCount: 0,
    safeCount: 0,
    dirtyCount: 0,
    unpushedCount: 0,
    missingCount: 0,
    totalBytes: 0,
    cacheBytes: 0,
    safeBytes: 0,
  };
  $('#m-total').textContent = String(s.totalCount);
  $('#m-disk').textContent = formatBytes(s.totalBytes);
  $('#m-cache').textContent = formatBytes(s.cacheBytes);

  $('#c-all').textContent = String(s.totalCount);
  $('#c-safe').textContent = String(s.safeCount);
  $('#c-dirty').textContent = String(s.dirtyCount);
  $('#c-unpushed').textContent = String(s.unpushedCount);
  $('#c-missing').textContent = String(s.missingCount);

  const cleanBtn = $('#btn-clean-safe');
  cleanBtn.disabled = s.safeCount === 0;
  cleanBtn.textContent = s.safeCount > 0 ? `${T.cleanSafe} (${s.safeCount})` : T.cleanSafe;
}

function renderList() {
  const pane = $('#list-pane');
  const items = filteredItems();
  if (items.length === 0) {
    pane.innerHTML = `<div class="empty-state">${escapeHtml(T.empty)}</div>`;
    return;
  }

  pane.innerHTML = items
    .map((item) => {
      const selected = item.path === selectedPath ? ' selected' : '';
      const cacheChip = item.cacheBytes > 0
        ? `<span class="chip subtle">${escapeHtml(T.cacheTag)} ${escapeHtml(formatBytes(item.cacheBytes))}</span>`
        : '';
      const envChip = item.precious && item.precious.length > 0
        ? `<span class="chip warn">${escapeHtml(T.envTag)} · ${item.precious.length}</span>`
        : '';
      return `
        <article class="wt-row${selected}" role="listitem" data-path="${escapeHtml(item.path)}" tabindex="0">
          <div class="wt-main">
            <div class="wt-title-line">
              <span class="dot status-${escapeHtml(item.status)}"></span>
              <strong class="wt-repo">${escapeHtml(item.repoName)}</strong>
              <span class="wt-slash">/</span>
              <span class="wt-branch">${escapeHtml(item.branch)}</span>
              <span class="chip source">${escapeHtml(item.source)}</span>
            </div>
            <div class="wt-sub-line">
              <span class="wt-folder">${escapeHtml(item.path)}</span>
            </div>
          </div>
          <div class="wt-meta">
            ${envChip}
            ${cacheChip}
            <span class="wt-size">${escapeHtml(formatBytes(item.totalBytes))}</span>
            <span class="badge status-${escapeHtml(item.status)}">${escapeHtml(statusLabel(item.status))}</span>
          </div>
        </article>
      `;
    })
    .join('');
}

async function openInspector(targetPath) {
  selectedPath = targetPath;
  renderList();

  const item = (scanData.items || []).find((x) => x.path === targetPath);
  const inspector = $('#inspector');
  if (!item) {
    inspector.hidden = true;
    return;
  }

  inspector.hidden = false;
  $('#ins-name').textContent = `${item.repoName} / ${item.branch}`;
  const stBadge = $('#ins-status');
  stBadge.textContent = statusLabel(item.status);
  stBadge.className = `badge status-${item.status}`;
  $('#ins-path').textContent = item.path;

  $('#btn-slim').hidden = !(item.cacheBytes > 0 && item.exists && item.status !== 'unknown');
  $('#btn-backup-env').hidden = !(item.precious && item.precious.length > 0 && item.exists);
  $('#btn-push').hidden = !(item.exists && !item.detached && item.unpushedCount > 0);
  $('#btn-trash-one').hidden = (!item.exists && item.status === 'missing') || item.status === 'unknown';

  const body = $('#ins-body');
  if (!item.exists) {
    body.innerHTML = `<p class="hint">${escapeHtml(T.missingHint)}</p>`;
    return;
  }

  body.innerHTML = `<p class="hint">${escapeHtml(T.loadingDiff)}</p>`;
  try {
    const detail = await callBrain('inspect', { path: targetPath });
    if (selectedPath !== targetPath) return;

    const sections = [];
    if (item.caches && item.caches.length > 0) {
      sections.push(`
        <section class="ins-block">
          <h3>${escapeHtml(T.cachesTitle)}</h3>
          <div class="kv-list">
            ${item.caches.map((c) => `<div class="kv-row"><code>${escapeHtml(c.relPath)}</code><span>${escapeHtml(formatBytes(c.bytes))}</span></div>`).join('')}
          </div>
        </section>
      `);
    }
    if (item.precious && item.precious.length > 0) {
      sections.push(`
        <section class="ins-block">
          <h3>${escapeHtml(T.preciousTitle)}</h3>
          <div class="kv-list">
            ${item.precious.map((p) => `<div class="kv-row"><code>${escapeHtml(p.relPath)}</code><span>${escapeHtml(formatBytes(p.bytes))}</span></div>`).join('')}
          </div>
        </section>
      `);
    }
    if (detail.statusLines && detail.statusLines.length > 0) {
      sections.push(`
        <section class="ins-block">
          <h3>${escapeHtml(T.statusTitle)}</h3>
          <pre class="code-box">${escapeHtml(detail.statusLines.join('\n'))}</pre>
        </section>
      `);
    }
    if (detail.commits && detail.commits.length > 0) {
      sections.push(`
        <section class="ins-block">
          <h3>${escapeHtml(T.commitsTitle)}</h3>
          <pre class="code-box">${escapeHtml(detail.commits.join('\n'))}</pre>
        </section>
      `);
    }
    if (detail.inspectError || item.checkError) {
      sections.unshift(`
        <section class="ins-block">
          <p class="hint error-text">${escapeHtml(T.inspectFailed + (detail.inspectError || item.checkError))}</p>
        </section>
      `);
    }
    sections.push(`
      <section class="ins-block">
        <h3>${escapeHtml(T.diffTitle)}</h3>
        <pre class="code-box">${escapeHtml(detail.diffText || (detail.inspectError ? detail.inspectError : T.cleanDiff))}</pre>
      </section>
    `);

    body.innerHTML = sections.join('');
  } catch (err) {
    body.innerHTML = `<p class="hint error-text">${escapeHtml(err.message)}</p>`;
  }
}

function applyScan(scan) {
  scanData = scan || { summary: null, items: [] };
  if (selectedPath && !(scanData.items || []).some((x) => x.path === selectedPath)) {
    selectedPath = null;
    $('#inspector').hidden = true;
  }
  renderAll();
}

function renderAll() {
  renderSummary();
  renderList();
  if (selectedPath) openInspector(selectedPath);
}

async function refresh() {
  setStatus(T.scanning);
  try {
    const res = await callBrain('scan', {});
    applyScan(res);
    setStatus('');
  } catch (err) {
    setStatus(err.message, true);
  }
}

$('#btn-refresh').addEventListener('click', () => refresh());

$('#btn-prune').addEventListener('click', async () => {
  try {
    const res = await callBrain('clean', { prune_only: true });
    if (res && res.scan) applyScan(res.scan);
  } catch (err) {
    setStatus(err.message, true);
  }
});

$('#btn-clean-safe').addEventListener('click', async () => {
  const safePaths = (scanData.items || []).filter((x) => x.status === 'safe').map((x) => x.path);
  if (safePaths.length === 0) return;
  try {
    const res = await callBrain('clean', { paths: safePaths, allow_dirty_or_unpushed: false });
    if (res && res.scan) applyScan(res.scan);
  } catch (err) {
    setStatus(err.message, true);
  }
});

$('#segments').addEventListener('click', (ev) => {
  const btn = ev.target.closest('button[data-filter]');
  if (!btn) return;
  currentFilter = btn.getAttribute('data-filter') || 'all';
  document.querySelectorAll('#segments .seg').forEach((el) => {
    const active = el === btn;
    el.classList.toggle('active', active);
    el.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  renderList();
});

$('#search-input').addEventListener('input', (ev) => {
  searchQuery = ev.target.value || '';
  renderList();
});

$('#list-pane').addEventListener('click', (ev) => {
  const row = ev.target.closest('.wt-row');
  if (!row) return;
  const p = row.getAttribute('data-path');
  if (p) openInspector(p);
});

$('#list-pane').addEventListener('keydown', (ev) => {
  if (ev.key !== 'Enter' && ev.key !== ' ') return;
  const row = ev.target.closest('.wt-row');
  if (!row) return;
  ev.preventDefault();
  const p = row.getAttribute('data-path');
  if (p) openInspector(p);
});

$('#btn-close-inspector').addEventListener('click', () => {
  selectedPath = null;
  $('#inspector').hidden = true;
  renderList();
});

$('#btn-reveal').addEventListener('click', async () => {
  if (!selectedPath) return;
  try {
    await callBrain('reveal', { path: selectedPath });
  } catch (err) {
    setStatus(err.message, true);
  }
});

$('#btn-slim').addEventListener('click', async () => {
  if (!selectedPath) return;
  try {
    const res = await callBrain('slim', { path: selectedPath });
    if (res && res.scan) applyScan(res.scan);
  } catch (err) {
    setStatus(err.message, true);
  }
});

$('#btn-backup-env').addEventListener('click', async () => {
  if (!selectedPath) return;
  try {
    await callBrain('backupEnv', { path: selectedPath });
  } catch (err) {
    setStatus(err.message, true);
  }
});

$('#btn-push').addEventListener('click', async () => {
  if (!selectedPath) return;
  try {
    const res = await callBrain('push', { path: selectedPath });
    if (res && res.scan) applyScan(res.scan);
  } catch (err) {
    setStatus(err.message, true);
  }
});

$('#btn-trash-one').addEventListener('click', async () => {
  if (!selectedPath) return;
  const item = (scanData.items || []).find((x) => x.path === selectedPath);
  if (!item) return;
  const allowDirty = item.status === 'dirty' || item.status === 'unpushed';
  try {
    const res = await callBrain('clean', { paths: [selectedPath], allow_dirty_or_unpushed: allowDirty });
    if (res && res.scan) applyScan(res.scan);
  } catch (err) {
    setStatus(err.message, true);
  }
});

loadLocale().then(() => refresh(), () => refresh());
