/** Synthetic inputs for the handout tests, bench and sheet (test-only; integer-hash, deterministic). */
import type { HandoutInput, MaskGrid } from './handout';

function h(x: number, y: number, s: number): number {
  let v = Math.imul(x | 0, 0x1b873593) ^ Math.imul(y | 0, 0xcc9e2d51) ^ Math.imul(s, 0x9e3779b1);
  v = Math.imul(v ^ (v >>> 16), 0x85ebca6b);
  v = Math.imul(v ^ (v >>> 13), 0xc2b2ae35);
  return ((v ^ (v >>> 16)) >>> 0) / 4294967296;
}
function vn(x: number, y: number, inv: number, s: number): number {
  const fx = x * inv;
  const fy = y * inv;
  const ix = Math.floor(fx);
  const iy = Math.floor(fy);
  let tx = fx - ix;
  let ty = fy - iy;
  tx = tx * tx * (3 - 2 * tx);
  ty = ty * ty * (3 - 2 * ty);
  const a = h(ix, iy, s) + (h(ix + 1, iy, s) - h(ix, iy, s)) * tx;
  const b = h(ix, iy + 1, s) + (h(ix + 1, iy + 1, s) - h(ix, iy + 1, s)) * tx;
  return a + (b - a) * ty;
}

/** A coloured island map with fake labels, a land mask and an explored blob (left-centre). */
export function synthHandoutInput(W: number, H: number, opts: { explored?: boolean; land?: boolean } = {}): HandoutInput {
  const long = Math.max(W, H);
  const rgba = new Uint8ClampedArray(W * H * 4);
  const MW = Math.max(8, Math.round(W / 4));
  const MH = Math.max(8, Math.round(H / 4));
  const landAt = (x: number, y: number): number => {
    const nx = x / W - 0.5;
    const ny = y / H - 0.5;
    const fall = (nx * nx + ny * ny) * 2.6;
    return vn(x, y, 3 / long, 7) * 0.55 + vn(x, y, 9 / long, 8) * 0.3 + vn(x, y, 30 / long, 9) * 0.15 - fall;
  };
  const LEVEL = 0.3;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const p = (y * W + x) * 4;
      const v = landAt(x, y);
      let r: number;
      let g: number;
      let b: number;
      if (v > LEVEL) {
        const e = Math.min(1, (v - LEVEL) * 4);
        r = 120 + 90 * e;
        g = 150 + 30 * e - 40 * e * e;
        b = 80 + 40 * e;
        if (v - LEVEL < 0.012) [r, g, b] = [70, 60, 45]; // coastline ink
      } else {
        const d = Math.min(1, (LEVEL - v) * 5);
        r = 110 - 50 * d;
        g = 160 - 40 * d;
        b = 190 - 20 * d;
      }
      rgba[p] = r;
      rgba[p + 1] = g;
      rgba[p + 2] = b;
      rgba[p + 3] = 255;
    }
  // fake labels: rows of little dark letter blocks
  const labels = [
    [0.3, 0.42, 0.018],
    [0.5, 0.55, 0.014],
    [0.66, 0.36, 0.012],
    [0.22, 0.62, 0.01],
    [0.42, 0.3, 0.009],
  ];
  for (const [lx, ly, ls] of labels) {
    const size = Math.max(4, Math.round(ls * long));
    const cx = Math.round(lx * W);
    const cy = Math.round(ly * H);
    const letters = 8;
    const adv = Math.round(size * 0.7);
    for (let L = 0; L < letters; L++) {
      const x0 = cx - (letters * adv) / 2 + L * adv;
      for (let y = cy - size / 2; y < cy + size / 2; y++)
        for (let x = x0; x < x0 + adv * 0.6; x++) {
          const xi = Math.round(x);
          const yi = Math.round(y);
          if (xi < 0 || yi < 0 || xi >= W || yi >= H) continue;
          // a letter = a frame with a hole, roughly
          const u = (x - x0) / (adv * 0.6);
          const t = (y - (cy - size / 2)) / size;
          const stroke = u < 0.22 || u > 0.78 || t < 0.15 || (h(L, 3, 5) > 0.5 ? t > 0.85 : Math.abs(t - 0.5) < 0.08);
          if (!stroke) continue;
          const p = (yi * W + xi) * 4;
          rgba[p] = 30;
          rgba[p + 1] = 26;
          rgba[p + 2] = 22;
        }
    }
  }
  const out: HandoutInput = { rgba, width: W, height: H };
  if (opts.land !== false) {
    const land: MaskGrid = { data: new Uint8Array(MW * MH), width: MW, height: MH };
    for (let j = 0; j < MH; j++) for (let i = 0; i < MW; i++) land.data[j * MW + i] = landAt(((i + 0.5) * W) / MW, ((j + 0.5) * H) / MH) > LEVEL ? 255 : 0;
    out.land = land;
  }
  if (opts.explored !== false) {
    const EW = Math.max(8, Math.round(W / 16));
    const EH = Math.max(8, Math.round(H / 16));
    const ex: MaskGrid = { data: new Uint8Array(EW * EH), width: EW, height: EH };
    for (let j = 0; j < EH; j++)
      for (let i = 0; i < EW; i++) {
        const x = ((i + 0.5) * W) / EW;
        const y = ((j + 0.5) * H) / EH;
        const nx = (x / W - 0.4) / 0.32;
        const ny = (y / H - 0.47) / 0.36;
        ex.data[j * EW + i] = nx * nx + ny * ny + (vn(x, y, 8 / long, 3) - 0.5) * 0.7 < 1 ? 255 : 0;
      }
    out.explored = ex;
  }
  return out;
}
