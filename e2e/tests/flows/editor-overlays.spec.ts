import '../perf/perf'; // window.__wwEditor typing
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';

/** Phase 6 cartography overlays (Plan/03 §8): on an atlas, a cartouche box, the map frame, a
 * compass rose (built-in, and a catalogue rose when the art is seeded), rhumb lines and a scale
 * bar -> the 9-patch art really loads (the frame draws nothing until it does) -> more edits, undo
 * -> save, reload: the overlays are equal and the pixels match (<= 2 levels per channel, <= 0.01%
 * of pixels). Through the automation bridge's browser fallback; writes go to a scratch world. */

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

test('phase 6 overlays: cartouche, frame, compass, rhumb lines, scale bar -> undo -> reload, overlays and pixels match', async ({ page, scratch }) => {
  test.setTimeout(240_000);
  await seedConsent(page);
  await page.goto(scratch.worldUrl('/atlas'));
  await bridge(page);

  const created = await run(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name: 'E2E Overlays', mode: 'atlas', width: 4096, height: 2048 } }]);
  scratch.track('map-projects', created.results[0].result.projectId as string);
  await run(page, [{ name: 'camera.fit', args: {} }]);
  await settle(page);
  const edgeWin = [8, 900, 40, 200] as const;
  const barTextWin = [280, 1730, 520, 60] as const; // the number row only (ticks start below it)
  const blankEdge = await region(page, ...edgeWin);
  const blankText = await region(page, ...barTextWin);
  const blank = await settledCanvas(page);

  const styles = (await run(page, [{ name: 'overlay.styles' }])).results[0].result;
  expect(styles.frames).toContain('celtic_dotted');

  const box = (await run(page, [{ name: 'box.add', args: { cx: 2048, cy: 260, width: 1100, height: 280, texture: 'old_ink_opaque', tint: '#f4e6c8' } }])).results[0].result;
  await run(page, [{ name: 'frame.set', args: { texture: 'celtic_dotted', tint: '#e8d8b8' } }]);
  const compass = (await run(page, [{ name: 'compass.add', args: { x: 3500, y: 1500, size: 420, rotation: 10 } }])).results[0].result;
  if (styles.compasses.length) await run(page, [{ name: 'compass.add', args: { x: 3500, y: 700, size: 360, assetId: styles.compasses[0].id } }]);
  const rose = (await run(page, [{ name: 'windrose.add', args: { x: 1300, y: 1000, divisions: 32, circles: 2, colour: '#5a4630' } }])).results[0].result;
  const bar = (await run(page, [{ name: 'scaleBar.add', args: { x: 300, y: 1820, segments: 4 } }])).results[0].result;
  for (const r of [compass, rose, bar]) expect(r.layerId).toBe(box.layerId);
  expect(bar.item.lengthPx).toBeGreaterThan(100);

  // The frame's 9-patch art arrived from /editor-textures/frames (it draws nothing until then),
  // and the scale bar with its numbers draws (synthetic labels in the labels slot).
  await settle(page);
  expect(changed(blankEdge, await region(page, ...edgeWin)), 'frame pixels on the left edge').toBeGreaterThan(40 * 200 * 0.3);
  expect(changed(blankText, await region(page, ...barTextWin)), 'scale bar + its numbers').toBeGreaterThan(500);

  const sig = await overlaysSig(page);
  expect(JSON.parse(sig).length).toBe(styles.compasses.length ? 6 : 5);
  const full = await settledCanvas(page);
  writeFileSync(test.info().outputPath('overlays.png'), full.png); // for review
  expect((await diffImages(page, blank.png, full.png)).differing, 'pixels the overlays changed').toBeGreaterThan(20_000);

  // More edits, then undo them all: back to exactly those overlays and that image.
  await run(page, [{ name: 'overlay.update', args: { id: compass.id, fields: { rotation: 45, size: 600 } } }]);
  await run(page, [{ name: 'box.update', args: { id: box.id, texture: 'checkered_opaque', width: 1400 } }]);
  await run(page, [{ name: 'overlay.delete', args: { ids: [rose.id] } }]);
  await run(page, [{ name: 'frame.clear' }]);
  await run(page, [{ name: 'overlay.update', args: { id: bar.id, fields: { segments: 6, numbers: 'ends' } } }]);
  expect(await overlaysSig(page)).not.toEqual(sig);
  await run(page, [{ name: 'history.undo' }, { name: 'history.undo' }, { name: 'history.undo' }, { name: 'history.undo' }, { name: 'history.undo' }]);
  expect(await overlaysSig(page)).toEqual(sig);
  await expectSameImage(page, 'undo', full.png, (await settledCanvas(page)).png);

  // Save and reload.
  const saved = await run(page, [{ name: 'project.save' }]);
  expect(saved.results[0].result).toMatchObject({ saved: true });
  await page.reload();
  await bridge(page);
  await expect.poll(async () => (await query(page, ['editorOpen'])).editorOpen, { timeout: 30_000 }).toBe(true);
  await page.evaluate(() => window.__wwEditor!.editor.idle());
  expect(await overlaysSig(page)).toEqual(sig);
  await run(page, [{ name: 'camera.fit', args: {} }]);
  await expectSameImage(page, 'reload', full.png, (await settledCanvas(page)).png);
});
