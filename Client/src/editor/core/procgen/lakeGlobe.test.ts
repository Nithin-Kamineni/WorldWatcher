/** Plan/10 GLB-S3: lakes on a globe map - seam copies rasterised at their own pixel centres (exact
 * on odd widths, where a period isn't a whole number of mask px), and the latitude stretch the
 * lake tool uses on the globe. Flat goldens stay in lake.test.ts. */
import { describe, expect, it } from 'vitest';
import { SparseMaskTiles } from '../../../engine/maskTiles';
import { lakeJob } from './applyLake';
import { hashLakeRegion, lakeBounds, lakeCopyShifts, lakeOutline, lakeRegion, normalizeLakeParams, type LakeRegion } from './lake';

/** Mass-weighted mean x of a region, world px (where the lake "is"). */
function centroidX(r: LakeRegion, scale: number): number {
  let m = 0;
  let mx = 0;
  for (let j = 0; j < r.h; j++)
    for (let i = 0; i < r.w; i++) {
      const v = r.data[j * r.w + i];
      m += v;
      mx += v * ((r.mx + i + 0.5) / scale);
    }
  return mx / m;
}

describe('lake seam copies (GLB-S3)', () => {
  it('a copy is the lake moved by exactly W, even when W x scale is not whole (odd widths)', () => {
    const p = normalizeLakeParams({ x: 30, y: 400, size: 260, roughness: 0.6, detail: 0.5, seed: 21 });
    for (const [W, scale] of [
      [2049, 0.5],
      [2047, 0.25],
      [2048, 0.5],
    ] as const) {
      expect(lakeCopyShifts(p, W)).toEqual([W]);
      const orig = lakeRegion(p, scale);
      const copy = lakeRegion(p, scale, W);
      // The copy's shore sits W to the right of the original's to well under a mask px.
      expect(Math.abs(centroidX(copy, scale) - centroidX(orig, scale) - W), `${W} @ ${scale}`).toBeLessThan(0.05 / scale);
      // The old way - the original's bytes moved by a rounded period - was up to half a mask px off.
      const old = { ...orig, mx: orig.mx + Math.round(W * scale) };
      const err = Math.abs(centroidX(old, scale) - centroidX(orig, scale) - W);
      if ((W * scale) % 1 !== 0) expect(err).toBeGreaterThan(0.2 / scale);
      else expect(err).toBeLessThan(1e-6);
    }
  });

  it('shift 0 is the plain lake, byte for byte; a whole-px period gives the same bytes moved', () => {
    const p = normalizeLakeParams({ x: 2030, y: 600, size: 300, roughness: 0.7, detail: 0.6, seed: 5 });
    expect(hashLakeRegion(lakeRegion(p, 0.5, 0))).toBe(hashLakeRegion(lakeRegion(p, 0.5)));
    const a = lakeRegion(p, 0.5);
    const b = lakeRegion(p, 0.5, -2048);
    expect(b.mx).toBe(a.mx - 1024);
    expect(Array.from(b.data)).toEqual(Array.from(a.data));
  });

  it('lakeJob writes both edges of an odd-width globe map', () => {
    const W = 2049;
    const geometry = { width: W, height: 1024, scale: 0.5, tileSize: 256 };
    const p = normalizeLakeParams({ x: 5, y: 500, size: 200, roughness: 0.3, detail: 0.3, seed: 3 });
    const out = lakeJob({ params: p, geometry, tiles: [], wrapX: true });
    const s = new SparseMaskTiles(geometry);
    for (const [k, t] of out.tiles) if (t) s.putTile(k, t);
    expect(s.sample(5, 500)).toBe(255);
    expect(s.sample(W - 40, 500)).toBe(255);
    expect(s.sample(W / 2, 500)).toBe(0);
  });
});

describe('stretched lakes (the globe)', () => {
  it('stretch 1 is omitted (flat goldens); stretch is clamped at 85°', () => {
    expect(normalizeLakeParams({ x: 1, y: 2, stretchX: 1 })).not.toHaveProperty('stretchX');
    expect(normalizeLakeParams({ x: 1, y: 2, stretchX: 2 }).stretchX).toBe(2);
    expect(normalizeLakeParams({ x: 1, y: 2, stretchX: 1000 }).stretchX).toBeCloseTo(1 / Math.cos((85 * Math.PI) / 180), 9);
  });

  it('a stretched lake is the round one widened east-west: x2 wide, same height', () => {
    const base = { x: 1000, y: 400, size: 200, roughness: 0, detail: 0, seed: 4 };
    const round = lakeRegion(normalizeLakeParams(base), 0.5);
    const wide = lakeRegion(normalizeLakeParams({ ...base, stretchX: 2 }), 0.5);
    const extent = (r: LakeRegion, row: number) => {
      let n = 0;
      for (let i = 0; i < r.w; i++) if (r.data[row * r.w + i] >= 128) n++;
      return n;
    };
    const mid = (r: LakeRegion) => Math.floor(r.h / 2);
    expect(wide.h).toBe(round.h);
    expect(extent(wide, mid(wide)) / extent(round, mid(round))).toBeGreaterThan(1.95);
    expect(extent(wide, mid(wide)) / extent(round, mid(round))).toBeLessThan(2.05);
    expect(lakeBounds(normalizeLakeParams({ ...base, stretchX: 2 }), 0.5).w).toBeGreaterThan(round.w * 1.8);
    // The preview outline follows the same shape.
    const pts = lakeOutline(normalizeLakeParams({ ...base, stretchX: 2 }), 32);
    const xs = pts.map((q) => q.x);
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(390);
  });

  it('a stretched lake near the seam is copied across it, continuous', () => {
    const W = 2048;
    const p = normalizeLakeParams({ x: 60, y: 100, size: 160, roughness: 0.5, detail: 0.5, seed: 8, stretchX: 3 });
    expect(lakeCopyShifts(p, W)).toEqual([W]);
    const geometry = { width: W, height: 1024, scale: 0.5, tileSize: 256 };
    const s = new SparseMaskTiles(geometry);
    for (const [k, t] of lakeJob({ params: p, geometry, tiles: [], wrapX: true }).tiles) if (t) s.putTile(k, t);
    // The left lobe and the right lobe meet at the seam with the same values.
    let rows = 0;
    for (let y = 40; y < 160; y += 2) {
      const l = s.sample(0.5, y);
      const r = s.sample(W - 1.5, y);
      if (l < 128 && r < 128) continue;
      rows++;
      expect(Math.abs(l - r), String(y)).toBeLessThan(48);
    }
    expect(rows).toBeGreaterThan(10);
  });
});
