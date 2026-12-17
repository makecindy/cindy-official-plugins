'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');

function check(ok) {
  if (!ok) throw new Error('Invalid AReaL session state');
}

function privateDir(parent, name, create = true) {
  const dir = path.join(parent, name);
  if (create) {
    try { fs.mkdirSync(dir, { mode: 0o700 }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  const stat = fs.lstatSync(dir);
  check(stat.isDirectory() && stat.uid === process.getuid() && !(stat.mode & 0o077));
  return dir;
}

// OpenAI routes have no managed profile argument. Use the installed module,
// never the process cwd, HOME, or a directory supplied by an ACP client.
function storageRoot(install = __dirname) {
  const dir = fs.realpathSync(install);
  check(path.basename(dir) === 'areal-acp');
  const parent = path.dirname(dir);
  const namespaced = path.basename(path.dirname(parent)) === '_ns';
  const brain = namespaced ? path.dirname(path.dirname(parent)) : parent;
  const owner = path.dirname(brain);
  check(path.basename(brain) === 'cindy-brain' && /^[0-9a-f]{20}$/.test(path.basename(owner))
    && path.basename(path.dirname(owner)) === 'owners');
  const namespace = namespaced ? path.basename(parent) : '_root';
  check(/^(_root|[a-z0-9][a-z0-9_-]*)$/.test(namespace));
  return privateDir(privateDir(owner, 'areal-acp'), namespace);
}

function indexFile(root, id) {
  check(typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id));
  return path.join(root, createHash('sha256').update(id).digest('hex') + '.json');
}

function session(root, workspace, id) {
  check(typeof workspace === 'string' && path.isAbsolute(workspace));
  const cwd = fs.realpathSync(workspace);
  check(fs.statSync(cwd).isDirectory() && !inside(cwd, root) && !inside(root, cwd));
  if (id !== undefined) {
    const file = indexFile(root, id);
    check(fs.lstatSync(file).isFile());
    const item = JSON.parse(fs.readFileSync(file, 'utf8'));
    check(item.root === root && item.id === id && item.cwd === cwd && /^[0-9a-f-]{36}$/.test(item.key));
    return { cwd, dir: privateDir(root, item.key, false) };
  }
  const key = randomUUID();
  const dir = privateDir(root, key);
  return {
    cwd, dir,
    register(sessionId) {
      const file = indexFile(root, sessionId);
      const tmp = path.join(dir, 'registration');
      fs.writeFileSync(tmp, JSON.stringify({ id: sessionId, key, cwd, root }), { flag: 'wx', mode: 0o600 });
      try { fs.linkSync(tmp, file); }
      finally { fs.unlinkSync(tmp); }
    },
  };
}

function inside(base, file) {
  return file === base || file.startsWith(base.endsWith(path.sep) ? base : base + path.sep);
}

function route(env) {
  const model = env.CINDY_HOST_MODEL_ID;
  const token = env.CINDY_HOST_MODEL_PROXY_TOKEN;
  const raw = env.CINDY_HOST_MODEL_PROXY_URL;
  check(env.CINDY_HOST_MODEL_PROTOCOL === 'openai-chat' && typeof raw === 'string'
    && /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}(?:\/[A-Za-z0-9_-]+)*\/?$/.test(raw));
  const url = new URL(raw);
  check(url.port && typeof model === 'string' && /^[\x21-\x7e]{1,256}$/.test(model)
    && typeof token === 'string' && /^[\x21-\x7e]{1,4096}$/.test(token));
  return { model, token, endpoint: raw.replace(/\/$/, '') + '/chat/completions' };
}

function launchConfig(dir, target) {
  // A competing resume must never rewrite the active process's endpoint.
  const file = path.join(dir, randomUUID() + '.toml');
  const name = JSON.stringify(target.model);
  fs.writeFileSync(file, [
    'schema_version = 1', '[model]', 'catalog_version = 1', 'provider = "local"', 'name = ' + name,
    '[model.providers.local]', 'name = "Cindy"', 'endpoint = ' + JSON.stringify(target.endpoint),
    'protocol = "chat-completions"', 'enabled = true', 'api_key_env = "AREAL_PROXY_KEY"',
    'models = [{ id = ' + name + ', enabled = true, parameters = {} }]', '',
  ].join('\n'), { mode: 0o600, flag: 'wx' });
  return file;
}

module.exports = { storageRoot, session, route, launchConfig, inside };
