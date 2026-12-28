'use strict';

/**
 * Cindy's per-turn permission gate (`_meta.permissionGate`) for tasks on this computer.
 *
 * A turn from a group chat, a guest or a personal chat account arrives with
 * `scope: "all-tool-calls"`: every tool call of that turn, including the ones of its subagents,
 * has to ask Cindy with `session/request_permission` before it runs. agy can do this itself: a
 * `PreToolUse` hook that answers `force_ask` makes agy send its own permission request and wait
 * for the answer. The hook only tells agy which calls to ask about; Cindy decides each one.
 *
 * Checked with the real CLI (agy 1.6.3 on 2026-12-23, agy 1.6.4 on 2026-12-24):
 *  - `force_ask` asks in the `default`, `accept-edits` and `auto` modes, for MCP tools and
 *    subagents too, and wins over a saved `command(*)` allow rule and over a user hook that answers
 *    `auto_approve`. The request offers only "allow once" and "deny"; a denied call does not run.
 *  - agy loads `.agents/hooks.json` of every directory of a session, `additionalDirectories`
 *    included. The hooks are in a directory of their own, private to this launch and added to each
 *    session the task opens, so agy still starts in the project, and neither the project nor the
 *    user's Antigravity settings are touched.
 *  - A subagent's hook names the session as `rootConversationId`; its permission request has the
 *    session's id and a tool call id of the form `<subagent conversation>:<call>`.
 *  - `PreInvocation` runs before every model call and counts from 0 for each new run.
 *
 * The model can read every directory of its session, in ordinary turns without asking. So the hook
 * directory holds nothing secret: the hooks reach this process through a Unix socket in that
 * directory, which only the user's own processes can open (mode 0700), with no token or port. What
 * such a process can send are hook events: they can neither approve a call nor lift a restriction.
 * Node has no such socket on Windows, so support is not declared there.
 *
 * It fails closed:
 *  - Since agy 1.5.25 a hook that fails lets the tool run, so the hook command prints a fixed `deny`
 *    whenever this process cannot be reached or does not answer in time.
 *  - Support is declared only when the hooks are in place and agy is at least the version below.
 *  - A command the user allowed can replace anything in the hook directory, also with links to other
 *    files. So the directory is written once, when it is made, and never repaired: a turn starts only
 *    while everything in it is what was made here. Otherwise the message is not sent and the task
 *    ends; sending it again starts with a new directory. A restricted turn is checked all the time
 *    and ends as soon as this no longer holds: a model call takes far longer than the check
 *    interval, so agy is stopped before it gets to a tool. A call that still arrives through a
 *    foreign socket is denied.
 *  - A restricted turn in which agy shows model activity without having run the hooks, or completes
 *    a call without having asked Cindy, ends the task.
 */

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { isObject, versionAtLeast } = require('./agy-mcp.js');
const { detectReadGateRunner } = require('./remote-read-gate.js');

/**
 * 1.5.27 made `force_ask` hold for tools without a permission rule of their own, and 1.6.2 made the
 * request show the arguments that will run when another hook rewrites them.
 */
const PERMISSION_GATE_MIN_VERSION = Object.freeze([1, 6, 2]);
const RESTRICTED_SCOPE = 'all-tool-calls';
const HOOK_NAME = 'cindy-permission-gate';
/** Beside `.agents/`, where agy runs the hooks; a short name, as socket paths are limited to about 100 bytes. */
const SOCKET_FILE = 'gate.sock';
/** Seconds agy gives a hook. The helper gives up after 5 and prints the fallback in time. */
const HOOK_TIMEOUT_SECONDS = 10;
/** Hooks get the whole tool input and the user's message; the largest ACP message is 16 MiB. */
const MAX_HOOK_BYTES = 32 * 1024 * 1024;
const MAX_TRACKED = 2_000;
/** How often the hooks and the socket are checked during a restricted turn. */
const CHECK_INTERVAL_MS = 50;
const ASK_REASON = 'Cindy confirms every tool call of this message.';
const DENY_REASON = 'Cindy could not check this tool call, so it was not run.';
const ASK_BODY = JSON.stringify({ decision: 'force_ask', reason: ASK_REASON });
const DENY_BODY = JSON.stringify({ decision: 'deny', reason: DENY_REASON });
/** Updates only a model call produces. Slash commands answer with message text and call no model. */
const MODEL_ACTIVITY = new Set(['agent_thought_chunk', 'tool_call', 'tool_call_update', 'plan']);
/** The message never reached agy: sending it again is safe. */
const NOT_SENT_MESSAGE =
  'Cindy 用来确认工具调用的文件已被改动或清理，消息没有发送，任务已停止。请重新发送。\n\n'
  + 'The files Cindy uses to confirm tool calls were changed or removed, so the message was not sent and the task was stopped. '
  + 'Send it again.';
/** agy was already working: a tool may have run, so the message must not simply be sent again. */
const UNPROTECTED_MESSAGE =
  'Antigravity 没有执行 Cindy 为这条消息设置的逐次确认，任务已停止。停止前可能已有工具执行，结果未知：'
  + '请先核对文件、已发送的内容和远端状态，不要直接重发这条消息。\n\n'
  + 'Antigravity did not apply the per-call confirmation Cindy requires for this message, so the task was stopped. '
  + 'A tool may already have run and its outcome is unknown: check files, sent content and remote state first, and do not simply send the message again.';

function remember(map, key, value) {
  if (map.size >= MAX_TRACKED && !map.has(key)) map.delete(map.keys().next().value);
  map.set(key, value);
}

/** agy names the command line `CommandLine`; Cindy's chat rules read `command` and `cwd`. */
function withCommandFields(toolCall) {
  const input = isObject(toolCall) && toolCall.kind === 'execute' ? toolCall.rawInput : null;
  if (!isObject(input) || typeof input.CommandLine !== 'string') return toolCall;
  return {
    ...toolCall,
    rawInput: { ...input, command: input.CommandLine, ...(typeof input.Cwd === 'string' ? { cwd: input.Cwd } : {}) },
  };
}

/** Which turn each tool call belongs to, and whether it has to ask. No I/O. */
function createTurnTracker() {
  /** sessionId -> { turn, watching, conversations: Map<id, turn>, calls: Map<toolCallId, { turn, ask, asked }> } */
  const sessions = new Map();
  let restrictedSeen = false;

  function startTurn(sessionId, gate) {
    const session = sessions.get(sessionId) ?? { conversations: new Map(), calls: new Map() };
    const restricted = gate.scope === RESTRICTED_SCOPE;
    restrictedSeen ||= restricted;
    session.turn = { turnId: gate.turnId, restricted, hooked: false };
    session.watching = restricted;
    sessions.set(sessionId, session);
  }

  function hook(payload) {
    const conversation = payload?.conversationId;
    const root = payload?.rootConversationId || conversation;
    const session = sessions.get(root);
    const isRoot = conversation === root;
    if (payload?.hookEventName === 'PreInvocation') {
      if (!session) return '';
      if (isRoot) session.turn.hooked = true;
      // A subagent's work belongs to the turn that started it. One that worked for a restricted
      // turn stays with it, so its later work never runs unasked in someone else's turn.
      else if (!session.conversations.get(conversation)?.restricted
        && (!session.conversations.has(conversation) || !payload.invocationNum)) {
        remember(session.conversations, conversation, session.turn);
      }
      return '';
    }
    if (payload?.hookEventName !== 'PreToolUse' || !isObject(payload.toolCall)) return DENY_BODY;
    const turn = isRoot ? session?.turn : session?.conversations.get(conversation);
    // Not attributable to a turn: only safe while this process has never had a restricted one.
    if (!turn) return restrictedSeen ? DENY_BODY : '';
    const { id } = payload.toolCall;
    const ask = turn.restricted || session.turn.restricted;
    if (typeof id === 'string' && id) remember(session.calls, isRoot ? id : `${conversation}:${id}`, { turn, ask, asked: false });
    else if (ask) return DENY_BODY;
    return ask ? ASK_BODY : '';
  }

  /** The turn a permission request belongs to; notes that agy asked about the call. */
  function requested(sessionId, toolCallId) {
    const session = sessions.get(sessionId);
    if (!session) return null;
    const call = session.calls.get(toolCallId);
    if (call) {
      call.asked = true;
      return call.turn;
    }
    const separator = typeof toolCallId === 'string' ? toolCallId.indexOf(':') : -1;
    return (separator > 0 && session.conversations.get(toolCallId.slice(0, separator))) || session.turn;
  }

  /** Whether an update shows a restricted turn running without the hooks. */
  function unprotected(sessionId, update) {
    const session = sessions.get(sessionId);
    if (!session?.watching || !MODEL_ACTIVITY.has(update?.sessionUpdate)) return false;
    // A call the hook has seen, possibly one of an earlier turn that ends only now.
    const call = session.calls.get(update.toolCallId);
    if (call) return update.status === 'completed' && call.ask && !call.asked;
    return !session.turn.hooked || update.status === 'completed';
  }

  return {
    startTurn,
    hook,
    requested,
    unprotected,
    /** The sessions whose last turn is a restricted one. */
    restrictedSessions: () => [...sessions].filter(([, session]) => session.watching).map(([id]) => id),
    /** History replayed while a session is loaded again is not work of the last turn. */
    stopWatching(sessionId) {
      const session = sessions.get(sessionId);
      if (session) session.watching = false;
    },
  };
}

/**
 * The hook commands. Both print the gate's answer (empty: the tool runs as usual). Without an
 * answer `gated` prints the fixed `deny`, and `advisory` prints nothing.
 */
function hookCommands(runner) {
  const quote = (value) => `'${value.replace(/'/g, "'\\''")}'`;
  const client = `const q = require("node:http").request({ socketPath: "../${SOCKET_FILE}", method: "POST", timeout: 5000 }, `
    + '(r) => { if (r.statusCode !== 200) process.exit(1); r.pipe(process.stdout); }); '
    + 'q.on("timeout", () => process.exit(1)); q.on("error", () => process.exit(1)); process.stdin.pipe(q);';
  const ask = runner.kind === 'curl'
    ? `${runner.command} -q -s -f --noproxy '*' --max-time 5 --unix-socket ../${SOCKET_FILE} -H 'Content-Type: application/json' --data-binary @- http://localhost/`
    : `${quote(runner.bin)} -e ${quote(client)}`;
  return {
    gated: `answer=$(${ask}) && printf '%s' "$answer" || printf '%s\\n' ${quote(DENY_BODY)}`,
    advisory: `${ask} || true`,
  };
}

/** Answers the hooks: `decide(payload)` returns the text a hook prints. */
function createHookServer(decide) {
  return http.createServer((req, res) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_HOOK_BYTES) req.destroy();
      else chunks.push(chunk);
    });
    req.on('end', () => {
      let body;
      try {
        body = decide(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        res.statusCode = 400;
      }
      res.setHeader('connection', 'close');
      res.end(body);
    });
    req.on('error', () => {});
  });
}

function permissionHookTemplate(runner) {
  const commands = hookCommands(runner);
  const handler = (command) => ({ type: 'command', command, timeout: HOOK_TIMEOUT_SECONDS });
  return `${JSON.stringify({
    [HOOK_NAME]: {
      PreInvocation: [handler(commands.advisory)],
      PreToolUse: [{ matcher: '*', hooks: [handler(commands.gated)] }],
    },
  }, null, 2)}\n`;
}

/**
 * Installs the hooks into `hookDir` (a private directory of this launch) and returns the relay
 * side of the gate, or null when this computer cannot run the hooks.
 */
function createPermissionGate(hookDir, { platform = process.platform, runner = detectReadGateRunner({ platform }) } = {}) {
  if (!hookDir || !runner || platform === 'win32') return null;
  const agentsDir = path.join(hookDir, '.agents');
  const hooksFile = path.join(agentsDir, 'hooks.json');
  const socketFile = path.join(hookDir, SOCKET_FILE);
  const tracker = createTurnTracker();
  const hooks = permissionHookTemplate(runner);
  /** path -> identity of what was made there. */
  const made = new Map();
  let declared = false;

  /** Identity of what is at a path itself, never of what a link there points to. */
  function identity(file) {
    const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
    return stat ? `${stat.dev}:${stat.ino}:${stat.mode & BigInt(fs.constants.S_IFMT)}` : null;
  }
  const own = (file) => made.has(file) && identity(file) === made.get(file);

  function hooksUnchanged() {
    let fd;
    try {
      // Without following a link or waiting on a pipe put there in the meantime.
      fd = fs.openSync(hooksFile, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      const stat = fs.fstatSync(fd);
      return stat.isFile() && stat.size === Buffer.byteLength(hooks) && fs.readFileSync(fd, 'utf8') === hooks;
    } catch {
      return false;
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }
  const intact = () => [hookDir, agentsDir, hooksFile, socketFile].every(own) && hooksUnchanged();

  const server = createHookServer((payload) => (own(hookDir) && own(socketFile) ? tracker.hook(payload) : DENY_BODY));
  server.on('error', () => {});
  /** Closing the server also deletes the file at its path, so only while that is the one made here. */
  function closeServer() {
    if (own(hookDir) && own(socketFile)) server.close();
    else server.unref();
    server.closeAllConnections();
  }

  try {
    made.set(hookDir, identity(hookDir));
    fs.mkdirSync(agentsDir, { mode: 0o700 });
    // Listening on a path takes effect at once; only the event comes later.
    server.listen(socketFile);
    if (!server.listening) throw new Error('Cannot listen on the hook socket');
    made.set(socketFile, identity(socketFile));
    fs.writeFileSync(hooksFile, hooks, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    for (const file of [agentsDir, hooksFile]) made.set(file, identity(file));
  } catch {
    closeServer();
    return null;
  }

  let timer = null;

  return {
    /** Returns whether the hook directory is still the one made for this launch, and safe to delete. */
    close() {
      clearInterval(timer);
      closeServer();
      return own(hookDir);
    },

    /** Calls `onReplaced(sessionId)` while the hooks of a restricted turn are not the ones made here. */
    watch(onReplaced) {
      timer = setInterval(() => {
        const restricted = tracker.restrictedSessions();
        if (restricted.length && !intact()) restricted.forEach(onReplaced);
      }, CHECK_INTERVAL_MS);
      timer.unref();
    },

    completeInitializeResult(result) {
      if (!isObject(result) || !versionAtLeast(result.agentInfo?.version, PERMISSION_GATE_MIN_VERSION)) return result;
      declared = true;
      const meta = isObject(result._meta) ? result._meta : {};
      return { ...result, _meta: { ...meta, permissionGate: { supported: true } } };
    },

    /** The session open request with the hooks' directory added, once support is declared. */
    withHookDirectory(params) {
      if (!declared || !isObject(params)) return params;
      const existing = Array.isArray(params.additionalDirectories) ? params.additionalDirectories : [];
      return { ...params, additionalDirectories: [...existing, hookDir] };
    },

    /** Call with each request that is about to reach agy. Returns an error message to refuse it. */
    clientRequest({ method, params }) {
      if (method === 'session/load' || method === 'session/resume') tracker.stopWatching(params?.sessionId);
      const turn = method === 'session/prompt' ? params?._meta?.permissionGate : null;
      if (!isObject(turn) || typeof turn.turnId !== 'string') return null;
      if (!intact()) return NOT_SENT_MESSAGE;
      tracker.startTurn(params.sessionId, turn);
      return null;
    },

    /** agy's message as Cindy should get it, or null when agy ran a restricted turn without the hooks. */
    agentMessage(message) {
      const { params } = message;
      if (message.method === 'session/update') return tracker.unprotected(params?.sessionId, params?.update) ? null : message;
      if (message.method !== 'session/request_permission' || !isObject(params)) return message;
      const turn = tracker.requested(params.sessionId, params.toolCall?.toolCallId);
      if (!turn) return message;
      return {
        ...message,
        params: {
          ...params,
          toolCall: withCommandFields(params.toolCall),
          _meta: { ...params._meta, permissionGate: { turnId: turn.turnId } },
        },
      };
    },
  };
}

module.exports = { NOT_SENT_MESSAGE, PERMISSION_GATE_MIN_VERSION, UNPROTECTED_MESSAGE, createPermissionGate, createTurnTracker, permissionHookTemplate };
