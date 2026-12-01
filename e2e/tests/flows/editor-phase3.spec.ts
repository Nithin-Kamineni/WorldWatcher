import '../perf/perf'; // window.__wwEditor typing
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';

/** Phase 3 (Plan/07): paint materials + colour + a river and a lake -> undo -> reload; every
 * raster store's bytes are equal and the pixels match (<= 2 levels, <= 0.01% of pixels).
 *
 * The whole Phase 3 stack in one map: splat (render order 4, multi-store strokes), RGBA colour
 * paint (5), freshwater lake + river (7). All through the automation bridge's browser fallback.
 * Writes go to a scratch world. */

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
/** Every raster store's checksum, keyed by raster id (land, colour layer, splat slots, freshwater). */
const rasterSig = (page: Page) =>
  page.evaluate(() => {
    const out: Record<string, number> = {};
    for (const [id, store] of window.__wwEditor!.editor.raster as Map<string, { checksum(): number }>) {
      const c = store.checksum();
      if (c) out[id] = c;
    }
    return out;
  });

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
    await scene.texturePaint?.settled();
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


test('phase 3: materials + colour + river + lake -> undo -> reload, stores and pixels match', async ({ page, scratch }) => {
  test.setTimeout(240_000);
  await seedConsent(page);
  await page.goto(scratch.worldUrl('/atlas'));
  await bridge(page);

  const created = await run(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name: 'E2E Phase 3', width: 4096, height: 2048 } }]);
  scratch.track('map-projects', created.results[0].result.projectId as string);

  await run(page, [{ name: 'landmass.generate', args: { pattern: 'continent', seed: 4242 } }]);
  await run(page, [{ name: 'camera.fit', args: {} }]);
  const landOnly = await settledCanvas(page);
  const site = await findArea(page, 255, 640);

  // Materials: a texture layer, grass then sand then mud across each other (multi-store strokes).
  await run(page, [{ name: 'layer.add', args: { kind: 'texturePaint', name: 'Ground' } }]);
  await run(page, [{ name: 'splat.paint', args: { material: 'grass', size: 260, points: [{ x: site.x - 400, y: site.y }, { x: site.x + 400, y: site.y }] } }]);
  await run(page, [{ name: 'splat.paint', args: { material: 'sand', size: 200, points: [{ x: site.x, y: site.y - 300 }, { x: site.x, y: site.y + 300 }] } }]);
  await run(page, [{ name: 'splat.paint', args: { material: 'mud', size: 160, points: [{ x: site.x - 200, y: site.y + 200 }, { x: site.x + 200, y: site.y - 200 }] } }]);
  // Colour tint over the land, and a stroke of colour.
  await run(page, [{ name: 'colour.fill', args: { mode: 'land', colour: '#b08850', opacity: 0.25 } }]);
  await run(page, [{ name: 'colour.paint', args: { colour: '#3d6b2f', size: 220, opacity: 0.5, points: [{ x: site.x - 300, y: site.y - 250 }, { x: site.x + 300, y: site.y - 250 }] } }]);
  // A lake and a river running out of it.
  await run(page, [{ name: 'lake.add', args: { x: site.x + 250, y: site.y + 120, size: 260, seed: 9 } }]);
  await run(page, [{ name: 'river.add', args: { points: [{ x: site.x - 420, y: site.y - 380 }, { x: site.x - 100, y: site.y - 60 }, { x: site.x + 220, y: site.y + 110 }], seed: 21 } }]);

  const painted = await rasterSig(page);
  for (const id of ['land', 'freshwater']) expect(painted[id], `${id} store has content`).toBeTruthy();
  expect(Object.keys(painted).filter((k) => k.includes('~m')).length, 'splat sub-stores (slots > 0)').toBeGreaterThanOrEqual(2);
  const full = await settledCanvas(page);
  expect((await diffImages(page, landOnly.png, full.png)).differing, 'pixels Phase 3 changed').toBeGreaterThan(5000);

  // One more of each, then undo all four: back to exactly those stores and that image.
  await run(page, [{ name: 'splat.paint', args: { material: 'rock', size: 180, points: [{ x: site.x - 100, y: site.y + 300 }, { x: site.x + 100, y: site.y + 300 }] } }]);
  await run(page, [{ name: 'colour.paint', args: { colour: '#aa2222', size: 120, points: [{ x: site.x, y: site.y }, { x: site.x + 50, y: site.y + 50 }] } }]);
  await run(page, [{ name: 'lake.add', args: { x: site.x - 300, y: site.y + 250, size: 140, seed: 4 } }]);
  await run(page, [{ name: 'river.add', args: { points: [{ x: site.x + 400, y: site.y - 300 }, { x: site.x + 300, y: site.y + 300 }], seed: 2 } }]);
  expect(await rasterSig(page)).not.toEqual(painted);
  // splat.paint of a material not yet on the layer adds it in its own step; undo until the stores match.
  for (let i = 0; i < 6; i++) {
    if (JSON.stringify(await rasterSig(page)) === JSON.stringify(painted)) break;
    await run(page, [{ name: 'history.undo' }]);
  }
  expect(await rasterSig(page)).toEqual(painted);
  await expectSameImage(page, 'undo', full.png, (await settledCanvas(page)).png);

  // Save and reload.
  const saved = await run(page, [{ name: 'project.save' }]);
  expect(saved.results[0].result).toMatchObject({ saved: true });
  await page.reload();
  await bridge(page);
  await expect.poll(async () => (await query(page, ['editorOpen'])).editorOpen, { timeout: 30_000 }).toBe(true);
  await page.evaluate(() => window.__wwEditor!.editor.idle());
  expect(await rasterSig(page)).toEqual(painted);
  await run(page, [{ name: 'camera.fit', args: {} }]);
  await expectSameImage(page, 'reload', full.png, (await settledCanvas(page)).png);
});

test('ED3a 4: removing a material from the middle carries the painted weights with it', async ({ page, scratch }) => {
  test.setTimeout(180_000);
  await seedConsent(page);
  await page.goto(scratch.worldUrl('/atlas'));
  await bridge(page);

  const created = await run(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name: 'E2E materials', width: 4096, height: 2048 } }]);
  scratch.track('map-projects', created.results[0].result.projectId as string);
  await run(page, [{ name: 'landmass.generate', args: { pattern: 'continent', seed: 4242 } }]);
  await run(page, [{ name: 'camera.fit', args: {} }]);
  const site = await findArea(page, 255, 640);

  // Four materials, one stripe each, so every slot's paint is somewhere recognisable.
  await run(page, [{ name: 'layer.add', args: { kind: 'texturePaint', name: 'Ground' } }]);
  await run(page, [{ name: 'splat.setLayerMaterials', args: { materials: ['grass', 'sand', 'mud', 'rock'] } }]);
  for (let slot = 0; slot < 4; slot++)
    await run(page, [{ name: 'splat.paint', args: { slot, size: 200, points: [{ x: site.x - 400, y: site.y - 300 + slot * 200 }, { x: site.x + 400, y: site.y - 300 + slot * 200 }] } }]);
  const painted = await settledCanvas(page);
  const sig = await rasterSig(page);
  const slotIds = Object.keys(sig).filter((k) => k.includes('~m'));
  expect(slotIds.length, 'three sub-stores beside slot 0').toBeGreaterThanOrEqual(3);

  // Remove the second material. The list shortens, and the paint below it moves up a slot - the
  // picture is unchanged except where "sand" was (slot 1 now draws what slot 2 drew).
  const removed = await run(page, [{ name: 'splat.removeMaterial', args: { slot: 1 } }]);
  expect((removed.results[0].result.slots as Array<{ material: string }>).map((m) => m.material)).toEqual(['grass', 'mud', 'rock']);
  const after = await rasterSig(page);
  expect(after, 'the stores were rewritten').not.toEqual(sig);
  expect((await diffImages(page, painted.png, (await settledCanvas(page)).png)).differing, 'the map changed where the removed material was').toBeGreaterThan(500);

  // ONE undo step puts every store and every pixel back.
  await run(page, [{ name: 'history.undo' }]);
  expect(await rasterSig(page)).toEqual(sig);
  await expectSameImage(page, 'material-remove-undo', painted.png, (await settledCanvas(page)).png);

  // And it survives a save + reload (the emptied tail store must not come back).
  await run(page, [{ name: 'splat.removeMaterial', args: { slot: 1 } }]);
  const shifted = await rasterSig(page);
  const shot = await settledCanvas(page);
  expect((await run(page, [{ name: 'project.save' }])).results[0].result).toMatchObject({ saved: true });
  await page.reload();
  await bridge(page);
  await expect.poll(async () => (await query(page, ['editorOpen'])).editorOpen, { timeout: 30_000 }).toBe(true);
  await page.evaluate(() => window.__wwEditor!.editor.idle());
  expect(await rasterSig(page)).toEqual(shifted);
  await run(page, [{ name: 'camera.fit', args: {} }]);
  // The stores come back byte for byte (above); the picture comes back to within the coast's own
  // float noise - a reload recomputes the whole distance field in one pass instead of
  // incrementally, which moves the coast FX by a fraction of a pixel along the shoreline. Hence a
  // looser bound here than `expectSameImage`'s, but the same "no channel off by more than 2".
  const back = await diffImages(page, shot.png, (await settledCanvas(page)).png);
  expect(back.max, 'reload: largest channel difference').toBeLessThanOrEqual(2);
  expect(back.differing / back.total, 'reload: share of pixels that differ at all').toBeLessThan(0.005);
});

test('phase 3: a land-clipped texture layer leaves the sea untouched; "all" paints it', async ({ page, scratch }) => {
  test.setTimeout(180_000);
  await seedConsent(page);
  await page.goto(scratch.worldUrl('/atlas'));
  await bridge(page);

  const created = await run(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name: 'E2E splat clip', width: 4096, height: 2048 } }]);
  scratch.track('map-projects', created.results[0].result.projectId as string);
  await run(page, [{ name: 'landmass.generate', args: { pattern: 'continent', seed: 4242 } }]);
  await run(page, [{ name: 'camera.fit', args: {} }]);
  const sea = await findArea(page, 0, 480);

  await run(page, [{ name: 'layer.add', args: { kind: 'texturePaint', name: 'Ground' } }]);
  const before = await settledCanvas(page);
  // A layer without params on an atlas map: land only, atlas texture scale.
  const r = await run(page, [{ name: 'splat.setLayer', args: { materialScale: 0.25 } }]);
  expect(r.results[0].result).toMatchObject({ target: 'land', materialScale: 0.25 });
  await run(page, [{ name: 'splat.paint', args: { material: 'rock', size: 220, points: [{ x: sea.x - 100, y: sea.y }, { x: sea.x + 100, y: sea.y }] } }]);
  expect(Object.keys(await rasterSig(page)).some((k) => k !== 'land' && k !== 'freshwater'), 'the stroke wrote weights').toBe(true);
  await expectSameImage(page, 'land-clipped', before.png, (await settledCanvas(page)).png);

  await run(page, [{ name: 'splat.setLayer', args: { target: 'all' } }]);
  expect((await diffImages(page, before.png, (await settledCanvas(page)).png)).differing, 'sea pixels an "all" layer paints').toBeGreaterThan(500);
});
