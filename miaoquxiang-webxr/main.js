'use strict';

// Miaoquxiang WebXR Studio — Cindy Plugin Thin Adapter (v0.9 CLI-First)
(() => {
  const WRITE_MANAGE_ACTIONS = new Set(['checkpoint', 'seal', 'undo']);
  const WRITE_DELIVER_ACTIONS = new Set(['export', 'glasses', 'lan_start', 'community_check']);

  function readSessionContext(rawArgs) {
    const sc = rawArgs && typeof rawArgs.session_context === 'object' ? rawArgs.session_context : null;
    const sessionId = typeof sc?.session_id === 'string' ? sc.session_id : '';
    // Fail closed: only forward workdir to the local Node worker when host proves it is local.
    const workdir = sc?.workdir_is_local === true && typeof sc.workdir === 'string' ? sc.workdir : '';
    const readOnly = sc ? sc.workdir_is_read_only !== false : false;
    return { workdir, sessionId, readOnly };
  }

  function joinRelativeWorkdir(base, rel) {
    if (!base) {
      throw Object.assign(new Error('当前对话未绑定本机工作目录，无法操作本地 WebXR 工程。'), { code: 'WORKDIR_REQUIRED' });
    }
    if (!rel || typeof rel !== 'string' || !rel.trim()) return base;
    const cleaned = rel.trim().replaceAll('\\', '/');
    if (/^(?:\/|[a-zA-Z]:)/.test(cleaned)) {
      throw Object.assign(new Error('dir 参数必须是当前工作区内的相对路径。'), { code: 'INVALID_RELATIVE_DIR' });
    }
    const parts = cleaned.split('/').filter(Boolean);
    if (parts.some(p => p === '.' || p === '..' || /[\x00-\x1f]/.test(p))) {
      throw Object.assign(new Error('dir 参数包含不允许的路径片段。'), { code: 'INVALID_RELATIVE_DIR' });
    }
    const sep = base.includes('\\') && !base.includes('/') ? '\\' : '/';
    return base.replace(/[\\/]+$/, '') + sep + parts.join(sep);
  }

  function mutatesWorkdir(tool, args) {
    if (['init_scene', 'check_scene', 'verify_scene', 'preview_scene', 'open_studio'].includes(tool)) return true;
    if (tool === 'manage_scene' && WRITE_MANAGE_ACTIONS.has(args.action)) return true;
    if (tool === 'deliver_scene' && WRITE_DELIVER_ACTIONS.has(args.action)) return true;
    return false;
  }

  async function depositPng(host, base64, label, callId) {
    if (!base64 || typeof host?.send !== 'function') return null;
    try {
      const res = await host.send({
        type: 'cindy-request',
        kind: 'deposit_media',
        data: base64,
        label,
        ...(callId ? { callId } : {}),
      });
      if (res && res.ok && res.url) return res.url;
      console.warn('WEBXR_DEPOSIT_FAILED', callId, label, res?.errorCode, res?.message);
    } catch (error) {
      console.warn('WEBXR_DEPOSIT_FAILED', callId, label, error.message);
    }
    return null;
  }

  async function openSidebar(host, url, sessionId) {
    if (!sessionId) {
      return { ok: false, errorCode: 'SESSION_REQUIRED', message: '缺少会话上下文，未在右侧栏打开。' };
    }
    if (typeof host?.preview !== 'function') {
      return { ok: false, errorCode: 'PREVIEW_UNAVAILABLE', message: '当前 Cindy 版本不支持右侧栏预览，请升级至 0.1.188 或更高版本。' };
    }
    try {
      return await host.preview({
        url,
        sessionId,
        reuseExisting: true,
        slot: 'webxr-studio',
        reload: true,
      });
    } catch (error) {
      return { ok: false, errorCode: error?.errorCode || error?.code, message: error?.message || String(error) };
    }
  }

  const escapeHtml = text => String(text).replace(/[&<>"']/g, ch =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  let locale = 'zh';
  const rateLimitNote = {
    zh: '打开预览过于频繁，请等 5 秒再试。',
    en: 'Preview requests are too frequent. Wait 5 seconds and try again.',
    ja: 'プレビューの表示間隔が短すぎます。5 秒待ってからもう一度お試しください。',
    ko: '미리보기 요청이 너무 잦습니다. 5초 후에 다시 시도하세요.',
  };

  function checkPreview(reply) {
    if (reply?.ok) return;
    const code = reply?.errorCode || 'SIDEBAR_OPEN_FAILED';
    const message = code === 'RATE_LIMITED' ? rateLimitNote[locale] : reply?.message || 'Cindy 未能打开预览。';
    throw Object.assign(new Error(message), { code });
  }

  const copy = {
    zh: ['打开 XR Studio', '模拟 XR', '停止预览', '本地预览', '预览已停止', '正在打开…', '正在停止…', '重新打开 XR Studio'],
    en: ['Open XR Studio', 'Simulate XR', 'Stop preview', 'Local preview', 'Preview stopped', 'Opening…', 'Stopping…', 'Reopen XR Studio'],
    ja: ['XR Studio を開く', 'XR シミュレーション', '停止', 'ローカルプレビュー', 'プレビュー停止済み', '開いています…', '停止中…', 'XR Studio を再度開く'],
    ko: ['XR Studio 열기', 'XR 시뮬레이션', '미리보기 중지', '로컬 미리보기', '미리보기 중지됨', '여는 중…', '중지 중…', 'XR Studio 다시 열기'],
  };

  function renderCard(card) {
    const { stopped } = card;
    const [open, simulate, stop, local, done, opening, stopping, reopen] = copy[locale];
    const title = escapeHtml(card.title);
    const shortcut = card.current && !stopped ? ' data-ghost-task-shortcut="panel" data-ghost-task-shortcut-title="' +
      escapeHtml(Array.from(card.title).slice(0, 80).join('')) + '"' : '';
    const button = (id, label, pending, primary = false) =>
      '<button data-ghost-action="' + id + '"' + (primary ? shortcut : '') +
      ' data-ghost-pending-label="' + pending + '" style="cursor:pointer;border-radius:8px;padding:6px 10px;min-height:32px;font:inherit;' +
      (primary ? 'background:var(--text-primary,#1f2937);color:var(--surface,#fff);border:0;font-weight:600'
        : 'background:transparent;color:inherit;border:1px solid var(--border-default,rgba(128,128,128,.4))') +
      '">' + label + '</button>';
    const actions = '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:10px">' +
      (stopped ? button('reopen_studio', reopen, opening, true)
        : button('open_studio', open, opening, true) + button('open_sim', simulate, opening) +
          button('stop_server', stop, stopping)) + '</div>';
    return '<div style="padding:12px;font:13px/1.5 system-ui,sans-serif">' +
      '<div style="font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + title +
      '</div><div style="opacity:.75">WebXR · ' + (stopped ? done : local) + '</div>' + actions + '</div>';
  }


  class WebXrController {
    constructor(host) {
      this.host = host;
      this.busyCards = new Set();
    }

    async node(method, params, callId, maxTotalMs) {
      const response = await this.host.node.request({
        method,
        params,
        ...(callId ? { callId } : {}),
        timeoutMs: 120000,
        ...(maxTotalMs ? { maxTotalMs } : {}),
      });
      if (!response?.ok) {
        throw Object.assign(new Error(response?.message || '本机工具连接失败，请重新打开插件。'), {
          code: response?.errorCode || 'NODE_UNAVAILABLE',
        });
      }
      const envelope = response.result;
      if (!envelope?.ok) {
        throw Object.assign(new Error(envelope?.message || '本机工具返回了无效结果。'), {
          code: envelope?.code || 'TOOL_FAILED',
          details: envelope?.details,
        });
      }
      return envelope.result;
    }

    async sendCard(card, sourceCallId) {
      const reply = await this.host.send({
        type: 'card-update', v: 2, callId: card.callId,
        ...(sourceCallId && card.callId !== sourceCallId ? { sourceCallId } : {}),
        html: renderCard(card), height: card.stopped ? 116 : 158, state: 'done',
      });
      if (reply?.ok === false) throw Object.assign(new Error(reply.message || '预览卡更新失败'), { code: reply.errorCode });
    }

    async previewCard(opened, workdir, sessionId, callId) {
      if (!callId || !sessionId || !this.host.send) return {};
      let created;
      try {
        const { card, older, existing, refresh } = await this.node('card/remember', {
          callId, sessionId, workdir, dir: opened.dir,
        }, callId);
        if (!existing) created = card;
        if (!existing || refresh) await this.sendCard(card, callId);
        created = null;
        for (const prior of older) await this.sendCard(prior, callId);
        return { card: existing ? 'existing' : 'created' };
      } catch (error) {
        console.warn('WEBXR_CARD_FAILED', callId, error.code, error.message);
        if (created) await this.node('card/forget', { sessionId, callId }, callId);
        return { card: 'error', cardError: error.message };
      }
    }

    async stopPreview(params, sessionId, callId) {
      const result = await this.node('studio/stop', params, callId);
      if (sessionId && callId && this.host.send) {
        try {
          const stopped = await this.node('card/stopped', { ...params, sessionId }, callId);
          for (const card of stopped) await this.sendCard(card, callId);
        } catch (error) {
          console.warn('WEBXR_CARD_STOP_FAILED', callId, error.message);
          return { ...result, cardError: error.message };
        }
      }
      return result;
    }

    async cardAction({ callId, actionId, sessionId, clickId, mobilePageId }) {
      const ack = (status, note) => clickId
        ? this.host.send({ type: 'card-action-ack', clickId, status, ...(note ? { note: note.slice(0, 200) } : {}) })
        : note && this.host.send({ type: 'notify', tone: 'warning', text: note });
      if (!callId || !sessionId || !['open_studio', 'open_sim', 'stop_server', 'reopen_studio'].includes(actionId)) {
        return ack('rejected', '请在原对话里重新预览作品。');
      }
      if (this.busyCards.has(callId)) return ack('rejected', '正在处理这张预览卡，请稍候。');
      this.busyCards.add(callId);
      try {
        await ack('accepted');
        const result = await this.node('card/action', { sessionId, callId, actionId });
        if (actionId === 'stop_server') {
          await this.sendCard(result.card);
        } else {
          const opened = mobilePageId
            ? await this.host.preview({ url: result.previewUrl + (actionId === 'open_sim' ? '?webxrSimulation=45' : ''), mobilePageId })
            : await openSidebar(this.host, result.studioUrl, sessionId);
          checkPreview(opened);
          if (actionId === 'reopen_studio') {
            const card = await this.node('card/reopened', { sessionId, callId, studioUrl: result.studioUrl });
            await this.sendCard(card);
          }
        }
        await ack('done');
      } catch (error) {
        console.warn('WEBXR_CARD_ACTION_FAILED', callId, actionId, error.code, error.message);
        await ack('rejected', error.message || '请在对话中重新预览 WebXR 作品。');
      } finally {
        this.busyCards.delete(callId);
      }
    }


    async handleTool(tool, rawArgs = {}, callId) {
      const { workdir, sessionId, readOnly } = readSessionContext(rawArgs);
      const args = { ...rawArgs };
      delete args.session_context;

      if (tool === 'manage_scene' && args.action === 'guide') {
        return this.node('guide/get', { topic: args.topic || 'core' }, callId);
      }

      if (tool === 'stop_preview' && args.all) {
        return this.stopPreview({ all: true }, sessionId, callId);
      }

      if (readOnly && mutatesWorkdir(tool, args)) {
        throw Object.assign(new Error('当前工作目录为只读，无法执行写入或构建操作。'), { code: 'WORKDIR_READ_ONLY' });
      }

      const dir = joinRelativeWorkdir(workdir, args.dir);
      const request = (method, params) => this.node(method, { ...params, workdir }, callId);

      switch (tool) {
        case 'init_scene':
          return request('project/init', {
            dir,
            template: args.template || 'sandbox',
            title: args.title,
            force: Boolean(args.force),
          });

        case 'preview_scene':
        case 'open_studio': {
          const mode = tool === 'preview_scene' ? (args.mode || 'desktop') : 'desktop';
          let opened;
          try {
            opened = await this.node('studio/open', {
              dir, workdir, sessionId, mode, fromMenu: tool === 'open_studio' || !args.dir,
            }, callId);
          } catch (error) {
            if (tool !== 'open_studio' || !['ENTRY_MISSING', 'MULTIPLE_SCENES'].includes(error.code)) throw error;
            const message = error.message;
            const notice = await this.host.send({ type: 'notify', text: message, tone: 'info' });
            if (!notice?.ok) console.warn('WEBXR_EMPTY_NOTICE_FAILED', callId, notice?.errorCode, notice?.message);
            return { ok: false, code: error.code, message };
          }
          const shouldOpen = tool === 'open_studio' || args.openSidebar !== false;
          const sidebar = shouldOpen ? await openSidebar(this.host, opened.studioUrl, sessionId) : { ok: true, skipped: true };
          checkPreview(sidebar);
          const card = tool === 'preview_scene' ? await this.previewCard(opened, workdir, sessionId, callId) : {};
          return { ...opened, sidebar, ...card };
        }

        case 'stop_preview':
          return this.stopPreview({ dir, workdir, all: false }, sessionId, callId);

        case 'check_scene':
          return request('project/check', { dir });

        case 'verify_scene': {
          const verified = await this.node('project/verify', { dir, workdir, quick: Boolean(args.quick) }, callId, 180000);
          const screenshots = [];
          for (const shot of verified.screenshots || []) {
            let base64 = '';
            while (base64.length < shot.length) {
              const part = await this.node('verify/screenshot', { id: shot.id, offset: base64.length }, callId);
              if (typeof part !== 'string' || !part.length || base64.length + part.length > shot.length) {
                throw Object.assign(new Error('截图分段长度与声明不符。'), { code: 'SCREENSHOT_INVALID' });
              }
              base64 += part;
            }
            const mediaUrl = await depositPng(this.host, base64, shot.label, callId);
            screenshots.push({
              name: shot.name,
              label: shot.label,
              width: shot.width,
              height: shot.height,
              url: mediaUrl,
            });
          }
          const { screenshots: _raw, ...summary } = verified;
          const missingScreenshots = screenshots.filter(shot => !shot.url).map(shot => shot.name);
          return { ...summary, screenshots, missingScreenshots };
        }

        case 'deliver_scene': {
          const action = args.action;
          if (action === 'glasses') {
            return request('launcher/open', { dir });
          }
          if (action === 'lan_state') return this.node('lan/state', {}, callId);
          if (action === 'lan_start') {
            await request('project/build', { dir });
            return request('lan/start', { dir, address: args.address });
          }
          if (action === 'lan_stop') {
            return request('lan/stop', { dir, shareId: args.shareId });
          }
          if (action === 'export') {
            const outDir = args.outDir ? joinRelativeWorkdir(dir, args.outDir) : undefined;
            return request('project/export', { dir, outDir });
          }
          if (action === 'community_check') {
            return request('project/community-check', { dir, url: args.url });
          }
          throw Object.assign(new Error(`未知交付动作：${action}`), { code: 'UNKNOWN_DELIVER_ACTION' });
        }

        case 'manage_scene': {
          const action = args.action;
          if (['status', 'diagnostics', 'checkpoint'].includes(action)) return request('project/' + action, { dir });
          if (['seal', 'undo'].includes(action)) return request('project/' + action, { dir, checkpointId: args.checkpointId });
          throw Object.assign(new Error(`未知管理动作：${action}`), { code: 'UNKNOWN_MANAGE_ACTION' });
        }

        default:
          throw Object.assign(new Error(`未知工具：${tool}`), { code: 'UNKNOWN_TOOL' });
      }
    }
  }

  if (typeof module === 'object' && module.exports) {
    module.exports = { WebXrController, readSessionContext, joinRelativeWorkdir };
  }

  if (typeof cindy === 'object' && cindy) {
    const controller = new WebXrController(cindy);
    if (typeof cindy.request === 'function') {
      cindy.request({ kind: 'app-context' }).then(reply => {
        const language = String(reply?.context?.uiLocale || reply?.context?.locale || 'zh').split(/[-_]/)[0];
        locale = Object.hasOwn(copy, language) ? language : 'en';
      }).catch(error => console.warn('WEBXR_LOCALE_FAILED', error.message));
    }
    cindy.onHostMessage(async message => {
      const { type, tool, args, callId } = message;
      if (type === 'event' && message.name === 'card-action') return controller.cardAction(message);
      if (type !== 'tool-call') return;
      let reply;
      try {
        const result = await controller.handleTool(tool, args, callId);
        reply = { ok: true, result };
      } catch (error) {
        const errorCode = error.code || 'WEBXR_TOOL_ERROR';
        const message = error.message || String(error);
        console.warn('WEBXR_TOOL_FAILED', tool, callId, errorCode, message, error.details);
        reply = { ok: false, errorCode, message };
      }
      await cindy.send({ type: 'tool-result', callId, ...reply });
    });
  }
})();
