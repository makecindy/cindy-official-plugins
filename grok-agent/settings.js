async function showStatus() {
  let zh = false;
  try {
    const reply = await fetch('/app-context');
    const context = reply.ok ? (await reply.json()).context : null;
    zh = (context?.uiLocale || context?.locale) === 'zh-CN';
  } catch { /* Use English until the host supplies a locale. */ }
  const node = document.getElementById('status');
  node.textContent = zh ? '正在检查 Grok CLI…' : 'Checking Grok CLI…';
  document.querySelector('main p:last-child').textContent = zh
    ? '在这台电脑安装 Grok CLI 并运行 grok login，然后在本地任务的引擎列表中选择 Grok。'
    : 'Install Grok CLI on this computer, run grok login, then select Grok in the local task engine list.';
  try {
    const response = await cindy.node.request({ method: 'harness/status', timeoutMs: 13000 });
    if (response?.result?.available) {
      node.textContent = response.result.models.map(model => model.name).join(' · ');
      return;
    }
  } catch { /* Show the setup instructions below. */ }
  node.textContent = zh ? 'Grok 原生引擎未就绪。' : 'The native Grok engine is unavailable.';
}
showStatus();
