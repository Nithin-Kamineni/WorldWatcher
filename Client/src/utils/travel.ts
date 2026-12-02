/** Plan 12 S10 (F1, RR27): the travel planner - a route drawn on an atlas map, cut into days by
 * pace and terrain, each day with its terrain mix, danger and a seeded encounter check. Reads the
 * server's terrain grid (`GET /atlas/projects/{id}/terrain`, decoded by `decodeTerrain`).
 * Pure; `travel.test.ts`. Paces: `travelPaces.ts`. Contract: `types/tableTop.ts`. */
import { TERRAIN_CLASSES, type TerrainClass, type TerrainGrid, type TravelDay, type TravelPace, type TravelPlan } from '../types/tableTop';
import { paceInfo } from './travelPaces';

/** The terrain endpoint's wire shape. */
export interface TerrainGridDto {
  project_id: string;
  width: number;
  height: number;
  cell_px: number;
  /** base64, width*height bytes. */
  classes: string;
  /** base64, width*height bytes. */
  elevation: string;
  peak_m: number;
  roads: number[][];
  towns: Array<{ x: number; y: number; tier: number }>;
  km_per_px: number | null;
  lat_top: number | null;
  lat_bottom: number | null;
  world: { temperature: number; rainfall: number } | null;
}

function base64ToBytes(b64: string, size: number): Uint8Array {
  const out = new Uint8Array(size);
  if (!b64) return out;
  let bin = '';
  try {
    bin = atob(b64);
  } catch {
    return out;
  }
  const n = Math.min(size, bin.length);
  for (let i = 0; i < n; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const finiteOr = <T>(v: unknown, d: T): number | T => (typeof v === 'number' && Number.isFinite(v) ? v : d);

export function decodeTerrain(dto: TerrainGridDto): TerrainGrid {
  const width = Math.max(1, Math.floor(finiteOr(dto.width, 1)));
  const height = Math.max(1, Math.floor(finiteOr(dto.height, 1)));
  const kmPerPx = finiteOr(dto.km_per_px, null);
  return {
    projectId: String(dto.project_id ?? ''),
    width,
    height,
    cellPx: Math.max(1e-6, finiteOr(dto.cell_px, 1)),
    classes: base64ToBytes(dto.classes, width * height),
    elevation: base64ToBytes(dto.elevation, width * height),
    peakM: finiteOr(dto.peak_m, 0),
    roads: Array.isArray(dto.roads) ? dto.roads.filter((r) => Array.isArray(r) && r.length >= 4) : [],
    towns: Array.isArray(dto.towns) ? dto.towns.filter((t) => t && Number.isFinite(t.x) && Number.isFinite(t.y)) : [],
    kmPerPx: kmPerPx !== null && kmPerPx > 0 ? kmPerPx : null,
    latTop: finiteOr(dto.lat_top, null),
    latBottom: finiteOr(dto.lat_bottom, null),
    world: dto.world && Number.isFinite(dto.world.temperature) && Number.isFinite(dto.world.rainfall) ? { temperature: dto.world.temperature, rainfall: dto.world.rainfall } : null,
  };
}

// ---------------------------------------------------------------------------------------------
// Terrain info

export interface TerrainInfo {
  label: string;
  /** Muted CSS colour for the terrain bar. */
  colour: string;
  /** Multiplier on a land pace's km per day (5e difficult terrain halves). 0 = not walkable. */
  speed: number;
  /** Base chance of an encounter per day, 0..1. */
  danger: number;
  /** `env:` tags for the random-table match. */
  env: string[];
}

export const TERRAIN_INFO: Record<TerrainClass, TerrainInfo> = {
  road: { label: 'Road', colour: '#c9a56a', speed: 1, danger: 0.08, env: ['env:road'] },
  plains: { label: 'Open country', colour: '#a9b872', speed: 1, danger: 0.15, env: ['env:plains', 'env:grassland'] },
  steppe: { label: 'Grassland', colour: '#bdb377', speed: 1, danger: 0.15, env: ['env:grassland'] },
  land: { label: 'Wilds', colour: '#9a9a78', speed: 0.9, danger: 0.2, env: ['env:wilderness'] },
  forest: { label: 'Forest', colour: '#4f7a4a', speed: 0.5, danger: 0.3, env: ['env:forest'] },
  jungle: { label: 'Jungle', colour: '#2f6a3c', speed: 0.33, danger: 0.4, env: ['env:jungle', 'env:forest'] },
  hills: { label: 'Hills', colour: '#9c8a62', speed: 0.66, danger: 0.25, env: ['env:hills'] },
  mountains: { label: 'Mountains', colour: '#7d746b', speed: 0.33, danger: 0.35, env: ['env:mountain'] },
  marsh: { label: 'Marsh', colour: '#6f8f7a', speed: 0.5, danger: 0.35, env: ['env:swamp'] },
  desert: { label: 'Desert', colour: '#d8c08a', speed: 0.66, danger: 0.25, env: ['env:desert'] },
  snow: { label: 'Snow and ice', colour: '#dfe6ea', speed: 0.5, danger: 0.3, env: ['env:arctic'] },
  sea: { label: 'Sea', colour: '#5f7f9c', speed: 0, danger: 0.15, env: ['env:sea', 'env:coast'] },
  fresh: { label: 'Lake or river', colour: '#7fa3b8', speed: 0, danger: 0.12, env: ['env:river'] },
};

// ---------------------------------------------------------------------------------------------
// Lookups

/** Integer hash -> [0, 1). */
export function hash01(seed: number, n: number): number {
  let h = Math.imul((seed | 0) ^ 0x5bd1e995, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h ^ Math.imul(n | 0, 0x9e3779b1), 0xc2b2ae35);
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function cellIndex(grid: TerrainGrid, x: number, y: number): number {
  const cx = Math.floor(x / grid.cellPx);
  const cy = Math.floor(y / grid.cellPx);
  if (!(cx >= 0 && cy >= 0 && cx < grid.width && cy < grid.height)) return -1;
  return cy * grid.width + cx;
}

/** The terrain class at an image px (out of range = sea). The road override is NOT applied here. */
export function terrainAt(grid: TerrainGrid, x: number, y: number): TerrainClass {
  const i = cellIndex(grid, x, y);
  if (i < 0) return 'sea';
  return TERRAIN_CLASSES[grid.classes[i]] ?? 'land';
}

/** Metres at an image px (0 off the grid). */
export function elevationAt(grid: TerrainGrid, x: number, y: number): number {
  const i = cellIndex(grid, x, y);
  return i < 0 ? 0 : (grid.elevation[i] / 255) * grid.peakM;
}

/** Latitude of an image row, or null when the map does not know. */
export function latitudeAt(grid: TerrainGrid, y: number): number | null {
  if (grid.latTop === null || grid.latBottom === null) return null;
  const t = Math.min(1, Math.max(0, y / (grid.height * grid.cellPx)));
  return grid.latTop + (grid.latBottom - grid.latTop) * t;
}

/** Image px of the map's long edge. */
function longEdgePx(grid: TerrainGrid): number {
  return Math.max(grid.width, grid.height) * grid.cellPx;
}

/** Km per image px, or the nominal guess (1000 km across the long edge) when the map has no scale. */
export function effectiveKmPerPx(grid: TerrainGrid): number {
  return grid.kmPerPx ?? 1000 / longEdgePx(grid);
}

const ROAD_MASKS = new WeakMap<TerrainGrid, Uint8Array>();

/** Road tolerance in cells: max(2 cells, 1.5 km), capped at 6 cells so a town-scale map does not
 * call everything a road. */
function roadToleranceCells(grid: TerrainGrid): number {
  const kmPerCell = effectiveKmPerPx(grid) * grid.cellPx;
  return Math.min(6, Math.max(2, 1.5 / kmPerCell));
}

function roadMask(grid: TerrainGrid): Uint8Array {
  const cached = ROAD_MASKS.get(grid);
  if (cached) return cached;
  const { width: W, height: H, cellPx } = grid;
  const mask = new Uint8Array(W * H);
  const tol = roadToleranceCells(grid);
  for (const road of grid.roads) {
    for (let i = 0; i + 3 < road.length; i += 2) {
      const ax = road[i] / cellPx, ay = road[i + 1] / cellPx, bx = road[i + 2] / cellPx, by = road[i + 3] / cellPx;
      if (![ax, ay, bx, by].every(Number.isFinite)) continue;
      const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - tol)), x1 = Math.min(W - 1, Math.ceil(Math.max(ax, bx) + tol));
      const y0 = Math.max(0, Math.floor(Math.min(ay, by) - tol)), y1 = Math.min(H - 1, Math.ceil(Math.max(ay, by) + tol));
      const dx = bx - ax, dy = by - ay;
      const len2 = dx * dx + dy * dy;
      for (let cy = y0; cy <= y1; cy++) {
        for (let cx = x0; cx <= x1; cx++) {
          const px = cx + 0.5, py = cy + 0.5;
          const t = len2 > 0 ? Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
          const ex = ax + dx * t - px, ey = ay + dy * t - py;
          if (ex * ex + ey * ey <= tol * tol) mask[cy * W + cx] = 1;
        }
      }
    }
  }
  ROAD_MASKS.set(grid, mask);
  return mask;
}

/** Whether an image px is on (within ~max(2 cells, 1.5 km) of) a road. */
export function onRoad(grid: TerrainGrid, x: number, y: number): boolean {
  if (!grid.roads.length) return false;
  const i = cellIndex(grid, x, y);
  return i >= 0 && roadMask(grid)[i] === 1;
}

/** Km to the nearest town (nominal km on a map with no scale); Infinity when the map has none. */
export function distanceToTownKm(grid: TerrainGrid, x: number, y: number): number {
  let best = Infinity;
  for (const t of grid.towns) {
    const d = Math.hypot(t.x - x, t.y - y);
    if (d < best) best = d;
  }
  return best === Infinity ? best : best * effectiveKmPerPx(grid);
}

// ---------------------------------------------------------------------------------------------
// Route geometry

export function routeLengthPx(route: readonly number[]): number {
  let len = 0;
  for (let i = 0; i + 3 < route.length; i += 2) len += Math.hypot(route[i + 2] - route[i], route[i + 3] - route[i + 1]);
  return len;
}

/** The point `distPx` along the route (clamped to its ends). */
export function pointAtDistance(route: readonly number[], distPx: number): { x: number; y: number } {
  if (route.length < 2) return { x: 0, y: 0 };
  let left = Math.max(0, distPx);
  for (let i = 0; i + 3 < route.length; i += 2) {
    const seg = Math.hypot(route[i + 2] - route[i], route[i + 3] - route[i + 1]);
    if (left <= seg && seg > 0) {
      const t = left / seg;
      return { x: route[i] + (route[i + 2] - route[i]) * t, y: route[i + 1] + (route[i + 3] - route[i + 1]) * t };
    }
    left -= seg;
  }
  return { x: route[route.length - 2], y: route[route.length - 1] };
}

/** The travelled part of the route, up to `distPx`, as a flat array (for the trail). */
export function partialRoute(route: readonly number[], distPx: number): number[] {
  if (route.length < 2) return [];
  const out = [route[0], route[1]];
  let left = Math.max(0, distPx);
  for (let i = 0; i + 3 < route.length; i += 2) {
    const seg = Math.hypot(route[i + 2] - route[i], route[i + 3] - route[i + 1]);
    if (left >= seg) {
      out.push(route[i + 2], route[i + 3]);
      left -= seg;
      continue;
    }
    if (left > 0) {
      const t = left / seg;
      out.push(route[i] + (route[i + 2] - route[i]) * t, route[i + 1] + (route[i + 3] - route[i + 1]) * t);
    }
    break;
  }
  return out;
}

/** How far along the route (px) the party is `dayFloat` days into the plan (0 = the start; 1.5 =
 * half way through day 2). */
export function distanceAtDay(route: readonly number[], plan: TravelPlan, dayFloat: number): number {
  const total = routeLengthPx(route);
  if (!(plan.km > 0) || total <= 0) return 0;
  let km = 0;
  const whole = Math.floor(Math.max(0, dayFloat));
  for (let i = 0; i < plan.dayList.length && i < whole; i++) km += plan.dayList[i].km;
  const cur = plan.dayList[whole];
  if (cur) km += cur.km * (Math.max(0, dayFloat) - whole);
  return Math.min(total, (km / plan.km) * total);
}

// ---------------------------------------------------------------------------------------------
// The plan

interface Piece {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  km: number;
  time: number;
  cls: TerrainClass;
}

const EPS = 1e-9;

function mixOf(km: Map<TerrainClass, number>): Array<{ terrain: TerrainClass; share: number }> {
  let total = 0;
  for (const v of km.values()) total += v;
  if (total <= 0) return [];
  return [...km.entries()]
    .map(([terrain, v]) => ({ terrain, share: v / total }))
    .filter((m) => m.share > 0)
    .sort((a, b) => b.share - a.share || TERRAIN_ORDER.indexOf(a.terrain) - TERRAIN_ORDER.indexOf(b.terrain));
}

const TERRAIN_ORDER: TerrainClass[] = ['road', ...TERRAIN_CLASSES];

function dayText(mix: Array<{ terrain: TerrainClass; share: number }>): string {
  if (!mix.length) return '';
  const first = TERRAIN_INFO[mix[0].terrain].label;
  const second = mix[1] && mix[1].share >= 0.15 ? TERRAIN_INFO[mix[1].terrain].label.toLowerCase() : null;
  return second ? `${first}, ${second}` : first;
}

function emptyPlan(pace: TravelPace, seed: number, warning: string): TravelPlan {
  return { pace, km: 0, days: 0, mix: [], dayList: [], warnings: [warning], encounterCount: 0, seed };
}

/** Cuts a route (flat image px) into travel days at `pace` over the terrain grid. */
export function planTravel(grid: TerrainGrid, route: readonly number[], pace: TravelPace, opts: { seed: number }): TravelPlan {
  const seed = opts.seed | 0;
  const info = paceInfo(pace);
  const pts = route.length - (route.length % 2);
  if (pts < 4 || routeLengthPx(route.slice(0, pts)) <= 0) return emptyPlan(info.id, seed, 'Draw a route of at least two points.');
  const warnings: string[] = [];
  if (grid.kmPerPx === null) warnings.push('No scale on this map - distances are a guess');
  const kmPerPx = effectiveKmPerPx(grid);
  const boat = paceInfo('boat');
  const walk = paceInfo('normal');
  const step = Math.max(1e-6, grid.cellPx * 0.5);
  let boatOnLand = false;
  let landOnSea = false;

  // 1. Sample the route into pieces of ~half a cell.
  const pieces: Piece[] = [];
  for (let i = 0; i + 3 < pts; i += 2) {
    const x0 = route[i], y0 = route[i + 1], x1 = route[i + 2], y1 = route[i + 3];
    const len = Math.hypot(x1 - x0, y1 - y0);
    if (!(len > 0)) continue;
    const n = Math.max(1, Math.ceil(len / step));
    for (let k = 0; k < n; k++) {
      const ax = x0 + ((x1 - x0) * k) / n, ay = y0 + ((y1 - y0) * k) / n;
      const bx = x0 + ((x1 - x0) * (k + 1)) / n, by = y0 + ((y1 - y0) * (k + 1)) / n;
      const mx = (ax + bx) / 2, my = (ay + by) / 2;
      let cls = terrainAt(grid, mx, my);
      if (info.medium === 'land' && cls !== 'sea' && onRoad(grid, mx, my)) cls = 'road';
      const km = (len / n) * kmPerPx;
      let kmPerDay: number;
      const water = cls === 'sea' || cls === 'fresh';
      if (info.medium === 'air') kmPerDay = info.kmPerDay;
      else if (info.medium === 'water') {
        if (water) kmPerDay = info.kmPerDay;
        else {
          boatOnLand = true;
          kmPerDay = walk.kmPerDay * TERRAIN_INFO[cls].speed;
        }
      } else if (water) {
        if (cls === 'sea') landOnSea = true;
        kmPerDay = boat.kmPerDay;
      } else kmPerDay = info.kmPerDay * TERRAIN_INFO[cls].speed;
      pieces.push({ ax, ay, bx, by, km, time: km / Math.max(1e-6, kmPerDay), cls });
    }
  }
  if (boatOnLand) warnings.push("A boat can't cross land - those stretches are counted at walking pace");
  if (landOnSea) warnings.push('The route crosses open water - add a boat');

  // 2. Cut into days by accumulated time.
  interface Acc { from: { x: number; y: number }; to: { x: number; y: number }; km: Map<TerrainClass, number>; mid: { x: number; y: number } | null; total: number }
  const days: Acc[] = [];
  const newDay = (x: number, y: number): Acc => ({ from: { x, y }, to: { x, y }, km: new Map(), mid: null, total: 0 });
  let cur = newDay(pieces[0].ax, pieces[0].ay);
  let dayLeft = 1;
  const totalKm = new Map<TerrainClass, number>();
  let totalTime = 0;
  const addKm = (acc: Acc, cls: TerrainClass, km: number, x: number, y: number) => {
    acc.km.set(cls, (acc.km.get(cls) ?? 0) + km);
    acc.total += km;
    acc.to = { x, y };
  };
  for (const p of pieces) {
    totalKm.set(p.cls, (totalKm.get(p.cls) ?? 0) + p.km);
    totalTime += p.time;
    let t0 = 0; // fraction of the piece already used
    let timeLeft = p.time;
    while (timeLeft > dayLeft + EPS) {
      const f = t0 + (dayLeft / p.time);
      const cx = p.ax + (p.bx - p.ax) * f, cy = p.ay + (p.by - p.ay) * f;
      addKm(cur, p.cls, p.km * (f - t0), cx, cy);
      days.push(cur);
      cur = newDay(cx, cy);
      timeLeft -= dayLeft;
      t0 = f;
      dayLeft = 1;
    }
    addKm(cur, p.cls, p.km * (1 - t0), p.bx, p.by);
    dayLeft -= timeLeft;
  }
  if (cur.total > EPS || !days.length) days.push(cur);

  // 3. Describe each day.
  const isLand = info.medium === 'land';
  const dayList: TravelDay[] = days.map((d, i) => {
    const mix = mixOf(d.km);
    let base = 0;
    for (const m of mix) base += TERRAIN_INFO[m.terrain].danger * m.share;
    const roadShare = mix.find((m) => m.terrain === 'road')?.share ?? 0;
    const mx = (d.from.x + d.to.x) / 2, my = (d.from.y + d.to.y) / 2;
    const townKm = distanceToTownKm(grid, mx, my);
    const remote = townKm === Infinity ? 0.5 : Math.min(1, townKm / 100);
    const offRoad = isLand ? 1 - roadShare : 0.5;
    const danger = Math.min(0.6, base * (0.5 + 0.5 * offRoad + 0.6 * remote));
    const main = mix.find((m) => m.terrain !== 'road')?.terrain ?? mix[0]?.terrain ?? 'road';
    const env = [...TERRAIN_INFO[main].env];
    return {
      index: i + 1,
      from: d.from,
      to: d.to,
      km: d.total,
      mix,
      text: dayText(mix),
      danger: Math.round(danger * 1000) / 1000,
      encounter: hash01(seed, i + 1) < danger,
      env,
    };
  });
  let km = 0;
  for (const v of totalKm.values()) km += v;
  return {
    pace: info.id,
    km,
    days: Math.max(1, Math.ceil(totalTime - 1e-6)),
    mix: mixOf(totalKm),
    dayList,
    warnings,
    encounterCount: dayList.filter((d) => d.encounter).length,
    seed,
  };
}
