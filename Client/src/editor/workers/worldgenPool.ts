/** Plan 12 S2: worker pool for the world engine (browser only).
 *
 *   - `workerWorldgenRunner`: `build` (plates + relief) on one worker, then the mask tiles across
 *     the pool, one tile in flight per worker - progress per tile, Stop at once (the workers are
 *     terminated and respawned, so a cancelled run stops burning CPU).
 *   - `createWorldPreviewer`: one dedicated worker for the New map screen / Ctrl+G previews,
 *     COALESCING (a slider drag costs one preview in flight plus the latest pending).
 *
 * Importing this module installs the pool as the editor's world runner. */
import { proxy, wrap, type Remote } from 'comlink';
import { abortError, setWorldgenRunner, type WorldgenRunner } from '../core/worldgen/applyWorld';
import type { WorldRunSpec } from '../core/worldgen/pipeline';
import type { WorldPreview } from '../core/worldgen/preview';
import type { WorldTile } from '../core/worldgen/raster';
import type { WorldgenWorkerApi } from './worldgen.worker';

interface Slot {
  worker: Worker;
  remote: Remote<WorldgenWorkerApi>;
}

const spawn = (): Slot => {
  const worker = new Worker(new URL('./worldgen.worker.ts', import.meta.url), { type: 'module' });
  return { worker, remote: wrap<WorldgenWorkerApi>(worker) };
};

let pool: Slot[] | null = null;

function poolSize(): number {
  const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4;
  return Math.max(1, Math.min(8, cores - 1));
}

function slots(): Slot[] {
  if (!pool) pool = Array.from({ length: poolSize() }, spawn);
  return pool;
}

/** Stop everything in flight: terminate and forget the pool (the next run spawns a fresh one). */
function killPool(): void {
  for (const s of pool ?? []) s.worker.terminate();
  pool = null;
}

let job = 0;

export const workerWorldgenRunner: WorldgenRunner = {
  async fields(spec) {
    // a dedicated short-lived worker, so a data map never waits behind (or kills) a generation
    const s = spawn();
    try {
      return await s.remote.fields(spec);
    } finally {
      s.worker.terminate();
    }
  },
  async build(spec: WorldRunSpec, kmPerPx, onStage) {
    const s = slots()[0];
    return s.remote.build(spec, kmPerPx, onStage ? proxy(onStage) : undefined);
  },
  tiles(inputs, grid, opts = {}) {
    const id = ++job;
    const ws = slots();
    const coords: Array<[number, number]> = [];
    for (let ty = 0; ty < grid.tilesY; ty++) for (let tx = 0; tx < grid.tilesX; tx++) coords.push([tx, ty]);
    const total = coords.length;
    const out: WorldTile[] = new Array(total);
    let next = 0;
    let done = 0;
    return new Promise<WorldTile[]>((resolve, reject) => {
      let failed = false;
      const fail = (e: unknown) => {
        if (failed) return;
        failed = true;
        reject(e);
      };
      opts.signal?.addEventListener(
        'abort',
        () => {
          killPool();
          fail(abortError());
        },
        { once: true },
      );
      const pump = (s: Slot): void => {
        if (failed || next >= total) return;
        const i = next++;
        s.remote
          .tiles(id, grid, [coords[i]])
          .then(([tile]) => {
            if (failed) return;
            out[i] = tile;
            done++;
            opts.onProgress?.(done, total);
            if (done === total) resolve(out);
            else pump(s);
          })
          .catch(fail);
      };
      if (!total) {
        resolve(out);
        return;
      }
      Promise.all(ws.map((s) => s.remote.setInputs(id, inputs)))
        .then(() => ws.forEach(pump))
        .catch(fail);
    });
  },
};

setWorldgenRunner(workerWorldgenRunner);

/** A coalescing previewer: `request` returns nothing; `onResult` hears each finished preview. */
export function createWorldPreviewer(onResult: (r: WorldPreview, spec: WorldRunSpec) => void): { request(spec: WorldRunSpec): void; dispose(): void } {
  const { worker, remote } = spawn();
  let busy = false;
  let pending: WorldRunSpec | null = null;
  let disposed = false;
  const run = (spec: WorldRunSpec) => {
    busy = true;
    remote
      .preview(spec)
      .then((r) => {
        if (!disposed) onResult(r, spec);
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
    request(spec) {
      if (busy) pending = spec;
      else run(spec);
    },
    dispose() {
      disposed = true;
      worker.terminate();
    },
  };
}
