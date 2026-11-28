/** How the editor compresses tiles: in a worker in the browser (charter S2 - a 256 kB deflate is
 * 1-3 ms, and a save can touch dozens), synchronously in tests. Same interface either way. */
import { encodeTile, deflateTile, inflateTile, type EncodedTile } from './tileCodec';

export interface TileCodec {
  deflate(raws: Array<Uint8Array | null>): Promise<Array<Uint8Array | null>>;
  inflate(bytes: Array<Uint8Array | null>): Promise<Array<Uint8Array | null>>;
  /** Deflate + content hash, for saving. Empty tiles come back as nulls. */
  encode(raws: Array<Uint8Array | null>): Promise<EncodedTile[]>;
  dispose?(): void;
}

export const syncCodec: TileCodec = {
  async deflate(raws) {
    return raws.map((r) => (r ? deflateTile(r) : null));
  },
  async inflate(bytes) {
    return bytes.map((b) => (b ? inflateTile(b) : null));
  },
  async encode(raws) {
    return Promise.all(raws.map((r) => encodeTile(r)));
  },
};
