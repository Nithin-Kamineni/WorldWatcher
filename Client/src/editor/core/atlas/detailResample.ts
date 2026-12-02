/** Detail-map terrain resampling (Phase 8, 10R): the parent's land / freshwater / paint / Unexplored (Plan/10) mask tiles,
 * cropped and upsampled into the child's tiles.
 *
 * Bilinear, in INTEGER maths for the blend (8-bit fractional weights, one rounding at the end), so
 * the same inputs give byte-identical tiles everywhere - the main thread, a worker and node (the
 * golden hash in `detailResample.test.ts` pins it). The source coordinate of each destination
 * pixel centre is computed once per row / column with plain float maths (IEEE, deterministic) and
 * then quantised. Source px outside the parent's mask clamp to its edge.
 *
 * Works on any channel count (1 = R8 land / freshwater / weight masks, 4 = premultiplied RGBA
 * colour paint, where per-channel bilinear of premultiplied values is exactly right).
 *
 * Pure: no DOM, no Pixi. Runs in `workers/detailResample.worker.ts` for big crops. */
import { tileKey } from '../../../engine/maskTiles';
import type { Rect } from './detailRect';

export interface ResampleSource {
  tileSize: number;
  channels: 1 | 4;
  /** The parent store's mask size (clamp bounds). */
  maskWidth: number;
  maskHeight: number;
  /** Tiles by key (engine/maskTiles tileKey). Missing = all zero. */
  tiles: Map<number, Uint8Array>;
}

export interface ResampleTarget {
  /** Source rect in the PARENT store's mask px (detailRect.maskResampleSpec, at this store's scale). */
  src: Rect;
  /** The child store's mask size. */
  dstWidth: number;
  dstHeight: number;
}

export interface ResampleJob {
  source: ResampleSource;
  target: ResampleTarget;
}

/** Output: non-empty child tiles by key, tileSize² x channels bytes each. */
export type ResampledTiles = Array<[number, Uint8Array]>;

/** Per-axis lookup: for each destination index, the two source indices and the weight (0..256)
 * of the second. */
function axis(dst: number, srcStart: number, srcLen: number, srcMax: number): { i0: Int32Array; i1: Int32Array; w: Int32Array } {
  const i0 = new Int32Array(dst);
  const i1 = new Int32Array(dst);
  const w = new Int32Array(dst);
  const k = srcLen / dst;
  for (let d = 0; d < dst; d++) {
    const s = srcStart + (d + 0.5) * k - 0.5;
    const f = Math.floor(s);
    let frac = Math.round((s - f) * 256);
    let a = f;
    if (frac === 256) {
      a = f + 1;
      frac = 0;
    }
    const b = a + 1;
    i0[d] = Math.max(0, Math.min(srcMax - 1, a));
    i1[d] = Math.max(0, Math.min(srcMax - 1, b));
    w[d] = frac;
  }
  return { i0, i1, w };
}

/** Copy source row `y`, columns [c0, c1], into `out` (channels interleaved). */
function readRow(src: ResampleSource, y: number, c0: number, c1: number, out: Uint8Array): void {
  const ts = src.tileSize;
  const ch = src.channels;
  const ty = Math.floor(y / ts);
  const ry = y - ty * ts;
  let x = c0;
  while (x <= c1) {
    const tx = Math.floor(x / ts);
    const end = Math.min(c1, tx * ts + ts - 1);
    const tile = src.tiles.get(tileKey(tx, ty));
    const o = (x - c0) * ch;
    const n = (end - x + 1) * ch;
    if (tile) {
      const s = (ry * ts + (x - tx * ts)) * ch;
      out.set(tile.subarray(s, s + n), o);
    } else out.fill(0, o, o + n);
    x = end + 1;
  }
}

/** Does any source tile intersect the px box [x0..x1] x [y0..y1]? */
function anySource(src: ResampleSource, x0: number, y0: number, x1: number, y1: number): boolean {
  const ts = src.tileSize;
  for (let ty = Math.floor(y0 / ts); ty <= Math.floor(y1 / ts); ty++) for (let tx = Math.floor(x0 / ts); tx <= Math.floor(x1 / ts); tx++) if (src.tiles.has(tileKey(tx, ty))) return true;
  return false;
}

/** Resample the crop into the child's tiles. `onlyKeys` limits the output (tests / partial work). */
export function resampleTiles(job: ResampleJob, onlyKeys?: ReadonlySet<number>): ResampledTiles {
  const { source: src, target } = job;
  const ts = src.tileSize;
  const ch = src.channels;
  const dw = Math.max(1, Math.round(target.dstWidth));
  const dh = Math.max(1, Math.round(target.dstHeight));
  const ax = axis(dw, target.src.x, target.src.width, src.maskWidth);
  const ay = axis(dh, target.src.y, target.src.height, src.maskHeight);
  const tilesX = Math.ceil(dw / ts);
  const tilesY = Math.ceil(dh / ts);
  const out: ResampledTiles = [];
  for (let ty = 0; ty < tilesY; ty++) {
    const y0 = ty * ts;
    const y1 = Math.min(dh, y0 + ts) - 1;
    for (let tx = 0; tx < tilesX; tx++) {
      const key = tileKey(tx, ty);
      if (onlyKeys && !onlyKeys.has(key)) continue;
      const x0 = tx * ts;
      const x1 = Math.min(dw, x0 + ts) - 1;
      const c0 = ax.i0[x0];
      const c1 = ax.i1[x1];
      const r0 = ay.i0[y0];
      const r1 = ay.i1[y1];
      if (!anySource(src, c0, r0, c1, r1)) continue;
      const span = c1 - c0 + 1;
      const rowA = new Uint8Array(span * ch);
      const rowB = new Uint8Array(span * ch);
      let haveA = -1;
      let haveB = -1;
      const tile = new Uint8Array(ts * ts * ch);
      let any = false;
      for (let y = y0; y <= y1; y++) {
        const ya = ay.i0[y];
        const yb = ay.i1[y];
        const wy = ay.w[y];
        // Rows advance monotonically: reuse what is already read.
        if (haveA !== ya) {
          if (haveB === ya) {
            rowA.set(rowB);
          } else readRow(src, ya, c0, c1, rowA);
          haveA = ya;
        }
        if (haveB !== yb) {
          readRow(src, yb, c0, c1, rowB);
          haveB = yb;
        }
        const wy0 = 256 - wy;
        let o = ((y - y0) * ts) * ch;
        for (let x = x0; x <= x1; x++) {
          const a = (ax.i0[x] - c0) * ch;
          const b = (ax.i1[x] - c0) * ch;
          const wx = ax.w[x];
          const wx0 = 256 - wx;
          for (let c = 0; c < ch; c++) {
            const top = rowA[a + c] * wx0 + rowA[b + c] * wx;
            const bot = rowB[a + c] * wx0 + rowB[b + c] * wx;
            const v = (top * wy0 + bot * wy + 32768) >> 16;
            tile[o + c] = v;
            if (v) any = true;
          }
          o += ch;
        }
      }
      if (any) out.push([key, tile]);
    }
  }
  return out;
}

/** A reprojected resample (Plan 12 S5, geoFrame.ts): each destination row reads ONE source row
 * position `rows[3r]` and source x = `rows[3r+1] + rows[3r+2] * (col + 0.5) - 0.5` (mask px).
 * `wrapX` wraps source columns (a globe parent); otherwise they clamp like `resampleTiles`. */
export interface RowResampleJob {
  source: ResampleSource;
  dstWidth: number;
  dstHeight: number;
  rows: Float64Array;
  wrapX: boolean;
}

const q8 = (s: number): [number, number] => {
  const f = Math.floor(s);
  let frac = Math.round((s - f) * 256);
  let a = f;
  if (frac === 256) {
    a = f + 1;
    frac = 0;
  }
  return [a, frac];
};

/** Same integer bilinear blend as `resampleTiles`, but the source position comes from `rows`.
 * Byte-identical on every thread (float maths per row and column, one quantisation). Works a band
 * of tile rows at a time: each destination row reads its two source rows once, whole. */
export function resampleRows(job: RowResampleJob, onlyKeys?: ReadonlySet<number>): ResampledTiles {
  const src = job.source;
  const ts = src.tileSize;
  const ch = src.channels;
  const dw = Math.max(1, Math.round(job.dstWidth));
  const dh = Math.max(1, Math.round(job.dstHeight));
  const mw = src.maskWidth;
  const mh = src.maskHeight;
  const colOf = (x: number) => (job.wrapX ? ((x % mw) + mw) % mw : Math.max(0, Math.min(mw - 1, x)));
  const rowOf = (y: number) => Math.max(0, Math.min(mh - 1, y));
  const tilesX = Math.ceil(dw / ts);
  const tilesY = Math.ceil(dh / ts);
  const rowA = new Uint8Array(mw * ch);
  const rowB = new Uint8Array(mw * ch);
  const xa = new Int32Array(dw);
  const xb = new Int32Array(dw);
  const xw = new Int32Array(dw);
  // Source tile rows that hold anything (the empty-band skip).
  const srcRowsWithTiles = new Set<number>();
  for (const k of src.tiles.keys()) srcRowsWithTiles.add(tileRowOfKey(k));
  const out: ResampledTiles = [];
  for (let ty = 0; ty < tilesY; ty++) {
    const y0 = ty * ts;
    const y1 = Math.min(dh, y0 + ts) - 1;
    let lo = Infinity;
    let hi = -Infinity;
    for (let y = y0; y <= y1; y++) {
      lo = Math.min(lo, job.rows[y * 3]);
      hi = Math.max(hi, job.rows[y * 3]);
    }
    let bandHasSource = false;
    for (let r = Math.floor(rowOf(Math.floor(lo)) / ts); r <= Math.floor(rowOf(Math.floor(hi) + 1) / ts); r++) if (srcRowsWithTiles.has(r)) bandHasSource = true;
    if (!bandHasSource) continue;
    const tiles: Array<Uint8Array | null> = new Array(tilesX).fill(null);
    const any = new Uint8Array(tilesX);
    for (let y = y0; y <= y1; y++) {
      const [ya0, wy] = q8(job.rows[y * 3]);
      readFullRow(src, rowOf(ya0), rowA);
      readFullRow(src, rowOf(ya0 + 1), rowB);
      const a = job.rows[y * 3 + 1];
      const b = job.rows[y * 3 + 2];
      for (let x = 0; x < dw; x++) {
        const [s0, w] = q8(a + b * (x + 0.5) - 0.5);
        xa[x] = colOf(s0) * ch;
        xb[x] = colOf(s0 + 1) * ch;
        xw[x] = w;
      }
      const wy0 = 256 - wy;
      for (let tx = 0; tx < tilesX; tx++) {
        if (onlyKeys && !onlyKeys.has(tileKey(tx, ty))) continue;
        const x0 = tx * ts;
        const x1 = Math.min(dw, x0 + ts) - 1;
        let tile = tiles[tx];
        let o = (y - y0) * ts * ch;
        for (let x = x0; x <= x1; x++) {
          const wx = xw[x];
          const wx0 = 256 - wx;
          const ia = xa[x];
          const ib = xb[x];
          for (let c = 0; c < ch; c++) {
            const top = rowA[ia + c] * wx0 + rowA[ib + c] * wx;
            const bot = rowB[ia + c] * wx0 + rowB[ib + c] * wx;
            const v = (top * wy0 + bot * wy + 32768) >> 16;
            if (v) {
              if (!tile) tile = tiles[tx] = new Uint8Array(ts * ts * ch);
              tile[o + c] = v;
              any[tx] = 1;
            }
          }
          o += ch;
        }
      }
    }
    for (let tx = 0; tx < tilesX; tx++) if (any[tx]) out.push([tileKey(tx, ty), tiles[tx]!]);
  }
  return out;
}

function tileRowOfKey(k: number): number {
  return Math.floor(k / 65536);
}

/** One whole source row (all columns) into `out`; missing tiles read as zero. */
function readFullRow(src: ResampleSource, y: number, out: Uint8Array): void {
  readRow(src, y, 0, src.maskWidth - 1, out);
}

/** FNV-1a over bytes, for golden tests and quick equality. Integer-only. */
export function hashBytes(bytes: Uint8Array, h = 0x811c9dc5): number {
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

// ---------------------------------------------------------------------------- runner

/** Over this many destination mask px a job runs in the worker (charter S2). */
export const RESAMPLE_WORKER_PX = 256 * 1024;

type Runner = (job: ResampleJob | RowResampleJob) => Promise<ResampledTiles>;
let runner: Runner | null | undefined;

function workerRunner(): Runner | null {
  if (runner !== undefined) return runner;
  if (typeof Worker === 'undefined') return (runner = null);
  try {
    const worker = new Worker(new URL('../../workers/detailResample.worker.ts', import.meta.url), { type: 'module' });
    let seq = 0;
    const pending = new Map<number, { resolve: (o: ResampledTiles) => void; reject: (e: Error) => void }>();
    worker.onmessage = (e: MessageEvent<{ id: number; out?: ResampledTiles; error?: string }>) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      if (e.data.out) p.resolve(e.data.out);
      else p.reject(new Error(e.data.error ?? 'resample worker failed'));
    };
    worker.onerror = () => {
      for (const p of pending.values()) p.reject(new Error('resample worker crashed'));
      pending.clear();
    };
    runner = (job) =>
      new Promise((resolve, reject) => {
        const id = ++seq;
        pending.set(id, { resolve, reject });
        // Tiles are COPIED (the caller's store keeps its own bytes).
        worker.postMessage({ id, job });
      });
  } catch {
    runner = null;
  }
  return runner;
}

/** Tests: force the sync path (null). */
export function setResampleRunner(r: Runner | null): void {
  runner = r;
}

/** Resample in the worker when big (and one exists), else right here. Same bytes either way. */
export async function runResample(job: ResampleJob | RowResampleJob): Promise<ResampledTiles> {
  const px = 'rows' in job ? job.dstWidth * job.dstHeight : job.target.dstWidth * job.target.dstHeight;
  const r = px > RESAMPLE_WORKER_PX ? workerRunner() : null;
  if (r) return r(job);
  return 'rows' in job ? resampleRows(job) : resampleTiles(job);
}
