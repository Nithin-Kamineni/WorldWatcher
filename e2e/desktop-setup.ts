import { execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SHELL_API_PORT, SHELL_BUILD_DIR, DESKTOP_DIR } from './tests/desktop/launch';

/** Global setup for playwright.desktop.config.ts: build the client with the API baked in as the
 * port the shell will supervise, into a build dir of this suite's own. Always rebuilds (a stale
 * build would test yesterday's code) unless E2E_SKIP_BUILD=1. */
const here = path.dirname(fileURLToPath(import.meta.url));

export default async function desktopSetup() {
  if (!existsSync(path.join(DESKTOP_DIR, 'node_modules', 'electron', 'dist', 'electron.exe'))) {
    throw new Error('Electron is not installed: cd desktop; npm install');
  }
  if (process.env.E2E_SKIP_BUILD === '1' && existsSync(path.join(SHELL_BUILD_DIR, 'index.html'))) return;
  execSync(`npx vite build --outDir "${SHELL_BUILD_DIR}" --emptyOutDir --logLevel warn`, {
    cwd: path.join(here, '..', 'Client'),
    stdio: 'inherit',
    env: {
      ...process.env,
      VITE_API_BASE_URL: `http://127.0.0.1:${SHELL_API_PORT}/api`,
      VITE_WS_BASE_URL: `ws://127.0.0.1:${SHELL_API_PORT}/ws`,
      // Same as the browser e2e build (playwright.config.ts): /editor-spike and the
      // `window.worldwatcher.automation` fallback the automation flow drives.
      VITE_EDITOR_SPIKE: '1',
    },
  });
}
