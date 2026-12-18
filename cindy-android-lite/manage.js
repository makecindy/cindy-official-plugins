'use strict';

const text = {
  en: {
    browser: 'Open in', system: 'Default browser', preview: 'Cindy sidebar', upgrade: 'Set up 8 CPUs',
    title: 'Lightweight Android', intro: 'Browser-based Android 17 · 2 GB RAM · arm64 APKs. Keep the viewer tab open. Only one device can run at a time.',
    refresh: 'Refresh', runtime: 'Set up Android', licenses: 'Packages and licenses', agree: 'I accept the licenses above.',
    install: 'Download and set up', clear: 'Clear runtime cache', devices: 'Devices', create: 'Create device',
    name: 'Device name (optional)', empty: 'Create your first device to start testing.', boot: 'Start', open: 'Open viewer',
    shutdown: 'Shut down', Booted: 'Running', Booting: 'Starting or awaiting viewer', Shutdown: 'Off',
    warning: 'You will need to download the runtime again. Device records and screenshots will be kept.', cancel: 'Cancel',
    partial: 'Open a chat, then reopen the viewer. The device may already have started.',
    failed: 'Unable to confirm the result. Refresh to check the current state.', working: 'Checking…',
    download: 'Download', ready: 'Runtime ready', downloading: 'Setting up Android…',
  },
  'zh-CN': {
    browser: '打开方式', system: '默认浏览器', preview: 'Cindy 侧栏', upgrade: '下载 8 核快照',
    title: '轻量安卓模拟器', intro: '在浏览器中运行 Android 17，内存 2 GB，支持 arm64 APK。使用时请保留画面页签，一次只能运行一台设备。',
    refresh: '刷新', runtime: '准备安卓运行环境', licenses: '查看下载内容和开源许可', agree: '我已阅读并接受以上许可。',
    install: '下载并安装', clear: '清除运行环境缓存', devices: '设备', create: '创建设备', name: '设备名称（可选）',
    empty: '创建第一台设备，开始测试安卓应用。', boot: '启动', open: '打开画面', shutdown: '关机',
    Booted: '运行中', Booting: '正在启动或等待打开画面', Shutdown: '已关机',
    warning: '下次使用需重新下载运行环境，设备记录和截图会保留。', cancel: '取消',
    partial: '设备可能已启动。请先打开一个对话，再点「打开画面」。',
    failed: '暂时无法确认操作结果，请刷新查看当前状态。', working: '正在检查…',
    download: '需要下载', ready: '运行环境已就绪', downloading: '正在准备安卓运行环境…',
  },
};
let T = text.en;
const $ = id => document.getElementById(id);
const channel = new BroadcastChannel('cindy-android-lite');
const pending = new Map();
async function rpc(action, params = {}) {
  const wake = await fetch('/wake', { signal: AbortSignal.timeout(15000) });
  if (!wake.ok) throw new Error(T.failed);
  const id = crypto.randomUUID();
  const result = await new Promise((resolve, reject) => {
    const probe = () => channel.postMessage({ type: 'ping', id });
    const retry = setInterval(probe, 500);
    const timer = setTimeout(() => {
      clearInterval(retry);
      pending.delete(id);
      reject(new Error(T.failed));
    }, 125000);
    pending.set(id, { resolve, retry, timer, request: { type: 'request', id, action, ...params } });
    probe();
  });
  if (!result?.ok) throw new Error(result?.message || T.failed);
  return result;
}
channel.onmessage = ({ data }) => {
  const call = pending.get(data?.id);
  if (!call) return;
  if (data.type === 'ready' && call.request) {
    clearInterval(call.retry);
    channel.postMessage(call.request);
    call.request = null;
  } else if (data.type === 'response') {
    clearInterval(call.retry);
    clearTimeout(call.timer);
    pending.delete(data.id);
    call.resolve(data.result);
  }
};

let planId;
let busy = false;
let poll;
function showDevice(device) {
  const row = document.createElement('div');
  row.className = 'device';
  const label = document.createElement('div');
  label.textContent = device.name;
  const state = document.createElement('small');
  state.textContent = T[device.state] || device.state;
  label.append(state);
  row.append(label);
  const actions = device.state === 'Shutdown' ? ['boot'] : ['open', 'shutdown'];
  for (const action of actions) {
    const button = document.createElement('button');
    button.textContent = T[action];
    button.onclick = () => run(action, { udid: device.udid, browser: $('browser').value });
    row.append(button);
  }
  $('list').append(row);
}

async function refresh(upgrade = false) {
  const status = await rpc('status');
  const running = status.state === 'running';
  $('progress').hidden = !running;
  $('setup').hidden = (status.ready && !upgrade) || running;
  $('phones').hidden = !status.ready || running || upgrade;
  $('storage').hidden = running || (!status.cachedBytes && !status.ready && status.state !== 'failed');
  $('confirm').hidden = true;
  $('clear').hidden = false;
  if (running) {
    $('message').textContent = T.downloading + ' ' + (status.package || '');
    if (status.total) {
      $('progress').max = status.total;
      $('progress').value = status.bytes;
    } else $('progress').removeAttribute('value');
    poll = setTimeout(() => run(), 1200);
    return;
  }
  if (!status.ready || upgrade) {
    const plan = await rpc('plan', { cpus: upgrade ? 8 : status.cpus });
    planId = plan.id;
    $('accept').checked = false;
    $('size').textContent = T.download + ' ' + (plan.bytes / 1e9).toFixed(2) + ' GB · wasmdroid ' + plan.tag + ' · ' + plan.cpus + ' CPU';
    $('notices').textContent = [plan.source, ...plan.packages.map(p => p.name), ...plan.licenses.map(l => l.text)].join('\n\n');
    $('message').textContent = status.state === 'failed' ? status.message : '';
    return;
  }
  $('message').textContent = T.ready + ' · ' + status.cpus + ' CPU';
  const { devices } = await rpc('devices');
  $('upgrade').hidden = status.cores < 8 || status.available.includes(8) || devices.some(d => d.state !== 'Shutdown');
  $('list').replaceChildren();
  if (!devices.length) $('list').textContent = T.empty;
  for (const device of devices) showDevice(device);
  if (devices.some(d => d.state === 'Booting')) poll = setTimeout(() => run(), 3500);
}

async function run(action, params) {
  if (busy) return;
  busy = true;
  clearTimeout(poll);
  document.querySelectorAll('button').forEach(button => { button.disabled = true; });
  try {
    const result = action && action !== 'upgrade' && await rpc(action, params);
    if (action === 'create') $('name').value = '';
    await refresh(action === 'upgrade');
    if (result?.outcome === 'partial') $('message').textContent = T.partial;
  } catch (error) {
    $('message').textContent = error.message || T.failed;
  } finally {
    busy = false;
    document.querySelectorAll('button').forEach(button => { button.disabled = false; });
    $('install').disabled = !$('accept').checked;
  }
}

async function init() {
  try {
    const { context } = await (await fetch('/app-context')).json();
    if (context?.locale === 'zh-CN') T = text['zh-CN'];
  } catch {}
  document.documentElement.lang = T === text.en ? 'en' : 'zh-CN';
  document.title = T.title;
  document.querySelectorAll('[data-label]').forEach(el => { el.textContent = T[el.dataset.label]; });
  $('name').placeholder = T.name;
  $('name').setAttribute('aria-label', T.name);
  $('message').textContent = T.working;
  $('upgrade').onclick = () => run('upgrade');
  $('refresh').onclick = () => run();
  $('accept').onchange = () => { $('install').disabled = busy || !$('accept').checked; };
  $('install').onclick = () => run('install', { planId, acceptLicenses: $('accept').checked });
  $('clear').onclick = () => { $('confirm').hidden = false; $('clear').hidden = true; };
  $('cancel').onclick = () => { $('confirm').hidden = true; $('clear').hidden = false; };
  $('remove').onclick = () => run('clear');
  $('create').onsubmit = event => {
    event.preventDefault();
    run('create', { name: $('name').value.trim() });
  };
  await run();
}
init();
