import { describe, expect, it } from 'vitest';
import { cloudShadowTile, fnv1a, periodicNoise, waterGlintTile } from './livingNoise';

const alphaAt = (t: Uint8ClampedArray, size: number, x: number, y: number): number => t[(y * size + x) * 4 + 3];

/** Mean |difference| of alpha between two columns (or rows). */
function lineDiff(t: Uint8ClampedArray, size: number, a: number, b: number, rows: boolean): number {
  let sum = 0;
  for (let k = 0; k < size; k++) {
    sum += rows ? Math.abs(alphaAt(t, size, k, a) - alphaAt(t, size, k, b)) : Math.abs(alphaAt(t, size, a, k) - alphaAt(t, size, b, k));
  }
  return sum / size;
}

/** Mean neighbour difference over interior columns / rows - what "no seam" is measured against. */
function interiorDiff(t: Uint8ClampedArray, size: number, rows: boolean): number {
  let sum = 0;
  for (let i = 0; i < size - 1; i++) sum += lineDiff(t, size, i, i + 1, rows);
  return sum / (size - 1);
}

describe('livingNoise', () => {
  it('periodic noise wraps at its period', () => {
    for (const [x, y] of [[0.3, 0.7], [2.5, 1.25], [3.9, 0.01]]) {
      expect(periodicNoise(x + 4, y, 4, 9)).toBeCloseTo(periodicNoise(x, y, 4, 9), 12);
      expect(periodicNoise(x, y - 4, 4, 9)).toBeCloseTo(periodicNoise(x, y, 4, 9), 12);
    }
  });

  it('is deterministic, and golden-hashed (changing a generator changes every map - on purpose)', () => {
    expect(fnv1a(cloudShadowTile(64, 1))).toBe(fnv1a(cloudShadowTile(64, 1)));
    expect(fnv1a(waterGlintTile(64, 2))).toBe(fnv1a(waterGlintTile(64, 2)));
    expect(fnv1a(cloudShadowTile(64, 1))).not.toBe(fnv1a(cloudShadowTile(64, 2)));
    expect(fnv1a(cloudShadowTile(64, 1))).toBe(3582160774);
    expect(fnv1a(waterGlintTile(64, 2))).toBe(3387004011);
  });

  it('tiles without a seam', () => {
    for (const [name, t, size] of [['cloud', cloudShadowTile(128, 3), 128], ['glint', waterGlintTile(128, 4), 128]] as const) {
      for (const rows of [false, true]) {
        const seam = lineDiff(t, size, size - 1, 0, rows);
        const interior = interiorDiff(t, size, rows);
        expect(seam, `${name} ${rows ? 'rows' : 'columns'}`).toBeLessThan(interior * 2.5 + 1);
      }
    }
  });

  it('clouds cover roughly a third of the tile, softly, and leave clear sky', () => {
    for (const seed of [1, 2, 3, 7, 42]) {
      const t = cloudShadowTile(256, seed);
      let shadow = 0;
      let clear = 0;
      let soft = 0;
      for (let i = 3; i < t.length; i += 4) {
        if (t[i] > 25) shadow++;
        if (t[i] === 0) clear++;
        if (t[i] > 0 && t[i] < 200) soft++;
        expect(t[i - 3] + t[i - 2] + t[i - 1]).toBe(0); // rgb black
      }
      const n = t.length / 4;
      expect(shadow / n).toBeGreaterThan(0.28);
      expect(shadow / n).toBeLessThan(0.45);
      expect(clear / n).toBeGreaterThan(0.4);
      expect(soft / n).toBeGreaterThan(0.2); // wide penumbras, not stencils
    }
  });

  it('glints are thin highlights over mostly quiet water', () => {
    const t = waterGlintTile(256, 5);
    let bright = 0;
    for (let i = 3; i < t.length; i += 4) if (t[i] > 128) bright++;
    expect(bright / (t.length / 4)).toBeLessThan(0.12);
    expect(bright).toBeGreaterThan(0);
    expect([t[0], t[1], t[2]]).toEqual([232, 243, 255]);
  });
});
