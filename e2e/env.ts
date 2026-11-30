import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

/** Where the app and API live.
 * - Default: the suite starts its own servers (production build on TEST_APP_PORT, a
 *   single-process backend on TEST_API_PORT) - fastest, and it tests the code on disk.
 *   TEST_APP_PORT sits inside the backend's default CORS range (5173-5180).
 * - E2E_BASE_URL set: test the servers already running (e.g. `npm run dev` on 5173).
 *   The API then comes from Client/.env, the same file the client reads, so a backend port
 *   move (CLAUDE.md "Ports") can never leave the tests behind. E2E_API_URL overrides it. */
const here = path.dirname(fileURLToPath(import.meta.url));

function readClientEnv(key: string): string | undefined {
  try {
    const text = readFileSync(path.join(here, '..', 'Client', '.env'), 'utf8');
    const line = text.split(/\r?\n/).find((l) => l.startsWith(`${key}=`));
    return line?.slice(key.length + 1).trim();
  } catch {
    return undefined;
  }
}

// Overridable so two suites can run side by side (both must stay in the CORS range 5173-5180).
export const TEST_APP_PORT = Number(process.env.E2E_APP_PORT ?? 5179);
export const TEST_API_PORT = Number(process.env.E2E_API_PORT ?? 8019);
/** Where the production build for vite preview goes; per-suite so parallel runs don't clobber it. */
export const APP_BUILD_DIR = process.env.E2E_BUILD_DIR ?? '.app-build';
export const OWN_SERVERS = !process.env.E2E_BASE_URL;

export const BASE_URL = process.env.E2E_BASE_URL ?? `http://localhost:${TEST_APP_PORT}`;
export const API_URL = (
  process.env.E2E_API_URL ??
  (OWN_SERVERS ? `http://127.0.0.1:${TEST_API_PORT}/api` : (readClientEnv('VITE_API_BASE_URL') ?? 'http://127.0.0.1:8009/api'))
).replace(/\/$/, '');
