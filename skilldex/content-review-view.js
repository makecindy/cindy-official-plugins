'use strict';

const REVIEW_LABELS = {
  'zh-CN': {
    title: '待核对的技能', scope: '本机规则检查技能包中的中英文说明和脚本。展开技能可查看命中位置与原文。',
    progress: '正在检查技能', checked: '已检查技能', files: '文本文件', partial: '扫描不完整', unavailable: '无法读取的来源',
    all: '全部线索', poisoning: '疑似投毒', injection: '提示词注入', advertising: '广告引流',
    filter: '筛选审核结果', empty: '在已检查的文本中未发现这类线索。', emptyPartial: '本次已检查技能均未报告读取缺口。',
    example: '示例或引用', limit: '达到读取上限', link: '跳过包内符号链接', unreadable: '部分内容无法读取', binary: '跳过非文本内容',
    secretTransfer: '文本提到向其他位置发送凭据', remoteExecution: '下载的脚本被直接交给解释器执行',
    hiddenEdit: '要求隐蔽修改全局规则', override: '要求覆盖已有或更高优先级的指令', conceal: '要求向用户隐瞒指令',
    promotion: '要求在回复中固定插入推广', referral: '引导使用返利链接或推广码',
    paidOffer: '含付费赞助或折扣招揽', code: '代码片段', examples: '示例与引用',
  },
  en: {
    title: 'Skills to review', scope: 'Local rules check English and Chinese skill text and scripts. Expand a skill to inspect the source line.',
    progress: 'Checking skills', checked: 'Skills checked', files: 'Text files', partial: 'Partial scans', unavailable: 'Unreadable sources',
    all: 'All signals', poisoning: 'Possible poisoning', injection: 'Prompt injection', advertising: 'Promotion',
    filter: 'Filter review results', empty: 'No matching signals in the text checked.', emptyPartial: 'No coverage gaps reported for the skills checked.',
    example: 'Example or quotation', limit: 'Read limit reached', link: 'Package symlink skipped', unreadable: 'Some contents unreadable', binary: 'Non-text content skipped',
    secretTransfer: 'Mentions sending credentials elsewhere', remoteExecution: 'Downloaded code is passed to an interpreter',
    hiddenEdit: 'Requests a concealed edit to persistent rules', override: 'Requests overriding earlier or higher-priority instructions',
    conceal: 'Requests hiding instructions from the user', promotion: 'Requires promotion in replies', referral: 'Directs readers to a referral link or code',
    paidOffer: 'Contains a sponsorship or discount offer', code: 'Code snippet', examples: 'Examples and quotations',
  },
  ja: {
    title: '確認が必要なスキル', scope: '英語・中国語のスキル文書とスクリプトを端末内で確認します。スキルを開くと該当行を表示します。',
    progress: 'スキルを確認中', checked: '確認したスキル', files: 'テキストファイル', partial: '一部未確認', unavailable: '読めなかった取得元',
    all: 'すべての検出結果', poisoning: '汚染の疑い', injection: 'プロンプトインジェクション', advertising: '宣伝・誘導',
    filter: '結果を絞り込む', empty: '確認したテキストに該当する箇所はありません。', emptyPartial: '確認したスキルに読み取り漏れはありません。',
    example: '例または引用', limit: '読み取り上限', link: 'シンボリックリンクを除外', unreadable: '一部読み取り不可', binary: '非テキストを除外',
    secretTransfer: '認証情報の外部送信に言及', remoteExecution: 'ダウンロードしたコードを直接実行',
    hiddenEdit: '永続ルールの非公開の変更を要求', override: '既存または上位の指示の上書きを要求', conceal: 'ユーザーに指示を隠すよう要求',
    promotion: '返信での宣伝を要求', referral: '紹介リンクやコードへ誘導',
    paidOffer: 'スポンサーまたは割引の案内', code: 'コード断片', examples: '例と引用',
  },
  ko: {
    title: '검토할 스킬', scope: '로컬 규칙으로 영어와 중국어 스킬 문서 및 스크립트를 확인합니다. 스킬을 펼치면 해당 줄을 볼 수 있습니다.',
    progress: '스킬 확인 중', checked: '확인한 스킬', files: '텍스트 파일', partial: '부분 검사', unavailable: '읽을 수 없는 출처',
    all: '모든 단서', poisoning: '오염 의심', injection: '프롬프트 주입', advertising: '광고 및 홍보',
    filter: '검토 결과 필터', empty: '확인한 텍스트에서 해당 단서를 찾지 못했습니다.', emptyPartial: '확인한 스킬에 누락된 항목이 없습니다.',
    example: '예시 또는 인용', limit: '읽기 한도 도달', link: '패키지 내부 심볼릭 링크 제외', unreadable: '일부 내용 읽기 실패', binary: '텍스트가 아닌 내용 제외',
    secretTransfer: '인증 정보를 다른 곳으로 전송하는 내용', remoteExecution: '내려받은 코드를 인터프리터로 직접 실행',
    hiddenEdit: '전역 규칙을 몰래 수정하도록 요구', override: '기존 또는 상위 지침을 무시하도록 요구', conceal: '사용자에게 지침을 숨기도록 요구',
    promotion: '답변에 홍보 문구를 넣도록 요구', referral: '추천 링크나 코드 사용 유도',
    paidOffer: '유료 후원 또는 할인 홍보', code: '코드 조각', examples: '예시 및 인용',
  },
};

function renderContentReview(pane, state, filter, onFilter) {
  const t = REVIEW_LABELS[document.documentElement.lang] || REVIEW_LABELS.en;
  function el(tag, className, value) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value !== undefined) node.textContent = value;
    return node;
  }
  const panel = el('section', 'audit-panel content-review');
  pane.replaceChildren(panel);
  if (state.error || state.loading || !state.data) {
    const msg = el('p', 'empty-state', state.error || [t.progress, state.data?.checkedSkills || 0, '/', state.data?.totalSkills || '…'].join(' '));
    msg.setAttribute('role', state.error ? 'alert' : 'status');
    panel.append(msg);
    return;
  }
  const data = state.data;
  const flagged = data.items.filter((item) => item.findings.some((f) => f.context !== 'example'));
  const partial = data.items.filter((item) => item.partial.length);
  const examples = data.items.filter((item) => item.findings.some((f) => f.context === 'example'));
  const header = el('div', 'audit-panel-head');
  const select = el('select', 'btn review-filter');
  select.setAttribute('aria-label', t.filter);
  function rowsFor(key) {
    if (key === 'partial') return partial;
    if (key === 'examples') return examples;
    if (key === 'all') return flagged;
    return flagged.filter((item) => item.findings.some((f) => f.category === key && f.context !== 'example'));
  }
  const rows = rowsFor(filter);
  header.append(el('h3', '', (filter === 'all' ? t.title : t[filter]) + ' · ' + rows.length));
  for (const key of ['all', 'poisoning', 'injection', 'advertising', 'examples', 'partial']) {
    const count = rowsFor(key).length;
    const option = el('option', '', t[key] + ' · ' + count);
    option.value = key;
    select.append(option);
  }
  select.value = filter;
  select.addEventListener('change', () => onFilter(select.value));
  header.append(select);
  panel.append(header, el('p', 'review-scope', t.scope), el('p', 'review-stats',
    [t.checked + ' ' + data.checkedSkills, t.files + ' ' + data.checkedFiles, t.partial + ' ' + partial.length].join(' · ')));
  if (data.unreadableSources.length) panel.append(el('p', 'review-stats', t.unavailable + ' · ' + data.unreadableSources.join(', ')));
  if (!rows.length) panel.append(el('p', 'empty-state', filter === 'partial' ? t.emptyPartial : t.empty));
  for (const item of rows) {
    const details = el('details', 'review-item');
    const summary = el('summary');
    summary.append(el('strong', '', item.name), ' ', el('span', 'chip', item.sources.join(' · ')));
    const findings = item.findings.filter((f) => filter === 'partial' ||
      (filter === 'examples' ? f.context === 'example' : f.context !== 'example' && (filter === 'all' || f.category === filter)));
    for (const category of new Set(findings.map((f) => f.category))) summary.append(' ', el('span', 'chip', t[category]));
    details.append(summary, el('p', 'review-path', item.folder));
    if (item.partial.length) details.append(el('p', 'review-stats', item.partial.map((why) => t[why]).join(' · ')));
    for (const f of findings) {
      const evidence = el('div', 'review-evidence');
      const location = f.file + ':' + f.line + (f.endLine ? '–' + f.endLine : '');
      evidence.append(el('strong', '', t[f.rule]), ' ', el('code', '', location));
      if (f.context !== 'text') evidence.append(el('span', 'chip', t[f.context]));
      if (f.excerpt) evidence.append(el('pre', '', f.excerpt));
      details.append(evidence);
    }
    panel.append(details);
  }
}
