/** Plan 12 S4: climate and biomes - one golden for the stage, then the geography rules it must
 * keep (wet equator and dry subtropics, cold currents on subtropical west coasts, rain shadows,
 * no seasons without tilt, tides from moons), tile-split invariance of the biome paint, the record
 * and the editor write (Biomes layer in the same undo step, regenerate climate only). */
import { describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { createDocument, allLayers } from '../document/createDocument';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { meshDomain } from './mesh';
import { buildClimateFields, buildTileInputs, buildWorld, hashBytes, worldRecord, type WorldRunSpec } from './pipeline';
import { renderWorldTile, type WorldMaskGrid } from './raster';
import { applyWorld, biomesLayerId, regenerateWorldStage } from './applyWorld';
import { normalizeWorldgen } from './record';
import { normalizeWorldSettings, WORLD_DEFAULTS, type WorldSettings } from './settings';
import { climateStage, dayLengthH, growingMonths, seasonalHalfSwingC, seaLevelMeanC } from './climate';
import { BIOME_IDS, BIOME_MATERIALS, biomeOf, koppenOf, KOPPEN_IDS } from './biomes';
import { probeClimate } from './climateRecord';

const spec = (s: Partial<WorldSettings>, over: Partial<WorldRunSpec> = {}): WorldRunSpec => ({
  settings: normalizeWorldSettings({ ...WORLD_DEFAULTS, seed: 48213, ...s }),
  projection: 'sphere',
  aspect: 2,
  cells: 8000,
  gridW: 256,
  gridH: 128,
  canvas: { width: 2048, height: 1024 },
  ...over,
});

const GOLDEN = { climate: 'ec4c78e5' };

function climateHash(b: ReturnType<typeof buildWorld>): string {
  let h = 0x811c9dc5;
  const q = (a: Float32Array) => {
    const o = new Int32Array(a.length);
    for (let i = 0; i < a.length; i++) o[i] = Math.round(a[i] * 10);
    return new Uint8Array(o.buffer);
  };
  h = hashBytes(q(b.climate.tJan), h);
  h = hashBytes(q(b.climate.tJul), h);
  h = hashBytes(q(b.climate.pJan), h);
  h = hashBytes(q(b.climate.pJul), h);
  h = hashBytes(b.biomes.biome, h);
  h = hashBytes(b.biomes.paint, h);
  h = hashBytes(b.biomes.soil, h);
  return h.toString(16).padStart(8, '0');
}

describe('climate maths', () => {
  it('has a warm equator, cold poles and seasons that grow with tilt and inland', () => {
    expect(seaLevelMeanC(0, 23.5, 14)).toBeGreaterThan(24);
    expect(seaLevelMeanC(85, 23.5, 14)).toBeLessThan(-10);
    expect(seaLevelMeanC(45, 23.5, 20)).toBeGreaterThan(seaLevelMeanC(45, 23.5, 14));
    expect(Math.abs(seasonalHalfSwingC(50, 0, 1))).toBe(0);
    expect(seasonalHalfSwingC(50, 23.5, 1)).toBeGreaterThan(seasonalHalfSwingC(50, 23.5, 0));
    expect(seasonalHalfSwingC(50, 45, 0.5)).toBeGreaterThan(seasonalHalfSwingC(50, 23.5, 0.5));
    expect(seasonalHalfSwingC(-50, 23.5, 1)).toBeLessThan(0);
    expect(dayLengthH(0, 23.5)).toBeCloseTo(12, 0);
    expect(dayLengthH(70, 23.5)).toBe(24);
    expect(dayLengthH(50, 23.5)).toBeGreaterThan(15.5);
    expect(dayLengthH(50, 23.5)).toBeLessThan(17);
    expect(growingMonths(-20, 18)).toBeLessThan(growingMonths(5, 22));
  });

  it('classifies like Köppen', () => {
    const k = (a: number, b: number, c: number, d: number) => KOPPEN_IDS[koppenOf(a, b, c, d, true)];
    expect(k(26, 27, 220, 200)).toBe('Af');
    expect(k(24, 28, 5, 200)).toBe('Aw');
    expect(k(15, 33, 1, 2)).toBe('BWh');
    expect(k(8, 22, 90, 5)).toBe('Cs');
    expect(k(4, 16, 90, 80)).toBe('Cf');
    expect(k(-20, 17, 30, 70)).toBe('Df');
    expect(k(-25, 6, 15, 30)).toBe('ET');
    expect(k(-40, -5, 5, 5)).toBe('EF');
    expect(BIOME_IDS[biomeOf(koppenOf(26, 27, 220, 200, true), 26, 27, 2600, 100, 0, 0)]).toBe('rainforest');
    expect(BIOME_IDS[biomeOf(koppenOf(-4, 8, 90, 80, true), -4, 8, 1000, 2600, 0, 0)]).toBe('alpine');
    expect(BIOME_IDS[biomeOf(koppenOf(4, 16, 90, 80, true), 4, 16, 1000, 50, 1, 0)]).toBe('swamp');
  });
});

describe('climate stage', () => {
  const a = buildWorld(spec({}));

  it('is deterministic and pinned (golden)', () => {
    const b = buildWorld(spec({}));
    expect(climateHash(a)).toBe(climateHash(b));
    // Changing the climate changes every saved world - do it on purpose and update this.
    expect(climateHash(a)).toBe(GOLDEN.climate);
  });

  it('puts rain at the equator and the deserts near 25 degrees', () => {
    const c = a.climate;
    const band = (lo: number, hi: number) => {
      let p = 0;
      let n = 0;
      for (let y = 0; y < c.h; y++) {
        const l = Math.abs(c.lat[y]);
        if (l < lo || l >= hi) continue;
        for (let x = 0; x < c.w; x++) {
          const i = y * c.w + x;
          p += c.pJan[i] + c.pJul[i];
          n++;
        }
      }
      return p / n;
    };
    expect(band(0, 8)).toBeGreaterThan(1.5 * band(20, 30));
    expect(band(45, 60)).toBeGreaterThan(1.5 * band(70, 90));
  });

  it('runs cold currents down subtropical west coasts and warm ones up east coasts', () => {
    const c = a.climate;
    // west coasts of land in the subtropics: the sea px just WEST of land
    let westSum = 0;
    let westN = 0;
    let eastSum = 0;
    let eastN = 0;
    for (let y = 0; y < c.h; y++) {
      const l = Math.abs(c.lat[y]);
      if (l < 15 || l > 35) continue;
      for (let x = 1; x < c.w - 1; x++) {
        const i = y * c.w + x;
        if (c.land[i]) continue;
        if (c.land[i + 1]) {
          westSum += c.sstAnom[i];
          westN++;
        }
        if (c.land[i - 1]) {
          eastSum += c.sstAnom[i];
          eastN++;
        }
      }
    }
    expect(westN).toBeGreaterThan(0);
    expect(eastN).toBeGreaterThan(0);
    expect(westSum / westN).toBeLessThan(0);
    expect(eastSum / eastN).toBeGreaterThan(0);
  });

  it('casts a rain shadow behind a range', () => {
    // a flat strip of land in the westerlies with a north-south range in the middle
    const W = 200;
    const H = 40;
    const h = new Float32Array(W * H).fill(-0.2);
    for (let y = 0; y < H; y++)
      for (let x = 20; x < 180; x++) {
        const d = Math.abs(x - 100);
        h[y * W + x] = 0.02 + (d < 6 ? 0.5 * (1 - d / 6) : 0);
      }
    const settings = normalizeWorldSettings({ ...WORLD_DEFAULTS, seed: 1, latNorth: 50, latSouth: 40 });
    const c = climateStage({ domain: meshDomain('flat', W / H), grid: { width: W, height: H, h }, sea: 0, settings, canvas: { width: W * 4, height: H * 4 } });
    const mean = (x0: number, x1: number) => {
      let s = 0;
      let n = 0;
      for (let y = 5; y < H - 5; y++)
        for (let x = x0; x < x1; x++) {
          s += c.pJan[y * W + x] + c.pJul[y * W + x];
          n++;
        }
      return s / n;
    };
    const windward = mean(80, 94);
    const lee = mean(106, 120);
    expect(windward).toBeGreaterThan(1.4 * lee);
  });

  it('has no seasons without tilt, and bigger tides with more moons', () => {
    const flat = buildWorld(spec({ tilt: 0 }));
    let maxSwing = 0;
    for (let i = 0; i < flat.climate.tJan.length; i++) maxSwing = Math.max(maxSwing, Math.abs(flat.climate.tJan[i] - flat.climate.tJul[i]));
    expect(maxSwing).toBeLessThan(0.01);
    const none = climateStage({ domain: a.model.domain, grid: a.grid, sea: a.sea, settings: { ...a.spec.settings, moons: 0 }, canvas: a.spec.canvas });
    const three = climateStage({ domain: a.model.domain, grid: a.grid, sea: a.sea, settings: { ...a.spec.settings, moons: 3 }, canvas: a.spec.canvas });
    let s0 = 0;
    let s3 = 0;
    for (let i = 0; i < none.tide.length; i++) {
      s0 += none.tide[i];
      s3 += three.tide[i];
    }
    expect(s3).toBeGreaterThan(2 * s0);
  });

  it('makes a colder world icier and a hotter one without sea ice', () => {
    const cold = buildWorld(spec({ temperature: 0 }));
    const hot = buildWorld(spec({ temperature: 28 }));
    expect(cold.climate.iceCapPct).toBeGreaterThan(a.climate.iceCapPct);
    expect(hot.climate.seaIceShare.permanentPct).toBeLessThan(a.climate.seaIceShare.permanentPct + 0.01);
  });

  it('paints weights that sum to 255 on land, and biome shares that add up', () => {
    const b = a.biomes;
    const n = b.w * b.h;
    for (let i = 0; i < n; i += 97) {
      let s = 0;
      for (let m = 0; m < BIOME_MATERIALS.length; m++) s += b.paint[m * n + i];
      expect(s === 0 || s === 255).toBe(true);
      if (b.biome[i] !== 255) expect(s).toBe(255);
    }
    const total = Object.values(b.biomeShare).reduce((x, y) => x + (y ?? 0), 0);
    expect(Math.abs(total - 100)).toBeLessThan(1.5);
    expect(Object.keys(b.biomeShare).length).toBeGreaterThan(5);
  });

  it('gives the same paint bytes however the tiles are split', () => {
    const inputs = buildTileInputs(a);
    const big: WorldMaskGrid = { gridW: 512, gridH: 256, tileSize: 256, tilesX: 2, tilesY: 1 };
    const small: WorldMaskGrid = { gridW: 512, gridH: 256, tileSize: 128, tilesX: 4, tilesY: 2 };
    const t = renderWorldTile(inputs, big, 1, 0);
    const parts = [renderWorldTile(inputs, small, 2, 0), renderWorldTile(inputs, small, 3, 0), renderWorldTile(inputs, small, 2, 1), renderWorldTile(inputs, small, 3, 1)];
    for (let m = 0; m < BIOME_MATERIALS.length; m++) {
      const whole = t.paint?.[m] ?? new Uint8Array(256 * 256);
      for (let k = 0; k < 4; k++) {
        const p = parts[k].paint?.[m] ?? new Uint8Array(128 * 128);
        const ox = (k % 2) * 128;
        const oy = (k >> 1) * 128;
        for (let y = 0; y < 128; y += 7) for (let x = 0; x < 128; x += 5) expect(p[y * 128 + x]).toBe(whole[(oy + y) * 256 + ox + x]);
      }
    }
  });

  it('keeps a record that survives normalising, and fields the probe can read', () => {
    const rec = worldRecord(a, {});
    const back = normalizeWorldgen(JSON.parse(JSON.stringify(rec)));
    expect(back?.climate).toEqual(rec.climate);
    expect(rec.climate?.tropicsLat).toBe(23.5);
    const f = buildClimateFields(a);
    // find a land px and probe it
    const i = f.biome.findIndex((v) => v !== 255);
    const x = ((i % f.w) + 0.5) * (f.canvas.width / f.w);
    const y = (Math.floor(i / f.w) + 0.5) * (f.canvas.height / f.h);
    const p = probeClimate(f, x, y);
    expect(p.land).toBe(true);
    expect(p.biome).not.toBeNull();
    expect(p.env.length).toBeGreaterThan(0);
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

describe('biome paint on the map', () => {
  it('paints the Biomes layer inside the Generate world step, and regenerates climate alone', async () => {
    const ed = await open();
    await applyWorld(ed, { seed: 5, landPct: 35 });
    const id = biomesLayerId(ed);
    expect(id).not.toBeNull();
    const layer = allLayers(ed.doc).find((l) => l.id === id)!;
    expect(layer.kind).toBe('texturePaint');
    expect(layer.params.materials).toEqual([...BIOME_MATERIALS]);
    expect(ed.rasterFor(id!).tileCount + ed.rasterFor(`${id}~m1`).tileCount).toBeGreaterThan(0);
    expect(ed.doc.worldgen?.climate?.biomes).toBeTruthy();
    const land = ed.rasterFor('land').checksum();
    const rivers = JSON.stringify(ed.doc.rivers ?? []);
    const out = await regenerateWorldStage(ed, 'climate');
    expect(out.applied).toBe(true);
    expect(ed.rasterFor('land').checksum()).toBe(land);
    expect(JSON.stringify(ed.doc.rivers ?? [])).toBe(rivers);
    expect(ed.history.snapshot().labels.slice(-2)).toEqual(['Generate world', 'Regenerate climate and biomes']);
    await ed.undo();
    await ed.undo();
    expect(biomesLayerId(ed)).toBeNull();
  }, 60000);

  it('leaves the paint off when asked', async () => {
    const ed = await open();
    await applyWorld(ed, { seed: 5, landPct: 35, paintBiomes: false });
    expect(biomesLayerId(ed)).toBeNull();
    expect(ed.doc.worldgen?.climate).toBeTruthy();
  }, 60000);
});
