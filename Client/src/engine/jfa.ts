/** Jump-flooding distance field (Plan/04 §3.5 `jfa`, §4.1) - the algorithm, in plain TS.
 *
 * The GPU runs this exact schedule (`shaders/jfa.ts`, `GpuDistanceField.ts`); this module is its
 * reference, the thing the unit tests compare against the exact EDT, and what the startup
 * self-test checks the GPU's output against. Keep the three in step.
 *
 * INPUT is a COVERAGE grid (0..255 per texel, land = >= 128), not a binary one: the land mask
 * downsampled by averaging. That is what fixes the stair-stepped ripple rings (checklist ED0a,
 * ED1a). The old field thresholded the mask to 1:4 squares and measured distances to those
 * squares, so every ring traced a staircase. Here each boundary texel's seed is placed where the
 * coverage crosses 0.5, so the seeds lie on a smooth curve at sub-texel precision.
 *
 *   1. seed    - a texel whose land/sea differs from a 4-neighbour gets a seed where coverage
 *                crosses 0.5, interpolated linearly toward that neighbour along each axis
 *                (`axisCrossing`); with a crossing on both axes, the foot of the perpendicular on
 *                the line through the two (`seedOffset`). Exact for a straight soft edge, the
 *                texel boundary for a hard one. (A gradient Newton step was tried first: from a
 *                saturated texel it overshoots - measured 0.47 texel on a soft disc.)
 *   2. jump    - steps K, K/2, ..., 1, then 1 again ("JFA+1"). K = the smallest power of two
 *                >= the field range in texels, because nothing past the range is ever drawn:
 *                a bounded flood reaches 2K-1 texels, which is enough, in log2(K)+1 passes
 *                instead of log2(gridSize)+1.
 *   3. resolve - signed distance to the nearest seed in world px, + = sea, clamped to
 *                ±FIELD_RANGE_WORLD. A texel with no seed in reach is ±range by its own side.
 *
 * INCREMENTAL. A brush stroke changes a few tiles, so a run can be limited to rects
 * (`jfaRegions`): seeds are re-derived over the changed rect + 1, the flood runs over that + the
 * flood's reach (sum of the steps), and the field is resolved over that + the range. The two seed
 * buffers are kept between runs and NOT cleared - that is safe because a seed stored at any texel
 * lies within the reach of it (each pass moves a seed at most `step` per axis), so a texel outside
 * the flood rect can only hold seeds from outside the changed rect, which are still valid. Inside
 * the flood rect both buffers are fully rewritten. `jfa.test.ts` checks incremental == full.
 *
 * Seeds are packed into one u32: x and y in 16-bit fixed point (`fixedPointScale`), 0xFFFFFFFF =
 * none. Same bits in the WebGPU storage buffers and the WebGL2 R32UI textures.
 *
 * WRAP (Plan/10 GLB7, globe maps). `wrapX` > 0 = the grid wraps left-right with that period in
 * texels (canvas width / world px per texel; columns past it are the tile overhang beyond the
 * canvas). Then a seed's x neighbour at the seam is the other edge, the jump reads columns modulo
 * the period, seed x is stored modulo the period, and every x distance is the shorter way round
 * (`wrapDx`). An incremental run whose rects reach either edge widens to the whole width. 0 = flat,
 * the exact code path as before.
 *
 * Pure: no DOM, no GPU. `jfa.test.ts`. */
import { FIELD_RANGE_WORLD } from './distanceField';

export const NO_SEED = 0xffffffff;

/** A half-open texel rect. */
export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export const fullRect = (width: number, height: number): Rect => ({ x0: 0, y0: 0, x1: width, y1: height });

const grow = (r: Rect, by: number, w: number, h: number): Rect => ({
  x0: Math.max(0, r.x0 - by),
  y0: Math.max(0, r.y0 - by),
  x1: Math.min(w, r.x1 + by),
  y1: Math.min(h, r.y1 + by),
});

export const rectArea = (r: Rect): number => Math.max(0, r.x1 - r.x0) * Math.max(0, r.y1 - r.y0);

export function unionRect(a: Rect | null, b: Rect | null): Rect | null {
  if (!a) return b;
  if (!b) return a;
  return { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) };
}

/** Fixed-point units per texel for packed seed coordinates: the largest power of two (at most
 * 256) that keeps `size * scale` under 0xFFFF. 1/16 texel at 2048, 1/8 at 4096. */
export function fixedPointScale(width: number, height: number): number {
  const max = Math.max(width, height, 1);
  let scale = 1;
  while (scale < 256 && max * scale * 2 < 0xffff) scale *= 2;
  return scale;
}

/** The jump steps for a field `rangeTexels` deep: K, K/2, ..., 1, 1. */
export function jfaSteps(rangeTexels: number): number[] {
  let k = 1;
  while (k < rangeTexels) k *= 2;
  const steps: number[] = [];
  for (let s = k; s >= 1; s >>= 1) steps.push(s);
  steps.push(1);
  return steps;
}

/** The rects a run over `changed` (coverage texels) must cover; null = the whole grid.
 *   seeds   - where seeds can differ (a seed reads its 4-neighbours' coverage)
 *   process - where the flood runs: seeds + the flood's reach
 *   output  - where the field can differ: seeds + the range; x0/x1 even (WebGPU writes texel pairs) */
export function jfaRegions(changed: Rect | null, width: number, height: number, worldPerTexel: number, wrapX = 0): { seeds: Rect; process: Rect; output: Rect } {
  if (!changed) {
    const all = fullRect(width, height);
    return { seeds: all, process: all, output: all };
  }
  const reach = jfaSteps(FIELD_RANGE_WORLD / worldPerTexel).reduce((a, b) => a + b, 0);
  const seeds = grow(changed, 1, width, height);
  const output = grow(seeds, Math.ceil(FIELD_RANGE_WORLD / worldPerTexel) + 1, width, height);
  output.x0 -= output.x0 & 1;
  output.x1 = Math.min(width, output.x1 + (output.x1 & 1));
  const process = grow(seeds, reach, width, height);
  // A wrapped grid: anything reaching either edge (or the overhang past the period) affects the
  // other side too - run those rows across the whole width.
  if (wrapX > 0 && (process.x0 <= 0 || process.x1 >= wrapX)) {
    for (const r of [seeds, process, output]) {
      r.x0 = 0;
      r.x1 = width;
    }
  }
  return { seeds, process, output };
}

/** x distance `dx` (texels) the shorter way round a period of `wrapX` texels; unchanged when 0. */
export function wrapDx(dx: number, wrapX: number): number {
  return wrapX > 0 ? dx - wrapX * Math.floor(dx / wrapX + 0.5) : dx;
}

/** Column `x` modulo the period (`wrapX` > 0). */
const wrapCol = (x: number, wrapX: number): number => x - wrapX * Math.floor(x / wrapX);

export interface JfaGrid {
  /** Coverage 0..255, row-major, `width * height`. */
  cover: Uint8Array;
  width: number;
  height: number;
}

export function packSeed(x: number, y: number, scale: number, width: number, height: number): number {
  const maxX = width * scale - 1;
  const maxY = height * scale - 1;
  const qx = Math.min(maxX, Math.max(0, Math.round(x * scale)));
  const qy = Math.min(maxY, Math.max(0, Math.round(y * scale)));
  return (qx | (qy << 16)) >>> 0;
}

export function unpackSeedX(packed: number, scale: number): number {
  return (packed & 0xffff) / scale;
}

export function unpackSeedY(packed: number, scale: number): number {
  return (packed >>> 16) / scale;
}

/** Signed offset (texels) along one axis from a texel's centre to where coverage crosses 0.5,
 * interpolating linearly toward whichever neighbour is on the other side (the nearer crossing if
 * both are); 0 = no crossing on this axis. A missing neighbour is passed as -1. */
export function axisCrossing(c: number, land: boolean, lo: number, hi: number): number {
  let best = 0;
  if (lo >= 0 && lo >= 128 / 255 !== land) best = -(0.5 - c) / (lo - c);
  if (hi >= 0 && hi >= 128 / 255 !== land) {
    const t = (0.5 - c) / (hi - c);
    if (best === 0 || t < -best) best = t;
  }
  return best;
}

/** Combine the two axis crossings into the seed's offset: one crossing -> that point; two -> the
 * foot of the perpendicular onto the line through both (exact for a straight edge). */
export function seedOffset(ax: number, ay: number): [number, number] {
  if (ax === 0) return [0, ay];
  if (ay === 0) return [ax, 0];
  const d = ax * ax + ay * ay;
  return [(ax * ay * ay) / d, (ay * ax * ax) / d];
}

/** Step 1: seeds over `rect` (default: everywhere). */
export function jfaSeed(grid: JfaGrid, scale: number, out?: Uint32Array, rect?: Rect, wrapX = 0): Uint32Array {
  const { cover, width: w, height: h } = grid;
  const seeds = out ?? new Uint32Array(w * h);
  const r = rect ?? fullRect(w, h);
  const at = (i: number) => cover[i] / 255;
  for (let y = r.y0; y < r.y1; y++) {
    for (let x = r.x0; x < r.x1; x++) {
      const i = y * w + x;
      const c = cover[i] / 255;
      const land = cover[i] >= 128;
      let lo = x > 0 ? at(i - 1) : -1;
      let hi = x < w - 1 ? at(i + 1) : -1;
      if (wrapX > 0) {
        // The seam: the column before 0 is the period's last, the one after it is 0.
        if (x === 0) lo = at(y * w + wrapX - 1);
        if (x === wrapX - 1) hi = at(y * w);
      }
      const ax = axisCrossing(c, land, lo, hi);
      const ay = axisCrossing(c, land, y > 0 ? at(i - w) : -1, y < h - 1 ? at(i + w) : -1);
      if (ax === 0 && ay === 0) {
        seeds[i] = NO_SEED;
        continue;
      }
      const [ox, oy] = seedOffset(ax, ay);
      const sx = x + 0.5 + ox;
      seeds[i] = packSeed(wrapX > 0 ? wrapCol(sx, wrapX) : sx, y + 0.5 + oy, scale, w, h);
    }
  }
  return seeds;
}

/** Step 2, one pass over `rect`: each texel keeps the nearest seed among itself and its 8
 * neighbours `step` away (read from anywhere in the grid). Visiting order (dy outer, dx inner,
 * -1..1) and the strict `<` match the shaders. */
export function jfaPass(src: Uint32Array, dst: Uint32Array, width: number, height: number, step: number, scale: number, rect?: Rect, wrapX = 0): void {
  const r = rect ?? fullRect(width, height);
  for (let y = r.y0; y < r.y1; y++) {
    const py = y + 0.5;
    for (let x = r.x0; x < r.x1; x++) {
      const px = x + 0.5;
      let best = NO_SEED;
      let bestD = Infinity;
      for (let dy = -1; dy <= 1; dy++) {
        const qy = y + dy * step;
        if (qy < 0 || qy >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          let qx = x + dx * step;
          if (wrapX > 0) qx = wrapCol(qx, wrapX);
          else if (qx < 0 || qx >= width) continue;
          const s = src[qy * width + qx];
          if (s === NO_SEED) continue;
          const sx = wrapDx((s & 0xffff) / scale - px, wrapX);
          const sy = (s >>> 16) / scale - py;
          const d = sx * sx + sy * sy;
          if (d < bestD) {
            bestD = d;
            best = s;
          }
        }
      }
      dst[y * width + x] = best;
    }
  }
}

/** Step 3 over `rect`: signed world px (+ = sea), clamped to ±FIELD_RANGE_WORLD. */
export function jfaResolve(seeds: Uint32Array, grid: JfaGrid, scale: number, worldPerTexel: number, out?: Float32Array, rect?: Rect, wrapX = 0): Float32Array {
  const { cover, width: w, height: h } = grid;
  const field = out ?? new Float32Array(w * h);
  const r = rect ?? fullRect(w, h);
  for (let y = r.y0; y < r.y1; y++) {
    for (let x = r.x0; x < r.x1; x++) {
      const i = y * w + x;
      const s = seeds[i];
      let d = FIELD_RANGE_WORLD;
      if (s !== NO_SEED) {
        const sx = wrapDx((s & 0xffff) / scale - (x + 0.5), wrapX);
        const sy = (s >>> 16) / scale - (y + 0.5);
        d = Math.min(FIELD_RANGE_WORLD, Math.sqrt(sx * sx + sy * sy) * worldPerTexel);
      }
      field[i] = cover[i] >= 128 ? -d : d;
    }
  }
  return field;
}

/** Persistent buffers for incremental runs - the TS twin of the GPU's two seed buffers. */
export interface JfaState {
  a: Uint32Array;
  b: Uint32Array;
  field: Float32Array;
  scale: number;
}

export function createJfaState(width: number, height: number): JfaState {
  return {
    a: new Uint32Array(width * height).fill(NO_SEED),
    b: new Uint32Array(width * height).fill(NO_SEED),
    field: new Float32Array(width * height).fill(FIELD_RANGE_WORLD),
    scale: fixedPointScale(width, height),
  };
}

/** One run, over the regions `changed` needs (null = everything). Seeds go to `a`, passes
 * alternate a->b->a..., exactly as the GPU does. Returns the output rect. */
export function jfaRun(state: JfaState, grid: JfaGrid, worldPerTexel: number, changed: Rect | null, wrapX = 0): Rect {
  const { width: w, height: h } = grid;
  const { seeds, process, output } = jfaRegions(changed, w, h, worldPerTexel, wrapX);
  void seeds;
  jfaSeed(grid, state.scale, state.a, process, wrapX);
  let src = state.a;
  let dst = state.b;
  for (const step of jfaSteps(FIELD_RANGE_WORLD / worldPerTexel)) {
    jfaPass(src, dst, w, h, step, state.scale, process, wrapX);
    [src, dst] = [dst, src];
  }
  jfaResolve(src, grid, state.scale, worldPerTexel, state.field, output, wrapX);
  return output;
}

/** The whole schedule on a fresh state; returns the final seeds and the signed field. `wrapX`:
 * see WRAP above (0 = flat). */
export function jfaField(grid: JfaGrid, worldPerTexel: number, wrapX = 0): { seeds: Uint32Array; field: Float32Array; scale: number } {
  const state = createJfaState(grid.width, grid.height);
  jfaRun(state, grid, worldPerTexel, null, wrapX);
  const final = jfaSteps(FIELD_RANGE_WORLD / worldPerTexel).length % 2 === 0 ? state.a : state.b;
  return { seeds: final, field: state.field, scale: state.scale };
}

/** Average `factor`² blocks of sparse mask tiles into a coverage grid (0..255). Only the tiles in
 * `keys` are rewritten (all of them when omitted); returns the touched texel rect. */
export function coverageFromTiles(
  tiles: { getTileByKey(key: number): Uint8Array | undefined; keys(): IterableIterator<number> },
  grid: JfaGrid,
  tileSize: number,
  factor: number,
  keys?: Iterable<number>,
): Rect | null {
  const per = tileSize / factor;
  const div = factor * factor;
  const { cover, width } = grid;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const key of keys ?? tiles.keys()) {
    const tx = key % 65536;
    const ty = Math.floor(key / 65536);
    const ox = tx * per;
    const oy = ty * per;
    if (ox >= grid.width || oy >= grid.height) continue;
    const tile = tiles.getTileByKey(key);
    for (let gy = 0; gy < per; gy++) {
      const row = (oy + gy) * width + ox;
      if (!tile) {
        cover.fill(0, row, row + per);
        continue;
      }
      if (factor === 1) {
        cover.set(tile.subarray(gy * tileSize, gy * tileSize + per), row);
        continue;
      }
      if (factor === 2) {
        // The editor's case, on the main thread per dirty tile: keep it to straight-line reads.
        let r = gy * 2 * tileSize;
        for (let gx = 0; gx < per; gx++, r += 2) cover[row + gx] = (tile[r] + tile[r + 1] + tile[r + tileSize] + tile[r + tileSize + 1] + 2) >> 2;
        continue;
      }
      for (let gx = 0; gx < per; gx++) {
        let sum = 0;
        for (let by = 0; by < factor; by++) {
          const r = (gy * factor + by) * tileSize + gx * factor;
          for (let bx = 0; bx < factor; bx++) sum += tile[r + bx];
        }
        cover[row + gx] = Math.round(sum / div);
      }
    }
    x0 = Math.min(x0, ox);
    y0 = Math.min(y0, oy);
    x1 = Math.max(x1, ox + per);
    y1 = Math.max(y1, oy + per);
  }
  return x1 < 0 ? null : { x0, y0, x1, y1 };
}

/** Float -> IEEE half bits (round to nearest), for building r16float data. */
export function toHalf(v: number): number {
  const f = new Float32Array(1);
  const u = new Uint32Array(f.buffer);
  f[0] = v;
  const x = u[0];
  const sign = (x >>> 16) & 0x8000;
  const exp = ((x >>> 23) & 0xff) - 127 + 15;
  const mant = x & 0x7fffff;
  if (exp <= 0) return sign;
  if (exp >= 31) return sign | 0x7c00;
  return sign | (exp << 10) | ((mant + 0x1000) >>> 13);
}

/** IEEE half bits -> float (readbacks). */
export function fromHalf(h: number): number {
  const s = h & 0x8000 ? -1 : 1;
  const e = (h >>> 10) & 0x1f;
  const m = h & 0x3ff;
  if (e === 0) return s * m * 2 ** -24;
  if (e === 31) return m ? NaN : s * Infinity;
  return s * (1 + m / 1024) * 2 ** (e - 15);
}
