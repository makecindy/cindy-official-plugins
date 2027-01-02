'use strict';

// 第一方 Play SDK v2 模拟器，以及连不上 TapTap Play 时用的简化外壳。平时的预览界面是真实的 App（app-shell.cjs）。
// 支持两种运行模式：
// - sandbox: 双源隔离（127.0.0.1 内容源 + sandbox="allow-scripts" + 线上同款 CSP），与 games.tap.dev 行为一致
// - mock-sdk: 同源注入完整虚拟 parent.xdGame.connect(window, { api: 2 })，可直观测试成就、榜单、好友目标、关卡分析、Hub、画质档位等组件

const policy = require('./policy.cjs');

function escHtml(s) {
  return String(s ?? '').replace(/[<>&"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
}

const { translateShell } = require('./studio-i18n.cjs');

// 成就浮条、虚拟 Hub 和 SDK 模拟同时用在两种外壳里。
const HUB_CSS = `  /* TapTap Play 风格成就解锁 Toast */
  #achToastWrap{position:absolute;top:52px;left:50%;transform:translateX(-50%);z-index:60;display:flex;flex-direction:column;gap:6px;width:min(310px,calc(100% - 24px));pointer-events:none;}
  .mock-ach-toast{display:flex;align-items:center;gap:10px;padding:9px 12px;border-radius:14px;background:rgba(20,20,23,.86);border:0;box-shadow:inset 0 0 0 1px rgba(255,255,255,.1),0 12px 32px rgba(0,0,0,.45);backdrop-filter:blur(16px) saturate(1.4);-webkit-backdrop-filter:blur(16px) saturate(1.4);animation:mockAchIn .28s cubic-bezier(.2,.9,.3,1.1);}
  .mock-ach-badge{width:34px;height:34px;border-radius:10px;display:flex;align-items:center;justify-content:center;font-size:18px;background:linear-gradient(160deg,#2ec4b6,#14776f);box-shadow:inset 0 0 0 1px rgba(255,255,255,.18);flex:none;}
  .mock-ach-body{min-width:0;flex:1;}
  .mock-ach-kicker{font-size:10px;font-weight:600;color:#5fd8cc;letter-spacing:.04em;text-transform:uppercase;}
  .mock-ach-name{font-size:13px;font-weight:600;color:#fff;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
  .mock-ach-desc{font-size:11px;color:rgba(255,255,255,.72);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
  @keyframes mockAchIn{from{opacity:0;transform:translateY(-14px) scale(.94)}to{opacity:1;transform:translateY(0) scale(1)}}

  /* 虚拟 TapTap Play Hub 抽屉（响应 platform.shell.open('hub', { tab })） */
  #hubBackdrop{position:absolute;inset:0;z-index:70;background:rgba(0,0,0,.5);backdrop-filter:blur(2px);display:flex;align-items:flex-end;justify-content:center;}
  #hubBackdrop[hidden]{display:none;}
  .mock-hub-sheet{width:100%;max-height:78%;background:#141416;color:#f8fafc;border-top-left-radius:18px;border-top-right-radius:18px;border-top:1px solid rgba(255,255,255,.14);display:flex;flex-direction:column;overflow:hidden;box-shadow:0 -12px 32px rgba(0,0,0,.5);}
  .mock-hub-head{padding:10px 14px;display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid rgba(255,255,255,.09);}
  .mock-hub-tabs{display:flex;gap:6px;flex-wrap:wrap;}
  .mock-hub-tab{height:26px;padding:0 11px;border-radius:999px;border:0;box-shadow:inset 0 0 0 1px rgba(255,255,255,.12);background:transparent;color:#a1a1aa;font-size:11.5px;font-weight:500;cursor:pointer;}
  .mock-hub-tab.on{background:#ededef;color:#111113;box-shadow:none;font-weight:600;}
  .mock-hub-close{border:0;background:rgba(255,255,255,.1);color:#fff;width:26px;height:26px;border-radius:999px;cursor:pointer;font-size:13px;}
  .mock-hub-body{padding:12px 14px;overflow:auto;font-size:12px;display:flex;flex-direction:column;gap:8px;}
  .mock-hub-row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 10px;border-radius:10px;background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.07);}
  .mock-hub-row.done{border-color:rgba(46,196,182,.35);background:rgba(46,196,182,.07);}
  .mock-hub-row small{display:block;color:#8e8e96;font-size:11px;}
`;
const HUB_HTML = `  <div id="achToastWrap" aria-live="polite"></div>

  <div id="hubBackdrop" hidden>
    <div class="mock-hub-sheet" role="dialog" aria-label="TapTap Play Virtual Hub">
      <div class="mock-hub-head">
        <div class="mock-hub-tabs" id="hubTabs">
          <button class="mock-hub-tab on" data-tab="achievements" type="button">成就</button>
          <button class="mock-hub-tab" data-tab="boards" type="button">排行榜</button>
          <button class="mock-hub-tab" data-tab="friends" type="button">好友目标</button>
          <button class="mock-hub-tab" data-tab="privacy" type="button">隐私与账号</button>
        </div>
        <button class="mock-hub-close" id="hubClose" type="button">✕</button>
      </div>
      <div class="mock-hub-body" id="hubBody"></div>
    </div>
  </div>
`;

function sdkScript() {
  return `// =========================================================================
// 虚拟 TapTap Play SDK v2 模拟器（成就 / 排行榜 / 好友目标 / 关卡分析 / Hub / 画质）
// =========================================================================
const achToastWrap = document.getElementById('achToastWrap');
const hubBackdrop = document.getElementById('hubBackdrop');
const hubBody = document.getElementById('hubBody');
const hubTabs = document.getElementById('hubTabs');

const DEFAULT_ACHIEVEMENTS = (BOOT.initialAchievements && BOOT.initialAchievements.length)
  ? BOOT.initialAchievements
  : [
      { id: 'first-play', name: '初次上手', desc: '完成首局真人试玩', kind: 'event', key: 'first-play', target: 1, icon: '🎮' },
      { id: 'score-100', name: '崭露头角', desc: '单局达成 100 分或累计 5 次连击', kind: 'metric', key: 'combo', target: 5, icon: '🔥' },
      { id: 'stage-clear', name: '过关斩将', desc: '累计通过 3 个不同关卡（跨关去重）', kind: 'mark', key: 'stage-clear', target: 3, icon: '🏆' },
    ];

const mockState = {
  signedIn: true,
  privacyAllowed: true,
  nickname: '测试玩家 Chris',
  displayQuality: 'full',
  targetFps: 120,
  boards: BOOT.leaderboards.length
    ? BOOT.leaderboards
    : [{ id: 'score', name: '综合分数榜', order: 'desc' }],
  rivals: [
    { id: 'f1', nickname: '小王', score: 120, avatarColor: '#3b82f6' },
    { id: 'f2', nickname: '阿琳', score: 360, avatarColor: '#ec4899' },
    { id: 'f3', nickname: '老周', score: 820, avatarColor: '#f59e0b' },
    { id: 'f4', nickname: 'Tap高手', score: 1500, avatarColor: '#8b5cf6' },
  ],
  achievements: DEFAULT_ACHIEVEMENTS.map(a => ({
    ...a,
    progress: 0,
    unlocked: false,
    unlockedAt: null,
    marks: [],
  })),
  submissions: [],
  levels: [],
  attemptCounters: {},
};

const rivalSubs = new Set();
const achSubs = new Set();
const playerSubs = new Set();
const displaySubs = new Set();
let activeSdkSession = null;

function showAchToast(ach) {
  const el = document.createElement('div');
  el.className = 'mock-ach-toast';
  el.innerHTML =
    '<div class="mock-ach-badge">' + (ach.icon || '🏆') + '</div>' +
    '<div class="mock-ach-body"><div class="mock-ach-kicker">成就解锁 · Achievement</div>' +
    '<div class="mock-ach-name">' + (ach.name || ach.id) + '</div>' +
    '<div class="mock-ach-desc">' + (ach.desc || '') + '</div></div>';
  achToastWrap.appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .3s'; setTimeout(() => el.remove(), 320); }, 3200);
}

function emitMockSnapshot() {
  emitStudio('mock_state', {
    signedIn: mockState.signedIn,
    privacyAllowed: mockState.privacyAllowed,
    nickname: mockState.nickname,
    displayQuality: mockState.displayQuality,
    targetFps: mockState.targetFps,
    boards: mockState.boards,
    rivals: mockState.rivals,
    achievements: mockState.achievements,
    submissions: mockState.submissions.slice(-25),
    levels: mockState.levels.slice(-30),
  });
}

function getAchBook() {
  if (!isHuman() || !mockState.signedIn) return null;
  return Object.freeze({
    items: mockState.achievements.map(a => Object.freeze({
      id: a.id, name: a.name, desc: a.desc, icon: a.icon,
      progress: a.progress, target: a.target, unlocked: a.unlocked, unlockedAt: a.unlockedAt,
    })),
    unlockedCount: mockState.achievements.filter(a => a.unlocked).length,
    totalCount: mockState.achievements.length,
  });
}

function pushRivals(targetSub) {
  const list = targetSub ? [targetSub] : [...rivalSubs];
  const allowed = isHuman() && mockState.signedIn && mockState.privacyAllowed;
  for (const sub of list) {
    const items = allowed
      ? mockState.rivals.slice().sort((a, b) => a.score - b.score).map((r, i) => ({
          rank: i + 1, id: r.id, label: r.nickname, value: r.score, isFriend: true,
          nickname: r.nickname, score: r.score,
        }))
      : [];
    try { sub.cb({ status: allowed ? 'ok' : (mockState.signedIn ? 'revoked' : 'guest'), board: sub.board, items }); } catch {}
  }
}

function pushAch() {
  const book = getAchBook();
  for (const cb of achSubs) { try { cb(book); } catch {} }
}

function pushPlayer() {
  const p = { nickname: (isHuman() && mockState.signedIn) ? mockState.nickname : '', locale: getLocale() };
  for (const cb of playerSubs) { try { cb(p); } catch {} }
}

function pushDisplay() {
  const d = Object.freeze({
    quality: mockState.displayQuality,
    targetFps: mockState.targetFps,
    p3: window.matchMedia('(color-gamut: p3)').matches,
    highRange: window.matchMedia('(dynamic-range: high)').matches,
    hdrAllowed: mockState.displayQuality === 'full',
    webGPU: !!navigator.gpu,
    hardware: Object.freeze({ memoryGB: 8, lowRam: mockState.displayQuality === 'minimal', cores: 8, perfClass: 3 }),
  });
  for (const cb of displaySubs) { try { cb(d); } catch {} }
}

function mockSdkSyncMode(nextMode) {
  if (nextMode !== 'human' && activeSdkSession) {
    try { activeSdkSession.end({ outcome: 'exit', silent: true }); } catch {}
    activeSdkSession = null;
  }
  pushRivals();
  pushAch();
  pushPlayer();
  emitMockSnapshot();
}

function recordAchievementProgress(kind, key, amountOrMark) {
  let ach = mockState.achievements.find(a => a.key === key || a.id === key);
  if (!ach) {
    ach = {
      id: key,
      name: key,
      desc: '游戏动态上报（' + kind + '）',
      kind,
      key,
      target: kind === 'event' ? 1 : 3,
      icon: '⭐',
      progress: 0,
      unlocked: false,
      unlockedAt: null,
      marks: [],
    };
    mockState.achievements.push(ach);
  }
  const wasUnlocked = ach.unlocked;
  if (kind === 'mark') {
    const tok = String(amountOrMark || '');
    if (!tok) return false;
    if (ach.marks.includes(tok)) {
      emitStudio('sdk', { api: 'session.mark', key, token: tok, note: '已去重（重复 mark 未重复累加）' });
      return false;
    }
    ach.marks.push(tok);
    ach.progress = ach.marks.length;
  } else if (kind === 'event') {
    ach.progress = Math.max(ach.progress, ach.target);
  } else {
    ach.progress = Math.max(ach.progress, Math.trunc(Number(amountOrMark) || 0));
  }
  if (!wasUnlocked && ach.progress >= ach.target) {
    ach.unlocked = true;
    ach.unlockedAt = new Date().toISOString();
    showAchToast(ach);
    emitStudio('sdk', { api: 'achievement.unlock', id: ach.id, name: ach.name, kind });
  } else {
    emitStudio('sdk', { api: 'achievement.progress', id: ach.id, progress: ach.progress, target: ach.target, unlocked: ach.unlocked });
  }
  pushAch();
  emitMockSnapshot();
  return true;
}

function openVirtualHub(tab = 'achievements') {
  hubBackdrop.hidden = false;
  renderHubTab(tab);
  emitStudio('sdk', { api: 'shell.open', target: 'hub', tab });
}

function renderHubTab(tab) {
  for (const btn of hubTabs.querySelectorAll('.mock-hub-tab')) {
    btn.classList.toggle('on', btn.dataset.tab === tab);
  }
  if (tab === 'achievements') {
    hubBody.innerHTML = mockState.achievements.map(a =>
      '<div class="mock-hub-row ' + (a.unlocked ? 'done' : '') + '">' +
      '<div><strong>' + (a.icon || '🏆') + ' ' + a.name + '</strong><small>' + a.desc + ' · 进度 ' + a.progress + '/' + a.target + '</small></div>' +
      '<span>' + (a.unlocked ? '✓ 已解锁' : '未解锁') + '</span></div>'
    ).join('');
  } else if (tab === 'boards' || tab === 'friends') {
    const myBest = mockState.submissions.reduce((m, s) => s.status === 'accepted' ? Math.max(m, s.score) : m, -1);
    const rows = mockState.rivals.map(r => ({ name: r.nickname, score: r.score, me: false }));
    if (myBest >= 0) rows.push({ name: mockState.nickname + ' (我)', score: myBest, me: true });
    rows.sort((a, b) => b.score - a.score);
    hubBody.innerHTML = rows.map((r, idx) =>
      '<div class="mock-hub-row ' + (r.me ? 'done' : '') + '">' +
      '<div><strong>#' + (idx + 1) + ' ' + r.name + '</strong><small>' + (r.me ? '本次虚拟测试成绩' : '虚拟好友') + '</small></div>' +
      '<strong>' + r.score + '</strong></div>'
    ).join('');
  } else {
    hubBody.innerHTML =
      '<div class="mock-hub-row"><div><strong>账号状态</strong><small>' + (mockState.signedIn ? '已登录 · ' + mockState.nickname : '游客模式') + '</small></div></div>' +
      '<div class="mock-hub-row"><div><strong>好友榜单可见性</strong><small>' + (mockState.privacyAllowed ? '已授权读取好友目标' : '已撤权（游戏应清空好友剪影）') + '</small></div></div>';
  }
}

hubTabs.addEventListener('click', e => {
  const b = e.target.closest('.mock-hub-tab');
  if (b) renderHubTab(b.dataset.tab);
});
document.getElementById('hubClose').onclick = () => { hubBackdrop.hidden = true; };
hubBackdrop.onclick = e => { if (e.target === hubBackdrop) hubBackdrop.hidden = true; };

if (BOOT.runtimeMode === 'mock-sdk') {
  const hapticCaps = Object.freeze({
    supported: true,
    native: false,
    coreHaptics: false,
    styles: Object.freeze(['light', 'medium', 'heavy', 'soft', 'rigid']),
    notifications: Object.freeze(['success', 'warning', 'error']),
    selection: true,
    custom: false,
  });
  const hapticPresets = Object.freeze(['tap', 'tick', 'thud', 'crack', 'shatter', 'boom', 'rumble', 'coin', 'combo', 'levelUp', 'success', 'warning', 'error']);
  const capabilities = Object.freeze({
    api: 2,
    session: true,
    view: true,
    shell: true,
    boards: true,
    achievements: true,
    friends: true,
    hub: true,
    storage: true,
    haptic: true,
    display: true,
    nearby: false,
    // 兼容早期 Studio 的能力名。
    rivals: true,
    levels: true,
    haptics: true,
    save: true,
    has(name) { return Object.hasOwn(capabilities, name) && capabilities[name] === true; },
  });
  window.xdGame = Object.freeze({
    connect(win, opts = {}) {
      if (win !== gameWindow()) return null;
      const doc = win.document;
      const isCurrent = () => {
        try { return win === gameWindow() && win.document === doc; } catch { return false; }
      };
      const readStorage = () => {
        const stored = isCurrent() ? readSave() : null;
        return Object.assign(Object.create(null), stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : null);
      };
      function updateStorage(change) {
        if (!isHuman() || replacedSaveDocuments.has(doc) || !isCurrent()) return;
        const data = readStorage();
        change(data);
        writeSave(Object.keys(data).length ? data : null);
      }
      const storage = Object.freeze({
        getItem: key => readStorage()[key] ?? null,
        setItem(key, value) { updateStorage(data => { data[key] = String(value); }); },
        removeItem(key) { updateStorage(data => { delete data[key]; }); },
        clear() { updateStorage(data => { for (const key of Object.keys(data)) delete data[key]; }); },
        key: i => Object.keys(readStorage())[i] ?? null,
        get length() { return Object.keys(readStorage()).length; },
      });
      const emitHaptic = payload => {
        if (!isCurrent()) return false;
        const human = isHuman() && isRunning();
        emitStudio('haptic', { payload, human, via: 'sdk' });
        return human || payload.kind === 'stop';
      };
      const haptic = Object.freeze({
        caps: hapticCaps,
        presets: hapticPresets,
        impact: (style = 'medium', intensity = 1) => emitHaptic({ kind: 'impact', style, intensity }),
        preset: (preset, intensity = 1) => emitHaptic({ kind: 'preset', preset, intensity }),
        selection: () => emitHaptic({ kind: 'selection' }),
        notification: (notification = 'success') => emitHaptic({ kind: 'notification', notification }),
        transient: (intensity = 0.7, sharpness = 0.5) => emitHaptic({ kind: 'transient', intensity, sharpness }),
        continuous: (intensity = 0.6, sharpness = 0.4, duration = 0.12) => emitHaptic({ kind: 'continuous', intensity, sharpness, duration }),
        pattern: (events, curves) => emitHaptic({ kind: 'pattern', events, curves }),
        vibrate: pattern => emitHaptic(Array.isArray(pattern) ? { kind: 'vibrate', pattern } : { kind: 'vibrate', ms: pattern }),
        prepare: target => emitHaptic({ kind: 'prepare', target }),
        stop: () => emitHaptic({ kind: 'stop' }),
      });
      if (opts && opts.api !== 2) {
        emitStudio('error', { source: 'sdk', message: '检测到非 v2 连接调用，新游戏请统一使用 parent.xdGame.connect(window, { api: 2 })。' });
      }
      emitStudio('sdk', { api: 'xdGame.connect', version: 2 });
      const api = Object.freeze({
        api: 2,
        capabilities,
        session: Object.freeze({
          begin(cfg = {}) {
            if (!isHuman()) {
              emitStudio('sdk', { api: 'session.begin', level: cfg.level, blocked: true, note: 'AI 演示态门控：仅允许静默忽略，不计入正式成绩与成就' });
            }
            const levelKey = String(cfg.level ?? 1);
            const attempt = (mockState.attemptCounters[levelKey] = (mockState.attemptCounters[levelKey] || 0) + 1);
            const startedAt = Date.now();
            const primaryBoard = cfg.board === false ? null : (cfg.board || (Array.isArray(cfg.boards) ? cfg.boards[0] : mockState.boards[0]?.id || 'score'));
            let ended = false;
            let hints = 0;
            const rec = { level: levelKey, attempt, mode: cfg.mode || null, startedAt, outcome: 'playing', durationMs: 0, hints: 0, human: isHuman() };
            mockState.levels.push(rec);
            emitMockSnapshot();

            const handle = Object.freeze({
              get active() { return !ended && isHuman(); },
              metric(key, val) {
                if (ended || !isHuman()) return false;
                return recordAchievementProgress('metric', key, val);
              },
              event(key) {
                if (ended || !isHuman()) return false;
                return recordAchievementProgress('event', key, 1);
              },
              mark(key, itemKey) {
                if (ended || !isHuman()) return false;
                return recordAchievementProgress('mark', key, itemKey);
              },
              pause() { emitStudio('sdk', { api: 'session.pause', level: levelKey }); return !ended; },
              resume() { emitStudio('sdk', { api: 'session.resume', level: levelKey }); return !ended; },
              hint() { if (ended) return false; hints++; rec.hints = hints; emitMockSnapshot(); return true; },
              submit(scoreOrMap, extra = {}) {
                const payload = (scoreOrMap && typeof scoreOrMap === 'object') ? { ...extra, scores: scoreOrMap } : { ...extra, score: scoreOrMap };
                return handle.end(payload);
              },
              async settle(score, extra = {}) {
                await handle.end({ ...extra, score });
                if (!isHuman() || !mockState.signedIn) return null;
                return { text: '已记录虚拟榜成绩 ' + score, board: primaryBoard, score };
              },
              async end(res = {}) {
                if (ended) {
                  emitStudio('error', { source: 'sdk', message: '检测到同局重复调用 session.end()，已按幂等规则忽略。' });
                  return { outcome: 'ended', boards: {}, levelEnded: false };
                }
                ended = true;
                if (activeSdkSession === handle) activeSdkSession = null;
                rec.outcome = res.outcome || 'complete';
                rec.durationMs = Date.now() - startedAt;
                const scoreMap = {};
                if (res.scores && typeof res.scores === 'object') Object.assign(scoreMap, res.scores);
                if (Number.isSafeInteger(res.score) && primaryBoard && !(primaryBoard in scoreMap)) scoreMap[primaryBoard] = res.score;
                const boardsOut = {};
                for (const [bId, val] of Object.entries(scoreMap)) {
                  const status = !isHuman() ? 'blocked_ai' : (!mockState.signedIn ? 'guest' : 'accepted');
                  mockState.submissions.push({ at: Date.now(), board: bId, score: val, status });
                  boardsOut[bId] = { status, score: val };
                  emitStudio('sdk', { api: 'leaderboard.submit', board: bId, score: val, status });
                }
                emitMockSnapshot();
                return { outcome: rec.outcome, boards: boardsOut, levelEnded: true };
              },
            });
            activeSdkSession = handle;
            return handle;
          },
          beginBoard(boardId) {
            let done = false;
            return Object.freeze({
              board: boardId,
              ready: Promise.resolve({ board: boardId, eligible: isHuman() && mockState.signedIn }),
              get active() { return !done && isHuman(); },
              async submit(val) {
                if (done) return { status: 'already_scored' };
                done = true;
                const status = !isHuman() ? 'blocked_ai' : (!mockState.signedIn ? 'guest' : 'accepted');
                mockState.submissions.push({ at: Date.now(), board: boardId, score: val, status });
                emitStudio('sdk', { api: 'beginBoard.submit', board: boardId, score: val, status });
                emitMockSnapshot();
                return { status, score: val };
              },
              async settle(val) {
                const r = await this.submit(val);
                return r.status === 'accepted' ? { text: '虚拟榜已更新：' + val, board: boardId, score: val } : null;
              },
            });
          },
          get current() { return activeSdkSession; },
        }),
        view: Object.freeze({
          player: () => Object.freeze({ nickname: (isHuman() && mockState.signedIn) ? mockState.nickname : '', locale: getLocale() }),
          boards: () => mockState.boards.slice(),
          achievements: () => getAchBook(),
          subscribe(topic, optsOrCb, maybeCb) {
            const o = typeof optsOrCb === 'function' ? {} : (optsOrCb || {});
            const cb = typeof optsOrCb === 'function' ? optsOrCb : maybeCb;
            if (typeof cb !== 'function') return Object.freeze({ refresh: async () => null, stop() {} });
            if (topic === 'rivals') {
              const sub = { board: o.board || mockState.boards[0]?.id || 'score', cb };
              rivalSubs.add(sub);
              pushRivals(sub);
              return Object.freeze({ refresh: async () => pushRivals(sub), stop() { rivalSubs.delete(sub); } });
            }
            if (topic === 'achievements') {
              achSubs.add(cb);
              try { cb(getAchBook()); } catch {}
              return Object.freeze({ refresh: async () => pushAch(), stop() { achSubs.delete(cb); } });
            }
            if (topic === 'player') {
              playerSubs.add(cb);
              try { cb({ nickname: (isHuman() && mockState.signedIn) ? mockState.nickname : '', locale: getLocale() }); } catch {}
              return Object.freeze({ refresh: async () => pushPlayer(), stop() { playerSubs.delete(cb); } });
            }
            return Object.freeze({ refresh: async () => null, stop() {} });
          },
        }),
        shell: Object.freeze({
          nickname: () => (isHuman() && mockState.signedIn) ? mockState.nickname : '',
          haptic,
          storage,
          open: (target, o = {}) => {
            if (target === 'hub') { openVirtualHub(o.tab || 'achievements'); return true; }
            return false;
          },
          display: Object.freeze({
            read: () => Object.freeze({
              quality: mockState.displayQuality,
              targetFps: mockState.targetFps,
              p3: window.matchMedia('(color-gamut: p3)').matches,
              highRange: window.matchMedia('(dynamic-range: high)').matches,
              hdrAllowed: mockState.displayQuality === 'full',
              webGPU: !!navigator.gpu,
              hardware: Object.freeze({ memoryGB: 8, lowRam: mockState.displayQuality === 'minimal', cores: 8, perfClass: 3 }),
            }),
            onChange(fn) {
              if (typeof fn !== 'function') return () => {};
              displaySubs.add(fn);
              return () => displaySubs.delete(fn);
            },
            requestColor: () => true,
            frame: () => {},
          }),
        }),
      });
      return api;
    },
  });
}

function mockCommand(m) {
  if (m.cmd === 'openHub') { openVirtualHub(m.tab || 'achievements'); }
  else if (m.cmd === 'triggerAch') {
    const a = mockState.achievements.find(x => x.id === m.id);
    if (a) { a.progress = a.target; a.unlocked = true; a.unlockedAt = new Date().toISOString(); showAchToast(a); pushAch(); emitMockSnapshot(); }
  }
  else if (m.cmd === 'resetAch') {
    for (const a of mockState.achievements) { a.progress = 0; a.unlocked = false; a.unlockedAt = null; a.marks = []; }
    pushAch(); emitMockSnapshot();
  }
  else if (m.cmd === 'addAch') {
    if (m.ach && m.ach.id) {
      mockState.achievements.push({ ...m.ach, progress: 0, unlocked: false, unlockedAt: null, marks: [] });
      pushAch(); emitMockSnapshot();
    }
  }
  else if (m.cmd === 'updateRivals') {
    if (Array.isArray(m.rivals)) { mockState.rivals = m.rivals; pushRivals(); emitMockSnapshot(); }
  }
  else if (m.cmd === 'setAccount') {
    if (typeof m.signedIn === 'boolean') mockState.signedIn = m.signedIn;
    if (typeof m.privacyAllowed === 'boolean') mockState.privacyAllowed = m.privacyAllowed;
    if (typeof m.nickname === 'string') mockState.nickname = m.nickname;
    pushRivals(); pushAch(); pushPlayer(); emitMockSnapshot();
  }
  else if (m.cmd === 'setQuality') {
    mockState.displayQuality = m.quality || 'full';
    mockState.targetFps = m.targetFps || (mockState.displayQuality === 'minimal' ? 30 : mockState.displayQuality === 'full' ? 120 : 60);
    pushDisplay(); emitMockSnapshot();
  }
}
`;
}

// 第一方预览：把虚拟 SDK 装进真实 App 界面（app-shell.cjs），由 window.xdWorkbench 提供存档、模式和游戏窗口。
function renderFirstPartySdk({ game = {}, lang = 'zh-CN', initialAchievements = [] }) {
  const boot = JSON.stringify({
    runtimeMode: 'mock-sdk', leaderboards: Array.isArray(game.leaderboards) ? game.leaderboards : [], initialAchievements,
  }).replace(/</g, '\\u003c');
  const html = `<style>${HUB_CSS}#achToastWrap{position:fixed;z-index:2147483100}#hubBackdrop{position:fixed;z-index:2147483100}</style>${HUB_HTML}
<script>(() => {
'use strict';
const BOOT = ${boot}, W = window.xdWorkbench;
if (!W) return;
const emitStudio = W.emit, isHuman = W.human, isRunning = W.running, getLocale = () => document.documentElement.lang || 'zh-CN';
const gameWindow = () => W.frame()?.contentWindow || null;
const readSave = () => { const data = W.save.read(); return Object.keys(data).length ? data : null; };
const writeSave = data => W.save.write(data || {});
const replacedSaveDocuments = new WeakSet();   // 真实外壳换存档时会先换掉旧页面
${sdkScript()}
const sdk = window.xdGame;
Object.defineProperty(window, 'xdGame', { configurable: true, get: () => sdk, set() {} });
let playing = false;   // a preview always opens on the demo or its start card
addEventListener('xdshell', () => {
  if (playing === isHuman()) return;
  playing = isHuman();
  mockSdkSyncMode(playing ? 'human' : 'ai');
});
addEventListener('studio:command', e => mockCommand(e.detail));
addEventListener('studio:ready', emitMockSnapshot);
})();</script>`;
  return lang === 'en' ? translateShell(html) : html;
}

function renderFeedHostHtml(opts) {
  const html = renderFeedHostHtmlZh(opts);
  return opts && opts.lang === 'en' ? translateShell(html) : html;
}

function renderFeedHostHtmlZh(opts) {
  const {
    game = {},
    entryUrl,
    runtimeMode = 'sandbox',
    viewportId = 'main',
    lang = 'zh-CN',
    showSafe = false,
    showRail = true,
    keepRail = false,
    initialAchievements = [],
  } = opts;

  const isMockSdk = runtimeMode === 'mock-sdk';
  const title = escHtml(game.title || game.id || 'TapTap Play Game');
  const bootPayload = JSON.stringify({
    id: game.id || 'local-game',
    saveKey: opts.saveKey || game.id || 'local-game',
    title: game.title || game.id || 'Local Game',
    hint: game.hint || '点击屏幕接手试玩',
    ai: game.ai !== false,
    takeover: game.takeover === 'fresh' ? 'fresh' : 'continue',
    orientation: game.orientation || 'any',
    leaderboards: Array.isArray(game.leaderboards) ? game.leaderboards : [],
    runtimeMode,
    viewportId,
    lang,
    showSafe: !!showSafe,
    showRail: showRail !== false,
    keepRail: !!keepRail,
    SAFE_WATCH: policy.SAFE_WATCH,
    SAFE_PLAY: policy.SAFE_PLAY,
    HOST_RELOAD_AFTER_SILENT_MS: policy.HOST_RELOAD_AFTER_SILENT_MS,
    entryUrl,
    initialAchievements,
  }).replace(/</g, '\\u003c');

  return `<!doctype html>
<html lang="${escHtml(lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,viewport-fit=cover,user-scalable=no">
<title>${title} · TapTap Play Preview</title>
<style>
  *{box-sizing:border-box}
  [hidden]{display:none !important;}
  html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#080a0f;color:#fff;font:13px/1.4 -apple-system,BlinkMacSystemFont,"PingFang SC","Segoe UI",sans-serif;user-select:none;-webkit-user-select:none;}
  #stage{position:relative;width:100%;height:100%;overflow:hidden;background:#000;}
  iframe#fr{position:absolute;inset:0;width:100%;height:100%;border:0;background:#000;}
  #tapCover{position:absolute;inset:0;z-index:15;cursor:pointer;}
  #tapCover.hidden{display:none;}
  #lazyPoster{position:absolute;inset:0;z-index:25;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:24px;text-align:center;background:radial-gradient(circle at 50% 32%,#1d293d,#090c12 72%);}
  #lazyPoster[hidden]{display:none;}
  #lazyPoster h1{margin:0;font-size:19px;font-weight:700;}
  #lazyPoster p{margin:0;font-size:12px;color:rgba(255,255,255,.72);max-width:260px;}

  /* 顶部信息流栏 */
  .top{position:absolute;left:10px;right:10px;top:8px;height:36px;z-index:30;display:flex;align-items:center;justify-content:space-between;gap:6px;pointer-events:none;}
  .pill{pointer-events:auto;height:24px;padding:0 9px;border-radius:999px;background:rgba(10,10,12,.5);backdrop-filter:blur(12px) saturate(1.4);-webkit-backdrop-filter:blur(12px) saturate(1.4);border:0;box-shadow:inset 0 0 0 1px rgba(255,255,255,.12);font-size:11px;font-weight:500;letter-spacing:.01em;color:rgba(255,255,255,.92);cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:6px;white-space:nowrap;}
  .pill:hover{background:rgba(30,30,34,.66);}
  .pill.icon{width:24px;padding:0;}
  .pill svg{display:block;}
  .pill .d{width:5px;height:5px;border-radius:9px;background:rgba(255,255,255,.55);}
  .pill.human .d{background:#2ec4b6;}
  .pill.sdk{color:#d8ccff;}
  .pill.sdk .d{background:#a78bfa;}
  .top-right{display:flex;align-items:center;gap:5px;pointer-events:none;}

  /* 右侧信息流模拟互动浮栏（帮助发现右侧 HUD 遮挡） */
  .rail{position:absolute;right:8px;bottom:78px;z-index:28;display:flex;flex-direction:column;align-items:center;gap:10px;pointer-events:none;transition:opacity .18s;}
  .rail[hidden]{display:none;}
  .rail-btn{pointer-events:auto;width:40px;display:flex;flex-direction:column;align-items:center;gap:3px;border:0;padding:0;background:transparent;color:#fff;cursor:pointer;}
  .rail-btn i{width:38px;height:38px;border-radius:999px;display:flex;align-items:center;justify-content:center;background:rgba(10,10,12,.42);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);box-shadow:inset 0 0 0 1px rgba(255,255,255,.1);transition:background .15s;}
  .rail-btn:hover i{background:rgba(30,30,34,.6);}
  .rail-btn span{font-size:10px;font-weight:500;line-height:1;color:rgba(255,255,255,.82);text-shadow:0 1px 2px rgba(0,0,0,.5);}
  .rail-btn.liked i{color:#ff5a7a;}
  /* 接手后：右侧栏收进底栏那一行（平台手机端行为），底栏高度不变 */
  #stage.playing .rail{flex-direction:row;bottom:18px;right:12px;gap:6px;}
  #stage.playing .rail-btn{width:auto;}
  #stage.playing .rail-btn i{width:34px;height:34px;}
  #stage.playing .rail-btn span{display:none;}
  #stage.playing .bot{right:150px;}

  /* 底部信息流条 */
  .bot{position:absolute;left:10px;right:10px;bottom:10px;z-index:30;display:flex;align-items:center;justify-content:space-between;gap:8px;pointer-events:none;}
  .bot-meta{min-width:0;flex:1;background:linear-gradient(90deg,rgba(8,10,15,.68),rgba(8,10,15,.18));padding:6px 10px;border-radius:12px;backdrop-filter:blur(6px);}
  .bot-title{font-size:13px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
  .bot-sub{font-size:11px;color:rgba(255,255,255,.78);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
  .cta{pointer-events:auto;height:32px;padding:0 16px;border-radius:999px;border:0;background:#2ec4b6;color:#03201d;font-weight:600;font-size:12px;letter-spacing:.01em;cursor:pointer;box-shadow:0 2px 10px rgba(0,0,0,.28);white-space:nowrap;}
  .cta:hover{background:#3fd3c5;}

  /* 安全区可视化叠层 */
  #safeOverlay{position:absolute;inset:0;pointer-events:none;z-index:40;}
  #safeOverlay[hidden]{display:none;}
  .sf{position:absolute;display:flex;align-items:center;justify-content:center;background:repeating-linear-gradient(-45deg,rgba(255,184,0,.16) 0 1px,transparent 1px 6px);}
  .sf.t{border-bottom:1px dashed rgba(255,184,0,.85);}
  .sf.b{border-top:1px dashed rgba(255,184,0,.85);}
  .sf.r{border-left:1px dashed rgba(255,184,0,.85);}
  .sf.l{border-right:1px dashed rgba(255,184,0,.85);}
  .sf em{font-style:normal;padding:1px 5px;border-radius:3px;background:rgba(255,184,0,.92);color:#1d1400;font:600 9.5px/1.4 ui-monospace,Menlo,monospace;white-space:nowrap;}
  .sf.r em,.sf.l em{writing-mode:vertical-rl;padding:5px 1px;}

${HUB_CSS}</style>
</head>
<body>
<div id="stage">
  <iframe id="fr" allow="autoplay" sandbox="${isMockSdk ? 'allow-scripts allow-same-origin' : 'allow-scripts'}" scrolling="no"></iframe>
  <div id="tapCover"></div>
  <div id="lazyPoster"${game.ai !== false ? ' hidden' : ''}>
    <h1>${title}</h1>
    <p>此游戏未开启 AI 演示，点击下方按钮后加载并进入试玩。</p>
    <button class="cta" id="lazyStartBtn" type="button">开始玩</button>
  </div>

  <div class="top">
    <div style="display:flex;align-items:center;gap:5px;pointer-events:none;">
      <button class="pill" id="exitBtn" type="button" hidden>退出</button>
      <span class="pill" id="modeBadge"><i class="d"></i><span id="modeText">${game.ai !== false ? 'AI 演示' : '待开始'}</span></span>
      ${isMockSdk ? '<span class="pill sdk" title="虚拟 Play SDK v2 模拟模式"><i class="d"></i>Mock SDK</span>' : ''}
    </div>
    <div class="top-right">
      <button class="pill icon" id="muteBtn" type="button" aria-label="声音"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5.5 6.5 9H3.5v6h3l4.5 3.5z"/><path d="m16 9.5 5 5M21 9.5l-5 5"/></svg></button>
    </div>
  </div>

  <div class="rail" id="socialRail"${showRail !== false ? '' : ' hidden'}>
    <button class="rail-btn" id="railLike" type="button" title="模拟点赞"><i><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M19.5 12.6 12 20l-7.5-7.4A4.6 4.6 0 1 1 12 6.6a4.6 4.6 0 1 1 7.5 6z"/></svg></i><span>128</span></button>
    <button class="rail-btn" id="railHub" type="button" title="打开虚拟 Play Hub"><i><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M8 20.5h8M12 16.5v4M7 4h10v5a5 5 0 0 1-10 0z"/><path d="M17 5.5h2.5v1.5a3 3 0 0 1-3 3M7 5.5H4.5v1.5a3 3 0 0 0 3 3"/></svg></i><span>Hub</span></button>
    <button class="rail-btn" id="railRestart" type="button" title="重开本局"><i><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1L3.5 8.5"/><path d="M3.5 4v4.5H8"/></svg></i><span>重开</span></button>
  </div>

  <div class="bot" id="botBar">
    <div class="bot-meta">
      <div class="bot-title">${title}</div>
      <div class="bot-sub" id="statusLine">${game.ai !== false ? '等待游戏 ready…' : '点击开始玩后加载'}</div>
    </div>
    <button class="cta" id="takeBtn" type="button">${game.ai !== false ? '我来玩' : '开始玩'}</button>
  </div>

  <div id="safeOverlay"${showSafe ? '' : ' hidden'}></div>
${HUB_HTML}</div>

<script>
'use strict';
const BOOT = ${bootPayload};
const fr = document.getElementById('fr');
const tapCover = document.getElementById('tapCover');
const lazyPoster = document.getElementById('lazyPoster');
const lazyStartBtn = document.getElementById('lazyStartBtn');
const modeBadge = document.getElementById('modeBadge');
const statusLine = document.getElementById('statusLine');
const takeBtn = document.getElementById('takeBtn');
const exitBtn = document.getElementById('exitBtn');
const muteBtn = document.getElementById('muteBtn');
const ICON_MUTE = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5.5 6.5 9H3.5v6h3l4.5 3.5z"/><path d="m16 9.5 5 5M21 9.5l-5 5"/></svg>';
const ICON_VOL = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5.5 6.5 9H3.5v6h3l4.5 3.5z"/><path d="M15.5 9a4.5 4.5 0 0 1 0 6M18.5 6.5a8.5 8.5 0 0 1 0 11"/></svg>';
const botBar = document.getElementById('botBar');
const socialRail = document.getElementById('socialRail');
const safeOverlay = document.getElementById('safeOverlay');

let mode = BOOT.ai ? 'ai' : 'human';
let running = BOOT.ai;
let muted = true;
let locale = BOOT.lang || 'zh-CN';
let loaded = false;
let readyAt = 0;
let bootAt = performance.now();
let lastBeatAt = 0;
let maxBeatGap = 0;
let beatCount = 0;
let lastState = null;
let showSafe = !!BOOT.showSafe;
let showRail = !!BOOT.showRail;
let liked = false;
const replacedSaveDocuments = new WeakSet();
const isHuman = () => mode === 'human', isRunning = () => running, getLocale = () => locale, gameWindow = () => fr.contentWindow;

const STORE_KEY = 'taptap-play-studio:save:' + BOOT.saveKey;
const SAVE_LIMIT_BYTES = ${policy.SAVE_MAX_BYTES};

function emitStudio(kind, data) {
  try {
    if (parent && parent !== window) {
      parent.postMessage({ __tpStudio: 1, viewportId: BOOT.viewportId, kind, at: Date.now(), data }, '*');
    }
  } catch {}
}

function readSave() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}
function writeSave(val) {
  try {
    const str = JSON.stringify(val ?? null);
    const bytes = new TextEncoder().encode(str).length;
    if (bytes > SAVE_LIMIT_BYTES) {
      emitStudio('error', { source: 'store', message: '存档超过开放发布上限（' + bytes + ' bytes），已被拦截。' });
      return false;
    }
    if (val == null) localStorage.removeItem(STORE_KEY);
    else localStorage.setItem(STORE_KEY, str);
    emitStudio('store', { data: val, bytes, limit: SAVE_LIMIT_BYTES });
    return true;
  } catch (e) {
    emitStudio('error', { source: 'store', message: '写入存档失败：' + (e?.message || e) });
    return false;
  }
}

// 与平台外壳 app.js 的 SAFE / SAFE_PLAY 一致：看的时候右边让右侧栏 60 px；接手后若 SAFE_PLAY.bottom 为 0 则收起底部与互动元素（keepRail 时保留）
function calcSafe() {
  const s = (mode === 'human' && !BOOT.keepRail) ? BOOT.SAFE_PLAY : BOOT.SAFE_WATCH;
  return { top: s.top, bottom: s.bottom, right: s.right };
}

function renderSafeOverlay() {
  safeOverlay.hidden = !showSafe;
  if (!showSafe) return;
  const s = calcSafe();
  safeOverlay.innerHTML =
    '<div class="sf t" style="top:0;left:0;right:0;height:' + s.top + 'px"><em>top ' + s.top + '</em></div>' +
    (s.bottom > 0 ? '<div class="sf b" style="bottom:0;left:0;right:0;height:' + s.bottom + 'px"><em>bottom ' + s.bottom + '</em></div>' : '') +
    (s.right > 0 ? '<div class="sf r" style="top:' + s.top + 'px;bottom:' + s.bottom + 'px;right:0;width:' + s.right + 'px">' + (s.right >= 24 ? '<em>right ' + s.right + '</em>' : '') + '</div>' : '');
}

function postGame(msg) {
  try {
    if (fr.contentWindow) fr.contentWindow.postMessage(Object.assign({ __h: 1 }, msg), '*');
  } catch {}
}

function sendInit() {
  const safe = calcSafe();
  const save = readSave();
  postGame({
    type: 'init',
    mode,
    aiSkill: 0.78,
    seed: Math.floor(Math.random() * 1e6),
    muted,
    locale,
    lang: locale,
    safe,
    save,
    ...(BOOT.runtimeMode === 'mock-sdk' && mode === 'human' && save && Object.keys(save).length ? { resume: true } : {}),
  });
  postGame({ type: 'safe', safe });
  postGame({ type: 'mute', muted });
  if (running) postGame({ type: 'run', on: true });
}

function syncChrome() {
  const isHuman = mode === 'human';
  const safe = calcSafe();
  const hideBottomChrome = isHuman && !BOOT.keepRail && !(safe.bottom > 0);
  document.getElementById('modeText').textContent = !loaded ? '待开始' : (isHuman ? '真人游玩' : 'AI 演示');
  modeBadge.classList.toggle('human', isHuman);
  tapCover.classList.toggle('hidden', isHuman || !loaded);
  exitBtn.hidden = !isHuman;
  takeBtn.hidden = isHuman;
  botBar.hidden = hideBottomChrome;
  socialRail.hidden = !showRail || hideBottomChrome;
  document.getElementById('stage').classList.toggle('playing', isHuman && !BOOT.keepRail);
  muteBtn.innerHTML = muted ? ICON_MUTE : ICON_VOL;
  renderSafeOverlay();
  postGame({ type: 'safe', safe });
  emitStudio('chrome', { mode, running, muted, locale, safe, showRail, showSafe });
}

function enterHuman(fromTap) {
  if (!loaded) {
    loadGame(true);
    return;
  }
  mode = 'human';
  running = true;
  if (fromTap) {
    muted = false;
    postGame({ type: 'mute', muted: false });
    postGame({ type: 'unlock' });
  }
  postGame({ type: 'mode', mode: 'human' });
  // takeover: "fresh" 的游戏在 mode: human 时当场开新局，这一下不转给游戏（与 verify_game / 正式外壳一致）。
  if (fromTap && lastTap && BOOT.takeover !== 'fresh') postGame({ type: 'input', ev: { type: 'tap', x: lastTap.x, y: lastTap.y } });
  postGame({ type: 'run', on: true });
  syncChrome();
  mockSdkSyncMode('human');
}

function exitToAi() {
  if (!BOOT.ai) {
    postGame({ type: 'restart' });
    return;
  }
  mode = 'ai';
  running = true;
  postGame({ type: 'mode', mode: 'ai' });
  postGame({ type: 'run', on: true });
  syncChrome();
  mockSdkSyncMode('ai');
}

function loadGame(startHuman) {
  loaded = true;
  lazyPoster.hidden = true;
  readyAt = 0;
  beatCount = 0;
  lastBeatAt = 0;
  maxBeatGap = 0;
  bootAt = performance.now();
  mode = startHuman ? 'human' : (BOOT.ai ? 'ai' : 'human');
  running = true;
  // 新页面的局号和房间从头计数：通知开放发布预览里的本地平台层清掉旧页面留下的局和房间（和真实 App 界面一致）。
  window.dispatchEvent(new Event('xdFrameReset'));
  const sep = BOOT.entryUrl.includes('?') ? '&' : '?';
  // 和线上一样：上次的存档通过 window.name 交给游戏
  fr.name = JSON.stringify({ feedStore: readSave() || {} });
  fr.src = BOOT.entryUrl + sep + 'lang=' + encodeURIComponent(locale) + '&_t=' + Date.now();
  syncChrome();
}

${sdkScript()}
// =========================================================================
// 监听游戏消息 & 父工作台控制指令
// =========================================================================
window.addEventListener('message', e => {
  const m = e.data;
  if (!m || typeof m !== 'object') return;

  // 来自父工作台的控制指令
  if (m.__tpCtrl === 1 && e.source === parent) {
    if (m.cmd === 'enterHuman') enterHuman(true);
    else if (m.cmd === 'exitToAi') exitToAi();
    else if (m.cmd === 'restart') postGame({ type: 'restart' });
    else if (m.cmd === 'reload') loadGame(mode === 'human');
    else if (m.cmd === 'setMute') { muted = !!m.muted; postGame({ type: 'mute', muted }); syncChrome(); }
    else if (m.cmd === 'setLang') { locale = m.lang || 'zh-CN'; loadGame(mode === 'human'); }
    else if (m.cmd === 'setSafe') { showSafe = !!m.on; renderSafeOverlay(); }
    else if (m.cmd === 'setRail') { showRail = !!m.on; syncChrome(); }
    else if (m.cmd === 'clearStore' || m.cmd === 'setStore') {
      if (writeSave(m.cmd === 'clearStore' ? null : m.value)) {
        // 用面板换存档后，旧页面的退出存档不能覆盖新值。
        if (fr.contentDocument) replacedSaveDocuments.add(fr.contentDocument);
        loadGame(mode === 'human');
      }
    }
    else mockCommand(m);
    return;
  }

  // 来自游戏内部错误转发探针
  if (m.__xdDevErr === 1 && e.source === fr.contentWindow) {
    emitStudio('error', m.payload || { message: 'Unknown game error' });
    return;
  }
  if (m.__xdDevVibrate === 1 && e.source === fr.contentWindow) {
    emitStudio('haptic', { payload: { kind: 'navigator.vibrate' }, human: mode === 'human', via: 'navigator.vibrate' });
    if (mode === 'ai' && m.positive) emitStudio('error', { message: 'AI 演示时直接调用了 navigator.vibrate，评审会打回；改用 haptic 消息并只在真人时触发' });
    return;
  }

  // 来自游戏本体的 TapTap Play v1 协议消息
  if (m.__g === 1 && e.source === fr.contentWindow) {
    if (m.type === 'ready') {
      if (!readyAt) {
        readyAt = Math.round(performance.now() - bootAt);
        statusLine.textContent = BOOT.hint || '就绪';
        emitStudio('ready', { ms: readyAt });
      }
      postGame({ type: 'run', on: running });
      return;
    }
    if (m.type === 'state') {
      const now = performance.now();
      beatCount++;
      const gap = lastBeatAt ? Math.round(now - lastBeatAt) : 0;
      if (gap > maxBeatGap) maxBeatGap = gap;
      lastBeatAt = now;
      lastState = m;
      silentWarned = false;
      const parts = [];
      if (m.score !== undefined && m.score !== null) parts.push('分数 ' + m.score);
      if (m.round !== undefined && m.round !== null) parts.push('第 ' + m.round + ' 关');
      if (m.label) parts.push(String(m.label));
      if (parts.length) statusLine.textContent = parts.join(' · ');
      emitStudio('state', { score: m.score, round: m.round, label: m.label, over: !!m.over, gapMs: gap, maxGapMs: maxBeatGap, count: beatCount });
      return;
    }
    if (m.type === 'haptic') {
      emitStudio('haptic', { payload: m, human: mode === 'human', via: 'postMessage' });
      return;
    }
    if (m.type === 'store') {
      // 开放协议只有这一种：游戏发来完整存档，下次打开时经 window.name 交回
      if (mode === 'ai') emitStudio('error', { message: 'AI 演示时写了存档：AI 不能覆盖玩家的进度' });
      else writeSave(m.data);
      return;
    }
    if (m.type === 'level') {
      emitStudio('level', { ...m, human: mode === 'human' });
      return;
    }
    emitStudio('proto', m);
  }
});

// UI 事件绑定
let lastTap = null;
tapCover.addEventListener('click', e => {
  const r = tapCover.getBoundingClientRect();
  lastTap = { x: (e.clientX - r.left) / Math.max(1, r.width), y: (e.clientY - r.top) / Math.max(1, r.height) };
  enterHuman(true);
});
takeBtn.addEventListener('click', () => enterHuman(true));
lazyStartBtn.addEventListener('click', () => loadGame(true));
exitBtn.addEventListener('click', () => exitToAi());
muteBtn.addEventListener('click', () => { muted = !muted; postGame({ type: 'mute', muted }); syncChrome(); });
document.getElementById('railLike').onclick = e => {
  liked = !liked;
  const btn = e.currentTarget;
  btn.classList.toggle('liked', liked);
  btn.querySelector('span').textContent = liked ? '129' : '128';
};
document.getElementById('railHub').onclick = () => openVirtualHub('achievements');
document.getElementById('railRestart').onclick = () => postGame({ type: 'restart' });

window.addEventListener('resize', () => {
  renderSafeOverlay();
  postGame({ type: 'safe', safe: calcSafe() });
});

// 线上外壳超过 3 秒收不到 state 会重载游戏：这里只提醒，不真的重载，方便排查
let silentWarned = false;
setInterval(() => {
  if (!readyAt || !running || !lastBeatAt || silentWarned) return;
  if (performance.now() - lastBeatAt > BOOT.HOST_RELOAD_AFTER_SILENT_MS) {
    silentWarned = true;
    emitStudio('error', { message: '超过 3 秒没有收到 state，线上外壳会重载游戏（' + (mode === 'human' ? '真人模式' : 'AI 演示') + '）' });
  }
}, 500);

fr.addEventListener('load', () => {
  sendInit();
  const retry = setInterval(() => {
    if (readyAt || !loaded) { clearInterval(retry); return; }
    sendInit();
  }, 500);
});

// 启动
if (BOOT.ai) loadGame(false);
else syncChrome();
emitStudio('store', { data: readSave(), bytes: readSave() ? new TextEncoder().encode(JSON.stringify(readSave())).length : 0, limit: SAVE_LIMIT_BYTES });
emitMockSnapshot();
</script>
</body>
</html>`;
}

module.exports = { renderFeedHostHtml, renderFirstPartySdk };
