/** Tile bytes on the wire and on disk: deflate + sha256 content address (Plan/05 §1.2).
 *
 * Pure (fflate + WebCrypto, both available in browsers, workers and node), so the codec worker
 * (`editor/workers/tilecodec.worker.ts`) and the unit tests run the very same code. The main
 * thread never calls the heavy halves directly for more than one tile at a time (charter S2). */
import { deflateSync, inflateSync } from 'fflate';

export const TILE_BYTES = 512 * 512;

/** True when every byte is 0 - an "unpainted" tile, which is stored as no tile at all. */
export function isEmptyTile(raw: Uint8Array): boolean {
  if (raw.byteOffset % 4 === 0 && raw.byteLength % 4 === 0) {
    const words = new Uint32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
    for (let i = 0; i < words.length; i++) if (words[i] !== 0) return false;
    return true;
  }
  for (let i = 0; i < raw.length; i++) if (raw[i] !== 0) return false;
  return true;
}

export function deflateTile(raw: Uint8Array): Uint8Array {
  return deflateSync(raw, { level: 6 });
}

/** RGBA8 colour-paint tiles (Phase 3, SparseMaskTiles channels 4) are 4x an R8 tile. */
export const RGBA_TILE_BYTES = TILE_BYTES * 4;

/** Inflate one tile. With `expected`, exactly that size. Without, the size is detected: an R8
 * tile (TILE_BYTES) or an RGBA8 one (RGBA_TILE_BYTES). Raw deflate carries no length, and fflate
 * silently truncates into a short output buffer, so the R8 attempt gets 4 spare bytes: if it
 * fills them the stream is longer and is inflated again at RGBA size. An R8 tile costs exactly
 * one inflate, as before (the returned view sits on a TILE_BYTES + 4 buffer). */
export function inflateTile(bytes: Uint8Array, expected?: number): Uint8Array {
  if (expected !== undefined) {
    const out = inflateSync(bytes, { out: new Uint8Array(expected) });
    if (out.length !== expected) throw new Error(`tile inflated to ${out.length} bytes, expected ${expected}`);
    return out;
  }
  const r8 = inflateSync(bytes, { out: new Uint8Array(TILE_BYTES + 4) });
  if (r8.length === TILE_BYTES) return r8;
  if (r8.length < TILE_BYTES) throw new Error(`tile inflated to ${r8.length} bytes, expected ${TILE_BYTES} or ${RGBA_TILE_BYTES}`);
  const rgba = inflateSync(bytes, { out: new Uint8Array(RGBA_TILE_BYTES + 4) });
  if (rgba.length !== RGBA_TILE_BYTES) throw new Error(`tile inflated to ${rgba.length} bytes, expected ${TILE_BYTES} or ${RGBA_TILE_BYTES}`);
  return rgba;
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
  const view = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < view.length; i++) hex += view[i].toString(16).padStart(2, '0');
  return hex;
}

export interface EncodedTile {
  /** null for an empty tile (nothing to store). */
  bytes: Uint8Array | null;
  hash: string | null;
}

export async function encodeTile(raw: Uint8Array | null): Promise<EncodedTile> {
  if (!raw || isEmptyTile(raw)) return { bytes: null, hash: null };
  const bytes = deflateTile(raw);
  return { bytes, hash: await sha256Hex(bytes) };
}

// ---------------------------------------------------------------------------- batch format

const MAGIC = [0x57, 0x57, 0x54, 0x31]; // "WWT1"

/** Parse POST /map-projects/{id}/tiles/batch (Plan/phase1-api-contract.md):
 * "WWT1", u32 count, then per tile u16 hashLen, hash ASCII, u32 len, bytes. All little-endian. */
export function parseTileBatch(buffer: ArrayBuffer): Map<string, Uint8Array> {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < 4; i++) if (bytes[i] !== MAGIC[i]) throw new Error('not a WWT1 tile batch');
  let o = 4;
  const count = view.getUint32(o, true);
  o += 4;
  const out = new Map<string, Uint8Array>();
  const dec = new TextDecoder();
  for (let i = 0; i < count; i++) {
    const hl = view.getUint16(o, true);
    o += 2;
    const hash = dec.decode(bytes.subarray(o, o + hl));
    o += hl;
    const len = view.getUint32(o, true);
    o += 4;
    if (o + len > bytes.length) throw new Error('truncated tile batch');
    out.set(hash, bytes.slice(o, o + len));
    o += len;
  }
  return out;
}

/** The inverse, for tests and for a future local cache. */
export function buildTileBatch(tiles: Array<[string, Uint8Array]>): Uint8Array {
  const enc = new TextEncoder();
  const hashes = tiles.map(([h]) => enc.encode(h));
  const size = 8 + tiles.reduce((s, [, b], i) => s + 2 + hashes[i].length + 4 + b.length, 0);
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  out.set(MAGIC, 0);
  view.setUint32(4, tiles.length, true);
  let o = 8;
  tiles.forEach(([, b], i) => {
    view.setUint16(o, hashes[i].length, true);
    o += 2;
    out.set(hashes[i], o);
    o += hashes[i].length;
    view.setUint32(o, b.length, true);
    o += 4;
    out.set(b, o);
    o += b.length;
  });
  return out;
}
