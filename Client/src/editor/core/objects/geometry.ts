/** Placed-object geometry (Phase 4): where an object's sprite lands in image px. Shared by the
 * ObjectIndex (hit tests), the renderer, select/transform and scatter spacing - one definition so
 * a click lands on exactly what is drawn.
 *
 * Model: the sprite (asset width x height, untrimmed) is placed so its anchor point
 * (anchorX*w, anchorY*h) sits at (o.x, o.y), then scaled by `scale * asset.defaultScale`,
 * flipped (mirror about the anchor), then rotated by `rot` (radians, clockwise in image space
 * where y points down) about the anchor.
 *
 * Pure; `geometry.test.ts`. */
import type { EditorAssetInfo } from '../assets/types';
import type { PlacedObject } from '../document/objects';

export interface Pt {
  x: number;
  y: number;
}
export interface AABB {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Size of an object whose asset isn't known (yet): a placeholder 64 px box, anchored bottom-centre. */
export const PLACEHOLDER_SIZE = 64;

export interface SpriteFrame {
  w: number;
  h: number;
  ax: number;
  ay: number;
}

export function spriteFrame(asset: EditorAssetInfo | undefined): SpriteFrame {
  if (!asset) return { w: PLACEHOLDER_SIZE, h: PLACEHOLDER_SIZE, ax: 0.5, ay: 1 };
  return { w: asset.width, h: asset.height, ax: asset.anchorX, ay: asset.anchorY };
}

/** Effective uniform scale (object x asset default). */
export function objectScale(o: PlacedObject, asset: EditorAssetInfo | undefined): number {
  return (o.scale ?? 1) * (asset?.defaultScale ?? 1);
}

/** Map a point in sprite-local px (0..w, 0..h, untrimmed) to image px. */
export function localToImage(o: PlacedObject, f: SpriteFrame, s: number, lx: number, ly: number): Pt {
  let dx = (lx - f.ax * f.w) * s;
  let dy = (ly - f.ay * f.h) * s;
  if (o.flipX) dx = -dx;
  if (o.flipY) dy = -dy;
  const r = o.rot ?? 0;
  if (r === 0) return { x: o.x + dx, y: o.y + dy };
  const c = Math.cos(r);
  const sn = Math.sin(r);
  return { x: o.x + dx * c - dy * sn, y: o.y + dx * sn + dy * c };
}

/** Inverse of localToImage: image px -> sprite-local px. */
export function imageToLocal(o: PlacedObject, f: SpriteFrame, s: number, px: number, py: number): Pt {
  let dx = px - o.x;
  let dy = py - o.y;
  const r = o.rot ?? 0;
  if (r !== 0) {
    const c = Math.cos(-r);
    const sn = Math.sin(-r);
    const rx = dx * c - dy * sn;
    dy = dx * sn + dy * c;
    dx = rx;
  }
  if (o.flipX) dx = -dx;
  if (o.flipY) dy = -dy;
  return { x: dx / s + f.ax * f.w, y: dy / s + f.ay * f.h };
}

/** The 4 corners of the sprite's (untrimmed) rect in image px: TL, TR, BR, BL. */
export function objectQuad(o: PlacedObject, asset: EditorAssetInfo | undefined): [Pt, Pt, Pt, Pt] {
  const f = spriteFrame(asset);
  const s = objectScale(o, asset);
  return [localToImage(o, f, s, 0, 0), localToImage(o, f, s, f.w, 0), localToImage(o, f, s, f.w, f.h), localToImage(o, f, s, 0, f.h)];
}

export function objectAABB(o: PlacedObject, asset: EditorAssetInfo | undefined): AABB {
  const q = objectQuad(o, asset);
  return quadAABB(q);
}

export function quadAABB(q: readonly Pt[]): AABB {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of q) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

/** Whether image point (px, py) is inside the object's rect (not alpha-exact). */
export function objectContains(o: PlacedObject, asset: EditorAssetInfo | undefined, px: number, py: number): boolean {
  const f = spriteFrame(asset);
  const l = imageToLocal(o, f, objectScale(o, asset), px, py);
  return l.x >= 0 && l.y >= 0 && l.x <= f.w && l.y <= f.h;
}

/** Footprint radius in image px (scatter spacing / eraser): half the scaled sprite width. */
export function objectRadius(o: PlacedObject, asset: EditorAssetInfo | undefined): number {
  const f = spriteFrame(asset);
  return (f.w * objectScale(o, asset)) / 2;
}
