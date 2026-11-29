import path from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from '../flows/scratch';
import { PERF_OUT, dragPath, measureVsync, memory, startFrames, stopFrames, writePerf } from './perf';

/** Phase 3 texture paint perf (Plan/04 §4.3, Plan/07 Phase 3), production build, real GPU. An 8K
 * battlemap with TWO texture-paint layers, both already painted with several materials:
 *   - a 5 s scripted stroke across the 8K map with the multi-material texture brush averages
 *     >= 55 fps (or 90% of the display's rate, whichever is lower);
 *   - Plan/04 §4.3 brush budget: 256 px brush at 100% zoom, 2 texture layers, <= 16 ms/frame.
 * Plus the checks that keep the numbers honest: the splat shader really draws (a painted area
 * renders the material's colour, not the floor), and a lost context rebuilds the atlas. */

const project = () => test.info().project.name;

async function seedConsent(page: Page, forceWebGL2: boolean) {
  await page.addInitScript((force) => {
    localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state: { rememberedConsent: 'allowed', forceWebGL2: force }, version: 1 }));
  }, forceWebGL2);
}

async function openEditor(page: Page, url: string) {
  await page.goto(url);
  await page.waitForFunction(() => !!window.__wwEditor?.ready && window.__wwEditor.scene.framesRendered > 2, null, { timeout: 60_000 });
}

/** Mean RGB of a rendered region (renderRegion = the export path). */
const regionMean = (page: Page, x: number, y: number, s = 64) =>
  page.evaluate(
    ([x, y, s]) => {
      const px = window.__wwEditor!.scene.renderRegion(x, y, s, s) as Uint8Array;
      let r = 0;
      let g = 0;
      let b = 0;
      for (let i = 0; i < px.length; i += 4) {
        r += px[i];
        g += px[i + 1];
        b += px[i + 2];
      }
      const n = px.length / 4;
      return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
    },
    [x, y, s] as const,
  );

for (const want of ['webgpu', 'webgl'] as const) {
  test(`texture paint at 8K on ${want}: 5 s stroke fps, brush budget with 2 texture layers`, async ({ page, scratch }) => {
    test.setTimeout(240_000);
    await seedConsent(page, want === 'webgl');
    const created = await scratch.create('map-projects', {
      world_id: scratch.world.id,
      mode: 'battlemap',
      name: 'E2E Paint 8K',
      width: 8192,
      height: 8192,
      document: { schemaVersion: 1, mode: 'battlemap', canvas: { width: 8192, height: 8192 } },
    });
    await openEditor(page, scratch.worldUrl(`/editor/${created.slug ?? created.id}`));
    const renderer = await page.evaluate(() => window.__wwEditor!.host.rendererName as string);
    expect(renderer, 'Pixi gave a different renderer than asked for').toBe(want);
    const vsync = await measureVsync(page);

    // ---- setup (not measured): two texture layers, each painted with several materials in big
    // strokes through the tool's own pointer path (one multi-store undo step each).
    const setup = await page.evaluate(async () => {
      const { editor } = window.__wwEditor!;
      const layers = () => editor.doc.groups.flatMap((g: { layers: Array<{ id: string; kind: string }> }) => g.layers);
      let tex = layers().filter((l: { kind: string }) => l.kind === 'texturePaint');
      if (!tex.length) await editor.addLayer('texturePaint', 'Floor', { materials: ['cobble', 'dirt', 'grass', 'rock'] });
      await editor.addLayer('texturePaint', 'Overlay', { materials: ['grass', 'sand', 'mud', 'snow', 'lava'] });
      tex = layers().filter((l: { kind: string }) => l.kind === 'texturePaint');
      const sample = (x: number, y: number) => ({ x, y, sx: 0, sy: 0, pressure: 0, time: 0, button: 0, shift: false, alt: false, ctrl: false });
      const stroke = (layerId: string, slot: number, pts: Array<[number, number]>, size: number) => {
        editor.setActiveLayer(layerId);
        editor.setTool('textureBrush');
        editor.setToolOptions('textureBrush', { size, hardness: 0.4, flow: 1, opacity: 1, material: slot, spacing: 0.3 });
        editor.pointerDown(sample(...pts[0]));
        for (const p of pts.slice(1)) editor.pointerMove(sample(...p));
        editor.pointerUp(sample(...pts[pts.length - 1]));
      };
      const [floor, overlay] = tex.map((l: { id: string }) => l.id);
      // Floor: cobble everywhere in broad bands, dirt and grass patches.
      for (let y = 512; y < 8192; y += 1400) stroke(floor, 0, [[0, y], [8192, y + 200]], 2000);
      stroke(floor, 1, [[1000, 1000], [7000, 7000]], 1400);
      stroke(floor, 2, [[7000, 1000], [1000, 7000]], 1400);
      // Overlay: partial cover (so both layers draw over each other).
      stroke(overlay, 0, [[0, 4096], [8192, 4096]], 1600);
      stroke(overlay, 1, [[4096, 0], [4096, 8192]], 1200);
      stroke(overlay, 2, [[2000, 2000], [6000, 2000]], 900);
      await editor.idle();
      const scene = window.__wwEditor!.scene;
      await scene.texturePaint.settled();
      return { floor, overlay, steps: editor.history.snapshot().cursor as number };
    });
    expect(setup.steps, 'every setup stroke recorded as one undo step').toBeGreaterThanOrEqual(11);
    await page.waitForFunction(() => window.__wwEditor!.scene.texturePaint.texturesReady, null, { timeout: 30_000 });

    // ---- the splat shader really draws: grass on the overlay's horizontal band renders green,
    // lava-free; the floor elsewhere is cobble grey, not the battlemap background.
    const grass = await regionMean(page, 600, 4096 - 32);
    const cobble = await regionMean(page, 7600, 600);
    expect(grass[1], `grass renders green (${grass})`).toBeGreaterThan(grass[0] + 8);
    expect(grass[1], `grass renders green (${grass})`).toBeGreaterThan(grass[2] + 15);
    expect(Math.abs(cobble[0] - cobble[2]), `cobble renders grey (${cobble})`).toBeLessThan(30);

    const box = (await page.getByTestId('editor-canvas').boundingBox())!;
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    const timeInput = () =>
      page.evaluate(() => {
        // Time the pointer -> dab work (CPU splat raster) too: it runs in input events, outside the frame recorder.
        const ed = window.__wwEditor!.editor;
        const w = window as unknown as { __inputMs: number[]; __origMove?: unknown };
        w.__inputMs = [];
        if (!w.__origMove) {
          w.__origMove = ed.pointerMove;
          ed.pointerMove = function (this: unknown, s: unknown) {
            const t = performance.now();
            (w.__origMove as (s: unknown) => void).call(this, s);
            w.__inputMs.push(performance.now() - t);
          };
        }
      });
    const inputSummary = () =>
      page.evaluate(() => {
        const t = [...(window as unknown as { __inputMs: number[] }).__inputMs].sort((a, b) => a - b);
        const at = (p: number) => (t.length ? Math.round(t[Math.min(t.length - 1, Math.ceil(p * t.length) - 1)] * 100) / 100 : 0);
        return { samples: t.length, p50: at(0.5), p95: at(0.95), max: at(1) };
      });

    // ---- 1. a 5 s scripted stroke across the whole 8K map (fit zoom), multi-material brush
    await page.evaluate((overlay) => {
      const { editor, scene } = window.__wwEditor!;
      editor.setActiveLayer(overlay);
      editor.setTool('textureBrush');
      editor.setToolOptions('textureBrush', { size: 256, hardness: 0.3, flow: 0.6, opacity: 1, material: 3, spacing: 0.2 });
      const v = scene.viewSize;
      editor.camera.fit({ x: 0, y: 0, width: 8192, height: 8192 }, v.width, v.height, 16);
      scene.recorder.reset();
    }, setup.overlay);
    await timeInput();
    await page.waitForTimeout(300);
    await startFrames(page);
    const t0 = Date.now();
    const half = box.height * 0.45;
    await dragPath(
      page,
      [
        [cx - half, cy - half],
        [cx + half, cy - half / 2],
        [cx - half, cy],
        [cx + half, cy + half / 2],
        [cx - half, cy + half],
      ],
      // ~37 ms per move with the CDP round trip: 4 x 38 moves is a ~5.5 s stroke.
      { stepsPerSegment: 38, stepMs: 16 },
    );
    const strokeMs = Date.now() - t0;
    const strokeFrames = await stopFrames(page, vsync);
    const strokeWork = await page.evaluate(() => window.__wwEditor!.scene.recorder.summary());
    const strokeInput = await inputSummary();
    await page.evaluate(() => window.__wwEditor!.editor.idle());
    await page.screenshot({ path: path.join(PERF_OUT, `paint-stroke-${project()}-${want}.png`) });

    // ---- 2. Plan/04 §4.3: 256 px brush at 100% zoom with 2 texture layers, <= 16 ms/frame
    await page.evaluate((floor) => {
      const { editor, scene } = window.__wwEditor!;
      editor.setActiveLayer(floor);
      editor.setToolOptions('textureBrush', { size: 256, hardness: 0.5, flow: 0.8, material: 1 });
      const v = scene.viewSize;
      editor.camera.set(v.width / 2 - 4096, v.height / 2 - 4096, 1);
      scene.recorder.reset();
    }, setup.floor);
    await timeInput();
    await page.waitForTimeout(300);
    await startFrames(page);
    await dragPath(page, [[cx - 400, cy - 200], [cx + 400, cy - 100], [cx - 400, cy + 50], [cx + 400, cy + 200]], { stepsPerSegment: 60 });
    const brushFrames = await stopFrames(page, vsync);
    const brushWork = await page.evaluate(() => window.__wwEditor!.scene.recorder.summary());
    const brushInput = await inputSummary();
    await page.evaluate(() => window.__wwEditor!.editor.idle());
    await page.screenshot({ path: path.join(PERF_OUT, `paint-brush-${project()}-${want}.png`) });

    // ---- undo the whole stroke (multi-store, one step) and redo it
    const sum = () =>
      page.evaluate(() => {
        const ed = window.__wwEditor!.editor;
        let s = 0;
        for (const [id, store] of ed.raster as Map<string, { checksum(): number }>) if (id.startsWith('texturePaint')) s = (s + store.checksum()) >>> 0;
        return s;
      });
    const afterStroke = await sum();
    await page.evaluate(() => window.__wwEditor!.editor.undo());
    const afterUndo = await sum();
    await page.evaluate(() => window.__wwEditor!.editor.redo());
    expect(afterUndo, 'undo changed the weights').not.toBe(afterStroke);
    expect(await sum(), 'redo restored every slot store').toBe(afterStroke);

    // ---- forced context loss: the atlas and the weight textures come back, drawing the same
    const beforeLoss = await regionMean(page, 600, 4096 - 32);
    const framesBefore = await page.evaluate(() => window.__wwEditor!.scene.framesRendered);
    await page.evaluate(() => window.__wwEditor!.host.forceContextLoss());
    await page.waitForFunction(() => window.__wwEditor!.scene.governor.stats.rebuilds >= 1, null, { timeout: 15_000 });
    await page.waitForFunction((n) => window.__wwEditor!.scene.framesRendered > n + 10, framesBefore);
    await page.waitForFunction(() => window.__wwEditor!.scene.texturePaint.texturesReady, null, { timeout: 30_000 });
    await page.evaluate(() => window.__wwEditor!.scene.texturePaint.settled());
    const grassAfter = await regionMean(page, 600, 4096 - 32);
    for (let c = 0; c < 3; c++) expect(Math.abs(grassAfter[c] - beforeLoss[c]), `the same pixels after a context loss (${grassAfter} vs ${beforeLoss})`).toBeLessThanOrEqual(3);

    const mem = await memory(page, () => page.evaluate(() => window.__wwEditor!.scene.gpuBytes()));
    const textureGpuMb = await page.evaluate(() => Math.round(window.__wwEditor!.scene.texturePaint.gpuBytes() / 1048576));
    writePerf(`paint-${project()}-${want}`, {
      renderer,
      vsyncMs: vsync,
      stroke: { ms: strokeMs, frames: strokeFrames, work: strokeWork, input: strokeInput },
      brush: { frames: brushFrames, work: brushWork, input: brushInput },
      colours: { grass, cobble, beforeLoss, afterLoss: grassAfter },
      textureGpuMb,
      memory: mem,
    });

    const fpsFloor = Math.min(55, (1000 / vsync) * 0.9);
    expect(strokeMs, 'the scripted stroke lasts ~5 s').toBeGreaterThanOrEqual(4000);
    expect(strokeFrames.fps, '5 s 8K texture stroke average fps').toBeGreaterThanOrEqual(fpsFloor);
    expect(brushWork.workP95, 'brush CPU work p95 (2 texture layers)').toBeLessThanOrEqual(16);
    expect(brushFrames.intervalP95, 'brush frame interval p95').toBeLessThanOrEqual(Math.max(17, vsync * 1.5));
    expect(brushInput.p95, 'pointer -> splat dab work p95').toBeLessThanOrEqual(16);
  });
}
