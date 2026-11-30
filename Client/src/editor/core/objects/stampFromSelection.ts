/** "Save as stamp" (Phase 9): the selected objects rendered to ONE new custom stamp - a trimmed
 * PNG with its anchor at the bottom centre and every recolour / tint / shadow baked in - uploaded
 * into the global custom library (`/editor-assets/upload`) under a category the user picks, so it
 * shows in the asset browser and places like any other stamp.
 *
 * This is the pure half: which rect to render (the selection box plus a margin for shadows,
 * scaled down when huge), and trimming / cropping the rendered RGBA. The render is
 * `EditorScene.renderObjectsOnly`, the upload editor/io/outputService.ts. `stampFromSelection.test.ts`. */
import type { AABB } from './geometry';

/** Longest side of the PNG; a bigger selection renders scaled down (and places at 1/scale). */
export const STAMP_MAX_SIDE = 4096;
/** Margin around the selection box (image px) so drop shadows and outlines are not cut. */
export const STAMP_MARGIN = 48;

export interface StampRender {
  /** Output px of the world at `scale` (EditorScene.renderObjectsOnly arguments). */
  x: number;
  y: number;
  w: number;
  h: number;
  scale: number;
}

/** The render rect for a selection box (image px). */
export function stampRenderRect(box: AABB, margin = STAMP_MARGIN, maxSide = STAMP_MAX_SIDE): StampRender {
  const x0 = Math.floor(box.minX - margin);
  const y0 = Math.floor(box.minY - margin);
  const x1 = Math.ceil(box.maxX + margin);
  const y1 = Math.ceil(box.maxY + margin);
  const long = Math.max(1, x1 - x0, y1 - y0);
  const scale = Math.min(1, maxSide / long);
  return { x: Math.floor(x0 * scale), y: Math.floor(y0 * scale), w: Math.max(1, Math.ceil((x1 - x0) * scale)), h: Math.max(1, Math.ceil((y1 - y0) * scale)), scale };
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The bounding box of pixels with alpha >= `threshold` in a straight-alpha RGBA buffer, or null
 * when every pixel is (nearly) transparent. */
export function trimRect(px: Uint8Array, w: number, h: number, threshold = 4): Rect | null {
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w * 4;
    for (let x = 0; x < w; x++) {
      if (px[row + x * 4 + 3] < threshold) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  return maxX < 0 ? null : { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

/** Copy `r` out of an RGBA buffer `w` wide. */
export function cropRgba(px: Uint8Array, w: number, r: Rect): Uint8Array {
  const out = new Uint8Array(r.w * r.h * 4);
  for (let y = 0; y < r.h; y++) out.set(px.subarray(((r.y + y) * w + r.x) * 4, ((r.y + y) * w + r.x + r.w) * 4), y * r.w * 4);
  return out;
}

/** Where the trimmed stamp's anchor (bottom centre) lands in image px, so "replace with the new
 * stamp" can put it exactly over the originals. */
export function stampAnchorImagePx(render: StampRender, trim: Rect): { x: number; y: number } {
  return { x: (render.x + trim.x + trim.w / 2) / render.scale, y: (render.y + trim.y + trim.h) / render.scale };
}

/** Category names are lower-case, short, and never empty (the upload's rule). */
export function cleanCategory(c: string | null | undefined): string {
  return (c ?? '').trim().toLowerCase().slice(0, 64) || 'custom';
}
