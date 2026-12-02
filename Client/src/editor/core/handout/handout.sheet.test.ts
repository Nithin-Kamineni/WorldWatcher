/** Handout look sheets (F7), for LOOKING at the post-process.
 *
 * Opt-in: `$env:HANDOUT_SHEET='C:\some\dir'; npx vitest run handout.sheet` writes PNGs of a
 * synthetic island map through `makeHandout` at a few option sets (over a dark desk so the torn
 * edge shows). Dragon marks are drawn as red boxes of the text's rough extent - the real text is
 * drawn by `editor/io/handoutDraw.ts` in the browser. `$env:HANDOUT_SHEET_SIZE=2048` for full size. */
import { describe, it } from 'vitest';
import { DEFAULT_HANDOUT_OPTIONS, makeHandout, type HandoutOptions } from './handout';
import { synthHandoutInput } from './handoutFixture';

const ENV: Record<string, string | undefined> = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const OUT = ENV.HANDOUT_SHEET;
type NodeMods = { deflateSync(b: Uint8Array): Uint8Array; mkdirSync(p: string, o: object): void; writeFileSync(p: string, b: Uint8Array): void; join(...p: string[]): string };
async function nodeMods(): Promise<NodeMods> {
  const spec = (s: string) => s;
  const [fs, path, zlib] = await Promise.all([import(/* @vite-ignore */ spec('node:fs')), import(/* @vite-ignore */ spec('node:path')), import(/* @vite-ignore */ spec('node:zlib'))]);
  return { deflateSync: zlib.deflateSync, mkdirSync: fs.mkdirSync, writeFileSync: fs.writeFileSync, join: path.join };
}

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}
function png(deflateSync: NodeMods['deflateSync'], w: number, h: number, rgb: Uint8Array): Uint8Array {
  const raw = new Uint8Array((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) raw.set(rgb.subarray(y * w * 3, (y + 1) * w * 3), y * (w * 3 + 1) + 1);
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w);
  dv.setUint32(4, h);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', new Uint8Array())];
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

const CASES: Array<[string, Partial<HandoutOptions>]> = [
  ['default', {}],
  ['clean', { age: 0, torn: false }],
  ['old-mistakes', { age: 1, mistakes: 1, seed: 7 }],
  ['all-explored', { exploredOnly: false }],
];

describe.skipIf(!OUT)('handout sheet', () => {
  it('writes PNGs', async () => {
    const { deflateSync, mkdirSync, writeFileSync, join } = await nodeMods();
    mkdirSync(OUT!, { recursive: true });
    const W = Number(ENV.HANDOUT_SHEET_SIZE ?? 1200);
    const H = Math.round(W * 0.707);
    const input = synthHandoutInput(W, H);
    writeFileSync(join(OUT!, 'source.png'), png(deflateSync, W, H, toRgb(input.rgba, W, H)));
    for (const [name, o] of CASES) {
      const r = makeHandout(input, { ...DEFAULT_HANDOUT_OPTIONS, ...o });
      const rgb = toRgb(r.rgba, W, H);
      for (const d of r.dragons) box(rgb, W, H, d.x, d.y, d.size * 4.5, d.size * 0.6);
      writeFileSync(join(OUT!, `${name}.png`), png(deflateSync, W, H, rgb));
      if (name === 'default') {
        // 1:1 detail around the explored edge's lower right
        const cw = Math.min(W, 640);
        const ch = Math.min(H, 420);
        const x0 = Math.round(W * 0.5);
        const y0 = Math.round(H * 0.55);
        const crop = new Uint8Array(cw * ch * 3);
        for (let y = 0; y < ch; y++) crop.set(rgb.subarray(((y0 + y) * W + x0) * 3, ((y0 + y) * W + x0 + cw) * 3), y * cw * 3);
        writeFileSync(join(OUT!, `${name}-detail.png`), png(deflateSync, cw, ch, crop));
      }
    }
  }, 120_000);
});

function toRgb(rgba: Uint8ClampedArray | Uint8Array, W: number, H: number): Uint8Array {
  const rgb = new Uint8Array(W * H * 3);
  for (let i = 0; i < W * H; i++) {
    const a = rgba[i * 4 + 3] / 255;
    rgb[i * 3] = rgba[i * 4] * a + 40 * (1 - a);
    rgb[i * 3 + 1] = rgba[i * 4 + 1] * a + 44 * (1 - a);
    rgb[i * 3 + 2] = rgba[i * 4 + 2] * a + 52 * (1 - a);
  }
  return rgb;
}

function box(rgb: Uint8Array, W: number, H: number, cx: number, cy: number, hw: number, hh: number): void {
  const put = (x: number, y: number) => {
    x = Math.round(x);
    y = Math.round(y);
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    rgb.set([200, 30, 30], (y * W + x) * 3);
  };
  for (let x = cx - hw; x <= cx + hw; x++) {
    put(x, cy - hh);
    put(x, cy + hh);
  }
  for (let y = cy - hh; y <= cy + hh; y++) {
    put(cx - hw, y);
    put(cx + hw, y);
  }
}
