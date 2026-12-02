/** Plan 12 S6 (R3, RR28): roads take the easiest route - a minimum spanning tree over each
 * settlement's nearest neighbours (weighted by the terrain along the way) plus a few short loops,
 * each laid by A* on a travel-cost grid where existing road is cheap, so roads merge into trunks.
 * Sea lanes join ports over the sea, cheaper downwind, never over land. Pure. */
import { cellDist, DX8, DY8, type Grid, nb, PathFinder, pathToPolylines, segmentOk, simplify } from './grid';
import { B_ALPINE, B_DESERT, B_ICE, B_MANGROVE, B_SWAMP, type Terrain } from './sites';
import type { Road, RoadClass, SeaLane, Settlement } from './types';

/** Travel cost per land cell (Infinity on sea, lakes and outside the area). */
export function travelCost(t: Terrain): Float32Array {
  const { g, input } = t;
  const c = new Float32Array(g.n);
  for (let i = 0; i < g.n; i++) {
    if (!t.isLand[i]) {
      c[i] = Infinity;
      continue;
    }
    const sl = Math.min(2.5, t.slope[i] / 25);
    let v = 1 + sl * sl;
    const e = input.elevM[i];
    if (e > 1800) v += (e - 1800) / 400;
    v += (input.forest[i] / 255) * 1.2;
    const b = input.biome[i];
    if (b === B_SWAMP || b === B_MANGROVE) v += 2.5;
    else if (b === B_DESERT) v += 1;
    else if (b === B_ICE) v += 6;
    else if (b === B_ALPINE) v += 2;
    const r = input.river[i];
    if (r > 0) v += r >= 120 ? 5 : r >= 60 ? 2 : 0.8;
    c[i] = v;
  }
  return c;
}

const CLASS_RANK: Record<RoadClass, number> = { highway: 3, road: 2, track: 1 };
const REUSE: Record<RoadClass, number> = { highway: 0.3, road: 0.4, track: 0.6 };

export interface RoadNet {
  roads: Road[];
  /** Best road class per cell (0 none, 1 track, 2 road, 3 highway). */
  roadCls: Uint8Array;
  /** Laid paths (cells) with their class, for chokepoints. */
  paths: Array<{ cells: number[]; class: RoadClass; from: number; to: number }>;
  /** Roads meeting at each settlement. */
  degree: number[];
}

const isMajor = (s: Settlement): boolean => s.tier === 'capital' || s.tier === 'city';

function roadClass(a: Settlement, b: Settlement): RoadClass {
  if (isMajor(a) && isMajor(b)) return 'highway';
  if (a.tier === 'village' || b.tier === 'village') return 'track';
  return 'road';
}

export function buildRoads(t: Terrain, sites: Settlement[], cells: number[], cost: Float32Array, pf: PathFinder): RoadNet {
  const g = t.g;
  const n = sites.length;
  const roadCls = new Uint8Array(g.n);
  const degree = new Array<number>(n).fill(0);
  const net: RoadNet = { roads: [], roadCls, paths: [], degree };
  if (n < 2) return net;

  // candidate links: each settlement's 4 nearest on the same landmass
  const K = 4;
  const seen = new Set<number>();
  const cand: Array<{ a: number; b: number; w: number; d: number }> = [];
  for (let a = 0; a < n; a++) {
    const ca = t.comp[cells[a]];
    const near: Array<[number, number]> = [];
    for (let b = 0; b < n; b++) {
      if (b === a || t.comp[cells[b]] !== ca) continue;
      near.push([cellDist(g, cells[a], cells[b]), b]);
    }
    near.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    for (let k = 0; k < Math.min(K, near.length); k++) {
      const b = near[k][1];
      const key = a < b ? a * n + b : b * n + a;
      if (seen.has(key)) continue;
      seen.add(key);
      const d = near[k][0];
      cand.push({ a: Math.min(a, b), b: Math.max(a, b), w: d * lineCost(g, cost, cells[a], cells[b]), d });
    }
  }
  cand.sort((x, y) => x.w - y.w || x.a - y.a || x.b - y.b);

  // Kruskal
  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const adj: Array<Array<[number, number]>> = Array.from({ length: n }, () => []);
  const links: Array<{ a: number; b: number; w: number }> = [];
  const rest: typeof cand = [];
  for (const e of cand) {
    const ra = find(e.a);
    const rb = find(e.b);
    if (ra === rb) {
      rest.push(e);
      continue;
    }
    parent[ra] = rb;
    links.push(e);
    adj[e.a].push([e.b, e.w]);
    adj[e.b].push([e.a, e.w]);
  }
  // a few loops: a short link whose way round through the network is much longer
  const extra = Math.ceil(n / 6);
  let added = 0;
  for (const e of rest) {
    if (added >= extra) break;
    if (graphDist(adj, e.a, e.b, e.w * 2.5) > e.w * 2.2) {
      links.push(e);
      adj[e.a].push([e.b, e.w]);
      adj[e.b].push([e.a, e.w]);
      added++;
    }
  }

  // lay them, most important first, so lesser roads join the trunks
  const order = links.map((e) => ({ ...e, cls: roadClass(sites[e.a], sites[e.b]) }));
  order.sort((x, y) => CLASS_RANK[y.cls] - CLASS_RANK[x.cls] || x.w - y.w || x.a - y.a || x.b - y.b);
  const mult = new Float32Array(g.n).fill(1);
  const pass = (c: number): boolean => t.input.land[c] === 1;
  let rid = 0;
  for (const e of order) {
    const path = pf.find(cells[e.a], cells[e.b], cost, { mult, hScale: 0.9, maxVisit: 60000 });
    if (!path) continue;
    degree[e.a]++;
    degree[e.b]++;
    const rank = CLASS_RANK[e.cls];
    for (const c of path) {
      if (roadCls[c] < rank) roadCls[c] = rank;
      if (mult[c] > REUSE[e.cls]) mult[c] = REUSE[e.cls];
    }
    net.paths.push({ cells: path, class: e.cls, from: e.a, to: e.b });
    const id = `r${rid++}`;
    pathToPolylines(g, path).forEach((pl, k) => {
      const pts = simplify(pl, 0.6 * Math.min(g.sx, g.sy), (x0, y0, x1, y1) => segmentOk(g, x0, y0, x1, y1, pass));
      if (pts.length >= 4) net.roads.push({ id: k ? `${id}${String.fromCharCode(97 + k)}` : id, points: pts, class: e.cls, from: sites[e.a].id, to: sites[e.b].id });
    });
  }
  return net;
}

/** Straight-line mean cost (sea along the way counts 4x: the road must go round). */
function lineCost(g: Grid, cost: Float32Array, a: number, b: number): number {
  const ax = a % g.w;
  const ay = (a / g.w) | 0;
  let dx = (b % g.w) - ax;
  if (g.wrapX) {
    if (dx > g.w / 2) dx -= g.w;
    else if (dx < -g.w / 2) dx += g.w;
  }
  const dy = ((b / g.w) | 0) - ay;
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy))));
  let sum = 0;
  for (let s = 0; s <= steps; s++) {
    let x = Math.round(ax + (dx * s) / steps);
    const y = Math.round(ay + (dy * s) / steps);
    x = ((x % g.w) + g.w) % g.w;
    const c = cost[y * g.w + x];
    sum += c === Infinity ? 4 * 3 : c;
  }
  return sum / (steps + 1);
}

/** Shortest distance a -> b in a small weighted graph, giving up past `cap`. */
function graphDist(adj: Array<Array<[number, number]>>, a: number, b: number, cap: number): number {
  const dist = new Map<number, number>([[a, 0]]);
  const open: Array<[number, number]> = [[0, a]];
  while (open.length) {
    let bi = 0;
    for (let k = 1; k < open.length; k++) if (open[k][0] < open[bi][0] || (open[k][0] === open[bi][0] && open[k][1] < open[bi][1])) bi = k;
    const [d, u] = open[bi];
    open.splice(bi, 1);
    if (u === b) return d;
    if (d > cap) return Infinity;
    if (d > (dist.get(u) ?? Infinity)) continue;
    for (const [v, w] of adj[u]) {
      const nd = d + w;
      if (nd < (dist.get(v) ?? Infinity)) {
        dist.set(v, nd);
        open.push([nd, v]);
      }
    }
  }
  return Infinity;
}

// ------------------------------------------------------------------------------ sea lanes

/** The sea cell a port's lane starts from (nearest 4-adjacent, then within 2). */
function portSea(t: Terrain, cell: number): number {
  const g = t.g;
  for (let d = 0; d < 4; d++) {
    const j = nb(g, cell, d);
    if (j >= 0 && t.input.land[j] === 0) return j;
  }
  for (let d = 0; d < 8; d++) {
    const j = nb(g, cell, d);
    if (j < 0) continue;
    for (let e = 0; e < 4; e++) {
      const k = nb(g, j, e);
      if (k >= 0 && t.input.land[k] === 0) return k;
    }
  }
  return -1;
}

export function buildSeaLanes(t: Terrain, sites: Settlement[], cells: number[], pf: PathFinder): SeaLane[] {
  const { g, input } = t;
  const ports: number[] = [];
  // fishing villages do not run sea lanes
  for (let k = 0; k < sites.length; k++) if (sites[k].port && sites[k].tier !== 'village') ports.push(k);
  if (ports.length < 2) return [];
  const sea = new Float32Array(g.n);
  for (let i = 0; i < g.n; i++) sea[i] = input.land[i] !== 0 ? Infinity : t.seaToLand[i] <= 1 ? 1.4 : 1;
  const start = ports.map((p) => portSea(t, cells[p]));
  const maxD = Math.max(20, g.w * 0.3);

  const pairs: Array<[number, number, number]> = [];
  const seen = new Set<number>();
  const addPair = (a: number, b: number, d: number): void => {
    const x = Math.min(a, b);
    const y = Math.max(a, b);
    const key = x * ports.length + y;
    if (seen.has(key)) return;
    seen.add(key);
    pairs.push([x, y, d]);
  };
  const count = new Array<number>(ports.length).fill(0);
  for (let a = 0; a < ports.length; a++) {
    if (start[a] < 0) continue;
    let bOther = -1;
    let dOther = Infinity;
    let bKing = -1;
    let dKing = Infinity;
    for (let b = 0; b < ports.length; b++) {
      if (b === a || start[b] < 0) continue;
      const d = cellDist(g, cells[ports[a]], cells[ports[b]]);
      if (d > maxD) continue;
      const sa = sites[ports[a]];
      const sb = sites[ports[b]];
      if (t.comp[cells[ports[a]]] !== t.comp[cells[ports[b]]] && (d < dOther || (d === dOther && b < bOther))) {
        dOther = d;
        bOther = b;
      }
      if (sa.kingdom !== sb.kingdom && (d < dKing || (d === dKing && b < bKing))) {
        dKing = d;
        bKing = b;
      }
    }
    if (bOther >= 0) addPair(a, bOther, dOther);
    if (bKing >= 0) addPair(a, bKing, dKing);
  }
  pairs.sort((x, y) => x[2] - y[2] || x[0] - y[0] || x[1] - y[1]);

  const wind = (y: number, d: number): number => {
    const u = input.windU[y] ?? 0;
    const v = -(input.windV[y] ?? 0);
    const dx = DX8[d];
    const dy = DY8[d];
    const len = d >= 4 ? 1.41421356 : 1;
    return 1 - (0.25 * (dx * u + dy * v)) / len;
  };
  const pass = (c: number): boolean => input.land[c] === 0;
  const out: SeaLane[] = [];
  let lid = 0;
  for (const [a, b] of pairs) {
    if (out.length >= Math.min(200, Math.max(4, Math.ceil(ports.length * 0.8)))) break;
    if (count[a] >= 2 || count[b] >= 2) continue;
    const path = pf.find(start[a], start[b], sea, { dirFactor: wind, hScale: 0.85, maxVisit: 80000 });
    if (!path) continue;
    count[a]++;
    count[b]++;
    const id = `l${lid++}`;
    pathToPolylines(g, path).forEach((pl, k) => {
      const pts = simplify(pl, 0.8 * Math.min(g.sx, g.sy), (x0, y0, x1, y1) => segmentOk(g, x0, y0, x1, y1, pass));
      if (pts.length >= 4) out.push({ id: k ? `${id}${String.fromCharCode(97 + k)}` : id, points: pts, from: sites[ports[a]].id, to: sites[ports[b]].id });
    });
  }
  return out;
}
