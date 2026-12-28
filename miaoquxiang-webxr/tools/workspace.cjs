const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { fail, projectDir, readState, createProject } = require('./project.cjs');

const execFileAsync = promisify(execFile);

function runPowerShell(script, options = {}) {
  const executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const command = ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];
  return execFileAsync(executable, command, { windowsHide: true, encoding: 'utf8', timeout: 8000, ...options });
}

async function documentsFolder() {
  if (process.platform !== 'win32') {
    const home = os.homedir();
    const documents = path.join(home, 'Documents');
    return fs.statSync(documents, { throwIfNoEntry: false })?.isDirectory() ? documents : home;
  }
  const script = [
    '$ErrorActionPreference = "Stop"',
    '[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)',
    '[Console]::Write([Environment]::GetFolderPath([Environment+SpecialFolder]::MyDocuments))',
  ].join('\n');
  let stdout;
  try {
    ({ stdout } = await runPowerShell(script));
  } catch (error) {
    fail('DOCUMENTS_UNAVAILABLE', '无法读取 Windows「文档」的位置，请选择一个保存文件夹。', { systemCode: error.code });
  }
  if (!path.isAbsolute(stdout)) fail('DOCUMENTS_UNAVAILABLE', 'Windows 未返回「文档」的位置，请选择一个保存文件夹。');
  return stdout;
}

async function openFolderInFileManager(dir) {
  try {
    if (process.platform === 'win32') {
      const script = [
        "$ErrorActionPreference = 'Stop'",
        '[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)',
        '$webxrFolder = Get-Item -LiteralPath $env:MIAOQUXIANG_WEBXR_WORK_DIRECTORY -Force',
        "if (!$webxrFolder.PSIsContainer) { throw 'WORK_FOLDER_NOT_A_DIRECTORY' }",
        'Invoke-Item -LiteralPath $webxrFolder.FullName',
      ].join('\n');
      await runPowerShell(script, { env: { ...process.env, MIAOQUXIANG_WEBXR_WORK_DIRECTORY: dir } });
    } else {
      const executable = process.platform === 'darwin' ? '/usr/bin/open' : 'xdg-open';
      await execFileAsync(executable, [dir], { encoding: 'utf8', timeout: 8000 });
    }
  } catch (error) {
    fail('WORK_FOLDER_OPEN_FAILED', '无法打开文件资源管理器。请检查路径和访问权限后重试。', {
      dir, systemCode: error.code, reason: (error.stderr || error.message).trim().slice(0, 1500),
    });
  }
}

function existingFolder(dir) {
  try {
    const actual = projectDir(dir);
    if (fs.statSync(actual).isDirectory()) return actual;
  } catch (error) {
    fail('WORK_FOLDER_UNAVAILABLE', '无法使用这个文件夹，请检查其位置或访问权限。', { dir, systemCode: error.code });
  }
  fail('WORK_FOLDER_UNAVAILABLE', '请选择一个文件夹。', { dir });
}

function workName(title) {
  const name = typeof title === 'string' ? title.trim() : '';
  if (!name || name.length > 50) fail('WORK_NAME_INVALID', '请输入 1 至 50 个字的作品名称。');
  if (/[<>:"/\\|?*\u0000-\u001F]/.test(name) || name.endsWith('.') ||
    /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³]) *(?:\.|$)/i.test(name)) {
    fail('WORK_NAME_INVALID', '作品名称需要能用作 Windows 文件夹名，请修改名称。');
  }
  return name;
}

function openWork({ dir }) {
  const actual = existingFolder(dir);
  if (!fs.lstatSync(path.join(actual, 'index.html'), { throwIfNoEntry: false })?.isFile()) {
    fail('WORK_INDEX_MISSING', '该文件夹没有作品入口 index.html，请选择作品文件夹。', { dir: actual });
  }
  return { dir: actual, template: readState(actual).template };
}

function workspaceMethods(getDocuments = documentsFolder, openFolder = openFolderInFileManager) {
  return {
    'workspace/platform': () => ({ platform: process.platform }),
    'workspace/default': async () => ({ dir: path.join(existingFolder(await getDocuments()), '妙趣象作品') }),
    'workspace/folder': ({ dir }) => ({ dir: existingFolder(dir) }),
    'workspace/open': openWork,
    'workspace/open-in-explorer': async ({ dir }) => {
      const actual = existingFolder(dir);
      await openFolder(actual);
      return { dir: actual };
    },
    'workspace/create': async ({ parent, useDocuments, title, template, creationId }) => {
      const name = workName(title);
      if (typeof creationId !== 'string' || !/^[\da-f-]{36}$/i.test(creationId)) {
        fail('WORK_CREATION_INVALID', '找不到这次作品创建记录，请重新打开工作台。');
      }
      if (useDocuments) {
        const documents = existingFolder(await getDocuments());
        if (path.join(documents, '妙趣象作品') !== parent) {
          fail('WORK_FOLDER_CHANGED', '默认保存位置已变化，请重新选择保存文件夹。');
        }
        try {
          fs.mkdirSync(parent, { recursive: true });
        } catch (error) {
          fail('WORK_FOLDER_UNAVAILABLE', '无法创建「妙趣象作品」文件夹，请选择其他保存位置。', { dir: parent, systemCode: error.code });
        }
      }
      const dir = path.join(existingFolder(parent), name);
      return createProject({ dir, template, creationId });
    },
  };
}

module.exports = { workspaceMethods };
