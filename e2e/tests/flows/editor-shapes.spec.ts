import '../perf/perf'; // window.__wwEditor typing
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';

/** Phase 5 shapes (Plan/03 §7, the shape tool U): on a battlemap, a rectangle floor filled with a
 * material, a polygon pond in a flat colour and an ellipse with a border -> the material really
 * draws (not its flat mean colour) -> more edits, undo -> save, reload: the shapes are equal and
 * the pixels match (<= 2 levels per channel, <= 0.01% of pixels). Through the automation bridge's
 * browser fallback; writes go to a scratch world. */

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
/** The shapes as stored, sorted by id (the set is unordered). */
const shapesSig = (page: Page) => page.evaluate(() => JSON.stringify([...window.__wwEditor!.editor.doc.shapes].sort((a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : 1))));

async function settle(page: Page) {
  const ready = await page.evaluate(async () => {
    const { editor, scene } = window.__wwEditor!;
    await editor.idle();
    await scene.look.settled();
    await scene.fieldSettled();
    await scene.texturePaint?.settled();
    await scene.objects?.settled?.();
    await scene.shapes.settled();
    return scene.look.texturesReady as boolean;
  });
  expect(ready, 'theme textures loaded').toBe(true);
}

/** One region at 1:1 through the real pipeline, as raw RGBA. */
const region = (page: Page, x: number, y: number, w: number, h: number) =>
  page.evaluate(
    async ([x, y, w, h]) => {
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return Array.from(window.__wwEditor!.scene.renderRegion(x, y, w, h) as Uint8Array);
    },
    [x, y, w, h] as const,
  );

/** The whole map at 1:1, box-downsampled 4:1, once two consecutive renders agree. */
async function settledCanvas(page: Page): Promise<{ hash: string; png: Buffer }> {
  await settle(page);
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

test('phase 5 shapes: material floor, pond, bordered ellipse -> undo -> reload, shapes and pixels match', async ({ page, scratch }) => {
  test.setTimeout(240_000);
  await seedConsent(page);
  await page.goto(scratch.worldUrl('/atlas'));
  await bridge(page);

  const created = await run(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name: 'E2E Shapes', mode: 'battlemap', squaresX: 20, squaresY: 20, pxPerSquare: 140 } }]);
  scratch.track('map-projects', created.results[0].result.projectId as string);
  await run(page, [{ name: 'camera.fit', args: {} }]);
  const blank = await settledCanvas(page);

  // A cobblestone floor 8 x 6 squares, a pond on it, a grass ellipse with a border.
  const floor = (await run(page, [{ name: 'shape.add', args: { kind: 'rect', box: { cx: 980, cy: 980, rx: 560, ry: 420 }, fill: { material: 'cobble' } } }])).results[0].result;
  await run(page, [
    {
      name: 'shape.add',
      args: { kind: 'polygon', points: [{ x: 700, y: 760 }, { x: 1000, y: 700 }, { x: 1180, y: 860 }, { x: 1060, y: 1100 }, { x: 760, y: 1040 }], fill: { material: '', colour: '#3a6f9a', opacity: 0.85 } },
    },
  ]);
  const ell = (await run(page, [{ name: 'shape.add', args: { kind: 'ellipse', box: { cx: 2000, cy: 2000, rx: 420, ry: 280, rotation: 20 }, fill: { material: 'grass' }, border: { style: 'solid', colour: '#3b2a1a', width: 14 } } }]))
    .results[0].result;
  expect(floor.layerId).toBe(ell.layerId);
  expect(JSON.parse(await shapesSig(page))).toHaveLength(3);

  // The material draws its texture, not the flat mean colour: a 120 px window inside one floor
  // square (clear of the grid lines and the pond) differs once the floor is switched to flat.
  await settle(page);
  const win = [1270, 1130, 120, 120] as const;
  const textured = await region(page, ...win);
  await run(page, [{ name: 'shape.update', args: { id: floor.id, fill: { material: '', colour: '#6b6760' } } }]);
  await settle(page);
  const flat = await region(page, ...win);
  let differing = 0;
  let spread = 0;
  const lum = (px: number[], i: number) => (px[i] + px[i + 1] + px[i + 2]) / 3;
  let lo = 255;
  let hi = 0;
  for (let i = 0; i < textured.length; i += 4) {
    if (Math.max(Math.abs(textured[i] - flat[i]), Math.abs(textured[i + 1] - flat[i + 1]), Math.abs(textured[i + 2] - flat[i + 2])) > 6) differing++;
    lo = Math.min(lo, lum(textured, i));
    hi = Math.max(hi, lum(textured, i));
  }
  spread = hi - lo;
  expect(differing, 'material pixels that differ from the flat colour').toBeGreaterThan((textured.length / 4) * 0.3);
  expect(spread, 'luminance spread inside the textured floor').toBeGreaterThan(20);
  await run(page, [{ name: 'history.undo' }]);

  const sig = await shapesSig(page);
  const full = await settledCanvas(page);
  writeFileSync(test.info().outputPath('shapes.png'), full.png); // for review
  expect((await diffImages(page, blank.png, full.png)).differing, 'pixels the shapes changed').toBeGreaterThan(20_000);

  // More edits, then undo them all: back to exactly those shapes and that image.
  await run(page, [{ name: 'shape.add', args: { kind: 'rect', box: { cx: 400, cy: 2400, rx: 200, ry: 150 }, fill: { material: 'dirt' }, border: { style: 'dashed', width: 10 } } }]);
  await run(page, [{ name: 'shape.update', args: { id: ell.id, box: { cx: 2100, cy: 1900, rx: 300, ry: 300 }, order: 'back' } }]);
  await run(page, [{ name: 'shape.remove', args: { ids: [floor.id] } }]);
  expect(await shapesSig(page)).not.toEqual(sig);
  await run(page, [{ name: 'history.undo' }, { name: 'history.undo' }, { name: 'history.undo' }]);
  expect(await shapesSig(page)).toEqual(sig);
  await expectSameImage(page, 'undo', full.png, (await settledCanvas(page)).png);

  // Save and reload.
  const saved = await run(page, [{ name: 'project.save' }]);
  expect(saved.results[0].result).toMatchObject({ saved: true });
  await page.reload();
  await bridge(page);
  await expect.poll(async () => (await query(page, ['editorOpen'])).editorOpen, { timeout: 30_000 }).toBe(true);
  await page.evaluate(() => window.__wwEditor!.editor.idle());
  expect(await shapesSig(page)).toEqual(sig);
  await run(page, [{ name: 'camera.fit', args: {} }]);
  await expectSameImage(page, 'reload', full.png, (await settledCanvas(page)).png);
});
