import { describe, expect, it } from 'vitest';
import { SparseMaskTiles } from '../../../engine/maskTiles';
import { lakeJob } from './applyLake';
import { EDGE_RAMP_WORLD, hashLakeRegion, lakeBounds, lakeOutline, lakeRegion, nextLakeSeed, normalizeLakeParams, type LakeParams } from './lake';

const base = (o: Partial<LakeParams> = {}): LakeParams => ({ x: 1000, y: 800, size: 384, roughness: 0.5, detail: 0.5, seed: 7, ...o });

describe('lake generator', () => {
  it('is bit-for-bit stable: pinned golden hashes (a change to the output must fail here)', () => {
    const got: Record<string, string> = {
      default: hashLakeRegion(lakeRegion(base(), 0.5)),
      smooth: hashLakeRegion(lakeRegion(base({ roughness: 0 }), 0.5)),
      rough: hashLakeRegion(lakeRegion(base({ roughness: 1, detail: 1 }), 0.5)),
      big: hashLakeRegion(lakeRegion(base({ size: 1500, seed: 4242 }), 0.5)),
      fullScale: hashLakeRegion(lakeRegion(base({ size: 200, seed: 3 }), 1)),
    };
    expect(got).toEqual(GOLDEN);
  });

  it('is deterministic and depends on seed and position', () => {
    const a = lakeRegion(base(), 0.5);
    expect(hashLakeRegion(lakeRegion(base(), 0.5))).toBe(hashLakeRegion(a));
    expect(hashLakeRegion(lakeRegion(base({ seed: 8 }), 0.5))).not.toBe(hashLakeRegion(a));
    // Same shape parameters elsewhere: noise is in world space, so a different lake.
    const moved = lakeRegion(base({ x: 3000 }), 0.5);
    expect(moved.w * moved.h).toBe(a.w * a.h);
    expect(moved.data.every((v, i) => v === a.data[i])).toBe(false);
  });

  it('is a soft-edged blob: full water at the centre, nothing outside its bounds, a ramp at the shore', () => {
    const p = base({ roughness: 0 });
    const r = lakeRegion(p, 0.5);
    const at = (wx: number, wy: number) => r.data[(Math.floor(wy * 0.5) - r.my) * r.w + (Math.floor(wx * 0.5) - r.mx)];
    expect(at(1000, 800)).toBe(255);
    // A disc of radius 192: the 0.5 contour sits on it, the ramp spans EDGE_RAMP_WORLD.
    expect(at(1000 + 192, 800)).toBeGreaterThan(100);
    expect(at(1000 + 192, 800)).toBeLessThan(155);
    expect(at(1000 + 192 + EDGE_RAMP_WORLD, 800)).toBe(0);
    // Border of the region is all zero (the bounds are conservative).
    for (let i = 0; i < r.w; i++) {
      expect(r.data[i]).toBe(0);
      expect(r.data[(r.h - 1) * r.w + i]).toBe(0);
    }
  });

  it('roughness moves the shore; the outline polygon tracks the raster', () => {
    const p = base({ roughness: 1, detail: 1 });
    const r = lakeRegion(p, 0.5);
    const pts = lakeOutline(p, 64);
    expect(pts).toHaveLength(64);
    const radii = pts.map((q) => Math.hypot(q.x - p.x, q.y - p.y));
    expect(Math.max(...radii) - Math.min(...radii)).toBeGreaterThan(30);
    // Each outline point is on the 0.5 contour of the raster (within a couple of mask px).
    let off = 0;
    for (const q of pts) {
      const v = r.data[(Math.floor(q.y * 0.5) - r.my) * r.w + (Math.floor(q.x * 0.5) - r.mx)];
      if (Math.abs(v - 127.5) > 100) off++;
    }
    expect(off).toBeLessThanOrEqual(2);
  });

  it('clamps params and advances seeds deterministically', () => {
    expect(normalizeLakeParams({ x: 1, y: 2, size: 1e9, roughness: -3, detail: 9, seed: -1 })).toEqual({ x: 1, y: 2, size: 4096, roughness: 0, detail: 1, seed: 4294967295 });
    expect(nextLakeSeed(1)).toBe(nextLakeSeed(1));
    expect(nextLakeSeed(1)).not.toBe(1);
    expect(nextLakeSeed(1)).toBeLessThan(10000);
  });

  it('lakeJob (the worker path) writes exactly what a direct writeRegion does, over existing water', () => {
    const geo = { width: 4096, height: 2048, scale: 0.5, tileSize: 512 };
    const p = base({ x: 1024, y: 1024, size: 900 }); // straddles four tiles
    const direct = new SparseMaskTiles(geo);
    direct.stampDab({ x: 900, y: 1000, radius: 200, hardness: 0.5, mode: 'add', strength: 1 });
    const viaJob = new SparseMaskTiles(geo);
    for (const [k, t] of direct.entries()) viaJob.putTile(k, t.slice());
    const r = lakeRegion(p, 0.5);
    direct.writeRegion(r.mx, r.my, r.w, r.h, r.data, 'max');
    const b = lakeBounds(p, 0.5);
    const tiles = viaJob.keysInRect(b.mx, b.my, b.w, b.h).flatMap((k) => (viaJob.getTileByKey(k) ? [[k, viaJob.getTileByKey(k)!.slice()] as [number, Uint8Array]] : []));
    const out = lakeJob({ params: p, geometry: geo, tiles });
    for (const [k, t] of out.tiles) viaJob.replaceTile(k, t);
    expect(viaJob.checksum()).toBe(direct.checksum());
    expect(viaJob.tileCount).toBe(direct.tileCount);
  });
});

/** Golden output hashes. If a deliberate generator change moves them, update these AND say so:
 * every saved seed's lake would change shape. */
const GOLDEN: Record<string, string> = {
  default: 'a90b783a',
  smooth: 'b8839fb5',
  rough: 'e9318e24',
  big: '13dc1bd1',
  fullScale: 'a2a551a1',
};
