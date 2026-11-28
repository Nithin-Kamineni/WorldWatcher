import path from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from '../flows/scratch';
import { PERF_OUT, dragPath, measureVsync, memory, startFrames, stopFrames, writePerf } from './perf';

/** Phase 1 perf + export (Plan/04 §4.3, Plan/07 Phase 1), on the production build and the real
 * GPU. Writes go to a scratch world. Budgets:
 *   - brush stroke at 8K, 256 px: <= 16 ms/frame, dab on the next frame
 *   - pan/zoom: >= 55 fps
 *   - open an 8K painted project: <= 4 s to the first interactive frame
 *   - export 8K PNG: <= 20 s with progress (local backend encodes) */

const project = () => test.info().project.name;

/** Consent remembered; Settings > Performance "Force WebGL2" picks the renderer. */
async function seedConsent(page: Page, forceWebGL2: boolean) {
  await page.addInitScript((force) => {
    localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state: { rememberedConsent: 'allowed', forceWebGL2: force }, version: 1 }));
  }, forceWebGL2);
}

async function openEditor(page: Page, url: string) {
  const t0 = Date.now();
  await page.goto(url);
  await page.waitForFunction(() => !!window.__wwEditor?.ready && window.__wwEditor.scene.framesRendered > 2, null, { timeout: 60_000 });
  return Date.now() - t0;
}

for (const want of ['webgpu', 'webgl'] as const) {
test(`editor at 8K on ${want}: brush, pan, reopen, export, context loss`, async ({ page, scratch }) => {
  test.setTimeout(240_000);
  await seedConsent(page, want === 'webgl');
  const created = await scratch.create('map-projects', {
    world_id: scratch.world.id,
    mode: 'atlas',
    name: 'E2E Perf 8K',
    width: 8192,
    height: 8192,
    document: { schemaVersion: 1, mode: 'atlas', canvas: { width: 8192, height: 8192 } },
  });
  const url = scratch.worldUrl(`/editor/${created.slug ?? created.id}`);
  await openEditor(page, url);
  const renderer = await page.evaluate(() => window.__wwEditor!.host.rendererName as string);
  expect(renderer, 'Pixi gave a different renderer than asked for').toBe(want);
  const vsync = await measureVsync(page);
  const viewport = page.viewportSize()!;
  const box = (await page.getByTestId('editor-canvas').boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;

  // Paint a continent at fit zoom with a big brush (setup, not measured).
  await page.evaluate(() => window.__wwEditor!.editor.setToolOptions('brush', { size: 1400, hardness: 0.4 }));
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    await dragPath(page, [[cx, cy], [cx + Math.cos(a) * box.height * 0.32, cy + Math.sin(a) * box.height * 0.32]], { stepsPerSegment: 15, stepMs: 8 });
  }
  await page.evaluate(() => window.__wwEditor!.editor.idle());

  // ---- brush at 100%, 256 px, crossing the coast
  await page.evaluate(() => {
    const { editor, scene } = window.__wwEditor!;
    editor.setToolOptions('brush', { size: 256, hardness: 0.5 });
    const v = scene.viewSize;
    editor.camera.set(v.width / 2 - 4096 - 2400, v.height / 2 - 4096, 1);
    scene.recorder.reset();
  });
  await page.waitForTimeout(300);
  await startFrames(page);
  await dragPath(page, [[cx - 400, cy - 200], [cx + 400, cy - 100], [cx - 400, cy + 50], [cx + 400, cy + 200]], { stepsPerSegment: 60 });
  const brushFrames = await stopFrames(page, vsync);
  const brushWork = await page.evaluate(() => window.__wwEditor!.scene.recorder.summary());
  await page.screenshot({ path: path.join(PERF_OUT, `editor-brush-${project()}-${want}.png`) });

  // ---- pan + zoom sweep
  await page.evaluate(() => window.__wwEditor!.scene.recorder.reset());
  await page.getByRole('button', { name: 'Pan (H)' }).click();
  await startFrames(page);
  await dragPath(page, [[cx - 300, cy], [cx + 300, cy + 150], [cx - 200, cy - 150]], { stepsPerSegment: 50 });
  await page.mouse.move(cx, cy);
  for (let i = 0; i < 30; i++) {
    await page.mouse.wheel(0, i < 12 ? -120 : 120);
    await page.waitForTimeout(16);
  }
  const panFrames = await stopFrames(page, vsync);
  const panWork = await page.evaluate(() => window.__wwEditor!.scene.recorder.summary());

  // ---- save, then reopen: time to first interactive frame for an 8K painted project
  await page.keyboard.press('Control+s');
  await expect(page.getByTestId('save-status')).toHaveAttribute('data-status', 'saved', { timeout: 30_000 });
  const tiles = await page.evaluate(() => window.__wwEditor!.editor.doc.raster.tiles.length);
  const sum = await page.evaluate(() => window.__wwEditor!.editor.raster.get('land').checksum());
  const openMs = await openEditor(page, url);
  expect(await page.evaluate(() => window.__wwEditor!.editor.raster.get('land').checksum())).toBe(sum);
  await page.keyboard.press('Control+0');
  await page.waitForTimeout(1500); // coast field settles
  await page.screenshot({ path: path.join(PERF_OUT, `editor-fit-${project()}-${want}.png`) });

  // ---- export 8K
  const t0 = Date.now();
  await page.getByRole('button', { name: 'Export' }).click();
  await expect(page.getByTestId('export-done')).toBeVisible({ timeout: 60_000 });
  const exportMs = Date.now() - t0;
  const exportText = await page.getByTestId('export-done').innerText();
  const exportTimings = JSON.parse((await page.getByTestId('export-done').getAttribute('data-timings')) ?? '{}');
  await page.getByRole('button', { name: 'Close' }).click();

  // ---- forced context loss: rebuilt, nothing lost
  const framesBefore = await page.evaluate(() => window.__wwEditor!.scene.framesRendered);
  await page.evaluate(() => window.__wwEditor!.host.forceContextLoss());
  await page.waitForFunction(() => window.__wwEditor!.scene.governor.stats.rebuilds >= 1, null, { timeout: 15_000 });
  await page.waitForFunction((n) => window.__wwEditor!.scene.framesRendered > n + 10, framesBefore);
  expect(await page.evaluate(() => window.__wwEditor!.editor.raster.get('land').checksum())).toBe(sum);

  const mem = await memory(page, () => page.evaluate(() => window.__wwEditor!.scene.gpuBytes()));
  writePerf(`editor-${project()}-${want}`, { renderer, vsyncMs: vsync, viewport, brush: { frames: brushFrames, work: brushWork }, pan: { frames: panFrames, work: panWork }, tiles, openMs, exportMs, exportText, exportTimings, memory: mem });

  expect(brushWork.workP95, 'brush CPU work p95').toBeLessThanOrEqual(16);
  expect(brushFrames.intervalP95, 'brush frame interval p95').toBeLessThanOrEqual(Math.max(17, vsync * 1.5));
  expect(panFrames.fps, 'pan/zoom fps').toBeGreaterThanOrEqual(Math.min(55, (1000 / vsync) * 0.9));
  expect(openMs, 'open an 8K painted project').toBeLessThanOrEqual(4000);
  expect(exportMs, 'export 8K PNG').toBeLessThanOrEqual(20_000);
});
}
