/** Raster edits that are not plain brush dabs (Plan/03 §4: lasso fill / erase / cut / copy /
 * paste / mirror, raise / lower coast). Pure functions over a SparseMaskTiles; every write goes
 * through its region primitives, so `beforeWrite` fires and an open RasterCommand captures it.
 *
 * Lasso actions are packaged as a `RegionJob` that runs the same code either right here or in
 * `raster.worker` (`RegionOps`), on a scratch store holding copies of just the tiles the job
 * touches, and hands back finished tiles. Same function both ways = identical bytes. */
import { SparseMaskTiles, type MaskTilesOptions } from '../../../engine/maskTiles';
import { mirrorPaths, maskRectOf, rasterizePaths, translatePaths, type Paths, type Rect } from './polygon';
import { runFillJob, type FillJobInput, type FillJobOutput } from '../paint/colourFill';

/** What Copy / Cut leave behind for Paste. Mask px, so a paste is a byte copy (no resampling). */
export interface RasterClipboard {
  /** The mask-px rect it came from (clipped to the canvas). */
  rect: Rect;
  scale: number;
  /** Mask value premultiplied by coverage: round(value * cov / 255). */
  data: Uint8Array;
  /** Selection coverage, 0..255. */
  cov: Uint8Array;
  /** The selection it was copied with, world px. */
  paths: Paths;
}

export type PasteMode = 'replace' | 'union';

export type RegionJob =
  | { op: 'fill' | 'erase' | 'cut' | 'copy'; paths: Paths }
  | { op: 'paste'; clip: RasterClipboard; dx: number; dy: number; mode: PasteMode }
  | { op: 'mirror'; paths: Paths; axis: 'h' | 'v' };

export interface RegionJobInput {
  geometry: MaskTilesOptions;
  /** Copies of the existing tiles the job's rect overlaps. */
  tiles: Array<[number, Uint8Array]>;
  job: RegionJob;
}

export interface RegionJobOutput {
  /** Finished tiles to install (null = remove). Only tiles the job changed. */
  tiles: Array<[number, Uint8Array | null]>;
  clipboard?: RasterClipboard | null;
  /** The selection after the job (paste: the pasted shape; mirror: the mirrored one). */
  paths?: Paths;
  ms: number;
}

export interface RegionOps {
  run(input: RegionJobInput): Promise<RegionJobOutput>;
  /** Colour-layer bucket fill (paint/colourFill.ts) - same function here and in the worker. */
  fill?(input: FillJobInput): Promise<FillJobOutput>;
  dispose?(): void;
}

// ------------------------------------------------------------------------------ primitives

function clampRect(r: Rect | null, store: SparseMaskTiles): Rect | null {
  if (!r) return null;
  const x0 = Math.max(0, r.x);
  const y0 = Math.max(0, r.y);
  const x1 = Math.min(store.maskWidth, r.x + r.w);
  const y1 = Math.min(store.maskHeight, r.y + r.h);
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}

/** The mask rect a selection covers on this store, or null when it misses the canvas. */
export function selectionRect(store: SparseMaskTiles, paths: Paths): Rect | null {
  return clampRect(maskRectOf(paths, store.scale), store);
}

/** Fill (raise to full) or erase (lower to nothing) the selection, anti-aliased at its edge.
 * Erase scales what is there by (1 - coverage) - the same as a cut - so erasing an
 * anti-aliased fill leaves at most a faint rim (<= 25%), well under the coast threshold. */
export function fillSelection(store: SparseMaskTiles, paths: Paths, mode: 'fill' | 'erase'): void {
  const rect = selectionRect(store, paths);
  if (!rect) return;
  const cov = rasterizePaths(paths, store.scale, rect);
  if (mode === 'fill') store.writeRegion(rect.x, rect.y, rect.w, rect.h, cov, 'max');
  else clearUnder(store, rect, cov);
}

/** What's under the selection, as a clipboard; null when the selection misses the canvas. */
export function copySelection(store: SparseMaskTiles, paths: Paths): RasterClipboard | null {
  const rect = selectionRect(store, paths);
  if (!rect) return null;
  const cov = rasterizePaths(paths, store.scale, rect);
  const data = store.readRegion(rect.x, rect.y, rect.w, rect.h);
  for (let i = 0; i < data.length; i++) data[i] = premul(data[i], cov[i]);
  return { rect, scale: store.scale, data, cov, paths };
}

const premul = (v: number, c: number) => (c === 255 ? v : c === 0 ? 0 : Math.round((v * c) / 255));

/** Remove the selection's content the way a paste puts it back: v - premul(v, cov). A cut and a
 * paste in the same place give back the original bytes wherever the selection is solid. */
function clearUnder(store: SparseMaskTiles, rect: Rect, cov: Uint8Array): void {
  const v = store.readRegion(rect.x, rect.y, rect.w, rect.h);
  for (let i = 0; i < v.length; i++) v[i] -= premul(v[i], cov[i]);
  store.writeRegion(rect.x, rect.y, rect.w, rect.h, v, 'min');
}

/** Paste a clipboard shifted by (dx, dy) MASK px. 'replace' swaps the selection's content in
 * (water in the clipboard carves); 'union' only adds land. Clipped to the canvas. */
export function pasteClipboard(store: SparseMaskTiles, clip: RasterClipboard, dx: number, dy: number, mode: PasteMode = 'replace'): void {
  const { rect, data, cov } = clip;
  const x = rect.x + dx;
  const y = rect.y + dy;
  const v = store.readRegion(x, y, rect.w, rect.h);
  if (mode === 'union') for (let i = 0; i < v.length; i++) v[i] = Math.max(v[i], data[i]);
  else for (let i = 0; i < v.length; i++) v[i] = v[i] - premul(v[i], cov[i]) + data[i];
  // readRegion gave 0 outside the canvas and writeRegion clips there, so edges just fall off.
  store.writeRegion(x, y, rect.w, rect.h, v, 'set');
}

function flipped(src: Uint8Array, w: number, h: number, axis: 'h' | 'v'): Uint8Array {
  const out = new Uint8Array(src.length);
  for (let y = 0; y < h; y++) {
    const sy = axis === 'v' ? h - 1 - y : y;
    for (let x = 0; x < w; x++) out[y * w + x] = src[sy * w + (axis === 'h' ? w - 1 - x : x)];
  }
  return out;
}

/** Mirror the selection's content in place, about the centre of its bounding box. Returns the
 * mirrored selection (null when there is nothing to mirror). */
export function mirrorSelection(store: SparseMaskTiles, paths: Paths, axis: 'h' | 'v'): Paths | null {
  const clip = copySelection(store, paths);
  if (!clip) return null;
  const { rect } = clip;
  clearUnder(store, rect, clip.cov);
  const flip: RasterClipboard = {
    ...clip,
    data: flipped(clip.data, rect.w, rect.h, axis),
    cov: flipped(clip.cov, rect.w, rect.h, axis),
  };
  pasteClipboard(store, flip, 0, 0, 'replace');
  const c = axis === 'h' ? (rect.x + rect.w / 2) / store.scale : (rect.y + rect.h / 2) / store.scale;
  return mirrorPaths(paths, axis, c);
}

// ------------------------------------------------------------------------------ jobs

/** The mask rect a job reads and writes. */
export function jobRect(store: SparseMaskTiles, job: RegionJob): Rect | null {
  if (job.op === 'paste') return clampRect({ x: job.clip.rect.x + job.dx, y: job.clip.rect.y + job.dy, w: job.clip.rect.w, h: job.clip.rect.h }, store);
  return selectionRect(store, job.paths);
}

/** Mask px a job covers - what decides main thread or worker. */
export function jobArea(store: SparseMaskTiles, job: RegionJob): number {
  const r = jobRect(store, job);
  return r ? r.w * r.h : 0;
}

/** Copies of the existing tiles a job touches - its input. */
export function jobTiles(store: SparseMaskTiles, job: RegionJob): Array<[number, Uint8Array]> {
  const r = jobRect(store, job);
  if (!r) return [];
  const out: Array<[number, Uint8Array]> = [];
  for (const k of store.keysInRect(r.x, r.y, r.w, r.h)) {
    const t = store.getTileByKey(k);
    if (t) out.push([k, t.slice()]);
  }
  return out;
}

/** Run a job on a scratch store. Pure; the worker calls exactly this. */
export function runRegionJob(input: RegionJobInput): RegionJobOutput {
  const t0 = performance.now();
  const store = new SparseMaskTiles(input.geometry);
  for (const [k, t] of input.tiles) store.putTile(k, t);
  const touched = new Set<number>();
  store.beforeWrite = (k) => touched.add(k);
  const job = input.job;
  let clipboard: RasterClipboard | null | undefined;
  let paths: Paths | undefined;
  switch (job.op) {
    case 'fill':
    case 'erase':
      fillSelection(store, job.paths, job.op);
      break;
    case 'copy':
      clipboard = copySelection(store, job.paths);
      break;
    case 'cut':
      clipboard = copySelection(store, job.paths);
      if (clipboard) clearUnder(store, clipboard.rect, clipboard.cov);
      break;
    case 'paste': {
      pasteClipboard(store, job.clip, job.dx, job.dy, job.mode);
      paths = translatePaths(job.clip.paths, job.dx / job.clip.scale, job.dy / job.clip.scale);
      break;
    }
    case 'mirror':
      paths = mirrorSelection(store, job.paths, job.axis) ?? undefined;
      break;
  }
  return {
    tiles: [...touched].map((k) => [k, store.getTileByKey(k) ?? null]),
    clipboard,
    paths,
    ms: performance.now() - t0,
  };
}

export const syncRegionOps: RegionOps = {
  async run(input) {
    return runRegionJob(input);
  },
  async fill(input) {
    return runFillJob(input);
  },
};

// ------------------------------------------------------------------------------ coast brush

export interface CoastDab {
  /** World px. */
  x: number;
  y: number;
  radius: number;
  hardness: number;
  /** 0..1 */
  strength: number;
  /** 0..1: how much the noise decides where the coast moves (0 = evenly). */
  roughness: number;
  mode: 'raise' | 'lower';
  /** World-space noise, -1..1 (`terrainNoise`). */
  noise: (wx: number, wy: number) => number;
  /** Plan/10 GLB6: horizontal stretch rx / ry of the dab's area (a round dab on the globe is an
   * ellipse in the equirect image). Absent / 1 = round, byte-identical. */
  stretchX?: number;
}

/** Push the existing coastline out ('raise') or in ('lower') under one dab: each pixel moves
 * toward the max (or min) of its neighbourhood - a small dilation / erosion - weighted by the
 * brush falloff and by seeded noise, so the coast grows raggedly. Open sea under a raise and
 * solid land under a lower are untouched: it only ever moves a coast that is there. */
/** Half-widths of the rows of the coast brush's neighbourhood, a disc of radius k + 0.3 (index
 * dy + k): k = 1 is a plus, k = 2 a 5x5 without its corners, k = 4 a proper disc. Every pixel it
 * includes lies within k + 0.3 px, so a dab pushes the coast the same distance in every direction. */
export function coastDiscSpans(k: number): number[] {
  const out: number[] = [];
  const r2 = (k + 0.3) * (k + 0.3);
  for (let dy = -k; dy <= k; dy++) out.push(Math.floor(Math.sqrt(r2 - dy * dy)));
  return out;
}

export function coastDab(store: SparseMaskTiles, dab: CoastDab): void {
  const s = store.scale;
  const cx = dab.x * s;
  const cy = dab.y * s;
  const r = Math.max(1, dab.radius * s);
  const sx = dab.stretchX !== undefined && dab.stretchX > 0 ? dab.stretchX : 1;
  // Neighbourhood radius in mask px: bigger brushes push further per dab.
  const k = Math.max(1, Math.min(4, Math.round(r * 0.03)));
  const rx = Math.floor(cx - r * sx) - k;
  const ry = Math.floor(cy - r) - k;
  const w = Math.ceil(cx + r * sx) + k + 1 - rx;
  const h = Math.ceil(cy + r) + k + 1 - ry;
  const src = store.readRegion(rx, ry, w, h);
  const raise = dab.mode === 'raise';
  // ROUND max / min filter over a disc of radius k (ED2a: the old separable square filter grew
  // the coast in a square-ish neighbourhood, so a dab pushed diagonals ~1.4x further). Row dy of
  // the disc spans +-span[dy]; one horizontal max/min per distinct span, then each pixel takes
  // the extreme of those rows.
  const span = coastDiscSpans(k);
  const rows = new Map<number, Uint8Array>();
  for (const hw of new Set(span)) {
    const t = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const o = y * w;
      for (let x = 0; x < w; x++) {
        let m = src[o + x];
        for (let j = Math.max(0, x - hw); j <= Math.min(w - 1, x + hw); j++) {
          const v = src[o + j];
          if (raise ? v > m : v < m) m = v;
        }
        t[o + x] = m;
      }
    }
    rows.set(hw, t);
  }
  const disc = span.map((hw) => rows.get(hw)!);
  const out = src.slice();
  const hard = Math.min(0.999, Math.max(0, dab.hardness));
  const solid = r * hard;
  const fall = Math.max(1e-6, r - solid);
  const strength = Math.min(1, Math.max(0, dab.strength));
  const rough = Math.min(1, Math.max(0, dab.roughness));
  let changed = false;
  for (let y = k; y < h - k; y++) {
    const dy = ry + y + 0.5 - cy;
    for (let x = k; x < w - k; x++) {
      const dx = (rx + x + 0.5 - cx) / sx;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d >= r) continue;
      const i = y * w + x;
      let m = src[i];
      for (let j = -k; j <= k; j++) {
        const v = disc[j + k][(y + j) * w + x];
        if (raise ? v > m : v < m) m = v;
      }
      const old = src[i];
      if (m === old) continue;
      let a = d <= solid ? 1 : 1 - (d - solid) / fall;
      a = a * a * (3 - 2 * a) * strength;
      if (rough > 0) {
        const n = dab.noise((rx + x + 0.5) / s, (ry + y + 0.5) / s);
        // Remap -1..1 so roughly half the coast holds still at full roughness.
        const t = Math.min(1, Math.max(0, (n + 0.15) / 0.5));
        a *= 1 - rough + rough * t * t * (3 - 2 * t);
      }
      const next = Math.round(old + (m - old) * a);
      if (next !== old) {
        out[i] = next;
        changed = true;
      }
    }
  }
  if (changed) store.writeRegion(rx, ry, w, h, out, 'set');
}
