/** Placed rivers (Plan/11 UI4, ED3a 5): what a laid river WAS, so it can be re-edited.
 *
 * The water itself is still raster - a river is painted into the one map-wide freshwater mask
 * exactly as before, and the goldens are untouched. `doc.rivers` keeps only the course and the
 * settings beside it, which is what lets "Re-draw" erase the old footprint and lay the same river
 * again with a point moved or a wider bed.
 *
 * It is NOT a `VectorCollection`: rivers live on the freshwater layer (a raster layer), they are
 * never drawn as vectors, and nothing else in the vector machinery applies. The array is edited
 * with `Editor.patch`, inside the same history group as the raster edit, so a river and its water
 * are one undo step.
 *
 * `rivers` is omitted from a document with none, so an older map simply has no key and stays
 * raster-only (its water is still there, it just cannot be re-edited). Pure. */
import type { RiverParams, RiverPoint } from '../procgen/river';

export interface RiverItem {
  id: string;
  /** The clicked course, FLAT image px, source first: [x0, y0, x1, y1, ...]. */
  points: number[];
  width: number;
  roughness: number;
  meander: number;
  fadeIn: boolean;
  taper: boolean;
  seed: number;
}

let seq = 0;

export function newRiverId(): string {
  seq = (seq + 1) % 0x10000;
  const rnd = typeof crypto !== 'undefined' && 'getRandomValues' in crypto ? crypto.getRandomValues(new Uint32Array(2)) : [Math.random() * 2 ** 32, Math.random() * 2 ** 32];
  return `rv${(rnd[0] >>> 0).toString(36)}${(rnd[1] >>> 0).toString(36)}${seq.toString(36)}`;
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** One stored river, or null when it is unusable (no id, fewer than two points). */
export function normalizeRiver(raw: unknown): RiverItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !r.id) return null;
  if (!Array.isArray(r.points) || r.points.length < 4) return null;
  const points: number[] = [];
  for (const v of r.points) {
    if (!finite(v)) return null;
    points.push(v);
  }
  if (points.length % 2) points.pop();
  if (points.length < 4) return null;
  return {
    id: r.id,
    points,
    width: finite(r.width) ? r.width : 16,
    roughness: finite(r.roughness) ? r.roughness : 0.5,
    meander: finite(r.meander) ? r.meander : 40,
    fadeIn: r.fadeIn !== false,
    taper: r.taper !== false,
    seed: finite(r.seed) ? Math.floor(r.seed) >>> 0 : 1,
  };
}

/** A stored list: invalid entries dropped, duplicate ids keep the first. */
export function normalizeRivers(raw: unknown): RiverItem[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: RiverItem[] = [];
  for (const r of raw) {
    const it = normalizeRiver(r);
    if (!it || seen.has(it.id)) continue;
    seen.add(it.id);
    out.push(it);
  }
  return out;
}

/** The course as the procgen functions want it. */
export function riverPoints(item: Pick<RiverItem, 'points'>): RiverPoint[] {
  const out: RiverPoint[] = [];
  for (let i = 0; i + 1 < item.points.length; i += 2) out.push({ x: item.points[i], y: item.points[i + 1] });
  return out;
}

export function flattenRiverPoints(points: ReadonlyArray<RiverPoint>): number[] {
  const out: number[] = [];
  for (const p of points) out.push(p.x, p.y);
  return out;
}

/** The settings as the rasteriser wants them. */
export function riverItemParams(item: RiverItem): RiverParams {
  return { width: item.width, roughness: item.roughness, meander: item.meander, fadeIn: item.fadeIn, taper: item.taper, seed: item.seed };
}

/** A rough world-px box of where a river's water can reach, for "does it overlap?" prefilters.
 * Deliberately generous - meander wanders, roughness frays the banks. */
export function riverRoughBounds(item: RiverItem): { x0: number; y0: number; x1: number; y1: number } {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let i = 0; i + 1 < item.points.length; i += 2) {
    x0 = Math.min(x0, item.points[i]);
    x1 = Math.max(x1, item.points[i]);
    y0 = Math.min(y0, item.points[i + 1]);
    y1 = Math.max(y1, item.points[i + 1]);
  }
  const pad = item.width * (1 + item.roughness) + item.meander + 8;
  return { x0: x0 - pad, y0: y0 - pad, x1: x1 + pad, y1: y1 + pad };
}

export function riversOverlap(a: RiverItem, b: RiverItem): boolean {
  const p = riverRoughBounds(a);
  const q = riverRoughBounds(b);
  return p.x0 <= q.x1 && q.x0 <= p.x1 && p.y0 <= q.y1 && q.y0 <= p.y1;
}
