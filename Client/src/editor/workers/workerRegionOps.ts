/** RegionOps backed by one raster worker (browser only). The input tiles are already copies
 * (jobTiles), so they are transferred, not cloned. */
import { transfer, wrap } from 'comlink';
import type { RegionJobInput, RegionOps } from '../core/raster/regionOps';
import type { RasterWorkerApi } from './raster.worker';

export function createWorkerRegionOps(): RegionOps {
  const worker = new Worker(new URL('./raster.worker.ts', import.meta.url), { type: 'module' });
  const remote = wrap<RasterWorkerApi>(worker);
  return {
    async run(input: RegionJobInput) {
      const buffers = input.tiles.map(([, t]) => t.buffer as ArrayBuffer);
      // A paste ships its clipboard by copy: it stays on the main thread for the next paste.
      return remote.run(transfer(input, buffers));
    },
    async fill(input) {
      // The colour and land tiles are copies made for the job: transfer them.
      const buffers = [...input.tiles.map(([, t]) => t.buffer as ArrayBuffer), ...(input.land?.tiles.map(([, t]) => t.buffer as ArrayBuffer) ?? [])];
      return remote.fill(transfer(input, buffers));
    },
    dispose() {
      worker.terminate();
    },
  };
}
