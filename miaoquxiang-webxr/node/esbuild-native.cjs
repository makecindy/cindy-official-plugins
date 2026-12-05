const fs = require('node:fs');
const path = require('node:path');

function esbuildBinary(platform = process.platform, arch = process.arch) {
  if (!['win32', 'darwin', 'linux'].includes(platform) || !['x64', 'arm64'].includes(arch)) {
    throw Object.assign(new Error(`esbuild is unavailable on ${platform}/${arch}.`), { code: 'ESBUILD_PLATFORM_UNSUPPORTED' });
  }
  const directory = (platform === 'win32' ? 'windows' : platform) + '-' + arch;
  return path.join('vendor', 'esbuild', directory, platform === 'win32' ? 'esbuild.exe' : 'esbuild');
}

let prepared = false;
function prepareEsbuild() {
  if (prepared) return;
  const binary = path.resolve(__dirname, '..', esbuildBinary());
  try {
    const mode = fs.lstatSync(binary);
    if (!mode.isFile()) throw new Error('Expected a regular file');
    // Some host extractors do not preserve ZIP permissions.
    if (process.platform !== 'win32' && !(mode.mode & 0o100)) fs.chmodSync(binary, mode.mode | 0o100);
    fs.accessSync(binary, fs.constants.X_OK);
  } catch (error) {
    throw Object.assign(new Error(`${binary}: ${error.message}`), { code: 'ESBUILD_UNAVAILABLE' });
  }
  process.env.ESBUILD_BINARY_PATH = binary;
  prepared = true;
}

module.exports = { esbuildBinary, prepareEsbuild };
