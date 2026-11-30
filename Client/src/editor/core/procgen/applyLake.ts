/** Writing a lake into the freshwater mask - one undo step through Editor.editRaster, or for a big
 * lake (over LAKE_WORKER_PX mask px) Editor.editRasterAsync with the rasterising done in
 * workers/lake.worker.ts. Both run `lakeJob`, the same pure function, so the bytes are identical
 * either way; the worker hands back finished tiles that the main thread installs with
 * `replaceTile` (O(1) each, captured by the command). Only captured primitives are used:
 * `writeRegion` (sync path) and `replaceTile` (worker path) - never putTile/setTile. */
import { SparseMaskTiles, type MaskTilesOptions } from '../../../engine/maskTiles';
import { ensureFreshwaterLayer } from '../document/freshwater';
import type { Editor } from '../Editor';
import { LAKE_WORKER_PX, lakeBounds, lakeCopyShifts, lakeRegion, normalizeLakeParams, type LakeParams } from './lake';

export interface LakeJobInput {
  params: LakeParams;
  geometry: MaskTilesOptions;
  /** Copies of the existing freshwater tiles the lake's rect overlaps (and its wrapped copies'). */
  tiles: Array<[number, Uint8Array]>;
  /** Plan/10 GLB7: a globe map - a lake past either edge is also written across the seam. */
  wrapX?: boolean;
}

export interface LakeJobOutput {
  /** Finished tiles to install (null = remove). Only tiles the lake changed. */
  tiles: Array<[number, Uint8Array | null]>;
  ms: number;
}

/** Rasterise the lake onto a scratch store holding copies of the tiles it overlaps ('max': a lake
 * only adds water) and return the tiles it changed. Pure; runs in the worker or right here. */
export function lakeJob(input: LakeJobInput): LakeJobOutput {
  const t0 = performance.now();
  const scratch = new SparseMaskTiles(input.geometry);
  for (const [k, t] of input.tiles) scratch.putTile(k, t);
  const changed = writeLake(scratch, input.params, !!input.wrapX);
  return { tiles: changed.map((k) => [k, scratch.getTileByKey(k) ?? null]), ms: performance.now() - t0 };
}

/** Write a lake ('max'), plus its copies across the seam on a globe map: each copy is
 * rasterised at its own pixel centres (`lakeRegion(..., shift)`, GLB-S3), so it lines up exactly
 * whatever the canvas width. Changed keys. */
function writeLake(s: Pick<SparseMaskTiles, 'writeRegion' | 'width' | 'scale'>, params: LakeParams, wrapX: boolean): number[] {
  const r = lakeRegion(params, s.scale);
  const changed = s.writeRegion(r.mx, r.my, r.w, r.h, r.data, 'max');
  if (!wrapX) return changed;
  const keys = new Set(changed);
  for (const shift of lakeCopyShifts(params, s.width)) {
    const c = lakeRegion(params, s.scale, shift);
    for (const k of s.writeRegion(c.mx, c.my, c.w, c.h, c.data, 'max')) keys.add(k);
  }
  return [...keys];
}

type LakeRunner = (input: LakeJobInput) => Promise<LakeJobOutput>;
let runner: LakeRunner | null | undefined;

/** The worker runner (browser), or null where there are no workers (node tests: sync instead). */
function workerRunner(): LakeRunner | null {
  if (runner !== undefined) return runner;
  if (typeof Worker === 'undefined') return (runner = null);
  try {
    const worker = new Worker(new URL('../../workers/lake.worker.ts', import.meta.url), { type: 'module' });
    let seq = 0;
    const pending = new Map<number, { resolve: (o: LakeJobOutput) => void; reject: (e: Error) => void }>();
    worker.onmessage = (e: MessageEvent<{ id: number; out?: LakeJobOutput; error?: string }>) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      if (e.data.out) p.resolve(e.data.out);
      else p.reject(new Error(e.data.error ?? 'lake worker failed'));
    };
    worker.onerror = () => {
      for (const p of pending.values()) p.reject(new Error('lake worker crashed'));
      pending.clear();
    };
    runner = (input) =>
      new Promise((resolve, reject) => {
        const id = ++seq;
        pending.set(id, { resolve, reject });
        worker.postMessage({ id, input }, input.tiles.map(([, t]) => t.buffer as ArrayBuffer));
      });
  } catch {
    runner = null;
  }
  return runner;
}

/** Tests: force the sync path (null) or a fake runner. */
export function setLakeRunner(r: LakeRunner | null): void {
  runner = r;
}

/** Place a lake: ONE undo step labelled "Add lake". Adds the freshwater layer first if the map
 * predates it. Resolves true when something was written (false: refused, or nothing changed). */
export async function addLake(editor: Editor, raw: Partial<LakeParams>): Promise<boolean> {
  const params = normalizeLakeParams(raw);
  const layerId = await ensureFreshwaterLayer(editor);
  const store = editor.rasterFor(layerId);
  const b = lakeBounds(params, store.scale);
  const wrapX = editor.doc.canvas.projection === 'equirect';
  const run = b.w * b.h > LAKE_WORKER_PX ? workerRunner() : null;
  if (!run) {
    return editor.editRaster(layerId, 'Add lake', (s) => {
      writeLake(s, params, wrapX);
    });
  }
  return editor.editRasterAsync(layerId, 'Add lake', async (s) => {
    // Read synchronously (before the first await): the layer is busy, so this is still what is
    // there when the writer runs.
    const tiles: Array<[number, Uint8Array]> = [];
    const seen = new Set<number>();
    for (const shift of [0, ...(wrapX ? lakeCopyShifts(params, s.width) : [])]) {
      const cb = lakeBounds(params, s.scale, shift);
      for (const k of s.keysInRect(cb.mx, cb.my, cb.w, cb.h)) {
        const t = seen.has(k) ? null : s.getTileByKey(k);
        seen.add(k);
        if (t) tiles.push([k, t.slice()]);
      }
    }
    const geometry: MaskTilesOptions = { width: s.width, height: s.height, scale: s.scale, tileSize: s.tileSize };
    const out = await run({ params, geometry, tiles, ...(wrapX ? { wrapX } : {}) });
    return (w) => {
      for (const [k, t] of out.tiles) w.replaceTile(k, t);
    };
  });
}

/** Erase the whole freshwater mask: one undo step. Resolves true when there was anything. */
export async function clearFreshwater(editor: Editor): Promise<boolean> {
  const layerId = await ensureFreshwaterLayer(editor);
  return editor.editRaster(layerId, 'Clear freshwater', (s) => {
    for (const k of [...s.keys()]) s.replaceTile(k, null);
  });
}
