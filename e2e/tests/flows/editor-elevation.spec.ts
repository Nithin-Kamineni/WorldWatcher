import '../perf/perf'; // window.__wwEditor typing
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';

/** AU5 elevation + AU6/AU7 through the real UI on a real GPU:
 *  - the Elevation category's "Generate from land" writes heights and the map's pixels change
 *    (hill shading + contours drawn), contours toggle off and on (undo restores them), Flatten clears;
 *  - the texture brush on a map with no texture layer makes one instead of refusing;
 *  - the empty map offers "Generate a landmass" / "Paint land by hand".
 * EXPLORE_DIR (optional) receives the before / after renders for a human look. */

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


const elev = (page: Page) => run(page, [{ name: 'elevation.get' }]).then((r) => r.results[0].result as { layerId: string | null; tiles: number; checksum: number; display: { contours: boolean } });
const save = (name: string, png: Buffer) => {
  if (process.env.EXPLORE_DIR) writeFileSync(path.join(process.env.EXPLORE_DIR, name), png);
};

test('elevation: generate -> pixels change, contours toggle, undo, flatten; texture brush makes its layer', async ({ page, scratch }) => {
  test.setTimeout(240_000);
  await seedConsent(page);
  await page.goto(scratch.worldUrl('/atlas'));
  await bridge(page);
  const created = await run(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name: 'E2E Elevation', width: 4096, height: 2048 } }]);
  scratch.track('map-projects', created.results[0].result.projectId as string);
  await page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 60_000 });

  // AU4: an empty atlas map offers the first step as buttons.
  const hint = page.getByTestId('editor-empty-hint');
  await expect(hint).toBeVisible();
  await page.getByTestId('empty-paint-land').click();
  expect(await page.evaluate(() => window.__wwEditor!.editor.activeToolId)).toBe('landBrush');

  await run(page, [{ name: 'landmass.generate', args: { pattern: 'continent', seed: 4242 } }]);
  await run(page, [{ name: 'camera.fit', args: {} }]);
  await expect(hint).toBeHidden();
  const flat = await settledCanvas(page);
  save('elev-0-flat.png', flat.png);

  // Through the UI: Elevation category -> Generate from land.
  await page.getByRole('navigation', { name: 'Tools' }).getByTestId('toolcat-relief').click();
  await expect(page.getByTestId('tool-elevationRaise')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('elevation-generate').click();
  await expect.poll(async () => (await elev(page)).tiles, { timeout: 20_000 }).toBeGreaterThan(0);
  const relief = await settledCanvas(page);
  save('elev-1-relief.png', relief.png);
  const d1 = await diffImages(page, flat.png, relief.png);
  expect(d1.differing, 'pixels the relief changed').toBeGreaterThan(d1.total * 0.05);

  // Contours off: still shaded, but different from with contours.
  await page.getByTestId('elevation-contours').locator('input').click();
  await expect.poll(async () => (await elev(page)).display.contours).toBe(false);
  const noLines = await settledCanvas(page);
  save('elev-2-no-contours.png', noLines.png);
  expect((await diffImages(page, relief.png, noLines.png)).differing).toBeGreaterThan(1000);
  expect((await diffImages(page, flat.png, noLines.png)).differing, 'hill shading alone still shows').toBeGreaterThan(1000);
  await run(page, [{ name: 'history.undo' }]);
  await expect.poll(async () => (await elev(page)).display.contours).toBe(true);

  // A raise stroke adds height; flatten clears everything.
  const before = (await elev(page)).checksum;
  await run(page, [{ name: 'elevation.raise', args: { points: [{ x: 2000, y: 1000 }, { x: 2200, y: 1050 }], size: 300, strength: 1 } }]);
  expect((await elev(page)).checksum).not.toBe(before);
  await run(page, [{ name: 'elevation.clear' }]);
  expect((await elev(page)).tiles).toBe(0);
  const cleared = await settledCanvas(page);
  expect((await diffImages(page, flat.png, cleared.png)).max, 'flattened = the flat map again').toBeLessThanOrEqual(2);

  // AU6: the texture brush on a map with no texture layer adds one and paints.
  expect(await page.evaluate(() => window.__wwEditor!.editor.doc.groups.some((g) => g.layers.some((l) => l.kind === 'texturePaint')))).toBe(false);
  await page.evaluate(() => window.__wwEditor!.editor.setTool('textureBrush'));
  const box = (await page.getByTestId('editor-canvas').boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.45, box.y + box.height * 0.5, { steps: 5 });
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => window.__wwEditor!.editor.doc.groups.some((g) => g.layers.some((l) => l.kind === 'texturePaint')))).toBe(true);
  const labels = await page.evaluate(() => window.__wwEditor!.editor.history.snapshot().labels.slice(-2));
  expect(labels[0]).toMatch(/Add layer/);
  expect(labels[1]).toMatch(/Paint/);
});
