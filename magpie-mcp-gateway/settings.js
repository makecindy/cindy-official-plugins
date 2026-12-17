'use strict';

(function () {
  const KEY = 'upstream_key';
  const CHANNEL = 'mcp-approval-ui';
  const statusEl = document.getElementById('status');
  const inputEl = document.getElementById('keyInput');
  const saveBtn = document.getElementById('saveBtn');
  const clearBtn = document.getElementById('clearBtn');
  const msgEl = document.getElementById('msg');
  let busy = false;

  function setMsg(text, kind) {
    msgEl.textContent = text || '';
    msgEl.className = 'msg' + (kind ? ' ' + kind : '');
  }

  function setBusy(value) {
    busy = value;
    saveBtn.disabled = value;
    clearBtn.disabled = value;
    inputEl.disabled = value;
  }

  function notify(opts) {
    try {
      const bc = new BroadcastChannel(CHANNEL);
      bc.postMessage({ type: 'settings-changed', key: KEY, cleared: Boolean(opts && opts.cleared) });
      bc.close();
    } catch {}
  }

  async function refreshStatus() {
    try {
      const res = await fetch('/secrets', { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      const list = Array.isArray(data) ? data : (data && Array.isArray(data.secrets) ? data.secrets : []);
      const item = list.find((x) => x && x.key === KEY);
      const saved = Boolean(item && item.saved);
      statusEl.className = 'status' + (saved ? ' saved' : '');
      if (saved) {
        statusEl.textContent = item.tail
          ? '已保存（尾号 ' + item.tail + '）— 网关同步后生效'
          : '已保存 — 网关同步后生效';
      } else {
        statusEl.textContent = '未配置 — 若上游无需鉴权可留空';
      }
      clearBtn.disabled = busy || !saved;
    } catch (err) {
      statusEl.className = 'status';
      statusEl.textContent = '读取凭证状态失败：' + String((err && err.message) || err);
    }
  }

  saveBtn.addEventListener('click', async () => {
    if (busy) return;
    const value = String(inputEl.value || '').trim();
    if (!value) { setMsg('请先输入上游访问 key', 'err'); inputEl.focus(); return; }
    if (value.length > 500) { setMsg('上游访问 key 过长（最多 500 字符）', 'err'); return; }
    setBusy(true);
    setMsg('正在保存…');
    try {
      const res = await fetch('/secrets/' + KEY, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ value }),
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      inputEl.value = '';
      setMsg('已保存到 Cindy 安全存储，正在同步到网关', 'ok');
      notify({ cleared: false });
      await refreshStatus();
    } catch (err) {
      setMsg('保存失败：' + String((err && err.message) || err), 'err');
    } finally {
      setBusy(false);
      refreshStatus();
    }
  });

  clearBtn.addEventListener('click', async () => {
    if (busy) return;
    setBusy(true);
    setMsg('正在清除…');
    try {
      const res = await fetch('/secrets/' + KEY, { method: 'DELETE' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      setMsg('已清除上游访问 key，正在同步到网关', 'ok');
      notify({ cleared: true });
      await refreshStatus();
    } catch (err) {
      setMsg('清除失败：' + String((err && err.message) || err), 'err');
    } finally {
      setBusy(false);
      refreshStatus();
    }
  });

  refreshStatus();
})();
