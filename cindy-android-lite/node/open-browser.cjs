'use strict';

const { execFile } = require('node:child_process');
const path = require('node:path');

function openBrowser(url) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'http:' || parsed.hostname !== '127.0.0.1' || !parsed.port || parsed.username || parsed.password ||
      !/^\/launch\/[a-f0-9]{48}$/.test(parsed.pathname) || parsed.search || parsed.hash) {
    throw new Error('Invalid local viewer URL.');
  }
  const [program, args] = process.platform === 'darwin' ? ['/usr/bin/open', [url]]
    : process.platform === 'win32' ? [path.join(process.env.SystemRoot, 'System32', 'rundll32.exe'), ['url.dll,FileProtocolHandler', url]]
      : ['xdg-open', [url]];
  return new Promise((resolve, reject) => {
    execFile(program, args, { windowsHide: true, timeout: 15000 }, error => {
      if (!error) return resolve();
      reject(Object.assign(new Error('Could not open the system browser. Check for an existing tab before retrying.'),
        { code: 'BROWSER_OPEN_FAILED', execution: 'unknown' }));
    });
  });
}

module.exports = { openBrowser };
