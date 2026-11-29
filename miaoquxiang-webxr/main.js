/* The controller also runs under the host-contract integration tests. */
(() => {
  const supportsRoute = route => ['pi', 'codex'].includes(route?.agentKind) && typeof route.model === 'string' && !!route.model.trim();
  const templates = { starter: '我的三维作品', ocean: '我的海洋课堂', solar: '我的太阳系' };
  const sessionPath = dir => dir?.replaceAll('\\', '/');
  class Workbench {
    constructor(host, storage) {
      this.host = host;
      this.storage = storage;
      this.state = null;
    }

    async load() {
      if (!this.state) {
        const saved = await this.storage.read();
        this.state = { projects: [], ...saved };
      }
      return this.state;
    }

    async save() {
      await this.storage.write(this.state);
    }

    async text(source, values = {}) {
      const translate = this.storage.translate;
      if (translate) return translate(source, values);
      return source.replace(/\{(\w+)\}/g, (match, key) => Object.hasOwn(values, key) ? values[key] : match);
    }

    project(projectId) {
      const found = [...this.state.projects, ...Object.values(this.state.samples || {})].find(project => project.id === projectId);
      if (!found) throw new Error('请先选择一个作品。');
      return found;
    }

    async node(method, params, callId) {
      const response = await this.host.node.request({ method, params, ...(callId ? { callId } : {}), timeoutMs: 120000 });
      if (!response.ok) throw Object.assign(new Error(response.message || '本机工具连接失败，请重新打开插件。'), { code: response.errorCode });
      const envelope = response.result;
      if (!envelope?.ok) {
        throw Object.assign(new Error(envelope?.message || '本机工具返回了无效结果。'), { code: envelope?.code, details: envelope?.details });
      }
      return envelope.result;
    }

    async models() {
      const result = await this.storage.models();
      const list = result.models || [];
      const recommended = list.find(item =>
        item.visible !== false && item.agent === 'codex' && /gpt/i.test(item.name + ' ' + item.id) &&
        !/cindy/i.test((item.providerName || '') + ' ' + (item.providerId || '')));
      return {
        recommended: recommended ? {
          agentKind: recommended.agent, providerId: recommended.providerId, model: recommended.id,
          effort: recommended.defaultEffort || '', fastMode: false,
        } : null,
        label: recommended ? recommended.providerName + ' · ' + recommended.name : '',
      };
    }

    async summary() {
      await this.load();
      return { ...this.state, platform: await this.platform() };
    }

    async platform(callId) {
      this.desktopPlatform ??= (await this.node('workspace/platform', {}, callId)).platform;
      return this.desktopPlatform;
    }

    async requireGlasses(callId) {
      if (await this.platform(callId) !== 'win32') {
        throw Object.assign(new Error('本机眼镜试玩需要 Windows 版妙趣象 XR 浏览器。'), { code: 'LAUNCHER_UNSUPPORTED' });
      }
    }

    async workFolder() {
      if (this.state.lastWorkParent) return { dir: this.state.lastWorkParent };
      if (!this.documents) this.documents = (await this.node('workspace/default', {})).dir;
      return { dir: this.documents, useDocuments: true };
    }

    async pickWorkFolder() {
      const picked = await this.host.pick({ mode: 'directory', title: await this.text('选择保存作品的文件夹') });
      if (!picked.ok) throw Object.assign(new Error(picked.message || '已取消选择文件夹。'), { code: picked.errorCode });
      if (!picked.path) throw new Error('Cindy 未返回所选文件夹的本机路径。');
      const { dir } = await this.node('workspace/folder', { dir: picked.path });
      this.pickedFolder = dir;
      return { dir };
    }

    async createInFolder({ template, title, parent }) {
      if (!Object.hasOwn(templates, template)) throw new Error('请选择一个样板。');
      const name = typeof title === 'string' ? title.trim() : '';
      let project = this.state.projects.find(item => item.creating);
      if (project) {
        if (!project.workParent || project.workParent !== parent || project.title !== name || project.template !== template) {
          throw new Error('请按工作台显示的原名称、样板和位置继续创建。');
        }
      } else {
        const location = parent && parent === this.pickedFolder ? { dir: parent } : await this.workFolder();
        if (location.dir !== parent) throw new Error('保存位置已变化，请重新选择。');
        project = {
          id: crypto.randomUUID(), title: name, template, creating: true,
          workParent: parent, useDocuments: Boolean(location.useDocuments),
        };
        this.state.projects.push(project);
        await this.save();
      }
      try {
        const result = await this.node('workspace/create', {
          parent, useDocuments: project.useDocuments, title: name, template, creationId: project.id,
        });
        project.dir = result.dir;
      } catch (error) {
        if (['WORK_FOLDER_EXISTS', 'WORK_FOLDER_UNAVAILABLE', 'WORK_FOLDER_CHANGED', 'WORK_NAME_INVALID'].includes(error.code)) {
          if (error.code === 'WORK_FOLDER_CHANGED') this.documents = undefined;
          this.state.projects = this.state.projects.filter(item => item !== project);
          await this.save();
        }
        throw error;
      }
      project.initialized = true;
      project.creating = false;
      this.state.lastWorkParent = parent;
      await this.save();
      return project;
    }

    async workspaceMatches(project, sessionId) {
      if (typeof this.host.host?.call !== 'function') throw new Error('当前 Cindy 无法核对创作对话的目录，请升级 Cindy 后重试。');
      const workdir = sessionPath(project.dir);
      let cursor;
      do {
        const result = await this.host.host.call('cindy_helper', 'list_sessions', {
          workdir, device: 'local', limit: 100, ...(cursor ? { cursor } : {}),
        });
        const body = JSON.parse(result.content?.find(item => item.type === 'text')?.text || '{}');
        if (result.isError || !body.ok || !Array.isArray(body.sessions)) {
          throw Object.assign(new Error(body.data?.hint || 'Cindy 未能确认作品对应的对话，请重试。'), { code: body.errorCode });
        }
        if (body.sessions.some(row => row.id === sessionId && row.status === 'active' && sessionPath(row.workingDir) === workdir)) return true;
        const next = body.hasMore ? body.nextCursor : undefined;
        if (next && next === cursor) throw new Error('Cindy 返回了重复的对话列表，请稍后重试。');
        cursor = next;
      } while (cursor);
      return false;
    }

    async bindWorkspace(project) {
      const opened = await this.host.workspace({
        kind: 'ensure-session', mode: 'pick', title: project.title, focus: true,
      });
      if (!opened.ok) throw Object.assign(new Error(opened.message || '已取消打开创作对话。'), { code: opened.errorCode });
      if (!await this.workspaceMatches(project, opened.sessionId)) {
        throw new Error('请选择这份作品的文件夹。\n' + project.dir);
      }
      project.sessionId = opened.sessionId;
      await this.save();
      const tab = await this.host.taskView({ sessionId: project.sessionId });
      if (!tab.ok) throw new Error(tab.message || '对话已关联，请点击「继续创作」重新打开作品试玩页。');
      await this.openPreview(project, project.sessionId);
      return opened;
    }

    async openPreview(project, sessionId, callId) {
      const targetSession = sessionId || project.taskId || project.sessionId;
      if (!targetSession) throw new Error('请先打开作品的创作对话，再打开右侧预览。');
      if (!sessionId && !project.taskId && !await this.workspaceMatches(project, targetSession)) {
        throw new Error('原对话的工作目录已变化，请先重新打开创作对话。');
      }
      const build = await this.node('project/build', { dir: project.dir }, callId);
      const preview = await this.node('preview/start', { dir: project.dir }, callId);
      project.preview = preview;
      project.buildId = build.buildId;
      await this.save();
      const opened = await this.host.preview({
        url: preview.url, reuseExisting: true,
        sessionId: targetSession,
      });
      if (!opened.ok) throw new Error(opened.message || '作品已经构建，请重新点击电脑试玩以打开右侧页面。');
      project.desktopPreview = { buildId: build.buildId, revision: build.revision, completedAt: build.completedAt };
      await this.save();
      return preview;
    }

    async prepareTask(project) {
      if (!this.host.tasks?.capabilities) throw new Error('当前 Cindy 缺少普通任务接口，请升级客户端。');
      const caps = await this.host.tasks.capabilities();
      if (!caps.operations?.includes('create')) throw new Error('当前 Cindy 尚不能创建插件任务，请检查插件的任务权限。');
      if (!project.taskId) {
        const task = await this.host.tasks.create({
          requestKey: project.createKey, title: project.title,
          ...(project.route ? { route: project.route } : {}),
          isolatedWorkspace: true,
        });
        if (!task.workingDir) throw new Error('Cindy 尚未返回作品的工程目录，请保留当前记录并重试。');
        project.taskId = task.taskId;
        project.dir = task.workingDir;
        await this.save();
      }
      if (!project.initialized) {
        const local = await this.node('project/status', { dir: project.dir });
        if (local.template !== project.template || !local.createdAt) {
          await this.node('project/create', { dir: project.dir, template: project.template });
        }
        project.initialized = true;
        await this.save();
      }
    }

    async sample(template, route, glasses = false) {
      await this.load();
      if (!['starter', 'ocean', 'solar'].includes(template)) throw new Error('请选择一个样板。');
      if (route && !supportsRoute(route)) throw new Error('请选择 Cindy 中可用的 Pi 或 Codex 创作模型。');
      if (glasses) await this.requireGlasses();
      const bundled = (await this.node('template/list', {})).find(item => item.template === template);
      if (!bundled?.revision) throw new Error('无法确认当前样板版本，请重新打开插件。');
      this.state.samples ||= {};
      const previous = this.state.samples[template];
      if (previous?.templateRevision !== bundled.revision) {
        if (previous) this.state.samples[previous.id] = previous;
        const sampleId = crypto.randomUUID();
        const label = await this.text({ starter: '空白场景', ocean: '海洋动物', solar: '太阳系' }[template]);
        this.state.samples[template] = {
          id: sampleId, createKey: sampleId, template, templateRevision: bundled.revision,
          title: await this.text('样板试玩 · {template}', { template: label }),
          ...(route ? { route } : {}),
        };
        await this.save();
      }
      const project = this.state.samples[template];
      await this.prepareTask(project);
      if (glasses) return this.glassesPreview(project);
      const opened = await this.host.taskView({ sessionId: project.taskId, focus: true });
      if (!opened.ok) throw new Error(opened.message || '请从 Cindy 的任务列表打开样板试玩会话。');
      return this.openPreview(project);
    }

    async glassesPreview(project, callId) {
      await this.requireGlasses(callId);
      const build = await this.node('project/build', { dir: project.dir }, callId);
      const preview = await this.node('preview/start', { dir: project.dir }, callId);
      project.preview = preview;
      project.buildId = build.buildId;
      await this.save();
      const result = await this.node('launcher/open', {
        dir: project.dir, url: preview.url, buildId: build.buildId, requestId: crypto.randomUUID(),
      }, callId);
      project.glassesPreview = { buildId: build.buildId, requestedAt: new Date().toISOString(), code: result.code };
      await this.save();
      return result;
    }

    async create({ template, route, title }) {
      await this.load();
      if (!['starter', 'ocean', 'solar'].includes(template)) throw new Error('请选择一个样板。');
      if (!supportsRoute(route)) throw new Error('请选择 Cindy 中可用的 Pi 或 Codex 创作模型。');
      const name = typeof title === 'string' ? title.trim() : '';
      if (title !== undefined && (!name || name.length > 50)) throw new Error('请输入 1 至 50 个字的作品名称。');
      let project = this.state.projects.find(item => item.creating);
      if (project && (project.template !== template || JSON.stringify(project.route) !== JSON.stringify(route))) {
        throw new Error('上一份作品的创建结果仍待确认，请使用原样板和模型继续创建。');
      }
      if (!project) {
        const projectId = crypto.randomUUID();
        project = {
          id: projectId, title: name || await this.text(templates[template]),
          template, route, creating: true, createKey: projectId + '-create',
        };
        this.state.projects.push(project);
        await this.save();
      }
      await this.prepareTask(project);
      project.creating = false;
      await this.save();
      const opened = await this.host.taskView({ sessionId: project.taskId, focus: true });
      if (!opened.ok) throw new Error(opened.message || '作品已保存，请从 Cindy 的任务列表打开它。');
      await this.openPreview(project);
      return project;
    }

    async importProject() {
      await this.load();
      const picked = await this.host.pick({ mode: 'directory', title: await this.text('选择已有作品的工程目录') });
      if (!picked.ok) throw Object.assign(new Error(picked.message || '已取消选择目录。'), { code: picked.errorCode || 'CANCELLED' });
      if (!picked.path) throw new Error('Cindy 未返回本机目录，请检查插件的 Node 权限。');
      const work = await this.node('workspace/open', { dir: picked.path });
      let project = this.state.projects.find(item => sessionPath(item.dir) === sessionPath(work.dir));
      if (!project) {
        project = { id: crypto.randomUUID(), title: picked.name, ...work, initialized: true };
        this.state.projects.push(project);
        await this.save();
      }
      return project;
    }

    async chat(project) {
      const sessionId = project.taskId || project.sessionId;
      if (sessionId) {
        if (!project.taskId && !await this.workspaceMatches(project, sessionId)) {
          delete project.sessionId;
          await this.save();
          throw new Error('原对话的工作目录已变化。请点击「打开创作对话」重新选择作品文件夹。');
        }
        const opened = await this.host.taskView({ sessionId, focus: true });
        if (!opened.ok) throw new Error(opened.message || '请从 Cindy 的任务列表打开该作品。');
        if (!opened.focusRequested) throw new Error('Cindy 未确认跳转请求，请从任务列表打开这份作品。');
        return opened;
      }
      return this.bindWorkspace(project);
    }

    async send(project, text) {
      if (!project.taskId) throw new Error('请点击打开对话，在 Cindy 的作品对话中输入修改要求。');
      if (typeof text !== 'string' || !text.trim()) throw new Error('请写下希望修改的内容。');
      if (project.pending && project.pending.text !== text) throw new Error('上一条请求的接收结果尚待确认，请先用相同内容继续。');
      const task = await this.host.tasks.get({ taskId: project.taskId });
      const capabilities = await this.host.tasks.capabilities();
      const guidance = '以 webxr-author 为创作入口，按本轮任务选用相关的 WebXR Skill。需要编辑源码时，通过妙趣象 WebXR 插件 project_action 保存修改前 checkpoint，修改源码后 seal，最后 build_preview 并读取 diagnostics。用户明确要求在 Windows 上连接的兼容眼镜中试玩时，用 glasses_preview 请求妙趣象 XR 浏览器打开，再以设备结果核对是否进入 XR。用户要在 Quest、PICO 等设备的 WebXR 浏览器打开作品时，使用 webxr-https 准备用户自行发布的静态文件和步骤。保留本轮 ID 供撤销，将实际结果告诉用户。';
      if (!project.pending) {
        project.pending = {
          requestKey: crypto.randomUUID(), text, expectedRevision: task.revision,
          wireText: capabilities.messageContext ? text : text + '\n\n' + guidance,
          ...(capabilities.messageContext ? { context: guidance } : {}),
        };
        await this.save();
      }
      const result = await this.host.tasks.send({
        taskId: project.taskId, expectedRevision: project.pending.expectedRevision,
        requestKey: project.pending.requestKey,
        text: project.pending.wireText,
        ...(project.pending.context ? { context: project.pending.context } : {}),
      });
      if (!result.runId) throw Object.assign(new Error('Cindy 尚未返回本轮运行编号，请用相同内容继续查询接收结果。'), { code: 'SEND_RESULT_UNKNOWN' });
      project.runId = result.runId;
      delete project.pending;
      await this.save();
      return result;
    }

    async runState(project) {
      if (!project.runId) return null;
      const run = await this.host.tasks.getRun({ runId: project.runId });
      return { status: run.status, outputMessageId: run.outputMessageId, error: run.error };
    }

    async action(action, args = {}) {
      await this.load();
      if (action === 'state') return this.summary();
      if (action === 'models') return this.models();
      if (action === 'sample') return this.sample(args.template, args.route);
      if (action === 'sampleGlasses') return this.sample(args.template, args.route, true);
      if (action === 'create') return this.create(args);
      if (action === 'workFolder') return this.workFolder();
      if (action === 'pickWorkFolder') return this.pickWorkFolder();
      if (action === 'createInFolder') return this.createInFolder(args);
      if (action === 'import') return this.importProject();
      if (action === 'lanState') return this.node('lan/state', {});
      if (action === 'lanCopy') return this.node('lan/copy', { shareId: args.shareId });
      if (action === 'copySelection') return this.node('clipboard/copy-selection', { text: args.text });
      if (action === 'lanStop') return this.node('lan/stop', { shareId: args.shareId });
      if (action === 'pickModel') {
        const selected = await this.host.pickModel({ allowRemote: false });
        if (!selected.ok) throw new Error(selected.message || '已取消选择模型。');
        if (!supportsRoute(selected.route)) throw new Error('请选择 Cindy 中可用的 Pi 或 Codex 创作模型。');
        return selected;
      }
      const project = this.project(args.projectId);
      if (action === 'openWorkFolder') return this.node('workspace/open-in-explorer', { dir: project.dir });
      if (action === 'workVersion') {
        if (!project.dir) return null;
        const { dir, attempt } = await this.node('project/status', { dir: project.dir });
        if (!attempt) return { dir };
        const { buildId, status, revision, completedAt } = attempt;
        return { dir, buildId, status, revision, completedAt };
      }
      if (action === 'lanStart') {
        const { current } = await this.node('lan/state', {});
        if ((current?.shareId || null) !== (args.shareId || null)) {
          throw new Error('分享状态已变化，请核对正在分享的作品后再操作。');
        }
        const build = await this.node('project/build', { dir: project.dir });
        project.buildId = build.buildId;
        await this.save();
        return this.node('lan/start', { dir: project.dir, address: args.address, title: project.title });
      }
      if (action === 'preview') return this.openPreview(project);
      if (action === 'glasses') return this.glassesPreview(project);
      if (action === 'chat') return this.chat(project);
      if (action === 'send') return this.send(project, args.text);
      if (action === 'run') return this.runState(project);
      if (action === 'diagnostics') return this.node('project/diagnostics', { dir: project.dir });
      if (action === 'undoInfo' || action === 'undo') {
        const { checkpoint } = await this.node('project/status', { dir: project.dir });
        if (!checkpoint || (action === 'undoInfo' && checkpoint.status === 'undone')) {
          throw new Error('当前作品还没有可撤销的修改。');
        }
        if (checkpoint.status === 'open') throw new Error('当前修改尚未封存，请先在对话中结束本轮修改。');
        if (action === 'undoInfo') {
          const files = [...new Set([...Object.keys(checkpoint.before), ...Object.keys(checkpoint.after)])].sort();
          return {
            checkpointId: checkpoint.id,
            files: files.filter(file => checkpoint.before[file] !== checkpoint.after[file]),
          };
        }
        if (args.checkpointId && args.checkpointId !== checkpoint.id) {
          throw new Error('最近一轮修改已变化，请重新查看要撤销的文件。');
        }
        await this.node('project/undo', { dir: project.dir, checkpointId: checkpoint.id });
        try {
          return await this.openPreview(project);
        } catch (error) {
          error.message = '文件已恢复。打开电脑预览失败。' + error.message;
          throw error;
        }
      }
      throw new Error('工作台操作不存在。');
    }

    async tool(message) {
      await this.load();
      const context = message.args?.session_context;
      if (!context?.workdir_is_local || !context.workdir) throw new Error('请切换到本机作品的工程对话。');
      const { operation, checkpointId } = message.args;
      const readonly = ['status', 'diagnostics'].includes(operation);
      if (!readonly && context.workdir_is_read_only) throw new Error('当前工程为只读，请在 Cindy 中确认本轮修改权限。');
      if (operation === 'glasses_preview') await this.requireGlasses(message.callId);
      const { dir } = await this.node('project/status', { dir: context.workdir }, message.callId);
      let project = [...this.state.projects, ...Object.values(this.state.samples || {})].find(item => sessionPath(item.dir) === sessionPath(dir));
      if (!project) {
        project = { id: crypto.randomUUID(), title: await this.text('当前作品'), dir, initialized: true };
        this.state.projects.push(project);
      }
      project.sessionId ||= context.session_id;
      if (operation === 'build_preview') return this.openPreview(project, context.session_id, message.callId);
      if (operation === 'glasses_preview') return this.glassesPreview(project, message.callId);
      const method = {
        checkpoint: 'project/checkpoint', seal: 'project/seal', undo: 'project/undo',
        diagnostics: 'project/diagnostics', status: 'project/status',
      }[operation];
      if (!method) throw new Error('请选择工具说明中列出的工程操作。');
      const response = await this.host.node.request({
        method, params: { dir: context.workdir, ...(checkpointId ? { checkpointId } : {}) },
        callId: message.callId, timeoutMs: 120000,
      });
      if (!response.ok || !response.result?.ok) {
        const result = response.result || response;
        throw Object.assign(new Error(result.message || '工程工具调用失败。'), { code: result.code, details: result.details });
      }
      await this.save();
      return response.result.result;
    }
  }

  globalThis.WebXRWorkbench = Workbench;
  if (typeof cindy === 'undefined') return;
  async function readHost(endpoint) {
    const response = await fetch(endpoint);
    if (!response.ok) throw new Error('读取 Cindy 状态失败 HTTP ' + response.status);
    const data = await response.json();
    if (data.ok === false) throw new Error(data.message || 'Cindy 状态查询失败。');
    return data;
  }
  const locales = new Set(['zh-CN', 'en', 'ja', 'ko']);
  const catalogs = new Map();
  let hostContext;
  async function translate(source, values) {
    hostContext ??= readHost('/app-context').then(data => data.context).catch(error => {
      console.error('WEBXR_HOST_LOCALE_UNAVAILABLE', error);
      return {};
    });
    const context = await hostContext;
    const selected = context?.uiLocale ?? context?.locale;
    const locale = locales.has(selected) ? selected : 'en';
    async function catalog(language) {
      if (!catalogs.has(language)) {
        catalogs.set(language, readHost('/ui-locales/' + language + '.json').catch(error => {
          console.error('WEBXR_RUNTIME_LOCALE_UNAVAILABLE', language, error);
          catalogs.delete(language);
          return null;
        }));
      }
      return catalogs.get(language);
    }
    const strings = locale === 'zh-CN' ? {} : await catalog(locale) || (locale === 'en' ? {} : await catalog('en')) || {};
    return source.split('\n').map(line => strings[line] ?? line).join('\n')
      .replace(/\{(\w+)\}/g, (match, key) => Object.hasOwn(values, key) ? values[key] : match);
  }
  const controller = new Workbench(cindy, {
    read: () => readHost('/kv'),
    write: async state => {
      const response = await fetch('/kv', { method: 'PUT', body: JSON.stringify(state) });
      if (!response.ok) throw new Error('作品列表保存失败 HTTP ' + response.status);
    },
    models: () => readHost('/agent-models'),
    translate,
  });
  const channel = new BroadcastChannel('miaoquxiang-webxr');
  const pending = new Map();
  let sequence = Promise.resolve();
  channel.onmessage = event => {
    const request = event.data;
    if (request.type !== 'request' || typeof request.requestId !== 'string') return;
    if (!pending.has(request.requestId)) {
      const result = sequence.then(() => controller.action(request.action, request.args));
      sequence = result.catch(() => {});
      pending.set(request.requestId, result);
      if (pending.size > 100) pending.delete(pending.keys().next().value);
    }
    pending.get(request.requestId).then(
      result => channel.postMessage({ type: 'response', requestId: request.requestId, ok: true, result }),
      error => channel.postMessage({ type: 'response', requestId: request.requestId, ok: false, message: error.message, code: error.code, details: error.details }),
    );
  };
  cindy.onHostMessage(message => {
    if (message.type === 'host-context-changed') {
      hostContext = Promise.resolve(message.context);
      return;
    }
    if (message.type !== 'tool-call') return;
    sequence = sequence.then(async () => {
      try {
        if (message.tool !== 'project_action') throw new Error('工程工具不存在。');
        const result = await controller.tool(message);
        await cindy.send({ type: 'tool-result', callId: message.callId, ok: true, result });
      } catch (error) {
        const detail = error.details?.diagnostics?.map(item =>
          [item.file, item.line, item.column].filter(Boolean).join(':') + ' ' + item.message).join('\n') ||
          error.details?.reason || (error.details?.file ? await controller.text('相关文件 {file}', { file: error.details.file }) : '');
        await cindy.send({
          type: 'tool-result', callId: message.callId, ok: false,
          errorCode: error.code || 'PROJECT_OPERATION_FAILED',
          message: await controller.text(error.message) + (detail ? '\n' + detail : ''),
        });
      }
    }).catch(error => console.error('WEBXR_TOOL_RESULT_FAILED', error));
  });
})();
