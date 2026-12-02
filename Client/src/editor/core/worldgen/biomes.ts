/** Plan 12 S4 (NM5): climate classes, biomes, forests and soil - the stage after water, on the same
 * grid. Pure and seeded.
 *
 *   - Köppen-style class per land px from the two seasons (`koppenOf`).
 *   - Biome from the class, height and drainage: ice, tundra, alpine, taiga, temperate forest,
 *     grassland, shrubland, desert, savanna, rainforest, swamp, mangrove (`BIOMES`).
 *   - Soft edges (RR17): the class is evaluated at FOUR samples whose temperature and rain are
 *     nudged by coherent noise; the paint weights are the share of samples per biome, so forest
 *     thins into savanna over a patchy belt instead of along a line.
 *   - Forest density follows rain (and the same four samples).
 *   - Soil fertility (RR18): rich floodplains, deltas and volcanic soils; poor leached rainforest,
 *     tundra, desert and steep ground.
 *
 * The biome paint is per MATERIAL (several biomes may share one) at grid size; raster.ts upsamples
 * it into the "Biomes" texture layer's weight stores. */
import { cosT } from '../props/math';
import { pixelPoint, nearestCells, type Mesh, type MeshDomain } from './mesh';
import { ROCK_TYPES } from './featureLists';
import { coarseSampler, type ClimatePt, type ClimateResult } from './climate';
import { fbm3, HEIGHT_UNIT_M } from './tectonics';
import type { WaterResult } from './water';

// ------------------------------------------------------------------------------ the vocabularies

export const BIOME_IDS = ['ice', 'tundra', 'alpine', 'taiga', 'temperate-forest', 'grassland', 'shrubland', 'desert', 'savanna', 'rainforest', 'swamp', 'mangrove'] as const;
export type BiomeId = (typeof BIOME_IDS)[number];

export interface BiomeInfo {
  id: BiomeId;
  name: string;
  /** Data map colour. */
  colour: string;
  /** The texture material it paints (paint/materials.ts). */
  material: string;
  /** Random-table / encounter tags it suggests (F3) - the `env:` vocabulary tables already use. */
  env: string[];
  /** Forest potential 0..1 at its wettest. */
  forest: number;
  /** Soil before water and rock: 0..1. */
  soil: number;
}

export const BIOMES: Record<BiomeId, BiomeInfo> = {
  ice: { id: 'ice', name: 'Ice', colour: '#eef3f7', material: 'snow', env: ['env:arctic'], forest: 0, soil: 0 },
  tundra: { id: 'tundra', name: 'Tundra', colour: '#a9ab93', material: 'dirt', env: ['env:arctic', 'env:tundra'], forest: 0.02, soil: 0.12 },
  alpine: { id: 'alpine', name: 'Alpine rock and snow', colour: '#8f877c', material: 'rock', env: ['env:mountain'], forest: 0, soil: 0.05 },
  taiga: { id: 'taiga', name: 'Taiga', colour: '#4d6e55', material: 'forest-floor', env: ['env:forest', 'env:taiga'], forest: 0.85, soil: 0.3 },
  'temperate-forest': { id: 'temperate-forest', name: 'Temperate forest', colour: '#4c8a43', material: 'grass', env: ['env:forest'], forest: 0.9, soil: 0.65 },
  grassland: { id: 'grassland', name: 'Grassland', colour: '#a8c068', material: 'grass', env: ['env:grassland', 'env:plains'], forest: 0.04, soil: 0.85 },
  shrubland: { id: 'shrubland', name: 'Shrubland', colour: '#bfae74', material: 'dry-grass', env: ['env:grassland', 'env:hills'], forest: 0.1, soil: 0.45 },
  desert: { id: 'desert', name: 'Desert', colour: '#e3cd95', material: 'sand', env: ['env:desert'], forest: 0, soil: 0.08 },
  savanna: { id: 'savanna', name: 'Savanna', colour: '#c8b955', material: 'dry-grass', env: ['env:grassland', 'env:savanna'], forest: 0.16, soil: 0.5 },
  rainforest: { id: 'rainforest', name: 'Rainforest', colour: '#2c6b37', material: 'grass', env: ['env:jungle', 'env:forest'], forest: 0.97, soil: 0.25 },
  swamp: { id: 'swamp', name: 'Swamp and marsh', colour: '#4d6648', material: 'swamp', env: ['env:swamp'], forest: 0.4, soil: 0.4 },
  mangrove: { id: 'mangrove', name: 'Mangrove', colour: '#3f6a4c', material: 'mud', env: ['env:swamp', 'env:coast'], forest: 0.7, soil: 0.35 },
};

/** The materials the Biomes layer uses, in slot order. Never reorder: a saved layer's slots follow. */
export const BIOME_MATERIALS = ['grass', 'dry-grass', 'sand', 'snow', 'rock', 'forest-floor', 'swamp', 'dirt', 'mud'] as const;
const MAT_OF_BIOME = BIOME_IDS.map((b) => (BIOME_MATERIALS as readonly string[]).indexOf(BIOMES[b].material));

export const KOPPEN_IDS = ['Af', 'Am', 'Aw', 'BWh', 'BWk', 'BSh', 'BSk', 'Cs', 'Cw', 'Cf', 'Ds', 'Dw', 'Df', 'ET', 'EF'] as const;
export type KoppenId = (typeof KOPPEN_IDS)[number];

export const KOPPEN_NAMES: Record<KoppenId, string> = {
  Af: 'Tropical rainforest',
  Am: 'Tropical monsoon',
  Aw: 'Tropical savanna (dry winter)',
  BWh: 'Hot desert',
  BWk: 'Cold desert',
  BSh: 'Hot steppe',
  BSk: 'Cold steppe',
  Cs: 'Mediterranean (dry summer)',
  Cw: 'Subtropical (dry winter)',
  Cf: 'Temperate oceanic / humid',
  Ds: 'Continental (dry summer)',
  Dw: 'Continental (dry winter)',
  Df: 'Continental (humid)',
  ET: 'Tundra',
  EF: 'Ice cap',
};

/** Climate class from the two seasons (°C, mm/month). Index into KOPPEN_IDS. */
export function koppenOf(tJan: number, tJul: number, pJan: number, pJul: number, north: boolean): number {
  const tCold = tJan < tJul ? tJan : tJul;
  const tWarm = tJan < tJul ? tJul : tJan;
  const tAnn = (tJan + tJul) / 2;
  const pAnn = (pJan + pJul) * 6;
  const pSummer = north ? pJul : pJan;
  const pWinter = north ? pJan : pJul;
  if (tWarm < 0) return 14;
  if (tWarm < 10) return 13;
  const share = pSummer * 6 >= 0.7 * pAnn ? 280 : pWinter * 6 >= 0.7 * pAnn ? 0 : 140;
  const pth = 20 * tAnn + share;
  if (pAnn < pth) {
    const hot = tAnn >= 18;
    if (pAnn < pth / 2) return hot ? 3 : 4;
    return hot ? 5 : 6;
  }
  const pDry = pJan < pJul ? pJan : pJul;
  if (tCold >= 18) {
    if (pDry >= 60) return 0;
    if (pDry >= 100 - pAnn / 25) return 1;
    return 2;
  }
  const dryS = pSummer < 40 && pSummer < pWinter / 3;
  const dryW = pWinter < pSummer / 10;
  if (tCold > -3) return dryS ? 7 : dryW ? 8 : 9;
  return dryS ? 10 : dryW ? 11 : 12;
}

/** Biome index (BIOME_IDS) from a class, the climate and the ground. `wet` = WaterResult.wetKind. */
export function biomeOf(k: number, tJan: number, tJul: number, pAnn: number, elevM: number, wet: number, ice: number): number {
  const tWarm = tJan < tJul ? tJul : tJan;
  if (ice === 1 || k === 14) return 0;
  if ((elevM > 2300 && tWarm < 13) || (k === 13 && elevM > 1400)) return 2;
  if (k === 13) return 1;
  if (wet === 3 && tWarm > 18) return 11;
  if (wet === 1 || wet === 2) return 10;
  switch (KOPPEN_IDS[k]) {
    case 'BWh':
    case 'BWk':
      return 7;
    case 'BSh':
      return pAnn > 450 ? 8 : 6;
    case 'BSk':
      return 5;
    case 'Af':
    case 'Am':
      return 9;
    case 'Aw':
      return pAnn > 1700 ? 9 : 8;
    case 'Cs':
      return pAnn > 950 ? 4 : 6;
    case 'Cw':
    case 'Cf':
      return pAnn >= 650 ? 4 : 5;
    default:
      // D: short summers are taiga
      if (tWarm < 17) return pAnn >= 250 ? 3 : 1;
      return pAnn >= 520 ? 4 : 5;
  }
}

/** Forest density 0..1 of a biome at a rainfall. */
function forestOf(b: number, pAnn: number): number {
  const info = BIOMES[BIOME_IDS[b]];
  switch (BIOME_IDS[b]) {
    case 'temperate-forest':
      return info.forest * clamp01(0.25 + (pAnn - 500) / 900);
    case 'taiga':
      return info.forest * clamp01(0.3 + (pAnn - 250) / 500);
    case 'rainforest':
      return info.forest * clamp01(0.6 + (pAnn - 1500) / 2500);
    case 'savanna':
      return info.forest * clamp01(0.3 + (pAnn - 400) / 1200);
    default:
      return info.forest;
  }
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const r1 = (v: number) => Math.round(v * 10) / 10;

// ------------------------------------------------------------------------------ the stage

export type FertileKind = 'floodplain' | 'delta' | 'volcanic' | 'grassland';

export interface FertileSpot extends ClimatePt {
  id: string;
  kind: FertileKind;
  /** 0..1 */
  soil: number;
}

export interface BiomeResult {
  w: number;
  h: number;
  /** BIOME_IDS index per px; 255 = sea or a lake. */
  biome: Uint8Array;
  /** KOPPEN_IDS index per px; 255 = sea. */
  koppen: Uint8Array;
  /** 0..255 forest cover. */
  forest: Uint8Array;
  /** 0..255 soil fertility. */
  soil: Uint8Array;
  /** Paint weights at grid size: BIOME_MATERIALS.length planes of w*h, each 0..255, summing to 255
   * on land (0 on sea). */
  paint: Uint8Array;
  /** Share of LAND per biome / class, %. */
  biomeShare: Partial<Record<BiomeId, number>>;
  koppenShare: Partial<Record<KoppenId, number>>;
  fertile: FertileSpot[];
  /** Land share that is forest (density >= 0.35), %. */
  forestPct: number;
}

export interface BiomeInputs {
  domain: MeshDomain;
  climate: ClimateResult;
  water: WaterResult;
  canvas: { width: number; height: number };
  seed: number;
  mesh?: Mesh;
  rock?: Uint8Array;
  /** Previews: skip volcanic soils and the fertile-spot list. */
  lite?: boolean;
}

export function biomeStage(inp: BiomeInputs): BiomeResult {
  const { climate: c, water, domain, canvas } = inp;
  const W = c.w;
  const H = c.h;
  const n = W * H;
  const sphere = domain.projection === 'sphere';
  const seed = inp.seed;
  const nm = BIOME_MATERIALS.length;

  // ---- three coherent noise fields at half resolution (the soft edges' jitter)
  const nw = Math.max(8, W >> 2);
  const nh = Math.max(4, H >> 2);
  const N = [new Float32Array(nw * nh), new Float32Array(nw * nh), new Float32Array(nw * nh)];
  {
    const p = new Float64Array(3);
    for (let y = 0; y < nh; y++)
      for (let x = 0; x < nw; x++) {
        pixelPoint(domain, nw, nh, x, y, p);
        const zz = sphere ? p[2] : 0.37;
        for (let k = 0; k < 3; k++) N[k][y * nw + x] = fbm3(p[0] * 9 + 3.3 * k, p[1] * 9 + 1.9 * k, zz * 9 + 5.1 * k, 3, (seed ^ (0x61b0 + k * 0x1f3)) | 0);
      }
  }
  const samplers = N.map((f) => coarseSampler(f, nw, nh, W, H, sphere));
  const nAt = (k: number, x: number, y: number) => samplers[k](x, y);

  // ---- volcanic soils: rock per px at quarter resolution through the mesh
  const volcanic = new Uint8Array(n);
  if (inp.mesh && inp.rock && !inp.lite) {
    const VOL = ROCK_TYPES.indexOf('volcanic');
    const BAS = ROCK_TYPES.indexOf('basalt');
    const p = new Float64Array(3);
    const idx = new Int32Array(1);
    const d2 = new Float64Array(1);
    for (let y = 0; y < H; y += 4)
      for (let x = 0; x < W; x += 4) {
        pixelPoint(domain, W, H, x, y, p);
        if (nearestCells(inp.mesh, p[0], p[1], p[2], 1, idx, d2) < 1) continue;
        const r = inp.rock[idx[0]];
        if (r !== VOL && r !== BAS) continue;
        for (let yy = y; yy < Math.min(H, y + 4); yy++) for (let xx = x; xx < Math.min(W, x + 4); xx++) volcanic[yy * W + xx] = 1;
      }
  }

  // ---- delta neighbourhoods
  const delta = new Uint8Array(n);
  {
    const sx = W / canvas.width;
    const sy = H / canvas.height;
    const R = Math.max(2, Math.round(W / 256));
    for (const d of water.deltas) {
      const cx = Math.floor(d.x * sx);
      const cy = Math.floor(d.y * sy);
      for (let dy = -R; dy <= R; dy++)
        for (let dx = -R; dx <= R; dx++) {
          const yy = cy + dy;
          let xx = cx + dx;
          if (yy < 0 || yy >= H) continue;
          if (xx < 0 || xx >= W) {
            if (!sphere) continue;
            xx = (xx + W) % W;
          }
          if (dx * dx + dy * dy <= R * R) delta[yy * W + xx] = 1;
        }
    }
  }

  const biome = new Uint8Array(n).fill(255);
  const koppen = new Uint8Array(n).fill(255);
  const forest = new Uint8Array(n);
  const soil = new Uint8Array(n);
  const paint = new Uint8Array(n * nm);
  const T = water.threshold > 0 ? water.threshold : 1;
  const bShare = new Float64Array(BIOME_IDS.length);
  const kShare = new Float64Array(KOPPEN_IDS.length);
  let landW = 0;
  let forestW = 0;
  const fertCands: Array<{ i: number; score: number; kind: FertileKind }> = [];
  const counts = new Float64Array(BIOME_IDS.length);
  const eh = water.grid.h;
  for (let y = 0; y < H; y++) {
    const rw = sphere ? Math.max(0.02, cosT(c.lat[y] / 360)) : 1;
    const north = c.lat[y] >= 0;
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (!c.land[i] || water.lakeField[i] > 0) continue;
      const tJ = c.tJan[i];
      const tL = c.tJul[i];
      const pJ = c.pJan[i];
      const pL = c.pJul[i];
      const pAnn = (pJ + pL) * 6;
      const k0 = koppenOf(tJ, tL, pJ, pL, north);
      koppen[i] = k0;
      const wet = water.wetKind[i];
      const e = c.elevM[i];
      const iceV = c.ice[i];
      // four samples, nudged by the noise: the soft, patchy edges
      counts.fill(0);
      let fsum = 0;
      for (let s = 0; s < 4; s++) {
        const a = s === 0 ? 0 : nAt((s - 1) % 3, x, y);
        const b = s === 0 ? 0 : nAt(s % 3, x, y);
        const dt = 2.4 * a;
        const pk = 1 + 0.32 * b;
        const tj = tJ + dt;
        const tl = tL + dt;
        const k = s === 0 ? k0 : koppenOf(tj, tl, pJ * pk, pL * pk, north);
        const bi = biomeOf(k, tj, tl, pAnn * pk, e, wet, iceV);
        counts[bi] += 1;
        fsum += forestOf(bi, pAnn * pk);
      }
      let best = 0;
      for (let b = 1; b < counts.length; b++) if (counts[b] > counts[best]) best = b;
      // the unjittered sample breaks ties
      const b0 = biomeOf(k0, tJ, tL, pAnn, e, wet, iceV);
      if (counts[b0] === counts[best]) best = b0;
      biome[i] = best;
      const f = clamp01((fsum / 4) * (0.85 + 0.3 * nAt(2, x, y)));
      forest[i] = Math.round(f * 255);
      // paint weights
      for (let b = 0; b < counts.length; b++) {
        if (!counts[b]) continue;
        paint[MAT_OF_BIOME[b] * n + i] += Math.round((counts[b] / 4) * 255) as number;
      }
      // fix rounding so the planes sum to 255
      let sum = 0;
      let top = 0;
      for (let m = 0; m < nm; m++) {
        sum += paint[m * n + i];
        if (paint[m * n + i] > paint[top * n + i]) top = m;
      }
      if (sum !== 255) paint[top * n + i] = Math.max(0, Math.min(255, paint[top * n + i] + 255 - sum));

      // soil
      const info = BIOMES[BIOME_IDS[best]];
      let sl = info.soil;
      let kind: FertileKind | null = BIOME_IDS[best] === 'grassland' ? 'grassland' : null;
      let bonus = 0;
      const fl = water.flow[i] / T;
      if (fl > 0.25 && e < 500) {
        const b = Math.min(0.45, 0.18 + (0.27 * fl) / (fl + 2));
        if (b > bonus) {
          bonus = b;
          kind = 'floodplain';
        }
      }
      if (delta[i] && 0.5 > bonus) {
        bonus = 0.5;
        kind = 'delta';
      }
      if (volcanic[i] && pAnn > 400 && 0.3 > bonus) {
        bonus = 0.3;
        kind = 'volcanic';
      }
      sl += bonus;
      // steep ground loses its soil
      const xr = x + 1 < W ? i + 1 : sphere ? y * W : i;
      const yd = y + 1 < H ? i + W : i;
      const slopeM = (Math.abs(eh[xr] - eh[i]) + Math.abs(eh[yd] - eh[i])) * HEIGHT_UNIT_M;
      const stepKm = (sphere ? 20015 : 6371 * 3.5) / H;
      const grade = slopeM / Math.max(1, stepKm * 1000);
      sl -= Math.min(0.4, grade * 25);
      if (pAnn < 150) sl *= 0.5;
      sl = clamp01(sl);
      soil[i] = Math.round(sl * 255);
      if (!inp.lite && kind && sl > 0.7 && (i & 1) === 0) fertCands.push({ i, score: sl + 0.001 * nAt(0, x, y), kind });

      landW += rw;
      bShare[best] += rw;
      kShare[k0] += rw;
      if (f >= 0.35) forestW += rw;
    }
  }

  const biomeShare: Partial<Record<BiomeId, number>> = {};
  BIOME_IDS.forEach((id, k) => {
    if (bShare[k] > 0) biomeShare[id] = r1((bShare[k] / Math.max(1e-9, landW)) * 100);
  });
  const koppenShare: Partial<Record<KoppenId, number>> = {};
  KOPPEN_IDS.forEach((id, k) => {
    if (kShare[k] > 0) koppenShare[id] = r1((kShare[k] / Math.max(1e-9, landW)) * 100);
  });

  // fertile spots: the best, spread out, one kind at a time so a delta cannot crowd out the rest
  const fertile: FertileSpot[] = [];
  const pxX = canvas.width / W;
  const pxY = canvas.height / H;
  const gap = Math.max(4, Math.round(W / 24));
  const taken: number[] = [];
  fertCands.sort((a, b) => b.score - a.score || a.i - b.i);
  const perKind: Record<FertileKind, number> = { floodplain: 0, delta: 0, volcanic: 0, grassland: 0 };
  for (const f of fertCands) {
    if (fertile.length >= 16 || perKind[f.kind] >= 5) continue;
    const x = f.i % W;
    const y = (f.i / W) | 0;
    let ok = true;
    for (const j of taken) {
      let dx = Math.abs((j % W) - x);
      if (sphere) dx = Math.min(dx, W - dx);
      const dy = ((j / W) | 0) - y;
      if (dx * dx + dy * dy < gap * gap) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    taken.push(f.i);
    perKind[f.kind]++;
    fertile.push({ id: `fe${fertile.length}`, kind: f.kind, soil: Math.round((soil[f.i] / 255) * 100) / 100, x: r1((x + 0.5) * pxX), y: r1((y + 0.5) * pxY) });
  }

  return { w: W, h: H, biome, koppen, forest, soil, paint, biomeShare, koppenShare, fertile, forestPct: r1(landW ? (forestW / landW) * 100 : 0) };
}

