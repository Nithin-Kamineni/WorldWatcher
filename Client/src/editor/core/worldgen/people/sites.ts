/** Plan 12 S6 (RR21, RR22): where people live - per-cell terrain facts, habitability, and the
 * settlement hierarchy (capitals first, then cities, towns, villages by greedy pick with a minimum
 * spacing per tier), each with the reason it is there. Pure. */
import { BIOME_IDS } from '../biomes';
import { cellArea, cellDist, clamp01, type Grid, nb, PointIndex, rnd } from './grid';
import type { PeopleInput, PeopleSettings, SettlementTier, SiteReason } from './types';

const BI = (id: (typeof BIOME_IDS)[number]): number => BIOME_IDS.indexOf(id);
export const B_ICE = BI('ice');
export const B_TUNDRA = BI('tundra');
export const B_ALPINE = BI('alpine');
export const B_DESERT = BI('desert');
export const B_SWAMP = BI('swamp');
export const B_MANGROVE = BI('mangrove');

/** Farming value per biome (BIOME_IDS order). */
const FERT = [0, 0.1, 0.05, 0.35, 0.75, 0.95, 0.5, 0.08, 0.6, 0.45, 0.3, 0.3];

export interface Terrain {
  input: PeopleInput;
  g: Grid;
  seed: number;
  /** Inside the optional area polygon. */
  allowed: Uint8Array;
  /** land === 1 and allowed. */
  isLand: Uint8Array;
  /** m per km, steepest of the four neighbours. */
  slope: Float32Array;
  /** Land with a sea cell 4-adjacent. */
  coast: Uint8Array;
  /** Sea cells in the 7x7 box (0..48). */
  seaNear: Uint8Array;
  /** 0..1 natural harbour (coast cells only). */
  harbour: Float32Array;
  /** Cells to the nearest river / lake (4-steps, capped 255). */
  freshDist: Uint8Array;
  /** Cells from sea cells to land (sea only, capped 255; 0 on land). */
  seaToLand: Uint8Array;
  /** River cells where three or more branches meet. */
  junction: Uint8Array;
  /** Land component (8-connected, wrapping), -1 elsewhere; sizes. */
  comp: Int32Array;
  compSize: number[];
  hab: Float32Array;
  landCells: number;
  /** km² (canvas px² without km). */
  landArea: number;
  rowArea: Float32Array;
}

function pointInPoly(poly: number[], x: number, y: number): boolean {
  let inside = false;
  const n = poly.length >> 1;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = poly[2 * i];
    const yi = poly[2 * i + 1];
    const xj = poly[2 * j];
    const yj = poly[2 * j + 1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Multi-source 4-neighbour BFS distance from cells where `src`, over cells where `pass`, capped. */
function bfs(g: Grid, src: (i: number) => boolean, pass: (i: number) => boolean, cap: number): Uint8Array {
  const out = new Uint8Array(g.n).fill(255);
  const q = new Int32Array(g.n);
  let qh = 0;
  let qt = 0;
  for (let i = 0; i < g.n; i++)
    if (src(i)) {
      out[i] = 0;
      q[qt++] = i;
    }
  while (qh < qt) {
    const i = q[qh++];
    const d = out[i];
    if (d >= cap) continue;
    for (let k = 0; k < 4; k++) {
      const j = nb(g, i, k);
      if (j < 0 || out[j] !== 255 || !pass(j)) continue;
      out[j] = d + 1;
      q[qt++] = j;
    }
  }
  return out;
}

export function buildTerrain(input: PeopleInput, g: Grid, seed: number): Terrain {
  const { w, h, n } = g;
  const land = input.land;
  const elev = input.elevM;
  const allowed = new Uint8Array(n).fill(1);
  const area = input.area;
  if (area && area.length >= 6) {
    let x0 = Infinity;
    let x1 = -Infinity;
    let y0 = Infinity;
    let y1 = -Infinity;
    for (let k = 0; k + 1 < area.length; k += 2) {
      x0 = Math.min(x0, area[k]);
      x1 = Math.max(x1, area[k]);
      y0 = Math.min(y0, area[k + 1]);
      y1 = Math.max(y1, area[k + 1]);
    }
    for (let y = 0; y < h; y++) {
      const py = (y + 0.5) * g.sy;
      for (let x = 0; x < w; x++) {
        const px = (x + 0.5) * g.sx;
        allowed[y * w + x] = px >= x0 && px <= x1 && py >= y0 && py <= y1 && pointInPoly(area, px, py) ? 1 : 0;
      }
    }
  }
  const isLand = new Uint8Array(n);
  let landCells = 0;
  let landArea = 0;
  const rowArea = new Float32Array(h);
  for (let y = 0; y < h; y++) {
    rowArea[y] = cellArea(g, input, y);
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (land[i] === 1 && allowed[i]) {
        isLand[i] = 1;
        landCells++;
        landArea += rowArea[y];
      }
    }
  }

  const slope = new Float32Array(n);
  const coast = new Uint8Array(n);
  for (let y = 0; y < h; y++) {
    const kx = g.cellKm * g.cosLat[y];
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (land[i] !== 1) continue;
      let s = 0;
      for (let d = 0; d < 4; d++) {
        const j = nb(g, i, d);
        if (j < 0) continue;
        if (land[j] === 0) coast[i] = 1;
        const dz = Math.abs(elev[i] - (land[j] === 0 ? 0 : elev[j])) / (d === 0 || d === 2 ? kx : g.cellKm);
        if (dz > s) s = dz;
      }
      slope[i] = s;
    }
  }

  const seaNear = new Uint8Array(n);
  const harbour = new Float32Array(n);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!coast[i]) continue;
      let c = 0;
      for (let dy = -3; dy <= 3; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -3; dx <= 3; dx++) {
          let xx = x + dx;
          if (xx < 0 || xx >= w) {
            if (!g.wrapX) continue;
            xx = (xx + w) % w;
          }
          if (land[yy * w + xx] === 0) c++;
        }
      }
      seaNear[i] = c;
      // sheltered: water on several sides but not open sea all round (a bay, an estuary)
      harbour[i] = clamp01(1 - Math.abs(c - 18) / 18) * (c >= 6 ? 1 : 0.3);
    }
  }

  const freshDist = bfs(g, (i) => input.river[i] > 0 || land[i] === 2, (i) => land[i] !== 0, 8);
  const seaToLand = bfs(g, (i) => land[i] !== 0, (i) => land[i] === 0, 8);

  // confluences: a river cell whose ring of eight has three or more separate runs of river
  const junction = new Uint8Array(n);
  const RING = [0, 4, 1, 5, 2, 6, 3, 7]; // E SE S SW W NW N NE (DX8/DY8 order index)
  for (let i = 0; i < n; i++) {
    if (!input.river[i] || land[i] !== 1) continue;
    let runs = 0;
    const j7 = nb(g, i, RING[7]);
    let last = j7 >= 0 && input.river[j7] > 0;
    for (let k = 0; k < 8; k++) {
      const j = nb(g, i, RING[k]);
      const on = j >= 0 && input.river[j] > 0;
      if (on && !last) runs++;
      last = on;
    }
    if (runs >= 3) junction[i] = 1;
  }

  // land components (8-connected, wrapping)
  const comp = new Int32Array(n).fill(-1);
  const compSize: number[] = [];
  const q = new Int32Array(n);
  for (let s = 0; s < n; s++) {
    if (!isLand[s] || comp[s] >= 0) continue;
    const id = compSize.length;
    let qh = 0;
    let qt = 0;
    q[qt++] = s;
    comp[s] = id;
    while (qh < qt) {
      const i = q[qh++];
      for (let d = 0; d < 8; d++) {
        const j = nb(g, i, d);
        if (j < 0 || !isLand[j] || comp[j] >= 0) continue;
        comp[j] = id;
        q[qt++] = j;
      }
    }
    compSize.push(qt);
  }

  const hab = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (!isLand[i]) continue;
    const b = input.biome[i];
    const fert = (b < FERT.length ? FERT[b] : 0.5) * 0.6 + (input.soil[i] / 255) * 0.4;
    const fd = freshDist[i];
    let water = fd === 0 ? 1 : fd <= 1 ? 0.85 : fd <= 2 ? 0.6 : fd <= 4 ? 0.3 : 0.1;
    if (coast[i]) water = Math.max(water, 0.7);
    const flat = 1 - clamp01(slope[i] / 60);
    const temp = 1 - clamp01(Math.abs(input.tMean[i] - 15) / 22);
    const e = input.elevM[i];
    const alt = e > 2500 ? 0.2 : e > 1500 ? 0.6 : 1;
    let v = (0.3 * fert + 0.3 * water + 0.15 * flat + 0.25 * temp + 0.15 * harbour[i]) * alt;
    if (b === B_ICE) v *= 0.05;
    else if (b === B_DESERT) v *= water >= 0.6 ? 0.9 : 0.25;
    else if (b === B_TUNDRA) v *= 0.5;
    v += 0.04 * (rnd(i, 0x4ab, seed) - 0.5);
    hab[i] = clamp01(v);
  }

  return { input, g, seed, allowed, isLand, slope, coast, seaNear, harbour, freshDist, seaToLand, junction, comp, compSize, hab, landCells, landArea, rowArea };
}

// ------------------------------------------------------------------------------ site facts

/** A saddle in high ground: higher both ways along one axis, lower both ways across it. */
export function isPass(t: Terrain, i: number): boolean {
  const e = t.input.elevM[i];
  if (e < 700) return false;
  const g = t.g;
  const at = (d: number): number => {
    const a = nb(g, i, d);
    const b = a >= 0 ? nb(g, a, d) : -1;
    return b >= 0 && t.input.land[b] === 1 ? t.input.elevM[b] : 0;
  };
  for (const [p, q] of [
    [0, 1],
    [4, 5],
  ]) {
    const along = Math.min(at(p), at(p + 2));
    const across = Math.max(at(q), at(q + 2));
    if (along > e + 150 && across < e - 100) return true;
    if (across > e + 150 && along < e - 100) return true;
  }
  return false;
}

function nearDeposit(t: Terrain, i: number, r: number): boolean {
  const g = t.g;
  for (const d of t.input.deposits) {
    const x = Math.floor(d.x / g.sx);
    const y = Math.floor(d.y / g.sy);
    if (y < 0 || y >= g.h) continue;
    if (cellDist(g, i, y * g.w + ((x % g.w) + g.w) % g.w) <= r) return true;
  }
  return false;
}

function localTop(t: Terrain, i: number): boolean {
  const e = t.input.elevM[i];
  for (let d = 0; d < 8; d++) {
    const j = nb(t.g, i, d);
    if (j >= 0 && t.input.elevM[j] > e) return false;
  }
  return true;
}

/** RR22: why a settlement is at cell i (crossroads is filled in after the roads). */
export function siteReason(t: Terrain, i: number): SiteReason {
  const inp = t.input;
  const g = t.g;
  let riverNear = 0;
  let lakeNear = false;
  for (let d = 0; d < 8; d++) {
    const j = nb(g, i, d);
    if (j < 0) continue;
    if (inp.river[j] > riverNear) riverNear = inp.river[j];
    if (inp.land[j] === 2) lakeNear = true;
  }
  const river = Math.max(inp.river[i], riverNear);
  if (t.coast[i] && river > 0) return 'river-mouth';
  if (t.coast[i] && t.harbour[i] > 0.45) return 'harbour';
  let junc = t.junction[i] === 1;
  for (let d = 0; d < 8 && !junc; d++) {
    const j = nb(g, i, d);
    if (j >= 0 && t.junction[j]) junc = true;
  }
  if (junc) return 'confluence';
  if (inp.biome[i] === B_DESERT && t.freshDist[i] <= 2) return 'oasis';
  if (isPass(t, i)) return 'pass';
  if (nearDeposit(t, i, 2)) return 'mine';
  if (lakeNear) return 'lake';
  if (river > 0 && river < 120) return 'ford';
  const hr = rnd(i, 0x401, t.seed);
  if (hr < 0.04 && (lakeNear || inp.elevM[i] > 1200 || t.freshDist[i] === 0)) return 'holy';
  if (inp.elevM[i] > 300 && localTop(t, i)) return 'hill';
  return 'farmland';
}

// ------------------------------------------------------------------------------ hierarchy

export interface SiteDraft {
  cell: number;
  tier: SettlementTier;
  reason: SiteReason;
  score: number;
  port: boolean;
  population: number;
}

/** The tiers a map this wide can show. */
export function tiersForWidth(widthKm: number): SettlementTier[] {
  if (widthKm > 8000) return ['capital', 'city'];
  if (widthKm > 1500) return ['capital', 'city', 'town'];
  return ['capital', 'city', 'town', 'village'];
}

const SPACING_KM: Record<SettlementTier, number> = { capital: 0, city: 150, town: 55, village: 22 };
const MIN_CELLS: Record<SettlementTier, number> = { capital: 0, city: 6, town: 3.5, village: 2 };
const QUANTILE: Record<SettlementTier, number> = { capital: 0.3, city: 0.12, town: 0.3, village: 0.6 };
const BASE_POP: Record<SettlementTier, number> = { capital: 60000, city: 20000, town: 4000, village: 350 };
export const MAX_SETTLEMENTS = 600;

/** Capitals (one per kingdom), then the lower tiers. Returns drafts in rank order. */
export function pickSites(t: Terrain, s: PeopleSettings, kingdoms: number): SiteDraft[] {
  const g = t.g;
  const order: number[] = [];
  for (let i = 0; i < g.n; i++) if (t.isLand[i]) order.push(i);
  order.sort((a, b) => t.hab[b] - t.hab[a] || a - b);
  if (!order.length) return [];
  const idx = new PointIndex(g, 8);
  const out: SiteDraft[] = [];
  const add = (cell: number, tier: SettlementTier): void => {
    idx.add(cell);
    const score = t.hab[cell];
    const reason = siteReason(t, cell);
    const port = t.coast[cell] === 1 && (t.harbour[cell] > 0.25 || reason === 'river-mouth');
    const pop = BASE_POP[tier] * (0.6 + score) * (1 + 0.5 * rnd(cell, 0x909, t.seed));
    out.push({ cell, tier, reason, score, port, population: Math.max(10, Math.round(pop / 10) * 10) });
  };

  // capitals: best score, spaced far apart, on a landmass big enough to hold a kingdom
  const N = Math.min(kingdoms, order.length);
  if (N > 0) {
    const share = t.landCells / N;
    const dT = Math.sqrt(share) * 0.8;
    const cand = order.slice(0, Math.max(N, Math.min(order.length, Math.max(400, Math.round(order.length * QUANTILE.capital)), 6000)));
    const minD = new Float32Array(cand.length).fill(Infinity);
    const taken = new Uint8Array(cand.length);
    for (let k = 0; k < N; k++) {
      let best = -1;
      let bv = -Infinity;
      for (let c = 0; c < cand.length; c++) {
        if (taken[c]) continue;
        const cell = cand[c];
        const compF = Math.min(1, t.compSize[t.comp[cell]] / Math.max(1, share * 0.35));
        const sp = minD[c] === Infinity ? 1 : Math.min(1, minD[c] / dT);
        // a seat of power is as often inland (central, defensible) as on the best harbour
        const v = t.hab[cell] * (0.4 + 0.6 * compF) * sp * sp * (t.coast[cell] ? 0.78 + 0.3 * t.harbour[cell] : 1);
        if (v > bv) {
          bv = v;
          best = c;
        }
      }
      if (best < 0) break;
      taken[best] = 1;
      const cell = cand[best];
      add(cell, 'capital');
      for (let c = 0; c < cand.length; c++) if (!taken[c]) minD[c] = Math.min(minD[c], cellDist(g, cell, cand[c]));
    }
  }

  if (s.settlements <= 0) return out;
  const f = Math.sqrt(s.settlements);
  const caps: Record<SettlementTier, number> = {
    capital: 0,
    city: Math.max(2, Math.round(Math.max(1, kingdoms) * 4 * s.settlements)),
    town: Math.round(160 * s.settlements),
    village: Math.round(400 * s.settlements),
  };
  for (const tier of tiersForWidth(g.widthKm)) {
    if (tier === 'capital') continue;
    const spacing = Math.max(MIN_CELLS[tier], SPACING_KM[tier] / g.cellKm) / f;
    const lim = Math.max(1, Math.round(order.length * Math.min(0.9, QUANTILE[tier] * f)));
    let n = 0;
    for (let k = 0; k < lim && n < caps[tier] && out.length < MAX_SETTLEMENTS; k++) {
      const cell = order[k];
      if (idx.nearest(cell, spacing) !== Infinity) continue;
      add(cell, tier);
      n++;
    }
  }
  return out;
}
