import '../perf/perf'; // window.__wwEditor typing
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';

/** Phase 6 end to end (Plan/07): on one atlas, a generated name (seeded), a straight label, a
 * curved one and one fitted to a path, an in-place edit (nothing written while typing), a title
 * cartouche, frame, compass, scale bar, a hex grid toggled, a measured distance (view-only) ->
 * more edits, undo -> save, reload: labels, overlays and grid equal, pixels match (<= 2 levels per
 * channel, <= 0.01% of pixels). Helpers as in editor-overlays.spec.ts; writes go to a scratch world. */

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
/** The overlays as stored, sorted by id (the set is unordered). */
const overlaysSig = (page: Page) => page.evaluate(() => JSON.stringify([...window.__wwEditor!.editor.doc.overlays].sort((a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : 1))));

async function settle(page: Page) {
  const ready = await page.evaluate(async () => {
    const { editor, scene } = window.__wwEditor!;
    await editor.idle();
    await scene.look.settled();
    await scene.fieldSettled();
    await scene.texturePaint?.settled();
    await scene.objects?.settled?.();
    await scene.shapes.settled();
    await scene.paths?.settled?.();
    await scene.regions?.settled?.();
    await scene.overlays.settled();
    await scene.labels?.settled?.();
    // The labels may only now have drawn the scale bar's text: let the overlays catch up too.
    await scene.overlays.settled();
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

/** Pixels of two renders of one region that differ by more than 6 levels. */
const changed = (a: number[], b: number[]) => {
  let n = 0;
  for (let i = 0; i < a.length; i += 4) if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])) > 6) n++;
  return n;
};

/** Labels + overlays + grid as stored (sets sorted by id). */
const docSig = (page: Page) =>
  page.evaluate(() => {
    const d = window.__wwEditor!.editor.doc;
    const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : 1);
    return JSON.stringify({ labels: [...d.labels].sort(byId), overlays: [...d.overlays].sort(byId), grid: d.canvas.grid });
  });

test('phase 6 together: straight + curved labels, edit in place, a generated name, cartouche, frame, compass, scale bar, grid, measure -> undo -> reload', async ({ page, scratch }) => {
  test.setTimeout(300_000);
  await seedConsent(page);
  await page.goto(scratch.worldUrl('/atlas'));
  await bridge(page);
  const created = await run(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name: 'E2E Phase 6', mode: 'atlas', width: 4096, height: 2048 } }]);
  scratch.track('map-projects', created.results[0].result.projectId as string);
  await run(page, [{ name: 'landmass.generate', args: { pattern: 'island', seed: 3 } }, { name: 'camera.fit', args: {} }]);
  const blank = await settledCanvas(page);

  // A path to fit a label to, and a generated name (seeded: the same seed rolls the same name).
  const road = (await run(page, [{ name: 'path.add', args: { points: [1200, 1200, 1700, 1000, 2300, 1050, 2800, 1250] } }])).results[0].result;
  const g1 = (await run(page, [{ name: 'name.generate', args: { kind: 'settlement', seed: 42 } }])).results[0].result;
  const g2 = (await run(page, [{ name: 'name.generate', args: { kind: 'settlement', seed: 42 } }])).results[0].result;
  expect(g1.text).toBeTruthy();
  expect(g2.text).toBe(g1.text);

  const straight = (await run(page, [{ name: 'label.add', args: { text: g1.text, x: 2048, y: 700, preset: 'city' } }])).results[0].result;
  const arc = (await run(page, [{ name: 'label.add', args: { text: 'The Shimmering Sea', x: 900, y: 400, preset: 'water', curve: -0.3 } }])).results[0].result;
  const fitted = (await run(page, [{ name: 'label.add', args: { text: 'Kings Road', x: 2000, y: 1100, preset: 'town' } }])).results[0].result;
  await run(page, [{ name: 'label.fitToPath', args: { id: fitted.id, target: road.id } }]);
  // Edit in place: nothing is written while typing; commit is one step.
  const before = await docSig(page);
  await run(page, [{ name: 'tool.set', args: { toolId: 'label' } }, { name: 'label.edit', args: { id: straight.id, text: `${g1.text} Keep` } }]);
  expect(await docSig(page)).toEqual(before);
  await run(page, [{ name: 'label.edit', args: { end: 'commit' } }, { name: 'tool.set', args: { toolId: 'select' } }]);
  const labels = await page.evaluate(() => window.__wwEditor!.editor.doc.labels.map((l) => ({ id: l.id, text: l.text, spline: !!l.spline, curve: l.curve ?? 0 })));
  expect(labels.find((l) => l.id === straight.id)!.text).toBe(`${g1.text} Keep`);
  expect(labels.find((l) => l.id === fitted.id)!.spline).toBe(true);
  expect(labels.find((l) => l.id === arc.id)!.curve).toBeCloseTo(-0.3);

  await run(page, [
    { name: 'box.add', args: { cx: 2048, cy: 180, width: 1200, height: 220, texture: 'fancy_paper' } },
    { name: 'label.add', args: { text: 'The Isle', x: 2048, y: 180, preset: 'country', select: false } },
    { name: 'frame.set', args: { texture: 'celtic_woven_1' } },
    { name: 'compass.add', args: { x: 3600, y: 1600, size: 400 } },
    { name: 'scaleBar.add', args: { x: 250, y: 1850 } },
    { name: 'grid.set', args: { kind: 'hex', hexOrientation: 'flat', pxPerSquare: 160, visible: true } },
  ]);
  const grid = (await run(page, [{ name: 'grid.toggle' }, { name: 'grid.toggle' }, { name: 'grid.get' }])).results[2].result;
  expect(grid.visible ?? grid.grid?.visible).toBe(true);
  // Measure is view-only: a distance in map units, and the document is untouched.
  const sigBeforeMeasure = await docSig(page);
  const m = (await run(page, [{ name: 'measure.distance', args: { points: [{ x: 0, y: 0 }, { x: 300, y: 400 }] } }])).results[0].result;
  expect(JSON.stringify(m)).toMatch(/500|units/);
  expect(await docSig(page)).toEqual(sigBeforeMeasure);

  const sig = await docSig(page);
  const full = await settledCanvas(page);
  writeFileSync(test.info().outputPath('phase6.png'), full.png);
  expect((await diffImages(page, blank.png, full.png)).differing, 'pixels Phase 6 changed').toBeGreaterThan(30_000);

  // More edits, undone: the same document and the same image.
  await run(page, [{ name: 'label.update', args: { id: arc.id, curve: 0.6, size: 200 } }]);
  await run(page, [{ name: 'label.delete', args: { ids: [fitted.id] } }]);
  await run(page, [{ name: 'frame.clear' }]);
  await run(page, [{ name: 'grid.toggle' }]);
  expect(await docSig(page)).not.toEqual(sig);
  await run(page, [{ name: 'history.undo' }, { name: 'history.undo' }, { name: 'history.undo' }, { name: 'history.undo' }]);
  expect(await docSig(page)).toEqual(sig);
  await expectSameImage(page, 'undo', full.png, (await settledCanvas(page)).png);

  const saved = await run(page, [{ name: 'project.save' }]);
  expect(saved.results[0].result).toMatchObject({ saved: true });
  await page.reload();
  await bridge(page);
  await expect.poll(async () => (await query(page, ['editorOpen'])).editorOpen, { timeout: 30_000 }).toBe(true);
  await page.evaluate(() => window.__wwEditor!.editor.idle());
  expect(await docSig(page)).toEqual(sig);
  await run(page, [{ name: 'camera.fit', args: {} }]);
  await expectSameImage(page, 'reload', full.png, (await settledCanvas(page)).png);
});
