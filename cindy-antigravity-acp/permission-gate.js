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
 *  - The hook files are written again before each restricted turn, and a restricted turn in which
 *    agy shows model activity without having run the hooks, or completes a call it did not ask the
 *    hook about, ends the task.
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
const ASK_REASON = 'Cindy confirms every tool call of this message.';
const DENY_REASON = 'Cindy could not check this tool call, so it was not run.';
const ASK_BODY = JSON.stringify({ decision: 'force_ask', reason: ASK_REASON });
const DENY_BODY = JSON.stringify({ decision: 'deny', reason: DENY_REASON });
/** Updates only a model call produces. Slash commands answer with message text and call no model. */
const MODEL_ACTIVITY = new Set(['agent_thought_chunk', 'tool_call', 'tool_call_update', 'plan']);
const UNPROTECTED_MESSAGE =
  'Antigravity 没有执行 Cindy 为这条消息设置的逐次确认，任务已停止。请更新 Antigravity CLI 后重试，或换一个模型。\n\n'
  + 'Antigravity did not apply the per-call confirmation Cindy requires for this message, so the task was stopped. '
  + 'Update the Antigravity CLI and try again, or choose another model.';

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
  /** sessionId -> { turn, watching, conversations: Map<id, turn>, calls: Map<toolCallId, turn> } */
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
    if (typeof id === 'string' && id) remember(session.calls, isRoot ? id : `${conversation}:${id}`, turn);
    else if (turn.restricted) return DENY_BODY;
    return turn.restricted || session.turn.restricted ? ASK_BODY : '';
  }

  function turnOf(sessionId, toolCallId) {
    const session = sessions.get(sessionId);
    if (!session) return null;
    const call = session.calls.get(toolCallId);
    if (call) return call;
    const separator = typeof toolCallId === 'string' ? toolCallId.indexOf(':') : -1;
    return (separator > 0 && session.conversations.get(toolCallId.slice(0, separator))) || session.turn;
  }

  /** Whether an update shows a restricted turn running without the hooks. */
  function unprotected(sessionId, update) {
    const session = sessions.get(sessionId);
    if (!session?.watching || !MODEL_ACTIVITY.has(update?.sessionUpdate)) return false;
    // A call the hook has seen, possibly one of an earlier turn that ends only now.
    if (session.calls.has(update.toolCallId)) return false;
    return !session.turn.hooked || update.status === 'completed';
  }

  return {
    startTurn,
    hook,
    turnOf,
    unprotected,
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

/**
 * Installs the hooks into `hookDir` (a private directory of this launch) and returns the relay
 * side of the gate, or null when this computer cannot run the hooks.
 */
function createPermissionGate(hookDir, { platform = process.platform, runner = detectReadGateRunner({ platform }) } = {}) {
  if (!hookDir || !runner || platform === 'win32') return null;
  const agentsDir = path.join(hookDir, '.agents');
  const tracker = createTurnTracker();
  const server = createHookServer(tracker.hook);
  const commands = hookCommands(runner);
  let listening = false;
  let declared = false;

  function install() {
    fs.mkdirSync(agentsDir, { recursive: true, mode: 0o700 });
    const handler = (command) => ({ type: 'command', command, timeout: HOOK_TIMEOUT_SECONDS });
    const hooksFile = path.join(agentsDir, 'hooks.json');
    const hooks = `${JSON.stringify({
      [HOOK_NAME]: {
        PreInvocation: [handler(commands.advisory)],
        PreToolUse: [{ matcher: '*', hooks: [handler(commands.gated)] }],
      },
    }, null, 2)}\n`;
    // Left alone while it is intact, so agy never reads a half-written file.
    if (!fs.existsSync(hooksFile) || fs.readFileSync(hooksFile, 'utf8') !== hooks) {
      fs.writeFileSync(hooksFile, hooks, { encoding: 'utf8', mode: 0o600 });
    }
  }

  try {
    install();
  } catch {
    return null;
  }
  // Until the socket is there, and after it is gone, every tool call is denied.
  const ready = new Promise((resolve) => {
    server.once('listening', () => { listening = true; resolve(); });
    server.on('error', resolve);
    server.listen(path.join(hookDir, SOCKET_FILE));
  });

  return {
    ready,
    close: () => { server.close(); server.closeAllConnections(); },

    completeInitializeResult(result) {
      if (!listening || !isObject(result) || !versionAtLeast(result.agentInfo?.version, PERMISSION_GATE_MIN_VERSION)) return result;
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
      if (turn.scope === RESTRICTED_SCOPE) {
        try {
          install();
        } catch {
          return UNPROTECTED_MESSAGE;
        }
      }
      tracker.startTurn(params.sessionId, turn);
      return null;
    },

    /** agy's message as Cindy should get it, or null when agy ran a restricted turn without the hooks. */
    agentMessage(message) {
      const { params } = message;
      if (message.method === 'session/update') return tracker.unprotected(params?.sessionId, params?.update) ? null : message;
      if (message.method !== 'session/request_permission' || !isObject(params)) return message;
      const turn = tracker.turnOf(params.sessionId, params.toolCall?.toolCallId);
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

module.exports = { PERMISSION_GATE_MIN_VERSION, UNPROTECTED_MESSAGE, createPermissionGate, createTurnTracker };
