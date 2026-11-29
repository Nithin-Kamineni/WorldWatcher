/** Wall and door maths (Phase 7, Plan/03 §10): the pure half of the wall tool (W), edit wall
 * points (Shift+W), the door tool (D) and auto-walls. Points are FLAT image px, like every vector
 * item (`document/battle.ts`). A wall is an open polyline; a ROOM is a closed one, stored with its
 * first point repeated at the end (that is what the play map's line-of-sight sweep reads - it
 * has no `closed` flag), so `isClosedWall` is "first == last".
 *
 * No editor, no React, no Pixi; `walls.test.ts`. */
import type { GridSpec } from '../document/types';
import type { DoorItem, WallItem } from '../document/battle';
import { gridSnaps, snapPoint, type SnapTarget } from './snap';

type Grid = Pick<GridSpec, 'kind' | 'pxPerSquare' | 'offsetX' | 'offsetY'>;

/** Screen px: a vertex handle's hit radius (the overlay draws it this size). */
export const WALL_HANDLE_PX = 7;
/** Screen px: how close to a wall / door a click must be to hit it. */
export const WALL_HIT_PX = 6;
/** Screen px: a point snaps to an existing wall end within this (before the grid). */
export const WALL_END_SNAP_PX = 10;

const EPS = 1e-6;

export const pointsEqual = (ax: number, ay: number, bx: number, by: number, tol = 1e-6) => Math.abs(ax - bx) <= tol && Math.abs(ay - by) <= tol;

/** A room: the polyline returns to its start (3+ distinct points). */
export function isClosedWall(points: readonly number[]): boolean {
  const n = points.length;
  return n >= 8 && pointsEqual(points[0], points[1], points[n - 2], points[n - 1]);
}

/** Total length (image px). */
export function wallLength(points: readonly number[]): number {
  let L = 0;
  for (let i = 0; i + 3 < points.length; i += 2) L += Math.hypot(points[i + 2] - points[i], points[i + 3] - points[i + 1]);
  return L;
}

/** Drop consecutive duplicate points (a double click, a snap onto the last point). */
export function dedupeConsecutive(points: readonly number[], tol = 1e-6): number[] {
  const out: number[] = [];
  for (let i = 0; i + 1 < points.length; i += 2) {
    const n = out.length;
    if (n && pointsEqual(out[n - 2], out[n - 1], points[i], points[i + 1], tol)) continue;
    out.push(points[i], points[i + 1]);
  }
  return out;
}

// ------------------------------------------------------------------------------ snapping

export interface WallSnapContext {
  grid: Grid;
  /** Existing wall polylines whose END points attract (rooms' corners too). */
  walls: ReadonlyArray<{ points: readonly number[] }>;
  /** World px within which a wall end attracts. */
  endTol: number;
  /** Grid target: square corners by default; `edge` adds edge midpoints (half-square jogs). */
  target?: SnapTarget;
}

export interface WallSnap {
  x: number;
  y: number;
  /** What it snapped to (null = nothing: Alt, or no square grid). */
  to: 'wall' | 'grid' | null;
}

/** Where a wall point goes: an existing wall's end / vertex within `endTol`, else the grid
 * (always - walls live on the grid by default), else the raw point. `alt` = no snapping. */
export function snapWallPoint(x: number, y: number, ctx: WallSnapContext, alt = false): WallSnap {
  if (alt) return { x, y, to: null };
  let best: { x: number; y: number; d: number } | null = null;
  for (const w of ctx.walls) {
    const p = w.points;
    for (let i = 0; i + 1 < p.length; i += 2) {
      const d = Math.hypot(p[i] - x, p[i + 1] - y);
      if (d <= ctx.endTol && (!best || d < best.d)) best = { x: p[i], y: p[i + 1], d };
    }
  }
  if (best) return { x: best.x, y: best.y, to: 'wall' };
  if (gridSnaps(ctx.grid)) {
    const r = snapPoint(x, y, ctx.grid, ctx.target ?? 'vertex');
    if (r.snapped) return { x: r.x, y: r.y, to: 'grid' };
  }
  return { x, y, to: null };
}

/** Four corners of an axis-aligned box as a CLOSED wall polyline (the "rectangle room"). */
export function rectRoom(ax: number, ay: number, bx: number, by: number): number[] | null {
  const x0 = Math.min(ax, bx);
  const x1 = Math.max(ax, bx);
  const y0 = Math.min(ay, by);
  const y1 = Math.max(ay, by);
  if (x1 - x0 < EPS || y1 - y0 < EPS) return null;
  return [x0, y0, x1, y0, x1, y1, x0, y1, x0, y0];
}

// ------------------------------------------------------------------------------ nearest

export interface SegmentHit {
  /** Segment index: points i -> i+1. */
  seg: number;
  /** 0..1 along the segment. */
  t: number;
  x: number;
  y: number;
  dist: number;
}

/** The nearest point on a polyline. */
export function nearestSegment(points: readonly number[], x: number, y: number): SegmentHit | null {
  let best: SegmentHit | null = null;
  for (let i = 0; i + 3 < points.length; i += 2) {
    const ax = points[i];
    const ay = points[i + 1];
    const dx = points[i + 2] - ax;
    const dy = points[i + 3] - ay;
    const L2 = dx * dx + dy * dy;
    const t = L2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L2)) : 0;
    const px = ax + t * dx;
    const py = ay + t * dy;
    const d = Math.hypot(x - px, y - py);
    if (!best || d < best.dist) best = { seg: i >> 1, t, x: px, y: py, dist: d };
  }
  return best;
}

/** Index of the vertex within `tol` of (x, y), nearest first, or -1. A room's repeated last point
 * reports as vertex 0. */
export function hitVertex(points: readonly number[], x: number, y: number, tol: number): number {
  const closed = isClosedWall(points);
  const n = (points.length >> 1) - (closed ? 1 : 0);
  let best = -1;
  let bestD = tol;
  for (let i = 0; i < n; i++) {
    const d = Math.hypot(points[2 * i] - x, points[2 * i + 1] - y);
    if (d <= bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

// ------------------------------------------------------------------------------ point edits

/** Move vertex `index` (a room's first vertex moves its closing copy too). */
export function moveVertex(points: readonly number[], index: number, x: number, y: number): number[] {
  const out = points.slice();
  out[2 * index] = x;
  out[2 * index + 1] = y;
  if (index === 0 && isClosedWall(points)) {
    out[out.length - 2] = x;
    out[out.length - 1] = y;
  }
  return out;
}

/** Insert a vertex after segment `seg`'s start. */
export function insertVertex(points: readonly number[], seg: number, x: number, y: number): number[] {
  const out = points.slice();
  out.splice(2 * seg + 2, 0, x, y);
  return out;
}

/** Remove vertex `index`. Null when what's left is not a wall any more (an open wall keeps 2
 * points, a room 3 - below that the caller deletes the whole wall). */
export function removeVertex(points: readonly number[], index: number): number[] | null {
  const closed = isClosedWall(points);
  if (closed) {
    const ring = points.slice(0, -2);
    const n = ring.length >> 1;
    if (n <= 3) {
      // A triangle loses a corner: it becomes the open wall through the other two.
      if (n < 3) return null;
      ring.splice(2 * index, 2);
      return ring;
    }
    ring.splice(2 * index, 2);
    return [...ring, ring[0], ring[1]];
  }
  if (points.length <= 4) return null;
  const out = points.slice();
  out.splice(2 * index, 2);
  return out;
}

/** Split at vertex `index`: an open wall becomes two (null at an end point); a room opens there
 * into ONE open wall starting and ending at that vertex. */
export function splitAtVertex(points: readonly number[], index: number): number[][] | null {
  if (isClosedWall(points)) {
    const ring = points.slice(0, -2);
    const rotated = [...ring.slice(2 * index), ...ring.slice(0, 2 * index)];
    return [[...rotated, rotated[0], rotated[1]]];
  }
  const n = points.length >> 1;
  if (index <= 0 || index >= n - 1) return null;
  return [points.slice(0, 2 * index + 2), points.slice(2 * index)];
}

/** Split where segment `seg` passes nearest (x, y): a new vertex there, then `splitAtVertex`. */
export function splitAtPoint(points: readonly number[], x: number, y: number): number[][] | null {
  const hit = nearestSegment(points, x, y);
  if (!hit) return null;
  const n = points.length >> 1;
  // On (or next to) an existing vertex: split there.
  if (hit.t <= 1e-6) return splitAtVertex(points, hit.seg);
  if (hit.t >= 1 - 1e-6) return splitAtVertex(points, isClosedWall(points) && hit.seg + 1 === n - 1 ? 0 : hit.seg + 1);
  return splitAtVertex(insertVertex(points, hit.seg, hit.x, hit.y), hit.seg + 1);
}

export type WallEnd = 'start' | 'end';

const endPoint = (p: readonly number[], end: WallEnd): [number, number] => (end === 'start' ? [p[0], p[1]] : [p[p.length - 2], p[p.length - 1]]);

function reversed(p: readonly number[]): number[] {
  const out: number[] = [];
  for (let i = p.length - 2; i >= 0; i -= 2) out.push(p[i], p[i + 1]);
  return out;
}

/** Join two open walls at the given ends into one polyline (b's points follow a's end). Ends that
 * coincide weld into one point; otherwise a segment bridges them. When the result returns to its
 * start it is a room. */
export function joinWalls(a: readonly number[], endA: WallEnd, b: readonly number[], endB: WallEnd): number[] {
  const first = endA === 'end' ? a.slice() : reversed(a);
  const second = endB === 'start' ? b.slice() : reversed(b);
  const [ax, ay] = endPoint(first, 'end');
  if (pointsEqual(ax, ay, second[0], second[1], 1e-3)) second.splice(0, 2);
  return [...first, ...second];
}

/** The open wall end nearest (x, y) among `walls` (excluding `exclude`), within `tol`. */
export function nearestWallEnd(walls: ReadonlyArray<{ id: string; points: readonly number[] }>, x: number, y: number, tol: number, exclude?: string): { id: string; end: WallEnd; dist: number } | null {
  let best: { id: string; end: WallEnd; dist: number } | null = null;
  for (const w of walls) {
    if (w.id === exclude || isClosedWall(w.points)) continue;
    for (const end of ['start', 'end'] as const) {
      const [ex, ey] = endPoint(w.points, end);
      const d = Math.hypot(ex - x, ey - y);
      if (d <= tol && (!best || d < best.dist)) best = { id: w.id, end, dist: d };
    }
  }
  return best;
}

/** Translate every point. */
export function translatePoints(points: readonly number[], dx: number, dy: number): number[] {
  const out = points.slice();
  for (let i = 0; i + 1 < out.length; i += 2) {
    out[i] += dx;
    out[i + 1] += dy;
  }
  return out;
}

// ------------------------------------------------------------------------------ doors

/** A door one opening wide, centred on (cx, cy) along direction (dx, dy). */
export function doorAlong(cx: number, cy: number, dx: number, dy: number, width: number): number[] {
  const L = Math.hypot(dx, dy) || 1;
  const ux = dx / L;
  const uy = dy / L;
  return [cx - (ux * width) / 2, cy - (uy * width) / 2, cx + (ux * width) / 2, cy + (uy * width) / 2];
}

/** The door the door tool drops when a wall is clicked at (x, y): `width` wide (one square), along
 * the clicked segment, centred on the nearest edge midpoint / square corner on the grid (`edge`)
 * and kept on the segment. Null when the segment is shorter than half a door. */
export function doorOnWall(points: readonly number[], x: number, y: number, grid: Grid, width: number, snap = true): number[] | null {
  const hit = nearestSegment(points, x, y);
  if (!hit) return null;
  const i = 2 * hit.seg;
  const ax = points[i];
  const ay = points[i + 1];
  const dx = points[i + 2] - ax;
  const dy = points[i + 3] - ay;
  const L = Math.hypot(dx, dy);
  if (L < width / 2) return null;
  let cx = hit.x;
  let cy = hit.y;
  if (snap && gridSnaps(grid)) {
    const s = snapPoint(cx, cy, grid, 'edge');
    // Back onto the segment (a diagonal wall rarely passes through the lattice).
    const t = ((s.x - ax) * dx + (s.y - ay) * dy) / (L * L);
    cx = ax + t * dx;
    cy = ay + t * dy;
  }
  // Keep the whole door on the segment when it fits; centre it on a short one.
  const w = Math.min(width, L);
  let t = ((cx - ax) * dx + (cy - ay) * dy) / (L * L);
  const half = w / 2 / L;
  t = Math.max(half, Math.min(1 - half, t));
  return doorAlong(ax + t * dx, ay + t * dy, dx, dy, w);
}

/** The interval [t0, t1] (0..1 along a -> b) the door covers, when the door lies ON that segment
 * (collinear within `tol`); null otherwise. */
export function doorOverlap(ax: number, ay: number, bx: number, by: number, door: readonly number[], tol: number): [number, number] | null {
  const dx = bx - ax;
  const dy = by - ay;
  const L2 = dx * dx + dy * dy;
  if (L2 < EPS) return null;
  const L = Math.sqrt(L2);
  // Both door ends must be on the segment's line.
  const off = (px: number, py: number) => Math.abs((px - ax) * dy - (py - ay) * dx) / L;
  if (off(door[0], door[1]) > tol || off(door[2], door[3]) > tol) return null;
  let t0 = ((door[0] - ax) * dx + (door[1] - ay) * dy) / L2;
  let t1 = ((door[2] - ax) * dx + (door[3] - ay) * dy) / L2;
  if (t0 > t1) [t0, t1] = [t1, t0];
  t0 = Math.max(0, t0);
  t1 = Math.min(1, t1);
  if (t1 - t0 < tol / L) return null;
  return [t0, t1];
}

/** Cut the door's span out of one wall polyline. Returns the pieces (possibly the wall unchanged,
 * as one piece; [] when the door covers it all). A room cut once becomes ONE open wall running
 * round from one side of the door to the other. */
export function cutDoorFromWall(points: readonly number[], door: readonly number[], tol: number): number[][] {
  const pieces: number[][] = [];
  let cur: number[] = [points[0], points[1]];
  let cut = false;
  for (let i = 0; i + 3 < points.length; i += 2) {
    const ax = points[i];
    const ay = points[i + 1];
    const bx = points[i + 2];
    const by = points[i + 3];
    const ov = doorOverlap(ax, ay, bx, by, door, tol);
    if (!ov) {
      cur.push(bx, by);
      continue;
    }
    cut = true;
    const [t0, t1] = ov;
    if (t0 > 1e-6) cur.push(ax + t0 * (bx - ax), ay + t0 * (by - ay));
    if (cur.length >= 4) pieces.push(cur);
    cur = [ax + t1 * (bx - ax), ay + t1 * (by - ay)];
    if (t1 < 1 - 1e-6) cur.push(bx, by);
  }
  if (!cut) return [points.slice()];
  if (cur.length >= 4) pieces.push(cur);
  // A room: the last piece ends where the first began - weld them.
  if (isClosedWall(points) && pieces.length >= 2) {
    const first = pieces[0];
    const last = pieces[pieces.length - 1];
    if (pointsEqual(first[0], first[1], points[0], points[1]) && pointsEqual(last[last.length - 2], last[last.length - 1], points[0], points[1])) {
      pieces.splice(pieces.length - 1, 1);
      pieces[0] = [...last, ...first.slice(2)];
    }
  }
  return pieces.filter((p) => wallLength(p) > tol);
}

export interface WallCut {
  /** Walls to put: changed walls (same id) and the extra pieces (new ids). */
  put: WallItem[];
  /** Walls the door swallowed whole. */
  remove: string[];
}

/** Every wall the door lies on loses that span (one undo step with the door itself, in the
 * caller), so the door is the only thing across the gap. The first piece keeps the wall's id;
 * further pieces get `newId()`. Candidates stay candidates. */
export function cutDoorFromWalls(walls: readonly WallItem[], door: readonly number[], tol: number, newId: () => string): WallCut {
  const put: WallItem[] = [];
  const remove: string[] = [];
  const minX = Math.min(door[0], door[2]) - tol;
  const maxX = Math.max(door[0], door[2]) + tol;
  const minY = Math.min(door[1], door[3]) - tol;
  const maxY = Math.max(door[1], door[3]) + tol;
  for (const w of walls) {
    // Cheap reject on bounds.
    let wx0 = Infinity;
    let wx1 = -Infinity;
    let wy0 = Infinity;
    let wy1 = -Infinity;
    for (let i = 0; i + 1 < w.points.length; i += 2) {
      wx0 = Math.min(wx0, w.points[i]);
      wx1 = Math.max(wx1, w.points[i]);
      wy0 = Math.min(wy0, w.points[i + 1]);
      wy1 = Math.max(wy1, w.points[i + 1]);
    }
    if (wx1 < minX || wx0 > maxX || wy1 < minY || wy0 > maxY) continue;
    const pieces = cutDoorFromWall(w.points, door, tol);
    if (pieces.length === 1 && pieces[0].length === w.points.length && pieces[0].every((v, i) => v === w.points[i])) continue;
    if (!pieces.length) {
      remove.push(w.id);
      continue;
    }
    pieces.forEach((pts, i) => put.push({ ...w, id: i === 0 ? w.id : newId(), points: pts }));
  }
  return { put, remove };
}

/** Segment `seg` of a wall as a door, and the wall pieces left around it (the "convert segment to
 * door" action). */
export function segmentToDoor(points: readonly number[], seg: number): { door: number[]; pieces: number[][] } | null {
  const i = 2 * seg;
  if (i + 3 >= points.length) return null;
  const door = points.slice(i, i + 4);
  if (Math.hypot(door[2] - door[0], door[3] - door[1]) < EPS) return null;
  return { door, pieces: cutDoorFromWall(points, door, 1e-3) };
}

// ------------------------------------------------------------------------------ dedupe

/** Distance from (x, y) to the segment a -> b. */
function segDist(x: number, y: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const L2 = dx * dx + dy * dy;
  const t = L2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L2)) : 0;
  return Math.hypot(x - (ax + t * dx), y - (ay + t * dy));
}

/** Is segment p -> q already covered by one of `existing` (both its ends AND its middle within
 * `tol` of the same existing segment)? */
function covered(px: number, py: number, qx: number, qy: number, existing: ReadonlyArray<readonly number[]>, tol: number): boolean {
  const mx = (px + qx) / 2;
  const my = (py + qy) / 2;
  for (const e of existing)
    for (let i = 0; i + 3 < e.length; i += 2) {
      const ax = e[i];
      const ay = e[i + 1];
      const bx = e[i + 2];
      const by = e[i + 3];
      if (segDist(px, py, ax, ay, bx, by) <= tol && segDist(qx, qy, ax, ay, bx, by) <= tol && segDist(mx, my, ax, ay, bx, by) <= tol) return true;
    }
  return false;
}

/** The parts [t0, t1] of segment a -> b NOT lying along a collinear segment of `existing`. */
function uncoveredSpans(ax: number, ay: number, bx: number, by: number, existing: ReadonlyArray<readonly number[]>, tol: number): Array<[number, number]> {
  const cov: Array<[number, number]> = [];
  const minX = Math.min(ax, bx) - tol;
  const maxX = Math.max(ax, bx) + tol;
  const minY = Math.min(ay, by) - tol;
  const maxY = Math.max(ay, by) + tol;
  for (const e of existing)
    for (let i = 0; i + 3 < e.length; i += 2) {
      if (Math.max(e[i], e[i + 2]) < minX || Math.min(e[i], e[i + 2]) > maxX || Math.max(e[i + 1], e[i + 3]) < minY || Math.min(e[i + 1], e[i + 3]) > maxY) continue;
      const ov = doorOverlap(ax, ay, bx, by, [e[i], e[i + 1], e[i + 2], e[i + 3]], tol);
      if (ov) cov.push(ov);
    }
  if (!cov.length) return [[0, 1]];
  cov.sort((p, q) => p[0] - q[0]);
  const out: Array<[number, number]> = [];
  let at = 0;
  for (const [t0, t1] of cov) {
    if (t0 > at) out.push([at, t0]);
    at = Math.max(at, t1);
  }
  if (at < 1) out.push([at, 1]);
  return out.filter(([t0, t1]) => t1 - t0 > 1e-6);
}

/** New wall polylines minus the segments that are already walls (or doors, or earlier new ones):
 * each polyline is cut where it runs along something existing and the remaining runs are kept.
 * Runs shorter than `minLength` are dropped. */
export function dedupeWalls(polylines: ReadonlyArray<readonly number[]>, existing: ReadonlyArray<readonly number[]>, tol: number, minLength = 0): number[][] {
  const out: number[][] = [];
  const known: Array<readonly number[]> = [...existing];
  for (const pl of polylines) {
    const pts = dedupeConsecutive(pl);
    if (pts.length < 4) continue;
    const runs: number[][] = [];
    let cur: number[] = [];
    const flush = () => {
      if (cur.length >= 4) runs.push(cur);
      cur = [];
    };
    for (let i = 0; i + 3 < pts.length; i += 2) {
      const ax = pts[i];
      const ay = pts[i + 1];
      const bx = pts[i + 2];
      const by = pts[i + 3];
      if (covered(ax, ay, bx, by, known, tol)) {
        flush();
        continue;
      }
      // Partly covered: subtract the spans that run along a collinear existing segment.
      for (const [t0, t1] of uncoveredSpans(ax, ay, bx, by, known, tol)) {
        const x0 = ax + t0 * (bx - ax);
        const y0 = ay + t0 * (by - ay);
        if (t0 > 1e-9 || !cur.length) {
          flush();
          cur.push(x0, y0);
        }
        cur.push(ax + t1 * (bx - ax), ay + t1 * (by - ay));
        if (t1 < 1 - 1e-9) flush();
      }
    }
    flush();
    for (const r of runs) {
      if (wallLength(r) < minLength) continue;
      out.push(r);
      known.push(r);
    }
  }
  return out;
}

/** The polylines of walls and doors as plain point lists (dedupe input). */
export function existingLines(walls: readonly WallItem[], doors: readonly DoorItem[]): number[][] {
  return [...walls.map((w) => w.points), ...doors.map((d) => d.points)];
}
