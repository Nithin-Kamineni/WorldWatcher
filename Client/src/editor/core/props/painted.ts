/** The "generated-painted" look (ART5): soft painted top-down props meant to sit beside Forgotten
 * Adventures art. Every painted generator builds REAL geometry into three fields - a height
 * field, an albedo and a coverage mask - and `shadePainted` lights them the same way:
 *
 *   normal   from the (slightly blurred) height gradient, lit from the top-left like FA art;
 *            a flat surface shows exactly the albedo, slopes ramp toward the palette's shade /
 *            highlight (hue-shifted shadows, not just darker);
 *   AO       blurred height minus height: creases between rocks, clumps inside a canopy;
 *   outline  FA's dark painted rim, from the blurred coverage, so it follows the silhouette;
 *   gloss    optional specular (wet rock, blood, water) with a squared-up Blinn term.
 *
 * NO cast shadow is baked: on battlemaps stamps layers draw a drop shadow (DEFAULT_SHADOW,
 * dx 6 / dy 8 - also bottom-right, so it agrees with this light). Flat props (puddles, blood,
 * cracks, litter) ask the wiring to turn that shadow off (`PropDef.shadow = false`). */
import { blur, fillPolygon, newMask, type Mask } from './raster';
import { PropCanvas } from './raster';
import { clamp01, fbmField, grain, hexToRgb, type RGB } from './math';

export interface PaintedPalette {
  base: string;
  shade: string;
  highlight: string;
}

export interface PaintedFields {
  size: number;
  height: Float32Array;
  alpha: Mask;
  /** Straight albedo, 3 floats per pixel (0..255). */
  albedo: Float32Array;
  /** Specular strength 0..1, optional. */
  gloss: Float32Array | null;
  /** Extra darkening 0..1 painted by the generator (crevices, cracks), optional. */
  dark: Float32Array | null;
}

export function newFields(size: number, gloss = false): PaintedFields {
  const n = size * size;
  return {
    size,
    height: new Float32Array(n),
    alpha: newMask(size),
    albedo: new Float32Array(n * 3),
    gloss: gloss ? new Float32Array(n) : null,
    dark: null,
  };
}

export interface ShadeOptions {
  palette: PaintedPalette;
  /** Height -> normal steepness. */
  relief?: number;
  /** Blur of the height before normals (px): softness of facet seams. */
  smoothR?: number;
  /** Lighting contrast around the flat tone. */
  contrast?: number;
  ao?: number;
  aoR?: number;
  /** Rim darkness 0..1 and width (px). */
  outline?: number;
  outlineR?: number;
  /** Shininess for gloss (power of two exponent: 8 / 16 / 32 / 64). */
  shininess?: number;
  /** Seed for the painterly grain. */
  seed?: number;
  /** Painterly brush modulation 0..1. */
  brush?: number;
  /** Self-shadow strength 0..1 (default 0.55), march length px, sun steepness factor. */
  selfShadow?: number;
  shadowSteps?: number;
  shadowTan?: number;
  /** A one-pixel height step above this is an overlap edge, not a slope (ignored for light). */
  cliff?: number;
  /** Spread (px) and gain of the generator's dark map. */
  darkR?: number;
  darkGain?: number;
}

// Light from the top-left, a little above: x right, y down, z up.
const LX = -0.55;
const LY = -0.62;
const LZ = 0.56;
// Half vector with a viewer straight above.
const HX0 = LX;
const HY0 = LY;
const HZ0 = LZ + 1;
const HL = Math.sqrt(HX0 * HX0 + HY0 * HY0 + HZ0 * HZ0);
const HX = HX0 / HL;
const HY = HY0 / HL;
const HZ = HZ0 / HL;

function ratio(a: RGB, b: RGB): RGB {
  return [a[0] / Math.max(8, b[0]), a[1] / Math.max(8, b[1]), a[2] / Math.max(8, b[2])];
}

/** Minmod of two one-sided slopes; a step steeper than `cliff` on one side is ignored. */
function minmod(a: number, b: number, cliff: number): number {
  const fa = Math.abs(a) > cliff;
  const fb = Math.abs(b) > cliff;
  if (fa && fb) return 0;
  if (fa) return b;
  if (fb) return a;
  if (a > 0 && b > 0) return a < b ? a : b;
  if (a < 0 && b < 0) return a > b ? a : b;
  return (a + b) * 0.25;
}

/** Light the fields into a canvas. Works on the square around what is covered (plus a margin
 * for the blurs and the shadow march), so a small prop doesn't pay for the empty canvas. */
export function shadePainted(f: PaintedFields, o: ShadeOptions): PropCanvas {
  const S = f.size;
  let x0 = S;
  let y0 = S;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < S; y++)
    for (let x = 0; x < S; x++)
      if (f.alpha[y * S + x] > 0.002) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
  if (x1 < 0) return new PropCanvas(S);
  const margin = Math.max(o.aoR ?? 6, o.outlineR ?? 2, 4) * 3 + 2;
  const D = Math.min(S, Math.max(x1 - x0, y1 - y0) + 1 + margin * 2);
  if (D >= S * 0.9) return shadeCore(f, o, 0, 0, S);
  const ox = Math.min(S - D, Math.max(0, Math.round((x0 + x1) / 2 - D / 2)));
  const oy = Math.min(S - D, Math.max(0, Math.round((y0 + y1) / 2 - D / 2)));
  const sub: PaintedFields = { size: D, height: new Float32Array(D * D), alpha: new Float32Array(D * D), albedo: new Float32Array(D * D * 3), gloss: f.gloss ? new Float32Array(D * D) : null, dark: f.dark ? new Float32Array(D * D) : null };
  for (let y = 0; y < D; y++)
    for (let x = 0; x < D; x++) {
      const k = (y + oy) * S + x + ox;
      const j = y * D + x;
      sub.height[j] = f.height[k];
      sub.alpha[j] = f.alpha[k];
      sub.albedo[j * 3] = f.albedo[k * 3];
      sub.albedo[j * 3 + 1] = f.albedo[k * 3 + 1];
      sub.albedo[j * 3 + 2] = f.albedo[k * 3 + 2];
      if (sub.gloss && f.gloss) sub.gloss[j] = f.gloss[k];
      if (sub.dark && f.dark) sub.dark[j] = f.dark[k];
    }
  const part = shadeCore(sub, o, ox, oy, S);
  const cv = new PropCanvas(S);
  for (let y = 0; y < D; y++)
    for (let x = 0; x < D; x++) {
      const j = y * D + x;
      const k = (y + oy) * S + x + ox;
      cv.r[k] = part.r[j];
      cv.g[k] = part.g[j];
      cv.b[k] = part.b[j];
      cv.a[k] = part.a[j];
    }
  return cv;
}

/** The lighting itself over a size² field whose (0, 0) sits at (ox, oy) of a fullS² prop. */
function shadeCore(f: PaintedFields, o: ShadeOptions, ox: number, oy: number, fullS: number): PropCanvas {
  const S = f.size;
  const n = S * S;
  const relief = o.relief ?? 1;
  const contrast = o.contrast ?? 1.25;
  const aoK = o.ao ?? 0.9;
  const outlineK = o.outline ?? 0.55;
  const seed = o.seed ?? 1;
  const brushK = o.brush ?? 0.5;
  const base = hexToRgb(o.palette.base);
  const shadeK = ratio(hexToRgb(o.palette.shade), base);
  const hiK = ratio(hexToRgb(o.palette.highlight), base);
  const outlineCol: RGB = [hexToRgb(o.palette.shade)[0] * 0.35, hexToRgb(o.palette.shade)[1] * 0.35, hexToRgb(o.palette.shade)[2] * 0.38];

  // Gradient by minmod of the one-sided differences: a facet seam keeps its crease, but the
  // step where one solid overlaps another (a cliff in the height field) contributes nothing -
  // a central difference there lit a bright false wall along every overlap. The gradients are
  // then softened, not the heights, so the step never leaks back in.
  const H = f.height;
  const gxa = new Float32Array(n);
  const gya = new Float32Array(n);
  const cliff = o.cliff ?? 6;
  for (let y = 0; y < S; y++)
    for (let x = 0; x < S; x++) {
      const k = y * S + x;
      if (f.alpha[k] <= 0.002) continue;
      const h = H[k];
      const dl = x > 0 ? h - H[k - 1] : 0;
      const dr = x < S - 1 ? H[k + 1] - h : 0;
      const du = y > 0 ? h - H[k - S] : 0;
      const dd = y < S - 1 ? H[k + S] - h : 0;
      gxa[k] = minmod(dl, dr, cliff);
      gya[k] = minmod(du, dd, cliff);
    }
  const sr = o.smoothR ?? 1;
  const gxs = sr > 0 ? blur(gxa, S, sr, 1) : gxa;
  const gys = sr > 0 ? blur(gya, S, sr, 1) : gya;
  const hb = aoK > 0 ? blur(f.height, S, o.aoR ?? 6, 2) : null;
  const ab = outlineK > 0 ? blur(f.alpha, S, o.outlineR ?? 2, 1) : null;
  // Self-shadow: march toward the light (up-left diagonal); a taller point there shades this
  // one - clumps shade the canopy below them, a boulder the pebble at its foot.
  const shK = o.selfShadow ?? 0.55;
  let sh: Float32Array | null = null;
  if (shK > 0) {
    sh = new Float32Array(n);
    const steps = o.shadowSteps ?? Math.round(14 * (fullS / 512));
    const rise = (LZ / Math.sqrt(LX * LX + LY * LY)) * 1.4142 * (o.shadowTan ?? 1);
    for (let y = 1; y < S; y++)
      for (let x = 1; x < S; x++) {
        const k = y * S + x;
        if (f.alpha[k] <= 0.002) continue;
        const h = H[k];
        let best = 0;
        const lim = Math.min(steps, x, y);
        for (let st = 1; st <= lim; st++) {
          const e = H[k - st * (S + 1)] - h - st * rise;
          if (e > best) best = e;
        }
        if (best > 0) sh[k] = best > 4 ? 1 : best * 0.25;
      }
    sh = blur(sh, S, 1, 1);
  }
  // generator darkness (crevices, seams): spread a little so it covers the height step it marks
  let db: Float32Array | null = null;
  if (f.dark) {
    db = blur(f.dark, S, o.darkR ?? 1, 2);
    const g = o.darkGain ?? 2.2;
    for (let i = 0; i < n; i++) db[i] = Math.max(f.dark[i], db[i] * g);
  }
  const cv = new PropCanvas(S);
  const shin = o.shininess ?? 32;
  const brushF = fbmField(fullS, 0.045 * (512 / fullS), 2, 11);

  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const k = y * S + x;
      const a = f.alpha[k];
      if (a <= 0.002) continue;
      const gx = gxs[k] * relief;
      const gy = gys[k] * relief;
      const inv = 1 / Math.sqrt(gx * gx + gy * gy + 1);
      const nx = -gx * inv;
      const ny = -gy * inv;
      const nz = inv;
      const d = nx * LX + ny * LY + nz * LZ;
      let t = 0.5 + (d - LZ) * contrast;
      // painterly: soft brush modulation of the light value, grain
      if (brushK > 0) t += (brushF[(y + oy) * fullS + x + ox] - 0.5) * 0.22 * brushK + grain(x + ox, y + oy, seed + 13) * 0.05 * brushK;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      let kr: number;
      let kg: number;
      let kb: number;
      if (t < 0.5) {
        const q = t * 2;
        kr = shadeK[0] + (1 - shadeK[0]) * q;
        kg = shadeK[1] + (1 - shadeK[1]) * q;
        kb = shadeK[2] + (1 - shadeK[2]) * q;
      } else {
        const q = (t - 0.5) * 2;
        kr = 1 + (hiK[0] - 1) * q;
        kg = 1 + (hiK[1] - 1) * q;
        kb = 1 + (hiK[2] - 1) * q;
      }
      let r = f.albedo[k * 3] * kr;
      let g = f.albedo[k * 3 + 1] * kg;
      let b = f.albedo[k * 3 + 2] * kb;
      let dark = 0;
      if (hb) dark += clamp01((hb[k] - f.height[k]) * aoK * 0.08);
      if (db) dark += db[k];
      if (sh) dark += sh[k] * shK;
      if (dark > 0) {
        const m = 1 - clamp01(dark) * 0.75;
        r = r * m + outlineCol[0] * (1 - m) * 0.6;
        g = g * m + outlineCol[1] * (1 - m) * 0.6;
        b = b * m + outlineCol[2] * (1 - m) * 0.6;
      }
      if (ab) {
        const e = clamp01((1 - ab[k]) * 2.2 - 0.1) * outlineK;
        r += (outlineCol[0] - r) * e;
        g += (outlineCol[1] - g) * e;
        b += (outlineCol[2] - b) * e;
      }
      if (f.gloss && f.gloss[k] > 0) {
        let s = nx * HX + ny * HY + nz * HZ;
        s = s < 0 ? 0 : s;
        s *= s; // ^2
        s *= s; // ^4
        s *= s; // ^8
        if (shin >= 16) s *= s;
        if (shin >= 32) s *= s;
        if (shin >= 64) s *= s;
        const sp = s * f.gloss[k] * 255;
        r += sp;
        g += sp;
        b += sp;
      }
      cv.over(k, r, g, b, a > 1 ? 1 : a);
    }
  }
  return cv;
}

/** Write an albedo colour into pixel k. */
export function setAlbedo(f: PaintedFields, k: number, r: number, g: number, b: number): void {
  f.albedo[k * 3] = r;
  f.albedo[k * 3 + 1] = g;
  f.albedo[k * 3 + 2] = b;
}

/** Blend an albedo colour into pixel k by t. */
export function blendAlbedo(f: PaintedFields, k: number, r: number, g: number, b: number, t: number): void {
  const i = k * 3;
  f.albedo[i] += (r - f.albedo[i]) * t;
  f.albedo[i + 1] += (g - f.albedo[i + 1]) * t;
  f.albedo[i + 2] += (b - f.albedo[i + 2]) * t;
}

// ------------------------------------------------------------------------------ geometry helpers

/** A triangle's height plane through three (x, y, z) points: z = a x + b y + c. */
function plane(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, x2: number, y2: number, z2: number): [number, number, number] {
  const ux = x1 - x0;
  const uy = y1 - y0;
  const uz = z1 - z0;
  const vx = x2 - x0;
  const vy = y2 - y0;
  const vz = z2 - z0;
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  if (Math.abs(nz) < 1e-9) return [0, 0, z0];
  const a = -nx / nz;
  const b = -ny / nz;
  return [a, b, z0 - a * x0 - b * y0];
}

/** Local accumulation buffer over a bounding box: weighted heights + coverage for ONE solid
 * (a rock, a bone) before it is laid over the scene in one go. */
export class Solid {
  readonly x0: number;
  readonly y0: number;
  readonly w: number;
  readonly h: number;
  readonly hs: Float32Array;
  readonly ws: Float32Array;
  readonly cov: Float32Array;
  readonly size: number;
  constructor(size: number, minX: number, minY: number, maxX: number, maxY: number) {
    this.size = size;
    this.x0 = Math.max(0, Math.floor(minX) - 1);
    this.y0 = Math.max(0, Math.floor(minY) - 1);
    const x1 = Math.min(size - 1, Math.ceil(maxX) + 1);
    const y1 = Math.min(size - 1, Math.ceil(maxY) + 1);
    this.w = Math.max(1, x1 - this.x0 + 1);
    this.h = Math.max(1, y1 - this.y0 + 1);
    this.hs = new Float32Array(this.w * this.h);
    this.ws = new Float32Array(this.w * this.h);
    this.cov = new Float32Array(this.w * this.h);
  }
  /** Fill a triangle with a height plane (z at each vertex). */
  tri(ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number): void {
    const [pa, pb, pc] = plane(ax, ay, az, bx, by, bz, cx, cy, cz);
    // AA pixels past a thin triangle's edge would extrapolate the plane wildly: clamp to the
    // vertices' range.
    const zlo = Math.min(az, bz, cz);
    const zhi = Math.max(az, bz, cz);
    fillPolygon(this.size, [ax, ay, bx, by, cx, cy], (x, y, c) => {
      const lx = x - this.x0;
      const ly = y - this.y0;
      if (lx < 0 || ly < 0 || lx >= this.w || ly >= this.h) return;
      const i = ly * this.w + lx;
      let z = pa * (x + 0.5) + pb * (y + 0.5) + pc;
      z = z < zlo ? zlo : z > zhi ? zhi : z;
      this.hs[i] += c * z;
      this.ws[i] += c;
    });
  }
  /** Coverage from the outline polygon (exact AA edge, independent of the facet seams). */
  outline(pts: ArrayLike<number>): void {
    fillPolygon(this.size, pts, (x, y, c) => {
      const lx = x - this.x0;
      const ly = y - this.y0;
      if (lx < 0 || ly < 0 || lx >= this.w || ly >= this.h) return;
      const i = ly * this.w + lx;
      if (c > this.cov[i]) this.cov[i] = c;
    });
  }
  /** Lay the solid over the scene: height = z0 + local height where covered, alpha union, albedo
   * from `colour(x, y, localHeight)`. */
  commit(f: PaintedFields, z0: number, colour: (x: number, y: number, h: number, k: number) => void, seam = 0.9): void {
    const S = f.size;
    const W = this.w;
    const H = this.h;
    // Resolve heights; pixels the facets missed (a fold in a jittered ring) take their
    // neighbours' mean, a few sweeps, so they never read as a pit.
    const hl = new Float32Array(W * H);
    const ok = new Uint8Array(W * H);
    let holes = 0;
    for (let i = 0; i < W * H; i++) {
      if (this.ws[i] > 0.3) {
        hl[i] = this.hs[i] / this.ws[i];
        ok[i] = 1;
      } else if (this.cov[i] > 0) holes++;
    }
    for (let sweep = 0; holes > 0 && sweep < 12; sweep++) {
      holes = 0;
      for (let ly = 0; ly < H; ly++)
        for (let lx = 0; lx < W; lx++) {
          const i = ly * W + lx;
          if (ok[i] || this.cov[i] <= 0) continue;
          let s = 0;
          let m = 0;
          if (lx > 0 && ok[i - 1]) { s += hl[i - 1]; m++; }
          if (lx < W - 1 && ok[i + 1]) { s += hl[i + 1]; m++; }
          if (ly > 0 && ok[i - W]) { s += hl[i - W]; m++; }
          if (ly < H - 1 && ok[i + W]) { s += hl[i + W]; m++; }
          if (m > 0) {
            hl[i] = s / m;
            ok[i] = 2;
          } else holes++;
        }
      for (let i = 0; i < W * H; i++) if (ok[i] === 2) ok[i] = 1;
    }
    for (let ly = 0; ly < H; ly++) {
      for (let lx = 0; lx < W; lx++) {
        const i = ly * W + lx;
        const c = this.cov[i];
        if (c <= 0) continue;
        const x = this.x0 + lx;
        const y = this.y0 + ly;
        const k = y * S + x;
        const hh = hl[i];
        const z = z0 + hh;
        const before = f.alpha[k];
        // The solid's own painted outline where it overlaps something already there (its rim
        // over a bigger rock): a dark seam, like FA's per-object outline.
        if (before > 0.3 && seam > 0) {
          const cov = this.cov;
          const rim =
            c < 0.999 ||
            (lx > 0 && cov[i - 1] < 0.5) ||
            (lx < W - 1 && cov[i + 1] < 0.5) ||
            (ly > 0 && cov[i - W] < 0.5) ||
            (ly < H - 1 && cov[i + W] < 0.5);
          if (rim) {
            if (!f.dark) f.dark = new Float32Array(S * S);
            const e = seam * before * (f.height[k] > z ? 1 : 0.6);
            if (e > f.dark[k]) f.dark[k] = e;
          }
        }
        // Occlusion: a solid laid later sits on top - but soft edges keep the AA.
        f.height[k] = f.height[k] + (z - f.height[k]) * c;
        f.alpha[k] = before + c - before * c;
        const r0 = f.albedo[k * 3];
        const g0 = f.albedo[k * 3 + 1];
        const b0 = f.albedo[k * 3 + 2];
        colour(x, y, hh, k);
        if (c < 1 && before > 0) {
          // keep the colour underneath at partial coverage
          f.albedo[k * 3] = r0 + (f.albedo[k * 3] - r0) * c;
          f.albedo[k * 3 + 1] = g0 + (f.albedo[k * 3 + 1] - g0) * c;
          f.albedo[k * 3 + 2] = b0 + (f.albedo[k * 3 + 2] - b0) * c;
        }
      }
    }
  }
}
