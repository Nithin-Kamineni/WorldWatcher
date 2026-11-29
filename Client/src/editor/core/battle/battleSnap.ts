/** Grid snapping for the generic tools on a battlemap (Phase 7, Plan/06 U11): stamps snap their
 * anchor to square centres, path points to the nearest corner / edge midpoint / centre within a
 * quarter square ("magnetic", so a hand-drawn road can still wander). Only on a battlemap with a
 * square grid; Alt switches it off (the tools pass `alt`). Pure maths is battle/snap.ts. */
import type { Editor } from '../Editor';
import { gridSnaps, snapPoint, type SnapTarget } from './snap';

export function battleGridSnap(editor: Pick<Editor, 'doc'>, x: number, y: number, alt: boolean, target: SnapTarget, maxDist = Infinity): { x: number; y: number; snapped: boolean } {
  const g = editor.doc.canvas.grid;
  if (alt || editor.doc.mode !== 'battlemap' || !gridSnaps(g)) return { x, y, snapped: false };
  return snapPoint(x, y, g, target, maxDist);
}
