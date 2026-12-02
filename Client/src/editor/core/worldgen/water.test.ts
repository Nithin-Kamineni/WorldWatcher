/** Plan 12 S3: the water stage - determinism (one golden), rivers as trees that split only in
 * deltas, lakes / salt basins, erosion keeping the coast, falls, navigability, wetlands, karst,
 * the record, and the editor write (freshwater + doc.rivers, one undo step, regenerate water). */
import { describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { createDocument } from '../document/createDocument';
import { FRESHWATER_LAYER_ID } from '../document/freshwater';
import { migrate as migrateDocument } from '../document/migrate';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { applyWorld, regenerateWorldStage } from './applyWorld';
import { meshDomain } from './mesh';
import { buildTileInputs, buildWorld, worldRecord, type WorldRunSpec } from './pipeline';
import { landStats, renderWorldTile } from './raster';
import { normalizeWorldgen } from './record';
import { normalizeWorldSettings, WORLD_DEFAULTS, type WorldSettings } from './settings';
import { gridGeo, priorityFlood, riverThresholdShare, simplify, waterFingerprint } from './water';
import { normalizeWaterRecord, waterSummaryLine } from './waterRecord';

const spec = (s: Partial<WorldSettings>, over: Partial<WorldRunSpec> = {}): WorldRunSpec => ({
  settings: normalizeWorldSettings({ ...WORLD_DEFAULTS, seed: 48213, ...s }),
  projection: 'sphere',
  aspect: 2,
  cells: 8000,
  gridW: 256,
  gridH: 128,
  canvas: { width: 4096, height: 2048 },
  ...over,
});

describe('priority flood', () => {
  it('fills a pit to its spill level and drains everything to the sea', () => {
    // 7 x 5 flat map: sea on the left column, a pit in the middle behind a rim
    const w = 7;
    const h = 5;
    const H = [
      [0, 5, 5, 5, 5, 5, 5],
      [0, 3, 4, 4, 4, 4, 5],
      [0, 3, 4, 1, 4, 4, 5],
      [0, 3, 4, 4, 4, 4, 5],
      [0, 5, 5, 5, 5, 5, 5],
    ].flat();
    const g = gridGeo(meshDomain('flat', w / h), w, h);
    const d = priorityFlood(g, H, 0.5);
    expect(d.filled[2 * w + 3]).toBe(4); // the pit is filled to its rim
    // every land cell reaches the sea or the map edge, without a cycle
    for (let i = 0; i < w * h; i++) {
      if (d.sea[i]) continue;
      let c = i;
      for (let k = 0; k < w * h && c >= 0 && !d.sea[c]; k++) c = d.recv[c];
      expect(c === -1 || d.sea[c] === 1).toBe(true);
    }
  });

  it('simplify keeps the ends and drops a staircase', () => {
    const stairs = Array.from({ length: 21 }, (_, i) => ({ x: i + (i % 2) * 0.3, y: i }));
    const s = simplify(stairs, 1);
    expect(s[0]).toEqual(stairs[0]);
    expect(s[s.length - 1]).toEqual(stairs[20]);
    expect(s.length).toBeLessThan(5);
  });

  it('maps the rivers setting onto a falling threshold', () => {
    expect(riverThresholdShare(0)).toBeGreaterThan(riverThresholdShare(0.5));
    expect(riverThresholdShare(0.5)).toBeGreaterThan(riverThresholdShare(1));
  });
});

describe('water stage', () => {
  const a = buildWorld(spec({}));

  it('is deterministic and pinned (golden)', () => {
    const b = buildWorld(spec({}));
    expect(waterFingerprint(a.water)).toBe(waterFingerprint(b.water));
    // Changing the water stage changes every saved world's rivers - do it on purpose.
    expect(waterFingerprint(a.water)).toBe(GOLDEN.water);
  });

  it('keeps the coast and the exact land % through erosion', () => {
    const before = a.stats.land;
    const after = landStats(a.water.grid, a.model.domain, a.sea).land;
    expect(Math.abs(after - before)).toBeLessThan(0.002);
    expect(a.water.maxCutM).toBeGreaterThan(0);
    const young = buildWorld(spec({ erosion: 0 }));
    expect(young.water.maxCutM).toBe(0);
  });

  it('makes rivers that join and never split, except in deltas', () => {
    const w = a.water;
    expect(w.rivers.length).toBeGreaterThan(10);
    const ids = new Set(w.rivers.map((r) => r.id));
    for (const m of w.meta) {
      if (m.joins) expect(ids.has(m.joins)).toBe(true);
      if (m.distributaryOf) expect(ids.has(m.distributaryOf)).toBe(true);
      // only a distributary leaves another river
      if (!m.distributaryOf) expect(['sea', 'lake', 'river', 'basin', 'edge']).toContain(m.mouth);
    }
    // a tributary ends ON the river it joins: its last point lies near that river's course
    const byId = new Map(w.rivers.map((r) => [r.id, r]));
    for (const m of w.meta.filter((x) => x.joins).slice(0, 20)) {
      const t = byId.get(m.id)!;
      const p = byId.get(m.joins!)!;
      const ex = t.points[t.points.length - 2];
      const ey = t.points[t.points.length - 1];
      let best = Infinity;
      for (let i = 0; i + 3 < p.points.length; i += 2) best = Math.min(best, segDist(ex, ey, p.points[i], p.points[i + 1], p.points[i + 2], p.points[i + 3], 4096));
      expect(best).toBeLessThan(4096 / 256 * 3);
    }
    // rivers flow downhill: every river record has a mouth, and more rivers means more records
    const many = buildWorld(spec({ rivers: 1 }));
    expect(many.water.rivers.length).toBeGreaterThan(w.rivers.length);
  });

  it('wider rivers carry more water, and boats go up the big ones', () => {
    const big = a.water.meta.filter((m) => !m.distributaryOf).sort((p, q) => q.flow - p.flow);
    const widest = a.water.rivers.find((r) => r.id === big[0].id)!;
    const smallest = a.water.rivers.find((r) => r.id === big[big.length - 1].id)!;
    expect(widest.width).toBeGreaterThan(smallest.width);
    expect(big[0].navigable).toBeGreaterThan(0);
    expect(big[big.length - 1].navigable).toBe(0);
  });

  it('turns dry closed basins into salt lakes or salt flats and wet ones into lakes that overflow', () => {
    const lots = buildWorld(spec({ lakes: 1, landPct: 45 }, { gridW: 384, gridH: 192, cells: 12000 }));
    const kinds = new Set(lots.water.lakes.map((l) => l.kind));
    expect(lots.water.lakes.length).toBeGreaterThan(0);
    expect(kinds.has('fresh')).toBe(true);
    for (const l of lots.water.lakes) if (l.outlet) expect(l.kind).toBe('fresh');
    const none = buildWorld(spec({ lakes: 0 }));
    expect(none.water.lakes).toHaveLength(0);
  });

  it('finds falls, wetlands and karst with their causes', () => {
    const w = buildWorld(spec({ mountains: 1, rivers: 0.9 }, { gridW: 384, gridH: 192, cells: 12000 })).water;
    for (const f of w.falls) {
      expect(f.dropM).toBeGreaterThan(80);
      expect(w.rivers.some((r) => r.id === f.riverId)).toBe(true);
    }
    for (const x of w.wetlands) expect(['marsh', 'fen', 'mangrove']).toContain(x.kind);
    expect(w.karst.share).toBeGreaterThanOrEqual(0);
    expect(w.karst.caves.length + w.karst.sinkholes.length).toBeGreaterThan(0);
  });

  it('works on a flat map, where the edge is an outlet', () => {
    const f = buildWorld(spec({ landPct: 45, continents: 2 }, { projection: 'flat', aspect: 1.5, gridW: 192, gridH: 128 }));
    expect(f.water.rivers.length).toBeGreaterThan(0);
    for (const r of f.water.rivers) for (let i = 0; i < r.points.length; i += 2) expect(r.points[i]).toBeGreaterThan(-4096);
  });

  it('draws lakes into the tiles beside the land', () => {
    const lots = buildWorld(spec({ lakes: 1, landPct: 45 }, { gridW: 384, gridH: 192, cells: 12000 }));
    const inputs = buildTileInputs(lots);
    const t = renderWorldTile(inputs, { gridW: 768, gridH: 384, tileSize: 512, tilesX: 2, tilesY: 1 }, 0, 0);
    const t2 = renderWorldTile(inputs, { gridW: 768, gridH: 384, tileSize: 512, tilesX: 2, tilesY: 1 }, 1, 0);
    const wet = (x: Uint8Array | null | undefined) => (x ? x.reduce((s, v) => s + (v > 127 ? 1 : 0), 0) : 0);
    expect(wet(t.fresh) + wet(t2.fresh)).toBeGreaterThan(0);
  });

  it('keeps its record through normalise and migrate', () => {
    const rec = worldRecord(a, { kmPerPx: 4.9, at: '2026-12-02T00:00:00Z' });
    expect(rec.water).toBeDefined();
    expect(rec.water!.nominalScale).toBe(false);
    expect(rec.water!.summary.rivers).toBeGreaterThan(0);
    expect(rec.water!.summary.longestRiverKm).toBeGreaterThan(0);
    expect(normalizeWorldgen(JSON.parse(JSON.stringify(rec)))).toEqual(rec);
    expect(normalizeWaterRecord({ rivers: [{ id: 'x', mouth: 'nowhere' }] })!.rivers).toHaveLength(0);
    const doc = createDocument({ mode: 'atlas', width: 2048, height: 1024 });
    const migrated = migrateDocument(JSON.parse(JSON.stringify({ ...doc, worldgen: rec })));
    expect(migrated.worldgen?.water?.summary.rivers).toBe(rec.water!.summary.rivers);
    expect(waterSummaryLine(rec.water!.summary)).toMatch(/rivers?/);
    // a pre-S3 record has no water and stays without
    const { water: _w, ...old } = rec;
    void _w;
    expect(normalizeWorldgen(JSON.parse(JSON.stringify(old)))?.water).toBeUndefined();
  });
});

function segDist(px: number, py: number, ax: number, ay: number, bx: number, by: number, W: number): number {
  // the globe seam: compare the shorter way round
  const fix = (x: number) => (x - px > W / 2 ? x - W : px - x > W / 2 ? x + W : x);
  ax = fix(ax);
  bx = fix(bx);
  const dx = bx - ax;
  const dy = by - ay;
  const L = dx * dx + dy * dy;
  const t = L > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L)) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

const api: ProjectApi = {
  saveDocument: async () => ({ revision: 2 }),
  missingTiles: async () => [],
  putTile: async () => undefined,
  fetchTiles: async () => new Map(),
};

async function open(): Promise<Editor> {
  const doc = createDocument({ mode: 'atlas', width: 1024, height: 512 });
  doc.canvas.projection = 'equirect';
  return Editor.open(
    { id: 'p1', name: 'World', revision: 1, document: doc },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 256 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
}

describe('applyWorld water', () => {
  it('writes freshwater and records the rivers in the same undo step', async () => {
    const ed = await open();
    const out = await applyWorld(ed, { seed: 7, landPct: 35, rivers: 0.8 });
    expect(out.applied).toBe(true);
    expect(ed.rasterFor(FRESHWATER_LAYER_ID).tileCount).toBeGreaterThan(0);
    expect(ed.doc.rivers?.length ?? 0).toBeGreaterThan(0);
    expect(ed.doc.worldgen?.water?.rivers.map((r) => r.id).sort()).toEqual(ed.doc.rivers!.map((r) => r.id).sort());
    expect(ed.history.snapshot().labels.at(-1)).toBe('Generate world');
    await ed.undo();
    expect(ed.rasterFor(FRESHWATER_LAYER_ID).tileCount).toBe(0);
    expect(ed.doc.rivers).toBeUndefined();
  }, 60000);

  it('regenerates only the water, keeping land and heights', async () => {
    const ed = await open();
    await applyWorld(ed, { seed: 9, landPct: 30 });
    const land = ed.rasterFor('land').checksum();
    const rivers = JSON.stringify(ed.doc.rivers);
    const res = await regenerateWorldStage(ed, 'water');
    expect(res.applied).toBe(true);
    expect(ed.rasterFor('land').checksum()).toBe(land);
    expect(JSON.stringify(ed.doc.rivers)).toBe(rivers); // same settings = the same rivers
    expect(ed.history.snapshot().labels.at(-1)).toBe('Regenerate rivers and lakes');
    // the other stages keep the water record as it was
    const feats = await regenerateWorldStage(ed, 'features');
    expect(feats.record?.water?.summary.rivers).toBe(res.record?.water?.summary.rivers);
  }, 60000);
});

const GOLDEN = {
  water: 'ea73997a',
};
