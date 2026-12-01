/** Picking up and re-shaping a PLACED river (Plan/11 UI4, ED3a 5).
 *
 * `doc.rivers` remembers what each river was, so one can be selected, its source / mouth / middle
 * points dragged, and the water re-drawn (procgen/riverEdit.ts). This module is the pointer half
 * and the UI state; both the river tool (Shift+K, when it has no draft) and the select tool (V,
 * when the press hit no stamp) run it, so a river behaves the same whichever is in hand.
 *
 * UI state only - never journaled, never an undo step. A drag shows the moved point live (the
 * overlay reads `drag`) and writes NOTHING until pointer-up, where one `redrawRiver` records one
 * step. Esc puts the point back. Pure: no React, no Pixi. */
import type { Editor } from '../Editor';
import { riverPoints, type RiverItem } from '../document/rivers';
import { findRiver, redrawRiver, removeRiver, riverAt, riversOf } from '../procgen/riverEdit';
import type { PointerSample } from './types';

/** Handle hit radius / drawn size, screen px (the overlay draws them the same). */
export const RIVER_HANDLE_PX = 6;
/** How near the course a click has to be to pick a river up, screen px. */
export const RIVER_PICK_PX = 10;

export interface RiverUi {
  /** The placed river being shown with handles, or null. */
  selected: string | null;
  /** A point being dragged: which river, which point, and where it is right now (world px). */
  drag: { id: string; index: number; x: number; y: number; moved: boolean } | null;
  /** Bumped on every change the overlay must redraw for. */
  version: number;
}

const registry = new WeakMap<Editor, RiverUi>();

export function riverUi(editor: Editor): RiverUi {
  let ui = registry.get(editor);
  if (!ui) registry.set(editor, (ui = { selected: null, drag: null, version: 0 }));
  // A river deleted (or undone) under us is no longer selectable.
  if (ui.selected && !findRiver(editor, ui.selected)) {
    ui.selected = null;
    ui.drag = null;
    ui.version++;
  }
  return ui;
}

/** The placed river shown with handles right now, if it is still there. */
export function selectedRiver(editor: Editor): RiverItem | null {
  const ui = riverUi(editor);
  return ui.selected ? (findRiver(editor, ui.selected) ?? null) : null;
}

export function selectRiver(editor: Editor, id: string | null): void {
  const ui = riverUi(editor);
  if (ui.selected === id) return;
  ui.selected = id;
  ui.drag = null;
  ui.version++;
  editor.emit();
}

/** The course as the overlay should draw it NOW - the stored points, with a dragged one moved. */
export function riverCourseFor(editor: Editor, item: RiverItem): Array<{ x: number; y: number }> {
  const pts = riverPoints(item);
  const d = riverUi(editor).drag;
  if (d && d.id === item.id && pts[d.index]) pts[d.index] = { x: d.x, y: d.y };
  return pts;
}

/** The point index of `item` under (x, y), or -1. */
export function riverHandleAt(editor: Editor, item: RiverItem, x: number, y: number): number {
  const tol = (RIVER_HANDLE_PX + 3) / (editor.camera.zoom || 1);
  const pts = riverCourseFor(editor, item);
  let best = -1;
  let bestD = tol;
  pts.forEach((p, i) => {
    const d = Math.hypot(p.x - x, p.y - y);
    if (d <= bestD) {
      bestD = d;
      best = i;
    }
  });
  return best;
}

/** Take the press if it lands on the selected river's handle, or on any placed river's course.
 * Returns false when there is nothing of ours there, so the tool carries on with its own job. */
export function riverPointerDown(editor: Editor, s: PointerSample): boolean {
  if (s.button !== 0 || !riversOf(editor).length) return false;
  const ui = riverUi(editor);
  const sel = selectedRiver(editor);
  if (sel) {
    const index = riverHandleAt(editor, sel, s.x, s.y);
    if (index >= 0) {
      const p = riverCourseFor(editor, sel)[index];
      ui.drag = { id: sel.id, index, x: p.x, y: p.y, moved: false };
      ui.version++;
      return true;
    }
  }
  const hit = riverAt(editor, s.x, s.y, RIVER_PICK_PX / (editor.camera.zoom || 1));
  if (!hit) return false;
  selectRiver(editor, hit.id);
  return true;
}

export function riverPointerMove(editor: Editor, s: PointerSample): boolean {
  const ui = riverUi(editor);
  if (!ui.drag) return false;
  ui.drag = { ...ui.drag, x: s.x, y: s.y, moved: true };
  ui.version++;
  return true;
}

/** Seal a handle drag: one "Re-draw river" step (nothing if the point did not move). */
export function riverPointerUp(editor: Editor): boolean {
  const ui = riverUi(editor);
  const d = ui.drag;
  if (!d) return false;
  ui.drag = null;
  ui.version++;
  if (!d.moved) {
    editor.emit();
    return true;
  }
  const item = findRiver(editor, d.id);
  if (item) {
    const points = item.points.slice();
    points[d.index * 2] = d.x;
    points[d.index * 2 + 1] = d.y;
    void redrawRiver(editor, d.id, { points });
  }
  editor.emit();
  return true;
}

/** Esc mid-drag puts the point back and records nothing. */
export function cancelRiverDrag(editor: Editor): boolean {
  const ui = riverUi(editor);
  if (!ui.drag) return false;
  ui.drag = null;
  ui.version++;
  editor.emit();
  return true;
}

/** Esc / Del while a placed river is selected. True when it took the key. */
export function riverSelectionKey(editor: Editor, e: { key: string; shift: boolean; alt: boolean; ctrl: boolean }): boolean {
  const ui = riverUi(editor);
  if (ui.drag && e.key === 'Escape') return cancelRiverDrag(editor);
  if (!ui.selected) return false;
  if (e.key === 'Escape') {
    selectRiver(editor, null);
    return true;
  }
  if (e.key === 'Delete' || e.key === 'Backspace') {
    void removeRiver(editor, ui.selected);
    selectRiver(editor, null);
    return true;
  }
  return false;
}
