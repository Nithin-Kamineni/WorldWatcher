/** Plan/10 GLB-S3: the raise / lower coast brush on the globe - the neighbourhood is stretched by
 * latitude, reads wrap across the seam and over a pole, and the dab is the spherical cap. The flat
 * coast goldens (regionOps.test.ts, maskTilesEllipse.test.ts) are untouched. */
import { describe, expect, it } from 'vitest';
import { SparseMaskTiles } from '../../../engine/maskTiles';
import { coastDab, coastDiscSpans, coastEllipseSpans, readRegionWrapped, slidingExtreme } from './regionOps';

const W = 2048;
const H = 1024;
const mk = () => new SparseMaskTiles({ width: W, height: H, scale: 0.5, tileSize: 128 });
const flatNoise = () => 0;
/** Row y (world px) at latitude `lat` degrees. */
const rowAt = (lat: number) => ((90 - lat) / 180) * H;

/** Land everywhere x (world px) is in [x0, x1) - x1 may pass W (it wraps) - rows [y0, y1). */
function band(t: SparseMaskTiles, x0: number, x1: number, y0: number, y1: number): void {
  const s = t.scale;
  for (let x = x0; x < x1; x += 1 / s) {
    const wx = ((x % W) + W) % W;
    const my0 = Math.floor(y0 * s);
    const h = Math.ceil(y1 * s) - my0;
    t.writeRegion(Math.floor(wx * s), my0, 1, h, new Uint8Array(h).fill(255), 'max');
  }
}

/** First mask column (world px) east of `from` that reads below 128 on row y. */
function edgeEast(t: SparseMaskTiles, from: number, y: number): number {
  for (let x = from; x < from + W; x += 2) if (t.sample(((x % W) + W) % W, y) < 128) return x;
  return Infinity;
}

describe('helpers', () => {
  it('stretched spans: stretch 1 is the disc; wider rows otherwise', () => {
    expect(coastEllipseSpans(2, 1)).toEqual(coastDiscSpans(2));
    expect(coastEllipseSpans(2, 2)).toEqual([2, 4, 4, 4, 2]);
  });

  it('slidingExtreme = the brute-force clipped window max / min', () => {
    const src = new Uint8Array(97).map((_, i) => (i * 73 + 11) % 251);
    for (const hw of [0, 1, 3, 7, 40, 120]) {
      for (const max of [true, false]) {
        const got = new Uint8Array(90);
        slidingExtreme(src, 5, 90, hw, max, got);
        for (let i = 0; i < 90; i++) {
          let m = src[5 + i];
          for (let j = Math.max(0, i - hw); j <= Math.min(89, i + hw); j++) m = max ? Math.max(m, src[5 + j]) : Math.min(m, src[5 + j]);
          expect(got[i], `hw ${hw} ${max} ${i}`).toBe(m);
        }
      }
    }
  });

  it('readRegionWrapped wraps x and mirrors rows over a pole', () => {
    const t = mk();
    t.writeRegion(0, 0, 1, 1, new Uint8Array([200]), 'set'); // mask (0, 0)
    t.writeRegion(t.maskWidth - 1, 5, 1, 1, new Uint8Array([90]), 'set');
    const r = readRegionWrapped(t, -2, 4, 4, 2); // columns -2..1, rows 4..5
    expect(r[1 * 4 + 1]).toBe(90); // column -1 = the last column
    const half = t.maskWidth / 2;
    const p = readRegionWrapped(t, half - 1, -1, 3, 1); // the row above the pole at x + 180°
    expect(p[1]).toBe(200);
  });
});

describe('coastDab on the globe (sphere)', () => {
  it('lower coast does not erode land that runs across the seam', () => {
    const t = mk();
    band(t, W - 300, W + 300, H / 2 - 200, H / 2 + 200);
    const before = t.sample(0, H / 2);
    expect(before).toBe(255);
    for (const shift of [0, W]) coastDab(t, { x: 4 + shift, y: H / 2, radius: 60, hardness: 0.5, strength: 1, roughness: 0, mode: 'lower', noise: flatNoise, sphere: true });
    // Solid land under the dab on both sides of the seam: nothing to move.
    for (const x of [0, 2, 30, W - 2, W - 30]) expect(t.sample(x, H / 2), String(x)).toBe(255);
  });

  it('at 60° north the coast moves as far on the sphere east as north (twice as far in image px)', () => {
    const t = mk();
    const y = rowAt(60);
    // A square of land (in image px) whose east edge and north edge the dabs push out.
    band(t, 600, 1000, y - 150, y + 150);
    const eastBefore = edgeEast(t, 800, y);
    for (let i = 0; i < 6; i++) coastDab(t, { x: 1000, y, radius: 70, hardness: 0.9, strength: 1, roughness: 0, mode: 'raise', noise: flatNoise, sphere: true });
    const eastAfter = edgeEast(t, 800, y);
    // North edge: scan up the column x = 800... the dab at (1000, y) doesn't reach it; use a
    // second store pushed north instead.
    const n = mk();
    band(n, 600, 1000, y - 150, y + 150);
    for (let i = 0; i < 6; i++) coastDab(n, { x: 800, y: y - 150, radius: 70, hardness: 0.9, strength: 1, roughness: 0, mode: 'raise', noise: flatNoise, sphere: true });
    let top = y - 150;
    while (n.sample(800, top - 2) >= 128) top -= 2;
    const east = eastAfter - eastBefore;
    const north = y - 150 - top;
    expect(east).toBeGreaterThan(0);
    expect(north).toBeGreaterThan(0);
    // cos 60° = 0.5: twice as many image px east as north (+- a mask px or two of rounding).
    expect(east / north).toBeGreaterThan(1.6);
    expect(east / north).toBeLessThan(2.6);
  });

  it('only writes inside the cap, and is deterministic', () => {
    const run = () => {
      const t = mk();
      band(t, 600, 1000, rowAt(70) - 80, rowAt(70) + 80);
      coastDab(t, { x: 1000, y: rowAt(70), radius: 50, hardness: 0.5, strength: 1, roughness: 0.6, mode: 'raise', noise: (x, y) => Math.sin(x * 0.07) * Math.cos(y * 0.05), sphere: true });
      return t;
    };
    const a = run();
    expect(run().checksum()).toBe(a.checksum());
    const ref = mk();
    band(ref, 600, 1000, rowAt(70) - 80, rowAt(70) + 80);
    expect(a.checksum()).not.toBe(ref.checksum());
    // Far outside the cap nothing changed.
    expect(a.sample(1300, rowAt(70))).toBe(0);
  });
});
