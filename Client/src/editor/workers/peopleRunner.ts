/** Plan 12 S6: runs the people stage in a worker (browser only). Each run gets its own short-lived
 * worker, so Stop terminates it at once and a settle never waits behind a data map or a world run.
 *
 * Importing this module installs it as the editor's people runner (EditorPage does, beside the
 * world engine's pool); without it the stage runs on the main thread (`syncPeopleRunner`). */
import { proxy, transfer, wrap } from 'comlink';
import { peopleAbortError, setPeopleRunner, type PeopleRunner } from '../core/worldgen/applyPeople';
import type { PeopleInput, PeopleResult } from '../core/worldgen/people/types';
import type { PeopleWorkerApi } from './people.worker';

/** The input's typed arrays, copied: the editor may still hold the input (a cached grid). */
function transferable(input: PeopleInput): { copy: PeopleInput; buffers: ArrayBuffer[] } {
  const copy: PeopleInput = { ...input };
  const buffers: ArrayBuffer[] = [];
  for (const k of Object.keys(copy) as Array<keyof PeopleInput>) {
    const v = copy[k];
    if (ArrayBuffer.isView(v)) {
      const c = (v as unknown as { slice(): ArrayBufferView }).slice();
      (copy as unknown as Record<string, unknown>)[k] = c;
      buffers.push(c.buffer as ArrayBuffer);
    }
  }
  return { copy, buffers };
}

export const workerPeopleRunner: PeopleRunner = {
  async build(input, settings, opts = {}) {
    if (opts.signal?.aborted) throw peopleAbortError();
    const worker = new Worker(new URL('./people.worker.ts', import.meta.url), { type: 'module' });
    const remote = wrap<PeopleWorkerApi>(worker);
    const { copy, buffers } = transferable(input);
    try {
      return await new Promise<PeopleResult>((resolve, reject) => {
        opts.signal?.addEventListener('abort', () => reject(peopleAbortError()), { once: true });
        remote.build(transfer(copy, buffers), settings, opts.onStage ? proxy(opts.onStage) : undefined).then(resolve, reject);
      });
    } finally {
      worker.terminate();
    }
  },
};

setPeopleRunner(workerPeopleRunner);
