/** The path selection (Phase 5, path tool P / edit points Shift+P): which path is selected, which
 * of its control points, plus the on-canvas hints the edit overlay draws (the insert-point
 * marker, the snap ring, the "close the loop" ring).
 *
 * UI state, NOT document state - never journaled or undoable (like objects/objectSelection.ts).
 * One per editor (WeakMap), created on first use and wired to the editor's vector deltas: when the
 * selected path is removed (delete, undo of its creation, layer deleted) the selection clears;
 * when its points change the point index is clamped. Hints bump `version` per pointer sample
 * WITHOUT notifying React (charter S1); committed selection changes call `editor.emit()` once.
 * Pure (no React, no Pixi). */
import type { Editor } from '../Editor';
import type { PathItem } from '../document/vector';
import { pointCount } from './spline';

export interface PathHint {
  /** 'insert': a click here inserts a point; 'snap': an end point will snap here; 'close': a
   * click here closes the loop. */
  kind: 'insert' | 'snap' | 'close';
  x: number;
  y: number;
}

export class PathSelection {
  /** The selected path's id, or null. */
  id: string | null = null;
  /** The selected control point, or -1. */
  point = -1;
  /** The control point under the pointer (edit tool), or -1. */
  hoverPoint = -1;
  hint: PathHint | null = null;
  /** Bumped on every change the overlay must redraw for. */
  version = 0;

  get active(): boolean {
    return this.id !== null;
  }

  touch(): void {
    this.version++;
  }
}

const registry = new WeakMap<Editor, PathSelection>();

export function pathSelection(editor: Editor): PathSelection {
  let sel = registry.get(editor);
  if (sel) return sel;
  const s = new PathSelection();
  sel = s;
  registry.set(editor, s);
  editor.onVector((coll, delta) => {
    if (!s.id || (coll !== null && coll !== 'paths')) return;
    const gone = delta === null ? !editor.vectorItem('paths', s.id) : delta.remove.includes(s.id) && !delta.put.some((p) => p.id === s.id);
    if (gone) {
      s.id = null;
      s.point = -1;
      s.hoverPoint = -1;
      s.hint = null;
      s.touch();
      editor.emit();
      return;
    }
    const p = editor.vectorItem('paths', s.id);
    if (p && s.point >= pointCount(p.points)) s.point = pointCount(p.points) - 1;
    s.touch();
  });
  return sel;
}

/** The selected path (current state), or null. */
export function selectedPath(editor: Editor): PathItem | null {
  const s = pathSelection(editor);
  return s.id ? (editor.vectorItem('paths', s.id) ?? null) : null;
}

/** Select a path (and optionally one of its points); null deselects. Tells React once. */
export function selectPath(editor: Editor, id: string | null, point = -1): void {
  const s = pathSelection(editor);
  if (s.id === id && s.point === point) return;
  s.id = id;
  s.point = id ? point : -1;
  s.hoverPoint = -1;
  s.touch();
  editor.emit();
}

/** Set (or clear) the overlay hint. Per pointer sample - never notifies React. */
export function setPathHint(editor: Editor, hint: PathHint | null): void {
  const s = pathSelection(editor);
  const h = s.hint;
  if (h === hint || (h && hint && h.kind === hint.kind && h.x === hint.x && h.y === hint.y)) return;
  s.hint = hint;
  s.touch();
}

export function setHoverPoint(editor: Editor, index: number): void {
  const s = pathSelection(editor);
  if (s.hoverPoint === index) return;
  s.hoverPoint = index;
  s.touch();
}
