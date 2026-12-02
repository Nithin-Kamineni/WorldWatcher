import path from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from '../flows/scratch';
import { PERF_OUT, measureVsync, startFrames, stopFrames, writePerf } from './perf';

/** Landmass wizard at 8K (Plan/04 §4.3: <= 1.5 s, UI responsive throughout), on the production
 * build. Opens an empty 8192x4096 atlas in a scratch world, opens the wizard from the tool rail,
 * waits for the live preview, then times Generate -> the "Generate landmass" undo step recorded,
 * while recording frames and main-thread long tasks. */

const project = () => test.info().project.name;

async function seedConsent(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state: { rememberedConsent: 'allowed', forceWebGL2: false }, version: 1 }));
  });
}

test('landmass wizard at 8K: preview, generate <= 1.5 s, main thread stays free', async ({ page, scratch }) => {
  test.setTimeout(120_000);
  await seedConsent(page);
  const created = await scratch.create('map-projects', {
    world_id: scratch.world.id,
    mode: 'atlas',
    name: 'E2E Landmass 8K',
    width: 8192,
    height: 4096,
    document: { schemaVersion: 1, mode: 'atlas', canvas: { width: 8192, height: 4096 } },
  });
  await page.goto(scratch.worldUrl(`/editor/${created.slug ?? created.id}`));
  await page.waitForFunction(() => !!window.__wwEditor?.ready && window.__wwEditor.scene.framesRendered > 2, null, { timeout: 60_000 });
  const vsync = await measureVsync(page);

  // ---- open the wizard; the preview renders on its own. Plan/11 UI2 moved it off the rail into
  // the Land strip (it is an action, not a mode), which a new atlas map already opens on (D19).
  await page.getByTestId('toolcat-land').click();
  await page.getByTestId('tool-landmass-wizard').click();
  await expect(page.getByTestId('landmass-wizard')).toBeVisible();
  // Plan 12 S2: Ctrl+G opens on the world engine; this budget is the classic generator's.
  await page.getByTestId('landmass-kind-classic').click();
  await expect(page.getByTestId('landmass-land-pct')).not.toHaveText('-', { timeout: 10_000 });
  await page.getByTestId('landmass-seed').fill('424242');
  await expect(page.getByTestId('landmass-land-pct')).not.toHaveText('-');
  const previewText = await page.getByTestId('landmass-wizard').getByText(/preview \d+ ms/).innerText();
  const previewMs = Number(/(\d+) ms/.exec(previewText)?.[1] ?? NaN);
  const previewLand = await page.getByTestId('landmass-land-pct').innerText();

  // ---- generate, timed from the click to the undo step being recorded
  await page.evaluate(() => {
    const w = window as unknown as { __lm: { longTasks: number[]; t0: number } };
    w.__lm = { longTasks: [], t0: 0 };
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) if (w.__lm.t0) w.__lm.longTasks.push(e.duration);
    }).observe({ type: 'longtask', buffered: false });
    document.querySelector('[data-testid="landmass-generate"]')!.addEventListener('click', () => (w.__lm.t0 = performance.now()), { capture: true, once: true });
  });
  await startFrames(page);
  await page.getByTestId('landmass-generate').click();
  const ms = await page.evaluate(async () => {
    const w = window as unknown as { __lm: { t0: number } };
    const ed = window.__wwEditor!.editor;
    await new Promise<void>((resolve) => {
      const check = () => (ed.history.snapshot().labels.includes('Generate landmass') ? resolve() : requestAnimationFrame(check));
      check();
    });
    return performance.now() - w.__lm.t0;
  });
  const frames = await stopFrames(page, vsync);
  await expect(page.getByTestId('landmass-wizard')).toBeHidden();
  const longTasks = await page.evaluate(() => (window as unknown as { __lm: { longTasks: number[] } }).__lm.longTasks);
  const result = await page.evaluate(() => {
    const store = window.__wwEditor!.editor.raster.get('land');
    return { tiles: store.tileCount, checksum: store.checksum(), cores: navigator.hardwareConcurrency };
  });
  await page.keyboard.press('Control+0');
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(PERF_OUT, `landmass-${project()}.png`) });

  // ---- undo removes it as one step
  await page.keyboard.press('Control+z');
  await page.waitForFunction(() => window.__wwEditor!.editor.raster.get('land').tileCount === 0, null, { timeout: 10_000 });

  const maxLongTask = longTasks.length ? Math.max(...longTasks) : 0;
  writePerf(`landmass-${project()}`, { vsyncMs: vsync, previewMs, previewLand, generateMs: ms, frames, longTasks, maxLongTask, ...result });

  expect(result.tiles, 'generated land tiles').toBeGreaterThan(0);
  expect(ms, 'landmass wizard at 8K').toBeLessThanOrEqual(1500);
  expect(maxLongTask, 'longest main-thread task while generating').toBeLessThanOrEqual(100);
});
