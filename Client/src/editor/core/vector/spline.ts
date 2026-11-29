/** Spline and polyline maths for paths (Phase 5): centripetal Catmull-Rom sampling, arc length,
 * even resampling, nearest point. Points are FLAT image-px arrays `[x0, y0, x1, y1, ...]`.
 *
 * Deterministic: only + - * / and sqrt (IEEE-exact), never sin/pow, so geometry - and the golden
 * hashes over it - is the same on every machine. Pure; `spline.test.ts`. */

export interface SplineSamples {
  /** Flat sample points; the first is control point 0, and each control point is hit exactly. */
  xy: number[];
  /** seg[i] = which control segment sample i lies on (segment k runs control k -> k+1, the last
   * one of a closed path wraps to 0). Path edit uses it to map a click to an insert index. */
  seg: number[];
}

const EPS = 1e-4;

/** Number of control points in a flat array. */
export const pointCount = (points: readonly number[]): number => points.length >> 1;

/** Sample a Catmull-Rom spline through every control point (centripetal, alpha 0.5: no cusps or
 * self-loops on uneven spacing). `step` is the target spacing in px between samples. `sharp` =
 * straight segments (the polyline itself, still subdivided to `step`). Open ends are extended by
 * reflection, so the curve leaves the end points along the first / last chord. */
export function sampleSpline(points: readonly number[], closed = false, step = 4, sharp = false): SplineSamples {
  const n = pointCount(points);
  const xy: number[] = [];
  const seg: number[] = [];
  if (n === 0) return { xy, seg };
  if (n === 1) return { xy: [points[0], points[1]], seg: [0] };
  const px = (i: number) => points[2 * i];
  const py = (i: number) => points[2 * i + 1];
  const segs = closed ? n : n - 1;
  for (let k = 0; k < segs; k++) {
    const i1 = k;
    const i2 = (k + 1) % n;
    const x1 = px(i1), y1 = py(i1), x2 = px(i2), y2 = py(i2);
    let x0: number, y0: number, x3: number, y3: number;
    if (closed) {
      const i0 = (k - 1 + n) % n;
      const i3 = (k + 2) % n;
      x0 = px(i0); y0 = py(i0); x3 = px(i3); y3 = py(i3);
    } else {
      if (k > 0) { x0 = px(k - 1); y0 = py(k - 1); } else { x0 = 2 * x1 - x2; y0 = 2 * y1 - y2; }
      if (k + 2 < n) { x3 = px(k + 2); y3 = py(k + 2); } else { x3 = 2 * x2 - x1; y3 = 2 * y2 - y1; }
    }
    const chord = Math.sqrt((x2 - x1) * (x2 - x1) + (y2 - y1) * (y2 - y1));
    // A curved segment is longer than its chord; 1.25x covers ordinary bends.
    const steps = Math.max(1, Math.min(512, Math.ceil((chord * (sharp ? 1 : 1.25)) / Math.max(0.25, step))));
    xy.push(x1, y1);
    seg.push(k);
    if (sharp || chord < EPS) {
      for (let s = 1; s < steps; s++) {
        const t = s / steps;
        xy.push(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t);
        seg.push(k);
      }
      continue;
    }
    const k01 = Math.max(EPS, Math.sqrt(Math.sqrt((x1 - x0) * (x1 - x0) + (y1 - y0) * (y1 - y0))));
    const k12 = Math.max(EPS, Math.sqrt(chord));
    const k23 = Math.max(EPS, Math.sqrt(Math.sqrt((x3 - x2) * (x3 - x2) + (y3 - y2) * (y3 - y2))));
    const t0 = 0, t1 = k01, t2 = t1 + k12, t3 = t2 + k23;
    for (let s = 1; s < steps; s++) {
      const t = t1 + ((t2 - t1) * s) / steps;
      const a1x = ((t1 - t) * x0 + (t - t0) * x1) / (t1 - t0);
      const a1y = ((t1 - t) * y0 + (t - t0) * y1) / (t1 - t0);
      const a2x = ((t2 - t) * x1 + (t - t1) * x2) / (t2 - t1);
      const a2y = ((t2 - t) * y1 + (t - t1) * y2) / (t2 - t1);
      const a3x = ((t3 - t) * x2 + (t - t2) * x3) / (t3 - t2);
      const a3y = ((t3 - t) * y2 + (t - t2) * y3) / (t3 - t2);
      const b1x = ((t2 - t) * a1x + (t - t0) * a2x) / (t2 - t0);
      const b1y = ((t2 - t) * a1y + (t - t0) * a2y) / (t2 - t0);
      const b2x = ((t3 - t) * a2x + (t - t1) * a3x) / (t3 - t1);
      const b2y = ((t3 - t) * a2y + (t - t1) * a3y) / (t3 - t1);
      xy.push(((t2 - t) * b1x + (t - t1) * b2x) / (t2 - t1), ((t2 - t) * b1y + (t - t1) * b2y) / (t2 - t1));
      seg.push(k);
    }
  }
  if (!closed) {
    xy.push(px(n - 1), py(n - 1));
    seg.push(Math.max(0, n - 2));
  }
  return { xy, seg };
}

/** Cumulative arc length at each sample (cum[0] = 0). Closed: one extra entry for the closing
 * segment back to sample 0 (so the last entry is the loop's total length). */
export function cumulativeLengths(xy: readonly number[], closed = false): number[] {
  const n = xy.length >> 1;
  const cum: number[] = new Array(n + (closed && n > 1 ? 1 : 0));
  if (n === 0) return [];
  cum[0] = 0;
  for (let i = 1; i < n; i++) {
    const dx = xy[2 * i] - xy[2 * i - 2];
    const dy = xy[2 * i + 1] - xy[2 * i - 1];
    cum[i] = cum[i - 1] + Math.sqrt(dx * dx + dy * dy);
  }
  if (closed && n > 1) {
    const dx = xy[0] - xy[2 * n - 2];
    const dy = xy[1] - xy[2 * n - 1];
    cum[n] = cum[n - 1] + Math.sqrt(dx * dx + dy * dy);
  }
  return cum;
}

export function polylineLength(xy: readonly number[], closed = false): number {
  const c = cumulativeLengths(xy, closed);
  return c.length ? c[c.length - 1] : 0;
}

/** Points every `spacing` px along the polyline (first and, for open lines, last point kept).
 * Closed: evenly spaced round the loop, without repeating the first point at the end. */
export function resampleEven(xy: readonly number[], spacing: number, closed = false): number[] {
  const n = xy.length >> 1;
  if (n < 2) return xy.slice();
  const cum = cumulativeLengths(xy, closed);
  const total = cum[cum.length - 1];
  if (total <= 0) return [xy[0], xy[1]];
  const count = Math.max(1, Math.round(total / Math.max(0.25, spacing)));
  const d = total / count;
  const out: number[] = [];
  let j = 0;
  const last = closed ? count - 1 : count;
  for (let s = 0; s <= last; s++) {
    const L = s === count ? total : s * d;
    while (j < cum.length - 2 && cum[j + 1] < L) j++;
    const i0 = j;
    const i1 = (j + 1) % n;
    const segLen = cum[j + 1] - cum[j];
    const t = segLen > 0 ? (L - cum[j]) / segLen : 0;
    out.push(xy[2 * i0] + (xy[2 * i1] - xy[2 * i0]) * t, xy[2 * i0 + 1] + (xy[2 * i1 + 1] - xy[2 * i0 + 1]) * t);
  }
  return out;
}

export interface NearestHit {
  /** Distance from the query point, px. */
  dist: number;
  /** The segment (sample i -> i+1) the nearest point lies on, and where on it (0..1). */
  i: number;
  t: number;
  x: number;
  y: number;
}

/** The point on the polyline nearest (x, y). Null for an empty line. */
export function nearestOnPolyline(xy: readonly number[], x: number, y: number, closed = false): NearestHit | null {
  const n = xy.length >> 1;
  if (n === 0) return null;
  if (n === 1) return { dist: Math.sqrt((xy[0] - x) ** 2 + (xy[1] - y) ** 2), i: 0, t: 0, x: xy[0], y: xy[1] };
  let best: NearestHit | null = null;
  let bestD2 = Infinity;
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const j = (i + 1) % n;
    const ax = xy[2 * i], ay = xy[2 * i + 1];
    const dx = xy[2 * j] - ax, dy = xy[2 * j + 1] - ay;
    const L2 = dx * dx + dy * dy;
    let t = L2 > 0 ? ((x - ax) * dx + (y - ay) * dy) / L2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const qx = ax + dx * t, qy = ay + dy * t;
    const d2 = (qx - x) * (qx - x) + (qy - y) * (qy - y);
    if (d2 < bestD2) {
      bestD2 = d2;
      best = { dist: 0, i, t, x: qx, y: qy };
    }
  }
  best!.dist = Math.sqrt(bestD2);
  return best;
}

/** Axis-aligned bounds of a flat point list, or null when empty. */
export function boundsOf(xy: readonly number[]): { minX: number; minY: number; maxX: number; maxY: number } | null {
  if (xy.length < 2) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < xy.length; i += 2) {
    const x = xy[i], y = xy[i + 1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

/** Douglas-Peucker: drop points within `tol` px of the simplified line. For freehand (drag)
 * input to the path tool, so a dragged road becomes a handful of editable control points. */
export function simplifyPolyline(xy: readonly number[], tol: number): number[] {
  const n = xy.length >> 1;
  if (n <= 2) return xy.slice();
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack: Array<[number, number]> = [[0, n - 1]];
  const tol2 = tol * tol;
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const ax = xy[2 * a], ay = xy[2 * a + 1];
    const dx = xy[2 * b] - ax, dy = xy[2 * b + 1] - ay;
    const L2 = dx * dx + dy * dy;
    let worst = -1, worstD2 = tol2;
    for (let i = a + 1; i < b; i++) {
      const px = xy[2 * i] - ax, py = xy[2 * i + 1] - ay;
      let d2: number;
      if (L2 === 0) d2 = px * px + py * py;
      else {
        const c = px * dy - py * dx;
        d2 = (c * c) / L2;
      }
      if (d2 > worstD2) {
        worstD2 = d2;
        worst = i;
      }
    }
    if (worst >= 0) {
      keep[worst] = 1;
      stack.push([a, worst], [worst, b]);
    }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(xy[2 * i], xy[2 * i + 1]);
  return out;
}
