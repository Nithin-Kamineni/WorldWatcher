// A minimal RFC 6455 WebSocket server side, enough for WS /automation/events: the handshake,
// server -> client text frames, and the control frames a client sends (ping, close). Client
// text/binary frames are read and ignored - the events channel is one-way. No dependency.
import { createHash } from 'node:crypto';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/** Complete the handshake on an 'upgrade' request. Returns false (and answers 400) when the
 * request is not a valid WebSocket upgrade.
 * @param {import('node:http').IncomingMessage} req @param {import('node:stream').Duplex} socket */
export function acceptUpgrade(req, socket) {
  const key = req.headers['sec-websocket-key'];
  const upgrade = String(req.headers.upgrade ?? '').toLowerCase();
  if (upgrade !== 'websocket' || typeof key !== 'string' || req.headers['sec-websocket-version'] !== '13') {
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    return false;
  }
  const accept = createHash('sha1').update(key + GUID).digest('base64');
  socket.write(['HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade', `Sec-WebSocket-Accept: ${accept}`, '', ''].join('\r\n'));
  return true;
}

/** @param {number} opcode @param {Buffer} payload */
export function encodeFrame(opcode, payload) {
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  header[0] = 0x80 | opcode; // FIN + opcode; server frames are never masked
  return Buffer.concat([header, payload]);
}

/** Parse as many complete client frames as `buf` holds.
 * @param {Buffer} buf @returns {{ frames: Array<{ opcode: number, payload: Buffer }>, rest: Buffer, error?: string }} */
export function decodeFrames(buf) {
  /** @type {Array<{ opcode: number, payload: Buffer }>} */
  const frames = [];
  let o = 0;
  while (buf.length - o >= 2) {
    const b0 = buf[o];
    const b1 = buf[o + 1];
    const masked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f;
    let p = o + 2;
    if (len === 126) {
      if (buf.length - p < 2) break;
      len = buf.readUInt16BE(p);
      p += 2;
    } else if (len === 127) {
      if (buf.length - p < 8) break;
      const big = buf.readBigUInt64BE(p);
      if (big > 1n << 20n) return { frames, rest: Buffer.alloc(0), error: 'frame too large' };
      len = Number(big);
      p += 8;
    }
    if (!masked) return { frames, rest: Buffer.alloc(0), error: 'client frames must be masked' };
    if (buf.length - p < 4 + len) break;
    const mask = buf.subarray(p, p + 4);
    p += 4;
    const payload = Buffer.from(buf.subarray(p, p + len));
    for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
    frames.push({ opcode: b0 & 0x0f, payload });
    o = p + len;
  }
  return { frames, rest: buf.subarray(o) };
}

/** One connected events client.
 * @param {import('node:stream').Duplex} socket @param {() => void} onClose */
export function wrapSocket(socket, onClose) {
  let buf = Buffer.alloc(0);
  let open = true;
  const close = () => {
    if (!open) return;
    open = false;
    onClose();
  };
  socket.on('data', (/** @type {Buffer} */ chunk) => {
    buf = Buffer.concat([buf, chunk]);
    const { frames, rest, error } = decodeFrames(buf);
    buf = rest;
    if (error) {
      socket.end(encodeFrame(0x8, Buffer.from([0x03, 0xea]))); // 1002 protocol error
      close();
      return;
    }
    for (const f of frames) {
      if (f.opcode === 0x8) {
        socket.end(encodeFrame(0x8, f.payload.subarray(0, 2)));
        close();
      } else if (f.opcode === 0x9) socket.write(encodeFrame(0xa, f.payload));
    }
  });
  socket.on('close', close);
  socket.on('error', close);
  return {
    get open() {
      return open;
    },
    /** @param {string} text */
    send(text) {
      if (open) socket.write(encodeFrame(0x1, Buffer.from(text, 'utf8')));
    },
    terminate() {
      if (open) socket.end(encodeFrame(0x8, Buffer.from([0x03, 0xe9]))); // 1001 going away
      close();
      socket.destroy();
    },
  };
}
