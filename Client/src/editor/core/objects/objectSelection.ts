/** The placed-object selection (Phase 4, select/transform): which objects on ONE stamps layer
 * are selected, plus the select tool's on-canvas drafts (marquee, lasso, live gizmo).
 *
 * UI state, NOT document state - never journaled or undoable (like the raster `SelectionState`).
 * One per editor, created on first use (`objectSelection(editor)`), so the Editor class needs no
 * field for it. It follows the editor's object deltas: an id that is removed (delete, undo of a
 * paste, layer deleted) drops out of the selection; any change on the selected layer bumps
 * `version`, so the overlay redraws the box.
 *
 * Group semantics: selecting one member selects its whole group (`withGroups`).
 *
 * The overlay reads it every frame and redraws only when `version` moved; drafts bump `version`
 * per pointer sample WITHOUT notifying React (charter S1). Committed selection changes call
 * `editor.emit()` once. Pure. */
import type { Editor } from '../Editor';
import type { PlacedObject } from '../document/objects';
import type { AABB, Pt } from './geometry';

/** What the gizmo shows while a transform drag runs (overlay only). */
export interface GizmoDraft {
  kind: 'move' | 'rotate' | 'scale';
  /** The selection's box when the drag started, image px. */
  box: AABB;
  pivot: Pt;
  /** Radians (rotate), factor (scale), offset (move). */
  angle: number;
  scale: number;
  dx: number;
  dy: number;
}

export class ObjectSelection {
  layerId: string | null = null;
  private set_ = new Set<string>();
  /** Marquee being dragged, image px (two corners). */
  marquee: { x0: number; y0: number; x1: number; y1: number } | null = null;
  /** Lasso being drawn, image px. */
  lasso: Pt[] | null = null;
  gizmo: GizmoDraft | null = null;
  /** Bumped on every change the overlay must redraw for. */
  version = 0;

  get ids(): ReadonlySet<string> {
    return this.set_;
  }

  get size(): number {
    return this.set_.size;
  }

  get active(): boolean {
    return this.set_.size > 0;
  }

  has(id: string): boolean {
    return this.set_.has(id);
  }

  set(layerId: string | null, ids: Iterable<string>): void {
    this.layerId = layerId;
    this.set_ = new Set(ids);
    this.version++;
  }

  clear(): void {
    if (!this.set_.size && !this.marquee && !this.lasso && !this.gizmo) return;
    this.set_ = new Set();
    this.marquee = null;
    this.lasso = null;
    this.gizmo = null;
    this.version++;
  }

  touch(): void {
    this.version++;
  }

  /** Drop ids that no longer exist (returns whether anything dropped). */
  forget(ids: Iterable<string>): boolean {
    let changed = false;
    for (const id of ids) if (this.set_.delete(id)) changed = true;
    if (changed) this.version++;
    return changed;
  }
}

const registry = new WeakMap<Editor, ObjectSelection>();

/** The editor's object selection (created and wired to its object deltas on first use). */
export function objectSelection(editor: Editor): ObjectSelection {
  let sel = registry.get(editor);
  if (sel) return sel;
  const s = new ObjectSelection();
  sel = s;
  registry.set(editor, s);
  editor.onObjects((layerId, delta) => {
    if (!s.layerId) return;
    if (layerId === null || delta === null) {
      const live = new Set(editor.objectsOf(s.layerId).map((o) => o.id));
      if (s.forget([...s.ids].filter((id) => !live.has(id)))) editor.emit();
      else s.touch();
      return;
    }
    if (layerId !== s.layerId) return;
    if (delta.remove.length && s.forget(delta.remove)) editor.emit();
    else if (delta.put.some((o) => s.has(o.id))) s.touch();
  });
  return sel;
}

/** The selected objects, current state (missing ids skipped). */
export function selectedObjects(editor: Editor): PlacedObject[] {
  const s = objectSelection(editor);
  if (!s.layerId || !s.size) return [];
  const out: PlacedObject[] = [];
  for (const id of s.ids) {
    const o = editor.objectIndex.get(s.layerId, id);
    if (o) out.push(o);
  }
  return out;
}

/** `ids` plus every other member of their groups, on `layerId`. */
export function withGroups(editor: Editor, layerId: string, ids: Iterable<string>): Set<string> {
  const out = new Set(ids);
  const groups = new Set<string>();
  for (const id of out) {
    const g = editor.objectIndex.get(layerId, id)?.group;
    if (g) groups.add(g);
  }
  if (groups.size) for (const o of editor.objectsOf(layerId)) if (o.group && groups.has(o.group)) out.add(o.id);
  return out;
}

/** Replace / add / toggle / subtract `ids` (groups expanded) into the selection, then tell React.
 * A different layer replaces whatever was selected. */
export function selectObjects(editor: Editor, layerId: string, ids: Iterable<string>, mode: 'replace' | 'add' | 'toggle' | 'subtract' = 'replace'): ReadonlySet<string> {
  const s = objectSelection(editor);
  const picked = withGroups(editor, layerId, ids);
  let next: Set<string>;
  if (mode === 'replace' || s.layerId !== layerId) next = mode === 'subtract' ? new Set() : picked;
  else {
    next = new Set(s.ids);
    if (mode === 'add') for (const id of picked) next.add(id);
    else if (mode === 'subtract') for (const id of picked) next.delete(id);
    else {
      // Toggle: a group toggles as one - off if any of it was on.
      const anyOn = [...picked].some((id) => next.has(id));
      for (const id of picked) {
        if (anyOn) next.delete(id);
        else next.add(id);
      }
    }
  }
  s.set(layerId, next);
  editor.emit();
  return s.ids;
}

export function clearObjectSelection(editor: Editor): void {
  const s = objectSelection(editor);
  if (!s.active && !s.marquee && !s.lasso && !s.gizmo) return;
  s.clear();
  editor.emit();
}
