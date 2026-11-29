/** Seeded world-space noise for the terrain brushes (land brush roughness, raise/lower coast).
 * Same seed + same world point = same value, on any machine, so a stroke replayed from the same
 * pointer samples produces the same bytes (the journal records bytes anyway; this keeps redo,
 * automation and tests exact without relying on that). Pure. */
import { createNoise2D, type NoiseFunction2D } from 'simplex-noise';

/** mulberry32: a tiny, well-distributed seeded PRNG. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const cache = new Map<number, NoiseFunction2D>();

function base(seed: number): NoiseFunction2D {
  let n = cache.get(seed);
  if (!n) {
    n = createNoise2D(mulberry32(seed));
    cache.set(seed, n);
  }
  return n;
}

/** Default seed for the terrain brushes. */
export const TERRAIN_SEED = 0x5eed;

/** Three-octave fBm in -1..1 at world px; `featurePx` is the size of the largest wiggle. */
export function terrainNoise(seed = TERRAIN_SEED, featurePx = 96): (wx: number, wy: number) => number {
  const n = base(seed);
  const f = 1 / featurePx;
  return (wx, wy) => {
    const x = wx * f;
    const y = wy * f;
    return (n(x, y) * 0.57 + n(x * 2.03 + 17.1, y * 2.03 - 3.7) * 0.29 + n(x * 4.11 - 9.2, y * 4.11 + 5.3) * 0.14);
  };
}
