'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { resolveConfigPath, loadConfig, configStatus, stateFilename } = require('../../cindy-hooks/node/paths.cjs');

const win = { platform: 'win32', home: 'C:\\Users\\A', env: { APPDATA: 'D:\\漫游 配置', USERPROFILE: 'C:\\Users\\A' } };
const mac = { platform: 'darwin', home: '/Users/A', env: {} };
const linux = { platform: 'linux', home: '/home/a', env: { XDG_CONFIG_HOME: '/srv/config' } };

test('all desktop platforms use .cindy-hooks in the user home for their default registration', () => {
  assert.equal(resolveConfigPath(''), path.join(os.homedir(), '.cindy-hooks', 'hooks.json'));
  assert.equal(resolveConfigPath('', win), 'C:\\Users\\A\\.cindy-hooks\\hooks.json');
  assert.equal(resolveConfigPath(null, { ...win, env: {} }), 'C:\\Users\\A\\.cindy-hooks\\hooks.json');
  assert.equal(resolveConfigPath(undefined, mac), '/Users/A/.cindy-hooks/hooks.json');
  assert.equal(resolveConfigPath('', linux), '/home/a/.cindy-hooks/hooks.json');
  assert.equal(resolveConfigPath('', { ...linux, env: {} }), '/home/a/.cindy-hooks/hooks.json');
});

test('custom paths expand available variables and home without invoking a shell', () => {
  assert.equal(resolveConfigPath('%appdata%/My Hooks/hooks.json', win), 'D:\\漫游 配置\\My Hooks\\hooks.json');
  assert.equal(resolveConfigPath('~\\Scripts\\HOOKS.JSON', win), 'C:\\Users\\A\\Scripts\\HOOKS.JSON');
  assert.equal(resolveConfigPath('~/目录/hooks.json', mac), '/Users/A/目录/hooks.json');
  assert.equal(resolveConfigPath('$XDG_CONFIG_HOME/记录/hooks.json', linux), '/srv/config/记录/hooks.json');
  assert.equal(resolveConfigPath('${XDG_CONFIG_HOME}/$(echo untouched)/hooks.json', linux), '/srv/config/$(echo untouched)/hooks.json');
});

test('relative paths, missing environment, UNC paths and wrong filenames are reported', () => {
  for (const [input, opts, code] of [
    ['C:hooks.json', win, 'LOCAL_PATH_REQUIRED'], ['\\\\nas\\share\\hooks.json', win, 'LOCAL_PATH_REQUIRED'],
    ['%NO_SUCH%\\hooks.json', win, 'ENV_UNDEFINED'], ['$NO_SUCH/hooks.json', linux, 'ENV_UNDEFINED'],
    ['scripts/hooks.json', mac, 'LOCAL_PATH_REQUIRED'], ['/tmp/hooks.txt', linux, 'HOOKS_JSON_REQUIRED'],
    ['/tmp/HOOKS.JSON', linux, 'HOOKS_JSON_REQUIRED'], ['/tmp/\0/hooks.json', mac, 'INVALID_PATH'],
  ]) assert.throws(() => resolveConfigPath(input, opts), {hookCode: code});
});

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cindy paths '));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const options = {home: dir, env: { LOCALAPPDATA: dir, XDG_STATE_HOME: dir }};
  return { dir, options, file: resolveConfigPath('', options) };
}

test('a missing default uses the bundle until the user creates the file, then reloads every read', async t => {
  const {file, options} = await fixture(t);
  const initial = await configStatus('', options);
  assert.deepEqual(initial, {ok: true, source: 'builtin', configPath: file, defaultPath: file,
    readable: false, parsed: false, platform: process.platform});
  await assert.rejects(fs.stat(file), {code: 'ENOENT'});
  const missing = await configStatus(file, options);
  assert.equal(missing.code, 'CONFIG_NOT_FOUND');
  assert.equal(missing.source, 'custom');

  await fs.mkdir(path.dirname(file), { recursive: true });
  const first = {hooks: {}};
  await fs.writeFile(file, '\uFEFF' + JSON.stringify(first) + '\r\n');
  assert.deepEqual(await loadConfig('', options), {source: 'default', path: file, cwd: path.dirname(file), config: first});
  const second = {hooks: {HarnessEvent: [{hooks: [{type: 'command', command: 'echo', args: ['中文 参数']}]}]}};
  await fs.writeFile(file, JSON.stringify(second));
  assert.deepEqual((await loadConfig(file, options)).config, second);
});

test('invalid default files report their actual failure and never run built-in commands', async t => {
  const {file, options} = await fixture(t);
  await fs.mkdir(path.dirname(file), { recursive: true });
  for (const [bytes, code] of [
    ['{', 'INVALID_JSON'], [Buffer.from([0xff]), 'INVALID_JSON'],
    ['{}', 'INVALID_CONFIG'], [JSON.stringify({ hooks: { HarnessEvent: [{hooks: [{type: 'command', command: 'x', args: [3]}]}] } }), 'INVALID_CONFIG'],
    [JSON.stringify({ hooks: { TaskStateChanged: [{ hooks: Array(17).fill({type: 'command', command: 'x'}) }] } }), 'TOO_MANY_HOOKS'],
    [' '.repeat(65537), 'CONFIG_TOO_LARGE'],
  ]) {
    await fs.writeFile(file, bytes);
    const status = await configStatus('', options);
    assert.equal(status.ok, false);
    assert.equal(status.source, 'default');
    assert.equal(status.code, code);
    assert.equal(status.readable, true);
    assert.equal(status.parsed, false);
    await assert.rejects(loadConfig('', options), {hookCode: code});
  }
  await fs.unlink(file);
  await fs.mkdir(file);
  assert.equal((await configStatus(file, options)).code, 'CONFIG_NOT_FILE');
});

test('receiver state lives in a separate OS-local directory with distinct filenames', async t => {
  const {dir, options} = await fixture(t);
  const base = process.platform === 'darwin' ? path.join(dir, 'Library', 'Application Support', 'Cindy-Hooks') :
    path.join(dir, process.platform === 'win32' ? 'Cindy-Hooks' : 'cindy-hooks');
  const builtin = await stateFilename(true, options);
  const custom = await stateFilename(false, options);
  assert.equal(path.dirname(builtin), await fs.realpath(base));
  assert.equal(custom, path.join(path.dirname(builtin), 'receiver-state.json'));
  assert.equal(path.basename(builtin), 'state.json');
  assert.deepEqual(await fs.readdir(base), []);
});

test('dangling default symlinks are reported as invalid paths, without fallback', {skip: process.platform === 'win32'}, async t => {
  const {file, options} = await fixture(t);
  await fs.mkdir(path.dirname(file), {recursive: true});
  await fs.symlink('missing-target', file);
  const result = await configStatus('', options);
  assert.equal(result.source, 'default');
  assert.equal(result.ok, false);
  assert.equal(result.code, 'CONFIG_DANGLING_LINK');
  await assert.rejects(loadConfig('', options), {hookCode: 'CONFIG_DANGLING_LINK'});
});

for (const platform of ['darwin', 'linux']) {
  test(platform + ' never creates a state directory beneath a network mount or redirected home', async () => {
    // Real stateFilename against a synthetic mount namespace: no NAS access.
    const vm = require('node:vm');
    const source = await fs.readFile(path.join(__dirname, '../../cindy-hooks/node/paths.cjs'), 'utf8');
    const local = new Set(['/home', '/net', '/net/private share']);
    const writes = [];
    const mockFs = {
      realpath: async dir => {
        if (dir === '/home/guest') return '/net/private share';
        if (local.has(dir)) return dir;
        throw Object.assign(new Error('missing'), {code: 'ENOENT'});
      },
      mkdir: async dir => { writes.push(dir); local.add(dir); },
      statfs: async () => ({type: 0x6969}),
      readFile: async () => '1 0 8:1 / / rw - ext4 /dev/sda rw\n2 1 0:1 / /net/private\\040share rw - nfs server:/folder rw\n',
    };
    const mount = (_command, _args, _options, cb) => cb(null, {
      stdout: '/dev/disk1 on / (apfs, local, journaled)\n//server/folder on /net/private share (smbfs, nodev, nosuid)\n',
    });
    const mod = { exports: {} };
    vm.runInNewContext(source, {
      module: mod, __dirname: '/package/node', process: {platform, env: {}},
      require(name) {
        if (name === 'node:fs/promises') return mockFs;
        if (name === 'node:path') return path.posix;
        if (name === 'node:os') return {homedir: () => '/home/guest'};
        if (name === 'node:child_process') return {execFile: mount};
        return require(name);
      },
    });
    await assert.rejects(mod.exports.stateFilename(true), {hookCode:'LOCAL_PATH_REQUIRED'});
    assert.deepEqual(writes, []);
  });
}

test('explicit absent registration reports CONFIG_NOT_FOUND', async t => {
  const {file, options} = await fixture(t);
  await fs.mkdir(path.dirname(file), {recursive: true});
  const result = await configStatus(file, options);
  assert.equal(result.source, 'custom');
  assert.equal(result.ok, false);
  assert.equal(result.code, 'CONFIG_NOT_FOUND');
  await assert.rejects(loadConfig(file, options), {hookCode: 'CONFIG_NOT_FOUND'});
});

test('dangling registration parent reports CONFIG_DANGLING_LINK', {skip: process.platform === 'win32'}, async t => {
  const {file, options} = await fixture(t);
  await fs.symlink('missing-directory', path.dirname(file));
  for (const [input, source] of [['', 'default'], [file, 'custom']]) {
    const result = await configStatus(input, options);
    assert.equal(result.source, source);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'CONFIG_DANGLING_LINK');
    await assert.rejects(loadConfig(input, options), {hookCode: 'CONFIG_DANGLING_LINK'});
  }
});
