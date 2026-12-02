/** Plan 12 S2: the world engine - determinism (one golden per stage), exact land %, continent
 * count, the seam, tile-split invariance, volcano / rock / ore rules, the record, and the editor
 * write as one undo step. */
import { describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { createDocument } from '../document/createDocument';
import { migrate as migrateDocument } from '../document/migrate';
import { ELEVATION_LAYER_ID } from '../document/elevation';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { createAutomationRegistry } from '../automation';
import { buildMesh, meshDomain } from './mesh';
import { buildFingerprint, buildWorld, hashBytes, worldRecord, type WorldRunSpec } from './pipeline';
import { renderWorldTile, tileInputsOf, type WorldMaskGrid } from './raster';
import { applyWorld, regenerateWorldStage } from './applyWorld';
import { normalizeWorldgen } from './record';
import { normalizeWorldSettings, WORLD_DEFAULTS, type WorldSettings } from './settings';

const spec = (s: Partial<WorldSettings>, over: Partial<WorldRunSpec> = {}): WorldRunSpec => ({
  settings: normalizeWorldSettings({ ...WORLD_DEFAULTS, seed: 48213, ...s }),
  projection: 'sphere',
  aspect: 2,
  cells: 8000,
  gridW: 192,
  gridH: 96,
  canvas: { width: 2048, height: 1024 },
  ...over,
});

describe('mesh', () => {
  it('gives every cell about six symmetric neighbours', () => {
    const m = buildMesh(meshDomain('sphere', 2), 5000, 1);
    let min = Infinity;
    let max = 0;
    for (let i = 0; i < m.n; i++) {
      const d = m.nbrOff[i + 1] - m.nbrOff[i];
      min = Math.min(min, d);
      max = Math.max(max, d);
      for (let e = m.nbrOff[i]; e < m.nbrOff[i + 1]; e++) {
        const j = m.nbr[e];
        const row = Array.from(m.nbr.subarray(m.nbrOff[j], m.nbrOff[j + 1]));
        expect(row).toContain(i);
      }
    }
    expect(min).toBeGreaterThanOrEqual(5);
    expect(max).toBeLessThanOrEqual(12);
  });
});

describe('world engine', () => {
  it('is deterministic and pinned (golden per stage)', () => {
    const a = buildWorld(spec({}));
    const b = buildWorld(spec({}));
    expect(buildFingerprint(a)).toBe(buildFingerprint(b));
    // Changing the engine changes every saved world's seed - do it on purpose and update these.
    expect(buildFingerprint(a)).toBe(GOLDEN.build);
    const mg: WorldMaskGrid = { gridW: 512, gridH: 256, tileSize: 256, tilesX: 2, tilesY: 1 };
    const inputs = tileInputsOf(a.model.domain, a.grid, a.sea, a.stats.peak, a.spec.settings);
    let h = 0x811c9dc5;
    for (const t of [renderWorldTile(inputs, mg, 0, 0), renderWorldTile(inputs, mg, 1, 0)]) {
      h = hashBytes(t.land ?? [], h);
      h = hashBytes(t.elev ?? [], h);
    }
    expect((h >>> 0).toString(16).padStart(8, '0')).toBe(GOLDEN.tiles);
    const f = a.features;
    expect(JSON.stringify([f.volcanoes.length, f.deposits.length, f.rockShare])).toBe(GOLDEN.features);
  });

  it.each([10, 30, 62])('hits %i%% land exactly on the grid', (pct) => {
    const b = buildWorld(spec({ landPct: pct }));
    expect(Math.abs(b.stats.land * 100 - pct)).toBeLessThan(0.6);
  });

  it('makes the number of continents asked for', () => {
    for (const n of [1, 3, 5]) {
      const b = buildWorld(spec({ continents: n, islands: 0, sizeSpread: 0.2, landPct: 35 }, { gridW: 256, gridH: 128 }));
      expect(Math.abs(b.stats.masses.length - n)).toBeLessThanOrEqual(1);
    }
  });

  it('agrees between the preview mesh and a finer one', () => {
    const coarse = buildWorld(spec({}, { cells: 6000 }));
    const fine = buildWorld(spec({}, { cells: 40000 }));
    let same = 0;
    for (let i = 0; i < coarse.grid.h.length; i++) if (coarse.grid.h[i] > coarse.sea === fine.grid.h[i] > fine.sea) same++;
    expect(same / coarse.grid.h.length).toBeGreaterThan(0.97);
  });

  it('meets itself at the globe seam and renders the same split any way', () => {
    const b = buildWorld(spec({ landPct: 45 }));
    const inputs = tileInputsOf(b.model.domain, b.grid, b.sea, b.stats.peak, b.spec.settings);
    const whole = renderWorldTile(inputs, { gridW: 384, gridH: 192, tileSize: 512, tilesX: 1, tilesY: 1 }, 0, 0);
    const split: WorldMaskGrid = { gridW: 384, gridH: 192, tileSize: 128, tilesX: 3, tilesY: 2 };
    for (let ty = 0; ty < 2; ty++)
      for (let tx = 0; tx < 3; tx++) {
        const t = renderWorldTile(inputs, split, tx, ty);
        for (let y = 0; y < 128 && ty * 128 + y < 192; y++)
          for (let x = 0; x < 128; x++) {
            const a = t.land ? t.land[y * 128 + x] : 0;
            const w = whole.land ? whole.land[(ty * 128 + y) * 512 + tx * 128 + x] : 0;
            if (a !== w) throw new Error(`tile split differs at ${tx * 128 + x},${ty * 128 + y}`);
          }
      }
    // seam: the first and last columns differ no more than neighbouring columns do
    const land = whole.land!;
    let seam = 0;
    let inner = 0;
    for (let y = 0; y < 192; y++) {
      seam += Math.abs(land[y * 512] - land[y * 512 + 383]);
      inner += Math.abs(land[y * 512 + 191] - land[y * 512 + 192]);
    }
    expect(seam).toBeLessThanOrEqual(Math.max(inner * 3, 255 * 4));
  });

  it('works on a flat map too', () => {
    const b = buildWorld(spec({ landPct: 40, continents: 2, plates: 6 }, { projection: 'flat', aspect: 1.5, gridW: 192, gridH: 128 }));
    expect(Math.abs(b.stats.land * 100 - 40)).toBeLessThan(0.6);
    expect(b.stats.masses.length).toBeGreaterThanOrEqual(1);
  });

  it('places volcanoes, rock and ores by their causes', () => {
    const none = buildWorld(spec({ volcanism: 0 }));
    expect(none.features.volcanoes).toHaveLength(0);
    const lots = buildWorld(spec({ volcanism: 1 }, { cells: 20000, gridW: 256, gridH: 128 }));
    const v = lots.features.volcanoes;
    expect(v.length).toBeGreaterThan(5);
    for (const x of v.filter((q) => q.setting === 'hotspot' && q.age === 0 && q.kind !== 'atoll')) expect(x.activity).toBe('active');
    for (const x of v.filter((q) => q.setting === 'hotspot' && (q.age ?? 0) >= 2)) expect(x.activity).toBe('extinct');
    const legendary = lots.features.deposits.filter((d) => d.ore === 'mithril' || d.ore === 'adamantine');
    expect(legendary.length).toBeLessThanOrEqual(3);
    for (const d of legendary) expect(d.deep).toBe(true);
    for (const d of lots.features.deposits.filter((q) => q.ore === 'copper')) expect(d.rock).toBe('volcanic');
    const shares = Object.values(lots.features.rockShare).reduce((a, b) => a + b, 0);
    expect(Math.abs(shares - 1)).toBeLessThan(0.01);
  });

  it('keeps its record through normalise and migrate', () => {
    const b = buildWorld(spec({}));
    const rec = worldRecord(b, { kmPerPx: 4.9, at: '2026-12-02T00:00:00Z' });
    expect(rec.summary.largestKm2).toBeGreaterThan(0);
    expect(normalizeWorldgen(JSON.parse(JSON.stringify(rec)))).toEqual(rec);
    const doc = createDocument({ mode: 'atlas', width: 2048, height: 1024 });
    const migrated = migrateDocument(JSON.parse(JSON.stringify({ ...doc, worldgen: rec })));
    expect(migrated.worldgen?.settings.seed).toBe(48213);
    expect(normalizeWorldgen({ nonsense: true })).toBeNull();
  });
});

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

describe('applyWorld', () => {
  it('writes land, heights and the record as ONE undo step', async () => {
    const ed = await open();
    const out = await applyWorld(ed, { seed: 7, landPct: 35 });
    expect(out.applied).toBe(true);
    expect(ed.rasterFor('land').tileCount).toBeGreaterThan(0);
    expect(ed.rasterFor(ELEVATION_LAYER_ID).tileCount).toBeGreaterThan(0);
    expect(ed.doc.worldgen?.settings.seed).toBe(7);
    expect(Math.abs((ed.doc.worldgen?.summary.landPct ?? 0) - 35)).toBeLessThan(1.5);
    expect(ed.history.snapshot().labels.at(-1)).toBe('Generate world');
    await ed.undo();
    expect(ed.rasterFor('land').tileCount).toBe(0);
    expect(ed.rasterFor(ELEVATION_LAYER_ID).tileCount).toBe(0);
    expect(ed.doc.worldgen).toBeUndefined();
  }, 30000);

  it('regenerates the relief over hand-edited land and the features without touching the canvas', async () => {
    const ed = await open();
    await applyWorld(ed, { seed: 9, landPct: 30 });
    const landSum = ed.rasterFor('land').checksum();
    const rel = await regenerateWorldStage(ed, 'relief');
    expect(rel.applied).toBe(true);
    expect(ed.rasterFor('land').checksum()).toBe(landSum);
    const feats = await regenerateWorldStage(ed, 'features');
    expect(feats.applied).toBe(true);
    expect(ed.rasterFor('land').checksum()).toBe(landSum);
    expect(ed.history.snapshot().labels.slice(-2)).toEqual(['Regenerate relief', 'Regenerate volcanoes, rock and ores']);
  }, 30000);

  it('runs from automation and reports the summary', async () => {
    const ed = await open();
    const registry = createAutomationRegistry();
    const host = { editor: () => ed, viewSize: () => ({ width: 800, height: 600 }) } as never;
    const res = await registry.runBatch(host, [{ name: 'world.generate', args: { seed: 3, continents: 2, landPct: 25 } }], { label: 'test' });
    expect(res.ok).toBe(true);
    const info = await registry.runBatch(host, [{ name: 'world.info', args: {} }], { label: 'info' });
    expect(info.ok).toBe(true);
  }, 30000);
});

const GOLDEN = {
  build: '276cbae0',
  tiles: 'a46cebe8',
  features: '[20,52,{"basalt":0,"volcanic":0.071,"granite":0.285,"sedimentary":0.39,"limestone":0.097,"metamorphic":0.157}]',
};
