import '../perf/perf'; // window.__wwEditor typing
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';

/** Plan/09 ART8 dress-test: build a dungeon, a tavern, a forest clearing, a ship deck, a market
 * street and an atlas region through the automation bridge, each in its HOUSE STYLE only (the map's default styles -
 * Forgotten Adventures + generated painted on battlemaps, KMA / Sanson / WD inked + generated ink on
 * the atlas), screenshot each, and write what was missing or only found off-style.
 *
 * Opt-in (it builds six maps): `ART_DRESS=1 npx playwright test tests/flows/art-dress.spec.ts
 * --project=flows`. Output: e2e/art-dress/<map>.png + report.json (git-ignored). */

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(here, '..', '..', 'art-dress');

type Batch = { ok: boolean; results: Array<{ name: string; ok: boolean; result?: any; error?: string }>; error?: string };
const run = async (page: Page, commands: Array<{ name: string; args?: unknown }>) => {
  const res = (await page.evaluate((c) => (window as any).worldwatcher.automation.command(c), commands)) as Batch;
  expect(res.ok, JSON.stringify(res).slice(0, 2000)).toBe(true);
  return res.results.map((r) => r.result);
};
const one = async (page: Page, name: string, args?: unknown) => (await run(page, [{ name, args }]))[0];

interface Find {
  term: string;
  found: boolean;
  name?: string;
  style?: string;
  source?: string;
  houseHits: number;
}

const SQ = 140;
const sq = (n: number) => n * SQ;

/** One placement: a search term (or `prop:<id>` for a generated prop), squares, options. */
type Put = [term: string, x: number, y: number, opts?: { rot?: number; scale?: number; seed?: number; n?: number }];

async function dress(page: Page, name: string, puts: Put[], report: Record<string, Find[]>, unit = SQ) {
  const finds: Find[] = [];
  const house = (await one(page, 'asset.styles')).mapStyles as string[];
  const cache = new Map<string, any[]>();
  for (const [term, x, y, o] of puts) {
    if (term.startsWith('prop:')) {
      await one(page, 'prop.place', { prop: term.slice(5), seed: o?.seed ?? 1, x: x * unit, y: y * unit, rotation: o?.rot, scale: o?.scale });
      if (!finds.some((f) => f.term === term)) finds.push({ term, found: true, name: term.slice(5), style: 'generated', houseHits: 1 });
      continue;
    }
    let items = cache.get(term);
    if (!items) {
      // House style only: asset.search ranks the map's style first; keep only those rows.
      const res = await one(page, 'asset.search', { query: term, limit: 24 });
      items = (res.items as any[]).filter((a) => !a.style || house.includes(a.style));
      // Prefer rows whose NAME has the term (a tag-only hit is often a wall decoration).
      const named = items.filter((a) => new RegExp(term.replace(/\s+/g, '.*'), 'i').test(a.name));
      if (named.length) items = named;
      cache.set(term, items);
      finds.push({ term, found: items.length > 0, name: items[0]?.name, style: items[0]?.style, source: items[0]?.source, houseHits: items.length });
    }
    if (!items.length) continue;
    const a = items[((o?.seed ?? 1) - 1) % items.length];
    await one(page, 'stamp.place', { asset: a.id, x: x * unit, y: y * unit, rotation: o?.rot, scale: o?.scale });
  }
  report[name] = finds;
}

async function shot(page: Page, name: string) {
  await page.keyboard.press('Escape');
  await one(page, 'camera.fit', {});
  await page.waitForFunction(() => window.__wwEditor!.scene.objects.settled(), null, { timeout: 60_000 }).catch(() => {});
  await page.waitForTimeout(1500);
  const box = (await page.getByTestId('editor-canvas').boundingBox())!;
  await page.screenshot({ path: path.join(OUT, `${name}.png`), clip: box });
}

test('ART8 dress-test: six maps in their house style', async ({ page, scratch }) => {
  test.skip(!process.env.ART_DRESS, 'opt-in: ART_DRESS=1');
  test.setTimeout(900_000);
  mkdirSync(OUT, { recursive: true });
  await page.addInitScript(() => {
    localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state: { rememberedConsent: 'allowed' }, version: 1 }));
  });
  await page.goto(scratch.worldUrl('/atlas'));
  await page.waitForFunction(() => !!(window as any).worldwatcher?.automation, null, { timeout: 20_000 });
  const report: Record<string, Find[]> = {};
  const track = (r: { projectId: string }) => scratch.track('map-projects', r.projectId);
  const ready = () => page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 90_000 });

  // ---- 1. dungeon (built-in template: rooms, walls, doors, lights)
  track(await one(page, 'template.start', { builtin: 'dungeon', name: 'Dress: dungeon', worldId: scratch.world.id }));
  await ready();
  await one(page, 'project.setMapTags', { tags: ['site:dungeon'] });
  await dress(page, 'dungeon', [
    // guard room (2,2)-(10,9)
    ['table', 5.5, 4.5], ['chair', 4.5, 4.5, { rot: 90 }], ['chair', 6.5, 4.5, { rot: 270 }], ['barrel', 3, 8], ['barrel', 3.8, 8.2, { seed: 2 }], ['crate', 9, 8],
    ['weapon rack', 6, 2.6], ['bed', 9, 3.5], ['torch', 2.6, 5.5],
    // treasure room (14,3)-(22,11)
    ['chest', 18, 4], ['pillar', 15.5, 4.5], ['pillar', 20.5, 4.5], ['pillar', 15.5, 9.5], ['pillar', 20.5, 9.5], ['statue', 18, 9.8], ['brazier', 16.5, 7], ['brazier', 19.5, 7], ['coin', 18.6, 4.8],
    ['prop:bones', 21, 10.2], ['prop:blood', 17, 8],
    // crypt (3,14)-(12,22)
    ['sarcophagus', 6, 17], ['coffin', 9.5, 17, { rot: 90 }], ['candle', 7.5, 15.2], ['urn', 4, 21], ['cobweb', 11.4, 14.6], ['prop:rubble', 10.5, 20.5], ['skull', 5, 20],
    // corridor
    ['prop:puddle', 12, 6], ['prop:cracks', 7, 11.5], ['prop:rubble', 7.6, 12.5, { seed: 3 }],
  ], report);
  await shot(page, 'dungeon');

  // ---- 2. tavern
  track(await one(page, 'template.start', { builtin: 'tavern', name: 'Dress: tavern', worldId: scratch.world.id }));
  await ready();
  await one(page, 'project.setMapTags', { tags: ['site:tavern'] });
  const tables: Put[] = [];
  for (const [tx, ty] of [[3.5, 4], [7.5, 4], [3.5, 9.5], [7.5, 9.5]]) tables.push(['table', tx, ty], ['chair', tx - 1, ty, { rot: 90 }], ['chair', tx + 1, ty, { rot: 270 }], ['stool', tx, ty + 1.2], ['mug', tx, ty - 0.1]);
  await dress(page, 'tavern', [
    ...tables,
    ['counter', 10.5, 6.5, { rot: 90 }], ['prop:bar-counter', 13.5, 8.6, { seed: 3 }], ['keg', 14, 2.2], ['keg', 15, 2.2, { seed: 2 }], ['barrel', 16, 2.2], ['shelf', 16.4, 5, { rot: 270 }], ['stove', 15, 11.8],
    ['fireplace', 1.6, 6.5, { rot: 90 }], ['rug', 5.5, 6.8], ['bottle', 10.6, 5.5], ['plate', 3.6, 9.4], ['crate', 13.5, 11.5], ['sack', 16, 11.5], ['chandelier', 5.5, 6.8],
  ], report);
  await shot(page, 'tavern');

  // ---- 3. forest clearing
  track(await one(page, 'project.create', { worldId: scratch.world.id, name: 'Dress: forest', mode: 'battlemap', squaresX: 20, squaresY: 16 }));
  await ready();
  await one(page, 'project.setMapTags', { tags: ['env:forest'] });
  await one(page, 'shape.add', { kind: 'rect', box: { cx: sq(10), cy: sq(8), rx: sq(10), ry: sq(8) }, fill: { material: 'grass', colour: '#5f7a3a', opacity: 1 }, border: false, select: false });
  await one(page, 'shape.add', { kind: 'ellipse', box: { cx: sq(10), cy: sq(8), rx: sq(5), ry: sq(4) }, fill: { material: 'dirt', colour: '#7a6448', opacity: 1 }, border: false, select: false });
  const ring: Put[] = [];
  const treeTerms = ['tree', 'prop:tree-broadleaf', 'prop:tree-conifer', 'tree'];
  for (let i = 0; i < 18; i++) {
    const t = (i / 18) * Math.PI * 2;
    ring.push([treeTerms[i % 4], 10 + Math.cos(t) * 8.4, 8 + Math.sin(t) * 6.6, { seed: (i % 8) + 1 }]);
  }
  await dress(page, 'forest', [
    ...ring,
    ['campfire', 10, 8], ['log', 8.6, 8.2, { rot: 80 }], ['stump', 11.6, 9.2], ['tent', 12.5, 6.5], ['bedroll', 8.5, 6.5],
    ['bush', 4.5, 4], ['bush', 15.5, 12, { seed: 2 }], ['prop:bush', 5, 12], ['boulder', 16, 4], ['prop:rock-cluster', 3.5, 9],
    ['fern', 6, 13], ['flower', 14, 3], ['prop:shrub', 3.2, 6.2], ['prop:shrub', 16.6, 6.8, { seed: 2 }], ['prop:fern', 6.6, 10.6, { seed: 3 }], ['prop:fern', 14.6, 4.6, { seed: 4 }], ['prop:shrub', 12.4, 13.2, { seed: 6 }], ['prop:mushrooms', 13.5, 11.4], ['prop:leaf-litter', 7, 4], ['prop:leaf-litter', 14.5, 9, { seed: 2 }], ['prop:tree-dead', 17.5, 9],
  ], report);
  await shot(page, 'forest');

  // ---- 4. ship deck
  track(await one(page, 'project.create', { worldId: scratch.world.id, name: 'Dress: ship', mode: 'battlemap', squaresX: 26, squaresY: 12 }));
  await ready();
  await one(page, 'project.setMapTags', { tags: ['site:ship'] });
  await one(page, 'shape.add', { kind: 'rect', box: { cx: sq(13), cy: sq(6), rx: sq(13), ry: sq(6) }, fill: { material: 'water', colour: '#2f5f7a', opacity: 1 }, border: false, select: false });
  await one(page, 'shape.add', {
    kind: 'polygon',
    points: [[3, 3], [19, 2.6], [23.5, 6], [19, 9.4], [3, 9]].map(([x, y]) => ({ x: sq(x), y: sq(y) })),
    fill: { material: 'planks', colour: '#8a5a32', opacity: 1 },
    border: false,
    select: false,
  });
  await dress(page, 'ship', [
    ['mast', 8, 6], ['mast', 15, 6, { seed: 2 }], ['cannon', 6, 3.6, { rot: 0 }], ['cannon', 11, 3.4, { seed: 2 }], ['cannon', 6, 8.4, { rot: 180 }], ['cannon', 11, 8.6, { rot: 180, seed: 2 }],
    ['wheel', 4.5, 6], ['anchor', 21, 6, { rot: 90 }], ['prop:anchor', 18.2, 3.6, { seed: 2, rot: 270 }], ['rope', 17.5, 4], ['barrel', 12.6, 7.6], ['crate', 13.6, 7.8], ['crate', 13.4, 4.2, { seed: 2 }], ['net', 19, 8], ['lantern', 4.5, 4.5], ['grate', 11.5, 6], ['rowboat', 10, 10.8],
  ], report);
  await shot(page, 'ship');

  // ---- 5. market street
  track(await one(page, 'project.create', { worldId: scratch.world.id, name: 'Dress: market', mode: 'battlemap', squaresX: 18, squaresY: 12 }));
  await ready();
  await one(page, 'project.setMapTags', { tags: ['site:market'] });
  await one(page, 'shape.add', { kind: 'rect', box: { cx: sq(9), cy: sq(6), rx: sq(9), ry: sq(6) }, fill: { material: 'grass', colour: '#5f7a3a', opacity: 1 }, border: false, select: false });
  await one(page, 'shape.add', { kind: 'rect', box: { cx: sq(9), cy: sq(6), rx: sq(9), ry: sq(3.2) }, fill: { material: 'flagstone', colour: '#8a8278', opacity: 1 }, border: false, select: false });
  await dress(page, 'market', [
    ['stall', 3, 3.6], ['prop:market-stall', 6.5, 3.6, { seed: 2 }], ['prop:market-stall', 10, 3.6, { seed: 3 }], ['prop:market-stall', 13.5, 3.6, { seed: 4 }],
    ['prop:market-stall', 4.5, 8.4, { seed: 5, rot: 180 }], ['prop:market-stall', 8.5, 8.4, { seed: 6, rot: 180 }], ['prop:market-stall', 12.5, 8.4, { seed: 1, rot: 180 }],
    ['cart', 16, 6], ['barrel', 15.8, 3.2], ['crate', 16.6, 3.4], ['crate', 2, 6.4, { seed: 2 }], ['sack', 11.2, 6.2], ['well', 9, 6],
    ['prop:shrub', 1.2, 1.2], ['prop:shrub', 17, 10.8, { seed: 3 }], ['prop:bush', 1.4, 10.6, { seed: 4 }], ['prop:fern', 16.8, 1.2, { seed: 2 }],
  ], report);
  await shot(page, 'market');

  // ---- 6. atlas region
  track(await one(page, 'project.create', { worldId: scratch.world.id, name: 'Dress: atlas region', width: 3072, height: 2048 }));
  await ready();
  await one(page, 'project.setMapTags', { tags: ['env:kingdom', 'env:coast'] });
  await one(page, 'landmass.generate', { pattern: 'continent', seed: 9091, roughness: 0.5, waterLevel: 0.45 });
  const mtns: Put[] = [];
  for (let i = 0; i < 9; i++) mtns.push(['mountain', 2050 + (i % 3) * 120 + (i > 2 ? 60 : 0), 600 + Math.floor(i / 3) * 110, { seed: i + 1 }]);
  const woods: Put[] = [];
  for (let i = 0; i < 16; i++) woods.push(['tree', 900 + (i % 4) * 55 + (i % 2) * 20, 1100 + Math.floor(i / 4) * 45, { seed: (i % 6) + 1 }]);
  await dress(
    page,
    'atlas',
    [
      ...mtns, ...woods,
      ['city', 1500, 1000], ['town', 1150, 800], ['town', 1850, 1300, { seed: 2 }], ['village', 1300, 1250], ['village', 1700, 800, { seed: 2 }], ['castle', 2200, 950],
      ['hill', 1450, 650], ['hill', 1550, 620, { seed: 2 }], ['lighthouse', 800, 700], ['port', 950, 640], ['ruins', 1000, 1400], ['monastery', 2350, 1250], ['mine', 2300, 700], ['bridge', 1600, 1150],
      ['prop:ink-volcano', 2500, 800], ['prop:ink-standing-stones', 1250, 1500], ['prop:ink-whirlpool', 500, 1500], ['prop:ink-reef', 650, 400], ['ship', 400, 900], ['sea monster', 300, 1300],
    ],
    report,
    1,
  );
  await shot(page, 'atlas');

  writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2));
  const missing = Object.entries(report).flatMap(([m, fs]) => fs.filter((f) => !f.found).map((f) => `${m}: ${f.term}`));
  console.log(`dress-test missing (house style): ${missing.join(', ') || 'none'}`);
});
