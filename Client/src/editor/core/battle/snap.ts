/** Grid snapping every battlemap tool shares (Phase 7, Plan/06 U11). Pure; `battle.test.ts`.
 *
 * Square grids only (decided 2026-11-29: hex battlemaps are a follow-up). The lattice is the one
 * the GridRenderer draws: square corners at `offset + n * pxPerSquare` in image px. Holding Alt
 * turns snapping off - the tools decide that, this module only does the maths.
 *
 *  - `vertex`: square corners (walls, doors' ends, room corners).
 *  - `edge`:   corners AND edge midpoints (a door one square wide centred on an edge; half-square
 *              wall jogs).
 *  - `centre`: square centres (lights, stamps).
 *  - `any`:    the nearest of all of those (default for generic tools). */
import type { GridSpec } from '../document/types';

export type SnapTarget = 'vertex' | 'edge' | 'centre' | 'any';

export interface SnapResult {
  x: number;
  y: number;
  /** False when the grid can't snap (no square grid) or the point was further than `maxDist`. */
  snapped: boolean;
}

/** Whether this grid snaps at all. */
export function gridSnaps(grid: Pick<GridSpec, 'kind' | 'pxPerSquare'>): boolean {
  return grid.kind === 'square' && grid.pxPerSquare > 0;
}

const roundTo = (v: number, step: number, offset: number) => Math.round((v - offset) / step) * step + offset;

/** Snap (x, y) image px to the grid. `maxDist` (image px, default infinite) leaves points that are
 * further than that from every target alone - "magnetic" snapping. */
export function snapPoint(x: number, y: number, grid: Pick<GridSpec, 'kind' | 'pxPerSquare' | 'offsetX' | 'offsetY'>, target: SnapTarget = 'any', maxDist = Infinity): SnapResult {
  if (!gridSnaps(grid)) return { x, y, snapped: false };
  const s = grid.pxPerSquare;
  const ox = grid.offsetX;
  const oy = grid.offsetY;
  const half = s / 2;
  const cands: Array<[number, number]> = [];
  if (target === 'vertex' || target === 'edge' || target === 'any') cands.push([roundTo(x, s, ox), roundTo(y, s, oy)]);
  if (target === 'centre' || target === 'any') cands.push([roundTo(x, s, ox + half), roundTo(y, s, oy + half)]);
  if (target === 'edge' || target === 'any') {
    // Midpoint of a horizontal edge (x at a centre, y on a line) and of a vertical one.
    cands.push([roundTo(x, s, ox + half), roundTo(y, s, oy)]);
    cands.push([roundTo(x, s, ox), roundTo(y, s, oy + half)]);
  }
  let best: [number, number] = cands[0];
  let bestD = Infinity;
  for (const c of cands) {
    const d = Math.hypot(c[0] - x, c[1] - y);
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  if (bestD > maxDist) return { x, y, snapped: false };
  return { x: best[0], y: best[1], snapped: true };
}

/** Snap a whole flat point list (a wall drawn without snapping, a pasted room). */
export function snapPoints(points: readonly number[], grid: Pick<GridSpec, 'kind' | 'pxPerSquare' | 'offsetX' | 'offsetY'>, target: SnapTarget = 'vertex'): number[] {
  const out = points.slice();
  for (let i = 0; i + 1 < out.length; i += 2) {
    const r = snapPoint(out[i], out[i + 1], grid, target);
    out[i] = r.x;
    out[i + 1] = r.y;
  }
  return out;
}

/** Snap a drag delta to whole squares (moving a selection keeps it on the grid). */
export function snapDelta(dx: number, dy: number, grid: Pick<GridSpec, 'kind' | 'pxPerSquare'>): { dx: number; dy: number } {
  if (!gridSnaps(grid)) return { dx, dy };
  const s = grid.pxPerSquare;
  return { dx: Math.round(dx / s) * s, dy: Math.round(dy / s) * s };
}

/** Constrain the segment (ax, ay) -> (x, y) to the nearest 45 degrees (Shift while drawing walls). */
export function constrain45(ax: number, ay: number, x: number, y: number): { x: number; y: number } {
  const dx = x - ax;
  const dy = y - ay;
  const len = Math.hypot(dx, dy);
  if (len === 0) return { x, y };
  const a = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
  // Keep the axis-aligned cases exact (no 1e-14 drift off the grid line).
  const c = Math.round(Math.cos(a) * 1e9) / 1e9;
  const s = Math.round(Math.sin(a) * 1e9) / 1e9;
  // Project onto the snapped direction (c, s is a unit vector).
  const l = dx * c + dy * s;
  return { x: ax + c * l, y: ay + s * l };
}
