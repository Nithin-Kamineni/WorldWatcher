import { describe, expect, it } from 'vitest';
import { gnoise3, hash3d, vnoise3, warpNoise3 } from './noise3';

/** FNV-1a over values quantised to 1e-9 - pins the exact output without depending on float printing. */
function hashValues(vals: number[]): string {
  let h = 0x811c9dc5;
  for (const v of vals) {
    const q = Math.round(v * 1e9) | 0;
    for (let s = 0; s < 32; s += 8) h = Math.imul(h ^ ((q >>> s) & 255), 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function sample(fn: (x: number, y: number, z: number, seed: number) => number, seed: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < 4096; i++) out.push(fn((i % 16) * 0.37 - 2.1, (Math.floor(i / 16) % 16) * 0.53 + 0.3, Math.floor(i / 256) * 0.71 - 5.2, seed));
  return out;
}

describe('noise3 (3D integer-hash noise for the globe landmass)', () => {
  it('is bit-for-bit stable: pinned golden hashes', () => {
    expect({
      hash: hashValues(Array.from({ length: 512 }, (_, i) => hash3d(i - 256, i * 7, -i * 3, 42))),
      gnoise3: hashValues(sample(gnoise3, 1234)),
      vnoise3: hashValues(sample(vnoise3, 1234)),
      warpNoise3: hashValues(sample(warpNoise3, 99)),
    }).toEqual(GOLDEN);
  });

  it('gradient noise is zero on the lattice, bounded, and roughly centred', () => {
    for (let i = -3; i <= 3; i++) expect(gnoise3(i, 2 * i, -i, 7)).toBe(0);
    let sum = 0;
    let max = 0;
    const vals = sample(gnoise3, 5);
    for (const v of vals) {
      sum += v;
      max = Math.max(max, Math.abs(v));
    }
    expect(max).toBeLessThan(1.05);
    expect(max).toBeGreaterThan(0.3);
    expect(Math.abs(sum / vals.length)).toBeLessThan(0.05);
  });

  it('value noise stays in [0, 1)', () => {
    for (const v of sample(vnoise3, 3)) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it('is continuous: a tiny step gives a tiny change (also across lattice planes)', () => {
    for (const fn of [gnoise3, vnoise3]) {
      for (let i = 0; i < 200; i++) {
        const x = i * 0.05 - 3;
        const a = fn(x, 0.999999, 1.5, 11);
        const b = fn(x, 1.000001, 1.5, 11);
        expect(Math.abs(a - b)).toBeLessThan(1e-4);
      }
    }
  });

  it('different seeds differ', () => {
    const a = sample(gnoise3, 1);
    const b = sample(gnoise3, 2);
    let diff = 0;
    for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 1e-6) diff++;
    expect(diff / a.length).toBeGreaterThan(0.5);
  });
});

/** Pinned output. Changing noise3 changes every globe map's landmass - update on purpose only. */
const GOLDEN = {
  hash: 'b9739865',
  gnoise3: '6ce1d293',
  vnoise3: 'adf6911f',
  warpNoise3: '817c693e',
};
