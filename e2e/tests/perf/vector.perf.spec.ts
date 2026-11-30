import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { test, expect } from '../flows/scratch';
import { PERF_OUT, dragPath, measureVsync, memory, startFrames, stopFrames, summarize, writePerf } from './perf';

/** Phase 5 paths / territories perf (Plan/07 Phase 5, Plan/04 §4.3), production build, real GPU,
 * both renderers. An 8K atlas with 50,000 real Wonderdraft stamps (as objects.perf), 500 paths
 * (every style, some rough, some textured, some over the objects) and 100 overlapping territories
 * (every border style, smoothing, sort orders):
 *   - pan + wheel-zoom sweep at fit zoom and at 100%: >= 55 fps (or 90% of the display rate);
 *   - dragging one path's control point every frame (a live vector stroke, the path tool's edit
 *     drag): no frame over 25 ms, and the drag is one undo step;
 *   - the vector layers really draw (a road changes the pixels under it).
 * Items are written through `editor.editVector`, so this spec does not depend on the tools. */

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

/** Every vector renderer has caught up (strips loaded, meshes current). */
const settleVectors = (page: Page) =>
  page.evaluate(async () => {
    const s = window.__wwEditor!.scene as unknown as Record<string, { settled?: () => Promise<void> } | undefined>;
    await s.objects?.settled?.();
    await s.paths?.settled?.();
    await s.regions?.settled?.();
    await s.shapes?.settled?.();
  });

for (const want of ['webgpu', 'webgl'] as const) {
  test(`500 paths + 100 territories + 50,000 stamps at 8K on ${want}: pan/zoom fps, path drag`, async ({ page, scratch, baseURL }) => {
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

    const created = await scratch.create('map-projects', {
      world_id: scratch.world.id,
      mode: 'atlas',
      name: 'E2E Vector 8K',
      width: 8192,
      height: 8192,
      document: { schemaVersion: 1, mode: 'atlas', canvas: { width: 8192, height: 8192 } },
    });
    await page.goto(scratch.worldUrl(`/editor/${created.slug ?? created.id}`));
    await page.waitForFunction(() => !!window.__wwEditor?.ready && window.__wwEditor.scene.framesRendered > 2, null, { timeout: 60_000 });
    const renderer = await page.evaluate(() => window.__wwEditor!.host.rendererName as string);
    expect(renderer, 'Pixi gave a different renderer than asked for').toBe(want);
    const vsync = await measureVsync(page);
    const seaBefore = await regionMean(page, 4096 - 32, 4096 - 32, 64);

    // ---- setup: 50,000 stamps, 500 paths, 100 territories
    const setup = await page.evaluate(
      async ({ trees, mountains }) => {
        const { editor } = window.__wwEditor!;
        const rows = [...trees, ...mountains] as Array<{ id: string }>;
        const byId = new Map(rows.map((r) => [r.id, r]));
        editor.assets = { get: (id: string) => byId.get(id), ensure: async () => undefined, subscribe: () => () => undefined } as never;
        let s = 777;
        const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
        const stampLayer: string = await editor.addLayer('stamps', 'Forest');
        const ids = [...trees, ...mountains].map((t: { id: string }) => t.id);
        let n = 0;
        for (let batch = 0; batch < 5; batch++) {
          const put = [];
          for (let i = 0; i < 10_000; i++) put.push({ id: `o${n++}`, asset: ids[Math.floor(rnd() * ids.length)], x: Math.round(rnd() * 8192), y: Math.round(rnd() * 8192) });
          await editor.editObjects(stampLayer, `stamps ${batch}`, { put, remove: [] });
        }
        const pathsLayer: string = await editor.addLayer('paths', 'Roads');
        const regionsLayer: string = await editor.addLayer('regions', 'Kingdoms');
        const styles = ['solid', 'blended', 'dotted', 'dashed', 'dashDot', 'dashDotDot', 'arrows', 'double', 'hash', 'outlined', 'road', 'cobble', 'stream', 'cliff', 'wall'];
        const paths = [];
        for (let i = 0; i < 500; i++) {
          const pts: number[] = [];
          let x = rnd() * 8192;
          let y = rnd() * 8192;
          const k = 3 + Math.floor(rnd() * 6);
          for (let j = 0; j < k; j++) {
            pts.push(Math.round(x), Math.round(y));
            x = Math.min(8192, Math.max(0, x + (rnd() - 0.5) * 900));
            y = Math.min(8192, Math.max(0, y + (rnd() - 0.5) * 900));
          }
          const style = styles[i % styles.length];
          const textured = i % styles.length >= 10;
          const p: Record<string, unknown> = { id: `p${i}`, layer: pathsLayer, points: pts, style, colour: textured ? '#ffffff' : '#3b2a1a', width: textured ? 24 : 2 + (i % 6) };
          if (i % 3 === 0) {
            p.roughness = 0.5;
            p.seed = i;
          }
          if (i % 10 === 0) p.overObjects = true;
          paths.push(p);
        }
        // The test road: straight across the middle, over the objects (sea under it otherwise).
        paths.push({ id: 'test-road', layer: pathsLayer, points: [3000, 4096, 4096, 4096, 5200, 4096], style: 'solid', colour: '#c03020', width: 40, overObjects: true });
        await editor.editVector('paths', 'paths', { put: paths, remove: [] });
        const borders = ['solid', 'dash', 'darkDot', 'gradient'];
        const regions = [];
        for (let i = 0; i < 100; i++) {
          const cx = 400 + rnd() * 7400;
          const cy = 400 + rnd() * 7400;
          const r = 250 + rnd() * 700;
          const pts: number[] = [];
          const k = 8 + Math.floor(rnd() * 10);
          for (let j = 0; j < k; j++) {
            const a = (j / k) * Math.PI * 2;
            const rr = r * (0.7 + rnd() * 0.5);
            pts.push(Math.round(cx + Math.cos(a) * rr), Math.round(cy + Math.sin(a) * rr));
          }
          regions.push({ id: `r${i}`, layer: regionsLayer, points: pts, colour: ['#b03a2e', '#2e6fb0', '#3a9a40', '#9a7a20'][i % 4], borderWidth: 3 + (i % 8), borderStyle: borders[i % 4], innerOpacity: 0.25, smoothing: (i % 5) / 4, sort: i % 7 });
        }
        await editor.editVector('regions', 'regions', { put: regions, remove: [] });
        await editor.idle();
        return { pathsLayer, paths: editor.doc.paths.length, regions: editor.doc.regions.length, objects: editor.objectsOf(stampLayer).length };
      },
      { trees, mountains },
    );
    expect(setup).toMatchObject({ paths: 501, regions: 100, objects: 50_000 });
    await settleVectors(page);
    await page.waitForFunction(() => window.__wwEditor!.scene.objects.texturesReady, null, { timeout: 30_000 });

    // ---- the road draws
    const road = await regionMean(page, 4096 - 8, 4096 - 8, 16);
    const diff = Math.abs(road[0] - seaBefore[0]) + Math.abs(road[1] - seaBefore[1]) + Math.abs(road[2] - seaBefore[2]);
    expect(diff, `the test road changed the pixels (${road} vs sea ${seaBefore})`).toBeGreaterThan(60);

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
      await page.screenshot({ path: path.join(PERF_OUT, `vector-${label}-${project()}-${want}.png`) });
      return { frames, work };
    };
    await page.evaluate(() => {
      const { editor, scene } = window.__wwEditor!;
      const v = scene.viewSize;
      editor.camera.fit({ x: 0, y: 0, width: 8192, height: 8192 }, v.width, v.height, 16);
    });
    const fitSweep = await sweep('fit');
    await page.evaluate(() => {
      const { editor, scene } = window.__wwEditor!;
      const v = scene.viewSize;
      editor.camera.set(v.width / 2 - 4096, v.height / 2 - 4096, 1);
    });
    const actualSweep = await sweep('100');

    // ---- path drag: one control point moved every frame through a live vector stroke
    const undoBefore = await page.evaluate(() => window.__wwEditor!.editor.history.snapshot().labels.length);
    await page.evaluate(() => window.__wwEditor!.scene.recorder.reset());
    await startFrames(page);
    const drag = await page.evaluate(
      (layer) =>
        new Promise<{ moves: number; strokeMs: number[]; frameMs: number[] }>((resolve) => {
          const { editor } = window.__wwEditor!;
          const base = editor.vectorItem('paths', 'test-road')!;
          editor.beginVectorStroke('paths', layer, 'Move point');
          const strokeMs: number[] = [];
          // Frame intervals measured by the drag's own rAF loop: from its first move to its last,
          // without the harness's evaluate round trip that lands in the outer recorder's first frames.
          const frameMs: number[] = [];
          let last = 0;
          let i = 0;
          const step = (now: number) => {
            if (last) frameMs.push(now - last);
            last = now;
            const t0 = performance.now();
            const pts = base.points.slice();
            pts[3] = 4096 + Math.round(Math.sin(i / 10) * 600);
            editor.vectorStrokeAdd({ put: [{ ...base, points: pts }], remove: [] });
            strokeMs.push(performance.now() - t0);
            if (++i < 180) requestAnimationFrame(step);
            else void editor.endVectorStroke().then(() => resolve({ moves: i, strokeMs, frameMs }));
          };
          requestAnimationFrame(step);
        }),
      setup.pathsLayer,
    );
    const outerFrames = await stopFrames(page, vsync);
    const dragFrames = summarize(drag.frameMs, vsync);
    // Where the long frames fall (index into the drag's frame intervals) - for the report.
    const slowFrames = await page.evaluate(() => {
      const t = (window as unknown as { __perfFrames?: { t: number[] } }).__perfFrames?.t ?? [];
      return t.map((v, i) => [i, Math.round(v * 10) / 10]).filter(([, v]) => v > 20);
    });
    const dragWork = await page.evaluate(() => window.__wwEditor!.scene.recorder.summary());
    const undoAfter = await page.evaluate(() => window.__wwEditor!.editor.history.snapshot().labels.length);
    expect(undoAfter - undoBefore, 'the whole drag is one undo step').toBe(1);
    const strokeSorted = [...drag.strokeMs].sort((a, b) => a - b);

    const mem = await memory(page, () => page.evaluate(() => window.__wwEditor!.scene.gpuBytes()));
    writePerf(`vector-${project()}-${want}`, {
      renderer,
      vsyncMs: vsync,
      fit: fitSweep,
      actual: actualSweep,
      drag: { frames: dragFrames, outerFrames, firstStrokeMs: drag.strokeMs.slice(0, 4), work: dragWork, slowFrames, strokeP50: strokeSorted[Math.floor(strokeSorted.length / 2)], strokeP95: strokeSorted[Math.floor(strokeSorted.length * 0.95)] },
      colours: { seaBefore, road },
      memory: mem,
    });

    const fpsFloor = Math.min(55, (1000 / vsync) * 0.9);
    expect(fitSweep.frames.fps, 'pan/zoom fps, 500 paths + 100 territories + 50k stamps on screen').toBeGreaterThanOrEqual(fpsFloor);
    expect(actualSweep.frames.fps, 'pan/zoom fps at 100%').toBeGreaterThanOrEqual(fpsFloor);
    expect(dragFrames.over25ms, `path drag: no dropped frames (${JSON.stringify(dragFrames)})`).toBe(0);
  });
}
