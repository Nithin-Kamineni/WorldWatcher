/** Plan 12 S4 forests and R4 mountain art: the pure placements (golden, determinism, density,
 * sea / lakes / the editor's coast, globe spacing, height order, spacing, orientation) and the
 * editor actions (one undo step each, replace instead of duplicate, the "why nothing" notices). */
import { describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { allLayers, createDocument } from '../document/createDocument';
import { ensureElevationLayer } from '../document/elevation';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { bytesHash } from '../props/math';
import { createAutomationRegistry } from '../automation';
import { BIOME_IDS } from './biomes';
import type { ClimateFields } from './climateRecord';
import { classifyTreeAssets, forestAt, planForests, worldCellGrid, type ForestPalette } from './forests';
import { classifyMountainAssets, mountainFlip, planMountainArt } from './mountainArt';
import { placeMountainArt, plantForests, vegetationLayerId } from './applyVegetation';

const B = (id: (typeof BIOME_IDS)[number]) => BIOME_IDS.indexOf(id);

/** 128 x 64 fields over a 1024 x 512 canvas: sea in the left quarter, a lake block, forest
 * density rising left to right, taiga in the top half, temperate forest below, rainforest in a
 * band at the bottom. */
function fields(projection: 'flat' | 'sphere' = 'flat', forest?: (x: number, y: number) => number): ClimateFields {
  const w = 128;
  const h = 64;
  const n = w * h;
  const f = {
    w,
    h,
    projection,
    canvas: { width: 1024, height: 512 },
    tilt: 23.5,
    lat: new Float32Array(h),
    land: new Uint8Array(n),
    biome: new Uint8Array(n).fill(255),
    koppen: new Uint8Array(n).fill(255),
    tJan: new Int8Array(n),
    tJul: new Int8Array(n),
    pJan: new Uint16Array(n),
    pJul: new Uint16Array(n),
    forest: new Uint8Array(n),
    soil: new Uint8Array(n),
    seaIce: new Uint8Array(n),
    ice: new Uint8Array(n),
    elevM: new Int16Array(n),
    tideDm: new Uint8Array(n),
    monsoon: new Uint8Array(n),
    currU: new Int8Array(n),
    currV: new Int8Array(n),
    sstAnom: new Int8Array(n),
    windU: new Float32Array(h),
    windV: new Float32Array(h),
  } satisfies ClimateFields;
  for (let y = 0; y < h; y++) {
    f.lat[y] = 90 - ((y + 0.5) / h) * 180;
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (x < w / 4) continue; // sea
      const lake = x >= 80 && x < 90 && y >= 20 && y < 30;
      f.land[i] = lake ? 2 : 1;
      if (lake) continue;
      f.biome[i] = y < h / 2 ? B('taiga') : y < h - 8 ? B('temperate-forest') : B('rainforest');
      f.forest[i] = forest ? forest(x, y) : Math.round(((x - w / 4) / (w * 0.75)) * 255);
    }
  }
  return f;
}

const PALETTE: ForestPalette = { conifer: ['pine-a', 'pine-b'], broadleaf: ['oak-a', 'oak-b'], jungle: ['palm-a'], generic: ['oak-a'] };

const objectsHash = (objs: unknown[]) => bytesHash(new TextEncoder().encode(JSON.stringify(objs)));

describe('forests (pure)', () => {
  const f = fields();
  const base = { fields: f, seed: 7, spacing: 6, density: 1, palette: PALETTE };

  it('is deterministic, with distinct ids, and pinned by a golden hash', () => {
    const a = planForests(base);
    const b = planForests(base);
    expect(a.objects).toEqual(b.objects);
    expect(new Set(a.objects.map((o) => o.id)).size).toBe(a.objects.length);
    expect(a.objects.length).toBeGreaterThan(500);
    expect(objectsHash(a.objects)).toBe(GOLDEN.forests);
    // Another seed is another forest.
    expect(objectsHash(planForests({ ...base, seed: 8 }).objects)).not.toBe(GOLDEN.forests);
  });

  it('never plants on sea, lakes or where the editor says water', () => {
    const plan = planForests({ ...base, isLand: (x) => x < 900 });
    for (const o of plan.objects) {
      expect(o.x).toBeGreaterThanOrEqual(256);
      expect(o.x).toBeLessThan(900);
      const lakeX = o.x >= 640 && o.x < 720;
      const lakeY = o.y >= 160 && o.y < 240;
      expect(lakeX && lakeY).toBe(false);
    }
  });

  it('follows the forest density, thinning gradually to nothing', () => {
    const plan = planForests(base);
    const band = (x0: number, x1: number) => plan.objects.filter((o) => o.x >= x0 && o.x < x1).length;
    const thin = band(300, 450);
    const mid = band(550, 700);
    const thick = band(850, 1000);
    expect(thick).toBeGreaterThan(mid);
    expect(mid).toBeGreaterThan(thin);
    expect(band(256, 290)).toBeLessThan(thick / 10);
    // The density multiplier scales it.
    expect(planForests({ ...base, density: 0.4 }).objects.length).toBeLessThan(plan.objects.length * 0.7);
    expect(planForests({ ...base, density: 0 }).objects.length).toBe(0);
    // A field with no forest plants nothing.
    expect(planForests({ ...base, fields: fields('flat', () => 0) }).objects.length).toBe(0);
  });

  it('picks the tree kind from the biome and falls back to the generic list', () => {
    const plan = planForests(base);
    for (const o of plan.objects) {
      if (o.y < 250) expect(o.asset.startsWith('pine')).toBe(true);
      if (o.y > 270 && o.y < 440) expect(o.asset.startsWith('oak')).toBe(true);
      if (o.y > 450) expect(o.asset).toBe('palm-a');
    }
    expect(plan.byKind.conifer).toBeGreaterThan(0);
    const noJungle = planForests({ ...base, palette: { ...PALETTE, jungle: [] } });
    expect(noJungle.objects.filter((o) => o.y > 450).every((o) => o.asset === 'oak-a')).toBe(true);
  });

  it('caps the count and says so', () => {
    const plan = planForests({ ...base, maxObjects: 100 });
    expect(plan.objects.length).toBe(100);
    expect(plan.capped).toBe(true);
    expect(plan.count).toBeGreaterThan(100);
  });

  it('spaces trees by true distance on a globe (no dense poles)', () => {
    const g = worldCellGrid(1024, 512, 8, true);
    expect(g.cols(0)).toBeLessThan(g.cols(g.rows >> 1) / 10);
    expect(g.cols(g.rows >> 1)).toBe(128);
    const flat = worldCellGrid(1024, 512, 8, false);
    expect(flat.cols(0)).toBe(128);
    // Uniform forest on a sphere: trees per canvas row fall off toward the poles.
    const sph = planForests({ ...base, fields: fields('sphere', () => 255) });
    const rowCount = (y0: number, y1: number) => sph.objects.filter((o) => o.y >= y0 && o.y < y1).length;
    expect(rowCount(0, 40)).toBeLessThan(rowCount(236, 276) / 3);
    // The bilinear field wraps across a globe's seam (the first column is sea), a flat one clamps.
    expect(forestAt(fields('sphere', () => 255), 1023.9, 100)).toBeLessThan(0.6);
    expect(forestAt(fields('flat', () => 255), 1023.9, 100)).toBeCloseTo(1, 5);
  });

  it('sorts tree art into kinds by name', () => {
    const p = classifyTreeAssets([
      { id: '1', name: 'Pine 01', tags: ['trees'] },
      { id: '2', name: 'Oak tree' },
      { id: '3', name: 'Palm 2', set: 'Jungle' },
      { id: '4', name: 'Dead tree 3' },
      { id: '5', name: 'Leafy', set: 'Conifers' },
    ]);
    expect(p).toEqual({ conifer: ['1', '5'], broadleaf: ['2'], jungle: ['3'], generic: ['1', '2', '5'] });
  });
});

/** A cone peaking at (512, 256), 255 at the top, 0 at r >= 300 px. */
const cone = (x: number, y: number) => Math.max(0, Math.round(255 * (1 - Math.sqrt((x - 512) ** 2 + (y - 256) ** 2) / 300)));

describe('mountain art (pure)', () => {
  const base = { canvas: { width: 1024, height: 512 }, sphere: false, height: cone, seed: 3, mountains: ['m1', 'm2'], hills: ['h1'], mountainSpacing: 40, hillSpacing: 24 };

  it('is deterministic and pinned by a golden hash', () => {
    const a = planMountainArt(base);
    expect(a.objects).toEqual(planMountainArt(base).objects);
    expect(new Set(a.objects.map((o) => o.id)).size).toBe(a.objects.length);
    expect(objectsHash(a.objects)).toBe(GOLDEN.mountains);
    expect(a.mountains).toBeGreaterThan(3);
    expect(a.hills).toBeGreaterThan(3);
  });

  it('puts the highest ground first, mountains high and hills lower, never rotated', () => {
    const a = planMountainArt(base);
    expect(cone(a.objects[0].x, a.objects[0].y)).toBeGreaterThan(235);
    for (const o of a.objects) {
      const h = cone(o.x, o.y);
      expect(h).toBeGreaterThanOrEqual(56);
      expect(o.rot).toBeUndefined();
      if (o.asset === 'h1') expect(h).toBeLessThan(132);
      else expect(h).toBeGreaterThanOrEqual(132);
    }
    // bigger toward the peak
    const top = a.objects.filter((o) => o.asset !== 'h1').sort((p, q) => cone(q.x, q.y) - cone(p.x, p.y));
    expect(top[0].scale ?? 1).toBeGreaterThan(top[top.length - 1].scale ?? 1);
  });

  it('respects spacing', () => {
    const a = planMountainArt(base);
    // the smallest stamp is a hill at scale 0.65: half-spacing 24 * 0.65 / 2 each
    const min = 24 * 0.65 - 1e-6;
    for (let i = 0; i < a.objects.length; i++)
      for (let j = i + 1; j < a.objects.length; j++) {
        const p = a.objects[i];
        const q = a.objects[j];
        expect(Math.hypot(p.x - q.x, p.y - q.y)).toBeGreaterThanOrEqual(min);
      }
    // density packs more
    expect(planMountainArt({ ...base, density: 2 }).objects.length).toBeGreaterThan(a.objects.length);
    // hills off: only mountains
    expect(planMountainArt({ ...base, includeHills: false }).objects.every((o) => o.asset !== 'h1')).toBe(true);
  });

  it('turns the steep face down the slope', () => {
    expect(mountainFlip(20, 0)).toBe(true);
    expect(mountainFlip(-20, 1)).toBe(false);
    const a = planMountainArt(base);
    for (const o of a.objects) {
      if (o.x < 470 && Math.abs(o.y - 256) < 40) expect(o.flipX).toBe(true); // west flank: rises to the right
      if (o.x > 554 && Math.abs(o.y - 256) < 40) expect(o.flipX).toBeUndefined();
    }
  });

  it('stays off the sea and splits art into mountains and hills', () => {
    const a = planMountainArt({ ...base, isLand: (x) => x > 512 });
    expect(a.objects.every((o) => o.x > 512)).toBe(true);
    expect(classifyMountainAssets([{ id: 'a', name: 'Mountain 1' }, { id: 'b', name: 'Hills 2' }, { id: 'c', name: 'Range 3' }, { id: 'd', name: 'Peak', set: 'Volcano' }])).toEqual({ mountains: ['a'], hills: ['b'] });
  });
});

// ------------------------------------------------------------------------------ the editor

const api: ProjectApi = {
  saveDocument: async () => ({ revision: 2 }),
  missingTiles: async () => [],
  putTile: async () => undefined,
  fetchTiles: async () => new Map(),
};

async function open(): Promise<Editor> {
  const doc = createDocument({ mode: 'atlas', width: 1024, height: 512 });
  const ed = await Editor.open(
    { id: 'p1', name: 'World', revision: 1, document: doc },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 256 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
  // Setup only (not an edit): land everywhere.
  const land = ed.rasterFor('land');
  const mw = Math.round(1024 * land.scale);
  const mh = Math.round(512 * land.scale);
  land.writeRegion(0, 0, mw, mh, new Uint8Array(mw * mh).fill(255));
  return ed;
}

function paintCone(ed: Editor): void {
  const id = ensureElevationLayer(ed)!;
  const s = ed.rasterFor(id);
  const mw = Math.round(1024 * s.scale);
  const mh = Math.round(512 * s.scale);
  const src = new Uint8Array(mw * mh);
  for (let y = 0; y < mh; y++) for (let x = 0; x < mw; x++) src[y * mw + x] = cone((x + 0.5) / s.scale, (y + 0.5) / s.scale);
  s.writeRegion(0, 0, mw, mh, src);
}

describe('plantForests / placeMountainArt on the editor', () => {
  it('plants forests as ONE undo step on a Forests layer, and replaces on re-plant', async () => {
    const ed = await open();
    const before = ed.history.snapshot().labels.length;
    const out = await plantForests(ed, { fields: fields(), assets: PALETTE, seed: 7, spacing: 6 });
    await ed.idle();
    expect(out.applied).toBe(true);
    expect(out.message).toMatch(/^Planted [\d,]+ trees$/);
    const layerId = vegetationLayerId(ed, 'worldgenForests');
    expect(layerId).toBe(out.layerId);
    const layer = allLayers(ed.doc).find((l) => l.id === layerId)!;
    expect(layer.name).toBe('Forests');
    expect(layer.params.ySort).toBe(true);
    expect(ed.objectsOf(layerId!).length).toBe(out.placed);
    expect(ed.history.snapshot().labels.slice(before)).toEqual(['Plant forests']);
    // One undo takes the trees AND the layer; redo brings both back.
    await ed.undo();
    expect(vegetationLayerId(ed, 'worldgenForests')).toBeNull();
    await ed.redo();
    expect(ed.objectsOf(layerId!).length).toBe(out.placed);
    // Same settings again: the same ids, so nothing doubles.
    const again = await plantForests(ed, { fields: fields(), assets: PALETTE, seed: 7, spacing: 6 });
    await ed.idle();
    expect(ed.objectsOf(layerId!).length).toBe(again.placed);
    // Another seed replaces the old trees; a hand-placed stamp on the layer stays.
    await ed.editObjects(layerId!, 'hand', { put: [{ id: 'hand1', asset: 'oak-a', x: 500, y: 300 }], remove: [] });
    const other = await plantForests(ed, { fields: fields(), assets: PALETTE, seed: 99, spacing: 6 });
    await ed.idle();
    expect(other.removed).toBeGreaterThan(0);
    expect(ed.objectsOf(layerId!).length).toBe(other.placed + 1);
    expect(ed.objectsOf(layerId!).every((o) => o.id === 'hand1' || o.id.startsWith('wf2r.'))).toBe(true);
  });

  it('lands a big planting as one chunked step', async () => {
    const ed = await open();
    const before = ed.history.snapshot().labels.length;
    const out = await plantForests(ed, { fields: fields('flat', () => 255), assets: PALETTE, seed: 1, spacing: 3 });
    await ed.idle();
    expect(out.placed).toBeGreaterThan(5000);
    expect(ed.history.snapshot().labels.slice(before)).toEqual(['Plant forests']);
    await ed.undo();
    expect(vegetationLayerId(ed, 'worldgenForests')).toBeNull();
  });

  it('says why when nothing happens', async () => {
    const ed = await open();
    const none = await plantForests(ed);
    expect(none.applied).toBe(false);
    expect(ed.notice?.message).toMatch(/Generate the world first/);
    const bare = await plantForests(ed, { fields: fields('flat', () => 0), assets: PALETTE });
    expect(bare.applied).toBe(false);
    expect(ed.notice?.message).toMatch(/Nothing on this world is forested/);
    const noArt = await plantForests(ed, { fields: fields() });
    expect(noArt.applied).toBe(false);
    expect(ed.notice?.message).toMatch(/No tree art/);
    const noHeights = await placeMountainArt(ed, { assets: ['m1'] });
    expect(noHeights.applied).toBe(false);
    expect(ed.notice?.message).toMatch(/no heights/);
  });

  it('places mountains from the elevation layer as ONE undo step', async () => {
    const ed = await open();
    paintCone(ed);
    const before = ed.history.snapshot().labels.length;
    const out = await placeMountainArt(ed, { assets: { mountains: ['m1', 'm2'], hills: ['h1'] }, seed: 3 });
    await ed.idle();
    expect(out.applied).toBe(true);
    expect(out.message).toMatch(/^Placed [\d,]+ mountains? and [\d,]+ hills?$/);
    const layerId = vegetationLayerId(ed, 'worldgenMountains')!;
    expect(allLayers(ed.doc).find((l) => l.id === layerId)?.name).toBe('Mountains');
    expect(ed.objectsOf(layerId).length).toBe(out.placed);
    expect(ed.history.snapshot().labels.slice(before)).toEqual(['Place mountains']);
    // Re-placing replaces.
    await placeMountainArt(ed, { assets: { mountains: ['m1', 'm2'], hills: ['h1'] }, seed: 4 });
    await ed.idle();
    expect(ed.objectsOf(layerId).every((o) => o.id.startsWith('wm4.'))).toBe(true);
    await ed.undo();
    await ed.undo();
    expect(vegetationLayerId(ed, 'worldgenMountains')).toBeNull();
  });

  it('runs from automation', async () => {
    const ed = await open();
    paintCone(ed);
    const registry = createAutomationRegistry();
    const host = { editor: () => ed, viewSize: () => ({ width: 800, height: 600 }) } as never;
    const res = await registry.runBatch(host, [{ name: 'world.mountains', args: { assets: ['m1'], hillAssets: ['h1'], seed: 2 } }], { label: 'test' });
    expect(res.ok).toBe(true);
    expect((res.results[0].result as { placed: number }).placed).toBeGreaterThan(5);
    const forests = await registry.runBatch(host, [{ name: 'world.forests', args: { assets: ['oak-a'] } }], { label: 'test' });
    expect(forests.ok).toBe(false);
    expect(forests.error).toMatch(/Generate the world first/);
    expect(registry.writesOf('world.forests', {})).toEqual(['symbols', 'layers']);
  });
});

const GOLDEN = {
  forests: '726dde24',
  mountains: '9d97bc99',
};
