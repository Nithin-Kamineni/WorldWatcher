/** Plan 12 S3 (NM4): water - drainage, erosion, lakes, rivers and what water makes. Pure and seeded.
 *
 * Runs on the relief stage's height grid (a quarter of the mask size, so ~1024 x 512 on an 8K
 * globe), wrapping east-west on a globe, with the map edge as an outlet on a flat map:
 *
 *   1. `priorityFlood` - every pit is filled from the sea inwards (Barnes' priority flood), so
 *      water always has a way out. Each land cell gets ONE receiver: its steepest strictly-lower
 *      neighbour on the filled surface, else the cell it was flooded from. One receiver per cell
 *      is what makes rivers a TREE - they join and never split on the way down.
 *   2. Erosion (`settings.erosion`): implicit stream power along the receivers (big flow cuts
 *      valleys, unconditionally stable) plus a little hillslope diffusion that rounds old ranges.
 *      Land never drops to the sea, so the coast and the exact land % survive. Then 1 again.
 *   3. Lakes: a filled basin deep and wide enough (`settings.lakes`) is a lake. Its inflow is
 *      weighed against evaporation: enough water and it overflows into a river; too little and it
 *      is closed - a shrunken salt lake, or a salt flat when it is nearly dry.
 *   4. Flow: rain summed downstream (upstream first - the reverse of the flood's pop order).
 *      Rain is a stand-in (`moistureProxy`: latitude belts and distance from the sea) until the
 *      climate stage (S4) replaces it.
 *   5. Rivers: cells past a flow threshold (`settings.rivers`). Stems are cut from each mouth
 *      upwards, the biggest branch carrying the stem on, so a river record is one source-to-mouth
 *      course plus its tributaries as their own records ending ON it. Width grows with flow,
 *      meander with flatness. A delta - the only place rivers split - is laid where a big river
 *      reaches the sea over flat ground: 2-3 distributaries fanning from an apex to the coast.
 *   6. Waterfalls and rapids where a river drops over a steep step (RR7), how far boats can go
 *      from each mouth (RR8), wetlands on flat badly drained ground (RR9: marsh, fen, mangrove),
 *      and karst on limestone - sinkholes, springs, caves, a few leading to the Underdark - plus
 *      lava tubes by shield volcanoes (RR5).
 *
 * Coordinates in the result are IMAGE px of the canvas; lengths are canvas px and areas canvas
 * px² (the record converts with the map's km per px, else a nominal Earth-size world).
 *
 * DETERMINISM: + - * /, Math.sqrt, floor / imul, props/math's polynomial cos; ties break by cell
 * index; no Math.random. Same settings = same water, on any machine. Golden in water.test.ts. */
import { cosT } from '../props/math';
import type { RiverItem } from '../document/rivers';
import { nearestCells, pixelPoint, type Mesh, type MeshDomain } from './mesh';
import type { HeightGrid } from './raster';
import { ROCK_TYPES } from './featureLists';
import type { Volcano } from './features';
import { HEIGHT_UNIT_M } from './tectonics';
import type { WorldSettings } from './settings';

// ------------------------------------------------------------------------------ results

export type LakeKind = 'fresh' | 'salt' | 'salt-flat';
export type FallKind = 'waterfall' | 'rapids';
export type WetlandKind = 'marsh' | 'fen' | 'mangrove';
export type CaveKind = 'limestone' | 'lava-tube';
export type RiverMouth = 'sea' | 'lake' | 'river' | 'basin' | 'edge';

export interface Pt {
  x: number;
  y: number;
}

export interface WaterRiver {
  /** = the RiverItem id in doc.rivers. */
  id: string;
  /** Strahler order at the mouth (1 = a headwater stream). */
  order: number;
  /** Flow at the mouth relative to the river threshold (1 = just a river). */
  flow: number;
  /** Canvas px (at the equator's scale) along this record's course. */
  length: number;
  /** Canvas px from this river's source all the way to the sea / lake / basin it finally reaches. */
  toEnd: number;
  mouth: RiverMouth;
  /** The river it joins (mouth 'river'). */
  joins?: string;
  /** A delta distributary of this river. */
  distributaryOf?: string;
  /** Canvas px boats can go up from the mouth (0 = none), and where they stop. */
  navigable: number;
  navigableTo?: Pt;
  /** Flows out of a lake. */
  fromLake?: string;
}

export interface WaterLake extends Pt {
  id: string;
  kind: LakeKind;
  /** Canvas px². */
  area: number;
  /** Deepest point below the surface, metres. */
  depthM: number;
  /** Surface above the sea, metres. */
  surfaceM: number;
  /** The river leaving it (open lakes). */
  outlet?: string;
}

export interface WaterFall extends Pt {
  id: string;
  kind: FallKind;
  riverId: string;
  /** Metres the river drops over the step. */
  dropM: number;
  /** Just below the step (where a portage town would stand, S6). */
  below: Pt;
}

export interface WaterDelta extends Pt {
  id: string;
  riverId: string;
  /** Distributaries besides the main channel. */
  branches: number;
}

export interface WaterWetland extends Pt {
  id: string;
  kind: WetlandKind;
  /** Canvas px². */
  area: number;
}

export interface WaterCave extends Pt {
  id: string;
  kind: CaveKind;
  /** Deep enough to reach the Underdark. */
  underdark: boolean;
}

export interface WaterKarst {
  /** Share of land that is karst (limestone country), 0..1. */
  share: number;
  sinkholes: Pt[];
  springs: Pt[];
  caves: WaterCave[];
}

export interface WaterResult {
  /** The eroded heights (what the elevation layer is drawn from). */
  grid: HeightGrid;
  /** Lake depth per grid px: > 0 under a lake's water, <= 0 elsewhere (the lake raster's field). */
  lakeField: Float32Array;
  /** The rivers to lay, source first (doc.rivers items). */
  rivers: RiverItem[];
  meta: WaterRiver[];
  lakes: WaterLake[];
  falls: WaterFall[];
  deltas: WaterDelta[];
  wetlands: WaterWetland[];
  karst: WaterKarst;
  /** Flow per grid px (rain units, area-weighted) - queries and tests. */
  flow: Float32Array;
  /** The flow a river starts at. */
  threshold: number;
  /** km per canvas px of a nominal Earth-size world (globe: 40,030 km round the equator). */
  nominalKmPerPx: number;
  /** Erosion's deepest cut, metres. */
  maxCutM: number;
  /** S4: wetland kind per grid px (0 none, 1 marsh, 2 fen, 3 mangrove) - the biome stage reads it. */
  wetKind: Uint8Array;
}

export interface WaterInputs {
  domain: MeshDomain;
  grid: HeightGrid;
  sea: number;
  settings: WorldSettings;
  canvas: { width: number; height: number };
  /** Rock per mesh cell (ROCK_TYPES index), for karst. Optional (no karst without it). */
  mesh?: Mesh;
  rock?: Uint8Array;
  volcanoes?: Volcano[];
  /** S4: annual rain per grid px from the climate stage (rain units: 1 = 1,500 mm a year). When
   * omitted the latitude-belt stand-in (`moistureProxy`) is used. */
  rain?: Float32Array;
  /** S4: open-water evaporation per grid px in the same units (from the climate's temperature);
   * omitted = the latitude-belt stand-in. */
  evap?: Float32Array;
}

// ------------------------------------------------------------------------------ helpers

function hash(a: number, b: number, seed: number): number {
  let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}
const unit = (a: number, b: number, seed: number) => hash(a, b, seed) / 4294967296;
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const r1 = (v: number) => Math.round(v * 10) / 10;

const DX = [-1, 0, 1, -1, 1, -1, 0, 1];
const DY = [-1, -1, -1, 0, 0, 1, 1, 1];

/** Grid geometry: neighbours (wrapping on a globe) and true step lengths (cell units, east-west
 * shrinking with cos latitude). */
export interface GridGeo {
  w: number;
  h: number;
  wrap: boolean;
  /** cos latitude per row (1 on flat maps). */
  cosRow: Float64Array;
  /** Latitude per row, degrees (0 on flat maps). */
  latRow: Float64Array;
  /** km of one grid step north-south on the nominal world. */
  cellKm: number;
}

export function gridGeo(domain: MeshDomain, w: number, h: number): GridGeo {
  const sphere = domain.projection === 'sphere';
  const cosRow = new Float64Array(h);
  const latRow = new Float64Array(h);
  for (let y = 0; y < h; y++) {
    const t = (0.5 - (y + 0.5) / h) * 0.5;
    cosRow[y] = sphere ? Math.max(0.02, cosT(t)) : 1;
    latRow[y] = sphere ? t * 360 : 0;
  }
  // Globe: 20,015 km pole to pole over h rows. Flat: the mesh rectangle is in sphere radii.
  const cellKm = sphere ? 20015 / h : (domain.height * 6371) / h;
  return { w, h, wrap: sphere, cosRow, latRow, cellKm };
}

/** Index of neighbour k of (x, y), or -1 off the map. */
function nbrOf(g: GridGeo, x: number, y: number, k: number): number {
  const ny = y + DY[k];
  if (ny < 0 || ny >= g.h) return -1;
  let nx = x + DX[k];
  if (nx < 0 || nx >= g.w) {
    if (!g.wrap) return -1;
    nx = nx < 0 ? nx + g.w : nx - g.w;
  }
  return ny * g.w + nx;
}

/** Step length (cell units) from row y to neighbour k. */
function stepLen(g: GridGeo, y: number, k: number): number {
  const ex = DX[k] ? g.cosRow[y] : 0;
  const ny = DY[k] ? 1 : 0;
  return Math.sqrt(ex * ex + ny * ny);
}

// ------------------------------------------------------------------------------ a min-heap on (level, index)

class Heap {
  private lv: Float64Array;
  private ix: Int32Array;
  size = 0;
  constructor(cap: number) {
    this.lv = new Float64Array(cap);
    this.ix = new Int32Array(cap);
  }
  private less(a: number, b: number): boolean {
    return this.lv[a] < this.lv[b] || (this.lv[a] === this.lv[b] && this.ix[a] < this.ix[b]);
  }
  private swap(a: number, b: number): void {
    const l = this.lv[a];
    this.lv[a] = this.lv[b];
    this.lv[b] = l;
    const i = this.ix[a];
    this.ix[a] = this.ix[b];
    this.ix[b] = i;
  }
  push(level: number, index: number): void {
    if (this.size === this.lv.length) {
      const lv = new Float64Array(this.lv.length * 2);
      lv.set(this.lv);
      const ix = new Int32Array(this.ix.length * 2);
      ix.set(this.ix);
      this.lv = lv;
      this.ix = ix;
    }
    let c = this.size++;
    this.lv[c] = level;
    this.ix[c] = index;
    while (c > 0) {
      const p = (c - 1) >> 1;
      if (!this.less(c, p)) break;
      this.swap(c, p);
      c = p;
    }
  }
  /** Pops the smallest; returns its index (its level is `lastLevel`). */
  lastLevel = 0;
  pop(): number {
    const top = this.ix[0];
    this.lastLevel = this.lv[0];
    const n = --this.size;
    if (n > 0) {
      this.lv[0] = this.lv[n];
      this.ix[0] = this.ix[n];
      let c = 0;
      for (;;) {
        const l = c * 2 + 1;
        if (l >= n) break;
        const r = l + 1;
        const m = r < n && this.less(r, l) ? r : l;
        if (!this.less(m, c)) break;
        this.swap(m, c);
        c = m;
      }
    }
    return top;
  }
}

// ------------------------------------------------------------------------------ 1. priority flood

export interface Drainage {
  /** Filled surface (pits raised to their spill level); the sea's cells hold `sea`. */
  filled: Float64Array;
  /** Downstream cell, -1 for the sea (and the map edge's outlets on a flat map). */
  recv: Int32Array;
  /** Land cells in pop order (downstream first). */
  order: Int32Array;
  /** 1 = sea. */
  sea: Uint8Array;
}

/** Fill every pit from the sea (and a flat map's edge) inwards and give each land cell one
 * receiver. `h` is the height grid, `level` the sea level. */
export function priorityFlood(g: GridGeo, h: ArrayLike<number>, level: number): Drainage {
  const n = g.w * g.h;
  const filled = new Float64Array(n);
  const recv = new Int32Array(n).fill(-1);
  const sea = new Uint8Array(n);
  const done = new Uint8Array(n);
  const order = new Int32Array(n);
  let no = 0;
  const heap = new Heap(Math.max(1024, g.w * 8));
  for (let i = 0; i < n; i++) {
    if (h[i] <= level) {
      sea[i] = 1;
      done[i] = 1;
      filled[i] = level;
    }
  }
  // seeds: land next to the sea, and (flat maps) land on the map edge, which drains off the map
  for (let y = 0; y < g.h; y++)
    for (let x = 0; x < g.w; x++) {
      const i = y * g.w + x;
      if (sea[i]) continue;
      let seed = !g.wrap && (x === 0 || y === 0 || x === g.w - 1 || y === g.h - 1);
      for (let k = 0; k < 8 && !seed; k++) {
        const j = nbrOf(g, x, y, k);
        if (j >= 0 && sea[j]) seed = true;
      }
      if (seed) {
        done[i] = 1;
        filled[i] = h[i];
        heap.push(h[i], i);
      }
    }
  // A landlocked globe (no sea at all) still needs an outlet: its lowest cell.
  if (!heap.size) {
    let lo = 0;
    for (let i = 1; i < n; i++) if (h[i] < h[lo]) lo = i;
    done[lo] = 1;
    filled[lo] = h[lo];
    heap.push(h[lo], lo);
  }
  while (heap.size) {
    const i = heap.pop();
    const lv = heap.lastLevel;
    order[no++] = i;
    const y = (i / g.w) | 0;
    const x = i - y * g.w;
    for (let k = 0; k < 8; k++) {
      const j = nbrOf(g, x, y, k);
      if (j < 0 || done[j]) continue;
      done[j] = 1;
      const f = h[j] > lv ? h[j] : lv;
      filled[j] = f;
      recv[j] = i;
      heap.push(f, j);
    }
  }
  // Steepest strictly-lower neighbour where there is one (strictly lower = popped earlier, so the
  // receivers stay acyclic and `order` stays upstream-last).
  for (let q = 0; q < no; q++) {
    const i = order[q];
    const y = (i / g.w) | 0;
    const x = i - y * g.w;
    let best = -1;
    let bestS = 0;
    for (let k = 0; k < 8; k++) {
      const j = nbrOf(g, x, y, k);
      if (j < 0) continue;
      const d = filled[i] - filled[j];
      if (d <= 0) continue;
      const s = d / stepLen(g, y, k);
      if (s > bestS || (s === bestS && j < best)) {
        bestS = s;
        best = j;
      }
    }
    if (best >= 0) recv[i] = best;
  }
  // Sea cells and edge outlets have no receiver; a coast cell's receiver may be a sea cell.
  return { filled, recv, order: order.slice(0, no), sea };
}

// ------------------------------------------------------------------------------ rain (until S4)

/** Rain 0..1 per grid row from the latitude belts: wet at the equator, dry near 30°, wet again
 * near 55°, dry at the poles. Flat maps have no belts. Replaced by the climate stage (S4). */
function beltRain(lat: number, sphere: boolean): number {
  if (!sphere) return 0.75;
  const a = lat < 0 ? -lat : lat;
  const pts = [
    [0, 1],
    [12, 0.85],
    [27, 0.3],
    [40, 0.6],
    [55, 0.85],
    [70, 0.45],
    [90, 0.25],
  ];
  for (let i = 1; i < pts.length; i++) {
    if (a <= pts[i][0]) {
      const t = (a - pts[i - 1][0]) / (pts[i][0] - pts[i - 1][0]);
      return pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t;
    }
  }
  return 0.25;
}

/** km to the nearest sea per cell (chamfer distance over the grid, wrapping on a globe). */
export function seaDistanceKm(g: GridGeo, sea: Uint8Array): Float32Array {
  const n = g.w * g.h;
  const d = new Float32Array(n).fill(1e9);
  const heap = new Heap(Math.max(1024, g.w * 4));
  for (let i = 0; i < n; i++)
    if (sea[i]) {
      d[i] = 0;
      heap.push(0, i);
    }
  while (heap.size) {
    const i = heap.pop();
    const lv = heap.lastLevel;
    if (lv > d[i]) continue;
    const y = (i / g.w) | 0;
    const x = i - y * g.w;
    for (let k = 0; k < 8; k++) {
      const j = nbrOf(g, x, y, k);
      if (j < 0) continue;
      const nd = lv + stepLen(g, y, k) * g.cellKm;
      if (nd < d[j]) {
        d[j] = nd;
        heap.push(nd, j);
      }
    }
  }
  return d;
}

/** The rain stand-in: latitude belts times continentality (drier far inland). */
export function moistureProxy(g: GridGeo, seaKm: Float32Array, sphere: boolean): Float32Array {
  const out = new Float32Array(g.w * g.h);
  for (let y = 0; y < g.h; y++) {
    const b = beltRain(g.latRow[y], sphere);
    for (let x = 0; x < g.w; x++) {
      const i = y * g.w + x;
      const cont = 1 / (1 + seaKm[i] / 1400);
      out[i] = b * (0.3 + 0.7 * cont);
    }
  }
  return out;
}

// ------------------------------------------------------------------------------ 2. flow and erosion

/** Rain summed downstream (rain x cell area, so a globe's polar cells count for less). */
function accumulate(g: GridGeo, d: Drainage, rain: Float32Array, sink?: (i: number, acc: Float64Array) => void): Float64Array {
  const acc = new Float64Array(g.w * g.h);
  for (let q = d.order.length - 1; q >= 0; q--) {
    const i = d.order[q];
    const y = (i / g.w) | 0;
    acc[i] += rain[i] * g.cosRow[y];
    sink?.(i, acc);
    const r = d.recv[i];
    if (r >= 0 && !d.sea[r]) acc[r] += acc[i];
  }
  return acc;
}

/** Implicit stream power along the receivers + hillslope diffusion. Land only; never below the
 * floor that keeps it land. Returns the deepest cut (height units). */
function erode(g: GridGeo, h: Float32Array, level: number, d: Drainage, acc: Float64Array, strength: number): number {
  if (strength <= 0.001) return 0;
  const n = g.w * g.h;
  const orig = h.slice();
  // Cells are ~cellKm across; K is per sqrt(flow in cells). Big rivers (thousands of cells) end
  // close to their receiver's height (a valley), headwaters barely move.
  const K = 0.05 * strength * strength + 0.04 * strength;
  // flow in cells of a 1024 x 512 grid, so a coarse grid erodes like a fine one
  const norm = 524288 / n;
  for (let q = 0; q < d.order.length; q++) {
    const i = d.order[q];
    const r = d.recv[i];
    if (r < 0) continue;
    const hr = d.sea[r] ? level : h[r];
    if (h[i] <= hr) continue;
    const F = K * Math.sqrt(acc[i] * norm);
    h[i] = (h[i] + F * hr) / (1 + F);
  }
  // Hillslope: a few relaxation passes towards the 8-neighbour mean, stronger for "old" worlds.
  const passes = Math.round(1 + strength * 4);
  const a = 0.18 + 0.3 * strength;
  const tmp = new Float32Array(n);
  for (let p = 0; p < passes; p++) {
    for (let y = 0; y < g.h; y++)
      for (let x = 0; x < g.w; x++) {
        const i = y * g.w + x;
        if (d.sea[i]) {
          tmp[i] = h[i];
          continue;
        }
        let s = 0;
        let c = 0;
        for (let k = 0; k < 8; k++) {
          const j = nbrOf(g, x, y, k);
          if (j < 0) continue;
          s += d.sea[j] ? Math.max(h[j], level) : h[j];
          c++;
        }
        tmp[i] = c ? h[i] + (s / c - h[i]) * a : h[i];
      }
    h.set(tmp);
  }
  let maxCut = 0;
  for (let i = 0; i < n; i++) {
    if (d.sea[i]) {
      h[i] = orig[i];
      continue;
    }
    const above = orig[i] - level;
    // keep a quarter of the height, and low coastal land as it was (the coast must not move)
    const floor = level + Math.max(above * 0.25, Math.min(above, 0.012));
    if (h[i] < floor) h[i] = floor;
    const cut = orig[i] - h[i];
    if (cut > maxCut) maxCut = cut;
  }
  return maxCut;
}

// ------------------------------------------------------------------------------ 3. lakes

interface LakeRec {
  id: number;
  cells: number[];
  level: number;
  maxDepth: number;
  /** The lake cell popped first (the spill side), and the cell it drains to. */
  outCell: number;
  area: number;
  kind: LakeKind;
  inflow: number;
  evap: number;
}

// ------------------------------------------------------------------------------ the stage

/** The flow a river starts at (share of all grid cells) at rivers = 0, 0.25, 0.5, 0.75, 1 - about
 * geometric, as a table so no pow is needed (the same bytes on every engine). At the default an
 * 8K globe's rivers drain ~100,000 km² or more. */
const RIVER_THRESHOLDS = [0.0008, 0.0003, 0.00012, 0.00006, 0.00003];

/** The flow a river starts at, as a share of all grid cells: few big rivers .. dense. */
export function riverThresholdShare(rivers: number): number {
  const t = clamp(rivers, 0, 1) * 4;
  const i = Math.min(3, Math.floor(t));
  const f = t - i;
  return RIVER_THRESHOLDS[i] + (RIVER_THRESHOLDS[i + 1] - RIVER_THRESHOLDS[i]) * f;
}

/** Most rivers laid per world (the smallest tributaries go first). */
export const MAX_RIVERS = 220;

export function waterStage(inp: WaterInputs): WaterResult {
  const { domain, sea: level, settings, canvas } = inp;
  const sphere = domain.projection === 'sphere';
  const W = inp.grid.width;
  const H = inp.grid.height;
  const n = W * H;
  const g = gridGeo(domain, W, H);
  const seed = settings.seed;
  const pxX = canvas.width / W;
  const pxY = canvas.height / H;
  const nominalKmPerPx = sphere ? 40030 / canvas.width : (domain.width * 6371) / canvas.width;
  const cellKm = g.cellKm;

  // ---- drainage on the relief, then erosion, then drainage again
  const h = Float32Array.from(inp.grid.h);
  let dr = priorityFlood(g, h, level);
  const seaKm = seaDistanceKm(g, dr.sea);
  const rain = inp.rain && inp.rain.length === n ? inp.rain : moistureProxy(g, seaKm, sphere);
  let acc = accumulate(g, dr, rain);
  const maxCut = erode(g, h, level, dr, acc, settings.erosion);
  if (maxCut > 0) dr = priorityFlood(g, h, level);

  // ---- lakes: connected raised cells; deep and big enough = a lake
  const lakeOf = new Int32Array(n).fill(-1);
  const popIndex = new Int32Array(n).fill(-1);
  for (let q = 0; q < dr.order.length; q++) popIndex[dr.order[q]] = q;
  const lakesSetting = clamp(settings.lakes, 0, 1);
  // a basin holds a lake when it is deep enough (15 m .. 165 m) and covers a few cells
  const depthMin = lakesSetting < 0.02 ? Infinity : 0.003 + (1 - lakesSetting) * 0.03;
  const areaMin = 2 + Math.round((1 - lakesSetting) * 6 * Math.max(0.25, W / 1024));
  // A basin much bigger than the Caspian is not a lake: rivers would have filled it with silt (or
  // cut its rim) long ago, so it stays a plain that drains through.
  const areaMax = Math.max(areaMin + 4, Math.round(n * (0.00012 + 0.00028 * lakesSetting)));
  const lakes: LakeRec[] = [];
  {
    const seen = new Uint8Array(n);
    const stack: number[] = [];
    for (let i = 0; i < n; i++) {
      if (seen[i] || dr.sea[i] || dr.filled[i] - h[i] <= 1e-7) continue;
      const lv = dr.filled[i];
      const cells: number[] = [];
      let maxDepth = 0;
      stack.push(i);
      seen[i] = 1;
      while (stack.length) {
        const c = stack.pop()!;
        cells.push(c);
        const dep = lv - h[c];
        if (dep > maxDepth) maxDepth = dep;
        const y = (c / W) | 0;
        const x = c - y * W;
        for (let k = 0; k < 8; k++) {
          const j = nbrOf(g, x, y, k);
          if (j < 0 || seen[j] || dr.sea[j]) continue;
          if (dr.filled[j] - h[j] <= 1e-7 || dr.filled[j] !== lv) continue;
          seen[j] = 1;
          stack.push(j);
        }
      }
      if (maxDepth < depthMin || cells.length < areaMin || cells.length > areaMax) continue;
      cells.sort((a, b) => a - b);
      let outCell = cells[0];
      let area = 0;
      for (const c of cells) {
        if (popIndex[c] < popIndex[outCell]) outCell = c;
        area += g.cosRow[(c / W) | 0];
      }
      const id = lakes.length;
      for (const c of cells) lakeOf[c] = id;
      lakes.push({ id, cells, level: lv, maxDepth, outCell, area, kind: 'fresh', inflow: 0, evap: 0 });
    }
  }

  // ---- flow, with lakes as nodes: every exit from a lake is gathered at its spill cell, which
  // passes on what evaporation leaves (closed basins pass nothing)
  const lakeIn = new Float64Array(lakes.length);
  const evapRate = (lat: number) => 0.35 + 0.75 * (1 - beltRain(lat, sphere));
  for (const L of lakes) {
    let e = 0;
    for (const c of L.cells) {
      const y = (c / W) | 0;
      e += (inp.evap && inp.evap.length === n ? inp.evap[c] : evapRate(g.latRow[y])) * g.cosRow[y];
    }
    L.evap = e;
  }
  acc = new Float64Array(n);
  for (let q = dr.order.length - 1; q >= 0; q--) {
    const i = dr.order[q];
    const y = (i / W) | 0;
    acc[i] += rain[i] * g.cosRow[y];
    const k = lakeOf[i];
    const r = dr.recv[i];
    if (k >= 0) {
      const L = lakes[k];
      const inside = r >= 0 && lakeOf[r] === k;
      if (i === L.outCell) {
        const total = acc[i] + lakeIn[k];
        L.inflow = total;
        const out = total - L.evap;
        if (out <= 0) {
          L.kind = total < 0.3 * L.evap ? 'salt-flat' : 'salt';
          acc[i] = 0;
          continue;
        }
        acc[i] = out;
      } else if (!inside) {
        lakeIn[k] += acc[i];
        acc[i] = 0;
        continue;
      }
    }
    if (r >= 0 && !dr.sea[r]) acc[r] += acc[i];
  }

  // closed lakes shrink to what their inflow can hold (the deepest part), salt flats stay dry
  const lakeField = new Float32Array(n).fill(-1);
  const lakeLevel = new Float64Array(lakes.length);
  for (const L of lakes) {
    let lv = L.level;
    if (L.kind === 'salt') {
      const deps = L.cells.map((c) => L.level - h[c]).sort((a, b) => b - a);
      const keep = Math.max(1, Math.round(deps.length * clamp(L.inflow / L.evap, 0.15, 1)));
      lv = L.level - deps[keep - 1] + 1e-6;
      lakeLevel[L.id] = lv;
    } else lakeLevel[L.id] = L.level;
    if (L.kind === 'salt-flat') continue;
    for (const c of L.cells) {
      const d = lv - h[c];
      lakeField[c] = d;
    }
    // the shore: neighbours take their (negative) height above the surface, for an AA edge
    for (const c of L.cells) {
      const y = (c / W) | 0;
      const x = c - y * W;
      for (let k = 0; k < 8; k++) {
        const j = nbrOf(g, x, y, k);
        if (j < 0 || lakeOf[j] === L.id) continue;
        const d = lv - h[j];
        const v = d > 0 ? -1e-4 : d;
        if (v > lakeField[j]) lakeField[j] = v;
      }
    }
  }
  // A shrunken salt lake's dry floor is not water.
  const wet = (c: number) => lakeOf[c] >= 0 && lakes[lakeOf[c]].kind !== 'salt-flat' && lakeField[c] > 0;

  // ---- rivers
  const T = Math.max(3, riverThresholdShare(settings.rivers) * n);
  const isRiver = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (!dr.sea[i] && !wet(i) && acc[i] >= T) isRiver[i] = 1;
  // a lake's spill cell is not a river, but the cell it drains to may start one
  // upstream lists over river cells
  const kids = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    if (!isRiver[i]) continue;
    const r = dr.recv[i];
    if (r >= 0 && isRiver[r]) {
      let l = kids.get(r);
      if (!l) kids.set(r, (l = []));
      l.push(i);
    }
  }
  // Strahler order, upstream first
  const order = new Uint8Array(n);
  for (let q = dr.order.length - 1; q >= 0; q--) {
    const i = dr.order[q];
    if (!isRiver[i]) continue;
    const ks = kids.get(i);
    if (!ks) {
      order[i] = 1;
      continue;
    }
    let mx = 0;
    let cnt = 0;
    for (const k of ks) {
      if (order[k] > mx) {
        mx = order[k];
        cnt = 1;
      } else if (order[k] === mx) cnt++;
    }
    order[i] = Math.min(12, cnt > 1 ? mx + 1 : mx);
  }

  interface Stem {
    cells: number[]; // mouth first while building, reversed later
    end: number; // the cell past the mouth (sea / lake / parent river / -1)
    mouth: RiverMouth;
    parent: number; // stem index or -1
    lakeFrom: number; // lake id or -1
    lakeTo: number;
  }
  const stems: Stem[] = [];
  // mouths: river cells whose receiver is not a river cell
  const mouths: number[] = [];
  for (let i = 0; i < n; i++) if (isRiver[i] && !(dr.recv[i] >= 0 && isRiver[dr.recv[i]])) mouths.push(i);
  mouths.sort((a, b) => acc[b] - acc[a] || a - b);
  const queue: Array<{ cell: number; end: number; parent: number }> = mouths.map((m) => ({ cell: m, end: dr.recv[m], parent: -1 }));
  for (let qi = 0; qi < queue.length; qi++) {
    const { cell, end, parent } = queue[qi];
    const s: Stem = { cells: [], end, mouth: 'sea', parent, lakeFrom: -1, lakeTo: -1 };
    const si = stems.length;
    let c = cell;
    for (;;) {
      s.cells.push(c);
      const ks = kids.get(c);
      if (!ks) break;
      let best = ks[0];
      for (const k of ks) if (acc[k] > acc[best] || (acc[k] === acc[best] && k < best)) best = k;
      for (const k of ks) if (k !== best) queue.push({ cell: k, end: c, parent: si });
      c = best;
    }
    if (parent >= 0) s.mouth = 'river';
    else if (end < 0) s.mouth = 'edge';
    else if (dr.sea[end]) s.mouth = 'sea';
    else if (lakeOf[end] >= 0) {
      const L = lakes[lakeOf[end]];
      s.mouth = L.kind === 'fresh' ? 'lake' : 'basin';
      s.lakeTo = L.id;
    } else s.mouth = 'basin';
    // a stem whose source is fed by a lake's spill
    const src = s.cells[s.cells.length - 1];
    for (const L of lakes) if (L.kind === 'fresh' && dr.recv[L.outCell] === src) s.lakeFrom = L.id;
    stems.push(s);
  }

  // keep the biggest; tiny tributaries (< 3 cells) and the overflow beyond MAX_RIVERS go
  const minCells = 3;
  const keepStem = stems.map((s) => s.cells.length >= minCells || s.parent < 0 || s.lakeFrom >= 0);
  {
    const ranked = stems.map((_, i) => i).filter((i) => keepStem[i]);
    ranked.sort((a, b) => acc[stems[b].cells[0]] - acc[stems[a].cells[0]] || a - b);
    for (let k = MAX_RIVERS; k < ranked.length; k++) keepStem[ranked[k]] = false;
    // a kept stem needs its parent kept
    for (let i = 0; i < stems.length; i++) {
      let p = stems[i].parent;
      while (keepStem[i] && p >= 0 && !keepStem[p]) {
        keepStem[p] = true;
        p = stems[p].parent;
      }
    }
  }

  const cellPt = (c: number): Pt => {
    const y = (c / W) | 0;
    const x = c - y * W;
    return { x: (x + 0.5) * pxX, y: (y + 0.5) * pxY };
  };
  const canvasScale = canvas.width / 8192;
  const heightM = (c: number) => (lakeOf[c] >= 0 && wet(c) ? lakeLevel[lakeOf[c]] - level : (dr.sea[c] ? 0 : h[c] - level)) * HEIGHT_UNIT_M;
  const stepKm = (a: number, b: number) => {
    const ay = (a / W) | 0;
    const by = (b / W) | 0;
    let dx = Math.abs((a - ay * W) - (b - by * W));
    if (g.wrap && dx > W / 2) dx = W - dx;
    const ex = dx * g.cosRow[ay];
    return Math.sqrt(ex * ex + (ay - by) * (ay - by)) * cellKm;
  };

  const rivers: RiverItem[] = [];
  const meta: WaterRiver[] = [];
  const falls: WaterFall[] = [];
  const stemId: string[] = stems.map((_, i) => `wg${(seed >>> 0).toString(36)}.${i.toString(36)}`);
  const navOf = new Float64Array(stems.length).fill(-1); // index along mouth-first cells up to which boats go
  const NAV = T * 8;
  // km from each river cell down to where its water finally ends (downstream first)
  const downKm = new Float64Array(n);
  for (let q = 0; q < dr.order.length; q++) {
    const i = dr.order[q];
    const r = dr.recv[i];
    if (r >= 0 && !wet(i)) downKm[i] = (dr.sea[r] || wet(r) ? 0 : downKm[r]) + stepKm(i, r);
  }
  const fallCands: Array<{ si: number; a: number; b: number; drop: number; slope: number; flow: number }> = [];

  for (let si = 0; si < stems.length; si++) {
    if (!keepStem[si]) continue;
    const s = stems[si];
    const mouthFirst = s.cells;
    // falls and rapids along the course (each step a -> b downstream)
    for (let k = mouthFirst.length - 1; k >= 0; k--) {
      const a = mouthFirst[k];
      const b = k > 0 ? mouthFirst[k - 1] : s.end;
      if (b < 0) continue;
      const drop = heightM(a) - heightM(b);
      if (drop <= 0) continue;
      const slope = drop / Math.max(1, stepKm(a, b));
      if ((drop >= 250 && slope >= 6) || (drop >= 90 && slope >= 2.5)) fallCands.push({ si, a, b, drop, slope, flow: acc[a] });
    }
  }
  // rank: biggest drops on the biggest rivers; one per step run
  fallCands.sort((p, q) => q.drop * Math.sqrt(q.flow) - p.drop * Math.sqrt(p.flow) || p.a - q.a);
  const fallAt = new Map<number, FallKind>();
  let nFalls = 0;
  let nRapids = 0;
  const near = (a: number, b: number) => {
    const ay = (a / W) | 0;
    const by = (b / W) | 0;
    let dx = Math.abs((a - ay * W) - (b - by * W));
    if (g.wrap && dx > W / 2) dx = W - dx;
    return dx <= 2 && Math.abs(ay - by) <= 2;
  };
  for (const f of fallCands) {
    const kind: FallKind = f.drop >= 250 && f.slope >= 6 ? 'waterfall' : 'rapids';
    if (kind === 'waterfall' ? nFalls >= 24 : nRapids >= 48) continue;
    let clash = false;
    for (const a of fallAt.keys()) if (near(a, f.a)) clash = true;
    if (clash) continue;
    fallAt.set(f.a, kind);
    if (kind === 'waterfall') nFalls++;
    else nRapids++;
    const pa = cellPt(f.a);
    const pb = cellPt(f.b);
    let mx = (pa.x + pb.x) / 2;
    if (g.wrap && Math.abs(pa.x - pb.x) > canvas.width / 2) mx = (mx + canvas.width / 2) % canvas.width;
    falls.push({ id: `wf${falls.length}`, kind, riverId: stemId[f.si], dropM: Math.round(f.drop), x: r1(mx), y: r1((pa.y + pb.y) / 2), below: { x: r1(pb.x), y: r1(pb.y) } });
  }

  // courses, widths, navigability - parents before children (stems are in mouth-first BFS order)
  for (let si = 0; si < stems.length; si++) {
    if (!keepStem[si]) continue;
    const s = stems[si];
    const mouthFirst = s.cells;
    const course: number[] = mouthFirst.slice().reverse(); // source first
    const flowMouth = acc[mouthFirst[0]];
    // navigable from the mouth while big enough and not past a fall
    let nav = -1;
    const navMouth = s.mouth === 'sea' || s.mouth === 'lake' || s.mouth === 'edge' || (s.mouth === 'river' && s.parent >= 0 && navOf[s.parent] >= stems[s.parent].cells.indexOf(s.end));
    if (navMouth) {
      for (let k = 0; k < mouthFirst.length; k++) {
        const c = mouthFirst[k];
        if (acc[c] < NAV || fallAt.has(c)) break;
        nav = k;
      }
    }
    navOf[si] = nav;
    // geometry: grid cells -> image px, unwrapped, simplified, jittered off the grid
    const pts: Pt[] = [];
    if (s.lakeFrom >= 0) pts.push(cellPt(lakes[s.lakeFrom].outCell));
    for (const c of course) pts.push(cellPt(c));
    if (s.end >= 0) {
      const e = cellPt(s.end);
      pts.push(e);
      // into the sea a little further, so the mouth reaches the coast whatever the fine noise does
      if (s.mouth === 'sea') {
        const p = pts[pts.length - 2];
        let dx = e.x - p.x;
        if (g.wrap && Math.abs(dx) > canvas.width / 2) dx -= Math.sign(dx) * canvas.width;
        pts.push({ x: e.x + dx * 0.6, y: e.y + (e.y - p.y) * 0.6 });
      }
    }
    const simp = simplify(unwrapPts(pts, g.wrap ? canvas.width : 0), Math.max(pxX, pxY) * 0.75);
    for (let k = 1; k < simp.length - 1; k++) {
      simp[k].x += (unit(si, k * 2, seed ^ 0x51ed) - 0.5) * pxX * 0.7;
      simp[k].y += (unit(si, k * 2 + 1, seed ^ 0x51ed) - 0.5) * pxY * 0.7;
    }
    if (simp.length < 2) continue;
    let lengthKm = 0;
    for (let k = 0; k + 1 < course.length; k++) lengthKm += stepKm(course[k], course[k + 1]);
    if (s.end >= 0) lengthKm += stepKm(course[course.length - 1], s.end);
    // flatness: mean slope along the course (m/km)
    let dropM = 0;
    let runKm = 0;
    for (let k = 0; k + 1 < course.length; k++) {
      dropM += Math.max(0, heightM(course[k]) - heightM(course[k + 1]));
      runKm += stepKm(course[k], course[k + 1]);
    }
    const slope = runKm > 0 ? dropM / runKm : 0;
    const width = Math.max(2, canvasScale * Math.min(64, 5 + 9 * Math.sqrt(Math.sqrt(flowMouth / T))));
    const flat = clamp(1 - slope / 3, 0, 1);
    const meander = Math.round(flat * Math.min(2.5 * width, 3 * Math.max(pxX, pxY)) * 10) / 10;
    const id = stemId[si];
    const wrapPts = simp.map((p) => ({ x: g.wrap ? ((p.x % canvas.width) + canvas.width) % canvas.width : p.x, y: p.y }));
    rivers.push({
      id,
      points: wrapPts.flatMap((p) => [r1(p.x), r1(p.y)]),
      width: r1(width),
      roughness: 0.35,
      meander,
      fadeIn: s.lakeFrom < 0,
      taper: s.lakeFrom < 0,
      seed: hash(si, 0x7a11, seed),
    });
    let navLen = 0;
    let navTo: Pt | undefined;
    if (nav >= 0) {
      for (let k = 0; k < nav; k++) navLen += stepKm(mouthFirst[k], mouthFirst[k + 1]);
      if (s.end >= 0 && s.mouth !== 'river') navLen += stepKm(mouthFirst[0], s.end) * 0.5;
      const top = cellPt(mouthFirst[nav]);
      navTo = { x: r1(top.x), y: r1(top.y) };
      navLen = navLen / nominalKmPerPx;
    }
    meta.push({
      id,
      order: order[mouthFirst[0]],
      flow: r1(flowMouth / T),
      length: Math.round(lengthKm / nominalKmPerPx),
      toEnd: Math.round(downKm[course[0]] / nominalKmPerPx),
      mouth: s.mouth,
      ...(s.parent >= 0 ? { joins: stemId[s.parent] } : {}),
      navigable: Math.round(navLen),
      ...(navTo ? { navigableTo: navTo } : {}),
      ...(s.lakeFrom >= 0 ? { fromLake: `lk${s.lakeFrom}` } : {}),
    });
  }

  // ---- deltas: a big river reaching the sea over flat ground
  const deltas: WaterDelta[] = [];
  const deltaCells = new Uint8Array(n);
  {
    const big = stems
      .map((_, i) => i)
      .filter((i) => keepStem[i] && stems[i].mouth === 'sea' && acc[stems[i].cells[0]] >= T * 12)
      .sort((a, b) => acc[stems[b].cells[0]] - acc[stems[a].cells[0]] || a - b)
      .slice(0, 10);
    for (const si of big) {
      const s = stems[si];
      const L = Math.min(s.cells.length - 1, Math.round(3 + 1.2 * Math.log2(acc[s.cells[0]] / T)));
      if (L < 3) continue;
      let flat = true;
      for (let k = 0; k <= L; k++) if (heightM(s.cells[k]) > 160) flat = false;
      if (!flat) continue;
      const apex = s.cells[L];
      const mouth = s.cells[0];
      const R = L + 3;
      // BFS over land from the apex within R steps; parents give each coast cell a path
      const par = new Map<number, number>();
      const dist = new Map<number, number>();
      par.set(apex, -1);
      dist.set(apex, 0);
      const bq = [apex];
      const coast: number[] = [];
      for (let qi = 0; qi < bq.length; qi++) {
        const c = bq[qi];
        const dc = dist.get(c)!;
        const y = (c / W) | 0;
        const x = c - y * W;
        let isCoast = false;
        for (let k = 0; k < 8; k++) {
          const j = nbrOf(g, x, y, k);
          if (j < 0) continue;
          if (dr.sea[j]) {
            isCoast = true;
            continue;
          }
          if (dc >= R || par.has(j) || wet(j) || heightM(j) > 200) continue;
          par.set(j, c);
          dist.set(j, dc + 1);
          bq.push(j);
        }
        if (isCoast && c !== apex) coast.push(c);
      }
      // pick coast cells away from the main mouth and from each other, either side of the river
      const ap = cellPt(apex);
      const mp = cellPt(mouth);
      let mdx = mp.x - ap.x;
      if (g.wrap && Math.abs(mdx) > canvas.width / 2) mdx -= Math.sign(mdx) * canvas.width;
      const mdy = mp.y - ap.y;
      const ml = Math.hypot(mdx, mdy) || 1;
      const scored = coast
        .map((c) => {
          const p = cellPt(c);
          let dx = p.x - ap.x;
          if (g.wrap && Math.abs(dx) > canvas.width / 2) dx -= Math.sign(dx) * canvas.width;
          const dy = p.y - ap.y;
          const l = Math.hypot(dx, dy) || 1;
          const cos = (dx * mdx + dy * mdy) / (l * ml);
          const side = dx * mdy - dy * mdx;
          return { c, cos, side, d: dist.get(c)! };
        })
        .filter((o) => o.cos > -0.2 && o.cos < 0.93 && o.d >= 2 && !near(o.c, mouth));
      const want = 2 + (hash(si, 0xde17, seed) % 2);
      const chosen: number[] = [];
      for (const sideSign of [1, -1, 1]) {
        if (chosen.length >= want) break;
        const pool = scored.filter((o) => Math.sign(o.side) === sideSign && chosen.every((c) => !near(c, o.c)));
        pool.sort((p, q) => q.d - p.d || Math.abs(p.cos - 0.55) - Math.abs(q.cos - 0.55) || p.c - q.c);
        if (pool.length) chosen.push(pool[0].c);
      }
      if (!chosen.length) continue;
      const main = rivers.find((r) => r.id === stemId[si]);
      const did = `${stemId[si]}d`;
      chosen.forEach((c, bi) => {
        const path: number[] = [];
        for (let p = c; p >= 0; p = par.get(p)!) path.push(p);
        path.reverse(); // apex first
        const pts = path.map(cellPt);
        const end = pts[pts.length - 1];
        // reach into the sea through the nearest sea neighbour
        const y = (c / W) | 0;
        const x = c - y * W;
        for (let k = 0; k < 8; k++) {
          const j = nbrOf(g, x, y, k);
          if (j >= 0 && dr.sea[j]) {
            pts.push(cellPt(j));
            break;
          }
        }
        if (pts.length < 2) pts.push(end);
        const simp = simplify(unwrapPts(pts, g.wrap ? canvas.width : 0), Math.max(pxX, pxY) * 0.6);
        for (let k = 1; k < simp.length - 1; k++) simp[k].x += (unit(si * 7 + bi, k, seed ^ 0xd17a) - 0.5) * pxX * 0.6;
        for (const p of path) deltaCells[p] = 1;
        const id = `${did}${bi}`;
        const w = (main?.width ?? 8) * 0.5;
        rivers.push({ id, points: simp.flatMap((p) => [r1(g.wrap ? ((p.x % canvas.width) + canvas.width) % canvas.width : p.x), r1(p.y)]), width: r1(w), roughness: 0.4, meander: r1(Math.min(w * 1.5, pxX * 1.5)), fadeIn: false, taper: false, seed: hash(si, 0xd000 + bi, seed) });
        let lenKm = 0;
        for (let k = 0; k + 1 < path.length; k++) lenKm += stepKm(path[k], path[k + 1]);
        const len = Math.round(lenKm / nominalKmPerPx);
        meta.push({ id, order: order[mouth], flow: r1((acc[mouth] / T) * 0.3), length: len, toEnd: len, mouth: 'sea', distributaryOf: stemId[si], navigable: Math.round(len), navigableTo: { x: r1(ap.x), y: r1(ap.y) } });
      });
      for (let k = 0; k <= L; k++) deltaCells[s.cells[k]] = 1;
      deltas.push({ id: `dl${deltas.length}`, riverId: stemId[si], branches: chosen.length, x: r1(ap.x), y: r1(ap.y) });
    }
  }

  // ---- lakes out
  const lakesOut: WaterLake[] = [];
  const stemFromLake = new Map<number, string>();
  stems.forEach((s, i) => {
    if (keepStem[i] && s.lakeFrom >= 0) stemFromLake.set(s.lakeFrom, stemId[i]);
  });
  for (const L of lakes) {
    let sx = 0;
    let sy = 0;
    let cnt = 0;
    let deepest = L.cells[0];
    const ref = L.cells[0] - ((L.cells[0] / W) | 0) * W;
    for (const c of L.cells) {
      const y = (c / W) | 0;
      let x = c - y * W;
      if (g.wrap && x - ref > W / 2) x -= W;
      else if (g.wrap && ref - x > W / 2) x += W;
      sx += x;
      sy += y;
      cnt++;
      if (h[c] < h[deepest]) deepest = c;
    }
    const cx = (((sx / cnt + 0.5) * pxX) % canvas.width + canvas.width) % canvas.width;
    const wetArea = L.kind === 'salt' ? L.cells.reduce((a, c) => a + (lakeField[c] > 0 ? g.cosRow[(c / W) | 0] : 0), 0) : L.area;
    const out = stemFromLake.get(L.id);
    lakesOut.push({
      id: `lk${L.id}`,
      kind: L.kind,
      x: r1(cx),
      y: r1((sy / cnt + 0.5) * pxY),
      area: Math.round(wetArea * pxX * pxY),
      depthM: Math.round((lakeLevel[L.id] - h[deepest]) * HEIGHT_UNIT_M),
      surfaceM: Math.round((lakeLevel[L.id] - level) * HEIGHT_UNIT_M),
      ...(out && L.kind === 'fresh' ? { outlet: out } : {}),
    });
  }

  // ---- wetlands: flat, low, wet, badly drained ground
  const wetKind = new Uint8Array(n); // 0 none, 1 marsh, 2 fen, 3 mangrove
  for (let i = 0; i < n; i++) {
    if (dr.sea[i] || wet(i)) continue;
    const hm = (h[i] - level) * HEIGHT_UNIT_M;
    if (hm > 140) continue;
    const r = dr.recv[i];
    const y = (i / W) | 0;
    const x = i - y * W;
    const slope = r >= 0 ? Math.max(0, hm - heightM(r)) / Math.max(1, stepKm(i, r)) : 0;
    if (slope > 0.6) continue;
    const lat = Math.abs(g.latRow[y]);
    const coastal = seaKm[i] <= cellKm * 1.5;
    let byLake = false;
    for (let k = 0; k < 8 && !byLake; k++) {
      const j = nbrOf(g, x, y, k);
      if (j >= 0 && wet(j)) byLake = true;
    }
    const warm = sphere && lat < 24;
    // badly drained: a floodplain, a lake shore, a delta, or (mangroves) a low, wet tropical shore
    const mangroveShore = coastal && warm && hm < 40 && rain[i] >= 0.6;
    const drained = acc[i] >= T * 0.5 || byLake || deltaCells[i] === 1 || mangroveShore;
    if (!drained || rain[i] < 0.42) continue;
    // a hashed thinning keeps wetlands patchy rather than painting every floodplain and shore
    if (!deltaCells[i] && unit(i, 0x3e7, seed) > (mangroveShore && acc[i] < T * 0.5 ? 0.35 : 0.5 + 0.4 * rain[i])) continue;
    wetKind[i] = coastal && warm ? 3 : sphere && lat > 52 ? 2 : 1;
  }
  const wetlands: WaterWetland[] = [];
  {
    const seen = new Uint8Array(n);
    const KIND: WetlandKind[] = ['marsh', 'marsh', 'fen', 'mangrove'];
    for (let i = 0; i < n; i++) {
      if (!wetKind[i] || seen[i]) continue;
      const kind = wetKind[i];
      const st = [i];
      seen[i] = 1;
      let area = 0;
      let sx = 0;
      let sy = 0;
      let cnt = 0;
      const ref = i % W;
      while (st.length) {
        const c = st.pop()!;
        const y = (c / W) | 0;
        let x = c - y * W;
        area += g.cosRow[y];
        if (g.wrap && x - ref > W / 2) x -= W;
        else if (g.wrap && ref - x > W / 2) x += W;
        sx += x;
        sy += y;
        cnt++;
        const cx = c - y * W;
        for (let k = 0; k < 8; k++) {
          const j = nbrOf(g, cx, y, k);
          if (j < 0 || seen[j] || wetKind[j] !== kind) continue;
          seen[j] = 1;
          st.push(j);
        }
      }
      if (cnt < 3) continue;
      wetlands.push({ id: `wl${wetlands.length}`, kind: KIND[kind], x: r1(((((sx / cnt + 0.5) * pxX) % canvas.width) + canvas.width) % canvas.width), y: r1((sy / cnt + 0.5) * pxY), area: Math.round(area * pxX * pxY) });
    }
    wetlands.sort((a, b) => b.area - a.area || (a.id < b.id ? -1 : 1));
    wetlands.splice(60);
  }

  // ---- karst and caves
  const karst: WaterKarst = { share: 0, sinkholes: [], springs: [], caves: [] };
  if (inp.mesh && inp.rock) {
    const LIME = ROCK_TYPES.indexOf('limestone');
    const isKarst = new Uint8Array(n);
    const p = new Float64Array(3);
    const idx = new Int32Array(1);
    const d2 = new Float64Array(1);
    let landW = 0;
    let karstW = 0;
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        if (dr.sea[i]) continue;
        landW += g.cosRow[y];
        if (wet(i) || rain[i] < 0.3) continue;
        pixelPoint(domain, W, H, x, y, p);
        if (nearestCells(inp.mesh, p[0], p[1], p[2], 1, idx, d2) < 1) continue;
        if (inp.rock[idx[0]] !== LIME) continue;
        isKarst[i] = 1;
        karstW += g.cosRow[y];
      }
    karst.share = landW > 0 ? Math.round((karstW / landW) * 1000) / 1000 : 0;
    const pick = (cands: number[], max: number, salt: number): number[] => {
      const scored = cands.map((c) => ({ c, k: hash(c, salt, seed) }));
      scored.sort((a, b) => a.k - b.k || a.c - b.c);
      const out: number[] = [];
      for (const o of scored) {
        if (out.length >= max) break;
        if (out.some((c) => near(c, o.c))) continue;
        out.push(o.c);
      }
      return out;
    };
    const sink: number[] = [];
    const spring: number[] = [];
    const cave: number[] = [];
    for (let i = 0; i < n; i++) {
      if (!isKarst[i]) continue;
      const y = (i / W) | 0;
      const x = i - y * W;
      let relief = 0;
      let byRiver = false;
      for (let k = 0; k < 8; k++) {
        const j = nbrOf(g, x, y, k);
        if (j < 0 || dr.sea[j]) continue;
        relief = Math.max(relief, Math.abs(h[i] - h[j]) * HEIGHT_UNIT_M);
        if (isRiver[j] && h[j] < h[i]) byRiver = true;
      }
      if (relief < 60) sink.push(i);
      if (byRiver) spring.push(i);
      if (relief >= 40) cave.push(i);
    }
    karst.sinkholes = pick(sink, 40, 0x5171).map((c) => {
      const q = cellPt(c);
      return { x: r1(q.x), y: r1(q.y) };
    });
    karst.springs = pick(spring, 30, 0x5791).map((c) => {
      const q = cellPt(c);
      return { x: r1(q.x), y: r1(q.y) };
    });
    karst.caves = pick(cave, 24, 0xca7e).map((c, k) => {
      const q = cellPt(c);
      return { id: `cv${k}`, kind: 'limestone' as const, underdark: hash(c, 0xd4e, seed) % 3 === 0, x: r1(q.x), y: r1(q.y) };
    });
    // lava tubes on the flanks of shield volcanoes
    let t = 0;
    for (const v of inp.volcanoes ?? []) {
      if (v.kind !== 'shield' || t >= 6) continue;
      const gx = Math.floor(v.x / pxX);
      const gy = Math.floor(v.y / pxY);
      if (gx < 0 || gy < 0 || gx >= W || gy >= H || dr.sea[gy * W + gx]) continue;
      const a = unit(t, 0x1a7a, seed) - 0.5;
      karst.caves.push({ id: `cv${karst.caves.length}`, kind: 'lava-tube', underdark: false, x: r1(v.x + a * pxX * 2), y: r1(v.y + pxY * 0.8) });
      t++;
    }
  }

  return {
    grid: { width: W, height: H, h },
    lakeField,
    rivers,
    meta,
    lakes: lakesOut,
    falls,
    deltas,
    wetlands,
    karst,
    flow: Float32Array.from(acc),
    threshold: T,
    nominalKmPerPx,
    maxCutM: Math.round(maxCut * HEIGHT_UNIT_M),
    wetKind,
  };
}

// ------------------------------------------------------------------------------ geometry helpers

/** Each point takes the shorter way round from the one before (globe seam). */
function unwrapPts(pts: Pt[], period: number): Pt[] {
  if (!period || !pts.length) return pts.map((p) => ({ x: p.x, y: p.y }));
  const out: Pt[] = [{ x: pts[0].x, y: pts[0].y }];
  for (let i = 1; i < pts.length; i++) {
    let x = pts[i].x;
    const px = out[i - 1].x;
    while (x - px > period / 2) x -= period;
    while (px - x > period / 2) x += period;
    out.push({ x, y: pts[i].y });
  }
  return out;
}

/** Douglas-Peucker: drops the grid's staircase, keeps the bends. Ends always kept. */
export function simplify(pts: Pt[], tol: number): Pt[] {
  if (pts.length <= 2) return pts.map((p) => ({ x: p.x, y: p.y }));
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const st: Array<[number, number]> = [[0, pts.length - 1]];
  const t2 = tol * tol;
  while (st.length) {
    const [a, b] = st.pop()!;
    const ax = pts[a].x;
    const ay = pts[a].y;
    const dx = pts[b].x - ax;
    const dy = pts[b].y - ay;
    const L = dx * dx + dy * dy;
    let best = -1;
    let bd = t2;
    for (let i = a + 1; i < b; i++) {
      let d: number;
      if (L < 1e-12) d = (pts[i].x - ax) * (pts[i].x - ax) + (pts[i].y - ay) * (pts[i].y - ay);
      else {
        const c = (pts[i].x - ax) * dy - (pts[i].y - ay) * dx;
        d = (c * c) / L;
      }
      if (d > bd) {
        bd = d;
        best = i;
      }
    }
    if (best >= 0) {
      keep[best] = 1;
      st.push([a, best], [best, b]);
    }
  }
  const out: Pt[] = [];
  for (let i = 0; i < pts.length; i++) if (keep[i]) out.push({ x: pts[i].x, y: pts[i].y });
  return out;
}

// ------------------------------------------------------------------------------ the lake raster

/** One tile of the freshwater (lake) mask from the lake field: bilinear (wrapping on a globe),
 * anti-aliased at the shore like the coast. null = no lake water in the tile. */
export function renderLakeTile(field: { width: number; height: number; d: Float32Array }, wrap: boolean, gridW: number, gridH: number, tileSize: number, tx: number, ty: number): Uint8Array | null {
  const G = field;
  const x0 = tx * tileSize;
  const y0 = ty * tileSize;
  const w = Math.min(tileSize, gridW - x0);
  const h = Math.min(tileSize, gridH - y0);
  const sx = G.width / gridW;
  const sy = G.height / gridH;
  // quick reject: any positive cell under this tile (with a 1-cell margin)?
  const gxa = Math.floor(x0 * sx) - 1;
  const gxb = Math.ceil((x0 + w) * sx) + 1;
  const gya = Math.max(0, Math.floor(y0 * sy) - 1);
  const gyb = Math.min(G.height - 1, Math.ceil((y0 + h) * sy) + 1);
  let any = false;
  for (let gy = gya; gy <= gyb && !any; gy++)
    for (let gx = gxa; gx <= gxb; gx++) {
      let xx = gx;
      if (xx < 0 || xx >= G.width) {
        if (!wrap) continue;
        xx = ((xx % G.width) + G.width) % G.width;
      }
      if (G.d[gy * G.width + xx] > 0) {
        any = true;
        break;
      }
    }
  if (!any) return null;
  const at = (mx: number, my: number): number => {
    const gyf = Math.min(G.height - 1, Math.max(0, (my + 0.5) * sy - 0.5));
    const gy0 = Math.floor(gyf);
    const gy1 = Math.min(G.height - 1, gy0 + 1);
    const fy = gyf - gy0;
    let gxf = (mx + 0.5) * sx - 0.5;
    let gx0: number;
    let gx1: number;
    if (wrap) {
      gxf = gxf < 0 ? gxf + G.width : gxf;
      gx0 = Math.floor(gxf);
      if (gx0 >= G.width) gx0 = 0;
      gx1 = gx0 + 1 >= G.width ? 0 : gx0 + 1;
    } else {
      gxf = Math.min(G.width - 1, Math.max(0, gxf));
      gx0 = Math.floor(gxf);
      gx1 = Math.min(G.width - 1, gx0 + 1);
    }
    const fx = gxf - Math.floor(gxf);
    const a = G.d[gy0 * G.width + gx0];
    const b = G.d[gy0 * G.width + gx1];
    const c = G.d[gy1 * G.width + gx0];
    const d = G.d[gy1 * G.width + gx1];
    return a + (b - a) * fx + (c - a + (a - b + d - c) * fx) * fy;
  };
  const out = new Uint8Array(tileSize * tileSize);
  let hit = false;
  for (let j = 0; j < h; j++) {
    const my = y0 + j;
    for (let i = 0; i < w; i++) {
      let mx = x0 + i;
      if (wrap) mx = ((mx % gridW) + gridW) % gridW;
      const v = at(mx, my);
      if (v < -0.02) continue;
      const gx = (at(mx + 1, my) - at(mx - 1, my)) * 0.5;
      const gy = (at(mx, my + 1) - at(mx, my - 1)) * 0.5;
      const gr = Math.sqrt(gx * gx + gy * gy) * 1.5;
      const a = gr < 1e-9 ? (v > 0 ? 1 : 0) : 0.5 + v / gr;
      const byte = a <= 0 ? 0 : a >= 1 ? 255 : Math.round(a * 255);
      if (byte) {
        out[j * tileSize + i] = byte;
        hit = true;
      }
    }
  }
  return hit ? out : null;
}

// ------------------------------------------------------------------------------ fingerprint

/** Golden fingerprint of the water stage: quantised flow, the lake field and the river courses. */
export function waterFingerprint(w: WaterResult): string {
  let h = 0x811c9dc5;
  const mix = (v: number) => {
    h = Math.imul(h ^ (v & 0xff), 0x01000193);
    h = Math.imul(h ^ ((v >>> 8) & 0xff), 0x01000193);
    h = Math.imul(h ^ ((v >>> 16) & 0xff), 0x01000193);
    h = Math.imul(h ^ ((v >>> 24) & 0xff), 0x01000193);
  };
  for (let i = 0; i < w.flow.length; i += 7) mix(Math.round(w.flow[i] * 100));
  for (let i = 0; i < w.lakeField.length; i += 3) mix(w.lakeField[i] > 0 ? Math.round(w.lakeField[i] * 1e5) : 0);
  for (const r of w.rivers) for (const v of r.points) mix(Math.round(v * 10));
  mix(w.falls.length);
  mix(w.wetlands.length);
  mix(w.karst.caves.length);
  return (h >>> 0).toString(16).padStart(8, '0');
}
