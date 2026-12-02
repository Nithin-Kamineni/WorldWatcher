/** Plan 12 S13: grid -> wall geometry helpers shared by the dungeon and cave generators. Pure.
 *
 * - `regionWalls`: a W x H region grid (-1 = rock, >= 0 = a floor region id) -> wall polylines
 *   along every unit edge between a floor cell and a cell of another class (rock, another region,
 *   the map's outside), minus the `open` edges (doors, openings), merged into long polylines the
 *   way city/interior.ts `mergeWalls` does: maximal straight runs chained through vertices where
 *   exactly two runs meet.
 * - `traceLoops`: a binary grid -> closed boundary loops of the filled cells (cell edges, filled
 *   side kept on a fixed hand, so outer loops have negative shoelace area and holes positive),
 *   then `smoothLoop` (edge midpoints, collinear drop, Douglas-Peucker, Chaikin) for caves. */

// ------------------------------------------------------------------------------ edge keys

/** Horizontal unit edge on line y from x to x + 1 (0 <= x < W, 0 <= y <= H). */
export const hEdge = (W: number, x: number, y: number) => y * W + x;
/** Vertical unit edge on line x from y to y + 1 (0 <= x <= W, 0 <= y < H). */
export const vEdge = (W: number, x: number, y: number) => y * (W + 1) + x;

export interface OpenEdges {
  h: Set<number>;
  v: Set<number>;
}

export const emptyOpenEdges = (): OpenEdges => ({ h: new Set(), v: new Set() });

/** Mark the unit edge of a door / opening segment [x1, y1, x2, y2] (axis-aligned, length 1). */
export function openEdge(open: OpenEdges, W: number, p: readonly [number, number, number, number]): void {
  if (p[1] === p[3]) open.h.add(hEdge(W, Math.min(p[0], p[2]), p[1]));
  else open.v.add(vEdge(W, p[0], Math.min(p[1], p[3])));
}

/** Walls of a region grid. `sameClass(a, b)` says two (floor) region ids need no wall between them
 * (default: equal ids). Rock (-1) never gets a wall against rock. */
export function regionWalls(region: Int32Array, W: number, H: number, open: OpenEdges, sameClass: (a: number, b: number) => boolean = (a, b) => a === b): number[][] {
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= W || y >= H ? -1 : region[y * W + x]);
  const wallBetween = (a: number, b: number) => (a < 0 && b < 0 ? false : a < 0 || b < 0 ? true : !sameClass(a, b));
  const hOn = new Uint8Array(W * (H + 1));
  const vOn = new Uint8Array((W + 1) * H);
  for (let y = 0; y <= H; y++) {
    for (let x = 0; x < W; x++) {
      const k = hEdge(W, x, y);
      if (!open.h.has(k) && wallBetween(at(x, y - 1), at(x, y))) hOn[k] = 1;
    }
  }
  for (let y = 0; y < H; y++) {
    for (let x = 0; x <= W; x++) {
      const k = vEdge(W, x, y);
      if (!open.v.has(k) && wallBetween(at(x - 1, y), at(x, y))) vOn[k] = 1;
    }
  }
  return mergeRuns(hOn, vOn, W, H);
}

/** Unit edges -> maximal runs -> polylines chained through 2-run vertices (corners). */
function mergeRuns(hOn: Uint8Array, vOn: Uint8Array, W: number, H: number): number[][] {
  const runs: [number, number, number, number][] = [];
  for (let y = 0; y <= H; y++) {
    let start = -1;
    for (let x = 0; x <= W; x++) {
      const on = x < W && hOn[hEdge(W, x, y)] === 1;
      if (on && start < 0) start = x;
      if (!on && start >= 0) {
        runs.push([start, y, x, y]);
        start = -1;
      }
    }
  }
  for (let x = 0; x <= W; x++) {
    let start = -1;
    for (let y = 0; y <= H; y++) {
      const on = y < H && vOn[vEdge(W, x, y)] === 1;
      if (on && start < 0) start = y;
      if (!on && start >= 0) {
        runs.push([x, start, x, y]);
        start = -1;
      }
    }
  }
  const at = new Map<number, number[]>();
  const vk = (x: number, y: number) => y * (W + 1) + x;
  runs.forEach((r, i) => {
    for (const k of [vk(r[0], r[1]), vk(r[2], r[3])]) {
      const list = at.get(k);
      if (list) list.push(i);
      else at.set(k, [i]);
    }
  });
  const used: boolean[] = new Array(runs.length).fill(false);
  const other = (i: number, x: number, y: number): [number, number] => (runs[i][0] === x && runs[i][1] === y ? [runs[i][2], runs[i][3]] : [runs[i][0], runs[i][1]]);
  const walk = (from: number, x: number, y: number): number[] => {
    const pts: number[] = [];
    let cur = from;
    let px = x;
    let py = y;
    for (;;) {
      const list = at.get(vk(px, py)) as number[];
      if (list.length !== 2) break;
      const next = list[0] === cur ? list[1] : list[0];
      if (used[next]) break;
      used[next] = true;
      [px, py] = other(next, px, py);
      pts.push(px, py);
      cur = next;
    }
    return pts;
  };
  const out: number[][] = [];
  for (let i = 0; i < runs.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    const r = runs[i];
    const fwd = walk(i, r[2], r[3]);
    const bwd = walk(i, r[0], r[1]);
    const pts: number[] = [];
    for (let k = bwd.length - 2; k >= 0; k -= 2) pts.push(bwd[k], bwd[k + 1]);
    pts.push(r[0], r[1], r[2], r[3], ...fwd);
    out.push(pts);
  }
  return out;
}

// ------------------------------------------------------------------------------ loops

/** Closed boundary loops of the filled cells of a W x H grid (outside = empty), as vertex lists
 * in cell units (flat [x0, y0, ...], NOT repeating the first point). Each filled cell is walked in
 * the same turning sense, so an outer loop has negative `signedArea` and a hole positive. A vertex
 * with two outgoing edges (two cells touching only at a corner) turns the same way every time, so
 * the loops stay simple; callers that need one loop per region remove such pinches first. */
export function traceLoops(filled: Uint8Array, W: number, H: number): number[][] {
  const f = (x: number, y: number) => x >= 0 && y >= 0 && x < W && y < H && filled[y * W + x] === 1;
  // Directed edges keyed by start vertex; up to two per vertex.
  const VW = W + 1;
  const out1 = new Int32Array(VW * (H + 1)).fill(-1);
  const out2 = new Int32Array(VW * (H + 1)).fill(-1);
  const add = (sx: number, sy: number, ex: number, ey: number) => {
    const s = sy * VW + sx;
    const e = ey * VW + ex;
    if (out1[s] < 0) out1[s] = e;
    else out2[s] = e;
  };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (!f(x, y)) continue;
      if (!f(x, y - 1)) add(x + 1, y, x, y);
      if (!f(x, y + 1)) add(x, y + 1, x + 1, y + 1);
      if (!f(x - 1, y)) add(x, y, x, y + 1);
      if (!f(x + 1, y)) add(x + 1, y + 1, x + 1, y);
    }
  }
  const loops: number[][] = [];
  for (let s0 = 0; s0 < out1.length; s0++) {
    while (out1[s0] >= 0 || out2[s0] >= 0) {
      const pts: number[] = [];
      let s = s0;
      let prevDx = 0;
      let prevDy = 0;
      for (let guard = 0; guard < out1.length * 2; guard++) {
        let e: number;
        if (out1[s] >= 0 && out2[s] >= 0) {
          // Pinch: pick the edge turning the same way relative to how we arrived.
          const a = out1[s];
          const ax = (a % VW) - (s % VW);
          const ay = Math.floor(a / VW) - Math.floor(s / VW);
          const cross = prevDx * ay - prevDy * ax;
          if (cross > 0) {
            e = a;
            out1[s] = -1;
          } else {
            e = out2[s];
            out2[s] = -1;
          }
        } else if (out1[s] >= 0) {
          e = out1[s];
          out1[s] = -1;
        } else if (out2[s] >= 0) {
          e = out2[s];
          out2[s] = -1;
        } else break;
        pts.push(s % VW, Math.floor(s / VW));
        prevDx = (e % VW) - (s % VW);
        prevDy = Math.floor(e / VW) - Math.floor(s / VW);
        s = e;
        if (s === s0) break;
      }
      if (pts.length >= 6) loops.push(pts);
    }
  }
  return loops;
}

/** Shoelace sum / 2 of a closed vertex list (first point not repeated). */
export function signedArea(p: readonly number[]): number {
  let a = 0;
  const n = p.length;
  for (let i = 0; i < n; i += 2) {
    const j = (i + 2) % n;
    a += p[i] * p[j + 1] - p[j] * p[i + 1];
  }
  return a / 2;
}

/** Drop points that lie on the straight line between their neighbours (closed loop). */
export function dropCollinear(p: readonly number[], eps = 1e-9): number[] {
  const n = p.length / 2;
  if (n < 4) return p.slice();
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i + n - 1) % n;
    const b = (i + 1) % n;
    const cross = (p[2 * i] - p[2 * a]) * (p[2 * b + 1] - p[2 * a + 1]) - (p[2 * i + 1] - p[2 * a + 1]) * (p[2 * b] - p[2 * a]);
    if (Math.abs(cross) > eps) out.push(p[2 * i], p[2 * i + 1]);
  }
  return out.length >= 6 ? out : p.slice();
}

function perpDist2(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  if (l2 === 0) return (px - ax) * (px - ax) + (py - ay) * (py - ay);
  const c = (px - ax) * dy - (py - ay) * dx;
  return (c * c) / l2;
}

/** Douglas-Peucker on an open polyline, keeping first and last. */
function rdpOpen(p: readonly number[], tol2: number): number[] {
  const n = p.length / 2;
  if (n <= 2) return p.slice();
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length > 0) {
    const [a, b] = stack.pop() as [number, number];
    let best = -1;
    let bd = tol2;
    for (let i = a + 1; i < b; i++) {
      const d = perpDist2(p[2 * i], p[2 * i + 1], p[2 * a], p[2 * a + 1], p[2 * b], p[2 * b + 1]);
      if (d > bd) {
        bd = d;
        best = i;
      }
    }
    if (best >= 0) {
      keep[best] = 1;
      stack.push([a, best], [best, b]);
    }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(p[2 * i], p[2 * i + 1]);
  return out;
}

/** Douglas-Peucker on a closed loop: split at the point farthest from the first, simplify both
 * halves. Points `pin(x, y)` says must stay (map-border points) are always kept. */
export function rdpLoop(p: readonly number[], tol: number, pin?: (x: number, y: number) => boolean): number[] {
  const n = p.length / 2;
  if (n <= 4) return p.slice();
  // Split the loop at pinned points (and at index 0 / the farthest point) into open chains.
  const cuts: number[] = [0];
  let far = 0;
  let fd = -1;
  for (let i = 1; i < n; i++) {
    const dx = p[2 * i] - p[0];
    const dy = p[2 * i + 1] - p[1];
    const d = dx * dx + dy * dy;
    if (d > fd) {
      fd = d;
      far = i;
    }
  }
  for (let i = 1; i < n; i++) if (i === far || (pin && pin(p[2 * i], p[2 * i + 1]))) cuts.push(i);
  const out: number[] = [];
  const tol2 = tol * tol;
  for (let c = 0; c < cuts.length; c++) {
    const a = cuts[c];
    const b = c + 1 < cuts.length ? cuts[c + 1] : n;
    const chain: number[] = [];
    for (let i = a; i <= b; i++) {
      const k = i % n;
      chain.push(p[2 * k], p[2 * k + 1]);
    }
    const s = rdpOpen(chain, tol2);
    for (let i = 0; i < s.length - 2; i++) out.push(s[i]);
  }
  return out.length >= 6 ? out : p.slice();
}

/** One Chaikin round on a closed loop. Points where `pin` holds are kept as they are (map edge). */
export function chaikinLoop(p: readonly number[], pin?: (x: number, y: number) => boolean): number[] {
  const n = p.length / 2;
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const ax = p[2 * i];
    const ay = p[2 * i + 1];
    const bx = p[2 * j];
    const by = p[2 * j + 1];
    if (pin && pin(ax, ay)) out.push(ax, ay);
    else out.push(0.75 * ax + 0.25 * bx, 0.75 * ay + 0.25 * by);
    if (!(pin && pin(bx, by))) out.push(0.25 * ax + 0.75 * bx, 0.25 * ay + 0.75 * by);
  }
  return out;
}

/** A traced cell loop -> a smooth outline in squares: edge midpoints (45 degree steps), collinear
 * points dropped, Douglas-Peucker at `tol` squares, `rounds` of Chaikin, rounded to 1/1000. */
export function smoothLoop(loop: readonly number[], cellsPerSq: number, tol: number, rounds: number, pin?: (x: number, y: number) => boolean): number[] {
  const n = loop.length / 2;
  let p: number[] = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    p.push((loop[2 * i] + loop[2 * j]) / (2 * cellsPerSq), (loop[2 * i + 1] + loop[2 * j + 1]) / (2 * cellsPerSq));
  }
  p = dropCollinear(p);
  p = rdpLoop(p, tol, pin);
  for (let r = 0; r < rounds; r++) p = chaikinLoop(p, pin);
  return p.map((v) => Math.round(v * 1000) / 1000);
}
