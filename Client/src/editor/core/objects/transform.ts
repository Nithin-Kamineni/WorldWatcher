/** Select/transform maths for placed objects (Phase 4, ED4 scope d). Pure: no Editor, no React,
 * no Pixi - `transform.test.ts`.
 *
 * Everything composes with THE object model in `geometry.ts` (anchor at (x, y), scale x the
 * asset's default scale, flip about the anchor, then rotate clockwise about the anchor):
 *
 *   image(l) = anchor + R(rot) . F . s . (l - anchorPoint)
 *
 * - rotate a set by t about P:  anchor' = P + R(t)(anchor - P),  rot' = rot + t (flips unchanged)
 * - scale a set by k about P:   anchor' = P + k(anchor - P),     scale' = scale * k (uniform only -
 *   an object has no non-uniform scale, so neither does a set)
 * - mirror a set left-right about x = c: anchor.x' = 2c - x, rot' = -rot, flipX toggled
 *   (because M.R(rot).F = R(-rot).M.F, and M.F is F with x negated); top-bottom likewise with flipY.
 *
 * Every function returns NEW objects (untouched fields keep identity) with default-valued
 * fields omitted, like `normalizeObject`. Align/distribute treat a group as one unit. */
import type { EditorAssetInfo } from '../assets/types';
import type { PlacedObject } from '../document/objects';
import { objectAABB, quadAABB, type AABB, type Pt } from './geometry';

export type AssetLookup = (id: string) => EditorAssetInfo | undefined;

const TAU = Math.PI * 2;
/** Smallest object scale a transform may produce (x the asset's default). */
export const MIN_OBJECT_SCALE = 0.02;
export const MAX_OBJECT_SCALE = 50;

/** Angle in (-PI, PI]. */
export function normAngle(r: number): number {
  let a = r % TAU;
  if (a <= -Math.PI) a += TAU;
  else if (a > Math.PI) a -= TAU;
  // Kill float dust so a 4x90 deg turn comes back to exactly 0.
  return Math.abs(a) < 1e-12 ? 0 : a;
}

export function snapAngle(rad: number, stepDeg: number): number {
  const step = (stepDeg * Math.PI) / 180;
  return Math.round(rad / step) * step;
}

/** Drop default-valued transform fields (rot 0, scale 1, flips false) so the JSON stays small. */
export function tidy(o: PlacedObject): PlacedObject {
  if (o.rot !== undefined && o.rot === 0) {
    const { rot: _r, ...rest } = o;
    void _r;
    o = rest;
  }
  if (o.scale !== undefined && Math.abs(o.scale - 1) < 1e-9) {
    const { scale: _s, ...rest } = o;
    void _s;
    o = rest;
  }
  if (o.flipX === false) {
    const { flipX: _f, ...rest } = o;
    void _f;
    o = rest;
  }
  if (o.flipY === false) {
    const { flipY: _f, ...rest } = o;
    void _f;
    o = rest;
  }
  return o;
}

/** The union of the objects' (rotated) rects, image px. Null for none. */
export function selectionBounds(objs: readonly PlacedObject[], asset: AssetLookup): AABB | null {
  if (!objs.length) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const o of objs) {
    const b = objectAABB(o, asset(o.asset));
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  }
  return { minX, minY, maxX, maxY };
}

export function boxCentre(b: AABB): Pt {
  return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
}

export function moveObjects(objs: readonly PlacedObject[], dx: number, dy: number): PlacedObject[] {
  return objs.map((o) => ({ ...o, x: o.x + dx, y: o.y + dy }));
}

/** Rotate the set by `rad` (clockwise in image space, y down) about `pivot`. */
export function rotateObjects(objs: readonly PlacedObject[], rad: number, pivot: Pt): PlacedObject[] {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return objs.map((o) => {
    const dx = o.x - pivot.x;
    const dy = o.y - pivot.y;
    return tidy({ ...o, x: pivot.x + dx * c - dy * s, y: pivot.y + dx * s + dy * c, rot: normAngle((o.rot ?? 0) + rad) });
  });
}

/** Clamp a set-scale factor so no object leaves [MIN_OBJECT_SCALE, MAX_OBJECT_SCALE]. */
export function clampScaleFactor(objs: readonly PlacedObject[], k: number): number {
  if (!(k > 0)) k = 1e-6;
  let lo = 0;
  let hi = Infinity;
  for (const o of objs) {
    const s = o.scale ?? 1;
    lo = Math.max(lo, MIN_OBJECT_SCALE / s);
    hi = Math.min(hi, MAX_OBJECT_SCALE / s);
  }
  return Math.min(hi, Math.max(lo, k));
}

/** Scale the set uniformly by `k` about `pivot` (positions spread, each object grows). */
export function scaleObjects(objs: readonly PlacedObject[], k: number, pivot: Pt): PlacedObject[] {
  const f = clampScaleFactor(objs, k);
  return objs.map((o) => tidy({ ...o, x: pivot.x + (o.x - pivot.x) * f, y: pivot.y + (o.y - pivot.y) * f, scale: (o.scale ?? 1) * f }));
}

/** Mirror the set: 'x' = left-right about the vertical line through `pivot`, 'y' = top-bottom. */
export function flipObjects(objs: readonly PlacedObject[], axis: 'x' | 'y', pivot: Pt): PlacedObject[] {
  return objs.map((o) => {
    const r = o.rot ?? 0;
    const n: PlacedObject = axis === 'x' ? { ...o, x: 2 * pivot.x - o.x, flipX: !o.flipX } : { ...o, y: 2 * pivot.y - o.y, flipY: !o.flipY };
    n.rot = normAngle(-r);
    return tidy(n);
  });
}

// ------------------------------------------------------------------------------ units

/** Objects grouped into transform units: one per `group` id, one per ungrouped object. */
export function units(objs: readonly PlacedObject[]): PlacedObject[][] {
  const byGroup = new Map<string, PlacedObject[]>();
  const out: PlacedObject[][] = [];
  for (const o of objs) {
    if (!o.group) {
      out.push([o]);
      continue;
    }
    let u = byGroup.get(o.group);
    if (!u) {
      u = [];
      byGroup.set(o.group, u);
      out.push(u);
    }
    u.push(o);
  }
  return out;
}

export type AlignMode = 'left' | 'centre' | 'right' | 'top' | 'middle' | 'bottom';
export const ALIGN_MODES: readonly AlignMode[] = ['left', 'centre', 'right', 'top', 'middle', 'bottom'];

/** Line every unit up with `target` (default: the selection's bounds). With one unit, pass a
 * target (the canvas) or nothing changes. Returns only the objects that moved. */
export function alignObjects(objs: readonly PlacedObject[], asset: AssetLookup, mode: AlignMode, target?: AABB): PlacedObject[] {
  const t = target ?? selectionBounds(objs, asset);
  if (!t) return [];
  const out: PlacedObject[] = [];
  for (const u of units(objs)) {
    const b = selectionBounds(u, asset)!;
    let dx = 0;
    let dy = 0;
    if (mode === 'left') dx = t.minX - b.minX;
    else if (mode === 'right') dx = t.maxX - b.maxX;
    else if (mode === 'centre') dx = (t.minX + t.maxX) / 2 - (b.minX + b.maxX) / 2;
    else if (mode === 'top') dy = t.minY - b.minY;
    else if (mode === 'bottom') dy = t.maxY - b.maxY;
    else dy = (t.minY + t.maxY) / 2 - (b.minY + b.maxY) / 2;
    if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) continue;
    out.push(...moveObjects(u, dx, dy));
  }
  return out;
}

/** Space the units' centres evenly between the outermost two along `axis` ('x' = horizontally).
 * Needs 3+ units; returns only the objects that moved. */
export function distributeObjects(objs: readonly PlacedObject[], asset: AssetLookup, axis: 'x' | 'y'): PlacedObject[] {
  const us = units(objs).map((u) => {
    const c = boxCentre(selectionBounds(u, asset)!);
    return { u, c: axis === 'x' ? c.x : c.y };
  });
  if (us.length < 3) return [];
  us.sort((a, b) => a.c - b.c);
  const first = us[0].c;
  const step = (us[us.length - 1].c - first) / (us.length - 1);
  const out: PlacedObject[] = [];
  us.forEach(({ u, c }, i) => {
    const d = first + step * i - c;
    if (Math.abs(d) < 1e-9) return;
    out.push(...(axis === 'x' ? moveObjects(u, d, 0) : moveObjects(u, 0, d)));
  });
  return out;
}

export type OrderMode = 'forward' | 'backward' | 'front' | 'back';
export const ORDER_MODES: readonly OrderMode[] = ['forward', 'backward', 'front', 'back'];

function withZ(o: PlacedObject, z: number): PlacedObject {
  if (z === 0) {
    if (o.z === undefined) return o;
    const { z: _z, ...rest } = o;
    void _z;
    return rest;
  }
  return { ...o, z };
}

/** Bring the selected objects forward / back by `z` (draw order is z first, then Y-sort, then id
 * - `compareDrawOrder`). forward/backward move one z band (above or below every object sharing
 * their old band); front/back go past every unselected object on the layer, keeping the
 * selection's own relative order. Returns only the objects whose z changed. */
export function orderObjects(selected: readonly PlacedObject[], layer: readonly PlacedObject[], mode: OrderMode): PlacedObject[] {
  if (!selected.length) return [];
  const sel = new Set(selected.map((o) => o.id));
  let out: PlacedObject[];
  if (mode === 'forward') out = selected.map((o) => withZ(o, (o.z ?? 0) + 1));
  else if (mode === 'backward') out = selected.map((o) => withZ(o, (o.z ?? 0) - 1));
  else {
    let minSel = Infinity;
    let maxSel = -Infinity;
    for (const o of selected) {
      minSel = Math.min(minSel, o.z ?? 0);
      maxSel = Math.max(maxSel, o.z ?? 0);
    }
    let maxOther = -Infinity;
    let minOther = Infinity;
    for (const o of layer) {
      if (sel.has(o.id)) continue;
      maxOther = Math.max(maxOther, o.z ?? 0);
      minOther = Math.min(minOther, o.z ?? 0);
    }
    if (mode === 'front') {
      if (minSel > maxOther) return [];
      const base = Number.isFinite(maxOther) ? maxOther + 1 : minSel;
      out = selected.map((o) => withZ(o, base + ((o.z ?? 0) - minSel)));
    } else {
      if (maxSel < minOther) return [];
      const top = Number.isFinite(minOther) ? minOther - 1 : maxSel;
      out = selected.map((o) => withZ(o, top - (maxSel - (o.z ?? 0))));
    }
  }
  return out.filter((o, i) => (o.z ?? 0) !== (selected[i].z ?? 0));
}

// ------------------------------------------------------------------------------ hit shapes

/** Even-odd point in polygon. */
export function pointInPolygon(p: Pt, poly: readonly Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

export function polygonBounds(poly: readonly Pt[]): AABB {
  return quadAABB(poly);
}

/** Where an object counts as being for marquee / lasso selection: the centre of its rect. */
export function objectCentre(o: PlacedObject, asset: EditorAssetInfo | undefined): Pt {
  return boxCentre(objectAABB(o, asset));
}

/** Rotate point `p` by `rad` about `c`. */
export function rotatePoint(p: Pt, rad: number, c: Pt): Pt {
  const cs = Math.cos(rad);
  const sn = Math.sin(rad);
  const dx = p.x - c.x;
  const dy = p.y - c.y;
  return { x: c.x + dx * cs - dy * sn, y: c.y + dx * sn + dy * cs };
}
