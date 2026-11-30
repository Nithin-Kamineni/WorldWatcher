/** A scatter job: plain data in, accepted cells out. The same `prepareScatter` (eligibility) runs
 * for the brush on the main thread, for area fills in `workers/scatter.worker.ts`, and in front
 * of the GPU selection (`gpuSelect.ts`), so every path decides from identical inputs.
 *
 * Regions (where objects may land):
 *   circle    - a brush dab
 *   rect      - a box (the whole canvas for "fill land / water")
 *   paths     - a lasso selection / polygon (world px, non-zero winding), rasterised coarsely
 *   connected - the land (or sea) patch under a point, 4-connected on the land mask
 * `clip` additionally keeps only land or only water (land coverage >= 128 at the anchor).
 * `blockers` are existing objects' anchors: nothing is placed closer than the spacing to one.
 *
 * Pure: no DOM, no Pixi. */
import { capHalfWidthMask, sphereDistance } from '../../../engine/sphereCap';
import { floodFill, floodFillWrapX } from '../paint/colourFill';
import { pathsBounds, rasterizePaths, type Paths } from '../raster/polygon';
import { acceptedCells, candidatesFor, cellRectFor, eligibility, greedyFinish, MAX_CELLS, normalizeScatterParams, scatterGrid, UNITS, WRAP_REACH, wrapColumns, type CandidateWrap, type Candidates, type CellRect, type ScatterGrid, type ScatterParams } from './placement';

export type ScatterRegion =
  /** `rx` (Plan/10 GLB6): an axis-aligned ellipse, half-width rx, half-height r. `sphere`
   * (GLB-S3, a globe dab): the exact spherical cap - every point within great-circle distance r
   * (vertical px) of the centre on the equirect canvas; wins over `rx`. */
  | { kind: 'circle'; x: number; y: number; r: number; rx?: number; sphere?: boolean }
  | { kind: 'rect'; x: number; y: number; w: number; h: number }
  | { kind: 'paths'; paths: Paths }
  | { kind: 'connected'; x: number; y: number };

export type ScatterClip = 'all' | 'land' | 'water';

/** Copies of the land mask's tiles (R8), or null when the map has no land (battlemap). */
export interface LandTiles {
  /** Mask px per world px. */
  scale: number;
  tileSize: number;
  tiles: Array<[number, Uint8Array]>;
}

export interface ScatterJobInput {
  params: ScatterParams;
  canvas: { width: number; height: number };
  region: ScatterRegion;
  clip: ScatterClip;
  land: LandTiles | null;
  /** Existing anchors that block, world px, flat [x0, y0, x1, y1, ...]. */
  blockers: Float64Array;
  /** Most NEW objects to place (the brush's rate cap), highest priority first. */
  limit?: number;
  /** Plan/10 GLB7: a globe (equirect) map - x wraps at canvas.width. Candidate cells wrap
   * (placement.ts CandidateWrap), a brush circle crossing the seam fills both sides, a connected
   * land patch floods across it, and blockers on the other side count. Omitted = flat. */
  wrapX?: boolean;
}

export interface ScatterJobOutput {
  /** Accepted global cells, flat [gx, gy, ...], row-major. */
  cells: Int32Array;
  /** Cells looked at / eligible. */
  candidates: number;
  eligible: number;
  ms: number;
  backend: 'cpu' | 'gpu';
  /** GPU rounds run before the CPU finished the rest (gpu backend only). */
  gpuRounds?: number;
  /** Undecided cells the CPU finished after the GPU rounds. */
  cpuFinished?: number;
}

export type ScatterBackendPref = 'auto' | 'cpu' | 'gpu';

export interface ScatterWorkerRequest {
  id: number;
  input: ScatterJobInput;
  backend: ScatterBackendPref;
}

/** Below this many cells the GPU's upload + readback costs more than the CPU sort. */
export const GPU_MIN_CELLS = 64 * 1024;

/** Land sampler: 0..255 at a world point (same rule as SparseMaskTiles.sample). */
export function landSampler(land: LandTiles): (x: number, y: number) => number {
  const map = new Map(land.tiles);
  const ts = land.tileSize;
  let lastKey = -1;
  let last: Uint8Array | undefined;
  return (x, y) => {
    const mx = Math.floor(x * land.scale);
    const my = Math.floor(y * land.scale);
    if (mx < 0 || my < 0) return 0;
    const tx = Math.floor(mx / ts);
    const ty = Math.floor(my / ts);
    const key = ty * 65536 + tx;
    if (key !== lastKey) {
      lastKey = key;
      last = map.get(key);
    }
    return last ? last[(my - ty * ts) * ts + (mx - tx * ts)] : 0;
  };
}

/** Coverage grids are at most this many px on the long side. */
const GRID_MAX = 2048;

interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function regionBox(r: ScatterRegion, canvas: { width: number; height: number }, wrapX = false): Box | null {
  let b: Box | null;
  if (r.kind === 'circle') {
    const hx = r.sphere ? capHalfWidthMask(r.y, r.r, canvas.width, canvas.height) : (r.rx ?? r.r);
    b = { minX: r.x - hx, minY: r.y - r.r, maxX: r.x + hx, maxY: r.y + r.r };
  }
  else if (r.kind === 'rect') b = { minX: r.x, minY: r.y, maxX: r.x + r.w, maxY: r.y + r.h };
  else if (r.kind === 'paths') b = pathsBounds(r.paths);
  else b = { minX: 0, minY: 0, maxX: canvas.width, maxY: canvas.height };
  if (!b) return null;
  // A globe's brush circle, lasso / polygon or box keeps its unwrapped x extent (at most one
  // period): it fills across the seam (GLB-S3: paths and rects too, not only circles).
  const free = wrapX && r.kind !== 'connected';
  const out = {
    minX: free ? Math.max(b.minX, b.maxX - canvas.width) : Math.max(0, b.minX),
    minY: Math.max(0, b.minY),
    maxX: free ? b.maxX : Math.min(canvas.width, b.maxX),
    maxY: Math.min(canvas.height, b.maxY),
  };
  return out.maxX > out.minX && out.maxY > out.minY ? out : null;
}

/** A coverage grid over a world box: inside = coverage >= 128 at the point. */
function gridTest(box: Box, build: (scale: number, rect: { x: number; y: number; w: number; h: number }) => Uint8Array): (x: number, y: number) => boolean {
  const long = Math.max(box.maxX - box.minX, box.maxY - box.minY);
  const scale = Math.min(1, GRID_MAX / long);
  const rect = { x: Math.floor(box.minX * scale), y: Math.floor(box.minY * scale), w: 0, h: 0 };
  rect.w = Math.ceil(box.maxX * scale) - rect.x + 1;
  rect.h = Math.ceil(box.maxY * scale) - rect.y + 1;
  const cov = build(scale, rect);
  return (x, y) => {
    const gx = Math.floor(x * scale) - rect.x;
    const gy = Math.floor(y * scale) - rect.y;
    return gx >= 0 && gy >= 0 && gx < rect.w && gy < rect.h && cov[gy * rect.w + gx] >= 128;
  };
}

/** Existing anchors closer than `spacing` (world px) block. Bucketed by spacing. */
function blockerTest(blockers: Float64Array, spacing: number): ((x: number, y: number) => boolean) | null {
  if (!blockers.length) return null;
  const cell = spacing;
  const buckets = new Map<number, number[]>();
  const key = (bx: number, by: number) => by * 1048576 + bx;
  for (let i = 0; i < blockers.length; i += 2) {
    const k = key(Math.floor(blockers[i] / cell), Math.floor(blockers[i + 1] / cell));
    let b = buckets.get(k);
    if (!b) buckets.set(k, (b = []));
    b.push(i);
  }
  const s2 = spacing * spacing;
  return (x, y) => {
    const bx = Math.floor(x / cell);
    const by = Math.floor(y / cell);
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const b = buckets.get(key(bx + dx, by + dy));
        if (!b) continue;
        for (const i of b) {
          const ex = blockers[i] - x;
          const ey = blockers[i + 1] - y;
          if (ex * ex + ey * ey < s2) return true;
        }
      }
    return false;
  };
}

export interface PreparedScatter {
  params: ScatterParams;
  grid: ScatterGrid;
  cand: Candidates;
  /** 1 = eligible. */
  elig: Uint8Array;
  eligible: number;
}

/** Candidates + eligibility for a job, or null when the region is empty. Throws when the job
 * would cover more than MAX_CELLS cells. */
export function prepareScatter(input: ScatterJobInput): PreparedScatter | null {
  const params = normalizeScatterParams(input.params);
  const grid = scatterGrid(params);
  const wrapX = !!input.wrapX;
  const box = regionBox(input.region, input.canvas, wrapX);
  if (!box) return null;
  const { width, height } = input.canvas;
  let rect: CellRect;
  let wrap: CandidateWrap | undefined;
  if (wrapX) {
    ({ rect, wrap } = wrapCellRect(grid, box, width));
  } else rect = cellRectFor(grid, box.minX, box.minY, box.maxX, box.maxY);
  if (rect.w * rect.h > MAX_CELLS) throw new Error(`Too many candidates (${rect.w * rect.h}); raise the spacing or fill a smaller area.`);
  const cand = candidatesFor(grid, rect, wrap);
  const sample = input.land ? landSampler(input.land) : null;
  const r = input.region;
  let inRegion: (x: number, y: number) => boolean;
  if (r.kind === 'circle' && r.sphere) {
    inRegion = (x, y) => sphereDistance(r.x, r.y, x, y, width, height) <= r.r;
  } else if (r.kind === 'circle' && r.rx !== undefined && r.rx !== r.r) {
    const k = r.r / r.rx;
    const r2 = r.r * r.r;
    inRegion = (x, y) => (x - r.x) * k * ((x - r.x) * k) + (y - r.y) * (y - r.y) <= r2;
  } else if (r.kind === 'circle') {
    const r2 = r.r * r.r;
    inRegion = (x, y) => (x - r.x) * (x - r.x) + (y - r.y) * (y - r.y) <= r2;
  } else if (r.kind === 'rect') inRegion = (x, y) => x >= r.x && y >= r.y && x < r.x + r.w && y < r.y + r.h;
  else if (r.kind === 'paths') inRegion = gridTest(box, (scale, rc) => rasterizePaths(r.paths, scale, rc));
  else {
    // The connected land / water patch under (x, y), on a coarse copy of the land mask.
    inRegion = gridTest(box, (scale, rc) => {
      const land = new Uint8Array(rc.w * rc.h);
      if (sample) for (let y = 0; y < rc.h; y++) for (let x = 0; x < rc.w; x++) land[y * rc.w + x] = sample((rc.x + x + 0.5) / scale, (rc.y + y + 0.5) / scale) >= 128 ? 1 : 0;
      const seed = { x: Math.floor(r.x * scale) - rc.x, y: Math.floor(r.y * scale) - rc.y };
      if (seed.x < 0 || seed.y < 0 || seed.x >= rc.w || seed.y >= rc.h) return new Uint8Array(rc.w * rc.h);
      const side = land[seed.y * rc.w + seed.x];
      // Globe: the patch continues across the seam (the grid's columns 0..ceil(W*scale)-1 wrap).
      if (wrapX) return floodFillWrapX(rc.w, rc.h, Math.max(1, Math.min(rc.w, Math.ceil(width * scale) - rc.x)), seed, (i) => land[i] === side);
      return floodFill(rc.w, rc.h, seed, (i) => land[i] === side);
    });
  }
  const blocked = blockerTest(wrapX ? wrapBlockers(input.blockers, params.spacing, width) : input.blockers, params.spacing);
  const clip = input.clip;
  // Globe (GLB-S3): a region drawn past an edge (a lasso across the seam) also holds candidates a
  // period away - in a cyclic rect vx is the real x, so test the region at vx +- W as well.
  const inRegionAt = wrapX ? (vx: number, y: number) => inRegion(vx, y) || inRegion(vx - width, y) || inRegion(vx + width, y) : inRegion;
  // x = the candidate's real map position; vx = where the region sees it (unwrapped near the seam).
  const inside = (x: number, y: number, vx: number): boolean => {
    if (x < 0 || y < 0 || x >= width || y >= height) return false;
    if (!inRegionAt(vx, y)) return false;
    if (clip !== 'all') {
      const isLand = sample ? sample(x, y) >= 128 : true;
      if ((clip === 'land') !== isLand) return false;
    }
    return !(blocked && blocked(x, y));
  };
  const elig = eligibility(cand, inside);
  let eligible = 0;
  for (let i = 0; i < elig.length; i++) eligible += elig[i];
  return { params, grid, cand, elig, eligible };
}

/** The CPU path: eligibility, then the greedy selection. The reference every other path matches. */
export function runScatterJobCpu(input: ScatterJobInput): ScatterJobOutput {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const p = prepareScatter(input);
  if (!p) return { cells: new Int32Array(0), candidates: 0, eligible: 0, ms: 0, backend: 'cpu' };
  const state = p.elig.slice();
  greedyFinish(p.grid, p.cand, state, input.limit ?? Infinity);
  const cells = acceptedCells(p.grid, p.cand.rect, state, p.cand.wrap);
  return { cells, candidates: state.length, eligible: p.eligible, ms: (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0, backend: 'cpu' };
}

/** Globe maps: the candidate rect for a (possibly seam-crossing) world box - a virtual window of
 * unwrapped columns, or the whole period (cyclic) when the window would come within reach of
 * itself across the seam. See placement.ts CandidateWrap. */
export function wrapCellRect(g: ScatterGrid, box: Box, widthPx: number): { rect: CellRect; wrap: CandidateWrap } {
  const cols = wrapColumns(g, widthPx);
  const widthUnits = Math.round(widthPx * UNITS);
  const gy0 = Math.max(0, Math.floor((box.minY * UNITS) / g.C));
  const gy1 = Math.max(gy0, Math.floor((box.maxY * UNITS) / g.C));
  let gx0 = Math.floor((box.minX * UNITS) / g.C);
  let gx1 = Math.max(gx0, Math.floor((box.maxX * UNITS) / g.C));
  // GLB-S3: when a period isn't a whole number of cells (the last column is partial, by
  // d = cols x C - W units), virtual columns past the left edge sit d units RIGHT of v x C and
  // those past the right edge d units LEFT of it - so the box's first / last d units fall in the
  // next column out. Without it a lasso drawn past the left edge missed a sliver of candidates.
  if (cols * g.C !== widthUnits) {
    if (gx0 < 0) gx0--;
    if (gx1 + 1 >= cols) gx1++;
  }
  const h = gy1 - gy0 + 1;
  if (gx1 - gx0 + 1 + 2 * WRAP_REACH >= cols) return { rect: { gx0: 0, gy0, w: cols, h }, wrap: { cols, widthUnits, cyclic: true } };
  return { rect: { gx0, gy0, w: gx1 - gx0 + 1, h }, wrap: { cols, widthUnits, cyclic: false } };
}

/** Globe maps: blockers within `spacing` of either edge also count from the other side. */
export function wrapBlockers(blockers: Float64Array, spacing: number, widthPx: number): Float64Array {
  const extra: number[] = [];
  for (let i = 0; i < blockers.length; i += 2) {
    const x = blockers[i];
    if (x < spacing) extra.push(x + widthPx, blockers[i + 1]);
    if (x > widthPx - spacing) extra.push(x - widthPx, blockers[i + 1]);
  }
  if (!extra.length) return blockers;
  const out = new Float64Array(blockers.length + extra.length);
  out.set(blockers);
  out.set(extra, blockers.length);
  return out;
}

/** Moved to paint/colourFill.ts (the bucket fill floods across the seam too); re-exported. */
export { floodFillWrapX };
