/** Detail-map rect maths (Phase 8, 10R): crop a rect of a parent atlas map into a child project at
 * a higher resolution. Everything here is in image px; pure; `detailRect.test.ts`.
 *
 * - The crop is a free rectangle (any aspect), clamped to the parent canvas and at least
 *   `MIN_CROP` px a side.
 * - The child's size: an 8K long edge by default (`'8k'`), or 2x / 4x the crop. Capped at
 *   MAX_CANVAS (16K, experimental) and floored at MIN_CANVAS; the aspect is kept (rounded).
 * - `parentToChild` / `childToParent` map points; `scale` = child px per parent px. */
import { MAX_CANVAS, MIN_CANVAS } from '../document/createDocument';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type DetailResolution = '8k' | '2x' | '4x';
export const DETAIL_RESOLUTIONS: ReadonlyArray<{ id: DetailResolution; label: string }> = [
  { id: '8k', label: '8K long edge' },
  { id: '2x', label: '2x the crop' },
  { id: '4x', label: '4x the crop' },
];

/** Smallest crop side in parent px (a 4x child of it is still >= MIN_CANVAS). */
export const MIN_CROP = 64;
export const DETAIL_LONG_EDGE = 8192;

/** A rect from two drag corners (any order): the corners are clamped to the canvas first (a drag
 * past the edge crops at the edge), then sides are grown to >= MIN_CROP and pushed back inside.
 * Integer px. */
export function rectFromDrag(ax: number, ay: number, bx: number, by: number, canvas: { width: number; height: number }): Rect {
  const cx = (v: number) => Math.max(0, Math.min(canvas.width, v));
  const cy = (v: number) => Math.max(0, Math.min(canvas.height, v));
  const x0 = cx(ax);
  const x1 = cx(bx);
  const y0 = cy(ay);
  const y1 = cy(by);
  return clampRect({ x: Math.min(x0, x1), y: Math.min(y0, y1), width: Math.abs(x1 - x0), height: Math.abs(y1 - y0) }, canvas);
}

export function clampRect(r: Rect, canvas: { width: number; height: number }): Rect {
  const minW = Math.min(MIN_CROP, canvas.width);
  const minH = Math.min(MIN_CROP, canvas.height);
  let width = Math.round(Math.min(canvas.width, Math.max(minW, r.width)));
  let height = Math.round(Math.min(canvas.height, Math.max(minH, r.height)));
  let x = Math.round(r.x);
  let y = Math.round(r.y);
  x = Math.max(0, Math.min(canvas.width - width, x));
  y = Math.max(0, Math.min(canvas.height - height, y));
  width = Math.min(width, canvas.width - x);
  height = Math.min(height, canvas.height - y);
  return { x, y, width, height };
}

/** The child's canvas for a crop. The long edge follows `res`, clamped to [MIN_CANVAS,
 * MAX_CANVAS]; the short edge keeps the aspect (>= MIN_CANVAS, which may stretch a sliver crop
 * slightly - the scale is then per axis, `childScale`). */
export function childCanvasSize(crop: Rect, res: DetailResolution): { width: number; height: number } {
  const long = Math.max(crop.width, crop.height);
  let target: number;
  if (res === '8k') target = DETAIL_LONG_EDGE;
  else target = long * (res === '2x' ? 2 : 4);
  target = Math.max(MIN_CANVAS, Math.min(MAX_CANVAS, Math.round(target)));
  const k = target / long;
  const clampSide = (n: number) => Math.max(MIN_CANVAS, Math.min(MAX_CANVAS, Math.round(n)));
  return { width: clampSide(crop.width * k), height: clampSide(crop.height * k) };
}

/** Child px per parent px, per axis (equal unless a side hit MIN_CANVAS). */
export function childScale(crop: Rect, child: { width: number; height: number }): { sx: number; sy: number } {
  return { sx: child.width / crop.width, sy: child.height / crop.height };
}

export function parentToChild(p: { x: number; y: number }, crop: Rect, child: { width: number; height: number }): { x: number; y: number } {
  const { sx, sy } = childScale(crop, child);
  return { x: (p.x - crop.x) * sx, y: (p.y - crop.y) * sy };
}

export function childToParent(p: { x: number; y: number }, crop: Rect, child: { width: number; height: number }): { x: number; y: number } {
  const { sx, sy } = childScale(crop, child);
  return { x: crop.x + p.x / sx, y: crop.y + p.y / sy };
}

/** Flat point array `[x0, y0, ...]` from parent to child px. */
export function mapPoints(points: readonly number[], crop: Rect, child: { width: number; height: number }): number[] {
  const { sx, sy } = childScale(crop, child);
  const out = new Array<number>(points.length);
  for (let i = 0; i < points.length; i += 2) {
    out[i] = (points[i] - crop.x) * sx;
    out[i + 1] = (points[i + 1] - crop.y) * sy;
  }
  return out;
}

/** Does a flat polygon / polyline touch the crop (its bounds overlap)? Used to pick which paths
 * and territories to copy into the child (they're copied whole, then clipped at draw time by the
 * canvas edge - clipper2-js Difference is not trusted, CLAUDE.md). */
export function pointsTouchRect(points: readonly number[], r: Rect): boolean {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < points.length; i += 2) {
    const x = points[i];
    const y = points[i + 1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return maxX >= r.x && minX <= r.x + r.width && maxY >= r.y && minY <= r.y + r.height;
}

/** Mask-tile source region for resampling: which parent mask px (at `maskScale` mask px per
 * image px) feed the child, and the child mask size. */
export function maskResampleSpec(crop: Rect, child: { width: number; height: number }, maskScale: number): { src: Rect; dstWidth: number; dstHeight: number } {
  return {
    src: { x: crop.x * maskScale, y: crop.y * maskScale, width: crop.width * maskScale, height: crop.height * maskScale },
    dstWidth: Math.ceil(child.width * maskScale),
    dstHeight: Math.ceil(child.height * maskScale),
  };
}
