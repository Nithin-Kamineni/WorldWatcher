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
import { floodFill } from '../paint/colourFill';
import { pathsBounds, rasterizePaths, type Paths } from '../raster/polygon';
import { acceptedCells, candidatesFor, cellRectFor, eligibility, greedyFinish, MAX_CELLS, normalizeScatterParams, scatterGrid, type Candidates, type CellRect, type ScatterGrid, type ScatterParams } from './placement';

export type ScatterRegion =
  | { kind: 'circle'; x: number; y: number; r: number }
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

function regionBox(r: ScatterRegion, canvas: { width: number; height: number }): Box | null {
  let b: Box | null;
  if (r.kind === 'circle') b = { minX: r.x - r.r, minY: r.y - r.r, maxX: r.x + r.r, maxY: r.y + r.r };
  else if (r.kind === 'rect') b = { minX: r.x, minY: r.y, maxX: r.x + r.w, maxY: r.y + r.h };
  else if (r.kind === 'paths') b = pathsBounds(r.paths);
  else b = { minX: 0, minY: 0, maxX: canvas.width, maxY: canvas.height };
  if (!b) return null;
  const out = { minX: Math.max(0, b.minX), minY: Math.max(0, b.minY), maxX: Math.min(canvas.width, b.maxX), maxY: Math.min(canvas.height, b.maxY) };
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
  const box = regionBox(input.region, input.canvas);
  if (!box) return null;
  const rect: CellRect = cellRectFor(grid, box.minX, box.minY, box.maxX, box.maxY);
  if (rect.w * rect.h > MAX_CELLS) throw new Error(`Too many candidates (${rect.w * rect.h}); raise the spacing or fill a smaller area.`);
  const cand = candidatesFor(grid, rect);
  const { width, height } = input.canvas;
  const sample = input.land ? landSampler(input.land) : null;
  const r = input.region;
  let inRegion: (x: number, y: number) => boolean;
  if (r.kind === 'circle') {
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
      return floodFill(rc.w, rc.h, seed, (i) => land[i] === side);
    });
  }
  const blocked = blockerTest(input.blockers, params.spacing);
  const clip = input.clip;
  const inside = (x: number, y: number): boolean => {
    if (x < 0 || y < 0 || x >= width || y >= height) return false;
    if (!inRegion(x, y)) return false;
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
  const cells = acceptedCells(p.grid, p.cand.rect, state);
  return { cells, candidates: state.length, eligible: p.eligible, ms: (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0, backend: 'cpu' };
}
