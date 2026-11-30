/** Scatter placement core (Phase 4, Plan/03 §6 "Scatter brushes", Plan/04 §3.5 `scatter`).
 *
 * DETERMINISTIC, Poisson-disk-ish placement from integer-hash noise only - no Math.random, sin,
 * pow or anything else that could differ between machines, workers or the GPU:
 *
 *   1. World space is cut into a global grid of cells of `C = ceil(D / 2)` units, where
 *      D = the minimum anchor spacing in fixed-point units (1/16 world px). Every cell (gx, gy)
 *      holds ONE candidate whose position (integer units inside the cell) and 31-bit priority
 *      are hashes of (gx, gy, seed). Nothing depends on which rect is being computed, so any
 *      tile / worker / GPU split sees the same candidates.
 *   2. A candidate is ELIGIBLE when it passes the density thinning (another hash), lies in the
 *      region (circle / selection / land ...) and is not within D of an existing object.
 *   3. The placed set is the GREEDY maximal independent set by priority: eligible candidates,
 *      highest priority first (ties: lower global (gy, gx) first), each kept unless an already
 *      kept one lies closer than D (squared integer distance < D^2). This is exactly the fixed
 *      point of the parallel "accept local maxima, then kill their neighbours" rounds (Luby with
 *      fixed priorities), which is what the GPU path runs (`gpuSelect.ts`) - the two must agree
 *      byte for byte (`scatterSelfTest`).
 *
 * With C = D/2 one candidate per cell is ~4 per D^2, so the greedy set packs to roughly
 * 0.6 / D^2 - a natural blue-noise forest, never two anchors closer than the spacing.
 *
 * Changing ANY hash, salt or rule here changes every saved seed's result; golden hashes in
 * `placement.test.ts` pin it. Pure TS: no DOM, no Pixi. */
import type { PlacedObject } from '../document/objects';

/** Fixed-point units per world px. Positions are integers in these units. */
export const UNITS = 16;
/** Spacing limits, world px (D <= 16384 units keeps every squared distance < 2^31). */
export const MIN_SPACING = 1;
export const MAX_SPACING = 1024;
/** One job may cover at most this many cells (the CPU sort packs index into 22 bits). */
export const MAX_CELLS = 1 << 22;

// Salts: one independent hash stream per decision.
const SALT_X = 0x51a7e001;
const SALT_Y = 0x51a7e002;
const SALT_P = 0x51a7e003;
const SALT_DENSITY = 0x51a7e004;
const SALT_ASSET = 0x51a7e005;
const SALT_SCALE = 0x51a7e006;
const SALT_ROT = 0x51a7e007;
const SALT_FLIP = 0x51a7e008;

/** The integer hash every scatter decision uses (same family as procgen/lake.ts). Must match
 * `hash3` in gpuSelect.ts's GLSL exactly (uint multiply wraps mod 2^32 like Math.imul). */
export function scatterHash(x: number, y: number, seed: number): number {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

export interface ScatterParams {
  /** u32. Same seed + same params + same region = the same objects (ids too). */
  seed: number;
  /** Minimum distance between anchors, world px. */
  spacing: number;
  /** 0..1: the fraction of candidates that may be placed (1 = packed as tight as spacing allows). */
  density: number;
  /** Uniform symbol scale (Wonderdraft's "Symbol scale", 1 = 100%). */
  scale: number;
  /** 0..1: each object's scale varies by up to +-this fraction. */
  scaleJitter: number;
  /** Degrees, 0..180: each object rotates by up to +-this. */
  rotJitter: number;
  /** 0..1: chance an object is mirrored horizontally. */
  flipChance: number;
  /** Asset ids to mix (the stamp palette). Each point picks one by hash. */
  assets: string[];
  /** Plan/09 ART2b: per-asset placement factors (battlemap grid / art px per square,
   * objects/footprint.ts); only assets whose factor isn't 1. Omitted = none (goldens unchanged). */
  assetScales?: Record<string, number>;
}

/** Wonderdraft's tree brush defaults: symbol scale 100%, placement density 1, trees overlapping
 * about half a crown (Plan/01 §8, screenshot 17). Spacing is world px here; the tools derive it
 * from the palette's footprint x `SPACING_FACTOR_DEFAULT`. */
export const SCATTER_DEFAULTS: Omit<ScatterParams, 'seed' | 'assets' | 'spacing'> = {
  density: 1,
  scale: 1,
  scaleJitter: 0.15,
  rotJitter: 0,
  flipChance: 0.5,
};

/** Spacing as a fraction of the sprite's footprint (scaled width). WD's trees overlap ~half. */
export const SPACING_FACTOR_DEFAULT = 0.5;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

function normalizeAssetScales(raw: unknown): Record<string, number> | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  let out: Record<string, number> | undefined;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'number' && Number.isFinite(v) && v > 0 && v !== 1) (out ??= {})[k] = clamp(v, 0.01, 100);
  }
  return out;
}

export function normalizeScatterParams(p: Partial<ScatterParams>): ScatterParams {
  return {
    seed: (num(p.seed, 1) >>> 0) as number,
    spacing: clamp(num(p.spacing, 32), MIN_SPACING, MAX_SPACING),
    density: clamp(num(p.density, SCATTER_DEFAULTS.density), 0, 1),
    scale: clamp(num(p.scale, SCATTER_DEFAULTS.scale), 0.05, 20),
    scaleJitter: clamp(num(p.scaleJitter, SCATTER_DEFAULTS.scaleJitter), 0, 0.95),
    rotJitter: clamp(num(p.rotJitter, SCATTER_DEFAULTS.rotJitter), 0, 180),
    flipChance: clamp(num(p.flipChance, SCATTER_DEFAULTS.flipChance), 0, 1),
    assets: Array.isArray(p.assets) ? p.assets.filter((a) => typeof a === 'string' && a) : [],
    ...(normalizeAssetScales(p.assetScales) ? { assetScales: normalizeAssetScales(p.assetScales) } : {}),
  };
}

/** The integer grid a params set implies. */
export interface ScatterGrid {
  seed: number;
  /** Min spacing, units. */
  D: number;
  D2: number;
  /** Cell size, units. */
  C: number;
  /** Density threshold on a 24-bit hash (`density * 2^24`, floored). */
  densityT: number;
}

export function scatterGrid(p: Pick<ScatterParams, 'seed' | 'spacing' | 'density'>): ScatterGrid {
  const D = clamp(Math.round(p.spacing * UNITS), MIN_SPACING * UNITS, MAX_SPACING * UNITS);
  return { seed: p.seed >>> 0, D, D2: D * D, C: Math.ceil(D / 2), densityT: Math.floor(clamp(p.density, 0, 1) * 16777216) };
}

/** Candidate x / y (units) and priority (31 bits) of global cell (gx, gy). */
export function candX(g: ScatterGrid, gx: number, gy: number): number {
  return gx * g.C + (scatterHash(gx, gy, g.seed ^ SALT_X) % g.C);
}
export function candY(g: ScatterGrid, gx: number, gy: number): number {
  return gy * g.C + (scatterHash(gx, gy, g.seed ^ SALT_Y) % g.C);
}
export function candPrio(g: ScatterGrid, gx: number, gy: number): number {
  return scatterHash(gx, gy, g.seed ^ SALT_P) >>> 1;
}
/** Density thinning: whether the cell's candidate survives `density`. */
export function candDense(g: ScatterGrid, gx: number, gy: number): boolean {
  return scatterHash(gx, gy, g.seed ^ SALT_DENSITY) >>> 8 < g.densityT;
}

/** A rectangle of global cells. */
export interface CellRect {
  gx0: number;
  gy0: number;
  w: number;
  h: number;
}

/** The cells whose candidates can fall inside a world-px box (clamped to >= 0). */
export function cellRectFor(g: ScatterGrid, minX: number, minY: number, maxX: number, maxY: number): CellRect {
  const gx0 = Math.max(0, Math.floor((minX * UNITS) / g.C));
  const gy0 = Math.max(0, Math.floor((minY * UNITS) / g.C));
  const gx1 = Math.max(gx0, Math.floor((maxX * UNITS) / g.C));
  const gy1 = Math.max(gy0, Math.floor((maxY * UNITS) / g.C));
  return { gx0, gy0, w: gx1 - gx0 + 1, h: gy1 - gy0 + 1 };
}

/** Plan/10 GLB7: how a candidate rect wraps on a globe (equirect) map, whose x wraps at the
 * canvas width W. Cells stay keyed by their whole-map position (gx in 0..cols-1, `cols =
 * ceil(W*UNITS / C)`; the last column is PARTIAL when W isn't a whole number of cells - its
 * candidates past W are off the canvas and never eligible). Two shapes:
 *   - virtual (`cyclic` false): the rect is a window of UNWRAPPED columns that may run past
 *     either edge (a brush dab at the seam). Virtual column v is real cell `mod(v, cols)`, its
 *     candidate shifted by a whole number of periods (+-W*UNITS) - so plain distances are the
 *     wrapped ones. Only used while the window is narrower than `cols - 2 * WRAP_REACH`, so no
 *     real cell appears twice and the window's two ends are never within reach of each other.
 *   - cyclic: the rect is exactly one period (gx0 0, w cols); neighbours index modulo `cols` and
 *     x differences are wrapped into (-W/2, W/2].
 * Either way the neighbour reach is WRAP_REACH (3): across a partial last column a point within D
 * of another can be 3 columns away (2 everywhere else; looking further changes nothing).
 * Flat maps never get a `wrap` and run exactly the code they always did (goldens unchanged). */
export interface CandidateWrap {
  /** Columns in one period. */
  cols: number;
  /** The period, units (canvas width x UNITS). */
  widthUnits: number;
  cyclic: boolean;
}

export const WRAP_REACH = 3;

/** Per-cell candidate positions for a rect (units), computed once. */
export interface Candidates {
  rect: CellRect;
  x: Int32Array;
  y: Int32Array;
  prio: Uint32Array;
  /** Globe maps only (see CandidateWrap); `x` is then the virtual (shifted) position. */
  wrap?: CandidateWrap;
  /** Globe maps only: each candidate's REAL x (units, 0..W*UNITS on the map). */
  rx?: Int32Array;
}

/** Columns in one period of a globe map `widthPx` wide. */
export function wrapColumns(g: ScatterGrid, widthPx: number): number {
  return Math.max(1, Math.ceil((widthPx * UNITS) / g.C));
}

const modInt = (v: number, n: number) => ((v % n) + n) % n;

/** The real (whole-map) column of a rect column. */
export function realColumn(gx: number, wrap: CandidateWrap | undefined): number {
  return wrap ? modInt(gx, wrap.cols) : gx;
}

export function candidatesFor(g: ScatterGrid, rect: CellRect, wrap?: CandidateWrap): Candidates {
  const n = rect.w * rect.h;
  const x = new Int32Array(n);
  const y = new Int32Array(n);
  const prio = new Uint32Array(n);
  if (wrap) {
    const rx = new Int32Array(n);
    for (let j = 0, i = 0; j < rect.h; j++) {
      const gy = rect.gy0 + j;
      for (let k = 0; k < rect.w; k++, i++) {
        const v = rect.gx0 + k;
        const gx = modInt(v, wrap.cols);
        rx[i] = candX(g, gx, gy);
        x[i] = rx[i] + ((v - gx) / wrap.cols) * wrap.widthUnits;
        y[i] = candY(g, gx, gy);
        prio[i] = candPrio(g, gx, gy);
      }
    }
    return { rect, x, y, prio, wrap, rx };
  }
  for (let j = 0, i = 0; j < rect.h; j++) {
    const gy = rect.gy0 + j;
    for (let k = 0; k < rect.w; k++, i++) {
      const gx = rect.gx0 + k;
      x[i] = candX(g, gx, gy);
      y[i] = candY(g, gx, gy);
      prio[i] = candPrio(g, gx, gy);
    }
  }
  return { rect, x, y, prio };
}

/** Eligibility: `inside(xPx, yPx, virtualXPx)` (region / clip / existing objects). 1 = eligible.
 * `xPx` is the candidate's real map position; `virtualXPx` the unwrapped one a region near the
 * seam is tested with (the same as xPx on flat maps). Always computed on the CPU (JS), shared by
 * the CPU and GPU selection. Density is NOT applied here:
 * thinning candidates before the selection barely changes the count (there are ~4 per D^2), so
 * it thins the ACCEPTED set instead (`acceptedCells`) - linear in `density`, spacing intact. */
export function eligibility(c: Candidates, inside: (xPx: number, yPx: number, virtualXPx: number) => boolean): Uint8Array {
  const out = new Uint8Array(c.x.length);
  const rx = c.rx ?? c.x;
  for (let i = 0; i < out.length; i++) if (inside(rx[i] / UNITS, c.y[i] / UNITS, c.x[i] / UNITS)) out[i] = 1;
  return out;
}

/** Neighbourhood reach in cells: with C >= D/2, anything closer than D is within +-2 cells. */
export const REACH = 2;

/** Wrapped neighbour lookup for globe candidates: the rect index of column cx+dx (or -1) and
 * the x difference to it, both by the CandidateWrap rules. */
function wrapNeighbour(c: Candidates, cx: number, dx: number): number {
  const w = c.rect.w;
  const nx = cx + dx;
  if (c.wrap!.cyclic) return modInt(nx, w);
  return nx < 0 || nx >= w ? -1 : nx;
}

function wrapDx(c: Candidates, ex: number): number {
  if (!c.wrap!.cyclic) return ex;
  const W = c.wrap!.widthUnits;
  if (ex > W / 2) return ex - W;
  if (ex <= -W / 2) return ex + W;
  return ex;
}

/** Globe twin of the neighbour test in greedyFinish / lubyRound: is there a cell within D of
 * cell i (at column cx, row cy) whose state passes `want`? */
function wrapHit(g: ScatterGrid, c: Candidates, i: number, cx: number, cy: number, want: (ni: number) => boolean): boolean {
  const { w, h } = c.rect;
  for (let dy = -WRAP_REACH; dy <= WRAP_REACH; dy++) {
    const ny = cy + dy;
    if (ny < 0 || ny >= h) continue;
    for (let dx = -WRAP_REACH; dx <= WRAP_REACH; dx++) {
      if (dx === 0 && dy === 0) continue;
      const nx = wrapNeighbour(c, cx, dx);
      if (nx < 0) continue;
      const ni = ny * w + nx;
      if (ni === i || !want(ni)) continue;
      const ex = wrapDx(c, c.x[ni] - c.x[i]);
      const ey = c.y[ni] - c.y[i];
      if (ex * ex + ey * ey < g.D2) return true;
    }
  }
  return false;
}

/** CPU reference selection: the greedy MIS by (priority desc, index asc). Takes `state` per cell
 * (0 dead, 1 undecided, 2 already accepted - e.g. by GPU rounds) and finishes it in place:
 * every undecided cell ends 0 or 2. `limit` stops after that many NEW acceptances that survive
 * the density thinning (the brush's per-dab cap; the rest -> 0). Returns that count. */
export function greedyFinish(g: ScatterGrid, c: Candidates, state: Uint8Array, limit = Infinity): number {
  const { w, h } = c.rect;
  const n = w * h;
  if (n > MAX_CELLS) throw new Error(`scatter: ${n} cells is more than ${MAX_CELLS}; raise the spacing or fill a smaller area`);
  let count = 0;
  for (let i = 0; i < n; i++) if (state[i] === 1) count++;
  const keys = new Float64Array(count);
  const IDX = 4194304; // 2^22
  for (let i = 0, k = 0; i < n; i++) if (state[i] === 1) keys[k++] = c.prio[i] * IDX + (IDX - 1 - i);
  keys.sort(); // ascending; walk from the end = priority desc, index asc
  let accepted = 0;
  const D2 = g.D2;
  for (let k = count - 1; k >= 0; k--) {
    const key = keys[k];
    const i = IDX - 1 - (key % IDX);
    if (accepted >= limit) {
      state[i] = 0;
      continue;
    }
    const cx = i % w;
    const cy = (i - cx) / w;
    const px = c.x[i];
    const py = c.y[i];
    if (c.wrap) {
      if (!wrapHit(g, c, i, cx, cy, (ni) => state[ni] === 2)) {
        state[i] = 2;
        if (candDense(g, realColumn(c.rect.gx0 + cx, c.wrap), c.rect.gy0 + cy)) accepted++;
      } else state[i] = 0;
      continue;
    }
    let ok = true;
    for (let dy = -REACH; dy <= REACH && ok; dy++) {
      const ny = cy + dy;
      if (ny < 0 || ny >= h) continue;
      for (let dx = -REACH; dx <= REACH; dx++) {
        const nx = cx + dx;
        if (nx < 0 || nx >= w || (dx === 0 && dy === 0)) continue;
        const ni = ny * w + nx;
        if (state[ni] !== 2) continue;
        const ex = c.x[ni] - px;
        const ey = c.y[ni] - py;
        if (ex * ex + ey * ey < D2) {
          ok = false;
          break;
        }
      }
    }
    if (ok) {
      state[i] = 2;
      if (candDense(g, c.rect.gx0 + cx, c.rect.gy0 + cy)) accepted++;
    } else state[i] = 0;
  }
  return accepted;
}

/** One parallel round on the CPU, mirroring the GPU passes exactly (tests compare them):
 * A) an undecided cell with no undecided neighbour closer than D that beats it is accepted;
 * B) an undecided cell with an accepted neighbour closer than D dies. Returns undecided left. */
export function lubyRound(g: ScatterGrid, c: Candidates, state: Uint8Array): number {
  const { w, h } = c.rect;
  const beats = (a: number, b: number) => c.prio[a] > c.prio[b] || (c.prio[a] === c.prio[b] && a < b);
  for (let pass = 0; pass < 2; pass++) {
    const src = state.slice();
    for (let i = 0; i < w * h; i++) {
      if (src[i] !== 1) continue;
      const cx = i % w;
      const cy = (i - cx) / w;
      if (c.wrap) {
        const hitW = wrapHit(g, c, i, cx, cy, (ni) => (pass === 0 ? src[ni] === 1 && beats(ni, i) : src[ni] === 2));
        if (pass === 0) state[i] = hitW ? 1 : 2;
        else state[i] = hitW ? 0 : 1;
        continue;
      }
      let hit = false;
      for (let dy = -REACH; dy <= REACH && !hit; dy++) {
        const ny = cy + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -REACH; dx <= REACH; dx++) {
          const nx = cx + dx;
          if (nx < 0 || nx >= w || (dx === 0 && dy === 0)) continue;
          const ni = ny * w + nx;
          const ns = src[ni];
          if (pass === 0 ? ns !== 1 || !beats(ni, i) : ns !== 2) continue;
          const ex = c.x[ni] - c.x[i];
          const ey = c.y[ni] - c.y[i];
          if (ex * ex + ey * ey < g.D2) {
            hit = true;
            break;
          }
        }
      }
      if (pass === 0) state[i] = hit ? 1 : 2;
      else state[i] = hit ? 0 : 1;
    }
  }
  let left = 0;
  for (let i = 0; i < w * h; i++) if (state[i] === 1) left++;
  return left;
}

/** Accepted cells (state 2) that survive the density thinning, as global (gx, gy) pairs,
 * row-major order. `wrap` (globe maps, the candidates' own): columns are mapped back to their
 * real whole-map column. */
export function acceptedCells(g: ScatterGrid, rect: CellRect, state: Uint8Array, wrap?: CandidateWrap): Int32Array {
  const tmp: number[] = [];
  for (let i = 0; i < state.length; i++) {
    if (state[i] !== 2) continue;
    const x = i % rect.w;
    const gx = realColumn(rect.gx0 + x, wrap);
    const gy = rect.gy0 + (i - x) / rect.w;
    if (g.densityT < 16777216 && !candDense(g, gx, gy)) continue;
    tmp.push(gx, gy);
  }
  return Int32Array.from(tmp);
}

/** Deterministic object id for a scattered cell. Includes D so two spacings never collide. */
export function scatterObjectId(g: ScatterGrid, gx: number, gy: number): string {
  return `sc${g.seed.toString(36)}.${g.D.toString(36)}.${gx.toString(36)}.${gy.toString(36)}`;
}

const round4 = (v: number) => Math.round(v * 10000) / 10000;
/** Hash -> -1..1 in steps of 1/1000 (integer maths, then one exact division). */
const signed = (h: number) => ((h % 2001) - 1000) / 1000;

/** The object a scattered cell becomes: position from the grid, asset / scale / rotation / flip
 * from the hash. Optional fields omitted when default (small JSON). */
export function scatterObject(p: ScatterParams, g: ScatterGrid, gx: number, gy: number): PlacedObject {
  const o: PlacedObject = {
    id: scatterObjectId(g, gx, gy),
    asset: p.assets.length ? p.assets[scatterHash(gx, gy, g.seed ^ SALT_ASSET) % p.assets.length] : '',
    x: candX(g, gx, gy) / UNITS,
    y: candY(g, gx, gy) / UNITS,
  };
  const s = round4(p.scale * (p.assetScales?.[o.asset] ?? 1) * (1 + p.scaleJitter * signed(scatterHash(gx, gy, g.seed ^ SALT_SCALE))));
  if (s !== 1) o.scale = s;
  if (p.rotJitter > 0) {
    const r = round4(((p.rotJitter * Math.PI) / 180) * signed(scatterHash(gx, gy, g.seed ^ SALT_ROT)));
    if (r !== 0) o.rot = r;
  }
  if (p.flipChance > 0 && scatterHash(gx, gy, g.seed ^ SALT_FLIP) % 1000 < Math.round(p.flipChance * 1000)) o.flipX = true;
  return o;
}

/** FNV-1a over objects' JSON (golden hashes). */
export function hashObjects(objs: readonly PlacedObject[]): string {
  let h = 0x811c9dc5;
  const s = JSON.stringify(objs);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}
