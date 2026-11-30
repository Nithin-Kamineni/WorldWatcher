/** 3D integer-hash noise for generating on the sphere (Plan/10 GLB4).
 *
 * Same determinism rules as landmass.ts / props/math.ts: only + - * /, Math.floor and Math.imul.
 * No Math.random, no sin / cos / pow / exp - the trig the sphere path needs is props/math.ts's
 * fixed polynomial (`sinT` / `cosT`), evaluated once per row / column, never here.
 *
 * Hot path: these run per pixel per octave over 8K x 4K globe masks in the procgen workers, so
 * they allocate nothing and read the gradient table from typed arrays. */

/** Integer lattice hash of a 3D cell (murmur3 finaliser over the mixed coordinates). */
export function hash3d(x: number, y: number, z: number, seed: number): number {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul(z | 0, 0x1b873593) ^ Math.imul(seed | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** Perlin's 12 cube-edge gradients, padded to 16 with four repeats so a 4-bit index needs no
 * modulo (the classic "improved noise" table). Literals: identical on every engine. */
const GX3 = new Float64Array([1, -1, 1, -1, 1, -1, 1, -1, 0, 0, 0, 0, 1, 0, -1, 0]);
const GY3 = new Float64Array([1, 1, -1, -1, 0, 0, 0, 0, 1, -1, 1, -1, 1, -1, 1, -1]);
const GZ3 = new Float64Array([0, 0, 0, 0, 1, 1, -1, -1, 1, 1, -1, -1, 0, 1, 0, -1]);

/** Quintic fade (C2), as in landmass.ts's 2D noise. */
const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);

/** 3D gradient noise, roughly -1..1 (0 at every lattice point). */
export function gnoise3(x: number, y: number, z: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fy = y - iy;
  const fz = z - iz;
  const u = fade(fx);
  const v = fade(fy);
  const w = fade(fz);
  const gx1 = fx - 1;
  const gy1 = fy - 1;
  const gz1 = fz - 1;
  let h = hash3d(ix, iy, iz, seed) >>> 28;
  const n000 = GX3[h] * fx + GY3[h] * fy + GZ3[h] * fz;
  h = hash3d(ix + 1, iy, iz, seed) >>> 28;
  const n100 = GX3[h] * gx1 + GY3[h] * fy + GZ3[h] * fz;
  h = hash3d(ix, iy + 1, iz, seed) >>> 28;
  const n010 = GX3[h] * fx + GY3[h] * gy1 + GZ3[h] * fz;
  h = hash3d(ix + 1, iy + 1, iz, seed) >>> 28;
  const n110 = GX3[h] * gx1 + GY3[h] * gy1 + GZ3[h] * fz;
  h = hash3d(ix, iy, iz + 1, seed) >>> 28;
  const n001 = GX3[h] * fx + GY3[h] * fy + GZ3[h] * gz1;
  h = hash3d(ix + 1, iy, iz + 1, seed) >>> 28;
  const n101 = GX3[h] * gx1 + GY3[h] * fy + GZ3[h] * gz1;
  h = hash3d(ix, iy + 1, iz + 1, seed) >>> 28;
  const n011 = GX3[h] * fx + GY3[h] * gy1 + GZ3[h] * gz1;
  h = hash3d(ix + 1, iy + 1, iz + 1, seed) >>> 28;
  const n111 = GX3[h] * gx1 + GY3[h] * gy1 + GZ3[h] * gz1;
  const a0 = n000 + u * (n100 - n000);
  const b0 = n010 + u * (n110 - n010);
  const a1 = n001 + u * (n101 - n001);
  const b1 = n011 + u * (n111 - n011);
  const c0 = a0 + v * (b0 - a0);
  const c1 = a1 + v * (b1 - a1);
  return c0 + w * (c1 - c0);
}

const INV32 = 1 / 4294967296;

/** 3D value noise in [0, 1) (smoothstep-interpolated hashed lattice values). */
export function vnoise3(x: number, y: number, z: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fy = y - iy;
  const fz = z - iz;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  const w = fz * fz * (3 - 2 * fz);
  const n000 = hash3d(ix, iy, iz, seed) * INV32;
  const n100 = hash3d(ix + 1, iy, iz, seed) * INV32;
  const n010 = hash3d(ix, iy + 1, iz, seed) * INV32;
  const n110 = hash3d(ix + 1, iy + 1, iz, seed) * INV32;
  const n001 = hash3d(ix, iy, iz + 1, seed) * INV32;
  const n101 = hash3d(ix + 1, iy, iz + 1, seed) * INV32;
  const n011 = hash3d(ix, iy + 1, iz + 1, seed) * INV32;
  const n111 = hash3d(ix + 1, iy + 1, iz + 1, seed) * INV32;
  const a0 = n000 + u * (n100 - n000);
  const b0 = n010 + u * (n110 - n010);
  const a1 = n001 + u * (n101 - n001);
  const b1 = n011 + u * (n111 - n011);
  const c0 = a0 + v * (b0 - a0);
  const c1 = a1 + v * (b1 - a1);
  return c0 + w * (c1 - c0);
}

/** Low-frequency 3-octave fBm of `gnoise3` (the domain-warp field), roughly -1..1. */
export function warpNoise3(x: number, y: number, z: number, seed: number): number {
  return (gnoise3(x, y, z, seed) + 0.5 * gnoise3(x * 2, y * 2, z * 2, seed ^ 0x1234567) + 0.25 * gnoise3(x * 4, y * 4, z * 4, seed ^ 0x7654321)) * (1 / 1.75);
}
