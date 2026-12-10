import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// The filename is an explicit argument in the user's host-owned hook. No
// repository content, checkpoint, API response or agent tool supplies it.
export function selectEvents(rule, file, input) {
  if (rule === 'exceptions') return input.events.map(event => event.id);
  if (rule === 'final') return input.events.filter(event => event.final).map(event => event.id);
  if (rule !== 'custom') throw new Error('Custom rule requires an absolute .cjs file in the automation hook');
  return runLocalRule(file, input, 'actions-rules');
}

export function runLocalRule(file, input, directoryName) {
  if (!file || !path.isAbsolute(file) || !file.endsWith('.cjs')) {
    throw new Error('Custom rule requires an absolute .cjs file in the automation hook');
  }
  const directory = path.join(os.homedir(), '.config', 'cindy', directoryName);
  if (path.dirname(file) !== directory || fs.realpathSync(file) !== path.join(fs.realpathSync(os.homedir()), '.config', 'cindy', directoryName, path.basename(file)) || !fs.statSync(file).isFile()) {
    throw new Error('Choose a local rule in ~/.config/cindy/' + directoryName);
  }
  if (!input.events.length) return [];
  const child = spawnSync(process.execPath, [file], {
    cwd: directory, env: {}, input: JSON.stringify(input), encoding: 'utf8', timeout: 3000,
    killSignal: 'SIGKILL', maxBuffer: 65536, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
  });
  if (child.error || child.signal) throw new Error('Rule timed out or could not run');
  if (child.status === 2) return [];
  if (child.status !== 0) throw new Error('Rule exited with status ' + child.status);
  const ids = JSON.parse(child.stdout).allow;
  const candidates = new Set(input.events.map(event => event.id));
  if (!Array.isArray(ids) || ids.length > candidates.size || ids.some(id => !candidates.has(id))) {
    throw new Error('Rule must return allow containing candidate event IDs');
  }
  return [...new Set(ids)];
}
