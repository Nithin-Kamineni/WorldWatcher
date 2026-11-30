import { defineConfig, devices } from '@playwright/test';
import { APP_BUILD_DIR, BASE_URL, OWN_SERVERS, TEST_API_PORT, TEST_APP_PORT } from './env';

/** Fast by construction:
 * - one command, headless, every test in parallel (one browser context per test);
 * - by default it starts ITS OWN servers: the production build (vite preview) and a
 *   single-process backend without --reload. Dev mode is ~10x slower per page and
 *   `--reload` routes everything through one supervisor + child process, which is also
 *   what leaves orphaned children holding a port (see CLAUDE.md "Ports");
 * - discovery happens once in globalSetup (tests/fixtures.json), not per test;
 * - tests wait on DOM conditions and in-flight requests, never fixed sleeps;
 * - no traces/videos unless a test fails.
 * Set E2E_BASE_URL (e.g. http://localhost:5173) to test the already-running dev servers
 * instead - slower, but no build step.
 *
 * Agents: run `npm run smoke` here instead of clicking routes one MCP call at a time. */
const repo = '..';

// The soak (tests/soak/, Phase 9) runs only when a soak project is asked for by name: an hour inside
// a plain `npx playwright test` would be a nasty surprise. Set in the main process; workers inherit.
if (process.argv.some((a, i, all) => /^--project=(desktop-)?soak/.test(a) || (a === '--project' && /^(desktop-)?soak/.test(all[i + 1] ?? '')))) process.env.WW_SOAK_SELECTED = '1';

function perfUse(discreteGpu: boolean) {
  const args = ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'];
  if (discreteGpu) args.push('--force_high_performance_gpu');
  // trace off: a Playwright trace snapshots the DOM inside the page on every action, which was
  // ~10% of main-thread time in the play-map drag and landed right on the pointer-up it measures.
  return { ...devices['Desktop Chrome'], channel: 'chromium', viewport: { width: 1600, height: 900 }, launchOptions: { args }, trace: 'off' as const };
}

/** The soak (Phase 9, decision 10): the perf projects' real GPU + gc() for after-GC heap samples. */
function soakUse(discreteGpu: boolean) {
  const base = perfUse(discreteGpu);
  return { ...base, launchOptions: { args: [...base.launchOptions.args, '--js-flags=--expose-gc'] } };
}

export default defineConfig({
  testDir: './tests',
  globalSetup: './global-setup.ts',
  fullyParallel: true,
  // 8 is the measured sweet spot: past it, the single backend process is the queue.
  workers: process.env.E2E_WORKERS ? Number(process.env.E2E_WORKERS) : 8,
  retries: 0,
  timeout: 30_000,
  expect: { timeout: 15_000 },
  reporter: [[process.env.CI ? 'dot' : 'list'], ['html', { open: 'never', outputFolder: 'report' }]],
  outputDir: 'results',
  use: {
    baseURL: BASE_URL,
    headless: true,
    viewport: { width: 1600, height: 900 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
  },
  webServer: OWN_SERVERS
    ? [
        {
          // Single process, no --reload: no child to orphan, and fast enough (measured).
          // Keep-alive 30 s (uvicorn's default is 5): Node's fetch keeps an idle socket for 4 s, and
          // under parallel load a request landed on one the server was closing (ECONNRESET, E2E-PARALLEL).
          command: `"${repo}/Server/.venv/Scripts/python.exe" -m uvicorn app.main:app --port ${TEST_API_PORT} --timeout-keep-alive 30`,
          cwd: `${repo}/Server`,
          url: `http://localhost:${TEST_API_PORT}/health`,
          env: { WW_CORS_ORIGINS: `http://localhost:${TEST_APP_PORT},http://127.0.0.1:${TEST_APP_PORT}` },
          reuseExistingServer: false,
          timeout: 60_000,
        },
        {
          // Always rebuild: a reused preview would test yesterday's code. ~1-2 s.
          // E2E_NO_MINIFY=1 keeps function names readable in a CPU profile (still a production React build).
          command: `npx vite build --outDir ../e2e/${APP_BUILD_DIR} --emptyOutDir --logLevel warn${process.env.E2E_NO_MINIFY ? ' --minify false' : ''} &&npx vite preview --outDir ../e2e/${APP_BUILD_DIR} --port ${TEST_APP_PORT} --strictPort`,
          cwd: `${repo}/Client`,
          url: `http://localhost:${TEST_APP_PORT}`,
          env: {
            VITE_API_BASE_URL: `http://127.0.0.1:${TEST_API_PORT}/api`,
            VITE_WS_BASE_URL: `ws://127.0.0.1:${TEST_API_PORT}/ws`,
            // Routes /editor-spike in this production build, for the perf projects (ED0).
            VITE_EDITOR_SPIKE: '1',
          },
          reuseExistingServer: false,
          timeout: 120_000,
        },
      ]
    : undefined,
  projects: [
    { name: 'smoke', testMatch: /smoke\.spec\.ts/, use: { ...devices['Desktop Chrome'], viewport: { width: 1600, height: 900 } } },
    // Flows drive whole map/Play sessions; under 8 workers one takes ~20 s, so give headroom.
    // E2E-PARALLEL (2026-11-30): at most 4 at once. Since the GPU-heavy globe / atlas flows joined,
    // 8 oversubscribed this PC and the single backend: 13 of 107 failed in 11.8 min (all pass alone),
    // while 4 workers finished in 6.2 min. E2E_WORKERS still overrides.
    { name: 'flows', testMatch: /flows\/.*\.spec\.ts/, timeout: 60_000, workers: process.env.E2E_WORKERS ? Number(process.env.E2E_WORKERS) : 4, use: { ...devices['Desktop Chrome'], viewport: { width: 1600, height: 900 } } },
    // Perf gates (charter S8): frame times + memory on the production build, one worker so
    // runs don't share the GPU. The default headless shell renders on SwiftShader (the CPU),
    // which measures nothing, so these use Chromium's new headless mode on the real GPU.
    // `perf` forces the discrete GPU on a hybrid laptop; `perf-igpu` takes Chrome's default
    // (the integrated one) - what a browser tab gets unless Windows is told otherwise.
    { name: 'perf', testMatch: /perf\/.*\.spec\.ts/, fullyParallel: false, timeout: 120_000, use: perfUse(true) },
    { name: 'perf-igpu', testMatch: /perf\/.*\.spec\.ts/, fullyParallel: false, timeout: 120_000, use: perfUse(false) },
    // `npm run soak` / `soak:igpu` (Phase 9): SOAK_MINUTES (default 60). The specs set their own
    // timeout from it; one worker - the editor and play-map runs must not share the GPU.
    { name: 'soak', testMatch: /soak\/.*\.soak\.spec\.ts/, fullyParallel: false, use: soakUse(true) },
    { name: 'soak-igpu', testMatch: /soak\/.*\.soak\.spec\.ts/, fullyParallel: false, use: soakUse(false) },
  ],
});
