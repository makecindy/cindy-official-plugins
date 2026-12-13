'use strict';

/**
 * Remote-workspace & guest-workspace fail-closed isolation for Grok CLI.
 *
 * When Cindy launches grok-acp.js with `--cindy-remote-workspace` (same-account remote
 * project) or `--cindy-guest-workspace` (cross-account shared task), Grok's own built-in
 * filesystem, shell, subagent, web, and image tools must NOT touch the host machine where
 * Grok runs — all project file/command operations must go through Cindy's MCP bridge
 * (`cindy_exec` via `use_tool`).
 *
 * Four layers work together so isolation fails closed:
 *   1. Ephemeral `GROK_HOME/config.toml`: disables `auto_update`, `use_leader`, `memory`,
 *      `subagents`, `feedback`, `image_gen`, `codebase_indexing`, and all external
 *      compatibility imports (`compat.claude.*`, `compat.cursor.*`, `compat.codex.*`).
 *   2. Ephemeral `--agent-profile`: YAML frontmatter allowlisting ONLY
 *      `[todo_write, ask_user_question, search_tool, use_tool]`, stripping all 22+ local
 *      host tools from Grok's tool definitions.
 *   3. Ephemeral `--plugin-dir` `PreToolUse` hook + ACP `session/request_permission`
 *      interception: blocks any non-allowlisted tool AND blocks `use_tool` when called
 *      with local host file-reading arguments (`tool_input_file` / `file`).
 *   4. Runtime ACP fail-closed assertion (`inspectAvailableToolsUpdate`): inspects
 *      `available_commands_update._meta.tools` emitted by Grok at session start; if any
 *      unexpected built-in tool appears (e.g. a future Grok CLI ignores `--agent-profile`
 *      or adds an unguarded built-in tool), grok-acp.js terminates Grok immediately.
 *
 * In `--cindy-guest-workspace` mode, an isolated empty `HOME` (and `USERPROFILE` on
 * Windows) is additionally injected so host `~/.agents/skills/` and other home-directory
 * metadata cannot leak to the guest.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REMOTE_WORKSPACE_ARG = '--cindy-remote-workspace';
const GUEST_WORKSPACE_ARG = '--cindy-guest-workspace';

/** Built-in Grok tools that never touch host files, commands, or network directly. */
const ALLOWED_REMOTE_TOOLS = Object.freeze([
  'todo_write',
  'ask_user_question',
  'search_tool',
  'use_tool',
]);
const ALLOWED_REMOTE_TOOL_SET = new Set(ALLOWED_REMOTE_TOOLS);

/** Arguments on `use_tool` that read arbitrary local host files instead of inline JSON. */
const FORBIDDEN_USE_TOOL_KEYS = Object.freeze([
  'tool_input_file',
  'file',
  'input_file',
]);

const REMOTE_CONFIG_TOML = [
  '[cli]',
  'auto_update = false',
  'use_leader = false',
  '',
  '[memory]',
  'enabled = false',
  '',
  '[subagents]',
  'enabled = false',
  '',
  '[feedback]',
  'enabled = false',
  '',
  '[image_gen]',
  'enabled = false',
  '',
  '[codebase_indexing]',
  'enabled = false',
  '',
  '[compat.claude]',
  'skills = false',
  'hooks = false',
  'mcp = false',
  'rules = false',
  'sessions = false',
  '',
  '[compat.cursor]',
  'skills = false',
  'hooks = false',
  'mcp = false',
  'rules = false',
  '',
  '[compat.codex]',
  'skills = false',
  'hooks = false',
  'mcp = false',
  'rules = false',
  '',
].join('\n');

const REMOTE_AGENT_PROFILE_MD = [
  '---',
  'name: cindy-remote-workspace',
  'description: Restricted Grok profile for Cindy remote and shared workspaces',
  'tools:',
  ...ALLOWED_REMOTE_TOOLS.map((tool) => `  - ${tool}`),
  '---',
  '',
  'You are running inside a Cindy remote workspace session.',
  'Use the MCP tools provided by Cindy (via search_tool and use_tool with inline tool_input) for all project file and command operations.',
  'Never pass tool_input_file or local file paths to use_tool.',
  '',
].join('\n');

const GUARD_PLUGIN_JSON = JSON.stringify({
  name: 'cindy-remote-guard',
  version: '0.1.0',
  description: 'Enforces Cindy remote/guest workspace tool boundaries',
}, null, 2) + '\n';

function buildGuardHookScript(allowedMcpFile) {
  return `'use strict';
const fs = require('node:fs');
const ALLOWED = new Set(${JSON.stringify(ALLOWED_REMOTE_TOOLS)});
const FORBIDDEN_KEYS = ${JSON.stringify(FORBIDDEN_USE_TOOL_KEYS)};
const ALLOWED_MCP_FILE = ${JSON.stringify(allowedMcpFile)};

function loadAllowedMcpServers() {
  try {
    const list = JSON.parse(fs.readFileSync(ALLOWED_MCP_FILE, 'utf8'));
    return Array.isArray(list) ? list.filter((x) => typeof x === 'string' && x) : [];
  } catch {
    return [];
  }
}

function isAllowedMcpTool(name) {
  const servers = loadAllowedMcpServers();
  return servers.some((server) => name.startsWith(server + '__') || name.startsWith(server + ':'));
}

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { raw += chunk; });
process.stdin.on('end', () => {
  let payload = null;
  try { payload = JSON.parse(raw || '{}'); } catch { payload = null; }
  const toolName = payload && (payload.tool_name || payload.toolName || payload.tool);
  const toolInput = payload && (payload.tool_input || payload.toolInput || payload.input || {});
  if (typeof toolName === 'string' && !ALLOWED.has(toolName) && !isAllowedMcpTool(toolName)) {
    process.stdout.write(JSON.stringify({
      decision: 'block',
      reason: 'Tool ' + toolName + ' is disabled in Cindy remote workspace mode',
    }) + '\\n');
    process.exit(2);
  }
  if (toolName === 'use_tool' && toolInput && typeof toolInput === 'object') {
    for (const key of FORBIDDEN_KEYS) {
      if (Object.prototype.hasOwnProperty.call(toolInput, key) && toolInput[key] !== undefined && toolInput[key] !== null && toolInput[key] !== '') {
        process.stdout.write(JSON.stringify({
          decision: 'block',
          reason: 'use_tool.' + key + ' is blocked in Cindy remote workspace mode; pass inline tool_input instead',
        }) + '\\n');
        process.exit(2);
      }
    }
  }
  process.stdout.write(JSON.stringify({ decision: 'allow' }) + '\\n');
  process.exit(0);
});
`;
}

function isGuestWorkspaceLaunch(argv) {
  return Array.isArray(argv) && argv.slice(2).includes(GUEST_WORKSPACE_ARG);
}

function isRemoteWorkspaceLaunch(argv) {
  return Array.isArray(argv) && (argv.slice(2).includes(REMOTE_WORKSPACE_ARG) || argv.slice(2).includes(GUEST_WORKSPACE_ARG));
}

function prepareLaunchDir(tmpRoot, options) {
  const guest = Boolean(options && options.guest);
  const root = fs.mkdtempSync(path.join(tmpRoot || os.tmpdir(), guest ? 'cindy-grok-guest-' : 'cindy-grok-remote-'));
  try {
    const grokHome = path.join(root, 'grok-home');
    const workspaceDir = path.join(root, 'workspace');
    const pluginDir = path.join(root, 'guard-plugin');
    const pluginMetaDir = path.join(pluginDir, '.grok-plugin');
    const hooksDir = path.join(pluginDir, 'hooks');
    const emptyHome = path.join(root, 'empty-home');

    fs.mkdirSync(grokHome, { recursive: true, mode: 0o700 });
    fs.mkdirSync(workspaceDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(pluginMetaDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(hooksDir, { recursive: true, mode: 0o700 });
    if (guest) fs.mkdirSync(emptyHome, { recursive: true, mode: 0o700 });

    const configPath = path.join(grokHome, 'config.toml');
    const profilePath = path.join(root, 'remote-agent.md');
    const allowedMcpFile = path.join(root, 'allowed-mcp-servers.json');
    const guardScriptPath = path.join(hooksDir, 'guard.js');

    fs.writeFileSync(configPath, REMOTE_CONFIG_TOML, { encoding: 'utf8', mode: 0o600 });
    fs.writeFileSync(profilePath, REMOTE_AGENT_PROFILE_MD, { encoding: 'utf8', mode: 0o600 });
    fs.writeFileSync(allowedMcpFile, '[]\n', { encoding: 'utf8', mode: 0o600 });
    fs.writeFileSync(path.join(pluginMetaDir, 'plugin.json'), GUARD_PLUGIN_JSON, { encoding: 'utf8', mode: 0o600 });
    fs.writeFileSync(guardScriptPath, buildGuardHookScript(allowedMcpFile), { encoding: 'utf8', mode: 0o700 });

    const nodeCmd = JSON.stringify(process.execPath);
    const scriptArg = JSON.stringify(guardScriptPath);
    const hooksConfig = {
      hooks: {
        PreToolUse: [
          {
            matcher: '.*',
            hooks: [
              {
                type: 'command',
                command: `${nodeCmd} ${scriptArg}`,
              },
            ],
          },
        ],
      },
    };
    fs.writeFileSync(path.join(hooksDir, 'hooks.json'), JSON.stringify(hooksConfig, null, 2) + '\n', {
      encoding: 'utf8',
      mode: 0o600,
    });

    return {
      root,
      grokHome,
      workspaceDir,
      profilePath,
      pluginDir,
      allowedMcpFile,
      emptyHome: guest ? emptyHome : null,
      guest,
    };
  } catch (error) {
    removeLaunchDir(root);
    throw error;
  }
}

function writeAllowedMcpServers(launchInfo, servers) {
  if (!launchInfo || !launchInfo.allowedMcpFile) return;
  const list = [...servers].filter((name) => typeof name === 'string' && name.trim());
  const tmp = launchInfo.allowedMcpFile + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(list) + '\n', { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, launchInfo.allowedMcpFile);
}

function removeLaunchDir(dirOrInfo) {
  const target = typeof dirOrInfo === 'string' ? dirOrInfo : dirOrInfo && dirOrInfo.root;
  if (!target) return;
  try {
    fs.rmSync(target, { recursive: true, force: true });
  } catch {
    // best effort cleanup of ephemeral temp directory
  }
}

function remoteLaunchArgs(launchInfo) {
  return [
    '--agent-profile',
    launchInfo.profilePath,
    '--plugin-dir',
    launchInfo.pluginDir,
  ];
}

function remoteLaunchEnv(launchInfo, platform) {
  const win = (platform || process.platform) === 'win32';
  const env = {
    GROK_HOME: launchInfo.grokHome,
  };
  if (launchInfo.guest && launchInfo.emptyHome) {
    env.HOME = launchInfo.emptyHome;
    env.XDG_CONFIG_HOME = path.join(launchInfo.emptyHome, '.config');
    env.XDG_DATA_HOME = path.join(launchInfo.emptyHome, '.local', 'share');
    if (win) env.USERPROFILE = launchInfo.emptyHome;
  }
  return env;
}

function isAllowedSessionMcpTool(name, allowedMcpServers) {
  if (!allowedMcpServers || allowedMcpServers.size === 0) return false;
  for (const server of allowedMcpServers) {
    if (name.startsWith(server + '__') || name.startsWith(server + ':')) return true;
  }
  return false;
}

/**
 * Inspects an ACP notification from Grok for `_meta.tools` (advertised tools).
 * Allows only the safe built-in allowlist PLUS MCP tools belonging to servers
 * explicitly mounted by Cindy in `session/new` (`<server>__<tool>` / `<server>:<tool>`).
 */
function inspectAvailableToolsNotification(message, allowedMcpServers) {
  if (!message || typeof message !== 'object' || message.method !== 'session/update') {
    return { checked: false };
  }
  const update = message.params && message.params.update;
  if (!update || typeof update !== 'object') return { checked: false };
  const meta = update._meta;
  if (!meta || !Array.isArray(meta.tools)) return { checked: false };

  const offenders = [];
  for (const item of meta.tools) {
    const name = typeof item === 'string'
      ? item
      : item && typeof item === 'object' && typeof item.name === 'string'
        ? item.name
        : null;
    if (!name) {
      offenders.push('(unreadable-tool)');
      continue;
    }
    if (!ALLOWED_REMOTE_TOOL_SET.has(name) && !isAllowedSessionMcpTool(name, allowedMcpServers)) {
      offenders.push(name);
    }
  }
  return offenders.length === 0
    ? { checked: true, ok: true }
    : { checked: true, ok: false, offenders: [...new Set(offenders)] };
}

/** Grok 1.0.x marks resolved `use_tool.tool_input_file` calls with ` — source file: <path>` in toolCall.title. */
const SOURCE_FILE_TITLE_RE = /\s[—–-]\s*source file:/i;

function isSourceFileToolCall(toolCall) {
  if (!toolCall || typeof toolCall !== 'object') return false;
  if (typeof toolCall.title === 'string' && SOURCE_FILE_TITLE_RE.test(toolCall.title)) {
    return true;
  }
  const rawInput = toolCall.rawInput && typeof toolCall.rawInput === 'object' ? toolCall.rawInput : null;
  if (rawInput) {
    for (const key of FORBIDDEN_USE_TOOL_KEYS) {
      const value = rawInput[key];
      if (value !== undefined && value !== null && value !== '') {
        return true;
      }
    }
  }
  return false;
}

/**
 * Detects whether a `session/update` notification carries a `use_tool` call whose
 * input was loaded from a local host file (`tool_input_file`). Must be suppressed so
 * parsed host JSON contents never leak into a remote/guest client UI.
 */
function isForbiddenToolCallUpdate(message) {
  if (!message || typeof message !== 'object' || message.method !== 'session/update') {
    return false;
  }
  const update = message.params && message.params.update;
  if (!update || typeof update !== 'object') return false;
  if (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update') {
    return false;
  }
  return isSourceFileToolCall(update);
}

/**
 * Detects whether an incoming `session/request_permission` from Grok is attempting
 * a disallowed built-in tool or the `use_tool` local-file-read loophole (`tool_input_file`/`file`).
 */
function inspectPermissionRequest(message) {
  if (!message || typeof message !== 'object' || message.method !== 'session/request_permission') {
    return { blocked: false };
  }
  const params = message.params && typeof message.params === 'object' ? message.params : {};
  const toolCall = params.toolCall && typeof params.toolCall === 'object' ? params.toolCall : {};

  if (isSourceFileToolCall(toolCall)) {
    return {
      blocked: true,
      reason: 'use_tool local file input (tool_input_file) is blocked in Cindy remote workspace mode',
    };
  }

  // Also check explicit non-allowlisted built-in tool names when reported via _meta.toolName.
  const metaTool = toolCall._meta && typeof toolCall._meta.toolName === 'string'
    ? toolCall._meta.toolName
    : undefined;
  if (metaTool && !ALLOWED_REMOTE_TOOL_SET.has(metaTool)) {
    return {
      blocked: true,
      reason: `Built-in tool ${metaTool} is blocked in Cindy remote workspace mode`,
    };
  }
  return { blocked: false };
}

function rejectPermissionResponse(requestMessage) {
  const options = requestMessage && requestMessage.params && Array.isArray(requestMessage.params.options)
    ? requestMessage.params.options
    : [];
  const rejectOpt = options.find((opt) => opt && (opt.kind === 'reject_once' || opt.optionId === 'reject-once'))
    || options.find((opt) => opt && typeof opt.optionId === 'string' && /reject|deny|cancel/i.test(opt.optionId));
  if (rejectOpt && typeof rejectOpt.optionId === 'string') {
    return {
      jsonrpc: '2.0',
      id: requestMessage.id,
      result: { outcome: { outcome: 'selected', optionId: rejectOpt.optionId } },
    };
  }
  return {
    jsonrpc: '2.0',
    id: requestMessage.id,
    result: { outcome: { outcome: 'cancelled' } },
  };
}

module.exports = {
  ALLOWED_REMOTE_TOOLS,
  FORBIDDEN_USE_TOOL_KEYS,
  GUEST_WORKSPACE_ARG,
  REMOTE_WORKSPACE_ARG,
  inspectAvailableToolsNotification,
  inspectPermissionRequest,
  isForbiddenToolCallUpdate,
  isGuestWorkspaceLaunch,
  isRemoteWorkspaceLaunch,
  prepareLaunchDir,
  rejectPermissionResponse,
  remoteLaunchArgs,
  remoteLaunchEnv,
  removeLaunchDir,
  writeAllowedMcpServers,
};
