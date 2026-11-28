import type { StagePoint } from './tokenDrag';

/** The part of a floor's render transform that turns a direction: the Konva Group rotates
 * and flips tokens, shapes and the background together (CLAUDE.md, map coordinates). */
export interface FloorOrientation {
  flippedHorizontal?: boolean;
  flippedVertical?: boolean;
  rotation?: number;
}

/** Standard 2D rotation of a vector by `deg` degrees. */
export function rotateVec(x: number, y: number, deg: number): StagePoint {
  if (!deg) return { x, y };
  const rad = (deg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return { x: x * cos - y * sin, y: x * sin + y * cos };
}

/** A direction/offset vector in VISUAL (on-screen) stage space, converted into LOCAL
 * (stored) space by undoing the floor's rotate + flip. No translation. */
export function toLocalVector(dx: number, dy: number, t: FloorOrientation): StagePoint {
  const unrotated = rotateVec(dx, dy, -(t.rotation ?? 0));
  return {
    x: t.flippedHorizontal ? -unrotated.x : unrotated.x,
    y: t.flippedVertical ? -unrotated.y : unrotated.y,
  };
}

/** The stored-space offset for moving a token `cellsX`/`cellsY` cells in SCREEN direction
 * (keyboard nudging, checklist U6b): "up" must move the token up on screen on a rotated or
 * flipped floor too. Rounded, because rotation is in 90deg steps and cos/sin are not exact. */
export function screenNudgeToLocal(cellsX: number, cellsY: number, step: number, t: FloorOrientation): StagePoint {
  const v = toLocalVector(cellsX * step, cellsY * step, t);
  return { x: Math.round(v.x) || 0, y: Math.round(v.y) || 0 };
}

/** The inverse of toLocalVector: a LOCAL (stored) offset as it appears on screen - flip, then
 * rotate. Used to put a point snapped in local space (an AoE origin on a grid intersection)
 * back into the visual space a draft is drawn in. */
export function toVisualVector(dx: number, dy: number, t: FloorOrientation): StagePoint {
  return rotateVec(t.flippedHorizontal ? -dx : dx, t.flippedVertical ? -dy : dy, t.rotation ?? 0);
}
