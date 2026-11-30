import '../perf/perf'; // window.__wwEditor typing
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';

/** Phase 4 objects flow (Plan/07 "place 1,000 trees, select 100, rotate, undo"): scatter a forest
 * through the automation bridge (scatter.fill on land + a scatter.stroke), check the GPU and CPU
 * placement agree byte for byte, select 100 trees and rotate them, undo, save, reload - the
 * objects are equal and the rendered map matches (no channel off by more than 2, <= 0.01% of
 * pixels off at all). Writes go to a scratch world. Helpers are the river flow's (each spec file
 * stands alone). */

type Batch = { ok: boolean; steps: number; error?: string; results: Array<{ name: string; ok: boolean; result?: any; error?: string }> };
declare global {
  interface Window {
    worldwatcher?: {
      automation?: {
        command(commands: Array<{ name: string; args?: unknown }>, opts?: { label?: string }): Promise<Batch>;
        document(select?: string[] | string): Promise<Record<string, any>>;
      };
    };
  }
}

test.use({ channel: 'chromium', launchOptions: { args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'] } });

async function seedConsent(page: Page) {
  await page.addInitScript(() => {
    if (!localStorage.getItem('worldwatcher-editor-ui'))
      localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state: { rememberedConsent: 'allowed' }, version: 1 }));
  });
}

const bridge = (page: Page) => page.waitForFunction(() => !!window.worldwatcher?.automation, null, { timeout: 15_000 });
const run = async (page: Page, commands: Array<{ name: string; args?: unknown }>) => {
  const res = await page.evaluate((c) => window.worldwatcher!.automation!.command(c as never), commands);
  expect(res.ok, res.error ?? JSON.stringify(res.results.find((r) => !r.ok))).toBe(true);
  return res;
};
const query = (page: Page, select: string[]) => page.evaluate((s) => window.worldwatcher!.automation!.document(s), select);

/** The whole map rendered at 1:1 through the real pipeline, box-downsampled 4:1, once two
 * consecutive renders agree (after edits, theme textures and the field have settled). */
async function settledCanvas(page: Page): Promise<{ hash: string; png: Buffer }> {
  const ready = await page.evaluate(async () => {
    const { editor, scene } = window.__wwEditor!;
    await editor.idle();
    await scene.look.settled();
    await scene.fieldSettled();
    await scene.texturePaint?.settled?.();
    await scene.objects.settled();
    return scene.look.texturesReady as boolean;
  });
  expect(ready, 'theme textures loaded').toBe(true);
  let prev = '';
  for (let i = 0; i < 40; i++) {
    const b64 = await page.evaluate(async () => {
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const { editor, scene } = window.__wwEditor!;
      const { width, height } = editor.doc.canvas;
      const w = Math.round(width / 4);
      const h = Math.round(height / 4);
      const full = scene.renderRegion(0, 0, width, height) as Uint8Array;
      const out = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++)
          for (let c = 0; c < 4; c++) {
            let s = 0;
            for (let dy = 0; dy < 4; dy++) for (let dx = 0; dx < 4; dx++) s += full[((y * 4 + dy) * width + x * 4 + dx) * 4 + c];
            out[(y * w + x) * 4 + c] = s / 16;
          }
      const cv = new OffscreenCanvas(w, h);
      cv.getContext('2d')!.putImageData(new ImageData(out, w, h), 0, 0);
      const bytes = new Uint8Array(await (await cv.convertToBlob({ type: 'image/png' })).arrayBuffer());
      let s = '';
      for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return btoa(s);
    });
    const png = Buffer.from(b64, 'base64');
    const hash = createHash('sha256').update(png).digest('hex');
    if (hash === prev) return { hash, png };
    prev = hash;
    await page.waitForTimeout(150);
  }
  throw new Error('the render never settled');
}

async function diffImages(page: Page, a: Buffer, b: Buffer) {
  return page.evaluate(
    async ([x, y]) => {
      const decode = async (b64: string) => {
        const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
        const c = new OffscreenCanvas(bmp.width, bmp.height);
        const g = c.getContext('2d')!;
        g.drawImage(bmp, 0, 0);
        return g.getImageData(0, 0, bmp.width, bmp.height).data;
      };
      const [p, q] = await Promise.all([decode(x), decode(y)]);
      if (p.length !== q.length) return { sizeMismatch: true, max: 255, differing: p.length, total: p.length / 4 };
      let max = 0;
      let differing = 0;
      for (let i = 0; i < p.length; i += 4) {
        const d = Math.max(Math.abs(p[i] - q[i]), Math.abs(p[i + 1] - q[i + 1]), Math.abs(p[i + 2] - q[i + 2]));
        if (d) differing++;
        if (d > max) max = d;
      }
      return { sizeMismatch: false, max, differing, total: p.length / 4 };
    },
    [a.toString('base64'), b.toString('base64')] as const,
  );
}

/** "Match": no channel off by more than 2, at most 0.01% of pixels off at all (GPU float maths is
 * not bit-exact across a recompute). */
async function expectSameImage(page: Page, name: string, a: Buffer, b: Buffer) {
  const r = await diffImages(page, a, b);
  if (r.max > 2 || r.differing > r.total * 1e-4) {
    writeFileSync(test.info().outputPath(`${name}-a.png`), a);
    writeFileSync(test.info().outputPath(`${name}-b.png`), b);
  }
  expect(r.sizeMismatch, `${name}: same size`).toBe(false);
  expect(r.max, `${name}: largest channel difference`).toBeLessThanOrEqual(2);
  expect(r.differing, `${name}: pixels that differ at all (of ${r.total})`).toBeLessThanOrEqual(r.total * 1e-4);
}

const historyLabels = async (page: Page) => (await query(page, ['history'])).history.labels as string[];


const objectsJson = (page: Page) =>
  page.evaluate(() => {
    const objs = window.__wwEditor!.editor.doc.objects as Record<string, Array<{ id: string }>>;
    const out: Record<string, unknown[]> = {};
    for (const k of Object.keys(objs).sort()) out[k] = [...objs[k]].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return JSON.stringify(out);
  });

test('objects: scatter 1,000+ trees, GPU = CPU, select 100, rotate, undo, reload - objects and pixels match', async ({ page, scratch }) => {
  test.setTimeout(240_000);
  await seedConsent(page);
  await page.goto(scratch.worldUrl('/atlas'));
  await bridge(page);

  const created = await run(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name: 'E2E Objects', width: 4096, height: 2048 } }]);
  scratch.track('map-projects', created.results[0].result.projectId as string);
  await page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 30_000 });
  await run(page, [{ name: 'landmass.generate', args: { pattern: 'pangaea', seed: 4242, waterLevel: 0.3 } }]);
  const layer = (await run(page, [{ name: 'layer.add', args: { kind: 'stamps', name: 'Forest' } }])).results[0].result.layerId as string;
  expect(layer).toBeTruthy();
  // The four narrowest built-in trees: the 1,000-tree count assumes WD-sized trees, and the paged
  // catalogue's first rows (HD cedars, ink trees) are 2-5x wider.
  const found = await run(page, [{ name: 'asset.search', args: { categories: ['trees'], sources: ['wonderdraft'], limit: 300 } }]);
  const trees = (found.results[0].result.items as Array<{ id: string; width: number }>)
    .sort((p, q) => p.width - q.width || (p.id < q.id ? -1 : 1))
    .slice(0, 4)
    .map((t) => t.id);
  expect(trees.length, 'tree stamps in the catalogue (seed_editor_assets.py)').toBeGreaterThan(0);
  await run(page, [{ name: 'asset.pick', args: { ids: trees } }]);
  await run(page, [{ name: 'camera.fit', args: {} }]);

  // The GPU placement must equal the CPU's (the worker's self-test decides whether it runs).
  const status = (await run(page, [{ name: 'scatter.status' }])).results[0].result as { gpu: { ok: boolean; detail: string } | null };
  console.log(`scatter GPU self-test: ${JSON.stringify(status.gpu)}`);
  // A 3 px spacing over the whole 4096x2048 map = ~3.7M cells: the size of an 8K map filled at 6 px.
  const probe = (await run(page, [{ name: 'scatter.preview', args: { region: 'polygon', polygon: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }], spacing: 1, scale: 1 } }])).results[0].result;
  const big = { region: 'all', spacing: Math.round((3 / (probe.spacing as number)) * 1e4) / 1e4, scale: 1, seed: 9 };
  const cpu = (await run(page, [{ name: 'scatter.preview', args: { ...big, backend: 'cpu' } }])).results[0].result;
  const gpu = (await run(page, [{ name: 'scatter.preview', args: { ...big, backend: 'gpu' } }])).results[0].result;
  console.log(`dense whole-map preview: ${cpu.candidates} cells, ${cpu.placed} objects; CPU ${cpu.computeMs} ms, ${gpu.backend.toUpperCase()} ${gpu.computeMs} ms`);
  expect(gpu.placed).toBe(cpu.placed);
  if (status.gpu?.ok) expect(gpu.backend).toBe('gpu');

  const landOnly = await settledCanvas(page);
  // Fill the land with trees (worker / GPU path), then a brush stroke on top: >= 1,000 trees.
  const fill = (await run(page, [{ name: 'scatter.fill', args: { region: 'land', seed: 7, density: 0.6 } }])).results[0].result;
  expect(fill.changed).toBe(true);
  const stroke = (await run(page, [{ name: 'scatter.stroke', args: { points: [{ x: 1200, y: 900 }, { x: 1800, y: 1000 }, { x: 2400, y: 900 }], size: 400, spray: true, seed: 8, rate: 2 } }])).results[0].result;
  const total = (fill.placed as number) + (stroke.placed as number);
  console.log(`placed ${fill.placed} by fill (${fill.backend}, ${fill.computeMs} ms compute, ${fill.ms} ms total) + ${stroke.placed} by stroke`);
  expect(total).toBeGreaterThanOrEqual(1000);
  const labels = await historyLabels(page);
  expect(labels.some((l) => /^Scatter [\d,]+ trees/.test(l))).toBe(true);
  // Same fill with the CPU forced on an empty copy of the state = the same objects.
  const placedJson = await objectsJson(page);
  const forest = await settledCanvas(page);
  const drawn = await diffImages(page, landOnly.png, forest.png);
  expect(drawn.differing, 'pixels the trees changed').toBeGreaterThan(2000);

  // Select 100 trees, rotate them, undo: back to exactly the same objects and pixels.
  const ids = await page.evaluate((l) => (window.__wwEditor!.editor.doc.objects[l] as Array<{ id: string }>).slice(0, 100).map((o) => o.id), layer);
  const sel = (await run(page, [{ name: 'select.set', args: { layerId: layer, ids } }])).results[0].result;
  expect(sel.count).toBe(100);
  await run(page, [{ name: 'transform.apply', args: { rotate: 35 } }]);
  expect(await objectsJson(page)).not.toBe(placedJson);
  await run(page, [{ name: 'history.undo' }]);
  expect(await objectsJson(page)).toBe(placedJson);
  await run(page, [{ name: 'select.clear' }]);
  await expectSameImage(page, 'undo', forest.png, (await settledCanvas(page)).png);

  // Undo the fill + stroke, redo them with the CPU forced: identical objects.
  await run(page, [{ name: 'history.undo' }]);
  await run(page, [{ name: 'history.undo' }]);
  expect(await page.evaluate((l) => (window.__wwEditor!.editor.doc.objects[l] ?? []).length, layer)).toBe(0);
  await run(page, [
    { name: 'scatter.fill', args: { region: 'land', seed: 7, density: 0.6, backend: 'cpu' } },
    { name: 'scatter.stroke', args: { points: [{ x: 1200, y: 900 }, { x: 1800, y: 1000 }, { x: 2400, y: 900 }], size: 400, spray: true, seed: 8, rate: 2 } },
  ]);
  expect(await objectsJson(page)).toBe(placedJson);

  const saved = await run(page, [{ name: 'project.save' }]);
  expect(saved.results[0].result).toMatchObject({ saved: true });
  await page.reload();
  await bridge(page);
  await expect.poll(async () => (await query(page, ['editorOpen'])).editorOpen, { timeout: 30_000 }).toBe(true);
  expect(await objectsJson(page)).toBe(placedJson);
  await run(page, [{ name: 'camera.fit', args: {} }]);
  await expectSameImage(page, 'reload', forest.png, (await settledCanvas(page)).png);
});
