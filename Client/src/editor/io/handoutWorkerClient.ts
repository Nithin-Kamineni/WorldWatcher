/** Runs the handout post-process (F7, `core/handout/handout.ts`) on a worker (browser only).
 *
 * One fresh worker per call: the input's buffers (map pixels and masks) are TRANSFERRED, so the
 * caller must not use `input.rgba` / `explored.data` / `land.data` afterwards - pass copies if it
 * still needs them. Aborting terminates the worker at once and rejects with an `AbortError`. */
import { transfer, wrap } from 'comlink';
import type { HandoutInput, HandoutOptions, HandoutResult } from '../core/handout/handout';
import type { HandoutWorkerApi } from '../workers/handout.worker';

function abortError(): Error {
  const e = new Error('Handout rendering was cancelled.');
  e.name = 'AbortError';
  return e;
}

export function runHandout(input: HandoutInput, opts: HandoutOptions, signal?: AbortSignal): Promise<HandoutResult> {
  if (signal?.aborted) return Promise.reject(abortError());
  const worker = new Worker(new URL('../workers/handout.worker.ts', import.meta.url), { type: 'module' });
  const remote = wrap<HandoutWorkerApi>(worker);
  const buffers = new Set<ArrayBuffer>();
  for (const a of [input.rgba, input.explored?.data, input.land?.data]) if (a) buffers.add(a.buffer as ArrayBuffer);
  return new Promise<HandoutResult>((resolve, reject) => {
    let settled = false;
    const finish = () => {
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      worker.terminate();
    };
    const onAbort = () => {
      if (settled) return;
      finish();
      reject(abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    remote
      .run(transfer(input, [...buffers]), opts)
      .then((r) => {
        if (settled) return;
        finish();
        resolve(r);
      })
      .catch((e: unknown) => {
        if (settled) return;
        finish();
        reject(e);
      });
  });
}
