'use strict';

const { createHash } = require('node:crypto');
const dns = require('node:dns');
const net = require('node:net');
const dgram = require('node:dgram');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_WS_MESSAGE = 16 << 20;
const WISP_CREDIT = 128;

const CLOSE_VOLUNTARY = 0x02;
const CLOSE_NETWORK_ERROR = 0x03;
const CLOSE_INVALID = 0x41;
const CLOSE_UNREACHABLE = 0x42;
const CLOSE_TIMEOUT = 0x43;
const CLOSE_REFUSED = 0x44;
const CLOSE_BLOCKED = 0x48;

function v4ToInt(ip) {
  return ip.split('.').reduce((acc, part) => acc * 256 + Number(part), 0);
}

const V4_REFUSED = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
].map(([base, bits]) => [v4ToInt(base), bits]);

function v4Public(ip) {
  const n = v4ToInt(ip);
  return !V4_REFUSED.some(([base, bits]) => {
    const div = 2 ** (32 - bits);
    return Math.floor(n / div) === Math.floor(base / div);
  });
}

function v6Bytes(ip) {
  let text = ip.toLowerCase().split('%')[0];
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (dotted) {
    const n = v4ToInt(dotted[1]);
    text = text.slice(0, dotted.index) + Math.floor(n / 65536).toString(16) + ':' + (n % 65536).toString(16);
  }
  const [head, tail] = text.split('::');
  const h = head ? head.split(':') : [];
  const t = tail === undefined ? [] : tail ? tail.split(':') : [];
  const groups = tail === undefined ? h : [...h, ...Array(8 - h.length - t.length).fill('0'), ...t];
  const out = new Uint8Array(16);
  groups.forEach((g, i) => {
    const v = parseInt(g || '0', 16);
    out[2 * i] = v >> 8;
    out[2 * i + 1] = v & 0xff;
  });
  return out;
}

function startsWithBits(bytes, prefix, bits) {
  for (let i = 0; i < bits; i++) {
    const bit = (bytes[i >> 3] >> (7 - (i & 7))) & 1;
    const want = (prefix[i >> 3] >> (7 - (i & 7))) & 1;
    if (bit !== want) return false;
  }
  return true;
}

const V6_GLOBAL = v6Bytes('2000::');
const V6_REFUSED_GLOBAL = [
  [v6Bytes('2001::'), 23],
  [v6Bytes('2001:db8::'), 32],
  [v6Bytes('2002::'), 16],
  [v6Bytes('3fff::'), 20],
];

function isPublicAddress(ip) {
  const kind = net.isIP(ip);
  if (kind === 4) return v4Public(ip);
  if (kind !== 6) return false;
  const b = v6Bytes(ip);
  let mapped = true;
  for (let i = 0; i < 10; i++) if (b[i] !== 0) mapped = false;
  if (mapped && b[10] === 0xff && b[11] === 0xff) {
    return v4Public(`${b[12]}.${b[13]}.${b[14]}.${b[15]}`);
  }
  if (!startsWithBits(b, V6_GLOBAL, 3)) return false;
  return !V6_REFUSED_GLOBAL.some(([prefix, bits]) => startsWithBits(b, prefix, bits));
}

function publicLookup(host, options, cb) {
  if (typeof options === 'function') { cb = options; options = {}; }
  const family = options?.family === 4 || options?.family === 6 ? options.family : undefined;
  dns.lookup(host, { all: true, ...(family ? { family } : {}) }, (err, results) => {
    if (err) return cb(err);
    const allowed = results.filter(r => isPublicAddress(r.address));
    if (!allowed.length) return cb(Object.assign(new Error('Refused non-public address'), { code: 'EBLOCKED' }));
    if (options?.all) return cb(null, allowed);
    cb(null, allowed[0].address, allowed[0].family);
  });
}

function buildFrame(opcode, payload) {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const len = buf.length;
  const head = Buffer.alloc(len < 126 ? 2 : len < 65536 ? 4 : 10);
  head[0] = 0x80 | opcode;
  if (len < 126) {
    head[1] = len;
  } else if (len < 65536) {
    head[1] = 126;
    head.writeUInt16BE(len, 2);
  } else {
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([head, buf]);
}

function acceptWebSocket(req, socket, head, handlers = {}) {
  const key = req.headers['sec-websocket-key'];
  if (
    req.headers.upgrade?.toLowerCase() !== 'websocket' ||
    req.headers['sec-websocket-version'] !== '13' ||
    typeof key !== 'string'
  ) {
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    return null;
  }
  const accept = createHash('sha1').update(key + WS_GUID).digest('base64');
  socket.write(
    `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
  );
  socket.setNoDelay(true);

  let buf = head?.length ? Buffer.from(head) : Buffer.alloc(0);
  let parts = [];
  let partsLen = 0;
  let partsOpcode = 0;
  let closed = false;

  const ws = {
    socket,
    sendBinary(payload) {
      return !closed && !socket.destroyed && socket.write(buildFrame(0x2, payload));
    },
    sendText(text) {
      if (!closed && !socket.destroyed) socket.write(buildFrame(0x1, Buffer.from(String(text), 'utf8')));
    },
    close(code = 1000) {
      if (closed) return;
      closed = true;
      const body = Buffer.alloc(2);
      body.writeUInt16BE(code, 0);
      if (!socket.destroyed) socket.end(buildFrame(0x8, body));
      handlers.onClose?.();
    },
  };

  function fail(code = 1002) {
    ws.close(code);
  }

  function processFrames() {
    while (!closed && buf.length >= 2) {
      const b0 = buf[0];
      const b1 = buf[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      if (!masked) return fail(1002);
      let len = b1 & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        const big = buf.readBigUInt64BE(2);
        if (big > BigInt(MAX_WS_MESSAGE)) return fail(1009);
        len = Number(big);
        offset = 10;
      }
      if (len > MAX_WS_MESSAGE) return fail(1009);
      if (buf.length < offset + 4 + len) return;
      const mask = buf.subarray(offset, offset + 4);
      const data = Buffer.allocUnsafe(len);
      for (let i = 0; i < len; i++) data[i] = buf[offset + 4 + i] ^ mask[i & 3];
      buf = buf.subarray(offset + 4 + len);

      if (opcode === 0x8) {
        ws.close(1000);
        return;
      }
      if (opcode === 0x9) {
        if (!closed && !socket.destroyed) socket.write(buildFrame(0xa, data));
        continue;
      }
      if (opcode === 0xa) continue;

      if (opcode !== 0x0) {
        parts = [data];
        partsLen = data.length;
        partsOpcode = opcode;
      } else {
        if (!partsOpcode) return fail(1002);
        partsLen += data.length;
        if (partsLen > MAX_WS_MESSAGE) return fail(1009);
        parts.push(data);
      }

      if (fin) {
        const message = parts.length === 1 ? parts[0] : Buffer.concat(parts, partsLen);
        const op = partsOpcode;
        parts = [];
        partsLen = 0;
        partsOpcode = 0;
        if (op === 0x1) handlers.onText?.(message.toString('utf8'));
        else if (op === 0x2) handlers.onBinary?.(message);
      }
    }
  }

  socket.on('data', chunk => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    processFrames();
  });
  socket.on('close', () => {
    if (!closed) {
      closed = true;
      handlers.onClose?.();
    }
  });
  socket.on('error', () => {
    if (!closed) {
      closed = true;
      handlers.onClose?.();
    }
  });
  if (buf.length) queueMicrotask(processFrames);
  return ws;
}

function wispPacket(type, streamId, payload = Buffer.alloc(0)) {
  const out = Buffer.allocUnsafe(5 + payload.length);
  out[0] = type;
  out.writeUInt32LE(streamId, 1);
  if (payload.length) payload.copy(out, 5);
  return out;
}

function wispContinue(streamId, credit) {
  const body = Buffer.allocUnsafe(4);
  body.writeUInt32LE(credit, 0);
  return wispPacket(0x03, streamId, body);
}

function wispClose(streamId, reason) {
  return wispPacket(0x04, streamId, Buffer.from([reason]));
}

function udpChannel(host, port, onMessage, onError, createSocket = dgram.createSocket) {
  let client;
  let ready = false;
  let closed = false;
  const pending = [];
  let timer;
  function resetTimer() {
    clearTimeout(timer);
    timer = setTimeout(() => onError(CLOSE_TIMEOUT), 30000);
    timer.unref();
  }
  function send(data) {
    if (closed || !data.length || data.length > 65507) return;
    if (!ready) {
      if (pending.length < 32) pending.push(Buffer.from(data));
      return;
    }
    if (client.getSendQueueSize() > 1024 * 1024) return;
    client.send(data, error => { if (error && !closed) onError(CLOSE_NETWORK_ERROR); });
    resetTimer();
  }
  function connect(error, address, family) {
    if (closed) return;
    if (error || !isPublicAddress(address)) return onError(error && error.code !== 'EBLOCKED' ? CLOSE_UNREACHABLE : CLOSE_BLOCKED);
    client = createSocket(family === 6 ? 'udp6' : 'udp4');
    client.on('error', () => onError(CLOSE_NETWORK_ERROR));
    client.on('message', data => {
      if (!closed) { resetTimer(); onMessage(data); }
    });
    client.connect(port, address, () => {
      if (closed) return;
      ready = true;
      for (const data of pending.splice(0)) send(data);
    });
  }
  resetTimer();
  const family = net.isIP(host);
  if (family) queueMicrotask(() => connect(null, host, family));
  else publicLookup(host, { all: false }, connect);
  return {
    send,
    destroy() {
      closed = true;
      clearTimeout(timer);
      pending.length = 0;
      try { client?.close(); } catch {}
    },
  };
}

function attachWisp(req, socket, head, hooks = {}) {
  const streams = new Map();
  const paused = new Set();
  socket.on('drain', () => {
    for (const tcp of paused) tcp.resume();
    paused.clear();
  });

  function drop(id, entry, reason) {
    if (!entry || streams.get(id) !== entry) return;
    streams.delete(id);
    paused.delete(entry.channel);
    entry.channel.destroy();
    if (reason !== null) ws.sendBinary(wispClose(id, reason));
  }

  function startTcp(id, host, port, entry) {
    const tcp = net.createConnection({ host, port, lookup: publicLookup, timeout: 20000 });
    entry.channel = tcp;
    tcp.on('data', chunk => {
      if (streams.get(id) !== entry) return;
      if (!ws.sendBinary(wispPacket(0x02, id, chunk))) {
        tcp.pause();
        paused.add(tcp);
      }
    });
    tcp.on('timeout', () => drop(id, entry, CLOSE_TIMEOUT));
    tcp.on('error', error => {
      const codes = { EBLOCKED: CLOSE_BLOCKED, ECONNREFUSED: CLOSE_REFUSED, ETIMEDOUT: CLOSE_TIMEOUT,
        ENOTFOUND: CLOSE_UNREACHABLE, EHOSTUNREACH: CLOSE_UNREACHABLE, ENETUNREACH: CLOSE_UNREACHABLE };
      drop(id, entry, codes[error.code] || CLOSE_NETWORK_ERROR);
    });
    tcp.on('close', () => drop(id, entry, CLOSE_VOLUNTARY));
    tcp.on('drain', () => {
      if (streams.get(id) !== entry) return;
      entry.received = 0;
      ws.sendBinary(wispContinue(id, WISP_CREDIT));
    });
  }

  const ws = acceptWebSocket(req, socket, head, {
    onBinary(msg) {
      if (msg.length < 5) return;
      const type = msg[0];
      const id = msg.readUInt32LE(1);
      const body = msg.subarray(5);
      if (type === 0x01) {
        if (body.length < 4 || !id || streams.has(id) || streams.size >= 256) {
          ws.sendBinary(wispClose(id, CLOSE_INVALID));
          return;
        }
        const streamType = body[0];
        const port = body.readUInt16LE(1);
        const host = body.subarray(3).toString('utf8').trim();
        if (![1, 2].includes(streamType) || !port || !host || host.length > 255 || /[\x00-\x20%]/.test(host)) {
          ws.sendBinary(wispClose(id, CLOSE_INVALID));
          return;
        }
        if (net.isIP(host) && !isPublicAddress(host)) {
          ws.sendBinary(wispClose(id, CLOSE_BLOCKED));
          return;
        }
        const entry = { udp: streamType === 2, received: 0 };
        streams.set(id, entry);
        if (entry.udp) {
          entry.channel = udpChannel(host, port, data => {
            if (streams.get(id) === entry && socket.writableLength < 1024 * 1024) ws.sendBinary(wispPacket(0x02, id, data));
          }, reason => drop(id, entry, reason));
        } else startTcp(id, host, port, entry);
        return;
      }
      const entry = streams.get(id);
      if (!entry) return;
      if (type === 0x04) return drop(id, entry, null);
      if (type !== 0x02) return;
      if (entry.udp) return entry.channel.send(body);
      if (body.length > 65536 || entry.channel.writableLength + body.length > WISP_CREDIT * 65536) {
        return drop(id, entry, CLOSE_INVALID);
      }
      entry.received++;
      const writable = entry.channel.write(body);
      if (writable && !entry.channel.writableNeedDrain && entry.received >= WISP_CREDIT / 2) {
        ws.sendBinary(wispContinue(id, WISP_CREDIT));
        entry.received = 0;
      }
    },
    onClose() {
      for (const entry of streams.values()) entry.channel.destroy();
      streams.clear();
      paused.clear();
      hooks.onClose?.();
    },
  });
  if (ws) ws.sendBinary(wispContinue(0, WISP_CREDIT));
  return ws;
}

module.exports = { isPublicAddress, publicLookup, acceptWebSocket, attachWisp, udpChannel };
