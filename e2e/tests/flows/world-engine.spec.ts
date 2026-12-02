import '../perf/perf'; // window.__wwEditor typing
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';

/** Plan 12 S2: the world engine on a scratch world. A new 2:1 globe atlas map, `world.generate`
 * with a fixed seed through the in-page automation (the worker pool EditorPage installs), the
 * "Shaping the world" progress card shows its named stages while the map stays open and clears
 * itself after a clean finish, `world.info` carries the summary (land % hit, >= 1 continent), the
 * elevation layer has tiles, and one undo takes the whole world away. Then a second run stopped
 * from the card's Stop button changes nothing.
 *
 * Plan 12 S3: the same run writes water - the water and rivers stages on the card, freshwater tiles,
 * `world.info`'s water summary and one recorded river per generated river; a generated river is
 * re-drawn with `river.update` like a hand-laid one; regenerate 'water' keeps the land. */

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

const batch = (page: Page, commands: Array<{ name: string; args?: unknown }>) =>
  page.evaluate((c) => (window as unknown as { worldwatcher: { automation: Bridge } }).worldwatcher.automation.command(c as never), commands);

async function one(page: Page, name: string, args?: unknown) {
  const res = await batch(page, [{ name, args }]);
  expect(res.ok, res.error).toBe(true);
  return res.results[0].result;
}

/** Tiles in a layer's raster store; 'land' = whichever layer is the land kind. */
const tiles = (page: Page, layer: 'land' | 'elevation' | 'freshwater') =>
  page.evaluate((kind) => {
    const ed = window.__wwEditor!.editor;
    const id = kind !== 'land' ? kind : ed.doc.groups.flatMap((g: { layers: Array<{ id: string; kind: string }> }) => g.layers).find((l: { kind: string }) => l.kind === 'land')?.id;
    return (id ? (ed.raster.get(id)?.tileCount ?? 0) : 0) as number;
  }, layer);

const LAND_PCT = 35;
const SEED = 424242;

test('world engine: generate a globe world with the progress card, undo removes it, Stop changes nothing', async ({ page, scratch }) => {
  test.setTimeout(240_000);
  await seedConsent(page);
  await page.goto(scratch.worldUrl('/atlas'));
  await bridge(page);

  const created = await one(page, 'project.create', { worldId: scratch.world.id, name: 'E2E World Engine', width: 4096, height: 2048, projection: 'equirect' });
  scratch.track('map-projects', created.projectId as string);
  await page.waitForFunction(() => !!window.__wwEditor?.ready && window.__wwEditor.scene.framesRendered > 2, null, { timeout: 60_000 });
  expect(await one(page, 'world.info')).toBeNull();

  // Start the run without awaiting it, so the card can be watched while it works.
  const card = page.getByTestId('worldgen-progress');
  const running = batch(page, [{ name: 'world.generate', args: { landPct: LAND_PCT, continents: 3, seed: SEED } }]);
  await expect(card).toBeVisible({ timeout: 30_000 });
  for (const id of ['plates', 'relief', 'water', 'raster', 'rivers']) await expect(page.getByTestId(`worldgen-stage-${id}`)).toHaveCount(1);
  // WORLDGEN_SHOTS_DIR=<dir> keeps a picture of the card mid-run to look at.
  if (process.env.WORLDGEN_SHOTS_DIR) await card.screenshot({ path: `${process.env.WORLDGEN_SHOTS_DIR}/worldgen-card.png` }).catch(() => undefined);
  const res = await running;
  expect(res.ok, res.error).toBe(true);
  const out = res.results[0].result;
  expect(out.applied).toBe(true);
  // A clean finish: every stage done, then the card clears itself (~2.5 s).
  for (const id of ['plates', 'relief', 'water', 'raster', 'rivers']) await expect(page.getByTestId(`worldgen-stage-${id}`)).toHaveAttribute('data-state', 'done');
  await expect(card).toHaveCount(0, { timeout: 10_000 });

  const info = await one(page, 'world.info');
  expect(info).not.toBeNull();
  expect(Math.abs(info.summary.landPct - LAND_PCT)).toBeLessThanOrEqual(1.5);
  expect(info.summary.continents).toBeGreaterThanOrEqual(1);
  expect(await tiles(page, 'elevation')).toBeGreaterThan(0);
  expect(await tiles(page, 'land')).toBeGreaterThan(0);
  // S3: water
  if (process.env.WORLDGEN_SHOTS_DIR) {
    await one(page, 'camera.fit');
    await page.waitForTimeout(1500);
    await page.screenshot({ path: `${process.env.WORLDGEN_SHOTS_DIR}/worldgen-water.png` });
  }
  expect(info.water.summary.rivers).toBeGreaterThan(0);
  expect(await tiles(page, 'freshwater')).toBeGreaterThan(0);
  const listed = await one(page, 'river.list');
  expect(listed.rivers.length).toBeGreaterThanOrEqual(info.water.summary.rivers);
  // a generated river is re-drawable like a hand-laid one (one undo step, taken straight back)
  const r0 = listed.rivers[0];
  const redrawn = await one(page, 'river.update', { id: r0.id, width: r0.width + 6 });
  expect(redrawn.changed).toBe(true);
  await one(page, 'history.undo');
  // regenerate 'water' keeps the land
  const landBefore = await tiles(page, 'land');
  const regen = await one(page, 'world.regenerate', { stage: 'water' });
  expect(regen.applied).toBe(true);
  expect(regen.water.rivers).toBe(info.water.summary.rivers);
  expect(await tiles(page, 'land')).toBe(landBefore);
  await one(page, 'history.undo');
  // R3: click a source and the river runs downhill (a mountain ore deposit is on land, up high)
  const lists = await one(page, 'world.info', { lists: true });
  let laid: { changed: boolean; id: string | null } | null = null;
  for (const d of lists.deposits.slice(0, 12)) {
    const r = await batch(page, [{ name: 'river.downhill', args: { x: d.x, y: d.y } }]);
    if (r.ok && r.results[0].result.changed) {
      laid = r.results[0].result;
      break;
    }
  }
  expect(laid?.id).toBeTruthy();
  expect((await one(page, 'river.list')).rivers.some((r: { id: string }) => r.id === laid!.id)).toBe(true);
  await one(page, 'history.undo');

  // One undo step takes the whole world away.
  await one(page, 'history.undo');
  expect(await one(page, 'world.info')).toBeNull();
  expect(await tiles(page, 'elevation')).toBe(0);

  // Stop from the card: nothing is written. The raster stage is the long one, so Stop is pressed as
  // soon as the button is there - well before the tiles land.
  const second = batch(page, [{ name: 'world.generate', args: { landPct: LAND_PCT, continents: 3, seed: SEED + 1 } }]);
  await page.getByTestId('worldgen-stop').click({ timeout: 30_000 });
  const stopped = await second;
  expect(stopped.ok, stopped.error).toBe(true);
  expect(stopped.results[0].result).toMatchObject({ applied: false, cancelled: true });
  await expect(page.getByTestId('worldgen-cancelled')).toBeVisible();
  await expect(card).toHaveCount(0, { timeout: 10_000 });
  expect(await one(page, 'world.info')).toBeNull();
  expect(await tiles(page, 'elevation')).toBe(0);
});
