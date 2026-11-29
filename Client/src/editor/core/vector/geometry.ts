/** The drawn geometry of every vector item, computed once per item IDENTITY (Phase 5).
 *
 * Items are immutable and `applyVectorDelta` keeps untouched items' identity, so a WeakMap keyed
 * by the item is an exact cache: the renderer, the hit-test index and the tools all share one
 * sampling per edit, and nothing is recomputed per frame. Pure (no Pixi); `geometry.test.ts`. */
import type { PathItem, RegionItem, ShapeItem, VectorItem } from '../document/vector';
import { chaikin, ellipseOutline, polygonArea, rectOutline, smoothRounds } from './polygon';
import { boundsOf, cumulativeLengths, resampleEven, sampleSpline, type SplineSamples } from './spline';
import { applyWobble, wobbleParams } from './wobble';

export interface AABB {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface PathGeometry {
  /** The spline through the control points (with segment indices for path edit). */
  spline: SplineSamples;
  /** What is drawn: the spline resampled evenly (<= 4 px, finer for thin lines) and wobbled. */
  line: number[];
  /** Cumulative arc length of `line` (closed: one extra entry for the closing segment). */
  cum: number[];
  length: number;
  /** Bounds of the drawn stroke, including half its width. */
  bounds: AABB;
}

export interface PolygonGeometry {
  /** The outline as drawn (territory: smoothed; shape: rect / ellipse / polygon). */
  outline: number[];
  /** px² of the drawn outline. */
  area: number;
  bounds: AABB;
}

const pathCache = new WeakMap<PathItem, PathGeometry>();
const polyCache = new WeakMap<RegionItem | ShapeItem, PolygonGeometry>();

const EMPTY: AABB = { minX: 0, minY: 0, maxX: 0, maxY: 0 };

function pad(b: AABB | null, r: number): AABB {
  if (!b) return EMPTY;
  return { minX: b.minX - r, minY: b.minY - r, maxX: b.maxX + r, maxY: b.maxY + r };
}

/** Sample spacing for a path of this width: fine enough for wobble and the strip texture. */
export function pathSampleStep(width: number): number {
  return Math.max(1, Math.min(4, width / 2));
}

export function pathGeometry(path: PathItem): PathGeometry {
  let g = pathCache.get(path);
  if (g) return g;
  const closed = !!path.closed;
  const step = pathSampleStep(path.width);
  const spline = sampleSpline(path.points, closed, step, !!path.sharp);
  let line = resampleEven(spline.xy, step, closed);
  const { amplitude, wavelength } = wobbleParams(path.roughness ?? 0, path.width);
  if (amplitude > 0) line = applyWobble(line, amplitude, wavelength, path.seed ?? 0, closed);
  const cum = cumulativeLengths(line, closed);
  g = { spline, line, cum, length: cum.length ? cum[cum.length - 1] : 0, bounds: pad(boundsOf(line), path.width / 2 + 1) };
  pathCache.set(path, g);
  return g;
}

export function regionGeometry(region: RegionItem): PolygonGeometry {
  let g = polyCache.get(region);
  if (g) return g;
  const outline = chaikin(region.points, smoothRounds(region.smoothing), true);
  g = { outline, area: polygonArea(outline), bounds: pad(boundsOf(outline), region.borderWidth / 2 + 1) };
  polyCache.set(region, g);
  return g;
}

export function shapeOutlineOf(shape: ShapeItem): number[] {
  if (shape.kind === 'polygon' || !shape.box) return shape.points;
  const { cx, cy, rx, ry, rot } = shape.box;
  return shape.kind === 'rect' ? rectOutline(cx, cy, rx, ry, rot ?? 0) : ellipseOutline(cx, cy, rx, ry, rot ?? 0);
}

export function shapeGeometry(shape: ShapeItem): PolygonGeometry {
  let g = polyCache.get(shape);
  if (g) return g;
  const outline = shapeOutlineOf(shape);
  g = { outline, area: polygonArea(outline), bounds: pad(boundsOf(outline), (shape.border?.width ?? 0) / 2 + 1) };
  polyCache.set(shape, g);
  return g;
}

export function itemBounds(coll: 'paths' | 'regions' | 'shapes', item: VectorItem): AABB {
  if (coll === 'paths') return pathGeometry(item as PathItem).bounds;
  if (coll === 'regions') return regionGeometry(item as RegionItem).bounds;
  return shapeGeometry(item as ShapeItem).bounds;
}
