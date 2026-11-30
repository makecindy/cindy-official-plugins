let running = false;
let refreshRequested = false;
async function refresh() {
  refreshRequested = true;
  if (running) return;
  running = true;
  try {
    while (refreshRequested) {
      refreshRequested = false;
      let status;
      try {
        const reply = await cindy.node.request({ method: 'harness/status', timeoutMs: 13000 });
        if (reply?.ok) status = reply.result;
      } catch { /* Publish an unavailable status when the worker cannot respond. */ }
      status ??= { id: 'grok', available: false, reason: 'probe-failed', message: 'Grok CLI did not respond.' };
      const saved = await fetch('/harnesses', {
        method: 'PUT', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ harnesses: [status] }),
      });
      if (!saved.ok) throw new Error('Could not publish Grok status.');
    }
  } catch { console.warn('Could not publish Grok status.'); }
  finally { running = false; if (refreshRequested) refresh(); }
}
cindy.onHostMessage(message => {
  if (message?.type === 'harnesses-refresh-requested') refresh();
});
refresh();
