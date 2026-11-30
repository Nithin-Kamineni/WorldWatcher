/** Battlemap prop size from the art's grid (Plan/09 §5.2, ART2b). Battlemap art is drawn at a
 * known number of px per square (Forgotten Adventures 200, Dungeondraft packs 256, generated
 * props per prop - `EditorAssetInfo.pxPerSquare`). A placement on a battlemap multiplies its
 * scale by project pxPerSquare / asset pxPerSquare, so a 2x1 table covers two squares on any map.
 *
 * Applied once, at placement (stamp tool, scatter, area fill, automation): the stored
 * `PlacedObject.scale` carries it, so `objectScale` (geometry.ts) and every renderer, hit test and
 * export stay pure functions of the object + asset, and a placed prop never jumps when the
 * catalogue or the grid changes later. Atlas maps and art without a pxPerSquare get 1.
 *
 * Pure; `footprint.test.ts`. */
import type { EditorAssetInfo } from '../assets/types';
import type { MapMode } from '../document/types';

export interface FootprintDoc {
  mode: MapMode;
  canvas: { grid: { pxPerSquare: number } };
}

/** Placement scale factor for `asset` on `doc` (1 = none). */
export function footprintScale(asset: Pick<EditorAssetInfo, 'pxPerSquare'> | undefined, doc: FootprintDoc): number {
  if (doc.mode !== 'battlemap') return 1;
  const art = asset?.pxPerSquare;
  const grid = doc.canvas.grid.pxPerSquare;
  if (!art || !(art > 0) || !(grid > 0)) return 1;
  return Math.round((grid / art) * 10000) / 10000;
}

/** Factors for a set of assets, only those that differ from 1 (scatter's `assetScales`). */
export function footprintScales(ids: readonly string[], get: (id: string) => EditorAssetInfo | undefined, doc: FootprintDoc): Record<string, number> | undefined {
  let out: Record<string, number> | undefined;
  for (const id of ids) {
    const f = footprintScale(get(id), doc);
    if (f !== 1) (out ??= {})[id] = f;
  }
  return out;
}

/** "2x1" -> {w: 2, h: 1}; null when it isn't one. */
export function parseFootprint(s: string | null | undefined): { w: number; h: number } | null {
  const m = /^(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)$/i.exec((s ?? '').trim());
  return m ? { w: Number(m[1]), h: Number(m[2]) } : null;
}
