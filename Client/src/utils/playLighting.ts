/** Pure helpers of the play map's lighting layer (map/render/lights.ts), kept Pixi-free so vitest
 * can pin them (`playLighting.test.ts`). */
import type { FloorLighting } from '../types/lighting';

/** Feet per square on the play map (5e). */
export const PLAY_FEET_PER_SQUARE = 5;
/** Screen-blend gain of the lights on a floor with no ambient darkness: a subtle warm glow. */
export const PLAY_GLOW_GAIN = 0.22;

/** Image px per foot on a floor: the grid is `gridSize` STAGE px per 5 ft square, and stage px =
 * image px x fit.scale (types/lighting.ts). 0 when either is unusable. */
export function imagePxPerFoot(gridSize: number, fitScale: number): number {
  if (!(gridSize > 0) || !(fitScale > 0)) return 0;
  return gridSize / fitScale / PLAY_FEET_PER_SQUARE;
}

/** What the layer does for a lighting value: nothing, a night multiply, or a gentle glow. */
export function lightingMode(lighting: FloorLighting): 'none' | 'night' | 'glow' {
  if (lighting.ambient > 0) return 'night';
  return lighting.lights.length ? 'glow' : 'none';
}
