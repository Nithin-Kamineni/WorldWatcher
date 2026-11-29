/** "Send to campaign map" geometry (Phase 7, Plan/05 §5.1). Pure; `battle.test.ts` holds the
 * grid-alignment proof.
 *
 * The play map keeps tokens and its grid in raw STAGE px (CLAUDE.md "Map coordinates"): the grid
 * is ruled from the stage origin every `maps.grid_size` px, and the background is contain-fitted
 * into `authoredStage`, centred, at `authoredStage.fitScale` when pinned. So we pick the stage
 * grid size `g` and pin:
 *
 *     k          = g / pxPerSquare                (image px -> stage px)
 *     fitScale   = k
 *     fit.x      = (-offsetX * k) mod g            (the editor's grid offset lands on a stage line)
 *     authored.w = W * k + 2 * fit.x               (centring then puts the image exactly at fit.x)
 *
 * and every editor square edge `offsetX + n * pxPerSquare` lands on the stage line `m * g`.
 * Rotation and flips never change the fit (F1.8) and turn the grid with the image, so alignment
 * holds at every rotation. Walls, doors, lights and fog stay in IMAGE px - no conversion. */
import type { GridSpec } from '../document/types';

/** The play map's default and range (types/map.ts DEFAULT_GRID_SIZE / GRID_SIZE_MIN / MAX). */
export const SEND_DEFAULT_GRID_SIZE = 18;
export const SEND_GRID_MIN = 5;
export const SEND_GRID_MAX = 50;

export interface SendGeometry {
  /** maps.grid_size (stage px per square, an integer 5..50). */
  gridSize: number;
  /** map_floors.raw_data.authoredStage. */
  authoredStage: { width: number; height: number; fitScale: number };
  /** Image px per square in the SENT image (the editor's, times the export scale). */
  pxPerSquare: number;
}

const mod = (a: number, m: number) => ((a % m) + m) % m;

/** Geometry for an image of `imageW` x `imageH` px exported at `exportScale` x the canvas
 * (1 = full size, the default: 8K canvas -> 8K image). */
export function sendGeometry(imageW: number, imageH: number, grid: Pick<GridSpec, 'pxPerSquare' | 'offsetX' | 'offsetY'>, gridSize = SEND_DEFAULT_GRID_SIZE, exportScale = 1): SendGeometry {
  const g = Math.max(SEND_GRID_MIN, Math.min(SEND_GRID_MAX, Math.round(gridSize)));
  const px = grid.pxPerSquare * exportScale;
  const k = g / px;
  const fitX = mod(-grid.offsetX * exportScale * k, g);
  const fitY = mod(-grid.offsetY * exportScale * k, g);
  return {
    gridSize: g,
    pxPerSquare: px,
    authoredStage: { width: imageW * k + 2 * fitX, height: imageH * k + 2 * fitY, fitScale: k },
  };
}

/** Scale flat image-px points by the export scale (identity at 1 - the default send). */
export function scalePoints(points: readonly number[], s: number): number[] {
  return s === 1 ? points.slice() : points.map((v) => v * s);
}
