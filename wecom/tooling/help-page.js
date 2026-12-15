import { App } from '@modelcontextprotocol/ext-apps';

const el = (id) => document.getElementById(id);
const appName = 'WeCom help';
const abort = new AbortController();
const appOptions = { timeout: 10000, maxTotalTimeout: 10000 };
const toolOptions = { timeout: 30 * 60 * 1000, maxTotalTimeout: 30 * 60 * 1000, signal: abort.signal };
let app;
let locale = 'en';
let record;
let busy = false;
let dirty = false;
const t = (key, values) => wecomText(locale, key, values);

function updateTheme(context) {
  if (context.theme) document.documentElement.style.colorScheme = context.theme;
  for (const [key, value] of Object.entries(context.styles?.variables ?? {})) document.documentElement.style.setProperty(key, value);
  locale = wecomLocale(context.locale);
  document.documentElement.lang = locale;
  for (const node of document.querySelectorAll('[data-i18n]')) node.textContent = t(node.dataset.i18n);
}

function controls() {
  const editing = !!record && record.state === 'draft';
  const ready = editing && !!record.invitationLink && !!record.preview && !dirty;
  el('editor').hidden = !editing;
  el('editor').disabled = busy;
  el('preview').disabled = busy;
  el('copy').hidden = !ready;
  el('copy').disabled = busy;
  el('refresh').disabled = busy;
}

function render(next) {
  const newRequest = next.requestId !== record?.requestId;
  record = next;
  if (newRequest) dirty = false;
  el('form').hidden = false;
  el('topic').textContent = record.title;
  el('context').textContent = record.summary;
  const editing = record.state === 'draft';
  el('stage').textContent = !editing ? '' : !record.invitationLink ? t('noInvitation') : t('manualHint');
  el('note').value = record.note;
  el('preview-box').hidden = !record.preview || (editing && dirty);
  el('manual-scope').hidden = !record.invitationLink || record.state !== 'draft';
  el('preview-text').value = record.preview?.body ?? '';
  el('status').textContent = '';
  controls();
}

async function call(name, data = {}) {
  const result = await app.callServerTool({ name, arguments: { requestId: record.requestId, ...data } }, toolOptions);
  if (result.isError) throw new Error(t(result.structuredContent?.errorCode) ?? t('genericFailure'));
  if (!result._meta?.form) throw new Error(t('helpNotReady'));
  return result;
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

el('note').addEventListener('input', () => {
  dirty = true;
  el('preview-box').hidden = true;
  controls();
});
el('preview').addEventListener('click', () => action(async () => {
  const result = await call('help_review', { note: el('note').value, cardTitle: t('cardTitle') });
  dirty = false;
  render(result._meta.form);
}));
el('refresh').addEventListener('click', () => action(async () => {
  const result = await call('help_read_form');
  dirty = false;
  render(result._meta.form);
}));
el('copy').addEventListener('click', async () => {
  const field = el('preview-text');
  try {
    await navigator.clipboard.writeText(field.value);
    el('status').textContent = t('copied');
  } catch {
    field.focus();
    field.select();
    const copied = document.execCommand('copy');
    el('status').textContent = t(copied ? 'copied' : 'copyFailed');
  }
});

async function connectHelp() {
  el('reconnect').hidden = true;
  el('stage').textContent = t('wait');
  if (app) {
    const prior = app;
    app = undefined;
    try { await prior.close(); } catch { /* Already closed. */ }
  }
  const instance = new App({ name: appName, version: '1.0.0' }, {}, { autoResize: true });
  app = instance;
  instance.onhostcontextchanged = () => {
    const previousLocale = locale;
    updateTheme(instance.getHostContext() ?? {});
    if (record && locale !== previousLocale) {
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
