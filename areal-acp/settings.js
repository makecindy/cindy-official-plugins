'use strict';

(async () => {
  const copy = {
    en: ['Check again', 'Checking…', 'Choose AReaL Harness next to an OpenAI Chat Completions model in Cindy.', 'Cindy could not refresh the plugin status.'],
    'zh-CN': ['重新检测', '正在检测…', '在 Cindy 的 OpenAI Chat Completions 模型旁选择 AReaL Harness。', 'Cindy 无法更新插件状态。'],
    ja: ['再確認', '確認中…', 'Cindy の OpenAI Chat Completions モデルの横で AReaL Harness を選択します。', 'プラグインの状態を更新できませんでした。'],
    ko: ['다시 확인', '확인 중…', 'Cindy에서 OpenAI Chat Completions 모델 옆의 AReaL Harness를 선택하세요.', '플러그인 상태를 업데이트하지 못했습니다.'],
  };
  const context = (await cindy.request({ kind: 'app-context' }).catch(() => null))?.context;
  const locale = context?.uiLocale || context?.locale;
  document.documentElement.lang = copy[locale] ? locale : 'en';
  const [label, checking, help, failed] = copy[locale] || copy.en;
  const button = document.querySelector('button');
  const status = document.querySelector('[role=status]');
  const channel = new BroadcastChannel('areal-acp-status');
  let timer;
  function render(entry) {
    clearTimeout(timer);
    button.disabled = false;
    status.textContent = entry.available ? 'AReaL CLI ' + entry.version : entry.message || failed;
    document.querySelector('#guide').textContent = entry.available ? help : '';
    document.querySelector('#install').hidden = !['missing', 'invalid'].includes(entry.reason);
  }
  channel.onmessage = event => {
    if (event.data && typeof event.data === 'object') render(event.data);
  };
  button.textContent = label;
  button.onclick = () => {
    button.disabled = true;
    status.textContent = checking;
    timer = setTimeout(() => render({}), 12000);
    channel.postMessage('refresh');
  };
  button.onclick();
})();
