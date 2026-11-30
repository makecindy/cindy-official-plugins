const { accessSync, constants, statSync } = require('node:fs');
const { delimiter, isAbsolute, join } = require('node:path');
const { homedir } = require('node:os');

function grokCommand() {
  const name = process.platform === 'win32' ? 'grok.exe' : 'grok';
  const directories = [join(homedir(), '.local', 'bin'), ...(process.env.PATH || '').split(delimiter)];
  for (const directory of directories.filter(isAbsolute)) {
    const path = join(directory, name);
    try {
      accessSync(path, constants.X_OK);
      if (statSync(path).isFile()) return path;
    } catch { /* Try the next PATH entry. */ }
  }
  return null;
}
module.exports = { grokCommand };
