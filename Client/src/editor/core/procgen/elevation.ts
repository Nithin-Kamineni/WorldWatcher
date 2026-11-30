/** AU5: heights from the land mask - "Generate elevation" (document/elevation.ts). Pure.
 *
 *   heights = rise(distance inland) x (base + ridges(noise))
 *
 * Distance inland is a two-pass 3-4 chamfer transform over the whole mask (mask px x 3), so the
 * coast is always at height 0 and ground climbs inland; `rise` is the rational d / (d + R) (no
 * exp / pow, so the bytes are the same on every machine). Ridges are |noise| folded into sharp
 * crests from the seeded terrain noise in WORLD px, so the same map and seed give the same
 * mountains whatever the mask scale. Everything outside land is 0. */
import { terrainNoise } from '../raster/noise';

export interface ElevationGenParams {
  seed: number;
  /** 0..1: how much of the height is mountain ridges (vs a smooth rise inland). */
  ruggedness: number;
  /** World px between mountain ranges (the noise's largest feature). */
  rangePx: number;
  /** 0..1: how quickly ground climbs away from the coast (0 = long gentle plains). */
  steepness: number;
}

export const ELEVATION_GEN_DEFAULTS: ElevationGenParams = { seed: 1, ruggedness: 0.65, rangePx: 900, steepness: 0.5 };

/** Distance inland of every land pixel (`land[i] >= 128`) to the nearest sea pixel or map edge,
 * in mask px x 3 (3-4 chamfer). Sea pixels are 0. */
export function chamferInland(land: Uint8Array, w: number, h: number): Uint32Array {
  const INF = 0x3fffffff;
  const d = new Uint32Array(w * h);
  for (let i = 0; i < d.length; i++) d[i] = land[i] >= 128 ? INF : 0;
  // The map edge counts as coast, so a continent cut by the frame still slopes there.
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : d[y * w + x]);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!d[i]) continue;
      let v = d[i];
      v = Math.min(v, at(x - 1, y) + 3, at(x, y - 1) + 3, at(x - 1, y - 1) + 4, at(x + 1, y - 1) + 4);
      d[i] = v;
    }
  }
  for (let y = h - 1; y >= 0; y--) {
    for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x;
      if (!d[i]) continue;
      let v = d[i];
      v = Math.min(v, at(x + 1, y) + 3, at(x, y + 1) + 3, at(x + 1, y + 1) + 4, at(x - 1, y + 1) + 4);
      d[i] = v;
    }
  }
  return d;
}

/** Heights (R8, 0..255) for a whole mask. `scale` = mask px per world px (the store's scale). */
export function generateElevation(land: Uint8Array, w: number, h: number, scale: number, input: Partial<ElevationGenParams> = {}): Uint8Array {
  const p = { ...ELEVATION_GEN_DEFAULTS, ...input };
  const rugged = Math.min(1, Math.max(0, p.ruggedness));
  const steep = Math.min(1, Math.max(0, p.steepness));
  const d = chamferInland(land, w, h);
  // R: distance (mask px x 3) at which ground is half way up - a long way inland when gentle.
  const longEdge = Math.max(w, h);
  const R = Math.max(12, longEdge * (0.16 - 0.13 * steep)) * 3;
  const noise = terrainNoise((p.seed >>> 0) ^ 0xe1e7, Math.max(64, p.rangePx));
  const detail = terrainNoise(((p.seed >>> 0) * 7 + 3) ^ 0x51de, Math.max(24, p.rangePx / 4));
  const f = new Float32Array(w * h);
  const inv = 1 / scale;
  for (let y = 0; y < h; y++) {
    const wy = (y + 0.5) * inv;
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const di = d[i];
      if (!di) continue;
      const wx = (x + 0.5) * inv;
      const rise = di / (di + R);
      // Ridged noise: 1 at a crest. Squared (not cubed - that made knife-edge creases).
      const r = 1 - Math.abs(noise(wx, wy));
      const ridge = r * r;
      const n = 0.5 + 0.5 * detail(wx, wy);
      const shape = (1 - rugged) * (0.55 + 0.45 * n) + rugged * (0.15 + 0.85 * ridge + 0.15 * n);
      f[i] = rise * Math.min(1.15, shape) * 255;
    }
  }
  // Two box passes (radius 2 mask px) before rounding to bytes: soften creases, and keep the
  // 8-bit steps from lining up into visible terraces. Land only (sea stays exactly 0).
  boxBlur(f, w, h, 2);
  boxBlur(f, w, h, 2);
  const out = new Uint8Array(w * h);
  for (let i = 0; i < out.length; i++) {
    if (!d[i]) continue;
    const v = f[i];
    out[i] = v >= 255 ? 255 : v <= 0 ? 0 : Math.round(v);
  }
  return out;
}

/** In-place separable box blur, radius r, edges clamped. Plain sums: deterministic. */
function boxBlur(a: Float32Array, w: number, h: number, r: number): void {
  const n = 2 * r + 1;
  const row = new Float32Array(Math.max(w, h));
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let x = 0; x < w; x++) row[x] = a[o + x];
    let s = 0;
    for (let k = -r; k <= r; k++) s += row[Math.min(w - 1, Math.max(0, k))];
    for (let x = 0; x < w; x++) {
      a[o + x] = s / n;
      s += row[Math.min(w - 1, x + r + 1)] - row[Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) row[y] = a[y * w + x];
    let s = 0;
    for (let k = -r; k <= r; k++) s += row[Math.min(h - 1, Math.max(0, k))];
    for (let y = 0; y < h; y++) {
      a[y * w + x] = s / n;
      s += row[Math.min(h - 1, y + r + 1)] - row[Math.max(0, y - r)];
    }
  }
}
