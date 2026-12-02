import '../perf/perf'; // window.__wwEditor typing
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';

/** Plan/10 Session 3 (checklist GLB-S3): tool previews on the Globe view, with REAL pointer input.
 *   - The stamp ghost draws on the globe at the pointer, whole across the seam (pixels on both
 *     sides of lon 180), and goes when the pointer leaves the sphere.
 *   - The river tool works on the globe: its course preview draws while clicking, Enter lays a
 *     river the short way across the seam (never round the whole map).
 *   - The lake (K) shoreline preview draws on the globe (only once the lake tool is a globe tool).
 *   - Typing a label in place on the globe draws the caret, and Shift+arrows the selection.
 *   - Pins under the Unexplored mask draw faded for the GM, flat and on the globe.
 * GLOBE_SHOTS_DIR=<dir> keeps the pictures to look at. */

type Batch = { ok: boolean; steps: number; error?: string; results: Array<{ name: string; ok: boolean; result?: any; error?: string }> };
type Bridge = { command(commands: Array<{ name: string; args?: unknown }>): Promise<Batch> };

test.use({ channel: 'chromium', launchOptions: { args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'] } });

const W = 4096;
const H = 2048;

async function seedConsent(page: Page) {
  await page.addInitScript(() => {
    if (!localStorage.getItem('worldwatcher-editor-ui'))
      localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state: { rememberedConsent: 'allowed' }, version: 1 }));
  });
}

const bridge = (page: Page) => page.waitForFunction(() => !!(window as unknown as { worldwatcher?: { automation?: unknown } }).worldwatcher?.automation, null, { timeout: 15_000 });

async function run(page: Page, commands: Array<{ name: string; args?: unknown }>): Promise<Batch> {
  const res = await page.evaluate((c) => (window as unknown as { worldwatcher: { automation: Bridge } }).worldwatcher.automation.command(c as never), commands);
  expect(res.ok, res.error).toBe(true);
  return res;
}
const one = async (page: Page, name: string, args?: unknown) => (await run(page, [{ name, args }])).results[0].result;
const overlays = async (page: Page) => (await one(page, 'globe.state')).texture.overlays as { ghost: boolean; lake: boolean; river: boolean; labelCaret: boolean; labelSelection: boolean; ghostRenders: number };
const shot = async (page: Page) => String((await one(page, 'globe.screenshot')).dataUrl);

async function keep(page: Page, name: string, dataUrl?: string) {
  const dir = process.env.GLOBE_SHOTS_DIR;
  if (!dir) return;
  const fs = await import('node:fs');
  fs.mkdirSync(dir, { recursive: true });
  if (dataUrl) fs.writeFileSync(`${dir}/${name}.png`, Buffer.from(dataUrl.split(',')[1], 'base64'));
  else await page.screenshot({ path: `${dir}/${name}.png` });
}

/** Pixels (canvas px) that differ by more than `tol` in any channel between two globe screenshots,
 * inside `rect`, counted left and right of `splitX`. */
function diffPixels(page: Page, a: string, b: string, rect: { x: number; y: number; width: number; height: number }, splitX: number, tol = 24) {
  return page.evaluate(
    async ({ a, b, rect, splitX, tol }) => {
      const load = async (src: string) => {
        const img = new Image();
        img.src = src;
        await img.decode();
        const c = document.createElement('canvas');
        c.width = img.width;
        c.height = img.height;
        const g = c.getContext('2d')!;
        g.drawImage(img, 0, 0);
        return { g, w: img.width, h: img.height };
      };
      const A = await load(a);
      const B = await load(b);
      // The extract is at the renderer's resolution; rect is in CSS px.
      const k = A.w / (document.querySelector('[data-testid="editor-canvas"]') as HTMLCanvasElement).clientWidth;
      const x0 = Math.max(0, Math.floor(rect.x * k));
      const y0 = Math.max(0, Math.floor(rect.y * k));
      const w = Math.min(A.w - x0, Math.ceil(rect.width * k));
      const h = Math.min(A.h - y0, Math.ceil(rect.height * k));
      const da = A.g.getImageData(x0, y0, w, h).data;
      const db = B.g.getImageData(x0, y0, w, h).data;
      let left = 0;
      let right = 0;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          if (Math.abs(da[i] - db[i]) > tol || Math.abs(da[i + 1] - db[i + 1]) > tol || Math.abs(da[i + 2] - db[i + 2]) > tol) {
            if ((x0 + x) / k < splitX) left++;
            else right++;
          }
        }
      }
      return { left, right, total: left + right };
    },
    { a, b, rect, splitX, tol },
  );
}

/** Move the pointer just outside the editor canvas (the tool rail on its left). */
async function leaveCanvas(page: Page, box: { x: number; y: number; width: number; height: number }) {
  await page.mouse.move(box.x > 12 ? box.x - 6 : box.x + box.width + 6, box.y + box.height / 2);
}

async function openGlobeMap(page: Page, scratch: { world: { id: string }; worldUrl(p: string): string; track(kind: string, id: string): void }, name: string) {
  await seedConsent(page);
  await page.goto(scratch.worldUrl('/atlas'));
  await bridge(page);
  const created = await one(page, 'project.create', { worldId: scratch.world.id, name, width: W, height: H, projection: 'equirect' });
  scratch.track('map-projects', created.projectId as string);
  await page.waitForFunction(() => !!window.__wwEditor?.ready && window.__wwEditor.scene.framesRendered > 2, null, { timeout: 60_000 });
  await one(page, 'landmass.generate', { pattern: 'continent', seed: 77 });
}

test('globe previews: stamp ghost across the seam, river course and laying, label caret and selection', async ({ page, scratch }) => {
  test.setTimeout(240_000);
  await openGlobeMap(page, scratch, 'E2E Globe Previews');
  await one(page, 'globe.show', { lon: 180, lat: 10, zoom: 2.5 });
  const canvas = page.getByTestId('editor-canvas');
  const box = (await canvas.boundingBox())!;
  const cx = box.width / 2;
  const cy = box.height / 2;
  const seam = await one(page, 'globe.pointer', { x: cx, y: cy });
  expect(Math.min(seam.x, W - seam.x)).toBeLessThan(2);

  // ---- the stamp ghost, centred ON the seam: it draws on both sides of lon 180
  const props = await one(page, 'prop.list', { mode: 'atlas' });
  const assetId = (props.props as Array<{ assetIds: string[] }>)[0].assetIds[0];
  await one(page, 'asset.pick', { ids: [assetId] });
  await canvas.focus();
  await page.keyboard.press('s');
  expect(await page.evaluate(() => window.__wwEditor!.editor.activeToolId)).toBe('stamp');
  expect((await one(page, 'globe.state')).shown).toBe(true); // a globe tool
  await page.mouse.move(box.x + cx - 40, box.y + cy);
  await page.mouse.move(box.x + cx, box.y + cy);
  await expect.poll(async () => (await overlays(page)).ghost, { timeout: 5_000 }).toBe(true);
  await page.waitForTimeout(400); // art pages land, the ghost re-renders once more
  const withGhost = await shot(page);
  await keep(page, 'ghost-on-seam', withGhost);
  // Off the canvas: the ghost goes.
  await leaveCanvas(page, box);
  await expect.poll(async () => (await overlays(page)).ghost, { timeout: 5_000 }).toBe(false);
  const without = await shot(page);
  const d = await diffPixels(page, withGhost, without, { x: cx - 160, y: cy - 220, width: 320, height: 300 }, cx);
  expect(d.left).toBeGreaterThan(30);
  expect(d.right).toBeGreaterThan(30);
  // Nothing was placed by hovering, and nothing went into the globe texture for it.
  expect((await one(page, 'objects.list')).total).toBe(0);

  // ---- the river tool on the globe: a preview while clicking, then Enter lays it across the seam
  await page.keyboard.press('Shift+K');
  expect(await page.evaluate(() => window.__wwEditor!.editor.activeToolId)).toBe('river');
  // Plan 12 S3: Downhill is on by default (one click = a whole river); this lays a course point by point.
  await page.evaluate(() => window.__wwEditor!.editor.setToolOptions('river', { downhill: 0 }));
  expect((await one(page, 'globe.state')).shown).toBe(true);
  const beforeRiver = await shot(page);
  await page.mouse.click(box.x + cx - 90, box.y + cy - 20);
  await page.mouse.click(box.x + cx + 10, box.y + cy + 10);
  await page.mouse.move(box.x + cx + 90, box.y + cy + 30);
  await expect.poll(async () => (await overlays(page)).river, { timeout: 5_000 }).toBe(true);
  const withRiver = await shot(page);
  await keep(page, 'river-preview', withRiver);
  const r = await diffPixels(page, beforeRiver, withRiver, { x: cx - 120, y: cy - 60, width: 240, height: 120 }, cx);
  expect(r.left).toBeGreaterThan(40);
  expect(r.right).toBeGreaterThan(40);
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await overlays(page)).river, { timeout: 5_000 }).toBe(false);
  // Laid the short way: freshwater tiles (1024 px wide) at both edges of the map, none between.
  const spread = await page.waitForFunction(
    (w) => {
      const ed = window.__wwEditor!.editor;
      const layer = ed.doc.groups.flatMap((g: { layers: Array<{ id: string; kind: string }> }) => g.layers).find((l: { kind: string }) => l.kind === 'freshwater');
      if (!layer) return null;
      const store = ed.rasterFor(layer.id);
      const xs: number[] = [];
      for (const [k] of store.entries()) xs.push((k % 65536) * store.tileWorldSize);
      return xs.length ? { n: xs.length, middle: xs.filter((x) => x >= w * 0.25 && x < w * 0.75).length, xs } : null;
    },
    W,
    { timeout: 20_000 },
  );
  const sp = (await spread.jsonValue())!;
  expect(sp.middle).toBe(0);
  expect(sp.xs.some((x) => x < W / 2)).toBe(true);
  expect(sp.xs.some((x) => x > W / 2)).toBe(true);

  // ---- a label typed in place on the globe: caret, then a selection
  await page.keyboard.press('x');
  const at = { x: box.x + box.width * 0.42, y: box.y + box.height * 0.6 };
  await page.mouse.move(at.x, at.y);
  await page.mouse.click(at.x, at.y);
  await expect(page.getByTestId('label-edit-toolbar')).toBeVisible();
  await page.keyboard.type('Nova Terra', { delay: 20 });
  // The caret blinks (530 ms): poll until a frame drew it.
  await expect.poll(async () => (await overlays(page)).labelCaret, { timeout: 5_000 }).toBe(true);
  await keep(page, 'label-caret', await shot(page));
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('Shift+ArrowLeft');
  await expect.poll(async () => (await overlays(page)).labelSelection, { timeout: 5_000 }).toBe(true);
  await keep(page, 'label-selection', await shot(page));
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('label-edit-toolbar')).toBeHidden();
  expect(((await one(page, 'label.list', { text: 'Nova' })) as { total: number }).total).toBe(1);
  await expect.poll(async () => (await overlays(page)).labelCaret, { timeout: 5_000 }).toBe(false);
});

test('globe previews: the lake shoreline follows the pointer on the globe', async ({ page, scratch }) => {
  test.setTimeout(180_000);
  await openGlobeMap(page, scratch, 'E2E Globe Lake');
  const lakeOnGlobe = await page.evaluate(() => !!window.__wwEditor!.editor.tools.get('lake')?.globe);
  test.skip(!lakeOnGlobe, 'the lake tool (K) is still flat-only (checklist GLB-S3)');
  await one(page, 'globe.show', { lon: 20, lat: 10, zoom: 2.2 });
  const canvas = page.getByTestId('editor-canvas');
  const box = (await canvas.boundingBox())!;
  await canvas.focus();
  await page.keyboard.press('k');
  expect((await one(page, 'globe.state')).shown).toBe(true);
  const before = await shot(page);
  await page.mouse.move(box.x + box.width * 0.6 - 20, box.y + box.height * 0.4);
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.4);
  await expect.poll(async () => (await overlays(page)).lake, { timeout: 5_000 }).toBe(true);
  const after = await shot(page);
  await keep(page, 'lake-preview', after);
  const d = await diffPixels(page, before, after, { x: box.width * 0.6 - 150, y: box.height * 0.4 - 150, width: 300, height: 300 }, 0);
  expect(d.total).toBeGreaterThan(100);
  await leaveCanvas(page, box);
  await expect.poll(async () => (await overlays(page)).lake, { timeout: 5_000 }).toBe(false);
});

test('pins under the Unexplored mask draw faded for the GM, flat and on the globe', async ({ page, scratch }) => {
  test.setTimeout(180_000);
  await openGlobeMap(page, scratch, 'E2E Unexplored Pins');
  const hiddenPin = await one(page, 'pin.add', { x: 1000, y: 1000 });
  const openPin = await one(page, 'pin.add', { x: 3000, y: 1000 });
  const faded = () =>
    page.evaluate(
      (ids) => {
        const sc = window.__wwEditor!.scene;
        const alphaOf = (id: string) => {
          let a = -1;
          for (const g of sc.pins.container.children) for (const s of g.children) if (s.label === `pin:${id}`) a = s.alpha;
          return a;
        };
        return { count: sc.pins.unexploredCount as number, hidden: alphaOf(ids[0]), open: alphaOf(ids[1]) };
      },
      [hiddenPin.id as string, openPin.id as string],
    );
  await expect.poll(async () => (await faded()).count).toBe(0);

  // Hide the west half: the pin there fades, the other stays.
  await one(page, 'unexplored.hide', { rect: { x: 0, y: 0, width: W / 2, height: H } });
  await expect.poll(async () => (await faded()).count, { timeout: 5_000 }).toBe(1);
  const f = await faded();
  expect(f.hidden).toBeLessThan(0.6);
  expect(f.open).toBe(1);
  await keep(page, 'pins-faded-flat');

  // On the globe, the projected marker is faded too.
  await one(page, 'globe.show', { lon: -90, lat: 0, zoom: 1.6 });
  await expect.poll(async () => (await one(page, 'globe.state')).texture.pinsUnexplored, { timeout: 5_000 }).toBe(1);
  await keep(page, 'pins-faded-globe', await shot(page));

  // Reveal it: back to full strength (undo re-hides it).
  await one(page, 'unexplored.reveal', { rect: { x: 800, y: 800, width: 400, height: 400 } });
  await expect.poll(async () => (await faded()).count, { timeout: 5_000 }).toBe(0);
  await expect.poll(async () => (await one(page, 'globe.state')).texture.pinsUnexplored, { timeout: 5_000 }).toBe(0);
  await one(page, 'history.undo');
  await expect.poll(async () => (await faded()).count, { timeout: 5_000 }).toBe(1);
  // Moving the pin out of the mask un-fades it.
  await one(page, 'pin.update', { id: hiddenPin.id, x: 2600, y: 1000 });
  await expect.poll(async () => (await faded()).count, { timeout: 5_000 }).toBe(0);
});
