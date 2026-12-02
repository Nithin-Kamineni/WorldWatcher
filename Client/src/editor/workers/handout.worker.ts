/** Handout post-process worker (F7): ~0.5 s of CPU for a 2K handout, so it never runs on the main
 * thread. Stateless; one call per handout; the result's pixels are transferred, not copied. */
import { expose, transfer } from 'comlink';
import { makeHandout, type HandoutInput, type HandoutOptions, type HandoutResult } from '../core/handout/handout';

const api = {
  run(input: HandoutInput, opts: HandoutOptions): HandoutResult {
    const r = makeHandout(input, opts);
    return transfer(r, [r.rgba.buffer as ArrayBuffer]);
  },
};

export type HandoutWorkerApi = typeof api;

expose(api);
