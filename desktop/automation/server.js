// The automation bridge's HTTP + WebSocket server (Plan/04 s2.3, Phase 1b). Plain node:http, so
// it is testable without Electron: everything Electron-specific (the renderer round trip, the
// screenshot) comes in as functions.
//
//   GET  /automation/health                 no token: { ok, enabled, version }
//   GET  /automation/schema                 every command + its JSON schema
//   POST /automation/command                { commands: [{ name, args }], label? } - one undo step
//   GET  /automation/document?select=a,b    the document query
//   GET  /automation/screenshot?rect=x,y,w,h  PNG (default: the editor canvas)
//   WS   /automation/events                 doc changes, save status, export progress, errors
//
// Safety: 127.0.0.1 only; `Authorization: Bearer <token>` on everything but health (WS may pass
// ?token= since browsers can't set headers on a WebSocket), compared in constant time; Host and
// Origin must be loopback, which stops a web page from reaching it through DNS rebinding.
import { createHash, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import { acceptUpgrade, wrapSocket } from './websocket.js';

export const API_VERSION = 1;
const MAX_BODY = 8 * 1024 * 1024;
const QUERY_TIMEOUT_MS = 15_000;
const COMMAND_TIMEOUT_MS = 300_000;
const MAX_TIMEOUT_MS = 30 * 60_000;
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

export class BridgeError extends Error {
  /** @param {number} status @param {string} message @param {unknown} [result] */
  constructor(status, message, result) {
    super(message);
    this.status = status;
    this.result = result;
  }
}

/** Constant-time token check (hashing first makes the lengths equal).
 * @param {string | null | undefined} given @param {string} expected */
export function tokenMatches(given, expected) {
  if (!given || !expected) return false;
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

/** @param {string | undefined} hostHeader @param {number} port */
export function hostAllowed(hostHeader, port) {
  if (!hostHeader) return false;
  const m = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(hostHeader.trim().toLowerCase());
  if (!m) return false;
  return LOOPBACK.has(m[1]) && (m[2] === undefined ? port === 80 : Number(m[2]) === port);
}

/** No Origin (curl, node, the shell) is fine; a browser Origin must itself be loopback.
 * @param {string | undefined} origin */
export function originAllowed(origin) {
  if (origin === undefined) return true;
  try {
    const u = new URL(origin);
    return LOOPBACK.has(u.hostname.toLowerCase()) || LOOPBACK.has(`[${u.hostname.toLowerCase()}]`);
  } catch {
    return false;
  }
}

/** @param {string | null} raw @returns {{ x: number, y: number, width: number, height: number } | null} */
export function parseRect(raw) {
  if (!raw) return null;
  const parts = raw.split(',').map((s) => Number(s.trim()));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) throw new BridgeError(400, 'rect must be x,y,width,height');
  const [x, y, width, height] = parts.map((n) => Math.round(n));
  if (width <= 0 || height <= 0) throw new BridgeError(400, 'rect width and height must be positive');
  return { x, y, width, height };
}

/**
 * @typedef {{ ok: boolean, result?: unknown, error?: string }} RendererResponse
 * @typedef {{
 *   host?: string,
 *   port: number,
 *   getToken: () => string,
 *   request: (method: 'schema' | 'command' | 'document', payload: unknown, timeoutMs: number) => Promise<RendererResponse>,
 *   capture: (rect: { x: number, y: number, width: number, height: number } | null) => Promise<Buffer>,
 *   logCommand?: (entry: Record<string, unknown>) => void,
 *   log?: (m: string) => void,
 * }} ServerOptions
 */

/** @param {ServerOptions} opts */
export function createAutomationServer(opts) {
  const host = opts.host ?? '127.0.0.1';
  /** @type {Set<ReturnType<typeof wrapSocket>>} */
  const clients = new Set();
  let boundPort = opts.port;

  /** @param {http.ServerResponse} res @param {number} status @param {unknown} body */
  const json = (res, status, body) => {
    const text = JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(text) });
    res.end(text);
  };

  /** @param {http.IncomingMessage} req */
  const readBody = (req) =>
    new Promise((resolve, reject) => {
      /** @type {Buffer[]} */
      const chunks = [];
      let size = 0;
      req.on('data', (/** @type {Buffer} */ c) => {
        size += c.length;
        if (size > MAX_BODY) {
          reject(new BridgeError(413, `body over ${MAX_BODY} bytes`));
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });

  /** @param {http.IncomingMessage} req @param {URL} url @param {boolean} allowQueryToken */
  const authorized = (req, url, allowQueryToken) => {
    const header = req.headers.authorization;
    const bearer = typeof header === 'string' && /^Bearer\s+/i.test(header) ? header.replace(/^Bearer\s+/i, '').trim() : null;
    const given = bearer ?? (allowQueryToken ? url.searchParams.get('token') : null);
    return tokenMatches(given, opts.getToken());
  };

  /** @param {URL} url @param {number} fallback */
  const timeoutFrom = (url, fallback) => {
    const t = Number(url.searchParams.get('timeoutMs'));
    return Number.isFinite(t) && t > 0 ? Math.min(MAX_TIMEOUT_MS, t) : fallback;
  };

  /** Renderer answer -> HTTP. @param {http.ServerResponse} res @param {RendererResponse} r */
  const relay = (res, r) => (r.ok ? json(res, 200, { ok: true, result: r.result }) : json(res, 400, { ok: false, error: r.error ?? 'failed', result: r.result }));

  /** @param {http.IncomingMessage} req @param {http.ServerResponse} res */
  async function handle(req, res) {
    if (!hostAllowed(req.headers.host, boundPort) || !originAllowed(req.headers.origin)) return json(res, 403, { ok: false, error: 'loopback only' });
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${boundPort}`);
    const route = `${req.method} ${url.pathname.replace(/\/+$/, '')}`;
    if (route === 'GET /automation/health') return json(res, 200, { ok: true, enabled: true, version: API_VERSION });
    if (!url.pathname.startsWith('/automation/')) return json(res, 404, { ok: false, error: 'not found' });
    if (!authorized(req, url, false)) return json(res, 401, { ok: false, error: 'missing or wrong bearer token (Settings > Automation)' });

    switch (route) {
      case 'GET /automation/schema':
        return relay(res, await opts.request('schema', undefined, timeoutFrom(url, QUERY_TIMEOUT_MS)));
      case 'GET /automation/document': {
        const select = url.searchParams.get('select');
        return relay(res, await opts.request('document', { select: select ? select.split(',').map((s) => s.trim()).filter(Boolean) : undefined }, timeoutFrom(url, QUERY_TIMEOUT_MS)));
      }
      case 'POST /automation/command': {
        const text = await readBody(req);
        let body;
        try {
          body = JSON.parse(text || '{}');
        } catch {
          throw new BridgeError(400, 'body is not JSON');
        }
        const payload = Array.isArray(body) ? { commands: body } : body;
        const names = Array.isArray(payload?.commands) ? payload.commands.map((/** @type {{ name?: unknown }} */ c) => c?.name) : payload?.name ? [payload.name] : [];
        const t0 = Date.now();
        try {
          const r = await opts.request('command', payload, timeoutFrom(url, COMMAND_TIMEOUT_MS));
          opts.logCommand?.({ names, label: payload?.label, ok: r.ok, error: r.error, ms: Date.now() - t0, args: payload?.commands ?? payload });
          return relay(res, r);
        } catch (e) {
          opts.logCommand?.({ names, ok: false, error: e instanceof Error ? e.message : String(e), ms: Date.now() - t0 });
          throw e;
        }
      }
      case 'GET /automation/screenshot': {
        let rect = parseRect(url.searchParams.get('rect'));
        if (!rect) {
          const r = await opts.request('document', { select: ['canvasRect'] }, QUERY_TIMEOUT_MS);
          const canvas = r.ok ? /** @type {{ canvasRect?: { x: number, y: number, width: number, height: number } | null }} */ (r.result)?.canvasRect : null;
          rect = canvas ?? null; // no editor open: the whole window
        }
        const png = await opts.capture(rect);
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store', 'Content-Length': png.length });
        return res.end(png);
      }
      default:
        return json(res, 404, { ok: false, error: `no route ${route}` });
    }
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((/** @type {unknown} */ e) => {
      const status = e instanceof BridgeError ? e.status : 500;
      if (!res.headersSent) json(res, status, { ok: false, error: e instanceof Error ? e.message : String(e), ...(e instanceof BridgeError && e.result !== undefined ? { result: e.result } : {}) });
      else res.destroy();
    });
  });
  server.headersTimeout = 10_000;
  server.requestTimeout = MAX_TIMEOUT_MS + 10_000;

  server.on('upgrade', (req, socket) => {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${boundPort}`);
    const deny = (/** @type {number} */ status, /** @type {string} */ text) => socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    if (!hostAllowed(req.headers.host, boundPort) || !originAllowed(req.headers.origin)) return deny(403, 'Forbidden');
    if (url.pathname.replace(/\/+$/, '') !== '/automation/events') return deny(404, 'Not Found');
    if (!authorized(req, url, true)) return deny(401, 'Unauthorized');
    if (!acceptUpgrade(req, socket)) return;
    const client = wrapSocket(socket, () => clients.delete(client));
    clients.add(client);
    client.send(JSON.stringify({ type: 'hello', data: { version: API_VERSION } }));
  });

  return {
    /** Start listening; resolves with the bound port (opts.port 0 = any free one, for tests). */
    listen() {
      return new Promise((resolve, reject) => {
        const onError = (/** @type {Error} */ e) => reject(e);
        server.once('error', onError);
        server.listen(opts.port, host, () => {
          server.off('error', onError);
          const addr = server.address();
          boundPort = typeof addr === 'object' && addr ? addr.port : opts.port;
          opts.log?.(`listening on http://${host}:${boundPort}/automation`);
          resolve(boundPort);
        });
      });
    },
    close() {
      for (const c of clients) c.terminate();
      clients.clear();
      return new Promise((resolve) => {
        server.close(() => resolve(undefined));
        server.closeAllConnections?.();
      });
    },
    /** Fan an event out to every WS client. @param {unknown} event */
    broadcast(event) {
      if (!clients.size) return;
      const text = JSON.stringify(event);
      for (const c of clients) c.send(text);
    },
    get port() {
      return boundPort;
    },
    get clientCount() {
      return clients.size;
    },
  };
}
