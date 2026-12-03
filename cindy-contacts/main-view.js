'use strict';
/**
 * 通讯录主视图：左边是 Cindy 整理过的人，右边是一个人的档案（概览 / 往来 / 资料）。
 * 页面没有任何宿主能力，所有数据经同源 BroadcastChannel 交给 main.js 处理。
 */
(() => {
  /* ───────── 文案 ───────── */
  const STRINGS = {
    'zh-CN': {
      title: '人', all: '所有人', recent: '最近联系', pending: '待确认', orgs: '公司与团队', groups: '分组',
      search: '找一个人…',
      secNew: '上次看过之后', secRecent: '最近在来往', secEarlier: '更早认识的',
      folded: (n) => `另有 ${n} 人只有联系方式`, expand: '展开', collapse: '收起',
      subNew: (n) => `上次看过之后更新了 ${n} 人`, subCount: (n) => `Cindy 整理了 ${n} 人的档案`,
      today: '今天', yesterday: '昨天', days: (n) => `${n} 天前`, weeks: (n) => `${n} 周前`, months: (n) => `${n} 个月前`, years: (n) => `${n} 年前`,
      noMatch: '没有找到这个人。', emptyScope: '这里还没有人。',
      edit: '编辑', more: '更多', back: '返回', save: '保存', cancel: '取消', create: '新建',
      newContact: '新建联系人', importMac: '从 macOS 通讯录导入', findDups: '查找重复', retryLegacy: '重新导入旧版通讯录', autoSettings: '整理',
      tabOverview: '概览', tabHistory: '往来', tabInfo: '资料',
      since: '上次看过之后', sinceCount: (n) => `${n} 件事`,
      loops: '你们之间还没完的事', loopsNone: '没有还没完的事。', doneTag: '已完成', markDone: '标记为已完成', reopen: '重新打开',
      cv: '履历与关系', related: '常一起', inGroups: '分组',
      thin: 'Cindy 还没读到和 TA 的往来。', thinAct: '去邮件和飞书里找找',
      contactLine: (n) => `往来 ${n} 次`, lastLine: (d) => `上次 ${d}`,
      filterAll: (n) => `全部 ${n}`, shownRecent: (n) => `这里只显示最近 ${n} 条往来。`, ch: { mail: '邮件', im: '消息', calendar: '日程', cindy: 'Cindy 对话', github: 'GitHub', call: '通话', other: '其它' },
      open: '打开原文', coveredTo: (d) => `已补到 ${d}`, coveredNone: '还没有往前补过', backfillBtn: (m) => `再往前补 ${m} 个月`, backfilling: 'Cindy 正在往前补…',
      noHistory: '还没有记下往来。',
      ids: '联系方式', merges: 'Cindy 自动合并的档案', split: '拆开', splitDone: (n) => `已拆开，「${n}」恢复成单独的档案`,
      mergeNote: 'Cindy 会自己判断哪些是同一个人并直接合并。合错了点「拆开」，或者直接告诉 Cindy 哪句不对。',
      copied: (v) => `已复制 ${v}`,
      askPh: (n) => (n ? `问关于${n}的事，或让 Cindy 写封邮件` : '让 Cindy 帮你整理通讯录'),
      thinking: 'Cindy 在想…', working: (n) => `Cindy 正在处理，过程在侧边栏「通讯录 · ${n}」任务里`, failedTask: '这次没有完成，可以在侧边栏的任务里看原因。',
      markPending: '标记为待确认', markConfirmed: '标记为已确认', addToGroup: '加入分组', newGroup: '新分组名，回车创建',
      removeFromGroup: (g) => `移出「${g}」`, del: '删除这个人…', delAsk: (n) => `确定删除「${n}」？往来和联系方式会一起删除，无法恢复。`, delYes: '删除',
      deleted: (n) => `已删除 ${n}`, savedOk: '已保存', confirmed: '已确认',
      fName: '名字', fAliases: '别名（逗号分隔）', fKind: '类型', person: '人', org: '组织', fSummary: '一句话介绍', fStory: '介绍',
      fNote: '给 AI 的提示（只给 AI 看）', fIds: '联系方式与身份', addId: '添加一项', fGroups: '分组（逗号分隔）',
      dupSuspect: '已有名字相似的人：', createAnyway: '仍然新建',
      helloTitle: '让 Cindy 认识你身边的人',
      helloText: (d) => `Cindy 会读你最近 ${d} 天的邮件、日历、飞书和 Cindy 对话，给常来往的人写好档案：是谁、你们之间还没完的事、全部往来。之后每天自动更新；想要更早的，随时往前补。`,
      helloStart: (d) => `整理最近 ${d} 天`, helloDaily: '每天自动整理', helloOther: '也可以', helloMac: '从 Mac 通讯录导入', helloManual: '手动新建一位',
      helloRunning: 'Cindy 正在整理。先写来往最多的人，写好一个，左边就出现一个。',
      helloNote: '整理会用你已经装好的插件和本机能读到的数据（加密的聊天记录不读），每次都会用到 AI 额度。过程在侧边栏「通讯录 · 整理」任务里，第一次用某个插件时可能要你点一下允许。',
      legacyFailed: (m) => `旧版通讯录没有导入成功：${m}`,
      loading: '正在打开通讯录…', importingLegacy: '正在从旧版通讯录导入…', legacyDone: (n) => `已从旧版通讯录导入 ${n} 份档案`,
      legacyAvailable: (n) => `旧版智能通讯录里还有 ${n} 份档案，可以导入到这里；和已有档案邮箱、手机号或平台账号相同的人会并到一起。`, importLegacy: '导入旧版通讯录',
      legacyMerged: '旧版通讯录已导入。名字相同但没有共同联系方式的人可能重复，可用「查找重复」合并。',
      readMac: '读取 Mac 通讯录', reading: '正在读取 Mac 通讯录…第一次会弹出系统授权，请选择允许。',
      importIntro: '只读取，不会修改 Mac 通讯录。邮箱或电话相同的名片会并入已有档案。',
      preview: (r) => `共 ${r.total} 张名片：新建 ${r.created} 位，补全 ${r.updated} 位已有档案，${r.unchanged} 位已经在了。`,
      previewReview: (n) => `其中 ${n} 位和已有档案重名。`,
      doImport: '导入', importing: '正在导入…', imported: (r) => `已导入：新建 ${r.created} 位，补全 ${r.updated} 位`,
      noPerm: '没有通讯录权限。请到「系统设置 › 隐私与安全性 › 自动化」允许 Cindy 控制「通讯录」，然后重试。',
      macOnly: '只有 Mac 可以从系统通讯录导入。', retry: '重试',
      dupsTitle: '可能重复的档案', dupsNone: '没有发现重复的档案。', mergeLeft: '并入左边', notSame: '不是同一人', merged: '已合并',
      failed: '没有成功：', libError: '通讯录资料库暂时打不开：',
      footLast: (w) => `上次整理 ${w}`, footNever: '还没有整理过', footRunning: 'Cindy 正在整理…', footSettings: '整理',
      autoTitle: '整理',
      autoText: 'Cindy 按时间段整理：每次只读上次整理之后的新往来，给有变化的人改写档案。第一次只读最近一段，想要更早的可以往前补。每次整理都会用到 AI 额度。',
      settingsWhere: '读哪些来源、第一次读几天、每天自动整理，在 Cindy 侧边栏「插件」→「通讯录」的详情页里设置；整理用的模型和动手权限也在那里的「任务设置」。',
      firstDays: '第一次读最近', daysOpt: (d) => `${d} 天`,
      sourcesLabel: '读哪些来源', src: { mail: '邮件', calendar: '日历', im: '消息（飞书、iMessage 等）', cindy: 'Cindy 对话', github: 'GitHub（只用来补全资料）' },
      srcHint: '用已装的插件、本机命令行工具和能直接读的数据；都读不到的会跳过，并写明原因。',
      backLabel: '往前补每次', monthsOpt: (m) => `${m} 个月`,
      tidyPrompt: '本次整理指令', tidyStart: '开始整理', tidyNow: '现在整理一次', backfillAll: (m) => `所有人往前补 ${m} 个月`, tidySent: '已交给 Cindy，在侧边栏「通讯录 · 整理」任务里可以看过程',
      profileLabel: '你的通讯录主要是', profColleagues: '同事和朋友', profClients: '很多客户',
      profColleaguesHint: '每天整理一次', profClientsHint: '每 6 小时整理一次，客户按公司归类，记下需求、报价和跟进约定',
      macSync: '每天和 macOS 通讯录对一次账（不用 AI）', macSyncHint: '只在你导入过一次后生效；只读，不改 Mac 通讯录',
      openAutomation: '每天自动整理：去自动化页开启', automationOpened: '已打开 Cindy 的自动化页：选好模型后点保存，每天自动整理就开始了。',
      automationAgain: '重新打开自动化页', stopHint: '想停用或改频率：在 Cindy 的自动化页暂停或删除「整理通讯录」。',
      srcName: { mail: '邮件', calendar: '日历', im: '消息', cindy: 'Cindy 对话', github: 'GitHub' },
      srcState: { ok: '能读', missing: '没装插件', unauthorized: '没连接账号', unavailable: '这次用不了', error: '出错了', skipped: '跳过' },
      srcTitle: '上次检查的来源',
      covPartial: (n) => `没读完${n ? ` ${n} 处` : ''}，下次先补`, covNone: '这次没读到，下次接着读',
      srcFix: '没装或没连接的：在 Cindy 侧边栏「插件」里安装并连接账号，下次整理就能读到。',
      srcFirst: '第一次整理会先检查能读到哪些来源：已装的插件、本机的命令行工具和应用数据都会试，结果和读不到的原因显示在这里。',
      before: '开始前要知道',
      beforeItems: (d) => [
        'Cindy 会请你确认一次「允许整理任务自动执行」，同意后整理时不再逐步问你。',
        '邮件、飞书等插件第一次被读取时，可能还要各确认一次。',
        `第一次读最近 ${d} 天，大约要几分钟，会用到 AI 额度；整理好一个人，左边就出现一个。`,
      ],
      accessDenied: '你没有允许整理任务自动执行，整理时每一步都会请你确认。想改：在 Cindy 侧边栏「插件」→「通讯录」详情页的「任务设置」里，把动手权限改成「自动审查」。',
      lastOk: (w) => `上次整理（${w}）`, lastFail: '上次整理没有完成', lastIncomplete: '上次整理没有走完：AI 没有记下结果，可以再整理一次。',
      footFail: '上次整理没有完成',
      runsTitle: '最近几次', runLine: (r) => `${r.scope === 'contact' ? '单人回补' : r.scope === 'backfill' ? '往前补' : '整理'} · 新增 ${r.created} · 更新 ${r.updated}`,
      noSchedule: '当前 Cindy 版本还不支持由插件发起自动化。',
      secClose: '常联系', secRecent2: '最近来往',
      foldEarlier: '更早来往', foldCustomers: '客户与工单', foldCommunity: '开源社区', foldContactOnly: '只有联系方式', foldWaiting: (n) => `${n} 人等你`,
      freshN: (n) => `${n} 人有更新`, turnN: (n) => `${n} 人等你处理`,
      scopeFresh: '有更新', scopeTurn: '等你处理', scopeClose: '常联系', scopeCustomers: '客户与工单', scopeCommunity: '开源社区',
      pin: '置顶', pinnedBtn: '已置顶', unpin: '取消置顶', demote: '不放在常联系', undemote: '交回自动排序', pinnedOk: '已置顶', unpinnedOk: '已交回自动排序', demotedOk: '已移出常联系',
      sigBirthday: (md) => `生日 ${Number(md.slice(0, 2))}月${Number(md.slice(3))}日`, sigClose: '常联系', sigPinned: '置顶', sigDays: (n) => `近 90 天有 ${n} 天往来`, sigVia: (c) => `多在${/^[A-Za-z]/.test(c) ? ' ' : ''}${c}`, sigLast: (d) => `上次 ${d}`,
      waitYou: '等你', waitThem: '等 TA',
      loopsTitle: '在办的事', restN: (n) => `更早的、已办完的和跟踪记录 ${n} 件`, hideRest: '收起',
      storyTitle: '你们之间', storyMore: '展开全文', storyLess: '收起',
      threadsTitle: '往来的事', allHistory: (n) => `全部往来 ${n}`, threadN: (n) => `${n} 条`, chatDay: (d) => `聊天 · ${d}`,
      factsTitle: '要点与履历', moreIds: (n) => `另 ${n} 项`,
      codeTitle: '代码协作', codeMeta: (n, d) => `${n} 个 PR / issue · 最近 ${d}`,
      sinceThreads: (n) => `${n} 件事有新进展`, newN: (n) => `新 ${n}`,
    },
    en: {
      title: 'People', all: 'Everyone', recent: 'Recent', pending: 'To confirm', orgs: 'Companies & teams', groups: 'Groups',
      search: 'Find someone…',
      secNew: 'Since you last looked', secRecent: 'In touch lately', secEarlier: 'Known for a while',
      folded: (n) => `${n} more with contact details only`, expand: 'Show', collapse: 'Hide',
      subNew: (n) => `${n} updated since you last looked`, subCount: (n) => `Cindy has written up ${n} people`,
      today: 'today', yesterday: 'yesterday', days: (n) => `${n}d ago`, weeks: (n) => `${n}w ago`, months: (n) => `${n}mo ago`, years: (n) => `${n}y ago`,
      noMatch: 'No one matches.', emptyScope: 'No one here yet.',
      edit: 'Edit', more: 'More', back: 'Back', save: 'Save', cancel: 'Cancel', create: 'Create',
      newContact: 'New contact', importMac: 'Import from macOS Contacts', findDups: 'Find duplicates', retryLegacy: 'Re-import old contacts', autoSettings: 'Tidy up',
      tabOverview: 'Overview', tabHistory: 'Exchanges', tabInfo: 'Details',
      since: 'Since you last looked', sinceCount: (n) => `${n} ${n === 1 ? 'item' : 'items'}`,
      loops: 'Still open between you', loopsNone: 'Nothing open.', doneTag: 'Done', markDone: 'Mark done', reopen: 'Reopen',
      cv: 'Timeline & people', related: 'Works with', inGroups: 'Groups',
      thin: 'Cindy has not found any exchanges with them yet.', thinAct: 'Look in mail and chats',
      contactLine: (n) => `${n} exchanges`, lastLine: (d) => `last ${d}`,
      filterAll: (n) => `All ${n}`, shownRecent: (n) => `Showing the latest ${n} exchanges.`, ch: { mail: 'Mail', im: 'Chat', calendar: 'Calendar', cindy: 'Cindy', github: 'GitHub', call: 'Call', other: 'Other' },
      open: 'Open', coveredTo: (d) => `Covered back to ${d}`, coveredNone: 'Not backfilled yet', backfillBtn: (m) => `Go back ${m} more months`, backfilling: 'Cindy is going further back…',
      noHistory: 'No exchanges recorded yet.',
      ids: 'Contact details', merges: 'Merged by Cindy', split: 'Split', splitDone: (n) => `Split: “${n}” is a separate entry again`,
      mergeNote: 'Cindy decides on its own which entries are the same person and merges them. If one is wrong, split it, or tell Cindy what is off.',
      copied: (v) => `Copied ${v}`,
      askPh: (n) => (n ? `Ask about ${n}, or have Cindy draft an email` : 'Ask Cindy to tidy up your contacts'),
      thinking: 'Cindy is thinking…', working: (n) => `Cindy is on it; follow along in the sidebar task for ${n}`, failedTask: 'This did not finish; the task in the sidebar shows why.',
      markPending: 'Mark as to confirm', markConfirmed: 'Mark as confirmed', addToGroup: 'Add to group', newGroup: 'New group name, press Enter',
      removeFromGroup: (g) => `Remove from “${g}”`, del: 'Delete…', delAsk: (n) => `Delete “${n}”? Their exchanges and contact details are deleted too. This cannot be undone.`, delYes: 'Delete',
      deleted: (n) => `Deleted ${n}`, savedOk: 'Saved', confirmed: 'Confirmed',
      fName: 'Name', fAliases: 'Other names (comma separated)', fKind: 'Type', person: 'Person', org: 'Organization', fSummary: 'One-line intro', fStory: 'Intro',
      fNote: 'Note for AI (only AI sees this)', fIds: 'Contact details', addId: 'Add', fGroups: 'Groups (comma separated)',
      dupSuspect: 'Someone with a similar name exists: ', createAnyway: 'Create anyway',
      helloTitle: 'Let Cindy get to know your people',
      helloText: (d) => `Cindy reads the last ${d} days of your mail, calendar, Feishu and Cindy chats and writes up the people you deal with: who they are, what is still open, every exchange. It updates daily after that; go further back whenever you like.`,
      helloStart: (d) => `Tidy up the last ${d} days`, helloDaily: 'Tidy up daily', helloOther: 'Or', helloMac: 'import Mac Contacts', helloManual: 'add someone',
      helloRunning: 'Cindy is working. The people you deal with most come first; each appears on the left as soon as it is written.',
      helloNote: 'Tidying uses your installed plugins and the data this Mac can read (encrypted chat stores are never read), and uses AI quota. Follow along in the tidy-up task in the sidebar; the first use of a plugin may ask you to allow it.',
      legacyFailed: (m) => `Old contacts were not imported: ${m}`,
      loading: 'Opening contacts…', importingLegacy: 'Importing your old contacts…', legacyDone: (n) => `Imported ${n} entries from old contacts`,
      legacyAvailable: (n) => `Your old Smart Contacts still has ${n} entries you can import here. People who share an email, phone number or account with an existing entry are merged.`, importLegacy: 'Import old contacts',
      legacyMerged: 'Old contacts imported. People with the same name but no shared contact details may be duplicated; use Find duplicates to merge them.',
      readMac: 'Read Mac Contacts', reading: 'Reading Mac Contacts… macOS asks for permission the first time.',
      importIntro: 'Read-only: your Mac Contacts are not changed. Cards with the same email or phone join existing entries.',
      preview: (r) => `${r.total} cards: ${r.created} new, ${r.updated} existing entries completed, ${r.unchanged} already here.`,
      previewReview: (n) => `${n} share a name with an existing entry.`,
      doImport: 'Import', importing: 'Importing…', imported: (r) => `Imported: ${r.created} new, ${r.updated} completed`,
      noPerm: 'No access to Contacts. Allow Cindy to control Contacts in System Settings › Privacy & Security › Automation, then retry.',
      macOnly: 'Importing from system contacts works only on a Mac.', retry: 'Retry',
      dupsTitle: 'Possible duplicates', dupsNone: 'No duplicates found.', mergeLeft: 'Merge into left', notSame: 'Not the same', merged: 'Merged',
      failed: 'Did not work: ', libError: 'The contacts library cannot be opened right now: ',
      footLast: (w) => `Last tidy ${w}`, footNever: 'Not tidied yet', footRunning: 'Cindy is tidying up…', footSettings: 'Tidy up',
      autoTitle: 'Tidy up',
      settingsWhere: 'Sources, how far the first run reads and the daily tidy-up are set on this plugin’s page under Plugins in the Cindy sidebar; the model and permission for tidy-ups are in its Task settings.',
      autoText: 'Cindy works in time windows: each run reads only what is new since the last one and rewrites the people who changed. The first run reads a short recent window; go further back whenever you like. Each run uses AI quota.',
      firstDays: 'First run reads the last', daysOpt: (d) => `${d} days`,
      sourcesLabel: 'Sources to read', src: { mail: 'Mail', calendar: 'Calendar', im: 'Chats (Feishu, iMessage, etc.)', cindy: 'Cindy chats', github: 'GitHub (profile details only)' },
      srcHint: 'Uses installed plugins, command-line tools and data this Mac can read; sources it cannot read are skipped with the reason shown.',
      backLabel: 'Each backfill goes back', monthsOpt: (m) => `${m} ${m === 1 ? 'month' : 'months'}`,
      tidyPrompt: 'Instructions for this run', tidyStart: 'Start tidy-up', tidyNow: 'Tidy up now', backfillAll: (m) => `Go back ${m} months for everyone`, tidySent: 'Sent to Cindy; follow along in the tidy-up task in the sidebar',
      profileLabel: 'Your contacts are mostly', profColleagues: 'Colleagues and friends', profClients: 'Many clients',
      profColleaguesHint: 'Tidy once a day', profClientsHint: 'Tidy every 6 hours, group clients by company, note needs, quotes and follow-ups',
      macSync: 'Reconcile with macOS Contacts daily (no AI)', macSyncHint: 'Starts after your first import; read-only',
      openAutomation: 'Tidy up daily: open Automations', automationOpened: 'Cindy’s Automations page is open: pick a model and save to start daily tidy-ups.',
      automationAgain: 'Open Automations again', stopHint: 'To pause or change it, pause or delete “整理通讯录” on Cindy’s Automations page.',
      srcName: { mail: 'Mail', calendar: 'Calendar', im: 'Chats', cindy: 'Cindy chats', github: 'GitHub' },
      srcState: { ok: 'readable', missing: 'plugin not installed', unauthorized: 'account not connected', unavailable: 'not available here', error: 'error', skipped: 'skipped' },
      srcTitle: 'Sources at the last check',
      covPartial: (n) => `partly read${n ? ` (${n} gaps)` : ''}; next run fills in`, covNone: 'not read; next run continues',
      srcFix: 'For missing or unconnected ones, install and connect them under Plugins in the Cindy sidebar; the next tidy-up will read them.',
      srcFirst: 'The first tidy-up checks which sources can be read — installed plugins, command-line tools and app data on this Mac — and shows the result and any reasons here.',
      before: 'Before you start',
      beforeItems: (d) => [
        'Cindy asks you once to let tidy-up tasks run on their own; after that it stops asking at every step.',
        'Mail and chat plugins may each ask once the first time they are read.',
        `The first run reads the last ${d} days, takes a few minutes and uses AI quota; people appear on the left as they are written up.`,
      ],
      accessDenied: 'You did not let tidy-up tasks run on their own, so every step asks you. To change it, set the permission to Auto-review in Task settings on this plugin’s page under Plugins.',
      lastOk: (w) => `Last tidy-up (${w})`, lastFail: 'The last tidy-up did not finish', lastIncomplete: 'The last tidy-up stopped early without recording a result; run it again.',
      footFail: 'Last tidy-up did not finish',
      runsTitle: 'Recent runs', runLine: (r) => `${r.scope === 'contact' ? 'One person' : r.scope === 'backfill' ? 'Backfill' : 'Tidy'} · ${r.created} new · ${r.updated} updated`,
      noSchedule: 'This Cindy version cannot start automations from plugins yet.',
      secClose: 'Close contacts', secRecent2: 'Recently in touch',
      foldEarlier: 'Earlier', foldCustomers: 'Customers & tickets', foldCommunity: 'Open-source community', foldContactOnly: 'Contact details only', foldWaiting: (n) => `${n} waiting on you`,
      freshN: (n) => `${n} updated`, turnN: (n) => `${n} waiting on you`,
      scopeFresh: 'Updated', scopeTurn: 'Waiting on you', scopeClose: 'Close contacts', scopeCustomers: 'Customers & tickets', scopeCommunity: 'Open-source community',
      pin: 'Pin', pinnedBtn: 'Pinned', unpin: 'Unpin', demote: 'Keep out of close contacts', undemote: 'Back to automatic', pinnedOk: 'Pinned', unpinnedOk: 'Back to automatic', demotedOk: 'Moved out of close contacts',
      sigBirthday: (md) => `birthday ${new Date(2000, Number(md.slice(0, 2)) - 1, Number(md.slice(3))).toLocaleDateString('en', { month: 'short', day: 'numeric' })}`, sigClose: 'Close contact', sigPinned: 'Pinned', sigDays: (n) => `in touch on ${n} ${n === 1 ? 'day' : 'days'} in 90`, sigVia: (c) => `mostly ${c.toLowerCase()}`, sigLast: (d) => `last ${d}`,
      waitYou: 'On you', waitThem: 'On them',
      loopsTitle: 'In progress', restN: (n) => `${n} older, done or tracking notes`, hideRest: 'Hide',
      storyTitle: 'Between you', storyMore: 'Read all', storyLess: 'Show less',
      threadsTitle: 'What you dealt with', allHistory: (n) => `All exchanges ${n}`, threadN: (n) => `${n}`, chatDay: (d) => `Chat · ${d}`,
      factsTitle: 'Key facts & timeline', moreIds: (n) => `${n} more`,
      codeTitle: 'On GitHub', codeMeta: (n, d) => `${n} ${n === 1 ? 'PR or issue' : 'PRs and issues'} · last ${d}`,
      sinceThreads: (n) => `${n} ${n === 1 ? 'thread' : 'threads'} moved`, newN: (n) => `${n} new`,
    },
  };
  let T = STRINGS.en;
  let LOCALE = 'en';

  /* ───────── 小工具 ───────── */
  const $ = (sel, el = document) => el.querySelector(sel);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const ICONS = {
    down: '<path d="m6 9 6 6 6-6"/>',
    arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
    x: '<path d="M6 6l12 12M18 6 6 18"/>',
    mail: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m4 7 8 6 8-6"/>',
    phone: '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2"/>',
    chat: '<path d="M4 5h16v11H9l-5 4z"/>',
    cal: '<rect x="3" y="5" width="18" height="16" rx="2.5"/><path d="M3 10h18M8 3v4M16 3v4"/>',
    git: '<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="9" r="2.5"/><path d="M6 8.5v7M18 11.5c0 3-3 4-6.5 4.5"/>',
    at: '<circle cx="12" cy="12" r="3.5"/><path d="M15.5 12v1.5a2.5 2.5 0 0 0 5 0V12a8.5 8.5 0 1 0-3.4 6.8"/>',
    link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
    more: '<circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/>',
    spark: '<path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z"/>',
    back: '<path d="M15 6l-6 6 6 6"/>',
    check: '<path d="M5 12l5 5 9-10"/>',
    pin: '<path d="M9.5 3.5h5l-.8 5.6 3.3 3.4v1.5H7v-1.5l3.3-3.4zM12 14v6.5"/>',
    chev: '<path d="m9 6 6 6-6 6"/>',
    card: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><circle cx="9" cy="11" r="2"/><path d="M6 16c.6-1.3 1.7-2 3-2s2.4.7 3 2M14.5 10h3.5M14.5 13.5h2.5"/>',
    users: '<circle cx="9" cy="8.5" r="3"/><path d="M3.5 19c.7-2.9 2.8-4.5 5.5-4.5s4.8 1.6 5.5 4.5M15.5 5.6a3 3 0 0 1 0 5.8M17.2 14.8c1.6.6 2.7 2 3.3 4.2"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
    todo: '<circle cx="12" cy="12" r="9"/><path d="m8.5 12.2 2.4 2.4 4.6-5"/>',
  };
  // 第三方品牌标志（单色，随文字颜色）：GitHub 取自 GitHub Octicons（MIT），其余取自 Simple Icons（CC0），见 THIRD-PARTY-LICENSES.txt。
  // Slack、飞书、LinkedIn 未提供可用标志，用通用图标，不自绘仿冒。
  const BRAND = {
    facebook: ['0 0 24 24', 'M9.101 23.691v-7.98H6.627v-3.667h2.474v-1.58c0-4.085 1.848-5.978 5.858-5.978.401 0 .955.042 1.468.103a8.68 8.68 0 0 1 1.141.195v3.325a8.623 8.623 0 0 0-.653-.036 26.805 26.805 0 0 0-.733-.009c-.707 0-1.259.096-1.675.309a1.686 1.686 0 0 0-.679.622c-.258.42-.374.995-.374 1.752v1.297h3.919l-.386 2.103-.287 1.564h-3.246v8.245C19.396 23.238 24 18.179 24 12.044c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.628 3.874 10.35 9.101 11.647Z'],
    weibo: ['0 0 24 24', 'M10.098 20.323c-3.977.391-7.414-1.406-7.672-4.02-.259-2.609 2.759-5.047 6.74-5.441 3.979-.394 7.413 1.404 7.671 4.018.259 2.6-2.759 5.049-6.737 5.439l-.002.004zM9.05 17.219c-.384.616-1.208.884-1.829.602-.612-.279-.793-.991-.406-1.593.379-.595 1.176-.861 1.793-.601.622.263.82.972.442 1.592zm1.27-1.627c-.141.237-.449.353-.689.253-.236-.09-.313-.361-.177-.586.138-.227.436-.346.672-.24.239.09.315.36.18.601l.014-.028zm.176-2.719c-1.893-.493-4.033.45-4.857 2.118-.836 1.704-.026 3.591 1.886 4.21 1.983.64 4.318-.341 5.132-2.179.8-1.793-.201-3.642-2.161-4.149zm7.563-1.224c-.346-.105-.57-.18-.405-.615.375-.977.42-1.804 0-2.404-.781-1.112-2.915-1.053-5.364-.03 0 0-.766.331-.571-.271.376-1.217.315-2.224-.27-2.809-1.338-1.337-4.869.045-7.888 3.08C1.309 10.87 0 13.273 0 15.348c0 3.981 5.099 6.395 10.086 6.395 6.536 0 10.888-3.801 10.888-6.82 0-1.822-1.547-2.854-2.915-3.284v.01zm1.908-5.092c-.766-.856-1.908-1.187-2.96-.962-.436.09-.706.511-.616.932.09.42.511.691.932.602.511-.105 1.067.044 1.442.465.376.421.466.977.316 1.473-.136.406.089.856.51.992.405.119.857-.105.992-.512.33-1.021.12-2.178-.646-3.035l.03.045zm2.418-2.195c-1.576-1.757-3.905-2.419-6.054-1.968-.496.104-.812.587-.706 1.081.104.496.586.813 1.082.707 1.532-.331 3.185.15 4.296 1.383 1.112 1.246 1.429 2.943.947 4.416-.165.48.106 1.007.586 1.157.479.165.991-.104 1.157-.586.675-2.088.241-4.478-1.338-6.235l.03.045z'],
    qq: ['0 0 24 24', 'M21.395 15.035a40 40 0 0 0-.803-2.264l-1.079-2.695c.001-.032.014-.562.014-.836C19.526 4.632 17.351 0 12 0S4.474 4.632 4.474 9.241c0 .274.013.804.014.836l-1.08 2.695a39 39 0 0 0-.802 2.264c-1.021 3.283-.69 4.643-.438 4.673.54.065 2.103-2.472 2.103-2.472 0 1.469.756 3.387 2.394 4.771-.612.188-1.363.479-1.845.835-.434.32-.379.646-.301.778.343.578 5.883.369 7.482.189 1.6.18 7.14.389 7.483-.189.078-.132.132-.458-.301-.778-.483-.356-1.233-.646-1.846-.836 1.637-1.384 2.393-3.302 2.393-4.771 0 0 1.563 2.537 2.103 2.472.251-.03.581-1.39-.438-4.673'],
    line: ['0 0 24 24', 'M19.365 9.863c.349 0 .63.285.63.631 0 .345-.281.63-.63.63H17.61v1.125h1.755c.349 0 .63.283.63.63 0 .344-.281.629-.63.629h-2.386c-.345 0-.627-.285-.627-.629V8.108c0-.345.282-.63.63-.63h2.386c.346 0 .627.285.627.63 0 .349-.281.63-.63.63H17.61v1.125h1.755zm-3.855 3.016c0 .27-.174.51-.432.596-.064.021-.133.031-.199.031-.211 0-.391-.09-.51-.25l-2.443-3.317v2.94c0 .344-.279.629-.631.629-.346 0-.626-.285-.626-.629V8.108c0-.27.173-.51.43-.595.06-.023.136-.033.194-.033.195 0 .375.104.495.254l2.462 3.33V8.108c0-.345.282-.63.63-.63.345 0 .63.285.63.63v4.771zm-5.741 0c0 .344-.282.629-.631.629-.345 0-.627-.285-.627-.629V8.108c0-.345.282-.63.63-.63.346 0 .628.285.628.63v4.771zm-2.466.629H4.917c-.345 0-.63-.285-.63-.629V8.108c0-.345.285-.63.63-.63.348 0 .63.285.63.63v4.141h1.756c.348 0 .629.283.629.63 0 .344-.282.629-.629.629M24 10.314C24 4.943 18.615.572 12 .572S0 4.943 0 10.314c0 4.811 4.27 8.842 10.035 9.608.391.082.923.258 1.058.59.12.301.079.766.038 1.08l-.164 1.02c-.045.301-.24 1.186 1.049.645 1.291-.539 6.916-4.078 9.436-6.975C23.176 14.393 24 12.458 24 10.314'],
    github: ['0 0 16 16', 'M6.766 11.328c-2.063-.25-3.516-1.734-3.516-3.656 0-.781.281-1.625.75-2.188-.203-.515-.172-1.609.063-2.062.625-.078 1.468.25 1.968.703.594-.187 1.219-.281 1.985-.281.765 0 1.39.094 1.953.265.484-.437 1.344-.765 1.969-.687.218.422.25 1.515.046 2.047.5.593.766 1.39.766 2.203 0 1.922-1.453 3.375-3.547 3.64.531.344.89 1.094.89 1.954v1.625c0 .468.391.734.86.547C13.781 14.359 16 11.53 16 8.03 16 3.61 12.406 0 7.984 0 3.563 0 0 3.61 0 8.031a7.88 7.88 0 0 0 5.172 7.422c.422.156.828-.125.828-.547v-1.25c-.219.094-.5.156-.75.156-1.031 0-1.64-.562-2.078-1.609-.172-.422-.36-.672-.719-.719-.187-.015-.25-.093-.25-.187 0-.188.313-.328.625-.328.453 0 .844.281 1.25.86.313.452.64.655 1.031.655s.641-.14 1-.5c.266-.265.47-.5.657-.656'],
    wechat: ['0 0 24 24', 'M8.691 2.188C3.891 2.188 0 5.476 0 9.53c0 2.212 1.17 4.203 3.002 5.55a.59.59 0 0 1 .213.665l-.39 1.48c-.019.07-.048.141-.048.213 0 .163.13.295.29.295a.326.326 0 0 0 .167-.054l1.903-1.114a.864.864 0 0 1 .717-.098 10.16 10.16 0 0 0 2.837.403c.276 0 .543-.027.811-.05-.857-2.578.157-4.972 1.932-6.446 1.703-1.415 3.882-1.98 5.853-1.838-.576-3.583-4.196-6.348-8.596-6.348zM5.785 5.991c.642 0 1.162.529 1.162 1.18a1.17 1.17 0 0 1-1.162 1.178A1.17 1.17 0 0 1 4.623 7.17c0-.651.52-1.18 1.162-1.18zm5.813 0c.642 0 1.162.529 1.162 1.18a1.17 1.17 0 0 1-1.162 1.178 1.17 1.17 0 0 1-1.162-1.178c0-.651.52-1.18 1.162-1.18zm5.34 2.867c-1.797-.052-3.746.512-5.28 1.786-1.72 1.428-2.687 3.72-1.78 6.22.942 2.453 3.666 4.229 6.884 4.229.826 0 1.622-.12 2.361-.336a.722.722 0 0 1 .598.082l1.584.926a.272.272 0 0 0 .14.047c.134 0 .24-.111.24-.247 0-.06-.023-.12-.038-.177l-.327-1.233a.582.582 0 0 1-.023-.156.49.49 0 0 1 .201-.398C23.024 18.48 24 16.82 24 14.98c0-3.21-2.931-5.837-6.656-6.088V8.89c-.135-.01-.27-.027-.407-.03zm-2.53 3.274c.535 0 .969.44.969.982a.976.976 0 0 1-.969.983.976.976 0 0 1-.969-.983c0-.542.434-.982.97-.982zm4.844 0c.535 0 .969.44.969.982a.976.976 0 0 1-.969.983.976.976 0 0 1-.969-.983c0-.542.434-.982.969-.982z'],
    telegram: ['0 0 24 24', 'M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z'],
    x: ['0 0 24 24', 'M14.234 10.162 22.977 0h-2.072l-7.591 8.824L7.251 0H.258l9.168 13.343L.258 24H2.33l8.016-9.318L16.749 24h6.993zm-2.837 3.299-.929-1.329L3.076 1.56h3.182l5.965 8.532.929 1.329 7.754 11.09h-3.182z'],
    whatsapp: ['0 0 24 24', 'M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z'],
    discord: ['0 0 24 24', 'M20.317 4.3698a19.7913 19.7913 0 00-4.8851-1.5152.0741.0741 0 00-.0785.0371c-.211.3753-.4447.8648-.6083 1.2495-1.8447-.2762-3.68-.2762-5.4868 0-.1636-.3933-.4058-.8742-.6177-1.2495a.077.077 0 00-.0785-.037 19.7363 19.7363 0 00-4.8852 1.515.0699.0699 0 00-.0321.0277C.5334 9.0458-.319 13.5799.0992 18.0578a.0824.0824 0 00.0312.0561c2.0528 1.5076 4.0413 2.4228 5.9929 3.0294a.0777.0777 0 00.0842-.0276c.4616-.6304.8731-1.2952 1.226-1.9942a.076.076 0 00-.0416-.1057c-.6528-.2476-1.2743-.5495-1.8722-.8923a.077.077 0 01-.0076-.1277c.1258-.0943.2517-.1923.3718-.2914a.0743.0743 0 01.0776-.0105c3.9278 1.7933 8.18 1.7933 12.0614 0a.0739.0739 0 01.0785.0095c.1202.099.246.1981.3728.2924a.077.077 0 01-.0066.1276 12.2986 12.2986 0 01-1.873.8914.0766.0766 0 00-.0407.1067c.3604.698.7719 1.3628 1.225 1.9932a.076.076 0 00.0842.0286c1.961-.6067 3.9495-1.5219 6.0023-3.0294a.077.077 0 00.0313-.0552c.5004-5.177-.8382-9.6739-3.5485-13.6604a.061.061 0 00-.0312-.0286zM8.02 15.3312c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9555-2.4189 2.157-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.9555 2.4189-2.1569 2.4189zm7.9748 0c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9554-2.4189 2.1569-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.946 2.4189-2.1568 2.4189Z'],
  };
  const I = (n, cls) =>
    BRAND[n]
      ? `<svg class="i brand${cls ? ` ${cls}` : ''}" viewBox="${BRAND[n][0]}" aria-hidden="true"><path d="${BRAND[n][1]}"/></svg>`
      : `<svg class="i${cls ? ` ${cls}` : ''}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[n] || ''}</svg>`;
  const PLATFORM_ICON = { email: 'mail', phone: 'phone', feishu: 'chat', lark: 'chat', slack: 'chat', wechat: 'wechat', telegram: 'telegram', whatsapp: 'whatsapp', dingtalk: 'chat', discord: 'discord', github: 'github', gitlab: 'git', x: 'x', twitter: 'x', linkedin: 'card', facebook: 'facebook', weibo: 'weibo', qq: 'qq', line: 'line', skype: 'chat', web: 'link' };
  const PLATFORM_NAME = { email: '邮箱', phone: '电话', feishu: '飞书', lark: 'Lark', slack: 'Slack', wechat: '微信', telegram: 'Telegram', whatsapp: 'WhatsApp', dingtalk: '钉钉', discord: 'Discord', github: 'GitHub', x: 'X', linkedin: 'LinkedIn', facebook: 'Facebook', weibo: '微博', qq: 'QQ', line: 'LINE', skype: 'Skype', web: '网站' };
  const CHANNEL_ICON = { mail: 'mail', im: 'chat', calendar: 'cal', cindy: 'spark', github: 'github', call: 'phone', other: 'link' };
  /** 飞书 open_id 这类机器 id 不直接给人看，显示平台名，点击仍复制原值；LinkedIn 主页显示成 in/名字。 */
  function identityLabel(i) {
    const li = /linkedin\.com\/(in|company)\/([^/?#\s]+)/i.exec(i.value);
    if (li) {
      let name = li[2];
      try {
        name = decodeURIComponent(name);
      } catch (_) {
        /* 编码无效时显示原路径 */
      }
      return `${li[1].toLowerCase()}/${name}`;
    }
    const opaque = /^[a-z]{2,3}_[0-9a-z]{16,}$/i.test(i.value) || (i.platform === 'slack' && /^[UW][A-Z0-9]{8,}$/.test(i.value)) || (i.value.length > 28 && !/[\s@.]/.test(i.value));
    if (opaque) return i.label || PLATFORM_NAME[i.platform] || i.platform;
    return i.value;
  }
  /** 反复去掉 <!-- … --> 标记直到不再变化。 */
  function stripMarkers(text) {
    let s = String(text || '');
    for (let prev = ''; prev !== s; ) {
      prev = s;
      s = s.replace(/<!--[\s\S]*?-->/g, '');
    }
    return s;
  }
  /** 旧数据里的说明文字：去掉导入标记注释，**粗体** 渲染成粗体，其余一律转义。 */
  function richText(text) {
    const clean = stripMarkers(text).trim();
    return esc(clean).replace(/\*\*([^*\n]+?)\*\*/g, '<b>$1</b>');
  }
  const paragraphs = (text) =>
    stripMarkers(text).split(/\n{2,}|\r\n\r\n/).map((p) => p.trim()).filter(Boolean);
  const PLATFORMS = ['email', 'phone', 'feishu', 'wechat', 'slack', 'telegram', 'whatsapp', 'github', 'linkedin', 'x', 'other'];
  /** 机器 id（飞书 open_id、Slack 成员 id 等）只在资料页出现，名片头只放能直接用的联系方式。 */
  const isOpaque = (i) => !/linkedin\.com\//i.test(i.value) && identityLabel(i) !== i.value;

  function uid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    const b = crypto.getRandomValues(new Uint8Array(16));
    return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  }

  /* ───────── 与 main.js 通信 ───────── */
  const channel = new BroadcastChannel('cindy-contacts');
  const pending = new Map();
  let lastWake = 0;
  async function wake() {
    if (Date.now() - lastWake < 20000) return;
    lastWake = Date.now();
    try {
      await fetch('/wake');
    } catch (_) {
      /* 已经在跑时也可能失败，交给重发兜底 */
    }
  }
  function rpc(method, params) {
    return new Promise((resolve, reject) => {
      const id = uid();
      const send = () => channel.postMessage({ kind: 'req', id, method, params: params || {} });
      const timer = setInterval(() => {
        wake();
        send();
      }, 800);
      pending.set(id, { resolve, reject, timer });
      wake().then(send);
    });
  }
  channel.onmessage = (ev) => {
    const m = ev.data;
    if (!m) return;
    if (m.kind === 'res' && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      clearInterval(p.timer);
      if (m.ok) p.resolve(m.result);
      else p.reject(Object.assign(new Error(m.error?.message || 'failed'), { code: m.error?.code, extra: m.error?.extra }));
    } else if (m.kind === 'event') {
      onEvent(m);
    }
  };

  /* ───────── 状态 ───────── */
  const S = {
    boot: 'loading',
    meta: null,
    view: { prev: '', current: '' },
    contacts: [],
    groups: [],
    scope: 'all',
    query: '',
    folds: new Set(), // 展开的折叠段：earlier / customers / community / contactOnly
    showDone: false,
    storyOpen: false,
    openThreads: new Set(),
    selId: null,
    detail: null,
    qa: [],
    asking: false,
    tab: 'overview',
    filter: 'all',
    mode: 'view', // view | edit | new | import | dups | hello | auto
    confirmDelete: false,
    importStep: null,
    importResult: null,
    importError: null,
    dups: null,
    dismissedDups: new Set(),
    formError: null,
    progress: null,
    tasks: new Map(), // key -> 任务状态（来自 main.js 广播）
  };

  /* ───────── 时间 ───────── */
  const collator = new Intl.Collator(['zh-Hans-CN-u-co-pinyin', 'zh-Hans', 'en'], { sensitivity: 'base', numeric: true });
  const pad = (n) => String(n).padStart(2, '0');
  function localDay(v) {
    if (!v) return '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) return '';
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }
  function daysSince(v) {
    const day = localDay(v);
    if (!day) return Infinity;
    const d = Date.parse(`${day}T00:00:00`);
    const now = new Date();
    const t0 = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    return Math.max(0, Math.round((t0 - d) / 86400000));
  }
  function ago(v) {
    const n = daysSince(v);
    if (n === Infinity) return '';
    if (n === 0) return T.today;
    if (n === 1) return T.yesterday;
    if (n < 7) return T.days(n);
    if (n < 30) return T.weeks(Math.floor(n / 7));
    if (n < 365) return T.months(Math.floor(n / 30));
    return T.years(Math.floor(n / 365));
  }
  function fmtDay(v) {
    const day = localDay(v);
    if (!day) return '';
    const d = new Date(`${day}T00:00:00`);
    const sameYear = d.getFullYear() === new Date().getFullYear();
    return d.toLocaleDateString(LOCALE, sameYear ? { month: 'short', day: 'numeric' } : { year: 'numeric', month: 'short', day: 'numeric' });
  }
  function fmtWhen(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const n = daysSince(iso);
    const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    if (n === 0) return `${T.today} ${time}`;
    if (n === 1) return `${T.yesterday} ${time}`;
    return `${fmtDay(iso)} ${time}`;
  }
  const isNew = (iso) => !!(S.view.prev && iso && iso > S.view.prev);

  /* ───────── 名单 ───────── */
  // 名单按关系分层：常联系（速查格）→ 最近来往 → 折叠的更早来往 / 客户与工单 / 开源社区 / 只有联系方式。
  // 关系分、圈子和在办的事由 main.js 的 listContacts 算好；页面只负责分层和排序。
  const TURN_DAYS = 7;
  const yourTurn = (c) => c.circle !== 'contactOnly' && c.pin !== -1 && c.loopsMine > 0 && !!c.mineAt && Date.now() - Date.parse(c.mineAt) <= TURN_DAYS * 86400000;
  const CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;
  /** 用户实际怎么叫 TA：中日韩界面里，名字是拉丁字母、别名里有短的中日韩称呼（如邮件署名「阿明」）时用别名。 */
  function callName(c) {
    if (!/^(zh|ja|ko)/i.test(LOCALE) || CJK.test(c.name)) return c.name;
    return (c.aliases || []).find((a) => CJK.test(a) && a.length <= 6 && !/\s/.test(a)) || c.name;
  }
  const formalName = (c) => (callName(c) === c.name ? '' : c.name);

  // 列表刷新会换一批联系人对象，旧姓名和别名的拼音也随之失效。
  const pinyinNames = new WeakMap();
  function matchesNamePinyin(c, query) {
    if (!pinyinNames.has(c)) {
      const names = [c.name, ...c.aliases].filter((name) => /\p{Script=Han}/u.test(name));
      const options = { toneType: 'none', separator: '', v: true, surname: c.kind === 'org' ? 'off' : 'head' };
      pinyinNames.set(c, names.map((name) => pinyinPro.pinyin(name, options).toLowerCase()));
    }
    return pinyinNames.get(c).some((name) => name.includes(query));
  }

  function scoped() {
    let rows = S.contacts;
    if (S.scope === 'recent') rows = rows.filter((c) => daysSince(c.last) <= 30);
    else if (S.scope === 'pending') rows = rows.filter((c) => c.status === 'pending');
    else if (S.scope === 'orgs') rows = rows.filter((c) => c.kind === 'org');
    else if (S.scope === 'fresh') rows = rows.filter((c) => c.rich && changedSinceView(c));
    else if (S.scope === 'turn') rows = rows.filter(yourTurn);
    else if (S.scope === 'close') rows = rows.filter((c) => c.close);
    else if (S.scope === 'customers' || S.scope === 'community') rows = rows.filter((c) => c.circle === S.scope);
    else if (S.scope.startsWith('g:')) rows = rows.filter((c) => c.groups.includes(S.scope.slice(2)));
    const q = S.query.trim().toLowerCase();
    if (q) {
      const spelling = q.replace(/[üǖǘǚǜ]/g, 'v').normalize('NFD').replace(/[\u0300-\u036f\s'’]/g, '');
      const isPinyin = /^[a-z]+$/.test(spelling);
      rows = rows.filter((c) =>
        [c.name, c.summary, c.latest, ...c.aliases, ...c.groups].some((v) => String(v || '').toLowerCase().includes(q)) ||
        (isPinyin && matchesNamePinyin(c, spelling)));
    }
    return rows;
  }
  const byLast = (a, b) => String(b.last || '').localeCompare(String(a.last || '')) || collator.compare(a.name, b.name);
  const byRank = (a, b) => b.pin - a.pin || b.score - a.score || byLast(a, b);
  const byTurn = (a, b) => String(b.mineAt).localeCompare(String(a.mineAt)) || byRank(a, b);
  const changedSinceView = (c) => isNew(c.lastIngest) || isNew(c.latestAt);

  /** 有搜索或筛选时平铺；否则常联系做成速查格，其余按圈子分段，次要的几圈折叠。 */
  function sections() {
    const rows = scoped();
    if (S.query.trim() || S.scope !== 'all') {
      const sort = S.query.trim() ? byRank : S.scope === 'turn' ? byTurn : S.scope === 'close' ? byRank : byLast;
      return { grid: [], secs: [{ key: '', items: rows.slice().sort(sort) }], folds: [] };
    }
    const grid = rows.filter((c) => c.close).sort(byRank);
    const people = rows.filter((c) => !c.close && c.circle === 'people');
    const recent = people.filter((c) => daysSince(c.last) <= 30).sort(byLast);
    const folds = [
      { key: 'earlier', label: T.foldEarlier, items: people.filter((c) => daysSince(c.last) > 30).sort(byLast) },
      { key: 'customers', label: T.foldCustomers, items: rows.filter((c) => !c.close && c.circle === 'customers').sort(byLast) },
      { key: 'community', label: T.foldCommunity, items: rows.filter((c) => !c.close && c.circle === 'community').sort(byRank) },
      { key: 'contactOnly', label: T.foldContactOnly, items: rows.filter((c) => !c.close && c.circle === 'contactOnly').sort((a, b) => collator.compare(callName(a), callName(b))) },
    ].filter((f) => f.items.length);
    return { grid, secs: recent.length ? [{ key: T.secRecent2, items: recent }] : [], folds };
  }
  const flatVisible = () => {
    const { grid, secs, folds } = sections();
    return [...grid, ...secs.flatMap((s) => s.items), ...folds.filter((f) => S.folds.has(f.key)).flatMap((f) => f.items)];
  };

  function scopeTitle() {
    if (S.scope === 'all') return T.title;
    const named = { recent: T.recent, pending: T.pending, orgs: T.orgs, fresh: T.scopeFresh, turn: T.scopeTurn, close: T.scopeClose, customers: T.scopeCustomers, community: T.scopeCommunity };
    return named[S.scope] || S.scope.slice(2);
  }

  const listpane = $('#listpane');
  const detailEl = $('#detail');
  // Keep the native search field mounted, including during background list refreshes.
  listpane.innerHTML = `<div class="lhead">
    <button class="scope" id="scopeBtn" aria-haspopup="menu"></button><div class="lsub"></div>
    <label class="find">${I('search')}<input id="findInput" type="search" autocomplete="off" spellcheck="false"><button type="button" class="clear" id="clearFind" aria-label="clear" hidden>${I('x', 's')}</button></label></div>
    <div class="lscroll" id="lscroll"></div><button class="lfoot" data-action="auto" hidden></button>`;
  const findInput = $('#findInput');

  function rowHtml(c) {
    const turn = S.scope === 'turn' && c.mineText;
    const line = turn ? c.mineText : c.latest || c.summary || c.groups[0] || '';
    const fresh = changedSinceView(c) && (c.latest || turn);
    const formal = formalName(c);
    return `<button class="row" data-id="${esc(c.id)}" aria-selected="${c.id === S.selId}">
      <span class="nm">${esc(callName(c))}${formal ? `<small>${esc(formal)}</small>` : ''}</span><span class="t">${esc(ago(c.last))}</span>
      <span class="sub${fresh ? ' fresh' : ''}">${turn ? `<em>${esc(T.waitYou)}</em>` : ''}${esc(line)}</span></button>`;
  }

  /** 速查格只放名字；有没有更新看标题下的「有更新」筛选，不在每个名字上打点。 */
  function chipHtml(c) {
    return `<button class="chip" data-id="${esc(c.id)}" aria-selected="${c.id === S.selId}" title="${esc(c.latest || c.summary || '')}"><span>${esc(callName(c))}</span></button>`;
  }

  function renderList() {
    const richCount = S.contacts.filter((c) => c.rich).length;
    const freshCount = S.contacts.filter((c) => c.rich && changedSinceView(c)).length;
    const turnCount = S.contacts.filter(yourTurn).length;
    let sub = '';
    if (freshCount || turnCount) {
      const f = (key, label) => `<button data-filter-scope="${key}" aria-pressed="${S.scope === key}">${esc(label)}</button>`;
      sub = [freshCount ? f('fresh', T.freshN(freshCount)) : '', turnCount ? f('turn', T.turnN(turnCount)) : ''].filter(Boolean).join('<span class="sep">·</span>');
    } else sub = esc(T.subCount(richCount));
    $('#scopeBtn').innerHTML = esc(scopeTitle()) + I('down');
    $('.lsub', listpane).innerHTML = sub;
    findInput.placeholder = T.search;
    renderListResults();
    renderListFooter();
  }

  function renderListResults() {
    $('#clearFind').hidden = !S.query;
    const { grid, secs, folds } = sections();
    let h = S.query ? '' : legacyNotice();
    const any = grid.length || secs.some((s) => s.items.length) || folds.length;
    if (!any) h += `<div class="lempty">${esc(S.query ? T.noMatch : T.emptyScope)}</div>`;
    if (grid.length) h += `<div class="lsec"><span>${esc(T.secClose)}</span><span class="n">${grid.length}</span></div><div class="chips">${grid.map(chipHtml).join('')}</div>`;
    for (const s of secs) {
      if (!s.items.length) continue;
      if (s.key) h += `<div class="lsec"><span>${esc(s.key)}</span><span class="n">${s.items.length}</span></div>`;
      h += s.items.map(rowHtml).join('');
    }
    if (folds.length) h += '<div class="folds">';
    for (const f of folds) {
      const open = S.folds.has(f.key);
      const waiting = f.key === 'customers' ? f.items.filter(yourTurn).length : 0;
      h += `<button class="fold" data-fold="${f.key}" aria-expanded="${open}"><span>${esc(f.label)}</span><span class="r">${waiting ? `<em>${esc(T.foldWaiting(waiting))}</em>` : ''}${f.items.length}${I('chev', 's')}</span></button>`;
      if (open) h += `<div class="folded">${f.items.map(rowHtml).join('')}</div>`;
    }
    if (folds.length) h += '</div>';
    $('#lscroll').innerHTML = h;
  }

  const tidyRunning = () => [...S.tasks.values()].some((t) => t.key === 'maintain' && t.status === 'running');

  /** 资料库已有档案、旧版智能通讯录还没导入时，提示并给出导入入口（不自动合并）。 */
  function legacyNotice() {
    const legacy = S.meta?.legacy;
    if (!legacy || legacy.status !== 'available') return '';
    const n = legacy.counts?.contacts || 0;
    return `<div class="notice"><p>${esc(T.legacyAvailable(n))}</p><button class="pill" data-action="retryLegacy">${esc(T.importLegacy)}</button></div>`;
  }

  function statusBlock() {
    const m = S.meta || {};
    let h = '';
    const lt = m.lastTidy;
    if (lt && !tidyRunning()) {
      if (lt.status === 'failed') h += `<div class="notice warn"><b>${esc(T.lastFail)}</b>${lt.reply ? `<p>${esc(lt.reply)}</p>` : ''}</div>`;
      else if (lt.status === 'incomplete') h += `<div class="notice warn"><p>${esc(T.lastIncomplete)}</p>${lt.reply ? `<p class="muted">${esc(lt.reply)}</p>` : ''}</div>`;
      else if (lt.reply) h += `<div class="notice"><b>${esc(T.lastOk(fmtWhen(lt.at)))}</b><p>${esc(lt.reply)}</p></div>`;
    }
    if (m.autoAccess && m.autoAccess.granted === false) h += `<div class="notice warn"><p>${esc(T.accessDenied)}</p></div>`;
    const ss = m.sourcesStatus;
    if (ss && ss.items && ss.items.length) {
      const enabled = m.settings?.sources || {};
      const items = ss.items.filter((i) => enabled[i.source] !== false);
      h += `<div class="srcs-status"><div class="sech">${esc(T.srcTitle)} · ${esc(fmtWhen(ss.at))}</div>`;
      for (const i of items) {
        const cov = i.coverage && i.status === 'ok' ? i.coverage : '';
        const good = (i.status === 'ok' && cov !== 'partial' && cov !== 'none') || i.status === 'unavailable' || i.status === 'skipped';
        const label = cov === 'partial' ? T.covPartial(i.gaps || 0) : cov === 'none' ? T.covNone : T.srcState[i.status] || i.status;
        const note = cov && cov !== 'complete' ? i.coverageNote : i.status !== 'ok' ? i.note : '';
        h += `<div class="srow${good ? ' ok' : ''}"><span>${esc(T.srcName[i.source] || i.source)}</span><span class="st">${esc(label)}${note ? ` · ${esc(note)}` : ''}</span></div>`;
      }
      if (items.some((i) => i.status === 'missing' || i.status === 'unauthorized')) h += `<p class="small muted">${esc(T.srcFix)}</p>`;
      h += '</div>';
    } else {
      h += `<p class="small muted">${esc(T.srcFirst)}</p>`;
    }
    return h;
  }

  function renderListFooter() {
    const footer = $('.lfoot', listpane);
    footer.hidden = S.boot !== 'ready' || !S.meta;
    if (footer.hidden) return;
    const m = S.meta.maintenance;
    let text;
    const lt = S.meta.lastTidy;
    if (tidyRunning()) text = `<span class="spin s"></span><span>${esc(T.footRunning)}</span>`;
    else if (lt && (lt.status === 'failed' || lt.status === 'incomplete') && (!m || !m.lastRunAt || m.lastRunAt < lt.at)) text = `<span class="warnline">${esc(T.footFail)}</span>`;
    else if (m && m.lastRunAt) text = `<span>${esc(T.footLast(fmtWhen(m.lastRunAt)))}</span>`;
    else text = `<span>${esc(T.footNever)}</span>`;
    footer.innerHTML = `${I('spark', 's')}${text}<b>${esc(T.footSettings)}</b>`;
  }

  /* ───────── 详情：概览 / 往来 / 资料 ───────── */
  // 往来按「事」归并：邮件按去掉 Re:/回复: 的主题，GitHub 按 PR/issue，聊天按天；
  // 「10月Elan票据：追加凭证」这类小标题按冒号前归并。
  const cleanTitle = (t) => String(t || '').replace(/^\s*((re|fw|fwd|aw|回复|答复|转发)\s*[:：]\s*)+/i, '').trim();
  function threadOf(i) {
    if (i.channel === 'im') return { key: `im:${localDay(i.at)}`, title: T.chatDay(fmtDay(i.at)) };
    const gh = i.channel === 'github' && /github\.com\/[^/\s]+\/[^/\s]+\/(?:pull|issues)\/\d+/.exec(i.link || '');
    const t = cleanTitle(i.title);
    if (gh) return { key: `gh:${gh[0]}`, title: t || gh[0].replace(/^github\.com\//, '') };
    const m = /^([^：]{2,24})：/.exec(t);
    const title = m ? m[1].trim() : t;
    return { key: `${i.channel}:${title.toLowerCase()}`, title: title || T.ch[i.channel] || i.channel };
  }
  /** 新的在前的往来 → 按最近活动排序的事。 */
  function threadsOf(list) {
    const map = new Map();
    for (const i of list) {
      const th = threadOf(i);
      if (!map.has(th.key)) map.set(th.key, { key: th.key, title: th.title, channel: i.channel, items: [] });
      map.get(th.key).items.push(i);
    }
    return [...map.values()];
  }
  const fmtRange = (items) => {
    const a = fmtDay(items[items.length - 1].at);
    const b = fmtDay(items[0].at);
    return a === b ? b : `${a} – ${b}`;
  };

  /** 上次看过之后：按事汇总，一件事一行，不再逐条列消息。 */
  function sinceBlock(d) {
    const fresh = threadsOf(d.interactions.filter((i) => isNew(i.addedAt)));
    if (!fresh.length) return '';
    let h = `<section class="since"><div class="sh"><b>${esc(T.since)}</b><span>${esc(T.sinceThreads(fresh.length))}</span></div>`;
    for (const th of fresh.slice(0, 4)) {
      const top = th.items[0];
      h += `<div class="si"><div class="st"><span class="tt">${esc(th.title)}</span>${th.items.length > 1 ? `<span class="tag">${esc(T.newN(th.items.length))}</span>` : ''}<span class="t">${esc(fmtWhen(top.at))}</span></div>
        <div class="sm">${esc(top.summary || top.title)}</div></div>`;
    }
    return h + '</section>';
  }

  /** 名片头：一句话是谁，关系信号，最常用的几个联系方式。 */
  function headBlock(d) {
    const row = S.contacts.find((c) => c.id === d.id);
    const formal = row ? formalName(row) : '';
    const latin = formal || d.aliases.find((a) => /^[A-Za-z][A-Za-z .'-]*$/.test(a));
    let h = `<h1 class="name">${esc(row ? callName(row) : d.name)}${latin ? `<small>${esc(latin)}</small>` : ''}</h1>`;
    if (d.summary) h += `<p class="who1">${esc(d.summary)}</p>`;
    const sig = [];
    if (row && row.pin === 1) sig.push(`<b>${esc(T.sigPinned)}</b>`);
    else if (row && row.close) sig.push(`<b>${esc(T.sigClose)}</b>`);
    if (row && row.activeDays) sig.push(esc(T.sigDays(row.activeDays)));
    if (row && row.channel && T.ch[row.channel]) sig.push(esc(T.sigVia(T.ch[row.channel])));
    if (d.interactions[0]) sig.push(esc(T.sigLast(fmtDay(d.interactions[0].at))));
    const bday = d.facts.find((f) => /^(生日|birthday|誕生日|생일)$/i.test(f.label) && /^(\d{4}-)?\d{2}-\d{2}$/.test(f.value));
    if (bday) sig.push(esc(T.sigBirthday(bday.value.slice(-5))));
    if (sig.length) h += `<div class="sig">${sig.map((x) => `<span>${x}</span>`).join('')}</div>`;
    const ids = d.identities.filter((i) => i.platform !== 'apple-contacts');
    // 顶部只放能直接用的联系方式；飞书 open_id 这类机器 id 留在「资料」里
    const readable = ids.filter((i) => !isOpaque(i));
    // 先电话、再一个邮箱、再一个即时通讯或社交账号；同一类不占满顶部
    const kind = (p) => (p === 'phone' ? 0 : p === 'email' ? 1 : ['wechat', 'whatsapp', 'telegram', 'line', 'qq', 'feishu', 'lark', 'slack'].includes(p) ? 2 : p === 'web' ? 4 : 3);
    const sorted = readable.slice().sort((a, b) => kind(a.platform) - kind(b.platform));
    const firsts = sorted.filter((i, k) => sorted.findIndex((x) => kind(x.platform) === kind(i.platform)) === k);
    const pick = [...firsts, ...sorted.filter((i) => !firsts.includes(i))].slice(0, 3);
    if (pick.length) {
      h += `<div class="reach">${pick.map((i) => `<button data-copy="${esc(i.value)}" title="${esc(i.value)}">${I(PLATFORM_ICON[i.platform] || 'link', 's')}<span>${esc(identityLabel(i))}</span></button>`).join('')}`;
      if (ids.length > pick.length) h += `<button class="more" data-tab="info">${esc(T.moreIds(ids.length - pick.length))}</button>`;
      h += '</div>';
    }
    return h;
  }

  /**
   * 在办的事只放真要处理的：有人在等你、或你在等对方，且 14 天内发起，最多 3 件（分类由 main.js 的 loopKind 给出）。
   * 跟踪备注、旧事和已办完的收进一行小字，点开才看。
   */
  function loopsBlock(d) {
    const open = d.loops.filter((l) => l.status === 'open');
    const live = open.filter((l) => l.kind === 'you' || l.kind === 'them')
      .sort((a, b) => (a.kind === 'you' ? 0 : 1) - (b.kind === 'you' ? 0 : 1) || String(b.since || '').localeCompare(String(a.since || '')));
    const shown = live.slice(0, 3);
    const rest = [...live.slice(3), ...open.filter((l) => !live.includes(l)), ...d.loops.filter((l) => l.status === 'done')];
    const loopRow = (l) => {
      const isDone = l.status === 'done';
      const tag = l.kind === 'you' ? `<em class="you">${esc(T.waitYou)}</em>` : l.kind === 'them' ? `<em class="them">${esc(T.waitThem)}</em>` : '';
      return `<div class="loop${isDone ? ' done' : ''}${l.kind === 'note' ? ' note' : ''}">
        <button class="dot" data-loop="${esc(l.id)}" data-status="${isDone ? 'open' : 'done'}" title="${esc(isDone ? T.reopen : T.markDone)}" aria-label="${esc(isDone ? T.reopen : T.markDone)}">${isDone ? I('check', 's') : ''}</button>
        <div class="tx">${esc(l.text)}${l.detail ? `<div>${esc(l.detail)}</div>` : ''}</div>
        <span class="when">${isDone ? esc(T.doneTag) : `${tag}${esc(fmtDay(l.since || l.updatedAt))}`}</span></div>`;
    };
    if (!shown.length && !rest.length) return '';
    let h = '';
    if (shown.length) h += `<h3>${I('todo', 's')}${esc(T.loopsTitle)}</h3><div class="loops">${shown.map(loopRow).join('')}</div>`;
    if (rest.length) {
      h += `<button class="sublink" data-action="toggleDone">${esc(S.showDone ? T.hideRest : T.restN(rest.length))}</button>`;
      if (S.showDone) h += `<div class="loops rest">${rest.map(loopRow).join('')}</div>`;
    }
    return h;
  }

  function storyBlock(d) {
    const paras = paragraphs(d.narrative);
    let h = '';
    if (paras.length) {
      // 默认只看第一段、最多 5 行；早先整理堆进来的流水账点「展开全文」才看
      const more = paras.length > 1 || paras[0].length > 160;
      const shown = S.storyOpen ? paras : paras.slice(0, 1);
      h += `<h3>${I('users', 's')}${esc(T.storyTitle)}</h3><div class="portrait${S.storyOpen ? '' : ' clamp'}">${shown.map((p) => `<p>${richText(p)}</p>`).join('')}</div>`;
      // 字数不长但在窄屏或多行里被截断时，渲染后按实际溢出再露出按钮（revealStoryToggle）
      h += `<button class="sublink" data-action="toggleStory" id="storyToggle"${more || S.storyOpen ? '' : ' hidden'}>${esc(S.storyOpen ? T.storyLess : T.storyMore)}</button>`;
    }
    if (String(d.agentNotes || '').trim()) h += `<p class="note">${richText(d.agentNotes)}</p>`;
    return h;
  }

  function threadsBlock(d) {
    if (!d.interactions.length) return '';
    const list = threadsOf(d.interactions).slice(0, 5);
    let h = `<h3 class="hrow"><span>${I('chat', 's')}${esc(T.threadsTitle)}</span><button data-tab="history">${esc(T.allHistory(d.interactionTotal))}${I('chev', 's')}</button></h3><div class="threads">`;
    for (const th of list) {
      const open = S.openThreads.has(th.key);
      // 按天归并的聊天里挑信息量最大的一句做摘要，不用当天最后一句「[大笑]」
      const top = th.channel === 'im' ? th.items.reduce((a, b) => (String(b.summary || '').length > String(a.summary || '').length ? b : a)) : th.items[0];
      const fresh = th.items.some((i) => isNew(i.addedAt));
      h += `<div class="th${open ? ' open' : ''}"><button class="thh" data-thread="${esc(th.key)}" aria-expanded="${open}">
        <span class="ic">${I(CHANNEL_ICON[th.channel] || 'link', 's')}</span>
        <span class="tt">${esc(th.title)}${fresh ? `<i class="dot" aria-hidden="true"></i>` : ''}</span>
        <span class="tm">${esc(T.threadN(th.items.length))} · ${esc(fmtRange(th.items))}</span>
        <span class="sm">${esc(top.summary || top.title)}</span></button>`;
      if (open) {
        h += '<div class="tes">';
        for (const i of th.items.slice(0, 12)) {
          h += `<div class="te"><span class="d">${esc(fmtWhen(i.at))}</span><div>${esc(i.summary || i.title)}${i.quote ? `<q>${esc(i.quote)}</q>` : ''}${i.link ? ` <a class="go" href="${esc(i.link)}" target="_blank" rel="noopener noreferrer">${esc(T.open)} ›</a>` : ''}</div></div>`;
        }
        h += '</div>';
      }
      h += '</div>';
    }
    return h + '</div>';
  }

  function factsBlock(d) {
    const kv = [...d.facts.map((f) => [f.label, esc(f.value)])];
    if (d.relations.length) {
      kv.push([T.related, d.relations.map((r) => `<span class="link" data-goto="${esc(r.otherId)}">${esc(r.otherName)}</span>${r.relation ? `<small>${esc(r.relation)}</small>` : ''}`).join('　')]);
    }
    if (d.groups.length) kv.push([T.inGroups, d.groups.map((g) => `<span class="link" data-scope="g:${esc(g.name)}">${esc(g.name)}</span>`).join('　')]);
    if (!d.events.length && !kv.length) return '';
    let h = `<h3>${I('info', 's')}${esc(T.factsTitle)}</h3><div class="cv">`;
    h += `<dl class="kv">${kv.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>`;
    h += `<div class="tl">${d.events.slice(0, 8).map((e) => `<div class="ti"><div class="y">${esc(fmtDay(e.date))}</div><div class="e">${esc(e.text)}</div></div>`).join('')}</div>`;
    return h + '</div>';
  }

  /** GitHub 只用来认识这个人：常在哪些仓库、参与过哪些 PR / issue（由 main.js 的 codeSummary 汇总），不算往来。 */
  function codeBlock(d) {
    if (!d.code || !d.code.length) return '';
    let h = `<h3>${I('github', 's')}${esc(T.codeTitle)}</h3><div class="code">`;
    for (const r of d.code) {
      h += `<div class="repo"><div class="rh"><span class="rn">${I('git', 's')}<span>${esc(r.repo)}</span></span><span class="rm">${esc(T.codeMeta(r.threads, fmtDay(r.last)))}</span></div>`;
      h += r.recent.map((x) => `<a class="pr" href="${esc(x.url)}" target="_blank" rel="noopener noreferrer">${esc(x.title || x.url)}</a>`).join('');
      h += '</div>';
    }
    return h + '</div>';
  }

  function overviewTab(d) {
    let h = '';
    if (!d.interactions.length && !paragraphs(d.narrative).length && !(d.code && d.code.length)) {
      h += `<div class="thin"><p>${esc(T.thin)}</p>${S.meta?.tasks ? `<button class="pill" data-action="backfill">${I('search', 's')}${esc(T.thinAct)}</button>` : ''}</div>`;
    }
    return h + loopsBlock(d) + storyBlock(d) + threadsBlock(d) + factsBlock(d) + codeBlock(d);
  }

  function historyTab(d) {
    const all = d.interactions;
    const kinds = [...new Set(all.map((i) => i.channel))];
    let h = '';
    if (all.length) {
      h += `<div class="filt"><button data-filter="all" aria-pressed="${S.filter === 'all'}">${esc(T.filterAll(d.interactionTotal))}</button>`;
      for (const k of kinds) h += `<button data-filter="${esc(k)}" aria-pressed="${S.filter === k}">${esc(T.ch[k] || k)} ${all.filter((i) => i.channel === k).length}</button>`;
      h += '</div>';
      if (d.interactionTotal > all.length) h += `<p class="muted small">${esc(T.shownRecent(all.length))}</p>`;
    } else {
      h += `<p class="muted">${esc(T.noHistory)}</p>`;
    }
    let lastMonth = '';
    for (const i of all.filter((x) => S.filter === 'all' || x.channel === S.filter)) {
      const dt = new Date(i.at);
      const month = dt.toLocaleDateString(LOCALE, { year: dt.getFullYear() === new Date().getFullYear() ? undefined : 'numeric', month: 'long' });
      if (month !== lastMonth) {
        h += `<div class="month">${esc(month)}</div>`;
        lastMonth = month;
      }
      h += `<div class="evx${isNew(i.addedAt) ? ' fresh' : ''}"><div class="dt">${esc(fmtWhen(i.at))}</div><div class="ch">${I(CHANNEL_ICON[i.channel] || 'link')}</div>
        <div><div class="tt">${esc(i.title || T.ch[i.channel] || '')}<span>${esc(T.ch[i.channel] || i.channel)}</span></div>
        ${i.summary ? `<div class="sm">${esc(i.summary)}</div>` : ''}${i.quote ? `<q>${esc(i.quote)}</q>` : ''}
        ${i.link ? `<a class="go" href="${esc(i.link)}" target="_blank" rel="noopener noreferrer">${esc(T.open)} ›</a>` : ''}</div></div>`;
    }
    const covered = d.coveredFrom || S.meta?.coverage?.from || '';
    const months = S.meta?.settings?.backfillMonths || 3;
    const busy = S.tasks.get(`c:${d.id}`)?.status === 'running';
    h += `<div class="cover"><span>${esc(covered ? T.coveredTo(fmtDay(covered)) : T.coveredNone)}</span>`;
    if (S.meta?.tasks) h += busy ? `<span class="muted"><span class="spin s"></span>${esc(T.backfilling)}</span>` : `<button class="pill" data-action="backfill">${esc(T.backfillBtn(months))}</button>`;
    return h + '</div>';
  }

  function infoTab(d) {
    const ids = d.identities.filter((i) => i.platform !== 'apple-contacts');
    let h = `<h3>${I('card', 's')}${esc(T.ids)}</h3>`;
    for (const i of ids) {
      h += `<button class="idr" data-copy="${esc(i.value)}">${I(PLATFORM_ICON[i.platform] || 'link')}<span class="k">${esc(i.label || PLATFORM_NAME[i.platform] || i.platform)}</span><span class="v">${esc(identityLabel(i))}</span></button>`;
    }
    if (d.merges.length) {
      h += `<h3>${esc(T.merges)}</h3>`;
      for (const m of d.merges) {
        h += `<div class="mg"><div>${esc(m.sourceName)}<span>${esc([m.reason, fmtDay(m.at)].filter(Boolean).join(' · '))}</span></div><button class="link" data-unmerge="${esc(m.id)}">${esc(T.split)}</button></div>`;
      }
    }
    h += `<p class="note small">${esc(T.mergeNote)}</p>`;
    return h;
  }

  function qaBlock(d) {
    const list = S.qa.slice(-3);
    const running = S.tasks.get(`c:${d.id}`);
    if (!list.length && !S.asking) return '';
    let h = '<section class="qa">';
    for (const x of list) {
      h += `<div class="qq">${esc(x.q)}</div>`;
      if (x.status === 'running' || (running && running.status === 'running' && x === list[list.length - 1] && !x.a)) h += `<div class="qa-a muted"><span class="spin s"></span>${esc(T.working(d.name))}</div>`;
      else if (x.status === 'failed' && !x.a) h += `<div class="qa-a muted">${esc(T.failedTask)}</div>`;
      else h += `<div class="qa-a">${paragraphs(x.a).map((p) => `<p>${richText(p)}</p>`).join('')}</div>`;
    }
    if (S.asking) h += `<div class="qa-a muted"><span class="spin s"></span>${esc(T.thinking)}</div>`;
    return h + '</section>';
  }

  function askBar(d) {
    if (!S.meta?.tasks && !d) return '';
    return `<div class="askwrap"><form class="askbar" id="askForm">${I('spark')}<input id="askInput" placeholder="${esc(T.askPh(d ? callName(S.contacts.find((c) => c.id === d.id) || d) : ''))}" autocomplete="off"><button class="askgo" type="submit" aria-label="send">${I('arrow', 's')}</button></form></div>`;
  }

  function renderView() {
    const d = S.detail;
    if (!d) {
      detailEl.innerHTML = '';
      return;
    }
    const row = S.contacts.find((c) => c.id === d.id);
    const pinned = row && row.pin === 1;
    let h = `<div class="tools"><button class="tbtn back" data-action="back">${I('back', 's')}${esc(T.back)}</button>`;
    if (!S.confirmDelete) {
      h += `<button class="tbtn${pinned ? ' on' : ''}" data-pin="${pinned ? 0 : 1}" aria-pressed="${pinned}" title="${esc(pinned ? T.unpin : T.pin)}">${I('pin', 's')}${esc(pinned ? T.pinnedBtn : T.pin)}</button>`;
      h += `<button class="tbtn" data-action="edit">${esc(T.edit)}</button><button class="tbtn" id="moreBtn" aria-label="${esc(T.more)}">${I('more')}</button>`;
    }
    h += '</div>';
    h += `<article class="page">${headBlock(d)}`;
    if (S.confirmDelete) {
      h += `<div class="confirmrow"><span>${esc(T.delAsk(d.name))}</span><span class="sp"></span><button class="pill" data-action="cancelDelete">${esc(T.cancel)}</button><button class="pill pri" data-action="doDelete">${esc(T.delYes)}</button></div>`;
    }
    h += sinceBlock(d);
    const tab = (key, label, n) => `<button role="tab" data-tab="${key}" aria-selected="${S.tab === key}">${esc(label)}${n ? `<em>${n}</em>` : ''}</button>`;
    h += `<nav class="tabs" role="tablist">${tab('overview', T.tabOverview)}${tab('history', T.tabHistory, d.interactionTotal)}${tab('info', T.tabInfo)}</nav>`;
    h += `<div class="tabbody">${S.tab === 'history' ? historyTab(d) : S.tab === 'info' ? infoTab(d) : overviewTab(d)}</div>`;
    h += qaBlock(d);
    h += '</article>';
    h += askBar(d);
    detailEl.innerHTML = h;
    revealStoryToggle();
  }

  function revealStoryToggle() {
    const btn = document.getElementById('storyToggle');
    if (!btn || !btn.hidden) return;
    if ([...detailEl.querySelectorAll('.portrait.clamp p')].some((p) => p.scrollHeight > p.clientHeight + 1)) btn.hidden = false;
  }

  function idRow(i, n) {
    return `<div class="idrow" data-row="${n}"${i.id ? ` data-idid="${esc(i.id)}"` : ''}>
      <select aria-label="platform">${[...new Set([i.platform || 'email', ...PLATFORMS])].map((p) => `<option value="${esc(p)}"${p === (i.platform || 'email') ? ' selected' : ''}>${esc(p)}</option>`).join('')}</select>
      <input value="${esc(i.value || '')}" autocomplete="off" spellcheck="false">
      <button type="button" class="rm" data-rm-row="${n}" aria-label="remove">${I('x', 's')}</button></div>`;
  }

  function renderForm(isNewForm) {
    const d = isNewForm ? { name: '', kind: 'person', aliases: [], summary: '', narrative: '', agentNotes: '', identities: [], groups: [] } : S.detail;
    const ids = d.identities.filter((i) => i.platform !== 'apple-contacts');
    let h = `<div class="tools"><button class="tbtn" data-action="cancelEdit">${esc(T.cancel)}</button></div><article class="page"><form class="form" id="editForm">`;
    h += `<label class="field"><span>${esc(T.fName)}</span><input class="big" name="name" value="${esc(d.name)}" required autocomplete="off"></label>`;
    h += `<div class="field"><span>${esc(T.fKind)}</span><div class="seg" id="kindSeg"><button type="button" data-kind="person" aria-pressed="${d.kind !== 'org'}">${esc(T.person)}</button><button type="button" data-kind="org" aria-pressed="${d.kind === 'org'}">${esc(T.org)}</button></div></div>`;
    h += `<label class="field"><span>${esc(T.fSummary)}</span><input name="summary" value="${esc(d.summary)}" autocomplete="off"></label>`;
    h += `<label class="field"><span>${esc(T.fStory)}</span><textarea name="narrative">${esc(d.narrative)}</textarea></label>`;
    h += `<div class="field"><span>${esc(T.fIds)}</span><div id="idRows" style="display:grid;gap:8px">${ids.map((i, n) => idRow(i, n)).join('')}</div><div><button type="button" class="pill" data-action="addId">${esc(T.addId)}</button></div></div>`;
    h += `<label class="field"><span>${esc(T.fAliases)}</span><input name="aliases" value="${esc(d.aliases.join(', '))}" autocomplete="off"></label>`;
    h += `<label class="field"><span>${esc(T.fGroups)}</span><input name="groups" value="${esc((d.groups || []).map((g) => g.name || g).join(', '))}" autocomplete="off"></label>`;
    h += `<label class="field"><span>${esc(T.fNote)}</span><textarea name="agentNotes" style="min-height:80px">${esc(d.agentNotes)}</textarea></label>`;
    if (S.formError) h += `<div class="err" id="formErr">${S.formError}</div>`;
    h += `<div class="formacts"><span class="sp"></span><button type="button" class="pill" data-action="cancelEdit">${esc(T.cancel)}</button><button type="submit" class="pill pri">${esc(isNewForm ? T.create : T.save)}</button></div>`;
    h += '</form></article>';
    detailEl.innerHTML = h;
    $('#editForm [name=name]').focus();
  }

  function renderHello() {
    const legacy = S.meta?.legacy;
    const mac = S.meta?.platform === 'darwin';
    const days = S.meta?.settings?.initialDays || 14;
    let h = '<div class="center"><div class="hello">';
    h += `<h1>${esc(T.helloTitle)}</h1>`;
    // 窄窗口下引导页会盖住列表；已有档案、旧版通讯录还没导入时，这里也要能开始导入。
    h += legacyNotice();
    if (tidyRunning()) {
      h += `<p><span class="spin"></span>${esc(T.helloRunning)}</p>`;
    } else {
      h += `<p>${esc(T.helloText(days))}</p>`;
      h += `<div class="before"><div class="sech">${esc(T.before)}</div><ul>${T.beforeItems(days).map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>`;
      h += statusBlock();
      h += '<div class="acts">';
      if (S.meta?.tasks) h += `<button class="pill pri" data-action="tidyRecent">${esc(T.helloStart(days))}</button>`;
      if (S.role?.isPrimary && S.role.localSchedule === 'none' && S.meta?.schedule) h += `<button class="pill" data-action="requestAutomation">${esc(T.helloDaily)}</button>`;
      h += '</div>';
      h += `<p class="small">${esc(T.helloOther)} ${mac ? `<button class="link" data-action="import">${esc(T.helloMac)}</button> · ` : ''}<button class="link" data-action="new">${esc(T.helloManual)}</button></p>`;
    }
    if (tidyRunning()) h += statusBlock();
    if (S.autoOpened) h += `<p class="small">${esc(T.automationOpened)}</p>`;
    if (legacy && (legacy.status === 'error' || legacy.status === 'partial')) {
      h += `<p class="small">${esc(T.legacyFailed(legacy.message || legacy.status))} <button class="link" data-action="retryLegacy">${esc(T.retry)}</button></p>`;
    }
    h += '</div></div>';
    detailEl.innerHTML = h;
  }

  function renderImport() {
    let h = `<div class="tools"><button class="tbtn" data-action="closePanel">${esc(T.cancel)}</button></div><div class="center"><div class="hello"><h1>${esc(T.importMac)}</h1>`;
    if (S.importError) {
      const msg = S.importError.code === 'PERMISSION_DENIED' ? T.noPerm : S.importError.code === 'UNSUPPORTED' ? T.macOnly : T.failed + S.importError.message;
      h += `<p>${esc(msg)}</p><div class="acts"><button class="pill pri" data-action="readMac">${esc(T.retry)}</button></div>`;
    } else if (S.importStep === 'reading' || S.importStep === 'importing') {
      h += `<p><span class="spin"></span>${esc(S.importStep === 'reading' ? T.reading : T.importing)}</p>`;
    } else if (S.importStep === 'preview' && S.importResult) {
      const r = S.importResult;
      h += `<p>${esc(T.preview(r))}${r.needsReview.length ? `<br>${esc(T.previewReview(r.needsReview.length))}` : ''}</p>`;
      h += `<div class="acts"><button class="pill pri" data-action="doImport"${r.created + r.updated === 0 ? ' disabled' : ''}>${esc(T.doImport)}</button><button class="pill" data-action="closePanel">${esc(T.cancel)}</button></div>`;
    } else {
      h += `<p>${esc(T.importIntro)}</p><div class="acts"><button class="pill pri" data-action="readMac">${esc(T.readMac)}</button></div>`;
    }
    h += '</div></div>';
    detailEl.innerHTML = h;
  }

  function renderDups() {
    const pairs = (S.dups || []).filter((p) => !S.dismissedDups.has(`${p.a.id}|${p.b.id}`));
    let h = `<div class="tools"><button class="tbtn" data-action="closePanel">${esc(T.cancel)}</button></div><article class="page"><h1 class="name" style="font-size:34px">${esc(T.dupsTitle)}</h1><div class="who"></div>`;
    if (S.dups === null) h += '<p><span class="spin"></span></p>';
    else if (!pairs.length) h += `<p class="muted">${esc(T.dupsNone)}</p>`;
    for (const p of pairs) {
      h += `<div class="dup"><div class="who2"><b>${esc(p.a.name)}</b><small>${esc(p.a.summary)}</small></div><span class="arrow">${I('back', 's')}</span>
        <div class="who2"><b>${esc(p.b.name)}</b><small>${esc(p.b.summary)}</small></div>
        <div style="display:flex;gap:6px"><button class="pill" data-not-same="${esc(p.a.id)}|${esc(p.b.id)}">${esc(T.notSame)}</button><button class="pill pri" data-merge="${esc(p.b.id)}|${esc(p.a.id)}">${esc(T.mergeLeft)}</button></div></div>`;
    }
    h += '</article>';
    detailEl.innerHTML = h;
  }

  /** 「整理」：只放马上要做的动作和最近几次的记录；来源、天数、每天自动整理在插件详情页的设置里。 */
  function renderAuto() {
    const m = S.meta?.maintenance;
    const months = S.meta?.settings?.backfillMonths || 3;
    let h = `<div class="tools"><button class="tbtn" data-action="closePanel">${esc(T.cancel)}</button></div><article class="page">`;
    h += `<h1 class="name" style="font-size:36px">${esc(T.autoTitle)}</h1><p class="who" style="margin-bottom:26px">${esc(T.autoText)}</p>`;
    if (S.meta?.tasks) {
      h += `<div class="acts row-acts"><button class="pill pri" data-action="tidyRecent"${tidyRunning() ? ' disabled' : ''}>${esc(tidyRunning() ? T.footRunning : T.tidyNow)}</button><button class="pill" data-action="backfillAll"${tidyRunning() ? ' disabled' : ''}>${esc(T.backfillAll(months))}</button></div>`;
    }
    h += statusBlock();
    if (!S.meta?.maintenance?.lastRunAt) h += `<div class="before"><div class="sech">${esc(T.before)}</div><ul>${T.beforeItems(S.meta?.settings?.initialDays || 14).map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>`;
    h += `<p class="small muted">${esc(T.settingsWhere)}</p>`;
    if (m && m.runs && m.runs.length) {
      h += `<div class="sec"><div class="sech">${esc(T.runsTitle)}</div>`;
      for (const r of m.runs.slice(0, 6)) h += `<div class="runrow"><span class="d">${esc(fmtWhen(r.at))}</span><span>${esc(T.runLine(r))}${r.note ? `<br><span class="muted">${esc(r.note)}</span>` : ''}</span></div>`;
      h += '</div>';
    }
    h += '</article>';
    detailEl.innerHTML = h;
  }

  function renderStatus() {
    if (S.boot === 'error') {
      detailEl.innerHTML = `<div class="center"><div class="hello"><p>${esc(T.libError)}${esc(S.meta?.error?.message || '')}</p><div class="acts"><button class="pill pri" data-action="reload">${esc(T.retry)}</button></div></div></div>`;
      return;
    }
    const p = S.progress;
    const pct = p && p.total ? Math.round((p.done / p.total) * 100) : 0;
    const msg = S.meta?.importing === 'legacy' ? T.importingLegacy : T.loading;
    detailEl.innerHTML = `<div class="center"><div class="hello"><p><span class="spin"></span>${esc(msg)}</p>${p && p.total ? `<div class="bar"><i style="width:${pct}%"></i></div>` : ''}</div></div>`;
  }

  function renderDetail() {
    $('#app').classList.toggle('showing', !!S.selId || S.mode !== 'view');
    if (S.boot !== 'ready') return renderStatus();
    if (S.mode === 'hello') return renderHello();
    if (S.mode === 'import') return renderImport();
    if (S.mode === 'dups') return renderDups();
    if (S.mode === 'auto') return renderAuto();
    if (S.mode === 'new') return renderForm(true);
    if (S.mode === 'edit' && S.detail) return renderForm(false);
    return renderView();
  }

  function render() {
    renderList();
    renderDetail();
  }

  /* ───────── 数据加载 ───────── */
  async function loadList() {
    const r = await rpc('list');
    S.contacts = r.contacts;
    S.groups = r.groups;
  }
  async function loadDetail(id) {
    if (!id) {
      S.detail = null;
      S.qa = [];
      return;
    }
    try {
      const [d, qa] = await Promise.all([rpc('get', { id }), rpc('qa', { contactId: id }).catch(() => [])]);
      // 读的时候用户已经切到别人：丢掉这份，免得旧详情盖住新选择
      if (S.selId !== id) return;
      S.detail = d;
      S.qa = qa || [];
    } catch (e) {
      if (e.code === 'NOT_FOUND') {
        S.detail = null;
        S.selId = null;
      } else throw e;
    }
  }

  async function select(id) {
    S.selId = id;
    S.mode = 'view';
    S.tab = 'overview';
    S.filter = 'all';
    S.showDone = false;
    S.storyOpen = false;
    S.openThreads = new Set();
    S.confirmDelete = false;
    S.asking = false;
    renderList();
    await loadDetail(id);
    renderDetail();
    detailEl.scrollTop = 0;
  }

  function pickDefault() {
    const rich = S.contacts.some((c) => c.rich);
    if (!rich && !['import', 'new', 'auto', 'edit'].includes(S.mode)) {
      S.mode = 'hello';
      S.selId = null;
      return;
    }
    if (S.mode === 'hello') S.mode = 'view';
    if (!S.selId || !S.contacts.some((c) => c.id === S.selId)) {
      const first = flatVisible()[0];
      S.selId = first ? first.id : null;
    }
  }

  async function refreshAll() {
    await loadList();
    pickDefault();
    if (S.mode === 'view' || S.mode === 'edit') await loadDetail(S.selId);
    render();
  }

  let changeTimer = null;
  function onEvent(m) {
    if (m.name === 'progress') {
      S.progress = m.data && m.data.total ? m.data : null;
      if (S.boot !== 'ready') renderStatus();
      return;
    }
    if (m.name === 'legacy') {
      boot();
      return;
    }
    if (m.name === 'task' && m.data) {
      S.tasks.set(m.data.key, m.data);
      if (S.boot !== 'ready') return;
      if (m.data.contactId && m.data.contactId === S.selId && S.mode === 'view') {
        rpc('qa', { contactId: S.selId })
          .then((qa) => {
            S.qa = qa || [];
            renderView();
          })
          .catch(() => {});
      }
      renderList();
      if (S.mode === 'hello' || S.mode === 'auto') renderDetail();
      return;
    }
    if (m.name === 'changed' && S.boot === 'ready') {
      clearTimeout(changeTimer);
      changeTimer = setTimeout(() => {
        if (S.mode === 'edit' || S.mode === 'new') {
          loadList().then(renderList).catch(() => {});
          return;
        }
        rpc('state')
          .then((meta) => {
            S.meta = meta;
          })
          .catch(() => {})
          .finally(() => refreshAll().catch(() => {}));
      }, 250);
    }
  }

  /* ───────── 提示 ───────── */
  function toast(msg, undo) {
    const el = document.createElement('div');
    el.className = `toast${undo ? '' : ' plain'}`;
    el.innerHTML = `<span>${esc(msg)}</span>${undo ? `<button>${esc(LOCALE === 'zh-CN' ? '撤销' : 'Undo')}</button>` : ''}`;
    if (undo) el.querySelector('button').onclick = () => {
      el.remove();
      undo();
    };
    $('#toasts').appendChild(el);
    setTimeout(() => {
      el.style.transition = 'opacity .3s';
      el.style.opacity = '0';
      setTimeout(() => el.remove(), 300);
    }, 3800);
  }
  const failToast = (e) => toast(T.failed + (e && e.message ? e.message : e));

  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch (_) {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    toast(T.copied(text));
  }

  /* ───────── 菜单 ───────── */
  const menu = $('#menu');
  function openMenu(anchor, html) {
    menu.innerHTML = html;
    menu.hidden = false;
    const r = anchor.getBoundingClientRect();
    const w = menu.offsetWidth;
    const left = Math.min(window.innerWidth - w - 8, Math.max(8, r.left));
    menu.style.left = `${anchor.id === 'moreBtn' ? Math.max(8, r.right - w) : left}px`;
    menu.style.top = `${Math.min(r.bottom + 6, window.innerHeight - menu.offsetHeight - 8)}px`;
  }
  function closeMenu() {
    menu.hidden = true;
    menu.innerHTML = '';
  }
  function scopeMenu(anchor) {
    const count = (fn) => S.contacts.filter(fn).length;
    const item = (key, label, n) => `<button class="mi" data-scope="${esc(key)}"><span>${esc(label)}</span><span class="r">${n}</span></button>`;
    let h = item('all', T.all, S.contacts.length) + item('close', T.scopeClose, count((c) => c.close));
    const turnN = count(yourTurn);
    if (turnN) h += item('turn', T.scopeTurn, turnN);
    h += item('recent', T.recent, count((c) => daysSince(c.last) <= 30));
    for (const k of ['customers', 'community']) {
      const n = count((c) => c.circle === k);
      if (n) h += item(k, k === 'customers' ? T.scopeCustomers : T.scopeCommunity, n);
    }
    const pendingN = count((c) => c.status === 'pending');
    if (pendingN) h += item('pending', T.pending, pendingN);
    h += item('orgs', T.orgs, count((c) => c.kind === 'org'));
    if (S.groups.length) {
      h += `<div class="msep"></div><div class="mhead">${esc(T.groups)}</div>`;
      for (const g of S.groups) h += item(`g:${g.name}`, g.name, g.members);
    }
    h += `<div class="msep"></div><button class="mi" data-action="auto">${esc(T.autoSettings)}</button><button class="mi" data-action="new">${esc(T.newContact)}</button>`;
    if (S.meta?.platform === 'darwin') h += `<button class="mi" data-action="import">${esc(T.importMac)}</button>`;
    h += `<button class="mi" data-action="dups">${esc(T.findDups)}</button>`;
    if (S.meta?.legacy?.status === 'partial' || S.meta?.legacy?.status === 'error') h += `<button class="mi" data-action="retryLegacy">${esc(T.retryLegacy)}</button>`;
    else if (S.meta?.legacy?.status === 'available') h += `<button class="mi" data-action="retryLegacy">${esc(T.importLegacy)}</button>`;
    openMenu(anchor, h);
  }
  function moreMenu(anchor) {
    const d = S.detail;
    if (!d) return;
    const inGroups = new Set(d.groups.map((g) => g.name));
    let h = '';
    if (d.status === 'pending') h += `<button class="mi" data-action="confirm">${esc(T.markConfirmed)}</button><div class="msep"></div>`;
    const row = S.contacts.find((c) => c.id === d.id);
    if (row && row.pin === -1) h += `<button class="mi" data-pin="0">${esc(T.undemote)}</button><div class="msep"></div>`;
    else if (row && row.close && row.pin !== 1) h += `<button class="mi" data-pin="-1">${esc(T.demote)}</button><div class="msep"></div>`;
    h += `<div class="mhead">${esc(T.addToGroup)}</div>`;
    for (const g of S.groups) {
      if (!inGroups.has(g.name)) h += `<button class="mi" data-add-group="${esc(g.name)}">${esc(g.name)}</button>`;
    }
    h += `<div style="padding:4px 6px"><input id="newGroupInput" placeholder="${esc(T.newGroup)}" style="width:100%;height:30px;border:1px solid var(--c-line);border-radius:8px;background:var(--c-bg);padding:0 10px;outline:none"></div>`;
    for (const g of inGroups) h += `<button class="mi" data-remove-group="${esc(g)}">${esc(T.removeFromGroup(g))}</button>`;
    h += `<div class="msep"></div><button class="mi danger" data-action="askDelete">${esc(T.del)}</button>`;
    openMenu(anchor, h);
  }

  /* ───────── 操作 ───────── */
  async function mutate(fn, okMsg) {
    try {
      const r = await fn();
      if (okMsg) toast(typeof okMsg === 'function' ? okMsg(r) : okMsg);
      await refreshAll();
      return r;
    } catch (e) {
      failToast(e);
      return null;
    }
  }

  function readForm() {
    const f = $('#editForm');
    const val = (n) => f.querySelector(`[name=${n}]`).value.trim();
    const list = (n) => val(n).split(/[,，、]/).map((s) => s.trim()).filter(Boolean);
    const kind = f.querySelector('#kindSeg [aria-pressed="true"]')?.dataset.kind || 'person';
    const rows = [...f.querySelectorAll('.idrow')].map((r) => ({
      id: r.dataset.idid || null,
      platform: r.querySelector('select').value,
      value: r.querySelector('input').value.trim(),
    }));
    return { name: val('name'), kind, summary: val('summary'), narrative: val('narrative'), agentNotes: val('agentNotes'), aliases: list('aliases'), groups: list('groups'), rows };
  }

  async function submitForm(allowDuplicate) {
    const isNewForm = S.mode === 'new';
    const v = readForm();
    if (!v.name) return;
    try {
      if (isNewForm) {
        const r = await rpc('save', {
          name: v.name, kind: v.kind, summary: v.summary, narrative: v.narrative, agentNotes: v.agentNotes, aliases: v.aliases, groups: v.groups,
          identities: v.rows.filter((x) => x.value).map((x) => ({ platform: x.platform, value: x.value })), allowDuplicate: !!allowDuplicate,
        });
        S.formError = null;
        S.mode = 'view';
        S.selId = r.id;
        toast(T.savedOk);
        await refreshAll();
        return;
      }
      const d = S.detail;
      const keptIds = new Set(v.rows.filter((x) => x.id).map((x) => x.id));
      const changedIds = v.rows.filter((x) => x.id && d.identities.some((i) => i.id === x.id && (i.value !== x.value || i.platform !== x.platform)));
      const removeIdentityIds = d.identities.filter((i) => i.platform !== 'apple-contacts' && (!keptIds.has(i.id) || changedIds.some((c) => c.id === i.id))).map((i) => i.id);
      const identities = v.rows
        .filter((x) => x.value && (!x.id || changedIds.some((c) => c.id === x.id)))
        .map((x) => ({ platform: x.platform, value: x.value, label: (x.id && d.identities.find((i) => i.id === x.id)?.label) || '' }));
      const oldGroups = d.groups.map((g) => g.name);
      await rpc('save', {
        id: d.id, name: v.name, kind: v.kind, summary: v.summary, narrative: v.narrative, agentNotes: v.agentNotes,
        aliases: v.aliases, removeAliases: d.aliases.filter((a) => !v.aliases.includes(a)), identities, removeIdentityIds,
        groups: v.groups.filter((g) => !oldGroups.includes(g)),
      });
      for (const g of oldGroups.filter((g) => !v.groups.includes(g))) {
        await rpc('organize', { action: 'remove_from_group', contactIds: [d.id], group: g });
      }
      S.formError = null;
      S.mode = 'view';
      toast(T.savedOk);
      await refreshAll();
    } catch (e) {
      if (e.code === 'DUPLICATE_SUSPECT') {
        const c = e.extra?.candidates || [];
        S.formError = `${esc(T.dupSuspect)}${c.map((x) => `<span class="link" data-goto="${esc(x.id)}">${esc(x.name)}</span>`).join('、')} · <button type="button" class="link" data-action="createAnyway">${esc(T.createAnyway)}</button>`;
      } else if (e.code === 'IDENTITY_CONFLICT') {
        S.formError = `${esc(e.message)} <span class="link" data-goto="${esc(e.extra?.conflictContactId || '')}">→</span>`;
      } else {
        S.formError = esc(T.failed + e.message);
      }
      const keep = readForm();
      renderForm(isNewForm);
      const f = $('#editForm');
      f.querySelector('[name=name]').value = keep.name;
      f.querySelector('[name=summary]').value = keep.summary;
      f.querySelector('[name=narrative]').value = keep.narrative;
      f.querySelector('[name=agentNotes]').value = keep.agentNotes;
      f.querySelector('[name=aliases]').value = keep.aliases.join(', ');
      f.querySelector('[name=groups]').value = keep.groups.join(', ');
      $('#idRows').innerHTML = keep.rows.map((x, n) => idRow(x, n)).join('');
    }
  }

  async function readMac() {
    S.importError = null;
    S.importStep = 'reading';
    renderImport();
    try {
      S.importResult = await rpc('importSystem', { dryRun: true });
      S.importStep = 'preview';
    } catch (e) {
      S.importError = { code: e.code, message: e.message };
    }
    if (S.mode === 'import') renderImport();
  }

  async function doImport() {
    S.importStep = 'importing';
    renderImport();
    try {
      const r = await rpc('importSystem', { dryRun: false });
      toast(T.imported(r));
      S.mode = 'view';
      S.importStep = null;
      S.selId = null;
      await refreshAll();
    } catch (e) {
      S.importError = { code: e.code, message: e.message };
      renderImport();
    }
  }

  async function openDups() {
    S.mode = 'dups';
    S.dups = null;
    renderDetail();
    try {
      S.dups = (await rpc('duplicates')).pairs;
    } catch (e) {
      S.dups = [];
      failToast(e);
    }
    if (S.mode === 'dups') renderDups();
  }

  async function startTidy(params) {
    try {
      if (params.scope !== 'contact') {
        const draft = await rpc('tidyDraft', params);
        const dialog = $('#tidyDraft');
        if (dialog.open) return;
        $('#tidyLabel').textContent = T.tidyPrompt;
        $('button[value="cancel"]', dialog).textContent = T.cancel;
        $('button[value="run"]', dialog).textContent = T.tidyStart;
        const input = $('textarea', dialog);
        input.value = draft.text;
        dialog.returnValue = '';
        dialog.showModal();
        await new Promise(resolve => dialog.addEventListener('close', resolve, { once: true }));
        if (dialog.returnValue !== 'run' || !input.value.trim()) return;
        params = { ...params, prompt: input.value };
      }
      const r = await rpc('tidy', params);
      S.tasks.set(r.key, r);
      if (params.scope !== 'contact') toast(T.tidySent);
    } catch (e) {
      failToast(e);
    }
    render();
  }

  async function ask(text) {
    const id = S.selId;
    S.asking = true;
    renderView();
    try {
      const r = await rpc('ask', { text, contactId: id || '' });
      if (r.kind === 'task') S.tasks.set(r.key, r);
      if (id) S.qa = await rpc('qa', { contactId: id });
    } catch (e) {
      failToast(e);
    }
    S.asking = false;
    if (S.selId === id && S.mode === 'view') {
      renderView();
      const qa = $('.qa');
      if (qa) qa.scrollIntoView({ block: 'nearest' });
    }
  }

  /* ───────── 事件绑定 ───────── */
  document.addEventListener('click', async (e) => {
    const t = e.target;
    const c = (sel) => t.closest(sel);
    if (!c('#menu') && !c('#scopeBtn') && !c('#moreBtn')) closeMenu();
    let x;
    if ((x = c('#scopeBtn'))) return menu.hidden ? scopeMenu(x) : closeMenu();
    if ((x = c('#moreBtn'))) return menu.hidden ? moreMenu(x) : closeMenu();
    if ((x = c('[data-scope]'))) {
      closeMenu();
      S.scope = x.dataset.scope;
      S.selId = null;
      S.mode = 'view';
      pickDefault();
      renderList();
      if (S.selId) return select(S.selId);
      S.detail = null;
      return renderDetail();
    }
    if (c('#clearFind')) {
      setSearch('');
      return findInput.focus();
    }
    if ((x = c('.row[data-id], .chip[data-id]'))) return select(x.dataset.id);
    if ((x = c('[data-fold]'))) {
      const k = x.dataset.fold;
      if (S.folds.has(k)) S.folds.delete(k);
      else S.folds.add(k);
      return renderList();
    }
    if ((x = c('[data-filter-scope]'))) {
      S.scope = S.scope === x.dataset.filterScope ? 'all' : x.dataset.filterScope;
      renderList();
      return;
    }
    if ((x = c('[data-goto]'))) {
      const id = x.dataset.goto;
      if (!id) return;
      S.scope = 'all';
      setSearch('');
      // 目标在折叠段里时展开那一段，名单上能看到选中的人
      const fold = sections().folds.find((f) => f.items.some((r) => r.id === id));
      if (fold) S.folds.add(fold.key);
      await select(id);
      return listpane.querySelector(`[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'nearest' });
    }
    if ((x = c('[data-pin]'))) {
      const value = Number(x.dataset.pin);
      closeMenu();
      return mutate(() => rpc('pin', { id: S.selId, value }), value === 1 ? T.pinnedOk : value === -1 ? T.demotedOk : T.unpinnedOk);
    }
    if ((x = c('[data-thread]'))) {
      const k = x.dataset.thread;
      if (S.openThreads.has(k)) S.openThreads.delete(k);
      else S.openThreads.add(k);
      return renderView();
    }
    if ((x = c('[data-tab]'))) {
      S.tab = x.dataset.tab;
      S.filter = 'all';
      return renderView();
    }
    if ((x = c('[data-filter]'))) {
      S.filter = x.dataset.filter;
      return renderView();
    }
    if ((x = c('[data-loop]'))) return mutate(() => rpc('loop', { id: x.dataset.loop, status: x.dataset.status }));
    if ((x = c('[data-unmerge]'))) return mutate(() => rpc('unmerge', { id: x.dataset.unmerge }), (r) => T.splitDone(r.name));
    if ((x = c('[data-copy]'))) return copy(x.dataset.copy);
    if ((x = c('[data-add-group]'))) {
      closeMenu();
      return mutate(() => rpc('organize', { action: 'add_to_group', contactIds: [S.selId], group: x.dataset.addGroup }), T.savedOk);
    }
    if ((x = c('[data-remove-group]'))) {
      closeMenu();
      return mutate(() => rpc('organize', { action: 'remove_from_group', contactIds: [S.selId], group: x.dataset.removeGroup }), T.savedOk);
    }
    if ((x = c('[data-merge]'))) {
      const [sourceId, targetId] = x.dataset.merge.split('|');
      try {
        await rpc('merge', { sourceId, targetId, reason: '' });
        toast(T.merged);
        S.dups = S.dups.filter((p) => p.a.id !== sourceId && p.b.id !== sourceId);
        await loadList();
        renderList();
        renderDups();
      } catch (err) {
        failToast(err);
      }
      return;
    }
    if ((x = c('[data-not-same]'))) {
      S.dismissedDups.add(x.dataset.notSame);
      return renderDups();
    }
    if ((x = c('[data-profile]'))) {
      try {
        S.meta.settings = await rpc('settings', { profile: x.dataset.profile });
      } catch (err) {
        failToast(err);
      }
      return renderAuto();
    }
    if ((x = c('[data-set]'))) {
      try {
        S.meta.settings = await rpc('settings', { [x.dataset.set]: Number(x.dataset.value) });
      } catch (err) {
        failToast(err);
      }
      return renderAuto();
    }
    if ((x = c('[data-rm-row]'))) return x.closest('.idrow').remove();
    if ((x = c('[data-kind]'))) {
      for (const b of x.parentNode.children) b.setAttribute('aria-pressed', String(b === x));
      return;
    }
    if (!(x = c('[data-action]'))) return;
    const a = x.dataset.action;
    closeMenu();
    if (a === 'toggleDone') {
      S.showDone = !S.showDone;
      return renderView();
    }
    if (a === 'toggleStory') {
      S.storyOpen = !S.storyOpen;
      return renderView();
    }
    if (a === 'edit') {
      S.mode = 'edit';
      S.formError = null;
      return renderDetail();
    }
    if (a === 'new') {
      S.mode = 'new';
      S.formError = null;
      return renderDetail();
    }
    if (a === 'cancelEdit' || a === 'closePanel') {
      S.mode = 'view';
      S.formError = null;
      S.importStep = null;
      S.importError = null;
      pickDefault();
      if (S.selId) await loadDetail(S.selId);
      return render();
    }
    if (a === 'createAnyway') return submitForm(true);
    if (a === 'addId') {
      const box = $('#idRows');
      box.insertAdjacentHTML('beforeend', idRow({ platform: 'email', value: '' }, box.children.length));
      return box.lastElementChild.querySelector('input').focus();
    }
    if (a === 'confirm') return mutate(() => rpc('organize', { action: 'confirm', contactIds: [S.selId] }), T.confirmed);
    if (a === 'askDelete') {
      S.confirmDelete = true;
      renderView();
      return detailEl.scrollTo({ top: 0 });
    }
    if (a === 'cancelDelete') {
      S.confirmDelete = false;
      return renderView();
    }
    if (a === 'doDelete') {
      // 删的是确认框里显示的那个人，不是此刻 selId 指向的人
      const name = S.detail?.name;
      const id = S.detail?.id;
      if (!id) return;
      S.confirmDelete = false;
      S.selId = null;
      return mutate(() => rpc('delete', { id }), T.deleted(name));
    }
    if (a === 'import') {
      S.mode = 'import';
      S.importStep = null;
      S.importError = null;
      S.importResult = null;
      return renderDetail();
    }
    if (a === 'auto') {
      S.mode = 'auto';
      S.autoOpened = false;
      try {
        S.meta = await rpc('state');
      } catch (_) {
        /* 用已有状态 */
      }
      return render();
    }
    if (a === 'requestAutomation') {
      try {
        const result = await rpc('requestAutomation');
        S.autoOpened = !!result.opened;
      } catch (err) {
        failToast(err);
      }
      return render();
    }
    if (a === 'tidyRecent') return startTidy({ scope: 'recent' });
    if (a === 'backfillAll') return startTidy({ scope: 'backfill' });
    if (a === 'backfill' && S.selId) {
      await startTidy({ scope: 'contact', contactId: S.selId });
      S.qa = await rpc('qa', { contactId: S.selId }).catch(() => S.qa);
      return renderView();
    }
    if (a === 'readMac') return readMac();
    if (a === 'doImport') return doImport();
    if (a === 'dups') return openDups();
    if (a === 'retryLegacy') {
      S.boot = 'loading';
      S.meta = { ...(S.meta || {}), importing: 'legacy' };
      renderStatus();
      try {
        const r = await rpc('importLegacy');
        if (r.status === 'done') toast(r.merged ? T.legacyMerged : T.legacyDone(r.counts?.contacts?.local || 0));
      } catch (err) {
        failToast(err);
      }
      return boot();
    }
    if (a === 'back') {
      S.selId = null;
      S.detail = null;
      return render();
    }
    if (a === 'reload') return boot();
  });

  document.addEventListener('change', async (e) => {
    const t = e.target;
    if (t.id === 'macSync') {
      try {
        S.meta.settings = await rpc('settings', { macAutoSync: t.checked });
      } catch (err) {
        t.checked = !t.checked;
        failToast(err);
      }
    }
    if (t.dataset && t.dataset.source) {
      try {
        S.meta.settings = await rpc('settings', { sources: { [t.dataset.source]: t.checked } });
      } catch (err) {
        t.checked = !t.checked;
        failToast(err);
      }
    }
  });

  function setSearch(value) {
    if (findInput.value !== value) findInput.value = value;
    if (S.query === value) return;
    S.query = value;
    renderListResults();
  }

  // 取消选词时宿主可能不转发 compositionend；下一次普通输入仍要即时生效。
  findInput.addEventListener('compositionend', () => setSearch(findInput.value));
  findInput.addEventListener('input', (e) => {
    if (!e.isComposing) setSearch(findInput.value);
  });

  document.addEventListener('keydown', async (e) => {
    const t = e.target;
    if (t === findInput && (e.isComposing || e.keyCode === 229)) return;
    if (t.id === 'newGroupInput' && e.key === 'Enter') {
      const name = t.value.trim();
      if (!name) return;
      closeMenu();
      return mutate(() => rpc('organize', { action: 'add_to_group', contactIds: [S.selId], group: name }), T.savedOk);
    }
    if (e.key === 'Escape') {
      if (!menu.hidden) return closeMenu();
      if (S.mode === 'edit' || S.mode === 'new') {
        S.mode = 'view';
        return render();
      }
      if (t.id === 'findInput' && S.query) {
        return setSearch('');
      }
    }
    const typing = /INPUT|TEXTAREA|SELECT/.test(t.tagName);
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      return $('#findInput')?.focus();
    }
    if (typing || S.mode !== 'view') return;
    if (e.key === '/') {
      e.preventDefault();
      return $('#findInput')?.focus();
    }
    if (e.key === 'ArrowDown' || e.key === 'j' || e.key === 'ArrowUp' || e.key === 'k') {
      e.preventDefault();
      const flat = flatVisible();
      const i = flat.findIndex((c) => c.id === S.selId);
      const next = flat[Math.max(0, Math.min(flat.length - 1, i + (e.key === 'ArrowDown' || e.key === 'j' ? 1 : -1)))];
      if (next && next.id !== S.selId) {
        await select(next.id);
        listpane.querySelector(`[data-id="${CSS.escape(next.id)}"]`)?.scrollIntoView({ block: 'nearest' });
      }
    }
  });

  document.addEventListener('submit', async (e) => {
    if (e.target.method === 'dialog') return;
    e.preventDefault();
    const f = e.target;
    if (f.id === 'editForm') return submitForm(false);
    if (f.id === 'askForm') {
      const inp = $('#askInput');
      const text = inp.value.trim();
      if (!text) return;
      inp.value = '';
      return ask(text);
    }
  });

  /* ───────── 启动 ───────── */
  let pollTimer = null;
  async function boot() {
    clearTimeout(pollTimer);
    try {
      S.meta = await rpc('state');
    } catch (e) {
      S.boot = 'error';
      S.meta = { error: { message: e.message } };
      return render();
    }
    if (S.meta.error && !S.meta.ready) {
      S.boot = 'error';
      return render();
    }
    if (!S.meta.ready || S.meta.importing === 'legacy') {
      S.boot = 'loading';
      S.progress = S.meta.progress;
      renderList();
      renderStatus();
      pollTimer = setTimeout(boot, 1000);
      return;
    }
    for (const r of S.meta.running || []) S.tasks.set(r.key, r);
    try {
      S.view = await rpc('opened');
    } catch (_) {
      /* 没有「上次看过」也能用 */
    }
    S.boot = 'ready';
    rpc('automationStatus').then(role => { S.role = role; if (S.mode === 'hello') renderDetail(); }).catch(() => {});
    await refreshAll();
  }

  (async () => {
    try {
      const ctx = await (await fetch('/app-context')).json();
      LOCALE = ctx?.context?.locale || 'en';
    } catch (_) {
      LOCALE = 'en';
    }
    T = STRINGS[LOCALE] || STRINGS.en;
    document.documentElement.lang = LOCALE;
    render();
    boot();
  })();
})();
