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

  // Paint a continent at fit zoom with a big brush (setup, not measured). The tool is named
  // explicitly so the budgets below keep measuring the same dab: Plan/11 UI2's D19 opens a fresh
  // atlas map on the land brush, and this spec used to inherit whatever that default was.
  await page.evaluate(() => {
    window.__wwEditor!.editor.setTool('brush');
    window.__wwEditor!.editor.setToolOptions('brush', { size: 1400, hardness: 0.4 });
  });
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
    scene.fieldLatency.length = 0;
  });
  await page.waitForTimeout(300);
  await startFrames(page);
  await dragPath(page, [[cx - 400, cy - 200], [cx + 400, cy - 100], [cx - 400, cy + 50], [cx + 400, cy + 200]], { stepsPerSegment: 60 });
  const brushFrames = await stopFrames(page, vsync);
  const brushWork = await page.evaluate(() => window.__wwEditor!.scene.recorder.summary());
  // Distance field (ED2 GPU JFA): backend, last recompute, stroke -> field-ready latency.
  // The full correctness + timing check is field.perf.spec.ts.
  const field = await page.evaluate(() => {
    const s = window.__wwEditor!.scene;
    const lat = [...(s.fieldLatency as number[])].sort((a, b) => a - b);
    const at = (p: number) => (lat.length ? Math.round(lat[Math.min(lat.length - 1, Math.ceil(p * lat.length) - 1)] * 10) / 10 : null);
    return { mode: s.fieldMode as string, lastMs: s.fieldMs as number, samples: lat.length, latencyP50: at(0.5), latencyP95: at(0.95) };
  });
  await page.screenshot({ path: path.join(PERF_OUT, `editor-brush-${project()}-${want}.png`) });

  // ---- pan + zoom sweep
  await page.evaluate(() => window.__wwEditor!.scene.recorder.reset());
  await page.evaluate(() => window.__wwEditor!.editor.setTool('pan')); // AU7 put Pan in the rail's "Pan & zoom" strip, and Plan/11 UI2 moves it again - a perf run should not depend on where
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
  // Drop base.ts's external-API stubs first: while any page.route is active Playwright intercepts
  // EVERY request over CDP, request bodies included, and a 16 MB chunk upload then takes ~1.2 s
  // instead of ~60-100 ms (measured) - ~6 s of harness overhead per 8K export no user ever pays.
  // The editor makes no external calls.
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  const t0 = Date.now();
  // Plan/11 UI1: the top bar's Export button became the Publish split button's ▾ › Export image.
  await page.getByTestId('export-options').click();
  await page.getByTestId('output-export-image').click();
  await expect(page.getByTestId('export-done')).toBeVisible({ timeout: 60_000 });
  const exportMs = Date.now() - t0;
  const exportText = await page.getByTestId('export-done').innerText();
  const exportTimings = JSON.parse((await page.getByTestId('export-done').getAttribute('data-timings')) ?? '{}');
  const pngUrl = (await page.getByTestId('export-done').getByRole('link').getAttribute('href'))!;
  await page.getByRole('button', { name: 'Close' }).click();

  // ---- the exported PNG is the render: every chunk differs from the others (a regression made
  // every chunk a copy of the top-left one), one whole chunk equals renderRegion of it exactly,
  // and a 512² region straddling four chunks matches renderRegion of that region.
  const exportCheck = await page.evaluate(async (src) => {
    const scene = window.__wwEditor!.scene;
    const blob = await (await fetch(src)).blob();
    const crop = async (x: number, y: number, w: number, h: number) => {
      const bmp = await createImageBitmap(blob, x, y, w, h);
      const c = new OffscreenCanvas(w, h);
      const ctx = c.getContext('2d')!;
      ctx.drawImage(bmp, 0, 0);
      bmp.close();
      return ctx.getImageData(0, 0, w, h).data;
    };
    const diff = (a: Uint8ClampedArray, b: Uint8Array) => {
      let max = 0;
      let sum = 0;
      for (let i = 0; i < a.length; i++) {
        const d = Math.abs(a[i] - b[i]);
        sum += d;
        if (d > max) max = d;
      }
      return { max, mean: sum / a.length };
    };
    const samples = new Set<string>();
    for (let cy = 0; cy < 4; cy++) {
      for (let cx = 0; cx < 4; cx++) {
        const d = await crop(cx * 2048 + 992, cy * 2048 + 992, 64, 64);
        let h = 2166136261;
        for (let i = 0; i < d.length; i++) h = Math.imul(h ^ d[i], 16777619);
        samples.add(String(h >>> 0));
      }
    }
    const chunk = diff(await crop(2048, 4096, 2048, 2048), scene.renderRegion(2048, 4096, 2048, 2048));
    const seam = diff(await crop(1792, 3840, 512, 512), scene.renderRegion(1792, 3840, 512, 512));
    return { distinctChunks: samples.size, chunk, seam };
  }, pngUrl);

  // ---- forced context loss: rebuilt, nothing lost
  const framesBefore = await page.evaluate(() => window.__wwEditor!.scene.framesRendered);
  await page.evaluate(() => window.__wwEditor!.host.forceContextLoss());
  await page.waitForFunction(() => window.__wwEditor!.scene.governor.stats.rebuilds >= 1, null, { timeout: 15_000 });
  await page.waitForFunction((n) => window.__wwEditor!.scene.framesRendered > n + 10, framesBefore);
  expect(await page.evaluate(() => window.__wwEditor!.editor.raster.get('land').checksum())).toBe(sum);

  const mem = await memory(page, () => page.evaluate(() => window.__wwEditor!.scene.gpuBytes()));
  writePerf(`editor-${project()}-${want}`, { renderer, vsyncMs: vsync, viewport, brush: { frames: brushFrames, work: brushWork }, field, pan: { frames: panFrames, work: panWork }, tiles, openMs, exportMs, exportText, exportTimings, exportCheck, memory: mem });

  expect(brushWork.workP95, 'brush CPU work p95').toBeLessThanOrEqual(16);
  expect(brushFrames.intervalP95, 'brush frame interval p95').toBeLessThanOrEqual(Math.max(17, vsync * 1.5));
  expect(panFrames.fps, 'pan/zoom fps').toBeGreaterThanOrEqual(Math.min(55, (1000 / vsync) * 0.9));
  expect(openMs, 'open an 8K painted project').toBeLessThanOrEqual(4000);
  expect(exportMs, 'export 8K PNG').toBeLessThanOrEqual(20_000);
  expect(exportCheck.distinctChunks, 'every exported chunk differs').toBe(16);
  // Not exactly 0: WebGL2 on the RTX has rounded one channel of one texel by 1 between two
  // renders of the same region (mean 2e-6). A real chunk/transform bug is off by tens everywhere.
  expect(exportCheck.chunk.max, 'an exported chunk equals renderRegion of it').toBeLessThanOrEqual(2);
  expect(exportCheck.chunk.mean, 'an exported chunk equals renderRegion of it (mean)').toBeLessThanOrEqual(0.01);
  expect(exportCheck.seam.max, 'a region across chunk seams matches renderRegion of it').toBeLessThanOrEqual(2);
});
}
