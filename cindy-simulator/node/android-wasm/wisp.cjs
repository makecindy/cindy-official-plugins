'use strict';

const { createHash } = require('node:crypto');
const dns = require('node:dns');
const net = require('node:net');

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
  // IPv4-mapped IPv6 ::ffff:a.b.c.d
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
      if (!closed && !socket.destroyed) socket.write(buildFrame(0x2, payload));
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

function attachWisp(req, socket, head, hooks = {}) {
  const streams = new Map();

  function dropStream(streamId, reason) {
    const entry = streams.get(streamId);
    if (entry) {
      streams.delete(streamId);
      entry.tcp.destroy();
    }
    if (reason !== null) ws.sendBinary(wispClose(streamId, reason));
  }

  const ws = acceptWebSocket(req, socket, head, {
    onBinary(msg) {
      if (msg.length < 5) return;
      const type = msg[0];
      const streamId = msg.readUInt32LE(1);
      const body = msg.subarray(5);

      if (type === 0x01) {
        // CONNECT: [streamType u8][port u16 LE][hostname utf8]
        if (body.length < 4 || streams.has(streamId)) {
          ws.sendBinary(wispClose(streamId, CLOSE_INVALID));
          return;
        }
        const streamType = body[0];
        const port = body.readUInt16LE(1);
        const host = body.subarray(3).toString('utf8').trim();
        if (streamType !== 0x01 || !port || !host || host.length > 255) {
          ws.sendBinary(wispClose(streamId, CLOSE_INVALID));
          return;
        }
        if (net.isIP(host) && !isPublicAddress(host)) {
          ws.sendBinary(wispClose(streamId, CLOSE_BLOCKED));
          return;
        }
        const tcp = net.createConnection({
          host,
          port,
          lookup: publicLookup,
          timeout: 20000,
        });
        const entry = { tcp, received: 0 };
        streams.set(streamId, entry);

        tcp.on('data', chunk => {
          if (!streams.has(streamId)) return;
          ws.sendBinary(wispPacket(0x02, streamId, chunk));
        });
        tcp.on('timeout', () => dropStream(streamId, CLOSE_TIMEOUT));
        tcp.on('error', err => {
          const code = err?.code;
          const reason =
            code === 'EBLOCKED'
              ? CLOSE_BLOCKED
              : code === 'ECONNREFUSED'
                ? CLOSE_REFUSED
                : code === 'ETIMEDOUT'
                  ? CLOSE_TIMEOUT
                  : code === 'ENOTFOUND' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH'
                    ? CLOSE_UNREACHABLE
                    : CLOSE_NETWORK_ERROR;
          dropStream(streamId, reason);
        });
        tcp.on('close', () => {
          if (streams.has(streamId)) dropStream(streamId, CLOSE_VOLUNTARY);
        });
        ws.sendBinary(wispContinue(streamId, WISP_CREDIT));
        return;
      }

      if (type === 0x02) {
        const entry = streams.get(streamId);
        if (!entry) return;
        entry.tcp.write(body);
        entry.received += 1;
        if (entry.received >= WISP_CREDIT / 2) {
          ws.sendBinary(wispContinue(streamId, entry.received));
          entry.received = 0;
        }
        return;
      }

      if (type === 0x04) {
        dropStream(streamId, null);
      }
    },
    onClose() {
      for (const entry of streams.values()) entry.tcp.destroy();
      streams.clear();
      hooks.onClose?.();
    },
  });

  if (ws) {
    ws.sendBinary(wispContinue(0, WISP_CREDIT));
  }
  return ws;
}

module.exports = {
  isPublicAddress,
  publicLookup,
  acceptWebSocket,
  attachWisp,
};
