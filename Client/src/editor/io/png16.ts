/** A 16-bit greyscale PNG encoder (checklist F12, "Export height map"). Pure apart from the
 * `deflate` it is handed, so the node test can run it: canvas `toBlob` only writes 8-bit PNGs,
 * and a height map at 8 bits terraces in any terrain tool that reads it.
 *
 * Layout: signature, IHDR (bit depth 16, colour type 0), one tEXt per `text` entry, ONE IDAT
 * holding the zlib stream of every row as filter byte 0 + big-endian samples, IEND. */

const SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

let crcTable: Uint32Array | null = null;
function table(): Uint32Array {
  if (crcTable) return crcTable;
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  crcTable = t;
  return t;
}

/** CRC-32 (the PNG / zlib polynomial) of `parts` taken in order. */
export function crc32(...parts: Uint8Array[]): number {
  const t = table();
  let c = 0xffffffff;
  for (const p of parts) for (let i = 0; i < p.length; i++) c = t[(c ^ p[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function latin1(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    out[i] = c < 256 ? c : 63; // '?' for anything tEXt (Latin-1) can't hold
  }
  return out;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  const t = latin1(type);
  out.set(t, 4);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(t, data));
  return out;
}

/** The raw scanlines (filter 0, samples big-endian) - what IDAT's zlib stream holds. */
export function gray16Scanlines(width: number, height: number, data: Uint16Array): Uint8Array {
  const stride = 1 + width * 2;
  const raw = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    let o = y * stride + 1; // raw[y * stride] = 0 (filter None)
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const v = data[row + x];
      raw[o++] = v >>> 8;
      raw[o++] = v & 0xff;
    }
  }
  return raw;
}

export async function encodeGray16Png(width: number, height: number, data: Uint16Array, deflate: (raw: Uint8Array) => Promise<Uint8Array>, text?: Record<string, string>): Promise<Uint8Array> {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) throw new Error(`Bad PNG size ${width}×${height}`);
  if (data.length < width * height) throw new Error(`Expected ${width * height} samples, got ${data.length}`);

  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width);
  dv.setUint32(4, height);
  ihdr[8] = 16; // bit depth
  ihdr[9] = 0; // greyscale
  ihdr[10] = 0; // deflate
  ihdr[11] = 0; // adaptive filtering (every row uses filter 0)
  ihdr[12] = 0; // no interlace

  const parts: Uint8Array[] = [SIGNATURE, chunk('IHDR', ihdr)];
  for (const [key, value] of Object.entries(text ?? {})) {
    // A tEXt keyword is 1-79 Latin-1 characters, no NUL.
    const k = latin1(key.replace(/\0/g, '').slice(0, 79));
    if (!k.length) continue;
    const v = latin1(value.replace(/\0/g, ' '));
    const body = new Uint8Array(k.length + 1 + v.length);
    body.set(k, 0);
    body.set(v, k.length + 1);
    parts.push(chunk('tEXt', body));
  }
  parts.push(chunk('IDAT', await deflate(gray16Scanlines(width, height, data))));
  parts.push(chunk('IEND', new Uint8Array(0)));

  let size = 0;
  for (const p of parts) size += p.length;
  const out = new Uint8Array(size);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** zlib-format deflate through the browser's (and node 18+'s) `CompressionStream`. Async and
 * streamed natively, so an 8M px map does not hold the main thread. */
export async function browserDeflate(raw: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([raw as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
