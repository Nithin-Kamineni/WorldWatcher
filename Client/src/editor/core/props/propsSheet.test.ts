/** Contact sheets of the procedural props, for LOOKING at them (Plan/09 Session C).
 *
 * Opt-in, writes PNGs: `$env:PROPS_SHEET='C:\some\dir'; npx vitest run propsSheet` (optionally
 * `$env:PROPS_SHEET_IDS='ship-wheel,anchor'`, `$env:PROPS_SHEET_SEEDS=8`). One sheet per prop:
 * its seeds side by side on two grounds (planks and grass), with the battlemap layer's drop
 * shadow (dx 6, dy 8 at 512, blurred) so it reads the way it does in the editor. */
import { describe, it } from 'vitest';
import { generateProp, PROP_DEFS } from './index';

// node-only and opt-in: the app tsconfig has no node types, so reach node through untyped imports
const ENV: Record<string, string | undefined> = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const OUT = ENV.PROPS_SHEET;
type NodeMods = { deflateSync(b: Uint8Array): Uint8Array; mkdirSync(p: string, o: object): void; writeFileSync(p: string, b: Uint8Array): void; join(...p: string[]): string };
async function nodeMods(): Promise<NodeMods> {
  const spec = (s: string) => s;
  const [fs, path, zlib] = await Promise.all([import(/* @vite-ignore */ spec('node:fs')), import(/* @vite-ignore */ spec('node:path')), import(/* @vite-ignore */ spec('node:zlib'))]);
  return { deflateSync: zlib.deflateSync, mkdirSync: fs.mkdirSync, writeFileSync: fs.writeFileSync, join: path.join };
}
const CELL = 256;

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
  const len = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

function ground(kind: 'planks' | 'grass', x: number, y: number): [number, number, number] {
  if (kind === 'planks') {
    const plank = Math.floor(y / 28);
    const seam = y % 28 === 0 || (x + plank * 97) % 180 === 0 ? 0.7 : 1;
    const t = (((plank * 2654435761) >>> 0) % 20) / 100 + 0.9;
    return [138 * t * seam, 96 * t * seam, 60 * t * seam];
  }
  const n = ((((x * 73856093) ^ (y * 19349663)) >>> 0) % 24) - 12;
  return [92 + n, 118 + n, 58 + n];
}

describe.skipIf(!OUT)('props contact sheet', () => {
  it('writes one sheet per prop', async () => {
    const { deflateSync, mkdirSync, writeFileSync, join } = await nodeMods();
    mkdirSync(OUT!, { recursive: true });
    const ids = ENV.PROPS_SHEET_IDS?.split(',').filter(Boolean);
    const nSeeds = Number(ENV.PROPS_SHEET_SEEDS ?? 6);
    for (const def of PROP_DEFS) {
      if (ids && !ids.includes(def.id)) continue;
      const seeds = def.seeds.slice(0, nSeeds);
      const W = CELL * seeds.length;
      const H = CELL * 2;
      const rgb = new Uint8Array(W * H * 3);
      const ink = def.style === 'generated-ink';
      seeds.forEach((seed, si) => {
        const img = generateProp(def.id, seed, { size: CELL });
        // blurred shadow alpha (painted props with a shadow only)
        const sh = new Float32Array(CELL * CELL);
        if (def.shadow && !ink) {
          const dx = 3;
          const dy = 4;
          for (let y = 0; y < CELL; y++)
            for (let x = 0; x < CELL; x++) {
              let s = 0;
              let m = 0;
              for (let j = -2; j <= 2; j++)
                for (let i = -2; i <= 2; i++) {
                  const sx = x - dx + i;
                  const sy = y - dy + j;
                  if (sx >= 0 && sy >= 0 && sx < CELL && sy < CELL) s += img.rgba[(sy * CELL + sx) * 4 + 3];
                  m++;
                }
              sh[y * CELL + x] = (s / m / 255) * 0.5;
            }
        }
        for (let row = 0; row < 2; row++) {
          const kind = ink ? 'planks' : row === 0 ? 'planks' : 'grass';
          for (let y = 0; y < CELL; y++)
            for (let x = 0; x < CELL; x++) {
              const gx = si * CELL + x;
              const gy = row * CELL + y;
              let [r, g, b] = ink ? (row === 0 ? [236, 226, 200] : [160, 190, 200]) : ground(kind, gx, gy);
              const s = sh[y * CELL + x];
              r *= 1 - s;
              g *= 1 - s;
              b *= 1 - s;
              const k = (y * CELL + x) * 4;
              const a = img.rgba[k + 3] / 255;
              // ink props: the white body takes the land colour (sample_color), like the editor
              const body = ink && row === 0 ? [236 / 255, 226 / 255, 200 / 255] : [1, 1, 1];
              r = r * (1 - a) + img.rgba[k] * body[0] * a;
              g = g * (1 - a) + img.rgba[k + 1] * body[1] * a;
              b = b * (1 - a) + img.rgba[k + 2] * body[2] * a;
              const o = (gy * W + gx) * 3;
              rgb[o] = r;
              rgb[o + 1] = g;
              rgb[o + 2] = b;
            }
        }
      });
      writeFileSync(join(OUT!, `${def.id}.png`), png(deflateSync, W, H, rgb));
    }
  });
});
