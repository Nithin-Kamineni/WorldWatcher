import path from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from '../flows/scratch';
import { PIN_GROUPS, atlasDocument, scatterPins } from '../atlasFixture';
import { PERF_OUT, measureVsync, startFrames, stopFrames, writePerf } from './perf';

/** Plan/10 GLB5 globe view budgets (§5, Session 1): an 8192 x 4096 globe map with a generated
 * landmass and 500 pins.
 *   - Flat -> Globe switch (globe.show -> the first globe frame with the whole texture drawn) <= 300 ms
 *   - rotating (a real middle-drag): at display rate on the RTX (`perf`), p95 <= 16.7 ms on the iGPU
 *     (`perf-igpu`)
 *   - recorded, not yet asserted (Session 2's row): the dirty-rect texture update after a land
 *     stroke while the globe shows (Plan/10 §6 - decides dirty rects vs stroke-end updates).
 * Numbers land in perf-results/globe-<project>.json, the globe in globe-<project>.png. */

const W = 8192;
const H = 4096;
const project = () => test.info().project.name;

type Batch = { ok: boolean; steps: number; error?: string; results: Array<{ name: string; ok: boolean; result?: any; error?: string }> };
type Bridge = { command(commands: Array<{ name: string; args?: unknown }>): Promise<Batch> };
type GlobeStatsLike = { shown: boolean; fullDraws: number; dirtyTiles: number; textureWidth: number; textureHeight: number; lastFullMs: number; maxUpdateMs: number; tilesDrawn: number; pinsShown: number; bytes: number };
type SceneLike = { recorder: { reset(): void; summary(): unknown }; globe: { stats(): GlobeStatsLike } };

async function one(page: Page, name: string, args?: unknown): Promise<any> {
  const res = await page.evaluate(
    ([n, a]) => (window as unknown as { worldwatcher: { automation: Bridge } }).worldwatcher.automation.command([{ name: n as string, args: a }]),
    [name, args] as const,
  );
  expect(res.ok, res.error).toBe(true);
  return res.results[0].result;
}

const stats = (page: Page) => page.evaluate(() => (window.__wwEditor!.scene as unknown as SceneLike).globe.stats());

async function rotate(page: Page, moves: number, dx: number, dy: number) {
  const box = (await page.getByTestId('editor-canvas').boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down({ button: 'middle' });
  for (let i = 1; i <= moves; i++) {
    const t = i / moves;
    // There and back twice: the globe turns both ways, the far side comes round.
    await page.mouse.move(cx + Math.sin(t * Math.PI * 4) * dx, cy + Math.sin(t * Math.PI * 2) * dy);
  }
  await page.mouse.up({ button: 'middle' });
}

test('globe view: 8192 x 4096, 500 pins - switch, rotate, live texture update', async ({ page, scratch }) => {
  test.setTimeout(240_000);
  // The RTX run uses the High profile (its 8192 x 4096 globe texture, Plan/10 section 2); the iGPU run
  // the profile it gets (4096 x 2048).
  const high = project() === 'perf';
  await page.addInitScript((profileOverride) => {
    localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state: { rememberedConsent: 'allowed', profileOverride }, version: 1 }));
  }, high ? 'high' : null);
  const pins = scatterPins(500, W, H, [PIN_GROUPS.cities.id, PIN_GROUPS.dungeons.id, PIN_GROUPS.gm.id], [undefined]);
  const document = atlasDocument(W, H, { pins }) as { canvas: Record<string, unknown> };
  document.canvas.projection = 'equirect';
  const map = await scratch.create('map-projects', { world_id: scratch.world.id, campaign_id: null, mode: 'atlas', name: 'Perf Globe', width: W, height: H, document });
  await page.goto(scratch.worldUrl(`/editor/${map.slug ?? map.id}`));
  await page.waitForFunction(() => !!window.__wwEditor?.ready && window.__wwEditor.scene.framesRendered > 2, null, { timeout: 60_000 });
  await page.waitForFunction(() => !!(window as unknown as { worldwatcher?: { automation?: unknown } }).worldwatcher?.automation, null, { timeout: 15_000 });
  await one(page, 'landmass.generate', { pattern: 'continent', seed: 99 });
  await page.evaluate(() => window.__wwEditor!.editor.idle());
  const renderer = await page.evaluate(() => window.__wwEditor!.host.rendererName as string);

  // ---- Flat -> Globe: globe.show (no wait) until the first frame that draws the whole texture.
  const switchMs = await page.evaluate(async () => {
    const scene = window.__wwEditor!.scene as unknown as SceneLike;
    const before = scene.globe.stats().fullDraws;
    const t0 = performance.now();
    await (window as unknown as { worldwatcher: { automation: Bridge } }).worldwatcher.automation.command([{ name: 'globe.show', args: { wait: false } }]);
    for (let i = 0; i < 600; i++) {
      await new Promise((r) => requestAnimationFrame(() => r(null)));
      const s = scene.globe.stats();
      if (s.shown && s.fullDraws > before && s.dirtyTiles === 0) {
        // the frame that drew it has to reach the screen too
        await new Promise((r) => requestAnimationFrame(() => r(null)));
        return performance.now() - t0;
      }
    }
    return Infinity;
  });
  const afterSwitch = await stats(page);
  // Content that was still loading gets one more full draw; wait for everything before measuring.
  await one(page, 'globe.show');

  // ---- rotate
  const vsync = await measureVsync(page);
  await page.evaluate(() => (window.__wwEditor!.scene as unknown as SceneLike).recorder.reset());
  await startFrames(page);
  await rotate(page, 240, 360, 120);
  const rotateFrames = await stopFrames(page, vsync);
  const rotateWork = await page.evaluate(() => (window.__wwEditor!.scene as unknown as SceneLike).recorder.summary());
  const pinsShown = (await stats(page)).pinsShown;

  // ---- zoomed in, rotate again (the texture's finer mips, pins spread out)
  await one(page, 'globe.lookAt', { lon: 10, lat: 25, zoom: 4 });
  await page.waitForTimeout(300);
  await startFrames(page);
  await rotate(page, 180, 300, 100);
  const rotateZoomed = await stopFrames(page, vsync);
  await page.screenshot({ path: path.join(PERF_OUT, `globe-${project()}.png`) });

  // ---- live texture: a land stroke while the globe shows -> dirty tiles redrawn within the budget
  await one(page, 'globe.lookAt', { lon: 0, lat: 0, zoom: 2 });
  await page.waitForTimeout(200);
  const before = await stats(page);
  const stroke = Array.from({ length: 40 }, (_, i) => ({ x: W / 2 - 600 + i * 30, y: H / 2 + Math.sin(i / 5) * 200 }));
  await one(page, 'stroke', { layerId: 'land', points: stroke, size: 220, hardness: 0.6 });
  await page.waitForFunction(() => (window.__wwEditor!.scene as unknown as SceneLike).globe.stats().dirtyTiles === 0, null, { timeout: 10_000 });
  await page.waitForTimeout(2000); // the late re-draws (field caught up, art) land too
  const after = await stats(page);
  const update = { tiles: after.tilesDrawn - before.tilesDrawn, maxUpdateMs: after.maxUpdateMs };

  // ---- GLB6: painting ON the globe - a real mouse drag with the land brush (ellipse dabs, texture
  // dirty rects redrawn while the stroke runs). Frame p95 while painting + the per-frame texture work.
  await one(page, 'globe.lookAt', { lon: 20, lat: 30, zoom: 2 });
  await one(page, 'layer.select', { layerId: 'land' });
  await one(page, 'tool.set', { toolId: 'landBrush' });
  await page.evaluate(() => window.__wwEditor!.editor.setToolOptions('landBrush', { size: 160, hardness: 0.6, roughness: 0.3 }));
  await page.waitForTimeout(300);
  const paintBefore = await stats(page);
  {
    const box = (await page.getByTestId('editor-canvas').boundingBox())!;
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    await startFrames(page);
    await page.mouse.move(cx - 240, cy);
    await page.mouse.down();
    for (let i = 1; i <= 160; i++) await page.mouse.move(cx - 240 + i * 3, cy + Math.sin(i / 12) * 90);
    await page.mouse.up();
  }
  const paintFrames = await stopFrames(page, vsync);
  await page.waitForFunction(() => (window.__wwEditor!.scene as unknown as SceneLike).globe.stats().dirtyTiles === 0, null, { timeout: 10_000 });
  const paintAfter = await stats(page);
  const paint = { tiles: paintAfter.tilesDrawn - paintBefore.tilesDrawn, maxUpdateMs: paintAfter.maxUpdateMs, fullDraws: paintAfter.fullDraws - paintBefore.fullDraws };

  // ---- back to Flat is instant (the flat scene was kept)
  const backMs = await page.evaluate(async () => {
    const t0 = performance.now();
    await (window as unknown as { worldwatcher: { automation: Bridge } }).worldwatcher.automation.command([{ name: 'globe.hide' }]);
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    return performance.now() - t0;
  });

  const result = {
    renderer,
    texture: { width: afterSwitch.textureWidth, height: afterSwitch.textureHeight, mb: Math.round(afterSwitch.bytes / 1048576), fullDrawMs: afterSwitch.lastFullMs },
    switchMs,
    backMs,
    vsyncMs: vsync,
    pinsShown,
    rotateFrames,
    rotateWork,
    rotateZoomed,
    update,
    paintFrames,
    paint,
  };
  writePerf(`globe-${project()}`, result);
  console.log(JSON.stringify(result));

  expect(afterSwitch.textureWidth, 'the globe texture exists').toBeGreaterThanOrEqual(2048);
  if (high) expect(afterSwitch.textureWidth, 'High profile: the 8192 globe texture').toBe(8192);
  expect(pinsShown, 'pins are drawn on the globe').toBeGreaterThan(0);
  expect(switchMs, 'Flat -> Globe switch').toBeLessThanOrEqual(300);
  // GLB6 (Session 2): a stroke on the globe redraws dirty tiles, never the whole texture, within the
  // per-frame budget (Plan/10 §5: texture dirty-rect update <= 4 ms).
  expect(paint.tiles, 'the globe stroke redrew texture tiles').toBeGreaterThan(0);
  expect(paint.fullDraws, 'a globe stroke never redraws the whole texture').toBe(0);
  expect(paint.maxUpdateMs, 'globe texture dirty-rect update per frame').toBeLessThanOrEqual(4);
  if (project() === 'perf-igpu') expect(paintFrames.intervalP95, 'painting on the globe, p95 on the iGPU').toBeLessThanOrEqual(16.7);
  else expect(paintFrames.dropped, 'painting on the globe at display rate').toBeLessThanOrEqual(Math.ceil(paintFrames.frames * 0.02));
  if (project() === 'perf-igpu') {
    expect(rotateFrames.intervalP95, 'rotate p95 on the iGPU').toBeLessThanOrEqual(16.7);
    expect(rotateZoomed.intervalP95, 'rotate zoomed in, p95 on the iGPU').toBeLessThanOrEqual(16.7);
  } else {
    // At display rate: no more than a couple of frames over 1.5 vsync intervals.
    expect(rotateFrames.dropped, 'rotate at display rate').toBeLessThanOrEqual(Math.ceil(rotateFrames.frames * 0.02));
    expect(rotateZoomed.dropped, 'rotate zoomed in at display rate').toBeLessThanOrEqual(Math.ceil(rotateZoomed.frames * 0.02));
  }
});
