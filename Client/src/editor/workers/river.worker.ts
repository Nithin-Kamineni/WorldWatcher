/** River worker (charter S2): builds a big river's stroke and rasterises it with the exact
 * functions the main thread runs for small rivers (`planRiver`, `runRiverJob`), on copies of the
 * existing tiles it is sent, and transfers the results back. */
import { expose, transfer } from 'comlink';
import { planRiver, runRiverJob, type RiverGeometry, type RiverJobInput, type RiverParams, type RiverPoint } from '../core/procgen/river';

const api = {
  plan(points: RiverPoint[], params: RiverParams, geometry: RiverGeometry) {
    const p = planRiver(points, params, geometry);
    return transfer(p, p.stroke ? [p.stroke.xy.buffer as ArrayBuffer, p.stroke.hw.buffer as ArrayBuffer] : []);
  },
  run(input: RiverJobInput) {
    const out = runRiverJob(input);
    return transfer(out, out.tiles.map(([, t]) => t.buffer as ArrayBuffer));
  },
};

export type RiverWorkerApi = typeof api;
expose(api);
