/** Landmass wizard generator (Plan/03 §4, Wonderdraft's "Landmass Wizard"). Pure and seeded: the
 * same params on any machine give the same bytes, bit for bit.
 *
 * HOW. Height = noiseAmp * fBm(domain-warped p) + pattern shape(p), thresholded at the water
 * level. The pattern shape is what makes a "continent" a continent: a broad bump (island,
 * continent), a flat-topped plateau that the noise punches inland seas into (pangaea), a
 * negative bias plus a higher base frequency (archipelago), or nothing (uniform).
 *
 * DETERMINISM. Only IEEE-754 basic ops (+ - * /), Math.floor/abs/min/max and Math.imul - every
 * engine computes those identically. No Math.random, no sin/cos/exp/pow (engines may differ in
 * the last ulp). The lattice hash is integer (murmur-style finaliser), the 8 gradient directions
 * are literals.
 *
 * TILES. A region is computed from absolute grid coordinates, so any split (tiles, rows,
 * workers) gives exactly the same bytes as the whole map. The domain warp is evaluated on a
 * lattice aligned to the WHOLE grid (every `warpStep` px) and bilinearly interpolated, which is
 * what keeps the split exact while cutting the warp cost by ~64x at 8K.
 *
 * EDGES. Coast bytes are anti-aliased, not 0/255: alpha = 0.5 + (h - level) / (1.5 |grad h|),
 * using central differences over a one-pixel margin around the region - about a 1.5 px ramp,
 * which is what the coast shader's threshold edge wants. */

export type LandmassPattern = 'uniform' | 'continent' | 'archipelago' | 'pangaea' | 'island';
export const LANDMASS_PATTERNS: readonly LandmassPattern[] = ['continent', 'archipelago', 'pangaea', 'island', 'uniform'];

export interface LandmassParams {
  pattern: LandmassPattern;
  /** 0..1: fBm gain and domain-warp strength (smooth, round coasts .. ragged, fjordy ones). */
  roughness: number;
  /** 1..8 integer: how many noise octaves (coastline detail). */
  detail: number;
  /** 0..1: higher = more water. */
  waterLevel: number;
  /** uint32. */
  seed: number;
  /** Swap land and water. */
  invert: boolean;
}

export const LANDMASS_DEFAULTS: Omit<LandmassParams, 'seed'> = {
  pattern: 'continent',
  roughness: 0.5,
  detail: 4,
  waterLevel: 0.5,
  invert: false,
};

export const DETAIL_MIN = 1;
export const DETAIL_MAX = 8;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Fill defaults and clamp. A missing seed becomes 1 (callers that want randomness pick one). */
export function normalizeLandmassParams(p: Partial<LandmassParams>): LandmassParams {
  const pattern = p.pattern && LANDMASS_PATTERNS.includes(p.pattern) ? p.pattern : LANDMASS_DEFAULTS.pattern;
  const detail = Math.round(Number.isFinite(p.detail) ? (p.detail as number) : LANDMASS_DEFAULTS.detail);
  return {
    pattern,
    roughness: clamp01(Number.isFinite(p.roughness) ? (p.roughness as number) : LANDMASS_DEFAULTS.roughness),
    detail: Math.min(DETAIL_MAX, Math.max(DETAIL_MIN, detail)),
    waterLevel: clamp01(Number.isFinite(p.waterLevel) ? (p.waterLevel as number) : LANDMASS_DEFAULTS.waterLevel),
    seed: (Number.isFinite(p.seed) ? Math.floor(p.seed as number) : 1) >>> 0,
    invert: !!p.invert,
  };
}

/** A seed for "reroll" (UI only - the generator itself never draws randomness). */
export function randomSeed(): number {
  const a = new Uint32Array(1);
  crypto.getRandomValues(a);
  return a[0] % 1_000_000_000;
}

// ------------------------------------------------------------------------------ noise

/** Integer lattice hash (murmur3 finaliser over the mixed coordinates). */
function hash3(x: number, y: number, seed: number): number {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

const S2 = 0.7071067811865476;
const GX = new Float64Array([1, -1, 0, 0, S2, -S2, S2, -S2]);
const GY = new Float64Array([0, 0, 1, -1, S2, S2, -S2, -S2]);

/** 2D gradient noise, roughly -0.7..0.7, scaled to ~-1..1. */
function gnoise(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  let h = hash3(ix, iy, seed) >>> 29;
  const n00 = GX[h] * fx + GY[h] * fy;
  h = hash3(ix + 1, iy, seed) >>> 29;
  const n10 = GX[h] * (fx - 1) + GY[h] * fy;
  h = hash3(ix, iy + 1, seed) >>> 29;
  const n01 = GX[h] * fx + GY[h] * (fy - 1);
  h = hash3(ix + 1, iy + 1, seed) >>> 29;
  const n11 = GX[h] * (fx - 1) + GY[h] * (fy - 1);
  const a = n00 + u * (n10 - n00);
  const b = n01 + u * (n11 - n01);
  return (a + v * (b - a)) * 1.4142135623730951;
}

// ------------------------------------------------------------------------------ prepared params

interface PatternSpec {
  /** Base frequency, cycles across the long side. */
  f0: number;
  noiseAmp: number;
  /** Threshold at waterLevel 0.5. */
  bias: number;
}

const PATTERNS: Record<LandmassPattern, PatternSpec> = {
  uniform: { f0: 3, noiseAmp: 1, bias: 0 },
  continent: { f0: 3, noiseAmp: 1.1, bias: 0 },
  archipelago: { f0: 7, noiseAmp: 1, bias: 0.12 },
  pangaea: { f0: 3, noiseAmp: 1.1, bias: 0 },
  island: { f0: 3, noiseAmp: 0.8, bias: 0 },
};

/** Everything that depends only on (params, grid), computed once per call. */
export interface Prepared {
  p: LandmassParams;
  gridW: number;
  gridH: number;
  /** Long side of the grid: noise coordinates are isotropic in it. */
  s: number;
  f0: number;
  octaves: number;
  gain: number;
  /** 1 / (sum of amplitudes of ALL requested octaves) - a grid too small for the top octaves
   * just drops them, so a 256 px preview keeps the 8K map's amplitude (and land %). */
  norm: number;
  octaveSeeds: Int32Array;
  warpSeedX: number;
  warpSeedY: number;
  warpFreq: number;
  warpAmt: number;
  warpStep: number;
  noiseAmp: number;
  level: number;
  /** Continent: the main mass's centre in -1..1 coordinates. */
  mx: number;
  my: number;
}

export function prepare(params: LandmassParams, gridW: number, gridH: number): Prepared {
  const p = normalizeLandmassParams(params);
  const spec = PATTERNS[p.pattern];
  const s = Math.max(gridW, gridH);
  const wanted = p.detail + 3;
  // Drop octaves finer than ~4 grid px: they would only alias into speckle.
  let octaves = 1;
  let f = spec.f0;
  while (octaves < wanted && f * 2 <= s / 4) {
    f *= 2;
    octaves++;
  }
  const gain = 0.3 + 0.4 * p.roughness;
  let ampSum = 0;
  let a = 1;
  for (let i = 0; i < wanted; i++) {
    ampSum += a;
    a *= gain;
  }
  const octaveSeeds = new Int32Array(octaves);
  for (let i = 0; i < octaves; i++) octaveSeeds[i] = hash3(i, 0x51ed, p.seed) | 0;
  const cSeed = hash3(0xc0, 0x17, p.seed);
  return {
    p,
    gridW,
    gridH,
    s,
    f0: spec.f0,
    octaves,
    gain,
    norm: 1 / ampSum,
    octaveSeeds,
    warpSeedX: hash3(0x77, 1, p.seed) | 0,
    warpSeedY: hash3(0x77, 2, p.seed) | 0,
    warpFreq: spec.f0 * 0.8,
    warpAmt: 0.15 + 0.6 * p.roughness,
    warpStep: Math.max(1, Math.floor(s / 512)),
    noiseAmp: spec.noiseAmp,
    level: spec.bias + (p.waterLevel - 0.5),
    mx: ((cSeed & 0xffff) / 65535 - 0.5) * 0.5,
    my: ((cSeed >>> 16) / 65535 - 0.5) * 0.4,
  };
}

/** Low-frequency, 3-octave fBm for the warp field. */
function warpNoise(x: number, y: number, seed: number): number {
  return (gnoise(x, y, seed) + 0.5 * gnoise(x * 2, y * 2, seed ^ 0x1234567) + 0.25 * gnoise(x * 4, y * 4, seed ^ 0x7654321)) * (1 / 1.75);
}

/** Pattern shape at centred coordinates cx, cy in -1..1 (per axis, so it fits the map). */
function shapeAt(q: Prepared, cx: number, cy: number): number {
  const ax = cx < 0 ? -cx : cx;
  const ay = cy < 0 ? -cy : cy;
  const edge = ax > ay ? ax : ay;
  let b = (edge - 0.78) / 0.22;
  b = b < 0 ? 0 : b > 1 ? 1 : b;
  switch (q.p.pattern) {
    case 'uniform':
      return 0;
    case 'island': {
      const e = cx * cx + cy * cy;
      return 0.3 - 1.0 * e;
    }
    case 'continent': {
      // One big mass off-centre (seeded); outside it a plateau the noise breaks through as
      // satellite islands; the map border falls away to sea.
      const dx = (cx - q.mx) / 0.8;
      const dy = (cy - q.my) / 0.75;
      let main = 0.3 - 0.8 * (dx * dx + dy * dy);
      if (main < -0.3) main = -0.3;
      return main - 0.5 * b * b;
    }
    case 'archipelago':
      return -0.5 * b * b;
    case 'pangaea': {
      // Flat-topped super-ellipse: the noise punches inland seas into the top.
      const x2 = cx * cx;
      const y2 = cy * cy;
      return 0.16 - 0.6 * (x2 * x2 + y2 * y2);
    }
  }
}

// ------------------------------------------------------------------------------ regions

/** Height field over [x0-1, x0+w+1) x [y0-1, y0+h+1) of the grid (one-px margin for gradients). */
function heights(q: Prepared, x0: number, y0: number, w: number, h: number): Float64Array {
  const pw = w + 2;
  const ph = h + 2;
  const H = new Float64Array(pw * ph);
  const { s, gridW, gridH, f0, octaves, gain, norm, octaveSeeds, warpStep: G, warpFreq, warpAmt, noiseAmp } = q;

  // Warp lattice covering the margin-extended region, aligned to the whole grid.
  const lx0 = Math.floor((x0 - 1) / G);
  const ly0 = Math.floor((y0 - 1) / G);
  const lw = Math.floor((x0 + w) / G) + 2 - lx0;
  const lh = Math.floor((y0 + h) / G) + 2 - ly0;
  const WX = new Float64Array(lw * lh);
  const WY = new Float64Array(lw * lh);
  for (let j = 0; j < lh; j++) {
    const ny = (((ly0 + j) * G + 0.5) / s) * warpFreq;
    for (let i = 0; i < lw; i++) {
      const nx = (((lx0 + i) * G + 0.5) / s) * warpFreq;
      WX[j * lw + i] = warpNoise(nx, ny, q.warpSeedX) * warpAmt;
      WY[j * lw + i] = warpNoise(nx + 31.7, ny + 17.3, q.warpSeedY) * warpAmt;
    }
  }

  const invG = 1 / G;
  for (let yy = 0; yy < ph; yy++) {
    const gy = y0 - 1 + yy;
    const ly = Math.floor(gy * invG);
    const ty = (gy - ly * G) * invG;
    const row0 = (ly - ly0) * lw;
    const row1 = row0 + lw;
    const ny = (gy + 0.5) / s;
    const cy = ((gy + 0.5) / gridH) * 2 - 1;
    for (let xx = 0; xx < pw; xx++) {
      const gx = x0 - 1 + xx;
      const lx = Math.floor(gx * invG);
      const tx = (gx - lx * G) * invG;
      const i00 = row0 + (lx - lx0);
      const i01 = row1 + (lx - lx0);
      const wxa = WX[i00] + tx * (WX[i00 + 1] - WX[i00]);
      const wxb = WX[i01] + tx * (WX[i01 + 1] - WX[i01]);
      const wya = WY[i00] + tx * (WY[i00 + 1] - WY[i00]);
      const wyb = WY[i01] + tx * (WY[i01 + 1] - WY[i01]);
      // The warp is in noise space (cycles of the base octave), so it scales with the pattern.
      const px = ((gx + 0.5) / s) * f0 + wxa + ty * (wxb - wxa);
      const py = ny * f0 + wya + ty * (wyb - wya);
      let sum = 0;
      let amp = 1;
      let fx = px;
      let fy = py;
      for (let o = 0; o < octaves; o++) {
        sum += amp * gnoise(fx, fy, octaveSeeds[o]);
        amp *= gain;
        fx *= 2;
        fy *= 2;
      }
      const cx = ((gx + 0.5) / gridW) * 2 - 1;
      H[yy * pw + xx] = noiseAmp * sum * norm + shapeAt(q, cx, cy);
    }
  }
  return H;
}

/** Render a region of the grid into `out` (row stride `stride`, starting at `offset`). Pixels
 * of `out` outside [0,w)x[0,h) are not touched. Returns the byte sum (for land %). */
export function renderRegion(q: Prepared, x0: number, y0: number, w: number, h: number, out: Uint8Array, stride = w, offset = 0): number {
  if (w <= 0 || h <= 0) return 0;
  const H = heights(q, x0, y0, w, h);
  const pw = w + 2;
  const level = q.level;
  const invert = q.p.invert;
  let total = 0;
  for (let y = 0; y < h; y++) {
    const r = (y + 1) * pw + 1;
    const o = offset + y * stride;
    for (let x = 0; x < w; x++) {
      const i = r + x;
      const v = H[i];
      const dx = (H[i + 1] - H[i - 1]) * 0.5;
      const dy = (H[i + pw] - H[i - pw]) * 0.5;
      let g = Math.sqrt(dx * dx + dy * dy) * 1.5;
      if (g < 1e-6) g = 1e-6;
      let a = 0.5 + (v - level) / g;
      a = a < 0 ? 0 : a > 1 ? 1 : a;
      let b = (a * 255 + 0.5) | 0;
      if (invert) b = 255 - b;
      out[o + x] = b;
      total += b;
    }
  }
  return total;
}

/** The whole grid as one image (previews, tests). */
export function renderGrid(params: LandmassParams, gridW: number, gridH: number): { data: Uint8Array; sum: number } {
  const q = prepare(params, gridW, gridH);
  const data = new Uint8Array(gridW * gridH);
  const sum = renderRegion(q, 0, 0, gridW, gridH, data);
  return { data, sum };
}

// ------------------------------------------------------------------------------ tiles

export interface LandmassGrid {
  /** Mask px (the layer's 1:2 grid). */
  gridW: number;
  gridH: number;
  tileSize: number;
  tilesX: number;
  tilesY: number;
}

/** The mask grid of a world (matches SparseMaskTiles: ceil(world * scale), tiles by ceil). */
export function maskGrid(worldW: number, worldH: number, scale: number, tileSize: number): LandmassGrid {
  const gridW = Math.ceil(worldW * scale);
  const gridH = Math.ceil(worldH * scale);
  return { gridW, gridH, tileSize, tilesX: Math.ceil(gridW / tileSize), tilesY: Math.ceil(gridH / tileSize) };
}

/** tileKey from engine/maskTiles (duplicated so this file stays free of engine imports). */
export const landTileKey = (tx: number, ty: number): number => ty * 65536 + tx;

export interface GeneratedTile {
  key: number;
  /** null = the tile is all water (replace: delete it; add: leave it). */
  data: Uint8Array | null;
  /** Byte sum of the tile's in-map pixels (after combining with `existing`). */
  sum: number;
}

/** One 512² tile. `existing` (add mode) is unioned in with max(). Pixels past the map's edge
 * stay 0. */
export function generateTile(q: Prepared, grid: LandmassGrid, tx: number, ty: number, existing?: Uint8Array | null): GeneratedTile {
  const ts = grid.tileSize;
  const x0 = tx * ts;
  const y0 = ty * ts;
  const w = Math.min(ts, grid.gridW - x0);
  const h = Math.min(ts, grid.gridH - y0);
  const data = new Uint8Array(ts * ts);
  let sum = renderRegion(q, x0, y0, w, h, data, ts, 0);
  if (existing) {
    sum = 0;
    for (let y = 0; y < ts; y++) {
      const r = y * ts;
      const inside = y < h;
      for (let x = 0; x < ts; x++) {
        const i = r + x;
        const v = data[i] > existing[i] ? data[i] : existing[i];
        data[i] = v;
        if (inside && x < w) sum += v;
      }
    }
  }
  let any = false;
  for (let i = 0; i < data.length; i++) {
    if (data[i]) {
      any = true;
      break;
    }
  }
  return { key: landTileKey(tx, ty), data: any ? data : null, sum };
}

/** Every tile of the map, synchronously (tests, node automation). The browser splits the same
 * calls across workers (editor/workers/procgenPool.ts). */
export function generateLandmassTiles(params: LandmassParams, grid: LandmassGrid, existing?: (key: number) => Uint8Array | null | undefined): GeneratedTile[] {
  const q = prepare(params, grid.gridW, grid.gridH);
  const out: GeneratedTile[] = [];
  for (let ty = 0; ty < grid.tilesY; ty++) for (let tx = 0; tx < grid.tilesX; tx++) out.push(generateTile(q, grid, tx, ty, existing?.(landTileKey(tx, ty)) ?? null));
  return out;
}

/** Land fraction 0..1 from byte sums. */
export function landFraction(sum: number, gridW: number, gridH: number): number {
  return gridW * gridH ? sum / (255 * gridW * gridH) : 0;
}

/** Preview grid size: the map's aspect, `longSide` px on the long side. */
export function previewSize(worldW: number, worldH: number, longSide = 256): { width: number; height: number } {
  const s = longSide / Math.max(worldW, worldH);
  return { width: Math.max(1, Math.round(worldW * s)), height: Math.max(1, Math.round(worldH * s)) };
}

/** FNV-1a over tiles in key order - the golden hash the stability test pins. */
export function hashTiles(tiles: GeneratedTile[]): string {
  let h = 0x811c9dc5;
  for (const t of [...tiles].sort((a, b) => a.key - b.key)) {
    h = Math.imul(h ^ t.key, 0x01000193);
    if (!t.data) continue;
    const d = t.data;
    for (let i = 0; i < d.length; i++) h = Math.imul(h ^ d[i], 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}
