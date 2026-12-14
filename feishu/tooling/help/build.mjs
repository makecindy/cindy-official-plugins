import { build } from 'esbuild';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { INVITATION_VERSION } from './core.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const source = 'tooling/help/';
const check = process.argv.includes('--check');

// Only our invitation source is bundled. Host APIs and MCP Apps remain Host-owned.
const bundle = await build({ absWorkingDir: root, entryPoints: [source + 'entry.mjs'], bundle: true,
  format: 'iife', globalName: 'FeishuHelp', platform: 'browser', target: 'chrome120',
  outfile: 'modules/helping.js', write: false, metafile: true });
const external = Object.keys(bundle.metafile.inputs).filter(path => !path.replaceAll('\\', '/').startsWith(source));
if (external.length) throw new Error(`Unexpected bundled dependencies: ${external.join(', ')}`);
const helping = bundle.outputFiles[0].text;
const pageScript = (await readFile(new URL('./page.mjs', import.meta.url), 'utf8'))
  .replace('__INVITATION_VERSION__', () => JSON.stringify(INVITATION_VERSION));
const page = (await readFile(new URL('./page.html', import.meta.url), 'utf8'))
  .replace('/* PAGE_SCRIPT */', () => pageScript);
for (const [relative, output] of [['modules/helping.js', helping], ['ui/help.html', page]]) {
  const file = new URL('../../' + relative, import.meta.url);
  if (check) {
    if ((await readFile(file, 'utf8')).replace(/\r\n/g, '\n') !== output.replace(/\r\n/g, '\n')) {
      throw new Error(`${relative} is stale; run node feishu/tooling/help/build.mjs`);
    }
  } else {
    await mkdir(new URL('./', file), { recursive: true });
    await writeFile(file, output);
  }
}
execFileSync(process.execPath, ['scripts/assemble.mjs', ...(check ? ['--check'] : [])], { cwd: root, stdio: 'inherit' });
console.log(`Feishu invitation ${INVITATION_VERSION}: ${check ? 'generation verified' : 'generated'}.`);
