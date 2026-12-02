/** Overlay item geometry (Phase 6): bounds and the hit outline of every overlay kind, cached per
 * item IDENTITY + the map context it depends on (canvas size for the frame, units for the scale
 * bar). The renderers draw the real thing; this is what the index, hit tests and the selection
 * gizmo read. Pure; `overlay.test.ts`. */
import type { OverlayItem, ScaleBarItem } from '../document/overlays';
import type { UnitName } from '../document/types';
import type { AABB } from '../vector/geometry';
import { pointInPolygon } from '../vector/polygon';
import { rectOutline } from '../vector/polygon';
import { nearestOnPolyline } from '../vector/spline';
import { fontsVersion } from '../labels/fonts';
import { frameMargins } from './nineSlice';
import { scaleBarBounds } from './scaleBar';

export interface OverlayContext {
  canvasWidth: number;
  canvasHeight: number;
  /** Map units per image px (`doc.canvas.units.perPixel`). */
  perPixel: number;
  unit: UnitName;
  /** An equirect (globe) canvas - gives a scale bar's days line a nominal Earth scale (R12). */
  equirect?: boolean;
}

export interface OverlayGeometry {
  bounds: AABB;
  /** Closed polygon a click inside selects (flat image px). Frame: the margin ring's outer edge. */
  outline: number[];
  /** Frame only: clicks inside this inner polygon don't hit the frame (they reach the map). */
  hole?: number[];
}

const ctxKey = (c: OverlayContext) => `${c.canvasWidth}x${c.canvasHeight}:${c.perPixel}:${c.unit}${c.equirect ? ':eq' : ''}`;
const cache = new WeakMap<OverlayItem, { key: string; g: OverlayGeometry }>();

/** Scale-bar length in image px: segments x segmentUnits map units. */
export function scaleBarLengthPx(item: Pick<ScaleBarItem, 'segments' | 'segmentUnits'>, perPixel: number): number {
  return perPixel > 0 ? (item.segments * item.segmentUnits) / perPixel : 0;
}

/** Frame margin in image px (the thickest side) - nineSlice.ts `frameMargins` has the rule. */
export function frameMarginPx(texture: string, scale: number | undefined, ctx: Pick<OverlayContext, 'canvasWidth' | 'canvasHeight'>): number {
  const m = frameMargins({ texture, scale }, ctx);
  return Math.max(m.top, m.right, m.bottom, m.left);
}

function boundsOf(xy: readonly number[], pad = 0): AABB {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < xy.length; i += 2) {
    minX = Math.min(minX, xy[i]);
    maxX = Math.max(maxX, xy[i]);
    minY = Math.min(minY, xy[i + 1]);
    maxY = Math.max(maxY, xy[i + 1]);
  }
  return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad };
}

export function overlayGeometry(item: OverlayItem, ctx: OverlayContext): OverlayGeometry {
  // A scale bar's bounds include its text, measured with the font metrics (real ones replace the
  // stand-in when a font loads).
  const key = item.kind === 'scaleBar' ? `${ctxKey(ctx)}:f${fontsVersion()}` : ctxKey(ctx);
  const hit = cache.get(item);
  if (hit && hit.key === key) return hit.g;
  const g = compute(item, ctx);
  cache.set(item, { key, g });
  return g;
}

function compute(item: OverlayItem, ctx: OverlayContext): OverlayGeometry {
  switch (item.kind) {
    case 'box': {
      const outline = rectOutline(item.cx, item.cy, item.rx, item.ry, item.rot ?? 0);
      return { outline, bounds: boundsOf(outline, 1) };
    }
    case 'frame': {
      const W = ctx.canvasWidth;
      const H = ctx.canvasHeight;
      // The real 9-patch margins (nineSlice.ts): the ring a click on the frame hits.
      const m = frameMargins(item, ctx);
      const outline = [0, 0, W, 0, W, H, 0, H];
      const hole = [m.left, m.top, W - m.right, m.top, W - m.right, H - m.bottom, m.left, H - m.bottom];
      return { outline, hole, bounds: { minX: 0, minY: 0, maxX: W, maxY: H } };
    }
    case 'compass': {
      const r = item.size / 2;
      const outline = rectOutline(item.x, item.y, r, r, item.rot ?? 0);
      return { outline, bounds: boundsOf(outline, 1) };
    }
    case 'windrose': {
      // Only the centre hub is clickable (the rays cross the whole map).
      const hub = Math.max(item.innerRadius, item.lineWidth * 6, 24);
      const outline = rectOutline(item.x, item.y, hub, hub, 0);
      const R = item.outerRadius + item.lineWidth;
      return { outline, bounds: { minX: item.x - R, minY: item.y - R, maxX: item.x + R, maxY: item.y + R } };
    }
    case 'scaleBar': {
      // Bar plus its numbers and unit name, measured with the label layout (scaleBar.ts).
      const b = scaleBarBounds(item, ctx);
      const outline = [b.minX, b.minY, b.maxX, b.minY, b.maxX, b.maxY, b.minX, b.maxY];
      return { outline, bounds: boundsOf(outline, 1) };
    }
    case 'trace': {
      // Size is the image's, known only once it has loaded; the renderer reports it through
      // `setTraceSize`. Until then a 1024 px stand-in.
      const s = traceSize(item.assetId);
      const outline = rectOutline(item.cx, item.cy, (s.w * item.scale) / 2, (s.h * item.scale) / 2, item.rot ?? 0);
      return { outline, bounds: boundsOf(outline, 1) };
    }
  }
}

const traceSizes = new Map<string, { w: number; h: number }>();

/** The trace image's natural size, or the 1024 px stand-in until it has decoded. */
export function traceSize(assetId: string): { w: number; h: number } {
  return traceSizes.get(assetId) ?? { w: 1024, h: 1024 };
}

/** The trace renderer reports an image's natural size once loaded (the index then re-enters it). */
export function setTraceSize(assetId: string, w: number, h: number): boolean {
  const cur = traceSizes.get(assetId);
  if (cur && cur.w === w && cur.h === h) return false;
  traceSizes.set(assetId, { w, h });
  return true;
}

/** 0 inside the item's outline (outside a frame's hole), the edge distance within `tol`, else null. */
export function overlayHitDistance(item: OverlayItem, ctx: OverlayContext, x: number, y: number, tol: number): number | null {
  const g = overlayGeometry(item, ctx);
  if (g.hole) {
    if (!pointInPolygon(g.outline, x, y)) return null;
    if (!pointInPolygon(g.hole, x, y)) return 0;
    const e = nearestOnPolyline(g.hole, x, y, true);
    return e && e.dist <= tol ? e.dist : null;
  }
  if (pointInPolygon(g.outline, x, y)) return 0;
  const e = nearestOnPolyline(g.outline, x, y, true);
  return e && e.dist <= tol ? e.dist : null;
}

export function overlayContextOf(doc: { canvas: { width: number; height: number; units: { name: UnitName; perPixel: number }; projection?: string } }): OverlayContext {
  const c: OverlayContext = { canvasWidth: doc.canvas.width, canvasHeight: doc.canvas.height, perPixel: doc.canvas.units.perPixel, unit: doc.canvas.units.name };
  if (doc.canvas.projection === 'equirect') c.equirect = true; // R12: a globe has a nominal scale for the days line
  return c;
}
