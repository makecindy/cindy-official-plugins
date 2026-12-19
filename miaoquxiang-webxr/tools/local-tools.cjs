const project = require('./project.cjs');
const { Previews } = require('./preview.cjs');
const { LanPreview } = require('./lan.cjs');
const { writeClipboard } = require('./clipboard.cjs');
const { workspaceMethods } = require('./workspace.cjs');

class LocalTools {
  constructor(options = {}) {
    this.previews = new Previews();
    this.lan = new LanPreview(options.lan);
    this.methods = {
      'template/list': () => project.listTemplates(),
      'project/create': project.createProject,
      'project/checkpoint': project.checkpoint,
      'project/seal': project.seal,
      'project/undo': project.undo,
      'project/build': project.build,
      'project/diagnostics': project.diagnostics,
      'project/status': input => {
        const dir = project.projectDir(input.dir);
        return { ...project.readState(dir), dir };
      },
      ...workspaceMethods(options.documentsFolder, options.openWorkFolder),
      'preview/start': input => this.previews.start(input),
      'preview/stop': input => this.previews.stop(input),
      'lan/state': () => this.lan.state(),
      'lan/start': input => this.lan.start(input),
      'lan/copy': input => this.lan.copy(input),
      'lan/stop': input => this.lan.stop(input),
      'clipboard/copy-selection': async ({ text }) => {
        if (typeof text !== 'string' || !text || Buffer.byteLength(text, 'utf8') > 65536)
          project.fail('CLIPBOARD_SELECTION_INVALID', '请选择要复制的文字，单次最多 64 KiB。');
        await (options.copySelection || writeClipboard)(text);
        return { copied: true };
      },
    };
  }

  async call(method, params = {}) {
    try {
      if (!Object.hasOwn(this.methods, method)) project.fail('METHOD_UNKNOWN', '本地工具方法不存在。', { method });
      if (!params || typeof params !== 'object' || Array.isArray(params)) project.fail('INVALID_PARAMS', '工具参数需要使用 JSON 对象。');
      return { ok: true, method, result: await this.methods[method](params) };
    } catch (error) {
      return {
        ok: false, method, code: error.code || 'UNEXPECTED_ERROR', message: error.message,
        details: error.details || { stack: error.stack },
      };
    }
  }

  async close() {
    const results = await Promise.allSettled([this.lan.close(), this.previews.close()]);
    const errors = results.filter(result => result.status === 'rejected').map(result => result.reason);
    if (errors.length) throw new AggregateError(errors,
      '预览服务关闭失败\n' + errors.map(error => error.stack || error.message).join('\n'));
  }
}

module.exports = { LocalTools };
