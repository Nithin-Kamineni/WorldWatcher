import '../perf/perf'; // window.__wwEditor typing
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';

/** Phase 3 river tool (Plan/07): a river drawn with the mouse (Shift+K, click points,
 * double-click), then rivers through the automation bridge (a map-long one goes through the river
 * worker) -> undo -> redo -> reload, and both the freshwater mask bytes and the rendered map match
 * (no channel off by more than 2, <= 0.01% of pixels off at all). Plan/11 UI4 adds the other
 * half: a laid river is recorded in `doc.rivers`, so river.list / river.update / river.select
 * can pick it up again, a re-draw is one step, and the record survives a reload.
 * Writes go to a scratch world.
 * Helpers are the freshwater flow's (each spec file stands alone). */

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

const historyLabels = async (page: Page) => (await query(page, ['history'])).history.labels as string[];

/** Screen (page) coordinates of a world point on the editor canvas. */
async function toPage(page: Page, x: number, y: number): Promise<{ x: number; y: number }> {
  return page.evaluate(
    ([wx, wy]) => {
      const s = window.__wwEditor!.editor.camera.worldToScreen({ x: wx, y: wy });
      const r = (document.querySelector('[data-testid="editor-canvas"]') as HTMLCanvasElement).getBoundingClientRect();
      return { x: r.left + s.x, y: r.top + s.y };
    },
    [x, y] as const,
  );
}

test('river: mouse + automation -> undo -> redo -> reload, mask and pixels match', async ({ page, scratch }) => {
  test.setTimeout(180_000);
  await seedConsent(page);
  await page.goto(scratch.worldUrl('/atlas'));
  await bridge(page);

  const created = await run(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name: 'E2E River', width: 4096, height: 2048 } }]);
  scratch.track('map-projects', created.results[0].result.projectId as string);
  await page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 30_000 });
  await run(page, [{ name: 'landmass.generate', args: { pattern: 'pangaea', seed: 4242, waterLevel: 0.3 } }]);
  await run(page, [{ name: 'camera.fit', args: {} }]);
  const landOnly = await settledCanvas(page);

  // The mouse: Shift+K picks the river tool, three clicks lay out a course, a double-click lays it.
  await page.keyboard.press('Shift+K');
  await expect(page.getByTestId('tool-river')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('river-options')).toBeVisible();
  // Plan 12 S3: Downhill is on by default (one click = a whole river); this lays a course point by point.
  await page.evaluate(() => window.__wwEditor!.editor.setToolOptions('river', { downhill: 0 }));
  for (const [x, y] of [
    [900, 500],
    [1300, 800],
    [1700, 900],
  ]) {
    const p = await toPage(page, x, y);
    await page.mouse.click(p.x, p.y);
  }
  await expect(page.getByTestId('river-commit')).toBeEnabled();
  const last = await toPage(page, 1700, 900);
  await page.mouse.click(last.x, last.y); // the second click of a double-click on the last point
  await expect.poll(() => freshSum(page)).not.toBe(0);
  // The mask is written before the edit is sealed into history (undo waits for it), so poll:
  // on the slower shell window the label can land a frame or two after the pixels.
  await expect.poll(() => historyLabels(page)).toEqual(expect.arrayContaining(['River']));
  await run(page, [{ name: 'history.undo' }]);
  expect(await freshSum(page)).toBe(0);

  // Automation: a map-long river (the worker path) and a short one.
  const long = await run(page, [
    { name: 'river.add', args: { points: [{ x: 300, y: 300 }, { x: 1400, y: 900 }, { x: 2500, y: 800 }, { x: 3800, y: 1700 }], seed: 11, width: 24 } },
  ]);
  expect(long.results[0].result).toMatchObject({ changed: true, worker: true });
  await run(page, [{ name: 'river.add', args: { points: [{ x: 2000, y: 400 }, { x: 2300, y: 700 }], seed: 3 } }]);
  const laid = await freshSum(page);
  const withRivers = await settledCanvas(page);
  const drawn = await diffImages(page, landOnly.png, withRivers.png);
  expect(drawn.differing, 'pixels the rivers changed').toBeGreaterThan(500);

  // Another river, undone: exactly that mask and image again. Redo brings it back exactly.
  await run(page, [{ name: 'river.add', args: { points: [{ x: 600, y: 1500 }, { x: 1600, y: 1200 }], seed: 5, width: 40 } }]);
  const third = await freshSum(page);
  expect(third).not.toBe(laid);
  await run(page, [{ name: 'history.undo' }]);
  expect(await freshSum(page)).toBe(laid);
  await expectSameImage(page, 'undo', withRivers.png, (await settledCanvas(page)).png);
  await run(page, [{ name: 'history.redo' }]);
  expect(await freshSum(page)).toBe(third);
  await run(page, [{ name: 'history.undo' }]);

  // Plan/11 UI4 (ED3a 5): a laid river is remembered, so it can be picked up and re-drawn.
  const listed = (await run(page, [{ name: 'river.list' }])).results[0].result.rivers as Array<{ id: string; width: number }>;
  expect(listed.length).toBeGreaterThan(0);
  const target = listed[0];
  const beforeRedraw = await freshSum(page);
  const up = await run(page, [{ name: 'river.update', args: { id: target.id, width: target.width + 20 } }]);
  expect(up.results[0].result).toMatchObject({ changed: true });
  expect(await freshSum(page)).not.toBe(beforeRedraw);
  // The whole re-draw is ONE step: a single undo puts the old river back, bytes for bytes.
  const h = (await query(page, ['history'])).history as { labels: string[]; cursor: number };
  expect(h.labels[h.cursor - 1]).toContain('Re-draw river');
  await run(page, [{ name: 'history.undo' }]);
  expect(await freshSum(page)).toBe(beforeRedraw);

  // Clicking it with the river tool shows its card, and Esc puts it down again.
  await page.keyboard.press('Shift+K');
  await run(page, [{ name: 'river.select', args: { id: target.id } }]);
  await expect(page.getByTestId('river-selection')).toBeVisible();
  await expect(page.getByTestId('river-sel-width')).toBeVisible();
  await run(page, [{ name: 'river.select', args: {} }]);
  await expect(page.getByTestId('river-selection')).toHaveCount(0);

  const saved = await run(page, [{ name: 'project.save' }]);
  expect(saved.results[0].result).toMatchObject({ saved: true });
  await page.reload();
  await bridge(page);
  await expect.poll(async () => (await query(page, ['editorOpen'])).editorOpen, { timeout: 30_000 }).toBe(true);
  expect(await freshSum(page)).toBe(laid);
  // The record survives the reload too, so a river is still editable in the next session.
  expect(((await run(page, [{ name: 'river.list' }])).results[0].result.rivers as unknown[]).length).toBeGreaterThan(0);
  await run(page, [{ name: 'camera.fit', args: {} }]);
  await expectSameImage(page, 'reload', withRivers.png, (await settledCanvas(page)).png);
});
