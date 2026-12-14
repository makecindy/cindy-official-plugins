'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const MAX_STATUS_LOG_BYTES = 1024 * 1024;

function openStatusLog() {
  let dir;
  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-agy-status-'));
  } catch {
    return null;
  }
  const file = path.join(dir, 'agy.log');
  return {
    file,
    readText() {
      let handle;
      try {
        handle = fs.openSync(file, 'r');
        const size = fs.fstatSync(handle).size;
        const buffer = Buffer.alloc(Math.min(size, MAX_STATUS_LOG_BYTES));
        const bytes = fs.readSync(handle, buffer, 0, buffer.length, size - buffer.length);
        return buffer.toString('utf8', 0, bytes);
      } catch {
        return undefined;
      } finally {
        if (handle !== undefined) fs.closeSync(handle);
      }
    },
    remove() {
      fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }, () => {});
    },
  };
}

function discoveryFailure(line) {
  const status = /\breturned status ([45]\d\d)\b/.exec(line);
  if (status) return 'http-' + status[1];
  if (/deadline exceeded|timed? out|timeout/i.test(line)) return 'timeout';
  if (/certificate|tls handshake|x509/i.test(line)) return 'tls';
  if (/dial tcp|network|connection (?:refused|reset)|no such host|EOF/i.test(line)) return 'network';
  return 'catalog';
}

function gatewayDiagnostics(text, expectedUrl, previous = {}) {
  let { authenticated = false, target, failure, fallback = false } = previous;
  for (const line of (text || '').split(/\r?\n/)) {
    const auth = /^I\d{4} [\d:.]+\s+\d+ [\w.-]+\.go:\d+\] ChainedAuth: authenticated via ([\w-]+) \(effective: ([\w-]+)\)$/.exec(line);
    if (auth) {
      const next = auth[1] === 'gateway' && auth[2] === 'gateway';
      if (next && authenticated) continue;
      authenticated = next;
      target = undefined;
      failure = undefined;
      fallback = false;
      continue;
    }
    const event = /^[IWE]\d{4} [\d:.]+\s+\d+ model_discovery\.go:\d+\] \[ModelConfig\] (.*)$/.exec(line)?.[1];
    if (!event) continue;
    if (event.startsWith('Resolving models from Tier 3 ')) {
      target = /^Resolving models from Tier 3 \(Gateway discovery at (https?:\/\/[^\s)]+?)(?:,? wireProtocol: [\w-]+)?\)$/.exec(event)?.[1];
      failure = undefined;
      fallback = false;
    } else if (event.startsWith('Tier 3 gateway discovery failed:')) {
      failure = discoveryFailure(event);
    } else if (event.startsWith('Resolving models from Tier 4 ')) {
      fallback ||= Boolean(failure || target);
      target = undefined;
    }
  }
  const verified = authenticated && target?.replace(/\/+$/, '') === expectedUrl && !failure;
  return { authenticated, target, failure, fallback, blocked: fallback || Boolean(expectedUrl && !verified) };
}

function gatewayLogReader(file, expectedUrl) {
  if (!file) return () => gatewayDiagnostics('', expectedUrl);
  let offset = 0;
  let identity;
  let state;
  let partial = '';
  return () => {
    let fd;
    try {
      fd = fs.openSync(file, 'r');
      const stat = fs.fstatSync(fd);
      const key = [stat.dev, stat.ino, stat.birthtimeMs].join(':');
      if (key !== identity || stat.size < offset) {
        identity = key;
        offset = 0;
        partial = '';
        state = undefined;
      }
      const buffer = Buffer.alloc(Math.min(65536, stat.size - offset));
      while (offset < stat.size) {
        const read = fs.readSync(fd, buffer, 0, Math.min(buffer.length, stat.size - offset), offset);
        if (!read) throw new Error('Short task log read');
        offset += read;
        const text = partial + buffer.toString('utf8', 0, read);
        const end = text.lastIndexOf('\n') + 1;
        if (end) state = gatewayDiagnostics(text.slice(0, end), expectedUrl, state);
        partial = text.length - end > 8192 ? '...' : text.slice(end);
      }
      return gatewayDiagnostics(partial, expectedUrl, state);
    } catch {
      identity = undefined;
      return gatewayDiagnostics('', expectedUrl);
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  };
}

module.exports = { openStatusLog, gatewayDiagnostics, gatewayLogReader };
