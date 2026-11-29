// Where things live, for both `npm start` (desktop/ inside the repo) and the packed portable
// folder (dist/win-unpacked/, anywhere on disk). The shell is a wrapper around the repo, not a
// copy of it: it serves the repo's Client/dist and runs the repo's Server/.venv, so a fresh
// `cd Client; npm run build` shows up on the next launch without repacking.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

/** The app's own package.json (inside app.asar when packed). */
export function readOwnPackage() {
  try {
    return JSON.parse(readFileSync(path.join(here, '..', 'package.json'), 'utf8'));
  } catch {
    return {};
  }
}

/** Repo root: WW_REPO_ROOT, else the path electron-builder baked in at pack time
 * (`wwRepoRoot`, see electron-builder.config.cjs), else desktop/.. when run from source. */
export function repoRoot() {
  if (process.env.WW_REPO_ROOT) return path.resolve(process.env.WW_REPO_ROOT);
  const baked = readOwnPackage().wwRepoRoot;
  if (baked && existsSync(baked)) return baked;
  return path.resolve(here, '..', '..');
}

/** The built client: WW_DIST_DIR, else <repo>/Client/dist. */
export function distDir(root = repoRoot()) {
  return process.env.WW_DIST_DIR ? path.resolve(process.env.WW_DIST_DIR) : path.join(root, 'Client', 'dist');
}

/** One key out of Client/.env - the file that decides where the browser sends requests. */
export function readClientEnv(root, key) {
  try {
    const text = readFileSync(path.join(root, 'Client', '.env'), 'utf8');
    const line = text.split(/\r?\n/).find((l) => l.trim().startsWith(`${key}=`));
    return line ? line.slice(line.indexOf('=') + 1).trim() : undefined;
  } catch {
    return undefined;
  }
}

/** Backend port: WW_API_PORT, else the port in Client/.env VITE_API_BASE_URL (what the built
 * client calls - there is no proxy), else 8009. Mirrors dev-backend.ps1's Get-ClientApiPort. */
export function apiPort(root = repoRoot()) {
  if (process.env.WW_API_PORT) return Number(process.env.WW_API_PORT);
  const url = readClientEnv(root, 'VITE_API_BASE_URL');
  const m = url ? /:\/\/[^/:]+:(\d+)/.exec(url) : null;
  return Number(m?.[1] ?? 8009);
}

/** The static server's port. 5180 is the top of the backend's CORS range (5173-5180). */
export function shellPort() {
  return Number(process.env.WW_SHELL_PORT ?? 5180);
}
