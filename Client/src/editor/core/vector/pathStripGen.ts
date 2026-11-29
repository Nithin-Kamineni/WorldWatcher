/** The 5 generated textured path styles (Phase 5, Plan/03 §7; Inkarnate-style, offered on both
 * atlas and battlemap): dirt road, cobblestone, stream, cliff edge, stone wall.
 *
 * Each is ONE strip: `period x height` px, u along the path, v across it (0 = left of travel,
 * 1 = right). The path renderer tiles it along the curve exactly like Wonderdraft's path strips
 * (render/PathRenderer.ts), tinted by the path colour (multiply: white keeps the strip's own
 * colours; the road is drawn light so the battlemap default "#8a6f4e" reads as a dirt road).
 *
 * DETERMINISM: the rules of paint/materialGen.ts - only + - * /, floor/abs/min/max/sqrt and
 * Math.imul, every value an integer hash; same (style, height) = same bytes anywhere, pinned by
 * golden hashes in pathStripGen.test.ts. SEAMLESS along u: every noise lattice wraps with a
 * period that divides the strip's width. Alpha is soft at v = 0 and 1 (broken by noise), so a
 * textured path has no hard rim. Straight (not premultiplied) RGBA8. ~1-3 ms per strip at 128 px
 * tall, so it runs on the main thread. Pure. */
import { PATH_STYLE_INFO, type PathStyle, type TexturedPathStyle } from '../document/vector';
import { hash2, vnoise, worley } from '../paint/materialGen';
import { dashIntervals } from './dash';

/** Strip height, px (the period is `PATH_STYLE_INFO[style].period x` this). */
export const PATH_STRIP_HEIGHT = 128;

export interface PathStrip {
  width: number;
  height: number;
  /** Straight RGBA8. */
  data: Uint8ClampedArray<ArrayBuffer>;
}

const INV32 = 1 / 4294967296;
const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const tri = (x: number) => {
  const f = x - Math.floor(x);
  return f < 0.5 ? f * 2 : 2 - f * 2;
};

/** Scratch output of a pixel function: straight colour 0..255 and alpha 0..1. */
const px = { r: 0, g: 0, b: 0, a: 0 };
function set(r: number, g: number, b: number, a: number): void {
  px.r = r;
  px.g = g;
  px.b = b;
  px.a = a;
}

/** A pixel: U = 0..P (path widths along), V = 0..1 (across), P = period in widths, x/y = pixel. */
type StripFn = (U: number, V: number, P: number, x: number, y: number) => void;

/** Periodic fBm along U (period P widths), `c` lattice cells per width at the first octave. */
function fbmU(U: number, V: number, P: number, c: number, octaves: number, seed: number): number {
  let sum = 0;
  let amp = 1;
  let total = 0;
  let cc = c;
  for (let o = 0; o < octaves; o++) {
    sum += amp * vnoise(U * cc, V * cc, P * cc, seed + o * 1013);
    total += amp;
    amp *= 0.5;
    cc *= 2;
  }
  return sum / total;
}

/** Soft, noise-broken edge alpha: 0 at the rim, 1 inside. `inset` = where it is fully on. */
function edgeAlpha(U: number, V: number, P: number, inset: number, seed: number, rough = 0.1): number {
  const e = V < 0.5 ? V : 1 - V;
  const n = fbmU(U, V < 0.5 ? 0 : 7, P, 3, 3, seed) - 0.5;
  // The noise moves the edge in and out; the second factor keeps the outermost rows clear anyway.
  return smooth(0.01, inset, e + n * rough) * smooth(0, 0.03, e);
}

const grain = (x: number, y: number, seed: number) => hash2(x, y, seed) * INV32 - 0.5;

const W = { f1: 0, f2: 0, id: 0 };

const STRIP_FNS: Record<TexturedPathStyle, StripFn> = {
  // Light packed dirt with two wheel ruts and scattered pebbles (multiplied by the path colour).
  road: (U, V, P, x, y) => {
    const n = fbmU(U, V, P, 3, 4, 301);
    const rut = 2 - smooth(0, 0.09, Math.abs(V - 0.32)) - smooth(0, 0.09, Math.abs(V - 0.68));
    const ruts = clamp01(rut) * (0.6 + 0.4 * fbmU(U, V, P, 6, 2, 311));
    let k = 0.8 + 0.3 * n - 0.18 * ruts + 0.08 * grain(x, y, 317);
    worley(U / P, V / P, P * 10, 331, 0.9, W);
    if (W.f1 < 0.16) k += ((W.id * INV32) < 0.5 ? -0.12 : 0.08) * (1 - W.f1 / 0.16);
    const tone = 0.5 + 0.5 * fbmU(U, V, P, 1.5, 2, 337);
    set(255 * k, (238 + 8 * tone) * k, (214 + 14 * tone) * k, edgeAlpha(U, V, P, 0.16, 347, 0.14));
  },
  // Rounded stones (Worley cells, 3.5 across) in dark mortar; each stone its own grey-brown.
  cobble: (U, V, P, x, y) => {
    worley(U / P, V / P, P * 4, 401, 0.8, W);
    const h = W.id * INV32;
    const edge = W.f2 - W.f1;
    const stone = smooth(0.04, 0.14, edge);
    const dome = 1 - 0.35 * clamp01(W.f1 / 0.7);
    const n = fbmU(U, V, P, 8, 3, 409);
    const base = 150 + 50 * h;
    const k = (0.75 + 0.25 * n) * dome * (0.96 + 0.08 * grain(x, y, 413));
    const r = base * k * stone + 62 * (1 - stone);
    const g = (base - 6 + 8 * h) * k * stone + 56 * (1 - stone);
    const b = (base - 14 + 4 * h) * k * stone + 48 * (1 - stone);
    set(r, g, b, edgeAlpha(U, V, P, 0.08, 419, 0.05));
  },
  // Clear blue water with streaks along the flow, darker deep middle, muddy banks.
  stream: (U, V, P, x, y) => {
    const streak = vnoise(U * 2, V * 24, P * 2, 503); // stretched along u: reads as current
    const n = fbmU(U, V, P, 2, 3, 509);
    const depth = 1 - Math.abs(V - 0.5) * 2; // 1 in the middle
    const bank = 1 - smooth(0.06, 0.26, Math.min(V, 1 - V) + (n - 0.5) * 0.1);
    let r = 70 + 40 * (1 - depth) + 40 * streak * 0.6;
    let g = 132 + 40 * (1 - depth) + 50 * streak * 0.6;
    let b = 170 + 30 * (1 - depth) + 40 * streak * 0.6;
    const k = 0.96 + 0.06 * grain(x, y, 521);
    r = (r * (1 - bank) + 120 * bank) * k;
    g = (g * (1 - bank) + 104 * bank) * k;
    b = (b * (1 - bank) + 78 * bank) * k;
    set(r, g, b, edgeAlpha(U, V, P, 0.1, 523, 0.12));
  },
  // One-sided: rock face on the left (v < 0.55) with strata across the path, an inked lip, and
  // a shadow falling off to the right.
  cliff: (U, V, P, x, y) => {
    const n = fbmU(U, V, P, 4, 4, 601);
    const lip = 0.55 + (n - 0.5) * 0.12;
    if (V < lip) {
      const strata = tri(U * 6 + fbmU(U, V, P, 2, 2, 607) * 2); // ridges across the line
      const drop = smooth(0, lip, V); // darker toward the lip
      const k = (0.9 - 0.35 * drop + 0.16 * strata - 0.08 + 0.1 * n) * (0.95 + 0.1 * grain(x, y, 611));
      const ink = smooth(lip - 0.05, lip, V);
      const r = (146 * k) * (1 - ink) + 40 * ink;
      const g = (132 * k) * (1 - ink) + 34 * ink;
      const b = (116 * k) * (1 - ink) + 30 * ink;
      set(r, g, b, smooth(0.0, 0.08, V + (n - 0.5) * 0.08));
    } else {
      const fall = 1 - smooth(lip, 0.95, V);
      set(30, 26, 24, 0.55 * fall * fall);
    }
  },
  // Two courses of dressed stone blocks, staggered, with dark mortar and an inked outline.
  wall: (U, V, P, x, y) => {
    const top = 0.1;
    const bot = 0.9;
    if (V < top - 0.04 || V > bot + 0.04) {
      set(40, 36, 32, 0);
      return;
    }
    const course = V < 0.5 ? 0 : 1;
    const blocks = 2; // per width
    const bu = U * blocks + course * 0.5;
    const bi = Math.floor(bu);
    const fu = bu - bi;
    const fv = course === 0 ? (V - top) / (0.5 - top) : (V - 0.5) / (bot - 0.5);
    const h = hash2(((bi % (P * blocks)) + P * blocks) % (P * blocks), course, 701) * INV32;
    const m = Math.min(Math.min(fu, 1 - fu) * 2.2, Math.min(fv, 1 - fv));
    const mortar = 1 - smooth(0.03, 0.09, m);
    const n = fbmU(U, V, P, 6, 3, 709);
    const k = (0.8 + 0.2 * h + 0.12 * (n - 0.5)) * (0.96 + 0.08 * grain(x, y, 713));
    const outline = 1 - smooth(0.0, 0.03, Math.min(V - (top - 0.04), bot + 0.04 - V));
    const ink = Math.max(mortar, outline);
    set(160 * k * (1 - ink) + 46 * ink, 152 * k * (1 - ink) + 42 * ink, 140 * k * (1 - ink) + 38 * ink, smooth(-0.04, 0.0, Math.min(V - top, bot - V)));
  },
};

/** The flat stand-in drawn until a style's real strip has loaded (or when the art is missing):
 * white, 16 px tall, the style's period wide; dashed styles keep their gaps (vector/dash.ts's
 * `dashIntervals`), so a dashed road never shows as a solid line, even for a frame. */
export function fallbackPathStrip(style: PathStyle): PathStrip {
  const height = 16;
  const width = Math.max(1, Math.round(PATH_STYLE_INFO[style].period * height));
  const data = new Uint8ClampedArray(width * height * 4);
  // dashIntervals at width 16 over one period = the on-spans in strip px.
  const on = dashIntervals(style, height, width);
  const col = new Float32Array(width);
  for (const [a, b] of on) for (let x = Math.floor(a); x < Math.ceil(b) && x < width; x++) col[x] = Math.min(1, Math.min(x + 1, b) - Math.max(x, a));
  for (let y = 0; y < height; y++) {
    const rim = y === 0 || y === height - 1 ? 0.5 : 1;
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      data[o] = data[o + 1] = data[o + 2] = 255;
      data[o + 3] = 255 * rim * col[x];
    }
  }
  return { width, height, data };
}

/** One textured style's strip. `height` must be >= 8; width = round(period x height). */
export function generatePathStrip(style: TexturedPathStyle, height = PATH_STRIP_HEIGHT): PathStrip {
  const fn = STRIP_FNS[style];
  if (!fn) throw new Error(`No generated path style "${style}"`);
  const P = PATH_STYLE_INFO[style].period;
  const width = Math.max(1, Math.round(P * height));
  const data = new Uint8ClampedArray(width * height * 4);
  const inv = 1 / height;
  let o = 0;
  for (let y = 0; y < height; y++) {
    const V = (y + 0.5) * inv;
    for (let x = 0; x < width; x++) {
      fn((x + 0.5) * inv, V, P, x, y);
      data[o] = px.r;
      data[o + 1] = px.g;
      data[o + 2] = px.b;
      data[o + 3] = clamp01(px.a) * 255;
      o += 4;
    }
  }
  return { width, height, data };
}
