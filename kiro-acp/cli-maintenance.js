'use strict';

/**
 * CLI version check and in-place update manager for `kiro-cli`.
 *
 * Uses the CLI's own `update --check` / `update` commands with:
 *   - one serialized operation at a time (worker-level mutex)
 *   - cancellation and timeout cleanup of the spawned process tree
 *   - sanitized progress/log output (ANSI/control chars, home dir, credentials/tokens)
 *   - batched `cli-progress` notifications and 10s `progress` keep-alive heartbeats
 *   - post-update `--version` verification (never reports success when unverifiable)
 *   - official manual-update guidance when in-place update is unavailable
 */

const os = require('node:os');
const { StringDecoder } = require('node:string_decoder');

const CHECK_TIMEOUT_MS = 20000;
const CHECK_TOTAL_TIMEOUT_MS = 35000;
const VERSION_TIMEOUT_MS = 8000;
const VERIFY_TIMEOUT_MS = 10000;
const UPDATE_TIMEOUT_MS = 240000;
const CANCEL_GRACE_MS = 2000;
const HEARTBEAT_INTERVAL_MS = 10000;
const BATCH_FLUSH_MS = 200;
const BATCH_MAX_EVENTS = 100;
const MAX_LOG_LINE_LEN = 240;
const MAX_TAIL_LINES = 12;
const INSTALL_URL = 'https://kiro.dev/cli/';
const INSTALL_COMMAND_POSIX = 'curl -fsSL https://cli.kiro.dev/install | bash';
const INSTALL_COMMAND_WIN = 'irm https://cli.kiro.dev/install.ps1 | iex';

// eslint-disable-next-line no-control-regex
const ANSI_CTRL_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]+/g;

function manualGuidance(platform) {
  return {
    installUrl: INSTALL_URL,
    installCommand: platform === 'win32' ? INSTALL_COMMAND_WIN : INSTALL_COMMAND_POSIX,
  };
}

function cleanLogLine(rawLine) {
  let text = String(rawLine == null ? '' : rawLine).replace(ANSI_CTRL_RE, '');
  const home = os.homedir();
  if (home && home.length > 1) {
    text = text.split(home).join('~');
  }
  text = text.replace(CONTROL_RE, ' ').trim();
  if (!text) return '';
  // Redact URL credentials, auth headers, and common secret tokens.
  text = text
    .replace(/(https?:\/\/)([^:@/\s]+):([^@/\s]+)@/gi, '$1***:***@')
    .replace(/\b(authorization\s*[:=]\s*)(bearer|basic)\s+\S+/gi, '$1$2 [REDACTED]')
    .replace(/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{12,}/gi, '$1 [REDACTED]')
    .replace(/\b(token|api[_-]?key|secret|password)\s*[:=]\s*\S+/gi, '$1=[REDACTED]')
    .replace(/\b(sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{12,}|npm_[A-Za-z0-9_]{12,})/g, '[REDACTED]');
  return text.slice(0, MAX_LOG_LINE_LEN);
}

function isUnsupportedOutput(text) {
  return /\b(?:unknown|unrecognized)\s+(?:subcommand|command)\b|\b(?:self[- ]?)?update\b[^\n]*(?:not\s+supported|unsupported|disabled)|\bnot\s+supported\b[^\n]*(?:update|install)|no\s+in[- ]place\s+update/i
    .test(String(text || ''));
}

function lastNonEmptyLine(...texts) {
  const lines = texts
    .flatMap((value) => String(value || '').split(/\r?\n/))
    .map((line) => cleanLogLine(line))
    .filter(Boolean);
  return lines.length > 0 ? lines[lines.length - 1] : '';
}

function parseUpdateCheckOutput(stdout, stderr, currentVersion) {
  const combined = `${stdout || ''}\n${stderr || ''}`.replace(ANSI_CTRL_RE, '');
  const arrowMatch = combined.match(/update\s+available\s*:\s*v?(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)\s*(?:→|->|to)\s*v?(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/i);
  if (arrowMatch) {
    return {
      state: 'newer',
      currentVersion: currentVersion || arrowMatch[1],
      latestVersion: arrowMatch[2],
      detail: cleanLogLine(arrowMatch[0]),
    };
  }
  const lines = combined.split(/\r?\n/).map((line) => cleanLogLine(line)).filter(Boolean);
  const latestMatch = combined.match(/latest\s+version\s*[:=]?\s*v?(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/i);
  if (/already\s+(?:on\s+the\s+|on\s+)?latest|up\s+to\s+date|no\s+updates?\s+available/i.test(combined)) {
    const upToDateLine = lines.find((line) => /already|up\s+to\s+date|no\s+updates?/i.test(line));
    return {
      state: 'current',
      currentVersion: currentVersion || (latestMatch ? latestMatch[1] : null),
      latestVersion: latestMatch ? latestMatch[1] : (currentVersion || null),
      detail: upToDateLine || lines[0] || cleanLogLine('Up to date'),
    };
  }
  return {
    state: 'unknown',
    currentVersion: currentVersion || null,
    latestVersion: latestMatch ? latestMatch[1] : null,
    detail: lines[0] || '',
  };
}

function createCliMaintenance(deps) {
  const {
    resolveKiroChoice,
    runTrackedCommand,
    spawnKiro,
    parseVersion,
    killTree,
    notify,
    clearResolveCache,
    trackChild,
    untrackChild,
  } = deps;
  const timings = Object.assign({
    checkTimeoutMs: CHECK_TIMEOUT_MS,
    checkTotalTimeoutMs: CHECK_TOTAL_TIMEOUT_MS,
    versionTimeoutMs: VERSION_TIMEOUT_MS,
    verifyTimeoutMs: VERIFY_TIMEOUT_MS,
    updateTimeoutMs: UPDATE_TIMEOUT_MS,
    cancelGraceMs: CANCEL_GRACE_MS,
    heartbeatIntervalMs: HEARTBEAT_INTERVAL_MS,
    batchFlushMs: BATCH_FLUSH_MS,
  }, deps.timings || {});
  const platform = deps.platform || process.platform;
  const guidance = manualGuidance(platform);

  let active = false;
  let activeToken = null;
  let cancelCleanup = null;
  const activeChildren = new Set();

  function isActive() {
    return active;
  }

  function trackLocal(child) {
    if (!child) return;
    activeChildren.add(child);
    if (typeof trackChild === 'function') trackChild(child);
    const cleanup = () => {
      activeChildren.delete(child);
      if (typeof untrackChild === 'function') untrackChild(child);
    };
    if (typeof child.once === 'function') {
      // Keep the child tracked until its stdio closes: a parent can exit while
      // a descendant still holds the pipes open and needs process-group cleanup.
      child.once('close', cleanup);
      child.once('error', cleanup);
    }
  }

  function runTracked(kiroPath, args, timeoutMs, options) {
    const opts = Object.assign({}, options || {}, {
      onSpawn(child) {
        if (options && typeof options.onSpawn === 'function') options.onSpawn(child);
        trackLocal(child);
      },
    });
    return runTrackedCommand(kiroPath, args, timeoutMs, opts);
  }

  function createReporter(op) {
    let queue = [];
    let flushTimer = null;

    const flush = () => {
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      if (queue.length === 0) return;
      const batch = queue;
      queue = [];
      if (typeof notify === 'function') {
        notify('cli-progress', { op: op || 'update', events: batch });
      }
    };

    const push = (event, immediate) => {
      queue.push(event);
      if (immediate || queue.length >= BATCH_MAX_EVENTS) {
        flush();
      } else if (!flushTimer) {
        flushTimer = setTimeout(flush, timings.batchFlushMs);
        if (flushTimer.unref) flushTimer.unref();
      }
    };

    return {
      step(stage, message) {
        push({ kind: 'step', stage, message: cleanLogLine(message), at: Date.now() }, true);
      },
      log(line) {
        const cleaned = cleanLogLine(line);
        if (!cleaned) return;
        const last = queue[queue.length - 1];
        if (last && last.kind === 'log' && /^Downloading:\s*\d+%$/i.test(cleaned) && /^Downloading:\s*\d+%$/i.test(last.line)) {
          last.line = cleaned;
          last.at = Date.now();
          return;
        }
        push({ kind: 'log', line: cleaned, at: Date.now() }, false);
      },
      flush,
    };
  }

  function cancelledResult(detail, currentVersion) {
    return {
      ok: false,
      state: 'cancelled',
      error: 'cancelled',
      currentVersion: currentVersion || null,
      latestVersion: null,
      detail: cleanLogLine(detail || 'Operation cancelled.'),
    };
  }

  function timeoutCheckResult(currentVersion) {
    return {
      ok: false,
      state: 'unknown',
      error: 'timeout',
      currentVersion: currentVersion || null,
      latestVersion: null,
      detail: 'Timed out checking for kiro-cli updates.',
    };
  }

  function resolveChoiceForOperation(token) {
    return resolveKiroChoice({
      noCache: true,
      onSpawn(child) {
        trackLocal(child);
        if ((token.cancelled || token.timedOut) && typeof killTree === 'function') {
          killTree(child, 'SIGKILL');
        }
      },
    });
  }

  async function check(token) {
    const deadlineAt = Date.now() + timings.checkTotalTimeoutMs;
    const remainingMs = () => Math.max(0, deadlineAt - Date.now());
    let deadlineTimer = null;
    if (Number.isFinite(timings.checkTotalTimeoutMs) && timings.checkTotalTimeoutMs > 0) {
      deadlineTimer = setTimeout(() => {
        token.timedOut = true;
        for (const child of activeChildren) {
          if (typeof killTree === 'function') killTree(child, 'SIGKILL');
        }
      }, timings.checkTotalTimeoutMs);
      if (deadlineTimer.unref) deadlineTimer.unref();
    }
    try {
      let choice;
      try {
        choice = await resolveChoiceForOperation(token);
      } catch (error) {
        if (token.cancelled) return cancelledResult('Update check cancelled.');
        if (token.timedOut) return timeoutCheckResult();
        return {
          ok: false,
          state: 'unknown',
          error: 'check-failed',
          detail: cleanLogLine(error && error.message ? error.message : error).slice(0, 200) || 'Could not resolve kiro-cli.',
        };
      }
      if (token.cancelled) return cancelledResult('Update check cancelled.');
      if (token.timedOut) return timeoutCheckResult();
      if (!choice || !choice.path) {
        return {
          ok: true,
          state: 'missing',
          currentVersion: null,
          latestVersion: null,
          ...guidance,
        };
      }
      const budget = remainingMs();
      if (budget <= 0) return timeoutCheckResult();
      const [verRes, checkRes] = await Promise.all([
        runTracked(choice.path, ['--version'], Math.min(timings.versionTimeoutMs, budget)),
        runTracked(choice.path, ['update', '--check'], Math.min(timings.checkTimeoutMs, budget), { cwd: os.tmpdir() }),
      ]);
      const currentVersion = verRes && verRes.ok && typeof parseVersion === 'function'
        ? (parseVersion(verRes.stdout || verRes.stderr) || null)
        : null;
      if (token.cancelled) return cancelledResult('Update check cancelled.', currentVersion);
      if (token.timedOut) return timeoutCheckResult(currentVersion);
      if (checkRes && checkRes.timedOut) {
        return timeoutCheckResult(currentVersion);
      }
      if (!checkRes) {
        return {
          ok: false,
          state: 'unknown',
          error: 'check-failed',
          currentVersion,
          latestVersion: null,
          detail: 'Could not run kiro-cli update --check.',
        };
      }
      const parsed = parseUpdateCheckOutput(checkRes.stdout, checkRes.stderr, currentVersion);
      if (parsed.state !== 'unknown') {
        return {
          ok: true,
          ...parsed,
          cliPath: choice.path,
          ...guidance,
        };
      }
      const combined = `${checkRes.stderr || ''}\n${checkRes.stdout || ''}`;
      if (isUnsupportedOutput(combined)) {
        return {
          ok: true,
          state: 'unsupported',
          currentVersion,
          latestVersion: null,
          detail: lastNonEmptyLine(checkRes.stdout, checkRes.stderr),
          cliPath: choice.path,
          ...guidance,
        };
      }
      if (!checkRes.ok) {
        return {
          ok: false,
          state: 'unknown',
          error: 'check-failed',
          currentVersion,
          latestVersion: null,
          detail: lastNonEmptyLine(checkRes.stderr, checkRes.stdout)
            || `kiro-cli update --check exited with code ${checkRes.code == null ? 'unknown' : checkRes.code}`,
        };
      }
      return {
        ok: true,
        ...parsed,
        cliPath: choice.path,
        ...guidance,
      };
    } finally {
      if (deadlineTimer) clearTimeout(deadlineTimer);
    }
  }

  async function runUpdate(token, op, expectedCliPath) {
    let choice;
    try {
      choice = await resolveChoiceForOperation(token);
    } catch (error) {
      if (token.cancelled) return cancelledResult('Update cancelled.');
      return {
        ok: false,
        state: 'unknown',
        error: 'update-failed',
        detail: cleanLogLine(error && error.message ? error.message : error).slice(0, 200) || 'Could not resolve kiro-cli.',
      };
    }
    if (token.cancelled) return cancelledResult('Update cancelled.');
    if (!choice || !choice.path) {
      return {
        ok: false,
        state: 'missing',
        error: 'not-installed',
        detail: `kiro-cli is not installed. Install it from ${INSTALL_URL} first.`,
        ...guidance,
      };
    }
    if (expectedCliPath && choice.path !== expectedCliPath) {
      return {
        ok: false,
        state: 'unknown',
        error: 'path-changed',
        previousVersion: null,
        version: null,
        detail: 'The selected kiro-cli changed since the update check; check again before updating.',
      };
    }

    const reporter = createReporter(op || 'update');
    reporter.step('prepare', 'Checking current kiro-cli version...');
    const beforeRes = await runTracked(choice.path, ['--version'], timings.versionTimeoutMs);
    const previousVersion = beforeRes && beforeRes.ok && typeof parseVersion === 'function'
      ? (parseVersion(beforeRes.stdout || beforeRes.stderr) || null)
      : null;
    if (token.cancelled) {
      reporter.flush();
      return cancelledResult('Update cancelled.', previousVersion);
    }

    reporter.step('updating', 'Running kiro-cli update...');
    let heartbeat = null;
    if (typeof notify === 'function') {
      heartbeat = setInterval(() => {
        notify('progress', { stage: 'cli-update' });
      }, timings.heartbeatIntervalMs);
      if (heartbeat.unref) heartbeat.unref();
    }

    const updateResult = await new Promise((resolve) => {
      let child;
      try {
        child = spawnKiro(choice.path, ['update'], {
          stdio: ['ignore', 'pipe', 'pipe'],
          cwd: os.tmpdir(),
        });
        trackLocal(child);
      } catch (error) {
        resolve({
          ok: false,
          code: -1,
          timedOut: false,
          cancelled: false,
          sawUnsupported: false,
          error: cleanLogLine(error && error.message ? error.message : error),
        });
        return;
      }

      let settled = false;
      let sawUnsupported = false;
      let lastLine = '';
      const tail = [];
      const stdoutState = { buf: '' };
      const stderrState = { buf: '' };
      const stdoutDecoder = new StringDecoder('utf8');
      const stderrDecoder = new StringDecoder('utf8');

      const rememberLine = (cleaned) => {
        if (!cleaned) return;
        lastLine = cleaned;
        reporter.log(cleaned);
        if (isUnsupportedOutput(cleaned)) sawUnsupported = true;
        tail.push(cleaned);
        if (tail.length > MAX_TAIL_LINES) tail.shift();
      };

      const finish = (outcome) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(Object.assign({ sawUnsupported, tail: tail.slice() }, outcome));
      };

      const timer = setTimeout(() => {
        if (child && typeof killTree === 'function') killTree(child, 'SIGKILL');
        finish({ ok: false, code: -1, timedOut: true, cancelled: false, error: 'Timed out while updating kiro-cli.' });
      }, timings.updateTimeoutMs);
      if (timer.unref) timer.unref();

      const feed = (state, chunk, decoder) => {
        const next = state.buf + decoder.write(chunk);
        let start = 0;
        while (start < next.length) {
          const nl = next.indexOf('\n', start);
          const cr = next.indexOf('\r', start);
          let cut = -1;
          let step = 1;
          if (cr >= 0 && (nl === -1 || cr < nl)) {
            if (cr === next.length - 1) break;
            cut = cr;
            step = next[cr + 1] === '\n' ? 2 : 1;
          } else if (nl >= 0) {
            cut = nl;
          } else {
            break;
          }
          rememberLine(cleanLogLine(next.slice(start, cut)));
          start = cut + step;
        }
        state.buf = start > 0 ? next.slice(start) : next;
        if (state.buf.length > 8192) {
          rememberLine(cleanLogLine(state.buf));
          state.buf = '';
        }
      };

      child.stdout.on('data', (chunk) => feed(stdoutState, chunk, stdoutDecoder));
      child.stderr.on('data', (chunk) => feed(stderrState, chunk, stderrDecoder));
      child.on('error', (error) => {
        finish({
          ok: false,
          code: -1,
          timedOut: false,
          cancelled: token.cancelled,
          error: cleanLogLine(error && error.message ? error.message : error),
        });
      });
      child.on('close', (code) => {
        const stdoutTail = stdoutState.buf + stdoutDecoder.end();
        const stderrTail = stderrState.buf + stderrDecoder.end();
        for (const chunk of [stdoutTail, stderrTail]) {
          for (const line of String(chunk || '').split(/\r?\n/)) rememberLine(cleanLogLine(line));
        }
        finish({
          ok: code === 0 && !token.cancelled,
          code: typeof code === 'number' ? code : -1,
          timedOut: false,
          cancelled: token.cancelled,
          lastLine,
        });
      });
    });

    if (heartbeat) clearInterval(heartbeat);

    const cancelUpdate = () => {
      reporter.step('failed', 'Update cancelled.');
      reporter.flush();
      const out = cancelledResult('Update cancelled.', previousVersion);
      out.version = previousVersion;
      return out;
    };
    if (token.cancelled || updateResult.cancelled) return cancelUpdate();
    if (!updateResult.ok) {
      if (updateResult.sawUnsupported) {
        const detail = cleanLogLine(updateResult.lastLine || '') || 'In-place update is not supported for this installation.';
        reporter.step('failed', detail);
        reporter.flush();
        return {
          ok: false,
          state: 'unsupported',
          error: 'unsupported',
          previousVersion,
          version: previousVersion,
          detail,
          ...guidance,
        };
      }
      const detail = cleanLogLine(updateResult.error || updateResult.lastLine || `kiro-cli update exited with code ${updateResult.code}`);
      reporter.step('failed', detail || 'kiro-cli update failed.');
      reporter.flush();
      return {
        ok: false,
        state: 'unknown',
        error: updateResult.timedOut ? 'timeout' : 'update-failed',
        previousVersion,
        version: previousVersion,
        detail,
      };
    }

    reporter.step('confirm', 'Verifying updated kiro-cli version...');
    if (typeof clearResolveCache === 'function') clearResolveCache();
    let afterChoice;
    try {
      afterChoice = await resolveChoiceForOperation(token);
    } catch (error) {
      afterChoice = null;
    }
    if (token.cancelled) return cancelUpdate();
    const afterPath = afterChoice && afterChoice.path ? afterChoice.path : null;
    if (!afterPath) {
      const detail = 'Could not locate kiro-cli after update.';
      reporter.step('failed', detail);
      reporter.flush();
      return {
        ok: false,
        state: 'unknown',
        error: 'verify-failed',
        previousVersion,
        version: null,
        detail,
      };
    }
    if (afterPath !== choice.path) {
      const detail = 'The resolved kiro-cli changed after update; check again before continuing.';
      reporter.step('failed', detail);
      reporter.flush();
      return {
        ok: false,
        state: 'unknown',
        error: 'path-changed',
        previousVersion,
        version: null,
        detail,
      };
    }
    const afterRes = await runTracked(choice.path, ['--version'], timings.verifyTimeoutMs);
    if (token.cancelled) return cancelUpdate();
    const version = afterRes && afterRes.ok && typeof parseVersion === 'function'
      ? (parseVersion(afterRes.stdout || afterRes.stderr) || null)
      : null;
    if (!version) {
      const detail = afterRes && afterRes.timedOut
        ? 'Timed out verifying kiro-cli version after update.'
        : 'Could not verify kiro-cli version after update.';
      reporter.step('failed', detail);
      reporter.flush();
      return {
        ok: false,
        state: 'unknown',
        error: 'verify-failed',
        previousVersion,
        version: null,
        detail,
      };
    }
    const changed = previousVersion ? version !== previousVersion : true;
    reporter.step('done', changed
      ? `Updated kiro-cli: ${previousVersion || 'unknown'} → ${version}`
      : `kiro-cli is up to date (${version})`);
    reporter.flush();

    return {
      ok: true,
      state: changed ? 'installed' : 'current',
      previousVersion,
      version,
      latestVersion: version,
      cliPath: choice.path,
    };
  }

  async function handle(params) {
    const action = params && typeof params.action === 'string' ? params.action.trim().toLowerCase() : 'check';
    if (active) {
      return {
        ok: false,
        error: 'busy',
        detail: 'Another kiro-cli maintenance operation is already running.',
      };
    }
    if (action !== 'check' && action !== 'update') {
      return { ok: false, error: 'unsupported-action', detail: `Unsupported maintenance action: ${action}` };
    }
    const expectedCliPath = params && typeof params.expectedCliPath === 'string'
      && params.expectedCliPath.length > 0 && params.expectedCliPath.length <= 4096
      ? params.expectedCliPath
      : null;
    active = true;
    const token = { cancelled: false, timedOut: false };
    activeToken = token;
    try {
      const result = action === 'check'
        ? await check(token)
        : await runUpdate(token, params && params.op ? String(params.op) : 'update', expectedCliPath);
      if (cancelCleanup) await cancelCleanup;
      return result;
    } finally {
      if (cancelCleanup) await cancelCleanup;
      active = false;
      activeToken = null;
      activeChildren.clear();
    }
  }

  function cancel() {
    if (!active || !activeToken) return { ok: true, cancelled: false };
    activeToken.cancelled = true;
    const children = Array.from(activeChildren);
    for (const child of children) {
      if (typeof killTree === 'function') killTree(child, 'SIGTERM');
    }
    if (children.length > 0 && !cancelCleanup) {
      cancelCleanup = new Promise((resolve) => {
        const timer = setTimeout(() => {
          // Escalate against the whole process group even if the launched parent
          // already exited; descendants may still be installing or holding pipes.
          try {
            for (const child of children) {
              if (child && typeof killTree === 'function') killTree(child, 'SIGKILL');
            }
          } finally {
            cancelCleanup = null;
            resolve();
          }
        }, timings.cancelGraceMs);
      });
    }
    return { ok: true, cancelled: true };
  }

  return { handle, cancel, isActive };
}

module.exports = {
  CHECK_TIMEOUT_MS,
  CHECK_TOTAL_TIMEOUT_MS,
  INSTALL_COMMAND_POSIX,
  INSTALL_COMMAND_WIN,
  INSTALL_URL,
  UPDATE_TIMEOUT_MS,
  cleanLogLine,
  createCliMaintenance,
  isUnsupportedOutput,
  parseUpdateCheckOutput,
};
