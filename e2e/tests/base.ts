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
  page: async ({ page }, use) => {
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
