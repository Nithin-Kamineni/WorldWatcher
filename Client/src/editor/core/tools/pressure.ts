/** How hard a pointer sample presses, for brush strength / flow (ED2a).
 *
 * The Pointer Events spec has a mouse (and any device without pressure support) report 0.5 while
 * a button is down, so reading `pressure` raw ran every mouse brush at 0.625 strength. A mouse -
 * `pointerType 'mouse'`, or exactly 0.5 from something that is not a pen - counts as full
 * pressure; so does 0 (no data). A real pen keeps its curve: x1.25, capped at 1, so a firm but
 * not crushing press already reaches full strength. Pure. */
import type { PointerSample } from './types';

export function brushPressure(s: Pick<PointerSample, 'pressure' | 'pointerType'>): number {
  if (s.pointerType === 'mouse') return 1;
  const p = s.pressure;
  if (!(p > 0)) return 1;
  if (p === 0.5 && s.pointerType !== 'pen') return 1;
  return Math.min(1, p * 1.25);
}
