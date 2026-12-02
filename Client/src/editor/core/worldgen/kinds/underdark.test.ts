/** Plan 12 S13: the Underdark generator - golden, determinism, one connected network, sites on
 * floor, lakes inside chambers, mask tiles independent of the tile split. */
import { describe, expect, it } from 'vitest';
import { tileKey } from '../../../../engine/maskTiles';
import { buildUnderdark, normalizeUnderdark, underdarkFingerprint, underdarkMaskTile, underdarkPieces, underdarkSummary, underdarkTileKeys, UNDERDARK_DEFAULTS } from './underdark';

const INPUT = { width: 3000, height: 2000 };

describe('buildUnderdark', () => {
  it('golden', () => {
    const r = buildUnderdark(INPUT, { seed: 7 });
    expect(underdarkFingerprint(r)).toBe('ce23a1f7');
  });

  it('is deterministic and changes with the seed', () => {
    const a = buildUnderdark(INPUT, { seed: 3, caverns: 0.7 });
    const b = buildUnderdark(INPUT, { seed: 3, caverns: 0.7 });
    const c = buildUnderdark(INPUT, { seed: 4, caverns: 0.7 });
    expect(underdarkFingerprint(a)).toBe(underdarkFingerprint(b));
    expect(underdarkFingerprint(a)).not.toBe(underdarkFingerprint(c));
  });

  it('makes ONE connected network with sites on floor and lakes inside chambers', () => {
    for (const seed of [1, 2, 5, 9, 13, 21]) {
      for (const caverns of [0, 0.5, 1]) {
        const r = buildUnderdark({ width: 2000, height: 2000, gridW: 200 }, { seed, caverns, tunnels: seed % 2 ? 0.2 : 0.9, lakes: 1, fungus: 1, sites: 1 });
        expect(underdarkPieces(r), `seed ${seed} caverns ${caverns}`).toBe(1);
        expect(r.chambers.length).toBeGreaterThan(0);
        for (const s of r.sites) {
          expect(r.open[s.cell]).toBe(1);
          expect(s.why.length).toBeGreaterThan(10);
        }
        for (let i = 0; i < r.lake.length; i++) if (r.lake[i]) {
          expect(r.open[i]).toBe(1);
          expect(r.chamberOf[i]).toBeGreaterThanOrEqual(0);
          expect(r.chambers[r.chamberOf[i]].lake).toBe(true);
        }
        for (const f of r.forests) expect(f.outline.length).toBeGreaterThanOrEqual(6);
      }
    }
  });

  it('places the rule sites at full settings', () => {
    const r = buildUnderdark(INPUT, { seed: 11, sites: 1, lakes: 1, fungus: 1 });
    const kinds = new Set(r.sites.map((s) => s.kind));
    for (const k of ['drow-city', 'duergar-hold', 'surface-passage', 'sinkhole', 'beholder-lair'] as const) expect(kinds.has(k), k).toBe(true);
    if (r.lakes.length) expect(kinds.has('aboleth-lake')).toBe(true);
    if (r.forests.length) expect(kinds.has('myconid-colony')).toBe(true);
    expect(r.sites.filter((s) => s.gmOnly).every((s) => s.kind === 'beholder-lair' || s.kind === 'aboleth-lake')).toBe(true);
    // the drow city is in the largest deep chamber; names are unique
    expect(new Set(r.sites.map((s) => s.name)).size).toBe(r.sites.length);
    expect(underdarkSummary(r)).toMatch(/chamber/);
    // no sites, no lakes, no fungus
    const bare = buildUnderdark(INPUT, { seed: 11, sites: 0, lakes: 0, fungus: 0 });
    expect(bare.sites).toHaveLength(0);
    expect(bare.lakes).toHaveLength(0);
    expect(bare.forests).toHaveLength(0);
  });

  it('normalises settings', () => {
    expect(normalizeUnderdark({ caverns: 4, seed: -3, lakes: 'x' })).toEqual({ ...UNDERDARK_DEFAULTS, caverns: 1, seed: 0 });
  });

  it('mask tiles are the same whatever the tile size', () => {
    const r = buildUnderdark({ width: 1024, height: 768, gridW: 128 }, { seed: 2 });
    const big = { width: 1024, height: 768, scale: 0.25, tileSize: 256 };
    const small = { ...big, tileSize: 64 };
    const read = (g: typeof big, field: 'land' | 'lake') => {
      const W = Math.ceil(g.width * g.scale);
      const H = Math.ceil(g.height * g.scale);
      const out = new Uint8Array(W * H);
      for (const k of underdarkTileKeys(g)) {
        const t = underdarkMaskTile(r, field, g, k);
        if (!t) continue;
        const tx = k % 65536;
        const ty = Math.floor(k / 65536);
        for (let y = 0; y < g.tileSize; y++)
          for (let x = 0; x < g.tileSize; x++) {
            const mx = tx * g.tileSize + x;
            const my = ty * g.tileSize + y;
            if (mx < W && my < H) out[my * W + mx] = t[y * g.tileSize + x];
          }
      }
      return out;
    };
    expect(read(big, 'land')).toEqual(read(small, 'land'));
    expect(read(big, 'lake')).toEqual(read(small, 'lake'));
    const land = read(big, 'land');
    let on = 0;
    for (const v of land) if (v >= 128) on++;
    expect(on / land.length).toBeGreaterThan(0.05);
    expect(on / land.length).toBeLessThan(0.9);
    expect(tileKey(1, 0)).toBe(1);
  });
});
