/** Procedural-generation worker (charter S2: an 8K landmass is ~1 s of CPU, so it never runs on
 * the main thread). Stateless: each call carries its params; `prepare` is cheap. Results are
 * transferred, not copied. The pool (procgenPool.ts) runs several of these and hands each one
 * tile at a time, which gives progress, cancellation and load balancing for free. */
import { expose, transfer } from 'comlink';
import { generateTile, gridProjection, prepare, renderGrid, type GeneratedTile, type LandmassGrid, type LandmassParams, type LandmassProjection, type Prepared } from '../core/procgen/landmass';

let cached: { key: string; q: Prepared } | null = null;

function prepared(params: LandmassParams, grid: LandmassGrid): Prepared {
  const key = JSON.stringify([params, grid.gridW, grid.gridH, gridProjection(grid)]);
  if (cached?.key !== key) cached = { key, q: prepare(params, grid.gridW, grid.gridH, gridProjection(grid)) };
  return cached.q;
}

const api = {
  /** Some tiles of the map. `existing[i]` (add mode) is unioned into tile i. */
  tiles(params: LandmassParams, grid: LandmassGrid, coords: Array<[number, number]>, existing: Array<Uint8Array | null>): GeneratedTile[] {
    const q = prepared(params, grid);
    const out = coords.map(([tx, ty], i) => generateTile(q, grid, tx, ty, existing[i]));
    return transfer(
      out,
      out.flatMap((t) => (t.data ? [t.data.buffer as ArrayBuffer] : [])),
    );
  },
  /** The whole map at preview size. */
  preview(params: LandmassParams, width: number, height: number, projection: LandmassProjection = 'flat'): { data: Uint8Array; sum: number; ms: number } {
    const t0 = performance.now();
    const { data, sum } = renderGrid(params, width, height, projection);
    return transfer({ data, sum, ms: performance.now() - t0 }, [data.buffer as ArrayBuffer]);
  },
};

export type ProcgenWorkerApi = typeof api;

expose(api);
