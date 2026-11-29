// A tiny static server for Client/dist on http://localhost:<port>.
//
// Not file://: BrowserRouter needs real paths (and a fallback to index.html for client routes),
// and OPFS (the editor's crash journal) needs a secure context - localhost is one, file:// is not.
// The origin also has to be stable across launches, because OPFS and localStorage are keyed to it.
import { createReadStream, promises as fsp } from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

/** @param {string} file */
async function statFile(file) {
  try {
    const st = await fsp.stat(file);
    return st.isFile() ? st : null;
  } catch {
    return null;
  }
}

/**
 * @param {{ root: string; port: number; log: (m: string) => void }} opts
 * @returns {Promise<{ origin: string; close: () => Promise<void> }>}
 */
export async function startStaticServer({ root, port, log }) {
  const rootResolved = path.resolve(root);

  /** @type {http.RequestListener} */
  const handler = async (req, res) => {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { Allow: 'GET, HEAD' }).end();
        return;
      }
      const url = new URL(req.url ?? '/', 'http://localhost');
      let rel = decodeURIComponent(url.pathname);
      const file = path.resolve(rootResolved, '.' + rel);
      if (file !== rootResolved && !file.startsWith(rootResolved + path.sep)) {
        res.writeHead(403).end();
        return;
      }
      let target = file;
      let st = await statFile(target);
      // SPA fallback: a path with no extension is a client route (/w/eboron/c/...), so it gets
      // index.html. A missing /assets/x.js is a real 404 - serving HTML there would hide a stale build.
      if (!st && !path.extname(rel)) {
        target = path.join(rootResolved, 'index.html');
        st = await statFile(target);
        rel = '/index.html';
      }
      if (!st) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
        return;
      }
      const ext = path.extname(target).toLowerCase();
      // Vite's hashed bundles never change; index.html must always be re-read so a rebuild shows up.
      const immutable = rel.startsWith('/assets/') && ext !== '.html';
      res.writeHead(200, {
        'Content-Type': MIME[ext] ?? 'application/octet-stream',
        'Content-Length': st.size,
        'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
        'X-Content-Type-Options': 'nosniff',
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      createReadStream(target).on('error', () => res.destroy()).pipe(res);
    } catch (e) {
      log(`static server error: ${String(e)}`);
      if (!res.headersSent) res.writeHead(500).end();
      else res.destroy();
    }
  };

  // Chromium resolves "localhost" to both 127.0.0.1 and ::1, so listen on both. ::1 is optional
  // (IPv6 can be disabled); 127.0.0.1 is not.
  const servers = [];
  const listen = (host) =>
    new Promise((resolve, reject) => {
      const srv = http.createServer(handler);
      srv.once('error', reject);
      srv.listen(port, host, () => {
        srv.off('error', reject);
        servers.push(srv);
        resolve(srv);
      });
    });
  await listen('127.0.0.1');
  try {
    await listen('::1');
  } catch (e) {
    log(`static server: ::1 not available (${e?.code ?? e}); IPv4 only`);
  }
  log(`static server: ${rootResolved} on http://localhost:${port}`);
  return {
    origin: `http://localhost:${port}`,
    close: () => Promise.all(servers.map((s) => new Promise((r) => s.close(() => r(undefined))))).then(() => undefined),
  };
}
