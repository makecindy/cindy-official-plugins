'use strict';

/**
 * Remote-workspace mode of the engine entry (`--cindy-remote-workspace`).
 *
 * Cindy passes that argument when the task's files and commands are on another computer of the
 * same account. Antigravity's own file and command tools would act on this computer, where the
 * project is not, so the session runs under a custom agent that has none of them and works only
 * through the tools Cindy provides over MCP (`cindy_exec` and Cindy's other servers), which run
 * on the task's computer.
 *
 * How (checked against agy 1.5.13):
 *  - agy's permission rules do not stop its own tools over ACP, so they are not used. The agent
 *    definition's `tools` allow-list does: with only `search_web` allowed, the file and command
 *    tools do not exist in the session.
 *  - From agy 1.5.18 the allow-list also holds timers and subagents (checked with the real CLI on
 *    2026-11-27). A subagent runs under a definition the agent names in `agents`, which is this
 *    same restricted agent. With `inheritCustomizations: false` agy refuses every other one: the
 *    user's own agents, whose tools would run here, and the built-in `browser`, `pro`, `self`,
 *    `image-generator`…. This has to hold inside agy because agy does not report a subagent's own
 *    tool calls over ACP, only its MCP calls and permission requests: the relay check below would
 *    not see a subagent read a file here. Tools that run code or make agents here stay out:
 *    `define_subagent` (its agents may have any tool), `run_workflow` (a Python script on this
 *    computer) and `swarm`.
 *  - A restricted agent can use an MCP server only when the server is named in its definition
 *    AND passed in `session/new`. The definition names the servers; their addresses and the task
 *    token stay in the `session/new` request and never reach a file.
 *  - The server names are known only once Cindy opens the session, so agy is started twice: a
 *    plain process answers `initialize`, then the process that runs the session starts with
 *    `--agent` after the definition has been written.
 *  - agy does not declare HTTP MCP support although it has it; the `initialize` answer is
 *    completed so Cindy hands its tools over.
 *  - agy gives the session's MCP servers five seconds to connect, and a server late for that is
 *    not declared to the model. Every handshake request here crosses the device link, so the
 *    handshakes are done before `session/new` reaches agy (mcp-warmup.js).
 *  - agy reports an MCP call in its own way: through a generic caller (`MCP Tool Bash`, arguments
 *    nested) in a new session, as a tool named `mcp_<server>_<tool>` in a resumed one. Both are
 *    passed to Cindy as the tool they are, so Cindy shows and checks its own Bash, Read, Write….
 *  - agy does not declare ACP's `systemPrompt` (client instructions; checked up to 1.5.17), but the
 *    body of an agent definition is that agent's system prompt. The entry answers ACP's `systemPrompt` itself (append mode only): the
 *    client's text goes at the end of the definition, so subagents get it too, and the field never
 *    reaches agy. The text may come from a friend the model is shared with: `@[label](path)`, which
 *    agy expands into the file at `path` in rule text, is made inert so it cannot pull a file of this
 *    computer into the conversation.
 *
 * From agy 1.5.19 on macOS, Windows and Linux (for both the default account and added Cindy
 * accounts), the session runs under agy's default agent, held in by lifecycle hooks. Since agy
 * 1.5.17 a session under a custom agent, its subagents included, uses up
 * the Gemini quota four times as fast as one under the default agent (google-antigravity/
 * antigravity-cli#1890: intended, not a regression). Measured with the real CLI on 2026-11-28 and
 * 2026-11-29: the same task took about a third of the quota under the default agent, although its
 * built-in prompt is larger. How the hooks hold the session in (checked against agy 1.5.19/1.5.20):
 *  - A `PreToolUse` hook that answers `deny` stops the tool before it runs, in the session and in
 *    every subagent of it (whose own tool calls agy still does not report). When several hooks
 *    answer, `deny` wins over `allow`, so a hook of the user's own cannot let a tool through.
 *  - A hook that fails (non-zero exit, timeout, output that is not JSON) also stops the tool, but a
 *    hook that prints nothing lets it run. The static deny hook prints a file of this launch
 *    whose content is fixed (`cat`, run in `.agents/`, where agy runs hooks on macOS and Linux);
 *    without the file `cat` fails and the tool is stopped. On Windows agy runs a hook with `cmd /c`,
 *    which has no `cat` or `:`, so the commands there are `type` and `type nul >` (checked on
 *    Windows 11 with agy 1.5.19: same output, exit code 1 for a missing file).
 *  - The hook's `matcher` is matched against the whole tool name. It is built to match every name
 *    except the tools of this task's MCP servers (`mcp_<server>_…`) and agy's own tools that touch
 *    no computer. Separate checks handle offloaded reads and Lazy MCP dispatch: the latter only
 *    passes calls to server names from the session request, with agy's usual permissions.
 *  - Rule text (`AGENTS.md`) would expand `@[label](path)` into a file of this computer, so the
 *    instructions come from a `SessionStart` hook instead, whose text agy does not expand. It runs
 *    at the first prompt of a new session (not on resume, where the text is already in the
 *    conversation) and leaves a marker: model output in a new session without that marker means
 *    agy did not load the hooks, and the task is stopped before any tool can run.
 *  - A resumed session loads the hooks of the directory its process starts in. Current tool
 *    guidance and new client instructions are prepended to its first prompt, since SessionStart
 *    does not fire on resume.
 *  - The default agent uses a private Gemini directory whose `config/` contains only an empty
 *    `.migrated` marker, so the host account's configured global MCP servers, plugins, rules and
 *    custom agents are not loaded (and agy's legacy migrator does not copy legacy config files out
 *    of `antigravity-cli/`). Its `antigravity-cli` subdirectory is linked to the account's real
 *    app-data directory (`<accountDir>/.gemini/antigravity-cli` for an added account, or
 *    `~/.gemini/antigravity-cli` for the default login): a symbolic link on macOS and Linux, a
 *    junction on Windows (a directory symbolic link needs administrator rights or Developer Mode
 *    there). The launch directory is removed by first taking out every link in it on its own and
 *    only then deleting the rest, because a recursive `fs.rmSync` inside Cindy (Electron 42.11.12,
 *    Node 24.19.0) on Windows goes through a junction and empties the directory it points to
 *    (stock Node 24.19.0 and 26 do not; checked on Windows 11 on 2026-11-29). This preserves
 *    conversation history (`conversations`, `brain`, summaries) and file-based OAuth tokens
 *    (added accounts, Linux headless/SSH, and macOS/Windows SSH sessions), including atomic token
 *    refreshes, while OS keyring logins (macOS Keychain, Windows Credential
 *    Manager, Linux Secret Service) continue working as usual.
 * Not hidden in either mode: agy names the skills of its home directory (`~/.agents/skills`; for
 * the default account the user's own) to the model, with their descriptions. `skills.json` cannot
 * filter them, and another home directory breaks the default account's sign-in (macOS keychain,
 * Windows Credential Manager).
 *
 * Nothing persistent changes: the definition or hooks live in a private directory of this one
 * launch, removed when the task ends. The user's Antigravity settings, sign-in and agents are untouched.
 *
 * It fails closed. An agy older than the checked version is refused. agy offers no way to read
 * the effective tool set back before a session, so the relay watches the session instead: the
 * first tool call that is not an MCP call but reads, edits or runs something on this computer
 * ends the task, and so does a subagent that agy started under any agent but the restricted one.
 * Under hooks agy reports the calls its hook stopped (they end `failed`); those are not passed on,
 * and only one that agy reports as `completed` ends the task.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  LAZY_MCP_MIN_VERSION,
  LAZY_MCP_TOOLS,
  adaptAgyNativeToolUpdate,
  clientSupportsElicitationForm,
  completeInitializeResult,
  isObject,
  isSessionOpen,
  lazyMcpServerName,
  mcpToolPrefixes,
  normalizedServerName,
  normalizeMcpToolCall,
  versionAtLeast,
  withEagerMcpServers,
} = require('./agy-mcp.js');
const { createSteeringRelay } = require('./agy-steering.js');
const { APP_DATA_DIR_NAME, appDataDirOf } = require('./agy-account-dir.js');
const { accountErrorRelay, classifyAccountErrorResponse, isolationViolationLine } = require('./agy-account-errors.js');
const { createRequestUsageRelay } = require('./agy-request-usage.js');
const { attachReferencePricesToMessage } = require('./agy-reference-prices.js');
const { CLOSE_BUDGET_MS, warmMcpServers } = require('./mcp-warmup.js');
const { GENERATE_IMAGE_TOOL, createGeneratedImageRelay, evaluateGenerateImageHookPayload } = require('./agy-generated-images.js');
const {
  READ_FILE_TOOL,
  createOffloadPathRedactor,
  SESSION_ID_RE,
  createReadFileGate,
  detectReadGateRunner,
  extractAcpReadFilePath,
  hasAcpReadFilePathFields,
  isAllowedOffloadedReadPath,
  normalizeReadFilePath,
  writeReadGateHookAssets,
} = require('./remote-read-gate.js');

const REMOTE_WORKSPACE_ARG = '--cindy-remote-workspace';
const GUEST_WORKSPACE_ARG = '--cindy-guest-workspace';
const AGENT_NAME = 'cindy-remote';
/** The server that replaces the agent's own file and command tools; the task cannot run without it. */
const EXEC_SERVER = 'cindy_exec';
/** cindy_exec's Write as agy names it among a session's direct tools. */
const EXEC_WRITE_TOOLS = Object.freeze(mcpToolPrefixes(EXEC_SERVER).map((prefix) => `${prefix}Write`));
/** The Write argument for media Cindy already holds for the task (a `cindy-media://` address). */
const MEDIA_URL_ARG = 'media_url';
const MEDIA_WRITE_UNKNOWN_REASON =
  'media_url must be the cindy-media:// address of an image of this task, or the path on this computer '
  + 'of an image generated in this task.';
const MEDIA_WRITE_UNSUPPORTED_REASON =
  'The Cindy on the computer the project is on cannot save generated images into the project yet: '
  + 'the image stays shown in the chat only. Tell the user Cindy needs an update there.';
/** Cindy's scheduler MCP server; when mounted, agy's built-in `schedule` tool must not keep a turn open. */
const SCHEDULER_SERVER = 'cindy_scheduler';
/** First agy version this mode was checked against. */
const MIN_VERSION = Object.freeze([1, 5, 13]);
/** First agy version where custom agents incur the higher Gemini quota multiplier (antigravity-cli#1890). */
const CUSTOM_AGENT_HIGHER_RATE_MIN_VERSION = Object.freeze([1, 5, 17]);
/** First agy version the full tool set was checked against; an older agy keeps the basic set. */
const FULL_TOOLS_MIN_VERSION = Object.freeze([1, 5, 18]);
/** agy's own tools that touch no computer: they run at the model service or inside agy's session. */
const BASIC_TOOLS = Object.freeze(['search_web', 'ask_question', 'update_steps']);
const SCHEDULE_TOOL = 'schedule';
const FULL_TOOLS = Object.freeze([
  ...BASIC_TOOLS, SCHEDULE_TOOL, 'invoke_subagent', 'manage_subagents', 'send_message',
]);
const SUBAGENT_TOOL = 'invoke_subagent';
/** First agy version the hooks were checked against; an older agy runs under the restricted agent. */
const HOOKS_MIN_VERSION = Object.freeze([1, 5, 19]);
/** The built-in subagent type that keeps the session's MCP servers (checked against agy 1.5.19). */
const HOOKS_SUBAGENT_TYPE = 'self';
const HOOK_NAME = 'cindy-remote-workspace';
/** Files in the launch directory's `.agents/`, where agy runs the hooks. */
const HOOK_DENY_FILE = 'cindy-deny.json';
const HOOK_SCHEDULE_DENY_FILE = 'cindy-deny-schedule.json';
const HOOK_START_FILE = 'cindy-start.json';
const HOOK_MARKER_FILE = 'cindy-hooks-loaded';
/** Seconds agy gives a hook; one that takes longer stops the tool. */
const HOOK_TIMEOUT_SECONDS = 10;
const HOOK_DENY_REASON =
  "This tool of Antigravity's own is turned off: the project of this task is on another computer. "
  + 'Use the tools of the cindy_exec MCP server (Bash, Read, Write, Edit) instead.';
const HOOK_SCHEDULE_DENY_REASON =
  "Antigravity's built-in schedule tool is turned off when cindy_scheduler is available: "
  + 'it keeps the current Cindy turn open and blocks queued user messages and callbacks from other tasks. '
  + 'End this turn to wait for callbacks (Cindy wakes this session automatically), or use cindy_scheduler for timers and recurring schedules.';
/** `session/update` kinds that are the model's own output (a turn is under way). */
const MODEL_OUTPUT_UPDATES = new Set(['agent_message_chunk', 'agent_thought_chunk', 'tool_call', 'tool_call_update', 'plan']);
/** Names that can be written into the definition's YAML as they are. */
const SERVER_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const MAX_SERVERS = 64;
/** Remote-workspace mode could not be established, or was broken by the agent; agy is not left running. */
const REMOTE_WORKSPACE_EXIT_CODE = 78;
const LAUNCH_DIR_PREFIX = 'cindy-agy-remote-';
const LOG_DIR_PREFIX = 'cindy-agy-log-';
/**
 * How long ending the task waits for the warmed MCP sessions agy did not take over to be ended: the
 * whole budget of the warm-up's close(). Cindy ends anything left when the remote run ends.
 */
const WARMUP_CLOSE_GRACE_MS = CLOSE_BUDGET_MS + 250;
/** A launch directory this old belongs to a task that ended without cleaning up (a crash, a hard kill). */
const STALE_LAUNCH_DIR_MS = 24 * 60 * 60 * 1000;
/**
 * Largest client `systemPrompt` taken, in UTF-8 bytes. Cindy keeps at most 8,000 characters of
 * personal instructions, at most 4 bytes each; anything larger is refused rather than cut short.
 */
const MAX_SYSTEM_PROMPT_BYTES = 32 * 1024;

/** Non-local agy tools explicitly allow-listed in `agentDefinition` (never touch host files or shell). */
const REMOTE_SAFE_NATIVE_TOOLS = new Set(FULL_TOOLS);
/** ACP tool kinds that mean "touched this computer" when the call is not an MCP call. */
const LOCAL_KINDS = new Set(['read', 'edit', 'delete', 'move', 'execute']);
/** agy's own file and command tools, by the name it reports. */
const LOCAL_TOOL_NAMES = new Set([
  'view_file', 'multimodal_view_file', 'read_file', 'list_dir', 'find_by_name', 'grep_search', 'code_search',
  'write_to_file', 'write_file', 'create_file', 'edit_file', 'replace_file_content', 'multi_replace_file_content',
  'run_command', 'command_status', 'send_command_input',
]);
/** How Cindy's file and command tools appear in the task, by ACP tool kind. */
const EXEC_TOOL_KINDS = Object.freeze({
  Bash: 'execute', BashOutput: 'execute', KillShell: 'execute',
  Read: 'read', Write: 'edit', Edit: 'edit', NotebookEdit: 'edit', WebFetch: 'fetch',
});

const STOPPED_MESSAGE =
  'Antigravity 试图使用这台电脑上的工具，任务已停止。这个任务的文件在另一台电脑上，它只能使用那台电脑提供的工具。\n\n'
  + 'Antigravity tried to use a tool on this computer, so the task was stopped. '
  + "This task's files are on another computer; it may only use the tools that computer provides.";
const HOOKS_NOT_LOADED_MESSAGE =
  'Antigravity 没有载入 Cindy 为这个任务设置的工具限制，任务已停止。这个任务的文件在另一台电脑上，没有这些限制时它可能使用这台电脑上的工具。\n\n'
  + 'Antigravity did not load the tool restrictions Cindy set for this task, so the task was stopped. '
  + "This task's files are on another computer; without these restrictions it could use tools on this computer.";

function isGuestWorkspaceLaunch(argv) {
  return Array.isArray(argv) && argv.slice(2).includes(GUEST_WORKSPACE_ARG);
}

function isRemoteWorkspaceLaunch(argv) {
  return Array.isArray(argv) && (argv.slice(2).includes(REMOTE_WORKSPACE_ARG) || argv.slice(2).includes(GUEST_WORKSPACE_ARG));
}

function versionSupported(version) {
  return versionAtLeast(version, MIN_VERSION);
}

/** Whether a task on this agy gets the full tool set, subagents included. */
function fullToolsSupported(version) {
  return versionAtLeast(version, FULL_TOOLS_MIN_VERSION);
}

/**
 * Whether the isolated default-agent mode is supported on this platform: hook commands (`sh -c` on
 * macOS/Linux, `cmd /c` on Windows) and the private Gemini directory work from agy 1.5.19.
 */
function hooksSupported(version, platform = process.platform) {
  return (platform === 'darwin' || platform === 'win32' || platform === 'linux') && versionAtLeast(version, HOOKS_MIN_VERSION);
}

/**
 * Whether a remote task runs under the default agent and the hooks: both the default account and
 * added accounts, on macOS, Windows and Linux from agy 1.5.19.
 */
function usesDefaultAgent(host, platform = process.platform) {
  return hooksSupported(host?.agyVersion, platform);
}

/**
 * The arguments of the agy process that runs the session, after the constant ACP arguments.
 * When an added account already put `--gemini-dir <accountDir>/.gemini` into `acpArgs`,
 * isolated mode replaces its value with the per-launch directory instead of passing the flag twice.
 */
function sessionArgs(acpArgs, dir, hooked, options) {
  if (!hooked) return [...acpArgs, '--agent', AGENT_NAME];
  const p = (options && options.platform === 'win32') ? path.win32 : (options && options.platform ? path.posix : path);
  const isolated = p.join(dir, '.gemini');
  const next = [...acpArgs];
  const index = next.indexOf('--gemini-dir');
  if (index !== -1 && index + 1 < next.length) {
    next[index + 1] = isolated;
    return next;
  }
  return [...next, '--gemini-dir', isolated];
}

/**
 * How the private Gemini directory links agy's application-data directory (`antigravity-cli`):
 * Windows creates a directory symbolic link only with administrator rights or Developer Mode,
 * a junction without either.
 */
function historyLinkType(platform = process.platform) {
  return platform === 'win32' ? 'junction' : 'dir';
}

/**
 * The account's real `antigravity-cli` application-data directory: inside `host.accountDir` for an
 * added account, or `~/.gemini/antigravity-cli` for the default login.
 */
function sourceAppDataDir(host, options) {
  const platform = (options && options.platform) || process.platform;
  const p = platform === 'win32' ? path.win32 : path.posix;
  if (host && host.accountDir) return appDataDirOf(host.accountDir, { platform });
  const home = (options && options.homeDir) || os.homedir();
  return p.join(home, '.gemini', APP_DATA_DIR_NAME);
}

/**
 * Prepares the per-launch Gemini directory for isolated default-agent mode:
 *  - `config/.migrated` (empty) keeps `config/` empty of host global MCP servers, plugins, rules
 *    and custom agents, and stops agy's legacy migrator from copying files out of `antigravity-cli/`.
 *  - `antigravity-cli` links to the account's real app-data directory so conversation history and
 *    file-based OAuth tokens (added accounts, Linux headless/SSH, macOS/Windows SSH) keep working
 *    including atomic token refreshes, without opening or copying credentials.
 */
function prepareIsolatedGeminiDir(geminiDir, host, options) {
  const platform = (options && options.platform) || process.platform;
  const configDir = path.join(geminiDir, 'config');
  fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
  const migrated = path.join(configDir, '.migrated');
  if (!fs.existsSync(migrated)) fs.writeFileSync(migrated, '', { mode: 0o600 });

  const source = path.resolve(sourceAppDataDir(host, options));
  fs.mkdirSync(source, { recursive: true, mode: 0o700 });
  const link = path.join(geminiDir, APP_DATA_DIR_NAME);
  let exists = false;
  try {
    fs.lstatSync(link);
    exists = true;
  } catch (error) {
    if (!error || error.code !== 'ENOENT') throw error;
  }
  if (!exists) fs.symlinkSync(source, link, historyLinkType(platform));
  return { geminiDir, configDir, migrated, link, source };
}

/** A private, otherwise empty directory agy runs in for this task; it holds the agent definition. */
function prepareLaunchDir(tmpRoot) {
  const root = tmpRoot || os.tmpdir();
  removeStaleLaunchDirs(root);
  return fs.mkdtempSync(path.join(root, LAUNCH_DIR_PREFIX));
}

/**
 * Takes every symbolic link and junction under `dir` out on its own, without touching what it
 * points to. A directory under `dir` is only entered when `lstat` says it is a real directory.
 * Throws when a link cannot be removed, so the caller never deletes `dir` recursively while a link
 * to the account's real `antigravity-cli` (conversations, brain, file-based sign-in) is still in it.
 * Covers the current layout (`.gemini/antigravity-cli` is the link) and launch directories left by
 * earlier versions (`.gemini/antigravity-cli/{conversations,brain}` were the links).
 */
function detachLinks(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir);
  } catch (error) {
    if (error && error.code === 'ENOENT') return;
    throw error;
  }
  for (const name of entries) {
    const entry = path.join(dir, name);
    let stat;
    try {
      stat = fs.lstatSync(entry);
    } catch (error) {
      if (error && error.code === 'ENOENT') continue;
      throw error;
    }
    if (stat.isSymbolicLink()) unlinkLink(entry);
    else if (stat.isDirectory()) detachLinks(entry);
  }
}

/** Removes a junction or a directory symbolic link (Windows) or a symbolic link, never its target. */
function unlinkLink(link) {
  try {
    fs.unlinkSync(link);
  } catch {
    fs.rmdirSync(link);
  }
}

/**
 * Deletes a launch or log directory. Links are taken out first (see `detachLinks`); if one cannot
 * be, nothing is deleted recursively and the directory stays for a later sweep. A `dir` that is
 * itself a link is only unlinked.
 */
function removeTree(dir, options) {
  let stat;
  try {
    stat = fs.lstatSync(dir);
  } catch (error) {
    if (error && error.code === 'ENOENT') return;
    throw error;
  }
  if (stat.isSymbolicLink()) {
    unlinkLink(dir);
    return;
  }
  detachLinks(dir);
  fs.rmSync(dir, { recursive: true, force: true, ...options });
}

function removeLaunchDir(dir) {
  try {
    // agy may need a moment to let go of its working directory (Windows keeps it locked until then).
    removeTree(dir, { maxRetries: 5, retryDelay: 100 });
  } catch {
    // best effort: a small directory in the temp folder, swept by a later launch
  }
}

/** A private temp directory outside the agent's cwd holding agy's session log. */
function prepareSessionLog(tmpRoot) {
  const root = tmpRoot || os.tmpdir();
  // Windows `.cmd` shims cannot safely quote these characters even inside double quotes.
  if (process.platform === 'win32' && /["%!^&|<>\r\n]/.test(root)) return null;
  try {
    const dir = fs.mkdtempSync(path.join(root, LOG_DIR_PREFIX));
    return { dir, file: path.join(dir, 'session.log') };
  } catch {
    return null;
  }
}

/**
 * Directories left by tasks that could not clean up. They hold small files and no secret, but may
 * hold a link to the account's real app-data directory, so they are removed like a launch directory.
 */
function removeStaleLaunchDirs(root, now = Date.now()) {
  let names;
  try {
    names = fs.readdirSync(root);
  } catch {
    return;
  }
  for (const name of names) {
    if (!name.startsWith(LAUNCH_DIR_PREFIX) && !name.startsWith(LOG_DIR_PREFIX)) continue;
    const dir = path.join(root, name);
    try {
      if (now - fs.lstatSync(dir).mtimeMs > STALE_LAUNCH_DIR_MS) removeTree(dir);
    } catch {
      // someone else's, or still in use
    }
  }
}

/**
 * The agent the session runs under. `tools` is an allow-list of agy's own tools, all of which
 * touch no computer. With the full set, `agents` makes this same definition the one subagent
 * there is, and `inheritCustomizations: false` keeps every other agent out. `mcpServers` only
 * names the servers the agent may use; where they are comes with `session/new`. `instructions`, the
 * client's `systemPrompt` text, ends the body.
 */
function agentDefinition(serverNames, { fullTools = false, instructions = '' } = {}) {
  const hasScheduler = serverNames.includes(SCHEDULER_SERVER);
  const tools = fullTools
    ? (hasScheduler ? FULL_TOOLS.filter((tool) => tool !== SCHEDULE_TOOL) : FULL_TOOLS)
    : BASIC_TOOLS;
  return [
    '---',
    `name: ${AGENT_NAME}`,
    'description: Works on a project that is on another computer, through the tools Cindy provides.',
    ...(fullTools ? ['inheritCustomizations: false'] : []),
    'tools:',
    ...tools.map((tool) => `  - ${tool}`),
    ...(fullTools ? ['agents:', `  - ${AGENT_NAME}.md`] : []),
    'mcpServers:',
    ...serverNames.map((name) => `  - name: ${name}`),
    '---',
    remoteInstructions(serverNames, { subagentType: fullTools ? AGENT_NAME : null, instructions }),
  ].join('\n');
}

const REMOTE_TOOL_GUIDANCE = [
  'Use tool names and parameters declared by the current MCP server or already confirmed for it.',
  "List that server's tools only if a required name or parameter is still unknown.",
  'Focus the lookup on missing details, and stop once you have enough to proceed.',
  'If a lookup or call rejects a name or parameter, correct it using any valid options it returns.',
  'A truncated result alone does not mean the call failed.',
].join(' ');
const OFFLOADED_READ_GUIDANCE = `- If an MCP tool offloads an image, video, or long output to a local file under \`.system_generated/steps/\` (for example \`[Resource offloaded to file:///.../.system_generated/steps/.../media_0.png]\`), call \`${READ_FILE_TOOL}\` on that exact offloaded path only if you need information missing from the visible result. Never use \`${READ_FILE_TOOL}\` for project files or any other path; all project files go through \`${EXEC_SERVER}\`.`;

/**
 * What the model is told in this mode: the body of the restricted agent, or the text the
 * `SessionStart` hook adds. `subagentType` is the subagent type that keeps the MCP servers (none
 * when the agent cannot start subagents); `instructions` is the client's `systemPrompt` text.
 */
function remoteInstructions(serverNames, {
  subagentType = null, instructions = '', offloadedRead = false, imageGeneration = false, mediaWrite = false,
} = {}) {
  const others = serverNames.filter((name) => name !== EXEC_SERVER);
  const hasScheduler = serverNames.includes(SCHEDULER_SERVER);
  return [
    'You are a coding agent running inside Cindy. The project you are working on is on another computer, not on this one.',
    '',
    `You have no file or shell tools of your own in this task. Everything that reads or changes files, or runs commands, goes through the MCP server \`${EXEC_SERVER}\` (Bash, BashOutput, KillShell, Read, Write, Edit, NotebookEdit). Those tools run on the computer the project is on.`,
    ...(others.length
      ? [`The other MCP servers of this task (${others.map((name) => `\`${name}\``).join(', ')}) are Cindy's own tools on that computer.`]
      : []),
    REMOTE_TOOL_GUIDANCE,
    ...(subagentType
      ? [`To delegate, start a subagent with ${SUBAGENT_TOOL} and the type \`${subagentType}\`; it works the same way, through the same MCP servers.`]
      : []),
    '',
    '- Use the workspace path given in the conversation for file paths and as the directory of commands. Paths on this computer mean nothing for the project.',
    '- Search files with Bash (rg, find, ls). Read a file before you edit it, and make the smallest change that does the job.',
    ...(offloadedRead ? [OFFLOADED_READ_GUIDANCE] : []),
    ...(imageGeneration
      ? [
        `- To create or edit images, start a subagent with ${SUBAGENT_TOOL} and the type \`image-generator\`. It can edit images of this conversation only: images the user attached, images you read with \`${EXEC_SERVER}\` Read, and images generated earlier. Cindy shows every generated image to the user as soon as it is saved, so do not give the user paths on this computer: the user cannot open them.`,
        mediaWrite
          ? `- To put a generated image into the project, call \`${EXEC_SERVER}\` Write with file_path set to where it goes and ${MEDIA_URL_ARG} set to the image's path on this computer, as the subagent reported it, instead of content. Cindy writes the image there. Bash cannot copy it: the image is not on the computer the project is on.`
          : '- Generated images stay on this computer and in the chat: they cannot be saved into the project in this task. Say so if the user asks for that.',
      ]
      : []),
    ...(hasScheduler
      ? [`- Do not use Antigravity's built-in \`${SCHEDULE_TOOL}\` tool to wait or poll: it keeps the current Cindy turn open and blocks queued user messages and callbacks. End the turn to wait for callbacks from other tasks, or use \`${SCHEDULER_SERVER}\` for timers and recurring checks.`]
      : []),
    '- Never say you read, changed or ran something unless the tool call for it succeeded. If a tool is refused or missing, say so instead of guessing.',
    '- Keep answers short and concrete: what you changed, and how you checked it.',
    '',
    ...(instructions ? ['## Additional instructions', '', inertClientText(instructions), ''] : []),
  ].join('\n');
}

/** `@[label](path)` stays text: agy would otherwise read the file at `path` on this computer into the prompt. */
function inertClientText(text) {
  return text.replace(/@\[/g, '@\\[');
}

/**
 * The client's `systemPrompt` of a session open request, as ACP defines it, in the one mode this
 * entry applies (`append`): `{ text }`, empty when there is none, or `{ error }` when it cannot be
 * applied. Then the session must not open (ACP: answer -32602 instead of dropping the text).
 */
function clientSystemPrompt(params) {
  const prompt = isObject(params) ? params.systemPrompt : undefined;
  if (prompt === undefined || prompt === null) return { text: '' };
  if (!isObject(prompt)) return { error: 'systemPrompt must be an object' };
  if (prompt.mode !== 'append') {
    return { error: `systemPrompt mode ${JSON.stringify(prompt.mode)} is not supported; Antigravity only appends ("append")` };
  }
  if (!Array.isArray(prompt.content) || prompt.content.length === 0) {
    return { error: 'systemPrompt content must be a non-empty array' };
  }
  const parts = [];
  for (const block of prompt.content) {
    if (!isObject(block) || block.type !== 'text' || typeof block.text !== 'string') {
      return { error: 'systemPrompt content may only hold text blocks' };
    }
    parts.push(block.text);
  }
  const text = parts.join('\n\n').trim();
  if (Buffer.byteLength(text, 'utf8') > MAX_SYSTEM_PROMPT_BYTES) {
    return { error: `systemPrompt is longer than ${MAX_SYSTEM_PROMPT_BYTES} bytes` };
  }
  return { text };
}

/** The session open request as agy gets it: the entry applies `systemPrompt` itself. */
function withoutSystemPrompt(params) {
  if (!isObject(params) || !('systemPrompt' in params)) return params;
  const rest = { ...params };
  delete rest.systemPrompt;
  return rest;
}

/**
 * The `initialize` answer Cindy gets: `systemPrompt` in append mode, applied by this entry whatever
 * agy itself declares (this mode never hands the field to agy).
 */
function advertiseSystemPrompt(result) {
  if (!isObject(result)) return result;
  const capabilities = isObject(result.agentCapabilities) ? result.agentCapabilities : {};
  const session = isObject(capabilities.sessionCapabilities) ? capabilities.sessionCapabilities : {};
  return {
    ...result,
    agentCapabilities: { ...capabilities, sessionCapabilities: { ...session, systemPrompt: {} } },
  };
}

function writeAgentDefinition(dir, serverNames, options) {
  const agents = path.join(dir, '.agents', 'agents');
  fs.mkdirSync(agents, { recursive: true });
  fs.writeFileSync(path.join(agents, `${AGENT_NAME}.md`), agentDefinition(serverNames, options), 'utf8');
}

const escapeLiteral = (ch) => (/[.*+?^${}()|[\]\\]/.test(ch) ? `\\${ch}` : ch);
const escapeInClass = (ch) => (/[\\\]^[-]/.test(ch) ? `\\${ch}` : ch);

/**
 * A regular expression (RE2, the syntax agy uses) matching every whole string except the exact
 * `names` and those starting with one of `prefixes`. RE2 has no lookahead, so it walks a trie of
 * the allowed strings: at each point a string leaves the trie (a character no allowed string has
 * there, or an end where none ends) it is matched; below a prefix nothing is.
 */
function everythingExcept(names, prefixes) {
  const node = () => ({ children: new Map(), end: false, open: false });
  const root = node();
  const add = (word, open) => {
    let at = root;
    for (const ch of word) {
      if (at.open) return;
      if (!at.children.has(ch)) at.children.set(ch, node());
      at = at.children.get(ch);
    }
    if (open) {
      at.open = true;
      at.children.clear();
    } else {
      at.end = true;
    }
  };
  for (const prefix of prefixes) add(prefix, true);
  for (const name of names) add(name, false);
  const build = (at) => {
    const keys = [...at.children.keys()];
    const branches = [keys.length ? `[^${keys.map(escapeInClass).join('')}].*` : '.+'];
    for (const [ch, child] of at.children) {
      if (!child.open) branches.push(`${escapeLiteral(ch)}${build(child)}`);
    }
    if (!at.end) branches.push('');
    return `(?:${branches.join('|')})`;
  };
  return `(?s)^${build(root)}$`;
}

/** The tools the hook stops: all but those of the task's MCP servers and agy's harmless own tools. */
function hookMatcher(serverNames, { allowHookedTools = [] } = {}) {
  return everythingExcept([...FULL_TOOLS, ...allowHookedTools], serverNames.flatMap(mcpToolPrefixes));
}

/**
 * The hook commands: print a file, and (SessionStart) leave the marker. agy runs them with `sh -c`
 * on macOS and `cmd /c` on Windows, in `.agents/`; a missing file fails the command either way.
 */
function hookCommands(platform = process.platform) {
  if (platform === 'win32') {
    return {
      sessionStart: `type ${HOOK_START_FILE} && type nul > ${HOOK_MARKER_FILE}`,
      preToolUse: `type ${HOOK_DENY_FILE}`,
      preToolUseSchedule: `type ${HOOK_SCHEDULE_DENY_FILE}`,
    };
  }
  return {
    sessionStart: `cat ${HOOK_START_FILE} && : > ${HOOK_MARKER_FILE}`,
    preToolUse: `cat ${HOOK_DENY_FILE}`,
    preToolUseSchedule: `cat ${HOOK_SCHEDULE_DENY_FILE}`,
  };
}

/**
 * The hooks of a session under the default agent (see the top of this file): `PreToolUse` prints a
 * fixed `deny` for every tool `hookMatcher` names (and a dedicated `deny` for `schedule` when
 * `cindy_scheduler` is mounted so a single turn cannot stay open and starve Cindy's queue),
 * `SessionStart` prints the instructions and leaves the marker. The scoped checks use the per-launch
 * loopback gate from `.agents/`, where agy runs the hooks.
 */
function writeRemoteHooks(dir, serverNames, {
  instructions = '', platform = process.platform, readFileGate = null, mediaWrite = false,
} = {}) {
  const agents = path.join(dir, '.agents');
  const hasScheduler = serverNames.includes(SCHEDULER_SERVER);
  const hasReadGate = Boolean(readFileGate && readFileGate.url && readFileGate.token && readFileGate.runner);
  fs.mkdirSync(agents, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(agents, HOOK_DENY_FILE), `${JSON.stringify({ decision: 'deny', reason: HOOK_DENY_REASON })}\n`, 'utf8');
  if (hasScheduler) {
    fs.writeFileSync(path.join(agents, HOOK_SCHEDULE_DENY_FILE), `${JSON.stringify({ decision: 'deny', reason: HOOK_SCHEDULE_DENY_REASON })}\n`, 'utf8');
  }
  writeRemoteStartInstructions(dir, serverNames, { instructions, readFileGate, mediaWrite });
  const commands = hookCommands(platform);
  const preToolUse = [{
    matcher: hookMatcher(serverNames, hasReadGate ? { allowHookedTools: [READ_FILE_TOOL, ...LAZY_MCP_TOOLS, GENERATE_IMAGE_TOOL] } : undefined),
    hooks: [{ type: 'command', command: commands.preToolUse, timeout: HOOK_TIMEOUT_SECONDS }],
  }];
  if (hasReadGate) {
    const gateCommands = writeReadGateHookAssets(agents, {
      ...readFileGate,
      denyFile: HOOK_DENY_FILE,
      platform,
    });
    preToolUse.push({
      matcher: `^${READ_FILE_TOOL}$`,
      hooks: [{ type: 'command', command: gateCommands.readFile, timeout: HOOK_TIMEOUT_SECONDS }],
    }, {
      matcher: `^(?:${LAZY_MCP_TOOLS.join('|')})$`,
      hooks: [{ type: 'command', command: gateCommands.lazyMcp, timeout: HOOK_TIMEOUT_SECONDS }],
    }, {
      matcher: `^${GENERATE_IMAGE_TOOL}$`,
      hooks: [{ type: 'command', command: gateCommands.gated, timeout: HOOK_TIMEOUT_SECONDS }],
    });
    if (serverNames.includes(EXEC_SERVER)) {
      preToolUse.push({
        matcher: `^(?:${EXEC_WRITE_TOOLS.join('|')})$`,
        hooks: [{ type: 'command', command: gateCommands.advisory, timeout: HOOK_TIMEOUT_SECONDS }],
      });
    }
  }
  if (hasScheduler) {
    preToolUse.push({
      matcher: `^${SCHEDULE_TOOL}$`,
      hooks: [{ type: 'command', command: commands.preToolUseSchedule, timeout: HOOK_TIMEOUT_SECONDS }],
    });
  }
  const hooks = {
    [HOOK_NAME]: {
      SessionStart: [{ type: 'command', command: commands.sessionStart, timeout: HOOK_TIMEOUT_SECONDS }],
      PreToolUse: preToolUse,
    },
  };
  fs.writeFileSync(path.join(agents, 'hooks.json'), `${JSON.stringify(hooks, null, 2)}\n`, 'utf8');
  return path.join(agents, HOOK_MARKER_FILE);
}

/**
 * The text the `SessionStart` hook adds. Written again once the MCP warm-up has shown whether
 * the project's computer can save generated images (`mediaWrite`), before the session opens.
 */
function writeRemoteStartInstructions(dir, serverNames, { instructions = '', readFileGate = null, mediaWrite = false } = {}) {
  const hasReadGate = Boolean(readFileGate && readFileGate.url && readFileGate.token && readFileGate.runner);
  const text = remoteInstructions(serverNames, {
    subagentType: HOOKS_SUBAGENT_TYPE,
    instructions,
    offloadedRead: hasReadGate,
    imageGeneration: hasReadGate,
    mediaWrite: hasReadGate && mediaWrite,
  });
  const agents = path.join(dir, '.agents');
  fs.mkdirSync(agents, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(agents, HOOK_START_FILE), `${JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: text } }] })}\n`, 'utf8');
}

/** Whether a `tools/list` answer of `cindy_exec` offers Write with `media_url`. */
function execWriteTakesMedia(tools) {
  if (!Array.isArray(tools)) return false;
  const write = tools.find((tool) => isObject(tool) && tool.name === 'Write');
  const properties = write && isObject(write.inputSchema) && isObject(write.inputSchema.properties) ? write.inputSchema.properties : null;
  return Boolean(properties && isObject(properties[MEDIA_URL_ARG]));
}

/**
 * The hook answer for cindy_exec Write: a `media_url` that is the path of an image generated in
 * this task becomes that image's Cindy address; anything else is left as it is (Cindy checks it).
 */
function mediaWriteDecision(args, { deliveredImage, mediaWrite }) {
  const value = isObject(args) ? args[MEDIA_URL_ARG] : undefined;
  if (value === undefined || value === null || value === '') return '';
  if (typeof value === 'string' && value.startsWith('cindy-media://')) return '';
  const deny = (reason) => `${JSON.stringify({ decision: 'deny', reason })}\n`;
  const image = typeof value === 'string' ? deliveredImage(value) : null;
  if (!image) return deny(MEDIA_WRITE_UNKNOWN_REASON);
  if (!mediaWrite) return deny(MEDIA_WRITE_UNSUPPORTED_REASON);
  return `${JSON.stringify({ decision: 'allow', overwrite: { [MEDIA_URL_ARG]: image.url } })}\n`;
}

/** The HTTP MCP servers of a session request that the agent can be given, in order, by unique name. */
function usableServers(params) {
  const list = isObject(params) && Array.isArray(params.mcpServers) ? params.mcpServers : [];
  const servers = [];
  const dropped = [];
  const normalizedNames = new Set();
  for (const server of list) {
    const name = isObject(server) && typeof server.name === 'string' ? server.name : '';
    const normalized = normalizedServerName(name);
    const usable = isObject(server) && server.type === 'http' && typeof server.url === 'string'
      && SERVER_NAME.test(name) && !normalizedNames.has(normalized) && servers.length < MAX_SERVERS;
    if (usable) { servers.push(server); normalizedNames.add(normalized); }
    else dropped.push(name || '(unnamed)');
  }
  return { servers, dropped };
}

function remoteToolIdentity({ server, tool }) {
  if (server === EXEC_SERVER) return { title: tool, kind: EXEC_TOOL_KINDS[tool] || 'other' };
}

/**
 * A subagent that agy started under another agent than the restricted one. agy refuses those
 * (the call ends `failed`); one that `completed` means it was let through.
 */
function foreignSubagent(toolCall) {
  const input = isObject(toolCall.rawInput) ? toolCall.rawInput : null;
  if (toolCall.name !== SUBAGENT_TOOL || toolCall.status !== 'completed' || !input) return null;
  const type = typeof input.TypeName === 'string' ? input.TypeName : '';
  return type === AGENT_NAME ? null : `${SUBAGENT_TOOL} ${type || '(no type)'}`;
}

/**
 * Keep the remote restriction on native file and command tools after normalizing MCP calls. Under
 * hooks (`options.hooks`) any subagent type may run: the hooks hold its tools in as well.
 */
function inspectToolCall(toolCall, seen, serverNames = [], seenSafeTools = null, options = {}) {
  if (!isObject(toolCall)) return { type: 'other' };
  const mcpCall = normalizeMcpToolCall(toolCall, seen, serverNames, {
    allowLegacyEnvelope: true, toolIdentity: remoteToolIdentity,
  });
  if (mcpCall) return { type: 'mcp', toolCall: mcpCall };
  const subagent = options.hooks ? null : foreignSubagent(toolCall);
  if (subagent) return { type: 'local', tool: subagent };
  const id = typeof toolCall.toolCallId === 'string' ? toolCall.toolCallId : null;
  const name = typeof toolCall.name === 'string' ? toolCall.name : '';
  const lazy = options.hooks && LAZY_MCP_TOOLS.includes(name);
  if (lazy && !serverNames.includes(lazyMcpServerName(toolCall.rawInput ?? toolCall.args))) {
    return { type: 'local', tool: name };
  }
  if (lazy || REMOTE_SAFE_NATIVE_TOOLS.has(name) || (options.hooks && options.imageGeneration && name === GENERATE_IMAGE_TOOL)) {
    if (id && seenSafeTools) {
      if (seenSafeTools.size >= 2_000 && !seenSafeTools.has(id)) {
        seenSafeTools.delete(seenSafeTools.values().next().value);
      }
      seenSafeTools.add(id);
    }
    return { type: 'other' };
  }
  if (!name && id && seenSafeTools && seenSafeTools.has(id)) return { type: 'other' };
  const kind = typeof toolCall.kind === 'string' ? toolCall.kind : '';
  if (LOCAL_TOOL_NAMES.has(name) || LOCAL_KINDS.has(kind)) return { type: 'local', tool: name || kind };
  return { type: 'other' };
}

/** Calls `onLine` with each complete line (without the newline) of a byte stream. */
function lineSplitter(onLine) {
  let pending = [];
  return (chunk) => {
    let start = 0;
    let index;
    while ((index = chunk.indexOf(0x0a, start)) !== -1) {
      const piece = chunk.subarray(start, index);
      const line = pending.length ? Buffer.concat([...pending, piece]) : piece;
      pending = [];
      start = index + 1;
      if (line.length) onLine(line);
    }
    if (start < chunk.length) pending.push(chunk.subarray(start));
  };
}

function parseLine(line) {
  try {
    const message = JSON.parse(line.toString('utf8'));
    return isObject(message) ? message : null;
  } catch {
    return null;
  }
}

const NEWLINE = Buffer.from('\n');

/**
 * Runs one task in remote-workspace mode. `host` carries the launcher, the version of the agy it
 * checked and the process helpers of agy-acp.js:
 * { acpArgs, agyVersion, spawnAgy, killTree, exitAfterStderr, describe, exitCodeFor, timings }.
 */
function startRemoteWorkspace(agyPath, host) {
  const { acpArgs, spawnAgy, killTree, exitAfterStderr, describe, exitCodeFor, timings } = host;
  const hostRoutingRelay = host.hostRoutingRelay || null;
  const openingSessions = new Map();
  let dir;
  try {
    dir = prepareLaunchDir();
  } catch (error) {
    exitAfterStderr(`[agy-acp] Could not prepare the remote-workspace launch (${describe(error)}). Antigravity was not started.`, REMOTE_WORKSPACE_EXIT_CODE);
    return;
  }
  const sessionLog = prepareSessionLog();

  /**
   * `handshake` → `ready` (initialize answered) → `preparing` (loopback read gate binding) →
   * `opening` (session process starting) → `warming` (MCP handshakes finishing) →
   * `opening-session` (session open) → `session` (or terminal `failed`).
   */
  let phase = 'handshake';
  let initRequest = null;
  let probe = null;
  let agent = null;
  let agentExited = false;
  let sessionRequest = null;
  let activeSessionId = null;
  let warmup = null;
  /** Ends the warmed sessions agy has not taken over; finish() waits for the same promise. */
  let warmupRelease = null;
  const releaseWarmup = () => {
    if (warmup && !warmupRelease) warmupRelease = warmup.close();
    return warmupRelease || Promise.resolve();
  };
  const appDataDir = sourceAppDataDir(host);
  const tryReal = (target) => {
    if (typeof target !== 'string' || !target) return null;
    const realpath = typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native : fs.realpathSync;
    const tail = [];
    let current = target;
    while (true) {
      try {
        const resolved = realpath(current);
        return tail.length ? path.join(resolved, ...tail.reverse()) : resolved;
      } catch {
        const parent = path.dirname(current);
        if (parent === current) return null;
        tail.push(path.basename(current));
        current = parent;
      }
    }
  };
  const realLaunchDir = tryReal(dir);
  const offloadRedactor = createOffloadPathRedactor({
    roots: [
      path.join(dir, '.gemini', APP_DATA_DIR_NAME),
      ...(realLaunchDir ? [path.join(realLaunchDir, '.gemini', APP_DATA_DIR_NAME)] : []),
      appDataDir,
      tryReal(appDataDir),
    ],
  });
  let serverNames = [];
  let readGate = null;
  let readGateConfig = null;
  const releaseReadGate = () => {
    if (readGate) {
      readGate.close();
      readGate = null;
    }
    readGateConfig = null;
  };
  /** Whether cindy_exec on the project's computer writes `media_url` (from the MCP warm-up). */
  let mediaWrite = false;
  const imageRelay = createGeneratedImageRelay({
    conversationDir: (sessionId) => path.join(appDataDir, 'brain', sessionId),
    push: (message) => toClient(message),
    log: (text) => {
      try {
        process.stderr.write(`[agy-acp] ${text}\n`);
      } catch { /* ignore */ }
    },
  });
  const decideHook = (payload) => {
    const toolCall = isObject(payload) && payload.hookEventName === 'PreToolUse' && isObject(payload.toolCall) ? payload.toolCall : null;
    if (!toolCall) return null;
    if (toolCall.name === GENERATE_IMAGE_TOOL) {
      return { body: evaluateGenerateImageHookPayload(payload, { appDataDir, activeSessionId }) };
    }
    if (EXEC_WRITE_TOOLS.includes(toolCall.name)) {
      return { body: mediaWriteDecision(toolCall.args, { deliveredImage: imageRelay.deliveredImage, mediaWrite }) };
    }
    return null;
  };
  /** Verified subagent conversation IDs attested by this launch's PreToolUse gate (`rootConversationId === activeSessionId`). */
  const verifiedSubagentIds = new Set();
  const setActiveSessionId = (nextId) => {
    const normalized = typeof nextId === 'string' && nextId ? nextId : null;
    if (normalized !== activeSessionId) {
      verifiedSubagentIds.clear();
      activeSessionId = normalized;
    }
  };
  const rememberVerifiedSubagent = (conversationId, rootId) => {
    if (!activeSessionId || rootId !== activeSessionId) return;
    if (typeof conversationId !== 'string' || !SESSION_ID_RE.test(conversationId) || conversationId === activeSessionId) return;
    if (verifiedSubagentIds.size >= 2_000) verifiedSubagentIds.delete(verifiedSubagentIds.values().next().value);
    verifiedSubagentIds.add(conversationId);
  };
  if (usesDefaultAgent(host)) {
    const readGateRunner = detectReadGateRunner();
    if (readGateRunner) {
      readGate = createReadFileGate({
        getAppDataDir: () => appDataDir,
        getActiveSessionId: () => activeSessionId,
        getServerNames: () => serverNames,
        denyReason: HOOK_DENY_REASON,
        runner: readGateRunner,
        decide: decideHook,
        onVerifiedSubagent: rememberVerifiedSubagent,
      });
    } else {
      process.stderr.write('[agy-acp] No curl or node helper was found for the remote tool gate; Lazy MCP and native read_file stay blocked.\n');
    }
  }
  let finished = false;
  let stopCode = null;
  let forceTimer = null;
  let agentCloseTimer = null;
  let stdinEnded = false;
  const queued = [];
  const seenCalls = new Map();
  const seenSteps = new Map();
  const seenSafeTools = new Set();
  /** The session runs under the default agent and the hooks (instead of the restricted agent). */
  let hooked = false;
  let resumeInstructions = [];
  /** The user's instructions of the session being opened; `sessionRequest` no longer carries them. */
  let startInstructions = '';
  /** Under hooks: the marker the `SessionStart` hook leaves; checked once in a new session. */
  let hookMarker = null;
  let promptSent = false;
  /** Under hooks: calls of agy's own tools that its hook stopped, not passed on to Cindy. */
  const heldLocalCalls = new Map();
  /** Under hooks: verified session-scoped `read_file` calls on agy's offloaded step files, suppressed from Cindy. */
  const allowedOffloadReads = new Set();
  const foldPath = (value) => (process.platform === 'win32' ? value.toLowerCase() : value);
  const normalizeAcpPath = (raw) => (raw ? normalizeReadFilePath(raw) : null);
  const tryRealPath = (filePath) => {
    try {
      return foldPath(fs.realpathSync(filePath));
    } catch {
      return null;
    }
  };
  const sameAcpPath = (left, right) => {
    if (foldPath(left) === foldPath(right)) return true;
    const realLeft = tryRealPath(left);
    return Boolean(realLeft && realLeft === tryRealPath(right));
  };
  const recordHeldReadPath = (held, toolCall) => {
    const rawPath = extractAcpReadFilePath(toolCall);
    const hasFields = hasAcpReadFilePathFields(toolCall);
    if (!rawPath) {
      if (hasFields) held.conflictingPath = true;
      return;
    }
    const normalized = normalizeAcpPath(rawPath);
    if (!normalized) {
      held.conflictingPath = true;
      return;
    }
    if (held.paths.length === 0) {
      held.paths.push(normalized);
      return;
    }
    if (held.paths.some((existing) => foldPath(existing) === foldPath(normalized))) return;
    if (sameAcpPath(held.paths[0], normalized)) {
      if (held.paths.length < 4) held.paths.push(normalized);
      return;
    }
    held.conflictingPath = true;
  };
  const isAllowedOffloadPath = (filePath) => {
    if (!hooked || !readGateConfig || !activeSessionId || !filePath) return false;
    return isAllowedOffloadedReadPath({
      filePath,
      appDataDir,
      activeSessionId,
      allowedSubagentIds: verifiedSubagentIds,
    });
  };
  const isAllowedOffloadRead = (toolCall) => {
    const filePath = extractAcpReadFilePath(toolCall);
    if (!filePath) return false;
    return isAllowedOffloadPath(filePath);
  };

  const running = (child) => Boolean(child) && child.exitCode === null && child.signalCode === null;

  const stopChild = (child) => {
    if (!child) return;
    try {
      child.stdin.end();
    } catch {
      // already closed
    }
    if (!running(child)) return;
    if (process.platform === 'win32') {
      killTree(child);
      return;
    }
    killTree(child, 'SIGTERM');
    setTimeout(() => killTree(child, 'SIGKILL'), timings.signalGrace).unref();
  };

  /** Writes with back-pressure: the source pauses until the destination has drained. */
  const pipeWrite = (destination, data, source) => {
    let accepted = true;
    try {
      accepted = destination.write(data);
    } catch {
      return;
    }
    if (!accepted && source && !source.isPaused()) {
      source.pause();
      destination.once('drain', () => source.resume());
    }
  };
  const toClientLine = (line, source) => pipeWrite(process.stdout, Buffer.concat([line, NEWLINE]), source);
  const toClient = (message, source) => pipeWrite(process.stdout, JSON.stringify(message) + '\n', source);
  const toAgentLine = (line) => pipeWrite(agent.stdin, Buffer.concat([line, NEWLINE]), process.stdin);
  const toAgent = (message) => pipeWrite(agent.stdin, JSON.stringify(message) + '\n', process.stdin);
  const refuse = (id, code, message) => toClient({ jsonrpc: '2.0', id, error: { code, message } });
  const forwardClientLine = (line, parsed) => {
    const message = parsed === undefined ? parseLine(line) : parsed;
    if (message) {
      if (hostRoutingRelay && typeof message.method === 'string') {
        const hostAction = hostRoutingRelay.handleClientRequest(message);
        if (hostAction) {
          if (message.id !== undefined && hostAction.toClient) toClient(hostAction.toClient);
          if (hostAction.toAgent) toAgent(hostAction.toAgent);
          return;
        }
      }
      if (hostRoutingRelay && message.id !== undefined && isSessionOpen(message.method)) {
        openingSessions.set(message.id, typeof message.params?.sessionId === 'string' ? message.params.sessionId : undefined);
      }
      const handled = steering.handleClientMessage(message);
      if (handled) {
        if (handled.toClient) {
          for (const item of handled.toClient) toClient(item);
        }
        if (handled.toAgent) {
          for (const item of handled.toAgent) toAgent(item);
        }
        if (!handled.forward) return;
      }
      let outgoing = message;
      if (message.method === 'session/prompt') {
        promptSent = true;
        if (resumeInstructions.length) {
          const params = isObject(message.params) ? message.params : {};
          const prompt = Array.isArray(params.prompt) ? params.prompt : [];
          outgoing = { ...message, params: { ...params, prompt: [...resumeInstructions, ...prompt] } };
          resumeInstructions = [];
        }
      }
      errorRelay.request(outgoing);
      requestUsageRelay.request(outgoing);
      imageRelay.request(outgoing);
      if (outgoing !== message) {
        toAgent(outgoing);
      } else {
        toAgentLine(line);
      }
      if (handled?.toAgentAfter) {
        for (const item of handled.toAgentAfter) toAgent(item);
      }
      return;
    }
    toAgentLine(line);
  };

  const finish = (code) => {
    if (finished) return;
    finished = true;
    releaseReadGate();
    clearTimeout(forceTimer);
    clearTimeout(agentCloseTimer);
    let exiting = false;
    const done = () => {
      if (exiting) return;
      exiting = true;
      // Warmed MCP sessions agy never took over are ended on the other computer before the process goes.
      const reclaimed = releaseWarmup();
      Promise.race([reclaimed, new Promise((resolve) => setTimeout(resolve, WARMUP_CLOSE_GRACE_MS))])
        .finally(() => process.exit(code));
    };
    if (process.stdout.writableLength > 0) {
      process.stdout.once('drain', done);
      setTimeout(done, timings.flush);
    } else {
      done();
    }
  };

  const terminate = () => {
    for (const child of [probe, agent]) {
      if (!running(child)) continue;
      if (process.platform === 'win32') {
        killTree(child);
        continue;
      }
      killTree(child, 'SIGTERM');
      setTimeout(() => killTree(child, 'SIGKILL'), timings.signalGrace).unref();
    }
  };

  const stop = (signal) => {
    if (stopCode !== null) return;
    stopCode = 128 + (os.constants.signals[signal] || os.constants.signals.SIGTERM);
    releaseReadGate();
    releaseWarmup();
    terminate();
    if (!running(probe) && !running(agent)) {
      finish(stopCode);
      return;
    }
    setTimeout(() => finish(stopCode), timings.signalGrace + 300).unref();
  };

  /** Ends the task with a reason; nothing of agy is left running. */
  const abandon = (line, sessionId, text = STOPPED_MESSAGE) => {
    if (stopCode !== null || finished) return;
    stopCode = REMOTE_WORKSPACE_EXIT_CODE;
    releaseReadGate();
    releaseWarmup();
    if (sessionId) {
      toClient({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } },
      });
    }
    try {
      process.stderr.write(line + '\n');
    } catch {
      // ignore
    }
    terminate();
    if (!running(probe) && !running(agent)) {
      finish(stopCode);
      return;
    }
    setTimeout(() => finish(stopCode), timings.signalGrace + 300).unref();
  };

  const errorRelay = accountErrorRelay(Date.now, {
    ...(sessionLog ? { taskLog: sessionLog.file } : {}),
    ...(host.accountDir ? {
      accountDir: host.accountDir,
      onIsolationViolation: (violation) => {
        try {
          process.stderr.write(isolationViolationLine(violation));
        } catch { /* ignore */ }
        setImmediate(() => stop('SIGTERM'));
      },
    } : {}),
  });
  const steering = createSteeringRelay(
    errorRelay.steeringDispatched,
    hostRoutingRelay ? { checkClientRequest: (request) => hostRoutingRelay.handleClientRequest(request) } : undefined,
  );
  const requestUsageRelay = createRequestUsageRelay(host.accountDir ? { accountDir: host.accountDir } : undefined);

  const launch = (args, launchOptions) => {
    const isolate = Boolean(launchOptions && launchOptions.isolate);
    const geminiDir = path.join(dir, '.gemini');
    if (isolate) {
      prepareIsolatedGeminiDir(geminiDir, host);
    }
    const child = spawnAgy(agyPath, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      cwd: dir,
      ...(isolate ? { isolatedGeminiDir: geminiDir } : {}),
      ...(host.accountDir ? { accountDir: host.accountDir } : {}),
      ...(launchOptions?.logFile ? { logFile: launchOptions.logFile } : {}),
    });
    child.stderr.pipe(process.stderr, { end: false });
    child.stdin.on('error', () => {
      // EPIPE after agy exited; its exit handler takes care of shutting down.
    });
    return child;
  };

  /* ── first process: answers `initialize` ─────────────────────────────── */

  const startProbe = (request, line) => {
    initRequest = request;
    let answered = false;
    try {
      probe = launch(acpArgs);
    } catch (error) {
      exitAfterStderr(`[agy-acp] Could not start Antigravity at ${agyPath} (${describe(error)}).`, host.notFoundExitCode);
      return;
    }
    const current = probe;
    current.on('error', (error) => {
      if (!answered && current.pid === undefined) {
        finished = true;
        exitAfterStderr(`[agy-acp] Could not start Antigravity at ${agyPath} (${describe(error)}).`, host.notFoundExitCode);
      }
    });
    current.on('exit', (code, signal) => {
      if (answered || stopCode !== null) return;
      // No answer will come: let Cindy see the endpoint end, like a plain launch that died.
      finish(exitCodeFor(code, signal) || 1);
    });
    current.stdout.on('data', lineSplitter((answer) => {
      if (answered) return;
      const message = parseLine(answer);
      if (!message || message.id !== request.id || message.method !== undefined) return;
      answered = true;
      phase = 'ready';
      toClient(message.result !== undefined
        ? { ...message, result: advertiseSystemPrompt(steering.completeInitializeResult(completeInitializeResult(message.result))) }
        : message);
      try {
        current.stdin.end();
      } catch {
        // already closed
      }
      killTree(current, process.platform === 'win32' ? undefined : 'SIGTERM');
    }));
    pipeWrite(current.stdin, Buffer.concat([line, NEWLINE]));
  };

  /* ── second process: runs the session under the restricted agent ─────── */

  const openSession = (request) => {
    const instructions = clientSystemPrompt(request.params);
    if (instructions.error) {
      // ACP: instructions that cannot be applied fail the request; agy is not started for it.
      refuse(request.id, -32602, `Antigravity cannot use these instructions: ${instructions.error}.`);
      return;
    }
    const { servers, dropped } = usableServers(request.params);
    if (!servers.some((server) => server.name === EXEC_SERVER)) {
      refuse(request.id, -32602, `Antigravity can only run this task with Cindy's file and command tools (${EXEC_SERVER}), and they were not provided.`);
      return;
    }
    if (hostRoutingRelay) {
      const hostAction = hostRoutingRelay.handleClientRequest(request);
      if (hostAction) {
        if (hostAction.toClient) toClient(hostAction.toClient);
        return;
      }
    }
    if (dropped.length) {
      process.stderr.write(`[agy-acp] These MCP servers cannot be given to Antigravity and were left out: ${dropped.join(', ')}\n`);
    }
    const startSessionAgent = (gateConfig) => {
      if (finished || stopCode !== null || stdinEnded) {
        releaseReadGate();
        return;
      }
      readGateConfig = gateConfig;
      if (isObject(request.params) && typeof request.params.sessionId === 'string' && request.params.sessionId) {
        setActiveSessionId(request.params.sessionId);
      }
      try {
        const names = servers.map((server) => server.name);
        if (hooked) {
          startInstructions = instructions.text || '';
          const marker = writeRemoteHooks(dir, names, {
            instructions: instructions.text,
            readFileGate: readGateConfig,
          });
          // A resumed session already has the base instructions, but its tool guidance may be stale.
          hookMarker = request.method === 'session/new' ? marker : null;
          if (request.method !== 'session/new') {
            const guidance = [
              `Current instructions for remote tools:\n${REMOTE_TOOL_GUIDANCE}`,
              ...(readGateConfig ? [OFFLOADED_READ_GUIDANCE] : []),
            ].join('\n');
            resumeInstructions = [{ type: 'text', text: guidance }];
            if (instructions.text) {
              resumeInstructions.unshift({ type: 'text', text: `Additional instructions for this resumed task:\n${inertClientText(instructions.text)}\n` });
            }
          }
        } else {
          if (versionAtLeast(host.agyVersion, CUSTOM_AGENT_HIGHER_RATE_MIN_VERSION)) {
            process.stderr.write(
              `[agy-acp] Antigravity ${host.agyVersion} uses the restricted custom agent for remote tasks (higher Gemini quota usage since 1.5.17); upgrade agy to ${HOOKS_MIN_VERSION.join('.')} or later to use the default agent.\n`,
            );
          }
          writeAgentDefinition(dir, names, { fullTools: fullToolsSupported(host.agyVersion), instructions: instructions.text });
        }
        agent = launch(sessionArgs(acpArgs, dir, hooked), {
          isolate: hooked,
          ...(sessionLog ? { logFile: sessionLog.file } : {}),
        });
        // Started only once agy is: a launch that throws leaves no warm-up running. session/new waits for
        // it (see onAgentLine).
        warmup = warmMcpServers(servers, { log: (text) => process.stderr.write(`[agy-acp] ${text}\n`) });
      } catch (error) {
        releaseReadGate();
        releaseWarmup();
        stopChild(agent);
        agent = null;
        phase = 'failed';
        refuse(request.id, -32603, `Antigravity could not be started for a task on another computer (${describe(error)}).`);
        for (const pending of queued.splice(0)) {
          const pendingMessage = parseLine(pending);
          if (pendingMessage && typeof pendingMessage.method === 'string' && pendingMessage.id !== undefined) {
            refuse(pendingMessage.id, -32600, 'Session failed to open; start a new connection');
          }
        }
        return;
      }
      phase = 'opening';
      serverNames = servers.map((server) => server.name);
      const baseParams = { ...withoutSystemPrompt(request.params), mcpServers: servers };
      const params = hooked && versionAtLeast(host.agyVersion, LAZY_MCP_MIN_VERSION)
        // Direct tools do not need to read schema files on the engine host. The scoped hook
        // still checks the server name if agy uses a lazy dispatcher.
        ? withEagerMcpServers(baseParams, serverNames, { override: true })
        : baseParams;
      sessionRequest = { ...request, params };
      const current = agent;
      current.on('error', (error) => {
        if (phase === 'failed') return;
        if (current.pid === undefined) {
          agentExited = true;
          finished = true;
          releaseReadGate();
          // agy never ran: the warmed sessions are ended (within the same budget as any exit) before leaving.
          Promise.race([releaseWarmup(), new Promise((resolve) => setTimeout(resolve, WARMUP_CLOSE_GRACE_MS))])
            .finally(() => exitAfterStderr(`[agy-acp] Could not start Antigravity at ${agyPath} (${describe(error)}).`, host.notFoundExitCode));
          return;
        }
        process.stderr.write(`[agy-acp] Antigravity process error: ${describe(error)}\n`);
      });
      current.on('exit', (code, signal) => {
        if (phase === 'failed') return;
        agentExited = true;
        const status = stopCode !== null ? stopCode : exitCodeFor(code, signal);
        const endIfActive = () => {
          clearTimeout(agentCloseTimer);
          agentCloseTimer = null;
          if (phase === 'failed') return;
          finish(status);
        };
        agentCloseTimer = setTimeout(endIfActive, timings.flush);
        current.once('close', endIfActive);
      });
      current.stdout.on('data', lineSplitter(onAgentLine));
      // The session process has not seen Cindy's `initialize` yet; its answer stays here.
      toAgent(initRequest);
      if (stdinEnded) endAgentInput();
    };

    hooked = usesDefaultAgent(host);
    if (hooked && readGate) {
      phase = 'preparing';
      readGate.ready.then(
        (gateConfig) => {
          if (phase !== 'preparing') return;
          startSessionAgent(gateConfig);
        },
        (error) => {
          if (phase !== 'preparing') return;
          process.stderr.write(`[agy-acp] Could not start the remote tool gate (${describe(error)}); Lazy MCP and native read_file stay blocked.\n`);
          releaseReadGate();
          startSessionAgent(null);
        },
      );
      return;
    }
    startSessionAgent(null);
  };

  const failOpen = (error) => {
    const failedId = sessionRequest.id;
    phase = 'failed';
    sessionRequest = null;
    setActiveSessionId(null);
    serverNames = [];
    seenCalls.clear();
    seenSteps.clear();
    seenSafeTools.clear();
    heldLocalCalls.clear();
    allowedOffloadReads.clear();
    openingSessions.clear();
    hookMarker = null;
    releaseReadGate();
    // agy could not open the session: end warmed sessions it never took over at once.
    releaseWarmup();
    clearTimeout(forceTimer);
    forceTimer = null;
    clearTimeout(agentCloseTimer);
    agentCloseTimer = null;
    const rawFailure = { jsonrpc: '2.0', id: failedId, error };
    const trackedFailure = errorRelay.response(rawFailure, (item) => toClient(item));
    toClient(trackedFailure !== rawFailure ? trackedFailure : classifyAccountErrorResponse(rawFailure));
    for (const pending of queued.splice(0)) {
      const pendingMessage = parseLine(pending);
      if (pendingMessage && typeof pendingMessage.method === 'string' && pendingMessage.id !== undefined) {
        refuse(pendingMessage.id, -32600, 'Session failed to open; start a new connection');
      }
    }
    stopChild(agent);
    if (stdinEnded) finish(0);
  };

  const onAgentLine = (line) => {
    if (phase === 'failed') return;
    let message = parseLine(line);
    if (!message) {
      toClientLine(line, agent.stdout);
      return;
    }
    if (phase === 'opening' && message.id === initRequest.id && message.method === undefined) {
      if (message.error) {
        failOpen(message.error);
        return;
      }
      if (finished || stopCode !== null || stdinEnded || agentExited) return;
      phase = 'warming';
      const sendSessionOpen = (mcpServers) => {
        if (finished || stopCode !== null || stdinEnded || agentExited || phase !== 'warming') return;
        mediaWrite = execWriteTakesMedia(warmup.listedTools(EXEC_SERVER));
        if (hooked && readGateConfig && mediaWrite) {
          try {
            writeRemoteStartInstructions(dir, serverNames, {
              instructions: startInstructions,
              readFileGate: readGateConfig,
              mediaWrite,
            });
          } catch (error) {
            process.stderr.write(`[agy-acp] Could not update the task instructions for saving generated images (${describe(error)}).\n`);
          }
        }
        const opened = { ...sessionRequest, params: { ...sessionRequest.params, mcpServers } };
        errorRelay.request(opened);
        requestUsageRelay.request(opened);
        toAgent(opened);
        phase = 'opening-session';
      };
      warmup.ready.then(sendSessionOpen, () => sendSessionOpen(sessionRequest.params.mcpServers));
      return;
    }
    if (phase === 'opening-session' && message.method === undefined && message.id !== undefined) {
      let hostRewritten = false;
      if (hostRoutingRelay) {
        const hostReply = hostRoutingRelay.handleAgentResponse(message);
        if (hostReply) {
          if (hostReply.action !== 'reply') return;
          message = hostReply.message;
          hostRewritten = true;
        }
      }
      if (message.id === sessionRequest.id) {
        if (!hostRewritten && hostRoutingRelay) {
          const openStep = hostRoutingRelay.handleSessionOpenResponse(message, sessionRequest.params?.sessionId);
          if (openStep?.action === 'hold') {
            if (openStep.toAgent) toAgent(openStep.toAgent);
            return;
          }
          if (openStep?.message) {
            message = openStep.message;
            hostRewritten = true;
          }
        }
        if (message.error) {
          failOpen(message.error);
          return;
        }
        if (isObject(message.result) && typeof message.result.sessionId === 'string' && message.result.sessionId) {
          setActiveSessionId(message.result.sessionId);
        }
        requestUsageRelay.response(message);
        const classified = errorRelay.response(message, (item) => toClient(item, agent.stdout));
        if (isObject(classified?.error)) {
          failOpen(classified.error);
          return;
        }
        const outgoing = hostRoutingRelay ? classified : attachReferencePricesToMessage(classified);
        if (outgoing !== message || hostRewritten) toClient(outgoing, agent.stdout);
        else toClientLine(line, agent.stdout);
        sessionRequest = null;
        phase = 'session';
        for (const pending of queued.splice(0)) forwardClientLine(pending);
        return;
      }
    }
    if (message.method === undefined && message.id !== undefined) {
      const flushHeld = (item) => toClient(item, agent.stdout);
      let hostRewritten = false;
      if (hostRoutingRelay) {
        const hostReply = hostRoutingRelay.handleAgentResponse(message);
        if (hostReply) {
          if (hostReply.action !== 'reply') return;
          message = hostReply.message;
          hostRewritten = true;
        }
      }
      if (!hostRewritten && hostRoutingRelay && openingSessions.has(message.id)) {
        const fallbackSessionId = openingSessions.get(message.id);
        openingSessions.delete(message.id);
        const openStep = hostRoutingRelay.handleSessionOpenResponse(message, fallbackSessionId);
        if (openStep?.action === 'hold') {
          if (openStep.toAgent) toAgent(openStep.toAgent);
          return;
        }
        if (openStep?.message) {
          message = openStep.message;
          hostRewritten = true;
        }
      }
      const handled = steering.handleAgentResponse(message);
      if (handled.action === 'handled') {
        for (const item of handled.toClient) toClient(item, agent.stdout);
        for (const item of handled.toAgent) toAgent(item);
        if (handled.turnResponse) {
          imageRelay.response(handled.turnResponse);
          requestUsageRelay.response(handled.turnResponse);
          const classified = errorRelay.response(handled.turnResponse, flushHeld);
          const outgoing = hostRoutingRelay ? classified : attachReferencePricesToMessage(classified);
          toClient(outgoing, agent.stdout);
        }
        return;
      }
      imageRelay.response(message);
      requestUsageRelay.response(message);
      const classified = errorRelay.response(message, flushHeld);
      const outgoing = hostRoutingRelay ? classified : attachReferencePricesToMessage(classified);
      if (outgoing !== message || hostRewritten) {
        toClient(outgoing, agent.stdout);
        return;
      }
      toClientLine(line, agent.stdout);
      return;
    }
    const params = isObject(message.params) ? message.params : null;
    const isPermission = message.method === 'session/request_permission' && message.id !== undefined;
    const update = message.method === 'session/update' && params && isObject(params.update) ? params.update : null;
    const isToolUpdate = Boolean(update) && (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update');
    const sessionId = params && typeof params.sessionId === 'string' ? params.sessionId : null;
    if (hookMarker && promptSent && (isPermission || (update && MODEL_OUTPUT_UPDATES.has(update.sessionUpdate)))) {
      // The first turn of a new session is under way, so `SessionStart` has run: no marker, no hooks.
      if (!fs.existsSync(hookMarker)) {
        abandon('[agy-acp] Antigravity did not load the hooks that keep its own tools off in a task whose files are on another computer. The task was stopped.',
          sessionId, HOOKS_NOT_LOADED_MESSAGE);
        return;
      }
      hookMarker = null;
    }
    const callId = isToolUpdate && typeof update.toolCallId === 'string' ? update.toolCallId : null;
    if (hooked && callId && allowedOffloadReads.has(callId)) {
      const updatedPath = extractAcpReadFilePath(update);
      if ((updatedPath || hasAcpReadFilePathFields(update)) && !isAllowedOffloadRead(update)) {
        allowedOffloadReads.delete(callId);
        abandon(`[agy-acp] Antigravity read a path outside this session's offloaded step files via "${READ_FILE_TOOL}". The task was stopped.`, sessionId);
        return;
      }
      if (update.status === 'completed' || update.status === 'failed') {
        allowedOffloadReads.delete(callId);
      }
      return;
    }
    if (hooked && callId && heldLocalCalls.has(callId)) {
      const held = heldLocalCalls.get(callId);
      if (held.tool === READ_FILE_TOOL) recordHeldReadPath(held, update);
      if (update.status === 'completed') {
        if (held.tool === READ_FILE_TOOL && !held.conflictingPath && held.paths.length > 0 && held.paths.every((p) => isAllowedOffloadPath(p))) {
          heldLocalCalls.delete(callId);
          return;
        }
        abandon(`[agy-acp] Antigravity ran its own tool "${update.name || held.tool}" in a task whose files are on another computer although its hook should have stopped it. The task was stopped.`, sessionId);
      } else if (update.status === 'failed') {
        heldLocalCalls.delete(callId);
      }
      return;
    }
    if (!params || (!isPermission && !isToolUpdate)) {
      if (message.method && message.id !== undefined) steering.handleAgentRequest(message);
      if (update) {
        let outgoing = hostRoutingRelay ? hostRoutingRelay.handleNotification(message) : message;
        if (!hostRoutingRelay) outgoing = attachReferencePricesToMessage(outgoing);
        const action = errorRelay.notification(outgoing);
        if (action) {
          if (action.flush) {
            for (const item of action.flush) toClient(item, agent.stdout);
          }
          if (action.hold) return;
        }
        const enriched = requestUsageRelay.notification(outgoing);
        if (enriched) {
          if (enriched.before) {
            for (const item of enriched.before) toClient(item, agent.stdout);
          }
          toClient(enriched.message, agent.stdout);
          return;
        }
        if (outgoing !== message) {
          toClient(outgoing, agent.stdout);
          return;
        }
      }
      toClientLine(line, agent.stdout);
      return;
    }
    const verdict = inspectToolCall(isPermission ? params.toolCall : update, seenCalls, serverNames, seenSafeTools, {
      hooks: hooked,
      imageGeneration: Boolean(readGateConfig),
    });
    if (verdict.type === 'local' && verdict.tool === READ_FILE_TOOL && hooked) {
      const targetCall = isPermission ? params.toolCall : update;
      const targetCallId = isObject(targetCall) && typeof targetCall.toolCallId === 'string' ? targetCall.toolCallId : null;
      const held = isPermission && targetCallId ? heldLocalCalls.get(targetCallId) : null;
      let allowedOffload = false;
      if (held && held.tool === READ_FILE_TOOL) {
        recordHeldReadPath(held, targetCall);
        allowedOffload = !held.conflictingPath && held.paths.length > 0 && held.paths.every((p) => isAllowedOffloadPath(p));
      } else {
        allowedOffload = isAllowedOffloadRead(targetCall);
      }
      if (allowedOffload) {
        if (isPermission) {
          const options = Array.isArray(params.options) ? params.options : [];
          const allow = options.find((option) => isObject(option) && option.kind === 'allow_once')
            || options.find((option) => isObject(option) && option.kind === 'allow_always');
          toAgent({ jsonrpc: '2.0', id: message.id, result: { outcome: allow ? { outcome: 'selected', optionId: allow.optionId } : { outcome: 'cancelled' } } });
          return;
        }
        if (callId && update.status !== 'completed' && update.status !== 'failed') {
          if (allowedOffloadReads.size >= 2_000) allowedOffloadReads.delete(allowedOffloadReads.values().next().value);
          allowedOffloadReads.add(callId);
        }
        return;
      }
    }
    if (verdict.type === 'local' && hooked && !isPermission && update.status !== 'completed') {
      // agy reports the call before its hook answers. The hook stops it (the call ends `failed` and the
      // model is told to use Cindy's tools), so Cindy is not shown it; one that completes ends the task.
      if (callId && update.status !== 'failed') {
        if (heldLocalCalls.size >= 2_000) heldLocalCalls.delete(heldLocalCalls.values().next().value);
        const held = { tool: verdict.tool, paths: [], conflictingPath: false };
        if (verdict.tool === READ_FILE_TOOL) recordHeldReadPath(held, update);
        heldLocalCalls.set(callId, held);
      }
      return;
    }
    if (verdict.type === 'local') {
      if (isPermission) {
        const options = Array.isArray(params.options) ? params.options : [];
        const reject = options.find((option) => isObject(option) && option.kind === 'reject_once');
        toAgent({ jsonrpc: '2.0', id: message.id, result: { outcome: reject ? { outcome: 'selected', optionId: reject.optionId } : { outcome: 'cancelled' } } });
      }
      abandon(
        `[agy-acp] Antigravity used its own tool "${verdict.tool}" in a task whose files are on another computer. The task was stopped.`,
        typeof params.sessionId === 'string' ? params.sessionId : null,
      );
      return;
    }
    if (isPermission) steering.handleAgentRequest(message);
    let outgoing = message;
    let adapted = null;
    if (verdict.type === 'mcp') {
      outgoing = { ...message, params: isPermission ? { ...params, toolCall: verdict.toolCall } : { ...params, update: verdict.toolCall } };
    } else if (isToolUpdate) {
      adapted = adaptAgyNativeToolUpdate(update, {
        elicitationForm: clientSupportsElicitationForm(initRequest?.params),
        seenSteps,
      });
      if (adapted?.action === 'drop') return;
      if (adapted?.action === 'replace') {
        outgoing = { ...message, params: { ...params, update: adapted.update } };
      }
    }
    if (isToolUpdate) {
      const redactedUpdate = offloadRedactor.redactToolUpdate(outgoing.params.update);
      if (redactedUpdate !== outgoing.params.update) {
        outgoing = { ...outgoing, params: { ...outgoing.params, update: redactedUpdate } };
      }
      const action = errorRelay.notification(outgoing);
      if (action?.flush) {
        for (const item of action.flush) toClient(item, agent.stdout);
      }
      const enriched = requestUsageRelay.notification(outgoing);
      if (enriched) {
        if (enriched.before) {
          for (const item of enriched.before) toClient(item, agent.stdout);
        }
        toClient(enriched.message, agent.stdout);
        return;
      }
    }
    if (outgoing !== message) {
      toClient(outgoing, agent.stdout);
      return;
    }
    toClientLine(line, agent.stdout);
  };

  /* ── Cindy's side ────────────────────────────────────────────────────── */

  const onClientLine = (line) => {
    if (finished || stopCode !== null) return;
    const message = parseLine(line);
    if (host.guest && message && message.method === 'session/list') {
      if (message.id !== undefined) refuse(message.id, -32601, 'session/list is not available for shared sessions');
      return;
    }
    if (phase === 'session') {
      forwardClientLine(line, message);
      return;
    }
    if (phase === 'preparing' || phase === 'opening' || phase === 'warming' || phase === 'opening-session') {
      if (agent && message && message.method === undefined && message.id !== undefined) {
        const handled = steering.handleClientMessage(message);
        toAgentLine(line);
        if (handled?.toClient) {
          for (const item of handled.toClient) toClient(item);
        }
        if (handled?.toAgentAfter) {
          for (const item of handled.toAgentAfter) toAgent(item);
        }
        return;
      }
      queued.push(line);
      return;
    }
    if (!message || typeof message.method !== 'string') return;
    if (message.method === 'initialize' && message.id !== undefined && !initRequest) {
      startProbe(message, line);
    } else if (isSessionOpen(message.method) && message.id !== undefined && phase === 'ready') {
      openSession(message);
    } else if (message.id !== undefined) {
      refuse(message.id, -32600, phase === 'failed' ? 'Session failed to open; start a new connection' : 'Open a session first');
    }
  };

  const endAgentInput = () => {
    if (!agent || agentExited || forceTimer) return;
    try {
      agent.stdin.end();
    } catch {
      // already closed
    }
    forceTimer = setTimeout(terminate, timings.stdinEndGrace);
    forceTimer.unref();
  };

  process.stdin.on('data', lineSplitter(onClientLine));
  process.stdin.on('end', () => {
    stdinEnded = true;
    if (phase === 'preparing' || phase === 'opening' || phase === 'warming') {
      releaseReadGate();
      releaseWarmup();
    }
    if (agent && phase !== 'failed') {
      endAgentInput();
      return;
    }
    // Cindy went away before a session existed or after opening failed.
    terminate();
    finish(0);
  });
  process.stdout.on('error', () => stop('SIGTERM'));

  const signals = ['SIGTERM', 'SIGINT', 'SIGHUP'];
  if (process.platform === 'win32') signals.push('SIGBREAK');
  for (const signal of signals) process.on(signal, () => stop(signal));
  process.on('disconnect', () => stop('SIGTERM'));
  process.on('uncaughtException', (error) => {
    try {
      process.stderr.write(`[agy-acp] internal error: ${describe(error)}\n`);
    } catch {
      // ignore
    }
    stop('SIGTERM');
  });
  // Last line of defence for any exit path: never leave agy running, never leave the directory.
  process.on('exit', () => {
    imageRelay.close();
    releaseReadGate();
    releaseWarmup();
    for (const child of [probe, agent]) if (running(child)) killTree(child, 'SIGKILL');
    removeLaunchDir(dir);
    if (sessionLog) removeLaunchDir(sessionLog.dir);
  });
}

module.exports = {
  AGENT_NAME,
  EXEC_SERVER,
  FULL_TOOLS,
  FULL_TOOLS_MIN_VERSION,
  GUEST_WORKSPACE_ARG,
  HOOKS_MIN_VERSION,
  MIN_VERSION,
  REMOTE_WORKSPACE_ARG,
  REMOTE_WORKSPACE_EXIT_CODE,
  agentDefinition,
  completeInitializeResult,
  everythingExcept,
  execWriteTakesMedia,
  fullToolsSupported,
  historyLinkType,
  hookCommands,
  hookMatcher,
  hooksSupported,
  inspectToolCall,
  isGuestWorkspaceLaunch,
  isRemoteWorkspaceLaunch,
  mediaWriteDecision,
  prepareIsolatedGeminiDir,
  removeLaunchDir,
  removeStaleLaunchDirs,
  sessionArgs,
  sourceAppDataDir,
  startRemoteWorkspace,
  usableServers,
  usesDefaultAgent,
  versionSupported,
  writeRemoteHooks,
  writeRemoteStartInstructions,
};
