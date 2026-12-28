const project = require('./project.cjs');
const { Previews } = require('./preview.cjs');
const { LanPreview } = require('./lan.cjs');
const { writeClipboard } = require('./clipboard.cjs');
const { workspaceMethods } = require('./workspace.cjs');
const { getGuide, listTopics } = require('./guide.cjs');

class LocalTools {
  constructor(options = {}) {
    this.lan = new LanPreview(options.lan);
    const prune = async dir => {
      try {
        await project.pruneProjectBuilds(dir, {
          maxBuilds: options.maxBuilds,
          keepBuildIds: canonical => this.protectedBuildIds(canonical),
        });
      } catch (error) {
        if (error?.code !== 'PROJECT_BUSY') {
          process.stderr.write('BUILD_PRUNE_FAILED dir=' + dir + ' ' + error.message + '\n');
        }
      }
    };
    this.previews = new Previews({
      ...options.previews,
      isProtected: session => this.lan.current?.dir === session.dir && this.lan.current?.buildId === session.buildId,
      onEvict: prune,
    });
    this.methods = {
      'template/list': () => project.listTemplates(),
      'guide/list': () => ({ topics: listTopics() }),
      'guide/get': input => getGuide(input.topic),
      'project/create': project.createProject,
      'project/init': project.initProject,
      'project/checkpoint': project.checkpoint,
      'project/seal': project.seal,
      'project/undo': project.undo,
      'project/build': input => project.build(input, {
        maxBuilds: options.maxBuilds,
        keepBuildIds: dir => this.protectedBuildIds(dir),
      }),
      'project/check': input => project.checkProject(input, {
        maxBuilds: options.maxBuilds,
        keepBuildIds: dir => this.protectedBuildIds(dir),
      }),
      'project/export': input => project.exportSite(input, {
        maxBuilds: options.maxBuilds,
        keepBuildIds: dir => this.protectedBuildIds(dir),
      }),
      'project/community-check': input => project.communityCheck(input, {
        maxBuilds: options.maxBuilds,
        keepBuildIds: dir => this.protectedBuildIds(dir),
      }),
      'project/diagnostics': project.diagnostics,
      'project/status': input => {
        const dir = project.projectDir(input.dir);
        return { ...project.readState(dir), dir };
      },
      ...workspaceMethods(options.documentsFolder, options.openWorkFolder),
      'preview/start': input => this.previews.start(input),
      'preview/stop': async input => {
        const result = await this.previews.stop(input);
        await prune(project.projectDir(input.dir));
        return result;
      },
      'preview/stop-all': async () => {
        const dirs = new Set([...this.previews.sessions.values()].map(s => s.dir));
        await this.previews.close();
        if (this.lan.current) {
          dirs.add(this.lan.current.dir);
          await this.lan.stop({ shareId: this.lan.current.shareId });
        }
        for (const dir of dirs) await prune(dir);
        return { stoppedDirs: [...dirs] };
      },
      'lan/state': () => this.lan.state(),
      'lan/start': async input => {
        const previous = this.lan.current;
        const started = await this.lan.start(input);
        if (previous && (previous.dir !== started.dir || previous.buildId !== started.buildId)) {
          await this.previews.trim();
          await prune(previous.dir);
        }
        return started;
      },
      'lan/copy': input => this.lan.copy(input),
      'lan/stop': async input => {
        const previous = this.lan.current;
        if (previous && input.dir && project.projectDir(input.dir) !== previous.dir) {
          project.fail('LAN_SHARE_NOT_CURRENT', '当前分享属于其他作品，请核对作品目录。');
        }
        const stopped = await this.lan.stop(input);
        if (previous) {
          await this.previews.trim();
          await prune(previous.dir);
        }
        return stopped;
      },
      'clipboard/copy-selection': async ({ text }) => {
        if (typeof text !== 'string' || !text || Buffer.byteLength(text, 'utf8') > 65536)
          project.fail('CLIPBOARD_SELECTION_INVALID', '请选择要复制的文字，单次最多 64 KiB。');
        await (options.copySelection || writeClipboard)(text);
        return { copied: true };
      },
    };
  }

  protectedBuildIds(dir) {
    const ids = new Set();
    for (const session of this.previews.sessions.values()) {
      if (session.dir === dir) ids.add(session.buildId);
    }
    if (this.lan.current?.dir === dir) ids.add(this.lan.current.buildId);
    return ids;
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
