import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron, type ElectronApplication, type Page } from '@playwright/test';

/** Launching WorldWatcher Desktop (desktop/) for the `desktop` project (playwright.desktop.config.ts).
 *
 * The shell is pointed at the suite's own build and ports, and supervises the backend itself:
 *   WW_DIST_DIR   = the build desktop-setup.ts made (API baked in as localhost:E2E_API_PORT)
 *   WW_API_PORT   = E2E_API_PORT (8018) - nothing runs there first, so the shell SPAWNS uvicorn
 *   WW_SHELL_PORT = E2E_APP_PORT (5177, inside the backend's CORS range 5173-5180)
 *   WW_USER_DATA_DIR = a fresh temp profile, so the DM's own running shell (single-instance lock,
 *                      window state, OPFS, localStorage) is never touched. */
const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..', '..');
export const DESKTOP_DIR = path.join(repo, 'desktop');
export const SHELL_PORT = Number(process.env.E2E_APP_PORT ?? 5177);
export const SHELL_API_PORT = Number(process.env.E2E_API_PORT ?? 8018);
export const SHELL_ORIGIN = `http://localhost:${SHELL_PORT}`;
export const SHELL_BUILD_DIR = path.resolve(here, '..', '..', process.env.E2E_BUILD_DIR ?? '.app-build-desktop');

export async function launchShell(extraEnv: Record<string, string> = {}): Promise<ElectronApplication> {
  const userData = mkdtempSync(path.join(os.tmpdir(), 'ww-desktop-e2e-'));
  return _electron.launch({
    executablePath: path.join(DESKTOP_DIR, 'node_modules', 'electron', 'dist', 'electron.exe'),
    args: [DESKTOP_DIR],
    cwd: DESKTOP_DIR,
    env: {
      ...(process.env as Record<string, string>),
      WW_DIST_DIR: SHELL_BUILD_DIR,
      WW_API_PORT: String(SHELL_API_PORT),
      WW_SHELL_PORT: String(SHELL_PORT),
      WW_USER_DATA_DIR: userData,
      // One window serves every test: navigating away from a dirty editor must not stop on the
      // shell's "Leave this page?" dialog (main.js will-prevent-unload).
      WW_LEAVE_UNSAVED: '1',
      ...extraEnv,
    },
    timeout: 60_000,
  });
}

const patched = new WeakSet<Page>();

/** The shell's main window once it has left the "Starting…" page for the app. Electron contexts
 * have no `baseURL`, so `goto` is taught to resolve relative URLs against the shell origin - which
 * is what lets the ordinary flow specs (`page.goto(scratch.worldUrl(...))`) run unchanged. */
export async function shellPage(app: ElectronApplication): Promise<Page> {
  let page = app.windows().find((w) => w.url().startsWith(SHELL_ORIGIN)) ?? (await app.firstWindow());
  // The backend may need a while to come up (a cold uvicorn + DB connect).
  await page.waitForURL((u) => u.origin === SHELL_ORIGIN, { timeout: 60_000 });
  page = app.windows().find((w) => w.url().startsWith(SHELL_ORIGIN)) ?? page;
  if (!patched.has(page)) {
    // The browser projects run at a 1600x900 viewport; flows that click at fixed positions or
    // measure handles assume it, so the shell window's CONTENT area is pinned to the same size.
    await app.evaluate(({ BrowserWindow }) => {
      for (const w of BrowserWindow.getAllWindows()) {
        if (w.isMaximized()) w.unmaximize();
        w.setContentSize(1600, 900);
      }
    });
    // One window serves every test, so the next test's first goto leaves the previous test's
    // dirty editor. Its beforeunload handler then races Playwright's CDP dialog handling against
    // Electron's will-prevent-unload ("Protocol error (Page.handleJavaScriptDialog)"). A browser
    // test never meets it - its page just closes - so shell test pages don't register one.
    await page.context().addInitScript(() => {
      const add = EventTarget.prototype.addEventListener;
      EventTarget.prototype.addEventListener = function (this: EventTarget, type: string, ...rest: unknown[]) {
        if (type === 'beforeunload') return;
        return (add as (...a: unknown[]) => void).call(this, type, ...rest);
      } as typeof add;
    });
    const goto = page.goto.bind(page);
    page.goto = ((url: string, options?: Parameters<Page['goto']>[1]) => goto(new URL(url, SHELL_ORIGIN).href, options)) as Page['goto'];
    patched.add(page);
  }
  return page;
}
