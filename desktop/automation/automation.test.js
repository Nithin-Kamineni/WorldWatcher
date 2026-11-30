// node --test desktop/automation   (no Electron needed: ipcMain and webContents are fakes)
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { devtoolsPortForLaunch, startAutomation } from './index.js';
import { hostAllowed, originAllowed, parseRect, tokenMatches } from './server.js';
import { decodeFrames, encodeFrame } from './websocket.js';

const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = /** @type {net.AddressInfo} */ (s.address());
      s.close(() => resolve(port));
    });
  });

/** ipcMain double: `handle` + `on`, and a way to call them as the renderer would. */
class FakeIpcMain extends EventEmitter {
  handlers = new Map();
  handle(ch, fn) {
    this.handlers.set(ch, fn);
  }
  removeHandler(ch) {
    this.handlers.delete(ch);
  }
  invoke(ch, ...args) {
    return this.handlers.get(ch)({}, ...args);
  }
}

/** webContents double that plays the renderer: answers automation:request like rendererHost does. */
class FakeWebContents {
  sent = [];
  constructor(ipc) {
    this.ipc = ipc;
  }
  isDestroyed() {
    return false;
  }
  send(channel, req) {
    this.sent.push({ channel, req });
    if (channel !== 'automation:request') return;
    // A page mid-reload: the message is lost (nothing registered to receive it).
    if (this.reloading) return;
    // The current renderer acks every request it receives (ED1ba 3).
    if (this.ackRequests) this.ipc.emit('automation:event', { sender: this }, { type: 'bridge.ack', data: { id: req.id } });
    setImmediate(() => {
      let res;
      if (req.method === 'schema') res = { id: req.id, ok: true, result: { commands: [{ name: 'stroke' }] } };
      else if (req.method === 'document') res = { id: req.id, ok: true, result: req.payload?.select?.includes('canvasRect') ? { canvasRect: { x: 10, y: 20, width: 300, height: 200 } } : { layers: [], select: req.payload?.select ?? null } };
      else if (req.method === 'command') {
        const bad = req.payload.commands.find((c) => c.name === 'fail');
        res = bad ? { id: req.id, ok: false, error: 'fail: boom', result: { ok: false } } : { id: req.id, ok: true, result: { ok: true, steps: 1, echo: req.payload } };
      }
      if (req.method === 'command' && req.payload.commands.some((c) => c.name === 'hang')) return; // never answers
      this.ipc.emit('automation:response', { sender: this }, res);
    });
  }
  async capturePage(rect) {
    this.lastRect = rect;
    return { isEmpty: () => false, toPNG: () => Buffer.from([0x89, 0x50, 0x4e, 0x47]) };
  }
}

/** @param {number} port @param {string} p @param {{ method?: string, headers?: Record<string, string>, body?: string }} [o] */
function req(port, p, o = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: p, method: o.method ?? 'GET', headers: { host: `127.0.0.1:${port}`, ...(o.headers ?? {}) } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        const type = String(res.headers['content-type'] ?? '');
        resolve({ status: res.statusCode, type, body: type.startsWith('application/json') ? JSON.parse(buf.toString('utf8')) : buf });
      });
    });
    r.on('error', reject);
    if (o.body) r.write(o.body);
    r.end();
  });
}

describe('server helpers', () => {
  it('token compare, Host/Origin loopback rules, rect parsing', () => {
    assert.equal(tokenMatches('abc', 'abc'), true);
    assert.equal(tokenMatches('abd', 'abc'), false);
    assert.equal(tokenMatches('', 'abc'), false);
    assert.equal(tokenMatches(null, 'abc'), false);
    assert.equal(hostAllowed('127.0.0.1:17890', 17890), true);
    assert.equal(hostAllowed('localhost:17890', 17890), true);
    assert.equal(hostAllowed('[::1]:17890', 17890), true);
    assert.equal(hostAllowed('evil.example:17890', 17890), false);
    assert.equal(hostAllowed('127.0.0.1:1', 17890), false);
    assert.equal(hostAllowed(undefined, 17890), false);
    assert.equal(originAllowed(undefined), true);
    assert.equal(originAllowed('http://localhost:5180'), true);
    assert.equal(originAllowed('https://evil.example'), false);
    assert.equal(originAllowed('null'), false);
    assert.deepEqual(parseRect('1,2,3.4,5'), { x: 1, y: 2, width: 3, height: 5 });
    assert.equal(parseRect(null), null);
    assert.throws(() => parseRect('1,2,3'));
  });

  it('websocket frames round-trip (masked client -> parsed)', () => {
    const payload = Buffer.from('hello');
    const mask = Buffer.from([1, 2, 3, 4]);
    const masked = Buffer.from(payload.map((b, i) => b ^ mask[i & 3]));
    const frame = Buffer.concat([Buffer.from([0x81, 0x80 | payload.length]), mask, masked]);
    const { frames, rest } = decodeFrames(Buffer.concat([frame, frame.subarray(0, 3)]));
    assert.equal(frames.length, 1);
    assert.equal(frames[0].payload.toString(), 'hello');
    assert.equal(rest.length, 3);
    const big = encodeFrame(1, Buffer.alloc(70000));
    assert.equal(big[1], 127);
  });
});

describe('startAutomation', () => {
  let dir;
  let ipc;
  let wc;
  let ctl;
  let port;
  let token;

  before(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'ww-automation-'));
    port = await freePort();
    ipc = new FakeIpcMain();
    wc = new FakeWebContents(ipc);
  });
  after(async () => {
    await ctl?.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  it('is off by default, with a persisted 256-bit token and no DevTools port', async () => {
    assert.equal(devtoolsPortForLaunch(dir), null);
    const stored = JSON.parse(readFileSync(path.join(dir, 'automation.json'), 'utf8'));
    assert.match(stored.token, /^[0-9a-f]{64}$/);
    assert.equal(stored.enabled, false);
    writeFileSync(path.join(dir, 'automation.json'), JSON.stringify({ ...stored, port }));
    ctl = await startAutomation({ ipcMain: ipc, getWebContents: () => wc, userDataDir: dir });
    const s = await ipc.invoke('automation:getSettings');
    assert.equal(s.enabled, false);
    assert.equal(s.token, stored.token);
    assert.equal(s.devtoolsPort, null);
    assert.equal(ctl.devtoolsPortForLaunch(), null);
    assert.equal(ctl.listeningPort, null);
    token = s.token;
  });

  it('enabling starts the server; restartRequired flags the CDP port', async () => {
    const s = await ipc.invoke('automation:setEnabled', true);
    assert.equal(s.enabled, true);
    assert.equal(s.restartRequired, true);
    assert.equal(s.devtoolsPort, null); // was off at launch
    assert.equal(ctl.listeningPort, port);
    assert.equal(devtoolsPortForLaunch(dir), 9339); // the NEXT launch opens it
  });

  it('health needs no token; everything else is 401 without the right one', async () => {
    const h = await req(port, '/automation/health');
    assert.equal(h.status, 200);
    assert.equal(h.body.ok, true);
    assert.equal((await req(port, '/automation/schema')).status, 401);
    assert.equal((await req(port, '/automation/schema', { headers: { authorization: 'Bearer nope' } })).status, 401);
    const ok = await req(port, '/automation/schema', { headers: { authorization: `Bearer ${token}` } });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body.result.commands, [{ name: 'stroke' }]);
  });

  it('rejects non-loopback Host and Origin (DNS rebinding)', async () => {
    const auth = { authorization: `Bearer ${token}` };
    assert.equal((await req(port, '/automation/schema', { headers: { ...auth, host: `evil.example:${port}` } })).status, 403);
    assert.equal((await req(port, '/automation/schema', { headers: { ...auth, origin: 'https://evil.example' } })).status, 403);
    assert.equal((await req(port, '/automation/schema', { headers: { ...auth, origin: 'http://localhost:5180' } })).status, 200);
  });

  it('command and document round-trip through IPC; failures are 400; every command is logged', async () => {
    const auth = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    const body = JSON.stringify({ commands: [{ name: 'layer.add', args: { kind: 'colourPaint' } }], label: 'Test' });
    const r = await req(port, '/automation/command', { method: 'POST', headers: auth, body });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.result.echo, JSON.parse(body));
    const last = wc.sent.at(-1);
    assert.equal(last.channel, 'automation:request');
    assert.equal(last.req.method, 'command');
    const f = await req(port, '/automation/command', { method: 'POST', headers: auth, body: JSON.stringify({ commands: [{ name: 'fail' }] }) });
    assert.equal(f.status, 400);
    assert.equal(f.body.error, 'fail: boom');
    const d = await req(port, '/automation/document?select=layers,camera', { headers: auth });
    assert.deepEqual(d.body.result.select, ['layers', 'camera']);
    const bad = await req(port, '/automation/command', { method: 'POST', headers: auth, body: '{nope' });
    assert.equal(bad.status, 400);
    const log = readFileSync(path.join(dir, 'automation.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.ok(log.some((e) => e.names?.[0] === 'layer.add' && e.ok === true));
    assert.ok(log.some((e) => e.names?.[0] === 'fail' && e.ok === false));
  });

  it('a renderer that never answers times out (504)', async () => {
    const auth = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    const r = await req(port, '/automation/command?timeoutMs=200', { method: 'POST', headers: auth, body: JSON.stringify({ commands: [{ name: 'hang' }] }) });
    assert.equal(r.status, 504);
  });

  it('a request sent during a reload is re-sent when the renderer is ready again (ED1ba 3)', async () => {
    const auth = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    wc.reloading = true;
    const pendingReq = req(port, '/automation/command?timeoutMs=5000', { method: 'POST', headers: auth, body: JSON.stringify({ commands: [{ name: 'layer.add' }] }) });
    await new Promise((r) => setTimeout(r, 150));
    wc.reloading = false;
    wc.ackRequests = true;
    ipc.emit('automation:event', { sender: wc }, { type: 'bridge.ready' });
    const r = await pendingReq;
    assert.equal(r.status, 200);
    assert.equal(r.body.result.echo.commands[0].name, 'layer.add');
  });

  it('a request the page received before reloading is answered 503 at once, not 504 later', async () => {
    const auth = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    const t0 = Date.now();
    const pendingReq = req(port, '/automation/command?timeoutMs=8000', { method: 'POST', headers: auth, body: JSON.stringify({ commands: [{ name: 'hang' }] }) });
    await new Promise((r) => setTimeout(r, 150));
    ipc.emit('automation:event', { sender: wc }, { type: 'bridge.ready' });
    const r = await pendingReq;
    assert.equal(r.status, 503);
    assert.match(r.body.error, /reloaded/);
    assert.ok(Date.now() - t0 < 4000);
    wc.ackRequests = false;
  });

  it('screenshot defaults to the canvas rect the renderer reports', async () => {
    const auth = { authorization: `Bearer ${token}` };
    const r = await req(port, '/automation/screenshot', { headers: auth });
    assert.equal(r.status, 200);
    assert.equal(r.type, 'image/png');
    assert.deepEqual(wc.lastRect, { x: 10, y: 20, width: 300, height: 200 });
    await req(port, '/automation/screenshot?rect=0,0,50,40', { headers: auth });
    assert.deepEqual(wc.lastRect, { x: 0, y: 0, width: 50, height: 40 });
  });

  it('WS /automation/events: token required, renderer events fan out', async () => {
    const denied = await new Promise((resolve) => {
      const r = http.request({ host: '127.0.0.1', port, path: '/automation/events', headers: { host: `127.0.0.1:${port}`, connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==', 'sec-websocket-version': '13' } });
      r.on('response', (res) => resolve(res.statusCode));
      r.on('upgrade', () => resolve(101));
      r.end();
    });
    assert.equal(denied, 401);

    const ws = new WebSocket(`ws://127.0.0.1:${port}/automation/events?token=${token}`);
    const messages = [];
    await new Promise((resolve, reject) => {
      ws.onmessage = (m) => {
        messages.push(JSON.parse(String(m.data)));
        if (messages.length === 1) ipc.emit('automation:event', { sender: wc }, { type: 'doc.changed', data: { writeSeq: 3 } });
        if (messages.length === 2) resolve();
      };
      ws.onerror = reject;
    });
    assert.equal(messages[0].type, 'hello');
    assert.equal(messages[1].type, 'doc.changed');
    assert.deepEqual(messages[1].data, { writeSeq: 3 });
    ws.close();
  });

  it('resetToken invalidates the old token; disabling stops listening', async () => {
    const s = await ipc.invoke('automation:resetToken');
    assert.notEqual(s.token, token);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal((await req(port, '/automation/schema', { headers: { authorization: `Bearer ${token}` } })).status, 401);
    assert.equal((await req(port, '/automation/schema', { headers: { authorization: `Bearer ${s.token}` } })).status, 200);
    const off = await ipc.invoke('automation:setEnabled', false);
    assert.equal(off.enabled, false);
    assert.equal(off.restartRequired, false);
    assert.equal(ctl.listeningPort, null);
    await assert.rejects(req(port, '/automation/health'));
    assert.ok(existsSync(path.join(dir, 'automation.json')));
  });
});
