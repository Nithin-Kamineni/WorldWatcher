import '../perf/perf'; // window.__wwEditor typing
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';

/** Phase 2 (Plan/07): generate -> paint -> undo -> reload, and the pixels match.
 *
 * "Pixels" twice over: the land mask's bytes (the CPU copy is the truth) and the rendered canvas
 * (theme + coast + field + grade, after the field has settled). Everything goes through the
 * automation bridge's browser fallback, so the commands the AI uses are the ones under test.
 * Writes go to a scratch world. */

type Batch = { ok: boolean; steps: number; results: Array<{ name: string; ok: boolean; result?: any; error?: string }> };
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
const run = (page: Page, commands: Array<{ name: string; args?: unknown }>, label?: string) =>
  page.evaluate(([c, l]) => window.worldwatcher!.automation!.command(c as never, l ? { label: l as string } : undefined), [commands, label] as const);
const query = (page: Page, select: string[]) => page.evaluate((s) => window.worldwatcher!.automation!.document(s), select);
const landSum = (page: Page) => page.evaluate(() => window.__wwEditor!.editor.raster.get('land')!.checksum() as number);

/** The canvas once it has stopped changing (the distance field and textures settle a few frames
 * after a load or an edit). Returns the PNG's hash plus its bytes for a diff on failure. */
async function settledCanvas(page: Page): Promise<{ hash: string; png: Buffer }> {
  // Two identical frames are not enough on their own: under load the theme textures can still
  // be in flight (the flat mean colour draws meanwhile). Wait for edits, textures and field.
  const ready = await page.evaluate(async () => {
    const { editor, scene } = window.__wwEditor!;
    await editor.idle();
    await scene.look.settled();
    await scene.fieldSettled();
    return scene.look.texturesReady as boolean;
  });
  expect(ready, 'theme textures loaded').toBe(true);
  // The whole map through the real render pipeline (theme, coast, field, grade) at a fixed size,
  // not a window screenshot: the shell's window can come back a different size after a reload.
  let prev = '';
  for (let i = 0; i < 40; i++) {
    const b64 = await page.evaluate(async () => {
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const { editor, scene } = window.__wwEditor!;
      const { width, height } = editor.doc.canvas;
      const w = Math.round(width / 4);
      const h = Math.round(height / 4);
      const full = scene.renderRegion(0, 0, width, height) as Uint8Array;
      // Box-downsample 4:1 so the PNG stays small.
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

/** Pixel difference between two PNGs of the same size, decoded in the page. GPU float maths is
 * not bit-exact across a recompute (a field rebuilt after undo can round one texel the other
 * way), so "match" means: no channel off by more than 2, and at most 0.01% of pixels off at all. */
async function expectSameImage(page: Page, name: string, a: Buffer, b: Buffer) {
  const r = await page.evaluate(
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
  if (r.max > 2 || r.differing > r.total * 1e-4) {
    writeFileSync(test.info().outputPath(`${name}-a.png`), a);
    writeFileSync(test.info().outputPath(`${name}-b.png`), b);
  }
  expect(r.sizeMismatch, `${name}: same size`).toBe(false);
  expect(r.max, `${name}: largest channel difference`).toBeLessThanOrEqual(2);
  expect(r.differing, `${name}: pixels that differ at all (of ${r.total})`).toBeLessThanOrEqual(r.total * 1e-4);
}

test('terrain: generate -> paint -> undo -> reload, mask and pixels match', async ({ page, scratch }) => {
  test.setTimeout(180_000);
  await seedConsent(page);
  await page.goto(scratch.worldUrl('/atlas'));
  await bridge(page);

  const created = await run(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name: 'E2E Terrain', width: 4096, height: 2048 } }]);
  const projectId = created.results[0].result.projectId as string;
  scratch.track('map-projects', projectId);

  // Generate: one undo step, seeded.
  const gen = await run(page, [{ name: 'landmass.generate', args: { pattern: 'continent', seed: 4242 } }]);
  expect(gen.ok).toBe(true);
  const generated = await landSum(page);
  expect(generated).not.toBe(0);
  await run(page, [{ name: 'camera.fit', args: {} }]);
  const afterGenerate = await settledCanvas(page);

  // Paint over it, then undo the paint: back to exactly the generated mask and image.
  await run(page, [{ name: 'stroke', args: { layerId: 'land', points: [{ x: 600, y: 600 }, { x: 1400, y: 900 }], size: 400, hardness: 0.8 } }]);
  expect(await landSum(page)).not.toBe(generated);
  await run(page, [{ name: 'history.undo' }]);
  expect(await landSum(page)).toBe(generated);
  await expectSameImage(page, 'undo', afterGenerate.png, (await settledCanvas(page)).png);

  // The same seed regenerates the same land (the wizard is deterministic).
  await run(page, [{ name: 'history.undo' }]);
  expect(await landSum(page)).toBe(0);
  await run(page, [{ name: 'landmass.generate', args: { pattern: 'continent', seed: 4242 } }]);
  expect(await landSum(page)).toBe(generated);

  const saved = await run(page, [{ name: 'project.save' }]);
  expect(saved.results[0].result).toMatchObject({ saved: true });

  await page.reload();
  await bridge(page);
  await expect.poll(async () => (await query(page, ['editorOpen'])).editorOpen, { timeout: 30_000 }).toBe(true);
  expect(await landSum(page)).toBe(generated);
  await run(page, [{ name: 'camera.fit', args: {} }]);
  await expectSameImage(page, 'reload', afterGenerate.png, (await settledCanvas(page)).png);
});
