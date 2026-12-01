import { describe, expect, it } from 'vitest';
import { sampleDabTip, tipFromRgba, type DabTip } from '../../../engine/dabTip';
import { TIP_CONTOUR_LEVEL, tipContour, traceTip } from './tipContour';

/** A tip whose alpha is `fn(nx, ny)` over the unit square, as a `size`^2 mask. */
function tipOf(size: number, fn: (nx: number, ny: number) => number): DabTip {
  const alpha = new Float32Array(size * size);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const nx = (2 * (i + 0.5)) / size - 1;
      const ny = (2 * (j + 0.5)) / size - 1;
      alpha[j * size + i] = fn(nx, ny);
    }
  }
  return { size, alpha };
}

const radiusOf = (c: Float32Array) => {
  let min = Infinity;
  let max = 0;
  for (let i = 0; i < c.length; i += 2) {
    const r = Math.hypot(c[i], c[i + 1]);
    min = Math.min(min, r);
    max = Math.max(max, r);
  }
  return { min, max };
};

describe('custom brush tip contour (W14)', () => {
  it('a disc of half the tip traces a circle of that radius', () => {
    const c = traceTip(tipOf(64, (nx, ny) => (Math.hypot(nx, ny) <= 0.5 ? 1 : 0)), TIP_CONTOUR_LEVEL);
    expect(c.length).toBeGreaterThan(40);
    const { min, max } = radiusOf(c);
    expect(min).toBeGreaterThan(0.45);
    expect(max).toBeLessThan(0.56);
  });

  it('every point is on the 50 % level, and the contour closes (even segment pairs)', () => {
    const tip = tipOf(64, (nx, ny) => Math.max(0, 1 - Math.hypot(nx, ny) * 1.4));
    const c = traceTip(tip, TIP_CONTOUR_LEVEL);
    expect(c.length % 4).toBe(0);
    let worst = 0;
    for (let i = 0; i < c.length; i += 2) worst = Math.max(worst, Math.abs(sampleDabTip(tip, c[i], c[i + 1]) - TIP_CONTOUR_LEVEL));
    expect(worst).toBeLessThan(0.05);
  });

  it('a tip that fills its square closes on the dab\'s inscribed circle, as the dab does', () => {
    const c = traceTip(tipOf(32, () => 1), TIP_CONTOUR_LEVEL);
    const { min, max } = radiusOf(c);
    expect(min).toBeGreaterThan(0.93);
    expect(max).toBeLessThanOrEqual(1.01);
  });

  it('follows a shape that is not round - a vertical bar is two straight edges', () => {
    const c = traceTip(tipOf(64, (nx) => (Math.abs(nx) <= 0.25 ? 1 : 0)), TIP_CONTOUR_LEVEL);
    let left = 0;
    let right = 0;
    for (let i = 0; i < c.length; i += 2) {
      if (Math.abs(c[i] + 0.25) < 0.05) left++;
      else if (Math.abs(c[i] - 0.25) < 0.05) right++;
    }
    expect(left).toBeGreaterThan(20);
    expect(right).toBeGreaterThan(20);
  });

  it('an empty tip has no contour, and the cache returns the same array per tip', () => {
    expect(traceTip(tipOf(16, () => 0), TIP_CONTOUR_LEVEL)).toHaveLength(0);
    const rgba = new Uint8Array(8 * 8 * 4);
    for (let i = 0; i < 64; i++) {
      rgba[4 * i + 3] = 255;
    }
    const tip = tipFromRgba(rgba, 8, 8, 32);
    const a = tipContour(tip);
    expect(tipContour(tip)).toBe(a);
    expect(a.length).toBeGreaterThan(0);
  });
});
