/** Splat maths (Plan/04 §3.5 `splat`): how the texture brush changes material weights, how the
 * shader blends them with noise-broken edges, and the per-cell random tiling transform. Pure; the
 * GLSL / WGSL in engine/shaders/splat.ts mirrors `blendWeights`, `cellHash` and `cellTransform`
 * line for line (splat.test.ts pins the TS side).
 *
 * WEIGHTS. A texture-paint layer keeps one R8 weight per material slot (0..255). Their sum is the
 * layer's coverage (alpha) and never exceeds 255. Painting material k with effective alpha t
 * (0..1) moves every pixel toward "all k":
 *     w_k' = w_k + (255 - w_k) * t        w_j' = w_j * (1 - t)   (j != k)
 * which keeps the sum <= 255 exactly: sum' = 255 t + sum (1 - t). Erasing scales every weight by
 * (1 - t). Both are computed from the weights at the START of the stroke and the stroke's own
 * accumulated coverage, so going over the same spot twice in one stroke never exceeds the brush
 * opacity (Photoshop semantics: flow accumulates up to opacity). */

// ------------------------------------------------------------------------------ brush

/** Accumulate a dab into the stroke's coverage: s' = s + (1 - s) * d (0..1 each). */
export function accumulate(coverage: number, dab: number): number {
  return coverage + (1 - coverage) * dab;
}

/** New weights for one pixel. `base` = stroke-start weights per slot (0..255, sum <= 255 - larger
 * sums are normalised first), `k` = the slot being painted (-1 = erase), `t` = effective alpha
 * 0..1. Writes into `out` (same length) and returns it. Integer result, sum <= 255 guaranteed:
 * the others are floored and k takes at most what is left. */
export function splatPixel(base: ArrayLike<number>, k: number, t: number, out: number[] | Uint8Array): number[] | Uint8Array {
  const n = base.length;
  let sum = 0;
  for (let j = 0; j < n; j++) sum += base[j];
  const norm = sum > 255 ? 255 / sum : 1;
  const keep = 1 - (t < 0 ? 0 : t > 1 ? 1 : t);
  let others = 0;
  for (let j = 0; j < n; j++) {
    if (j === k) continue;
    const w = Math.floor(base[j] * norm * keep);
    out[j] = w;
    others += w;
  }
  if (k >= 0 && k < n) {
    const b = base[k] * norm;
    const w = Math.round(b + (255 - b) * (1 - keep));
    out[k] = Math.min(w, 255 - others);
  }
  return out;
}

// ------------------------------------------------------------------------------ shader blend

/** Edge-noise blend (height blending), mirrored by the shader:
 *   A   = min(1, sum w)                         coverage, untouched by the noise
 *   h_k = w_k + edge * (n_k - 0.5)   (w_k > 0)  each material's noisy "height"
 *   v_k = max(0, h_k - (max h - band))          only the top ones within `band` survive
 *   out = v * A / sum v                         renormalised to the coverage
 * One material alone stays pure; where two meet the noise decides which shows, softened by
 * `band` - grass -> sand -> mud reads as a broken, soft edge instead of a gradient. */
export function blendWeights(w: ArrayLike<number>, noise: ArrayLike<number>, edge: number, band: number, out: number[] = []): number[] {
  const n = w.length;
  let A = 0;
  let maxH = -1e9;
  for (let k = 0; k < n; k++) {
    A += w[k];
    if (w[k] > 0) {
      const h = w[k] + edge * (noise[k] - 0.5);
      if (h > maxH) maxH = h;
    }
  }
  if (A > 1) A = 1;
  let sv = 0;
  for (let k = 0; k < n; k++) {
    const v = w[k] > 0 ? Math.max(0, w[k] + edge * (noise[k] - 0.5) - (maxH - band)) : 0;
    out[k] = v;
    sv += v;
  }
  const s = sv > 0 ? A / sv : 0;
  for (let k = 0; k < n; k++) out[k] *= s;
  out.length = n;
  return out;
}

// ------------------------------------------------------------------------------ tiling

/** uint32 hash of an integer cell (lowbias32-style), identical in GLSL/WGSL (uint arithmetic). */
export function cellHash(cx: number, cy: number, seed: number): number {
  let h = (Math.imul(cx | 0, 0x8da6b343) ^ Math.imul(cy | 0, 0xd8163841) ^ Math.imul(seed | 0, 0xcb1ab31f)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

export interface CellTransform {
  /** Rotation in turns, 0..1. */
  turn: number;
  /** Scale, CELL_SCALE_MIN..CELL_SCALE_MAX. */
  scale: number;
  /** Texture offset in repeats, 0..1. */
  ox: number;
  oy: number;
}

/** Added to cell coordinates before hashing, so the shaders' int -> uint conversion never sees a
 * negative cell (the left/top edge cells are -1). */
export const CELL_OFFSET = 65536;

export const CELL_SCALE_MIN = 0.8;
export const CELL_SCALE_MAX = 1.25;
/** Half-width of the cross-fade between neighbouring cells, in cell units (0..0.5). Narrow so most
 * pixels take ONE sample per material; only the seams take two (or four at corners). */
export const CELL_BLEND = 0.18;

/** The random rotation / scale / offset of tiling cell (cx, cy) for material slot `seed`. */
export function cellTransform(cx: number, cy: number, seed: number): CellTransform {
  const h = cellHash(cx + CELL_OFFSET, cy + CELL_OFFSET, seed);
  return {
    turn: (h & 0xff) / 256,
    scale: CELL_SCALE_MIN + (CELL_SCALE_MAX - CELL_SCALE_MIN) * (((h >>> 8) & 0xff) / 255),
    ox: ((h >>> 16) & 0xff) / 256,
    oy: ((h >>> 24) & 0xff) / 256,
  };
}

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Which cells a point (in cell units) samples, and how much of each: the four cells whose
 * centres surround it, cross-faded only within CELL_BLEND of a seam. Weights sum to 1. */
export function cellBlend(px: number, py: number): Array<{ cx: number; cy: number; w: number }> {
  const qx = px - 0.5;
  const qy = py - 0.5;
  const ix = Math.floor(qx);
  const iy = Math.floor(qy);
  const bx = smooth(0.5 - CELL_BLEND, 0.5 + CELL_BLEND, qx - ix);
  const by = smooth(0.5 - CELL_BLEND, 0.5 + CELL_BLEND, qy - iy);
  const out = [
    { cx: ix, cy: iy, w: (1 - bx) * (1 - by) },
    { cx: ix + 1, cy: iy, w: bx * (1 - by) },
    { cx: ix, cy: iy + 1, w: (1 - bx) * by },
    { cx: ix + 1, cy: iy + 1, w: bx * by },
  ];
  return out.filter((c) => c.w > 0);
}
