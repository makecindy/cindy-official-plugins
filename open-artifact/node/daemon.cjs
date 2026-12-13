const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { dependencies: [{ version }] } = require('../binary-dependencies.json');

const home = process.argv[2];
if (typeof home !== 'string' || !path.isAbsolute(home)) throw new Error('Missing Open Artifact home');
const entry = path.join(home, `runtime-${version}`, 'scripts', 'open-artifacts.mjs');
process.env.OPEN_ARTIFACTS_HOME = home;
process.env.OPEN_ARTIFACTS_RUNTIME_UPDATE = 'off';
process.env.OPEN_ARTIFACTS_NODE_CHILDREN = 'threads';
process.env.OPEN_ARTIFACTS_PUBLISH = 'manual';
process.env.OPEN_ARTIFACTS_PORT = '0';
process.env.OPEN_ARTIFACTS_WORKSPACE_FOLDERS_ONLY = '1';
process.argv = [process.argv[0], entry, 'daemon', 'run'];
import(pathToFileURL(entry).href).catch(() => {
  process.stderr.write('Open Artifact daemon failed to start.\n');
  process.exitCode = 1;
});
