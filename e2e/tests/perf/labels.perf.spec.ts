import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { BASE_URL } from '../../env';
import { test, expect } from '../flows/scratch';
import { PERF_OUT, dragPath, measureVsync, memory, startFrames, stopFrames, summarize, writePerf } from './perf';

/** Phase 6 labels perf (Plan/07 Phase 6, Plan/04 §4.3), production build, real GPU, both
 * renderers. The Phase 5 scene (vector.perf.spec.ts: an 8K atlas, 50,000 real Wonderdraft stamps,
 * 500 paths, 100 territories) plus 2,000 MSDF labels - straight, WD arcs and own splines, in six
 * fonts, most outlined, a third with glow, some with soft shadows:
 *   - pan + wheel-zoom sweep at fit zoom and at 100%: >= 55 fps (or 90% of the display rate);
 *   - dragging one label every frame (a live vector stroke): no frame over 25 ms, one undo step;
 *   - the labels really draw (a big red label changes the pixels under it), every font's atlas
 *     arrived and every label has a mesh.
 * Items are written through `editor.editVector`, so this spec doesn't depend on the label tool.
 * The font atlases come from the backend (GET /editor-fonts, build_label_fonts.py must have run). */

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

/** Every renderer has caught up (strips, fonts and stamp art loaded, meshes current). */
const settleAll = (page: Page) =>
  page.evaluate(async () => {
    const s = window.__wwEditor!.scene as unknown as Record<string, { settled?: () => Promise<void> } | undefined>;
    await s.objects?.settled?.();
    await s.paths?.settled?.();
    await s.regions?.settled?.();
    await s.shapes?.settled?.();
    await s.labels?.settled?.();
  });

for (const want of ['webgpu', 'webgl'] as const) {
  test(`2,000 labels over the Phase 5 scene at 8K on ${want}: pan/zoom fps, label drag`, async ({ page, scratch, baseURL }) => {
    test.setTimeout(300_000);
    await seedConsent(page, want === 'webgl');
    await page.route(`**${STAMP_PREFIX}**`, async (route) => {
      const rel = decodeURIComponent(new URL(route.request().url()).pathname.slice(STAMP_PREFIX.length));
      if (rel.includes('..')) return route.fulfill({ status: 404 });
      await route.fulfill({ status: 200, contentType: 'image/png', body: readFileSync(path.join(ATLASES, rel)) });
    });
    // The desktop-perf project has no baseURL (the shell serves the app on E2E_APP_PORT).
    const origin = new URL(baseURL ?? BASE_URL).origin;
    const trees = [...atlasAssets(origin, 'default', 'leafy-tree', 'trees'), ...atlasAssets(origin, 'default', 'brushed-spruce', 'trees')];
    const mountains = atlasAssets(origin, 'default', 'penciled-mountains-large', 'mountains');

    const created = await scratch.create('map-projects', {
      world_id: scratch.world.id,
      mode: 'atlas',
      name: 'E2E Labels 8K',
      width: 8192,
      height: 8192,
      document: { schemaVersion: 1, mode: 'atlas', canvas: { width: 8192, height: 8192 } },
    });
    await page.goto(scratch.worldUrl(`/editor/${created.slug ?? created.id}`));
    await page.waitForFunction(() => !!window.__wwEditor?.ready && window.__wwEditor.scene.framesRendered > 2, null, { timeout: 60_000 });
    const renderer = await page.evaluate(() => window.__wwEditor!.host.rendererName as string);
    expect(renderer, 'Pixi gave a different renderer than asked for').toBe(want);
    const vsync = await measureVsync(page);
    const seaBefore = await regionMean(page, 4096 - 16, 1500 - 16, 32);

    // ---- setup: the Phase 5 scene, then 2,000 labels
    const setup = await page.evaluate(
      async ({ trees, mountains }) => {
        const { editor } = window.__wwEditor!;
        const rows = [...trees, ...mountains] as Array<{ id: string }>;
        const byId = new Map(rows.map((r) => [r.id, r]));
        editor.assets = { get: (id: string) => byId.get(id), ensure: async () => undefined, subscribe: () => () => undefined } as never;
        let s = 777;
        const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
        const stampLayer: string = await editor.addLayer('stamps', 'Forest');
        const ids = rows.map((t) => t.id);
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

        // 2,000 labels: a third straight (some rotated), a third WD arcs, a third own splines.
        const labelsLayer: string = await editor.addLayer('labels', 'Names');
        const fonts = ['IM Fell DW Pica', 'IM Fell English Italic', 'Aladin', 'Cinzel Decorative', 'Merriweather', 'Uncial Antiqua'];
        const words = ['Eboron', 'Kingdom of the North', 'Sea of Whispers', 'Old Harbour', 'Greyfall', 'The Ashen Wastes', 'Mirewood', 'Kharzûl Peaks', 'Saint Œlric', 'Dún Ríona', 'Westmarch', 'Lake Vell'];
        const labels = [];
        for (let i = 0; i < 2000; i++) {
          const size = 40 + Math.round(rnd() * 120);
          const l: Record<string, unknown> = {
            id: `t${i}`,
            layer: labelsLayer,
            text: words[i % words.length] + (i % 17 === 0 ? '\nand Isles' : ''),
            x: Math.round(300 + rnd() * 7600),
            y: Math.round(300 + rnd() * 7600),
            font: fonts[i % fonts.length],
            size,
            colour: ['#3b2a1a', '#562c24', '#1c2c4c', '#f1e6c9'][i % 4],
          };
          if (i % 3 === 0 && i % 2 === 0) l.rotation = (rnd() - 0.5) * 0.8;
          if (i % 3 === 1) l.curve = (rnd() < 0.5 ? -1 : 1) * (0.2 + rnd() * 0.5);
          if (i % 3 === 2) {
            const w = size * 4;
            l.spline = [-w, Math.round((rnd() - 0.5) * size * 2), 0, Math.round((rnd() - 0.5) * size * 2), w, Math.round((rnd() - 0.5) * size * 2)];
          }
          if (i % 5 !== 0) l.outline = { width: Math.max(1, size * 0.06), colour: '#d6caab', opacity: 0.7 };
          if (i % 3 === 0) l.glow = { width: size * 0.08, colour: '#ffffff', opacity: 0.5 };
          if (i % 5 === 0) l.shadow = { dx: 3, dy: 4, blur: 4, colour: '#000000', opacity: 0.5 };
          if (i % 7 === 0) l.letterSpacing = 0.2;
          labels.push(l);
        }
        // The test label: big and red, at the top of the map, over everything else.
        labels.push({ id: 'test-label', layer: labelsLayer, text: 'MMMM', x: 4096, y: 1500, font: 'Merriweather', size: 600, colour: '#e01010', z: 10 });
        await editor.editVector('labels', 'labels', { put: labels, remove: [] });
        await editor.idle();
        return { labelsLayer, labels: editor.doc.labels.length, paths: editor.doc.paths.length, regions: editor.doc.regions.length, objects: editor.objectsOf(stampLayer).length };
      },
      { trees, mountains },
    );
    expect(setup).toMatchObject({ labels: 2001, paths: 500, regions: 100, objects: 50_000 });
    await settleAll(page);
    await page.waitForFunction(() => window.__wwEditor!.scene.objects.texturesReady, null, { timeout: 30_000 });
    const labelStats = await page.evaluate(() => {
      const l = window.__wwEditor!.scene.labels;
      return { labels: l.labelCount, chunks: l.chunkCount, quads: l.quadCount, waiting: l.waitingFonts, gpuBytes: l.gpuBytes };
    });
    expect(labelStats.waiting, 'every font atlas arrived (has build_label_fonts.py run?)').toEqual([]);
    expect(labelStats.labels, 'every label has a mesh').toBe(2001);

    // ---- the labels draw: the red label's 'M' stem covers the sea under it
    const red = await regionMean(page, 4096 - 16, 1500 - 16, 32);
    const redRow = await page.evaluate(() => {
      // Scan a row across the label: some pixels must be strongly red.
      const px = window.__wwEditor!.scene.renderRegion(4096 - 1200, 1500, 2400, 1) as Uint8Array;
      let n = 0;
      for (let i = 0; i < px.length; i += 4) if (px[i] > 180 && px[i + 1] < 80 && px[i + 2] < 80) n++;
      return n;
    });
    expect(redRow, `the red test label drew (row scan; mean at centre ${red} vs sea ${seaBefore})`).toBeGreaterThan(100);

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
      await page.screenshot({ path: path.join(PERF_OUT, `labels-${label}-${project()}-${want}.png`) });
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

    // ---- label drag: one label moved every frame through a live vector stroke
    const undoBefore = await page.evaluate(() => window.__wwEditor!.editor.history.snapshot().labels.length);
    await page.evaluate(() => window.__wwEditor!.scene.recorder.reset());
    await startFrames(page);
    const drag = await page.evaluate(
      (layer) =>
        new Promise<{ moves: number; strokeMs: number[]; frameMs: number[] }>((resolve) => {
          const { editor } = window.__wwEditor!;
          // A busy one: an outlined, glowing arc near the middle of the map.
          const base = editor.vectorItem('labels', 't1500')!;
          editor.beginVectorStroke('labels', layer, 'Move label');
          const strokeMs: number[] = [];
          const frameMs: number[] = [];
          let last = 0;
          let i = 0;
          const step = (now: number) => {
            if (last) frameMs.push(now - last);
            last = now;
            const t0 = performance.now();
            editor.vectorStrokeAdd({ put: [{ ...base, x: base.x + Math.round(Math.sin(i / 10) * 600), y: base.y + i * 2 }], remove: [] });
            strokeMs.push(performance.now() - t0);
            if (++i < 180) requestAnimationFrame(step);
            else void editor.endVectorStroke().then(() => resolve({ moves: i, strokeMs, frameMs }));
          };
          requestAnimationFrame(step);
        }),
      setup.labelsLayer,
    );
    const outerFrames = await stopFrames(page, vsync);
    const dragFrames = summarize(drag.frameMs, vsync);
    const dragWork = await page.evaluate(() => window.__wwEditor!.scene.recorder.summary());
    const undoAfter = await page.evaluate(() => window.__wwEditor!.editor.history.snapshot().labels.length);
    expect(undoAfter - undoBefore, 'the whole drag is one undo step').toBe(1);
    const strokeSorted = [...drag.strokeMs].sort((a, b) => a - b);

    // ---- crispness record: one outlined + glowing label at 800 % and the whole map at 10 %
    for (const [zoom, tag] of [
      [8, '800'],
      [0.1, '10'],
    ] as const) {
      await page.evaluate((z) => {
        const { editor, scene } = window.__wwEditor!;
        const t = editor.vectorItem('labels', 't0')!;
        const v = scene.viewSize;
        editor.camera.set(v.width / 2 - t.x * z, v.height / 2 - t.y * z, z);
      }, zoom);
      await page.waitForTimeout(250);
      await page.screenshot({ path: path.join(PERF_OUT, `labels-zoom${tag}-${project()}-${want}.png`) });
    }

    const mem = await memory(page, () => page.evaluate(() => window.__wwEditor!.scene.gpuBytes()));
    writePerf(`labels-${project()}-${want}`, {
      renderer,
      vsyncMs: vsync,
      labels: labelStats,
      fit: fitSweep,
      actual: actualSweep,
      drag: { frames: dragFrames, outerFrames, firstStrokeMs: drag.strokeMs.slice(0, 4), work: dragWork, strokeP50: strokeSorted[Math.floor(strokeSorted.length / 2)], strokeP95: strokeSorted[Math.floor(strokeSorted.length * 0.95)] },
      colours: { seaBefore, red, redRow },
      memory: mem,
    });

    const fpsFloor = Math.min(55, (1000 / vsync) * 0.9);
    expect(fitSweep.frames.fps, 'pan/zoom fps, 2,000 labels over the Phase 5 scene').toBeGreaterThanOrEqual(fpsFloor);
    expect(actualSweep.frames.fps, 'pan/zoom fps at 100%').toBeGreaterThanOrEqual(fpsFloor);
    expect(dragFrames.over25ms, `label drag: no dropped frames (${JSON.stringify(dragFrames)})`).toBe(0);
  });
}
