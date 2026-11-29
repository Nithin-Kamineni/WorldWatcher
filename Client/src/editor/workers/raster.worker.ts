/** Raster job worker: big lasso fills / erases / cuts / pastes / mirrors (Plan/04 §3.2, charter
 * S2). Runs `runRegionJob` - the exact function the main thread runs for small jobs - on the
 * copied tiles it is sent, and transfers the finished tiles back. */
import { expose, transfer } from 'comlink';
import { runRegionJob, type RegionJobInput } from '../core/raster/regionOps';

const api = {
  run(input: RegionJobInput) {
    const out = runRegionJob(input);
    const buffers = out.tiles.flatMap(([, t]) => (t ? [t.buffer as ArrayBuffer] : []));
    if (out.clipboard) buffers.push(out.clipboard.data.buffer as ArrayBuffer, out.clipboard.cov.buffer as ArrayBuffer);
    return transfer(out, buffers);
  },
};

export type RasterWorkerApi = typeof api;
expose(api);
