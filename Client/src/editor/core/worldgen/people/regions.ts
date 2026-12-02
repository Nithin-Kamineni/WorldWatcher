/** Plan 12 S6 (RR25, F15): kingdoms on natural borders, provinces inside them, and cultures spreading
 * over easy ground - each a multi-source Dijkstra over a cost grid. Pure. */
import { cellDist, flood, rnd } from './grid';
import { B_ALPINE, B_DESERT, B_ICE, B_MANGROVE, B_SWAMP, type SiteDraft, type Terrain } from './sites';
import type { PeopleSettings } from './types';

/** Border cost: ridges and rivers slow growth (when asked), the sea a lot (narrow straits less),
 * deserts and ice always. Infinity outside the area. */
export function borderCost(t: Terrain, s: PeopleSettings): Float32Array {
  const { g, input } = t;
  const c = new Float32Array(g.n);
  for (let i = 0; i < g.n; i++) {
    if (!t.allowed[i]) {
      c[i] = Infinity;
      continue;
    }
    const l = input.land[i];
    if (l === 0) {
      c[i] = t.seaToLand[i] <= 2 ? 6 : 45;
      continue;
    }
    if (l === 2) {
      c[i] = 4;
      continue;
    }
    // ice sheets and polar waste are nobody's: wild land
    if (input.biome[i] === B_ICE || input.tMean[i] < -8) {
      c[i] = Infinity;
      continue;
    }
    let v = 1 + 0.25 * rnd(i, 0xb0d, t.seed);
    if (s.followRidges) {
      const e = input.elevM[i];
      if (e > 600) v += (e - 600) / 350;
      v += Math.min(4, t.slope[i] / 40);
    }
    if (s.followRivers && input.river[i] > 0) v += input.river[i] / 45;
    const b = input.biome[i];
    if (b === B_DESERT) v += 2;
    else if (b === B_ICE) v += 5;
    else if (b === B_ALPINE) v += 2;
    else if (b === B_SWAMP || b === B_MANGROVE) v += 0.8;
    c[i] = v;
  }
  return c;
}

/** Culture spread cost: mountains and seas split peoples more than borders do. */
export function cultureCost(t: Terrain): Float32Array {
  const { g, input } = t;
  const c = new Float32Array(g.n);
  for (let i = 0; i < g.n; i++) {
    if (!t.allowed[i]) {
      c[i] = Infinity;
      continue;
    }
    const l = input.land[i];
    if (l === 0) {
      c[i] = t.seaToLand[i] <= 2 ? 12 : 60;
      continue;
    }
    if (l === 2) {
      c[i] = 3;
      continue;
    }
    let v = 1;
    const e = input.elevM[i];
    if (e > 900) v += (e - 900) / 200;
    v += Math.min(5, t.slope[i] / 30);
    const b = input.biome[i];
    if (b === B_DESERT) v += 1.5;
    else if (b === B_ICE) v += 3;
    c[i] = v;
  }
  return c;
}

export interface Regions {
  /** Kingdom per cell over everything the growth reached (sea included), -1 = none. */
  owner: Int32Array;
  /** Kingdom per LAND / lake cell, -1 = wild or none. */
  kingdom: Int32Array;
  /** Province (global index) per land / lake cell, -1. */
  province: Int32Array;
  /** Province global index -> [kingdom, local index]. */
  provinceOf: Array<[number, number]>;
  /** Province seed cells (global index order). */
  provinceSeeds: number[];
  /** Culture per land / lake cell, -1. */
  culture: Int32Array;
  cultureSeeds: number[];
}

export function growRegions(t: Terrain, s: PeopleSettings, capitals: SiteDraft[], sites: SiteDraft[]): Regions {
  const { g, input } = t;
  const n = g.n;
  const N = capitals.length;
  const kingdom = new Int32Array(n).fill(-1);
  let owner: Int32Array = new Int32Array(n).fill(-1);
  const bc = borderCost(t, s);
  if (N > 0) {
    let sum = 0;
    let cnt = 0;
    for (let i = 0; i < n; i++)
      if (t.isLand[i]) {
        sum += bc[i];
        cnt++;
      }
    const mean = cnt ? sum / cnt : 1;
    const reach = 2.0 * Math.sqrt(t.landCells / N) * mean;
    const f = flood(g, capitals.map((c, k) => ({ cell: c.cell, label: k })), bc, reach);
    owner = f.label;
    for (let i = 0; i < n; i++) if (input.land[i] !== 0 && t.allowed[i]) kingdom[i] = owner[i];
  }

  // provinces: capital + cities + best-spaced towns, ~settings.provinces per kingdom by area
  const province = new Int32Array(n).fill(-1);
  const provinceOf: Array<[number, number]> = [];
  const provinceSeeds: number[] = [];
  if (N > 0 && s.provinces > 0) {
    const kCells = new Array<number[]>(N);
    for (let k = 0; k < N; k++) kCells[k] = [];
    for (let i = 0; i < n; i++) if (kingdom[i] >= 0 && input.land[i] === 1) kCells[kingdom[i]].push(i);
    const meanCells = kCells.reduce((a, b) => a + b.length, 0) / N;
    for (let k = 0; k < N; k++) {
      const cells = kCells[k];
      if (!cells.length) continue;
      const P = Math.max(1, Math.min(12, Math.floor(cells.length / 4) || 1, Math.round(s.provinces * Math.sqrt(cells.length / Math.max(1, meanCells)))));
      const dmin = 0.5 * Math.sqrt(cells.length / P);
      const chosen: number[] = [capitals[k].cell];
      const pref = sites.filter((x) => x.tier !== 'capital' && kingdom[x.cell] === k);
      for (const x of pref) {
        if (chosen.length >= P) break;
        let ok = true;
        for (const c of chosen)
          if (cellDist(g, c, x.cell) < dmin) {
            ok = false;
            break;
          }
        if (ok) chosen.push(x.cell);
      }
      if (chosen.length < P) {
        const md = new Float32Array(cells.length).fill(Infinity);
        for (const c of chosen) for (let a = 0; a < cells.length; a++) md[a] = Math.min(md[a], cellDist(g, c, cells[a]));
        while (chosen.length < P) {
          let best = -1;
          let bv = 0;
          for (let a = 0; a < cells.length; a++) {
            const v = md[a] * (0.5 + t.hab[cells[a]]);
            if (v > bv) {
              bv = v;
              best = a;
            }
          }
          if (best < 0 || md[best] < 1.5) break;
          const c = cells[best];
          chosen.push(c);
          for (let a = 0; a < cells.length; a++) md[a] = Math.min(md[a], cellDist(g, c, cells[a]));
        }
      }
      chosen.forEach((c, j) => {
        provinceOf.push([k, j]);
        provinceSeeds.push(c);
      });
    }
    const kOfLabel = provinceOf.map((p) => p[0]);
    const f = flood(
      g,
      provinceSeeds.map((c, L) => ({ cell: c, label: L })),
      bc,
      Infinity,
      (cell, L) => owner[cell] === kOfLabel[L],
    );
    for (let i = 0; i < n; i++) if (kingdom[i] >= 0) province[i] = f.label[i];
  }

  // cultures: homelands spaced and weighted by habitability, grown over easy ground
  const culture = new Int32Array(n).fill(-1);
  const cultureSeeds: number[] = [];
  const C = Math.max(1, Math.min(s.cultures, t.landCells));
  if (t.landCells > 0) {
    const cand: number[] = [];
    for (let i = 0; i < n; i++) if (t.isLand[i]) cand.push(i);
    cand.sort((a, b) => t.hab[b] - t.hab[a] || a - b);
    const top = cand.slice(0, Math.max(C, Math.min(cand.length, 5000, Math.max(200, Math.round(cand.length * 0.4)))));
    const dT = Math.sqrt(t.landCells / C) * 0.9;
    const md = new Float32Array(top.length).fill(Infinity);
    for (let k = 0; k < C; k++) {
      let best = -1;
      let bv = -Infinity;
      for (let a = 0; a < top.length; a++) {
        const sp = md[a] === Infinity ? 1 : Math.min(1, md[a] / dT);
        const v = (t.hab[top[a]] + 0.1 * rnd(top[a], 0xc017, t.seed)) * sp * sp;
        if (v > bv) {
          bv = v;
          best = a;
        }
      }
      if (best < 0 || md[best] === 0) break;
      const c = top[best];
      cultureSeeds.push(c);
      for (let a = 0; a < top.length; a++) md[a] = Math.min(md[a], cellDist(g, c, top[a]));
    }
    const f = flood(
      g,
      cultureSeeds.map((c, L) => ({ cell: c, label: L })),
      cultureCost(t),
    );
    for (let i = 0; i < n; i++) if (input.land[i] !== 0 && t.allowed[i]) culture[i] = f.label[i];
  }

  return { owner, kingdom, province, provinceOf, provinceSeeds, culture, cultureSeeds };
}
