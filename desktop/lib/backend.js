// Backend supervision - scripts/dev-backend.ps1's behaviour, owned by the shell so the app is one
// double-click (Phase 1b):
//  - the port comes from Client/.env (lib/paths.js apiPort), so it cannot drift from the client;
//  - if something already answers on that port (dev-backend.ps1, a terminal uvicorn), ADOPT it and
//    never kill it;
//  - otherwise spawn Server/.venv's python -m uvicorn WITHOUT --reload (CLAUDE.md "Ports": a
//    --reload child inherits the socket and outlives its parent), restart it whenever it exits with
//    backoff (2 s doubling, capped at 30 s, reset after a stable minute), log to
//    Server/logs/desktop-backend.log;
//  - on quit, kill the spawned process TREE (taskkill /T /F).
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync, closeSync, appendFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';

const BACKOFF_START_MS = 2_000;
const BACKOFF_CAP_MS = 30_000;
const STABLE_MS = 60_000;
const POLL_MS = 5_000;

/** @param {number} port @returns {Promise<'healthy' | 'listening' | 'down'>} */
export async function probeBackend(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2_500) });
    return res.ok ? 'healthy' : 'listening'; // 500 = up, but Postgres isn't
  } catch {
    // Nothing answered HTTP in time. Something may still hold the port (a wedged process); a
    // spawn would then just fail to bind, so treat a live TCP listener as "listening".
    return (await tcpOpen(port)) ? 'listening' : 'down';
  }
}

/** @param {number} port */
function tcpOpen(port) {
  return new Promise((resolve) => {
    const sock = net.connect({ port, host: '127.0.0.1' });
    const done = (/** @type {boolean} */ v) => {
      sock.destroy();
      resolve(v);
    };
    sock.setTimeout(1_000, () => done(false));
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
  });
}

/**
 * @param {{ repoRoot: string; port: number; log: (m: string) => void }} opts
 */
export function createBackendSupervisor({ repoRoot, port, log: shellLog }) {
  const serverDir = path.join(repoRoot, 'Server');
  const python = path.join(serverDir, '.venv', 'Scripts', 'python.exe');
  const logDir = path.join(serverDir, 'logs');
  const logFile = path.join(logDir, 'desktop-backend.log');

  const state = { port, running: false, restarts: 0, adopted: false, logFile };
  /** @type {import('node:child_process').ChildProcess | null} */
  let child = null;
  let stopping = false;
  let backoff = BACKOFF_START_MS;
  /** @type {NodeJS.Timeout | null} */
  let pollTimer = null;
  /** @type {NodeJS.Timeout | null} */
  let restartTimer = null;
  let adoptedMisses = 0;

  const log = (/** @type {string} */ m) => {
    shellLog(`backend: ${m}`);
    try {
      mkdirSync(logDir, { recursive: true });
      appendFileSync(logFile, `${new Date().toISOString()} [shell] ${m}\n`);
    } catch {
      /* the log is best-effort */
    }
  };

  function spawnOnce() {
    if (stopping) return;
    if (!existsSync(python)) {
      // A bare `uvicorn` would run under the pyenv global Python and fail on imports (CLAUDE.md).
      log(`missing ${python} - create the venv first. Not starting the backend.`);
      return;
    }
    mkdirSync(logDir, { recursive: true });
    const fd = openSync(logFile, 'a');
    const args = ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', String(port)];
    log(`starting: ${python} ${args.join(' ')} (cwd ${serverDir})`);
    const startedAt = Date.now();
    const proc = spawn(python, args, { cwd: serverDir, stdio: ['ignore', fd, fd], windowsHide: true, env: { ...process.env, PYTHONUNBUFFERED: '1' } });
    closeSync(fd); // the child holds its own handle
    child = proc;
    proc.once('error', (e) => log(`spawn failed: ${String(e)}`));
    proc.once('exit', (code, signal) => {
      if (child === proc) child = null;
      state.running = false;
      if (stopping) return;
      const ranMs = Date.now() - startedAt;
      if (ranMs >= STABLE_MS) backoff = BACKOFF_START_MS; // it was healthy for a while: come back fast
      const wait = backoff;
      // Dying immediately usually means Postgres is not up (the lifespan opens a connection first).
      log(`uvicorn exited (code ${code ?? signal}) after ${Math.round(ranMs / 1000)} s; restarting in ${wait / 1000} s${ranMs < 10_000 ? ' - died at startup: Postgres down? see the traceback above' : ''}`);
      backoff = Math.min(backoff * 2, BACKOFF_CAP_MS);
      state.restarts += 1;
      restartTimer = setTimeout(() => {
        restartTimer = null;
        void ensure();
      }, wait);
    });
  }

  /** Adopt whatever holds the port, or spawn one. */
  async function ensure() {
    if (stopping || child) return;
    const probe = await probeBackend(port);
    if (probe !== 'down') {
      if (!state.adopted) log(`port ${port} is already served (${probe}); adopting it - the shell will not stop it`);
      state.adopted = true;
      state.running = probe === 'healthy';
      return;
    }
    state.adopted = false;
    spawnOnce();
  }

  async function poll() {
    if (stopping) return;
    const probe = await probeBackend(port);
    state.running = probe === 'healthy';
    if (state.adopted) {
      // The adopted backend went away entirely (no listener for ~15 s): take over. A
      // dev-backend.ps1 supervisor that comes back later just fails to bind and backs off.
      adoptedMisses = probe === 'down' ? adoptedMisses + 1 : 0;
      if (adoptedMisses >= 3) {
        log(`adopted backend on ${port} is gone; starting our own`);
        adoptedMisses = 0;
        state.adopted = false;
        spawnOnce();
      }
    }
  }

  return {
    status: () => ({ ...state }),
    async start() {
      await ensure();
      pollTimer = setInterval(() => void poll(), POLL_MS);
    },
    /** Resolves true once /health answers ok, false after `timeoutMs`. */
    async waitHealthy(timeoutMs = 20_000) {
      const end = Date.now() + timeoutMs;
      while (Date.now() < end) {
        if ((await probeBackend(port)) === 'healthy') {
          state.running = true;
          return true;
        }
        await new Promise((r) => setTimeout(r, 400));
      }
      return false;
    },
    /** Synchronous so it can run from 'will-quit' / process 'exit'. Never touches an adopted backend. */
    stop() {
      stopping = true;
      if (pollTimer) clearInterval(pollTimer);
      if (restartTimer) clearTimeout(restartTimer);
      const proc = child;
      child = null;
      if (proc?.pid && proc.exitCode === null) {
        log(`stopping uvicorn tree (pid ${proc.pid})`);
        spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      }
      state.running = false;
    },
  };
}
