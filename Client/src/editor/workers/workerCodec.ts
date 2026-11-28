/** A TileCodec backed by a small pool of tilecodec workers (browser only). Inputs are copied
 * before transfer, so the caller's tiles stay usable. */
import { transfer, wrap, type Remote } from 'comlink';
import type { TileCodec } from '../core/raster/codec';
import type { TileCodecWorkerApi } from './tilecodec.worker';

const copyAll = (list: Array<Uint8Array | null>) => list.map((b) => (b ? b.slice() : null));
const buffers = (list: Array<Uint8Array | null>) => list.flatMap((b) => (b ? [b.buffer as ArrayBuffer] : []));

export function createWorkerCodec(size = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 2))): TileCodec {
  const workers: Worker[] = [];
  const remotes: Remote<TileCodecWorkerApi>[] = [];
  for (let i = 0; i < size; i++) {
    const w = new Worker(new URL('./tilecodec.worker.ts', import.meta.url), { type: 'module' });
    workers.push(w);
    remotes.push(wrap<TileCodecWorkerApi>(w));
  }
  let next = 0;
  /** Split a batch across the pool, keep order. */
  async function fan<R>(list: Array<Uint8Array | null>, call: (r: Remote<TileCodecWorkerApi>, part: Array<Uint8Array | null>) => Promise<R[]>): Promise<R[]> {
    if (list.length === 0) return [];
    const parts = Math.min(remotes.length, list.length);
    const per = Math.ceil(list.length / parts);
    const jobs: Promise<R[]>[] = [];
    for (let p = 0; p < parts; p++) {
      const part = copyAll(list.slice(p * per, (p + 1) * per));
      const remote = remotes[next++ % remotes.length];
      jobs.push(call(remote, transfer(part, buffers(part)) as Array<Uint8Array | null>));
    }
    return (await Promise.all(jobs)).flat();
  }
  return {
    deflate: (raws) => fan(raws, (r, part) => r.deflate(part)),
    inflate: (bytes) => fan(bytes, (r, part) => r.inflate(part)),
    encode: (raws) => fan(raws, (r, part) => r.encode(part)),
    dispose() {
      for (const w of workers) w.terminate();
    },
  };
}
