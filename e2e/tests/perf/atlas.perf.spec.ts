import path from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from '../flows/scratch';
import { PIN_GROUPS, atlasDocument, publishGeneratedRender, scatterPins } from '../atlasFixture';
import { PERF_OUT, measureVsync, startFrames, stopFrames, writePerf } from './perf';

/** ED8 Atlas viewer budgets (Plan/07 Phase 8, charter S8): an 8K atlas render (8192x4096,
 * published through the real export job -> 512² WebP pyramid) with 500 pins.
 *   - first frame (navigation start -> the first Pixi frame with map pixels) <= 1.5 s
 *   - pan >= 55 fps, at the fit and zoomed in past the label threshold (labels on, tiles streaming)
 * Numbers land in perf-results/atlas-<project>.json. */

const W = 8192;
const H = 4096;
const project = () => test.info().project.name;

type AtlasPerf = { scene: { firstPixelsAt: number | null; settled(ms?: number): Promise<boolean>; recorder: { reset(): void; summary(): unknown }; visibleLabelCount(): number; rendererName: string } };

async function pan(page: Page, moves: number, dx: number, dy: number) {
  const box = (await page.getByTestId('atlas-viewer-canvas').boundingBox())!;
  const cx = box.x + box.width * 0.62;
  const cy = box.y + box.height * 0.55;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  for (let i = 1; i <= moves; i++) {
    const t = i / moves;
    // There and back, so the map stays in view.
    const k = Math.sin(t * Math.PI * 2);
    await page.mouse.move(cx + k * dx, cy + k * dy);
  }
  await page.mouse.up();
}

test('atlas viewer: 8K render, 500 pins - first frame and pan', async ({ page, scratch }) => {
  test.setTimeout(240_000);
  const article = await scratch.create('articles', { world_id: scratch.world.id, category: 'settlement', name: 'Perf Town', body: '<p>x</p>' });
  const links = [{ type: 'article', id: article.id }, undefined, { type: 'article', id: article.id }];
  const pins = scatterPins(500, W, H, [PIN_GROUPS.cities.id, PIN_GROUPS.dungeons.id, PIN_GROUPS.gm.id], links);
  const map = await scratch.create('map-projects', { world_id: scratch.world.id, campaign_id: null, mode: 'atlas', name: 'Perf Continent', width: W, height: H, document: atlasDocument(W, H, { pins }) });
  const t0 = Date.now();
  await publishGeneratedRender(scratch.api, map.id, W, H, { variant: 'gm', seed: 3 });
  const publishMs = Date.now() - t0;

  // Warm the HTTP cache of the app bundle once (a returning DM), then measure a fresh navigation.
  await page.goto(scratch.worldUrl('/atlas'));
  await page.waitForFunction(() => !!(window as unknown as { __wwAtlas?: unknown }).__wwAtlas, null, { timeout: 30_000 });
  await page.goto(scratch.worldUrl(`/atlas/${map.slug ?? map.id}`));
  await page.waitForFunction(() => (window as unknown as { __wwAtlas?: AtlasPerf }).__wwAtlas?.scene.firstPixelsAt != null, null, { timeout: 30_000 });
  const firstFrameMs = await page.evaluate(() => (window as unknown as { __wwAtlas: AtlasPerf }).__wwAtlas.scene.firstPixelsAt!);
  await page.waitForFunction(async () => (await (window as unknown as { __wwAtlas: AtlasPerf }).__wwAtlas.scene.settled(200)) === true, null, { timeout: 30_000 });
  const renderer = await page.evaluate(() => (window as unknown as { __wwAtlas: AtlasPerf }).__wwAtlas.scene.rendererName);
  // Where the first frame's time went: the requests on its critical path (start -> end, ms).
  const timeline = await page.evaluate(() =>
    performance
      .getEntriesByType('resource')
      .map((e) => ({ name: e.name.replace(/^.*\/api/, '/api').replace(/^.*\/assets\//, 'assets/'), start: Math.round(e.startTime), end: Math.round(e.responseEnd) }))
      .filter((e) => /\/api\/(atlas|slugs)|pyramid|AtlasViewer|AtlasPage/.test(e.name))
      .slice(0, 16),
  );

  const vsync = await measureVsync(page);
  // 1) pan at the fit
  await page.evaluate(() => (window as unknown as { __wwAtlas: AtlasPerf }).__wwAtlas.scene.recorder.reset());
  await startFrames(page);
  await pan(page, 240, 420, 160);
  const panFit = await stopFrames(page, vsync);
  const workFit = await page.evaluate(() => (window as unknown as { __wwAtlas: AtlasPerf }).__wwAtlas.scene.recorder.summary());

  // 2) zoom in past the label threshold, then pan (labels on, detail tiles streaming)
  await page.getByTestId('atlas-viewer').focus();
for (let i = 0; i < 4; i++) await page.keyboard.press('+');
  await page.waitForTimeout(600);
  await page.waitForFunction(async () => (await (window as unknown as { __wwAtlas: AtlasPerf }).__wwAtlas.scene.settled(200)) === true, null, { timeout: 30_000 });
  const labels = await page.evaluate(() => (window as unknown as { __wwAtlas: AtlasPerf }).__wwAtlas.scene.visibleLabelCount());
  await page.evaluate(() => (window as unknown as { __wwAtlas: AtlasPerf }).__wwAtlas.scene.recorder.reset());
  await startFrames(page);
  await pan(page, 240, 520, 220);
  const panZoomed = await stopFrames(page, vsync);
  const workZoomed = await page.evaluate(() => (window as unknown as { __wwAtlas: AtlasPerf }).__wwAtlas.scene.recorder.summary());
  await page.screenshot({ path: path.join(PERF_OUT, `atlas-${project()}.png`) });

  const builtAt = await page.evaluate(() => (window as unknown as { __wwAtlas: { scene: { builtAt: number | null } } }).__wwAtlas.scene.builtAt);
  console.log('pixi built at', builtAt);
  const result = { renderer, publishMs, firstFrameMs, pixiBuiltAt: builtAt, timeline, vsyncMs: vsync, labelsVisibleZoomed: labels, panFit, workFit, panZoomed, workZoomed };
  writePerf(`atlas-${project()}`, result);
  console.log(JSON.stringify(timeline));
  console.log(JSON.stringify({ renderer, publishMs, firstFrameMs: Math.round(firstFrameMs), panFitFps: panFit.fps, panZoomedFps: panZoomed.fps, labels, workFit, workZoomed }));

  expect(firstFrameMs, 'first frame with map pixels').toBeLessThanOrEqual(1500);
  expect(panFit.fps, 'pan at the fit').toBeGreaterThanOrEqual(55);
  expect(panZoomed.fps, 'pan zoomed in, labels on').toBeGreaterThanOrEqual(55);
  expect(labels, 'labels show past the zoom threshold').toBeGreaterThan(0);
});
