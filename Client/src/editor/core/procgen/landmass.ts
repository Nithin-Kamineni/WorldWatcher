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
 * which is what the coast shader's threshold edge wants.
 *
 * GLOBE MAPS (Plan/10 GLB4). On an `equirect` grid the noise is sampled at each pixel's point on
 * the unit sphere, (cos φ cos λ, cos φ sin λ, sin φ), from its whole-map position, with 3D noise
 * (noise3.ts) and props/math.ts's polynomial sin / cos. Columns are wrapped (mod the grid width)
 * BEFORE anything is computed, so the generator is exactly periodic in x: the coast meets itself
 * at the seam and the poles don't pinch. Pattern shapes become chord distance on the sphere to
 * seeded centres (monotonic in great-circle distance, no acos). Flat grids take the old path
 * untouched - their goldens are pinned. */
import { cosT, sinT } from '../props/math';
import { gnoise3, warpNoise3 } from './noise3';

/** How a grid maps onto the world: a flat sheet, or a 2:1 equirectangular globe that wraps. */
export type LandmassProjection = 'flat' | 'equirect';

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
  /** Globe grid (equirect): sample on the sphere. False = the flat path, byte-for-byte as before. */
  sphere: boolean;
  /** Sphere only: the third warp component's seed. */
  warpSeedZ: number;
  /** Sphere only: pattern centres as unit vectors (x, y, z triples) ... */
  centres: Float64Array;
  /** ... and 1 / R² per centre (chord² units). */
  centreInvR2: Float64Array;
}

const INV_2PI = 0.15915494309189535;
/** Sphere base-frequency multiplier (see prepare). Changing it changes every globe golden. */
const SPHERE_FREQ = 2;
/** Sphere noise-amplitude multiplier: 3D gradient noise is a little quieter than the 2D one, and
 * a whole-world mass wants a raggeder coast than a bump on a regional map. */
const SPHERE_NOISE = 1.3;

/** Seeded pattern centres on the sphere: lon anywhere, lat within ±36° (continents sit away from
 * the poles, like a world map expects). Continent = three masses spread round the globe. */
function sphereCentres(p: LandmassParams): { centres: Float64Array; inv: Float64Array } {
  const n = p.pattern === 'continent' ? 3 : p.pattern === 'island' || p.pattern === 'pangaea' ? 1 : 0;
  const centres = new Float64Array(n * 3);
  const inv = new Float64Array(n);
  const base = (hash3(0xc1, 0x2b, p.seed) & 0xffff) / 65536;
  for (let i = 0; i < n; i++) {
    const h = hash3(0xc0 + i, 0x117, p.seed);
    const lon = base + i / 3 + (((h & 0xffff) / 65535) - 0.5) * 0.16;
    const lat = ((h >>> 16) / 65535 - 0.5) * 0.2;
    const cl = cosT(lat);
    centres[i * 3] = cl * cosT(lon);
    centres[i * 3 + 1] = cl * sinT(lon);
    centres[i * 3 + 2] = sinT(lat);
    // Chord² at which a mass's bump crosses the default water level (see shapeSphere).
    let r2: number;
    if (p.pattern === 'island') r2 = 1.95; // ~45° radius
    else if (p.pattern === 'pangaea') r2 = 2.7; // ~a third of the globe
    else r2 = 0.853 * (i === 0 ? 1.25 : 0.6 + 0.5 * ((hash3(0xc8 + i, 0x5a, p.seed) & 0xffff) / 65535)); // ~33° radius, the first one bigger
    inv[i] = 1 / r2;
  }
  return { centres, inv };
}

export function prepare(params: LandmassParams, gridW: number, gridH: number, projection: LandmassProjection = 'flat'): Prepared {
  const p = normalizeLandmassParams(params);
  const spec = PATTERNS[p.pattern];
  const s = Math.max(gridW, gridH);
  const wanted = p.detail + 3;
  // Drop octaves finer than ~4 grid px: they would only alias into speckle.
  let octaves = 1;
  // A circle of circumference C crosses fewer 3D lattice cells than a C-long line crosses 2D
  // ones, so the sphere samples at a higher base frequency to look as busy as a flat map.
  const sphere = projection === 'equirect';
  const f0 = sphere ? spec.f0 * SPHERE_FREQ : spec.f0;
  let f = f0;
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
  const sc = sphere ? sphereCentres(p) : { centres: new Float64Array(0), inv: new Float64Array(0) };
  return {
    sphere,
    warpSeedZ: hash3(0x77, 3, p.seed) | 0,
    centres: sc.centres,
    centreInvR2: sc.inv,
    p,
    gridW,
    gridH,
    s,
    f0,
    octaves,
    gain,
    norm: 1 / ampSum,
    octaveSeeds,
    warpSeedX: hash3(0x77, 1, p.seed) | 0,
    warpSeedY: hash3(0x77, 2, p.seed) | 0,
    warpFreq: f0 * 0.8,
    warpAmt: 0.15 + 0.6 * p.roughness,
    warpStep: Math.max(1, Math.floor(s / 512)),
    noiseAmp: sphere ? spec.noiseAmp * SPHERE_NOISE : spec.noiseAmp,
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

/** Pattern shape at unit-sphere point (x, y, z): the same bumps as `shapeAt`, measured by chord²
 * to the seeded centres (2 - 2 P.C, monotonic in great-circle distance). A globe has no border,
 * so archipelago is the level bias alone and continent's satellites come from the -0.3 floor. */
function shapeSphere(q: Prepared, x: number, y: number, z: number): number {
  const C = q.centres;
  switch (q.p.pattern) {
    case 'uniform':
    case 'archipelago':
      return 0;
    case 'island': {
      const d2 = 2 - 2 * (x * C[0] + y * C[1] + z * C[2]);
      return 0.3 - d2 * q.centreInvR2[0];
    }
    case 'pangaea': {
      const e = (2 - 2 * (x * C[0] + y * C[1] + z * C[2])) * q.centreInvR2[0];
      return 0.16 - 0.6 * e * e;
    }
    case 'continent': {
      let best = -0.3;
      for (let i = 0, n = q.centreInvR2.length; i < n; i++) {
        const k = i * 3;
        const m = 0.3 - 0.8 * (2 - 2 * (x * C[k] + y * C[k + 1] + z * C[k + 2])) * q.centreInvR2[i];
        if (m > best) best = m;
      }
      return best;
    }
  }
}

// ------------------------------------------------------------------------------ regions

/** Sphere (equirect) height field over the same margin-extended region as `heights`. Every
 * column is wrapped to [0, gridW) first, so x and x + gridW give the same bytes. The warp lattice
 * is indexed by WRAPPED column / whole-grid row, so tile splits stay exact. */
function heightsSphere(q: Prepared, x0: number, y0: number, w: number, h: number): Float64Array {
  const pw = w + 2;
  const ph = h + 2;
  const H = new Float64Array(pw * ph);
  const { gridW, gridH, f0, octaves, gain, norm, octaveSeeds, warpStep: G, warpFreq, warpAmt, noiseAmp } = q;
  const kN = f0 * INV_2PI;
  const kW = warpFreq * INV_2PI;
  const invG = 1 / G;

  // Columns: longitude (turns) from the wrapped column, its warp-lattice node and weight.
  const colC = new Float64Array(pw);
  const colS = new Float64Array(pw);
  const colN = new Int32Array(pw);
  const colT = new Float64Array(pw);
  const nodesX = Math.floor((gridW - 1) / G) + 2;
  const slot = new Int32Array(nodesX).fill(-1);
  const nodeCols: number[] = [];
  for (let xx = 0; xx < pw; xx++) {
    const g = x0 - 1 + xx;
    const gw = ((g % gridW) + gridW) % gridW;
    const lon = (gw + 0.5) / gridW;
    colC[xx] = cosT(lon);
    colS[xx] = sinT(lon);
    const ln = Math.floor(gw * invG);
    colT[xx] = (gw - ln * G) * invG;
    for (let k = ln; k <= ln + 1; k++) {
      if (slot[k] < 0) {
        slot[k] = nodeCols.length;
        nodeCols.push(k);
      }
    }
    colN[xx] = ln;
  }
  const nn = nodeCols.length;

  // Warp lattice rows covering the margin-extended region (rows don't wrap), aligned to the grid.
  const ly0 = Math.floor((y0 - 1) / G);
  const lh = Math.floor((y0 + h) / G) + 2 - ly0;
  const WX = new Float64Array(lh * nn);
  const WY = new Float64Array(lh * nn);
  const WZ = new Float64Array(lh * nn);
  for (let j = 0; j < lh; j++) {
    const lat = (0.5 - ((ly0 + j) * G + 0.5) / gridH) * 0.5;
    const cl = cosT(lat);
    const pz = sinT(lat) * kW;
    for (let i = 0; i < nn; i++) {
      const lon = (nodeCols[i] * G + 0.5) / gridW;
      const px = cl * cosT(lon) * kW;
      const py = cl * sinT(lon) * kW;
      const o = j * nn + i;
      WX[o] = warpNoise3(px, py, pz, q.warpSeedX) * warpAmt;
      WY[o] = warpNoise3(px + 31.7, py + 17.3, pz - 11.1, q.warpSeedY) * warpAmt;
      WZ[o] = warpNoise3(px - 23.9, py + 7.7, pz + 41.3, q.warpSeedZ) * warpAmt;
    }
  }

  for (let yy = 0; yy < ph; yy++) {
    const gy = y0 - 1 + yy;
    const lat = (0.5 - (gy + 0.5) / gridH) * 0.5;
    const cl = cosT(lat);
    const sz = sinT(lat);
    const ly = Math.floor(gy * invG);
    const ty = (gy - ly * G) * invG;
    const row0 = (ly - ly0) * nn;
    const row1 = row0 + nn;
    for (let xx = 0; xx < pw; xx++) {
      const s0 = slot[colN[xx]];
      const s1 = slot[colN[xx] + 1];
      const tx = colT[xx];
      const a0 = row0 + s0;
      const a1 = row0 + s1;
      const b0 = row1 + s0;
      const b1 = row1 + s1;
      const wxa = WX[a0] + tx * (WX[a1] - WX[a0]);
      const wxb = WX[b0] + tx * (WX[b1] - WX[b0]);
      const wya = WY[a0] + tx * (WY[a1] - WY[a0]);
      const wyb = WY[b0] + tx * (WY[b1] - WY[b0]);
      const wza = WZ[a0] + tx * (WZ[a1] - WZ[a0]);
      const wzb = WZ[b0] + tx * (WZ[b1] - WZ[b0]);
      const ux = cl * colC[xx];
      const uy = cl * colS[xx];
      let fx = ux * kN + wxa + ty * (wxb - wxa);
      let fy = uy * kN + wya + ty * (wyb - wya);
      let fz = sz * kN + wza + ty * (wzb - wza);
      let sum = 0;
      let amp = 1;
      for (let o = 0; o < octaves; o++) {
        sum += amp * gnoise3(fx, fy, fz, octaveSeeds[o]);
        amp *= gain;
        fx *= 2;
        fy *= 2;
        fz *= 2;
      }
      H[yy * pw + xx] = noiseAmp * sum * norm + shapeSphere(q, ux, uy, sz);
    }
  }
  return H;
}

/** Height field over [x0-1, x0+w+1) x [y0-1, y0+h+1) of the grid (one-px margin for gradients). */
function heights(q: Prepared, x0: number, y0: number, w: number, h: number): Float64Array {
  if (q.sphere) return heightsSphere(q, x0, y0, w, h);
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
export function renderGrid(params: LandmassParams, gridW: number, gridH: number, projection: LandmassProjection = 'flat'): { data: Uint8Array; sum: number } {
  const q = prepare(params, gridW, gridH, projection);
  const data = new Uint8Array(gridW * gridH);
  const sum = renderRegion(q, 0, 0, gridW, gridH, data);
  return { data, sum };
}

/** The raw height field of the whole grid (no threshold, row-major gridW x gridH) and how a
 * water level maps onto it: a pixel is land when `height > waterLevel + levelOffset` (inverted
 * maps: below). The New map screen solves "exact land %" on this (newmap/landSolve.ts) - one
 * height pass, then bisection on the level, instead of re-rendering per guess. */
export function heightField(params: LandmassParams, gridW: number, gridH: number, projection: LandmassProjection = 'flat'): { heights: Float64Array; levelOffset: number } {
  const q = prepare(params, gridW, gridH, projection);
  const H = heights(q, 0, 0, gridW, gridH);
  const pw = gridW + 2;
  const out = new Float64Array(gridW * gridH);
  for (let y = 0; y < gridH; y++) out.set(H.subarray((y + 1) * pw + 1, (y + 1) * pw + 1 + gridW), y * gridW);
  return { heights: out, levelOffset: q.level - q.p.waterLevel };
}

// ------------------------------------------------------------------------------ tiles

export interface LandmassGrid {
  /** Mask px (the layer's 1:2 grid). */
  gridW: number;
  gridH: number;
  tileSize: number;
  tilesX: number;
  tilesY: number;
  /** 'equirect' = a globe map (sphere sampling); omitted = flat. Rides with the grid so the
   * runner / workers need no extra argument. */
  projection?: 'equirect';
}

/** The mask grid of a world (matches SparseMaskTiles: ceil(world * scale), tiles by ceil). */
export function maskGrid(worldW: number, worldH: number, scale: number, tileSize: number, projection: LandmassProjection = 'flat'): LandmassGrid {
  const gridW = Math.ceil(worldW * scale);
  const gridH = Math.ceil(worldH * scale);
  const grid: LandmassGrid = { gridW, gridH, tileSize, tilesX: Math.ceil(gridW / tileSize), tilesY: Math.ceil(gridH / tileSize) };
  if (projection === 'equirect') grid.projection = 'equirect';
  return grid;
}

/** The projection a grid was made for. */
export const gridProjection = (grid: LandmassGrid): LandmassProjection => (grid.projection === 'equirect' ? 'equirect' : 'flat');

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
  const q = prepare(params, grid.gridW, grid.gridH, gridProjection(grid));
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
