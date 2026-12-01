/** Smart guides for the select tool's move drag (Plan/11 UI4, D11 = a): while a set of stamps is
 * dragged, its left / centre / right and top / middle / bottom line up with the same edges of the
 * objects around it and with the canvas's own edges and middle. The nearest match inside the
 * tolerance wins each axis, the drag is nudged onto it, and the overlay draws a 1 px magenta line
 * through everything that shares it.
 *
 * Pure: boxes in, a delta plus the lines to draw out. No Editor, no Pixi, no React - the tool
 * gathers the candidates and the overlay draws the lines (`objectSelectionOverlay.ts`).
 *
 * Alt turns it off at the tool (U11), exactly like grid snapping; this module never knows. */
import type { AABB } from './geometry';

/** A line the overlay draws. `axis: 'x'` is a VERTICAL line at `at` running from `from` to `to`
 * in y (and the other way round for `'y'`). */
export interface GuideLine {
  axis: 'x' | 'y';
  /** Image px on `axis`. */
  at: number;
  /** Image px extent along the other axis. */
  from: number;
  to: number;
  kind: 'edge' | 'centre' | 'canvas';
}

export interface GuideSnap {
  /** Image px to add to the drag's delta. */
  dx: number;
  dy: number;
  lines: GuideLine[];
}

export const NO_GUIDES: GuideSnap = { dx: 0, dy: 0, lines: [] };

/** Equal to within a hair of a pixel - stored coordinates are floats. */
const SAME = 0.05;

/** The three interesting positions of a box on one axis: low edge, centre, high edge. */
function positions(b: AABB, axis: 'x' | 'y'): [number, number, number] {
  return axis === 'x' ? [b.minX, (b.minX + b.maxX) / 2, b.maxX] : [b.minY, (b.minY + b.maxY) / 2, b.maxY];
}

function span(b: AABB, axis: 'x' | 'y'): [number, number] {
  return axis === 'x' ? [b.minY, b.maxY] : [b.minX, b.maxX];
}

interface Target {
  at: number;
  kind: GuideLine['kind'];
  from: number;
  to: number;
  delta: number;
}

/** Centres read as "lined up" more strongly than edges; the canvas is the last resort. */
const rank = (k: GuideLine['kind']) => (k === 'centre' ? 0 : k === 'edge' ? 1 : 2);

/** At most this many lines per axis - a perfectly aligned box matches three, no more. */
const MAX_LINES = 4;

/** Every alignment of `moved` on one axis within `tol`, the nearest winning. EVERY line at the
 * winning delta is returned, so a box that lines up left, centre AND right shows all three. */
function axisLines(axis: 'x' | 'y', moved: AABB, candidates: readonly AABB[], canvas: { width: number; height: number } | null, tol: number): { delta: number; lines: GuideLine[] } | null {
  const mine = positions(moved, axis);
  const [mFrom, mTo] = span(moved, axis);
  const targets: Target[] = [];
  const add = (at: number, kind: GuideLine['kind'], from: number, to: number) => {
    for (let m = 0; m < 3; m++) {
      const delta = at - mine[m];
      if (Math.abs(delta) <= tol) targets.push({ at, kind, from, to, delta });
    }
  };
  for (const c of candidates) {
    const theirs = positions(c, axis);
    const [cFrom, cTo] = span(c, axis);
    for (let t = 0; t < 3; t++) add(theirs[t], t === 1 ? 'centre' : 'edge', cFrom, cTo);
  }
  if (canvas) {
    const size = axis === 'x' ? canvas.width : canvas.height;
    const other = axis === 'x' ? canvas.height : canvas.width;
    for (const target of [0, size / 2, size]) add(target, 'canvas', 0, other);
  }
  if (!targets.length) return null;
  let best = targets[0];
  for (const t of targets) {
    const nearer = Math.abs(t.delta) < Math.abs(best.delta) - SAME;
    const tied = Math.abs(t.delta) <= Math.abs(best.delta) + SAME && rank(t.kind) < rank(best.kind);
    if (nearer || tied) best = t;
  }
  const lines = new Map<string, GuideLine>();
  for (const t of targets) {
    if (Math.abs(t.delta - best.delta) > SAME) continue;
    const key = `${t.kind}:${Math.round(t.at * 100)}`;
    const have = lines.get(key);
    if (have) {
      have.from = Math.min(have.from, t.from);
      have.to = Math.max(have.to, t.to);
    } else if (lines.size < MAX_LINES) {
      lines.set(key, { axis, at: t.at, from: Math.min(t.from, mFrom), to: Math.max(t.to, mTo), kind: t.kind });
    }
  }
  return { delta: best.delta, lines: [...lines.values()] };
}

/** Snap a dragged box onto the nearest alignment, one axis at a time.
 *
 * - `moved` is where the drag would put the selection (image px);
 * - `candidates` are the boxes to line up with - the objects NOT being dragged;
 * - `canvas` adds the map's edges and middle (pass null to leave them out);
 * - `tol` is how close an edge has to be, in image px (the tool passes screen px / zoom). */
export function snapToGuides(moved: AABB, candidates: readonly AABB[], canvas: { width: number; height: number } | null, tol: number): GuideSnap {
  if (!(tol > 0)) return NO_GUIDES;
  const x = axisLines('x', moved, candidates, canvas, tol);
  const y = axisLines('y', moved, candidates, canvas, tol);
  if (!x && !y) return NO_GUIDES;
  const dx = x?.delta ?? 0;
  const dy = y?.delta ?? 0;
  // The lines are drawn where the selection LANDS, so each one's EXTENT shifts by the other
  // axis's snap (its own `at` is already the line it snapped to).
  return { dx, dy, lines: [...offsetGuides(x?.lines ?? [], 0, dy), ...offsetGuides(y?.lines ?? [], dx, 0)] };
}

/** Shift a set of guide lines (used when a later snap moves the selection again). */
export function offsetGuides(lines: readonly GuideLine[], dx: number, dy: number): GuideLine[] {
  return lines.map((l) => (l.axis === 'x' ? { ...l, at: l.at + dx, from: l.from + dy, to: l.to + dy } : { ...l, at: l.at + dy, from: l.from + dx, to: l.to + dx }));
}
