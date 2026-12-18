'use strict';

const element = id => document.getElementById(id);
const channel = new BroadcastChannel('cindy-hooks');
const pathInput = element('path');
const intervalInput = element('interval');
let dirtySettings = false;
let pendingAction = null;
let saveTimeout;
let lastSeen = 0;
let lastWake = 0;
let closed = false;
let language = 'en';
let localeRevision = 0;
let lastView;
let feedbackKey = '';
const t = (key, values) => HookPanelI18n.format(language, key, values);

function feedback(key) {
  feedbackKey = key;
  text('feedback', key ? t(key) : '');
}

async function refreshLanguage() {
  const revision = ++localeRevision;
  let context;
  try {
    const response = await fetch('/app-context');
    if (response.ok) context = (await response.json()).context;
  } catch { /* The English fallback also works when the host is unavailable. */ }
  if (closed || localeRevision !== revision) return;
  language = HookPanelI18n.locale(context);
  document.documentElement.lang = language;
  for (const node of document.querySelectorAll('[data-i18n]')) node.textContent = t(node.dataset.i18n);
  if (lastView) render(lastView);
  feedback(feedbackKey);
}

function text(id, value) {
  const node = element(id);
  if (node.textContent !== value) node.textContent = value;
}

function post(type, fields = {}) {
  if (!closed) channel.postMessage({ type, ...fields });
}

async function wake() {
  lastWake = Date.now();
  try {
    const response = await fetch('/wake');
    if (response.ok) post('read');
    else text('status', t('unavailable'));
  } catch {
    text('status', t('retrying'));
  }
}

function reason(code) {
  return t(code || 'UNKNOWN_ERROR');
}

function render(view) {
  lastView = view;
  const selected = view.selectionStatus === 'selected';
  const unknown = view.selectionStatus === 'stale' ? t('stale') : t('awaitingSelection');
  text('current', selected ? view.selectedLabel || view.selected : unknown);
  text('state', selected ? t(view.state || 'unknown') : '');
  pathInput.disabled = intervalInput.disabled = !!pendingAction;
  element('browse').disabled = element('reload').disabled = element('save').disabled = !!pendingAction;
  const file = view.fileStatus;
  if (file) {
    const builtin = file.source === 'builtin' && file.ok;
    text('resolved-path', file.configPath || view.configPath || t('pathUnknown'));
    text('config-source', builtin ? t('builtin') : file.source === 'default' ? t('default') :
      file.source === 'custom' ? t('custom') : t('unknownSource'));
    text('file-health', builtin ? t('builtinStatus') :
      file.ok ? t('fileOK') : file.readable ? t('readableError', { detail: reason(file.code) }) : reason(file.code));
    pathInput.placeholder = file.defaultPath || '~/.cindy-hooks/hooks.json';
    text('path-hint', t('pathHint', { defaultPath: pathInput.placeholder }));
  }
  if (!dirtySettings) {
    pathInput.value = view.configPath || '';
    intervalInput.value = String(view.interval || 15);
  }
  text('status', t(view.samplingMessage?.key || 'discovering', view.samplingMessage?.values));
  text('events', t(view.lastEventName ? 'eventCountsLatest' : 'eventCounts', {
    received: view.observed, event: view.lastEventName, dropped: view.droppedObservations, missed: view.hostMissed
  }));
  const observationOnly = view.counterStatus?.source === 'observation-only';
  text('reload', t(observationOnly ? 'confirmRecovery' : 'reload'));
  if (observationOnly) {
    text('delivery', t('deliveryPaused', { reason: view.counterStatus.error }));
    return;
  }
  const delivery = t(view.deliveryMessage?.key || 'awaitingDelivery', view.deliveryMessage?.values);
  const missingHistory = view.counterStatus?.warning === 'UNOBSERVED_CUSTOM_COUNTERS' &&
    ['custom', 'default'].includes(view.fileStatus?.source);
  text('delivery', missingHistory ? delivery + ' ' + t('customCounterHistory') : delivery);
}

function requestSetting(type, fields = {}) {
  const requestId = String(Date.now()) + '-' + Math.random().toString(36).slice(2);
  pendingAction = { requestId, type };
  pathInput.disabled = intervalInput.disabled = true;
  element('browse').disabled = element('save').disabled = element('reload').disabled = true;
  clearTimeout(saveTimeout);
  saveTimeout = setTimeout(() => {
    pendingAction = null;
    feedback('pendingTimeout');
    post('read');
  }, type === 'pick-directory' ? 300000 : 30000);
  post(type, { ...fields, requestId });
}

channel.addEventListener('message', ({data}) => {
  if (data?.type === 'language-changed') { void refreshLanguage(); return; }
  if (data?.type === 'view') { lastSeen = Date.now(); return render(data); }
  if (!pendingAction || data?.type !== 'setting-result' || data.requestId !== pendingAction.requestId) return;
  const { type } = pendingAction;
  pendingAction = null;
  clearTimeout(saveTimeout);
  if (!data.ok) feedback(data.code === 'CANCELLED' ? '' : data.code || 'UNKNOWN_ERROR');
  else if (type === 'pick-directory') {
    pathInput.value = data.picked;
    dirtySettings = true;
    feedback('picked');
  } else {
    if (type === 'configure') dirtySettings = false;
    feedback(type === 'reload' ? 'reloaded' : 'saved');
  }
  post('read');
});
element('browse').addEventListener('click', () => requestSetting('pick-directory', { locale: language }));
element('reload').addEventListener('click', () => {
  const confirmRestoredState = lastView?.counterStatus?.source === 'observation-only' &&
    element('reload').textContent === t('confirmRecovery');
  requestSetting('reload', { confirmRestoredState });
});
element('refresh').addEventListener('click', () => {
  if (Date.now() - lastSeen > 12000) void wake();
  else post('refresh');
});
element('settings').addEventListener('input', () => {
  dirtySettings = true;
  if (pendingAction) return;
  pathInput.setCustomValidity('');
  feedback('');
});
element('settings').addEventListener('submit', event => {
  event.preventDefault();
  const configPath = pathInput.value.trim();
  const interval = intervalInput.valueAsNumber;
  if (!Number.isInteger(interval) || interval < 5 || interval > 120) {
    intervalInput.reportValidity();
    return;
  }
  feedback('saving');
  requestSetting('configure', { configPath, interval });
});

void refreshLanguage().then(wake);
const heartbeat = setInterval(() => {
  const now = Date.now();
  if (now - lastSeen > 12000 && now - lastWake > 12000) {
    text('status', t('reconnecting'));
    void wake();
  } else {
    post('read');
  }
}, 3000);
window.addEventListener('pagehide', () => {
  closed = true;
  clearInterval(heartbeat);
  clearTimeout(saveTimeout);
  channel.close();
}, { once: true });
