/** Coast snapping for territories (Phase 5, Plan/03 §7, WD "Calculate coast snapping"; decided
 * 2026-11-29: snap to the DISTANCE FIELD's zero contour - what the coastline is drawn from - not
 * to the land mask).
 *
 *   1. `traceContours(field)`: marching squares over the sampled signed field (+ = sea) at 0 ->
 *      coastline polylines in world px (closed loops; open where they leave the grid).
 *   2. `snapToCoast(contours, x, y, radius)`: the nearest contour point within `radius`.
 *   3. `coastPath(contours, a, b)`: the coastline between two snapped points, the shorter way round
 *      a loop - so a territory edge between two coast-snapped points follows the coast instead of
 *      cutting across the water or the land.
 *
 * Field layout: texel (i, j) is sampled at world ((i + 0.5) * s, (j + 0.5) * s), s =
 * `worldPerTexel` (the scene's 1:4 field: s = 4). Pure, no Pixi; `coastSnap.test.ts`. */

export interface CoastField {
  /** Signed world px, + = sea, - = land; row-major `width * height`. */
  data: Float32Array;
  width: number;
  height: number;
  worldPerTexel: number;
}

export interface Contour {
  /** World px, flat [x0, y0, ...]. A closed contour does NOT repeat its first point. */
  xy: Float64Array;
  closed: boolean;
  /** Cumulative arc length per point; closed: one extra entry = the full loop length. */
  cum: Float64Array;
  length: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface CoastContours {
  contours: Contour[];
  /** Coarse bucket grid over segments for fast nearest queries. */
  readonly cell: number;
  readonly buckets: Map<number, number[]>;
}

export interface CoastSnap {
  x: number;
  y: number;
  /** Index into `contours`. */
  contour: number;
  /** Arc-length position along the contour. */
  s: number;
  dist: number;
}

// ------------------------------------------------------------------------------ marching squares

/** Trace the zero contour of `field`. A texel is "land" when its value < 0. */
export function traceContours(field: CoastField): Contour[] {
  const { data, width: W, height: H, worldPerTexel: S } = field;
  // Edge ids: horizontal edge h(i,j) between texels (i,j)-(i+1,j) = 2*(j*W+i); vertical edge
  // v(i,j) between (i,j)-(i,j+1) = 2*(j*W+i)+1. Every crossed edge gets one point.
  const pointOf = new Map<number, number>();
  const px: number[] = [];
  const py: number[] = [];
  // Up to two neighbours per point (each edge borders at most two cells).
  const nb: number[] = [];
  const crossing = (id: number): number => {
    let p = pointOf.get(id);
    if (p !== undefined) return p;
    const k = id >> 1;
    const i = k % W;
    const j = (k - i) / W;
    const a = data[k];
    let x: number, y: number;
    if ((id & 1) === 0) {
      const b = data[k + 1];
      const t = a / (a - b);
      x = (i + 0.5 + t) * S;
      y = (j + 0.5) * S;
    } else {
      const b = data[k + W];
      const t = a / (a - b);
      x = (i + 0.5) * S;
      y = (j + 0.5 + t) * S;
    }
    p = px.length;
    px.push(x);
    py.push(y);
    nb.push(-1, -1);
    pointOf.set(id, p);
    return p;
  };
  const link = (ea: number, eb: number) => {
    const a = crossing(ea);
    const b = crossing(eb);
    if (nb[2 * a] < 0) nb[2 * a] = b;
    else nb[2 * a + 1] = b;
    if (nb[2 * b] < 0) nb[2 * b] = a;
    else nb[2 * b + 1] = a;
  };
  for (let j = 0; j < H - 1; j++) {
    const row = j * W;
    for (let i = 0; i < W - 1; i++) {
      const k = row + i;
      const tl = data[k] < 0 ? 1 : 0;
      const tr = data[k + 1] < 0 ? 1 : 0;
      const br = data[k + W + 1] < 0 ? 1 : 0;
      const bl = data[k + W] < 0 ? 1 : 0;
      const c = tl | (tr << 1) | (br << 2) | (bl << 3);
      if (c === 0 || c === 15) continue;
      const top = 2 * k;
      const left = 2 * k + 1;
      const bottom = 2 * (k + W);
      const right = 2 * (k + 1) + 1;
      switch (c) {
        case 1: case 14: link(top, left); break;
        case 2: case 13: link(top, right); break;
        case 4: case 11: link(right, bottom); break;
        case 8: case 7: link(bottom, left); break;
        case 3: case 12: link(left, right); break;
        case 6: case 9: link(top, bottom); break;
        case 5: case 10: {
          // Saddle: the centre's sign decides which corners join.
          const centreLand = (data[k] + data[k + 1] + data[k + W] + data[k + W + 1]) / 4 < 0;
          const tlLand = c === 5;
          if (centreLand === tlLand) {
            // tl and br connect through the centre: cut off tr and bl.
            link(top, right);
            link(bottom, left);
          } else {
            link(top, left);
            link(right, bottom);
          }
          break;
        }
      }
    }
  }
  // Walk the chains.
  const n = px.length;
  const seen = new Uint8Array(n);
  const out: Contour[] = [];
  const walk = (start: number): { pts: number[]; closed: boolean } => {
    const pts: number[] = [];
    let prev = -1;
    let cur = start;
    for (;;) {
      seen[cur] = 1;
      pts.push(cur);
      const a = nb[2 * cur];
      const b = nb[2 * cur + 1];
      const next = a !== prev && a >= 0 && !seen[a] ? a : b !== prev && b >= 0 && !seen[b] ? b : -1;
      if (next < 0) {
        const closed = pts.length > 2 && (a === start || b === start) && prev !== start;
        return { pts, closed };
      }
      prev = cur;
      cur = next;
    }
  };
  // Open chains first (start at an end: one neighbour), then the loops.
  for (let p = 0; p < n; p++) if (!seen[p] && (nb[2 * p] < 0 || nb[2 * p + 1] < 0)) out.push(makeContour(walk(p), px, py));
  for (let p = 0; p < n; p++) if (!seen[p]) out.push(makeContour(walk(p), px, py));
  return out.filter((c) => c.xy.length >= 4);
}

function makeContour(chain: { pts: number[]; closed: boolean }, px: number[], py: number[]): Contour {
  const m = chain.pts.length;
  const xy = new Float64Array(2 * m);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let q = 0; q < m; q++) {
    const x = px[chain.pts[q]];
    const y = py[chain.pts[q]];
    xy[2 * q] = x;
    xy[2 * q + 1] = y;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  const cum = new Float64Array(chain.closed ? m + 1 : m);
  for (let q = 1; q < cum.length; q++) {
    const a = q - 1;
    const b = q % m;
    cum[q] = cum[q - 1] + Math.hypot(xy[2 * b] - xy[2 * a], xy[2 * b + 1] - xy[2 * a + 1]);
  }
  return { xy, closed: chain.closed, cum, length: cum[cum.length - 1] ?? 0, minX, minY, maxX, maxY };
}

/** Contours plus a bucket index (cell = `cell` world px) over their segments. */
export function indexContours(contours: Contour[], cell = 64): CoastContours {
  const buckets = new Map<number, number[]>();
  const key = (cx: number, cy: number) => cy * 65536 + cx;
  contours.forEach((c, ci) => {
    const m = c.xy.length >> 1;
    const segs = c.closed ? m : m - 1;
    for (let q = 0; q < segs; q++) {
      const r = (q + 1) % m;
      const x0 = Math.floor(Math.min(c.xy[2 * q], c.xy[2 * r]) / cell);
      const x1 = Math.floor(Math.max(c.xy[2 * q], c.xy[2 * r]) / cell);
      const y0 = Math.floor(Math.min(c.xy[2 * q + 1], c.xy[2 * r + 1]) / cell);
      const y1 = Math.floor(Math.max(c.xy[2 * q + 1], c.xy[2 * r + 1]) / cell);
      for (let cy = y0; cy <= y1; cy++)
        for (let cx = x0; cx <= x1; cx++) {
          const k = key(cx, cy);
          let b = buckets.get(k);
          if (!b) buckets.set(k, (b = []));
          b.push(ci, q);
        }
    }
  });
  return { contours, cell, buckets };
}

/** The coastline of a field, ready for snapping. */
export function coastContours(field: CoastField): CoastContours {
  return indexContours(traceContours(field));
}

// ------------------------------------------------------------------------------ snap

/** Nearest point on any contour within `radius` world px of (x, y), or null. */
export function snapToCoast(cc: CoastContours, x: number, y: number, radius: number): CoastSnap | null {
  const { cell, buckets, contours } = cc;
  let best: CoastSnap | null = null;
  let bestD = radius;
  const cx0 = Math.floor((x - radius) / cell), cx1 = Math.floor((x + radius) / cell);
  const cy0 = Math.floor((y - radius) / cell), cy1 = Math.floor((y + radius) / cell);
  for (let cy = cy0; cy <= cy1; cy++)
    for (let cx = cx0; cx <= cx1; cx++) {
      const b = buckets.get(cy * 65536 + cx);
      if (!b) continue;
      for (let t = 0; t < b.length; t += 2) {
        const c = contours[b[t]];
        const q = b[t + 1];
        const m = c.xy.length >> 1;
        const r = (q + 1) % m;
        const ax = c.xy[2 * q], ay = c.xy[2 * q + 1];
        const dx = c.xy[2 * r] - ax, dy = c.xy[2 * r + 1] - ay;
        const l2 = dx * dx + dy * dy;
        const u = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2)) : 0;
        const px = ax + u * dx, py = ay + u * dy;
        const d = Math.hypot(px - x, py - y);
        if (d <= bestD) {
          bestD = d;
          best = { x: px, y: py, contour: b[t], s: c.cum[q] + u * (c.cum[q + 1] - c.cum[q]), dist: d };
        }
      }
    }
  return best;
}

/** The contour points strictly between snaps `a` and `b` (world px, flat), the shorter way round a
 * closed loop. Empty when they are on different contours (the edge stays straight). */
export function coastPath(cc: CoastContours, a: CoastSnap, b: CoastSnap): number[] {
  if (a.contour !== b.contour) return [];
  const c = cc.contours[a.contour];
  const m = c.xy.length >> 1;
  const out: number[] = [];
  const L = c.length;
  let forward = b.s >= a.s;
  if (c.closed) {
    const fwd = (((b.s - a.s) % L) + L) % L;
    forward = fwd <= L - fwd;
  }
  // Vertex q sits at cum[q]; walk the vertices strictly between a.s and b.s in that direction.
  const pos = (q: number) => c.cum[q];
  if (forward) {
    if (c.closed) {
      const fwd = (((b.s - a.s) % L) + L) % L;
      for (let q = 0; q < m; q++) {
        const d = (((pos(q) - a.s) % L) + L) % L;
        if (d > 1e-9 && d < fwd - 1e-9) out.push(d, q);
      }
    } else for (let q = 0; q < m; q++) if (pos(q) > a.s + 1e-9 && pos(q) < b.s - 1e-9) out.push(pos(q) - a.s, q);
  } else if (c.closed) {
    const back = (((a.s - b.s) % L) + L) % L;
    for (let q = 0; q < m; q++) {
      const d = (((a.s - pos(q)) % L) + L) % L;
      if (d > 1e-9 && d < back - 1e-9) out.push(d, q);
    }
  } else for (let q = 0; q < m; q++) if (pos(q) < a.s - 1e-9 && pos(q) > b.s + 1e-9) out.push(a.s - pos(q), q);
  // Sort by distance travelled from a.
  const order: Array<[number, number]> = [];
  for (let t = 0; t < out.length; t += 2) order.push([out[t], out[t + 1]]);
  order.sort((p, q) => p[0] - q[0]);
  const pts: number[] = [];
  for (const [, q] of order) pts.push(c.xy[2 * q], c.xy[2 * q + 1]);
  return pts;
}

/** Douglas-Peucker on an open flat polyline (keeps the ends). */
export function simplifyPolyline(points: readonly number[], tol: number): number[] {
  const n = points.length >> 1;
  if (n <= 2) return points.slice();
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack: Array<[number, number]> = [[0, n - 1]];
  while (stack.length) {
    const [i, j] = stack.pop()!;
    const ax = points[2 * i], ay = points[2 * i + 1];
    const dx = points[2 * j] - ax, dy = points[2 * j + 1] - ay;
    const l = Math.hypot(dx, dy);
    let worst = -1, wd = tol;
    for (let k = i + 1; k < j; k++) {
      const px = points[2 * k] - ax, py = points[2 * k + 1] - ay;
      const d = l > 0 ? Math.abs(px * dy - py * dx) / l : Math.hypot(px, py);
      if (d > wd) {
        wd = d;
        worst = k;
      }
    }
    if (worst >= 0) {
      keep[worst] = 1;
      stack.push([i, worst], [worst, j]);
    }
  }
  const out: number[] = [];
  for (let k = 0; k < n; k++) if (keep[k]) out.push(points[2 * k], points[2 * k + 1]);
  return out;
}

/** A territory outline from clicked points, some coast-snapped: between two consecutive snapped
 * points (and from the last back to the first) the coastline is inserted, simplified to `tol` px.
 * `snaps[i]` is the snap of point i or null. Returns flat points. */
export function expandCoastEdges(cc: CoastContours | null, points: readonly number[], snaps: ReadonlyArray<CoastSnap | null>, closed = true, tol = 0.75): number[] {
  const n = points.length >> 1;
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    out.push(points[2 * i], points[2 * i + 1]);
    const j = i + 1 < n ? i + 1 : closed && n > 2 ? 0 : -1;
    if (j < 0 || !cc) continue;
    const a = snaps[i];
    const b = snaps[j];
    if (!a || !b) continue;
    const mid = coastPath(cc, a, b);
    if (!mid.length) continue;
    const run = simplifyPolyline([a.x, a.y, ...mid, b.x, b.y], tol);
    for (let k = 2; k < run.length - 2; k++) out.push(run[k]);
  }
  return out;
}
