'use strict';

const CHANNEL = 'cindy-plugin-skilldex';
const bc = new BroadcastChannel(CHANNEL);

const STRINGS = {
  'zh-CN': {
    tabGallery: '技能图鉴',
    tabReview: '内容审核',
    tabAudit: '省额度体检',
    tabArchived: '收纳箱',
    activeSkills: '生效技能',
    indexTokens: '目录索引 tok',
    ruleTokens: '常驻规则 tok/轮',
    srcAll: '全部',
    searchPlaceholder: '搜索技能名称、触发词或用途…',
    reveal: '打开目录',
    archiveAction: '收入收纳箱',
    restoreAction: '恢复启用',
    copy: '复制',
    copied: '已复制口令',
    scanning: '扫描中…',
    emptySkills: '当前筛选下没有匹配的技能',
    emptyArchived: '收纳箱为空',
    usesUnit: '次调用',
    promptsTitle: '示例口令',
    assetsTitle: '附带文件',
    markdownTitle: 'SKILL.md 全文',
    dupPanelTitle: '重复技能组',
    dupCleanBtn: '去重',
    collisionHint: '请手动核对内容',
    chainProtectedHint: '存在依赖链接 · 已保护',
    noDuplicates: '未检测到同名或重复软链冲突',
    unobservedPanelTitle: '已扫描本地日志未观察到调用（覆盖非全量，请按需逐个归档）',
    noUnobserved: '已扫描的用户级技能均有本地调用记录',
    rulesPanelTitle: '常驻规则 Token 占用排行',
    noRules: '未检测到全局常驻规则文件',
    refreshLabel: '刷新',
    closeLabel: '关闭',
  },
  en: {
    tabGallery: 'Gallery',
    tabReview: 'Content Review',
    tabAudit: 'Token Audit',
    tabArchived: 'Archive',
    activeSkills: 'Active',
    indexTokens: 'Catalog tok',
    ruleTokens: 'Always-on tok/turn',
    srcAll: 'All',
    searchPlaceholder: 'Filter by skill name, trigger, or purpose…',
    reveal: 'Reveal',
    archiveAction: 'Archive',
    restoreAction: 'Restore',
    copy: 'Copy',
    copied: 'Copied to clipboard',
    scanning: 'Scanning…',
    emptySkills: 'No skills match the current filter',
    emptyArchived: 'No archived skills',
    usesUnit: 'uses',
    promptsTitle: 'Sample Prompts',
    assetsTitle: 'Bundled Files',
    markdownTitle: 'SKILL.md',
    dupPanelTitle: 'Duplicate Skill Groups',
    dupCleanBtn: 'Resolve',
    collisionHint: 'Compare contents manually',
    chainProtectedHint: 'Linked dependency · protected',
    noDuplicates: 'No duplicate skill symlinks or name collisions detected',
    unobservedPanelTitle: 'Unobserved in Scanned Local Logs (partial coverage — archive individually)',
    noUnobserved: 'All user-managed skills were observed in scanned local logs',
    rulesPanelTitle: 'Always-on Rule Token Ranking',
    noRules: 'No global rule files found',
    refreshLabel: 'Refresh',
    closeLabel: 'Close',
  },
  ja: {
    tabGallery: 'ギャラリー',
    tabReview: '内容の確認',
    tabAudit: 'トークン診断',
    tabArchived: 'アーカイブ',
    activeSkills: '有効スキル',
    indexTokens: '目次 tok',
    ruleTokens: '常駐ルール tok/回',
    srcAll: 'すべて',
    searchPlaceholder: 'スキル名・トリガー・用途で検索…',
    reveal: 'フォルダを開く',
    archiveAction: 'アーカイブへ移動',
    restoreAction: '復元する',
    copy: 'コピー',
    copied: 'コピーしました',
    scanning: 'スキャン中…',
    emptySkills: '条件に一致するスキルはありません',
    emptyArchived: 'アーカイブされたスキルはありません',
    usesUnit: '回利用',
    promptsTitle: 'サンプルプロンプト',
    assetsTitle: '同梱ファイル',
    markdownTitle: 'SKILL.md',
    dupPanelTitle: '重複スキルグループ',
    dupCleanBtn: '整理',
    collisionHint: '内容を手動で確認',
    chainProtectedHint: '依存リンクを保護中',
    noDuplicates: '重複スキルやシンボリックリンクの競合はありません',
    unobservedPanelTitle: 'スキャン済みローカルログで未観測のスキル（部分カバレッジのため個別対応）',
    noUnobserved: 'スキャン済みローカルログですべての利用を確認済み',
    rulesPanelTitle: '常駐ルール トークン消費順',
    noRules: 'グローバルルールファイルは見つかりませんでした',
    refreshLabel: '更新',
    closeLabel: '閉じる',
  },
  ko: {
    tabGallery: '스킬 도감',
    tabReview: '콘텐츠 검토',
    tabAudit: '토큰 점검',
    tabArchived: '보관함',
    activeSkills: '활성 스킬',
    indexTokens: '목록 tok',
    ruleTokens: '상시 규칙 tok/턴',
    srcAll: '전체',
    searchPlaceholder: '스킬 이름, 트리거 또는 용도 검색…',
    reveal: '폴더 열기',
    archiveAction: '보관함 이동',
    restoreAction: '복원하기',
    copy: '복사',
    copied: '클립보드에 복사됨',
    scanning: '스캔 중…',
    emptySkills: '현재 필터와 일치하는 스킬이 없습니다',
    emptyArchived: '보관된 스킬이 없습니다',
    usesUnit: '회 사용',
    promptsTitle: '예시 프롬프트',
    assetsTitle: '포함된 파일',
    markdownTitle: 'SKILL.md',
    dupPanelTitle: '중복 스킬 그룹',
    dupCleanBtn: '정리',
    collisionHint: '내용을 직접 확인하세요',
    chainProtectedHint: '의존 링크 보호됨',
    noDuplicates: '중복 심볼릭 링크나 이름 충돌이 없습니다',
    unobservedPanelTitle: '스캔된 로컬 로그에서 미관측된 스킬 (부분 로그 기준 · 개별 보관)',
    noUnobserved: '모든 사용자 스킬의 호출 기록이 로컬 로그에서 확인되었습니다',
    rulesPanelTitle: '상시 규칙 토큰 소모 순위',
    noRules: '전역 규칙 파일이 없습니다',
    refreshLabel: '새로고침',
    closeLabel: '닫기',
  },
};

let T = STRINGS.en;
let currentTab = 'gallery';
let currentSource = 'all';
let searchQuery = '';
let auditData = { summary: null, skills: [], archivedSkills: [], rules: [], duplicates: [] };
let selectedFolder = null;
let reviewState = { data: null, loading: false, error: '' };
let reviewFilter = 'all';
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

let toastTimer = null;
function showToast(text, isError = false) {
  const el = $('#toast');
  el.textContent = text || '';
  el.classList.toggle('error', Boolean(isError));
  clearTimeout(toastTimer);
  if (text && !isError) {
    toastTimer = setTimeout(() => {
      el.textContent = '';
    }, 2400);
  }
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(T.copied);
  } catch (_) {
    /* ignore clipboard restriction */
  }
}

async function callBrain(method, params = {}, timeoutMs = 60000) {
  await fetch('/wake').catch(() => {});
  const id = `sd-${Date.now()}-${(pendingSeq += 1)}`;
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
    reviewState = { data: null, loading: false, error: '' };
    if (currentTab === 'review') refreshContentReview();
    if (msg.audit) applyAudit(msg.audit);
    else refresh(false);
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

function visibleSkillList() {
  const base = currentTab === 'archived' ? auditData.archivedSkills || [] : auditData.skills || [];
  const q = searchQuery.trim().toLowerCase();
  return base.filter((s) => {
    if (currentTab === 'gallery' && currentSource !== 'all' && s.source !== currentSource) return false;
    if (!q) return true;
    return (
      s.name.toLowerCase().includes(q) ||
      s.dirName.toLowerCase().includes(q) ||
      s.summary.toLowerCase().includes(q) ||
      s.triggers.some((tr) => tr.toLowerCase().includes(q))
    );
  });
}

function renderMetrics() {
  const s = auditData.summary || {
    activeCount: 0,
    archivedCount: 0,
    unobservedArchivableCount: 0,
    duplicateGroupCount: 0,
    alwaysOnRuleTokens: 0,
    catalogIndexTokens: 0,
  };
  $('#m-active').textContent = String(s.activeCount);
  $('#m-index-tokens').textContent = `~${s.catalogIndexTokens}`;
  $('#m-rule-tokens').textContent = `~${s.alwaysOnRuleTokens}`;
  $('#badge-archived').textContent = String(s.archivedCount);
  const issues = (s.duplicateGroupCount || 0) + (s.collisionGroupCount || 0);
  $('#badge-audit').textContent = issues > 0 ? String(issues) : '';
}

function renderGalleryOrArchived() {
  const pane = $('#content-pane');
  const list = visibleSkillList();
  if (list.length === 0) {
    pane.innerHTML = `<div class="empty-state">${escapeHtml(currentTab === 'archived' ? T.emptyArchived : T.emptySkills)}</div>`;
    return;
  }

  pane.innerHTML = `<div class="card-grid">${list
    .map((s) => {
      const selected = s.folderPath === selectedFolder ? ' selected' : '';
      const trigger = (s.triggers && s.triggers[0]) || `/${s.name}`;
      const srcLabel = s.pluginName ? `${s.source}:${s.pluginName}` : s.source;
      return `
        <article class="skill-card${selected}" data-folder="${escapeHtml(s.folderPath)}" tabindex="0">
          <div>
            <div class="card-head">
              <span class="card-name">${escapeHtml(s.name)}</span>
              <span class="chip">${escapeHtml(srcLabel)}</span>
            </div>
            <p class="card-summary">${escapeHtml(s.summary)}</p>
          </div>
          <div class="card-foot">
            <button type="button" class="trigger-pill" data-copy="${escapeHtml(trigger)}">${escapeHtml(trigger)}</button>
            <span class="card-stats">${s.totalUseCount} ${escapeHtml(T.usesUnit)} · ~${s.estimatedPromptTokens}t</span>
          </div>
        </article>
      `;
    })
    .join('')}</div>`;
}

function renderAuditView() {
  const pane = $('#content-pane');
  const dups = auditData.duplicates || [];
  const unobserved = (auditData.skills || []).filter((s) => s.canArchive && !s.usageObserved);
  const rules = auditData.rules || [];

  const dupHtml = dups.length === 0
    ? `<div class="empty-state">${escapeHtml(T.noDuplicates)}</div>`
    : `<div class="audit-list">${dups
        .map(
          (g) => `
        <div class="audit-row">
          <div class="audit-row-main">
            <div class="audit-row-title">${escapeHtml(g.name)} <span class="chip">${escapeHtml(g.kind)}</span></div>
            <div class="audit-row-sub">${escapeHtml(g.entries.map((e) => `${e.source}${e.isSymlink ? ' (symlink)' : ''}`).join(' · '))}</div>
          </div>
          ${g.canDeduplicate
            ? `<button type="button" class="btn" data-dedup="${escapeHtml(g.id)}">${escapeHtml(T.dupCleanBtn)}</button>`
            : `<span class="chip">${escapeHtml(g.kind === 'name-collision' ? T.collisionHint : T.chainProtectedHint)}</span>`}
        </div>
      `,
        )
        .join('')}</div>`;

  const unobservedHtml = unobserved.length === 0
    ? `<div class="empty-state">${escapeHtml(T.noUnobserved)}</div>`
    : `<div class="audit-list">${unobserved
        .slice(0, 30)
        .map(
          (s) => `
        <div class="audit-row">
          <div class="audit-row-main">
            <div class="audit-row-title">${escapeHtml(s.name)} <span class="chip">${escapeHtml(s.source)}</span></div>
            <div class="audit-row-sub">${escapeHtml(s.folderPath)}</div>
          </div>
          <button type="button" class="btn" data-archive-one="${escapeHtml(s.folderPath)}">${escapeHtml(T.archiveAction)}</button>
        </div>
      `,
        )
        .join('')}</div>`;

  const rulesHtml = rules.length === 0
    ? `<div class="empty-state">${escapeHtml(T.noRules)}</div>`
    : `<div class="audit-list">${rules
        .map(
          (r) => `
        <div class="audit-row">
          <div class="audit-row-main">
            <div class="audit-row-title">${escapeHtml(r.title)} <span class="chip">${escapeHtml(r.scopeLabel)}</span></div>
            <div class="audit-row-sub">${escapeHtml(r.filePath)}</div>
          </div>
          <span class="card-stats">~${r.estimatedTokens} tok</span>
        </div>
      `,
        )
        .join('')}</div>`;

  pane.innerHTML = `
    <div class="audit-stack">
      <section class="audit-panel">
        <div class="audit-panel-head">
          <h3>${escapeHtml(T.dupPanelTitle)} (${dups.length})</h3>
        </div>
        ${dupHtml}
      </section>

      <section class="audit-panel">
        <div class="audit-panel-head">
          <h3>${escapeHtml(T.unobservedPanelTitle)} (${unobserved.length})</h3>
        </div>
        ${unobservedHtml}
      </section>

      <section class="audit-panel">
        <div class="audit-panel-head">
          <h3>${escapeHtml(T.rulesPanelTitle)}</h3>
        </div>
        ${rulesHtml}
      </section>
    </div>
  `;
}

async function openInspector(folderPath) {
  selectedFolder = folderPath;
  if (currentTab !== 'audit') renderGalleryOrArchived();

  const all = [...(auditData.skills || []), ...(auditData.archivedSkills || [])];
  const item = all.find((x) => x.folderPath === folderPath);
  const inspector = $('#inspector');
  if (!item) {
    inspector.hidden = true;
    return;
  }

  inspector.hidden = false;
  $('#ins-name').textContent = item.name;
  $('#ins-source').textContent = item.pluginName ? `${item.source}:${item.pluginName}` : item.source;
  $('#ins-path').textContent = item.folderPath;

  const toggleBtn = $('#btn-archive-toggle');
  toggleBtn.hidden = !item.canArchive;
  toggleBtn.textContent = item.isArchived ? T.restoreAction : T.archiveAction;

  const body = $('#ins-body');
  body.innerHTML = `<div class="empty-state">${escapeHtml(T.scanning)}</div>`;

  try {
    const detail = await callBrain('inspect', { skill_path: item.folderPath });
    if (selectedFolder !== folderPath) return;

    const prompts = (detail.skill.samplePrompts || [])
      .map(
        (p) => `
        <div class="prompt-item">
          <span>${escapeHtml(p)}</span>
          <button type="button" class="btn" data-copy="${escapeHtml(p)}">${escapeHtml(T.copy)}</button>
        </div>
      `,
      )
      .join('');

    const assets =
      detail.skill.bundledFiles && detail.skill.bundledFiles.length > 0
        ? `<section class="ins-section"><h3>${escapeHtml(T.assetsTitle)}</h3><pre class="md-box">${escapeHtml(detail.skill.bundledFiles.join('\n'))}</pre></section>`
        : '';

    body.innerHTML = `
      <section class="ins-section">
        <h3>${escapeHtml(T.promptsTitle)}</h3>
        <div class="prompt-list">${prompts}</div>
      </section>
      ${assets}
      <section class="ins-section">
        <h3>${escapeHtml(T.markdownTitle)}</h3>
        <pre class="md-box">${escapeHtml(detail.markdown)}</pre>
      </section>
    `;
  } catch (err) {
    body.innerHTML = `<div class="empty-state">${escapeHtml(err.message)}</div>`;
  }
}

function applyAudit(data) {
  auditData = data || { summary: null, skills: [], archivedSkills: [], rules: [], duplicates: [] };
  const all = [...(auditData.skills || []), ...(auditData.archivedSkills || [])];
  if (selectedFolder && !all.some((x) => x.folderPath === selectedFolder)) {
    selectedFolder = null;
    $('#inspector').hidden = true;
  }
  renderAll();
}

function renderAll() {
  renderMetrics();
  $('#gallery-filters').hidden = currentTab === 'audit' || currentTab === 'review';
  if (currentTab === 'review') {
    renderContentReview($('#content-pane'), reviewState, reviewFilter, (value) => {
      reviewFilter = value;
      renderAll();
      $('.review-filter')?.focus();
    });
  } else if (currentTab === 'audit') {
    renderAuditView();
  } else {
    renderGalleryOrArchived();
  }
  if (selectedFolder && currentTab !== 'review') openInspector(selectedFolder);
}

async function refreshContentReview() {
  if (reviewState.loading) return;
  const data = { checkedFiles: 0, checkedSkills: 0, totalSkills: 0, unreadableSources: [], items: [] };
  const state = { data, loading: true, error: '' };
  reviewState = state;
  if (currentTab === 'review') renderAll();
  let cursor = '';
  try {
    do {
      const page = await callBrain('reviewContent', { cursor });
      if (reviewState !== state) return;
      data.items.push(...page.items);
      data.checkedSkills += page.checkedSkills;
      data.checkedFiles += page.checkedFiles;
      data.totalSkills = page.totalSkills;
      data.unreadableSources = [...new Set([...data.unreadableSources, ...page.unreadableSources])];
      if (page.nextCursor && page.nextCursor <= cursor) throw new Error('Invalid review cursor');
      cursor = page.nextCursor;
      if (cursor && currentTab === 'review') renderAll();
    } while (cursor);
  } catch (err) {
    state.error = err.message;
  } finally {
    state.loading = false;
    if (reviewState === state && currentTab === 'review') renderAll();
  }
}

async function refresh(refreshUsage = false) {
  showToast(T.scanning);
  try {
    const res = await callBrain('audit', { refresh_usage: refreshUsage });
    applyAudit(res);
    showToast('');
  } catch (err) {
    showToast(err.message, true);
  }
}

$('#btn-refresh').addEventListener('click', () => currentTab === 'review' ? refreshContentReview() : refresh(true));

$('#mode-tabs').addEventListener('click', (ev) => {
  const btn = ev.target.closest('button[data-tab]');
  if (!btn) return;
  currentTab = btn.getAttribute('data-tab') || 'gallery';
  document.querySelectorAll('#mode-tabs .mode-tab').forEach((el) => {
    const active = el === btn;
    el.classList.toggle('active', active);
    el.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  if (currentTab === 'review') {
    selectedFolder = null;
    $('#inspector').hidden = true;
    if (!reviewState.data) {
      refreshContentReview();
      return;
    }
  }
  renderAll();
});

$('#source-chips').addEventListener('click', (ev) => {
  const btn = ev.target.closest('button[data-source]');
  if (!btn) return;
  currentSource = btn.getAttribute('data-source') || 'all';
  document.querySelectorAll('#source-chips .src-chip').forEach((el) => {
    el.classList.toggle('active', el === btn);
  });
  renderAll();
});

$('#search-input').addEventListener('input', (ev) => {
  searchQuery = ev.target.value || '';
  renderAll();
});

document.addEventListener('click', async (ev) => {
  const copyBtn = ev.target.closest('[data-copy]');
  if (copyBtn) {
    ev.stopPropagation();
    copyText(copyBtn.getAttribute('data-copy') || '');
    return;
  }

  const dedupBtn = ev.target.closest('[data-dedup]');
  if (dedupBtn) {
    try {
      const res = await callBrain('deduplicate', { group_id: dedupBtn.getAttribute('data-dedup') });
      if (res && res.audit) applyAudit(res.audit);
    } catch (err) {
      showToast(err.message, true);
    }
    return;
  }

  const archOneBtn = ev.target.closest('[data-archive-one]');
  if (archOneBtn) {
    try {
      const res = await callBrain('archive', {
        mode: 'archive',
        folder_paths: [archOneBtn.getAttribute('data-archive-one')],
      });
      if (res && res.audit) applyAudit(res.audit);
    } catch (err) {
      showToast(err.message, true);
    }
    return;
  }

  const card = ev.target.closest('.skill-card');
  if (card) {
    const fp = card.getAttribute('data-folder');
    if (fp) openInspector(fp);
  }
});

$('#btn-close-inspector').addEventListener('click', () => {
  selectedFolder = null;
  $('#inspector').hidden = true;
  renderAll();
});

$('#btn-reveal').addEventListener('click', async () => {
  if (!selectedFolder) return;
  try {
    await callBrain('reveal', { skill_path: selectedFolder });
  } catch (err) {
    showToast(err.message, true);
  }
});

$('#btn-archive-toggle').addEventListener('click', async () => {
  if (!selectedFolder) return;
  const all = [...(auditData.skills || []), ...(auditData.archivedSkills || [])];
  const item = all.find((x) => x.folderPath === selectedFolder);
  if (!item || !item.canArchive) return;
  const mode = item.isArchived ? 'restore' : 'archive';
  try {
    const res = await callBrain('archive', { mode, folder_paths: [selectedFolder] });
    if (res && res.audit) applyAudit(res.audit);
  } catch (err) {
    showToast(err.message, true);
  }
});

loadLocale().then(() => refresh(false), () => refresh(false));
