import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { test as base, expect, type ElectronApplication } from '@playwright/test';
import { launchShell, shellPage } from './desktop/launch';

/** The `test` every spec imports. It stubs the calls that leave this machine (the Home
 * dashboard's GitHub / Docker Hub widgets go through /api/external/*), so a run never fails
 * because GitHub rate-limited us - repeated runs hit its 60 requests/hour limit and the
 * widget logged a console error. Stubs live in tests/stubs/. */
const here = path.dirname(fileURLToPath(import.meta.url));
const stub = (name: string) => readFileSync(path.join(here, 'stubs', name), 'utf8');

export const test = base.extend<object, { shellApp: ElectronApplication | null }>({
  // The `desktop` / `desktop-perf` projects (playwright.desktop.config.ts) run specs inside WorldWatcher Desktop:
  // one shell per worker, and `page` below becomes its window - so a flow spec runs unchanged.
  shellApp: [
    async ({}, use, workerInfo) => {
      if (!workerInfo.project.name.startsWith('desktop')) {
        await use(null);
        return;
      }
      const app = await launchShell();
      await use(app);
      await app.close();
    },
    { scope: 'worker', auto: true },
  ],
  page: async ({ page: browserPage, shellApp }, use, testInfo) => {
    const page = shellApp ? await shellPage(shellApp) : browserPage;
    // A browser test starts on a blank page; the shell's one window still holds the last test's
    // app (an editor whose project its teardown just deleted, which then redirects - aborting
    // this test's first goto). Start from the app root (the shell's own origin) instead.
    if (shellApp) await page.goto('/');
    // The play map (Pixi) asks "Use this PC's graphics card?" on first use and the modal would
    // swallow clicks: remember "allowed". Merged, not replaced, so a test's own seeding survives.
    // Not in the perf projects: they seed it themselves, and one of them tests that dialog.
    if (!testInfo.project.name.startsWith('perf')) await page.context().addInitScript(() => {
      const key = 'worldwatcher-editor-ui';
      let rec: { state?: Record<string, unknown>; version?: number } = {};
      try {
        rec = JSON.parse(localStorage.getItem(key) ?? '{}');
      } catch {
        rec = {};
      }
      rec.state = { rememberedConsent: 'allowed', ...(rec.state ?? {}) };
      rec.version = 1;
      localStorage.setItem(key, JSON.stringify(rec));
    });
    await page.route('**/api/external/github/**', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: stub('github.json') }),
    );
    await page.route('**/api/external/dockerhub/**', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: stub('dockerhub.json') }),
    );
    await use(page);
    // The shell window outlives the test (one per worker): drop this test's routes.
    if (shellApp) await page.unrouteAll({ behavior: 'ignoreErrors' });
  },
});

export { expect };
