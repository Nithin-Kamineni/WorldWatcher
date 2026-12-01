/** The placed-object selection (Phase 4, select/transform): which objects on which stamps layers
 * are selected, plus the select tool's on-canvas drafts (marquee, lasso, live gizmo, guides).
 *
 * UI state, NOT document state - never journaled or undoable (like the raster `SelectionState`).
 * One per editor, created on first use (`objectSelection(editor)`), so the Editor class needs no
 * field for it. It follows the editor's object deltas: an id that is removed (delete, undo of a
 * paste, layer deleted) drops out of the selection; any change on a selected layer bumps
 * `version`, so the overlay redraws the box.
 *
 * **It spans layers** (Plan/11 UI4, D11 = a): ids are kept PER LAYER (insertion ordered), so a
 * marquee with "All layers" on, or a Shift-click on another layer, selects trees and towns
 * together and one drag moves both as one undo step. `layerId` is the layer a single-layer
 * caller means - the one the last pick touched - and `ids` / `size` / `has` span the whole
 * selection. Object ids are globally unique, so `has(id)` needs no layer.
 *
 * Group semantics: selecting one member selects its whole group (`withGroups`), across layers.
 *
 * The overlay reads it every frame and redraws only when `version` moved; drafts bump `version`
 * per pointer sample WITHOUT notifying React (charter S1). Committed selection changes call
 * `editor.emit()` once. Pure. */
import type { Editor } from '../Editor';
import type { PlacedObject } from '../document/objects';
import type { AABB, Pt } from './geometry';
import type { GuideLine } from './guides';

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

/** An entry of a cross-layer selection. */
export type SelectionByLayer = ReadonlyMap<string, ReadonlySet<string>>;

const EMPTY_IDS: ReadonlySet<string> = new Set();

export class ObjectSelection {
  /** Insertion ordered: the last layer picked from is the primary one. Never holds an empty set. */
  private layers_ = new Map<string, Set<string>>();
  private primary: string | null = null;
  /** Flattened ids, rebuilt lazily when `version` moved. */
  private flat: Set<string> | null = null;
  private flatAt = -1;
  /** Marquee being dragged, image px (two corners). */
  marquee: { x0: number; y0: number; x1: number; y1: number } | null = null;
  /** Lasso being drawn, image px. */
  lasso: Pt[] | null = null;
  gizmo: GizmoDraft | null = null;
  /** Smart guides the live drag is snapped to (image px); the overlay draws them. */
  guides: readonly GuideLine[] | null = null;
  /** Bumped on every change the overlay must redraw for. */
  version = 0;

  /** The layer a single-layer action means: the one the last pick touched. */
  get layerId(): string | null {
    return this.primary;
  }

  /** Every selected layer, bottom-of-the-selection first (insertion order). */
  get layerIds(): string[] {
    return [...this.layers_.keys()];
  }

  get layerCount(): number {
    return this.layers_.size;
  }

  /** Every selected id, across layers. */
  get ids(): ReadonlySet<string> {
    if (this.flat && this.flatAt === this.version) return this.flat;
    const out = new Set<string>();
    for (const ids of this.layers_.values()) for (const id of ids) out.add(id);
    this.flat = out;
    this.flatAt = this.version;
    return out;
  }

  /** The ids selected on one layer. */
  idsOn(layerId: string): ReadonlySet<string> {
    return this.layers_.get(layerId) ?? EMPTY_IDS;
  }

  /** [layerId, ids] per selected layer. */
  entries(): Array<[string, ReadonlySet<string>]> {
    return [...this.layers_.entries()];
  }

  get size(): number {
    let n = 0;
    for (const ids of this.layers_.values()) n += ids.size;
    return n;
  }

  get active(): boolean {
    for (const ids of this.layers_.values()) if (ids.size) return true;
    return false;
  }

  has(id: string): boolean {
    for (const ids of this.layers_.values()) if (ids.has(id)) return true;
    return false;
  }

  /** The layer `id` is selected on, or null. */
  layerOf(id: string): string | null {
    for (const [layerId, ids] of this.layers_) if (ids.has(id)) return layerId;
    return null;
  }

  /** Replace the whole selection with `ids` on one layer. */
  set(layerId: string | null, ids: Iterable<string>): void {
    this.layers_ = new Map();
    this.primary = layerId;
    if (layerId) {
      const s = new Set(ids);
      if (s.size) this.layers_.set(layerId, s);
    }
    this.version++;
  }

  /** Replace the whole selection with a per-layer map (empty layers dropped). `primary` is the
   * last non-empty layer unless one is named. */
  setLayers(byLayer: SelectionByLayer, primary?: string | null): void {
    this.layers_ = new Map();
    for (const [layerId, ids] of byLayer) if (ids.size) this.layers_.set(layerId, new Set(ids));
    this.primary = primary !== undefined ? primary : ([...this.layers_.keys()].pop() ?? null);
    this.version++;
  }

  clear(): void {
    if (!this.layers_.size && !this.marquee && !this.lasso && !this.gizmo && !this.guides) return;
    this.layers_ = new Map();
    this.marquee = null;
    this.lasso = null;
    this.gizmo = null;
    this.guides = null;
    this.version++;
  }

  touch(): void {
    this.version++;
  }

  /** Drop ids that no longer exist, anywhere (returns whether anything dropped). */
  forget(ids: Iterable<string>): boolean {
    let changed = false;
    for (const id of ids) {
      for (const [layerId, set] of this.layers_) {
        if (!set.delete(id)) continue;
        changed = true;
        if (!set.size) this.layers_.delete(layerId);
      }
    }
    if (changed) {
      if (this.primary && !this.layers_.has(this.primary)) this.primary = [...this.layers_.keys()].pop() ?? this.primary;
      this.version++;
    }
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
    if (!s.layerCount) return;
    if (layerId === null || delta === null) {
      const live = new Set<string>();
      for (const id of s.layerIds) for (const o of editor.objectsOf(id)) live.add(o.id);
      if (s.forget([...s.ids].filter((id) => !live.has(id)))) editor.emit();
      else s.touch();
      return;
    }
    if (!s.idsOn(layerId).size) return;
    if (delta.remove.length && s.forget(delta.remove)) editor.emit();
    else if (delta.put.some((o) => s.has(o.id))) s.touch();
  });
  return sel;
}

/** The selected objects, current state (missing ids skipped), in layer order. */
export function selectedObjects(editor: Editor): PlacedObject[] {
  const s = objectSelection(editor);
  const out: PlacedObject[] = [];
  for (const [layerId, ids] of s.entries()) {
    for (const id of ids) {
      const o = editor.objectIndex.get(layerId, id);
      if (o) out.push(o);
    }
  }
  return out;
}

/** The selected objects grouped by their layer (missing ids skipped, empty layers dropped). */
export function selectedByLayer(editor: Editor): Array<{ layerId: string; objs: PlacedObject[] }> {
  const s = objectSelection(editor);
  const out: Array<{ layerId: string; objs: PlacedObject[] }> = [];
  for (const [layerId, ids] of s.entries()) {
    const objs: PlacedObject[] = [];
    for (const id of ids) {
      const o = editor.objectIndex.get(layerId, id);
      if (o) objs.push(o);
    }
    if (objs.length) out.push({ layerId, objs });
  }
  return out;
}

/** Stamps layers, bottom first (kept here so `withGroups` needs no import cycle). */
function stampsLayerIds(editor: Editor): string[] {
  return Object.keys(editor.doc.objects).filter((id) => editor.objectsOf(id).length);
}

/** `ids` plus every other member of their groups. A group may span layers (grouping a cross-layer
 * selection gives every member the same group id), so the other stamps layers are scanned too -
 * only when something picked actually belongs to a group. */
export function withGroups(editor: Editor, layerId: string, ids: Iterable<string>): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>([[layerId, new Set(ids)]]);
  const groups = new Set<string>();
  for (const id of out.get(layerId)!) {
    const g = editor.objectIndex.get(layerId, id)?.group;
    if (g) groups.add(g);
  }
  if (!groups.size) return out;
  for (const lid of new Set([layerId, ...stampsLayerIds(editor)])) {
    for (const o of editor.objectsOf(lid)) {
      if (!o.group || !groups.has(o.group)) continue;
      let set = out.get(lid);
      if (!set) out.set(lid, (set = new Set()));
      set.add(o.id);
    }
  }
  return out;
}

/** Replace / add / toggle / subtract `ids` (groups expanded) into the selection, then tell React.
 * `replace` drops every other layer; `add` / `toggle` / `subtract` keep them, so a Shift-click on
 * another stamps layer builds a cross-layer selection (D11). */
export function selectObjects(editor: Editor, layerId: string, ids: Iterable<string>, mode: 'replace' | 'add' | 'toggle' | 'subtract' = 'replace'): ReadonlySet<string> {
  const s = objectSelection(editor);
  const picked = withGroups(editor, layerId, ids);
  const next = new Map<string, Set<string>>();
  if (mode !== 'replace') for (const [lid, set] of s.entries()) next.set(lid, new Set(set));
  for (const [lid, set] of picked) {
    let into = next.get(lid);
    if (!into) next.set(lid, (into = new Set()));
    if (mode === 'replace' || mode === 'add') for (const id of set) into.add(id);
    else if (mode === 'subtract') for (const id of set) into.delete(id);
    else {
      // Toggle: a group toggles as one - off if any of it was on.
      const anyOn = [...set].some((id) => into!.has(id));
      for (const id of set) {
        if (anyOn) into.delete(id);
        else into.add(id);
      }
    }
  }
  s.setLayers(next, mode === 'subtract' && !next.get(layerId)?.size ? undefined : layerId);
  editor.emit();
  return s.ids;
}

/** Replace the selection with a whole per-layer set (a cross-layer marquee or lasso). */
export function selectObjectsAcross(editor: Editor, byLayer: SelectionByLayer, mode: 'replace' | 'add' | 'toggle' | 'subtract' = 'replace'): ReadonlySet<string> {
  const s = objectSelection(editor);
  if (mode === 'replace') s.setLayers(new Map());
  let last: string | null = null;
  for (const [layerId, ids] of byLayer) {
    if (!ids.size) continue;
    selectObjects(editor, layerId, ids, mode === 'replace' ? 'add' : mode);
    last = layerId;
  }
  if (last === null) editor.emit();
  return s.ids;
}

export function clearObjectSelection(editor: Editor): void {
  const s = objectSelection(editor);
  if (!s.active && !s.marquee && !s.lasso && !s.gizmo && !s.guides) return;
  s.clear();
  editor.emit();
}
