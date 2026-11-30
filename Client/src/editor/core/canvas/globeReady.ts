/** "Make globe-ready" (Plan/10 GLB3): the pure half. A globe map is 2:1 equirectangular; an older
 * atlas map of any other shape is PADDED (never scaled) to 2:1 with the Phase 9 canvas resize, so
 * nothing on it moves relative to itself. This works out the new size, where the old map sits,
 * and which part of the new canvas is padding (ocean - an atlas canvas with no land is sea - and,
 * optionally, Unexplored).
 *
 *   - Wider than 2:1  -> height grows to ceil(W / 2) (the width becomes 2 x that).
 *   - Narrower than 2:1 -> width grows to 2 x H.
 *   - Exactly 2:1     -> nothing to pad; the caller just flips `canvas.projection`.
 *
 * `position` is where the old map sits in the added space, 0 = flush left / top, 1 = flush right /
 * bottom (the dialog's sliders; the 9 resize anchors map onto 0 / 0.5 / 1). Offsets are snapped to
 * RASTER_ALIGN like every resize, and clamped so the old map always fits whole.
 *
 * Pure: no DOM, no Pixi. The editor half is globeReadyCommand.ts. */
import { MAX_CANVAS } from '../document/createDocument';
import { RASTER_ALIGN, anchorFractions, planResize, type Anchor, type ResizePlan } from './resize';

export interface GlobePosition {
  /** 0..1: fraction of the added width to the LEFT of the old map. */
  x: number;
  /** 0..1: fraction of the added height ABOVE the old map. */
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface GlobeReadyPlan {
  from: { width: number; height: number };
  to: { width: number; height: number };
  /** Already exactly 2:1: nothing to pad. */
  already: boolean;
  /** The 2:1 size would exceed MAX_CANVAS (the map can't be padded; crop or scale it first). */
  tooBig: boolean;
  /** The keep-content resize (null when `already` or `tooBig`). */
  plan: ResizePlan | null;
  /** Where the old map lands in the new canvas (image px). */
  kept: Rect;
  /** The padding, as up to four rects in image px (left, right, top, bottom bands). */
  padding: Rect[];
}

const clamp01 = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : d);

/** An anchor ('w', 'c', 'se', ...) or {x, y} fractions -> fractions (default centre). */
export function globePosition(p?: Anchor | Partial<GlobePosition> | null): GlobePosition {
  if (typeof p === 'string') {
    const { fx, fy } = anchorFractions(p);
    return { x: fx, y: fy };
  }
  return { x: clamp01(p?.x, 0.5), y: clamp01(p?.y, 0.5) };
}

/** The 2:1 size a canvas pads to. */
export function globeSize(width: number, height: number): { width: number; height: number } {
  if (width === 2 * height) return { width, height };
  if (width > 2 * height) {
    const h = Math.ceil(width / 2);
    return { width: 2 * h, height: h };
  }
  return { width: 2 * height, height };
}

export const isTwoToOne = (c: { width: number; height: number }): boolean => c.width === 2 * c.height;

/** The offset of the old map inside `added` px of new space, snapped down to RASTER_ALIGN so the
 * old map always fits (an unaligned `added` leaves < 8 px on the far side). */
function placeIn(added: number, frac: number): number {
  if (added <= 0) return 0;
  const max = Math.floor(added / RASTER_ALIGN) * RASTER_ALIGN;
  const v = Math.round((added * frac) / RASTER_ALIGN) * RASTER_ALIGN;
  return Math.max(0, Math.min(max, v));
}

export function planGlobeReady(from: { width: number; height: number }, position?: Anchor | Partial<GlobePosition> | null): GlobeReadyPlan {
  const src = { width: from.width, height: from.height };
  const to = globeSize(src.width, src.height);
  const already = isTwoToOne(src);
  const tooBig = to.width > MAX_CANVAS || to.height > MAX_CANVAS;
  if (already || tooBig) return { from: src, to, already, tooBig, plan: null, kept: { x: 0, y: 0, ...src }, padding: [] };
  const pos = globePosition(position);
  const ox = placeIn(to.width - src.width, pos.x);
  const oy = placeIn(to.height - src.height, pos.y);
  // planResize with any anchor, then pin the offsets (planResize's anchors only know 0 / 0.5 / 1).
  const plan: ResizePlan = { ...planResize(src, to, 'nw', false), ox, oy };
  const kept: Rect = { x: ox, y: oy, width: src.width, height: src.height };
  return { from: src, to, already, tooBig, plan, kept, padding: complement(to, kept) };
}

/** The canvas minus one rect, as up to four bands: top and bottom full width, left and right in
 * between. Empty bands are left out. */
export function complement(canvas: { width: number; height: number }, r: Rect): Rect[] {
  const out: Rect[] = [];
  const x0 = Math.max(0, r.x);
  const y0 = Math.max(0, r.y);
  const x1 = Math.min(canvas.width, r.x + r.width);
  const y1 = Math.min(canvas.height, r.y + r.height);
  if (y0 > 0) out.push({ x: 0, y: 0, width: canvas.width, height: y0 });
  if (y1 < canvas.height) out.push({ x: 0, y: y1, width: canvas.width, height: canvas.height - y1 });
  if (x0 > 0 && y1 > y0) out.push({ x: 0, y: y0, width: x0, height: y1 - y0 });
  if (x1 < canvas.width && y1 > y0) out.push({ x: x1, y: y0, width: canvas.width - x1, height: y1 - y0 });
  return out;
}

/** The padding in MASK px of a store at `scale` mask px per image px (the Unexplored mask is 1:4).
 * The old map's mask px are ceil'd outward (a mask px it partly covers counts as the map), so the
 * marked padding never creeps over the old coast. */
export function paddingMaskRects(gp: GlobeReadyPlan, scale: number): Rect[] {
  if (!gp.plan) return [];
  const mw = Math.ceil(gp.to.width * scale);
  const mh = Math.ceil(gp.to.height * scale);
  const x0 = Math.floor(gp.kept.x * scale);
  const y0 = Math.floor(gp.kept.y * scale);
  const x1 = Math.min(mw, Math.ceil((gp.kept.x + gp.kept.width) * scale));
  const y1 = Math.min(mh, Math.ceil((gp.kept.y + gp.kept.height) * scale));
  return complement({ width: mw, height: mh }, { x: x0, y: y0, width: x1 - x0, height: y1 - y0 });
}

/** A detail map's crop rect (image px of a globe map) reaches above / below this latitude ->
 * the detail-map dialog warns (detail maps are flat; near the poles a crop is stretched). */
export const DETAIL_LATITUDE_WARN = 60;

/** The highest |latitude| in degrees a rect of an equirect canvas reaches (0 at the equator). */
export function rectMaxLatitude(canvas: { height: number }, rect: { y: number; height: number }): number {
  const lat = (y: number) => 90 - (Math.min(canvas.height, Math.max(0, y)) / canvas.height) * 180;
  return Math.max(Math.abs(lat(rect.y)), Math.abs(lat(rect.y + rect.height)));
}

/** "Equator ≈ 40,000 km": the map's circumference from its width and units per pixel. */
export function equatorLength(width: number, perPixel: number): number {
  return width * perPixel;
}

/** Units per pixel for a globe of `width` px whose equator is `circumference` units long. */
export function perPixelForEquator(width: number, circumference: number): number {
  return width > 0 && circumference > 0 ? circumference / width : 0;
}

/** The New-map default equator: Earth's, rounded ("Equator ≈ 40,000 km"). */
export const DEFAULT_EQUATOR = { km: 40000, mi: 24855 } as const;
