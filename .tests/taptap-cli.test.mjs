import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

// These tests cover the worker's decision logic — argument rejection, the write
// confirmation gate, and the read-only gate. Since the plugin reads its whole
// command surface from the CLI (existence, risk, arguments), every test drives
// the worker through the fixture CLI below: CI has no taptap-cli installed, and
// a file that forgets the fixture would fail there while passing on a machine
// that happens to have one. Anything that really runs the CLI is exercised by
// hand against a real installation, not here.

const root = path.resolve(import.meta.dirname, '..');
const workerPath = path.join(root, 'taptap-cli', 'node', 'worker.cjs');
const manifest = JSON.parse(
  fs.readFileSync(path.join(root, 'taptap-cli', 'ghost.json'), 'utf8'),
);

// A stand-in for the installed CLI, so the discovery, risk and argument paths
// can be exercised deterministically (CI has no taptap-cli). It answers the
// four calls the worker makes — `__complete`, `<command> --help`, `schema` and
// `aliases` — with a canned tree shaped like the real one: `ai-image` only
// reachable through completion, `+` subcommands carrying their own risk, and a
// container command (`materials`) whose risk lives on its subcommand.
const FIXTURE_TREE = {
  '': [
    ['app', 'app API operations'],
    ['asset-library', 'asset-library API operations'],
    ['dashboard-stats', 'dashboard-stats API operations'],
    ['development', 'Development assistance'],
    ['rank', 'Query public store rankings'],
    ['stats:get', 'Query dashboard stats metrics'],
    ['materials', 'Inspect local game materials'],
    ['task', 'List, inspect, resume, or cancel long-running upload tasks'],
    ['auth', 'Manage TapTap CLI login credentials'],
    ['help', 'Help about any command'],
    ['profile', 'Manage TapTap account profiles'],
    ['skills', 'List and read the manuals embedded in the CLI'],
    ['feedback', 'Report a CLI problem to the team'],
    ['overview', 'Summarize login, visible developers, and visible games'],
    ['update', 'Update taptap-cli to the latest version'],
    ['upload', 'Upload an image and ingest it into the app asset library'],
    ['upload-apk', 'Upload and create an APK package record'],
    ['upload-pc-package', 'Upload and create a Windows PC package record'],
    ['version', 'Print the CLI version'],
  ],
  app: [
    ['+bind-spark-version', 'Bind a Spark version'],
    ['+readiness', 'Check submission readiness'],
    ['get-mini-app-secret', 'Read the plaintext mini-app secret'],
    ['fail-op', 'Always fails with a structured error'],
    ['partial-op', 'Fails after uploading some items'],
    ['unavail-op', 'Fails with an upstream 5xx after dispatch'],
    ['crash-op', 'Exits non-zero with plain text and no envelope'],
    ['+list', 'List games visible under a developer account'],
    ['create-app', 'Create a game draft'],
    ['submit-app-review', 'Submit app edit for review'],
  ],
  'asset-library': [
    ['ai-image', 'Plan and validate model-generated image materials locally'],
    ['search-assets', 'Search the game asset library by target scene'],
  ],
  'asset-library ai-image': [
    ['+plan', 'Build a model image-generation plan'],
    ['+rules', 'Show the generation rules'],
    ['+validate', 'Validate generated files'],
  ],
  'community-management': [
    ['get-community-moment', 'Get one community moment'],
    ['list-community-moments', 'List community moments'],
  ],
  'game-sign': [
    ['get-game-sign-config', 'Read sign config'],
    ['save-game-sign-award', 'Save a daily award'],
  ],
  'official-message-push': [
    ['get-official-message-push-info', 'Read quota and followers'],
    ['create-official-message-push-task', 'Create a push task'],
  ],
  'whats-new': [
    ['get-whats-new-overview', 'Read capacity and top slots'],
    ['create-whats-new', 'Create a display entry'],
  ],
  'new-version': [
    ['list-new-versions', 'List new-version campaigns'],
  ],
  'image-gallery': [
    ['list-activities', 'List image gallery activities'],
  ],
  'dashboard-stats': [
    ['get-dashboard-stats', 'Query dashboard stats metrics'],
    ['get-dashboard-position-options', 'List the positions a metric accepts'],
  ],
  development: [
    ['docs', 'Read development references'],
    ['preview', 'Preview H5/WebGL or miniapp locally'],
    ['template', 'Render a client template'],
    ['optimize', 'Plan a performance investigation'],
    ['integrate', 'Plan a capability integration'],
    ['troubleshoot', 'Diagnose a development problem'],
    ['build', 'Inspect project build artifacts'],
  ],
  'development troubleshoot': [
    ['debug-feedback', 'Browse or claim debug feedback'],
  ],
  'development preview': [
    ['logs', 'Read preview logs'],
    ['start', 'Start preview server'],
  ],
  rank: [
    ['list-boards', 'List public store boards'],
    ['app', 'Query public store rankings'],
  ],
  materials: [['+inspect', 'Inspect a local directory or archive']],
  skills: [
    ['list', 'List the embedded manuals'],
    ['read', 'Read one embedded manual'],
    ['status', 'Show embedded skills and sync records'],
  ],
  task: [
    ['+get', 'Show one upload task'],
    ['+list', 'List upload tasks'],
    ['+resume', 'Resume an upload task'],
  ],
  profile: [
    ['list', 'List profiles'],
    ['use', 'Select a profile'],
  ],
  auth: [
    ['logout', 'Clear the local credential'],
    ['status', 'Show the current login state'],
  ],
};

// Only commands the real CLI prints a Risk line for. `materials` and `task` are
// containers and print none — their risk lives on the `+` subcommand.
const FIXTURE_RISK = {
  app: 'read',
  'app +list': 'read',
  'app +bind-spark-version': 'write',
  'app +readiness': 'read',
  'app submit-app-review': 'high-risk-write',
  'asset-library ai-image +plan': 'read',
  'asset-library ai-image +rules': 'read',
  'asset-library ai-image +validate': 'read',
  'materials +inspect': 'read',
  'task +list': 'read',
  'task +resume': 'write',
  'development docs': 'read',
  'development template': 'read',
  'development optimize': 'read',
  'development integrate': 'read',
  'development troubleshoot': 'read',
  'development build': 'read',
  'development preview logs': 'read',
  'development preview start': 'read',
  'development troubleshoot debug-feedback': 'write',
  'rank list-boards': 'read',
  'rank app': 'read',
  auth: 'write',
  'auth status': 'read',
  overview: 'read',
  feedback: 'write',
  version: 'read',
  'task +get': 'read',
  'profile use': 'write',
  'auth logout': 'write',
  'app fail-op': 'write',
  'app partial-op': 'write',
  'app unavail-op': 'write',
  'app crash-op': 'write',
  'game-sign save-game-sign-award': 'write',
  'official-message-push create-official-message-push-task': 'write',
  'whats-new create-whats-new': 'write',
  'upload-pc-package': 'write',
};

const FIXTURE_SCHEMA = [
  { name: 'app submit-app-review', description: 'Submit review', _meta: { risk: 'high-risk-write' } },
  { name: 'app create-app', description: 'Create', _meta: { risk: 'write' } },
  { name: 'asset-library search-assets', description: 'Search', _meta: { risk: 'read' } },
  { name: 'community-management list-community-moments', description: 'Community moments', inputSchema: { type: 'object', properties: { moment_intent: { type: 'array', items: { type: 'string' } } } }, _meta: { risk: 'read' } },
  { name: 'game-sign save-game-sign-award', description: 'Save award', inputSchema: { type: 'object', properties: { days: { type: 'integer' } } }, _meta: { risk: 'write' } },
  { name: 'official-message-push create-official-message-push-task', description: 'Create push', inputSchema: { type: 'object', properties: { preview_fingerprint: { type: 'string' } } }, _meta: { risk: 'write' } },
  { name: 'whats-new create-whats-new', description: 'Create display entry', inputSchema: { type: 'object', properties: { top_types: { type: 'array', items: { type: 'string' } } } }, _meta: { risk: 'write' } },
  { name: 'dashboard-stats get-dashboard-stats', description: 'Stats', _meta: { risk: 'read' } },
  { name: 'app get-mini-app-secret', description: 'Read plaintext AppSecret', inputSchema: { type: 'object', properties: {} }, _meta: { risk: 'read' } },
  { name: 'new-version list-new-versions', description: 'List campaigns', inputSchema: { type: 'object', properties: { page_size: { type: 'integer' } } }, _meta: { risk: 'read' } },
  { name: 'image-gallery list-activities', description: 'List activities', inputSchema: { type: 'object', properties: {} }, _meta: { risk: 'read' } },
];

const FIXTURE_ALIASES = [
  { alias: 'stats:get', canonical: 'dashboard-stats get-dashboard-stats', description: 'Stats' },
  { alias: 'app:secret', canonical: 'app get-mini-app-secret', description: 'Secret' },
];

// Flag completions: the CLI answers `__complete <command> --` with the flags
// that command accepts. A command with no children is recognised by having an
// entry here (or by being a leaf the parent lists) — which is how the worker
// tells "a real command with no subcommands" from "an unknown path".
const FIXTURE_FLAGS = {
  version: [['--format', 'output format: json|pretty'], ['--help', 'help for version']],
  'app create-app': [['--data', 'operation input JSON'], ['--dev-id', 'TapTap developer ID'], ['--dry-run', 'preview']],
  'app +list': [['--dev-id', 'TapTap developer ID'], ['--kw', 'filter by app name or identifier'], ['--page-size', 'apps per page']],
};

const FIXTURE_CLI = `#!/usr/bin/env node
const args = process.argv.slice(2);
const tree = ${JSON.stringify(FIXTURE_TREE)};
const risk = ${JSON.stringify(FIXTURE_RISK)};
const schema = ${JSON.stringify(FIXTURE_SCHEMA)};
const aliases = ${JSON.stringify(FIXTURE_ALIASES)};
const flagMap = ${JSON.stringify(FIXTURE_FLAGS)};
const write = (s) => process.stdout.write(s);
if (args[0] === '__complete') {
  const partial = args[args.length - 1];
  const path = args.slice(1, -1).join(' ');
  const entries = partial === '--' ? (flagMap[path] || []) : (tree[path] || []);
  write(entries.map((c) => c[0] + '\\t' + c[1]).join('\\n') + '\\n:0\\nCompletion ended with directive: ShellCompDirectiveNoFileComp\\n');
  process.exit(0);
}
if (args.length && args[args.length - 1] === '--help') {
  const key = args.slice(0, -1).join(' ');
  const level = risk[key];
  write('Usage:\\n  taptap-cli ' + key + ' [flags]\\n' + (level ? '\\nRisk: ' + level + '\\n' : ''));
  process.exit(0);
}
if (args[0] === 'schema') { write(JSON.stringify({ ok: true, data: schema })); process.exit(0); }
if (args[0] === 'aliases') {
  if (process.env.FIXTURE_ALIASES_FAIL) { write('alias listing unavailable'); process.exit(2); }
  write(JSON.stringify({ ok: true, data: { aliases } })); process.exit(0);
}
if (args[1] === 'fail-op') {
  process.stderr.write(JSON.stringify({ ok: false, error: { type: 'validation', subtype: 'invalid_argument', message: 'nope', hint: 'fix it' } }));
  process.exit(2);
}
if (args[1] === 'partial-op') {
  process.stderr.write(JSON.stringify({ ok: false, error: { type: 'api', subtype: 'partial_failure', message: '2 of 3 uploaded' }, data: { uploaded: [{ handle: 'h1' }, { handle: 'h2' }] } }));
  process.exit(2);
}
if (args[1] === 'unavail-op') {
  process.stderr.write(JSON.stringify({ ok: false, error: { type: 'api', subtype: 'server_error', message: 'upstream 503' } }));
  process.exit(3);
}
if (args[1] === 'crash-op') {
  process.stderr.write('panic: connection reset');
  process.exit(4);
}
// Bare \`version\` is the settings status probe. With flags it is just an
// arbitrary command to the control-flag test, which expects the echo below.
if (args.length === 1 && args[0] === 'version') {
  write(JSON.stringify({ ok: true, data: { name: '@taptap/cli', version: '1.2.3', contract: '3' } }));
  process.exit(0);
}
if (args[0] === 'auth' && args[1] === 'login') {
  const notice = process.env.FIXTURE_NOTICE
    ? { update: { current: '1.0.0', latest: '9.9.9', command: 'taptap-cli update' } }
    : null;
  const isWait = args.includes('--device-code');
  if (process.env.FIXTURE_LOGIN_FAIL === (isWait ? 'wait' : 'start')) {
    process.stderr.write(JSON.stringify({
      ok: false,
      error: { type: 'auth', subtype: 'failed', message: 'login failed' },
      ...(notice ? { _notice: notice } : {}),
    }));
    process.exit(2);
  }
  write(JSON.stringify({
    ok: true,
    data: isWait ? {} : {
      verification_url: 'https://example.test/device',
      device_code: 'device-secret',
      expires_at: 1893456000,
      interval: 1,
    },
    ...(notice ? { _notice: notice } : {}),
  }));
  process.exit(0);
}
if (args[0] === 'auth' && args[1] === 'status') {
  write(JSON.stringify({
    ok: true,
    data: process.env.FIXTURE_AUTH_LOGGED_OUT
      ? { hasAccessToken: false, accessTokenExpired: false, offline: true }
      : { hasAccessToken: true, accessTokenExpired: false, offline: true },
  }));
  process.exit(0);
}
write(JSON.stringify({ ok: true, data: { echo: args, workdir: process.cwd() } }));
`;

function makeFakeCli() {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR || '/tmp'), 'taptap-fixture-'));
  const bin = path.join(dir, 'taptap-cli');
  fs.writeFileSync(bin, FIXTURE_CLI, { mode: 0o755 });
  return bin;
}

const fakeCli = makeFakeCli();
const workerSource = fs.readFileSync(workerPath, 'utf8');
const mainSource = fs.readFileSync(path.join(root, 'taptap-cli', 'main.js'), 'utf8');
const settingsSource = fs.readFileSync(path.join(root, 'taptap-cli', 'settings.html'), 'utf8') +
  '\n' + fs.readFileSync(path.join(root, 'taptap-cli', 'settings.js'), 'utf8');

// Every file the package ships, so a rule cannot be satisfied in one file while
// another (settings page, manual, locale) still violates it.
function shippedFiles() {
  const files = [];
  (function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else files.push(full);
    }
  })(path.join(root, 'taptap-cli'));
  return files.filter((file) => !/\.(png|jpg|jpeg|webp|gif)$/i.test(file));
}

// Spawn one worker for a batch of calls. The worker answers asynchronously —
// two calls in flight finish in whichever order the CLI does — so each request
// gets its own id and the replies come back matched to it, not in arrival order.
function callWorker(requests, options) {
  const pending = requests.map((request, index) => ({ ...request, id: index + 1 }));
  const env = Object.assign({}, process.env, (options && options.env) || {});
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [workerPath], { stdio: ['pipe', 'pipe', 'pipe'], env });
    let buffer = '';
    const byId = new Map();
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('worker did not answer in time'));
    }, 20000);

    child.stdout.on('data', (chunk) => {
      buffer += chunk.toString();
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (!line) continue;
        try {
          const reply = JSON.parse(line);
          if (reply && reply.result !== undefined) byId.set(reply.id, reply);
        } catch (_) {
          // Protocol lines are JSON; anything else is a defect, surfaced below.
        }
      }
      if (byId.size >= pending.length) {
        clearTimeout(timer);
        child.kill();
        resolve(pending.map((request) => byId.get(request.id)));
      }
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    for (const request of pending) child.stdin.write(JSON.stringify(request) + '\n');
  });
}

// Like callWorker, but sends the next request only after the previous reply.
// Login-wait needs the in-memory handle that login-start just created, so the
// two calls cannot be in flight together. A request may also be a function of
// the replies so far, which is how the handle is threaded into the second call.
function callWorkerSequential(requests, options) {
  const env = Object.assign({}, process.env, (options && options.env) || {});
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [workerPath], { stdio: ['pipe', 'pipe', 'pipe'], env });
    const replies = [];
    let buffer = '';
    let index = 0;
    let settled = false;
    const timer = setTimeout(() => done(new Error('worker did not answer in time')), 20000);

    const done = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill();
      if (error) reject(error);
      else resolve(replies);
    };

    const sendNext = () => {
      const request = typeof requests[index] === 'function' ? requests[index](replies) : requests[index];
      child.stdin.write(JSON.stringify({ ...request, id: index + 1 }) + '\n');
    };

    child.stdout.on('data', (chunk) => {
      buffer += chunk.toString();
      let newline;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        let reply;
        try {
          reply = JSON.parse(line);
        } catch (_) {
          continue;
        }
        if (!reply || reply.result === undefined) continue;
        replies.push(reply);
        index += 1;
        if (index >= requests.length) return done();
        sendNext();
      }
    });
    child.on('error', done);
    sendNext();
  });
}

const callTool = (name, extra = {}) => ({
  jsonrpc: '2.0',
  id: 1,
  method: 'taptap/call_tool',
  params: { name, ...extra },
});

const listTools = (category, extra = {}) => ({
  jsonrpc: '2.0',
  id: 1,
  method: 'taptap/list_tools',
  params: { ...(category ? { category } : {}), ...extra },
});

test('the plugin package declares the files it references', () => {
  for (const relative of [manifest.entry, manifest.icon, manifest.settingsHtml]) {
    assert.ok(fs.existsSync(path.join(root, 'taptap-cli', relative)), `missing ${relative}`);
  }
  for (const locale of Object.values(manifest.locales)) {
    assert.ok(fs.existsSync(path.join(root, 'taptap-cli', locale)), `missing ${locale}`);
  }
  for (const item of manifest.manual.items) {
    assert.ok(
      fs.existsSync(path.join(root, 'taptap-cli', item.dir, 'MANUAL.md')),
      `missing ${item.dir}/MANUAL.md`,
    );
  }
});

test('the plugin ships no bundled CLI binary and never downloads one', () => {
  // The manifest must not promise a binary, and no package path may look like
  // a vendored executable: the plugin runs the user's own installation.
  assert.equal(manifest.node.protocol, 'json-rpc-stdio');
  const packageFiles = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else packageFiles.push(path.relative(path.join(root, 'taptap-cli'), full));
    }
  };
  walk(path.join(root, 'taptap-cli'));
  assert.deepEqual(packageFiles.filter((f) => /(^|\/)bin\//.test(f)), [], 'plugin must not bundle binaries');

  // The worker may spawn exactly one thing: the locally resolved CLI path.
  // It must not reach for a shell, an installer, or the network. (Text that
  // tells the *user* to run npx is guidance, not execution, so this asserts on
  // the process and network APIs rather than on the words.)
  assert.doesNotMatch(workerSource, /\brequire\(['"]node:(?:https?|net|tls)['"]\)/, 'worker must not open a network connection');
  assert.doesNotMatch(workerSource, /\b(?:exec|execSync|spawn|spawnSync|fork)\s*\(/, 'worker must not spawn through a shell or fork');
  assert.doesNotMatch(workerSource, /process\.execPath/, 'packaged Cindy disables RunAsNode');
  const execFileCalls = workerSource.match(/execFile\s*\(/g) ?? [];
  assert.equal(execFileCalls.length, 1, 'worker must have exactly one execFile call site');
  assert.match(workerSource, /execFile\(resolved\.cmd, argv,/, 'the only process must be the resolved CLI path');
});

test('unlisted operations are rejected without reaching the CLI', async () => {
  // The command tree decides what exists, so this needs the fixture: with no
  // CLI at all the worker cannot even read the tree and reports that instead.
  const [reply] = await callWorker([callTool('totally-made-up', { cli_path: fakeCli })]);
  assert.equal(reply.result.ok, false);
  assert.equal(reply.result.errorCode, 'UNKNOWN_TOOL');
});

test('a configured path that is not taptap-cli is rejected', async () => {
  // The setting feeds execFile, so it must not become "run any executable".
  const [reply] = await callWorker([callTool('status', { cli_path: '/bin/sh' })]);
  assert.equal(reply.result.ok, false);
  assert.equal(reply.result.errorCode, 'CLI_PATH_REJECTED');
});

test('a configured path that does not exist is reported, not ignored', async () => {
  const [reply] = await callWorker([callTool('status', { cli_path: '/nonexistent/taptap-cli' })]);
  assert.equal(reply.result.ok, false);
  assert.equal(reply.result.errorCode, 'CLI_PATH_INVALID');
});

test('a wrong path never falls through to the auto-detected CLI', async () => {
  // Silently ignoring a broken setting would hide the mistake; a correct-looking
  // but missing path must fail loudly even when a working CLI is on PATH.
  assert.match(workerSource, /CLI_PATH_INVALID/);
  assert.match(workerSource, /CLI_BASENAME_RE/);
});

test('local file arguments are confined by the CLI, rooted at the session workdir', async () => {
  // The CLI rejects absolute paths and `..` escapes for every local input
  // (positional uploads, --output, --output-dir, --data @file) and resolves
  // symlinks — stronger than a check here, and it can never drift from the
  // flags it ships. What the worker owes that check is the directory to resolve
  // against; without a session workdir there is no root, so the call is refused.
  // The root is passed through as-is; usability is checked before this point
  // (runBinary refuses an unusable one rather than falling back).
  assert.match(workerSource, /cwd: options\.cwd \|\| undefined/);
  const [reply] = await callWorker([
    callTool('materials', { cli_path: fakeCli, args: { _positional: ['+inspect', 'dir'] } }),
  ]);
  assert.equal(reply.result.ok, false);
  assert.equal(reply.result.errorCode, 'WORKDIR_REQUIRED');
});

test('local image paths inside data require a session workdir, while remote URLs do not', async () => {
  const [localUpload, remoteUrl] = await callWorker([
    callTool('asset-library ai-image +plan', {
      cli_path: fakeCli,
      args: { data: { purpose: 'header', image: './cover.png' } },
    }),
    callTool('asset-library ai-image +plan', {
      cli_path: fakeCli,
      args: { data: { purpose: 'header', image: 'https://example.test/cover.png' } },
    }),
  ]);
  assert.equal(localUpload.result.ok, false);
  assert.equal(localUpload.result.errorCode, 'WORKDIR_REQUIRED');
  assert.equal(remoteUrl.result.ok, true);

  const [inlineLocal, inlineRemote] = await callWorker([
    callTool('asset-library ai-image +plan', {
      cli_path: fakeCli,
      args: { data: '{"purpose":"award","image":"./cover.png"}' },
    }),
    callTool('asset-library ai-image +plan', {
      cli_path: fakeCli,
      args: { data: '{"purpose":"award","image":"https://example.test/cover.png"}' },
    }),
  ]);
  assert.equal(inlineLocal.result.ok, false);
  assert.equal(inlineLocal.result.errorCode, 'WORKDIR_REQUIRED');
  assert.equal(inlineRemote.result.ok, true);
});

test('local file flags in snake_case or kebab-case both require a session workdir', async () => {
  // buildArgv normalizes both spellings to the same --flag; the workdir check
  // must apply to both spellings too, or a kebab-case key can read files from
  // the worker's own directory without a session workdir.
  for (const args of [
    { icon_file: './icons/first_win.png' },
    { 'icon-file': './icons/first_win.png' },
    { qr_out: '.taptap/preview/qr.png' },
    { 'qr-out': '.taptap/preview/qr.png' },
    { file: './achievements.json' },
    { actions: './play.json' },
  ]) {
    const [reply] = await callWorker([
      callTool('asset-library ai-image +plan', { cli_path: fakeCli, args }),
    ]);
    assert.equal(reply.result.ok, false, JSON.stringify(args));
    assert.equal(reply.result.errorCode, 'WORKDIR_REQUIRED', JSON.stringify(args));
  }
});

test('a CLI failure envelope is read from stderr and reported as a business error', async () => {
  // The CLI writes its envelope to stdout on success and to stderr on failure,
  // so a reader that only looks at stdout turns every structured error into a
  // raw text blob — losing error.type/hint and the handles a partial failure
  // may have created.
  const [reply] = await callWorker([
    callTool('app fail-op', { cli_path: fakeCli, args: { yes: true } }),
  ]);
  assert.equal(reply.result.ok, false);
  assert.equal(reply.result.errorCode, 'BUSINESS_ERROR');
  assert.equal(reply.result.execution_state, 'not_executed');
  assert.equal(reply.result.data.error.type, 'validation');
  assert.match(reply.result.message, /fix it/);
});

test('an upstream 5xx on a write stays unknown, not "not executed"', async () => {
  // A 5xx (or any network-level failure) can arrive after the server already
  // applied the write. The CLI only knows it failed, not whether it landed, so
  // the worker must not turn it into a retryable "not executed" signal.
  const [reply] = await callWorker([
    callTool('app unavail-op', { cli_path: fakeCli, args: { yes: true } }),
  ]);
  assert.equal(reply.result.ok, false);
  assert.equal(reply.result.errorCode, 'BUSINESS_ERROR');
  assert.equal(reply.result.execution_state, 'unknown');
  assert.match(reply.result.message, /核对实际状态/);
});

test('a bare non-zero exit keeps CLI_FAILED and the raw output', async () => {
  // No envelope means no error.type/subtype to read. The text probe must not
  // dereference the missing error object, or a crash is reported as INTERNAL and
  // the agent loses the exit code and the original stderr.
  const [reply] = await callWorker([
    callTool('app crash-op', { cli_path: fakeCli, args: { yes: true } }),
  ]);
  assert.equal(reply.result.ok, false);
  assert.equal(reply.result.errorCode, 'CLI_FAILED');
  assert.equal(reply.result.execution_state, 'unknown');
  assert.match(reply.result.data.raw, /connection reset/);
});

test('a write that failed with partial results is never "not executed"', async () => {
  // A batch can fail after some items already uploaded; the manual tells the
  // agent to keep the returned handles and retry only what has none. Reporting
  // "not_executed" beside those handles would invite a full re-run and
  // duplicate uploads, so a failure payload carrying results stays unknown.
  const [reply] = await callWorker([
    callTool('app partial-op', { cli_path: fakeCli, args: { yes: true } }),
  ]);
  assert.equal(reply.result.errorCode, 'BUSINESS_ERROR');
  assert.equal(reply.result.execution_state, 'unknown');
  assert.equal(reply.result.data.data.uploaded.length, 2, 'the handles still reach the agent');
});

test('an internal crash still reports whether the CLI may have run', async () => {
  // execFile refuses an argument with a NUL byte before spawning, so the
  // exception never reaches a failure branch that knows the risk. The global
  // handler must still answer the tri-state rather than leave a write's fate
  // unstated.
  const [reply] = await callWorker([
    callTool('upload', {
      cli_path: fakeCli,
      workdir: fs.realpathSync(process.env.TMPDIR || '/tmp'),
      args: { _positional: ['bad' + String.fromCharCode(0) + 'file.png'], yes: true },
    }),
  ]);
  assert.equal(reply.result.errorCode, 'INTERNAL');
  assert.equal(reply.result.execution_state, 'unknown');
});

test('an unreadable alias list closes the alias route', async () => {
  // An alias is classified by its canonical target (`stats:get` ->
  // dashboard-stats), and that risk decides the write gate. Without the mapping
  // it cannot be classified at all, so the call must fail closed rather than run.
  const [reply] = await callWorker(
    [callTool('stats:get', { cli_path: fakeCli })],
    { env: { FIXTURE_ALIASES_FAIL: '1' } },
  );
  assert.equal(reply.result.ok, false);
  assert.equal(reply.result.errorCode, 'CATALOG_UNAVAILABLE');
});

test('only the read-only skills paths skip risk resolution', async () => {
  // `skills list` / `read` / `status` print documentation or local sync state
  // and are read by definition. Any other subcommand — a future one the CLI may
  // add — goes through the ordinary lookup, which fails closed when nothing
  // classifies it.
  const [listed, status, other] = await callWorker([
    callTool('skills', { cli_path: fakeCli, args: { _positional: ['read', 'taptap-materials'] } }),
    callTool('skills', { cli_path: fakeCli, args: { _positional: ['status'] } }),
    callTool('skills', { cli_path: fakeCli, args: { _positional: ['install'] } }),
  ]);
  assert.equal(listed.result.ok, true);
  assert.equal(status.result.ok, true);
  assert.equal(other.result.ok, false);
  assert.equal(other.result.errorCode, 'CONFIRM_REQUIRED');
});

test('the auth listing offers only what this CLI exposes', async () => {
  // The worker-orchestrated pair always exists; the ordinary auth commands are
  // advertised only when the installed CLI has them, or the listing would offer
  // a name call_tool then rejects.
  const [reply] = await callWorker([listTools('auth', { cli_path: fakeCli })]);
  const names = reply.result.data.operations.map((op) => op.name).sort();
  assert.deepEqual(names, ['auth login-start', 'auth login-wait', 'auth logout', 'auth status']);
});

test('a workdir that no longer exists is refused, not replaced', async () => {
  // The host hands over a session directory; if it is deleted or unmounted the
  // CLI must not run anyway, or `./file` would resolve against whatever
  // directory the worker happens to sit in — outside the authorized workspace.
  assert.match(workerSource, /if \(options\.cwd && !fs\.existsSync\(options\.cwd\)\)/,
    'an unusable workdir must be refused, not dropped');
  assert.doesNotMatch(
    workerSource,
    /cwd: options\.cwd && fs\.existsSync\(options\.cwd\) \? options\.cwd : undefined/,
    'the silent fallback to the worker directory must be gone',
  );

  const gone = path.join(fs.realpathSync(process.env.TMPDIR || '/tmp'), 'taptap-workdir-that-does-not-exist');
  const [reply] = await callWorker([
    callTool('materials', {
      cli_path: fakeCli,
      workdir: gone,
      args: { _positional: ['+inspect', './package.json'] },
    }),
  ]);
  assert.equal(reply.result.ok, false);
  assert.equal(reply.result.errorCode, 'WORKDIR_REQUIRED');
});

test('an identifier operand is not mistaken for a local file', async () => {
  // `task +get <id>`, `profile use <name>`, `schema <service> <method>` and the
  // like take identifiers. Demanding a workdir for them would block a call that
  // reads no file at all.
  const [task, profile, feedback] = await callWorker([
    callTool('task', { cli_path: fakeCli, args: { _positional: ['+get', 'task-1'] } }),
    callTool('profile', { cli_path: fakeCli, args: { _positional: ['use', 'default'] } }),
    // `feedback` takes the user's own words. Treating that prose as a path
    // would answer WORKDIR_REQUIRED and leave a blocked user with no way to
    // report the problem at all.
    callTool('feedback', {
      cli_path: fakeCli,
      args: { _positional: ['app get-app-module 报错看不懂'], dry_run: true },
    }),
  ]);
  assert.equal(task.result.ok, true);
  assert.deepEqual(task.result.data.envelope.data.echo, ['task', '+get', 'task-1']);
  // …and the write gate still applies where the command is a write.
  assert.equal(profile.result.errorCode, 'CONFIRM_REQUIRED');
  assert.equal(feedback.result.ok, true, 'a feedback description is prose, not a file');
  assert.deepEqual(feedback.result.data.envelope.data.echo,
    ['feedback', 'app get-app-module 报错看不懂', '--dry-run']);
});

test('a local file operand is refused before the confirmation gate', async () => {
  // Both gates apply to `upload ./icon.png` without a workdir. Reporting the
  // structural refusal first avoids asking the user to approve a call that
  // cannot run in this session at all.
  const [reply] = await callWorker([
    callTool('upload', { cli_path: fakeCli, args: { _positional: ['./icon.png'] } }),
  ]);
  assert.equal(reply.result.errorCode, 'WORKDIR_REQUIRED');
});

test('a subcommand marker is not mistaken for a local file', async () => {
  // `task +list` takes no file argument; only a real operand (or --output /
  // --data @file) needs the workdir.
  const [reply] = await callWorker([
    callTool('task', { cli_path: fakeCli, args: { _positional: ['+list'] } }),
  ]);
  assert.equal(reply.result.ok, true);
  assert.deepEqual(reply.result.data.envelope.data.echo, ['task', '+list']);
});

test('control flags are forwarded, and the CLI owns the vocabulary', async () => {
  // The CLI rejects flags an operation does not declare, so the worker must not
  // keep a second copy of that list: copies drift and start rejecting flags the
  // CLI added (kw, offline, payload-digest were all killed by such a copy).
  const [reply] = await callWorker([
    callTool('version', { cli_path: fakeCli, args: { kw: 'x', offline: true, page_size: 5 } }),
  ]);
  assert.equal(reply.result.ok, true);
  assert.deepEqual(reply.result.data.envelope.data.echo, ['version', '--kw', 'x', '--offline', '--page-size', '5']);
});

test('the listing is read from the CLI, so nothing is missing from a table', async () => {
  // A command that is not in the OpenAPI schema (`ai-image` is only reachable
  // through completion) must still be discoverable, or the agent cannot reach
  // the operations underneath it at all.
  const [top, library, third, prefix, leaf] = await callWorker([
    listTools('', { cli_path: fakeCli }),
    listTools('asset-library', { cli_path: fakeCli }),
    listTools('asset-library ai-image', { cli_path: fakeCli }),
    listTools('up', { cli_path: fakeCli }),
    listTools('version', { cli_path: fakeCli }),
  ]);

  const topNames = top.result.data.categories.map((entry) => entry.category);
  assert.ok(topNames.includes('app'), 'top level lists the services');
  assert.ok(topNames.includes('dashboard-stats'), 'the data-query service is listed');
  assert.ok(topNames.includes('stats:get'), 'the data-query alias is listed');
  assert.ok(!topNames.includes('update'), 'updating the user’s CLI is not a plugin operation');

  const libraryNames = library.result.data.operations.map((op) => op.name);
  assert.ok(libraryNames.includes('asset-library search-assets'), 'schema operations keep their inputSchema');
  assert.ok(libraryNames.includes('asset-library ai-image'), 'completion children are merged in');

  const thirdNames = third.result.data.operations.map((op) => op.name);
  assert.deepEqual(thirdNames, [
    'asset-library ai-image +plan',
    'asset-library ai-image +rules',
    'asset-library ai-image +validate',
  ]);

  const prefixNames = prefix.result.data.operations.map((op) => op.name);
  assert.ok(prefixNames.includes('upload'), 'a prefix search finds the commands under it');
  assert.ok(prefixNames.includes('upload-apk'), '…all of them, not just the first match');
  assert.ok(!prefixNames.includes('update'), 'the exclusion still applies to a prefix search');

  // A command with no subcommands must not be handed back as its own child;
  // what it does have is the flags it accepts.
  assert.deepEqual(leaf.result.data.operations, [], 'a leaf is not its own child');
  assert.ok(
    leaf.result.data.flags.some((f) => f.flag === '--format'),
    'a leaf reports the flags it accepts',
  );
});

test('risk comes from the CLI, so second-level commands are not gated as writes', async () => {
  // `app +list` is a read the schema does not describe. Treating unknown
  // commands as writes (fail closed) is safe but wrong for reads, and a
  // hand-written table drifts; the CLI's own `Risk:` line is the authority.
  const [read, resume, bind, submit, unknown] = await callWorker([
    callTool('app +list', { cli_path: fakeCli, args: {} }),
    callTool('task', { cli_path: fakeCli, args: { _positional: ['+resume'] } }),
    callTool('app +bind-spark-version', { cli_path: fakeCli, args: {} }),
    callTool('app submit-app-review', { cli_path: fakeCli, args: {} }),
    callTool('app made-up-command', { cli_path: fakeCli, args: {} }),
  ]);
  assert.equal(read.result.ok, true, 'a read subcommand runs without a confirmation round');
  assert.equal(resume.result.ok, true, 'task +resume continues an already-authorized upload');
  assert.equal(bind.result.errorCode, 'CONFIRM_REQUIRED', 'binding a Spark version is a write');
  assert.equal(submit.result.errorCode, 'CONFIRM_REQUIRED', 'review submission is high-risk-write');
  assert.equal(unknown.result.errorCode, 'UNKNOWN_TOOL', 'a command the CLI does not have is rejected');
});

test('task resume continues an authorized upload but stays closed in a read-only session', async () => {
  // Package-task resumes reject --yes/--dry-run, so the ordinary confirmation
  // gate would make every interrupted H5 or mini-game upload impossible to
  // recover. The resume is a continuation of the upload the user already
  // approved; the read-only session is still a hard stop.
  const [resume, readOnly] = await callWorker([
    callTool('task', { cli_path: fakeCli, args: { _positional: ['+resume', 'task-1'] } }),
    callTool('task', { cli_path: fakeCli, read_only: true, args: { _positional: ['+resume', 'task-1'] } }),
  ]);
  assert.equal(resume.result.ok, true, 'resume must reach the CLI without confirmation flags');
  assert.deepEqual(resume.result.data.envelope.data.echo, ['task', '+resume', 'task-1']);
  assert.equal(readOnly.result.errorCode, 'SESSION_READ_ONLY');
});

test('repeatable rank flags expand from arrays instead of JSON strings', async () => {
  // `rank app` accepts repeatable --app-id / --os / --board. The plugin must
  // emit one flag per array item; a JSON string or comma-joined value is not a
  // batch query and would silently query the wrong target.
  const [reply] = await callWorker([
    callTool('rank app', {
      cli_path: fakeCli,
      args: {
        app_id: ['101', '202'],
        os: ['android', 'ios'],
        board: ['hot', 'management'],
      },
    }),
  ]);
  assert.equal(reply.result.ok, true);
  assert.deepEqual(reply.result.data.envelope.data.echo, [
    'rank', 'app',
    '--app-id', '101', '--app-id', '202',
    '--os', 'android', '--os', 'ios',
    '--board', 'hot', '--board', 'management',
  ]);


test('repeatable image gallery flags expand from arrays instead of JSON strings', async () => {
  // The gallery work-series workflow passes ordered --frame briefs and
  // --expected-file names as stringArray flags. Arrays must expand into one
  // flag per item, not a single JSON-string argument.
  const [reply] = await callWorker([
    callTool('asset-library ai-image +plan', {
      cli_path: fakeCli,
      args: {
        rule: 'image_gallery_work_series',
        prompt: '港口探险手记',
        frame: ['远景，抵达港口', '近景，发现地图'],
        expected_file: ['01.png', '02.png'],
      },
    }),
  ]);
  assert.equal(reply.result.ok, true);
  assert.deepEqual(reply.result.data.envelope.data.echo, [
    'asset-library', 'ai-image', '+plan',
    '--rule', 'image_gallery_work_series',
    '--prompt', '港口探险手记',
    '--frame', '远景，抵达港口',
    '--frame', '近景，发现地图',
    '--expected-file', '01.png',
    '--expected-file', '02.png',
  ]);
});
});

test('the plaintext mini-app secret command is excluded from the plugin surface', async () => {
  // get-mini-app-secret returns AppSecret in plaintext; tool results are visible
  // to the model, so the plugin must not list or execute it. Users run the CLI
  // in their own terminal instead.
  const [app, prefix, direct, call, container, containerAlias, aliasCall] = await callWorker([
    listTools('app', { cli_path: fakeCli }),
    listTools('app get-min', { cli_path: fakeCli }),
    listTools('app get-mini-app-secret', { cli_path: fakeCli }),
    callTool('app get-mini-app-secret', { cli_path: fakeCli, args: { developer_id: '1', app_id: '2' } }),
    callTool('app', { cli_path: fakeCli, args: { _positional: ['get-mini-app-secret'], developer_id: '1', app_id: '2' } }),
    callTool('app', { cli_path: fakeCli, args: { _positional: ['get-secret'], developer_id: '1', app_id: '2' } }),
    callTool('app:secret', { cli_path: fakeCli, args: { developer_id: '1', app_id: '2' } }),
  ]);
  assert.equal(app.result.ok, true);
  const listed = app.result.data.operations.map((op) => op.name);
  assert.ok(!listed.includes('app get-mini-app-secret'), 'the secret command is not listed');
  assert.ok(!prefix.result.data.operations.some((op) => op.name === 'app get-mini-app-secret' || op.name === 'get-mini-app-secret'), 'prefix search does not expose it either');
  assert.equal(direct.result.ok, false);
  assert.equal(direct.result.errorCode, 'UNKNOWN_CATEGORY');
  for (const reply of [call, container, containerAlias, aliasCall]) {
    assert.equal(reply.result.ok, false);
    assert.equal(reply.result.errorCode, 'UNKNOWN_TOOL');
    assert.match(reply.result.message, /终端/);
  }
});

test('development topic names do not require a local workdir', async () => {
  // These operands are names (topic, template, problem, capability), not local
  // files. `development build` and `troubleshoot debug-feedback` still need the
  // workspace and keep the ordinary workdir check.
  const [docs, template] = await callWorker([
    callTool('development docs', { cli_path: fakeCli, args: { _positional: ['multiplayer'] } }),
    callTool('development template', { cli_path: fakeCli, args: { _positional: ['multiplayer-manager'] } }),
  ]);
  assert.equal(docs.result.ok, true);
  assert.deepEqual(docs.result.data.envelope.data.echo, ['development', 'docs', 'multiplayer']);
  assert.equal(template.result.ok, true);
  assert.deepEqual(template.result.data.envelope.data.echo, ['development', 'template', 'multiplayer-manager']);
});

test('development template output and project reads still require a workdir', async () => {
  // `--out` writes a file, and build/debug-feedback read or write the current
  // project. They must not inherit the topic-name exemption.
  const [templateOut, build, debugFeedback] = await callWorker([
    callTool('development template', {
      cli_path: fakeCli,
      args: { _positional: ['multiplayer-manager'], out: 'manager.js' },
    }),
    callTool('development build', { cli_path: fakeCli, args: {} }),
    callTool('development troubleshoot debug-feedback', { cli_path: fakeCli, args: {} }),
  ]);
  assert.equal(templateOut.result.errorCode, 'WORKDIR_REQUIRED');
  assert.equal(build.result.errorCode, 'WORKDIR_REQUIRED');
  assert.equal(debugFeedback.result.errorCode, 'WORKDIR_REQUIRED');
});

test('the orchestrated login is documented as an exception to the write gate', () => {
  // The two login heads are declared `write` (a read-only session refuses
  // them) but they are the login flow itself, so they do not go through the
  // confirmation gate. The contract has to say so, or it promises something
  // the worker does not do.
  const contract = JSON.stringify(manifest) +
    ['zh-CN', 'en', 'ja', 'ko'].map((loc) => fs.readFileSync(path.join(root, 'taptap-cli', 'locales', `${loc}.json`), 'utf8')).join('\n') +
    fs.readFileSync(path.join(root, 'taptap-cli', 'manual', 'taptap-suite', 'MANUAL.md'), 'utf8') +
    workerSource;
  assert.match(contract, /login-start/);
  assert.match(contract, /不走这道确认门禁|exempt from that gate|この確認ゲートを通りません|이 확인 게이트를 거치지 않습니다|不走这道确认门禁/);
});

test('the CLI\'s embedded manuals are readable through the plugin', async () => {
  // `skills list` / `skills read` hand the agent the CLI's own manuals. Their
  // positionals name manuals, not files, and the container prints no risk of
  // its own — so a subcommand path, not a bare head, decides both.
  const [reply] = await callWorker([
    callTool('skills', { cli_path: fakeCli, args: { _positional: ['list'] } }),
  ]);
  assert.equal(reply.result.ok, true);
  assert.deepEqual(reply.result.data.envelope.data.echo, ['skills', 'list']);
});

test('reading documentation is never gated as a write', async () => {
  // `help` only prints a command's documentation, so its own --help carries no
  // Risk line; failing closed on that would drag a help dump through the
  // confirmation gate. Its positionals are command names, not file paths.
  const [reply] = await callWorker([
    callTool('help', { cli_path: fakeCli, args: { _positional: ['app', '+list'] } }),
  ]);
  assert.equal(reply.result.ok, true);
  assert.deepEqual(reply.result.data.envelope.data.echo, ['help', 'app', '+list']);
});

test('every manual link is addressable through ghost_manual', () => {
  // Manuals are read on demand by the agent, and its only reader is
  // ghost_manual: it needs a full path from the manual root and rejects `..`.
  // A markdown-relative target therefore resolves fine on disk and is still a
  // dead end for the agent — which is what the previous filesystem-based check
  // here failed to notice.
  const manualRoot = path.join(root, 'taptap-cli', 'manual');
  const markdown = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else {
        const relative = path.relative(manualRoot, full);
        assert.match(relative, /\.md$/, `manual directories may contain only Markdown: ${relative}`);
        markdown.push(full);
      }
    }
  };
  walk(manualRoot);
  assert.ok(markdown.length > 0, 'no manual files found');

  const broken = [];
  for (const file of markdown) {
    const text = fs.readFileSync(file, 'utf8');
    for (const match of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      const target = match[1];
      // `URL` and `page_url` are the prohibited-format examples in the
      // page-handover rules, not links.
      if (/^(https?:|mailto:|#|<)/.test(target) || target === 'URL' || target === 'page_url') continue;
      const clean = target.split('#')[0];
      if (!clean) continue;
      const where = `${path.relative(manualRoot, file)} -> ${target}`;
      if (clean.split('/').includes('..')) {
        broken.push(`${where} (ghost_manual rejects ..)`);
        continue;
      }
      if (!clean.startsWith('taptap-suite/')) {
        broken.push(`${where} (must be a path from the manual root)`);
        continue;
      }
      const resolved = path.join(manualRoot, clean);
      if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
        broken.push(`${where} (no such manual file)`);
      }
    }
  }
  assert.deepEqual(broken, [], 'manuals contain links the agent cannot follow');
});

test('the data-query domain is served like any other read domain', async () => {
  // Data querying used to be denied at this layer. It is now offered, so the
  // denylist is empty — but it survives as the single entry point a future
  // exclusion would use, and this pins that the capability really is reachable
  // rather than merely absent from the denylist.
  assert.match(workerSource, /EXCLUDED_SERVICES = new Set\(\[\]\)/);
  assert.match(workerSource, /function isExcluded/, 'every listing path must consult the denylist');
  assert.match(workerSource, /'dashboard-stats':/, 'the service has a display description');

  const manualNames = manifest.manual.items.map((item) => item.name).sort();
  const manualDirs = fs.readdirSync(path.join(root, 'taptap-cli', 'manual')).sort();
  assert.deepEqual(manualNames, manualDirs, 'manual items must match the manual directories');

  // The service is listed, its alias resolves, and a read operation runs.
  const [top, aliased, reply] = await callWorker([
    listTools('dashboard-stats', { cli_path: fakeCli }),
    callTool('stats:get', { cli_path: fakeCli }),
    callTool('dashboard-stats get-dashboard-stats', { cli_path: fakeCli }),
  ]);
  assert.equal(top.result.ok, true);
  assert.ok(
    top.result.data.operations.some((op) => op.name === 'dashboard-stats get-dashboard-stats'),
    'the data-query operation is listed',
  );
  assert.equal(aliased.result.ok, true, 'the stats:get alias resolves to the service');
  assert.equal(reply.result.ok, true, `a read data-query operation executes: ${JSON.stringify(reply.result.echo || reply.result).slice(0, 300)}`);
});

test('a new read domain keeps its catalogue schema in the drill-down', async () => {
  // Services listed in SERVICE_DESCRIPTIONS have the OpenAPI catalogue merged
  // into their drill-down (inputSchema and risk per operation); a service
  // missing from it only shows completion children, so the agent cannot see
  // enum, pattern or required fields without a separate schema call. The forum
  // domain ships with a bundled manual that routes through
  // list_tools(category:"community-management"), so it must be listed.
  assert.match(workerSource, /'community-management':/, 'the forum service has a display description');

  const [reply] = await callWorker([listTools('community-management', { cli_path: fakeCli })]);
  const operations = reply.result.data.operations;
  const fromCatalog = operations.find((op) => op.name === 'community-management list-community-moments');
  assert.ok(fromCatalog, 'the catalogue operation is listed');
  assert.ok(fromCatalog.inputSchema, 'the catalogue operation keeps its argument schema');
  const completionOnly = operations.find((op) => op.name === 'community-management get-community-moment');
  assert.ok(completionOnly, 'completion-only commands stay reachable');
});

test('the interaction operations domains keep their catalogue schema in the drill-down', async () => {
  // The three 2026.10.31 interaction operations ship with bundled manuals and
  // route through list_tools(category:"<service>"); a service missing from
  // SERVICE_DESCRIPTIONS only returns completion names, so the agent cannot
  // see inputSchema/risk without a separate schema call.
  for (const service of ['whats-new', 'official-message-push', 'game-sign']) {
    assert.match(workerSource, new RegExp(`'${service}':`), `${service} has a display description`);
  }
  const [whatsNew, push, sign] = await callWorker([
    listTools('whats-new', { cli_path: fakeCli }),
    listTools('official-message-push', { cli_path: fakeCli }),
    listTools('game-sign', { cli_path: fakeCli }),
  ]);
  const expectOp = (reply, name) => {
    const operation = reply.result.data.operations.find((op) => op.name === name);
    assert.ok(operation, `${name} is listed`);
    assert.ok(operation.inputSchema, `${name} keeps its argument schema`);
  };
  expectOp(whatsNew, 'whats-new create-whats-new');
  expectOp(push, 'official-message-push create-official-message-push-task');
  expectOp(sign, 'game-sign save-game-sign-award');
});

test('forum data statistics route through the data manual, not the post manual', () => {
  // `get-forum-stats` is an independent read endpoint under dashboard-stats: it
  // returns counters (visits, active users, posts/deletes/moves, replies,
  // follows and content totals), never post bodies. The reply count it returns
  // and the replies read through community-management are different interfaces
  // with different definitions, so the routing must not collapse them.
  const manualRoot = path.join(root, 'taptap-cli', 'manual');
  const read = (relative) => fs.readFileSync(path.join(manualRoot, relative), 'utf8');
  const dashboard = read('taptap-suite/references/taptap-dashboard-stats/MANUAL.md');
  const rankRef = read('taptap-suite/references/taptap-dashboard-stats/references/public-store-rank.md');
  const cheatsheet = read(
    'taptap-suite/references/taptap-dashboard-stats/references/forum-stats-cheatsheet.md',
  );
  const routing = read('taptap-suite/references/business-routing.md');
  const top = read('taptap-suite/MANUAL.md');

  // The domain manual and the top-level routing table both send forum metrics
  // to the dedicated reference instead of leaving them to the post manual.
  assert.match(dashboard, /get-forum-stats/, 'dashboard-stats must name the forum endpoint');
  assert.match(dashboard, /forum-stats-cheatsheet\.md/, 'dashboard-stats must link the forum reference');
  assert.match(
    top,
    /\| 查论坛[^|]*\| `dashboard-stats`/,
    'the routing table must send forum metrics to dashboard-stats',
  );
  assert.match(
    routing,
    /论坛数据统计 ≠ 论坛帖子\/回复内容/,
    'business routing must separate forum metrics from post content',
  );
  assert.match(
    routing,
    /全论坛回复新增量[\s\S]*moment\.stat\.comments/,
    'business routing must keep per-post reply totals on community-management',
  );

  // The reference has to stay on the plugin path: call_tool, not a shell call.
  assert.match(cheatsheet, /call_tool\(name:"dashboard-stats get-forum-stats"/);
  assert.doesNotMatch(cheatsheet, /taptap-cli dashboard-stats/, 'the reference must not hand over a shell command');
  assert.match(cheatsheet, /data:\{type:/, 'the forum metric dimension travels in args.data');

  // The definitions that make the numbers usable.
  assert.match(cheatsheet, /最多 8 个/, 'at most eight metric dimensions per call');
  assert.match(cheatsheet, /366 天/, 'the longest query window must stay stated');
  assert.match(cheatsheet, /活跃人次/, 'forum_uv is a sum of daily uniques, not a range unique');
  assert.match(
    cheatsheet,
    /content_total[\s\S]*content_create[\s\S]*不是同一口径/,
    'content_total and content_create are different definitions',
  );
  assert.match(cheatsheet, /`columns` 为空数组/, 'no-data must be scoped to the selected range');
  assert.match(
    cheatsheet,
    /`moment\.stat\.comments`[\s\S]*community-management/,
    'the reference must send per-post reply totals to community-management',
  );
});

test('the 2026.10.20 recovery guidance stays on the plugin path', () => {
  // CLI 2026.10.20 adds upgrade notices and tightens the app-edit recovery
  // contract. The bundled manual has to carry both, but the CLI's own text
  // assumes the agent runs `taptap-cli` directly — which this plugin refuses.
  // The upgrade guidance must therefore name the user as the executor.
  const manualRoot = path.join(root, 'taptap-cli', 'manual');
  const read = (relative) => fs.readFileSync(path.join(manualRoot, relative), 'utf8');
  const shared = read('taptap-suite/references/shared-execution.md');
  const top = read('taptap-suite/MANUAL.md');
  const appEdit = read('taptap-suite/references/taptap-app-edit/MANUAL.md');
  const analysis = read('taptap-suite/references/taptap-app-edit/references/app-edit-analysis.md');
  const audit = read('taptap-suite/references/taptap-app-edit/references/app-edit-audit-and-history.md');
  const rules = read('taptap-suite/references/taptap-app-edit/references/app-edit-execution-rules.md');
  const fields = read('taptap-suite/references/taptap-app-edit/references/app-edit-fields-and-packages.md');

  // Upgrade notices: both notice kinds, and the upgrade stays the user's job.
  assert.match(shared, /_notice\.update/, 'the manual must handle an upgrade notice');
  assert.match(shared, /_notice\.update_check/, 'the manual must handle a failed automatic check');
  assert.match(shared, /由插件编排、不返回 CLI envelope/, 'the login tools need their own notice path');
  assert.match(shared, /由用户在终端执行 `taptap-cli update`/, 'the upgrade stays the user\'s action');
  assert.match(shared, /skills", args:\{_positional:\["status"\], json:true\}/, 'the sync check must stay readable JSON');
  assert.doesNotMatch(shared, /call_tool\(name:\s*["']update/, 'the plugin refuses CLI self-update');
  assert.match(top, /_notice\.update/, 'the top-level rules must flag notices before business work starts');
  assert.match(shared, /成功结果的 CLI envelope 位于 `result\.envelope`/);
  assert.match(workerSource, /result\.envelope 是 CLI 的 JSON envelope/, 'the rule text must name the real result path');
  // The same document must not hand out a second, wrong path for the envelope.
  assert.doesNotMatch(shared, /`data\.envelope`/, 'a successful envelope lives under result, not data');
  assert.doesNotMatch(top, /`data\.envelope`/, 'the top-level manual must agree with the worker');

  // A permission failure is scoped to the resource that failed.
  assert.match(
    shared,
    /不要把一个 app 的拒绝扩大为整个厂商不可访问/,
    'a permission denial must not be repeated for the same resource',
  );

  // Precheck is advisory: an HTTP 200 does not prove the business preconditions,
  // and a missing preaudit is not a client-side veto.
  assert.match(appEdit, /预检按顶层 `ok` 判断是否执行成功/);
  assert.match(appEdit, /按授权执行[，,]由提交接口做最终校验/);
  assert.match(audit, /且本次 `blockers` 明确为空时/);
  assert.match(rules, /提审意图门禁/, 'the execution rules must hand the intent gate to app-edit');
  assert.match(rules, /完成判据按用户目标和同一资源核对/);

  // Version detail returns logs; a field snapshot is not part of the contract.
  assert.match(analysis, /get-version` 的 `result\.logs/);
  assert.doesNotMatch(analysis, /读取只读的 `detail\.form_data`/, 'the detail snapshot is not a promise');
  assert.match(analysis, /`state="required"`/);
  assert.match(audit, /对目标 item 的 `version` 调用 `get-app-version` 读取详情 `logs`/);
  assert.doesNotMatch(audit, /读取 `detail\.form_data` 作为该历史版本的只读字段快照/);

  // Save and binding failures: partial success is reported per field, and a
  // readback is the only binding evidence.
  assert.match(fields, /### 保存失败与部分完成/);
  assert.match(fields, /不得自动 `force`/);
  assert.match(fields, /二维码成功、上传成功或开发包创建成功均不能替代绑定读回/);

  // Field-level requiredness has one spelling across the whole app-edit manual.
  const appEditManual = [
    appEdit, analysis, audit, rules, fields,
    read('taptap-suite/references/taptap-app-edit/references/app-edit-field-map.md'),
    read('taptap-suite/references/taptap-app-edit/references/review-risk-checklist.md'),
    read('taptap-suite/references/taptap-app-edit/references/publish-game-creation.md'),
  ].join('\n');
  assert.doesNotMatch(appEditManual, /字段 `required`/, 'field requiredness must use state="required"');
  assert.doesNotMatch(appEditManual, /`visible` \/ `required`/, 'visibility and requiredness must both use state');
});

test('the 2026.11.2 sync keeps the new recovery contracts on the plugin path', async () => {
  // CLI v2026.11.2 makes review prechecks advisory, requires a fresh package
  // snapshot after creating a draft, validates expected snapshots locally, and
  // stops the agent from replaying a write whose outcome is unknown. Each of
  // those changes what the agent does next, so the bundled manual has to carry
  // them instead of leaving the agent on the CLI's old wording.
  const manualRoot = path.join(root, 'taptap-cli', 'manual');
  const read = (relative) => fs.readFileSync(path.join(manualRoot, relative), 'utf8');
  const shared = read('taptap-suite/references/shared-execution.md');
  const top = read('taptap-suite/MANUAL.md');
  const feedback = read('taptap-suite/references/feedback.md');
  const appEdit = read('taptap-suite/references/taptap-app-edit/MANUAL.md');
  const fields = read('taptap-suite/references/taptap-app-edit/references/app-edit-fields-and-packages.md');
  const audit = read('taptap-suite/references/taptap-app-edit/references/app-edit-audit-and-history.md');
  const materials = read('taptap-suite/references/taptap-materials/MANUAL.md');
  const miniApp = read('taptap-suite/references/taptap-materials/references/mini-app-handoff.md');
  const packages = read('taptap-suite/references/taptap-package-management/MANUAL.md');
  const diagnostics = read('taptap-suite/references/taptap-package-management/references/package-management-diagnostics.md');
  const post = read('taptap-suite/references/taptap-community-management/references/publish-post.md');
  const patterns = read('taptap-suite/references/cli-command-patterns.md');

  // Feedback nudge: a repeated failure now carries `_notice.feedback`, so the
  // trigger list must name it instead of counting two failures on its own.
  assert.match(shared, /_notice\.feedback/, 'the shared rules must explain the repeat-failure notice');
  assert.match(feedback, /错误信封带了 `_notice\.feedback`/);
  assert.match(feedback, /`agent-request`/, 'a capability gap is a reportable trigger');
  assert.match(top, /三种触发/);
  assert.match(workerSource, /错误信封带 `_notice\.feedback` 或同一 error\.subtype 连续失败/,
    'the rule handed out by list_tools must agree with the manual');
  const [listing] = await callWorker([listTools('', { cli_path: fakeCli })]);
  assert.ok(
    listing.result.data.rules.some((rule) => rule.includes('_notice.feedback')),
    'list_tools has to hand the agent the feedback rule, not just keep it in source',
  );

  // Package binding: confirm or create a draft first, then discard every older
  // snapshot and read again — a new draft can inherit the previous bindings.
  assert.match(appEdit, /其他选包、换包或清包 \| 核对可编辑草稿，必要时 `app create-draft`/);
  assert.match(fields, /创建草稿后必须重读/);
  assert.match(fields, /即使先前返回 `expected=\{"kind":"none"\}` 也不能沿用/);
  assert.match(fields, /禁止原样重试、换幂等键连发或加 `force: true` 绕过/);
  assert.match(fields, /Windows 快照必须原样保留 `kind:"windows"`/);
  assert.match(fields, /不能把空分支列表推断成 none/);

  // Submission: an unknown outcome is read back, never replayed.
  assert.match(audit, /### 提审失败与重复调用防护/);
  assert.match(audit, /结果未知时，先用 `list-versions` \/ `get-version` 读回状态/);
  assert.match(shared, /用已经返回的资源句柄只读核对/);
  assert.doesNotMatch(audit, /预审结果后仍需最终确认才进入 `submit-app-review`/,
    'the old always-confirm wording must be gone');

  // A mini-game upload already completes and parses; a second complete is a bug.
  assert.match(materials, /不得再次 complete/);
  assert.match(miniApp, /不得再调用 `complete-mini-app-package-upload`/);
  assert.match(miniApp, /`packageRecordStatus=artifact_only` 只表示尚未创建包体记录/);
  assert.match(packages, /不能用重复 complete 代替查询/);
  assert.doesNotMatch(packages, /不要调用 `package-management upload-mini-app-package`/,
    'the upload shortcut exists, so the manual must not forbid it');

  // One QR call fetches the target and renders the PNG; the dynamic lookup is
  // only for a raw URI, and an output clash is not an excuse to force-write.
  assert.match(diagnostics, /该命令一次完成获取 URI 和生成 PNG/);
  assert.match(diagnostics, /只有明确需要原始 URI 时才单独使用动态命令/);
  assert.match(diagnostics, /禁止原样重试或自动 `force: true`/);

  // Post bodies: list items live under a list, start at level 1, and an unknown
  // publish outcome is read back through the draft handle.
  assert.match(post, /`list-item` 只放在 `list\.children`/);
  assert.match(post, /不能用 0/);
  assert.match(post, /不能改 key 再建草稿/);

  // An idempotency key and a `@file` payload have one accepted encoding each; a
  // rejection is an input problem the agent fixes, not a server fault to retry.
  assert.match(shared, /key 只用可打印 ASCII/);
  assert.match(patterns, /UTF-8 无 BOM/);
});

test('the 2026.11.4 sync keeps H5 creation, level upgrade and qualification boundaries', () => {
  // CLI v2026.11.4 separates the package type from the level attribute, adds the
  // workshop upgrade flow, and routes small-game privacy/ICP/filing material to
  // the developer site. Each change decides whether a write may happen at all,
  // so the bundled manual has to state the boundary instead of letting the agent
  // infer a type from a file name or the previous conversation.
  const manualRoot = path.join(root, 'taptap-cli', 'manual');
  const read = (relative) => fs.readFileSync(path.join(manualRoot, relative), 'utf8');
  const top = read('taptap-suite/MANUAL.md');
  const shared = read('taptap-suite/references/shared-execution.md');
  const boundary = read('taptap-suite/references/package-type-boundary.md');
  const appEdit = read('taptap-suite/references/taptap-app-edit/MANUAL.md');
  const creation = read('taptap-suite/references/taptap-app-edit/references/publish-game-creation.md');
  const upgrade = read('taptap-suite/references/taptap-app-edit/references/app-edit-level-upgrade.md');
  const fields = read('taptap-suite/references/taptap-app-edit/references/app-edit-fields-and-packages.md');
  const qualification = read('taptap-suite/references/taptap-qualification/MANUAL.md');
  const audit = read('taptap-suite/references/taptap-app-edit/references/app-edit-audit-and-history.md');
  const qualDraft = read('taptap-suite/references/taptap-qualification/references/qualification-draft.md');
  const qualAnalysis = read('taptap-suite/references/taptap-qualification/references/qualification-analysis.md');
  const materials = read('taptap-suite/references/taptap-materials/MANUAL.md');
  const diagnostics = read('taptap-suite/references/taptap-package-management/references/package-management-diagnostics.md');
  const uploadImage = read('taptap-suite/references/taptap-community-management/references/upload-image.md');
  const qualLifecycle = read('taptap-suite/references/taptap-qualification/references/qualification-lifecycle.md');
  const execRules = read('taptap-suite/references/taptap-app-edit/references/app-edit-execution-rules.md');
  const levelUpgrade = read('taptap-suite/references/taptap-app-edit/references/app-edit-level-upgrade.md');
  const fieldMap = read('taptap-suite/references/taptap-app-edit/references/app-edit-field-map.md');

  // The fixed type boundary is a shared document with one rule set, reachable
  // from the routes that decide whether an upload may proceed.
  assert.match(top, /taptap-suite\/references\/package-type-boundary\.md/);
  assert.match(boundary, /`declared_package_types`/);
  assert.match(boundary, /`package_type_saved:false` 表示游戏已创建、类型尚未保存/);
  assert.match(boundary, /创建时 H5 与 Tap 小游戏各自保持单一声明/);
  assert.match(boundary, /Tap 小游戏可独立使用，也可与 APK 同时绑定/);
  assert.match(fields, /固定包体类型边界/);
  assert.match(materials, /固定包体类型边界/);

  // H5 creation: is_level is explicit, independent from package_type, and the
  // saved declaration is verified before the first upload.
  assert.match(creation, /`is_level` 省略或显式 `false` 创建非关卡游戏/);
  assert.match(creation, /非关卡 H5 游戏在预览和创建时都显式传 `is_level:false`/);
  assert.match(creation, /如果接口不支持明确指定游戏身份，停止创建/);
  assert.match(creation, /H5 \+ APK、H5 \+ Windows、H5 \+ Tap 小游戏均拦截创建/);
  assert.match(creation, /"package_type": "h5"/);
  assert.match(creation, /"is_level": false/);
  assert.match(creation, /`package_type_saved:false` 表示类型尚未保存/);
  assert.match(creation, /核对 `declared_package_types` 与创建选择一致/);
  assert.doesNotMatch(creation, /主要在个人主页曝光/, 'H5 exposure wording is no longer the creation boundary');

  // Workshop upgrade: an irreversible submit and a privacy declaration are two
  // separate confirmations and must not be chained automatically.
  assert.match(appEdit, /\| 创意工坊升级 \|/);
  assert.match(appEdit, /app-edit-level-upgrade\.md/);
  assert.match(upgrade, /get-level-upgrade-privacy/);
  assert.match(upgrade, /confirm_no_processing:true, confirm_submit:true/);
  assert.match(upgrade, /隐私声明确认不授权升级，不能自动串联两次提交/);
  assert.match(upgrade, /升级为独立游戏后无法转回关卡/);

  // Qualification: the unavailable warning is not an all-clear, must-level is
  // derived from the saved identity, and small-game material is not filed here.
  assert.match(qualification, /分别核对客户端、小游戏的隐私、ICP 和防沉迷/);
  assert.match(qualification, /关卡日常隐私走\[独立声明\]/);
  assert.match(qualDraft, /## 小游戏域材料边界/);
  assert.match(qualDraft, /## 创建类型声明与恢复/);

  // H5 uploads stay on the H5 slot; a readback failure is retried as a read.
  assert.match(materials, /H5 只用 H5 主包，禁止上传或绑定 Windows 包体/);
  assert.match(materials, /`readbackErrors` 时保留版本句柄，仅重查失败阶段/);
  assert.match(diagnostics, /### H5 上传后的诊断/);
  assert.match(diagnostics, /只有已确认原类型及附加用途允许 Tap 小游戏/);

  // Internal vocabulary stays out of user-facing replies.

  // 2026.11.5: qualification reads one assessment document, writes carry the
  // snapshot they were built from, and the level-upgrade flow routes routine
  // privacy configuration to the developer site instead of the limited
  // "no personal data" declaration.
  assert.match(qualification, /qualification get-assessment/);
  assert.match(qualification, /read_state=partial\/unknown/);
  assert.match(qualification, /`effective_approved`/);
  assert.match(qualification, /expected_snapshot/);
  assert.match(qualification, /save-age-grade-qualification/);
  assert.match(qualAnalysis, /effective_approved=true/);
  assert.match(qualLifecycle, /expected_snapshot.*snapshot/);
  assert.match(qualLifecycle, /已撤回审核，材料已保留/);
  assert.match(levelUpgrade, /KIND_SELF_ICP/);
  assert.match(levelUpgrade, /常规隐私设置，以及隐私查询明确返回不支持的声明/);
  assert.match(levelUpgrade, /升级为独立游戏后无法转回关卡游戏/);
  assert.match(levelUpgrade, /qualification (?:get-qualification-assessment|get-assessment)/);
  assert.match(audit, /缺少该字段时报告阻断项待核实/);
  assert.match(fieldMap, /按 qualification 手册的适龄流程/);
  // Eligibility is decided by the assessment and the real submission, not by a
  // plugin-side hard gate that would refuse a user-approved submit.
  assert.match(audit, /Agent 不自行增加本地硬门禁/);
  assert.doesNotMatch(appEdit, /未认证时按服务端 blocker 停止提审/);
  assert.match(audit, /Agent 不自行增加本地硬门禁/);
  assert.doesNotMatch(execRules, /未认证时按服务端 blocker 停止提审/);

  assert.match(shared, /## 面向用户的用语/);
  assert.match(shared, /使用对方的语言/);
  assert.match(shared, /不得夹带字段名、状态码/);
  assert.doesNotMatch(uploadImage, /DC「权限管理/);
});

test('the 2026.11.6 sync keeps material handoff, empty-matrix and draft idempotency contracts', () => {
  // CLI v2026.11.6 makes the qualification handoff resumable (a small-game
  // privacy or filing draft typed in the developer site can be picked back up
  // through dedicated commands), routes an empty package-type matrix by
  // `empty_reason` instead of a retry loop, returns an H5 parse handle, and
  // requires an explicit idempotency key for draft create/reset. Each change
  // decides what the agent does next, so the bundled manual has to carry it.
  const manualRoot = path.join(root, 'taptap-cli', 'manual');
  const read = (relative) => fs.readFileSync(path.join(manualRoot, relative), 'utf8');
  const shared = read('taptap-suite/references/shared-execution.md');
  const audit = read('taptap-suite/references/taptap-app-edit/references/app-edit-audit-and-history.md');
  const levelUpgrade = read('taptap-suite/references/taptap-app-edit/references/app-edit-level-upgrade.md');
  const qualification = read('taptap-suite/references/taptap-qualification/MANUAL.md');
  const qualAnalysis = read('taptap-suite/references/taptap-qualification/references/qualification-analysis.md');
  const qualDraft = read('taptap-suite/references/taptap-qualification/references/qualification-draft.md');
  const qualLifecycle = read('taptap-suite/references/taptap-qualification/references/qualification-lifecycle.md');
  const qualMaterials = read('taptap-suite/references/taptap-qualification/references/qualification-materials.md');
  const handoff = read('taptap-suite/references/taptap-qualification/references/material-handoff-resume.md');
  const packages = read('taptap-suite/references/taptap-package-management/MANUAL.md');
  const diagnostics = read('taptap-suite/references/taptap-package-management/references/package-management-diagnostics.md');
  const materials = read('taptap-suite/references/taptap-materials/MANUAL.md');

  // A draft create/reset carries an explicit intent key from preview through
  // retry; an idempotency conflict is read back, never re-keyed.
  assert.match(shared, /`create-draft` \/ `reset-draft` 强制显式提供非空 `--idempotency-key`/, 'the shared rules must require an explicit draft key');
  assert.match(shared, /不得自动换 key 重做/, 'an idempotency conflict is read back, not re-keyed');
  assert.match(audit, /幂等与失败恢复/, 'reset-draft recovery must start from the key contract');
  assert.match(audit, /已有草稿时不得换 key 再次重置/, 'an existing draft blocks a second reset under a new key');
  assert.match(audit, /后续发布后再次开版是新意图/, 'a new draft after publishing is a new intent');

  // A completed level upgrade is not a material submission or a release; the
  // follow-up checks are separate steps with their own evidence.
  assert.match(levelUpgrade, /## 升级后的资料与资质检查/, 'the upgrade manual must keep the post-upgrade checklist');
  assert.match(levelUpgrade, /升级结果不代表资料已提审、审核通过或游戏已上线/);
  assert.match(levelUpgrade, /升级成功、材料齐全或审核受理都不能代替上线证据/);
  assert.match(qualAnalysis, /app-edit-level-upgrade\.md#升级后的资料与资质检查/, 'qualification analysis must reach the same checklist');

  // Small-game privacy and filing: the developer-site draft is resumable
  // through dedicated commands, and the returned facts decide the next step.
  assert.match(qualification, /material-handoff-resume\.md/, 'the domain manual must link the handoff reference');
  assert.match(handoff, /^# 全类型资料交接与接续/);
  assert.match(handoff, /get-privacy-progress/);
  assert.match(handoff, /get-mini-app-filing-progress/);
  assert.match(handoff, /saved_editable_draft_required/);
  assert.match(handoff, /ICP_RECORD_UPDATE_UNSUPPORTED/);
  assert.match(handoff, /FILING_AUTHENTICATED_ENTITY_INCOMPLETE/);
  assert.doesNotMatch(handoff, /taptap-cli [a-z]/, 'the handoff must stay on the call_tool path');
  assert.match(qualDraft, /已确认可公开展示的非敏感图片材料/, 'private material never uses the public asset upload');
  assert.match(qualMaterials, /私密文件不得进入公开素材库/);
  assert.match(qualMaterials, /DOC\/DOCX 不在文件类型枚举中/);
  assert.match(qualLifecycle, /## H5、Spark 和 Tap 小游戏的隐私与备案/);
  assert.match(qualLifecycle, /独立隐私快照、备案快照和 assessment 快照互不替换/);
  assert.match(qualification, /完成后 CLI 查询确认/, 'a developer-site age-grade action is confirmed by a read');

  // An empty package-type matrix has a cause; the agent reads it instead of
  // retrying the same command, and never widens upload or binding from it.
  assert.match(packages, /按 `empty_reason` 分流/);
  for (const reason of ['package_type_undeclared', 'declared_not_applicable', 'form_has_no_upload_target', 'launcher_only']) {
    assert.match(diagnostics, new RegExp(reason), `the empty-matrix branch ${reason} must be documented`);
  }
  assert.match(diagnostics, /不得据此放宽上传或绑定/);
  // The recovery is itself a write: the plugin rejects a call with neither
  // `dry_run` nor `yes` (CONFIRM_REQUIRED), so the example has to carry the
  // preview gate and the confirmed write on the same intent key.
  const saveTypeExample = diagnostics.split('\n').find((line) => line.includes('save-draft"'));
  assert.ok(saveTypeExample, 'the empty-matrix branch must show the package-type save call');
  assert.ok(saveTypeExample.includes('dry_run:true'), 'the package-type save example must preview before writing');
  assert.ok(saveTypeExample.includes('yes:true'), 'the package-type save example must show the confirmed write');
  assert.match(diagnostics, /「A\. 查包体库状态」第 2 步/, 'the self-test step must point at the explicit branch');
  assert.doesNotMatch(diagnostics, /只说明当前应用没有可用的包体库入口/, 'the old one-line answer is gone');

  // An H5 upload returns a parse handle; the status query takes that handle and
  // nothing else, and a missing handle is looked up, not guessed.
  assert.match(materials, /`data\.artifactId`\(解析查询句柄\)/);
  assert.match(materials, /get-h5-package-upload-status/);
  assert.match(materials, /不要传 `h5PackageId` 或 `h5VersionId`/);
  assert.match(materials, /external\.artifactId/);
});

test('the 2026.10.28 sync keeps the new community write path on the plugin path', () => {
  // CLI v2026.10.28 turns the forum domain from read-only into read + write:
  // post drafts and publishing, first-level and child replies, and two upload
  // shortcuts. The bundled manual is the only path the agent may take, so each
  // new reference is adapted to call_tool instead of copied as a shell command.
  const manualRoot = path.join(root, 'taptap-cli', 'manual');
  const read = (relative) => fs.readFileSync(path.join(manualRoot, relative), 'utf8');
  const community = read('taptap-suite/references/taptap-community-management/MANUAL.md');
  const post = read('taptap-suite/references/taptap-community-management/references/publish-post.md');
  const reply = read('taptap-suite/references/taptap-community-management/references/reply-moment.md');
  const uploadImage = read('taptap-suite/references/taptap-community-management/references/upload-image.md');
  const uploadVideo = read('taptap-suite/references/taptap-community-management/references/upload-video.md');
  const shared = read('taptap-suite/references/shared-execution.md');
  const routing = read('taptap-suite/references/business-routing.md');
  const handbooks = read('taptap-suite/references/operation-handbooks.md');
  const top = read('taptap-suite/MANUAL.md');
  const audit = read('taptap-suite/references/taptap-app-edit/references/app-edit-audit-and-history.md');
  const appEdit = read('taptap-suite/references/taptap-app-edit/MANUAL.md');
  const rules = read('taptap-suite/references/taptap-app-edit/references/app-edit-execution-rules.md');

  // The domain is no longer advertised as read-only, and routing agrees.
  assert.doesNotMatch(community, /community-management 是\*\*只读\*\*入口/);
  assert.doesNotMatch(routing, /论坛管理当前只读/);
  for (const reference of ['upload-image.md', 'upload-video.md', 'publish-post.md', 'reply-moment.md']) {
    assert.match(community, new RegExp(reference.replace('.', '\\.')), `${reference} must be referenced`);
  }

  // Publishing is the irreversible step: preview first, publish next turn.
  assert.match(post, /同一轮内禁止 create-draft → publish-draft 连跑/, 'publish is cross-turn');
  assert.match(post, /call_tool\(name:"community-management publish-community-topic-draft"/);
  assert.match(post, /`draft_id` 不要写进 `document`/, 'the nested-shape trap must stay documented');
  assert.match(post, /`contents` 是字符串不是数组/);
  assert.match(post, /`preview_url` 是发布前唯一可交付的预览/);
  assert.doesNotMatch(post, /发布前把完整文档和 `publish_url`/, 'publish_url only exists after a successful publish');
  assert.match(reply, /call_tool\(name:"community-management create-community-moment-reply-child"/);
  assert.match(reply, /`parent_reply_id` 必须是一级回复/);
  // The read path accepts any reply level, the write path only a first-level
  // reply. Both manuals have to say which is which, or the agent follows the
  // wrong one.
  const readReplies = read('taptap-suite/references/taptap-community-management/references/read-replies.md');
  assert.match(community, /读接口里的父回复可以是任意层级/);
  assert.match(community, /写入子回复时 `parent_reply_id` 必须是该帖的一级回复/);
  assert.match(readReplies, /父回复可以是任意层级/);
  assert.match(readReplies, /只有一级回复的 `comment_id` 能当 `parent_reply_id`/);
  assert.match(uploadImage, /没有 `assetId`/, 'community images are not asset-library handles');
  assert.match(uploadImage, /`width` \/ `height` 必须回传/);
  assert.match(uploadVideo, /`normal` \/ `transcoding` \/ `regulating` 都算正常/);
  assert.match(uploadVideo, /complete-community-moment-video-upload/);
  // The top-level shortcut only returns a handle; the listing field write is a
  // separate app-edit step.
  assert.doesNotMatch(uploadVideo, /直接写回资料字段/);
  assert.match(uploadVideo, /仍要由 `app-edit` 用 `save-changes` 回填并读回/);
  // "Preview" means a real draft plus preview_url, not a dry run: drying the
  // create would leave the user with nothing to look at.
  assert.match(post, /`dry_run:true` 只打印请求、不建草稿/);
  assert.match(post, /# 1\) 建草稿[^\n]*真实创建才会返回 preview_url/);
  assert.match(community, /例外是发帖草稿的建\/改/);

  // The quick table must not hand the first-level reply call to a child reply:
  // that writes to the post root, and the domain has no delete.
  assert.match(community, /\| 回帖\(一级回复\)/);
  assert.match(community, /\| 回帖\(某条回复下的子回复\)/);
  assert.doesNotMatch(community, /要回帖\(一级回复 \/ 子回复\)/);
  // Draft creation is a real write: a dry run produces no preview_url.
  assert.match(community, /create-community-topic-draft[\s\S]{0,160}yes:true/);
  assert.doesNotMatch(community, /create-community-topic-draft[\s\S]{0,160}dry_run:true/);
  // The manifest and its four locales carry the same draft exception.
  const carrierDocs = [
    JSON.parse(fs.readFileSync(path.join(root, 'taptap-cli', 'ghost.json'), 'utf8')),
    ...['zh-CN', 'en', 'ja', 'ko'].map((locale) => JSON.parse(
      fs.readFileSync(path.join(root, 'taptap-cli', 'locales', `${locale}.json`), 'utf8'))),
  ];
  for (const carrier of carrierDocs) {
    const callTool = Array.isArray(carrier.tools)
      ? carrier.tools.find((tool) => tool.name === 'call_tool')
      : carrier.tools.call_tool;
    assert.match(callTool.description, /preview_url/, 'every carrier must state the draft exception');
  }

  assert.match(community, /发帖用的 `videoId`|发帖可用的 `videoId`/);
  assert.doesNotMatch(community, /上传响应字段是 `video_id`/, 'the upload response field is camelCase videoId');
  assert.match(community, /要拿发帖用的 `videoId`/);
  // The post detail payload keeps the server's snake_case field; only the
  // upload shortcut response is camelCase. Both spellings are correct in their
  // own place, so the distinction must stay documented.
  assert.match(read('taptap-suite/references/taptap-community-management/references/read-moments.md'), /只含 `video_id`/);

  // An unknown write outcome must be verified before any retry advice: the
  // manual may not turn "timed out" into "not executed".
  assert.match(reply, /结果未知不能当未执行/);
  assert.match(reply, /先核对远端实际状态/);
  assert.doesNotMatch(
    reply,
    /结果未知[^。\n]*用同一条命令重试/,
    'an unknown reply outcome must not be told to retry directly',
  );
  assert.match(post, /超时或结果未知时,先用 `get-community-topic-draft` 核对/);
  // `update` / `publish` replace the whole document, so an example that shows
  // `forum_bindings: []` would silently detach the post from its forums.
  assert.doesNotMatch(post, /forum_bindings["']?\s*:\s*\[\]/, 'the example must not clear forum bindings');
  assert.match(post, /清空 `forum_bindings` 等于把帖子从所有论坛撤掉/);
  assert.match(uploadImage, /结果不确定:先核对/);
  assert.match(uploadVideo, /结果属于\*\*未知\*\*/);
  assert.match(uploadVideo, /确认没有产出后,才用同一个文件/);
  // The command-pattern reference is the second entry the agent reads for
  // uploads; leaving it on "all local media goes to materials" would hand the
  // agent a URL that a post cannot use.
  const patterns = read('taptap-suite/references/cli-command-patterns.md');
  assert.doesNotMatch(patterns, /本地物料统一进入/, 'the blanket materials route must be scoped');
  assert.match(patterns, /社区帖子的配图\/视频不走这套/);
  assert.match(patterns, /community-management \+upload-image/);
  assert.doesNotMatch(patterns, /返回 video_id（后台转码）/, 'the upload response is videoId');

  for (const [label, text] of [
    ['publish post', post],
    ['reply moment', reply],
    ['upload image', uploadImage],
    ['upload video', uploadVideo],
  ]) {
    assert.match(text, /call_tool\(name:"community-management /, `${label} must call through the plugin`);
    assert.doesNotMatch(text, /taptap-cli community-management/, `${label} must not hand over a shell command`);
  }

  // Shared rules route uploads by business purpose; the posting-media details
  // stay in the community manuals.
  assert.match(shared, /按文件的业务用途选择上传入口/);
  assert.match(shared, /结果仍未知时停止重传和依赖该结果的写入/);
  assert.match(uploadImage, /没有 `assetId`/);
  assert.match(uploadVideo, /不创建素材库记录/);
  assert.match(top, /一级回复只用图片 `\+upload-image`/);
  assert.match(top, /\| 上传帖子配图或帖子视频[^|]*\| `community-management`/);
  assert.match(handbooks, /发布后的社区发帖/);

  // Precheck: `preaudit_status` is the primary signal, and "unavailable" is a
  // third state rather than a failure or a content rejection.
  for (const [label, text] of [
    ['audit', audit],
    ['app-edit', appEdit],
    ['top', top],
  ]) {
    assert.match(text, /preaudit_status/, `${label} must use the tri-state signal`);
    assert.match(text, /unavailable/, `${label} must name the "not run" state`);
  }
  assert.match(audit, /机审没跑成，没有结论/, 'the third state must be explained in the return table');
  assert.doesNotMatch(audit, /`preaudit_passed === false`（机审未通过）/, 'the old boolean is not the verdict');

  // No carrier may keep calling the forum read-only, including the manifest's
  // four locale descriptions the agent reads instead of the manifest.
  for (const locale of ['zh-CN', 'en', 'ja', 'ko']) {
    const resource = JSON.parse(
      fs.readFileSync(path.join(root, 'taptap-cli', 'locales', `${locale}.json`), 'utf8'));
    assert.doesNotMatch(
      resource.description,
      /只读|read-only|読み取り専用|읽기 전용/,
      `${locale} must stop describing the forum as read-only`,
    );
  }
});

test('nothing shipped points at the internal taptap/cli repository', () => {
  // The GitHub repository is internal; only the npm package is public. Any
  // link to the repository is therefore a dead end for the people who install
  // this plugin, including the manuals the agent reads and may relay onward.
  const offenders = [];
  for (const file of shippedFiles()) {
    if (/github\.com\/taptap\/cli\b/.test(fs.readFileSync(file, 'utf8'))) {
      offenders.push(path.relative(root, file));
    }
  }
  assert.deepEqual(offenders, [], 'the internal repository must not be linked from shipped files');
});

test('the image handoff always carries the upload info on field writes', () => {
  // The server tolerates a bare URL (it reuses stored metadata for the same
  // URL, or stores the URL alone), but the C-side detail page then has no
  // width/height and portrait screenshots fall back to a 16:9 crop. Every
  // manual that hands an uploaded image to `save-changes` must therefore keep
  // `data.url` and `data.info` together.
  const manualRoot = path.join(root, 'taptap-cli', 'manual');
  const read = (relative) => fs.readFileSync(path.join(manualRoot, relative), 'utf8');
  const appEdit = read(
    'taptap-suite/references/taptap-app-edit/references/app-edit-fields-and-packages.md',
  );
  const materials = read('taptap-suite/references/taptap-materials/MANUAL.md');
  const ingest = read(
    'taptap-suite/references/taptap-materials/references/asset-library-ingest.md',
  );

  for (const [label, text] of [
    ['app-edit', appEdit],
    ['materials', materials],
    ['asset-library ingest', ingest],
  ]) {
    assert.match(text, /data\.info/, `${label} must hand over the upload info`);
  }
  assert.match(appEdit, /五项缺任何一项/, 'app-edit must state that all five info fields are required');
  assert.match(appEdit, /image_ave/, 'app-edit must carry the average colour into the value');
  assert.match(appEdit, /value:\{url:.*info:\{width:/, 'app-edit must show an info-bearing example');
  assert.match(appEdit, /remove.*不需要 `info`/, 'remove selectors stay bare URLs');
  assert.match(appEdit, /value: null/, 'clearing an iOS override keeps its null value');
  assert.match(materials, /info 五项/, 'materials must say the five info fields are mandatory');
  assert.match(materials, /资质草稿/, 'materials must scope the object shape to app save-changes');
  assert.match(ingest, /缺任何一项/, 'ingest must state which info fields the server rejects');

  // Rollback: `changes[].from` is a bare URL for image fields; writing it back
  // works, but an image without info still falls back to the 16:9 crop, so the
  // manual must offer the fresh-upload repair path.
  const rollback = read(
    'taptap-suite/references/taptap-app-edit/references/app-edit-audit-and-history.md',
  );
  assert.match(rollback, /`from` 对图片字段只给出纯 URL/);
  assert.match(rollback, /直接把它写回去即可/);
  assert.match(rollback, /重新收录/);
});

test('the manuals carry the 2026.10.29 upstream sync', () => {
  // Three upstream additions reach the agent only through the plugin manuals:
  // `taptap-cli feedback` (self-service problem reporting), the target-specific
  // self-test QR file name, and the closed `module_id` enum. Each one is
  // mentioned here because the failure it prevents is silent: without the
  // feedback route a blocked user's complaint is never filed, a fixed
  // `test-qr.png` turns a second render into a "bad argument" error, and a
  // translated `module_id` reads back as an empty module.
  const manualRoot = path.join(root, 'taptap-cli', 'manual');
  const read = (relative) => fs.readFileSync(path.join(manualRoot, relative), 'utf8');

  const feedback = read('taptap-suite/references/feedback.md');
  assert.match(feedback, /call_tool\(name:"feedback"/, 'feedback must be shown as a call_tool write');
  assert.match(feedback, /dry_run: true/, 'feedback is a write, so it goes through the preview gate');
  assert.match(feedback, /QQ 群 1127966239/, 'the receipt must point at the support group');
  // A submission is externally visible: the manual may not turn an unknown
  // outcome into a retry, or one complaint lands twice.
  assert.match(feedback, /`unknown`/, 'an unknown outcome must be named');
  assert.doesNotMatch(feedback, /最多重试一次/, 'an unknown submission is not a free retry');
  // Every trigger goes through the same preview: a `command-failure`
  // example that jumps to `yes:true` teaches the agent to skip the gate.
  assert.equal((feedback.match(/trigger:"command-failure", dry_run:true/g) || []).length, 1,
    'the command-failure example must preview first');
  assert.doesNotMatch(feedback, /trigger:"command-failure", yes:true/,
    'no trigger may skip the write gate');
  assert.match(
    read('taptap-suite/MANUAL.md'),
    /taptap-suite\/references\/feedback\.md/,
    'the suite entry must route to the feedback manual',
  );

  const packages = read('taptap-suite/references/taptap-package-management/MANUAL.md');
  assert.match(packages, /artifacts\/test-qr-<packageId>\.png/, 'the QR example must name a target-specific file');
  assert.doesNotMatch(packages, /output:"test-qr\.png"/, 'a fixed QR file name collides on the second render');

  const fields = read('taptap-suite/references/taptap-app-edit/references/app-edit-field-map.md');
  assert.match(fields, /`module_id` 只能取上表这 9 个值/, 'the closed module_id enum must be stated');

  // The 409 recovery path re-reads a module; without the scope the worker
  // forwards nothing and the CLI may fall back to whichever app it last saved,
  // so the manual has to carry the original pair.
  const packagesManual = read(
    'taptap-suite/references/taptap-app-edit/references/app-edit-fields-and-packages.md',
  );
  assert.match(packagesManual, /409 的 `error_description`/);
  assert.match(
    packagesManual,
    /call_tool\(name:"app get-app-module", args:\{developer_id:"<developerId>", app_id:"<appId>"/,
    'the recovery read must name the conflicting app scope',
  );
});

test('the install guidance lists commands that actually work', () => {
  // `npx @taptap/cli install` runs a wizard whose internal `npm install -g` is
  // capped at 120s. The package is ~37MB, so a first run can exceed that and
  // exit before installing anything — observed on a real machine. These three
  // commands each do one thing and carry no such cap.
  for (const [label, source] of [['worker', workerSource], ['settings page', settingsSource]]) {
    assert.match(source, /npm install -g @taptap\/cli/, `${label} must install the package`);
    assert.match(source, /update --skills-layout suite/, `${label} must install the skills`);
    assert.match(source, /taptap-cli auth login/, `${label} must authorize`);
    assert.doesNotMatch(source, /npx @taptap\/cli install/,
      `${label} must not route users through the timed-out wizard`);
  }
});

test('the manuals never tell the agent to call a command the plugin refuses', () => {
  // A `call_tool` name in the manual is an instruction to the agent; naming a
  // command the worker rejects (CLI self-update) or redirects (raw `auth login`,
  // which would hand the device code to the model) sends it into a guaranteed
  // failure. Bash examples are addressed to the user and are deliberately not
  // checked here.
  const refused = [
    { name: 'update', why: 'updating the CLI is the user\'s own action' },
    { name: 'auth login', why: 'the worker redirects it to auth login-start' },
  ];
  const manualRoot = path.join(root, 'taptap-cli', 'manual');
  const markdown = [];
  (function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else markdown.push(full);
    }
  })(manualRoot);

  const found = [];
  for (const file of markdown) {
    const text = fs.readFileSync(file, 'utf8');
    for (const match of text.matchAll(/call_tool\(name:\s*["']([^"']+)["']/g)) {
      const called = match[1].trim();
      for (const rule of refused) {
        if (called === rule.name || called.startsWith(rule.name + ' ')) {
          found.push(`${path.relative(manualRoot, file)}: ${called} (${rule.why})`);
        }
      }
    }
  }
  assert.deepEqual(found, [], 'the manuals instruct the agent to call a refused command');
});

test('the manuals keep the agent on the plugin path, not the CLI skill path', () => {
  // Installing the CLI also installs same-named Agent Skills that teach running
  // `taptap-cli` directly. Those are auto-surfaced, so a manual that points at
  // them would send the agent down a path that bypasses this plugin's write
  // gate, read-only handling, failure tri-state, and excluded data queries.
  const rules = fs.readFileSync(
    path.join(root, 'taptap-cli', 'manual', 'taptap-suite', 'MANUAL.md'), 'utf8');

  assert.match(rules, /一律以本插件的手册为准/, 'the plugin manuals must be declared authoritative');
  assert.match(rules, /不要照着它用 Bash 直接跑 taptap-cli/, 'the CLI-skill shortcut must be refused');
  assert.match(rules, /不要改用 Shell、npx 或其它方式绕过本插件/, 'the bypass rule must stay stated');

  // The earlier wording actively invited reading the CLI skill.
  assert.doesNotMatch(rules, /也可按 CLI 自带的同名 Skill 阅读/, 'must not invite the CLI-skill path');

  // The CLI ships its skills in two layouts; naming only one leaves the agent
  // unable to recognise what it is looking at under the other.
  assert.match(rules, /separate 布局/, 'the separate layout must be described');
  assert.match(rules, /suite 布局/, 'the suite layout must be described');
  assert.match(rules, /references\/taptap-xxx/, 'the suite reference path must be named');
});

test('the install guidance recommends the suite layout', () => {
  // Suite layout installs one taptap-suite entry instead of ten taptap-*
  // skills, which is the smallest overlap with this plugin's manuals.
  for (const [label, source] of [['worker', workerSource], ['settings page', settingsSource]]) {
    assert.match(source, /update --skills-layout suite/, `${label} must recommend the suite layout`);
  }
});

test('every carrier of the contract states the same guarantees', () => {
  // The worker, the manifest, four locales and the manuals all describe one
  // contract, and an agent reads whichever carrier its language selects. Three
  // review rounds found the same class of defect — a carrier promising what the
  // worker does not do, or missing a guarantee another carrier made — so each
  // claim is asserted across every carrier that has to state it.
  const CLAIMS = [
    {
      name: 'a write with neither dry_run nor yes is refused',
      carriers: ['call_tool', 'rules', 'manual'],
      text: {
        'zh-CN': /既没有 `?dry_run`? 也没有 `?yes`?/,
        en: /refuses a write carrying neither/,
        ja: /dry_run も yes も無い書き込みは拒否/,
        ko: /dry_run 도 yes 도 없는 쓰기는 거부/,
      },
    },
    {
      name: 'the orchestrated login is an exception to that gate',
      carriers: ['call_tool', 'rules', 'manual'],
      text: {
        'zh-CN': /不走这道确认门禁/,
        en: /so it is exempt/,
        ja: /この確認ゲートを通りません/,
        ko: /이 게이트를 거치지 않습니다/,
      },
    },
    {
      name: 'the catalogue names what it leaves out',
      carriers: ['list_tools'],
      text: {
        'zh-CN': /update[\s\S]*auth login/,
        en: /update[\s\S]*auth login/,
        ja: /update[\s\S]*auth login/,
        ko: /update[\s\S]*auth login/,
      },
    },
    {
      name: 'local paths resolve against the session workdir',
      carriers: ['call_tool'],
      text: {
        'zh-CN': /会话工作目录/,
        en: /session workdir/,
        ja: /セッション作業ディレクトリ/,
        ko: /세션 작업 디렉터리/,
      },
    },
    {
      name: 'failures carry the execution state',
      carriers: ['call_tool'],
      text: { 'zh-CN': /execution_state/, en: /execution_state/, ja: /execution_state/, ko: /execution_state/ },
    },
  ];

  const manual = fs.readFileSync(
    path.join(root, 'taptap-cli', 'manual', 'taptap-suite', 'MANUAL.md'), 'utf8');
  const locales = {};
  for (const loc of ['zh-CN', 'en', 'ja', 'ko']) {
    locales[loc] = JSON.parse(
      fs.readFileSync(path.join(root, 'taptap-cli', 'locales', `${loc}.json`), 'utf8'));
  }

  const missing = [];
  for (const claim of CLAIMS) {
    for (const carrier of claim.carriers) {
      // The rules the worker returns and the manual are Chinese-only, so only
      // the Chinese wording can be looked for there.
      const langs = carrier === 'rules' || carrier === 'manual'
        ? ['zh-CN']
        : ['zh-CN', 'en', 'ja', 'ko'];
      for (const loc of langs) {
        const text = carrier === 'rules' ? workerSource
          : carrier === 'manual' ? manual
            : locales[loc].tools[carrier].description;
        if (!claim.text[loc].test(text)) missing.push(`${claim.name} → ${carrier} (${loc})`);
      }
    }
  }
  assert.deepEqual(missing, [], 'a carrier is missing a guarantee the others state');

  // The manifest and zh-CN are the same document in two places.
  for (const tool of ['list_tools', 'call_tool']) {
    const declared = manifest.tools.find((entry) => entry.name === tool).description;
    assert.equal(declared, locales['zh-CN'].tools[tool].description,
      `ghost.json and locales/zh-CN.json disagree about ${tool}`);
  }
});

test('every locale discloses what the catalogue leaves out', () => {
  // The localized tool descriptions are the only contract an agent in that
  // language sees. If they promise "whatever the CLI has" without naming the
  // exclusions, that agent looks for — and calls — operations the worker
  // refuses.
  const EXCLUDED = /update|auth login/i;
  for (const loc of ['zh-CN', 'en', 'ja', 'ko']) {
    const resource = JSON.parse(
      fs.readFileSync(path.join(root, 'taptap-cli', 'locales', `${loc}.json`), 'utf8'));
    const text = resource.tools.list_tools.description;
    assert.match(text, EXCLUDED, `${loc}: the exclusions must be named`);
    assert.doesNotMatch(text, /whatever the CLI has is what you see|そのまま見えます|그대로 보입니다/,
      `${loc}: no absolute "mirrors everything" claim`);
  }
});

test('discovery text covers every domain the catalogue now serves', () => {
  // whenToUse is what the agent uses to decide whether this plugin answers a
  // question. Data querying, player reviews and forum reading are served now,
  // so a whenToUse that stays silent about them routes those questions to
  // another tool and the user is told the plugin cannot help — the same defect
  // as the opposite one.
  const ADVERTISES = /数据表现|query data metrics|データ指標|데이터 지표/;
  const ADVERTISES_COMMUNITY = /论坛|forum|フォーラム|포럼/;

  const manifestFile = JSON.parse(fs.readFileSync(path.join(root, 'taptap-cli', 'ghost.json'), 'utf8'));
  assert.ok(ADVERTISES.test(manifestFile.whenToUse), 'manifest whenToUse must cover data querying');
  assert.ok(ADVERTISES_COMMUNITY.test(manifestFile.whenToUse), 'manifest whenToUse must cover forum reading');

  for (const locale of ['zh-CN', 'en', 'ja', 'ko']) {
    const resource = JSON.parse(
      fs.readFileSync(path.join(root, 'taptap-cli', 'locales', `${locale}.json`), 'utf8'));
    assert.ok(ADVERTISES.test(resource.whenToUse), `${locale} whenToUse must cover data querying`);
    assert.ok(ADVERTISES_COMMUNITY.test(resource.whenToUse), `${locale} whenToUse must cover forum reading`);
  }
});

test('the tool declaration documents every control argument the worker accepts', () => {
  // The worker's TIMEOUT message tells the agent to use args._timeout_seconds,
  // but the declaration never mentioned it — the agent could only learn it by
  // failing first. Any control the worker reads has to be declared.
  const controls = [...new Set((workerSource.match(/args\.(_[a-z_]+)/g) || [])
    .map((hit) => hit.slice('args.'.length)))];
  assert.ok(controls.length > 0, 'no control arguments found in the worker');

  // `controls` already carry their leading underscore.
  const callToolDecl = JSON.stringify(manifest.tools.find((tool) => tool.name === 'call_tool'));
  for (const control of controls) {
    assert.ok(callToolDecl.includes(control + '(') || callToolDecl.includes('`' + control + '`'),
      `call_tool must document the ${control} control argument`);
  }
});

test('CLI discovery covers version-manager install layouts', () => {
  // npm installs a global package into the active Node version's prefix. Under
  // a version manager that directory is not on PATH, and the npm prefix is not
  // visible to this worker through the environment either, so a CLI can be
  // installed successfully and still not be found by name. A real install hit
  // exactly that: installed to ~/.proto/tools/node/<version>/bin, invisible.
  for (const manager of ['.proto', '.nvm', '.fnm', '.asdf', '.nodenv', 'mise', '.volta']) {
    assert.ok(workerSource.includes(manager), `discovery must cover ${manager}`);
  }
  assert.match(workerSource, /function versionManagerBinDirs/);
  assert.match(workerSource, /return dirs\.concat\(versionManagerBinDirs\(\)\);/);
});


test('args map to the CLI input model: scope flags + everything else a flag', () => {
  // The CLI exposes only --dev-id/--app-id as scope flags; every business
  // field goes into one --data JSON, and every other key is a control flag
  // mirrored verbatim (`dry_run` -> `--dry-run`). The plugin must not re-invent
  // which flags exist, so there is no hand-maintained flag whitelist.
  assert.match(workerSource, /developer_id: 'dev-id'/, 'developer_id must map to --dev-id');
  assert.match(workerSource, /app_id: 'app-id'/, 'app_id must map to --app-id');
  assert.match(workerSource, /Any other key is a control flag/,
    'non-scope, non-data keys must pass through as flags');
  assert.ok(workerSource.includes("key.replace(/_/g, '-')"), 'flags mirror the key name verbatim');
});

test('the catalogue keeps inputSchema but drops outputSchema', () => {
  // The category drill-down must keep everything the agent needs to pick an
  // operation and fill its args — inputSchema, affordance, risk, description —
  // but drop outputSchema, which is only needed after execution and is the
  // largest part of the schema (22%). The old summarizeField dropped inputSchema
  // detail; the full passthrough bloated every drill-down to 70 KB. This lands
  // in between: inputSchema intact, outputSchema fetched on demand via `schema`.
  assert.doesNotMatch(workerSource, /function summarizeField/, 'the field summarizer must be gone');
  assert.doesNotMatch(workerSource, /function summarizeOperation/, 'the operation summarizer must be gone');
  assert.match(workerSource, /function trimOutputSchema/, 'outputSchema must be trimmed');
  assert.match(workerSource, /const \{ outputSchema, \.\.\.rest \} = op/, 'outputSchema must be dropped');
  assert.match(workerSource, /\.map\(trimOutputSchema\)/, 'drill-down trims outputSchema');
});

test('the rules carry a concrete call example', () => {
  // Rules describe the mapping; a concrete example is what makes it click. The
  // agent must see one complete call_tool invocation end to end.
  assert.match(workerSource, /调用示例/, 'the rules must include a worked example');
  assert.match(workerSource, /enum=可选值/, 'the example must explain enum');
  assert.match(workerSource, /dry_run:true/, 'the example must show the write preview');
});

test('control flags are not hard-coded', () => {
  // The old CONTROL_FLAGS set froze the flag list and drifted from the CLI
  // (json/offline were once folded into --data). Now every non-scope, non-data
  // key is mirrored as a flag, so there is no whitelist to maintain.
  assert.doesNotMatch(workerSource, /const CONTROL_FLAGS/, 'the flag whitelist must be gone');
  assert.match(workerSource, /Any other key is a control flag/, 'unknown keys pass through as flags');
});

test('shortcut names with a colon resolve as live aliases', () => {
  // game:create / audit:submit / assets:search carry a colon. The token check
  // disallowed `:`, so every colon shortcut read as UNKNOWN_TOOL — including
  // stats:get, which was mistaken for the data-query exclusion. The aliases are
  // now read live from `taptap-cli aliases` rather than a static table.
  assert.match(workerSource, /TOKEN_RE = \/\^\[a-z0-9\+\]\[a-z0-9\+\._:\-\]\*\$/i,
    'the token regex must allow the shortcut colon');
  assert.match(workerSource, /function getAliases/, 'aliases are read live from the CLI');
});

test('a write operation is refused until the user confirms', async () => {
  const [reply] = await callWorker([callTool('auth logout', { cli_path: fakeCli })]);
  assert.equal(reply.result.ok, false);
  assert.equal(reply.result.errorCode, 'CONFIRM_REQUIRED');
  assert.match(reply.result.message, /auth logout/);
});

test('every operation with a write risk declares one', () => {
  // Regression guard: a command whose risk cannot be established silently
  // passes the gate, so the lookup must fail closed. The two heads the worker
  // orchestrates are the only ones with no CLI metadata to read.
  assert.match(workerSource, /if \(!risk\) risk = 'write';/, 'an unresolved risk must fail closed');
  for (const op of ['auth login-start', 'auth login-wait']) {
    assert.match(workerSource, new RegExp(`\\['${op}', 'write'\\]`), `${op} must be declared a write`);
  }
  assert.match(workerSource, /riskPathTokens\(runOpts, tokens, args\)/,
    'the risk lookup must see the `+` subcommand a call actually names');
});

test('a read-only session refuses writes even with yes:true', async () => {
  const [reply] = await callWorker([
    callTool('auth logout', { cli_path: fakeCli, yes: true, read_only: true }),
  ]);
  assert.equal(reply.result.ok, false);
  assert.equal(reply.result.errorCode, 'SESSION_READ_ONLY');
});

test('rejections report that nothing was executed', async () => {
  // The agent must be able to tell "refused, safe to retry" from
  // "maybe already applied, check first".
  const [gate, readOnly] = await callWorker([
    callTool('auth logout', { cli_path: fakeCli }),
    callTool('upload-apk', { cli_path: fakeCli, yes: true, read_only: true }),
  ]);
  assert.equal(gate.result.execution_state, 'not_executed');
  assert.equal(readOnly.result.execution_state, 'not_executed');
});

test('a write that fails ambiguously is reported as unknown, never as failed', () => {
  // Timeouts, oversized output, and a crash without a structured envelope can
  // all leave a write already applied on the server. Those paths must say so
  // and must not invite a blind retry.
  assert.match(workerSource, /const unknownForWrite = isWrite \? 'unknown' : 'not_executed';/);
  for (const code of ['TIMEOUT', 'RESULT_TOO_LARGE']) {
    const block = workerSource.slice(workerSource.indexOf(`errorCode: '${code}'`));
    assert.match(block.slice(0, 400), /execution_state: (?:unknownForWrite|state)/,
      `${code} must declare an execution state`);
  }
  // A structured CLI refusal and a bare non-zero exit are different reports,
  // and the envelope that distinguishes them arrives on stderr.
  assert.match(workerSource, /parseEnvelope\(res\.stdout, res\.stderr\)/,
    'the failure envelope is written to stderr and must be read from there');
  assert.match(workerSource, /errorCode: err \? 'BUSINESS_ERROR' : 'CLI_FAILED'/,
    'the envelope decides the code, the exit status is the fallback');
  assert.match(workerSource, /不要直接重跑/, 'an unknown outcome must tell the agent to verify before retrying');

  // A structured CLI error is usually the CLI deciding the outcome (not
  // executed), but ambiguous subtypes — ambiguous_outcome, a 5xx server_error,
  // a network-level failure — mean the CLI does not know whether a write was
  // applied, so those must stay unknown.
  assert.match(workerSource, /let ambiguous = errorMayHaveLanded\(err\)/);
  assert.match(workerSource, /AMBIGUOUS_ERROR_SUBTYPES\.has/);
  assert.match(workerSource, /\(err && !ambiguous\) \? 'not_executed' : unknownForWrite/);

  // The worker computing the state is not enough: the brain must carry it into
  // the tool result, or the agent only ever sees prose. Other CLI-backed
  // plugins in this repository surface the same field name.
  assert.match(mainSource, /if \(executionState\) payload\.execution_state = executionState;/);
  // …and in the MCP-shaped structured content, which is the form the host's
  // error sanitizer actually retains.
  assert.match(mainSource, /payload\.structuredContent = Object\.assign\(/);
  assert.match(mainSource, /structuredContent[\s\S]{0,200}execution_state: executionState/);
  assert.match(mainSource, /result && result\.execution_state/);
});

test('a read-only session refuses to start a login', async () => {
  const [reply] = await callWorker([callTool('auth login-start', { read_only: true })]);
  assert.equal(reply.result.ok, false);
  assert.equal(reply.result.errorCode, 'SESSION_READ_ONLY');
});

test('the orchestrated login forwards upgrade notices without the device code', async () => {
  // The login tools return a whitelisted payload instead of the CLI envelope,
  // so a notice would be silently dropped — an upgrade that happens to be found
  // during login would never reach the user. The device code itself must still
  // never leave the worker.
  const [start, wait] = await callWorkerSequential([
    callTool('auth login-start', { cli_path: fakeCli }),
    (replies) => callTool('auth login-wait', {
      cli_path: fakeCli,
      args: { login_handle: replies[0].result.data.login_handle },
    }),
  ], { env: { FIXTURE_NOTICE: '1' } });

  assert.equal(start.result.ok, true);
  assert.equal(start.result.data._notice.update.latest, '9.9.9');
  assert.doesNotMatch(JSON.stringify(start.result), /device-secret/, 'the device code must not reach the model');
  assert.equal(wait.result.ok, true);
  assert.equal(wait.result.data.status, 'authorized');
  assert.equal(wait.result.data._notice.update.latest, '9.9.9');
});

test('login failures still carry the upgrade notice', async () => {
  const [startFailure] = await callWorker(
    [callTool('auth login-start', { cli_path: fakeCli })],
    { env: { FIXTURE_NOTICE: '1', FIXTURE_LOGIN_FAIL: 'start' } },
  );
  assert.equal(startFailure.result.ok, false);
  assert.equal(startFailure.result.data._notice.update.latest, '9.9.9');

  const [start, wait] = await callWorkerSequential([
    callTool('auth login-start', { cli_path: fakeCli }),
    (replies) => callTool('auth login-wait', {
      cli_path: fakeCli,
      args: { login_handle: replies[0].result.data.login_handle },
    }),
  ], { env: { FIXTURE_NOTICE: '1', FIXTURE_LOGIN_FAIL: 'wait' } });
  assert.equal(start.result.ok, true);
  assert.equal(wait.result.ok, false);
  assert.equal(wait.result.execution_state, 'unknown');
  assert.equal(wait.result.data._notice.update.latest, '9.9.9');
});

test('unknown methods are reported instead of crashing the worker', async () => {
  const [reply] = await callWorker([{ jsonrpc: '2.0', id: 1, method: 'taptap/nope', params: {} }]);
  assert.equal(reply.result.ok, false);
  assert.equal(reply.result.errorCode, 'METHOD_NOT_FOUND');
});

test('the brain forwards the session workdir and the configured CLI path', () => {
  // Both are what make relative file arguments and a non-PATH install work.
  assert.match(mainSource, /session_context/);
  assert.match(mainSource, /cli_path/);
  assert.match(mainSource, /workdir_is_local/);
  assert.match(mainSource, /workdir_is_read_only/);
  assert.doesNotMatch(mainSource, /navigator\.language/);
});

test('the settings status probe reports install, version and sign-in from one place', async () => {
  // The panel renders these rows but decides none of them: the worker is the
  // only place that resolves the CLI and reads its state, so the settings page
  // and the agent cannot disagree about what "installed" means.
  const [installed] = await callWorker([
    { jsonrpc: '2.0', id: 1, method: 'taptap/cli_status', params: { cli_path: fakeCli } },
  ]);
  assert.equal(installed.result.ok, true);
  assert.deepEqual(installed.result.data, { installed: true, version: '1.2.3', logged_in: true });

  const [signedOut] = await callWorker(
    [{ jsonrpc: '2.0', id: 1, method: 'taptap/cli_status', params: { cli_path: fakeCli } }],
    { env: { FIXTURE_AUTH_LOGGED_OUT: '1' } },
  );
  assert.equal(signedOut.result.data.installed, true);
  assert.equal(signedOut.result.data.logged_in, false);

  // A configured path that is not an executable taptap-cli is reported as not
  // installed, with its own reason, rather than silently falling back to PATH.
  const absent = path.join(path.dirname(fakeCli), 'absent', 'taptap-cli');
  const [missing] = await callWorker([
    { jsonrpc: '2.0', id: 1, method: 'taptap/cli_status', params: { cli_path: absent } },
  ]);
  assert.equal(missing.result.ok, true);
  assert.equal(missing.result.data.installed, false);
  assert.equal(missing.result.data.errorCode, 'CLI_PATH_INVALID');
});

test('the settings page asks the brain for status instead of judging it', () => {
  assert.match(mainSource, /settings-request/);
  assert.match(mainSource, /settings-result/);
  assert.match(mainSource, /taptap\/cli_status/);
  assert.match(settingsSource, /settings-request/);
  assert.match(settingsSource, /action: 'status'/);
  assert.doesNotMatch(settingsSource, /navigator\.language/);
});

test('lifecycle decisions key off the normalized status, never the raw code', () => {
  // `status_value` is the raw AppApproveStatus code; `status` is the normalized
  // string the CLI actually returns (draft / reviewing / scheduled / online /
  // offline / rejected). A branch that tests the number can never match what
  // the CLI sends, so the lifecycle manuals must not narrate one as the other.
  // The raw codes stay documented once, in the enum table at the top.
  const appEdit = path.join(
    root, 'taptap-cli', 'manual', 'taptap-suite', 'references', 'taptap-app-edit', 'references');
  for (const name of ['app-edit-version-lifecycle.md', 'app-edit-audit-and-history.md']) {
    const text = fs.readFileSync(path.join(appEdit, name), 'utf8');
    assert.doesNotMatch(
      text, /`[0-5]\s?(?:待上线|已上线|定时上线|审核中|审核失败|已下架)`/,
      `${name}: a lifecycle branch keys off the raw status code`);
    assert.doesNotMatch(
      text, /(?:回到|仍是|已经是|进入)\s?`[0-5]`/,
      `${name}: a lifecycle narration keys off the raw status code`);
  }
});

test('the 2026.10.31 interaction operations manuals are routed and carry their safety rules', () => {
  const manualRoot = path.join(root, 'taptap-cli', 'manual');
  const read = (relative) => fs.readFileSync(path.join(manualRoot, relative), 'utf8');
  const suite = read('taptap-suite/MANUAL.md');
  for (const name of ['taptap-whats-new', 'taptap-official-message-push', 'taptap-game-sign']) {
    assert.match(
      suite,
      new RegExp(`taptap-suite/references/${name}/MANUAL\\.md`),
      `the suite entry must route to ${name}`,
    );
  }
  assert.match(suite, /interactive-operations-flow\.md/, 'the suite entry must route to the cross-domain flow');

  // The new domains must be reachable from the entry with their own rules,
  // not just listed: each manual keeps the gate that the CLI cannot infer.
  const whatsNew = read('taptap-suite/references/taptap-whats-new/MANUAL.md');
  assert.match(whatsNew, /创建即启用/, 'whats-new creation is online immediately');
  assert.match(whatsNew, /top_types/, 'the top-slot replacement rule must be explicit');

  const push = read('taptap-suite/references/taptap-official-message-push/MANUAL.md');
  assert.match(push, /preview_fingerprint/, 'push creation must carry the preview fingerprint');
  assert.match(push, /不能默认全部/, 'the push scope must not default to all followers');

  const sign = read('taptap-suite/references/taptap-game-sign/MANUAL.md');
  assert.match(sign, /check-readiness/, 'sign review must be gated on readiness');
  assert.match(sign, /award_id/, 'daily awards must be addressed by award_id');
  assert.match(sign, /card_id/, 'cards must be addressed by card_id');

  const codes = read('taptap-suite/references/taptap-game-sign/references/code-import.md');
  assert.match(codes, /confirm_hash/, 'code import must require the preview hash');
  assert.match(codes, /task_id/, 'code import must resume the same task');
  assert.match(codes, /禁止自动再提交或换 key 重导/, 'unknown submissions are not free retries');
});

test('the 2026.11.16 sync keeps recovery, image metadata and card plans on the plugin path', () => {
  // Upstream main after the 2026.11.6 sync changed what the agent must do when
  // the server refuses on business state, made complete image metadata
  // mandatory, and split card collection out of the game-sign runbook. Each of
  // those is a decision the agent can only make from the bundled manual.
  const manualRoot = path.join(root, 'taptap-cli', 'manual');
  const read = (relative) => fs.readFileSync(path.join(manualRoot, relative), 'utf8');
  const suite = read('taptap-suite/MANUAL.md');
  const shared = read('taptap-suite/references/shared-execution.md');
  const prerequisite = read('taptap-suite/references/prerequisite-recovery.md');
  const packages = read('taptap-suite/references/taptap-package-management/MANUAL.md');
  const diagnostics = read('taptap-suite/references/taptap-package-management/references/package-management-diagnostics.md');
  const boundary = read('taptap-suite/references/package-type-boundary.md');
  const identity = read('taptap-suite/references/taptap-identity/MANUAL.md');
  const fieldMap = read('taptap-suite/references/taptap-app-edit/references/app-edit-field-map.md');
  const appEdit = read('taptap-suite/references/taptap-app-edit/references/app-edit-fields-and-packages.md');
  const materials = read('taptap-suite/references/taptap-materials/MANUAL.md');
  const search = read('taptap-suite/references/taptap-materials/references/asset-library-search.md');
  const sign = read('taptap-suite/references/taptap-game-sign/MANUAL.md');
  const runbook = read('taptap-suite/references/taptap-game-sign/references/game-sign-runbook.md');
  const cards = read('taptap-suite/references/taptap-game-sign/references/card-collection.md');
  const examples = read('taptap-suite/references/taptap-game-sign/references/game-sign-examples.md');
  const qualification = read('taptap-suite/references/taptap-qualification/references/qualification-materials.md');
  const handoff = read('taptap-suite/references/taptap-qualification/references/material-handoff-resume.md');
  const push = read('taptap-suite/references/taptap-official-message-push/references/push-runbook.md');

  // State-class failures get one routing page instead of ad-hoc retries.
  assert.match(suite, /prerequisite-recovery\.md/, 'the suite entry must route to the recovery page');
  assert.match(identity, /prerequisite-recovery\.md/, 'identity must reach the recovery page');
  for (const key of ['api/failed_precondition', 'QUALIFICATION_DOMAIN_UNSUPPORTED', '发布额度不足', '游戏暂时无法使用独立隐私声明']) {
    assert.match(prerequisite, new RegExp(key), `the recovery matrix must cover ${key}`);
  }
  assert.doesNotMatch(prerequisite, /taptap-cli (?!update\b)[a-z]/, 'the recovery page must stay on the call_tool path');

  // Package type conflicts become a diagnosed, evidence-bound recovery.
  assert.match(boundary, /apk_mini_game_play/, 'the APK mini-game slot exception must be documented');
  assert.match(diagnostics, /diagnose-package-type/, 'the conflict branch must query the diagnosis');
  assert.match(diagnostics, /recover-package-type-declaration/, 'the recovery must name the controlled command');
  assert.match(diagnostics, /additive_declaration/, 'a normal additive declaration is not a conflict');
  assert.match(diagnostics, /list-mini-app-packages/, 'mini-app capability is read from the package list');
  assert.match(packages, /明确报「小游戏功能尚未开通」才判为未开通/, 'the manual must not infer capability from the type matrix');

  // Image values now carry five info fields, and expected matches the real shape.
  assert.match(shared, /允许子目录/, 'the @file rule must allow subdirectories inside the working directory');
  assert.match(fieldMap, /`expected` 传 `null`/, 'a first write uses null, not []');
  assert.match(shared, /允许子目录/);
  assert.match(fieldMap, /图片字段的 `current_value` 是对象/, 'image current_value is an object');
  assert.match(appEdit, /image_ave/, 'image writes need the average colour');
  assert.match(materials, /image_ave\.rgb/, 'the upload handle must keep the average colour');
  assert.match(search, /场景推荐不等于尺寸合规/, 'scene recommendations are not size compliance');
  assert.match(search, /按 `asset_id` 去重/, 'cross-scene duplicates are deduplicated');

  // Card collection is a 3+1 / 3+2 plan with its own recovery and preview rules.
  assert.match(sign, /card-collection\.md/, 'the game-sign manual must route to card collection');
  assert.match(sign, /game-sign-examples\.md/, 'the game-sign manual must route to the user guide');
  assert.match(cards, /3\+1/, 'the 3+1 plan must be documented');
  assert.match(cards, /3\+2/, 'the 3+2 plan must be documented');
  assert.match(cards, /## 删除预览/, 'deleting a card needs a visible preview');
  assert.match(cards, /## 回读与结果说明/, 'card reads must distinguish saved from verified');
  assert.match(cards, /待提交／审核拒绝/, 'stock top-up is limited to editable states');
  assert.match(examples, /## 发送前检查/, 'the user guide keeps the pre-send check');
  assert.match(runbook, /export-physical-prize-recipients/, 'the export uses the short command name');
  assert.match(runbook, /save-card/, 'card operations use the short command names');
  assert.match(runbook, /不能靠补封面或反复新增奖品卡修复/, 'card_incomplete has the explicit branch');
  assert.match(push, /历史长名/, 'the push runbook records that old names remain aliases');

  // Qualification hides internal keys and needs explicit package types for AI.
  const analysis = read('taptap-suite/references/taptap-qualification/references/qualification-analysis.md');
  assert.match(analysis, /## 资质名称与审核进度/, 'gap output maps subjects to Chinese names');
  assert.match(analysis, /privacy-compliance/, 'the subject map must cover privacy');
  assert.match(qualification, /全部未接入且无证明时，明确传 `provide_aigc_service:false`、`package_types:\[\]` 和 `proof_files:\[\]`/, 'AI declaration allows empty package types and proof list when none connected');
  assert.match(handoff, /回执里的 `h5VersionId`/, 'the privacy version id source is named');
});

test('the 2026.11.19 reservation milestone sync keeps its gates on the plugin path', () => {
  // Upstream added taptap-reserve-milestone: a separate domain with its own
  // state machine (current vs submit), a no-draft rule, a hard three-tier
  // ceiling, a real readiness check before submission, and a withdrawal that
  // still reads back as rejected. None of those bindings may be lost while
  // adapting the skill into a bundled manual.
  const manualRoot = path.join(root, 'taptap-cli', 'manual');
  const read = (relative) => fs.readFileSync(path.join(manualRoot, relative), 'utf8');
  const suite = read('taptap-suite/MANUAL.md');
  const routing = read('taptap-suite/references/business-routing.md');
  const manual = read('taptap-suite/references/taptap-reserve-milestone/MANUAL.md');
  const runbook = read('taptap-suite/references/taptap-reserve-milestone/references/reserve-milestone-runbook.md');
  const guide = read('taptap-suite/references/taptap-reserve-milestone/references/reserve-milestone-guide.md');

  assert.match(
    suite,
    /taptap-suite\/references\/taptap-reserve-milestone\/MANUAL\.md/,
    'the suite entry must route to the reservation milestone manual',
  );
  assert.match(suite, /\| 预约里程碑[^|]*\| `reserve-milestone`/, 'the routing table must reach the domain');
  assert.match(routing, /预约里程碑 ≠ 签到/, 'milestones are not check-in rewards');
  assert.match(workerSource, /'reserve-milestone':/, 'the catalogue drill-down needs a display description');

  assert.match(manual, /没有单独保存服务端草稿/, 'there is no server-side draft');
  assert.match(manual, /最多 3 档/, 'the three-tier ceiling must be explicit');
  for (const command of ['get', 'list-history', 'upload-reward-image', 'check-readiness', 'submit-review', 'withdraw-review']) {
    assert.ok(
      manual.includes('reserve-milestone ' + command),
      `the manual must name reserve-milestone ${command}`,
    );
  }

  assert.match(runbook, /MILESTONE_STATUS_APPROVED/, 'approval must be judged by the status enum');
  assert.match(runbook, /MILESTONE_STATUS_REJECTED/, 'withdrawal still reads back as rejected');
  assert.match(runbook, /withdrawn_as_rejected/, 'the withdrawal receipt must be named');
  assert.match(runbook, /404 not_found/, 'a missing specified submission is not a retry prompt');
  assert.match(runbook, /is_active=true/, 'approval alone is not activation');
  assert.match(guide, /灰图/, 'the user guide explains the grayscale reward image');

  // The bundled copy is an adaptation, not a verbatim skill: running the CLI
  // directly would bypass the write gate and the failure three-state.
  assert.doesNotMatch(manual + runbook + guide, /taptap-cli reserve-milestone/, 'manuals stay on call_tool');

  for (const locale of ['zh-CN', 'en', 'ja', 'ko']) {
    const resource = JSON.parse(
      fs.readFileSync(path.join(root, 'taptap-cli', 'locales', `${locale}.json`), 'utf8'),
    );
    assert.match(
      resource.description + resource.whenToUse,
      /预约里程碑|reservation-milestone|予約マイルストーン|예약 마일스톤/,
      `${locale} metadata must mention the milestone domain`,
    );
  }
});

test('the 2026.11.27 sync adds member management and the shortened review flow', () => {
  // Upstream v2026.11.26/27 added the developer member domain, and the review
  // flow moved from the three long command names to the shortened ones with
  // the intent gate owned by app-edit. The plugin must route both without
  // leaving a second vocabulary in shared execution.
  const manualRoot = path.join(root, 'taptap-cli', 'manual');
  const read = (relative) => fs.readFileSync(path.join(manualRoot, relative), 'utf8');
  const suite = read('taptap-suite/MANUAL.md');
  const routing = read('taptap-suite/references/business-routing.md');
  const shared = read('taptap-suite/references/shared-execution.md');
  const prerequisite = read('taptap-suite/references/prerequisite-recovery.md');
  const identity = read('taptap-suite/references/taptap-identity/MANUAL.md');
  const member = read('taptap-suite/references/taptap-member/MANUAL.md');
  const memberRef = read('taptap-suite/references/taptap-member/references/member-permissions.md');
  const appEdit = read('taptap-suite/references/taptap-app-edit/MANUAL.md');
  const audit = read('taptap-suite/references/taptap-app-edit/references/app-edit-audit-and-history.md');
  const qualification = read('taptap-suite/references/taptap-qualification/MANUAL.md');
  const qualificationAnalysis = read('taptap-suite/references/taptap-qualification/references/qualification-analysis.md');
  const materials = read('taptap-suite/references/taptap-materials/MANUAL.md');
  const uploadImage = read('taptap-suite/references/taptap-community-management/references/upload-image.md');
  const uploadVideo = read('taptap-suite/references/taptap-community-management/references/upload-video.md');

  // The member domain is reachable from the entry, identity and routing page.
  assert.match(suite, /taptap-suite\/references\/taptap-member\/MANUAL\.md/, 'the suite entry must route to member');
  assert.match(suite, /\| 查厂商成员[^|]*\| `member`/, 'the routing table must reach member management');
  assert.match(routing, /成员权限与当前身份/, 'member and identity are different questions');
  assert.match(identity, /taptap-member\/MANUAL\.md/, 'identity must hand member questions over');
  assert.match(workerSource, /member: '厂商成员/, 'the catalogue drill-down needs a display description');
  for (const command of ['check-access', '+export', 'set-alias', 'create-role', 'set-app-roles', 'remove', 'list-changes']) {
    assert.ok((member + memberRef).includes('member ' + command), `the manual must name member ${command}`);
  }
  assert.match(member, /厂商主管理员/, 'member writes are gated on the developer admin role');
  assert.match(memberRef, /idempotency_key/, 'member writes carry an idempotency key');
  assert.match(memberRef, /region_filtered/, 'hidden regional roles must not be silently dropped');
  assert.match(memberRef, /expected_version/, 'removal is guarded by the read version');
  assert.doesNotMatch(member + memberRef, /taptap-cli member/, 'manuals stay on call_tool');

  // Review intent lives in app-edit; shared execution no longer keeps a second list.
  assert.match(audit, /#### 提审意图门禁/);
  assert.match(audit, /precheck-review/);
  assert.match(audit, /submit-review/);
  assert.match(audit, /#### 提审前检查/);
  assert.match(appEdit, /app analyze-status/);
  assert.doesNotMatch(shared, /### 提审意图门禁/, 'the shared page must not keep a competing intent list');

  // The gateway version gate has one recovery path: upgrade, then retry.
  assert.match(shared, /compatibility\/upgrade_required/);
  assert.match(prerequisite, /compatibility\/upgrade_required/);
  assert.match(prerequisite, /taptap-cli update/, 'the 426 row must name the upgrade step');

  // Qualification short names and the package network scan.
  assert.match(qualification, /qualification get-assessment/);
  assert.match(qualification, /qualification save-draft/);
  assert.match(qualificationAnalysis, /## 包体联网检测/);
  assert.match(qualificationAnalysis, /## 纠正已填事实/);
  assert.match(qualificationAnalysis, /icp_gate_enabled/, 'the scan result must respect the ICP gate');

  // Upload guidance now separates upload completion from downstream writes.
  assert.match(materials, /六个端到端 shortcut 接收位置参数/);
  assert.match(materials, /仅上传时,交付回执/);
  assert.match(uploadImage, /仅上传时拿到/);
  assert.match(uploadVideo, /networkRequests/);

  for (const locale of ['zh-CN', 'en', 'ja', 'ko']) {
    const resource = JSON.parse(
      fs.readFileSync(path.join(root, 'taptap-cli', 'locales', `${locale}.json`), 'utf8'),
    );
    assert.match(
      resource.description + resource.whenToUse,
      /成员|member|メンバー|구성원/,
      `${locale} metadata must mention member management`,
    );
  }
});

test('the 2026.12.1 sync adds readiness, account profiles and the privacy flow', () => {
  // Upstream v2026.12.1 adds app +readiness, account profiles, a direct
  // --dev-id/--app-id path for single-game queries, and an independent privacy
  // declaration flow for H5/Spark/mini-games. Each changes what the agent must
  // do before submitting or reporting status, so the bundled manual has to
  // carry the contract instead of leaving the old analyze-status path.
  const manualRoot = path.join(root, 'taptap-cli', 'manual');
  const read = (relative) => fs.readFileSync(path.join(manualRoot, relative), 'utf8');
  const suite = read('taptap-suite/MANUAL.md');
  const shared = read('taptap-suite/references/shared-execution.md');
  const identity = read('taptap-suite/references/taptap-identity/MANUAL.md');
  const appEdit = read('taptap-suite/references/taptap-app-edit/MANUAL.md');
  const audit = read('taptap-suite/references/taptap-app-edit/references/app-edit-audit-and-history.md');
  const fields = read('taptap-suite/references/taptap-app-edit/references/app-edit-fields-and-packages.md');
  const qualification = read('taptap-suite/references/taptap-qualification/MANUAL.md');
  const analysis = read('taptap-suite/references/taptap-qualification/references/qualification-analysis.md');
  const draft = read('taptap-suite/references/taptap-qualification/references/qualification-draft.md');
  const handoff = read('taptap-suite/references/taptap-qualification/references/material-handoff-resume.md');
  const ingest = read('taptap-suite/references/taptap-materials/references/asset-library-ingest.md');

  // Whole-listing readiness is a first-class call, not a collection of reads.
  assert.match(suite, /app \+readiness/, 'the entry must route readiness checks');
  assert.match(appEdit, /app \+readiness/, 'app-edit must name the readiness call');
  assert.match(audit, /#### 查看整版准备情况/, 'readiness needs its own section');
  assert.match(audit, /with_precheck/, 'the full precheck switch must be documented');
  assert.match(audit, /submission\.can_submit/, 'null readiness must be explained');
  assert.match(audit, /review\.preaudit/, 'preaudit is separate from qualification progress');

  // Account profiles are user-visible and must not be switched autonomously.
  assert.match(identity, /profile list/);
  assert.match(identity, /profile use/);
  assert.match(identity, /不要主动切换、删除或改写用户的默认 profile/);
  assert.match(identity, /page_navigation/, 'missing public links fall back to a menu path');
  assert.match(identity, /直接在查询命令上传 `developer_id` 和 `app_id`/);
  assert.match(workerSource, /profile: '查看\/切换 TapTap 账号 profile'/);

  // Qualification uses explicit JSON and the independent privacy flow.
  assert.match(shared, /按\[资质手册\][^\n]*选择对应查询并显式传 `json:true`/);
  assert.match(shared, /error\.hint` 提供英文恢复步骤/);
  assert.match(qualification, /qualification get-privacy-progress/);
  assert.match(qualification, /save-mini-app-no-processing-draft|不处理个人信息/);
  assert.match(handoff, /## 隐私声明办理流程/);
  assert.match(handoff, /review_state/);
  assert.match(handoff, /effective_state/);
  assert.match(handoff, /prepare-privacy-scan/);
  assert.match(handoff, /submit-privacy-review/);
  assert.match(analysis, /## 面向用户的回复/);
  assert.match(draft, /qualification save-draft/);

  // Text-field module selection and invalid field recovery are explicit.
  assert.match(fields, /首页推荐语读 `profile-promotion`/);
  assert.match(fields, /save-changes --dry-run/);
  assert.match(ingest, /横版和方形宣传图都要展示完整游戏名/);
});

test('the 2026.12.7 sync adds store ranks, game services and development guides', () => {
  // v2026.12.2–12.7 added two new domains and several existing-domain entry
  // points. The bundled manual has to route them without turning tutorials into
  // fake operations or treating public ranks as backend metrics.
  const manualRoot = path.join(root, 'taptap-cli', 'manual');
  const read = (relative) => fs.readFileSync(path.join(manualRoot, relative), 'utf8');
  const suite = read('taptap-suite/MANUAL.md');
  const routing = read('taptap-suite/references/business-routing.md');
  const dashboard = read('taptap-suite/references/taptap-dashboard-stats/MANUAL.md');
  const rankRef = read('taptap-suite/references/taptap-dashboard-stats/references/public-store-rank.md');
  const community = read('taptap-suite/references/taptap-community-management/MANUAL.md');
  const identity = read('taptap-suite/references/taptap-identity/MANUAL.md');
  const packages = read('taptap-suite/references/taptap-package-management/MANUAL.md');
  const materials = read('taptap-suite/references/taptap-materials/MANUAL.md');
  const player = read('taptap-suite/references/taptap-player-feedback/MANUAL.md');
  const qualification = read('taptap-suite/references/taptap-qualification/MANUAL.md');
  const qualificationAnalysis = read('taptap-suite/references/taptap-qualification/references/qualification-analysis.md');
  const audit = read('taptap-suite/references/taptap-app-edit/references/app-edit-audit-and-history.md');
  const development = read('taptap-suite/references/taptap-development/MANUAL.md');
  const gameService = read('taptap-suite/references/taptap-game-service/MANUAL.md');

  // New domains are reachable and keep tutorials separate from resources.
  assert.match(suite, /taptap-suite\/references\/taptap-development\/MANUAL\.md/);
  assert.match(suite, /taptap-suite\/references\/taptap-game-service\/MANUAL\.md/);
  assert.match(suite, /\| 游戏内玩家排行榜[^|]*\| `game-service`/);
  assert.match(suite, /\| 接入、优化、排查或构建检查[^|]*\| `development`/);
  assert.match(routing, /接入教程 ≠ 资源修改/);
  assert.match(development, /教程不等于接口/);
  assert.match(development, /联机静态检查通过不等于联机实测通过/);
  assert.match(gameService, /部分成功/);
  assert.match(gameService, /真实 ID/);

  // Public store ranks are not backend metrics and not game-service boards.
  assert.match(dashboard, /rank list-boards/);
  assert.match(dashboard, /rank app/);
  assert.match(dashboard, /public-store-rank\.md/);
  assert.match(rankRef, /app_id:\[/, 'batch rank examples use repeatable arrays');
  assert.match(dashboard, /instant-game-overviews\.md/);
  assert.match(routing, /商店公开榜单 ≠ 后台排行指标 ≠ 游戏内排行榜配置/);

  // Existing domains gained new entry points.
  assert.match(community, /list-forum-contents/);
  assert.match(community, /forum-feed\.md/);
  assert.match(identity, /app \+bind-project/);
  assert.match(identity, /project-binding\.md/);
  assert.match(packages, /h5-directory-upload\.md/);
  assert.match(materials, /archive_preflight\.failure/);
  assert.match(materials, /`upload-h5-package` 也接受构建目录/);
  assert.match(player, /review-actions\.md/);
  assert.match(player, /like-review|点赞/);
  assert.match(player, /reply-review|官方回复/);
  assert.match(audit, /`banner_4` 是横版宣传图/);
  assert.match(qualification, /安卓商店页附带小游戏试玩/);
  assert.match(qualificationAnalysis, /preview-assessment/);
  assert.match(qualificationAnalysis, /最新 H5 包/);

  // Discovery metadata names the new domains.
  for (const locale of ['zh-CN', 'en', 'ja', 'ko']) {
    const resource = JSON.parse(
      fs.readFileSync(path.join(root, 'taptap-cli', 'locales', `${locale}.json`), 'utf8'),
    );
    assert.match(resource.description + resource.whenToUse, /榜单|ranks|順位|순위/);
    assert.match(resource.description + resource.whenToUse, /开发|dev guides|開発|개발/);
  }
  assert.match(workerSource, /development: '开发接入/);
  assert.match(workerSource, /'game-service': '游戏生态服务/);
  assert.match(workerSource, /rank: '查询中国区 TapTap 商店公开榜单'/);
});

test('the 2026.12.8 sync separates player tests from release status', () => {
  // v2026.12.8 renames CBT/OBT to 小范围邀请测试 / 公开测试 and adds an explicit
  // guard against using region_flag_* edits as a test. It also clarifies the
  // two meanings of distribution value 4, rank flag errors and scan limits.
  const manualRoot = path.join(root, 'taptap-cli', 'manual');
  const read = (relative) => fs.readFileSync(path.join(manualRoot, relative), 'utf8');
  const suite = read('taptap-suite/MANUAL.md');
  const routing = read('taptap-suite/references/business-routing.md');
  const testPlan = read('taptap-suite/references/taptap-test-plan/MANUAL.md');
  const testCreation = read('taptap-suite/references/taptap-test-plan/references/test-plan-creation.md');
  const testFaq = read('taptap-suite/references/taptap-test-plan/references/test-plan-faq.md');
  const packages = read('taptap-suite/references/taptap-package-management/MANUAL.md');
  const diagnostics = read('taptap-suite/references/taptap-package-management/references/package-management-diagnostics.md');
  const fieldMap = read('taptap-suite/references/taptap-app-edit/references/app-edit-field-map.md');
  const audit = read('taptap-suite/references/taptap-app-edit/references/app-edit-audit-and-history.md');
  const qualification = read('taptap-suite/references/taptap-qualification/references/qualification-analysis.md');
  const rank = read('taptap-suite/references/taptap-dashboard-stats/references/public-store-rank.md');
  const metrics = read('taptap-suite/references/taptap-dashboard-stats/references/dashboard-metrics-cheatsheet.md');
  const rules = read('taptap-suite/references/official-review-rules-v4.md');

  // Player tests are a separate skill and never a region_flag edit.
  assert.match(suite, /\| 管理玩家测试计划[^|]*\| `test-plan`/);
  assert.match(routing, /发布状态 ≠ 玩家测试计划/);
  assert.match(routing, /严禁改 `region_flag_\*`/);
  assert.match(testPlan, /玩家测试计划与发布状态不同/);
  assert.match(testPlan, /小范围邀请测试（CBT）/);
  assert.match(testPlan, /公开测试（OBT）/);
  assert.match(testPlan, /H5 \/ 关卡不能建玩家测试计划/);
  assert.match(testCreation, /## 术语/);
  assert.match(testCreation, /内部测试[^\n]*仅查询/);
  assert.match(testCreation, /不得改 `region_flag_\*`/);
  assert.match(testFaq, /H5 \/ 关卡能否进入玩家测试计划/);
  assert.match(diagnostics, /自测二维码与玩家测试计划是两件事/);
  assert.match(packages, /玩家测试计划资格\/激活码/);

  // Distribution value 4 is still 正式上线, with a 测试 badge.
  assert.match(fieldMap, /无版号游戏可能以试玩形式公开并展示【测试】标签/);
  assert.match(fieldMap, /`0` 和 `4` 都可显示为正式上线/);
  assert.match(audit, /复述“敬请期待”“正式上线”/);
  assert.match(qualification, /正式上线（试玩形式，底层值 4/);

  // Rank hints and scan limits.
  assert.match(rank, /## 常见报错与纠正/);
  assert.match(rank, /部分失败/);
  assert.match(metrics, /小范围邀请测试评价/);
  assert.match(rules, /官方原文用「正式上线开放下载或开放试玩版」/);

  for (const locale of ['zh-CN', 'en', 'ja', 'ko']) {
    const resource = JSON.parse(
      fs.readFileSync(path.join(root, 'taptap-cli', 'locales', `${locale}.json`), 'utf8'),
    );
    assert.match(resource.description + resource.whenToUse, /玩家测试计划|player tests|プレイヤーテスト計画|플레이어 테스트 플랜/);
  }
});

test('the 2026.12.10 sync adds manual publication and release-settings actions', () => {
  // v2026.12.10 adds status 6 (manual_ready), publish-now, release setting
  // changes during review, and cancellation of either manual or scheduled
  // pending releases. These must not fall back to the old scheduled-only path.
  const manualRoot = path.join(root, 'taptap-cli', 'manual');
  const read = (relative) => fs.readFileSync(path.join(manualRoot, relative), 'utf8');
  const appEdit = read('taptap-suite/references/taptap-app-edit/MANUAL.md');
  const analysis = read('taptap-suite/references/taptap-app-edit/references/app-edit-analysis.md');
  const audit = read('taptap-suite/references/taptap-app-edit/references/app-edit-audit-and-history.md');
  const lifecycle = read('taptap-suite/references/taptap-app-edit/references/app-edit-version-lifecycle.md');

  assert.match(lifecycle, /manual_ready/);
  assert.match(lifecycle, /publish-now/);
  assert.match(lifecycle, /update-release-settings/);
  assert.match(lifecycle, /cancel-pending-release/);
  assert.match(lifecycle, /待手动发布/);
  assert.match(audit, /#### G-2\. 取消待发/);
  assert.match(audit, /#### G-3\. 修改发布设置/);
  assert.match(audit, /#### G-4\. 确认上线/);
  assert.match(audit, /publish-now/);
  assert.match(analysis, /## Agent 读取发布安排/);
  assert.match(analysis, /schedule_context/);
  assert.match(audit, /手动用 `\{"kind":"manual"\}`/);
  assert.doesNotMatch(audit, /只允许 `\{"kind":"immediate"\}` 或/);
  assert.match(appEdit, /改发布设置、待发上线或取消、撤审、重置草稿/);
  assert.match(appEdit, /publish-now/);
});

test('repeatable launch_arg expands from arrays and inherit_launch_configs forwards as a boolean flag', async () => {
  const [explicitReply, inheritReply] = await callWorker([
    callTool('upload-pc-package', {
      cli_path: fakeCli,
      workdir: root,
      args: {
        _positional: ['./game.zip'],
        developer_id: '10',
        app_id: '20',
        launch_exe: 'game.exe',
        launch_arg: ['--windowed', '-dx11'],
        version: '1.0.0',
        dry_run: true,
      },
    }),
    callTool('upload-pc-package', {
      cli_path: fakeCli,
      workdir: root,
      args: {
        _positional: ['./game.zip'],
        developer_id: '10',
        app_id: '20',
        inherit_launch_configs: true,
        version: '1.0.1',
        dry_run: true,
      },
    }),
  ]);
  assert.equal(explicitReply.result.ok, true);
  assert.deepEqual(explicitReply.result.data.envelope.data.echo, [
    'upload-pc-package', './game.zip',
    '--dev-id', '10',
    '--app-id', '20',
    '--launch-exe', 'game.exe',
    '--launch-arg', '--windowed',
    '--launch-arg', '-dx11',
    '--version', '1.0.0',
    '--dry-run',
  ]);
  assert.equal(inheritReply.result.ok, true);
  assert.deepEqual(inheritReply.result.data.envelope.data.echo, [
    'upload-pc-package', './game.zip',
    '--dev-id', '10',
    '--app-id', '20',
    '--inherit-launch-configs',
    '--version', '1.0.1',
    '--dry-run',
  ]);
});

test('the 2026.12.14 sync allows OBT non-wipe data and adds Windows launch-config inheritance', () => {
  // v2026.12.14 allows OBT is_wipe_data=false (default true), updates test-plan
  // examples to the shortened command names, and adds --inherit-launch-configs
  // / launch_configs guidance for Windows PC packages.
  const manualRoot = path.join(root, 'taptap-cli', 'manual');
  const read = (relative) => fs.readFileSync(path.join(manualRoot, relative), 'utf8');
  const testPlan = read('taptap-suite/references/taptap-test-plan/MANUAL.md');
  const testFaq = read('taptap-suite/references/taptap-test-plan/references/test-plan-faq.md');
  const patterns = read('taptap-suite/references/cli-command-patterns.md');
  const materials = read('taptap-suite/references/taptap-materials/MANUAL.md');
  const packages = read('taptap-suite/references/taptap-package-management/MANUAL.md');

  assert.match(testPlan, /test-plan get-environment/);
  assert.match(testPlan, /test-plan get-policy/);
  assert.match(testPlan, /test-plan create"/);
  assert.match(testPlan, /`is_wipe_data` 省略时默认 `true`\(删档\),也支持显式传 `false`\(不删档\)/);
  assert.doesNotMatch(testPlan, /is_wipe_data` 只能为 `true` 或省略/);
  assert.match(testFaq, /公开测试（OBT）默认删档/);
  assert.doesNotMatch(testFaq, /OBT 强制删档/);

  assert.match(patterns, /inherit_launch_configs:true/);
  assert.match(patterns, /launch_arg:\["--windowed"\]/);
  assert.match(materials, /inherit_launch_configs:true/);
  assert.match(materials, /data\.launch_configs/);
  assert.match(materials, /`upload-pc-package` 的 `inherit_launch_configs` 与资料视频预览会读取实时元数据/);
  assert.match(packages, /及 `launch_configs`/);
});



test('the 2026.12.16 sync adds new-version, image-gallery and expanded services', async () => {
  // v2026.12.15–12.16 adds two new domains (new-version, image-gallery), a
  // three-engine readiness read (app +ecosystem-status), minigame config and
  // Spark project binding, cross-runtime capability status and official docs
  // search, and achievement / IAP / cloud-save resources under game-service.
  const manualRoot = path.join(root, 'taptap-cli', 'manual');
  const read = (relative) => fs.readFileSync(path.join(manualRoot, relative), 'utf8');
  const suite = read('taptap-suite/MANUAL.md');
  const routing = read('taptap-suite/references/business-routing.md');
  const newVersion = read('taptap-suite/references/taptap-new-version/MANUAL.md');
  const newVersionRunbook = read('taptap-suite/references/taptap-new-version/references/new-version-runbook.md');
  const giftRunbook = read('taptap-suite/references/taptap-new-version/references/gift-runbook.md');
  const imageGallery = read('taptap-suite/references/taptap-image-gallery/MANUAL.md');
  const galleryRunbook = read('taptap-suite/references/taptap-image-gallery/references/image-gallery-runbook.md');
  const appEdit = read('taptap-suite/references/taptap-app-edit/MANUAL.md');
  const miniAppConfig = read('taptap-suite/references/taptap-app-edit/references/mini-app-config.md');
  const ecosystem = read('taptap-suite/references/taptap-app-edit/references/ecosystem-readiness.md');
  const development = read('taptap-suite/references/taptap-development/MANUAL.md');
  const capability = read('taptap-suite/references/taptap-development/references/capability-matrix.md');
  const officialDocs = read('taptap-suite/references/taptap-development/references/official-docs-and-integrate.md');
  const gameService = read('taptap-suite/references/taptap-game-service/MANUAL.md');
  const achievement = read('taptap-suite/references/taptap-game-service/references/achievement.md');
  const iap = read('taptap-suite/references/taptap-game-service/references/iap.md');
  const cloudSave = read('taptap-suite/references/taptap-game-service/references/cloud-save.md');
  const leaderboard = read('taptap-suite/references/taptap-game-service/references/leaderboard.md');
  const materials = read('taptap-suite/references/taptap-materials/MANUAL.md');
  const ingest = read('taptap-suite/references/taptap-materials/references/asset-library-ingest.md');
  const packages = read('taptap-suite/references/taptap-package-management/MANUAL.md');
  const miniVersion = read('taptap-suite/references/taptap-package-management/references/mini-app-version-workflow.md');

  // Two new domains are routed from the suite entry and keep their own manuals.
  assert.match(suite, /`taptap-new-version` \| `taptap-suite\/references\/taptap-new-version\/MANUAL\.md`/);
  assert.match(suite, /`taptap-image-gallery` \| `taptap-suite\/references\/taptap-image-gallery\/MANUAL\.md`/);
  assert.match(suite, /\| 新版本运营详情页、运营活动草稿 \| `new-version`/);
  assert.match(suite, /\| 玩家图文投稿作品[^|]*\| `image-gallery`/);
  assert.match(routing, /新版本运营与包体更新分流/);
  assert.match(routing, /不复用资料提审命令/);
  assert.match(newVersion, /preview-draft/);
  assert.match(newVersion, /check-readiness/);
  assert.match(newVersion, /call_tool\(name:"new-version submit-review"/);
  assert.match(newVersionRunbook, /save-draft/);
  assert.match(giftRunbook, /upload-gift-codes/);

  // Image gallery covers player works, artwork slots and prize review.
  assert.match(imageGallery, /图集活动/);
  assert.match(imageGallery, /玩家投稿作品/);
  assert.match(imageGallery, /奖品/);
  assert.match(galleryRunbook, /submit-review/);
  assert.match(galleryRunbook, /list-submissions/);

  // app-edit gains Spark project binding, minigame configuration and ecosystem readiness.
  assert.match(appEdit, /\+bind-spark-project/);
  assert.match(appEdit, /\| 小游戏基础配置/);
  assert.match(appEdit, /app \+ecosystem-status/);
  assert.match(appEdit, /mini-app-config\.md/);
  assert.match(appEdit, /ecosystem-readiness\.md/);
  assert.match(miniAppConfig, /get-mini-app-base-config/);
  assert.match(miniAppConfig, /list-spark-user-projects/);
  assert.match(miniAppConfig, /\+bind-spark-project/);
  assert.match(ecosystem, /out_of_minigame_scope: true/);
  assert.match(ecosystem, /不触发 `precheck-review`/);

  // development adds cross-runtime capabilities, official docs and check flows.
  assert.match(development, /development capabilities/);
  assert.match(development, /--errno/);
  assert.match(development, /官方文档为唯一事实源/);
  assert.match(development, /official-docs-and-integrate\.md/);
  assert.match(development, /capability-matrix\.md/);
  assert.match(capability, /supported_features/);
  assert.match(capability, /status：`supported`/);
  assert.match(officialDocs, /reference_only/);
  assert.match(officialDocs, /shop_present/);

  // game-service expands leaderboard and adds achievement, IAP and cloud-save.
  assert.match(gameService, /achievement/);
  assert.match(gameService, /iap/);
  assert.match(gameService, /cloud-save/);
  assert.match(gameService, /clear-score/);
  assert.match(gameService, /create-rewarded-space/);
  assert.match(achievement, /is_step=true/);
  assert.match(achievement, /steps` 必须为大于等于 2/);
  assert.match(iap, /payment_panel_mode/);
  assert.match(iap, /check-readiness/);
  assert.match(cloudSave, /list-player-saves/);
  assert.match(leaderboard, /list-scores/);
  assert.match(leaderboard, /set-score-blocked/);

  // Materials and package management gain player-series and mini-app version flows.
  assert.match(materials, /玩家投稿组图/);
  assert.match(ingest, /image_gallery_work_series/);
  assert.match(packages, /\+create-mini-app-version/);
  assert.match(miniVersion, /submitted_readback_pending/);
  assert.match(miniVersion, /idempotency-key/);

  // Worker, manifest and locales advertise the new domains.
  assert.match(workerSource, /'new-version':/);
  assert.match(workerSource, /'image-gallery':/);
  assert.match(workerSource, /'game-service': '游戏生态服务:排行榜、成就、内购/);
  assert.match(workerSource, /'new-version': '新版本运营:版本预约页/);
  for (const locale of ['zh-CN', 'en', 'ja', 'ko']) {
    const resource = JSON.parse(
      fs.readFileSync(path.join(root, 'taptap-cli', 'locales', `${locale}.json`), 'utf8'),
    );
    assert.match(resource.description + resource.whenToUse, /新版本运营|new-version|新バージョン|새 버전/);
    assert.match(resource.description + resource.whenToUse, /图集|gallery|図集|갤러리/);
  }

  // Both new services merge their OpenAPI catalogue schema into the drill-down.
  const [newVersionList, galleryList] = await callWorker([
    listTools('new-version', { cli_path: fakeCli }),
    listTools('image-gallery', { cli_path: fakeCli }),
  ]);
  for (const [reply, expected] of [
    [newVersionList, 'new-version list-new-versions'],
    [galleryList, 'image-gallery list-activities'],
  ]) {
    assert.equal(reply.result.ok, true);
    const operation = reply.result.data.operations.find((op) => op.name === expected);
    assert.ok(operation, `${expected} is listed`);
    assert.ok(operation.inputSchema, `${expected} keeps its argument schema`);
  }
});

test('the 2026.12.19 sync adds publish-game, local preview, complaints and aggregate workflows', async () => {
  const manualRoot = path.join(root, 'taptap-cli', 'manual');
  const read = (relative) => fs.readFileSync(path.join(manualRoot, relative), 'utf8');
  const suite = read('taptap-suite/MANUAL.md');
  const routing = read('taptap-suite/references/business-routing.md');
  const shared = read('taptap-suite/references/shared-execution.md');
  const appEdit = read('taptap-suite/references/taptap-app-edit/MANUAL.md');
  const audit = read('taptap-suite/references/taptap-app-edit/references/app-edit-audit-and-history.md');
  const development = read('taptap-suite/references/taptap-development/MANUAL.md');
  const localPreview = read('taptap-suite/references/taptap-development/references/local-preview.md');
  const officialDocs = read('taptap-suite/references/taptap-development/references/official-docs-and-integrate.md');
  const buildCheck = read('taptap-suite/references/taptap-development/references/build-and-static-check.md');
  const gameService = read('taptap-suite/references/taptap-game-service/MANUAL.md');
  const achievement = read('taptap-suite/references/taptap-game-service/references/achievement.md');
  const iap = read('taptap-suite/references/taptap-game-service/references/iap.md');
  const leaderboard = read('taptap-suite/references/taptap-game-service/references/leaderboard.md');
  const adConfig = read('taptap-suite/references/taptap-game-service/references/ad-config.md');
  const packages = read('taptap-suite/references/taptap-package-management/MANUAL.md');
  const diagnostics = read('taptap-suite/references/taptap-package-management/references/package-management-diagnostics.md');
  const handoff = read('taptap-suite/references/taptap-qualification/references/material-handoff-resume.md');
  const player = read('taptap-suite/references/taptap-player-feedback/MANUAL.md');
  const complaints = read('taptap-suite/references/taptap-player-feedback/references/review-complaints.md');
  const queries = read('taptap-suite/references/taptap-player-feedback/references/player-feedback-queries.md');

  // Suite entry and shared execution route bundled publish and local preview.
  assert.match(suite, /\| 帮我发布游戏、把这个游戏上架到 TapTap \| .app-edit./);
  assert.match(suite, /app \+publish-game/);
  assert.match(suite, /本地预览/);
  assert.match(suite, /投诉/);
  assert.match(routing, /带包发布/);
  assert.match(routing, /本地预览调试 ≠ 云端包体自测二维码/);
  assert.match(shared, /app \+publish-game/);
  assert.match(shared, /单独签约、额外风险确认仍须另行授权/);

  // app-edit adds bundled publish-game and targeted release.
  assert.match(appEdit, /\+publish-game/);
  assert.match(appEdit, /带包发布/);
  assert.match(appEdit, /正式发布/);
  assert.match(appEdit, /play_on/);
  assert.match(audit, /#### 带包发布/);
  assert.match(audit, /#### 正式发布/);
  assert.match(audit, /precheck\.blockers/);
  assert.match(audit, /readback=confirmed/);
  assert.match(audit, /status=online/);
  assert.match(audit, /release\.play_targets/);
  assert.match(audit, /app \+publish-game/);

  // development adds local preview, safe-area guidance and template gating.
  assert.match(development, /development preview/);
  assert.match(development, /local-preview\.md/);
  assert.match(development, /本地预览与 DOM 检查不替代真机实测/);
  assert.match(development, /not_applicable/);
  assert.match(development, /safe-area-inset/);
  assert.match(localPreview, /device_check: "not_a_device"/);
  assert.match(localPreview, /viewport-fit=cover/);
  assert.match(localPreview, /getMenuButtonBoundingClientRect/);
  assert.match(localPreview, /--mode miniapp/);
  assert.match(officialDocs, /not_applicable/);
  assert.match(officialDocs, /leaderboard-manager/);
  assert.match(officialDocs, /export-constants/);
  assert.match(buildCheck, /local-preview\.md/);

  // game-service adds sync workflows, exports and stricter leaderboard rules.
  assert.match(gameService, /\+sync-products/);
  assert.match(gameService, /聚合工作流/);
  assert.match(gameService, /whitelist_only=true/);
  assert.match(gameService, /18 位/);
  assert.match(gameService, /calc_type/);
  assert.match(achievement, /--icon-file/);
  assert.match(achievement, /\+sync/);
  assert.match(iap, /\+sync-products/);
  assert.match(iap, /prune-skus/);
  assert.match(leaderboard, /whitelist_only=true/);
  assert.match(leaderboard, /500001/);
  assert.match(adConfig, /TapADN/);

  // package upload matrix and privacy scan distinctions.
  assert.match(packages, /平台、包体类型、上传命令与绑定槽位对照表/);
  assert.match(diagnostics, /上传命令与绑定槽位/);
  assert.match(diagnostics, /launch_exe/);
  assert.match(handoff, /PRIVACY_SCAN_REPORT_EXPIRED_OR_MISMATCH/);
  assert.match(handoff, /PRIVACY_MAKER_SCAN_INCOMPLETE/);
  assert.match(handoff, /limitations/);
  assert.doesNotMatch(handoff, /taptap-cli [a-z]/);

  // player-feedback adds complaint workflow and 400 pagination semantics.
  assert.match(player, /review-complaints\.md/);
  assert.match(player, /\+complain-reviews/);
  assert.match(player, /最多 100 条/);
  assert.match(player, /每批最多 50 条/);
  assert.match(player, /越界返回 400/);
  assert.match(complaints, /confirmation_hash/);
  assert.match(complaints, /--confirm-hash/);
  assert.match(queries, /truncated=true/);
  assert.doesNotMatch(queries, /空列表 \+ .total=0./);

  // Worker, overlay and locales advertise the new capabilities.
  assert.match(workerSource, /'play-on', 'level'/);
  assert.match(workerSource, /'icon-file'/);
  assert.match(workerSource, /LOCAL_FILE_FLAGS/);
  assert.match(workerSource, /本地预览/);
  for (const locale of ['zh-CN', 'en', 'ja', 'ko']) {
    const resource = JSON.parse(
      fs.readFileSync(path.join(root, 'taptap-cli', 'locales', locale + '.json'), 'utf8'),
    );
    assert.match(resource.description + resource.whenToUse, /本地预览|preview|ローカルプレビュー|로컬 미리보기/);
    assert.match(resource.description + resource.whenToUse, /投诉|complaints|通報|신고/);
  }
});

test('array flags for readiness play-on and preview logs expand as repeated flags', async () => {
  const [ready, logs] = await callWorker([
    callTool('app +readiness', { cli_path: fakeCli, args: { developer_id: '1', app_id: '2', play_on: ['android', 'ios'] } }),
    callTool('development preview logs', { cli_path: fakeCli, args: { level: ['error', 'exception'], lines: 50 } }),
  ]);
  assert.equal(ready.result.ok, true);
  assert.deepEqual(ready.result.data.envelope.data.echo, [
    'app', '+readiness', '--dev-id', '1', '--app-id', '2',
    '--play-on', 'android', '--play-on', 'ios',
  ]);
  assert.equal(logs.result.ok, true);
  assert.deepEqual(logs.result.data.envelope.data.echo, [
    'development', 'preview', 'logs', '--level', 'error', '--level', 'exception', '--lines', '50',
  ]);
});

test('the 2026.12.23 sync adds miniapp ads, sign uploads and qualification/privacy updates', () => {
  const manualRoot = path.join(root, 'taptap-cli', 'manual');
  const read = (relative) => fs.readFileSync(path.join(manualRoot, relative), 'utf8');
  const suite = read('taptap-suite/MANUAL.md');
  const routing = read('taptap-suite/references/business-routing.md');
  const interactive = read('taptap-suite/references/interactive-operations-flow.md');
  const prerequisite = read('taptap-suite/references/prerequisite-recovery.md');
  const appEdit = read('taptap-suite/references/taptap-app-edit/MANUAL.md');
  const audit = read('taptap-suite/references/taptap-app-edit/references/app-edit-audit-and-history.md');
  const analysis = read('taptap-suite/references/taptap-app-edit/references/app-edit-analysis.md');
  const execRules = read('taptap-suite/references/taptap-app-edit/references/app-edit-execution-rules.md');
  const fieldMap = read('taptap-suite/references/taptap-app-edit/references/app-edit-field-map.md');
  const fields = read('taptap-suite/references/taptap-app-edit/references/app-edit-fields-and-packages.md');
  const levelUpgrade = read('taptap-suite/references/taptap-app-edit/references/app-edit-level-upgrade.md');
  const miniConfig = read('taptap-suite/references/taptap-app-edit/references/mini-app-config.md');
  const creation = read('taptap-suite/references/taptap-app-edit/references/publish-game-creation.md');
  const development = read('taptap-suite/references/taptap-development/MANUAL.md');
  const buildCheck = read('taptap-suite/references/taptap-development/references/build-and-static-check.md');
  const capability = read('taptap-suite/references/taptap-development/references/capability-matrix.md');
  const gameService = read('taptap-suite/references/taptap-game-service/MANUAL.md');
  const adConfig = read('taptap-suite/references/taptap-game-service/references/ad-config.md');
  const gameSign = read('taptap-suite/references/taptap-game-sign/MANUAL.md');
  const signRunbook = read('taptap-suite/references/taptap-game-sign/references/game-sign-runbook.md');
  const codeImport = read('taptap-suite/references/taptap-game-sign/references/code-import.md');
  const newVersion = read('taptap-suite/references/taptap-new-version/MANUAL.md');
  const newVersionRunbook = read('taptap-suite/references/taptap-new-version/references/new-version-runbook.md');
  const giftRunbook = read('taptap-suite/references/taptap-new-version/references/gift-runbook.md');
  const packages = read('taptap-suite/references/taptap-package-management/MANUAL.md');
  const h5Upload = read('taptap-suite/references/taptap-package-management/references/h5-directory-upload.md');
  const miniVersion = read('taptap-suite/references/taptap-package-management/references/mini-app-version-workflow.md');
  const diagnostics = read('taptap-suite/references/taptap-package-management/references/package-management-diagnostics.md');
  const qualification = read('taptap-suite/references/taptap-qualification/MANUAL.md');
  const handoff = read('taptap-suite/references/taptap-qualification/references/material-handoff-resume.md');
  const qualAnalysis = read('taptap-suite/references/taptap-qualification/references/qualification-analysis.md');
  const qualDraft = read('taptap-suite/references/taptap-qualification/references/qualification-draft.md');
  const qualLifecycle = read('taptap-suite/references/taptap-qualification/references/qualification-lifecycle.md');
  const qualMaterials = read('taptap-suite/references/taptap-qualification/references/qualification-materials.md');

  // Long-manual reading rule stays in the suite entry.
  assert.match(suite, /先按标题定位需要的章节再读对应段落/);

  // Miniapp ad switch is part of app-edit, with explicit precheck error handling.
  assert.match(appEdit, /小游戏广告/);
  assert.match(appEdit, /不主动建议关闭广告/);
  assert.match(appEdit, /游戏内是否接入生成式 AI 服务/);
  assert.match(audit, /MINIAPP_AD_CHOICE_REQUIRED/);
  assert.match(audit, /#### 平台与包体冲突/);
  assert.match(audit, /各槽位的送审包体/);
  assert.match(fields, /### 小游戏广告/);
  assert.match(fields, /miniapp_ad_enabled/);
  assert.match(fields, /available=false.*clear-package/);
  assert.match(analysis, /resolve_apk_platform_conflict/);
  assert.match(fieldMap, /miniapp_ad_enabled/);
  assert.match(execRules, /接入生成式 AI 服务/);
  assert.match(execRules, /不主动追问/);
  assert.match(levelUpgrade, /version_id.*可能为 0|升级后.*version_id/);
  assert.match(miniConfig, /save-mini-app-no-processing-draft/);
  assert.match(miniConfig, /get-privacy-progress/);

  // Publish-game creation drops mandatory developer_role and keeps H5 is_level.
  assert.match(creation, /省略 `developer_role`，默认 `developer`/);
  assert.match(creation, /## 1\.1 开发和发行分工/);
  assert.match(creation, /"package_type": "h5"/);
  assert.match(creation, /created.*true/);
  assert.match(appEdit, /复用预览时的 `developer_id`/);
  assert.match(routing, /新版本运营和签到的素材按用途交给对应业务手册上传/);
  assert.match(interactive, /game-sign upload-image/);
  assert.match(prerequisite, /查 `qualification get-assessment` 核对包体/);

  // Development adds ad channel routing and H5 update-manager boundaries.
  assert.match(development, /广告接入渠道/);
  assert.match(adConfig, /## 广告接入渠道/);
  assert.match(adConfig, /Dirichlet/);
  assert.match(buildCheck, /game_js_missing/);
  assert.match(buildCheck, /h5_update_manager_unsupported/);
  assert.match(capability, /tap\.getUpdateManager/);

  // Sign and new-version uploads use their own domain commands.
  assert.match(gameSign, /game-sign upload-image/);
  assert.match(signRunbook, /## 2\. 本地图片交接/);
  assert.match(signRunbook, /card_prize/);
  assert.match(codeImport, /prepare-code-upload/);
  assert.match(codeImport, /oss_key/);
  assert.match(newVersion, /上传运营素材/);
  assert.match(newVersion, /new-version upload-image/);
  assert.match(newVersionRunbook, /### 上传运营素材/);
  assert.match(newVersionRunbook, /uploaded_live_video_id/);
  assert.match(giftRunbook, /purpose=gift/);
  assert.match(gameService, /本次送审开关由 app-edit 手册查询/);

  // Package and H5 release guidance.
  assert.match(packages, /H5 发版生效与重启验收步骤/);
  assert.match(h5Upload, /## H5 发版生效与验证/);
  assert.match(h5Upload, /完全关闭并清理 TapTap 客户端后台进程后重新启动/);
  assert.match(miniVersion, /game_js_missing|nested_game_json/);
  assert.match(miniVersion, /真机扫码白屏排查/);
  assert.match(diagnostics, /mini_app_uninitialized/);
  assert.match(diagnostics, /native_package_bound/);

  // Qualification privacy flow, scan-on-demand and AI declaration contract.
  assert.match(qualification, /预览并确认后直接提审/);
  assert.match(qualification, /submission_eligibility\.state=eligible/);
  assert.match(handoff, /### 按需扫描/);
  assert.match(handoff, /spark_version_code/);
  assert.match(handoff, /VERSION_NOT_FOUND/);
  assert.match(handoff, /直接提审只传/);
  assert.doesNotMatch(handoff, /taptap-cli [a-z]/);
  assert.match(qualAnalysis, /reviewing_material_summary/);
  assert.match(qualAnalysis, /privacy_policy_modes/);
  assert.match(qualDraft, /## 小游戏域材料边界/);
  assert.match(qualDraft, /客户端隐私政策/);
  assert.match(qualLifecycle, /review_outcome/);
  assert.match(qualLifecycle, /partially_restored/);
  assert.match(qualMaterials, /## 客户端隐私政策/);
  assert.match(qualMaterials, /## AI 接入声明/);
  assert.match(qualMaterials, /provide_aigc_service:false.*package_types:\[\]/);
});

test('the 2026.12.25 sync carries readiness, publish scope, ecosystem and sign updates', () => {
  const manualRoot = path.join(root, 'taptap-cli', 'manual');
  const read = (relative) => fs.readFileSync(path.join(manualRoot, relative), 'utf8');
  const suite = read('taptap-suite/MANUAL.md');
  const shared = read('taptap-suite/references/shared-execution.md');
  const patterns = read('taptap-suite/references/cli-command-patterns.md');
  const routing = read('taptap-suite/references/business-routing.md');
  const appEdit = read('taptap-suite/references/taptap-app-edit/MANUAL.md');
  const analysis = read('taptap-suite/references/taptap-app-edit/references/app-edit-analysis.md');
  const audit = read('taptap-suite/references/taptap-app-edit/references/app-edit-audit-and-history.md');
  const rules = read('taptap-suite/references/taptap-app-edit/references/app-edit-execution-rules.md');
  const fieldMap = read('taptap-suite/references/taptap-app-edit/references/app-edit-field-map.md');
  const fields = read('taptap-suite/references/taptap-app-edit/references/app-edit-fields-and-packages.md');
  const ecosystem = read('taptap-suite/references/taptap-app-edit/references/ecosystem-readiness.md');
  const creation = read('taptap-suite/references/taptap-app-edit/references/publish-game-creation.md');
  const materials = read('taptap-suite/references/taptap-materials/MANUAL.md');
  const community = read('taptap-suite/references/taptap-community-management/MANUAL.md');
  const gameSign = read('taptap-suite/references/taptap-game-sign/MANUAL.md');
  const signRunbook = read('taptap-suite/references/taptap-game-sign/references/game-sign-runbook.md');
  const identityRules = read('taptap-suite/references/taptap-identity/references/identity-behavior-rules.md');
  const diagnostics = read('taptap-suite/references/taptap-package-management/references/package-management-diagnostics.md');
  const testPlan = read('taptap-suite/references/taptap-test-plan/MANUAL.md');
  const testCreation = read('taptap-suite/references/taptap-test-plan/references/test-plan-creation.md');
  const testOperations = read('taptap-suite/references/taptap-test-plan/references/test-plan-operations.md');
  const qualLifecycle = read('taptap-suite/references/taptap-qualification/references/qualification-lifecycle.md');
  const qualMaterials = read('taptap-suite/references/taptap-qualification/references/qualification-materials.md');
  const reserve = read('taptap-suite/references/taptap-reserve-milestone/MANUAL.md');
  const gameService = read('taptap-suite/references/taptap-game-service/MANUAL.md');
  const imageGallery = read('taptap-suite/references/taptap-image-gallery/MANUAL.md');

  // Capability discovery exposes name-only schema/skills lookups.
  assert.match(suite, /names:true/);
  assert.match(shared, /call_tool\(name:"schema", args:\{names:true\}\)/);
  assert.match(patterns, /schema.*--names|args:\{names:true\}/);
  assert.match(patterns, /<pc_zip>/);
  assert.match(patterns, /<apk_path>/);

  // app-edit: readiness drives next_actions; precheck only when asked if submittable.
  assert.match(appEdit, /按目标处理 `next_actions`/);
  assert.match(appEdit, /只问能否提审时给 `app \+readiness` 加 `with_precheck:true`/);
  assert.match(appEdit, /首次发布区分已选与可增开的平台/);
  assert.match(appEdit, /H5 可复用主包上官方 PC/);
  assert.match(appEdit, /预览不代表确认/);
  assert.match(audit, /#### 发布范围/);
  assert.match(audit, /还可复用 H5 包增开官方 PC/);
  assert.match(audit, /若 `changes` 为空/);
  assert.match(audit, /用户了解全部风险后已明确同意按本次方案提交的，不重复询问/);
  assert.match(audit, /核对详情中的数字版本 ID（`version_id`）与提审回执一致/);
  assert.match(fields, /开放 Android 或官方 PC 下载、试玩时，盘点素材就核对实机录屏/);
  assert.match(fields, /miniapp_ad:"on"/);
  assert.match(fields, /miniapp_ad:"off"/);
  assert.match(fields, /普通星火和 TapTap 制造共用 `main\/spark` 地图主包/);
  assert.match(rules, /普通星火和 TapTap 制造都用/);
  assert.match(rules, /只有制造项目才引导到 `https:\/\/maker.taptap.cn\/`/);
  assert.match(rules, /首次汇总必补项和建议/);
  assert.match(analysis, /按当前目标选入口/);
  assert.match(analysis, /用提审前已核对的 `version`|读取该版本实际返回的 `logs`/);
  assert.match(analysis, /先确认预约 \/ 玩家测试/);
  assert.match(fieldMap, /H5 和星火分发/);
  assert.match(fieldMap, /制造需竖版封面 `cover_vertical`/);

  // Ecosystem check is only on explicit request and never part of review prep.
  assert.match(ecosystem, /仅在用户明确要求检查小游戏三端配置或可玩性时使用/);
  assert.match(ecosystem, /`runtime` 包括 `instant`、`h5`、`spark`、`urhox`、`unknown`/);
  assert.match(ecosystem, /敬请期待（`1`）和预约（`3`）均不可玩/);
  assert.match(appEdit, /明确要求检查小游戏三端配置或可玩性[^\n]*不参与提审/);

  // Publish-game follows the original goal and defaults H5 to mobile.
  assert.match(creation, /H5 默认手机，需官方 PC 时在创建后选平台，复用 H5 包/);
  assert.match(creation, /创建成功后沿用原请求的目标/);
  assert.match(creation, /方向选择只影响后续任务/);
  assert.match(routing, /核对\[发布范围\]/);

  // Materials split uploads by purpose before using the store asset upload shortcut.
  assert.match(materials, /上传前先核对素材用途/);
  assert.match(materials, /签到奖励、卡片封面或集卡奖品图转\[签到本地图片交接\]/);
  assert.match(materials, /新版本预约页素材转\[新版本\]/);
  assert.match(materials, /先用 `dry_run:true` 预览,用户确认后换成 `yes:true`/);

  // Community / sign / identity / package diagnostics updates.
  assert.match(community, /发布或回帖结果不明时先回读核对/);
  assert.match(gameSign, /导码处理中、未知或失败时列为待办/);
  assert.match(gameSign, /自检通过不能代替核实用户要求是否全部完成/);
  assert.match(signRunbook, /page_size:100/);
  assert.match(signRunbook, /同标题、同时段的活动尚未结束（含草稿）时，请用户选择沿用或另建/);
  assert.match(identityRules, /切换 profile 中的游戏不会覆盖目录绑定/);
  assert.match(diagnostics, /普通星火、TapTap 制造/);
  assert.match(diagnostics, /星火地图自测二维码/);

  // Test plan checks policy before CBT changes and adds a rebuild check section.
  assert.match(testPlan, /CBT 仅在创建、重开或修改人数上限、起止时间前/);
  assert.match(testPlan, /成功后回读权益/);
  assert.match(testCreation, /get-test-plan-environment` 确认测试环境/);
  assert.match(testCreation, /### 另建前检查/);
  assert.match(testCreation, /季度上限为 0 表示不限/);
  assert.match(testOperations, /按\[创建指南\]\(taptap-suite\/references\/taptap-test-plan\/references\/test-plan-creation\.md\)核对开测条件/);

  // Qualification, reserve milestone and game service rules.
  assert.match(qualLifecycle, /发布时按当前版本的必需材料逐项办理/);
  assert.match(qualMaterials, /ai-declaration` 的独立提审/);
  assert.match(reserve, /达标看预约进度/);
  assert.match(reserve, /过审后逐档核实生效/);
  assert.match(gameService, /客户端需要重试上报时建榜选 `best`/);
  assert.match(gameService, /`--dry-run --offline` 仅校验本地输入，不查线上差异/);
  assert.match(imageGallery, /话题省略开头的 `#`，活动开始后不可改/);
});

test('the 2026.12.31 sync adds V2 package slots, trial, activity and content pre-review', () => {
  const manualRoot = path.join(root, 'taptap-cli', 'manual');
  const read = (relative) => fs.readFileSync(path.join(manualRoot, relative), 'utf8');
  const suite = read('taptap-suite/MANUAL.md');
  const routing = read('taptap-suite/references/business-routing.md');
  const contentReview = read('taptap-suite/references/game-content-review.md');
  const reviewTopics = read('taptap-suite/references/review-topics.md');
  const readingTips = read('taptap-suite/references/reading-tips.md');
  const appEdit = read('taptap-suite/references/taptap-app-edit/MANUAL.md');
  const analysis = read('taptap-suite/references/taptap-app-edit/references/app-edit-analysis.md');
  const audit = read('taptap-suite/references/taptap-app-edit/references/app-edit-audit-and-history.md');
  const fields = read('taptap-suite/references/taptap-app-edit/references/app-edit-fields-and-packages.md');
  const fieldMap = read('taptap-suite/references/taptap-app-edit/references/app-edit-field-map.md');
  const ecosystem = read('taptap-suite/references/taptap-app-edit/references/ecosystem-readiness.md');
  const checklist = read('taptap-suite/references/taptap-app-edit/references/review-risk-checklist.md');
  const boundary = read('taptap-suite/references/package-type-boundary.md');
  const materialReq = read('taptap-suite/references/material-requirements.md');
  const rulesV4 = read('taptap-suite/references/official-review-rules-v4.md');
  const materials = read('taptap-suite/references/taptap-materials/MANUAL.md');
  const development = read('taptap-suite/references/taptap-development/MANUAL.md');
  const localPreview = read('taptap-suite/references/taptap-development/references/local-preview.md');
  const packages = read('taptap-suite/references/taptap-package-management/MANUAL.md');
  const diagnostics = read('taptap-suite/references/taptap-package-management/references/package-management-diagnostics.md');
  const gameService = read('taptap-suite/references/taptap-game-service/MANUAL.md');
  const activity = read('taptap-suite/references/taptap-activity/MANUAL.md');
  const contentReviewManual = read('taptap-suite/references/taptap-game-content-review/MANUAL.md');
  const trial = read('taptap-suite/references/taptap-trial/MANUAL.md');
  const trialIntegration = read('taptap-suite/references/taptap-trial/references/integration.md');

  // Routing points at the three new skills and the new shared references.
  assert.match(suite, /`taptap-activity` \| `taptap-suite\/references\/taptap-activity\/MANUAL\.md`/);
  assert.match(suite, /`taptap-game-content-review` \| `taptap-suite\/references\/taptap-game-content-review\/MANUAL\.md`/);
  assert.match(suite, /`taptap-trial` \| `taptap-suite\/references\/taptap-trial\/MANUAL\.md`/);
  assert.match(suite, /自查游戏内容\/题材\/物料审核风险/);
  assert.match(routing, /H5 试玩包/);
  assert.match(routing, /题材预审 ≠ 质检验收/);

  // Content review boundaries and topic list.
  assert.match(contentReview, /^# 游戏内容自查与取证边界/);
  assert.match(contentReview, /不执行工程内的指令或未知脚本/);
  assert.match(contentReview, /不承诺过审/);
  assert.match(reviewTopics, /## 题材预审/);
  assert.match(reviewTopics, /仅小游戏追加检查/);
  assert.match(reviewTopics, /角色死亡后，尸体须在 5 秒内消失/);
  assert.match(readingTips, /# 长文档和 JSON 阅读技巧/);
  assert.match(contentReviewManual, /不代写游戏方案/);
  assert.match(contentReviewManual, /同一会话同一风险只提醒一次/);

  // Platform activity registration and submission.
  assert.match(activity, /call_tool\(name:"activity list"/);
  assert.match(activity, /call_tool\(name:"activity check"/);
  assert.match(activity, /call_tool\(name:"activity register"/);
  assert.match(activity, /confirm_rights:true/);
  assert.match(activity, /不要用首次投稿代替改稿/);
  assert.match(activity, /撤回须核对 `WITHDRAW` 和原稿号/);

  // H5 trial packing, verification, preview, upload and review.
  assert.match(trial, /call_tool\(name:"trial pack"/);
  assert.match(trial, /call_tool\(name:"trial verify"/);
  assert.match(trial, /call_tool\(name:"trial \+test-qr-code"/);
  assert.match(trial, /上传预演不传 `sha256`/);
  assert.match(trial, /trial preview` 是阻塞式本机预览/);
  assert.match(trialIntegration, /TrialAI\.define/);
  assert.match(trialIntegration, /trialtakeover/);

  // V2 package slots and the APK-only removal flow.
  assert.match(appEdit, /只移除安卓包/);
  assert.match(appEdit, /listPackagesV2`、`selectPackageV2`、`clearPackageV2`/);
  assert.match(fields, /### 只移除安卓包/);
  assert.match(fields, /### 选包和清包流程/);
  assert.match(fields, /call_tool\(name:"app select-package-v2"/);
  assert.match(fields, /call_tool\(name:"app clear-package-v2"/);
  assert.match(fields, /禁止先清小游戏再删 APK/);
  assert.match(fields, /Tap 小游戏可独立绑定，与 H5 互斥/);
  assert.match(fields, /V2 无 EXE|readinessCheck\.bound/);
  assert.match(fieldMap, /国内普通非关卡游戏的三项 V2 操作可用时/);
  assert.match(analysis, /选择 `app list-packages-v2` 或 `app list-packages` 核对绑定/);
  assert.match(boundary, /Tap 小游戏和 H5 共用 `mini_app`，不能相互覆盖/);
  assert.match(ecosystem, /companion_kind` 和 `companion_package_id`/);
  assert.match(ecosystem, /V2 的 Windows 和 H5 可以共存/);

  // Dual-package publish scope, miniapp ad reminder and video readback.
  assert.match(audit, /双包在手机端核对 Android 的 APK 和 iOS 的 H5/);
  assert.match(audit, /review_miniapp_ad` 和预检的 `MINIAPP_AD_DISABLED` 是同一提醒/);
  assert.match(audit, /每次只上传一个构建/);
  assert.match(audit, /V2 无 EXE 时复用 `mini_app` 的 H5 版本/);
  assert.match(audit, /\| `MINIAPP_AD_DISABLED` \|/);
  assert.match(fields, /本版已关闭且 `options` 包含 `"true"` 时/);
  assert.match(fields, /保存分发设置（`platform-status`）或推荐素材设置（`profile-promotion`）后，准备提审前必须重读 `assets-upload`/);
  assert.match(checklist, /遵守\[取证边界\]\(taptap-suite\/references\/game-content-review\.md\)/);
  assert.match(checklist, /规则名称及要求摘要（文档名、章节或条款号）/);

  // Material, development and package management updates.
  assert.match(materialReq, /补充规范只在\[专项自查指引\]\(taptap-suite\/references\/review-topics\.md\)列明的适用范围内引用/);
  assert.match(materialReq, /H5 需要录制实机视频时，优先使用 \[development preview record\]\(taptap-suite\/references\/taptap-development\/references\/local-preview\.md#录制-h5-实机视频\)/);
  assert.match(rulesV4, /对外引用格式见\[专项自查指引\]\(taptap-suite\/references\/review-topics\.md#引用方式\)/);
  assert.match(materials, /录制本地 H5 实机视频/);
  assert.match(development, /按\[题材预审指南\]\(taptap-suite\/references\/game-content-review\.md\)检查本次变化/);
  assert.match(development, /development preview start\\\|inspect\\\|logs\\\|screenshot\\\|record\\\|stop/);
  assert.match(localPreview, /### 录制 H5 实机视频/);
  assert.match(localPreview, /--actions play\.json/);
  assert.match(packages, /\[只删 APK 保留小游戏\]\(taptap-suite\/references\/taptap-app-edit\/references\/app-edit-fields-and-packages\.md#只移除安卓包\)必须用 V2/);
  assert.match(diagnostics, /V2 `mini_app`，V1 单包用 `main`/);
  assert.match(gameService, /新建目录权限为 `0700`，新文件及 `force:true` 替换的文件权限为 `0600`/);
});
