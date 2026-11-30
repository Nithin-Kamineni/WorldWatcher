/** Deterministic maths for the procedural props (ART5).
 *
 * Same rule as procgen/landmass.ts and paint/materialGen.ts: only + - * /, Math.floor / abs / min /
 * max / sqrt and Math.imul. No Math.random, no Math.sin / cos / atan2 / exp / pow - those are not
 * guaranteed bit-identical across engines, and a prop's bytes are pinned by golden hashes. The
 * trig below is a fixed polynomial, so it IS identical everywhere. */
import { hash2 } from '../paint/materialGen';

export { hash2 };

export const INV32 = 1 / 4294967296;
const PI2 = 6.283185307179586;

export const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);
export const clamp = (x: number, a: number, b: number): number => (x < a ? a : x > b ? b : x);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export function smooth(a: number, b: number, x: number): number {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
}

/** sin of an angle given in TURNS (1 = full circle). Taylor to x^11 on a quarter turn: < 1e-7. */
export function sinT(t: number): number {
  let x = t - Math.floor(t + 0.5); // [-0.5, 0.5)
  if (x > 0.25) x = 0.5 - x;
  else if (x < -0.25) x = -0.5 - x;
  const a = x * PI2;
  const a2 = a * a;
  return a * (1 - (a2 / 6) * (1 - (a2 / 20) * (1 - (a2 / 42) * (1 - (a2 / 72) * (1 - a2 / 110)))));
}

export function cosT(t: number): number {
  return sinT(t + 0.25);
}

/** Small deterministic PRNG (mulberry32 over a hashed seed). */
export class Rng {
  private s: number;
  constructor(seed: number, salt = 0) {
    this.s = hash2(seed | 0, salt | 0, 0x51ed27) | 0;
  }
  u32(): number {
    this.s = (this.s + 0x6d2b79f5) | 0;
    let t = this.s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  }
  /** [0, 1) */
  f(): number {
    return this.u32() * INV32;
  }
  range(a: number, b: number): number {
    return a + (b - a) * this.f();
  }
  /** Symmetric: [-a, a). */
  sym(a: number): number {
    return (this.f() * 2 - 1) * a;
  }
  int(n: number): number {
    return Math.floor(this.f() * n);
  }
  chance(p: number): boolean {
    return this.f() < p;
  }
  pick<T>(arr: readonly T[]): T {
    return arr[this.int(arr.length)];
  }
  /** Roughly normal (sum of three uniforms), mean 0, sd ~ a/1.7. */
  gauss(a: number): number {
    return (this.f() + this.f() + this.f() - 1.5) * a * 0.6667;
  }
}

/** Non-periodic 2-D value noise in [0,1). */
export function vnoise(x: number, y: number, seed: number): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = hash2(x0, y0, seed) * INV32;
  const b = hash2(x0 + 1, y0, seed) * INV32;
  const c = hash2(x0, y0 + 1, seed) * INV32;
  const d = hash2(x0 + 1, y0 + 1, seed) * INV32;
  const top = a + (b - a) * sx;
  return top + (c + (d - c) * sx - top) * sy;
}

/** fBm of vnoise, [0,1). `x, y` in lattice units of the first octave. */
export function fbm(x: number, y: number, octaves: number, seed: number, gain = 0.5): number {
  let sum = 0;
  let amp = 1;
  let total = 0;
  let f = 1;
  for (let o = 0; o < octaves; o++) {
    sum += amp * vnoise(x * f, y * f, seed + o * 1013);
    total += amp;
    amp *= gain;
    f *= 2;
  }
  return sum / total;
}

/** 1-D value noise in [-1, 1) (line wobble, outline jitter). */
export function noise1(x: number, seed: number): number {
  const x0 = Math.floor(x);
  const f = x - x0;
  const s = f * f * (3 - 2 * f);
  const a = hash2(x0, 0, seed) * INV32;
  const b = hash2(x0 + 1, 0, seed) * INV32;
  return (a + (b - a) * s) * 2 - 1;
}

/** Periodic 1-D noise over `period` lattice cells (a closed outline must meet itself). */
export function noise1p(x: number, period: number, seed: number): number {
  const x0 = Math.floor(x);
  const f = x - x0;
  const s = f * f * (3 - 2 * f);
  const i0 = ((x0 % period) + period) % period;
  const i1 = i0 + 1 === period ? 0 : i0 + 1;
  const a = hash2(i0, 0, seed) * INV32;
  const b = hash2(i1, 0, seed) * INV32;
  return (a + (b - a) * s) * 2 - 1;
}

/** Per-pixel white grain in -0.5..0.5. */
export const grain = (x: number, y: number, seed: number): number => hash2(x, y, seed) * INV32 - 0.5;

// ------------------------------------------------------------------------------ colour

export type RGB = [number, number, number];

export function hexToRgb(hex: string): RGB {
  let h = hex.trim().replace(/^#/, '');
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  const n = parseInt(h.slice(0, 6), 16);
  if (!Number.isFinite(n)) return [128, 128, 128];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function mixRgb(a: RGB, b: RGB, t: number): RGB {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

export function scaleRgb(a: RGB, k: number): RGB {
  return [a[0] * k, a[1] * k, a[2] * k];
}

/** Three-stop ramp shade (0) -> base (0.5) -> highlight (1). */
export function ramp3(shade: RGB, base: RGB, hi: RGB, t: number, out: RGB): RGB {
  if (t <= 0.5) {
    const k = t < 0 ? 0 : t * 2;
    out[0] = shade[0] + (base[0] - shade[0]) * k;
    out[1] = shade[1] + (base[1] - shade[1]) * k;
    out[2] = shade[2] + (base[2] - shade[2]) * k;
  } else {
    const k = t > 1 ? 1 : (t - 0.5) * 2;
    out[0] = base[0] + (hi[0] - base[0]) * k;
    out[1] = base[1] + (hi[1] - base[1]) * k;
    out[2] = base[2] + (hi[2] - base[2]) * k;
  }
  return out;
}

/** FNV-1a over bytes (golden hashes; same function as materialGen's bytesHash). */
export function bytesHash(b: ArrayLike<number>): string {
  let h = 2166136261;
  for (let i = 0; i < b.length; i++) h = Math.imul(h ^ b[i], 16777619);
  return (h >>> 0).toString(16).padStart(8, '0');
}

// ------------------------------------------------------------------------------ cached fields

const FIELD_CACHE = new Map<string, Float32Array>();
const FIELD_CACHE_MAX = 16;

/** fbm(x * freq, y * freq, octaves, salt) for every pixel of a size² image, cached per process.
 * Hot paths (leaf rims, rock speckle, painterly brush) read this instead of evaluating noise per
 * overlapping primitive. The salt is FIXED per use, not the prop seed: variation between seeds
 * comes from the geometry, and the field is computed once per worker, not once per prop. */
export function fbmField(size: number, freq: number, octaves: number, salt: number): Float32Array {
  const key = `${size}|${freq}|${octaves}|${salt}`;
  let f = FIELD_CACHE.get(key);
  if (f) {
    FIELD_CACHE.delete(key);
    FIELD_CACHE.set(key, f);
    return f;
  }
  f = new Float32Array(size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) f[y * size + x] = octaves <= 1 ? vnoise(x * freq, y * freq, salt) : fbm(x * freq, y * freq, octaves, salt);
  FIELD_CACHE.set(key, f);
  if (FIELD_CACHE.size > FIELD_CACHE_MAX) FIELD_CACHE.delete(FIELD_CACHE.keys().next().value as string);
  return f;
}
