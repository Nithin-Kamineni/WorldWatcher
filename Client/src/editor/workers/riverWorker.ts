/** Big rivers are built and rasterised in one dedicated worker (browser only), spawned on first
 * use. Importing this module installs it as the editor's river runner (`setRiverRunner`), like
 * procgenPool does for the landmass wizard. The existing tiles sent are copies, so they are
 * transferred; the stroke is cloned (it is small, and the caller keeps it for its result). */
import { transfer, wrap, type Remote } from 'comlink';
import { setRiverRunner, type RiverRunner } from '../core/procgen/applyRiver';
import type { RiverWorkerApi } from './river.worker';

let remote: Remote<RiverWorkerApi> | null = null;
const worker = () => (remote ??= wrap<RiverWorkerApi>(new Worker(new URL('./river.worker.ts', import.meta.url), { type: 'module' })));

export const workerRiverRunner: RiverRunner = {
  plan(points, params, geometry) {
    return worker().plan(points, params, geometry);
  },
  run(input) {
    return worker().run(transfer(input, input.tiles.map(([, t]) => t.buffer as ArrayBuffer)));
  },
};

if (typeof Worker !== 'undefined') setRiverRunner(workerRiverRunner);
