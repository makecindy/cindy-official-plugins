'use strict';

/**
 * Independent ACP stdio relay for `kimi acp` (v0.3.1).
 *
 * Fixes:
 *  - Per-(sessionId, toolCallId) verified tool call cache: always validates
 *    explicit tool names, rejects orphaned unknown `tool_call_update`, releases
 *    entries on terminal status / session close / delete, and fills verified
 *    `rawInput` onto `session/request_permission` (cancels if args are missing
 *    or conflict with earlier frames).
 *  - Separates `overloaded` (429/rate limit/busy) from `usage-limit` (quota exhausted).
 *  - Adds child stdin backpressure (`pause`/`drain`) and 16 MiB line buffer caps.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  resolveKimiChoice,
  probeVersion,
  kimiHomeDir,
  isAbsoluteLocalPath,
  spawnKimi,
  killTree,
  redactText,
} = require('./resolve-kimi.cjs');
const { applyConfiguredEnv } = require('./env-store.cjs');
const {
  HOST_ROUTING_EXIT_CODE,
  HostRoutingError,
  parseHostModelRouteEnv,
  buildHostRoutingToml,
  projectConfigOptionsForHostModel,
  isDisallowedHostModelSwitch,
} = require('./host-routing.cjs');
const {
  REMOTE_WORKSPACE_MIN_VERSION,
  versionAtLeast,
  parseMcpToolName,
  extractToolArgs,
  canonicalArgsKey,
  normalizeMcpPresentation,
  createIsolatedWorkspace,
} = require('./remote-workspace.cjs');

const NOT_FOUND_EXIT_CODE = 127;
const STDIN_END_GRACE_MS = 2000;
const SIGNAL_GRACE_MS = 1500;
const FLUSH_TIMEOUT_MS = 2500;
const MAX_LINE_BYTES = 16 * 1024 * 1024;
const TERMINAL_STATUSES = new Set(['completed', 'failed', 'cancelled']);
const TAG = '[kimi-code-bridge acp] ';

function parseLaunchArgs(argv) {
  let accountDir = '';
  let remoteWorkspace = false;
  let guestWorkspace = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--cindy-remote-workspace') {
      remoteWorkspace = true;
    } else if (arg === '--cindy-guest-workspace') {
      guestWorkspace = true;
      remoteWorkspace = true;
    } else if (arg === '--cindy-account-dir') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        return { error: 'Missing path argument after --cindy-account-dir.' };
      }
      accountDir = next;
      i += 1;
    }
  }
  return { accountDir, remoteWorkspace, guestWorkspace };
}

function exitAfterStderr(message, code) {
  const text = `${TAG}${redactText(message, 400)}\n`;
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    process.exit(code);
  };
  try {
    process.stderr.write(text, finish);
  } catch {
    finish();
  }
  setTimeout(finish, 1000).unref?.();
}

function describe(error) {
  if (!error) return 'unknown error';
  const raw = error.code ? `${error.code}: ${error.message}` : String(error.message || error);
  return redactText(raw, 300);
}

function exitCodeFor(code, signal) {
  if (typeof code === 'number') return code;
  if (signal && os.constants.signals[signal]) return 128 + os.constants.signals[signal];
  return 1;
}

function parseJsonRpcLine(buf) {
  let start = 0;
  while (start < buf.length && (buf[start] === 0x20 || buf[start] === 0x09 || buf[start] === 0x0d || buf[start] === 0x0a)) {
    start += 1;
  }
  if (start >= buf.length || buf[start] !== 0x7b) return null;
  let parsed;
  try {
    parsed = JSON.parse(buf.toString('utf8'));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  if (parsed.jsonrpc !== '2.0') return null;
  const hasMethod = typeof parsed.method === 'string' && parsed.method.length > 0;
  const hasResult = Object.prototype.hasOwnProperty.call(parsed, 'result');
  const hasError = Object.prototype.hasOwnProperty.call(parsed, 'error');
  const hasValidId =
    Object.prototype.hasOwnProperty.call(parsed, 'id') &&
    (typeof parsed.id === 'string' ||
      (typeof parsed.id === 'number' && Number.isFinite(parsed.id)) ||
      parsed.id === null);
  if (hasMethod) return (!hasResult && !hasError) ? parsed : null;
  return (hasValidId && (hasResult !== hasError)) ? parsed : null;
}

function classifyCindyError(msg, reqMethod) {
  if (!msg || !msg.error || typeof msg.error !== 'object') return msg;
  const isSessionOp =
    reqMethod === 'session/new' ||
    reqMethod === 'session/load' ||
    reqMethod === 'session/resume' ||
    reqMethod === 'session/prompt';
  if (!isSessionOp) return msg;
  const code = msg.error.code;
  const text = String(msg.error.message || '');
  let kind = null;
  if (code === -32000 || /authentication required|unauthorized|not signed in/i.test(text)) {
    kind = 'auth-required';
  } else if (/quota.?exhaust|insufficient.?(?:quota|balance|credit)|usage.?limit|limit.?reached/i.test(text)) {
    kind = 'usage-limit';
  } else if (/\b429\b|rate.?limit|overloaded|too many requests|service busy|temporarily unavailable/i.test(text)) {
    kind = 'overloaded';
  } else if (reqMethod === 'session/new' || reqMethod === 'session/prompt') {
    if (/econnrefused|enotfound|etimedout|network|proxy/i.test(text)) {
      kind = 'network-error';
    }
  }
  if (!kind) return msg;
  const existingData = msg.error.data && typeof msg.error.data === 'object' ? msg.error.data : {};
  const existingMeta = existingData._meta && typeof existingData._meta === 'object' ? existingData._meta : {};
  if (existingMeta.cindy && typeof existingMeta.cindy === 'object') return msg;
  return {
    ...msg,
    error: {
      ...msg.error,
      data: {
        ...existingData,
        _meta: {
          ...existingMeta,
          cindy: { kind },
        },
      },
    },
  };
}

function createHostOnlyHome(hostRoute) {
  const isoHome = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-kimi-hostroute-'));
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    try { fs.rmSync(isoHome, { recursive: true, force: true }); } catch { /* ignore */ }
  };
  try {
    fs.writeFileSync(path.join(isoHome, 'config.toml'), buildHostRoutingToml(hostRoute), { encoding: 'utf8', mode: 0o600 });
    return {
      isoHome,
      envExtra: { KIMI_CODE_HOME: isoHome },
      cleanup,
    };
  } catch (err) {
    cleanup();
    throw err;
  }
}

function run(cliPath, launchOpts, hostRoute) {

  let accountHome = '';
  if (launchOpts.accountDir) {
    if (!isAbsoluteLocalPath(launchOpts.accountDir)) {
      exitAfterStderr('Invalid --cindy-account-dir path; refusing to fall back to default Kimi login.', 1);
      return;
    }
    accountHome = path.resolve(launchOpts.accountDir);
    try {
      fs.mkdirSync(accountHome, { recursive: true, mode: 0o700 });
      const st = fs.statSync(accountHome);
      if (!st.isDirectory()) {
        exitAfterStderr('Configured --cindy-account-dir is not a directory.', 1);
        return;
      }
    } catch (err) {
      exitAfterStderr(`Cannot access --cindy-account-dir (${describe(err)}).`, 1);
      return;
    }
  }

  let workspace = null;
  let hostOnlyHome = null;
  if (launchOpts.remoteWorkspace) {
    const ver = probeVersion(cliPath);
    if (!ver.ok || !versionAtLeast(ver.version, REMOTE_WORKSPACE_MIN_VERSION)) {
      exitAfterStderr(
        `Remote/guest workspace requires Kimi Code CLI >= 2.11.0 (found: ${ver.version || 'unknown'}). Refusing to start with built-in tools enabled.`,
        1,
      );
      return;
    }
    const sourceHome = accountHome || kimiHomeDir(process.env);
    try {
      workspace = createIsolatedWorkspace({
        sourceHome,
        hostRoute,
        guest: launchOpts.guestWorkspace,
      });
    } catch (err) {
      exitAfterStderr(`Failed to prepare isolated remote workspace (${describe(err)}).`, 1);
      return;
    }
  } else if (hostRoute) {
    try {
      hostOnlyHome = createHostOnlyHome(hostRoute);
    } catch (err) {
      exitAfterStderr(`Failed to prepare host-routed profile (${describe(err)}).`, HOST_ROUTING_EXIT_CODE);
      return;
    }
  }

  const cleanupTempHomes = () => {
    if (workspace) workspace.cleanup();
    if (hostOnlyHome) hostOnlyHome.cleanup();
  };

  const childEnv = applyConfiguredEnv(process.env);
  if (accountHome && !workspace && !hostOnlyHome) {
    childEnv.KIMI_CODE_HOME = accountHome;
  }
  if (workspace) Object.assign(childEnv, workspace.envExtra);
  if (hostOnlyHome) Object.assign(childEnv, hostOnlyHome.envExtra);

  const detachedGroup = process.platform !== 'win32';
  let child;
  try {
    child = spawnKimi(cliPath, ['acp'], {
      cwd: workspace ? workspace.emptyCwd : undefined,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: childEnv,
      detached: detachedGroup,
    });
  } catch (error) {
    cleanupTempHomes();
    exitAfterStderr(`Could not start Kimi Code CLI at ${cliPath} (${describe(error)}).`, NOT_FOUND_EXIT_CODE);
    return;
  }

  let childExited = false;
  let finished = false;
  let stopCode = null;
  let forceTimer = null;
  let flushTimer = null;
  let pendingWrites = 0;
  let stdoutEnded = false;
  let awaitingExitCode = null;

  const clientRequests = new Map();
  // Keyed strictly by `${sessionId}\0${toolCallId}` to prevent cross-session state reuse.
  const trackedCalls = new Map();

  const clearSessionCalls = (sessionId) => {
    if (!sessionId) return;
    const prefix = `${sessionId}\0`;
    for (const k of trackedCalls.keys()) {
      if (k.startsWith(prefix)) trackedCalls.delete(k);
    }
  };

  const clearTimers = () => {
    if (forceTimer) { clearTimeout(forceTimer); forceTimer = null; }
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
  };

  const finish = (code) => {
    if (finished) return;
    finished = true;
    clearTimers();
    cleanupTempHomes();
    process.exit(code);
  };

  const maybeFinishAfterFlush = () => {
    if (awaitingExitCode === null) return;
    if (stdoutEnded && pendingWrites === 0) {
      finish(awaitingExitCode);
    }
  };

  const finishOnFlushTimeout = () => {
    if (pendingWrites > 0 || !stdoutEnded) {
      try {
        process.stderr.write(`${TAG}stdout flush timeout with pendingWrites=${pendingWrites} stdoutEnded=${stdoutEnded}\n`);
      } catch { /* ignore */ }
      finish(awaitingExitCode || 1);
      return;
    }
    finish(awaitingExitCode === null ? 0 : awaitingExitCode);
  };

  const scheduleFlushFinish = (code) => {
    awaitingExitCode = code;
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = setTimeout(finishOnFlushTimeout, FLUSH_TIMEOUT_MS);
    flushTimer.unref?.();
    maybeFinishAfterFlush();
  };

  const writeStdoutObj = (obj) => writeStdoutLine(Buffer.from(JSON.stringify(obj) + '\n', 'utf8'));

  const writeStdoutLine = (lineBuf) => {
    const out = lineBuf[lineBuf.length - 1] === 0x0a ? lineBuf : Buffer.concat([lineBuf, Buffer.from('\n')]);
    pendingWrites += 1;
    let drained = false;
    const doneWrite = () => {
      pendingWrites = Math.max(0, pendingWrites - 1);
      maybeFinishAfterFlush();
    };
    try {
      const ok = process.stdout.write(out, doneWrite);
      if (!ok && !drained) {
        drained = true;
        child.stdout.pause();
        process.stdout.once('drain', () => child.stdout.resume());
      }
    } catch {
      doneWrite();
    }
  };

  const writeChildLine = (lineBuf) => {
    if (childExited) return;
    const out = lineBuf[lineBuf.length - 1] === 0x0a ? lineBuf : Buffer.concat([lineBuf, Buffer.from('\n')]);
    try {
      const ok = child.stdin.write(out);
      if (!ok) {
        process.stdin.pause();
        child.stdin.once('drain', () => process.stdin.resume());
      }
    } catch { /* ignore EPIPE */ }
  };

  const terminate = (force) => {
    if (childExited) return;
    try { child.stdin.end(); } catch { /* ignore */ }
    killTree(child, { force, detachedGroup });
  };

  const stop = (signal) => {
    if (stopCode !== null) return;
    stopCode = exitCodeFor(null, typeof signal === 'string' ? signal : 'SIGTERM');
    if (childExited) {
      scheduleFlushFinish(stopCode);
      return;
    }
    terminate(process.platform === 'win32');
    if (forceTimer) clearTimeout(forceTimer);
    forceTimer = setTimeout(() => {
      if (!childExited) terminate(true);
      scheduleFlushFinish(stopCode);
    }, SIGNAL_GRACE_MS);
    forceTimer.unref?.();
  };

  const cancelPermissionRequest = (agentPermId, reason) => {
    try {
      process.stderr.write(`${TAG}Cancelled permission request: ${redactText(reason, 160)}\n`);
    } catch { /* ignore */ }
    if (agentPermId !== undefined && agentPermId !== null && !childExited) {
      writeChildLine(Buffer.from(JSON.stringify({
        jsonrpc: '2.0',
        id: agentPermId,
        result: { outcome: { outcome: 'cancelled' } },
      }) + '\n', 'utf8'));
    }
  };

  const handleViolation = (toolName, agentPermId) => {
    try {
      process.stderr.write(`${TAG}Blocked disallowed tool in remote/guest workspace: ${redactText(toolName, 120)}\n`);
    } catch { /* ignore */ }
    if (agentPermId !== undefined && agentPermId !== null && !childExited) {
      cancelPermissionRequest(agentPermId, `disallowed tool ${toolName}`);
    }
    stop('SIGTERM');
  };

  const needsTransform = Boolean(workspace || hostRoute);

  const handleServerMessage = (msg, rawLineBuf) => {
    const isResponse = msg.id !== undefined && !msg.method;
    let reqMethod = null;
    if (isResponse) {
      const key = `${typeof msg.id}:${String(msg.id)}`;
      reqMethod = clientRequests.get(key) || null;
      clientRequests.delete(key);
    }

    let out = classifyCindyError(msg, reqMethod);
    let mutated = out !== msg;

    if (hostRoute && isResponse && out.result && Array.isArray(out.result.configOptions) &&
        (reqMethod === 'session/new' || reqMethod === 'session/load' || reqMethod === 'session/resume' || reqMethod === 'session/set_config_option')) {
      out = {
        ...out,
        result: {
          ...out.result,
          configOptions: projectConfigOptionsForHostModel(out.result.configOptions, hostRoute),
        },
      };
      mutated = true;
    }

    if (workspace) {
      if (out.method === 'session/request_permission' && out.params && out.params.toolCall) {
        const sid = typeof out.params.sessionId === 'string' ? out.params.sessionId : '';
        const tc = out.params.toolCall;
        const callId = typeof tc.toolCallId === 'string' ? tc.toolCallId : '';
        const callKey = sid && callId ? `${sid}\0${callId}` : '';
        const tracked = callKey ? trackedCalls.get(callKey) : null;
        const candidate = (tc._meta && typeof tc._meta.toolName === 'string' ? tc._meta.toolName : '') || tc.title || tc.name || '';

        if (!sid || !callId) {
          cancelPermissionRequest(out.id, 'missing sessionId or toolCallId');
          return;
        }
        // Always verify explicit tool name, even if callId was previously seen.
        if (candidate) {
          if (!candidate.startsWith('mcp__')) {
            handleViolation(candidate, out.id);
            return;
          }
          const parsed = parseMcpToolName(candidate);
          if (!parsed || !workspace.allowedServers.has(parsed.server)) {
            handleViolation(candidate, out.id);
            return;
          }
          if (tracked && tracked.rawName !== candidate) {
            handleViolation(`${candidate} (mismatched prior tool ${tracked.rawName})`, out.id);
            return;
          }
        } else if (!tracked) {
          handleViolation('<untracked-permission>', out.id);
          return;
        }

        const effectiveName = candidate || tracked.rawName;
        // Never infer input args from permission prompt prose/content.
        const frameArgs = extractToolArgs(tc, { allowContent: false });
        const frameKey = canonicalArgsKey(frameArgs);
        if (frameArgs && tracked && tracked.argsKey && frameKey !== tracked.argsKey) {
          cancelPermissionRequest(out.id, `conflicting args for ${effectiveName}`);
          return;
        }
        const verifiedArgs = frameArgs || (tracked ? tracked.args : null);
        if (!verifiedArgs) {
          cancelPermissionRequest(out.id, `missing verifiable args for ${effectiveName}`);
          return;
        }
        const norm = normalizeMcpPresentation(
          candidate ? tc : { ...tc, title: effectiveName },
          workspace.allowedServers,
          verifiedArgs,
          { allowContent: false },
        );
        if (norm.violation) {
          handleViolation(norm.violation, out.id);
          return;
        }
        out = { ...out, params: { ...out.params, toolCall: norm.obj } };
        mutated = true;
      } else if (out.method === 'session/update' && out.params && out.params.update) {
        const sid = typeof out.params.sessionId === 'string' ? out.params.sessionId : '';
        const upd = out.params.update;
        if (upd.sessionUpdate === 'tool_call' || upd.sessionUpdate === 'tool_call_update') {
          const callId = typeof upd.toolCallId === 'string' ? upd.toolCallId : '';
          const callKey = sid && callId ? `${sid}\0${callId}` : '';
          const tracked = callKey ? trackedCalls.get(callKey) : null;
          const candidate = (upd._meta && typeof upd._meta.toolName === 'string' ? upd._meta.toolName : '') || upd.title || upd.name || '';
          const isTerminal = typeof upd.status === 'string' && TERMINAL_STATUSES.has(upd.status);
          // Only parse `content` JSON as input args on the initial pending `tool_call` frame.
          // Continuation/terminal updates carry tool output in `content` and must only check explicit `rawInput`.
          const allowContentArgs = upd.sessionUpdate === 'tool_call' && upd.status === 'pending';

          if (candidate) {
            if (!candidate.startsWith('mcp__')) {
              handleViolation(candidate, null);
              return;
            }
            const parsed = parseMcpToolName(candidate);
            if (!parsed || !workspace.allowedServers.has(parsed.server)) {
              handleViolation(candidate, null);
              return;
            }
            const frameArgs = extractToolArgs(upd, { allowContent: allowContentArgs });
            const frameKey = canonicalArgsKey(frameArgs);
            if (tracked && tracked.rawName !== candidate) {
              handleViolation(`${candidate} (mismatched prior tool ${tracked.rawName})`, null);
              return;
            }
            if (tracked && tracked.argsKey && frameKey && frameKey !== tracked.argsKey) {
              handleViolation(`${candidate} (conflicting args)`, null);
              return;
            }
            if (callKey && !isTerminal) {
              trackedCalls.set(callKey, {
                rawName: candidate,
                args: frameArgs || (tracked ? tracked.args : null),
                argsKey: frameKey || (tracked ? tracked.argsKey : null),
              });
            }
            const norm = normalizeMcpPresentation(
              upd,
              workspace.allowedServers,
              frameArgs || (tracked ? tracked.args : null),
              { allowContent: allowContentArgs },
            );
            if (norm.violation) {
              handleViolation(norm.violation, null);
              return;
            }
            out = { ...out, params: { ...out.params, update: norm.obj } };
            mutated = true;
          } else {
            // Only nameless continuation frames matching an existing (sessionId, toolCallId) record pass.
            if (!tracked) {
              handleViolation('<orphaned-tool-update>', null);
              return;
            }
            const frameArgs = extractToolArgs(upd, { allowContent: false });
            const frameKey = canonicalArgsKey(frameArgs);
            if (frameArgs && tracked.argsKey && frameKey !== tracked.argsKey) {
              handleViolation(`${tracked.rawName} (conflicting continuation args)`, null);
              return;
            }
            if (frameArgs && !tracked.argsKey && callKey && !isTerminal) {
              trackedCalls.set(callKey, { ...tracked, args: frameArgs, argsKey: frameKey });
            }
          }

          if (callKey && isTerminal) {
            trackedCalls.delete(callKey);
          }
        }
      }
    }

    if (mutated) {
      writeStdoutObj(out);
    } else {
      writeStdoutLine(rawLineBuf);
    }
  };

  let pending = [];
  let pendingBytes = 0;
  const handleStdoutLine = (lineBuf) => {
    if (!lineBuf.length) return;
    const trimmed = lineBuf.toString('utf8').trim();
    if (!trimmed) return;
    const parsed = parseJsonRpcLine(lineBuf);
    if (!parsed) {
      try { process.stderr.write(`${TAG}[startup] ${redactText(trimmed, 300)}\n`); } catch { /* ignore */ }
      return;
    }
    if (needsTransform || (parsed.id !== undefined && !parsed.method && parsed.error)) {
      handleServerMessage(parsed, lineBuf);
    } else {
      if (parsed.id !== undefined && !parsed.method) {
        clientRequests.delete(`${typeof parsed.id}:${String(parsed.id)}`);
      }
      writeStdoutLine(lineBuf);
    }
  };

  child.stdout.on('data', (chunk) => {
    let start = 0;
    let idx;
    while ((idx = chunk.indexOf(0x0a, start)) !== -1) {
      const piece = chunk.subarray(start, idx + 1);
      if (pendingBytes + piece.length > MAX_LINE_BYTES) {
        pending = [];
        pendingBytes = 0;
        try { process.stderr.write(`${TAG}stdout frame exceeded ${MAX_LINE_BYTES} bytes\n`); } catch { /* ignore */ }
        stop('SIGTERM');
        return;
      }
      const line = pending.length ? Buffer.concat([...pending, piece]) : piece;
      pending = [];
      pendingBytes = 0;
      start = idx + 1;
      handleStdoutLine(line);
    }
    if (start < chunk.length) {
      const tail = chunk.subarray(start);
      pendingBytes += tail.length;
      if (pendingBytes > MAX_LINE_BYTES) {
        pending = [];
        pendingBytes = 0;
        try { process.stderr.write(`${TAG}stdout partial line exceeded ${MAX_LINE_BYTES} bytes\n`); } catch { /* ignore */ }
        stop('SIGTERM');
        return;
      }
      pending.push(tail);
    }
  });

  child.stdout.on('end', () => {
    if (pending.length) {
      handleStdoutLine(Buffer.concat(pending));
      pending = [];
      pendingBytes = 0;
    }
    stdoutEnded = true;
    maybeFinishAfterFlush();
  });

  let errPending = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    errPending += chunk;
    let idx;
    while ((idx = errPending.indexOf('\n')) !== -1) {
      const line = errPending.slice(0, idx);
      errPending = errPending.slice(idx + 1);
      try { process.stderr.write(`${redactText(line, 1000)}\n`); } catch { /* ignore */ }
    }
    if (errPending.length > 2000) {
      try { process.stderr.write(`${redactText(errPending, 1000)}\n`); } catch { /* ignore */ }
      errPending = '';
    }
  });
  child.stderr.on('end', () => {
    if (errPending.trim()) {
      try { process.stderr.write(`${redactText(errPending, 1000)}\n`); } catch { /* ignore */ }
      errPending = '';
    }
  });

  let inPending = [];
  let inPendingBytes = 0;
  const handleStdinLine = (lineBuf) => {
    const parsed = parseJsonRpcLine(lineBuf);
    if (!parsed) {
      writeChildLine(lineBuf);
      return;
    }
    if (parsed.method && parsed.id !== undefined) {
      clientRequests.set(`${typeof parsed.id}:${String(parsed.id)}`, parsed.method);
    }
    if ((parsed.method === 'session/close' || parsed.method === 'session/delete') && parsed.params && typeof parsed.params.sessionId === 'string') {
      clearSessionCalls(parsed.params.sessionId);
    }
    if (hostRoute && isDisallowedHostModelSwitch(parsed, hostRoute)) {
      writeStdoutObj({
        jsonrpc: '2.0',
        id: parsed.id,
        error: { code: -32602, message: 'Cannot switch away from the Cindy host-routed model in this session.' },
      });
      clientRequests.delete(`${typeof parsed.id}:${String(parsed.id)}`);
      return;
    }
    if (workspace && (parsed.method === 'session/new' || parsed.method === 'session/load' || parsed.method === 'session/resume')) {
      try {
        workspace.setAllowedServers(parsed.params && parsed.params.mcpServers);
      } catch (err) {
        if (parsed.id !== undefined) {
          writeStdoutObj({
            jsonrpc: '2.0',
            id: parsed.id,
            error: { code: -32603, message: `Failed to lock remote MCP allowlist: ${describe(err)}` },
          });
          clientRequests.delete(`${typeof parsed.id}:${String(parsed.id)}`);
        }
        return;
      }
    }
    writeChildLine(lineBuf);
  };

  process.stdin.on('data', (chunk) => {
    let start = 0;
    let idx;
    while ((idx = chunk.indexOf(0x0a, start)) !== -1) {
      const piece = chunk.subarray(start, idx + 1);
      if (inPendingBytes + piece.length > MAX_LINE_BYTES) {
        inPending = [];
        inPendingBytes = 0;
        try { process.stderr.write(`${TAG}stdin frame exceeded ${MAX_LINE_BYTES} bytes\n`); } catch { /* ignore */ }
        stop('SIGTERM');
        return;
      }
      const line = inPending.length ? Buffer.concat([...inPending, piece]) : piece;
      inPending = [];
      inPendingBytes = 0;
      start = idx + 1;
      handleStdinLine(line);
    }
    if (start < chunk.length) {
      const tail = chunk.subarray(start);
      inPendingBytes += tail.length;
      if (inPendingBytes > MAX_LINE_BYTES) {
        inPending = [];
        inPendingBytes = 0;
        try { process.stderr.write(`${TAG}stdin partial line exceeded ${MAX_LINE_BYTES} bytes\n`); } catch { /* ignore */ }
        stop('SIGTERM');
        return;
      }
      inPending.push(tail);
    }
  });

  process.stdin.on('end', () => {
    if (inPending.length) {
      handleStdinLine(Buffer.concat(inPending));
      inPending = [];
      inPendingBytes = 0;
    }
    try { child.stdin.end(); } catch { /* ignore */ }
    if (childExited || forceTimer) return;
    forceTimer = setTimeout(() => {
      terminate(false);
      forceTimer = setTimeout(() => {
        if (!childExited) terminate(true);
        if (awaitingExitCode === null) scheduleFlushFinish(0);
      }, SIGNAL_GRACE_MS);
      forceTimer.unref?.();
    }, STDIN_END_GRACE_MS);
    forceTimer.unref?.();
  });

  child.on('error', (error) => {
    if (child.pid === undefined) {
      childExited = true;
      finished = true;
      clearTimers();
      cleanupTempHomes();
      exitAfterStderr(`Failed to launch kimi acp (${describe(error)}).`, NOT_FOUND_EXIT_CODE);
      return;
    }
    try { process.stderr.write(`${TAG}child error: ${describe(error)}\n`); } catch { /* ignore */ }
  });

  child.on('exit', (code, signal) => {
    childExited = true;
    scheduleFlushFinish(stopCode !== null ? stopCode : exitCodeFor(code, signal));
  });

  child.stdin.on('error', () => { /* EPIPE after child exit */ });
  process.stdout.on('error', () => stop('SIGTERM'));

  const signals = ['SIGTERM', 'SIGINT', 'SIGHUP'];
  if (process.platform === 'win32') signals.push('SIGBREAK');
  for (const sig of signals) process.on(sig, stop);
  process.on('disconnect', () => stop('SIGTERM'));
  process.on('uncaughtException', (err) => {
    try { process.stderr.write(`${TAG}uncaughtException: ${describe(err)}\n`); } catch { /* ignore */ }
    stop('SIGTERM');
  });
  process.on('exit', () => {
    if (!childExited) {
      killTree(child, { force: true, detachedGroup });
    }
    cleanupTempHomes();
  });
}

const launchOpts = parseLaunchArgs(process.argv.slice(2));
if (launchOpts.error) {
  exitAfterStderr(launchOpts.error, 1);
} else {
  let hostRoute = null;
  let routeFailed = false;
  try {
    hostRoute = parseHostModelRouteEnv(process.env);
  } catch (err) {
    routeFailed = true;
    const code = err instanceof HostRoutingError ? err.exitCode : HOST_ROUTING_EXIT_CODE;
    exitAfterStderr(err.message || 'Invalid host model routing configuration.', code);
  }
  if (!routeFailed) {
    const choice = resolveKimiChoice();
    if (!choice.path) {
      exitAfterStderr(
        choice.source === 'chosen'
          ? `Configured Kimi Code CLI path is missing or not executable: ${choice.chosen}`
          : 'Kimi Code CLI (kimi) was not found. Install it or set the path in plugin settings.',
        NOT_FOUND_EXIT_CODE,
      );
    } else {
      run(choice.path, launchOpts, hostRoute);
    }
  }
}
