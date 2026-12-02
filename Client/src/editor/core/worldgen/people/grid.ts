/** Plan 12 S6: the people stage's shared grid maths - hashing, neighbours (wrapping on globes),
 * distances, a binary heap, Dijkstra and A*. Pure; + - * / sqrt floor imul only. */
import { cosT } from '../../props/math';
import type { PeopleInput } from './types';

// ------------------------------------------------------------------------------ hashing

export function hash(a: number, b: number, seed: number): number {
  let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}
export const rnd = (a: number, b: number, seed: number): number => hash(a, b, seed) / 4294967296;

export const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);

// ------------------------------------------------------------------------------ grid

/** Nominal width of a flat map without units: a kingdom-to-continent sized sheet. */
export const NOMINAL_FLAT_WIDTH_KM = 2000;

export interface Grid {
  w: number;
  h: number;
  n: number;
  wrapX: boolean;
  /** Image px per cell. */
  sx: number;
  sy: number;
  /** Horizontal km factor per row (cos latitude on globes, 1 on flat maps). */
  cosLat: Float32Array;
  /** km per cell, north-south (nominal when the map has no km). */
  cellKm: number;
  kmKnown: boolean;
  /** Map width in km (nominal when unknown). */
  widthKm: number;
}

export function makeGrid(input: PeopleInput): Grid {
  const { w, h } = input;
  const sx = input.canvas.width / w;
  const sy = input.canvas.height / h;
  const cosLat = new Float32Array(h);
  const sphere = input.projection === 'sphere';
  for (let y = 0; y < h; y++) cosLat[y] = sphere ? Math.max(0.05, cosT((input.lat[y] ?? 0) / 360)) : 1;
  const kmKnown = !!(input.kmPerPx && input.kmPerPx > 0);
  const widthKm = kmKnown ? (input.kmPerPx as number) * input.canvas.width : NOMINAL_FLAT_WIDTH_KM;
  const cellKm = kmKnown ? (input.kmPerPx as number) * sy : widthKm / w;
  return { w, h, n: w * h, wrapX: input.wrapX, sx, sy, cosLat, cellKm, kmKnown, widthKm };
}

export const DX8 = [1, 0, -1, 0, 1, -1, -1, 1];
export const DY8 = [0, 1, 0, -1, 1, 1, -1, -1];

/** Neighbour of cell i in direction d (0..3 orthogonal, 4..7 diagonal), -1 off the map. */
export function nb(g: Grid, i: number, d: number): number {
  const y = (i / g.w) | 0;
  let x = i - y * g.w + DX8[d];
  const ny = y + DY8[d];
  if (ny < 0 || ny >= g.h) return -1;
  if (x < 0 || x >= g.w) {
    if (!g.wrapX) return -1;
    x = x < 0 ? x + g.w : x - g.w;
  }
  return ny * g.w + x;
}

/** Signed x difference b - a in cells, the short way round on globes. */
export function dxWrap(g: Grid, ax: number, bx: number): number {
  let dx = bx - ax;
  if (g.wrapX) {
    if (dx > g.w / 2) dx -= g.w;
    else if (dx < -g.w / 2) dx += g.w;
  }
  return dx;
}

/** Distance in north-south cell units (x scaled by cos latitude on globes). */
export function cellDist(g: Grid, a: number, b: number): number {
  const ay = (a / g.w) | 0;
  const by = (b / g.w) | 0;
  const dx = dxWrap(g, a - ay * g.w, b - by * g.w) * g.cosLat[(ay + by) >> 1];
  const dy = by - ay;
  return Math.sqrt(dx * dx + dy * dy);
}

export const cellCx = (g: Grid, i: number): number => ((i % g.w) + 0.5) * g.sx;
export const cellCy = (g: Grid, i: number): number => (((i / g.w) | 0) + 0.5) * g.sy;

/** Image px -> cell (wraps x on globes, clamps otherwise). */
export function cellAt(g: Grid, x: number, y: number): number {
  let gx = Math.floor(x / g.sx);
  let gy = Math.floor(y / g.sy);
  if (gy < 0) gy = 0;
  else if (gy >= g.h) gy = g.h - 1;
  if (g.wrapX) gx = ((gx % g.w) + g.w) % g.w;
  else if (gx < 0) gx = 0;
  else if (gx >= g.w) gx = g.w - 1;
  return gy * g.w + gx;
}

/** Cell area in km² (canvas px² when the map has no km). */
export function cellArea(g: Grid, input: PeopleInput, row: number): number {
  if (!g.kmKnown) return g.sx * g.sy;
  const k = input.kmPerPx as number;
  return g.sx * k * g.sy * k * g.cosLat[row];
}

// ------------------------------------------------------------------------------ heap

export class Heap {
  keys: Float64Array;
  vals: Int32Array;
  size = 0;
  constructor(cap = 1024) {
    this.keys = new Float64Array(cap);
    this.vals = new Int32Array(cap);
  }
  clear(): void {
    this.size = 0;
  }
  push(v: number, k: number): void {
    if (this.size === this.keys.length) {
      const nk = new Float64Array(this.size * 2);
      nk.set(this.keys);
      const nv = new Int32Array(this.size * 2);
      nv.set(this.vals);
      this.keys = nk;
      this.vals = nv;
    }
    let i = this.size++;
    const keys = this.keys;
    const vals = this.vals;
    while (i > 0) {
      const p = (i - 1) >> 1;
      // ties broken by value so the order is total (determinism does not hinge on push order)
      if (keys[p] < k || (keys[p] === k && vals[p] <= v)) break;
      keys[i] = keys[p];
      vals[i] = vals[p];
      i = p;
    }
    keys[i] = k;
    vals[i] = v;
  }
  /** Key of the top (call before pop). */
  topKey(): number {
    return this.keys[0];
  }
  pop(): number {
    const keys = this.keys;
    const vals = this.vals;
    const top = vals[0];
    const n = --this.size;
    if (n > 0) {
      const k = keys[n];
      const v = vals[n];
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && (keys[c + 1] < keys[c] || (keys[c + 1] === keys[c] && vals[c + 1] < vals[c]))) c++;
        if (k < keys[c] || (k === keys[c] && v <= vals[c])) break;
        keys[i] = keys[c];
        vals[i] = vals[c];
        i = c;
      }
      keys[i] = k;
      vals[i] = v;
    }
    return top;
  }
}

// ------------------------------------------------------------------------------ step lengths

/** Length of a step in direction d from row y (north-south cell units). */
export function stepLen(g: Grid, y: number, d: number): number {
  const c = g.cosLat[y];
  if (d === 1 || d === 3) return 1;
  if (d === 0 || d === 2) return c;
  return Math.sqrt(c * c + 1);
}

// ------------------------------------------------------------------------------ Dijkstra

export interface FloodResult {
  dist: Float64Array;
  label: Int32Array;
}

/** Multi-source Dijkstra over per-cell costs (Infinity = blocked); edge = mean of the two cells x the
 * step length. `allowed(cell, label)` can restrict a label to part of the map. Cells beyond `reach`
 * stay -1. Diagonals never cut a blocked corner. */
export function flood(g: Grid, seeds: Array<{ cell: number; label: number }>, cost: Float32Array, reach = Infinity, allowed?: (cell: number, label: number) => boolean): FloodResult {
  const dist = new Float64Array(g.n).fill(Infinity);
  const label = new Int32Array(g.n).fill(-1);
  const done = new Uint8Array(g.n);
  const heap = new Heap(g.n);
  for (const s of seeds) {
    if (s.cell < 0 || dist[s.cell] === 0) continue;
    dist[s.cell] = 0;
    label[s.cell] = s.label;
    heap.push(s.cell, 0);
  }
  const w = g.w;
  while (heap.size) {
    const kd = heap.topKey();
    const i = heap.pop();
    if (done[i] || kd > dist[i]) continue;
    done[i] = 1;
    const L = label[i];
    const y = (i / w) | 0;
    const ci = cost[i];
    for (let d = 0; d < 8; d++) {
      const j = nb(g, i, d);
      if (j < 0 || done[j]) continue;
      const cj = cost[j];
      if (cj === Infinity) continue;
      if (d >= 4) {
        const a = nb(g, i, DX8[d] > 0 ? 0 : 2);
        const b = nb(g, i, DY8[d] > 0 ? 1 : 3);
        if (a < 0 || b < 0 || cost[a] === Infinity || cost[b] === Infinity) continue;
      }
      if (allowed && !allowed(j, L)) continue;
      const nd = kd + (ci + cj) * 0.5 * stepLen(g, y, d);
      if (nd > reach) continue;
      if (nd < dist[j]) {
        dist[j] = nd;
        label[j] = L;
        heap.push(j, nd);
      }
    }
  }
  return { dist, label };
}

// ------------------------------------------------------------------------------ A*

export class PathFinder {
  private g: Grid;
  private gs: Float64Array;
  private stamp: Int32Array;
  private from: Int32Array;
  private closed: Int32Array;
  private gen = 0;
  private heap: Heap;
  constructor(g: Grid) {
    this.g = g;
    this.gs = new Float64Array(g.n);
    this.stamp = new Int32Array(g.n);
    this.from = new Int32Array(g.n);
    this.closed = new Int32Array(g.n);
    this.heap = new Heap(4096);
  }

  /** Least-cost path a -> b (cells, a first) or null. `mult(i)` scales a cell's cost (road reuse),
   * `dirFactor(y, d)` scales a step by its direction (sea lanes downwind). `hScale` = heuristic
   * cost per cell unit (greedy above the true minimum - fast, deterministic, near-optimal).
   * `maxVisit` bounds the work. */
  find(a: number, b: number, cost: Float32Array, opts: { mult?: Float32Array; dirFactor?: (y: number, d: number) => number; hScale: number; maxVisit: number }): number[] | null {
    const g = this.g;
    if (a === b) return [a];
    if (cost[a] === Infinity || cost[b] === Infinity) return null;
    const gen = ++this.gen;
    const { gs, stamp, from, closed, heap } = this;
    heap.clear();
    const w = g.w;
    const bx = b % w;
    const by = (b / w) | 0;
    const mult = opts.mult;
    const hS = opts.hScale;
    const hOf = (i: number): number => {
      const iy = (i / w) | 0;
      const dx = dxWrap(g, i - iy * w, bx) * g.cosLat[(iy + by) >> 1];
      const dy = by - iy;
      return Math.sqrt(dx * dx + dy * dy) * hS;
    };
    gs[a] = 0;
    stamp[a] = gen;
    from[a] = -1;
    heap.push(a, hOf(a));
    let visits = 0;
    while (heap.size) {
      const i = heap.pop();
      if (closed[i] === gen) continue;
      closed[i] = gen;
      if (i === b) break;
      if (++visits > opts.maxVisit) return null;
      const y = (i / w) | 0;
      const gi = gs[i];
      const ci = mult ? cost[i] * mult[i] : cost[i];
      for (let d = 0; d < 8; d++) {
        const j = nb(g, i, d);
        if (j < 0 || closed[j] === gen) continue;
        const cj0 = cost[j];
        if (cj0 === Infinity) continue;
        if (d >= 4) {
          const p = nb(g, i, DX8[d] > 0 ? 0 : 2);
          const q = nb(g, i, DY8[d] > 0 ? 1 : 3);
          if (p < 0 || q < 0 || cost[p] === Infinity || cost[q] === Infinity) continue;
        }
        const cj = mult ? cj0 * mult[j] : cj0;
        let step = (ci + cj) * 0.5 * stepLen(g, y, d);
        if (opts.dirFactor) step *= opts.dirFactor(y, d);
        const ng = gi + step;
        if (stamp[j] !== gen || ng < gs[j]) {
          stamp[j] = gen;
          gs[j] = ng;
          from[j] = i;
          heap.push(j, ng + hOf(j));
        }
      }
    }
    if (closed[b] !== gen) return null;
    const out: number[] = [];
    for (let c = b; c >= 0; c = from[c]) out.push(c);
    out.reverse();
    return out;
  }
}

// ------------------------------------------------------------------------------ point index

/** Bucketed points (cells) for "is anything within r" checks. */
export class PointIndex {
  private g: Grid;
  private B: number;
  private bw: number;
  private bh: number;
  private buckets: number[][];
  constructor(g: Grid, bucket = 8) {
    this.g = g;
    this.B = bucket;
    this.bw = Math.ceil(g.w / bucket);
    this.bh = Math.ceil(g.h / bucket);
    this.buckets = Array.from({ length: this.bw * this.bh }, () => []);
  }
  add(cell: number): void {
    const x = cell % this.g.w;
    const y = (cell / this.g.w) | 0;
    this.buckets[((y / this.B) | 0) * this.bw + ((x / this.B) | 0)].push(cell);
  }
  /** Nearest distance (cell units) to any point within r, else Infinity. */
  nearest(cell: number, r: number): number {
    const g = this.g;
    const x = cell % g.w;
    const y = (cell / g.w) | 0;
    const rx = Math.ceil(r / Math.max(0.05, g.cosLat[y]) / this.B);
    const ry = Math.ceil(r / this.B);
    const bx0 = (x / this.B) | 0;
    const by0 = (y / this.B) | 0;
    let best = Infinity;
    const span = Math.min(rx, this.bw);
    for (let by = by0 - ry; by <= by0 + ry; by++) {
      if (by < 0 || by >= this.bh) continue;
      for (let k = -span; k <= span; k++) {
        let bx = bx0 + k;
        if (bx < 0 || bx >= this.bw) {
          if (!g.wrapX) continue;
          bx = ((bx % this.bw) + this.bw) % this.bw;
          if (Math.abs(k) > this.bw / 2 + 1) continue;
        }
        for (const c of this.buckets[by * this.bw + bx]) {
          const d = cellDist(g, cell, c);
          if (d < best) best = d;
        }
      }
    }
    return best <= r ? best : Infinity;
  }
}

// ------------------------------------------------------------------------------ polylines

/** Douglas-Peucker on flat [x, y, ...]; `ok(x0, y0, x1, y1)` must accept a collapsed segment (keeps a
 * road off the sea, a lane off the land). Always keeps both ends. */
export function simplify(pts: number[], eps: number, ok?: (x0: number, y0: number, x1: number, y1: number) => boolean): number[] {
  const n = pts.length >> 1;
  if (n <= 2) return pts.slice();
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack: number[] = [0, n - 1];
  while (stack.length) {
    const b = stack.pop() as number;
    const a = stack.pop() as number;
    if (b - a < 2) continue;
    const ax = pts[2 * a];
    const ay = pts[2 * a + 1];
    const ex = pts[2 * b] - ax;
    const ey = pts[2 * b + 1] - ay;
    const L = Math.sqrt(ex * ex + ey * ey) || 1;
    let best = -1;
    let bi = -1;
    for (let k = a + 1; k < b; k++) {
      const px = pts[2 * k] - ax;
      const py = pts[2 * k + 1] - ay;
      const d = Math.abs(px * ey - py * ex) / L;
      if (d > best) {
        best = d;
        bi = k;
      }
    }
    if (best <= eps && (!ok || ok(ax, ay, pts[2 * b], pts[2 * b + 1]))) continue;
    if (best <= eps) bi = (a + b) >> 1;
    keep[bi] = 1;
    stack.push(a, bi, bi, b);
  }
  const out: number[] = [];
  for (let k = 0; k < n; k++) if (keep[k]) out.push(pts[2 * k], pts[2 * k + 1]);
  return out;
}

/** Douglas-Peucker on a CLOSED ring (no repeated first point): split at the point farthest from the
 * first, simplify both halves. */
export function simplifyRing(pts: number[], eps: number): number[] {
  const n = pts.length >> 1;
  if (n <= 3) return pts.slice();
  let far = 1;
  let fd = -1;
  for (let k = 1; k < n; k++) {
    const dx = pts[2 * k] - pts[0];
    const dy = pts[2 * k + 1] - pts[1];
    const d = dx * dx + dy * dy;
    if (d > fd) {
      fd = d;
      far = k;
    }
  }
  const a = simplify(pts.slice(0, 2 * far + 2), eps);
  const b = simplify(pts.slice(2 * far).concat([pts[0], pts[1]]), eps);
  return a.concat(b.slice(2, b.length - 2));
}

/** Path cells -> image px polylines, split where a globe path crosses the seam. */
export function pathToPolylines(g: Grid, cells: number[]): number[][] {
  const out: number[][] = [];
  let cur: number[] = [];
  let px = -1;
  for (const c of cells) {
    const x = c % g.w;
    if (px >= 0 && Math.abs(x - px) > g.w / 2) {
      if (cur.length >= 4) out.push(cur);
      cur = [];
    }
    cur.push((x + 0.5) * g.sx, (((c / g.w) | 0) + 0.5) * g.sy);
    px = x;
  }
  if (cur.length >= 4) out.push(cur);
  return out;
}

/** Does the straight segment (image px) stay on cells where `pass(cell)`? Sampled at 1/4 cell. */
export function segmentOk(g: Grid, x0: number, y0: number, x1: number, y1: number, pass: (cell: number) => boolean): boolean {
  const dx = (x1 - x0) / g.sx;
  const dy = (y1 - y0) / g.sy;
  const steps = Math.max(1, Math.ceil(Math.sqrt(dx * dx + dy * dy) * 4));
  for (let s = 0; s <= steps; s++) {
    const t = s / steps;
    if (!pass(cellAt(g, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t))) return false;
  }
  return true;
}
