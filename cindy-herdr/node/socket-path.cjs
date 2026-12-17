'use strict';

const os = require('node:os');
const path = require('node:path');

// Herdr 在 Windows 上把 socket 路径写成 marker 文件，实际传输走同名的
// 命名管道（\\.\pipe\<socket path>）。Node 的 net 模块需要显式使用这个端点，
// 直接连接 marker 文件会得到 ENOTSOCK。
function defaultSocketPath(env, platform, home) {
  env = env || process.env;
  platform = platform || process.platform;
  home = home || os.homedir();
  const pathApi = platform === 'win32' ? path.win32 : path.posix;

  if (env.HERDR_SOCKET_PATH) return env.HERDR_SOCKET_PATH;

  let base;
  if (env.XDG_CONFIG_HOME) {
    base = pathApi.join(env.XDG_CONFIG_HOME, 'herdr');
  } else if (platform === 'win32') {
    base = pathApi.join(env.APPDATA || pathApi.join(home, 'AppData', 'Roaming'), 'herdr');
  } else {
    base = pathApi.join(home, '.config', 'herdr');
  }

  if (env.HERDR_SESSION) {
    return pathApi.join(base, 'sessions', env.HERDR_SESSION, 'herdr.sock');
  }
  return pathApi.join(base, 'herdr.sock');
}

function socketEndpoint(socketPath, platform) {
  platform = platform || process.platform;
  if (platform !== 'win32') return socketPath;
  if (/^\\\\\.\\pipe\\/i.test(socketPath)) return socketPath;
  return '\\\\.\\pipe\\' + socketPath;
}

module.exports = { defaultSocketPath, socketEndpoint };
