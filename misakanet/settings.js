// Settings for the MisakaNet plugin. Same origin as the plugin, so the shared config is the
// host-owned `/kv` object: read once on load, whole-object PUT on save. No external requests.
const DEFAULTS = {
  injectHook: true,
  injectTokenBudget: 1200,
  unattendedDrafts: true,
  draftAutoSubmit: false,
};

const $ = (id) => document.getElementById(id);

function normalizeBudget(value) {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? Math.min(20000, Math.max(100, Math.floor(num))) : DEFAULTS.injectTokenBudget;
}

function applyConfig(config) {
  const merged = Object.assign({}, DEFAULTS, config || {});
  $('injectHook').checked = merged.injectHook !== false;
  $('injectTokenBudget').value = String(normalizeBudget(merged.injectTokenBudget));
  $('unattendedDrafts').checked = merged.unattendedDrafts !== false;
  $('draftAutoSubmit').checked = merged.draftAutoSubmit === true;
}

function readForm() {
  return {
    injectHook: $('injectHook').checked,
    injectTokenBudget: normalizeBudget($('injectTokenBudget').value),
    unattendedDrafts: $('unattendedDrafts').checked,
    draftAutoSubmit: $('draftAutoSubmit').checked,
  };
}

async function load() {
  try {
    const response = await fetch('/kv');
    applyConfig(await response.json());
  } catch (error) {
    applyConfig({});
    $('status').textContent = '读取设置失败，已使用默认值';
  }
}

async function save() {
  const status = $('status');
  try {
    const response = await fetch('/kv', { method: 'PUT', body: JSON.stringify(readForm()) });
    if (response.status !== 204) throw new Error('HTTP ' + response.status);
    status.textContent = '已保存';
    try {
      new BroadcastChannel('misakanet').postMessage({ type: 'settings-changed', config: readForm() });
    } catch (error) {
      /* 老宿主没有 BroadcastChannel：下次唤醒时自然生效 */
    }
  } catch (error) {
    status.textContent = '保存失败：' + (error && error.message ? error.message : '未知原因');
  }
}

$('save').onclick = save;
void load();
