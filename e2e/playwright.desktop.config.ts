import { defineConfig } from '@playwright/test';

/** `npm run desktop`: specs inside WorldWatcher Desktop (desktop/, Phase 1b).
 *
 * Its own config because the main one's webServer starts a backend and a vite preview, and here
 * the SHELL is the server: it serves the build itself and spawns + supervises the backend (that is
 * part of what is under test). desktop-setup.ts only builds the client.
 *
 * Ports: E2E_APP_PORT (default 5177) is the shell's static server, E2E_API_PORT (default 8018)
 * the backend it spawns; E2E_BUILD_DIR (default .app-build-desktop) the build. Set before env.ts
 * is read by the workers, so scratch.ts talks to the same backend.
 *
 * Besides tests/desktop/, it runs the editor flows that use only `page` + `scratch` - "the same
 * e2e suite passes inside the shell" (Plan/07 1b exit). The crash-recovery flow opens a second
 * browser context, which an Electron app does not have, so it stays browser-only. */
process.env.E2E_APP_PORT ??= '5177';
process.env.E2E_API_PORT ??= '8018';
process.env.E2E_BUILD_DIR ??= '.app-build-desktop';
// `npm run desktop:soak` (Phase 9): the soak specs inside the shell, with gc() exposed (desktop/main.js
// WW_EXPOSE_GC) so heap samples are after a full collection. Workers inherit both from here.
if (process.argv.some((a, i, all) => /^--project=desktop-soak/.test(a) || (a === '--project' && all[i + 1] === 'desktop-soak'))) {
  process.env.WW_SOAK_SELECTED = '1';
  process.env.WW_EXPOSE_GC = '1';
}

export default defineConfig({
  testDir: './tests',
  globalSetup: './desktop-setup.ts',
  // One shell, one window, one GPU: serial.
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'report-desktop' }]],
  outputDir: 'results-desktop',
  use: { trace: 'off', screenshot: 'off', video: 'off' },
  projects: [
    {
      name: 'desktop',
      // E2E_DESKTOP_FLOWS=all widens it to every flow spec, minus the ones that need a second
      // browser context / page (the crash-recovery reopen and the player-view windows).
      testMatch: process.env.E2E_DESKTOP_FLOWS === 'all' ? [/desktop\/.*\.spec\.ts/, /flows\/.*\.spec\.ts/] : [/desktop\/.*\.spec\.ts/, /flows\/editor\.spec\.ts/],
      grepInvert: process.env.E2E_DESKTOP_FLOWS === 'all' ? /kill the tab|player view|previewing as players|C2:/ : /kill the tab/,
    },
    {
      // `npm run desktop:perf`: the browser perf specs inside the shell (Plan/07 1b exit: "the 8K
      // budgets have more headroom than in the browser"). Results land in perf-results/ as
      // *-desktop-perf-*.json next to the browser projects' files. The spike's consent-dialog
      // test is browser-only.
      name: 'desktop-perf',
      testMatch: [/perf\/(editor|field|landmass|playmap|labels)\.perf\.spec\.ts/],
      timeout: 300_000,
    },
    {
      // `npm run desktop:soak` (Phase 9, decision 10): the release gate - the editor and play-map
      // soaks on the RTX inside the shell. SOAK_MINUTES (default 60); the specs size their timeout.
      name: 'desktop-soak',
      testMatch: [/soak\/.*\.soak\.spec\.ts/],
    },
  ],
});
