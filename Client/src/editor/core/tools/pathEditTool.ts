/** Edit points, Shift+P (Phase 5, Plan/03 §7 "Path edit", Plan/06 §2).
 *
 * - Click a path to select it; its control points show as handles (render/pathEditOverlay.ts).
 * - Drag a handle to move that point: applied LIVE through a vector stroke, ONE undo step "Move
 *   point"; Esc mid-drag puts it back and records nothing. An end point snaps to another path's
 *   end (U11; Alt off).
 * - Click on the selected path's curve to insert a point there ("Insert point"); keep the button
 *   down to drag the new point - still one step.
 * - Keys (pathSelectionKey, shared with the path tool): Del / Backspace deletes the selected
 *   point (the whole path when it would be too short; with no point selected, the path), arrows
 *   nudge the point (Shift 10 px), X splits at the point, J joins with the nearest end, Esc
 *   deselects. Reverse, over/under objects and the rest are in the options panel and the
 *   right-click menu - all through vector/pathActions.ts. No React, no Pixi. */
import type { Editor } from '../Editor';
import type { PathItem } from '../document/vector';
import { hitControlPoint, movePoint, nearestControlSegment, insertPointAt } from '../vector/pathEdit';
import {
  PATH_CURVE_PX,
  PATH_EDIT_TOOL_ID,
  PATH_HANDLE_PX,
  PATH_SNAP_PX,
  deletePathPoint,
  findSnapEnd,
  hitPath,
  joinPathsAction,
  nudgeSelectedPoint,
  removePaths,
  screenToWorldPx,
  splitPathAt,
} from '../vector/pathActions';
import { pathSelection, selectPath, selectedPath, setHoverPoint, setPathHint } from '../vector/pathSelection';
import { pointCount } from '../vector/spline';
import { hitDistance } from '../vector/VectorIndex';
import type { PointerSample, Tool } from './types';

export { PATH_EDIT_TOOL_ID };

const DRAG_PX = 3;

/** Keys on the selected path / point (edit points, and the path tool when it has no draft).
 * Returns true when handled. */
export function pathSelectionKey(editor: Editor, e: { key: string; shift: boolean; alt: boolean; ctrl: boolean }): boolean {
  if (e.ctrl || e.alt) return false;
  const sel = pathSelection(editor);
  const p = selectedPath(editor);
  if (!p) return false;
  const k = e.key;
  if (k === 'Escape') {
    selectPath(editor, sel.point >= 0 ? p.id : null, -1);
    return true;
  }
  if (k === 'Delete' || k === 'Backspace') {
    if (sel.point >= 0) void deletePathPoint(editor, p.id, sel.point);
    else void removePaths(editor, [p.id]);
    return true;
  }
  if (k.startsWith('Arrow') && sel.point >= 0) {
    const step = e.shift ? 10 : 1;
    void nudgeSelectedPoint(editor, k === 'ArrowLeft' ? -step : k === 'ArrowRight' ? step : 0, k === 'ArrowUp' ? -step : k === 'ArrowDown' ? step : 0);
    return true;
  }
  const lower = k.toLowerCase();
  if (lower === 'x' && !e.shift && sel.point >= 0) {
    void splitPathAt(editor, p.id, sel.point);
    return true;
  }
  if (lower === 'j' && !e.shift) {
    void joinPathsAction(editor, p.id);
    return true;
  }
  return false;
}

type Drag =
  | { kind: 'press'; start: PointerSample; id: string; index: number }
  | { kind: 'point'; start: PointerSample; id: string; index: number; ox: number; oy: number; snapEnds: boolean };

export function pathEditTool(): Tool {
  let drag: Drag | null = null;
  let pending: PointerSample | null = null;
  let frame: number | null = null;

  const raf = (cb: () => void): number | null => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(cb) : (cb(), null));

  const isEnd = (p: PathItem, index: number) => !p.closed && (index === 0 || index === pointCount(p.points) - 1);

  const apply = (editor: Editor) => {
    frame = null;
    const s = pending;
    pending = null;
    if (!s || !drag || drag.kind !== 'point') return;
    const p = editor.vectorItem('paths', drag.id);
    if (!p) return;
    let x = drag.ox + (s.x - drag.start.x);
    let y = drag.oy + (s.y - drag.start.y);
    const snap = drag.snapEnds && !s.alt ? findSnapEnd(editor, x, y, screenToWorldPx(editor, PATH_SNAP_PX), p.id) : null;
    if (snap) {
      x = snap.x;
      y = snap.y;
    }
    setPathHint(editor, snap ? { kind: 'snap', x, y } : null);
    editor.vectorStrokeAdd({ put: [movePoint(p, drag.index, x, y)], remove: [] });
  };

  const flush = (editor: Editor) => {
    if (frame !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
    frame = null;
    if (pending) apply(editor);
  };

  const startPointDrag = (editor: Editor, s: PointerSample, p: PathItem, index: number, label: string): boolean => {
    if (!editor.beginVectorStroke('paths', p.layer, label)) return false;
    drag = { kind: 'point', start: s, id: p.id, index, ox: p.points[2 * index], oy: p.points[2 * index + 1], snapEnds: isEnd(p, index) };
    return true;
  };

  const finish = (editor: Editor) => {
    flush(editor);
    const d = drag;
    drag = null;
    setPathHint(editor, null);
    if (d?.kind === 'point') void editor.endVectorStroke();
  };

  return {
    id: PATH_EDIT_TOOL_ID,
    label: 'Edit points',
    hotkey: 'Shift+P',
    group: 'paths',
    hint: 'Click a path to select it · drag a point to move it · click the curve to add a point · Del removes the point · X splits, J joins · right-click for more',
    cursor: 'default',
    layerKinds: ['paths'],
    onDown(editor, s) {
      if (s.button !== 0 || drag) return;
      const sel = pathSelection(editor);
      const p = selectedPath(editor);
      if (p) {
        // 1. A handle of the selected path.
        const k = hitControlPoint(p.points, s.x, s.y, screenToWorldPx(editor, PATH_HANDLE_PX + 1));
        if (k >= 0) {
          selectPath(editor, p.id, k);
          drag = { kind: 'press', start: s, id: p.id, index: k };
          return;
        }
        // 2. Its curve: insert a point there (and drag it while the button is down).
        if (hitDistance('paths', p, s.x, s.y, screenToWorldPx(editor, PATH_CURVE_PX)) !== null) {
          const ins = insertPointAt(p, s.x, s.y);
          if (ins && startPointDrag(editor, s, p, ins.index, 'Insert point')) {
            editor.vectorStrokeAdd({ put: [ins.path], remove: [] });
            const d = drag as Drag | null;
            if (d?.kind === 'point') {
              d.ox = ins.path.points[2 * ins.index];
              d.oy = ins.path.points[2 * ins.index + 1];
            }
            selectPath(editor, p.id, ins.index);
          }
          return;
        }
      }
      // 3. Another path.
      const hit = hitPath(editor, s.x, s.y, screenToWorldPx(editor, PATH_CURVE_PX));
      if (hit) {
        if (hit.layer !== editor.activeLayerId) editor.setActiveLayer(hit.layer);
        selectPath(editor, hit.id, -1);
        return;
      }
      // 4. Empty space.
      if (sel.active) selectPath(editor, null);
    },
    onMove(editor, s) {
      if (!drag) return;
      if (drag.kind === 'press') {
        if (Math.hypot(s.sx - drag.start.sx, s.sy - drag.start.sy) < DRAG_PX) return;
        const p = editor.vectorItem('paths', drag.id);
        const { start, index } = drag;
        drag = null;
        if (!p || !startPointDrag(editor, start, p, index, 'Move point')) return;
      }
      pending = s;
      if (frame === null) frame = raf(() => apply(editor));
    },
    onUp(editor, s) {
      if (drag?.kind === 'point') pending = s;
      finish(editor);
    },
    onHover(editor, s) {
      const p = selectedPath(editor);
      if (!p) {
        setPathHint(editor, null);
        return;
      }
      const k = hitControlPoint(p.points, s.x, s.y, screenToWorldPx(editor, PATH_HANDLE_PX + 1));
      setHoverPoint(editor, k);
      if (k < 0 && hitDistance('paths', p, s.x, s.y, screenToWorldPx(editor, PATH_CURVE_PX)) !== null) {
        const near = nearestControlSegment(p, s.x, s.y);
        setPathHint(editor, near ? { kind: 'insert', x: near.x, y: near.y } : null);
      } else setPathHint(editor, null);
    },
    onKey(editor, e) {
      if (drag) {
        if (e.key !== 'Escape') return false;
        // Esc mid-drag: put the point back, record nothing.
        if (frame !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
        frame = null;
        pending = null;
        const d = drag;
        drag = null;
        setPathHint(editor, null);
        if (d.kind === 'point') editor.cancelVectorStroke();
        return true;
      }
      return pathSelectionKey(editor, e);
    },
    onCancel(editor) {
      finish(editor);
      setHoverPoint(editor, -1);
    },
  };
}

export function registerPathEditTool(editor: Editor): void {
  editor.registerTool(pathEditTool());
}
