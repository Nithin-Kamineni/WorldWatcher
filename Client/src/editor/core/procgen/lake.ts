/** Lake generator (Phase 3, Wonderdraft's lake tool: Size, Roughness, Detail). Pure and seeded:
 * the same params on any machine give the same bytes, bit for bit.
 *
 * SHAPE. A signed "depth" in world px at every point,
 *     s(p) = R - |p - c| + roughness * 0.5 * R * fBm(p / (0.8 R))
 * - a disc pushed in and out by noise whose largest wiggle is about the lake's own size (so a
 * rough lake grows lobes and bays, not just a fuzzy rim), with `detail` octaves (1..6) adding the
 * small wiggles. The noise is sampled at the ABSOLUTE world position, with the seed mixed into
 * the lattice hash: a lake is a function of (seed, position, size, roughness, detail) only.
 *
 * EDGES. Bytes are a soft ramp, not 0/255: alpha = 0.5 + s / EDGE_RAMP_WORLD, clamped. The
 * freshwater shader thresholds at 0.5 and reads the mask gradient as a distance estimate, so the
 * ramp must be a few px wide for the outline and shore glow to have a distance to work with.
 *
 * DETERMINISM. Only IEEE-754 basic ops, Math.floor/sqrt/min/max/round and Math.imul (sqrt is
 * correctly rounded by spec). No Math.random, no sin/cos/exp/pow. Same integer hash family as
 * landmass.ts. Every pixel is computed from its absolute mask position, so a region split (rows,
 * a worker) gives identical bytes.
 *
 * `lakeRegion` returns a mask-px rectangle to write with `store.writeRegion(..., 'max')` - a lake
 * only ever adds water. `lakeOutline` gives the shoreline as a polygon for the live preview. */

export interface LakeParams {
  /** World px: the lake's centre. */
  x: number;
  y: number;
  /** World px: nominal diameter. */
  size: number;
  /** 0..1: how far the shore wanders from a circle. */
  roughness: number;
  /** 0..1: how many noise octaves (1 at 0, 6 at 1). */
  detail: number;
  /** uint32. */
  seed: number;
  /** Plan/10 GLB-S3: a lake placed on the globe is an ellipse in the equirect image, rx = r x
   * stretchX (1 / cos φ at its centre, `globeBrush.dabStretch`): the whole shape, noise included,
   * is stretched east-west, so it reads as round on the sphere. Omitted / 1 = the flat lake
   * (goldens unchanged). */
  stretchX?: number;
}

export const LAKE_SIZE_MIN = 32;
export const LAKE_SIZE_MAX = 4096;
export const LAKE_DEFAULTS: Omit<LakeParams, 'x' | 'y' | 'seed'> = { size: 384, roughness: 0.5, detail: 0.5 };
/** World px over which the mask ramps from 0 to 255 at the shore. */
export const EDGE_RAMP_WORLD = 16;
/** Above this many mask px a lake is generated in workers/lake.worker.ts (charter S2: no main-thread
 * work over 4 ms). Measured in node at ~70 ns per px with 4 octaves, so 32K px is ~2.5 ms; the
 * default 384 px lake (~65K px of bounds) already goes to the worker. */
export const LAKE_WORKER_PX = 32 * 1024;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const fin = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

/** Most a lake is stretched (1 / cos 85°, the globe dab's clamp). */
export const LAKE_MAX_STRETCH = 1 / Math.cos((85 * Math.PI) / 180);

export function normalizeLakeParams(p: Partial<LakeParams>): LakeParams {
  const sx = Math.min(LAKE_MAX_STRETCH, fin(p.stretchX, 1));
  return {
    x: fin(p.x, 0),
    y: fin(p.y, 0),
    size: Math.min(LAKE_SIZE_MAX, Math.max(LAKE_SIZE_MIN, fin(p.size, LAKE_DEFAULTS.size))),
    roughness: clamp01(fin(p.roughness, LAKE_DEFAULTS.roughness)),
    detail: clamp01(fin(p.detail, LAKE_DEFAULTS.detail)),
    seed: Math.floor(fin(p.seed, 1)) >>> 0,
    ...(sx > 1 ? { stretchX: sx } : {}),
  };
}

/** The next seed after placing a lake (the tool advances it so consecutive clicks differ). */
export function nextLakeSeed(seed: number): number {
  return hash3(seed, 0x1a4e, 0x5eed) % 10_000;
}

// ------------------------------------------------------------------------------ noise

function hash3(x: number, y: number, seed: number): number {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

const S2 = 0.7071067811865476;
const GX = new Float64Array([1, -1, 0, 0, S2, -S2, S2, -S2]);
const GY = new Float64Array([0, 0, 1, -1, S2, S2, -S2, -S2]);

function gnoise(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  let h = hash3(ix, iy, seed) >>> 29;
  const n00 = GX[h] * fx + GY[h] * fy;
  h = hash3(ix + 1, iy, seed) >>> 29;
  const n10 = GX[h] * (fx - 1) + GY[h] * fy;
  h = hash3(ix, iy + 1, seed) >>> 29;
  const n01 = GX[h] * fx + GY[h] * (fy - 1);
  h = hash3(ix + 1, iy + 1, seed) >>> 29;
  const n11 = GX[h] * (fx - 1) + GY[h] * (fy - 1);
  const a = n00 + u * (n10 - n00);
  const b = n01 + u * (n11 - n01);
  return (a + v * (b - a)) * 1.4142135623730951;
}

/** The prepared shape: everything per-pixel work needs, computed once. */
interface Shape {
  cx: number;
  cy: number;
  r: number;
  amp: number;
  invFeature: number;
  octaves: number;
  seed: number;
  norm: number;
  /** World px beyond which s < 0 for sure (noise is clamped to -1..1). */
  reach: number;
  /** East-west stretch (1 = round): x is measured as cx + (x - cx) / sx. */
  sx: number;
}

function prepare(p: LakeParams): Shape {
  const r = p.size / 2;
  const octaves = 1 + Math.round(p.detail * 5);
  let norm = 0;
  for (let o = 0, a = 1; o < octaves; o++, a *= 0.5) norm += a;
  const amp = p.roughness * 0.5 * r;
  return { cx: p.x, cy: p.y, r, amp, invFeature: 1 / (0.8 * r), octaves, seed: p.seed, norm: 1 / norm, reach: r + amp, sx: p.stretchX ?? 1 };
}

/** Signed depth at a world point: world px inside the shore (+) or outside it (-). A stretched
 * lake (the globe) is the round one squeezed back: x -> cx + (x - cx) / sx, noise and all. */
function depth(sh: Shape, wx0: number, wy: number): number {
  const wx = sh.sx === 1 ? wx0 : sh.cx + (wx0 - sh.cx) / sh.sx;
  const dx = wx - sh.cx;
  const dy = wy - sh.cy;
  const d = Math.sqrt(dx * dx + dy * dy);
  if (sh.amp === 0) return sh.r - d;
  // Cheap reject: far outside the noisiest possible shore.
  if (d - sh.reach > EDGE_RAMP_WORLD) return sh.r - d - sh.amp;
  let x = wx * sh.invFeature;
  let y = wy * sh.invFeature;
  let n = 0;
  let a = 1;
  for (let o = 0; o < sh.octaves; o++) {
    n += a * gnoise(x, y, (sh.seed + Math.imul(o, 0x632be5ab)) | 0);
    x = x * 2.03 + 17.17;
    y = y * 2.03 - 5.31;
    a *= 0.5;
  }
  n *= sh.norm;
  if (n > 1) n = 1;
  else if (n < -1) n = -1;
  return sh.r - d + sh.amp * n;
}

// ------------------------------------------------------------------------------ raster

export interface LakeRegion {
  /** Mask px rectangle (may extend past the canvas; writeRegion clips). */
  mx: number;
  my: number;
  w: number;
  h: number;
  /** w*h bytes, row-major. */
  data: Uint8Array;
}

/** Mask-px bounds the lake can touch at this mask scale (mask px = world px * scale). `shiftX`
 * (world px): the bounds of the lake's copy moved by that much (a seam copy, +-W). */
export function lakeBounds(params: LakeParams, scale: number, shiftX = 0): { mx: number; my: number; w: number; h: number } {
  const sh = prepare(params);
  const ext = sh.reach + EDGE_RAMP_WORLD;
  const extX = sh.sx === 1 ? ext : sh.reach * sh.sx + EDGE_RAMP_WORLD;
  const cx = sh.cx + shiftX;
  const mx = Math.floor((cx - extX) * scale);
  const my = Math.floor((sh.cy - ext) * scale);
  const mx1 = Math.ceil((cx + extX) * scale);
  const my1 = Math.ceil((sh.cy + ext) * scale);
  return { mx, my, w: Math.max(1, mx1 - mx), h: Math.max(1, my1 - my) };
}

/** Rasterise a lake. Pixel (mx, my) samples the world point at its centre. `shiftX` (world px,
 * GLB-S3): rasterise the lake's copy shifted by that much - each pixel samples the ORIGINAL lake at
 * its own world position minus the shift, so a seam copy (+-W) continues the shore exactly, even
 * when W x scale isn't a whole number of mask px (shifting the original's bytes by a rounded
 * period was up to half a mask px off). shiftX 0 is the plain lake, byte for byte. */
export function lakeRegion(params: LakeParams, scale: number, shiftX = 0): LakeRegion {
  const p = normalizeLakeParams(params);
  const sh = prepare(p);
  const { mx, my, w, h } = lakeBounds(p, scale, shiftX);
  const data = new Uint8Array(w * h);
  const inv = 1 / scale;
  const k = 255 / EDGE_RAMP_WORLD;
  for (let j = 0; j < h; j++) {
    const wy = (my + j + 0.5) * inv;
    const row = j * w;
    for (let i = 0; i < w; i++) {
      const s = depth(sh, shiftX === 0 ? (mx + i + 0.5) * inv : (mx + i + 0.5) * inv - shiftX, wy);
      const v = 127.5 + s * k;
      data[row + i] = v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v);
    }
  }
  return { mx, my, w, h, data };
}

/** The shoreline (s = 0) as a closed polygon in world px, `rays` points around the centre - for
 * the live preview under the cursor. ~rays * 14 depth evaluations (well under 1 ms at 96). */
export function lakeOutline(params: LakeParams, rays = 96): Array<{ x: number; y: number }> {
  const p = normalizeLakeParams(params);
  const sh = prepare(p);
  const out: Array<{ x: number; y: number }> = [];
  const max = sh.reach + 2;
  // A stretched lake (the globe): march the round one, then stretch x back out.
  const sx = sh.sx;
  const at = (l: number, ux: number, uy: number) => depth(sh, sh.cx + ux * l * sx, sh.cy + uy * l);
  for (let i = 0; i < rays; i++) {
    // Directions from a rotation recurrence would drift; Math.cos/sin are fine here - the
    // preview is never compared byte for byte.
    const t = (i / rays) * Math.PI * 2;
    const ux = Math.cos(t);
    const uy = Math.sin(t);
    // Outermost shore crossing: march inwards from beyond the reach, then bisect.
    let hi = max;
    let lo = hi;
    const step = Math.max(2, sh.r / 16);
    while (lo > 0 && at(lo, ux, uy) < 0) {
      hi = lo;
      lo -= step;
    }
    if (lo <= 0) lo = 0;
    for (let k = 0; k < 12; k++) {
      const mid = (lo + hi) / 2;
      if (at(mid, ux, uy) >= 0) lo = mid;
      else hi = mid;
    }
    out.push({ x: sh.cx + ux * lo * sx, y: sh.cy + uy * lo });
  }
  return out;
}

/** Plan/10 GLB7: on a globe (equirect) map, the mask-px x offsets (+-one period, the canvas width
 * in mask px) at which a lake region must ALSO be written because it runs past the left or right
 * edge. Its bytes were computed at the unwrapped positions, so the copy continues the shore across
 * the seam exactly. Empty on a lake clear of both edges (or a period that isn't positive). */
export function lakeWrapShifts(r: { mx: number; w: number }, maskWidth: number): number[] {
  const P = Math.round(maskWidth);
  if (!(P > 0)) return [];
  const out: number[] = [];
  if (r.mx < 0) out.push(P);
  if (r.mx + r.w > P) out.push(-P);
  return out;
}

/** Plan/10 GLB-S3: on a globe (equirect) map `width` world px wide, the world-px shifts (+-W) of
 * the copies a lake needs because its bounds run past the left or right edge. Write each with
 * `lakeRegion(params, scale, shift)`, which recomputes the copy at its own pixel centres. */
export function lakeCopyShifts(params: LakeParams, width: number): number[] {
  if (!(width > 0)) return [];
  const b = lakeBounds(normalizeLakeParams(params), 1);
  const out: number[] = [];
  if (b.mx < 0) out.push(width);
  if (b.mx + b.w > width) out.push(-width);
  return out;
}

/** FNV-1a over a region's rect and bytes (golden hashes in lake.test.ts). */
export function hashLakeRegion(r: LakeRegion): string {
  let h = 0x811c9dc5;
  for (const v of [r.mx, r.my, r.w, r.h]) h = Math.imul(h ^ (v | 0), 0x01000193);
  const d = r.data;
  for (let i = 0; i < d.length; i++) h = Math.imul(h ^ d[i], 0x01000193);
  return (h >>> 0).toString(16).padStart(8, '0');
}
