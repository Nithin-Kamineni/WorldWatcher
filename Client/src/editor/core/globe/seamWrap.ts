/** The seam audit's "draw it twice" half (Plan/10 §4.7, GLB7): on a globe map (2:1 equirect, wraps
 * left-right) a stamp, label, path, territory or shape whose box crosses x = 0 or x = W must also
 * show on the other side. Renders that cover the map (the globe texture, a whole-map export) draw
 * the world a second time shifted by -W / +W into the parts of the target near the edges; this
 * module says how far anything overhangs each edge and which shifts a target range needs.
 *
 * Pure (no Pixi): it reads the editor's spatial indexes (rbush), so asking is cheap - a search of
 * the strip just inside each edge, never a scan of every object. `seamWrap.test.ts`. */
import type { AABB } from '../objects/geometry';
import type { VectorCollection } from '../document/vector';

/** Extra px around a stamp's box for its drop shadow / outline (GlobeView's own pad rule). */
export const SEAM_OBJECT_PAD = 24;
/** Extra px around a vector item's box (stroke width, label glow). */
export const SEAM_VECTOR_PAD = 16;
/** How far inside each edge boxes are looked at: anything whose box plus pad crosses the edge
 * starts within this of it (a box that crosses the edge itself is found by overlap however big). */
const SEARCH_STRIP = 2048;

/** Collections a map render draws (pins are live UI; walls / doors / lights are battlemap-only). */
const DRAWN: ReadonlySet<VectorCollection> = new Set<VectorCollection>(['paths', 'regions', 'shapes', 'labels', 'overlays']);

export interface SeamIndexes {
  objectIndex: { search(box: AABB): readonly AABB[] };
  vectorIndex: { search(box: AABB): ReadonlyArray<AABB & { coll: VectorCollection }> };
}

/** Image px drawn past each edge: `right` = past x = W (shows at the left edge), `left` = before
 * x = 0 (shows at the right edge). 0 = nothing crosses. */
export interface SeamOverhang {
  left: number;
  right: number;
}

const FAR = 1e9;

export function seamOverhang(idx: SeamIndexes, width: number): SeamOverhang {
  let left = 0;
  let right = 0;
  const take = (b: AABB, p: number) => {
    if (b.maxX + p > width) right = Math.max(right, b.maxX + p - width);
    if (b.minX - p < 0) left = Math.max(left, p - b.minX);
  };
  const reachL: AABB = { minX: -FAR, minY: -FAR, maxX: SEARCH_STRIP, maxY: FAR };
  const reachR: AABB = { minX: width - SEARCH_STRIP, minY: -FAR, maxX: FAR, maxY: FAR };
  for (const box of [reachL, reachR]) {
    for (const b of idx.objectIndex.search(box)) take(b, SEAM_OBJECT_PAD + 0.25 * Math.max(b.maxX - b.minX, b.maxY - b.minY));
    for (const v of idx.vectorIndex.search(box)) if (DRAWN.has(v.coll)) take(v, SEAM_VECTOR_PAD);
  }
  return { left: Math.ceil(left), right: Math.ceil(right) };
}

/** `o` widened by a box the indexes don't hold - an in-place label edit's draft, which the globe
 * texture draws (keepDraft) but `seamOverhang` can't see. Typing a label on the date line would
 * otherwise cut its text off at the seam. */
export function widenOverhang(o: SeamOverhang, b: AABB, width: number, pad = SEAM_VECTOR_PAD): SeamOverhang {
  return {
    left: b.minX - pad < 0 ? Math.max(o.left, Math.ceil(pad - b.minX)) : o.left,
    right: b.maxX + pad > width ? Math.max(o.right, Math.ceil(b.maxX + pad - width)) : o.right,
  };
}

/** The shifts (image px) to draw the world at, beyond the plain pass, for a target covering image
 * x in [x0, x1): -W where content past the right edge lands (x < right), +W where content before
 * the left edge lands (x > W - left). */
export function seamShifts(x0: number, x1: number, width: number, o: SeamOverhang | null): number[] {
  if (!o) return [];
  const out: number[] = [];
  if (o.right > 0 && x0 < o.right) out.push(-width);
  if (o.left > 0 && x1 > width - o.left) out.push(width);
  return out;
}
