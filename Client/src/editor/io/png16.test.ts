import { describe, expect, it } from 'vitest';
import { browserDeflate, crc32, encodeGray16Png } from './png16';

async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

interface Chunk {
  type: string;
  data: Uint8Array;
  crc: number;
  crcOk: boolean;
}

function parseChunks(png: Uint8Array): Chunk[] {
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const out: Chunk[] = [];
  let o = 8;
  while (o < png.length) {
    const len = dv.getUint32(o);
    const typeBytes = png.subarray(o + 4, o + 8);
    const data = png.subarray(o + 8, o + 8 + len);
    const crc = dv.getUint32(o + 8 + len);
    out.push({ type: String.fromCharCode(...typeBytes), data, crc, crcOk: crc === crc32(typeBytes, data) });
    o += 12 + len;
  }
  expect(o).toBe(png.length);
  return out;
}

describe('encodeGray16Png', () => {
  it('known CRC-32 value', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
    // IEND's CRC is the fixed AE 42 60 82.
    expect(crc32(new TextEncoder().encode('IEND'))).toBe(0xae426082);
  });

  it('round-trips a ramp: signature, IHDR, tEXt, every sample, CRCs', async () => {
    const W = 37;
    const H = 5;
    const data = new Uint16Array(W * H);
    for (let i = 0; i < data.length; i++) data[i] = (i * 1777) & 0xffff;
    data[0] = 0;
    data[1] = 65535;
    const png = await encodeGray16Png(W, H, data, browserDeflate, { Software: 'WorldWatcher', Description: '0 = sea level; 65535 = 4200 m' });

    expect(Array.from(png.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const chunks = parseChunks(png);
    expect(chunks.map((c) => c.type)).toEqual(['IHDR', 'tEXt', 'tEXt', 'IDAT', 'IEND']);
    for (const c of chunks) expect(c.crcOk).toBe(true);

    const ihdr = new DataView(chunks[0].data.buffer, chunks[0].data.byteOffset, 13);
    expect(chunks[0].data.length).toBe(13);
    expect(ihdr.getUint32(0)).toBe(W);
    expect(ihdr.getUint32(4)).toBe(H);
    expect(Array.from(chunks[0].data.subarray(8))).toEqual([16, 0, 0, 0, 0]);

    const text = chunks.filter((c) => c.type === 'tEXt').map((c) => new TextDecoder('latin1').decode(c.data));
    expect(text).toEqual(['Software\0WorldWatcher', 'Description\0' + '0 = sea level; 65535 = 4200 m']);

    const raw = await inflate(chunks[3].data);
    const stride = 1 + W * 2;
    expect(raw.length).toBe(stride * H);
    for (let y = 0; y < H; y++) {
      expect(raw[y * stride]).toBe(0);
      for (let x = 0; x < W; x++) {
        const v = (raw[y * stride + 1 + x * 2] << 8) | raw[y * stride + 2 + x * 2];
        expect(v).toBe(data[y * W + x]);
      }
    }
    expect(chunks[4].data.length).toBe(0);
  });

  it('refuses a short buffer or a bad size', async () => {
    await expect(encodeGray16Png(4, 4, new Uint16Array(3), browserDeflate)).rejects.toThrow();
    await expect(encodeGray16Png(0, 4, new Uint16Array(0), browserDeflate)).rejects.toThrow();
  });
});
