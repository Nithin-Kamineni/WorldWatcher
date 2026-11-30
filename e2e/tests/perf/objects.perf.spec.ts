import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { test, expect } from '../flows/scratch';
import { PERF_OUT, dragPath, measureVsync, memory, startFrames, stopFrames, writePerf } from './perf';

/** Phase 4 objects perf (Plan/04 §4.3 "pan or zoom with 50,000 stamps >= 55 fps", Plan/07 Phase 4),
 * production build, real GPU, both renderers. An 8K atlas with 50,000 real Wonderdraft stamps
 * (trees + mountains from the 0A atlases, plus 100 recoloured castles that take the recolour
 * shader) on one Y-sorted stamps layer:
 *   - pan + wheel-zoom sweep at fit zoom (every stamp on screen) and at 100%: >= 55 fps (or 90% of
 *     the display rate, whichever is lower);
 *   - the same sweep with the layer's drop shadow on (reported; the battlemap default);
 *   - the art really draws (a forest region is not the sea colour; a castle whose red keyed
 *     regions are recoloured green renders green);
 *   - a forced context loss rebuilds every object; memory is reported.
 * The atlas pages are served from the 0A output on disk through page.route, so this spec does not
 * depend on the asset catalogue API. */

const here = path.dirname(fileURLToPath(import.meta.url));
const ATLASES = path.join(here, '..', '..', '..', 'Database', 'Maintainance', 'assets', 'editor', 'atlases');
const STAMP_PREFIX = '/__e2e-stamps/';
const project = () => test.info().project.name;

interface Frame {
  name: string;
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
  trim_x: number;
  trim_y: number;
  sourceW: number;
  sourceH: number;
  anchor_x: number;
  anchor_y: number;
}

/** EditorAssetInfo rows for one atlas set (the same shape the real catalogue serves). */
function atlasAssets(origin: string, pack: string, set: string, category: string) {
  const meta = JSON.parse(readFileSync(path.join(ATLASES, pack, `${set}.json`), 'utf8')) as { pages: Array<{ file: string; width: number; height: number }>; frames: Frame[]; custom_colours: number; paintable: boolean; draw_mode: string | null };
  return meta.frames.map((f) => {
    const page = meta.pages[f.page];
    return {
      id: `e2e:${pack}/${set}/${f.name}`,
      source: 'wonderdraft',
      sourceKind: 'wonderdraft',
      kind: 'stamp',
      pack,
      set,
      category,
      name: f.name,
      tags: [],
      width: f.sourceW,
      height: f.sourceH,
      anchorX: f.anchor_x,
      anchorY: f.anchor_y,
      defaultScale: 1,
      paintable: meta.paintable,
      customColours: meta.custom_colours,
      drawMode: meta.draw_mode,
      image: { kind: 'atlas', url: `${origin}${STAMP_PREFIX}${pack}/${page.file}`, pageWidth: page.width, pageHeight: page.height, x: f.x, y: f.y, w: f.w, h: f.h, trimX: f.trim_x, trimY: f.trim_y },
      mask: null,
      isFavorite: false,
      thumbUrl: '',
    };
  });
}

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
  test(`50,000 stamps at 8K on ${want}: pan/zoom fps, shadows, recolour, context loss`, async ({ page, scratch, baseURL }) => {
    test.setTimeout(300_000);
    await seedConsent(page, want === 'webgl');
    await page.route(`**${STAMP_PREFIX}**`, async (route) => {
      const rel = decodeURIComponent(new URL(route.request().url()).pathname.slice(STAMP_PREFIX.length));
      if (rel.includes('..')) return route.fulfill({ status: 404 });
      await route.fulfill({ status: 200, contentType: 'image/png', body: readFileSync(path.join(ATLASES, rel)) });
    });
    const origin = new URL(baseURL!).origin;
    const trees = [...atlasAssets(origin, 'default', 'leafy-tree', 'trees'), ...atlasAssets(origin, 'default', 'brushed-spruce', 'trees')];
    const mountains = atlasAssets(origin, 'default', 'penciled-mountains-large', 'mountains');
    const castles = atlasAssets(origin, 'default', 'custom-colored-town', 'symbols');

    const created = await scratch.create('map-projects', {
      world_id: scratch.world.id,
      mode: 'atlas',
      name: 'E2E Objects 8K',
      width: 8192,
      height: 8192,
      document: { schemaVersion: 1, mode: 'atlas', canvas: { width: 8192, height: 8192 } },
    });
    await openEditor(page, scratch.worldUrl(`/editor/${created.slug ?? created.id}`));
    const renderer = await page.evaluate(() => window.__wwEditor!.host.rendererName as string);
    expect(renderer, 'Pixi gave a different renderer than asked for').toBe(want);
    const vsync = await measureVsync(page);
    const seaBefore = await regionMean(page, 2000, 2000, 256);

    // ---- setup: install the catalogue, add a stamps layer, place 50,000 stamps in 5 deltas
    const setup = await page.evaluate(
      async ({ trees, mountains, castles }) => {
        const { editor, scene } = window.__wwEditor!;
        const rows = [...trees, ...mountains, ...castles] as Array<{ id: string }>;
        const byId = new Map(rows.map((r) => [r.id, r]));
        editor.assets = { get: (id: string) => byId.get(id), ensure: async () => undefined, subscribe: () => () => undefined } as never;
        const layerId: string = await editor.addLayer('stamps', 'Forest');
        let s = 12345;
        const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
        const treeIds = trees.map((t: { id: string }) => t.id);
        const mountainIds = mountains.map((t: { id: string }) => t.id);
        const castleIds = castles.map((t: { id: string }) => t.id);
        let n = 0;
        const placeMs: number[] = [];
        for (let batch = 0; batch < 5; batch++) {
          const put = [];
          for (let i = 0; i < 10_000; i++) {
            const mountain = rnd() < 0.2;
            const pool = mountain ? mountainIds : treeIds;
            const o: Record<string, unknown> = { id: `p${n++}`, asset: pool[Math.floor(rnd() * pool.length)], x: Math.round(rnd() * 8192), y: Math.round(rnd() * 8192) };
            const sc = mountain ? 0.5 + rnd() * 0.4 : 0.7 + rnd() * 0.6;
            if (Math.abs(sc - 1) > 0.01) o.scale = Math.round(sc * 100) / 100;
            if (rnd() < 0.5) o.flipX = true;
            // 100 recoloured castles: the recolour shader path.
            if (batch === 4 && i < 100) {
              o.asset = castleIds[i % castleIds.length];
              o.colours = ['#2f6fd0', null, null];
              o.outline = { width: 3, colour: '#202020' };
            }
            put.push(o);
          }
          const t0 = performance.now();
          await editor.editObjects(layerId, `perf ${batch}`, { put, remove: [] });
          placeMs.push(Math.round((performance.now() - t0) * 10) / 10);
        }
        // One test castle, alone in a corner: its red keyed parts recoloured pure green.
        await editor.editObjects(layerId, 'castle', { put: [{ id: 'castle-test', asset: castleIds[0], x: 300, y: 7900, z: 5, colours: ['#00ff00', null, null] }], remove: [] });
        await editor.idle();
        await scene.objects.settled();
        return { layerId, placeMs, count: editor.objectsOf(layerId).length };
      },
      { trees, mountains, castles },
    );
    expect(setup.count).toBe(50_001);
    await page.waitForFunction(() => window.__wwEditor!.scene.objects.texturesReady && window.__wwEditor!.scene.objects.objectCount === 50_001, null, { timeout: 30_000 });
    const firstFrameMs = await page.evaluate(() => {
      const r = window.__wwEditor!.scene.recorder.summary();
      return r;
    });

    // ---- the art draws: the forest is not the sea; the recoloured castle reads green
    const forest = await regionMean(page, 2000, 2000, 256);
    const diff = Math.abs(forest[0] - seaBefore[0]) + Math.abs(forest[1] - seaBefore[1]) + Math.abs(forest[2] - seaBefore[2]);
    expect(diff, `stamps changed the pixels (${forest} vs sea ${seaBefore})`).toBeGreaterThan(20);
    const castle = await page.evaluate(() => {
      const { scene } = window.__wwEditor!;
      // castle_01 is 276x366 anchored (0.5, 0.74): its roofs sit ~40-250 px above the anchor.
      const px = scene.renderRegion(300 - 138, 7900 - 270, 276, 270) as Uint8Array;
      let green = 0;
      let red = 0;
      for (let i = 0; i < px.length; i += 4) {
        const [r, g, b] = [px[i], px[i + 1], px[i + 2]];
        if (g > 150 && g > r + 60 && g > b + 60) green++;
        if (r > 150 && r > g + 60 && r > b + 60) red++;
      }
      return { green, red };
    });
    expect(castle.green, `recoloured roofs render green (${JSON.stringify(castle)})`).toBeGreaterThan(500);
    expect(castle.red, 'no red roof left on the recoloured castle').toBeLessThan(castle.green / 10);

    const box = (await page.getByTestId('editor-canvas').boundingBox())!;
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    await page.evaluate(() => window.__wwEditor!.editor.setTool('pan')); // AU7 put Pan in the rail's "Pan & zoom" strip, and Plan/11 UI2 moves it again - a perf run should not depend on where

    const sweep = async (label: string) => {
      await page.waitForTimeout(300);
      await page.evaluate(() => window.__wwEditor!.scene.recorder.reset());
      await startFrames(page);
      await dragPath(page, [[cx - 300, cy], [cx + 300, cy + 150], [cx - 200, cy - 150]], { stepsPerSegment: 50 });
      await page.mouse.move(cx, cy);
      for (let i = 0; i < 30; i++) {
        await page.mouse.wheel(0, i < 12 ? -120 : 120);
        await page.waitForTimeout(16);
      }
      const frames = await stopFrames(page, vsync);
      const work = await page.evaluate(() => window.__wwEditor!.scene.recorder.summary());
      await page.screenshot({ path: path.join(PERF_OUT, `objects-${label}-${project()}-${want}.png`) });
      return { frames, work };
    };
    const fit = () =>
      page.evaluate(() => {
        const { editor, scene } = window.__wwEditor!;
        const v = scene.viewSize;
        editor.camera.fit({ x: 0, y: 0, width: 8192, height: 8192 }, v.width, v.height, 16);
      });
    const actual = () =>
      page.evaluate(() => {
        const { editor, scene } = window.__wwEditor!;
        const v = scene.viewSize;
        editor.camera.set(v.width / 2 - 4096, v.height / 2 - 4096, 1);
      });

    // ---- 1. pan/zoom, every stamp on screen; 2. at 100%
    await fit();
    const fitSweep = await sweep('fit');
    await actual();
    const actualSweep = await sweep('100');

    // ---- 3. the same with the layer's drop shadow on (battlemap default)
    await page.evaluate(async (layerId) => {
      const { editor, scene } = window.__wwEditor!;
      const layer = editor.doc.groups.flatMap((g: { layers: Array<{ id: string; params: Record<string, unknown> }> }) => g.layers).find((l: { id: string }) => l.id === layerId)!;
      await editor.setLayer(layerId, { params: { ...layer.params, shadow: { dx: 6, dy: 8, blur: 8, opacity: 0.45, colour: '#000000' } } });
      scene.objects.update();
    }, setup.layerId);
    await fit();
    const shadowFitSweep = await sweep('shadow-fit');
    await actual();
    const shadowSweep = await sweep('shadow-100');

    // ---- forced context loss: every object comes back, drawing the same
    const beforeLoss = await regionMean(page, 2000, 2000, 256);
    const framesBefore = await page.evaluate(() => window.__wwEditor!.scene.framesRendered);
    await page.evaluate(() => window.__wwEditor!.host.forceContextLoss());
    await page.waitForFunction(() => window.__wwEditor!.scene.governor.stats.rebuilds >= 1, null, { timeout: 15_000 });
    await page.waitForFunction((n) => window.__wwEditor!.scene.framesRendered > n + 10, framesBefore);
    await page.evaluate(() => window.__wwEditor!.scene.objects.settled());
    await page.waitForFunction(() => window.__wwEditor!.scene.objects.objectCount === 50_001 && window.__wwEditor!.scene.objects.texturesReady, null, { timeout: 30_000 });
    const afterLoss = await regionMean(page, 2000, 2000, 256);
    for (let c = 0; c < 3; c++) expect(Math.abs(afterLoss[c] - beforeLoss[c]), `the same pixels after a context loss (${afterLoss} vs ${beforeLoss})`).toBeLessThanOrEqual(2);

    const mem = await memory(page, () => page.evaluate(() => window.__wwEditor!.scene.gpuBytes()));
    const stats = await page.evaluate(() => ({ bands: window.__wwEditor!.scene.objects.bandCount as number, objectGpuMb: Math.round((window.__wwEditor!.scene.objects.gpuBytes as number) / 1048576) }));
    writePerf(`objects-${project()}-${want}`, {
      renderer,
      vsyncMs: vsync,
      placeMs: setup.placeMs,
      setupWork: firstFrameMs,
      fit: fitSweep,
      actual: actualSweep,
      shadowFit: shadowFitSweep,
      shadowActual: shadowSweep,
      colours: { seaBefore, forest, castle, beforeLoss, afterLoss },
      stats,
      memory: mem,
    });

    const fpsFloor = Math.min(55, (1000 / vsync) * 0.9);
    expect(fitSweep.frames.fps, 'pan/zoom fps, 50k stamps all on screen').toBeGreaterThanOrEqual(fpsFloor);
    expect(actualSweep.frames.fps, 'pan/zoom fps, 50k stamps at 100%').toBeGreaterThanOrEqual(fpsFloor);
    expect(fitSweep.work.workP95, 'frame CPU work p95 while panning 50k stamps').toBeLessThanOrEqual(8);
  });
}
