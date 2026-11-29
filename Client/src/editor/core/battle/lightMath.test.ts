import { describe, expect, it } from 'vitest';
import { LightPolygonCache, starOrder, ambientMultiply, anyFlicker, fanGeometry, flickerValue, hash32, lightFalloff, lightMapScale, lightPolygon, lightSeed } from './lightMath';
import { computeVisibilityPolygon, type VisibilitySegment } from '../../../utils/visibility';

describe('lightFalloff', () => {
  it('is ~1 inside bright, ~0.5 in the dim ring, 0 beyond dim', () => {
    expect(lightFalloff(0, 100, 200)).toBeCloseTo(1, 5);
    expect(lightFalloff(50, 100, 200)).toBeGreaterThan(0.9);
    expect(lightFalloff(150, 100, 200)).toBeGreaterThan(0.38);
    expect(lightFalloff(150, 100, 200)).toBeLessThan(0.5);
    expect(lightFalloff(200, 100, 200)).toBe(0);
    expect(lightFalloff(500, 100, 200)).toBe(0);
  });

  it('falls monotonically (no rings, no bumps)', () => {
    let prev = Infinity;
    for (let d = 0; d <= 220; d += 0.5) {
      const v = lightFalloff(d, 100, 200);
      expect(v).toBeLessThanOrEqual(prev + 1e-12);
      prev = v;
    }
  });

  it('a dim-only light is half bright; zero radii give nothing', () => {
    expect(lightFalloff(0, 0, 100)).toBeCloseTo(0.5, 5);
    expect(lightFalloff(0, 0, 0)).toBe(0);
  });
});

describe('flickerValue', () => {
  it('steady lights are 1; flicker stays in range and is deterministic', () => {
    expect(flickerValue('none', 1234, 1)).toBe(1);
    expect(flickerValue(undefined, 1234, 1)).toBe(1);
    for (let t = 0; t < 5000; t += 37) {
      const a = flickerValue('torch', t, 99);
      expect(a).toBeGreaterThanOrEqual(0.72);
      expect(a).toBeLessThanOrEqual(1);
      expect(flickerValue('torch', t, 99)).toBe(a);
      const p = flickerValue('pulse', t, 99);
      expect(p).toBeGreaterThanOrEqual(0.7);
      expect(p).toBeLessThanOrEqual(1);
    }
  });

  it('golden: integer-hash noise, identical on every machine', () => {
    const seed = lightSeed('q-torch-1');
    const samples = [0, 100, 333, 1000, 2500].map((t) => Math.round(flickerValue('torch', t, seed) * 1e6));
    const pulse = [0, 600, 1200, 1800].map((t) => Math.round(flickerValue('pulse', t, seed) * 1e6));
    expect({ seed, hash: hash32(12345), samples, pulse }).toMatchInlineSnapshot(`
      {
        "hash": 2435775735,
        "pulse": [
          999249,
          863110,
          700751,
          836890,
        ],
        "samples": [
          787405,
          847028,
          848121,
          781581,
          884465,
        ],
        "seed": 2570987965,
      }
    `);
  });

  it('two lights do not flicker in step', () => {
    const a = lightSeed('qa');
    const b = lightSeed('qb');
    let diff = 0;
    for (let t = 0; t < 2000; t += 50) diff += Math.abs(flickerValue('torch', t, a) - flickerValue('torch', t, b));
    expect(diff).toBeGreaterThan(0.2);
  });

  it('anyFlicker', () => {
    expect(anyFlicker([{ flicker: 'none' }, {}])).toBe(false);
    expect(anyFlicker([{}, { flicker: 'pulse' }])).toBe(true);
  });
});

describe('occlusion', () => {
  const wall: VisibilitySegment[] = [{ x1: 150, y1: -1000, x2: 150, y2: 1000 }];

  it('reuses the play map sweep exactly (no forked sight maths)', () => {
    const sweep = computeVisibilityPolygon(100, 200, 300, wall);
    const poly = lightPolygon(100, 200, 300, wall, false);
    expect(poly).toEqual(starOrder(100, 200, sweep));
    // Same vertex set, just walked once around (a triangle fan must not overlap itself).
    const key = (r: number[]) => new Set(Array.from({ length: r.length / 2 }, (_, i) => `${r[i * 2].toFixed(4)},${r[i * 2 + 1].toFixed(4)}`));
    expect(key(poly)).toEqual(key(sweep));
    let prev = -1;
    for (let i = 0; i < poly.length; i += 2) {
      let a = Math.atan2(poly[i + 1] - 200, poly[i] - 100);
      if (a < 0) a += Math.PI * 2;
      expect(a).toBeGreaterThanOrEqual(prev);
      prev = a;
    }
  });

  it('a wall cuts the light; ignoreWalls gets the full circle', () => {
    const cut = lightPolygon(100, 200, 300, wall, false);
    let maxX = -Infinity;
    for (let i = 0; i < cut.length; i += 2) maxX = Math.max(maxX, cut[i]);
    expect(maxX).toBeLessThanOrEqual(150.001);
    const full = lightPolygon(100, 200, 300, wall, true);
    let fx = -Infinity;
    for (let i = 0; i < full.length; i += 2) fx = Math.max(fx, full[i]);
    expect(fx).toBeCloseTo(400, 3);
  });

  it('the cache re-sweeps only when the light or the walls in ITS range change', () => {
    const cache = new LightPolygonCache();
    const light = { id: 'q1', x: 100, y: 200, bright: 20, dim: 40, colour: '#ffffff' };
    const ppf = 5; // reach 200 px
    const p1 = cache.get(light, ppf, wall);
    expect(cache.sweeps).toBe(1);
    // A far-away wall added: same polygon object, no sweep.
    const far = [...wall, { x1: 5000, y1: 0, x2: 5000, y2: 100 }];
    expect(cache.get(light, ppf, far)).toBe(p1);
    expect(cache.sweeps).toBe(1);
    // A wall in range moved: re-swept.
    cache.get(light, ppf, [{ x1: 160, y1: 0, x2: 160, y2: 400 }]);
    expect(cache.sweeps).toBe(2);
    // The light moved: re-swept; another light untouched.
    cache.get({ ...light, x: 110 }, ppf, wall);
    expect(cache.sweeps).toBe(3);
    cache.retain(new Set());
    cache.get({ ...light, x: 110 }, ppf, wall);
    expect(cache.sweeps).toBe(4);
  });

  it('fanGeometry closes the ring around the centre', () => {
    const { positions, indices } = fanGeometry(5, 6, [0, 0, 10, 0, 10, 10]);
    expect([...positions.slice(0, 2)]).toEqual([5, 6]);
    expect([...indices]).toEqual([0, 1, 2, 0, 2, 3, 0, 3, 1]);
  });
});

describe('misc', () => {
  it('ambient darkness: 0 strength is white, full strength is a dark tint of the colour', () => {
    expect(ambientMultiply('#1a2a55', 0)).toEqual([1, 1, 1]);
    const [r, g, b] = ambientMultiply('#1a2a55', 1);
    expect(r).toBeLessThan(0.15);
    expect(b).toBeGreaterThan(r);
    expect(g).toBeLessThan(b);
  });

  it('light map scale: half on small maps, 2048 px long edge cap', () => {
    expect(lightMapScale(2800, 2100)).toBe(0.5);
    expect(lightMapScale(8192, 8192)).toBe(0.25);
  });
});
