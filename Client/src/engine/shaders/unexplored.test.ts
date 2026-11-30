import { describe, expect, it } from 'vitest';
import { UNEXPLORED_GL_FRAGMENT, UNEXPLORED_WGSL, ueFbmWrappedRef } from './unexplored';

/** Plan/10 GLB-S3: on a globe map the blackout's fbm is periodic in x - every octave scaled so one
 * map width moves its lattice by a whole vector, hashed periodically along it - instead of being
 * cross-faded with its value one period over near the seam (which averaged two independent noises
 * there and so cut their contrast by up to ~30%). `ueFbmWrappedRef` mirrors the shaders' maths. */

function std(v: number[]): number {
  const m = v.reduce((s, x) => s + x, 0) / v.length;
  return Math.sqrt(v.reduce((s, x) => s + (x - m) * (x - m), 0) / v.length);
}

describe('unexplored fbm on a globe map', () => {
  const cases: Array<[number, number]> = [
    [4096, 120],
    [4096, 300],
    [8192, 900],
    [8192, 380],
    [2048, 700],
  ];

  it('is periodic: f(x + W, y) = f(x, y), including right at the seam', () => {
    for (const [W, cell] of cases) {
      for (let i = 0; i < 400; i++) {
        // A deterministic spread of points (x across the whole map, the seam included).
        const x = ((i * 7919) % 1000) * (W / 1000) + (i % 3) * 0.37;
        const y = ((i * 104729) % 977) * 2.1;
        const a = ueFbmWrappedRef(x, y, cell, 3.1, 7.7, W);
        const b = ueFbmWrappedRef(x + W, y, cell, 3.1, 7.7, W);
        expect(Math.abs(a - b), `W ${W} cell ${cell} at (${x}, ${y})`).toBeLessThan(1e-6);
      }
      // The two sides of the seam are neighbours.
      for (let y = 0; y < 2048; y += 37) expect(Math.abs(ueFbmWrappedRef(0.25, y, cell, 0, 0, W) - ueFbmWrappedRef(W - 0.25, y, cell, 0, 0, W))).toBeLessThan(0.02);
    }
  });

  it('has the same contrast next to the seam as anywhere else', () => {
    for (const [W, cell] of cases) {
      const strip = (x0: number) => {
        const v: number[] = [];
        for (let y = 0; y < 3 * W; y += cell / 6) for (let x = x0; x < x0 + cell; x += cell / 6) v.push(ueFbmWrappedRef(x, y, cell, 0, 0, W));
        return std(v);
      };
      // A strip straddling the seam vs strips elsewhere across the map.
      const seam = strip(W - cell / 2);
      const inner = [0.2, 0.35, 0.5, 0.65, 0.8].map((f) => strip(Math.round(f * W)));
      const meanInner = inner.reduce((s, v) => s + v, 0) / inner.length;
      expect(seam / meanInner, `W ${W} cell ${cell}`).toBeGreaterThan(0.8);
      expect(seam / meanInner, `W ${W} cell ${cell}`).toBeLessThan(1.25);
    }
  });

  it('keeps the flat path and drops the cross-fade from both shaders', () => {
    for (const src of [UNEXPLORED_GL_FRAGMENT, UNEXPLORED_WGSL]) {
      expect(src).toContain('ueNoiseV');
      expect(src).not.toContain('band');
      expect(src).toMatch(/if \(W <= 0\.0\) (\{ )?return ueFbm\(w \/ cell \+ off\);/);
    }
    expect(UNEXPLORED_GL_FRAGMENT.startsWith('#version 300 es')).toBe(true);
  });
});
