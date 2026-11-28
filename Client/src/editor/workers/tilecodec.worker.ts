/** Tile codec worker (Plan/04 §3.2 `tilecodec.worker`): deflate, inflate and hash tiles off the
 * main thread. Inputs are copies the caller no longer needs, so everything is transferred. */
import { expose, transfer } from 'comlink';
import { deflateTile, encodeTile, inflateTile } from '../core/raster/tileCodec';

const buffers = (list: Array<Uint8Array | null>) => list.flatMap((b) => (b ? [b.buffer as ArrayBuffer] : []));

const api = {
  deflate(raws: Array<Uint8Array | null>) {
    const out = raws.map((r) => (r ? deflateTile(r) : null));
    return transfer(out, buffers(out));
  },
  inflate(bytes: Array<Uint8Array | null>) {
    const out = bytes.map((b) => (b ? inflateTile(b) : null));
    return transfer(out, buffers(out));
  },
  async encode(raws: Array<Uint8Array | null>) {
    const out = await Promise.all(raws.map((r) => encodeTile(r)));
    return transfer(out, buffers(out.map((e) => e.bytes)));
  },
};

export type TileCodecWorkerApi = typeof api;
expose(api);
