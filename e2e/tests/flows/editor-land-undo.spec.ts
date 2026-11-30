import '../perf/perf'; // window.__wwEditor typing
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';

/** Regression (Phase 9 soak): an undo that empties a whole land tile left the land mesh bound to
 * the destroyed tile's SAMPLER, and WebGPU refused the bind group on the next frame
 * ("[BindGroup] no usable resource for the shader's 'uLandSampler' binding") - after which the
 * editor stopped drawing. Paint one small dab into open water, undo it, draw a few frames. */

type Batch = { ok: boolean; results: Array<{ name: string; ok: boolean; result?: any; error?: string }> };
declare global {
  interface Window {
    worldwatcher?: { automation?: { command(c: Array<{ name: string; args?: unknown }>): Promise<Batch> } };
  }
}

test.use({ channel: 'chromium', launchOptions: { args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'] } });

const run = (page: Page, commands: Array<{ name: string; args?: unknown }>) =>
  page.evaluate((c) => window.worldwatcher!.automation!.command(c as never), commands);

const frames = (page: Page, n: number) =>
  page.evaluate(
    (count) =>
      new Promise<void>((resolve) => {
        let left = count;
        const tick = () => (--left <= 0 ? resolve() : requestAnimationFrame(tick));
        requestAnimationFrame(tick);
      }),
    n,
  );

test('undo of land that filled a whole tile keeps the land mesh drawable (uLandSampler)', async ({ page, scratch }) => {
  test.setTimeout(120_000);
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.addInitScript(() => {
    if (!localStorage.getItem('worldwatcher-editor-ui'))
      localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state: { rememberedConsent: 'allowed' }, version: 1 }));
  });
  await page.goto(scratch.worldUrl('/atlas'));
  await page.waitForFunction(() => !!window.worldwatcher?.automation, null, { timeout: 15_000 });

  const created = await run(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name: 'E2E Land Undo', width: 4096, height: 2048 } }]);
  scratch.track('map-projects', created.results[0].result.projectId as string);

  // Twice: the first undo empties the tile, the redo/undo pair re-binds and empties it again.
  for (let i = 0; i < 2; i++) {
    const dab = Array.from({ length: 9 }, (_, k) => ({ x: 600 + Math.cos(k) * 40, y: 500 + Math.sin(k) * 40 }));
    expect((await run(page, [{ name: 'land.paint', args: { points: dab, size: 120 } }])).ok).toBe(true);
    await frames(page, 4);
    expect((await run(page, [{ name: 'history.undo' }])).ok).toBe(true);
    await frames(page, 6);
  }
  // And the editor still draws: a wheel zoom forces fresh frames over the emptied tile.
  await page.mouse.move(800, 450);
  await page.mouse.wheel(0, -240);
  await frames(page, 6);
  expect(pageErrors).toEqual([]);
});
