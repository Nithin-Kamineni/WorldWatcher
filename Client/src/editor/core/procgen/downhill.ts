/** "Click a source and the river runs downhill on its own" (Plan 12 refinement R3).
 *
 * A priority flood ("water filling") from the clicked source over a height grid: every cell
 * reached carries a LEVEL = max(level of the cell it came from, its own height), and the cell
 * with the lowest level is always taken next. Water therefore runs down the steepest-ending way
 * it can, fills a pit up to its lowest rim and spills out over it - no separate pit-filling pass.
 * Inside one level the LOWEST cell goes first, so on ground that falls away from the source (all
 * of it below the source's level) the course still picks its way down the slope and along the
 * valley floor instead of cutting straight across.
 * It stops at the first OUTLET it takes: the sea, another river or lake (the optional `joins`
 * mask - a tributary ends where it meets the main stream), or, on flat maps only, the map edge.
 * The path is the chain of parents from that outlet back to the source.
 *
 * After level and own height, the order is the distance walked (8-connected, diagonals x sqrt 2) and then
 * insertion order, so flat ground gives the shortest way to the outlet and a valley floor is
 * followed down the middle rather than in a staircase. Deterministic: no Math.random, no
 * floating trig - the same grid and source give the same course on any machine.
 *
 * Globe maps (`wrapX`): the grid wraps left-right, the poles are walls, and there is no map-edge
 * outlet. Path points are returned UNWRAPPED (consecutive cells never jump by a whole width), so
 * simplification works across the seam; `wrapPoints` folds them back into [0, W).
 *
 * Pure: no Editor, no React, no Pixi. The editor side (sampling the land / elevation /
 * freshwater stores into a grid) is applyDownhill.ts. */

export interface DownhillInput {
  /** Grid size in cells. */
  w: number;
  h: number;
  /** Height per cell (any scale; only the order matters). Row-major, w*h. */
  height: ArrayLike<number>;
  /** Non-zero = sea (an outlet). Row-major, w*h. */
  sea: ArrayLike<number>;
  /** Non-zero = existing freshwater (a river or lake): the course stops when it reaches one. */
  joins?: ArrayLike<number> | null;
  /** The grid wraps left-right (globe maps): no edge outlet in x, poles are walls. */
  wrapX?: boolean;
  /** Source cell. */
  sx: number;
  sy: number;
  /** Joins cells within this many cells (Chebyshev) of the source are ignored, so a source set
   * on (or right next to) water does not stop at once. Default 0. */
  ignoreJoinsRadius?: number;
}

export type DownhillOutcome =
  | { status: 'ok'; /** Cells, source first, outlet last; x unwrapped on globes. */ path: Array<{ x: number; y: number }>; outlet: 'sea' | 'join' | 'edge'; explored: number }
  | { status: 'sea' }
  | { status: 'no-outlet'; explored: number };

const DIAG = Math.SQRT2;
// dx, dy, step length. The order is fixed: it is part of the tie-break.
const NEIGHBOURS: ReadonlyArray<readonly [number, number, number]> = [
  [1, 0, 1],
  [0, 1, 1],
  [-1, 0, 1],
  [0, -1, 1],
  [1, 1, DIAG],
  [-1, 1, DIAG],
  [-1, -1, DIAG],
  [1, -1, DIAG],
];

/** A min-heap of entries keyed by (level, own height, dist, counter), parallel typed arrays, grown by doubling. */
class FloodHeap {
  private level = new Float64Array(1024);
  private own = new Float64Array(1024);
  private dist = new Float64Array(1024);
  private order = new Float64Array(1024);
  private cell = new Int32Array(1024);
  size = 0;

  private less(a: number, b: number): boolean {
    if (this.level[a] !== this.level[b]) return this.level[a] < this.level[b];
    if (this.own[a] !== this.own[b]) return this.own[a] < this.own[b];
    if (this.dist[a] !== this.dist[b]) return this.dist[a] < this.dist[b];
    return this.order[a] < this.order[b];
  }

  private swap(a: number, b: number): void {
    let t = this.level[a];
    this.level[a] = this.level[b];
    this.level[b] = t;
    t = this.own[a];
    this.own[a] = this.own[b];
    this.own[b] = t;
    t = this.dist[a];
    this.dist[a] = this.dist[b];
    this.dist[b] = t;
    t = this.order[a];
    this.order[a] = this.order[b];
    this.order[b] = t;
    const c = this.cell[a];
    this.cell[a] = this.cell[b];
    this.cell[b] = c;
  }

  private grow(): void {
    const n = this.level.length * 2;
    const g = <T extends Float64Array | Int32Array>(a: T, make: (n: number) => T): T => {
      const b = make(n);
      b.set(a);
      return b;
    };
    this.level = g(this.level, (k) => new Float64Array(k));
    this.own = g(this.own, (k) => new Float64Array(k));
    this.dist = g(this.dist, (k) => new Float64Array(k));
    this.order = g(this.order, (k) => new Float64Array(k));
    this.cell = g(this.cell, (k) => new Int32Array(k));
  }

  push(level: number, own: number, dist: number, order: number, cell: number): void {
    if (this.size === this.level.length) this.grow();
    let i = this.size++;
    this.level[i] = level;
    this.own[i] = own;
    this.dist[i] = dist;
    this.order[i] = order;
    this.cell[i] = cell;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!this.less(i, p)) break;
      this.swap(i, p);
      i = p;
    }
  }

  /** Pops the top; returns its cell and leaves its level / dist readable through `last*`. */
  lastLevel = 0;
  lastDist = 0;
  pop(): number {
    const cell = this.cell[0];
    this.lastLevel = this.level[0];
    this.lastDist = this.dist[0];
    const n = --this.size;
    if (n > 0) {
      this.level[0] = this.level[n];
      this.own[0] = this.own[n];
      this.dist[0] = this.dist[n];
      this.order[0] = this.order[n];
      this.cell[0] = this.cell[n];
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < n && this.less(l, m)) m = l;
        if (r < n && this.less(r, m)) m = r;
        if (m === i) break;
        this.swap(i, m);
        i = m;
      }
    }
    return cell;
  }
}

/** Trace the course water takes from (sx, sy) to the first outlet. */
export function traceDownhill(input: DownhillInput): DownhillOutcome {
  const { w, h, height, sea } = input;
  const wrap = !!input.wrapX;
  const sx = Math.max(0, Math.min(w - 1, Math.floor(input.sx)));
  const sy = Math.max(0, Math.min(h - 1, Math.floor(input.sy)));
  const start = sy * w + sx;
  if (sea[start]) return { status: 'sea' };
  const joins = input.joins ?? null;
  const ignoreR = Math.max(0, Math.floor(input.ignoreJoinsRadius ?? 0));
  const ignored = (x: number, y: number): boolean => {
    if (!ignoreR) return false;
    let dx = Math.abs(x - sx);
    if (wrap) dx = Math.min(dx, w - dx);
    return dx <= ignoreR && Math.abs(y - sy) <= ignoreR;
  };

  const n = w * h;
  const closed = new Uint8Array(n);
  const parent = new Int32Array(n).fill(-1);
  const bestLevel = new Float64Array(n).fill(Infinity);
  const bestDist = new Float64Array(n).fill(Infinity);
  const heap = new FloodHeap();
  let counter = 0;
  bestLevel[start] = height[start];
  bestDist[start] = 0;
  heap.push(height[start], height[start], 0, counter++, start);
  let explored = 0;

  while (heap.size) {
    const c = heap.pop();
    if (closed[c]) continue; // a stale duplicate
    closed[c] = 1;
    explored++;
    const cx = c % w;
    const cy = (c - cx) / w;
    if (c !== start) {
      let outlet: 'sea' | 'join' | 'edge' | null = null;
      if (sea[c]) outlet = 'sea';
      else if (joins && joins[c] && !ignored(cx, cy)) outlet = 'join';
      else if (!wrap && (cx === 0 || cy === 0 || cx === w - 1 || cy === h - 1)) outlet = 'edge';
      if (outlet) return { status: 'ok', path: walkBack(parent, c, w, wrap), outlet, explored };
    }
    const level = heap.lastLevel;
    const dist = heap.lastDist;
    for (const [dx, dy, len] of NEIGHBOURS) {
      let nx = cx + dx;
      const ny = cy + dy;
      if (ny < 0 || ny >= h) continue;
      if (nx < 0 || nx >= w) {
        if (!wrap) continue;
        nx = (nx + w) % w;
      }
      const k = ny * w + nx;
      if (closed[k]) continue;
      // The sea is always at the bottom: reaching it never raises the level.
      const own = sea[k] ? -Infinity : height[k];
      const nl = own > level ? own : level;
      const nd = dist + len;
      if (nl < bestLevel[k] || (nl === bestLevel[k] && nd < bestDist[k])) {
        bestLevel[k] = nl;
        bestDist[k] = nd;
        parent[k] = c;
        heap.push(nl, own, nd, counter++, k);
      }
    }
  }
  return { status: 'no-outlet', explored };
}

/** Parents back to the source, reversed (source first); x unwrapped on globes. */
function walkBack(parent: Int32Array, end: number, w: number, wrap: boolean): Array<{ x: number; y: number }> {
  const cells: number[] = [];
  for (let c = end; c >= 0; c = parent[c]) cells.push(c);
  cells.reverse();
  const out: Array<{ x: number; y: number }> = [];
  let prevX = 0;
  for (const c of cells) {
    let x = c % w;
    const y = (c - x) / w;
    if (wrap && out.length) {
      // Take the shorter way round from the previous cell.
      while (x - prevX > w / 2) x -= w;
      while (prevX - x > w / 2) x += w;
    }
    out.push({ x, y });
    prevX = x;
  }
  return out;
}

/** Douglas-Peucker: drop points within `tol` of the line through their neighbours. Ends kept. */
export function simplifyPath(points: ReadonlyArray<{ x: number; y: number }>, tol: number): Array<{ x: number; y: number }> {
  const n = points.length;
  if (n <= 2) return points.map((p) => ({ x: p.x, y: p.y }));
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack: Array<[number, number]> = [[0, n - 1]];
  const tol2 = tol * tol;
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const ax = points[a].x;
    const ay = points[a].y;
    const dx = points[b].x - ax;
    const dy = points[b].y - ay;
    const len2 = dx * dx + dy * dy;
    let best = -1;
    let bestD = tol2;
    for (let i = a + 1; i < b; i++) {
      const px = points[i].x - ax;
      const py = points[i].y - ay;
      let d2: number;
      if (len2 === 0) d2 = px * px + py * py;
      else {
        const t = Math.max(0, Math.min(1, (px * dx + py * dy) / len2));
        const ex = px - t * dx;
        const ey = py - t * dy;
        d2 = ex * ex + ey * ey;
      }
      if (d2 > bestD) {
        bestD = d2;
        best = i;
      }
    }
    if (best >= 0) {
      keep[best] = 1;
      stack.push([a, best], [best, b]);
    }
  }
  const out: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push({ x: points[i].x, y: points[i].y });
  return out;
}

/** Fold x into [0, width) (globe maps; the river rasteriser unwraps a course itself). */
export function wrapPoints(points: ReadonlyArray<{ x: number; y: number }>, width: number): Array<{ x: number; y: number }> {
  return points.map((p) => ({ x: ((p.x % width) + width) % width, y: p.y }));
}
