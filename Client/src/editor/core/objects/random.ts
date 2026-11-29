/** Seeded randomness for the object tools (Phase 4): shuffle and rotate / scale / flip jitter.
 * Integer hashing only (no Math.random), so the same seed gives the same stamp on any machine -
 * the stamp tool advances its seed per placement and automation can replay it. Pure. */
import { mulberry32 } from '../raster/noise';

/** A well-mixed uint32 from two ints (murmur3-style finaliser). */
export function hash32(a: number, b: number): number {
  let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1) ^ 0x9e3779b1;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** A PRNG for draw `n` of `seed` (0..1 floats). */
export function seededRng(seed: number, n = 0): () => number {
  return mulberry32(hash32(seed, n));
}

/** The next placement seed (0..9999, so it fits the tool's "Seed" slider). */
export function nextObjectSeed(seed: number): number {
  return hash32(seed, 0x57a4) % 10_000;
}
