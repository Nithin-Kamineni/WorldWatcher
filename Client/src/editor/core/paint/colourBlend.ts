/** Colour maths for the colour painter: premultiplied "over", the five layer blend modes, and
 * colour parsing / packing. The GPU does the same compositing (Pixi's blend modes on the layer
 * container); this is the CPU twin - the eyedropper's fallback when no scene is attached (node
 * tests, automation without a canvas) - and the reference the unit tests pin.
 *
 * Blend modes follow the W3C Compositing and Blending spec (separable modes):
 *   co = cs (1 - ab) + cb (1 - as) + as ab B(Cb, Cs),   ao = as + ab (1 - as)
 * with cs / cb premultiplied and Cs / Cb straight. Pure. */
import type { BlendMode } from '../document/types';

/** 0..1 per channel. Premultiplied unless a function says otherwise. */
export type Rgba = [number, number, number, number];

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** B(Cb, Cs) for one straight channel. */
export function blendChannel(mode: BlendMode, cb: number, cs: number): number {
  switch (mode) {
    case 'multiply':
      return cb * cs;
    case 'screen':
      return cb + cs - cb * cs;
    case 'overlay':
      return cb <= 0.5 ? 2 * cb * cs : 1 - 2 * (1 - cb) * (1 - cs);
    case 'softLight': {
      if (cs <= 0.5) return cb - (1 - 2 * cs) * cb * (1 - cb);
      const d = cb <= 0.25 ? ((16 * cb - 12) * cb + 4) * cb : Math.sqrt(cb);
      return cb + (2 * cs - 1) * (d - cb);
    }
    default:
      return cs;
  }
}

/** Composite premultiplied `src` over premultiplied `dst` with a blend mode. */
export function compositePremul(dst: Rgba, src: Rgba, mode: BlendMode = 'normal'): Rgba {
  const as = clamp01(src[3]);
  const ab = clamp01(dst[3]);
  const out: Rgba = [0, 0, 0, as + ab * (1 - as)];
  for (let i = 0; i < 3; i++) {
    const cs = src[i];
    const cb = dst[i];
    const Cs = as > 0 ? cs / as : 0;
    const Cb = ab > 0 ? cb / ab : 0;
    out[i] = clamp01(cs * (1 - ab) + cb * (1 - as) + as * ab * blendChannel(mode, Cb, Cs));
  }
  return out;
}

/** Scale a premultiplied colour's coverage (layer opacity). */
export function scalePremul(c: Rgba, k: number): Rgba {
  return [c[0] * k, c[1] * k, c[2] * k, c[3] * k];
}

/** Straight -> premultiplied. */
export function premultiply(c: Rgba): Rgba {
  return [c[0] * c[3], c[1] * c[3], c[2] * c[3], c[3]];
}

/** Premultiplied -> straight (a transparent pixel comes back black). */
export function unpremultiply(c: Rgba): Rgba {
  return c[3] > 0 ? [clamp01(c[0] / c[3]), clamp01(c[1] / c[3]), clamp01(c[2] / c[3]), c[3]] : [0, 0, 0, 0];
}

// ------------------------------------------------------------------------------ colour values

/** "#rrggbb" (or "rrggbb", or "#rgb") -> 0xRRGGBB; null when unparseable. */
export function parseHex(hex: unknown): number | null {
  if (typeof hex !== 'string') return null;
  const s = hex.trim().replace(/^#/, '');
  if (/^[0-9a-f]{6}$/i.test(s)) return parseInt(s, 16);
  if (/^[0-9a-f]{3}$/i.test(s)) return parseInt(s[0] + s[0] + s[1] + s[1] + s[2] + s[2], 16);
  return null;
}

/** 0xRRGGBB -> "#rrggbb". */
export function toHex(n: number): string {
  return `#${(Math.max(0, Math.min(0xffffff, Math.round(n))) >>> 0).toString(16).padStart(6, '0')}`;
}

/** 0xRRGGBB -> [r, g, b] 0..255. */
export function unpackRgb(n: number): [number, number, number] {
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function packRgb(r: number, g: number, b: number): number {
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return (c(r) << 16) | (c(g) << 8) | c(b);
}

/** Wonderdraft / theme colour (0..1 floats) -> "#rrggbb". */
export function floatsToHex(c: ReadonlyArray<number>): string {
  return toHex(packRgb(c[0] * 255, c[1] * 255, c[2] * 255));
}
