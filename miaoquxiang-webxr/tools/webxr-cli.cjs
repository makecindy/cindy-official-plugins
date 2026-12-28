#!/usr/bin/env node
'use strict';

const path = require('node:path');
const crypto = require('node:crypto');
const { LocalTools } = require('./local-tools.cjs');
const { openInLauncher } = require('./launcher.cjs');
const { verifyProject } = require('./verify.cjs');

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      if (eq !== -1) {
        flags[token.slice(2, eq)] = token.slice(eq + 1);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next && !next.startsWith('--')) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positionals.push(token);
    }
  }
  return { positionals, flags };
}

function resolveDir(flags) {
  return path.resolve(process.cwd(), typeof flags.dir === 'string' ? flags.dir : '.');
}

function helpText() {
  return [
    'miaoquxiang-webxr CLI (v0.9)',
    '',
    'Usage: webxr <command> [options]',
    '',
    'Commands:',
    '  init [--dir <dir>] [--template sandbox|blank] [--title <name>] [--force]',
    '  check [--dir <dir>]',
    '  verify [--dir <dir>] [--quick]     Run headless Chrome/Edge visual & interaction checks',
    '  dev [--dir <dir>]                  Build and start local preview server',
    '  deliver <glasses|lan-state|lan-start|export|community-check> [--dir <dir>] [--out <dir>] [--url <https-url>]',
    '  deliver export --out <dir>         Choose an empty or new directory, or omit --out for the default',
    '  deliver community-check            Offline build and URL checks only. Public reachability is not checked.',
    '  deliver lan-start --address <private-ipv4> [--dir <dir>]   Stop with Ctrl+C',
    '  checkpoint [--dir <dir>]',
    '  seal [--dir <dir>] --checkpoint-id <uuid>',
    '  undo [--dir <dir>] --checkpoint-id <uuid>',
    '  status [--dir <dir>]',
    '  diagnostics [--dir <dir>]',
    '  guide [core|layout|interaction|art|verify|https|community|all]',
    '  templates',
    '',
    'Global flags:',
    '  --json                             Emit JSON output',
  ].join('\n');
}

async function runCli(argv = process.argv.slice(2), deps = {}) {
  const { positionals, flags } = parseArgs(argv);
  const [command, sub] = positionals;
  const asJson = Boolean(flags.json);
  const tools = deps.tools || new LocalTools();
  let keepAlive = false;

  if (!command || command === 'help' || flags.help) {
    return { ok: true, text: helpText(), result: { help: true } };
  }

  let response;
  try {
    switch (command) {
      case 'templates':
        response = await tools.call('template/list', {});
        break;
      case 'guide':
        response = await tools.call('guide/get', { topic: sub || flags.topic || 'core' });
        break;
      case 'init':
        response = await tools.call('project/init', {
          dir: resolveDir(flags),
          template: typeof flags.template === 'string' ? flags.template : 'sandbox',
          title: typeof flags.title === 'string' ? flags.title : undefined,
          force: Boolean(flags.force),
        });
        break;
      case 'check':
        response = await tools.call('project/check', { dir: resolveDir(flags) });
        break;
      case 'verify': {
        try {
          const verified = await verifyProject({
            dir: resolveDir(flags),
            quick: Boolean(flags.quick),
            tools,
          });
          // Omit raw base64 blobs from terminal JSON output unless explicitly requested.
          const compact = flags['include-base64']
            ? verified
            : { ...verified, screenshots: verified.screenshots.map(({ base64, ...rest }) => ({ ...rest, bytes: Buffer.byteLength(base64, 'base64') })) };
          response = { ok: verified.passed, method: 'project/verify', result: compact };
          if (!verified.passed) {
            response.code = 'VERIFY_FAILED';
            response.message = '浏览器复验未通过，请查看 result 中的检查结果。';
          }
        } catch (error) {
          response = { ok: false, method: 'project/verify', code: error.code || 'VERIFY_FAILED', message: error.message, details: error.details };
        }
        break;
      }
      case 'build':
        response = await tools.call('project/build', { dir: resolveDir(flags) });
        break;
      case 'status':
        response = await tools.call('project/status', { dir: resolveDir(flags) });
        break;
      case 'diagnostics':
        response = await tools.call('project/diagnostics', { dir: resolveDir(flags) });
        break;
      case 'checkpoint':
        response = await tools.call('project/checkpoint', { dir: resolveDir(flags) });
        break;
      case 'seal':
        response = await tools.call('project/seal', {
          dir: resolveDir(flags),
          checkpointId: flags['checkpoint-id'] || flags.checkpointId,
        });
        break;
      case 'undo':
        response = await tools.call('project/undo', {
          dir: resolveDir(flags),
          checkpointId: flags['checkpoint-id'] || flags.checkpointId,
        });
        break;
      case 'dev': {
        const dir = resolveDir(flags);
        const built = await tools.call('project/build', { dir });
        if (!built.ok) { response = built; break; }
        response = await tools.call('preview/start', { dir });
        break;
      }
      case 'deliver': {
        const dir = resolveDir(flags);
        if (sub === 'export') {
          response = await tools.call('project/export', {
            dir,
            outDir: typeof flags.out === 'string' ? flags.out : undefined,
          });
        } else if (sub === 'community-check') {
          response = await tools.call('project/community-check', {
            dir,
            url: typeof flags.url === 'string' ? flags.url : undefined,
          });
        } else if (sub === 'lan-state') {
          response = await tools.call('lan/state', {});
        } else if (sub === 'lan-start') {
          const built = await tools.call('project/build', { dir });
          if (!built.ok) { response = built; break; }
          response = await tools.call('lan/start', { dir, address: flags.address });
        } else if (sub === 'lan-stop') {
          response = deps.tools
            ? await tools.call('lan/stop', { dir, shareId: flags['share-id'] })
            : { ok: false, code: 'LAN_PROCESS_REQUIRED', message: '请在运行 lan-start 的终端按 Ctrl+C 停止分享。' };
        } else if (sub === 'glasses') {
          if (process.platform !== 'win32') {
            response = { ok: false, code: 'LAUNCHER_UNSUPPORTED', message: '本机眼镜试玩需要 Windows 版妙趣象 XR 浏览器。' };
            break;
          }
          const built = await tools.call('project/build', { dir });
          if (!built.ok) { response = built; break; }
          const preview = await tools.call('preview/start', { dir });
          if (!preview.ok) { response = preview; break; }
          try {
            const opened = await (deps.openInLauncher || openInLauncher)({
              requestId: crypto.randomUUID(),
              url: preview.result.url,
              buildId: preview.result.buildId,
            });
            response = { ok: true, method: 'deliver/glasses', result: { ...preview.result, launcher: opened } };
          } catch (error) {
            response = { ok: false, code: error.code || 'LAUNCHER_FAILED', message: error.message, details: error.details };
          }
        } else {
          response = { ok: false, code: 'UNKNOWN_DELIVER_ACTION', message: 'deliver 支持：glasses, lan-start, lan-stop, export, community-check。' };
        }
        break;
      }
      default:
        response = { ok: false, code: 'UNKNOWN_COMMAND', message: `未知命令：${command}` };
    }
    // Launcher acknowledges the handoff before its browser fetches the page.
    keepAlive = !deps.tools && response.ok && (command === 'dev' ||
      (command === 'deliver' && ['lan-start', 'glasses'].includes(sub)));
    return { ...response, asJson, ...(keepAlive ? { keepAlive, tools } : {}) };
  } finally {
    if (!deps.tools && !keepAlive) await tools.close();
  }
}

if (require.main === module) {
  runCli().then(output => {
    if (output.text && !output.asJson) {
      process.stdout.write(output.text + '\n');
      return;
    }
    if (output.asJson || !output.ok) {
      process.stdout.write(JSON.stringify({
        ok: output.ok,
        ...(output.method ? { method: output.method } : {}),
        ...(output.result !== undefined ? { result: output.result } : {}),
        ...(output.code ? { code: output.code } : {}),
        ...(output.message ? { message: output.message } : {}),
        ...(output.details ? { details: output.details } : {}),
      }, null, 2) + '\n');
    } else if (output.result?.content && typeof output.result.content === 'string') {
      process.stdout.write(output.result.content + '\n');
    } else {
      process.stdout.write(JSON.stringify(output.result, null, 2) + '\n');
    }
    if (!output.ok) process.exitCode = 1;
    if (output.keepAlive && output.tools) {
      if (!output.asJson) process.stderr.write('预览服务正在运行，按 Ctrl+C 停止。\n');
      for (const signal of ['SIGINT', 'SIGTERM']) {
        process.once(signal, () => output.tools.close().finally(() => process.exit(0)));
      }
    }
  }).catch(error => {
    process.stderr.write((error?.stack || String(error)) + '\n');
    process.exitCode = 1;
  });
}

module.exports = { runCli, parseArgs };
