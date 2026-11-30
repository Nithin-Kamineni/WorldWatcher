import { describe, expect, it } from 'vitest';
import { generateProp, getPropDef, PROP_DEFS, PROP_SIZE, propCacheKey } from './index';
import { bytesHash, cosT, sinT } from './math';
import { blur, fillPolygon, newMask } from './raster';

/** Seed 1, default params, 512². Changing a generator changes every map that placed its props:
 * do it on purpose, bump PROPS_VERSION and update these. */
const GOLDEN: Record<string, string> = {
  'rock-cluster': 'bbd7ddd9',
  rubble: '6ad43edb',
  cracks: '426650c2',
  puddle: 'ae97cfba',
  blood: '5e0b8a5b',
  'tree-broadleaf': 'db120f0f',
  'tree-conifer': '15a3baf9',
  'tree-dead': '31af355a',
  'tree-palm': '11634e99',
  bush: '566b9d81',
  'leaf-litter': 'b17b3789',
  mushrooms: '291ab778',
  bones: '9d8b4066',
  'ink-volcano': '8bf8ab08',
  'ink-mesa': 'f425b4a1',
  'ink-canyon': '76fda4fc',
  'ink-glacier': '3c16720e',
  'ink-dunes': '62a87111',
  'ink-swamp': 'b0c4c680',
  'ink-jungle': '8fd300db',
};

function alphaFraction(rgba: Uint8ClampedArray): { any: number; opaque: number } {
  let any = 0;
  let opaque = 0;
  const n = rgba.length / 4;
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i] > 8) any++;
    if (rgba[i] > 247) opaque++;
  }
  return { any: any / n, opaque: opaque / n };
}

describe('procedural props', () => {
  it('has a golden for every generator and unique ids', () => {
    expect(new Set(PROP_DEFS.map((d) => d.id)).size).toBe(PROP_DEFS.length);
    expect(Object.keys(GOLDEN).sort()).toEqual(PROP_DEFS.map((d) => d.id).sort());
  });

  for (const def of PROP_DEFS) {
    describe(def.id, () => {
      it('matches its golden hash, inside a loose time budget', () => {
        const t = performance.now();
        const img = generateProp(def.id, 1);
        const ms = performance.now() - t;
        expect(img.width).toBe(PROP_SIZE);
        expect(img.height).toBe(PROP_SIZE);
        expect(img.rgba.length).toBe(PROP_SIZE * PROP_SIZE * 4);
        expect(bytesHash(img.rgba)).toBe(GOLDEN[def.id]);
        expect(ms).toBeLessThan(2000); // target is < 30-60 ms warm; this only catches blow-ups
      });

      it('is deterministic per (seed, params) and varies with the seed', () => {
        const a = generateProp(def.id, 7, { size: 256 });
        const b = generateProp(def.id, 7, { size: 256 });
        const c = generateProp(def.id, 8, { size: 256 });
        expect(bytesHash(a.rgba)).toBe(bytesHash(b.rgba));
        expect(bytesHash(a.rgba)).not.toBe(bytesHash(c.rgba));
      });

      it('draws something, never the whole square, and keeps its anchor in range', () => {
        for (const seed of [1, 2, 3]) {
          const img = generateProp(def.id, seed, { size: 256 });
          const { any, opaque } = alphaFraction(img.rgba);
          expect(any).toBeGreaterThan(0.005);
          expect(opaque).toBeLessThan(0.9);
          // nothing touches the border (the stamp is not clipped)
          const S = img.width;
          let edge = 0;
          for (let i = 0; i < S; i++) edge = Math.max(edge, img.rgba[i * 4 + 3], img.rgba[((S - 1) * S + i) * 4 + 3], img.rgba[(i * S) * 4 + 3], img.rgba[(i * S + S - 1) * 4 + 3]);
          expect(edge).toBeLessThan(64);
          expect(img.anchorX).toBeGreaterThanOrEqual(0);
          expect(img.anchorX).toBeLessThanOrEqual(1);
          expect(img.anchorY).toBeGreaterThanOrEqual(0);
          expect(img.anchorY).toBeLessThanOrEqual(1);
          expect([img.anchorX, img.anchorY]).toEqual(def.anchor);
        }
      });
    });
  }

  it('palette params change painted output; ink props stay black ink on white', () => {
    const a = generateProp('rock-cluster', 3, { size: 128 });
    const b = generateProp('rock-cluster', 3, { size: 128, palette: { base: '#7a5a40' } });
    expect(bytesHash(a.rgba)).not.toBe(bytesHash(b.rgba));
    const ink = generateProp('ink-volcano', 3, { size: 256 });
    for (let i = 0; i < ink.rgba.length; i += 4) {
      if (ink.rgba[i + 3] < 16) continue;
      // greyscale only: the recolour / sample_color path tints it
      expect(Math.abs(ink.rgba[i] - ink.rgba[i + 1])).toBeLessThanOrEqual(3);
      expect(Math.abs(ink.rgba[i + 1] - ink.rgba[i + 2])).toBeLessThanOrEqual(3);
    }
  });

  it('cache keys are stable under param key order and change with params', () => {
    expect(propCacheKey('bush', 4, { a: 1, b: 2 })).toBe(propCacheKey('bush', 4, { b: 2, a: 1 }));
    expect(propCacheKey('bush', 4)).toBe('bush.4');
    expect(propCacheKey('bush', 4, { a: 1 })).not.toBe(propCacheKey('bush', 4, { a: 2 }));
    expect(getPropDef('nope')).toBeUndefined();
    expect(() => generateProp('nope', 1)).toThrow();
  });
});

describe('props maths and raster', () => {
  it('polynomial trig matches Math.sin / cos closely (it replaces them)', () => {
    for (let t = -1; t <= 1; t += 0.013) {
      expect(Math.abs(sinT(t) - Math.sin(t * 2 * Math.PI))).toBeLessThan(1e-6);
      expect(Math.abs(cosT(t) - Math.cos(t * 2 * Math.PI))).toBeLessThan(1e-6);
    }
  });

  it('fills a polygon with exact area and AA edges; non-zero winding', () => {
    const S = 64;
    const m = newMask(S);
    fillPolygon(S, [10.5, 10, 50.25, 10, 50.25, 40, 10.5, 40], (x, y, c) => (m[y * S + x] += c));
    let sum = 0;
    for (const v of m) sum += v;
    expect(sum).toBeCloseTo(39.75 * 30, 1);
    // a self-overlapping outline (a loop drawn twice around) is solid, not punched out
    const m2 = newMask(S);
    fillPolygon(S, [10, 10, 50, 10, 50, 50, 10, 50, 10, 10, 50, 10, 50, 50, 10, 50], (x, y, c) => (m2[y * S + x] = c));
    expect(m2[30 * S + 30]).toBe(1);
  });

  it('box blur preserves the mean and handles non-square images', () => {
    const w = 40;
    const h = 24;
    const a = new Float32Array(w * h);
    for (let i = 0; i < a.length; i++) a[i] = (i * 7919) % 13;
    const b = blur(a, w, 3, 2, h);
    expect(b.length).toBe(a.length);
    const mean = (x: Float32Array) => x.reduce((s, v) => s + v, 0) / x.length;
    expect(Math.abs(mean(a) - mean(b))).toBeLessThan(0.5);
  });
});
