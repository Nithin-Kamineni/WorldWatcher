import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { test as base, expect } from '@playwright/test';

/** The `test` every spec imports. It stubs the calls that leave this machine (the Home
 * dashboard's GitHub / Docker Hub widgets go through /api/external/*), so a run never fails
 * because GitHub rate-limited us - repeated runs hit its 60 requests/hour limit and the
 * widget logged a console error. Stubs live in tests/stubs/. */
const here = path.dirname(fileURLToPath(import.meta.url));
const stub = (name: string) => readFileSync(path.join(here, 'stubs', name), 'utf8');

export const test = base.extend({
  page: async ({ page }, use, testInfo) => {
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
  },
});

export { expect };
