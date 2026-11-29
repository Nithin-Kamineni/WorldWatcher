import '../perf/perf'; // window.__wwEditor typing
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';

/** Phase 3 freshwater (Plan/07): lake + brush -> undo -> reload, and the pixels match.
 *
 * Twice over, like the terrain flow: the freshwater mask's bytes (the CPU copy is the truth) and
 * the rendered map (theme + coast + field + freshwater shader + grade, after textures and the
 * field have settled). Also pins that freshwater DRAWS on land and is a no-op over the sea.
 * Everything goes through the automation bridge's browser fallback. Writes go to a scratch world. */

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
const freshSum = (page: Page) => page.evaluate(() => (window.__wwEditor!.editor.raster.get('freshwater')?.checksum() as number | undefined) ?? 0);

/** A square of side `side` world px that is all land (want = 255) or all sea (want = 0), found on
 * a coarse grid scan of the land mask. */
async function findArea(page: Page, want: 0 | 255, side: number): Promise<{ x: number; y: number }> {
  const p = await page.evaluate(
    ([w, s]) => {
      const { editor } = window.__wwEditor!;
      const land = editor.raster.get('land')!;
      const { width, height } = editor.doc.canvas;
      const step = 32;
      for (let y = s; y < height - s; y += 64)
        for (let x = s; x < width - s; x += 64) {
          let ok = true;
          for (let dy = -s / 2; dy <= s / 2 && ok; dy += step) for (let dx = -s / 2; dx <= s / 2 && ok; dx += step) if (w ? land.sample(x + dx, y + dy) < 250 : land.sample(x + dx, y + dy) !== 0) ok = false;
          if (ok) return { x, y };
        }
      return null;
    },
    [want, side] as const,
  );
  expect(p, `a ${side}px area of ${want ? 'land' : 'sea'}`).not.toBeNull();
  return p!;
}

/** The whole map rendered at 1:1 through the real pipeline, box-downsampled 4:1, once two
 * consecutive renders agree (after edits, theme textures and the field have settled). */
async function settledCanvas(page: Page): Promise<{ hash: string; png: Buffer }> {
  const ready = await page.evaluate(async () => {
    const { editor, scene } = window.__wwEditor!;
    await editor.idle();
    await scene.look.settled();
    await scene.fieldSettled();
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

test('freshwater: lake + brush -> undo -> reload, mask and pixels match', async ({ page, scratch }) => {
  test.setTimeout(180_000);
  await seedConsent(page);
  await page.goto(scratch.worldUrl('/atlas'));
  await bridge(page);

  const created = await run(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name: 'E2E Freshwater', width: 4096, height: 2048 } }]);
  const projectId = created.results[0].result.projectId as string;
  scratch.track('map-projects', projectId);

  await run(page, [{ name: 'landmass.generate', args: { pattern: 'continent', seed: 4242 } }]);
  await run(page, [{ name: 'camera.fit', args: {} }]);
  expect((await run(page, [{ name: 'freshwater.get' }])).results[0].result).toMatchObject({ layerId: 'freshwater', tiles: 0 });
  const landOnly = await settledCanvas(page);

  // Freshwater over open sea draws nothing.
  const sea = await findArea(page, 0, 700);
  await run(page, [{ name: 'freshwater.paint', args: { points: [{ x: sea.x - 200, y: sea.y }, { x: sea.x + 200, y: sea.y }], size: 120 } }]);
  expect(await freshSum(page)).not.toBe(0);
  await expectSameImage(page, 'sea-noop', landOnly.png, (await settledCanvas(page)).png);
  await run(page, [{ name: 'history.undo' }]);
  expect(await freshSum(page)).toBe(0);

  // A lake (the default size goes through the lake worker) and a river-ish brush stroke on land.
  const site = await findArea(page, 255, 640);
  const lake = await run(page, [{ name: 'lake.add', args: { x: site.x, y: site.y, size: 360, roughness: 0.6, detail: 0.6, seed: 77 } }]);
  expect(lake.results[0].result).toMatchObject({ changed: true });
  await run(page, [{ name: 'freshwater.paint', args: { points: [{ x: site.x + 150, y: site.y }, { x: site.x + 300, y: site.y + 60 }], size: 40, roughness: 0.4 } }]);
  const painted = await freshSum(page);
  expect(painted).not.toBe(0);
  const withWater = await settledCanvas(page);
  // It draws: the land-only render and this one differ over the lake.
  const drawn = await diffImages(page, landOnly.png, withWater.png);
  expect(drawn.differing, 'pixels the lake changed').toBeGreaterThan(1000);

  // Another lake, then undo it: back to exactly that mask and image.
  await run(page, [{ name: 'lake.add', args: { x: site.x - 150, y: site.y - 150, size: 160, seed: 5 } }]);
  expect(await freshSum(page)).not.toBe(painted);
  await run(page, [{ name: 'history.undo' }]);
  expect(await freshSum(page)).toBe(painted);
  await expectSameImage(page, 'undo', withWater.png, (await settledCanvas(page)).png);

  const saved = await run(page, [{ name: 'project.save' }]);
  expect(saved.results[0].result).toMatchObject({ saved: true });

  await page.reload();
  await bridge(page);
  await expect.poll(async () => (await query(page, ['editorOpen'])).editorOpen, { timeout: 30_000 }).toBe(true);
  expect(await freshSum(page)).toBe(painted);
  await run(page, [{ name: 'camera.fit', args: {} }]);
  await expectSameImage(page, 'reload', withWater.png, (await settledCanvas(page)).png);
});
