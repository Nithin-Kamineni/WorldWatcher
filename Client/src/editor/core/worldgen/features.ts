/** Plan 12 S2 (RR2, RR4): volcanoes, rock types and ores, from the plates. Pure and seeded.
 *
 * Volcanoes have causes: arc volcanoes stand along subduction coasts and island arcs, hotspot
 * chains age away from their hotspot (youngest active, then dormant, then extinct, then sunk -
 * atolls in warm seas), rifts get fissures. Rock follows the same history (volcanic on arcs and
 * hotspots, metamorphic in collision belts and old sutures, granite on the old shields, limestone
 * on warm low coasts, sedimentary in the lowland basins, basalt on the ocean floor), and ores sit
 * where real geology puts them: copper / gold / silver in the arcs, iron and coal in old basins,
 * salt in dry interior basins, gems in the shields, and - rarely, deep, at old rifts - mithril and
 * adamantine. RR20 (S7) reads the deposits for each town's main export. */
import { pointToImage, type Mesh } from './mesh';
import { BOUNDARY_TYPES, hotspotAt, rnd, sutureAt, type CellFields, type CrustSample, type TectonicModel } from './tectonics';
import type { HeightGrid } from './raster';

import { ORES, ROCK_TYPES } from './featureLists';

export { ORES, ROCK_TYPES };
export type RockType = (typeof ROCK_TYPES)[number];

export type Ore = (typeof ORES)[number];

export type VolcanoKind = 'stratovolcano' | 'shield' | 'caldera' | 'fissure' | 'atoll';
export type VolcanoSetting = 'arc' | 'island-arc' | 'hotspot' | 'rift';
export type Activity = 'active' | 'dormant' | 'extinct';

export interface Volcano {
  id: string;
  /** Image px on the map. */
  x: number;
  y: number;
  /** Globe maps: degrees. */
  lon?: number;
  lat?: number;
  kind: VolcanoKind;
  setting: VolcanoSetting;
  activity: Activity;
  /** Hot springs nearby. */
  hotSprings: boolean;
  /** Hotspot chains: 0 = the youngest. */
  age?: number;
}

export interface Deposit {
  id: string;
  x: number;
  y: number;
  ore: Ore;
  /** 1 (minor) .. 3 (rich). */
  richness: number;
  rock: RockType;
  /** Deep veins (mithril, adamantine). */
  deep?: boolean;
}

export interface FeatureResult {
  /** ROCK_TYPES index per cell. */
  rock: Uint8Array;
  /** Share of LAND cells per rock type. */
  rockShare: Record<RockType, number>;
  volcanoes: Volcano[];
  deposits: Deposit[];
}

const B = (name: (typeof BOUNDARY_TYPES)[number]) => BOUNDARY_TYPES.indexOf(name);
const ARC_CONT = B('arc-cont');
const ARC_OCEAN = B('arc-ocean');
const COLLISION = B('collision');
const RIFT = B('rift');

/** Bilinear height of the grid at a mesh point (globe: through lon / lat). */
export function sampleGrid(g: HeightGrid, m: TectonicModel, x: number, y: number, z: number): number {
  let u: number;
  let v: number;
  if (m.domain.projection === 'sphere') {
    u = (Math.atan2(y, x) / (2 * Math.PI) + 0.5) * g.width - 0.5;
    v = (0.5 - Math.asin(Math.max(-1, Math.min(1, z))) / Math.PI) * g.height - 0.5;
  } else {
    u = (x / m.domain.width) * g.width - 0.5;
    v = (y / m.domain.height) * g.height - 0.5;
  }
  const wrap = m.domain.projection === 'sphere';
  v = Math.min(g.height - 1, Math.max(0, v));
  if (wrap) u = ((u % g.width) + g.width) % g.width;
  else u = Math.min(g.width - 1, Math.max(0, u));
  const x0 = Math.floor(u);
  const y0 = Math.floor(v);
  const x1 = wrap ? (x0 + 1) % g.width : Math.min(g.width - 1, x0 + 1);
  const y1 = Math.min(g.height - 1, y0 + 1);
  const fx = u - x0;
  const fy = v - y0;
  const a = g.h[y0 * g.width + x0];
  const b = g.h[y0 * g.width + x1];
  const c = g.h[y1 * g.width + x0];
  const d = g.h[y1 * g.width + x1];
  return a + (b - a) * fx + (c - a + (a - b + d - c) * fx) * fy;
}

const activityOf = (r: number, volcanism: number): Activity => (r < 0.1 + 0.3 * volcanism ? 'active' : r < 0.5 ? 'dormant' : 'extinct');

export interface FeatureCanvas {
  width: number;
  height: number;
}

export function featureStage(m: TectonicModel, mesh: Mesh, cells: CellFields, grid: HeightGrid, sea: number, canvas: FeatureCanvas): FeatureResult {
  const n = mesh.n;
  const xyz = mesh.xyz;
  const seed = m.settings.seed;
  const sphere = m.domain.projection === 'sphere';
  const vol = m.settings.volcanism;
  const height = new Float32Array(n);
  for (let i = 0; i < n; i++) height[i] = sampleGrid(grid, m, xyz[i * 3], xyz[i * 3 + 1], xyz[i * 3 + 2]) - sea;
  // ---- rock
  const rock = new Uint8Array(n);
  const counts = new Float64Array(ROCK_TYPES.length);
  let landCells = 0;
  const cs: CrustSample = { sd: 0, frac: 0, cont: 0 };
  for (let i = 0; i < n; i++) {
    const x = xyz[i * 3];
    const y = xyz[i * 3 + 1];
    const z = xyz[i * 3 + 2];
    const bt = cells.btype[i];
    const bd = cells.bdist[i];
    const above = height[i] > 0;
    let r: RockType;
    if (cells.sd[i] <= 0) r = above ? 'volcanic' : 'basalt';
    else if ((bt === ARC_CONT && bd < 0.05) || (bt === ARC_OCEAN && bd < 0.04) || (bt === RIFT && bd < 0.025) || hotspotAt(m, x, y, z) > 0.04) r = 'volcanic';
    else {
      cs.sd = cells.sd[i];
      cs.frac = cells.frac[i];
      cs.cont = nearestContinent(m, x, y, z);
      if ((bt === COLLISION && bd < 0.12) || sutureAt(m, cs, x, y, z) > 0.04) r = 'metamorphic';
      else if (cells.frac[i] > 0.36) r = 'granite';
      else if (above && height[i] < 0.06 && cells.sd[i] < 0.12 && (!sphere || (z < 0.64 && z > -0.64)) && rnd(i, 199, seed) < 0.7) r = 'limestone';
      else r = 'sedimentary';
    }
    const ri = ROCK_TYPES.indexOf(r);
    rock[i] = ri;
    if (above) {
      counts[ri]++;
      landCells++;
    }
  }
  const rockShare = {} as Record<RockType, number>;
  ROCK_TYPES.forEach((t, i) => (rockShare[t] = landCells ? Math.round((counts[i] / landCells) * 1000) / 1000 : 0));

  // ---- volcanoes
  const volcanoes: Volcano[] = [];
  const at = (x: number, y: number, z: number) => pointToImage(m.domain, x, y, z, canvas.width, canvas.height);
  m.hotspots.forEach((hs, hi) => {
    for (let k = 0; k < hs.count; k++) {
      const x = hs.mounts[k * 5];
      const y = hs.mounts[k * 5 + 1];
      const z = hs.mounts[k * 5 + 2];
      const top = sampleGrid(grid, m, x, y, z) - sea;
      const pos = at(x, y, z);
      if (top > 0) {
        const activity: Activity = k === 0 ? (vol >= 0.3 ? 'active' : 'dormant') : k === 1 ? 'dormant' : 'extinct';
        volcanoes.push({ id: `h${hi}.${k}`, ...pos, kind: hs.continental ? 'caldera' : 'shield', setting: 'hotspot', activity, hotSprings: activity !== 'extinct' || hs.continental, age: k });
      } else if (!hs.continental && k >= 2 && top > -0.1 && (!sphere || (z < 0.5 && z > -0.5))) {
        volcanoes.push({ id: `h${hi}.${k}`, ...pos, kind: 'atoll', setting: 'hotspot', activity: 'extinct', hotSprings: false, age: k });
      }
    }
  });
  const scale = 200000 / n;
  const arcCap = Math.round(vol * (sphere ? 70 : 24));
  const riftCap = Math.round(vol * (sphere ? 8 : 3));
  const placed: number[] = [];
  const spaced = (i: number, min: number) => {
    for (const j of placed) {
      const dx = xyz[i * 3] - xyz[j * 3];
      const dy = xyz[i * 3 + 1] - xyz[j * 3 + 1];
      const dz = xyz[i * 3 + 2] - xyz[j * 3 + 2];
      if (dx * dx + dy * dy + dz * dz < min * min) return false;
    }
    return true;
  };
  if (vol > 0) {
    const arc: Array<[number, number]> = [];
    const rift: Array<[number, number]> = [];
    for (let i = 0; i < n; i++) {
      if (height[i] <= 0.01) continue;
      const bt = cells.btype[i];
      const bd = cells.bdist[i];
      if ((bt === ARC_CONT && bd > 0.015 && bd < 0.06) || (bt === ARC_OCEAN && bd < 0.05)) arc.push([rnd(i, 211, seed), i]);
      else if (bt === RIFT && bd < 0.035) rift.push([rnd(i, 223, seed), i]);
    }
    arc.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    rift.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    let a = 0;
    for (const [, i] of arc) {
      if (a >= arcCap) break;
      if (!spaced(i, 0.05)) continue;
      placed.push(i);
      a++;
      const r = rnd(i, 227, seed);
      const kind: VolcanoKind = r < 0.14 ? 'caldera' : 'stratovolcano';
      const activity = activityOf(rnd(i, 229, seed), vol);
      volcanoes.push({ id: `a${i}`, ...at(xyz[i * 3], xyz[i * 3 + 1], xyz[i * 3 + 2]), kind, setting: cells.btype[i] === ARC_OCEAN ? 'island-arc' : 'arc', activity, hotSprings: activity !== 'extinct' || kind === 'caldera' || rnd(i, 233, seed) < 0.2 });
    }
    let f = 0;
    for (const [, i] of rift) {
      if (f >= riftCap) break;
      if (!spaced(i, 0.06)) continue;
      placed.push(i);
      f++;
      const activity = activityOf(rnd(i, 239, seed), vol);
      volcanoes.push({ id: `r${i}`, ...at(xyz[i * 3], xyz[i * 3 + 1], xyz[i * 3 + 2]), kind: rnd(i, 241, seed) < 0.5 ? 'fissure' : 'shield', setting: 'rift', activity, hotSprings: true });
    }
  }

  // ---- ores
  const deposits: Deposit[] = [];
  const pick = <T,>(r: number, opts: Array<[T, number]>): T => {
    let acc = 0;
    for (const [v, w] of opts) {
      acc += w;
      if (r < acc) return v;
    }
    return opts[opts.length - 1][0];
  };
  const deep: Array<[number, number]> = [];
  for (let i = 0; i < n; i++) {
    const hgt = height[i];
    if (hgt <= 0.005) continue;
    const rk = ROCK_TYPES[rock[i]];
    const bt = cells.btype[i];
    const roll = rnd(i, 251, seed);
    const kind = rnd(i, 257, seed);
    let ore: Ore | null = null;
    if ((bt === ARC_CONT || bt === ARC_OCEAN) && rk === 'volcanic') {
      if (roll < scale / 350) ore = pick(kind, [['copper', 0.5], ['gold', 0.3], ['silver', 0.2]]);
    } else if (rk === 'sedimentary' && cells.frac[i] > 0.2 && hgt < 0.06) {
      if (roll < scale / 500) ore = pick(kind, [['iron', 0.5], ['coal', 0.5]]);
      else if (cells.frac[i] > 0.45 && roll < scale / 500 + scale / 1400) ore = 'salt';
    } else if (rk === 'limestone' && cells.frac[i] > 0.4 && hgt < 0.05) {
      if (roll < scale / 1400) ore = 'salt';
    } else if (rk === 'granite') {
      if (roll < scale / 700) ore = pick(kind, [['gems', 0.55], ['gold', 0.45]]);
    } else if (rk === 'metamorphic') {
      if (roll < scale / 600) ore = pick(kind, [['tin', 0.5], ['silver', 0.3], ['gems', 0.2]]);
    }
    if ((bt === RIFT && cells.bdist[i] < 0.05 && cells.sd[i] > 0) || (rk === 'metamorphic' && cells.frac[i] > 0.3)) deep.push([rnd(i, 263, seed), i]);
    if (!ore) continue;
    const rich = rnd(i, 269, seed);
    const precious = ore === 'gold' || ore === 'gems' || ore === 'silver';
    deposits.push({ id: `o${i}`, ...xy(at(xyz[i * 3], xyz[i * 3 + 1], xyz[i * 3 + 2])), ore, richness: rich < (precious ? 0.6 : 0.45) ? 1 : rich < 0.9 ? 2 : 3, rock: rk });
  }
  // The legendary metals: a couple per world, at the oldest rifts and deepest belts.
  deep.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const legendary: Ore[] = sphere ? ['mithril', 'mithril', 'adamantine'] : ['mithril', 'adamantine'];
  const used: number[] = [];
  for (const [, i] of deep) {
    if (!legendary.length) break;
    let far = true;
    for (const j of used) {
      const dx = xyz[i * 3] - xyz[j * 3];
      const dy = xyz[i * 3 + 1] - xyz[j * 3 + 1];
      const dz = xyz[i * 3 + 2] - xyz[j * 3 + 2];
      if (dx * dx + dy * dy + dz * dz < 0.25 * 0.25) far = false;
    }
    if (!far) continue;
    used.push(i);
    const ore = legendary.shift()!;
    deposits.push({ id: `o${i}`, ...xy(at(xyz[i * 3], xyz[i * 3 + 1], xyz[i * 3 + 2])), ore, richness: 1, rock: ROCK_TYPES[rock[i]], deep: true });
  }
  const capped = deposits.length > 260 ? deposits.filter((d) => d.deep).concat(deposits.filter((d) => !d.deep).slice(0, 260 - deposits.filter((d) => d.deep).length)) : deposits;
  return { rock, rockShare, volcanoes, deposits: capped };
}

const xy = (p: { x: number; y: number }) => ({ x: p.x, y: p.y });

function nearestContinent(m: TectonicModel, x: number, y: number, z: number): number {
  let best = 0;
  let bd = -Infinity;
  for (let i = 0; i < m.continents.length; i++) {
    const c = m.continents[i];
    const dx = x - c.cx;
    const dy = y - c.cy;
    const dz = z - c.cz;
    const v = c.r - Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (v > bd) {
      bd = v;
      best = i;
    }
  }
  return best;
}
