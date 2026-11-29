import '../perf/perf'; // window.__wwEditor typing
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';

/** Phase 3 colour painter (Plan/07 ED3b): paint -> fill -> blend -> undo -> reload, and the
 * pixels match. The colour layer is RGBA at 1:4 (premultiplied); its bytes are compared by
 * checksum, the rendered map within 2 levels per channel on <= 0.01% of pixels. Everything goes
 * through the automation bridge's browser fallback (the AI's commands). Writes go to a scratch
 * world. */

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
async function run(page: Page, commands: Array<{ name: string; args?: unknown }>): Promise<Batch> {
  const res = await page.evaluate((c) => window.worldwatcher!.automation!.command(c as never), commands);
  expect(res.ok, res.error ?? '').toBe(true);
  return res;
}
const query = (page: Page, select: string[]) => page.evaluate((s) => window.worldwatcher!.automation!.document(s), select);
const colourSum = (page: Page, id: string) => page.evaluate((l) => window.__wwEditor!.editor.raster.get(l)!.checksum() as number, id);

/** The whole map through the real pipeline at 1/4 size, once two captures agree. */
async function settledCanvas(page: Page): Promise<Buffer> {
  await page.evaluate(async () => {
    const { editor, scene } = window.__wwEditor!;
    await editor.idle();
    await scene.look.settled();
    await scene.fieldSettled();
  });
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
    const hash = createHash('sha256').update(b64).digest('hex');
    if (hash === prev) return Buffer.from(b64, 'base64');
    prev = hash;
    await page.waitForTimeout(150);
  }
  throw new Error('the render never settled');
}

async function compare(page: Page, a: Buffer, b: Buffer) {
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
      let max = 0;
      let differing = 0;
      for (let i = 0; i < p.length; i += 4) {
        const d = Math.max(Math.abs(p[i] - q[i]), Math.abs(p[i + 1] - q[i + 1]), Math.abs(p[i + 2] - q[i + 2]));
        if (d) differing++;
        if (d > max) max = d;
      }
      return { max, differing, total: p.length / 4, sameSize: p.length === q.length };
    },
    [a.toString('base64'), b.toString('base64')] as const,
  );
}

async function expectSameImage(page: Page, name: string, a: Buffer, b: Buffer) {
  const r = await compare(page, a, b);
  if (r.max > 2 || r.differing > r.total * 1e-4) {
    writeFileSync(test.info().outputPath(`${name}-a.png`), a);
    writeFileSync(test.info().outputPath(`${name}-b.png`), b);
  }
  expect(r.sameSize, `${name}: same size`).toBe(true);
  expect(r.max, `${name}: largest channel difference`).toBeLessThanOrEqual(2);
  expect(r.differing, `${name}: pixels that differ at all (of ${r.total})`).toBeLessThanOrEqual(r.total * 1e-4);
}

test('colour paint: paint -> fill -> blend -> undo -> reload, bytes and pixels match', async ({ page, scratch }) => {
  test.setTimeout(180_000);
  await seedConsent(page);
  await page.goto(scratch.worldUrl('/atlas'));
  await bridge(page);

  const created = await run(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name: 'E2E Colour', width: 4096, height: 2048 } }]);
  scratch.track('map-projects', created.results[0].result.projectId as string);
  await run(page, [{ name: 'landmass.generate', args: { pattern: 'continent', seed: 4242 } }, { name: 'camera.fit', args: {} }]);
  const palette = (await run(page, [{ name: 'palette.get' }])).results[0].result;
  expect(palette.ground.length).toBeGreaterThan(0); // the theme's Wonderdraft palette
  const ground = palette.layers.find((l: { target: string }) => l.target === 'land').id as string;
  const blank = await settledCanvas(page);

  // A land point and a sea point (from the land mask itself).
  const pts = await page.evaluate(() => {
    const land = window.__wwEditor!.editor.raster.get('land')!;
    let onLand: { x: number; y: number } | null = null;
    let atSea: { x: number; y: number } | null = null;
    for (let y = 300; y < 1800 && (!onLand || !atSea); y += 50)
      for (let x = 300; x < 3800 && (!onLand || !atSea); x += 50) {
        const v = land.sample(x, y);
        if (!onLand && v === 255 && land.sample(x + 200, y) === 255 && land.sample(x - 200, y) === 255) onLand = { x, y };
        if (!atSea && v === 0 && land.sample(x + 200, y) === 0 && land.sample(x - 200, y) === 0) atSea = { x, y };
      }
    return { onLand: onLand!, atSea: atSea! };
  });
  const pick = async (p: { x: number; y: number }) => (await run(page, [{ name: 'colour.pick', args: p }])).results[0].result as { colour: string; source: string };
  const seaBefore = await pick(pts.atSea);
  const landBefore = await pick(pts.onLand);
  expect(landBefore.source).toBe('scene');

  // Paint across the land point, then a land fill at low opacity: tints the land, not the sea.
  await run(page, [{ name: 'colour.paint', args: { layerId: ground, points: [{ x: pts.onLand.x - 300, y: pts.onLand.y }, { x: pts.onLand.x + 300, y: pts.onLand.y }], colour: '#2f7d2f', size: 300, opacity: 0.8, velocity: 1, tip: 'soft' } }]);
  const painted = await colourSum(page, ground);
  const afterPaint = await settledCanvas(page);
  expect((await pick(pts.onLand)).colour).not.toBe(landBefore.colour);
  expect((await pick(pts.atSea)).colour).toBe(seaBefore.colour);

  await run(page, [{ name: 'colour.fill', args: { layerId: ground, mode: 'land', colour: '#a05a2c', opacity: 0.3 } }]);
  expect(await colourSum(page, ground)).not.toBe(painted);
  expect((await pick(pts.atSea)).colour).toBe(seaBefore.colour);
  await run(page, [{ name: 'layer.setBlend', args: { layerId: ground, blend: 'overlay' } }]);
  const blended = await settledCanvas(page);
  expect((await compare(page, blended, afterPaint)).differing).toBeGreaterThan(0);

  // Undo blend + fill: back to exactly the painted bytes and image.
  await run(page, [{ name: 'history.undo' }, { name: 'history.undo' }]);
  expect(await colourSum(page, ground)).toBe(painted);
  await expectSameImage(page, 'undo', afterPaint, await settledCanvas(page));
  await run(page, [{ name: 'history.redo' }, { name: 'history.redo' }]);
  const final = await colourSum(page, ground);
  const finalImage = await settledCanvas(page);
  if (process.env.E2E_COLOUR_DUMP) for (const [n, img] of [['blank', blank], ['painted', afterPaint], ['final', finalImage]] as const) writeFileSync(test.info().outputPath(`${n}.png`), img);
  expect((await compare(page, finalImage, blank)).differing).toBeGreaterThan(0);

  await run(page, [{ name: 'project.save' }]);
  await page.reload();
  await bridge(page);
  await expect.poll(async () => (await query(page, ['editorOpen'])).editorOpen, { timeout: 30_000 }).toBe(true);
  expect(await colourSum(page, ground)).toBe(final);
  await run(page, [{ name: 'camera.fit', args: {} }]);
  await expectSameImage(page, 'reload', finalImage, await settledCanvas(page));
});
