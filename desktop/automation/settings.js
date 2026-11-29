// Automation bridge settings, persisted in <userData>/automation.json (Phase 1b).
//
//   { "enabled": false, "port": 17890, "devtoolsPort": 9339, "token": "<64 hex chars>" }
//
// Off by default. The token is 256 random bits, made on first read and kept until reset from
// Settings > Automation. Everything here is synchronous on purpose: the shell asks for the
// DevTools port before Electron is ready, when nothing may be awaited.
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const DEFAULT_PORT = 17890;
export const DEFAULT_DEVTOOLS_PORT = 9339;
export const SETTINGS_FILE = 'automation.json';

export function newToken() {
  return randomBytes(32).toString('hex');
}

/** @param {unknown} n @param {number} fallback */
function port(n, fallback) {
  return Number.isInteger(n) && /** @type {number} */ (n) > 0 && /** @type {number} */ (n) < 65536 ? /** @type {number} */ (n) : fallback;
}

/** @typedef {{ enabled: boolean, port: number, devtoolsPort: number, token: string }} StoredSettings */

/** Read (and complete) the stored settings. A missing or broken file means the defaults, with a
 * fresh token that is written back so it stays stable.
 * @param {string} userDataDir @returns {StoredSettings} */
export function readSettings(userDataDir) {
  const file = path.join(userDataDir, SETTINGS_FILE);
  /** @type {Record<string, unknown>} */
  let raw = {};
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
    if (!raw || typeof raw !== 'object') raw = {};
  } catch {
    raw = {};
  }
  const token = typeof raw.token === 'string' && /^[0-9a-f]{64}$/.test(raw.token) ? raw.token : null;
  const settings = {
    enabled: raw.enabled === true,
    port: port(raw.port, DEFAULT_PORT),
    devtoolsPort: port(raw.devtoolsPort, DEFAULT_DEVTOOLS_PORT),
    token: token ?? newToken(),
  };
  if (!token) writeSettings(userDataDir, settings);
  return settings;
}

/** Atomic write (temp file + rename), so a crash mid-write never leaves a half file.
 * @param {string} userDataDir @param {StoredSettings} settings */
export function writeSettings(userDataDir, settings) {
  mkdirSync(userDataDir, { recursive: true });
  const file = path.join(userDataDir, SETTINGS_FILE);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(settings, null, 2) + '\n', { mode: 0o600 });
  renameSync(tmp, file);
}

/** The Chrome DevTools Protocol port to open at launch: only when the bridge is enabled.
 * Safe to call before Electron is ready.
 * @param {string} userDataDir @returns {number | null} */
export function devtoolsPortForLaunch(userDataDir) {
  try {
    const s = readSettings(userDataDir);
    return s.enabled ? s.devtoolsPort : null;
  } catch {
    return null;
  }
}
