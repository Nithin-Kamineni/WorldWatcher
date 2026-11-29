/** Hand-drawn wobble for paths (WD "roughness", Phase 5). Integer-hash value noise along the arc
 * length, offsetting each sample along its normal - the same seed gives the same line on every
 * machine (no Math.random / sin / pow; golden hash in `wobble.test.ts`).
 *
 * Open paths taper the wobble to zero over the first and last wavelength, so a road still meets
 * the town it was drawn to. Pure. */
import { hash32 } from '../objects/random';
import { cumulativeLengths } from './spline';

/** Amplitude and wavelength (px) for a roughness 0..1 at a stroke width. */
export function wobbleParams(roughness: number, width: number): { amplitude: number; wavelength: number } {
  const r = Math.min(1, Math.max(0, roughness));
  return { amplitude: r * (2 + width * 0.75), wavelength: 18 + width * 3 };
}

/** Hash noise in -1..1 for integer cell `i` of octave `o`. */
const cell = (seed: number, o: number, i: number) => (hash32(hash32(seed, o), i) / 4294967295) * 2 - 1;

/** Smooth 1D value noise at arc length `s` (two octaves), -1..1. */
export function wobbleNoise(seed: number, s: number, wavelength: number): number {
  let v = 0;
  let amp = 1;
  let wl = wavelength;
  let norm = 0;
  for (let o = 0; o < 2; o++) {
    const u = s / wl;
    const i = Math.floor(u);
    const f = u - i;
    const t = f * f * (3 - 2 * f);
    v += amp * (cell(seed, o, i) * (1 - t) + cell(seed, o, i + 1) * t);
    norm += amp;
    amp *= 0.5;
    wl *= 0.5;
  }
  return v / norm;
}

/** Offset evenly spaced samples along their normals by the seeded noise. Returns a new array;
 * `amplitude` 0 returns a copy. */
export function applyWobble(xy: readonly number[], amplitude: number, wavelength: number, seed: number, closed = false): number[] {
  const n = xy.length >> 1;
  if (amplitude <= 0 || n < 3) return xy.slice();
  const cum = cumulativeLengths(xy, closed);
  const total = cum[cum.length - 1];
  const out = new Array<number>(xy.length);
  for (let i = 0; i < n; i++) {
    const a = closed ? (i - 1 + n) % n : Math.max(0, i - 1);
    const b = closed ? (i + 1) % n : Math.min(n - 1, i + 1);
    const tx = xy[2 * b] - xy[2 * a];
    const ty = xy[2 * b + 1] - xy[2 * a + 1];
    const len = Math.sqrt(tx * tx + ty * ty);
    let off = 0;
    if (len > 0) {
      const s = cum[i];
      off = amplitude * wobbleNoise(seed, s, wavelength);
      if (!closed) {
        const edge = Math.min(s, total - s);
        if (edge < wavelength) {
          const k = edge / wavelength;
          off *= k * k * (3 - 2 * k);
        }
      }
    }
    // Normal = tangent rotated 90° (y down).
    out[2 * i] = len > 0 ? xy[2 * i] - (ty / len) * off : xy[2 * i];
    out[2 * i + 1] = len > 0 ? xy[2 * i + 1] + (tx / len) * off : xy[2 * i + 1];
  }
  return out;
}
