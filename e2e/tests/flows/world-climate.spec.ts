import '../perf/perf'; // window.__wwEditor typing
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';

/** Plan 12 S4: climate and biomes on a scratch world. A 2:1 globe gets `world.generate` (the
 * progress card shows the climate / biomes / paint stages), `world.info` carries the climate
 * summary, a "Biomes" texture layer is painted, the map views switch appears and switches to
 * Biomes / Climate / Winds (view only - no undo step), "what's here" answers with a biome and
 * encounter tags, the seasons view goes to winter, regenerate 'climate' keeps the land, and the
 * forest / mountain actions run as one undo step each (or say why they placed nothing).
 * CLIMATE_SHOTS_DIR=<dir> keeps pictures for the screenshot review. */

type Batch = { ok: boolean; steps: number; error?: string; results: Array<{ name: string; ok: boolean; result?: any; error?: string }> };
type Bridge = { command(commands: Array<{ name: string; args?: unknown }>): Promise<Batch> };

test.use({ channel: 'chromium', colorScheme: process.env.CLIMATE_DARK ? 'dark' : 'light', launchOptions: { args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'] } });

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

const shots = process.env.CLIMATE_SHOTS_DIR;
async function shot(page: Page, name: string) {
  if (!shots) return;
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${shots}/${name}.png` });
}

const historyLength = (page: Page) => page.evaluate(() => window.__wwEditor!.editor.history.snapshot().labels.length as number);

test('climate: generate, biome paint, map views, probe, seasons, regenerate, forests and mountains', async ({ page, scratch }) => {
  test.setTimeout(300_000);
  await seedConsent(page);
  await page.goto(scratch.worldUrl('/atlas'));
  await bridge(page);

  const created = await one(page, 'project.create', { worldId: scratch.world.id, name: 'E2E Climate', width: 4096, height: 2048, projection: 'equirect' });
  scratch.track('map-projects', created.projectId as string);
  await page.waitForFunction(() => !!window.__wwEditor?.ready && window.__wwEditor.scene.framesRendered > 2, null, { timeout: 60_000 });
  // no world, no switch
  await expect(page.getByTestId('map-view-switch')).toHaveCount(0);

  const card = page.getByTestId('worldgen-progress');
  const running = batch(page, [{ name: 'world.generate', args: { landPct: 35, continents: 3, seed: 515151 } }]);
  await expect(card).toBeVisible({ timeout: 30_000 });
  for (const id of ['climate', 'biomes', 'paint']) await expect(page.getByTestId(`worldgen-stage-${id}`)).toHaveCount(1);
  const res = await running;
  expect(res.ok, res.error).toBe(true);
  expect(res.results[0].result.climate).not.toBeNull();

  const info = await one(page, 'world.info');
  expect(info.climate).not.toBeNull();
  expect(Object.keys(info.climate.biomes).length).toBeGreaterThan(4);
  // the Biomes layer carries paint
  const biomeTiles = await page.evaluate(() => {
    const ed = window.__wwEditor!.editor;
    const layer = ed.doc.groups.flatMap((g: { layers: Array<{ id: string; kind: string; params: Record<string, unknown> }> }) => g.layers).find((l: { params: Record<string, unknown> }) => l.params.worldgenBiomes === true);
    if (!layer) return -1;
    let n = 0;
    for (const [id, store] of ed.raster as Map<string, { tileCount: number }>) if (id === layer.id || id.startsWith(`${layer.id}~`)) n += store.tileCount;
    return n;
  });
  expect(biomeTiles).toBeGreaterThan(0);
  await one(page, 'camera.fit');
  await shot(page, 'climate-01-political');

  // map views: the switch appears; a view is not an undo step
  const sw = page.getByTestId('map-view-switch');
  await expect(sw).toBeVisible();
  const steps = await historyLength(page);
  await page.getByTestId('map-view-biomes').click();
  await expect(sw).toHaveAttribute('data-view', 'biomes');
  await expect(page.getByTestId('map-view-legend')).toBeVisible({ timeout: 30_000 });
  if (shots) await page.waitForTimeout(6000);
  await shot(page, 'climate-02-biomes');
  await one(page, 'view.set', { view: 'climate', climateMap: 'temperature', month: 'jul' });
  await expect(sw).toHaveAttribute('data-view', 'climate');
  await shot(page, 'climate-03-temperature');
  await one(page, 'view.set', { view: 'winds' });
  await shot(page, 'climate-04-winds');
  expect(await historyLength(page)).toBe(steps);

  // what's here: a land point (a volcano / deposit is on land)
  const lists = await one(page, 'world.info', { lists: true });
  const d = lists.deposits[0];
  const here = await one(page, 'climate.at', { x: d.x, y: d.y });
  expect(here.land).toBe(true);
  expect(here.biome).toBeTruthy();
  expect(here.env.length).toBeGreaterThan(0);

  // seasons
  await one(page, 'view.set', { view: 'physical' });
  await one(page, 'seasons.set', { season: 'winter' });
  await expect(sw).toHaveAttribute('data-season', 'winter');
  await shot(page, 'climate-05-winter');
  await one(page, 'seasons.set', { season: 'off' });
  await one(page, 'view.set', { view: 'political' });

  // regenerate the climate alone: land unchanged, one step
  const landSum = await page.evaluate(() => {
    const ed = window.__wwEditor!.editor;
    const id = ed.doc.groups.flatMap((g: { layers: Array<{ id: string; kind: string }> }) => g.layers).find((l: { kind: string }) => l.kind === 'land')!.id;
    return ed.raster.get(id)!.checksum() as string;
  });
  const regen = await one(page, 'world.regenerate', { stage: 'climate' });
  expect(regen.applied).toBe(true);
  const landAfter = await page.evaluate(() => {
    const ed = window.__wwEditor!.editor;
    const id = ed.doc.groups.flatMap((g: { layers: Array<{ id: string; kind: string }> }) => g.layers).find((l: { kind: string }) => l.kind === 'land')!.id;
    return ed.raster.get(id)!.checksum() as string;
  });
  expect(landAfter).toBe(landSum);

  // forests and mountains: one undo step each, or a reason
  for (const name of ['world.forests', 'world.mountains']) {
    const before = await historyLength(page);
    const r = await batch(page, [{ name, args: {} }]);
    expect(r.ok, r.error).toBe(true);
    const out = r.results[0].result;
    if (out.applied) expect(await historyLength(page)).toBe(before + 1);
    else expect(String(out.message ?? '')).not.toBe('');
  }
  await shot(page, 'climate-06-forests-mountains');
});
