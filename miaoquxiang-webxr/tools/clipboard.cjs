const path = require('node:path');
const { execFile } = require('node:child_process');

// Fixed program only. The address travels on stdin, never as PowerShell code.
const script = [
  "$ErrorActionPreference = 'Stop'",
  "$ProgressPreference = 'SilentlyContinue'",
  'try {',
  '[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)',
  '[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)',
  '$shareUrl = [Console]::In.ReadToEnd()',
  'Set-Clipboard -Value $shareUrl',
  "if ((Get-Clipboard -Raw) -cne $shareUrl) { throw 'CLIPBOARD_CONTENT_MISMATCH' }",
  "[Console]::Out.Write('CLIPBOARD_COPIED')",
  '} catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }',
].join('\n');

async function writeClipboard(text, execute = execFile) {
  if (process.platform !== 'win32') throw Object.assign(new Error('一键复制当前仅支持 Windows。'), { code: 'CLIPBOARD_UNSUPPORTED' });
  const executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
  await new Promise((resolve, reject) => {
    let inputError;
    const child = execute(executable, ['-NoProfile', '-NonInteractive', '-STA', '-WindowStyle', 'Hidden',
      '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { windowsHide: true, encoding: 'utf8', timeout: 8000, maxBuffer: 64 * 1024 }, (error, stdout, stderr) => {
      if (error || inputError || stdout !== 'CLIPBOARD_COPIED') {
        const reason = (stderr || inputError?.message || error?.message || 'CLIPBOARD_ACK_MISSING').trim().slice(0, 1500);
        process.stderr.write('LAN_CLIPBOARD_UNCONFIRMED ' + reason + '\n');
        reject(Object.assign(new Error('未能确认地址复制成功。可重新点击，或点选地址后按 Ctrl+C。\n' + reason),
          { code: 'CLIPBOARD_COPY_UNCONFIRMED', details: { systemCode: error?.code || inputError?.code, reason } }));
      } else resolve();
    });
    child.stdin.on('error', error => { inputError = error; });
    child.stdin.end(text, 'utf8');
  });
}

module.exports = { writeClipboard };
