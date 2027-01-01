'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const T = require('./tools.cjs');
const { UserError } = require('./files.cjs');

const INSTALL_TIMEOUT_MS = 180_000;
const MAX_DOWNLOAD_BYTES = 100 * 1024 * 1024;
const MAX_SCRIPT_BYTES = 2 * 1024 * 1024;

function butlerChannel(platform = process.platform, arch = process.arch) {
  if (platform === 'darwin') return arch === 'arm64' ? 'darwin-arm64' : 'darwin-amd64';
  if (platform === 'win32') return arch === 'ia32' ? 'windows-386' : 'windows-amd64';
  if (platform === 'linux') return arch === 'ia32' ? 'linux-386' : 'linux-amd64';
  return null;
}

function butlerInstallDir() {
  return path.join(os.homedir(), '.local', 'share', 'itch-butler');
}

function describeToolInstall(platformId, { upgrade = false, platform = process.platform, arch = process.arch } = {}) {
  const isWin = platform === 'win32';
  if (platformId === 'itch') {
    const channel = butlerChannel(platform, arch);
    if (!channel) throw new UserError(`当前系统（${platform}/${arch}）暂不支持自动安装 butler，请参考 itch.io 官方文档手动安装。`, 'UNSUPPORTED_PLATFORM');
    const sourceUrl = `https://broth.itch.zone/butler/${channel}/LATEST/archive/default`;
    const targetDir = butlerInstallDir();
    return {
      platform: 'itch',
      toolName: 'itch.io 官方工具 butler',
      sourceUrl,
      targetDir,
      mode: upgrade ? 'upgrade' : 'install',
      confirm: {
        body: [
          `工具：itch.io 官方工具 butler（${channel}）`,
          `来源：${sourceUrl}`,
          `位置：${targetDir}`,
          '',
          '安装后可直接在插件内授权登录并上传，不会修改游戏文件或自动上传。',
        ].join('\n'),
        confirmText: upgrade ? '确认升级' : '确认安装',
      },
    };
  }
  if (platformId === 'xiaohongshu') {
    return {
      platform: 'xiaohongshu',
      toolName: '小红书官方工具 redminitool',
      sourceUrl: 'https://www.npmjs.com/package/@skillbuilder/minitool-cli',
      packageName: '@skillbuilder/minitool-cli@latest',
      targetDir: 'npm 全局目录（@skillbuilder/minitool-cli）',
      mode: upgrade ? 'upgrade' : 'install',
      confirm: {
        body: [
          '工具：小红书官方工具 redminitool',
          '来源：npm 官方包 @skillbuilder/minitool-cli',
          '命令：npm install -g @skillbuilder/minitool-cli@latest',
          '',
          '安装后可直接在插件内扫码登录、预览和提审，不会修改游戏文件或自动提交。',
        ].join('\n'),
        confirmText: upgrade ? '确认升级' : '确认安装',
      },
    };
  }
  if (platformId === 'bilibili') {
    const sourceUrl = isWin
      ? 'https://boss.hdslb.com/toy-cli/toy/install.ps1'
      : 'https://boss.hdslb.com/toy-cli/toy/install.sh';
    const targetDir = isWin ? '%LOCALAPPDATA%\\Programs\\toy' : '~/.toy/bin';
    return {
      platform: 'bilibili',
      toolName: 'B 站官方工具 toy',
      sourceUrl,
      targetDir,
      mode: upgrade ? 'upgrade' : 'install',
      confirm: {
        body: [
          '工具：B 站官方工具 toy',
          `来源：${sourceUrl}`,
          `位置：${targetDir}`,
          '',
          '安装后可直接在插件内登录、上传预览并送审，不会修改游戏文件或自动上传。',
        ].join('\n'),
        confirmText: upgrade ? '确认升级' : '确认安装',
      },
    };
  }
  if (platformId === 'douyin') {
    const sourceUrl = isWin
      ? 'https://creator.douyin.com/doubridge/interact_bridge_cli/install.ps1'
      : 'https://creator.douyin.com/doubridge/interact_bridge_cli/install.sh';
    const targetDir = isWin ? '%LOCALAPPDATA%\\Programs\\douyin-interact-bridge-cli' : '~/.local/bin';
    return {
      platform: 'douyin',
      toolName: '抖音小站官方工具 douyin-interact-bridge-cli',
      sourceUrl,
      targetDir,
      mode: upgrade ? 'upgrade' : 'install',
      confirm: {
        body: upgrade
          ? [
              '工具：抖音小站官方工具 douyin-interact-bridge-cli',
              '操作：执行官方自升级（douyin-interact-bridge-cli upgrade）',
              `官方来源：${sourceUrl}`,
              '',
              '升级完成后可继续在插件内校验、上传和真机扫码预览，不会修改游戏文件。',
            ].join('\n')
          : [
              '工具：抖音小站官方工具 douyin-interact-bridge-cli',
              `来源：${sourceUrl}`,
              `位置：${targetDir}`,
              '',
              '安装后可直接在插件内登录、上传并生成抖音 App 真机预览码，不会修改游戏文件。',
            ].join('\n'),
        confirmText: upgrade ? '确认升级' : '确认安装',
      },
    };
  }
  throw new UserError('该平台官方工具已随插件内置，无需额外安装。', 'NOT_INSTALLABLE');
}

function runCommand(command, args, { timeoutMs = INSTALL_TIMEOUT_MS, env = process.env } = {}) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    const child = spawn(command, args, { env, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
    const finish = (extra) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ stdout, stderr, timedOut, ...extra });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch {}
      setTimeout(() => finish({ code: null }), 1500).unref();
    }, timeoutMs);
    child.stdout.setEncoding('utf8').on('data', (chunk) => { if (stdout.length < 256 * 1024) stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { if (stderr.length < 256 * 1024) stderr += chunk; });
    child.on('error', (error) => finish({ code: null, spawnError: error.code || error.message }));
    child.on('close', (code) => finish({ code }));
  });
}

async function fetchBuffer(url, { maxBytes = MAX_DOWNLOAD_BYTES, timeoutMs = 120_000, fetchImpl = globalThis.fetch } = {}) {
  if (typeof fetchImpl !== 'function') throw new UserError('当前 Node 运行环境不支持网络下载。', 'NO_FETCH');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { redirect: 'follow', signal: controller.signal });
    if (!res.ok) throw new UserError(`下载官方工具失败（HTTP ${res.status}），请检查网络后重试。`, 'DOWNLOAD_FAILED');
    if (res.url && !/^https:\/\//i.test(res.url)) throw new UserError('官方下载跳转地址不是 HTTPS，已停止安装。', 'UNSAFE_URL');
    const chunks = [];
    let total = 0;
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) throw new UserError('官方下载包体积超出预期，已停止安装。', 'TOO_LARGE');
        chunks.push(Buffer.from(value));
      }
      return Buffer.concat(chunks, total);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) throw new UserError('官方下载包体积超出预期，已停止安装。', 'TOO_LARGE');
    return buf;
  } catch (error) {
    if (error instanceof UserError) throw error;
    throw new UserError(`下载官方工具失败：${T.redact(error?.message || '网络超时').slice(0, 160)}`, 'DOWNLOAD_FAILED');
  } finally {
    clearTimeout(timer);
  }
}

async function extractZip(zipPath, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  if (T.WINDOWS) {
    const ps = T.which('powershell') || 'powershell.exe';
    const cmd = `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`;
    const r = await runCommand(ps, ['-NoProfile', '-NonInteractive', '-Command', cmd], { timeoutMs: 90_000 });
    if (r.code !== 0) throw new UserError(`解压官方压缩包失败：${T.redact(r.stderr || r.stdout).slice(0, 180)}`, 'EXTRACT_FAILED');
    return;
  }
  const unzip = T.which('unzip') || (fs.existsSync('/usr/bin/unzip') ? '/usr/bin/unzip' : null);
  if (unzip) {
    const r = await runCommand(unzip, ['-oq', zipPath, '-d', destDir], { timeoutMs: 90_000 });
    if (r.code === 0) return;
  }
  if (process.platform === 'darwin' && fs.existsSync('/usr/bin/ditto')) {
    const r = await runCommand('/usr/bin/ditto', ['-x', '-k', zipPath, destDir], { timeoutMs: 90_000 });
    if (r.code === 0) return;
  }
  throw new UserError('未能解压官方压缩包（缺少 unzip 工具）。', 'EXTRACT_FAILED');
}

async function installButler(spec, { fetchImpl = globalThis.fetch } = {}) {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-install-butler-'));
  try {
    const zipPath = path.join(tmpRoot, 'butler.zip');
    const stageDir = path.join(tmpRoot, 'stage');
    const bytes = await fetchBuffer(spec.sourceUrl, { maxBytes: MAX_DOWNLOAD_BYTES, fetchImpl });
    if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
      throw new UserError('下载的 butler 安装包不是有效的 ZIP 文件，请稍后重试。', 'INVALID_ARCHIVE');
    }
    fs.writeFileSync(zipPath, bytes);
    await extractZip(zipPath, stageDir);
    const binName = T.WINDOWS ? 'butler.exe' : 'butler';
    const binPath = path.join(stageDir, binName);
    if (!fs.existsSync(binPath)) throw new UserError('解压后未找到 butler 主程序。', 'INVALID_ARCHIVE');
    if (!T.WINDOWS) fs.chmodSync(binPath, 0o755);

    const targetDir = spec.targetDir;
    fs.mkdirSync(path.dirname(targetDir), { recursive: true });
    const backupDir = `${targetDir}.bak-${Date.now()}`;
    const hadOld = fs.existsSync(targetDir);
    if (hadOld) fs.renameSync(targetDir, backupDir);
    try {
      fs.cpSync(stageDir, targetDir, { recursive: true });
      if (!T.WINDOWS) fs.chmodSync(path.join(targetDir, binName), 0o755);
      if (hadOld) fs.rmSync(backupDir, { recursive: true, force: true });
    } catch (error) {
      fs.rmSync(targetDir, { recursive: true, force: true });
      if (hadOld && fs.existsSync(backupDir)) fs.renameSync(backupDir, targetDir);
      throw error;
    }
    const installedBin = path.join(targetDir, binName);
    const ver = await runCommand(installedBin, ['-V'], { timeoutMs: 20_000 });
    return { path: installedBin, version: T.redact((ver.stderr || ver.stdout || '').trim().split(/\r?\n/)[0] || '').slice(0, 80) };
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

async function installRedminitool(spec) {
  const npmBin = T.which('npm', [path.dirname(process.execPath)]);
  if (!npmBin) {
    throw new UserError('本机未检测到 npm，无法自动安装小红书官方工具 redminitool，请先安装 Node.js（22.20+）。', 'NO_NPM');
  }
  const runNpm = (args) => (T.WINDOWS && /\.cmd$/i.test(npmBin)
    ? runCommand(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${npmBin}" ${args.join(' ')}`], { timeoutMs: INSTALL_TIMEOUT_MS })
    : runCommand(npmBin, args, { timeoutMs: INSTALL_TIMEOUT_MS }));
  let r = await runNpm(['install', '-g', spec.packageName]);
  if (r.code !== 0 && !T.WINDOWS && /EACCES|EPERM|permission denied/i.test(`${r.stderr || ''}\n${r.stdout || ''}`)) {
    const userPrefix = path.join(os.homedir(), '.npm-global');
    fs.mkdirSync(userPrefix, { recursive: true });
    r = await runNpm(['install', '-g', '--prefix', userPrefix, spec.packageName]);
  }
  if (r.code !== 0) {
    const detail = T.redact(r.stderr || r.stdout || (r.timedOut ? '安装超时' : '安装失败')).trim().slice(0, 220);
    throw new UserError(`安装小红书官方工具失败：${detail}`, 'INSTALL_FAILED');
  }
  return { version: '' };
}

async function runOfficialScript(spec, { fetchImpl = globalThis.fetch } = {}) {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-install-cli-'));
  try {
    const bytes = await fetchBuffer(spec.sourceUrl, { maxBytes: MAX_SCRIPT_BYTES, timeoutMs: 60_000, fetchImpl });
    const text = bytes.toString('utf8');
    if (!text.trim() || text.includes('\0')) throw new UserError('官方安装脚本内容异常，已停止安装。', 'INVALID_SCRIPT');
    const isWin = T.WINDOWS;
    const scriptPath = path.join(tmpRoot, isWin ? 'install.ps1' : 'install.sh');
    fs.writeFileSync(scriptPath, text, { mode: 0o700 });
    const r = isWin
      ? await runCommand(T.which('powershell') || 'powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath], { timeoutMs: INSTALL_TIMEOUT_MS })
      : await runCommand(T.which('bash') || '/bin/bash', [scriptPath], { timeoutMs: INSTALL_TIMEOUT_MS });
    if (r.code !== 0) {
      const detail = T.redact(r.stderr || r.stdout || (r.timedOut ? '安装超时' : '安装脚本返回失败')).trim().slice(0, 220);
      throw new UserError(`安装${spec.toolName}失败：${detail}`, 'INSTALL_FAILED');
    }
    return { version: '' };
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

async function installPlatformTool(platformId, { upgrade = false, find, fetchImpl = globalThis.fetch } = {}) {
  const spec = describeToolInstall(platformId, { upgrade });
  let installed = null;
  if (platformId === 'itch') {
    installed = await installButler(spec, { fetchImpl });
  } else if (platformId === 'xiaohongshu') {
    installed = await installRedminitool(spec);
  } else if (platformId === 'bilibili') {
    installed = await runOfficialScript(spec, { fetchImpl });
  } else if (platformId === 'douyin') {
    const existing = typeof find === 'function' ? find() : null;
    if (upgrade && existing) {
      const up = await T.run(existing, ['upgrade', '--json'], { timeoutMs: INSTALL_TIMEOUT_MS });
      if (up.code !== 0 && up.code !== 3) {
        await runOfficialScript(spec, { fetchImpl });
      }
      installed = { path: existing.path, version: '' };
    } else {
      installed = await runOfficialScript(spec, { fetchImpl });
    }
  }
  const found = typeof find === 'function' ? find() : null;
  if (!found && !installed?.path) {
    throw new UserError(`${spec.toolName}已执行安装，但未在常见路径检测到可执行文件，请检查 PATH 后刷新重试。`, 'INSTALL_NOT_FOUND');
  }
  return {
    ok: true,
    platform: platformId,
    mode: spec.mode,
    toolName: spec.toolName,
    path: found?.path || installed?.path || null,
    version: installed?.version || '',
  };
}

module.exports = {
  butlerChannel,
  butlerInstallDir,
  describeToolInstall,
  installPlatformTool,
};
