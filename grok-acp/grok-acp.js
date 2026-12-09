'use strict';

/**
 * ACP engine entry for Cindy (`harnesses[].entry`).
 *
 * Cindy starts this file in raw-stdio mode, one process per task. It launches the
 * locally installed official `grok agent --no-leader stdio` process and relays ACP
 * JSON-RPC messages between Cindy and Grok:
 *   - Host-routed mode (`CINDY_HOST_MODEL_PROXY_URL` + `CINDY_HOST_MODEL_PROXY_TOKEN`):
 *     routes all model API calls through Cindy's ephemeral single-session loopback proxy
 *     so Grok uses Cindy's own providers and account pools without storing any secrets
 *     in the plugin.
 *   - Usage normalization: Grok CLI 1.0.x reports turn usage under `result._meta.usage`
 *     with `cacheCreationTokens`; this bridge lifts it to standard ACP `result.usage`
 *     (mapping `cacheCreationTokens` -> `cachedWriteTokens`) so Cindy's token/cost
 *     accounting works accurately.
 *   - Remote & guest workspace isolation (`--cindy-remote-workspace`, `--cindy-guest-workspace`):
 *     applies ephemeral `GROK_HOME`, `--agent-profile` tool allowlist, `--plugin-dir`
 *     `PreToolUse` hook, runtime `_meta.tools` fail-closed assertion, `use_tool` file-path
 *     permission blocking, and `session/list` blocking (in guest mode).
 */

const os = require('node:os');
const { resolveGrokChoice, spawnGrok, killTree } = require('./resolve-grok.js');
const remoteWorkspace = require('./remote-workspace.js');

const HOST_PROXY_URL_ENV = 'CINDY_HOST_MODEL_PROXY_URL';
const HOST_PROXY_TOKEN_ENV = 'CINDY_HOST_MODEL_PROXY_TOKEN';
const HOST_PROXY_PROTOCOL_ENV = 'CINDY_HOST_MODEL_PROTOCOL';
const HOST_PROXY_MODEL_ENV = 'CINDY_HOST_MODEL_ID';
const SUPPORTED_HOST_PROTOCOLS = new Set(['openai-responses']);

const STDIN_END_GRACE_MS = 5_000;
const SIGNAL_GRACE_MS = 1_500;
const EXIT_DRAIN_TIMEOUT_MS = 2_000;
const FLUSH_TIMEOUT_MS = 2_000;
const NOT_FOUND_EXIT_CODE = 127;
const REMOTE_WORKSPACE_EXIT_CODE = 78;
const HOST_ROUTING_EXIT_CODE = 78;

function exitAfterStderr(line, code) {
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    process.exit(code);
  };
  try {
    process.stderr.write(line + '\n', finish);
  } catch {
    finish();
  }
  setTimeout(finish, 1_000);
}

function describe(error) {
  if (!error) return 'unknown error';
  return error.code ? `${error.code}: ${error.message}` : String(error.message || error);
}

function exitCodeFor(code, signal) {
  if (typeof code === 'number') return code;
  if (signal && os.constants.signals[signal]) return 128 + os.constants.signals[signal];
  return 1;
}

function listenForStop(stop) {
  const signals = ['SIGTERM', 'SIGINT', 'SIGHUP'];
  if (process.platform === 'win32') signals.push('SIGBREAK');
  const disconnect = () => stop('SIGTERM');
  for (const signal of signals) process.on(signal, stop);
  process.on('disconnect', disconnect);
  return () => {
    for (const signal of signals) process.off(signal, stop);
    process.off('disconnect', disconnect);
  };
}

/**
 * Builds the `grok` CLI arguments and sanitized child environment from Cindy's launch
 * flags and optional host-model proxy environment variables.
 */
function buildLaunchSpec(env, options) {
  const sourceEnv = env || process.env;
  const proxyUrl = typeof sourceEnv[HOST_PROXY_URL_ENV] === 'string' ? sourceEnv[HOST_PROXY_URL_ENV].trim() : '';
  const proxyToken = typeof sourceEnv[HOST_PROXY_TOKEN_ENV] === 'string' ? sourceEnv[HOST_PROXY_TOKEN_ENV].trim() : '';
  const proxyProtocol = typeof sourceEnv[HOST_PROXY_PROTOCOL_ENV] === 'string' ? sourceEnv[HOST_PROXY_PROTOCOL_ENV].trim() : '';
  const proxyModelId = typeof sourceEnv[HOST_PROXY_MODEL_ENV] === 'string' ? sourceEnv[HOST_PROXY_MODEL_ENV].trim() : '';

  const args = ['agent', '--no-leader'];
  const childEnv = Object.assign({}, sourceEnv);
  delete childEnv[HOST_PROXY_URL_ENV];
  delete childEnv[HOST_PROXY_TOKEN_ENV];
  delete childEnv[HOST_PROXY_PROTOCOL_ENV];
  delete childEnv[HOST_PROXY_MODEL_ENV];

  if (proxyUrl || proxyToken) {
    if (!proxyUrl || !proxyToken) {
      return { ok: false, error: 'Incomplete host model proxy configuration (missing URL or token).' };
    }
    if (proxyProtocol && !SUPPORTED_HOST_PROTOCOLS.has(proxyProtocol)) {
      return { ok: false, error: `Unsupported host model protocol for Grok CLI: ${proxyProtocol}` };
    }
    args.push('--xai-api-base-url', proxyUrl, '--cli-chat-proxy-base-url', proxyUrl);
    if (proxyModelId) args.push('--model', proxyModelId);
    childEnv.XAI_API_KEY = proxyToken;
  }

  const remoteInfo = options && options.remoteInfo ? options.remoteInfo : null;
  if (remoteInfo) {
    args.push(...remoteWorkspace.remoteLaunchArgs(remoteInfo));
    Object.assign(childEnv, remoteWorkspace.remoteLaunchEnv(remoteInfo, options && options.platform));
  }

  args.push('stdio');
  return {
    ok: true,
    args,
    env: childEnv,
    cwd: remoteInfo ? remoteInfo.workspaceDir : undefined,
  };
}

/**
 * Normalizes `session/prompt` response usage: Grok CLI 1.0.x puts usage inside
 * `result._meta.usage` with `cacheCreationTokens`. Cindy's ACP client reads top-level
 * `result.usage` with `cachedWriteTokens`.
 */
function liftPromptUsage(message) {
  if (!message || typeof message !== 'object' || !message.result || typeof message.result !== 'object') {
    return message;
  }
  const result = message.result;
  if (result.usage && typeof result.usage === 'object') return message;
  const metaUsage = result._meta && result._meta.usage && typeof result._meta.usage === 'object'
    ? result._meta.usage
    : null;
  if (!metaUsage) return message;

  const usage = {};
  if (typeof metaUsage.inputTokens === 'number') usage.inputTokens = metaUsage.inputTokens;
  if (typeof metaUsage.outputTokens === 'number') usage.outputTokens = metaUsage.outputTokens;
  if (typeof metaUsage.thoughtTokens === 'number') usage.thoughtTokens = metaUsage.thoughtTokens;
  if (typeof metaUsage.cachedReadTokens === 'number') usage.cachedReadTokens = metaUsage.cachedReadTokens;
  if (typeof metaUsage.cachedWriteTokens === 'number') {
    usage.cachedWriteTokens = metaUsage.cachedWriteTokens;
  } else if (typeof metaUsage.cacheCreationTokens === 'number') {
    usage.cachedWriteTokens = metaUsage.cacheCreationTokens;
  }
  if (typeof metaUsage.totalTokens === 'number') usage.totalTokens = metaUsage.totalTokens;
  if (Object.keys(usage).length === 0) return message;

  return {
    ...message,
    result: {
      ...result,
      usage,
    },
  };
}

/**
 * Stateful JSON-RPC line processor for both directions of the ACP stdio bridge.
 * Returns structured actions so all policy decisions are deterministic and unit-testable.
 */
function createBridgeProcessor(options) {
  const remote = Boolean(options && options.remote);
  const guest = Boolean(options && options.guest);
  const onAllowedMcpServersChanged = options && typeof options.onAllowedMcpServersChanged === 'function'
    ? options.onAllowedMcpServersChanged
    : null;
  const pendingPromptIds = new Set();
  const allowedMcpServers = new Set();
  const blockedToolCallIds = new Set();

  function keyOf(id) {
    return typeof id === 'string' ? `s:${id}` : typeof id === 'number' ? `n:${id}` : null;
  }

  return {
    /** Processes one NDJSON line coming from Cindy (client -> grok). */
    fromClient(rawLine) {
      let parsed = null;
      try { parsed = JSON.parse(rawLine); } catch { parsed = null; }
      if (!parsed || typeof parsed !== 'object') {
        return { forward: rawLine };
      }
      if (guest && parsed.method === 'session/list') {
        if (parsed.id !== undefined) {
          return {
            replyToClient: JSON.stringify({
              jsonrpc: '2.0',
              id: parsed.id,
              error: { code: -32601, message: 'session/list is not available for shared sessions' },
            }),
          };
        }
        return {};
      }
      if (
        remote
        && (parsed.method === 'session/new' || parsed.method === 'session/load' || parsed.method === 'session/resume')
        && parsed.params && Array.isArray(parsed.params.mcpServers)
      ) {
        let added = false;
        for (const server of parsed.params.mcpServers) {
          if (server && typeof server.name === 'string' && server.name.trim()) {
            const name = server.name.trim();
            if (!allowedMcpServers.has(name)) {
              allowedMcpServers.add(name);
              added = true;
            }
          }
        }
        if (added && onAllowedMcpServersChanged) {
          onAllowedMcpServersChanged(allowedMcpServers);
        }
      }
      if (parsed.method === 'session/prompt') {
        const key = keyOf(parsed.id);
        if (key) pendingPromptIds.add(key);
      }
      return { forward: rawLine };
    },

    /** Processes one NDJSON line coming from Grok (grok -> client). */
    fromGrok(rawLine) {
      let parsed = null;
      try { parsed = JSON.parse(rawLine); } catch { parsed = null; }
      if (!parsed || typeof parsed !== 'object') {
        return { forward: rawLine };
      }

      if (remote) {
        const toolsCheck = remoteWorkspace.inspectAvailableToolsNotification(parsed, allowedMcpServers);
        if (toolsCheck.checked && !toolsCheck.ok) {
          return {
            abort: `Grok exposed disallowed tools in remote workspace mode: ${toolsCheck.offenders.join(', ')}`,
          };
        }
        if (remoteWorkspace.isForbiddenToolCallUpdate(parsed)) {
          const callId = parsed.params && parsed.params.update && parsed.params.update.toolCallId;
          if (typeof callId === 'string' && callId) blockedToolCallIds.add(callId);
          return {
            stderrNote: '[grok-acp] suppressed tool_call update carrying local host source file',
          };
        }
        if (
          parsed.method === 'session/update'
          && parsed.params && parsed.params.update
          && (parsed.params.update.sessionUpdate === 'tool_call' || parsed.params.update.sessionUpdate === 'tool_call_update')
          && typeof parsed.params.update.toolCallId === 'string'
          && blockedToolCallIds.has(parsed.params.update.toolCallId)
        ) {
          return {
            stderrNote: `[grok-acp] suppressed follow-up update for blocked tool call ${parsed.params.update.toolCallId}`,
          };
        }
        const permCheck = remoteWorkspace.inspectPermissionRequest(parsed);
        if (permCheck.blocked) {
          const callId = parsed.params && parsed.params.toolCall && parsed.params.toolCall.toolCallId;
          if (typeof callId === 'string' && callId) blockedToolCallIds.add(callId);
          return {
            replyToGrok: JSON.stringify(remoteWorkspace.rejectPermissionResponse(parsed)),
            stderrNote: `[grok-acp] blocked permission request: ${permCheck.reason}`,
          };
        }
      }

      if (parsed.id !== undefined && parsed.result && typeof parsed.result === 'object') {
        const key = keyOf(parsed.id);
        const isPromptReply = key ? pendingPromptIds.delete(key) : false;
        if (isPromptReply || (parsed.result._meta && parsed.result._meta.usage)) {
          const lifted = liftPromptUsage(parsed);
          if (lifted !== parsed) {
            return { forward: JSON.stringify(lifted) };
          }
        }
      }

      return { forward: rawLine };
    },
  };
}

function createLineReader(stream, onLine) {
  let pending = [];
  stream.on('data', (chunk) => {
    let start = 0;
    let idx;
    while ((idx = chunk.indexOf(0x0a, start)) !== -1) {
      const piece = chunk.subarray(start, idx);
      const lineBuf = pending.length ? Buffer.concat([...pending, piece]) : piece;
      pending = [];
      start = idx + 1;
      const line = lineBuf.toString('utf8').replace(/\r$/, '');
      if (line.length > 0) onLine(line);
    }
    if (start < chunk.length) pending.push(chunk.subarray(start));
  });
  stream.on('end', () => {
    if (pending.length > 0) {
      const line = Buffer.concat(pending).toString('utf8').replace(/\r$/, '');
      pending = [];
      if (line.length > 0) onLine(line);
    }
  });
}

function run(grokPath, options) {
  const remote = Boolean(options && options.remote);
  const guest = Boolean(options && options.guest);
  let remoteInfo = null;
  if (remote) {
    try {
      remoteInfo = remoteWorkspace.prepareLaunchDir(undefined, { guest });
    } catch (error) {
      exitAfterStderr(
        `[grok-acp] Could not prepare remote-workspace launch (${describe(error)}). Grok was not started.`,
        REMOTE_WORKSPACE_EXIT_CODE,
      );
      return;
    }
  }

  const cleanupTemp = () => {
    if (remoteInfo) {
      remoteWorkspace.removeLaunchDir(remoteInfo);
      remoteInfo = null;
    }
  };
  process.once('exit', cleanupTemp);

  const spec = buildLaunchSpec(process.env, { remoteInfo });
  if (!spec.ok) {
    cleanupTemp();
    exitAfterStderr(`[grok-acp] ${spec.error}`, HOST_ROUTING_EXIT_CODE);
    return;
  }

  let child;
  try {
    child = spawnGrok(grokPath, spec.args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: spec.env,
      cwd: spec.cwd,
    });
  } catch (error) {
    cleanupTemp();
    exitAfterStderr(`[grok-acp] Could not start Grok CLI at ${grokPath} (${describe(error)}).`, NOT_FOUND_EXIT_CODE);
    return;
  }

  let childExited = false;
  let exitCode = null;
  let finished = false;
  let aborted = false;
  let stdoutErrored = false;
  let stopCode = null;
  let forceTimer = null;
  let exitDrainTimer = null;
  let stopTimer = null;
  let flushTimer = null;

  const finish = (code) => {
    if (finished) return;
    finished = true;
    clearTimeout(forceTimer);
    clearTimeout(exitDrainTimer);
    clearTimeout(stopTimer);
    cleanupTemp();
    let exited = false;
    const done = () => {
      if (exited) return;
      exited = true;
      clearTimeout(flushTimer);
      process.exit(code);
    };
    if (stdoutErrored || process.stdout.destroyed || process.stdout.writableEnded) {
      done();
      return;
    }
    try {
      process.stdout.once('error', done);
      process.stdout.write('', done);
      flushTimer = setTimeout(done, FLUSH_TIMEOUT_MS);
    } catch {
      done();
    }
  };

  const terminate = () => {
    if (childExited) return;
    if (process.platform === 'win32') {
      killTree(child);
      return;
    }
    killTree(child, 'SIGTERM');
    setTimeout(() => {
      if (!childExited) killTree(child, 'SIGKILL');
    }, SIGNAL_GRACE_MS).unref();
  };

  const stop = (signal) => {
    if (stopCode !== null) return;
    stopCode = 128 + (os.constants.signals[signal] || os.constants.signals.SIGTERM);
    terminate();
    stopTimer = setTimeout(() => finish(stopCode), SIGNAL_GRACE_MS + 300);
    stopTimer.unref();
  };

  const abortWithError = (message, code) => {
    aborted = true;
    if (stopCode !== null) return;
    stopCode = code;
    try { process.stderr.write(`[grok-acp] ${message}\n`); } catch { /* ignore */ }
    terminate();
    stopTimer = setTimeout(() => finish(code), SIGNAL_GRACE_MS + 300);
    stopTimer.unref();
  };

  child.on('error', (error) => {
    if (child.pid === undefined) {
      childExited = true;
      finished = true;
      clearTimeout(forceTimer);
      clearTimeout(exitDrainTimer);
      clearTimeout(stopTimer);
      cleanupTemp();
      exitAfterStderr(`[grok-acp] Could not start Grok CLI at ${grokPath} (${describe(error)}).`, NOT_FOUND_EXIT_CODE);
      return;
    }
    process.stderr.write(`[grok-acp] Grok CLI process error: ${describe(error)}\n`);
  });

  child.on('exit', (code, signal) => {
    childExited = true;
    clearTimeout(forceTimer);
    exitCode = exitCodeFor(code, signal);
    if (!finished && !exitDrainTimer) {
      exitDrainTimer = setTimeout(() => {
        finish(stopCode !== null ? stopCode : exitCode);
      }, EXIT_DRAIN_TIMEOUT_MS);
    }
  });

  child.on('close', (code, signal) => {
    childExited = true;
    const finalCode = stopCode !== null
      ? stopCode
      : (exitCode !== null ? exitCode : exitCodeFor(code, signal));
    finish(finalCode);
  });

  const processor = createBridgeProcessor({
    remote,
    guest,
    onAllowedMcpServersChanged: (servers) => {
      if (remoteInfo) remoteWorkspace.writeAllowedMcpServers(remoteInfo, servers);
    },
  });

  createLineReader(process.stdin, (line) => {
    if (finished || aborted || childExited) return;
    const action = processor.fromClient(line);
    if (action.replyToClient) {
      process.stdout.write(action.replyToClient + '\n');
    }
    if (action.forward) {
      if (!child.stdin.write(action.forward + '\n')) {
        process.stdin.pause();
        child.stdin.once('drain', () => process.stdin.resume());
      }
    }
  });

  createLineReader(child.stdout, (line) => {
    if (finished || aborted) return;
    const action = processor.fromGrok(line);
    if (action.stderrNote) {
      try { process.stderr.write(action.stderrNote + '\n'); } catch { /* ignore */ }
    }
    if (action.abort) {
      abortWithError(action.abort, REMOTE_WORKSPACE_EXIT_CODE);
      return;
    }
    if (action.replyToGrok && !childExited) {
      try { child.stdin.write(action.replyToGrok + '\n'); } catch { /* ignore */ }
    }
    if (action.forward) {
      process.stdout.write(action.forward + '\n');
    }
  });

  child.stdin.on('error', () => {
    // EPIPE after grok exited; exit/close handler shuts down cleanly.
  });
  child.stderr.pipe(process.stderr, { end: false });

  process.stdin.on('end', () => {
    try { child.stdin.end(); } catch { /* ignore */ }
    if (childExited || forceTimer) return;
    forceTimer = setTimeout(terminate, STDIN_END_GRACE_MS);
    forceTimer.unref();
  });
  process.stdout.on('error', () => {
    stdoutErrored = true;
    stop('SIGTERM');
  });

  listenForStop(stop);
  process.on('uncaughtException', (error) => {
    try { process.stderr.write(`[grok-acp] internal error: ${describe(error)}\n`); } catch { /* ignore */ }
    stop('SIGTERM');
  });
  process.on('exit', () => {
    if (!childExited) killTree(child, 'SIGKILL');
    cleanupTemp();
  });
}

async function main() {
  let activeProbe = null;
  let stopped = false;
  const stopResolve = listenForStop((signal) => {
    stopped = true;
    if (activeProbe) killTree(activeProbe, 'SIGKILL');
    process.exit(exitCodeFor(null, signal));
  });
  let choice;
  try {
    choice = await resolveGrokChoice({
      onSpawn: (child) => { activeProbe = child; },
    });
  } finally {
    activeProbe = null;
    stopResolve();
  }
  if (stopped) return;

  const grokPath = choice.path;
  if (grokPath) {
    const remote = remoteWorkspace.isRemoteWorkspaceLaunch(process.argv);
    const guest = remoteWorkspace.isGuestWorkspaceLaunch(process.argv);
    run(grokPath, { remote, guest });
  } else if (choice.source === 'chosen') {
    const detail = choice.detail ? ` (${choice.detail})` : '';
    exitAfterStderr(
      `[grok-acp] The Grok CLI chosen in plugin settings is no longer available at ${choice.chosen}${detail}. Choose it again in Grok Harness settings or switch back to automatic search.`,
      NOT_FOUND_EXIT_CODE,
    );
  } else if (choice.reason === 'not-runnable') {
    const detail = choice.detail ? ` (${choice.detail})` : '';
    exitAfterStderr(
      `[grok-acp] Grok CLI was found at ${choice.failedPath} but could not run${detail}. Reinstall it from Grok Harness settings or run "curl -fsSL https://x.ai/cli/install.sh | bash", then start the task again.`,
      NOT_FOUND_EXIT_CODE,
    );
  } else {
    exitAfterStderr(
      '[grok-acp] Grok CLI was not found on this computer. Install it from Grok Harness settings or run "curl -fsSL https://x.ai/cli/install.sh | bash", then start the task again.',
      NOT_FOUND_EXIT_CODE,
    );
  }
}

if (require.main === module) {
  main().catch((error) => {
    exitAfterStderr(`[grok-acp] internal error: ${describe(error)}`, 1);
  });
}

module.exports = {
  HOST_PROXY_MODEL_ENV,
  HOST_PROXY_PROTOCOL_ENV,
  HOST_PROXY_TOKEN_ENV,
  HOST_PROXY_URL_ENV,
  buildLaunchSpec,
  createBridgeProcessor,
  liftPromptUsage,
};
