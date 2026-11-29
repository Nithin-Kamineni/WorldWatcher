/** Generated floor materials (Plan/05 §4.3 source 3; the user's v1 set, 2026-11-28): grass, dry
 * grass, dirt, mud, sand, rock, cobble, snow, ice, forest floor, swamp, lava; Phase 7 adds the
 * battlemap floors flagstone, wood planks and water.
 *
 * DETERMINISM. Same rule as procgen/landmass.ts: only + - * /, Math.floor/abs/min/max/sqrt and
 * Math.imul. No Math.random, no sin/cos/exp/pow. Every lattice value is an integer hash, so the
 * same (material, size) gives the same bytes on any machine - pinned by golden hashes in
 * materialGen.test.ts. Changing a generator changes every map painted with it: do it on purpose
 * and update the goldens.
 *
 * SEAMLESS. Every noise is periodic over the tile: value noise and Worley cells wrap their lattice
 * coordinates modulo a period that divides the image, so the right edge continues into the left
 * and the bottom into the top. Mipmaps are made on the GPU from the seamless image.
 *
 * Runs in workers/materials.worker.ts (~100-300 ms per 1024² material); pure, so tests run it
 * in node. */
import type { GeneratedMaterialId } from './materials';

export const MATERIAL_TEXTURE_SIZE = 1024;

// ------------------------------------------------------------------------------ noise

/** Integer lattice hash -> uint32 (murmur3-style finaliser). */
export function hash2(x: number, y: number, seed: number): number {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

const INV32 = 1 / 4294967296;
const wrap = (i: number, p: number) => ((i % p) + p) % p;

/** Periodic value noise in [0,1). `px, py` in lattice units; the lattice repeats every `period`. */
export function vnoise(px: number, py: number, period: number, seed: number): number {
  const x0 = Math.floor(px);
  const y0 = Math.floor(py);
  const fx = px - x0;
  const fy = py - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const ix0 = wrap(x0, period);
  const iy0 = wrap(y0, period);
  const ix1 = ix0 + 1 === period ? 0 : ix0 + 1;
  const iy1 = iy0 + 1 === period ? 0 : iy0 + 1;
  const a = hash2(ix0, iy0, seed) * INV32;
  const b = hash2(ix1, iy0, seed) * INV32;
  const c = hash2(ix0, iy1, seed) * INV32;
  const d = hash2(ix1, iy1, seed) * INV32;
  const top = a + (b - a) * sx;
  const bot = c + (d - c) * sx;
  return top + (bot - top) * sy;
}

/** Periodic fBm in [0,1): `u, v` in tile units (0..1), `period` lattice cells across the tile at
 * the first octave, doubling per octave. */
export function fbm(u: number, v: number, period: number, octaves: number, seed: number, gain = 0.5): number {
  let sum = 0;
  let amp = 1;
  let total = 0;
  let p = period;
  for (let o = 0; o < octaves; o++) {
    sum += amp * vnoise(u * p, v * p, p, seed + o * 1013);
    total += amp;
    amp *= gain;
    p *= 2;
  }
  return sum / total;
}

/** Worley result (cell units): nearest and second-nearest feature distance, nearest cell's hash. */
export interface Worley {
  f1: number;
  f2: number;
  id: number;
}

/** Periodic Worley noise: one jittered feature point per cell, `cells` cells across the tile. */
export function worley(u: number, v: number, cells: number, seed: number, jitter = 0.85, out: Worley = { f1: 0, f2: 0, id: 0 }): Worley {
  const px = u * cells;
  const py = v * cells;
  const cx = Math.floor(px);
  const cy = Math.floor(py);
  let d1 = 1e9;
  let d2 = 1e9;
  let id = 0;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const gx = cx + dx;
      const gy = cy + dy;
      const h = hash2(wrap(gx, cells), wrap(gy, cells), seed);
      const h2 = hash2(wrap(gx, cells), wrap(gy, cells), seed + 7919);
      const fx = gx + 0.5 + ((h * INV32) - 0.5) * jitter;
      const fy = gy + 0.5 + ((h2 * INV32) - 0.5) * jitter;
      const ex = fx - px;
      const ey = fy - py;
      const d = ex * ex + ey * ey;
      if (d < d1) {
        d2 = d1;
        d1 = d;
        id = h;
      } else if (d < d2) d2 = d;
    }
  }
  out.f1 = Math.sqrt(d1);
  out.f2 = Math.sqrt(d2);
  out.id = id;
  return out;
}

// ------------------------------------------------------------------------------ colour

type Stop = readonly [t: number, r: number, g: number, b: number];
const rgb = { r: 0, g: 0, b: 0 };

/** Piecewise-linear colour ramp into the shared `rgb` scratch. */
function ramp(stops: readonly Stop[], t: number): typeof rgb {
  if (t <= stops[0][0]) {
    rgb.r = stops[0][1];
    rgb.g = stops[0][2];
    rgb.b = stops[0][3];
    return rgb;
  }
  for (let i = 1; i < stops.length; i++) {
    const s = stops[i];
    if (t <= s[0]) {
      const p = stops[i - 1];
      const k = (t - p[0]) / (s[0] - p[0]);
      rgb.r = p[1] + (s[1] - p[1]) * k;
      rgb.g = p[2] + (s[2] - p[2]) * k;
      rgb.b = p[3] + (s[3] - p[3]) * k;
      return rgb;
    }
  }
  const l = stops[stops.length - 1];
  rgb.r = l[1];
  rgb.g = l[2];
  rgb.b = l[3];
  return rgb;
}

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
/** Triangle wave in 0..1 (a sin-free ripple). */
const tri = (x: number) => {
  const f = x - Math.floor(x);
  return f < 0.5 ? f * 2 : 2 - f * 2;
};

// ------------------------------------------------------------------------------ materials

/** Per-pixel shader: writes rgb (0..255) into the scratch. `x, y` are pixel coords (grain). */
type PixelFn = (u: number, v: number, x: number, y: number, size: number) => void;

const W = { f1: 0, f2: 0, id: 0 };
const W2 = { f1: 0, f2: 0, id: 0 };
/** Per-pixel white grain in -0.5..0.5, periodic because the pixel grid is. */
const grain = (x: number, y: number, seed: number) => hash2(x, y, seed) * INV32 - 0.5;

function shade(k: number): void {
  rgb.r *= k;
  rgb.g *= k;
  rgb.b *= k;
}

function mix(r: number, g: number, b: number, t: number): void {
  rgb.r += (r - rgb.r) * t;
  rgb.g += (g - rgb.g) * t;
  rgb.b += (b - rgb.b) * t;
}

const GRASS: readonly Stop[] = [
  [0, 46, 70, 24],
  [0.45, 82, 116, 44],
  [0.75, 110, 140, 58],
  [1, 150, 160, 78],
];
const DRY: readonly Stop[] = [
  [0, 110, 92, 50],
  [0.5, 160, 144, 82],
  [1, 205, 186, 120],
];

function grassLike(stops: readonly Stop[], seed: number): PixelFn {
  return (u, v, x, y) => {
    const clumps = fbm(u, v, 4, 4, seed);
    const detail = fbm(u, v, 32, 3, seed + 50);
    const blades = vnoise(u * 256, v * 512, 256, seed + 90); // stretched: reads as blades
    ramp(stops, clamp01(clumps * 0.9 + detail * 0.35 + blades * 0.25 - 0.25));
    shade(0.88 + 0.24 * blades + 0.1 * grain(x, y, seed));
  };
}

const MATERIAL_FNS: Record<GeneratedMaterialId, PixelFn> = {
  grass: grassLike(GRASS, 11),
  'dry-grass': grassLike(DRY, 23),
  dirt: (u, v, x, y) => {
    const n = fbm(u, v, 6, 5, 31);
    ramp([[0, 86, 64, 42], [0.5, 124, 97, 67], [1, 160, 130, 92]], n);
    worley(u, v, 48, 37, 0.9, W);
    if (W.f1 < 0.22) mix(150, 135, 112, (0.22 - W.f1) * 3); // pebbles
    shade(0.9 + 0.2 * fbm(u, v, 64, 2, 39) + 0.12 * grain(x, y, 33));
  },
  mud: (u, v, x, y) => {
    const n = fbm(u, v, 4, 5, 41);
    ramp([[0, 50, 37, 26], [0.6, 78, 60, 43], [1, 102, 82, 60]], n);
    const wet = smooth(0.55, 0.7, fbm(u, v, 3, 3, 43));
    mix(44, 40, 36, wet * 0.6); // puddles
    const gloss = smooth(0.55, 0.85, fbm(u, v, 48, 2, 47)) * wet;
    mix(120, 118, 112, gloss * 0.35);
    shade(0.94 + 0.08 * grain(x, y, 49));
  },
  sand: (u, v, x, y) => {
    const warp = fbm(u, v, 4, 3, 51);
    const ripple = tri(v * 28 + u * 6 + warp * 3);
    const n = fbm(u, v, 8, 4, 53);
    ramp([[0, 186, 160, 112], [0.5, 212, 190, 138], [1, 232, 214, 168]], clamp01(n * 0.8 + ripple * 0.3));
    shade(0.93 + 0.07 * ripple + 0.14 * grain(x, y, 55));
  },
  rock: (u, v, x, y) => {
    const n = fbm(u, v, 5, 6, 61, 0.55);
    ramp([[0, 82, 80, 76], [0.5, 125, 122, 116], [1, 170, 166, 158]], n);
    worley(u, v, 10, 63, 0.9, W);
    const crack = smooth(0.0, 0.07, W.f2 - W.f1);
    shade(0.55 + 0.45 * crack);
    worley(u, v, 40, 65, 0.9, W2);
    shade(0.95 + 0.05 * smooth(0, 0.1, W2.f2 - W2.f1) + 0.08 * grain(x, y, 67));
  },
  cobble: (u, v, x, y) => {
    worley(u, v, 12, 71, 0.75, W);
    const tone = (W.id >>> 8) * (1 / 16777216);
    const n = fbm(u, v, 16, 3, 73);
    ramp([[0, 96, 92, 86], [0.5, 128, 124, 116], [1, 156, 150, 140]], clamp01(tone * 0.6 + n * 0.5));
    const edge = W.f2 - W.f1;
    const dome = clamp01(1 - W.f1 * 1.1);
    shade(0.78 + 0.3 * dome);
    if (edge < 0.12) {
      const g = smooth(0.03, 0.12, edge); // grout
      rgb.r = rgb.r * g + 58 * (1 - g);
      rgb.g = rgb.g * g + 54 * (1 - g);
      rgb.b = rgb.b * g + 48 * (1 - g);
    }
    shade(0.94 + 0.1 * grain(x, y, 75));
  },
  snow: (u, v, x, y) => {
    const n = fbm(u, v, 4, 5, 81);
    ramp([[0, 196, 208, 224], [0.5, 228, 234, 242], [1, 248, 250, 252]], n);
    const sparkle = hash2(x, y, 83) * INV32;
    if (sparkle > 0.996) mix(255, 255, 255, 0.8);
    shade(0.97 + 0.03 * fbm(u, v, 32, 2, 85));
  },
  ice: (u, v, x, y) => {
    const n = fbm(u, v, 3, 5, 91);
    ramp([[0, 120, 168, 196], [0.5, 165, 206, 224], [1, 214, 236, 244]], n);
    worley(u, v, 6, 93, 0.9, W);
    const crack = 1 - smooth(0, 0.035, W.f2 - W.f1);
    mix(240, 250, 255, crack * 0.7);
    worley(u, v, 24, 95, 0.9, W2);
    mix(232, 244, 250, (1 - smooth(0, 0.03, W2.f2 - W2.f1)) * 0.25);
    shade(0.97 + 0.06 * grain(x, y, 97));
  },
  'forest-floor': (u, v, x, y) => {
    const n = fbm(u, v, 6, 5, 101);
    ramp([[0, 44, 32, 20], [0.5, 72, 56, 36], [1, 98, 78, 50]], n);
    worley(u, v, 64, 103, 0.95, W);
    if (W.f1 < 0.38) {
      const pick = (W.id >>> 4) % 5;
      const k = (0.38 - W.f1) * 2.6;
      if (pick === 0) mix(150, 84, 34, k); // orange leaf
      else if (pick === 1) mix(112, 60, 30, k); // brown leaf
      else if (pick === 2) mix(84, 96, 40, k * 0.8); // green leaf
      else if (pick === 3) mix(128, 104, 60, k * 0.7); // twig
    }
    shade(0.86 + 0.24 * fbm(u, v, 24, 2, 105) + 0.1 * grain(x, y, 107));
  },
  swamp: (u, v, x, y) => {
    const n = fbm(u, v, 4, 5, 111);
    ramp([[0, 46, 52, 30], [0.5, 66, 76, 42], [1, 92, 98, 56]], n);
    const water = smooth(0.5, 0.58, fbm(u, v, 3, 4, 113));
    mix(30, 46, 40, water * 0.85);
    const algae = smooth(0.55, 0.75, fbm(u, v, 64, 2, 115)) * water;
    mix(84, 110, 44, algae * 0.7);
    shade(0.93 + 0.1 * grain(x, y, 117));
  },
  // ramp() returns the shared scratch: take the glow out before ramping the crust.
  lava: (u, v, x, y) => {
    worley(u, v, 8, 121, 0.9, W);
    const edge = W.f2 - W.f1;
    const n = fbm(u, v, 8, 4, 123);
    const heat = 1 - smooth(0, 0.16 + 0.1 * n, edge);
    ramp([[0, 160, 32, 8], [0.5, 240, 96, 16], [1, 255, 214, 96]], heat);
    const gr = rgb.r;
    const gg = rgb.g;
    const gb = rgb.b;
    ramp([[0, 34, 18, 14], [0.6, 62, 30, 20], [1, 92, 44, 26]], n);
    const k = heat * heat;
    rgb.r = rgb.r * (1 - k) + gr * k;
    rgb.g = rgb.g * (1 - k) + gg * k;
    rgb.b = rgb.b * (1 - k) + gb * k;
    shade(0.94 + 0.1 * grain(x, y, 125));
  },
  // Phase 7 battlemap floors (Plan/05 §4.3 step 3). Brick-bond layouts wrap because the row
  // count divides the tile and each row's offset is a hash of the WRAPPED row index.
  flagstone: (u, v, x, y) => {
    const R = 6;
    const C = 4;
    // A slight periodic warp: hand-cut, not ruled.
    const wu = u + (fbm(u, v, 8, 2, 131) - 0.5) * 0.014;
    const wv = v + (fbm(u, v, 8, 2, 133) - 0.5) * 0.014;
    const ry = wv * R;
    const row = Math.floor(ry);
    const fy = ry - row;
    const rowW = wrap(row, R);
    const rx = wu * C + hash2(rowW, 0, 135) * INV32;
    const col = Math.floor(rx);
    const fx = rx - col;
    const id = hash2(wrap(col, C), rowW, 137);
    const tone = (id >>> 8) * (1 / 16777216);
    const n = fbm(u, v, 16, 4, 139);
    ramp([[0, 92, 88, 82], [0.5, 124, 118, 108], [1, 152, 146, 134]], clamp01(tone * 0.55 + n * 0.6 - 0.1));
    // Distance to the stone's edge, tile units (stones are 1/C wide, 1/R tall).
    const d = Math.min(Math.min(fx, 1 - fx) / C, Math.min(fy, 1 - fy) / R);
    shade(0.8 + 0.2 * smooth(0.004, 0.03, d)); // worn, rounded edges
    worley(u, v, 18, 141, 0.9, W);
    const crack = (1 - smooth(0, 0.025, W.f2 - W.f1)) * (((W.id >>> 3) & 3) === 0 ? 1 : 0);
    mix(70, 66, 60, crack * 0.45);
    if (d < 0.007) {
      const g = smooth(0.002, 0.007, d); // mortar
      rgb.r = rgb.r * g + 54 * (1 - g);
      rgb.g = rgb.g * g + 50 * (1 - g);
      rgb.b = rgb.b * g + 45 * (1 - g);
    }
    shade(0.94 + 0.1 * grain(x, y, 143));
  },
  planks: (u, v, x, y) => {
    const P = 8;
    const C = 2;
    const ry = v * P;
    const row = Math.floor(ry);
    const fy = ry - row;
    const rowW = wrap(row, P);
    const rx = u * C + hash2(rowW, 0, 151) * INV32;
    const col = Math.floor(rx);
    const fx = rx - col;
    const id = hash2(wrap(col, C), rowW, 153);
    const tone = (id >>> 8) * (1 / 16777216);
    // Grain runs along the board: lattice 32 across x, 512 down y (both multiples of the period).
    const fine = vnoise(u * 32, v * 512, 32, 155 + (id & 7));
    const rings = tri(fy * 3 + fbm(u, v, 4, 3, 157) * 2.5 + tone * 5);
    ramp([[0, 88, 56, 32], [0.5, 126, 84, 48], [1, 160, 112, 66]], clamp01(tone * 0.45 + rings * 0.3 + fine * 0.3 - 0.05));
    const dy = Math.min(fy, 1 - fy) / P;
    const dx = Math.min(fx, 1 - fx) / C;
    shade(0.82 + 0.18 * smooth(0.002, 0.012, dy)); // the board's rounded long edges
    if (dy < 0.003 || dx < 0.0025) shade(0.35 + 0.4 * smooth(0.0005, 0.003, Math.min(dy, dx * 1.2))); // gaps
    // Two nails at each board end.
    const ex = ((fx < 0.5 ? fx : 1 - fx) - 0.014) / C; // tile units from the nail line
    const ey = (Math.abs(fy - 0.5) - 0.25) / P;
    const nail = Math.sqrt(ex * ex + ey * ey);
    if (nail < 0.0026) mix(46, 42, 40, 0.85 * (1 - smooth(0.0016, 0.0026, nail)));
    shade(0.9 + 0.14 * fbm(u, v, 8, 3, 159) + 0.08 * grain(x, y, 161)); // wear
  },
  water: (u, v, x, y) => {
    const n = fbm(u, v, 3, 4, 171);
    ramp([[0, 22, 60, 82], [0.5, 32, 84, 108], [1, 50, 114, 132]], n);
    const wu = u + (fbm(u, v, 4, 2, 173) - 0.5) * 0.05;
    const wv = v + (fbm(u, v, 4, 2, 175) - 0.5) * 0.05;
    worley(wu, wv, 9, 177, 0.9, W);
    const c1 = 1 - smooth(0, 0.09, W.f2 - W.f1);
    worley(wu, wv, 22, 179, 0.9, W2);
    const c2 = 1 - smooth(0, 0.06, W2.f2 - W2.f1);
    mix(150, 200, 210, c1 * 0.32 + c2 * 0.14); // caustic ripples
    shade(0.97 + 0.05 * grain(x, y, 181));
  },
};

/** Generate one material as straight RGBA8 (alpha 255), `size`² (a power of two >= 64). */
export function generateMaterial(id: GeneratedMaterialId, size = MATERIAL_TEXTURE_SIZE): Uint8ClampedArray {
  const fn = MATERIAL_FNS[id];
  if (!fn) throw new Error(`No generated material "${id}"`);
  const out = new Uint8ClampedArray(size * size * 4);
  const inv = 1 / size;
  let o = 0;
  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) * inv;
    for (let x = 0; x < size; x++) {
      fn((x + 0.5) * inv, v, x, y, size);
      out[o] = rgb.r;
      out[o + 1] = rgb.g;
      out[o + 2] = rgb.b;
      out[o + 3] = 255;
      o += 4;
    }
  }
  return out;
}

/** FNV-1a over bytes - the golden hash. */
export function bytesHash(b: ArrayLike<number>): string {
  let h = 2166136261;
  for (let i = 0; i < b.length; i++) h = Math.imul(h ^ b[i], 16777619);
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** Mean colour as "#rrggbb" (the flat stand-in). */
export function meanColour(rgba: ArrayLike<number>): string {
  let r = 0;
  let g = 0;
  let b = 0;
  const n = rgba.length / 4;
  for (let i = 0; i < rgba.length; i += 4) {
    r += rgba[i];
    g += rgba[i + 1];
    b += rgba[i + 2];
  }
  const hex = (x: number) => Math.round(x / n).toString(16).padStart(2, '0');
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}
