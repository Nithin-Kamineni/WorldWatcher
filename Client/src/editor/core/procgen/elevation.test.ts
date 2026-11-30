import { describe, expect, it } from 'vitest';
import { chamferInland, generateElevation } from './elevation';
import { dabNext, DAB_RAISE_STEP, SparseMaskTiles } from '../../../engine/maskTiles';

function disc(w: number, h: number, r: number): Uint8Array {
  const m = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if ((x - w / 2) ** 2 + (y - h / 2) ** 2 < r * r) m[y * w + x] = 255;
  return m;
}

describe('elevation generator (AU5)', () => {
  it('chamfer distance: sea is 0, grows inland, the map edge counts as coast', () => {
    const w = 64;
    const land = new Uint8Array(w * w).fill(255);
    const d = chamferInland(land, w, w);
    expect(d[0]).toBe(3); // corner: one step from the edge
    expect(d[32 * w + 32]).toBeGreaterThan(d[4 * w + 32]);
    const island = chamferInland(disc(64, 64, 20), 64, 64);
    expect(island[0]).toBe(0);
    expect(island[32 * 64 + 32]).toBeGreaterThan(island[32 * 64 + 14]);
  });

  it('heights are 0 off land, rise inland, and are deterministic per seed', () => {
    const w = 256;
    const land = disc(w, w, 100);
    const a = generateElevation(land, w, w, 0.5, { seed: 3 });
    const b = generateElevation(land, w, w, 0.5, { seed: 3 });
    const c = generateElevation(land, w, w, 0.5, { seed: 4 });
    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
    expect(a[0]).toBe(0);
    let coast = 0;
    let inland = 0;
    for (let x = 30; x < 40; x++) coast += a[128 * w + x];
    for (let x = 120; x < 130; x++) inland += a[128 * w + x];
    expect(inland).toBeGreaterThan(coast);
    expect(Math.max(...a)).toBeGreaterThan(100);
  });
});

describe('raise / lower dabs accumulate (AU5)', () => {
  it('dabNext keeps add / erase as ceilings and steps raise / lower', () => {
    expect(dabNext('add', 200, 0.5)).toBe(200);
    expect(dabNext('add', 10, 0.5)).toBe(128);
    expect(dabNext('erase', 200, 0.5)).toBe(128);
    expect(dabNext('raise', 100, 1)).toBe(100 + DAB_RAISE_STEP);
    expect(dabNext('raise', 250, 1)).toBe(255);
    expect(dabNext('lower', 10, 1)).toBe(0);
  });

  it('two raise dabs on one spot build higher than one; lower on empty creates nothing', () => {
    const s = new SparseMaskTiles({ worldSize: 1024, scale: 0.5, tileSize: 512 });
    const dab = { x: 256, y: 256, radius: 64, hardness: 0.5, strength: 1, mode: 'raise' as const };
    s.stampDab(dab);
    const one = s.sample(256, 256);
    s.stampDab(dab);
    expect(s.sample(256, 256)).toBe(Math.min(255, one * 2));
    const e = new SparseMaskTiles({ worldSize: 1024, scale: 0.5, tileSize: 512 });
    e.stampDab({ ...dab, mode: 'lower' });
    expect(e.tileCount).toBe(0);
  });
});
