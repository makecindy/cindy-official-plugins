/** 将手写入口、生成的直通操作和模块组装为 Cindy 沙箱运行文件。 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';

const pluginDir = new URL('../', import.meta.url);
const mainPath = new URL('main.js', pluginDir);
const genOpsPath = new URL('tooling/gen-ops.js', pluginDir);
const modulesDir = new URL('modules/', pluginDir);
const entry = 'dist/plugin.js';
const outputPath = new URL(entry, pluginDir);
const marker = '// <GEN_OPS>';
const readText = (path) => readFileSync(path, 'utf8').replace(/\r\n?/g, '\n');

const { entry: manifestEntry } = JSON.parse(readText(new URL('ghost.json', pluginDir)));
if (manifestEntry !== entry) {
  throw new Error(`ghost.json 的 entry 必须指向组装产物 ${entry}`);
}

const main = readText(mainPath).trimEnd();
const parts = main.split(`\n${marker}\n`);
if (parts.length !== 2) {
  throw new Error(`main.js 必须有且只有一行 ${marker}`);
}

// 在内置操作之后注册直通操作，然后按原有文件名顺序加载增量模块。
const moduleNames = readdirSync(modulesDir, { withFileTypes: true })
  .filter((file) => file.isFile() && file.name.endsWith('.js'))
  .map((file) => file.name)
  .sort();
const output = [
  '// 由 feishu/scripts/assemble.mjs 生成，请勿手改。',
  parts[0],
  readText(genOpsPath).trimEnd(),
  parts[1],
  ...moduleNames.map((name) => readText(new URL(name, modulesDir)).trimEnd()),
].join('\n\n') + '\n';

if (process.argv.includes('--check')) {
  if (!existsSync(outputPath) || readFileSync(outputPath, 'utf8') !== output) {
    throw new Error(`${entry} 已过期，请运行 node feishu/scripts/assemble.mjs`);
  }
  console.log(`校验通过：${entry} 已是最新组装版本（${moduleNames.length} 个模块）。`);
} else {
  mkdirSync(new URL('./', outputPath), { recursive: true });
  writeFileSync(outputPath, output, 'utf8');
  console.log(`已组装 ${entry}（${moduleNames.length} 个模块）。`);
}
