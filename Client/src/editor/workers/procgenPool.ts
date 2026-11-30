/** Worker pool for the landmass generator (browser only).
 *
 *   - `workerLandmassRunner`: an 8K map is 32 tiles of 512²; the pool keeps one tile in flight
 *     per worker (hardwareConcurrency - 1, capped at 8), so progress is per tile, cancel stops
 *     dispatching at once, and a slow core doesn't hold up the rest. Tiles from workers are
 *     transferred; add mode's existing tiles are copies, so transferring them is safe.
 *   - `createLandmassPreviewer`: one dedicated worker for the dialog's low-res preview, so a
 *     preview never queues behind a generation. Requests are COALESCED: while one renders, newer
 *     ones replace each other and only the latest runs next (a slider drag costs one preview in
 *     flight plus one pending, never a backlog).
 *
 * Importing this module installs the pool as the editor's landmass runner. */
import { transfer, wrap, type Remote } from 'comlink';
import { abortError, setLandmassRunner, type LandmassRunner } from '../core/procgen/applyLandmass';
import type { GeneratedTile, LandmassParams, LandmassProjection } from '../core/procgen/landmass';
import type { ProcgenWorkerApi } from './procgen.worker';

const spawn = (): Remote<ProcgenWorkerApi> => wrap<ProcgenWorkerApi>(new Worker(new URL('./procgen.worker.ts', import.meta.url), { type: 'module' }));

let pool: Array<Remote<ProcgenWorkerApi>> | null = null;

export function landmassPoolSize(): number {
  const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4;
  return Math.max(1, Math.min(8, cores - 1));
}

function workers(): Array<Remote<ProcgenWorkerApi>> {
  if (!pool) pool = Array.from({ length: landmassPoolSize() }, spawn);
  return pool;
}

export const workerLandmassRunner: LandmassRunner = {
  generate(params, grid, existing, opts = {}) {
    const coords: Array<[number, number]> = [];
    for (let ty = 0; ty < grid.tilesY; ty++) for (let tx = 0; tx < grid.tilesX; tx++) coords.push([tx, ty]);
    const total = coords.length;
    const out: GeneratedTile[] = new Array(total);
    const ws = workers();
    let next = 0;
    let done = 0;
    return new Promise<GeneratedTile[]>((resolve, reject) => {
      let failed = false;
      const fail = (e: unknown) => {
        if (failed) return;
        failed = true;
        reject(e);
      };
      opts.signal?.addEventListener('abort', () => fail(abortError()), { once: true });
      const pump = (w: Remote<ProcgenWorkerApi>): void => {
        if (failed) return;
        if (opts.signal?.aborted) return fail(abortError());
        if (next >= total) return;
        const i = next++;
        const [tx, ty] = coords[i];
        const ex = existing?.get(ty * 65536 + tx) ?? null;
        w.tiles(params, grid, [[tx, ty]], transfer([ex], ex ? [ex.buffer as ArrayBuffer] : []))
          .then(([tile]) => {
            if (failed) return;
            out[i] = tile;
            done++;
            opts.onProgress?.(done, total);
            if (done === total) resolve(out);
            else pump(w);
          })
          .catch(fail);
      };
      if (!total) resolve(out);
      for (const w of ws) pump(w);
    });
  },
};

setLandmassRunner(workerLandmassRunner);

export interface PreviewResult {
  data: Uint8Array;
  sum: number;
  width: number;
  height: number;
  ms: number;
  params: LandmassParams;
}

/** A coalescing previewer. `request` returns nothing; `onResult` hears each finished preview. */
export function createLandmassPreviewer(onResult: (r: PreviewResult) => void): { request(params: LandmassParams, width: number, height: number, projection?: LandmassProjection): void; dispose(): void } {
  const worker = new Worker(new URL('./procgen.worker.ts', import.meta.url), { type: 'module' });
  const remote = wrap<ProcgenWorkerApi>(worker);
  let busy = false;
  let pending: { params: LandmassParams; width: number; height: number; projection: LandmassProjection } | null = null;
  let disposed = false;
  const run = (job: { params: LandmassParams; width: number; height: number; projection: LandmassProjection }) => {
    busy = true;
    remote
      .preview(job.params, job.width, job.height, job.projection)
      .then((r) => {
        if (!disposed) onResult({ ...r, width: job.width, height: job.height, params: job.params });
      })
      .catch(() => undefined)
      .finally(() => {
        busy = false;
        if (disposed) return;
        const p = pending;
        pending = null;
        if (p) run(p);
      });
  };
  return {
    request(params, width, height, projection = 'flat') {
      const job = { params, width, height, projection };
      if (busy) pending = job;
      else run(job);
    },
    dispose() {
      disposed = true;
      worker.terminate();
    },
  };
}
