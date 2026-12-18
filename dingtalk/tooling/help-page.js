import { App } from '@modelcontextprotocol/ext-apps';

const el = (id) => document.getElementById(id);
const abort = new AbortController();
const appOptions = { timeout: 10000, maxTotalTimeout: 10000 };
const toolOptions = { timeout: 30 * 60 * 1000, maxTotalTimeout: 30 * 60 * 1000, signal: abort.signal };
let app;
let locale = 'en';
let record;
let selection = '';
let busy = false;
let dirty = false;
const t = (key, values) => dtText(locale, key, values);

function updateTheme(context) {
  if (context.theme) document.documentElement.style.colorScheme = context.theme;
  for (const [key, value] of Object.entries(context.styles?.variables ?? {})) document.documentElement.style.setProperty(key, value);
  locale = dtLocale(context.locale);
  document.documentElement.lang = locale;
  for (const node of document.querySelectorAll('[data-i18n]')) node.textContent = t(node.dataset.i18n);
  el('query').placeholder = t('searchPlaceholder');
}

function controls() {
  const editing = !!record && record.state === 'draft';
  const ready = editing && record.invitationReady && !!record.preview && !!record.reviewToken && !dirty;
  el('editor').hidden = !editing;
  el('editor').disabled = busy;
  el('send').hidden = !ready;
  el('send').disabled = busy || !el('ack').checked;
  el('ack-row').hidden = !(ready || record?.canRetry);
  el('retry').hidden = !record?.canRetry;
  el('retry').disabled = busy || !el('ack').checked;
  el('refresh').disabled = busy;
}

function renderResults() {
  const list = el('results');
  list.textContent = '';
  const items = record.search?.items ?? [];
  if (record.search && !items.length) {
    const empty = document.createElement('li');
    empty.className = 'muted';
    empty.textContent = t('noResults');
    list.append(empty);
  }
  for (const item of items) {
    const li = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-pressed', String(item.token === selection));
    button.textContent = item.detail ? item.name + ' · ' + item.detail : item.name;
    button.addEventListener('click', () => {
      selection = item.token;
      dirty = true;
      el('selected').textContent = t('selected', { name: item.name });
      el('preview-box').hidden = true;
      renderResults();
      controls();
    });
    li.append(button);
    list.append(li);
  }
}

function render(next) {
  const sameRequest = next.requestId === record?.requestId;
  if (!sameRequest) { dirty = false; selection = ''; }
  record = next;
  el('form').hidden = false;
  el('topic').textContent = record.title;
  el('context').textContent = record.summary;
  const stage = record.state === 'sent' ? t('sent') : record.state === 'unknown' ? t('unknownState')
    : record.state === 'resolved' ? t('resolved') : !record.invitationReady ? t('noInvitation') : '';
  el('stage').textContent = stage;
  // A search or refresh of the same draft keeps the note the user is still typing.
  if (!(sameRequest && dirty)) el('note').value = record.note;
  if (!el('query').value && record.recipientQuery) el('query').value = record.recipientQuery;
  if (record.search) el('kind').value = record.search.kind;
  el('selected').textContent = record.recipient ? t('selected', { name: record.recipient.name }) : '';
  renderResults();
  el('preview-box').hidden = !record.preview || (record.state === 'draft' && dirty);
  el('preview-text').textContent = record.preview ? record.preview.title + '\n\n' + record.preview.text : '';
  el('share-notice').textContent = record.shareNotice;
  el('status').textContent = record.error?.message ?? '';
  controls();
}

async function call(name, data = {}) {
  const result = await app.callServerTool({ name, arguments: { requestId: record.requestId, ...data } }, toolOptions);
  if (result.isError) throw new Error(t(result.structuredContent?.errorCode) ?? result.content?.[0]?.text ?? t('genericFailure'));
  if (!result._meta?.form) throw new Error(t('helpNotReady'));
  return result._meta.form;
}

async function action(work) {
  if (busy || !record || abort.signal.aborted) return;
  busy = true;
  controls();
  el('status').textContent = t('working');
  try { await work(); }
  catch (error) { if (!abort.signal.aborted) el('status').textContent = error.message; }
  finally {
    busy = false;
    if (!abort.signal.aborted) controls();
  }
}

el('note').addEventListener('input', () => { dirty = true; el('preview-box').hidden = true; controls(); });
el('ack').addEventListener('change', controls);
el('search').addEventListener('click', () => action(async () => {
  const form = await call('help_search_people', { query: el('query').value, kind: el('kind').value });
  selection = '';
  render(form);
}));
el('query').addEventListener('keydown', (event) => { if (event.key === 'Enter') el('search').click(); });
el('preview').addEventListener('click', () => action(async () => {
  const form = await call('help_review', { note: el('note').value, ...(selection ? { selectionToken: selection } : {}) });
  dirty = false;
  selection = '';
  el('ack').checked = false;
  render(form);
}));
el('send').addEventListener('click', () => action(async () => {
  render(await call('help_send', { reviewToken: record.reviewToken, shareAcknowledged: el('ack').checked }));
}));
el('retry').addEventListener('click', () => action(async () => {
  render(await call('help_send', { reviewToken: record.reviewToken, shareAcknowledged: el('ack').checked, retrySameRequest: true }));
}));
el('refresh').addEventListener('click', () => action(async () => {
  dirty = false;
  render(await call('help_read_form'));
}));

async function connectHelp() {
  el('reconnect').hidden = true;
  el('stage').textContent = t('wait');
  if (app) {
    const prior = app;
    app = undefined;
    try { await prior.close(); } catch { /* Already closed. */ }
  }
  const instance = new App({ name: 'DingTalk help', version: '1.0.0' }, {}, { autoResize: true });
  app = instance;
  instance.onhostcontextchanged = () => {
    const previous = locale;
    updateTheme(instance.getHostContext() ?? {});
    if (record && locale !== previous) {
      const note = el('note').value;
      render(record);
      el('note').value = note;
    }
  };
  instance.ontoolresult = (result) => {
    if (result._meta?.form) render(result._meta.form);
    else el('stage').textContent = t(result.structuredContent?.errorCode) ?? t('helpNotReady');
  };
  instance.onteardown = async () => {
    if (app === instance) abort.abort();
    return {};
  };
  try {
    await instance.connect(undefined, appOptions);
    updateTheme(instance.getHostContext() ?? {});
    if (record) render(record);
  } catch {
    el('stage').textContent = t('helpNotReady');
    el('reconnect').hidden = false;
  }
}

el('reconnect').addEventListener('click', () => void connectHelp());
updateTheme({});
await connectHelp();
