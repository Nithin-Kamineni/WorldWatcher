/** The "Make a map of an area" picker's maths (Plan 12 S5, "Part of my world", preview 3).
 *
 * The box is NOT a pixel rect. Its state is a centre in parent image px plus a width and a height
 * in BOX UNITS: true km when the parent has a scale (a globe always has one - geoFrame's nominal
 * equator - a flat map when its units are km / mi), else parent px. On a globe the drawn outline
 * is the child frame's real outline (geoFrame.frameOutline): the same km anywhere, so it grows
 * wider in pixels towards the poles, never in km.
 *
 *   - `boxOutline` / `boxRect` / `boxFrame`: what is drawn, what `doc.parent.rect` holds, what the
 *     child is made from.
 *   - `moveBox` / `resizeBox` / `drawBox`: the three drags, all through `clampBox` (off the poles,
 *     not across the date line, inside a flat canvas, at least a minimum size).
 *   - `boxForRung`: a chip's box (the rung's recommended size, the aspect kept).
 *   - `boxFacts`: everything the card shows.
 *   - `placeOutline`: F20, a real place's km rings centred in the box, in parent px.
 *
 * Pure, deterministic. `areaPicker.test.ts`. */
import { MIN_CANVAS } from '../document/createDocument';
import { MIN_CROP, type Rect } from './detailRect';
import { MAX_FRAME_LAT, frameBounds, frameChildToParent, frameOutline, isGlobe, makeGlobeFrame, parentKmPerPx, pxToLonLat, type GlobeFrame, type Pt } from './geoFrame';
import { LADDER, bestRung, childRungs, modeForZoom, type ChildMode, type Rung, type RungId } from './scaleLadder';
import type { PlaceKm } from './realPlaces';

const D2R = Math.PI / 180;

export interface PickerCanvas {
  width: number;
  height: number;
  projection?: 'flat' | 'equirect';
  units?: { name: string; perPixel: number };
}

/** A box: centre in parent image px, size in box units (km with a scale, else px). */
export interface AreaBox {
  cx: number;
  cy: number;
  w: number;
  h: number;
}

/** The parent as the picker sees it. `kmPerPx` is null on a flat map without a km scale, and
 * then every "km" below is a parent px. */
export interface PickerSpace {
  canvas: PickerCanvas;
  globe: boolean;
  kmPerPx: number | null;
}

export function pickerSpace(canvas: PickerCanvas): PickerSpace {
  return { canvas, globe: isGlobe(canvas), kmPerPx: parentKmPerPx(canvas) };
}

/** Box units per parent px (equator scale on a globe). */
const unitPerPx = (s: PickerSpace) => s.kmPerPx ?? 1;

/** km per px of the parent along a row at `cy` (east-west; finer by cos(latitude) on a globe). */
export function rowUnitPerPx(s: PickerSpace, cy: number): number {
  if (!s.globe) return unitPerPx(s);
  const lat = pxToLonLat(0, cy, s.canvas.width, s.canvas.height).lat;
  return unitPerPx(s) * Math.max(1e-6, Math.cos(lat * D2R));
}

/** The parent's long edge in box units (the equator on a globe). */
export function parentLongUnits(s: PickerSpace): number {
  return s.globe ? s.canvas.width * unitPerPx(s) : Math.max(s.canvas.width, s.canvas.height) * unitPerPx(s);
}

/** Smallest box side: 300 m with a scale (a hamlet), MIN_CROP px without one. */
export function minSide(s: PickerSpace): number {
  return s.kmPerPx ? 0.3 : MIN_CROP;
}

/** Largest box (w, h) in box units. */
export function maxSize(s: PickerSpace): { w: number; h: number } {
  if (s.globe) {
    const eq = s.canvas.width * unitPerPx(s);
    return { w: eq / 2, h: (eq / 360) * 2 * (MAX_FRAME_LAT - 4) };
  }
  return { w: s.canvas.width * unitPerPx(s), h: s.canvas.height * unitPerPx(s) };
}

/** A frame for drawing only: child px = km (kmPerPx 1), so the outline is exact for any size. */
function unitFrame(s: PickerSpace, b: AreaBox): GlobeFrame {
  return makeGlobeFrame(s.canvas, { x: b.cx, y: b.cy }, b.w, b.h, { width: b.w, height: b.h });
}

/** Keep a box legal: size within [minSide, maxSize], off the poles (the whole box, not just the
 * centre), not across the date line, inside a flat canvas. */
export function clampBox(s: PickerSpace, b: AreaBox): AreaBox {
  const lo = minSide(s);
  const mx = maxSize(s);
  const w = Math.max(lo, Math.min(mx.w, b.w));
  const h = Math.max(lo, Math.min(mx.h, b.h));
  const { width: W, height: H } = s.canvas;
  if (!s.globe) {
    const u = unitPerPx(s);
    const hw = Math.min(W, w / u) / 2;
    const hh = Math.min(H, h / u) / 2;
    return { cx: Math.max(hw, Math.min(W - hw, b.cx)), cy: Math.max(hh, Math.min(H - hh, b.cy)), w: Math.min(w, W * u), h: Math.min(h, H * u) };
  }
  // Latitude: the box's half height in degrees, kept MAX_FRAME_LAT from either pole.
  const kd = (W * unitPerPx(s)) / 360;
  const lim = Math.max(0, MAX_FRAME_LAT - h / 2 / kd);
  const lat = Math.max(-lim, Math.min(lim, 90 - (b.cy / H) * 180));
  let cx = b.cx;
  const cy = ((90 - lat) / 180) * H;
  // Longitude: the outline's x extent must stay inside [0, W) (the width in degrees does not
  // depend on the longitude, so one shift is exact).
  const o = frameOutline(unitFrame(s, { cx, cy, w, h }), 8);
  let x0 = Infinity;
  let x1 = -Infinity;
  for (const p of o) {
    x0 = Math.min(x0, p.x);
    x1 = Math.max(x1, p.x);
  }
  if (x1 - x0 >= W) cx = W / 2;
  else if (x0 < 0) cx -= x0;
  else if (x1 > W) cx -= x1 - W;
  return { cx, cy, w, h };
}

/** The box's outline in parent px: the frame's real outline on a globe (`perSide` points a side,
 * clockwise from the top-left), the rect's 4 corners on a flat map. */
export function boxOutline(s: PickerSpace, b: AreaBox, perSide = 16): Pt[] {
  if (s.globe) return frameOutline(unitFrame(s, b), perSide);
  const r = flatRect(s, b);
  return [
    { x: r.x, y: r.y },
    { x: r.x + r.width, y: r.y },
    { x: r.x + r.width, y: r.y + r.height },
    { x: r.x, y: r.y + r.height },
  ];
}

/** The 4 corners in parent px: top-left, top-right, bottom-right, bottom-left. */
export function boxCorners(s: PickerSpace, b: AreaBox): [Pt, Pt, Pt, Pt] {
  if (s.globe) {
    const f = unitFrame(s, b);
    return [frameChildToParent(f, 0, 0), frameChildToParent(f, b.w, 0), frameChildToParent(f, b.w, b.h), frameChildToParent(f, 0, b.h)];
  }
  const o = boxOutline(s, b);
  return [o[0], o[1], o[2], o[3]];
}

function flatRect(s: PickerSpace, b: AreaBox): { x: number; y: number; width: number; height: number } {
  const u = unitPerPx(s);
  const w = b.w / u;
  const h = b.h / u;
  return { x: b.cx - w / 2, y: b.cy - h / 2, width: w, height: h };
}

/** The child canvas for a box: the long edge `longEdgePx`, the box's aspect kept, >= MIN_CANVAS. */
export function childSizeFor(b: Pick<AreaBox, 'w' | 'h'>, longEdgePx: number): { width: number; height: number } {
  const long = Math.max(b.w, b.h);
  const k = longEdgePx / long;
  const side = (n: number) => Math.max(MIN_CANVAS, Math.round(n * k));
  return { width: side(b.w), height: side(b.h) };
}

/** A globe child's frame (null on a flat parent). */
export function boxFrame(s: PickerSpace, b: AreaBox, child: { width: number; height: number }): GlobeFrame | null {
  return s.globe ? makeGlobeFrame(s.canvas, { x: b.cx, y: b.cy }, b.w, b.h, child) : null;
}

/** `doc.parent.rect` for the box: the frame's bounds on a globe, the integer rect on a flat map. */
export function boxRect(s: PickerSpace, b: AreaBox, frame: GlobeFrame | null = null): Rect {
  if (frame) return frameBounds(frame);
  const r = flatRect(s, b);
  const x = Math.round(r.x);
  const y = Math.round(r.y);
  return { x, y, width: Math.max(1, Math.round(r.x + r.width) - x), height: Math.max(1, Math.round(r.y + r.height) - y) };
}

/** Drag the whole box by (dx, dy) parent px. */
export function moveBox(s: PickerSpace, b: AreaBox, dx: number, dy: number): AreaBox {
  return clampBox(s, { ...b, cx: b.cx + dx, cy: b.cy + dy });
}

/** A box spanning two parent-px points: the size in box units measured along the latitude
 * halfway between them (true km on a globe), the centre at their midpoint. `aspect` (w / h)
 * keeps the shape: the bigger of the two sides wins. */
export function drawBox(s: PickerSpace, a: Pt, p: Pt, aspect: number | null = null): AreaBox {
  const cy = (a.y + p.y) / 2;
  let w = Math.abs(p.x - a.x) * rowUnitPerPx(s, cy);
  let h = Math.abs(p.y - a.y) * unitPerPx(s);
  if (aspect && aspect > 0) {
    if (w / h > aspect) h = w / aspect;
    else w = h * aspect;
  }
  // With the aspect kept, grow away from the anchor so the anchor stays put.
  const sx = p.x >= a.x ? 1 : -1;
  const sy = p.y >= a.y ? 1 : -1;
  const cyK = a.y + (sy * h) / unitPerPx(s) / 2;
  const cx = a.x + (sx * w) / rowUnitPerPx(s, cyK) / 2;
  return clampBox(s, { cx, cy: cyK, w, h });
}

/** Drag corner `corner` (0 top-left, 1 top-right, 2 bottom-right, 3 bottom-left) to `p`; the
 * opposite corner stays where it is. Shift (`keepAspect`) keeps the box's shape. */
export function resizeBox(s: PickerSpace, b: AreaBox, corner: 0 | 1 | 2 | 3, p: Pt, keepAspect: boolean): AreaBox {
  const opp = boxCorners(s, b)[(corner + 2) % 4];
  return drawBox(s, opp, p, keepAspect ? b.w / b.h : null);
}

/** The box a chip puts down: the rung's recommended size along the long edge, the aspect of
 * the box already there (else the mockup's 1180 x 820), centred on `centre`. Without a scale
 * the box keeps its size (a rung's km mean nothing then). */
export const DEFAULT_ASPECT = 1180 / 820;
export function boxForRung(s: PickerSpace, r: Rung, centre: Pt, prev: AreaBox | null): AreaBox {
  const aspect = prev ? prev.w / prev.h : DEFAULT_ASPECT;
  if (!s.kmPerPx) {
    const long = prev ? Math.max(prev.w, prev.h) : Math.max(s.canvas.width, s.canvas.height) / 4;
    return clampBox(s, { cx: centre.x, cy: centre.y, w: aspect >= 1 ? long : long * aspect, h: aspect >= 1 ? long / aspect : long });
  }
  const long = r.recommendedKm;
  return clampBox(s, { cx: centre.x, cy: centre.y, w: aspect >= 1 ? long : long * aspect, h: aspect >= 1 ? long / aspect : long });
}

/** Even-odd point in polygon. */
export function pointInPolygon(p: Pt, poly: readonly Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const c = poly[j];
    if (a.y > p.y !== c.y > p.y && p.x < ((c.x - a.x) * (p.y - a.y)) / (c.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** SVG `points` for a polygon through a point mapper (e.g. image px -> screen px). Points the
 * mapper drops (null: the far side of a globe) are skipped. */
export function svgPoints(poly: readonly Pt[], toScreen: (p: Pt) => Pt | null): string {
  const out: string[] = [];
  for (const p of poly) {
    const s = toScreen(p);
    if (s) out.push(`${s.x.toFixed(1)},${s.y.toFixed(1)}`);
  }
  return out.join(' ');
}

/** The rungs offered as chips: the children of the parent's size (no "world"). */
export function pickerRungs(s: PickerSpace): Rung[] {
  return childRungs(s.kmPerPx ? parentLongUnits(s) : null);
}

/** The fit bars: the picked rung and its neighbours on the ladder (those offered). */
export function fitBarRungs(offered: readonly Rung[], picked: RungId): Rung[] {
  const i = offered.findIndex((r) => r.id === picked);
  if (i < 0) return [];
  return offered.slice(Math.max(0, i - 1), i + 2);
}

/** The good range's place on a fit bar (scaleLadder.fitFor's log bar, widened 4x each way). */
export function goodZone(r: Rung): { from: number; to: number } {
  const span = Math.log(r.maxKm / r.minKm) + 2 * Math.log(4);
  return { from: Math.log(4) / span, to: (Math.log(4) + Math.log(r.maxKm / r.minKm)) / span };
}

export interface BoxFacts {
  /** Box size, km (null without a scale). */
  widthKm: number | null;
  heightKm: number | null;
  longKm: number | null;
  areaKm2: number | null;
  /** Box size in parent px (flat) - for maps without a scale. */
  widthPx: number;
  heightPx: number;
  /** Centre, degrees (globe only). */
  lat: number | null;
  lon: number | null;
  /** The kind it will be: the picked one, else the best match. */
  rung: Rung;
  child: { width: number; height: number };
  /** km per child px (null without a scale). */
  childKmPerPx: number | null;
  /** How many times finer than the parent (parent km per px at the centre row / child's). */
  zoom: number;
  mode: ChildMode;
  frame: GlobeFrame | null;
  rect: Rect;
}

/** Everything the card says about a box. `childOverride` replaces the rung's size (a flat map's
 * resolution choice). */
export function boxFacts(s: PickerSpace, b: AreaBox, picked: RungId | null, childOverride?: { width: number; height: number }): BoxFacts {
  const scaled = !!s.kmPerPx;
  const longKm = Math.max(b.w, b.h);
  const rung = picked ? (LADDER.find((r) => r.id === picked) ?? bestRung(longKm)) : scaled ? bestRung(longKm) : LADDER.find((r) => r.id === 'kingdom')!;
  const child = childOverride ?? childSizeFor(b, rung.longEdgePx);
  const frame = boxFrame(s, b, child);
  const rect = boxRect(s, b, frame);
  const ll = s.globe ? pxToLonLat(b.cx, b.cy, s.canvas.width, s.canvas.height) : null;
  const childKmPerPx = scaled ? Math.max(b.w / child.width, b.h / child.height) : null;
  // Parent units per px along the centre row, over the child's.
  const childUnitPerPx = Math.max(b.w / child.width, b.h / child.height);
  const zoom = rowUnitPerPx(s, b.cy) / childUnitPerPx;
  const u = unitPerPx(s);
  return {
    widthKm: scaled ? b.w : null,
    heightKm: scaled ? b.h : null,
    longKm: scaled ? longKm : null,
    areaKm2: scaled ? b.w * b.h : null,
    widthPx: s.globe ? b.w / rowUnitPerPx(s, b.cy) : b.w / u,
    heightPx: b.h / u,
    lat: ll ? ll.lat : null,
    lon: ll ? ll.lon : null,
    rung,
    child,
    childKmPerPx,
    zoom,
    mode: modeForZoom(zoom, rung?.id),
    frame,
    rect,
  };
}

/** F20: a real place's rings centred in the box, in parent px (flat [x, y] point lists). */
export function placeOutline(s: PickerSpace, b: AreaBox, place: PlaceKm): Pt[][] {
  if (s.globe) {
    const f = unitFrame(s, b);
    return place.rings.map((r) => {
      const out: Pt[] = [];
      for (let i = 0; i + 1 < r.length; i += 2) out.push(frameChildToParent(f, b.w / 2 + r[i], b.h / 2 - r[i + 1]));
      return out;
    });
  }
  const u = unitPerPx(s);
  return place.rings.map((r) => {
    const out: Pt[] = [];
    for (let i = 0; i + 1 < r.length; i += 2) out.push({ x: b.cx + r[i] / u, y: b.cy - r[i + 1] / u });
    return out;
  });
}

/** Below this many screen px across, a box gets the magnifier ring (a city on a world map). */
export const MAGNIFY_BELOW_PX = 12;

/** "1,180 × 820 km" / "640 × 410 px". */
export function formatBoxSize(f: Pick<BoxFacts, 'widthKm' | 'heightKm' | 'widthPx' | 'heightPx'>): string {
  if (f.widthKm !== null && f.heightKm !== null) {
    const big = Math.max(f.widthKm, f.heightKm) >= 10;
    const n = (v: number) => (big ? Math.round(v).toLocaleString('en-US') : v >= 1 ? v.toFixed(1) : `${Math.round(v * 1000)}`);
    const unit = big || Math.max(f.widthKm, f.heightKm) >= 1 ? 'km' : 'm';
    return `${n(f.widthKm)} × ${n(f.heightKm)} ${unit}`;
  }
  return `${Math.round(f.widthPx).toLocaleString('en-US')} × ${Math.round(f.heightPx).toLocaleString('en-US')} px`;
}

/** "34×" / "2.5×" / "0.6×". */
export function formatZoom(z: number): string {
  if (z >= 10) return `${Math.round(z).toLocaleString('en-US')}×`;
  return `${z.toFixed(1).replace(/\.0$/, '')}×`;
}

/** "38° N" for the Area row. */
export function formatLat(lat: number): string {
  return `${Math.round(Math.abs(lat))}° ${lat >= 0 ? 'N' : 'S'}`;
}
