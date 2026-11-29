/** Path edit operations (Phase 5, Plan/03 §7 "Path edit"): insert / delete / move a control
 * point, split, join, reverse. Pure functions from items to items - the tools and automation
 * turn the result into ONE `VectorDelta` (`Editor.editVector`). `pathEdit.test.ts`. */
import { newVectorId, type PathItem } from '../document/vector';
import { nearestOnPolyline, pointCount } from './spline';
import { pathGeometry } from './geometry';

/** The control segment (k -> k+1) nearest (x, y) on the drawn spline, and the point on it. */
export function nearestControlSegment(path: PathItem, x: number, y: number): { seg: number; x: number; y: number; dist: number } | null {
  const g = pathGeometry(path);
  const hit = nearestOnPolyline(g.spline.xy, x, y, !!path.closed);
  if (!hit) return null;
  return { seg: g.spline.seg[hit.i] ?? 0, x: hit.x, y: hit.y, dist: hit.dist };
}

/** Insert a control point after control index `after` (so it becomes index after + 1). */
export function insertPoint(path: PathItem, after: number, x: number, y: number): PathItem {
  const pts = path.points.slice();
  pts.splice(2 * (after + 1), 0, x, y);
  return { ...path, points: pts };
}

/** Insert a point where the user clicked on the curve (the nearest control segment). */
export function insertPointAt(path: PathItem, x: number, y: number): { path: PathItem; index: number } | null {
  const near = nearestControlSegment(path, x, y);
  if (!near) return null;
  return { path: insertPoint(path, near.seg, near.x, near.y), index: near.seg + 1 };
}

/** Remove control point `index`. Null when the path would be too short (an open path keeps 2
 * points, a closed one 3) - the caller deletes the whole path instead. */
export function deletePoint(path: PathItem, index: number): PathItem | null {
  const n = pointCount(path.points);
  if (index < 0 || index >= n) return path;
  if (n - 1 < (path.closed ? 3 : 2)) return null;
  const pts = path.points.slice();
  pts.splice(2 * index, 2);
  return { ...path, points: pts };
}

export function movePoint(path: PathItem, index: number, x: number, y: number): PathItem {
  const pts = path.points.slice();
  pts[2 * index] = x;
  pts[2 * index + 1] = y;
  return { ...path, points: pts };
}

/** Reverse direction (arrow styles point the other way). Same shape. */
export function reversePath(path: PathItem): PathItem {
  const n = pointCount(path.points);
  const pts: number[] = new Array(path.points.length);
  for (let i = 0; i < n; i++) {
    pts[2 * i] = path.points[2 * (n - 1 - i)];
    pts[2 * i + 1] = path.points[2 * (n - 1 - i) + 1];
  }
  return { ...path, points: pts };
}

/** Split at control point `index`.
 * - Open path: two paths [0..index] and [index..n-1] (the point is shared). Null at an end point.
 * - Closed path: opened at that point into ONE open path that starts and ends there.
 * The first result keeps the original id (so selection and references follow it); the second
 * gets `newId`. */
export function splitPath(path: PathItem, index: number, newId: string = newVectorId('paths')): PathItem[] | null {
  const n = pointCount(path.points);
  if (index < 0 || index >= n) return null;
  if (path.closed) {
    const pts: number[] = [];
    for (let i = 0; i <= n; i++) {
      const j = (index + i) % n;
      pts.push(path.points[2 * j], path.points[2 * j + 1]);
    }
    const open: PathItem = { ...path, points: pts };
    delete open.closed;
    return [open];
  }
  if (index === 0 || index === n - 1) return null;
  const a: PathItem = { ...path, points: path.points.slice(0, 2 * index + 2) };
  const b: PathItem = { ...path, id: newId, points: path.points.slice(2 * index) };
  return [a, b];
}

export type PathEnd = 'start' | 'end';

/** Join `b` onto `a`: `a`'s `endA` meets `b`'s `endB`. The result keeps `a`'s id and style; `b`
 * is removed by the caller. When the two meeting points are within `weld` px they become one
 * point; otherwise a straight-ish bridge segment joins them. Closed paths can't be joined. */
export function joinPaths(a: PathItem, endA: PathEnd, b: PathItem, endB: PathEnd, weld = 1): PathItem | null {
  if (a.closed || b.closed || a.id === b.id) return null;
  const aa = endA === 'end' ? a.points : reversePath(a).points;
  const bb = endB === 'start' ? b.points : reversePath(b).points;
  const ax = aa[aa.length - 2], ay = aa[aa.length - 1];
  const bx = bb[0], by = bb[1];
  const same = Math.sqrt((ax - bx) * (ax - bx) + (ay - by) * (ay - by)) <= weld;
  const pts = aa.concat(same ? bb.slice(2) : bb);
  return { ...a, points: pts };
}

/** Which end of `path` is nearest (x, y), and how far. */
export function nearestEnd(path: PathItem, x: number, y: number): { end: PathEnd; dist: number } {
  const p = path.points;
  const ds = Math.hypot(p[0] - x, p[1] - y);
  const de = Math.hypot(p[p.length - 2] - x, p[p.length - 1] - y);
  return ds <= de ? { end: 'start', dist: ds } : { end: 'end', dist: de };
}

/** Control point within `tol` px of (x, y), nearest first; -1 when none. */
export function hitControlPoint(points: readonly number[], x: number, y: number, tol: number): number {
  let best = -1;
  let bestD = tol;
  for (let i = 0; i < points.length; i += 2) {
    const d = Math.hypot(points[i] - x, points[i + 1] - y);
    if (d <= bestD) {
      bestD = d;
      best = i >> 1;
    }
  }
  return best;
}
