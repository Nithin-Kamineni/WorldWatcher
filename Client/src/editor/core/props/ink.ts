/** The "generated-ink" look (ART5): atlas terrain meant to sit beside Wonderdraft's inked
 * mountains. Those are side-on (3/4) symbols: black linework, heavier on the shaded right side, a
 * grey wash and hatching on the shaded flank, and an OPAQUE white body that fades out toward the
 * base - drawn with WD's `sample_color` mode, the white takes the land colour and the body hides
 * whatever is behind it. These props are built the same way, so the existing recolour /
 * sample_color path tints them like WD's own.
 *
 * Layers per prop: `fill` (white body coverage), `wash` (0..1 grey tone on the body) and `ink`
 * (black coverage). Each element is drawn back to front with `occlude` first, so a nearer dune's
 * body hides the ink of the one behind it. Every line goes through `inkLine`: resampled, nudged
 * sideways by 1-D integer-hash noise (the hand wobble) and pressure-varied, tapered at both ends. */
import { clamp01, noise1 } from './math';
import { fillPolygon, newMask, PropCanvas, strokeSegment, type Mask } from './raster';

/** Pixel box [x0, y0, x1, y1], inclusive. */
export type Box = [number, number, number, number];

function clipBox(S: number, box?: Box): Box {
  if (!box) return [0, 0, S - 1, S - 1];
  return [Math.max(0, Math.floor(box[0])), Math.max(0, Math.floor(box[1])), Math.min(S - 1, Math.ceil(box[2])), Math.min(S - 1, Math.ceil(box[3]))];
}

export class InkCanvas {
  readonly fill: Mask;
  readonly wash: Mask;
  readonly ink: Mask;
  readonly size: number;
  constructor(size: number) {
    this.size = size;
    this.fill = newMask(size);
    this.wash = newMask(size);
    this.ink = newMask(size);
  }

  /** Hide what is already drawn under a nearer body (fill coverage per pixel). `box` (x0, y0,
   * x1, y1, inclusive) limits the work to where the body can be - same result, less scanning. */
  occlude(body: Mask, box?: Box): void {
    const S = this.size;
    const [bx0, by0, bx1, by1] = clipBox(S, box);
    for (let y = by0; y <= by1; y++)
      for (let x = bx0, k = y * S + bx0; x <= bx1; x++, k++) {
        const b = body[k];
        if (b <= 0) continue;
        this.ink[k] *= 1 - b;
        this.wash[k] *= 1 - b;
        this.fill[k] = this.fill[k] + b - this.fill[k] * b;
      }
  }

  /** A body polygon, opacity fading from full at `fadeFrom` (y) to zero at `fadeTo` (y > fadeFrom
   * fades downward). Returns its coverage mask (for occlude / washes). */
  body(pts: ArrayLike<number>, fadeFrom = Infinity, fadeTo = Infinity): Mask {
    const S = this.size;
    const m = newMask(S);
    fillPolygon(S, pts, (x, y, c) => {
      let a = c;
      if (y > fadeFrom) a *= clamp01(1 - (y - fadeFrom) / Math.max(1, fadeTo - fadeFrom));
      m[y * S + x] = a;
    });
    return m;
  }

  /** Add grey wash inside `body` where `tone(x, y)` > 0. */
  washIn(body: Mask, tone: (x: number, y: number) => number, box?: Box): void {
    const S = this.size;
    const [bx0, by0, bx1, by1] = clipBox(S, box);
    for (let y = by0; y <= by1; y++)
      for (let x = bx0; x <= bx1; x++) {
        const k = y * S + x;
        const b = body[k];
        if (b <= 0) continue;
        const t = clamp01(tone(x, y)) * b;
        if (t > this.wash[k]) this.wash[k] = t;
      }
  }

  /** Black ink over white body over transparent -> straight RGBA8. */
  toRGBA8(washDark = 0.5): Uint8ClampedArray {
    const S = this.size;
    const cv = new PropCanvas(S);
    for (let k = 0; k < S * S; k++) {
      const f = this.fill[k];
      if (f > 0) {
        const g = 255 * (1 - this.wash[k] * washDark);
        cv.over(k, g, g, g, f);
      }
      const i = this.ink[k];
      if (i > 0) cv.over(k, 18, 16, 16, i);
    }
    return cv.toRGBA8();
  }
}

export interface InkLineOpts {
  /** Mean width (px). */
  width: number;
  /** Sideways wobble amplitude (px) and wavelength (px). */
  wobble?: number;
  wave?: number;
  /** Width variation 0..1. */
  pressure?: number;
  /** Fraction of the length tapered at the start / end. */
  taperIn?: number;
  taperOut?: number;
  seed: number;
  opacity?: number;
  /** Optional clip: only draw where this mask is > 0.5. */
  clip?: Mask;
}

/** Draw a hand-inked polyline (flat points) into `ink`. */
export function inkLine(c: InkCanvas, pts: ArrayLike<number>, o: InkLineOpts): void {
  const n = pts.length >> 1;
  if (n < 2) return;
  const S = c.size;
  // resample at ~2.5 px with arc length
  const xs: number[] = [];
  const ys: number[] = [];
  const ss: number[] = [];
  let total = 0;
  const step = 2.5 * (S / 512);
  for (let i = 0; i + 1 < n; i++) {
    const ax = pts[i * 2];
    const ay = pts[i * 2 + 1];
    const bx = pts[i * 2 + 2];
    const by = pts[i * 2 + 3];
    const len = Math.sqrt((bx - ax) * (bx - ax) + (by - ay) * (by - ay));
    const m = Math.max(1, Math.ceil(len / step));
    for (let j = 0; j < m; j++) {
      const t = j / m;
      xs.push(ax + (bx - ax) * t);
      ys.push(ay + (by - ay) * t);
      ss.push(total + len * t);
    }
    total += len;
  }
  xs.push(pts[n * 2 - 2]);
  ys.push(pts[n * 2 - 1]);
  ss.push(total);
  const m = xs.length;
  const wob = o.wobble ?? 0.8 * (S / 512);
  const wave = o.wave ?? 18 * (S / 512);
  const pr = o.pressure ?? 0.35;
  const ti = o.taperIn ?? 0.15;
  const to = o.taperOut ?? 0.2;
  const out: number[] = [];
  const rad: number[] = [];
  for (let i = 0; i < m; i++) {
    // tangent for the sideways nudge
    const i0 = Math.max(0, i - 1);
    const i1 = Math.min(m - 1, i + 1);
    let tx = xs[i1] - xs[i0];
    let ty = ys[i1] - ys[i0];
    const tl = Math.sqrt(tx * tx + ty * ty) || 1;
    tx /= tl;
    ty /= tl;
    const s = ss[i];
    const d = noise1(s / wave, o.seed) * wob;
    out.push(xs[i] - ty * d, ys[i] + tx * d);
    const u = total > 0 ? s / total : 0;
    let taper = 1;
    if (ti > 0 && u < ti) taper = 0.25 + 0.75 * (u / ti);
    if (to > 0 && u > 1 - to) taper = Math.min(taper, 0.2 + 0.8 * ((1 - u) / to));
    const p = 1 + pr * noise1(s / (wave * 1.7), o.seed + 77);
    rad.push(Math.max(0.35, o.width * 0.5 * taper * p));
  }
  const op = o.opacity ?? 1;
  const ink = c.ink;
  const clip = o.clip;
  for (let i = 0; i + 1 < m; i++) {
    strokeSegment(S, out[i * 2], out[i * 2 + 1], out[i * 2 + 2], out[i * 2 + 3], rad[i], rad[i + 1], (x, y, cc) => {
      const k = y * S + x;
      if (clip && clip[k] < 0.5) return;
      const v = cc * op;
      if (v > ink[k]) ink[k] = v;
    });
  }
}

/** Sample a quadratic Bézier into flat points. */
export function quad(ax: number, ay: number, cx: number, cy: number, bx: number, by: number, n = 16): number[] {
  const out: number[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const a = (1 - t) * (1 - t);
    const b = 2 * (1 - t) * t;
    const c = t * t;
    out.push(a * ax + b * cx + c * bx, a * ay + b * cy + c * by);
  }
  return out;
}

/** Jag a polyline: insert midpoints displaced across the segment by integer-hash noise. */
export function jag(pts: number[], amp: number, seed: number, depth = 2): number[] {
  let cur = pts;
  for (let d = 0; d < depth; d++) {
    const nxt: number[] = [];
    const n = cur.length >> 1;
    for (let i = 0; i + 1 < n; i++) {
      const ax = cur[i * 2];
      const ay = cur[i * 2 + 1];
      const bx = cur[i * 2 + 2];
      const by = cur[i * 2 + 3];
      nxt.push(ax, ay);
      const dx = bx - ax;
      const dy = by - ay;
      const l = Math.sqrt(dx * dx + dy * dy) || 1;
      const off = noise1(i * 1.37 + d * 17.3, seed + d) * amp * (l / 40);
      nxt.push((ax + bx) * 0.5 - (dy / l) * off, (ay + by) * 0.5 + (dx / l) * off);
    }
    nxt.push(cur[cur.length - 2], cur[cur.length - 1]);
    cur = nxt;
    amp *= 0.55;
  }
  return cur;
}

const dist = (ax: number, ay: number, bx: number, by: number): number => Math.sqrt((bx - ax) * (bx - ax) + (by - ay) * (by - ay));

/** Point along a polyline at fraction t of its length. */
export function along(pts: ArrayLike<number>, t: number): [number, number] {
  const n = pts.length >> 1;
  let total = 0;
  for (let i = 0; i + 1 < n; i++) total += dist(pts[i * 2], pts[i * 2 + 1], pts[i * 2 + 2], pts[i * 2 + 3]);
  let want = total * t;
  for (let i = 0; i + 1 < n; i++) {
    const l = dist(pts[i * 2], pts[i * 2 + 1], pts[i * 2 + 2], pts[i * 2 + 3]);
    if (want <= l || i + 2 === n) {
      const u = l > 0 ? Math.min(1, want / l) : 0;
      return [pts[i * 2] + (pts[i * 2 + 2] - pts[i * 2]) * u, pts[i * 2 + 1] + (pts[i * 2 + 3] - pts[i * 2 + 1]) * u];
    }
    want -= l;
  }
  return [pts[0], pts[1]];
}
