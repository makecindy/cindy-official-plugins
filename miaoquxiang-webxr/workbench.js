const $ = id => document.getElementById(id);
const t = WebXRLocale.text;
const channel = new BroadcastChannel('miaoquxiang-webxr');
const requests = new Map();
const defaultTitles = { ocean: '我的海洋课堂', solar: '我的太阳系', starter: '我的三维作品' };
const labels = { ocean: '海洋动物', solar: '太阳系', starter: '空白场景' };
const session = new URLSearchParams(location.search).get('session');
let selectedTemplate = 'ocean';
let selectedRoute = null;
let selectedProject = localStorage.getItem('selected-project');
let displayedProjectId;
let projects = [];
let busy = false;
let connected = false;
let desktopPlatform;
const isWindows = () => desktopPlatform === 'win32';
let lanState = null;
let workVersion = null;
let refreshing = null;
let selectedAddress = '';
let copyShareId = null;
let copyState = 'ready';
let undoPoint = null;
let creating;
let workParent = '';
let updatingShare = false;
const routeLabel = route => (route.agentKind === 'codex' ? 'Codex' : 'Pi') + ' · ' + route.model;
const shortBuild = id => id?.slice(0, 8);
const copyPresentation = {
  ready: { label: '复制链接', icon: 'copy' },
  pending: { label: '正在复制…', icon: 'loader-circle' },
  copied: { label: '已复制', icon: 'check' },
  failed: { label: '重新复制', icon: 'rotate-ccw' },
};
const feedbackFields = {
  page: { error: 'error', status: 'status' },
  work: { error: 'work-error', status: 'work-status' },
  new: { error: 'new-error', status: 'new-status' },
  share: { error: 'lan-error', status: 'lan-feedback' },
};
let versionTime;

function versionLabel(buildId, timestamp) {
  const time = Date.parse(timestamp);
  return Number.isFinite(time) ? versionTime.format(time) : shortBuild(buildId);
}

function setText(id, value) {
  const element = $(id);
  if (element.textContent !== value) element.textContent = value;
}

channel.onmessage = event => {
  const response = event.data;
  if (response.type !== 'response') return;
  const pending = requests.get(response.requestId);
  if (!pending) return;
  requests.delete(response.requestId);
  clearInterval(pending.interval);
  clearTimeout(pending.timeout);
  if (response.ok) pending.resolve(response.result);
  else pending.reject(Object.assign(new Error(response.message), { code: response.code, details: response.details }));
};

function request(action, args = {}) {
  return new Promise((resolve, reject) => {
    const requestId = crypto.randomUUID();
    const message = { type: 'request', requestId, action, args };
    const interval = setInterval(() => channel.postMessage(message), 1200);
    const timeout = setTimeout(() => {
      clearInterval(interval);
      requests.delete(requestId);
      reject(new Error('操作结果尚未收到，请保留当前作品并重新打开工作台。'));
    }, 150000);
    requests.set(requestId, { resolve, reject, interval, timeout });
    channel.postMessage(message);
  });
}

function showError(error, container = 'error', reveal = false) {
  console.error('WEBXR_WORKBENCH_OPERATION_FAILED', error);
  const alert = $(container);
  const details = error.details?.diagnostics?.map(item =>
    [item.file, item.line, item.column].filter(Boolean).join(':') + ' ' + item.message).join('\n');
  const activeShare = container === 'lan-error' && updatingShare && lanState?.current?.listening && lanState.addressPresent ?
    '\n' + t('仍在分享《{title}》。', { title: lanState.current.title }) : '';
  const reason = error.details?.reason;
  const message = error.message.split('\n').map(line => t(line)).join('\n');
  alert.querySelector('.error-message').textContent = message + activeShare +
    (details ? '\n' + details : reason && !error.message.includes(reason) ? '\n' + reason : '');
  alert.hidden = false;
  if (reveal) {
    const { top, bottom, height } = alert.getBoundingClientRect();
    if (height && (top < 0 || bottom > innerHeight)) {
      alert.scrollIntoView({ block: height > innerHeight ? 'start' : 'nearest', inline: 'nearest' });
    }
  }
}

function placeWorkFeedback(after = $('work-actions')) {
  const feedback = $('work-feedback');
  if (after.nextElementSibling !== feedback) after.after(feedback);
}

function clearWorkFeedback() {
  $('work-error').hidden = true;
  setText('work-status', '');
}

async function perform(action, { area = 'page', after, pending = '正在处理…' } = {}) {
  if (busy) return;
  const { error: errorContainer, status: statusId } = feedbackFields[area];
  $(errorContainer).hidden = true;
  if (area === 'work') placeWorkFeedback(after);
  busy = true;
  $('projects').disabled = true;
  if ($('new-name')) $('new-name').disabled = true;
  document.querySelectorAll('button').forEach(button => { button.disabled = true; });
  renderLan();
  const status = $(statusId);
  status.textContent = t(pending);
  try {
    if (refreshing) await refreshing;
    const result = await action();
    await refresh();
    const message = result?.code === 'NAVIGATION_REQUESTED' ?
      '已请求在妙趣象 XR 浏览器中打开作品。请在网页点击「进入 XR」。' :
      result?.statusMessage;
    status.textContent = t(message || '');
  } catch (error) {
    try { await refresh(); } catch (refreshError) { console.error('WEBXR_REFRESH_FAILED', refreshError); }
    status.textContent = '';
    if (error.code !== 'CANCELLED') showError(error, errorContainer, true);
  } finally {
    busy = false;
    $('projects').disabled = false;
    document.querySelectorAll('button').forEach(button => { button.disabled = false; });
    renderCreateOptions();
    renderLan();
  }
}

function current() {
  return projects.find(project => project.id === selectedProject);
}

function refresh() {
  refreshing ??= readWorkbench().finally(() => { refreshing = null; });
  return refreshing;
}

async function readWorkbench() {
  const state = await request('state');
  desktopPlatform = state.platform;
  for (const button of document.querySelectorAll('#glasses, [data-glasses]')) button.hidden = !isWindows();
  $('glasses-hint').hidden = isWindows();
  if (session) $('preview').classList.toggle('ui-button--primary', !isWindows());
  if ($('copy-work-path')) $('copy-work-path').hidden = !isWindows();
  $('lan-copy').hidden = !isWindows();
  $('lan-manual-copy').hidden = isWindows();
  const candidates = session ? [...state.projects, ...Object.values(state.samples || {})] : state.projects;
  projects = candidates.filter(project => !session || project.taskId === session || project.sessionId === session);
  if (!projects.some(project => project.id === selectedProject)) selectedProject = projects[0]?.id;
  const projectChoices = projects.map(project => [project.id, project.creating ? t('{title}（继续创建）', { title: project.title }) : project.title]);
  const choicesKey = JSON.stringify(projectChoices);
  if ($('projects').dataset.choices !== choicesKey) {
    $('projects').replaceChildren(...projectChoices.map(([id, title]) => new Option(title, id)));
    $('projects').dataset.choices = choicesKey;
  }
  if (selectedProject) $('projects').value = selectedProject;
  const project = current();
  if (displayedProjectId !== project?.id && $('project-section').contains($('work-feedback'))) {
    clearWorkFeedback();
    placeWorkFeedback();
  }
  displayedProjectId = project?.id;
  $('project-section').hidden = !project;
  $('projects').hidden = projects.length < 2;
  $('projects').disabled = busy;
  setText('project-title', project?.title || '');
  setText('location', project?.dir || t('作品目录尚未创建。'));
  $('open-work-folder').hidden = !project?.dir;
  if ($('connect-work')) {
    const unbound = project?.initialized && project.dir && !project.taskId && !project.sessionId;
    $('connect-work').hidden = !unbound;
    if (unbound && $('connect-path').value !== project.dir) $('connect-path').value = project.dir;
    setText('chat-label', t(unbound ? '打开创作对话' : '继续创作'));
  }
  const cover = ['ocean', 'solar'].includes(project?.template) ? 'assets/' + project.template + '.png' : '';
  $('project-cover').hidden = !cover;
  if (cover && $('project-cover').getAttribute('src') !== cover) $('project-cover').src = cover;
  if ($('templates')) {
    creating = state.projects.find(item => item.creating);
    if (creating) {
      selectTemplate(creating.template);
      $('new-name').value = creating.title;
      if (creating.route) {
        selectedRoute = creating.route;
        setText('model', routeLabel(creating.route));
      }
    }
    renderCreateOptions();
  }
  if (project) {
    workVersion = await request('workVersion', { projectId: project.id });
    renderVersion(project);
    lanState = await request('lanState');
    renderLan();
  }
}

function renderVersion(project) {
  const last = project.desktopPreview;
  const lastLabel = last ? t('上次打开的电脑预览 · {version}', { version: versionLabel(last.buildId, last.completedAt) }) : '';
  let label = t('保存在这台电脑');
  if (workVersion?.status === 'succeeded' && last?.revision && last.revision !== workVersion.revision) {
    label = t('有更新的构建。') + (lastLabel ? ' ' + lastLabel : '');
  } else if (workVersion?.status === 'failed') {
    label = [t('最新构建失败。'), lastLabel, t(session ? '请在当前对话中修复。' : '请继续创作，修复后再试玩。')].filter(Boolean).join(' ');
  } else if (workVersion?.status === 'building') label = t('正在构建作品…');
  if (project.initialized && !project.taskId && !project.sessionId) label = t('已保存作品，可以打开创作对话。');
  if (project.pending) label += ' ' + t('上次修改请求的接收结果待确认，请在创作对话查看。');
  setText('work-version', label);
  $('work-version').classList.toggle('issue', workVersion?.status === 'failed');
}

function renderLan() {
  if (!$('lan-panel') || !lanState) return;
  const choices = lanState.interfaces || [];
  if (!choices.some(item => item.address === selectedAddress)) selectedAddress = '';
  const interfacesKey = JSON.stringify(choices);
  const list = $('lan-addresses');
  const other = $('lan-other-addresses');
  if (list.dataset.interfaces !== interfacesKey) {
    const regularOptions = [];
    const otherOptions = [];
    for (const item of choices) {
      const label = document.createElement('label');label.className = 'ui-choice lan-network';
      const radio = document.createElement('input');radio.type = 'radio';radio.name = 'share-network';radio.value = item.address;
      const text = document.createElement('span');text.textContent = item.name;
      const address = document.createElement('small');address.className = 'ui-secondary';address.textContent = item.address;
      text.append(address);
      label.append(radio, text);
      const virtual = /vmware|vmnet|virtua[lx]|vethernet|hyper-v|vpn|^tun\d|^tap\d|wsl/i.test(item.name);
      (virtual ? otherOptions : regularOptions).push(label);
    }
    list.replaceChildren(...regularOptions);
    other.replaceChildren(...otherOptions);
    $('lan-other-networks').hidden = otherOptions.length === 0;
    if (!regularOptions.length && otherOptions.length) $('lan-other-networks').open = true;
    setText('lan-other-label', t('其他网络（{count}）', { count: otherOptions.length }));
    list.dataset.interfaces = interfacesKey;
  }
  $('lan-setup').querySelectorAll('input').forEach(radio => { radio.checked = radio.value === selectedAddress;radio.disabled = busy; });
  const share = lanState.current;
  const available = share?.listening && lanState.addressPresent;
  const sameProject = Boolean(share && share.dir === workVersion?.dir);
  const newer = sameProject && workVersion?.status === 'succeeded' && workVersion.revision && share?.revision && workVersion.revision !== share.revision;
  if (!available || (share?.shareId || null) !== copyShareId) {
    copyShareId = share?.shareId || null;
    copyState = 'ready';
  }
  $('lan-result').hidden = !share;
  $('lan-network').hidden = !share;
  $('lan-idle').hidden = Boolean(share);
  $('lan-owner').hidden = !share;
  $('lan-owner').dataset.issue = String(Boolean(share && !available));
  setText('lan-badge', t(available ? '正在分享' : lanState.addressPresent ? '分享已停止' : '网络已断开'));
  setText('lan-title', share ? t('《{title}》', { title: share.title }) : '');
  $('lan-url').disabled = !available;
  $('lan-copy').disabled = busy || !available;
  const displayedCopyState = available ? copyState : 'ready';
  const copy = copyPresentation[displayedCopyState];
  $('lan-copy').dataset.state = displayedCopyState;
  $('lan-copy').setAttribute('aria-busy', String(displayedCopyState === 'pending'));
  $('lan-copy-icon').dataset.lucide = copy.icon;
  setText('lan-copy-label', t(copy.label));
  setText('lan-copy-status', available && copyState === 'copied' ? t('已复制链接。') : '');
  $('lan-start').disabled = busy || !selectedAddress || !current()?.dir;
  $('lan-stop').disabled = busy || !share;
  $('lan-stop').hidden = !share;
  $('lan-update').hidden = !share;
  $('lan-update').disabled = busy || !available || !current()?.dir;
  $('lan-update').setAttribute('aria-busy', String(updatingShare));
  $('lan-update-icon').dataset.lucide = updatingShare ? 'loader-circle' : sameProject ? 'refresh-cw' : 'arrow-left-right';
  setText('lan-update-label', t(updatingShare ? '正在更新…' : sameProject ? '更新作品' : '改为分享当前作品'));
  setText('lan-start', t(!share ? '开始分享' : sameProject ? '更新分享网络' : '换网并分享当前作品'));
  const targetHint = share && !sameProject && current() ? ' ' + t('确认后将分享《{title}》。', { title: current().title }) : '';
  setText('lan-network-status', choices.length ?
    t('选择与体验电脑连接的同一网络。') + targetHint :
    t('未检测到可分享的 IPv4 地址，请连接 Wi-Fi 或有线网络后刷新。'));
  const url = share?.url || '';
  if ($('lan-url').value !== url) $('lan-url').value = url;
  if (share) setText('lan-current-network', share.interfaceName + ' · ' + share.address);
  $('lan-unavailable').hidden = !share || available;
  setText('lan-unavailable-text', t(share?.listening ?
    '当前网络已断开。请更换网络，重新生成分享链接。' :
    '分享服务已停止。请通过「更换网络」重新开启。'));
  let status = '';
  if (newer) status = '有新版本，可更新作品。';
  else if (sameProject && workVersion?.status === 'failed') status = '最新构建失败，仍在分享这个版本。';
  setText('lan-status', available ? t(status) : '');
}

document.querySelectorAll('[data-sample]').forEach(button => {
  button.addEventListener('click', () => perform(() => request('sample', {
    template: button.dataset.sample, ...(selectedRoute ? { route: selectedRoute } : {}),
  }), { area: 'work', after: button.parentElement, pending: '正在打开样板预览…' }));
});
document.querySelectorAll('[data-glasses]').forEach(button => {
  button.addEventListener('click', () => perform(() => request('sampleGlasses', {
    template: button.dataset.glasses, ...(selectedRoute ? { route: selectedRoute } : {}),
  }), { area: 'work', after: button.parentElement, pending: '正在准备眼镜试玩…' }));
});
function selectTemplate(template) {
  const name = $('new-name');
  if (name.value === t(defaultTitles[selectedTemplate])) name.value = t(defaultTitles[template]);
  selectedTemplate = template;
  setText('selected-template', t('已选{template}', { template: t(labels[template]) }));
  document.querySelectorAll('[data-select]').forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.select === template));
  });
  renderCreateOptions();
}

function renderCreateOptions() {
  if (!$('templates')) return;
  const legacy = creating && !creating.workParent;
  const parent = creating?.workParent || workParent;
  const title = $('new-name').value.trim();
  $('save-position').hidden = Boolean(legacy);
  $('model').hidden = !legacy;
  $('new-name').disabled = busy || Boolean(creating);
  $('pick-folder').disabled = busy || Boolean(creating);
  $('create').disabled = busy || (!legacy && !parent);
  for (const button of document.querySelectorAll('[data-select]')) button.disabled = busy || Boolean(creating);
  setText('create', t(creating ? '继续创建作品' : '创建作品'));
  const separator = isWindows() ? '\\' : '/';
  const preview = parent && title ? parent.replace(/[\\/]$/, '') + separator + title : parent;
  setText('new-location', preview || t('请选择保存文件夹'));
}

function showNewWork(open) {
  $('templates').hidden = !open;
  $('new-work').setAttribute('aria-expanded', String(open));
  if (!open) {
    workParent = '';
    $('new-error').hidden = true;
    if ($('templates').contains($('work-feedback'))) {
      placeWorkFeedback();
      clearWorkFeedback();
    }
    return;
  }
  $('templates').scrollIntoView({ block: 'nearest' });
  renderCreateOptions();
  if (!creating) request('workFolder').then(({ dir }) => {
    if (!$('templates').hidden && !workParent) {
      workParent = dir;
      renderCreateOptions();
    }
  }, error => {
    if (!$('templates').hidden && !workParent) showError(error, 'new-error');
  });
}

document.querySelectorAll('[data-select]').forEach(button => {
  button.addEventListener('click', () => selectTemplate(button.dataset.select));
});
$('import')?.addEventListener('click', () => perform(async () => {
  const project = await request('import');
  selectedProject = project.id;
  localStorage.setItem('selected-project', project.id);
  showNewWork(false);
}));
$('new-work')?.addEventListener('click', () => showNewWork(true));
$('new-close')?.addEventListener('click', () => {
  showNewWork(false);
  $('new-work').focus();
});
$('templates')?.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !busy) $('new-close').click();
});
$('model')?.addEventListener('click', () => perform(async () => {
  const selection = await request('pickModel');
  selectedRoute = selection.route;
  setText('model', routeLabel(selectedRoute));
}, { area: 'new' }));
$('pick-folder')?.addEventListener('click', () => perform(async () => {
  const selection = await request('pickWorkFolder');
  workParent = selection.dir;
}, { area: 'new', pending: '请选择保存位置…' }));
$('new-name')?.addEventListener('input', () => {
  $('new-error').hidden = true;
  renderCreateOptions();
});
$('new-form')?.addEventListener('submit', event => {
  event.preventDefault();
  const title = $('new-name').value.trim();
  perform(async () => {
    if (!title) throw new Error('请填写作品名称。');
    const legacy = creating && !creating.workParent;
    const project = legacy ?
      await request('create', { template: selectedTemplate, route: selectedRoute, title }) :
      await request('createInFolder', { template: selectedTemplate, title, parent: creating?.workParent || workParent });
    selectedProject = project.id;
    localStorage.setItem('selected-project', project.id);
    $('new-name').value = t(defaultTitles[selectedTemplate]);
    showNewWork(false);
  }, { area: 'new', pending: '正在保存作品…' });
});

function closeWorkDetails() {
  if ($('work-details').contains($('work-feedback'))) {
    placeWorkFeedback();
    clearWorkFeedback();
  }
  $('work-details').hidden = true;
  undoPoint = null;
}

function showWorkDetails(title, visibleSection) {
  closeWorkDetails();
  for (const id of ['work-location', 'details-summary', 'report', 'undo-files', 'undo-actions', 'diagnostics-actions']) {
    $(id).hidden = id !== visibleSection;
  }
  setText('details-title', t(title));
  $('work-details').hidden = false;
  $('work-details').scrollIntoView({ block: 'nearest' });
}

$('copy-work-path')?.addEventListener('click', event => perform(async () => {
  const result = await request('copySelection', { text: $('connect-path').value });
  if (result?.copied !== true) throw new Error('复制结果无法确认，请重新复制作品路径。');
  return { statusMessage: '已复制作品路径。' };
}, { area: 'work', after: event.currentTarget.parentElement, pending: '正在复制…' }));

$('projects').addEventListener('change', () => {
  selectedProject = $('projects').value;
  localStorage.setItem('selected-project', selectedProject);
  closeWorkDetails();
  perform(refresh, { area: 'work' });
});
for (const id of ['details-close', 'undo-cancel']) $(id).addEventListener('click', closeWorkDetails);
$('show-location').addEventListener('click', () => {
  $('more-actions').hidePopover();
  showWorkDetails('作品位置', 'work-location');
});
$('open-work-folder').addEventListener('click', () => perform(
  () => request('openWorkFolder', { projectId: selectedProject }),
  { area: 'work', after: $('work-location'), pending: '正在打开文件夹…' },
));
$('diagnostics').addEventListener('click', () => {
  $('more-actions').hidePopover();
  perform(async () => {
    const { attempt, runtime } = await request('diagnostics', { projectId: selectedProject });
    showWorkDetails('查看问题');
    const diagnostics = [...(attempt?.diagnostics || []), ...(runtime || [])];
    const failed = attempt?.status === 'failed';
    setText('details-summary', t(failed ? attempt.message :
      diagnostics.length ? '预览中记录了问题。' : attempt ? '尚未记录构建或运行问题。' : '尚未构建作品。'));
    $('details-summary').hidden = false;
    if (diagnostics.length) {
      setText('report', diagnostics.map(item => {
        const location = [item.file || item.source, item.line, item.column].filter(Boolean).join(':');
        return [item.occurredAt, item.code || item.kind, location, item.message, item.stack].filter(Boolean).join(' ');
      }).join('\n\n'));
      $('report').hidden = false;
    }
    $('diagnostics-actions').hidden = !failed && !diagnostics.length;
  }, { area: 'work' });
});
$('undo').addEventListener('click', () => {
  $('more-actions').hidePopover();
  perform(async () => {
    const point = await request('undoInfo', { projectId: selectedProject });
    showWorkDetails('撤销最近修改');
    undoPoint = point;
    setText('details-summary', t(point.files.length ? '确认后将恢复以下文件到本轮修改前的版本。' : '本轮没有文件内容变化。'));
    $('details-summary').hidden = false;
    $('undo-files').replaceChildren(...point.files.map(file => {
      const item = document.createElement('li');
      item.textContent = file;
      return item;
    }));
    $('undo-files').hidden = !point.files.length;
    $('undo-actions').hidden = false;
  }, { area: 'work' });
});
$('undo-confirm').addEventListener('click', () => perform(async () => {
  if (!undoPoint) return;
  const result = await request('undo', { projectId: selectedProject, checkpointId: undoPoint.checkpointId });
  closeWorkDetails();
  return { statusMessage: t('已撤销并打开电脑预览 · {version}', { version: shortBuild(result.buildId) }) };
}, { area: 'work', after: $('undo-actions'), pending: '正在撤销修改…' }));
const workActionPending = {
  preview: '正在打开电脑预览…',
  glasses: '正在准备眼镜试玩…',
  chat: '正在打开创作对话…',
  'diagnostics-chat': '正在打开创作对话…',
};
for (const id of ['preview', 'glasses', 'chat', 'diagnostics-chat']) {
  $(id)?.addEventListener('click', () => perform(async () => {
    const action = id === 'diagnostics-chat' ? 'chat' : id;
    const result = await request(action, { projectId: selectedProject });
    if (action === 'preview') return { statusMessage: t('已打开电脑预览 · {version}', { version: shortBuild(result.buildId) }) };
    return result;
  }, { area: 'work', after: id === 'diagnostics-chat' ? $('diagnostics-actions') : undefined, pending: workActionPending[id] }));
}
$('lan-setup')?.addEventListener('change', event => {
  if (event.target.matches('input[name="share-network"]') && !busy) { selectedAddress = event.target.value;renderLan(); }
});
function showNetworkPicker(open, restoreFocus = true) {
  $('lan-setup').hidden = !open;
  for (const id of ['lan-setup-open', 'lan-change-network']) $(id).setAttribute('aria-expanded', String(open));
  if (open) {
    if (lanState?.addressPresent && lanState.current) selectedAddress = lanState.current.address;
    renderLan();
    const selected = $('lan-setup').querySelector('input:checked');
    if (selected && $('lan-other-addresses').contains(selected)) $('lan-other-networks').open = true;
    (selected || $('lan-close-network')).focus();
    $('lan-setup').scrollIntoView({ block: 'nearest' });
  } else if (restoreFocus) {
    $(lanState?.current ? 'lan-change-network' : 'lan-setup-open').focus();
  }
}
for (const id of ['lan-setup-open', 'lan-change-network']) $(id).addEventListener('click', () => showNetworkPicker(true));
for (const id of ['lan-close-network', 'lan-cancel-network']) $(id).addEventListener('click', () => showNetworkPicker(false));
$('lan-setup').addEventListener('keydown', event => { if (event.key === 'Escape') showNetworkPicker(false); });
$('lan-refresh')?.addEventListener('click', () => perform(async () => {
  lanState = await request('lanState');renderLan();
  return { statusMessage: '已刷新网络。' };
}, { area: 'share' }));
function startSharing(address, updating = false) {
  const shareId = lanState?.current?.shareId || null;
  return perform(async () => {
    if (!address) throw new Error('请先选择体验电脑所在的局域网。');
    await request('lanStart', { projectId: selectedProject, address, shareId });
    showNetworkPicker(false, false);
    return { statusMessage: updating ? '分享已更新。请复制新链接发给对方。' : '分享已开启。' };
  }, { area: 'share', pending: '正在准备分享…' });
}
$('lan-start')?.addEventListener('click', () => startSharing(selectedAddress, Boolean(lanState?.current)));
$('lan-update')?.addEventListener('click', async () => {
  updatingShare = true;
  try { await startSharing(lanState?.current?.address, true); }
  finally { updatingShare = false; renderLan(); }
});
$('lan-stop')?.addEventListener('click', () => perform(async () => {
  await request('lanStop', { shareId: lanState?.current?.shareId });
  return { statusMessage: '已停止分享。对方已接收的作品仍可试玩。' };
}, { area: 'share' }));
$('lan-url')?.addEventListener('click', () => $('lan-url').select());
$('connect-path')?.addEventListener('click', () => $('connect-path').select());
const workbench = document.querySelector('main');
const copySelectionButton = $('copy-selection');

function selectedText() {
  const address = $('lan-url');
  if (document.activeElement === address) {
    return { text: address.value.slice(address.selectionStart, address.selectionEnd), isAddress: true };
  }
  const selection = document.getSelection();
  if (selection && !selection.isCollapsed &&
      workbench.contains(selection.anchorNode) && workbench.contains(selection.focusNode)) {
    return { text: selection.toString(), isAddress: false };
  }
  return null;
}

function copySelectedText({ text, isAddress }) {
  const errorId = isAddress ? 'lan-error' : 'error';
  $(errorId).hidden = true;
  if (isAddress && !lanState?.addressPresent) {
    showError(new Error('分享网络已断开，请重新选择网络。'), errorId);
    return;
  }
  setText('status', '');
  request('copySelection', { text }).then(result => {
    if (result?.copied !== true) throw new Error('复制结果无法确认，请重新选择文字后按 Ctrl+C。');
    setText('status', t('已复制选中文字。'));
  }).catch(error => showError(error, errorId));
}

function handleCopy(event) {
  if (!isWindows() || !event.isTrusted) return;
  const selection = selectedText();
  if (!selection?.text) return;
  event.preventDefault();
  if (!event.repeat) copySelectedText(selection);
}

window.addEventListener('keydown', event => {
  if (!event.isTrusted || !event.ctrlKey || event.altKey || event.shiftKey || event.metaKey ||
      event.isComposing || (event.code !== 'KeyC' && event.key.toLowerCase() !== 'c')) return;
  handleCopy(event);
}, { capture: true });
window.addEventListener('copy', handleCopy, { capture: true });

let contextSelection;
workbench.addEventListener('contextmenu', event => {
  if (!isWindows() || !event.isTrusted) return;
  const selection = selectedText();
  if (!selection?.text) return;
  if (selection.isAddress ? event.target !== $('lan-url') : !document.getSelection().containsNode(event.target, true)) return;
  event.preventDefault();
  contextSelection = selection;
  if (!copySelectionButton.matches(':popover-open')) copySelectionButton.showPopover();
  const { width, height } = copySelectionButton.getBoundingClientRect();
  copySelectionButton.style.left = Math.max(8, Math.min(event.clientX, innerWidth - width - 8)) + 'px';
  copySelectionButton.style.top = Math.max(8, Math.min(event.clientY, innerHeight - height - 8)) + 'px';
});
copySelectionButton.addEventListener('click', () => {
  if (!contextSelection) return;
  copySelectedText(contextSelection);
  contextSelection = null;
  copySelectionButton.hidePopover();
});
$('lan-copy')?.addEventListener('click', () => perform(async () => {
  copyState = 'pending';
  renderLan();
  try {
    const result = await request('lanCopy', { shareId: lanState?.current?.shareId });
    if (result?.copied !== true || result.shareId !== lanState?.current?.shareId) throw new Error('复制结果无法确认，请刷新分享状态后重新复制。');
    copyState = 'copied';
  } catch (error) {
    copyState = 'failed';
    throw error;
  }
}, { area: 'share', pending: '' }));

async function boot() {
  try {
    await WebXRLocale.load();
    WebXRLocale.applyPage();
    versionTime = new Intl.DateTimeFormat(WebXRLocale.locale, {
      month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    });
    if ($('new-name')) {
      $('new-name').value = t(defaultTitles[selectedTemplate]);
      setText('selected-template', t('已选{template}', { template: t(labels[selectedTemplate]) }));
    }
    const response = await fetch('/wake');
    if (!response.ok) throw new Error('Cindy 尚未启动此插件，请在插件详情中启用后重新打开。');
    await refresh();
    if ($('templates') && (!current() || projects.some(project => project.creating))) showNewWork(true);
    connected = true;
    if ($('model') && !selectedRoute) {
      const models = await request('models');
      if (!selectedRoute && models.recommended) {
        selectedRoute = models.recommended;
        $('model').textContent = routeLabel(selectedRoute) + (models.label ? ' · ' + models.label : '');
      }
    }
    $('status').textContent = session && !current() ? t('请在当前作品的对话中调用一次工程工具。') : '';
  } catch (error) { showError(error); $('status').textContent = t('连接尚未完成。'); }
}
setInterval(() => {
  if (connected && !busy && !refreshing && !document.hidden) refresh().catch(showError);
}, 5000);
boot();
