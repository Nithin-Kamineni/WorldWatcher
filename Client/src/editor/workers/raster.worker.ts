/** Raster job worker: big lasso fills / erases / cuts / pastes / mirrors (Plan/04 §3.2, charter
 * S2). Runs `runRegionJob` - the exact function the main thread runs for small jobs - on the
 * copied tiles it is sent, and transfers the finished tiles back. Colour-layer bucket fills
 * (`fill`, paint/colourFill.ts) run here the same way. */
import { expose, transfer } from 'comlink';
import { runRegionJob, type RegionJobInput } from '../core/raster/regionOps';
import { runFillJob, type FillJobInput } from '../core/paint/colourFill';

const api = {
  run(input: RegionJobInput) {
    const out = runRegionJob(input);
    const buffers = out.tiles.flatMap(([, t]) => (t ? [t.buffer as ArrayBuffer] : []));
    if (out.clipboard) buffers.push(out.clipboard.data.buffer as ArrayBuffer, out.clipboard.cov.buffer as ArrayBuffer);
    return transfer(out, buffers);
  },
  fill(input: FillJobInput) {
    const out = runFillJob(input);
    return transfer(out, out.tiles.flatMap(([, t]) => (t ? [t.buffer as ArrayBuffer] : [])));
  },
};

export type RasterWorkerApi = typeof api;
expose(api);
