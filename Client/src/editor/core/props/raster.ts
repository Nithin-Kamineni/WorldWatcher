/** Tiny deterministic rasteriser for the procedural props (ART5): anti-aliased polygons, discs and
 * variable-width strokes into float coverage masks, separable box blur, and a premultiplied
 * float canvas that ends as STRAIGHT RGBA8 (what objectTextures.ts / Pixi expect - Pixi
 * premultiplies on upload).
 *
 * Pure, no DOM. Every routine works inside the shape's bounding box, so a prop costs what it
 * covers, not 512². */
import { clamp01 } from './math';

export type Mask = Float32Array;
/** (x, y, coverage 0..1) for each touched pixel. */
export type CoverFn = (x: number, y: number, c: number) => void;

export function newMask(size: number): Mask {
  return new Float32Array(size * size);
}

const SUB = 4;
let acc = new Float32Array(0);
let xs = new Float64Array(0);
let ds = new Int8Array(0);

/** Scanline-fill a polygon (flat [x0, y0, x1, y1, ...], non-zero winding), 4 sub-rows per pixel row and
 * exact horizontal span coverage. Calls `cb` for every pixel with coverage > 0. */
export function fillPolygon(size: number, pts: ArrayLike<number>, cb: CoverFn): void {
  const n = pts.length >> 1;
  if (n < 3) return;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = pts[i * 2];
    const y = pts[i * 2 + 1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const y0 = Math.max(0, Math.floor(minY));
  const y1 = Math.min(size - 1, Math.ceil(maxY));
  const x0 = Math.max(0, Math.floor(minX));
  const x1 = Math.min(size - 1, Math.ceil(maxX));
  if (y0 > y1 || x0 > x1) return;
  if (acc.length < size + 2) acc = new Float32Array(size + 2);
  if (xs.length < n + 2) {
    xs = new Float64Array(n + 2);
    ds = new Int8Array(n + 2);
  }
  const w = 1 / SUB;
  for (let py = y0; py <= y1; py++) {
    acc.fill(0, x0, x1 + 2);
    let any = false;
    for (let s = 0; s < SUB; s++) {
      const yy = py + (s + 0.5) * w;
      let k = 0;
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const ay = pts[j * 2 + 1];
        const by = pts[i * 2 + 1];
        const up = ay <= yy && by > yy;
        if (up || (by <= yy && ay > yy)) {
          const ax = pts[j * 2];
          const bx = pts[i * 2];
          xs[k] = ax + ((yy - ay) / (by - ay)) * (bx - ax);
          ds[k++] = up ? 1 : -1;
        }
      }
      if (k < 2) continue;
      // insertion sort (k is small), carrying the edge direction
      for (let i = 1; i < k; i++) {
        const v = xs[i];
        const dv = ds[i];
        let j = i - 1;
        while (j >= 0 && xs[j] > v) {
          xs[j + 1] = xs[j];
          ds[j + 1] = ds[j];
          j--;
        }
        xs[j + 1] = v;
        ds[j + 1] = dv;
      }
      // non-zero winding: a self-crossing outline never punches holes
      let wind = 0;
      for (let i = 0; i + 1 < k; i++) {
        wind += ds[i];
        if (wind === 0) continue;
        let a = xs[i];
        let b = xs[i + 1];
        if (b <= a || b <= x0 || a >= x1 + 1) continue;
        if (a < x0) a = x0;
        if (b > x1 + 1) b = x1 + 1;
        const ia = Math.floor(a);
        const ib = Math.floor(b);
        if (ia === ib) acc[ia] += (b - a) * w;
        else {
          acc[ia] += (ia + 1 - a) * w;
          for (let q = ia + 1; q < ib; q++) acc[q] += w;
          if (ib <= x1) acc[ib] += (b - ib) * w;
        }
        any = true;
      }
    }
    if (!any) continue;
    for (let x = x0; x <= x1; x++) {
      const c = acc[x];
      if (c > 0) cb(x, py, c > 1 ? 1 : c);
    }
  }
}

/** Anti-aliased disc. */
export function fillDisc(size: number, cx: number, cy: number, r: number, cb: CoverFn): void {
  const x0 = Math.max(0, Math.floor(cx - r - 1));
  const x1 = Math.min(size - 1, Math.ceil(cx + r + 1));
  const y0 = Math.max(0, Math.floor(cy - r - 1));
  const y1 = Math.min(size - 1, Math.ceil(cy + r + 1));
  for (let y = y0; y <= y1; y++) {
    const dy = y + 0.5 - cy;
    for (let x = x0; x <= x1; x++) {
      const dx = x + 0.5 - cx;
      const c = r - Math.sqrt(dx * dx + dy * dy) + 0.5;
      if (c > 0) cb(x, y, c > 1 ? 1 : c);
    }
  }
}

/** Anti-aliased ellipse with axes rotated by (ux, uy) (unit vector of the `rx` axis). */
export function fillEllipse(size: number, cx: number, cy: number, rx: number, ry: number, ux: number, uy: number, cb: CoverFn): void {
  const R = Math.max(rx, ry);
  const x0 = Math.max(0, Math.floor(cx - R - 1));
  const x1 = Math.min(size - 1, Math.ceil(cx + R + 1));
  const y0 = Math.max(0, Math.floor(cy - R - 1));
  const y1 = Math.min(size - 1, Math.ceil(cy + R + 1));
  const m = Math.min(rx, ry);
  for (let y = y0; y <= y1; y++) {
    const dy = y + 0.5 - cy;
    for (let x = x0; x <= x1; x++) {
      const dx = x + 0.5 - cx;
      const a = (dx * ux + dy * uy) / rx;
      const b = (-dx * uy + dy * ux) / ry;
      const q = Math.sqrt(a * a + b * b);
      // distance estimate in px: (q - 1) * smaller radius
      const c = (1 - q) * m + 0.5;
      if (c > 0) cb(x, y, c > 1 ? 1 : c);
    }
  }
}

/** One stroke segment with radius r0 -> r1 (round caps). `cb` gets coverage, t along it and q =
 * distance from the axis / radius (0 on the axis, 1 at the edge). */
export function strokeSegment(
  size: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  r0: number,
  r1: number,
  cb: (x: number, y: number, c: number, t: number, q: number) => void,
): void {
  const R = Math.max(r0, r1);
  const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - R - 1));
  const x1 = Math.min(size - 1, Math.ceil(Math.max(ax, bx) + R + 1));
  const y0 = Math.max(0, Math.floor(Math.min(ay, by) - R - 1));
  const y1 = Math.min(size - 1, Math.ceil(Math.max(ay, by) + R + 1));
  const ex = bx - ax;
  const ey = by - ay;
  const ll = ex * ex + ey * ey;
  const inv = ll > 1e-9 ? 1 / ll : 0;
  const m = R + 1;
  const iey = Math.abs(ey) > 1e-6 ? 1 / ey : 0;
  for (let y = y0; y <= y1; y++) {
    const py = y + 0.5 - ay;
    // Only the columns near the segment on this row (a thin diagonal needle would otherwise
    // scan its whole bounding box).
    let xa = x0;
    let xb = x1;
    if (iey !== 0) {
      let ta = (py - m) * iey;
      let tb = (py + m) * iey;
      if (ta > tb) {
        const tt = ta;
        ta = tb;
        tb = tt;
      }
      ta = ta < 0 ? 0 : ta > 1 ? 1 : ta;
      tb = tb < 0 ? 0 : tb > 1 ? 1 : tb;
      const xa0 = ax + ex * ta;
      const xb0 = ax + ex * tb;
      xa = Math.max(x0, Math.floor(Math.min(xa0, xb0) - m));
      xb = Math.min(x1, Math.ceil(Math.max(xa0, xb0) + m));
    }
    for (let x = xa; x <= xb; x++) {
      const px = x + 0.5 - ax;
      let t = (px * ex + py * ey) * inv;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const dx = px - ex * t;
      const dy = py - ey * t;
      const r = r0 + (r1 - r0) * t;
      const d = Math.sqrt(dx * dx + dy * dy);
      const c = r - d + 0.5;
      if (c > 0) cb(x, y, c > 1 ? 1 : c, t, r > 0 ? d / r : 1);
    }
  }
}

/** Polyline (flat points) with per-point radii; coverage is max-combined into `mask`. */
export function strokePolyline(size: number, mask: Mask, pts: ArrayLike<number>, radii: ArrayLike<number>, opacity = 1): void {
  const n = pts.length >> 1;
  for (let i = 0; i + 1 < n; i++) {
    strokeSegment(size, pts[i * 2], pts[i * 2 + 1], pts[i * 2 + 2], pts[i * 2 + 3], radii[i], radii[i + 1], (x, y, c) => {
      const k = y * size + x;
      const v = c * opacity;
      if (v > mask[k]) mask[k] = v;
    });
  }
}

export const maxInto =
  (mask: Mask, size: number, opacity = 1): CoverFn =>
  (x, y, c) => {
    const k = y * size + x;
    const v = c * opacity;
    if (v > mask[k]) mask[k] = v;
  };

/** Union ("over") of coverage: a + c - a c. */
export const unionInto =
  (mask: Mask, size: number, opacity = 1): CoverFn =>
  (x, y, c) => {
    const k = y * size + x;
    const v = c * opacity;
    mask[k] = mask[k] + v - mask[k] * v;
  };

/** Subtract coverage. */
export const eraseFrom =
  (mask: Mask, size: number, opacity = 1): CoverFn =>
  (x, y, c) => {
    const k = y * size + x;
    mask[k] *= 1 - c * opacity;
  };

/** Separable box blur of a size x size (or w x h) image, `passes` times (2 ~ gaussian), edges
 * clamped. Returns a new array. Each half-pass blurs rows and writes them TRANSPOSED, so both
 * directions read sequentially. */
export function blur(src: Float32Array, size: number, r: number, passes = 2, h = size): Float32Array {
  const w = size;
  const a = Float32Array.from(src);
  if (r < 1 || r * 2 + 1 >= Math.min(w, h)) return a;
  const b = new Float32Array(src.length);
  const inv = 1 / (2 * r + 1);
  for (let p = 0; p < passes; p++) {
    blurRowsT(a, b, w, h, r, inv);
    blurRowsT(b, a, h, w, r, inv);
  }
  return a;
}

/** Blur `rows` rows of length `len`; write transposed (dst is rows wide, len tall). */
function blurRowsT(src: Float32Array, dst: Float32Array, len: number, rows: number, r: number, inv: number): void {
  const last = len - 1;
  for (let l = 0; l < rows; l++) {
    const o = l * len;
    const first = src[o];
    const end = src[o + last];
    let s = first * (r + 1);
    for (let i = 1; i <= r; i++) s += src[o + i];
    let x = 0;
    for (; x <= r; x++) {
      dst[x * rows + l] = s * inv;
      s += (x + r + 1 <= last ? src[o + x + r + 1] : end) - first;
    }
    for (; x + r + 1 <= last; x++) {
      dst[x * rows + l] = s * inv;
      s += src[o + x + r + 1] - src[o + x - r];
    }
    for (; x < len; x++) {
      dst[x * rows + l] = s * inv;
      s += end - src[o + x - r];
    }
  }
}

/** Premultiplied float RGBA canvas. */
export class PropCanvas {
  readonly r: Float32Array;
  readonly g: Float32Array;
  readonly b: Float32Array;
  readonly a: Float32Array;
  readonly size: number;
  constructor(size: number) {
    this.size = size;
    const n = size * size;
    this.r = new Float32Array(n);
    this.g = new Float32Array(n);
    this.b = new Float32Array(n);
    this.a = new Float32Array(n);
  }
  /** Source-over one pixel with a straight colour (0..255) and alpha 0..1. */
  over(k: number, cr: number, cg: number, cb: number, ca: number): void {
    if (ca <= 0) return;
    const ia = 1 - ca;
    this.r[k] = cr * ca + this.r[k] * ia;
    this.g[k] = cg * ca + this.g[k] * ia;
    this.b[k] = cb * ca + this.b[k] * ia;
    this.a[k] = ca + this.a[k] * ia;
  }
  /** Multiply the colour already there (keeps alpha): shading, ink washes on a fill. */
  multiply(k: number, mr: number, mg: number, mb: number, amount: number): void {
    if (amount <= 0) return;
    this.r[k] *= 1 + (mr - 1) * amount;
    this.g[k] *= 1 + (mg - 1) * amount;
    this.b[k] *= 1 + (mb - 1) * amount;
  }
  /** Composite another canvas of the same size over this one. */
  drawOver(src: PropCanvas, opacity = 1): void {
    const n = this.size * this.size;
    for (let k = 0; k < n; k++) {
      const sa = src.a[k] * opacity;
      if (sa <= 0) continue;
      const ia = 1 - sa;
      this.r[k] = src.r[k] * opacity + this.r[k] * ia;
      this.g[k] = src.g[k] * opacity + this.g[k] * ia;
      this.b[k] = src.b[k] * opacity + this.b[k] * ia;
      this.a[k] = sa + this.a[k] * ia;
    }
  }
  /** Straight RGBA8. */
  toRGBA8(): Uint8ClampedArray {
    const n = this.size * this.size;
    const out = new Uint8ClampedArray(n * 4);
    for (let k = 0, o = 0; k < n; k++, o += 4) {
      const a = this.a[k];
      if (a <= 1 / 512) continue;
      const inv = 1 / a;
      out[o] = this.r[k] * inv;
      out[o + 1] = this.g[k] * inv;
      out[o + 2] = this.b[k] * inv;
      out[o + 3] = clamp01(a) * 255;
    }
    return out;
  }
}
