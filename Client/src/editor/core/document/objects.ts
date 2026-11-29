/** Placed objects - stamps, scattered trees, mountains, towns (Phase 4, Plan/05 §1.1).
 *
 * `doc.objects[layerId]` is an UNORDERED set of `PlacedObject`s keyed by `id`: draw order is
 * computed (`compareDrawOrder`: Y-sort when the layer sorts by Y, then `z`, then id), never the
 * array position. That makes every edit a small delta - put these, remove those - which is what
 * the journal and undo store (`ObjectDelta`), instead of the whole 50k-object array.
 *
 * Pure; no React, no Pixi. `objects.test.ts`. */

/** One placed stamp. Image px, anchored at the asset's anchor point (`anchorX/Y` of its sprite).
 * Optional fields are omitted when default, so a 50k-tree forest stays small in the JSON. */
export interface PlacedObject {
  /** Stable, unique within the document. Scatter derives it from the seed (deterministic). */
  id: string;
  /** editor_assets id. */
  asset: string;
  x: number;
  y: number;
  /** Radians, clockwise. Default 0. */
  rot?: number;
  /** Uniform scale x the asset's default scale. Default 1. */
  scale?: number;
  flipX?: boolean;
  flipY?: boolean;
  /** Order key inside the layer (bring forward/back). Default 0. Ties break on y (when the layer
   * Y-sorts), then id. */
  z?: number;
  /** Wonderdraft's 3 custom-colour masks: '#rrggbb' per slot, null = the art's own colour. */
  colours?: [string | null, string | null, string | null];
  /** Hue shift (degrees), saturation and value multipliers. */
  hsv?: { h: number; s: number; v: number };
  /** Paintable tint: mix toward `colour` by `amount` 0..1 (WD colorize: desaturate, then mix). */
  tint?: { colour: string; amount: number };
  outline?: { width: number; colour: string };
  /** Per-object drop shadow; absent = the layer's (`layer.params.shadow`). null = explicitly off. */
  shadow?: ObjectShadow | null;
  /** Group id (select/transform "group"): objects sharing it select and move together. */
  group?: string;
}

export interface ObjectShadow {
  /** Image px. */
  dx: number;
  dy: number;
  blur: number;
  /** 0..1 */
  opacity: number;
  colour?: string;
}

/** What one edit does to one layer's objects: install `put` (replacing by id, or adding), then
 * delete `remove`. Undo is the inverse delta. */
export interface ObjectDelta {
  put: PlacedObject[];
  remove: string[];
}

const HEX = /^#[0-9a-fA-F]{6}$/;
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** One stored object, validated - or null when it can't be drawn (no id/asset/position). Unknown
 * keys are dropped; bad optional fields fall back to their default (omitted). */
export function normalizeObject(raw: unknown): PlacedObject | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !r.id || typeof r.asset !== 'string' || !r.asset || !finite(r.x) || !finite(r.y)) return null;
  const o: PlacedObject = { id: r.id, asset: r.asset, x: r.x, y: r.y };
  if (finite(r.rot) && r.rot !== 0) o.rot = r.rot;
  if (finite(r.scale) && r.scale > 0 && r.scale !== 1) o.scale = r.scale;
  if (r.flipX === true) o.flipX = true;
  if (r.flipY === true) o.flipY = true;
  if (finite(r.z) && r.z !== 0) o.z = r.z;
  if (Array.isArray(r.colours) && r.colours.length === 3) {
    const c = r.colours.map((v) => (typeof v === 'string' && HEX.test(v) ? v : null)) as [string | null, string | null, string | null];
    if (c.some((v) => v !== null)) o.colours = c;
  }
  const hsv = r.hsv as Record<string, unknown> | undefined;
  if (hsv && finite(hsv.h) && finite(hsv.s) && finite(hsv.v)) o.hsv = { h: hsv.h, s: hsv.s, v: hsv.v };
  const tint = r.tint as Record<string, unknown> | undefined;
  if (tint && typeof tint.colour === 'string' && HEX.test(tint.colour) && finite(tint.amount)) o.tint = { colour: tint.colour, amount: Math.min(1, Math.max(0, tint.amount)) };
  const ol = r.outline as Record<string, unknown> | undefined;
  if (ol && finite(ol.width) && ol.width > 0 && typeof ol.colour === 'string' && HEX.test(ol.colour)) o.outline = { width: ol.width, colour: ol.colour };
  if (r.shadow === null) o.shadow = null;
  else {
    const sh = normalizeShadow(r.shadow);
    if (sh) o.shadow = sh;
  }
  if (typeof r.group === 'string' && r.group) o.group = r.group;
  return o;
}

export function normalizeShadow(raw: unknown): ObjectShadow | null {
  if (!raw || typeof raw !== 'object') return null;
  const s = raw as Record<string, unknown>;
  if (!finite(s.dx) || !finite(s.dy) || !finite(s.blur) || !finite(s.opacity)) return null;
  const out: ObjectShadow = { dx: s.dx, dy: s.dy, blur: Math.max(0, s.blur), opacity: Math.min(1, Math.max(0, s.opacity)) };
  if (typeof s.colour === 'string' && HEX.test(s.colour)) out.colour = s.colour;
  return out;
}

/** A stored layer's objects: invalid ones dropped, duplicate ids keep the first. */
export function normalizeObjects(raw: unknown): PlacedObject[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: PlacedObject[] = [];
  for (const r of raw) {
    const o = normalizeObject(r);
    if (!o || seen.has(o.id)) continue;
    seen.add(o.id);
    out.push(o);
  }
  return out;
}

/** Apply a delta to a layer's array, immutably (a new array; untouched objects keep identity).
 * Put replaces an existing id in place or appends; remove drops ids (missing ids are ignored). */
export function applyObjectDelta<T extends { id: string } = PlacedObject>(list: readonly T[] | undefined, delta: { put: T[]; remove: string[] }): T[] {
  const src = list ?? [];
  if (delta.put.length === 0 && delta.remove.length === 0) return src.slice();
  const put = new Map<string, T>();
  for (const o of delta.put) put.set(o.id, o);
  const remove = new Set(delta.remove);
  const out: T[] = [];
  for (const o of src) {
    if (remove.has(o.id)) continue;
    const p = put.get(o.id);
    if (p) {
      out.push(p);
      put.delete(o.id);
    } else out.push(o);
  }
  for (const p of put.values()) if (!remove.has(p.id)) out.push(p);
  return out;
}

/** The inverse of `delta` against `list` (the state BEFORE it applies): undo data. */
export function invertObjectDelta<T extends { id: string } = PlacedObject>(list: readonly T[] | undefined, delta: { put: T[]; remove: string[] }): { put: T[]; remove: string[] } {
  const byId = new Map<string, T>();
  for (const o of list ?? []) byId.set(o.id, o);
  const put: T[] = [];
  const remove: string[] = [];
  const touched = new Set<string>();
  for (const o of delta.put) {
    if (touched.has(o.id)) continue;
    touched.add(o.id);
    const before = byId.get(o.id);
    if (before) put.push(before);
    else remove.push(o.id);
  }
  for (const id of delta.remove) {
    // Put AND removed in one delta: the put branch above already restores the before (or
    // removes an id that didn't exist, which is a no-op).
    if (touched.has(id)) continue;
    touched.add(id);
    const before = byId.get(id);
    if (before) put.push(before);
  }
  return { put, remove };
}

/** Draw order: lower first. `ySort` = Wonderdraft's "lower items overlap upper ones". */
export function compareDrawOrder(a: PlacedObject, b: PlacedObject, ySort: boolean): number {
  const za = a.z ?? 0;
  const zb = b.z ?? 0;
  if (za !== zb) return za - zb;
  if (ySort && a.y !== b.y) return a.y - b.y;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Whether a stamps layer Y-sorts (default ON - the Wonderdraft default, decided 2026-11-28). */
export function layerYSort(params: Record<string, unknown> | undefined): boolean {
  return params?.ySort !== false;
}

/** The layer's default drop shadow (`layer.params.shadow`), or null when off. New stamps layers
 * get one ON for battlemaps and OFF for atlas maps (decided 2026-11-28). */
export function layerShadow(params: Record<string, unknown> | undefined): ObjectShadow | null {
  return normalizeShadow(params?.shadow);
}

export const DEFAULT_SHADOW: ObjectShadow = { dx: 6, dy: 8, blur: 8, opacity: 0.45, colour: '#000000' };

let seq = 0;
/** A fresh id for a hand-placed object (the journal records objects whole, so replay doesn't
 * need it to be deterministic; scatter makes its own from the seed). */
export function newObjectId(): string {
  seq = (seq + 1) % 0x10000;
  const rnd = typeof crypto !== 'undefined' && 'getRandomValues' in crypto ? crypto.getRandomValues(new Uint32Array(2)) : [Math.random() * 2 ** 32, Math.random() * 2 ** 32];
  return `o${(rnd[0] >>> 0).toString(36)}${(rnd[1] >>> 0).toString(36)}${seq.toString(36)}`;
}

/** Rough JSON size of a delta, for undo RAM accounting. */
export function deltaBytes(d: ObjectDelta): number {
  return d.put.length * 120 + d.remove.length * 16;
}
