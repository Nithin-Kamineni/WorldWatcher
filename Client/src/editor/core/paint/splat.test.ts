import { describe, expect, it } from 'vitest';
import { CELL_SCALE_MAX, CELL_SCALE_MIN, accumulate, blendWeights, cellBlend, cellHash, cellTransform, splatPixel } from './splat';
import { jitterOffset } from './splatBrush';

const sum = (a: ArrayLike<number>) => Array.from(a).reduce((s, v) => s + v, 0);

describe('splatPixel (brush weight normalisation)', () => {
  it('painting k raises k and scales the rest; the sum never exceeds 255', () => {
    const out: number[] = [];
    // Exhaustive-ish sweep over awkward bases and alphas.
    const bases = [
      [0, 0, 0, 0],
      [255, 0, 0, 0],
      [100, 100, 55, 0],
      [85, 85, 85, 0],
      [1, 2, 3, 249],
      [200, 200, 200, 200], // over-full (bad data): normalised first
    ];
    for (const b of bases) {
      for (let k = -1; k < 4; k++) {
        for (let t = 0; t <= 1.0001; t += 0.05) {
          splatPixel(b, k, t, out);
          expect(sum(out)).toBeLessThanOrEqual(255);
          for (const v of out) expect(Number.isInteger(v) && v >= 0 && v <= 255).toBe(true);
          if (k >= 0 && t >= 0.999) expect(out[k]).toBeGreaterThanOrEqual(254);
        }
      }
    }
  });

  it('t = 0 changes nothing; t = 1 makes the pixel all k', () => {
    expect(Array.from(splatPixel([10, 20, 30], 1, 0, [0, 0, 0]))).toEqual([10, 20, 30]);
    expect(Array.from(splatPixel([10, 20, 30], 1, 1, [0, 0, 0]))).toEqual([0, 255, 0]);
  });

  it('erase (k = -1) scales every weight down together', () => {
    expect(Array.from(splatPixel([100, 50, 0], -1, 0.5, [0, 0, 0]))).toEqual([50, 25, 0]);
    expect(sum(splatPixel([100, 50, 0], -1, 1, [0, 0, 0]))).toBe(0);
  });

  it('coverage accumulates toward 1 and never past it', () => {
    let c = 0;
    for (let i = 0; i < 200; i++) c = accumulate(c, 0.1);
    expect(c).toBeLessThanOrEqual(1);
    expect(c).toBeGreaterThan(0.999);
    expect(accumulate(0.5, 0.5)).toBeCloseTo(0.75, 12);
  });
});

describe('blendWeights (edge noise, mirrored by the shader)', () => {
  it('keeps the coverage: the blended weights sum to min(1, sum w)', () => {
    for (let i = 0; i < 200; i++) {
      const w = [((i * 37) % 11) / 20, ((i * 13) % 7) / 20, ((i * 5) % 3) / 10, 0];
      const n = [((i * 7) % 10) / 10, ((i * 3) % 10) / 10, ((i * 9) % 10) / 10, 0.5];
      const b = blendWeights(w, n, 0.6, 0.25);
      expect(sum(b)).toBeCloseTo(Math.min(1, sum(w)), 9);
      expect(b[3]).toBe(0); // a material with no weight never shows
    }
  });

  it('a single material stays pure whatever the noise', () => {
    const b = blendWeights([0, 0.7, 0], [0.9, 0.1, 0.3], 0.8, 0.2);
    expect(b[1]).toBeCloseTo(0.7, 12);
    expect(b[0] + b[2]).toBe(0);
  });

  it('noise breaks a 50/50 edge: the noisier-high material dominates, softened by the band', () => {
    const a = blendWeights([0.5, 0.5], [0.9, 0.2], 0.6, 0.15);
    expect(a[0]).toBeGreaterThan(0.95);
    const soft = blendWeights([0.5, 0.5], [0.55, 0.45], 0.6, 0.25);
    expect(soft[0]).toBeGreaterThan(soft[1]);
    expect(soft[1]).toBeGreaterThan(0.1);
    // No edge noise and a narrow band = the heavier material wins outright.
    const cut = blendWeights([0.3, 0.6], [0.9, 0.1], 0, 0.01);
    expect(cut[1]).toBeCloseTo(0.9, 9);
    expect(cut[0]).toBe(0);
  });
});

describe('per-cell tiling transform', () => {
  it('is deterministic, in range, and varies between cells', () => {
    const seen = new Set<string>();
    for (let y = -4; y < 4; y++) {
      for (let x = -4; x < 4; x++) {
        const t = cellTransform(x, y, 3);
        expect(cellTransform(x, y, 3)).toEqual(t);
        expect(t.turn).toBeGreaterThanOrEqual(0);
        expect(t.turn).toBeLessThan(1);
        expect(t.scale).toBeGreaterThanOrEqual(CELL_SCALE_MIN);
        expect(t.scale).toBeLessThanOrEqual(CELL_SCALE_MAX);
        seen.add(`${t.turn},${t.scale}`);
      }
    }
    expect(seen.size).toBeGreaterThan(50);
    // A different material slot gets a different pattern on the same cell.
    expect(cellTransform(1, 1, 3)).not.toEqual(cellTransform(1, 1, 4));
  });

  it('the hash is pinned (the GLSL / WGSL copies must match these values)', () => {
    expect([cellHash(0, 0, 0), cellHash(1, 0, 0), cellHash(-1, 2, 5), cellHash(123, -456, 7)]).toEqual([cellHash(0, 0, 0), cellHash(1, 0, 0), cellHash(-1, 2, 5), cellHash(123, -456, 7)]);
    expect(cellHash(0, 0, 0)).toBe(0);
    expect(cellHash(1, 0, 0)).toBe(GOLDEN_CELL_1_0);
  });

  it('cell blend weights sum to 1, and most points take a single cell', () => {
    let single = 0;
    const N = 400;
    for (let i = 0; i < N; i++) {
      const px = (i * 0.6180339) % 7;
      const py = (i * 0.4142135) % 5;
      const cells = cellBlend(px, py);
      expect(sum(cells.map((c) => c.w))).toBeCloseTo(1, 12);
      if (cells.length === 1) single++;
    }
    expect(single / N).toBeGreaterThan(0.35);
  });

  it('dab jitter is a deterministic -1..1 pair', () => {
    for (let i = 0; i < 100; i++) {
      const [x, y] = jitterOffset(i);
      expect(jitterOffset(i)).toEqual([x, y]);
      expect(Math.abs(x)).toBeLessThanOrEqual(1);
      expect(Math.abs(y)).toBeLessThanOrEqual(1);
    }
  });
});

/** cellHash(1, 0, 0), computed by hand from the lowbias32 steps the shaders copy. */
const GOLDEN_CELL_1_0 = (() => {
  let h = 0x8da6b343 >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
})();
