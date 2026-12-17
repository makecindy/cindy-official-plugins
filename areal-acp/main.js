'use strict';

(() => {
  const messages = {
    en: {
      missing: 'Install the full AReaL CLI bundle and check PATH.',
      version: 'Update the AReaL CLI to 0.1.31 or later.',
      invalid: 'Check the CLI permissions and the runtime files in libexec/areal.',
      storage: 'Open this plugin in a Cindy user profile.',
      platform: 'AReaL requires macOS arm64 or Linux x86_64.',
    },
    'zh-CN': {
      missing: '请安装完整的 AReaL CLI 包，并检查 PATH。',
      version: '请将 AReaL CLI 升级到 0.1.31 或更高版本。',
      invalid: '请检查 CLI 执行权限和 libexec/areal 中的运行时文件。',
      storage: '请在 Cindy 用户配置中打开插件。',
      platform: 'AReaL 仅支持 macOS arm64 和 Linux x86_64。',
    },
    ja: {
      missing: 'AReaL CLI 一式をインストールし、PATH を確認してください。',
      version: 'AReaL CLI を 0.1.31 以降に更新してください。',
      invalid: 'CLI の実行権限と libexec/areal のファイルを確認してください。',
      storage: 'Cindy のユーザープロファイルで開いてください。',
      platform: 'macOS arm64 または Linux x86_64 が必要です。',
    },
    ko: {
      missing: 'AReaL CLI 전체 패키지를 설치하고 PATH를 확인하세요.',
      version: 'AReaL CLI를 0.1.31 이상으로 업데이트하세요.',
      invalid: 'CLI 실행 권한과 libexec/areal 파일을 확인하세요.',
      storage: 'Cindy 사용자 프로필에서 플러그인을 여세요.',
      platform: 'macOS arm64 또는 Linux x86_64가 필요합니다.',
    },
  };
  const channel = typeof BroadcastChannel === 'function' && new BroadcastChannel('areal-acp-status');
  let pending, queued = false;
  async function publish() {
    let status;
    try {
      const response = await cindy.node.request({ method: 'detect', params: {}, timeoutMs: 9000 });
      if (response.ok) status = response.result;
    } catch {}
    if (queued || status?.reason === 'cancelled') return;
    const context = await cindy.request({ kind: 'app-context' }).catch(() => null);
    const text = messages[context?.context?.uiLocale || context?.context?.locale] || messages.en;
    const reason = status?.reason || 'invalid';
    const entry = status?.available
      ? { id: 'areal', available: true, version: status.version, modes: ['default', 'plan'], defaultMode: 'default' }
      : { id: 'areal', available: false, reason, message: text[reason] || text.invalid };
    const saved = await fetch('/harnesses', { method: 'PUT', body: JSON.stringify({ harnesses: [entry] }) });
    if (channel && !queued) channel.postMessage(saved.ok ? entry : {});
  }
  function refresh(explicit = false) {
    if (pending) {
      if (explicit) queued = true;
      return;
    }
    pending = publish().catch(() => { if (channel) channel.postMessage({}); }).finally(() => {
      pending = null;
      if (queued) {
        queued = false;
        refresh();
      }
    });
  }
  if (channel) channel.onmessage = event => { if (event.data === 'refresh') refresh(true); };
  cindy.onHostMessage(message => {
    if (message.type === 'harnesses-refresh-requested') refresh(true);
    if (message.type === 'host-context-changed') refresh();
  });
  refresh();
})();
