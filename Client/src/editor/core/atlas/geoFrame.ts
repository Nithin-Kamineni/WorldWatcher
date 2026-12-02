/** Where a child map sits in its parent, in true kilometres (Plan 12 S5, "Part of my world").
 *
 * The old detail map was a raw pixel crop resampled to the child's size (detailRect.ts). On a
 * globe (equirect, 2:1) that is wrong away from the equator: every row of an equirectangular map
 * is stretched sideways by 1 / cos(latitude), so a crop at 60 degrees came out 2x too wide.
 *
 * A child of a globe now carries a **frame**: a sinusoidal projection re-centred on the box's
 * centre (lat0, lon0) at a fixed km per child px. Sinusoidal is true scale along every parallel
 * and along the central meridian, which is what makes the box a true size wherever it sits; its
 * shear away from the central meridian is small at the sizes a child map covers (a continent at
 * 35 degrees). Two properties the rest of the code leans on:
 *
 *   - a child ROW is one latitude, so the parent row it reads is constant along it, and the
 *     parent x is LINEAR in the child x within the row (`frameRows`) - resampling stays a row
 *     sweep, no per-pixel trig;
 *   - both directions are closed-form (`frameChildToParent` / `frameParentToChild`), so vectors
 *     go down, edits go back up, and an outline can be drawn on the parent.
 *
 * A flat parent needs no frame: its child stays the axis-aligned rect of detailRect.ts.
 *
 * Longitudes are unwrapped around lon0, so a parent x may fall outside [0, width) for a box
 * across the date line; raster reads wrap (`wrapX`), vectors keep the continuous value.
 *
 * Pure, deterministic (Math.cos / Math.sin only per row or per point). `geoFrame.test.ts`. */
import type { Rect } from './detailRect';

/** The New map default equator (globeReady.DEFAULT_EQUATOR.km is 40,000) - the mockups' figure,
 * used when a globe has no units of its own. */
export const NOMINAL_EQUATOR_KM = 40075;
const D2R = Math.PI / 180;
/** No box reaches closer to a pole than this (a sinusoidal row at the pole has zero width). */
export const MAX_FRAME_LAT = 84;

export interface GlobeFrame {
  kind: 'globe';
  /** Centre of the child, degrees (north +, east +). */
  lat0: number;
  lon0: number;
  /** km per CHILD image px (both axes). */
  kmPerPx: number;
  /** The parent canvas the frame was made against (equirect, 2:1). */
  parentWidth: number;
  parentHeight: number;
  /** The parent's equator length, km. */
  equatorKm: number;
  /** The child canvas. */
  childWidth: number;
  childHeight: number;
}

export type ChildFrame = GlobeFrame;

export interface Pt {
  x: number;
  y: number;
}

interface CanvasLike {
  width: number;
  height: number;
  projection?: 'flat' | 'equirect';
  units?: { name: string; perPixel: number };
}

/** km per canvas px from the map's units (null for battle units / none). */
export function unitsKmPerPx(canvas: CanvasLike): number | null {
  const u = canvas.units;
  if (!u || !(u.perPixel > 0)) return null;
  if (u.name === 'km') return u.perPixel;
  if (u.name === 'mi') return u.perPixel * 1.609344;
  return null;
}

/** km per px of a parent: its units, else (a globe) the nominal Earth equator, else null. On a
 * globe this is the EQUATOR's scale - rows nearer the poles are finer by cos(latitude). */
export function parentKmPerPx(canvas: CanvasLike): number | null {
  const k = unitsKmPerPx(canvas);
  if (k) return k;
  if (canvas.projection === 'equirect') return NOMINAL_EQUATOR_KM / canvas.width;
  return null;
}

export const isGlobe = (canvas: CanvasLike): boolean => canvas.projection === 'equirect';

/** Equirect px -> lon / lat (degrees). x is not wrapped. */
export function pxToLonLat(x: number, y: number, w: number, h: number): { lon: number; lat: number } {
  return { lon: (x / w) * 360 - 180, lat: 90 - (y / h) * 180 };
}

export function lonLatToPx(lon: number, lat: number, w: number, h: number): Pt {
  return { x: ((lon + 180) / 360) * w, y: ((90 - lat) / 180) * h };
}

/** Wrap a longitude difference into [-180, 180). */
export function wrapDeg(d: number): number {
  return ((((d + 180) % 360) + 360) % 360) - 180;
}

const kmPerDeg = (f: Pick<GlobeFrame, 'equatorKm'>) => f.equatorKm / 360;

/** The frame for a box of `widthKm` x `heightKm` centred on parent px `centre`, at `childWidth` x
 * `childHeight` child px (the long edge decides km per px; the caller keeps the aspect). The
 * centre latitude is clamped so the box stays off the poles. */
export function makeGlobeFrame(parent: CanvasLike, centre: Pt, widthKm: number, heightKm: number, child: { width: number; height: number }): GlobeFrame {
  const equatorKm = (parentKmPerPx(parent) ?? NOMINAL_EQUATOR_KM / parent.width) * parent.width;
  const { lon, lat } = pxToLonLat(centre.x, centre.y, parent.width, parent.height);
  const kmPerPx = Math.max(widthKm / child.width, heightKm / child.height);
  const halfDeg = (child.height * kmPerPx) / 2 / (equatorKm / 360);
  const lim = Math.max(0, MAX_FRAME_LAT - halfDeg);
  return {
    kind: 'globe',
    lat0: Math.max(-lim, Math.min(lim, lat)),
    lon0: wrapDeg(lon),
    kmPerPx,
    parentWidth: parent.width,
    parentHeight: parent.height,
    equatorKm,
    childWidth: child.width,
    childHeight: child.height,
  };
}

/** Child image px -> parent image px (x unwrapped around lon0). */
export function frameChildToParent(f: GlobeFrame, u: number, v: number): Pt {
  const kd = kmPerDeg(f);
  const north = (f.childHeight / 2 - v) * f.kmPerPx;
  const east = (u - f.childWidth / 2) * f.kmPerPx;
  const lat = f.lat0 + north / kd;
  const c = Math.max(1e-6, Math.cos(lat * D2R));
  const lon = f.lon0 + east / (kd * c);
  return lonLatToPx(lon, lat, f.parentWidth, f.parentHeight);
}

/** Parent image px -> child image px (the longitude is taken the short way round from lon0). */
export function frameParentToChild(f: GlobeFrame, x: number, y: number): Pt {
  const kd = kmPerDeg(f);
  const { lon, lat } = pxToLonLat(x, y, f.parentWidth, f.parentHeight);
  const c = Math.cos(lat * D2R);
  const east = wrapDeg(lon - f.lon0) * kd * c;
  const north = (lat - f.lat0) * kd;
  return { x: f.childWidth / 2 + east / f.kmPerPx, y: f.childHeight / 2 - north / f.kmPerPx };
}

/** The child's outline in parent px: `perSide` points per side, clockwise from the top-left. */
export function frameOutline(f: GlobeFrame, perSide = 16): Pt[] {
  const out: Pt[] = [];
  const W = f.childWidth;
  const H = f.childHeight;
  for (let i = 0; i < perSide; i++) out.push(frameChildToParent(f, (W * i) / perSide, 0));
  for (let i = 0; i < perSide; i++) out.push(frameChildToParent(f, W, (H * i) / perSide));
  for (let i = 0; i < perSide; i++) out.push(frameChildToParent(f, W - (W * i) / perSide, H));
  for (let i = 0; i < perSide; i++) out.push(frameChildToParent(f, 0, H - (H * i) / perSide));
  return out;
}

/** Bounding box of the outline in parent px, integer, NOT clamped (x may leave [0, W) across the
 * date line). This is what `doc.parent.rect` holds for a framed child. */
export function frameBounds(f: GlobeFrame): Rect {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of frameOutline(f, 24)) {
    if (p.x < x0) x0 = p.x;
    if (p.x > x1) x1 = p.x;
    if (p.y < y0) y0 = p.y;
    if (p.y > y1) y1 = p.y;
  }
  const x = Math.floor(x0);
  const y = Math.max(0, Math.floor(y0));
  return { x, y, width: Math.max(1, Math.ceil(x1) - x), height: Math.max(1, Math.min(f.parentHeight, Math.ceil(y1)) - y) };
}

/** Per child MASK row: the parent mask row it reads and the parent mask x of each child mask px,
 * linear in the column: `sy`, `a`, `b` with parent x = a + b * (column + 0.5) - 0.5 (pixel-centre
 * convention of detailResample.ts). Flat array of 3 per row. `scaleP` / `scaleC` are mask px per
 * image px of the parent and child stores. */
export function frameRows(f: GlobeFrame, scaleP: number, scaleC: number, dstH: number): Float64Array {
  const out = new Float64Array(dstH * 3);
  const kd = kmPerDeg(f);
  const pxPerDegX = f.parentWidth / 360;
  for (let r = 0; r < dstH; r++) {
    const v = (r + 0.5) / scaleC;
    const lat = f.lat0 + ((f.childHeight / 2 - v) * f.kmPerPx) / kd;
    const c = Math.max(1e-6, Math.cos(lat * D2R));
    // parent image x = X0 + (u - W/2) * k, with u = (col + 0.5) / scaleC
    const k = (f.kmPerPx / (kd * c)) * pxPerDegX;
    const X0 = ((f.lon0 + 180) / 360) * f.parentWidth;
    out[r * 3] = ((90 - lat) / 180) * f.parentHeight * scaleP - 0.5;
    out[r * 3 + 1] = (X0 - (f.childWidth / 2) * k) * scaleP;
    out[r * 3 + 2] = (k / scaleC) * scaleP;
  }
  return out;
}

/** Map a flat point array through a function. */
export function mapFlat(points: readonly number[], fn: (x: number, y: number) => Pt): number[] {
  const out = new Array<number>(points.length);
  for (let i = 0; i + 1 < points.length; i += 2) {
    const p = fn(points[i], points[i + 1]);
    out[i] = p.x;
    out[i + 1] = p.y;
  }
  return out;
}

/** The size of a parent-px rect in km: on a globe, east-west measured along the centre row. */
export function rectKm(canvas: CanvasLike, r: Rect): { widthKm: number; heightKm: number; latC: number | null } | null {
  const k = parentKmPerPx(canvas);
  if (!k) return null;
  if (!isGlobe(canvas)) return { widthKm: r.width * k, heightKm: r.height * k, latC: null };
  const latC = 90 - ((r.y + r.height / 2) / canvas.height) * 180;
  return { widthKm: r.width * k * Math.cos(latC * D2R), heightKm: r.height * k, latC };
}

/** "38° N, 12° E". */
export function formatLatLon(lat: number, lon: number): string {
  const la = Math.round(Math.abs(lat));
  const lo = Math.round(Math.abs(wrapDeg(lon)));
  return `${la}° ${lat >= 0 ? 'N' : 'S'}, ${lo}° ${wrapDeg(lon) >= 0 ? 'E' : 'W'}`;
}
