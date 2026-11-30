import '../perf/perf'; // window.__wwEditor typing
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';

/** Plan/10 GLB6 (Session 2): editing ON the globe. A new 2:1 globe map, the seam turned to the middle
 * of the screen, a land-brush stroke dragged across it through `globe.stroke` (the same pointer path
 * as the mouse, image px from the globe's projector): both edges of the map get land in ONE undo
 * step, nothing in between; undo clears both, redo puts both back. A dab at 60 degrees north is an
 * ellipse in the image (twice as wide as tall). A real mouse drag paints too, with the projected
 * brush ring on screen. Then a stamp placed on the globe lands at the projected point at its normal
 * scale. GLOBE_SHOTS_DIR=<dir> keeps screenshots to look at. */

type Batch = { ok: boolean; steps: number; error?: string; results: Array<{ name: string; ok: boolean; result?: any; error?: string }> };
type Bridge = { command(commands: Array<{ name: string; args?: unknown }>): Promise<Batch> };

test.use({ channel: 'chromium', launchOptions: { args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'] } });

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

/** Land mask values (0..255) at image points. */
const landAt = (page: Page, pts: Array<[number, number]>) =>
  page.evaluate((p) => {
    const ed = window.__wwEditor!.editor;
    const land = ed.doc.groups.flatMap((g: { layers: Array<{ id: string; kind: string }> }) => g.layers).find((l: { kind: string }) => l.kind === 'land');
    const store = ed.rasterFor(land.id);
    return p.map(([x, y]) => store.sample(x, y) as number);
  }, pts);

async function shot(page: Page, name: string) {
  if (!process.env.GLOBE_SHOTS_DIR) return;
  const fs = await import('node:fs');
  fs.mkdirSync(process.env.GLOBE_SHOTS_DIR, { recursive: true });
  const s = await one(page, 'globe.screenshot');
  fs.writeFileSync(`${process.env.GLOBE_SHOTS_DIR}/${name}.png`, Buffer.from(String(s.dataUrl).split(',')[1], 'base64'));
}

test('globe editing: land across the seam is one undo step, ellipses by latitude, a stamp on the globe', async ({ page, scratch }) => {
  test.setTimeout(180_000);
  await seedConsent(page);
  await page.goto(scratch.worldUrl('/atlas'));
  await bridge(page);
  const created = await one(page, 'project.create', { worldId: scratch.world.id, name: 'E2E Globe Edit', width: 4096, height: 2048, projection: 'equirect' });
  scratch.track('map-projects', created.projectId as string);
  await page.waitForFunction(() => !!window.__wwEditor?.ready && window.__wwEditor.scene.framesRendered > 2, null, { timeout: 60_000 });
  const W = 4096;
  const H = 2048;
  const y0 = H / 2 - 2048 / 18; // 10 degrees north

  // The seam (lon 180) in the middle of the screen.
  await one(page, 'globe.show', { lon: 180, lat: 10, zoom: 2.5 });
  const box = (await page.getByTestId('editor-canvas').boundingBox())!;
  const cx = box.width / 2;
  const cy = box.height / 2;
  const seam = await one(page, 'globe.pointer', { x: cx, y: cy });
  expect(seam.onGlobe).toBe(true);
  expect(Math.min(seam.x, W - seam.x)).toBeLessThan(2);

  // ---- a land stroke dragged across the seam: both edges, one step
  const points = Array.from({ length: 13 }, (_, i) => ({ x: cx - 90 + i * 15, y: cy }));
  const before = (await one(page, 'globe.state')).texture;
  const stroke = await run(page, [{ name: 'globe.stroke', args: { tool: 'landBrush', options: { size: 64, hardness: 0.8, strength: 1, roughness: 0.3 }, points } }]);
  expect(stroke.steps).toBe(1);
  const img = stroke.results[0].result.image as Array<{ x: number; y: number }>;
  expect(img.some((p) => p.x > W - 100)).toBe(true);
  expect(img.some((p) => p.x < 100)).toBe(true);
  const [right, left, middle, quarter] = await landAt(page, [[W - 4, y0], [4, y0], [W / 2, y0], [W / 4, y0]]);
  expect(right).toBe(255);
  expect(left).toBe(255);
  expect(middle).toBe(0); // never a line across the whole map
  expect(quarter).toBe(0);
  await one(page, 'globe.show'); // waits for the globe texture
  const after = (await one(page, 'globe.state')).texture;
  expect(after.tilesDrawn).toBeGreaterThan(before.tilesDrawn);
  expect(after.dirtyTiles).toBe(0);
  await shot(page, 'seam-stroke');

  await one(page, 'history.undo');
  expect(await landAt(page, [[W - 4, y0], [4, y0]])).toEqual([0, 0]);
  await one(page, 'history.redo');
  expect(await landAt(page, [[W - 4, y0], [4, y0]])).toEqual([255, 255]);

  // ---- 60 degrees north: one dab is twice as wide as tall in the image
  await one(page, 'globe.lookAt', { lon: 0, lat: 60, zoom: 2.5 });
  const dab = await run(page, [{ name: 'globe.stroke', args: { tool: 'landBrush', options: { size: 80, hardness: 0.95, roughness: 0 }, points: [{ x: cx, y: cy }] } }]);
  const c = dab.results[0].result.image[0] as { x: number; y: number };
  const [wide, tall, outWide] = await landAt(page, [[c.x + 70, c.y], [c.x, c.y + 45], [c.x + 90, c.y]]);
  expect(wide).toBe(255); // rx = 40 / cos 60 = 80
  expect(tall).toBe(0); // ry = 40
  expect(outWide).toBe(0);
  await one(page, 'globe.show');
  await shot(page, 'pole-dab');

  // ---- a real mouse drag with the land brush: the ring shows, the stroke paints
  await one(page, 'globe.lookAt', { lon: -30, lat: 0, zoom: 2 });
  await page.getByTestId('editor-canvas').focus();
  await page.keyboard.press('b');
  expect(await page.evaluate(() => window.__wwEditor!.editor.activeToolId)).toBe('landBrush');
  expect((await one(page, 'globe.state')).shown).toBe(true); // a globe tool: no switch to Flat
  const sx = box.x + cx;
  const sy = box.y + cy;
  await page.mouse.move(sx - 60, sy);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) await page.mouse.move(sx - 60 + i * 10, sy + i * 2);
  await page.mouse.up();
  await page.mouse.move(sx + 120, sy - 40); // hover: the brush ring
  const under = await one(page, 'globe.pointer', { x: cx, y: cy + 6 });
  await expect.poll(async () => (await landAt(page, [[under.x, under.y]]))[0], { timeout: 5_000 }).toBeGreaterThan(200);
  await one(page, 'globe.show');
  if (process.env.GLOBE_SHOTS_DIR) await page.screenshot({ path: `${process.env.GLOBE_SHOTS_DIR}/mouse-stroke-page.png` });

  // ---- a stamp placed on the globe, at the projected point, normal scale
  const props = await one(page, 'prop.list', { mode: 'atlas' });
  const assetId = (props.props as Array<{ assetIds: string[] }>)[0].assetIds[0];
  await one(page, 'asset.pick', { ids: [assetId] });
  const at = await one(page, 'globe.pointer', { x: cx + 40, y: cy - 30 });
  const placed = await run(page, [{ name: 'globe.stroke', args: { tool: 'stamp', options: { scale: 1, jitterScale: 0, jitterRotation: 0 }, points: [{ x: cx + 40, y: cy - 30 }] } }]);
  expect(placed.steps).toBe(1);
  const listed = await one(page, 'objects.list');
  expect(listed.total).toBe(1);
  const obj = listed.objects[0];
  expect(obj.asset).toBe(assetId);
  expect(Math.abs(obj.x - at.x)).toBeLessThan(1);
  expect(Math.abs(obj.y - at.y)).toBeLessThan(1);
  expect(obj.scale ?? 1).toBe(1);
  await one(page, 'globe.show');
  await shot(page, 'stamp');
});

/** Plan/10 GLB-S3: the tools Session 3 brought onto the globe, in a real browser - a lake placed
 * on the seam at 60° north (stretched by latitude, copied across the seam), a bucket fill of an
 * island that runs across the seam (floods both edges), and the GPU scatter selection on a globe
 * map (it wraps now) matching the CPU byte for byte - whole map and a polygon across the seam. */
test('globe editing (Session 3): lake on the seam, bucket fill across it, GPU scatter = CPU on a globe', async ({ page, scratch }) => {
  test.setTimeout(180_000);
  await seedConsent(page);
  await page.goto(scratch.worldUrl('/atlas'));
  await bridge(page);
  const created = await one(page, 'project.create', { worldId: scratch.world.id, name: 'E2E Globe Tools', width: 4096, height: 2048, projection: 'equirect' });
  scratch.track('map-projects', created.projectId as string);
  await page.waitForFunction(() => !!window.__wwEditor?.ready && window.__wwEditor.scene.framesRendered > 2, null, { timeout: 60_000 });
  const W = 4096;
  const box = (await page.getByTestId('editor-canvas').boundingBox())!;
  const cx = box.width / 2;
  const cy = box.height / 2;

  /** Values of a layer's store at image points (the R8 value, or alpha on an RGBA store). */
  const storeAt = (kind: string, pts: Array<[number, number]>) =>
    page.evaluate(
      ([k, p]) => {
        const ed = window.__wwEditor!.editor;
        const layer = ed.doc.groups.flatMap((g: { layers: Array<{ id: string; kind: string }> }) => g.layers).find((l: { kind: string }) => l.kind === k);
        if (!layer) return p.map(() => -1);
        const st = ed.rasterFor(layer.id);
        return p.map(([x, y]) => (st.channels === 4 ? st.readRegion(Math.floor(x * st.scale), Math.floor(y * st.scale), 1, 1)[3] : st.sample(x, y)) as number);
      },
      [kind, pts] as [string, Array<[number, number]>],
    );

  // ---- a lake on the seam at 60° north: wider than tall, on both edges, one step
  await one(page, 'globe.show', { lon: 180, lat: 60, zoom: 3 });
  const lake = await run(page, [{ name: 'globe.stroke', args: { tool: 'lake', options: { size: 160, roughness: 0, detail: 0, seed: 3 }, points: [{ x: cx, y: cy }] } }]);
  const at = lake.results[0].result.image[0] as { x: number; y: number };
  const wrap = (x: number) => ((x % W) + W) % W;
  await expect.poll(async () => (await storeAt('freshwater', [[at.x, at.y]]))[0], { timeout: 10_000 }).toBe(255);
  const [east, west, north, far] = await storeAt('freshwater', [
    [wrap(at.x + 130), at.y], // 80 px radius x 2 east-west at 60°
    [wrap(at.x - 130), at.y],
    [at.x, at.y - 110], // but only 80 north-south
    [wrap(at.x + W / 2), at.y],
  ]);
  expect(east).toBe(255);
  expect(west).toBe(255);
  expect(north).toBe(0);
  expect(far).toBe(0);
  // Both edges of the image hold water (the lake sits on the seam).
  const [l, r] = await storeAt('freshwater', [[2, at.y], [W - 2, at.y]]);
  expect(l).toBe(255);
  expect(r).toBe(255);
  await one(page, 'globe.show');
  await shot(page, 'lake-seam');

  // ---- bucket fill: an island across the seam fills on both edges
  await one(page, 'globe.lookAt', { lon: 180, lat: 0, zoom: 3 });
  const isl = Array.from({ length: 9 }, (_, i) => ({ x: cx - 80 + i * 20, y: cy }));
  await run(page, [{ name: 'globe.stroke', args: { tool: 'landBrush', options: { size: 200, hardness: 0.9, strength: 1, roughness: 0 }, points: isl } }]);
  const seed = await one(page, 'globe.pointer', { x: cx - 50, y: cy });
  const other = await one(page, 'globe.pointer', { x: cx + 50, y: cy });
  expect(Math.abs(seed.x - other.x)).toBeGreaterThan(W / 2); // the two points are on opposite edges
  await run(page, [{ name: 'globe.stroke', args: { tool: 'colourFill', options: { mode: 0, strength: 1, tolerance: 0.1 }, points: [{ x: cx - 50, y: cy }] } }]);
  await expect.poll(async () => (await storeAt('colourPaint', [[seed.x, seed.y]]))[0], { timeout: 10_000 }).toBe(255);
  const [otherSide, sea] = await storeAt('colourPaint', [[other.x, other.y], [W / 2, seed.y]]);
  expect(otherSide).toBe(255);
  expect(sea).toBe(0);
  await one(page, 'globe.show');
  await shot(page, 'bucket-seam');

  // ---- the GPU scatter selection wraps: GPU = CPU on a globe map
  const props = await one(page, 'prop.list', { mode: 'atlas' });
  await one(page, 'asset.pick', { ids: [(props.props as Array<{ assetIds: string[] }>)[0].assetIds[0]] });
  const status = (await one(page, 'scatter.status')) as { gpu: { ok: boolean; detail: string } | null };
  console.log(`scatter GPU self-test (with the globe cases): ${JSON.stringify(status.gpu)}`);
  const probe = await one(page, 'scatter.preview', { region: 'polygon', polygon: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }], spacing: 1, scale: 1 });
  const spacing = Math.round((4 / (probe.spacing as number)) * 1e4) / 1e4; // ~4 px: a few million cells
  for (const args of [
    { region: 'all', spacing, scale: 1, seed: 21 },
    { region: 'polygon', polygon: [{ x: W - 600, y: 400 }, { x: W + 600, y: 450 }, { x: W + 500, y: 1500 }, { x: W - 500, y: 1400 }], spacing, scale: 1, seed: 22 },
  ]) {
    const cpu = await one(page, 'scatter.preview', { ...args, backend: 'cpu' });
    const gpu = await one(page, 'scatter.preview', { ...args, backend: 'gpu' });
    console.log(`globe ${args.region}: ${cpu.candidates} cells, ${cpu.placed} objects; CPU ${cpu.computeMs} ms, ${gpu.backend} ${gpu.computeMs} ms`);
    expect(cpu.placed).toBeGreaterThan(1000);
    expect(gpu.placed).toBe(cpu.placed);
    if (status.gpu?.ok) expect(gpu.backend).toBe('gpu');
  }
  // No GPU here is fine (the CPU ran); a GPU that disagrees with the CPU on a globe case is not.
  if (status.gpu && !status.gpu.ok) expect(status.gpu.detail).not.toMatch(/mismatch|shader|program/);
});
